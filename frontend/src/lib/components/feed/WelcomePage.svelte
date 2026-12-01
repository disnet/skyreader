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
  import ArticleStory from '$lib/components/landing/ArticleStory.svelte';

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
  <!-- ── Hero: the promise, then the whole app ─────────────── -->
  <header class="hero">
    <h1 class="hero-title">
      <span class="line" use:reveal>Reading that</span>
      <span class="line" use:reveal={{ delay: 90 }}>
        <mark class="hl" class:animate={motion} class:drawn={heroDrawn || !motion}
          >stays with you.</mark
        >
      </span>
    </h1>
    <p class="hero-lead" use:reveal={{ delay: 180 }}>
      Save any article to read later, and read it properly when you have the time. Highlight what
      matters, write in the margins, and it comes back when you need it. Follow the sites you love,
      when you're ready.
    </p>
    <div class="hero-actions" use:reveal={{ delay: 260 }}>
      <a class="cta-primary" href="/auth/login">Start Reading</a>
      <a href="#story" class="cta-ghost">
        Follow one article
        <Icon name="arrow-down" size={16} />
      </a>
    </div>
    <p class="hero-note" use:reveal={{ delay: 320 }}>
      Free, in beta. Sign in with your Bluesky account, or make one in a minute.
    </p>
  </header>

  <figure class="hero-shot" use:reveal={{ delay: 380 }}>
    <picture>
      <!-- Each source carries its own size, so the box is right before it loads. -->
      <source
        media="(max-width: 640px) and (prefers-color-scheme: dark)"
        srcset="/landing/app-phone-dark.jpg"
        width="1170"
        height="2280"
      />
      <source
        media="(max-width: 640px)"
        srcset="/landing/app-phone-light.jpg"
        width="1170"
        height="2280"
      />
      <source
        media="(prefers-color-scheme: dark)"
        srcset="/landing/app-desktop-dark.jpg"
        width="2880"
        height="1720"
      />
      <img
        src="/landing/app-desktop-light.jpg"
        width="2880"
        height="1720"
        alt="Skyreader's Queue: six saved articles from different sites, each with its length and when it was saved."
        fetchpriority="high"
      />
    </picture>
  </figure>

  <!-- ── The walkthrough: one article's life ───────────────── -->
  <section id="story" class="section section--story" aria-labelledby="story-h">
    <div class="section-head" use:reveal>
      <h2 id="story-h">Follow one good article.</h2>
      <p>From the moment you save it to the day you quote it.</p>
    </div>
    <ArticleStory />
  </section>

  <!-- ── Foundation (quiet) ────────────────────────────────── -->
  <section class="section section--foundation" aria-labelledby="found-h">
    <div class="foundation-inner" use:reveal>
      <h2 id="found-h">Yours, and built to last.</h2>
      <p>
        What you save and what you mark stay private unless you share them, and your highlights and
        notes export whenever you like. Your account works across the Atmosphere, the open network
        behind Bluesky, so it isn't locked inside one app.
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
          The whole reading room: your saves, highlights, feeds, linkblog, offline reading, and sync
          across devices. Room for {freeLimits.saves} saves a month and {freeLimits.feeds} feeds.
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
          and helps keep Skyreader calm, fast, and independent.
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
  /* ── Smooth in-page scroll for the "Follow one article" jump ── */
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
    max-width: 40rem;
    margin: 0 auto;
    padding-block: clamp(3rem, 9vw, 5.5rem) clamp(2.5rem, 5vw, 3.5rem);
    text-align: center;
  }

  /* ── The app, whole: a real screenshot of the Queue ──────────── */
  .hero-shot {
    max-width: 72rem;
    margin: 0 auto;
  }
  @media (max-width: 640px) {
    .hero-shot {
      max-width: 18rem;
    }
  }
  .hero-shot img {
    display: block;
    width: 100%;
    height: auto;
    border: 1px solid var(--color-border);
    border-radius: 14px;
    /* It floats above the page as a picture of the app, so it earns a shadow. */
    box-shadow:
      0 1px 2px rgb(0 0 0 / 0.04),
      0 24px 60px -24px rgb(0 0 0 / 0.22);
  }
  .hero-title {
    font-size: clamp(2.5rem, 5.4vw, 3.875rem);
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
  .cta-ghost:focus-visible {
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
</style>
