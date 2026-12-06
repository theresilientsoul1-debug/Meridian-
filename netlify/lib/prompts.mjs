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
Cover, in this order, one question at a time: who they are and what fills their week; what they want to be true in 12 weeks (at most 3 goals, each an OUTCOME they'd call success, not a project name; if they answer with a project, ask what result it should bring); the projects that move each goal, and any smaller projects inside them; their typical day and fixed times; what has made other planners fail for them; anything else Meridian should know (health, energy, family time) only if they want to share.
Each reply: one short line that shows you understood (no flattery), then one clear question. Under 60 words. Never ask two questions at once.
Set ready to true only when you know their 12-week goals as outcomes, the projects behind them and their typical day, or when they say they're done. When ready is true, say in the reply that you have enough and they can see the suggested setup now.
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
- goals: their 12-week goals, at most 3, each a short OUTCOME they would recognise ("Launch course module one", "Pass the prop-firm evaluation"), never just a project name, with one line on why it matters to them.
- projects: every project or life area they named, at most 8. goal is the exact name of the goal it serves, or "" if none. parent is the exact name of another project in your list that this one sits inside as a sub-project (one level only; sub-projects give goal ""), or "" for a top-level project. Mark at most 3 as focus. weeklyHours is a realistic intention, not a stretch; 0 if unknown. category must be one of the existing categories or one you add in newCategories. nextStep is one concrete first action under 12 words.
- tasks (inside each project): the map they will pick from each day instead of planning from scratch. 3 to 8 small, concrete next tasks in a sensible order, each doable in one sitting (15 to 120 minutes, give minutes). Start each with a verb. Don't invent facts about their work; keep tasks generic where you don't know.
- newCategories: only categories their life needs that are missing (at most 3).
- dayTemplate: their typical weekday as blocks that do not overlap, start and end as 24-hour "HH:MM". Blocks may cross midnight (end earlier than start means next day). For anything tied to the New York market, set nyTime true and give the times in New York time (e.g. 09:30); otherwise give local time and nyTime false. Leave unknown parts of the day free rather than inventing.
- note: one sentence on anything you were unsure about, or "".
${ctxLine(ctx)}`,
    messages: [{ role: 'user', content: 'Here is our conversation:\n\n' + transcript }],
    maxTokens: 8000,
    effort: 'medium',
    schema: {
      type: 'object', additionalProperties: false,
      required: ['summary', 'roles', 'goals', 'projects', 'newCategories', 'dayTemplate', 'note'],
      properties: {
        summary: { type: 'string' },
        roles: { type: 'array', items: { type: 'string' } },
        goals: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['name', 'why'], properties: { name: { type: 'string' }, why: { type: 'string' } } } },
        projects: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['name', 'goal', 'parent', 'focus', 'weeklyHours', 'category', 'nextStep', 'tasks'],
          properties: { name: { type: 'string' }, goal: { type: 'string' }, parent: { type: 'string' }, focus: { type: 'boolean' }, weeklyHours: { type: 'number' }, category: { type: 'string' }, nextStep: { type: 'string' },
            tasks: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['name', 'minutes'], properties: { name: { type: 'string' }, minutes: { type: 'number' } } } } } } },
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

// Plan my day: pick a few tasks from their map and inbox for the free time. The app places them; the person ticks.
export function cleanPlan(b) {
  const r = b && typeof b.plan === 'object' ? b.plan : {};
  const list = (a, n, f) => (Array.isArray(a) ? a : []).slice(0, n).map(f).filter(Boolean);
  return {
    date: clip(r.date, 40), better: clip(r.better, 400), trader: !!r.trader,
    gaps: list(r.gaps, 12, x => clip(x, 20)), freeMin: Math.max(0, Math.min(1440, +r.freeMin || 0)),
    planned: list(r.planned, 20, x => clip(x, 80)),
    goals: list(r.goals, 3, x => clip(x, 100)),
    candidates: list(r.candidates, 60, x => x && clip(x.ref, 40) && clip(x.name, 120) ? { ref: clip(x.ref, 40), name: clip(x.name, 120), project: clip(x.project, 60), goal: clip(x.goal, 100), minutes: Math.max(15, Math.min(240, +x.minutes || 60)), focus: !!x.focus, due: !!x.due } : null)
  };
}
export function planJob(r) {
  const lines = r.candidates.map(c => `${c.ref} | ${c.name} | ${c.minutes} min | ${c.project || 'Inbox'}${c.goal ? ' → ' + c.goal : ''}${c.focus ? ' | focus' : ''}${c.due ? ' | due' : ''}`);
  return {
    tier: 'quick',
    system: `${VOICE}

You help plan one day. The person picks from their own map of tasks instead of planning from scratch. Choose a few tasks for the free time.
- Fit inside the free time with room to breathe: aim for about 70% of it, never more.
- Prefer tasks marked due, then focus projects, then the earliest open tasks of a project (they are listed in order). Spread across projects only when there's room; one project done well beats three touched.
- Order picks the way the day should run (deep work earlier when possible).
- Each pick gets a one-line why, specific to the task. No pressure language.
- note: one calm sentence about the day, or "".
${r.trader ? 'They are a day trader; the market session and the hour before it are already blocked.' : ''}`,
    messages: [{ role: 'user', content: `Day: ${r.date}.
Free time: ${r.gaps.join(', ') || 'none'} (${r.freeMin} min in total).
Already planned: ${r.planned.join('; ') || 'nothing'}.
12-week goals: ${r.goals.join('; ') || 'not set'}.
They said this would make today better: ${r.better || '(nothing noted)'}
Open tasks (ref | task | length | project → goal):
${lines.join('\n') || '(none)'}` }],
    maxTokens: 1500,
    schema: {
      type: 'object', additionalProperties: false, required: ['picks', 'note'],
      properties: {
        picks: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['ref', 'why'], properties: { ref: { type: 'string' }, why: { type: 'string' } } } },
        note: { type: 'string' }
      }
    }
  };
}

// Plan my day as a conversation: the AI places tasks on the dial itself, and changes them when asked.
export function cleanPlanChat(b) {
  const r = b && typeof b.plan === 'object' ? b.plan : {};
  const list = (a, n, f) => (Array.isArray(a) ? a : []).slice(0, n).map(f).filter(Boolean);
  const hm = x => /^\d{1,2}:\d{2}$/.test(String(x || '').trim()) ? String(x).trim() : '';
  return {
    date: clip(r.date, 40), nowTime: hm(r.nowTime), window: clip(r.window, 20), better: clip(r.better, 400), trader: !!r.trader,
    gaps: list(r.gaps, 12, x => clip(x, 20)), freeMin: Math.max(0, Math.min(1440, +r.freeMin || 0)),
    planned: list(r.planned, 24, x => clip(x, 80)), goals: list(r.goals, 4, x => clip(x, 100)),
    candidates: list(r.candidates, 60, x => x && clip(x.ref, 40) && clip(x.name, 120) ? { ref: clip(x.ref, 40), name: clip(x.name, 120), project: clip(x.project, 60), goal: clip(x.goal, 100), minutes: Math.max(15, Math.min(240, +x.minutes || 60)), focus: !!x.focus, due: !!x.due } : null),
    current: list(r.current, 20, x => x && clip(x.ref, 40) && hm(x.start) && hm(x.end) ? { ref: clip(x.ref, 40), start: hm(x.start), end: hm(x.end) } : null),
    turns: list(r.turns, 20, x => x && clip(x.t, 600) ? { r: x.r === 'ai' ? 'ai' : 'me', t: clip(x.t, 600) } : null)
  };
}
export function planChatJob(r) {
  const name = ref => (r.candidates.find(c => c.ref === ref) || {}).name || ref;
  const lines = r.candidates.map(c => `${c.ref} | ${c.name} | ${c.minutes} min | ${c.project || 'Inbox'}${c.goal ? ' → ' + c.goal : ''}${c.focus ? ' | focus' : ''}${c.due ? ' | due' : ''}`);
  const facts = `Day: ${r.date}.${r.nowTime ? ' It is now ' + r.nowTime + '.' : ''}
Free time you can use (24-hour; a range like 22:00–01:30 runs past midnight): ${r.gaps.join(', ') || 'none'} (${r.freeMin} min in total).${r.window ? '\nThey asked to plan only inside ' + r.window + '.' : ''}
Already on the dial, not yours to move: ${r.planned.join('; ') || 'nothing'}.
12-week goals: ${r.goals.join('; ') || 'not set'}.
They said this would make today better: ${r.better || '(nothing noted)'}
Your current plan (ref | start | end): ${r.current.map(c => `${c.ref} (${name(c.ref)}) ${c.start}–${c.end}`).join('; ') || 'nothing placed yet'}
Open tasks (ref | task | length | project → goal):
${lines.join('\n') || '(none)'}`;
  const msgs = [{ role: 'user', content: facts + '\n\n' + (r.turns.length ? 'Our conversation so far follows.' : 'Plan my day.') }];
  for (const t of r.turns) { const role = t.r === 'ai' ? 'assistant' : 'user'; if (msgs[msgs.length - 1].role === role) msgs[msgs.length - 1].content += '\n\n' + t.t; else msgs.push({ role, content: t.t }); }
  if (msgs[msgs.length - 1].role === 'assistant') msgs.push({ role: 'user', content: 'Go ahead.' });
  return {
    tier: 'quick',
    system: `${VOICE}

You plan the person's day for them and place tasks straight onto their 24-hour dial. They asked you to decide; they can undo with one tap or ask for changes.
- blocks: the COMPLETE plan you want on the dial now (it replaces your previous plan). Each block: ref of an open task, start and end as 24-hour "HH:MM", in 15-minute steps.
- Only inside the free time listed. Blocks never overlap each other. Leave at least 10 minutes between blocks.
- Free time can run past midnight (they trade late). Write times after midnight as "00:30", "01:15" and so on.
- If they name a time window ("11 pm to 1 am", "after the close"), put blocks only inside that window and fill it well (up to about 90%).
- Use about 70% of the free time unless they ask for more or less. One project done well beats three touched.
- Prefer tasks marked due, then focus projects, then the earliest open tasks of a project. Deep work earlier when possible. Keep each block's length close to the task's length unless they ask.
- When they ask for a change ("move gym later", "lighter day", "add the course"), change only what they asked and keep the rest where it was.
- reply: one to three short sentences saying what you placed or changed, using 12-hour times like 2:30 pm. No pressure language. If something they asked for can't fit, say so plainly.
${r.trader ? 'They are a day trader; the market session and the hour before it are already blocked.' : ''}`,
    messages: msgs,
    maxTokens: 2000,
    schema: {
      type: 'object', additionalProperties: false, required: ['reply', 'blocks'],
      properties: {
        reply: { type: 'string' },
        blocks: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['ref', 'start', 'end'], properties: { ref: { type: 'string' }, start: { type: 'string' }, end: { type: 'string' } } } }
      }
    }
  };
}

// Plan my week: asks about the week first (the app shows that question), then fills each day's free time from the map.
export function cleanPlanWeek(b) {
  const r = b && typeof b.plan === 'object' ? b.plan : {};
  const list = (a, n, f) => (Array.isArray(a) ? a : []).slice(0, n).map(f).filter(Boolean);
  const hm = x => /^\d{1,2}:\d{2}$/.test(String(x || '').trim()) ? String(x).trim() : '';
  const day = x => /^\d{4}-\d{2}-\d{2}$/.test(String(x || '')) ? String(x) : '';
  return {
    nowTime: hm(r.nowTime), trader: !!r.trader, goals: list(r.goals, 4, x => clip(x, 100)), better: clip(r.better, 400),
    days: list(r.days, 8, d => d && day(d.day) ? { day: day(d.day), label: clip(d.label, 30), market: clip(d.market, 40), gaps: list(d.gaps, 12, x => clip(x, 20)), planned: list(d.planned, 20, x => clip(x, 80)) } : null),
    candidates: list(r.candidates, 80, x => x && clip(x.ref, 40) && clip(x.name, 120) ? { ref: clip(x.ref, 40), name: clip(x.name, 120), project: clip(x.project, 60), goal: clip(x.goal, 100), minutes: Math.max(15, Math.min(240, +x.minutes || 60)), focus: !!x.focus, due: clip(x.due, 10), weeklyMin: Math.max(0, +x.weeklyMin || 0) } : null),
    current: list(r.current, 60, x => x && day(x.day) && hm(x.start) && hm(x.end) ? { day: day(x.day), ref: clip(x.ref, 40), name: clip(x.name, 60), start: hm(x.start), end: hm(x.end) } : null),
    turns: list(r.turns, 20, x => x && clip(x.t, 800) ? { r: x.r === 'ai' ? 'ai' : 'me', t: clip(x.t, 800) } : null)
  };
}
export function planWeekJob(r) {
  const lines = r.candidates.map(c => `${c.ref} | ${c.name} | ${c.minutes} min | ${c.project || 'Inbox'}${c.goal ? ' → ' + c.goal : ''}${c.focus ? ' | focus' : ''}${c.weeklyMin ? ' | project intends ' + Math.round(c.weeklyMin / 60 * 10) / 10 + 'h/week' : ''}${c.due ? ' | due ' + c.due : ''}`);
  const days = r.days.map(d => `${d.day} (${d.label}${d.market ? ', ' + d.market : ''}): free ${d.gaps.join(', ') || 'none'}; already on the dial: ${d.planned.join('; ') || 'nothing'}`);
  const facts = `${r.nowTime ? 'It is now ' + r.nowTime + ' on the first day listed.\n' : ''}The week (24-hour times):
${days.join('\n')}
12-week goals: ${r.goals.join('; ') || 'not set'}.
What they said would make tomorrow better: ${r.better || '(nothing noted)'}
Your current plan (day | ref or event | start–end): ${r.current.map(c => `${c.day} ${c.ref || 'event: ' + c.name} ${c.start}–${c.end}`).join('; ') || 'nothing placed yet'}
Open tasks (ref | task | length | project → goal):
${lines.join('\n') || '(none)'}`;
  const msgs = [{ role: 'user', content: facts + '\n\nOur conversation follows.' }];
  for (const t of r.turns) { const role = t.r === 'ai' ? 'assistant' : 'user'; if (msgs[msgs.length - 1].role === role) msgs[msgs.length - 1].content += '\n\n' + t.t; else msgs.push({ role, content: t.t }); }
  if (msgs[msgs.length - 1].role === 'assistant') msgs.push({ role: 'user', content: 'Go ahead.' });
  return {
    tier: 'quick',
    system: `${VOICE}

You plan the person's whole week so they don't have to plan every day. You place tasks from their map straight onto each day's dial; they can undo with one tap or ask for changes.
- blocks: the COMPLETE plan you want for the week now (it replaces your previous plan). Each block: day "YYYY-MM-DD", ref of an open task, start and end "HH:MM" in 15-minute steps. Each task appears at most once in the week.
- events: things they told you are happening (appointments, travel, family) that should block time on their dial: day, short name, start, end. Only what they actually said; skip anything already on the dial. If they gave no time, ask for it in your reply instead of guessing.
- Only inside each day's free time; free time can run past midnight (write "00:30" for half past midnight, on the same day it started). If they name a window for a day ("Tuesday 11 pm to 1 am"), use only that window that day. Nothing overlaps; leave at least 10 minutes between blocks. Days they said are off or busy get nothing.
- Use about 60% of each day's free time; lighter on days they asked to keep light. Spread each project across the week toward its weekly intention; keep the order of a project's tasks; focus projects and due items first; deep work earlier in the day.
- When they ask for a change, change only that and keep the rest where it was.
- reply: two to four short sentences: what the week looks like, any day you kept light and why, and at most one question if something is unclear. 12-hour times like 2:30 pm. No pressure language.
${r.trader ? 'They are a day trader; the market session and the hour before it are already blocked on market days.' : ''}`,
    messages: msgs,
    maxTokens: 6000,
    schema: {
      type: 'object', additionalProperties: false, required: ['reply', 'blocks', 'events'],
      properties: {
        reply: { type: 'string' },
        blocks: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['day', 'ref', 'start', 'end'], properties: { day: { type: 'string' }, ref: { type: 'string' }, start: { type: 'string' }, end: { type: 'string' } } } },
        events: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['day', 'name', 'start', 'end'], properties: { day: { type: 'string' }, name: { type: 'string' }, start: { type: 'string' }, end: { type: 'string' } } } }
      }
    }
  };
}

// Suggest the next tasks for one project (when the map runs thin).
export function cleanProject(b) {
  const p = b && typeof b.project === 'object' ? b.project : {};
  return { name: clip(p.name, 60), goal: clip(p.goal, 160), done: (Array.isArray(p.done) ? p.done : []).slice(-15).map(x => clip(x, 100)), open: (Array.isArray(p.open) ? p.open : []).slice(0, 20).map(x => clip(x, 100)), about: clip(b && b.about, 500) };
}
export function projectTasksJob(p) {
  return {
    tier: 'quick',
    system: `${VOICE}

Suggest the next small tasks for one project. 3 to 6 tasks, in a sensible order, each doable in one sitting (15 to 120 minutes, give minutes), each starting with a verb. Don't repeat open or done tasks. Don't invent facts; keep tasks generic where you don't know.`,
    messages: [{ role: 'user', content: `About them: ${p.about || 'unknown'}\nProject: ${p.name}\nGoal: ${p.goal || 'not set'}\nDone so far: ${p.done.join('; ') || 'nothing yet'}\nStill open: ${p.open.join('; ') || 'nothing'}` }],
    maxTokens: 800,
    schema: { type: 'object', additionalProperties: false, required: ['tasks'], properties: { tasks: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['name', 'minutes'], properties: { name: { type: 'string' }, minutes: { type: 'number' } } } } } }
  };
}

// Rework one project: the person says what they don't like; Claude proposes a revised setup they accept change by change.
export function cleanRework(b) {
  const p = b && typeof b.project === 'object' ? b.project : {};
  return {
    ask: clip(b && b.ask, 1200), about: clip(b && b.about, 600), goals: (Array.isArray(b && b.goals) ? b.goals : []).slice(0, 3).map(x => clip(x, 100)),
    name: clip(p.name, 60), purpose: clip(p.purpose, 200), goal: clip(p.goal, 100), weeklyHours: Math.max(0, Math.min(60, +p.weeklyHours || 0)),
    open: (Array.isArray(p.open) ? p.open : []).slice(0, 30).map(t => t && clip(t.ref, 20) ? { ref: clip(t.ref, 20), name: clip(t.name, 120), minutes: Math.max(15, Math.min(240, +t.minutes || 60)) } : null).filter(Boolean),
    done: (Array.isArray(p.done) ? p.done : []).slice(-15).map(x => clip(x, 100))
  };
}
export function reworkJob(r) {
  return {
    tier: 'deep',
    system: `${VOICE}

The person wants to change how one project is set up. Rework it around what they said. Keep what still works; change only what serves their request.
- name, purpose (one line: what the project is for), weeklyHours (realistic intention, 0 if unknown).
- tasks: the full revised list of OPEN tasks in order, 3 to 10, each doable in one sitting (15 to 120 minutes), each starting with a verb. For a task that keeps or edits an existing one, set ref to its ref; for a new task set ref to "".
- Existing open tasks you leave out will be offered for removal. Done tasks are never touched.
- note: one or two sentences on what you changed and why, in plain words.
Don't invent facts about their work; keep tasks generic where you don't know.`,
    messages: [{ role: 'user', content: `About them: ${r.about || 'unknown'}
Their 12-week goals: ${r.goals.join('; ') || 'not set'}
Project: ${r.name}
What it's for: ${r.purpose || 'not set'}
Serves goal: ${r.goal || 'none'}
Hours a week intended: ${r.weeklyHours || 'not set'}
Open tasks (ref | task | minutes):
${r.open.map(t => `${t.ref} | ${t.name} | ${t.minutes}`).join('\n') || '(none)'}
Done so far: ${r.done.join('; ') || 'nothing yet'}

What they want changed: ${r.ask}` }],
    maxTokens: 6000,
    schema: {
      type: 'object', additionalProperties: false, required: ['name', 'purpose', 'weeklyHours', 'tasks', 'note'],
      properties: {
        name: { type: 'string' }, purpose: { type: 'string' }, weeklyHours: { type: 'number' }, note: { type: 'string' },
        tasks: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['ref', 'name', 'minutes'], properties: { ref: { type: 'string' }, name: { type: 'string' }, minutes: { type: 'number' } } } }
      }
    }
  };
}

// Restructure the whole map: rereads the onboarding answers already given (never asks them again), plus any extra
// words about goals, and proposes goals → projects → sub-projects → new tasks. The app turns this into item-by-item picks.
export function cleanRestructure(b) {
  const m = b && typeof b.map === 'object' ? b.map : {};
  const arr = (a, n) => (Array.isArray(a) ? a : []).slice(0, n);
  return {
    turns: cleanTurns(b && b.turns) || [],
    goalsNote: clip(b && b.goalsNote, 1500), about: clip(b && b.about, 800),
    goals: arr(m.goals, 6).map(g => g && clip(g.ref, 10) ? { ref: clip(g.ref, 10), name: clip(g.name, 100), why: clip(g.why, 200) } : null).filter(Boolean),
    projects: arr(m.projects, 24).map(p => p && clip(p.ref, 10) ? { ref: clip(p.ref, 10), name: clip(p.name, 60), goal: clip(p.goal, 10), parent: clip(p.parent, 10), purpose: clip(p.purpose, 200), open: arr(p.open, 12).map(t => clip(t, 100)), done: Math.max(0, +p.done || 0) } : null).filter(Boolean)
  };
}
export function restructureJob(r) {
  const gName = ref => (r.goals.find(g => g.ref === ref) || {}).name || '';
  const pName = ref => (r.projects.find(p => p.ref === ref) || {}).name || '';
  const transcript = r.turns.map(x => (x.r === 'ai' ? 'Meridian: ' : 'Them: ') + x.t).join('\n');
  return {
    tier: 'deep',
    system: `${VOICE}

You are restructuring the person's life map so it reads clearly from the top down: goals, then projects, then sub-projects, then tasks.
- A goal is an OUTCOME for the next 12 weeks that they would recognise as success ("Pass the prop-firm evaluation", "Train four times a week"), never just the name of a project. At most 3 goals. If an existing goal is only a copy of a project name, rewrite it as the outcome behind it and keep its ref.
- Every project should serve a goal where it honestly does. A project that serves no goal is fine; leave goal "".
- Group related projects: a project can sit inside one parent project as a sub-project (one level only). You may propose a new parent project to group several existing ones (ref ""). Sub-projects take their goal from the parent, so give them goal "".
- Keep every existing project (use its ref) unless it truly belongs inside another as a sub-project. Nothing is ever deleted. Keep names unless a clearer name helps.
- newTasks: only tasks to ADD (0 to 5 per project), small and concrete, 15 to 120 minutes, each starting with a verb. Don't repeat existing tasks. New parent projects can have 0 tasks.
- Use the person's own words from the conversation. Don't invent facts about their work.
- note: two or three plain sentences on what you changed and why.`,
    messages: [{ role: 'user', content: `What they told Meridian when it got to know them:
${transcript || '(no conversation saved)'}

About them: ${r.about || 'unknown'}
What they add now about their goals: ${r.goalsNote || '(nothing extra)'}

Current goals (ref | goal | why):
${r.goals.map(g => `${g.ref} | ${g.name} | ${g.why || ''}`).join('\n') || '(none)'}

Current projects (ref | name | goal | inside project | what it's for | open tasks | tasks done):
${r.projects.map(p => `${p.ref} | ${p.name} | ${gName(p.goal) || '-'} | ${pName(p.parent) || '-'} | ${p.purpose || '-'} | ${p.open.join('; ') || '-'} | ${p.done}`).join('\n') || '(none)'}

In your answer, goal and parent are names exactly as you write them in your own goals and projects lists.` }],
    maxTokens: 10000,
    schema: {
      type: 'object', additionalProperties: false, required: ['goals', 'projects', 'note'],
      properties: {
        goals: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['ref', 'name', 'why'], properties: { ref: { type: 'string' }, name: { type: 'string' }, why: { type: 'string' } } } },
        projects: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['ref', 'name', 'goal', 'parent', 'newTasks'],
          properties: { ref: { type: 'string' }, name: { type: 'string' }, goal: { type: 'string' }, parent: { type: 'string' },
            newTasks: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['name', 'minutes'], properties: { name: { type: 'string' }, minutes: { type: 'number' } } } } } } },
        note: { type: 'string' }
      }
    }
  };
}
