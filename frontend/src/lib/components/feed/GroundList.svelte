<script lang="ts" module>
  export interface GroundListItem {
    id: string;
    label: string;
    hint?: string;
    checked: boolean;
    /** Set where rows can be pinned; pinned ones come first. */
    pinned?: boolean;
  }
</script>

<script lang="ts">
  // The ground's long lists, collections and tags: one field finds and creates,
  // and each row puts the piece in or takes it out at once.
  import Icon from '$lib/components/Icon.svelte';

  let {
    items,
    noun,
    ontoggle,
    onpin,
    oncreate,
    onescape,
    disabled = false,
    note,
  }: {
    items: GroundListItem[];
    /** One of these, in lower case: "collection", "tag". */
    noun: string;
    ontoggle: (id: string) => void;
    onpin?: (id: string, pinned: boolean) => void;
    /** Makes one and puts the piece in it; false when it couldn't. */
    oncreate: (name: string) => Promise<boolean>;
    onescape: () => void;
    disabled?: boolean;
    /** Said in place of the list's own empty line (offline, say). */
    note?: string;
  } = $props();

  let query = $state('');
  let creating = $state(false);

  let q = $derived(query.trim());
  let found = $derived(
    q ? items.filter((i) => i.label.toLowerCase().includes(q.toLowerCase())) : items
  );
  let pinned = $derived(found.filter((i) => i.pinned));
  let others = $derived(found.filter((i) => !i.pinned));
  let exact = $derived(items.some((i) => i.label.toLowerCase() === q.toLowerCase()));

  async function create() {
    if (!q || exact || creating || disabled) return;
    creating = true;
    try {
      if (await oncreate(q)) query = '';
    } finally {
      creating = false;
    }
  }

  function submit(e: SubmitEvent) {
    e.preventDefault();
    if (disabled) return;
    const match = items.find((i) => i.label.toLowerCase() === q.toLowerCase());
    if (match) {
      if (!match.checked) ontoggle(match.id);
      query = '';
    } else void create();
  }
</script>

{#snippet row(item: GroundListItem)}
  <li>
    <button
      type="button"
      class="pick"
      role="checkbox"
      aria-checked={item.checked}
      {disabled}
      onclick={() => ontoggle(item.id)}
    >
      <span class="check" aria-hidden="true">
        {#if item.checked}<Icon name="check" size={16} />{/if}
      </span>
      <span class="name">{item.label}</span>
      {#if item.hint}<span class="hint">{item.hint}</span>{/if}
    </button>
    {#if onpin}
      <button
        type="button"
        class="pin"
        class:on={item.pinned}
        aria-pressed={Boolean(item.pinned)}
        aria-label={`Pin ${item.label}`}
        {disabled}
        onclick={() => onpin(item.id, !item.pinned)}
      >
        <Icon name="pin" size={18} />
      </button>
    {/if}
  </li>
{/snippet}

<form class="find" onsubmit={submit}>
  <Icon name="search" size={18} />
  <input
    type="text"
    bind:value={query}
    placeholder={`Find or create a ${noun}`}
    aria-label={`Find or create a ${noun}`}
    maxlength={64}
    autocomplete="off"
    autocapitalize="off"
    enterkeyhint="done"
    onkeydown={(e) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      if (query) query = '';
      else onescape();
    }}
  />
</form>

{#if note}<p class="empty">{note}</p>{/if}

{#if q && !exact}
  <button type="button" class="create" disabled={creating || disabled} onclick={create}>
    <Icon name="plus" size={18} />
    <span>Create “{q}”</span>
  </button>
{/if}

{#if pinned.length > 0}
  <h3>Pinned</h3>
  <ul>
    {#each pinned as item (item.id)}{@render row(item)}{/each}
  </ul>
  {#if others.length > 0}<h3>All</h3>{/if}
{/if}
{#if others.length > 0}
  <ul>
    {#each others as item (item.id)}{@render row(item)}{/each}
  </ul>
{:else if !q && items.length === 0 && !note}
  <p class="empty">No {noun}s yet. Type a name to make one.</p>
{/if}

<style>
  button {
    border: 0;
    background: none;
    color: inherit;
    font: inherit;
    cursor: pointer;
  }

  button:disabled {
    opacity: 0.5;
    cursor: default;
  }

  button:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 2px;
  }

  .find {
    display: flex;
    align-items: center;
    gap: 10px;
    height: 44px;
    margin: 4px 0 10px;
    padding: 0 14px;
    border-radius: 22px;
    background: var(--ground-card);
    color: var(--ground-dim);
  }

  .find:focus-within {
    box-shadow: 0 0 0 2px var(--color-primary);
  }

  .find input {
    flex: 1;
    min-width: 0;
    border: 0;
    outline: 0;
    background: none;
    color: var(--color-text);
    /* Under 16px, iOS zooms the page when the field takes focus. */
    font: inherit;
    font-size: 16px;
  }

  .find input::placeholder {
    color: var(--ground-dim);
    opacity: 1;
  }

  h3 {
    margin: 0;
    padding: 14px 0 6px;
    color: var(--ground-dim);
    font-size: var(--text-sm);
    font-weight: var(--weight-semibold);
  }

  ul {
    margin: 0;
    padding: 0;
    list-style: none;
  }

  li {
    display: flex;
    align-items: center;
    border-top: 1px solid var(--ground-rule);
  }

  .pick,
  .create {
    display: flex;
    flex: 1;
    align-items: center;
    gap: 14px;
    min-width: 0;
    min-height: 50px;
    padding: 6px 0;
    text-align: left;
  }

  .create {
    width: 100%;
    color: var(--color-primary);
    font-weight: var(--weight-semibold);
  }

  .name {
    flex: 1;
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .hint {
    color: var(--ground-dim);
    font-variant-numeric: tabular-nums;
  }

  .check {
    display: grid;
    flex: none;
    place-items: center;
    width: 24px;
    height: 24px;
    border: 2px solid var(--ground-dim);
    border-radius: 12px;
  }

  [aria-checked='true'] > .check {
    border-color: var(--color-primary);
    background: var(--color-primary);
    color: var(--ground-on-primary);
  }

  .pin {
    display: grid;
    flex: none;
    place-items: center;
    width: 44px;
    height: 44px;
    margin-right: -10px;
    color: var(--ground-dim);
  }

  .pin.on {
    color: var(--color-primary);
  }

  .pin.on :global(svg) {
    fill: currentColor;
  }

  .empty {
    margin: 0;
    padding: 10px 0;
    color: var(--ground-dim);
  }
</style>
