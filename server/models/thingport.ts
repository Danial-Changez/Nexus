/**
 * "More sites": the trending list Thingport keeps for every site it imports
 * from, read with a read-only Thingport API token (THINGPORT_TOKEN, `dashboard`
 * scope). Thingport does the site-specific work (its own sessions, Cloudflare
 * solving) and caches each list for 30 minutes; it returns up to 20 models per
 * site and has no paging, sorting or keyword search, so these lists only join
 * the first page of a plain Trending browse.
 */

import catalog from './catalog.json' with { type: 'json' }
import { fetchJson } from '../http.ts'
import { logger } from '../log.ts'
import { count, httpsUrl, text, type Model, type SearchParams, type Site } from './common.ts'

const BASE = (process.env.THINGPORT_URL || '').replace(/\/+$/, '')
const RAW_TOKEN = process.env.THINGPORT_TOKEN || ''
// A token pasted with a line break would make fetch throw an error that quotes it; refuse it up front
const TOKEN = /^[\x21-\x7e]+$/.test(RAW_TOKEN) ? RAW_TOKEN : ''
if (RAW_TOKEN && !TOKEN) logger('models').warn('THINGPORT_TOKEN contains spaces or line breaks; More sites stays off')
// A site's list Thingport hasn't cached yet can take ~10 s (it may solve a Cloudflare check first)
const TIMEOUT_MS = 15_000

/** Thingport's import link prefix, for the page's Import buttons (needs only the URL, not the token). */
export const importBase = BASE ? `${BASE}/import?url=` : null

/** True when a search shows Thingport's lists: a plain first page of Trending. */
export const showsMoreSites = (p: SearchParams) => !p.q && !p.cat && p.sort === 'trending' && p.page === 0

async function trending(site: string): Promise<Model[]> {
  const data: any = await fetchJson(`${BASE}/api/dashboard/trending?provider=${encodeURIComponent(site)}`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
  }, TIMEOUT_MS)
  // needsSetup = Thingport has no credentials for that site: nothing to show, not an error
  if (data?.status !== 'ok') return []
  const models: any[] = Array.isArray(data.models) ? data.models : []
  return models.filter(m => text(m?.id) && httpsUrl(m.url)).map(m => ({
    src: site,
    id: text(m.id),
    title: text(m.title),
    url: httpsUrl(m.url)!,
    image: httpsUrl(m.image),
    author: text(m.author),
    likes: count(m.likes),
    downloads: null,
    date: '',
    free: m.paid !== true,
  }))
}

/** `searchedDirectly`: sites Nexus already queries itself, left out here so models don't appear twice. */
export function moreSites(searchedDirectly: string[]): Site {
  const sites = catalog.thingportSites.map(s => s.key).filter(k => !searchedDirectly.includes(k))
  return {
    key: 'more',
    label: 'More sites',
    hint: "What's trending on every other site Thingport supports. Shown on the first page of Trending, without a keyword or category.",
    enabled: Boolean(BASE && TOKEN),
    perMinute: 60, // requests to our own Thingport, which caches; this only stops runaway clients
    requests(p) {
      return showsMoreSites(p) ? sites.map(site => ({ site, key: `thingport ${site}`, run: () => trending(site) })) : []
    },
    notes(p) {
      // Only worth saying when More sites is all that's chosen; otherwise the other sites fill the page
      return p.src.length === 1 && p.page === 0 && !showsMoreSites(p)
        ? ['More sites only list what is trending: clear the keyword and category and pick Trending to see them.']
        : []
    },
  }
}
