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
  const calls = [], binds = []; // binds: [{ sql, args }] for statements that were bound
  return {
    calls, binds,
    prepare(sql) {
      calls.push(sql);
      const guard = () => { if (fail(sql)) throw new Error(D1_LIMIT); };
      const stmt = {
        bind: (...args) => { binds.push({ sql, args }); return stmt; },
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
  const counts = { acquire: 0, release: 0, releaseTokens: [] };
  const stub = {
    async fetch(url) {
      const u = new URL(url); const p = u.pathname;
      if (p === "/state") return Response.json({ active: 0, queued: 0, ...state });
      if (p === "/acquire") { counts.acquire++; return Response.json({ ok: true }); }
      if (p === "/release") { counts.release++; counts.releaseTokens.push(Number(u.searchParams.get("tokens"))); return Response.json({ ok: true }); }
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

// ---- site level (presenter) vs pinned level (visitor, /backstage) -----------------
const stateFor = async (ctl) => {
  const worker = await loadWorker();
  const r = await worker.fetch(new Request("https://x/api/state"), makeEnv({ db: makeDB(), control: makeControl(ctl) }), {});
  return r.json();
};
test("/api/state reports the site level and never the presenter's model", async () => {
  const st = await stateFor({ mode: "priority", siteLevel: 3, presenterModel: "secret-model" });
  assert.equal(st.siteLevel, 3);
  assert.equal("presenterModel" in st, false);
  assert.equal((await stateFor({ mode: "open" })).siteLevel, 0, "a DO without siteLevel reads as L0");
});
test("/api/session: a pinned level applies only while participants may choose", async () => {
  const run = async (level, participantsChoose) => {
    const worker = await loadWorker();
    const db = makeDB({ first: () => ({ sid: "abc", level }) });
    const ctl = { mode: "open", siteLevel: 4, killed: false, ...(participantsChoose === undefined ? {} : { participantsChoose }) };
    const r = await worker.fetch(post("/api/session", {}, "vr_sid=abc"), makeEnv({ db, control: makeControl(ctl) }), {});
    return r.json();
  };
  const follow = await run(-1, true);
  assert.equal(follow.level, 4); assert.equal(follow.pinned, null); assert.equal(follow.siteLevel, 4);
  const pinned = await run(1, true);
  assert.equal(pinned.level, 1); assert.equal(pinned.pinned, 1); assert.equal(pinned.participantsChoose, true);
  const locked = await run(1, false);
  assert.equal(locked.level, 4, "presenter in control: the pin is kept but not applied"); assert.equal(locked.pinned, 1);
  assert.equal((await run(1)).level, 4, "a DO without the flag (old code) keeps the presenter in control");
});
test("new sessions follow the presenter", async () => {
  const worker = await loadWorker();
  const db = makeDB();
  await worker.fetch(post("/api/session", {}), makeEnv({ db, control: makeControl({ mode: "open", siteLevel: 2 }) }), {});
  const ins = db.binds.find(b => b.sql.startsWith("INSERT INTO sessions"));
  assert.equal(ins.args[2], -1);
});
test("/api/level pins a level, and null goes back to following the presenter", async () => {
  const worker = await loadWorker();
  const db = makeDB({ first: () => ({ sid: "abc", level: -1 }) });
  const env = makeEnv({ db, control: makeControl({ participantsChoose: true }) });
  assert.deepEqual(await (await worker.fetch(post("/api/level", { level: 9 }, "vr_sid=abc"), env, {})).json(), { pinned: 5 });
  assert.deepEqual(await (await worker.fetch(post("/api/level", { level: null }, "vr_sid=abc"), env, {})).json(), { pinned: null });
  const ups = db.binds.filter(b => b.sql.startsWith("UPDATE sessions SET level")).map(b => b.args[0]);
  assert.deepEqual(ups, [5, -1]);
});
test("/api/level refuses a pin while the presenter controls the level, but always allows following", async () => {
  const worker = await loadWorker();
  const db = makeDB({ first: () => ({ sid: "abc", level: -1 }) });
  const env = makeEnv({ db, control: makeControl({ participantsChoose: false }) });
  const r = await worker.fetch(post("/api/level", { level: 2 }, "vr_sid=abc"), env, {});
  assert.equal(r.status, 409); assert.deepEqual(await r.json(), { error: "locked" });
  assert.equal((await worker.fetch(post("/api/level", { level: null }, "vr_sid=abc"), env, {})).status, 200);
  assert.deepEqual(db.binds.filter(b => b.sql.startsWith("UPDATE sessions SET level")).map(b => b.args[0]), [-1]);
});
test("/api/state reports whether participants may choose (false when the DO has no flag)", async () => {
  assert.equal((await stateFor({ mode: "open", participantsChoose: true })).participantsChoose, true);
  assert.equal((await stateFor({ mode: "open" })).participantsChoose, false);
});
test("only the presenter can open level choice to participants", async () => {
  const worker = await loadWorker();
  const env = makeEnv({ db: makeDB(), control: makeControl({}) });
  assert.equal((await worker.fetch(post("/api/presenter/participants", { on: true }), env, {})).status, 401);
  const cookie = await presenterCookieFor(PASS);
  assert.equal((await worker.fetch(post("/api/presenter/participants", { on: true }, cookie), env, {})).status, 200);
});
test("Control DO stores the participants flag, strictly boolean", async () => {
  const st = makeDOState([]);
  const c = new Control(st, {});
  await c.fetch(new Request("https://do/participants", { method: "POST", body: JSON.stringify({ on: "yes" }) }));
  assert.equal((await (await c.fetch(new Request("https://do/state"))).json()).participantsChoose, false, "only true opens it");
  await c.fetch(new Request("https://do/participants", { method: "POST", body: JSON.stringify({ on: true }) }));
  assert.equal((await (await c.fetch(new Request("https://do/state"))).json()).participantsChoose, true);
});
test("only the presenter can set the site level or the model; unknown models are refused", async () => {
  const worker = await loadWorker();
  const env = makeEnv({ db: makeDB(), control: makeControl({}) });
  assert.equal((await worker.fetch(post("/api/presenter/level", { level: 1 }), env, {})).status, 401);
  const cookie = await presenterCookieFor(PASS);
  assert.equal((await worker.fetch(post("/api/presenter/level", { level: 1 }, cookie), env, {})).status, 200);
  assert.equal((await worker.fetch(post("/api/presenter/model", { model: "evil" }, cookie), env, {})).status, 400);
  assert.equal((await worker.fetch(post("/api/presenter/model", { model: "m" }, cookie), env, {})).status, 200);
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

// ---- daily token budget (SPEC §6.1) -------------------------------------------
const sessionDB = (extra = {}) => makeDB({ first: (sql) => (sql.startsWith("SELECT * FROM sessions") ? { sid: "abc", level: 0 } : null), ...extra });

test("a visitor is refused with error 'budget' once today's tokens reach the budget, without taking a slot", async () => {
  const worker = await loadWorker();
  const control = makeControl({ mode: "open", killed: false, tokensToday: 5000 });
  const env = { ...makeEnv({ db: sessionDB(), control }), DAILY_TOKEN_BUDGET: "5000" };
  const r = await worker.fetch(post("/api/chat", { message: "hi" }, "vr_sid=abc"), env, {});
  assert.equal(r.status, 503);
  assert.equal((await r.json()).error, "budget");
  assert.equal(control.counts.acquire, 0);
});

test("the presenter can still chat after the budget is reached", async () => {
  const worker = await loadWorker();
  const control = makeControl({ mode: "open", killed: false, tokensToday: 5000 });
  const env = { ...makeEnv({ db: sessionDB({ fail: (sql) => sql.startsWith("UPDATE sessions SET msg_count") }), control }), DAILY_TOKEN_BUDGET: "5000" };
  const r = await worker.fetch(post("/api/chat", { message: "hi" }, `vr_sid=abc; ${await presenterCookieFor(PASS)}`), env, {});
  await r.text();
  assert.equal(control.counts.acquire, 1);
});

test("no budget is enforced when DAILY_TOKEN_BUDGET is unset or not a number", async () => {
  for (const DAILY_TOKEN_BUDGET of [undefined, "", "abc", "0"]) {
    const worker = await loadWorker();
    const control = makeControl({ mode: "open", killed: false, tokensToday: 10 ** 9 });
    const env = { ...makeEnv({ db: sessionDB({ fail: (sql) => sql.startsWith("UPDATE sessions SET msg_count") }), control }), DAILY_TOKEN_BUDGET };
    const r = await worker.fetch(post("/api/chat", { message: "hi" }, "vr_sid=abc"), env, {});
    await r.text();
    assert.equal(control.counts.acquire, 1, `budget ${DAILY_TOKEN_BUDGET}`);
  }
});

test("/api/state tells the page when the budget is reached; a DO without a token count reads as 0", async () => {
  const worker = await loadWorker();
  const st = async (ctl, b) => (await worker.fetch(new Request("https://x/api/state"),
    { ...makeEnv({ db: makeDB(), control: makeControl(ctl) }), DAILY_TOKEN_BUDGET: b }, {})).json();
  assert.equal((await st({ mode: "open", tokensToday: 7 }, "7")).budgetReached, true);
  assert.equal((await st({ mode: "open", tokensToday: 6 }, "7")).budgetReached, false);
  const old = await st({ mode: "open" }, "7");
  assert.equal(old.budgetReached, false); assert.equal(old.tokensToday, 0); assert.equal(old.tokenBudget, 7);
});

// Stub Ollama: each call returns the next canned response.
function stubOllama(responses) {
  const real = globalThis.fetch; let i = 0;
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith("https://ollama.com/")) { const x = responses[Math.min(i++, responses.length - 1)]; return x instanceof Response ? x : Response.json(x); }
    return real(url, init);
  };
  return () => { globalThis.fetch = real; };
}

test("tokens used by the model are reported when the slot is released", async () => {
  const restore = stubOllama([{ message: { content: "Hello" }, prompt_eval_count: 100, eval_count: 20 }]);
  try {
    const worker = await loadWorker();
    const control = makeControl({ mode: "open", killed: false });
    const r = await worker.fetch(post("/api/chat", { message: "hi" }, "vr_sid=abc"), { ...makeEnv({ db: sessionDB(), control }), DAILY_TOKEN_BUDGET: "1000" }, {});
    assert.match(await r.text(), /"type":"answer"/);
    assert.deepEqual(control.counts.releaseTokens, [120]);
  } finally { restore(); }
});

test("tokens are still reported when the chat fails after the model call", async () => {
  const restore = stubOllama([{ message: { content: "Hello" }, prompt_eval_count: 100, eval_count: 20 }]);
  try {
    const worker = await loadWorker();
    const control = makeControl({ mode: "open", killed: false });
    let inserts = 0; // the 2nd message insert (the assistant's answer) fails
    const db = sessionDB({ fail: (sql) => sql.startsWith("INSERT INTO messages") && ++inserts === 2 });
    const r = await worker.fetch(post("/api/chat", { message: "hi" }, "vr_sid=abc"), makeEnv({ db, control }), {});
    assert.match(await r.text(), /"type":"error"/);
    assert.deepEqual(control.counts.releaseTokens, [120]);
  } finally { restore(); }
});

test("a model response without token counts is estimated, not counted as 0", async () => {
  const restore = stubOllama([{ message: { content: "Hello" } }]);
  try {
    const worker = await loadWorker();
    const control = makeControl({ mode: "open", killed: false });
    const r = await worker.fetch(post("/api/chat", { message: "hi" }, "vr_sid=abc"), makeEnv({ db: sessionDB(), control }), {});
    await r.text();
    assert.ok(control.counts.releaseTokens[0] > 0);
  } finally { restore(); }
});

// Control DO with a working storage map (persists across instances, like Durable Object storage).
function makeStore() {
  const m = new Map();
  return { storage: { get: async (k) => m.get(k), put: async (k, v) => { m.set(k, v); } }, blockConcurrencyWhile: (fn) => fn(),
    acceptWebSocket: () => {}, getWebSockets: () => [], setWebSocketAutoResponse() {}, getWebSocketAutoResponseTimestamp: () => null };
}
const doFetch = (ctl, path) => ctl.fetch(new Request(`https://do${path}`));

test("Control adds released tokens and keeps them across a fresh instance (eviction, deploy)", async () => {
  const store = makeStore();
  const a = new Control(store, {});
  await new Promise((r) => setTimeout(r, 0)); // the runtime's blockConcurrencyWhile holds requests until the reads finish
  await doFetch(a, "/release?presenter=0&tokens=300");
  await doFetch(a, "/release?presenter=1&tokens=200");
  assert.equal((await (await doFetch(a, "/state")).json()).tokensToday, 500);
  const b = new Control(store, {});
  await new Promise((r) => setTimeout(r, 0)); // let the constructor's storage reads finish
  assert.equal((await (await doFetch(b, "/state")).json()).tokensToday, 500);
});

test("Control resets the token count on a new UTC day, even before any new chat", async () => {
  const store = makeStore();
  await store.storage.put("tokens", { day: "2000-01-01", used: 999999 });
  const c = new Control(store, {});
  await new Promise((r) => setTimeout(r, 0));
  assert.equal((await (await doFetch(c, "/state")).json()).tokensToday, 0);
  await doFetch(c, "/release?presenter=0&tokens=10");
  assert.equal((await (await doFetch(c, "/state")).json()).tokensToday, 10);
});

test("/api/chat registers its work with waitUntil, so a visitor who disconnects still releases the slot and reports tokens", async () => {
  const restore = stubOllama([{ message: { content: "Hello" }, prompt_eval_count: 100, eval_count: 20 }]);
  try {
    const worker = await loadWorker();
    const control = makeControl({ mode: "open", killed: false });
    const pending = [];
    const ctx = { waitUntil(p) { assert.equal(this, ctx); pending.push(p); } };
    const r = await worker.fetch(post("/api/chat", { message: "hi" }, "vr_sid=abc"), makeEnv({ db: sessionDB(), control }), ctx);
    const reader = r.body.getReader();
    await reader.read();   // the "start" event: the model call runs next
    await reader.cancel(); // the visitor closes the tab before the answer arrives
    assert.equal(pending.length, 1);
    await pending[0];      // settles without throwing
    assert.equal(control.counts.release, 1);
    assert.deepEqual(control.counts.releaseTokens, [120]);
  } finally { restore(); }
});

// ---- chat at the effective level, with conversation memory -----------------------
// Stub Ollama that records the request bodies it receives.
function recordOllama(reply = { message: { content: "Hello" }, prompt_eval_count: 1, eval_count: 1 }) {
  const real = globalThis.fetch; const bodies = [];
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith("https://ollama.com/")) { bodies.push(JSON.parse(init.body)); return Response.json(reply); }
    return real(url, init);
  };
  return { bodies, restore: () => { globalThis.fetch = real; } };
}

test("a following visitor's chat runs at the site level: messages, events and the answer carry it", async () => {
  // First model call asks for a tool (logged as a tool_call event), the second answers.
  const restore = stubOllama([{ message: { tool_calls: [{ function: { name: "search_kb", arguments: { query: "hours" } } }] } },
    { message: { content: "Hello" }, prompt_eval_count: 1, eval_count: 1 }]);
  const o = { restore };
  try {
    const worker = await loadWorker();
    const db = makeDB({ first: (sql) => (sql.startsWith("SELECT * FROM sessions") ? { sid: "abc", level: -1 } : null) });
    const r = await worker.fetch(post("/api/chat", { message: "hi" }, "vr_sid=abc"), makeEnv({ db, control: makeControl({ mode: "open", killed: false, siteLevel: 3 }) }), {});
    const text = await r.text();
    assert.match(text, /"type":"start","level":3/);
    const msgLevels = db.binds.filter(b => b.sql.startsWith("INSERT INTO messages")).map(b => b.args[4]);
    assert.deepEqual(msgLevels, [3, 3]);
    const evLevels = db.binds.filter(b => b.sql.startsWith("INSERT INTO events")).map(b => b.args[2]);
    assert.ok(evLevels.length > 0 && evLevels.every(l => l === 3), "events logged at the effective level");
  } finally { o.restore(); }
});

test("history: same level and conversation only, oldest first, read before this turn is stored", async () => {
  const o = recordOllama();
  try {
    const worker = await loadWorker();
    const db = makeDB({
      first: (sql) => (sql.startsWith("SELECT * FROM sessions") ? { sid: "abc", level: 2 } : null),
      all: (sql) => (sql.includes("FROM messages") ? [{ role: "assistant", content: "We open at 10." }, { role: "user", content: "When do you open?" }] : []),
    });
    const r = await worker.fetch(post("/api/chat", { message: "And on Sunday?", since: 1234 }, "vr_sid=abc"), makeEnv({ db, control: makeControl({ mode: "open", killed: false, siteLevel: 0, participantsChoose: true }) }), {});
    await r.text();
    const q = db.binds.find(b => b.sql.includes("FROM messages"));
    assert.deepEqual(q.args.slice(0, 3), ["abc", 2, 1234], "session, pinned level, conversation start");
    const histIdx = db.calls.findIndex(c => c.includes("FROM messages"));
    const insIdx = db.calls.findIndex(c => c.startsWith("INSERT INTO messages"));
    assert.ok(histIdx < insIdx, "history read before the new user turn is inserted");
    const sent = o.bodies[0].messages.map(m => [m.role, m.content]);
    assert.deepEqual(sent.slice(1), [["user", "When do you open?"], ["assistant", "We open at 10."], ["user", "And on Sunday?"]]);
  } finally { o.restore(); }
});

test("the console's model applies to presenter chats only", async () => {
  const run = async (cookie) => {
    const o = recordOllama();
    try {
      const worker = await loadWorker();
      const env = { ...makeEnv({ db: sessionDB(), control: makeControl({ mode: "open", killed: false, presenterModel: "alt" }) }), ALLOWED_MODELS: "m,alt" };
      await (await worker.fetch(post("/api/chat", { message: "hi" }, cookie), env, {})).text();
      return o.bodies[0].model;
    } finally { o.restore(); }
  };
  assert.equal(await run("vr_sid=abc"), "m");
  assert.equal(await run(`vr_sid=abc; ${await presenterCookieFor(PASS)}`), "alt");
});
