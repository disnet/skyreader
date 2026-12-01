<script lang="ts">
  import { onMount } from 'svelte';
  import Icon from '$lib/components/Icon.svelte';
  import { api, type BillingProduct } from '$lib/services/api';
  import {
    billingLine,
    cheapest,
    compareAt,
    formatCents,
    intervalNoun,
    monthlyPrice,
    supporterPlans,
  } from '$lib/utils/pricing';
  import { freeLimits, supporterLimits } from '$lib/constants/tierLimits';
  import { docsUrl } from '$lib/constants/docs';

  // ── Reveal-on-scroll action ──────────────────────────────────
  // Default (no JS / reduced motion): content is fully visible. The
  // action only opts an element into the entrance when motion is allowed,
  // so the reveal enhances an already-visible default rather than gating it.
  function reveal(node: HTMLElement, params: { delay?: number } = {}) {
    if (typeof window === 'undefined') return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    node.classList.add('reveal-init');
    if (params.delay) node.style.transitionDelay = `${params.delay}ms`;
    const io = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          node.classList.add('revealed');
          io.disconnect();
        }
      },
      { threshold: 0.12, rootMargin: '0px 0px -8% 0px' }
    );
    io.observe(node);
    return { destroy: () => io.disconnect() };
  }

  // ── Margin-note popup: keep it on-screen ─────────────────────
  // The note is centered under its marker, but the marker can wrap close
  // to a viewport edge (notably on narrow phones), which clipped the popup.
  // This nudges the centered popup horizontally so it always clears the
  // viewport by a small gutter, recomputed on hover/focus and resize.
  function clampPopup(node: HTMLElement) {
    if (typeof window === 'undefined') return;
    const gutter = 12;
    const anchor = node.parentElement; // .note-anchor
    let nudge = 0;
    // Measure the popup *with the current nudge applied* and correct only by
    // the overshoot, so a correctly-placed popup never resets to 0 (which
    // would otherwise commit a transition start and make it flick on click).
    const update = () => {
      const rect = node.getBoundingClientRect();
      let correction = 0;
      if (rect.left < gutter) correction = gutter - rect.left;
      else if (rect.right > window.innerWidth - gutter)
        correction = window.innerWidth - gutter - rect.right;
      if (Math.abs(correction) < 0.5) return;
      nudge = Math.round(nudge + correction);
      node.style.setProperty('--nudge', `${nudge}px`);
    };
    anchor?.addEventListener('pointerenter', update);
    anchor?.addEventListener('focusin', update);
    window.addEventListener('resize', update);
    update();
    return {
      destroy() {
        anchor?.removeEventListener('pointerenter', update);
        anchor?.removeEventListener('focusin', update);
        window.removeEventListener('resize', update);
      },
    };
  }

  // ── Pricing (live from Polar via the backend) ────────────────
  // Prices are authored in one place, the Polar dashboard, and served by the
  // public /api/billing/products endpoint. The section reads fine without
  // figures: a failed fetch just leaves the price line off, and /supporter
  // carries the full detail.
  let plans = $state<BillingProduct[]>([]);

  // The Believer patronage tier stays off the landing page; /supporter tells
  // that story. Of what remains, offer the cheapest yearly product (the
  // founding price when one is live), falling back to monthly. The plan-reading
  // rules are shared with /supporter (utils/pricing.ts) so the two surfaces
  // can't drift apart on which product they call the standard price.
  const offered = $derived(supporterPlans(plans));
  const offer = $derived(
    cheapest(offered.filter((p) => p.interval === 'year')) ??
      cheapest(offered.filter((p) => p.interval === 'month'))
  );

  // Monthly-priced framing, same as /supporter: a yearly plan's headline is
  // its per-month equivalent, with the true amount charged named right beneath
  // it — so the only two figures here are always comparable.
  const offerPerMonth = $derived(offer ? monthlyPrice(offer) : null);

  // A dearer live product of the same cadence marks the offer as a founding
  // price; when the founding product is archived in Polar, the framing
  // disappears here on its own.
  const standardPlan = $derived(
    offer
      ? compareAt(
          offered.filter((p) => p.interval === offer.interval),
          offer
        )
      : null
  );

  // ── Hero highlight draw ──────────────────────────────────────
  let motion = $state(false); // becomes true on mount when motion allowed
  let heroDrawn = $state(false);

  // ── Live reading demo state (scoped to the demo card only) ───
  // Light-touch demo: a highlighted phrase, a margin note that reveals on
  // hover/focus of its marker, and a share box you can type a thought into.
  let shareNote = $state(''); // linkblog share note draft

  // Ways in: how a page you found elsewhere reaches the Queue. Each is real and
  // documented under "Save and subscribe from anywhere" in the docs.
  const waysToSave = [
    { icon: 'globe', label: 'Browser extension', kind: 'for Chrome and Firefox' },
    { icon: 'share-2', label: 'Your phone', kind: 'from the share sheet' },
    { icon: 'link', label: 'Paste a link', kind: 'any article, any site' },
    { icon: 'download', label: 'Bring your library', kind: 'from Pocket, Instapaper and more' },
  ] as const;

  // The Queue demo: what you saved, waiting for when you have the time. One is
  // marked available offline to make the read-anywhere promise concrete.
  const queue = [
    {
      title: 'The case for slow software',
      meta: 'slowsoftware.example · saved 2h ago',
      offline: true,
    },
    {
      title: 'Notes on attention and the open web',
      meta: 'Newsletter · yesterday',
      offline: false,
    },
    { title: 'What a library is for', meta: 'longreads.example · 3d ago', offline: false },
  ];

  // Following is the second act: the sites you keep saving from, followed so
  // their new posts come to you. Labels are plain words first; the Atmosphere
  // gets a gloss, since a newcomer won't know it.
  const sources = [
    {
      icon: 'rss',
      label: 'Blogs and news sites',
      kind: 'anything with an RSS feed',
      supporter: false,
    },
    {
      icon: 'at-sign',
      label: 'Writers on the Atmosphere',
      kind: 'publications on the open network behind Bluesky',
      supporter: false,
    },
    {
      icon: 'bluesky',
      label: 'People you follow on Bluesky',
      kind: 'the links they share',
      supporter: false,
    },
    {
      icon: 'inbox',
      label: 'Newsletters',
      kind: 'a private address for your inbox',
      supporter: true,
    },
  ] as const;

  // One recent post per site, as Home's "New from what you follow" shows them:
  // no unread dots, no count to clear.
  const stream = [
    { title: 'Maintenance over novelty', src: 'The Quiet Web', time: '2h' },
    { title: 'A field guide to RSS in 2026', src: 'Field Notes', time: '6h' },
    { title: 'Why I still keep a reading list', src: 'shared by @maya', time: '1d' },
  ];

  onMount(() => {
    // Before the reduced-motion early return: prices load regardless of
    // motion preference. Failure is silent by design; see the pricing note.
    api
      .getBillingProducts()
      .then(({ products }) => (plans = products))
      .catch(() => {});

    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    motion = true;
    requestAnimationFrame(() => requestAnimationFrame(() => (heroDrawn = true)));
    // Safety net: scroll-reveal enhances reading, but content must never be
    // stuck hidden in a non-scrolling or headless context. Force-reveal
    // anything still pending shortly after load; engaged readers scroll well
    // before this fires and still get the staggered entrance.
    const safety = setTimeout(() => {
      document
        .querySelectorAll('.landing .reveal-init:not(.revealed)')
        .forEach((el) => el.classList.add('revealed'));
    }, 2500);
    return () => clearTimeout(safety);
  });
</script>

<div class="landing">
  <!-- ── Hero ──────────────────────────────────────────────── -->
  <header class="hero">
    <h1 class="hero-title">
      <span class="line" use:reveal>Save it now.</span>
      <span class="line" use:reveal={{ delay: 90 }}>
        <mark class="hl" class:animate={motion} class:drawn={heroDrawn || !motion}
          >Read it properly.</mark
        >
      </span>
    </h1>
    <p class="hero-lead" use:reveal={{ delay: 180 }}>
      Skyreader is a calm place for everything you mean to read. Save an article from anywhere, then
      read it when you have the time, highlight what matters, and keep it.
    </p>
    <div class="hero-actions" use:reveal={{ delay: 260 }}>
      <a class="cta-primary" href="/auth/login">Start Reading</a>
      <a href="#read" class="cta-ghost">
        See how it reads
        <Icon name="arrow-down" size={16} />
      </a>
    </div>
    <p class="hero-note" use:reveal={{ delay: 320 }}>
      Free, in beta. Sign in with your Bluesky account, or make one in a minute.
    </p>
  </header>

  <!-- ── Save from anywhere (the front door) ──────────────── -->
  <section class="section section--save" aria-labelledby="save-h">
    <div class="section-head" use:reveal>
      <h2 id="save-h">Save from anywhere.</h2>
      <p>
        Found something worth reading, but not right now? Save it in one tap. Skyreader keeps a
        clean copy with the full text, so it's waiting when you're ready, even offline.
      </p>
    </div>

    <div class="save-demo" use:reveal={{ delay: 80 }}>
      <!-- The save moment: a page you found somewhere else, saved. -->
      <div class="save-moment">
        <span class="save-site" aria-hidden="true"><Icon name="globe" size={16} /></span>
        <span class="stream-item-body">
          <span class="stream-item-title">The case for slow software</span>
          <span class="stream-item-meta">slowsoftware.example</span>
        </span>
        <span class="save-btn" aria-hidden="true">
          <Icon name="bookmark" size={16} /> Saved
        </span>
      </div>

      <div class="save-flow" aria-hidden="true">
        <Icon name="arrow-down" size={20} />
      </div>

      <!-- The Queue: what you chose to read, yours and offline-ready. -->
      <div class="shelf" aria-label="Your reading queue">
        <div class="shelf-head">
          <span class="shelf-title"><Icon name="bookmark" size={15} /> Queue</span>
          <span class="shelf-count">Up next</span>
        </div>
        <ul class="shelf-list">
          {#each queue as item}
            <li class="stream-item shelf-item">
              <span class="shelf-mark" aria-hidden="true"><Icon name="bookmark" size={14} /></span>
              <span class="stream-item-body">
                <span class="stream-item-title">{item.title}</span>
                <span class="stream-item-meta">{item.meta}</span>
              </span>
              {#if item.offline}
                <span class="offline-badge"><Icon name="check" size={11} /> Offline</span>
              {/if}
            </li>
          {/each}
        </ul>
      </div>
    </div>

    <ul class="ways" aria-label="Ways to save" use:reveal={{ delay: 140 }}>
      {#each waysToSave as w}
        <li class="way">
          <span class="way-icon" aria-hidden="true"><Icon name={w.icon} size={18} /></span>
          <span class="way-text">
            <span class="way-label">{w.label}</span>
            <span class="way-kind">{w.kind}</span>
          </span>
        </li>
      {/each}
    </ul>
  </section>

  <!-- ── Read it properly (read deeply → understanding) ───── -->
  <section id="read" class="section section--sense" aria-labelledby="sense-h">
    <div class="section-head" use:reveal>
      <h2 id="sense-h">A quiet place to read.</h2>
      <p>
        A clean reading view with nothing in the way. Highlight a passage, leave a note in the
        margin, and pick up where you left off on any device.
      </p>
    </div>

    <figure class="reader" use:reveal={{ delay: 80 }}>
      <div class="reader-body">
        <p class="reader-meta">
          <Icon name="bookmark" size={13} /> saved yesterday · 5 min read
        </p>
        <h3 class="reader-title">The quiet web is still out there</h3>
        <div class="reader-prose">
          <p>
            For a while it looked like the open web had been paved over. The feeds went quiet, the
            readers shut down, and everything funneled into a handful of timelines that decided, on
            your behalf, what was worth your attention.
          </p>
          <p>
            But the plumbing never left.
            <mark class="hl reader-hl"
              >Every site you love still publishes a feed, waiting for a reader patient enough to
              collect them.
            </mark><span class="note-anchor">
              <button
                type="button"
                class="note-marker"
                aria-label="Margin note"
                aria-describedby="demo-margin-note"
              >
                <Icon name="message-circle" size={13} />
              </button>
              <span id="demo-margin-note" class="note-popup" role="tooltip" use:clampPopup>
                Connects to last week's piece on maintenance over novelty. Save for the essay.
              </span>
            </span>The web didn't disappear. We just stopped tending it.
          </p>
        </div>

        <!-- Share moment: pass the piece on with a thought of your own. -->
        <div class="reader-share">
          <label class="share-label" for="demo-share-note">
            <Icon name="share-2" size={15} /> Share to your linkblog
          </label>
          <blockquote class="share-quote">Every site you love still publishes a feed</blockquote>
          <textarea
            id="demo-share-note"
            class="share-input"
            rows="2"
            bind:value={shareNote}
            placeholder="Add a thought…"></textarea>
        </div>
      </div>
    </figure>
    <ul class="sense-points" use:reveal={{ delay: 140 }}>
      <li>
        <span class="point-icon"><Icon name="highlighter" size={20} /></span>
        <div>
          <h3>Highlights that come back</h3>
          <p>
            Every passage you mark is kept in one place, and a short review brings old ones back so
            they stick instead of piling up.
          </p>
        </div>
      </li>
      <li>
        <span class="point-icon point-icon--tools">
          <Icon name="semble" size={18} />
          <Icon name="margin" size={18} />
        </span>
        <div>
          <h3>Carry ideas further</h3>
          <p>
            Take your highlights and notes to your notes app, or to sensemaking tools like Semble
            and Margin, and connect what you read to what you're thinking about.
          </p>
        </div>
      </li>
    </ul>
  </section>

  <!-- ── Follow (second act, quieter) ──────────────────────── -->
  <section class="section section--sources" aria-labelledby="sources-h">
    <div class="section-head section-head--quiet" use:reveal>
      <h2 id="sources-h">Follow the sites you love, too.</h2>
      <p>
        Keep saving from the same blog? Follow it, and its new posts come to you. In order, with no
        algorithm, and nothing piles up into a count to clear.
      </p>
    </div>

    <div class="merge" use:reveal={{ delay: 80 }}>
      <ul class="sources" aria-label="What you can follow">
        {#each sources as s}
          <li class="source-row">
            <span class="source-icon"><Icon name={s.icon} size={18} /></span>
            <span class="source-text">
              <span class="source-label-row">
                <span class="source-label">{s.label}</span>
                {#if s.supporter}<span class="soon-badge">Supporter</span>{/if}
              </span>
              <span class="source-kind">{s.kind}</span>
            </span>
          </li>
        {/each}
      </ul>

      <div class="merge-arrow" aria-hidden="true">
        <Icon name="arrow-right" size={22} />
      </div>

      <div class="stream" aria-label="New from what you follow">
        <div class="stream-head">
          <span class="stream-title">New from what you follow</span>
        </div>
        <ul class="stream-list">
          {#each stream as item}
            <li class="stream-item">
              <span class="stream-item-body">
                <span class="stream-item-title">{item.title}</span>
                <span class="stream-item-meta">{item.src} · {item.time}</span>
              </span>
            </li>
          {/each}
        </ul>
      </div>
    </div>
  </section>

  <!-- ── Foundation (quiet) ────────────────────────────────── -->
  <section class="section section--foundation" aria-labelledby="found-h">
    <div class="foundation-inner" use:reveal>
      <h2 id="found-h">Yours, and built to last.</h2>
      <p>
        What you save and highlight stays private to you, and you can download all of it any time.
        Skyreader is built on the Atmosphere, the open network behind Bluesky, so you sign in with
        an account you own. Choose to keep the sites you follow there too, publicly, and they go
        with you to other apps.
      </p>
    </div>
  </section>

  <!-- ── Pricing (a quiet ledger, deliberately not a tier grid) ── -->
  <section class="section section--pricing" aria-labelledby="pricing-h">
    <div class="section-head" use:reveal>
      <h2 id="pricing-h">Free to read. Backed by readers.</h2>
      <p>
        Skyreader is independent software with no ads. Reading is free, and readers who want to can
        help keep it that way.
      </p>
    </div>

    <div class="plans" use:reveal={{ delay: 80 }}>
      <div class="plan">
        <div class="plan-top">
          <span class="plan-name">Free</span>
          <span class="plan-price">$0</span>
        </div>
        <p class="plan-desc">
          The whole reading room: saving, highlights, offline reading, your feeds and linkblog, and
          sync across devices. Room for {freeLimits.saves} saves a month and {freeLimits.feeds} feeds.
        </p>
      </div>

      <div class="plan">
        <div class="plan-top">
          <span class="plan-name">Supporter</span>
          {#if offerPerMonth && offer}
            <span class="plan-price">
              {offerPerMonth}<span class="plan-per">/month</span>
            </span>
          {/if}
        </div>
        <p class="plan-desc">
          Raises the limits to {supporterLimits.saves} saves a month and {supporterLimits.feeds} feeds,
          adds PDFs, books and newsletters, and helps keep Skyreader calm, fast, and independent.
        </p>
        {#if offer}
          <!-- The billing line names the amount actually charged, in the same
               unit as the founding comparison below it: a per-month headline
               next to a per-year "standard price" would read as a gulf that
               isn't there. -->
          <p class="plan-meta">
            {billingLine(offer)}{standardPlan
              ? `. Founding price, yours for as long as you stay subscribed; the standard price is ${formatCents(
                  standardPlan.priceAmount,
                  standardPlan.priceCurrency
                )} ${intervalNoun(offer)}.`
              : '.'}
          </p>
        {/if}
        <a class="plan-link" href="/supporter">
          More about supporting
          <Icon name="arrow-right" size={14} />
        </a>
      </div>
    </div>
  </section>

  <!-- ── Final CTA ─────────────────────────────────────────── -->
  <section class="section section--cta" aria-label="Get started">
    <div class="cta-inner" use:reveal>
      <a class="cta-primary cta-primary--lg" href="/auth/login">Start Reading</a>
      <p class="hero-note">
        Want the full tour first? <a href={docsUrl()} target="_blank" rel="noopener noreferrer"
          >Read the docs</a
        >.
      </p>
    </div>
  </section>
</div>

<style>
  /* ── Smooth in-page scroll for the "See how it reads" jump ── */
  :global(html:has(.landing)) {
    scroll-behavior: smooth;
  }
  @media (prefers-reduced-motion: reduce) {
    :global(html:has(.landing)) {
      scroll-behavior: auto;
    }
  }

  .landing {
    --measure: 62ch;
    --ink: var(--color-text);
    --muted: var(--color-text-secondary);
    --gold: #f5c518;
    --space-section: clamp(4.5rem, 9vw, 8.5rem);
    color: var(--ink);
    /* Pull to the full main-full width and add the page's own gutters. */
    padding-inline: clamp(1.25rem, 5vw, 3rem);
    padding-bottom: clamp(2rem, 5vw, 4rem);
    overflow-x: clip;
  }

  /* ── Reveal entrance ─────────────────────────────────────── */
  :global(.landing .reveal-init) {
    opacity: 0;
    transform: translateY(18px);
    transition:
      opacity 0.7s cubic-bezier(0.2, 0.7, 0.2, 1),
      transform 0.7s cubic-bezier(0.2, 0.7, 0.2, 1);
    will-change: opacity, transform;
  }
  :global(.landing .reveal-init.revealed) {
    opacity: 1;
    transform: none;
  }

  /* ── Hero ────────────────────────────────────────────────── */
  .hero {
    max-width: 36rem;
    margin: 0 auto;
    padding-block: clamp(3.5rem, 11vw, 7.5rem) var(--space-section);
    text-align: center;
  }
  .hero-title {
    font-size: clamp(2.5rem, 5.8vw, 3.875rem);
    font-weight: var(--weight-bold);
    line-height: 1.06;
    letter-spacing: -0.025em;
    text-wrap: balance;
  }
  .hero-title .line {
    display: block;
  }
  .hero-lead {
    margin: clamp(1.5rem, 3vw, 2rem) auto 0;
    max-width: 46ch;
    font-size: clamp(1.0625rem, 1.4vw, 1.1875rem);
    line-height: var(--leading-relaxed);
    color: var(--muted);
    text-wrap: pretty;
  }
  .hero-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 0.75rem;
    justify-content: center;
    align-items: center;
    margin-top: clamp(1.75rem, 3.5vw, 2.5rem);
  }
  .hero-note {
    margin-top: 1.25rem;
    font-size: var(--text-sm);
    color: var(--muted);
  }

  .hero-note a {
    color: inherit;
    text-decoration: underline;
    text-underline-offset: 2px;
  }

  .hero-note a:hover {
    color: var(--color-primary);
  }

  /* The highlight: a gold marker stroke behind the phrase. Default state
     is fully drawn (no-JS / reduced motion); `.animate` opts into the draw. */
  .hl {
    background-color: transparent;
    background-image: linear-gradient(
      to right,
      color-mix(in srgb, var(--gold) 34%, transparent) 0,
      color-mix(in srgb, var(--gold) 34%, transparent) 100%
    );
    background-repeat: no-repeat;
    background-position: 0 84%;
    background-size: 100% 46%;
    color: inherit;
    padding-inline: 0.06em;
    border-radius: 1px;
    box-decoration-break: clone;
    -webkit-box-decoration-break: clone;
  }
  .hl.animate {
    background-size: 0% 46%;
    transition: background-size 0.95s 0.35s cubic-bezier(0.16, 0.84, 0.28, 1);
  }
  .hl.animate.drawn {
    background-size: 100% 46%;
  }

  /* ── CTAs ────────────────────────────────────────────────── */
  .cta-primary {
    display: inline-flex;
    align-items: center;
    gap: 0.55rem;
    padding: 0.75rem 1.25rem;
    border-radius: 8px;
    background: var(--color-primary);
    color: #fff;
    font-weight: var(--weight-semibold);
    text-decoration: none;
    transition:
      background-color 0.18s ease,
      transform 0.18s ease;
  }
  .cta-primary:hover {
    background: var(--color-primary-dark);
  }
  .cta-primary:active {
    transform: translateY(1px);
  }
  .cta-primary--lg {
    padding: 0.9rem 1.6rem;
    font-size: var(--text-xl);
  }
  .cta-ghost {
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
    padding: 0.75rem 0.5rem;
    color: var(--ink);
    font-weight: var(--weight-medium);
    text-decoration: none;
  }
  .cta-ghost:hover {
    color: var(--color-primary);
  }
  .cta-primary:focus-visible,
  .cta-ghost:focus-visible,
  .note-marker:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 2px;
    border-radius: 4px;
  }

  /* ── Section scaffolding ─────────────────────────────────── */
  .section {
    padding-block: var(--space-section);
    scroll-margin-top: 4.5rem;
  }
  .section-head {
    max-width: var(--measure);
    margin: 0 auto clamp(2.5rem, 5vw, 4rem);
    text-align: center;
  }
  .section-head h2,
  .foundation-inner h2 {
    font-size: clamp(1.75rem, 3.6vw, 2.5rem);
    font-weight: var(--weight-bold);
    line-height: 1.12;
    letter-spacing: -0.02em;
    text-wrap: balance;
  }
  .section-head p {
    margin-top: 1rem;
    font-size: var(--text-xl);
    line-height: var(--leading-relaxed);
    color: var(--muted);
    text-wrap: pretty;
  }

  /* ── One place: source list merging into a stream ───────── */
  .merge {
    display: grid;
    grid-template-columns: 1fr auto 1fr;
    align-items: start;
    gap: clamp(1rem, 3vw, 2.5rem);
    max-width: 60rem;
    margin: 0 auto;
  }
  .sources {
    list-style: none;
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }
  .source-row {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    padding: 0.7rem 0.85rem;
    border: 1px solid var(--color-border);
    border-radius: 10px;
    background: var(--color-bg);
  }
  .source-icon {
    display: grid;
    place-items: center;
    width: 2rem;
    height: 2rem;
    flex-shrink: 0;
    border-radius: 8px;
    background: var(--color-bg-secondary);
    color: var(--ink);
  }
  .source-text {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .source-label-row {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }
  .source-label {
    font-weight: var(--weight-semibold);
    font-size: var(--text-lg);
  }
  .soon-badge {
    flex-shrink: 0;
    font-size: var(--text-2xs);
    font-weight: var(--weight-semibold);
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: var(--muted);
    background: var(--color-bg-secondary);
    border: 1px solid var(--color-border);
    border-radius: 999px;
    padding: 0.05rem 0.45rem;
    line-height: 1.55;
  }
  .source-kind {
    font-size: var(--text-sm);
    color: var(--muted);
  }
  /* Forward-looking placeholder row: reads as "not yet", not "broken". */

  .merge-arrow {
    display: grid;
    place-items: center;
    align-self: center;
    color: var(--muted);
  }
  .stream {
    border: 1px solid var(--color-border);
    border-radius: 12px;
    background: var(--color-bg);
    overflow: hidden;
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.04);
  }
  .stream-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    padding: 0.85rem 1rem;
    border-bottom: 1px solid var(--color-border);
  }
  .stream-title {
    font-weight: var(--weight-bold);
    font-size: var(--text-lg);
  }

  .stream-list {
    list-style: none;
  }
  .stream-item {
    display: flex;
    align-items: flex-start;
    gap: 0.65rem;
    padding: 0.7rem 1rem;
  }
  .stream-item + .stream-item {
    border-top: 1px solid var(--color-border);
  }

  .stream-item-body {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .stream-item-title {
    font-weight: var(--weight-medium);
    line-height: var(--leading-snug);
  }
  .stream-item-meta {
    font-size: var(--text-sm);
    color: var(--muted);
    margin-top: 0.1rem;
  }

  /* ── Save: a stream item flowing into the "To read" shelf ── */
  .save-demo {
    max-width: 26rem;
    margin: 0 auto;
  }
  .save-moment {
    display: flex;
    align-items: center;
    gap: 0.65rem;
    padding: 0.8rem 1rem;
    border: 1px solid var(--color-border);
    border-radius: 12px;
    background: var(--color-bg);
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.04);
  }
  .save-moment .stream-item-body {
    flex: 1;
  }
  .save-btn {
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
    flex-shrink: 0;
    padding: 0.4rem 0.7rem;
    border: 1px solid var(--color-primary);
    border-radius: 8px;
    background: color-mix(in srgb, var(--color-primary) 10%, transparent);
    color: var(--color-primary);
    font-weight: var(--weight-semibold);
    font-size: var(--text-sm);
    white-space: nowrap;
  }
  .save-flow {
    display: grid;
    place-items: center;
    color: var(--muted);
    margin-block: 0.5rem;
  }
  .save-site {
    display: grid;
    place-items: center;
    flex-shrink: 0;
    color: var(--muted);
  }
  /* Ways in: four quiet rows under the demo, two columns wide where there's room. */
  .ways {
    list-style: none;
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 1rem clamp(1rem, 3vw, 2rem);
    max-width: 52rem;
    margin: clamp(2.5rem, 5vw, 3.5rem) auto 0;
  }
  .way {
    display: flex;
    gap: 0.65rem;
    align-items: flex-start;
  }
  .way-icon {
    display: grid;
    place-items: center;
    flex-shrink: 0;
    width: 2.25rem;
    height: 2.25rem;
    border-radius: 9px;
    background: color-mix(in srgb, var(--color-primary) 10%, transparent);
    color: var(--color-primary);
  }
  .way-text {
    display: flex;
    flex-direction: column;
    gap: 0.1rem;
    min-width: 0;
  }
  .way-label {
    font-weight: var(--weight-semibold);
    line-height: 1.3;
  }
  .way-kind {
    font-size: var(--text-sm);
    color: var(--muted);
    line-height: 1.4;
  }
  /* Following is the second act: a step down in scale from the sections above it. */
  .section-head--quiet h2 {
    font-size: clamp(1.5rem, 3vw, 2rem);
  }
  .section-head--quiet p {
    font-size: var(--text-lg);
  }
  .shelf {
    border: 1px solid var(--color-border);
    border-radius: 12px;
    background: var(--color-bg);
    overflow: hidden;
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.04);
  }
  .shelf-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0.85rem 1rem;
    border-bottom: 1px solid var(--color-border);
  }
  .shelf-title {
    display: inline-flex;
    align-items: center;
    gap: 0.45rem;
    font-weight: var(--weight-bold);
    font-size: var(--text-lg);
  }
  .shelf-count {
    font-size: var(--text-sm);
    color: var(--muted);
  }
  .shelf-list {
    list-style: none;
  }
  .shelf-item {
    align-items: center;
  }
  .shelf-item .stream-item-body {
    flex: 1;
  }
  .shelf-mark {
    display: grid;
    place-items: center;
    flex-shrink: 0;
    color: var(--muted);
  }
  .offline-badge {
    display: inline-flex;
    align-items: center;
    gap: 0.2rem;
    flex-shrink: 0;
    font-size: var(--text-2xs);
    font-weight: var(--weight-semibold);
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: var(--muted);
    background: var(--color-bg-secondary);
    border: 1px solid var(--color-border);
    border-radius: 999px;
    padding: 0.05rem 0.45rem 0.05rem 0.35rem;
    line-height: 1.55;
  }

  /* ── Reader demo ─────────────────────────────────────────── */
  .reader {
    max-width: 44rem;
    margin: 0 auto;
    border: 1px solid var(--color-border);
    border-radius: 14px;
    background: var(--color-bg);
    /* No overflow clipping — the margin-note popup needs to escape the card.
       The body carries the matching radius so the corners still read clean. */
    box-shadow: 0 8px 30px rgba(0, 0, 0, 0.07);
    /* Reader surface colors, kept independent of the page theme so the demo
       always reads as a clean, true-white reading room. */
    --r-bg: #ffffff;
    --r-ink: #1a1a1a;
    --r-muted: #6a6a6a;
    --r-border: #e6e6e6;
    --r-gold: 34%;
    --reader-size: 1.1875rem;
  }

  .reader-body {
    position: relative;
    padding: clamp(1.5rem, 4vw, 2.5rem);
    background: var(--r-bg);
    color: var(--r-ink);
    border-radius: inherit;
    /* Paper in both themes, so its scrollbars (the share textarea) are too. */
    color-scheme: light;
    --scrollbar-thumb: rgba(0, 0, 0, 0.3);
  }
  .reader-meta {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    font-size: var(--text-sm);
    color: var(--r-muted);
    margin-bottom: 0.75rem;
  }
  .reader-title {
    font-family: var(--font-literata);
    font-size: calc(var(--reader-size) * 1.6);
    font-weight: 600;
    line-height: 1.2;
    letter-spacing: -0.01em;
    margin-bottom: 1rem;
  }
  .reader-prose {
    font-family: var(--font-literata);
    font-size: var(--reader-size);
    line-height: 1.65;
    max-width: 60ch;
  }
  .reader-prose p + p {
    margin-top: 1rem;
  }

  /* Static highlight — reads as part of the prose, no interaction. */
  .reader-hl {
    background-image: linear-gradient(
      to right,
      color-mix(in srgb, var(--gold) var(--r-gold), transparent) 0,
      color-mix(in srgb, var(--gold) var(--r-gold), transparent) 100%
    );
    color: inherit;
  }

  /* Margin note: a small marker that reveals the note on hover/focus. */
  .note-anchor {
    position: relative;
  }
  .note-marker {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    vertical-align: baseline;
    position: relative;
    top: 0.08em;
    width: 1.15em;
    height: 1.15em;
    margin-left: 0.15em;
    padding: 0;
    border: none;
    background: none;
    border-radius: 50%;
    color: #9a7700;
    cursor: pointer;
    transition: background-color 0.15s ease;
  }
  .note-marker:hover,
  .note-anchor:focus-within .note-marker {
    background-color: color-mix(in srgb, var(--gold) 30%, transparent);
  }
  .note-popup {
    /* Centered under the marker so the overhang is balanced on both sides —
       keeps it clear of the card and viewport edges wherever the marker wraps
       to. The card no longer clips it (overflow is visible). */
    position: absolute;
    top: calc(100% + 8px);
    left: 50%;
    z-index: 5;
    width: max-content;
    max-width: min(16rem, 72vw);
    padding: 0.6rem 0.75rem;
    border: 1px solid var(--r-border);
    border-radius: 10px;
    background: var(--r-bg);
    box-shadow:
      0 4px 16px rgba(0, 0, 0, 0.15),
      0 1px 2px rgba(0, 0, 0, 0.08);
    font-family: var(--font-literata);
    font-style: italic;
    font-size: calc(var(--reader-size) * 0.92);
    line-height: 1.5;
    color: var(--r-muted);
    /* Hidden until the marker is hovered or focused. */
    opacity: 0;
    transform: translate(calc(-50% + var(--nudge, 0px)), 4px);
    pointer-events: none;
    transition:
      opacity 0.16s ease,
      transform 0.16s ease;
  }
  .note-marker:hover + .note-popup,
  .note-anchor:focus-within .note-popup {
    opacity: 1;
    transform: translate(calc(-50% + var(--nudge, 0px)), 0);
  }

  /* In-reader share moment: a quote + a box for a thought of your own. */
  .reader-share {
    margin-top: clamp(1.5rem, 4vw, 2rem);
    padding-top: clamp(1.25rem, 3vw, 1.5rem);
    border-top: 1px solid var(--r-border);
  }
  .share-label {
    display: flex;
    align-items: center;
    gap: 0.45rem;
    font-size: var(--text-sm);
    font-weight: var(--weight-semibold);
    color: var(--r-muted);
  }
  .share-quote {
    margin: 0.85rem 0 0;
    padding-left: 0.85rem;
    border-left: 2px solid color-mix(in srgb, var(--gold) 55%, transparent);
    font-family: var(--font-literata);
    font-style: italic;
    font-size: calc(var(--reader-size) * 0.95);
    line-height: 1.5;
    color: var(--r-ink);
  }
  .share-input {
    width: 100%;
    box-sizing: border-box;
    margin-top: 0.85rem;
    padding: 0.6rem 0.7rem;
    border: 1px solid var(--r-border);
    border-radius: 9px;
    resize: none;
    font: inherit;
    font-size: 1rem;
    line-height: 1.5;
    color: var(--r-ink);
    background: var(--r-bg);
    transition:
      border-color 0.15s ease,
      box-shadow 0.15s ease;
  }
  .share-input::placeholder {
    color: var(--r-muted);
  }
  .share-input:focus {
    outline: none;
    border-color: var(--color-primary);
    box-shadow: 0 0 0 2px rgba(0, 102, 204, 0.18);
  }

  /* ── Make sense: two supporting points beneath the reader ── */
  .sense-points {
    list-style: none;
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: clamp(1.5rem, 4vw, 2.5rem);
    max-width: 44rem;
    margin: clamp(2rem, 5vw, 3rem) auto 0;
  }
  .sense-points li {
    display: flex;
    gap: 1rem;
  }
  .point-icon {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    justify-content: center;
    width: 2.75rem;
    height: 2.75rem;
    flex-shrink: 0;
    border-radius: 10px;
    background: color-mix(in srgb, var(--color-primary) 10%, transparent);
    color: var(--color-primary);
  }
  .point-icon--tools {
    color: var(--ink);
  }
  .sense-points h3 {
    font-size: var(--text-xl);
    font-weight: var(--weight-semibold);
    line-height: 1.25;
  }
  .sense-points p {
    margin-top: 0.4rem;
    color: var(--muted);
    line-height: var(--leading-relaxed);
  }

  /* ── Foundation ──────────────────────────────────────────── */
  /* A soft, contained panel rather than a hard full-bleed band — matches the
     rounded card language of the rest of the page. */
  .foundation-inner {
    max-width: 46rem;
    margin: 0 auto;
    padding: clamp(2.5rem, 6vw, 4rem) clamp(1.75rem, 5vw, 3.5rem);
    text-align: center;
    background: var(--color-bg-secondary);
    border-radius: 20px;
  }
  .foundation-inner p {
    max-width: 52ch;
    margin: 1.1rem auto 0;
    font-size: var(--text-xl);
    line-height: var(--leading-relaxed);
    color: var(--muted);
    text-wrap: pretty;
  }

  /* ── Pricing: hairline-ruled ledger rows, matching /supporter's
     "benefits ledger" voice. Deliberately not a tier-card grid. ── */
  .plans {
    max-width: 34rem;
    margin: 0 auto;
    border-top: 1px solid var(--color-border);
  }
  .plan {
    padding: 1.5rem 0;
    border-bottom: 1px solid var(--color-border);
  }
  .plan-top {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 0.75rem;
  }
  .plan-name,
  .plan-price {
    font-size: var(--text-xl);
    font-weight: var(--weight-semibold);
    letter-spacing: var(--tracking-tight);
  }
  .plan-price {
    font-variant-numeric: tabular-nums;
  }
  .plan-per {
    font-size: var(--text-sm);
    font-weight: var(--weight-regular);
    color: var(--muted);
  }
  .plan-desc {
    margin-top: 0.5rem;
    color: var(--muted);
    line-height: var(--leading-relaxed);
    max-width: 52ch;
    text-wrap: pretty;
  }
  .plan-meta {
    margin-top: 0.4rem;
    font-size: var(--text-sm);
    color: var(--muted);
  }
  .plan-link {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    margin-top: 0.85rem;
    color: var(--color-primary);
    font-weight: var(--weight-medium);
    font-size: var(--text-md);
    text-decoration: none;
  }
  .plan-link:hover {
    text-decoration: underline;
  }
  .plan-link:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 2px;
    border-radius: 4px;
  }

  /* ── Final CTA ───────────────────────────────────────────── */
  .section--cta {
    text-align: center;
  }

  /* ── Responsive ──────────────────────────────────────────── */
  @media (max-width: 780px) {
    .merge {
      grid-template-columns: 1fr;
      gap: 1rem;
      max-width: 30rem;
    }
    .merge-arrow {
      transform: rotate(90deg);
    }
    .sense-points {
      grid-template-columns: 1fr;
      max-width: 34rem;
    }
    .ways {
      grid-template-columns: 1fr 1fr;
      max-width: 30rem;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .note-popup {
      transition: none;
    }
  }
</style>
