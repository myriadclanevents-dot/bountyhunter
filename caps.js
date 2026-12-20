// Weekly citadel cappers log (reads RSClanTrack, posts in an admin channel).
//
// RSClanTrack's clan roster has a "Capped" column (this citadel week). The bot reads
// it every 30 minutes (only the "Yes" rows: the list is sorted Yes-first) and keeps
// ONE live message per week in Cap_Log_Channel_ID listing everyone seen as capped.
//
// The bot does not need to know when the citadel week resets: when most of the
// week's cappers turn back to "No" on two reads in a row, the week is over. The
// message becomes "Final" and a new one starts. (Someone leaving the clan only
// removes one name, so it does not look like a reset.)
//
// State is kept in the Settings tab (Cap_Week_State, written by the bot), so a restart
// carries on with the same week.

const SITE = 'https://rsclantrack.com';
const MAX_PAGES = 12;
const FETCH_TIMEOUT_MS = 30000;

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

// ---------------------------------------------------------------------------
// Weekly reset: RSClanTrack's guess ("Build Tick Reset: Friday 09:57 PM UTC, 46% Confident").
// Only a guideline for labelling weeks; the bot still sees the reset itself on the roster.
// ---------------------------------------------------------------------------
const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const DEFAULT_RESET = { day: 5, hour: 21, minute: 57, confidence: null, guessed: false }; // Fri 21:57 UTC
const WEEK = 7 * 24 * 3600 * 1000;

/** The clan page's reset guess → { day (0=Sun), hour, minute (UTC), confidence } or null. */
function parseResetGuess(html) {
  const m = String(html).match(/Build Tick Reset:[\s\S]{0,800}?(Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday)\s+(\d{1,2}):(\d{2})\s*(AM|PM)\s*UTC/i);
  if (!m) return null;
  let hour = Number(m[2]) % 12;
  if (/pm/i.test(m[4])) hour += 12;
  const minute = Number(m[3]);
  if (hour > 23 || minute > 59) return null;
  const c = String(html).slice(m.index, m.index + 2000).match(/(\d{1,3})%\s*Confident/i);
  return { day: DAYS.indexOf(m[1].toLowerCase()), hour, minute, confidence: c ? Number(c[1]) : null, guessed: true };
}

async function fetchResetGuess(clanId) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(`${SITE}/clans/${encodeURIComponent(clanId)}/`, { headers: { 'User-Agent': 'MyriadClanBot/1.0' }, signal: controller.signal });
    if (!res.ok) throw new Error(`RSClanTrack HTTP ${res.status}`);
    return parseResetGuess(await res.text());
  } finally {
    clearTimeout(timer);
  }
}

/** The last reset (per `reset`) at or before `ms`. */
function resetBefore(ms, reset = DEFAULT_RESET) {
  const d = new Date(ms);
  const at = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), reset.hour, reset.minute);
  let t = at - ((d.getUTCDay() - reset.day + 7) % 7) * 24 * 3600 * 1000;
  if (t > ms) t -= WEEK;
  return t;
}

/**
 * The week's dates as the clan thinks of them: reset → reset.
 * A detected time that is far off the guess (more than 1 day after it) is shown as it is.
 */
function weekSpan({ start, end = null, partial }, reset = DEFAULT_RESET) {
  const snap = ms => { const r = resetBefore(ms, reset); return ms - r <= 24 * 3600 * 1000 ? r : ms; };
  const from = partial ? resetBefore(start, reset) : snap(start);
  return { from, to: end ? snap(end) : from + WEEK, trackedFrom: partial ? start : null };
}

const resetText = r => `${DAYS[r.day][0].toUpperCase()}${DAYS[r.day].slice(1)} ${String(r.hour).padStart(2, '0')}:${String(r.minute).padStart(2, '0')} UTC` +
  (r.guessed ? ` (RSClanTrack's guess${r.confidence != null ? `, ${r.confidence}% sure` : ''})` : ' (usual time)');

// ---------------------------------------------------------------------------
// Citadel Tracker (another bot, posts in a log channel): "Thanks **Name** for capping in the Citadel on <t:123:F>!"
// Used only to double-check RSClanTrack: ✅ when both lists agree.
// ---------------------------------------------------------------------------
const TRACKER_LINE = /Thanks \*\*(.+?)\*\* for capping in the Citadel on <t:(\d+)(?::\w)?>/i;
const TRACKER_ANY = /Thanks \*\*.+?\*\* for .+? on <t:\d+/i;

/** A Citadel Tracker message → { name, t } for a cap, or null. */
function parseTrackerCap(content) {
  const m = String(content || '').match(TRACKER_LINE);
  return m ? { name: m[1].trim(), t: Number(m[2]) * 1000 } : null;
}

/**
 * RSClanTrack's names vs the tracker's caps in [from, to).
 * covered = the tracker was already running when the week began (else it can't be a full check).
 */
// Caps this close to a reset can land in either week (the reset time is a guess, and RSClanTrack
// updates late): they never count as a difference, whichever week RSClanTrack put them in.
const RESET_GRACE_MS = 3 * 3600 * 1000;
function reconcile(names, caps, { from, to }, trackerSince, grace = RESET_GRACE_MS) {
  const near = t => Math.abs(t - from) < grace || Math.abs(t - to) < grace;
  const toMap = list => { const m = new Map(); for (const c of list) if (!m.has(key(c.name))) m.set(key(c.name), c.name); return m; };
  const tr = toMap(caps.filter(c => c.t >= from && c.t < to));          // tracker says: this week
  const sure = toMap(caps.filter(c => c.t >= from && c.t < to && !near(c.t)));
  const maybe = toMap(caps.filter(c => c.t >= from - grace && c.t < to + grace)); // could be this week
  const rs = new Map(names.map(n => [key(n), n]));
  const onlyTracker = sorted([...sure].filter(([k]) => !rs.has(k)).map(([, n]) => n));
  const onlyRs = sorted([...rs].filter(([k]) => !maybe.has(k)).map(([, n]) => n));
  const covered = trackerSince != null && trackerSince <= from;
  return { ok: covered && !onlyTracker.length && !onlyRs.length, covered, onlyTracker, onlyRs, both: rs.size - onlyRs.length, trackerCount: tr.size, trackerSince };
}

/** One or two lines for the embed. */
function reconcileText(r, { live = false } = {}) {
  if (!r) return '';
  const list = a => (a.length > 15 ? `${a.slice(0, 15).join(', ')} +${a.length - 15} more` : a.join(', '));
  if (!r.covered) {
    return `ℹ️ Citadel Tracker: can't fully check this week, it started ${r.trackerSince ? `<t:${Math.floor(r.trackerSince / 1000)}:f>` : 'after this week began'} (${r.both} of ${r.both + r.onlyRs.length} names are on both)` +
      (r.onlyTracker.length ? `; only in the tracker: ${list(r.onlyTracker)}` : '') + '.';
  }
  if (r.ok) return `✅ **Matches the Citadel Tracker** (${r.both} capper${r.both === 1 ? '' : 's'} on both).`;
  const off = r.onlyRs.length + r.onlyTracker.length;
  const lines = [`⚠️ **Citadel Tracker check: ${r.both} match, ${off} differ${off === 1 ? 's' : ''}.**`];
  if (r.onlyRs.length) lines.push(`• ${list(r.onlyRs)}: capped on RSClanTrack, but the Citadel Tracker posted no "capping" line for ${r.onlyRs.length === 1 ? 'them' : 'these'}. Still on the list.`);
  if (r.onlyTracker.length) lines.push(`• ${list(r.onlyTracker)}: the Citadel Tracker says capped, but ${r.onlyTracker.length === 1 ? 'is' : 'are'} not on RSClanTrack${live ? ' yet *(it updates with a delay)*' : ''}. Not on the list.`);
  return lines.join('\n');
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

/** Bot state from the Cap_Week_State setting (or a fresh one). */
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
  if (names.length <= 2) return missing === names.length && now - start >= 5 * 24 * 3600 * 1000;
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
  // Not a reset (or a one-off glitch): anyone seen capped belongs to this week.
  const have = new Set(s.names.map(key));
  const add = [...(s.pending || []), ...current].filter(n => !have.has(key(n)) && have.add(key(n)));
  const changed = add.length > 0 || s.pending !== null;
  return { state: { ...s, names: [...s.names, ...add], pending: null }, changed, finished: null };
}

const sorted = names => [...names].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' }));

/** The embed for a week (live or final). Title starts with CAP_TITLE so channel cleanup keeps it. */
const CAP_TITLE = '🏰 Citadel cappers';
function weekEmbed({ start, end = null, names, partial }, { now, clanId, reset = DEFAULT_RESET, check = '' }) {
  const list = sorted(names);
  let body = list.length ? list.map((n, i) => `${i + 1}. ${n}`).join('\n') : '*Nobody yet.*';
  if (body.length > 3600) {
    let cut = '';
    for (const line of body.split('\n')) { if ((cut + line).length > 3500) break; cut += `${line}\n`; }
    body = `${cut}… and more (full list in the text file)`;
  }
  const ts = (ms, f = 'f') => `<t:${Math.floor(ms / 1000)}:${f}>`;
  const span = weekSpan({ start, end, partial }, reset);
  const header = end
    ? `**Final: ${list.length} capped.** Week ${ts(span.from)} → ${ts(span.to)}.`
    : `**${list.length} capped so far.** Week started ${ts(span.from)}, next reset about ${ts(span.to)} (${ts(span.to, 'R')}). Updated ${ts(now, 'R')}.`;
  const note = partial ? `\n*The bot started tracking in the middle of this week (${ts(start)}): anyone who capped before then may be missing.*` : '';
  return {
    title: `${CAP_TITLE}${end ? ' (final)' : ' (this week)'}`,
    description: `${header}${note}${check ? `\n${check}` : ''}\n\n${body}`,
    color: end ? 0x2ecc71 : 0x3498db,
    footer: { text: `Source: RSClanTrack (updates about once an hour) · clan ${clanId} · reset ${resetText(reset)}` }
  };
}

/** This feature's own settings (Settings tab). No channel = off. */
function readCapSettings(raw = {}) {
  const str = v => String(v ?? '').trim();
  return {
    channelId: (str(raw.Cap_Log_Channel_ID).match(/\d{5,}/) || [''])[0],
    clanId: (str(raw.Cap_RSClanTrack_Clan_ID).match(/\d+/) || ['3313'])[0],
    // Citadel Tracker log channel to double-check against; 'off' = no check.
    trackerChannelId: /^off$/i.test(str(raw.Cap_Tracker_Channel_ID)) ? '' : (str(raw.Cap_Tracker_Channel_ID).match(/\d{5,}/) || ['1258202167655796826'])[0]
  };
}

/** Saved finished week (Settings Cap_Last_Week): { start, end, names, messageId, winners } or null. */
function readLastWeek(raw) {
  try {
    const w = JSON.parse(String(raw || ''));
    if (w && Array.isArray(w.names) && Number.isFinite(w.start)) {
      return { start: w.start, end: Number(w.end) || null, names: w.names.map(String), messageId: String(w.messageId || ''), winners: Array.isArray(w.winners) ? w.winners.map(String) : [], partial: Boolean(w.partial) };
    }
  } catch (_) { /* none */ }
  return null;
}

/** Fair random pick among `names`, skipping earlier `winners`. null when nobody is left. */
function drawWinner(names, winners = [], random = n => require('crypto').randomInt(0, n)) {
  const done = new Set(winners.map(key));
  const left = sorted(names).filter(n => !done.has(key(n)));
  if (!left.length) return null;
  return { winner: left[random(left.length)], pool: left.length, left };
}

/** A week as a row of the Cappers tab (sheet). */
function weekRow(week, status) {
  return {
    weekId: `cap-${week.start}`, status, start: week.start, end: week.end || '',
    count: week.names.length, names: sorted(week.names).join(', '),
    winners: (week.winners || []).join(', '), partial: week.partial ? 'TRUE' : 'FALSE'
  };
}

// ---------------------------------------------------------------------------
// Running it (needs the Discord client and the sheet module; everything else is above)
// ---------------------------------------------------------------------------

const {
  SlashCommandBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, PermissionFlagsBits
} = require('discord.js');

const NO_PINGS = { parse: [] };
const EVERY_MS = 30 * 60 * 1000;
const DRAW_ID = 'caps:draw';
const TEST_ID = 'caps:test';   // test spin on this week so far: nothing is saved
const COPY_ID = 'caps:copy';   // names, comma separated, for pasting elsewhere
const IDS = new Set([DRAW_ID, TEST_ID, COPY_ID]);
const sleep = ms => new Promise(r => setTimeout(r, ms));

/** Wheel GIF of the draw, or null if it can't be made (then the draw is posted as plain text). */
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** 18 Dec (UTC) → "18th of December". */
function longDate(ms) {
  const d = new Date(ms), n = d.getUTCDate();
  const th = n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th';
  return `${n}${th} of ${MONTHS[d.getUTCMonth()]}`;
}
const WHEEL_TITLE = 'Myriad Capping Raffle';
/** Subtitle under the wheel title: "18th of December - 25th of December". */
const wheelSubtitle = ({ from, to }, test = false) => `${test ? 'TEST · ' : ''}${longDate(from)} - ${longDate(to)}`;

function wheelFile(left, winner, header = {}) {
  try {
    const { spinGif } = require('./wheel');
    const order = [...left];
    for (let k = order.length - 1; k > 0; k--) { const j = Math.floor(Math.random() * (k + 1)); [order[k], order[j]] = [order[j], order[k]]; }
    const { buffer, spinMs } = spinGif(order, winner, header);
    return { file: { attachment: buffer, name: 'raffle-wheel.gif' }, spinMs };
  } catch (e) { console.warn('⚠️ Cappers raffle: wheel GIF failed, posting text only:', e.message); return null; }
}

const command = new SlashCommandBuilder()
  .setName('caps').setDescription('ADMIN: weekly citadel cappers (raffle)')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addSubcommand(c => c.setName('list').setDescription('Who capped this week (reads RSClanTrack now)'))
  .addSubcommand(c => c.setName('draw').setDescription('Draw a raffle winner (posted in the cappers log channel)')
    .addStringOption(o => o.setName('week').setDescription('Which week (default: the last finished week)')
      .addChoices({ name: 'Last finished week', value: 'last' }, { name: 'This week so far (test, not counted)', value: 'this' })));

const copyButton = () => new ButtonBuilder().setCustomId(COPY_ID).setLabel('Copy names').setEmoji('📋').setStyle(ButtonStyle.Secondary);
/** Buttons on a finished week. */
const drawRow = () => new ActionRowBuilder().addComponents(
  new ButtonBuilder().setCustomId(DRAW_ID).setLabel('Draw winner').setEmoji('🎲').setStyle(ButtonStyle.Success), copyButton());
/** Buttons on the live week. */
const liveRow = () => new ActionRowBuilder().addComponents(
  new ButtonBuilder().setCustomId(TEST_ID).setLabel('Test spin (not counted)').setEmoji('🎡').setStyle(ButtonStyle.Secondary), copyButton());

/** Names for the Copy button: comma separated in a code block (Discord shows a copy icon), or a file if too long. */
function copyPayload(names) {
  const list = sorted(names).join(', ');
  const head = `${names.length} name${names.length === 1 ? '' : 's'}, comma separated:`;
  if (list.length <= 1800) return { content: `${head}\n\`\`\`\n${list}\n\`\`\`` };
  return { content: `${head} (too long for a message, so it is in the file)`, files: [{ attachment: Buffer.from(list, 'utf8'), name: 'cappers.txt' }] };
}

const dateText = ms => `<t:${Math.floor(ms / 1000)}:D>`;

function start({ client, sheet }) {
  let state;           // undefined = not read from Settings yet
  let lastWeek;        // undefined = not read yet
  let running = false;
  let failures = 0;
  const unsaved = new Map(); // weekId -> row the sheet hasn't taken yet (retried every run)
  let sheetWarned = false;
  let savedOnce = false;
  let buttonsFixed = false;
  let reset = DEFAULT_RESET; // RSClanTrack's guess of the weekly reset, refreshed every 6 h
  let resetReadAt = 0;

  // Citadel Tracker caps, read from its log channel (kept in memory, ~2 weeks back on start).
  const tracker = { caps: new Map(), lastId: null, since: null, channelId: '', warned: false };
  async function refreshTracker(channelId) {
    if (!channelId) return false;
    if (tracker.channelId !== channelId) Object.assign(tracker, { caps: new Map(), lastId: null, since: null, channelId });
    const ch = await client.channels.fetch(channelId).catch(() => null);
    if (!ch?.messages) { if (!tracker.warned) { tracker.warned = true; console.warn('⚠️ Cappers log: can\'t read the Citadel Tracker channel (needs View Channel + Read Message History).'); } return false; }
    const { SnowflakeUtil } = require('discord.js');
    const firstRead = !tracker.lastId;
    let after = tracker.lastId || SnowflakeUtil.generate({ timestamp: Date.now() - 15 * 24 * 3600 * 1000 }).toString();
    let oldestTracker = null;
    for (let page = 0; page < 30; page++) {
      const batch = await ch.messages.fetch({ after, limit: 100 }).catch(err => { if (!tracker.warned) { tracker.warned = true; console.warn(`⚠️ Cappers log: Citadel Tracker read failed: ${err.message}`); } return null; });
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
    // The tracker's first post we can see = when it started (we looked 15 days back on the first read).
    if (firstRead) tracker.since = oldestTracker ?? Date.now();
    tracker.warned = false;
    return true;
  }
  const checkFor = (week, live) => (tracker.since == null ? ''
    : reconcileText(reconcile(week.names, [...tracker.caps.values()], weekSpan(week, reset), tracker.since), { live }));
  async function refreshReset(clanId) {
    if (Date.now() - resetReadAt < 6 * 3600 * 1000) return;
    resetReadAt = Date.now();
    const g = await fetchResetGuess(clanId).catch(err => { console.warn(`⚠️ Cappers log: can't read RSClanTrack's reset guess (${err.message}); using ${resetText(reset)}.`); return null; });
    if (g) { if (g.day !== reset.day || g.hour !== reset.hour || g.minute !== reset.minute) console.log(`🏰 Cappers log: weekly reset ${resetText(g)}.`); reset = g; }
  } // write this week's sheet row once after every start

  /** Saves week rows in the Cappers tab; anything that fails is tried again next run. */
  async function saveRows(rows) {
    for (const r of rows) unsaved.set(r.weekId, r);
    for (const [id, r] of [...unsaved]) {
      const res = await sheet.saveCapWeek(r);
      if (res.ok) { unsaved.delete(id); continue; }
      if (!sheetWarned) {
        sheetWarned = true;
        console.error(`⚠️ Cappers log: can't write the Cappers tab (${res.error}). ` +
          (/unknown action/.test(res.error || '') ? 'Paste the new gas/Code.gs into Apps Script and redeploy (Manage deployments → New version).' : 'Will retry.'));
      }
      return;
    }
    sheetWarned = false;
  }

  const pin = async (m, on) => { if (m && m.pinned !== on) await (on ? m.pin() : m.unpin()).catch(err => console.error(`⚠️ Cappers log: can't ${on ? 'pin' : 'unpin'} (needs Manage Messages / Pin Messages): ${err.message}`)); };

  const loadSaved = () => {
    const raw = sheet.getRawSettings();
    if (state === undefined) state = readState(raw.Cap_Week_State);
    if (lastWeek === undefined) lastWeek = readLastWeek(raw.Cap_Last_Week);
  };

  /** Reads the site and updates the live message. Returns an error text or ''. */
  async function run() {
    const s = readCapSettings(sheet.getRawSettings());
    if (!s.channelId) return 'the cappers log is off (Settings: Cap_Log_Channel_ID is empty)';
    if (!sheet.isAvailable()) return 'the sheet is not reachable right now';
    if (running) return '';
    running = true;
    try {
      loadSaved();
      await refreshReset(s.clanId);
      await refreshTracker(s.trackerChannelId).catch(err => console.warn(`⚠️ Cappers log: Citadel Tracker check failed: ${err.message}`));
      let current;
      try {
        current = await fetchCappers(s.clanId);
        failures = 0;
      } catch (err) {
        if (++failures === 1 || failures % 12 === 0) console.error(`⚠️ Cappers log: can't read RSClanTrack (${failures}x): ${err.message}`);
        return `can't read RSClanTrack right now (${err.message})`;
      }
      const t = Date.now();
      const res = step(state, current, t);
      const channel = await client.channels.fetch(s.channelId).catch(() => null);
      if (!channel?.send) { console.error('⚠️ Cappers log: the bot cannot post in Cap_Log_Channel_ID.'); return 'the bot cannot post in Cap_Log_Channel_ID'; }

      if (res.finished) {
        const f = res.finished;
        const files = f.names.length > 60 ? [{ attachment: Buffer.from(sorted(f.names).join('\n'), 'utf8'), name: 'cappers.txt' }] : [];
        const payload = { embeds: [weekEmbed(f, { now: t, clanId: s.clanId, reset, check: checkFor(f, false) })], files, components: [drawRow()], allowedMentions: NO_PINGS };
        const old = f.messageId ? await channel.messages.fetch(f.messageId).catch(() => null) : null;
        let finalMsg = old;
        if (old) await old.edit(payload).catch(err => console.error(`⚠️ Cappers log: final edit failed: ${err.message}`));
        else finalMsg = await channel.send(payload).catch(err => { console.error(`⚠️ Cappers log: final post failed: ${err.message}`); return null; });
        // Pinned: this week + the last finished week (with its draw button). The week before that is unpinned.
        await pin(finalMsg, true);
        if (lastWeek?.messageId) await pin(await channel.messages.fetch(lastWeek.messageId).catch(() => null), false);
        lastWeek = { start: f.start, end: f.end, names: f.names, messageId: finalMsg?.id || '', winners: [], partial: f.partial };
        await sheet.setSetting('Cap_Last_Week', JSON.stringify(lastWeek));
        await saveRows([weekRow(lastWeek, 'final')]);
        console.log(`🏰 Citadel week finished: ${f.names.length} capped.`);
      }

      // Once after a start: give the last finished week's message the current buttons and date labels.
      if (!buttonsFixed && lastWeek?.messageId) {
        buttonsFixed = true;
        const m = await channel.messages.fetch(lastWeek.messageId).catch(() => null);
        if (m) await m.edit({ embeds: [weekEmbed(lastWeek, { now: t, clanId: s.clanId, reset, check: checkFor(lastWeek, false) })], components: [drawRow()] }).catch(() => {});
      }

      state = res.state;
      let changed = res.changed;
      const live = { embeds: [weekEmbed(state, { now: t, clanId: s.clanId, reset, check: checkFor(state, true) })], components: [liveRow()], allowedMentions: NO_PINGS };
      const msg = state.messageId ? await channel.messages.fetch(state.messageId).catch(() => null) : null;
      if (msg) { await msg.edit(live).catch(err => console.error(`⚠️ Cappers log: edit failed: ${err.message}`)); await pin(msg, true); }
      else {
        const sent = await channel.send(live).catch(err => { console.error(`⚠️ Cappers log: post failed: ${err.message}`); return null; });
        if (sent) { state = { ...state, messageId: sent.id }; changed = true; await pin(sent, true); }
      }
      if (changed || !savedOnce) {
        savedOnce = true;
        await sheet.setSetting('Cap_Week_State', JSON.stringify(state));
        await saveRows([weekRow(state, 'live')]);
      } else if (unsaved.size) await saveRows([]);
      return '';
    } catch (err) {
      console.error(`❌ Cappers log failed: ${err.message}`);
      return err.message;
    } finally {
      running = false;
    }
  }

  const ephemeral = p => ({ ...p, flags: MessageFlags.Ephemeral, allowedMentions: NO_PINGS });
  const isAdmin = i => Boolean(i.memberPermissions?.has(PermissionFlagsBits.ManageGuild));

  /** Draws from 'last' (finished) or 'this' week, posts the result in the log channel. */
  async function draw(i, which) {
    loadSaved();
    const s = readCapSettings(sheet.getRawSettings());
    const week = which === 'this' ? state : lastWeek;
    if (!week) return i.editReply({ content: which === 'this' ? 'No week is being tracked yet.' : 'No week has finished yet since the cappers log started. Use **This week so far**, or wait for the week to end.' });
    const winners = which === 'this' ? [] : week.winners;
    const pick = drawWinner(week.names, winners);
    if (!pick) return i.editReply({ content: week.names.length ? 'Everyone on that list has already won a draw.' : 'Nobody capped that week, so there is nobody to draw.' });
    const n = winners.length + 1;
    const span = weekSpan(week, reset);
    const label = which === 'this' ? `this week so far (started ${dateText(span.from)})` : `week ${dateText(span.from)} → ${dateText(span.to)}`;
    const text = `${which === 'this' ? '🧪 **TEST spin (not counted)**' : `🎲 **Raffle draw #${n}**`}, ${label}\n${which === 'this' ? 'Landed on' : 'Winner'}: **${pick.winner}** (picked at random from ${pick.pool} capper${pick.pool === 1 ? '' : 's'}${winners.length ? ', earlier winners left out' : ''}). Drawn by <@${i.user.id}>.`;
    const channel = s.channelId ? await client.channels.fetch(s.channelId).catch(() => null) : null;
    let posted = null;
    if (channel?.send) {
      const wheel = pick.pool > 1 ? wheelFile(pick.left, pick.winner, { title: WHEEL_TITLE, subtitle: wheelSubtitle(span, which === 'this') }) : null;
      if (wheel) {
        // Spin first, reveal the name in text once the wheel has stopped.
        posted = await channel.send({ content: `🎡 **${which === 'this' ? 'TEST spin (not counted)' : 'Spinning the raffle wheel'}**, ${label}… (${pick.pool} capper${pick.pool === 1 ? '' : 's'})`, files: [wheel.file], allowedMentions: NO_PINGS }).catch(e => { console.warn('⚠️ Cappers raffle: wheel post failed:', e.message); return null; });
        if (posted) { await sleep(wheel.spinMs + 800); await posted.edit({ content: text, allowedMentions: NO_PINGS }).catch(() => {}); }
      }
      if (!posted) posted = await channel.send({ content: text, allowedMentions: NO_PINGS }).catch(() => null);
    }
    if (which !== 'this') {
      lastWeek = { ...lastWeek, winners: [...winners, pick.winner] };
      await sheet.setSetting('Cap_Last_Week', JSON.stringify(lastWeek));
      await saveRows([weekRow(lastWeek, 'final')]);
    }
    console.log(`🎲 Cappers raffle: ${pick.winner} (draw ${n}, ${pick.pool} in the pool) by ${i.user.tag}.`);
    return i.editReply({ content: posted ? `Done: **${pick.winner}**. Posted in <#${s.channelId}>.` : `**${pick.winner}** (could not post it in the log channel, so note it down).` });
  }

  /** Our slash command and button. Returns true if the interaction was ours. */
  async function handle(i) {
    const mine = (i.isChatInputCommand() && i.commandName === 'caps') || (i.isButton() && IDS.has(i.customId));
    if (!mine) return false;
    if (!isAdmin(i)) { await i.reply(ephemeral({ content: 'Only admins can use this.' })); return true; }
    await i.deferReply({ flags: MessageFlags.Ephemeral });

    if (i.isButton()) {
      loadSaved();
      if (i.customId === COPY_ID) {
        const week = state?.messageId === i.message.id ? state : lastWeek?.messageId === i.message.id ? lastWeek : null;
        if (!week) { await i.editReply({ content: 'That is an older week; the bot only keeps this week and the last finished one. The names are in the message above.' }); return true; }
        if (!week.names.length) { await i.editReply({ content: 'Nobody on that list yet.' }); return true; }
        await i.editReply(copyPayload(week.names));
        return true;
      }
      if (i.customId === TEST_ID) { await draw(i, 'this'); return true; }
      if (!lastWeek || lastWeek.messageId !== i.message.id) { await i.editReply({ content: 'This is an older week; the bot only keeps the last finished week. Its list is in the message above.' }); return true; }
      await draw(i, 'last');
      return true;
    }
    const sub = i.options.getSubcommand();
    if (sub === 'draw') { await draw(i, i.options.getString('week') || 'last'); return true; }

    // list
    const problem = await run();
    loadSaved();
    if (!state) { await i.editReply({ content: `Nothing tracked yet${problem ? `: ${problem}` : '.'}` }); return true; }
    const embed = weekEmbed(state, { now: Date.now(), clanId: readCapSettings(sheet.getRawSettings()).clanId, reset, check: checkFor(state, true) });
    const extra = [problem ? `⚠️ ${problem} (showing the last saved list).` : '', lastWeek ? `Last finished week: ${lastWeek.names.length} capped${lastWeek.winners.length ? `, winners so far: ${lastWeek.winners.join(', ')}` : ''}.` : ''].filter(Boolean).join('\n');
    await i.editReply({ content: extra || undefined, embeds: [embed] });
    return true;
  }

  const s = readCapSettings(sheet.getRawSettings());
  console.log(`🏰 Cappers log: ${s.channelId ? `ON (channel ${s.channelId}, RSClanTrack clan ${s.clanId})` : 'OFF (Settings: Cap_Log_Channel_ID is empty)'}.`);
  setTimeout(run, 30 * 1000);
  setInterval(run, EVERY_MS);
  return { run, handle };
}

module.exports = {
  parseRoster, fetchCappers, fetchPage, readState, readLastWeek, looksReset, step, weekEmbed, sorted, drawWinner,
  weekRow, readCapSettings, copyPayload, longDate, wheelSubtitle, parseResetGuess, fetchResetGuess, parseTrackerCap, reconcile, reconcileText, resetBefore, weekSpan, resetText, DEFAULT_RESET, start, command: command.toJSON(), CAP_TITLE
};
