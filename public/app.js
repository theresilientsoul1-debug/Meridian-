import * as C from './core.js';
import { createGraph } from './lifegraph.js';
const { MIN, addDays, fmtT, fmtR, fmtD, pad } = C;

/* ===================================================================
   Meridian v2 — the app. Pure time logic lives in core.js (shared with the notification server).
   =================================================================== */
const mqPhone = window.matchMedia('(max-width: 680px)');
const TZ = (Intl.DateTimeFormat().resolvedOptions().timeZone) || 'UTC';
const CX = 300, R_PLAN = 222, W_PLAN = 40, R_ACT = 181, W_ACT = 18, R_TICK = 264, R_LABEL = 289;
const PALETTE = ['#c9a66b','#b98d85','#a7a57c','#8fb093','#6fa8a6','#8299b8','#c7b48f','#a98f7a','#9aa3a8','#55524d'];
const WD = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
const WDL = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
const MON = ['January','February','March','April','May','June','July','August','September','October','November','December'];

const S = { settings: null, days: {}, inbox: { items: [] }, profile: null, projects: null, view: 'day', sel: null, reviewRange: 'week', monthAnchor: null, drag: null, drop: null, selected: null, hover: null, lastInk: null, email: null };
let sb = null, uid = null, mode = 'local', session = null;
const $ = id => document.getElementById(id);

/* ---------- time ---------- */
const now = () => C.zonedNow(Date.now(), TZ);
const todayKey = () => now().key;
S.sel = todayKey();
const dateParts = k => k.split('-').map(Number);
function longDate(k) { const [, m, d] = dateParts(k); return WDL[C.weekday(k)] + ', ' + MON[m - 1] + ' ' + d; }
function shortDate(k) { const [, m, d] = dateParts(k); return MON[m - 1].slice(0, 3) + ' ' + d; }
function relLabel(k) { const t = todayKey(); if (k === t) return 'Today'; if (k === addDays(t, 1)) return 'Tomorrow'; if (k === addDays(t, -1)) return 'Yesterday'; return ''; }
function fmtClock(sec) { sec = Math.max(0, Math.floor(sec)); const h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), s = sec % 60; return (h ? h + ':' + pad(m) : m) + ':' + pad(s); }
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const newId = () => Math.random().toString(36).slice(2, 10);
const clone = o => o == null ? o : JSON.parse(JSON.stringify(o));

/* ---------- model helpers ---------- */
const cats = () => (S.settings && S.settings.cats) || C.DEFAULT_CATS;
function cat(id) { return cats().find(c => c.id === id) || (S.settings?.retired || []).find(c => c.id === id) || { id, name: 'Other', color: '#8a847b' }; }
const nameOf = b => b.t || cat(b.c).name;
function ensureDay(k) { if (!S.days[k]) S.days[k] = C.emptyDay(k); const d = S.days[k]; d.plan ||= []; d.actual ||= []; d.skip ||= []; d.log ||= []; if (!d.schemaVersion) Object.assign(d, C.migrateDoc('d-' + k, d)); return d; }
// One line in the day's events log. Call it inside change() so Undo takes the line away too.
function logIt(k, kind, b, extra = {}) { C.appendLog(ensureDay(k), C.logEntry(kind, Date.now(), { id: b && b.id, c: b && b.c, t: b && b.t, s: b && b.s, e: b && b.e, ...extra })); }
const vis = (k, ring) => C.visible(S.days, k, ring, TZ, now());
const eff = k => C.effActual(S.days, k, TZ, now());
const occ = (k, ring, ex) => C.occupied(S.days, k, ring, TZ, now(), ex);
function findRunning() {
  const t = todayKey();
  for (const k of [t, addDays(t, -1)]) { const d = S.days[k]; const b = d && d.actual.find(x => x.e == null); if (b) return { k, b }; }
  return null;
}
function minutesSince(k) { const n = now(); return n.key === k ? n.min : n.key === addDays(k, 1) ? MIN + n.min : MIN * 2; }

/* ---------- storage, sync, undo ---------- */
const cacheKey = () => 'meridian-v2:' + (uid || 'local');
function cacheWrite() { try { localStorage.setItem(cacheKey(), JSON.stringify({ settings: S.settings, days: S.days, inbox: S.inbox, profile: S.profile, projects: S.projects, dirty: [...dirty] })); } catch (_) {} }
function cacheRead() { try { return JSON.parse(localStorage.getItem(cacheKey()) || 'null'); } catch (_) { return null; } }
// Load a saved snapshot (from this device's cache) through the same upgrade path as cloud docs.
function loadCache(c) {
  setDoc('settings', c.settings || null); setDoc('inbox', c.inbox || null);
  setDoc('profile', c.profile || null); setDoc('projects', c.projects || null);
  S.days = {}; for (const k in (c.days || {})) setDoc('d-' + k, c.days[k]);
}
function docBody(id) { return id === 'settings' ? S.settings : id === 'inbox' ? S.inbox : id === 'profile' ? S.profile : id === 'projects' ? S.projects : S.days[id.slice(2)]; }
function setDoc(id, body) {
  body = body ? C.migrateDoc(id, body) : body;
  if (id === 'settings') S.settings = body;
  else if (id === 'inbox') S.inbox = body && body.items ? body : C.emptyDoc('inbox');
  else if (id === 'profile') S.profile = body || null;
  else if (id === 'projects') S.projects = body || null;
  else if (id.startsWith('d-')) { const k = id.slice(2); if (body) S.days[k] = body; else delete S.days[k]; }
}
const dirty = new Set(); let flushT = null, flushing = false, syncState = '';
function save(id) { dirty.add(id); cacheWrite(); setSync(); clearTimeout(flushT); flushT = setTimeout(flush, 400); }
const saveDay = k => save('d-' + k);
async function flush() {
  if (mode !== 'cloud' || flushing) { setSync(); return; }
  if (!navigator.onLine) { setSync('offline'); return; }
  const ids = [...dirty]; if (!ids.length) { setSync(); return; }
  flushing = true;
  ids.forEach(i => dirty.delete(i));
  const rows = ids.map(id => ({ user_id: uid, id, body: docBody(id) || {}, updated_at: new Date().toISOString() }));
  let failed = false;
  try { const { error } = await sb.from('docs').upsert(rows); if (error) { failed = true; console.warn(error); } }
  catch (e) { failed = true; console.warn(e); }
  flushing = false;
  if (failed) { ids.forEach(i => dirty.add(i)); setSync('offline'); setTimeout(flush, 8000); }
  else { cacheWrite(); setSync(); if (dirty.size) setTimeout(flush, 300); }
}
function setSync(force) {
  const el = $('sync'); if (!el) return;
  syncState = force || (mode !== 'cloud' ? 'This device only' : dirty.size ? (navigator.onLine ? 'Saving…' : 'Offline · saved here') : 'Synced');
  if (force === 'offline') syncState = 'Offline · saved here';
  el.textContent = syncState;
}
const undoStack = [];
function checkpoint(ids) { const snap = {}; for (const id of ids) snap[id] = clone(docBody(id) ?? null); undoStack.push(snap); if (undoStack.length > 40) undoStack.shift(); }
function undo() { const snap = undoStack.pop(); if (!snap) return; for (const id in snap) { setDoc(id, snap[id]); save(id); } render(); toast('Undone'); }
// Every user-made change goes through here: snapshot for undo, apply, save, redraw.
function change(ids, fn, msg) { checkpoint(ids); fn(); ids.forEach(save); render(); if (msg) toast(msg, true); }

/* ---------- boot ---------- */
async function boot() {
  registerSW();
  let cfg = null;
  try { const r = await fetch('/api/config', { cache: 'no-store' }); if (r.ok) { cfg = await r.json(); try { localStorage.setItem('meridian-cfg', JSON.stringify(cfg)); } catch (_) {} } } catch (_) {}
  if (!cfg) { try { cfg = JSON.parse(localStorage.getItem('meridian-cfg') || 'null'); } catch (_) {} }
  if (cfg && cfg.configured && window.supabase) {
    sb = window.supabase.createClient(cfg.url, cfg.key, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });
    sb.auth.onAuthStateChange((ev, sess) => { session = sess; if (ev === 'SIGNED_OUT') { location.hash = ''; location.reload(); } });
    const { data } = await sb.auth.getSession(); session = data.session;
    if (session) await startCloud(session.user); else showAuth();
  } else {
    mode = 'local';
    const c = cacheRead(); if (c) loadCache(c);
    seedIfNew(); render();
    showBanner('<b>Not connected to your account yet.</b> Your plan is saved on this device only until the Supabase keys are set in Netlify.');
    afterStart();
  }
}
async function startCloud(user) {
  uid = user.id; mode = 'cloud'; S.email = user.email;
  $('auth').hidden = true;
  const c = cacheRead();
  if (c) { loadCache(c); (c.dirty || []).forEach(id => dirty.add(id)); }
  render();
  const ok = await pull();
  if (ok) seedIfNew();
  if (S.settings && S.settings.tz !== TZ) { S.settings.tz = TZ; save('settings'); }
  render(); flush(); subscribeLive(); afterStart();
}
function afterStart() {
  setSync(); handleHash();
  setTimeout(maybeGlance, 400);
}
async function pull() {
  if (mode !== 'cloud') return false;
  try {
    const { data, error } = await sb.from('docs').select('id,body');
    if (error) { console.warn(error); setSync('offline'); return false; }
    for (const row of data) if (!dirty.has(row.id)) setDoc(row.id, row.body);
    cacheWrite(); return true;
  } catch (e) { setSync('offline'); return false; }
}
function subscribeLive() {
  try {
    sb.channel('docs-' + uid).on('postgres_changes', { event: '*', schema: 'public', table: 'docs', filter: 'user_id=eq.' + uid }, p => {
      const row = p.new && p.new.id ? p.new : null; if (!row || dirty.has(row.id) || S.drag) return;
      setDoc(row.id, row.body); cacheWrite(); softRender();
    }).subscribe();
  } catch (e) { console.warn('live sync off', e); }
}
let softT = null;
function softRender() { clearTimeout(softT); softT = setTimeout(() => { if (!sheetOpen() && !S.drag) render(); }, 150); }
function seedIfNew() {
  if (!S.inbox || !S.inbox.items) S.inbox = C.emptyDoc('inbox');
  if (!S.profile) { S.profile = C.emptyDoc('profile'); save('profile'); }
  if (!S.projects) { S.projects = C.emptyDoc('projects'); save('projects'); }
  if (S.settings) return;
  S.settings = C.defaultSettings(TZ); save('settings');
  const t = todayKey();
  for (const k of [t, addDays(t, 1)]) if (C.isWeekday(k) && !(S.days[k] && S.days[k].plan.length)) applyTemplate(k, S.settings.templates[0], true);
}
function registerSW() {
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.register('/sw.js').catch(e => console.warn('sw', e));
  navigator.serviceWorker.addEventListener('message', e => { if (e.data && e.data.type === 'open') { const u = new URL(e.data.url, location.href); if (u.hash) { location.hash = u.hash; handleHash(); } } });
}
window.addEventListener('online', () => { setSync(); flush(); pull().then(ok => ok && softRender()); });
window.addEventListener('offline', () => setSync('offline'));
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { pull().then(ok => { if (ok) softRender(); }); setTimeout(maybeGlance, 300); } });

/* ---------- auth ---------- */
function showAuth(msg) {
  ['week', 'day-view', 'month-view'].forEach(id => $(id).hidden = true);
  const a = $('auth'); a.hidden = false;
  a.innerHTML = `<h1 id="auth-h">Sign in to Meridian</h1><p>Your days sync between your phone, iPad and computer.</p>
    <form id="auth-form" class="field" style="gap:12px" autocomplete="on">
      <div class="field"><label for="au-email">Email</label><input id="au-email" type="email" autocomplete="email" required></div>
      <div class="field"><label for="au-pass">Password</label><input id="au-pass" type="password" autocomplete="current-password" minlength="6" required></div>
      <div class="err" id="au-err" ${msg ? '' : 'hidden'}>${esc(msg || '')}</div>
      <div class="sheet-foot"><button class="btn-primary" type="submit">Sign in</button><button class="btn-ghost" type="button" id="au-new">Create account</button></div>
    </form>`;
  const err = m => { const e = $('au-err'); e.hidden = false; e.textContent = m; };
  $('auth-form').onsubmit = async ev => {
    ev.preventDefault();
    const { data, error } = await sb.auth.signInWithPassword({ email: $('au-email').value.trim(), password: $('au-pass').value });
    if (error) return err(error.message === 'Invalid login credentials' ? 'That email and password don’t match an account.' : error.message);
    session = data.session; ['week', 'day-view'].forEach(id => $(id).hidden = false); await startCloud(data.user);
  };
  $('au-new').onclick = async () => {
    const email = $('au-email').value.trim(), password = $('au-pass').value;
    if (!email || password.length < 6) return err('Enter your email and a password of at least 6 characters.');
    const { data, error } = await sb.auth.signUp({ email, password, options: { emailRedirectTo: location.origin } });
    if (error) return err(error.message);
    if (data.session) { session = data.session; ['week', 'day-view'].forEach(id => $(id).hidden = false); await startCloud(data.user); }
    else err('Account created. Open the confirmation email, then come back and sign in.');
  };
}
function showBanner(html) { const b = $('banner'); b.innerHTML = html; b.hidden = false; }

/* ---------- templates ---------- */
function applyTemplate(k, tpl, quiet) {
  const d = ensureDay(k); let added = 0, skipped = 0;
  for (const b of tpl.blocks) {
    const r = C.resolvePlanBlock(k, b, TZ);
    if (C.clash(occ(k, 'plan'), r.s, r.e)) { skipped++; continue; }
    const nb = { ...clone(b), id: newId() }; d.plan.push(nb); logIt(k, 'created', nb, { from: 'template' }); added++;
  }
  saveDay(k);
  if (!quiet) toast(added ? tpl.name + ' added' + (skipped ? ' · ' + skipped + ' skipped (time taken)' : '') : 'Those times are already taken', added > 0);
  return added;
}

/* ---------- dial ---------- */
const dialEl = $('dial');
const ang = m => m / MIN * Math.PI * 2;
const P = (r, m) => [CX + r * Math.sin(ang(m)), CX - r * Math.cos(ang(m))];
const f2 = n => n.toFixed(2);
function arcD(r, a, b, rev) {
  b = Math.min(b, a + 1439.6); const [x0, y0] = P(r, a), [x1, y1] = P(r, b); const lg = (b - a) > 720 ? 1 : 0;
  return rev ? `M${f2(x1)} ${f2(y1)}A${r} ${r} 0 ${lg} 0 ${f2(x0)} ${f2(y0)}` : `M${f2(x0)} ${f2(y0)}A${r} ${r} 0 ${lg} 1 ${f2(x1)} ${f2(y1)}`;
}
const arcLen = (r, a, b) => r * ang(b - a);
const snap = m => Math.max(0, Math.min(MIN, Math.round(m / 15) * 15));
// Round drag handles at both ends of the selected (or, with a mouse, hovered) block.
function knobsSVG(plan, acts) {
  const D = S.drag;
  if (D && D.mode === 'draw') return '';
  let out = '';
  for (const [tgt, strong] of [[S.selected, true], [S.hover, false]]) {
    if (!tgt || (!strong && S.selected && S.selected.id === tgt.id)) continue;
    const vb = (tgt.ring === 'plan' ? plan : acts).find(b => b.id === tgt.id && !(tgt.ring === 'actual' && b.carried));
    const ed = editEdges(tgt.ring, vb); if (!ed) continue;
    const live = D && D.block && D.block.id === vb.id, a = live ? D.a : vb.s, b = live ? D.b : vb.e;
    const rr = ringR(tgt.ring), kr = tgt.ring === 'plan' ? (strong ? 15 : 12) : (strong ? 12 : 10);
    for (const [m, on] of [[a, ed.s], [b, ed.e]]) {
      if (!on) continue;
      const [x, y] = P(rr, m), [x0, y0] = P(rr - kr * 0.45, m), [x1, y1] = P(rr + kr * 0.45, m);
      out += `<g opacity="${strong ? 1 : 0.85}"><circle cx="${f2(x)}" cy="${f2(y)}" r="${kr}" fill="var(--ivory)" stroke="var(--face)" stroke-width="3"/><line x1="${f2(x0)}" y1="${f2(y0)}" x2="${f2(x1)}" y2="${f2(y1)}" stroke="var(--face)" stroke-width="2" stroke-linecap="round"/></g>`;
    }
  }
  return out;
}
let LABEL_PX = 14;
function dialSVG(k) {
  LABEL_PX = dialEl.clientWidth && dialEl.clientWidth < 440 ? 21 : 14;
  const n = now(), t = n.key, nm = n.min, isToday = k === t, isPast = k < t;
  const plan = vis(k, 'plan'), acts = eff(k);
  let defs = `<pattern id="hatch" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="7" height="7" fill="#1d1c1a"/><line x1="0" y1="0" x2="0" y2="7" stroke="#3a3733" stroke-width="2"/></pattern>`, g = '';
  g += `<circle cx="${CX}" cy="${CX}" r="${R_TICK + 6}" fill="var(--face)"/>`;
  g += `<circle cx="${CX}" cy="${CX}" r="${R_PLAN}" fill="none" stroke="var(--track)" stroke-width="${W_PLAN}"/>`;
  g += `<circle cx="${CX}" cy="${CX}" r="${R_ACT}" fill="none" stroke="var(--track-2)" stroke-width="${W_ACT}"/>`;
  for (let i = 0; i < 96; i++) { const m = i * 15, h = i % 4 === 0; const [x0, y0] = P(R_TICK, m), [x1, y1] = P(R_TICK - (h ? 12 : 5), m); g += `<line class="${h ? 'tick-h' : 'tick'}" x1="${f2(x0)}" y1="${f2(y0)}" x2="${f2(x1)}" y2="${f2(y1)}"/>`; }
  for (let h = 0; h < 24; h++) { const [x, y] = P(R_LABEL, h * 60); g += `<text class="hl ${h % 3 === 0 ? 'major' : 'minor'}" x="${f2(x)}" y="${f2(y)}">${((h + 11) % 12) + 1}</text>`; }
  { const [ax, ay] = P(150, 360), [px, py] = P(150, 1080); g += `<text class="ampm" x="${f2(ax)}" y="${f2(ay)}">AM</text><text class="ampm" x="${f2(px)}" y="${f2(py)}">PM</text>`; }
  const gaps = []; let cur = 0;
  for (const b of plan) { if (b.s - cur >= 15) gaps.push([cur, b.s]); cur = Math.max(cur, b.e); }
  if (MIN - cur >= 15) gaps.push([cur, MIN]);
  const seam = 0.9, cw = LABEL_PX * 0.57;
  for (const b of plan) {
    const col = b.closed ? 'url(#hatch)' : cat(b.c).color, a = b.s + seam, e = b.e - seam;
    if (e <= a) continue;
    const parts = isToday && b.s < nm && b.e > nm ? [[a, nm, true], [nm, e, false]] : [[a, e, isPast || (isToday && b.e <= nm)]];
    for (const [pa, pe, past] of parts) {
      if (pe - pa <= 0) continue;
      const ink = S.lastInk === b.id ? ` class="ink" style="--len:${f2(arcLen(R_PLAN, pa, pe))}"` : '';
      const op = b.closed ? 1 : b.skipped ? 0.25 : past ? (isPast ? 0.5 : 0.42) : 1;
      g += `<path${ink} d="${arcD(R_PLAN, pa, pe)}" fill="none" stroke="${col}" stroke-width="${W_PLAN - 2}" opacity="${op}"/>`;
    }
    if (S.selected && S.selected.ring === 'plan' && S.selected.id === b.id) g += `<path d="${arcD(R_PLAN + W_PLAN / 2 + 4, a, e)}" fill="none" stroke="var(--ivory)" stroke-width="2"/>`;
    const mid = (b.s + b.e) / 2, rev = mid > 360 && mid < 1080, len = arcLen(R_PLAN, b.s, b.e) - 18;
    let title = b.closed ? 'Market closed' : (b.top ? '★ ' : '') + nameOf(b);
    if (len > 36) {
      if (title.length * cw > len) title = title.slice(0, Math.max(2, Math.floor(len / cw) - 1)) + '…';
      const pid = 'tp-' + b.id + (b.spill ? 's' : ''); defs += `<path id="${pid}" d="${arcD(R_PLAN, b.s, b.e, rev)}"/>`;
      g += `<text class="arc-label${b.closed ? ' closed' : ''}" style="font-size:${LABEL_PX}px" dy="0.36em" opacity="${b.skipped ? 0.5 : 1}"><textPath href="#${pid}" startOffset="50%" text-anchor="middle">${esc(title)}</textPath></text>`;
    }
  }
  for (const [a, b] of gaps) {
    if (b - a < 120) continue;
    const mid = (a + b) / 2, rev = mid > 360 && mid < 1080, pid = 'fp-' + a;
    defs += `<path id="${pid}" d="${arcD(R_PLAN, a, b, rev)}"/>`;
    g += `<text class="free-label" style="font-size:${LABEL_PX - 1}px" dy="0.36em"><textPath href="#${pid}" startOffset="50%" text-anchor="middle">Free</textPath></text>`;
  }
  for (const b of acts) {
    const col = cat(b.c).color, ink = S.lastInk === b.id ? ` class="ink" style="--len:${f2(arcLen(R_ACT, b.s, b.e))}"` : '';
    g += `<path${ink} d="${arcD(R_ACT, b.s + 0.6, Math.max(b.s + 1.2, b.e - 0.6))}" fill="none" stroke="${col}" stroke-width="${W_ACT - 2}" opacity="${b.carried ? 0.42 : 1}"/>`;
    if (S.selected && S.selected.ring === 'actual' && S.selected.id === b.id) g += `<path d="${arcD(R_ACT - W_ACT / 2 - 4, b.s, b.e)}" fill="none" stroke="var(--ivory)" stroke-width="2"/>`;
  }
  const gh = ghostRange();
  if (gh) {
    const r = gh.ring === 'plan' ? R_PLAN : R_ACT, w = gh.ring === 'plan' ? W_PLAN - 2 : W_ACT - 2;
    g += `<g class="ghost"><path d="${arcD(r, gh.a + 0.6, gh.b - 0.6)}" fill="none" stroke="${gh.color}" stroke-width="${w}" opacity="${gh.ok === false ? 0.35 : 0.9}"/>`;
    for (const m of [gh.a, gh.b]) { const [x0, y0] = P(r - w / 2 - 6, m), [x1, y1] = P(r + w / 2 + 6, m); g += `<line x1="${f2(x0)}" y1="${f2(y0)}" x2="${f2(x1)}" y2="${f2(y1)}" stroke="var(--ivory)" stroke-width="2"/>`; }
    g += '</g>';
  }
  g += knobsSVG(plan, acts);
  if (isToday) {
    const [tx, ty] = P(R_TICK + 4, nm), [bx, by] = P(R_ACT - W_ACT / 2 - 8, nm);
    g += `<g aria-hidden="true"><line x1="${f2(bx)}" y1="${f2(by)}" x2="${f2(tx)}" y2="${f2(ty)}" stroke="var(--ivory)" stroke-width="2" stroke-linecap="round"/><circle cx="${f2(bx)}" cy="${f2(by)}" r="4" fill="var(--ivory)"/><circle cx="${f2(tx)}" cy="${f2(ty)}" r="2.6" fill="var(--ivory)"/></g>`;
  }
  return `<defs>${defs}</defs>${g}`;
}
function ghostRange() {
  const D = S.drag;
  if (D && (D.mode === 'draw' || D.mode === 'resize' || D.mode === 'move') && D.b > D.a) return { ring: D.ring, a: D.a, b: D.b, color: D.mode === 'draw' ? 'var(--ivory)' : cat(D.block.c).color };
  if (S.drop && S.drop.b > S.drop.a) return { ring: 'plan', a: S.drop.a, b: S.drop.b, color: S.drop.ok ? 'var(--ivory)' : '#6b6660', ok: S.drop.ok };
  return null;
}
function renderDial() {
  if (S.selected && !S.drag && !sheetOpen() && !findVis(S.selected.ring, S.selected.id)) S.selected = null;
  if (S.hover && !findVis(S.hover.ring, S.hover.id)) S.hover = null;
  dialEl.innerHTML = dialSVG(S.sel);
  const plan = vis(S.sel, 'plan').filter(b => !b.closed), planned = plan.reduce((s, b) => s + b.e - b.s, 0);
  dialEl.setAttribute('aria-label', `24-hour dial for ${longDate(S.sel)}: ${plan.length} planned blocks, ${fmtD(planned)} planned, ${fmtD(MIN - planned)} free.`);
  renderCenter(); renderSelBar();
}
function renderCenter() {
  const el = $('dial-center'), k = S.sel, n = now(), t = n.key;
  const gh = ghostRange();
  if (gh) {
    const D = S.drag, lab = S.drop ? (S.drop.ok ? S.drop.name : 'That time is taken') : D.mode === 'draw' ? (D.ring === 'plan' ? 'New block' : 'Log what happened') : nameOf(D.block);
    el.innerHTML = `<div class="dc-date">${esc(lab)}</div><div class="dc-time" style="font-size:clamp(22px,5vw,32px)">${fmtR(gh.a, gh.b)}</div><div class="dc-sub num">${fmtD(gh.b - gh.a)}</div>`;
    return;
  }
  const plan = vis(k, 'plan');
  if (k === t) {
    const T = C.hm(n.min), cb = plan.find(b => !b.closed && b.s <= n.min && n.min < b.e), run = findRunning();
    let line;
    if (run) line = `<span class="pulse" style="display:inline-block;margin-right:6px"></span>${run.b.c === 'sleep' ? 'Asleep' : 'Logging ' + esc(nameOf(run.b))}`;
    else if (cb) line = `<span class="dot" style="background:${cat(cb.c).color};width:8px;height:8px;margin-right:6px;vertical-align:1px"></span>${esc(nameOf(cb))} · ${fmtD(cb.e - n.min)} left`;
    else { const nx = plan.find(b => !b.closed && b.s > n.min); line = 'Free' + (nx ? ' until ' + fmtT(nx.s) : ' for the rest of the day'); }
    el.innerHTML = `<div class="dc-time">${T.h12}:${pad(T.m)}<small>${T.ap}</small></div><div class="dc-date">${longDate(k).replace(',', '')}</div><div class="dc-now">${line}</div>`;
  } else {
    const planned = plan.filter(b => !b.closed).reduce((s, b) => s + b.e - b.s, 0);
    const sub = k < t ? fmtD(eff(k).reduce((s, b) => s + b.e - b.s, 0)) + ' logged' : planned ? fmtD(planned) + ' planned · ' + fmtD(MIN - planned) + ' free' : 'Nothing planned yet';
    el.innerHTML = `<div class="dc-date">${relLabel(k) || WDL[C.weekday(k)]}</div><div class="dc-time" style="font-size:clamp(26px,6vw,38px)">${shortDate(k)}</div><div class="dc-sub num">${sub}</div>${!planned && k > t ? '<div class="dc-sub">Drag around the ring to plan</div>' : ''}`;
  }
}
function miniSVG(k) {
  const t = todayKey(), r = 38, w = 13; let s = `<svg viewBox="0 0 100 100" aria-hidden="true"><circle cx="50" cy="50" r="${r}" fill="none" stroke="var(--track)" stroke-width="${w}"/>`;
  const list = k < t ? eff(k) : vis(k, 'plan').filter(b => !b.closed);
  for (const b of list) {
    if (b.e - b.s < 8) continue;
    const a0 = ang(b.s + 4), a1 = ang(Math.min(b.e - 4, b.s + 1439));
    const x0 = 50 + r * Math.sin(a0), y0 = 50 - r * Math.cos(a0), x1 = 50 + r * Math.sin(a1), y1 = 50 - r * Math.cos(a1);
    s += `<path d="M${f2(x0)} ${f2(y0)}A${r} ${r} 0 ${b.e - b.s > 720 ? 1 : 0} 1 ${f2(x1)} ${f2(y1)}" fill="none" stroke="${cat(b.c).color}" stroke-width="${w}" opacity="${b.carried ? 0.55 : 1}"/>`;
  }
  if (k === t) { const a = ang(now().min); s += `<line x1="50" y1="50" x2="${f2(50 + 46 * Math.sin(a))}" y2="${f2(50 - 46 * Math.cos(a))}" stroke="var(--ivory)" stroke-width="1.6"/><circle cx="50" cy="50" r="2.6" fill="var(--ivory)"/>`; }
  return s + '</svg>';
}

/* ---------- side cards ---------- */
const chev = d => `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6"><path d="${d === 'l' ? 'M12.5 4.5 7 10l5.5 5.5' : 'M7.5 4.5 13 10l-5.5 5.5'}"/></svg>`;
function renderWeek() {
  const el = $('week'), mon = C.mondayOf(S.sel), t = todayKey();
  let h = `<button type="button" class="icon-btn" data-act="week-prev" aria-label="Previous week">${chev('l')}</button><div class="week-days">`;
  for (let i = 0; i < 7; i++) {
    const k = addDays(mon, i);
    h += `<button type="button" class="wd${k === t ? ' is-today' : ''}" data-day="${k}" ${k === S.sel ? 'aria-current="date"' : ''} aria-label="${longDate(k)}">${miniSVG(k)}<span class="wd-l"><span>${WD[C.weekday(k)]}</span><b class="num">${dateParts(k)[2]}</b></span></button>`;
  }
  el.innerHTML = h + `</div><button type="button" class="icon-btn" data-act="week-next" aria-label="Next week">${chev('r')}</button>`;
}
function catChips(attr, selectedId, big) {
  return `<div class="chips${big ? ' big' : ''}">` + cats().map(c => `<button type="button" class="chip" ${attr}="${c.id}" aria-pressed="${c.id === selectedId}"><span class="dot" style="background:${c.color}"></span>${esc(c.name)}</button>`).join('') + '</div>';
}
function checkinBox(p, more) {
  const c = cat(p.c), when = p.srcKey === todayKey() ? fmtR(p.s, p.e) : 'Yesterday · ' + fmtR(p.s, p.e);
  return `<div class="checkin"><div class="q"><span class="dot" style="background:${c.color}"></span>Did ${esc(nameOf(p))} happen?</div><div class="meta num">${when}</div>
    <div class="seg-ans" role="group" aria-label="Answer"><button type="button" class="yes" data-ci="yes" data-k="${p.srcKey}" data-id="${p.id}">Yes</button><button type="button" data-ci="partly" data-k="${p.srcKey}" data-id="${p.id}">Partly</button><button type="button" data-ci="no" data-k="${p.srcKey}" data-id="${p.id}">No</button></div>
    ${more ? `<button type="button" class="btn-text" data-act="checkins" style="justify-self:start">${more} more to check in</button>` : ''}</div>`;
}
function renderNow() {
  const el = $('now-card'), k = S.sel, n = now(), t = n.key;
  if (!S.settings) { el.innerHTML = '<div class="card-h"><h2 id="now-h">Now</h2></div><p class="label">Loading your day…</p>'; return; }
  const plan = vis(k, 'plan');
  if (k !== t) {
    const tpls = S.settings.templates || [];
    if (k > t) {
      const planned = plan.filter(b => !b.closed).reduce((s, b) => s + b.e - b.s, 0);
      el.innerHTML = `<div class="card-h"><h2 id="now-h">${k === addDays(t, 1) ? 'Tomorrow' : 'Plan ahead'}</h2><span class="aside num">${fmtD(planned)} planned</span></div>
        <p class="finding" style="margin-bottom:12px">${planned ? 'Mark up to three blocks as the ones that matter most, and give each a first step.' : 'Decide the few blocks that matter before the day starts.'}</p>
        ${tpls.length ? `<div class="label" style="margin-bottom:8px">Start from a template</div><div class="chips">${tpls.map(p => `<button type="button" class="chip" data-tpl="${p.id}">${esc(p.name)}</button>`).join('')}</div>` : ''}
        <div class="row-actions" style="margin-top:12px"><button type="button" class="btn-ghost" data-act="plan-day">Plan this day from your map</button></div>
        <div class="next"><button type="button" class="btn-text" data-act="go-today">Back to today</button></div>`;
    } else {
      const acts = eff(k), done = acts.filter(b => !b.carried).reduce((s, b) => s + b.e - b.s, 0), assumed = acts.filter(b => b.carried).reduce((s, b) => s + b.e - b.s, 0);
      el.innerHTML = `<div class="card-h"><h2 id="now-h">Looking back</h2><span class="aside">${relLabel(k)}</span></div>
        <p class="finding">${fmtD(done)} confirmed · <span>${fmtD(assumed)} assumed from the plan</span></p>
        <p class="label">Tap a block on the inner ring to correct it, or draw on the inner ring to add what happened.</p>
        <div class="next"><button type="button" class="btn-text" data-act="go-today">Back to today</button></div>`;
    }
    return;
  }
  const pending = C.pendingCheckins(S.days, TZ, n);
  const cb = plan.find(b => !b.closed && b.s <= n.min && n.min < b.e), nx = plan.find(b => !b.closed && b.s > n.min), run = findRunning();
  let h = `<div class="card-h"><h2 id="now-h">Now</h2><span class="aside num">${fmtT(n.min)}</span></div>`;
  if (pending.length) h += checkinBox(pending[pending.length - 1], pending.length - 1);
  if (cb) {
    const c = cat(cb.c), done = (n.min - cb.s) / (cb.e - cb.s);
    h += `<div class="now-row"><span class="dot" style="background:${c.color}"></span><div style="min-width:0"><div class="now-title">${esc(nameOf(cb))}</div><div class="now-meta num">${fmtR(cb.s, cb.e)} · ${fmtD(cb.e - n.min)} left</div></div></div>`;
    if (cb.f) h += `<p class="label" style="margin:10px 0 0">First step: <span style="color:var(--text)">${esc(cb.f)}</span></p>`;
    h += `<div class="bar"><i style="width:${(done * 100).toFixed(1)}%;background:${c.color}"></i></div><div class="bar-ends num"><span>${fmtT(cb.s)}</span><span>${fmtT(cb.e)}</span></div>`;
  } else {
    h += `<div class="now-title" style="color:var(--muted)">Free time</div><div class="now-meta">${nx ? 'Until ' + fmtT(nx.s) + ' · ' + fmtD(nx.s - n.min) : 'Nothing else planned today'}</div>`;
  }
  h += `<div class="row-actions" style="margin-top:12px"><button type="button" class="btn-ghost" data-act="plan-day">Plan my day</button><button type="button" class="btn-ghost" data-act="plan-week">Plan my week</button></div>`;
  h += '<div class="sect">';
  if (run) {
    const since = run.b.s + (run.k === t ? 0 : -MIN), sec = (n.min - since) * 60;
    if (run.b.c === 'sleep') h += `<div class="timer-live"><span class="pulse"></span><div style="flex:1"><div class="label">Asleep since ${fmtT(run.b.s)}</div><div class="t" id="timer-t">${fmtClock(sec)}</div></div><button type="button" class="btn-primary" data-act="awake">I'm awake</button></div>`;
    else h += `<div class="timer-live"><span class="pulse"></span><div style="flex:1;min-width:0"><div class="label">Logging since ${fmtT(run.b.s)}</div><div class="t" id="timer-t">${esc(nameOf(run.b))} · ${fmtClock(sec)}</div></div><button type="button" class="btn-primary" data-act="stop-timer">Stop</button></div>`;
  } else {
    h += `<div class="label">Log what you're doing now</div>${catChips('data-start', cb ? cb.c : null)}`;
  }
  if (!run || run.b.c !== 'sleep') h += `<div class="row-actions"><button type="button" class="btn-ghost" data-act="sleep">Going to sleep</button>${n.min >= 1020 ? '<button type="button" class="btn-ghost" data-act="shutdown">Close the day</button>' : ''}</div>`;
  h += '</div>';
  if (nx) h += `<div class="next"><span class="dot" style="background:${cat(nx.c).color};width:8px;height:8px"></span><span>Next <b>${esc(nameOf(nx))}</b> at ${fmtT(nx.s)}</span></div>`;
  el.innerHTML = h;
}
function renderAgenda() {
  const el = $('agenda-card'), k = S.sel, t = todayKey(), n = now();
  if (!S.settings) { el.innerHTML = '<div class="card-h"><h2 id="agenda-h">Plan</h2></div>'; return; }
  const plan = vis(k, 'plan'), planned = plan.filter(b => !b.closed).reduce((s, b) => s + b.e - b.s, 0), mk = C.marketDay(k);
  let h = `<div class="card-h"><h2 id="agenda-h">Plan</h2><span class="aside num">${plan.length} blocks · ${fmtD(planned)}</span></div>
    <form class="qa" id="qa-form" autocomplete="off"><input id="qa-input" type="text" placeholder="Add a block: gym 6–7:30pm" aria-label="Quick add a block"><button class="btn-ghost" type="submit">Add</button></form>`;
  if (!plan.length) {
    h += `<div class="empty"><span>No blocks for ${relLabel(k) ? relLabel(k).toLowerCase() : longDate(k)}. Drag around the outer ring, type one above, or start from a template.</span>${(S.settings.templates || []).length ? `<div class="chips">${S.settings.templates.map(p => `<button type="button" class="chip" data-tpl="${p.id}">${esc(p.name)}</button>`).join('')}</div>` : ''}</div>`;
  } else {
    h += '<ul class="ag">'; let cur = 0; const rows = [];
    for (const b of plan) { if (b.s - cur >= 15) rows.push({ free: true, s: cur, e: b.s }); rows.push(b); cur = Math.max(cur, b.e); }
    if (MIN - cur >= 15) rows.push({ free: true, s: cur, e: MIN });
    for (const r of rows) {
      if (r.free) { h += `<li><div class="ag-row free"><span class="dot"></span><div style="min-width:0"><div class="t">Free</div></div><div class="r num">${fmtD(r.e - r.s)}<small>${fmtR(r.s, r.e)}</small></div></div></li>`; continue; }
      const c = cat(r.c), isNow = k === t && r.s <= n.min && n.min < r.e && !r.closed, ck = r.k || [], dn = ck.filter(x => x.d).length;
      const sub = [r.closed ? r.market.label : '', r.ny && !r.closed ? 'Follows New York time' : '', r.spill ? 'From yesterday' : '', r.cutEnd ? 'Ends ' + fmtT(r.fullE) + ' tomorrow' : '', (r.t && r.t !== c.name) ? c.name : '', ck.length ? dn + '/' + ck.length + ' done' : '', r.f ? 'First step: ' + r.f : '', r.skipped ? "Didn't happen" : ''].filter(Boolean).join(' · ');
      const range = r.spill ? fmtR(r.fullS - MIN, r.e) : r.cutEnd ? fmtR(r.s, r.fullE) : fmtR(r.s, r.e);
      h += `<li><button type="button" class="ag-row${r.closed ? ' closed' : ''}" data-edit="${r.id}" data-src="${r.srcKey}"><span class="dot" style="background:${c.color}"></span><div style="min-width:0"><div class="t">${esc(nameOf(r))}${r.top ? '<span class="tag soft">Top 3</span>' : ''}${isNow ? '<span class="tag now">now</span>' : ''}</div><div class="s">${esc(sub)}</div></div><div class="r num">${fmtD((r.cutEnd ? r.fullE : r.e) - (r.spill ? r.fullS - MIN : r.s))}<small>${range}</small></div></button></li>`;
    }
    h += '</ul>';
  }
  h += `<div class="ag-foot"><button type="button" class="btn-text" data-act="add-block">+ Add a block</button>${plan.length ? '<button type="button" class="btn-text" data-act="save-tpl">Save day as template</button>' : ''}</div>`;
  el.innerHTML = h;
}
const gripSVG = '<svg viewBox="0 0 14 14" fill="currentColor"><circle cx="4" cy="3" r="1.3"/><circle cx="10" cy="3" r="1.3"/><circle cx="4" cy="7" r="1.3"/><circle cx="10" cy="7" r="1.3"/><circle cx="4" cy="11" r="1.3"/><circle cx="10" cy="11" r="1.3"/></svg>';
function renderInbox() {
  const el = $('inbox-card'); if (!S.settings) { el.innerHTML = ''; return; }
  const items = (S.inbox.items || []).filter(i => !i.done), t = todayKey();
  let h = `<div class="card-h"><h2 id="inbox-h">Inbox</h2><span class="aside">${items.length ? items.length + ' open' : ''}</span></div>
    <form class="qa" id="ib-form" autocomplete="off"><input id="ib-input" type="text" placeholder="Capture a task, e.g. review trades 30m" aria-label="Add a task to the inbox"><button class="btn-ghost" type="submit">Add</button></form>`;
  if (!items.length) h += `<p class="note">Tasks without a time live here. Drag one onto the dial to give it a time.</p>`;
  else {
    h += '<ul class="ib">';
    for (const it of items) {
      const due = it.due ? (it.due === t ? 'Due today' : it.due === addDays(t, 1) ? 'Tomorrow' : it.due < t ? 'Was due ' + shortDate(it.due) : shortDate(it.due)) : '';
      const sub = [it.c ? cat(it.c).name : '', fmtD(it.dur || 60), due].filter(Boolean).join(' · ');
      h += `<li><button type="button" class="handle" data-grip="${it.id}" aria-label="Drag ${esc(it.t)} onto the dial">${gripSVG}</button><button type="button" class="it" data-item="${it.id}"><div class="t">${esc(it.t)}</div><div class="s">${esc(sub)}</div></button><button type="button" class="btn-text" data-sched="${it.id}">Schedule</button></li>`;
    }
    h += '</ul>';
  }
  el.innerHTML = h;
}
function rangeKeys() {
  if (S.reviewRange === 'week') { const m = C.mondayOf(S.sel); return Array.from({ length: 7 }, (_, i) => addDays(m, i)); }
  const [y, m] = dateParts(S.view === 'month' && S.monthAnchor ? S.monthAnchor : S.sel); const n = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Array.from({ length: n }, (_, i) => C.keyFromParts(y, m, i + 1));
}
function renderReview(elId, hId) {
  const el = $(elId); if (!S.settings) { el.innerHTML = ''; return; }
  const keys = rangeKeys(), n = now(), t = n.key, agg = {};
  let done = 0, assumed = 0, missed = 0;
  for (const k of keys) {
    const tt = C.dayTotals(S.days, k, TZ, n);
    for (const c in tt) { const a = agg[c] || (agg[c] = { plan: 0, done: 0, assumed: 0 }); a.plan += tt[c].plan; a.done += tt[c].done; a.assumed += tt[c].assumed; done += tt[c].done; assumed += tt[c].assumed; }
    if (k <= t) for (const b of vis(k, 'plan')) if (b.skipped && !b.spill) missed += b.e - b.s;
  }
  const order = cats().map(c => c.id).concat(Object.keys(agg).filter(id => !cats().find(c => c.id === id))).filter(id => agg[id] && (agg[id].plan || agg[id].done || agg[id].assumed));
  const max = Math.max(1, ...order.map(id => Math.max(agg[id].plan, agg[id].done + agg[id].assumed)));
  const [y0, m0, d0] = dateParts(keys[0]);
  const label = S.reviewRange === 'week' ? (C.mondayOf(S.sel) === C.mondayOf(t) ? 'This week' : 'Week of ' + MON[m0 - 1].slice(0, 3) + ' ' + d0) : MON[m0 - 1] + ' ' + y0;
  let h = `<div class="card-h" style="align-items:center"><h2 id="${hId}">${label}</h2><div class="seg" style="margin-left:auto" role="group" aria-label="Review range"><button type="button" data-range="week" aria-pressed="${S.reviewRange === 'week'}">Week</button><button type="button" data-range="month" aria-pressed="${S.reviewRange === 'month'}">Month</button></div></div>`;
  if (!order.length) { el.innerHTML = h + `<div class="empty">Nothing planned or logged in this ${S.reviewRange} yet. Totals per category appear here as the days fill.</div>`; return; }
  h += `<p class="finding"><b class="num" style="font-weight:600">${fmtD(done)}</b> confirmed · <span class="num">${fmtD(assumed)} assumed${missed ? ' · ' + fmtD(missed) + " didn't happen" : ''}</span>${assumed > done ? '<br><span>Check in after each block so the assumed time becomes real numbers.</span>' : ''}</p><div class="rv">`;
  for (const id of order) {
    const c = cat(id), a = agg[id], pct = v => (v / max * 100).toFixed(2);
    h += `<div class="rv-row"><div class="rv-top"><span class="rv-name"><span class="dot" style="background:${c.color};width:8px;height:8px"></span>${esc(c.name)}</span><span class="rv-val num"><b>${fmtD(a.done)}</b> done${a.assumed ? ' · ' + fmtD(a.assumed) + ' assumed' : ''} · ${fmtD(a.plan)} planned</span></div>
      <div class="rv-track"><span class="pl" style="width:${pct(a.plan)}%"></span><span style="left:0;width:${pct(a.done)}%;background:${c.color}"></span><span style="left:${pct(a.done)}%;width:${pct(a.assumed)}%;background:${c.color};opacity:.4"></span>${a.plan ? `<span class="tk" style="left:calc(${pct(a.plan)}% - 1px)"></span>` : ''}</div></div>`;
  }
  el.innerHTML = h + `</div><p class="rv-note">Solid: confirmed. Faded: assumed from your plan. Tick: planned for the whole ${S.reviewRange}. A missed block costs nothing; each day starts clean.</p>`;
}
function renderMonth() {
  const el = $('month-card'), [y, m] = dateParts(S.monthAnchor || S.sel), t = todayKey();
  const first = C.keyFromParts(y, m, 1), start = addDays(first, -((C.weekday(first) + 6) % 7));
  let h = `<div class="month-head"><h1 id="month-title">${MON[m - 1]} ${y}</h1><div class="nav"><button type="button" class="icon-btn" data-act="month-prev" aria-label="Previous month">${chev('l')}</button><button type="button" class="icon-btn" data-act="month-next" aria-label="Next month">${chev('r')}</button></div></div><div class="mgrid">`;
  h += ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'].map(w => `<div class="wk">${w}</div>`).join('');
  for (let i = 0; i < 42; i++) {
    const k = addDays(start, i), [, mm, dd] = dateParts(k); if (i >= 35 && mm !== m) break;
    h += `<button type="button" class="mcell${mm !== m ? ' out' : ''}${k === t ? ' is-today' : ''}" data-day="${k}" aria-label="${longDate(k)}"><span class="n">${dd}</span>${miniSVG(k)}</button>`;
  }
  el.innerHTML = h + '</div>';
}
function render() {
  if (mode === 'cloud' && !uid) return;
  const t = todayKey();
  $('day-view').hidden = S.view !== 'day'; $('week').hidden = S.view !== 'day'; $('month-view').hidden = S.view !== 'month'; $('life-view').hidden = S.view !== 'life';
  $('nav-day').setAttribute('aria-pressed', S.view === 'day'); $('nav-month').setAttribute('aria-pressed', S.view === 'month'); $('nav-life').setAttribute('aria-pressed', S.view === 'life');
  if (S.view === 'life') { renderLife(); return; }
  if (S.view === 'month') { renderMonth(); renderReview('review-card-m', 'review-h-m'); return; }
  const mk = C.marketDay(S.sel);
  $('day-title').textContent = longDate(S.sel);
  { const t0 = todayKey(), pb = $('plan-bar'); if (pb) { pb.hidden = S.sel < t0; $('plan-day-btn').textContent = S.sel === t0 ? 'Plan today' : S.sel === addDays(t0, 1) ? 'Plan tomorrow' : 'Plan ' + shortDate(S.sel); } }
  const tr = S.settings && S.settings.trader, ses = tr && tr.on ? C.sessionLocal(S.sel, tr, TZ) : null;
  $('day-rel').textContent = [relLabel(S.sel), mk.status === 'closed' || mk.status === 'early' ? mk.label : '', ses && !ses.closed ? 'NY open ' + fmtT(ses.open) : ''].filter(Boolean).join(' · ');
  $('go-today').hidden = S.sel === t;
  renderWeek(); renderDial(); renderNow(); renderFocus(); renderAgenda(); renderInbox(); renderReview('review-card', 'review-h');
}

/* ---------- the dial: select, drag handles, move, draw ----------
   Mouse: drag on empty ring draws; drag a block moves it; drag its round handles resizes; click selects.
   Touch: tap a block to select it (handles + a control bar appear); drag the handles or the selected block;
   press and hold the ring to draw, or hold a block to pick it up. Everything else scrolls the page. */
function svgPoint(ev) { const p = dialEl.createSVGPoint(); p.x = ev.clientX; p.y = ev.clientY; const q = p.matrixTransform(dialEl.getScreenCTM().inverse()); const dx = q.x - CX, dy = q.y - CX; let a = Math.atan2(dx, -dy); if (a < 0) a += Math.PI * 2; return { x: q.x, y: q.y, r: Math.hypot(dx, dy), m: a / (Math.PI * 2) * MIN }; }
function buzz() { try { navigator.vibrate && navigator.vibrate(6); } catch (_) {} }
function neighbours(k, ring, block) {
  const list = occ(k, ring, block.id);
  const lo = list.filter(x => x.e <= block.s).reduce((s, x) => Math.max(s, x.e), 0);
  const hi = list.filter(x => x.s >= block.e).reduce((s, x) => Math.min(s, x.s), MIN);
  return [Math.max(0, lo), Math.min(MIN, hi)];
}
const ringR = ring => ring === 'plan' ? R_PLAN : R_ACT;
function findVis(ring, id) { return (ring === 'plan' ? vis(S.sel, 'plan') : eff(S.sel)).find(b => b.id === id && !(ring === 'actual' && b.carried)) || null; }
// Which edges of a visible block can be changed on the dial (a block crossing midnight keeps its far edge).
function editEdges(ring, b) {
  if (!b || b.closed || b.running || (ring === 'actual' && b.carried)) return null;
  return { s: !b.spill, e: !b.cutEnd, move: !b.spill && !b.cutEnd };
}
const actualLimit = () => S.sel === todayKey() ? Math.floor(now().min) : S.sel < todayKey() ? MIN : 0;
function hitTest(pt, touch) {
  const tol = touch ? 46 : 24;
  for (const tgt of [S.selected, touch ? null : S.hover]) {
    if (!tgt) continue;
    const vb = findVis(tgt.ring, tgt.id), ed = editEdges(tgt.ring, vb); if (!ed) continue;
    const rr = ringR(tgt.ring), d = (m) => { const [x, y] = P(rr, m); return Math.hypot(pt.x - x, pt.y - y); };
    const ds = ed.s ? d(vb.s) : Infinity, de = ed.e ? d(vb.e) : Infinity;
    // Inside the block, only its outer 30% counts as a handle, so the middle stays grabbable for moving.
    const inside = Math.abs(pt.r - rr) <= (tgt.ring === 'plan' ? W_PLAN : W_ACT) / 2 + 6 && pt.m > vb.s && pt.m < vb.e;
    const zone = inside ? Math.max(10, Math.min(tol, arcLen(rr, vb.s, vb.e) * 0.3)) : tol;
    if (Math.min(ds, de) <= zone) return { type: 'resize', ring: tgt.ring, block: vb, edge: ds <= de ? 's' : 'e' };
  }
  let ring = null;
  if (pt.r >= 196 && pt.r <= 270) ring = 'plan'; else if (pt.r >= 154 && pt.r < 196) ring = 'actual'; else return { type: 'none' };
  const list = ring === 'plan' ? vis(S.sel, 'plan') : eff(S.sel), hit = list.find(b => b.s <= pt.m && pt.m < b.e);
  if (!hit) return { type: 'empty', ring };
  const sel = S.selected && S.selected.ring === ring && S.selected.id === hit.id && !(ring === 'actual' && hit.carried);
  return { type: sel ? 'selected' : 'block', ring, block: hit };
}
function select(ring, b) {
  const was = S.selected && S.selected.id;
  S.selected = { ring, id: b.id }; S.hover = null; renderDial();
  if (was !== b.id && mqPhone.matches) setTimeout(() => { const el = $('selbar'); if (!el || el.hidden) return; const r = el.getBoundingClientRect(); if (r.bottom > innerHeight - 8) window.scrollBy({ top: r.bottom - innerHeight + 16, behavior: 'smooth' }); }, 30);
}
function deselect() { if (!S.selected) return; S.selected = null; renderDial(); }
function tapBlock(h) {
  const ed = editEdges(h.ring, h.block);
  if (!ed || h.type === 'selected') { openEditor(h.ring, h.block); return; }
  select(h.ring, h.block);
}
function beginDrag(mode, h, pt, extra = {}) {
  const k = S.sel, n = now(), ring = h.ring, limit = ring === 'actual' ? (k === n.key ? n.min : k < n.key ? MIN : 0) : MIN;
  if (mode === 'draw') {
    if (ring === 'actual' && k > n.key) { toast('The inner ring fills in as the day happens'); return false; }
    const gap = C.freeGap(occ(k, ring), pt.m); if (!gap) return false;
    const lo = Math.max(0, gap[0]), hi = Math.min(MIN, gap[1], limit);
    if (hi - lo < 15) { if (ring === 'actual' && pt.m > limit) toast('You can only log time that has passed'); return false; }
    const anchor = Math.min(Math.max(snap(pt.m), lo), hi);
    S.drag = { mode, ring, anchor, lo, hi, a: anchor, b: anchor, last: pt.m, acc: 0, ...extra };
    if (extra.minLen) { S.drag.a = Math.min(anchor, hi - 15); S.drag.b = S.drag.a + 15; }
  } else {
    S.drag = { mode, ring, block: h.block, edge: h.edge, a: h.block.s, b: h.block.e, last: pt.m, acc: 0, limit, bounds: neighbours(k, ring, h.block), ...extra };
  }
  return true;
}
function moveDrag(pt) {
  const D = S.drag; if (!D) return;
  let dm = pt.m - D.last; if (dm > 720) dm -= MIN; if (dm < -720) dm += MIN; D.acc += dm; D.last = pt.m;
  let a = D.a, b = D.b;
  if (D.mode === 'draw') {
    const cur = D.anchor + D.acc; a = Math.max(D.lo, snap(Math.min(D.anchor, cur))); b = Math.min(D.hi, snap(Math.max(D.anchor, cur)));
    if (D.minLen && b - a < 15) { if (a + 15 <= D.hi) b = a + 15; else a = b - 15; }
  } else if (D.mode === 'move') {
    const dur = D.block.e - D.block.s, [lo, hi0] = D.bounds, hi = Math.min(hi0, D.limit);
    a = Math.min(Math.max(lo, D.block.s + Math.round(D.acc / 15) * 15), hi - dur); b = a + dur;
    if (a < lo) return;
  } else if (D.mode === 'resize') {
    const [lo, hi] = D.bounds;
    if (D.edge === 's') a = Math.min(D.block.e - 15, Math.max(lo, snap(D.block.s + D.acc)));
    else b = Math.max(D.block.s + 15, Math.min(hi, D.limit, snap(D.block.e + D.acc)));
  } else return;
  if (a !== D.a || b !== D.b) { buzz(); D.a = a; D.b = b; renderDial(); }
}
// Write new visible start/end back to the stored block (handles New York time and blocks crossing midnight).
function commitTimes(ring, vb, a, b, checkpointIt, msg) {
  const src = vb.srcKey || S.sel, shift = vb.spill ? MIN : 0;
  const apply = () => {
    const raw = ensureDay(src)[ring].find(x => x.id === vb.id); if (!raw) return;
    const ns = vb.spill ? null : a + shift, ne = vb.cutEnd ? null : b + shift;
    if (raw.ny) { if (ns != null) raw.s = C.localToNy(src, ns, TZ); if (ne != null) raw.e = C.localToNy(src, ne, TZ); }
    else { if (ns != null) raw.s = ns; if (ne != null && raw.e != null) raw.e = ne; }
    if (checkpointIt) logIt(src, 'moved', raw, { s: a + shift, e: b + shift });
  };
  if (checkpointIt) change(['d-' + src], apply, msg); else { apply(); saveDay(src); render(); }
}
function finishDrag(cancel) {
  const D = S.drag; if (!D) return; S.drag = null;
  if (cancel || D.mode === 'press') { renderDial(); return; }
  if (D.mode === 'move' || D.mode === 'resize') {
    S.selected = { ring: D.ring, id: D.block.id };
    if (D.a === D.block.s && D.b === D.block.e) { renderDial(); return; }
    commitTimes(D.ring, D.block, D.a, D.b, true, (D.mode === 'move' ? 'Moved ' : 'Changed ') + nameOf(D.block) + ' to ' + fmtR(D.a, D.b));
    return;
  }
  if (D.b - D.a < 15) { renderDial(); if (!D.minLen) toast('Drag along the ring to draw a block'); return; }
  S.selected = null; openNewBlock(D.ring, D.a, D.b);
}

/* mouse and pen */
dialEl.addEventListener('pointerdown', ev => {
  if (ev.pointerType === 'touch' || !S.settings || ev.button > 0) return;
  const pt = svgPoint(ev), h = hitTest(pt, false);
  if (h.type === 'none') { deselect(); return; }
  let ok = false;
  if (h.type === 'resize') ok = beginDrag('resize', h, pt);
  else if (h.type === 'block' || h.type === 'selected') ok = beginDrag('press', h, pt, { hit: h, x: ev.clientX, y: ev.clientY });
  else ok = beginDrag('draw', h, pt);
  if (!ok) return;
  dialEl.setPointerCapture(ev.pointerId); ev.preventDefault();
});
dialEl.addEventListener('pointermove', ev => {
  if (ev.pointerType === 'touch') return;
  const pt = svgPoint(ev), D = S.drag;
  if (!D) {
    const h = hitTest(pt, false), ed = h.block && editEdges(h.ring, h.block);
    dialEl.style.cursor = h.type === 'resize' ? 'ew-resize' : (h.type === 'block' || h.type === 'selected') ? (ed && ed.move ? 'grab' : 'pointer') : h.type === 'empty' ? 'crosshair' : '';
    const hv = (h.type === 'block' || h.type === 'selected' || h.type === 'resize') && ed ? { ring: h.ring, id: h.block.id } : (h.type === 'resize' ? S.hover : null);
    if ((hv && hv.id) !== (S.hover && S.hover.id)) { S.hover = hv; renderDial(); }
    return;
  }
  if (D.mode === 'press') {
    if (Math.hypot(ev.clientX - D.x, ev.clientY - D.y) < 6) { D.last = pt.m; return; }
    const ed = editEdges(D.ring, D.block); if (!ed || !ed.move) return;
    D.mode = 'move'; S.selected = { ring: D.ring, id: D.block.id }; dialEl.style.cursor = 'grabbing';
  }
  moveDrag(pt);
});
dialEl.addEventListener('pointerup', ev => {
  if (ev.pointerType === 'touch') return;
  const D = S.drag; try { dialEl.releasePointerCapture(ev.pointerId); } catch (_) {}
  if (D && D.mode === 'press') { S.drag = null; tapBlock(D.hit); return; }
  finishDrag(false);
});
dialEl.addEventListener('pointercancel', ev => { if (ev.pointerType !== 'touch') finishDrag(true); });
dialEl.addEventListener('pointerleave', ev => { if (ev.pointerType !== 'touch' && !S.drag && S.hover) { S.hover = null; renderDial(); } });

/* touch: page scrolls unless the gesture is on the selected block, its handles, or a press-and-hold */
let T = null;
const touchById = (list, id) => { for (const t of list) if (t.identifier === id) return t; return null; };
dialEl.addEventListener('touchstart', ev => {
  if (!S.settings) return;
  if (ev.touches.length > 1) { if (T) { clearTimeout(T.timer); if (T.active) finishDrag(true); T = null; } return; }
  const t = ev.changedTouches[0], pt = svgPoint(t), h = hitTest(pt, true);
  T = { id: t.identifier, x0: t.clientX, y0: t.clientY, t0: Date.now(), h, pt, active: false, moved: false };
  if (h.type === 'resize' || (h.type === 'selected' && editEdges(h.ring, h.block)?.move)) {
    ev.preventDefault();
    if (beginDrag(h.type === 'resize' ? 'resize' : 'move', h, pt)) { T.active = true; T.dragged = false; renderDial(); }
    return;
  }
  if (h.type === 'block' || h.type === 'empty') {
    T.timer = setTimeout(() => {
      if (!T || T.moved) return;
      if (h.type === 'empty') { if (beginDrag('draw', h, pt, { minLen: true })) { T.active = true; S.selected = null; buzz(); renderDial(); } }
      else { const ed = editEdges(h.ring, h.block); if (!ed) return; select(h.ring, h.block); if (ed.move && beginDrag('move', h, pt)) { T.active = true; buzz(); renderDial(); } }
    }, 320);
  }
}, { passive: false });
dialEl.addEventListener('touchmove', ev => {
  if (!T) return; const t = touchById(ev.changedTouches, T.id); if (!t) return;
  if (T.active) { ev.preventDefault(); T.dragged = true; moveDrag(svgPoint(t)); return; }
  if (Math.hypot(t.clientX - T.x0, t.clientY - T.y0) > 10) { T.moved = true; clearTimeout(T.timer); }
}, { passive: false });
dialEl.addEventListener('touchend', ev => {
  if (!T) return; const t = touchById(ev.changedTouches, T.id); if (!t) return;
  const g = T; T = null; clearTimeout(g.timer);
  if (g.active) {
    ev.preventDefault();
    // a tap on the selected block (no drag) opens its details
    if (!g.dragged && g.h.type === 'selected' && Date.now() - g.t0 < 320) { S.drag = null; openEditor(g.h.ring, g.h.block); return; }
    finishDrag(false); return;
  }
  if (g.moved || Date.now() - g.t0 > 600) return;
  ev.preventDefault();
  if (g.h.type === 'block' || g.h.type === 'selected') tapBlock(g.h); else deselect();
}, { passive: false });
dialEl.addEventListener('touchcancel', () => { if (!T) return; clearTimeout(T.timer); if (T.active) finishDrag(true); T = null; });

/* the control bar under the dial for the selected block */
function selState() {
  const tgt = S.selected; if (!tgt) return null;
  const vb = findVis(tgt.ring, tgt.id), ed = editEdges(tgt.ring, vb); if (!ed) return null;
  return { ring: tgt.ring, vb, ed };
}
function renderSelBar() {
  const el = $('selbar'); if (!el) return;
  const st = selState();
  if (!st || sheetOpen()) { el.hidden = true; el.innerHTML = ''; el.dataset.key = ''; return; }
  const { vb, ed, ring } = st, D = S.drag && S.drag.block && S.drag.block.id === vb.id ? S.drag : null;
  const a = D ? D.a : vb.s, b = D ? D.b : vb.e;
  const sTxt = vb.spill ? fmtT(vb.fullS) + ' (yesterday)' : fmtT(a), eTxt = vb.cutEnd ? fmtT(vb.fullE) + ' (next day)' : fmtT(b);
  const dur = (vb.cutEnd ? vb.fullE : vb.spill ? b + MIN : b) - (vb.spill ? vb.fullS : a);
  const durTxt = fmtD(dur) + (ring === 'actual' ? ' · what happened' : '');
  const key = [ring, vb.id, ed.s, ed.e, ed.move].join('|');
  el.hidden = false;
  // Same block as before: update the words only, so a finger holding + or − keeps its button.
  if (el.dataset.key === key) {
    el.querySelector('[data-t="name"]').textContent = nameOf(vb);
    el.querySelector('[data-t="dur"]').textContent = durTxt;
    el.querySelector('[data-t="s"]').textContent = sTxt;
    el.querySelector('[data-t="e"]').textContent = eTxt;
    el.querySelector('[data-t="dot"]').style.background = cat(vb.c).color;
    el.querySelector('[data-sb="undo"]').disabled = !undoStack.length;
    return;
  }
  el.dataset.key = key;
  const step = (kind, label, txt, can) => `<div class="sb-ctl"><span class="label">${label}</span>${can ? `<div class="stepper"><button type="button" data-nudge="${kind}" data-d="-15" aria-label="${label} 15 minutes earlier">−</button><span class="num" data-t="${kind}">${txt}</span><button type="button" data-nudge="${kind}" data-d="15" aria-label="${label} 15 minutes later">+</button></div>` : `<div class="stepper fixed"><span class="num" data-t="${kind}">${txt}</span></div>`}</div>`;
  const touchy = matchMedia('(pointer: coarse)').matches;
  el.innerHTML = `<div class="sb-head"><span class="dot" data-t="dot" style="background:${cat(vb.c).color}"></span><div class="sb-title"><b data-t="name">${esc(nameOf(vb))}</b><span class="num" data-t="dur">${durTxt}</span></div>
      <button type="button" class="btn-text" data-sb="undo"${undoStack.length ? '' : ' disabled'}>Undo</button><button type="button" class="btn-ghost" data-sb="edit">Details</button><button type="button" class="icon-btn" data-sb="close" aria-label="Done editing"><svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M5 5l10 10M15 5 5 15"/></svg></button></div>
    <div class="sb-ctls">${step('s', 'Start', sTxt, ed.s)}${step('e', 'End', eTxt, ed.e)}${ed.move ? `<div class="sb-ctl"><span class="label">Move</span><div class="stepper"><button type="button" data-nudge="m" data-d="-15" aria-label="Move 15 minutes earlier">‹</button><span>15 min</span><button type="button" data-nudge="m" data-d="15" aria-label="Move 15 minutes later">›</button></div></div>` : ''}</div>
    <p class="note">${!ed.move ? 'This block crosses midnight. Change its ' + (ed.s ? 'start' : 'end') + ' here, and its ' + (ed.s ? 'end on the next day' : 'start on the day before') + '.' : touchy ? 'Drag the round handles to change the time, or drag the block to move it. Hold + or − to keep going.' : 'Drag the round handles or the block. Arrow keys move it by 15 minutes; Shift + arrows change the end.'}</p>`;
}
// One 15-minute step from the control bar or the keyboard. Returns false when blocked.
function nudge(kind, delta, first) {
  const st = selState(); if (!st) return false;
  const { vb, ed, ring } = st, k = S.sel;
  if (!(kind === 'm' ? ed.move : ed[kind])) { if (first) toast(kind === 'm' ? 'A block that crosses midnight can\u2019t be moved here. Change its start or end instead.' : 'Change this end on the ' + (vb.spill ? 'day before' : 'next day') + '.'); return false; }
  const [lo, hi0] = neighbours(k, ring, vb), hi = ring === 'actual' ? Math.min(hi0, actualLimit()) : hi0;
  let a = vb.s, b = vb.e;
  if (kind === 's' && ed.s) a = Math.min(b - 15, Math.max(lo, a + delta));
  if (kind === 'e' && ed.e) b = Math.max(a + 15, Math.min(hi, b + delta));
  if (kind === 'm' && ed.move) { const dur = b - a; a = Math.min(Math.max(lo, a + delta), hi - dur); b = a + dur; if (a < lo) return false; }
  if (a === vb.s && b === vb.e) {
    if (first) {
      const shrinking = (kind === 's' && delta > 0) || (kind === 'e' && delta < 0);
      const later = delta > 0, list = occ(k, ring, vb.id);
      const nb = later ? list.filter(x => x.s >= vb.e).sort((p, q) => p.s - q.s)[0] : list.filter(x => x.e <= vb.s).sort((p, q) => q.e - p.e)[0];
      toast(shrinking ? 'A block is at least 15 minutes' : ring === 'actual' && later && hi === actualLimit() && actualLimit() < MIN ? 'You can only log time that has passed' : nb && (later ? nb.s === hi : nb.e === lo) ? 'It touches ' + (nb.t || cat(nb.c).name) : later ? 'The day ends at midnight' : 'The day starts at midnight');
    }
    return false;
  }
  commitTimes(ring, vb, a, b, first, null);
  return true;
}
let repT = null;
const stopRepeat = () => { clearTimeout(repT); repT = null; };
document.addEventListener('pointerdown', ev => {
  const btn = ev.target.closest('[data-nudge]'); if (!btn) return;
  ev.preventDefault(); stopRepeat();
  const kind = btn.dataset.nudge, d = +btn.dataset.d;
  if (!nudge(kind, d, true)) return;
  let n = 0;
  btn.addEventListener('pointerup', stopRepeat, { once: true });
  btn.addEventListener('pointercancel', stopRepeat, { once: true });
  btn.addEventListener('pointerleave', stopRepeat, { once: true });
  repT = setTimeout(function tick() { if (!btn.isConnected || !nudge(kind, d, false)) { stopRepeat(); return; } repT = setTimeout(tick, n++ < 4 ? 170 : 90); }, 450);
});
['pointerup', 'pointercancel', 'blur'].forEach(t => (t === 'blur' ? window : document).addEventListener(t, stopRepeat));
$('selbar').addEventListener('click', ev => {
  const nb = ev.target.closest('[data-nudge]'); if (nb) { if (ev.detail === 0) nudge(nb.dataset.nudge, +nb.dataset.d, true); return; }
  const x = ev.target.closest('[data-sb]')?.dataset.sb; if (!x) return;
  if (x === 'close') deselect();
  if (x === 'undo') undo();
  if (x === 'edit') { const st = selState(); if (st) openEditor(st.ring, st.vb); }
});

/* ---------- inbox drag onto the dial ---------- */
let idrag = null;
document.addEventListener('pointerdown', ev => {
  const g = ev.target.closest('[data-grip]'); if (!g) return;
  const it = S.inbox.items.find(i => i.id === g.dataset.grip); if (!it) return;
  idrag = { it, id: ev.pointerId, moved: false, x: ev.clientX, y: ev.clientY, el: g };
  document.body.style.userSelect = 'none'; document.body.style.webkitUserSelect = 'none';
  g.setPointerCapture(ev.pointerId); ev.preventDefault();
});
document.addEventListener('pointermove', ev => {
  if (!idrag || ev.pointerId !== idrag.id) return;
  if (!idrag.moved && Math.hypot(ev.clientX - idrag.x, ev.clientY - idrag.y) < 6) return;
  idrag.moved = true;
  const gh = $('drag-ghost'); gh.hidden = false; gh.textContent = idrag.it.t; gh.style.left = ev.clientX + 'px'; gh.style.top = ev.clientY + 'px';
  const rect = dialEl.getBoundingClientRect(), inside = ev.clientX >= rect.left && ev.clientX <= rect.right && ev.clientY >= rect.top && ev.clientY <= rect.bottom;
  let next = null;
  if (inside && S.view === 'day') {
    const { r, m } = svgPoint(ev);
    if (r > 120 && r < 300) {
      const dur = idrag.it.dur || 60; let a = snap(m - dur / 2); a = Math.max(0, Math.min(MIN - dur, a));
      const ok = !C.clash(occ(S.sel, 'plan'), a, a + dur);
      next = { a, b: a + dur, ok, name: idrag.it.t };
    }
  }
  $('dial-wrap').classList.toggle('drop-hover', !!next);
  if (JSON.stringify(next) !== JSON.stringify(S.drop)) { S.drop = next; renderDial(); }
});
function endIdrag(ev, cancel) {
  if (!idrag || ev.pointerId !== idrag.id) return;
  const d = idrag; idrag = null; $('drag-ghost').hidden = true; document.body.style.userSelect = ''; document.body.style.webkitUserSelect = ''; $('dial-wrap').classList.remove('drop-hover');
  const drop = S.drop; S.drop = null;
  if (!d.moved) { renderDial(); openItem(d.it.id); return; }
  if (cancel || !drop) { renderDial(); return; }
  if (!drop.ok) { renderDial(); toast('That time is taken. Drop it on a free part of the outer ring.'); return; }
  const k = S.sel, blk = { id: newId(), s: drop.a, e: drop.b, c: d.it.c || S.settings.lastCat || 'study', t: d.it.t, k: d.it.k || undefined };
  change(['d-' + k, 'inbox'], () => { ensureDay(k).plan.push(blk); logIt(k, 'created', blk, { from: 'inbox' }); S.inbox.items = S.inbox.items.filter(i => i.id !== d.it.id); }, d.it.t + ' · ' + fmtR(drop.a, drop.b));
  ink(blk.id);
}
document.addEventListener('pointerup', ev => endIdrag(ev));
document.addEventListener('pointercancel', ev => endIdrag(ev, true));
function ink(id) { S.lastInk = id; renderDial(); setTimeout(() => { S.lastInk = null; }, 700); }

/* ---------- sheets ---------- */
const sheetRoot = $('sheet-root'); let lastFocus = null;
const sheetOpen = () => !!sheetRoot.innerHTML;
function openSheet(html, onMount) {
  lastFocus = document.activeElement;
  sheetRoot.innerHTML = `<div class="backdrop" data-close="1"><div class="sheet" role="dialog" aria-modal="true">${html}</div></div>`;
  const sh = sheetRoot.querySelector('.sheet'); onMount && onMount(sh);
  const f = sh.querySelector('[autofocus]') || sh.querySelector('button, input, select'); f && f.focus({ preventScroll: true });
  return sh;
}
function closeSheet() { sheetRoot.innerHTML = ''; S.selected = null; render(); if (lastFocus && lastFocus.isConnected) lastFocus.focus({ preventScroll: true }); }
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && sheetOpen()) { closeSheet(); return; }
  const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName);
  if (S.selected && !sheetOpen() && !typing && !e.metaKey && !e.ctrlKey && !e.altKey) {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); nudge(e.shiftKey ? 'e' : 'm', e.key === 'ArrowLeft' ? -15 : 15, true); return; }
    if (e.key === 'Escape') { deselect(); return; }
    if (e.key === 'Enter' && document.activeElement === document.body) { const st = selState(); if (st) { e.preventDefault(); openEditor(st.ring, st.vb); } return; }
  }
  if ((e.metaKey || e.ctrlKey) && e.key === 'z' && !e.shiftKey && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) { e.preventDefault(); undo(); }
});
sheetRoot.addEventListener('click', e => { if (e.target.dataset.close) closeSheet(); });
function timeOpts(sel, from, to, nextDayFrom = MIN) {
  let o = ''; const vals = []; for (let m = from; m <= to; m += 15) vals.push(m);
  if (sel != null && !vals.includes(sel) && sel >= from && sel <= to) { vals.push(sel); vals.sort((a, b) => a - b); }
  for (const m of vals) o += `<option value="${m}"${m === sel ? ' selected' : ''}>${fmtT(m)}${m >= nextDayFrom ? ' (next day)' : ''}</option>`;
  return o;
}

function openNewBlock(ring, a, b) {
  const last = S.settings.lastCat || 'study';
  S.selected = null; renderDial();
  openSheet(`<div><h3>${ring === 'plan' ? 'New block' : 'What happened?'}</h3><div class="sub num">${fmtR(a, b)} · ${fmtD(b - a)}</div></div>
    <div class="field"><span class="lab">Category</span>${catChips('data-pick', null, true)}</div>
    <div class="field"><label for="nb-title">Name (optional)</label><input id="nb-title" type="text" placeholder="e.g. Backtest gap fades"></div>
    <div class="sheet-foot"><button type="button" class="btn-text" data-x="cancel">Cancel</button><span class="grow"></span><span class="note">Tap a category to add</span></div>`, sh => {
    sh.addEventListener('click', e => { const p = e.target.closest('[data-pick]'); if (p) create(p.dataset.pick); if (e.target.closest('[data-x="cancel"]')) closeSheet(); });
    sh.querySelector('#nb-title').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); create(C.guessCat(e.target.value, cats()) || last); } });
  });
  function create(c) {
    const t = sheetRoot.querySelector('#nb-title')?.value.trim() || '', k = S.sel;
    if (C.clash(occ(k, ring), a, b)) { toast('That time is taken'); return; }
    const blk = { id: newId(), s: a, e: b, c, t: t || cat(c).name };
    sheetRoot.innerHTML = '';
    change(['d-' + k, 'settings'], () => { ensureDay(k)[ring].push(blk); logIt(k, 'created', blk, ring === 'actual' ? { to: 'actual' } : {}); S.settings.lastCat = c; }, 'Added ' + blk.t);
    ink(blk.id);
  }
}
function findPlanDay(planId, nearKey) {
  for (const k of [nearKey, addDays(nearKey, -1), addDays(nearKey, 1)]) if (S.days[k] && S.days[k].plan.some(b => b.id === planId)) return k;
  return null;
}
function openEditor(ring, vb) {
  const k = S.sel;
  // A carried segment becomes a real entry the moment you open it.
  if (ring === 'actual' && vb.carried) {
    const nb = { id: newId(), s: vb.s, e: vb.e, c: vb.c, t: vb.t, from: vb.from };
    checkpoint(['d-' + k]); ensureDay(k).actual.push(nb); saveDay(k);
    vb = { ...nb, srcKey: k, fullS: nb.s, fullE: nb.e };
  }
  const src = vb.srcKey || k, d = ensureDay(src), raw = d[ring].find(x => x.id === vb.id);
  if (!raw) { toast('That block no longer exists'); render(); return; }
  S.selected = { ring, id: raw.id }; renderDial();
  const running = raw.e == null, n = now();
  const s0 = vb.fullS ?? vb.s, e0 = running ? null : (vb.fullE ?? vb.e);
  const isPastBlock = !running && (src < n.key || (src === n.key && e0 <= n.min));
  const ck = (raw.k || []).map(x => ({ ...x }));
  const capEnd = ring === 'actual' ? Math.max(s0 + 15, minutesSince(src)) : s0 + MIN;
  const drawCk = () => { const box = sheetRoot.querySelector('#ck-list'); if (box) box.innerHTML = ck.map((x, i) => `<div class="ck-item${x.d ? ' done' : ''}"><input type="checkbox" id="ck-${i}" data-ck="${i}"${x.d ? ' checked' : ''}><span><label for="ck-${i}">${esc(x.x)}</label></span><button type="button" class="icon-btn" data-ckdel="${i}" aria-label="Remove item" style="width:28px;height:28px"><svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M5 5l10 10M15 5 5 15"/></svg></button></div>`).join(''); };
  const sub = (relLabel(src) || longDate(src)) + ' · ' + (running ? 'running since ' + fmtT(s0) : fmtR(s0, e0) + ' · ' + fmtD(e0 - s0));
  openSheet(`<div><h3>${ring === 'plan' ? 'Planned block' : 'What happened'}</h3><div class="sub num">${esc(sub)}${raw.ny ? ' · follows New York time' : ''}</div></div>
    <div class="field"><label for="ed-title">Name</label><input id="ed-title" type="text" value="${esc(raw.t || '')}"></div>
    <div class="field"><span class="lab">Category</span>${catChips('data-ecat', raw.c)}</div>
    <div class="two"><div class="field"><label for="ed-s">Starts</label><select id="ed-s">${timeOpts(s0, 0, MIN - 15)}</select></div>
      <div class="field"><label for="ed-e">Ends</label>${running ? '<button type="button" class="btn-primary" data-x="stop" style="height:40px">Stop now</button>' : `<select id="ed-e">${timeOpts(e0, s0 + 15, capEnd)}</select>`}</div></div>
    ${ring === 'plan' ? `<label class="switch"><span>Follow New York time<br><span class="note">Moves with US clock changes; for market sessions</span></span><input type="checkbox" id="ed-ny"${raw.ny ? ' checked' : ''}></label>
      <label class="switch"><span>One of the day's top 3</span><input type="checkbox" id="ed-top"${raw.top ? ' checked' : ''}></label>
      <div class="field"><label for="ed-first">First step</label><input id="ed-first" type="text" value="${esc(raw.f || '')}" placeholder="The very first action, e.g. open the chart and mark levels"></div>` : ''}
    <div class="field"><span class="lab">Checklist</span><div class="ck" id="ck-list"></div><div class="qa" style="margin:0"><input id="ck-new" type="text" placeholder="Add an item" aria-label="Add a checklist item"><button type="button" class="btn-ghost" data-x="ck-add">Add</button></div></div>
    ${isPastBlock ? `<div class="field"><span class="lab">How did it feel?</span><div class="chips" role="group" aria-label="How did it feel">${['Drained', 'Okay', 'Energised'].map(f => `<button type="button" class="chip" data-feel="${f.toLowerCase()}" aria-pressed="${raw.feel === f.toLowerCase()}">${f}</button>`).join('')}</div></div>` : ''}
    <div class="err" id="ed-err" hidden></div>
    <div class="sheet-foot"><button type="button" class="btn-text danger" data-x="del">${ring === 'actual' && raw.from ? "Didn't happen" : 'Delete'}</button><span class="grow"></span><button type="button" class="btn-text" data-x="cancel">Cancel</button><button type="button" class="btn-primary" data-x="save">Save</button></div>`, sh => {
    drawCk();
    let selCat = raw.c, feel = raw.feel || null;
    const err = m => { const e = sh.querySelector('#ed-err'); e.hidden = false; e.textContent = m; };
    const sSel = sh.querySelector('#ed-s'), eSel = sh.querySelector('#ed-e');
    sSel.addEventListener('change', () => { if (!eSel) return; const ns = +sSel.value, keep = Math.max(ns + 15, +eSel.value); eSel.innerHTML = timeOpts(Math.min(keep, ring === 'actual' ? Math.max(ns + 15, minutesSince(src)) : ns + MIN), ns + 15, ring === 'actual' ? Math.max(ns + 15, minutesSince(src)) : ns + MIN); });
    sh.addEventListener('click', e => {
      const c = e.target.closest('[data-ecat]'); if (c) { selCat = c.dataset.ecat; sh.querySelectorAll('[data-ecat]').forEach(x => x.setAttribute('aria-pressed', x === c)); return; }
      const f = e.target.closest('[data-feel]'); if (f) { feel = feel === f.dataset.feel ? null : f.dataset.feel; sh.querySelectorAll('[data-feel]').forEach(x => x.setAttribute('aria-pressed', x.dataset.feel === feel)); return; }
      const cd = e.target.closest('[data-ckdel]'); if (cd) { ck.splice(+cd.dataset.ckdel, 1); drawCk(); return; }
      const x = e.target.closest('[data-x]')?.dataset.x;
      if (x === 'ck-add') addItem();
      if (x === 'cancel') closeSheet();
      if (x === 'stop') { sheetRoot.innerHTML = ''; stopTimer(); }
      if (x === 'del') {
        sheetRoot.innerHTML = ''; S.selected = null;
        if (ring === 'plan') change(['d-' + src], () => { d.plan = d.plan.filter(b => b.id !== raw.id); logIt(src, 'deleted', raw); }, 'Deleted ' + nameOf(raw));
        else {
          const pk = raw.from ? findPlanDay(raw.from, src) : null;
          change(['d-' + src].concat(pk && pk !== src ? ['d-' + pk] : []), () => {
            d.actual = d.actual.filter(b => b.id !== raw.id);
            if (pk) { const pd = ensureDay(pk); if (!pd.skip.includes(raw.from)) pd.skip.push(raw.from); logIt(pk, 'skipped', { ...raw, id: raw.from }); }
            else logIt(src, 'deleted', raw, { to: 'actual' });
          }, raw.from ? 'Marked as not happened' : 'Deleted');
        }
      }
      if (x === 'save') {
        const ns = +sSel.value, ne = running ? null : +eSel.value;
        if (!running && ne <= ns) return err('The end has to be after the start.');
        const hit = C.clash(occ(src, ring, raw.id), ns, running ? ns + 1 : ne);
        if (hit) return err('That overlaps ' + (hit.t || 'another block') + '. Pick a free time.');
        const ny = ring === 'plan' && sh.querySelector('#ed-ny').checked;
        sheetRoot.innerHTML = ''; S.selected = null;
        const oldS = s0, oldE = e0, oldFeel = raw.feel || null;
        change(['d-' + src], () => {
          raw.t = sh.querySelector('#ed-title').value.trim() || cat(selCat).name; raw.c = selCat; raw.k = ck;
          if (ns !== oldS || (!running && ne !== oldE)) logIt(src, 'moved', raw, { s: ns, e: ne });
          if (feel && feel !== oldFeel) logIt(src, 'rated', raw, { feel });
          if (ny) { raw.ny = true; raw.s = C.localToNy(src, ns, TZ); raw.e = C.localToNy(src, ne, TZ); }
          else { delete raw.ny; raw.s = ns; if (!running) raw.e = ne; }
          if (ring === 'plan') { raw.f = sh.querySelector('#ed-first').value.trim(); raw.top = sh.querySelector('#ed-top').checked || undefined; }
          if (feel) raw.feel = feel; else delete raw.feel;
        }, 'Saved');
      }
    });
    sh.addEventListener('change', e => { const i = e.target.dataset.ck; if (i != null) { ck[+i].d = e.target.checked; drawCk(); } });
    sh.querySelector('#ck-new').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); addItem(); } });
    function addItem() { const inp = sh.querySelector('#ck-new'); const v = inp.value.trim(); if (!v) return; ck.push({ x: v, d: false }); inp.value = ''; drawCk(); inp.focus(); }
  });
}

/* ---------- check-ins ---------- */
function answerCheckin(k, id, ans) {
  const d = ensureDay(k), raw = d.plan.find(b => b.id === id); if (!raw) return;
  const b = C.resolvePlanBlock(k, raw, TZ), name = nameOf(b);
  if (ans === 'no') { change(['d-' + k], () => { if (!d.skip.includes(id)) d.skip.push(id); logIt(k, 'skipped', b); }, name + ": didn't happen"); return; }
  const segs = C.subtract([{ s: b.s, e: b.e }], occ(k, 'actual'));
  const made = segs.map(sg => ({ id: newId(), s: sg.s, e: sg.e, c: b.c, t: b.t, from: id }));
  if (!made.length) made.push({ id: newId(), s: b.s, e: b.s, c: b.c, t: b.t, from: id });
  const tp = ans === 'yes' && raw.task && projItems().find(p => p.id === raw.task.p), tk = tp && (tp.tasks || []).find(t => t.id === raw.task.id && !t.done);
  change(['d-' + k].concat(tk ? ['projects'] : []), () => { d.actual.push(...made); logIt(k, ans === 'yes' ? 'confirmed' : 'partly', b); if (tk) { tk.done = true; tk.doneAt = new Date().toISOString(); } }, ans === 'yes' ? name + ' confirmed' + (tk ? ' · ticked off in ' + tp.name : '') : null);
  if (ans === 'partly') { const m = made[0]; S.sel = k; openEditor('actual', { ...m, srcKey: k, fullS: m.s, fullE: m.e }); }
}
function openCheckins() {
  const draw = () => {
    const list = C.pendingCheckins(S.days, TZ, now());
    if (!list.length) { closeSheet(); toast('All checked in'); return; }
    sheetRoot.querySelector('#ci-list').innerHTML = list.map(p => `<div class="ci-row"><span class="dot" style="background:${cat(p.c).color}"></span><div style="min-width:0"><div class="t">${esc(nameOf(p))}</div><div class="s num">${p.srcKey === todayKey() ? 'Today' : 'Yesterday'} · ${fmtR(p.s, p.e)}</div></div><div class="seg-ans"><button type="button" class="yes" data-ci="yes" data-k="${p.srcKey}" data-id="${p.id}">Yes</button><button type="button" data-ci="partly" data-k="${p.srcKey}" data-id="${p.id}">Partly</button><button type="button" data-ci="no" data-k="${p.srcKey}" data-id="${p.id}">No</button></div></div>`).join('');
  };
  openSheet(`<div><h3>Check in</h3><div class="sub">Did these happen as planned?</div></div><div id="ci-list"></div><div class="sheet-foot"><button type="button" class="btn-text" data-x="all">All happened as planned</button><span class="grow"></span><button type="button" class="btn-primary" data-x="done">Done</button></div>`, sh => {
    draw();
    sh.addEventListener('click', e => {
      const x = e.target.closest('[data-x]')?.dataset.x;
      if (x === 'done') closeSheet();
      if (x === 'all') { for (const p of C.pendingCheckins(S.days, TZ, now())) answerCheckin(p.srcKey, p.id, 'yes'); draw(); }
      const b = e.target.closest('[data-ci]'); if (b) { e.stopPropagation(); if (b.dataset.ci === 'partly') { answerCheckin(b.dataset.k, b.dataset.id, 'partly'); return; } answerCheckin(b.dataset.k, b.dataset.id, b.dataset.ci); draw(); }
    });
  });
}

/* ---------- timers and sleep ---------- */
function startTimer(c) {
  const n = now(), k = n.key, nm = Math.floor(n.min), run = findRunning();
  const ids = ['d-' + k]; if (run && run.k !== k) ids.push('d-' + run.k);
  change(ids.concat('settings'), () => {
    if (run) run.b.e = Math.max(run.b.s + 1, Math.ceil(minutesSince(run.k)));
    const d = ensureDay(k);
    d.actual = d.actual.filter(b => b.s < nm).map(b => (b.e != null && b.e > nm ? { ...b, e: nm } : b));
    const nb = { id: newId(), s: nm, e: null, c, t: cat(c).name }; d.actual.push(nb); logIt(k, 'created', nb, { to: 'actual', from: 'timer' });
    S.settings.lastCat = c === 'sleep' ? S.settings.lastCat : c;
  }, c === 'sleep' ? 'Good night. Tap "I’m awake" when you get up.' : 'Logging ' + cat(c).name);
}
function stopTimer() {
  const run = findRunning(); if (!run) return;
  const e = Math.max(run.b.s + 1, Math.ceil(minutesSince(run.k)));
  change(['d-' + run.k], () => { run.b.e = e; }, nameOf(run.b) + ' · ' + fmtD(e - run.b.s) + ' logged');
  return run;
}

/* ---------- morning glance ---------- */
function maybeGlance(force) {
  if (!S.settings || sheetOpen() || S.view !== 'day') return;
  const n = now(), seen = (() => { try { return localStorage.getItem('meridian-glance'); } catch (_) { return null; } })();
  const run = findRunning();
  if (!force && (seen === n.key || n.min < 240 || n.min > 900 || (run && run.b.c === 'sleep'))) return;
  try { localStorage.setItem('meridian-glance', n.key); } catch (_) {}
  const k = n.key, plan = vis(k, 'plan').filter(b => !b.closed && b.c !== 'sleep');
  const first = plan.find(b => b.e > n.min), tops = plan.filter(b => b.top), due = S.inbox.items.filter(i => !i.done && i.due && i.due <= k);
  const yPending = C.pendingCheckins(S.days, TZ, n).filter(p => p.srcKey < k).length, mk = C.marketDay(k);
  openSheet(`<div><h3>${longDate(k)}</h3><div class="sub">${plan.length ? fmtD(plan.reduce((s, b) => s + b.e - b.s, 0)) + ' planned' : 'Nothing planned yet'}${mk.status !== 'open' && mk.status !== 'weekend' ? ' · ' + mk.label : ''}</div></div>
    ${first ? `<div class="glance-first"><span class="label">${first.s <= n.min ? 'Now' : 'First up at ' + fmtT(first.s)}</span><div class="big">${esc(nameOf(first))}</div><span class="label">${first.f ? 'First step: <span style="color:var(--text)">' + esc(first.f) + '</span>' : fmtR(first.s, first.e)}</span></div>` : '<div class="empty">No blocks yet today. Start from a template or draw on the dial.</div>'}
    ${(() => { const yb = S.days[addDays(k, -1)] && S.days[addDays(k, -1)].review && S.days[addDays(k, -1)].review.better; return yb && !/^nothing\.?$/i.test(yb) ? `<div class="field"><span class="lab">Last night you said this would make today better</span><p class="note" style="color:var(--text)">${esc(yb)}</p></div>` : ''; })()}
    ${tops.length ? `<div class="field"><span class="lab">What matters most today</span>${tops.map(b => `<div class="ci-row"><span class="dot" style="background:${cat(b.c).color}"></span><div><div class="t">${esc(nameOf(b))}</div><div class="s num">${fmtR(b.s, b.e)}${b.f ? ' · ' + esc(b.f) : ''}</div></div><span></span></div>`).join('')}</div>` : ''}
    ${due.length ? `<div class="field"><span class="lab">From your inbox, due today</span><p class="note" style="color:var(--text)">${due.map(i => esc(i.t)).join(' · ')}</p></div>` : ''}
    ${yPending ? `<button type="button" class="btn-ghost" data-x="ci" style="justify-self:start">${yPending} block${yPending > 1 ? 's' : ''} from yesterday to check in</button>` : ''}
    <div class="sheet-foot"><span class="grow"></span><button type="button" class="btn-primary" data-x="go" autofocus>Start the day</button></div>`, sh => {
    sh.addEventListener('click', e => { const x = e.target.closest('[data-x]')?.dataset.x; if (x === 'go') closeSheet(); if (x === 'ci') { sheetRoot.innerHTML = ''; openCheckins(); } });
  });
}

/* ---------- evening shutdown ---------- */
function openShutdown(step = 0) {
  const n = now(), today = n.min < 240 ? addDays(n.key, -1) : n.key, tmr = addDays(today, 1);
  const steps = ['Today', 'Reflect', 'Inbox', 'Tomorrow', 'Done'];
  const bar = `<div class="steps" aria-hidden="true">${steps.map((_, i) => `<i class="${i <= step ? 'on' : ''}"></i>`).join('')}</div>`;
  const foot = (nextLabel = 'Next') => `<div class="sheet-foot">${step ? '<button type="button" class="btn-text" data-x="back">Back</button>' : '<button type="button" class="btn-text" data-x="close">Not now</button>'}<span class="grow"></span><button type="button" class="btn-primary" data-x="next">${nextLabel}</button></div>`;
  let html = '';
  if (step === 0) {
    const pend = C.pendingCheckins(S.days, TZ, n).filter(p => p.srcKey <= today);
    const tt = C.dayTotals(S.days, today, TZ, n); let done = 0, assumed = 0; for (const c in tt) { done += tt[c].done; assumed += tt[c].assumed; }
    html = `${bar}<div><h3>How today went</h3><div class="sub num">${fmtD(done)} confirmed${assumed ? ' · ' + fmtD(assumed) + ' still assumed' : ''}</div></div>
      ${pend.length ? `<div>${pend.map(p => `<div class="ci-row"><span class="dot" style="background:${cat(p.c).color}"></span><div style="min-width:0"><div class="t">${esc(nameOf(p))}</div><div class="s num">${fmtR(p.s, p.e)}</div></div><div class="seg-ans"><button type="button" class="yes" data-ci="yes" data-k="${p.srcKey}" data-id="${p.id}">Yes</button><button type="button" data-ci="no" data-k="${p.srcKey}" data-id="${p.id}">No</button></div></div>`).join('')}</div><button type="button" class="btn-text" data-x="all" style="justify-self:start">All happened as planned</button>` : '<p class="note">Everything is checked in. Whatever happened today, tomorrow starts clean.</p>'}${foot()}`;
  } else if (step === 1) {
    const rv = (S.days[today] && S.days[today].review) || {}, prog = focusProgress(today);
    html = `${bar}<div><h3>Reflect</h3><div class="sub">Two quick questions. Short is fine, and blank is fine.</div></div>
      ${prog.length ? `<div class="field"><span class="lab">Moved forward</span>${prog.map(p => `<div class="focus-row"><span class="dot" style="background:${cat(p.cats && p.cats[0]).color}"></span><div><div class="t">${esc(p.name)}</div><div class="s note num">${p.today ? '+' + fmtD(p.today) + ' today · ' : ''}${fmtD(p.total)} so far</div></div></div>`).join('')}</div>` : ''}
      <div class="field"><label for="rv-learned">What did you learn today?</label><textarea id="rv-learned" class="answer" rows="2">${esc(rv.learned || '')}</textarea></div>
      <div class="field"><label for="rv-better">What would make tomorrow better?</label><textarea id="rv-better" class="answer" rows="2" placeholder="“Nothing” is a fine answer">${esc(rv.better || '')}</textarea></div>
      <div id="rv-ai">${reviewAIHtml(rv.ai)}</div>
      ${rv.ai ? '' : '<button type="button" class="btn-ghost" data-x="rv-ask" style="justify-self:start">Ask Meridian for a thought</button>'}
      <div class="err" id="rv-err" hidden></div>${foot()}`;
  } else if (step === 3) {
    const items = S.inbox.items.filter(i => !i.done);
    html = `${bar}<div><h3>Empty your head</h3><div class="sub">Give every open task a day, or let it go. Anything still on your mind goes in here too.</div></div>
      <form class="qa" id="sd-ib" autocomplete="off" style="margin:0"><input id="sd-ib-in" type="text" placeholder="Something on your mind…" aria-label="Add to inbox"><button class="btn-ghost" type="submit">Add</button></form>
      ${items.length ? `<div>${items.map(i => `<div class="ci-row" style="grid-template-columns:minmax(0,1fr) auto"><div style="min-width:0"><div class="t">${esc(i.t)}</div><div class="s">${i.due === tmr ? 'Tomorrow' : i.due ? 'Due ' + shortDate(i.due) : 'No day yet'}</div></div><div class="seg-ans"><button type="button" class="${i.due === tmr ? 'yes' : ''}" data-ib="tmr" data-id="${i.id}">Tomorrow</button><button type="button" data-ib="later" data-id="${i.id}">Later</button><button type="button" data-ib="done" data-id="${i.id}">Done</button><button type="button" data-ib="drop" data-id="${i.id}">Drop</button></div></div>`).join('')}</div>` : '<p class="note">Your inbox is empty.</p>'}${foot()}`;
  } else if (step === 3) {
    const plan = vis(tmr, 'plan').filter(b => !b.closed && !b.spill), tpls = S.settings.templates || [], mk = C.marketDay(tmr);
    const dueT = S.inbox.items.filter(i => !i.done && i.due === tmr);
    html = `${bar}<div><h3>${longDate(tmr)}</h3><div class="sub">${plan.length ? fmtD(plan.reduce((s, b) => s + b.e - b.s, 0)) + ' planned' : 'Nothing planned yet'}${mk.status !== 'open' ? ' · ' + mk.label : ''}</div></div>
      ${!plan.length && tpls.length ? `<div class="field"><span class="lab">Start from a template</span><div class="chips">${tpls.map(p => `<button type="button" class="chip" data-tplsd="${p.id}">${esc(p.name)}</button>`).join('')}</div></div>` : ''}
      ${dueT.length ? `<div class="field"><span class="lab">Due tomorrow from your inbox</span>${dueT.map(i => `<div class="ci-row" style="grid-template-columns:minmax(0,1fr) auto"><div class="t">${esc(i.t)} <span class="note">· ${fmtD(i.dur || 60)}</span></div><button type="button" class="btn-ghost" data-auto="${i.id}">Find a time</button></div>`).join('')}</div>` : ''}
      ${plan.length ? `<div class="field"><span class="lab">Pick up to 3 that matter most, and their first step</span>${plan.map(b => `<div class="ck-item" style="flex-wrap:wrap"><input type="checkbox" id="top-${b.id}" data-top="${b.id}"${b.top ? ' checked' : ''}><span><label for="top-${b.id}">${esc(nameOf(b))} <span class="note num">· ${fmtR(b.s, b.e)}</span></label></span>${b.top ? `<input type="text" data-first="${b.id}" value="${esc(b.f || '')}" placeholder="First step" aria-label="First step for ${esc(nameOf(b))}" style="flex-basis:100%;height:36px;border-radius:10px;border:1px solid #34312d;background:var(--face);padding:0 10px">` : ''}</div>`).join('')}</div>
        <button type="button" class="btn-text" data-x="open-tmr" style="justify-self:start">Open tomorrow on the dial</button>` : ''}${foot()}`;
  } else {
    const plan = vis(tmr, 'plan').filter(b => !b.closed && b.c !== 'sleep' && !b.spill), first = plan[0];
    html = `${bar}<div><h3>Day closed</h3><div class="sub">${first ? 'Tomorrow starts with ' + esc(nameOf(first)) + ' at ' + fmtT(first.s) + (first.f ? '. First step: ' + esc(first.f) : '') + '.' : 'Tomorrow is open.'}</div></div>
      <p class="note">Everything open now has a time or a place. You can let it go for tonight.</p>
      <div class="sheet-foot"><button type="button" class="btn-text" data-x="close">Done</button><span class="grow"></span><button type="button" class="btn-primary" data-x="sleep">Going to sleep</button></div>`;
  }
  openSheet(html, sh => {
    sh.addEventListener('click', async e => {
      saveFirsts(sh); saveReview(sh);
      const x = e.target.closest('[data-x]')?.dataset.x;
      if (x === 'next') { openShutdown(step + 1); return; }
      if (x === 'back') { saveFirsts(sh); openShutdown(step - 1); return; }
      if (x === 'close') { saveFirsts(sh); closeSheet(); return; }
      if (x === 'sleep') { sheetRoot.innerHTML = ''; startTimer('sleep'); return; }
      if (x === 'all') { for (const p of C.pendingCheckins(S.days, TZ, now()).filter(p => p.srcKey <= today)) answerCheckin(p.srcKey, p.id, 'yes'); openShutdown(0); return; }
      if (x === 'open-tmr') { saveFirsts(sh); sheetRoot.innerHTML = ''; S.sel = tmr; S.view = 'day'; render(); return; }
      if (x === 'rv-ask') { const b = e.target.closest('[data-x]'); b.disabled = true; b.textContent = 'Thinking…'; const a = await aiCall('POST', { purpose: 'review', review: reviewSummary(today, tmr) }); if (!sh.isConnected) return; if (a.ok && a.data) { change(['d-' + today], () => { ensureDay(today).review = { ...(ensureDay(today).review || {}), ai: { reflection: String(a.data.reflection || '').slice(0, 600), suggestions: (a.data.suggestions || []).slice(0, 3), model: a.model } }; }); openShutdown(1); } else { b.disabled = false; b.textContent = 'Ask Meridian for a thought'; const er = sh.querySelector('#rv-err'); er.hidden = false; er.textContent = AI_WHY[a.reason] || AI_WHY.error; } return; }
      if (x === 'rv-add') { addSuggestions(sh, tmr); openShutdown(1); return; }
      const ci = e.target.closest('[data-ci]'); if (ci) { answerCheckin(ci.dataset.k, ci.dataset.id, ci.dataset.ci); openShutdown(0); return; }
      const ib = e.target.closest('[data-ib]'); if (ib) {
        const it = S.inbox.items.find(i => i.id === ib.dataset.id); if (!it) return;
        checkpoint(['inbox']);
        if (ib.dataset.ib === 'tmr') it.due = tmr; if (ib.dataset.ib === 'later') delete it.due;
        if (ib.dataset.ib === 'done' || ib.dataset.ib === 'drop') S.inbox.items = S.inbox.items.filter(i => i.id !== it.id);
        save('inbox'); openShutdown(2); return;
      }
      const tp = e.target.closest('[data-tplsd]'); if (tp) { const p = S.settings.templates.find(t => t.id === tp.dataset.tplsd); checkpoint(['d-' + tmr]); applyTemplate(tmr, p); openShutdown(3); return; }
      const au = e.target.closest('[data-auto]'); if (au) { autoSchedule(au.dataset.auto, tmr); openShutdown(3); return; }
      const tc = e.target.closest('[data-top]'); if (tc) {
        const d = ensureDay(tmr), raw = d.plan.find(b => b.id === tc.dataset.top); if (!raw) return;
        if (tc.checked && d.plan.filter(b => b.top).length >= 3) { tc.checked = false; toast('Three is the limit. Untick one first.'); return; }
        saveFirsts(sh); raw.top = tc.checked || undefined; saveDay(tmr); openShutdown(3);
      }
    });
    const f = sh.querySelector('#sd-ib'); if (f) f.addEventListener('submit', e => { e.preventDefault(); const v = sh.querySelector('#sd-ib-in').value.trim(); if (!v) return; addInboxItem(v, tmr); openShutdown(2); });
  });
  function saveReview(sh) {
    const l = sh.querySelector('#rv-learned'), b = sh.querySelector('#rv-better'); if (!l) return;
    const d = ensureDay(today), old = d.review || {}, learned = l.value.trim().slice(0, 1000), better = b.value.trim().slice(0, 1000);
    if ((old.learned || '') === learned && (old.better || '') === better) return;
    d.review = { ...old, learned, better, at: new Date().toISOString() };
    if (!old.at && (learned || better)) logIt(today, 'reviewed', null);
    saveDay(today);
  }
  function saveFirsts(sh) {
    const inputs = sh.querySelectorAll('[data-first]'); if (!inputs.length) return;
    const d = ensureDay(tmr); let changed = false;
    inputs.forEach(inp => { const raw = d.plan.find(b => b.id === inp.dataset.first); if (raw && (raw.f || '') !== inp.value.trim()) { raw.f = inp.value.trim(); changed = true; } });
    if (changed) saveDay(tmr);
  }
}

/* ---------- daily review helpers ---------- */
// Focus projects with today's confirmed minutes and the total since the project started. Only grows.
function focusProgress(k) {
  const n = now();
  return ((S.projects && S.projects.items) || []).filter(p => p.focus && p.status !== 'paused').map(p => {
    const from = (p.createdAt || '').slice(0, 10) || k;
    return { ...p, today: C.confirmedMinutes(S.days, k, p.cats, TZ, n), total: C.projectMinutes(S.days, p, from < k ? from : k, k, TZ, n) };
  });
}
function reviewSummary(k, tmr) {
  const n = now(), tt = C.dayTotals(S.days, k, TZ, n), tr = S.settings.trader || {};
  const hm = m => pad(Math.floor(((m % MIN) + MIN) % MIN / 60)) + ':' + pad(m % 60);
  return {
    date: longDate(k), tomorrow: longDate(tmr),
    learned: (S.days[k] && S.days[k].review && S.days[k].review.learned) || '', better: (S.days[k] && S.days[k].review && S.days[k].review.better) || '',
    byCat: Object.keys(tt).map(c => ({ name: cat(c).name, planned: Math.round(tt[c].plan), confirmed: Math.round(tt[c].done) })),
    skipped: vis(k, 'plan').filter(b => b.skipped && !b.spill).map(b => nameOf(b)),
    projects: focusProgress(k).map(p => ({ name: p.name, goal: p.goal, today: p.today, weekly: p.weeklyMin || 0, nextStep: p.nextStep })),
    tomorrowPlan: vis(tmr, 'plan').filter(b => !b.closed).map(b => nameOf(b) + ' ' + fmtR(b.s, b.e)),
    freeTomorrow: C.freeGaps(S.days, tmr, TZ, n).map(g => hm(g.s) + '–' + hm(g.e)),
    cats: cats().map(c => c.name), trader: !!tr.on
  };
}
function reviewAIHtml(ai) {
  if (!ai) return '';
  const sug = (ai.suggestions || []);
  return `<div class="field"><span class="lab">Meridian</span><p class="finding" style="margin:0">${esc(ai.reflection || '')}</p>
    ${sug.length ? `<div>${sug.map((x, i) => x.added ? `<div class="pick"><span></span><span><div class="t">${esc(x.name)} <span class="note">· added</span></div></span></div>` : `<label class="pick"><input type="checkbox" data-sug="${i}" checked><span><div class="t">${esc(x.name)} <span class="note num">· ${esc(x.start)}–${esc(x.end)}</span></div><div class="s">${esc(x.why || '')}</div></span></label>`).join('')}</div>
      ${sug.some(x => !x.added) ? '<button type="button" class="btn-ghost" data-x="rv-add" style="justify-self:start">Add ticked to tomorrow</button>' : ''}` : ''}</div>`;
}
// Adds the ticked AI suggestions to tomorrow, only where tomorrow is still free. Nothing moves on its own.
function addSuggestions(sh, tmr) {
  const today = addDays(tmr, -1), d0 = ensureDay(today), ai = d0.review && d0.review.ai; if (!ai) return;
  let added = 0, skipped = 0;
  change(['d-' + tmr, 'd-' + today], () => {
    (ai.suggestions || []).forEach((x, i) => {
      const box = sh.querySelector(`[data-sug="${i}"]`); if (!box || !box.checked || x.added) return;
      const s0 = C.parseHM(x.start), e0 = C.parseHM(x.end); if (s0 == null || e0 == null) { skipped++; return; }
      const s1 = C.snap(s0), e1 = C.snap(e0) > s1 ? C.snap(e0) : C.snap(e0) + MIN;
      if (e1 - s1 < 15 || C.clash(occ(tmr, 'plan'), s1, e1)) { skipped++; return; }
      const blk = { id: newId(), s: s1, e: e1, c: catIdFor(x.category), t: String(x.name).slice(0, 60) };
      ensureDay(tmr).plan.push(blk); logIt(tmr, 'created', blk, { from: 'review' }); x.added = true; added++;
    });
  }, null);
  const msg = added ? added + ' added to tomorrow' + (skipped ? ' · ' + skipped + ' couldn\u2019t fit' : '') : skipped ? 'Those times are taken now' : null;
  if (msg) toast(msg, added > 0);
}

/* ---------- inbox ---------- */
function parseItem(text) {
  let t = text.trim(), dur = 60;
  const m = t.match(/\s(\d+(?:\.\d+)?)\s*(h|hr|hrs|hours?|m|min|mins|minutes?)$/i);
  if (m) { const n = parseFloat(m[1]); dur = Math.max(15, Math.min(480, Math.round((m[2][0].toLowerCase() === 'h' ? n * 60 : n) / 15) * 15)); t = t.slice(0, m.index).trim(); }
  return { t: t || text.trim(), dur, c: C.guessCat(t, cats()) || undefined };
}
function addInboxItem(text, due) {
  const it = { id: newId(), ...parseItem(text), created: todayKey() }; if (due) it.due = due;
  change(['inbox'], () => { S.inbox.items.push(it); });
  return it;
}
function firstFree(k, dur, from = 480, to = 1320) {
  const busy = occ(k, 'plan'); let start = from;
  if (k === todayKey()) start = Math.max(start, Math.ceil(now().min / 15) * 15);
  for (let s = start; s + dur <= to; s += 15) if (!C.clash(busy, s, s + dur)) return s;
  return null;
}
function autoSchedule(itemId, k) {
  const it = S.inbox.items.find(i => i.id === itemId); if (!it) return;
  const dur = it.dur || 60, s = firstFree(k, dur);
  if (s == null) { toast('No free ' + fmtD(dur) + ' between 8 am and 10 pm'); return; }
  const blk = { id: newId(), s, e: s + dur, c: it.c || S.settings.lastCat || 'study', t: it.t };
  change(['d-' + k, 'inbox'], () => { ensureDay(k).plan.push(blk); logIt(k, 'created', blk, { from: 'inbox' }); S.inbox.items = S.inbox.items.filter(i => i.id !== itemId); }, it.t + ' · ' + (relLabel(k) || shortDate(k)) + ' ' + fmtR(s, s + dur));
}
function openItem(id) {
  const it = S.inbox.items.find(i => i.id === id); if (!it) return;
  const t = todayKey(), days = [t, addDays(t, 1), addDays(t, 2), addDays(t, 3), addDays(t, 4), addDays(t, 5), addDays(t, 6)];
  if (!days.includes(S.sel) && S.sel > t) days.push(S.sel);
  const durs = [15, 30, 45, 60, 90, 120, 180, 240];
  openSheet(`<div><h3>Inbox task</h3><div class="sub">Give it a time, or keep it here.</div></div>
    <div class="field"><label for="it-t">Task</label><input id="it-t" type="text" value="${esc(it.t)}"></div>
    <div class="field"><span class="lab">Category</span>${catChips('data-icat', it.c)}</div>
    <div class="two"><div class="field"><label for="it-dur">Length</label><select id="it-dur">${durs.map(d => `<option value="${d}"${d === (it.dur || 60) ? ' selected' : ''}>${fmtD(d)}</option>`).join('')}</select></div>
      <div class="field"><label for="it-day">Day</label><select id="it-day">${days.map(k => `<option value="${k}"${k === (S.sel >= t ? S.sel : t) ? ' selected' : ''}>${relLabel(k) || longDate(k)}</option>`).join('')}</select></div></div>
    <div class="field"><label for="it-at">Time</label><select id="it-at"></select></div>
    <div class="err" id="it-err" hidden></div>
    <div class="sheet-foot"><button type="button" class="btn-text danger" data-x="del">Delete</button><button type="button" class="btn-text" data-x="keep">Keep in inbox</button><span class="grow"></span><button type="button" class="btn-primary" data-x="sched">Schedule</button></div>`, sh => {
    let c = it.c;
    const fill = () => {
      const k = sh.querySelector('#it-day').value, dur = +sh.querySelector('#it-dur').value;
      let opts = ''; const from = k === t ? Math.ceil(now().min / 15) * 15 : 0; const best = firstFree(k, dur);
      for (const s of freeStarts(k, dur, from)) opts += `<option value="${s}"${s === best ? ' selected' : ''}>${fmtR(s, s + dur)}${s >= MIN ? ' (after midnight)' : ''}</option>`;
      sh.querySelector('#it-at').innerHTML = opts || '<option value="">No free time that day</option>';
    };
    fill(); sh.querySelector('#it-day').onchange = fill; sh.querySelector('#it-dur').onchange = fill;
    const upd = () => { it.t = sh.querySelector('#it-t').value.trim() || it.t; it.c = c; it.dur = +sh.querySelector('#it-dur').value; };
    sh.addEventListener('click', e => {
      const ch = e.target.closest('[data-icat]'); if (ch) { c = ch.dataset.icat; sh.querySelectorAll('[data-icat]').forEach(x => x.setAttribute('aria-pressed', x === ch)); return; }
      const x = e.target.closest('[data-x]')?.dataset.x;
      if (x === 'del') { sheetRoot.innerHTML = ''; change(['inbox'], () => { S.inbox.items = S.inbox.items.filter(i => i.id !== id); }, 'Deleted ' + it.t); }
      if (x === 'keep') { sheetRoot.innerHTML = ''; change(['inbox'], upd); }
      if (x === 'sched') {
        const at = sh.querySelector('#it-at').value; if (at === '') { const e2 = sh.querySelector('#it-err'); e2.hidden = false; e2.textContent = 'No free time that day. Try another day or a shorter length.'; return; }
        const dur = +sh.querySelector('#it-dur').value, pos = C.splitKey(sh.querySelector('#it-day').value, +at, +at + dur), k = pos.key, s = pos.s;
        upd(); const blk = { id: newId(), s, e: s + dur, c: it.c || S.settings.lastCat || 'study', t: it.t };
        sheetRoot.innerHTML = ''; S.sel = k;
        change(['d-' + k, 'inbox'], () => { ensureDay(k).plan.push(blk); logIt(k, 'created', blk, { from: 'inbox' }); S.inbox.items = S.inbox.items.filter(i => i.id !== id); }, it.t + ' · ' + (relLabel(k) || shortDate(k)) + ' ' + fmtR(s, s + dur));
        ink(blk.id);
      }
    });
  });
}

/* ---------- your focus (projects from onboarding) ---------- */
const onboarded = () => !!(S.profile && S.profile.onboardedAt);
function renderFocus() {
  const el = $('focus-card'); if (!el) return;
  if (!S.settings || !S.profile || S.sel !== todayKey()) { el.hidden = true; return; }
  const focus = ((S.projects && S.projects.items) || []).filter(p => p.focus && p.status !== 'paused');
  if (!onboarded()) {
    if (S.profile.onboardingLater === todayKey()) { el.hidden = true; return; }
    el.hidden = false;
    el.innerHTML = `<div class="card-h"><h2 id="focus-h">Let Meridian get to know you</h2></div>
      <p class="finding" style="margin-bottom:12px">A short conversation about your work, your projects and your next 12 weeks. About 10 minutes. You can stop any time and pick up later.</p>
      <div class="row-actions"><button type="button" class="btn-primary" data-act="onboard">Start</button><button type="button" class="btn-text" data-act="onboard-later">Not today</button></div>`;
    return;
  }
  if (!focus.length) { el.hidden = true; return; }
  el.hidden = false;
  el.innerHTML = `<div class="card-h"><h2 id="focus-h">Your focus</h2><span class="aside">This season</span></div>` +
    focus.map(p => `<div class="focus-row"><span class="dot" style="background:${cat(p.cats && p.cats[0]).color}"></span><div style="min-width:0"><div class="t">${esc(p.name)}</div><div class="s note">${(() => { const gl = p.goal || ((S.projects.goals || []).find(g => g.id === p.goalId) || {}).name || ''; const nx = (p.tasks || []).find(t => !t.done); const step = nx ? nx.t : p.nextStep; return esc(gl) + (step ? (gl ? ' · ' : '') + 'Next: ' + esc(step) : ''); })()}</div></div></div>`).join('');
}
$('focus-card').addEventListener('click', e => {
  const a = e.target.closest('[data-act]')?.dataset.act;
  if (a === 'onboard') openOnboarding();
  if (a === 'onboard-later') change(['profile'], () => { S.profile.onboardingLater = todayKey(); });
});

/* ---------- onboarding: a short conversation, then a setup you accept item by item ---------- */
const OB_FIRST = 'Let’s set Meridian up around your real life. There are no wrong answers, and you can stop whenever you like.\n\nTo start: what do you do, and what fills most of your week?';
function obCtx() {
  const k = todayKey(), tr = S.settings.trader || {};
  const ses = tr.on ? C.sessionLocal(C.isWeekday(k) ? k : addDays(k, (8 - C.weekday(k)) % 7 || 1), tr, TZ) : null;
  return { cats: cats().map(c => c.name), trader: !!tr.on, session: ses && !ses.closed ? fmtT(tr.openNy) + ' ET, which is ' + fmtT(ses.open) + ' their time' : '', today: longDate(k) };
}
function openOnboarding(restart) {
  if (!S.profile) S.profile = C.emptyDoc('profile');
  const ob = S.profile.onboarding && !restart ? S.profile.onboarding : { turns: [{ r: 'ai', t: OB_FIRST }], ready: false };
  let busy = false, aiDown = false;
  const saveOb = () => { S.profile.onboarding = ob; save('profile'); };
  openSheet(`<div><h3>Getting to know you</h3><div class="sub">Answer in your own words. Short is fine.</div></div>
    <div class="chat" id="ob-chat" aria-live="polite"></div>
    <div class="field"><label for="ob-in" class="lab">Your answer</label><textarea id="ob-in" class="answer" rows="3"></textarea></div>
    <div class="err" id="ob-err" hidden></div>
    <div class="sheet-foot"><button type="button" class="btn-text" data-x="close">Pause</button><span class="grow"></span><button type="button" class="btn-ghost" data-x="propose" id="ob-prop" hidden>See my setup</button><button type="button" class="btn-primary" data-x="send">Send</button></div>`, sh => {
    const chat = sh.querySelector('#ob-chat'), inp = sh.querySelector('#ob-in'), err = sh.querySelector('#ob-err');
    const draw = (waiting) => {
      chat.innerHTML = ob.turns.map(x => `<div class="msg ${x.r}">${esc(x.t)}</div>`).join('') + (waiting ? '<div class="msg ai wait">…</div>' : '');
      chat.scrollTop = chat.scrollHeight;
      sh.querySelector('#ob-prop').hidden = !(ob.ready || ob.turns.filter(x => x.r === 'me').length >= 3);
    };
    const showErr = m => { err.hidden = !m; err.textContent = m || ''; };
    draw();
    async function send() {
      const t = inp.value.trim(); if (!t || busy) return;
      busy = true; showErr(''); ob.turns.push({ r: 'me', t: t.slice(0, 1500) }); inp.value = ''; saveOb(); draw(true);
      const a = await aiJob({ purpose: 'onboard', turns: ob.turns, ctx: obCtx() });
      busy = false;
      if (a.ok && a.data && a.data.reply) { ob.turns.push({ r: 'ai', t: a.data.reply }); ob.ready = ob.ready || !!a.data.ready; saveOb(); draw(); inp.focus(); return; }
      draw();
      if (a.reason === 'off' || a.reason === 'local' || a.reason === 'budget') { aiDown = true; sheetRoot.innerHTML = ''; openOnboardingForm(AI_WHY[a.reason]); return; }
      showErr((AI_WHY[a.reason] || AI_WHY.error) + ' Your answer is saved.');
    }
    sh.addEventListener('click', async e => {
      const x = e.target.closest('[data-x]')?.dataset.x;
      if (x === 'close') { closeSheet(); toast('Paused. Pick up any time from Settings.'); }
      if (x === 'send') send();
      if (x === 'propose') {
        if (busy) return; busy = true; showErr(''); const b = e.target.closest('[data-x]'); b.disabled = true; b.textContent = 'Putting it together…';
        const a = await aiJob({ purpose: 'onboard-propose', turns: ob.turns, ctx: obCtx() });
        busy = false; b.disabled = false; b.textContent = 'See my setup';
        if (a.ok && a.data) { sheetRoot.innerHTML = ''; openProposal(a.data); }
        else showErr((AI_WHY[a.reason] || AI_WHY.error) + ' Try again in a moment.');
      }
    });
    inp.addEventListener('keydown', e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); send(); } });
  });
  if (!aiDown) setTimeout(() => sheetRoot.querySelector('#ob-in')?.focus(), 50);
}
// Add a project, or update the one with the same name (so talking it through again doesn't duplicate anything).
function upsertProject(p) {
  S.projects ||= C.emptyDoc('projects');
  const old = S.projects.items.find(x => x.name.trim().toLowerCase() === p.name.trim().toLowerCase());
  if (!old) { S.projects.items.push(p); return; }
  for (const f of ['goal', 'nextStep']) if (p[f]) old[f] = p[f];
  if (p.weeklyMin) old.weeklyMin = p.weeklyMin;
  old.focus = p.focus || old.focus; old.cats = p.cats; old.status = 'active';
  if (p.goalId) old.goalId = p.goalId;
  old.tasks ||= []; for (const t of (p.tasks || [])) if (!old.tasks.some(x => x.t.trim().toLowerCase() === t.t.trim().toLowerCase())) old.tasks.push(t);
}
function catIdFor(name, extra) {
  const n = String(name || '').trim().toLowerCase();
  const c = cats().concat(extra || []).find(x => x.name.toLowerCase() === n) || cats().find(x => n && (x.name.toLowerCase().startsWith(n) || n.startsWith(x.name.toLowerCase())));
  return c ? c.id : (cats()[0] || {}).id;
}
function openProposal(p) {
  const goalsP = (p.goals || []).slice(0, 3).filter(g => g && g.name), projects = (p.projects || []).slice(0, 8), newCats = (p.newCategories || []).slice(0, 3).filter(n => !cats().some(c => c.name.toLowerCase() === String(n).toLowerCase()));
  const used = cats().map(c => c.color);
  const addCats = newCats.map((n, i) => ({ id: 'c-' + newId(), name: String(n).slice(0, 30), color: PALETTE.filter(x => !used.includes(x))[i] || PALETTE[i % PALETTE.length] }));
  const ref = (() => { let k = addDays(todayKey(), 1); while (C.marketDay(k).status !== 'open') k = addDays(k, 1); return k; })();
  const blocks = C.templateFromProposal(p.dayTemplate, n => catIdFor(n, addCats), ref, TZ);
  const row = (key, title, sub, on = true) => `<label class="pick"><input type="checkbox" data-k="${key}"${on ? ' checked' : ''}><span><div class="t">${title}</div>${sub ? `<div class="s">${sub}</div>` : ''}</span></label>`;
  openSheet(`<div><h3>Your suggested setup</h3><div class="sub">Keep what fits, untick what doesn’t. You can change all of it later.</div></div>
    <div class="field"><label for="pr-sum">About you</label><textarea id="pr-sum" class="answer" rows="4">${esc(p.summary || '')}</textarea></div>
    ${goalsP.length ? `<div class="field"><span class="lab">Goals for the next 12 weeks</span>${goalsP.map((g, i) => row('g' + i, esc(g.name), esc(g.why || ''))).join('')}</div>` : ''}
    ${projects.length ? `<div class="field"><span class="lab">Projects, with tasks to pick from</span>${projects.map((x, i) => row('p' + i, esc(x.name) + (x.focus ? ' <span class="note">· focus</span>' : ''), [x.parent ? 'inside ' + esc(x.parent) : x.goal ? '→ ' + esc(x.goal) : '', x.weeklyHours ? x.weeklyHours + 'h a week' : '', (x.tasks || []).length ? (x.tasks || []).length + ' tasks: ' + (x.tasks || []).slice(0, 3).map(t => esc(t.name)).join(', ') + ((x.tasks || []).length > 3 ? '…' : '') : ''].filter(Boolean).join(' · '))).join('')}</div>` : ''}
    ${addCats.length ? `<div class="field"><span class="lab">New categories</span>${addCats.map((c, i) => row('c' + i, esc(c.name), '')).join('')}</div>` : ''}
    ${blocks.length ? `<div class="field"><span class="lab">Your typical day, as a template</span>${blocks.map((b, i) => { const r = C.resolvePlanBlock(ref, b, TZ); return row('b' + i, esc(b.t), fmtR(r.s, r.e) + (b.ny ? ' · follows New York time' : '') + ' · ' + esc(cat(b.c).name === 'Other' ? (addCats.find(c => c.id === b.c) || {}).name || 'Other' : cat(b.c).name)); }).join('')}
      <label class="switch"><span>Use it for tomorrow<br><span class="note">Only adds blocks where tomorrow is still free</span></span><input type="checkbox" id="pr-tmr"></label></div>` : ''}
    ${p.note ? `<p class="note">${esc(p.note)}</p>` : ''}
    <div class="sheet-foot"><button type="button" class="btn-text" data-x="back">Back to the conversation</button><span class="grow"></span><button type="button" class="btn-primary" data-x="save">Save</button></div>`, sh => {
    sh.addEventListener('click', e => {
      const x = e.target.closest('[data-x]')?.dataset.x;
      if (x === 'back') { sheetRoot.innerHTML = ''; openOnboarding(); }
      if (x !== 'save') return;
      const on = k => { const el = sh.querySelector(`[data-k="${k}"]`); return el ? el.checked : false; };
      const keepCats = addCats.filter((c, i) => on('c' + i));
      const keepBlocks = blocks.filter((b, i) => on('b' + i)).map(b => keepCats.length < addCats.length && addCats.some(c => c.id === b.c && !keepCats.includes(c)) ? { ...b, c: catIdFor('', []) } : b);
      const now = new Date().toISOString(), sum = sh.querySelector('#pr-sum').value.trim(), tmr = sh.querySelector('#pr-tmr')?.checked;
      const ids = ['profile', 'projects', 'settings'];
      const tk = addDays(todayKey(), 1); if (tmr) ids.push('d-' + tk);
      sheetRoot.innerHTML = '';
      change(ids, () => {
        S.profile.about = sum; S.profile.roles = (p.roles || []).slice(0, 6); S.profile.onboardedAt = now; delete S.profile.onboardingLater;
        S.projects ||= C.emptyDoc('projects'); S.projects.goals ||= [];
        const gid = {};
        goalsP.forEach((g, i) => { if (!on('g' + i)) return; const old = S.projects.goals.find(z => z.name.trim().toLowerCase() === g.name.trim().toLowerCase()); if (old) { old.why = g.why || old.why; gid[g.name.toLowerCase()] = old.id; } else { const ng = { id: 'g-' + newId(), name: String(g.name).slice(0, 100), why: String(g.why || '').slice(0, 200), createdAt: now }; S.projects.goals.push(ng); gid[g.name.toLowerCase()] = ng.id; } });
        projects.forEach((x, i) => { if (!on('p' + i)) return; upsertProject({ goalId: gid[String(x.goal || '').toLowerCase()], tasks: (x.tasks || []).slice(0, 10).map(t => ({ id: 't-' + newId(), t: String(t.name).slice(0, 120), dur: Math.max(15, Math.min(240, C.snap(+t.minutes || 60))) })), id: 'p-' + newId(), name: String(x.name).slice(0, 60), goal: gid[String(x.goal || '').toLowerCase()] ? '' : String(x.goal || '').slice(0, 200), focus: !!x.focus, weeklyMin: Math.round((+x.weeklyHours || 0) * 60), cats: [catIdFor(x.category, keepCats)], nextStep: String(x.nextStep || '').slice(0, 120), status: 'active', createdAt: now }); });
        projects.forEach((x, i) => { if (!on('p' + i) || !x.parent) return; const lw = s2 => String(s2 || '').trim().toLowerCase(), me = projItems().find(z => lw(z.name) === lw(x.name)), par = projItems().find(z => lw(z.name) === lw(x.parent)); if (me && par && me !== par && !par.parentId && !C.childrenOf(me.id, projItems()).length) me.parentId = par.id; });
        C.normalizeTree(S.projects);
        S.settings.cats = cats().concat(keepCats);
        if (keepBlocks.length) { S.settings.templates ||= []; const tpl = { id: 'tpl-' + newId(), name: 'My day', blocks: keepBlocks }; S.settings.templates.push(tpl); if (tmr) applyTemplate(tk, tpl, true); }
      }, 'Saved. Meridian is set up around you.');
    });
  });
}
// Without AI: a short form that fills the same profile and projects.
function openOnboardingForm(why) {
  openSheet(`<div><h3>Getting to know you</h3><div class="sub">${esc(why || '')} Here’s the short version instead.</div></div>
    <div class="field"><label for="of-about">What do you do, and what fills your week?</label><textarea id="of-about" class="answer" rows="3">${esc(S.profile.about || '')}</textarea></div>
    <div class="field"><label for="of-proj">Your projects, one per line</label><textarea id="of-proj" class="answer" rows="4" placeholder="Trading&#10;Course launch&#10;Grow on X"></textarea></div>
    <div class="field"><label for="of-focus">Which matter most in the next 12 weeks? Up to 3, one per line</label><textarea id="of-focus" class="answer" rows="3"></textarea></div>
    <div class="sheet-foot"><button type="button" class="btn-text" data-x="close">Later</button><span class="grow"></span><button type="button" class="btn-primary" data-x="save">Save</button></div>`, sh => {
    sh.addEventListener('click', e => {
      const x = e.target.closest('[data-x]')?.dataset.x;
      if (x === 'close') closeSheet();
      if (x !== 'save') return;
      const lines = q => sh.querySelector(q).value.split('\n').map(s => s.trim()).filter(Boolean);
      const proj = lines('#of-proj').slice(0, 10), focus = lines('#of-focus').slice(0, 3).map(s => s.toLowerCase());
      const all = proj.concat(focus.filter(f => !proj.some(p => p.toLowerCase() === f)).map(f => f[0].toUpperCase() + f.slice(1)));
      const now = new Date().toISOString(), about = sh.querySelector('#of-about').value.trim();
      sheetRoot.innerHTML = '';
      change(['profile', 'projects'], () => {
        S.profile.about = about; S.profile.onboardedAt = now; delete S.profile.onboardingLater;
        S.projects ||= C.emptyDoc('projects');
        for (const n of all) upsertProject({ id: 'p-' + newId(), name: n.slice(0, 60), goal: '', focus: focus.includes(n.toLowerCase()), weeklyMin: 0, cats: [C.guessCat(n, cats()) || (cats()[0] || {}).id], nextStep: '', status: 'active', createdAt: now });
      }, 'Saved');
    });
  });
}

/* ---------- Life: the bird's-eye view and the map (goals → projects → tasks) ---------- */
const projItems = () => (S.projects && S.projects.items) || [];
const goalItems = () => (S.projects && S.projects.goals) || [];
function seasonStart() { const ds = projItems().map(p => (p.createdAt || '').slice(0, 10)).filter(Boolean).sort(); return ds[0] || todayKey(); }
// Total confirmed minutes per project since the season started. Only grows.
function projHours() {
  const n = now(), from = seasonStart(), to = todayKey(), out = {};
  for (const p of projItems()) out[p.id] = C.projectMinutes(S.days, p, from, to, TZ, n);
  return out;
}
function lifeGroups() {
  const items = projItems(), goals = goalItems().slice(), top = items.filter(p => !C.parentOf(p, items));
  const byGoal = goals.map(g => ({ goal: g, projects: top.filter(p => p.goalId === g.id) }));
  const loose = top.filter(p => !p.goalId || !goals.some(g => g.id === p.goalId));
  if (loose.length) byGoal.push({ goal: null, projects: loose });
  return byGoal;
}
let lifeGraph = null;
// Everything as nodes: you, your goals, projects, sub-projects and every task. Done tasks glow; nothing is ever red.
function lifeGraphData(mins) {
  const items = projItems(), nodes = [], links = [];
  const me = S.profile && S.profile.roles && S.profile.roles.length ? S.profile.roles.slice(0, 2).join(' · ') : 'You';
  nodes.push({ id: 'me', kind: 'me', label: me, color: '#efe9dd' });
  for (const g of goalItems()) {
    const ps = items.filter(p => C.goalIdOf(p, items) === g.id), m = ps.reduce((a, p) => a + (mins[p.id] || 0), 0);
    nodes.push({ id: g.id, kind: 'goal', label: g.name, color: '#efe9dd', sub: (m ? fmtD(m) + ' confirmed' : 'Nothing confirmed yet') + ' · ' + ps.length + ' project' + (ps.length === 1 ? '' : 's') });
    links.push(['me', g.id]);
  }
  for (const p of items) {
    const par = C.parentOf(p, items), m = mins[p.id] || 0, dn = C.tasksDone(p), open = (p.tasks || []).filter(t => !t.done).length, col = cat(p.cats && p.cats[0]).color;
    const base = par ? 4.5 : 6, r = Math.min(par ? 9 : 13, base + Math.sqrt(m / 60) * 1.2);
    nodes.push({ id: p.id, kind: par ? 'sub' : 'proj', label: p.name, color: col, r, focus: !!p.focus, paused: p.status === 'paused',
      sub: [m ? fmtD(m) + ' confirmed' : 'Nothing confirmed yet', dn ? dn + ' done' : '', open ? open + ' open' : ''].filter(Boolean).join(' · ') });
    links.push([par ? par.id : (p.goalId && goalItems().some(g => g.id === p.goalId) ? p.goalId : 'me'), p.id]);
    for (const t of (p.tasks || []).slice(0, 40)) {
      const id = 'T:' + p.id + ':' + t.id;
      nodes.push({ id, kind: 'task', label: t.t, color: col, done: !!t.done, pid: p.id, tid: t.id, paused: p.status === 'paused', sub: fmtD(t.dur || 60) + (t.done ? ' · done' : '') + ' · ' + p.name });
      links.push([p.id, id]);
    }
  }
  return { nodes, links, label: `Your map: ${goalItems().length} goals, ${items.length} projects` };
}
function lifeInfo(n) {
  const el = $('lg-info'); if (!el) return;
  if (!n) { el.innerHTML = '<span class="note">Tap a dot to see it. Double-tap to open. Pinch or scroll to zoom, drag to move.</span>'; return; }
  const kindName = { me: 'You', goal: 'Goal', proj: 'Project', sub: 'Sub-project', task: 'Task' }[n.kind];
  const act = n.kind === 'goal' ? `<button type="button" class="btn-ghost" data-life="edit-goal" data-id="${n.id}">Open goal</button>`
    : n.kind === 'proj' || n.kind === 'sub' ? `<button type="button" class="btn-ghost" data-life="open" data-id="${n.id}">Open</button>`
    : n.kind === 'task' ? `${n.done ? '' : `<button type="button" class="btn-primary" data-sched="${n.pid}:${n.tid}">Schedule</button>`}<button type="button" class="btn-ghost" data-lg-done="${n.pid}:${n.tid}">${n.done ? 'Not done' : 'Mark done'}</button><button type="button" class="btn-text" data-life="open" data-id="${n.pid}">Project</button>` : '';
  el.innerHTML = `<span class="lg-txt"><span class="lg-k">${kindName}</span> <b>${esc(n.label)}</b>${n.sub ? `<br><span class="note num">${esc(n.sub)}</span>` : ''}</span>${act}`;
}
function renderLife() {
  const card = $('life-card'), list = $('life-list');
  if (!S.settings) return;
  const groups = lifeGroups(), mins = projHours();
  if (!projItems().length && !goalItems().length) {
    if (lifeGraph) { lifeGraph.destroy(); lifeGraph = null; }
    card.innerHTML = `<div class="card-h"><h2 id="life-h">Your life, from above</h2></div>
      <p class="finding">Nothing here yet. Meridian builds this map with you: your goals, the projects that move them, and small tasks you can pick from each day.</p>
      <div class="row-actions"><button type="button" class="btn-primary" data-life="onboard">${S.profile && S.profile.onboarding ? 'Continue getting to know you' : 'Let Meridian get to know you'}</button><button type="button" class="btn-ghost" data-life="add-goal">Add a goal yourself</button></div>`;
    list.innerHTML = ''; return;
  }
  const totalH = Object.values(mins).reduce((a, b) => a + b, 0), done = projItems().reduce((a, p) => a + C.tasksDone(p), 0);
  const aside = `Since ${shortDate(seasonStart())} · ${fmtD(totalH)} · ${done} task${done === 1 ? '' : 's'} done`;
  if (!lifeGraph || !lifeGraph.alive()) {
    card.innerHTML = `<div class="card-h"><h2 id="life-h">Your life, from above</h2><span class="aside num" id="life-aside"></span></div>
      <div class="lg-wrap" id="lg-wrap"><div class="lg-tools"><button type="button" class="icon-btn" data-lg="in" aria-label="Zoom in">+</button><button type="button" class="icon-btn" data-lg="out" aria-label="Zoom out">−</button><button type="button" class="icon-btn" data-lg="fit" aria-label="Fit everything">⤢</button><button type="button" class="icon-btn" data-lg="full" aria-label="Full screen" aria-pressed="false">⛶</button></div></div>
      <div class="lg-info" id="lg-info" aria-live="polite"></div>
      <div class="row-actions"><button type="button" class="btn-ghost" data-life="restructure">Restructure my map with AI</button></div>`;
    lifeGraph = createGraph($('lg-wrap'), { onSelect: lifeInfo, onOpen: n => { if (n.kind === 'goal') openGoal(n.id); else if (n.kind === 'proj' || n.kind === 'sub') openProject(n.id); else if (n.kind === 'task') openProject(n.pid); } });
  }
  $('life-aside').textContent = aside;
  lifeGraph.setData(lifeGraphData(mins));
  lifeInfo(lifeGraph.selected);
  list.innerHTML = groups.map(gr => `<section class="card goal-card"><div class="card-h"><h2>${gr.goal ? '<span class="lab" style="display:block;margin-bottom:2px">Goal</span>' + esc(gr.goal.name) : 'Not linked to a goal'}</h2>${gr.goal ? `<button type="button" class="btn-text" data-life="edit-goal" data-id="${gr.goal.id}" style="margin-left:auto">Edit</button>` : ''}</div>
      ${gr.goal && gr.goal.why ? `<p class="goal-why">${esc(gr.goal.why)}</p>` : ''}
      ${gr.projects.map(p => projBlock(p, mins[p.id] || 0) + C.childrenOf(p.id, projItems()).map(k => projBlock(k, mins[k.id] || 0, true)).join('')).join('') || '<p class="note">No projects for this goal yet.</p>'}
      <div class="row-actions"><button type="button" class="btn-text" data-life="add-proj" data-goal="${gr.goal ? gr.goal.id : ''}">+ Project</button></div></section>`).join('') +
    `<div class="row-actions"><button type="button" class="btn-ghost" data-life="add-goal">+ Goal</button><button type="button" class="btn-ghost" data-life="plan">Plan my day</button><button type="button" class="btn-ghost" data-life="plan-week">Plan my week</button></div>`;
}
function projBlock(p, m, isSub) {
  const open = (p.tasks || []).filter(t => !t.done), dn = C.tasksDone(p), onDial = plannedTaskRefs();
  return `<div class="proj${isSub ? ' sub' : ''}"><div class="proj-h"><span class="dot" style="background:${cat(p.cats && p.cats[0]).color}"></span><span class="name">${isSub ? '<span class="note">↳ </span>' : ''}${esc(p.name)}${p.focus ? ' <span class="note">· focus</span>' : ''}${p.status === 'paused' ? ' <span class="note">· paused</span>' : ''}</span><span class="meta">${fmtD(m)}${dn ? ' · ' + dn + ' done' : ''}</span><button type="button" class="btn-text" data-life="open" data-id="${p.id}">Open</button></div>
    ${p.goal ? `<div class="note">${esc(p.goal)}</div>` : ''}
    ${open.slice(0, 4).map(t => `<label class="task"><input type="checkbox" data-tdone="${p.id}:${t.id}"><span class="tt">${esc(t.t)}</span><span class="dur">${fmtD(t.dur || 60)}</span><button type="button" class="btn-text sched-btn" data-sched="${p.id}:${t.id}" aria-label="Put ${esc(t.t)} on the dial">${onDial.has('t:' + p.id + ':' + t.id) ? 'On dial' : 'Schedule'}</button></label>`).join('')}
    ${open.length > 4 ? `<button type="button" class="btn-text" data-life="open" data-id="${p.id}" style="justify-self:start">${open.length - 4} more</button>` : ''}
    ${!open.length ? '<p class="note">No open tasks. Open the project to add some, or let Meridian suggest the next ones.</p>' : ''}</div>`;
}
document.addEventListener('click', e => {
  const t = e.target.closest('[data-lg]'); if (t && lifeGraph) {
    const a = t.dataset.lg;
    if (a === 'in') lifeGraph.zoom(1.3); if (a === 'out') lifeGraph.zoom(1 / 1.3); if (a === 'fit') lifeGraph.fit();
    if (a === 'full') { const w = $('lg-wrap'), on = !w.classList.contains('full'); w.classList.toggle('full', on); document.body.classList.toggle('lg-lock', on); t.setAttribute('aria-pressed', on); t.setAttribute('aria-label', on ? 'Close full screen' : 'Full screen'); t.textContent = on ? '✕' : '⛶'; setTimeout(() => lifeGraph.fit(), 30); }
    return;
  }
  const d = e.target.closest('[data-lg-done]'); if (d) { const [pid, tid] = d.dataset.lgDone.split(':'); const p = projItems().find(x => x.id === pid), tk = p && (p.tasks || []).find(x => x.id === tid); if (tk) toggleTaskDone(pid, tid, !tk.done); }
});
// Put one task from your map on the dial yourself: pick a day, a start and a length. Times run past midnight (late nights).
document.addEventListener('click', e => {
  const b = e.target.closest('[data-sched]'); if (!b || b.closest('#sheet-root')) return;
  e.preventDefault(); const [pid, tid] = b.dataset.sched.split(':'); openScheduleTask(pid, tid);
});
function taskOnDials(pid, tid) {
  const t = todayKey(), out = [];
  for (let i = -1; i < 15; i++) { const k = addDays(t, i); for (const b of (S.days[k] && S.days[k].plan) || []) if (b.task && b.task.p === pid && b.task.id === tid) out.push({ k, b }); }
  return out;
}
// Starts that don't clash on day k, from `from` up to 4 am the next morning (minutes past 1440 = after midnight).
function freeStarts(k, dur, from) {
  const busy = occ(k, 'plan').concat(occ(addDays(k, 1), 'plan').map(b => ({ ...b, s: b.s + MIN, e: b.e + MIN }))), out = [];
  for (let s = from; s + dur <= MIN + 240; s += 15) if (s < MIN + 240 && !C.clash(busy, s, s + dur)) out.push(s);
  return out;
}
function openScheduleTask(pid, tid) {
  const p = projItems().find(x => x.id === pid), tk = p && (p.tasks || []).find(x => x.id === tid); if (!tk) return;
  const t = todayKey(), base = S.sel >= t ? S.sel : t, days = Array.from({ length: 14 }, (_, i) => addDays(t, i));
  if (!days.includes(base)) days.push(base);
  const durs = [15, 30, 45, 60, 75, 90, 120, 150, 180, 240], d0 = Math.min(240, Math.max(15, Math.round((tk.dur || 60) / 15) * 15));
  if (!durs.includes(d0)) { durs.push(d0); durs.sort((a, b) => a - b); }
  const already = taskOnDials(pid, tid);
  openSheet(`<div><h3>Schedule task</h3><div class="sub">${esc(p.name)}</div></div>
    <div class="field"><span class="lab">Task</span><div class="t">${esc(tk.t)}</div></div>
    ${already.length ? `<p class="note">Already on your dial: ${already.map(x => esc(relLabel(x.k) || shortDate(x.k)) + ' ' + fmtR(x.b.s, x.b.e)).join(', ')}. Scheduling adds another block.</p>` : ''}
    <div class="two"><div class="field"><label for="st-day">Day</label><select id="st-day">${days.map(k => `<option value="${k}"${k === base ? ' selected' : ''}>${relLabel(k) || longDate(k)}</option>`).join('')}</select></div>
      <div class="field"><label for="st-dur">Length</label><select id="st-dur">${durs.map(d => `<option value="${d}"${d === d0 ? ' selected' : ''}>${fmtD(d)}</option>`).join('')}</select></div></div>
    <div class="field"><label for="st-at">Start</label><select id="st-at"></select><div class="note" id="st-hint"></div></div>
    <div class="err" id="st-err" hidden></div>
    <div class="sheet-foot"><button type="button" class="btn-text" data-x="cancel">Cancel</button><span class="grow"></span><button type="button" class="btn-primary" data-x="go">Put on dial</button></div>`, sh => {
    const fill = () => {
      const k = sh.querySelector('#st-day').value, dur = +sh.querySelector('#st-dur').value, n = now();
      const from = k === n.key ? Math.ceil(n.min / 15) * 15 : 360, list = freeStarts(k, dur, from);
      const prev = +sh.querySelector('#st-at').value, best = list.includes(prev) ? prev : (list.find(s => s >= 600) ?? list[0]);
      sh.querySelector('#st-at').innerHTML = list.map(s => `<option value="${s}"${s === best ? ' selected' : ''}>${fmtR(s, s + dur)}${s >= MIN ? ' (after midnight)' : ''}</option>`).join('') || '<option value="">Nothing free that long</option>';
      sh.querySelector('#st-hint').textContent = list.length ? 'Only free times are listed, up to 4 am.' : 'Try a shorter length or another day.';
    };
    fill(); sh.querySelector('#st-day').onchange = fill; sh.querySelector('#st-dur').onchange = fill;
    sh.addEventListener('click', e => {
      const x = e.target.closest('[data-x]')?.dataset.x; if (!x) return;
      if (x === 'cancel') { sheetRoot.innerHTML = ''; return; }
      const at = sh.querySelector('#st-at').value;
      if (at === '') { const er = sh.querySelector('#st-err'); er.hidden = false; er.textContent = 'Nothing free that long on this day. Try a shorter length or another day.'; return; }
      const k = sh.querySelector('#st-day').value, dur = +sh.querySelector('#st-dur').value, pos = C.splitKey(k, +at, +at + dur);
      const p2 = projItems().find(x2 => x2.id === pid), tk2 = p2 && (p2.tasks || []).find(x2 => x2.id === tid); if (!tk2) { sheetRoot.innerHTML = ''; return; }
      if (C.clash(occ(pos.key, 'plan'), pos.s, pos.e)) { fill(); return; }
      const blk = { id: newId(), s: pos.s, e: pos.e, c: (p2.cats && p2.cats[0]) || S.settings.lastCat || (cats()[0] || {}).id, t: tk2.t.slice(0, 60), task: { p: pid, id: tid } };
      sheetRoot.innerHTML = ''; S.sel = pos.key; S.view = 'day';
      change(['d-' + pos.key], () => { ensureDay(pos.key).plan.push(blk); logIt(pos.key, 'created', blk, { from: 'map' }); }, tk2.t.slice(0, 40) + ' · ' + (relLabel(pos.key) || shortDate(pos.key)) + ' ' + fmtR(pos.s, pos.e));
      ink(blk.id);
    });
  });
}
// Restructure the whole map with AI: rereads what you already told Meridian, asks nothing twice.
function openRestructure() {
  S.projects ||= C.emptyDoc('projects');
  const turns = (S.profile && S.profile.onboarding && S.profile.onboarding.turns) || [];
  let busy = false, res = null;
  openSheet(`<div><h3>Restructure my map</h3><div class="sub">Claude rereads what you told Meridian${turns.length ? ` (${turns.filter(x => x.r === 'me').length} answers, all kept)` : ''} and proposes a clearer map: goals, then projects, sub-projects and tasks. You keep or drop each change. Nothing is deleted.</div></div>
    <div class="field"><label for="rs-goals">Your goals, in your words (optional)</label><textarea id="rs-goals" class="answer" rows="4" placeholder="What do you want to be true in 12 weeks? Results, not projects. e.g. Pass the prop-firm evaluation, train 4 times a week, 5k followers on X"></textarea>
      <span class="note">Onboarding didn’t ask this clearly enough, so this is the one question worth answering.</span></div>
    <div id="rs-out"></div><div class="err" id="rs-err" hidden></div>
    <div class="sheet-foot"><button type="button" class="btn-text" data-x="cancel">Cancel</button><span class="grow"></span><button type="button" class="btn-primary" data-x="go">Restructure</button></div>`, sh => {
    const err = m => { const el = sh.querySelector('#rs-err'); el.hidden = !m; el.textContent = m || ''; };
    const label = c => ({
      'goal-edit': () => ['Goal: ' + c.name, 'Was “' + c.was + '”' + (c.why ? ' · ' + c.why : '')],
      'goal-add': () => ['New goal: ' + c.name, c.why],
      'proj-add': () => ['New project: ' + c.name, [c.parent ? 'inside ' + c.parent : c.goal ? '→ ' + c.goal : '', c.tasks.length ? c.tasks.length + ' tasks' : ''].filter(Boolean).join(' · ')],
      'proj-rename': () => ['Rename “' + c.was + '” to “' + c.name + '”', ''],
      'proj-parent': () => [c.parent ? 'Put ' + c.name + ' inside ' + c.parent : 'Make ' + c.name + ' a main project' + (c.goal ? ' → ' + c.goal : ''), c.was ? 'Was inside ' + c.was : 'Was a main project'],
      'proj-goal': () => ['Link ' + c.name + ' → ' + c.goal, c.was ? 'Was → ' + c.was : 'Had no goal'],
      'proj-tasks': () => ['Add ' + c.tasks.length + ' task' + (c.tasks.length === 1 ? '' : 's') + ' to ' + c.name, c.tasks.map(t => t.t + ' · ' + fmtD(t.dur)).join(', ')]
    })[c.kind]();
    const drawOut = () => {
      const el = sh.querySelector('#rs-out'); if (!res) { el.innerHTML = ''; return; }
      el.innerHTML = (res.note ? `<p class="finding">${esc(res.note)}</p>` : '') + (res.changes.length ? `<div class="field"><span class="lab">Suggested changes</span>${res.changes.map((c, i) => { const [t, s2] = label(c); return `<label class="pick"><input type="checkbox" data-rs="${i}" checked><span><div class="t">${esc(t)}</div>${s2 ? `<div class="s">${esc(s2)}</div>` : ''}</span></label>`; }).join('')}</div>` : '<p class="note">Claude thinks your map is already clear.</p>');
      const b = sh.querySelector('[data-x="go"]'); b.dataset.x = res.changes.length ? 'apply' : 'cancel'; b.textContent = res.changes.length ? 'Keep ticked changes' : 'Close';
    };
    sh.addEventListener('click', async e => {
      const x = e.target.closest('[data-x]')?.dataset.x; if (!x) return;
      if (x === 'cancel') closeSheet();
      if (x === 'go') {
        if (busy) return; busy = true; err(''); const b = e.target.closest('[data-x]'); b.disabled = true; b.textContent = 'Claude is reading your map…';
        const items = projItems(), refs = {}, gref = {}, pref = {};
        goalItems().forEach((g, i) => { refs['g' + (i + 1)] = g.id; gref[g.id] = 'g' + (i + 1); });
        items.forEach((p, i) => { refs['p' + (i + 1)] = p.id; pref[p.id] = 'p' + (i + 1); });
        const map = { goals: goalItems().map(g => ({ ref: gref[g.id], name: g.name, why: g.why || '' })),
          projects: items.map(p => ({ ref: pref[p.id], name: p.name, goal: gref[C.goalIdOf(p, items)] || '', parent: C.parentOf(p, items) ? pref[p.parentId] : '', purpose: p.goal || '', open: (p.tasks || []).filter(t => !t.done).map(t => t.t), done: C.tasksDone(p) })) };
        const a = await aiJob({ purpose: 'map-restructure', turns, goalsNote: sh.querySelector('#rs-goals').value.trim(), about: (S.profile && S.profile.about) || '', map });
        busy = false; if (!sh.isConnected) return; b.disabled = false; b.textContent = 'Restructure';
        if (a.ok && a.data) { res = { changes: C.restructureChanges(S.projects, refs, a.data), note: String(a.data.note || '').slice(0, 500) }; drawOut(); }
        else err(AI_WHY[a.reason] || AI_WHY.error);
      }
      if (x === 'apply' && res) {
        const keep = res.changes.filter((c, i) => sh.querySelector(`[data-rs="${i}"]`)?.checked);
        const catOf = c => { const par = c.parent && projItems().find(p => p.name.toLowerCase() === c.parent.toLowerCase()); return par ? par.cats : [(cats()[0] || {}).id]; };
        keep.forEach(c => { if (c.kind === 'proj-add') c.cats = catOf(c); });
        sheetRoot.innerHTML = '';
        change(['projects'], () => { C.applyRestructure(S.projects, keep, newId, new Date().toISOString()); }, keep.length + ' change' + (keep.length === 1 ? '' : 's') + ' kept');
      }
    });
  });
}
function toggleTaskDone(pid, tid, isDone) {
  change(['projects'], () => {
    const p = projItems().find(x => x.id === pid), t = p && (p.tasks || []).find(x => x.id === tid); if (!t) return;
    t.done = isDone; if (isDone) t.doneAt = new Date().toISOString(); else delete t.doneAt;
  }, isDone ? 'Done' : null);
}
document.addEventListener('click', e => {
  if (e.target.closest('#sheet-root')) return;
  const el = e.target.closest('[data-life]'); if (!el) return;
  const a = el.dataset.life, id = el.dataset.id;
  if (a === 'onboard') openOnboarding();
  if (a === 'open') openProject(id);
  if (a === 'add-proj') openProject(null, el.dataset.goal || null);
  if (a === 'add-goal') openGoal(null);
  if (a === 'edit-goal') openGoal(id);
  if (a === 'plan') openPlanDay(todayKey());
  if (a === 'plan-week') openPlanWeek();
  if (a === 'restructure') openRestructure();
});
document.addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && e.target.closest && e.target.closest('.life-graph [data-life]')) { e.preventDefault(); e.target.closest('[data-life]').dispatchEvent(new MouseEvent('click', { bubbles: true })); } });
document.addEventListener('change', e => { const c = e.target.closest && e.target.closest('[data-tdone]'); if (!c || e.target.closest('#sheet-root')) return; const [pid, tid] = c.dataset.tdone.split(':'); toggleTaskDone(pid, tid, c.checked); });

function openGoal(id) {
  S.projects ||= C.emptyDoc('projects');
  const g = id ? goalItems().find(x => x.id === id) : null;
  openSheet(`<div><h3>${g ? 'Goal' : 'New goal'}</h3><div class="sub">An outcome for the next 12 weeks. Three at most keeps it real.</div></div>
    <div class="field"><label for="g-name">Goal</label><input id="g-name" type="text" value="${esc(g ? g.name : '')}" placeholder="e.g. Launch course module one"></div>
    <div class="field"><label for="g-why">Why it matters (optional)</label><input id="g-why" type="text" value="${esc(g ? g.why || '' : '')}"></div>
    <div class="sheet-foot">${g ? '<button type="button" class="btn-text danger" data-x="del">Remove goal</button>' : ''}<span class="grow"></span><button type="button" class="btn-text" data-x="cancel">Cancel</button><button type="button" class="btn-primary" data-x="save">Save</button></div>`, sh => {
    sh.addEventListener('click', e => {
      const x = e.target.closest('[data-x]')?.dataset.x;
      if (x === 'cancel') closeSheet();
      if (x === 'del') { sheetRoot.innerHTML = ''; change(['projects'], () => { S.projects.goals = goalItems().filter(z => z.id !== id); projItems().forEach(p => { if (p.goalId === id) delete p.goalId; }); }, 'Goal removed. Its projects are kept.'); }
      if (x === 'save') {
        const name = sh.querySelector('#g-name').value.trim().slice(0, 100); if (!name) return;
        const why = sh.querySelector('#g-why').value.trim().slice(0, 200);
        sheetRoot.innerHTML = '';
        change(['projects'], () => { const cur = g && goalItems().find(z => z.id === g.id); if (cur) { cur.name = name; cur.why = why; } else S.projects.goals.push({ id: 'g-' + newId(), name, why, createdAt: new Date().toISOString() }); }, 'Saved');
      }
    });
  });
}
function openProject(id, goalId, parentId) {
  S.projects ||= C.emptyDoc('projects');
  const orig = id ? projItems().find(x => x.id === id) : null;
  const p = orig ? clone(orig) : { id: 'p-' + newId(), name: '', goal: '', goalId: goalId || undefined, parentId: parentId || undefined, focus: false, weeklyMin: 0, cats: [(cats()[0] || {}).id], nextStep: '', status: 'active', createdAt: new Date().toISOString(), tasks: [] };
  p.tasks ||= [];
  let sugg = null, busy = false, rw = null;
  const drawRw = sh => {
    const el = sh.querySelector('#pj-rwout'); if (!rw) { el.innerHTML = ''; return; }
    el.innerHTML = (rw.note ? `<p class="finding" style="margin:4px 0">${esc(rw.note)}</p>` : '') + (rw.changes.length ? rw.changes.map((c, i) => `<label class="pick"><input type="checkbox" data-rw="${i}" checked><span><div class="t">${esc(c.label)}</div>${c.sub ? `<div class="s">${esc(c.sub)}</div>` : ''}</span></label>`).join('') +
      '<button type="button" class="btn-ghost" data-x="rw-apply" style="justify-self:start">Apply ticked changes</button><p class="note">Applied changes still need Save.</p>' : '<p class="note">No changes suggested.</p>');
  };
  // Turns Claude's revised project into a list of separate changes you can keep or drop.
  const buildRework = (d, refMap) => {
    const ch = [], open = p.tasks.filter(t => !t.done);
    const nm = String(d.name || '').trim().slice(0, 60), pu = String(d.purpose || '').trim().slice(0, 200), wk = Math.round((+d.weeklyHours || 0) * 60);
    if (nm && nm !== p.name) ch.push({ kind: 'name', v: nm, label: 'Rename to “' + nm + '”', sub: 'Was “' + p.name + '”' });
    if (pu && pu !== (p.goal || '')) ch.push({ kind: 'purpose', v: pu, label: 'What it’s for: ' + pu, sub: p.goal ? 'Was: ' + p.goal : '' });
    if (wk && wk !== (p.weeklyMin || 0)) ch.push({ kind: 'weekly', v: wk, label: fmtD(wk) + ' a week', sub: p.weeklyMin ? 'Was ' + fmtD(p.weeklyMin) : 'Not set before' });
    const order = [], used = new Set();
    for (const t of (d.tasks || []).slice(0, 12)) {
      const name = String(t.name || '').trim().slice(0, 120); if (!name) continue;
      const dur = Math.max(15, Math.min(240, C.snap(+t.minutes || 60))), id = refMap[String(t.ref || '')], old = id && open.find(x => x.id === id);
      if (old && !used.has(old.id)) {
        used.add(old.id); order.push(old.id);
        if (old.t !== name || (old.dur || 60) !== dur) ch.push({ kind: 'edit', id: old.id, t: name, dur, label: 'Change: ' + name + ' · ' + fmtD(dur), sub: 'Was: ' + old.t + ' · ' + fmtD(old.dur || 60) });
      } else { const nid = 't-' + newId(); order.push(nid); ch.push({ kind: 'add', id: nid, t: name, dur, label: 'Add: ' + name + ' · ' + fmtD(dur) }); }
    }
    for (const t of open) if (!used.has(t.id)) ch.push({ kind: 'remove', id: t.id, label: 'Remove: ' + t.t, sub: 'Not in the reworked plan' });
    return { changes: ch, order, note: String(d.note || '').slice(0, 300) };
  };
  const draw = sh => {
    sh.querySelector('#pj-tasks').innerHTML = p.tasks.map((t, i) => `<div class="task${t.done ? ' done' : ''}"><input type="checkbox" data-ti="${i}"${t.done ? ' checked' : ''} aria-label="Done: ${esc(t.t)}"><span class="tt">${esc(t.t)}</span><span class="dur">${fmtD(t.dur || 60)}</span><button type="button" class="icon-btn" data-tdel="${i}" aria-label="Remove ${esc(t.t)}" style="width:32px;height:32px"><svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M5 5l10 10M15 5 5 15"/></svg></button></div>`).join('') || '<p class="note">No tasks yet.</p>';
    sh.querySelector('#pj-sugg').innerHTML = sugg ? (sugg.length ? sugg.map((t, i) => `<label class="pick"><input type="checkbox" data-si="${i}" checked><span><div class="t">${esc(t.name)}</div><div class="s">${fmtD(t.dur)}</div></span></label>`).join('') + '<button type="button" class="btn-ghost" data-x="sugg-add" style="justify-self:start">Add ticked</button>' : '<p class="note">No new suggestions right now.</p>') : '';
  };
  const kids = orig ? C.childrenOf(orig.id, projItems()) : [];
  const parOpts = `<option value="">None, it's a main project</option>` + projItems().filter(x => !x.parentId && x.id !== p.id).map(x => `<option value="${x.id}"${p.parentId === x.id ? ' selected' : ''}>${esc(x.name)}</option>`).join('');
  const goalOpts = `<option value="">No goal</option>` + goalItems().map(g => `<option value="${g.id}"${p.goalId === g.id ? ' selected' : ''}>${esc(g.name)}</option>`).join('');
  openSheet(`<div><h3>${orig ? 'Project' : 'New project'}</h3></div>
    <div class="field"><label for="pj-name">Name</label><input id="pj-name" type="text" value="${esc(p.name)}" placeholder="e.g. Course"></div>
    <div class="two"><div class="field"><label for="pj-goal">Serves goal</label><select id="pj-goal">${goalOpts}</select></div>
      <div class="field"><label for="pj-cat">Category</label><select id="pj-cat">${cats().map(c => `<option value="${c.id}"${(p.cats || [])[0] === c.id ? ' selected' : ''}>${esc(c.name)}</option>`).join('')}</select></div></div>
    <div class="field"><label for="pj-par">Part of</label>${kids.length ? `<p class="note" style="margin:0">Main project with ${kids.length} sub-project${kids.length === 1 ? '' : 's'}: ${kids.map(k => esc(k.name)).join(', ')}</p>` : `<select id="pj-par">${parOpts}</select><span class="note">A sub-project serves its main project's goal.</span>`}</div>
    <div class="field"><label for="pj-what">What it's for (optional)</label><input id="pj-what" type="text" value="${esc(p.goal || '')}"></div>
    <div class="two"><div class="field"><label for="pj-week">Hours a week you intend</label><select id="pj-week">${[0, 1, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 30].map(h => `<option value="${h * 60}"${(p.weeklyMin || 0) === h * 60 ? ' selected' : ''}>${h ? h + 'h' : 'Not set'}</option>`).join('')}</select></div>
      <div class="field"><span class="lab">&nbsp;</span><label class="switch"><span>Focus this season</span><input type="checkbox" id="pj-focus"${p.focus ? ' checked' : ''}></label></div></div>
    <div class="field"><span class="lab">Tasks</span><div id="pj-tasks"></div>
      <form class="qa" id="pj-add" autocomplete="off" style="margin:0"><input id="pj-add-in" type="text" placeholder="Add a task, e.g. Outline lesson one 45m" aria-label="Add a task"><button class="btn-ghost" type="submit">Add</button></form>
      <button type="button" class="btn-text" data-x="sugg" style="justify-self:start">Suggest next tasks</button><div id="pj-sugg"></div></div>
    <div class="field"><span class="lab">Rework with AI</span>
      <textarea id="pj-rw" class="answer" rows="2" placeholder="What don't you like about this setup? e.g. tasks are too big, I want to focus on filming first"></textarea>
      <button type="button" class="btn-ghost" data-x="rework" style="justify-self:start">Rework it</button><div id="pj-rwout"></div></div>
    <div class="err" id="pj-err" hidden></div>
    <div class="sheet-foot">${orig ? `<button type="button" class="btn-text" data-x="pause">${p.status === 'paused' ? 'Resume' : 'Pause'}</button><button type="button" class="btn-text danger" data-x="del">Delete</button>` : ''}${orig && !p.parentId ? '<button type="button" class="btn-text" data-x="sub">+ Sub-project</button>' : ''}<span class="grow"></span><button type="button" class="btn-text" data-x="cancel">Cancel</button><button type="button" class="btn-primary" data-x="save">Save</button></div>`, sh => {
    draw(sh);
    const goalSel = sh.querySelector('#pj-goal'), parSel = sh.querySelector('#pj-par');
    const syncGoal = () => { const par = parSel && parSel.value && projItems().find(x => x.id === parSel.value); goalSel.disabled = !!par; if (par) goalSel.value = par.goalId || ''; };
    if (parSel) { parSel.addEventListener('change', syncGoal); syncGoal(); }
    const readForm = () => {
      p.name = sh.querySelector('#pj-name').value.trim().slice(0, 60); p.goal = sh.querySelector('#pj-what').value.trim().slice(0, 200);
      const g = sh.querySelector('#pj-goal').value; if (g) p.goalId = g; else delete p.goalId;
      const par = sh.querySelector('#pj-par'); if (par) { if (par.value) p.parentId = par.value; else delete p.parentId; }
      p.cats = [sh.querySelector('#pj-cat').value]; p.weeklyMin = +sh.querySelector('#pj-week').value; p.focus = sh.querySelector('#pj-focus').checked;
    };
    sh.querySelector('#pj-add').addEventListener('submit', e => { e.preventDefault(); const inp = sh.querySelector('#pj-add-in'), v = inp.value.trim(); if (!v) return; const it = parseItem(v); p.tasks.push({ id: 't-' + newId(), t: it.t.slice(0, 120), dur: it.dur }); inp.value = ''; draw(sh); inp.focus(); });
    sh.addEventListener('change', e => { const i = e.target.dataset.ti; if (i != null) { const t = p.tasks[+i]; t.done = e.target.checked; if (t.done) t.doneAt = new Date().toISOString(); else delete t.doneAt; draw(sh); } });
    sh.addEventListener('click', async e => {
      const td = e.target.closest('[data-tdel]'); if (td) { p.tasks.splice(+td.dataset.tdel, 1); draw(sh); return; }
      const x = e.target.closest('[data-x]')?.dataset.x; if (!x) return;
      const err = m => { const el = sh.querySelector('#pj-err'); el.hidden = !m; el.textContent = m || ''; };
      if (x === 'cancel') closeSheet();
      if (x === 'sugg') {
        readForm(); if (!p.name) return err('Give the project a name first.');
        if (busy) return; busy = true; const b = e.target.closest('[data-x]'); b.textContent = 'Thinking…';
        const a = await aiCall('POST', { purpose: 'project-tasks', about: (S.profile && S.profile.about) || '', project: { name: p.name, goal: p.goal || (goalItems().find(g => g.id === p.goalId) || {}).name || '', done: p.tasks.filter(t => t.done).map(t => t.t), open: p.tasks.filter(t => !t.done).map(t => t.t) } });
        busy = false; if (!sh.isConnected) return; b.textContent = 'Suggest next tasks';
        if (a.ok && a.data) { sugg = (a.data.tasks || []).slice(0, 6).map(t => ({ name: String(t.name).slice(0, 120), dur: Math.max(15, Math.min(240, C.snap(+t.minutes || 60))) })); err(''); draw(sh); }
        else err(AI_WHY[a.reason] || AI_WHY.error);
      }
      if (x === 'rework') {
        readForm(); const ask = sh.querySelector('#pj-rw').value.trim();
        if (!p.name) return err('Give the project a name first.');
        if (!ask) return err('Say what you’d like changed first.');
        if (busy) return; busy = true; err(''); const b = e.target.closest('[data-x]'); b.disabled = true; b.textContent = 'Claude is reworking it…';
        const open = p.tasks.filter(t => !t.done), refMap = {}; open.forEach((t, i) => { refMap['r' + (i + 1)] = t.id; });
        const a = await aiJob({ purpose: 'project-rework', ask, about: (S.profile && S.profile.about) || '', goals: goalItems().map(g => g.name),
          project: { name: p.name, purpose: p.goal || '', goal: (goalItems().find(g => g.id === p.goalId) || {}).name || '', weeklyHours: (p.weeklyMin || 0) / 60, open: open.map((t, i) => ({ ref: 'r' + (i + 1), name: t.t, minutes: t.dur || 60 })), done: p.tasks.filter(t => t.done).map(t => t.t) } });
        busy = false; if (!sh.isConnected) return; b.disabled = false; b.textContent = 'Rework it';
        if (a.ok && a.data) { rw = buildRework(a.data, refMap); drawRw(sh); } else err(AI_WHY[a.reason] || AI_WHY.error);
      }
      if (x === 'rw-apply' && rw) {
        const keep = rw.changes.filter((c, i) => { const box = sh.querySelector(`[data-rw="${i}"]`); return box && box.checked; });
        for (const c of keep) {
          if (c.kind === 'name') sh.querySelector('#pj-name').value = c.v;
          if (c.kind === 'purpose') sh.querySelector('#pj-what').value = c.v;
          if (c.kind === 'weekly') { const sel = sh.querySelector('#pj-week'); if (![...sel.options].some(o => +o.value === c.v)) sel.insertAdjacentHTML('beforeend', `<option value="${c.v}">${fmtD(c.v)}</option>`); sel.value = String(c.v); }
          if (c.kind === 'edit') { const t = p.tasks.find(z => z.id === c.id); if (t) { t.t = c.t; t.dur = c.dur; } }
          if (c.kind === 'add') p.tasks.push({ id: c.id, t: c.t, dur: c.dur });
          if (c.kind === 'remove') p.tasks = p.tasks.filter(z => z.id !== c.id);
        }
        // Open tasks follow the reworked order; done tasks stay where they were, untouched.
        const pos = id => { const i = rw.order.indexOf(id); return i < 0 ? 1e6 : i; };
        const done = p.tasks.filter(t => t.done), open = p.tasks.filter(t => !t.done).sort((a2, b2) => pos(a2.id) - pos(b2.id));
        p.tasks = done.concat(open); readForm(); rw = null; sh.querySelector('#pj-rw').value = ''; draw(sh); drawRw(sh);
        err(''); toast(keep.length + ' change' + (keep.length === 1 ? '' : 's') + ' applied. Tap Save to keep them.');
      }
      if (x === 'sugg-add') { (sugg || []).forEach((t, i) => { const box = sh.querySelector(`[data-si="${i}"]`); if (box && box.checked) p.tasks.push({ id: 't-' + newId(), t: t.name, dur: t.dur }); }); sugg = null; draw(sh); }
      if (x === 'pause') { readForm(); p.status = p.status === 'paused' ? 'active' : 'paused'; sheetRoot.innerHTML = ''; change(['projects'], () => { const cur = projItems().find(z => z.id === p.id); if (cur) Object.assign(cur, p); }, p.status === 'paused' ? 'Paused. Nothing is lost.' : 'Resumed'); }
      if (x === 'sub') { sheetRoot.innerHTML = ''; openProject(null, orig.goalId, orig.id); }
      if (x === 'del') { sheetRoot.innerHTML = ''; change(['projects'], () => { S.projects.items = projItems().filter(z => z.id !== p.id); projItems().forEach(z => { if (z.parentId === p.id) delete z.parentId; }); }, 'Deleted ' + (orig.name || 'project') + (kids.length ? '. Its sub-projects are kept.' : '')); }
      if (x === 'save') {
        readForm(); if (!p.name) return err('Give the project a name.');
        sheetRoot.innerHTML = '';
        // The map may have been reloaded while this sheet was open (sync, or coming back to the app), so write into the current copy.
        change(['projects'], () => { S.projects ||= C.emptyDoc('projects'); const cur = projItems().find(z => z.id === p.id); if (cur) { for (const k of Object.keys(cur)) delete cur[k]; Object.assign(cur, p); } else S.projects.items.push(p); C.normalizeTree(S.projects); }, 'Saved');
      }
    });
  });
}

/* ---------- Plan my day: pick from your map, Meridian places it in your free time ---------- */
function planGaps(k) {
  const n = now(), dayFrom = 600, from = k === n.key ? Math.max(dayFrom, Math.ceil((n.min + 5) / 15) * 15) : dayFrom;
  return from < 1380 ? C.freeGaps(S.days, k, TZ, n, from, 1380, 15) : [];
}
// Task refs already on a dial from today on, so a planner doesn't place the same task twice.
function plannedTaskRefs(skipIds = []) {
  const out = new Set(), t = todayKey();
  for (let i = 0; i < 14; i++) for (const b of (S.days[addDays(t, i)] && S.days[addDays(t, i)].plan) || []) if (b.task && !skipIds.includes(b.id)) out.add('t:' + b.task.p + ':' + b.task.id);
  return out;
}
function planCandidates(k) {
  const goals = goalItems(), onDial = plannedTaskRefs();
  const tasks = C.openTasks(S.projects).filter(t => !onDial.has('t:' + t.projectId + ':' + t.id)).map(t => ({ ref: 't:' + t.projectId + ':' + t.id, name: t.t, project: t.project, goal: (goals.find(g => g.id === t.goalId) || {}).name || '', minutes: t.dur || 60, focus: t.focus, c: t.cats[0], task: { p: t.projectId, id: t.id } }));
  const inbox = (S.inbox.items || []).filter(i => !i.done).map(i => ({ ref: 'i:' + i.id, name: i.t, project: '', goal: '', minutes: i.dur || 60, focus: false, due: !!(i.due && i.due <= k), c: i.c, inbox: i.id }));
  return inbox.filter(i => i.due).concat(tasks, inbox.filter(i => !i.due));
}
// Without AI: due inbox items, then the next task of each focus project, then more, up to ~70% of free time.
function localPicks(cands, freeMin) {
  const picks = [], seen = new Set(); let used = 0; const cap = freeMin * 0.7;
  const take = c => { if (seen.has(c.ref) || used + c.minutes > cap) return; picks.push(c.ref); seen.add(c.ref); used += c.minutes; };
  cands.filter(c => c.due).forEach(take);
  const firstPer = {}; cands.filter(c => c.task && c.focus).forEach(c => { if (!firstPer[c.task.p]) { firstPer[c.task.p] = 1; take(c); } });
  return picks;
}
// Plan my day: a short chat. The quick AI (Gemini) picks from your map and puts the tasks on the dial itself.
// Ask for changes in your own words; "Undo this plan" takes all of it off again. Your own blocks are never moved.
function openPlanDay(k) {
  const cands = planCandidates(k), byRef = Object.fromEntries(cands.map(c => [c.ref, c]));
  const turns = []; let mine = [], busy = false, aiOff = false;
  const hmTxt = m => pad(Math.floor(m / 60) % 24) + ':' + pad(m % 60);
  // The plan can run past midnight (late sessions): blocks after midnight live on the next day's dial.
  const k2 = addDays(k, 1), both = [k, k2];
  const myBlocks = () => both.flatMap(kk => ((S.days[kk] && S.days[kk].plan) || []).filter(b => mine.includes(b.id)).map(b => kk === k ? b : { ...b, s: b.s + MIN, e: b.e + MIN }));
  const sync = () => { mine = myBlocks().map(b => b.id); };          // Undo elsewhere may have taken some away
  const refOf = b => b.task ? 't:' + b.task.p + ':' + b.task.id : b.inboxRef ? 'i:' + b.inboxRef : '';
  // Free time as if the AI's own blocks weren't there, from now (or 10 am) until you sleep, or 2 am.
  // Say a window ("11 pm to 1 am") and Meridian plans only inside it, even past your planned sleep; blocks you have there still count.
  let win = null;
  const winNow = () => {
    const n = now(), nowFrom = k === n.key ? Math.ceil((n.min + 5) / 15) * 15 : 0, days = { ...S.days };
    for (const kk of both) if (S.days[kk]) days[kk] = { ...S.days[kk], plan: S.days[kk].plan.filter(b => !mine.includes(b.id)) };
    if (win) return { days, n, from: Math.max(win.s, nowFrom), to: win.e };
    return { days, n, ...C.dayWindow(days, k, TZ, n, Math.max(600, nowFrom)) };
  };
  const gapsNow = () => { const w = winNow(); return w.from >= w.to ? [] : C.freeGaps(w.days, k, TZ, w.n, w.from, w.to, 15); };
  const winTxt = () => { const w = winNow(); return w.from >= w.to ? '' : fmtT(w.from % MIN) + ' to ' + fmtT(w.to % MIN); };
  const title = relLabel(k) ? relLabel(k).toLowerCase() : shortDate(k);
  openSheet(`<div><h3>Plan ${title}</h3><div class="sub" id="pc-sub"></div></div>
    <div class="chat" id="pc-chat" aria-live="polite"></div>
    <div id="pc-plan"></div>
    <div class="field"><label for="pc-in" class="lab">Change anything</label><textarea id="pc-in" class="answer" rows="2" placeholder="e.g. move gym later, lighter day, add the course"></textarea></div>
    <div class="sheet-foot"><button type="button" class="btn-text" data-x="clear" id="pc-clear" hidden>Undo this plan</button><span class="grow"></span><button type="button" class="btn-ghost" data-x="send">Send</button><button type="button" class="btn-primary" data-x="done">Done</button></div>`, sh => {
    const draw = waiting => {
      sync();
      const g = gapsNow(), free = g.reduce((a, x) => a + x.e - x.s, 0), used = myBlocks().reduce((a, b) => a + b.e - b.s, 0);
      sh.querySelector('#pc-sub').textContent = free ? fmtD(Math.max(0, free - used)) + ' free, ' + winTxt() + (used ? ' · ' + fmtD(used) + ' planned by Meridian' : '') : win ? 'Nothing free between ' + fmtT(win.s % MIN) + ' and ' + fmtT(win.e % MIN) : 'No free time left before you sleep';
      const chat = sh.querySelector('#pc-chat');
      chat.innerHTML = turns.map(x => `<div class="msg ${x.r}">${esc(x.t)}</div>`).join('') + (waiting ? '<div class="msg ai wait">Planning…</div>' : '');
      chat.scrollTop = chat.scrollHeight;
      const bl = myBlocks().slice().sort((x, y) => x.s - y.s);
      sh.querySelector('#pc-plan').innerHTML = bl.length ? `<div class="field"><span class="lab">On your dial</span>${bl.map(b => { const c = byRef[refOf(b)]; return `<div class="plan-row"><span class="dot" style="background:${cat(b.c).color}"></span><span><div class="t">${esc(b.t)}</div><div class="s note">${esc(c ? c.project || 'Inbox' : '')}${c && c.goal ? ' → ' + esc(c.goal) : ''}</div></span><span class="when num">${fmtR(b.s, b.e)}</span></div>`; }).join('')}</div>` : '';
      sh.querySelector('#pc-clear').hidden = !bl.length;
      sh.querySelector('#pc-in').disabled = aiOff; sh.querySelector('[data-x="send"]').disabled = aiOff || busy;
    };
    // Replaces Meridian's blocks with the new plan in one step (so the toast's Undo takes it all back).
    const apply = (placed, msg) => {
      change(both.map(kk => 'd-' + kk), () => {
        const keep = new Map();
        for (const kk of both) {
          const d = S.days[kk]; if (!d) continue;
          for (const b of d.plan.filter(b => mine.includes(b.id))) {
            const sh0 = kk === k ? 0 : MIN, hit = placed.find(p => !keep.has(p) && p.ref === refOf(b) && p.s === b.s + sh0 && p.e === b.e + sh0);
            if (hit) keep.set(hit, b.id); else logIt(kk, 'deleted', b, { from: 'ai' });
          }
          d.plan = d.plan.filter(b => !mine.includes(b.id) || [...keep.values()].includes(b.id));
        }
        const next = [...keep.values()];
        for (const p of placed) {
          if (keep.has(p)) continue;
          const c = byRef[p.ref], at = C.splitKey(k, p.s, p.e); if (!c || C.clash(occ(at.key, 'plan'), at.s, at.e)) continue;
          const blk = { id: newId(), s: at.s, e: at.e, c: c.c || (cats()[0] || {}).id, t: c.name.slice(0, 60) };
          if (c.task) blk.task = c.task; if (c.inbox) blk.inboxRef = c.inbox;
          ensureDay(at.key).plan.push(blk); next.push(blk.id); logIt(at.key, 'created', blk, { from: 'ai' });
        }
        mine = next;
      }, msg);
    };
    async function ask(text) {
      if (busy) return; busy = true;
      if (text) {
        turns.push({ r: 'me', t: text.slice(0, 600) });
        const w = C.parseWindow(text);
        if (w) win = w.s < 360 ? { s: w.s + MIN, e: w.e + MIN } : w;
        else if (/\b(rest of (the|my) day|whole day|all day|any ?time)\b/i.test(text)) win = null;
      }
      draw(true);
      const g = gapsNow(), freeMin = g.reduce((a, x) => a + x.e - x.s, 0), tr = S.settings.trader || {}, n = now();
      const yb = S.days[addDays(k, -1)] && S.days[addDays(k, -1)].review && S.days[addDays(k, -1)].review.better;
      const a = !cands.length || !freeMin ? { ok: false, reason: 'empty' } : await aiJob({ purpose: 'plan-chat', plan: {
        date: longDate(k), nowTime: k === n.key ? hmTxt(n.min) : '', window: win ? hmTxt(win.s) + '–' + hmTxt(win.e) : '', better: yb || '', trader: !!tr.on, gaps: g.map(x => hmTxt(x.s) + '–' + hmTxt(x.e)), freeMin,
        planned: vis(k, 'plan').filter(b => !b.closed && !mine.includes(b.id)).map(b => nameOf(b) + ' ' + fmtR(b.s, b.e)), goals: goalItems().map(x => x.name),
        candidates: cands.slice(0, 60).map(c => ({ ref: c.ref, name: c.name, project: c.project, goal: c.goal, minutes: c.minutes, focus: c.focus, due: c.due })),
        current: myBlocks().map(b => ({ ref: refOf(b), start: hmTxt(b.s), end: hmTxt(b.e) })).filter(x => x.ref), turns } });
      busy = false; if (!sh.isConnected) return;
      if (a.ok && a.data && Array.isArray(a.data.blocks)) {
        const fit = C.fitPlanBlocks(g, a.data.blocks, r => (byRef[r] || {}).minutes || 0);
        let reply = String(a.data.reply || '').slice(0, 500) || (fit.placed.length ? 'Here’s your plan.' : 'I couldn’t find anything that fits.');
        if (fit.skipped.length && fit.placed.length) reply += ' (' + fit.skipped.length + ' didn’t fit and was left out.)';
        turns.push({ r: 'ai', t: reply });
        apply(fit.placed, fit.placed.length ? (mine.length ? 'Plan updated' : 'Planned ' + fit.placed.length + ' task' + (fit.placed.length === 1 ? '' : 's')) : (mine.length ? 'Plan cleared' : null));
      } else if (a.reason === 'empty') {
        turns.push({ r: 'ai', t: !cands.length ? 'Your map has no open tasks yet. Add some in Life, or let Meridian get to know you.' : win ? 'Nothing is free between ' + fmtT(win.s % MIN) + ' and ' + fmtT(win.e % MIN) + ' on your dial. Move or shorten what’s there, or give me another window.' : 'There’s no free time left before you sleep. Tell me a window, like “11 pm to 1 am”, and I’ll plan inside it.' });
      } else if (!turns.some(x => x.r === 'ai')) {
        // No AI: place a simple plan anyway (due items, then the next task of each focus project). Undo takes it back.
        aiOff = a.reason === 'off' || a.reason === 'local' || a.reason === 'budget';
        const picks = localPicks(cands, freeMin).map(r => ({ id: r, dur: byRef[r].minutes })), pl = C.placeTasks(g, picks, 10);
        turns.push({ r: 'ai', t: (AI_WHY[a.reason] || AI_WHY.error) + (pl.placed.length ? ' I placed the next task of each focus project instead.' : '') });
        apply(pl.placed.map(p => ({ ref: p.id, s: p.s, e: p.e })), pl.placed.length ? 'Planned ' + pl.placed.length : null);
      } else turns.push({ r: 'ai', t: (AI_WHY[a.reason] || AI_WHY.error) + ' Your plan is unchanged.' });
      draw();
    }
    const send = () => { const inp = sh.querySelector('#pc-in'), t = inp.value.trim(); if (!t || busy || aiOff) return; inp.value = ''; ask(t); };
    sh.addEventListener('click', e => {
      const x = e.target.closest('[data-x]')?.dataset.x; if (!x) return;
      if (x === 'send') send();
      if (x === 'clear') { sync(); if (!mine.length) return; const n = mine.length; apply([], 'Removed ' + n + ' block' + (n === 1 ? '' : 's')); turns.push({ r: 'ai', t: 'I took my plan off the dial. Ask again any time.' }); draw(); }
      if (x === 'done') {
        sync(); const placedInbox = myBlocks().map(b => b.inboxRef).filter(Boolean);
        sheetRoot.innerHTML = '';
        if (placedInbox.length) { S.inbox.items = S.inbox.items.filter(i => !placedInbox.includes(i.id)); save('inbox'); }
        S.sel = k; S.view = 'day'; render();
      }
    });
    sh.querySelector('#pc-in').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } });
    addMic(sh, sh.querySelector('#pc-in'));
    draw(); ask('');
  });
}

// Plan my week: Meridian asks what's coming up, then the quick AI fills each day from your map.
// Plan my day stays the quick re-plan when a day changes. Undo takes the whole week's plan off; your own blocks never move.
function openPlanWeek() {
  const n0 = now(), start = n0.min >= 21 * 60 ? addDays(n0.key, 1) : n0.key, keys = Array.from({ length: 7 }, (_, i) => addDays(start, i));
  const cands = planCandidates(start), byRef = Object.fromEntries(cands.map(c => [c.ref, c]));
  const projOf = c => c && c.task && projItems().find(p => p.id === c.task.p);
  const turns = [{ r: 'ai', t: 'Before I plan ' + shortDate(keys[0]) + ' to ' + shortDate(keys[6]) + ': anything coming up? Appointments, travel, family plans, days off, or a day you want lighter. Give times where you know them.' }];
  let mine = [], busy = false, aiOff = false;
  const hmTxt = m => pad(Math.floor(m / 60) % 24) + ':' + pad(m % 60);
  // A week plan can run past midnight: a block before 10 am on the next dial belongs to the evening before.
  const keysX = keys.concat(addDays(keys[6], 1));
  const allMine = () => keysX.flatMap(kk => ((S.days[kk] && S.days[kk].plan) || []).filter(b => mine.includes(b.id)).map(b => {
    const prev = addDays(kk, -1), late = b.s < 600 && keys.includes(prev);
    return { k: late ? prev : kk, kk, b: late ? { ...b, s: b.s + MIN, e: b.e + MIN } : b };
  })).filter(x => keys.includes(x.k));
  const sync = () => { mine = allMine().map(x => x.b.id); };
  const refOf = b => b.task ? 't:' + b.task.p + ':' + b.task.id : b.inboxRef ? 'i:' + b.inboxRef : '';
  // Free time from 10 am (or now) until you sleep, or 2 am, as if Meridian's own blocks weren't there.
  const gapsFor = k => {
    const n = now(), from = k === n.key ? Math.max(600, Math.ceil((n.min + 5) / 15) * 15) : 600, days = { ...S.days };
    for (const kk of [k, addDays(k, 1)]) if (S.days[kk]) days[kk] = { ...S.days[kk], plan: S.days[kk].plan.filter(b => !mine.includes(b.id)) };
    const w = C.dayWindow(days, k, TZ, n, from); if (w.from >= w.to) return [];
    return C.freeGaps(days, k, TZ, n, w.from, w.to, 15);
  };
  openSheet(`<div><h3>Plan my week</h3><div class="sub" id="pw-sub"></div></div>
    <div class="chat" id="pw-chat" aria-live="polite"></div>
    <div id="pw-plan"></div>
    <div class="field"><label for="pw-in" class="lab">Your answer</label><textarea id="pw-in" class="answer" rows="2" placeholder="e.g. Dentist Tuesday 3 pm, Friday off, keep Sunday light"></textarea>
      <button type="button" class="btn-text" data-x="nothing" id="pw-nothing" style="justify-self:start">Nothing special, plan it</button></div>
    <div class="sheet-foot"><button type="button" class="btn-text" data-x="clear" id="pw-clear" hidden>Undo this week’s plan</button><span class="grow"></span><button type="button" class="btn-ghost" data-x="send">Send</button><button type="button" class="btn-primary" data-x="done">Done</button></div>`, sh => {
    const draw = waiting => {
      sync();
      const used = allMine().reduce((a, x) => a + x.b.e - x.b.s, 0), free = keys.reduce((a, k) => a + gapsFor(k).reduce((z, g) => z + g.e - g.s, 0), 0);
      sh.querySelector('#pw-sub').textContent = shortDate(keys[0]) + ' – ' + shortDate(keys[6]) + ' · ' + fmtD(Math.max(0, free - used)) + ' free' + (used ? ' · ' + fmtD(used) + ' planned by Meridian' : '');
      const chat = sh.querySelector('#pw-chat');
      chat.innerHTML = turns.map(x => `<div class="msg ${x.r}">${esc(x.t)}</div>`).join('') + (waiting ? '<div class="msg ai wait">Planning your week…</div>' : '');
      chat.scrollTop = chat.scrollHeight;
      const by = keys.map(k => ({ k, bl: allMine().filter(x => x.k === k).map(x => x.b).sort((a, b) => a.s - b.s) })).filter(d => d.bl.length);
      sh.querySelector('#pw-plan').innerHTML = by.length ? `<div class="field"><span class="lab">On your dials</span>${by.map(d => `<div class="pw-day"><div class="pw-dh">${esc(relLabel(d.k) || longDate(d.k))}</div>${d.bl.map(b => `<div class="plan-row"><span class="dot" style="background:${cat(b.c).color}"></span><span><div class="t">${esc(b.t)}</div>${b.event ? '<div class="s note">Event</div>' : (byRef[refOf(b)] ? `<div class="s note">${esc(byRef[refOf(b)].project || 'Inbox')}</div>` : '')}</span><span class="when num">${fmtR(b.s, b.e)}</span></div>`).join('')}</div>`).join('')}</div>` : '';
      sh.querySelector('#pw-clear').hidden = !by.length;
      sh.querySelector('#pw-nothing').hidden = turns.length > 1;
      sh.querySelector('#pw-in').disabled = aiOff; sh.querySelector('[data-x="send"]').disabled = aiOff || busy;
      sh.querySelector('label[for="pw-in"]').textContent = turns.length > 1 ? 'Change anything' : 'Your answer';
    };
    // Replaces Meridian's blocks across the week in one step, so the toast's Undo takes it all back.
    const apply = (plan, msg) => {
      change(keysX.map(k => 'd-' + k), () => {
        const next = [], cur = allMine(), drop = new Set();
        for (const k of keys) {
          const want = plan.filter(p => p.day === k);
          for (const { b } of cur.filter(x => x.k === k)) {
            const hit = want.find(p => !p.done && p.s === b.s && p.e === b.e && (p.ref ? p.ref === refOf(b) : b.event && p.name === b.t));
            if (hit) { hit.done = true; next.push(b.id); } else drop.add(b.id);
          }
        }
        for (const { kk, b } of cur) if (drop.has(b.id)) { const d = S.days[kk]; d.plan = d.plan.filter(x => x.id !== b.id); logIt(kk, 'deleted', b, { from: 'ai' }); }
        for (const p of plan) {
          const at = C.splitKey(p.day, p.s, p.e);
          if (p.done || C.clash(occ(at.key, 'plan'), at.s, at.e)) continue;
          let blk;
          if (p.ref) { const c = byRef[p.ref]; if (!c) continue; blk = { id: newId(), s: at.s, e: at.e, c: c.c || (cats()[0] || {}).id, t: c.name.slice(0, 60) }; if (c.task) blk.task = c.task; if (c.inbox) blk.inboxRef = c.inbox; }
          else blk = { id: newId(), s: at.s, e: at.e, c: C.guessCat(p.name, cats()) || catIdFor('Home'), t: p.name, event: true };
          ensureDay(at.key).plan.push(blk); next.push(blk.id); logIt(at.key, 'created', blk, { from: 'ai' });
        }
        mine = next;
      }, msg);
    };
    async function ask(text) {
      if (busy) return; busy = true;
      turns.push({ r: 'me', t: (text || 'Nothing special this week.').slice(0, 800) });
      draw(true);
      const gaps = Object.fromEntries(keys.map(k => [k, gapsFor(k)])), tr = S.settings.trader || {}, n = now();
      const yb = S.days[addDays(keys[0], -1)] && S.days[addDays(keys[0], -1)].review && S.days[addDays(keys[0], -1)].review.better;
      const a = !cands.length ? { ok: false, reason: 'empty' } : await aiJob({ purpose: 'plan-week', plan: {
        nowTime: keys[0] === n.key ? hmTxt(n.min) : '', trader: !!tr.on, goals: goalItems().map(g => g.name), better: yb || '',
        days: keys.map(k => ({ day: k, label: longDate(k), market: tr.on ? (C.marketDay(k).status === 'open' ? 'market day' : C.marketDay(k).label) : '', gaps: gaps[k].map(g => hmTxt(g.s) + '–' + hmTxt(g.e)),
          planned: vis(k, 'plan').filter(b => !b.closed && !mine.includes(b.id)).map(b => nameOf(b) + ' ' + fmtR(b.s, b.e)) })),
        candidates: cands.slice(0, 80).map(c => ({ ref: c.ref, name: c.name, project: c.project, goal: c.goal, minutes: c.minutes, focus: c.focus, weeklyMin: (projOf(c) || {}).weeklyMin || 0 })),
        current: allMine().map(({ k, b }) => ({ day: k, ref: refOf(b), name: b.event ? b.t : '', start: hmTxt(b.s), end: hmTxt(b.e) })), turns } });
      busy = false; if (!sh.isConnected) return;
      if (a.ok && a.data && Array.isArray(a.data.blocks)) {
        const fit = C.fitWeekPlan(gaps, a.data.blocks, a.data.events || [], r => (byRef[r] || {}).minutes || 0);
        const plan = fit.placed.concat(fit.events.map(e => ({ ...e, ref: '' })));
        let reply = String(a.data.reply || '').slice(0, 700) || (plan.length ? 'Here’s your week.' : 'I couldn’t find anything that fits.');
        if (fit.skipped.length && plan.length) reply += ' (' + fit.skipped.length + ' didn’t fit and ' + (fit.skipped.length === 1 ? 'was' : 'were') + ' left out.)';
        turns.push({ r: 'ai', t: reply });
        const had = mine.length;
        apply(plan, plan.length ? (had ? 'Week updated' : 'Planned ' + fit.placed.length + ' tasks across the week') : (had ? 'Week plan cleared' : null));
      } else if (a.reason === 'empty') turns.push({ r: 'ai', t: 'Your map has no open tasks to plan yet. Add some in Life, or let Meridian get to know you.' });
      else if (!mine.length) {
        // No AI: spread the next task of each focus project over the week. Undo takes it back.
        aiOff = a.reason === 'off' || a.reason === 'local' || a.reason === 'budget';
        const plan = [], left = cands.slice();
        for (const k of keys) { const g = gapsFor(k), free = g.reduce((z, x) => z + x.e - x.s, 0), picks = localPicks(left, free * 0.6).slice(0, 3); const pl = C.placeTasks(g, picks.map(r => ({ id: r, dur: byRef[r].minutes })), 10); for (const p of pl.placed) { plan.push({ day: k, ref: p.id, s: p.s, e: p.e }); left.splice(left.findIndex(c => c.ref === p.id), 1); } }
        turns.push({ r: 'ai', t: (AI_WHY[a.reason] || AI_WHY.error) + (plan.length ? ' I spread your focus projects’ next tasks over the week instead. Events you mentioned aren’t added; put those on the dial yourself.' : '') });
        apply(plan, plan.length ? 'Planned ' + plan.length + ' tasks across the week' : null);
      } else turns.push({ r: 'ai', t: (AI_WHY[a.reason] || AI_WHY.error) + ' Your week is unchanged.' });
      draw();
    }
    const send = () => { const inp = sh.querySelector('#pw-in'), t = inp.value.trim(); if (!t || busy || aiOff) return; inp.value = ''; ask(t); };
    sh.addEventListener('click', e => {
      const x = e.target.closest('[data-x]')?.dataset.x; if (!x) return;
      if (x === 'send') send();
      if (x === 'nothing' && !busy) ask('');
      if (x === 'clear') { sync(); if (!mine.length) return; const n = mine.length; apply([], 'Removed ' + n + ' block' + (n === 1 ? '' : 's')); turns.push({ r: 'ai', t: 'I took this week’s plan off your dials. Ask again any time.' }); draw(); }
      if (x === 'done') {
        sync(); const placedInbox = allMine().map(x2 => x2.b.inboxRef).filter(Boolean);
        sheetRoot.innerHTML = '';
        if (placedInbox.length) { S.inbox.items = S.inbox.items.filter(i => !placedInbox.includes(i.id)); save('inbox'); }
        S.sel = keys[0]; S.view = 'day'; render();
      }
    });
    sh.querySelector('#pw-in').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } });
    addMic(sh, sh.querySelector('#pw-in'));
    draw(); setTimeout(() => sh.querySelector('#pw-in')?.focus(), 50);
  });
}

/* ---------- settings ---------- */
function urlB64(b64) { const p = '='.repeat((4 - b64.length % 4) % 4), raw = atob((b64 + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from([...raw].map(c => c.charCodeAt(0))); }
const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const standalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
async function pushStatus() {
  if (mode !== 'cloud') return { ok: false, text: 'Sign in first.' };
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return { ok: false, text: isIOS() && !standalone() ? 'On iPhone and iPad: tap Share, then "Add to Home Screen", and open Meridian from your Home Screen to turn notifications on.' : 'This browser can’t receive notifications.' };
  if (Notification.permission === 'denied') return { ok: false, text: 'Notifications are blocked for Meridian. Allow them in your device settings.' };
  try { const reg = await navigator.serviceWorker.ready; const sub = await reg.pushManager.getSubscription(); return { ok: true, on: !!sub && Notification.permission === 'granted' }; } catch (_) { return { ok: true, on: false }; }
}
async function enablePush() {
  try {
    const perm = await Notification.requestPermission(); if (perm !== 'granted') { toast('Notifications were not allowed'); return false; }
    const reg = await navigator.serviceWorker.ready;
    const r = await fetch('/api/push-key', { cache: 'no-store' }); const j = await r.json(); if (!j.publicKey) { toast(j.error || 'The server isn’t ready for notifications yet'); return false; }
    let sub = await reg.pushManager.getSubscription(); if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64(j.publicKey) });
    const js = sub.toJSON();
    const { error } = await sb.from('push_subs').upsert({ endpoint: js.endpoint, user_id: uid, sub: js, tz: TZ });
    if (error) { toast('Could not save this device: ' + error.message); return false; }
    toast('Notifications are on for this device'); return true;
  } catch (e) {
    console.warn(e);
    // Brave turns off the push service by default.
    if (navigator.brave) toast('Brave blocks notifications until you switch on “Use Google services for push messaging” in Brave Settings › Privacy and security. Then try again.');
    else toast('Could not turn on notifications: ' + (e.message || e));
    return false;
  }
}
async function testPush() {
  const { data } = await sb.auth.getSession(); const tok = data.session && data.session.access_token;
  const r = await fetch('/api/push-test', { method: 'POST', headers: { authorization: 'Bearer ' + tok } }); const j = await r.json().catch(() => ({}));
  toast(r.ok ? 'Test sent to ' + j.sent + ' device' + (j.sent === 1 ? '' : 's') : (j.error || 'Test failed'));
}
/* ---------- AI (server-side only; the app works without it) ---------- */
let aiCall = async function (method, body) {
  if (mode !== 'cloud' || !sb) return { ok: false, reason: 'local' };
  try {
    const { data } = await sb.auth.getSession(); const tok = data.session && data.session.access_token;
    const r = await fetch('/api/ai', { method, headers: { authorization: 'Bearer ' + tok, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return await r.json().catch(() => ({ ok: false, reason: 'error' }));
  } catch (_) { return { ok: false, reason: 'offline' }; }
}
// Long jobs (onboarding) run in the background on the server; the answer lands in a docs row we read, then delete.
let aiJob = async function (body) {
  if (mode !== 'cloud' || !sb) return { ok: false, reason: 'local' };
  const jobId = newId() + newId(), id = 'job-' + jobId;
  try {
    const { data } = await sb.auth.getSession(); const tok = data.session && data.session.access_token;
    const r = await fetch('/api/ai-job-background', { method: 'POST', headers: { authorization: 'Bearer ' + tok, 'content-type': 'application/json' }, body: JSON.stringify({ ...body, jobId }) });
    if (!r.ok && r.status !== 202) return { ok: false, reason: 'error' };
  } catch (_) { return { ok: false, reason: 'offline' }; }
  const t0 = Date.now();
  while (Date.now() - t0 < 5 * 60 * 1000) {
    await new Promise(res => setTimeout(res, Date.now() - t0 < 30000 ? 1500 : 3000));
    try {
      const { data: row } = await sb.from('docs').select('body').eq('id', id).maybeSingle();
      if (row && row.body && row.body.status === 'done') { sb.from('docs').delete().eq('id', id).then(() => {}, () => {}); return row.body.result || { ok: false, reason: 'error' }; }
    } catch (_) {}
  }
  return { ok: false, reason: 'error' };
}
/* ---------- Voice notes: record here, write it down on the server (Web Speech is unreliable on iPhone) ---------- */
const MIC_TYPES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg']; // Chrome: webm; iPhone Safari: mp4
let transcribeCall = async function (blob) {
  if (mode !== 'cloud' || !sb) return { ok: false, reason: 'local' };
  try {
    const { data } = await sb.auth.getSession(); const tok = data.session && data.session.access_token;
    const r = await fetch('/api/transcribe', { method: 'POST', headers: { authorization: 'Bearer ' + tok, 'content-type': blob.type || 'audio/webm' }, body: blob });
    return await r.json().catch(() => ({ ok: false, reason: 'error' }));
  } catch (_) { return { ok: false, reason: 'offline' }; }
}
// A big mic button under a chat box. Tap to talk, tap to stop; the words land in the box so you can fix them, then Send.
function addMic(sh, inp) {
  if (!window.MediaRecorder || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return; // typing still works
  const row = document.createElement('div'); row.className = 'mic-row';
  row.innerHTML = '<button type="button" class="mic" aria-label="Speak instead of typing"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/></svg></button><span class="note mic-st">Tap to speak</span>';
  inp.after(row);
  const btn = row.querySelector('.mic'), st = row.querySelector('.mic-st');
  let rec = null, stream = null, chunks = [], t0 = 0, tick = null;
  const set = (state, text) => { btn.classList.toggle('on', state === 'rec'); btn.disabled = state === 'wait'; btn.setAttribute('aria-label', state === 'rec' ? 'Stop and write it down' : 'Speak instead of typing'); st.textContent = text; };
  const release = () => { clearInterval(tick); if (stream) stream.getTracks().forEach(t => t.stop()); stream = null; };
  const stop = () => { if (rec && rec.state !== 'inactive') rec.stop(); };
  const clock = () => { const s = Math.floor((Date.now() - t0) / 1000); return Math.floor(s / 60) + ':' + pad(s % 60); };
  async function start() {
    if (inp.disabled) return;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
    catch (e) { set('idle', e && e.name === 'NotAllowedError' ? 'The microphone is off for Meridian. Allow it in your phone’s settings, or type instead.' : 'Couldn’t reach the microphone. You can type instead.'); return; }
    if (!sh.isConnected) { release(); return; }
    const type = MIC_TYPES.find(t => MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(t));
    try { rec = new MediaRecorder(stream, type ? { mimeType: type } : undefined); } catch (_) { release(); set('idle', 'This browser can’t record. You can type instead.'); return; }
    chunks = [];
    rec.ondataavailable = e => { if (e.data && e.data.size) chunks.push(e.data); };
    rec.onstop = finish;
    rec.start(); t0 = Date.now(); set('rec', 'Listening 0:00 · tap to stop');
    tick = setInterval(() => { if (!sh.isConnected) return stop(); st.textContent = 'Listening ' + clock() + ' · tap to stop'; if (Date.now() - t0 >= 120000) stop(); }, 500);
  }
  async function finish() {
    const blob = new Blob(chunks, { type: (rec && rec.mimeType) || type0() }); rec = null; release();
    if (!sh.isConnected) return;
    set('wait', 'Writing it down…');
    const a = await transcribeCall(blob);
    if (!sh.isConnected) return;
    if (a.ok && a.text) { inp.value = (inp.value.trim() ? inp.value.trim() + ' ' : '') + a.text.slice(0, 600); inp.focus(); set('idle', 'Check it, then Send'); }
    else set('idle', a.ok ? 'I didn’t catch anything. Try again, or type.' : (AI_WHY[a.reason] || AI_WHY.error).replace(' Meridian keeps working as normal.', '') + ' You can type instead.');
  }
  const type0 = () => (chunks[0] && chunks[0].type) || 'audio/webm';
  btn.addEventListener('click', () => rec ? stop() : start());
}
const AI_WHY = { off: 'AI isn’t switched on yet. An AI key needs adding in Netlify.', budget: 'This month’s AI budget is used up. Meridian keeps working as normal.', busy: 'AI is busy right now. Try again in a minute.', offline: 'You’re offline. AI needs a connection.', local: 'AI needs you signed in.', declined: 'AI couldn’t answer that one.', error: 'AI didn’t answer. Meridian keeps working as normal.' };
const fmtTok = n => n >= 1e6 ? (n / 1e6).toFixed(n % 1e6 ? 1 : 0) + 'M' : n >= 1000 ? Math.round(n / 1000) + 'k' : String(n);
function openSettings() {
  const cs = cats().map(c => ({ ...c })), st = S.settings, nt = { start: true, checkin: true, shutdown: true, ...(st.notify || {}) }, tr = { ...C.DEFAULT_TRADER, ...(st.trader || {}) };
  const nyOpts = (sel, from, to) => { let o = ''; for (let m = from; m <= to; m += 15) o += `<option value="${m}"${m === sel ? ' selected' : ''}>${fmtT(m)} ET</option>`; return o; };
  const lenOpts = (sel, list) => list.map(m => `<option value="${m}"${m === sel ? ' selected' : ''}>${m ? fmtD(m) : 'None'}</option>`).join('');
  const drawCats = () => { sheetRoot.querySelector('#cat-list').innerHTML = cs.map((c, i) => `<div class="cat-row"><button type="button" class="swatch" data-sw="${i}" style="background:${c.color}" aria-label="Change colour of ${esc(c.name)}"></button><input type="text" data-cn="${i}" value="${esc(c.name)}" aria-label="Category name"><button type="button" class="icon-btn" data-cdel="${i}" aria-label="Remove ${esc(c.name)}"><svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M5 5l10 10M15 5 5 15"/></svg></button></div>`).join(''); };
  const drawTpls = () => { const tp = st.templates || []; sheetRoot.querySelector('#tpl-list').innerHTML = tp.length ? tp.map(p => `<div class="tpl-row"><span>${esc(p.name)} <span class="note">· ${p.blocks.length} blocks</span></span><button type="button" class="btn-text danger" data-tdel="${p.id}">Remove</button></div>`).join('') : '<p class="note">No templates. Open a day you like and choose "Save day as template".</p>'; };
  openSheet(`<div><h3>Settings</h3><div class="sub">${mode === 'cloud' ? 'Signed in as ' + esc(S.email || '') + ' · synced across your devices' : 'Saved on this device only'}</div></div>
    <div class="field"><h4>Notifications</h4><p class="note" id="push-status">Checking this device…</p><div class="row-actions" id="push-actions"></div>
      <label class="switch"><span>When a block starts</span><input type="checkbox" id="n-start"${nt.start ? ' checked' : ''}></label>
      <label class="switch"><span>Check-in when a block ends</span><input type="checkbox" id="n-checkin"${nt.checkin ? ' checked' : ''}></label>
      <label class="switch"><span>Evening shutdown</span><input type="checkbox" id="n-shutdown"${nt.shutdown ? ' checked' : ''}></label>
      <div class="field"><label for="n-at">Shutdown time</label><select id="n-at">${timeOpts(st.shutdownAt ?? 1305, 960, 1425)}</select></div></div>
    <div class="field"><h4>Trading</h4>
      <label class="switch"><span>Trader mode<br><span class="note">Shows the New York open on each market day</span></span><input type="checkbox" id="tr-on"${tr.on ? ' checked' : ''}></label>
      <div class="two"><div class="field"><label for="tr-open">Session starts (New York time)</label><select id="tr-open">${nyOpts(tr.openNy, 240, 960)}</select></div>
        <div class="field"><label for="tr-end">Session ends (New York time)</label><select id="tr-end">${nyOpts(tr.endNy, 600, 1200)}</select></div></div>
      <div class="two"><div class="field"><label for="tr-prep">Prep before the open</label><select id="tr-prep">${lenOpts(tr.prepMin, [0, 15, 30, 45, 60, 90])}</select></div>
        <div class="field"><label for="tr-rev">Review after the session</label><select id="tr-rev">${lenOpts(tr.reviewMin, [0, 5, 10, 15, 30])}</select></div></div>
      <p class="note num" id="tr-today"></p></div>
    <div class="field"><h4>About you</h4><p class="note">${onboarded() ? esc((S.profile.about || '').slice(0, 160)) + ((S.profile.about || '').length > 160 ? '…' : '') : 'Meridian doesn’t know you yet.'}</p>
      <div class="row-actions"><button type="button" class="btn-ghost" data-x="onboard">${onboarded() ? 'Talk it through again' : (S.profile && S.profile.onboarding ? 'Continue getting to know you' : 'Get to know me')}</button></div></div>
    <div class="field"><h4>AI</h4><p class="note" id="ai-status">Checking…</p>
      <div class="field"><label for="ai-budget">Monthly budget</label><select id="ai-budget">${[[200000, 'Small (200k tokens, about $2)'], [500000, 'Normal (500k tokens, about $5)'], [1000000, 'Generous (1M tokens, about $10)']].map(([v, l]) => `<option value="${v}"${v === ((st.ai && st.ai.monthlyTokens) || 500000) ? ' selected' : ''}>${l}</option>`).join('')}</select></div>
      <div class="row-actions"><button type="button" class="btn-ghost" data-x="ai-test">Test AI</button></div></div>
    <div class="field"><h4>Categories</h4><div class="ck" id="cat-list"></div><button type="button" class="btn-text" data-x="cat-add" style="justify-self:start">+ Add a category</button></div>
    <div class="field"><h4>Templates</h4><div id="tpl-list"></div></div>
    <div class="field"><h4>Your data</h4><p class="note">Copy a full backup. To restore, paste a backup below. Nothing you already have is deleted.</p>
      <div class="row-actions"><button type="button" class="btn-ghost" data-x="export">Copy backup</button></div>
      <textarea id="imp" placeholder="Paste exported data here"></textarea><div class="row-actions"><button type="button" class="btn-ghost" data-x="import">Import</button></div></div>
    ${isIOS() && !standalone() ? '<p class="note">Tip: on iPhone, tap Share, then "Add to Home Screen" to open Meridian like an app.</p>' : ''}
    <div class="sheet-foot">${mode === 'cloud' ? '<button type="button" class="btn-text" data-x="signout">Sign out</button>' : ''}<span class="grow"></span><button type="button" class="btn-text" data-x="cancel">Cancel</button><button type="button" class="btn-primary" data-x="save">Save</button></div>`, sh => {
    drawCats(); drawTpls();
    const trToday = () => {
      const t = { on: true, openNy: +sh.querySelector('#tr-open').value, endNy: +sh.querySelector('#tr-end').value, prepMin: +sh.querySelector('#tr-prep').value };
      let k = todayKey(), ses = C.sessionLocal(k, t, TZ);
      for (let i = 0; i < 7 && ses.closed; i++) { k = addDays(k, 1); ses = C.sessionLocal(k, t, TZ); }
      sh.querySelector('#tr-today').textContent = ses.closed ? '' : (relLabel(k) || longDate(k)) + ' your time: ' + (t.prepMin ? 'prep ' + fmtT(ses.prep) + ', ' : '') + 'open ' + fmtT(ses.open) + ', ends ' + fmtT(ses.end) + (ses.market.status === 'early' ? ' (early close)' : '') + '.';
    };
    aiCall('GET').then(a => {
      const el = sh.querySelector('#ai-status'); if (!el) return;
      el.textContent = a.enabled === undefined ? AI_WHY[a.reason] || AI_WHY.error : !a.enabled ? AI_WHY.off : !a.ready ? 'AI key is set, but the Supabase step for AI isn’t done yet.' : 'On: ' + [a.providers && a.providers.claude ? 'Claude (onboarding' + (a.providers.gemini ? ')' : ' and quick jobs)') : '', a.providers && a.providers.gemini ? 'Gemini (quick jobs)' : ''].filter(Boolean).join(', ') + '. ' + (a.providers && a.providers.claude ? fmtTok(a.used) + ' of ' + fmtTok(a.limit) + ' Claude tokens used this month.' : 'Add a Claude key for onboarding.');
    });
    trToday(); ['#tr-open', '#tr-end', '#tr-prep'].forEach(q => sh.querySelector(q).addEventListener('change', trToday));
    pushStatus().then(ps => {
      const s = sh.querySelector('#push-status'), a = sh.querySelector('#push-actions'); if (!s) return;
      if (!ps.ok) { s.textContent = ps.text; return; }
      s.textContent = ps.on ? 'On for this device.' : 'Off for this device.';
      // Every device keeps its own subscription, so the phone and the computer both get reminders.
      if (sb && uid) sb.from('push_subs').select('endpoint', { count: 'exact', head: true }).eq('user_id', uid).then(({ count }) => { if (count && s.isConnected) s.textContent += ' ' + count + ' device' + (count === 1 ? '' : 's') + ' in total get your reminders.'; }, () => {});
      a.innerHTML = (ps.on ? '' : '<button type="button" class="btn-primary" data-x="push-on">Turn on for this device</button>') + (ps.on ? '<button type="button" class="btn-ghost" data-x="push-test">Send a test</button>' : '');
    });
    sh.addEventListener('click', async e => {
      const sw = e.target.closest('[data-sw]'); if (sw) { const c = cs[+sw.dataset.sw]; c.color = PALETTE[(PALETTE.indexOf(c.color) + 1) % PALETTE.length]; drawCats(); return; }
      const cd = e.target.closest('[data-cdel]'); if (cd) { cs.splice(+cd.dataset.cdel, 1); drawCats(); return; }
      const td = e.target.closest('[data-tdel]'); if (td) { checkpoint(['settings']); st.templates = st.templates.filter(p => p.id !== td.dataset.tdel); save('settings'); drawTpls(); return; }
      const x = e.target.closest('[data-x]')?.dataset.x;
      if (x === 'cat-add') { sh.querySelectorAll('[data-cn]').forEach(inp => { cs[+inp.dataset.cn].name = inp.value.trim() || 'Untitled'; }); const used = cs.map(c => c.color); cs.push({ id: 'c-' + newId(), name: 'New category', color: PALETTE.find(p => !used.includes(p)) || PALETTE[0] }); drawCats(); sh.querySelector(`[data-cn="${cs.length - 1}"]`).select(); }
      if (x === 'push-on') { if (await enablePush()) { sh.querySelector('#push-status').textContent = 'On for this device.'; sh.querySelector('#push-actions').innerHTML = '<button type="button" class="btn-ghost" data-x="push-test">Send a test</button>'; } }
      if (x === 'push-test') testPush();
      if (x === 'onboard') { sheetRoot.innerHTML = ''; openOnboarding(onboarded()); }
      if (x === 'ai-test') { const b = e.target.closest('[data-x]'); b.disabled = true; const a = await aiCall('POST', { purpose: 'ping' }); b.disabled = false; toast(a.ok ? a.text : (AI_WHY[a.reason] || AI_WHY.error)); }
      if (x === 'export') { const txt = JSON.stringify({ meridian: 3, settings: S.settings, days: S.days, inbox: S.inbox, profile: S.profile, projects: S.projects }); try { await navigator.clipboard.writeText(txt); toast('Backup copied'); } catch (_) { sh.querySelector('#imp').value = txt; sh.querySelector('#imp').select(); toast('Select all and copy the text below'); } }
      if (x === 'import') importData(sh.querySelector('#imp').value);
      if (x === 'signout') { await sb.auth.signOut(); }
      if (x === 'cancel') closeSheet();
      if (x === 'save') {
        sh.querySelectorAll('[data-cn]').forEach(inp => { cs[+inp.dataset.cn].name = inp.value.trim() || 'Untitled'; });
        sheetRoot.innerHTML = '';
        change(['settings'], () => {
          const removed = st.cats.filter(c => !cs.find(x => x.id === c.id));
          st.cats = cs; st.retired = (st.retired || []).filter(r => !cs.find(c => c.id === r.id)).concat(removed);
          st.notify = { start: sh.querySelector('#n-start').checked, checkin: sh.querySelector('#n-checkin').checked, shutdown: sh.querySelector('#n-shutdown').checked };
          st.shutdownAt = +sh.querySelector('#n-at').value;
          const ny0 = +sh.querySelector('#tr-open').value, ny1 = +sh.querySelector('#tr-end').value;
          st.ai = { ...(st.ai || {}), monthlyTokens: +sh.querySelector('#ai-budget').value };
          st.trader = { ...tr, on: sh.querySelector('#tr-on').checked, openNy: ny0, endNy: Math.max(ny0 + 15, ny1), prepMin: +sh.querySelector('#tr-prep').value, reviewMin: +sh.querySelector('#tr-rev').value };
        }, 'Settings saved');
      }
    });
  });
}
// Restores a backup (or old-version export) without deleting anything you already have:
// blocks, skips, logs, inbox, categories, templates, notification, shutdown and trading settings, profile and projects.
function importData(text) {
  let data; try { data = JSON.parse(text); } catch (_) { toast('That isn’t Meridian data. Copy it again and paste the whole text.'); return; }
  if (!data || typeof data !== 'object' || (!data.days && !data.settings)) { toast('No Meridian data found in that text'); return; }
  const days = data.days && typeof data.days === 'object' ? data.days : {};
  const keys = Object.keys(days).filter(k => /^\d{4}-\d{2}-\d{2}$/.test(k));
  const ids = keys.map(k => 'd-' + k).concat(['settings', 'inbox', 'profile', 'projects']);
  checkpoint(ids);
  let added = 0;
  for (const k of keys) {
    const src = C.migrateDoc('d-' + k, days[k]) || {}, d = ensureDay(k);
    for (const ring of ['plan', 'actual']) for (const b0 of (src[ring] || [])) {
      if (!b0 || d[ring].some(x => x.id === b0.id)) continue;
      const b = clone(b0);
      if (ring === 'plan' && !b.ny && b.c === 'trading' && /trading/i.test(b.t || '') && !data.schemaVersion && (data.meridian || 1) < 2) { b.ny = true; b.s = C.localToNy(k, b.s, TZ); b.e = C.localToNy(k, b.e, TZ); }
      const r = ring === 'plan' ? C.resolvePlanBlock(k, b, TZ) : b;
      if (C.clash(occ(k, ring), r.s, r.e ?? r.s + 1)) continue;
      d[ring].push(b); added++;
    }
    for (const sId of (src.skip || [])) if (!d.skip.includes(sId)) d.skip.push(sId);
    const seen = new Set(d.log.map(e => e.at + e.k + (e.id || '')));
    for (const e of (src.log || [])) if (!seen.has(e.at + e.k + (e.id || ''))) d.log.push(e);
    d.log.sort((a, b) => a.at < b.at ? -1 : 1);
    for (const f of ['review', 'notes']) if (src[f] != null && d[f] == null) d[f] = clone(src[f]);
  }
  const ss = data.settings ? C.migrateDoc('settings', data.settings) : null, st = S.settings;
  if (ss) {
    for (const c of (ss.cats || [])) if (!st.cats.find(x => x.id === c.id)) st.cats.push(c);
    st.templates ||= [];
    for (const p of (ss.templates || [])) if (!st.templates.find(x => x.id === p.id)) st.templates.push(clone(p));
    for (const f of ['notify', 'shutdownAt', 'trader', 'ai']) if (data.settings[f] != null) st[f] = clone(ss[f]);
    for (const r of (ss.retired || [])) { st.retired ||= []; if (!st.retired.find(x => x.id === r.id) && !st.cats.find(x => x.id === r.id)) st.retired.push(r); }
  }
  if (data.inbox && data.inbox.items) for (const it of data.inbox.items) if (!S.inbox.items.find(x => x.id === it.id)) S.inbox.items.push(it);
  if (data.profile) { const p = C.migrateDoc('profile', data.profile); S.profile = { ...p, ...Object.fromEntries(Object.entries(S.profile || {}).filter(([, v]) => v && (!Array.isArray(v) || v.length))) }; }
  if (data.projects && data.projects.items) { S.projects ||= C.emptyDoc('projects'); for (const it of data.projects.items) if (!S.projects.items.find(x => x.id === it.id)) S.projects.items.push(it); }
  ids.forEach(save);
  closeSheet(); toast('Restored ' + added + ' block' + (added === 1 ? '' : 's') + (ss ? ' and your settings' : ''), true);
}
function openSaveTemplate() {
  const plan = (S.days[S.sel] || { plan: [] }).plan;
  openSheet(`<div><h3>Save day as template</h3><div class="sub">${plan.length} blocks from ${relLabel(S.sel) || longDate(S.sel)}</div></div>
    <div class="field"><label for="tpl-name">Template name</label><input id="tpl-name" type="text" autofocus placeholder="e.g. Weekend, Uni day"></div>
    <div class="sheet-foot"><span class="grow"></span><button type="button" class="btn-text" data-x="cancel">Cancel</button><button type="button" class="btn-primary" data-x="ok">Save</button></div>`, sh => {
    const go = () => { const n = sh.querySelector('#tpl-name').value.trim(); if (!n) return; sheetRoot.innerHTML = ''; change(['settings'], () => { S.settings.templates = (S.settings.templates || []).concat({ id: 'tpl-' + newId(), name: n, blocks: plan.map(b => { const x = { s: b.s, e: b.e, c: b.c, t: b.t }; if (b.ny) x.ny = true; if (b.f) x.f = b.f; return x; }) }); }, 'Saved "' + n + '"'); };
    sh.addEventListener('click', e => { const a = e.target.closest('[data-x]')?.dataset.x; if (a === 'ok') go(); if (a === 'cancel') closeSheet(); });
    sh.querySelector('#tpl-name').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
  });
}

/* ---------- global clicks and forms ---------- */
document.addEventListener('click', e => {
  if (e.target.closest('#sheet-root')) return;
  const t = e.target;
  const day = t.closest('[data-day]'); if (day) { S.sel = day.dataset.day; S.view = 'day'; S.reviewRange = 'week'; render(); window.scrollTo({ top: 0, behavior: 'smooth' }); return; }
  const tp = t.closest('[data-tpl]'); if (tp) { const p = S.settings.templates.find(x => x.id === tp.dataset.tpl); if (p) { checkpoint(['d-' + S.sel]); applyTemplate(S.sel, p); render(); } return; }
  const st = t.closest('[data-start]'); if (st) { startTimer(st.dataset.start); return; }
  const ci = t.closest('[data-ci]'); if (ci) { answerCheckin(ci.dataset.k, ci.dataset.id, ci.dataset.ci); return; }
  const ed = t.closest('[data-edit]'); if (ed) { const v = vis(S.sel, 'plan').find(b => b.id === ed.dataset.edit && b.srcKey === ed.dataset.src); if (v) openEditor('plan', v); return; }
  const sc = t.closest('[data-sched]'); if (sc) { openItem(sc.dataset.sched); return; }
  const it = t.closest('[data-item]'); if (it) { openItem(it.dataset.item); return; }
  const rg = t.closest('[data-range]'); if (rg) { S.reviewRange = rg.dataset.range; render(); return; }
  const act = t.closest('[data-act]')?.dataset.act; if (!act) return;
  if (act === 'week-prev') { S.sel = addDays(S.sel, -7); render(); }
  if (act === 'week-next') { S.sel = addDays(S.sel, 7); render(); }
  if (act === 'go-today') { S.sel = todayKey(); render(); }
  if (act === 'stop-timer') stopTimer();
  if (act === 'sleep') startTimer('sleep');
  if (act === 'awake') { stopTimer(); setTimeout(() => maybeGlance(true), 350); }
  if (act === 'shutdown') openShutdown(0);
  if (act === 'checkins') openCheckins();
  if (act === 'plan-day') openPlanDay(S.sel);
  if (act === 'plan-week') openPlanWeek();
  if (act === 'add-block') addBlockSheet();
  if (act === 'save-tpl') openSaveTemplate();
  if (act === 'month-prev' || act === 'month-next') { const [y, m] = dateParts(S.monthAnchor || S.sel); const d = new Date(Date.UTC(y, m - 1 + (act === 'month-next' ? 1 : -1), 1)); S.monthAnchor = C.keyFromParts(d.getUTCFullYear(), d.getUTCMonth() + 1, 1); render(); }
});
document.addEventListener('submit', e => {
  if (e.target.id === 'qa-form') {
    e.preventDefault();
    const inp = $('qa-input'), v = inp.value.trim(); if (!v) return;
    const r = C.parseQuick(v, cats(), S.sel === todayKey() ? now().min : 540, S.settings.lastCat); if (r.error) { toast(r.error); return; }
    const o = C.clash(occ(S.sel, 'plan'), r.s, r.e); if (o) { toast('That overlaps ' + (o.t || cat(o.c).name)); return; }
    const blk = { id: newId(), ...r }, k = S.sel;
    change(['d-' + k], () => { ensureDay(k).plan.push(blk); }, 'Added ' + blk.t + ' · ' + fmtR(blk.s, blk.e));
    ink(blk.id); $('qa-input')?.focus();
  }
  if (e.target.id === 'ib-form') {
    e.preventDefault(); const inp = $('ib-input'), v = inp.value.trim(); if (!v) return;
    addInboxItem(v); $('ib-input')?.focus();
  }
});
function addBlockSheet() {
  const k = S.sel, start = k === todayKey() ? Math.ceil(now().min / 15) * 15 : 540, busy = occ(k, 'plan');
  let s = start; while (s < MIN - 15 && C.clash(busy, s, s + 15)) s += 15;
  let e = s + 15; while (e < Math.min(MIN, s + 60) && !C.clash(busy, s, e + 15)) e += 15;
  if (C.clash(busy, s, e)) { toast('No free time left on this day'); return; }
  openNewBlock('plan', s, e);
}
function handleHash() {
  const h = location.hash;
  if (!S.settings) return;
  if (h === '#shutdown') { history.replaceState(null, '', location.pathname); openShutdown(0); }
  else if (h === '#checkin') { history.replaceState(null, '', location.pathname); S.sel = todayKey(); render(); if (C.pendingCheckins(S.days, TZ, now()).length) openCheckins(); }
}
window.addEventListener('hashchange', handleHash);

/* ---------- top bar ---------- */
$('nav-day').onclick = () => { S.view = 'day'; S.reviewRange = 'week'; render(); };
$('nav-life').onclick = () => { S.view = 'life'; render(); window.scrollTo({ top: 0 }); };
$('nav-life-sm').onclick = () => { S.view = S.view === 'life' ? 'day' : 'life'; render(); window.scrollTo({ top: 0 }); };
$('nav-month').onclick = () => { S.view = 'month'; S.monthAnchor = S.sel; S.reviewRange = 'month'; render(); };
$('nav-month-sm').onclick = () => { S.view = S.view === 'month' ? 'day' : 'month'; S.monthAnchor = S.sel; S.reviewRange = S.view === 'month' ? 'month' : 'week'; render(); };
$('shutdown-btn').onclick = () => S.settings && openShutdown(0);
$('open-settings').onclick = () => S.settings && openSettings();
$('prev-day').onclick = () => { S.sel = addDays(S.sel, -1); S.selected = null; render(); };
$('next-day').onclick = () => { S.sel = addDays(S.sel, 1); S.selected = null; render(); };
$('go-today').onclick = () => { S.sel = todayKey(); render(); };
const mq = mqPhone;
const syncSm = () => { $('nav-month-sm').hidden = !mq.matches; $('nav-life-sm').hidden = !mq.matches; }; syncSm(); mq.addEventListener && mq.addEventListener('change', syncSm);
window.addEventListener('scroll', () => $('top').classList.toggle('scrolled', window.scrollY > 4), { passive: true });

/* ---------- toast ---------- */
let toastT = null;
function toast(msg, withUndo) {
  const r = $('toast-root');
  r.innerHTML = `<div class="toast" role="status"><span>${esc(msg)}</span>${withUndo && undoStack.length ? '<button type="button" id="undo-btn">Undo</button>' : ''}</div>`;
  const u = $('undo-btn'); if (u) u.onclick = () => { r.innerHTML = ''; undo(); };
  clearTimeout(toastT); toastT = setTimeout(() => { r.innerHTML = ''; }, withUndo ? 5000 : 2800);
}

/* ---------- the clock ---------- */
let lastMinute = -1, lastDay = todayKey();
setInterval(() => {
  if (!S.settings) return;
  const n = now(), t = n.key;
  if (t !== lastDay) { if (S.sel === lastDay) S.sel = t; lastDay = t; render(); return; }
  const run = findRunning();
  if (run && S.view === 'day' && S.sel === t) { const el = $('timer-t'); if (el) { const since = run.b.s + (run.k === t ? 0 : -MIN), sec = (n.min - since) * 60; el.textContent = run.b.c === 'sleep' ? fmtClock(sec) : nameOf(run.b) + ' · ' + fmtClock(sec); } }
  const m = Math.floor(n.min);
  if (m !== lastMinute && !S.drag && !idrag && !sheetOpen()) {
    if (lastMinute >= 0 && !(('Notification' in window) && Notification.permission === 'granted')) { const b = vis(t, 'plan').find(x => !x.closed && Math.floor(x.s) === m && !x.spill); if (b) toast(nameOf(b) + ' starts now'); }
    lastMinute = m;
    if (S.view === 'day') { if (S.sel === t) { renderDial(); renderNow(); renderWeek(); } } else renderMonth();
  }
}, 1000);

boot();
if (/[?&]test=1\b/.test(location.search)) window.__meridian = { openProposal, openShutdown, addSuggestions, openPlanDay, openPlanWeek, openProject, openRestructure, S, graph: () => lifeGraph, setAiJob: f => { aiJob = f; }, setAiCall: f => { aiCall = f; }, setTranscribe: f => { transcribeCall = f; } };
