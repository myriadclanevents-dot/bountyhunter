// Adventurer's Log reader: a 4th source for the cappers COMPARISON log (caps-auto.js).
//
// Takes the official clan member list and reads each member's public Adventurer's Log feed
// (last 20 events, with exact times), one player at a time, all day long.
//
// Jagex limits requests per IP and answers a plain 404 when you go too fast, the same answer
// as for a player without a public log. So 404s are only believed when a player whose log is
// known to work still loads right after them; otherwise the bot backs off and tries again later.
// "Could not read" is always reported as unknown (null), never as "did not cap".

const BASE = 'https://secure.runescape.com';
const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const GAP_MS = 20 * 1000;          // normal pause between requests
const MAX_GAP_MS = 5 * 60 * 1000;
const PAUSE_MS = 15 * 60 * 1000;   // after being limited
const RECHECK_MS = 3 * HOUR;       // a readable log
const HIDDEN_FIRST_MS = 6 * HOUR;  // looked hidden once: could still be the limit, so look again soon
const HIDDEN_RECHECK_MS = 2 * DAY; // looked hidden twice or more
const MEMBERS_MS = 12 * HOUR;
const BATCH_404 = 5;               // unconfirmed 404s before checking a known-good player
const KEEP_MS = 16 * DAY;
const FEED_MAX = 20;
const TIMEOUT_MS = 20 * 1000;

const key = n => String(n).toLowerCase().replace(/[\s_-]+/g, ' ').trim();

/** Clan member CSV → names. */
function parseMembers(csv) {
  const lines = String(csv || '').split(/\r?\n/);
  if (!/^Clanmate,/i.test(lines[0])) return [];
  return lines.slice(1).map(l => l.split(',')[0].replace(/\s+/g, ' ').trim()).filter(Boolean);
}

/** Feed XML → { caps: [ms], oldest: ms|null, count }, or null if it is not a feed. */
function parseFeed(xml) {
  const text = String(xml || '');
  if (!/<rss[\s>]/.test(text)) return null;
  const caps = [];
  let oldest = null;
  let count = 0;
  for (const item of text.split('<item>').slice(1)) {
    const t = Date.parse((item.match(/<pubDate>([^<]+)</) || [])[1]);
    if (!Number.isFinite(t)) continue;
    count++;
    if (oldest === null || t < oldest) oldest = t;
    if (/<title>\s*Capped at my Clan Citadel/i.test(item)) caps.push(t);
  }
  return { caps, oldest, count };
}

/** GET → { status, text }. Status 0 = network error. */
async function httpGet(url) {
  try {
    const res = await fetch(url, { headers: { 'User-Agent': 'MyriadClanBot/1.0' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    return { status: res.status, text: new TextDecoder('latin1').decode(await res.arrayBuffer()) };
  } catch (_) {
    return { status: 0, text: '' };
  }
}

/** The official clan member list → names ([] = could not be read). */
async function fetchMembers(clanName, get = httpGet) {
  const r = await get(`${BASE}/m=clan-hiscores/members_lite.ws?clanName=${encodeURIComponent(clanName)}`);
  return r.status === 200 ? parseMembers(r.text) : [];
}

function createReader({ clanName = 'Myriad', get = httpGet, now = Date.now } = {}) {
  const players = new Map(); // key -> { name, okAt, since, hiddenAt, member }
  const caps = new Map();    // key -> { name, times: Set(ms) }
  let membersAt = 0;
  let gap = GAP_MS;
  let suspects = [];         // keys that gave a 404 not confirmed yet
  let good = null;           // key of the last player whose log loaded
  let limited = 0;
  let dirty = false;

  const feedUrl = name => `${BASE}/m=adventurers-log/rssfeed?searchName=${encodeURIComponent(name)}`;

  function load(raw) {
    try {
      for (const [name, times] of Object.entries(JSON.parse(String(raw || '')))) {
        if (Array.isArray(times)) caps.set(key(name), { name, times: new Set(times.filter(Number.isFinite).map(s => s * 1000)) });
      }
    } catch (_) { /* nothing saved yet */ }
  }
  /** Text to save when there are new caps, else null. Call saved() once it is stored. */
  function toSave() {
    if (!dirty) return null;
    const out = {};
    for (const [k, c] of caps) {
      for (const t of c.times) if (now() - t > KEEP_MS) c.times.delete(t);
      if (c.times.size) out[c.name] = [...c.times].map(t => Math.floor(t / 1000)); else caps.delete(k);
    }
    dirty = false;
    return JSON.stringify(out);
  }

  function accept(p, feed) {
    const t = now();
    // `since` = from when this log is fully known: older events may have scrolled out of the feed.
    const from = feed.count < FEED_MAX ? 0 : feed.oldest;
    p.since = p.okAt && from <= p.okAt ? Math.min(p.since, from) : from;
    p.okAt = t;
    p.hiddenAt = 0;
    p.strikes = 0;
    good = key(p.name);
    for (const c of feed.caps) {
      if (t - c > KEEP_MS) continue;
      const k = key(p.name);
      if (!caps.has(k)) caps.set(k, { name: p.name, times: new Set() });
      if (!caps.get(k).times.has(c)) { caps.get(k).times.add(c); dirty = true; }
    }
  }

  function backOff() {
    limited++;
    suspects = [];
    gap = Math.min(MAX_GAP_MS, gap * 2);
    return PAUSE_MS;
  }

  function nextPlayer() {
    const t = now();
    let best = null;
    let bestAt = Infinity;
    for (const [k, p] of players) {
      if (!p.member || suspects.includes(k)) continue;
      if (p.hiddenAt && t - p.hiddenAt < (p.strikes > 1 ? HIDDEN_RECHECK_MS : HIDDEN_FIRST_MS)) continue;
      const at = p.hiddenAt || p.okAt;
      if (at && !p.hiddenAt && t - at < RECHECK_MS) continue;
      if (at < bestAt) { best = p; bestAt = at; }
    }
    return best;
  }

  /** One request. Returns how long to wait before the next one (ms). */
  async function tick() {
    if (now() - membersAt > MEMBERS_MS) {
      const names = await fetchMembers(clanName, get);
      if (!names.length) return PAUSE_MS;
      membersAt = now();
      const listed = new Set(names.map(key));
      for (const [k, p] of players) p.member = listed.has(k);
      for (const name of names) if (!players.has(key(name))) players.set(key(name), { name, okAt: 0, since: 0, hiddenAt: 0, strikes: 0, member: true });
      return gap;
    }

    const next = nextPlayer();
    if (suspects.length && good && (suspects.length >= BATCH_404 || !next)) {
      const p = players.get(good);
      const r = await get(feedUrl(p.name));
      const feed = r.status === 200 ? parseFeed(r.text) : null;
      if (!feed) { good = null; return backOff(); } // any other readable player can take over as the check
      for (const k of suspects) { const h = players.get(k); h.hiddenAt = now(); h.strikes++; }
      suspects = [];
      accept(p, feed);
      gap = Math.max(GAP_MS, Math.round(gap * 0.9));
      return gap;
    }
    if (!next) return suspects.length ? backOff() : 60 * 1000;

    const r = await get(feedUrl(next.name));
    const feed = r.status === 200 ? parseFeed(r.text) : null;
    if (feed) { accept(next, feed); return gap; }
    if (r.status !== 404) return backOff(); // 403/429/5xx/network
    suspects.push(key(next.name));
    // Nobody to check against and nothing but 404s: assume we are limited.
    if (!good && suspects.length >= BATCH_404 * 4) return backOff();
    return gap;
  }

  /** false = log read and no cap there; null = unknown. (Caps themselves come from capList.) */
  function noCap(name, { from, to }, ended) {
    const p = players.get(key(name));
    if (!p || !p.okAt || p.since > from) return null;
    return p.okAt >= (ended ? to : from) ? false : null;
  }

  function stats() {
    const m = [...players.values()].filter(p => p.member);
    return { members: m.length, readable: m.filter(p => p.okAt && !p.hiddenAt).length, hidden: m.filter(p => p.hiddenAt).length, limited, gap };
  }

  return {
    load, toSave, tick, noCap, stats,
    unsaved: () => { dirty = true; },
    capList: () => [...caps.values()].flatMap(c => [...c.times].map(t => ({ name: c.name, t })))
  };
}

/** Keeps reading in the background. enabled() is checked before every request. */
function startReader(reader, enabled) {
  const loop = async () => {
    let wait = 60 * 1000;
    try { if (enabled()) wait = await reader.tick(); } catch (err) { console.warn(`⚠️ Adventurer's Log reader: ${err.message}`); }
    setTimeout(loop, wait);
  };
  setTimeout(loop, 90 * 1000);
}

module.exports = { parseMembers, fetchMembers, parseFeed, createReader, startReader, GAP_MS, PAUSE_MS };
