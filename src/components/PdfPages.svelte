<script lang="ts">
  import { drawPage, gridLayout, openPdf, openPage, pdfGrids, type Pdf } from '../lib/pdf/pdf.svelte';

  /** A PDF's pages laid out as a grid filling the card. A click on a page opens it to read. */
  let { nodeId, url, title }: { nodeId: string; url: string; title: string } = $props();

  const GAP = 8;
  /** Narrower than this, pages stop shrinking and the grid scrolls instead. */
  const MIN_CELL = 56;

  let pdf = $state.raw<Pdf | null>(null);
  let error = $state<string | null>(null);
  let w = $state(0);
  let h = $state(0);

  $effect(() => {
    let live = true;
    pdf = null;
    error = null;
    openPdf(url).then(
      (p) => live && (pdf = p),
      (err) => live && (error = err instanceof Error ? err.message : String(err)),
    );
    return () => {
      live = false;
    };
  });

  $effect(() => {
    pdfGrids.add(nodeId);
    return () => pdfGrids.delete(nodeId);
  });

  const layout = $derived(pdf ? gridLayout(pdf.pages, pdf.aspect, w, h, GAP, MIN_CELL) : null);

  /**
   * Draw a page once it comes near the screen, at twice its size on the card
   * so it stays sharp as the camera flies in. Redrawn if the cell changes size.
   */
  function page(n: number, cell: number) {
    return (canvas: HTMLCanvasElement) => {
      const p = pdf;
      if (!p || cell <= 0) return;
      let cancel: (() => void) | null = null;
      let wait = 0;
      const io = new IntersectionObserver(
        (entries) => {
          if (!entries.some((e) => e.isIntersecting) || cancel || wait) return;
          io.disconnect();
          // A beat late, so resizing the card redraws once it stops rather than at every step.
          wait = window.setTimeout(() => (cancel = drawPage(p, n, canvas, Math.min(cell * 2, 900), devicePixelRatio || 1)), canvas.width ? 200 : 0);
        },
        { rootMargin: '50%' },
      );
      io.observe(canvas);
      return () => {
        io.disconnect();
        clearTimeout(wait);
        cancel?.();
      };
    };
  }
</script>

<div class="pdf-grid" class:scrolls={layout?.scrolls} data-pdf-grid={nodeId} data-scrollable bind:clientWidth={w} bind:clientHeight={h}>
  {#if error}
    <div class="muted note">Couldn’t open the PDF ({error})</div>
  {:else if !pdf || !layout}
    <div class="muted note">Loading PDF…</div>
  {:else}
    <div class="pages" style:grid-template-columns="repeat({layout.cols}, {layout.cell}px)" style:gap="{GAP}px">
      {#each { length: pdf.pages } as _, i (i)}
        <button
          class="page"
          data-page={i + 1}
          style:height="{layout.cell * pdf.aspect}px"
          aria-label="{title}, page {i + 1} of {pdf.pages}"
          onpointerdown={(e) => e.button === 0 && e.stopPropagation()}
          onclick={() => openPage(nodeId, url, i + 1)}
        >
          <canvas {@attach page(i + 1, layout.cell)}></canvas>
        </button>
      {/each}
    </div>
  {/if}
</div>

<style>
  .pdf-grid {
    position: relative;
    flex: 1;
    min-height: 0;
    margin-top: 10px;
    overflow: hidden;
  }
  .pdf-grid.scrolls {
    overflow-y: auto;
  }
  .pages {
    display: grid;
    justify-content: center;
    align-content: start;
  }
  .page {
    display: block;
    padding: 0;
    border: 0;
    background: #fff;
    box-shadow:
      0 0 0 1px var(--line),
      0 1px 3px rgba(0, 0, 0, 0.08);
    border-radius: 2px;
    cursor: zoom-in;
    overflow: hidden;
  }
  .page canvas {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: contain;
  }
  .note {
    font-size: 12px;
  }
</style>
