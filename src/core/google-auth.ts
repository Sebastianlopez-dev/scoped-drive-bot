import type { Env } from '../env';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.readonly';
/** The token exchange must not eat the 30 s waitUntil budget. */
export const TOKEN_TIMEOUT_MS = 5_000;
const REFRESH_MARGIN_MS = 60_000;
const encoder = new TextEncoder();

interface CachedToken {
  /** The service account JSON this token belongs to. */
  account: string;
  token: string;
  expiresAt: number;
}

let cached: CachedToken | undefined;

/** Clears the module-level token cache (tests). */
export function resetTokenCache(): void {
  cached = undefined;
}

/**
 * Access token for the read-only service account (S3). Signs an RS256 JWT with the
 * account key (Web Crypto, PKCS8) and exchanges it at the Google token endpoint.
 * Cached until 60 s before expiry.
 */
export async function getAccessToken(env: Env): Promise<string> {
  const now = Date.now();
  if (cached && cached.account === env.GOOGLE_SERVICE_ACCOUNT_JSON && now < cached.expiresAt - REFRESH_MARGIN_MS) {
    return cached.token;
  }

  const { clientEmail, privateKey } = parseServiceAccount(env.GOOGLE_SERVICE_ACCOUNT_JSON);
  const iat = Math.floor(now / 1000);
  const assertion = await signJwt(
    { alg: 'RS256', typ: 'JWT' },
    { iss: clientEmail, scope: DRIVE_SCOPE, aud: TOKEN_URL, iat, exp: iat + 3600 },
    privateKey,
  );

  const response = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }).toString(),
    signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Google token request failed: ${response.status}`);

  const data = (await response.json()) as { access_token?: unknown; expires_in?: unknown };
  if (typeof data.access_token !== 'string' || data.access_token === '') {
    throw new Error('Google token response had no access_token');
  }
  const expiresIn = typeof data.expires_in === 'number' ? data.expires_in : 3600;
  cached = {
    account: env.GOOGLE_SERVICE_ACCOUNT_JSON,
    token: data.access_token,
    expiresAt: now + expiresIn * 1000,
  };
  return data.access_token;
}

function parseServiceAccount(json: string): { clientEmail: string; privateKey: string } {
  let parsed: { client_email?: unknown; private_key?: unknown };
  try {
    parsed = JSON.parse(json) as typeof parsed;
  } catch {
    throw new Error('Invalid service account JSON');
  }
  if (typeof parsed.client_email !== 'string' || typeof parsed.private_key !== 'string') {
    throw new Error('Invalid service account JSON: client_email and private_key are required');
  }
  return { clientEmail: parsed.client_email, privateKey: parsed.private_key };
}

async function signJwt(
  header: Record<string, unknown>,
  claims: Record<string, unknown>,
  privateKeyPem: string,
): Promise<string> {
  const der = pemToDer(privateKeyPem);
  let key: CryptoKey;
  try {
    key = await crypto.subtle.importKey(
      'pkcs8',
      der,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['sign'],
    );
  } catch {
    throw new Error('Invalid service account private key');
  }
  const signingInput = `${base64url(encoder.encode(JSON.stringify(header)))}.${base64url(encoder.encode(JSON.stringify(claims)))}`;
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, encoder.encode(signingInput));
  return `${signingInput}.${base64url(new Uint8Array(signature))}`;
}

function pemToDer(pem: string): Uint8Array {
  const body = pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  try {
    return Uint8Array.from(atob(body), (c) => c.charCodeAt(0));
  } catch {
    throw new Error('Invalid service account private key');
  }
}

function base64url(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
