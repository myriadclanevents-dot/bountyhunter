'use strict';
/**
 * Cap streaks: how many weeks in a row someone has been on the citadel cap list.
 * Pure. State (Settings Cap_Streaks, bot-written): { from, names, base }
 *   from/names = the last finished week and who was on it, base = everyone's streak BEFORE that week.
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
    return { from: s.from, names: s.names.map(String), base };
  } catch (_) { return null; }
}

/** Everyone's streak after the last finished week: { name: weeks }. */
const after = state => Object.fromEntries((state?.names || []).map(n => [n, lookup(state.base, n) + 1]));

/** Takes in the last finished week { from, names }; a newer one than saved moves the streaks on. */
function update(state, last) {
  if (!last || !counts(last.from)) return state;
  if (!state) return { from: last.from, names: [...last.names], base: {} };
  if (Math.abs(last.from - state.from) < DAY) return { ...state, names: [...last.names] };
  if (last.from < state.from) return state;
  return { from: last.from, names: [...last.names], base: after(state) };
}

/** Streaks of two weeks or more that end if the person does not cap this week: [{ name, streak }]. */
const atRisk = (state, liveNames) => Object.entries(after(state))
  .filter(([n, v]) => v >= 2 && !liveNames.some(x => same(x, n))).map(([name, streak]) => ({ name, streak }));

module.exports = { counts, read, update, after, lookup, atRisk, same };
