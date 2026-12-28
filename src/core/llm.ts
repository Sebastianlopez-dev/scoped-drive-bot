import type { Env } from '../env';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export const LLM_TIMEOUT_MS = 20_000;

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
 */
export async function chatCompletion(messages: ChatMessage[], env: Env): Promise<string> {
  const providers = configuredProviders(env);
  if (providers.length === 0) throw new Error('No model provider configured');

  for (const provider of providers) {
    try {
      const response = await fetch(provider.url, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${provider.apiKey}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ model: provider.model, messages }),
        signal: AbortSignal.timeout(LLM_TIMEOUT_MS),
      });
      if (!response.ok) continue;
      const data = (await response.json()) as { choices?: { message?: { content?: unknown } }[] };
      const content = data.choices?.[0]?.message?.content;
      if (typeof content === 'string' && content.trim() !== '') return content;
    } catch {
      // network error or timeout: try the next provider
    }
  }
  throw new Error('All model providers failed');
}
