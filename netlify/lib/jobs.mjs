import { cleanTurns, cleanCtx, onboardTurn, onboardProposal, cleanReview, reviewJob, cleanPlan, planJob, cleanProject, projectTasksJob, cleanRework, reworkJob, cleanRestructure, restructureJob, cleanPlanChat, planChatJob, cleanPlanWeek, planWeekJob } from './prompts.mjs';

// Every AI feature: which prompt it uses and which tier (provider + model) runs it.
export const PURPOSES = {
  ping: () => ({
    tier: 'quick',
    system: 'You are Meridian, a calm personal planner. Reply with one short, warm sentence confirming you are connected. No emoji.',
    messages: [{ role: 'user', content: 'Connection test.' }],
    maxTokens: 300
  }),
  onboard: b => { const t = cleanTurns(b.turns); return t && { ...onboardTurn(t, cleanCtx(b.ctx)), tier: 'deep' }; },
  review: b => reviewJob(cleanReview(b)),
  'plan-day': b => planJob(cleanPlan(b)),
  'plan-chat': b => planChatJob(cleanPlanChat(b)),
  'plan-week': b => { const r = cleanPlanWeek(b); return r.days.length && r.turns.length && planWeekJob(r); },
  'project-rework': b => { const r = cleanRework(b); return r.name && r.ask && reworkJob(r); },
  'map-restructure': b => { const r = cleanRestructure(b); return (r.projects.length || r.goals.length) && restructureJob(r); },
  'project-tasks': b => { const p = cleanProject(b); return p.name && projectTasksJob(p); },
  'onboard-propose': b => { const t = cleanTurns(b.turns); return t && { ...onboardProposal(t, cleanCtx(b.ctx)), tier: 'deep' }; }
};
export const MAX_BODY = 80000; // bytes

export async function authed(sb, req) {
  const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!token) return null;
  const { data, error } = await sb.auth.getUser(token);
  return error || !data || !data.user ? null : data.user.id;
}
export async function readJob(req) {
  const raw = await req.text();
  if (raw.length > MAX_BODY) return { error: 'Too large', status: 413 };
  let body; try { body = JSON.parse(raw || '{}'); } catch (_) { return { error: 'Bad JSON', status: 400 }; }
  const make = PURPOSES[body && body.purpose];
  if (!make) return { error: 'Unknown purpose', status: 400 };
  const job = make(body); if (!job) return { error: 'Nothing to send', status: 400 };
  return { body, job };
}

// Voice notes for the plan chats: a short recording, sent as raw bytes.
export const MAX_AUDIO = 4 * 1024 * 1024; // bytes; the app stops recording at 2 minutes, well under this
const AUDIO_TYPES = ['audio/webm', 'audio/mp4', 'audio/aac', 'audio/mpeg', 'audio/ogg', 'audio/wav', 'audio/x-m4a'];
// The base audio type ("audio/webm;codecs=opus" -> "audio/webm"), or '' when it isn't one we accept.
export function audioType(header) {
  const t = String(header || '').split(';')[0].trim().toLowerCase();
  return AUDIO_TYPES.includes(t) ? (t === 'audio/x-m4a' ? 'audio/mp4' : t) : '';
}
