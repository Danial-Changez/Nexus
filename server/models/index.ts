/**
 * Model discovery for the Models page: one search over several 3D-model
 * sites, merged into a single list.
 *
 * GET /api/models/search?q=&cat=&sort=&free=&src=&page=
 *
 * Printables and MakerWorld need no account. MyMiniFactory and Cults3D join
 * when their keys are set, and with a Thingport token the first
 * page of Trending also lists what is trending on every other site Thingport
 * supports. Each distinct upstream request is cached for 10 minutes (a failed
 * one for 60 seconds) and each site has a request cap, so neither a scrolling
 * tab nor a misbehaving client on the LAN can get the home IP rate-limited.
 */

import type { IncomingMessage, ServerResponse } from 'http'
import { logger } from '../log.ts'
import catalog from './catalog.json' with { type: 'json' }
import { CATEGORIES, COUNT_SORT, isCountSort, type Model, type SearchParams, type Site, type Sort, type UpstreamRequest } from './common.ts'
import { cults3d } from './cults3d.ts'
import { makerworld } from './makerworld.ts'
import { myminifactory } from './myminifactory.ts'
import { printables } from './printables.ts'
import { importBase, moreSites } from './thingport.ts'

const log = logger('models')

const MAX_PAGE = 40
const CACHE_TTL_MS = 10 * 60_000
const FAILURE_TTL_MS = 60_000
const CACHE_MAX = 500
/** How long the first page waits for Thingport's lists; a slower one keeps loading into the cache */
export const MORE_SITES_WAIT_MS = 3_000

const direct = [printables, makerworld, myminifactory, cults3d].filter(s => s.enabled)
const more = moreSites(direct.map(s => s.key))
/** Configured sites, in the order their results interleave */
export const SITES: Site[] = more.enabled ? [...direct, more] : direct
const SORTS = catalog.sorts.map(s => s.key as Sort)

export interface SearchResult {
  items: Model[]
  /** Per site key: why it failed */
  errors: Record<string, string>
  notes: string[]
  importBase: string | null
  /** The sites this server can search, for the page's toggles */
  sites: { key: string; label: string; hint?: string }[]
  /** Some site still returned models for this page (before Free only), so the next page may have more */
  hasMore: boolean
}

/** Query string -> params, with every value clamped to what the upstreams accept. */
export function parseParams(qs: URLSearchParams): SearchParams {
  const get = (k: string) => (qs.get(k) ?? '').trim()
  const sort = get('sort') as Sort
  const wanted = new Set(get('src').split(','))
  const src = SITES.map(s => s.key).filter(k => wanted.has(k))
  const page = Number.parseInt(get('page'), 10)
  return {
    q: get('q').slice(0, 100),
    cat: CATEGORIES.has(get('cat')) ? get('cat') : '',
    sort: SORTS.includes(sort) ? sort : 'trending',
    free: ['1', 'true', 'on'].includes(get('free')),
    src: src.length ? src : SITES.map(s => s.key),
    page: Number.isFinite(page) ? Math.min(Math.max(page, 0), MAX_PAGE) : 0,
  }
}

// ── Cache and per-site caps ─────────────────────────────────────────────

const cache = new Map<string, { expires: number; value: Promise<Model[]> }>()
const used = new Map<string, { windowStart: number; inWindow: number; day: string; today: number }>()

/** Count one upstream request against the site's caps; the cap that's reached, or null. */
function capReached(site: Site): 'minute' | 'day' | null {
  const now = Date.now()
  const day = new Date(now).toISOString().slice(0, 10)
  const u = used.get(site.key) ?? { windowStart: now, inWindow: 0, day, today: 0 }
  if (now - u.windowStart >= 60_000) Object.assign(u, { windowStart: now, inWindow: 0 })
  if (u.day !== day) Object.assign(u, { day, today: 0 })
  used.set(site.key, u)
  if (site.perDay !== undefined && u.today >= site.perDay) return 'day'
  if (u.inWindow >= site.perMinute) return 'minute'
  u.inWindow++
  u.today++
  return null
}

function cachedRun(site: Site, req: UpstreamRequest): Promise<Model[]> {
  const hit = cache.get(req.key)
  if (hit && hit.expires > Date.now()) return hit.value
  if (req.unavailable) return Promise.reject(new Error(req.unavailable))
  const cap = capReached(site)
  // Not cached: a refusal costs nothing upstream, and caching it would let one client fill the cache with them
  if (cap) return Promise.reject(new Error(`Nexus paused ${site.label} requests to stay under its limit; try again ${cap === 'day' ? 'tomorrow (UTC)' : 'in a minute'}`))
  if (cache.size >= CACHE_MAX) cache.clear() // ponytail: wholesale clear; an LRU if this ever matters
  const value = req.run()
  const entry = { expires: Date.now() + CACHE_TTL_MS, value }
  cache.set(req.key, entry)
  // A failure is kept for a minute too, so a rate-limited or down site isn't retried on every scroll
  value.catch(() => { entry.expires = Date.now() + FAILURE_TTL_MS })
  return value
}

const LATE = Symbol('late')
const deadline = (ms: number) => new Promise<typeof LATE>(resolve => setTimeout(resolve, ms, LATE).unref())

// ── Merge and endpoint ──────────────────────────────────────────────────

/**
 * Interleave each list's own ranking, since popularity scores aren't
 * comparable across sites. "Newest" sorts the page by date, and the count
 * sorts by that count (a site that doesn't report it goes last).
 */
function merge(results: Model[][], sort: Sort): Model[] {
  if (sort === 'newest') return results.flat().sort((a, b) => b.date.localeCompare(a.date))
  if (isCountSort(sort)) {
    const field = COUNT_SORT[sort]
    return results.flat().sort((a, b) => (b[field] ?? -1) - (a[field] ?? -1))
  }
  const merged: Model[] = []
  const longest = Math.max(0, ...results.map(r => r.length))
  for (let i = 0; i < longest; i++) for (const r of results) if (i < r.length) merged.push(r[i])
  return merged
}

async function search(p: SearchParams): Promise<SearchResult> {
  const chosen = SITES.filter(s => p.src.includes(s.key))
  const requests = chosen.flatMap(site => site.requests(p).map(req => ({ site, req })))
  // Thingport's lists race a short deadline so one slow site can't hold up the page; a late one
  // keeps loading into the cache and shows next time
  const settled = await Promise.allSettled(requests.map(({ site, req }) =>
    site.key === 'more' ? Promise.race([cachedRun(site, req), deadline(MORE_SITES_WAIT_MS)]) : cachedRun(site, req)))
  const results: Model[][] = []
  const errors: Record<string, string> = {}
  const failedBySite = new Map<string, string[]>()
  let late = 0
  settled.forEach((s, i) => {
    const { site, req } = requests[i]
    if (s.status === 'rejected') {
      errors[req.site] = s.reason instanceof Error ? s.reason.message : String(s.reason)
      failedBySite.set(site.key, [...(failedBySite.get(site.key) ?? []), `${req.site}: ${errors[req.site]}`])
    } else if (s.value === LATE) late++
    else results.push(s.value)
  })
  // One log line per site, not one per Thingport list
  for (const [site, failures] of failedBySite) log.warn(`${site} search failed: ${failures.join('; ')}`, { q: p.q, cat: p.cat, sort: p.sort, page: p.page })

  const notes = chosen.flatMap(s => s.notes?.(p) ?? [])
  if (late) notes.push(`${late} trending ${late === 1 ? 'list is' : 'lists are'} still loading from Thingport; ${late === 1 ? 'it shows' : 'they show'} when you open the page again.`)
  const items = merge(results, p.sort)
  return {
    // Printables and Cults3D filter by price upstream; the rest are filtered here
    items: p.free ? items.filter(m => m.free) : items,
    errors,
    notes,
    importBase,
    sites: SITES.map(({ key, label, hint }) => ({ key, label, hint })),
    hasMore: results.some(r => r.length > 0),
  }
}

export function modelsMiddleware(req: IncomingMessage, res: ServerResponse, next: () => void): void {
  const raw = req.url ?? ''
  const qAt = raw.indexOf('?')
  // Match the path before parsing anything, so malformed URLs on other routes stay their problem
  if (req.method !== 'GET' || (qAt === -1 ? raw : raw.slice(0, qAt)) !== '/api/models/search') return next()
  search(parseParams(new URLSearchParams(qAt === -1 ? '' : raw.slice(qAt + 1))))
    .then(data => {
      res.setHeader('Content-Type', 'application/json')
      res.setHeader('Cache-Control', 'no-store')
      res.end(JSON.stringify(data))
    })
    .catch((err: Error) => {
      log.error(`search failed: ${err.message}`)
      res.statusCode = 500
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ error: err.message }))
    })
}
