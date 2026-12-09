import { admin } from '../lib/server.mjs';
import { transcribe } from '../lib/ai.mjs';
import { authed, audioType, MAX_AUDIO } from '../lib/jobs.mjs';

// POST raw audio (a voice note from the plan chat) -> { ok, text }. The app shows the text so you can fix it before sending.
export default async (req) => {
  const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  const sb = admin(); if (!sb) return json({ ok: false, reason: 'off' }, 503);
  const uid = await authed(sb, req); if (!uid) return json({ ok: false, reason: 'local' }, 401);
  const mime = audioType(req.headers.get('content-type')); if (!mime) return json({ ok: false, reason: 'error', error: 'Not audio' }, 415);
  if (Number(req.headers.get('content-length') || 0) > MAX_AUDIO) return json({ ok: false, reason: 'error', error: 'Too long' }, 413);
  const bytes = new Uint8Array(await req.arrayBuffer());
  if (bytes.length > MAX_AUDIO) return json({ ok: false, reason: 'error', error: 'Too long' }, 413);
  if (bytes.length < 500) return json({ ok: true, text: '' }); // a tap, not a voice note
  try { return json(await transcribe(bytes, mime)); } catch (_) { return json({ ok: false, reason: 'error' }); }
};
