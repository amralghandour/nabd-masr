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

// 4) الأخبار من Google News (مصر، بالعربية)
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

const news = [], seen = new Set();
for (const [cat, url] of FEEDS) {
  try {
    const xml = await get(url, "text");
    const items = xml.split("<item>").slice(1).map((x) => x.split("</item>")[0]);
    let n = 0;
    for (const it of items) {
      if (n >= (cat === "أهم الأخبار" ? 6 : 3)) break;
      let title = tag(it, "title");
      const source = tag(it, "source");
      if (source && title.endsWith(" - " + source)) title = title.slice(0, -(source.length + 3));
      const key = title.replace(/\s+/g, " ").slice(0, 60);
      // تجاهل صفحات الأقسام (مثل "كتاب الأهرام" أو "نتائج البحث"): الخبر الحقيقي عنوانه 5 كلمات فأكثر
      if (!title || title.split(/\s+/).length < 5 || seen.has(key) || !isEgypt(title, source)) continue;
      seen.add(key);
      const link = tag(it, "link");
      news.push({ cat, title, source, url: /^https:\/\//.test(link) ? link : "", t: new Date(tag(it, "pubDate") || now).toISOString() });
      n++;
    }
  } catch (e) {
    log("feed failed:", cat, e.message);
  }
}
if (news.length >= 4) {
  out.news = news.slice(0, 15);
  out.newsAt = now.toISOString();
}

out.at = now.toISOString();
await writeFile(FILE, JSON.stringify(out, null, 1) + "\n");
log("done:", out.news?.length, "news");
