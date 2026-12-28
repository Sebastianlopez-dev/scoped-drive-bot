import type { Env } from '../env';
import { errorClass } from './log';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

/** Per provider attempt. */
export const LLM_TIMEOUT_MS = 20_000;
/** All providers together: Groq plus the fallback must fit the 30 s waitUntil budget with room to reply. */
export const LLM_DEADLINE_MS = 25_000;
/** Replies are cut to a few thousand characters by the adapters anyway. */
export const LLM_MAX_TOKENS = 2048;

interface Provider {
  name: string;
  url: string;
  apiKey: string;
  model: string;
}

function configuredProviders(env: Env): Provider[] {
  const providers: Provider[] = [];
  if (env.GROQ_API_KEY) {
    providers.push({
      name: 'groq',
      url: 'https://api.groq.com/openai/v1/chat/completions',
      apiKey: env.GROQ_API_KEY,
      model: env.GROQ_MODEL || 'openai/gpt-oss-120b',
    });
  }
  if (env.OPENROUTER_API_KEY) {
    providers.push({
      name: 'openrouter',
      url: 'https://openrouter.ai/api/v1/chat/completions',
      apiKey: env.OPENROUTER_API_KEY,
      model: env.OPENROUTER_MODEL || 'openrouter/free',
    });
  }
  return providers;
}

/**
 * OpenAI-compatible chat completion (S5). Groq first, then OpenRouter on non-2xx,
 * network error, timeout, or an empty answer. The request never contains `tools`:
 * the model cannot take any action (S4).
 *
 * One deadline covers all providers: `deadlineAt` (epoch ms, default now + LLM_DEADLINE_MS).
 * Each attempt gets min(LLM_TIMEOUT_MS, time left); no attempt starts after the deadline.
 * Failures are logged as provider name plus HTTP status or error class, nothing else.
 */
export async function chatCompletion(
  messages: ChatMessage[],
  env: Env,
  deadlineAt: number = Date.now() + LLM_DEADLINE_MS,
): Promise<string> {
  const providers = configuredProviders(env);
  if (providers.length === 0) throw new Error('No model provider configured');

  for (const provider of providers) {
    const remaining = deadlineAt - Date.now();
    if (remaining <= 0) break;
    try {
      const response = await fetch(provider.url, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${provider.apiKey}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ model: provider.model, messages, max_tokens: LLM_MAX_TOKENS }),
        signal: AbortSignal.timeout(Math.min(LLM_TIMEOUT_MS, remaining)),
      });
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        console.warn(`model provider failed: provider=${provider.name} status=${response.status}`);
        continue;
      }
      const data = (await response.json()) as { choices?: { message?: { content?: unknown } }[] };
      const content = data.choices?.[0]?.message?.content;
      if (typeof content === 'string' && content.trim() !== '') return content;
      console.warn(`model provider failed: provider=${provider.name} empty or unusable response`);
    } catch (error) {
      // network error or timeout: try the next provider
      console.warn(`model provider failed: provider=${provider.name} error=${errorClass(error)}`);
    }
  }
  throw new Error('All model providers failed');
}
