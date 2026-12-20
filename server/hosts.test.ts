import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { after, test } from 'node:test'

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'))
const resources = fixture('proxmox-cluster-resources.json')
const rrd = fixture('proxmox-node-rrddata.json')
const arcaneList = fixture('arcane-containers.json')

process.env.PROXMOX_URL = 'https://pve.test'
process.env.PROXMOX_TOKEN_ID = 'nexus@pve!test'
process.env.PROXMOX_TOKEN_SECRET = 'not-a-secret'
process.env.ARCANE_URL = 'http://arcane.test'
process.env.ARCANE_API_KEY = 'arc-key'
const requests: { url: string; auth?: string; key?: string; redirect?: string }[] = []
const realFetch = globalThis.fetch
globalThis.fetch = (async (url: string, init?: RequestInit) => {
  const headers = new Headers(init?.headers)
  requests.push({ url, auth: headers.get('authorization') ?? undefined, key: headers.get('x-api-key') ?? undefined,
                  redirect: init?.redirect })
  if (url === 'https://pve.test/api2/json/cluster/resources') return Response.json({ data: resources })
  if (url.endsWith('/rrddata?timeframe=day&cf=AVERAGE')) return Response.json({ data: rrd })
  if (url.includes('/containers?') && url.includes('sort=')) {
    return Response.json({ success: false, error: 'permission denied: containers:read' }, { status: 403 })
  }
  if (url === 'http://arcane.test/api/agents/0/containers?limit=-1') return Response.json(arcaneList)
  if (url === 'http://arcane.test/api/agents/0/gitops/syncs?limit=-1') return Response.json({ success: true, data: [
    { name: 'nexus', lastSyncStatus: 'success', lastSyncAt: '2026-12-15T12:00:00Z' },
    { name: 'auth', lastSyncStatus: 'failed', lastSyncError: 'compose file not found' },
    { name: 'backrest', lastSyncStatus: 'conflict' },
    { name: 'media-dl', lastSyncStatus: 'pending' },
    { name: 'thingport' },
  ] })
  if (url === 'http://arcane.test/api/agents/drift/gitops/syncs?limit=-1') return Response.json({ success: true, data: [
    { name: 'edited', lastSyncStatus: 'success', drift: { configuration: ['Modified: compose.yaml'], runtime: [] } },
    { name: 'stopped', lastSyncStatus: 'success', drift: { configuration: null, runtime: ['app: exited'] } },
    { name: 'broken', lastSyncStatus: 'failed', lastSyncError: 'boom', drift: { configuration: ['Missing: a'] } },
  ] })
  if (url === 'http://arcane.test/api/agents/0/images/updates/summary') {
    return Response.json({ success: true, data: { totalImages: 9, imagesWithUpdates: 2, digestUpdates: 1, errorsCount: 0 } })
  }
  return new Response('{}', { status: 404 })
}) as typeof fetch
after(() => { globalThis.fetch = realFetch })

const { hostMetrics, parseRrd, pve, rrdPath } = await import('./proxmox.ts')
const { listSyncs, toContainer } = await import('./arcane.ts')
const { largestPool } = await import('./truenas.ts')
const { checkSyncs, initHosts, hostsMiddleware, notRunningAnywhere } = await import('./hosts.ts')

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

test('a container reads its name, image, state, CPU and memory from the Arcane list sample', () => {
  const [web, old] = arcaneList.data
  assert.deepEqual(toContainer(web), {
    id: web.id,
    name: 'web',
    image: 'example/web:latest',
    running: true,
    cpu: 12.5,
    mem: 47812608,
  })
  assert.deepEqual(toContainer({ ...old, names: null }), {
    id: old.id,
    name: old.id.slice(0, 12),
    image: 'example/job:latest',
    running: false,
    cpu: null,
    mem: null,
  }, 'a stopped container has no sample')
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
    { key: 'docker', name: 'Docker VM', proxmox: 'qemu/201', arcane: '0' },
    { key: 'truenas', name: 'TrueNAS', proxmox: 'qemu/200', truenas: true },
    { key: 'gone', name: 'Gone', proxmox: 'qemu/999', arcane: 'down' },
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
  assert.deepEqual(Object.keys(containers), ['docker', 'gone'], 'only hosts with an Arcane environment')
  assert.deepEqual(containers.gone, { error: 'HTTP 404' })
  assert.deepEqual(containers.docker.map((c: { name: string; running: boolean }) => [c.name, c.running]),
                   [['web', true], ['old-job', false]])
  const arcaneCalls = requests.filter(r => r.url.startsWith('http://arcane.test'))
  assert.equal(arcaneCalls.length, 2, 'one list call per environment, no per-container stats call')
  assert.equal(arcaneCalls[0].key, 'arc-key')

  assert.deepEqual(await get('/api/updates'), { docker: 2, gone: { error: 'HTTP 404' } },
                   'Arcane\'s update count per host with an environment, an error where Arcane fails')
  await checkSyncs()
  assert.deepEqual(await get('/api/syncs'), [
    { host: 'Docker VM', name: 'nexus', ok: true, status: 'success', at: '2026-12-15T12:00:00Z' },
    { host: 'Docker VM', name: 'auth', ok: false, status: 'failed', error: 'compose file not found' },
    { host: 'Docker VM', name: 'backrest', ok: false, status: 'conflict' },
    { host: 'Docker VM', name: 'media-dl', ok: true, status: 'pending' },
    { host: 'Docker VM', name: 'thingport', ok: true, status: 'pending' },
  ], 'the host Arcane cannot answer for adds no syncs')
  assert.ok(requests.filter(r => r.url.startsWith('http://arcane.test')).every(r => r.key === 'arc-key'))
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

test('a container counts as stopped only when no host lists a running container of that name', () => {
  const c = (name: string, running: boolean) => ({ id: name, name, image: 'x', running, cpu: null, mem: null })
  const quiet = notRunningAnywhere([[c('pihole', true), c('job', false)], [c('pihole', false), c('web', false)]])
  assert.deepEqual([...quiet].sort(), ['job', 'web'], 'the primary Pi-hole still runs, so its outage is not muted')
})

test('a sync with edited files is not ok, stopped containers alone are', async () => {
  const [edited, stopped, broken] = await listSyncs('drift', 'Docker VM')
  assert.deepEqual([edited.ok, edited.status, edited.error], [false, 'drift', 'Modified: compose.yaml'])
  assert.deepEqual([stopped.ok, stopped.status, stopped.error], [true, 'success', undefined])
  assert.deepEqual([broken.ok, broken.status, broken.error], [false, 'failed', 'boom'])
})
