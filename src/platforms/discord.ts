import { answerQuestion } from '../core/answer';
import { verifyEd25519 } from '../core/crypto';
import { errorClass } from '../core/log';
import { authorize, REFUSAL_MESSAGE, type Authorized } from '../core/guard';
import type { Env } from '../env';

const DISCORD_API = 'https://discord.com/api/v10';
const MAX_CONTENT = 2000;
const TRUNCATION_MARKER = '\n[truncated]';
const EPHEMERAL = 64;

const UNSUPPORTED_MESSAGE = 'Unsupported command. Use /ask with a question.';
const GENERIC_ERROR_MESSAGE = 'Something went wrong while answering. Please try again later.';
const EMPTY_ANSWER_MESSAGE = 'The model returned an empty answer. Please try again.';

// Interaction and response types (Discord docs).
const PING = 1;
const APPLICATION_COMMAND = 2;
const PONG_RESPONSE = 1;
const CHANNEL_MESSAGE = 4;
const DEFERRED_CHANNEL_MESSAGE = 5;

interface Interaction {
  type?: unknown;
  token?: unknown;
  data?: { name?: unknown; options?: unknown };
  member?: { user?: { id?: unknown } };
  user?: { id?: unknown };
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
}

function ephemeral(content: string): Response {
  return json({ type: CHANNEL_MESSAGE, data: { content, flags: EPHEMERAL } });
}

/** Keeps the reply within Discord's 2000 character limit, marking the cut. */
function fitToLimit(text: string): string {
  if (text.length <= MAX_CONTENT) return text;
  let end = MAX_CONTENT - TRUNCATION_MARKER.length;
  // Do not split a surrogate pair.
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return text.slice(0, end) + TRUNCATION_MARKER;
}

function findQuestion(interaction: Interaction): string | undefined {
  if (interaction.data?.name !== 'ask' || !Array.isArray(interaction.data.options)) return undefined;
  for (const option of interaction.data.options as Array<{ name?: unknown; value?: unknown }>) {
    if (option?.name === 'question' && typeof option.value === 'string') return option.value;
  }
  return undefined;
}

/** Replaces the deferred "thinking..." message. allowed_mentions.parse=[] stops any ping from model output. */
async function editOriginal(env: Env, token: string, content: string): Promise<void> {
  const url = `${DISCORD_API}/webhooks/${env.DISCORD_APPLICATION_ID}/${token}/messages/@original`;
  const response = await fetch(url, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ content: fitToLimit(content), allowed_mentions: { parse: [] } }),
  });
  // Status only: the URL holds the interaction token and the body may echo the content.
  if (!response.ok) console.warn(`discord edit failed: status=${response.status}`);
}

/** True when there is nothing visible to send (Discord rejects empty content). */
const isBlank = (text: string): boolean => /^[\s\u200B-\u200F\uFEFF]*$/.test(text);

async function answerAndEdit(env: Env, auth: Authorized, token: string, question: string): Promise<void> {
  let content: string;
  try {
    content = await answerQuestion(question, env, auth);
  } catch (error) {
    // Fixed text only: never forward error details, they may contain provider or Drive internals.
    console.warn(`discord answer failed: error=${errorClass(error)}`);
    content = GENERIC_ERROR_MESSAGE;
  }
  if (isBlank(content)) content = EMPTY_ANSWER_MESSAGE;
  try {
    await editOriginal(env, token, content);
  } catch (error) {
    // Nothing more to do; never log the token (it is in the URL) or message content.
    console.warn(`discord edit failed: error=${errorClass(error)}`);
  }
}

async function hasValidSignature(request: Request, rawBody: string, publicKey: string): Promise<boolean> {
  const signature = request.headers.get('x-signature-ed25519');
  const timestamp = request.headers.get('x-signature-timestamp');
  if (!signature || !timestamp) return false;
  return verifyEd25519(publicKey, signature, timestamp + rawBody);
}

function parseInteraction(rawBody: string): Interaction | undefined {
  try {
    const parsed: unknown = JSON.parse(rawBody);
    return parsed !== null && typeof parsed === 'object' ? (parsed as Interaction) : undefined;
  } catch {
    return undefined;
  }
}

function userIdOf(interaction: Interaction): string {
  const id = interaction.member?.user?.id ?? interaction.user?.id;
  return typeof id === 'string' ? id : '';
}

export async function handleDiscord(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  if (!env.DISCORD_PUBLIC_KEY || !env.DISCORD_APPLICATION_ID) {
    return new Response('not configured', { status: 404 });
  }

  const rawBody = await request.text();
  if (!(await hasValidSignature(request, rawBody, env.DISCORD_PUBLIC_KEY))) {
    return new Response('invalid request signature', { status: 401 });
  }

  const interaction = parseInteraction(rawBody);
  if (!interaction) return ephemeral(UNSUPPORTED_MESSAGE);
  if (interaction.type === PING) return json({ type: PONG_RESPONSE });
  if (interaction.type !== APPLICATION_COMMAND) return ephemeral(UNSUPPORTED_MESSAGE);

  const question = findQuestion(interaction);
  if (question === undefined || typeof interaction.token !== 'string') return ephemeral(UNSUPPORTED_MESSAGE);

  const auth = authorize('discord', userIdOf(interaction), env);
  if (!auth) return ephemeral(REFUSAL_MESSAGE);

  ctx.waitUntil(answerAndEdit(env, auth, interaction.token, question));
  return json({ type: DEFERRED_CHANNEL_MESSAGE });
}
