import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetTokenCache } from '../../src/core/google-auth';
import {
  MAX_FILE_CHARS,
  MAX_FILES,
  MAX_TOTAL_CHARS,
  searchAndReadDocuments,
  type DriveFile,
} from '../../src/core/drive';
import { jsonResponse, makeWorkingEnv, mockFetch, textResponse, type FetchMock, type Route } from '../helpers';

const FOLDER = 'folder-123';
const DOC = 'application/vnd.google-apps.document';
const SHEET = 'application/vnd.google-apps.spreadsheet';
const SLIDES = 'application/vnd.google-apps.presentation';

function driveRoutes(files: DriveFile[], content: Record<string, string> = {}): Route[] {
  return [
    { match: 'oauth2.googleapis.com/token', respond: () => jsonResponse({ access_token: 'tkn', expires_in: 3600 }) },
    { match: '/drive/v3/files?', respond: () => jsonResponse({ files }) },
    {
      match: '/drive/v3/files/',
      respond: (call) => {
        const id = decodeURIComponent(/\/files\/([^/?]+)/.exec(call.url)![1]!);
        return textResponse(content[id] ?? 'content of ' + id);
      },
    },
  ];
}

const listCalls = (mock: FetchMock) => mock.calls.filter((c) => c.url.includes('/drive/v3/files?'));
const readCalls = (mock: FetchMock) => mock.calls.filter((c) => c.url.includes('/drive/v3/files/'));

describe('searchAndReadDocuments', () => {
  let mock: FetchMock;
  beforeEach(() => resetTokenCache());
  afterEach(() => mock.restore());

  it('lists direct children of the folder with the scoped query and bearer token', async () => {
    mock = mockFetch(driveRoutes([]));
    const env = await makeWorkingEnv({ DRIVE_FOLDER_ID: FOLDER });
    await searchAndReadDocuments('What is the vacation policy?', env);

    const list = listCalls(mock)[0]!;
    const url = new URL(list.url);
    expect(url.origin + url.pathname).toBe('https://www.googleapis.com/drive/v3/files');
    expect(url.searchParams.get('q')).toBe(
      "'folder-123' in parents and trashed = false and fullText contains 'vacation policy'",
    );
    expect(url.searchParams.get('fields')).toBe('files(id,name,mimeType,parents,size)');
    expect(list.method).toBe('GET');
    expect(list.headers.authorization).toBe('Bearer tkn');
  });

  it('retries once with the single longest keyword when the full query finds nothing', async () => {
    let n = 0;
    mock = mockFetch([
      { match: 'oauth2.googleapis.com/token', respond: () => jsonResponse({ access_token: 't', expires_in: 3600 }) },
      {
        match: '/drive/v3/files?',
        respond: () =>
          jsonResponse({ files: n++ === 0 ? [] : [{ id: 'a', name: 'A.txt', mimeType: 'text/plain', parents: [FOLDER] }] }),
      },
      { match: '/drive/v3/files/a', respond: () => textResponse('hello') },
    ]);
    const env = await makeWorkingEnv({ DRIVE_FOLDER_ID: FOLDER });
    const docs = await searchAndReadDocuments('vacation policy', env);
    const qs = listCalls(mock).map((c) => new URL(c.url).searchParams.get('q'));
    expect(qs).toHaveLength(2);
    expect(qs[1]).toBe("'folder-123' in parents and trashed = false and fullText contains 'vacation'");
    expect(docs.map((d) => d.name)).toEqual(['A.txt']);
  });

  it("escapes backslash and single quote in search terms", async () => {
    mock = mockFetch(driveRoutes([]));
    const env = await makeWorkingEnv({ DRIVE_FOLDER_ID: FOLDER });
    await searchAndReadDocuments("O'Brien a\\b", env);
    const q = new URL(listCalls(mock)[0]!.url).searchParams.get('q')!;
    expect(q).toContain("fullText contains 'O\\'Brien a\\\\b'");
  });

  it('routes by mime type: export for Docs/Sheets/Slides, alt=media for text and JSON', async () => {
    const files: DriveFile[] = [
      { id: 'doc', name: 'D', mimeType: DOC, parents: [FOLDER] },
      { id: 'sheet', name: 'S', mimeType: SHEET, parents: [FOLDER] },
      { id: 'slides', name: 'P', mimeType: SLIDES, parents: [FOLDER] },
    ];
    mock = mockFetch(driveRoutes(files));
    const env = await makeWorkingEnv({ DRIVE_FOLDER_ID: FOLDER });
    const docs = await searchAndReadDocuments('anything', env);
    expect(docs.map((d) => d.name)).toEqual(['D', 'S', 'P']);
    expect(readCalls(mock).map((c) => c.url)).toEqual([
      'https://www.googleapis.com/drive/v3/files/doc/export?mimeType=text%2Fplain',
      'https://www.googleapis.com/drive/v3/files/sheet/export?mimeType=text%2Fcsv',
      'https://www.googleapis.com/drive/v3/files/slides/export?mimeType=text%2Fplain',
    ]);
    for (const c of readCalls(mock)) expect(c.headers.authorization).toBe('Bearer tkn');
  });

  it('reads plain text and JSON files with alt=media', async () => {
    mock = mockFetch(
      driveRoutes([
        { id: 'txt', name: 'notes.txt', mimeType: 'text/plain', parents: [FOLDER] },
        { id: 'md', name: 'r.md', mimeType: 'text/markdown', parents: [FOLDER] },
        { id: 'js', name: 'c.json', mimeType: 'application/json', parents: [FOLDER] },
      ]),
    );
    const env = await makeWorkingEnv({ DRIVE_FOLDER_ID: FOLDER });
    await searchAndReadDocuments('anything', env);
    expect(readCalls(mock).map((c) => c.url)).toEqual([
      'https://www.googleapis.com/drive/v3/files/txt?alt=media',
      'https://www.googleapis.com/drive/v3/files/md?alt=media',
      'https://www.googleapis.com/drive/v3/files/js?alt=media',
    ]);
  });

  it('skips unsupported types without reading them', async () => {
    mock = mockFetch(
      driveRoutes([
        { id: 'pdf', name: 'a.pdf', mimeType: 'application/pdf', parents: [FOLDER] },
        { id: 'img', name: 'a.png', mimeType: 'image/png', parents: [FOLDER] },
        { id: 'folder', name: 'sub', mimeType: 'application/vnd.google-apps.folder', parents: [FOLDER] },
        { id: 'ok', name: 'ok.txt', mimeType: 'text/plain', parents: [FOLDER] },
      ]),
    );
    const env = await makeWorkingEnv({ DRIVE_FOLDER_ID: FOLDER });
    const docs = await searchAndReadDocuments('x', env);
    expect(docs.map((d) => d.name)).toEqual(['ok.txt']);
    expect(readCalls(mock)).toHaveLength(1);
  });

  it('double-checks parents: skips a file whose parents do not include the folder', async () => {
    mock = mockFetch(
      driveRoutes([
        { id: 'other', name: 'elsewhere.txt', mimeType: 'text/plain', parents: ['another-folder'] },
        { id: 'none', name: 'noparents.txt', mimeType: 'text/plain' },
        { id: 'both', name: 'both.txt', mimeType: 'text/plain', parents: ['another-folder', FOLDER] },
      ]),
    );
    const env = await makeWorkingEnv({ DRIVE_FOLDER_ID: FOLDER });
    const docs = await searchAndReadDocuments('x', env);
    expect(docs.map((d) => d.name)).toEqual(['both.txt']);
    expect(readCalls(mock).map((c) => c.url)).toEqual(['https://www.googleapis.com/drive/v3/files/both?alt=media']);
  });

  it('reads at most MAX_FILES files', async () => {
    const files: DriveFile[] = Array.from({ length: 6 }, (_, i) => ({
      id: 'f' + i,
      name: 'f' + i + '.txt',
      mimeType: 'text/plain',
      parents: [FOLDER],
    }));
    mock = mockFetch(driveRoutes(files));
    const env = await makeWorkingEnv({ DRIVE_FOLDER_ID: FOLDER });
    const docs = await searchAndReadDocuments('x', env);
    expect(MAX_FILES).toBe(3);
    expect(docs).toHaveLength(3);
    expect(readCalls(mock)).toHaveLength(3);
  });

  it('caps each file and the total', async () => {
    const big = 'a'.repeat(50_000);
    const files: DriveFile[] = ['a', 'b', 'c'].map((id) => ({ id, name: id + '.txt', mimeType: 'text/plain', parents: [FOLDER] }));
    mock = mockFetch(driveRoutes(files, { a: big, b: big, c: big }));
    const env = await makeWorkingEnv({ DRIVE_FOLDER_ID: FOLDER });
    const docs = await searchAndReadDocuments('x', env);
    expect(MAX_FILE_CHARS).toBe(8000);
    expect(MAX_TOTAL_CHARS).toBe(20000);
    for (const d of docs) expect(d.text.length).toBeLessThanOrEqual(MAX_FILE_CHARS);
    const total = docs.reduce((n, d) => n + d.text.length, 0);
    expect(total).toBeLessThanOrEqual(MAX_TOTAL_CHARS);
    expect(docs[0]!.text.length).toBe(MAX_FILE_CHARS);
  });

  it('enforces the total cap when files are individually under the per-file cap', async () => {
    // 3 x 7500 = 22,500 > 20,000: last one is cut to the remaining 5,000.
    const body = 'z'.repeat(7500);
    const files: DriveFile[] = ['a', 'b', 'c'].map((id) => ({ id, name: id, mimeType: 'text/plain', parents: [FOLDER] }));
    mock = mockFetch(driveRoutes(files, { a: body, b: body, c: body }));
    const env = await makeWorkingEnv({ DRIVE_FOLDER_ID: FOLDER });
    const docs = await searchAndReadDocuments('x', env);
    expect(docs.map((d) => d.text.length)).toEqual([7500, 7500, 5000]);
  });

  it('skips a file whose read fails and keeps the others', async () => {
    mock = mockFetch([
      ...driveRoutes([
        { id: 'bad', name: 'bad.txt', mimeType: 'text/plain', parents: [FOLDER] },
        { id: 'good', name: 'good.txt', mimeType: 'text/plain', parents: [FOLDER] },
      ]).slice(0, 2),
      { match: '/files/bad', respond: () => textResponse('forbidden', 403) },
      { match: '/files/good', respond: () => textResponse('fine') },
    ]);
    const env = await makeWorkingEnv({ DRIVE_FOLDER_ID: FOLDER });
    const docs = await searchAndReadDocuments('x', env);
    expect(docs).toEqual([{ id: 'good', name: 'good.txt', mimeType: 'text/plain', text: 'fine' }]);
  });

  it('throws when the list request fails', async () => {
    mock = mockFetch([
      { match: 'oauth2.googleapis.com/token', respond: () => jsonResponse({ access_token: 't', expires_in: 3600 }) },
      { match: '/drive/v3/files?', respond: () => textResponse('boom', 500) },
    ]);
    const env = await makeWorkingEnv({ DRIVE_FOLDER_ID: FOLDER });
    await expect(searchAndReadDocuments('x', env)).rejects.toThrow(/500/);
  });

  it('keeps total subrequests well under 50', async () => {
    const files: DriveFile[] = Array.from({ length: 10 }, (_, i) => ({ id: 'f' + i, name: 'f' + i, mimeType: 'text/plain', parents: [FOLDER] }));
    mock = mockFetch(driveRoutes(files));
    const env = await makeWorkingEnv({ DRIVE_FOLDER_ID: FOLDER });
    await searchAndReadDocuments('x', env);
    expect(mock.calls.length).toBeLessThanOrEqual(8);
  });
});
