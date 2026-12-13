/**
 * Shared upstream-fetch helpers: fetchJson adds a timeout, and polled
 * aggregate endpoints can be wrapped in a short TTL cache so
 * multiple open dashboards don't multiply upstream load.
 */

import { createHash, timingSafeEqual } from 'crypto'
import type { IncomingMessage, ServerResponse } from 'http'
import type { Logger } from './log.ts'

export const DEFAULT_TIMEOUT_MS = 10_000

export async function fetchJson<T = any>(
  url: string,
  init: RequestInit = {},
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<T> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) }).catch((err: Error) => {
    const cause = err.cause as { code?: string; message?: string } | undefined
    throw cause ? new Error(`${err.message}: ${cause.code ?? cause.message}`) : err
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json() as Promise<T>
}

/**
 * Wraps an async producer with a TTL cache. Concurrent callers share the
 * in-flight promise; rejections are not cached so the next call retries.
 */
export function cached<T>(fn: () => Promise<T>, ttlMs: number): () => Promise<T> {
  let value: Promise<T> | null = null
  let expires = 0
  return () => {
    if (!value || Date.now() > expires) {
      expires = Date.now() + ttlMs
      const p = fn()
      value = p
      // Only drop the cache if a newer call hasn't replaced this promise
      p.catch(() => { if (value === p) value = null })
    }
    return value
  }
}

export function sendJson(res: ServerResponse, statusCode: number, data: unknown): void {
  res.statusCode = statusCode
  res.setHeader('Content-Type', 'application/json')
  res.end(JSON.stringify(data))
}

export function hasToken(req: IncomingMessage, res: ServerResponse, token: string | undefined, log: Logger,
                         disabled: string): boolean {
  if (!token) {
    sendJson(res, 503, { error: disabled })
    return false
  }
  const digest = (v: string) => createHash('sha256').update(v).digest()
  const sent = req.headers['x-nexus-token']
  if (typeof sent !== 'string' || !timingSafeEqual(digest(sent), digest(token))) {
    log.warn(`Unauthorized ${req.url} attempt`)
    sendJson(res, 401, { error: 'Invalid or missing API token' })
    return false
  }
  return true
}

/** Connect-style middleware answering one GET url with fn()'s JSON, 502 on error. */
export function jsonEndpoint(url: string, fn: () => Promise<unknown>, log: Logger) {
  return (req: IncomingMessage, res: ServerResponse, next: () => void): void => {
    if (req.url !== url) return next()
    fn()
      .then(data => sendJson(res, 200, data))
      .catch((err: Error) => {
        log.error(`${url} failed: ${err.message}`)
        sendJson(res, 502, { error: err.message })
      })
  }
}
