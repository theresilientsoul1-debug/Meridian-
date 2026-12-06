// Meridian core: pure time logic shared by the app (browser) and the notification function (Node).
// No DOM, no clock: "now" is always passed in as { key: 'YYYY-MM-DD', min: minutes since local midnight }.

export const MIN = 1440;
export const NY = 'America/New_York';

/* ---------- dates (calendar keys, timezone-free) ---------- */
export const pad = n => String(n).padStart(2, '0');
export function keyFromParts(y, m, d) { return y + '-' + pad(m) + '-' + pad(d); }
export function addDays(key, n) {
  const [y, m, d] = key.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return keyFromParts(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}
export function weekday(key) { const [y, m, d] = key.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); }
export function mondayOf(key) { return addDays(key, -((weekday(key) + 6) % 7)); }
export function isWeekday(key) { const w = weekday(key); return w >= 1 && w <= 5; }

/* ---------- time zones ---------- */
const dtfCache = {};
function dtf(tz) {
  return dtfCache[tz] || (dtfCache[tz] = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }));
}
export function zonedNow(ms, tz) {
  const p = {}; for (const x of dtf(tz).formatToParts(new Date(ms))) p[x.type] = x.value;
  return { key: p.year + '-' + p.month + '-' + p.day, min: (Number(p.hour) % 24) * 60 + Number(p.minute) + Number(p.second) / 60 };
}
export function tzOffsetMin(ms, tz) {
  const z = zonedNow(ms, tz); const [y, m, d] = z.key.split('-').map(Number);
  return Math.round((Date.UTC(y, m - 1, d) + z.min * 60000 - ms) / 60000);
}
export function zonedToUtc(key, minutes, tz) {
  const [y, m, d] = key.split('-').map(Number);
  const guess = Date.UTC(y, m - 1, d) + minutes * 60000;
  const off = tzOffsetMin(guess, tz); let ms = guess - off * 60000;
  const off2 = tzOffsetMin(ms, tz); if (off2 !== off) ms = guess - off2 * 60000;
  return ms;
}
// minutes on local day `key` (tz) at which New York wall-clock `nyMin` on the same calendar date happens
export function nyToLocal(key, nyMin, tz) {
  return Math.round((zonedToUtc(key, nyMin, NY) - zonedToUtc(key, 0, tz)) / 60000);
}
export function localToNy(key, localMin, tz) {
  return Math.round((zonedToUtc(key, localMin, tz) - zonedToUtc(key, 0, NY)) / 60000);
}

/* ---------- NYSE calendar (source: nyse.com hours & calendars) ---------- */
const CLOSED = new Set(['2026-01-01','2026-01-19','2026-02-16','2026-04-03','2026-05-25','2026-06-19','2026-07-03','2026-09-07','2026-11-26','2026-12-25',
  '2027-01-01','2027-01-18','2027-02-15','2027-03-26','2027-05-31','2027-06-18','2027-07-05','2027-09-06','2027-11-25','2027-12-24',
  '2028-01-17','2028-02-21','2028-04-14','2028-05-29','2028-06-19','2028-07-04','2028-09-04','2028-11-23','2028-12-25']);
const HOLIDAY_NAME = { '01-01': "New Year's Day", '11-26': 'Thanksgiving', '11-25': 'Thanksgiving', '11-23': 'Thanksgiving', '12-25': 'Christmas', '12-24': 'Christmas', '07-03': 'Independence Day', '07-04': 'Independence Day', '07-05': 'Independence Day', '06-18': 'Juneteenth', '06-19': 'Juneteenth' };
const EARLY = new Set(['2026-11-27', '2026-12-24', '2027-11-26', '2028-07-03', '2028-11-24']);
export function marketDay(key) {
  const w = weekday(key);
  if (w === 0 || w === 6) return { status: 'weekend', label: 'Market closed (weekend)' };
  if (CLOSED.has(key)) return { status: 'closed', label: 'Market closed' + (HOLIDAY_NAME[key.slice(5)] ? ' · ' + HOLIDAY_NAME[key.slice(5)] : '') };
  if (EARLY.has(key)) return { status: 'early', label: 'Early close 1 pm ET', closeNy: 780 };
  return { status: 'open', label: '' };
}

/* ---------- formatting (12-hour) ---------- */
export function hm(min) { min = Math.round(min); const h = Math.floor(((min % MIN) + MIN) % MIN / 60), m = ((min % 60) + 60) % 60; return { h12: ((h + 11) % 12) + 1, m, ap: h < 12 ? 'am' : 'pm' }; }
export function fmtT(min, withAp = true) { const t = hm(min); const s = t.h12 + (t.m ? ':' + pad(t.m) : ''); return withAp ? s + ' ' + t.ap : s; }
export function fmtR(a, b) { const A = hm(a), B = hm(b); return (A.ap === B.ap && b - a < 720 ? fmtT(a, false) : fmtT(a)) + ' – ' + fmtT(b); }
export function fmtD(m) { m = Math.round(m); if (m <= 0) return '0m'; const h = Math.floor(m / 60), r = m % 60; return h ? (r ? h + 'h ' + r + 'm' : h + 'h') : r + 'm'; }

/* ---------- blocks ---------- */
// A day doc: { date, plan: [], actual: [], skip: [] }. A block: { id, s, e, c, t, ... }.
// s is minutes from the day's local midnight; e may run past 1440 (crosses midnight), up to s + 1440.
// ny:true means s/e are New York wall-clock minutes on the same calendar date; they follow US clock changes.
// actual blocks with e === null are running (a timer, or sleep in progress).
export function emptyDay(key) { return { schemaVersion: 2, date: key, plan: [], actual: [], skip: [], log: [] }; }
export function dayOf(days, key) { return days[key] || emptyDay(key); }

export function resolvePlanBlock(key, b, tz) {
  if (!b.ny) return { ...b, srcKey: key };
  const s = nyToLocal(key, b.s, tz), e = nyToLocal(key, b.e, tz);
  const mk = marketDay(key);
  return { ...b, s, e, srcKey: key, closed: mk.status === 'closed' || mk.status === 'weekend', market: mk };
}
function runningEnd(srcKey, s, now) {
  if (!now) return s + 1;
  let e;
  if (now.key === srcKey) e = now.min;
  else if (now.key === addDays(srcKey, 1)) e = MIN + now.min;
  else if (now.key > srcKey) e = 2 * MIN;
  else e = s + 1;
  return Math.max(s + 1, Math.min(e, s + MIN));
}
// Blocks visible on day `key`, in key's minutes: its own (clipped to the day) plus the part of yesterday's that spills past midnight.
export function visible(days, key, ring, tz, now) {
  const out = [];
  const add = (srcKey, shift) => {
    const d = days[srcKey]; if (!d) return;
    for (const raw of (d[ring] || [])) {
      let b = ring === 'plan' ? resolvePlanBlock(srcKey, raw, tz) : { ...raw, srcKey };
      const running = ring === 'actual' && raw.e == null;
      const e = running ? runningEnd(srcKey, b.s, now) : b.e;
      const s2 = b.s + shift, e2 = e + shift;
      if (e2 <= 0 || s2 >= MIN) continue;
      out.push({ ...b, s: Math.max(0, s2), e: Math.min(MIN, e2), fullS: b.s, fullE: e, running, spill: shift !== 0, cutEnd: e2 > MIN, skipped: (d.skip || []).includes(raw.id) });
    }
  };
  add(addDays(key, -1), -MIN);
  add(key, 0);
  return out.sort((a, b) => a.s - b.s);
}
export function subtract(segs, cuts) {
  let out = segs.slice();
  for (const c of cuts) {
    const next = [];
    for (const s of out) {
      if (c.e <= s.s || c.s >= s.e) { next.push(s); continue; }
      if (c.s > s.s) next.push({ ...s, e: c.s });
      if (c.e < s.e) next.push({ ...s, s: c.e });
    }
    out = next;
  }
  return out;
}
// What happened on day `key`: logged blocks, plus the plan carried forward for elapsed time you didn't log or skip.
export function effActual(days, key, tz, now) {
  const limit = !now ? 0 : key < now.key ? MIN : key === now.key ? now.min : 0;
  const explicit = visible(days, key, 'actual', tz, now).map(b => ({ ...b, carried: false }));
  const carry = visible(days, key, 'plan', tz, now)
    .filter(p => !p.skipped && !p.closed && p.s < limit && !explicit.some(a => a.from === p.id))
    .map(p => ({ ...p, e: Math.min(p.e, limit), carried: true, from: p.id }));
  return explicit.concat(subtract(carry, explicit)).filter(b => b.e - b.s > 0.5).sort((a, b) => a.s - b.s);
}
// Busy intervals around day `key` in key's minutes (yesterday shifted −1440, tomorrow +1440), for overlap checks.
export function occupied(days, key, ring, tz, now, excludeId) {
  const out = [];
  for (const [k, shift] of [[addDays(key, -1), -MIN], [key, 0], [addDays(key, 1), MIN]]) {
    const d = days[k]; if (!d) continue;
    for (const raw of (d[ring] || [])) {
      if (raw.id === excludeId) continue;
      const b = ring === 'plan' ? resolvePlanBlock(k, raw, tz) : raw;
      const e = ring === 'actual' && raw.e == null ? runningEnd(k, b.s, now) : b.e;
      out.push({ s: b.s + shift, e: e + shift, id: raw.id, t: raw.t, c: raw.c, srcKey: k });
    }
  }
  return out.sort((a, b) => a.s - b.s);
}
export function clash(list, s, e) { return list.find(b => s < b.e && e > b.s) || null; }
export function freeGap(list, m) {
  let lo = -MIN, hi = 2 * MIN;
  for (const b of list) { if (b.s <= m && m < b.e) return null; if (b.e <= m) lo = Math.max(lo, b.e); if (b.s > m) hi = Math.min(hi, b.s); }
  return [lo, hi];
}

/* ---------- check-ins ---------- */
// Planned blocks that have ended and have no answer yet (yesterday and today).
export function pendingCheckins(days, tz, now) {
  const out = [];
  for (const k of [addDays(now.key, -1), now.key]) {
    const d = days[k]; if (!d) continue;
    for (const raw of d.plan || []) {
      if ((d.skip || []).includes(raw.id) || raw.c === 'sleep') continue;
      const b = resolvePlanBlock(k, raw, tz); if (b.closed) continue;
      const endAbs = (k === now.key ? 0 : -MIN) + b.e;
      if (endAbs > now.min || now.min - endAbs > 30 * 60) continue;
      if ((d.actual || []).some(a => a.from === raw.id)) continue;
      out.push({ ...b, srcKey: k });
    }
  }
  return out.sort((a, b) => (a.srcKey + pad(a.e)).localeCompare(b.srcKey + pad(b.e)));
}

/* ---------- notification events ---------- */
// Events on day `key`, in key's minutes: block starts, block ends (check-ins) and the evening shutdown.
// Calm by design: when one block ends and the next starts within 15 minutes, you get one notification for both
// ("Did X happen? Next: Y at 3 pm"), not two. Events you told the planner about (dentist, travel) get a heads-up 15 minutes early.
export function dayEvents(days, key, settings, tz) {
  const out = []; const d = days[key];
  const n = settings && settings.notify || {};
  if (d) {
    const list = (d.plan || []).filter(r => r.c !== 'sleep').map(raw => ({ raw, b: resolvePlanBlock(key, raw, tz) })).filter(x => !x.b.closed);
    const checks = x => n.checkin !== false && !(d.skip || []).includes(x.raw.id);
    const ends = new Map();
    if (n.checkin !== false) for (const x of list) if (checks(x)) { const ev = { at: x.b.e, kind: 'end', key: key + ':' + x.raw.id + ':end', b: x.b }; ends.set(x, ev); out.push(ev); }
    if (n.start !== false) for (const x of list) {
      if (x.raw.event) { out.push({ at: x.b.s - 15, kind: 'start', lead: 15, key: key + ':' + x.raw.id + ':start', b: x.b }); continue; }
      const prev = list.filter(y => y !== x && ends.has(y) && y.b.e <= x.b.s && x.b.s - y.b.e <= 15).sort((p, q) => q.b.e - p.b.e)[0];
      if (prev && !ends.get(prev).next) { ends.get(prev).next = x.b; continue; }
      out.push({ at: x.b.s, kind: 'start', key: key + ':' + x.raw.id + ':start', b: x.b });
    }
  }
  if (n.shutdown !== false && settings && settings.shutdownAt != null) out.push({ at: settings.shutdownAt, kind: 'shutdown', key: key + ':shutdown' });
  return out;
}
export function dueEvents(days, settings, tz, now, windowMin = 3) {
  const out = [];
  for (const [k, shift] of [[addDays(now.key, -1), -MIN], [now.key, 0]]) {
    for (const ev of dayEvents(days, k, settings, tz)) {
      const at = ev.at + shift;
      if (at <= now.min && now.min - at < windowMin) out.push(ev);
    }
  }
  return out;
}
// checkedIn: the ended block was already confirmed in the app, so only the "next" part is still worth sending.
export function eventMessage(ev, days, catName, checkedIn = false) {
  if (ev.kind === 'shutdown') return { title: 'Close the day', body: 'Two minutes: confirm today and plan tomorrow.', tag: 'shutdown' };
  const b = ev.b, name = b.t || catName(b.c), nx = ev.next, nxName = nx && (nx.t || catName(nx.c));
  if (ev.kind === 'start') {
    if (ev.lead) return { title: name + ' at ' + fmtT(b.s), body: 'In ' + ev.lead + ' minutes · until ' + fmtT(b.e) + '.', tag: 'start-' + b.id };
    return { title: name + ' · ' + fmtR(b.s, b.e), body: b.f ? 'First step: ' + b.f : 'Starting now.', tag: 'start-' + b.id };
  }
  if (checkedIn) return nx ? { title: nxName + ' · ' + fmtR(nx.s, nx.e), body: nx.f ? 'First step: ' + nx.f : 'Up next.', tag: 'start-' + nx.id } : null;
  return { title: 'Did ' + name + ' happen?', body: 'Tap to check in: yes, partly or no.' + (nx ? ' Next: ' + nxName + ' at ' + fmtT(nx.s) + '.' : ''), tag: 'end-' + b.id };
}

/* ---------- totals ---------- */
// Per category on day `key`: planned, confirmed (logged) and assumed (carried) minutes.
export function dayTotals(days, key, tz, now) {
  const out = {};
  const get = c => out[c] || (out[c] = { plan: 0, done: 0, assumed: 0 });
  for (const b of visible(days, key, 'plan', tz, now)) if (!b.closed) get(b.c).plan += b.e - b.s;
  for (const b of effActual(days, key, tz, now)) { if (b.carried) get(b.c).assumed += b.e - b.s; else get(b.c).done += b.e - b.s; }
  return out;
}

/* ---------- quick add ---------- */
const KEYWORDS = { gym: 'gym', workout: 'gym', run: 'gym', train: 'gym', trade: 'trading', trading: 'trading', chart: 'trading', charts: 'trading', backtest: 'trading', study: 'study', read: 'study', learn: 'study', course: 'study', work: 'work', job: 'work', home: 'home', routine: 'home', cook: 'home', clean: 'home', family: 'home', business: 'business', launch: 'business', sleep: 'sleep', nap: 'sleep', bed: 'sleep' };
export function guessCat(text, cats) {
  const words = String(text).toLowerCase().split(/[^a-z]+/).filter(Boolean);
  for (const w of words) { const c = cats.find(c => c.name.toLowerCase() === w || (w.length >= 3 && c.name.toLowerCase().startsWith(w))); if (c) return c.id; }
  for (const w of words) if (KEYWORDS[w] && cats.find(c => c.id === KEYWORDS[w])) return KEYWORDS[w];
  return null;
}
function toMin(h, m, ap) { h = +h; m = +(m || 0); if (ap) { ap = ap[0]; if (ap === 'p' && h < 12) h += 12; if (ap === 'a' && h === 12) h = 0; } return h * 60 + m; }
export const snap = m => Math.round(m / 15) * 15;
// "gym 6-7:30pm", "study 2h at 4pm", "sleep 11:30pm-7am" → { s, e, c, t } (e may pass midnight)
export function parseQuick(str, cats, fallbackStart, lastCat) {
  let s = ' ' + str.toLowerCase().replace(/–|—/g, '-') + ' ', a = null, b = null;
  const R = /\s(\d{1,2})(?::(\d{2}))?\s*(am|pm|a|p)?\s*(?:-|to|until)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm|a|p)?\b/;
  const mt = s.match(R);
  if (mt) {
    let ap1 = mt[3], ap2 = mt[6]; const h1 = +mt[1], h2 = +mt[4];
    if (!ap1 && ap2) { ap1 = (h1 % 12) <= (h2 % 12) ? ap2 : (ap2[0] === 'p' ? 'am' : 'pm'); }
    if (!ap1 && !ap2) ap1 = h1 >= 7 && h1 <= 11 ? 'am' : 'pm';
    if (ap1 && !ap2) ap2 = (h2 % 12) > (h1 % 12) ? ap1 : (ap1[0] === 'a' ? 'pm' : 'am');
    a = toMin(mt[1], mt[2], ap1); b = toMin(mt[4], mt[5], ap2);
    if (b <= a) b += MIN;
    s = s.replace(mt[0], ' ');
  } else {
    const at = s.match(/\s(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm|a|p)\b/) || s.match(/\sat\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm|a|p)?\b/);
    const du = s.match(/\s(?:for\s+)?(\d+(?:\.\d+)?)\s*(h|hr|hrs|hour|hours|m|min|mins|minutes)\b/);
    if (at) { const h1 = +at[1]; a = toMin(at[1], at[2], at[3] || (h1 >= 7 && h1 <= 11 ? 'am' : 'pm')); s = s.replace(at[0], ' '); }
    if (du) { const n = parseFloat(du[1]); const mins = du[2][0] === 'h' ? n * 60 : n; s = s.replace(du[0], ' '); if (a == null) a = Math.ceil(fallbackStart / 15) * 15; b = a + mins; }
    else if (a != null) b = a + 60;
  }
  if (a == null || b == null) return { error: 'Add a time, like "gym 6–7:30pm" or "study 2h at 4pm".' };
  a = snap(a); b = snap(b);
  if (b <= a) return { error: 'The end has to be after the start.' };
  if (b - a > MIN) return { error: 'A block can be at most 24 hours.' };
  const title = s.replace(/\b(at|for|from)\b/g, ' ').replace(/\s+/g, ' ').trim();
  const c = guessCat(title, cats) || lastCat || (cats[0] && cats[0].id);
  const cat = cats.find(x => x.id === c);
  return { s: a, e: b, c, t: title ? title[0].toUpperCase() + title.slice(1) : (cat ? cat.name : 'Block') };
}

/* ---------- defaults ---------- */
export const DEFAULT_CATS = [
  { id: 'trading', name: 'Trading', color: '#c9a66b' },
  { id: 'home', name: 'Home', color: '#a7a57c' },
  { id: 'work', name: 'Work', color: '#8299b8' },
  { id: 'business', name: 'Business', color: '#b98d85' },
  { id: 'gym', name: 'Gym', color: '#6fa8a6' },
  { id: 'study', name: 'Study', color: '#8fb093' },
  { id: 'sleep', name: 'Sleep', color: '#55524d' }
];
// Trading follows the New York open: 9:30 am – 12:30 pm ET (5:30–8:30 pm Tbilisi in US summer time, 6:30–9:30 pm in winter).
export const ROUTINE = [
  { s: 600, e: 690, c: 'home', t: 'Morning routine' },
  { s: 720, e: 900, c: 'study', t: 'Study' },
  { s: 570, e: 750, c: 'trading', t: 'Trading session', ny: true }
];
export function defaultSettings(tz) {
  return {
    schemaVersion: SCHEMA.settings, tz, cats: DEFAULT_CATS.map(c => ({ ...c })),
    templates: [{ id: 'tpl-trading', name: 'Trading day', blocks: ROUTINE.map(b => ({ ...b })) }],
    shutdownAt: 1305, notify: { start: true, checkin: true, shutdown: true },
    trader: { ...DEFAULT_TRADER }, ai: { monthlyTokens: 500000 }
  };
}

/* ---------- schema versions and upgrades ---------- */
// Every doc carries schemaVersion. Old docs are upgraded in memory when they load; the new shape is saved
// the next time the doc changes. Unknown fields are always kept, so an older app never loses newer data.
export const SCHEMA = { settings: 3, day: 2, inbox: 2, profile: 1, projects: 2 };
export function docKind(id) {
  if (id === 'settings' || id === 'inbox' || id === 'profile' || id === 'projects') return id;
  if (/^d-\d{4}-\d{2}-\d{2}$/.test(id)) return 'day';
  return null;
}
export const DEFAULT_TRADER = { on: true, openNy: 570, endNy: 750, prepMin: 30, reviewMin: 15 };
export function migrateDoc(id, body) {
  const kind = docKind(id);
  if (!body || typeof body !== 'object' || !kind) return body;
  const b = { ...body };
  const v = b.schemaVersion || (kind === 'settings' ? (b.v || 1) : 1);
  if (kind === 'settings') {
    b.cats ||= DEFAULT_CATS.map(c => ({ ...c }));
    b.templates ||= [];
    b.notify = { start: true, checkin: true, shutdown: true, ...(b.notify || {}) };
    if (b.shutdownAt == null) b.shutdownAt = 1305;
    b.trader = { ...DEFAULT_TRADER, ...(b.trader || {}) };
    b.ai = { monthlyTokens: 500000, ...(b.ai || {}) };
    delete b.v;
  } else if (kind === 'day') {
    b.plan ||= []; b.actual ||= []; b.skip ||= []; b.log ||= [];
    if (!b.date) b.date = id.slice(2);
  } else if (kind === 'inbox') {
    b.items ||= [];
  } else if (kind === 'profile') {
    b.about ||= ''; b.roles ||= []; b.values ||= [];
  } else if (kind === 'projects') {
    // v2: goals → projects → tasks (the map). Tasks are unscheduled until you plan them.
    b.items = (b.items || []).map(p => ({ ...p, tasks: p.tasks || [] }));
    b.goals ||= [];
  }
  if (v < SCHEMA[kind] || !b.schemaVersion) b.schemaVersion = SCHEMA[kind];
  return b;
}
export function emptyDoc(id) { return migrateDoc(id, docKind(id) === 'day' ? emptyDay(id.slice(2)) : {}); }

/* ---------- events log ---------- */
// One short line per thing you did: created, moved, rescheduled, skipped, confirmed, partly, rated, deleted.
// A record for reviews and the coach. Never shown as a score.
export const LOG_KINDS = ['created', 'moved', 'rescheduled', 'skipped', 'confirmed', 'partly', 'rated', 'deleted', 'reviewed'];
export const LOG_CAP = 300;
export function logEntry(kind, atMs, fields = {}) {
  if (!LOG_KINDS.includes(kind)) throw new Error('unknown log kind ' + kind);
  const e = { k: kind, at: new Date(atMs).toISOString() };
  for (const f of ['id', 'c', 't', 's', 'e', 'from', 'to', 'feel']) if (fields[f] !== undefined && fields[f] !== null) e[f] = fields[f];
  return e;
}
export function appendLog(day, entry) {
  day.log ||= [];
  day.log.push(entry);
  if (day.log.length > LOG_CAP) day.log.splice(0, day.log.length - LOG_CAP);
  return day;
}
// Counts per kind over a set of days (for reviews and measuring usage).
export function logCounts(days, keys) {
  const out = {};
  for (const k of keys) for (const e of ((days[k] && days[k].log) || [])) out[e.k] = (out[e.k] || 0) + 1;
  return out;
}

/* ---------- trading session ---------- */
// Local (Tbilisi) minutes for the NY open and session end on day `key`, or null when the market is shut.
export function sessionLocal(key, trader, tz) {
  const t = { ...DEFAULT_TRADER, ...(trader || {}) };
  const mk = marketDay(key);
  if (mk.status === 'closed' || mk.status === 'weekend') return { closed: true, market: mk };
  const endNy = mk.closeNy ? Math.min(t.endNy, mk.closeNy) : t.endNy;
  return { closed: false, market: mk, open: nyToLocal(key, t.openNy, tz), end: nyToLocal(key, endNy, tz), prep: nyToLocal(key, t.openNy - t.prepMin, tz) };
}

/* ---------- AI budget ---------- */
export const monthKey = ms => new Date(ms).toISOString().slice(0, 7);
export function budgetLeft(used, limit) { return Math.max(0, (limit || 0) - (used || 0)); }

/* ---------- onboarding proposal ---------- */
// "09:30" → 570. Returns null for anything that isn't a 24-hour time.
export function parseHM(str) {
  const m = /^\s*(\d{1,2}):(\d{2})\s*$/.exec(String(str || '')); if (!m) return null;
  const h = +m[1], mi = +m[2]; if (h > 24 || mi > 59 || (h === 24 && mi)) return null;
  return h * 60 + mi;
}
// Turns the AI's suggested day into template blocks: snapped to 15 minutes, crossing midnight where the end is earlier,
// overlapping blocks dropped (the first one wins). NY blocks are compared on a reference weekday.
export function templateFromProposal(list, catId, refKey, tz) {
  const out = [], kept = [];
  for (const x of (Array.isArray(list) ? list : [])) {
    let s = parseHM(x.start), e = parseHM(x.end); if (s == null || e == null) continue;
    s = snap(s); e = snap(e); if (e <= s) e += MIN; if (e - s < 15 || e - s > MIN) continue;
    const b = { s, e, c: catId(x.category), t: String(x.name || '').slice(0, 60) || 'Block' };
    if (x.nyTime) b.ny = true;
    const r = resolvePlanBlock(refKey, b, tz);
    if (kept.some(k => r.s < k.e && r.e > k.s)) continue;
    kept.push({ s: r.s, e: r.e }); out.push(b);
  }
  return out;
}

/* ---------- progress (only grows) ---------- */
// Confirmed minutes on day `key` in the given categories. Assumed (carried) time never counts.
export function confirmedMinutes(days, key, catIds, tz, now) {
  const set = new Set(catIds || []); let m = 0;
  for (const b of effActual(days, key, tz, now)) if (!b.carried && set.has(b.c)) m += b.e - b.s;
  return Math.round(m);
}
// Total confirmed minutes for a project from `fromKey` through `toKey` (inclusive). A missed day adds nothing.
export function projectMinutes(days, project, fromKey, toKey, tz, now) {
  let m = 0;
  for (let k = fromKey; k <= toKey; k = addDays(k, 1)) if (days[k] || days[addDays(k, -1)]) m += confirmedMinutes(days, k, project.cats, tz, now);
  return m;
}
// Free gaps (at least `min` minutes) on day `key` between `from` and `to`, for suggestions.
export function freeGaps(days, key, tz, now, from = 480, to = 1380, min = 30) {
  const busy = occupied(days, key, 'plan', tz, now).filter(b => b.e > from && b.s < to);
  const out = []; let t = from;
  for (const b of busy) { if (b.s - t >= min) out.push({ s: t, e: Math.min(b.s, to) }); t = Math.max(t, b.e); }
  if (to - t >= min) out.push({ s: t, e: to });
  return out;
}

/* ---------- the map: goals → projects → tasks ---------- */
// Open tasks, focus projects first, in the order they were written (the map's order is the plan's order).
export function openTasks(projects) {
  const items = (projects && projects.items) || [], out = [];
  const ordered = items.filter(p => p.status !== 'paused').sort((a, b) => (b.focus ? 1 : 0) - (a.focus ? 1 : 0));
  for (const p of ordered) for (const t of (p.tasks || [])) if (!t.done) out.push({ ...t, projectId: p.id, project: p.name, goalId: p.goalId || null, cats: p.cats || [], focus: !!p.focus });
  return out;
}
export function tasksDone(project) { return (project.tasks || []).filter(t => t.done).length; }
// Places tasks, in the order given, into free gaps (first fit). Lengths snap to 15 minutes, 15 min to 4 h.
// A short breather is left between back-to-back tasks. Returns { placed: [{ id, s, e }], unplaced: [id] }.
export function placeTasks(gaps, tasks, breather = 0) {
  const free = (gaps || []).map(g => ({ s: g.s, e: g.e })), placed = [], unplaced = [];
  for (const t of tasks) {
    const dur = Math.max(15, Math.min(240, snap(t.dur || 60)));
    const g = free.find(x => x.e - x.s >= dur);
    if (!g) { unplaced.push(t.id); continue; }
    const s = Math.ceil(g.s / 15) * 15; if (g.e - s < dur) { unplaced.push(t.id); continue; }
    placed.push({ id: t.id, s, e: s + dur });
    g.s = s + dur + breather;
  }
  return { placed, unplaced };
}

/* ---------- sub-projects ---------- */
// One level deep: a sub-project has parentId pointing to a top-level project and serves that project's goal.
export function parentOf(p, items) {
  if (!p || !p.parentId || p.parentId === p.id) return null;
  const par = (items || []).find(x => x.id === p.parentId);
  return par && !par.parentId ? par : null;
}
export function goalIdOf(p, items) { const par = parentOf(p, items); return par ? par.goalId : p.goalId; }
export function childrenOf(id, items) { return (items || []).filter(x => x.parentId === id && x.id !== id); }
// Keeps the tree tidy after any edit: no cycles, no grandchildren, children follow their parent's goal.
export function normalizeTree(projects) {
  const items = (projects && projects.items) || [];
  for (const p of items) {
    if (!p.parentId) continue;
    const par = parentOf(p, items);
    if (!par) { delete p.parentId; continue; }
    if (par.goalId) p.goalId = par.goalId; else delete p.goalId;
  }
  return projects;
}

/* ---------- restructure the whole map with AI ---------- */
// Claude's answer → separate changes you accept one by one. Nothing here ever deletes anything.
// map: { goals:[{id,name,why}], items:[...] }, refs: { g1: goalId, p1: projectId }, d: the AI answer.
export function restructureChanges(map, refs, d) {
  const goals = map.goals || [], items = map.items || [], out = [];
  const low = s => String(s || '').trim().toLowerCase(), cut = (s, n) => String(s || '').trim().slice(0, n);
  const byRefG = r => goals.find(g => g.id === refs[r]), byRefP = r => items.find(p => p.id === refs[r]);
  const seenG = new Set();
  for (const g of (d.goals || []).slice(0, 4)) {
    const name = cut(g.name, 100), why = cut(g.why, 200); if (!name) continue;
    const old = byRefG(g.ref) || goals.find(x => low(x.name) === low(name));
    if (old) { if (seenG.has(old.id)) continue; seenG.add(old.id); if (old.name !== name || (why && why !== (old.why || ''))) out.push({ kind: 'goal-edit', id: old.id, name, why: why || old.why || '', was: old.name }); }
    else out.push({ kind: 'goal-add', name, why });
  }
  const seenP = new Set(), gid = n => { const e = out.find(c => c.kind === 'goal-edit' && low(c.name) === low(n)); return e ? e.id : (goals.find(g => low(g.name) === low(n)) || {}).id; };
  for (const x of (d.projects || []).slice(0, 16)) {
    const name = cut(x.name, 60); if (!name) continue;
    const old = byRefP(x.ref) || items.find(p => low(p.name) === low(name));
    const goal = cut(x.goal, 100), parent = cut(x.parent, 60);
    const tasks = (x.newTasks || []).slice(0, 6).map(t => ({ t: cut(t.name, 120), dur: Math.max(15, Math.min(240, snap(+t.minutes || 60))) })).filter(t => t.t);
    if (!old) { out.push({ kind: 'proj-add', name, goal, parent: low(parent) === low(name) ? '' : parent, tasks }); continue; }
    if (seenP.has(old.id)) continue; seenP.add(old.id);
    if (old.name !== name) out.push({ kind: 'proj-rename', id: old.id, name, was: old.name });
    const curGoal = (goals.find(g => g.id === goalIdOf(old, items)) || {}).name || '';
    const curPar = (parentOf(old, items) || {}).name || '';
    if (low(parent) !== low(curPar) && low(parent) !== low(name) && low(parent) !== low(old.name)) out.push({ kind: 'proj-parent', id: old.id, name, parent, goal: parent ? '' : goal, was: curPar });
    else if (!parent && goal && (!gid(goal) || gid(goal) !== goalIdOf(old, items)) && low(goal) !== low(curGoal)) out.push({ kind: 'proj-goal', id: old.id, name, goal, was: curGoal });
    if (tasks.length) {
      const have = new Set((old.tasks || []).map(t => low(t.t)));
      const fresh = tasks.filter(t => !have.has(low(t.t)));
      if (fresh.length) out.push({ kind: 'proj-tasks', id: old.id, name, tasks: fresh });
    }
  }
  return out;
}
// Applies the changes you kept. Names are resolved after renames and additions, so links follow what you accepted.
export function applyRestructure(map, keep, mkId, nowIso) {
  map.goals ||= []; map.items ||= [];
  const low = s => String(s || '').trim().toLowerCase();
  const goalNamed = n => n && map.goals.find(g => low(g.name) === low(n));
  const projNamed = n => n && map.items.find(p => low(p.name) === low(n));
  const by = k => keep.filter(c => c.kind === k);
  for (const c of by('goal-edit')) { const g = map.goals.find(x => x.id === c.id); if (g) { g.name = c.name; g.why = c.why; } }
  for (const c of by('goal-add')) if (!goalNamed(c.name)) map.goals.push({ id: 'g-' + mkId(), name: c.name, why: c.why || '', createdAt: nowIso });
  for (const c of by('proj-rename')) { const p = map.items.find(x => x.id === c.id); if (p && !projNamed(c.name)) p.name = c.name; }
  for (const c of by('proj-add')) {
    if (projNamed(c.name)) continue;
    const g = goalNamed(c.goal);
    map.items.push({ id: 'p-' + mkId(), name: c.name, goal: '', ...(g ? { goalId: g.id } : {}), focus: false, weeklyMin: 0, cats: c.cats || [], nextStep: '', status: 'active', createdAt: nowIso, tasks: c.tasks.map(t => ({ id: 't-' + mkId(), t: t.t, dur: t.dur })), _par: c.parent });
  }
  for (const c of by('proj-goal')) { const p = map.items.find(x => x.id === c.id), g = goalNamed(c.goal); if (p && g) { p.goalId = g.id; delete p.parentId; } }
  const setParent = (p, name) => {
    if (!name) { delete p.parentId; return; }
    const par = projNamed(name);
    if (!par || par.id === p.id || par.parentId === p.id) return;
    if (par.parentId) return;
    // Moving a main project inside another: its own sub-projects move along, so the tree stays one level deep.
    for (const k of map.items) if (k.parentId === p.id) k.parentId = par.id;
    p.parentId = par.id;
  };
  for (const c of by('proj-parent')) { const p = map.items.find(x => x.id === c.id); if (!p) continue; setParent(p, c.parent); const g = !c.parent && goalNamed(c.goal); if (g) p.goalId = g.id; }
  for (const p of map.items) if ('_par' in p) { const n = p._par; delete p._par; if (n) setParent(p, n); }
  for (const c of by('proj-tasks')) { const p = map.items.find(x => x.id === c.id); if (!p) continue; p.tasks ||= []; for (const t of c.tasks) if (!p.tasks.some(z => low(z.t) === low(t.t))) p.tasks.push({ id: 't-' + mkId(), t: t.t, dur: t.dur }); }
  normalizeTree(map);
  return map;
}

/* ---------- the Life graph: a calm force layout ---------- */
// nodes: {id, x, y, vx, vy, r, charge, fx?, fy?}; links: [{s, t, len}] with node indexes. Mutates in place.
export function forceTick(nodes, links, alpha, opt = {}) {
  const decay = opt.decay ?? 0.55, center = opt.center ?? 0.012, sx = opt.sx ?? 1, sy = opt.sy ?? 1, n = nodes.length;
  for (let i = 0; i < n; i++) {
    const a = nodes[i];
    for (let j = i + 1; j < n; j++) {
      const b = nodes[j]; let dx = b.x - a.x, dy = b.y - a.y, d2 = dx * dx + dy * dy;
      if (d2 < 0.01) { dx = ((i * 7 + j * 13) % 11 - 5) * 0.1 || 0.3; dy = ((i * 3 + j * 5) % 7 - 3) * 0.1 || 0.2; d2 = dx * dx + dy * dy; }
      const d = Math.sqrt(d2), f = Math.min(((a.charge + b.charge) / 2) * alpha / d2, 40), ux = dx / d, uy = dy / d;
      a.vx -= ux * f; a.vy -= uy * f; b.vx += ux * f; b.vy += uy * f;
      const min = a.r + b.r + 6;
      if (d < min) { const push = (min - d) / 2 * 0.5; a.x -= ux * push; a.y -= uy * push; b.x += ux * push; b.y += uy * push; }
    }
  }
  for (const l of links) {
    const a = nodes[l.s], b = nodes[l.t]; if (!a || !b) continue;
    const dx = b.x - a.x, dy = b.y - a.y, d = Math.sqrt(dx * dx + dy * dy) || 0.01, k = (d - l.len) / d * 0.25 * alpha * (l.k ?? 1);
    a.vx += dx * k; a.vy += dy * k; b.vx -= dx * k; b.vy -= dy * k;
  }
  for (const a of nodes) {
    a.vx -= a.x * center * sx * alpha; a.vy -= a.y * center * sy * alpha;
    if (a.fx != null) { a.x = a.fx; a.y = a.fy; a.vx = a.vy = 0; continue; }
    a.vx *= decay; a.vy *= decay; a.x += a.vx; a.y += a.vy;
  }
  return nodes;
}

/* ---------- Plan my day chat: check the AI's blocks before they touch the dial ---------- */
// gaps: free [{s,e}] (minutes, local). blocks: [{ref, start:'HH:MM', end:'HH:MM'}]. minutesOf(ref) → task length or 0 if unknown.
// Snaps to 15 minutes, keeps blocks inside free time and apart from each other. Returns {placed:[{ref,s,e}], skipped:[ref]}.
export function fitPlanBlocks(gaps, blocks, minutesOf) {
  const placed = [], skipped = [], seen = new Set();
  for (const b of blocks || []) {
    const ref = String(b && b.ref || ''), len = minutesOf(ref);
    if (!len || seen.has(ref)) { if (ref) skipped.push(ref); continue; }
    let s = parseHM(b.start), e = parseHM(b.end);
    if (s == null) { skipped.push(ref); continue; }
    // "00:30" means after midnight when the free time runs past it (late sessions).
    const late = (gaps || []).some(x => x.e > MIN);
    if (late && s < 360) s += MIN;
    if (late && e != null && e < 360) e += MIN;
    s = snap(s); e = e == null ? s + len : snap(e);
    if (e <= s) e = s + snap(len) || s + 15;
    if (e - s > 240) e = s + 240;
    const g = (gaps || []).find(x => s >= x.s && s < x.e);
    if (!g) { skipped.push(ref); continue; }
    if (e > g.e) e = g.e;
    if (e - s < 15 || placed.some(p => s < p.e && e > p.s)) { skipped.push(ref); continue; }
    placed.push({ ref, s, e }); seen.add(ref);
  }
  placed.sort((a, b) => a.s - b.s);
  return { placed, skipped };
}

/* ---------- Plan my week: check the AI's week before it touches any dial ---------- */
// gapsByDay: { 'YYYY-MM-DD': [{s,e}] }. blocks: [{day, ref, start, end}]. events: [{day, name, start, end}].
// Events go first on their day, then tasks; each task at most once in the week. Never outside free time.
export function fitWeekPlan(gapsByDay, blocks, events, minutesOf) {
  const placed = [], evs = [], skipped = [], used = new Set();
  for (const day of Object.keys(gapsByDay || {}).sort()) {
    const ev = (events || []).filter(e => e && e.day === day).map((e, i) => ({ ...e, ref: 'ev:' + i }));
    const evLen = Object.fromEntries(ev.map(e => { const s = parseHM(e.start); let en = parseHM(e.end); if (s != null && en != null && en <= s) en += MIN; return [e.ref, s != null && en != null && en > s ? en - s : 60]; }));
    const tasks = (blocks || []).filter(b => b && b.day === day && !used.has(String(b.ref || '')));
    const r = fitPlanBlocks(gapsByDay[day], ev.concat(tasks), ref => evLen[ref] || minutesOf(ref));
    for (const p of r.placed) {
      if (p.ref.startsWith('ev:')) { const e = ev.find(x => x.ref === p.ref); evs.push({ day, name: String(e.name || '').trim().slice(0, 60) || 'Event', s: p.s, e: p.e }); }
      else { placed.push({ day, ref: p.ref, s: p.s, e: p.e }); used.add(p.ref); }
    }
    for (const ref of r.skipped) skipped.push(ref.startsWith('ev:') ? 'event: ' + (ev.find(x => x.ref === ref) || {}).name : ref);
  }
  return { placed, events: evs, skipped };
}

/* ---------- your real day window (for planners) ---------- */
// Plan from `from` until the first sleep block starts, or `fallbackEnd` (2 am) when no sleep is planned.
// Minutes past 1440 are after midnight. Crossing midnight is normal for a trader.
export function dayWindow(days, key, tz, now, from, fallbackEnd = 1560) {
  const sleep = occupied(days, key, 'plan', tz, now).filter(b => b.c === 'sleep' && b.s >= from && b.s < 1800).sort((a, b) => a.s - b.s)[0];
  return { from, to: sleep ? sleep.s : Math.max(fallbackEnd, from) };
}
// A block that starts after midnight belongs to the next day's dial.
// "plan 11 pm to 1 am", "from 22:30 until 00:30", "11pm-1am" -> { s, e } in minutes; e past 1440 when it crosses midnight.
// Only a clear start AND end count; anything vaguer is left to the AI. Returns null when there is no window.
export function parseWindow(text) {
  const t = String(text || '').toLowerCase().replace(/\bmidnight\b/g, '12 am').replace(/\bnoon\b/g, '12 pm');
  const T = '(\\d{1,2})(?:[:.](\\d{2}))?\\s*(am|pm|a\\.m\\.|p\\.m\\.)?';
  const m = new RegExp('(?:^|[^\\d:])' + T + '\\s*(?:-|–|to|until|till|and)\\s*' + T + '(?![\\d:])').exec(t);
  if (!m) return null;
  const conv = (h, mi, ap) => { h = +h; mi = +(mi || 0); if (h > 24 || mi > 59) return null; if (ap) { if (h > 12 || h === 0) return null; const pm = ap[0] === 'p'; h = (h % 12) + (pm ? 12 : 0); } return h * 60 + mi; };
  let ap1 = m[3], ap2 = m[6];
  if (!ap1 && !ap2 && !m[2] && !m[5]) return null;                  // "2 to 3" with no am/pm or colon is too vague
  if (!ap1 && ap2 && +m[1] <= 12) ap1 = (+m[1] % 12) > (+m[4] % 12) && ap2[0] === 'a' ? 'pm' : ap2;   // "11 to 1 am" -> 11 pm
  let s = conv(m[1], m[2], ap1), e = conv(m[4], m[5], ap2);
  if (s == null || e == null) return null;
  s = s % MIN; e = e % MIN; if (e <= s) e += MIN;
  if (e - s > 16 * 60) return null;
  return { s: Math.floor(s / 15) * 15, e: Math.ceil(e / 15) * 15 };
}
export function splitKey(key, s, e) { return s >= MIN ? { key: addDays(key, 1), s: s - MIN, e: e - MIN } : { key, s, e }; }
