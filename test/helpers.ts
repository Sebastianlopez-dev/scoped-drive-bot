/**
 * Shared test utilities. Adapter tests (Telegram, Slack, Discord) reuse these.
 *
 * Typical use:
 *   const env = await makeWorkingEnv();            // env with a usable fake service account
 *   const { ctx, flush } = makeCtx();
 *   const mock = mockFetch(standardBackendRoutes({ ... }));
 *   afterEach(() => mock.restore());               // also fails the test on unexpected URLs
 *   const res = await worker.fetch(request, env, ctx);
 *   await flush();                                 // await everything given to ctx.waitUntil
 *   expect(mock.calls.map((c) => c.url)).toEqual([...]);
 */
import { vi } from 'vitest';
import type { Env } from '../src/env';
import { authorize, type Authorized } from '../src/core/guard';

// ---------------------------------------------------------------------------
// Hex helpers
// ---------------------------------------------------------------------------

export function toHex(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return Array.from(view, (b) => b.toString(16).padStart(2, '0')).join('');
}

// ---------------------------------------------------------------------------
// Env
// ---------------------------------------------------------------------------

/** Fake values only. The service account key is NOT usable: see makeWorkingEnv. */
export const FAKE_SECRETS = {
  TELEGRAM_BOT_TOKEN: '123456:fake-telegram-token',
  TELEGRAM_WEBHOOK_SECRET: 'fake-telegram-webhook-secret',
  SLACK_BOT_TOKEN: 'xoxb-fake-slack-token',
  SLACK_SIGNING_SECRET: 'fake-slack-signing-secret',
  DISCORD_BOT_TOKEN: 'fake-discord-bot-token',
  GROQ_API_KEY: 'gsk_fake_groq_key_123',
  OPENROUTER_API_KEY: 'sk-or-fake-openrouter-key-456',
} as const;

export function makeEnv(overrides: Partial<Env> = {}): Env {
  return {
    ...FAKE_SECRETS,
    TELEGRAM_ALLOWED_USER_IDS: '1001,1002',
    SLACK_ALLOWED_USER_IDS: 'U1001,U1002',
    DISCORD_ALLOWED_USER_IDS: '2001,2002',
    DISCORD_APPLICATION_ID: '900000000000000001',
    DISCORD_PUBLIC_KEY: '00'.repeat(32),
    GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify({
      type: 'service_account',
      client_email: 'bot@fake-project.iam.gserviceaccount.com',
      private_key: 'not-a-real-key',
    }),
    DRIVE_FOLDER_ID: 'folder-123',
    GROQ_MODEL: 'groq-test-model',
    OPENROUTER_MODEL: 'openrouter-test-model',
    ...overrides,
  };
}

/** A real authorization for the default telegram test user (1001), as an adapter would obtain it. */
export function authFor(env: Env): Authorized {
  const auth = authorize('telegram', '1001', env);
  if (!auth) throw new Error('authFor: user 1001 is not on the telegram allowlist of this env');
  return auth;
}

// ---------------------------------------------------------------------------
// ExecutionContext
// ---------------------------------------------------------------------------

export interface TestCtx {
  ctx: ExecutionContext;
  /** Promises handed to ctx.waitUntil, in order. */
  promises: Promise<unknown>[];
  /** Await every promise given to waitUntil (including ones added while waiting). */
  flush(): Promise<void>;
}

export function makeCtx(): TestCtx {
  const promises: Promise<unknown>[] = [];
  const ctx = {
    waitUntil(promise: Promise<unknown>) {
      promises.push(promise);
    },
    passThroughOnException() {},
  } as unknown as ExecutionContext;
  return {
    ctx,
    promises,
    async flush() {
      let done = 0;
      while (done < promises.length) {
        const pending = promises.slice(done);
        done = promises.length;
        await Promise.all(pending);
      }
    },
  };
}

// ---------------------------------------------------------------------------
// fetch mock
// ---------------------------------------------------------------------------

export interface RecordedCall {
  url: string;
  method: string;
  /** Header names are lower-cased. */
  headers: Record<string, string>;
  body: string;
  signal: AbortSignal | undefined;
  json<T = unknown>(): T;
}

export interface Route {
  /** The route applies when the request URL contains this substring. */
  match: string;
  /** Optional: also require this HTTP method (upper case). */
  method?: string;
  respond(call: RecordedCall): Response | Promise<Response>;
}

export interface FetchMock {
  /** Every call, in order, including unexpected ones. */
  calls: RecordedCall[];
  /** Calls that matched no route (the mock answers them with a thrown error). */
  unexpected: RecordedCall[];
  /** Restore global fetch. Throws if any unexpected URL was requested. */
  restore(): void;
}

export function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

export function textResponse(text: string, status = 200): Response {
  return new Response(text, { status, headers: { 'content-type': 'text/plain' } });
}

/**
 * Stubs global fetch. Routes are checked in order; the first whose `match` is a
 * substring of the URL (and whose method matches, if given) answers. A call that
 * matches nothing is recorded in `unexpected`, makes fetch reject, and makes
 * restore() throw so the test fails even if the code under test swallows errors.
 */
let activeMock: FetchMock | undefined;

export function mockFetch(routes: Route[]): FetchMock {
  // A mock left installed (for example one created while the describe block is collected, then
  // restored by the first afterEach) would let later tests run against a stale or real fetch and
  // make "no outbound call" assertions meaningless. One mock at a time, restored before the next.
  if (activeMock) throw new Error('mockFetch: the previous mock was not restored (call restore() in afterEach)');
  const calls: RecordedCall[] = [];
  const unexpected: RecordedCall[] = [];

  const stub = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = input instanceof Request ? input : undefined;
    const url = request ? request.url : String(input);
    const method = (init?.method ?? request?.method ?? 'GET').toUpperCase();
    const headers: Record<string, string> = {};
    new Headers(init?.headers ?? request?.headers).forEach((value, key) => {
      headers[key.toLowerCase()] = value;
    });
    let body = '';
    if (init?.body !== undefined && init.body !== null) body = String(init.body);
    else if (request) body = await request.clone().text();

    const call: RecordedCall = {
      url,
      method,
      headers,
      body,
      signal: init?.signal ?? request?.signal ?? undefined,
      json: <T>() => JSON.parse(body) as T,
    };
    calls.push(call);

    const route = routes.find((r) => url.includes(r.match) && (!r.method || r.method === method));
    if (!route) {
      unexpected.push(call);
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    }
    return route.respond(call);
  };

  vi.stubGlobal('fetch', stub);

  const mock: FetchMock = {
    calls,
    unexpected,
    restore() {
      if (activeMock !== mock) return; // already restored: idempotent
      activeMock = undefined;
      vi.unstubAllGlobals();
      if (unexpected.length > 0) {
        throw new Error(
          `Unexpected fetch calls: ${unexpected.map((c) => `${c.method} ${c.url}`).join(', ')}`,
        );
      }
    },
  };
  activeMock = mock;
  return mock;
}

// ---------------------------------------------------------------------------
// Fake service account (RSA) and working env
// ---------------------------------------------------------------------------

export interface TestServiceAccount {
  /** Value for env.GOOGLE_SERVICE_ACCOUNT_JSON. */
  json: string;
  clientEmail: string;
  privateKeyPem: string;
  /** Verify RS256 signatures made by the bot. */
  publicKey: CryptoKey;
}

function pemEncode(der: ArrayBuffer): string {
  const b64 = btoa(String.fromCharCode(...new Uint8Array(der)));
  const lines = b64.match(/.{1,64}/g) ?? [];
  return `-----BEGIN PRIVATE KEY-----\n${lines.join('\n')}\n-----END PRIVATE KEY-----\n`;
}

export async function makeServiceAccount(
  clientEmail = 'bot@fake-project.iam.gserviceaccount.com',
): Promise<TestServiceAccount> {
  const pair = (await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair;
  const pkcs8 = (await crypto.subtle.exportKey('pkcs8', pair.privateKey)) as ArrayBuffer;
  const privateKeyPem = pemEncode(pkcs8);
  return {
    json: JSON.stringify({
      type: 'service_account',
      client_email: clientEmail,
      private_key: privateKeyPem,
      token_uri: 'https://oauth2.googleapis.com/token',
    }),
    clientEmail,
    privateKeyPem,
    publicKey: pair.publicKey,
  };
}

let sharedServiceAccount: Promise<TestServiceAccount> | undefined;

/** One generated key per test file (RSA generation is slow-ish). */
export function getSharedServiceAccount(): Promise<TestServiceAccount> {
  sharedServiceAccount ??= makeServiceAccount();
  return sharedServiceAccount;
}

/** makeEnv with a service account whose private key really works. */
export async function makeWorkingEnv(overrides: Partial<Env> = {}): Promise<Env> {
  const sa = await getSharedServiceAccount();
  return makeEnv({ GOOGLE_SERVICE_ACCOUNT_JSON: sa.json, ...overrides });
}

// ---------------------------------------------------------------------------
// Ed25519 key pair (sign fake Discord requests)
// ---------------------------------------------------------------------------

export interface TestEd25519 {
  /** 64 hex chars, the format of DISCORD_PUBLIC_KEY. */
  publicKeyHex: string;
  /** Returns the signature as hex. */
  sign(message: string): Promise<string>;
}

export async function makeEd25519(): Promise<TestEd25519> {
  const pair = (await crypto.subtle.generateKey('Ed25519', true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  const raw = (await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer;
  return {
    publicKeyHex: toHex(raw),
    async sign(message: string) {
      const sig = await crypto.subtle.sign('Ed25519', pair.privateKey, new TextEncoder().encode(message));
      return toHex(sig);
    },
  };
}

// ---------------------------------------------------------------------------
// Backend routes: Google token, Drive and Groq, for end-to-end adapter tests
// ---------------------------------------------------------------------------

export interface DriveFixture {
  id: string;
  name: string;
  mimeType: string;
  /** Defaults to [env.DRIVE_FOLDER_ID] given via `folderId`. */
  parents?: string[];
  /** Content returned by export or alt=media. */
  content: string;
}

export interface BackendOptions {
  folderId?: string;
  files?: DriveFixture[];
  /** Model answer returned by Groq. */
  answer?: string;
}

/**
 * Routes for token endpoint, Drive list/export/media and Groq chat completions.
 * Requires an env from makeWorkingEnv() with GROQ_API_KEY set. Put your own
 * platform routes (e.g. api.telegram.org) before or after these.
 */
export function standardBackendRoutes(options: BackendOptions = {}): Route[] {
  const folderId = options.folderId ?? 'folder-123';
  const files = options.files ?? [];
  return [
    {
      match: 'oauth2.googleapis.com/token',
      respond: () => jsonResponse({ access_token: 'fake-google-access-token', expires_in: 3600 }),
    },
    {
      match: 'googleapis.com/drive/v3/files?',
      respond: () =>
        jsonResponse({
          files: files.map((f) => ({
            id: f.id,
            name: f.name,
            mimeType: f.mimeType,
            parents: f.parents ?? [folderId],
          })),
        }),
    },
    {
      match: 'googleapis.com/drive/v3/files/',
      respond: (call) => {
        const file = files.find((f) => call.url.includes(`/files/${encodeURIComponent(f.id)}`));
        return file ? textResponse(file.content) : textResponse('not found', 404);
      },
    },
    {
      match: 'api.groq.com/openai/v1/chat/completions',
      respond: () =>
        jsonResponse({ choices: [{ message: { role: 'assistant', content: options.answer ?? 'fake answer' } }] }),
    },
  ];
}
