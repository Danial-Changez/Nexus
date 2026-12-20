import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import {
  check, healthchecksUrl, initStatus, pingHealthchecks, record, runAll, statusMiddleware, type ServiceHistory,
} from './status.ts'

test('a service is up unless it answers 5xx or does not answer at all', async () => {
  const server = createServer((req, res) => {
    const code = req.url === '/login' ? 302 : req.url === '/auth' ? 401 : req.url === '/bad' ? 502 : 200
    res.writeHead(code, code === 302 ? { Location: '/x' } : {}).end()
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  try {
    assert.equal((await check(`${base}/ok`)).up, true)

    const login = await check(`${base}/login`)
    assert.equal(login.up, true, 'a login redirect counts as up')
    assert.equal(login.code, 302)

    assert.equal((await check(`${base}/auth`)).up, true, 'a 401 still means the service answered')

    const bad = await check(`${base}/bad`)
    assert.equal(bad.up, false)
    assert.equal(bad.code, 502)

    const dead = await check('http://127.0.0.1:1')
    assert.equal(dead.up, false)
    assert.equal(dead.latency, null)
  } finally {
    server.close()
  }
})

/** Read one service's entry the way the browser does, through GET /api/status. */
async function statusFor(href: string): Promise<ServiceHistory> {
  const body = await new Promise<string>(resolve => {
    const res = { setHeader() {}, end: resolve } as unknown as ServerResponse
    statusMiddleware({ url: '/api/status' } as IncomingMessage, res, () => {})
  })
  return JSON.parse(body)[href]
}

test('an outage longer than the history window keeps its real start time', async () => {
  const href = 'http://long-outage.test'
  record(href, { up: true, latency: 5, at: 0 })
  for (let i = 1; i <= 40; i++) record(href, { up: false, latency: null, at: i * 30_000 })

  const down = await statusFor(href)
  assert.equal(down.history.length, 30, 'history is still capped at 30 checks')
  assert.equal(down.downSince, 30_000, 'the outage began at the first failed check, 40 checks ago')

  record(href, { up: true, latency: 5, at: 41 * 30_000 })
  assert.equal((await statusFor(href)).downSince, undefined, 'recovery clears it')
})

test('a service with a check URL is checked there but reported under its href', async () => {
  const server = createServer((_req, res) => res.writeHead(200).end()).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const href = 'http://127.0.0.1:1/behind-sign-in'
  try {
    initStatus([[href, `http://127.0.0.1:${(server.address() as AddressInfo).port}/ping`, 'Behind sign-in']])
    let status: ServiceHistory | undefined
    for (let i = 0; i < 50 && !status; i++) {
      await new Promise(resolve => setTimeout(resolve, 20))
      status = await statusFor(href)
    }
    assert.equal(status?.history.at(-1)?.up, true, 'the dead href was not the URL checked')
  } finally {
    server.close()
  }
})

test('Healthchecks.io is pinged only when the check loop finished in the last 5 minutes', async () => {
  const pings: string[] = []
  const server = createServer((req, res) => {
    pings.push(req.url ?? '')
    res.writeHead(req.url === '/gone' ? 404 : 200).end('OK')
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const now = Date.now()
  try {
    assert.equal(await pingHealthchecks(`${url}/ping`, now - 30_000, now), true)
    assert.equal(await pingHealthchecks(`${url}/ping`, now - 5 * 60_000, now), true, 'one interval ago still counts')
    assert.equal(await pingHealthchecks(`${url}/ping`, now - 5 * 60_000 - 1, now), false)
    assert.equal(await pingHealthchecks(`${url}/ping`, 0, now), false, 'a loop that never finished')
    assert.deepEqual(pings, ['/ping', '/ping'])
    await assert.rejects(pingHealthchecks(`${url}/gone`, now, now), /HTTP 404/)
  } finally {
    server.close()
  }
})

test('the Healthchecks.io URL is built from the ping key and slug, and is off without both', () => {
  assert.equal(healthchecksUrl({ HC_PING_KEY: 'k/y', HC_PING_SLUG: 'nexus' }), 'https://hc-ping.com/k%2Fy/nexus')
  assert.equal(healthchecksUrl({ HC_PING_KEY: 'key' }), null)
  assert.equal(healthchecksUrl({ HC_PING_SLUG: 'nexus' }), null)
})

test('a failing service whose container Arcane lists as stopped sends no down alert for 10 min; a running one does', async () => {
  const server = createServer((_req, res) => res.writeHead(502).end()).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const seen: [string, boolean][] = []
  const notify = (key: string, _label: string, ok: boolean) => { seen.push([key, ok]) }
  try {
    await runAll([['https://web.test', url, 'Web', 'web'], ['https://api.test', url, 'Api', 'api'],
                  ['https://bare.test', url, 'Bare']], notify, async () => new Set(['web']))
    assert.deepEqual(seen, [['https://api.test', false], ['https://bare.test', false]])

    seen.length = 0
    await runAll([['https://web.test', url, 'Web', 'web']], notify, () => Promise.reject(new Error('Arcane down')))
    assert.deepEqual(seen, [['https://web.test', false]], 'without the Arcane list, Nexus alerts as before')

    seen.length = 0
    record('https://old.test', { up: false, latency: null, at: Date.now() - 11 * 60_000 })
    await runAll([['https://old.test', url, 'Old', 'old']], notify, async () => new Set(['old']))
    assert.deepEqual(seen, [['https://old.test', false]], 'after 10 min down, Nexus mails even while the container is stopped')
  } finally {
    server.close()
  }
})
