<script lang="ts">
  import { auth } from '../lib/atproto/auth.svelte';
  import { handleOf, itemUrl, repoInfo, repoUrl, TANGLED_KIND, type RepoInfo, type TangledItem } from '../lib/sources/tangled';
  import { relativeTime } from '../lib/time';

  import type { CardPreset } from '../lib/canvas/model';
  import CompactCard from './CompactCard.svelte';

  let { item, preset = 'large' }: { item: TangledItem; preset?: CardPreset } = $props();

  // The repo an issue or pull request is on: its owner and name come from the repo's manifest.
  // A repo that's only declared keeps its description there too.
  let info = $state<RepoInfo | null>(null);
  $effect(() => {
    info = null;
    const repo = item.kind === 'repo' ? (item.description ? undefined : item.repoDid) : item.repo;
    if (!repo) return;
    let live = true;
    repoInfo(repo).then(
      (i) => live && (info = i),
      () => {},
    );
    return () => {
      live = false;
    };
  });

  const owner = $derived(item.kind === 'repo' ? item.owner : info?.owner);
  let handle = $state<string | null>(null);
  $effect(() => {
    const did = owner;
    const me = auth.current.status === 'signedIn' ? auth.current : null;
    handle = null;
    if (!did) return;
    if (me && me.did === did && !me.handle.startsWith('did:')) {
      handle = me.handle;
      return;
    }
    let live = true;
    handleOf(did).then(
      (h) => live && (handle = h),
      () => {},
    );
    return () => {
      live = false;
    };
  });

  const repoName = $derived(item.kind === 'repo' ? item.name : info?.name);
  /** `handle/name`, or just the name until the handle is known. */
  const repoLabel = $derived(repoName ? (handle ? `${handle}/${repoName}` : repoName) : null);
  const url = $derived(itemUrl(item, info));
  const description = $derived(item.kind === 'repo' ? (item.description ?? info?.description) : undefined);
  const stop = (e: PointerEvent) => e.stopPropagation();
</script>

{#if preset === 'small'}
  <CompactCard title={item.kind === 'repo' ? (repoLabel ?? item.name) : item.title} href={url} sub={item.kind === 'repo' ? `Tangled ${TANGLED_KIND[item.kind]}` : (repoLabel ?? `Tangled ${TANGLED_KIND[item.kind]}`)} />
{:else}
<article class="tangled">
  <div class="kind">Tangled {TANGLED_KIND[item.kind]}</div>
  {#if item.kind === 'repo'}
    <a class="title" href={url} target="_blank" rel="noreferrer" onpointerdown={stop}>{repoLabel ?? item.name}</a>
    {#if description}<p class="desc">{description}</p>{/if}
    {#if preset === 'large' && item.topics.length}
      <div class="topics">{#each item.topics.slice(0, 6) as t}<span class="topic">{t}</span>{/each}</div>
    {/if}
    {#if preset === 'large' && item.website}
      <a class="muted site" href={item.website} target="_blank" rel="noreferrer" onpointerdown={stop}>{item.website.replace(/^https?:\/\//, '').replace(/\/$/, '')}</a>
    {/if}
  {:else}
    {#if repoLabel && info}
      <a class="muted repo" href={repoUrl(info)} target="_blank" rel="noreferrer" onpointerdown={stop}>{repoLabel}</a>
    {/if}
    {#if url}
      <a class="title" href={url} target="_blank" rel="noreferrer" onpointerdown={stop}>{item.title}</a>
    {:else}
      <strong class="title">{item.title}</strong>
    {/if}
    {#if preset === 'large' && item.kind === 'pull' && (item.sourceBranch || item.targetBranch)}
      <div class="branches muted">
        <code>{item.sourceBranch ?? '?'}</code> → <code>{item.targetBranch ?? '?'}</code>
        {#if item.rounds && item.rounds > 1}· {item.rounds} rounds{/if}
      </div>
    {/if}
    {#if item.body}<p class="body">{item.body}</p>{/if}
  {/if}
  {#if item.createdAt}<div class="muted when">{relativeTime(item.createdAt)}</div>{/if}
</article>
{/if}

<style>
  .tangled {
    display: flex;
    flex-direction: column;
    gap: 2px;
    height: 100%;
    box-sizing: border-box;
    padding: 10px 12px;
    overflow: hidden;
  }
  .kind {
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--muted);
    margin-bottom: 2px;
  }
  .muted {
    color: var(--muted);
    font-size: 12px;
  }
  a.muted {
    text-decoration: none;
  }
  a.muted:hover,
  a.title:hover {
    text-decoration: underline;
  }
  .title {
    display: block;
    font-weight: 600;
    font-size: 14px;
    color: inherit;
    text-decoration: none;
    line-height: 1.3;
  }
  .repo {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .desc {
    font-size: 13px;
    margin: 4px 0 0;
    color: var(--ink-soft);
  }
  .body {
    flex: 1;
    min-height: 0;
    margin: 4px 0 0;
    font-size: 13px;
    line-height: 1.35;
    color: var(--ink-soft);
    white-space: pre-wrap;
    overflow: hidden;
    mask-image: linear-gradient(to bottom, #000 70%, transparent);
  }
  .branches code {
    font-size: 11px;
    padding: 0 4px;
    border-radius: 4px;
    background: var(--hover);
  }
  .topics {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    margin-top: 6px;
  }
  .topic {
    font-size: 11px;
    padding: 1px 6px;
    border-radius: 999px;
    background: var(--accent-soft);
  }
  .site {
    margin-top: 4px;
  }
  .when {
    margin-top: auto;
    padding-top: 4px;
  }
</style>
