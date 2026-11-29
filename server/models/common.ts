/** Shapes and helpers shared by the Models search and every site module. */

import catalog from './catalog.json' with { type: 'json' }

export type Sort = 'trending' | 'popular' | 'newest' | 'relevance' | 'liked' | 'downloaded'
/** The sorts by a count, and the Model field each one counts (the merged page is ordered by it too) */
export const COUNT_SORT = { liked: 'likes', downloaded: 'downloads' } as const
export type CountSort = keyof typeof COUNT_SORT
export const isCountSort = (sort: Sort): sort is CountSort => Object.hasOwn(COUNT_SORT, sort)
export type Category = (typeof catalog.categories)[number]

export const PAGE_SIZE = 24

export interface SearchParams {
  q: string
  cat: string
  sort: Sort
  free: boolean
  /** Site keys to search, plus 'more' for Thingport's trending lists */
  src: string[]
  page: number
}

export interface Model {
  /** Site key, e.g. 'printables', or a Thingport site id such as 'thangs' */
  src: string
  id: string
  title: string
  url: string
  image: string | null
  author: string
  likes: number
  /** null when the site's list doesn't report downloads */
  downloads: number | null
  date: string
  free: boolean
}

/** One request to one site: `key` identifies what is sent, so equal requests share a cache entry. */
export interface UpstreamRequest {
  site: string
  key: string
  run: () => Promise<Model[]>
  /** Why it can't be sent at all; refused without caching or counting against the caps */
  unavailable?: string
}

export interface Site {
  key: string
  label: string
  /** Shown as the site toggle's tooltip */
  hint?: string
  /** Credentials present (or none needed) */
  enabled: boolean
  /** Upstream requests allowed per minute, and per day where the site's quota is daily */
  perMinute: number
  perDay?: number
  requests(p: SearchParams): UpstreamRequest[]
  /** Filters this site had to ignore for this search, in words */
  notes?(p: SearchParams): string[]
}

export const CATEGORIES = new Map<string, Category>(catalog.categories.map(c => [c.key, c]))

const SITE_LABELS = new Map(catalog.thingportSites.map(s => [s.key, s.label]))
export const siteLabel = (key: string) => SITE_LABELS.get(key) ?? key

/** The note for a category this site has no match for (its request builder then sends nothing). */
export function missingCategory(site: string, p: SearchParams, field: 'makerworld' | 'myminifactory' | 'cults3dId'): string[] {
  const category = CATEGORIES.get(p.cat)
  return category && !category[field] ? [`${siteLabel(site)} has no ${category.label} category, so it has no results here.`] : []
}

// Upstream JSON is untrusted: coerce every field before it reaches a sort or the page
export const text = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '')
export const count = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
export const isoDate = (v: unknown) => {
  const d = new Date(typeof v === 'number' || typeof v === 'string' ? v : NaN)
  return Number.isNaN(d.getTime()) ? '' : d.toISOString()
}
export const httpsUrl = (v: unknown) => (typeof v === 'string' && v.startsWith('https://') ? v : null)

/** "YYYY-MM-DD" a week ago: a whole day, so a week-window query stays one cache entry all day */
export const weekAgo = () => new Date(Date.now() - 7 * 86_400_000).toISOString().slice(0, 10)

/** Throw the first GraphQL error; those arrive with HTTP 200. */
export function graphqlErrors(data: any): void {
  if (Array.isArray(data?.errors) && data.errors.length) throw new Error(text(data.errors[0]?.message) || 'GraphQL error')
}
