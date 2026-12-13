import assert from 'node:assert/strict'
import { after, test } from 'node:test'

process.env.PIHOLE_URL = 'http://pihole.test'
process.env.PIHOLE_PASSWORD = 'pw'
const pihole = { password: false, rejectLogin: false, validSid: null as string | null, issued: 0, logins: 0 }
const sent: Record<string, string>[] = []
const realFetch = globalThis.fetch
globalThis.fetch = (async (url: string, init?: RequestInit) => {
  const headers = Object.fromEntries(new Headers(init?.headers).entries())
  if (url.endsWith('/api/auth')) {
    pihole.logins++
    if (pihole.rejectLogin) return Response.json({ session: { valid: false, sid: null } })
    if (!pihole.password) return Response.json({ session: { valid: true, sid: null } })
    pihole.validSid = `sid-${++pihole.issued}`
    return Response.json({ session: { valid: true, sid: pihole.validSid } })
  }
  sent.push(headers)
  if (pihole.password && headers.sid !== pihole.validSid) return new Response('{}', { status: 401 })
  return Response.json({ queries: { total: 1 } })
}) as typeof fetch
after(() => { globalThis.fetch = realFetch })
const { piholeRequest } = await import('./pihole-proxy.ts')

test('a Pi-hole without a password needs one login and no sid', async () => {
  await piholeRequest('/stats/summary')
  await piholeRequest('/stats/summary')
  assert.equal(pihole.logins, 1)
  assert.ok(sent.every(h => !('sid' in h)))
})

test('once a password is set, a 401 leads to one new login that sends the sid', async () => {
  pihole.password = true
  assert.deepEqual(await piholeRequest('/stats/summary'), { queries: { total: 1 } })
  assert.equal(pihole.logins, 2)
  assert.equal(sent.at(-1)?.sid, 'sid-1')
})

test('an expired session is replaced instead of reused', async () => {
  pihole.validSid = 'expired'
  assert.deepEqual(await piholeRequest('/stats/summary'), { queries: { total: 1 } })
  assert.equal(pihole.logins, 3)
  assert.equal(sent.at(-1)?.sid, 'sid-2')
})

test('a login Pi-hole does not accept is an error, not a session', async () => {
  pihole.rejectLogin = true
  pihole.validSid = 'expired'
  await assert.rejects(piholeRequest('/stats/summary'), /No session ID returned/)
})
