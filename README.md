# Scoped Drive Bot

**A read-only Google Drive Q&A bot for Telegram, Slack and Discord that you can hand to other people without handing them your personal agent.**

Scoped Drive Bot is a Cloudflare Worker that answers questions from the documents in one shared Google Drive folder, and does nothing else. Each platform sends signed webhooks to the Worker; the Worker verifies the signature, checks a per-platform allowlist of user IDs (an empty list allows nobody), searches only the direct children of one folder through a read-only service account, and asks Groq (OpenRouter as fallback) to answer from those documents with no tools and no write action. The test suite has 229 tests in 12 files, all passing under Node with Drive, model and platform APIs mocked at `fetch`; they use real HMAC and Ed25519 signatures and prove the deterministic parts (signature checks, deny by default, folder scoping, prompt construction, secret redaction), but they cannot prove that a model obeys its prompt, and nothing has been run yet against live Telegram, Slack, Discord or Drive, or inside the Workers runtime (workerd). An independent security verification and per-commit code review found issues (redaction edge cases, unbounded reads, missing deadlines, and a regular expression that could backtrack exponentially on hostile documents); they are fixed and pinned by tests, but treat the repository as a reviewed prototype, not a deployed service. For a reviewer, it shows least-privilege design, request signature verification for three different platforms, prompt-injection defenses mapped to OWASP LLM01:2025, and test-first development with an independent security review.

## Why not just use a general agent

General agents and connectors (Hermes, ChatGPT or Claude connectors) are built for one owner with broad tools, and many can be restricted with enough configuration. This bot starts from the other end: it has one job, no write path at all, one folder, and an allowlist that denies by default. Sharing it with a teammate or a client therefore gives them a small, fixed capability instead of a restricted copy of a large one. The trade-off is real: it does only Q&A over text documents and does not replace a general assistant.

## Architecture

```text
 Telegram --\                                   +--> Google Drive (one folder,
 Slack ------+--> adapters ---> allowlist ---> core    drive.readonly service account)
 Discord ---/    (signature     (deny by       pipeline
                  check)         default)        +--> Groq, then OpenRouter (no tools)
```

Request lifecycle:

1. The adapter reads the raw body and verifies the signature (Telegram secret header, Slack HMAC-SHA256 with a 5 minute window, Discord Ed25519). Failure returns 401 with no Drive or model call.
2. The adapter checks the sender against that platform's allowlist. A non-allowed user gets a fixed refusal and no Drive or model call.
3. The adapter acknowledges inside the platform's deadline (Slack 200, Discord deferred type 5, Telegram 200) and continues in `ctx.waitUntil`.
4. The core searches direct children of `DRIVE_FOLDER_ID` and reads at most 3 files, within per-file and total character caps.
5. The core wraps each document in a nonce-delimited block, redacts secrets, and asks the model, which gets no tools.
6. The core redacts secrets from the answer, the adapter shortens it to the platform limit (making Slack mentions and links inert, disabling Discord pings) and posts it. Failures send a fixed generic error.

Other routes: `GET /health` returns `ok`; a platform whose secrets are not set returns 404 on its route.

## Security model

Full analysis in [docs/threat-model.md](docs/threat-model.md). In short:

- **No write path.** The Drive scope is `drive.readonly`, the model request has no `tools`, and the bot only posts replies.
- **Signed requests only.** Telegram, Slack and Discord signatures are verified in constant time before anything else happens.
- **Deny by default.** Allowlists are per platform; missing, blank or empty means nobody.
- **One folder.** The query is scoped to the folder, user text is escaped, and every result's `parents` is checked again.
- **Untrusted documents.** Fixed system prompt, per-request nonce delimiters, delimiter neutralization, no tools, and secret redaction on input and output.
- **Authorization by construction.** The core only answers with an `Authorized` value that `authorize()` issues after the allowlist check, so an adapter cannot skip it.
- **Bounded work.** Drive reads stop at 32 KB, oversized files are skipped, and one 28 s budget covers Drive and both model providers, inside the 30 s `waitUntil` limit.
- **Secrets stay out of logs.** Failures log only non-sensitive facts (HTTP status, error class, provider name, file id), never tokens, questions, documents or answers.
- **Residual risk is documented**, including that a model can still be misled into a wrong answer.

## Quick start

Prerequisites: Node 24, a Cloudflare account, a Google Cloud service account whose JSON key you have and which has been shared one Drive folder as Viewer (enable the Drive API in its project), and at least one of a Groq or OpenRouter API key.

```sh
npm ci
npm test                          # 12 files, 229 tests at the time of writing
cp .dev.vars.example .dev.vars    # fill in real values; the file is git-ignored
npm run dev                       # wrangler dev
```

Put the service account JSON on one line in `GOOGLE_SERVICE_ACCOUNT_JSON` (for example with `jq -c . key.json`). To deploy, set each secret you use, then deploy:

```sh
npx wrangler secret put GOOGLE_SERVICE_ACCOUNT_JSON
npx wrangler secret put DRIVE_FOLDER_ID
npx wrangler secret put GROQ_API_KEY            # and/or OPENROUTER_API_KEY
# repeat for the secrets of each platform you enable (see the table below)
npm run deploy
```

Then follow the guide for each platform you want:

- [Telegram setup](docs/setup-telegram.md)
- [Slack setup](docs/setup-slack.md) (uses [docs/slack-app-manifest.yaml](docs/slack-app-manifest.yaml))
- [Discord setup](docs/setup-discord.md)

## Configuration

Secrets are set with `wrangler secret put`; `GROQ_MODEL` and `OPENROUTER_MODEL` are plain vars in `wrangler.jsonc`. A platform is enabled only when its required values are set; otherwise its route returns 404.

| Name | Required | Purpose |
|---|---|---|
| `GOOGLE_SERVICE_ACCOUNT_JSON` | Yes | Service account key, one line. Used to sign the JWT for `drive.readonly`. |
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
| `DISCORD_BOT_TOKEN` | For the command script | Used by `scripts/register-discord-command.mjs`, not by the Worker's request path. |
| `DISCORD_ALLOWED_USER_IDS` | For Discord | Comma-separated user IDs. |

## Testing

```sh
npm test            # vitest run
npm run typecheck   # tsc --noEmit
```

CI (`.github/workflows/ci.yml`) runs both on every push and pull request with Node 24. The current run is 12 files and 229 tests. The suites cover the router, the crypto helpers (RFC 4231 HMAC vector, Ed25519), the allowlist guard, service account auth, Drive search and caps, the model client with fallback, prompt construction against a malicious document, secret redaction, each adapter, and the security hardening suite (`test/core/security-extra.test.ts`: redaction variants, bounded reads, authorization, delimiter variants, deadlines, log content). Tests call the Worker's `fetch(request, env, ctx)` with signed requests and assert status, body and that rejected requests make no outbound call. Mocked boundaries: Drive, Google token endpoint, Groq, OpenRouter, and the Telegram, Slack and Discord APIs, all at `fetch`. Not covered: live services, the workerd runtime, and real model behavior.

## Known limitations

- Direct children of one folder only: no subfolders, no shared drives yet.
- Search lists the first 10 results and reads at most 3 files (8,000 characters each, 20,000 total).
- Sheets are exported as CSV, which contains only the first sheet.
- PDFs, images and other binary types are skipped. Readable types are Docs, Sheets, Slides, `text/*` and JSON.
- Workers Free limits apply: 10 ms CPU, 50 subrequests (a request uses at most 6), `waitUntil` up to 30 s. Drive and token calls time out after 5 s and the whole answer has a 28 s budget; questions over 1,000 characters are refused.
- No rate limiting and no audit log.
- Replies go to the chat or channel where the question was asked, so an allowed user can expose answers to others in that place.
- Not yet run against live services.

## Roadmap

- Per-user rate limiting and an audit log (Cloudflare D1; KV is too limited on the free plan).
- Recursive folder walk and shared-drive support.
- PDF text extraction.
- A deploy workflow in GitHub Actions.

## License

MIT, see [LICENSE](LICENSE).
