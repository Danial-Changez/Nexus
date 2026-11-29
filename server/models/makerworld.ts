/** MakerWorld: public reads on api.bambulab.com (the makerworld.com copy sits behind Cloudflare). */

import { fetchJson } from '../http.ts'
import { CATEGORIES, count, httpsUrl, isoDate, missingCategory, PAGE_SIZE, siteLabel, text, type Model, type SearchParams, type Site } from './common.ts'

const API = 'https://api.bambulab.com/v1/search-service/select'

/** null when the chosen category has no MakerWorld equivalent. */
export function makerworldUrl(p: SearchParams): string | null {
  const paging = { limit: String(PAGE_SIZE), offset: String(p.page * PAGE_SIZE) }
  if (p.q) {
    // design2 orders only by relevance ("score") or trending ("hotScore"), and can't filter by category
    const orderBy = p.sort === 'relevance' || p.sort === 'newest' ? 'score' : 'hotScore'
    const qs = new URLSearchParams({ keyword: p.q, orderBy, designType: '0', isFromSearchList: 'false', ...paging })
    return `${API}/design2?${qs}`
  }
  const navKey = p.cat ? CATEGORIES.get(p.cat)?.makerworld : 'Trending'
  if (!navKey) return null
  return `${API}/design/nav?${new URLSearchParams({ navKey, ...paging })}`
}

function items(data: any): Model[] {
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

export const makerworld: Site = {
  key: 'makerworld',
  label: siteLabel('makerworld'),
  enabled: true,
  perMinute: 30,
  requests(p) {
    const url = makerworldUrl(p)
    return url ? [{ site: 'makerworld', key: `makerworld ${url}`, run: async () => items(await fetchJson(url)) }] : []
  },
  notes(p) {
    const notes: string[] = []
    if (p.q && p.cat) notes.push("MakerWorld can't filter a keyword search by category, so its results ignore the category.")
    else notes.push(...missingCategory('makerworld', p, 'makerworld'))
    if (p.sort === 'newest') notes.push("MakerWorld can't list by date, so its results are only sorted by date within each page.")
    return notes
  },
}
