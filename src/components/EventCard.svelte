<script lang="ts">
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

<article class="event {preset}" class:past class:off>
  {#if preset !== 'small'}
  <div class="kind">
    Event
    {#if status}<span class="badge" class:warn={off}>{status}</span>{/if}
    {#if rsvp}<span class="rsvp {rsvp}">{RSVP_LABEL[rsvp]}</span>{/if}
  </div>
  {/if}
  <div class="top">
    {#if tile}
      <div class="tile" aria-hidden="true"><span class="month">{tile.month}</span><span class="day">{tile.day}</span></div>
    {/if}
    <div class="head">
      <strong class="title">{event.name}</strong>
      <div class="when">{when}</div>
      {#if where && preset !== 'small'}<div class="where">{where}</div>{/if}
    </div>
  </div>
  {#if preset === 'large' && event.description}
    <div class="desc" data-scrollable onpointerdown={(e) => e.stopPropagation()} role="document">{event.description}</div>
  {/if}
  {#if preset === 'large' && event.links.length}
    <div class="links">
      {#each event.links.slice(0, 3) as l, i (i)}
        <a href={l.uri} target="_blank" rel="noreferrer" onpointerdown={(e) => e.stopPropagation()}>{l.name || l.uri.replace(/^https?:\/\/(www\.)?/, '')}</a>
      {/each}
    </div>
  {/if}
</article>

<style>
  .event {
    padding: 10px 12px;
    display: flex;
    flex-direction: column;
    height: 100%;
    box-sizing: border-box;
  }
  .kind {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--muted);
    margin-bottom: 6px;
  }
  .badge,
  .rsvp {
    text-transform: none;
    letter-spacing: 0;
    font-size: 11px;
    font-weight: 600;
    padding: 1px 6px;
    border-radius: 999px;
    background: var(--hover);
    color: var(--ink-soft);
  }
  .badge.warn {
    background: #fde8e6;
    color: var(--danger);
  }
  .rsvp {
    margin-left: auto;
  }
  .rsvp.going {
    background: var(--accent-soft);
    color: var(--accent-ink);
  }
  .rsvp.interested {
    background: #fff4cc;
    color: #7a5a00;
  }
  .event.small {
    justify-content: center;
    padding: 8px 12px;
  }
  .top {
    display: flex;
    gap: 10px;
    align-items: flex-start;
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
  .head {
    min-width: 0;
  }
  .title {
    display: block;
    font-size: 14px;
    line-height: 1.3;
  }
  .off .title {
    text-decoration: line-through;
    text-decoration-color: var(--muted);
  }
  .when,
  .where {
    font-size: 12px;
    color: var(--ink-soft);
    margin-top: 2px;
  }
  .where {
    color: var(--muted);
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
    margin-top: 8px;
    font-size: 13px;
    line-height: 1.4;
    color: var(--ink-soft);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    cursor: auto;
    user-select: text;
    touch-action: pan-y;
  }
  .links {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 10px;
    margin-top: 6px;
    font-size: 12px;
  }
  .links a {
    color: var(--accent);
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
