/** Printables: public GraphQL API, no account. */

import { fetchJson } from '../http.ts'
import { CATEGORIES, count, COUNT_SORT, graphqlErrors, isCountSort, isoDate, PAGE_SIZE, siteLabel, text, type CountSort, type Model, type SearchParams, type Site } from './common.ts'

const API = 'https://api.printables.com/graphql/'

const ITEM = `items {
      id name slug datePublished likesCount downloadCount premium price nsfw
      image { filePath }
      user { handle publicUsername }
    }`

// Keyword search pages by offset, but can't order by likes or downloads
const SEARCH = `
query Search($query: String!, $limit: Int, $offset: Int, $ordering: SearchChoicesEnum,
             $categoryId: ID, $paid: PaidEnum, $days: Int) {
  result: searchPrints2(query: $query, printType: print, limit: $limit, offset: $offset,
                        ordering: $ordering, categoryId: $categoryId, paid: $paid,
                        publishedDateLimitDays: $days) { ${ITEM} }
}`

// The catalog list orders by any count, but takes no keyword and pages by cursor
const LIST = `
query List($limit: Int, $ordering: String, $categoryId: ID, $paid: PaidEnum, $cursor: String) {
  result: morePrints(limit: $limit, ordering: $ordering, categoryId: $categoryId, paid: $paid, cursor: $cursor) {
    cursor ${ITEM}
  }
}`

const COUNT_ORDERING: Record<CountSort, string> = { liked: '-likes_count', downloaded: '-download_count' }

export function printablesVariables(p: SearchParams) {
  // Printables has no "trending" ordering. Browsing, it's the week's most popular (its own trending
  // tab); with a keyword a 7-day window leaves only fresh uploads, so rank all matches by popularity.
  // A keyword search can't order by a count, so those rank by popularity too.
  const [ordering, days] = ({
    trending: ['popular', p.q ? null : 7],
    popular: ['popular', null],
    newest: ['latest', null],
    relevance: p.q ? ['best_match', null] : ['popular', 7],
    liked: ['popular', null],
    downloaded: ['popular', null],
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

/** Variables for a page of the catalog list, without the cursor (that comes from the page before). */
export function printablesListVariables(p: SearchParams & { sort: CountSort }) {
  return {
    limit: PAGE_SIZE,
    ordering: COUNT_ORDERING[p.sort],
    categoryId: CATEGORIES.get(p.cat)?.printables ?? null,
    paid: p.free ? 'free' : null,
  }
}

function items(list: unknown): Model[] {
  return (Array.isArray(list) ? list : []).filter(m => text(m?.id) && !m.nsfw).map(m => {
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

async function post(query: string, variables: object): Promise<any> {
  const data = await fetchJson(API, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  })
  graphqlErrors(data)
  return data?.data?.result
}

/**
 * The cursor that fetches each page of a catalog list, learnt from the page
 * before it as someone scrolls; END marks where a list ran out. A page whose
 * cursor is unknown (an earlier page failed) is reached by resuming from the
 * nearest known cursor at most WALK pages back. Further than that (the server
 * restarted mid-scroll, or a hand-edited page number) it is refused rather
 * than walked to, since each page walked is another request.
 */
const cursors = new Map<string, string>()
const END = ''
const WALK = 2
const cursorKey = (list: object, page: number) => `${JSON.stringify(list)} ${page}`

function resumeFrom(list: object, page: number): { from: number; cursor: string | null } | null {
  for (let n = page; n >= Math.max(0, page - WALK); n--) {
    if (n === 0) return { from: 0, cursor: null }
    const cursor = cursors.get(cursorKey(list, n))
    if (cursor !== undefined) return { from: n, cursor }
  }
  return null
}

// ponytail: a resumed page costs up to WALK + 1 requests but counts once against the cap
async function listPage(list: object, page: number, start: { from: number; cursor: string | null }): Promise<Model[]> {
  let { cursor } = start
  let models: Model[] = []
  for (let n = start.from; n <= page; n++) {
    if (cursor === END) return []
    const result = await post(LIST, { ...list, cursor })
    if (cursors.size > 2000) cursors.clear() // ponytail: wholesale clear, like the response cache
    const next = typeof result?.cursor === 'string' && result.cursor ? result.cursor : END
    cursors.set(cursorKey(list, n + 1), next)
    cursor = next
    models = items(result?.items)
  }
  return models
}

export const printables: Site = {
  key: 'printables',
  label: siteLabel('printables'),
  enabled: true,
  perMinute: 30,
  requests(p) {
    const sort = p.sort
    if (isCountSort(sort) && !p.q) {
      const list = printablesListVariables({ ...p, sort })
      const start = resumeFrom(list, p.page)
      return [{
        site: 'printables',
        key: `printables list ${cursorKey(list, p.page)}`,
        run: () => listPage(list, p.page, start!),
        unavailable: start ? undefined : "Printables can't jump to this page of the list; reload to start from page 1",
      }]
    }
    const variables = printablesVariables(p)
    return [{ site: 'printables', key: `printables ${JSON.stringify(variables)}`, run: async () => items((await post(SEARCH, variables))?.items) }]
  },
  notes(p) {
    return p.q && isCountSort(p.sort)
      ? [`Printables can't sort a keyword search by ${COUNT_SORT[p.sort]}, so it ranks matches by popularity.`]
      : []
  },
}
