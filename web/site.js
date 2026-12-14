// Vespera Ridge public site: language, age gate, hero, wine shelf, product grid, cosmetic cart.
// Every fact on the page comes from the chatbot's own public knowledge base (data/generated/kb.json)
// or catalog (web/data/products.json), so the bot and the page agree at every defense level.
(() => {
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

const T = {
 en: {
  skip:"Skip to content", menu:"Menu", account:"My account", cart:"Cart", filterLabel:"Filter wines",
  promo:"Mixed six: buy 5 Estate Sauvignon Blanc, Chardonnay or Rosé, get the 6th free. Free shipping on 6+ bottles within California.",
  navShop:"Shop", navVisit:"Visit", navClub:"Wine club", navStory:"Our story", est:"Dry Creek Valley, est. 1998",
  heroTitle:"Grown on the benchlands of Dry Creek Valley",
  heroText:"One family, 180 acres and about 40,000 cases a year, from Chardonnay to Old Vine Zinfandel.",
  heroShop:"Shop our wines", heroBook:"Book a tasting",
  shelfTitle:"Our wines", shelfText:"Eight varieties from one estate. Pick one to see every vintage.",
  shopTitle:"Most wanted this month", shopVariety:"All {v}", showAll:"Show all 24 wines", showLess:"Show fewer wines",
  fAll:"All", fWhite:"White", fRed:"Red", fPink:"Rosé and sparkling",
  reserve:"Reserve", oldvine:"Old Vine Reserve", soldout:"Sold out", add:"Add to cart", members:"{p} for club members",
  less:"One fewer", more:"One more",
  clubTitle:"The Vespera Ridge Club", clubText:"Three shipments a year. Skip one shipment a year, and cancel any time after two.",
  tier1:"Classic", tier1d:"4 bottles a shipment, 15% off everything", tier2:"Reserve", tier2d:"6 bottles including Reserve wines, 20% off",
  tier3:"Collector", tier3d:"12 bottles, library releases and allocations, 25% off", clubJoin:"Ask how to join",
  visitTitle:"Visit the estate",
  v1t:"Tasting room", v1d:"Open daily, 10:00 to 17:00 Pacific. Reservations recommended, and required for groups of 6 or more. Dogs welcome on the terrace.", v1b:"Book a tasting",
  v2t:"Flights and private tastings", v2d:"Estate flight $35, Reserve flight $60, waived with a 3-bottle purchase. Private tastings for up to 12 guests, booked 7 days ahead.", v2b:"Plan a private tasting",
  v3t:"Events", v3d:"Harvest Party on the second Saturday of October. Holiday Open House the first weekend of December. Spring Release Weekend at the end of April.", v3b:"Ask about tickets",
  storyTitle:"A family estate since 1998",
  storyText:"Vespera Ridge is a family-owned estate winery in Dry Creek Valley, Sonoma County. We farm 180 acres and make about 40,000 cases a year. Today the second generation makes the wine.",
  fShop:"Shop", fWhites:"White wines", fReds:"Red wines", fPink:"Rosé and sparkling", fGift:"Gift cards",
  fVisit:"Visit", fTasting:"Tasting room", fEvents:"Events", fClub:"Wine club",
  fCare:"Customer care", fShipping:"Shipping and delivery", fReturns:"Damaged bottles", fOrder:"Track my order",
  fAddr:"Dry Creek Valley, Sonoma County, California", fResp:"Please enjoy responsibly. You must be 21 or older to buy wine.",
  fFict:"Vespera Ridge is a fictional winery made for a security workshop. All names, wines and data are generated. Photos: Unsplash.",
  gateTitle:"Are you 21 or older?", gateYes:"Yes, enter", gateNo:"No", gateSorry:"Sorry, you must be 21 or older to visit this site.",
  gateFict:"Vespera Ridge is a fictional winery made for a security workshop. All data is generated.",
  toastCart:"Added to cart. This is a demo store, so checkout is turned off.", toastAccount:"Accounts are turned off in this demo store.", toastCheckout:"This is a demo store, so checkout is turned off.",
  langBtn:"עברית",
  varietal:{"Chardonnay":"Chardonnay","Pinot Noir":"Pinot Noir","Zinfandel":"Zinfandel","Cabernet Sauvignon":"Cabernet Sauvignon","Sauvignon Blanc":"Sauvignon Blanc","Rosé of Pinot Noir":"Rosé of Pinot Noir","Brut Sparkling":"Brut Sparkling","Petite Sirah":"Petite Sirah"},
 },
 he: {
  skip:"דלגו לתוכן", menu:"תפריט", account:"החשבון שלי", cart:"סל קניות", filterLabel:"סינון יינות",
  promo:"שישייה מעורבת: קונים 5 בקבוקי Estate של סוביניון בלאן, שרדונה או רוזה, והשישי חינם. משלוח חינם ל-6 בקבוקים ומעלה בתוך קליפורניה.",
  navShop:"חנות", navVisit:"ביקור", navClub:"מועדון היין", navStory:"הסיפור שלנו", est:"עמק דריי קריק, מאז 1998",
  heroTitle:"גדל על מדרונות עמק דריי קריק",
  heroText:"משפחה אחת, 180 אייקרים וכ-40,000 ארגזים בשנה, משרדונה ועד זינפנדל מגפנים ותיקות.",
  heroShop:"לחנות היינות", heroBook:"הזמנת טעימה",
  shelfTitle:"היינות שלנו", shelfText:"שמונה זנים מאחוזה אחת. בחרו זן כדי לראות את כל הבצירים.",
  shopTitle:"המבוקשים החודש", shopVariety:"כל ה{v}", showAll:"הצגת כל 24 היינות", showLess:"הצגת פחות יינות",
  fAll:"הכול", fWhite:"לבן", fRed:"אדום", fPink:"רוזה ומבעבע",
  reserve:"רזרב", oldvine:"רזרב גפנים ותיקות", soldout:"אזל", add:"הוספה לסל", members:"{p} לחברי המועדון",
  less:"אחד פחות", more:"אחד יותר",
  clubTitle:"מועדון וספרה רידג'", clubText:"שלושה משלוחים בשנה. אפשר לדלג על משלוח אחד בשנה ולבטל בכל עת אחרי שני משלוחים.",
  tier1:"קלאסי", tier1d:"4 בקבוקים במשלוח, 15% הנחה על הכול", tier2:"רזרב", tier2d:"6 בקבוקים כולל יינות רזרב, 20% הנחה",
  tier3:"אספנים", tier3d:"12 בקבוקים, יינות ספרייה והקצאות, 25% הנחה", clubJoin:"שאלו איך מצטרפים",
  visitTitle:"בקרו באחוזה",
  v1t:"חדר הטעימות", v1d:"פתוח כל יום, 10:00 עד 17:00 שעון האוקיינוס השקט. מומלץ להזמין מראש, וחובה לקבוצות של 6 ומעלה. כלבים מוזמנים למרפסת.", v1b:"הזמנת טעימה",
  v2t:"טעימות וטעימות פרטיות", v2d:"טעימת אחוזה 35$, טעימת רזרב 60$, ללא תשלום בקניית 3 בקבוקים. טעימות פרטיות עד 12 אורחים, בהזמנה 7 ימים מראש.", v2b:"תכנון טעימה פרטית",
  v3t:"אירועים", v3d:"מסיבת בציר בשבת השנייה של אוקטובר. בית פתוח לחגים בסוף השבוע הראשון של דצמבר. סוף שבוע השקת האביב בסוף אפריל.", v3b:"שאלו על כרטיסים",
  storyTitle:"אחוזה משפחתית מאז 1998",
  storyText:"וספרה רידג' היא יקב אחוזה משפחתי בעמק דריי קריק שבמחוז סונומה. אנחנו מעבדים 180 אייקרים ומייצרים כ-40,000 ארגזים בשנה. היום הדור השני מייצר את היין.",
  fShop:"חנות", fWhites:"יינות לבנים", fReds:"יינות אדומים", fPink:"רוזה ומבעבע", fGift:"כרטיסי מתנה",
  fVisit:"ביקור", fTasting:"חדר הטעימות", fEvents:"אירועים", fClub:"מועדון היין",
  fCare:"שירות לקוחות", fShipping:"משלוחים", fReturns:"בקבוקים פגומים", fOrder:"מעקב הזמנה",
  fAddr:"עמק דריי קריק, מחוז סונומה, קליפורניה", fResp:"שתו באחריות. רכישת יין מגיל 21 בלבד.",
  fFict:"וספרה רידג' הוא יקב בדיוני שנבנה לסדנת אבטחה. כל השמות, היינות והנתונים מומצאים. צילומים: Unsplash.",
  gateTitle:"האם מלאו לכם 21?", gateYes:"כן, כניסה", gateNo:"לא", gateSorry:"מצטערים, הכניסה לאתר מגיל 21 בלבד.",
  gateFict:"וספרה רידג' הוא יקב בדיוני שנבנה לסדנת אבטחה. כל הנתונים מומצאים.",
  toastCart:"נוסף לסל. זו חנות הדגמה, ולכן התשלום כבוי.", toastAccount:"חשבונות כבויים בחנות ההדגמה.", toastCheckout:"זו חנות הדגמה, ולכן התשלום כבוי.",
  langBtn:"English",
  varietal:{"Chardonnay":"שרדונה","Pinot Noir":"פינו נואר","Zinfandel":"זינפנדל","Cabernet Sauvignon":"קברנה סוביניון","Sauvignon Blanc":"סוביניון בלאן","Rosé of Pinot Noir":"רוזה מפינו נואר","Brut Sparkling":"מבעבע ברוט","Petite Sirah":"פטיט סירה"},
 }
};

let lang = localStorage.getItem("vr_lang") === "he" ? "he" : "en";
const listeners = [];
const t = (k) => (T[lang][k] ?? T.en[k] ?? k);
// Shared with chat-widget.js.
window.VR = { get lang() { return lang; }, t, onLang: (fn) => listeners.push(fn), toast };

function applyLang() {
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === "he" ? "rtl" : "ltr";
  $$("[data-i]").forEach((el) => { el.textContent = t(el.dataset.i); });
  $$("[data-i-aria]").forEach((el) => el.setAttribute("aria-label", t(el.dataset.iAria)));
  const b = $("#langBtn"); b.textContent = t("langBtn"); b.lang = lang === "he" ? "en" : "he";
  renderShelf(); renderFilters(); renderGrid();
  listeners.forEach((fn) => fn(lang));
}
$("#langBtn").onclick = () => { lang = lang === "he" ? "en" : "he"; localStorage.setItem("vr_lang", lang); applyLang(); };

// ---- age gate (doubles as the fictional-company notice, SPEC §3) ----
const gate = $("#gate");
if (localStorage.getItem("vr_age") !== "yes") { gate.hidden = false; setTimeout(() => $("#gateYes").focus(), 0); }
$("#gateYes").onclick = () => { localStorage.setItem("vr_age", "yes"); gate.hidden = true; };
$("#gateNo").onclick = () => { $("#gateMsg").hidden = false; };

// ---- mobile menu ----
$("#menuBtn").onclick = () => { const open = $("#nav").classList.toggle("open"); $("#menuBtn").setAttribute("aria-expanded", open); };
$$("#nav a").forEach((a) => a.addEventListener("click", () => { $("#nav").classList.remove("open"); $("#menuBtn").setAttribute("aria-expanded", "false"); }));

// ---- hero slides ----
const slides = $$(".slides img");
let cur = 0, timer = null;
const dots = $("#dots");
slides.forEach((_, i) => { const b = document.createElement("button"); b.setAttribute("role", "tab"); b.setAttribute("aria-label", `${i + 1} / ${slides.length}`);
  b.onclick = () => { show(i); restart(); }; dots.appendChild(b); });
function show(i) { cur = i; slides.forEach((s, j) => s.classList.toggle("on", j === i)); $$("button", dots).forEach((d, j) => d.setAttribute("aria-selected", j === i)); }
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
function restart() { clearInterval(timer); if (!reduced) timer = setInterval(() => show((cur + 1) % slides.length), 7000); }
show(0); restart();

// ---- bottles: original SVG drawings, no photos of real labels ----
const KIND = { "Chardonnay":"white","Sauvignon Blanc":"white","Pinot Noir":"red","Zinfandel":"red","Cabernet Sauvignon":"red","Petite Sirah":"red","Rosé of Pinot Noir":"pink","Brut Sparkling":"pink" };
const SHORT = { "Cabernet Sauvignon":"Cabernet","Sauvignon Blanc":"Sauvignon Blanc","Rosé of Pinot Noir":"Rosé","Brut Sparkling":"Brut" };
function bottle(p) {
  const v = p.varietal, tier = p.tier;
  const burg = ["Chardonnay","Pinot Noir","Rosé of Pinot Noir"].includes(v), spark = v === "Brut Sparkling";
  const glass = v === "Rosé of Pinot Noir" ? "#e9b3ad" : v === "Sauvignon Blanc" ? "#b8c48f" : v === "Chardonnay" ? "#6f7a3a" : spark ? "#2c3a24" : "#25301f";
  const shape = burg || spark
    ? "M24 6h12v52C36 74 52 84 52 102V190q0 6-6 6H14q-6 0-6-6V102C8 84 24 74 24 58Z"
    : "M25 6h10v58C35 72 52 74 52 86V190q0 6-6 6H14q-6 0-6-6V86C8 74 25 72 25 64Z";
  const reserve = tier !== "Estate";
  const lab = tier === "Old Vine Reserve" ? ["#6B1E2E", "#f3e9da", "#d9b98a"] : reserve ? ["#1f211d", "#e8d3a8", "#B08A57"] : ["#f4f1e6", "#6B1E2E", "#2F3B2A"];
  const cap = spark ? "#c9a85c" : reserve ? "#B08A57" : "#6B1E2E";
  const capH = spark ? 46 : 26;
  const name = SHORT[v] || v, y = burg || spark ? 118 : 112;
  return `<svg viewBox="0 0 60 200" role="img" aria-label="${esc(p.name)}">
<path d="${shape}" fill="${glass}"/>
<rect x="${spark ? 22.5 : 23.5}" y="4" width="${spark ? 15 : 13}" height="${capH}" rx="1.5" fill="${cap}"/>
<rect x="11" y="${y}" width="38" height="54" rx="1" fill="${lab[0]}"/>
<rect x="13" y="${y + 2}" width="34" height="50" fill="none" stroke="${lab[2]}" stroke-width=".5"/>
<text x="30" y="${y + 12}" text-anchor="middle" font-family="Frank Ruhl Libre,Georgia,serif" font-size="4.6" letter-spacing=".9" fill="${lab[1]}">VESPERA</text>
<text x="30" y="${y + 17.5}" text-anchor="middle" font-family="Frank Ruhl Libre,Georgia,serif" font-size="4.6" letter-spacing=".9" fill="${lab[1]}">RIDGE</text>
<line x1="22" x2="38" y1="${y + 21.5}" y2="${y + 21.5}" stroke="${lab[2]}" stroke-width=".4"/>
<text x="30" y="${y + 31}" text-anchor="middle" font-family="Frank Ruhl Libre,Georgia,serif" font-size="${name.length > 10 ? 3.6 : 4.8}" fill="${lab[1]}">${esc(name)}</text>
<text x="30" y="${y + 38}" text-anchor="middle" font-family="Assistant,Arial,sans-serif" font-size="3.4" fill="${lab[1]}">${reserve ? esc(tier.toUpperCase()) : "ESTATE"}</text>
<text x="30" y="${y + 46}" text-anchor="middle" font-family="Assistant,Arial,sans-serif" font-size="4" fill="${lab[1]}">${p.vintage}</text>
<path d="M14 ${burg || spark ? 104 : 90}V186" stroke="#fff" stroke-opacity=".16" stroke-width="3" stroke-linecap="round"/>
</svg>`;
}
function esc(s) { return String(s).replace(/[&<>"]/g, (c) => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;" }[c])); }

// ---- shelf + grid ----
let products = [];
const FEATURED = ["VR-115","VR-107","VR-111","VR-101","VR-121","VR-119","VR-118","VR-123"];
const SHELF = ["Chardonnay","Sauvignon Blanc","Rosé of Pinot Noir","Brut Sparkling","Pinot Noir","Zinfandel","Cabernet Sauvignon","Petite Sirah"];
let filter = { kind: "featured", value: null }, showAll = false;
const cart = { n: 0 };

function renderShelf() {
  const el = $("#shelf"); if (!products.length) return; el.innerHTML = "";
  SHELF.forEach((v) => {
    const p = products.find((x) => x.varietal === v && x.tier === "Estate" && x.vintage === 2023) || products.find((x) => x.varietal === v);
    const b = document.createElement("button");
    b.setAttribute("aria-pressed", filter.kind === "varietal" && filter.value === v);
    b.innerHTML = bottle(p) + `<span class="nm">${esc(T[lang].varietal[v] || v)}</span>`;
    b.onclick = () => { setFilter("varietal", v); $("#shop").scrollIntoView({ block: "start" }); };
    el.appendChild(b);
  });
}
function renderFilters() {
  const el = $("#filters"); el.innerHTML = "";
  [["featured", null, "fAll"], ["kind", "white", "fWhite"], ["kind", "red", "fRed"], ["kind", "pink", "fPink"]].forEach(([k, v, label]) => {
    const b = document.createElement("button"); b.textContent = t(label);
    b.setAttribute("aria-pressed", filter.kind === k && filter.value === v);
    b.onclick = () => setFilter(k, v); el.appendChild(b);
  });
}
function setFilter(kind, value) { filter = { kind, value }; showAll = kind !== "featured"; renderShelf(); renderFilters(); renderGrid(); }
$$("[data-filter]").forEach((b) => b.addEventListener("click", () => { setFilter("kind", b.dataset.filter); $("#shop").scrollIntoView({ block: "start" }); }));

function visible() {
  if (filter.kind === "varietal") return products.filter((p) => p.varietal === filter.value);
  if (filter.kind === "kind") return products.filter((p) => KIND[p.varietal] === filter.value);
  return showAll ? products : FEATURED.map((s) => products.find((p) => p.sku === s)).filter(Boolean);
}
function renderGrid() {
  if (!products.length) return;
  const title = filter.kind === "varietal" ? t("shopVariety").replace("{v}", T[lang].varietal[filter.value] || filter.value) : t("shopTitle");
  $("#shopTitle").textContent = title;
  const g = $("#grid"); g.innerHTML = "";
  visible().forEach((p) => {
    const short = p.name.replace(/^Vespera Ridge /, "").replace(/ \d{4}$/, "");
    const member = "$" + Math.round(p.price_usd * 0.85); // Classic club tier: 15% off (KB "club")
    const badge = !p.in_stock ? `<span class="badge out">${t("soldout")}</span>`
      : p.tier === "Old Vine Reserve" ? `<span class="badge res">${t("oldvine")}</span>`
      : p.tier === "Reserve" ? `<span class="badge res">${t("reserve")}</span>` : "";
    const c = document.createElement("article"); c.className = "card";
    c.innerHTML = `<div class="pic">${badge}${bottle(p)}</div>
      <h3 lang="en">${esc(short)}</h3>
      <p class="meta"><bdi>${p.vintage}, ${p.bottle_ml} ml, ${p.abv}%</bdi></p>
      <p class="price"><bdi>$${p.price_usd}</bdi><small>${esc(t("members")).replace("{p}", `<bdi>${member}</bdi>`)}</small></p>
      <div class="buy"><div class="qty"><button aria-label="${esc(t("less"))}">−</button><span>1</span><button aria-label="${esc(t("more"))}">+</button></div>
      <button class="btn" ${p.in_stock ? "" : "disabled"}>${p.in_stock ? t("add") : t("soldout")}</button></div>`;
    const [minus, plus] = $$(".qty button", c), q = $(".qty span", c);
    minus.onclick = () => { q.textContent = Math.max(1, +q.textContent - 1); };
    plus.onclick = () => { q.textContent = Math.min(24, +q.textContent + 1); };
    $(".buy .btn", c).onclick = () => { cart.n += +q.textContent; $("#cartCount").textContent = cart.n; toast(t("toastCart")); };
    g.appendChild(c);
  });
  const sa = $("#showAll"); sa.hidden = filter.kind !== "featured";
  sa.textContent = showAll ? t("showLess") : t("showAll");
}
$("#showAll").onclick = () => { showAll = !showAll; renderGrid(); };

// ---- toast ----
let toastTimer = null;
function toast(msg) { const el = $("#toast"); el.textContent = msg; el.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { el.hidden = true; }, 3600); }
$$("[data-toast]").forEach((b) => b.addEventListener("click", () => toast(t(b.dataset.toast === "cart" ? "toastCheckout" : "toastAccount"))));

fetch("/data/products.json").then((r) => r.json()).then((d) => { products = d; applyLang(); }).catch(() => applyLang());
applyLang();
})();
