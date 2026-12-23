<script lang="ts">
  import type { Host, HostData } from '../types.js'
  import Icon from './Icon.svelte'
  import MiniSpark from './MiniSpark.svelte'
  import { barClass, errorHint, fmt, fmtUptime } from '../utils/format.js'
  import { hostIcon, hostStatus, STATUS_LABEL } from '../utils/hosts.js'

  interface Props {
    hosts: Host[]
    hostData: Map<string, HostData>
  }

  let { hosts, hostData }: Props = $props()

  // shortcut: every guest nests under the first non-guest host, fine for one Proxmox node; send each guest's node
  // from the server when a second node joins
  let node = $derived(hosts.find(h => !h.guest))
  let others = $derived(hosts.filter(h => !h.guest && h !== node))
  let guests = $derived(hosts.filter(h => h.guest))
  let groups = $derived([
    { title: 'Virtual machines', items: guests.filter(h => h.guest!.startsWith('VM')) },
    { title: 'Containers', items: guests.filter(h => h.guest!.startsWith('CT')) },
  ].filter(g => g.items.length))

  const online = (list: Host[]) => list.filter(h => hostStatus(hostData.get(h.key)) === 'online').length
</script>

{#snippet meter(label: string, value: number | undefined, detail: string)}
  <div class="meter-cell">
    <span class="meter-label">{label}</span>
    {#if value == null}
      <span class="meter-value none">–</span>
    {:else}
      {@const cls = barClass(value)}
      <span class="meter-value" class:warn={cls === 'warn'} class:crit={cls === 'crit'}>{Math.round(value)}%</span>
      <div class="meter" role="meter" aria-label="{label} usage" aria-valuenow={Math.round(value)}
           aria-valuemin={0} aria-valuemax={100}>
        <div class="fill {cls}" style="transform:scaleX({Math.min(100, value) / 100})"></div>
      </div>
      <span class="meter-detail">{detail}</span>
    {/if}
  </div>
{/snippet}

{#snippet row(host: Host, depth: number)}
  {@const data = hostData.get(host.key)}
  {@const status = hostStatus(data)}
  {@const live = status === 'online' || status === 'stale'}
  {@const cpu = data?.history?.cpu.slice(-60) ?? []}
  <div class="row" class:nested={depth > 0} class:parent={depth === 0 && guests.length > 0 && host === node}>
    <div class="name-cell">
      <span class="host-icon"><Icon name={hostIcon(host.key)} size={depth ? '16px' : '18px'} /></span>
      <span class="name-text">
        <span class="host-name">{host.name}</span>
        <span class="host-sub">
          {#if host.guest}<span class="tag">{host.guest}</span>{:else if host === node}<span class="tag">Node</span>{/if}
          {#if live && data?.uptime != null}Up {fmtUptime(data.uptime)}{/if}
        </span>
      </span>
    </div>
    <div class="status-cell">
      <span class="badge {status === 'online' ? 'ok' : status === 'loading' ? 'idle' : 'bad'}">
        <span class="visually-hidden">{host.name}:</span>{STATUS_LABEL[status]}
      </span>
    </div>
    {#if status === 'offline'}
      <p class="error-cell">{errorHint('Proxmox', data?.error)}</p>
    {:else}
      {@render meter('CPU', live ? data?.cpu?.total : undefined, `${data?.cpu?.cpucore ?? '–'} cores`)}
      {@render meter('Memory', live ? data?.mem?.percent : undefined,
                     `${fmt(data?.mem?.used ?? 0)} of ${fmt(data?.mem?.total ?? 0)}`)}
      {@render meter('Disk', live ? data?.fs?.percent : undefined,
                     data?.fs ? `${fmt(data.fs.used)} of ${fmt(data.fs.size)}` : '')}
    {/if}
    <div class="trend-cell">
      {#if cpu.length > 1}
        <MiniSpark points={cpu} max={Math.max(20, ...cpu)} label="{host.name} CPU trend" />
      {/if}
    </div>
  </div>
{/snippet}

{#snippet head()}
  <div class="row head" aria-hidden="true">
    <span>Host</span><span>Status</span><span>CPU</span><span>Memory</span><span>Disk</span><span>CPU trend</span>
  </div>
{/snippet}

<div class="hosts groups">
  <div class="list-surface">{@render head()}{#if node}{@render row(node, 0)}{/if}</div>
  <div class="group-stack">
    {#each groups as g (g.title)}
      <details class="list-surface group" open>
        <summary>
          <Icon name="arrowDown" size="13px" />
          <span class="group-title">{g.title}</span>
          <span class="group-count">{online(g.items)} of {g.items.length} online</span>
        </summary>
        {#each g.items as h (h.key)}{@render row(h, 1)}{/each}
      </details>
    {/each}
  </div>
  {#each others as h (h.key)}<div class="list-surface">{@render row(h, 0)}</div>{/each}
</div>

<style>
  .hosts {
    --cols: minmax(190px, 1.5fr) 120px repeat(3, minmax(96px, 1fr)) 120px;
    --indent: 2.25rem;
    margin-bottom: 1rem;
  }

  .row {
    display: grid;
    grid-template-columns: var(--cols);
    align-items: center;
    gap: 1rem;
    padding: 0.7rem 1.25rem;
    position: relative;
  }

  .row + .row { border-top: 1px solid var(--border); }

  .row.head {
    background: var(--table-head);
    padding-block: 0.5rem;
    font-size: var(--text-xs);
    font-weight: 600;
    color: var(--muted-foreground);
  }

  .row.parent { padding-block: 0.95rem; }
  .row.parent .host-name { font-size: var(--text-md); }

  .name-cell { display: flex; align-items: center; gap: 0.7rem; min-width: 0; }

  .host-icon {
    width: 32px;
    height: 32px;
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    border-radius: calc(var(--radius) * 0.7);
    background: var(--accent);
    color: var(--foreground);
  }

  .nested .host-icon { width: 26px; height: 26px; background: transparent; box-shadow: inset 0 0 0 1px var(--border); }

  .name-text { display: flex; flex-direction: column; min-width: 0; }
  .host-name { font-size: var(--text-sm); font-weight: 600; color: var(--foreground); }

  .host-sub {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    font-size: var(--text-xs);
    color: var(--muted-foreground);
    font-variant-numeric: tabular-nums;
  }

  .tag {
    font-family: var(--font-mono);
    font-size: 0.6875rem;
    padding: 0 5px;
    border-radius: 4px;
    background: var(--accent);
    color: var(--foreground);
  }

  .badge {
    font-size: var(--text-xs);
    padding: 2px 10px;
    border-radius: 9999px;
    border: 1px solid color-mix(in oklch, currentColor 25%, transparent);
    background: color-mix(in oklch, currentColor 10%, transparent);
    font-weight: 500;
    white-space: nowrap;
  }

  .badge.ok { color: var(--ok); }
  .badge.bad { color: var(--crit); }
  .badge.idle { color: var(--muted-foreground); }

  .meter-cell {
    display: grid;
    grid-template-columns: auto 1fr;
    align-items: baseline;
    column-gap: 0.5rem;
    min-width: 0;
  }

  .meter-label { display: none; font-size: var(--text-xs); color: var(--muted-foreground); }

  .meter-value { font-size: var(--text-sm); font-weight: 650; font-variant-numeric: tabular-nums; }
  .meter-value.warn { color: var(--warn); }
  .meter-value.crit { color: var(--crit); }
  .meter-value.none { color: var(--muted-foreground); font-weight: 400; }

  .meter {
    align-self: center;
    height: 6px;
    border-radius: 3px;
    background: oklch(1 0 0 / 7%);
    overflow: hidden;
  }

  .fill { height: 100%; transform-origin: left; transition: transform 200ms ease; }
  .fill.ok { background: oklch(0.985 0 0 / 0.75); }
  .fill.warn { background: var(--warn); }
  .fill.crit { background: var(--crit); }

  .meter-detail {
    grid-column: 1 / -1;
    font-size: var(--text-xs);
    color: var(--muted-foreground);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .trend-cell :global(.mini-spark) { width: 100%; }

  .error-cell { grid-column: 3 / 6; font-size: var(--text-xs); color: var(--muted-foreground); }

  .groups { display: flex; flex-direction: column; gap: 0.6rem; }

  .group-stack {
    display: flex;
    flex-direction: column;
    gap: 0.6rem;
    margin-left: var(--indent);
    padding-left: 0.9rem;
    border-left: 1px solid var(--field-edge);
  }

  .group summary {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.6rem 1.25rem;
    cursor: pointer;
    list-style: none;
    background: var(--table-head);
    font-size: var(--text-sm);
  }

  .group summary::-webkit-details-marker { display: none; }
  .group summary :global(svg) { transition: transform 150ms ease; color: var(--muted-foreground); }
  .group:not([open]) summary :global(svg) { transform: rotate(-90deg); }
  .group summary:focus-visible { outline: 2px solid var(--ring); outline-offset: -2px; }
  .group-title { font-weight: 600; }
  .group-count { margin-left: auto; font-size: var(--text-xs); color: var(--muted-foreground); }
  .group .row { --cols: minmax(155px, 1.5fr) 120px repeat(3, minmax(96px, 1fr)) 120px; }
  .group[open] summary { border-bottom: 1px solid var(--border); }

  @media (max-width: 760px) {
    .row, .group .row {
      grid-template-columns: repeat(3, minmax(0, 1fr));
      row-gap: 0.6rem;
      padding: 0.75rem 1rem;
    }

    .row.head, .trend-cell { display: none; }
    .name-cell { grid-column: 1 / 3; grid-row: 1; }
    .status-cell { grid-column: 3; grid-row: 1; justify-self: end; }
    .row > .meter-cell { grid-row: 2; }
    .error-cell { grid-column: 1 / -1; grid-row: 2; }

    .meter-label { display: inline; }
    .meter-cell { grid-template-columns: auto auto; justify-content: start; }
    .meter { grid-column: 1 / -1; }
    .meter-detail { display: none; }

    .hosts { --indent: 1.25rem; }
    .group-stack { margin-left: 0.6rem; padding-left: 0.6rem; }
    .group summary { padding-inline: 1rem; }
  }
</style>
