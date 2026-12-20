<script lang="ts">
  import { auth, signIn } from '../lib/atproto/auth.svelte';

  let handle = $state('');
  let busy = $state(false);
  let error = $state<string | null>(auth.current.status === 'signedOut' ? (auth.current.error ?? null) : null);

  async function submit(e: SubmitEvent) {
    e.preventDefault();
    if (!handle.trim()) return;
    busy = true;
    error = null;
    try {
      await signIn(handle);
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
      busy = false;
    }
  }
</script>

<main class="login">
  <div class="box">
    <h1>Skyreader Canvas <span class="beta">Beta</span></h1>
    <p class="lede">Lay out what you read and see how it connects.</p>
    <form onsubmit={submit}>
      <label for="handle">Your handle</label>
      <!-- svelte-ignore a11y_autofocus -->
      <input id="handle" autocomplete="username" placeholder="you.bsky.social" bind:value={handle} autofocus />
      <button type="submit" disabled={busy}>{busy ? 'Redirecting…' : 'Sign in'}</button>
    </form>
    {#if error}<p class="error">{error}</p>{/if}
    <p class="fine">Canvases stay in your private space unless you share them.</p>
  </div>
</main>

<style>
  .login {
    height: 100%;
    display: grid;
    place-items: center;
    background-image: radial-gradient(circle, var(--dot) 1px, transparent 1.2px);
    background-size: 24px 24px;
  }
  .box {
    width: min(420px, 92vw);
    background: var(--paper);
    border: 1px solid var(--line);
    border-radius: 14px;
    padding: 28px;
    box-shadow: 0 10px 30px rgb(0 0 0 / 0.06);
  }
  h1 {
    margin: 0 0 6px;
    font-size: 28px;
    letter-spacing: -0.02em;
  }
  .beta {
    display: inline-block;
    vertical-align: middle;
    margin-left: 6px;
    padding: 2px 8px;
    border: 1px solid var(--line);
    border-radius: 999px;
    font-size: 12px;
    font-weight: 600;
    letter-spacing: 0.02em;
    color: var(--muted);
  }
  .lede {
    color: var(--ink-soft);
    line-height: 1.45;
    margin: 0 0 20px;
  }
  form {
    display: grid;
    gap: 8px;
  }
  label {
    font-size: 13px;
    font-weight: 600;
  }
  input {
    font: inherit;
    padding: 10px 12px;
    border: 1px solid var(--line);
    border-radius: 8px;
  }
  button {
    font: inherit;
    padding: 10px 12px;
    border: 0;
    border-radius: 8px;
    background: var(--accent);
    color: white;
    cursor: pointer;
  }
  button:disabled {
    opacity: 0.6;
  }
  .error {
    color: var(--danger);
    font-size: 13px;
  }
  .fine {
    color: var(--muted);
    font-size: 12px;
    margin: 16px 0 0;
  }
</style>
