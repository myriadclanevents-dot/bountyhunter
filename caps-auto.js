// Automatic cappers log, for COMPARISON. With the citadel board on (caps-status.js), its RSClanTrack
// names are also the list that counts; T and A never count.
//
// Every 30 minutes it reads RSClanTrack's clan roster ("Capped" column) and the Citadel
// Tracker bot's log channel, and keeps one live message per week in Cap_Auto_Channel_ID
// with every name and which source has it:
//   R = RSClanTrack roster · T = Citadel Tracker bot · A = Adventurer's Log (caps-adv.js) · M = manual entry with an admin 👍
// After a few weeks this shows which automatic source (if any) can replace manual entries.
//
// The week ends when most of RSClanTrack's cappers turn back to "No" on two reads in a row
// (same as the old log). State: Settings Cap_Auto_Week_State / Cap_Auto_Last_Week.

const { parseResetGuess, fetchResetGuess, resetBefore, weekSpan, resetText, DEFAULT_RESET, readLastWeek, sorted } = require('./caps');
const { createReader, startReader } = require('./caps-adv');

const SITE = 'https://rsclantrack.com';
const MAX_PAGES = 12;
const FETCH_TIMEOUT_MS = 30000;
const DAY = 24 * 3600 * 1000;

const decode = s => String(s)
  .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&nbsp;|&#160;/g, ' ')
  .replace(/\s+/g, ' ').trim();

/** One roster page → { rows: [{ name, capped }], page, pages }. rows = [] if the page is not a roster. */
function parseRoster(html) {
  const text = String(html || '');
  const rows = [];
  for (const chunk of text.split(/<div role="row"/).slice(1)) {
    const name = (chunk.match(/<a href="\/players\/\d+\/profile"[^>]*>([^<]+)<\/a>/) || [])[1];
    if (!name) continue; // header row
    const capped = /\bYes\s*<\/span>/.test(chunk) ? true : /\bNo\s*<\/span>/.test(chunk) ? false : null;
    if (capped === null) continue;
    rows.push({ name: decode(name), capped });
  }
  const pg = text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').match(/Page (\d+) of (\d+)/);
  return { rows, page: pg ? Number(pg[1]) : 1, pages: pg ? Number(pg[2]) : 1 };
}

async function fetchPage(clanId, page) {
  const url = `${SITE}/clans/${encodeURIComponent(clanId)}/?tab=members&ledger=roster&search=&ordering=-capped_this_week&page=${page}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { headers: { 'HX-Request': 'true', 'User-Agent': 'MyriadClanBot/1.0' }, signal: controller.signal });
    if (!res.ok) throw new Error(`RSClanTrack HTTP ${res.status}`);
    return parseRoster(await res.text());
  } finally {
    clearTimeout(timer);
  }
}

/** Everyone the site shows as capped this week. Throws if the site can't be read. */
async function fetchCappers(clanId, getPage = fetchPage) {
  const names = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const { rows, pages } = await getPage(clanId, page);
    if (!rows.length) {
      if (page === 1) throw new Error('RSClanTrack returned no roster rows (page layout changed?)');
      break;
    }
    for (const r of rows) if (r.capped) names.push(r.name);
    if (rows.some(r => !r.capped) || page >= pages) break; // sorted Yes-first: a "No" means we're done
  }
  return [...new Set(names)];
}

const key = n => String(n).toLowerCase().replace(/[\s_-]+/g, ' ').trim();

/** Bot state from Cap_Auto_Week_State (or a fresh one). */
function readState(raw) {
  try {
    const s = JSON.parse(String(raw || ''));
    if (s && Array.isArray(s.names) && Number.isFinite(s.start)) {
      return { start: s.start, names: s.names.map(String), messageId: String(s.messageId || ''), partial: Boolean(s.partial), pending: Array.isArray(s.pending) ? s.pending.map(String) : null };
    }
  } catch (_) { /* fresh */ }
  return null;
}

/** Does `current` (names capped now) look like the week was reset, compared with `names`? */
function looksReset(names, current, start, now) {
  if (!names.length) return false;
  const now_ = new Set(current.map(key));
  const missing = names.filter(n => !now_.has(key(n))).length;
  if (names.length <= 2) return missing === names.length && now - start >= 5 * DAY;
  return missing >= Math.max(2, Math.ceil(names.length / 2));
}

/**
 * One read of the site. Returns { state, changed, finished } where `finished` is the week
 * that just ended ({ start, end, names, partial, messageId }) or null.
 * A reset needs two reads in a row; names seen on the first one go to the new week.
 */
function step(state, current, now) {
  if (!state) return { state: { start: now, names: [...current], messageId: '', partial: true, pending: null }, changed: true, finished: null };
  const s = { ...state, names: [...state.names] };
  if (looksReset(s.names, current, s.start, now)) {
    if (!s.pending) return { state: { ...s, pending: [...current] }, changed: true, finished: null };
    const seen = new Set();
    const fresh = [...s.pending, ...current].filter(n => !seen.has(key(n)) && seen.add(key(n)));
    const finished = { start: s.start, end: now, names: s.names, partial: s.partial, messageId: s.messageId };
    return { state: { start: now, names: fresh, messageId: '', partial: false, pending: null }, changed: true, finished };
  }
  const have = new Set(s.names.map(key));
  const add = [...(s.pending || []), ...current].filter(n => !have.has(key(n)) && have.add(key(n)));
  const changed = add.length > 0 || s.pending !== null;
  return { state: { ...s, names: [...s.names, ...add], pending: null }, changed, finished: null };
}

// ---------------------------------------------------------------------------
// Citadel Tracker (another bot): "Thanks **Name** for capping in the Citadel on <t:123:F>!"
// ---------------------------------------------------------------------------
const TRACKER_LINE = /Thanks \*\*(.+?)\*\* for capping in the Citadel on <t:(\d+)(?::\w)?>/i;
const TRACKER_ANY = /Thanks \*\*.+?\*\* for .+? on <t:\d+/i;

/** A Citadel Tracker message → { name, t } for a cap, or null. */
function parseTrackerCap(content) {
  const m = String(content || '').match(TRACKER_LINE);
  return m ? { name: m[1].trim(), t: Number(m[2]) * 1000 } : null;
}

// Caps this close to a reset can land in either week (the reset time is a guess).
const RESET_GRACE_MS = 3 * 3600 * 1000;

/**
 * Every name from the four sources for one week, and which source has it.
 * rows: [{ name, r, t, m }] with r/m true|false (m null = no manual list for this week),
 * t true | false | 'near' (tracker cap only within RESET_GRACE_MS of a reset, so either week),
 * a (Adventurer's Log) like t, or null = that player's log could not be read.
 * adv: { caps: [{ name, t }], noCap(name) → false | null }, or null = source off.
 */
function compareSources({ rs, caps, manual, adv = null }, { from, to }, grace = RESET_GRACE_MS) {
  const near = t => Math.abs(t - from) < grace || Math.abs(t - to) < grace;
  const rows = new Map();
  const row = name => { const k = key(name); if (!rows.has(k)) rows.set(k, { name, r: false, t: false, a: null, m: manual ? false : null }); return rows.get(k); };
  for (const n of rs) row(n).r = true;
  for (const n of manual || []) row(n).m = true;
  const addTimed = (list, field) => {
    for (const c of list) {
      const inWeek = c.t >= from && c.t < to;
      const maybe = c.t >= from - grace && c.t < to + grace;
      if (!maybe) continue;
      const v = inWeek && !near(c.t) ? true : 'near';
      if (v !== true && !rows.has(key(c.name))) continue; // a boundary cap nobody else has here: belongs to the other week
      const x = row(c.name);
      if (x[field] !== true) x[field] = v;
    }
  };
  // Sure caps first, so a boundary cap in one list still finds a name only the other list has.
  const sure = c => c.t >= from && c.t < to && !near(c.t);
  const advCaps = adv ? adv.caps : [];
  addTimed(caps.filter(sure), 't');
  addTimed(advCaps.filter(sure), 'a');
  addTimed(caps.filter(c => !sure(c)), 't');
  addTimed(advCaps.filter(c => !sure(c)), 'a');
  if (adv) for (const x of rows.values()) if (x.a === null) x.a = adv.noCap(x.name);
  return sorted([...rows.values()].map(x => x.name)).map(n => rows.get(key(n)));
}

/** Counts per source and how many names all known sources agree on. */
function compareSummary(rows) {
  const n = f => rows.filter(f).length;
  const hasManual = rows.some(x => x.m !== null) || rows.length === 0;
  return {
    r: n(x => x.r), t: n(x => x.t === true), a: n(x => x.a === true), m: n(x => x.m === true), total: rows.length,
    agree: n(x => x.r && x.t !== false && x.a !== false && (x.m === null || x.m)),
    hasManual
  };
}

const mark = v => (v === 'near' ? '〰️' : v === null ? '➖' : v ? '✅' : '❌');

const AUTO_TITLE = '🤖 Citadel cappers · source check';
function compareEmbed(week, rows, { now, reset = DEFAULT_RESET, trackerSince = null, manualFound = true, advStats = null }) {
  const span = weekSpan(week, reset);
  const ts = (ms, f = 'f') => `<t:${Math.floor(ms / 1000)}:${f}>`;
  const sum = compareSummary(rows);
  let body = rows.length ? rows.map(x => `R${mark(x.r)} T${mark(x.t)} A${mark(x.a)} M${mark(x.m)}  ${x.name}`).join('\n') : '*Nobody on any source yet.*';
  if (body.length > 3300) {
    let cut = '';
    for (const line of body.split('\n')) { if ((cut + line).length > 3200) break; cut += `${line}\n`; }
    body = `${cut}… and more`;
  }
  const notes = [];
  // No note for a partial week: RSClanTrack's "capped this week" covers the whole week anyway.
  if (trackerSince == null) notes.push('*Citadel Tracker channel could not be read.*');
  else if (trackerSince > span.from) notes.push(`*Citadel Tracker only read from ${ts(trackerSince)}.*`);
  if (advStats) notes.push(`*Adventurer's Logs: ${advStats.readable} of ${advStats.members} members readable, ${advStats.hidden} without a public log, the rest not read yet.*`);
  if (!manualFound) notes.push('*No manual list for this week.*');
  const head = week.end
    ? `**Final.** Week ${ts(span.from)} → ${ts(span.to)}.`
    : `**This week so far.** Week started ${ts(span.from)}, next reset about ${ts(span.to)}. Updated ${ts(now, 'R')}.`;
  return {
    title: `${AUTO_TITLE}${week.end ? ' (final)' : ' (this week)'}`,
    description: `${head}\nRSClanTrack **${sum.r}** · Citadel Tracker **${sum.t}** · Adventurer's Log **${sum.a}** · Manual 👍 **${sum.m}** · all agree on **${sum.agree}** of ${sum.total}\n` +
      `R = RSClanTrack roster · T = Citadel Tracker bot · A = Adventurer's Log · M = manual entry with 👍\n✅ has it · ❌ doesn't · ➖ can't tell · 〰️ near the reset (could be either week)` +
      `${notes.length ? `\n${notes.join('\n')}` : ''}\n\n${body}`,
    color: week.end ? 0x95a5a6 : 0x7f8c8d,
    footer: { text: `Comparison only · names matched ignoring case/spaces, so a nickname that isn't the RSN shows as a difference · reset ${resetText(reset)}` }
  };
}

/** This feature's settings. Default channel = the old admin cappers channel; 'off' = disabled. */
function readAutoSettings(raw = {}) {
  const str = v => String(v ?? '').trim();
  const id = (v, def) => (/^off$/i.test(str(v)) ? '' : (str(v).match(/\d{5,}/) || [def])[0]);
  return {
    channelId: id(raw.Cap_Auto_Channel_ID, '1582649847310327930'),
    clanId: (str(raw.Cap_RSClanTrack_Clan_ID).match(/\d+/) || ['3313'])[0],
    trackerChannelId: id(raw.Cap_Tracker_Channel_ID, '1258202167655796826'),
    advLog: !/^off$/i.test(str(raw.Cap_Adventurers_Log)),
    clanName: str(raw.Cap_Clan_Name) || 'Myriad'
  };
}

// ---------------------------------------------------------------------------
// Running it
// ---------------------------------------------------------------------------
const NO_PINGS = { parse: [] };
const EVERY_MS = 30 * 60 * 1000;

/** manual() → { state, lastWeek } of the manual raffle (caps.js), for the M column. */
function start({ client, sheet, manual = () => ({}) }) {
  let state;     // undefined = not read yet
  let lastWeek;  // finished auto week: { start, end, names, messageId, partial }
  let running = false;
  let lastReadAt = 0;   // last time RSClanTrack was read
  let readOnce = false; // sources read at least once since the start
  let failures = 0;
  let reset = DEFAULT_RESET;
  let resetReadAt = 0;
  let lastText = new Map(); // messageId -> description last written (skip edits that change nothing)

  const first = readAutoSettings(sheet.getRawSettings());
  const adv = createReader({ clanName: first.clanName });
  let advLoaded = false;
  const loadAdv = () => { if (!advLoaded && sheet.isAvailable()) { adv.load(sheet.getRawSettings().Cap_Adv_Log); advLoaded = true; } return advLoaded; };
  const advOn = () => { const c = readAutoSettings(sheet.getRawSettings()); return Boolean(c.channelId && c.advLog); };

  const tracker = { caps: new Map(), lastId: null, since: null, channelId: '', warned: false };
  async function refreshTracker(channelId) {
    if (!channelId) return false;
    if (tracker.channelId !== channelId) Object.assign(tracker, { caps: new Map(), lastId: null, since: null, channelId });
    const ch = await client.channels.fetch(channelId).catch(() => null);
    if (!ch?.messages) { if (!tracker.warned) { tracker.warned = true; console.warn('⚠️ Cappers auto log: can\'t read the Citadel Tracker channel (needs View Channel + Read Message History).'); } return false; }
    const { SnowflakeUtil } = require('discord.js');
    const firstRead = !tracker.lastId;
    let after = tracker.lastId || SnowflakeUtil.generate({ timestamp: Date.now() - 15 * DAY }).toString();
    let oldestTracker = null;
    for (let page = 0; page < 30; page++) {
      const batch = await ch.messages.fetch({ after, limit: 100 }).catch(err => { if (!tracker.warned) { tracker.warned = true; console.warn(`⚠️ Cappers auto log: Citadel Tracker read failed: ${err.message}`); } return null; });
      if (!batch) return tracker.lastId != null;
      if (!batch.size) break;
      for (const m of batch.values()) {
        if (!m.author?.bot || !TRACKER_ANY.test(m.content)) continue;
        if (oldestTracker == null || m.createdTimestamp < oldestTracker) oldestTracker = m.createdTimestamp;
        const cap = parseTrackerCap(m.content);
        if (cap) tracker.caps.set(m.id, cap);
      }
      after = [...batch.keys()].reduce((a, b) => (BigInt(b) > BigInt(a) ? b : a));
      tracker.lastId = after;
      if (batch.size < 100) break;
    }
    if (!tracker.lastId) tracker.lastId = after;
    if (firstRead) tracker.since = oldestTracker ?? Date.now();
    tracker.warned = false;
    return true;
  }

  async function refreshReset(clanId) {
    if (Date.now() - resetReadAt < 6 * 3600 * 1000) return;
    resetReadAt = Date.now();
    const g = await fetchResetGuess(clanId).catch(() => null);
    if (g) reset = g;
  }

  /** The manual list for the week that starts at span.from (same reset), or null. */
  function manualFor(span) {
    const { state: ms, lastWeek: ml } = manual() || {};
    for (const w of [ms, ml]) if (w && w.v === 2 && Math.abs(w.start - span.from) < DAY) return w.names;
    return null;
  }

  function rowsFor(week) {
    const span = weekSpan(week, reset);
    const man = manualFor(span);
    const on = advOn();
    const rows = compareSources({ rs: week.names, caps: [...tracker.caps.values()], manual: man, adv: on ? { caps: adv.capList(), noCap: n => adv.noCap(n, span, Boolean(week.end)) } : null }, span);
    return { span, rows, man, on };
  }

  function embedFor(week, now) {
    const { rows, man, on } = rowsFor(week);
    return compareEmbed(week, rows, { now, reset, trackerSince: tracker.since, manualFound: man !== null, advStats: on ? adv.stats() : null });
  }

  /** This week and the last finished one for the public board (caps-status.js). null until the sources have been read. */
  function weeks() {
    const one = w => { if (!w || !readOnce) return null; const { span, rows } = rowsFor(w); return { span, rows, final: Boolean(w.end) }; };
    return { live: one(state), last: one(lastWeek), readAt: lastReadAt };
  }

  async function show(channel, messageId, embed, { force = false } = {}) {
    const msg = messageId ? await channel.messages.fetch(messageId).catch(() => null) : null;
    if (msg) {
      if (force || lastText.get(msg.id) !== embed.description) {
        await msg.edit({ embeds: [embed], components: [], allowedMentions: NO_PINGS }).catch(err => console.error(`⚠️ Cappers auto log: edit failed: ${err.message}`));
        lastText.set(msg.id, embed.description);
      }
      return msg;
    }
    const sent = await channel.send({ embeds: [embed], allowedMentions: NO_PINGS }).catch(err => { console.error(`⚠️ Cappers auto log: post failed: ${err.message}`); return null; });
    if (sent) lastText.set(sent.id, embed.description);
    return sent;
  }
  const pin = async (m, on) => { if (m && m.pinned !== on) await (on ? m.pin() : m.unpin()).catch(() => {}); };

  async function run() {
    const s = readAutoSettings(sheet.getRawSettings());
    if (!s.channelId || !sheet.isAvailable() || running) return;
    running = true;
    try {
      const raw = sheet.getRawSettings();
      if (state === undefined) state = readState(raw.Cap_Auto_Week_State);
      if (lastWeek === undefined) lastWeek = readLastWeek(raw.Cap_Auto_Last_Week);
      await refreshReset(s.clanId);
      await refreshTracker(s.trackerChannelId).catch(err => console.warn(`⚠️ Cappers auto log: Citadel Tracker check failed: ${err.message}`));
      if (loadAdv() && s.advLog) {
        const text = adv.toSave();
        if (text) await sheet.setSetting('Cap_Adv_Log', text).catch(err => { adv.unsaved(); console.warn(`⚠️ Cappers auto log: saving the Adventurer's Log caps failed: ${err.message}`); });
        const st = adv.stats();
        console.log(`📜 Adventurer's Logs: ${st.readable}/${st.members} readable, ${st.hidden} hidden, limited ${st.limited}x, one request per ${Math.round(st.gap / 1000)} s.`);
      }
      let current;
      try {
        current = await fetchCappers(s.clanId);
        failures = 0;
        lastReadAt = Date.now();
      } catch (err) {
        if (++failures === 1 || failures % 12 === 0) console.error(`⚠️ Cappers auto log: can't read RSClanTrack (${failures}x): ${err.message}`);
        return;
      }
      const t = Date.now();
      const res = step(state, current, t);
      const channel = await client.channels.fetch(s.channelId).catch(() => null);
      if (!channel?.send) { console.error('⚠️ Cappers auto log: the bot cannot post in Cap_Auto_Channel_ID.'); return; }

      if (res.finished) {
        const f = res.finished;
        const finalMsg = await show(channel, f.messageId, embedFor(f, t), { force: true });
        await pin(finalMsg, true);
        if (lastWeek?.messageId) await pin(await channel.messages.fetch(lastWeek.messageId).catch(() => null), false);
        lastWeek = { start: f.start, end: f.end, names: f.names, messageId: finalMsg?.id || '', winners: [], partial: f.partial };
        await sheet.setSetting('Cap_Auto_Last_Week', JSON.stringify(lastWeek));
        console.log(`🤖 Cappers auto log: week finished (${f.names.length} on RSClanTrack).`);
      } else if (lastWeek?.messageId && t - lastWeek.end < 3 * DAY) {
        // Manual 👍 can still come in late for last week: keep its comparison up to date.
        await show(channel, lastWeek.messageId, embedFor(lastWeek, t));
      }

      state = res.state;
      readOnce = true;
      const msg = await show(channel, state.messageId, embedFor(state, t));
      await pin(msg, true);
      if (msg && msg.id !== state.messageId) { state = { ...state, messageId: msg.id }; res.changed = true; }
      if (res.changed) await sheet.setSetting('Cap_Auto_Week_State', JSON.stringify(state));
    } catch (err) {
      console.error(`❌ Cappers auto log failed: ${err.message}`);
    } finally {
      running = false;
    }
  }

  const s = readAutoSettings(sheet.getRawSettings());
  console.log(`🤖 Cappers auto log (comparison): ${s.channelId ? `ON (channel ${s.channelId})` : 'OFF (Settings: Cap_Auto_Channel_ID is off)'}.`);
  setTimeout(run, 60 * 1000);
  startReader(adv, () => advOn() && loadAdv());
  setInterval(run, EVERY_MS);
  return { run, weeks, resetTime: () => reset };
}

module.exports = {
  parseRoster, fetchCappers, readState, looksReset, step, parseTrackerCap, compareSources, compareSummary, compareEmbed,
  readAutoSettings, parseResetGuess, resetBefore, start, AUTO_TITLE
};
