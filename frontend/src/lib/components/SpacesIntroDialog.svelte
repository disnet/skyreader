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
    clearSpacesGrantPending,
    clearUnsentAnswer,
    hasUnsentAnswer,
    joinSpaces,
    keepUnsentAnswer,
    markSpacesGrantPending,
    shouldOfferSpacesIntro,
    spacesStartMessage,
    takeSpacesGrantPending,
    type SpacesIntro,
  } from '$lib/utils/spacesIntro';

  let intro = $state<SpacesIntro | null>(null);
  let open = $state(false);
  let answering = $state(false);
  /** The account last checked: a sign-in to another one checks again. */
  let checkedDid: string | null = null;

  // Read on arrival: a sign-in that had to leave the spaces out says so in the
  // URL it comes back to, and a page may tidy the param away before the boot
  // sync is done.
  const refused =
    browser && new URLSearchParams(window.location.search).get('spaces') === 'unavailable';

  // Once per account per app start, after the boot sync (so it never lands on a
  // blank app).
  $effect(() => {
    const did = auth.user?.did;
    if (!browser || !did || did === checkedDid || !auth.isAuthenticated) return;
    if (appManager.phase !== 'ready' && appManager.phase !== 'error') return;
    checkedDid = did;
    void check(did);
  });

  async function check(did: string) {
    if (!navigator.onLine) {
      checkedDid = null; // Ask again on the next start.
      return;
    }
    if (takeSpacesGrantPending(did)) {
      await finishGrant();
      return;
    }
    if (hasUnsentAnswer(did)) {
      // Answered while offline: send it now, and don't ask again either way.
      if (await sendAnswer()) clearUnsentAnswer();
      return;
    }
    // A page that leaves the dialog nothing to explain: the permission pages.
    if (get(page).url.pathname.startsWith('/auth')) return;
    intro = await api.spacesIntro();
    open = shouldOfferSpacesIntro(intro) && auth.user?.did === did;
  }

  /** Back from allowing: start every move, and say what happened. */
  async function finishGrant() {
    // A start that fails leaves each move to its own trigger (the next save,
    // feed-list load or highlight), so it isn't retried here.
    const result = await api.startSpaces().catch(() => null);
    const message = spacesStartMessage(result, refused);
    if (message) toastStore.update(toastStore.add(''), 'success', message, undefined, 6000);
  }

  async function sendAnswer(): Promise<boolean> {
    try {
      await api.answerSpacesIntro(true);
      return true;
    } catch {
      return false;
    }
  }

  async function answer(allow: boolean) {
    if (answering) return;
    answering = true;
    const did = auth.user?.did;
    // Answered either way, on every device: Allow goes on to ask, and a reader
    // who then declines at the sign-in page still has Settings to allow it from.
    if (!(await sendAnswer()) && did) keepUnsentAnswer(did);
    if (!allow) {
      clearSpacesGrantPending();
      open = false;
      answering = false;
      return;
    }
    if (did) markSpacesGrantPending(did);
    // Re-asks for the sign-in permissions, which include the spaces'. Navigates
    // away; on failure it says so itself, and the dialog stays for another try.
    await auth.grantPermissions([]);
    answering = false;
  }
</script>

<Modal
  {open}
  onclose={() => (open = false)}
  title="A private backup of your library"
  icon="lock"
  maxWidth="440px"
>
  {#if intro}
    <div class="intro">
      <p>
        Skyreader can now keep a private copy of your {joinSpaces(intro.missing)} in the account you sign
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
