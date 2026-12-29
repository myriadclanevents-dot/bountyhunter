'use strict';
/**
 * Cap streaks: how many weeks in a row someone has been on the citadel cap list.
 * Pure. State (Settings Cap_Streaks, bot-written): { from, names, base }
 *   from/names = the last finished week and who was on it, base = everyone's streak BEFORE that week.
 *   frozen = streaks kept by a streak freeze in that week [{ name, id }], used = ids of freezes spent in older weeks.
 * A freeze (bought in the Bounty shop) is spent when someone with a streak of 2+ misses a week: the streak stays, +0.
 * Keeping them apart lets a late 👍 for last week still count.
 * Counting starts with the first citadel week of 2027 (START); earlier weeks never count.
 * Weeks the bot did not see at all neither add to a streak nor break it.
 */
const DAY = 24 * 3600 * 1000;
const START = Date.UTC(2027, 0, 1);
/** Does the week starting at `from` count? Its middle must be in 2027 or later (the reset time is a guess). */
const counts = from => from + 3.5 * DAY >= START;
const key = n => String(n).toLowerCase().replace(/[\s_-]+/g, ' ').trim();
const parts = n => String(n).split(/[|/\\()[\]{}•·~,]+/).map(key).filter(Boolean);
/** "Dio | Diodegro" and "Diodegro" are the same person. */
const same = (a, b) => key(a) === key(b) || parts(a).includes(key(b)) || parts(b).includes(key(a));

function lookup(streaks, name) {
  let best = 0;
  for (const [n, v] of Object.entries(streaks || {})) if (v > best && same(n, name)) best = v;
  return best;
}

function read(raw) {
  try {
    const s = JSON.parse(String(raw || ''));
    if (!s || !Number.isFinite(s.from) || !Array.isArray(s.names) || !counts(s.from)) return null;
    const base = Object.fromEntries(Object.entries(s.base || {}).filter(([, v]) => Number.isInteger(v) && v > 0));
    const frozen = (Array.isArray(s.frozen) ? s.frozen : []).filter(f => f && f.name && f.id).map(f => ({ name: String(f.name), id: String(f.id) }));
    return { from: s.from, names: s.names.map(String), base, frozen, used: Array.isArray(s.used) ? s.used.map(String) : [] };
  } catch (_) { return null; }
}

/** Everyone's streak after the last finished week: { name: weeks }. A frozen streak stays what it was. */
const after = state => Object.fromEntries([
  ...(state?.frozen || []).map(f => [f.name, lookup(state.base, f.name)]),
  ...(state?.names || []).map(n => [n, lookup(state.base, n) + 1])]);

/** Who missed the week with a streak of 2+ and has a freeze bought before it ended. freezes: [{ id, time, names }]. */
function freeze({ base, names, used }, to, freezes) {
  const taken = new Set(used), out = [];
  for (const [name, v] of Object.entries(base)) {
    if (v < 2 || names.some(n => same(n, name))) continue;
    const f = freezes.find(x => !taken.has(x.id) && x.time < to && x.names.some(n => same(n, name)));
    if (f) { taken.add(f.id); out.push({ name, id: f.id }); }
  }
  return out;
}

/** Takes in the last finished week { from, to, names }; a newer one than saved moves the streaks on. */
function update(state, last, freezes = []) {
  const week = (base, used) => { const s = { from: last.from, names: [...last.names], base, used }; return { ...s, frozen: freeze(s, last.to ?? last.from + 7 * DAY, freezes) }; };
  if (!last || !counts(last.from)) return state;
  if (!state) return week({}, []);
  if (Math.abs(last.from - state.from) < DAY) return { ...week(state.base, state.used || []), from: state.from }; // a late screenshot gives the freeze back
  if (last.from < state.from) return state;
  return week(after(state), [...(state.used || []), ...(state.frozen || []).map(f => f.id)]);
}

/** Streaks of two weeks or more that end if the person does not cap this week: [{ name, streak }]. */
const atRisk = (state, liveNames) => Object.entries(after(state))
  .filter(([n, v]) => v >= 2 && !liveNames.some(x => same(x, n))).map(([name, streak]) => ({ name, streak }));

/**
 * The record: most cappers in one week of a year. log (Settings Cap_Week_Counts) = [{ from, n }], one per finished week,
 * so a late change to last week's list also corrects the record. Counts from 2027 on, a new record each year.
 */
const yearOf = from => new Date(from + 3.5 * DAY).getUTCFullYear();
function readCounts(raw) {
  try { const l = JSON.parse(String(raw || '')); return Array.isArray(l) ? l.filter(w => w && Number.isFinite(w.from) && Number.isInteger(w.n)) : []; } catch (_) { return []; }
}
function setCount(log, { from, n }) {
  if (!counts(from)) return log;
  return [...log.filter(w => Math.abs(w.from - from) >= DAY && yearOf(w.from) >= yearOf(from) - 1), { from, n }];
}
/** live: this week so far { from, n }. → { year, n, from } or null (nothing counted yet). */
function record(log, live) {
  if (!live || !counts(live.from)) return null;
  const best = setCount(log, live).filter(w => yearOf(w.from) === yearOf(live.from) && w.n > 0).sort((a, b) => b.n - a.n || a.from - b.from)[0];
  return best ? { year: yearOf(live.from), n: best.n, from: best.from } : null;
}

module.exports = { readCounts, setCount, record, counts, read, update, after, lookup, atRisk, same };
