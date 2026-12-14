import assert from 'node:assert/strict'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { after, test } from 'node:test'
import express from 'express'

process.env.NEXUS_HEARTBEAT_TOKEN = 'test-token'
process.env.NEXUS_API_TOKEN = 'admin-token'
const { heartbeatMiddleware, heartbeats, initHeartbeats } = await import('./heartbeat.ts')

const MIN = 60_000
const started = Date.now() - 2 * MIN
initHeartbeats([
  { job: 'backup', name: 'Nightly backup', interval: 60, grace: 30 },
  { job: 'hourly', interval: 3600 },
  { job: 'bad id', interval: 60 },
  { job: 'no-interval' } as never,
  { job: 'text-interval', interval: '60' } as never,
  { job: 5, interval: 60 } as never,
  null as never,
], started)

const server = express().use(heartbeatMiddleware).listen(0, '127.0.0.1')
await once(server, 'listening')
after(() => server.close())
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
const backup = (now?: number) => heartbeats(now).find(j => j.job === 'backup')!

test('only valid jobs are tracked, and one is late once interval plus grace passes without a beat', () => {
  assert.deepEqual(heartbeats().map(j => j.job), ['backup', 'hourly'])
  const hourly = heartbeats(started + 3_600_001).find(j => j.job === 'hourly')!
  assert.deepEqual([hourly.name, hourly.late], ['hourly', true], 'grace defaults to 0 and name to the job id')
  assert.equal(backup(started + 90_000).late, false, 'on the deadline is still on time')
  assert.equal(backup(started + 90_001).late, true)
  assert.equal(backup().late, true, 'no beat in the two minutes since start')
  assert.equal(backup().lastBeat, undefined)
})

test('a beat needs the heartbeat token, then resets the deadline; GET works like POST', async () => {
  assert.equal((await fetch(`${base}/api/heartbeat/backup`, { method: 'POST' })).status, 401)
  const wrong = await fetch(`${base}/api/heartbeat/backup`, { method: 'POST', headers: { 'X-Nexus-Token': 'nope' } })
  assert.equal(wrong.status, 401)
  const admin = await fetch(`${base}/api/heartbeat/backup`, { headers: { 'X-Nexus-Token': 'admin-token' } })
  assert.equal(admin.status, 401, 'the wake and shutdown token is not a heartbeat token')
  assert.equal(backup().late, true, 'a refused beat changes nothing')

  const ok = await fetch(`${base}/api/heartbeat/backup`, { method: 'POST', headers: { 'X-Nexus-Token': 'test-token' } })
  assert.deepEqual([ok.status, await ok.json()], [200, { ok: true }])
  const beatAt = backup().lastBeat!
  assert.ok(Date.now() - beatAt < 5_000)
  assert.equal(backup().late, false)
  assert.equal(backup(beatAt + 90_000).late, false)
  assert.equal(backup(beatAt + 90_001).late, true)

  const viaGet = await fetch(`${base}/api/heartbeat/backup`, { headers: { 'X-Nexus-Token': 'test-token' } })
  assert.equal(viaGet.status, 200)
  assert.ok(backup().lastBeat! >= beatAt)
})

test('an unknown job is a 404, but only to a caller with the token', async () => {
  assert.equal((await fetch(`${base}/api/heartbeat/nope`)).status, 401)
  assert.equal((await fetch(`${base}/api/heartbeat/nope`, { headers: { 'X-Nexus-Token': 'test-token' } })).status, 404)
})

test('without NEXUS_HEARTBEAT_TOKEN, beats are refused with 503, even with NEXUS_API_TOKEN set', async () => {
  delete process.env.NEXUS_HEARTBEAT_TOKEN
  try {
    const res = await fetch(`${base}/api/heartbeat/backup`, { headers: { 'X-Nexus-Token': 'admin-token' } })
    assert.equal(res.status, 503)
  } finally {
    process.env.NEXUS_HEARTBEAT_TOKEN = 'test-token'
  }
})

test('GET /api/heartbeats lists each job for the UI', async () => {
  const list = await (await fetch(`${base}/api/heartbeats`)).json() as ReturnType<typeof heartbeats>
  assert.deepEqual(list.map(j => [j.job, j.name, j.interval, j.late]),
                   [['backup', 'Nightly backup', 60, false], ['hourly', 'hourly', 3600, false]])
})
