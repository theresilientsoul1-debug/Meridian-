// Server-side prompts. The app sends only short, size-limited text; it never sends its own instructions.
const clip = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

// Validates the onboarding conversation the app sends: up to 40 short turns.
export function cleanTurns(turns) {
  if (!Array.isArray(turns)) return null;
  const out = turns.slice(-40).map(x => ({ r: x && x.r === 'ai' ? 'ai' : 'me', t: clip(x && x.t, 1500) })).filter(x => x.t);
  return out.length ? out : null;
}
export function cleanCtx(ctx) {
  const c = ctx && typeof ctx === 'object' ? ctx : {};
  return {
    cats: (Array.isArray(c.cats) ? c.cats : []).slice(0, 20).map(x => clip(x, 30)).filter(Boolean),
    trader: !!c.trader,
    session: clip(c.session, 80),
    today: clip(c.today, 40)
  };
}
// Claude needs alternating turns starting with the user.
function toMessages(turns) {
  const msgs = [];
  for (const x of turns) {
    const role = x.r === 'ai' ? 'assistant' : 'user';
    if (msgs.length && msgs[msgs.length - 1].role === role) msgs[msgs.length - 1].content += '\n\n' + x.t;
    else msgs.push({ role, content: x.t });
  }
  if (msgs[0] && msgs[0].role === 'assistant') msgs.unshift({ role: 'user', content: '(I opened the get-to-know-you session.)' });
  return msgs;
}

const VOICE = `You are Meridian, a calm, honest personal planner. The person uses Meridian as the one app that organises their life.
Principles you never break: no guilt, no streaks, no pressure, no hype, no emoji. Plain, warm, short sentences. "Partly" is a fine answer. The person decides; you only suggest.`;

function ctxLine(ctx) {
  return `Context from the app: today is ${ctx.today || 'unknown'}; time zone Asia/Tbilisi (UTC+4). Existing categories: ${ctx.cats.join(', ') || 'none'}.` +
    (ctx.trader ? ` They are a day trader; their session follows the New York open (${ctx.session || '9:30 am ET'}).` : '');
}

export function onboardTurn(turns, ctx) {
  const answers = turns.filter(x => x.r === 'me').length;
  return {
    system: `${VOICE}

You are running a short get-to-know-you session (about 8 questions) so Meridian can be set up around this person's real life.
Cover, in a natural order, one question at a time: who they are and what fills their week; the projects or areas they are working on; what they want from the next 12 weeks (at most 3 goals that matter most); their typical day and fixed times; what has made other planners fail for them; anything else Meridian should know (health, energy, family time) only if they want to share.
Each reply: one short line that shows you understood (no flattery), then one clear question. Under 60 words. Never ask two questions at once.
Set ready to true only when you know their main projects, their 12-week goals and their typical day, or when they say they're done. When ready is true, say in the reply that you have enough and they can see the suggested setup now.
${ctxLine(ctx)}
They have answered ${answers} question${answers === 1 ? '' : 's'} so far.`,
    messages: toMessages(turns),
    maxTokens: 900,
    effort: 'low',
    schema: {
      type: 'object', additionalProperties: false, required: ['reply', 'ready'],
      properties: { reply: { type: 'string' }, ready: { type: 'boolean' } }
    }
  };
}

export function onboardProposal(turns, ctx) {
  const transcript = turns.map(x => (x.r === 'ai' ? 'Meridian: ' : 'Them: ') + x.t).join('\n');
  return {
    system: `${VOICE}

From the get-to-know-you conversation, propose a setup the person will accept or reject item by item.
- summary: 2 to 4 sentences, second person ("You..."), about who they are and what matters now. Factual, kind, no praise.
- roles: short labels (e.g. "Trader", "Course creator").
- projects: every project or life area they named, at most 6. Mark at most 3 as focus (the 12-week goals). weeklyHours is a realistic intention, not a stretch; 0 if unknown. category must be one of the existing categories or one you add in newCategories. nextStep is one concrete first action under 12 words.
- newCategories: only categories their life needs that are missing (at most 3).
- dayTemplate: their typical weekday as blocks that do not overlap, start and end as 24-hour "HH:MM". Blocks may cross midnight (end earlier than start means next day). For anything tied to the New York market, set nyTime true and give the times in New York time (e.g. 09:30); otherwise give local time and nyTime false. Leave unknown parts of the day free rather than inventing.
- note: one sentence on anything you were unsure about, or "".
${ctxLine(ctx)}`,
    messages: [{ role: 'user', content: 'Here is our conversation:\n\n' + transcript }],
    maxTokens: 4000,
    effort: 'medium',
    schema: {
      type: 'object', additionalProperties: false,
      required: ['summary', 'roles', 'projects', 'newCategories', 'dayTemplate', 'note'],
      properties: {
        summary: { type: 'string' },
        roles: { type: 'array', items: { type: 'string' } },
        projects: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['name', 'goal', 'focus', 'weeklyHours', 'category', 'nextStep'],
          properties: { name: { type: 'string' }, goal: { type: 'string' }, focus: { type: 'boolean' }, weeklyHours: { type: 'number' }, category: { type: 'string' }, nextStep: { type: 'string' } } } },
        newCategories: { type: 'array', items: { type: 'string' } },
        dayTemplate: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['name', 'category', 'start', 'end', 'nyTime'],
          properties: { name: { type: 'string' }, category: { type: 'string' }, start: { type: 'string' }, end: { type: 'string' }, nyTime: { type: 'boolean' } } } },
        note: { type: 'string' }
      }
    }
  };
}

// Evening review: the app sends a compact summary of the day (no raw docs). Answer: one reflection, up to 3 suggestions.
export function cleanReview(b) {
  const r = b && typeof b.review === 'object' ? b.review : {};
  const list = (a, n, f) => (Array.isArray(a) ? a : []).slice(0, n).map(f).filter(Boolean);
  return {
    date: clip(r.date, 40), tomorrow: clip(r.tomorrow, 40),
    learned: clip(r.learned, 600), better: clip(r.better, 600),
    byCat: list(r.byCat, 12, x => x && clip(x.name, 30) ? { name: clip(x.name, 30), planned: +x.planned || 0, confirmed: +x.confirmed || 0 } : null),
    skipped: list(r.skipped, 10, x => clip(x, 60)),
    projects: list(r.projects, 6, x => x && clip(x.name, 60) ? { name: clip(x.name, 60), goal: clip(x.goal, 160), today: +x.today || 0, weekly: +x.weekly || 0, nextStep: clip(x.nextStep, 120) } : null),
    tomorrowPlan: list(r.tomorrowPlan, 20, x => clip(x, 80)),
    freeTomorrow: list(r.freeTomorrow, 10, x => clip(x, 40)),
    cats: list(r.cats, 20, x => clip(x, 30)),
    trader: !!r.trader
  };
}
export function reviewJob(r) {
  const h = m => (m / 60).toFixed(1).replace(/\.0$/, '') + 'h';
  const summary = [
    `Day: ${r.date}.`,
    r.byCat.length ? 'Planned vs confirmed: ' + r.byCat.map(c => `${c.name} ${h(c.planned)} planned, ${h(c.confirmed)} confirmed`).join('; ') + '.' : 'Nothing planned or confirmed.',
    r.skipped.length ? "Didn't happen: " + r.skipped.join(', ') + '.' : '',
    r.projects.length ? 'Focus projects: ' + r.projects.map(p => `${p.name} (goal: ${p.goal || 'not set'}; today ${h(p.today)}; intends ${h(p.weekly)}/week; next step: ${p.nextStep || 'none'})`).join('; ') + '.' : '',
    `What they learned: ${r.learned || '(left blank)'}`,
    `What would make tomorrow better: ${r.better || '(left blank)'}`,
    `Tomorrow (${r.tomorrow}) already planned: ${r.tomorrowPlan.join('; ') || 'nothing'}.`,
    `Free time tomorrow: ${r.freeTomorrow.join(', ') || 'none'}.`,
    `Categories: ${r.cats.join(', ')}.`
  ].filter(Boolean).join('\n');
  return {
    tier: 'quick',
    system: `${VOICE}

You help with a two-minute evening review. Write:
- reflection: 2 to 3 short sentences. Notice one true thing from today's numbers or their words, kindly and specifically. If something didn't happen, treat it as information, never failure. No praise inflation, no lecturing.
- suggestions: 0 to 3 concrete blocks for tomorrow that would move a focus project forward or act on what they said would make tomorrow better. Only inside the free time listed, 24-hour "HH:MM" local times, 30 to 120 minutes each, category from the list. Each has a one-line why. Fewer is better; an empty list is fine if tomorrow already looks right.
${r.trader ? 'They are a day trader; keep the trading session and the hour before it clear.' : ''}`,
    messages: [{ role: 'user', content: summary }],
    maxTokens: 1200,
    schema: {
      type: 'object', additionalProperties: false, required: ['reflection', 'suggestions'],
      properties: {
        reflection: { type: 'string' },
        suggestions: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['name', 'category', 'start', 'end', 'why'],
          properties: { name: { type: 'string' }, category: { type: 'string' }, start: { type: 'string' }, end: { type: 'string' }, why: { type: 'string' } } } }
      }
    }
  };
}
