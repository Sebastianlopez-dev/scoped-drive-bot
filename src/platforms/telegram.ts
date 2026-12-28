import type { Env } from '../env';
import { answerQuestion } from '../core/answer';
import { timingSafeEqual } from '../core/crypto';
import { errorClass } from '../core/log';
import { authorize, REFUSAL_MESSAGE, type Authorized } from '../core/guard';

/** Telegram rejects messages longer than 4096 characters. */
const TELEGRAM_MAX_LENGTH = 4096;
const TRUNCATION_MARKER = '\n\n[answer truncated]';
const HELP_MESSAGE =
  'Send me a question and I will answer it from the documents in the shared folder. ' +
  'I only read; I never change anything.';
const ERROR_MESSAGE = 'Something went wrong while answering. Please try again later.';

interface TelegramMessage {
  message_id?: number;
  from?: { id?: number };
  chat?: { id?: number };
  text?: string;
}

/** Cuts to the Telegram limit without splitting a surrogate pair, appending a marker. */
function truncateForTelegram(text: string): string {
  if (text.length <= TELEGRAM_MAX_LENGTH) return text;
  let end = TELEGRAM_MAX_LENGTH - TRUNCATION_MARKER.length;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1; // would cut a pair in half
  return text.slice(0, end) + TRUNCATION_MARKER;
}

async function sendMessage(env: Env, chatId: number, text: string, replyTo?: number): Promise<void> {
  try {
    const response = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text: truncateForTelegram(text),
        ...(replyTo === undefined ? {} : { reply_parameters: { message_id: replyTo, allow_sending_without_reply: true } }),
      }),
    });
    // Log only the status: never the URL (it holds the token) or any message content.
    if (!response.ok) console.error(`telegram sendMessage failed: ${response.status}`);
  } catch {
    console.error('telegram sendMessage failed: network error');
  }
}

async function answerAndReply(env: Env, auth: Authorized, text: string, chatId: number, messageId?: number): Promise<void> {
  let reply: string;
  try {
    reply = await answerQuestion(text, env, auth);
  } catch (error) {
    console.warn(`telegram answer failed: error=${errorClass(error)}`); // class only: never the message
    reply = ERROR_MESSAGE; // never expose error text
  }
  await sendMessage(env, chatId, reply, messageId);
}

export async function handleTelegram(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_WEBHOOK_SECRET) {
    return new Response('not configured', { status: 404 });
  }

  const header = request.headers.get('X-Telegram-Bot-Api-Secret-Token');
  if (header === null || !timingSafeEqual(header, env.TELEGRAM_WEBHOOK_SECRET)) {
    return new Response('unauthorized', { status: 401 });
  }

  let update: { message?: TelegramMessage };
  try {
    const parsed: unknown = JSON.parse(await request.text());
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('not an object');
    update = parsed as { message?: TelegramMessage };
  } catch {
    return new Response('bad request', { status: 400 });
  }

  const message = update.message;
  const userId = message?.from?.id;
  const chatId = message?.chat?.id;
  if (!message || typeof message.text !== 'string' || typeof userId !== 'number' || typeof chatId !== 'number') {
    return new Response('ok', { status: 200 });
  }
  const text = message.text.trim();
  if (text === '') return new Response('ok', { status: 200 });

  const auth = authorize('telegram', String(userId), env);
  if (!auth) {
    ctx.waitUntil(sendMessage(env, chatId, REFUSAL_MESSAGE, message.message_id));
    return new Response('ok', { status: 200 });
  }

  if (/^\/(start|help)(@\w+)?(\s|$)/i.test(text)) {
    ctx.waitUntil(sendMessage(env, chatId, HELP_MESSAGE, message.message_id));
    return new Response('ok', { status: 200 });
  }

  ctx.waitUntil(answerAndReply(env, auth, text, chatId, message.message_id));
  return new Response('ok', { status: 200 });
}
