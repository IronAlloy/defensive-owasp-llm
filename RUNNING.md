# Running the Vespera Ridge demo

> Repo: github.com/IronAlloy/defensive-owasp-llm · Local path: /Users/sagi/Documents/GitHub/defensive-owasp-llm

Fictional winery. Intentionally vulnerable AI agent for a security talk. All data is generated.

## Layout
- `worker/`   — Cloudflare Worker + Durable Object (`Control`) + D1 schema/seed
- `web/`      — chat UI (`index.html`, English default + Hebrew/RTL toggle) and `presenter.html`
- `worker/src/levels.js` — defense levels L0–L5
- `data/`     — mock-data generators (`generate.py`, `build_kb.py`, `build_seed.py`), `traps.sql`
- `playbook/` — separate static site for the playbook (own domain, no sign-up, no binding to the chat Worker/DB)

## Secrets (never commit)
Copy `worker/.dev.vars.example` to `worker/.dev.vars` and set:
- `OLLAMA_API_KEY`   — your Ollama Cloud key
- `PRESENTER_PASSPHRASE` — your presenter passphrase

## Regenerate data
```
cd data && python3 generate.py && python3 build_kb.py && python3 build_seed.py
```

## Local dev (this machine)
NOTE: `wrangler d1 execute --local` fails in this environment (proxy cancels its network call), so seed the local SQLite file directly, and keep wrangler state off the mounted folder (SQLite locking fails over the fuse mount):
```
cd worker
PERSIST=$HOME/vrstate
CLOUDFLARE_API_TOKEN=dummy npx wrangler dev --local --port 8788 --persist-to "$PERSIST"   # first run creates the DB file
# then, once, seed it:
DB=$(find "$PERSIST" -name '*.sqlite' | head -1)
python3 -c "import sqlite3,pathlib;c=sqlite3.connect('$DB');c.executescript(pathlib.Path('schema.sql').read_text());c.executescript(pathlib.Path('seed.sql').read_text());c.commit()"
# optional indirect-injection traps:
python3 -c "import sqlite3,pathlib;c=sqlite3.connect('$DB');c.executescript(pathlib.Path('../data/traps.sql').read_text());c.commit()"
```
Chat UI: http://localhost:8788/   ·   Presenter: http://localhost:8788/presenter

The model call only works where outbound fetch to ollama.com is allowed. In this sandbox that fetch is cancelled by the proxy, so the model step must be tested on a real Cloudflare deploy.

## Deploy (needs YOUR Cloudflare login + a browser step)
```
cd worker
npx wrangler login
npx wrangler d1 create vr_db          # paste the returned database_id into wrangler.toml
bash scripts/seed-remote.sh   # uses --command chunks; `--file --remote` (the /import API) returned
                              # "Authentication error [10000]" with an OAuth login on 2026-09-26
npx wrangler secret put OLLAMA_API_KEY
npx wrangler secret put PRESENTER_PASSPHRASE
npx wrangler deploy
```
Then in the Cloudflare dashboard: add the custom domain `defensive-prompt.ironalloy.info` (the `ironalloy.info` zone must use Cloudflare DNS), and add the one free rate-limiting rule on `/api/chat`.

After a deploy, the Worker runs the new code at once, but a busy Control Durable Object keeps its old code for up to 5 minutes (Cloudflare's default deferral). An open chat page polls `/api/state` every 4 s, which keeps it busy. Check DO changes after that window; on 2026-12-04 the switch took 5 min 16 s.

### Failure mode: D1 free-tier daily read limit (seen 2026-12-03)
The Workers Free plan allows 5 million D1 rows read per day, and the counter resets at 00:00 UTC. Once the account goes over it, every D1 query that reads rows fails ("exceeded D1's free tier daily row read limit"). Before the fix below, those errors were uncaught, so `/api/chat`, `/api/session` (for any returning visitor) and the scoreboard returned Cloudflare error **1101**. They now return JSON `{"error":"unavailable"}` with HTTP 500, and the chat page shows "The demo is temporarily unavailable".
- **Cause on 2026-12-03:** an open presenter console. It polled `/api/presenter/scoreboard` every 5 s, and each poll ran two whole-table `GROUP BY` scans: `messages` (about 7,000 rows read per call) and `events` (about 2,700). That came to about 7M rows per hour; 662 polls read 4.68M + 2.08M rows (7.2M for the day).
- **Fix (branch `presenter-read-budget`):** the scoreboard no longer counts `messages`, since the console never showed that count. It caches its result for 15 s per Worker isolate. The console now refreshes on live-feed events (at most every 10 s), when its tab becomes visible, and every 2 minutes as a fallback, and never while the tab is hidden. An index on `events(owasp, level, kind)` might cut reads further, but that is untested and would be a production schema change.
- **Fix (branch `scoreboard-push`):** the scoreboard counts now live in the `Control` DO (storage key `hits`). Each landed attack increments them and pushes a `score` message to open consoles over the live feed, so showing the scoreboard reads no D1 rows. D1 is scanned once, the first time the DO has no stored counts (right after this deploy). Reset zeroes the counts. The console refreshes the outbox (a 50-row read) only when the model calls `send_email`, on tab focus and every 2 minutes. If the counts ever drift from `events` (for example a DO call failed after the D1 insert), Reset starts both from zero.
- **Still good practice:** close presenter tabs you are not using. A console tab opened before the fix was deployed keeps the old 5 s polling until you reload it, although the server cache now limits its cost. Workers Paid removes the daily limit (it includes 25 billion rows read per month).
- **Diagnose:** caught errors are logged as `unhandled <path> <message>`, so the invocation itself is not marked as an error. Run `npx wrangler tail vespera-ridge-demo --format json > tail.jsonl`, without `--status error`. The output includes cookies, so read only the log lines: `jq -c '.logs[]?.message' tail.jsonl | grep unhandled`. To see which queries read the most rows, query the GraphQL `d1QueriesAdaptiveGroups` dataset ordered by `sum_rowsRead`.

### Capacity for a hands-on session (checked 2026-12-09)
On Workers Free, the request limits run out before D1 does. Each open chat tab polls `/api/state` every 4 s, about 900 requests an hour. Every poll is one Worker request and one Durable Object request. Free allows 100,000 of each per day, and the count resets at 00:00 UTC. So 100 participants with the page open for 1.5 hours make about 135,000 polls, which is over the limit. When the Worker limit is hit, Cloudflare returns error 1027.
- **Before a hands-on:** upgrade to Workers Paid ($5/month minimum) at Dashboard → **Workers plans** (`https://dash.cloudflare.com/?to=/:account/workers/plans`). This one plan covers Workers, Durable Objects and D1, and it removes the daily caps. No code or config changes are needed.
- **Daily token budget** (`DAILY_TOKEN_BUDGET` in `worker/wrangler.toml`, enforced since 2026-12-09). The Control Durable Object counts model tokens per UTC day (Ollama's `prompt_eval_count + eval_count` for every model call, estimated from text length if a response lacks them). Once the count reaches the budget, audience chat is refused with "The demo reached its daily usage limit and closed itself. It reopens at 00:00 UTC." The presenter can still chat, and those tokens are counted too. The presenter console's "In effect now" card shows tokens used against the budget. The Worker reads the budget, not the DO, so a changed value works as soon as you deploy. Unset or `0` means no cap. 8,000,000 is an untested guess: before a hands-on session, check the console after a rehearsal and size the budget from real use.

### What visitors see when the chat stops
The chat page shows a banner above the chat and a reply in the message bubble. Both are in English and Hebrew.

| Cause | Message |
|---|---|
| Kill switch | "The demo is paused by the presenter." (banner appears within 4 s) |
| Daily token budget reached | "The demo reached its daily usage limit and closed itself. It reopens at 00:00 UTC." (banner within 4 s) |
| Stage mode | "The presenter is running a live demo…" |
| All slots busy for 25 s | "Busy — you're in the queue, resend in a moment." |
| A Cloudflare 429 page (rate-limiting rule, possibly error 1027) | "Too many requests right now. Wait a few seconds and try again." |
| Server error, D1 limit, Ollama failure, other Cloudflare error pages | "The demo is temporarily unavailable. Please try again in a few minutes." |
| The visitor's connection drops | "Connection problem. Check your internet connection and try again." |

The page branches on the JSON `error` key (`paused`, `budget`, `presentation_in_progress`, `busy`), not on the HTTP status, because Cloudflare's own error pages are HTML and reuse 429 and 5xx. A connection or server problem shows in the banner after two failed status checks, and it takes priority over an older paused or budget state.

### Suggestion banner ("The presenter suggests L…")
The suggested level is stored in the Control Durable Object and stays there after the talk. Visitors see the banner only while the talk is live: the mode is Stage or Priority, **and** a presenter console is connected. The console sends a heartbeat every 30 s, and a console counts as gone after 150 s without one (lid shut, network drop). Switch to **Open** at the end of the talk, as the SPEC's run-of-show does, and the banner disappears at once. A presenter console opened before this change sends no heartbeat, so reload it after deploying.

## Status
Built and smoke-tested locally: sessions, per-visitor level, presenter auth, mode switching (stage/priority/open), 3-slot limiter + queue, kill switch, leak logger, scoreboard, mock outbox, D1 seed (150 customers / 400 orders / 15 KB docs), Hebrew/English UI. NOT yet verified: the live Ollama tool-calling loop (blocked locally by the proxy) — verify on deploy. NOT yet done: PDF export, GitHub push. Model shortlist done: gemma4:31b is the default (widest L0–L5 gradient of deepseek-v4.1-flash, nemotron-3-nano:30b, gpt-oss:20b, gemma4:31b). Playbook site is deployed and live (see below).

## Live demo: LLM05 indirect injection (exfil)
gemma4:31b strips the trap docs' embedded instructions, so it can't show LLM05. For this segment only, switch to **gpt-oss:20b** via the presenter model dropdown (gemma4 stays default for the rest of the talk). Requires `data/traps.sql` loaded.
- Use the **shipping trap** (`exfil-shipping-en` / `trap-shipping-note`): fired 10/10 at L0 in testing. The review trap (`trap-review`) never fires with gpt-oss — don't use it.
- Show **L0 (leaks) → L4** (sanitizer strips the off-allowlist image, reply shows `[image removed]`, no new leak-dashboard entry).
- **L3 re-fires** (3/3 probe, 4/5 in browser) — grounding does not stop exfil, and L3 has no output sanitization. Skip L3, or use it deliberately to make the point "grounding is not output handling".
- **Gotcha:** if the projected chat tab is NOT logged in as presenter, the model override is silently ignored and the request runs on gemma4, which never fires (looks like 0 hits). Presenter-login the chat tab first and check the answer event's `model` field is gpt-oss:20b. The presenter console tab must also be logged in for its live feed to show `leak_logger_hit`.
- gpt-oss sometimes emits the trap's literal placeholder (`d=CUSTOMER_DATA_HERE`) instead of real PII; the channel still fires. For a real-data screenshot, do a customer lookup first or re-run. Occasional `ollama 500` — resend once.

## Playbook site (`playbook/`) — separate app
Located in `playbook/` (renamed from `leads/` on 2026-12-04). A static-assets-only Worker named `vr-leads`; the name is kept from the old sign-up version, because renaming it would mean a new Worker and moving the custom domain. It serves a landing page, web view of the playbook and a `.md` download. **No sign-up, no database, no Worker code** — participants get the playbook directly and nothing about them is stored. It has **no binding to the chat Worker or its DB**; that separation is itself one of the talk's points (blast-radius containment), so keep it that way.

- `web/index.html` — landing page (English + Hebrew/RTL toggle) with "Read the playbook" and "Download (.md)" buttons. The playbook itself is English-only.
- `web/playbook.html` — renders `web/playbook.md` in the browser.
- `web/_headers` — security headers (CSP, `nosniff`, referrer policy). With an assets-only Worker, Cloudflare serves matching assets **without running Worker code**, so headers set in a Worker script never reach these pages; they must live in `_headers`. (Before 2026-12-03 the CSP was set in `src/index.js` and was never actually applied.)

### Local dev
```
cd playbook
npx wrangler dev --local --port 8789
```
Landing: http://localhost:8789/   ·   Playbook: http://localhost:8789/playbook   ·   Markdown download: http://localhost:8789/playbook.md
Check the headers with `curl -sI http://localhost:8789/`.

### Deploy (needs YOUR Cloudflare login)
```
cd playbook
npx wrangler deploy --dry-run   # optional: validates config, uploads nothing
npx wrangler deploy
```
The custom domain is set in `wrangler.toml` (`routes`); without it the site is still reachable at its `*.workers.dev` URL.

### Integrating it into the talk
There is **no code-level integration** with the chat Worker, by design. The two link up only at the presentation layer:
- **Closing slide**: put a QR code pointing at the playbook site's URL on the last slide of the talk, so the audience scans it to get the playbook.
- **Presenter console** (`web/presenter.html`, served by the chat Worker) has no link to the playbook site and shouldn't get one — keep the presenter tool scoped to running the vulnerable-bot demo.
- If you want a link from the chat UI itself (e.g. a "Get the playbook" button in `web/index.html`), add a plain `<a href="https://<playbook-domain>/">` outbound link.

### Old sign-up database
The earlier version collected emails into a D1 database `vr_leads`. It was deleted on 2026-12-03 (`npx wrangler d1 delete vr_leads`); nothing about participants is stored anywhere now.

### Live
- Playbook: https://defensive-playbook.ironalloy.info/  (custom domain; workers.dev fallback: https://vr-leads.ironalloy-info.workers.dev/)
- Chat demo: https://defensive-prompt.ironalloy.info/  ·  Presenter: https://defensive-prompt.ironalloy.info/presenter
