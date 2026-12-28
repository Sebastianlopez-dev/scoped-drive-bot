import type { Env } from '../env';

export type Platform = 'telegram' | 'slack' | 'discord';

export const REFUSAL_MESSAGE = 'Sorry, you are not authorized to use this bot.';

declare const authorizedBrand: unique symbol;

// Proof of an allowlist pass (S2): only authorize() issues one, and issued values are tracked
// at runtime, so a forged object, a copy or a cast fails assertAuthorized().
export interface Authorized {
  readonly [authorizedBrand]: true;
  readonly platform: Platform;
}

const issued = new WeakSet<object>();

// Deny by default: a missing, empty or blank list allows nobody, nor does an unknown platform.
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

// Adapter contract: verify the request signature first, then call authorize(). On null reply
// REFUSAL_MESSAGE with no Drive or model call; otherwise pass the value to answerQuestion().
export function authorize(platform: Platform, userId: string, env: Env): Authorized | null {
  if (!isAllowed(platform, userId, env)) return null;
  // SAFETY: the brand has no runtime form; validity comes from the `issued` registry, not the shape.
  const value = Object.freeze({ platform }) as unknown as Authorized;
  issued.add(value);
  return value;
}

export function assertAuthorized(value: unknown): asserts value is Authorized {
  if (typeof value !== 'object' || value === null || !issued.has(value)) {
    throw new Error('Not authorized');
  }
}
