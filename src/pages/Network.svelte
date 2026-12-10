<script lang="ts">
  import { untrack } from 'svelte'
  import { poll } from '../lib/utils/poll.js'
  import { getParam, setParam } from '../lib/utils/hash.js'
  import type { Host } from '../lib/types.js'
  import { fmtRate, fmt } from '../lib/utils/format.js'
  import { cutoffIndex } from '../lib/utils/chart.js'
  import Sparkline from '../lib/components/Sparkline.svelte'
  import Selector from '../lib/components/Selector.svelte'
  import PiholeStats from '../lib/components/PiholeStats.svelte'
  import PageHeader from '../lib/components/PageHeader.svelte'
  import Icon from '../lib/components/Icon.svelte'
  import { hostIcon, isVirtualInterface } from '../lib/utils/hosts.js'
  import * as glances from '../lib/glances.js'


  interface Props {
    hosts?: Host[]
  }

  let { hosts = [] }: Props = $props()

  // Current interface data + history snapshots for charts
  let networkData = $state(new Map<string, glances.NetIface[]>())
  let historySnapshot = $state(new Map())
  let loading = $state(true)

  const HISTORY_LENGTH = 2880   // ~30s poll × 2880 = 24h of data
  const POLL_INTERVAL  = 30000 // 30 seconds between fetches

  // Time range options
  const RANGES = [
    { label: '10m', seconds: 600 },
    { label: '30m', seconds: 1800 },
    { label: '1h',  seconds: 3600 },
    { label: '6h',  seconds: 21600 },
    { label: '24h', seconds: 86400 },
  ]
  let activeLabel = $state(getParam('range') ?? '1h')
  $effect(() => setParam('range', activeLabel === '1h' ? null : activeLabel))
  let activeRange = $derived(RANGES.find(r => r.label === activeLabel) ?? RANGES[2])

  // Mutable history store (not reactive — we snapshot it into state when needed)
  const _hist = new Map()

  function snapshotHistory() {
    const snap = new Map()

    for (const [hostKey, ifaceMap] of _hist) {
      const inner = new Map()
      for (const [ifaceName, h] of ifaceMap) {
        const startIdx = cutoffIndex(h.ts, activeRange.seconds)
        inner.set(ifaceName, {
          rx: h.rx.slice(startIdx),
          tx: h.tx.slice(startIdx),
          ts: h.ts.slice(startIdx),
        })
      }
      snap.set(hostKey, inner)
    }
    historySnapshot = snap
  }

  async function fetchNetworkForHost(host: Host): Promise<[string, glances.NetIface[]] | null> {
    try {
      const interfaces = (await glances.network(host.key))
        .filter(i => i.name !== 'lo' && (!host.interface || i.name === host.interface))

      // Append to history
      if (!_hist.has(host.key)) _hist.set(host.key, new Map())
      const hostH = _hist.get(host.key)
      const now = new Date().toISOString()

      for (const iface of interfaces) {
        if (!hostH.has(iface.name)) hostH.set(iface.name, { rx: [], tx: [], ts: [] })
        const h = hostH.get(iface.name)
        h.rx.push(iface.rx)
        h.tx.push(iface.tx)
        h.ts.push(now)
        if (h.rx.length > HISTORY_LENGTH) {
          h.rx = h.rx.slice(-HISTORY_LENGTH)
          h.tx = h.tx.slice(-HISTORY_LENGTH)
          h.ts = h.ts.slice(-HISTORY_LENGTH)
        }
      }

      return [host.key, interfaces]
    } catch {
      return null
    }
  }

  async function fetchNetwork() {
    const results = await Promise.all(hosts.map(fetchNetworkForHost))
    const newData = new Map()
    for (const r of results) {
      if (r) newData.set(r[0], r[1])
    }
    networkData = newData
    snapshotHistory()
    loading = false
  }

  // Filter out Glances counter-reset spikes (replace with 0)
  const SPIKE_THRESHOLD = 312_500_000 // 2.5 Gbps = 312.5 MB/s max realistic rate
  function cleanRates(arr: number[]): number[] {
    return arr.map((v: number) => (v != null && v >= 0 && v <= SPIKE_THRESHOLD) ? v : 0)
  }

  async function fetchHistoryForHost(host: Host) {
    try {
      const { ts, series } = await glances.networkHistory(host.key)
      if (!_hist.has(host.key)) _hist.set(host.key, new Map())
      const hostH = _hist.get(host.key)
      for (const [name, rx] of Object.entries(series.bytes_recv ?? {})) {
        if (name === 'lo' || (host.interface && name !== host.interface)) continue
        hostH.set(name, {
          rx: cleanRates(rx.slice(-HISTORY_LENGTH)),
          tx: cleanRates((series.bytes_sent?.[name] ?? []).slice(-HISTORY_LENGTH)),
          ts: ts.slice(-HISTORY_LENGTH),
        })
      }
    } catch {
      // Endpoint may not exist
    }
  }

  async function fetchNetworkHistory() {
    await Promise.all(hosts.map(fetchHistoryForHost))
    snapshotHistory()
  }

  // Hosts arrive with the config; start polling once they're known
  $effect(() => {
    if (!hosts.length) return
    return untrack(() => {
      fetchNetworkHistory()
      return poll(fetchNetwork, POLL_INTERVAL)
    })
  })

  // Total bandwidth: exclude docker VM — its ens18 traffic is already carried by proxmox nic0
  let totals = $derived(
    [...networkData.entries()]
      .filter(([key]) => key !== 'docker')
      .flatMap(([, ifaces]) => ifaces)
      .reduce((t, i) => ({ rx: t.rx + i.rx, tx: t.tx + i.tx }), { rx: 0, tx: 0 })
  )
</script>

<PageHeader title="Network">
  <div class="page-stat">
    <span class="stat-icon rx"><Icon name="arrowDown" size="18px" /></span>
    <div>
      <div class="page-stat-value rx">{fmtRate(totals.rx)}</div>
      <div class="page-stat-label">Total download</div>
    </div>
  </div>
  <div class="page-divider"></div>
  <div class="page-stat">
    <span class="stat-icon tx"><Icon name="arrowUp" size="18px" /></span>
    <div>
      <div class="page-stat-value tx">{fmtRate(totals.tx)}</div>
      <div class="page-stat-label">Total upload</div>
    </div>
  </div>
</PageHeader>

<div class="controls-bar">
  <Selector options={RANGES} value={activeLabel} onselect={k => { activeLabel = k; snapshotHistory() }} />
</div>

<PiholeStats />

{#each hosts as host (host.key)}
  {@const interfaces = networkData.get(host.key) ?? []}
  <div class="host-section">
    <div class="host-label">
      <span class="host-label-icon"><Icon name={hostIcon(host.key)} size="16px" /></span>
      {host.name}
      {#if interfaces.length > 0}
        <span class="host-iface-count">{interfaces.length} interfaces</span>
      {/if}
    </div>

    {#if interfaces.length === 0}
      <div class="empty-hint" class:loading-pulse={loading}>{loading ? 'Loading…' : `Glances on ${host.name} isn't responding.`}</div>
    {:else}
      {#each interfaces as iface (iface.name)}
        {@const hist = historySnapshot?.get(host.key)?.get(iface.name)}
        {@const isPhysical = !isVirtualInterface(iface.name)}
        <div class="iface-card card" class:secondary={!isPhysical}>
          <div class="iface-header">
            <span class="iface-icon" class:physical={isPhysical}><Icon name="global" size="18px" /></span>
            <span class="iface-name">{iface.name}</span>
            {#if iface.up !== undefined}
              <span class="iface-badge" class:up={iface.up} class:down={!iface.up}>
                {iface.up ? 'Up' : 'Down'}
              </span>
            {/if}
          </div>

          <!-- Current rates -->
          <div class="iface-rates">
            <div class="rate-box rx">
              <span class="rate-icon rx"><Icon name="arrowDown" size="16px" /></span>
              <div class="rate-info">
                <span class="rate-label">Download</span>
                <span class="rate-value">{fmtRate(iface.rx)}</span>
              </div>
              <span class="rate-total">{fmt(iface.rxTotal)} total</span>
            </div>
            <div class="rate-box tx">
              <span class="rate-icon tx"><Icon name="arrowUp" size="16px" /></span>
              <div class="rate-info">
                <span class="rate-label">Upload</span>
                <span class="rate-value">{fmtRate(iface.tx)}</span>
              </div>
              <span class="rate-total">{fmt(iface.txTotal)} total</span>
            </div>
          </div>

          <!-- Traffic history chart -->
          {#if hist && hist.rx.length > 0}
            <div class="iface-chart">
              <div class="chart-header">
                <h3 class="chart-title">Traffic history</h3>
                <div class="chart-legend">
                  <span class="legend-item"><span class="legend-dot rx"></span>Download</span>
                  <span class="legend-item"><span class="legend-dot tx"></span>Upload</span>
                </div>
              </div>
              <Sparkline
                series={[{ points: hist.tx, color: 'series2' }, { points: hist.rx, color: 'series1' }]}
                label="{host.name} {iface.name} traffic. Peak download {fmtRate(Math.max(0, ...hist.rx))}, peak upload {fmtRate(Math.max(0, ...hist.tx))}"
                timestamps={hist.ts}
                fmtAxis={fmt}
                height="250px"
                rows={i => [
                  { dot: 'series1', label: 'Download', value: fmtRate(hist.rx[i] ?? 0) },
                  { dot: 'series2', label: 'Upload', value: fmtRate(hist.tx[i] ?? 0) },
                ]}
              />
            </div>
          {/if}
        </div>
      {/each}
    {/if}
  </div>
{/each}

<style>
  .page-stat {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    text-align: left;
  }

  .stat-icon { display: flex; }
  .stat-icon.rx { color: var(--series-1); }
  .stat-icon.tx { color: var(--series-2); }

  .page-stat-value {
    font-size: var(--text-lg);
    font-family: var(--font-mono);
  }

  .page-stat-value.rx { color: var(--foreground); }
  .page-stat-value.tx { color: var(--foreground); }

  .controls-bar {
    display: flex;
    justify-content: flex-end;
    margin-bottom: 1rem;
  }

  .host-section {
    margin-bottom: 2rem;
  }

  .host-label {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    font-size: var(--text-xs);
    font-weight: 600;

    color: var(--muted-foreground);
    margin-bottom: 0.75rem;
    padding-left: 2px;
  }

  .host-label-icon { display: flex; color: var(--muted-foreground); }

  .host-iface-count {
    font-size: var(--text-xs);
    font-weight: 400;
    text-transform: none;
    letter-spacing: normal;
    opacity: 0.6;
  }

  .iface-card {
    padding: 1.25rem 1.5rem;
    border: 1px solid var(--border);
    margin-bottom: 0.75rem;
  }

  .iface-card.secondary { opacity: 0.65; }
  .iface-card.secondary:hover { opacity: 0.85; }

  .iface-header {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    margin-bottom: 0.85rem;
  }

  .iface-icon { display: flex; color: var(--muted-foreground); }
  .iface-icon.physical { color: var(--foreground); }

  .iface-name {
    font-size: var(--text-md);
    font-weight: 600;
    font-family: var(--font-mono);
  }

  .iface-badge {
    margin-left: auto;
    font-size: var(--text-xs);
    padding: 2px 8px;
    border-radius: 9999px;
    font-weight: 500;
  }

  .iface-badge.up {
    background: color-mix(in oklch, var(--ok) 12%, transparent);
    color: var(--ok);
    border: 1px solid color-mix(in oklch, var(--ok) 25%, transparent);
  }

  .iface-badge.down {
    background: var(--muted);
    color: var(--muted-foreground);
    border: 1px solid var(--border);
  }

  .iface-rates {
    display: flex;
    gap: 0.75rem;
  }

  .rate-box {
    flex: 1;
    display: flex;
    align-items: center;
    gap: 0.6rem;
    padding: 0.6rem 0.8rem;
    border-radius: calc(var(--radius) - 2px);
    border: 1px solid var(--border);
  }

  .rate-icon { display: flex; }
  .rate-icon.rx { color: var(--series-1); }
  .rate-icon.tx { color: var(--series-2); }
  .rate-info { display: flex; flex-direction: column; }

  .rate-label {
    font-size: var(--text-xs);
    color: var(--muted-foreground);

    font-weight: 500;
  }

  .rate-value {
    font-size: var(--text-md);
    font-weight: 700;
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
    color: var(--foreground);
  }

  .rate-total {
    margin-left: auto;
    font-size: var(--text-xs);
    font-family: var(--font-mono);
    color: var(--muted-foreground);
    opacity: 0.7;
  }

  .iface-chart {
    margin-top: 0.85rem;
    padding-top: 0.85rem;
    border-top: 1px solid var(--border);
  }

  .chart-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 0.5rem;
  }

  .chart-title {
    font-size: var(--text-xs);
    color: var(--muted-foreground);

    font-weight: 500;
  }

  .chart-legend {
    display: flex;
    gap: 0.75rem;
  }

  .legend-item {
    display: flex;
    align-items: center;
    gap: 0.3rem;
    font-size: var(--text-xs);
    color: var(--muted-foreground);
  }

  .legend-dot {
    width: 8px;
    height: 3px;
    border-radius: 2px;
    forced-color-adjust: none; /* keeps the key matching the canvas lines */
  }

  .legend-dot.rx { background: var(--series-1); }
  .legend-dot.tx { background: var(--series-2); }

  .empty-hint {
    font-size: var(--text-sm);
    color: var(--muted-foreground);
    padding: 1rem 0;
  }

  @media (max-width: 640px) {
    .iface-rates { flex-direction: column; }
    .iface-card { padding: 1rem; }
    .rate-total { display: none; }
  }
</style>
