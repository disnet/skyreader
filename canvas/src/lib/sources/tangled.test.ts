import { describe, expect, it } from 'vitest';
import { itemUrl, mergeRepos, summarizeTangled, type TangledRepo } from './tangled';

const ME = 'did:plc:me';

describe('summarizeTangled', () => {
  it('names an old repo by its record key and a newer one by its name field', () => {
    const old = summarizeTangled('sh.tangled.repo', {
      uri: `at://${ME}/sh.tangled.repo/radial`,
      cid: 'c1',
      value: { knot: 'knot1.tangled.sh', repoDid: 'did:plc:repo1', description: 'An orchestrator', topics: ['atproto'], createdAt: '2026-07-30T16:38:13Z' },
    });
    expect(old).toMatchObject({ kind: 'repo', name: 'radial', owner: ME, repoDid: 'did:plc:repo1', description: 'An orchestrator', topics: ['atproto'] });
    const tid = summarizeTangled('sh.tangled.repo', { uri: `at://${ME}/sh.tangled.repo/3mi7ho6swgo22`, cid: 'c2', value: { name: 'loom' } });
    expect(tid).toMatchObject({ name: 'loom', topics: [] });
  });

  it('reads a declaration as a repo named by its key', () => {
    const d = summarizeTangled('org.tangled.repo.declaration', {
      uri: `at://${ME}/org.tangled.repo.declaration/lexicons`,
      cid: 'c3',
      value: { repo: 'did:plc:repo2', createdAt: '2026-12-10T04:11:37.614Z' },
    });
    expect(d).toMatchObject({ kind: 'repo', name: 'lexicons', repoDid: 'did:plc:repo2' });
  });

  it('reads issues and pull requests, with the repo they are on', () => {
    const issue = summarizeTangled('sh.tangled.repo.issue', {
      uri: `at://${ME}/sh.tangled.repo.issue/3ms2b62n3se22`,
      cid: 'c4',
      value: { title: 'ctrl+k is rebound', body: 'Bind cmd+k instead', repo: 'did:plc:core' },
    });
    expect(issue).toMatchObject({ kind: 'issue', title: 'ctrl+k is rebound', repo: 'did:plc:core', author: ME });
    const pull = summarizeTangled('sh.tangled.repo.pull', {
      uri: `at://${ME}/sh.tangled.repo.pull/3mtccsegd4i22`,
      cid: 'c5',
      value: { title: 'Add Roomy', body: '', rounds: [{}, {}], source: { branch: 'feat' }, target: { repo: 'did:plc:repo1', branch: 'main' } },
    });
    expect(pull).toMatchObject({ kind: 'pull', repo: 'did:plc:repo1', sourceBranch: 'feat', targetBranch: 'main', rounds: 2, body: undefined });
  });

  it('keeps only web links as a repo’s website, and reads older pull records', () => {
    const bad = summarizeTangled('sh.tangled.repo', { uri: `at://${ME}/sh.tangled.repo/x`, cid: '', value: { website: 'javascript:alert(1)' } });
    expect(bad).toMatchObject({ website: undefined });
    const old = summarizeTangled('sh.tangled.repo.pull', {
      uri: `at://${ME}/sh.tangled.repo.pull/y`,
      cid: '',
      value: { title: 'Old', targetRepo: `at://${ME}/sh.tangled.repo/radial`, targetBranch: 'main' },
    });
    expect(old).toMatchObject({ repo: `at://${ME}/sh.tangled.repo/radial`, targetBranch: 'main' });
  });

  it('gives an untitled issue a title, and ignores other collections', () => {
    expect(summarizeTangled('sh.tangled.repo.issue', { uri: `at://${ME}/sh.tangled.repo.issue/x`, cid: '', value: {} })).toMatchObject({
      title: 'Untitled issue',
    });
    expect(summarizeTangled('sh.tangled.feed.star', { uri: `at://${ME}/sh.tangled.feed.star/x`, cid: '', value: {} })).toBeNull();
  });
});

describe('mergeRepos', () => {
  const repo = (name: string, repoDid: string | undefined, createdAt: string, uri = `at://${ME}/sh.tangled.repo/${name}`): TangledRepo => ({
    kind: 'repo',
    uri,
    owner: ME,
    name,
    repoDid,
    topics: [],
    createdAt,
  });

  it('lists a repo with both records once, and adds repos only declared', () => {
    const merged = mergeRepos(
      [repo('radial', 'did:plc:a', '2026-07-30'), repo('Loom', undefined, '2026-03-29')],
      [
        repo('radial', 'did:plc:a', '2026-07-30', `at://${ME}/org.tangled.repo.declaration/radial`),
        repo('loom', 'did:plc:b', '2026-03-29', `at://${ME}/org.tangled.repo.declaration/loom`),
        repo('lexicons', 'did:plc:c', '2026-12-10', `at://${ME}/org.tangled.repo.declaration/lexicons`),
      ],
    );
    expect(merged.map((r) => r.uri)).toEqual([
      `at://${ME}/org.tangled.repo.declaration/lexicons`,
      `at://${ME}/sh.tangled.repo/radial`,
      `at://${ME}/sh.tangled.repo/Loom`,
    ]);
  });
});

describe('itemUrl', () => {
  it('links a repo to its page and an issue to its repo’s issues', () => {
    const r = summarizeTangled('sh.tangled.repo', { uri: `at://${ME}/sh.tangled.repo/radial`, cid: '', value: {} })!;
    expect(itemUrl(r)).toBe(`https://tangled.org/${ME}/radial`);
    const i = summarizeTangled('sh.tangled.repo.issue', { uri: `at://${ME}/sh.tangled.repo.issue/x`, cid: '', value: { repo: 'did:plc:core' } })!;
    expect(itemUrl(i)).toBeUndefined();
    expect(itemUrl(i, { owner: 'did:plc:tangled', name: 'core' })).toBe('https://tangled.org/did:plc:tangled/core/issues');
  });
});
