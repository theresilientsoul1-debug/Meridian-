// The Life graph: your whole map as a calm, floating web. Pan, pinch or wheel to zoom, drag a node to move it,
// tap to see what it is. Drawn on a canvas; the layout maths (forceTick) lives in core.js.
import { forceTick } from './core.js';

const KIND = {
  me:   { charge: 7000, r: 10, font: '600 13px', label: 1 },
  goal: { charge: 6000, r: 8,  font: '600 13px', label: 1 },
  proj: { charge: 4000, r: 6,  font: '500 12px', label: 1 },
  sub:  { charge: 2600, r: 4.5, font: '500 11px', label: 1 },
  task: { charge: 500,  r: 2.6, font: '400 10.5px', label: 0 }
};
const LEN = { goal: 150, proj: 120, sub: 90, task: 46 };
const FONT = '"Inter Tight", "Inter", system-ui, sans-serif';
const reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const hash = s => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0) / 4294967296; };

export function createGraph(wrap, { onSelect, onOpen } = {}) {
  const canvas = document.createElement('canvas');
  canvas.className = 'lg-canvas'; canvas.tabIndex = 0;
  canvas.setAttribute('role', 'img');
  wrap.prepend(canvas);
  const ctx = canvas.getContext('2d');
  const pos = new Map();               // remembered positions, so updates don't jump
  let nodes = [], links = [], byId = new Map(), adj = new Map();
  let W = 0, H = 0, dpr = 1, view = { x: 0, y: 0, k: 1 }, fitted = false;
  let shaped = false, touched = false, alpha = 0, raf = 0, sel = null, ptrs = new Map(), gesture = null, lastTap = null;

  // A tall screen gets a tall layout: pull sideways harder than up and down.
  const shape = () => { const r = W && H ? H / W : 1; return { sx: Math.max(1, Math.min(1.8, r * 1.2)), sy: Math.max(1, Math.min(1.8, 1.2 / r)) }; };
  const toWorld = (sx, sy) => ({ x: (sx - W / 2 - view.x) / view.k, y: (sy - H / 2 - view.y) / view.k });
  const toScreen = n => ({ x: n.x * view.k + view.x + W / 2, y: n.y * view.k + view.y + H / 2 });

  function setData(data) {
    const prevIds = new Set(nodes.map(n => n.id));
    for (const n of nodes) pos.set(n.id, { x: n.x, y: n.y });
    byId = new Map(); adj = new Map();
    nodes = data.nodes.map(d => {
      const k = KIND[d.kind] || KIND.task, old = pos.get(d.id);
      const n = { ...d, r: d.r || k.r, charge: k.charge, vx: 0, vy: 0, x: 0, y: 0 };
      if (old) { n.x = old.x; n.y = old.y; }
      byId.set(n.id, n); adj.set(n.id, new Set()); return n;
    });
    links = [];
    for (const [a, b] of data.links) {
      const s = byId.get(a), t = byId.get(b); if (!s || !t) continue;
      links.push({ s: nodes.indexOf(s), t: nodes.indexOf(t), len: LEN[t.kind] || 60, k: t.kind === 'task' ? 1.4 : 1 });
      adj.get(a).add(b); adj.get(b).add(a);
    }
    // New nodes start beside whatever they hang off, at a stable angle, so the first layout is calm.
    let placed = true;
    while (placed) {
      placed = false;
      for (const n of nodes) {
        if (pos.has(n.id) || n._p) continue;
        if (n.kind === 'me') { n._p = 1; placed = true; continue; }
        const par = [...adj.get(n.id)].map(id => byId.get(id)).find(m => m._p || pos.has(m.id));
        if (!par && nodes.some(m => !m._p && !pos.has(m.id) && m !== n && adj.get(n.id).has(m.id))) continue;
        const a = hash(n.id) * Math.PI * 2, d = (LEN[n.kind] || 80) * (0.8 + hash(n.id + 'r') * 0.4);
        n.x = (par ? par.x : 0) + Math.cos(a) * d; n.y = (par ? par.y : 0) + Math.sin(a) * d; n._p = 1; placed = true;
      }
    }
    const fresh = nodes.some(n => !prevIds.has(n.id));
    if (sel && !byId.has(sel)) sel = null;
    if (!prevIds.size || fresh) {
      const first = !prevIds.size && !pos.size;
      for (let i = 0, a = 1; i < (first ? 320 : 120); i++, a *= 0.985) forceTick(nodes, links, Math.max(a, 0.02), shape());
      if (W) shaped = true;
      alpha = reduced() ? 0 : 0.12;
    }
    for (const n of nodes) delete n._p;
    canvas.setAttribute('aria-label', data.label || 'Your goals, projects and tasks');
    if (!fitted && W) fit();
    kick();
  }

  function resize() {
    const r = wrap.getBoundingClientRect(); dpr = Math.min(window.devicePixelRatio || 1, 2);
    W = Math.round(r.width); H = Math.round(r.height); if (!W || !H) return;
    canvas.width = W * dpr; canvas.height = H * dpr; canvas.style.width = W + 'px'; canvas.style.height = H + 'px';
    if (!shaped && nodes.length) { shaped = true; for (let i = 0, a = 0.6; i < 220; i++, a *= 0.985) forceTick(nodes, links, Math.max(a, 0.02), shape()); }
    if (!fitted && nodes.length) fit(); else draw();
  }
  function fit() {
    if (!nodes.length || !W) return;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const n of nodes) { x0 = Math.min(x0, n.x); y0 = Math.min(y0, n.y); x1 = Math.max(x1, n.x); y1 = Math.max(y1, n.y); }
    const px = Math.min(240, W * 0.4), py = 90, k = Math.max(0.25, Math.min(2.2, Math.min((W - px) / (x1 - x0 || 1), (H - py) / (y1 - y0 || 1))));
    const yOff = 10;
    view = { k, x: -(x0 + x1) / 2 * k, y: -(y0 + y1) / 2 * k - yOff }; fitted = true; draw();
  }
  function kick(a) { if (a) alpha = Math.max(alpha, reduced() ? 0 : a); if (!raf) raf = requestAnimationFrame(loop); }
  function loop() {
    raf = 0;
    if (alpha > 0.004) { forceTick(nodes, links, alpha, shape()); alpha *= 0.97; }
    draw();
    if (alpha > 0.004 || gesture) raf = requestAnimationFrame(loop);
    else if (!touched) fit();
  }

  function draw() {
    if (!W) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H);
    const near = sel ? adj.get(sel) || new Set() : null, lit = id => !sel || id === sel || near.has(id);
    ctx.save(); ctx.translate(W / 2 + view.x, H / 2 + view.y); ctx.scale(view.k, view.k);
    ctx.lineWidth = 1 / view.k;
    for (const l of links) {
      const a = nodes[l.s], b = nodes[l.t], on = sel && (a.id === sel || b.id === sel);
      ctx.strokeStyle = on ? 'rgba(239,233,221,0.5)' : sel ? 'rgba(239,233,221,0.05)' : 'rgba(239,233,221,0.14)';
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    }
    for (const n of nodes) {
      ctx.globalAlpha = (lit(n.id) ? 1 : 0.18) * (n.paused ? 0.4 : 1);
      if (n.kind === 'goal' || n.kind === 'me' || (n.kind === 'task' && n.done)) { ctx.shadowColor = n.kind === 'task' ? n.color : 'rgba(239,233,221,0.45)'; ctx.shadowBlur = (n.kind === 'task' ? 6 : 14) * view.k; }
      ctx.fillStyle = n.kind === 'task' ? (n.done ? n.color : '#5f5b55') : n.color;
      ctx.beginPath(); ctx.arc(n.x, n.y, n.r, 0, Math.PI * 2); ctx.fill(); ctx.shadowBlur = 0;
      if (n.focus || n.id === sel) { ctx.strokeStyle = 'rgba(239,233,221,0.8)'; ctx.lineWidth = 1 / view.k; ctx.beginPath(); ctx.arc(n.x, n.y, n.r + 3.5 / view.k + 1, 0, Math.PI * 2); ctx.stroke(); }
    }
    ctx.restore(); ctx.globalAlpha = 1;
    // Labels stay the same size on screen. Task names appear as you zoom in, or around what you tapped.
    ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    const taskA = Math.max(0, Math.min(1, (view.k - 1.35) / 0.5));
    for (const n of nodes) {
      const K = KIND[n.kind] || KIND.task, near2 = sel && (n.id === sel || near.has(n.id));
      let a = K.label ? 1 : Math.max(taskA, near2 ? 1 : 0);
      if (!a) continue;
      if (!lit(n.id)) a *= 0.2;
      const p = toScreen(n); if (p.x < -80 || p.x > W + 80 || p.y < -30 || p.y > H + 30) continue;
      ctx.font = `${K.font} ${FONT}`; ctx.globalAlpha = a * (n.paused ? 0.5 : 1);
      const txt = n.label.length > 34 ? n.label.slice(0, 33) + '…' : n.label, y = p.y + n.r * view.k + 5;
      ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(19,18,16,0.9)'; ctx.strokeText(txt, p.x, y);
      ctx.fillStyle = n.kind === 'goal' || n.kind === 'me' ? '#efe9dd' : n.kind === 'task' ? (n.done ? '#d8d2c7' : '#a39e95') : '#ddd7cc';
      ctx.fillText(txt, p.x, y);
    }
    ctx.globalAlpha = 1;
  }

  function hit(sx, sy) {
    let best = null, bd = Infinity;
    for (const n of nodes) {
      const p = toScreen(n), d = Math.hypot(p.x - sx, p.y - sy), reach = Math.max(n.r * view.k + 6, n.kind === 'task' ? 14 : 20);
      if (d < reach && d < bd) { best = n; bd = d; }
    }
    return best;
  }
  const local = e => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  function select(id) { sel = id; draw(); onSelect && onSelect(id ? byId.get(id) : null); }

  canvas.addEventListener('pointerdown', e => {
    touched = true; canvas.setPointerCapture(e.pointerId); const p = local(e); ptrs.set(e.pointerId, p);
    if (ptrs.size === 1) { const n = hit(p.x, p.y); gesture = { type: 'one', start: p, last: p, node: n, moved: false, t: performance.now() }; }
    else if (ptrs.size === 2) {
      const [a, b] = [...ptrs.values()]; if (gesture && gesture.node) { delete gesture.node.fx; delete gesture.node.fy; }
      gesture = { type: 'pinch', d: Math.hypot(a.x - b.x, a.y - b.y), m: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, k: view.k, vx: view.x, vy: view.y };
    }
  });
  canvas.addEventListener('pointermove', e => {
    if (!ptrs.has(e.pointerId) || !gesture) return;
    const p = local(e); ptrs.set(e.pointerId, p);
    if (gesture.type === 'one') {
      if (!gesture.moved && Math.hypot(p.x - gesture.start.x, p.y - gesture.start.y) < 6) return;
      gesture.moved = true;
      if (gesture.node) { const w = toWorld(p.x, p.y); gesture.node.fx = w.x; gesture.node.fy = w.y; kick(0.25); }
      else { view.x += p.x - gesture.last.x; view.y += p.y - gesture.last.y; draw(); }
      gesture.last = p;
    } else if (gesture.type === 'pinch' && ptrs.size === 2) {
      const [a, b] = [...ptrs.values()], d = Math.hypot(a.x - b.x, a.y - b.y), m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      zoomTo(gesture.k * d / (gesture.d || 1), gesture.m, { x: gesture.vx, y: gesture.vy, k: gesture.k });
      view.x += m.x - gesture.m.x; view.y += m.y - gesture.m.y; draw();
    }
  });
  const end = e => {
    if (!ptrs.has(e.pointerId)) return; ptrs.delete(e.pointerId);
    const g = gesture; if (!g) return;
    if (g.type === 'one') {
      if (g.node) { delete g.node.fx; delete g.node.fy; }
      if (!g.moved && e.type === 'pointerup') {
        const now = performance.now();
        if (g.node && lastTap && lastTap.id === g.node.id && now - lastTap.t < 350) { lastTap = null; onOpen && onOpen(g.node); }
        else { lastTap = g.node ? { id: g.node.id, t: now } : null; select(g.node ? g.node.id : null); }
      }
      gesture = null;
    } else if (ptrs.size < 2) gesture = null;
  };
  canvas.addEventListener('pointerup', end); canvas.addEventListener('pointercancel', end);
  function zoomTo(k, at, from = view) {
    k = Math.max(0.25, Math.min(4, k));
    const wx = (at.x - W / 2 - from.x) / from.k, wy = (at.y - H / 2 - from.y) / from.k;
    view = { k, x: at.x - W / 2 - wx * k, y: at.y - H / 2 - wy * k };
  }
  canvas.addEventListener('wheel', e => { e.preventDefault(); touched = true; zoomTo(view.k * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)), local(e)); draw(); }, { passive: false });
  canvas.addEventListener('keydown', e => {
    if (e.key === '+' || e.key === '=') { zoomTo(view.k * 1.25, { x: W / 2, y: H / 2 }); draw(); }
    else if (e.key === '-') { zoomTo(view.k / 1.25, { x: W / 2, y: H / 2 }); draw(); }
    else if (e.key === '0') fit();
    else if (e.key === 'Escape' && sel) select(null);
    else return;
    e.preventDefault();
  });
  const ro = new ResizeObserver(resize); ro.observe(wrap); resize();

  return {
    setData, fit, select, draw,
    zoom: f => { touched = true; zoomTo(view.k * f, { x: W / 2, y: H / 2 }); draw(); },
    get selected() { return sel ? byId.get(sel) : null; },
    // For tests: where a node is on screen, and how many there are.
    screenPos: id => { const n = byId.get(id); return n ? toScreen(n) : null; },
    count: () => ({ nodes: nodes.length, links: links.length }),
    alive: () => canvas.isConnected,
    idle: () => alpha <= 0.004 && !gesture,
    destroy: () => { ro.disconnect(); cancelAnimationFrame(raf); canvas.remove(); }
  };
}
