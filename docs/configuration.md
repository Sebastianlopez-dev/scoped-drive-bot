# Configuration and testing

## Prerequisites

- Node 24 and a Cloudflare account.
- A Google Cloud project with the Drive API enabled and a service account with a JSON key. Share one Drive folder with the service account email as Viewer.
- At least one model key: Groq or OpenRouter.

Put the service account JSON on one line in `GOOGLE_SERVICE_ACCOUNT_JSON`, for example with `jq -c . key.json`.

## Variables

Secrets are set with `npx wrangler secret put <NAME>` (locally in `.dev.vars`). `GROQ_MODEL` and `OPENROUTER_MODEL` are plain vars in `wrangler.jsonc`. A platform is enabled only when its required values are set; otherwise its route returns 404.

| Name | Required | Purpose |
|---|---|---|
| `GOOGLE_SERVICE_ACCOUNT_JSON` | Yes | Service account key, one line. Signs the JWT for `drive.readonly`. |
| `DRIVE_FOLDER_ID` | Yes | The only folder searched and read (direct children). |
| `GROQ_API_KEY` | One of the two | Primary model provider. |
| `GROQ_MODEL` | No | Groq model, default `openai/gpt-oss-120b`. |
| `OPENROUTER_API_KEY` | One of the two | Fallback provider (or the only one). |
| `OPENROUTER_MODEL` | No | OpenRouter model, default `openrouter/free`. |
| `TELEGRAM_BOT_TOKEN` | For Telegram | Bot token, used to send replies. |
| `TELEGRAM_WEBHOOK_SECRET` | For Telegram | Expected `X-Telegram-Bot-Api-Secret-Token` value. |
| `TELEGRAM_ALLOWED_USER_IDS` | For Telegram | Comma-separated numeric user IDs. |
| `SLACK_BOT_TOKEN` | For Slack | `xoxb-` token, used for `chat.postMessage`. |
| `SLACK_SIGNING_SECRET` | For Slack | Verifies `X-Slack-Signature`. |
| `SLACK_ALLOWED_USER_IDS` | For Slack | Comma-separated member IDs. |
| `DISCORD_APPLICATION_ID` | For Discord | Used to edit the deferred reply. |
| `DISCORD_PUBLIC_KEY` | For Discord | Ed25519 key that verifies interactions. |
| `DISCORD_BOT_TOKEN` | For the command script | Used by `scripts/register-discord-command.mjs`, not by the Worker. |
| `DISCORD_ALLOWED_USER_IDS` | For Discord | Comma-separated user IDs. |

## Limits

- Search lists the first 10 results and reads at most 3 files (8,000 characters each, 20,000 total); reads stop at 32 KB and files over 2 MB are skipped.
- Readable types: Google Docs, Sheets (first sheet as CSV), Slides, `text/*` and JSON.
- Workers Free plan: 10 ms CPU, 50 subrequests (a question uses at most 6), `waitUntil` up to 30 s. Drive and token calls time out after 5 s, the whole answer has a 28 s budget, and questions over 1,000 characters are refused.
- Replies go to the chat or channel where the question was asked.

## Testing

```sh
npm test            # vitest run
npm run typecheck   # tsc --noEmit
```

CI (`.github/workflows/ci.yml`) runs both on every push and pull request with Node 24: 12 files, 231 tests at the time of writing. Tests call the Worker's `fetch(request, env, ctx)` with really signed requests and assert status, body, and that rejected requests make no outbound call. Suites cover the router, crypto helpers (RFC 4231 HMAC vector, Ed25519), the allowlist, service account auth, Drive search and caps, the model client with fallback, prompt construction against a malicious document, secret redaction, each adapter, and the security hardening suite (`test/core/security-extra.test.ts`).

Mocked at `fetch`: Drive, the Google token endpoint, Groq, OpenRouter, and the Telegram, Slack and Discord APIs. Not covered: live services, the workerd runtime, and real model behavior.
