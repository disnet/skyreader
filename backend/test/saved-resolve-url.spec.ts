import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { describe, it, expect, beforeEach } from 'vitest';
import worker from '../src/index';
import { GRANULAR_SCOPES } from '../src/config/scopes';
import { resolvedSaveUrl } from '../src/services/saved-content';

// A link saved out of a newsletter is saved under the article it leads to, not
// the tracking redirect or mail-client wrapper it was clicked through.

const IncomingRequest = Request<unknown, IncomingRequestCfProperties>;

const DID = 'did:plc:resolveurl';
const SESSION = 'sess-resolve-url';

async function reset() {
  await env.DB.prepare('DELETE FROM saved_articles WHERE user_did = ?').bind(DID).run();
  await env.DB.prepare('DELETE FROM sessions WHERE did = ?').bind(DID).run();
  await env.DB.prepare('DELETE FROM user_settings WHERE user_did = ?').bind(DID).run();
  await env.DB.prepare('DELETE FROM users WHERE did = ?').bind(DID).run();
  await env.DB.prepare(
    `INSERT INTO users (did, handle, pds_url, tier, created_at) VALUES (?, 'resolve.bsky.social', 'https://pds.test', 'free', unixepoch())`
  )
    .bind(DID)
    .run();
  await env.DB.prepare(
    `INSERT INTO sessions (session_id, did, handle, pds_url, access_token, refresh_token, dpop_private_key, expires_at, granted_scopes)
     VALUES (?, ?, 'resolve.bsky.social', 'https://pds.test', 'tok', 'rtok', ?, ?, ?)`
  )
    .bind(SESSION, DID, JSON.stringify({ kty: 'EC' }), Date.now() + 3_600_000, GRANULAR_SCOPES)
    .run();
}

function post(body: unknown) {
  return new IncomingRequest('http://localhost/api/saved', {
    method: 'POST',
    headers: {
      Cookie: `session_id=${SESSION}`,
      Origin: env.FRONTEND_URL,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
}

async function call(req: Request): Promise<{ status: number; body: any }> {
  const ctx = createExecutionContext();
  const res = await worker.fetch(req, env, ctx);
  await waitOnExecutionContext(ctx);
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

const TRACKED = 'https://link.mail.beehiiv.com/ss/c/u001.abc/4s4/xyz';
const ARTICLE = 'https://www.example.com/2026/11/the-piece';

describe('resolvedSaveUrl', () => {
  it('takes a tracking link to where its redirects ended, without tracking params', () => {
    expect(resolvedSaveUrl(TRACKED, `${ARTICLE}?utm_source=newsletter&id=4`)).toBe(
      `${ARTICLE}?id=4`
    );
    expect(resolvedSaveUrl('https://bit.ly/3abc', ARTICLE)).toBe(ARTICLE);
    expect(resolvedSaveUrl('https://substack.com/redirect/2/eyJ1', ARTICLE)).toBe(ARTICLE);
    expect(
      resolvedSaveUrl(
        'https://open.substack.com/pub/name/p/post',
        'https://name.substack.com/p/post?r=abc&utm_campaign=post'
      )
    ).toBe('https://name.substack.com/p/post');
  });

  it('leaves a link alone when it is the page, or nothing better is known', () => {
    expect(resolvedSaveUrl(ARTICLE, `${ARTICLE}/`)).toBeNull();
    expect(resolvedSaveUrl(TRACKED, null)).toBeNull();
    // Expired: bounced to a front page, or into another tracker.
    expect(resolvedSaveUrl(TRACKED, 'https://www.example.com/')).toBeNull();
    expect(resolvedSaveUrl(TRACKED, 'https://bit.ly/other')).toBeNull();
  });

  it('unwraps a mail client wrapper without a fetch', () => {
    const gmail = `https://www.google.com/url?q=${encodeURIComponent(`${ARTICLE}?utm_medium=email`)}&sa=D`;
    expect(resolvedSaveUrl(gmail, null)).toBe(ARTICLE);
    const outlook = `https://nam12.safelinks.protection.outlook.com/?url=${encodeURIComponent(TRACKED)}&data=x`;
    // Unwrapped to the tracker, then resolved by the extraction.
    expect(resolvedSaveUrl(outlook, ARTICLE)).toBe(ARTICLE);
    expect(resolvedSaveUrl(outlook, null)).toBe(TRACKED);
  });
});

describe('POST /api/saved — a tracking link', () => {
  beforeEach(() => reset());

  it('saves the article address and keeps the link as clicked', async () => {
    const { status, body } = await call(
      post({
        url: TRACKED,
        rkey: 'aaaaaaaaaaaaa',
        title: 'The piece',
        content: '<p>Text.</p>',
        finalUrl: `${ARTICLE}?utm_source=beehiiv`,
      })
    );
    expect(status).toBe(200);
    expect(body.url).toBe(ARTICLE);
    expect(body.originalUrl).toBe(TRACKED);
    expect(body.domain).toBe('example.com');

    const row = await env.DB.prepare(
      'SELECT url, original_url, domain FROM saved_articles WHERE user_did = ?'
    )
      .bind(DID)
      .first();
    expect(row).toEqual({ url: ARTICLE, original_url: TRACKED, domain: 'example.com' });

    const list = await call(
      new IncomingRequest('http://localhost/api/saved', {
        headers: { Cookie: `session_id=${SESSION}`, Origin: env.FRONTEND_URL },
      })
    );
    expect(list.body.articles[0]).toMatchObject({ url: ARTICLE, originalUrl: TRACKED });
  });

  it('is already saved when the same link, or another one to the article, comes again', async () => {
    await call(post({ url: TRACKED, rkey: 'aaaaaaaaaaaaa', finalUrl: ARTICLE }));
    // Same link, extraction failed this time (no finalUrl).
    expect((await call(post({ url: TRACKED, rkey: 'bbbbbbbbbbbbb' }))).status).toBe(409);
    // Another newsletter's link to the same article.
    const other = 'https://elink835.www.garbageday.email/ss/c/u001.zzz';
    expect(
      (await call(post({ url: other, rkey: 'ccccccccccccc', finalUrl: ARTICLE }))).status
    ).toBe(409);
    // The article itself.
    expect((await call(post({ url: ARTICLE, rkey: 'ddddddddddddd' }))).status).toBe(409);
  });

  it('finds a save stored under its tracking link before this', async () => {
    await env.DB.prepare(
      `INSERT INTO saved_articles (user_did, rkey, record_uri, url, saved_at, created_at, source)
       VALUES (?, 'eeeeeeeeeeeee', 'at://x/y/eeeeeeeeeeeee', ?, 1, 1, 'url')`
    )
      .bind(DID, TRACKED)
      .run();
    expect(
      (await call(post({ url: TRACKED, rkey: 'fffffffffffff', finalUrl: ARTICLE }))).status
    ).toBe(409);
  });

  it('labels a wrapped link it could not fetch with the article’s site, not the wrapper’s', async () => {
    const gmail = `https://www.google.com/url?q=${encodeURIComponent(ARTICLE)}`;
    const { body } = await call(post({ url: gmail, rkey: 'aaaaaaaaaaaaa', domain: 'google.com' }));
    expect(body.url).toBe(ARTICLE);
    expect(body.domain).toBe('example.com');
  });

  it('keeps a tracker bare when a mail client wrapped it', async () => {
    const wrapped = `https://nam12.safelinks.protection.outlook.com/?url=${encodeURIComponent(TRACKED)}`;
    const { body } = await call(post({ url: wrapped, rkey: 'aaaaaaaaaaaaa', finalUrl: ARTICLE }));
    expect(body.originalUrl).toBe(TRACKED);
    // The bare tracker, fetched or not, is the same save.
    expect((await call(post({ url: TRACKED, rkey: 'bbbbbbbbbbbbb' }))).status).toBe(409);
  });

  it('matches the article saved under another spelling, and says which save it is', async () => {
    const first = await call(post({ url: `${ARTICLE}/`, rkey: 'aaaaaaaaaaaaa' }));
    expect(first.status).toBe(200);
    const again = await call(post({ url: TRACKED, rkey: 'bbbbbbbbbbbbb', finalUrl: ARTICLE }));
    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({ code: 'already_saved', rkey: 'aaaaaaaaaaaaa' });
  });

  it('unwraps a link the extension saves with its text, and upgrades a save through its old link', async () => {
    const gmail = `https://www.google.com/url?q=${encodeURIComponent(ARTICLE)}&sa=D`;
    const first = await call(
      post({ url: gmail, rkey: 'aaaaaaaaaaaaa', updateContent: true, content: '<p>One.</p>' })
    );
    expect(first.body.url).toBe(ARTICLE);
    // The tracking link of a save resolved before, re-saved with better text.
    await call(post({ url: TRACKED, rkey: 'bbbbbbbbbbbbb', finalUrl: `${ARTICLE}-2` }));
    const upgrade = await call(
      post({ url: TRACKED, rkey: 'ccccccccccccc', updateContent: true, content: '<p>Two.</p>' })
    );
    expect(upgrade.body).toMatchObject({ rkey: 'bbbbbbbbbbbbb', updated: true });
  });

  it('reports a tracking link as saved', async () => {
    await call(post({ url: TRACKED, rkey: 'aaaaaaaaaaaaa', finalUrl: ARTICLE }));
    const status = await call(
      new IncomingRequest(`http://localhost/api/saved/status?url=${encodeURIComponent(TRACKED)}`, {
        headers: { Cookie: `session_id=${SESSION}`, Origin: env.FRONTEND_URL },
      })
    );
    expect(status.body).toEqual({ saved: true });
  });

  it('leaves an ordinary link that redirected as it was posted', async () => {
    const { body } = await call(
      post({ url: ARTICLE, rkey: 'aaaaaaaaaaaaa', finalUrl: 'https://example.com/elsewhere' })
    );
    expect(body.url).toBe(ARTICLE);
    expect(body.originalUrl).toBeNull();
  });
});
