<script lang="ts">
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import { page } from '$app/stores';
  import { auth } from '$lib/stores/auth.svelte';
  import { api } from '$lib/services/api';
  // Loaded before the account is stored, which is how it tells a new reader
  // from one who was already here (`startsBySite`).
  import '$lib/stores/preferences.svelte';
  import { registerPeriodicSync } from '$lib/services/backgroundRefresh';

  // A returnUrl pointing at a trusted Skyreader origin (e.g. the public linkblog
  // site at linkblogs.skyreader.app). The backend already validated it against
  // ALLOWED_ORIGINS before redirecting here; this is a defense-in-depth re-check
  // before we hand off via a full cross-origin navigation. Relative paths (the
  // common in-app case) throw in `new URL` and fall through to the SPA router.
  function isTrustedExternalReturn(url: string): boolean {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return false;
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    const h = parsed.hostname;
    return (
      h === 'skyreader.app' ||
      h.endsWith('.skyreader.app') ||
      h === '127.0.0.1' ||
      h === 'localhost'
    );
  }

  // The popup of a sign-in started inside an atworkplace workspace frame. The
  // session went to the frame, not here ($lib/workspace/frameSignIn.ts), so there
  // is nothing to finish: just close.
  const framed = $page.url.searchParams.get('framed') === '1';

  onMount(async () => {
    if (framed) {
      window.close();
      return;
    }

    const returnUrl = $page.url.searchParams.get('returnUrl') || '/';

    // Returning to a public linkblog on its own origin (linkblogs.skyreader.app),
    // not the SvelteKit router. Bounce straight back without booting the app: the
    // session cookie is already set, so the linkblog page's ?subscribe=1 resume
    // completes the follow. We cache the user for a later app visit but must NOT
    // call auth.setUser() — flipping isAuthenticated here would mount the app
    // shell + kick off appManager.initialize() for a frame, flashing full app
    // chrome before the redirect. replace() keeps this transient page out of
    // history (no callback URL to land on via Back).
    if (isTrustedExternalReturn(returnUrl)) {
      try {
        const user = await api.getMe();
        auth.cacheUser(user);
      } catch {
        // Non-fatal: the session cookie still works; the marker just isn't primed.
      }
      window.location.replace(returnUrl);
      return;
    }

    try {
      // Session cookie was set by the OAuth callback redirect
      // Fetch user info to verify session and get user data
      const user = await api.getMe();

      // Store the user data for display caching
      auth.setUser(user);

      // Register for periodic background sync (Chromium only, fails gracefully on other browsers)
      registerPeriodicSync();

      // Navigate immediately — don't block on initialization.
      // +page.svelte's onMount will call appManager.initialize() which handles
      // hydration and background refresh. Previously, awaiting initialize() here
      // meant goto(returnUrl) could fire after the user had already navigated
      // away from the callback page (since the app's places become visible once
      // auth is set), overriding their current location.
      goto(returnUrl);
    } catch (error) {
      console.error('Failed to complete login:', error);
      goto('/auth/error?error=Failed+to+complete+login');
    }
  });
</script>

<div class="callback-page">
  {#if framed}
    <p>Signed in. You can close this window.</p>
  {:else}
    <p>Completing login...</p>
  {/if}
</div>

<style>
  .callback-page {
    display: flex;
    align-items: center;
    justify-content: center;
    min-height: 50vh;
    color: var(--color-text-secondary);
  }
</style>
