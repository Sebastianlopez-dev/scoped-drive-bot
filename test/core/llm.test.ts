import { afterEach, describe, expect, it } from 'vitest';
import { chatCompletion, type ChatMessage } from '../../src/core/llm';
import { jsonResponse, makeEnv, mockFetch, textResponse, type FetchMock } from '../helpers';

const MESSAGES: ChatMessage[] = [
  { role: 'system', content: 'sys' },
  { role: 'user', content: 'hi' },
];
const ok = (content: string) => jsonResponse({ choices: [{ message: { role: 'assistant', content } }] });
const GROQ = 'https://api.groq.com/openai/v1/chat/completions';
const OPENROUTER = 'https://openrouter.ai/api/v1/chat/completions';

describe('chatCompletion', () => {
  let mock: FetchMock;
  afterEach(() => mock.restore());

  it('uses Groq first when configured', async () => {
    mock = mockFetch([{ match: GROQ, respond: () => ok('from groq') }]);
    const env = makeEnv({ GROQ_API_KEY: 'g-key', OPENROUTER_API_KEY: 'o-key', GROQ_MODEL: 'm-groq' });
    expect(await chatCompletion(MESSAGES, env)).toBe('from groq');
    expect(mock.calls).toHaveLength(1);
    const call = mock.calls[0]!;
    expect(call.url).toBe(GROQ);
    expect(call.method).toBe('POST');
    expect(call.headers.authorization).toBe('Bearer g-key');
    expect(call.headers['content-type']).toContain('application/json');
    expect(call.json()).toMatchObject({ model: 'm-groq', messages: MESSAGES });
    expect(call.signal).toBeInstanceOf(AbortSignal);
  });

  it('defaults the Groq model when GROQ_MODEL is unset', async () => {
    mock = mockFetch([{ match: GROQ, respond: () => ok('x') }]);
    await chatCompletion(MESSAGES, makeEnv({ GROQ_API_KEY: 'g', OPENROUTER_API_KEY: undefined, GROQ_MODEL: undefined }));
    expect(mock.calls[0]!.json<{ model: string }>().model).toBe('openai/gpt-oss-120b');
  });

  it('falls back to OpenRouter on a Groq 500', async () => {
    mock = mockFetch([
      { match: GROQ, respond: () => textResponse('upstream', 500) },
      { match: OPENROUTER, respond: () => ok('from openrouter') },
    ]);
    const env = makeEnv({ GROQ_API_KEY: 'g-key', OPENROUTER_API_KEY: 'o-key', OPENROUTER_MODEL: 'm-or' });
    expect(await chatCompletion(MESSAGES, env)).toBe('from openrouter');
    expect(mock.calls.map((c) => c.url)).toEqual([GROQ, OPENROUTER]);
    expect(mock.calls[1]!.headers.authorization).toBe('Bearer o-key');
    expect(mock.calls[1]!.json()).toMatchObject({ model: 'm-or' });
  });

  it('defaults the OpenRouter model when OPENROUTER_MODEL is unset', async () => {
    mock = mockFetch([{ match: OPENROUTER, respond: () => ok('x') }]);
    await chatCompletion(MESSAGES, makeEnv({ GROQ_API_KEY: undefined, OPENROUTER_API_KEY: 'o', OPENROUTER_MODEL: undefined }));
    expect(mock.calls[0]!.json<{ model: string }>().model).toBe('openrouter/free');
  });

  it('falls back on a network error and on a timeout', async () => {
    mock = mockFetch([
      { match: GROQ, respond: () => Promise.reject(new DOMException('timed out', 'TimeoutError')) },
      { match: OPENROUTER, respond: () => ok('recovered') },
    ]);
    const env = makeEnv({ GROQ_API_KEY: 'g', OPENROUTER_API_KEY: 'o' });
    expect(await chatCompletion(MESSAGES, env)).toBe('recovered');
  });

  it('falls back when the response has no usable content', async () => {
    mock = mockFetch([
      { match: GROQ, respond: () => jsonResponse({ choices: [] }) },
      { match: OPENROUTER, respond: () => ok('second') },
    ]);
    expect(await chatCompletion(MESSAGES, makeEnv({ GROQ_API_KEY: 'g', OPENROUTER_API_KEY: 'o' }))).toBe('second');
  });

  it('works with only OpenRouter configured', async () => {
    mock = mockFetch([{ match: OPENROUTER, respond: () => ok('only or') }]);
    const env = makeEnv({ GROQ_API_KEY: undefined, OPENROUTER_API_KEY: 'o' });
    expect(await chatCompletion(MESSAGES, env)).toBe('only or');
    expect(mock.calls.map((c) => c.url)).toEqual([OPENROUTER]);
  });

  it('throws without any request when no provider is configured', async () => {
    mock = mockFetch([]);
    const env = makeEnv({ GROQ_API_KEY: undefined, OPENROUTER_API_KEY: '' });
    await expect(chatCompletion(MESSAGES, env)).rejects.toThrow(/no model provider/i);
    expect(mock.calls).toEqual([]);
  });

  it('throws when every configured provider fails', async () => {
    mock = mockFetch([
      { match: GROQ, respond: () => textResponse('x', 500) },
      { match: OPENROUTER, respond: () => textResponse('x', 502) },
    ]);
    const env = makeEnv({ GROQ_API_KEY: 'g', OPENROUTER_API_KEY: 'o' });
    const error = await chatCompletion(MESSAGES, env).then(
      () => undefined,
      (e: Error) => e,
    );
    expect(error?.message).toMatch(/all model providers failed/i);
    expect(error?.message).not.toContain('g-key');
  });

  it('never sends a tools field (or tool_choice / functions)', async () => {
    mock = mockFetch([
      { match: GROQ, respond: () => textResponse('x', 500) },
      { match: OPENROUTER, respond: () => ok('x') },
    ]);
    await chatCompletion(MESSAGES, makeEnv({ GROQ_API_KEY: 'g', OPENROUTER_API_KEY: 'o' }));
    for (const call of mock.calls) {
      const body = call.json<Record<string, unknown>>();
      expect(body).not.toHaveProperty('tools');
      expect(body).not.toHaveProperty('tool_choice');
      expect(body).not.toHaveProperty('functions');
    }
  });
});
