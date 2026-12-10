<script lang="ts">
  import { onMount } from 'svelte'
  import { poll } from '../utils/poll.js'
  import { errorHint, fmt, fmtRate } from '../utils/format.js'
  import { SVC_ICON } from '../types.js'
  import Icon from './Icon.svelte'
  import VideoDl from './VideoDl.svelte'
  import Freshness from './Freshness.svelte'

  interface QbitStats {
    error?: string
    dl_speed: number; up_speed: number
    dl_total: number; up_total: number
    status: string; total: number; active: number
    downloading: number; seeding: number
    torrents: { name: string; state: string; progress: number; size: number; dlspeed: number; upspeed: number; eta: number }[]
  }

  interface NzbgetStats {
    error?: string
    dl_speed: number; remaining_mb: number; downloaded_mb: number
    paused: boolean; active: number; total: number
    groups: { name: string; status: string; size_mb: number; progress: number }[]
  }

  interface ArrStats {
    error?: string
    queue_count: number; missing: number; downloading: number; warning: number
    items: { title: string; status: string; timeleft?: string; size: number; sizeleft: number; progress: number; downloadClient?: string }[]
  }

  interface ProwlarrStats {
    error?: string
    indexer_count: number; queries: number; grabs: number; fails: number
  }

  interface MediaData {
    qbit: QbitStats
    nzbget: NzbgetStats
    sonarr: ArrStats
    radarr: ArrStats
    prowlarr: ProwlarrStats
  }

  const POLL_MS = 15000
  let stats = $state<MediaData | null>(null)
  let updatedAt = $state<number | null>(null)
  let failing = $state(false)

  // On failure keep the last stats; Freshness flags them as stale
  async function fetchStats() {
    try {
      const res = await fetch('/api/media/stats')
      if (!res.ok) throw new Error(`${res.status}`)
      stats = await res.json()
      updatedAt = Date.now()
      failing = false
    } catch {
      failing = true
    }
  }

  onMount(() => poll(fetchStats, POLL_MS))

  function fmtEta(seconds: number): string {
    if (!seconds || seconds <= 0 || seconds >= 8640000) return '\u2014'
    if (seconds < 60) return `${seconds}s`
    if (seconds < 3600) return `${Math.floor(seconds / 60)}m`
    const h = Math.floor(seconds / 3600)
    const m = Math.floor((seconds % 3600) / 60)
    return `${h}h ${m}m`
  }

  // qbit state → [badge label, css class]
  const STATES: Record<string, [string, string]> = {
    downloading: ['DL', 'downloading'], forcedDL: ['DL', 'downloading'],
    uploading: ['Seed', 'seeding'], forcedUP: ['Seed', 'seeding'], stalledUP: ['Seed', 'seeding'],
    pausedDL: ['Paused', 'paused'], pausedUP: ['Paused', 'paused'],
    stalledDL: ['Stalled', 'stalled'], queuedDL: ['Queued', 'stalled'], queuedUP: ['Queued', 'stalled'],
    checkingDL: ['Check', 'error'], checkingUP: ['Check', 'error'],
    moving: ['Moving', 'error'], missingFiles: ['Error', 'error'],
  }

  const stateLabel = (state: string) => STATES[state]?.[0] ?? state
  const stateClass = (state: string) => STATES[state]?.[1] ?? 'error'
</script>

<div class="media-section">
  <Freshness name="Media" {updatedAt} {failing} interval={POLL_MS} />

  <!-- NZBGet -->
  <div class="media-panel card">
    <div class="panel-header">
      <img src="{SVC_ICON}/nzbget.svg" alt="" class="panel-icon" />
      <div>
        <span class="panel-title">NZBGet</span>
        <span class="panel-subtitle">Usenet Downloader</span>
      </div>
      {#if stats?.nzbget && !stats.nzbget.error}
        <span class="panel-badge" class:connected={!stats.nzbget.paused} class:paused={stats.nzbget.paused}>
          {stats.nzbget.paused ? 'Paused' : 'Active'}
        </span>
      {:else}
        <span class="panel-badge offline">{stats?.nzbget?.error ? 'Error' : 'Loading'}</span>
      {/if}
    </div>

    {#if stats?.nzbget && !stats.nzbget.error}
      <div class="transfer-row">
        <div class="transfer-stat">
          <span class="transfer-icon dl"><Icon name="download" size="14px" /></span>
          <span class="transfer-label">Speed</span>
          <span class="transfer-value dl">{fmtRate(stats.nzbget.dl_speed)}</span>
        </div>
        <div class="transfer-stat">
          <span class="transfer-icon muted"><Icon name="database" size="14px" /></span>
          <span class="transfer-label">Remaining</span>
          <span class="transfer-value">{stats.nzbget.remaining_mb > 0 ? fmt(stats.nzbget.remaining_mb * 1048576) : '\u2014'}</span>
        </div>
        <div class="transfer-counts">
          <span class="count-pill">{stats.nzbget.active} <small>Active</small></span>
          <span class="count-pill">{stats.nzbget.total} <small>Queue</small></span>
        </div>
      </div>

      {#if stats.nzbget.groups.length > 0}
        <div class="item-list">
          {#each stats.nzbget.groups as g, i (i)}
            <div class="item-row">
              <div class="item-info">
                <span class="item-name" title={g.name}>{g.name}</span>
                <div class="item-meta">
                  <span class="item-badge {g.status === 'DOWNLOADING' ? 'downloading' : g.status === 'PAUSED' ? 'paused' : 'stalled'}">{g.status}</span>
                  <span class="item-detail">{fmt(g.size_mb * 1048576)}</span>
                </div>
              </div>
              <div class="item-progress-wrap">
                <div class="item-progress-track meter">
                  <div class="item-progress-fill downloading" style="width:{(g.progress * 100).toFixed(1)}%"></div>
                </div>
                <span class="item-pct">{(g.progress * 100).toFixed(0)}%</span>
              </div>
            </div>
          {/each}
        </div>
      {/if}
    {:else if stats?.nzbget?.error}
      <div class="panel-error">{errorHint('NZBGet', stats.nzbget.error)}</div>
    {:else}
      <div class="panel-error loading-pulse">Loading…</div>
    {/if}
  </div>

  <!-- qBittorrent -->
  <div class="media-panel card">
    <div class="panel-header">
      <img src="{SVC_ICON}/qbittorrent.svg" alt="" class="panel-icon" />
      <div>
        <span class="panel-title">qBittorrent</span>
        <span class="panel-subtitle">Torrent Client</span>
      </div>
      {#if stats?.qbit && !stats.qbit.error}
        <span class="panel-badge" class:connected={stats.qbit.status === 'connected'}
              class:firewalled={stats.qbit.status === 'firewalled'}>
          {stats.qbit.status === 'firewalled' ? 'VPN' : stats.qbit.status}
        </span>
      {:else}
        <span class="panel-badge offline">{stats?.qbit?.error ? 'Error' : 'Loading'}</span>
      {/if}
    </div>

    {#if stats?.qbit && !stats.qbit.error}
      <div class="transfer-row">
        <div class="transfer-stat">
          <span class="transfer-icon dl"><Icon name="download" size="14px" /></span>
          <span class="transfer-label">DL</span>
          <span class="transfer-value dl">{fmtRate(stats.qbit.dl_speed)}</span>
        </div>
        <div class="transfer-stat">
          <span class="transfer-icon ul"><Icon name="upload" size="14px" /></span>
          <span class="transfer-label">UL</span>
          <span class="transfer-value ul">{fmtRate(stats.qbit.up_speed)}</span>
        </div>
        <div class="transfer-counts">
          <span class="count-pill">{stats.qbit.downloading} <small>DL</small></span>
          <span class="count-pill">{stats.qbit.seeding} <small>Seed</small></span>
          <span class="count-pill">{stats.qbit.total} <small>Total</small></span>
        </div>
      </div>

      {#if stats.qbit.torrents.length > 0}
        <div class="item-list">
          {#each stats.qbit.torrents as t, i (i)}
            <div class="item-row">
              <div class="item-info">
                <span class="item-name" title={t.name}>{t.name}</span>
                <div class="item-meta">
                  <span class="item-badge {stateClass(t.state)}">{stateLabel(t.state)}</span>
                  <span class="item-detail">{fmt(t.size)}</span>
                  {#if t.dlspeed > 0}<span class="item-detail dl">{fmtRate(t.dlspeed)}</span>{/if}
                  {#if t.upspeed > 0}<span class="item-detail ul">{fmtRate(t.upspeed)}</span>{/if}
                  {#if t.eta > 0 && t.eta < 8640000}<span class="item-detail">{fmtEta(t.eta)}</span>{/if}
                </div>
              </div>
              <div class="item-progress-wrap">
                <div class="item-progress-track meter">
                  <div class="item-progress-fill {stateClass(t.state)}" style="width:{(t.progress * 100).toFixed(1)}%"></div>
                </div>
                <span class="item-pct">{(t.progress * 100).toFixed(0)}%</span>
              </div>
            </div>
          {/each}
        </div>
      {/if}
    {:else if stats?.qbit?.error}
      <div class="panel-error">{errorHint('qBittorrent', stats.qbit.error)}</div>
    {:else}
      <div class="panel-error loading-pulse">Loading…</div>
    {/if}
  </div>

  <!-- Video Downloader -->
  <VideoDl />

  <!-- Sonarr & Radarr -->
  <div class="arr-grid">
    {#each [
      { key: 'sonarr', icon: 'sonarr', title: 'Sonarr', sub: 'TV Shows' },
      { key: 'radarr', icon: 'radarr', title: 'Radarr', sub: 'Movies' },
    ] as arr (arr.key)}
      {@const d = stats?.[arr.key as 'sonarr' | 'radarr']}
      <div class="media-panel card">
        <div class="panel-header">
          <img src="{SVC_ICON}/{arr.icon}.svg" alt="" class="panel-icon" />
          <div>
            <span class="panel-title">{arr.title}</span>
            <span class="panel-subtitle">{arr.sub}</span>
          </div>
        </div>

        {#if d && !d.error}
          <div class="arr-summary">
            <div class="arr-stat">
              <span class="arr-stat-value">{d.queue_count}</span>
              <span class="arr-stat-label">In Queue</span>
            </div>
            <div class="arr-stat">
              <span class="arr-stat-value">{d.downloading}</span>
              <span class="arr-stat-label">Downloading</span>
            </div>
            <div class="arr-stat">
              <span class="arr-stat-value" class:warning={d.warning > 0}>{d.warning}</span>
              <span class="arr-stat-label">Warnings</span>
            </div>
            <div class="arr-stat">
              <span class="arr-stat-value muted">{d.missing}</span>
              <span class="arr-stat-label">Missing</span>
            </div>
          </div>

          {#if d.items.length > 0}
            <div class="item-list">
              {#each d.items as item, i (i)}
                <div class="item-row">
                  <div class="item-info">
                    <span class="item-name" title={item.title}>{item.title}</span>
                    <div class="item-meta">
                      <span class="item-badge {item.status === 'downloading' ? 'downloading' : 'stalled'}">{item.status}</span>
                      <span class="item-detail">{fmt(item.size)}</span>
                      {#if item.timeleft}<span class="item-detail">{item.timeleft}</span>{/if}
                      {#if item.downloadClient}<span class="item-detail">{item.downloadClient}</span>{/if}
                    </div>
                  </div>
                  <div class="item-progress-wrap">
                    <div class="item-progress-track meter">
                      <div class="item-progress-fill downloading" style="width:{(item.progress * 100).toFixed(1)}%"></div>
                    </div>
                    <span class="item-pct">{(item.progress * 100).toFixed(0)}%</span>
                  </div>
                </div>
              {/each}
            </div>
          {/if}
        {:else if d?.error}
          <div class="panel-error">{errorHint(arr.title, d.error)}</div>
        {:else}
          <div class="panel-error loading-pulse">Loading…</div>
        {/if}
      </div>
    {/each}
  </div>

  <!-- Prowlarr -->
  {#if stats?.prowlarr && !stats.prowlarr.error}
    <div class="media-panel card prowlarr-panel">
      <div class="panel-header">
        <img src="{SVC_ICON}/prowlarr.svg" alt="" class="panel-icon" />
        <div>
          <span class="panel-title">Prowlarr</span>
          <span class="panel-subtitle">Indexer Manager</span>
        </div>
      </div>
      <div class="prowlarr-stats">
        <div class="prowlarr-stat">
          <span class="prowlarr-value">{stats.prowlarr.indexer_count}</span>
          <span class="prowlarr-label">Indexers</span>
        </div>
        <div class="prowlarr-stat">
          <span class="prowlarr-value">{stats.prowlarr.queries.toLocaleString()}</span>
          <span class="prowlarr-label">Queries</span>
        </div>
        <div class="prowlarr-stat">
          <span class="prowlarr-value">{stats.prowlarr.grabs.toLocaleString()}</span>
          <span class="prowlarr-label">Grabs</span>
        </div>
        <div class="prowlarr-stat">
          <span class="prowlarr-value" class:warning={stats.prowlarr.fails > 0}>{stats.prowlarr.fails}</span>
          <span class="prowlarr-label">Failures</span>
        </div>
      </div>
    </div>
  {/if}
</div>

<style>
  .media-section {
    display: flex;
    flex-direction: column;
    gap: 1rem;
  }

  .media-panel { padding: 1.25rem 1.5rem; }

  .panel-header {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    margin-bottom: 1rem;
  }

  .panel-icon { width: 28px; height: 28px; border-radius: calc(var(--radius) - 2px); }
  .panel-title { font-size: var(--text-md); font-weight: 600; display: block; line-height: 1.2; }
  .panel-subtitle { font-size: var(--text-xs); color: var(--muted-foreground); }

  .panel-badge {
    margin-left: auto;
    font-size: var(--text-xs);
    padding: 2px 8px;
    border-radius: 9999px;
    font-weight: 500;
    text-transform: capitalize;
    background: var(--muted);
    color: var(--muted-foreground);
    border: 1px solid var(--border);
  }

  .panel-badge.connected {
    background: color-mix(in oklch, var(--ok) 12%, transparent);
    color: var(--ok);
    border-color: color-mix(in oklch, var(--ok) 25%, transparent);
  }

  .panel-badge.firewalled, .panel-badge.paused {
    background: color-mix(in oklch, var(--warn) 12%, transparent);
    color: var(--warn);
    border-color: color-mix(in oklch, var(--warn) 25%, transparent);
  }

  .panel-badge.offline {
    background: color-mix(in oklch, var(--destructive) 12%, transparent);
    color: var(--destructive);
    border-color: color-mix(in oklch, var(--destructive) 25%, transparent);
  }

  .panel-error { font-size: var(--text-xs); color: var(--muted-foreground); padding: 0.75rem 0; text-align: center; }

  /* Transfer stats */
  .transfer-row { display: flex; align-items: center; gap: 1rem; margin-bottom: 0.75rem; flex-wrap: wrap; }
  .transfer-stat { display: flex; align-items: center; gap: 0.4rem; }
  .transfer-icon { display: flex; }
  .transfer-icon.dl { color: var(--series-1); }
  .transfer-icon.ul { color: var(--series-2); }
  .transfer-icon.muted { color: var(--muted-foreground); }
  .transfer-label { font-size: var(--text-xs); color: var(--muted-foreground); }
  .transfer-value { font-size: var(--text-sm); font-weight: 600; font-family: var(--font-mono); font-variant-numeric: tabular-nums; }
  .transfer-value.dl { color: var(--series-1); }
  .transfer-value.ul { color: var(--series-2); }
  .transfer-counts { margin-left: auto; display: flex; gap: 0.35rem; }
  .count-pill { font-size: var(--text-xs); font-family: var(--font-mono); font-variant-numeric: tabular-nums; padding: 1px 7px; border-radius: 9999px; border: 1px solid var(--border); color: var(--muted-foreground); }
  .count-pill small { font-size: var(--text-xs); }

  /* Item list */
  .item-list { display: flex; flex-direction: column; gap: 0.5rem; border-top: 1px solid var(--border); padding-top: 0.75rem; }
  .item-row { display: flex; flex-direction: column; gap: 0.35rem; }
  .item-info { min-width: 0; }
  .item-name { font-size: var(--text-xs); font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; display: block; }
  .item-meta { display: flex; align-items: center; gap: 0.35rem; margin-top: 0.15rem; flex-wrap: wrap; }
  .item-badge { font-size: var(--text-xs); padding: 0 6px; border-radius: 9999px; border: 1px solid color-mix(in oklch, currentColor 25%, transparent); font-weight: 500; }
  .item-badge.downloading { background: color-mix(in oklch, var(--series-1) 10%, transparent); color: var(--series-1); }
  .item-badge.seeding { background: color-mix(in oklch, var(--series-2) 10%, transparent); color: var(--series-2); }
  .item-badge.paused { background: color-mix(in oklch, var(--warn) 10%, transparent); color: var(--warn); }
  .item-badge.stalled { background: color-mix(in oklch, var(--muted-foreground) 10%, transparent); color: var(--muted-foreground); }
  .item-badge.error { background: color-mix(in oklch, var(--destructive) 10%, transparent); color: var(--destructive); }
  .item-detail { font-size: var(--text-xs); font-family: var(--font-mono); color: var(--muted-foreground); }
  .item-detail.dl { color: var(--series-1); }
  .item-detail.ul { color: var(--series-2); }
  .item-progress-wrap { display: flex; align-items: center; gap: 0.5rem; }
  .item-progress-track { flex: 1; height: 4px; background: var(--muted); border-radius: 2px; overflow: hidden; }
  .item-progress-fill { height: 100%; border-radius: 2px; transition: width 300ms ease; }
  .item-progress-fill.downloading { background: var(--series-1); }
  .item-progress-fill.seeding { background: var(--series-2); }
  .item-progress-fill.paused { background: var(--warn); }
  .item-progress-fill.stalled { background: var(--muted-foreground); }
  .item-progress-fill.error { background: var(--destructive); }
  .item-pct { font-size: var(--text-xs); font-family: var(--font-mono); font-variant-numeric: tabular-nums; color: var(--muted-foreground); min-width: 2.5ch; text-align: right; }

  /* Arr grid */
  .arr-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 1rem; }
  .arr-summary { display: grid; grid-template-columns: repeat(4, 1fr); gap: 0.5rem; margin-bottom: 0.75rem; }
  .arr-stat { text-align: center; padding: 0.5rem 0.25rem; border-radius: calc(var(--radius) - 2px); border: 1px solid var(--border); }
  .arr-stat-value { font-size: var(--text-md); font-weight: 700; font-family: var(--font-mono); font-variant-numeric: tabular-nums; display: block; }
  .arr-stat-value.warning { color: var(--warn); }
  .arr-stat-value.muted { color: var(--muted-foreground); }
  .arr-stat-label { font-size: var(--text-xs); color: var(--muted-foreground); }

  /* Prowlarr */
  .prowlarr-stats { display: grid; grid-template-columns: repeat(4, 1fr); gap: 0.5rem; }
  .prowlarr-stat { text-align: center; padding: 0.5rem 0.25rem; border-radius: calc(var(--radius) - 2px); border: 1px solid var(--border); }
  .prowlarr-value { font-size: var(--text-md); font-weight: 700; font-family: var(--font-mono); font-variant-numeric: tabular-nums; display: block; }
  .prowlarr-value.warning { color: var(--warn); }
  .prowlarr-label { font-size: var(--text-xs); color: var(--muted-foreground); }

  @media (max-width: 640px) {
    .arr-grid { grid-template-columns: 1fr; }
    .arr-summary { grid-template-columns: repeat(2, 1fr); }
    .prowlarr-stats { grid-template-columns: repeat(2, 1fr); }
  }
</style>
