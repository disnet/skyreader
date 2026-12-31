<script lang="ts">
  // The faces of people shown reading, overlapping. Their names are beside them, or
  // in the list they open, so to a screen reader they're decoration.
  import type { BlueskyProfile } from '$lib/types';
  import { nameOf } from '$lib/utils/sharedCollection';

  interface Props {
    people: Pick<BlueskyProfile, 'did' | 'handle' | 'displayName' | 'avatar'>[];
    max?: number;
    size?: string;
  }

  let { people, max = 3, size = '1.25rem' }: Props = $props();
</script>

<span class="faces" style:--face={size} aria-hidden="true">
  {#each people.slice(0, max) as person (person.did)}
    <span class="face" title={nameOf(person)}>
      {(nameOf(person) ?? '?').slice(0, 1).toUpperCase()}
      {#if person.avatar}
        <img src={person.avatar} alt="" loading="lazy" onerror={(e) => e.currentTarget.remove()} />
      {/if}
    </span>
  {/each}
</span>

<style>
  .faces {
    display: inline-flex;
    flex: none;
  }

  .face {
    position: relative;
    display: grid;
    place-items: center;
    box-sizing: border-box;
    width: var(--face);
    height: var(--face);
    overflow: hidden;
    border: 1.5px solid var(--faces-on, var(--color-bg));
    border-radius: 50%;
    background: var(--color-bg-secondary);
    color: var(--color-text-secondary);
    font-size: calc(var(--face) * 0.45);
    font-weight: var(--weight-semibold);
  }

  .face + .face {
    margin-left: calc(var(--face) * -0.3);
  }

  img {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
</style>
