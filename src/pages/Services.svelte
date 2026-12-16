<script lang="ts">
  import type { ServiceGroup, ServiceStatus, Sync } from '../lib/types.js'
  import { downFirst } from '../lib/utils/services.js'
  import { fmtAgo } from '../lib/utils/format.js'
  import { clock } from '../lib/utils/clock.svelte.js'
  import StatusIcon from '../lib/components/StatusIcon.svelte'
  import ServiceRow from '../lib/components/ServiceRow.svelte'
  import PageHeader from '../lib/components/PageHeader.svelte'

  interface Props {
    services?: ServiceGroup[]
    serviceStatus?: Map<string, ServiceStatus>
    syncs?: Sync[]
  }

  let { services = [], serviceStatus = new Map(), syncs = [] }: Props = $props()

  let totalServices = $derived(services.reduce((sum, g) => sum + g.items.length, 0))
  let down = $derived([...serviceStatus.values()].filter(s => s.status === 'down').length)
  let up = $derived([...serviceStatus.values()].filter(s => s.status === 'up').length)
  let failed = $derived(syncs.filter(s => !s.ok).length)
  let problems = $derived([down && `${down} down`, failed && `${failed} failed`].filter(Boolean).join(', '))
  let scope = $derived(syncs.length
    ? `of ${totalServices} services and ${syncs.length} Git ${syncs.length === 1 ? 'Sync' : 'Syncs'}`
    : `of ${totalServices} services`)
</script>

<PageHeader title="Services" subtitle="Checked every 30 seconds from the Nexus server">
  <div class="page-stat">
    {#if problems}
      <div class="page-stat-value down">{problems}</div>
    {:else}
      <div class="page-stat-value up">{up + syncs.length - failed} up</div>
    {/if}
    <div class="page-stat-label">{scope}</div>
  </div>
</PageHeader>

{#each services as group (group.section)}
  <h2 class="section-title">{group.section}</h2>
  <div class="list-surface">
    {#each downFirst(group.items, serviceStatus) as svc (svc.href)}
      <ServiceRow service={svc} status={serviceStatus.get(svc.href)} />
    {/each}
  </div>
{/each}

{#if syncs.length}
  <h2 class="section-title">Git Syncs</h2>
  <div class="list-surface">
    {#each syncs as sync (`${sync.host}/${sync.name}`)}
      {@const last = sync.at ? `${sync.status} ${fmtAgo(Date.parse(sync.at), clock.now)}` : sync.status}
      <div class="sync-row" class:failed={!sync.ok}>
        <StatusIcon status={sync.ok ? 'up' : 'down'} />
        <span class="sync-info">
          <span class="sync-name">{sync.name}</span>
          <span class="sync-desc">{sync.error ?? sync.host}</span>
        </span>
        <span class="sync-stat">{last}</span>
      </div>
    {/each}
  </div>
{/if}

<style>
  .page-stat-value.up { color: var(--ok); }
  .page-stat-value.down { color: var(--crit); }

  .sync-row {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    padding: 0.6rem 0.9rem;
    min-height: 44px;
  }

  .sync-row + .sync-row { border-top: 1px solid oklch(1 0 0 / 4%); }
  .sync-row.failed { background: color-mix(in oklch, var(--crit) 7%, transparent); }

  .sync-info { flex: 1; min-width: 0; display: flex; flex-direction: column; }
  .sync-name { font-size: var(--text-sm); font-weight: 600; }
  .sync-desc { font-size: var(--text-xs); color: var(--muted-foreground); overflow-wrap: anywhere; }

  .sync-stat {
    flex-shrink: 0;
    font-size: var(--text-xs);
    font-variant-numeric: tabular-nums;
    color: var(--muted-foreground);
  }

  .failed .sync-stat { color: var(--crit); font-weight: 600; }
</style>
