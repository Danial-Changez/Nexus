<script lang="ts">
  import { fmtAgo } from '../utils/format.js'
  import { clock } from '../utils/clock.svelte.js'

  interface Props {
    name: string       // what stopped updating, for the screen-reader announcement
    updatedAt: number | null
    failing?: boolean
    interval: number   // poll interval in ms; data older than 3 intervals counts as stale
  }

  let { name, updatedAt, failing = false, interval }: Props = $props()

  let stale = $derived(!!updatedAt && (failing || clock.now - updatedAt > interval * 3))
</script>

{#if updatedAt}
  <span class="stale-note" class:warn={stale}>
    <span aria-live="polite">{#if stale}<span class="visually-hidden">{name}:</span> Not updating · {/if}</span>{stale ? 'last update' : 'Updated'} {fmtAgo(updatedAt, clock.now)}
  </span>
{/if}
