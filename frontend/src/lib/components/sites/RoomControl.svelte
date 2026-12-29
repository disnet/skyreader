<script lang="ts">
  // How much of the page a site gets (utils/sites.ts).
  import { ROOM_NAMES, type Room } from '$lib/utils/sites';

  interface Props {
    room: Room;
    /** The site's name, for a screen reader. */
    site: string;
    onchange: (room: Room) => void;
  }

  let { room, site, onchange }: Props = $props();
</script>

<div class="room" role="group" aria-label="How much of {site} to show">
  {#each ROOM_NAMES as name, value (value)}
    <button
      type="button"
      class:active={room === value}
      aria-pressed={room === value}
      onclick={() => {
        if (room !== value) onchange(value as Room);
      }}>{name}</button
    >
  {/each}
</div>

<style>
  .room {
    display: inline-flex;
    flex-shrink: 0;
    padding: 2px;
    border-radius: 8px;
    background: var(--color-bg-secondary);
  }

  button {
    flex: 1;
    padding: 0.25rem 0.625rem;
    border: none;
    border-radius: 6px;
    background: none;
    color: var(--color-text-secondary);
    font-size: var(--text-sm);
    line-height: var(--leading-normal);
    white-space: nowrap;
    cursor: pointer;
  }

  button:hover {
    color: var(--color-text);
  }

  button.active {
    background: var(--color-bg);
    color: var(--color-text);
    font-weight: var(--weight-medium);
  }

  @media (--shell-mobile) {
    button {
      min-height: 36px;
      padding-inline: 0.5rem;
    }
  }
</style>
