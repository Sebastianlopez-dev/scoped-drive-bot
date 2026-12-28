# Slack setup

The bot is an internal Slack app for one workspace. Do not distribute it: the
allowlist and the single Drive folder are designed for a small trusted group.

## 1. Create the app from the manifest

1. Open <https://api.slack.com/apps> and choose **Create New App**, then **From a manifest**.
2. Pick your workspace and paste `docs/slack-app-manifest.yaml`.
3. Replace `<subdomain>` in `request_url` with your workers.dev subdomain. Slack checks this URL
   right away, and the check fails until `SLACK_BOT_TOKEN` and `SLACK_SIGNING_SECRET` are set on
   the Worker (step 4). If it fails now, set them and click **Retry** under **Event Subscriptions**.

The manifest requests only `app_mentions:read`, `im:history` and `chat:write`,
subscribes to `app_mention` and `message.im`, and leaves Socket Mode off.

## 2. Install and copy the credentials

1. **Install App**, then **Install to Workspace**.
2. Copy the **Bot User OAuth Token** (starts with `xoxb-`) from **OAuth & Permissions**.
3. Copy the **Signing Secret** from **Basic Information**.

## 3. Find member IDs

For each person who may use the bot: open their profile, choose the three dots, then
**Copy member ID** (looks like `U0123ABCD`). Anyone not on the list gets a refusal
and triggers no Drive or model call. An empty list allows nobody.

## 4. Store the credentials in the Worker

```sh
npx wrangler secret put SLACK_BOT_TOKEN
npx wrangler secret put SLACK_SIGNING_SECRET
npx wrangler secret put SLACK_ALLOWED_USER_IDS   # comma-separated, e.g. U0123ABCD,U0456EFGH
```

Never paste these values into chats, commits or issues.

## 5. Verify the request URL

In **Event Subscriptions**, save the request URL. Slack sends a signed
`url_verification` request and shows **Verified** when the Worker answers. If it
fails, check that the token and signing secret are set and the URL ends in `/slack/events`.

## 6. Test

- Send the bot a direct message with a question. It answers in the conversation.
- Invite the bot to a channel (`/invite @Drive Bot`) and mention it. It answers in a thread.
- Try with a member who is not on the list: the bot replies with the refusal message.

Slack retries are ignored on purpose, so a slow answer is never posted twice.
