import type { Env } from '../env';
import { getAccessToken } from './google-auth';
import { errorClass } from './log';

const DRIVE_API = 'https://www.googleapis.com/drive/v3/files';

export const MAX_FILES = 3;
export const MAX_FILE_CHARS = 8000;
export const MAX_TOTAL_CHARS = 20000;
/** Bytes consumed from any single read: 8,000 chars is at most 32,000 UTF-8 bytes. */
export const MAX_READ_BYTES = 32_768;
/** Non-Google files larger than this are skipped without a read (Drive reports `size`). */
export const MAX_SOURCE_BYTES = 2_000_000;
/** Per Drive request; the token call has its own. Keeps the pipeline inside the 30 s waitUntil. */
export const DRIVE_TIMEOUT_MS = 5_000;
const LIST_PAGE_SIZE = 10;
const MAX_KEYWORDS = 4;

export interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  parents?: string[];
  /** Bytes, as a decimal string; only present for non-Google files. */
  size?: string;
}

export interface DriveDocument {
  id: string;
  name: string;
  mimeType: string;
  text: string;
}

const EXPORT_TYPES: Record<string, string> = {
  'application/vnd.google-apps.document': 'text/plain',
  'application/vnd.google-apps.spreadsheet': 'text/csv', // first sheet only
  'application/vnd.google-apps.presentation': 'text/plain',
};

const STOPWORDS = new Set(
  (
    'a an and are as at be by can do does for from how i in is it of on or the this that to was what when where which who why will with you your ' +
    'el la los las un una unos unas de del y o en es son que como cual cuando donde quien por para con se su sus al lo'
  ).split(' '),
);

/** Escapes a value for use inside single quotes in a Drive query. */
export function escapeQueryValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

/** Up to MAX_KEYWORDS distinct non-stopword words from the question, in order. */
export function extractKeywords(question: string): string[] {
  const seen = new Set<string>();
  const words: string[] = [];
  for (const raw of question.split(/\s+/)) {
    const word = raw.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
    const lower = word.toLowerCase();
    if (word.length < 2 || STOPWORDS.has(lower) || seen.has(lower)) continue;
    seen.add(lower);
    words.push(word);
    if (words.length === MAX_KEYWORDS) break;
  }
  return words;
}

function isReadable(mimeType: string): boolean {
  return mimeType in EXPORT_TYPES || mimeType.startsWith('text/') || mimeType === 'application/json';
}

/** True for a non-Google file whose reported size exceeds the limit. A missing size is not skipped (Range bounds the read). */
function isTooLarge(file: DriveFile): boolean {
  if (file.mimeType in EXPORT_TYPES || file.size === undefined) return false;
  const size = Number(file.size);
  return Number.isFinite(size) && size > MAX_SOURCE_BYTES;
}

/**
 * Searches ONLY direct children of DRIVE_FOLDER_ID and reads up to MAX_FILES of them (S3).
 * Worst case subrequests: 1 token + 2 list + 3 reads = 6 (Workers Free allows 50).
 */
export async function searchAndReadDocuments(question: string, env: Env): Promise<DriveDocument[]> {
  const token = await getAccessToken(env);
  const folderId = env.DRIVE_FOLDER_ID;

  const keywords = extractKeywords(question);
  const fallbackTerms = question.trim().slice(0, 100);
  const terms = keywords.length > 0 ? keywords.join(' ') : fallbackTerms;
  if (terms === '') return [];

  let files = await listFiles(terms, folderId, token);
  if (files.length === 0 && keywords.length > 1) {
    // Drive ANDs the terms; retry with the single most specific (longest) keyword.
    const longest = [...keywords].sort((a, b) => b.length - a.length)[0]!;
    files = await listFiles(longest, folderId, token);
  }

  // Defense in depth: never read a file the folder does not directly contain.
  const candidates = files
    .filter((f) => Array.isArray(f.parents) && f.parents.includes(folderId) && isReadable(f.mimeType) && !isTooLarge(f))
    .slice(0, MAX_FILES);

  const texts = await Promise.all(candidates.map((file) => readFile(file, token)));

  const documents: DriveDocument[] = [];
  let remaining = MAX_TOTAL_CHARS;
  candidates.forEach((file, i) => {
    const text = texts[i];
    if (text === null || text === undefined || remaining <= 0) return;
    const clipped = text.slice(0, Math.min(MAX_FILE_CHARS, remaining));
    if (clipped.trim() === '') return;
    remaining -= clipped.length;
    documents.push({ id: file.id, name: file.name, mimeType: file.mimeType, text: clipped });
  });
  return documents;
}

async function listFiles(terms: string, folderId: string, token: string): Promise<DriveFile[]> {
  const q = `'${escapeQueryValue(folderId)}' in parents and trashed = false and fullText contains '${escapeQueryValue(terms)}'`;
  const params = new URLSearchParams({
    q,
    fields: 'files(id,name,mimeType,parents,size)',
    pageSize: String(LIST_PAGE_SIZE),
  });
  const response = await fetch(`${DRIVE_API}?${params}`, {
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(DRIVE_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Drive search failed: ${response.status}`);
  const data = (await response.json()) as { files?: DriveFile[] };
  return Array.isArray(data.files) ? data.files : [];
}

/**
 * Returns null when the file cannot be read (it is then skipped). Logs only the file id and
 * the HTTP status or error class: never the token, URL, file name or content.
 */
async function readFile(file: DriveFile, token: string): Promise<string | null> {
  const id = encodeURIComponent(file.id);
  const exportType = EXPORT_TYPES[file.mimeType];
  const url = exportType
    ? `${DRIVE_API}/${id}/export?${new URLSearchParams({ mimeType: exportType })}`
    : `${DRIVE_API}/${id}?alt=media`;
  const headers: Record<string, string> = { authorization: `Bearer ${token}` };
  // Exports do not support Range; media downloads do. Either way the body is cut below.
  if (!exportType) headers.range = `bytes=0-${MAX_READ_BYTES - 1}`;
  try {
    const response = await fetch(url, { headers, signal: AbortSignal.timeout(DRIVE_TIMEOUT_MS) });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      console.warn(`drive read failed: file=${file.id} status=${response.status}`);
      return null;
    }
    return await readBounded(response, MAX_READ_BYTES);
  } catch (error) {
    console.warn(`drive read failed: file=${file.id} error=${errorClass(error)}`);
    return null;
  }
}

/** Reads at most `maxBytes` of the body, cancels the rest, and never decodes a half character. */
async function readBounded(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const bytes = new Uint8Array(maxBytes);
  let length = 0;
  let truncated = false;
  try {
    while (length < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      const take = Math.min(value.length, maxBytes - length);
      bytes.set(value.subarray(0, take), length);
      length += take;
      if (take < value.length) truncated = true;
    }
    if (length >= maxBytes) truncated = true; // there may be more: do not wait to find out
  } finally {
    if (truncated) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  // stream: true keeps an incomplete trailing character out of the output instead of "�".
  return new TextDecoder().decode(bytes.subarray(0, length), { stream: truncated });
}
