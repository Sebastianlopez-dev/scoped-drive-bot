import { afterEach, describe, expect, it, vi } from 'vitest';
import { REFUSAL_MESSAGE } from '../../src/core/guard';
import { NO_DOCUMENTS_MESSAGE } from '../../src/core/answer';
import type { Env } from '../../src/env';
import worker from '../../src/index';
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

const SECRET = FAKE_SECRETS.TELEGRAM_WEBHOOK_SECRET;
const SEND_URL = `https://api.telegram.org/bot${FAKE_SECRETS.TELEGRAM_BOT_TOKEN}/sendMessage`;
const DOC = { id: 'doc1', name: 'notes.txt', mimeType: 'text/plain', content: 'The office opens at 9.' };

const telegramRoute: Route = { match: 'api.telegram.org', respond: () => jsonResponse({ ok: true }) };

function update(text: string | undefined, userId = 1001, chatId = 555, messageId = 77) {
  return {
    update_id: 1,
    message: { message_id: messageId, from: { id: userId }, chat: { id: chatId }, ...(text === undefined ? {} : { text }) },
  };
}

function post(body: unknown, headers: Record<string, string> = { 'X-Telegram-Bot-Api-Secret-Token': SECRET }) {
  return new Request('https://bot.example/telegram', {
    method: 'POST',
    headers,
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

const sendCalls = (mock: FetchMock) => mock.calls.filter((c) => c.url.includes('api.telegram.org'));
const sentBody = (mock: FetchMock) =>
  sendCalls(mock)[0]!.json<{ chat_id: number; text: string; reply_to_message_id?: number; reply_parameters?: { message_id: number } }>();

describe('telegram adapter', () => {
  let mock: FetchMock;
  afterEach(() => mock.restore());

  it('returns 404 not configured without token or webhook secret, with no outbound call', async () => {
    mock = mockFetch([]);
    for (const env of [
      makeEnv({ TELEGRAM_BOT_TOKEN: undefined }),
      makeEnv({ TELEGRAM_WEBHOOK_SECRET: undefined }),
    ]) {
      const { ctx, flush } = makeCtx();
      const res = await worker.fetch(post(update('hi')), env, ctx);
      await flush();
      expect(res.status).toBe(404);
      expect(await res.text()).toBe('not configured');
    }
    expect(mock.calls).toEqual([]);
  });

  it('returns 401 when the secret header is missing, with no outbound call', async () => {
    mock = mockFetch([]);
    const { ctx, flush } = makeCtx();
    const res = await worker.fetch(post(update('hi'), {}), makeEnv(), ctx);
    await flush();
    expect(res.status).toBe(401);
    expect(mock.calls).toEqual([]);
  });

  it('returns 401 when the secret header is wrong, with no outbound call', async () => {
    mock = mockFetch([]);
    const { ctx, flush } = makeCtx();
    const res = await worker.fetch(post(update('hi'), { 'X-Telegram-Bot-Api-Secret-Token': SECRET + 'x' }), makeEnv(), ctx);
    await flush();
    expect(res.status).toBe(401);
    expect(mock.calls).toEqual([]);
  });

  it('returns 400 for malformed JSON after verification, with no outbound call', async () => {
    mock = mockFetch([]);
    const { ctx, flush } = makeCtx();
    const res = await worker.fetch(post('{not json'), makeEnv(), ctx);
    await flush();
    expect(res.status).toBe(400);
    expect(mock.calls).toEqual([]);
  });

  it('acknowledges non-text updates with 200 and does nothing else', async () => {
    mock = mockFetch([]);
    const bodies = [
      { update_id: 2, edited_message: { message_id: 1, from: { id: 1001 }, chat: { id: 555 }, text: 'hi' } },
      update(undefined),
      { update_id: 3, callback_query: { id: 'x' } },
    ];
    for (const body of bodies) {
      const { ctx, flush } = makeCtx();
      const res = await worker.fetch(post(body), makeEnv(), ctx);
      await flush();
      expect(res.status).toBe(200);
    }
    expect(mock.calls).toEqual([]);
  });

  it('refuses a verified user outside the allowlist with no Drive, model or token call', async () => {
    mock = mockFetch([telegramRoute]);
    const { ctx, flush } = makeCtx();
    const res = await worker.fetch(post(update('what is in the docs?', 9999)), await makeWorkingEnv(), ctx);
    await flush();
    expect(res.status).toBe(200);
    expect(mock.calls.map((c) => c.url)).toEqual([SEND_URL]);
    expect(sentBody(mock).chat_id).toBe(555);
    expect(sentBody(mock).text).toBe(REFUSAL_MESSAGE);
  });

  it('refuses everyone when the allowlist is empty', async () => {
    mock = mockFetch([telegramRoute]);
    const { ctx, flush } = makeCtx();
    const env = await makeWorkingEnv({ TELEGRAM_ALLOWED_USER_IDS: '' });
    const res = await worker.fetch(post(update('hello', 1001)), env, ctx);
    await flush();
    expect(res.status).toBe(200);
    expect(mock.calls.map((c) => c.url)).toEqual([SEND_URL]);
    expect(sentBody(mock).text).toBe(REFUSAL_MESSAGE);
  });

  it('answers /start and /help with a fixed help text for allowed users, without Drive or model', async () => {
    mock = mockFetch([telegramRoute]);
    const texts: string[] = [];
    for (const command of ['/start', '/help', '/start@my_bot']) {
      const { ctx, flush } = makeCtx();
      const res = await worker.fetch(post(update(command)), await makeWorkingEnv(), ctx);
      await flush();
      expect(res.status).toBe(200);
    }
    expect(mock.calls.map((c) => c.url)).toEqual([SEND_URL, SEND_URL, SEND_URL]);
    for (const call of sendCalls(mock)) texts.push(call.json<{ text: string }>().text);
    expect(new Set(texts).size).toBe(1);
    expect(texts[0]).toMatch(/question/i);
    expect(texts[0]).not.toBe(REFUSAL_MESSAGE);
  });

  it('does not show help to users outside the allowlist', async () => {
    mock = mockFetch([telegramRoute]);
    const { ctx, flush } = makeCtx();
    await worker.fetch(post(update('/start', 9999)), makeEnv(), ctx);
    await flush();
    expect(sentBody(mock).text).toBe(REFUSAL_MESSAGE);
  });

  it('returns 200 at once, then sends exactly one answer to the right chat after flush', async () => {
    mock = mockFetch([telegramRoute, ...standardBackendRoutes({ files: [DOC], answer: 'It opens at 9 (notes.txt).' })]);
    const { ctx, flush, promises } = makeCtx();
    const res = await worker.fetch(post(update('when does the office open?', 1002, 4242, 88)), await makeWorkingEnv(), ctx);
    expect(res.status).toBe(200);
    expect(promises.length).toBe(1);
    await flush();

    const sends = sendCalls(mock);
    expect(sends).toHaveLength(1);
    expect(sends[0]!.method).toBe('POST');
    expect(sends[0]!.url).toBe(SEND_URL);
    const body = sentBody(mock);
    expect(body.chat_id).toBe(4242);
    expect(body.text).toBe('It opens at 9 (notes.txt).');
    expect(body.reply_to_message_id ?? body.reply_parameters?.message_id).toBe(88);
    expect(mock.calls.some((c) => c.url.includes('googleapis.com/drive/v3/files'))).toBe(true);
    expect(mock.calls.some((c) => c.url.includes('api.groq.com'))).toBe(true);
  });

  it('sends the no-documents message when Drive has nothing matching', async () => {
    mock = mockFetch([telegramRoute, ...standardBackendRoutes({ files: [] })]);
    const { ctx, flush } = makeCtx();
    const res = await worker.fetch(post(update('anything about unicorns?')), await makeWorkingEnv(), ctx);
    await flush();
    expect(res.status).toBe(200);
    expect(sentBody(mock).text).toBe(NO_DOCUMENTS_MESSAGE);
  });

  it('redacts secret values from the model answer before sending', async () => {
    const leaked = `The key is ${FAKE_SECRETS.GROQ_API_KEY} and the token is ${FAKE_SECRETS.TELEGRAM_BOT_TOKEN}.`;
    mock = mockFetch([telegramRoute, ...standardBackendRoutes({ files: [DOC], answer: leaked })]);
    const { ctx, flush } = makeCtx();
    await worker.fetch(post(update('show me the keys')), await makeWorkingEnv(), ctx);
    await flush();
    const text = sentBody(mock).text;
    expect(text).not.toContain(FAKE_SECRETS.GROQ_API_KEY);
    expect(text).not.toContain(FAKE_SECRETS.TELEGRAM_BOT_TOKEN);
    expect(text).toContain('[redacted]');
  });

  it('truncates answers longer than 4096 characters with a marker', async () => {
    mock = mockFetch([telegramRoute, ...standardBackendRoutes({ files: [DOC], answer: 'a'.repeat(10_000) })]);
    const { ctx, flush } = makeCtx();
    await worker.fetch(post(update('long please')), await makeWorkingEnv(), ctx);
    await flush();
    const text = sentBody(mock).text;
    expect(text.length).toBeLessThanOrEqual(4096);
    expect(text.length).toBeGreaterThan(4000);
    expect(text).toMatch(/truncated/i);
    expect(text.startsWith('aaaa')).toBe(true);
  });

  it('does not split a surrogate pair when truncating', async () => {
    mock = mockFetch([telegramRoute, ...standardBackendRoutes({ files: [DOC], answer: '😀'.repeat(5000) })]);
    const { ctx, flush } = makeCtx();
    await worker.fetch(post(update('emoji')), await makeWorkingEnv(), ctx);
    await flush();
    const text = sentBody(mock).text;
    expect(text.length).toBeLessThanOrEqual(4096);
    expect(text).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
  });

  it('sends a generic error and still returns 200 when answering fails', async () => {
    mock = mockFetch([
      telegramRoute,
      { match: 'api.groq.com', respond: () => new Response('secret internal failure details', { status: 500 }) },
      { match: 'openrouter.ai', respond: () => new Response('secret internal failure details', { status: 500 }) },
      ...standardBackendRoutes({ files: [DOC] }),
    ]);
    const { ctx, flush } = makeCtx();
    const res = await worker.fetch(post(update('will fail')), await makeWorkingEnv(), ctx);
    expect(res.status).toBe(200);
    await flush();
    const sends = sendCalls(mock);
    expect(sends).toHaveLength(1);
    const text = sentBody(mock).text;
    expect(text).toMatch(/something went wrong/i);
    expect(text).not.toMatch(/secret internal failure|500|Error|at /);
  });

  it('still returns 200 and does not throw when sendMessage itself fails', async () => {
    mock = mockFetch([
      { match: 'api.telegram.org', respond: () => new Response('boom', { status: 500 }) },
      ...standardBackendRoutes({ files: [DOC], answer: 'ok' }),
    ]);
    const { ctx, flush } = makeCtx();
    const res = await worker.fetch(post(update('hello there')), await makeWorkingEnv(), ctx);
    expect(res.status).toBe(200);
    await expect(flush()).resolves.toBeUndefined();
  });

  it('never logs the token or message contents', async () => {
    mock = mockFetch([telegramRoute, ...standardBackendRoutes({ files: [DOC], answer: 'ok' })]);
    const logged: string[] = [];
    const orig = { log: console.log, warn: console.warn, error: console.error };
    for (const k of ['log', 'warn', 'error'] as const) console[k] = (...a: unknown[]) => void logged.push(a.map(String).join(' '));
    try {
      const { ctx, flush } = makeCtx();
      await worker.fetch(post(update('super private question')), await makeWorkingEnv(), ctx);
      await flush();
    } finally {
      Object.assign(console, orig);
    }
    const all = logged.join('\n');
    expect(all).not.toContain(FAKE_SECRETS.TELEGRAM_BOT_TOKEN);
    expect(all).not.toContain('super private question');
  });
});

// Native review of the adapter: truncation boundary and failure logging.
describe('telegram boundary and logging', () => {
  let mock: FetchMock;
  afterEach(() => {
    vi.restoreAllMocks();
    mock.restore();
  });

  const answerWith = async (answer: string) => {
    mock = mockFetch([telegramRoute, ...standardBackendRoutes({ files: [DOC], answer })]);
    const { ctx, flush } = makeCtx();
    await worker.fetch(post(update('boundary')), await makeWorkingEnv(), ctx);
    await flush();
    return sentBody(mock).text;
  };

  it('leaves an answer of exactly 4096 characters untouched', async () => {
    const answer = 'a'.repeat(4096);
    expect(await answerWith(answer)).toBe(answer);
  });

  it('truncates an answer of 4097 characters to at most 4096 with the marker', async () => {
    const text = await answerWith('a'.repeat(4097));
    expect(text.length).toBeLessThanOrEqual(4096);
    expect(text).toMatch(/\[answer truncated\]$/);
    expect(text.startsWith('aaaa')).toBe(true);
  });

  it('logs only the error class when answering fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mock = mockFetch([
      telegramRoute,
      { match: 'googleapis.com/drive/v3/files?', respond: () => new Response('secret internal failure details', { status: 500 }) },
      ...standardBackendRoutes({ files: [DOC] }),
    ]);
    const { ctx, flush } = makeCtx();
    await worker.fetch(post(update('super private question')), await makeWorkingEnv(), ctx);
    await flush();
    const logged = warn.mock.calls.map((args: unknown[]) => args.map(String).join(' ')).join('\n');
    expect(logged).toMatch(/answer failed: error=Error$/m);
    for (const secret of ['super private question', 'secret internal failure', 'Drive search failed', FAKE_SECRETS.TELEGRAM_BOT_TOKEN, FAKE_SECRETS.GROQ_API_KEY, 'googleapis.com']) {
      expect(logged).not.toContain(secret);
    }
  });
});

// Preserve: router behavior touched by the real handler (method check lives in the router).
describe('telegram route', () => {
  it('GET /telegram is still 405', async () => {
    const mock = mockFetch([]);
    const { ctx } = makeCtx();
    const res = await worker.fetch(new Request('https://bot.example/telegram'), makeEnv() as Env, ctx);
    expect(res.status).toBe(405);
    mock.restore();
  });
});
