<script lang="ts">
  import { untrack } from 'svelte'
  import { getParam, setParam } from '../lib/utils/hash.js'
  import Icon from '../lib/components/Icon.svelte'
  import PageHeader from '../lib/components/PageHeader.svelte'
  import catalog from '../../server/models/catalog.json'

  interface Model {
    src: string
    id: string
    title: string
    url: string
    image: string | null
    author: string
    likes: number
    downloads: number | null
    date: string
    free: boolean
  }

  interface SearchResult {
    items: Model[]
    errors: Record<string, string>
    notes: string[]
    importBase: string | null
    sites: Site[]
    hasMore: boolean
  }

  interface Site { key: string; label: string; hint?: string }

  const LABEL: Record<string, string> = Object.fromEntries(catalog.thingportSites.map(s => [s.key, s.label]))
  const label = (key: string) => LABEL[key] ?? key
  const count = new Intl.NumberFormat(undefined, { notation: 'compact' })
  const monthFmt = new Intl.DateTimeFormat(undefined, { month: 'short', year: 'numeric' })

  // ── Filters, mirrored in the hash so a search survives reloads and can be shared ──
  const fromHash = (key: string, allowed: string[], fallback: string) => {
    const v = getParam(key) ?? ''
    return allowed.includes(v) ? v : fallback
  }
  let draft = $state(getParam('q') ?? '')
  let q = $state(getParam('q') ?? '')
  let cat = $state(fromHash('cat', catalog.categories.map(c => c.key), ''))
  let sort = $state(fromHash('sort', catalog.sorts.map(s => s.key), 'trending'))
  let free = $state(getParam('free') === '1')
  /** Sites this server can search, from its first answer */
  let sites = $state<Site[]>([])
  /** Chosen site keys; empty means all. A shared or old link can name sites this server doesn't have:
   * the server ignores those, and `chosen` leaves them out, without rewriting `src` (that would search again). */
  let src = $state<string[]>([...new Set((getParam('src') ?? '').split(',').filter(Boolean))])
  let chosen = $derived(src.filter(k => sites.some(s => s.key === k)))

  $effect(() => setParam('q', q))
  $effect(() => setParam('cat', cat))
  $effect(() => setParam('sort', sort === 'trending' ? null : sort))
  $effect(() => setParam('free', free ? '1' : null))
  $effect(() => setParam('src', src.length ? src.join(',') : null))

  // ── Results ──
  let items = $state<Model[]>([])
  let errors = $state<string[]>([])
  let notes = $state<string[]>([])
  let importBase = $state<string | null>(null)
  let loading = $state(false)
  let done = $state(false)
  /** Every chosen site failed on the last page: wait for Load more instead of retrying on scroll */
  let stalled = $state(false)
  let page = 0
  let seq = 0 // a newer search makes older responses stale

  const key = (m: Model) => `${m.src}:${m.id}`

  async function load(reset: boolean) {
    if (!reset && (loading || done)) return
    const mine = ++seq
    if (reset) {
      page = 0
      done = false
      stalled = false
      items = []
      notes = []
    }
    errors = []
    loading = true
    try {
      const qs = new URLSearchParams({ q, cat, sort, free: free ? '1' : '', src: src.join(','), page: String(page) })
      const res = await fetch(`/api/models/search?${qs}`)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const data: SearchResult = await res.json()
      if (mine !== seq) return
      notes = data.notes
      importBase = data.importBase
      sites = data.sites
      // Sites searched directly get a line each; Thingport's lists share one, with their reasons
      const direct = new Set(data.sites.map(s => s.key))
      const failed = Object.entries(data.errors)
      const viaThingport = failed.filter(([s]) => !direct.has(s))
      const reasons = [...new Set(viaThingport.map(([, msg]) => msg))].join('; ')
      errors = [
        ...failed.filter(([s]) => direct.has(s)).map(([s, msg]) => `${label(s)} didn't answer (${msg}).`),
        ...(viaThingport.length ? [`Thingport couldn't list ${viaThingport.map(([s]) => label(s)).join(', ')} (${reasons}).`] : []),
      ]
      // Pages can overlap, and so can items within one; keep the first of each
      const seen = new Set(items.map(key))
      const fresh: Model[] = []
      for (const m of data.items) if (!seen.has(key(m))) { seen.add(key(m)); fresh.push(m) }
      items = [...items, ...fresh]
      // "Done" is the server's call: Free only can empty a page while the sites still have more.
      // A page where every site failed waits for Try again instead.
      stalled = !data.hasMore && errors.length > 0
      if (!stalled) page++
      done = !data.hasMore && !stalled
    } catch (err) {
      if (mine === seq) {
        errors = [`Search failed (${err instanceof Error ? err.message : 'no response'}).`]
        stalled = true
      }
    } finally {
      if (mine === seq) loading = false
    }
  }

  // Any filter change starts a new search, after a pause so that arrowing through a select's
  // options searches once, not per option. The change cancels the search in flight at once,
  // and `loading` keeps the scroll observer from fetching a page of the old results meanwhile.
  $effect(() => {
    void [q, cat, sort, free, src.join(',')]
    untrack(() => { seq++; loading = true })
    const timer = setTimeout(() => untrack(() => load(true)), 150)
    return () => clearTimeout(timer)
  })

  // Load the next page as the end of the grid scrolls near. The observer is
  // rebuilt after every load, so a sentinel still on screen asks for another
  // page, and it watches the box that actually scrolls: the content panel on
  // wider screens, the window on phones.
  let sentinel = $state<HTMLElement | null>(null)
  $effect(() => {
    if (!sentinel || loading || done || stalled || page === 0) return
    const panel = sentinel.closest<HTMLElement>('.main-content')
    const root = panel && ['auto', 'scroll'].includes(getComputedStyle(panel).overflowY) ? panel : null
    const io = new IntersectionObserver(entries => {
      if (entries[0].isIntersecting) load(false)
    }, { root, rootMargin: '600px' })
    io.observe(sentinel)
    return () => io.disconnect()
  })

  function submit(e: SubmitEvent) {
    e.preventDefault()
    q = draft.trim()
  }

  const isOn = (key: string) => chosen.length === 0 || chosen.includes(key)

  function toggleSite(key: string) {
    const all = sites.map(s => s.key)
    const on = all.filter(isOn)
    const next = on.includes(key) ? on.filter(k => k !== key) : all.filter(k => k === key || on.includes(k))
    if (next.length) src = next.length === all.length ? [] : next // at least one stays on
  }

  function clearFilters() {
    draft = ''
    q = ''
    cat = ''
    free = false
    src = []
  }

  function date(iso: string): string {
    const d = new Date(iso)
    return Number.isNaN(d.getTime()) ? '' : monthFmt.format(d)
  }

  let filtered = $derived(Boolean(q || cat || free || chosen.length))
</script>

{#snippet chevron()}
  <svg class="chevron" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" /></svg>
{/snippet}

<PageHeader title="Models" subtitle="Trending and search across 3D-model sites">
  {#if items.length}
    <div class="page-stat">
      <div class="page-stat-value">{items.length}</div>
      <div class="page-stat-label">models shown</div>
    </div>
  {/if}
</PageHeader>

<form class="controls" onsubmit={submit} role="search">
  <div class="search-wrap">
    <span class="search-icon"><Icon name="magnifier" size="14px" /></span>
    <input
      type="search"
      class="search-input"
      name="model-search"
      placeholder="Search models, then press Enter…"
      aria-label="Search models"
      autocomplete="off"
      bind:value={draft}
      oninput={() => { if (!draft) q = '' }}
    />
  </div>
  <label class="select-wrap">
    <span class="visually-hidden">Category</span>
    <select class="select" bind:value={cat}>
      <option value="">All categories</option>
      {#each catalog.categories as c (c.key)}<option value={c.key}>{c.label}</option>{/each}
    </select>
    {@render chevron()}
  </label>
  <label class="select-wrap">
    <span class="visually-hidden">Sort</span>
    <select class="select" bind:value={sort}>
      {#each catalog.sorts as s (s.key)}<option value={s.key}>{s.label}</option>{/each}
    </select>
    {@render chevron()}
  </label>
  <div class="toggles" role="group" aria-label="Sources and price">
    {#each sites as s (s.key)}
      <button
        type="button"
        class="toggle"
        aria-pressed={isOn(s.key)}
        title={s.hint}
        onclick={() => toggleSite(s.key)}
      >{s.label}</button>
    {/each}
    <button type="button" class="toggle" aria-pressed={free} onclick={() => free = !free}>Free only</button>
  </div>
</form>

{#each notes as line (line)}<p class="stale-note">{line}</p>{/each}
{#each errors as line (line)}<p class="stale-note warn">{line}</p>{/each}

{#if loading && items.length === 0}
  <div class="grid" aria-hidden="true">
    {#each [0, 1, 2, 3, 4, 5, 6, 7] as i (i)}
      <div class="card model"><div class="thumb skeleton"></div><div class="body"><div class="skeleton" style="width:80%"></div><div class="skeleton" style="width:50%"></div></div></div>
    {/each}
  </div>
{:else if items.length === 0 && done}
  <div class="empty-state">
    <span class="empty-icon"><Icon name="box" size="48px" /></span>
    <p>No models found</p>
    {#if filtered}<button class="clear-btn" onclick={clearFilters}>Clear filters</button>{/if}
  </div>
{:else}
  <div class="grid">
    {#each items as m (key(m))}
      <article class="card model">
        <a class="thumb" href={m.url} target="_blank" rel="noopener noreferrer" tabindex="-1" aria-hidden="true">
          {#if m.image}<img src={m.image} alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" />{/if}
          <span class="badge">{label(m.src)}</span>
          {#if !m.free}<span class="paid">Paid</span>{/if}
        </a>
        <div class="body">
          <a class="title" href={m.url} target="_blank" rel="noopener noreferrer" title={m.title}>{m.title}</a>
          <span class="author">{m.author ? `by ${m.author}` : ' '}</span>
          <span class="stats">{[`${count.format(m.likes)} likes`, m.downloads === null ? '' : `${count.format(m.downloads)} downloads`, date(m.date)].filter(Boolean).join(' · ')}</span>
          <div class="actions">
            {#if importBase}
              <a class="btn primary" href={importBase + encodeURIComponent(m.url)} target="_blank" rel="noopener">Import</a>
            {/if}
            <a class="btn" href={m.url} target="_blank" rel="noopener noreferrer">Open</a>
          </div>
        </div>
      </article>
    {/each}
  </div>
  <div bind:this={sentinel} class="sentinel"></div>
  {#if !done && (items.length || stalled)}
    <button class="clear-btn more" onclick={() => load(false)} disabled={loading}>{loading ? 'Loading…' : stalled ? 'Try again' : 'Load more'}</button>
  {/if}
{/if}

<style>
  .controls { display: flex; flex-wrap: wrap; align-items: center; gap: 0.6rem; margin-bottom: 1rem; }
  .search-wrap { flex: 1 1 260px; max-width: 420px; }

  /* Arcane's select trigger: px-3, a gap-2 and a muted 16px chevron, not the browser's arrow on the edge */
  .select-wrap { position: relative; display: inline-flex; }
  .select {
    appearance: none; min-height: 2.25rem; width: 100%; padding: 0 2.25rem 0 0.75rem;
    font: inherit; font-size: var(--text-sm); color: var(--foreground);
    background: color-mix(in oklch, var(--input) 80%, transparent); border-radius: var(--radius);
    /* A transparent border, not none: forced-colors mode draws it, so the box stays visible */
    border: 1px solid transparent; outline: none;
    cursor: pointer; transition: background-color 150ms ease;
  }
  .select:hover { background: color-mix(in oklch, var(--input) 90%, transparent); }
  .select option { background: var(--card); color: var(--foreground); }
  /* The ring for normal mode; the transparent outline is what forced-colors mode shows instead */
  .select:focus-visible { box-shadow: 0 0 0 2px var(--ring); outline: 2px solid transparent; outline-offset: 2px; }
  .chevron { position: absolute; right: 0.75rem; top: 50%; transform: translateY(-50%); pointer-events: none; color: var(--muted-foreground); }

  .toggles { display: flex; flex-wrap: wrap; gap: 0.4rem; }
  .toggle {
    display: inline-flex; align-items: center; min-height: 2.25rem; padding: 0 0.85rem;
    font: inherit; font-size: var(--text-xs); font-weight: 500; color: var(--muted-foreground);
    background: transparent; border: 1px solid var(--border); border-radius: var(--radius); cursor: pointer;
    transition: color 150ms ease, background-color 150ms ease, border-color 150ms ease, transform 160ms ease-out;
  }
  .toggle:hover { color: var(--foreground); }
  .toggle:active, .btn:active, .more:active:not(:disabled) { transform: scale(0.97); }
  .toggle[aria-pressed='true'] {
    color: var(--primary-text); border-color: color-mix(in oklch, var(--primary) 45%, transparent);
    background: color-mix(in oklch, var(--primary) 12%, transparent);
  }
  .stale-note { margin: 0 0 0.6rem; }

  .grid { display: grid; gap: 0.9rem; grid-template-columns: repeat(auto-fill, minmax(210px, 1fr)); }

  .model { display: flex; flex-direction: column; }
  .model:hover { border-color: var(--border); }

  .thumb { position: relative; display: block; aspect-ratio: 4 / 3; background: oklch(1 0 0 / 4%); overflow: hidden; }
  .thumb img { width: 100%; height: 100%; object-fit: cover; display: block; transition: transform 250ms cubic-bezier(0.23, 1, 0.32, 1); }
  /* Only a real pointer hovers; on touch a tap would trigger it */
  @media (hover: hover) and (pointer: fine) {
    .model:hover .thumb img { transform: scale(1.03); }
  }
  .thumb.skeleton { height: auto; border-radius: 0; }

  .badge, .paid {
    position: absolute; top: 0.5rem; padding: 2px 8px; border-radius: 999px;
    font-size: 0.6875rem; font-weight: 600; backdrop-filter: blur(6px);
    background: color-mix(in oklch, var(--background) 75%, transparent);
  }
  .badge { left: 0.5rem; color: var(--foreground); border: 1px solid var(--border); }
  .paid { right: 0.5rem; color: var(--foreground); border: 1px solid var(--border); }

  .body { display: flex; flex-direction: column; gap: 0.3rem; padding: 0.7rem 0.8rem 0.8rem; flex: 1; min-width: 0; }
  .body .skeleton { margin: 0.2rem 0; }
  .title {
    font-size: var(--text-sm); font-weight: 600; line-height: 1.35; color: var(--foreground); text-decoration: none;
    display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; min-height: 2.7em;
  }
  .title:hover { color: var(--primary-text); }
  .author, .stats { font-size: var(--text-xs); color: var(--muted-foreground); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .stats { font-variant-numeric: tabular-nums; }

  .actions { display: flex; gap: 0.4rem; margin-top: auto; padding-top: 0.4rem; }
  .btn {
    flex: 1; display: inline-flex; align-items: center; justify-content: center; min-height: 2rem;
    font-size: var(--text-xs); font-weight: 600; text-decoration: none; color: var(--foreground);
    border: 1px solid var(--border); border-radius: var(--radius); box-shadow: var(--button-shadow);
    transition: background-color 150ms ease, transform 160ms ease-out;
  }
  .btn:hover { background: var(--accent); }
  .btn.primary { color: var(--primary-foreground); background: var(--primary); border-color: transparent; }
  .btn.primary:hover { background: color-mix(in oklch, var(--primary) 85%, white); }

  .sentinel { height: 1px; }
  .more { display: block; margin: 1.25rem auto 0; transition: transform 160ms ease-out; }

  @media (max-width: 640px) {
    .search-wrap { flex-basis: 100%; }
    /* Category and sort share a row while both fit ("Most downloaded" needs ~9.5rem); the toggles get the next */
    .select-wrap { flex: 1 1 9.5rem; min-width: 0; }
    .toggles { flex-basis: 100%; }
  }
  @media (max-width: 480px) {
    .grid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0.6rem; }
    .body { padding: 0.6rem; }
    .stats { white-space: normal; }
  }
</style>
