<script lang="ts">
  import KindTag from './KindTag.svelte';
  import { ensureLoaded, library } from '../lib/library.svelte';
  import { dateTile, eventWhen, eventWhere, isPast, RSVP_LABEL, STATUS_LABEL, type EventSummary } from '../lib/sources/events';

  import type { CardPreset } from '../lib/canvas/model';

  let { event, preset = 'large' }: { event: EventSummary; preset?: CardPreset } = $props();

  // Your RSVP comes from the library, so load it once a card needs it.
  $effect(() => ensureLoaded('events'));

  const rsvp = $derived(library.events.find((e) => e.uri === event.uri)?.rsvp);
  const tile = $derived(dateTile(event.startsAt));
  const when = $derived(eventWhen(event));
  const where = $derived(eventWhere(event));
  const past = $derived(isPast(event));
  // Scheduled is the default; only call out the others.
  const status = $derived(event.status && event.status !== 'scheduled' ? STATUS_LABEL[event.status] : null);
  const off = $derived(event.status === 'cancelled' || event.status === 'postponed');
</script>

<article class="c-card event {preset}" class:past class:off>
  {#if preset !== 'small'}
    <KindTag kind="event">
      Event{#if status}{' · '}<span class="status" class:warn={off}>{status}</span>{/if}
      {#snippet end()}{#if rsvp}<span class="rsvp {rsvp}">{RSVP_LABEL[rsvp]}</span>{/if}{/snippet}
    </KindTag>
  {/if}
  <div class="c-row">
    {#if tile}
      <div class="tile" aria-hidden="true"><span class="month">{tile.month}</span><span class="day">{tile.day}</span></div>
    {/if}
    <div class="c-main">
      <strong class="c-title">{event.name}</strong>
      <div class="c-meta">{when}</div>
      {#if where && preset !== 'small'}<div class="c-meta">{where}</div>{/if}
    </div>
  </div>
  {#if preset === 'large' && event.description}
    <div class="c-text desc" data-scrollable onpointerdown={(e) => e.stopPropagation()} role="document">{event.description}</div>
  {/if}
  {#if preset === 'large' && event.links.length}
    <div class="c-actions">
      {#each event.links.slice(0, 3) as l, i (i)}
        <a class="c-action link" href={l.uri} target="_blank" rel="noreferrer" onpointerdown={(e) => e.stopPropagation()}>{l.name || l.uri.replace(/^https?:\/\/(www\.)?/, '')}</a>
      {/each}
    </div>
  {/if}
</article>

<style>
  .status.warn {
    color: var(--danger);
  }
  .rsvp {
    flex: none;
    text-transform: none;
    letter-spacing: 0;
    font-size: 11px;
    font-weight: 600;
    padding: 0 6px;
    border-radius: 999px;
    background: var(--hover);
    color: var(--ink-soft);
  }
  .rsvp.going {
    background: var(--accent-soft);
    color: var(--accent-ink);
  }
  .rsvp.interested {
    background: #fff4cc;
    color: #7a5a00;
  }
  .event {
    display: flex;
    flex-direction: column;
  }
  .event.small {
    justify-content: center;
    padding: 8px 12px;
  }
  .tile {
    flex: none;
    width: 44px;
    border-radius: 8px;
    overflow: hidden;
    border: 1px solid var(--line);
    text-align: center;
    background: var(--paper);
  }
  .month {
    display: block;
    font-size: 10px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    padding: 2px 0;
    background: #e5484d;
    color: white;
  }
  .day {
    display: block;
    font-size: 19px;
    font-weight: 600;
    line-height: 1.5;
  }
  .off .c-title {
    text-decoration: line-through;
    text-decoration-color: var(--muted);
  }
  .past .tile {
    opacity: 0.55;
  }
  .past .month {
    background: var(--muted);
  }
  .desc {
    flex: 1;
    min-height: 0;
    overflow: auto;
    cursor: auto;
    user-select: text;
    touch-action: pan-y;
  }
  .link {
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
