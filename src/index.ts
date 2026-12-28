import type { Env } from './env';
import { handleDiscord } from './platforms/discord';
import { handleSlack } from './platforms/slack';
import { handleTelegram } from './platforms/telegram';

type Handler = (request: Request, env: Env, ctx: ExecutionContext) => Promise<Response>;

const POST_ROUTES: Record<string, Handler> = {
  '/telegram': handleTelegram,
  '/slack/events': handleSlack,
  '/discord/interactions': handleDiscord,
};

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const { pathname } = new URL(request.url);

    if (pathname === '/health') {
      if (request.method !== 'GET') return methodNotAllowed('GET');
      return new Response('ok', { status: 200 });
    }

    const handler = POST_ROUTES[pathname];
    if (handler) {
      if (request.method !== 'POST') return methodNotAllowed('POST');
      return handler(request, env, ctx);
    }

    return new Response('not found', { status: 404 });
  },
};

function methodNotAllowed(allow: string): Response {
  return new Response('method not allowed', { status: 405, headers: { Allow: allow } });
}
