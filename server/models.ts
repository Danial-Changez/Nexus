/**
 * Model discovery for the Models page: one search over Printables and
 * MakerWorld, merged into a single list.
 *
 * GET /api/models/search?q=&cat=&sort=&free=&src=&page=
 *
 * Both sources are public reads that need no account: Printables' GraphQL
 * API and MakerWorld's search service on api.bambulab.com (the makerworld.com
 * copy sits behind Cloudflare). Each distinct upstream request is cached for
 * 10 minutes, a failed one for 60 seconds, and each site gets at most
 * UPSTREAM_PER_MINUTE requests a minute, so neither a scrolling tab nor a
 * misbehaving client on the LAN can get the home IP rate-limited.
 */

import type { IncomingMessage, ServerResponse } from 'http'
import { fetchJson } from './http.ts'
import { logger } from './log.ts'
import catalog from './models-catalog.json' with { type: 'json' }

const log = logger('models')

export const PAGE_SIZE = 24
const MAX_PAGE = 40
const CACHE_TTL_MS = 10 * 60_000
const FAILURE_TTL_MS = 60_000
const CACHE_MAX = 500
export const UPSTREAM_PER_MINUTE = 30
const PRINTABLES_API = 'https://api.printables.com/graphql/'
const MAKERWORLD_API = 'https://api.bambulab.com/v1/search-service/select'
const THINGPORT_URL = (process.env.THINGPORT_URL || '').replace(/\/+$/, '')

export type Source = 'printables' | 'makerworld'
type Sort = 'trending' | 'popular' | 'newest' | 'relevance'

const SOURCES = catalog.sources.map(s => s.key as Source)
const SORTS = catalog.sorts.map(s => s.key as Sort)
const CATEGORIES = new Map(catalog.categories.map(c => [c.key, c]))

export interface SearchParams {
  q: string
  cat: string
  sort: Sort
  free: boolean
  src: Source[]
  page: number
}

export interface Model {
  src: Source
  id: string
  title: string
  url: string
  image: string | null
  author: string
  likes: number
  downloads: number
  date: string
  free: boolean
}

export interface SearchResult {
  items: Model[]
  errors: Partial<Record<Source, string>>
  notes: string[]
  importBase: string | null
}

/** Query string -> params, with every value clamped to what the upstreams accept. */
export function parseParams(qs: URLSearchParams): SearchParams {
  const get = (k: string) => (qs.get(k) ?? '').trim()
  const sort = get('sort') as Sort
  const src = new Set(get('src').split(',').filter((s): s is Source => SOURCES.includes(s as Source)))
  const page = Number.parseInt(get('page'), 10)
  return {
    q: get('q').slice(0, 100),
    cat: CATEGORIES.has(get('cat')) ? get('cat') : '',
    sort: SORTS.includes(sort) ? sort : 'trending',
    free: ['1', 'true', 'on'].includes(get('free')),
    src: src.size ? SOURCES.filter(s => src.has(s)) : [...SOURCES],
    page: Number.isFinite(page) ? Math.min(Math.max(page, 0), MAX_PAGE) : 0,
  }
}

// Upstream JSON is untrusted: coerce every field before it reaches a sort or the page
const text = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '')
const count = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
const isoDate = (v: unknown) => {
  const d = new Date(typeof v === 'number' || typeof v === 'string' ? v : NaN)
  return Number.isNaN(d.getTime()) ? '' : d.toISOString()
}
const httpsUrl = (v: unknown) => (typeof v === 'string' && v.startsWith('https://') ? v : null)

// ── Printables ──────────────────────────────────────────────────────────

const PRINTABLES_QUERY = `
query Search($query: String!, $limit: Int, $offset: Int, $ordering: SearchChoicesEnum,
             $categoryId: ID, $paid: PaidEnum, $days: Int) {
  result: searchPrints2(query: $query, printType: print, limit: $limit, offset: $offset,
                        ordering: $ordering, categoryId: $categoryId, paid: $paid,
                        publishedDateLimitDays: $days) {
    items {
      id name slug datePublished likesCount downloadCount premium price nsfw
      image { filePath }
      user { handle publicUsername }
    }
  }
}`

export function printablesVariables(p: SearchParams) {
  // Printables has no "trending" ordering. Browsing, it's the week's most popular (its own trending
  // tab); with a keyword a 7-day window leaves only fresh uploads, so rank all matches by popularity.
  const [ordering, days] = ({
    trending: ['popular', p.q ? null : 7],
    popular: ['popular', null],
    newest: ['latest', null],
    relevance: p.q ? ['best_match', null] : ['popular', 7],
  } as const)[p.sort]
  return {
    query: p.q,
    limit: PAGE_SIZE,
    offset: p.page * PAGE_SIZE,
    ordering,
    categoryId: CATEGORIES.get(p.cat)?.printables ?? null,
    paid: p.free ? 'free' : null,
    days,
  }
}

function printablesItems(data: any): Model[] {
  const items: any[] = Array.isArray(data?.data?.result?.items) ? data.data.result.items : []
  return items.filter(m => text(m?.id) && !m.nsfw).map(m => {
    const id = text(m.id), slug = text(m.slug), path = text(m.image?.filePath)
    return {
      src: 'printables',
      id,
      title: text(m.name),
      url: `https://www.printables.com/model/${encodeURIComponent(id)}${slug ? `-${encodeURIComponent(slug)}` : ''}`,
      image: path ? `https://media.printables.com/${path.replace(/^\/+/, '')}` : null,
      author: text(m.user?.publicUsername) || text(m.user?.handle),
      likes: count(m.likesCount),
      downloads: count(m.downloadCount),
      date: isoDate(m.datePublished),
      free: !m.premium && !m.price,
    }
  })
}

// ── MakerWorld ──────────────────────────────────────────────────────────

/** null when the chosen category has no MakerWorld equivalent. */
export function makerworldUrl(p: SearchParams): string | null {
  const paging = { limit: String(PAGE_SIZE), offset: String(p.page * PAGE_SIZE) }
  if (p.q) {
    // design2 orders only by relevance ("score") or trending ("hotScore"), and can't filter by category
    const orderBy = p.sort === 'relevance' || p.sort === 'newest' ? 'score' : 'hotScore'
    const qs = new URLSearchParams({ keyword: p.q, orderBy, designType: '0', isFromSearchList: 'false', ...paging })
    return `${MAKERWORLD_API}/design2?${qs}`
  }
  const navKey = p.cat ? CATEGORIES.get(p.cat)?.makerworld : 'Trending'
  if (!navKey) return null
  return `${MAKERWORLD_API}/design/nav?${new URLSearchParams({ navKey, ...paging })}`
}

function makerworldItems(data: any): Model[] {
  const hits: any[] = Array.isArray(data?.hits) ? data.hits : []
  return hits.filter(h => text(h?.id) && !h.nsfw).map(h => {
    const id = text(h.id), slug = text(h.slug)
    return {
      src: 'makerworld',
      id,
      title: text(h.title),
      url: `https://makerworld.com/en/models/${encodeURIComponent(id)}${slug ? `-${encodeURIComponent(slug)}` : ''}`,
      image: httpsUrl(h.cover),
      author: text(h.designCreator?.name),
      likes: count(h.likeCount),
      downloads: count(h.downloadCount),
      date: isoDate(h.createTime),
      free: true,
    }
  })
}

// ── Upstream requests: keyed by what is actually sent, cached, rate-capped ──

interface UpstreamRequest { key: string; run: () => Promise<Model[]> }

/** The request a search sends to one site, or null when that site has nothing to offer for it. */
function upstreamRequest(src: Source, p: SearchParams): UpstreamRequest | null {
  if (src === 'printables') {
    const variables = printablesVariables(p)
    return {
      key: `printables ${JSON.stringify(variables)}`,
      run: async () => {
        const data = await fetchJson(PRINTABLES_API, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ query: PRINTABLES_QUERY, variables }),
        })
        if (Array.isArray(data?.errors) && data.errors.length) throw new Error(text(data.errors[0]?.message) || 'GraphQL error')
        return printablesItems(data)
      },
    }
  }
  const url = makerworldUrl(p)
  return url ? { key: `makerworld ${url}`, run: async () => makerworldItems(await fetchJson(url)) } : null
}

const cache = new Map<string, { expires: number; value: Promise<Model[]> }>()
const windows = new Map<Source, { start: number; used: number }>()

function withinRateCap(src: Source): boolean {
  const now = Date.now()
  const w = windows.get(src)
  if (!w || now - w.start >= 60_000) {
    windows.set(src, { start: now, used: 1 })
    return true
  }
  return ++w.used <= UPSTREAM_PER_MINUTE
}

function cachedRun(src: Source, req: UpstreamRequest): Promise<Model[]> {
  const hit = cache.get(req.key)
  if (hit && hit.expires > Date.now()) return hit.value
  if (cache.size >= CACHE_MAX) cache.clear() // ponytail: wholesale clear; an LRU if this ever matters
  const value = withinRateCap(src)
    ? req.run()
    : Promise.reject(new Error(`Nexus paused ${src} requests for a minute (more than ${UPSTREAM_PER_MINUTE} a minute)`))
  const entry = { expires: Date.now() + CACHE_TTL_MS, value }
  cache.set(req.key, entry)
  // A failure is kept for a minute too, so a rate-limited or down site isn't retried on every scroll
  value.catch(() => { entry.expires = Date.now() + FAILURE_TTL_MS })
  return value
}

// ── Merge and endpoint ──────────────────────────────────────────────────

/**
 * Interleave each site's own ranking, since their like counts aren't
 * comparable (MakerWorld's run far higher). "Newest" sorts by date instead.
 */
function merge(results: Model[][], sort: Sort): Model[] {
  if (sort === 'newest') return results.flat().sort((a, b) => b.date.localeCompare(a.date))
  const merged: Model[] = []
  const longest = Math.max(0, ...results.map(r => r.length))
  for (let i = 0; i < longest; i++) for (const r of results) if (i < r.length) merged.push(r[i])
  return merged
}

async function search(p: SearchParams): Promise<SearchResult> {
  const requests = p.src.map(src => [src, upstreamRequest(src, p)] as const)
  const settled = await Promise.allSettled(requests.map(([src, req]) => (req ? cachedRun(src, req) : Promise.resolve([]))))
  const results: Model[][] = []
  const errors: SearchResult['errors'] = {}
  settled.forEach((s, i) => {
    const src = requests[i][0]
    if (s.status === 'fulfilled') results.push(s.value)
    else {
      errors[src] = s.reason instanceof Error ? s.reason.message : String(s.reason)
      log.warn(`${src} search failed: ${errors[src]}`, { q: p.q, cat: p.cat, sort: p.sort, page: p.page })
    }
  })

  const notes: string[] = []
  if (p.src.includes('makerworld')) {
    if (p.q && p.cat) notes.push("MakerWorld can't filter a keyword search by category, so its results ignore the category.")
    else if (p.cat && !CATEGORIES.get(p.cat)?.makerworld) notes.push(`MakerWorld has no ${CATEGORIES.get(p.cat)!.label} category, so it has no results here.`)
    if (p.sort === 'newest') notes.push("MakerWorld can't list by date, so its results are only sorted by date within each page.")
  }
  return { items: merge(results, p.sort), errors, notes, importBase: THINGPORT_URL ? `${THINGPORT_URL}/import?url=` : null }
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
