# CLAUDE.md

Guidance for Claude Code working in this repo.

## What this is

`ak-gmail-extract` — a Node ESM CLI that extracts Gmail **conversation threads**
to disk for any Gmail UI search query. Each matching thread → a folder with the
raw mbox, a parsed `thread.json`, and downloaded attachments. A run-level
`manifest.json` indexes everything for navigation.

Repo was renamed from `gmail-extractor`. The directory and package name are now
`ak-gmail-extract`.

**Roadmap:** Step 1 = raw extraction (DONE). Step 2 (future) = feed the extracted
conversations to LLMs to analyze/synthesize across multiple email threads. The
output format (especially `manifest.json`) is deliberately built to be
LLM-navigable.

## Commands

```bash
npm install                                   # deps; Node >= 18
node src/cli.js auth                           # one-time OAuth handshake (opens browser)
node src/cli.js extract "<gmail query>" [opts] # extract threads matching a query
```

Key `extract` options: `--name <run>`, `--max <n>`, `--concurrency <n>` (default 5),
`--no-attachments`, `--force` (re-extract existing), `-c/--credentials`, `-t/--token`.

```bash
npm test    # node --test — unit tests for the pure logic (parse.js, writer.js)
```

No build step. Tests cover pure functions only (parsing, mbox escaping, slugging,
sanitizing, entity decode, summaries) — OAuth/network paths are not tested. When
adding logic to those modules, add a test (`src/*.test.js`); CI runs `node --test`
on Node 18/20/22 via [.github/workflows/ci.yml](.github/workflows/ci.yml).

## Architecture

Pipeline: **search → fetch each thread raw → parse → write**, fanned out with
`p-limit` at `--concurrency`.

- [src/cli.js](src/cli.js) — commander entry; `auth` + `extract` subcommands.
- [src/auth.js](src/auth.js) — OAuth: loopback consent flow on an ephemeral port,
  caches `token.json`, auto-refreshes. `resolveCredentialsPath` auto-detects the
  client JSON (see below).
- [src/gmail.js](src/gmail.js) — thin Gmail REST wrappers: `listThreadIds` (paginates),
  `getThreadMessages`.
- [src/parse.js](src/parse.js) — decode base64url raw → RFC822, parse with `mailparser`
  into a normalized record + attachment buffers.
- [src/writer.js](src/writer.js) — writes `thread.mbox` (mboxrd-escaped), `thread.json`,
  attachments; builds `manifest.json` by rescanning all `thread.json` on disk.
- [src/extract.js](src/extract.js) — orchestrates the above.

Extraction is **idempotent**: a thread with an existing `thread.json` is skipped
unless `--force`. The manifest is rebuilt from disk each run, so it stays complete
even when threads are skipped.

## Critical gotchas (verified against the real Gmail API)

- **`threads.get` does NOT support `format=raw`** — only `messages.get` does. So we
  get ordered message ids via `threads.get(minimal)`, then fetch each message's raw
  bytes via `messages.get(raw)`. Don't "simplify" this back to one call.
- **Query: braces around parens-grouped operators return 0 results.**
  `{from:(a b) to:(a b)}` → 0 hits. Use repeated bare operators instead:
  `{from:a to:a cc:a from:b to:b cc:b}`, or explicit `(from:a OR to:a OR ...)`.
  Bare-address braces `{a b c}` work but also match body mentions (noisier).
- `from:`/`to:` do **not** match the cc field — add `cc:` explicitly. No `with:` operator.

## Auth / secrets

- Scope is `gmail.readonly` — the tool never modifies mail.
- OAuth Desktop client lives as `client_secret.json` (Google's default download name;
  `credentials.json` also works — resolver auto-detects either, plus `client_secret*.json`).
- Consent screen is published **"In production" unverified** (personal app, <100 users
  → skips verification, long-lived refresh token, avoids the 7-day testing-mode expiry).
- `token.json` is the cached handshake output.

**Never commit secrets or extracted mail.** Gitignored: `client_secret.json`,
`credentials.json`, `token.json`, `output/`, `node_modules/`, `.DS_Store`.
When adding examples to docs, use fake addresses (`bob@acme.com`, `me@gmail.com`) —
never paste real extracted participant data.

## Output layout

```
output/<run>/
  manifest.json                 # navigation index: name, query, counts, participants, dateRange, per-thread summaries
  <threadId>/
    thread.mbox                 # entire conversation, mboxrd-escaped
    thread.json                 # per-message metadata index
    attachments/<msgId>/<file>
```
