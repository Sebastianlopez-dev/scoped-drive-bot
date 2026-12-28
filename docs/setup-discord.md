# Discord setup

The bot is a slash command, `/ask question:<text>`. Discord sends each use to your Worker as a signed HTTPS request (an "interaction"). There is no gateway connection and no bot process to keep running.

## 1. Create the application

1. Open <https://discord.com/developers/applications> and choose **New Application**.
2. On **General Information**, copy the **Application ID** and the **Public Key**.
3. On **Bot**, choose **Reset Token** and copy the token. Treat it like a password; it is shown once.

## 2. Install it where you want to use it

1. On **Installation**, keep the `applications.commands` scope. Add the `bot` scope only if you want the bot to appear as a member of a server; `/ask` itself does not need it.
2. Use the install link to add the app to a server, or to your own account for direct messages.

## 3. Allow your users

1. In Discord, enable **Settings > Advanced > Developer Mode**.
2. Right-click a user and choose **Copy User ID**.
3. Put the IDs in `DISCORD_ALLOWED_USER_IDS`, comma-separated. An empty list allows nobody.

## 4. Set the secrets

```sh
npx wrangler secret put DISCORD_APPLICATION_ID
npx wrangler secret put DISCORD_PUBLIC_KEY
npx wrangler secret put DISCORD_ALLOWED_USER_IDS
```

Keep `DISCORD_BOT_TOKEN` in `.dev.vars` only: the command script in step 6 uses it, the Worker does not.

For local runs, put the same names in `.dev.vars` (it is git-ignored).

## 5. Deploy and set the endpoint

1. `npm run deploy`.
2. On **General Information**, set **Interactions Endpoint URL** to `https://scoped-drive-bot.<subdomain>.workers.dev/discord/interactions`.
3. Discord sends a signed PING to validate it. The URL is only saved if the Worker answers correctly, which also proves `DISCORD_PUBLIC_KEY` is right.

## 6. Register the command

```sh
node --env-file=.dev.vars scripts/register-discord-command.mjs
```

It prints the HTTP status and the command name. Global commands can take a few minutes to appear.

## 7. Test

In Discord, run `/ask question: what is the vacation limit?`. You should see "thinking..." and then the answer. A user who is not on the allowlist gets a private refusal message and nothing is read from Drive.

## Troubleshooting

- **Endpoint URL rejected:** wrong `DISCORD_PUBLIC_KEY`, or the Worker is not deployed.
- **`/ask` missing:** the command is not registered yet, or the app is not installed in this server.
- **"Unsupported command":** the command was registered with different options; run the script again.
- Answers are cut at 2000 characters (Discord's limit) and never ping `@everyone`, roles or users.
