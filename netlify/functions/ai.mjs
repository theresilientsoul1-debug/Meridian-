import { admin } from '../lib/server.mjs';
import { aiConfigured, usage, ask } from '../lib/ai.mjs';

// GET: is AI on, and how much of this month's budget is used.
// POST { purpose }: runs one of the server's own prompts. Sprint 0 has only "ping" (a connection test);
// onboarding and the daily review add their purposes here. The app never sends its own system prompt.
const PURPOSES = {
  ping: () => ({
    system: 'You are Meridian, a calm personal planner. Reply with one short, warm sentence confirming you are connected. No emoji.',
    messages: [{ role: 'user', content: 'Connection test.' }],
    maxTokens: 300
  })
};
const MAX_BODY = 20000; // bytes

export default async (req) => {
  const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
  const sb = admin(); if (!sb) return json({ error: 'Server keys are not set in Netlify yet.' }, 503);
  const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  const { data, error } = await sb.auth.getUser(token);
  if (error || !data || !data.user) return json({ error: 'Not signed in' }, 401);
  const uid = data.user.id;

  if (req.method === 'GET') {
    let u = { used: 0, limit: 0 };
    try { u = await usage(sb, uid); } catch (_) { return json({ enabled: aiConfigured(), ready: false }); }
    return json({ enabled: aiConfigured(), ready: true, used: u.used, limit: u.limit, month: u.month });
  }
  if (req.method !== 'POST') return json({ error: 'GET or POST only' }, 405);
  const raw = await req.text();
  if (raw.length > MAX_BODY) return json({ error: 'Too large' }, 413);
  let body; try { body = JSON.parse(raw || '{}'); } catch (_) { return json({ error: 'Bad JSON' }, 400); }
  const make = PURPOSES[body && body.purpose];
  if (!make) return json({ error: 'Unknown purpose' }, 400);
  try { return json(await ask(sb, uid, make(body))); }
  catch (_) { return json({ ok: false, reason: 'error' }); }
};
