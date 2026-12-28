import type { Env } from '../env';
import { randomNonce } from './crypto';
import { searchAndReadDocuments } from './drive';
import { assertAuthorized, type Authorized } from './guard';
import { chatCompletion, LLM_DEADLINE_MS } from './llm';
import { buildMessages } from './prompt';

export const NO_DOCUMENTS_MESSAGE = 'I could not find any matching documents in the shared folder.';
export const REDACTED = '[redacted]';

const SECRET_KEYS = [
  'TELEGRAM_BOT_TOKEN',
  'TELEGRAM_WEBHOOK_SECRET',
  'SLACK_BOT_TOKEN',
  'SLACK_SIGNING_SECRET',
  'DISCORD_BOT_TOKEN',
  'GOOGLE_SERVICE_ACCOUNT_JSON',
  'GROQ_API_KEY',
  'OPENROUTER_API_KEY',
] as const;

/** Smallest run of the private key body that is redacted on its own (a PEM line is 64 characters). */
const KEY_WINDOW = 16;

interface KeyMaterial {
  pem: string;
  /** Every KEY_WINDOW-character run of the base64 body. */
  windows: Set<string>;
}
let keyMemo: KeyMaterial | undefined;

function keyMaterial(pem: string): KeyMaterial {
  if (keyMemo?.pem === pem) return keyMemo;
  const body = pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  const windows = new Set<string>();
  for (let i = 0; i + KEY_WINDOW <= body.length; i++) windows.add(body.slice(i, i + KEY_WINDOW));
  keyMemo = { pem, windows };
  return keyMemo;
}

/** The service account private key, if the JSON has a usable one. */
function privateKeyOf(env: Env): string | undefined {
  try {
    const parsed = JSON.parse(env.GOOGLE_SERVICE_ACCOUNT_JSON) as { private_key?: unknown };
    if (typeof parsed.private_key === 'string' && parsed.private_key.trim() !== '') return parsed.private_key;
  } catch {
    // not JSON: the whole value is already covered as a plain secret
  }
  return undefined;
}

/** Every non-empty secret value, in its raw and trimmed form, plus the private key in each form it could leak. */
function secretValues(env: Env): string[] {
  const values = new Set<string>();
  const add = (value: string) => {
    if (value.trim() === '') return;
    values.add(value);
    values.add(value.trim());
  };
  for (const key of SECRET_KEYS) {
    const value = env[key];
    if (typeof value === 'string') add(value);
  }
  const pem = privateKeyOf(env);
  if (pem !== undefined) {
    add(pem);
    values.add(pem.replace(/\n/g, '\\n'));
    values.add(pem.trim().replace(/\n/g, '\\n'));
  }
  // Longest first so a secret that contains another is replaced whole.
  return [...values].sort((a, b) => b.length - a.length);
}

/** Whitespace (the regex \\s set) and zero-width marks, without a regex call per character (CPU budget on Workers). */
function isSpace(code: number): boolean {
  return (
    code === 0x20 ||
    (code >= 0x09 && code <= 0x0d) ||
    code === 0xa0 ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200f) || // spaces plus zero-width and direction marks
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x202f ||
    code === 0x205f ||
    code === 0x3000 ||
    code === 0xfeff
  );
}

/**
 * Removes every KEY_WINDOW-character run of the private key body, however the text around it
 * is formatted: CRLF, another line width, literal "\\r\\n" escapes, or a single line. The text is
 * searched with whitespace and escaped line breaks squeezed out; positions map back to the
 * original so the rest of the text is untouched.
 */
function redactKeyBody(text: string, windows: Set<string>): string {
  if (text.length < KEY_WINDOW) return text;
  const squeezed: string[] = [];
  const origin: number[] = []; // squeezed index -> index in `text`
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (isSpace(code)) continue;
    if (code === 0x5c) {
      while (text[i + 1] === '\\') i++;
      if ('nrt'.includes(text[i + 1] ?? '-')) i++;
      continue;
    }
    squeezed.push(text[i]!);
    origin.push(i);
  }
  const flat = squeezed.join('');

  const ranges: Array<[number, number]> = []; // [start, end) in `text`
  for (let i = 0; i + KEY_WINDOW <= flat.length; i++) {
    if (!windows.has(flat.slice(i, i + KEY_WINDOW))) continue;
    const start = origin[i]!;
    const end = origin[i + KEY_WINDOW - 1]! + 1;
    const last = ranges[ranges.length - 1];
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else ranges.push([start, end]);
  }
  if (ranges.length === 0) return text;

  let out = '';
  let cursor = 0;
  for (const [start, end] of ranges) {
    out += text.slice(cursor, start) + REDACTED;
    cursor = end;
  }
  return out + text.slice(cursor);
}

/** Replaces every secret value found in `text` with "[redacted]". */
export function redactSecrets(text: string, env: Env): string {
  let out = text;
  for (const value of secretValues(env)) out = out.split(value).join(REDACTED);
  const pem = privateKeyOf(env);
  if (pem !== undefined) {
    const { windows } = keyMaterial(pem);
    if (windows.size > 0) out = redactKeyBody(out, windows);
  }
  return out;
}

/** Longest question accepted; longer ones get QUESTION_TOO_LONG_MESSAGE and no Drive or model call. */
export const MAX_QUESTION_CHARS = 1000;
export const QUESTION_TOO_LONG_MESSAGE = `Your question is too long. Please keep it under ${MAX_QUESTION_CHARS} characters.`;
/** Whole pipeline budget (Drive + model), under the 30 s Workers waitUntil limit. */
export const ANSWER_BUDGET_MS = 28_000;

/**
 * Drive question answering pipeline: search -> prompt -> model -> redact.
 *
 * Requires an Authorized value, which only authorize() (core/guard.ts) can create after the
 * platform signature check: an adapter cannot call this without the allowlist decision.
 * Throws on missing authorization and on Drive/model failure; adapters should catch and
 * send a generic error message.
 */
export async function answerQuestion(question: string, env: Env, auth: Authorized): Promise<string> {
  assertAuthorized(auth);
  const startedAt = Date.now();
  const trimmed = question.trim();
  if (trimmed.length > MAX_QUESTION_CHARS) return QUESTION_TOO_LONG_MESSAGE;

  const documents = await searchAndReadDocuments(trimmed, env);
  if (documents.length === 0) return NO_DOCUMENTS_MESSAGE;

  // Nothing from env may reach the model, even if a document or the question contains it.
  const safeDocuments = documents.map((d) => ({ ...d, text: redactSecrets(d.text, env), name: redactSecrets(d.name, env) }));
  const messages = buildMessages(redactSecrets(trimmed, env), safeDocuments, randomNonce());

  const deadlineAt = Math.min(Date.now() + LLM_DEADLINE_MS, startedAt + ANSWER_BUDGET_MS);
  const answer = await chatCompletion(messages, env, deadlineAt);
  return redactSecrets(answer, env);
}
