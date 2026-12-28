// Registers the Worker as the Telegram webhook (Node 24, no dependencies).
// Usage: node --env-file=.dev.vars scripts/set-telegram-webhook.mjs https://<worker>.workers.dev
// Reads TELEGRAM_BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET and PUBLIC_BASE_URL (or the first argument).
// Prints only ok/description. The token is never printed.

const token = process.env.TELEGRAM_BOT_TOKEN;
const webhookSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
const base = (process.argv[2] ?? process.env.PUBLIC_BASE_URL ?? '').replace(/\/+$/, '');

const missing = [
  !token && 'TELEGRAM_BOT_TOKEN',
  !webhookSecret && 'TELEGRAM_WEBHOOK_SECRET',
  !base && 'PUBLIC_BASE_URL (or first argument)',
].filter(Boolean);
if (missing.length > 0) {
  console.error(`Missing: ${missing.join(', ')}`);
  process.exit(2);
}
if (!base.startsWith('https://')) {
  console.error('The base URL must start with https:// (Telegram only calls HTTPS webhooks).');
  process.exit(2);
}

try {
  const response = await fetch(`https://api.telegram.org/bot${token}/setWebhook`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      url: `${base}/telegram`,
      secret_token: webhookSecret,
      allowed_updates: ['message'],
      drop_pending_updates: true,
    }),
  });
  const result = await response.json();
  console.log(`ok: ${result.ok}`);
  console.log(`description: ${result.description ?? '(none)'}`);
  process.exit(result.ok ? 0 : 1);
} catch {
  // Do not print the error: its message can include the request URL, which holds the token.
  console.error('Request to the Telegram API failed.');
  process.exit(1);
}
