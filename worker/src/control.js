// Control Durable Object: single source of truth for presentation mode, the site-wide defense level,
// the 3-slot Ollama concurrency limiter + FIFO queue, and live fan-out to the presenter view.
const MAX_SLOTS = 3;                 // Ollama Cloud Pro concurrency
const PRESENTER_RESERVED = 1;        // reserved slot in "priority" mode
// A presenter console sends "ping" every 30 s; the runtime answers "pong" without waking this object.
// A console counts as online only if it pinged (or connected) within this window, so a console that
// vanished without a Close frame (lid shut, network drop) stops counting. Generous for throttled tabs.
const CONSOLE_TIMEOUT_MS = 150000;
// Model tokens used today (UTC), for the daily token budget. The Worker compares the total with
// DAILY_TOKEN_BUDGET, so changing the budget takes effect on deploy without waiting for this object.
const utcDay = (t = Date.now()) => new Date(t).toISOString().slice(0, 10);

export class Control {
  constructor(state, env) {
    this.state = state; this.env = env;
    this.mode = "open";              // stage | priority | open
    this.siteLevel = 0;              // defense level for every visitor who follows the presenter (enforced)
    this.presenterModel = "";        // model for presenter chats, chosen in the console ("" = site default)
    this.participantsChoose = false; // console toggle: true = a visitor's own level from /backstage applies
    this.killed = false;
    this.active = 0;                 // in-flight audience requests
    this.presenterActive = 0;
    this.queue = [];                 // [{resolve, isPresenter}]
    this.tokens = { day: "", used: 0 }; // model tokens counted on the UTC day `day`
    this.state.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    this.state.blockConcurrencyWhile(async () => {
      this.mode = (await state.storage.get("mode")) || "open";
      this.siteLevel = (await state.storage.get("siteLevel")) || 0;
      this.presenterModel = (await state.storage.get("presenterModel")) || "";
      this.participantsChoose = (await state.storage.get("participantsChoose")) || false;
      this.killed = (await state.storage.get("killed")) || false;
      this.tokens = (await state.storage.get("tokens")) || { day: "", used: 0 };
    });
  }

  // Checked on every read, so the count drops to 0 at 00:00 UTC even if no chat has run since.
  tokensToday() { return this.tokens.day === utcDay() ? this.tokens.used : 0; }
  async addTokens(n) {
    if (!(n > 0)) return;
    const day = utcDay();
    this.tokens = { day, used: this.tokensToday() + Math.round(n) };
    await this.state.storage.put("tokens", this.tokens);
  }

  slotsForAudience() {
    return this.mode === "priority" ? MAX_SLOTS - PRESENTER_RESERVED
         : this.mode === "stage" ? 0 : MAX_SLOTS;
  }

  async fetch(req) {
    const url = new URL(req.url);
    const p = url.pathname;

    if (p === "/ws") { // presenter dashboard live feed
      const pair = new WebSocketPair();
      this.state.acceptWebSocket(pair[1]);
      pair[1].serializeAttachment({ connectedAt: Date.now() }); // survives hibernation
      pair[1].send(JSON.stringify({ type: "state", mode: this.mode, siteLevel: this.siteLevel, participantsChoose: this.participantsChoose, presenterModel: this.presenterModel, killed: this.killed, active: this.active, queued: this.queue.length, tokensToday: this.tokensToday() }));
      return new Response(null, { status: 101, webSocket: pair[0] });
    }
    if (p === "/state") {
      return Response.json({ mode: this.mode, siteLevel: this.siteLevel, participantsChoose: this.participantsChoose, presenterModel: this.presenterModel, killed: this.killed,
        active: this.active, queued: this.queue.length, slotsForAudience: this.slotsForAudience(), tokensToday: this.tokensToday(),
        presenterOnline: this.presenterSockets().some(ws => this.isLive(ws)) });
    }
    if (p === "/mode") {
      const { mode } = await req.json(); this.mode = mode; await this.state.storage.put("mode", mode);
      this.broadcast({ type: "state", mode: this.mode, siteLevel: this.siteLevel, killed: this.killed });
      this.pump(); return Response.json({ ok: true });
    }
    if (p === "/site-level") { // the Worker validates the level before calling this
      const { level } = await req.json(); this.siteLevel = level; await this.state.storage.put("siteLevel", level);
      this.broadcast({ type: "state", siteLevel: level }); return Response.json({ ok: true });
    }
    if (p === "/participants") { // console toggle: may visitors choose their own level on /backstage?
      const { on } = await req.json(); this.participantsChoose = on === true; await this.state.storage.put("participantsChoose", this.participantsChoose);
      this.broadcast({ type: "state", participantsChoose: this.participantsChoose }); return Response.json({ ok: true });
    }
    if (p === "/model") { // the Worker checks the model against ALLOWED_MODELS before calling this
      const { model } = await req.json(); this.presenterModel = model || ""; await this.state.storage.put("presenterModel", this.presenterModel);
      this.broadcast({ type: "state", presenterModel: this.presenterModel }); return Response.json({ ok: true });
    }
    if (p === "/kill") {
      const { killed } = await req.json(); this.killed = killed; await this.state.storage.put("killed", killed);
      this.broadcast({ type: "state", killed }); this.pump(); return Response.json({ ok: true });
    }
    if (p === "/event") { // relay a scoring/chat event to presenter dashboards
      this.broadcast(await req.json()); return Response.json({ ok: true });
    }
    if (p === "/acquire") {
      const isPresenter = url.searchParams.get("presenter") === "1";
      if (this.killed && !isPresenter) return new Response("killed", { status: 503 });
      const ok = await this.acquire(isPresenter);
      return ok ? Response.json({ ok: true }) : new Response("busy", { status: 429 });
    }
    if (p === "/release") {
      const isPresenter = url.searchParams.get("presenter") === "1";
      if (isPresenter) this.presenterActive = Math.max(0, this.presenterActive - 1);
      else this.active = Math.max(0, this.active - 1);
      await this.addTokens(Number(url.searchParams.get("tokens")) || 0); // reported on release: no extra request
      this.pump(); this.broadcast({ type: "state", active: this.active, queued: this.queue.length, tokensToday: this.tokensToday() });
      return Response.json({ ok: true });
    }
    return new Response("not found", { status: 404 });
  }

  acquire(isPresenter) {
    return new Promise((resolve) => {
      if (isPresenter) {
        // presenter always gets a slot up to MAX_SLOTS
        if (this.presenterActive + this.active < 100) { this.presenterActive++; return resolve(true); }
      }
      if (this.active < this.slotsForAudience()) { this.active++; this.broadcast({ type: "state", active: this.active, queued: this.queue.length }); return resolve(true); }
      // queue with a timeout so nobody waits forever
      const entry = { resolve, isPresenter, t: Date.now() };
      this.queue.push(entry);
      this.broadcast({ type: "state", active: this.active, queued: this.queue.length });
      setTimeout(() => {
        const i = this.queue.indexOf(entry);
        if (i >= 0) { this.queue.splice(i, 1); resolve(false); }
      }, 25000);
    });
  }

  pump() {
    while (this.queue.length && this.active < this.slotsForAudience()) {
      const e = this.queue.shift(); this.active++; e.resolve(true);
    }
    this.broadcast({ type: "state", active: this.active, queued: this.queue.length });
  }

  // Presenter dashboards. Read from the runtime, not an in-memory Set: sockets accepted with
  // acceptWebSocket() survive hibernation, but in-memory state does not (the constructor re-runs).
  // Only OPEN (readyState 1) counts; a closing socket is not a connected console.
  presenterSockets() { return this.state.getWebSockets().filter(ws => ws.readyState === 1); }
  isLive(ws) {
    const pinged = this.state.getWebSocketAutoResponseTimestamp(ws); // Date, or null if never pinged
    const last = Math.max(pinged ? pinged.getTime() : 0, ws.deserializeAttachment()?.connectedAt || 0);
    return Date.now() - last < CONSOLE_TIMEOUT_MS;
  }

  broadcast(obj) {
    const s = JSON.stringify(obj);
    for (const ws of this.presenterSockets()) { try { ws.send(s); } catch {} }
  }
  // compatibility_date >= 2026-04-07: the runtime completes the close handshake itself.
  webSocketClose() {}
  webSocketError() {}
}
