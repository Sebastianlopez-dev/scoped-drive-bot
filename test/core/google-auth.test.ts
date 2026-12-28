import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAccessToken, resetTokenCache } from '../../src/core/google-auth';
import { getSharedServiceAccount, jsonResponse, makeEnv, makeWorkingEnv, mockFetch, type FetchMock } from '../helpers';

const b64urlToBytes = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const b64urlJson = (s: string) => JSON.parse(new TextDecoder().decode(b64urlToBytes(s)));

describe('getAccessToken', () => {
  let mock: FetchMock;
  let expiresIn = 3600;

  beforeEach(() => {
    resetTokenCache();
    expiresIn = 3600;
    mock = mockFetch([
      {
        match: 'oauth2.googleapis.com/token',
        respond: () => jsonResponse({ access_token: 'tok-' + Math.random(), expires_in: expiresIn }),
      },
    ]);
  });
  afterEach(() => {
    vi.useRealTimers();
    mock.restore();
  });

  it('posts a signed RS256 JWT with the drive.readonly scope', async () => {
    const env = await makeWorkingEnv();
    const sa = await getSharedServiceAccount();
    const token = await getAccessToken(env);

    expect(token).toMatch(/^tok-/);
    expect(mock.calls).toHaveLength(1);
    const call = mock.calls[0]!;
    expect(call.url).toBe('https://oauth2.googleapis.com/token');
    expect(call.method).toBe('POST');
    expect(call.headers['content-type']).toContain('application/x-www-form-urlencoded');

    const form = new URLSearchParams(call.body);
    expect(form.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer');
    const [h, c, s] = form.get('assertion')!.split('.');
    expect(b64urlJson(h!)).toEqual({ alg: 'RS256', typ: 'JWT' });
    const claims = b64urlJson(c!);
    expect(claims.iss).toBe(sa.clientEmail);
    expect(claims.scope).toBe('https://www.googleapis.com/auth/drive.readonly');
    expect(claims.aud).toBe('https://oauth2.googleapis.com/token');
    expect(claims.exp - claims.iat).toBeLessThanOrEqual(3600);
    expect(Math.abs(claims.iat - Date.now() / 1000)).toBeLessThan(60);

    const valid = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      sa.publicKey,
      b64urlToBytes(s!),
      new TextEncoder().encode(h + '.' + c),
    );
    expect(valid).toBe(true);
  });

  it('caches the token: second call makes no token request', async () => {
    const env = await makeWorkingEnv();
    const a = await getAccessToken(env);
    const b = await getAccessToken(env);
    expect(b).toBe(a);
    expect(mock.calls).toHaveLength(1);
  });

  it('refreshes once the token is within 60 s of expiry', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const env = await makeWorkingEnv();
    const a = await getAccessToken(env);

    vi.setSystemTime(new Date('2026-01-01T00:58:00Z')); // 3480 s: still > 60 s left
    expect(await getAccessToken(env)).toBe(a);
    expect(mock.calls).toHaveLength(1);

    vi.setSystemTime(new Date('2026-01-01T00:59:10Z')); // 3550 s: < 60 s left
    const b = await getAccessToken(env);
    expect(b).not.toBe(a);
    expect(mock.calls).toHaveLength(2);
  });

  it('resetTokenCache forces a new request', async () => {
    const env = await makeWorkingEnv();
    await getAccessToken(env);
    resetTokenCache();
    await getAccessToken(env);
    expect(mock.calls).toHaveLength(2);
  });

  it('throws a generic error on token endpoint failure, without leaking the key', async () => {
    mock.restore();
    mock = mockFetch([{ match: 'oauth2.googleapis.com/token', respond: () => jsonResponse({ error: 'invalid_grant' }, 400) }]);
    const env = await makeWorkingEnv();
    const sa = await getSharedServiceAccount();
    const error = await getAccessToken(env).then(
      () => undefined,
      (e: Error) => e,
    );
    expect(error).toBeInstanceOf(Error);
    expect(error!.message).toContain('400');
    expect(error!.message).not.toContain(sa.privateKeyPem);
  });

  it('throws on a malformed service account without any network call', async () => {
    const bad = makeEnv({ GOOGLE_SERVICE_ACCOUNT_JSON: 'not json' });
    await expect(getAccessToken(bad)).rejects.toThrow(/service account/i);
    const noKey = makeEnv({ GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify({ client_email: 'a@b.c' }) });
    await expect(getAccessToken(noKey)).rejects.toThrow(/service account/i);
    expect(mock.calls).toHaveLength(0);
  });
});
