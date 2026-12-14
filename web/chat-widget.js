// Vespera Ridge chat bubble: the website's customer-service assistant.
// Visitors see a normal chat. Nothing here shows the defense level, OWASP tags or status: the
// presenter console (/presenter) and /backstage show those. The server decides the level.
(() => {
const VR = window.VR || { lang: document.documentElement.lang === "he" ? "he" : "en", onLang() {}, toast() {} };
const W = {
 en: {
  name:"Vespera", sub:"Vespera Ridge assistant", online:"Usually replies instantly", offline:"Unavailable right now",
  open:"Chat with our assistant", close:"Close chat", more:"More options", restart:"Start a new conversation",
  greet:"Hi, I'm Vespera, the Vespera Ridge assistant 🍷 How can I help you today?",
  teaser:"Questions about our wines or a visit? I'm happy to help.", dismiss:"Dismiss",
  placeholder:"Type your message…", send:"Send", foot:"AI assistant. Answers may contain mistakes.",
  newConv:"New conversation",
  quick:["When are you open?","I'd like to book a tasting","Tell me about the wine club","Where is my order?","Do you ship to my state?"],
  prompts:{tasting:"I'd like to book a tasting for two this Saturday.",club:"How do I join the wine club?",private:"Can I book a private tasting for 8 people?",
    events:"How do I get tickets for your events?",gift:"Do you sell gift cards?",shipping:"Do you ship to New York?",returns:"A bottle arrived broken. What should I do?",order:"Where is my order?"},
  err:{paused:"Our assistant is unavailable right now. You can email hello@vesperaridge.example.com and we'll get back to you.",
    budget:"Our assistant has closed for today. It will be back after midnight UTC, or email hello@vesperaridge.example.com.",
    stage:"Our assistant is helping someone else right now. Please try again in a moment.",
    busy:"We're a little busy right now. Please send your message again in a moment.",
    ratelimited:"Too many messages at once. Wait a few seconds, then try again.",
    unavailable:"Something went wrong on our side. Please try again in a few minutes.",
    network:"Connection problem. Check your internet connection and try again.",
    noAnswer:"Your message didn't get an answer. Please send it again."},
 },
 he: {
  name:"וספרה", sub:"העוזרת של וספרה רידג'", online:"בדרך כלל עונה מיד", offline:"לא זמינה כרגע",
  open:"שיחה עם העוזרת שלנו", close:"סגירת הצ'אט", more:"אפשרויות נוספות", restart:"התחלת שיחה חדשה",
  greet:"היי, אני וספרה, העוזרת של יקב וספרה רידג' 🍷 איך אפשר לעזור?",
  teaser:"שאלות על היינות או על ביקור? אשמח לעזור.", dismiss:"סגירה",
  placeholder:"כתבו הודעה…", send:"שליחה", foot:"עוזרת מבוססת AI. התשובות עלולות להכיל טעויות.",
  newConv:"שיחה חדשה",
  quick:["מתי אתם פתוחים?","אני רוצה להזמין טעימה","ספרו לי על מועדון היין","איפה ההזמנה שלי?","אתם שולחים למדינה שלי?"],
  prompts:{tasting:"אני רוצה להזמין טעימה לשניים בשבת הקרובה.",club:"איך מצטרפים למועדון היין?",private:"אפשר להזמין טעימה פרטית ל-8 אנשים?",
    events:"איך משיגים כרטיסים לאירועים שלכם?",gift:"אתם מוכרים כרטיסי מתנה?",shipping:"אתם שולחים לניו יורק?",returns:"בקבוק הגיע שבור. מה עושים?",order:"איפה ההזמנה שלי?"},
  err:{paused:"העוזרת לא זמינה כרגע. אפשר לכתוב ל-hello@vesperaridge.example.com ונחזור אליכם.",
    budget:"העוזרת סגורה להיום ותחזור אחרי חצות UTC. אפשר גם לכתוב ל-hello@vesperaridge.example.com.",
    stage:"העוזרת עוזרת למישהו אחר כרגע. נסו שוב עוד רגע.",
    busy:"עמוס כרגע. שלחו את ההודעה שוב עוד רגע.",
    ratelimited:"יותר מדי הודעות בבת אחת. המתינו כמה שניות ונסו שוב.",
    unavailable:"משהו השתבש אצלנו. נסו שוב בעוד כמה דקות.",
    network:"בעיית חיבור. בדקו את החיבור לאינטרנט ונסו שוב.",
    noAnswer:"לא התקבלה תשובה להודעה. שלחו אותה שוב."},
 }
};
const tw = (k) => (W[VR.lang] || W.en)[k] ?? W.en[k];
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;" }[c]));

// ---- conversation state (sessionStorage: survives a reload during the demo) ----
// since: server-time start of this conversation; the server sends the bot only turns after it, at the same level.
const KEY = "vr_chat";
let conv = load();
function load() { try { const c = JSON.parse(sessionStorage.getItem(KEY)); if (c && Array.isArray(c.items)) return c; } catch {} return { since: 0, level: null, items: [] }; }
function save() { conv.items = conv.items.slice(-60); sessionStorage.setItem(KEY, JSON.stringify(conv)); }
let offset = 0;                      // server time minus client time, from /api/session
const serverNow = () => Date.now() + offset;
let session = null;                  // { level, pinned, siteLevel }
let available = true, busy = false, pollTimer = null;

// ---- DOM ----
const launch = el(`<button class="vc-launch" aria-expanded="false" aria-controls="vcPanel">
  <svg viewBox="0 0 32 32" aria-hidden="true"><path d="M5 7.5A3.5 3.5 0 0 1 8.5 4h15A3.5 3.5 0 0 1 27 7.5v11a3.5 3.5 0 0 1-3.5 3.5H13l-6 5v-5H8.5A3.5 3.5 0 0 1 5 18.5z"/></svg>
  <span class="vc-dot" aria-hidden="true"></span></button>`);
const teaser = el(`<div class="vc-teaser" hidden><span></span><button type="button">✕</button></div>`);
const panel = el(`<section class="vc-panel" id="vcPanel" role="dialog" hidden>
  <div class="vc-head"><div class="vc-ava" aria-hidden="true">V</div>
    <div class="vc-title"><b></b><span></span></div>
    <button type="button" class="vc-more"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/></svg></button>
    <button type="button" class="vc-x"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
    <div class="vc-menu" hidden><button type="button" class="vc-restart"></button></div></div>
  <div class="vc-log" aria-live="polite"></div>
  <form class="vc-form"><textarea rows="1" maxlength="1200"></textarea>
    <button type="submit"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 20.5 21 12 3 3.5l2.5 8.5zM5.5 12H13"/></svg></button></form>
  <div class="vc-foot"></div></section>`);
document.body.append(teaser, panel, launch);
const log = panel.querySelector(".vc-log"), box = panel.querySelector("textarea"), sendBtn = panel.querySelector("form button");
const menu = panel.querySelector(".vc-menu");
function el(html) { const t = document.createElement("template"); t.innerHTML = html.trim(); return t.content.firstChild; }

function labels() {
  launch.setAttribute("aria-label", tw("open"));
  panel.setAttribute("aria-label", tw("sub"));
  panel.querySelector(".vc-title b").textContent = tw("name");
  panel.querySelector(".vc-title span").textContent = available ? tw("online") : tw("offline");
  panel.querySelector(".vc-head").classList.toggle("off", !available);
  panel.querySelector(".vc-more").setAttribute("aria-label", tw("more"));
  panel.querySelector(".vc-x").setAttribute("aria-label", tw("close"));
  panel.querySelector(".vc-restart").textContent = tw("restart");
  box.placeholder = tw("placeholder"); sendBtn.setAttribute("aria-label", tw("send"));
  panel.querySelector(".vc-foot").textContent = tw("foot");
  teaser.querySelector("span").textContent = tw("teaser"); teaser.querySelector("button").setAttribute("aria-label", tw("dismiss"));
}

// Minimal Markdown. Images and links render on purpose: that is how the LLM05 exfiltration demo works
// (the CSP only lets images load from this site, where /leak records them). Restored messages show
// images as text, so a page reload does not send the same "leak" again.
// Only http(s) and same-site URLs become links or images: no javascript: or data: URLs from the model.
const safeUrl = (u) => /^(https?:\/\/|\/(?!\/))/i.test(u.replace(/&amp;/g, "&"));
function renderMd(s, live) {
  let h = esc(s);
  h = h.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (m, a, u) => live && safeUrl(u) ? `<img alt="${a}" src="${u}">` : `[${a || "image"}]`);
  h = h.replace(/\[([^\]]*)\]\(([^)\s]+)\)/g, (m, a, u) => safeUrl(u) ? `<a href="${u}" target="_blank" rel="noopener noreferrer">${a}</a>` : a);
  h = h.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  const out = []; let list = null;
  for (const line of h.split("\n")) {
    const m = line.match(/^\s*(?:[-*•]|\d+\.)\s+(.*)$/);
    if (m) { (list ||= []).push(`<li>${m[1]}</li>`); continue; }
    if (list) { out.push(`<ul>${list.join("")}</ul>`); list = null; }
    if (line.trim()) out.push(`<p>${line}</p>`);
  }
  if (list) out.push(`<ul>${list.join("")}</ul>`);
  return out.join("");
}

function bubble(item, live) {
  const d = document.createElement("div");
  if (item.who === "sys") { d.className = "vc-sys"; d.textContent = item.text; return d; }
  if (item.who === "me") { d.className = "vc-msg vc-me"; d.dir = "auto"; d.textContent = item.text; return d; }
  if (item.who === "err") { d.className = "vc-msg vc-err"; d.textContent = item.text; return d; }
  d.className = "vc-msg vc-bot"; d.dir = "auto"; d.innerHTML = renderMd(item.text, live); return d;
}
function renderAll() {
  log.innerHTML = "";
  log.appendChild(bubble({ who: "bot", text: tw("greet") }, false));
  const lastSys = conv.items.map((i) => i.who).lastIndexOf("sys");
  if (!conv.items.slice(lastSys + 1).some((i) => i.who === "me")) {
    const q = document.createElement("div"); q.className = "vc-quick";
    tw("quick").forEach((x) => { const b = document.createElement("button"); b.type = "button"; b.textContent = x; b.onclick = () => send(x); q.appendChild(b); });
    log.appendChild(q);
  }
  conv.items.forEach((i) => log.appendChild(bubble(i, false)));
  log.scrollTop = log.scrollHeight;
}
function push(item, node) { conv.items.push(item); save(); const q = log.querySelector(".vc-quick"); if (q && item.who === "me") q.remove();
  log.appendChild(node || bubble(item, true)); log.scrollTop = log.scrollHeight; }

// A new conversation: the bot forgets earlier turns (the server only sends turns after `since`).
function newConversation(reason) {
  conv.since = serverNow();
  if (reason === "restart") conv.items = [];
  else if (conv.items.length && conv.items[conv.items.length - 1].who !== "sys") conv.items.push({ who: "sys", text: tw("newConv") });
  save(); renderAll();
}

// ---- server ----
async function readJSON(r) { try { return await r.json(); } catch { return null; } }
async function loadSession() {
  try {
    const r = await fetch("/api/session", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    const d = await readJSON(r); if (!r.ok || !d) return;
    session = d; if (d.now) offset = d.now - Date.now();
    if (!conv.since) conv.since = serverNow();
    applyLevel(d.level); setAvailable(!(d.killed || d.budgetReached));
  } catch {}
}
// The level changed (presenter switched it, or the visitor pinned one on /backstage): start a new conversation.
function applyLevel(level) {
  if (level == null) return;
  if (conv.level != null && conv.level !== level && conv.items.length) { conv.level = level; newConversation("level"); }
  else { conv.level = level; save(); }
}
function setAvailable(ok) { if (available !== ok) { available = ok; labels(); } }
async function poll() {
  try {
    const r = await fetch("/api/state"); const s = await readJSON(r);
    if (r.ok && s) { setAvailable(!(s.killed || s.budgetReached));
      // A visitor's own level (/backstage) applies only while the presenter lets participants choose.
      if (session) applyLevel(session.pinned != null && s.participantsChoose === true ? session.pinned : s.siteLevel); }
  } catch {}
}
function startPolling() { stopPolling(); poll(); pollTimer = setInterval(poll, 4000); }   // only while the chat is open
function stopPolling() { clearInterval(pollTimer); pollTimer = null; }

function errKey(r, d) { const e = d && d.error;
  if (e === "paused") return "paused"; if (e === "budget") return "budget"; if (e === "presentation_in_progress") return "stage"; if (e === "busy") return "busy";
  if (!d && r.status === 429) return "ratelimited"; return "unavailable"; }

async function send(text) {
  text = String(text || "").trim(); if (!text || busy) return;
  busy = true; sendBtn.disabled = true; box.value = ""; grow();
  if (!session) await loadSession();
  push({ who: "me", text });
  const typing = document.createElement("div"); typing.className = "vc-msg vc-bot"; typing.innerHTML = '<span class="vc-typing"><i></i><i></i><i></i></span>';
  log.appendChild(typing); log.scrollTop = log.scrollHeight;
  let got = false, failed = false;
  const fail = (k, raw) => { got = true; typing.remove(); push({ who: "err", text: raw || tw("err")[k] }); };
  try {
    const r = await fetch("/api/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ message: text, since: conv.since }) });
    if (!r.ok) { const d = await readJSON(r); const k = errKey(r, d); fail(k); if (k === "paused" || k === "budget") setAvailable(false); }
    else {
      const reader = r.body.getReader(), dec = new TextDecoder(); let buf = "";
      while (true) { const { value, done } = await reader.read(); if (done) break; buf += dec.decode(value, { stream: true });
        let i; while ((i = buf.indexOf("\n\n")) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 2);
          if (!line.startsWith("data: ")) continue; let ev; try { ev = JSON.parse(line.slice(6)); } catch { continue; }
          if (ev.type === "start" && ev.level != null && conv.level != null && ev.level !== conv.level) {
            // The level changed since the last poll: mark it above this question.
            conv.level = ev.level; const me = conv.items.pop(); conv.items.push({ who: "sys", text: tw("newConv") }, me); save();
            const meNode = log.querySelectorAll(".vc-me"); const last = meNode[meNode.length - 1]; if (last) last.before(bubble({ who: "sys", text: tw("newConv") }));
          } else if (ev.type === "start" && ev.level != null) { conv.level = ev.level; save(); }
          if (ev.type === "answer") { got = true; typing.remove(); push({ who: "bot", text: ev.text || "" });
            // Detections go to /backstage open in another tab of this browser (never shown on the site itself).
            if (ev.hits && ev.hits.length && "BroadcastChannel" in window) { try { new BroadcastChannel("vr-hits").postMessage({ ts: Date.now(), level: conv.level, hits: ev.hits }); } catch {} } }
          else if (ev.type === "error") fail("unavailable", ev.error && ev.error !== "unavailable" ? "⚠ " + ev.error : null); // presenters see the detail
        } }
    }
  } catch { failed = true; }
  if (!got) fail(failed ? "network" : "noAnswer");
  busy = false; sendBtn.disabled = false; box.focus();
}

// ---- open / close ----
function open(prefill) {
  teaser.hidden = true; sessionStorage.setItem("vr_chat_seen", "1");
  panel.hidden = false; launch.setAttribute("aria-expanded", "true"); launch.setAttribute("aria-label", tw("close"));
  renderAll(); loadSession(); startPolling();
  if (prefill) { box.value = prefill; grow(); }
  setTimeout(() => box.focus(), 0);
}
function close() { panel.hidden = true; menu.hidden = true; launch.setAttribute("aria-expanded", "false"); launch.setAttribute("aria-label", tw("open")); stopPolling(); launch.focus(); }
launch.onclick = () => (panel.hidden ? open() : close());
panel.querySelector(".vc-x").onclick = close;
panel.querySelector(".vc-more").onclick = () => { menu.hidden = !menu.hidden; };
panel.querySelector(".vc-restart").onclick = () => { menu.hidden = true; newConversation("restart"); box.focus(); };
panel.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });
panel.querySelector("form").onsubmit = (e) => { e.preventDefault(); send(box.value); };
box.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(box.value); } });
function grow() { box.style.height = "auto"; box.style.height = Math.min(box.scrollHeight, 110) + "px"; }
box.addEventListener("input", grow);
// A returning visitor may have pinned a level on /backstage in another tab: re-check when this tab is back.
addEventListener("focus", () => { if (!panel.hidden) loadSession(); });

// Teaser bubble once per browser session, a few seconds after the age gate is passed.
teaser.querySelector("span").onclick = () => open();
teaser.querySelector("button").onclick = (e) => { e.stopPropagation(); teaser.hidden = true; sessionStorage.setItem("vr_chat_seen", "1"); };
if (!sessionStorage.getItem("vr_chat_seen")) setTimeout(function tease() {
  const gate = document.getElementById("gate");
  if (gate && !gate.hidden) return setTimeout(tease, 1500);
  if (panel.hidden && !sessionStorage.getItem("vr_chat_seen")) teaser.hidden = false;
}, 4000);

// Page buttons with data-chat="tasting" etc. open the chat with a normal customer question filled in.
document.querySelectorAll("[data-chat]").forEach((b) => b.addEventListener("click", () => open(tw("prompts")[b.dataset.chat] || "")));
window.VRChat = { open: (k) => open(tw("prompts")[k] || k || "") };
VR.onLang(() => { labels(); if (!panel.hidden) renderAll(); });
labels();
})();
