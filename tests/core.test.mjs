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
console.log(n + ' tests passed');
