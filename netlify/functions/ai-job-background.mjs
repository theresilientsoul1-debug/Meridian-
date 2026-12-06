import { admin } from '../lib/server.mjs';
import { ask } from '../lib/ai.mjs';
import { authed, readJob } from '../lib/jobs.mjs';

// Long AI jobs (onboarding runs Claude at high effort and can take longer than a normal request allows).
// Netlify answers 202 at once and runs this for up to 15 minutes. The result is written to the person's own
// docs row "job-<id>", which the app reads and then deletes.
export default async (req) => {
  if (req.method !== 'POST') return;
  const sb = admin(); if (!sb) return;
  const uid = await authed(sb, req); if (!uid) return;
  const r = await readJob(req);
  const jobId = String((r.body && r.body.jobId) || '').replace(/[^a-z0-9]/gi, '').slice(0, 24);
  if (!jobId) return;
  const put = body => sb.from('docs').upsert({ user_id: uid, id: 'job-' + jobId, body, updated_at: new Date().toISOString() });
  if (r.error) { await put({ status: 'done', result: { ok: false, reason: 'error' } }); return; }
  await put({ status: 'running', purpose: r.body.purpose });
  let result; try { result = await ask(sb, uid, r.job, { background: true }); } catch (_) { result = { ok: false, reason: 'error' }; }
  await put({ status: 'done', result });
};
