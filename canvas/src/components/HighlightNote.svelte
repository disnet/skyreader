<script lang="ts">
  import { canEditNote, highlighting, publicState, setHighlightNote, setHighlightPublic } from '../lib/highlighting.svelte';
  import { ensureLoaded } from '../lib/library.svelte';

  /**
   * A highlight's note, and the way to add one or change it when the highlight
   * is one of your Skyreader highlights, and to make it public on Margin or
   * private again. Used in the controls a highlight opens
   * (on a card, in Read, in a PDF's reader) and in the comments beside a save.
   */
  let {
    uri,
    comment,
    compact = false,
    onediting,
  }: {
    uri: string;
    comment: string;
    /** In a list: no note shown, only the button (the list shows the note itself). */
    compact?: boolean;
    /** Told when writing starts and stops, so a host can keep itself open meanwhile. */
    onediting?: (editing: boolean) => void;
  } = $props();

  let editing = $state(false);
  let draft = $state('');
  let box: HTMLTextAreaElement | undefined = $state();
  const editable = $derived(canEditNote(uri));
  /** Whether it's public: read from your Margin notes and Skyreader's sidecars, so those load wherever this shows. */
  const pub = $derived(editable ? publicState(uri) : 'unknown');
  const isPublic = $derived(pub === 'public');
  $effect(() => {
    if (!editable) return;
    ensureLoaded('skyreader');
    ensureLoaded('margin');
  });
  /** Making it public or private failed: say why, beside the button. */
  let publicFailed = $state(false);
  async function togglePublic() {
    publicFailed = false;
    if (!(await setHighlightPublic(uri, !isPublic)) && highlighting.error) publicFailed = true;
  }

  function start() {
    draft = comment;
    editing = true;
    highlighting.error = null;
    onediting?.(true);
  }
  function stop() {
    editing = false;
    onediting?.(false);
  }
  async function save() {
    if (highlighting.busy || draft.trim() === comment.trim()) return stop();
    if (await setHighlightNote(uri, draft)) stop();
  }
  // Taken away while writing (its control closed): the host isn't held open any more.
  $effect(() => () => {
    if (editing) onediting?.(false);
  });
  $effect(() => {
    if (editing && box) {
      box.focus();
      box.setSelectionRange(box.value.length, box.value.length);
    }
  });
</script>

{#if editing}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="hn-edit"
    onkeydown={(e) => {
      e.stopPropagation();
      if (e.key === 'Escape') stop();
      else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        void save();
      }
    }}
  >
    <textarea bind:this={box} bind:value={draft} rows="3" placeholder="Your note" aria-label="Note"></textarea>
    <div class="hn-row">
      <button class="hn-btn" onclick={stop}>Cancel</button>
      <button class="hn-btn primary" disabled={highlighting.busy} onclick={save}>{highlighting.busy ? 'Saving…' : 'Save'}</button>
    </div>
    {#if highlighting.error}<p class="hn-msg">{highlighting.error}</p>{/if}
  </div>
{:else}
  {#if comment && !compact}<p class="hn-comment">{comment}</p>{/if}
  {#if editable}
    <div class="hn-links">
      <button class="hn-link" onclick={start}>{comment ? 'Edit note' : 'Add note'}</button>
      {#if pub === 'margin'}
        <span class="hn-public" title="It came from Margin: change who sees it there">Public on Margin</span>
      {:else if isPublic}
        <button class="hn-link" disabled={highlighting.busy} title="Take it off Margin: only you will see it" onclick={togglePublic}
          >Make private</button
        >
        <span class="hn-public">Public on Margin</span>
      {:else if pub === 'private'}
        <button class="hn-link" disabled={highlighting.busy} title="Publish it to Margin, where anyone can see it" onclick={togglePublic}
          >Make public</button
        >
      {/if}
    </div>
    {#if publicFailed && highlighting.error}<p class="hn-msg">{highlighting.error}</p>{/if}
  {/if}
{/if}

<style>
  .hn-comment {
    margin: 0 0 6px;
    white-space: pre-wrap;
  }
  .hn-link {
    padding: 0;
    border: 0;
    background: none;
    color: var(--accent);
    font: inherit;
    font-size: 12px;
    cursor: pointer;
  }
  .hn-link:hover:not(:disabled) {
    text-decoration: underline;
  }
  .hn-link:disabled {
    opacity: 0.6;
    cursor: default;
  }
  .hn-links {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 4px 10px;
  }
  .hn-public {
    color: var(--muted);
    font-size: 12px;
  }
  .hn-edit {
    margin: 4px 0;
  }
  textarea {
    display: block;
    width: 100%;
    min-width: 200px;
    box-sizing: border-box;
    margin-bottom: 6px;
    padding: 6px 8px;
    border: 1px solid var(--line-strong);
    border-radius: 8px;
    font: inherit;
    font-size: 13px;
    resize: vertical;
    cursor: text;
    user-select: text;
  }
  .hn-row {
    display: flex;
    gap: 4px;
    justify-content: flex-end;
  }
  .hn-btn {
    height: 28px;
    padding: 0 10px;
    border: 0;
    border-radius: 7px;
    background: none;
    color: var(--ink);
    font: inherit;
    font-size: 12px;
    cursor: pointer;
  }
  .hn-btn:hover:not(:disabled) {
    background: var(--hover);
  }
  .hn-btn.primary {
    background: var(--accent);
    color: white;
  }
  .hn-btn:disabled {
    opacity: 0.6;
    cursor: default;
  }
  .hn-msg {
    margin: 4px 0 0;
    color: var(--danger);
    font-size: 12px;
  }
</style>
