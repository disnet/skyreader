<script lang="ts">
  // The one-time "private backups" dialog, for a reader who signed in before
  // sign-in asked for the space permissions. Asked once per account (the answer
  // is kept server-side); Allow re-asks for the sign-in permissions, which now
  // include the spaces, and the start after that grant begins every move.
  import { browser } from '$app/environment';
  import { page } from '$app/stores';
  import { get } from 'svelte/store';
  import Modal from '$lib/components/common/Modal.svelte';
  import { api } from '$lib/services/api';
  import { auth } from '$lib/stores/auth.svelte';
  import { appManager } from '$lib/stores/app.svelte';
  import { toastStore } from '$lib/stores/toast.svelte';
  import {
    markSpacesGrantPending,
    shouldOfferSpacesIntro,
    spacesIntroItems,
    spacesStartMessage,
    takeSpacesGrantPending,
    type SpacesIntro,
  } from '$lib/utils/spacesIntro';

  let intro = $state<SpacesIntro | null>(null);
  let open = $state(false);
  let answering = $state(false);
  let checked = false;

  // Once per app start, after the boot sync (so it never lands on a blank app).
  $effect(() => {
    if (!browser || checked || !auth.isAuthenticated) return;
    if (appManager.phase !== 'ready' && appManager.phase !== 'error') return;
    checked = true;
    void check();
  });

  async function check() {
    const did = auth.user?.did;
    if (!did || !navigator.onLine) return;
    if (takeSpacesGrantPending(did)) {
      await finishGrant();
      return;
    }
    // A page that leaves the dialog nothing to explain: the permission pages.
    if (get(page).url.pathname.startsWith('/auth')) return;
    intro = await api.spacesIntro();
    open = shouldOfferSpacesIntro(intro);
  }

  /** Back from allowing: start every move, and say what happened. */
  async function finishGrant() {
    // The sign-in that had to leave the spaces out says so on the way back.
    const refused = new URLSearchParams(window.location.search).get('spaces') === 'unavailable';
    // A start that fails leaves each move to its own trigger (the next save,
    // feed-list load or highlight), so it isn't retried here.
    const result = await api.startSpaces().catch(() => null);
    const message = spacesStartMessage(result, refused);
    if (message) toastStore.update(toastStore.add(''), 'success', message, undefined, 6000);
  }

  async function answer(allow: boolean) {
    if (answering) return;
    answering = true;
    // Answered either way, on every device: Allow goes on to ask, and a reader
    // who then declines at the sign-in page still has Settings to allow it from.
    await api.answerSpacesIntro(true).catch(() => {});
    if (!allow) {
      open = false;
      answering = false;
      return;
    }
    const did = auth.user?.did;
    if (did) markSpacesGrantPending(did);
    // Re-asks for the sign-in permissions, which include the spaces'. Navigates
    // away; on failure it says so itself.
    await auth.grantPermissions([]);
    answering = false;
  }
</script>

<Modal
  {open}
  onclose={() => answer(false)}
  title="A private backup of your library"
  icon="lock"
  maxWidth="440px"
>
  {#if intro}
    <div class="intro">
      <p>
        Skyreader can now keep a private copy of your {spacesIntroItems(intro)} in the account you sign
        in with, your own corner of the Atmosphere.
      </p>
      <p>
        Only you, and apps you allow, can read it. Nothing is posted. If you ever try another
        Atmospheric app, your library can come with you.
      </p>
      <p class="muted">
        Your account will ask you to allow it. Copying happens in the background, and Skyreader
        works the same while it does.
      </p>
    </div>
  {/if}

  {#snippet footer()}
    <button class="btn btn-secondary" disabled={answering} onclick={() => answer(false)}>
      Not now
    </button>
    <button
      class="btn btn-primary"
      disabled={answering || auth.grantingPermissions}
      onclick={() => answer(true)}
    >
      {auth.grantingPermissions ? 'Opening…' : 'Allow'}
    </button>
  {/snippet}
</Modal>

<style>
  .intro p {
    margin: 0 0 0.75rem;
    line-height: 1.5;
  }

  .intro p:last-child {
    margin-bottom: 0;
  }

  .muted {
    color: var(--color-text-secondary);
    font-size: 0.875rem;
  }
</style>
