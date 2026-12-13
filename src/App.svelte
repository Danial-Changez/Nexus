<script lang="ts">
  import { onMount, tick } from 'svelte'
  import { MediaQuery } from 'svelte/reactivity'
  import Sidebar from './lib/components/Sidebar.svelte'
  import Palette from './lib/components/Palette.svelte'
  import Overview from './pages/Overview.svelte'
  import Metrics from './pages/Metrics.svelte'
  import Services from './pages/Services.svelte'
  import Containers from './pages/Containers.svelte'
  import Network from './pages/Network.svelte'
  import Media from './pages/Media.svelte'
  import Models from './pages/Models.svelte'
  import { poll } from './lib/utils/poll.js'
  import { hashPage } from './lib/utils/hash.js'
  import { PAGE_IDS } from './lib/pages.js'
  import {
    SVC_ICON, type Heartbeat, type Host, type HostData, type HostHistory, type HostMetrics, type ServiceGroup,
    type ServiceHistory, type ServiceItem, type ServiceStatus, type WolConfig, type WolStatus,
  } from './lib/types.js'
  import { getJson } from './lib/api.js'

  let activePage = $state(PAGE_IDS.includes(hashPage()) ? hashPage() : 'overview')
  // Below 768px the sidebar starts collapsed and opens over the content
  const narrow = new MediaQuery('max-width: 768px')
  let collapsed = $derived(narrow.current)
  let paletteOpen = $state(false)

  $effect(() => {
    if (hashPage() !== activePage) location.hash = activePage
  })

  function showPage(page: string) {
    if (narrow.current) collapsed = true
    if (page === activePage || !PAGE_IDS.includes(page)) return
    if (!document.startViewTransition) {
      activePage = page
      return
    }
    document.startViewTransition(() => {
      activePage = page
      return tick()
    })
  }

  // ── Config (loaded from server) ──
  let hosts = $state<Host[]>([])
  let services = $state<ServiceGroup[]>([])
  let overviewServiceNames = $state<string[]>([])
  let wolConfig = $state<WolConfig | null>(null)

  async function loadConfig() {
    try {
      const res = await fetch('/api/config')
      const config = await res.json()
      hosts = config.hosts || []
      overviewServiceNames = config.overview_services || []
      wolConfig = config.wol || null

      // Resolve short icon names to full URLs
      services = (config.services || []).map((group: ServiceGroup) => ({
        ...group,
        items: group.items.map((svc: ServiceItem) => ({
          ...svc,
          icon: svc.icon.startsWith('http')
            ? svc.icon
            : `${SVC_ICON}/${svc.icon}.svg`,
        })),
      }))
    } catch (err) {
      console.error('Failed to load config:', err)
    }
  }

  // ── Telemetry State (read server-side from Proxmox and TrueNAS, see server/hosts.ts) ──
  let hostData = $state<Map<string, HostData>>(new Map())
  let hostHistory = $state<Map<string, HostHistory>>(new Map())
  let hostView = $derived(new Map([...hostData].map(([key, d]) => [key, { ...d, history: hostHistory.get(key) }])))

  async function refreshHosts() {
    if (!hosts.length) return
    let body: Record<string, HostMetrics | { error: string }>
    try {
      body = await getJson('/api/hosts')
    } catch (err) {
      const error = err instanceof Error ? err.message : 'no response'
      body = Object.fromEntries(hosts.map(h => [h.key, { error }]))
    }
    hostData = new Map(hosts.map((h: Host): [string, HostData] => {
      const prev = hostData.get(h.key)
      const next = body[h.key] ?? { error: 'not reported' }
      // Keep the last good values on failure, marked stale
      if ('error' in next) return [h.key, prev?.updatedAt ? { ...prev, stale: true } : { error: next.error }]
      return [h.key, { ...next, updatedAt: Date.now() }]
    }))
  }

  async function refreshHistory() {
    if (!hosts.length) return
    type Raw = Omit<HostHistory, 'ts'> & { ts: number[] }
    const body = await getJson<Record<string, Raw | { error: string }>>('/api/hosts/history')
    const fresh = Object.entries(body).flatMap(([key, h]) =>
      'error' in h ? [] : [[key, { ...h, ts: h.ts.map(t => new Date(t * 1000).toISOString()) }] as const])
    hostHistory = new Map([...hostHistory, ...fresh])
  }

  // ── Service Status and heartbeats (checked server-side, see server/status.ts) ──
  let serviceStatus = $state<Map<string, ServiceStatus>>(new Map())
  let heartbeats = $state<Heartbeat[]>([])

  function toStatus({ history, downSince }: ServiceHistory): ServiceStatus {
    const last = history.at(-1)
    if (!last) return { status: 'checking', latency: null, history }
    return { status: last.up ? 'up' : 'down', latency: last.latency, history, downSince: last.up ? undefined : downSince }
  }

  async function refreshServices() {
    try {
      const res = await fetch('/api/status')
      if (!res.ok) return
      const data: Record<string, ServiceHistory> = await res.json()
      serviceStatus = new Map(Object.entries(data).map(([href, h]) => [href, toStatus(h)]))
    } catch { /* keep last known; StatusLine shows its age */ }
    heartbeats = await getJson<Heartbeat[]>('/api/heartbeats').catch(() => heartbeats)
  }

  // ── Upstream health (Pi-hole, media stack) for the Overview status sentence ──
  const MEDIA_NAMES: Record<string, string> = { qbit: 'qBittorrent', nzbget: 'NZBGet', sonarr: 'Sonarr', radarr: 'Radarr', prowlarr: 'Prowlarr' }
  let upstreamProblems = $state<string[]>([])

  async function refreshUpstreams() {
    const problems: string[] = []
    try {
      const res = await fetch('/api/pihole/stats')
      const body: { error?: string } | null = res.ok ? await res.json() : null
      // An unconfigured Pi-hole is absent, not a problem
      if (!body || (body.error && !/not configured/i.test(body.error))) problems.push('Pi-hole')
    } catch { problems.push('Pi-hole') }
    try {
      const res = await fetch('/api/media/stats')
      if (!res.ok) throw new Error()
      const stats: Record<string, { error?: string }> = await res.json()
      for (const [key, s] of Object.entries(stats)) {
        // Unconfigured services aren't problems, just absent
        if (s?.error && !/not configured/i.test(s.error)) problems.push(MEDIA_NAMES[key] ?? key)
      }
    } catch { problems.push('Media stack') }
    upstreamProblems = problems
  }

  // ── WoL Status ──
  let wolStatus = $state<WolStatus | null>(null)

  async function refreshWolStatus() {
    if (!wolConfig) return
    try {
      const res = await fetch('/api/wol/status')
      if (res.ok) wolStatus = await res.json()
    } catch { /* ignore */ }
  }

  // ── Keyboard: ⌘K / Ctrl+K or / opens the palette, number keys jump to pages ──
  function onKeydown(e: KeyboardEvent) {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault()
      paletteOpen = !paletteOpen
      return
    }
    const target = e.target as HTMLElement
    if (paletteOpen || e.metaKey || e.ctrlKey || e.altKey || target.closest('input, textarea, select, [contenteditable], dialog')) return
    if (e.key === '/') {
      e.preventDefault()
      paletteOpen = true
    } else if (/^[1-9]$/.test(e.key) && +e.key <= PAGE_IDS.length) {
      location.hash = PAGE_IDS[+e.key - 1]
    }
  }

  // ── Init & Intervals ──
  onMount(() => {
    const onHashChange = () => showPage(hashPage())
    window.addEventListener('hashchange', onHashChange)
    let stops: (() => void)[] = []
    loadConfig().then(() => {
      stops = [
        poll(refreshHosts, 10000),
        poll(refreshHistory, 60000),
        poll(refreshServices, 30000),
        poll(refreshWolStatus, 10000),
        poll(refreshUpstreams, 60000),
      ]
    })
    return () => {
      window.removeEventListener('hashchange', onHashChange)
      stops.forEach(stop => stop())
    }
  })
</script>

<svelte:window onkeydown={onKeydown} />

<div class="app-layout">
  <Sidebar {activePage} bind:collapsed onsearch={() => paletteOpen = true} />

  <main class="main-content" class:sidebar-collapsed={collapsed}>
    {#if activePage === 'overview'}
      <Overview
        {hosts} {services} {overviewServiceNames} hostData={hostView} {serviceStatus} {heartbeats} {upstreamProblems}
        {wolConfig} {wolStatus}
      />
    {:else if activePage === 'metrics'}
      <Metrics {hosts} hostData={hostView} />
    {:else if activePage === 'services'}
      <Services {services} {serviceStatus} {heartbeats} />
    {:else if activePage === 'containers'}
      <Containers {hosts} />
    {:else if activePage === 'network'}
      <Network {hosts} hostData={hostView} />
    {:else if activePage === 'media'}
      <Media />
    {:else if activePage === 'models'}
      <Models />
    {/if}
  </main>
</div>

<Palette bind:open={paletteOpen} {hosts} {services} {serviceStatus} {wolConfig} {wolStatus} />

<style>
  .app-layout {
    display: flex;
    min-height: 100vh;
  }

  /* Floating content panel beside the floating sidebar (Arcane shell); the panel scrolls, not the window */
  .main-content {
    flex: 1;
    min-width: 0;
    height: calc(100dvh - 1rem);
    margin: 0.5rem 0.5rem 0.5rem var(--sidebar-width);
    padding: 1.25rem 1.5rem 1rem;
    overflow-y: auto;
    overflow-x: clip;
    background: var(--background);
    border-radius: var(--radius);
    box-shadow: var(--shell-shadow);
    transition: margin-left 200ms ease-out;
    position: relative;
    z-index: 1;
  }

  .main-content.sidebar-collapsed {
    margin-left: var(--sidebar-collapsed-width);
  }

  @media (max-width: 768px) {
    .main-content {
      margin-left: var(--sidebar-collapsed-width);
      padding: 1.25rem 1rem;
    }
  }

  /* Phone: no panel, the page scrolls under the floating tab bar */
  @media (max-width: 480px) {
    .main-content,
    .main-content.sidebar-collapsed {
      height: auto;
      margin: 0;
      overflow: clip;
      border-radius: 0;
      box-shadow: none;
      padding: 1.25rem 0.75rem calc(var(--tabbar-height) + var(--tabbar-inset) + 1.5rem);
    }
  }
</style>
