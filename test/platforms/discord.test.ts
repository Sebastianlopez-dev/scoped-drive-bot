import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../../src/index';
import { REFUSAL_MESSAGE } from '../../src/core/guard';
import { resetTokenCache } from '../../src/core/google-auth';
import {
  FAKE_SECRETS,
  jsonResponse,
  makeCtx,
  makeEd25519,
  makeWorkingEnv,
  mockFetch,
  standardBackendRoutes,
  type FetchMock,
  type TestEd25519,
} from '../helpers';
import type { Env } from '../../src/env';

const APP_ID = '900000000000000001';
const TOKEN = 'interaction-token-abc';
const ORIGINAL_URL = `https://discord.com/api/v10/webhooks/${APP_ID}/${TOKEN}/messages/@original`;
const URL_ = 'https://bot.example.workers.dev/discord/interactions';
const FILE = { id: 'h', name: 'handbook.txt', mimeType: 'text/plain', content: 'Vacation limit: 25 days.' };

const askBody = (userShape: 'guild' | 'dm', userId: string, question: unknown = 'vacation limit?') => ({
  type: 2,
  token: TOKEN,
  data: { name: 'ask', type: 1, options: [{ name: 'question', type: 3, value: question }] },
  ...(userShape === 'guild' ? { member: { user: { id: userId } } } : { user: { id: userId } }),
});

describe('POST /discord/interactions', () => {
  let signer: TestEd25519;
  let env: Env;
  let mock: FetchMock;

  beforeEach(async () => {
    resetTokenCache();
    signer = await makeEd25519();
    env = await makeWorkingEnv({ DISCORD_PUBLIC_KEY: signer.publicKeyHex });
  });
  afterEach(() => mock.restore());

  async function signed(payload: unknown, timestamp = '1766900000'): Promise<Request> {
    const raw = JSON.stringify(payload);
    return new Request(URL_, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-signature-ed25519': await signer.sign(timestamp + raw),
        'x-signature-timestamp': timestamp,
      },
      body: raw,
    });
  }

  const backend = (answer?: string) =>
    mockFetch([
      { match: 'discord.com/api/v10/webhooks/', method: 'PATCH', respond: () => jsonResponse({ id: '1' }) },
      ...standardBackendRoutes({ files: [FILE], answer }),
    ]);
  const patches = () => mock.calls.filter((c) => c.url.includes('discord.com'));
  const backendCalls = () => mock.calls.filter((c) => c.url.includes('googleapis.com') || c.url.includes('api.groq.com'));

  describe('configuration and signature (S1)', () => {
    it('returns 404 with no outbound call when DISCORD_PUBLIC_KEY is missing', async () => {
      mock = backend();
      const { ctx, flush } = makeCtx();
      const res = await worker.fetch(await signed({ type: 1 }), { ...env, DISCORD_PUBLIC_KEY: undefined }, ctx);
      await flush();
      expect(res.status).toBe(404);
      expect(mock.calls).toHaveLength(0);
    });

    it('returns 404 with no outbound call when DISCORD_APPLICATION_ID is missing', async () => {
      mock = backend();
      const { ctx, flush } = makeCtx();
      const res = await worker.fetch(await signed({ type: 1 }), { ...env, DISCORD_APPLICATION_ID: undefined }, ctx);
      await flush();
      expect(res.status).toBe(404);
      expect(mock.calls).toHaveLength(0);
    });

    it('returns 401 "invalid request signature" without signature headers', async () => {
      mock = backend();
      const { ctx, flush } = makeCtx();
      const res = await worker.fetch(new Request(URL_, { method: 'POST', body: JSON.stringify({ type: 1 }) }), env, ctx);
      await flush();
      expect(res.status).toBe(401);
      expect(await res.text()).toBe('invalid request signature');
      expect(mock.calls).toHaveLength(0);
    });

    it('returns 401 for a signature made with another key', async () => {
      mock = backend();
      const other = await makeEd25519();
      const raw = JSON.stringify(askBody('guild', '2001'));
      const request = new Request(URL_, {
        method: 'POST',
        headers: { 'x-signature-ed25519': await other.sign('1766900000' + raw), 'x-signature-timestamp': '1766900000' },
        body: raw,
      });
      const { ctx, flush } = makeCtx();
      const res = await worker.fetch(request, env, ctx);
      await flush();
      expect(res.status).toBe(401);
      expect(await res.text()).toBe('invalid request signature');
      expect(mock.calls).toHaveLength(0);
    });

    it('returns 401 when the body is tampered with after signing', async () => {
      mock = backend();
      const signedRaw = JSON.stringify(askBody('guild', '9999'));
      const tampered = JSON.stringify(askBody('guild', '2001'));
      const request = new Request(URL_, {
        method: 'POST',
        headers: {
          'x-signature-ed25519': await signer.sign('1766900000' + signedRaw),
          'x-signature-timestamp': '1766900000',
        },
        body: tampered,
      });
      const { ctx, flush } = makeCtx();
      const res = await worker.fetch(request, env, ctx);
      await flush();
      expect(res.status).toBe(401);
      expect(await res.text()).toBe('invalid request signature');
      expect(mock.calls).toHaveLength(0);
    });

    it('returns 401 when the timestamp header differs from the signed one', async () => {
      mock = backend();
      const raw = JSON.stringify({ type: 1 });
      const request = new Request(URL_, {
        method: 'POST',
        headers: { 'x-signature-ed25519': await signer.sign('1766900000' + raw), 'x-signature-timestamp': '1766900001' },
        body: raw,
      });
      const { ctx } = makeCtx();
      const res = await worker.fetch(request, env, ctx);
      expect(res.status).toBe(401);
      expect(mock.calls).toHaveLength(0);
    });

    it('answers a PING with {"type":1}', async () => {
      mock = backend();
      const { ctx, flush } = makeCtx();
      const res = await worker.fetch(await signed({ type: 1 }), env, ctx);
      await flush();
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ type: 1 });
      expect(mock.calls).toHaveLength(0);
    });

    it('answers an unknown command with an ephemeral "unsupported" message', async () => {
      mock = backend();
      const { ctx, flush } = makeCtx();
      const payload = { type: 2, token: TOKEN, data: { name: 'other', options: [] }, member: { user: { id: '2001' } } };
      const res = await worker.fetch(await signed(payload), env, ctx);
      await flush();
      expect(res.status).toBe(200);
      const body = (await res.json()) as { type: number; data: { content: string; flags: number } };
      expect(body.type).toBe(4);
      expect(body.data.flags).toBe(64);
      expect(body.data.content).toMatch(/unsupported/i);
      expect(mock.calls).toHaveLength(0);
    });

    it('treats /ask without a string question as unsupported', async () => {
      mock = backend();
      const { ctx, flush } = makeCtx();
      const res = await worker.fetch(await signed(askBody('guild', '2001', 42)), env, ctx);
      await flush();
      const body = (await res.json()) as { type: number; data: { flags: number } };
      expect(body.type).toBe(4);
      expect(body.data.flags).toBe(64);
      expect(mock.calls).toHaveLength(0);
    });
  });

  describe('allowlist (S2)', () => {
    it.each([
      ['guild member', 'guild' as const],
      ['direct message', 'dm' as const],
    ])('refuses an unlisted user (%s) ephemerally with no outbound call', async (_label, shape) => {
      mock = backend();
      const { ctx, flush } = makeCtx();
      const res = await worker.fetch(await signed(askBody(shape, '777')), env, ctx);
      await flush();
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ type: 4, data: { content: REFUSAL_MESSAGE, flags: 64 } });
      expect(mock.calls).toHaveLength(0);
    });

    it('refuses everybody when the allowlist is empty', async () => {
      mock = backend();
      const { ctx, flush } = makeCtx();
      const res = await worker.fetch(await signed(askBody('guild', '2001')), { ...env, DISCORD_ALLOWED_USER_IDS: '' }, ctx);
      await flush();
      expect(await res.json()).toEqual({ type: 4, data: { content: REFUSAL_MESSAGE, flags: 64 } });
      expect(mock.calls).toHaveLength(0);
    });
  });

  describe('answering (S1)', () => {
    it.each([
      ['guild member', 'guild' as const],
      ['direct message', 'dm' as const],
    ])('defers, then edits the original reply with the model answer (%s)', async (_label, shape) => {
      mock = backend('The limit is 25 days (handbook.txt).');
      const { ctx, flush } = makeCtx();
      const res = await worker.fetch(await signed(askBody(shape, '2001')), env, ctx);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ type: 5 });
      await flush();

      expect(patches()).toHaveLength(1);
      const [patch] = patches();
      expect(patch!.method).toBe('PATCH');
      expect(patch!.url).toBe(ORIGINAL_URL);
      expect(patch!.headers['content-type']).toContain('application/json');
      expect(patch!.json()).toEqual({
        content: 'The limit is 25 days (handbook.txt).',
        allowed_mentions: { parse: [] },
      });
      expect(backendCalls().some((c) => c.url.includes('googleapis.com/drive'))).toBe(true);
      expect(backendCalls().some((c) => c.url.includes('api.groq.com'))).toBe(true);
    });

    it('never lets model output ping @everyone, roles or users', async () => {
      mock = backend('Hello @everyone <@&123> <@456>');
      const { ctx, flush } = makeCtx();
      await worker.fetch(await signed(askBody('guild', '2001')), env, ctx);
      await flush();
      expect(patches()[0]!.json<{ allowed_mentions: { parse: string[] } }>().allowed_mentions).toEqual({ parse: [] });
    });

    it('redacts secret values from the answer', async () => {
      mock = backend(`The token is ${FAKE_SECRETS.DISCORD_BOT_TOKEN} and key ${FAKE_SECRETS.GROQ_API_KEY}.`);
      const { ctx, flush } = makeCtx();
      await worker.fetch(await signed(askBody('guild', '2001')), env, ctx);
      await flush();
      const body = patches()[0]!.body;
      expect(body).not.toContain(FAKE_SECRETS.DISCORD_BOT_TOKEN);
      expect(body).not.toContain(FAKE_SECRETS.GROQ_API_KEY);
      expect(body).toContain('[redacted]');
    });

    it('truncates an answer longer than 2000 characters with a marker', async () => {
      mock = backend('a'.repeat(5000));
      const { ctx, flush } = makeCtx();
      await worker.fetch(await signed(askBody('guild', '2001')), env, ctx);
      await flush();
      const content = patches()[0]!.json<{ content: string }>().content;
      expect(content.length).toBeLessThanOrEqual(2000);
      expect(content.startsWith('aaaa')).toBe(true);
      expect(content).toMatch(/truncated/i);
    });

    it('does not truncate an answer of exactly 2000 characters', async () => {
      mock = backend('b'.repeat(2000));
      const { ctx, flush } = makeCtx();
      await worker.fetch(await signed(askBody('guild', '2001')), env, ctx);
      await flush();
      expect(patches()[0]!.json<{ content: string }>().content).toBe('b'.repeat(2000));
    });

    it('edits the reply with a generic error when answering fails, without error details', async () => {
      mock = mockFetch([
        { match: 'discord.com/api/v10/webhooks/', method: 'PATCH', respond: () => jsonResponse({ id: '1' }) },
        { match: 'oauth2.googleapis.com/token', respond: () => new Response('secret-detail-from-google', { status: 500 }) },
      ]);
      const { ctx, flush } = makeCtx();
      const res = await worker.fetch(await signed(askBody('guild', '2001')), env, ctx);
      expect(await res.json()).toEqual({ type: 5 });
      await flush();
      expect(patches()).toHaveLength(1);
      const patch = patches()[0]!;
      expect(patch.url).toBe(ORIGINAL_URL);
      const body = patch.json<{ content: string; allowed_mentions: { parse: string[] } }>();
      expect(body.content).toMatch(/something went wrong/i);
      expect(body.content).not.toContain('secret-detail-from-google');
      expect(body.allowed_mentions).toEqual({ parse: [] });
    });
  });
  describe('signature header shapes (native review)', () => {
    const attempt = async (headers: Record<string, string>, e: Env = env) => {
      mock = backend();
      const { ctx, flush } = makeCtx();
      const res = await worker.fetch(
        new Request(URL_, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ type: 1 }) }),
        e,
        ctx,
      );
      await flush();
      return res;
    };

    it.each([
      ['a non-hex signature', 'zz'.repeat(64)],
      ['an odd-length hex signature', 'a'.repeat(127)],
      ['a signature that is too short', 'ab'.repeat(32)],
      ['a signature that is too long', 'ab'.repeat(65)],
      ['an empty signature', ''],
    ])('returns 401, not 500, for %s', async (_label, signature) => {
      const res = await attempt({ 'x-signature-ed25519': signature, 'x-signature-timestamp': '1766900000' });
      expect(res.status).toBe(401);
      expect(await res.text()).toBe('invalid request signature');
      expect(mock.calls).toHaveLength(0);
    });

    it.each([
      ['a non-hex public key', 'zz'.repeat(32)],
      ['a public key of the wrong length', 'ab'.repeat(16)],
      ['an odd-length public key', 'a'.repeat(63)],
    ])('returns 401, not 500, for %s', async (_label, publicKey) => {
      const raw = JSON.stringify({ type: 1 });
      const res = await attempt(
        { 'x-signature-ed25519': await signer.sign('1766900000' + raw), 'x-signature-timestamp': '1766900000' },
        { ...env, DISCORD_PUBLIC_KEY: publicKey },
      );
      expect(res.status).toBe(401);
      expect(await res.text()).toBe('invalid request signature');
      expect(mock.calls).toHaveLength(0);
    });
  });

  describe('edit failures, empty answers and logging (native review)', () => {
    let warn: ReturnType<typeof vi.spyOn>;
    beforeEach(() => {
      warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    });
    afterEach(() => vi.restoreAllMocks());
    const logged = () => warn.mock.calls.map((args: unknown[]) => args.map(String).join(' ')).join('\n');
    const run = async (routes: Parameters<typeof mockFetch>[0]) => {
      mock = mockFetch(routes);
      const { ctx, flush } = makeCtx();
      const res = await worker.fetch(await signed(askBody('guild', '2001')), env, ctx);
      expect(await res.json()).toEqual({ type: 5 });
      await expect(flush()).resolves.toBeUndefined();
    };

    it('logs only the status when the PATCH answers non-2xx, and does not throw', async () => {
      await run([
        { match: 'discord.com/api/v10/webhooks/', method: 'PATCH', respond: () => new Response('interaction-token-abc leaked body', { status: 404 }) },
        ...standardBackendRoutes({ files: [FILE], answer: 'Vacation answer' }),
      ]);
      expect(patches()).toHaveLength(1);
      expect(logged()).toContain('discord edit failed: status=404');
      for (const secret of [TOKEN, 'leaked body', 'Vacation answer', 'vacation limit', APP_ID, FAKE_SECRETS.DISCORD_BOT_TOKEN]) {
        expect(logged()).not.toContain(secret);
      }
    });

    it('logs only the error class when the PATCH itself throws', async () => {
      await run([
        { match: 'discord.com/api/v10/webhooks/', method: 'PATCH', respond: () => Promise.reject(new TypeError('connect failed ' + ORIGINAL_URL)) },
        ...standardBackendRoutes({ files: [FILE], answer: 'Vacation answer' }),
      ]);
      expect(logged()).toContain('discord edit failed: error=TypeError');
      expect(logged()).not.toContain(TOKEN);
      expect(logged()).not.toContain('connect failed');
    });

    it('logs only the error class when answering fails', async () => {
      await run([
        { match: 'discord.com/api/v10/webhooks/', method: 'PATCH', respond: () => jsonResponse({ id: '1' }) },
        { match: 'googleapis.com/drive/v3/files?', respond: () => new Response('secret-detail', { status: 500 }) },
        ...standardBackendRoutes({ files: [FILE] }),
      ]);
      expect(logged()).toMatch(/answer failed: error=Error$/m);
      for (const secret of ['secret-detail', 'Drive search failed', 'vacation limit', TOKEN, 'googleapis.com']) {
        expect(logged()).not.toContain(secret);
      }
    });

    it('sends a fixed fallback instead of empty content when the answer is blank', async () => {
      await run([
        { match: 'discord.com/api/v10/webhooks/', method: 'PATCH', respond: () => jsonResponse({ id: '1' }) },
        ...standardBackendRoutes({ files: [FILE], answer: '\u200b\u200b' }),
      ]);
      const content = patches()[0]!.json<{ content: string }>().content;
      expect(content).not.toBe('');
      expect(content).toMatch(/empty answer/i);
    });

    it('logs nothing on a normal answer', async () => {
      await run([
        { match: 'discord.com/api/v10/webhooks/', method: 'PATCH', respond: () => jsonResponse({ id: '1' }) },
        ...standardBackendRoutes({ files: [FILE], answer: 'fine' }),
      ]);
      expect(patches()[0]!.json<{ content: string }>().content).toBe('fine');
      expect(warn).not.toHaveBeenCalled();
    });
  });
});
