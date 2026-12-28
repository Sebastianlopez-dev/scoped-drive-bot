/** Web Crypto helpers shared by every platform adapter. No dependencies. */

const encoder = new TextEncoder();

/**
 * Constant-time string comparison over UTF-8 bytes. The loop always covers the longer
 * input, so run time follows the longer input and does not reveal where the first
 * difference is. The length of the inputs themselves is not hidden.
 *
 * Returns false when either side is empty: an empty value is never a valid secret or
 * signature, so "" === "" must not authenticate anything.
 */
export function timingSafeEqual(a: string, b: string): boolean {
  const x = encoder.encode(a);
  const y = encoder.encode(b);
  if (x.length === 0 || y.length === 0) return false;
  const length = Math.max(x.length, y.length);
  let diff = x.length ^ y.length;
  for (let i = 0; i < length; i++) {
    diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  }
  return diff === 0;
}

export function bytesToHex(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return Array.from(view, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Returns null if the input is not an even-length hex string. */
export function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

/**
 * Lower-case hex HMAC-SHA256 of `message` keyed with `secret` (both UTF-8).
 * Rejects with Error('HMAC secret must not be empty') for an empty secret (Web Crypto
 * refuses zero-length keys). Adapters answer 404 before this point when a secret is unset.
 */
export async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  if (secret === '') throw new Error('HMAC secret must not be empty');
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return bytesToHex(await crypto.subtle.sign('HMAC', key, encoder.encode(message)));
}

/**
 * Verifies an Ed25519 signature (hex public key, hex signature) over a UTF-8
 * message. Returns false on any malformed input; never throws.
 */
export async function verifyEd25519(
  publicKeyHex: string,
  signatureHex: string,
  message: string,
): Promise<boolean> {
  try {
    const publicKey = hexToBytes(publicKeyHex);
    const signature = hexToBytes(signatureHex);
    if (!publicKey || !signature || publicKey.length !== 32 || signature.length !== 64) return false;
    const key = await crypto.subtle.importKey('raw', publicKey, 'Ed25519', false, ['verify']);
    return await crypto.subtle.verify('Ed25519', key, signature, encoder.encode(message));
  } catch {
    return false;
  }
}

/** 128 random bits as 32 hex chars. */
export function randomNonce(): string {
  return bytesToHex(crypto.getRandomValues(new Uint8Array(16)));
}
