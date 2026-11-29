import { mock, test } from 'node:test'
import assert from 'node:assert/strict'
import type { IncomingMessage, ServerResponse } from 'node:http'

// Sites switch on from their credentials when the module loads, so set them first
// (models-partial.test.ts covers a server with only some of them)
Object.assign(process.env, {
  MYMINIFACTORY_KEY: 'mmf-key',
  CULTS3D_USER: 'nick',
  CULTS3D_KEY: 'cults-key',
  THINGPORT_URL: 'https://thingport.test',
  THINGPORT_TOKEN: 'tp_token',
})
const { modelsMiddleware, parseParams, SITES, MORE_SITES_WAIT_MS } = await import('./models/index.ts')
const { PAGE_SIZE, weekAgo } = await import('./models/common.ts')
const { printablesVariables, printablesListVariables } = await import('./models/printables.ts')
const { makerworldUrl } = await import('./models/makerworld.ts')
const { myminifactoryQuery } = await import('./models/myminifactory.ts')
const { cults3dRequest } = await import('./models/cults3d.ts')
type SearchResult = import('./models/index.ts').SearchResult
const { default: catalog } = await import('./models/catalog.json', { with: { type: 'json' } })

// The module caches upstream requests for the whole process, so every test
// searches for its own keywords; reusing one would answer from cache. Tests
// that depend on the clock move a mocked Date far ahead, past every cache
// entry and cap window the earlier tests left behind.

const params = (qs: string) => parseParams(new URLSearchParams(qs))
const ALL = ['printables', 'makerworld', 'myminifactory', 'cults3d', 'more']

test('query params are clamped to what the configured sites accept', () => {
  assert.deepEqual(params('q=%20clip%20&cat=bogus&sort=nope&page=-3&src=makerworld,evil'),
    { q: 'clip', cat: '', sort: 'trending', free: false, src: ['makerworld'], page: 0 })
  assert.equal(params('page=999').page, 40)
  assert.equal(params('cat=__proto__').cat, '', 'only real categories pass')
  assert.deepEqual(params('src=').src, ALL, 'no site means every configured one')
  assert.deepEqual(params('src=cults3d,printables,printables').src, ['printables', 'cults3d'], 'repeats count once, in site order')
  assert.deepEqual(SITES.map(s => s.key), ALL)
})

test('every sort in the catalog is one every site can build a request for', () => {
  // parseParams trusts the catalog's sort keys, so a key a site's mapping lacks would throw here
  // (the mappings' Record types catch the rest at compile time)
  for (const sort of catalog.sorts.map(s => s.key)) {
    const p = params(`sort=${sort}`)
    assert.equal(p.sort, sort)
    for (const site of SITES) assert.doesNotThrow(() => site.requests(p), `${site.key} with sort=${sort}`)
  }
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
  assert.equal(makerworldUrl(params('cat=outdoor')), null)
  assert.match(makerworldUrl(params('q=clip'))!, /\/design2\?keyword=clip&orderBy=hotScore&/)
  assert.match(makerworldUrl(params('q=clip&sort=popular'))!, /orderBy=hotScore/)
  assert.match(makerworldUrl(params('q=clip&sort=relevance'))!, /orderBy=score/)
  assert.match(makerworldUrl(params('q=clip&sort=newest'))!, /orderBy=score/)

  const mmf = (qs: string) => String(myminifactoryQuery(params(qs)))
  assert.equal(mmf('q=dragon&sort=relevance'), 'q=dragon&page=1&per_page=24', 'best match is its default order')
  assert.equal(mmf(''), 'q=&page=1&per_page=24&sort=popularity', 'no trending list: most popular')
  assert.equal(mmf('sort=popular&page=2'), 'q=&page=3&per_page=24&sort=popularity')
  assert.equal(mmf('sort=relevance'), 'q=&page=1&per_page=24&sort=popularity', 'best match needs a keyword')
  assert.equal(mmf('cat=miniatures&sort=newest'), 'q=&page=1&per_page=24&sort=date&cat=1015')
  assert.equal(myminifactoryQuery(params('cat=art')), null)

  const search = cults3dRequest(params('q=vase&cat=household&sort=relevance&page=1'))!
  assert.match(search.query, /creationsSearchBatch\(query: \$q, categoryIds: \$cat, .*direction: DESC/)
  assert.deepEqual(search.variables, { q: 'vase', cat: ['Q2F0ZWdvcnkvMzA'], limit: PAGE_SIZE, offset: PAGE_SIZE, sort: 'BY_RELEVANCE', onlyFree: null, after: null })
  const browse = cults3dRequest(params('cat=toys&free=1'))!
  assert.match(browse.query, /creationsBatch\(categorySlugEn: \$cat, .*direction: DESC/)
  assert.deepEqual(browse.variables, { cat: 'game', limit: PAGE_SIZE, offset: 0, sort: 'BY_DOWNLOADS', onlyFree: true, after: `${weekAgo()}T00:00:00Z` },
    'trending = most downloaded this week, filtered by category slug')
  const cv = (qs: string) => {
    const { sort, after } = cults3dRequest(params(qs))!.variables
    return [sort, after]
  }
  assert.deepEqual(cv('q=vase'), ['BY_DOWNLOADS', null], 'keyword trending ranks every match')
  assert.deepEqual(cv('sort=relevance'), ['BY_DOWNLOADS', `${weekAgo()}T00:00:00Z`], 'best match without a keyword = trending')
  assert.deepEqual(cv('sort=popular'), ['BY_DOWNLOADS', null])
  assert.deepEqual(cv('sort=newest'), ['BY_PUBLICATION', null])
  assert.equal(cults3dRequest(params('cat=miniatures')), null, 'no Cults3D equivalent')

  // The count sorts
  assert.deepEqual(printablesListVariables({ ...params('cat=toys&free=1'), sort: 'liked' }), { limit: PAGE_SIZE, ordering: '-likes_count', categoryId: '30', paid: 'free' })
  assert.equal(printablesListVariables({ ...params(''), sort: 'downloaded' }).ordering, '-download_count')
  assert.deepEqual(pv('q=x&sort=liked'), ['popular', null], 'a keyword search can\'t order by a count')
  assert.match(makerworldUrl(params('sort=liked'))!, /\/design2\?keyword=&orderBy=likeCount&/, 'browsing by a count is a keyword-less search')
  assert.match(makerworldUrl(params('q=clip&sort=downloaded'))!, /keyword=clip&orderBy=downloadCount&/)
  assert.match(makerworldUrl(params('sort=liked&cat=toys'))!, /navKey=category_800/, "a category browse keeps the category's own list")
  assert.equal(mmf('sort=liked'), 'q=&page=1&per_page=24&sort=popularity')
  assert.deepEqual(cv('sort=liked'), ['BY_LIKES', null])
  assert.deepEqual(cv('q=vase&sort=downloaded'), ['BY_DOWNLOADS', null])
})

interface Call { url: string; method: string; headers: Record<string, string>; body: any }

/**
 * Call GET /api/models/search the way the browser does, with fetch stubbed:
 * `upstream` answers each request (an Error fails it, a Response or a promise
 * of one is sent as is, anything else becomes a 200 JSON body), and every
 * request the server made is returned for inspection.
 */
async function searchVia(qs: string, upstream: (call: Call) => unknown, method = 'GET'): Promise<{ result: SearchResult | 'next'; calls: Call[] }> {
  const calls: Call[] = []
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const call = {
      url: String(input),
      method: init?.method ?? 'GET',
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      body: init?.body ? JSON.parse(String(init.body)) : null,
    }
    calls.push(call)
    const answer = await upstream(call)
    if (answer instanceof Error) throw answer
    return answer instanceof Response ? answer : new Response(JSON.stringify(answer), { status: 200 })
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

/** searchVia for a search that must be handled: returns the result */
async function search(qs: string, upstream: (call: Call) => unknown) {
  const { result, calls } = await searchVia(qs, upstream)
  assert.ok(result !== 'next')
  return { result, calls }
}

const host = (c: Call) => new URL(c.url).host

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
const myminifactoryPage = {
  total_count: 3,
  items: [
    { id: 21, name: 'Dragon', url: 'https://www.myminifactory.com/object/dragon-21', likes: 12, published_at: '2026-04-04T00:00:00+00:00',
      designer: { name: 'Mini Maker', username: 'minimaker' },
      images: [{ is_primary: false, standard: { url: 'https://cdn.mmf/other.jpg' } }, { is_primary: true, standard: { url: 'https://cdn.mmf/main.jpg' }, thumbnail: { url: 'https://cdn.mmf/main-230.jpg' } }] },
    { id: 22, name: 'Paid dragon', url: 'https://www.myminifactory.com/object/paid-22', price: { currency: 'USD', symbol: '$', value: '4.50' }, images: [] },
    { id: 24, name: 'Zero-priced dragon', url: 'https://www.myminifactory.com/object/free-24', price: { currency: 'USD', symbol: '$', value: '0.00' }, images: [] },
    { id: 23, name: 'No page', url: 'javascript:void(0)' },
  ],
}
const cults3dPage = {
  data: { batch: { results: [
    { identifier: 'c-1', slug: 'vase', name: 'Spiral vase', url: 'https://cults3d.com/en/3d-model/home/vase',
      illustrationImageUrl: 'https://files.cults3d.com/v.jpg', likesCount: 8, downloadsCount: 120, publishedAt: '2026-06-01T00:00:00Z',
      price: { cents: 0 }, creator: { nick: 'cultsmaker' } },
    { identifier: 'c-2', name: 'Paid vase', url: 'https://cults3d.com/en/3d-model/home/paid', price: { cents: 350 }, creator: { nick: 'x' } },
  ] } },
}
const directSites = (c: Call) => ({
  'api.printables.com': printablesPage,
  'api.bambulab.com': makerworldPage,
  'www.myminifactory.com': myminifactoryPage,
  'cults3d.com': cults3dPage,
})[host(c)] ?? new Error(`unexpected ${c.url}`)

test('results from every site are merged into one list of clean models', async () => {
  const { result, calls } = await search('q=merge-clip&cat=toys&page=1&src=printables,makerworld', directSites)

  const [printables, makerworld] = [calls.find(c => host(c) === 'api.printables.com')!, calls.find(c => host(c) === 'api.bambulab.com')!]
  assert.equal(printables.method, 'POST')
  const v = printables.body.variables
  assert.deepEqual([v.query, v.categoryId, v.offset], ['merge-clip', '30', PAGE_SIZE], 'the filters reach Printables as GraphQL variables')
  assert.match(makerworld.url, /design2\?keyword=merge-clip&.*offset=24$/)

  assert.deepEqual(result.items.map(i => `${i.src}:${i.id}`), ['printables:7', 'makerworld:1', 'printables:8', 'makerworld:3'],
    "interleaved by each site's rank; nsfw and id-less items dropped")
  const [clip, mwClip, paid, odd] = result.items
  assert.deepEqual(clip, { src: 'printables', id: '7', title: 'Clip', url: 'https://www.printables.com/model/7-clip',
    image: 'https://media.printables.com/media/x.png', author: 'H', likes: 5, downloads: 9, date: '2026-01-02T00:00:00.000Z', free: true })
  assert.equal(paid.free, false)
  assert.equal(mwClip.url, 'https://makerworld.com/en/models/1-mw-clip')
  assert.equal(mwClip.date, '2026-02-01T00:00:00.000Z', 'a numeric timestamp becomes an ISO date')
  assert.equal(odd.image, null, 'only https images are passed to the browser')
  assert.deepEqual(result.errors, {})
  assert.equal(result.hasMore, true)
  assert.deepEqual(result.sites.map(s => s.key), ALL)
  assert.ok(result.sites.find(s => s.key === 'more')!.hint, 'More sites explains itself in its tooltip')
  assert.equal(result.importBase, 'https://thingport.test/import?url=')
})

test('the keyed sites send their credentials and map their own fields', async () => {
  const { result, calls } = await search('q=keyed&src=myminifactory,cults3d', directSites)
  const mmf = new URL(calls.find(c => host(c) === 'www.myminifactory.com')!.url)
  assert.equal(mmf.searchParams.get('key'), 'mmf-key')
  const cults = calls.find(c => host(c) === 'cults3d.com')!
  assert.equal(cults.headers.authorization, `Basic ${Buffer.from('nick:cults-key').toString('base64')}`)
  assert.equal(cults.body.variables.q, 'keyed')

  assert.deepEqual(result.items.map(i => `${i.src}:${i.id}`),
    ['myminifactory:21', 'cults3d:c-1', 'myminifactory:22', 'cults3d:c-2', 'myminifactory:24'], 'a model without an https page is dropped')
  const byId = Object.fromEntries(result.items.map(i => [i.id, i]))
  assert.deepEqual(byId['21'], { src: 'myminifactory', id: '21', title: 'Dragon', url: 'https://www.myminifactory.com/object/dragon-21',
    image: 'https://cdn.mmf/main.jpg', author: 'Mini Maker', likes: 12, downloads: null, date: '2026-04-04T00:00:00.000Z', free: true },
    "the primary image, MyMiniFactory's own fields")
  assert.deepEqual([byId['22'].free, byId['24'].free, byId['c-1'].free, byId['c-2'].free], [false, true, true, false], 'free = no price above zero')
  assert.deepEqual([byId['c-1'].downloads, byId['c-1'].author], [120, 'cultsmaker'])

  const free = await search('q=keyed&free=1&src=myminifactory,cults3d', directSites)
  assert.deepEqual(free.result.items.map(i => i.id), ['21', 'c-1', '24'], 'free only drops paid models from every site')
  assert.deepEqual(free.calls.map(host), ['cults3d.com'], 'MyMiniFactory is filtered here, so only the Cults3D request changes')
  assert.equal(free.calls[0].body.variables.onlyFree, true)
})

test('a page Free only empties still says there may be more', async () => {
  const allPaid = { items: [{ id: 31, name: 'Paid', url: 'https://www.myminifactory.com/object/p-31', price: { value: '9.99' } }] }
  const { result } = await search('q=all-paid&free=1&src=myminifactory', () => allPaid)
  assert.deepEqual([result.items.length, result.hasMore], [0, true])
  const end = await search('q=all-paid&page=1&free=1&src=myminifactory', () => ({ items: [] }))
  assert.equal(end.result.hasMore, false, 'an empty page from every site is the end')
})

const thingport = (c: Call) => {
  if (host(c) !== 'thingport.test') return directSites(c)
  const site = new URL(c.url).searchParams.get('provider')!
  if (site === 'thangs') return { status: 'ok', kind: 'trending', models: [
    { id: 't1', title: 'Thangs pick', url: 'https://thangs.com/m/t1', image: 'https://thangs.com/t1.jpg', likes: 3, author: 'ta', paid: false },
    { id: 't2', title: 'Paid pick', url: 'https://thangs.com/m/t2', image: 'http://thangs.com/t2.jpg', likes: 1, author: 'tb', paid: true },
  ] }
  if (site === 'cgtrader') return new Response('{"detail":"The provider didn\'t answer"}', { status: 502 })
  if (site === 'grabcad') return { status: 'needsSetup', setup: 'grabcadKey' }
  return { status: 'ok', kind: 'popular', models: [] }
}

test("More sites lists Thingport's trending for every site not searched directly", async () => {
  const { result, calls } = await search('src=more', thingport)
  const asked = calls.map(c => new URL(c.url).searchParams.get('provider'))
  assert.equal(asked.length, 18, 'the 22 Thingport sites minus the 4 searched directly')
  assert.ok(!asked.includes('printables') && !asked.includes('cults3d'), 'no site is listed twice')
  assert.ok(asked.includes('thingiverse'), 'Thingiverse comes through Thingport, which gets past its Cloudflare check')
  assert.equal(calls[0].headers.authorization, 'Bearer tp_token')
  assert.deepEqual(result.items.map(i => `${i.src}:${i.id}`), ['thangs:t1', 'thangs:t2'])
  assert.deepEqual([result.items[0].url, result.items[1].image], ['https://thangs.com/m/t1', null], 'http images are dropped')
  assert.deepEqual(result.errors, { cgtrader: 'HTTP 502' }, 'a site Thingport has no key for is skipped, not an error')

  assert.deepEqual((await search('src=more&free=1', thingport)).result.items.map(i => i.id), ['t1'])
  for (const qs of ['src=more&q=lamp', 'src=more&cat=toys', 'src=more&sort=newest', 'src=more&page=1']) {
    const other = await search(qs, thingport)
    assert.deepEqual([other.calls.length, other.result.items.length], [0, 0], `${qs}: trending lists have no keyword, filter or paging`)
  }
  assert.match((await search('src=more&q=lamp', thingport)).result.notes.join(), /only list what is trending/, 'explained when it is all that is chosen')
  assert.deepEqual((await search('q=lamp&src=more,printables', directSites)).result.notes, [], 'not when other sites fill the page')
})

test('a slow Thingport list is left for next time instead of holding up the page', async () => {
  mock.timers.enable({ apis: ['Date'], now: Date.now() + 3_600_000 }) // past every cached list
  try {
    const slow = (c: Call) => (new URL(c.url).searchParams.get('provider') === 'meshy'
      ? new Promise(resolve => setTimeout(resolve, MORE_SITES_WAIT_MS + 300, { status: 'ok', models: [{ id: 'm1', title: 'Slow', url: 'https://meshy.ai/m1' }] }))
      : thingport(c))
    const started = performance.now()
    const first = await search('src=more', slow)
    assert.ok(performance.now() - started < MORE_SITES_WAIT_MS + 250, 'answered at the deadline')
    assert.ok(!first.result.items.some(i => i.src === 'meshy'))
    assert.deepEqual(first.result.notes, ['1 trending list is still loading from Thingport; it shows when you open the page again.'])
    await new Promise(resolve => setTimeout(resolve, 400))
    const next = await search('src=more', slow)
    assert.deepEqual([next.calls.length, next.result.items.some(i => i.src === 'meshy')], [0, true], 'it finished into the cache')
  } finally {
    mock.timers.reset()
  }
})

test('Printables pages its most liked list by the cursor each page returns', async () => {
  const listPage = (cursor: string, ids: number[]) => ({ data: { result: { cursor, items: ids.map(id => ({ id, name: `m${id}`, likesCount: 100 - id })) } } })
  const first = await search('sort=liked&cat=art&src=printables', () => listPage('after-0', [1, 2]))
  assert.match(first.calls[0].body.query, /morePrints\(/)
  assert.deepEqual([first.calls[0].body.variables.cursor, first.calls[0].body.variables.ordering], [null, '-likes_count'])
  const second = await search('sort=liked&cat=art&src=printables&page=1', () => listPage('after-1', [3]))
  assert.equal(second.calls[0].body.variables.cursor, 'after-0', 'page 2 continues from page 1')
  assert.deepEqual(second.result.items.map(i => i.id), ['3'])
  const jump = await search('sort=liked&cat=art&src=printables&page=5', () => listPage('x', [9]))
  assert.deepEqual([jump.calls.length, jump.result.errors.printables], [0, "Printables can't jump to this page of the list; reload to start from page 1"],
    'a page whose cursor is unknown is refused, not walked to')
  for (const page of [2, 3]) await search(`sort=liked&cat=art&src=printables&page=${page}`, () => listPage(`after-${page}`, [10 + page]))
  const later = await search('sort=liked&cat=art&src=printables&page=5', () => listPage('after-5', [15]))
  assert.deepEqual([later.calls.length, later.result.items.map(i => i.id)], [2, ['15']],
    'the refusal was not cached: once page 4 is reachable, page 5 resumes from it')
})

test('a failed Printables page is resumed past, and the end of a list ends the scroll', async () => {
  const page = (cursor: string | null, ids: number[]) => ({ data: { result: { cursor, items: ids.map(id => ({ id, name: `m${id}` })) } } })
  await search('sort=downloaded&cat=household&src=printables', () => page('c0', [1]))
  assert.equal((await search('sort=downloaded&cat=household&src=printables&page=1', () => new Error('HTTP 502'))).result.errors.printables, 'HTTP 502')
  const resumed = await search('sort=downloaded&cat=household&src=printables&page=2', c => (c.body.variables.cursor === 'c0' ? page('c1', [2]) : page(null, [3])))
  assert.deepEqual(resumed.calls.map(c => c.body.variables.cursor), ['c0', 'c1'], 'page 2 resumes from page 1 instead of losing the rest of the scroll')
  assert.deepEqual([resumed.result.items.map(i => i.id), resumed.result.hasMore], [['3'], true])
  const end = await search('sort=downloaded&cat=household&src=printables&page=3', () => page('never', [9]))
  assert.deepEqual([end.calls.length, end.result.items.length, end.result.errors, end.result.hasMore], [0, 0, {}, false],
    'page 2 had no next cursor, so page 3 is the end, not an error')
})

test('two Printables lists scrolled at once keep their own cursors', async () => {
  const page = (cursor: string) => ({ data: { result: { cursor, items: [{ id: 1, name: 'm' }] } } })
  await search('sort=liked&cat=fashion&src=printables', () => page('fashion-1'))
  await search('sort=liked&cat=education&src=printables', () => page('education-1'))
  const next = await search('sort=liked&cat=fashion&src=printables&page=1', () => page('fashion-2'))
  assert.deepEqual(next.calls.map(c => c.body.variables.cursor), ['fashion-1'])
})

test('the count sorts order the merged page by that count', async () => {
  const liked = await search('q=count-sort&sort=liked&src=printables,makerworld,myminifactory', directSites)
  assert.deepEqual(liked.result.items.map(i => i.likes), [3000, 12, 5, 0, 0, 0, 0], 'most liked first, across sites')
  const printablesCall = liked.calls.find(c => host(c) === 'api.printables.com')!
  assert.match(printablesCall.body.query, /searchPrints2/, 'a keyword search stays on search, which keeps the keyword')
  assert.equal(printablesCall.body.variables.query, 'count-sort')
  const nullsLast = await search('q=nulls-last&sort=downloaded&src=myminifactory,cults3d', directSites)
  assert.deepEqual(nullsLast.result.items.map(i => i.downloads), [120, 0, null, null, null], 'unknown downloads go after a real 0')
  const downloaded = await search('q=count-sort&sort=downloaded&src=printables,myminifactory', directSites)
  assert.deepEqual(downloaded.result.items.map(i => i.downloads), [9, 0, null, null, null], "a site that doesn't report downloads goes last")
  assert.deepEqual(downloaded.result.notes, [
    "Printables can't sort a keyword search by downloads, so it ranks matches by popularity.",
    "MyMiniFactory can't sort by downloads, so it shows its most popular models.",
  ])
})

test('newest sorts across sites by date', async () => {
  const { result } = await search('q=newest-clip&sort=newest&src=printables,makerworld', directSites)
  assert.deepEqual(result.items.map(i => i.id), ['8', '1', '7', '3'])
})

test('a failing site is reported without blanking the others', async () => {
  const down = await search('q=half-down&src=printables,makerworld', c => (host(c) === 'api.printables.com' ? printablesPage : new Error('HTTP 503')))
  assert.deepEqual(down.result.items.map(i => i.src), ['printables', 'printables'])
  assert.equal(down.result.errors.makerworld, 'HTTP 503')

  const gql = await search('q=graphql-error&src=printables,cults3d', c => ({ errors: [{ message: `Bad ${host(c)}` }] }))
  assert.deepEqual(gql.result.errors, { printables: 'Bad api.printables.com', cults3d: 'Bad cults3d.com' },
    'GraphQL errors arrive with HTTP 200 and still count as failures')
  assert.equal(gql.result.hasMore, false, 'nothing came back')
})

test('each distinct upstream request is made once', async () => {
  const both = 'src=printables,makerworld'
  assert.equal((await search(`q=cache-me&${both}`, directSites)).calls.length, 2)
  assert.equal((await search(`q=cache-me&${both}`, directSites)).calls.length, 0, 'a repeat is answered from cache')
  assert.equal((await search(`q=cache-me&page=1&${both}`, directSites)).calls.length, 2, 'another page is another request')
  assert.equal((await search(`q=cache-me&free=1&${both}`, directSites)).calls.length, 1, 'free only changes the Printables request')
  assert.equal((await search(`cat=art&sort=popular&${both}`, directSites)).calls.length, 2)
  assert.equal((await search(`cat=art&sort=newest&${both}`, directSites)).calls.filter(c => host(c) === 'api.bambulab.com').length, 0,
    'MakerWorld browsing ignores the sort, so it is the same request')
})

test('notes explain what a site could not do', async () => {
  const notes = async (qs: string) => (await search(qs, directSites)).result.notes
  assert.deepEqual(await notes('q=notes-a&cat=toys&src=makerworld'), ["MakerWorld can't filter a keyword search by category, so its results ignore the category."])
  assert.deepEqual(await notes('cat=outdoor&src=makerworld'), ['MakerWorld has no Sports & outdoor category, so it has no results here.'])
  assert.deepEqual(await notes('q=notes-b&cat=outdoor&src=makerworld'), ["MakerWorld can't filter a keyword search by category, so its results ignore the category."],
    'a keyword search skips MakerWorld categories, so outdoor still has MakerWorld results')
  assert.deepEqual(await notes('cat=outdoor&src=printables'), [], 'no MakerWorld, no MakerWorld notes')
  assert.deepEqual(await notes('src=myminifactory'), ['MyMiniFactory has no trending list, so it shows its most popular models.'])
  assert.deepEqual(await notes('q=notes-e&src=myminifactory'), [], 'a keyword search ranks by popularity everywhere')
  assert.deepEqual(await notes('cat=art&src=myminifactory'), ['MyMiniFactory has no Art & design category, so it has no results here.'])
  assert.deepEqual(await notes('q=notes-c&cat=miniatures&src=cults3d'), ['Cults3D has no Miniatures category, so it has no results here.'])
  assert.deepEqual(await notes('q=notes-d&cat=art&src=cults3d'), [], 'Cults3D filters a keyword search by category')
  assert.deepEqual(await notes('sort=liked&cat=toys&src=makerworld'), ["MakerWorld can't sort a category by likes, so it shows the category's trending models."])
  assert.deepEqual(await notes('sort=liked&cat=outdoor&src=makerworld'), ['MakerWorld has no Sports & outdoor category, so it has no results here.'], 'one note per reason')
  assert.deepEqual(await notes('sort=liked&src=printables'), [], 'browsing Printables sorts by likes itself')
  assert.deepEqual(await notes('cat=art&sort=liked&src=myminifactory'), ['MyMiniFactory has no Art & design category, so it has no results here.'])
})

test('only GET /api/models/search is handled; everything else passes through untouched', async () => {
  const fell = (url: string, method = 'GET') => new Promise<boolean>(resolve =>
    modelsMiddleware({ url, method } as IncomingMessage, {} as ServerResponse, () => resolve(true)))
  assert.equal(await fell('/api/models/other'), true)
  assert.equal(await fell('//['), true, 'a malformed path on another route is not parsed here')
  assert.equal(await fell('/api/models/search', 'POST'), true)
})

// ── Caps and failure caching, on a mocked clock ─────────────────────────

/** Run fn with Date at `iso`, a moment no earlier test reached: fresh caps, nothing cached. */
async function at<T>(iso: string, fn: (advance: (ms: number) => void) => Promise<T>): Promise<T> {
  mock.timers.enable({ apis: ['Date'], now: Date.parse(iso) })
  try {
    return await fn(ms => mock.timers.tick(ms))
  } finally {
    mock.timers.reset()
  }
}

test('a site gets exactly its per-minute cap, and a refusal is not cached', () => at('2030-01-01T00:00:00Z', async advance => {
  const cap = SITES.find(s => s.key === 'printables')!.perMinute
  for (let i = 0; i < cap; i++) assert.equal((await search(`q=minute-${i}&src=printables`, directSites)).calls.length, 1)
  const refused = await search('q=minute-over&src=printables', directSites)
  assert.deepEqual([refused.calls.length, refused.result.errors.printables],
    [0, 'Nexus paused Printables requests to stay under its limit; try again in a minute'])
  advance(60_000)
  assert.equal((await search('q=minute-over&src=printables', directSites)).calls.length, 1, 'the next minute asks again')
}))

test('Cults3D also stops for the day after its daily cap', () => at('2030-02-01T00:00:00Z', async advance => {
  const site = SITES.find(s => s.key === 'cults3d')!
  for (let i = 0; i < site.perDay!; i++) {
    if (i > 0 && i % site.perMinute === 0) advance(60_000)
    assert.equal((await search(`q=day-${i}&src=cults3d`, directSites)).calls.length, 1, `request ${i}`)
  }
  advance(60_000)
  const refused = await search('q=day-over&src=cults3d', directSites)
  assert.deepEqual([refused.calls.length, refused.result.errors.cults3d],
    [0, 'Nexus paused Cults3D requests to stay under its limit; try again tomorrow (UTC)'])
  advance(24 * 3_600_000)
  assert.equal((await search('q=day-over&src=cults3d', directSites)).calls.length, 1, 'a new UTC day starts afresh')
}))

test('a failure is kept for a minute, then retried', () => at('2030-03-01T00:00:00Z', async advance => {
  assert.equal((await search('q=failing&src=printables', () => new Error('HTTP 429'))).calls.length, 1)
  advance(59_000)
  const kept = await search('q=failing&src=printables', directSites)
  assert.deepEqual([kept.calls.length, kept.result.errors.printables], [0, 'HTTP 429'], 'not retried straight away')
  advance(2_000)
  assert.equal((await search('q=failing&src=printables', directSites)).calls.length, 1)
}))
