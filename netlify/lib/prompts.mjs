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
