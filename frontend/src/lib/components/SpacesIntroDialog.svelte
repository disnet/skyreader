<script lang="ts">
  // The one-time "private backups" dialog, for a reader whose choices predate
  // the private spaces: a sign-in from before they were asked for, or a feed list
  // or Saved list made public (Atmospheric sync, Semble/Margin). It shows what
  // they have now and recommends the private backup instead. Asked once per
  // account (the answer is kept server-side). Allow re-asks for the sign-in
  // permissions, which include the spaces; the switches wait for that grant (a
  // refused one changes nothing), and the start after it begins every move.
  // With nothing to grant, Save makes the switches straight away.
  import { browser } from '$app/environment';
  import { page } from '$app/stores';
  import { get } from 'svelte/store';
  import Modal from '$lib/components/common/Modal.svelte';
  import { api } from '$lib/services/api';
  import { auth } from '$lib/stores/auth.svelte';
  import { appManager } from '$lib/stores/app.svelte';
  import { toastStore } from '$lib/stores/toast.svelte';
  import { saveBackingStore } from '$lib/stores/saveBacking.svelte';
  import { savesStore } from '$lib/stores/saves.svelte';
  import { integrationLabel } from '$lib/types';
  import {
    RECOMMENDED_CHOICES,
    currentChoices,
    publicChoices,
    spacesToGrant,
    switchedMessage,
    switchedToPrivate,
    type SpacesChoices,
    clearSpacesGrantPending,
    clearUnsentAnswer,
    hasUnsentAnswer,
    joinSpaces,
    keepUnsentAnswer,
    markSpacesGrantPending,
    shouldOfferSpacesIntro,
    spacesStartMessage,
    takeSpacesGrantPending,
    type SpaceKind,
    type SpacesIntro,
  } from '$lib/utils/spacesIntro';

  let intro = $state<SpacesIntro | null>(null);
  let open = $state(false);
  let choices = $state<SpacesChoices>({ ...RECOMMENDED_CHOICES });
  const current = $derived(intro ? publicChoices(intro) : { feedList: false, saves: false });
  const toGrant = $derived(intro ? spacesToGrant(intro, choices) : []);
  const switching = $derived(intro ? switchedToPrivate(intro, choices).length > 0 : false);
  const backingName = $derived(
    intro && intro.backingProvider !== 'skyreader' ? integrationLabel(intro.backingProvider) : ''
  );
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
    const pending = takeSpacesGrantPending(did);
    if (pending) {
      await finishGrant(pending);
      return;
    }
    if (hasUnsentAnswer(did)) {
      // Answered while offline: send it now, and don't ask again either way.
      if (await sendAnswer()) clearUnsentAnswer();
      return;
    }
    // A page that leaves the dialog nothing to explain: the permission pages.
    if (get(page).url.pathname.startsWith('/auth')) return;
    const next = await api.spacesIntro();
    if (auth.user?.did !== did) return;
    choices = next ? currentChoices(next) : { ...RECOMMENDED_CHOICES };
    intro = next;
    open = shouldOfferSpacesIntro(next);
  }

  function nameOf(provider: SpacesIntro['backingProvider']): string {
    return provider === 'skyreader' ? 'Skyreader' : integrationLabel(provider);
  }

  function toast(kind: 'success' | 'error', message: string) {
    toastStore.update(toastStore.add(''), kind, message, undefined, 6000);
  }

  /**
   * Make the switches, each once: one that worked isn't made again on a retry
   * after another failed. Returns what was made, and whether all were.
   */
  const made = new Set<SpaceKind>();
  async function makeSwitches(kinds: SpaceKind[]): Promise<boolean> {
    try {
      if (kinds.includes('subscriptions') && !made.has('subscriptions')) {
        // Off, the feed list's private backup takes over (with the space granted).
        await api.updateSettings({ pdsSyncEnabled: false });
        made.add('subscriptions');
      }
      if (kinds.includes('saves') && !made.has('saves')) {
        const res = await api.setBacking({ action: 'disable' });
        saveBackingStore.set(res.backing);
        void savesStore.load().catch(() => {});
        made.add('saves');
      }
      return true;
    } catch (err) {
      toast('error', err instanceof Error && err.message ? err.message : 'Couldn’t change that.');
      return false;
    }
  }

  /** Back from allowing: make the switches the grant allows, start every move, say what happened. */
  async function finishGrant(switches: SpaceKind[]) {
    let switched: SpaceKind[] = [];
    let providerName = '';
    if (switches.length > 0) {
      // Each switch only if its space came back with the grant; a refused grant
      // changes nothing, as the reader was told.
      const after = await api.spacesIntro();
      if (after) {
        providerName = nameOf(after.backingProvider);
        const allowed = switches.filter((k) => !after.lacking.includes(k));
        if (await makeSwitches(allowed)) switched = allowed;
        else switched = allowed.filter((k) => made.has(k));
      }
    }
    // A start that fails leaves each move to its own trigger (the next save,
    // feed-list load or highlight), so it isn't retried here.
    const result = await api.startSpaces().catch(() => null);
    const message = [
      switchedMessage(switched, providerName),
      spacesStartMessage(result, refused && switched.length === 0),
    ]
      .filter(Boolean)
      .join(' ');
    if (message) toast('success', message);
  }

  async function sendAnswer(): Promise<boolean> {
    try {
      await api.answerSpacesIntro(true);
      return true;
    } catch {
      return false;
    }
  }

  async function answer(accept: boolean) {
    if (answering || !intro) return;
    answering = true;
    const did = auth.user?.did;
    const switches = accept ? switchedToPrivate(intro, choices) : [];
    const grant = accept ? toGrant : [];
    if (grant.length === 0 && switches.length > 0 && !(await makeSwitches(switches))) {
      // One didn't take: the dialog stays, as it was, for another try.
      answering = false;
      return;
    }
    // Answered either way, on every device: Allow goes on to ask, and a reader
    // who then declines at the sign-in page still has Settings to allow it from.
    if (!(await sendAnswer()) && did) keepUnsentAnswer(did);
    if (grant.length === 0) {
      clearSpacesGrantPending();
      open = false;
      answering = false;
      if (switches.length > 0) {
        // Nothing to grant: the backups can start now.
        const result = await api.startSpaces().catch(() => null);
        const message = [switchedMessage(switches, backingName), spacesStartMessage(result, false)]
          .filter(Boolean)
          .join(' ');
        if (message) toast('success', message);
      }
      return;
    }
    if (did) markSpacesGrantPending(did, switches);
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
        Skyreader can now keep a private backup of your library in the account you sign in with,
        your own corner of the Atmosphere. Only you, and apps you allow, can read it. Nothing is
        posted. If you ever try another Atmospheric app, your library can come with you.
      </p>

      {#if current.feedList}
        <fieldset class="choice">
          <legend>Your feed list</legend>
          <p class="now">Now: public, through Atmospheric sync. Anyone can look it up.</p>
          <label class="option" class:selected={choices.feedList === 'private'}>
            <input type="radio" value="private" bind:group={choices.feedList} />
            <span class="radio" aria-hidden="true"></span>
            <span class="option-text">
              <span class="option-name">Private backup <span class="tag">Recommended</span></span>
              <span class="option-meta">
                Only you can see it. The copy already public on your account stays there.
              </span>
            </span>
          </label>
          <label class="option" class:selected={choices.feedList === 'public'}>
            <input type="radio" value="public" bind:group={choices.feedList} />
            <span class="radio" aria-hidden="true"></span>
            <span class="option-text">
              <span class="option-name"
                >Keep it public <span class="tag muted-tag">Current</span></span
              >
            </span>
          </label>
        </fieldset>
      {/if}

      {#if current.saves}
        <fieldset class="choice">
          <legend>Your saves</legend>
          <p class="now">Now: public, as a collection in {backingName}.</p>
          <label class="option" class:selected={choices.saves === 'private'}>
            <input type="radio" value="private" bind:group={choices.saves} />
            <span class="radio" aria-hidden="true"></span>
            <span class="option-text">
              <span class="option-name">Private backup <span class="tag">Recommended</span></span>
              <span class="option-meta">
                Your saves, the ones in {backingName} included, get the private backup, and new ones stay
                private. The {backingName} collection keeps what it has.
              </span>
            </span>
          </label>
          <label class="option" class:selected={choices.saves === 'public'}>
            <input type="radio" value="public" bind:group={choices.saves} />
            <span class="radio" aria-hidden="true"></span>
            <span class="option-text">
              <span class="option-name"
                >Keep them in {backingName} <span class="tag muted-tag">Current</span></span
              >
            </span>
          </label>
        </fieldset>
      {/if}

      {#if toGrant.length > 0}
        <p class="muted">
          Your account will ask you to allow a private backup of your {joinSpaces(toGrant)}. Copying
          happens in the background, and Skyreader works the same while it does.
        </p>
      {/if}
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
      {auth.grantingPermissions
        ? 'Opening…'
        : toGrant.length > 0
          ? 'Allow'
          : switching
            ? 'Save'
            : 'Done'}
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

  .choice {
    margin: 0 0 1rem;
    padding: 0;
    border: 0;
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
  }

  .choice legend {
    padding: 0;
    margin-bottom: 0.15rem;
    font-weight: 600;
  }

  .intro .now {
    margin: 0 0 0.25rem;
    color: var(--color-text-secondary);
    font-size: 0.875rem;
  }

  .option {
    position: relative;
    display: flex;
    align-items: flex-start;
    gap: 0.65rem;
    padding: 0.55rem 0.7rem;
    background: var(--color-bg);
    border: 1.5px solid var(--color-border);
    border-radius: 8px;
    cursor: pointer;
  }

  .option:hover,
  .option.selected {
    border-color: var(--color-primary);
  }

  .option.selected {
    background: var(--color-sidebar-active);
  }

  /* The native radio stays for keyboard and group semantics, drawn as .radio. */
  .option input[type='radio'] {
    position: absolute;
    width: 1px;
    height: 1px;
    opacity: 0;
    pointer-events: none;
  }

  .option:has(input:focus-visible) {
    outline: 2px solid var(--color-primary);
    outline-offset: 1px;
  }

  .radio {
    flex-shrink: 0;
    display: grid;
    place-items: center;
    width: 18px;
    height: 18px;
    margin-top: 0.1rem;
    border: 1.5px solid var(--color-border);
    border-radius: 50%;
  }

  .radio::after {
    content: '';
    width: 9px;
    height: 9px;
    border-radius: 50%;
    background: var(--color-primary);
    transform: scale(0);
    transition: transform 0.15s cubic-bezier(0.22, 1, 0.36, 1);
  }

  .option.selected .radio {
    border-color: var(--color-primary);
  }

  .option.selected .radio::after {
    transform: scale(1);
  }

  .option-text {
    display: flex;
    flex-direction: column;
    gap: 0.15rem;
  }

  .option-name {
    font-weight: 500;
  }

  .option-meta {
    color: var(--color-text-secondary);
    font-size: 0.875rem;
    line-height: 1.4;
  }

  .tag {
    margin-left: 0.35rem;
    color: var(--color-primary);
    font-size: 0.75rem;
    font-weight: 600;
  }

  .muted-tag {
    color: var(--color-text-secondary);
  }

  @media (prefers-reduced-motion: reduce) {
    .radio::after {
      transition: none;
    }
  }
</style>
