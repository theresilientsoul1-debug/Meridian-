// Run: node tests/core.test.mjs
import assert from 'node:assert/strict';
import * as C from '../public/core.js';
const TZ = 'Asia/Tbilisi';
let n = 0; const t = (name, fn) => { fn(); n++; console.log('ok', name); };

t('old settings (v2) upgrade to schemaVersion 3 with trader + ai defaults, keeping everything', () => {
  const old = { v: 2, tz: TZ, cats: [{ id: 'x', name: 'X', color: '#000' }], templates: [{ id: 'a', name: 'A', blocks: [] }], shutdownAt: 1320, notify: { start: false }, lastCat: 'x', extra: 1 };
  const m = C.migrateDoc('settings', old);
  assert.equal(m.schemaVersion, 3); assert.equal(m.v, undefined);
  assert.deepEqual(m.cats, old.cats); assert.equal(m.shutdownAt, 1320); assert.equal(m.notify.start, false); assert.equal(m.notify.checkin, true);
  assert.equal(m.trader.openNy, 570); assert.equal(m.ai.monthlyTokens, 500000); assert.equal(m.extra, 1); assert.equal(m.lastCat, 'x');
  assert.equal(old.v, 2, 'input not mutated');
});
t('old day doc gains schemaVersion and log, blocks untouched', () => {
  const d = { date: '2026-12-01', plan: [{ id: 'p', s: 600, e: 690, c: 'home' }], actual: [], skip: ['q'], feelNote: 'kept' };
  const m = C.migrateDoc('d-2026-12-01', d);
  assert.equal(m.schemaVersion, 2); assert.deepEqual(m.log, []); assert.deepEqual(m.plan, d.plan); assert.deepEqual(m.skip, ['q']); assert.equal(m.feelNote, 'kept');
});
t('day doc missing arrays is repaired', () => {
  const m = C.migrateDoc('d-2026-12-02', {});
  assert.deepEqual([m.plan, m.actual, m.skip, m.log], [[], [], [], []]); assert.equal(m.date, '2026-12-02');
});
t('inbox, profile, projects', () => {
  assert.deepEqual(C.migrateDoc('inbox', { items: [{ id: 1 }] }).items, [{ id: 1 }]);
  assert.equal(C.migrateDoc('inbox', {}).schemaVersion, 2);
  assert.equal(C.emptyDoc('profile').schemaVersion, 1);
  assert.deepEqual(C.emptyDoc('projects').items, []); assert.deepEqual(C.emptyDoc('projects').goals, []);
});
t('migration is idempotent and leaves unknown doc ids alone', () => {
  const a = C.migrateDoc('d-2026-12-03', { plan: [] }); assert.deepEqual(C.migrateDoc('d-2026-12-03', a), a);
  const x = { foo: 1 }; assert.equal(C.migrateDoc('season-2026-Q4', x), x);
  assert.equal(C.migrateDoc('settings', null), null);
});
t('a newer doc is not downgraded', () => {
  assert.equal(C.migrateDoc('d-2026-12-04', { schemaVersion: 9, plan: [] }).schemaVersion, 9);
});
t('log entries: shape, unknown kinds rejected, capped', () => {
  const e = C.logEntry('confirmed', Date.UTC(2026, 11, 6, 10), { id: 'b1', c: 'study', t: 'Study', s: 720, e: 900, junk: 'x' });
  assert.deepEqual(e, { k: 'confirmed', at: '2026-12-06T10:00:00.000Z', id: 'b1', c: 'study', t: 'Study', s: 720, e: 900 });
  assert.throws(() => C.logEntry('failed', 0));
  const d = C.emptyDay('2026-12-06');
  for (let i = 0; i < C.LOG_CAP + 5; i++) C.appendLog(d, C.logEntry('moved', i * 1000));
  assert.equal(d.log.length, C.LOG_CAP); assert.equal(d.log[0].at, new Date(5000).toISOString());
});
t('logCounts', () => {
  const days = { a: { log: [{ k: 'confirmed' }, { k: 'skipped' }, { k: 'confirmed' }] }, b: { log: [{ k: 'partly' }] } };
  assert.deepEqual(C.logCounts(days, ['a', 'b', 'c']), { confirmed: 2, skipped: 1, partly: 1 });
});
t('NY session: winter 6:30 pm, summer 5:30 pm Tbilisi', () => {
  assert.equal(C.sessionLocal('2026-12-07', null, TZ).open, 18 * 60 + 30);
  assert.equal(C.sessionLocal('2026-07-07', null, TZ).open, 17 * 60 + 30);
  assert.equal(C.sessionLocal('2026-12-07', { prepMin: 30 }, TZ).prep, 18 * 60);
});
t('NY session across the US clock change (Mar 6 vs Mar 9, 2026)', () => {
  assert.equal(C.sessionLocal('2026-03-06', null, TZ).open, 18 * 60 + 30);
  assert.equal(C.sessionLocal('2026-03-09', null, TZ).open, 17 * 60 + 30);
});
t('NY session closed on holidays and weekends; early close caps the end', () => {
  assert.equal(C.sessionLocal('2026-12-25', null, TZ).closed, true);
  assert.equal(C.sessionLocal('2026-12-06', null, TZ).closed, true);
  const early = C.sessionLocal('2026-11-27', { endNy: 960 }, TZ);
  assert.equal(early.end, C.nyToLocal('2026-11-27', 780, TZ));
});
t('budget', () => {
  assert.equal(C.budgetLeft(100, 500), 400); assert.equal(C.budgetLeft(900, 500), 0);
  assert.equal(C.monthKey(Date.UTC(2026, 11, 31, 23)), '2026-12');
});
t('existing behaviour: blocks crossing midnight still visible next day', () => {
  const days = { '2026-12-06': C.migrateDoc('d-2026-12-06', { plan: [{ id: 's', s: 1380, e: 1860, c: 'sleep' }] }) };
  const v = C.visible(days, '2026-12-07', 'plan', TZ, null);
  assert.equal(v.length, 1); assert.equal(v[0].s, 0); assert.equal(v[0].e, 420);
});
t('defaultSettings is already current', () => {
  const s = C.defaultSettings(TZ); assert.deepEqual(C.migrateDoc('settings', s), s);
});
t('parseHM', () => {
  assert.equal(C.parseHM('09:30'), 570); assert.equal(C.parseHM('0:00'), 0); assert.equal(C.parseHM('24:00'), 1440);
  assert.equal(C.parseHM('25:00'), null); assert.equal(C.parseHM('9am'), null); assert.equal(C.parseHM(null), null);
});
t('templateFromProposal: snaps, crosses midnight, NY flag, drops overlaps and bad times', () => {
  const ids = { Home: 'home', Study: 'study', Trading: 'trading', Sleep: 'sleep' };
  const list = [
    { name: 'Morning routine', category: 'Home', start: '10:00', end: '11:30', nyTime: false },
    { name: 'Study', category: 'Study', start: '12:07', end: '15:00', nyTime: false },
    { name: 'Clash', category: 'Study', start: '11:00', end: '12:30', nyTime: false },
    { name: 'Trading', category: 'Trading', start: '09:30', end: '12:30', nyTime: true },
    { name: 'Sleep', category: 'Sleep', start: '01:30', end: '09:00', nyTime: false },
    { name: 'Late', category: 'Sleep', start: '23:30', end: '01:00', nyTime: false },
    { name: 'Bad', category: 'Home', start: 'noon', end: '13:00', nyTime: false }
  ];
  const out = C.templateFromProposal(list, n => ids[n] || 'home', '2026-12-07', TZ);
  assert.deepEqual(out.map(b => b.t), ['Morning routine', 'Study', 'Trading', 'Sleep', 'Late']);
  assert.equal(out[1].s, 720);
  assert.deepEqual([out[2].s, out[2].e, out[2].ny], [570, 750, true]);
  assert.deepEqual([out[4].s, out[4].e], [1410, 1500]);
});
t('progress: confirmed only, assumed never counts, missed days add nothing', () => {
  const now = { key: '2026-12-09', min: 0 };
  const days = {
    '2026-12-06': C.migrateDoc('d-2026-12-06', { plan: [{ id: 'a', s: 600, e: 720, c: 'study' }], actual: [{ id: 'x', s: 600, e: 690, c: 'study', from: 'a' }] }),
    '2026-12-07': C.migrateDoc('d-2026-12-07', { plan: [{ id: 'b', s: 600, e: 720, c: 'study' }] }), // assumed only
    '2026-12-08': C.migrateDoc('d-2026-12-08', { actual: [{ id: 'y', s: 900, e: 960, c: 'study' }, { id: 'z', s: 1000, e: 1100, c: 'gym' }] })
  };
  assert.equal(C.confirmedMinutes(days, '2026-12-06', ['study'], TZ, now), 90);
  assert.equal(C.confirmedMinutes(days, '2026-12-07', ['study'], TZ, now), 0);
  assert.equal(C.projectMinutes(days, { cats: ['study'] }, '2026-12-01', '2026-12-08', TZ, now), 150);
});
t('freeGaps', () => {
  const days = { '2026-12-10': C.migrateDoc('d-2026-12-10', { plan: [{ id: 'a', s: 600, e: 690, c: 'home' }, { id: 'b', s: 700, e: 715, c: 'home' }] }) };
  assert.deepEqual(C.freeGaps(days, '2026-12-10', TZ, null), [{ s: 480, e: 600 }, { s: 715, e: 1380 }]);
});
t('projects v1 → v2 gains goals and tasks, keeps everything', () => {
  const m = C.migrateDoc('projects', { schemaVersion: 1, items: [{ id: 'p', name: 'Course', focus: true, extra: 1 }] });
  assert.equal(m.schemaVersion, 2); assert.deepEqual(m.goals, []); assert.deepEqual(m.items[0].tasks, []); assert.equal(m.items[0].extra, 1);
});
t('openTasks: focus first, skips done and paused', () => {
  const pr = { items: [
    { id: 'a', name: 'Side', focus: false, tasks: [{ id: 1, t: 'x' }] },
    { id: 'b', name: 'Main', focus: true, cats: ['study'], tasks: [{ id: 2, t: 'y', done: true }, { id: 3, t: 'z', dur: 30 }] },
    { id: 'c', name: 'Paused', status: 'paused', tasks: [{ id: 4, t: 'w' }] }] };
  assert.deepEqual(C.openTasks(pr).map(t => t.id), [3, 1]);
  assert.equal(C.openTasks(pr)[0].project, 'Main');
  assert.equal(C.tasksDone(pr.items[1]), 1);
});
t('placeTasks: first fit in order, snaps, breather, reports what did not fit', () => {
  const gaps = [{ s: 607, e: 700 }, { s: 720, e: 900 }];
  const r = C.placeTasks(gaps, [{ id: 'a', dur: 60 }, { id: 'b', dur: 100 }, { id: 'c', dur: 45 }, { id: 'd', dur: 240 }], 15);
  assert.deepEqual(r.placed, [{ id: 'a', s: 615, e: 675 }, { id: 'b', s: 720, e: 825 }, { id: 'c', s: 840, e: 885 }]);
  assert.deepEqual(r.unplaced, ['d']);
});
t('sub-projects: one level, follow the parent goal, no cycles', () => {
  const m = { goals: [{ id: 'g1', name: 'G' }], items: [{ id: 'a', name: 'A', goalId: 'g1' }, { id: 'b', name: 'B', parentId: 'a' }, { id: 'c', name: 'C', parentId: 'b' }, { id: 'd', name: 'D', parentId: 'd' }] };
  C.normalizeTree(m);
  assert.equal(m.items[1].goalId, 'g1');
  assert.equal(m.items[2].parentId, undefined); // grandchild lifted to top level
  assert.equal(m.items[3].parentId, undefined);
  assert.deepEqual(C.childrenOf('a', m.items).map(x => x.id), ['b']);
});
t('restructure: separate changes, accept some, never deletes', () => {
  const map = { goals: [{ id: 'g1', name: 'Gym return', why: '' }], items: [
    { id: 'p1', name: 'Lance course', goalId: 'g1', tasks: [{ id: 't1', t: 'Watch module 1', dur: 60 }] },
    { id: 'p2', name: 'SMB course', tasks: [] }, { id: 'p3', name: 'Gym', goalId: 'g1', tasks: [] }] };
  const refs = { g1: 'g1', p1: 'p1', p2: 'p2', p3: 'p3' };
  const d = { goals: [{ ref: 'g1', name: 'Train 4x a week by March', why: 'Energy' }, { ref: '', name: 'Become a consistently profitable trader', why: 'Freedom' }],
    projects: [{ ref: '', name: 'Trading education', goal: 'Become a consistently profitable trader', parent: '', newTasks: [] },
      { ref: 'p1', name: 'Lance course', goal: '', parent: 'Trading education', newTasks: [{ name: 'Watch module 1', minutes: 60 }, { name: 'Take notes on module 2', minutes: 45 }] },
      { ref: 'p2', name: 'SMB course', goal: '', parent: 'Trading education', newTasks: [] },
      { ref: 'p3', name: 'Gym', goal: 'Train 4x a week by March', parent: '', newTasks: [] }] };
  const ch = C.restructureChanges(map, refs, d);
  assert.deepEqual(ch.map(c => c.kind), ['goal-edit', 'goal-add', 'proj-add', 'proj-parent', 'proj-tasks', 'proj-parent']);
  assert.deepEqual(ch[4].tasks.map(t => t.t), ['Take notes on module 2']); // duplicates dropped
  let n = 0; const keep = ch.filter((c, i) => i !== 5); // untick: SMB stays where it is
  C.applyRestructure(map, keep, () => 'x' + (++n), '2026-12-06T00:00:00Z');
  const edu = map.items.find(p => p.name === 'Trading education');
  assert.equal(map.goals.length, 2); assert.equal(map.goals[0].name, 'Train 4x a week by March');
  assert.equal(edu.goalId, map.goals[1].id);
  const lance = map.items.find(p => p.id === 'p1');
  assert.equal(lance.parentId, edu.id); assert.equal(lance.goalId, edu.goalId); assert.equal(lance.tasks.length, 2);
  assert.equal(map.items.find(p => p.id === 'p2').parentId, undefined);
  assert.equal(map.items.length, 4); // nothing removed
});
t('restructure: moving a main project carries its sub-projects; links to new goals', () => {
  const map = { goals: [], items: [{ id: 'a', name: 'A', tasks: [] }, { id: 'b', name: 'B', parentId: 'a', tasks: [] }, { id: 'c', name: 'C', tasks: [] }] };
  const ch = C.restructureChanges(map, { p1: 'a', p2: 'b', p3: 'c' }, { goals: [{ ref: '', name: 'Ship it', why: '' }], projects: [{ ref: 'p1', name: 'A', goal: '', parent: 'Edu', newTasks: [] }, { ref: '', name: 'Edu', goal: '', parent: '', newTasks: [] }, { ref: 'p3', name: 'C', goal: 'Ship it', parent: '', newTasks: [] }] });
  assert.deepEqual(ch.map(c => c.kind), ['goal-add', 'proj-parent', 'proj-add', 'proj-goal']);
  C.applyRestructure(map, ch, (() => { let i = 0; return () => 'n' + (++i); })(), 'now');
  const edu = map.items.find(p => p.name === 'Edu');
  assert.equal(map.items.find(p => p.id === 'a').parentId, edu.id);
  assert.equal(map.items.find(p => p.id === 'b').parentId, edu.id);
  assert.equal(map.items.find(p => p.id === 'c').goalId, map.goals[0].id);
});
t('restructure: a link to a goal you did not accept is skipped', () => {
  const map = { goals: [], items: [{ id: 'p1', name: 'A', tasks: [] }] };
  const ch = C.restructureChanges(map, { p1: 'p1' }, { goals: [{ ref: '', name: 'New goal', why: '' }], projects: [{ ref: 'p1', name: 'A', goal: 'New goal', parent: '', newTasks: [] }] });
  C.applyRestructure(map, ch.filter(c => c.kind !== 'goal-add'), () => 'z', 'now');
  assert.equal(map.items[0].goalId, undefined);
});
t('forceTick: linked nodes settle near their length, others spread', () => {
  const nodes = [{ x: 0, y: 0, vx: 0, vy: 0, r: 8, charge: 900 }, { x: 5, y: 0, vx: 0, vy: 0, r: 4, charge: 300 }, { x: 0, y: 5, vx: 0, vy: 0, r: 4, charge: 300 }];
  const links = [{ s: 0, t: 1, len: 60 }, { s: 0, t: 2, len: 60 }];
  for (let i = 0, a = 1; i < 400; i++, a *= 0.99) C.forceTick(nodes, links, Math.max(a, 0.05));
  const d = (p, q) => Math.hypot(p.x - q.x, p.y - q.y);
  assert.ok(d(nodes[0], nodes[1]) > 40 && d(nodes[0], nodes[1]) < 120, 'link length ' + d(nodes[0], nodes[1]));
  assert.ok(d(nodes[1], nodes[2]) > 40, 'leaves spread');
  assert.ok(nodes.every(n => Number.isFinite(n.x) && Number.isFinite(n.y)));
});
t('fitPlanBlocks: snaps, stays in free time, no overlaps, unknown tasks skipped', () => {
  const gaps = [{ s: 600, e: 720 }, { s: 900, e: 1080 }];
  const len = r => ({ a: 60, b: 45, c: 30, d: 90 })[r] || 0;
  const r = C.fitPlanBlocks(gaps, [
    { ref: 'a', start: '10:07', end: '11:00' }, { ref: 'b', start: '10:30', end: '11:15' }, // b overlaps a
    { ref: 'c', start: '12:30', end: '13:00' }, // not in free time
    { ref: 'd', start: '17:00', end: '19:00' }, // clipped to the gap end
    { ref: 'x', start: '15:00', end: '15:30' }, { ref: 'b', start: '15:00', end: '' }], len);
  assert.deepEqual(r.placed, [{ ref: 'a', s: 600, e: 660 }, { ref: 'b', s: 900, e: 945 }, { ref: 'd', s: 1020, e: 1080 }]);
  assert.deepEqual(r.skipped, ['b', 'c', 'x']);
});
t('fitWeekPlan: events first, each task once a week, only free time', () => {
  const g = { '2026-12-07': [{ s: 600, e: 900 }], '2026-12-08': [{ s: 600, e: 900 }] };
  const len = r => ({ a: 60, b: 45 })[r] || 0;
  const r = C.fitWeekPlan(g,
    [{ day: '2026-12-08', ref: 'a', start: '15:00', end: '16:00' }, { day: '2026-12-07', ref: 'a', start: '10:00', end: '11:00' }, { day: '2026-12-08', ref: 'a', start: '12:00', end: '13:00' }, { day: '2026-12-08', ref: 'b', start: '12:30', end: '13:15' }, { day: '2026-12-09', ref: 'b', start: '10:00', end: '11:00' }],
    [{ day: '2026-12-08', name: 'Dentist', start: '12:00', end: '13:00' }, { day: '2026-12-07', name: 'Too late', start: '20:00', end: '21:00' }], len);
  assert.deepEqual(r.events, [{ day: '2026-12-08', name: 'Dentist', s: 720, e: 780 }]);
  assert.deepEqual(r.placed, [{ day: '2026-12-07', ref: 'a', s: 600, e: 660 }]); // a only once; b clashes with the dentist; 12-09 isn't in the week
  assert.ok(r.skipped.includes('event: Too late') && r.skipped.includes('b'));
});
t('notifications: back-to-back blocks share one message; events get a heads-up', () => {
  const settings = { notify: {}, shutdownAt: 1305 };
  const days = { '2026-12-07': { plan: [{ id: 'a', s: 600, e: 660, c: 'study', t: 'Course' }, { id: 'b', s: 670, e: 715, c: 'gym', t: 'Gym' }, { id: 'c', s: 900, e: 960, c: 'home', t: 'Dentist', event: true }, { id: 'z', s: 1380, e: 1860, c: 'sleep' }], skip: [] } };
  const ev = C.dayEvents(days, '2026-12-07', settings, TZ);
  const kinds = ev.map(e => e.kind + ':' + (e.b ? e.b.id : '') + '@' + e.at).sort();
  assert.deepEqual(kinds, ['end:a@660', 'end:b@715', 'end:c@960', 'shutdown:@1305', 'start:a@600', 'start:c@885'].sort());
  const endA = ev.find(e => e.key.endsWith('a:end'));
  const m = C.eventMessage(endA, days, () => 'X');
  assert.match(m.body, /Next: Gym at 11:10 am/);
  assert.equal(C.eventMessage(endA, days, () => 'X', true).title, 'Gym · 11:10 – 11:55 am');
  assert.equal(C.eventMessage(ev.find(e => e.key.endsWith('c:start')), days, () => 'X').title, 'Dentist at 3 pm');
  assert.equal(C.eventMessage(ev.find(e => e.key.endsWith('b:end')), days, () => 'X', true), null);
});
t('late nights: window runs to sleep or 2 am, times after midnight fit, blocks move to the next day', () => {
  const days = { '2026-12-07': C.migrateDoc('d-2026-12-07', { plan: [{ id: 's', s: 1530, e: 1980, c: 'sleep' }] }), '2026-12-08': C.migrateDoc('d-2026-12-08', {}) };
  assert.deepEqual(C.dayWindow(days, '2026-12-07', TZ, null, 1380), { from: 1380, to: 1530 });
  assert.deepEqual(C.dayWindow(days, '2026-12-08', TZ, null, 600), { from: 600, to: 1560 });
  const r = C.fitPlanBlocks([{ s: 1380, e: 1530 }], [{ ref: 'a', start: '23:15', end: '00:15' }, { ref: 'b', start: '00:30', end: '01:15' }], () => 45);
  assert.deepEqual(r.placed, [{ ref: 'a', s: 1395, e: 1455 }, { ref: 'b', s: 1470, e: 1515 }]);
  assert.deepEqual(C.splitKey('2026-12-07', 1470, 1515), { key: '2026-12-08', s: 30, e: 75 });
  assert.deepEqual(C.splitKey('2026-12-07', 1395, 1455), { key: '2026-12-07', s: 1395, e: 1455 });
});
t('parseWindow: clear start and end only, past midnight when it crosses', () => {
  assert.deepEqual(C.parseWindow('plan 11 pm to 1 am'), { s: 1380, e: 1500 });
  assert.deepEqual(C.parseWindow('11pm-1am'), { s: 1380, e: 1500 });
  assert.deepEqual(C.parseWindow('from 22:30 until 00:30'), { s: 1350, e: 1470 });
  assert.deepEqual(C.parseWindow('11 to 1 am'), { s: 1380, e: 1500 });
  assert.deepEqual(C.parseWindow('6 pm to 8 pm please'), { s: 1080, e: 1200 });
  assert.equal(C.parseWindow('between 2 and 4'), null);
  assert.equal(C.parseWindow('after 9 pm'), null);
  assert.equal(C.parseWindow('move gym later'), null);
});
t('week: an event that crosses midnight keeps its real length', () => {
  const r = C.fitWeekPlan({ '2026-12-07': [{ s: 1320, e: 1560 }] }, [], [{ day: '2026-12-07', name: 'Call', start: '23:30', end: '00:30' }], () => 0);
  assert.deepEqual(r.events, [{ day: '2026-12-07', name: 'Call', s: 1410, e: 1470 }]);
});
console.log(n + ' tests passed');
