import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { makerworldUrl, modelsMiddleware, parseParams, printablesVariables, PAGE_SIZE, UPSTREAM_PER_MINUTE, type SearchResult } from './models.ts'

// The module caches upstream requests for the whole process, so every test
// below searches for its own keywords; reusing one would answer from cache.

const params = (qs: string) => parseParams(new URLSearchParams(qs))

test('query params are clamped to what the upstreams accept', () => {
  assert.deepEqual(params('q=%20clip%20&cat=bogus&sort=nope&page=-3&src=makerworld,evil'),
    { q: 'clip', cat: '', sort: 'trending', free: false, src: ['makerworld'], page: 0 })
  assert.equal(params('page=999').page, 40)
  assert.equal(params('cat=__proto__').cat, '', 'only real categories pass')
  assert.deepEqual(params('src=').src, ['printables', 'makerworld'], 'no source means both')
  assert.deepEqual(params('src=printables,printables').src, ['printables'], 'a repeated source counts once')
})

test('each sort and filter maps onto what each site supports', () => {
  const pv = (qs: string) => {
    const v = printablesVariables(params(qs))
    return [v.ordering, v.days]
  }
  assert.deepEqual(pv(''), ['popular', 7], 'browsing trending = the last week')
  assert.deepEqual(pv('q=x'), ['popular', null], 'keyword trending ranks all matches')
  assert.deepEqual(pv('sort=popular'), ['popular', null])
  assert.deepEqual(pv('sort=newest'), ['latest', null])
  assert.deepEqual(pv('sort=relevance&q=x'), ['best_match', null])
  assert.deepEqual(pv('sort=relevance'), ['popular', 7], 'best match needs a keyword')
  const v = printablesVariables(params('q=x&cat=toys&free=1&page=2'))
  assert.deepEqual([v.categoryId, v.paid, v.offset], ['30', 'free', 2 * PAGE_SIZE])

  assert.match(makerworldUrl(params(''))!, /\/design\/nav\?navKey=Trending&limit=24&offset=0$/)
  assert.match(makerworldUrl(params('cat=toys&page=1'))!, /navKey=category_800&limit=24&offset=24$/)
  assert.equal(makerworldUrl(params('cat=outdoor')), null, 'MakerWorld has no outdoor category')
  assert.match(makerworldUrl(params('q=clip'))!, /\/design2\?keyword=clip&orderBy=hotScore&/)
  assert.match(makerworldUrl(params('q=clip&sort=popular'))!, /orderBy=hotScore/)
  assert.match(makerworldUrl(params('q=clip&sort=relevance'))!, /orderBy=score/)
  assert.match(makerworldUrl(params('q=clip&sort=newest'))!, /orderBy=score/)
})

interface Call { url: string; method: string; body: any }

/**
 * Call GET /api/models/search the way the browser does, with fetch stubbed:
 * `upstream` answers each request (return an Error to fail it), and every
 * request the server made is returned for inspection.
 */
async function searchVia(qs: string, upstream: (call: Call) => unknown, method = 'GET'): Promise<{ result: SearchResult | 'next'; calls: Call[] }> {
  const calls: Call[] = []
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const call = { url: String(input), method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : null }
    calls.push(call)
    const body = upstream(call)
    if (body instanceof Error) throw body
    return new Response(JSON.stringify(body), { status: 200 })
  }) as typeof fetch
  try {
    const text = await new Promise<string>(resolve => {
      const res = { setHeader() {}, end: resolve } as unknown as ServerResponse
      modelsMiddleware({ url: `/api/models/search?${qs}`, method } as IncomingMessage, res, () => resolve('"next"'))
    })
    return { result: JSON.parse(text), calls }
  } finally {
    globalThis.fetch = realFetch
  }
}

const isPrintables = (c: Call) => c.url.startsWith('https://api.printables.com/')

const printablesPage = {
  data: { result: { items: [
    { id: 7, name: 'Clip', slug: 'clip', datePublished: '2026-01-02T00:00:00+00:00', likesCount: 5, downloadCount: 9,
      premium: false, price: null, nsfw: false, image: { filePath: 'media/x.png' }, user: { handle: 'h', publicUsername: 'H' } },
    { id: 8, name: 'Paid clip', slug: 'paid', datePublished: '2026-03-01T00:00:00Z', premium: true, price: 2, image: null, user: {} },
    { id: 9, name: 'hidden', nsfw: true },
    { name: 'no id' },
  ] } },
}
const makerworldPage = {
  hits: [
    { id: 1, title: 'MW clip', slug: 'mw-clip', cover: 'https://img/c.jpg', likeCount: 3000,
      createTime: Date.parse('2026-02-01T00:00:00Z'), designCreator: { name: 'D' } },
    { id: 3, title: 'Odd cover', cover: 'javascript:alert(1)', createTime: 'not a date' },
    { id: 2, nsfw: true },
    { title: 'no id' },
  ],
}
const bothSites = (c: Call) => (isPrintables(c) ? printablesPage : makerworldPage)

test('results from both sites are merged into one list of clean models', async () => {
  const { result, calls } = await searchVia('q=merge-clip&cat=toys&free=1&page=1', bothSites)
  assert.ok(result !== 'next')

  const [printables, makerworld] = [calls.find(isPrintables)!, calls.find(c => !isPrintables(c))!]
  assert.equal(printables.method, 'POST')
  assert.deepEqual(
    [printables.body.variables.query, printables.body.variables.categoryId, printables.body.variables.paid, printables.body.variables.offset],
    ['merge-clip', '30', 'free', PAGE_SIZE], 'the filters reach Printables as GraphQL variables')
  assert.match(makerworld.url, /design2\?keyword=merge-clip&.*offset=24$/)

  assert.deepEqual(result.items.map(i => `${i.src}:${i.id}`), ['printables:7', 'makerworld:1', 'printables:8', 'makerworld:3'],
    'interleaved by each site\'s rank; nsfw and id-less items dropped')
  const [clip, mwClip, paid, odd] = result.items
  assert.deepEqual(clip, { src: 'printables', id: '7', title: 'Clip', url: 'https://www.printables.com/model/7-clip',
    image: 'https://media.printables.com/media/x.png', author: 'H', likes: 5, downloads: 9, date: '2026-01-02T00:00:00.000Z', free: true })
  assert.equal(paid.free, false)
  assert.equal(mwClip.url, 'https://makerworld.com/en/models/1-mw-clip')
  assert.equal(mwClip.date, '2026-02-01T00:00:00.000Z', 'a numeric timestamp becomes an ISO date')
  assert.equal(odd.image, null, 'only https images are passed to the browser')
  assert.equal(odd.date, '')
  assert.deepEqual(result.errors, {})
  assert.equal(result.importBase, null, 'no Import link without THINGPORT_URL')
})

test('newest sorts across both sites by date', async () => {
  const { result } = await searchVia('q=newest-clip&sort=newest', bothSites)
  assert.ok(result !== 'next')
  assert.deepEqual(result.items.map(i => i.id), ['8', '1', '7', '3'])
})

test('a failing site is reported without blanking the other one', async () => {
  const down = await searchVia('q=half-down', c => (isPrintables(c) ? printablesPage : new Error('HTTP 503')))
  assert.ok(down.result !== 'next')
  assert.deepEqual(down.result.items.map(i => i.src), ['printables', 'printables'])
  assert.equal(down.result.errors.makerworld, 'HTTP 503')

  const gql = await searchVia('q=graphql-error', c => (isPrintables(c) ? { errors: [{ message: 'Bad ordering' }] } : makerworldPage))
  assert.ok(gql.result !== 'next')
  assert.equal(gql.result.errors.printables, 'Bad ordering', 'GraphQL errors arrive with HTTP 200 and still count as a failure')
})

test('each distinct upstream request is made once, failures included', async () => {
  const first = await searchVia('q=cache-me', bothSites)
  assert.equal(first.calls.length, 2)
  assert.equal((await searchVia('q=cache-me', bothSites)).calls.length, 0, 'a repeat is answered from cache')
  assert.equal((await searchVia('q=cache-me&page=1', bothSites)).calls.length, 2, 'another page is another request')
  assert.equal((await searchVia('q=cache-me&free=1', bothSites)).calls.length, 1, 'free only changes the Printables request')

  const browse = await searchVia('cat=art&sort=popular', bothSites)
  assert.equal(browse.calls.length, 2)
  assert.equal((await searchVia('cat=art&sort=newest', bothSites)).calls.filter(c => !isPrintables(c)).length, 0,
    'MakerWorld browsing ignores the sort, so it is the same request')

  const failed = await searchVia('q=failing', () => new Error('HTTP 429'))
  assert.equal(failed.calls.length, 2)
  const retry = await searchVia('q=failing', bothSites)
  assert.equal(retry.calls.length, 0, 'a failure is not retried straight away')
  assert.ok(retry.result !== 'next')
  assert.equal(retry.result.errors.printables, 'HTTP 429')
})

test('notes explain what a site could not do', async () => {
  const notes = async (qs: string) => {
    const { result } = await searchVia(qs, bothSites)
    assert.ok(result !== 'next')
    return result.notes
  }
  assert.deepEqual(await notes('q=notes-a&cat=toys'), ["MakerWorld can't filter a keyword search by category, so its results ignore the category."])
  assert.deepEqual(await notes('cat=outdoor'), ['MakerWorld has no Sports & outdoor category, so it has no results here.'])
  assert.deepEqual(await notes('q=notes-b&cat=outdoor'), ["MakerWorld can't filter a keyword search by category, so its results ignore the category."],
    'a keyword search skips MakerWorld categories, so outdoor still has MakerWorld results')
  assert.deepEqual(await notes('cat=outdoor&src=printables'), [], 'no MakerWorld, no MakerWorld notes')
})

test('only GET /api/models/search is handled; everything else passes through untouched', async () => {
  const fell = (url: string, method = 'GET') => new Promise<boolean>(resolve =>
    modelsMiddleware({ url, method } as IncomingMessage, {} as ServerResponse, () => resolve(true)))
  assert.equal(await fell('/api/models/other'), true)
  assert.equal(await fell('//['), true, 'a malformed path on another route is not parsed here')
  assert.equal(await fell('/api/models/search', 'POST'), true)
})

// Last, because it spends the per-minute budget the tests above share
test('a site gets no more than UPSTREAM_PER_MINUTE requests a minute', async () => {
  let made = 0
  let refused: SearchResult | undefined
  for (let i = 0; i <= UPSTREAM_PER_MINUTE && !refused; i++) {
    const { result, calls } = await searchVia(`q=burst-${i}&src=printables`, () => printablesPage)
    made += calls.length
    if (result !== 'next' && result.errors.printables) refused = result
  }
  assert.ok(refused, 'the cap kicks in')
  assert.match(refused.errors.printables!, /paused printables/)
  assert.ok(made <= UPSTREAM_PER_MINUTE, `made ${made} upstream calls`)
})
