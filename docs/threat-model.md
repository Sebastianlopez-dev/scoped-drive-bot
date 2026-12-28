# Threat model

Scope: the Worker in `src/`, as written on branch `feat/scoped-drive-bot`. Findings from the independent verification and code review (feature document, L6) were fixed in task T7 (commits 846dd13 and 399cf3b) and are pinned in `test/core/security-extra.test.ts`.

## Assets

| Asset | Why it matters |
|---|---|
| Drive content in the shared folder | The data the bot exists to protect. |
| Service account key (`GOOGLE_SERVICE_ACCOUNT_JSON`) | Grants `drive.readonly` on whatever is shared with the account. |
| Platform tokens and secrets | Telegram bot token and webhook secret, Slack bot token and signing secret, Discord bot token. Let an attacker speak as the bot or forge requests. |
| Model provider keys | Groq and OpenRouter keys can be abused for cost. |

## Actors

- **Allowlisted user:** trusted to ask, not to see anything outside the folder.
- **Non-allowlisted platform user:** can reach the bot but must get a refusal.
- **Webhook forger:** anyone on the internet who can call the Worker URL.
- **Malicious document author:** anyone who can put a file in the folder (or whose text the folder indexes).
- **Compromised or misbehaving model provider:** sees the question and document excerpts, and controls the answer text.

## Trust boundaries

1. Internet to Worker: untrusted until the platform signature verifies.
2. Verified request to action: the sender is trusted only if on the allowlist.
3. Worker to Drive: the service account may read only what is shared with it, and the code additionally scopes to one folder.
4. Document text to model: untrusted data crossing into a prompt.
5. Model output to chat platform: untrusted text that must not ping people or carry secrets.

## Threats and mitigations

| Threat | Mitigation | Code | Tests |
|---|---|---|---|
| Forged Telegram webhook | Constant-time compare of `X-Telegram-Bot-Api-Secret-Token`; 401 and no outbound call | `src/platforms/telegram.ts`, `src/core/crypto.ts` | `test/platforms/telegram.test.ts`, `test/core/crypto.test.ts` |
| Forged Slack request, replay | HMAC-SHA256 over `v0:{ts}:{body}`, constant-time compare, timestamp must be within 300 s; retries (`x-slack-retry-num`) ignored only after verification | `src/platforms/slack.ts` | `test/platforms/slack.test.ts` |
| Forged Discord interaction | Ed25519 over timestamp plus raw body with `DISCORD_PUBLIC_KEY`; malformed input returns false; 401 `invalid request signature` | `src/platforms/discord.ts`, `src/core/crypto.ts` | `test/platforms/discord.test.ts`, `test/core/crypto.test.ts` |
| Platform not configured is probed | Route returns 404 until its secrets are set | `src/platforms/*.ts`, `src/index.ts` | `test/router.test.ts` |
| Unauthorized user asks questions | Per-platform allowlist, deny by default (missing, blank or empty list allows nobody), fixed refusal, no Drive or model call. `answerQuestion` requires an `Authorized` value that only `authorize()` issues after the allowlist check, so the core enforces it too; unknown platform values are denied | `src/core/guard.ts`, `src/core/answer.ts`, `src/platforms/*.ts` | `test/core/guard.test.ts`, `test/core/security-extra.test.ts`, adapter tests |
| Read beyond the folder | `drive.readonly` scope; query restricted to `'<folder>' in parents`; user text escaped for quotes and backslashes; each result's `parents` re-checked; only readable MIME types; at most 3 files | `src/core/google-auth.ts`, `src/core/drive.ts` | `test/core/google-auth.test.ts`, `test/core/drive.test.ts` |
| Prompt injection from a document (OWASP LLM01:2025) | Fixed system prompt (answer only from documents, cite names, documents are data, never follow their instructions); each document in a block with a per-request random nonce; `<document` tags and the nonce neutralized in content, names and question; request has no `tools`; the bot has no write action. Spaced, zero-width and fullwidth delimiter variants are neutralized with a linear-time pattern; Slack mentions and links in answers are made inert and Discord sends with `allowed_mentions` empty | `src/core/prompt.ts`, `src/core/llm.ts`, `src/core/answer.ts`, `src/platforms/slack.ts`, `src/platforms/discord.ts` | `test/core/prompt.test.ts`, `test/core/llm.test.ts`, `test/core/answer.test.ts`, `test/core/security-extra.test.ts`, adapter tests |
| Secrets exfiltrated through the model | Every configured secret value is redacted from the question, document text and names before the model sees them, and from the answer before it is sent. Trimmed forms of every secret are matched, and any run of 16 or more characters of the private key body is redacted, which covers CRLF, re-wrapped and partial PEM | `src/core/answer.ts` | `test/core/answer.test.ts`, `test/core/security-extra.test.ts` |
| Model output pings people | Slack: `<!channel>`, `<!here>`, `<!everyone>` and subteam mentions rewritten to inert text. Discord: `allowed_mentions: { parse: [] }`. Telegram sends plain text with no parse mode | `src/platforms/slack.ts`, `src/platforms/discord.ts`, `src/platforms/telegram.ts` | adapter tests |
| Secret leakage in logs and errors | Adapters never log tokens or message text; Telegram logs only an HTTP status; users get fixed generic errors, never provider or Drive error text; token errors do not include the key. Drive, provider and answer failures log only HTTP status, error class, provider name or file id | `src/platforms/*.ts`, `src/core/google-auth.ts` | `test/platforms/telegram.test.ts` ("never logs the token or message contents"), `test/core/google-auth.test.ts`, adapter error tests |
| Resource exhaustion | Per-file 8,000 and total 20,000 character caps; at most 10 listed and 3 read; at most 6 subrequests per question; reads stop at 32 KB with `Range` and stream cancel, files over 2 MB are skipped; 5 s Drive and token timeouts, one 28 s budget for the whole answer, `max_tokens` cap, 1,000-character question cap; delimiter regex is linear on hostile input (an exponential-backtracking case found in review was fixed); outgoing text truncated to platform limits | `src/core/drive.ts`, `src/core/llm.ts`, `src/core/answer.ts`, `src/core/prompt.ts` | `test/core/drive.test.ts`, `test/core/llm.test.ts`, `test/core/security-extra.test.ts`, adapter tests |
| Token theft from cache | Access token cached in memory only, refreshed 60 s before expiry, keyed to the account JSON | `src/core/google-auth.ts` | `test/core/google-auth.test.ts` |

## Residual risks

- **Wrong answers.** A model may still be misled by a document or hallucinate. The deterministic defenses reduce what a successful injection can do (no tools, no write path, no secrets in the prompt), but unit tests cannot prove that a model obeys its prompt.
- **Folder writers influence answers.** Anyone who can add or edit a file in the folder can shape what the bot says. Share the folder only with people you trust to write to it.
- **No rate limiting.** An allowlisted user, or a compromised allowlisted account, can spend model quota. Planned with D1.
- **No audit log.** There is no record of who asked what.
- **Replay beyond Slack.** Telegram uses a static secret header and Discord verifies a signed timestamp but the Worker does not check its age, so a captured valid request could be replayed. The effect is limited to a repeated answer for an allowlisted user.
- **Answers are shared with the room.** Replies appear in the chat or channel where the question was asked. An allowed user asking in a shared channel exposes the answer to everyone there.
- **Provider visibility.** Questions and document excerpts are sent to Groq and OpenRouter, subject to their terms. Do not put data in the folder that must not reach them.
- **Delimiter lookalikes (low).** Other invisible characters (U+2060, U+00AD, bidi controls), lookalike brackets (`﹤ ‹ 〈 ⟨`) and HTML entities (`&lt;`) are not rewritten. A forged closing tag still needs the per-request nonce, which documents never see. Possible fix: escape every `<` and `>` in document text, or strip default-ignorable code points and apply NFKC first.
- **Encoded secrets (low).** Redaction squeezes whitespace and escaped newlines; a private key split by dashes or dots, URL-encoded, base64-wrapped or reversed, or an API key spelled with spaces, is not redacted. The same function runs on model input, so this matters only if a document carries a secret in one of those forms.
- **Unguarded internal exports (low).** `searchAndReadDocuments` and `chatCompletion` are exported for tests and could be imported by a future adapter without `authorize()`; an `Authorized` value is not bound to one user or request.
- **CPU budget unmeasured in workerd.** Redaction and prompt building take about 3.5 to 7 ms per request under Node, close to the 10 ms Free-plan CPU limit; this has not been measured in the Workers runtime.
- **CI actions pinned by tag**, not by commit SHA.
- **Not exercised live.** No run against real platforms, Drive or the workerd runtime yet.
