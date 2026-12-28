import type { Env } from '../env';

export type Platform = 'telegram' | 'slack' | 'discord';

/** Sent to verified users who are not on the allowlist. */
export const REFUSAL_MESSAGE = 'Sorry, you are not authorized to use this bot.';

declare const authorizedBrand: unique symbol;

/**
 * Proof that a user passed the allowlist (S2). The only way to obtain one is authorize();
 * answerQuestion() demands it, so an adapter cannot reach Drive or the model by forgetting
 * the check. The type is branded and every issued value is also tracked at runtime, so a
 * forged object, a copy, or a cast does not pass assertAuthorized().
 */
export interface Authorized {
  readonly [authorizedBrand]: true;
  readonly platform: Platform;
}

const issued = new WeakSet<object>();

/**
 * Allowlist check (S2). Deny by default: a missing, empty or blank list allows nobody,
 * and so does an unknown platform.
 *
 * Prefer authorize(): it returns the value answerQuestion() requires.
 */
export function isAllowed(platform: Platform, userId: string, env: Env): boolean {
  const id = userId.trim();
  if (id === '') return false;
  let raw: string | undefined;
  switch (platform) {
    case 'telegram':
      raw = env.TELEGRAM_ALLOWED_USER_IDS;
      break;
    case 'slack':
      raw = env.SLACK_ALLOWED_USER_IDS;
      break;
    case 'discord':
      raw = env.DISCORD_ALLOWED_USER_IDS;
      break;
    default:
      return false; // unknown platform: never fall through to another platform's list
  }
  if (!raw) return false;
  return raw
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '')
    .includes(id);
}

/**
 * CONTRACT FOR ADAPTERS: verify the request signature first, then call authorize().
 * On null reply REFUSAL_MESSAGE (no Drive or model call); otherwise pass the value to
 * answerQuestion(). Returns null for anyone outside the allowlist.
 */
export function authorize(platform: Platform, userId: string, env: Env): Authorized | null {
  if (!isAllowed(platform, userId, env)) return null;
  // SAFETY: Authorized's brand has no runtime representation; the value is only valid because it is
  // registered in `issued` right below, and assertAuthorized() checks that registry, not the shape.
  const value = Object.freeze({ platform }) as unknown as Authorized;
  issued.add(value);
  return value;
}

/** Throws unless `value` was issued by authorize() in this isolate. */
export function assertAuthorized(value: unknown): asserts value is Authorized {
  if (typeof value !== 'object' || value === null || !issued.has(value)) {
    throw new Error('Not authorized');
  }
}
