// Goal whiteboard: players post what they're grinding for and update it.
// Pure logic only (no Discord, no sheet): parsing, progress maths, board text.
//
// A goal is one of:
//   counter  target > 0, no parts      "500 elite caskets"   352/500
//   parts    target per part           "500 of each casket"  Easy 500/500, Medium 420/500…
//   yes/no   target 0, no parts        "Vorago pet"          in progress / done
// Overall progress of a goal with parts = average of the parts' percentages,
// each capped at 100% (1,000 easies don't make up for zero masters).

const MILESTONES = [25, 50, 75];
const MAX_PARTS = 10;
const MAX_TITLE = 60;
const MAX_NUMBER = 1e9;

const fmt = n => Math.round(Number(n) || 0).toLocaleString('en-US');
const clean = s => String(s ?? '').replace(/\s+/g, ' ').trim();
// Names shown in bold text and inside the board's code block: no characters that break Discord formatting.
const safe = s => clean(String(s ?? '').replace(/[`*_~|\\<>]/g, ''));
const safeName = s => clean(String(s ?? '').replace(/`/g, "'")) || 'someone';

// ---------------------------------------------------------------------------
// Numbers: "200", "1,140", "1.140", "1.5k", "2k", "1m"
// ---------------------------------------------------------------------------

const NUM = String.raw`(\d+(?:[.,]\d+)*)\s*([km])?(?![a-z])`;

function toNumber(digits, suffix) {
  const s = String(digits);
  let n;
  if (suffix) n = parseFloat(s.replace(',', '.')) * (suffix.toLowerCase() === 'k' ? 1e3 : 1e6);
  else if (/^\d{1,3}([.,]\d{3})+$/.test(s)) n = Number(s.replace(/[.,]/g, '')); // thousands separators
  else n = parseFloat(s.replace(',', '.'));
  return Number.isFinite(n) ? Math.floor(n) : NaN;
}

// ---------------------------------------------------------------------------
// Creating goals
// ---------------------------------------------------------------------------

/**
 * Sub-goals typed by a player: "easy, medium, hard" (each gets `target`) or
 * "Easy 500, Hard 300" / "Easy=500" (own targets). Returns { parts } or { error }.
 */
function parseParts(text, target) {
  const raw = clean(text);
  if (!raw) return { parts: [] };
  const pieces = raw.split(/\s*(?:[;|\n]|,(?!\d{3}\b))\s*/).map(clean).filter(Boolean);
  if (pieces.length > MAX_PARTS) return { error: `At most ${MAX_PARTS} sub-goals.` };
  const parts = [];
  for (const piece of pieces) {
    const m = new RegExp(String.raw`^(.*?)\s*[=:]?\s*${NUM}$`, 'i').exec(piece);
    let name = piece, t = target;
    if (m && clean(m[1])) { name = clean(m[1]); t = toNumber(m[2], m[3]); }
    name = safe(name).slice(0, 30);
    if (!name) return { error: 'A sub-goal needs a name.' };
    if (!t || t < 1) return { error: `"${name}" needs a number to reach. Give a target, or write it like "${name} 500".` };
    if (t > MAX_NUMBER) return { error: `"${name}": that number is too big.` };
    if (parts.some(p => p.name.toLowerCase() === name.toLowerCase())) return { error: `"${name}" is in the list twice.` };
    parts.push({ name, target: t, progress: 0 });
  }
  if (parts.length === 1) {
    if (/\s/.test(pieces[0])) return { error: `Separate sub-goals with commas, e.g. "Easy, Medium, Hard" or "Easy 500, Hard 300".` };
    return { error: 'One sub-goal is just a goal: leave sub-goals empty, or list 2 or more.' };
  }
  return { parts };
}

/** Checks and builds a new goal. Returns { goal } or { error }. */
function newGoal({ id, playerId, player, slot, title, target, partsText, now }) {
  const name = safe(title).slice(0, MAX_TITLE);
  if (!name) return { error: 'Give your goal a name.' };
  const t = Math.max(0, Math.floor(Number(target) || 0));
  if (t > MAX_NUMBER) return { error: 'That target is too big.' };
  const { parts, error } = parseParts(partsText, t);
  if (error) return { error };
  return { goal: {
    id, playerId: String(playerId), player: safeName(player), slot, title: name,
    target: parts.length ? 0 : t, progress: 0, parts,
    status: 'active', createdAt: now, updatedAt: now, doneAt: null, milestones: [], comment: ''
  } };
}

const kindOf = g => g.parts?.length ? 'parts' : (g.target > 0 ? 'counter' : 'yesno');

// ---------------------------------------------------------------------------
// Progress
// ---------------------------------------------------------------------------

/** 0–100, rounded down (99.9% never shows as 100%). */
function percent(g) {
  if (g.status === 'done') return 100;
  const k = kindOf(g);
  let f = 0;
  if (k === 'parts') f = g.parts.reduce((s, p) => s + Math.min(p.progress / p.target, 1), 0) / g.parts.length;
  else if (k === 'counter') f = Math.min(g.progress / g.target, 1);
  return Math.floor(f * 100 + 1e-9);
}

const isComplete = g => kindOf(g) !== 'yesno' && percent(g) >= 100;

function bar(pct, width = 10) {
  const full = Math.max(0, Math.min(width, Math.round(pct / 100 * width)));
  return '█'.repeat(full) + '░'.repeat(width - full);
}

/** "352/500", "1,530/2,500", "2/5 parts", "in progress" or "done". */
function progressText(g) {
  const k = kindOf(g);
  if (k === 'yesno') return g.status === 'done' ? 'done' : 'in progress';
  if (k === 'counter') return `${fmt(g.progress)}/${fmt(g.target)}`;
  const same = g.parts.every(p => p.target === g.parts[0].target);
  if (same) return `${fmt(g.parts.reduce((s, p) => s + Math.min(p.progress, p.target), 0))}/${fmt(g.parts.reduce((s, p) => s + p.target, 0))}`;
  return `${g.parts.filter(p => p.progress >= p.target).length}/${g.parts.length} parts`;
}

/** One line per goal: "500 of each casket · 1,530/2,500 (61%)". */
function summary(g) {
  if (kindOf(g) === 'yesno') return `${g.title} · ${progressText(g)}`;
  return `${g.title} · ${progressText(g)} (${percent(g)}%)`;
}

// ---------------------------------------------------------------------------
// Reading an update: "+20 master caskets", "200 total master", "=200 el"
// ---------------------------------------------------------------------------

const STOP = new Set(('update updated progress main goal goals casket caskets clue clues scroll scrolls total set to of my ' +
  'the i got get more now at in for and add added plus me just today another kc kills kill done finished have has a an ' +
  'is it this that please pls upcoming next').split(' '));
const words = s => clean(s).toLowerCase().split(/[^a-z0-9']+/).filter(Boolean);
const meaningful = w => w.length >= 2 && !STOP.has(w) && !/\d/.test(w);

/** Which part of `g` a piece of text names: an index, -1 (none) or 'ambiguous'. */
function matchPart(g, text) {
  if (!g.parts?.length) return -1;
  const low = ` ${words(text).join(' ')} `;
  const exact = g.parts.map((p, i) => [p, i]).filter(([p]) => low.includes(` ${words(p.name).join(' ')} `));
  if (exact.length === 1) return exact[0][1];
  if (exact.length > 1) {
    // "elite" and "elite master"? Prefer the longest name.
    const longest = exact.sort((a, b) => b[0].name.length - a[0].name.length);
    return longest[0][0].name.length > longest[1][0].name.length ? longest[0][1] : 'ambiguous';
  }
  const ws = words(text).filter(meaningful);
  const hits = new Set();
  for (const w of ws) {
    const single = w.length >= 4 ? w.replace(/ies$/, 'y').replace(/(es|s)$/, '') : w; // "elites" → elite, "easies" → easy
    g.parts.forEach((p, i) => { if (words(p.name).some(pw => pw.startsWith(w) || pw.startsWith(single) || pw === w.replace(/s$/, ''))) hits.add(i); });
  }
  if (hits.size === 1) return [...hits][0];
  return hits.size ? 'ambiguous' : -1;
}

/** How strongly a message points at goal `g` (title words + part names). */
function goalScore(g, text) {
  const ws = new Set(words(text).filter(w => meaningful(w) && w.length >= 3));
  const titleWords = words(g.title).filter(w => meaningful(w) && w.length >= 3);
  let score = 0;
  for (const tw of titleWords) if ([...ws].some(w => tw === w || (w.length >= 4 && tw.startsWith(w)))) score++;
  const pi = matchPart(g, text);
  if (pi !== -1 && pi !== 'ambiguous') score++;
  return score;
}

/** One "+20 master" piece → { mode, amount, rest } or { error }. */
function readAmount(piece) {
  const s = piece.toLowerCase();
  let m;
  const out = (mode, mm) => ({ mode, amount: toNumber(mm[mm.length - 2], mm[mm.length - 1]), rest: s.replace(mm[0], ' ') });
  if ((m = new RegExp(String.raw`([+-])\s*${NUM}`).exec(s))) return out(m[1] === '+' ? 'add' : 'sub', m);
  if ((m = new RegExp(String.raw`=\s*${NUM}`).exec(s))) return out('set', m);
  if ((m = new RegExp(String.raw`\b(?:total(?:\s+of)?|set\s+(?:it\s+)?to|now\s+(?:at|on)|at)\s*${NUM}`).exec(s))) return out('set', m);
  if ((m = new RegExp(String.raw`${NUM}(?=.*\btotal\b)`).exec(s))) return out('set', m);
  if ((m = new RegExp(String.raw`(?:^|\s)${NUM}`).exec(s))) return { error: 'unclear', amount: toNumber(m[1], m[2]) };
  return { error: 'none' };
}

const example = g => {
  const p = g.parts?.[g.parts.length - 1]?.name.toLowerCase();
  return p ? { add: `+20 ${p}`, set: `=200 ${p}` } : { add: '+20', set: '=200' };
};

/**
 * Reads a free-text update against a player's active goals (main first).
 * Returns { changes: [{ goalId, part, mode, amount }] } or { ask: "question back" }.
 */
function parseUpdate(text, goals) {
  const active = goals.filter(g => g.status === 'active');
  if (!active.length) return { ask: "You don't have a goal yet. Set one with `/goal set` in the server." };
  const main = active.find(g => g.slot === 'main');

  // Which goal: the main one, unless the message points more clearly at another.
  let goal = main || null;
  let best = main ? goalScore(main, text) : 0;
  for (const g of active) {
    if (g === main) continue;
    const sc = goalScore(g, text);
    if (sc > best) { best = sc; goal = g; }
  }
  if (!goal) {
    if (active.length === 1) goal = active[0];
    else {
      const hint = words(active[0].title).filter(meaningful)[0];
      return { ask: `Which goal? You have no main goal, so name the goal${hint ? `, e.g. "+20 ${hint}"` : ''}, or use \`/goal update\` and pick it.` };
    }
  }

  if (kindOf(goal) === 'yesno') return { ask: `"${goal.title}" has no counter. When you get it, use \`/goal done\` to tell everyone.` };

  const ex = example(goal);
  const pieces = String(text).split(/\s*(?:[;\n]|,(?!\d{3}\b)|\band\b)\s*/i).map(clean).filter(Boolean);
  const changes = [];
  for (const piece of pieces) {
    const a = readAmount(piece);
    if (a.error === 'none') continue;
    if (a.error === 'unclear') {
      const named = matchPart(goal, piece);
      const p = typeof named === 'number' && named >= 0 ? ' ' + goal.parts[named].name.toLowerCase() : ex.add.slice(3);
      return { ask: `Add ${fmt(a.amount)} or set the total to ${fmt(a.amount)}? Try "+${a.amount}${p}" or "=${a.amount}${p}".` };
    }
    if (!Number.isFinite(a.amount) || a.amount > MAX_NUMBER) return { ask: 'That number looks wrong. Try something like "' + ex.add + '".' };
    let part = -1;
    if (kindOf(goal) === 'parts') {
      part = matchPart(goal, a.rest);
      if (part === -1 && pieces.length === 1) part = matchPart(goal, text);
      if (part === 'ambiguous' || part === -1) {
        const names = goal.parts.map(p => p.name).join(', ');
        return { ask: `Which part of "${goal.title}"? ${names}. Try "${ex.add}" or "${ex.set}".` };
      }
    }
    if (changes.some(c => c.part === part)) return { ask: 'You named the same part twice. Send one change per part.' };
    changes.push({ goalId: goal.id, part, mode: a.mode, amount: a.amount });
  }
  if (!changes.length) return { ask: `I didn't find a number. Try "${ex.add}" to add, or "${ex.set}" to set your total.` };
  return { changes };
}

/**
 * Numbers that look like a typo (more than the whole target in one go, or a total over twice the target).
 * Returns ["+5,000 Master (target 500)"]; empty = nothing odd.
 */
function suspicious(goal, changes) {
  const out = [];
  for (const c of changes) {
    const holder = c.part >= 0 ? goal.parts[c.part] : goal;
    const target = holder.target;
    if (!target) continue;
    const after = c.mode === 'add' ? holder.progress + c.amount : c.mode === 'sub' ? holder.progress - c.amount : c.amount;
    if ((c.mode !== 'set' && c.amount > target) || after > 2 * target) {
      const sign = c.mode === 'add' ? '+' : c.mode === 'sub' ? '-' : '=';
      out.push(`${sign}${fmt(c.amount)}${c.part >= 0 ? ' ' + holder.name : ''} (target ${fmt(target)})`);
    }
  }
  return out;
}

/** Same as parseUpdate, for the /goal update command (progress text + chosen goal). */
function parseCommandUpdate(text, goal) {
  return parseUpdate(text, [{ ...goal, slot: 'main' }]);
}

// ---------------------------------------------------------------------------
// Applying an update
// ---------------------------------------------------------------------------

/**
 * Returns { goal: updated copy, lines: ["Master 120 → 140/500"], crossed: [50],
 * partsFinished: ["Easy"], complete } — `goal` is a new object, the input is untouched.
 */
function applyChanges(goal, changes, now) {
  const g = { ...goal, parts: (goal.parts || []).map(p => ({ ...p })), milestones: [...(goal.milestones || [])] };
  const beforePct = percent(goal);
  const lines = [];
  const partsFinished = [];
  for (const c of changes) {
    const holder = c.part >= 0 ? g.parts[c.part] : g;
    const before = holder.progress;
    let after = c.mode === 'add' ? before + c.amount : c.mode === 'sub' ? before - c.amount : c.amount;
    after = Math.max(0, Math.min(MAX_NUMBER, after));
    holder.progress = after;
    const target = c.part >= 0 ? holder.target : g.target;
    lines.push(`${c.part >= 0 ? holder.name + ' ' : ''}${fmt(before)} → ${fmt(after)}/${fmt(target)}`);
    if (c.part >= 0 && before < target && after >= target) partsFinished.push(holder.name);
  }
  g.updatedAt = now;
  const afterPct = percent(g);
  const crossed = MILESTONES.filter(m => beforePct < m && afterPct >= m && !g.milestones.includes(m) && afterPct < 100);
  g.milestones.push(...crossed);
  return { goal: g, lines, crossed, partsFinished, complete: isComplete(g) && !isComplete(goal), beforePct, afterPct };
}

// ---------------------------------------------------------------------------
// Text shown in Discord
// ---------------------------------------------------------------------------

const pad = (s, n) => { s = String(s); return s.length > n ? s.slice(0, n - 1) + '…' : s.padEnd(n); };
const shortDate = t => new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

function ago(t, now) {
  const d = Math.floor((now - t) / 86400000);
  if (d <= 0) return 'today';
  if (d === 1) return 'yesterday';
  if (d < 60) return `${d} days ago`;
  return `${Math.floor(d / 30)} months ago`;
}

/** The board's lines (main goals only, most recently updated first). */
function boardLines(goals, now) {
  const mains = goals.filter(g => g.status === 'active' && g.slot === 'main').sort((a, b) => b.updatedAt - a.updatedAt);
  const lines = [`MYRIAD GOAL WHITEBOARD · updated ${shortDate(now)}`, ''];
  if (!mains.length) lines.push('No goals yet. Be the first: /goal set');
  for (const g of mains) {
    const head = `${pad(g.player, 13)} ${pad(g.title, 20)}`;
    if (kindOf(g) === 'yesno') lines.push(`${head} in progress`);
    else lines.push(`${head} ${bar(percent(g))}  ${pad(progressText(g), 11)} (${percent(g)}%)`);
    if (kindOf(g) === 'parts') {
      lines.push(' '.repeat(14) + g.parts.map(p => `${p.name} ${fmt(p.progress)}${p.progress >= p.target ? ' ✓' : ''}`).join(' · '));
    }
  }
  return lines;
}

/** The board as Discord messages (code blocks of at most ~1,900 characters each). */
function boardMessages(goals, now) {
  const lines = boardLines(goals, now);
  const footer = 'Set yours with /goal set · update with /goal update or DM me "+20"';
  const chunks = [];
  let cur = [];
  for (const l of lines) {
    if ([...cur, l].join('\n').length > 1880) { chunks.push(cur); cur = []; }
    cur.push(l);
  }
  chunks.push(cur);
  return chunks.map((c, i) => '```\n' + c.join('\n') + '\n```' + (i === chunks.length - 1 ? footer : ''));
}

/** /goal view text for one player. */
function viewText(name, goals, now) {
  const main = goals.find(g => g.status === 'active' && g.slot === 'main');
  const up = upcoming(goals);
  const done = goals.filter(g => g.status === 'done').sort((a, b) => b.doneAt - a.doneAt).slice(0, 5);
  const out = [`${name}'s goals`, ''];
  if (main) {
    out.push(`Main:      ${summary(main)} · updated ${ago(main.updatedAt, now)}`);
    if (kindOf(main) === 'parts') {
      const w = Math.max(...main.parts.map(p => p.name.length));
      for (const p of main.parts) {
        const pct = Math.floor(Math.min(p.progress / p.target, 1) * 100);
        out.push(`  ${pad(p.name, w)}  ${bar(pct)}  ${fmt(p.progress)}/${fmt(p.target)}${p.progress >= p.target ? ' ✓' : ''}`);
      }
    }
  } else out.push('Main:      none yet');
  if (up.length) up.forEach((g, i) => out.push(`${i ? '           ' : 'Upcoming:  '}${i + 1}. ${kindOf(g) === 'yesno' ? g.title : summary(g)}`));
  if (done.length) out.push(`Completed: ${done.map(g => `${g.title} (${new Date(g.doneAt).toLocaleDateString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' })})`).join(', ')}`);
  return '```\n' + out.join('\n') + '\n```';
}

const upcoming = goals => goals.filter(g => g.status === 'active' && g.slot === 'upcoming').sort((a, b) => a.createdAt - b.createdAt);

/** "500/500 elite caskets in 74 days" for the Humble Brags post. */
function bragLine(g, now) {
  const days = Math.max(1, Math.round((now - g.createdAt) / 86400000));
  const what = kindOf(g) === 'yesno' ? g.title : `${g.title} · ${progressText(g)}`;
  return `${what} in ${days} day${days === 1 ? '' : 's'}`;
}

// ---------------------------------------------------------------------------
// Sheet rows (Goals tab): parts are kept readable, "Easy 500/500; Medium 420/500"
// ---------------------------------------------------------------------------

const partsToCell = parts => (parts || []).map(p => `${p.name} ${p.progress}/${p.target}`).join('; ');

function cellToParts(cell) {
  return clean(cell).split(/\s*;\s*/).filter(Boolean).map(s => {
    const m = /^(.*\S)\s+(\d+)\s*\/\s*(\d+)$/.exec(s);
    return m ? { name: m[1], progress: Number(m[2]), target: Number(m[3]) } : null;
  }).filter(p => p && p.target > 0);
}

function toRow(g) {
  return {
    goalId: g.id, player: g.player, playerId: g.playerId, slot: g.slot, title: g.title,
    target: g.target || '', progress: kindOf(g) === 'counter' ? g.progress : '', parts: partsToCell(g.parts),
    status: g.status, createdAt: g.createdAt, updatedAt: g.updatedAt, doneAt: g.doneAt || '',
    milestones: (g.milestones || []).join(','), comment: g.comment || ''
  };
}

function fromRow(r) {
  if (!r || !r.goalId || !r.playerId) return null;
  const status = ['active', 'done', 'dropped'].includes(String(r.status).trim().toLowerCase()) ? String(r.status).trim().toLowerCase() : 'active';
  return {
    id: String(r.goalId), playerId: String(r.playerId), player: safeName(r.player), title: safe(r.title) || '(no name)',
    slot: String(r.slot).trim().toLowerCase() === 'main' ? 'main' : 'upcoming',
    target: Math.max(0, Math.floor(Number(r.target) || 0)), progress: Math.max(0, Math.floor(Number(r.progress) || 0)),
    parts: cellToParts(r.parts).map(p => ({ ...p, name: safe(p.name) || 'part' })), status,
    createdAt: Number(r.createdAt) || 0, updatedAt: Number(r.updatedAt) || Number(r.createdAt) || 0, doneAt: Number(r.doneAt) || null,
    milestones: String(r.milestones || '').split(/[,\s]+/).map(Number).filter(n => MILESTONES.includes(n)),
    comment: clean(r.comment)
  };
}

/** Settings rows for the whiteboard (Settings tab keys). */
function readSettings(raw = {}) {
  const id = v => (String(v ?? '').match(/\d{5,}/g) || ['']).pop(); // a channel link: the last number is the channel
  return {
    // OFF unless the Settings tab says Whiteboard_Enabled = TRUE (then /goal, DMs and the board work).
    enabled: /^(true|yes|1|on|x|✓|✔)$/i.test(String(raw.Whiteboard_Enabled ?? '').trim()),
    boardChannelId: id(raw.Whiteboard_Channel_ID),
    milestoneChannelId: id(raw.Whiteboard_Milestone_Channel_ID),
    bragChannelId: id(raw.Whiteboard_Brag_Channel_ID),
    maxUpcoming: Math.min(10, Math.max(0, Math.floor(Number(raw.Whiteboard_Max_Upcoming ?? 5) || 0))),
    boardMessageIds: String(raw.Whiteboard_Message_ID || '').split(/[,\s]+/).filter(s => /^\d{5,}$/.test(s))
  };
}

module.exports = {
  MILESTONES, MAX_PARTS, toNumber, parseParts, newGoal, kindOf, percent, isComplete, bar, progressText, summary,
  matchPart, parseUpdate, parseCommandUpdate, suspicious, safe, applyChanges, boardLines, boardMessages, viewText, upcoming, bragLine,
  partsToCell, cellToParts, toRow, fromRow, readSettings, fmt
};
