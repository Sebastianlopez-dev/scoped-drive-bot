import { answerQuestion } from '../core/answer';
import { hmacSha256Hex, timingSafeEqual } from '../core/crypto';
import { errorClass } from '../core/log';
import { authorize, REFUSAL_MESSAGE, type Authorized } from '../core/guard';
import type { Env } from '../env';

const POST_MESSAGE_URL = 'https://slack.com/api/chat.postMessage';
const MAX_SKEW_SECONDS = 300;
const MAX_TEXT_LENGTH = 3900;
const TRUNCATION_MARKER = '\n[answer truncated]';
const GENERIC_ERROR_MESSAGE = 'Sorry, something went wrong while answering. Please try again later.';

interface SlackEvent {
  type?: unknown;
  channel_type?: unknown;
  user?: unknown;
  bot_id?: unknown;
  subtype?: unknown;
  text?: unknown;
  channel?: unknown;
  ts?: unknown;
  thread_ts?: unknown;
}

const isString = (value: unknown): value is string => typeof value === 'string';

/**
 * Slack Events API endpoint (S1, S2). Order: configured -> signature -> retry/challenge
 * -> event filter -> allowlist -> answer. Returns 200 immediately and replies from
 * ctx.waitUntil. Never logs tokens or message contents.
 */
export async function handleSlack(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const signingSecret = env.SLACK_SIGNING_SECRET;
  const botToken = env.SLACK_BOT_TOKEN;
  if (!signingSecret || !botToken) return new Response('not configured', { status: 404 });

  const rawBody = await request.text();
  if (!(await isValidSignature(request, rawBody, signingSecret))) {
    return new Response('invalid request signature', { status: 401 });
  }

  // Slack retries when it did not get a 200 within 3 s; answering again would duplicate replies.
  if (request.headers.has('x-slack-retry-num')) return new Response('ok', { status: 200 });

  let payload: { type?: unknown; challenge?: unknown; event?: SlackEvent };
  try {
    const parsed: unknown = JSON.parse(rawBody);
    if (typeof parsed !== 'object' || parsed === null) throw new Error('not an object');
    payload = parsed;
  } catch {
    return new Response('bad request', { status: 400 });
  }

  if (payload.type === 'url_verification' && isString(payload.challenge)) {
    return Response.json({ challenge: payload.challenge });
  }
  if (payload.type !== 'event_callback' || typeof payload.event !== 'object' || payload.event === null) {
    return new Response('ok', { status: 200 });
  }

  const target = replyTarget(payload.event);
  if (!target) return new Response('ok', { status: 200 });
  const { user, channel, threadTs, text } = target;

  const auth = authorize('slack', user, env);
  if (!auth) {
    ctx.waitUntil(postMessage(botToken, channel, REFUSAL_MESSAGE, threadTs));
    return new Response('ok', { status: 200 });
  }

  // [^<>] keeps this linear: [^>] let a run of "<@A|" rescan the rest of the text from every start.
  const question = text.replace(/<@[A-Z0-9]+(\|[^<>]*)?>/g, '').trim();
  if (question === '') return new Response('ok', { status: 200 });

  ctx.waitUntil(reply(env, auth, botToken, channel, threadTs, question));
  return new Response('ok', { status: 200 });
}

interface ReplyTarget {
  user: string;
  channel: string;
  threadTs: string | undefined;
  text: string;
}

/** Returns the user message to answer, or null for anything the bot must ignore. */
function replyTarget(event: SlackEvent): ReplyTarget | null {
  const isMention = event.type === 'app_mention';
  const isDirectMessage = event.type === 'message' && event.channel_type === 'im';
  if (!isMention && !isDirectMessage) return null;
  if (event.bot_id !== undefined || event.subtype !== undefined) return null;
  if (!isString(event.user) || !isString(event.channel) || !isString(event.text) || event.text.trim() === '') return null;
  // Mentions reply in a thread; DMs reply in the conversation.
  const threadTs = isMention ? (isString(event.thread_ts) ? event.thread_ts : isString(event.ts) ? event.ts : undefined) : undefined;
  return { user: event.user, channel: event.channel, threadTs, text: event.text };
}

async function reply(env: Env, auth: Authorized, botToken: string, channel: string, threadTs: string | undefined, question: string): Promise<void> {
  let text: string;
  try {
    text = prepareOutgoingText(await answerQuestion(question, env, auth));
  } catch (error) {
    console.warn(`slack answer failed: error=${errorClass(error)}`); // class only: never the message
    text = GENERIC_ERROR_MESSAGE;
  }
  await postMessage(botToken, channel, text, threadTs);
}

/** v0 signature check with a 5 minute replay window. */
async function isValidSignature(request: Request, rawBody: string, signingSecret: string): Promise<boolean> {
  const signature = request.headers.get('x-slack-signature');
  const timestamp = request.headers.get('x-slack-request-timestamp');
  if (!signature || !timestamp || !/^\d+$/.test(timestamp)) return false;
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > MAX_SKEW_SECONDS) return false;
  const expected = `v0=${await hmacSha256Hex(signingSecret, `v0:${timestamp}:${rawBody}`)}`;
  return timingSafeEqual(signature, expected);
}

/**
 * Model output must never ping people or smuggle links: turn Slack control tokens into inert
 * text, then cap the length.
 *  - <!channel>, <!here>, <!everyone>, <!subteam^ID|...>  -> [channel] ...
 *  - <@U123> / <@W123|name>                               -> [@U123]
 *  - <#C123> / <#C123|name>                               -> [#C123] / [#name]
 *  - <https://x|text> / <https://x>                       -> text (https://x) / https://x
 * Other angle brackets (<b>, a < b) are left alone: Slack does not treat them as control tokens.
 */
function prepareOutgoingText(text: string): string {
  const inert = text.replace(/<([^<>\n]*)>/g, (match: string, inner: string) => {
    const bar = inner.indexOf('|');
    const target = bar === -1 ? inner : inner.slice(0, bar);
    const label = bar === -1 ? undefined : inner.slice(bar + 1);
    if (target.startsWith('!')) return `[${target.slice(1).split('^')[0]}]`;
    if (target.startsWith('@')) return `[@${target.slice(1)}]`;
    if (target.startsWith('#')) return `[#${label || target.slice(1)}]`;
    // Only real link schemes: generic code such as List<std::string> or <key:value> stays as written.
    if (/^(?:https?|mailto|tel|ftp):/i.test(target)) return label ? `${label} (${target})` : target;
    return match;
  });
  if (inert.length <= MAX_TEXT_LENGTH) return inert;
  return inert.slice(0, MAX_TEXT_LENGTH - TRUNCATION_MARKER.length) + TRUNCATION_MARKER;
}

/**
 * Slack answers 200 with ok:false on API errors; neither that nor a network failure may throw.
 * Failures are logged as HTTP status, a plain Slack error code, or an error class: never the
 * token, channel, message text or any other response text.
 */
async function postMessage(botToken: string, channel: string, text: string, threadTs: string | undefined): Promise<void> {
  try {
    const response = await fetch(POST_MESSAGE_URL, {
      method: 'POST',
      headers: { authorization: `Bearer ${botToken}`, 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ channel, text, thread_ts: threadTs }),
    });
    if (!response.ok) {
      console.warn(`slack chat.postMessage failed: status=${response.status}`);
      return;
    }
    const data = (await response.json().catch(() => undefined)) as { ok?: unknown; error?: unknown } | undefined;
    if (data && data.ok === false) {
      const code = typeof data.error === 'string' && /^[a-z0-9_]{1,64}$/.test(data.error) ? data.error : 'unknown';
      console.warn(`slack chat.postMessage failed: error=${code}`);
    }
  } catch (error) {
    console.warn(`slack chat.postMessage failed: error=${errorClass(error)}`);
  }
}
