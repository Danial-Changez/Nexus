import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { after, test } from 'node:test'

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'))
const resources = fixture('proxmox-cluster-resources.json')
const rrd = fixture('proxmox-node-rrddata.json')
const dockerList = fixture('docker-containers.json')
const dockerStats = fixture('docker-container-stats.json')

process.env.PROXMOX_URL = 'https://pve.test'
process.env.PROXMOX_TOKEN_ID = 'nexus@pve!test'
process.env.PROXMOX_TOKEN_SECRET = 'not-a-secret'
const exited = { ...dockerList[1], Id: 'e'.repeat(64), Names: ['/old-job'], State: 'exited' }
const requests: { url: string; auth?: string; redirect?: string }[] = []
const realFetch = globalThis.fetch
globalThis.fetch = (async (url: string, init?: RequestInit) => {
  requests.push({ url, auth: new Headers(init?.headers).get('authorization') ?? undefined, redirect: init?.redirect })
  if (url === 'https://pve.test/api2/json/cluster/resources') return Response.json({ data: resources })
  if (url.endsWith('/rrddata?timeframe=day&cf=AVERAGE')) return Response.json({ data: rrd })
  if (url === 'http://docker.test/containers/json?all=1') return Response.json([...dockerList, exited])
  if (url.startsWith('http://docker.test/containers/')) return Response.json(dockerStats)
  return new Response('{}', { status: 404 })
}) as typeof fetch
after(() => { globalThis.fetch = realFetch })

const { hostMetrics, parseRrd, pve, rrdPath } = await import('./proxmox.ts')
const { cpuPercent, memUsage, toContainer } = await import('./docker.ts')
const { largestPool } = await import('./truenas.ts')
const { initHosts, hostsMiddleware } = await import('./hosts.ts')

const GiB = 2 ** 30
const byId = (id: string) => resources.find((r: { id: string }) => r.id === id)

test('the Proxmox node reports CPU, memory, its root disk and uptime', () => {
  const m = hostMetrics(byId('node/pve'))
  assert.equal(m.cpu.total.toFixed(2), '3.58')
  assert.equal(m.cpu.cpucore, 8)
  assert.deepEqual(m.mem, { percent: 62.5, used: 20 * GiB, total: 32 * GiB })
  assert.deepEqual(m.fs, { percent: 50, used: 50 * GiB, size: 100 * GiB })
  assert.equal(m.uptime, 3_600_000)
  assert.equal(m.netTotal, undefined, 'cluster/resources has no traffic counters for a node')
})

test('a VM has no disk use without its guest agent, but has traffic counters; a container has both', () => {
  const vm = hostMetrics(byId('qemu/201'))
  assert.equal(vm.fs, undefined)
  assert.deepEqual(vm.netTotal, { rx: 130_000_000_000, tx: 50_000_000_000 })
  assert.equal(vm.cpu.cpucore, 4)
  assert.equal(hostMetrics(byId('lxc/202')).fs?.used, 6 * GiB)
})

test('a stopped guest is an error, not a host at 0%', () => {
  assert.throws(() => hostMetrics({ ...byId('qemu/200'), status: 'stopped' }), /qemu\/200 is stopped/)
})

test('RRD rows become per-minute series, skipping a row Proxmox has not filled yet', () => {
  const h = parseRrd([...rrd, { time: rrd.at(-1).time + 60 }])
  assert.equal(h.ts.length, 3)
  assert.deepEqual(h.ts, rrd.map((r: { time: number }) => r.time))
  assert.equal(h.cpu[0], Math.round(rrd[0].cpu * 10_000) / 100)
  assert.equal(h.rx[0], Math.round(rrd[0].netin))
  assert.equal(h.tx[2], Math.round(rrd[2].netout))
  assert.equal(rrdPath(byId('node/pve')), '/nodes/pve/rrddata?timeframe=day&cf=AVERAGE')
  assert.equal(rrdPath(byId('qemu/201')), '/nodes/pve/qemu/201/rrddata?timeframe=day&cf=AVERAGE')
})

test('a container reads its name, image, state, CPU and memory from the Engine API', () => {
  assert.deepEqual(toContainer(dockerList[0], dockerStats), {
    id: dockerList[0].Id,
    name: 'web',
    image: 'example/web:latest',
    running: true,
    cpu: 0,
    mem: 47812608,
  })
  const old = toContainer(exited, null)
  assert.deepEqual([old.name, old.running, old.cpu, old.mem], ['old-job', false, null, null])
})

test('container CPU is the share of host CPU time across online CPUs, as docker stats shows it', () => {
  const sample = (total: number, system: number) =>
    ({ cpu_usage: { total_usage: total }, system_cpu_usage: system, online_cpus: 6 })
  assert.equal(cpuPercent({ cpu_stats: sample(3e9, 12e9), precpu_stats: sample(1e9, 6e9) }), 200)
  assert.equal(cpuPercent({ cpu_stats: sample(3e9, 12e9), precpu_stats: {} }), null, 'no previous sample, no rate')
  assert.equal(memUsage({ memory_stats: { usage: 1000, stats: { total_inactive_file: 300 } } }), 700, 'cgroup v1')
  assert.equal(memUsage({ memory_stats: { usage: 1000, stats: { inactive_file: 200 } } }), 800, 'cgroup v2')
})

test('TrueNAS disk is the pool root dataset holding the most data', () => {
  const datasets = fixture('truenas-pool-datasets.json')
  const tank = datasets[0]
  const used = tank.used.parsed, size = used + tank.available.parsed
  const expected = { percent: used / size * 100, used, size }
  assert.deepEqual(largestPool(datasets), expected)
  const flat = [...tank.children, { id: 'small', used: { parsed: 1 }, available: { parsed: 9 } }, tank]
  assert.deepEqual(largestPool(flat), expected, 'children in a flat list are not pools')
  assert.throws(() => largestPool([]), /no pools/)
})

async function get(url: string): Promise<any> {
  const body = await new Promise<string>(resolve => {
    const res = { setHeader() {}, end: resolve } as unknown as ServerResponse
    const run = (i: number) => hostsMiddleware[i]({ url } as IncomingMessage, res, () => run(i + 1))
    run(0)
  })
  return JSON.parse(body)
}

test('the host endpoints answer per configured host, with an error for a host they cannot read', async () => {
  initHosts([
    { key: 'proxmox', name: 'Proxmox', proxmox: 'node/pve' },
    { key: 'docker', name: 'Docker VM', proxmox: 'qemu/201', docker: 'http://docker.test' },
    { key: 'truenas', name: 'TrueNAS', proxmox: 'qemu/200', truenas: true },
    { key: 'gone', name: 'Gone', proxmox: 'qemu/999' },
  ])

  const hosts = await get('/api/hosts')
  assert.equal(hosts.proxmox.cpu.cpucore, 8)
  assert.equal(hosts.docker.fs, undefined)
  assert.equal(hosts.truenas.fs, undefined, 'TrueNAS is not configured here, so its disk is left out')
  assert.equal(hosts.truenas.mem.used, 7 * GiB)
  assert.deepEqual(hosts.gone, { error: 'Proxmox has no resource qemu/999' })
  const pveAuth = requests.filter(r => r.url.startsWith('https://pve.test')).map(r => r.auth)
  assert.deepEqual([...new Set(pveAuth)], ['PVEAPIToken=nexus@pve!test=not-a-secret'])

  const history = await get('/api/hosts/history')
  assert.equal(history.docker.cpu.length, 3)
  assert.ok(requests.some(r => r.url.endsWith('/api2/json/nodes/pve/qemu/201/rrddata?timeframe=day&cf=AVERAGE')))

  const containers = await get('/api/containers')
  assert.deepEqual(Object.keys(containers), ['docker'], 'only hosts with a docker URL')
  assert.deepEqual(containers.docker.map((c: { name: string; running: boolean }) => [c.name, c.running]),
                   [['web', true], ['worker', true], ['old-job', false]])
  const statsCalls = requests.filter(r => r.url.includes('/stats?stream=false')).map(r => r.url)
  assert.equal(statsCalls.length, 2, 'stats only for running containers')
  assert.deepEqual([...new Set(requests.map(r => r.redirect))], ['error'], 'no upstream redirect is followed')
})

test('the Proxmox token is never sent without TLS', async () => {
  process.env.PROXMOX_URL = 'http://pve.test'
  try {
    await assert.rejects(pve('/cluster/resources'), /PROXMOX_URL must start with https:\/\//)
  } finally {
    process.env.PROXMOX_URL = 'https://pve.test'
  }
  assert.ok(!requests.some(r => r.url.startsWith('http://pve.test')), 'nothing went out over plain HTTP')
})
