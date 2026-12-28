import type { Env } from '../env';

export type Platform = 'telegram' | 'slack' | 'discord';

/** Sent to verified users who are not on the allowlist. */
export const REFUSAL_MESSAGE = 'Sorry, you are not authorized to use this bot.';

/**
 * Allowlist check (S2). Deny by default: a missing, empty or blank list allows nobody.
 *
 * CONTRACT FOR ADAPTERS: every adapter MUST verify the request signature first, then
 * call isAllowed() and reply REFUSAL_MESSAGE (no Drive or model call) when it is false,
 * and only then call answerQuestion(). answerQuestion() does not check the allowlist.
 */
export function isAllowed(platform: Platform, userId: string, env: Env): boolean {
  const id = userId.trim();
  if (id === '') return false;
  const raw =
    platform === 'telegram'
      ? env.TELEGRAM_ALLOWED_USER_IDS
      : platform === 'slack'
        ? env.SLACK_ALLOWED_USER_IDS
        : env.DISCORD_ALLOWED_USER_IDS;
  if (!raw) return false;
  return raw
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '')
    .includes(id);
}
