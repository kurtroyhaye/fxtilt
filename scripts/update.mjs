// FX Tilt daily update. Runs on GitHub Actions once a day (and on demand).
// 1. Loads the latest state (or the seed in data/base.json).
// 2. Pulls fresh numbers from free official APIs where a key or feed is available.
// 3. Reads recent central bank and market headlines from free RSS feeds.
// 4. Asks a free AI model (Groq) to judge policy direction, risk and data surprises,
//    with safeguards: evidence must be a real headline, scores move at most 1 point a day
//    (2 on a central bank meeting day), and your overrides always win.
// 5. Scores everything and writes data/scores.json, data/state.json and data/history.json.
// Needs Node 20+. No packages to install.

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const P = f => path.join(ROOT, f);
const OFFLINE = process.argv.includes('--offline');
const NOW = new Date();
const TODAY = NOW.toISOString().slice(0, 10);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (...a) => console.log(...a);
const rj = async (f, d) => { try { return JSON.parse(await fs.readFile(P(f), 'utf8')); } catch { return d; } };
const wj = (f, v) => fs.writeFile(P(f), JSON.stringify(v, null, 1) + '\n');
const clamp = s => Math.max(-2, Math.min(2, Math.round(s)));
const r1 = x => Math.round(x * 10) / 10;
const r2 = x => Math.round(x * 100) / 100;
const sg = v => (v > 0 ? '+' : '') + v;

const F = [
  { k: 'real', n: 'Real rate', w: 1, how: 'formula', d: 'Policy rate minus the inflation measure the central bank watches' },
  { k: 'dir', n: 'Policy direction', w: 1.5, how: 'AI', d: 'Where the next rate move is likely to go, from votes, guidance and pricing' },
  { k: 'infl', n: 'Inflation pressure', w: 0.75, how: 'formula', d: 'Underlying inflation against target, which pushes the bank to act' },
  { k: 'grow', n: 'Growth', w: 1, how: 'formula', d: 'Latest PMI survey, with a cut for shrinking GDP' },
  { k: 'jobs', n: 'Jobs', w: 0.75, how: 'formula', d: 'Change in the unemployment rate' },
  { k: 'risk', n: 'Risk and geopolitics', w: 1, how: 'AI', d: 'Energy shock exposure, safe-haven pull, politics' },
  { k: 'surp', n: 'Data surprises', w: 0.75, how: 'AI', d: 'Recent releases against forecast' }
];
const IF = [
  { k: 'rates', n: 'Rate path', how: 'formula', d: 'The home central bank direction, reversed: hikes weigh on stocks' },
  { k: 'grow', n: 'Growth', how: 'formula', d: 'Home economy growth score' },
  { k: 'infl', n: 'Inflation drag', how: 'formula', d: 'Inflation pressure, reversed' },
  { k: 'earn', n: 'Earnings and investment', how: 'AI', d: 'Earnings momentum, investment spending, valuations' },
  { k: 'risk', n: 'Risk and geopolitics', how: 'AI', d: 'Energy, conflict, politics and market mood' },
  { k: 'fx', n: 'Currency effect', how: 'formula', d: 'A strong home currency hurts exporters, a weak one helps' },
  { k: 'surp', n: 'Data surprises', how: 'formula', d: 'Home economy data against forecast' }
];
const LBL = { 2: 'Strong bullish', 1: 'Bullish', 0: 'Neutral', '-1': 'Bearish', '-2': 'Strong bearish' };
const lvl = (v, hi, lo) => v >= hi ? 2 : v >= lo ? 1 : v > -lo ? 0 : v > -hi ? -1 : -2;

const KEYS = {
  USD: ['fed', 'fomc', 'warsh', 'u.s.', 'us ', 'united states', 'treasur', 'payroll', 'dollar', 'wall street', 'white house'],
  EUR: ['ecb', 'lagarde', 'euro', 'eurozone', 'german', 'france', 'french', 'italy', 'europe'],
  GBP: ['boe', 'bank of england', 'bailey', 'uk ', 'u.k.', 'britain', 'british', 'sterling', 'pound', 'gilt'],
  JPY: ['boj', 'bank of japan', 'ueda', 'japan', 'yen', 'tokyo', 'takaichi'],
  CAD: ['bank of canada', 'boc', 'macklem', 'canada', 'canadian', 'loonie'],
  AUD: ['rba', 'reserve bank of australia', 'bullock', 'australia', 'aussie', 'iron ore'],
  NZD: ['rbnz', 'reserve bank of new zealand', 'new zealand', 'kiwi', 'nz '],
  CHF: ['snb', 'swiss', 'switzerland', 'franc', 'schlegel'],
  SEK: ['riksbank', 'sweden', 'swedish', 'krona', 'thed'],
  NOK: ['norges', 'norway', 'norwegian', 'krone']
};
const IKEYS = {
  NQ: ['nasdaq', 'tech', 'nvidia', 'apple', 'microsoft', 'meta', 'alphabet', 'amazon', ' ai ', 'chip', 'semiconductor'],
  ES: ['s&p', 'stocks', 'wall street', 'earnings', 'equit'],
  RTY: ['russell', 'small cap', 'small-cap', 'regional bank', 'small business'],
  GER40: ['dax', 'german', 'stoxx', 'european stocks', 'europe stocks'],
  JP225: ['nikkei', 'topix', 'japanese stocks', 'japan stocks']
};
const GLOBAL = ['middle east', 'iran', 'oil', 'crude', 'energy', 'war', 'tariff', 'geopolit', 'risk', 'opec', 'china'];

const FEEDS = [
  ['Fed', 'https://www.federalreserve.gov/feeds/press_monetary.xml'],
  ['ECB', 'https://www.ecb.europa.eu/rss/press.html'],
  ['BoE', 'https://www.bankofengland.co.uk/rss/news'],
  ['BoC', 'https://www.bankofcanada.ca/content_type/press-releases/feed/'],
  ['RBA', 'https://www.rba.gov.au/rss/rss-cb-media-releases.xml'],
  ['BoJ', 'https://www.boj.or.jp/en/rss/whatsnew.xml'],
  ['SNB', 'https://www.snb.ch/public/en/rss/pressrel'],
  ['Riksbank', 'https://www.riksbank.se/en-gb/rss/press-releases/'],
  ['Norges Bank', 'https://www.norges-bank.no/en/rss/press-releases/'],
  ['RBNZ', 'https://www.rbnz.govt.nz/feeds/news'],
  ['FXStreet', 'https://www.fxstreet.com/rss/news'],
  ['investingLive', 'https://investinglive.com/feed/'],
  ['Action Forex', 'https://www.actionforex.com/feed/'],
  ['CNBC Economy', 'https://www.cnbc.com/id/20910258/device/rss/rss.html'],
  ['CNBC Markets', 'https://www.cnbc.com/id/15839069/device/rss/rss.html'],
  ['BBC Business', 'https://feeds.bbci.co.uk/news/business/rss.xml']
];

async function get(url, opt = {}, ms = 20000) {
  const c = new AbortController(); const t = setTimeout(() => c.abort(), ms);
  try {
    const r = await fetch(url, { ...opt, signal: c.signal, headers: { 'user-agent': 'FXTilt/1.0 (GitHub Actions; free fundamentals dashboard)', accept: '*/*', ...(opt.headers || {}) } });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r;
  } finally { clearTimeout(t); }
}
const mon = d => new Date(d + 'T12:00:00Z').toLocaleString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' });
const status = {};

// ---------- official numbers ----------
async function fred(id, n = 30) {
  const k = process.env.FRED_API_KEY; if (!k) throw new Error('no FRED_API_KEY secret');
  const r = await get(`https://api.stlouisfed.org/fred/series/observations?series_id=${id}&api_key=${k}&file_type=json&sort_order=desc&limit=${n}`);
  const j = await r.json();
  return (j.observations || []).filter(o => o.value !== '.' && o.value !== '').map(o => ({ d: o.date, v: +o.value }));
}
function yoy(obs) {
  if (!obs.length) return null;
  const last = obs[0]; const y = +last.d.slice(0, 4) - 1; const prefix = `${y}${last.d.slice(4, 7)}`;
  const prev = obs.find(o => o.d.startsWith(prefix)); if (!prev) return null;
  return { v: r1((last.v / prev.v - 1) * 100), d: last.d };
}
function setFact(st, c, key, val, period, label) {
  const f = st.currencies[c].facts; if (val == null || Number.isNaN(val)) return;
  if (key === 'unemp' && f.unemp != null && f.unempPeriod !== period) f.unempPrev = f.unemp;
  if (f[key] !== val || f[key + 'Period'] !== period) st.changes.push({ date: TODAY, asset: c, what: key, from: f[key], to: val, why: `New figure: ${period}` });
  f[key] = val; if (period) f[key + 'Period'] = period; if (label) f[key + 'Label'] = label;
}
async function officialNumbers(st) {
  // United States via FRED (free key)
  try {
    const [u, l] = await Promise.all([fred('DFEDTARU', 5), fred('DFEDTARL', 5)]);
    if (u[0] && l[0]) setFact(st, 'USD', 'rate', r2((u[0].v + l[0].v) / 2), `as of ${u[0].d}`, `${l[0].v.toFixed(2)} to ${u[0].v.toFixed(2)}%`);
    const core = yoy(await fred('CPILFESL')); if (core) setFact(st, 'USD', 'core', core.v, mon(core.d));
    const head = yoy(await fred('CPIAUCSL')); if (head) setFact(st, 'USD', 'head', head.v, mon(head.d));
    const un = await fred('UNRATE', 3); if (un[0]) { const f = st.currencies.USD.facts; const per = mon(un[0].d); if (f.unempPeriod !== per && un[1]) f.unempPrev = un[1].v; setFact(st, 'USD', 'unemp', un[0].v, per); }
    status.fred = 'ok';
  } catch (e) { status.fred = 'skipped: ' + e.message; }
  // Eurozone via the ECB Data Portal (no key)
  try {
    const csv = async key => { const t = await (await get(`https://data-api.ecb.europa.eu/service/data/${key}?lastNObservations=1&format=csvdata`)).text(); const rows = t.trim().split(/\r?\n/); const h = rows[0].split(','); const v = rows[rows.length - 1].split(','); return { d: v[h.indexOf('TIME_PERIOD')], v: +v[h.indexOf('OBS_VALUE')] }; };
    const dfr = await csv('FM/D.U2.EUR.4F.KR.DFR.LEV'); if (!Number.isNaN(dfr.v)) setFact(st, 'EUR', 'rate', dfr.v, `deposit rate, ${dfr.d}`, `${dfr.v.toFixed(2)}%`);
    const hicp = await csv('ICP/M.U2.N.000000.4.ANR'); if (!Number.isNaN(hicp.v)) setFact(st, 'EUR', 'head', hicp.v, mon(hicp.d + '-01'));
    status.ecb = 'ok';
  } catch (e) { status.ecb = 'error: ' + e.message; }
  // Canada via the Bank of Canada Valet API (no key)
  try {
    const j = await (await get('https://www.bankofcanada.ca/valet/observations/V39079/json?recent=1')).json();
    const o = j.observations?.[0]; if (o?.V39079?.v) { const v = +o.V39079.v; setFact(st, 'CAD', 'rate', v, `as of ${o.d}`, `${v.toFixed(2)}%`); }
    status.boc = 'ok';
  } catch (e) { status.boc = 'error: ' + e.message; }
}

// ---------- prices (optional) ----------
async function prices() {
  const out = { fx: null, fxDate: null, idx: {} };
  try {
    const j = await (await get('https://api.frankfurter.app/latest?from=USD&to=EUR,GBP,JPY,CAD,AUD,NZD,CHF,SEK,NOK')).json();
    out.fx = { USD: 1, ...j.rates }; out.fxDate = j.date; status.fx = 'ok';
  } catch (e) { status.fx = 'error: ' + e.message; }
  try {
    const t = await (await get('https://stooq.com/q/l/?s=%5Endx+%5Espx+%5Edax+%5Enkx+%5Erut&f=sd2c&h&e=csv')).text();
    for (const line of t.trim().split(/\r?\n/).slice(1)) { const [s, d, c] = line.split(','); if (c && !Number.isNaN(+c)) out.idx[s.toLowerCase()] = { v: +c, d }; }
    status.indexPrices = Object.keys(out.idx).length ? 'ok' : 'no data';
  } catch (e) { status.indexPrices = 'error: ' + e.message; }
  return out;
}

// ---------- headlines ----------
const clean = x => x.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&#(\d+);/g, (m, n) => String.fromCharCode(+n)).replace(/\s+/g, ' ').trim();
function parseFeed(xml, src) {
  const out = [];
  for (const b of xml.match(/<item[\s\S]*?<\/item>|<entry[\s\S]*?<\/entry>/gi) || []) {
    const tag = n => { const m = b.match(new RegExp(`<${n}[^>]*>([\\s\\S]*?)<\\/${n}>`, 'i')); return m ? clean(m[1]) : ''; };
    let link = tag('link'); if (!link) { const m = b.match(/<link[^>]*href="([^"]+)"/i); link = m ? m[1] : ''; }
    const t = tag('title'); const d = new Date(tag('pubDate') || tag('updated') || tag('published') || tag('dc:date'));
    if (t) out.push({ t: t.slice(0, 220), s: (tag('description') || tag('summary')).slice(0, 220), l: link, d: Number.isNaN(+d) ? null : d.toISOString(), src });
  }
  return out;
}
async function headlines() {
  const ok = [], failed = []; let items = [];
  await Promise.all(FEEDS.map(async ([src, url]) => {
    try { const its = parseFeed(await (await get(url)).text(), src); if (!its.length) throw new Error('empty'); items.push(...its.slice(0, 40)); ok.push(src); }
    catch (e) { failed.push(`${src} (${e.message})`); }
  }));
  const cutoff = Date.now() - 5 * 864e5;
  items = items.filter(i => !i.d || +new Date(i.d) >= cutoff).sort((a, b) => (b.d || '').localeCompare(a.d || ''));
  const seen = new Set(); items = items.filter(i => { const k = norm(i.t); if (seen.has(k)) return false; seen.add(k); return true; });
  status.feeds = { ok, failed, items: items.length };
  return items;
}
const norm = s => String(s).toLowerCase().replace(/[^a-z0-9%.\- ]+/g, ' ').replace(/\s+/g, ' ').trim();
function pick(items, words, n = 26) {
  const hit = i => { const t = ' ' + (i.t + ' ' + i.s).toLowerCase() + ' '; return words.some(w => t.includes(w)); };
  const own = items.filter(hit).slice(0, n - 6);
  const glob = items.filter(i => !own.includes(i) && GLOBAL.some(w => (' ' + i.t.toLowerCase() + ' ').includes(w))).slice(0, 6);
  return [...own, ...glob];
}

// ---------- AI ----------
const SYS = 'You are a careful, sceptical FX and equity fundamentals analyst. You only use the evidence you are given. You never invent numbers. Reply with one JSON object only.';
let aiCalls = 0, aiOk = 0;
async function ask(prompt) {
  const key = process.env.GROQ_API_KEY; if (!key || OFFLINE) return null;
  for (let a = 0; a < 3; a++) {
    try {
      aiCalls++;
      const r = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
        body: JSON.stringify({ model: process.env.GROQ_MODEL || 'llama-3.3-70b-versatile', temperature: 0.2, max_tokens: 900, response_format: { type: 'json_object' }, messages: [{ role: 'system', content: SYS }, { role: 'user', content: prompt }] })
      });
      if (r.status === 429) { const w = +(r.headers.get('retry-after') || 30); log('AI rate limit, waiting', w, 's'); await sleep(Math.min(90, w) * 1000); continue; }
      if (!r.ok) throw new Error('Groq HTTP ' + r.status + ' ' + (await r.text()).slice(0, 200));
      const j = await r.json(); const out = JSON.parse(j.choices[0].message.content); aiOk++; return out;
    } catch (e) { log('AI error:', e.message); await sleep(6000); }
  }
  return null;
}
function evidenceOk(list, items) {
  const titles = items.map(i => norm(i.t));
  return (Array.isArray(list) ? list : []).map(norm).filter(e => e.length >= 15 && titles.some(t => t === e || t.includes(e) || e.includes(t))).slice(0, 3);
}
function applyJudge(asset, k, cur, prop, items, maxStep, changes) {
  if (!prop || typeof prop.score !== 'number') return cur;
  let s = clamp(prop.score);
  const ev = evidenceOk(prop.evidence, items);
  if (s !== cur.score) {
    if (!ev.length) return cur; // no real headline behind the change: keep the old score
    s = cur.score + Math.sign(s - cur.score) * Math.min(Math.abs(s - cur.score), maxStep);
  }
  const reason = typeof prop.reason === 'string' && prop.reason.trim().length > 15 ? prop.reason.trim().replace(/\s+/g, ' ').slice(0, 240) : cur.reason;
  if (s === cur.score && !ev.length) return cur;
  if (s !== cur.score) changes.push({ date: TODAY, asset, what: k, from: cur.score, to: s, why: reason });
  const ids = items.filter(i => ev.some(e => norm(i.t).includes(e) || e.includes(norm(i.t)))).slice(0, 3).map(i => ({ t: i.t, l: i.l, src: i.src }));
  return { score: s, reason, by: 'AI', asOf: TODAY, evidence: ids };
}
function meetingToday(cal, c) {
  const lo = new Date(NOW - 2 * 864e5).toISOString().slice(0, 10);
  return cal.some(e => e[1] === c && /decision/i.test(e[2]) && e[0] >= lo && e[0] <= TODAY);
}
const FACT_KEYS = ['rate', 'core', 'head', 'unemp', 'pmi', 'gdp'];
function applyFacts(st, c, facts, items) {
  if (!Array.isArray(facts)) return;
  for (const f of facts.slice(0, 4)) {
    if (!FACT_KEYS.includes(f?.key) || typeof f.value !== 'number' || !f.headline) continue;
    const it = items.find(i => norm(i.t) === norm(f.headline) || norm(i.t).includes(norm(f.headline)));
    if (!it) continue;
    const num = String(f.value); const txt = it.t + ' ' + it.s;
    if (!txt.includes(num) && !txt.includes(num.replace(/\.0$/, ''))) continue; // the number must appear in the real headline
    const old = st.currencies[c].facts[f.key];
    if (old != null && Math.abs(f.value - old) > (f.key === 'pmi' ? 8 : 3)) continue; // ignore implausible jumps
    setFact(st, c, f.key, f.value, String(f.period || TODAY).slice(0, 30), f.key === 'rate' && c !== 'USD' ? `${f.value.toFixed(2)}%` : undefined);
    st.currencies[c].facts[f.key + 'Src'] = it.l || it.src;
  }
}
async function judgeAll(st, items, cal) {
  if (!process.env.GROQ_API_KEY || OFFLINE) { status.ai = OFFLINE ? 'skipped: offline test' : 'skipped: no GROQ_API_KEY secret'; return; }
  for (const [c, a] of Object.entries(st.currencies)) {
    const its = pick(items, KEYS[c]);
    if (!its.length) continue;
    const f = a.facts;
    const prompt = JSON.stringify({
      today: TODAY, currency: c, name: a.name, centralBank: a.cb, country: a.country,
      currentFacts: { policyRate: f.rateLabel, [f.coreLabel]: f.core, headlineCPI: f.head, [f.pmiLabel || 'PMI']: f.pmi, unemployment: f.unemp },
      previous: Object.fromEntries(['dir', 'risk', 'surp'].map(k => [k, { score: a.judge[k].score, reason: a.judge[k].reason }])),
      upcoming: cal.filter(e => e[1] === c && e[0] >= TODAY).slice(0, 3),
      headlines: its.map(i => ({ title: i.t, summary: i.s, date: i.d?.slice(0, 10), source: i.src }))
    }) + `

Score three factors for ${c} as integers from -2 to 2:
- dir: the likely next move of the ${a.cb}. 2 = hike very likely at the next meeting, 1 = leaning to hike, 0 = on hold or balanced, -1 = leaning to cut, -2 = cut very likely at the next meeting.
- risk: how geopolitics, energy prices, domestic politics and global risk mood affect ${c} right now. 2 = strong support, -2 = strong drag.
- surp: how recent ${a.country} data compares with forecasts. 2 = clearly beating, -2 = clearly missing.
Keep the previous score unless the headlines give a clear, specific reason to change it. Each reason is one plain sentence under 200 characters with a concrete fact. "evidence" lists the exact titles of headlines you relied on; leave it empty if nothing changed.
Also list new official ${a.country} figures only if a headline states the exact number: key is one of rate (the ${a.cbShort} policy rate), core (${f.coreLabel}, annual %), head (headline CPI, annual %), unemp (unemployment rate %), pmi (${f.pmiLabel || 'composite PMI'}), gdp. Copy the headline title exactly.
Reply as {"dir":{"score":0,"reason":"","evidence":[]},"risk":{"score":0,"reason":"","evidence":[]},"surp":{"score":0,"reason":"","evidence":[]},"facts":[{"key":"","value":0,"period":"","headline":""}]}`;
    const out = await ask(prompt);
    if (out) {
      const step = meetingToday(cal, c) ? 2 : 1;
      for (const k of ['dir', 'risk', 'surp']) a.judge[k] = applyJudge(c, k, a.judge[k], out[k], its, k === 'dir' ? step : 1, st.changes);
      applyFacts(st, c, out.facts, its);
    }
    await sleep(9000); // stay well inside the free tier's per-minute limits
  }
  for (const [x, ix] of Object.entries(st.indices)) {
    const its = pick(items, [...IKEYS[x], ...KEYS[ix.home].slice(0, 4)]);
    if (!its.length) continue;
    const prompt = JSON.stringify({
      today: TODAY, index: ix.name, contract: ix.contract, homeEconomy: st.currencies[ix.home].country,
      previous: { earn: { score: ix.judge.earn.score, reason: ix.judge.earn.reason }, risk: { score: ix.judge.risk.score, reason: ix.judge.risk.reason } },
      headlines: its.map(i => ({ title: i.t, summary: i.s, date: i.d?.slice(0, 10), source: i.src }))
    }) + `

Score two factors for the ${ix.name} as integers from -2 to 2:
- earn: earnings momentum, investment spending and valuation support for the companies in this index. 2 = strong tailwind, -2 = strong headwind.
- risk: how geopolitics, energy prices, politics and market mood affect this index right now. 2 = strong support, -2 = strong drag.
Keep the previous score unless the headlines give a clear, specific reason to change it. One plain sentence per reason, under 200 characters, with a concrete fact. "evidence" lists the exact headline titles you relied on.
Reply as {"earn":{"score":0,"reason":"","evidence":[]},"risk":{"score":0,"reason":"","evidence":[]}}`;
    const out = await ask(prompt);
    if (out) for (const k of ['earn', 'risk']) ix.judge[k] = applyJudge(x, k, ix.judge[k], out[k], its, 1, st.changes);
    await sleep(9000);
  }
  status.ai = `ok: ${aiOk} of ${Object.keys(st.currencies).length + Object.keys(st.indices).length} assets judged`;
}

// ---------- scoring ----------
function formula(c, a) {
  const f = a.facts, fb = a.fallback || {}, o = {};
  if (f.rate != null && f.core != null) {
    const r = r2(f.rate - f.core);
    o.real = { score: r >= 1 ? 2 : r >= 0.4 ? 1 : r > -0.4 ? 0 : r > -0.9 ? -1 : -2, reason: `Policy rate ${f.rateLabel} against ${f.coreLabel} of ${f.core}% (${f.corePeriod}): a real rate of about ${sg(r1(r))}%.` };
  } else o.real = fb.real || { score: 0, reason: 'Not enough data.' };
  if (f.core != null && f.target != null) {
    const g = r2(f.core - f.target);
    o.infl = { score: g >= 1 ? 2 : g >= 0.4 ? 1 : g > -0.4 ? 0 : g > -1 ? -1 : -2, reason: `${f.coreLabel} ${f.core}% (${f.corePeriod}) against a ${f.targetLabel} target${f.head != null && f.head !== f.core ? `; headline ${f.head}% (${f.headPeriod})` : ''}.` };
  } else o.infl = fb.infl || { score: 0, reason: 'Not enough data.' };
  if (f.pmi != null) {
    let s = f.pmi >= 55 ? 2 : f.pmi >= 52 ? 1 : f.pmi > 49 ? 0 : f.pmi > 47 ? -1 : -2;
    if (f.gdp != null && f.gdp < 0) s = Math.max(-2, s - 1);
    o.grow = { score: s, reason: `${f.pmiLabel} ${f.pmi} (${f.pmiPeriod})${f.gdp != null ? `; GDP ${f.gdpLabel} (${f.gdpPeriod})` : ''}.` };
  } else o.grow = fb.grow || { score: 0, reason: 'No growth survey loaded.' };
  if (f.unemp != null && f.unempPrev != null) {
    const d = r1(f.unemp - f.unempPrev);
    o.jobs = { score: d >= 0.2 ? -2 : d >= 0.1 ? -1 : d <= -0.2 ? 2 : d <= -0.1 ? 1 : 0, reason: `Unemployment ${f.unemp}% (${f.unempPeriod}), ${d > 0 ? 'up from' : d < 0 ? 'down from' : 'unchanged at'} ${f.unempPrev}%.` };
  } else o.jobs = fb.jobs || { score: 0, reason: f.unemp != null ? `Unemployment ${f.unemp}% (${f.unempPeriod}); no earlier figure to compare.` : 'No labour data loaded.' };
  for (const k in o) o[k].by = 'formula';
  return o;
}
function withOverride(base, ov) {
  if (ov == null) return base;
  if (typeof ov === 'number') return { ...base, score: clamp(ov), by: 'you' };
  return { ...base, score: clamp(ov.score ?? base.score), reason: ov.reason || base.reason, by: 'you' };
}
function scoreAll(st, ovr, px, cal, base) {
  const cur = {}, wt = F.reduce((s, f) => s + f.w, 0);
  for (const [c, a] of Object.entries(st.currencies)) {
    const fm = formula(c, a);
    const factors = F.map(f => ({ k: f.k, ...withOverride(fm[f.k] || a.judge[f.k], ovr.currencies?.[c]?.[f.k]) }));
    const score = Math.round(factors.reduce((s, x, i) => s + x.score * F[i].w, 0) / (2 * wt) * 100);
    const fa = a.facts;
    const key = [['Policy rate', fa.rateLabel, fa.ratePeriod], [fa.coreLabel, fa.core != null ? fa.core + '%' : null, fa.corePeriod], ['Headline CPI', fa.head != null ? fa.head + '%' : null, fa.headPeriod], [fa.pmiLabel, fa.pmi, fa.pmiPeriod], ['GDP', fa.gdpLabel, fa.gdpPeriod], ['Unemployment', fa.unemp != null ? fa.unemp + '%' : null, fa.unempPeriod]].filter(r => r[0] && r[1] != null);
    cur[c] = { name: a.name, cb: a.cb, country: a.country, next: a.next, score, bias: lvl(score, 45, 15), factors, keyData: key, price: px.fx && c !== 'USD' ? { perUSD: px.fx[c], date: px.fxDate } : null };
  }
  const order = base.pairOrder, pairs = [];
  for (let i = 0; i < order.length; i++) for (let j = i + 1; j < order.length; j++) {
    const b = order[i], q = order[j], g = cur[b].score - cur[q].score; let best = 0, bi = 0;
    F.forEach((f, x) => { const d = (cur[b].factors[x].score - cur[q].factors[x].score) * f.w; if (Math.abs(d) > Math.abs(best)) { best = d; bi = x; } });
    const p = `${b}/${q}`;
    pairs.push({ p, b, q, g, l: lvl(g, 40, 15), drv: best === 0 ? 'Evenly matched' : `${best > 0 ? b : q} ahead on ${F[bi].n.toLowerCase()}`, note: base.pairNotes[p] || '', price: px.fx ? +(px.fx[q] / px.fx[b]).toPrecision(6) : null });
  }
  const idx = {};
  for (const [x, ix] of Object.entries(st.indices)) {
    const h = cur[ix.home], hf = k => h.factors.find(f => f.k === k);
    const fxs = clamp(-h.score / 50);
    const auto = {
      rates: { score: clamp(-hf('dir').score), reason: `${st.currencies[ix.home].cbShort} direction scores ${sg(hf('dir').score)}, read the other way round for stocks. ${hf('dir').reason}`, by: 'formula' },
      grow: { score: hf('grow').score, reason: hf('grow').reason, by: 'formula' },
      infl: { score: clamp(-hf('infl').score), reason: `Inflation pressure is read the other way round for stocks. ${hf('infl').reason}`, by: 'formula' },
      fx: { score: fxs, reason: `${ix.home} scores ${sg(h.score)}. ${fxs < 0 ? 'A strong currency squeezes exporters’ overseas earnings.' : fxs > 0 ? 'A weak currency lifts exporters’ overseas earnings.' : 'No strong currency effect either way.'}`, by: 'formula' },
      surp: { score: hf('surp').score, reason: hf('surp').reason, by: 'formula' }
    };
    const factors = IF.map(f => ({ k: f.k, ...withOverride(auto[f.k] || ix.judge[f.k], ovr.indices?.[x]?.[f.k]) }));
    const w = IF.map(f => ix.w[f.k]); const tw = w.reduce((a, b) => a + b, 0);
    const score = Math.round(factors.reduce((s, f, i) => s + f.score * w[i], 0) / (2 * tw) * 100);
    const pr = px.idx[ix.stooq];
    idx[x] = { name: ix.name, contract: ix.contract, home: ix.home, score, bias: lvl(score, 45, 15), weights: ix.w, factors, price: pr ? { v: pr.v, date: pr.d } : null };
  }
  return { cur, pairs, idx };
}

// ---------- main ----------
async function main() {
  const base = await rj('data/base.json');
  let st = await rj('data/state.json', null);
  if (!st) { st = { currencies: structuredClone(base.currencies), indices: structuredClone(base.indices), started: TODAY }; log('First run: seeded state from base.json'); }
  for (const c in base.currencies) if (!st.currencies[c]) st.currencies[c] = structuredClone(base.currencies[c]);
  for (const x in base.indices) if (!st.indices[x]) st.indices[x] = structuredClone(base.indices[x]);
  for (const x in st.indices) { st.indices[x].w = base.indices[x].w; st.indices[x].stooq = base.indices[x].stooq; }
  for (const c in st.currencies) { const b = base.currencies[c]; Object.assign(st.currencies[c], { next: b.next, name: b.name, cb: b.cb, cbShort: b.cbShort, country: b.country }); st.currencies[c].fallback = { ...b.fallback, ...st.currencies[c].fallback }; }
  st.changes = [];
  const ovr = await rj('data/overrides.json', {});
  const prev = await rj('data/scores.json', null);
  const history = await rj('data/history.json', []);
  const cal = base.calendar;

  let px = { fx: null, idx: {} }, items = [];
  if (!OFFLINE) {
    await officialNumbers(st);
    [px, items] = await Promise.all([prices(), headlines()]);
    await judgeAll(st, items, cal);
  } else { status.mode = 'offline test: no network calls'; }

  const { cur, pairs, idx } = scoreAll(st, ovr, px, cal, base);

  if (prev) {
    for (const c in cur) if (prev.currencies?.[c] && prev.currencies[c].bias !== cur[c].bias) st.changes.push({ date: TODAY, asset: c, what: 'bias', from: LBL[prev.currencies[c].bias], to: LBL[cur[c].bias], why: `Score ${sg(prev.currencies[c].score)} to ${sg(cur[c].score)}` });
    const pp = Object.fromEntries((prev.pairs || []).map(p => [p.p, p]));
    for (const p of pairs) if (pp[p.p] && pp[p.p].l !== p.l) st.changes.push({ date: TODAY, asset: p.p, what: 'call', from: LBL[pp[p.p].l], to: LBL[p.l], why: `Gap ${sg(pp[p.p].g)} to ${sg(p.g)}` });
    for (const x in idx) if (prev.indices?.[x] && prev.indices[x].bias !== idx[x].bias) st.changes.push({ date: TODAY, asset: x, what: 'bias', from: LBL[prev.indices[x].bias], to: LBL[idx[x].bias], why: `Score ${sg(prev.indices[x].score)} to ${sg(idx[x].score)}` });
  }
  const hist = [...st.changes, ...history].slice(0, 400);
  const changes = st.changes; delete st.changes;

  const out = {
    updated: NOW.toISOString(), date: TODAY, status,
    factors: F, indexFactors: IF, labels: LBL,
    order: Object.keys(cur), currencies: cur, pairs, indices: idx,
    calendar: cal.filter(e => e[0] >= TODAY), sources: base.sources,
    changesToday: changes, recentChanges: hist.slice(0, 40)
  };
  await wj('data/state.json', st);
  await wj('data/history.json', hist);
  await wj('data/scores.json', out);
  log('Done.', JSON.stringify(status));
  log('Scores:', Object.entries(cur).map(([c, v]) => `${c} ${sg(v.score)}`).join(', '));
  log('Indices:', Object.entries(idx).map(([c, v]) => `${c} ${sg(v.score)}`).join(', '));
  log('Changes today:', changes.length);
}
main().catch(e => { console.error(e); process.exit(1); });
