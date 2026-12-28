import type { Env } from '../env';

// Placeholder: replaced by the slack adapter task.
export async function handleSlack(
  _request: Request,
  _env: Env,
  _ctx: ExecutionContext,
): Promise<Response> {
  return new Response('not configured', { status: 404 });
}
