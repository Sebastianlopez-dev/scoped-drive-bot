import type { Env } from '../env';

// Placeholder: replaced by the discord adapter task.
export async function handleDiscord(
  _request: Request,
  _env: Env,
  _ctx: ExecutionContext,
): Promise<Response> {
  return new Response('not configured', { status: 404 });
}
