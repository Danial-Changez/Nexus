/** MyMiniFactory: API v2 with an application key (MYMINIFACTORY_KEY). */

import { fetchJson } from '../http.ts'
import { CATEGORIES, count, COUNT_SORT, httpsUrl, isCountSort, isoDate, missingCategory, PAGE_SIZE, siteLabel, text, type Model, type SearchParams, type Site } from './common.ts'

const API = 'https://www.myminifactory.com/api/v2/search' // needs page=; without it the list comes back empty
const KEY = process.env.MYMINIFACTORY_KEY || ''

/** The search query without the key, so the key never lands in a cache key or a log line. */
export function myminifactoryQuery(p: SearchParams): URLSearchParams | null {
  const category = p.cat ? CATEGORIES.get(p.cat)?.myminifactory : undefined
  if (p.cat && !category) return null
  const qs = new URLSearchParams({ q: p.q, page: String(p.page + 1), per_page: String(PAGE_SIZE) })
  // No trending list: trending shows the most popular. Best match is its default order.
  if (!(p.sort === 'relevance' && p.q)) qs.set('sort', p.sort === 'newest' ? 'date' : 'popularity')
  if (category) qs.set('cat', category)
  return qs
}

function items(data: any): Model[] {
  const list: any[] = Array.isArray(data?.items) ? data.items : []
  return list.filter(m => text(m?.id) && httpsUrl(m.url)).map(m => {
    const images: any[] = Array.isArray(m.images) ? m.images : []
    const image = images.find(i => i?.is_primary) ?? images[0]
    return {
      src: 'myminifactory',
      id: text(m.id),
      title: text(m.name),
      url: httpsUrl(m.url)!,
      image: httpsUrl(image?.standard?.url) ?? httpsUrl(image?.thumbnail?.url),
      author: text(m.designer?.name) || text(m.designer?.username),
      likes: count(m.likes),
      downloads: null, // not in the API
      date: isoDate(m.published_at),
      // price is { value: "3.99", currency } on paid models
      free: !(Number(m.price?.value) > 0),
    }
  })
}

export const myminifactory: Site = {
  key: 'myminifactory',
  label: siteLabel('myminifactory'),
  enabled: Boolean(KEY),
  perMinute: 30,
  requests(p) {
    const qs = myminifactoryQuery(p)
    if (!qs) return []
    return [{
      site: 'myminifactory',
      key: `myminifactory ${qs}`,
      run: async () => items(await fetchJson(`${API}?${qs}&key=${encodeURIComponent(KEY)}`)),
    }]
  },
  notes(p) {
    const notes = missingCategory('myminifactory', p, 'myminifactory')
    // With a keyword, trending ranks matches by popularity on every site, so only browsing needs saying
    if (p.sort === 'trending' && !p.q && !notes.length) notes.push('MyMiniFactory has no trending list, so it shows its most popular models.')
    if (isCountSort(p.sort) && !notes.length) {
      notes.push(`MyMiniFactory can't sort by ${COUNT_SORT[p.sort]}, so it shows its most popular models.`)
    }
    return notes
  },
}
