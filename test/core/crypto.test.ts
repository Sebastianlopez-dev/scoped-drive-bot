import { describe, expect, it } from 'vitest';
import { hmacSha256Hex, randomNonce, timingSafeEqual, verifyEd25519 } from '../../src/core/crypto';
import { makeEd25519 } from '../helpers';

describe('timingSafeEqual', () => {
  it('is true for equal strings', () => {
    expect(timingSafeEqual('abc123', 'abc123')).toBe(true);
    expect(timingSafeEqual('', '')).toBe(true);
  });
  it('is false for different content, different length, or prefix', () => {
    expect(timingSafeEqual('abc123', 'abc124')).toBe(false);
    expect(timingSafeEqual('abc', 'abcd')).toBe(false);
    expect(timingSafeEqual('abcd', 'abc')).toBe(false);
    expect(timingSafeEqual('', 'a')).toBe(false);
  });
  it('handles non-ASCII input', () => {
    expect(timingSafeEqual('ñandú', 'ñandú')).toBe(true);
    expect(timingSafeEqual('ñandú', 'nandu')).toBe(false);
  });
});

describe('hmacSha256Hex', () => {
  it('matches RFC 4231 test case 2', async () => {
    expect(await hmacSha256Hex('Jefe', 'what do ya want for nothing?')).toBe(
      '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843',
    );
  });
});

describe('verifyEd25519', () => {
  it('accepts a valid signature', async () => {
    const keys = await makeEd25519();
    const sig = await keys.sign('1700000000{"type":1}');
    expect(await verifyEd25519(keys.publicKeyHex, sig, '1700000000{"type":1}')).toBe(true);
  });
  it('rejects a signature over a different message', async () => {
    const keys = await makeEd25519();
    const sig = await keys.sign('message-a');
    expect(await verifyEd25519(keys.publicKeyHex, sig, 'message-b')).toBe(false);
  });
  it('rejects a signature from another key', async () => {
    const a = await makeEd25519();
    const b = await makeEd25519();
    const sig = await a.sign('m');
    expect(await verifyEd25519(b.publicKeyHex, sig, 'm')).toBe(false);
  });
  it('returns false (never throws) on malformed input', async () => {
    const keys = await makeEd25519();
    const sig = await keys.sign('m');
    expect(await verifyEd25519('zz', sig, 'm')).toBe(false);
    expect(await verifyEd25519(keys.publicKeyHex, 'not-hex', 'm')).toBe(false);
    expect(await verifyEd25519(keys.publicKeyHex, sig.slice(0, 10), 'm')).toBe(false);
    expect(await verifyEd25519('', '', 'm')).toBe(false);
    expect(await verifyEd25519(keys.publicKeyHex.slice(2), sig, 'm')).toBe(false);
  });
});

describe('randomNonce', () => {
  it('is 32 hex chars and differs between calls', () => {
    const a = randomNonce();
    const b = randomNonce();
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(a).not.toBe(b);
  });
});
