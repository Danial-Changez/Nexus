<script lang="ts">
  import type { Heartbeat, ServiceGroup, ServiceStatus } from '../lib/types.js'
  import { downFirst } from '../lib/utils/services.js'
  import { fmtAgo, fmtInterval } from '../lib/utils/format.js'
  import { clock } from '../lib/utils/clock.svelte.js'
  import ServiceRow from '../lib/components/ServiceRow.svelte'
  import StatusIcon from '../lib/components/StatusIcon.svelte'
  import PageHeader from '../lib/components/PageHeader.svelte'

  interface Props {
    services?: ServiceGroup[]
    serviceStatus?: Map<string, ServiceStatus>
    heartbeats?: Heartbeat[]
  }

  let { services = [], serviceStatus = new Map(), heartbeats = [] }: Props = $props()

  let totalServices = $derived(services.reduce((sum, g) => sum + g.items.length, 0))
  let down = $derived([...serviceStatus.values()].filter(s => s.status === 'down').length)
  let up = $derived([...serviceStatus.values()].filter(s => s.status === 'up').length)
  let late = $derived(heartbeats.filter(j => j.late).length)
  let onTime = $derived(heartbeats.filter(j => j.lastBeat && !j.late).length)
  let problems = $derived([down && `${down} down`, late && `${late} late`].filter(Boolean).join(', '))
  let scope = $derived(heartbeats.length
    ? `of ${totalServices} services and ${heartbeats.length} ${heartbeats.length === 1 ? 'job' : 'jobs'}`
    : `of ${totalServices} services`)
</script>

<PageHeader title="Services" subtitle="Checked every 30 seconds from the Nexus server">
  <div class="page-stat">
    {#if problems}
      <div class="page-stat-value down">{problems}</div>
    {:else}
      <div class="page-stat-value up">{up + onTime} up</div>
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

{#if heartbeats.length}
  <h2 class="section-title">Heartbeats</h2>
  <div class="list-surface">
    {#each heartbeats as job (job.job)}
      {@const last = job.lastBeat ? `last beat ${fmtAgo(job.lastBeat, clock.now)}` : 'no beat yet'}
      <div class="job-row" class:late={job.late}>
        <StatusIcon status={job.late ? 'down' : job.lastBeat ? 'up' : 'checking'} />
        <span class="job-info">
          <span class="job-name">{job.name}</span>
          <span class="job-desc">Expected every {fmtInterval(job.interval)}</span>
        </span>
        <span class="job-stat">{job.late ? `Late, ${last}` : last}</span>
      </div>
    {/each}
  </div>
{/if}

<style>
  .page-stat-value.up { color: var(--ok); }
  .page-stat-value.down { color: var(--crit); }

  .job-row {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    padding: 0.6rem 0.9rem;
    min-height: 44px;
  }

  .job-row + .job-row { border-top: 1px solid oklch(1 0 0 / 4%); }
  .job-row.late { background: color-mix(in oklch, var(--crit) 7%, transparent); }

  .job-info { flex: 1; min-width: 0; display: flex; flex-direction: column; }
  .job-name { font-size: var(--text-sm); font-weight: 600; }
  .job-desc { font-size: var(--text-xs); color: var(--muted-foreground); }

  .job-stat {
    flex-shrink: 0;
    font-size: var(--text-xs);
    font-variant-numeric: tabular-nums;
    color: var(--muted-foreground);
  }

  .late .job-stat { color: var(--crit); font-weight: 600; }
</style>
