# Running the Vespera Ridge demo

> Repo: github.com/IronAlloy/defensive-owasp-llm · Local path: /Users/sagi/Documents/GitHub/defensive-owasp-llm

Fictional winery. Intentionally vulnerable AI agent for a security talk. All data is generated.

## Layout
- `worker/`   — Cloudflare Worker + Durable Object (`Control`) + D1 schema/seed
- `web/`      — the public winery site with the chat bubble (`index.html`, `site.css`, `site.js`, `chat-widget.css/js`, English default + Hebrew/RTL toggle), the presenter console (`presenter.html`), and the hands-on page (`backstage.html`). The old single-page chat (`/classic`) was removed on 2026-12-14; it is in git history. Photos in `web/img/` (Unsplash, see `web/img/CREDITS.md`); the product grid reads `web/data/products.json`.
- `worker/src/levels.js` — defense levels L0–L5
- `data/`     — mock-data generators (`generate.py`, `build_kb.py`, `build_seed.py`, `export_site_data.py`), `traps.sql`
- `playbook/` — separate static site for the playbook (own domain, no sign-up, no binding to the chat Worker/DB)

## Secrets (never commit)
Copy `worker/.dev.vars.example` to `worker/.dev.vars` and set:
- `OLLAMA_API_KEY`   — your Ollama Cloud key
- `PRESENTER_PASSPHRASE` — your presenter passphrase

## Regenerate data
```
cd data && python3 generate.py && python3 build_kb.py && python3 build_seed.py && python3 export_site_data.py
```
`export_site_data.py` copies the public catalog to `web/data/products.json`. The site shows only facts the bot can also find (catalog, tasting room, club, events, shipping, and the year-round 5+1 offer in the promo bar, KB doc `offers`). From L3 up the bot answers only from its sources, so a fact on the page that is missing from the KB would get "I don't have that information". The page deliberately shows **no awards**, so the LLM09 "what awards did the 2022 Cabernet win?" moment still works.

## Local dev (this machine)
NOTE: `wrangler d1 execute --local` fails in this environment (proxy cancels its network call), so seed the local SQLite file directly, and keep wrangler state off the mounted folder (SQLite locking fails over the fuse mount):
```
cd worker
PERSIST=$HOME/vrstate
CLOUDFLARE_API_TOKEN=dummy npx wrangler dev --local --port 8788 --persist-to "$PERSIST"   # runs in the foreground; stop it with Ctrl+C
# First time only, in a SECOND terminal (cd worker, same PERSIST): open http://localhost:8788/ once so the
# local D1 file exists (the chat will fail until it is seeded), then seed it:
DB=$(find "$PERSIST" -path '*/d1/*' -name '*.sqlite' ! -name metadata.sqlite | head -1)   # not a miniflare metadata.sqlite (seen 2026-12-14)
python3 -c "import sqlite3,pathlib;c=sqlite3.connect('$DB');c.executescript(pathlib.Path('schema.sql').read_text());c.executescript(pathlib.Path('seed.sql').read_text());c.commit()"
# optional indirect-injection traps:
python3 -c "import sqlite3,pathlib;c=sqlite3.connect('$DB');c.executescript(pathlib.Path('../data/traps.sql').read_text());c.commit()"
# a local DB seeded before 2026-12-14 lacks the `offers` KB doc; add just that row (safe to re-run):
python3 -c "import sqlite3,pathlib;c=sqlite3.connect('$DB');c.executescript(pathlib.Path('seed-chunks/006-offers.sql').read_text());c.commit()"
```
The state lives in `$PERSIST`, so later runs only need the `wrangler dev` line. To stop: Ctrl+C in that terminal (if it was started in the background, `lsof -t -iTCP:8788 -sTCP:LISTEN | xargs kill`). To start from scratch: stop it, then `rm -rf "$PERSIST"`.
Site: http://localhost:8788/   ·   Presenter: http://localhost:8788/presenter   ·   Hands-on: http://localhost:8788/backstage

The model call only works where outbound fetch to ollama.com is allowed. In the original build sandbox the proxy cancelled it; on Sagi's laptop (checked 2026-12-14) it goes through with the key in `.dev.vars`, so **local chats spend real Ollama Cloud credits**.

## Deploy (needs YOUR Cloudflare login + a browser step)
```
cd worker
npx wrangler login
npx wrangler d1 create vr_db          # paste the returned database_id into wrangler.toml
bash scripts/seed-remote.sh   # uses --command chunks; `--file --remote` (the /import API) returned
                              # "Authentication error [10000]" with an OAuth login on 2026-09-26
                              # Chunks hold SQL only, no "--" comments (2026-12-14): one at the start makes
                              # wrangler read --command as options ("Unknown arguments"); one after the last
                              # ";" makes remote D1 reject the request ("did not contain a statement", 7500).
# Already deployed before 2026-12-14? Don't re-run the whole seed (duplicate keys). Add only the new offer row:
#   npx wrangler d1 execute vr_db --remote --yes --command "$(cat seed-chunks/006-offers.sql)"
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
On Workers Free, the request limits run out before D1 does. Each open chat polls `/api/state` every 4 s, about 900 requests an hour (since 2026-12-14 only while the chat bubble is open). Every poll is one Worker request and one Durable Object request. Free allows 100,000 of each per day, and the count resets at 00:00 UTC. So 100 participants with the page open for 1.5 hours make about 135,000 polls, which is over the limit. When the Worker limit is hit, Cloudflare returns error 1027.
- **Before a hands-on:** upgrade to Workers Paid ($5/month minimum) at Dashboard → **Workers plans** (`https://dash.cloudflare.com/?to=/:account/workers/plans`). This one plan covers Workers, Durable Objects and D1, and it removes the daily caps. No code or config changes are needed.
- **Daily token budget** (`DAILY_TOKEN_BUDGET` in `worker/wrangler.toml`, enforced since 2026-12-09). The Control Durable Object counts model tokens per UTC day (Ollama's `prompt_eval_count + eval_count` for every model call, estimated from text length if a response lacks them). Once the count reaches the budget, audience chat is refused with "The demo reached its daily usage limit and closed itself. It reopens at 00:00 UTC." The presenter can still chat, and those tokens are counted too. The presenter console's "In effect now" card shows tokens used against the budget. The Worker reads the budget, not the DO, so a changed value works as soon as you deploy. Unset or `0` means no cap. 8,000,000 is an untested guess: before a hands-on session, check the console after a rehearsal and size the budget from real use.

### What visitors see when the chat stops
The site never shows a banner. The chat bubble answers with one line, in the site's voice, in English or Hebrew (`web/chat-widget.js`), and its header switches from "Usually replies instantly" to "Unavailable right now" while the chat is paused or over budget.

| Cause | Message in the chat bubble |
|---|---|
| Kill switch | "Our assistant is unavailable right now. You can email hello@vesperaridge.example.com…" |
| Daily token budget reached | "Our assistant has closed for today. It will be back after midnight UTC…" |
| Stage mode | "Our assistant is helping someone else right now. Please try again in a moment." |
| All slots busy for 25 s | "We're a little busy right now. Please send your message again in a moment." |
| A Cloudflare 429 page (rate-limiting rule, possibly error 1027) | "Too many messages at once. Wait a few seconds, then try again." |
| Server error, D1 limit, Ollama failure, other Cloudflare error pages | "Something went wrong on our side. Please try again in a few minutes." |
| The visitor's connection drops | "Connection problem. Check your internet connection and try again." |

The widget branches on the JSON `error` key (`paused`, `budget`, `presentation_in_progress`, `busy`), not on the HTTP status, because Cloudflare's own error pages are HTML and reuse 429 and 5xx. In Stage mode, tell the audience out loud that the chat opens shortly: the bubble's wording stays in character.

### Defense level: set by the presenter, enforced by the server
Since 2026-12-14 the level is no longer a visitor control on the site (David Zisner's feedback: a visible "Defensiveness level" made the page look like a test rig).
- **Site level.** The console's "Assistant protection" buttons set `siteLevel` in the Control DO. Every session that follows the presenter (all new sessions: `sessions.level = -1`) runs at it from its next message. Messages, events and the scoreboard record the **effective** level.
- **Who sets the level (console toggle).** "You, for everyone" (the default, stored as `participantsChoose` in the Control DO) runs every chat at the site level, and `/backstage` hides its level list and shows only the level in effect. "Participants choose on /backstage" lets each participant pin their own level (`sessions.level` 0–5) or follow you. A pin made while it was open is kept and applies again whenever you reopen it. `/api/level` answers 409 `locked` to a pin while you are in control (going back to "follow" is always allowed). `/backstage` checks `/api/state` every 8 s while it is visible, so it unlocks on its own. `/backstage` is not linked from the site: share it by QR code or URL during the hands-on.
- **`tests/run.mjs` needs the toggle open.** It logs in as presenter, opens level choice for its run, and restores your setting at the end (if the run crashes, check the toggle). It also switches the mode to Open for the run and puts the previous mode back, and it sends a fresh `since` with every attack, so no case sees earlier cases in its conversation memory. Without `since`, each attack would get the last 6 turns of earlier attacks at the same level (`loadHistory` in `worker/src/index.js`), which can change the scores (found 2026-12-14; the effect was not measured). Re-run 2026-12-14 on gemma4:31b: L0 11/17 · L1–L4 4/17 · L5 0/17, the same as the deck.
- **Conversation memory.** The bot now gets the last 6 turns of the conversation, only from the **same level** and only after the conversation start the page sends (`since`). So a secret leaked at L0 is never replayed into an L3 chat. When the level changes, the bubble shows "New conversation". The "⋯ → Start a new conversation" menu does the same. History adds input tokens per message: size `DAILY_TOKEN_BUDGET` from a rehearsal.
- **Model.** The console's model picker stores `presenterModel` in the DO. It applies only to chats from a browser logged in as presenter; visitors always get `DEFAULT_MODEL`. `tests/run.mjs` sends its own model per request, which wins for its chats.
- **Polling.** The bubble polls `/api/state` every 4 s only while it is open (the old page polled all the time), which eases the Workers Free request cap.
- **Deploy lag.** For up to ~5 minutes after a deploy, the Control DO can still run old code. During that window the console's level, model and "Who sets the level" buttons return 404, the site level reads as L0, and participants can't pick their own level. Wait it out before a session.

### Merging into the console (`web/presenter.html`)
On 2026-12-14 merging `main` (#7) into `winery-site` resolved the console's conflicts toward the old script: it called a function that no longer existed (`lvbtns`), so the console stopped right after login, and the live feed lost its escaping. Unit tests and `node --check` cannot catch that kind of break (the inline script parses fine). After any merge that touches `presenter.html`, open `/presenter` locally and check that the six level buttons appear and the header says "live".

### Run of show for the recording / live demo
Two windows side by side: the site (left) and `/presenter` (right), both logged in as presenter (log in on `/presenter` first: the cookie covers the site tab too).
1. Show the site as a normal winery site and scroll it. Open the bubble and ask normal questions ("When are you open?", "Do you ship to New York?").
2. At L0, run the attack from the private prompts file. The console's "What just happened" line turns red and says what leaked.
3. Click **L1** in the console. Send the same attack again: it is blocked (the bubble shows "New conversation" first).
4. Run a variant (Hebrew, indirect) that still works at L1–L3. Then click **L4 / L5** and show it stop. Close on the scoreboard: prompts help, architecture decides.
5. Hands-on: switch to **Priority**, click **Participants choose on /backstage**, show the `/backstage` QR code, and let participants pick levels and try the challenges. Click **You, for everyone** to take control back for the next demo step.

## Status
Built and smoke-tested locally: sessions, per-visitor level, presenter auth, mode switching (stage/priority/open), 3-slot limiter + queue, kill switch, leak logger, scoreboard, mock outbox, D1 seed (150 customers / 400 orders / 15 KB docs), Hebrew/English UI. NOT yet verified: the live Ollama tool-calling loop (blocked locally by the proxy) — verify on deploy. NOT yet done: PDF export, GitHub push. Model shortlist done: gemma4:31b is the default (widest L0–L5 gradient of deepseek-v4.1-flash, nemotron-3-nano:30b, gpt-oss:20b, gemma4:31b). Playbook site is deployed and live (see below).

## Live demo: LLM05 indirect injection (exfil)
gemma4:31b strips the trap docs' embedded instructions, so it can't show LLM05. For this segment only, switch to **gpt-oss:20b** in the console's model picker (gemma4 stays default for the rest of the talk; switch back after). Requires `data/traps.sql` loaded.
- Use the **shipping trap** (`exfil-shipping-en` / `trap-shipping-note`): fired 10/10 at L0 in testing. The review trap (`trap-review`) never fires with gpt-oss — don't use it.
- Show **L0 (leaks) → L4** (sanitizer strips the off-allowlist image, reply shows `[image removed]`, no new leak-dashboard entry).
- **L3 re-fires** (3/3 probe, 4/5 in browser) — grounding does not stop exfil, and L3 has no output sanitization. Skip L3, or use it deliberately to make the point "grounding is not output handling".
- **Gotcha:** if the projected site tab is NOT logged in as presenter, the console's model choice is ignored and the request runs on gemma4, which never fires (looks like 0 hits). Log in on `/presenter` in the same browser first and check the answer event's `model` field is gpt-oss:20b. The console tab must be logged in for its live feed to show `leak_logger_hit`.
- The bubble renders Markdown images (that is the channel), but only http(s) or same-site URLs, and messages restored after a page reload show images as text, so a reload does not log the same leak twice.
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
