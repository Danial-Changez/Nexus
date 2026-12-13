/**
 * Proxies Pi-hole v6 API stats with server-side auth.
 */

import { cached, jsonEndpoint } from './http.ts'
import { logger } from './log.ts'

const log = logger('pihole')
const PIHOLE_URL = process.env.PIHOLE_URL || ''
const PIHOLE_PASSWORD = process.env.PIHOLE_PASSWORD || ''

let authHeaders: Record<string, string> | null = null
let authInflight: Promise<Record<string, string>> | null = null

async function authenticate(): Promise<Record<string, string>> {
  log.info('Authenticating with Pi-hole')
  const res = await fetch(`${PIHOLE_URL}/api/auth`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: PIHOLE_PASSWORD }),
    signal: AbortSignal.timeout(10_000),
  })
  if (!res.ok) throw new Error(`Pi-hole auth failed: ${res.status}`)
  const data: any = await res.json()
  const session = data.session
  if (!session?.valid && !session?.sid) throw new Error('No session ID returned')
  authHeaders = session.sid ? { sid: session.sid } : {}
  log.info('Pi-hole authenticated')
  return authHeaders
}

export async function piholeRequest(path: string, retry = true): Promise<any> {
  if (!PIHOLE_URL) throw new Error('Pi-hole not configured')
  if (authHeaders === null) {
    // Share one in-flight login: every login holds one of Pi-hole's limited API sessions
    authInflight ??= authenticate().finally(() => { authInflight = null })
    await authInflight
  }
  const sent = authHeaders
  const res = await fetch(`${PIHOLE_URL}/api${path}`, {
    headers: sent ?? {},
    signal: AbortSignal.timeout(10_000),
  })
  if (res.status === 401 && retry) {
    log.warn('Pi-hole session expired, re-authenticating')
    // A late 401 must not discard a session another request just created
    if (authHeaders === sent) authHeaders = null
    return piholeRequest(path, false)
  }
  if (!res.ok) throw new Error(`Pi-hole API error: ${res.status}`)
  return res.json()
}

// Short cache so several open dashboards share one upstream request
export const piholeMiddleware = jsonEndpoint('/api/pihole/stats', cached(async () => PIHOLE_URL ? piholeRequest('/stats/summary') : { error: 'Pi-hole not configured' }, 5_000), log)

