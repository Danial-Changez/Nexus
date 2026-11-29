/** Printables: public GraphQL search, no account. */

import { fetchJson } from '../http.ts'
import { CATEGORIES, count, graphqlErrors, isoDate, PAGE_SIZE, siteLabel, text, type Model, type SearchParams, type Site } from './common.ts'

const API = 'https://api.printables.com/graphql/'

const QUERY = `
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

function items(data: any): Model[] {
  const list: any[] = Array.isArray(data?.data?.result?.items) ? data.data.result.items : []
  return list.filter(m => text(m?.id) && !m.nsfw).map(m => {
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

export const printables: Site = {
  key: 'printables',
  label: siteLabel('printables'),
  enabled: true,
  perMinute: 30,
  requests(p) {
    const variables = printablesVariables(p)
    return [{
      site: 'printables',
      key: `printables ${JSON.stringify(variables)}`,
      run: async () => {
        const data = await fetchJson(API, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ query: QUERY, variables }),
        })
        graphqlErrors(data)
        return items(data)
      },
    }]
  },
}
