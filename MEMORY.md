# MEMORY

Running log of shipped work + decisions. Newest first. Capped at 5,000
words; see the Memory section of [AGENTS.md](AGENTS.md).

## decisions

## shipped

- 2026-12-18: per-account tokens (`--account personal|work`, `token.<account>.json`). The token stores the account email; a re-consent as another email is refused; every run prints the account. Written on the mini, landed from its uncommitted diff. Test: `src/auth.test.js`.
- 2026-12-18: added this file and `scripts/check-memory-cap.mjs` (run by `npm test`). AGENTS.md: fixed the title, the credentials resolver description, and the `--out` option.
