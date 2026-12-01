<script lang="ts">
  // The logged-out landing page. A plain, conventional shape on purpose: say
  // what Skyreader is in the hero (a place to save what's worth reading, read
  // it properly, and keep what matters), then walk that loop (Save, Read,
  // Keep), each step shown with a real screenshot of the app. Following sites
  // comes after, as what grows out of saving. Then switching, the quiet social
  // layer, ownership, plans, questions, and the same call to start.
  //
  // Both calls to start go to the sign-in page: there's no reading without an
  // account.
  //
  // The screenshots in /landing/ are generated, not hand-captured: see the
  // "Landing page" block in e2e-docs/docs-screenshots.spec.ts
  // (`npm run shots:docs`). Rerun it after a design change.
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

  // ── Plans ────────────────────────────────────────────────────
  // Prices are authored in one place, the Polar dashboard, and served by the
  // backend; this page never hard-codes them. A failed fetch just leaves the
  // price line off, and /supporter has the details.
  let plans = $state<BillingProduct[]>([]);
  const offered = $derived(supporterPlans(plans));
  const offer = $derived(
    cheapest(offered.filter((p) => p.interval === 'year')) ??
      cheapest(offered.filter((p) => p.interval === 'month'))
  );
  // Monthly-priced framing, same as /supporter: a yearly plan's headline is its
  // per-month equivalent, with the amount actually charged named beneath it.
  const offerPerMonth = $derived(offer ? monthlyPrice(offer) : null);
  // A dearer live product of the same cadence marks the offer as a founding
  // price; archive the founding product in Polar and the framing goes with it.
  const standardPlan = $derived(
    offer
      ? compareAt(
          offered.filter((p) => p.interval === offer.interval),
          offer
        )
      : null
  );

  onMount(() => {
    api
      .getBillingProducts()
      .then(({ products }) => (plans = products))
      .catch(() => {});
  });

  // What a reader can bring in. Named as apps people recognize, not as a
  // comparison: these are the exports the importer reads.
  const importApps = ['Pocket', 'Instapaper', 'Readwise Reader', 'Omnivore', 'Matter', 'Wallabag'];
  const readerApps = ['NetNewsWire', 'Reeder', 'ReadKit', 'Unread'];

  // Answers follow docs-site/src/content/docs/faq.md; keep them in step.
  const faqs: { q: string; a: string; link?: { href: string; label: string } }[] = [
    {
      q: 'Do I need a Bluesky account?',
      a: 'You sign in with an Atmosphere account, and a Bluesky account is one. No account yet? The sign-in page makes one in a minute.',
    },
    {
      q: 'How do I save from my phone?',
      a: 'On Android, install Skyreader to your home screen and it appears in the share sheet. On iPhone and iPad, add the Save shortcut from Settings and it appears there too. Or paste a link into Skyreader.',
      link: { href: docsUrl('saveFromAnywhere'), label: 'Save from anywhere' },
    },
    {
      q: 'Is my reading public?',
      a: 'No. What you read, save, highlight and note is private to you. A few things are public by your choice: your linkblog, recommends, the reading rooms you join, and anything you sync or back up to another Atmospheric app.',
      link: { href: docsUrl('yourData'), label: 'What is public, in full' },
    },
    {
      q: 'What works offline?',
      a: 'Reading what you saved and your feeds, highlighting and notes. Changes sync when you are back online.',
    },
    {
      q: 'How do I take my data with me?',
      a: 'Download everything you saved and highlighted at any time, as Markdown or BibTeX, and your subscriptions as OPML, a format every feed reader understands. On the Supporter plan, highlights and notes can sync to Obsidian and Zotero as you go.',
      link: { href: docsUrl('yourData'), label: 'Your data' },
    },
  ];
</script>

<div class="landing">
  <!-- ── Hero ──────────────────────────────────────────────── -->
  <header class="hero">
    <p class="eyebrow">A read-later app for people who read to understand</p>
    <h1 class="hero-title">
      <span>Save what's worth reading.</span>
      <span>Keep what matters.</span>
    </h1>
    <p class="hero-lead">
      Save articles, threads and videos in one tap, from your browser or your phone. Read them later
      in a calm, clean reader, highlight the good parts, and they come back to you.
    </p>
    <div class="actions">
      <a class="btn btn-primary" href="/auth/login">Start reading</a>
      <a class="btn btn-secondary" href="#how">See how it works</a>
    </div>
    <p class="fine">
      Free while in beta. Sign in with your Bluesky account, or make one in a minute.
    </p>
  </header>

  <figure class="shot shot--hero">
    <img
      src="/landing/reader.jpg"
      width="2080"
      height="984"
      alt="An essay open in Skyreader's reader. One paragraph is highlighted in yellow, and a handwritten note beside it in the margin reads: the decisions are the understanding. Keep the pen."
      fetchpriority="high"
    />
  </figure>

  <!-- ── Save, Read, Keep ──────────────────────────────────── -->
  <section class="steps" id="how" aria-labelledby="steps-h">
    <div class="section-head">
      <h2 id="steps-h">From saved to understood, in three steps</h2>
      <p>Save it when you find it. Read it when you have time. Keep what stays with you.</p>
    </div>

    <article class="step">
      <div class="step-text">
        <p class="step-num">01 · Save</p>
        <h3>Save anything worth reading, from anywhere</h3>
        <p>
          One tap from the Chrome or Firefox extension or your phone's share sheet, or paste a link.
          Skyreader keeps the whole article, so it reads cleanly, works offline, and stays readable
          if the page changes or goes away.
        </p>
        <ul class="points">
          <li>Articles, Bluesky threads and YouTube videos</li>
          <li>PDFs and EPUBs too, on the Supporter plan</li>
          <li>A Queue for what's next, a Shelf for what you keep</li>
        </ul>
      </div>
      <figure class="shot">
        <img
          src="/landing/queue.jpg"
          width="2400"
          height="1520"
          loading="lazy"
          alt="Skyreader's Queue: saved articles listed newest first, each with its title, site and reading time."
        />
      </figure>
    </article>

    <article class="step step--flip">
      <div class="step-text">
        <p class="step-num">02 · Read</p>
        <h3>A reader that gets out of the way</h3>
        <p>
          Everything you save opens in a clean reading view, in the type and size you like. No ads,
          no pop-ups, nothing pulling you somewhere else.
        </p>
        <ul class="points">
          <li>Scroll or turn pages</li>
          <li>Works offline, and syncs when you're back</li>
          <li>Light and dark, sans and serif</li>
        </ul>
      </div>
      <figure class="shot">
        <img
          src="/landing/article.jpg"
          width="2400"
          height="1200"
          loading="lazy"
          alt="An article, What we lose when we skim, open in Skyreader's reader: the title, author and reading time above plain, roomy serif text, with Style, Pages, Share and Archive in a quiet toolbar."
        />
      </figure>
    </article>

    <article class="step">
      <div class="step-text">
        <p class="step-num">03 · Keep</p>
        <h3>Highlights that come back to you</h3>
        <p>
          Highlight a passage and write beside it in the margin. Your highlights collect in one
          place, and the review deck brings old ones back a few at a time. Some pieces read
          differently the second time: choose Come back to this and it returns in a few weeks.
        </p>
        <ul class="points">
          <li>Download your highlights and notes as Markdown or BibTeX</li>
          <li>Search everything you've saved and highlighted (Supporter)</li>
          <li>Highlights and notes sync to Obsidian and Zotero (Supporter)</li>
        </ul>
      </div>
      <figure class="shot">
        <img
          src="/landing/review.jpg"
          width="1732"
          height="860"
          loading="lazy"
          alt="The review deck showing one past highlight, the article it came from, and buttons for Next and Later."
        />
      </figure>
    </article>
  </section>

  <!-- ── Following, once saving has found you a writer ─────── -->
  <section class="section" aria-labelledby="follow-h">
    <div class="section-head">
      <h2 id="follow-h">Follow the writers you keep saving</h2>
      <p>When you find someone worth reading again, their next piece can come to you.</p>
    </div>
    <article class="step step--flip">
      <div class="step-text">
        <p class="step-num">Feeds</p>
        <h3>New posts, without the pressure</h3>
        <p>
          Choose Follow under a saved article's title, or add any blog or news site. New posts
          arrive in Feeds, in the order they were published, with no algorithm deciding what you see
          and no unread count to clear.
        </p>
        <ul class="points">
          <li>Group the sites you follow into channels</li>
          <li>Newsletters by email, on the Supporter plan</li>
          <li>Bring your subscriptions from any feed reader with an OPML file</li>
        </ul>
      </div>
      <figure class="shot">
        <img
          src="/landing/stream.jpg"
          width="2400"
          height="1520"
          loading="lazy"
          alt="Skyreader's Feeds view: a sidebar of Home, Feeds, Library, Channels and Highlights beside a stream of articles from blogs like The Commonplace and The Slow Web Review."
        />
      </figure>
    </article>
  </section>

  <!-- ── Switching ─────────────────────────────────────────── -->
  <section class="section" aria-labelledby="bring-h">
    <div class="section-head">
      <h2 id="bring-h">Bring everything with you</h2>
      <p>Moving in takes a few minutes, and you can keep the apps you like.</p>
    </div>
    <dl class="ledger">
      <div class="ledger-row">
        <dt>Your saved articles</dt>
        <dd>
          Import from {importApps.slice(0, -1).join(', ')} or {importApps.at(-1)}, with tags,
          archive and highlights where the export has them, and your Kindle book highlights too.
          Pocket and Omnivore have shut down; if you kept your export, it still imports.
        </dd>
      </div>
      <div class="ledger-row">
        <dt>Your feeds</dt>
        <dd>Import an OPML file from any feed reader, folders included.</dd>
      </div>
      <div class="ledger-row">
        <dt>Your RSS app</dt>
        <dd>
          Keep reading feeds in {readerApps.join(', ')} or any app that speaks the Google Reader API.
          Read and starred state stay in step.
        </dd>
      </div>
    </dl>
    <p class="more">
      <a href={docsUrl('importLibrary')} target="_blank" rel="noopener noreferrer">
        How importing works <Icon name="arrow-right" size={14} />
      </a>
    </p>
  </section>

  <!-- ── Other readers, quietly ────────────────────────────── -->
  <section class="section" aria-labelledby="social-h">
    <div class="section-head">
      <h2 id="social-h">Other readers, without the timeline</h2>
      <p>
        The people you follow make your reading better. They never turn it into a feed to scroll.
      </p>
    </div>
    <ul class="trio">
      <li>
        <h3>From your follows</h3>
        <p>
          The links people you follow on Bluesky share, one article at a time. Nothing is ranked by
          engagement, and the list ends.
        </p>
      </li>
      <li>
        <h3>Discussion</h3>
        <p>At the end of an article, see what people have written about it, in one place.</p>
      </li>
      <li>
        <h3>Your linkblog</h3>
        <p>
          Share a piece with a sentence of your own. Your linkblog is a public page people can read
          and subscribe to.
        </p>
      </li>
    </ul>
  </section>

  <!-- ── Ownership ─────────────────────────────────────────── -->
  <section class="section section--quiet" aria-labelledby="yours-h">
    <div class="section-head">
      <h2 id="yours-h">Yours, and built to last</h2>
      <p>
        What you save, highlight and write is private by default, kept on Skyreader's servers. You
        sign in with an account you own, not a Skyreader password, and you can download your saves,
        highlights and notes at any time.
      </p>
      <p>
        Skyreader is built on the Atmosphere, the open network behind Bluesky. Turn on Atmospheric
        sync and the sites you follow are also kept in your own Atmosphere account, where any
        Atmospheric app can use them. That also makes them public.
      </p>
    </div>
    <p class="more">
      <a href={docsUrl('yourData')} target="_blank" rel="noopener noreferrer">
        What's kept where <Icon name="arrow-right" size={14} />
      </a>
    </p>
  </section>

  <!-- ── Plans ─────────────────────────────────────────────── -->
  <section class="section" aria-labelledby="pricing-h">
    <div class="section-head">
      <h2 id="pricing-h">Free to read. Backed by readers.</h2>
      <p>
        Skyreader is independent software, built and run by one person. No ads, no investors.
        Reading is free, and readers who want to can help keep it that way.
      </p>
    </div>
    <div class="plans">
      <div class="plan">
        <div class="plan-top">
          <h3 class="plan-name">Free</h3>
          <span class="plan-price">$0</span>
        </div>
        <ul class="points">
          <li>Up to {freeLimits.saves} saves a month and {freeLimits.feeds} feeds</li>
          <li>The reader, highlights and margin notes</li>
          <li>The review deck</li>
          <li>Your linkblog</li>
          <li>Offline reading and sync across devices</li>
        </ul>
      </div>
      <div class="plan">
        <div class="plan-top">
          <h3 class="plan-name">Supporter</h3>
          {#if offerPerMonth && offer}
            <span class="plan-price">{offerPerMonth}<span class="plan-per">/month</span></span>
          {/if}
        </div>
        <ul class="points">
          <li>Up to {supporterLimits.saves} saves a month and {supporterLimits.feeds} feeds</li>
          <li>PDFs and EPUBs, read and highlighted like articles</li>
          <li>Search everything you've saved, read and highlighted</li>
          <li>Highlights in Obsidian and Zotero</li>
          <li>Newsletters by email</li>
        </ul>
        {#if offer}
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
          More about supporting <Icon name="arrow-right" size={14} />
        </a>
      </div>
    </div>
  </section>

  <!-- ── Questions ─────────────────────────────────────────── -->
  <section class="section" aria-labelledby="faq-h">
    <div class="section-head">
      <h2 id="faq-h">Questions</h2>
    </div>
    <div class="faq">
      {#each faqs as item (item.q)}
        <details>
          <summary>{item.q}</summary>
          <p>
            {item.a}
            {#if item.link}
              <a href={item.link.href} target="_blank" rel="noopener noreferrer"
                >{item.link.label}</a
              >.
            {/if}
          </p>
        </details>
      {/each}
    </div>
    <p class="more">
      <a href={docsUrl('faq')} target="_blank" rel="noopener noreferrer">
        More questions <Icon name="arrow-right" size={14} />
      </a>
    </p>
  </section>

  <!-- ── Final call ────────────────────────────────────────── -->
  <section class="closing" aria-labelledby="closing-h">
    <h2 id="closing-h">Save the next thing worth reading.</h2>
    <div class="actions">
      <a class="btn btn-primary" href="/auth/login">Start reading</a>
    </div>
    <p class="fine">Free while in beta.</p>
  </section>
</div>

<style>
  .landing {
    --measure: 40rem;
    --wide: 72rem;
    --space-section: clamp(4rem, 9vw, 7.5rem);
    color: var(--color-text);
    padding-inline: clamp(1rem, 5vw, 3rem);
    padding-bottom: clamp(2rem, 5vw, 4rem);
    overflow-x: clip;
  }

  h2 {
    font-size: clamp(1.625rem, 3.2vw, 2.25rem);
    font-weight: var(--weight-bold);
    line-height: 1.15;
    letter-spacing: -0.015em;
    text-wrap: balance;
  }
  h3 {
    font-size: var(--text-2xl);
    font-weight: var(--weight-semibold);
    line-height: var(--leading-tight);
  }

  /* ── Hero ───────────────────────────────────────────────── */
  .hero {
    max-width: 52rem;
    margin: 0 auto;
    padding-block: clamp(3rem, 9vw, 6rem) clamp(2rem, 5vw, 3.5rem);
    text-align: center;
  }
  .eyebrow {
    font-size: var(--text-md);
    font-weight: var(--weight-semibold);
    color: var(--color-primary);
  }
  .hero-title {
    margin-top: 0.75rem;
    font-size: clamp(2.125rem, 5.4vw, 3.5rem);
    font-weight: var(--weight-bold);
    line-height: 1.06;
    letter-spacing: -0.025em;
    text-wrap: balance;
  }
  .hero-title span {
    display: block;
  }
  .hero-lead {
    margin: clamp(1.25rem, 2.5vw, 1.75rem) auto 0;
    max-width: 38rem;
    font-size: clamp(1.0625rem, 1.4vw, 1.1875rem);
    line-height: var(--leading-relaxed);
    color: var(--color-text-secondary);
    text-wrap: pretty;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 0.75rem;
    justify-content: center;
    margin-top: clamp(1.75rem, 3.5vw, 2.25rem);
  }
  .fine {
    margin-top: 1rem;
    font-size: var(--text-sm);
    color: var(--color-text-secondary);
  }

  /* ── Buttons ────────────────────────────────────────────── */
  .btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-height: 2.75rem;
    padding: 0.7rem 1.3rem;
    border-radius: 8px;
    font-size: var(--text-base);
    font-weight: var(--weight-semibold);
    text-decoration: none;
    transition:
      background-color 0.15s ease,
      border-color 0.15s ease;
  }
  .btn-primary {
    background: var(--color-primary);
    color: #fff;
    border: 1px solid var(--color-primary);
  }
  .btn-primary:hover:not(:disabled) {
    background: var(--color-primary-dark);
    border-color: var(--color-primary-dark);
  }
  .btn-primary:disabled {
    opacity: 0.75;
    cursor: progress;
  }
  .btn-secondary {
    background: var(--color-bg);
    color: var(--color-text);
    border: 1px solid var(--color-border);
  }
  .btn-secondary:hover {
    border-color: var(--color-text-secondary);
  }
  .btn:focus-visible,
  .more a:focus-visible,
  .plan-link:focus-visible,
  summary:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 2px;
  }

  /* ── Screenshots ────────────────────────────────────────── */
  .shot {
    margin: 0;
  }
  .shot img {
    display: block;
    width: 100%;
    height: auto;
    border: 1px solid var(--color-border);
    border-radius: 12px;
    background: var(--color-bg-secondary);
  }
  .shot--hero {
    max-width: var(--wide);
    margin-inline: auto;
  }
  /* The hero frame is the one floating element on the page, so it alone gets
     a shadow (DESIGN.md: flat by default). */
  .shot--hero img {
    box-shadow:
      0 1px 2px rgb(0 0 0 / 0.04),
      0 12px 32px -12px rgb(0 0 0 / 0.18);
  }

  /* ── Sections ───────────────────────────────────────────── */
  .section,
  .steps {
    max-width: var(--wide);
    margin: var(--space-section) auto 0;
  }
  /* "See how it works" lands here; clear the layout's sticky header. */
  .steps {
    scroll-margin-top: 5rem;
  }
  .section-head {
    max-width: var(--measure);
  }
  .section-head p {
    margin-top: 0.875rem;
    font-size: var(--text-xl);
    line-height: var(--leading-relaxed);
    color: var(--color-text-secondary);
    text-wrap: pretty;
  }
  .steps > .section-head {
    margin-inline: auto;
    text-align: center;
  }
  .more {
    margin-top: 1.5rem;
  }
  .more a,
  .plan-link {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    font-size: var(--text-md);
    font-weight: var(--weight-medium);
    color: var(--color-primary);
    text-decoration: none;
  }
  .more a:hover,
  .plan-link:hover {
    text-decoration: underline;
    text-underline-offset: 3px;
  }

  .points {
    margin: 1rem 0 0;
    padding: 0;
    list-style: none;
    display: grid;
    gap: 0.5rem;
  }
  .points li {
    position: relative;
    padding-left: 1.25rem;
    font-size: var(--text-base);
    line-height: var(--leading-normal);
  }
  .points li::before {
    content: '';
    position: absolute;
    left: 0.15rem;
    top: 0.6em;
    width: 0.4rem;
    height: 0.4rem;
    border-radius: 50%;
    background: var(--color-primary);
  }

  /* ── Steps ──────────────────────────────────────────────── */
  .step {
    display: grid;
    grid-template-columns: minmax(0, 5fr) minmax(0, 7fr);
    gap: clamp(1.5rem, 4vw, 3.5rem);
    align-items: center;
    margin-top: clamp(3rem, 6vw, 5rem);
  }
  .step--flip .step-text {
    order: 2;
  }
  .step-num {
    font-size: var(--text-sm);
    font-weight: var(--weight-semibold);
    letter-spacing: 0.02em;
    color: var(--color-primary);
  }
  .step-text h3 {
    margin-top: 0.5rem;
    font-size: clamp(1.375rem, 2.2vw, 1.625rem);
  }
  .step-text > p:not(.step-num) {
    margin-top: 0.75rem;
    font-size: var(--text-base);
    line-height: var(--leading-relaxed);
    color: var(--color-text-secondary);
  }

  /* ── Switching ledger ───────────────────────────────────── */
  .ledger {
    margin: 2rem 0 0;
    border-top: 1px solid var(--color-border);
  }
  .ledger-row {
    display: grid;
    grid-template-columns: minmax(0, 14rem) minmax(0, 1fr);
    gap: 0.5rem 2rem;
    padding-block: 1.25rem;
    border-bottom: 1px solid var(--color-border);
  }
  .ledger dt {
    font-weight: var(--weight-semibold);
  }
  .ledger dd {
    margin: 0;
    max-width: var(--measure);
    line-height: var(--leading-relaxed);
    color: var(--color-text-secondary);
  }

  /* ── Social trio ────────────────────────────────────────── */
  .trio {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: clamp(1.5rem, 3vw, 2.5rem);
    margin: 2rem 0 0;
    padding: 0;
    list-style: none;
  }
  .trio li {
    padding-top: 1rem;
    border-top: 1px solid var(--color-border);
  }
  .trio h3 {
    font-size: var(--text-xl);
  }
  .trio p {
    margin-top: 0.5rem;
    line-height: var(--leading-relaxed);
    color: var(--color-text-secondary);
  }

  /* ── Ownership ──────────────────────────────────────────── */
  .section--quiet {
    padding: clamp(1.5rem, 4vw, 2.5rem);
    border-radius: 12px;
    background: var(--color-bg-secondary);
  }

  /* ── Plans ──────────────────────────────────────────────── */
  .plans {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: clamp(1rem, 3vw, 2rem);
    margin-top: 2rem;
  }
  .plan {
    padding: 1.5rem;
    border: 1px solid var(--color-border);
    border-radius: 12px;
  }
  .plan-top {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 1rem;
  }
  .plan-name {
    font-size: var(--text-xl);
  }
  .plan-price {
    font-size: var(--text-2xl);
    font-weight: var(--weight-bold);
    font-variant-numeric: tabular-nums;
  }
  .plan-per {
    font-size: var(--text-md);
    font-weight: var(--weight-regular);
    color: var(--color-text-secondary);
  }
  .plan-meta {
    margin-top: 1rem;
    font-size: var(--text-sm);
    line-height: var(--leading-normal);
    color: var(--color-text-secondary);
  }
  .plan-link {
    margin-top: 1rem;
  }

  /* ── FAQ ────────────────────────────────────────────────── */
  .faq {
    margin-top: 1.5rem;
    max-width: 48rem;
    border-top: 1px solid var(--color-border);
  }
  .faq details {
    border-bottom: 1px solid var(--color-border);
  }
  .faq summary {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
    padding-block: 1rem;
    font-size: var(--text-lg);
    font-weight: var(--weight-semibold);
    cursor: pointer;
    list-style: none;
  }
  .faq summary::-webkit-details-marker {
    display: none;
  }
  .faq summary::after {
    content: '+';
    font-size: var(--text-2xl);
    font-weight: var(--weight-regular);
    color: var(--color-text-secondary);
  }
  .faq details[open] summary::after {
    content: '−';
  }
  .faq details p {
    padding-bottom: 1.25rem;
    max-width: var(--measure);
    line-height: var(--leading-relaxed);
    color: var(--color-text-secondary);
  }
  .faq details a {
    color: var(--color-primary);
  }

  /* ── Closing ────────────────────────────────────────────── */
  .closing {
    max-width: 40rem;
    margin: var(--space-section) auto 0;
    text-align: center;
  }

  /* ── Narrow screens ─────────────────────────────────────── */
  @media (max-width: 800px) {
    .step {
      grid-template-columns: minmax(0, 1fr);
    }
    .step--flip .step-text {
      order: 0;
    }
    .ledger-row {
      grid-template-columns: minmax(0, 1fr);
    }
    .trio,
    .plans {
      grid-template-columns: minmax(0, 1fr);
    }
  }
  @media (max-width: 480px) {
    .actions .btn {
      width: 100%;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .btn {
      transition: none;
    }
  }
</style>
