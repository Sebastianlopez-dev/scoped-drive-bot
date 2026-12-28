// Registers the global /ask slash command for the Discord application.
// Usage: node --env-file=.dev.vars scripts/register-discord-command.mjs
// Needs DISCORD_APPLICATION_ID and DISCORD_BOT_TOKEN in the environment.
// PUT replaces the application's global commands with exactly this list, so it is safe to re-run.
// Prints only the HTTP status and command names, never the token.

const applicationId = process.env.DISCORD_APPLICATION_ID;
const botToken = process.env.DISCORD_BOT_TOKEN;

if (!applicationId || !botToken) {
  console.error('Missing DISCORD_APPLICATION_ID or DISCORD_BOT_TOKEN. Run with: node --env-file=.dev.vars scripts/register-discord-command.mjs');
  process.exit(2);
}

const commands = [
  {
    name: 'ask',
    type: 1, // CHAT_INPUT (slash command)
    description: 'Ask a question about the shared Google Drive folder',
    options: [
      {
        name: 'question',
        description: 'Your question',
        type: 3, // STRING
        required: true,
        max_length: 1000,
      },
    ],
  },
];

const url = `https://discord.com/api/v10/applications/${encodeURIComponent(applicationId)}/commands`;

let response;
try {
  response = await fetch(url, {
    method: 'PUT',
    headers: { authorization: `Bot ${botToken}`, 'content-type': 'application/json' },
    body: JSON.stringify(commands),
  });
} catch (error) {
  console.error(`Request failed: ${error instanceof Error ? error.message : 'unknown error'}`);
  process.exit(1);
}

if (!response.ok) {
  console.error(`Discord returned HTTP ${response.status}. Check the application ID and bot token.`);
  process.exit(1);
}

const registered = await response.json();
const names = Array.isArray(registered) ? registered.map((c) => c.name).join(', ') : 'unknown';
console.log(`HTTP ${response.status}: registered command(s): ${names}`);
