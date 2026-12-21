<script lang="ts">
  import { getParam, setParam } from '../lib/utils/hash.js'
  import type { Host, HostData, NetData } from '../lib/types.js'
  import { errorHint, fmtRate, fmt } from '../lib/utils/format.js'
  import { cutoffIndex } from '../lib/utils/chart.js'
  import Sparkline from '../lib/components/Sparkline.svelte'
  import Selector from '../lib/components/Selector.svelte'
  import PiholeStats from '../lib/components/PiholeStats.svelte'
  import PageHeader from '../lib/components/PageHeader.svelte'
  import Icon from '../lib/components/Icon.svelte'
  import { hostIcon } from '../lib/utils/hosts.js'

  interface Props {
    hosts?: Host[]
    hostData?: Map<string, HostData>
  }

  let { hosts = [], hostData = new Map() }: Props = $props()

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

  const latest = (d?: HostData) =>
    !d?.stale && !d?.error && d?.history?.rx.length ? { rx: d.history.rx.at(-1)!, tx: d.history.tx.at(-1)! } : null

  // Total bandwidth: exclude the Networking VM, whose traffic the Proxmox host already carries
  let totals = $derived(
    hosts
      .filter(h => h.key !== 'networking')
      .map(h => latest(hostData.get(h.key)))
      .reduce<NetData>((t, n) => ({ rx: t.rx + (n?.rx ?? 0), tx: t.tx + (n?.tx ?? 0) }), { rx: 0, tx: 0 })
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
  <Selector options={RANGES} value={activeLabel} onselect={k => activeLabel = k} />
</div>

<PiholeStats />

{#each hosts as host (host.key)}
  {@const data = hostData.get(host.key)}
  {@const now = latest(data)}
  <div class="host-section">
    <div class="host-label">
      <span class="host-label-icon"><Icon name={hostIcon(host.key)} size="16px" /></span>
      {host.name}
    </div>

    {#if data?.error || data?.stale}
      <div class="iface-card card failed">
        <p class="empty-hint">
          {data.error ? errorHint('Proxmox', data.error) : 'Proxmox stopped reporting this host.'}
        </p>
        <span class="status-badge">{data.error ? 'Unreachable' : 'Not responding'}</span>
      </div>
    {:else if !data?.history || !now}
      <div class="empty-hint loading-pulse">Waiting for traffic history from Proxmox…</div>
    {:else}
      {@const start = cutoffIndex(data.history.ts, activeRange.seconds)}
      {@const rx = data.history.rx.slice(start)}
      {@const tx = data.history.tx.slice(start)}
      {@const peaks = `Peak download ${fmtRate(Math.max(0, ...rx))}, peak upload ${fmtRate(Math.max(0, ...tx))}`}
      <div class="iface-card card">
        <div class="iface-rates">
          <div class="rate-box rx">
            <span class="rate-icon rx"><Icon name="arrowDown" size="16px" /></span>
            <div class="rate-info">
              <span class="rate-label">Download</span>
              <span class="rate-value">{fmtRate(now.rx)}</span>
            </div>
            {#if data.netTotal}<span class="rate-total">{fmt(data.netTotal.rx)} total</span>{/if}
          </div>
          <div class="rate-box tx">
            <span class="rate-icon tx"><Icon name="arrowUp" size="16px" /></span>
            <div class="rate-info">
              <span class="rate-label">Upload</span>
              <span class="rate-value">{fmtRate(now.tx)}</span>
            </div>
            {#if data.netTotal}<span class="rate-total">{fmt(data.netTotal.tx)} total</span>{/if}
          </div>
        </div>

        {#if rx.length > 0}
          <div class="iface-chart">
            <div class="chart-header">
              <h3 class="chart-title">Traffic history</h3>
              <div class="chart-legend">
                <span class="legend-item"><span class="legend-dot rx"></span>Download</span>
                <span class="legend-item"><span class="legend-dot tx"></span>Upload</span>
              </div>
            </div>
            <Sparkline
              series={[{ points: tx, color: 'series2' }, { points: rx, color: 'series1' }]}
              label="{host.name} traffic. {peaks}"
              timestamps={data.history.ts.slice(start)}
              fmtAxis={fmtRate}
              height="250px"
              rows={i => [
                { dot: 'series1', label: 'Download', value: fmtRate(rx[i] ?? 0) },
                { dot: 'series2', label: 'Upload', value: fmtRate(tx[i] ?? 0) },
              ]}
            />
          </div>
        {/if}
      </div>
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

  .iface-card {
    padding: 1.25rem 1.5rem;
    border: 1px solid var(--border);
    margin-bottom: 0.75rem;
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

  .failed {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
  }

  .failed .empty-hint { padding: 0; }

  .status-badge {
    flex-shrink: 0;
    font-size: var(--text-xs);
    padding: 2px 10px;
    border-radius: 9999px;
    border: 1px solid color-mix(in oklch, currentColor 25%, transparent);
    font-weight: 500;
    white-space: nowrap;
    background: color-mix(in oklch, var(--crit) 10%, transparent);
    color: var(--crit);
  }

  @media (max-width: 640px) {
    .iface-rates { flex-direction: column; }
    .iface-card { padding: 1rem; }
    .rate-box { flex-wrap: wrap; row-gap: 2px; }
    .rate-total { flex-basis: 100%; margin-left: calc(16px + 0.6rem); }
  }
</style>
