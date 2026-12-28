# Scoped Drive Bot

**A read-only Google Drive Q&A bot for Telegram, Slack and Discord that you can share with a team without sharing your personal AI agent.**

**What problem does it solve?** General AI agents can read your Drive, but they also have terminal, email and access to every file, so you cannot hand one to a client or a team. This bot answers questions from one shared folder and can do nothing else.

**What did I build?** A TypeScript Cloudflare Worker with no runtime dependencies. It verifies Telegram, Slack and Discord request signatures, applies a deny-by-default allowlist, reads one folder through a read-only Google service account, and asks Groq (OpenRouter as fallback) with prompt-injection defenses mapped to OWASP LLM01:2025.

**How do I know it works?** 231 automated tests (real HMAC and Ed25519 signatures, external APIs mocked) run in CI. Every code commit passed an AI code review and an independent security verification. The one critical finding, a regex that a hostile document could stall, was reproduced, fixed and pinned by a test. It has not yet been run against the live platforms.

## How it works

```text
Telegram / Slack / Discord --> adapter --> allowlist --> core --> Google Drive (one folder, read-only)
                               (verify     (deny by             --> Groq, then OpenRouter (no tools)
                                signature)  default)
```

1. The adapter verifies the platform signature; a bad one gets 401 and nothing else runs.
2. A user outside the allowlist gets a fixed refusal, with no Drive or model call.
3. The adapter acknowledges within the platform deadline and keeps working in `ctx.waitUntil`.
4. The core searches the folder, reads at most 3 files with size caps, and wraps them as untrusted data.
5. The answer is redacted, shortened to the platform limit with mentions disabled, and posted.

## Security at a glance

- **No write path:** `drive.readonly` scope, no tools in the model request, replies only.
- **Authorization by construction:** the core answers only with a value that the allowlist check issues.
- **Untrusted documents:** fixed system prompt, per-request nonce delimiters, secret redaction in and out.
- **Bounded work:** 32 KB reads, 5 s Drive timeouts, one 28 s budget inside the 30 s Workers limit.
- **Quiet logs:** only status codes and error classes, never tokens, questions or documents.

Full analysis and residual risks: [docs/threat-model.md](docs/threat-model.md).

## Quick start

```sh
npm ci && npm test                # Node 24
cp .dev.vars.example .dev.vars    # fill in real values; git-ignored
npm run dev                       # local Worker with wrangler
npx wrangler secret put <NAME>    # each secret, see docs/configuration.md
npm run deploy
```

First deploy: follow [docs/deploy-guide.md](docs/deploy-guide.md). Platform guides: [Telegram](docs/setup-telegram.md), [Slack](docs/setup-slack.md), [Discord](docs/setup-discord.md).

## Status and limits

- Reviewed prototype: not yet run against live Telegram, Slack, Discord, Drive or the Workers runtime.
- Reads direct children of one folder; PDFs and images are skipped; Sheets export only the first sheet.
- No rate limiting or audit log yet; both are next on the roadmap, with Cloudflare D1.

## More

- [Step-by-step deploy guide](docs/deploy-guide.md)
- [Configuration and testing](docs/configuration.md)
- [Threat model](docs/threat-model.md)
- [Build log and specs](odd/tasks/scoped-drive-bot.md)

MIT licensed, see [LICENSE](LICENSE).
