import type { Env } from '../env';
import { randomNonce } from './crypto';
import { searchAndReadDocuments } from './drive';
import { chatCompletion } from './llm';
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

/** Every non-empty secret value, plus the service account private key in each form it could leak. */
function secretValues(env: Env): string[] {
  const values = new Set<string>();
  for (const key of SECRET_KEYS) {
    const value = env[key];
    if (typeof value === 'string' && value.trim() !== '') values.add(value);
  }
  try {
    const parsed = JSON.parse(env.GOOGLE_SERVICE_ACCOUNT_JSON) as { private_key?: unknown };
    if (typeof parsed.private_key === 'string' && parsed.private_key.trim() !== '') {
      const pem = parsed.private_key;
      values.add(pem);
      values.add(pem.trim());
      values.add(pem.replace(/\n/g, '\\n'));
      const body = pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
      if (body.length >= 16) values.add(body);
    }
  } catch {
    // not JSON: the whole value is already covered above
  }
  // Longest first so a secret that contains another is replaced whole.
  return [...values].sort((a, b) => b.length - a.length);
}

/** Replaces every secret value found in `text` with "[redacted]". */
export function redactSecrets(text: string, env: Env): string {
  let out = text;
  for (const value of secretValues(env)) out = out.split(value).join(REDACTED);
  return out;
}

/**
 * Drive question answering pipeline: search -> prompt -> model -> redact.
 *
 * NOT an authorization check. Adapters must verify the platform signature and call
 * isAllowed() (core/guard.ts) BEFORE calling this. Throws on Drive/model failure;
 * adapters should catch and send a generic error message.
 */
export async function answerQuestion(question: string, env: Env): Promise<string> {
  const documents = await searchAndReadDocuments(question, env);
  if (documents.length === 0) return NO_DOCUMENTS_MESSAGE;

  // Nothing from env may reach the model, even if a document or the question contains it.
  const safeDocuments = documents.map((d) => ({ ...d, text: redactSecrets(d.text, env), name: redactSecrets(d.name, env) }));
  const messages = buildMessages(redactSecrets(question, env), safeDocuments, randomNonce());

  const answer = await chatCompletion(messages, env);
  return redactSecrets(answer, env);
}
