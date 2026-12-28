# Deploy guide

Step by step, from zero to a bot answering in Telegram, Slack and Discord. You can skip a platform: its route simply stays at 404. Each stage ends with something you keep (a value or a working check). Details per platform: [Telegram](setup-telegram.md), [Slack](setup-slack.md), [Discord](setup-discord.md). All variables: [configuration.md](configuration.md).

## What you need before starting

| Service | What you need there | Cost | Values you end up with |
|---|---|---|---|
| Google Cloud | Project, Drive API enabled, service account with a JSON key, one shared Drive folder | Free | `GOOGLE_SERVICE_ACCOUNT_JSON`, `DRIVE_FOLDER_ID` |
| Groq and/or OpenRouter | An account and an API key (at least one) | Free tier | `GROQ_API_KEY` and/or `OPENROUTER_API_KEY` |
| Cloudflare | Account, Wrangler login, the deployed Worker | Workers Free plan | Worker URL `https://<name>.<subdomain>.workers.dev` |
| Telegram | A bot from BotFather, user IDs of allowed people | Free | `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `TELEGRAM_ALLOWED_USER_IDS` |
| Slack | A workspace where you can create apps | Free workspace is enough | `SLACK_BOT_TOKEN`, `SLACK_SIGNING_SECRET`, `SLACK_ALLOWED_USER_IDS` |
| Discord | A developer application and a server (or your own account) | Free | `DISCORD_APPLICATION_ID`, `DISCORD_PUBLIC_KEY`, `DISCORD_BOT_TOKEN`, `DISCORD_ALLOWED_USER_IDS` |
| GitHub (optional) | A repo, only if you want CI to run tests | Free | none |

## Stage 1: Local setup

1. Install Node 24.
2. Run:
   ```sh
   npm ci
   npm test
   cp .dev.vars.example .dev.vars
   ```
3. `.dev.vars` is git-ignored. You will fill it in as you collect values. The two helper scripts read it.

## Stage 2: Google Drive

1. In [Google Cloud Console](https://console.cloud.google.com/), create a project.
2. **APIs & Services > Library**: enable **Google Drive API**.
3. **IAM & Admin > Service Accounts**: create a service account. It needs no project roles.
4. Open it, go to **Keys > Add key > Create new key > JSON**, and download `key.json`. Some Google Workspace organizations block key creation by policy; a personal Google account usually does not.
5. In Google Drive, share the folder the bot may read with the service account email (`...@...iam.gserviceaccount.com`) as **Viewer**.
6. Folder ID: open the folder; the URL is `https://drive.google.com/drive/folders/<ID>`. That `<ID>` is `DRIVE_FOLDER_ID`.
7. Make the key one line: `jq -c . key.json`. That output is `GOOGLE_SERVICE_ACCOUNT_JSON`.
8. Put both in `.dev.vars`. Do not commit `key.json`; delete it once the secret is stored.

## Stage 3: Model key

Set at least one. If both are set, Groq answers first and OpenRouter is the fallback.

- Groq: create a key at [console.groq.com](https://console.groq.com). Value: `GROQ_API_KEY`. Default model `openai/gpt-oss-120b` (`GROQ_MODEL` in `wrangler.jsonc`).
- OpenRouter: create a key at [openrouter.ai](https://openrouter.ai). Value: `OPENROUTER_API_KEY`. Default model `openrouter/free` (`OPENROUTER_MODEL` in `wrangler.jsonc`).

The model names are plain vars in `wrangler.jsonc`, not secrets. Change them there if you want another model.

## Stage 4: Cloudflare

1. Create a free account at [dash.cloudflare.com](https://dash.cloudflare.com/).
2. `npx wrangler login` (opens the browser).
3. `npm run deploy`. The first time, Wrangler may ask you to register a `workers.dev` subdomain. It prints the Worker URL `https://<name>.<subdomain>.workers.dev` (the name is `scoped-drive-bot`). Keep it.
4. Set the shared secrets. Each command prompts for the value:
   ```sh
   npx wrangler secret put GOOGLE_SERVICE_ACCOUNT_JSON
   npx wrangler secret put DRIVE_FOLDER_ID
   npx wrangler secret put GROQ_API_KEY          # and/or OPENROUTER_API_KEY
   ```
5. Check: `curl https://<name>.<subdomain>.workers.dev/health` prints `ok`.

Each platform route (`/telegram`, `/slack/events`, `/discord/interactions`) returns 404 until that platform's secrets are set. That is expected, not a failure.

## Stage 5: Telegram

Route: `POST /telegram`. Needs `TELEGRAM_BOT_TOKEN` and `TELEGRAM_WEBHOOK_SECRET` on the Worker.

1. In Telegram, message [@BotFather](https://t.me/BotFather), send `/newbot`, and copy the token. That is `TELEGRAM_BOT_TOKEN`.
2. Each allowed person messages [@userinfobot](https://t.me/userinfobot) to get their numeric ID. Join them with commas: `TELEGRAM_ALLOWED_USER_IDS` (for example `111111111,222222222`).
3. Generate the webhook secret: `openssl rand -hex 32`. That is `TELEGRAM_WEBHOOK_SECRET`.
4. Set the three secrets on the Worker:
   ```sh
   npx wrangler secret put TELEGRAM_BOT_TOKEN
   npx wrangler secret put TELEGRAM_WEBHOOK_SECRET
   npx wrangler secret put TELEGRAM_ALLOWED_USER_IDS
   ```
5. Put `TELEGRAM_BOT_TOKEN` and `TELEGRAM_WEBHOOK_SECRET` (same values) in `.dev.vars`.
6. Register the webhook (needs the Worker URL):
   ```sh
   node --env-file=.dev.vars scripts/set-telegram-webhook.mjs https://<name>.<subdomain>.workers.dev
   ```
   It prints `ok: true` on success.
7. Test: send `/start` from an allowed account (you get help text), then ask a question about a document.

## Stage 6: Slack

Route: `POST /slack/events`. Needs both `SLACK_BOT_TOKEN` and `SLACK_SIGNING_SECRET` on the Worker. Slack verifies the Request URL only after the Worker has the signing secret, so secrets come before verification.

1. Open [api.slack.com/apps](https://api.slack.com/apps), **Create New App > From a manifest**, pick the workspace, paste `docs/slack-app-manifest.yaml`.
2. In the pasted manifest, replace `<subdomain>` in `request_url` with your workers.dev subdomain. If Slack cannot verify the URL while creating the app, continue; you verify it in step 7.
3. **Install App > Install to Workspace**.
4. Copy the **Bot User OAuth Token** (`xoxb-...`) from **OAuth & Permissions**. That is `SLACK_BOT_TOKEN`.
5. Copy the **Signing Secret** from **Basic Information**. That is `SLACK_SIGNING_SECRET`.
6. Collect member IDs: open each person's profile, three dots, **Copy member ID** (looks like `U0123ABCD`). Join with commas: `SLACK_ALLOWED_USER_IDS`. Then set all three on the Worker:
   ```sh
   npx wrangler secret put SLACK_BOT_TOKEN
   npx wrangler secret put SLACK_SIGNING_SECRET
   npx wrangler secret put SLACK_ALLOWED_USER_IDS
   ```
7. In **Event Subscriptions**, save or retry the Request URL. It must show **Verified**.
8. Test: send the bot a direct message with a question. In a channel, run `/invite @Drive Bot`, then mention the bot; it answers in a thread.

## Stage 7: Discord

Route: `POST /discord/interactions`. Needs `DISCORD_PUBLIC_KEY` and `DISCORD_APPLICATION_ID` on the Worker. Discord validates the Interactions Endpoint URL with a signed PING, so set those two secrets first.

1. Open [discord.com/developers/applications](https://discord.com/developers/applications), **New Application**.
2. On **General Information**, copy the **Application ID** (`DISCORD_APPLICATION_ID`) and the **Public Key** (`DISCORD_PUBLIC_KEY`).
3. On **Bot**, **Reset Token** and copy it (`DISCORD_BOT_TOKEN`). It is shown once.
4. User IDs: in Discord enable **Settings > Advanced > Developer Mode**, right-click a user, **Copy User ID**. Join with commas: `DISCORD_ALLOWED_USER_IDS`.
5. Set the secrets on the Worker:
   ```sh
   npx wrangler secret put DISCORD_APPLICATION_ID
   npx wrangler secret put DISCORD_PUBLIC_KEY
   npx wrangler secret put DISCORD_ALLOWED_USER_IDS
   ```
   `DISCORD_BOT_TOKEN` is used only by the register script, so it can live in `.dev.vars` only. `docs/setup-discord.md` also sets it on the Worker; that is harmless but not needed.
6. On **General Information**, set **Interactions Endpoint URL** to `https://<name>.<subdomain>.workers.dev/discord/interactions`. It saves only if the Worker answers the PING correctly.
7. Put `DISCORD_APPLICATION_ID` and `DISCORD_BOT_TOKEN` in `.dev.vars`, then register the command:
   ```sh
   node --env-file=.dev.vars scripts/register-discord-command.mjs
   ```
   It prints `HTTP 200: registered command(s): ask`. Global commands can take a few minutes to appear.
8. On **Installation**, keep the `applications.commands` scope and use the install link to add the app to a server or your own account.
9. Test: run `/ask question: <your question>`.

## Stage 8: Check it works

1. `curl https://<name>.<subdomain>.workers.dev/health` prints `ok`.
2. Ask one question on each platform you set up, about a document that is in the shared folder. You should get an answer.
3. Ask from an account that is not on the allowlist. You should get `Sorry, you are not authorized to use this bot.` and nothing is read from Drive.
4. Watch logs with `npx wrangler tail`. Logs show only status codes and error classes, never tokens, questions or documents.

## Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| 404 on a platform route | That platform's secrets are not set (Telegram: token and webhook secret; Slack: token and signing secret; Discord: public key and application ID) | Set them with `npx wrangler secret put <NAME>` |
| 401 on a platform route | Signature or secret mismatch | Telegram: `TELEGRAM_WEBHOOK_SECRET` differs from the one given to the webhook script; re-run the script. Slack: wrong `SLACK_SIGNING_SECRET`. Discord: wrong `DISCORD_PUBLIC_KEY` |
| Slack Request URL not verified | Secrets not set yet, wrong signing secret, or the URL does not end in `/slack/events` | Set `SLACK_BOT_TOKEN` and `SLACK_SIGNING_SECRET`, then retry in **Event Subscriptions** |
| Discord endpoint rejected | Wrong `DISCORD_PUBLIC_KEY`, `DISCORD_APPLICATION_ID` missing, or Worker not deployed | Fix the secrets, then save the URL again |
| `/ask` missing in Discord | Command not registered yet, or app not installed in this server | Run the register script; wait a few minutes; check the install link |
| No answer at all | Your user ID is not in the allowlist variable of that platform, or the webhook is not registered | Check the IDs; run `npx wrangler tail` and send a message |
| Slack DM says messages are turned off | The Messages tab is off (the manifest turns it on; apps created from an older manifest may not have it) | In **App Home**, enable the Messages tab and allow messages from users |
| `I could not find any matching documents in the shared folder.` | Folder not shared with the service account, wrong `DRIVE_FOLDER_ID`, or the file is a PDF or image | Share as Viewer, recheck the ID, use Docs, Sheets, Slides or text files |
| "Something went wrong" reply, Google token error in logs | Bad `GOOGLE_SERVICE_ACCOUNT_JSON` (not one line, truncated) or Drive API not enabled | Recreate with `jq -c . key.json`, set it again, enable the Drive API |

## Checklist

Google
- [ ] Project created, Drive API enabled
- [ ] Service account created, JSON key downloaded
- [ ] Folder shared with the service account email as Viewer
- [ ] `GOOGLE_SERVICE_ACCOUNT_JSON` (one line) and `DRIVE_FOLDER_ID` set as Worker secrets

Model
- [ ] `GROQ_API_KEY` and/or `OPENROUTER_API_KEY` set as Worker secrets

Cloudflare
- [ ] Account created, `npx wrangler login` done
- [ ] `npm run deploy` done, Worker URL saved
- [ ] `/health` returns `ok`

Telegram
- [ ] Bot created, token copied
- [ ] `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `TELEGRAM_ALLOWED_USER_IDS` set as Worker secrets
- [ ] `set-telegram-webhook.mjs` printed `ok: true`
- [ ] Allowed user got an answer

Slack
- [ ] App created from the manifest, installed to the workspace
- [ ] `SLACK_BOT_TOKEN`, `SLACK_SIGNING_SECRET`, `SLACK_ALLOWED_USER_IDS` set as Worker secrets
- [ ] Request URL shows **Verified**
- [ ] DM and channel mention both got an answer

Discord
- [ ] Application created, public key, application ID and bot token copied
- [ ] `DISCORD_APPLICATION_ID`, `DISCORD_PUBLIC_KEY`, `DISCORD_ALLOWED_USER_IDS` set as Worker secrets
- [ ] Interactions Endpoint URL saved
- [ ] `register-discord-command.mjs` registered `ask`
- [ ] App installed, `/ask` returned an answer

Final
- [ ] A non-allowlisted account got the refusal on each platform
- [ ] No secret was committed or pasted into a chat
