<script lang="ts">
  /**
   * Who a shared canvas is shared with. Whoever shared it adds and removes
   * members by handle; everyone sees the members and can copy the link, which
   * opens the canvas for a member (and for nobody else).
   */
  import Icon from './Icon.svelte';
  import { auth } from '../lib/atproto/auth.svelte';
  import { profileOf, resolveHandle, searchActors, type Profile } from '../lib/atproto/identity';
  import { board, pollShared } from '../lib/canvas/store.svelte';
  import { sharedAuthority } from '../lib/canvas/storage';
  import { addMembers, listMembers, removeMembers } from '../lib/canvas/shared';
  import { sharedLink } from '../lib/canvas/join';
  import { SPACE_RECORD_REF } from '../lib/canvas/model';
  import { parseSpaceRecordUri } from '../lib/atproto/uri';

  const me = $derived(auth.current.status === 'signedIn' ? auth.current : null);
  const rkey = $derived(board.rkey);
  const authority = $derived(rkey ? sharedAuthority.get(rkey) : undefined);
  const owner = $derived(!!me && authority === me.did);
  /** Your cards here that point into your private spaces: other members see only a placeholder for them. */
  const privateCards = $derived(
    me && board.canvas ? board.canvas.nodes.filter((n) => n.content.$type === SPACE_RECORD_REF && parseSpaceRecordUri(n.content.uri)?.authority === me.did).length : 0,
  );

  let members = $state<Profile[] | null>(null);
  let ownerProfile = $state<Profile | null>(null);
  let error = $state<string | null>(null);
  let busy = $state(false);
  let handle = $state('');
  let copied = $state(false);
  /** Handle suggestions for what's typed; `active` is the one Enter picks. */
  let suggestions = $state<Profile[]>([]);
  let active = $state(-1);
  let suggestTimer: ReturnType<typeof setTimeout> | undefined;
  let suggestAbort: AbortController | undefined;

  function suggest() {
    clearTimeout(suggestTimer);
    suggestAbort?.abort();
    active = -1;
    const q = handle.trim();
    if (!q) {
      suggestions = [];
      return;
    }
    suggestTimer = setTimeout(async () => {
      const ctl = (suggestAbort = new AbortController());
      const found = await searchActors(q, 6, ctl.signal);
      if (ctl.signal.aborted) return;
      const taken = new Set([authority, ...(members ?? []).map((m) => m.did)]);
      suggestions = found.filter((p) => !taken.has(p.did));
      active = -1;
    }, 150);
  }

  function closeSuggestions() {
    clearTimeout(suggestTimer);
    suggestAbort?.abort();
    suggestions = [];
    active = -1;
  }

  function onKey(e: KeyboardEvent) {
    if (!suggestions.length) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const n = suggestions.length;
      active = e.key === 'ArrowDown' ? (active + 1) % n : (active - 1 + n) % n;
    }
  }

  // TopBar catches Esc for the whole menu, and hands it here while the list is open.
  let inputEl = $state<HTMLInputElement>();
  $effect(() => {
    const el = inputEl;
    el?.addEventListener('dismiss', closeSuggestions);
    return () => el?.removeEventListener('dismiss', closeSuggestions);
  });

  $effect(() => {
    const r = rkey;
    const a = authority;
    if (!r || !a) return;
    members = null;
    ownerProfile = null;
    error = null;
    void profileOf(a).then((p) => {
      if (board.rkey === r) ownerProfile = p;
    });
    if (!owner || !me) return;
    // Only the owner can read the member list.
    listMembers(me, r)
      .then((list) => Promise.all(list.filter((m) => m.did !== a).map((m) => profileOf(m.did))))
      .then((list) => {
        if (board.rkey === r) members = list;
      })
      .catch((err) => (error = `Couldn’t read the members: ${err instanceof Error ? err.message : err}`));
  });

  function add(e: SubmitEvent) {
    e.preventDefault();
    const picked = suggestions[active];
    if (picked) return addMember(picked.did);
    const h = handle.trim().replace(/^@/, '');
    if (h) void addMember(h);
  }

  /** Add someone by DID or handle. */
  async function addMember(who: string) {
    if (!me || !rkey) return;
    closeSuggestions();
    busy = true;
    error = null;
    try {
      const did = await resolveHandle(who);
      if (did === me.did) throw new Error('That’s you.');
      await addMembers(me, rkey, [did]);
      void pollShared(); // publishes the new member list to the others
      const p = await profileOf(did);
      members = [...(members ?? []).filter((m) => m.did !== did), p];
      handle = '';
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    } finally {
      busy = false;
    }
  }

  async function remove(did: string) {
    if (!me || !rkey) return;
    busy = true;
    error = null;
    try {
      await removeMembers(me, rkey, [did]);
      void pollShared();
      members = (members ?? []).filter((m) => m.did !== did);
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    } finally {
      busy = false;
    }
  }

  async function copy() {
    if (!rkey || !authority) return;
    await navigator.clipboard.writeText(sharedLink(authority, rkey));
    copied = true;
    setTimeout(() => (copied = false), 1500);
  }
</script>

<div class="share">
  <div class="head">
    <strong class="grow">{owner ? 'Members' : 'Shared with you'}</strong>
    <button class="icon-btn copy" onclick={copy} title="Opens the canvas for its members, and for nobody else"
      ><Icon name={copied ? 'check' : 'link'} size={14} /> {copied ? 'Copied' : 'Copy link'}</button
    >
  </div>
  {#if owner}
    <form class="add" onsubmit={add}>
      <div class="field">
        <input
          bind:this={inputEl}
          placeholder="Add by handle"
          bind:value={handle}
          disabled={busy}
          aria-label="Handle to add"
          autocomplete="off"
          role="combobox"
          aria-expanded={suggestions.length > 0}
          aria-controls="share-suggestions"
          aria-activedescendant={active >= 0 ? `share-suggestion-${active}` : undefined}
          oninput={suggest}
          onkeydown={onKey}
          onblur={() => setTimeout(closeSuggestions, 150)}
        />
        {#if suggestions.length}
          <ul class="suggestions" id="share-suggestions" role="listbox" data-scrollable onpointerleave={() => (active = -1)}>
            {#each suggestions as p, i (p.did)}
              <li
                id="share-suggestion-{i}"
                role="option"
                aria-selected={i === active}
                class:active={i === active}
                onpointerdown={(e) => {
                  e.preventDefault();
                  void addMember(p.did);
                }}
                onpointerenter={() => (active = i)}
              >
                {@render face(p)}
                <span class="grow handle">@{p.handle}</span>
              </li>
            {/each}
          </ul>
        {/if}
      </div>
      <button class="add-btn" disabled={busy || !handle.trim()} type="submit">Add</button>
    </form>
  {/if}
  <ul class="members">
    {#if ownerProfile}{@render person(ownerProfile, 'Owner')}{/if}
    {#each members ?? [] as m (m.did)}{@render person(m)}{/each}
    {#if owner && members === null && !error}<li class="note">Loading…</li>{:else if owner && members?.length === 0}<li class="note">Add someone, then send them the link.</li>{/if}
  </ul>
  {#if error}<p class="msg danger">{error}</p>{/if}
  {#if board.syncWarning}<p class="msg danger">{board.syncWarning}</p>{/if}
  {#if privateCards}
    <p class="msg warn">
      {privateCards === 1 ? '1 card is' : `${privateCards} cards are`} from your private Skyreader. Others see a placeholder.
    </p>
  {/if}
</div>

{#snippet face(p: Profile)}
  {#if p.avatar}<img class="avatar" src={p.avatar} alt="" />{:else}<span class="avatar">{p.handle.slice(0, 1).toUpperCase()}</span>{/if}
{/snippet}

{#snippet person(p: Profile, role?: string)}
  <li class="person">
    {@render face(p)}
    <span class="grow handle" title={p.did}>@{p.handle}{#if p.did === me?.did}<span class="you">(you)</span>{/if}</span>
    {#if role}
      <span class="role">{role}</span>
    {:else if owner}
      <button class="remove" disabled={busy} title="Remove @{p.handle}: their cards and notes leave the canvas" aria-label="Remove @{p.handle}" onclick={() => remove(p.did)}
        ><Icon name="close" size={13} /></button
      >
    {/if}
  </li>
{/snippet}

<style>
  .share {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 6px 6px 4px;
  }
  .head {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 30px;
  }
  .head strong {
    font-size: 14px;
  }
  .grow {
    flex: 1;
    min-width: 0;
  }
  .copy {
    height: 28px;
    /* Glyphs, not boxes, line up with the right edge of the Add button. */
    margin-right: -8px;
    color: var(--accent-ink);
  }
  .add {
    display: flex;
    gap: 6px;
  }
  .field {
    position: relative;
    flex: 1;
    min-width: 0;
    display: flex;
  }
  .suggestions {
    position: absolute;
    top: calc(100% + 4px);
    left: 0;
    right: 0;
    z-index: 1;
    list-style: none;
    margin: 0;
    padding: 4px;
    background: var(--paper);
    border: 1px solid var(--line);
    border-radius: 8px;
    box-shadow: var(--shadow);
  }
  .suggestions li {
    display: flex;
    align-items: center;
    gap: 8px;
    height: 32px;
    padding: 0 6px;
    border-radius: 6px;
    cursor: pointer;
  }
  .suggestions li.active {
    background: var(--hover);
  }
  .suggestions .avatar {
    width: 22px;
    height: 22px;
    font-size: 11px;
  }
  .add input {
    flex: 1;
    min-width: 0;
    height: 32px;
    padding: 0 10px;
    border: 1px solid var(--line-strong);
    border-radius: 8px;
    font: inherit;
    font-size: 13px;
    background: var(--paper);
  }
  .add input:focus {
    outline: none;
    border-color: var(--accent);
    box-shadow: 0 0 0 3px var(--accent-soft);
  }
  .add-btn {
    height: 32px;
    padding: 0 14px;
    border: 0;
    border-radius: 8px;
    background: var(--accent);
    color: white;
    font: inherit;
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
  }
  .add-btn:disabled {
    background: var(--hover);
    color: var(--muted);
    cursor: default;
  }
  .members {
    list-style: none;
    /* Reaches 8px past the edge so the remove glyph lines up with the Add button. */
    margin: 0 -8px 0 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    max-height: 220px;
    overflow: auto;
  }
  .person {
    display: flex;
    align-items: center;
    gap: 10px;
    height: 36px;
  }
  .avatar {
    width: 26px;
    height: 26px;
    border-radius: 50%;
    object-fit: cover;
    display: grid;
    place-items: center;
    background: var(--accent);
    color: white;
    font-size: 12px;
    flex: none;
  }
  .handle {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 13px;
  }
  .you {
    margin-left: 4px;
  }
  .you,
  .role,
  .note {
    color: var(--muted);
  }
  .role,
  .note {
    font-size: 12px;
  }
  .role {
    margin-right: 8px;
  }
  .note {
    height: 36px;
    display: flex;
    align-items: center;
  }
  .remove {
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
    border: 0;
    border-radius: 6px;
    background: none;
    color: var(--muted);
    cursor: pointer;
  }
  .remove:hover {
    background: var(--hover);
    color: var(--danger);
  }
  .remove:disabled {
    opacity: 0.5;
    cursor: default;
  }
  .msg {
    margin: 0;
    font-size: 12px;
  }
  .danger {
    color: var(--danger);
  }
  .warn {
    color: var(--warn);
  }
</style>
