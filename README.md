# ak-gmail-extract

[![CI](https://github.com/ak--47/ak-gmail-extract/actions/workflows/ci.yml/badge.svg)](https://github.com/ak--47/ak-gmail-extract/actions/workflows/ci.yml)

CLI to extract Gmail **conversation threads** into structured files for any
Gmail search query. Each matching thread becomes a folder containing:

- lossless **`.eml`** per message (raw RFC822)
- a parsed **`thread.json`** (from/to/cc/date/subject/body + thread order)
- downloaded **attachments**

Built for feeding email conversations to LLMs later. Step 1 is raw extraction.

The search query is **any valid Gmail UI search query** — the same mini-language
as the Gmail web search box (`from:`, `to:`, `subject:`, `after:`, `before:`,
`has:attachment`, `label:`, `newer_than:7d`, `"exact phrase"`, etc.). Browse for
queries on the web, paste them into the CLI verbatim.

---

## 1. One-time Google Cloud setup (personal Gmail is fine, free, no billing)

1. Go to <https://console.cloud.google.com> → create a project (e.g. `gmail-extractor`).
2. **APIs & Services → Library → enable "Gmail API"**.
3. **APIs & Services → OAuth consent screen**:
   - User type: **External**.
   - Fill app name + your email.
   - Add scope: `https://www.googleapis.com/auth/gmail.readonly` (read-only — this tool never modifies your mail).
   - Add your own Gmail address as a **Test user**.
4. **Set publishing status to "In production"** (Audience tab).
   - In "Testing" mode the refresh token expires every **7 days** for sensitive
     scopes like `gmail.readonly`, forcing weekly re-auth.
   - "In production" gives a long-lived token. As a personal app (<100 users)
     you **skip verification** — just click through the "unverified app" warning
     once during consent.
5. **APIs & Services → Credentials → Create credentials → OAuth client ID**:
   - Application type: **Desktop app**.
   - Download the JSON, save it as **`credentials.json`** in this project root.

`credentials.json`, `token.json` and `token.*.json` are gitignored — never commit them.

---

## 2. Install

```bash
npm install
```

Requires Node.js ≥ 18.

---

## 3. Authorize (one time)

```bash
node src/cli.js auth                # personal account (default)
node src/cli.js auth --account work # work account
```

Opens a browser for Google consent. On success, `token.<account>.json` is cached
and reused (auto-refreshed) for all later runs. Each account has its own token
file, so you can switch with `--account` on any command. The token records the
account's email; a later re-consent that signs in as a different email fails
instead of overwriting the token. Every run prints the Gmail account in use.

---

## 4. Extract

```bash
node src/cli.js extract "<gmail query>" [options]
```

Examples:

```bash
node src/cli.js extract "from:bob@acme.com after:2024/01/01"
node src/cli.js extract "subject:invoice has:attachment" --name invoices
node src/cli.js extract "newer_than:30d label:clients" --max 50 --concurrency 8
node src/cli.js extract "from:me to:alice@acme.com" --no-attachments

# OR across several people, in a date window, across all folders.
# NOTE: braces AROUND parens-grouped operators ({from:(a b) to:(a b)}) return
# ZERO results — repeat the bare operators inside the braces instead:
node src/cli.js extract \
  "{from:a@x.com to:a@x.com cc:a@x.com from:b@y.com to:b@y.com cc:b@y.com} after:2024/01/01 before:2024/12/31 in:anywhere" \
  --name acme-group
```

### Options

| Option | Default | Description |
|---|---|---|
| `-o, --out <dir>` | `./output` | Base output directory |
| `-n, --name <name>` | slug of the query | Run folder name under `--out` |
| `--max <n>` | all | Cap number of threads |
| `--concurrency <n>` | `5` | Parallel thread fetches |
| `--no-attachments` | (off) | Record attachment metadata only; don't download bytes |
| `--force` | (off) | Re-extract threads already on disk (default skips them) |
| `-c, --credentials <path>` | auto | OAuth client JSON (`credentials.json` / `client_secret*.json`) |
| `-a, --account <name>` | `personal` | Which Gmail account to use (`personal`, `work`, ...) |
| `-t, --token <path>` | `token.<account>.json` | Cached OAuth token JSON (overrides `--account`) |

Each run writes into its own folder: `output/<name>/`. Without `--name`, the
folder is a readable slug of the query plus a short hash. Re-running the same
query into the same folder is **idempotent** — already-extracted threads are
skipped unless `--force` is given.

### Gmail query tips (OR / multiple people / dates)

- **OR**: use `{ }` braces or uppercase `OR` — `{from:a from:b}` = `from:a OR from:b`.
- **People**: `from:` / `to:` / `cc:` (note: `from:`/`to:` do **not** match the cc field — add `cc:` explicitly). There is **no** `with:` operator.
- **Gotcha (verified against the API):** braces *around* parens-grouped operators — `{from:(a b) to:(a b)}` — return **0** results. Repeat the bare operators inside the braces instead: `{from:a to:a cc:a from:b to:b cc:b}`, or use an explicit `(from:a OR to:a OR cc:a OR ...)`. Bare-address braces `{a b c}` work but also match body mentions (noisier).
- **Dates**: `after:yyyy/mm/dd before:yyyy/mm/dd` (absolute) or `newer_than:30d` (relative).
- **Folders**: `in:anywhere` includes Spam + Trash (excluded by default).
- A thread is returned if **any** of its messages match; the whole thread is then extracted.

---

## 5. Output layout

```
output/
  <run>/                             # --name, or a slug of the query
    manifest.json                    # name, query, counts, timestamp, threads, errors
    <threadId>/
      thread.mbox                    # the ENTIRE conversation, one file (mbox)
      thread.json                    # guide to the messages within
      attachments/
        <msgId>/<filename>
```

`thread.mbox` holds every message of the conversation in standard **mbox**
format (messages concatenated with `From ` separators, mboxrd-escaped). Open it
in a mail client, or parse it (e.g. Python `mailbox`, Node `mbox` parsers).
`thread.json` is the index into it.

### manifest.json — navigation index (built for LLMs)

`manifest.json` is a single file that lets an LLM (or you) navigate the whole
run without opening every thread. It is rebuilt from all `thread.json` on disk
each run, so it stays complete even when threads are skipped.

```jsonc
{
  "name": "acme-group",
  "query": "{from:bob@acme.com to:bob@acme.com cc:bob@acme.com ...} after:2024/01/01 in:anywhere",
  "extractedAt": "2024-06-06T...",
  "threadCount": 35,
  "messageCount": 205,
  "writtenThisRun": 0,
  "skippedCount": 35,
  "errorCount": 0,
  "dateRange": { "start": "2024-01-11T...", "end": "2024-06-06T..." },
  "participants": ["me@gmail.com", "bob@acme.com", ...],  // union, all threads
  "threads": [                       // sorted by startDate ascending
    {
      "threadId": "19938e53e035fa32",
      "subject": "Project kickoff: advice + next steps",
      "participants": ["me@gmail.com", "bob@acme.com", ...],
      "messageCount": 21,
      "startDate": "2024-01-11T...",
      "endDate": "2024-03-13T...",
      "attachmentCount": 57,
      "mbox": "19938e53e035fa32/thread.mbox",   // open for full content
      "json": "19938e53e035fa32/thread.json",   // open for full metadata
      "messages": [                              // compact per-message guide
        {
          "seq": 1,
          "date": "2024-01-11T...",
          "from": "Me <me@gmail.com>",
          "to": ["Bob Jones <bob@acme.com>"],
          "cc": ["Carol Lee <carol@acme.com>", ...],
          "subject": "Project kickoff: advice + next steps",
          "snippet": "Hi Bob! ...",                  // HTML-entity decoded
          "attachments": ["image.png"]
        }
      ]
    }
  ],
  "errors": []                       // [{threadId, error}] for any failed fetches
}
```

Navigation pattern for an LLM: read `manifest.json` → pick threads by
participants / dateRange / subject / snippet → open that thread's `mbox` (full
text + attachments inline) or `json` (structured per-message bodies).

`thread.json` shape:

```jsonc
{
  "threadId": "...",
  "query": "from:bob after:2024/01/01",
  "subject": "Re: project kickoff",
  "participants": ["bob@acme.com", "me@gmail.com"],
  "messageCount": 3,
  "mboxFile": "thread.mbox",
  "extractedAt": "2026-06-06T12:00:00.000Z",
  "messages": [
    {
      "seq": 1,
      "messageId": "18f...",            // Gmail message id
      "rfc822MessageId": "<...@mail>",  // RFC822 Message-ID header
      "inReplyTo": "<...>",
      "references": ["<...>"],
      "date": "2024-01-02T09:30:00.000Z",
      "from": { "name": "Bob", "address": "bob@acme.com" },
      "to": [{ "name": "", "address": "me@gmail.com" }],
      "cc": [],
      "bcc": [],
      "subject": "project kickoff",
      "snippet": "...",
      "labels": ["INBOX"],
      "bodyText": "plaintext body...",
      "bodyHtmlPresent": true,
      "attachments": [
        { "filename": "spec.pdf", "mimeType": "application/pdf", "size": 12345, "file": "attachments/18f.../spec.pdf" }
      ]
    }
  ]
}
```

---

## Tests

```bash
npm test          # node --test (built-in runner, zero extra deps)
```

Unit tests cover the pure logic where bugs hide silently: RFC822/attachment
parsing, base64url decoding, mbox (mboxrd) escaping, query slugging, filename
sanitizing, HTML-entity decoding, and the manifest/summary builders. Network and
OAuth paths are intentionally not tested. CI runs the suite on Node 18/20/22
(see [.github/workflows/ci.yml](.github/workflows/ci.yml)).

## VS Code

`.vscode/launch.json` provides debug configs:

- **Auth (one-time OAuth)**
- **Extract (prompt for query)** — prompts for the Gmail query + max threads at launch
- **Extract (prompt, no attachments)**

---

## Notes

- Scope is **read-only**; the tool cannot modify or delete mail.
- Quota: extraction is concurrency-limited (`--concurrency`) to stay within
  Gmail API rate limits. Lower it if you hit `429`/quota errors.
