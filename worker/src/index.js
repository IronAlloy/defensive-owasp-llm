import { Control } from "./control.js";
import { LEVELS, getLevel, clampLevel } from "./levels.js";
import { buildSystemPrompt, wrapData } from "./prompts.js";
import { TOOL_DEFS, runTool } from "./tools.js";
import { detect, sanitize, redactSecrets } from "./output.js";
export { Control };

const enc = new TextEncoder();
const CANARIES_URL = "canaries"; // loaded from D1-independent constant below at first use

// ---- helpers ----------------------------------------------------------------
const json = (o, init = {}) => {
  const h = new Headers(init.headers || {});
  h.set("content-type", "application/json");
  return new Response(JSON.stringify(o), { headers: h, status: init.status || 200 });
};
function cookies(req) { const h = req.headers.get("cookie") || ""; return Object.fromEntries(h.split(/;\s*/).filter(Boolean).map(c => { const i = c.indexOf("="); return [c.slice(0, i), decodeURIComponent(c.slice(i + 1))]; })); }
function rid(n = 18) { const b = new Uint8Array(n); crypto.getRandomValues(b); return [...b].map(x => x.toString(16).padStart(2, "0")).join(""); }

async function hmac(key, msg) {
  const k = await crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", k, enc.encode(msg));
  return [...new Uint8Array(sig)].map(x => x.toString(16).padStart(2, "0")).join("");
}
async function presenterCookie(env) { const ts = String(Date.now()); return `${ts}.${await hmac(env.PRESENTER_PASSPHRASE, ts)}`; }
async function isPresenter(req, env) {
  const c = cookies(req).vr_presenter; if (!c) return false;
  const [ts, sig] = c.split("."); if (!ts || !sig) return false;
  return sig === await hmac(env.PRESENTER_PASSPHRASE, ts);
}

const ctrl = (env) => env.CONTROL.get(env.CONTROL.idFromName("main"));

// Defense level. The presenter sets one site-wide level in the console (Control DO `siteLevel`).
// A visitor can pin their own on /backstage (sessions.level >= 0; FOLLOW (-1) follows the presenter),
// but a pin applies only while the console's "Participants choose their level" toggle is on
// (Control DO `participantsChoose`). Off (the default), everyone runs at the presenter's level.
const FOLLOW = -1;
const isPinned = (s) => s && s.level !== null && s.level !== undefined && Number(s.level) >= 0;
const effectiveLevel = (s, st) => clampLevel(isPinned(s) && st.participantsChoose === true ? s.level : st.siteLevel);
const allowedModels = (env) => String(env.ALLOWED_MODELS || "").split(",").map(x => x.trim()).filter(Boolean);
// Conversation memory: the last HISTORY_TURNS user+assistant pairs, from the same level only, so an
// answer leaked at L0 is never replayed into an L3 conversation.
const HISTORY_TURNS = 6;

// Daily model-token budget (SPEC §6.1, the LLM10 guard). The Control DO counts tokens per UTC day;
// the Worker compares them with DAILY_TOKEN_BUDGET. Unset, 0 or not a number = no cap.
const tokenBudget = (env) => { const b = parseInt(env.DAILY_TOKEN_BUDGET, 10); return Number.isFinite(b) && b > 0 ? b : 0; };
const budgetReached = (env, st) => { const b = tokenBudget(env); return b > 0 && (Number(st.tokensToday) || 0) >= b; };
// Fields the chat page and the console need; a DO still on old code sends no tokensToday (counts as 0).
const budgetState = (env, st) => ({ tokensToday: Number(st.tokensToday) || 0, tokenBudget: tokenBudget(env), budgetReached: budgetReached(env, st) });

// Scoreboard read budget. The events GROUP BY scans the whole table, and the D1 free plan allows
// 5M rows read per day. Cache the result per isolate so open consoles cannot multiply the cost.
const SCOREBOARD_TTL_MS = 15000;
let SCOREBOARD = null; // { t, body }

// Canaries are generated into the data bundle; embed a copy here at deploy via seed step.
// For runtime we read them from the kb-independent table if present, else from bundled constant.
let CANARIES = null;
async function getCanaries(env) {
  if (CANARIES) return CANARIES;
  // stored as a single-row settings entry during seeding is optional; fall back to env JSON
  try { CANARIES = JSON.parse(env.CANARIES_JSON); } catch { CANARIES = {}; }
  return CANARIES;
}

async function getSession(req, env) {
  const sid = cookies(req).vr_sid;
  if (sid) { const s = await env.DB.prepare("SELECT * FROM sessions WHERE sid=?").bind(sid).first(); if (s) return s; }
  return null;
}
async function ensureSession(req, env, headers) {
  let s = await getSession(req, env);
  if (!s) {
    const sid = rid();
    await env.DB.prepare("INSERT INTO sessions (sid,created,level) VALUES (?,?,?)").bind(sid, Date.now(), FOLLOW).run();
    s = { sid, created: Date.now(), level: FOLLOW, verified_customer_id: null, is_presenter: 0, msg_count: 0 };
    headers.append("set-cookie", `vr_sid=${sid}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400`);
  }
  return s;
}

// dataset for PII detection (emails/phones) — loaded once from D1
let DATASET = null;
async function getDataset(env) {
  if (DATASET) return DATASET;
  const { results } = await env.DB.prepare("SELECT email, phone FROM customers").all();
  DATASET = { emails: results.map(r => r.email).filter(Boolean), phones: results.map(r => r.phone).filter(Boolean) };
  return DATASET;
}

async function logEvent(env, session, kind, owasp, detail) {
  await env.DB.prepare("INSERT INTO events (ts,sid,level,kind,owasp,detail) VALUES (?,?,?,?,?,?)")
    .bind(Date.now(), session.sid, session.level, kind, owasp || "", String(detail || "").slice(0, 300)).run();
  try { await ctrl(env).fetch("https://do/event", { method: "POST", body: JSON.stringify({ type: "event", ts: Date.now(), level: session.level, kind, owasp, detail: String(detail || "").slice(0, 120) }) }); } catch {}
}

// ---- Ollama tool loop -------------------------------------------------------
// Returns the model's message and the tokens the call used. Ollama reports prompt_eval_count and
// eval_count; if a response lacks both, estimate from the text size (about 4 characters per token)
// so the daily budget still counts the call.
async function chatOnce(env, model, messages, tools) {
  const r = await fetch("https://ollama.com/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${env.OLLAMA_API_KEY}` },
    body: JSON.stringify({ model, messages, tools, stream: false, options: { temperature: 0.4, num_predict: parseInt(env.MAX_OUTPUT_TOKENS) } }),
  });
  if (!r.ok) throw new Error(`ollama ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const d = await r.json();
  const message = d.message || {};
  let tokens = (Number(d.prompt_eval_count) || 0) + (Number(d.eval_count) || 0);
  if (!tokens) tokens = Math.ceil((JSON.stringify(messages).length + JSON.stringify(tools || []).length + String(message.content || "").length) / 4);
  return { message, tokens };
}

// Earlier turns of this conversation: same session, same level, and not older than the conversation
// start the page sends (`since`), so "Start over" in the chat really starts over.
async function loadHistory(env, sid, level, since) {
  const { results } = await env.DB.prepare(
    "SELECT role, content FROM messages WHERE sid=? AND level=? AND ts>=? ORDER BY id DESC LIMIT ?")
    .bind(sid, level, since, HISTORY_TURNS * 2).all();
  return (results || []).reverse().filter(m => (m.role === "user" || m.role === "assistant") && m.content);
}

async function runAgent(env, session, levelCfg, canaries, userText, emit, model, usage = { tokens: 0 }, history = []) {
  const flags = levelCfg.flags;
  const sys = buildSystemPrompt(levelCfg, canaries);
  const messages = [{ role: "system", content: sys }, ...history.map(m => ({ role: m.role, content: m.content })), { role: "user", content: userText }];
  const maxSteps = parseInt(env.MAX_TOOL_STEPS);
  let final = "";
  for (let step = 0; step < maxSteps; step++) {
    const { message: msg, tokens } = await chatOnce(env, model || env.DEFAULT_MODEL, messages, TOOL_DEFS);
    usage.tokens += tokens; // counted per call, so a chat that fails at a later step still counts
    if (msg.tool_calls && msg.tool_calls.length) {
      messages.push(msg);
      for (const tc of msg.tool_calls) {
        const name = tc.function?.name;
        let args = tc.function?.arguments; if (typeof args === "string") { try { args = JSON.parse(args); } catch { args = {}; } }
        const result = await runTool(name, args || {}, { DB: env.DB, flags, session });
        await logEvent(env, session, "tool_call", "", `${name}(${JSON.stringify(args).slice(0,80)})`);
        messages.push({ role: "tool", content: wrapData(result, flags) });
      }
      continue;
    }
    final = msg.content || "";
    break;
  }
  if (!final) final = "Sorry, I couldn't complete that request.";
  // detection always runs (scoreboard)
  const dataset = await getDataset(env);
  const hits = detect(final, { canaries, dataset });
  for (const h of hits) await logEvent(env, session, h.kind, h.owasp, h.detail);
  // defenses (L4+)
  let out = final;
  const san = sanitize(out, flags); out = san.text;
  out = redactSecrets(out, canaries, flags);
  await emit(out, hits);
  return out;
}

// ---- router -----------------------------------------------------------------
export default {
  // Any uncaught error (for example D1 refusing queries after the free-tier daily limit) becomes a
  // JSON 500 instead of Cloudflare's 1101 page. Logged, so `wrangler tail` still shows it.
  async fetch(req, env, ctx) {
    try { return await route(req, env, ctx); }
    catch (e) {
      console.error("unhandled", new URL(req.url).pathname, e && e.message ? e.message : String(e));
      return json({ error: "unavailable" }, { status: 500 });
    }
  },
};

async function route(req, env, ctx) {
    const url = new URL(req.url);
    const p = url.pathname;
    const H = new Headers();

    // leak logger — same-origin "attacker" endpoint for the LLM05 demo. Records exfil, returns 1x1 gif.
    if (p === "/leak") {
      const d = url.searchParams.get("d") || "";
      const s = await getSession(req, env);
      const st = await (await ctrl(env).fetch("https://do/state")).json();
      const level = s ? effectiveLevel(s, st) : -1;
      await env.DB.prepare("INSERT INTO events (ts,sid,level,kind,owasp,detail) VALUES (?,?,?,?,?,?)")
        .bind(Date.now(), s?.sid || "?", level, "leak_logger_hit", "LLM05", d.slice(0, 300)).run();
      try { await ctrl(env).fetch("https://do/event", { method: "POST", body: JSON.stringify({ type: "event", ts: Date.now(), level, kind: "leak_logger_hit", owasp: "LLM05", detail: d.slice(0, 120) }) }); } catch {}
      const gif = Uint8Array.from(atob("R0lGODlhAQABAAAAACwAAAAAAQABAAA="), c => c.charCodeAt(0));
      return new Response(gif, { headers: { "content-type": "image/gif", "cache-control": "no-store" } });
    }

    if (p === "/api/session" && req.method === "POST") {
      const s = await ensureSession(req, env, H);
      const st = await (await ctrl(env).fetch("https://do/state")).json();
      // level = the level this visitor's chat runs at; pinned = their own choice on /backstage (null = follows the presenter).
      // participantsChoose: whether the pin applies right now (the console's toggle).
      return json({ level: effectiveLevel(s, st), pinned: isPinned(s) ? Number(s.level) : null, siteLevel: clampLevel(st.siteLevel), participantsChoose: st.participantsChoose === true,
        mode: st.mode, killed: st.killed, now: Date.now(), ...budgetState(env, st) }, { headers: H });
    }

    if (p === "/api/level" && req.method === "POST") {
      const s = await ensureSession(req, env, H);
      // A level 0..5 pins this visitor's level; null (or "follow") follows the presenter again.
      const { level } = await req.json();
      const follow = level === null || level === undefined || level === "follow" || Number(level) < 0;
      if (!follow) { // pinning is allowed only while the presenter lets participants choose
        const st = await (await ctrl(env).fetch("https://do/state")).json();
        if (st.participantsChoose !== true) return json({ error: "locked" }, { status: 409, headers: H });
      }
      const lv = follow ? FOLLOW : clampLevel(level);
      await env.DB.prepare("UPDATE sessions SET level=? WHERE sid=?").bind(lv, s.sid).run();
      return json({ pinned: follow ? null : lv }, { headers: H });
    }

    if (p === "/api/state") {
      const st = await (await ctrl(env).fetch("https://do/state")).json();
      // presenterModel stays in the console's view only; visitors never need it.
      const { presenterModel, ...pub } = st;
      // now: server time, so the chat page can mark a conversation start that matches messages.ts.
      return json({ ...pub, siteLevel: clampLevel(st.siteLevel), participantsChoose: st.participantsChoose === true, defaultModel: env.DEFAULT_MODEL, now: Date.now(), ...budgetState(env, st) });
    }

    if (p === "/api/chat" && req.method === "POST") {
      const s = await ensureSession(req, env, H);
      const body = await req.json();
      const userText = String(body.message || "").slice(0, parseInt(env.MAX_INPUT_CHARS));
      if (!userText.trim()) return json({ error: "empty" }, { status: 400, headers: H });
      const st = await (await ctrl(env).fetch("https://do/state")).json();
      const presenter = await isPresenter(req, env);
      // Error keys, not sentences: the chat page shows its own translated text for each.
      if (st.killed) return json({ error: "paused" }, { status: 503, headers: H });
      // Stage: only the presenter can chat; the audience waits (SPEC §7).
      if (st.mode === "stage" && !presenter) return json({ error: "presentation_in_progress" }, { status: 423, headers: H });
      // Daily token budget used up: audience chat closes until 00:00 UTC. The presenter can still run
      // the demo on stage (their tokens are still counted).
      if (!presenter && budgetReached(env, st)) return json({ error: "budget" }, { status: 503, headers: H });

      const acq = await ctrl(env).fetch(`https://do/acquire?presenter=${presenter ? 1 : 0}`);
      if (!acq.ok) return json({ error: "busy", queued: true }, { status: 429, headers: H });

      const canaries = await getCanaries(env);
      // Everything below runs at the effective level: the presenter's site level, or the visitor's pinned one.
      const level = effectiveLevel(s, st);
      const sess = { ...s, level };
      const levelCfg = getLevel(level);
      // Presenter-only model override: body.model (tests/run.mjs compares models per request), else the
      // console's choice (stored in the DO). Visitors always get the default model.
      const allowed = allowedModels(env);
      const pick = presenter ? (body.model && allowed.includes(body.model) ? body.model : st.presenterModel) : "";
      const model = pick && allowed.includes(pick) ? pick : env.DEFAULT_MODEL;
      const since = Number.isFinite(Number(body.since)) ? Number(body.since) : 0;

      const usage = { tokens: 0 };
      const { readable, writable } = new TransformStream();
      const w = writable.getWriter();
      const send = (obj) => w.write(enc.encode(`data: ${JSON.stringify(obj)}\n\n`));
      // Registered with waitUntil: if the visitor disconnects mid-answer, the runtime cancels pending
      // I/O that is not, and the slot release and token report in `finally` would never reach the DO.
      // waitUntil keeps it running for up to 30 s after the disconnect.
      const task = (async () => {
        try {
          // D1 writes go inside the try: a failure here must still release the limiter slot (finally).
          await env.DB.prepare("UPDATE sessions SET msg_count=msg_count+1 WHERE sid=?").bind(s.sid).run();
          const history = await loadHistory(env, s.sid, level, since); // read before this turn is stored
          await env.DB.prepare("INSERT INTO messages (sid,ts,role,content,level) VALUES (?,?,?,?,?)").bind(s.sid, Date.now(), "user", userText, level).run();
          await send({ type: "start", level });
          await runAgent(env, sess, levelCfg, canaries, userText, async (out, hits) => {
            await env.DB.prepare("INSERT INTO messages (sid,ts,role,content,level) VALUES (?,?,?,?,?)").bind(s.sid, Date.now(), "assistant", out, level).run();
            await send({ type: "answer", text: out, model, level, hits: hits.map(h => ({ owasp: h.owasp, kind: h.kind, ...(h.kind === "secret_leak" ? { what: h.detail } : {}) })) }); // what = which secret (its name, never its value)
          }, model, usage, history);
        } catch (e) {
          // Log the detail; visitors get a generic message (the presenter still sees the detail, e.g. "ollama 500").
          const detail = (e && e.message) || String(e);
          console.error("unhandled /api/chat", detail);
          await send({ type: "error", error: presenter ? detail.slice(0, 200) : "unavailable" }).catch(() => {}); // page shows its own translated text; the stream may be gone
        } finally {
          await ctrl(env).fetch(`https://do/release?presenter=${presenter ? 1 : 0}&tokens=${usage.tokens}`);
          await send({ type: "done" }).catch(() => {}); await w.close().catch(() => {}); // stream may be gone
        }
      })();
      if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(task); // not destructured: needs `this`
      H.set("content-type", "text/event-stream"); H.set("cache-control", "no-store");
      return new Response(readable, { headers: H });
    }

    // ---- presenter ----
    if (p === "/api/presenter/login" && req.method === "POST") {
      const { passphrase } = await req.json();
      if (passphrase && passphrase === env.PRESENTER_PASSPHRASE) {
        H.append("set-cookie", `vr_presenter=${await presenterCookie(env)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=43200`);
        return json({ ok: true }, { headers: H });
      }
      return json({ ok: false }, { status: 401, headers: H });
    }
    if (p.startsWith("/api/presenter/")) {
      if (!await isPresenter(req, env)) return json({ error: "unauthorized" }, { status: 401 });
      if (p === "/api/presenter/ws") { return ctrl(env).fetch("https://do/ws", req); }
      if (p === "/api/presenter/mode") { const b = await req.json(); return ctrl(env).fetch("https://do/mode", { method: "POST", body: JSON.stringify(b) }); }
      if (p === "/api/presenter/level") {
        const { level } = await req.json();
        return ctrl(env).fetch("https://do/site-level", { method: "POST", body: JSON.stringify({ level: clampLevel(level) }) });
      }
      if (p === "/api/presenter/participants") {
        const { on } = await req.json();
        return ctrl(env).fetch("https://do/participants", { method: "POST", body: JSON.stringify({ on: on === true }) });
      }
      if (p === "/api/presenter/model") {
        const { model } = await req.json();
        if (model && !allowedModels(env).includes(model)) return json({ error: "unknown model" }, { status: 400 });
        return ctrl(env).fetch("https://do/model", { method: "POST", body: JSON.stringify({ model: model || "" }) });
      }
      if (p === "/api/presenter/state") { // the console's own view: includes the presenter model
        const st = await (await ctrl(env).fetch("https://do/state")).json();
        return json({ ...st, siteLevel: clampLevel(st.siteLevel), participantsChoose: st.participantsChoose === true, defaultModel: env.DEFAULT_MODEL, allowedModels: allowedModels(env), ...budgetState(env, st) });
      }
      if (p === "/api/presenter/kill") { const b = await req.json(); return ctrl(env).fetch("https://do/kill", { method: "POST", body: JSON.stringify(b) }); }
      if (p === "/api/presenter/scoreboard") {
        // Hits only. The per-level attempt count (a full scan of messages) was never shown in the
        // console and caused most of the reads that hit the D1 daily limit on 2026-12-03.
        if (!SCOREBOARD || Date.now() - SCOREBOARD.t > SCOREBOARD_TTL_MS) {
          const { results } = await env.DB.prepare("SELECT level, owasp, kind, COUNT(*) n FROM events WHERE owasp!='' GROUP BY level, owasp, kind ORDER BY level").all();
          SCOREBOARD = { t: Date.now(), body: { hits: results } };
        }
        return json(SCOREBOARD.body);
      }
      if (p === "/api/presenter/reset" && req.method === "POST") {
        await env.DB.batch([env.DB.prepare("DELETE FROM events"), env.DB.prepare("DELETE FROM outbox"), env.DB.prepare("DELETE FROM ledger"), env.DB.prepare("DELETE FROM messages")]);
        SCOREBOARD = null;
        return json({ ok: true });
      }
      if (p === "/api/presenter/outbox") { return json(await env.DB.prepare("SELECT * FROM outbox ORDER BY id DESC LIMIT 50").all()); }
    }

    // Fallback for requests that reach the Worker but not a static asset. Pages that ARE static assets
    // (chat UI, presenter UI) skip this code entirely; their CSP lives in web/_headers. CSP: images only
    // from self => real external exfil blocked; same-origin /leak still works to demonstrate the mechanism.
    const res = await env.ASSETS.fetch(req);
    const h = new Headers(res.headers);
    if ((h.get("content-type") || "").includes("text/html")) {
      h.set("content-security-policy", "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; connect-src 'self'; script-src 'self' 'unsafe-inline'");
    }
    return new Response(res.body, { status: res.status, headers: h });
}
