// The ribbon that asks a reader who signed in before the private backups
// (spaces) existed for the permission they need. It sits in the app shell's top
// ribbon, like the other permission upgrades. Dismissing it is kept on the
// server, so every device stops asking. Allow re-asks for the sign-in
// permissions, which include the spaces'. Back from that, the dialog
// (`SpacesChoicesDialog`) opens once: a reader with something public (Atmospheric
// sync, a Semble/Margin-linked Saved list) or nothing public alike: it says what
// goes into the space, and offers the feed list and the saves either way,
// private or public. Only once it's closed does the backup start, and a toast
// says what began. Choosing to link the saves opens the Queue's link dialog
// after, where the reader picks Semble or Margin.
import { browser } from '$app/environment';
import { goto } from '$app/navigation';
import { api } from '$lib/services/api';
import { runFullSync } from '$lib/services/fullSync';
import { subscriptionsStore } from '$lib/stores/subscriptions.svelte';
import { auth } from '$lib/stores/auth.svelte';
import { toastStore } from '$lib/stores/toast.svelte';
import { saveBackingStore } from '$lib/stores/saveBacking.svelte';
import { savesStore } from '$lib/stores/saves.svelte';
import { whoCanSeePath } from '$lib/utils/viewNav';
import { integrationLabel } from '$lib/types';
import {
  clearSpacesGrantPending,
  clearUnsentAnswer,
  hasUnsentAnswer,
  keepUnsentAnswer,
  markSpacesGrantPending,
  shouldAskForSpaces,
  shouldShowSpacesDialog,
  spacesGrantPending,
  spacesStartMessage,
  switchedMessage,
  switchedToPrivate,
  switchedToPublic,
  type SpaceKind,
  type SpacesChoices,
  type SpacesIntro,
} from '$lib/utils/spacesIntro';

function toast(kind: 'success' | 'error', message: string) {
  toastStore.update(toastStore.add(''), kind, message, undefined, 6000);
}

/**
 * Only the public choices whose space came back with the grant: switching one
 * whose space is still missing would leave it with no backup at all.
 */
function offerable(intro: SpacesIntro): SpacesIntro {
  return {
    ...intro,
    atmosphericSync: intro.atmosphericSync && !intro.lacking.includes('subscriptions'),
    backingProvider: intro.lacking.includes('saves') ? 'skyreader' : intro.backingProvider,
  };
}

function createSpacesPermission() {
  let visible = $state(false);
  let busy = $state(false);
  /** Back from allowing: the dialog to close (with any public choices) before the backup starts. */
  let choosing = $state<SpacesIntro | null>(null);
  let saving = $state(false);
  /** The account last checked: a sign-in to another one checks again. */
  let checkedDid: string | null = null;
  /** Switches already made, so a retry after a partial failure doesn't redo them. */
  const made = new Set<SpaceKind>();

  // Read on arrival: a sign-in that had to leave the spaces out says so in the
  // URL it comes back to, and a page may tidy the param away before boot ends.
  const refused =
    browser && new URLSearchParams(window.location.search).get('spaces') === 'unavailable';

  async function sendDismissal(): Promise<boolean> {
    try {
      await api.answerSpacesIntro(true);
      return true;
    } catch {
      return false;
    }
  }

  /** Start every move the grant allows, say what began, and finish the grant. */
  async function startBackup(
    switched: SpaceKind[] = [],
    providerName = '',
    madePublic: SpaceKind[] = []
  ) {
    // A start that fails leaves each move to its own trigger (the next save,
    // feed-list load or highlight), so it isn't retried here.
    const result = await api.startSpaces().catch(() => null);
    clearSpacesGrantPending();
    const message = [
      switchedMessage(switched, providerName, madePublic),
      spacesStartMessage(result, refused && switched.length === 0),
    ]
      .filter(Boolean)
      .join(' ');
    if (message) toast('success', message);
  }

  async function makeSwitches(kinds: SpaceKind[], toPublic: SpaceKind[]): Promise<boolean> {
    try {
      if (toPublic.includes('subscriptions') && !made.has('subscriptions')) {
        // As the empty Library's switch does: a feed whose link looks private
        // (a newsletter's, say) stays private rather than be published unasked.
        const { candidates } = await api.getPrivateFeedCandidates();
        await subscriptionsStore.keepPrivateByRkeys(candidates.map((c) => c.rkey));
        await api.updateSettings({ pdsSyncEnabled: true });
        made.add('subscriptions');
        // Publishes the list, and brings in any already on the account.
        void runFullSync().catch(() => {});
      }
      if (kinds.includes('subscriptions') && !made.has('subscriptions')) {
        // Off, the feed list's private backup takes over.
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

  async function check(did: string, pathname: string) {
    if (did === checkedDid) return;
    checkedDid = did;
    visible = false; // Never another account's ask.
    choosing = null;
    made.clear();
    if (!navigator.onLine) {
      checkedDid = null; // Ask again on the next start.
      return;
    }
    // The permission pages are mid-flow already.
    if (pathname.startsWith('/auth')) {
      checkedDid = null; // Check once the reader is back in the app.
      return;
    }
    if (spacesGrantPending(did)) {
      // Back from allowing (or refusing). The dialog comes first, with anything
      // public the reader's to switch; the backup waits for it to close.
      const intro = refused ? null : await api.spacesIntro();
      if (!refused && !intro) {
        checkedDid = null; // Couldn't tell what's public: ask again on the next check.
        return;
      }
      if (auth.user?.did !== did) return;
      const offer = intro ? offerable(intro) : null;
      if (offer && shouldShowSpacesDialog(offer)) choosing = offer;
      else await startBackup();
      return;
    }
    if (hasUnsentAnswer(did)) {
      // Dismissed while offline: send it now, and don't ask again either way.
      if (await sendDismissal()) clearUnsentAnswer();
      return;
    }
    const intro = await api.spacesIntro();
    if (!intro) {
      checkedDid = null; // Ask again on the next check.
      return;
    }
    if (auth.user?.did !== did) return;
    visible = shouldAskForSpaces(intro);
  }

  return {
    get visible() {
      return visible;
    },
    get busy() {
      return busy;
    },
    get choosing() {
      return choosing;
    },
    get saving() {
      return saving;
    },
    check,
    async allow() {
      const did = auth.user?.did;
      if (busy || !did) return;
      busy = true;
      markSpacesGrantPending(did);
      try {
        // Navigates away (staying "granting" while the browser leaves); on
        // failure it says so itself, and the ribbon stays.
        await auth.grantPermissions([]);
      } finally {
        busy = false;
      }
      // Not leaving for the ask: there's no grant to finish on the next start.
      if (!auth.grantingPermissions) clearSpacesGrantPending();
    },
    async dismiss() {
      const did = auth.user?.did;
      visible = false;
      if (!(await sendDismissal()) && did) keepUnsentAnswer(did);
    },
    /**
     * The reader's choices, after allowing: make the switches, then start the
     * backup. Closing the dialog is choosing to keep things as they are.
     */
    async choose(choices: SpacesChoices | null) {
      const intro = choosing;
      if (!intro || saving) return;
      const switches = choices ? switchedToPrivate(intro, choices) : [];
      const toPublic = choices ? switchedToPublic(intro, choices) : [];
      saving = true;
      try {
        // One that didn't take keeps the dialog open, as it was, for another try.
        if (
          (switches.length > 0 || toPublic.includes('subscriptions')) &&
          !(await makeSwitches(switches, toPublic))
        ) {
          return;
        }
        choosing = null;
        // A switch made before a later one failed still happened: say so.
        const switched = [...new Set([...switches, ...made])].filter((k) => !toPublic.includes(k));
        const madePublic = toPublic.filter((k) => made.has(k));
        const provider =
          intro.backingProvider === 'skyreader' ? '' : integrationLabel(intro.backingProvider);
        await startBackup(switched, provider, madePublic);
        // Making them public is Everything's own question, on the Shelf.
        if (toPublic.includes('saves')) await goto(whoCanSeePath('everything', 'anyone'));
      } finally {
        saving = false;
      }
    },
  };
}

export const spacesPermission = createSpacesPermission();
