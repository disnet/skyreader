import { describe, expect, it } from 'vitest';
import { parsePlace, placePath } from './address';

const at = (href: string) => new URL(href, 'https://canvas.skyreader.app');
const DID = 'did:plc:abc123';

describe('placePath', () => {
  it('names your canvases, shared ones and a card on either', () => {
    expect(placePath({ rkey: '3lxyz' })).toBe('/c/3lxyz');
    expect(placePath({ rkey: '3lxyz', authority: DID })).toBe(`/shared/${DID}/3lxyz`);
    expect(placePath({ rkey: '3lxyz', card: 'k2j3h4' })).toBe('/c/3lxyz?card=k2j3h4');
    expect(placePath({ rkey: '3lxyz', authority: DID, card: 'k2j3h4' })).toBe(`/shared/${DID}/3lxyz?card=k2j3h4`);
  });

  it('reads back what it writes', () => {
    for (const p of [{ rkey: 'a' }, { rkey: '3lxyz', authority: 'did:web:example.com%3A8080' }, { rkey: 'b', card: 'c-1_d' }]) {
      expect(parsePlace(at(placePath(p)))).toEqual(p);
    }
  });
});

describe('parsePlace', () => {
  it('names no place for the bare app or anything else', () => {
    for (const href of ['/', '/?code=x&state=y', '/c', '/c/', '/c/a/b', '/shared/a', `/shared/notadid/r`, '/c/..', '/x/abc', '/c/a%2Fb']) {
      expect(parsePlace(at(href)), href).toBeNull();
    }
  });

  it('keeps opening the old shared links', () => {
    expect(parsePlace(at(`/?shared=${encodeURIComponent(`${DID}/3lxyz`)}`))).toEqual({ authority: DID, rkey: '3lxyz' });
    expect(parsePlace(at(`/?shared=${DID}/3lxyz&card=n1`))).toEqual({ authority: DID, rkey: '3lxyz', card: 'n1' });
    expect(parsePlace(at('/?shared=nonsense'))).toBeNull();
  });

  it('ignores a card that is not an id', () => {
    expect(parsePlace(at('/c/a?card=%3Cscript%3E'))).toEqual({ rkey: 'a' });
    expect(parsePlace(at('/c/a?card='))).toEqual({ rkey: 'a' });
  });
});
