/**
 * Worker bindings. Secrets are set with `wrangler secret put`; GROQ_MODEL and
 * OPENROUTER_MODEL are plain vars in wrangler.jsonc.
 *
 * Platform and provider values are optional: a platform whose secrets are
 * missing answers 404, and at least one model provider must be configured.
 */
export interface Env {
  // Telegram
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_WEBHOOK_SECRET?: string;
  TELEGRAM_ALLOWED_USER_IDS?: string;

  // Slack
  SLACK_BOT_TOKEN?: string;
  SLACK_SIGNING_SECRET?: string;
  SLACK_ALLOWED_USER_IDS?: string;

  // Discord
  DISCORD_APPLICATION_ID?: string;
  DISCORD_PUBLIC_KEY?: string;
  DISCORD_BOT_TOKEN?: string;
  DISCORD_ALLOWED_USER_IDS?: string;

  // Google Drive (read-only service account + the single folder it may read)
  GOOGLE_SERVICE_ACCOUNT_JSON: string;
  DRIVE_FOLDER_ID: string;

  // Model providers (OpenAI-compatible); at least one key is required
  GROQ_API_KEY?: string;
  GROQ_MODEL?: string;
  OPENROUTER_API_KEY?: string;
  OPENROUTER_MODEL?: string;
}
