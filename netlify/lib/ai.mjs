import Anthropic from '@anthropic-ai/sdk';
import { monthKey, budgetLeft } from '../../public/core.js';

// AI is called only from the server. Keys live in Netlify environment variables, never in the app or the repo:
//   ANTHROPIC_API_KEY  (Claude)     GEMINI_API_KEY  (Google Gemini, free tier is fine for quick jobs)
// Each feature picks a "tier"; each tier maps to a provider and model. Override any tier with an env var,
// e.g. AI_TIER_QUICK="gemini:gemini-flash-latest" or AI_TIER_DEEP="claude:claude-opus-5-5".
const TIERS = {
  deep: { provider: 'claude', model: 'claude-opus-5-5', effort: 'high' },        // onboarding: builds everything else
  quick: { provider: 'gemini', model: 'gemini-flash-lite-latest', effort: 'low' } // short everyday jobs: answers in seconds
};
const FALLBACK = { provider: 'claude', model: 'claude-opus-5-5', effort: 'low' }; // only when there is no Gemini key at all
// Gemini quick jobs: think a little (the default thinks a lot and was timing out), and if Google is overloaded,
// try the lighter Flash-Lite model once. Never hands a Gemini job to Claude: the person wants quick jobs on Gemini.
const GEMINI_SPARE = process.env.AI_GEMINI_SPARE || 'gemini-flash-latest'; // Flash was taking 20 s+ on the free tier, so it's the spare
const HARD_CAP = Number(process.env.AI_MONTHLY_TOKEN_CAP || 2000000); // server-side ceiling for paid tokens per person per month

const hasKey = p => !!(p === 'claude' ? process.env.ANTHROPIC_API_KEY : process.env.GEMINI_API_KEY);
export function route(tier) {
  const base = TIERS[tier] || TIERS.quick, env = process.env['AI_TIER_' + String(tier).toUpperCase()];
  if (env && /^(claude|gemini):[\w.\-]+$/.test(env)) { const [provider, model] = env.split(':'); return { ...base, provider, model }; }
  return base;
}
export function aiConfigured() { return hasKey('claude') || hasKey('gemini'); }
export function providers() { return { claude: hasKey('claude'), gemini: hasKey('gemini') }; }

// Paid (Claude) tokens used this month, and the person's limit (their setting, never above the server cap).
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

async function callClaude(r, job) {
  const client = new Anthropic({ timeout: 10 * 60 * 1000, maxRetries: 1 });
  const stream = client.beta.messages.stream({
    model: r.model, max_tokens: job.maxTokens, system: job.system, messages: job.messages,
    output_config: job.schema ? { effort: r.effort, format: { type: 'json_schema', schema: job.schema } } : { effort: r.effort },
    betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default'
  });
  const res = await stream.finalMessage();
  const text = res.content.filter(b => b.type === 'text').map(b => b.text).join('').trim();
  return { text, stop: res.stop_reason === 'refusal' ? 'refusal' : res.stop_reason === 'max_tokens' ? 'max_tokens' : 'ok', inTok: res.usage.input_tokens || 0, outTok: res.usage.output_tokens || 0, paid: true };
}
async function callGemini(r, job, timeoutMs = 25000, thinking = true) {
  const contents = job.messages.map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] }));
  // Thinking tokens count toward maxOutputTokens, so leave room for them.
  const generationConfig = { maxOutputTokens: job.maxTokens + 4000 };
  if (thinking) generationConfig.thinkingConfig = { thinkingLevel: 'low' };
  if (job.schema) { generationConfig.responseMimeType = 'application/json'; generationConfig.responseJsonSchema = job.schema; }
  let res;
  try {
    res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(r.model)}:generateContent`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
      body: JSON.stringify({ systemInstruction: { parts: [{ text: job.system }] }, contents, generationConfig }),
      signal: AbortSignal.timeout(timeoutMs)
    });
  } catch (e) { const err = new Error('gemini timeout'); err.status = e && e.name === 'TimeoutError' ? 'timeout' : 'network'; throw err; }
  // An older model may not know thinkingLevel: try once without it.
  if (res.status === 400 && thinking) { const body = await res.text().catch(() => ''); if (/thinking/i.test(body)) return callGemini(r, job, timeoutMs, false); const e = new Error('gemini 400'); e.status = 400; throw e; }
  if (!res.ok) { const e = new Error('gemini ' + res.status); e.status = res.status; throw e; }
  const j = await res.json(), c = j.candidates && j.candidates[0];
  const text = ((c && c.content && c.content.parts) || []).map(p => p.text || '').join('').trim();
  const fr = c && c.finishReason;
  return { text, stop: fr === 'SAFETY' || fr === 'PROHIBITED_CONTENT' ? 'refusal' : fr === 'MAX_TOKENS' ? 'max_tokens' : 'ok', inTok: 0, outTok: 0, paid: false };
}

// One call. Returns { ok, text | data, model } or { ok: false, reason } — the app carries on without AI either way.
export async function ask(sb, uid, job, opt = {}) {
  job = { maxTokens: 1500, tier: 'quick', ...job };
  let r = route(job.tier);
  if (!hasKey(r.provider)) r = job.tier === 'quick' && hasKey('claude') ? FALLBACK : null;
  if (!r) return { ok: false, reason: 'off' };
  let u = null;
  const tryRun = async (rr) => {
    if (rr.provider === 'claude') {
      u = u || await usage(sb, uid);
      if (u.left < job.maxTokens + 2000) return { ok: false, reason: 'budget', used: u.used, limit: u.limit };
    }
    const out = await (rr.provider === 'claude' ? callClaude(rr, job) : callGemini(rr, job, rr.timeout || 25000));
    if (out.paid) await record(sb, uid, u, out.inTok, out.outTok);
    if (out.stop === 'refusal') return { ok: false, reason: 'declined' };
    if (out.stop === 'max_tokens') return { ok: false, reason: 'error' };
    if (job.schema) { try { return { ok: true, data: JSON.parse(out.text), model: rr.model }; } catch (_) { return { ok: false, reason: 'error' }; } }
    return { ok: true, text: out.text, model: rr.model };
  };
  // Time per Gemini attempt: background jobs can wait; a normal request must finish inside Netlify's 30 seconds.
  const long = !!opt.background;
  if (r.provider === 'gemini') r = { ...r, timeout: long ? 60000 : 17000 };
  try {
    return await tryRun(r);
  } catch (e) {
    // never log personal content: status codes only
    if (r.provider === 'gemini') {
      console.error('ai: gemini failed', e && e.status, '- trying', GEMINI_SPARE);
      if (r.model !== GEMINI_SPARE && [429, 500, 503, 504, 'timeout', 'network'].includes(e && e.status)) {
        try { return await tryRun({ ...r, model: GEMINI_SPARE, timeout: long ? 90000 : 9000 }); } catch (e2) { e = e2; console.error('ai: gemini spare failed', e && e.status); }
      }
      if (e && (e.status === 429 || e.status === 503 || e.status === 'timeout')) return { ok: false, reason: 'busy' };
      if (e && (e.status === 401 || e.status === 403)) return { ok: false, reason: 'off' };
      return { ok: false, reason: 'error' };
    }
    if (e instanceof Anthropic.RateLimitError) return { ok: false, reason: 'busy' };
    if (e instanceof Anthropic.AuthenticationError) { console.error('ai: Claude key rejected'); return { ok: false, reason: 'off' }; }
    if (e instanceof Anthropic.APIError) { console.error('ai: Claude api error', e.status); return { ok: false, reason: 'error' }; }
    console.error('ai: failed', e && (e.status || e.name));
    return { ok: false, reason: 'error' };
  }
}

// Speech to text on Gemini (quick and free). Returns { ok, text } or { ok: false, reason }. Never logs the audio or text.
export async function transcribe(bytes, mime) {
  if (!hasKey('gemini')) return { ok: false, reason: 'off' };
  const job = { tier: 'quick', maxTokens: 1200, system: 'You transcribe short voice notes for a personal day planner. Write exactly what the speaker said, in their language, as plain text with normal punctuation. Drop filler words like "um". If there is no speech, reply with nothing.' };
  const run = async model => {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
      body: JSON.stringify({ systemInstruction: { parts: [{ text: job.system }] }, contents: [{ role: 'user', parts: [{ inlineData: { mimeType: mime, data: Buffer.from(bytes).toString('base64') } }, { text: 'Transcribe this voice note.' }] }], generationConfig: { maxOutputTokens: job.maxTokens, temperature: 0 } }),
      signal: AbortSignal.timeout(12000)
    });
    if (!res.ok) { const e = new Error('gemini ' + res.status); e.status = res.status; throw e; }
    const j = await res.json(), c = j.candidates && j.candidates[0];
    return ((c && c.content && c.content.parts) || []).map(p => p.text || '').join('').trim();
  };
  const r = route('quick'), model = r.provider === 'gemini' ? r.model : 'gemini-flash-lite-latest';
  try { return { ok: true, text: await run(model) }; }
  catch (e) {
    console.error('transcribe: gemini failed', e && (e.status || e.name));
    if (model !== GEMINI_SPARE && e && [429, 500, 503, 504].includes(e.status)) {
      try { return { ok: true, text: await run(GEMINI_SPARE) }; } catch (e2) { e = e2; console.error('transcribe: spare failed', e && (e.status || e.name)); }
    }
    if (e && (e.status === 429 || e.status === 503 || e.name === 'TimeoutError')) return { ok: false, reason: 'busy' };
    if (e && (e.status === 401 || e.status === 403)) return { ok: false, reason: 'off' };
    return { ok: false, reason: 'error' };
  }
}
