// Unit tests for the chat Worker and the Control Durable Object, with stub bindings (no wrangler needed).
// Run: cd worker && npm test
import test from "node:test";
import assert from "node:assert/strict";
import { Control } from "../src/control.js";

let n = 0;
// Fresh module per test: index.js keeps per-isolate caches at module level.
const loadWorker = async () => (await import(`../src/index.js?t=${++n}`)).default;

const D1_LIMIT = "D1_ERROR: Your account has exceeded D1's free tier daily row read limit.";

// Stub D1. `fail(sql)` decides which statements throw; `first`/`all` give canned results.
function makeDB({ fail = () => false, first = () => null, all = () => [] } = {}) {
  const calls = [];
  return {
    calls,
    prepare(sql) {
      calls.push(sql);
      const guard = () => { if (fail(sql)) throw new Error(D1_LIMIT); };
      const stmt = {
        bind: () => stmt,
        first: async () => { guard(); return first(sql); },
        all: async () => { guard(); return { results: all(sql) }; },
        run: async () => { guard(); return {}; },
      };
      return stmt;
    },
    batch: async () => [],
  };
}

// Stub Control DO binding; counts limiter acquire/release calls.
function makeControl(state) {
  const counts = { acquire: 0, release: 0 };
  const stub = {
    async fetch(url) {
      const p = new URL(url).pathname;
      if (p === "/state") return Response.json({ active: 0, queued: 0, ...state });
      if (p === "/acquire") { counts.acquire++; return Response.json({ ok: true }); }
      if (p === "/release") { counts.release++; return Response.json({ ok: true }); }
      return Response.json({ ok: true });
    },
  };
  return { counts, binding: { idFromName: () => "main", get: () => stub } };
}

const PASS = "test-passphrase";
async function presenterCookieFor(pass) {
  const enc = new TextEncoder(); const ts = String(Date.now());
  const k = await crypto.subtle.importKey("raw", enc.encode(pass), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = [...new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(ts)))].map(x => x.toString(16).padStart(2, "0")).join("");
  return `vr_presenter=${ts}.${sig}`;
}

function makeEnv({ db, control }) {
  return { DB: db, CONTROL: control.binding, PRESENTER_PASSPHRASE: PASS, DEFAULT_MODEL: "m", ALLOWED_MODELS: "m",
    MAX_INPUT_CHARS: "1200", MAX_TOOL_STEPS: "4", CANARIES_JSON: "{}",
    ASSETS: { fetch: async () => new Response("asset", { headers: { "content-type": "text/plain" } }) } };
}
const post = (path, body, cookie) => new Request(`https://x${path}`, { method: "POST",
  headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body || {}) });

// ---- error handling ----------------------------------------------------------
test("a D1 failure returns a JSON error instead of throwing (no Cloudflare 1101 page)", async () => {
  const worker = await loadWorker();
  const env = makeEnv({ db: makeDB({ fail: () => true }), control: makeControl({ mode: "open", suggestedLevel: 0, killed: false }) });
  const r = await worker.fetch(post("/api/session", {}, "vr_sid=abc"), env, {});
  assert.equal(r.status, 500);
  assert.match(r.headers.get("content-type"), /application\/json/);
  assert.equal((await r.json()).error, "unavailable");
});

test("/api/chat releases its limiter slot when a D1 write fails", async () => {
  const worker = await loadWorker();
  const control = makeControl({ mode: "open", suggestedLevel: 0, killed: false });
  const db = makeDB({
    first: (sql) => (sql.startsWith("SELECT * FROM sessions") ? { sid: "abc", level: 0 } : null),
    fail: (sql) => sql.startsWith("UPDATE sessions SET msg_count"),
  });
  const r = await worker.fetch(post("/api/chat", { message: "hi" }, "vr_sid=abc"), makeEnv({ db, control }), {});
  await r.text(); // drain the stream so the finally block runs
  assert.equal(control.counts.acquire, 1);
  assert.equal(control.counts.release, 1, "slot must be released");
});

// ---- scoreboard read budget --------------------------------------------------
test("scoreboard skips the messages table and caches its result between polls", async () => {
  const worker = await loadWorker();
  const db = makeDB({ all: (sql) => (sql.includes("FROM events") ? [{ level: 0, owasp: "LLM07", kind: "canary", n: 2 }] : []) });
  const env = makeEnv({ db, control: makeControl({}) });
  const cookie = await presenterCookieFor(PASS);
  const req = () => new Request("https://x/api/presenter/scoreboard", { headers: { cookie } });
  const a = await (await worker.fetch(req(), env, {})).json();
  const b = await (await worker.fetch(req(), env, {})).json();
  assert.deepEqual(a.hits, [{ level: 0, owasp: "LLM07", kind: "canary", n: 2 }]);
  assert.deepEqual(b, a);
  assert.equal(db.calls.filter(s => s.startsWith("SELECT") && s.includes("FROM messages")).length, 0, "no full scan of messages");
  assert.equal(db.calls.filter(s => s.startsWith("SELECT") && s.includes("FROM events")).length, 1, "second poll served from cache");
});

test("presenter reset clears the scoreboard cache", async () => {
  const worker = await loadWorker();
  const db = makeDB();
  const env = makeEnv({ db, control: makeControl({}) });
  const cookie = await presenterCookieFor(PASS);
  await worker.fetch(new Request("https://x/api/presenter/scoreboard", { headers: { cookie } }), env, {});
  await worker.fetch(post("/api/presenter/reset", {}, cookie), env, {});
  await worker.fetch(new Request("https://x/api/presenter/scoreboard", { headers: { cookie } }), env, {});
  assert.equal(db.calls.filter(s => s.startsWith("SELECT") && s.includes("FROM events")).length, 2);
});

// ---- suggestion banner gating ------------------------------------------------
const stateFor = async (ctl) => {
  const worker = await loadWorker();
  const r = await worker.fetch(new Request("https://x/api/state"), makeEnv({ db: makeDB(), control: makeControl(ctl) }), {});
  return r.json();
};
test("audience gets no suggestion in Open mode (after the talk)", async () => {
  assert.equal((await stateFor({ mode: "open", suggestedLevel: 3, presenterOnline: true })).suggestedLevel, null);
});
test("audience gets no suggestion when no presenter console is connected", async () => {
  assert.equal((await stateFor({ mode: "priority", suggestedLevel: 3, presenterOnline: false })).suggestedLevel, null);
});
test("audience gets the suggestion during the talk", async () => {
  assert.equal((await stateFor({ mode: "priority", suggestedLevel: 3, presenterOnline: true })).suggestedLevel, 3);
  assert.equal((await stateFor({ mode: "stage", suggestedLevel: 2, presenterOnline: true })).suggestedLevel, 2);
});
test("/api/session applies the same suggestion gating", async () => {
  const worker = await loadWorker();
  const db = makeDB({ first: () => ({ sid: "abc", level: 1 }) });
  const r = await worker.fetch(post("/api/session", {}, "vr_sid=abc"),
    makeEnv({ db, control: makeControl({ mode: "open", suggestedLevel: 4, presenterOnline: true, killed: false }) }), {});
  assert.equal((await r.json()).suggestedLevel, null);
});

// ---- Control DO: hibernation-safe sockets and console heartbeat ---------------
globalThis.WebSocketRequestResponsePair ??= class { constructor(req, res) { this.req = req; this.res = res; } };
const sock = ({ readyState = 1, connectedAt = Date.now(), lastPing = null, sent = [] } = {}) => ({
  readyState, lastPing, send: (s) => sent.push(JSON.parse(s)), deserializeAttachment: () => ({ connectedAt }), serializeAttachment() {} });
function makeDOState(sockets) {
  return { storage: { get: async () => undefined, put: async () => {} }, blockConcurrencyWhile: (fn) => fn(),
    acceptWebSocket: () => {}, getWebSockets: () => sockets, setWebSocketAutoResponse() {},
    getWebSocketAutoResponseTimestamp: (ws) => ws.lastPing };
}
const doState = async (sockets) => (await new Control(makeDOState(sockets), {}).fetch(new Request("https://do/state"))).json();

test("Control broadcasts to sockets that survived hibernation (fresh instance, empty memory)", async () => {
  const sent = [];
  const ctl = new Control(makeDOState([sock({ sent })]), {}); // constructor re-runs after wake-up
  await ctl.fetch(new Request("https://do/event", { method: "POST", body: JSON.stringify({ type: "event", kind: "k" }) }));
  assert.deepEqual(sent, [{ type: "event", kind: "k" }]);
});
test("Control /state reports whether a presenter console is connected", async () => {
  assert.equal((await doState([sock()])).presenterOnline, true);
  assert.equal((await doState([])).presenterOnline, false);
  assert.equal((await doState([sock({ readyState: 2 })])).presenterOnline, false, "closing socket");
});
test("a console that stopped sending heartbeats (lid shut, network drop) is not online", async () => {
  const old = Date.now() - 10 * 60 * 1000;
  assert.equal((await doState([sock({ connectedAt: old })])).presenterOnline, false, "no ping since connecting long ago");
  assert.equal((await doState([sock({ connectedAt: old, lastPing: new Date(old) })])).presenterOnline, false, "last ping long ago");
  assert.equal((await doState([sock({ connectedAt: old, lastPing: new Date(Date.now() - 20000) })])).presenterOnline, true, "recent ping");
});

// ---- chat stream errors ------------------------------------------------------
test("visitors get a generic chat error, not the raw D1 message", async () => {
  const worker = await loadWorker();
  const db = makeDB({
    first: (sql) => (sql.startsWith("SELECT * FROM sessions") ? { sid: "abc", level: 0 } : null),
    fail: (sql) => sql.startsWith("UPDATE sessions SET msg_count"),
  });
  const r = await worker.fetch(post("/api/chat", { message: "hi" }, "vr_sid=abc"), makeEnv({ db, control: makeControl({ mode: "open", killed: false }) }), {});
  const text = await r.text();
  assert.match(text, /"type":"error"/);
  assert.doesNotMatch(text, /D1_ERROR/);
  assert.match(text, /"error":"unavailable"/);
});
