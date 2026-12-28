# Telegram setup

The Worker receives Telegram updates on `POST /telegram` and answers with `sendMessage`.
It needs the bot token, a webhook secret and the allowlist of user IDs.

## 1. Create the bot

1. In Telegram, open [@BotFather](https://t.me/BotFather) and send `/newbot`.
2. Follow the prompts. BotFather gives you a token like `123456:ABC...`. Treat it as a password.

## 2. Get the numeric user IDs

Each person who may use the bot sends any message to [@userinfobot](https://t.me/userinfobot),
which replies with their numeric ID. Collect the IDs as a comma-separated list, for example
`111111111,222222222`. An empty list means nobody is allowed.

## 3. Generate the webhook secret

```sh
openssl rand -hex 32
```

Telegram accepts only `A-Z a-z 0-9 _ -` in this value; hex output is fine.

## 4. Store the values in Cloudflare

```sh
npx wrangler secret put TELEGRAM_BOT_TOKEN
npx wrangler secret put TELEGRAM_WEBHOOK_SECRET
npx wrangler secret put TELEGRAM_ALLOWED_USER_IDS
```

Deploy the Worker (`npm run deploy`) so it is reachable at `https://scoped-drive-bot.<subdomain>.workers.dev`.

## 5. Register the webhook

Put the token and webhook secret in an untracked `.dev.vars` file
(`TELEGRAM_BOT_TOKEN=...`, `TELEGRAM_WEBHOOK_SECRET=...`), then run:

```sh
node --env-file=.dev.vars scripts/set-telegram-webhook.mjs https://scoped-drive-bot.<subdomain>.workers.dev
```

It prints `ok: true` on success and never prints the token. It drops pending updates and
subscribes only to `message` updates.

## 6. Test

- Send `/start` to the bot from an allowed account: you get a short help text.
- Ask a question about a document in the shared Drive folder: you get an answer.
- From an account that is not on the list, the bot replies that you are not authorized.

If nothing happens, check `npx wrangler tail`. Logs never include the token or message text.
