// يجلب أسعار الذهب والعملات وأخبار مصر ويكتبها في data.json
// يعمل على GitHub Actions كل 30 دقيقة. لا يحتاج أي مفاتيح.
import { readFile, writeFile } from "node:fs/promises";

const FILE = new URL("../data.json", import.meta.url);
const OZ = 31.1034768;
const UA = { "user-agent": "Mozilla/5.0 (compatible; nabd-masr/1.0)" };

const old = JSON.parse(await readFile(FILE, "utf8"));
const out = structuredClone(old);
const now = new Date();
const log = (...a) => console.log(...a);

async function get(url, type = "json") {
  const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`${url} -> ${r.status}`);
  return type === "json" ? r.json() : r.text();
}
const round = (v, d = 0) => Math.round(v * 10 ** d) / 10 ** d;

// 1) العملات مقابل الجنيه
let egp = null;
try {
  const fx = await get("https://open.er-api.com/v6/latest/USD");
  const R = fx.rates || {};
  if (!R.EGP) throw new Error("no EGP");
  egp = R.EGP;
  out.usd = { rate: round(egp, 2) };
  out.fx = [
    ["اليورو", round(egp / R.EUR, 2)],
    ["الريال السعودي", round(egp / R.SAR, 2)],
    ["الدرهم الإماراتي", round(egp / R.AED, 2)],
    ["الدينار الكويتي", round(egp / R.KWD, 2)],
    ["الدينار العراقي (لكل 1000)", round((egp / R.IQD) * 1000, 2)],
  ].filter((r) => Number.isFinite(r[1]));
  out.fxAt = now.toISOString();
  log("USD/EGP", egp);
} catch (e) {
  log("fx failed:", e.message);
  egp = old.usd?.rate ?? null;
}

// 2) الذهب: السعر العالمي محوّل للجنيه لكل عيار
try {
  const g = await get("https://api.gold-api.com/price/XAU");
  const oz = Number(g.price);
  if (!oz || !egp) throw new Error("no price");
  // فرق السوق المحلي: أسعار الصاغة في مصر أعلى من السعر العالمي المحوّل.
  // القيمة في data.json (goldPremium) ويمكن تعديلها يدوياً.
  const prem = Number(old.goldPremium) > 0.8 && Number(old.goldPremium) < 1.3 ? Number(old.goldPremium) : 1;
  const g24 = (oz / OZ) * egp * prem;
  if (old.gold?.premium !== prem) out.history = [];
  out.gold = {
    premium: prem,
    ounce_usd: round(oz, 1),
    k24: round(g24),
    k21: round(g24 * 0.875),
    k18: round(g24 * 0.75),
    k14: round(g24 * 0.585),
    pound: round(g24 * 0.875 * 8),
  };
  out.goldAt = now.toISOString();
  log("XAU", oz);
} catch (e) {
  log("gold failed:", e.message);
}

// 3) سجل 48 ساعة لحساب التغير اليومي
out.history = (out.history || old.history || []).filter((h) => now - new Date(h.t) < 48 * 3600e3);
if (out.gold?.k21 && out.usd?.rate) out.history.push({ t: now.toISOString(), k21: out.gold.k21, usd: out.usd.rate });
const dayAgo = out.history.find((h) => now - new Date(h.t) <= 24 * 3600e3 + 1800e3);
out.change = dayAgo
  ? { k21: round(out.gold.k21 - dayAgo.k21), usd: round(out.usd.rate - dayAgo.usd, 2), since: dayAgo.t }
  : null;

// الأخبار من Google News (مصر، بالعربية)
const EG_SITES = "(site:youm7.com OR site:masrawy.com OR site:ahram.org.eg OR site:elwatannews.com OR site:almasryalyoum.com OR site:shorouknews.com OR site:cairo24.com OR site:elbalad.news OR site:vetogate.com OR site:akhbarelyom.com)";
const gq = (q) => "https://news.google.com/rss/search?q=" + encodeURIComponent(q + " when:1d") + "&hl=ar&gl=EG&ceid=EG:ar";
const FEEDS = [
  ["أهم الأخبار", gq("مصر " + EG_SITES)],
  ["اقتصاد", gq("(البنك المركزي المصري OR الجنيه المصري OR الحكومة المصرية OR الاقتصاد المصري)")],
  ["أسعار", gq("أسعار الذهب الدولار مصر")],
  ["محافظات", gq("(محافظ القاهرة OR محافظ الجيزة OR محافظ الإسكندرية OR محافظة) " + EG_SITES)],
  ["رياضة", gq("(الدوري المصري OR الأهلي OR الزمالك OR منتخب مصر)")],
];
// خبر مصري: من مصدر مصري أو عنوانه عن مصر
const EG_SRC = /اليوم السابع|مصراوي|الأهرام|الوطن|المصري اليوم|الشروق|القاهرة 24|صدى البلد|فيتو|الدستور|أخبار اليوم|البوابة|الفجر|الأسبوع|مدى مصر|المال|البورصة|اليوم الجديد|الطريق|المصريون|بلدنا اليوم|الجمهورية|الأخبار/;
const EG_WORD = /مصر|المصري|المصرية|القاهرة|الجيزة|الإسكندرية|محافظ|السيسي|مدبولي|الجنيه|الأهلي|الزمالك|الصاغة|قناة السويس|البنك المركزي/;
const isEgypt = (title, source) => EG_SRC.test(source || "") || EG_WORD.test(title);
const decode = (s) =>
  s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, " ").trim();
const tag = (x, t) => decode((x.match(new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`)) || [])[1] || "");

// يقرأ مجموعة خلاصات ويرجع أخباراً بدون تكرار
const seen = new Set();
async function collect(feeds, { per = 3, filter = isEgypt, maxAgeDays = 2, must = null } = {}) {
  const list = [];
  for (const [cat, url, n0] of feeds) {
    try {
      const xml = await get(url, "text");
      const items = xml.split("<item>").slice(1).map((x) => x.split("</item>")[0]);
      let n = 0;
      for (const it of items) {
        if (n >= (n0 || per)) break;
        let title = tag(it, "title").replace(/\s+/g, " ").trim();
        const source = tag(it, "source");
        if (source && title.endsWith(" - " + source)) title = title.slice(0, -(source.length + 3));
        const key = title.replace(/\s+/g, " ").slice(0, 60);
        const t = new Date(tag(it, "pubDate") || now);
        // تجاهل صفحات الأقسام (عنوان أقل من 5 كلمات) والأخبار القديمة
        if (!title || title.split(/\s+/).length < 5 || seen.has(key) || (filter && !filter(title, source))) continue;
        if (now - t > maxAgeDays * 86400e3) continue;
        // عربي فقط، ومن غير منشورات السوشيال ميديا
        if (!/[\u0600-\u06FF]{3}/.test(title) || /facebook|youtube|tiktok|instagram|^x$/i.test(source)) continue;
        if (must && !must.test(title)) continue;
        seen.add(key);
        const link = tag(it, "link");
        list.push({ cat, title, source, url: /^https:\/\//.test(link) ? link : "", t: t.toISOString() });
        n++;
      }
    } catch (e) {
      log("feed failed:", cat, e.message);
    }
  }
  return list.sort((x, y) => new Date(y.t) - new Date(x.t));
}

// 4) الأخبار العامة
const firstCat = FEEDS[0][0];
const news = await collect(FEEDS.map(([c, u]) => [c, u, c === firstCat ? 6 : 3]), { maxAgeDays: 2 });
if (news.length >= 4) {
  out.news = news.slice(0, 15);
  out.newsAt = now.toISOString();
}

// 5) أقسام متخصصة: القوانين، الموارد البشرية، التكنولوجيا
const gw = (q, d) => "https://news.google.com/rss/search?q=" + encodeURIComponent(q + ` when:${d}d`) + "&hl=ar&gl=EG&ceid=EG:ar";
const SECTIONS = {
  law: [
    ["قانون العمل", gw('("قانون العمل" OR "وزارة العمل" OR "علاقات العمل") مصر', 7)],
    ["التأمينات", gw('("التأمينات الاجتماعية" OR "قانون التأمينات" OR "هيئة التأمين الاجتماعي" OR المعاشات) مصر', 7)],
    ["تشريعات", gw('("مجلس النواب يوافق" OR "قانون جديد" OR "اللائحة التنفيذية" OR "مشروع قانون") مصر', 7)],
  ],
  hr: [
    ["الأجور", gw("(الحد الأدنى للأجور OR العلاوة الدورية OR زيادة المرتبات OR الأجور) مصر", 7)],
    ["التوظيف", gw("(فرص عمل OR وظائف OR التوظيف OR سوق العمل) مصر", 7)],
    ["الموارد البشرية", gw('("الموارد البشرية" OR "بيئة العمل" OR "الإجازات الرسمية" OR "التدريب المهني") مصر', 7)],
  ],
  tech: [
    ["الذكاء الاصطناعي", gw("الذكاء الاصطناعي", 3), 3],
    ["مصر الرقمية", gw("(وزارة الاتصالات OR التحول الرقمي OR تكنولوجيا المعلومات OR مصر الرقمية) مصر", 7)],
    ["تقنية", gw("(OpenAI OR Google OR Microsoft OR Apple OR Nvidia OR Anthropic) تقنية", 3)],
  ],
};
const SEC_FILTER = { law: isEgypt, hr: isEgypt, tech: null };
// كلمات لازم تكون في عنوان الخبر عشان يدخل القسم
const SEC_MUST = {
  law: /قانون|تشريع|التأمين|تأمينات|معاش|النواب|لائحة|قرار وزاري|العمال|علاقات العمل/,
  hr: /أجور|الأجر|مرتب|رواتب|توظيف|وظائف|فرص عمل|العمال|العاملين|الموارد البشرية|علاوة|إجاز|تدريب|سوق العمل|التعيين|الموظفين/,
  tech: /ذكاء|اصطناعي|تقني|تكنولوجيا|رقمي|اتصالات|برمج|بيانات|سيبراني|إنترنت|OpenAI|Google|Microsoft|Apple|Nvidia|Anthropic|ChatGPT|جوجل|مايكروسوفت|آبل|إنفيديا|أوبن إيه آي/,
};
out.sections = out.sections || {};
for (const [k, feeds] of Object.entries(SECTIONS)) {
  const list = await collect(feeds, { per: 2, filter: SEC_FILTER[k], maxAgeDays: 10, must: SEC_MUST[k] });
  if (list.length >= 3) out.sections[k] = list.slice(0, 6);
  else log("section kept old:", k, list.length);
}

// 6) الطقس من Open-Meteo (مجاني بدون مفتاح)
const CITIES = [
  ["القاهرة", 30.0444, 31.2357],
  ["الإسكندرية", 31.2001, 29.9187],
  ["المنصورة", 31.0409, 31.3785],
  ["أسيوط", 27.1783, 31.1859],
  ["أسوان", 24.0889, 32.8998],
  ["الغردقة", 27.2579, 33.8116],
  ["طنطا", 30.7865, 31.0004],
  ["الزقازيق", 30.5877, 31.502],
  ["بورسعيد", 31.2653, 32.3019],
  ["السويس", 29.9668, 32.5498],
  ["المنيا", 28.0871, 30.7618],
  ["سوهاج", 26.5591, 31.6957],
  ["الأقصر", 25.6872, 32.6396],
  ["شرم الشيخ", 27.9158, 34.33],
];
try {
  const u = "https://api.open-meteo.com/v1/forecast?latitude=" + CITIES.map((c) => c[1]).join(",") +
    "&longitude=" + CITIES.map((c) => c[2]).join(",") +
    "&current=temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m,apparent_temperature" +
    "&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=Africa%2FCairo&forecast_days=7";
  let w = await get(u);
  if (!Array.isArray(w)) w = [w];
  out.weather = {
    at: now.toISOString(),
    cities: w.map((x, i) => ({
      name: CITIES[i][0],
      lat: CITIES[i][1],
      lon: CITIES[i][2],
      temp: round(x.current.temperature_2m),
      feels: round(x.current.apparent_temperature),
      hum: x.current.relative_humidity_2m,
      wind: round(x.current.wind_speed_10m),
      code: x.current.weather_code,
      max: round(x.daily.temperature_2m_max[0]),
      min: round(x.daily.temperature_2m_min[0]),
      days: x.daily.time.map((d, j) => ({ d, code: x.daily.weather_code[j], max: round(x.daily.temperature_2m_max[j]), min: round(x.daily.temperature_2m_min[j]), rain: x.daily.precipitation_probability_max[j] })),
    })),
  };
  log("weather ok", out.weather.cities.length);
} catch (e) {
  log("weather failed:", e.message);
}

// 7) ملخص سطرين لكل خبر — مجاني: من نص المقال نفسه (الوصف الرسمي + أول فقرة)، بدون أي API مدفوع
const BROWSER = { "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36", "accept-language": "ar,en;q=0.8" };
async function getText(url, opt = {}) {
  const r = await fetch(url, { headers: BROWSER, redirect: "follow", signal: AbortSignal.timeout(12000), ...opt });
  if (!r.ok) throw new Error("status " + r.status);
  return { text: await r.text(), url: r.url };
}
// فك رابط Google News للوصول لرابط الجريدة الأصلي
async function realUrl(gn) {
  const id = (gn.match(/articles\/([^?]+)/) || [])[1];
  if (!id) return gn;
  try {
    const raw = Buffer.from(id.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("latin1");
    const m = raw.match(/https?:\/\/[\x21-\x7e]+/);
    if (m && !raw.startsWith("\x08\x13\x22\x01AU_yqL")) return m[0].replace(/[\x00-\x20].*$/, "");
  } catch {}
  const page = (await getText("https://news.google.com/rss/articles/" + id)).text;
  const sg = (page.match(/data-n-a-sg="([^"]+)"/) || [])[1];
  const ts = (page.match(/data-n-a-ts="([^"]+)"/) || [])[1];
  if (!sg || !ts) throw new Error("no sig");
  const req = [[["Fbv4je", `["garturlreq",[["X","X",["X","X"],null,null,1,1,"US:en",null,1,null,null,null,null,null,0,1],"X","X",1,[1,1,1],1,1,null,0,0,null,0],"${id}",${ts},"${sg}"]`, null, "generic"]]];
  const r = await fetch("https://news.google.com/_/DotsSplashUi/data/batchexecute", {
    method: "POST",
    headers: { ...BROWSER, "content-type": "application/x-www-form-urlencoded;charset=UTF-8" },
    body: "f.req=" + encodeURIComponent(JSON.stringify(req)),
    signal: AbortSignal.timeout(12000),
  });
  if (!r.ok) throw new Error("status " + r.status);
  const txt = await r.text();
  const u = JSON.parse(JSON.parse(txt.split("\n\n")[1])[0][2])[1];
  if (!/^https?:\/\//.test(u)) throw new Error("bad decode");
  return u;
}
const clean = (s) => decode(String(s || "").replace(/<[^>]+>/g, " ")).replace(/&[a-z#0-9]+;/gi, " ").replace(/\s+/g, " ").trim();
const meta = (h, name) => clean((h.match(new RegExp(`<meta[^>]+(?:property|name)=["']${name}["'][^>]*content=["']([^"']+)`, "i")) || h.match(new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]*(?:property|name)=["']${name}["']`, "i")) || [])[1]);
// قصّ لسطرين/3 سطور (~170–260 حرف) عند نهاية جملة
function twoLines(s) {
  s = s.replace(/^(?:[^،:]{0,40}(?:-|–|:)\s*)?(?:كتب|كتبت|كتب\s*-)\s*[^:،\-–]{2,40}[:،\-–]\s*/, "").trim();
  if (s.length <= 260) return s;
  const cut = s.slice(0, 260);
  const end = Math.max(cut.lastIndexOf(". ", 259), cut.lastIndexOf("."), cut.lastIndexOf("،"));
  return (end > 150 ? cut.slice(0, end) : cut.slice(0, cut.lastIndexOf(" "))).replace(/[،,]$/, "") + (end > 150 && cut[end] === "." ? "." : "…");
}
const words = (t) => (t.match(/[\u0600-\u06FF]{4,}/g) || []).map((w) => w.replace(/^(?:وال|بال|فال|كال|لل|ال)/, ""));
const related = (txt, title) => { const tw = words(title); return tw.some((w) => w.length >= 3 && txt.includes(w)); };
const proseLike = (p) => /[،.؛]/.test(p.slice(0, -4)) && !/[{};=<>]|var |function|inherits|px/.test(p);
function summarize(html, title) {
  html = html.replace(/<(script|style|noscript|svg|nav|header|footer)[\s\S]*?<\/\1>/gi, " ");
  const desc = meta(html, "og:description") || meta(html, "description") || meta(html, "twitter:description");
  const paras = [...html.matchAll(/<p(?:\s[^>]*)?>([\s\S]*?)<\/p>/gi)].map((m) => clean(m[1]))
    .filter((p) => p.length > 60 && /[\u0600-\u06FF]{3}/.test(p) && proseLike(p) && !/حقوق|©|اشترك|تابعونا|اقرأ أيضا|للمزيد|إقرأ|اقرأ أيضًا/.test(p));
  const t0 = title.slice(0, 30);
  let s = desc && desc.length > 70 && !desc.startsWith(t0) && proseLike(desc) && related(desc, title) ? desc : "";
  for (const p of paras) {
    if (s.length >= 170) break;
    if (!s && !related(p, title)) continue;
    const N = (x) => x.replace(/[^\u0600-\u06FFa-z0-9]/gi, "");
    const np = N(p), ns = N(s);
    if (ns.includes(np.slice(0, 20)) || (ns && np.includes(ns.slice(0, 20)))) continue;
    s = (s ? s.replace(/\s*(\.\.\.|…)$/, "") + " " : "") + p;
  }
  s = s.replace(/([.،])(?=[\u0600-\u06FF])/g, "$1 ").replace(/\u200b/g, "").trim();
  if (s.length < 70 || !/[\u0600-\u06FF]{3}/.test(s)) return "";
  return twoLines(s);
}
// Claude Haiku 5.5 (اختياري، يشتغل بمفتاح ANTHROPIC_API_KEY): لو فيه ANTHROPIC_API_KEY في أسرار الريبو، يلخّص نص المقال بالذكاء الاصطناعي؛ غير كده الملخص المجاني
let ai = null;
if (process.env.ANTHROPIC_API_KEY) {
  try { const { default: Anthropic } = await import("@anthropic-ai/sdk"); ai = new Anthropic(); }
  catch (e) { log("sdk missing:", e.message); }
}
function articleText(html) {
  html = html.replace(/<(script|style|noscript|svg|nav|header|footer|aside)[\s\S]*?<\/\1>/gi, " ");
  const desc = meta(html, "og:description") || meta(html, "description");
  const paras = [...html.matchAll(/<p(?:\s[^>]*)?>([\s\S]*?)<\/p>/gi)].map((m) => clean(m[1]))
    .filter((p) => p.length > 40 && /[\u0600-\u06FF]{3}/.test(p) && proseLike(p) && !/حقوق|©|اشترك|تابعونا|اقرأ أيضا|للمزيد|إقرأ/.test(p));
  return [desc, ...paras].filter(Boolean).join("\n").slice(0, 6000);
}
const aiStat = { used: 0, fail: 0, inTok: 0, outTok: 0 };
async function aiSummary(title, text) {
  const r = await ai.messages.create({
    model: "claude-haiku-5-5",
    max_tokens: 1500,
    output_config: { effort: "low" },
    system: "أنت محرر أخبار مصري. اكتب ملخصًا للخبر في سطرين إلى ثلاثة أسطر بالضبط (بين 25 و45 كلمة)، بالعربية الفصحى البسيطة، يغطي أهم ما في الخبر: من، ماذا، متى، والأرقام المهمة. اعتمد على النص المعطى فقط ولا تضف أي معلومة من عندك. اكتب الملخص فقط بدون عنوان أو مقدمة أو تنسيق.",
    messages: [{ role: "user", content: `العنوان: ${title}\n\nنص الخبر:\n${text}` }],
  });
  aiStat.inTok += r.usage?.input_tokens || 0; aiStat.outTok += r.usage?.output_tokens || 0;
  if (r.stop_reason === "refusal") throw new Error("refusal");
  const out = r.content.filter((b) => b.type === "text").map((b) => b.text).join(" ").replace(/\s+/g, " ").trim();
  if (out.length < 40 || !/[\u0600-\u06FF]{3}/.test(out)) throw new Error("empty");
  return out;
}
const cache = old.sumsV === 2 ? old.sums || {} : {};
out.sumsV = 2;
out.sums = {};
const all = [...(out.news || []), ...Object.values(out.sections || {}).flat()];
const todo = [];
for (const n of all) {
  const k = n.title.slice(0, 60);
  if (cache[k]) { out.sums[k] = cache[k]; n.sum = cache[k].s || ""; }
  if (!cache[k] || (ai && !cache[k].ai && !cache[k].aiFail)) todo.push(n);
}
const stat = { todo: todo.length, decoded: 0, fetched: 0, ok: 0, fail: {} };
const fail = (why) => (stat.fail[why] = (stat.fail[why] || 0) + 1);
const urlCache = old.gurl || {};
out.gurl = {};
for (const n of all) { const k = n.title.slice(0, 60); if (urlCache[k]) out.gurl[k] = urlCache[k]; if (out.sums[k]?.u) out.gurl[k] = out.sums[k].u; }
const queue = todo.slice(0, ai ? 40 : 25);
let throttled = false;
await Promise.all(Array.from({ length: 3 }, async () => {
  for (let n; (n = queue.shift()); ) {
    const k = n.title.slice(0, 60);
    try {
      let u = out.gurl[k];
      if (!u) {
        if (throttled || !n.url) { fail("skipped"); continue; }
        u = await realUrl(n.url);
        await new Promise((r) => setTimeout(r, 400));
      }
      if (!u || /news\.google\.com/.test(u)) { fail("decode"); continue; }
      stat.decoded++;
      out.gurl[k] = u;
      const { text } = await getText(u);
      stat.fetched++;
      let s = "", isAi = false, aiFail = false;
      if (ai) {
        const body = articleText(text);
        if (body.length > 150) {
          try { s = await aiSummary(n.title, body); isAi = true; aiStat.used++; }
          catch (e) { aiStat.fail++; aiFail = true; log("ai failed:", e.message.slice(0, 80)); }
        } else aiFail = true;
      }
      if (!s) s = summarize(text, n.title);
      if (s) { n.sum = s; stat.ok++; out.sums[k] = { s, u, ...(isAi && { ai: 1 }), ...(aiFail && { aiFail: 1 }) }; }
      else { fail("extract"); out.sums[k] = { s: "", u }; }
    } catch (e) {
      if (/429/.test(e.message) && !out.gurl[k]) throttled = true;
      fail(e.message.slice(0, 30));
    }
  }
}));
stat.ai = ai ? aiStat : "off (no key)";
out.sumStat = stat;
log("summaries:", JSON.stringify(stat));

out.at = now.toISOString();
await writeFile(FILE, JSON.stringify(out, null, 1) + "\n");
log("done:", out.news?.length, "news");
