// Secrets come from `wrangler secret put`; the *_MODEL values are plain vars in wrangler.jsonc.
// A platform with missing secrets answers 404; at least one model provider is required.
export interface Env {
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_WEBHOOK_SECRET?: string;
  TELEGRAM_ALLOWED_USER_IDS?: string;

  SLACK_BOT_TOKEN?: string;
  SLACK_SIGNING_SECRET?: string;
  SLACK_ALLOWED_USER_IDS?: string;

  DISCORD_APPLICATION_ID?: string;
  DISCORD_PUBLIC_KEY?: string;
  DISCORD_BOT_TOKEN?: string;
  DISCORD_ALLOWED_USER_IDS?: string;

  GOOGLE_SERVICE_ACCOUNT_JSON: string;
  DRIVE_FOLDER_ID: string;

  GROQ_API_KEY?: string;
  GROQ_MODEL?: string;
  OPENROUTER_API_KEY?: string;
  OPENROUTER_MODEL?: string;
}
