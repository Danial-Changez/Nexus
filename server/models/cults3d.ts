/** Cults3D: GraphQL API with HTTP Basic auth (CULTS3D_USER = nickname, CULTS3D_KEY). */

import { fetchJson } from '../http.ts'
import { CATEGORIES, count, graphqlErrors, httpsUrl, isoDate, missingCategory, PAGE_SIZE, siteLabel, text, weekAgo, type Model, type SearchParams, type Site } from './common.ts'

const API = 'https://cults3d.com/graphql'
const USER = process.env.CULTS3D_USER || ''
const KEY = process.env.CULTS3D_KEY || ''

const FIELDS = 'results { identifier slug name(locale: EN) url(locale: EN) illustrationImageUrl likesCount downloadsCount publishedAt price(currency: USD) { cents } creator { nick } }'
const ARGS = 'limit: $limit, offset: $offset, sort: $sort, direction: DESC, onlyFree: $onlyFree, submittedAfter: $after'
const VARS = '$limit: Int!, $offset: Int, $sort: CreationSortEnum, $onlyFree: Boolean, $after: ISO8601DateTime'

// Keyword search filters by category ID, browsing by the category's English slug
const SEARCH = `query Search($q: String!, $cat: [ID!], ${VARS}) { batch: creationsSearchBatch(query: $q, categoryIds: $cat, ${ARGS}) { ${FIELDS} } }`
const BROWSE = `query Browse($cat: String, ${VARS}) { batch: creationsBatch(categorySlugEn: $cat, ${ARGS}) { ${FIELDS} } }`

/** null when the chosen category has no Cults3D equivalent. */
export function cults3dRequest(p: SearchParams): { query: string; variables: Record<string, unknown> } | null {
  const category = p.cat ? CATEGORIES.get(p.cat) : undefined
  if (category && !category.cults3dId) return null
  // Trending is the most downloaded of the last week while browsing; with a keyword that window
  // leaves too little, so it ranks every match (as on Printables)
  const sort = p.sort === 'newest' ? 'BY_PUBLICATION' : p.sort === 'liked' ? 'BY_LIKES' : p.sort === 'relevance' && p.q ? 'BY_RELEVANCE' : 'BY_DOWNLOADS'
  const week = !p.q && (p.sort === 'trending' || p.sort === 'relevance')
  const variables = {
    limit: PAGE_SIZE,
    offset: p.page * PAGE_SIZE,
    sort,
    onlyFree: p.free || null,
    after: week ? `${weekAgo()}T00:00:00Z` : null,
  }
  return p.q
    ? { query: SEARCH, variables: { q: p.q, cat: category?.cults3dId ? [category.cults3dId] : null, ...variables } }
    : { query: BROWSE, variables: { cat: category?.cults3dSlug ?? null, ...variables } }
}

function items(data: any): Model[] {
  const list: any[] = Array.isArray(data?.data?.batch?.results) ? data.data.batch.results : []
  return list.filter(c => (text(c?.identifier) || text(c?.slug)) && httpsUrl(c.url)).map(c => ({
    src: 'cults3d',
    id: text(c.identifier) || text(c.slug),
    title: text(c.name),
    url: httpsUrl(c.url)!,
    image: httpsUrl(c.illustrationImageUrl),
    author: text(c.creator?.nick),
    likes: count(c.likesCount),
    downloads: count(c.downloadsCount),
    date: isoDate(c.publishedAt),
    free: count(c.price?.cents) === 0,
  }))
}

export const cults3d: Site = {
  key: 'cults3d',
  label: siteLabel('cults3d'),
  enabled: Boolean(USER && KEY),
  // Cults3D's quota is small (reportedly ~500 a day), so stay well under it
  perMinute: 10,
  perDay: 300,
  requests(p) {
    const body = cults3dRequest(p)
    if (!body) return []
    return [{
      site: 'cults3d',
      key: `cults3d ${JSON.stringify(body.variables)}`,
      run: async () => {
        const data = await fetchJson(API, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Basic ${Buffer.from(`${USER}:${KEY}`).toString('base64')}`,
          },
          body: JSON.stringify(body),
        })
        graphqlErrors(data)
        return items(data)
      },
    }]
  },
  notes: p => missingCategory('cults3d', p, 'cults3dId'),
}
