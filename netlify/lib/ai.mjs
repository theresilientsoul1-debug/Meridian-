import Anthropic from '@anthropic-ai/sdk';
import { monthKey, budgetLeft } from '../../public/core.js';

// Claude is called only from here. Keys live in Netlify environment variables, never in the app.
export const MODEL = 'claude-opus-5-5';
const HARD_CAP = Number(process.env.AI_MONTHLY_TOKEN_CAP || 2000000); // server-side ceiling per person per month

export function aiConfigured() { return !!process.env.ANTHROPIC_API_KEY; }

// What this person has used this month, and how much they allow (their setting, never above the server cap).
export async function usage(sb, uid) {
  const month = monthKey(Date.now());
  const [{ data: row }, { data: st }] = await Promise.all([
    sb.from('ai_usage').select('input_tokens,output_tokens').eq('user_id', uid).eq('month', month).maybeSingle(),
    sb.from('docs').select('body').eq('user_id', uid).eq('id', 'settings').maybeSingle()
  ]);
  const used = row ? row.input_tokens + row.output_tokens : 0;
  const wanted = Number(st && st.body && st.body.ai && st.body.ai.monthlyTokens) || 500000;
  const limit = Math.min(wanted, HARD_CAP);
  return { month, used, limit, left: budgetLeft(used, limit), row };
}

async function record(sb, uid, u, inTok, outTok) {
  const prev = u.row || { input_tokens: 0, output_tokens: 0 };
  await sb.from('ai_usage').upsert({ user_id: uid, month: u.month, input_tokens: prev.input_tokens + inTok, output_tokens: prev.output_tokens + outTok, updated_at: new Date().toISOString() });
}

// One short call. Returns { ok, text } or { ok: false, reason } — the app carries on without AI either way.
export async function ask(sb, uid, { system, messages, maxTokens = 1500, effort = 'low' }) {
  if (!aiConfigured()) return { ok: false, reason: 'off' };
  const u = await usage(sb, uid);
  if (u.left < maxTokens + 2000) return { ok: false, reason: 'budget', used: u.used, limit: u.limit };
  const client = new Anthropic({ timeout: 25000, maxRetries: 1 });
  try {
    const res = await client.beta.messages.create({
      model: MODEL, max_tokens: maxTokens, system, messages,
      output_config: { effort },
      betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default'
    });
    await record(sb, uid, u, res.usage.input_tokens || 0, res.usage.output_tokens || 0);
    if (res.stop_reason === 'refusal') return { ok: false, reason: 'declined' };
    const text = res.content.filter(b => b.type === 'text').map(b => b.text).join('').trim();
    return { ok: true, text };
  } catch (e) {
    if (e instanceof Anthropic.RateLimitError) return { ok: false, reason: 'busy' };
    if (e instanceof Anthropic.AuthenticationError) { console.error('ai: key rejected'); return { ok: false, reason: 'off' }; }
    if (e instanceof Anthropic.APIError) { console.error('ai: api error', e.status); return { ok: false, reason: 'error' }; }
    console.error('ai: failed', e && e.name); // never log personal content
    return { ok: false, reason: 'error' };
  }
}
