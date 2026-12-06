import { admin } from '../lib/server.mjs';
import { aiConfigured, providers, usage, ask } from '../lib/ai.mjs';
import { authed, readJob } from '../lib/jobs.mjs';

// GET: which AI providers are on, and how much of this month's paid budget is used.
// POST { purpose, ... }: runs a short job and answers straight away. Long jobs (onboarding) go to ai-job-background.
export default async (req) => {
  const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
  const sb = admin(); if (!sb) return json({ error: 'Server keys are not set in Netlify yet.' }, 503);
  const uid = await authed(sb, req); if (!uid) return json({ error: 'Not signed in' }, 401);
  if (req.method === 'GET') {
    try { const u = await usage(sb, uid); return json({ enabled: aiConfigured(), providers: providers(), ready: true, used: u.used, limit: u.limit, month: u.month }); }
    catch (_) { return json({ enabled: aiConfigured(), providers: providers(), ready: false }); }
  }
  if (req.method !== 'POST') return json({ error: 'GET or POST only' }, 405);
  const r = await readJob(req); if (r.error) return json({ error: r.error }, r.status);
  try { return json(await ask(sb, uid, r.job)); } catch (_) { return json({ ok: false, reason: 'error' }); }
};
