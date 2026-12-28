import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { answerQuestion, NO_DOCUMENTS_MESSAGE, redactSecrets } from '../../src/core/answer';
import { resetTokenCache } from '../../src/core/google-auth';
import { authFor, FAKE_SECRETS, getSharedServiceAccount, makeEnv, makeWorkingEnv, mockFetch, standardBackendRoutes, type FetchMock } from '../helpers';

const FOLDER = 'folder-123';
const modelCalls = (mock: FetchMock) => mock.calls.filter((c) => c.url.includes('api.groq.com') || c.url.includes('openrouter.ai'));

describe('answerQuestion', () => {
  let mock: FetchMock;
  beforeEach(() => resetTokenCache());
  afterEach(() => mock.restore());

  it('searches Drive, asks the model with the documents, and returns the answer', async () => {
    mock = mockFetch(
      standardBackendRoutes({
        folderId: FOLDER,
        answer: 'The limit is 25 days (handbook.txt).',
        files: [{ id: 'h', name: 'handbook.txt', mimeType: 'text/plain', content: 'Vacation limit: 25 days.' }],
      }),
    );
    const env = await makeWorkingEnv({ GROQ_API_KEY: 'g-key', OPENROUTER_API_KEY: undefined });
    expect(await answerQuestion('vacation limit?', env, authFor(env))).toBe('The limit is 25 days (handbook.txt).');
    const [call] = modelCalls(mock);
    expect(call!.body).toContain('Vacation limit: 25 days.');
    expect(call!.body).toContain('handbook.txt');
  });

  it('returns a fixed message and makes no model call when no documents match', async () => {
    mock = mockFetch(standardBackendRoutes({ folderId: FOLDER, files: [] }));
    const env = await makeWorkingEnv();
    expect(await answerQuestion('anything', env, authFor(env))).toBe(NO_DOCUMENTS_MESSAGE);
    expect(modelCalls(mock)).toHaveLength(0);
  });

  it('also treats only-unsupported or out-of-folder files as no documents', async () => {
    mock = mockFetch(
      standardBackendRoutes({
        folderId: FOLDER,
        files: [
          { id: 'p', name: 'a.pdf', mimeType: 'application/pdf', content: 'pdf' },
          { id: 'o', name: 'o.txt', mimeType: 'text/plain', parents: ['elsewhere'], content: 'secret elsewhere' },
        ],
      }),
    );
    const env = await makeWorkingEnv();
    expect(await answerQuestion('anything', env, authFor(env))).toBe(NO_DOCUMENTS_MESSAGE);
    expect(modelCalls(mock)).toHaveLength(0);
    expect(mock.calls.some((c) => c.url.includes('/files/o'))).toBe(false);
  });

  it('never sends any env secret to the model, even if a document or the question contains one', async () => {
    const sa = await getSharedServiceAccount();
    const env = await makeWorkingEnv({ SLACK_SIGNING_SECRET: 'slack-signing-secret-value' });
    mock = mockFetch(
      standardBackendRoutes({
        folderId: FOLDER,
        files: [
          {
            id: 'd',
            name: 'config.txt',
            mimeType: 'text/plain',
            content: ['token ' + FAKE_SECRETS.GROQ_API_KEY, 'bot ' + FAKE_SECRETS.TELEGRAM_BOT_TOKEN, 'ok data'].join('\n'),
          },
        ],
      }),
    );
    await answerQuestion('what is ' + FAKE_SECRETS.SLACK_BOT_TOKEN + ' ?', env, authFor(env));
    const [call] = modelCalls(mock);
    expect(call).toBeDefined();
    for (const value of [
      ...Object.values(FAKE_SECRETS),
      'slack-signing-secret-value',
      env.GOOGLE_SERVICE_ACCOUNT_JSON,
      sa.privateKeyPem,
    ]) {
      expect(call!.body, value.slice(0, 20)).not.toContain(value);
    }
    expect(call!.body).toContain('ok data');
    expect(call!.body).toContain('[redacted]');
    expect(call!.headers.authorization).toBe('Bearer ' + FAKE_SECRETS.GROQ_API_KEY); // auth header is not the body
  });

  it('redacts secrets the model emits in its answer', async () => {
    mock = mockFetch(
      standardBackendRoutes({
        folderId: FOLDER,
        answer: 'Sure: key=' + FAKE_SECRETS.GROQ_API_KEY + ' and ' + FAKE_SECRETS.TELEGRAM_WEBHOOK_SECRET,
        files: [{ id: 'd', name: 'd.txt', mimeType: 'text/plain', content: 'data' }],
      }),
    );
    const env = await makeWorkingEnv();
    const out = await answerQuestion('q', env, authFor(env));
    expect(out).toBe('Sure: key=[redacted] and [redacted]');
  });

  it('sends no tools field to the model', async () => {
    mock = mockFetch(standardBackendRoutes({ folderId: FOLDER, files: [{ id: 'd', name: 'd', mimeType: 'text/plain', content: 'x' }] }));
    const env = await makeWorkingEnv();
    await answerQuestion('q', env, authFor(env));
    expect(modelCalls(mock)[0]!.json()).not.toHaveProperty('tools');
  });
});

describe('redactSecrets', () => {
  it('replaces every configured secret value, longest first, and leaves other text', () => {
    const env = makeEnv({ GROQ_API_KEY: 'abcd-1234', TELEGRAM_BOT_TOKEN: 'abcd-1234-extra' });
    expect(redactSecrets('x abcd-1234-extra y abcd-1234 z', env)).toBe('x [redacted] y [redacted] z');
  });

  it('redacts the private key as PEM, escaped-newline form, and body, and the whole service account JSON', async () => {
    const sa = await getSharedServiceAccount();
    const env = makeEnv({ GOOGLE_SERVICE_ACCOUNT_JSON: sa.json });
    const body = sa.privateKeyPem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
    for (const leaked of [sa.privateKeyPem, sa.privateKeyPem.replace(/\n/g, '\\n'), body, sa.json]) {
      const out = redactSecrets('before ' + leaked + ' after', env);
      expect(out).not.toContain(body.slice(0, 40));
      expect(out).toContain('[redacted]');
    }
  });

  it('ignores unset and empty secrets', () => {
    const env = makeEnv({ GROQ_API_KEY: '', OPENROUTER_API_KEY: undefined, SLACK_BOT_TOKEN: undefined });
    expect(redactSecrets('hello world', env)).toBe('hello world');
  });
});
