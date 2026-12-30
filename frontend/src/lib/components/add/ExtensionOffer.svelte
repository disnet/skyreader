<script lang="ts">
  // The quicker way to save, offered where a reader is pasting a link and nowhere
  // else: the extension, a bookmarks-bar button, or a phone's share menu. A line
  // at the foot of Find, until it's put away; a band with a picture in the Add dialog.
  import Icon from '$lib/components/Icon.svelte';
  import Logo from '$lib/assets/logo.svg';
  import { saveAnywhereOffer } from '$lib/utils/saveAnywhere';

  let { band = false }: { band?: boolean } = $props();

  const HIDDEN_KEY = 'skyreader-extension-offer-hidden';

  const offer = saveAnywhereOffer(navigator.userAgent, navigator.maxTouchPoints);
  const BAND = {
    extension: {
      title: 'Save without leaving the page',
      body: 'One click in your toolbar. It also saves pages Skyreader can’t fetch by itself.',
    },
    bookmark: {
      title: 'Save without leaving the page',
      body: 'Drag a button to your bookmarks bar, and click it on any page.',
    },
    share: { title: 'Save from any app', body: 'Put Skyreader in your phone’s share menu.' },
  }[offer.way];

  function wasHidden(): boolean {
    try {
      return localStorage.getItem(HIDDEN_KEY) !== null;
    } catch {
      return false;
    }
  }
  let hidden = $state(wasHidden());

  function hide() {
    hidden = true;
    try {
      localStorage.setItem(HIDDEN_KEY, String(Date.now()));
    } catch {
      // Private mode: it's back next time.
    }
  }

  // The stores open beside Skyreader; Settings is in it.
  const away = offer.way === 'extension' ? { target: '_blank', rel: 'noopener noreferrer' } : {};
</script>

{#if band}
  <aside class="band">
    {#if offer.way !== 'share'}
      <div class="window" aria-hidden="true">
        <div class="bar"><i></i><img src={Logo} alt="" width="16" height="16" /></div>
        <div class="text"><i></i><i></i><i></i></div>
        <span class="popup">Save this page</span>
      </div>
    {/if}
    <div class="words">
      <p class="title">{BAND.title}</p>
      <p>{BAND.body}</p>
      <a href={offer.href} {...away}>{offer.action}</a>
    </div>
  </aside>
{:else if !hidden}
  <aside class="line">
    <img src={Logo} alt="" width="26" height="26" />
    <p>
      <span class="title">Reading in another {offer.way === 'share' ? 'app' : 'tab'}?</span>
      Save it from there. <a href={offer.href} {...away}>{offer.action}</a>
    </p>
    <button
      type="button"
      aria-label="Don’t show this again"
      title="Don’t show this again"
      onclick={hide}
    >
      <Icon name="x" size={15} />
    </button>
  </aside>
{/if}

<style>
  p {
    margin: 0;
    color: var(--color-text-secondary);
    font-size: var(--text-sm);
    line-height: var(--leading-snug);
  }

  .title {
    color: var(--color-text);
    font-weight: var(--weight-semibold);
  }

  a {
    color: var(--color-primary);
    font-size: var(--text-sm);
    font-weight: var(--weight-medium);
  }

  a:focus-visible,
  button:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 2px;
    border-radius: 4px;
  }

  .line {
    display: flex;
    flex: none;
    align-items: center;
    gap: 0.625rem;
    padding: 0.625rem 0.5rem 0.625rem 1rem;
    border-top: 1px solid var(--color-border);
  }

  .line p {
    flex: 1;
    min-width: 0;
  }

  .line .title {
    display: block;
  }

  .line a {
    text-decoration: none;
    white-space: nowrap;
  }

  .line button {
    display: grid;
    flex: none;
    place-items: center;
    width: 2.25rem;
    height: 2.25rem;
    padding: 0;
    border: 0;
    background: none;
    color: var(--color-text-secondary);
    cursor: pointer;
  }

  .band {
    display: flex;
    align-items: center;
    gap: 1.25rem;
    padding: 1rem;
    border-radius: 12px;
    background: var(--color-bg-secondary);
  }

  .words {
    display: flex;
    flex: 1;
    flex-direction: column;
    align-items: flex-start;
    gap: 0.25rem;
    min-width: 0;
  }

  .words .title {
    font-size: var(--text-md);
  }

  .words a {
    margin-top: 0.375rem;
    padding: 0.4375rem 0.875rem;
    border: 1px solid var(--color-border);
    border-radius: 8px;
    background: var(--color-bg);
    text-decoration: none;
  }

  /* A browser with a page open and the button's popup over it. */
  .window {
    position: relative;
    flex: none;
    width: 9.5rem;
    height: 6.5rem;
    overflow: hidden;
    border: 1px solid var(--color-border);
    border-radius: 8px;
    background: var(--color-bg);
  }

  .window i {
    display: block;
    height: 0.375rem;
    border-radius: 3px;
    background: var(--color-border);
  }

  .bar {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.3125rem 0.5rem;
    border-bottom: 1px solid var(--color-border);
  }

  .bar i {
    flex: 1;
    height: 0.625rem;
  }

  .text {
    display: grid;
    gap: 0.5rem;
    padding: 0.75rem 0.625rem;
  }

  .text i:last-child {
    width: 60%;
  }

  .popup {
    position: absolute;
    top: 1.875rem;
    right: 0.375rem;
    padding: 0.375rem 0.5rem;
    border: 1px solid var(--color-border);
    border-radius: 6px;
    background: var(--color-bg);
    color: var(--color-text);
    font-size: var(--text-xs);
    font-weight: var(--weight-medium);
  }

  @media (max-width: 420px) {
    .window {
      display: none;
    }
  }
</style>
