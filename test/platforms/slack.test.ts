import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { hmacSha256Hex } from '../../src/core/crypto';
import { resetTokenCache } from '../../src/core/google-auth';
import { REFUSAL_MESSAGE } from '../../src/core/guard';
import worker from '../../src/index';
import type { Env } from '../../src/env';
import {
  FAKE_SECRETS,
  jsonResponse,
  makeCtx,
  makeEnv,
  makeWorkingEnv,
  mockFetch,
  standardBackendRoutes,
  type FetchMock,
  type Route,
} from '../helpers';

const URL_ = 'https://bot.example.workers.dev/slack/events';
const POST_URL = 'https://slack.com/api/chat.postMessage';
const FILES = [{ id: 'h', name: 'handbook.txt', mimeType: 'text/plain', content: 'Vacation limit: 25 days.' }];

const nowSeconds = () => Math.floor(Date.now() / 1000);

/** Builds a request signed exactly as Slack does. */
async function signed(
  payload: unknown,
  opts: { secret?: string; timestamp?: string; headers?: Record<string, string>; rawBody?: string } = {},
): Promise<Request> {
  const rawBody = opts.rawBody ?? JSON.stringify(payload);
  const timestamp = opts.timestamp ?? String(nowSeconds());
  const signature = `v0=${await hmacSha256Hex(opts.secret ?? FAKE_SECRETS.SLACK_SIGNING_SECRET, `v0:${timestamp}:${rawBody}`)}`;
  return new Request(URL_, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-slack-signature': signature,
      'x-slack-request-timestamp': timestamp,
      ...opts.headers,
    },
    body: rawBody,
  });
}

const eventCallback = (event: Record<string, unknown>) => ({ type: 'event_callback', event_id: 'Ev1', event });
const mention = (over: Record<string, unknown> = {}) =>
  eventCallback({ type: 'app_mention', user: 'U1001', channel: 'C1', ts: '111.222', text: '<@UBOT> vacation limit?', ...over });
const dm = (over: Record<string, unknown> = {}) =>
  eventCallback({ type: 'message', channel_type: 'im', user: 'U1001', channel: 'D1', ts: '333.444', text: 'vacation limit?', ...over });

describe('POST /slack/events', () => {
  let mock: FetchMock;
  let env: Env;
  const slackRoute = (responder?: Route['respond']): Route => ({
    match: POST_URL,
    method: 'POST',
    respond: responder ?? (() => jsonResponse({ ok: true })),
  });
  const slackPosts = () => mock.calls.filter((c) => c.url === POST_URL);
  const modelCalls = () => mock.calls.filter((c) => c.url.includes('api.groq.com') || c.url.includes('openrouter.ai'));
  const driveCalls = () => mock.calls.filter((c) => c.url.includes('googleapis.com'));

  beforeEach(async () => {
    resetTokenCache();
    env = await makeWorkingEnv();
  });
  afterEach(() => mock.restore());

  async function send(request: Request, e: Env = env) {
    const { ctx, flush } = makeCtx();
    const response = await worker.fetch(request, e, ctx);
    return { response, flush };
  }

  describe('configuration and verification (S1)', () => {
    it('returns 404 with no outbound call when the signing secret is missing', async () => {
      mock = mockFetch([]);
      const { response } = await send(await signed({ type: 'url_verification', challenge: 'c' }), makeEnv({ SLACK_SIGNING_SECRET: undefined }));
      expect(response.status).toBe(404);
      expect(mock.calls).toHaveLength(0);
    });

    it('returns 404 with no outbound call when the bot token is missing', async () => {
      mock = mockFetch([]);
      const { response } = await send(await signed({ type: 'url_verification', challenge: 'c' }), makeEnv({ SLACK_BOT_TOKEN: undefined }));
      expect(response.status).toBe(404);
      expect(mock.calls).toHaveLength(0);
    });

    it('returns 401 with no outbound call when the signature headers are missing', async () => {
      mock = mockFetch([]);
      const bare = new Request(URL_, { method: 'POST', body: JSON.stringify(mention()) });
      const { response, flush } = await send(bare);
      await flush();
      expect(response.status).toBe(401);
      expect(mock.calls).toHaveLength(0);

      const noTimestamp = await signed(mention());
      noTimestamp.headers.delete('x-slack-request-timestamp');
      expect((await send(noTimestamp)).response.status).toBe(401);
      const noSignature = await signed(mention());
      noSignature.headers.delete('x-slack-signature');
      expect((await send(noSignature)).response.status).toBe(401);
      expect(mock.calls).toHaveLength(0);
    });

    it('returns 401 with no outbound call when the signature is wrong', async () => {
      mock = mockFetch([]);
      for (const request of [
        await signed(mention(), { secret: 'another-secret' }),
        await signed(mention(), { headers: { 'x-slack-signature': 'v0=' + '0'.repeat(64) } }),
        await signed(mention(), { headers: { 'x-slack-signature': 'garbage' } }),
      ]) {
        const { response, flush } = await send(request);
        await flush();
        expect(response.status).toBe(401);
      }
      expect(mock.calls).toHaveLength(0);
    });

    it('returns 401 when the body was altered after signing', async () => {
      mock = mockFetch([]);
      const good = await signed(mention());
      const tampered = new Request(URL_, {
        method: 'POST',
        headers: good.headers,
        body: JSON.stringify(mention({ user: 'U9999' })),
      });
      expect((await send(tampered)).response.status).toBe(401);
      expect(mock.calls).toHaveLength(0);
    });

    it('returns 401 for timestamps more than 300 s from now (past, future, non-numeric)', async () => {
      mock = mockFetch([]);
      for (const timestamp of [String(nowSeconds() - 301), String(nowSeconds() + 301), 'abc', '']) {
        const { response, flush } = await send(await signed(mention(), { timestamp }));
        await flush();
        expect(response.status).toBe(401);
      }
      expect(mock.calls).toHaveLength(0);
    });

    it('accepts a timestamp inside the 300 s window', async () => {
      mock = mockFetch([]);
      const { response } = await send(await signed({ type: 'url_verification', challenge: 'c1' }, { timestamp: String(nowSeconds() - 290) }));
      expect(response.status).toBe(200);
    });

    it('answers url_verification with the challenge as JSON and no outbound call', async () => {
      mock = mockFetch([]);
      const { response } = await send(await signed({ type: 'url_verification', challenge: 'abc123' }));
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain('application/json');
      expect(await response.json()).toEqual({ challenge: 'abc123' });
      expect(mock.calls).toHaveLength(0);
    });

    it('returns 200 and does nothing for a verified retry', async () => {
      mock = mockFetch([]);
      const { response, flush } = await send(await signed(mention(), { headers: { 'x-slack-retry-num': '1', 'x-slack-retry-reason': 'http_timeout' } }));
      await flush();
      expect(response.status).toBe(200);
      expect(mock.calls).toHaveLength(0);
    });

    it('does not honor the retry header on an unverified request', async () => {
      mock = mockFetch([]);
      const { response } = await send(await signed(mention(), { secret: 'bad', headers: { 'x-slack-retry-num': '1' } }));
      expect(response.status).toBe(401);
    });

    it('returns 400 for a verified body that is not JSON, with no outbound call', async () => {
      mock = mockFetch([]);
      const { response } = await send(await signed(null, { rawBody: 'not json' }));
      expect(response.status).toBe(400);
      expect(mock.calls).toHaveLength(0);
    });
  });

  describe('ignored events', () => {
    it.each([
      ['bot message', dm({ bot_id: 'B1' })],
      ['bot mention', mention({ bot_id: 'B1' })],
      ['message with subtype', dm({ subtype: 'message_changed' })],
      ['mention with subtype', mention({ subtype: 'thread_broadcast' })],
      ['empty text', dm({ text: '   ' })],
      ['mention with nothing but the mention', mention({ text: '<@UBOT>' })],
      ['channel message (not a DM)', dm({ channel_type: 'channel' })],
      ['unrelated event type', eventCallback({ type: 'reaction_added', user: 'U1001' })],
      ['event without a user', mention({ user: undefined })],
      ['unrelated payload type', { type: 'app_rate_limited' }],
    ])('returns 200 and makes no call for %s', async (_name, payload) => {
      mock = mockFetch([]);
      const { response, flush } = await send(await signed(payload));
      await flush();
      expect(response.status).toBe(200);
      expect(mock.calls).toHaveLength(0);
    });
  });

  describe('allowlist (S2)', () => {
    it('posts the refusal to a user outside the allowlist with no Drive, model or token call', async () => {
      mock = mockFetch([slackRoute()]);
      const { response, flush } = await send(await signed(mention({ user: 'U9999' })));
      expect(response.status).toBe(200);
      await flush();
      expect(mock.calls).toHaveLength(1);
      const [post] = slackPosts();
      expect(post!.headers.authorization).toBe(`Bearer ${FAKE_SECRETS.SLACK_BOT_TOKEN}`);
      expect(post!.json()).toEqual({ channel: 'C1', text: REFUSAL_MESSAGE, thread_ts: '111.222' });
      expect(driveCalls()).toHaveLength(0);
      expect(modelCalls()).toHaveLength(0);
    });

    it('refuses a DM from a user outside the allowlist in the same channel', async () => {
      mock = mockFetch([slackRoute()]);
      const { flush } = await send(await signed(dm({ user: 'U9999' })));
      await flush();
      expect(mock.calls).toHaveLength(1);
      expect(slackPosts()[0]!.json()).toEqual({ channel: 'D1', text: REFUSAL_MESSAGE });
    });

    it('denies everyone when the allowlist is empty', async () => {
      mock = mockFetch([slackRoute()]);
      const { flush } = await send(await signed(mention()), await makeWorkingEnv({ SLACK_ALLOWED_USER_IDS: '' }));
      await flush();
      expect(slackPosts()[0]!.json<{ text: string }>().text).toBe(REFUSAL_MESSAGE);
      expect(driveCalls()).toHaveLength(0);
      expect(modelCalls()).toHaveLength(0);
    });
  });

  describe('answers', () => {
    it('answers an allowed mention in the thread, returns 200 first, strips the mention from the question', async () => {
      mock = mockFetch([slackRoute(), ...standardBackendRoutes({ files: FILES, answer: 'The limit is 25 days (handbook.txt).' })]);
      const { response, flush } = await send(await signed(mention()));
      expect(response.status).toBe(200);
      expect(slackPosts()).toHaveLength(0); // work happens in waitUntil
      await flush();

      expect(slackPosts()).toHaveLength(1);
      const [post] = slackPosts();
      expect(post!.headers.authorization).toBe(`Bearer ${FAKE_SECRETS.SLACK_BOT_TOKEN}`);
      expect(post!.headers['content-type']).toContain('application/json');
      expect(post!.json()).toEqual({ channel: 'C1', text: 'The limit is 25 days (handbook.txt).', thread_ts: '111.222' });

      const [model] = modelCalls();
      expect(model!.body).toContain('vacation limit?');
      expect(model!.body).not.toContain('<@UBOT>');
      expect(model!.body).not.toContain('UBOT');
    });

    it('replies in the existing thread when the mention is inside one', async () => {
      mock = mockFetch([slackRoute(), ...standardBackendRoutes({ files: FILES })]);
      const { flush } = await send(await signed(mention({ thread_ts: '100.000' })));
      await flush();
      expect(slackPosts()[0]!.json<{ thread_ts: string }>().thread_ts).toBe('100.000');
    });

    it('answers a direct message in the channel without a thread', async () => {
      mock = mockFetch([slackRoute(), ...standardBackendRoutes({ files: FILES, answer: 'DM answer' })]);
      const { response, flush } = await send(await signed(dm()));
      expect(response.status).toBe(200);
      await flush();
      expect(slackPosts()).toHaveLength(1);
      expect(slackPosts()[0]!.json()).toEqual({ channel: 'D1', text: 'DM answer' });
      expect(modelCalls()[0]!.body).toContain('vacation limit?');
    });

    it('neutralizes broadcast mentions in the model answer', async () => {
      const answer = 'Hi <!channel> <!here> <!everyone> <!subteam^S123|@oncall> <!channel|channel> done';
      mock = mockFetch([slackRoute(), ...standardBackendRoutes({ files: FILES, answer })]);
      const { flush } = await send(await signed(mention()));
      await flush();
      const { text } = slackPosts()[0]!.json<{ text: string }>();
      expect(text).not.toMatch(/<!/);
      expect(text).toContain('done');
    });

    it('redacts secrets that appear in the model answer', async () => {
      const answer = `token is ${FAKE_SECRETS.SLACK_BOT_TOKEN} and key ${FAKE_SECRETS.GROQ_API_KEY}`;
      mock = mockFetch([slackRoute(), ...standardBackendRoutes({ files: FILES, answer })]);
      const { flush } = await send(await signed(mention()));
      await flush();
      const { text } = slackPosts()[0]!.json<{ text: string }>();
      expect(text).not.toContain(FAKE_SECRETS.SLACK_BOT_TOKEN);
      expect(text).not.toContain(FAKE_SECRETS.GROQ_API_KEY);
      expect(text).toContain('[redacted]');
    });

    it('truncates a very long answer with a marker', async () => {
      mock = mockFetch([slackRoute(), ...standardBackendRoutes({ files: FILES, answer: 'a'.repeat(10_000) })]);
      const { flush } = await send(await signed(mention()));
      await flush();
      const { text } = slackPosts()[0]!.json<{ text: string }>();
      expect(text.length).toBeLessThanOrEqual(4000);
      expect(text.length).toBeGreaterThan(3000);
      expect(text).toMatch(/truncated/i);
    });

    it('does not truncate an answer that fits', async () => {
      mock = mockFetch([slackRoute(), ...standardBackendRoutes({ files: FILES, answer: 'short answer' })]);
      const { flush } = await send(await signed(mention()));
      await flush();
      expect(slackPosts()[0]!.json<{ text: string }>().text).toBe('short answer');
    });

    it('posts a fixed generic error without error text when answering fails', async () => {
      mock = mockFetch([
        slackRoute(),
        { match: 'googleapis.com/drive/v3/files?', respond: () => new Response('secret-internal-detail', { status: 500 }) },
        ...standardBackendRoutes({ files: FILES }),
      ]);
      const { response, flush } = await send(await signed(mention()));
      expect(response.status).toBe(200);
      await flush();
      expect(slackPosts()).toHaveLength(1);
      const body = slackPosts()[0]!.json<{ channel: string; text: string; thread_ts: string }>();
      expect(body.channel).toBe('C1');
      expect(body.thread_ts).toBe('111.222');
      expect(body.text).toMatch(/something went wrong/i);
      expect(body.text).not.toContain('secret-internal-detail');
      expect(body.text).not.toContain('500');
    });

    it('does not throw when Slack answers 200 with ok:false', async () => {
      mock = mockFetch([slackRoute(() => jsonResponse({ ok: false, error: 'channel_not_found' })), ...standardBackendRoutes({ files: FILES })]);
      const { response, flush } = await send(await signed(mention()));
      expect(response.status).toBe(200);
      await expect(flush()).resolves.toBeUndefined();
      expect(slackPosts()).toHaveLength(1);
    });

    it('does not throw when the Slack call itself fails', async () => {
      mock = mockFetch([slackRoute(() => { throw new Error('network down'); }), ...standardBackendRoutes({ files: FILES })]);
      const { response, flush } = await send(await signed(mention()));
      expect(response.status).toBe(200);
      await expect(flush()).resolves.toBeUndefined();
    });
  });
});
