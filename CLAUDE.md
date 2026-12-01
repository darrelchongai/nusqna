# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Live lecture Q&A app for A/P Darrel Chong's NUS module MTM5005. Students join with a 5-letter code or QR and post questions during the lecture; the lecturer answers them. Live at https://nusqna-dc-701e.vercel.app, repo https://github.com/darrelchongai/nusqna. `README.md` documents features and user-facing behaviour (parts of it are slightly stale, for example it still says the name is optional and calls the button "Lecturer sign-in"; the code is the source of truth).

## Commands

There is no build step, no dependencies (`package.json` has none), no linter and no test suite.

- Run locally: `node server.js` (Node 18+, `PORT` optional). On this Windows machine `node` is not on the Git Bash PATH; use PowerShell with `$env:Path += ";C:\Program Files\nodejs"`.
- Local storage is `data.json` (git-ignored). If `UPSTASH_REDIS_REST_URL`/`UPSTASH_REDIS_REST_TOKEN` (or the `KV_REST_API_*` pair) are set, Redis is used instead, so never set them when testing.
- With no `LECTURER_PASSCODE`, local lecturer sign-in is open; on Vercel it is refused (503) until the env var is set.
- Syntax check: `node --check lib/handler.js`.
- Testing pattern used so far: copy `lib/ public/ api/ server.js package.json vercel.json` to a temp folder, start `server.js` there with `PORT` and `LECTURER_PASSCODE` set (so `data.json` is created in the copy, not here), and drive the HTTP API with a Node script. Never point tests at the production database.
- Old-session cleanup is `node scripts/purge-old.js` (lists sessions over 365 days, deletes only after typing `DELETE`).

## Deploying

Deploys go through the Vercel CLI, not git: `vercel deploy --prod --yes` from the project folder (already linked to `dc-701e/nusqna`, signed in as the lecturer's Vercel account). Pushing to GitHub does not deploy. Only `public/` is served (`outputDirectory`); `/api/*` is rewritten to `api/index.js` by `vercel.json`, which also sets `cleanUrls`. After a deploy, verify by fetching the live URL (for example `curl | sha1sum` against the local file). The Vercel MCP `create_deployment` needs every file inlined or listed by SHA1, so it is only practical for small text changes; binary files (like `public/hero.jpg`) must go through the CLI.

`.vercel/` and `.env.local` (created by the CLI) are git-ignored. The untracked full-size photo `advantages-and-disadvantages-of-global-supply-chains-1920x1274.jpg` in the root is deliberately not committed (possible stock licence, public repo); the page uses the 600x280 `public/hero.jpg`.

## Architecture

One request handler, two hosts: `lib/handler.js` exports `handler(req, res)`, used by `server.js` (local, also serves `public/`) and by `api/index.js` (Vercel Function). All API routes live in `handleApi`; public pages are plain static HTML with inline scripts and shared `style.css`, `theme.js` (light/dark and colour palettes), `poll.js`.

Storage is a small interface with two implementations chosen at startup by `pickStore()`: `lib/store-file.js` (in memory plus `data.json`) and `lib/store-upstash.js` (Upstash Redis over its REST pipeline, no SDK). Upstash layout "format 2" keeps all votes and Noted ticks of a session in two sets (`V:`/`N:`), so reading a session costs 5 commands regardless of question count; older sessions use per-question sets and are still read and written (`fmtOf`). Keep command counts low: the free plan allows 500,000 commands per month.

Live updates are polling, not websockets. Pages call `GET /api/sessions/:code/state?v=<version>` every 2 seconds; the server answers `{unchanged:true, now}` unless the session's `ver` counter moved. `currentSnapshot` caches per server instance for 1 s, and every write handler must call `forget(code)` so the writer sees its own change. Clients correct for clock skew with the server `now` (`window.qaSkew`) because lock and posting-window times are computed from the server clock.

Domain model: a **session** is a module with one code/QR for the whole term. Its `meta.lectures` is a list of weeks (`n`, `label`, `startedAt`, optional `startAt`, `durationMin`, `mode`); each question carries `week` and optional `replyTo` (follow-up). Sessions created before weeks existed have no list and count as Week 1 (`lecturesOf`). Students get this week's questions in `/state` and earlier weeks on demand from `/archive`.

Rules enforced on the server (the pages mirror them but the server is authoritative):
- Posting window (`postingOf`): a week with `startAt` accepts posts from 30 minutes before to 30 minutes after `startAt + durationMin` (default 180); `mode` `open`/`closed` overrides it; `meta.open === false` is a hard close; a week without a schedule is always open. Reading, voting, Noted and withdrawing are never blocked. Edits and posts (including follow-ups) are.
- A question is locked to its author (no edit or withdraw) 15 minutes after posting (`LOCK_MS`, test override `QA_LOCK_MINUTES`).
- Student name is required (at least 2 characters, max 80); question max 250 characters.
- `lib/moderation.js` screens text and name; flagged questions get `hold` and appear only to their author until the lecturer approves or rejects them. Rejected and withdrawn questions stay in the database.
- `GET /export` (host key required) returns every question of a module including held, rejected and withdrawn ones, without author or voter ids; `public/export.js` turns it into an .xlsx in the browser (SheetJS from cdnjs, CSV fallback).
- `GET /api/lecturer/backup` (passcode token required) returns every module with raw questions (voters and Noted lists included) but no host keys; the `/lecturer` page saves it as JSON. There is no restore tool yet. `public/present.html` is the projector view (polls like the lecturer page, never shows student names). Join links shown to students use `nusqna.vercel.app` when the page is on a `*.vercel.app` host.
- Lecturer auth: `LECTURER_PASSCODE` env var; `/api/lecturer/verify` returns a 30-minute HMAC token. Starting a module, history, and every delete need the token. Each module also has a private `hostKey` (in the lecturer page URL) required for lecturer routes. Deleting a question or a whole module additionally requires `?confirm=delete`.

## Working agreements with the owner

- Never delete data without the owner's explicit approval, and keep data at least one year. This includes test modules in the live database: list them and ask first.
- The owner types the lecturer passcode and any sign-in themselves; never enter or store it.
- Commit and push only when asked, and ask before pushing; end-of-task messages should say what is deployed versus committed.
- Times shown to users are Singapore time. UI copy is short and plain; the owner reviews wording closely, so change only the text they name (for example, do not alter error messages while editing nearby labels).
