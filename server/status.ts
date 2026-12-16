/**
 * Server-side service checks. Checks every service (its check URL, else its href) on a timer and
 * keeps a short history, so status reflects real HTTP responses (a 502
 * is down) and is the same for every viewer.
 */

import { fmtTime, observe } from './alerts.ts'
import { checkSyncs } from './hosts.ts'
import { jsonEndpoint } from './http.ts'
import { logger } from './log.ts'

const log = logger('status')
const INTERVAL_MS = 30_000
const TIMEOUT_MS = 5_000
const HISTORY = 30
const HC_INTERVAL_MS = 5 * 60_000

export interface Check { up: boolean; latency: number | null; at: number; code?: number }

type Target = [href: string, url: string, name: string]

/** Per href: the last HISTORY checks, and when the current outage began (it can be older than the window). */
export interface ServiceHistory { history: Check[]; downSince?: number }

const services = new Map<string, ServiceHistory>()
let loopDoneAt = 0

export async function check(href: string): Promise<Check> {
  const start = performance.now()
  try {
    // redirect: 'manual' so a login redirect counts as up without following it
    const res = await fetch(href, { redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) })
    await res.body?.cancel()
    return { up: res.status < 500, latency: Math.round(performance.now() - start), at: Date.now(), code: res.status }
  } catch {
    return { up: false, latency: null, at: Date.now() }
  }
}

const outcome = (c: Check) => c.code ? `HTTP ${c.code}` : 'no response'

export async function runAll(targets: Target[]): Promise<void> {
  const results = await Promise.all(targets.map(async ([href, url, name]) => [href, name, await check(url)] as const))
  for (const [href, name, c] of results) {
    const since = services.get(href)?.downSince ?? c.at
    record(href, c)
    observe(href, name, c.up, c.up
      ? `${href} answered again at ${fmtTime(c.at)} (${outcome(c)}, ${c.latency} ms). It failed from ${fmtTime(since)}.`
      : `${href} has been failing since ${fmtTime(since)}. Last check: ${outcome(c)} at ${fmtTime(c.at)}.`)
  }
  await checkSyncs()
  loopDoneAt = Date.now()
}

export async function pingHealthchecks(url: string, lastLoop = loopDoneAt, now = Date.now()): Promise<boolean> {
  if (now - lastLoop > HC_INTERVAL_MS) return false
  const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) })
  await res.body?.cancel()
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return true
}

export function record(href: string, c: Check): void {
  const s = services.get(href) ?? { history: [] }
  if (c.up) {
    delete s.downSince
  } else if (s.downSince === undefined) {
    s.downSince = c.at
    if (s.history.at(-1)?.up) log.warn(`${href} went down`, { code: c.code })
  }
  s.history = [...s.history, c].slice(-HISTORY)
  services.set(href, s)
}

export function healthchecksUrl({ HC_PING_KEY, HC_PING_SLUG } = process.env): string | null {
  if (!HC_PING_KEY || !HC_PING_SLUG) return null
  return `https://hc-ping.com/${encodeURIComponent(HC_PING_KEY)}/${encodeURIComponent(HC_PING_SLUG)}`
}

export function initStatus(targets: Target[]): void {
  const loop = () => runAll(targets).catch((err: Error) => log.error(`Check loop failed: ${err.message}`))
  loop()
  setInterval(loop, INTERVAL_MS).unref()
  if (targets.length) log.info(`Checking ${targets.length} services every ${INTERVAL_MS / 1000}s`)
  const hcUrl = healthchecksUrl()
  if (!hcUrl) return
  setInterval(() => {
    pingHealthchecks(hcUrl)
      .then(sent => sent || log.warn('Skipped the Healthchecks.io ping: the check loop has not finished in 5 minutes'))
      .catch((err: Error) => log.warn(`Healthchecks.io ping failed: ${err.message}`))
  }, HC_INTERVAL_MS).unref()
  log.info('Pinging Healthchecks.io every 5 minutes while the check loop runs')
}

export const statusMiddleware = jsonEndpoint('/api/status', async () => Object.fromEntries(services), log)
