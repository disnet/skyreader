<script lang="ts">
  // Typed confirmation for deleting the account, like DeleteLinkblogModal's: nothing
  // comes back. It says what goes, what stays in the reader's Atmosphere account, and
  // where to take a copy first.
  import { goto } from '$app/navigation';
  import Modal from '$lib/components/common/Modal.svelte';
  import { docsUrl } from '$lib/constants/docs';
  import { ApiError } from '$lib/services/api';
  import { auth } from '$lib/stores/auth.svelte';
  import { toastStore } from '$lib/stores/toast.svelte';
  import { isGrantedSupporter } from '$lib/utils/tier';

  let { open, onclose }: { open: boolean; onclose: () => void } = $props();

  const REQUIRED = 'DELETE';
  let typed = $state('');
  let busy = $state(false);
  let error = $state('');
  let confirmed = $derived(typed.trim() === REQUIRED);

  // Each opening starts empty, so the word is never left primed.
  $effect(() => {
    if (open) {
      typed = '';
      error = '';
    }
  });

  async function confirm() {
    if (!confirmed || busy) return;
    busy = true;
    error = '';
    try {
      await auth.deleteAccount();
      toastStore.update(
        toastStore.add(''),
        'success',
        'Your Skyreader account is being deleted. It takes a few minutes.',
        undefined,
        6000
      );
      await goto('/');
    } catch (e) {
      const code = e instanceof ApiError ? e.message : '';
      error =
        code === 'billing_failed'
          ? 'Your Supporter plan couldn’t be ended, so your account wasn’t deleted. Cancel it from the Supporter page, or try again in a few minutes.'
          : code === 'plan_ended'
            ? 'Your Supporter plan has ended, but your account couldn’t be deleted yet. Try again in a few minutes.'
            : 'Your account couldn’t be deleted. Check your connection and try again.';
    } finally {
      busy = false;
    }
  }
</script>

<Modal
  {open}
  onclose={() => !busy && onclose()}
  title="Delete your account?"
  icon="trash"
  tone="danger"
  maxWidth="460px"
>
  <p class="delete-account-text">
    Your subscriptions, saves, files, highlights and notes will be deleted from Skyreader and from
    this device. This cannot be undone. To keep a copy, export it first from
    <a href="/settings/library" onclick={onclose}>Library &amp; privacy</a>.
  </p>
  {#if auth.user?.tier === 'supporter'}
    <p class="delete-account-text">
      {isGrantedSupporter(auth.user)
        ? 'Your free Supporter access ends with it.'
        : 'Your Supporter plan ends now, and you won’t be charged again.'}
    </p>
  {/if}
  <p class="delete-account-text">
    What’s in your Atmosphere account stays there: anything you made public, and your private space.
    To take down your linkblog’s posts too,
    <a href="/settings/linkblog" onclick={onclose}>delete it first</a>.
    <a href={docsUrl('yourData')} target="_blank" rel="noopener">What’s kept where</a>
  </p>
  <label class="delete-account-field">
    <span>Type <strong>{REQUIRED}</strong> to continue</span>
    <input
      type="text"
      bind:value={typed}
      autocomplete="off"
      autocapitalize="characters"
      spellcheck="false"
      disabled={busy}
      onkeydown={(e) => {
        if (e.key === 'Enter') void confirm();
      }}
    />
  </label>
  {#if error}
    <p class="delete-account-error" role="alert">{error}</p>
  {/if}
  {#snippet footer()}
    <button class="btn btn-secondary" onclick={onclose} disabled={busy}>Cancel</button>
    <button class="btn btn-danger" onclick={confirm} disabled={!confirmed || busy}>
      {busy ? 'Deleting…' : 'Delete account'}
    </button>
  {/snippet}
</Modal>

<style>
  .delete-account-text {
    margin: 0 0 1rem;
    color: var(--color-text);
    line-height: var(--leading-normal);
  }

  .delete-account-field {
    display: flex;
    flex-direction: column;
    gap: 0.375rem;
    font-size: var(--text-sm);
    color: var(--color-text-secondary);
  }

  .delete-account-field input {
    padding: 0.5rem 0.625rem;
    border: 1px solid var(--color-border);
    border-radius: 0.375rem;
    background: var(--color-bg);
    color: var(--color-text);
    /* 16px floor: anything smaller triggers Safari iOS auto-zoom on focus. */
    font-size: 1rem;
  }

  .delete-account-field input:focus {
    outline: 2px solid var(--color-primary);
    outline-offset: -1px;
  }

  .delete-account-error {
    margin: 0.75rem 0 0;
    font-size: var(--text-sm);
    color: var(--color-error);
  }
</style>
