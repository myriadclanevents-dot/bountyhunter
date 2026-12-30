// Weekly citadel cappers raffle: manual entries in one Discord channel.
//
// Players post their entry in Cap_Log_Channel_ID. Once an admin (Approvers tab or
// Manage Server) gives it a 👍, the poster is on that week's list (one entry per
// person per week, under the RuneScape name they gave the bot in DM (caps-remind.js),
// else their server nickname). Someone with two accounts posts one screenshot per account with
// the account's name as text (only names on the clan member list are recognised). An entry counts for the week it
// was POSTED in. Weeks run reset → reset, using RSClanTrack's guess of the weekly
// citadel reset (only the time is read from RSClanTrack; nobody is counted from it).
//
// The bot keeps ONE live list message per week in the same channel, re-reads the
// channel every 10 minutes and a few seconds after any 👍 is added or removed.
// At the reset the list becomes "Final" with the 🎲 Draw winner button.
//
// With the citadel board on (caps-status.js) the raffle draws from the board's list instead:
// RSClanTrack + the approved entries of this channel.
//
// State is kept in the Settings tab (Cap_Week_State, Cap_Last_Week, written by the bot).

const SITE = 'https://rsclantrack.com';
const FETCH_TIMEOUT_MS = 30000;
const DAY = 24 * 3600 * 1000;

// ---------------------------------------------------------------------------
// Weekly reset: RSClanTrack's guess ("Build Tick Reset: Friday 09:57 PM UTC, 46% Confident").
// ---------------------------------------------------------------------------
const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const DEFAULT_RESET = { day: 5, hour: 21, minute: 57, confidence: null, guessed: false }; // Fri 21:57 UTC
const WEEK = 7 * DAY;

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
  let t = at - ((d.getUTCDay() - reset.day + 7) % 7) * DAY;
  if (t > ms) t -= WEEK;
  return t;
}

/**
 * The week's dates as the clan thinks of them: reset → reset.
 * (Older weeks, from when the bot detected the reset on RSClanTrack, may start off the guess.)
 */
function weekSpan({ start, end = null, partial }, reset = DEFAULT_RESET) {
  const snap = ms => { const r = resetBefore(ms, reset); return ms - r <= DAY ? r : ms; };
  const from = partial ? resetBefore(start, reset) : snap(start);
  return { from, to: end ? snap(end) : from + WEEK, trackedFrom: partial ? start : null };
}

const resetText = r => `${DAYS[r.day][0].toUpperCase()}${DAYS[r.day].slice(1)} ${String(r.hour).padStart(2, '0')}:${String(r.minute).padStart(2, '0')} UTC` +
  (r.guessed ? ` (RSClanTrack's guess${r.confidence != null ? `, ${r.confidence}% sure` : ''})` : ' (usual time)');

/**
 * What to do with the running week at `now`:
 * { start } of the week that runs now, and `finish` = { end } when the saved week is over.
 * A reset guess that moves by a few minutes or hours only relabels the week.
 */
function weekPlan(state, now, reset = DEFAULT_RESET) {
  const start = resetBefore(now, reset);
  if (!state) return { start, finish: null };
  if (start - state.start > DAY) return { start, finish: { end: start - state.start <= WEEK + DAY ? start : state.start + WEEK } };
  return { start: Math.abs(start - state.start) <= DAY ? start : state.start, finish: null };
}

// ---------------------------------------------------------------------------
// Entries
// ---------------------------------------------------------------------------

/** 👍 in any skin tone (not a custom emoji). */
const isEntryEmoji = emoji => Boolean(emoji && !emoji.id && String(emoji.name || '').startsWith('👍'));

/**
 * Approved entries [{ userId, name, t, named, sure }] → names, in posting order, every name once.
 * named = the post says which account it is: every account counts. Posts without a name count once per person, and next to
 * named ones only if we are sure (sure) that it is another account: a server name like "Bob" could be the same account again.
 */
function entryNames(entries) {
  const list = [...entries].sort((a, b) => a.t - b.t);
  const seen = new Set(), names = new Set();
  return list.filter(e => {
    if (e.named) return true;
    const accounts = list.filter(x => x.named && x.userId === e.userId);
    return !seen.has(e.userId) && seen.add(e.userId) && (!accounts.length || (e.sure && !accounts.some(x => same(x.name, e.name))));
  }).filter(e => !names.has(key(e.name)) && names.add(key(e.name))).map(e => e.name);
}

const plain = s => String(s).toLowerCase().replace(/https?:\S+|<[^>]*>/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
const FILLER = new Set(('a acc account alt and as at cap capped capping caps char character citadel did done for from here i igname ign in is just main my name on proof rs rsn ' +
  'screenshot second the this today toon week weekly with').split(' '));
/**
 * The account a post is about: "Account2", "Account2 capped!", "my alt: Account2" → the clan member's name, else ''.
 * Apart from such words the text must be exactly the name, so a normal sentence never counts for someone else.
 */
function accountIn(text, members) {
  const byName = new Map(members.map(n => [plain(n), n]));
  for (const line of [text, ...String(text).split('\n')]) {
    const words = plain(line).split(' ').filter(Boolean);
    if (!words.length || words.length > 20) continue;
    let from = 0, to = words.length;
    while (from < words.length && FILLER.has(words[from])) from++;
    while (to > from && FILLER.has(words[to - 1])) to--;
    // Longest first: a filler word can be part of the name ("The Johnsonn").
    for (let len = words.length; len > 0; len--) {
      for (let a = 0; a + len <= words.length; a++) {
        if (a > from || a + len < to) continue; // would leave out a word that means something
        const hit = byName.get(words.slice(a, a + len).join(' '));
        if (hit) return hit;
      }
    }
  }
  return '';
}

/** Saved clan member list (Settings Cap_Members, bot-written): names joined with commas. */
const readMembers = raw => String(raw ?? '').split(',').map(n => n.trim()).filter(Boolean);

/** A screenshot on the entry: an image attachment, or an image link Discord shows as a picture. */
const IMAGE_FILE = /\.(png|jpe?g|gif|webp|bmp|heic)(\?|$)/i;
function hasScreenshot(m) {
  for (const a of m?.attachments?.values?.() || []) if (String(a.contentType || '').startsWith('image/') || IMAGE_FILE.test(a.name || a.url || '')) return true;
  return (m?.embeds || []).some(e => e.image?.url || (e.data?.type === 'image') || e.thumbnail?.url && /^(image|gifv)$/.test(e.data?.type || ''));
}
const NO_SHOT_EMOJI = '📷';
const { same } = require('./caps-streaks');

const key = n => String(n).toLowerCase().replace(/[\s_-]+/g, ' ').trim();
const sorted = names => [...names].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' }));
const sameNames = (a, b) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));

/** Bot state from the Cap_Week_State setting. Only the manual-entry kind (v 2); anything older = start fresh. */
function readState(raw) {
  try {
    const s = JSON.parse(String(raw || ''));
    if (s && s.v === 2 && Array.isArray(s.names) && Number.isFinite(s.start)) {
      return { v: 2, start: s.start, names: s.names.map(String), messageId: String(s.messageId || ''), partial: false };
    }
  } catch (_) { /* fresh */ }
  return null;
}

/** The embed for a week (live or final). Title starts with CAP_TITLE. */
const CAP_TITLE = '🏰 Citadel cappers';
/** Clan forum post: how to check in game that your caps are tracked automatically. */
const HELP_URL = 'https://discord.com/channels/1063782757450391644/1587491281708392742';
/** boardId set = the cap list lives on the citadel board (RSClanTrack); this message then only lists approved screenshots. */
/** aliases: name on the list → server name, for people listed under a RuneScape name that looks different (so admins can spot a mistake). */
function weekEmbed({ start, end = null, names, partial }, { reset = DEFAULT_RESET, boardId = '', aliases = new Map() } = {}) {
  const list = sorted(names);
  let body = list.length ? list.map((n, i) => `${i + 1}. ${n}${aliases.has(n) ? ` (server name: ${aliases.get(n)})` : ''}`).join('\n') : '*No entries yet.*';
  if (body.length > 3600) {
    let cut = '';
    for (const line of body.split('\n')) { if ((cut + line).length > 3500) break; cut += `${line}\n`; }
    body = `${cut}… and more (full list in the text file)`;
  }
  const ts = (ms, f = 'f') => `<t:${Math.floor(ms / 1000)}:${f}>`;
  const span = weekSpan({ start, end, partial }, reset);
  const count = `${list.length} entr${list.length === 1 ? 'y' : 'ies'}`;
  const header = boardId ? (end
    ? `**Final.** Week ${ts(span.from)} → ${ts(span.to)}.\nThe full list is in <#${boardId}>. Below: the ${list.length} approved screenshot${list.length === 1 ? '' : 's'}. The raffle draws from the full list.`
    : `The list of cappers is in <#${boardId}>. **On it? Then you don't need to post here.**\n` +
      `Capped but not on it? Post a **screenshot** of your cap here before the reset, about ${ts(span.to)} (${ts(span.to, 'R')}). It counts once an admin gives it 👍 (a post without a screenshot gets 📷 and does not count).\nMissing every week? [Check your in-game settings](${HELP_URL}).\nIs your server name not your RuneScape name? Send me a DM: \`name\` and your RuneScape name.\n**Two accounts?** Post one screenshot per account, with the account name as text.\n\n**Approved screenshots this week:**`)
    : end
    ? `**Final: ${count}.** Week ${ts(span.from)} → ${ts(span.to)}.`
    : `**${count} so far.** Week started ${ts(span.from)}, next reset about ${ts(span.to)} (${ts(span.to, 'R')}).\n` +
      'Capped this week? Post a **screenshot** of your cap in this channel. It counts once an admin gives it 👍 (a post without a screenshot gets 📷 and does not count).';
  const note = partial ? `\n*The bot started tracking in the middle of this week (${ts(start)}): anyone who capped before then may be missing.*` : '';
  return {
    title: `${CAP_TITLE}${boardId ? ' · screenshots' : ''}${end ? ' (final)' : ' (this week)'}`,
    description: `${header}${note}\n\n${body}`,
    color: end ? 0x2f4d6b : 0xffb84d,
    footer: { text: `One entry per person per week, counted in the week it is posted · reset ${resetText(reset)}` }
  };
}

/** This feature's own settings (Settings tab). No channel = off. */
function readCapSettings(raw = {}) {
  const str = v => String(v ?? '').trim();
  return {
    channelId: (str(raw.Cap_Log_Channel_ID).match(/\d{5,}/) || [''])[0],
    clanId: (str(raw.Cap_RSClanTrack_Clan_ID).match(/\d+/) || ['3313'])[0] // only for the reset time
  };
}

/** Saved finished week (Settings Cap_Last_Week): { start, end, names, messageId, winners } or null. */
function readLastWeek(raw) {
  try {
    const w = JSON.parse(String(raw || ''));
    if (w && Array.isArray(w.names) && Number.isFinite(w.start)) {
      return { start: w.start, end: Number(w.end) || null, names: w.names.map(String), messageId: String(w.messageId || ''), winners: Array.isArray(w.winners) ? w.winners.map(String) : [], partial: Boolean(w.partial), ...(w.v === 2 ? { v: 2 } : {}), ...(w.channelId ? { channelId: String(w.channelId) } : {}), ...(w.posts && typeof w.posts === 'object' ? { posts: w.posts } : {}) };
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
  SlashCommandBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, PermissionFlagsBits, Events, SnowflakeUtil
} = require('discord.js');

const NO_PINGS = { parse: [] };
const EVERY_MS = 10 * 60 * 1000;
const AFTER_REACTION_MS = 4000;
const DRAW_ID = 'caps:draw';
const TEST_ID = 'caps:test';   // test spin on this week so far: nothing is saved
const COPY_ID = 'caps:copy';   // names, comma separated, for pasting elsewhere
const IDS = new Set([DRAW_ID, TEST_ID, COPY_ID]);
const sleep = ms => new Promise(r => setTimeout(r, ms));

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

/** Wheel GIF of the draw, or null if it can't be made (then the draw is posted as plain text). */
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
  .addSubcommand(c => c.setName('list').setDescription('This week\'s list (re-reads the screenshots now)'))
  .addSubcommand(c => c.setName('draw').setDescription('Draw a raffle winner (posted in the cappers channel)')
    .addStringOption(o => o.setName('week').setDescription('Which week (default: the last finished week)')
      .addChoices({ name: 'Last finished week', value: 'last' }, { name: 'This week so far (test, not counted)', value: 'this' })))
  .addSubcommand(c => c.setName('add').setDescription('Put a player on the capped list by hand')
    .addStringOption(o => o.setName('player').setDescription('RuneScape name').setRequired(true).setMaxLength(12))
    .addStringOption(o => o.setName('week').setDescription('Which week').setRequired(true)
      .addChoices({ name: 'This week', value: 'this' }, { name: 'Last week (until the raffle is drawn)', value: 'last' })))
  .addSubcommand(c => c.setName('remove').setDescription('Undo a name that was added with /caps add')
    .addStringOption(o => o.setName('player').setDescription('RuneScape name').setRequired(true).setMaxLength(12))
    .addStringOption(o => o.setName('week').setDescription('Which week').setRequired(true)
      .addChoices({ name: 'This week', value: 'this' }, { name: 'Last week (until the raffle is drawn)', value: 'last' })));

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

/** isAdmin(guild, userId) → Promise<boolean>: who may approve an entry with 👍. */
/**
 * board(week) → undefined while the citadel board is off (the raffle then uses the 👍 entries only), else
 * { channelId, names, final, embed }: the board's list for that week (RSClanTrack + approved screenshots);
 * names = null while there is no list for that week.
 */
/** edit({ from, name, by, who, remove }) → answer text: /caps add and remove, done by the citadel board. */
/** rsName(userId) → the RuneScape name someone gave in DM, or ''. */
/** fetchMembers() → the clan member list, [] if it can't be read. */
function start({ client, sheet, isAdmin, rsName = () => '', fetchMembers = async () => [], board = () => undefined, edit = async () => 'The citadel board is switched off, so there is no list to change.' }) {
  let drawing = 0; // real draws going on: last week's list is locked
  const savedRows = new Map(); // weekId -> row last sent to the Cappers tab
  let shownBoard = null;       // board channel the messages were last written for
  /** The names that count for a week: the board's list when it is on (null = not known yet), else the 👍 entries. */
  const listOf = week => { const b = board(week); return b ? b.names : week.names; };
  const rowOf = (week, status) => { const names = listOf(week); return names && weekRow({ ...week, names }, status); };
  let state;           // undefined = not read from Settings yet
  let lastWeek;        // undefined = not read yet
  let running = false;
  let again = false;   // something changed while a run was going: run once more
  let members = [];          // clan member names, to recognise the account in a post
  let membersLoaded = false;
  let membersAt = 0;
  const unsaved = new Map(); // weekId -> row the sheet hasn't taken yet (retried every run)
  let sheetWarned = false;
  let savedOnce = false;
  let fixedOnce = false;
  let reset = DEFAULT_RESET; // RSClanTrack's guess of the weekly reset, refreshed every 6 h
  let resetReadAt = 0;

  async function refreshReset(clanId) {
    if (Date.now() - resetReadAt < 6 * 3600 * 1000) return;
    resetReadAt = Date.now();
    const g = await fetchResetGuess(clanId).catch(err => { console.warn(`⚠️ Cappers log: can't read RSClanTrack's reset guess (${err.message}); using ${resetText(reset)}.`); return null; });
    if (g) { if (g.day !== reset.day || g.hour !== reset.hour || g.minute !== reset.minute) console.log(`🏰 Cappers log: weekly reset ${resetText(g)}.`); reset = g; }
  }

  /** The clan member list: saved, so a restart or a site that is down doesn't change names; read again every 6 h (after a failure every 30 min). */
  async function refreshMembers() {
    if (!membersLoaded) { members = readMembers(sheet.getRawSettings().Cap_Members); membersLoaded = true; }
    if (Date.now() < membersAt) return;
    const list = await fetchMembers().catch(() => []);
    membersAt = Date.now() + (list.length ? 6 * 3600 * 1000 : 30 * 60 * 1000);
    if (!list.length) { console.warn(`⚠️ Cappers log: can't read the clan member list now; using the saved one (${members.length} names).`); return; }
    const changed = !sameNames(list, members);
    members = list;
    if (changed) await Promise.resolve(sheet.setSetting('Cap_Members', sorted(list).join(','))).catch(() => {});
  }

  /** Saves week rows in the Cappers tab; anything that fails is tried again next run. */
  async function saveRows(rows) {
    for (const r of rows.filter(Boolean)) { unsaved.set(r.weekId, r); savedRows.set(r.weekId, JSON.stringify(r)); }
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
    if (state === undefined) {
      state = readState(raw.Cap_Week_State);
      if (!state && String(raw.Cap_Week_State || '').trim()) {
        // The old RSClanTrack week: close its sheet row, the channel entries take over from now on.
        try {
          const old = JSON.parse(String(raw.Cap_Week_State));
          if (Array.isArray(old.names) && Number.isFinite(old.start)) saveRows([weekRow({ ...old, end: Date.now() }, 'replaced')]).catch(() => {});
        } catch (_) { /* ignore */ }
        console.log('🏰 Cappers log: switched to manual entries (the old RSClanTrack list is no longer used).');
      }
    }
    if (lastWeek === undefined) lastWeek = readLastWeek(raw.Cap_Last_Week);
  };

  /**
   * Approved entries posted in [from, to) → { names, aliases (see weekEmbed), posts (message id → name) }.
   * drawn: a week whose raffle was drawn. Its posts keep the name they had, so a winner can't come back under another one.
   */
  async function scanWeek(channel, from, to, drawn = null) {
    const locked = drawn?.names || [], aliases = new Map(), posts = {};
    const adminCache = new Map();
    const admin = async id => { if (!adminCache.has(id)) adminCache.set(id, await isAdmin(channel.guild, id).catch(() => false)); return adminCache.get(id); };
    const nameCache = new Map();
    const nameOf = async user => {
      if (!nameCache.has(user.id)) {
        const m = await channel.guild?.members.fetch(user.id).catch(() => null);
        const nick = m?.displayName || user.globalName || user.username, given = rsName(user.id);
        const name = given && !(locked.includes(nick) && !locked.includes(given)) ? given : nick;
        nameCache.set(user.id, { nick, name, sure: Boolean(given) || members.some(n => same(n, nick)) });
      }
      return nameCache.get(user.id);
    };
    const entries = [];
    let after = SnowflakeUtil.generate({ timestamp: Math.max(from - 1, 1420070400001) }).toString();
    for (let page = 0; page < 40; page++) {
      const batch = await channel.messages.fetch({ after, limit: 100 });
      if (!batch.size) break;
      let newest = 0;
      for (const m of batch.values()) {
        newest = Math.max(newest, m.createdTimestamp);
        if (m.author?.bot || m.createdTimestamp < from || m.createdTimestamp >= to) continue;
        for (const r of m.reactions.cache.values()) {
          if (!isEntryEmoji(r.emoji)) continue;
          const users = await r.users.fetch({ limit: 100 }).catch(() => null);
          let ok = false;
          for (const u of users?.values() || []) if (!u.bot && await admin(u.id)) { ok = true; break; }
          if (!ok) continue;
          if (hasScreenshot(m)) {
            const who = await nameOf(m.author), account = accountIn(m.content || '', members), kept = drawn?.posts?.[m.id];
            const name = kept || account || who.name;
            posts[m.id] = name;
            if (!same(who.nick, name)) aliases.set(name, who.nick);
            entries.push({ userId: m.author.id, name, t: m.createdTimestamp, named: kept ? kept !== who.name : Boolean(account), sure: who.sure });
          } else if (!m.reactions.cache.get(NO_SHOT_EMOJI)?.me) await m.react(NO_SHOT_EMOJI).catch(() => {}); // 👍 but no screenshot: doesn't count
          break;
        }
      }
      after = [...batch.keys()].reduce((a, b) => (BigInt(b) > BigInt(a) ? b : a));
      if (batch.size < 100 || newest >= to) break;
    }
    return { names: entryNames(entries), aliases, posts };
  }

  /** Re-reads the channel and updates the messages. Returns an error text or ''. */
  async function run() {
    const s = readCapSettings(sheet.getRawSettings());
    if (!s.channelId) return 'the cappers log is off (Settings: Cap_Log_Channel_ID is empty)';
    // The entries channel and the board channel are two different ones. Reading the board for screenshots would empty the list.
    if (s.channelId === (String(sheet.getRawSettings().Cap_Status_Channel_ID ?? '').match(/\d{5,}/) || [])[0]) {
      const problem = 'Cap_Log_Channel_ID and Cap_Status_Channel_ID are the same channel. Cap_Log_Channel_ID must be the channel where players post screenshots';
      console.error(`⚠️ Cappers log: ${problem}.`);
      return problem;
    }
    if (!sheet.isAvailable()) return 'the sheet is not reachable right now';
    if (running) { again = true; return ''; }
    running = true;
    try {
      loadSaved();
      await refreshReset(s.clanId);
      await refreshMembers();
      const channel = await client.channels.fetch(s.channelId).catch(() => null);
      if (!channel?.send || !channel.messages) { console.error('⚠️ Cappers log: the bot cannot see or post in Cap_Log_Channel_ID.'); return 'the bot cannot see or post in Cap_Log_Channel_ID'; }
      const t = Date.now();
      const plan = weekPlan(state, t, reset);
      const boardId = board({ start: plan.start })?.channelId || '';
      if (boardId !== shownBoard) { shownBoard = boardId; fixedOnce = false; } // board switched on/off: rewrite the messages
      let justFinished = false;

      if (state && plan.finish) {
        const { names: found, aliases, posts } = await scanWeek(channel, state.start, plan.finish.end);
        const f = { ...state, end: plan.finish.end, names: found };
        const files = f.names.length > 60 ? [{ attachment: Buffer.from(sorted(f.names).join('\n'), 'utf8'), name: 'cappers.txt' }] : [];
        const payload = { embeds: [weekEmbed(f, { reset, boardId, aliases })], files, components: [drawRow()], allowedMentions: NO_PINGS };
        const old = f.messageId ? await channel.messages.fetch(f.messageId).catch(() => null) : null;
        let finalMsg = old;
        if (old) await old.edit(payload).catch(err => console.error(`⚠️ Cappers log: final edit failed: ${err.message}`));
        else finalMsg = await channel.send(payload).catch(err => { console.error(`⚠️ Cappers log: final post failed: ${err.message}`); return null; });
        // Pinned: this week + the last finished week (with its draw button). The week before that is unpinned.
        await pin(finalMsg, true);
        if (lastWeek?.messageId) await pin(await channel.messages.fetch(lastWeek.messageId).catch(() => null), false);
        lastWeek = { v: 2, start: f.start, end: f.end, names: f.names, messageId: finalMsg?.id || '', winners: [], partial: false, channelId: s.channelId, posts };
        await sheet.setSetting('Cap_Last_Week', JSON.stringify(lastWeek));
        await saveRows([rowOf(lastWeek, 'final')]);
        console.log(`🏰 Citadel week finished: ${f.names.length} entries.`);
        state = null;
        justFinished = true;
      }

      // A late 👍 on last week's entry (up to 3 days after the reset) still counts for last week.
      // Also re-read once when Cap_Log_Channel_ID has changed since: the saved list came from another channel.
      const moved = lastWeek?.channelId !== s.channelId;
      if (!justFinished && lastWeek?.v === 2 && lastWeek.end && (moved || t - lastWeek.end < 3 * DAY)) {
        const { names, aliases, posts } = await scanWeek(channel, lastWeek.start, lastWeek.end, lastWeek.winners.length ? lastWeek : null);
        const changedNames = !sameNames(names, lastWeek.names) || JSON.stringify(posts) !== JSON.stringify(lastWeek.posts || {});
        if (changedNames || !fixedOnce || moved) {
          lastWeek = { ...lastWeek, names, channelId: s.channelId, posts };
          const m = lastWeek.messageId ? await channel.messages.fetch(lastWeek.messageId).catch(() => null) : null;
          if (m) await m.edit({ embeds: [weekEmbed(lastWeek, { reset, boardId, aliases })], components: [drawRow()] }).catch(() => {});
          if (changedNames || moved) { await sheet.setSetting('Cap_Last_Week', JSON.stringify(lastWeek)); await saveRows([rowOf(lastWeek, 'final')]); }
        }
      }

      const { names, aliases } = await scanWeek(channel, plan.start, plan.start + WEEK);
      const prev = state;
      state = { v: 2, start: plan.start, names, messageId: prev?.messageId || '', partial: false };
      let changed = !prev || prev.start !== state.start || !sameNames(prev.names, names);
      const live = { embeds: [weekEmbed(state, { reset, boardId, aliases })], components: [liveRow()], allowedMentions: NO_PINGS };
      const msg = state.messageId ? await channel.messages.fetch(state.messageId).catch(() => null) : null;
      if (msg) {
        if (changed || !fixedOnce) await msg.edit(live).catch(err => console.error(`⚠️ Cappers log: edit failed: ${err.message}`));
        await pin(msg, true);
      } else {
        const sent = await channel.send(live).catch(err => { console.error(`⚠️ Cappers log: post failed: ${err.message}`); return null; });
        if (sent) { state = { ...state, messageId: sent.id }; changed = true; await pin(sent, true); }
      }
      fixedOnce = true;
      if (changed || !savedOnce) {
        savedOnce = true;
        await sheet.setSetting('Cap_Week_State', JSON.stringify(state));
        await saveRows([rowOf(state, 'live')]);
      } else if (unsaved.size) await saveRows([]);
      if (boardId) { // RSClanTrack adds names on its own: keep the Cappers tab up to date with the board
        const rows = [rowOf(state, 'live'), ...(lastWeek?.v === 2 ? [rowOf(lastWeek, 'final')] : [])];
        const stale = rows.filter(r => r && savedRows.get(r.weekId) !== JSON.stringify(r));
        if (stale.length) await saveRows(stale);
      }
      return '';
    } catch (err) {
      console.error(`❌ Cappers log failed: ${err.message}`);
      return err.message;
    } finally {
      running = false;
      if (again) { again = false; setTimeout(run, 1000); }
    }
  }

  // A 👍 added or removed (or a message deleted) in the channel: re-read it shortly after.
  let soon = null;
  const nudge = channelId => {
    if (!channelId || channelId !== readCapSettings(sheet.getRawSettings()).channelId) return;
    clearTimeout(soon);
    soon = setTimeout(() => { soon = null; run(); }, AFTER_REACTION_MS);
  };
  const onReaction = (reaction, user) => { if (!user?.bot && isEntryEmoji(reaction.emoji)) nudge(reaction.message?.channelId); };
  client.on(Events.MessageReactionAdd, onReaction);
  client.on(Events.MessageReactionRemove, onReaction);
  client.on(Events.MessageReactionRemoveAll, message => nudge(message?.channelId));
  client.on(Events.MessageUpdate, (_, message) => { if (message?.author && !message.author.bot) nudge(message.channelId); }); // the account name was added or corrected
  client.on(Events.MessageDelete, message => { if (!message?.author?.bot) nudge(message?.channelId); });

  const ephemeral = p => ({ ...p, flags: MessageFlags.Ephemeral, allowedMentions: NO_PINGS });
  const isButtonAdmin = i => Boolean(i.memberPermissions?.has(PermissionFlagsBits.ManageGuild));

  /** Draws from 'last' (finished) or 'this' week, posts the result in the channel. */
  async function draw(i, which) {
    loadSaved();
    const s = readCapSettings(sheet.getRawSettings());
    const week = which === 'this' ? state : lastWeek;
    if (!week) return i.editReply({ content: which === 'this' ? 'No week is being tracked yet.' : 'No week has finished yet. Use **This week so far**, or wait for the week to end.' });
    const winners = which === 'this' ? [] : week.winners;
    const list = board(week);
    if (list && (!list.names || (which !== 'this' && !list.final))) {
      return i.editReply({ content: which === 'this'
        ? 'RSClanTrack has not started this week\'s list yet. Try again in a few hours.'
        : 'Last week\'s list is not final yet: RSClanTrack still has to register the reset. Try again in a few hours. Nothing was drawn.' });
    }
    const names = listOf(week);
    const pick = drawWinner(names, winners);
    if (!pick) return i.editReply({ content: names.length ? 'Everyone on that list has already won a draw.' : 'Nobody entered that week, so there is nobody to draw.' });
    const n = winners.length + 1;
    const span = weekSpan(week, reset);
    const label = which === 'this' ? `this week so far (started ${dateText(span.from)})` : `week ${dateText(span.from)} → ${dateText(span.to)}`;
    const text = `${which === 'this' ? '🧪 **TEST spin (not counted)**' : `🎲 **Raffle draw #${n}**`}, ${label}\n${which === 'this' ? 'Landed on' : 'Winner'}: **${pick.winner}** (picked at random from ${pick.pool} entr${pick.pool === 1 ? 'y' : 'ies'}${winners.length ? ', earlier winners left out' : ''}). Drawn by <@${i.user.id}>.`;
    const channel = s.channelId ? await client.channels.fetch(s.channelId).catch(() => null) : null;
    let posted = null;
    if (channel?.send) {
      const wheel = pick.pool > 1 ? wheelFile(pick.left, pick.winner, { title: WHEEL_TITLE, subtitle: wheelSubtitle(span, which === 'this') }) : null;
      if (wheel) {
        // Spin first, reveal the name in text once the wheel has stopped.
        posted = await channel.send({ content: `🎡 **${which === 'this' ? 'TEST spin (not counted)' : 'Spinning the raffle wheel'}**, ${label}… (${pick.pool} entr${pick.pool === 1 ? 'y' : 'ies'})`, files: [wheel.file], allowedMentions: NO_PINGS }).catch(e => { console.warn('⚠️ Cappers raffle: wheel post failed:', e.message); return null; });
        if (posted) { await sleep(wheel.spinMs + 800); await posted.edit({ content: text, allowedMentions: NO_PINGS }).catch(() => {}); }
      }
      if (!posted) posted = await channel.send({ content: text, allowedMentions: NO_PINGS }).catch(() => null);
    }
    if (which !== 'this') {
      lastWeek = { ...lastWeek, winners: [...winners, pick.winner] };
      await sheet.setSetting('Cap_Last_Week', JSON.stringify(lastWeek));
      await saveRows([rowOf(lastWeek, 'final')]);
    }
    console.log(`🎲 Cappers raffle: ${pick.winner} (draw ${n}, ${pick.pool} in the pool) by ${i.user.tag}.`);
    return i.editReply({ content: posted ? `Done: **${pick.winner}**. Posted in <#${s.channelId}>.` : `**${pick.winner}** (could not post it in the channel, so note it down).` });
  }

  const drawLast = async i => { drawing++; try { await draw(i, 'last'); } finally { drawing--; } };

  async function editNames(i, remove) {
    loadSaved();
    const which = i.options.getString('week');
    const week = which === 'last' ? lastWeek : state;
    if (!week) return i.editReply({ content: 'That week is not being tracked yet. Try again in a few minutes.' });
    if (which === 'last' && (drawing || week.winners.length)) return i.editReply({ content: `The raffle for last week has already been drawn${week.winners.length ? ` (${week.winners.join(', ')})` : ''}, so that list is locked. Nothing was changed.` });
    const content = await edit({ from: week.start, name: i.options.getString('player'), by: i.user.id, who: i.member?.displayName || i.user.username || '', remove });
    run(); // brings the Cappers tab up to date
    return i.editReply({ content, allowedMentions: NO_PINGS });
  }

  /** Our slash command and buttons. Returns true if the interaction was ours. */
  async function handle(i) {
    const mine = (i.isChatInputCommand() && i.commandName === 'caps') || (i.isButton() && IDS.has(i.customId));
    if (!mine) return false;
    if (!isButtonAdmin(i)) { await i.reply(ephemeral({ content: 'Only admins can use this.' })); return true; }
    await i.deferReply({ flags: MessageFlags.Ephemeral });

    if (i.isButton()) {
      loadSaved();
      if (i.customId === COPY_ID) {
        const week = state?.messageId === i.message.id ? state : lastWeek?.messageId === i.message.id ? lastWeek : null;
        if (!week) { await i.editReply({ content: 'That is an older week; the bot only keeps this week and the last finished one. The names are in the message above.' }); return true; }
        const names = listOf(week);
        if (!names) { await i.editReply({ content: 'The list for that week has not been read from RSClanTrack yet. Try again later.' }); return true; }
        if (!names.length) { await i.editReply({ content: 'Nobody on that list yet.' }); return true; }
        await i.editReply(copyPayload(names));
        return true;
      }
      if (i.customId === TEST_ID) { await draw(i, 'this'); return true; }
      if (!lastWeek || lastWeek.messageId !== i.message.id) { await i.editReply({ content: 'This is an older week; the bot only keeps the last finished week. Its list is in the message above.' }); return true; }
      await drawLast(i);
      return true;
    }
    const sub = i.options.getSubcommand();
    if (sub === 'draw') { await (i.options.getString('week') === 'this' ? draw(i, 'this') : drawLast(i)); return true; }
    if (sub === 'add' || sub === 'remove') { await editNames(i, sub === 'remove'); return true; }

    // list
    const problem = await run();
    loadSaved();
    if (!state) { await i.editReply({ content: `Nothing tracked yet${problem ? `: ${problem}` : '.'}` }); return true; }
    const embed = board(state)?.embed || weekEmbed(state, { reset, boardId: board(state)?.channelId });
    const extra = [problem ? `⚠️ ${problem} (showing the last saved list).` : '', lastWeek ? `Last finished week: ${listOf(lastWeek)?.length ?? 'unknown number of'} entries${lastWeek.winners.length ? `, winners so far: ${lastWeek.winners.join(', ')}` : ''}.` : ''].filter(Boolean).join('\n');
    await i.editReply({ content: extra || undefined, embeds: [embed] });
    return true;
  }

  const s = readCapSettings(sheet.getRawSettings());
  console.log(`🏰 Cappers log: ${s.channelId ? `ON (manual entries + 👍 in channel ${s.channelId}, reset time from RSClanTrack clan ${s.clanId})` : 'OFF (Settings: Cap_Log_Channel_ID is empty)'}.`);
  setTimeout(run, 30 * 1000);
  setInterval(run, EVERY_MS);
  return { run, handle, weeks: () => ({ state, lastWeek }) };
}

module.exports = {
  readState, readLastWeek, weekPlan, hasScreenshot, weekEmbed, sorted, drawWinner, isEntryEmoji, entryNames, accountIn, readMembers,
  weekRow, readCapSettings, copyPayload, longDate, wheelSubtitle, WHEEL_TITLE, parseResetGuess, fetchResetGuess, resetBefore, weekSpan, resetText, DEFAULT_RESET, start, command: command.toJSON(), CAP_TITLE, HELP_URL
};
