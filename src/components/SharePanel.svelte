<script lang="ts">
  /**
   * Who a shared canvas is shared with. Whoever shared it adds and removes
   * members by handle; everyone sees the members and can copy the link, which
   * opens the canvas for a member (and for nobody else).
   */
  import Icon from './Icon.svelte';
  import { auth } from '../lib/atproto/auth.svelte';
  import { profileOf, resolveHandle, type Profile } from '../lib/atproto/identity';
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

  $effect(() => {
    const r = rkey;
    const a = authority;
    if (!r || !a) return;
    members = null;
    error = null;
    void profileOf(a).then((p) => (ownerProfile = p));
    if (!owner || !me) return;
    // Only the owner can read the member list.
    listMembers(me, r)
      .then((list) => Promise.all(list.filter((m) => m.did !== a).map((m) => profileOf(m.did))))
      .then((list) => {
        if (board.rkey === r) members = list;
      })
      .catch((err) => (error = `Couldn’t read the members: ${err instanceof Error ? err.message : err}`));
  });

  async function add(e: SubmitEvent) {
    e.preventDefault();
    const h = handle.trim().replace(/^@/, '');
    if (!h || !me || !rkey) return;
    busy = true;
    error = null;
    try {
      const did = await resolveHandle(h);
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
  <div class="row head">
    <Icon name="people" size={16} />
    <span class="grow">
      {#if owner}
        <strong>Shared by you</strong>
      {:else}
        <strong>Shared by @{ownerProfile?.handle ?? '…'}</strong>
      {/if}
      <span class="sub">Members see and change it. Their cards, connections and notes stay in their own repos.</span>
    </span>
  </div>
  {#if owner}
    <form class="row add" onsubmit={add}>
      <input placeholder="Add someone by handle" bind:value={handle} disabled={busy} aria-label="Handle to add" />
      <button class="icon-btn small primary" disabled={busy || !handle.trim()} type="submit"><Icon name="plus" size={13} /> Add</button>
    </form>
    <ul class="members">
      {#if members === null && !error}
        <li class="sub">Loading members…</li>
      {:else if members?.length === 0}
        <li class="sub">No one else yet. Add someone, then send them the link.</li>
      {/if}
      {#each members ?? [] as m (m.did)}
        <li class="row">
          {#if m.avatar}<img class="avatar" src={m.avatar} alt="" />{:else}<span class="avatar">{m.handle.slice(0, 1).toUpperCase()}</span>{/if}
          <span class="grow handle" title={m.did}>@{m.handle}</span>
          <button class="icon-btn small" disabled={busy} title="Remove @{m.handle}: their cards and notes leave the canvas" onclick={() => remove(m.did)}
            ><Icon name="close" size={13} /></button
          >
        </li>
      {/each}
    </ul>
  {/if}
  {#if error}<div class="warn">{error}</div>{/if}
  {#if board.syncWarning}<div class="warn">{board.syncWarning}</div>{/if}
  {#if privateCards}
    <div class="private-warn">
      {privateCards === 1 ? '1 of your cards is' : `${privateCards} of your cards are`} from your private Skyreader. Other members see only a placeholder for {privateCards === 1 ? 'it' : 'them'}.
    </div>
  {/if}
  <button class="icon-btn small link" onclick={copy}><Icon name={copied ? 'check' : 'link'} size={13} /> {copied ? 'Copied' : 'Copy link for members'}</button>
</div>

<style>
  .share {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 8px;
    width: 300px;
  }
  .row {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .head {
    align-items: flex-start;
  }
  .grow {
    flex: 1;
    min-width: 0;
  }
  .sub {
    display: block;
    color: var(--muted);
    font-size: 12px;
  }
  .add input {
    flex: 1;
    min-width: 0;
    padding: 5px 8px;
    border: 1px solid var(--border, #ddd);
    border-radius: 6px;
    font: inherit;
    font-size: 13px;
  }
  .members {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 4px;
    max-height: 200px;
    overflow: auto;
  }
  .avatar {
    width: 22px;
    height: 22px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: var(--accent);
    color: white;
    font-size: 11px;
    flex: none;
  }
  .handle {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 13px;
  }
  .warn {
    color: var(--danger);
    font-size: 12px;
  }
  .link {
    align-self: flex-start;
  }
  .private-warn {
    color: var(--warn);
    font-size: 12px;
  }
</style>
