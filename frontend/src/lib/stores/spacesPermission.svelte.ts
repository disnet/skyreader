// The ribbon that asks a reader who signed in before the private backups
// (spaces) existed for the permission they need. It sits in the app shell's top
// ribbon, like the other permission upgrades. Dismissing it is kept on the
// server, so every device stops asking. Allow re-asks for the sign-in
// permissions, which include the spaces'; back from that, the next start on the
// same account asks the backend to start every move and says what began.
import { browser } from '$app/environment';
import { api } from '$lib/services/api';
import { auth } from '$lib/stores/auth.svelte';
import { toastStore } from '$lib/stores/toast.svelte';
import {
  clearSpacesGrantPending,
  clearUnsentAnswer,
  hasUnsentAnswer,
  keepUnsentAnswer,
  markSpacesGrantPending,
  shouldAskForSpaces,
  spacesStartMessage,
  takeSpacesGrantPending,
} from '$lib/utils/spacesIntro';

function createSpacesPermission() {
  let visible = $state(false);
  let busy = $state(false);
  /** The account last checked: a sign-in to another one checks again. */
  let checkedDid: string | null = null;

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

  async function check(did: string, pathname: string) {
    if (did === checkedDid) return;
    checkedDid = did;
    visible = false; // Never another account's ask.

    if (!navigator.onLine) {
      checkedDid = null; // Ask again on the next start.
      return;
    }
    if (takeSpacesGrantPending(did)) {
      // Back from allowing (or refusing): start whatever the grant allows.
      const result = await api.startSpaces().catch(() => null);
      const message = spacesStartMessage(result, refused);
      if (message) toastStore.update(toastStore.add(''), 'success', message, undefined, 6000);
      return;
    }
    if (hasUnsentAnswer(did)) {
      // Dismissed while offline: send it now, and don't ask again either way.
      if (await sendDismissal()) clearUnsentAnswer();
      return;
    }
    // The permission pages are mid-flow already.
    if (pathname.startsWith('/auth')) {
      checkedDid = null; // Check once the reader is back in the app.
      return;
    }
    const intro = await api.spacesIntro().catch(() => null);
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
  };
}

export const spacesPermission = createSpacesPermission();
