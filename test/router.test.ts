import { afterEach, describe, expect, it } from 'vitest';
import worker from '../src/index';
import { makeCtx, makeEnv, mockFetch } from './helpers';

const call = (path: string, method: string) => {
  const { ctx } = makeCtx();
  return worker.fetch(new Request('https://bot.example' + path, { method }), makeEnv(), ctx);
};

describe('router', () => {
  const mock = mockFetch([]);
  afterEach(() => mock.restore());

  it('GET /health returns 200 ok', async () => {
    const res = await call('/health', 'GET');
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('ok');
  });

  it('unknown path returns 404', async () => {
    const res = await call('/nope', 'GET');
    expect(res.status).toBe(404);
  });

  it('wrong method on known paths returns 405 with Allow', async () => {
    const health = await call('/health', 'POST');
    expect(health.status).toBe(405);
    expect(health.headers.get('allow')).toBe('GET');
    for (const path of ['/telegram', '/slack/events', '/discord/interactions']) {
      const res = await call(path, 'GET');
      expect(res.status, path).toBe(405);
      expect(res.headers.get('allow'), path).toBe('POST');
    }
  });

  it('platform stubs return 404 not configured and make no outbound call', async () => {
    for (const path of ['/telegram', '/slack/events', '/discord/interactions']) {
      const res = await call(path, 'POST');
      expect(res.status, path).toBe(404);
      expect(await res.text(), path).toBe('not configured');
    }
    expect(mock.calls).toEqual([]);
  });
});
