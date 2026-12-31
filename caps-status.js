// Citadel status board: the public, read-only citadel page in one (announcement) channel.
// Three bot messages that are EDITED, never reposted, so the channel stays quiet:
//   1. last week's cappers (final, with the raffle winners)
//   2. what the citadel needs (the citadel owner writes it with /citadel)
//   3. this week's cappers so far
//
// Source of truth = RSClanTrack, plus approved screenshots (caps.js, marked 📷) for people it
// missed and names an admin added with /caps add (marked ✍️). The other sources stay in the comparison log (caps-auto.js) and never count here.
// The raffle in caps.js draws from this same list (listFor). Being on the list is the
// player's own responsibility: missing = post a screenshot.
//
// The messages are picture cards (caps-card.js) with the links and reset time as normal text below.
// Each name shows its streak: weeks in a row on this list (caps-streaks.js). Streaks are counted
// from the first reset of 2027 on, also while the board itself is still off.
//
// Once a week the people in Cap_Reminder_IDs get a DM to check that it all works.
//
// OFF until Settings Cap_Status_Channel_ID is filled in.
// State (bot-written): Cap_Status_Messages, Cap_Citadel_Needs, Cap_Reminder_Sent, Cap_Streaks, Cap_Week_Counts,
// Cap_Added (record of /caps add and remove, last 8 weeks).

const {
  SlashCommandBuilder, ActionRowBuilder, ModalBuilder, TextInputBuilder, TextInputStyle, MessageFlags, PermissionFlagsBits,
  LabelBuilder, StringSelectMenuBuilder, ContainerBuilder, TextDisplayBuilder, MediaGalleryBuilder, MediaGalleryItemBuilder, ButtonBuilder, ButtonStyle
} = require('discord.js');
const { resetBefore, HELP_URL } = require('./caps');
const streakLib = require('./caps-streaks');
const cards = require('./caps-card');
const resources = require('./caps-resources');
const { OPEN_ID: REMIND_ID } = require('./caps-remind');

const EVERY_MS = 5 * 60 * 1000;
const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const NO_PINGS = { parse: [] };
const MODAL_ID = 'capstatus:needs';
const FIELD_ID = 'text';
const OPEN_FIELD = 'open';
const NEEDS_MAX = 2000;
const DEFAULT_NEEDS = 'Nothing specific right now: **gather any resource you can**, everything helps the citadel.';
const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const DEFAULT_REMINDER = { day: 6, hour: 12, minute: 0 }; // Saturday 12:00 UTC, the day after the reset

const ts = (ms, f = 'f') => `<t:${Math.floor(ms / 1000)}:${f}>`;

const command = new SlashCommandBuilder()
  .setName('citadel').setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild) // hidden from everyone else
  .setDescription('Citadel owner: which resources are open and what is needed (all empty = any resource)');

/** "Saturday 12:00" (UTC, 24-hour clock) → { day, hour, minute }; empty = the default, unreadable = null. */
function parseTime(text) {
  const s = String(text ?? '').trim();
  if (!s) return DEFAULT_REMINDER;
  const m = s.match(/^([a-z]+)\s+(\d{1,2}):(\d{2})(?:\s*UTC)?$/i);
  const day = m ? DAYS.indexOf(m[1].toLowerCase()) : -1;
  if (day < 0 || Number(m[2]) > 23 || Number(m[3]) > 59) return null;
  return { day, hour: Number(m[2]), minute: Number(m[3]) };
}

/** Settings of the board. No channel = off. */
function readStatusSettings(raw = {}) {
  const str = v => String(v ?? '').trim();
  const ids = v => [...new Set(str(v).match(/\d{5,}/g) || [])];
  return {
    channelId: ids(raw.Cap_Status_Channel_ID)[0] || '',
    entriesId: ids(raw.Cap_Log_Channel_ID)[0] || '',
    ownerIds: ids(raw.Cap_Owner_IDs),       // people and/or roles
    reminderIds: ids(raw.Cap_Reminder_IDs), // people
    reminderTime: parseTime(raw.Cap_Reminder_Time)
  };
}
const enabled = raw => Boolean(readStatusSettings(raw).channelId);

const parse = raw => { try { const v = JSON.parse(String(raw || '')); return v && typeof v === 'object' ? v : null; } catch (_) { return null; } };

/**
 * Rows of the source comparison → the list that counts: [{ name, shot, added }].
 * added = only there because an admin added it (x, see withAdded); it drops the mark once another source has it.
 * RSClanTrack, plus approved screenshots of people it doesn't have (shot = true). A nickname like
 * "Dio | Diodegro" is the same person as Diodegro on RSClanTrack, so nobody is listed twice.
 */
function boardNames(rows) {
  const known = rows.filter(x => x.r).map(x => x.name);
  const listed = name => known.some(n => streakLib.same(n, name));
  const out = rows.filter(x => x.r || (x.m === true && !listed(x.name))).map(x => ({ name: x.name, shot: !x.r, added: false }));
  for (const x of rows) if (x.x && !out.some(n => streakLib.same(n.name, x.name))) out.push({ name: x.name, shot: false, added: true });
  return out;
}

/** The admin record (Settings Cap_Added): [{ from, name, by, at, off }], off = removed again. */
function readAdded(raw) {
  try {
    const list = JSON.parse(String(raw || ''));
    return Array.isArray(list) ? list.filter(e => e && Number.isFinite(e.from) && e.name).map(e => ({ ...e, name: String(e.name) })) : [];
  } catch (_) { return []; }
}
/** Names added by an admin for the week starting at `from` and not removed again. */
function addedNames(record, from) {
  let names = [];
  for (const e of record) {
    if (Math.abs(e.from - from) >= DAY) continue;
    names = names.filter(n => !streakLib.same(n, e.name));
    if (!e.off) names.push(e.name);
  }
  return names;
}
/** A line of the admin record → a row of the Cap Log tab (no leading = + - @, the sheet could read that as a formula). */
const logRow = e => ({
  opId: `${e.at}-${e.off ? 'removed' : 'added'}-${e.name}`, time: e.at, week: e.from, player: e.name, action: e.off ? 'removed' : 'added',
  admin: String(e.who || '').replace(/^[=+\-@\s]+/, ''), adminId: String(e.by || '')
});
const withAdded = (week, record) => week && ({ ...week, rows: [...week.rows, ...addedNames(record, week.span.from).map(name => ({ name, r: false, m: false, x: true }))] });

/** boardNames + streak, longest streak first. before = everyone's streak before this week. */
function rankedNames(rows, before = {}) {
  return boardNames(rows).map(n => ({ ...n, streak: streakLib.lookup(before, n.name) + 1 }))
    .sort((a, b) => b.streak - a.streak || a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
}

function listText(names, max = 3000) {
  if (!names.length) return '*Nobody yet.*';
  let out = '';
  for (const [i, n] of names.entries()) {
    const line = `${i + 1}. ${n.name}${n.shot ? ' 📷' : ''}${n.added ? ' ✍️' : ''}${n.streak >= 2 ? ` 🔥 ${n.streak}` : ''}\n`;
    if ((out + line).length > max) return `${out}… and ${names.length - i} more`;
    out += line;
  }
  return out.trimEnd();
}

/** week: { span: { from, to }, rows, final } */
function statusEmbed(week, entriesId, { winners = [], before = {}, now = Date.now() } = {}) {
  const names = rankedNames(week.rows, before);
  const where = entriesId ? `<#${entriesId}>` : 'the entries channel';
  let head;
  if (week.final) {
    head = `**${names.length} capped.** Week ${ts(week.span.from, 'D')} → ${ts(week.span.to, 'D')}.` +
      (winners.length ? `\n🎲 Raffle winner${winners.length === 1 ? '' : 's'}: **${winners.slice(0, 10).join(', ')}**` : '');
  } else if (now >= week.span.to) {
    head = `**${names.length} capped.** The week has just ended. The new list starts once RSClanTrack registers the reset, usually within a few hours.`;
  } else {
    head = `**${names.length} capped so far.** Next reset about ${ts(week.span.to)} (${ts(week.span.to, 'R')}).\n\n` +
      `**Capped but not on the list?** The list comes from RSClanTrack, which can run a few hours behind and doesn't see everyone, for example if your RuneMetrics profile is private. ` +
      `Making sure you're on the list is up to you: post a screenshot of your cap in ${where} **before the reset**.`;
  }
  return {
    title: week.final ? '🏰 Last week\'s cappers' : '🏰 This week\'s cappers',
    description: `${head}${names.some(n => n.shot) ? '\n📷 = added with a screenshot' : ''}${names.some(n => n.added) ? '\n✍️ = added by an admin' : ''}${names.some(n => n.streak >= 2) ? '\n🔥 = weeks in a row' : ''}\n\n${listText(names)}`,
    color: week.final ? 0x95a5a6 : 0x2ecc71
  };
}

const DAWN = 0xffb84d, DUSK = 0x2f4d6b;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const day = ms => { const d = new Date(ms); return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`; };
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * A week as { color, card, text, button }: what the message shows, before any drawing.
 * before = everyone's streak before this week, risk = streaks that still need a cap this week.
 */
function weekView(week, entriesId, { winners = [], before = {}, risk = [], frozen = [], record = null, now = Date.now() } = {}) {
  const names = rankedNames(week.rows, before);
  const top = names[0]?.streak || 0;
  const holders = names.filter(n => n.streak === top);
  const facts = [];
  if (week.final) facts.push(winners.length ? `Raffle winner${winners.length > 1 ? 's' : ''}: ${winners.join(', ')}` : 'Raffle: not drawn yet');
  if (top >= 2) facts.push(`Longest streak: ${top} weeks, ${holders.length === 1 ? holders[0].name : `shared by ${holders.length} players`}`);
  if (frozen.length) facts.push(`Streak${frozen.length === 1 ? '' : 's'} saved by a freeze: ${frozen.map(f => `${f.name} (${f.streak})`).join(', ')}`);
  if (!week.final) {
    if (!streakLib.counts(week.span.from)) facts.push('Cap streaks start counting with the first reset of 2027');
    else if (risk.length) facts.push(`${plural(risk.length, 'streak')} still need${risk.length === 1 ? 's' : ''} a cap this week`);
    else if (top < 2) facts.push('Cap every week to build a streak');
  }
  const where = entriesId ? `<#${entriesId}>` : 'the entries channel';
  const legend = [names.some(n => n.streak >= 2) ? '🔥 weeks in a row' : '', names.some(n => n.shot) ? '📷 added with a screenshot' : '', names.some(n => n.added) ? '✍️ added by an admin' : ''].filter(Boolean).join(' · ');
  const text = [];
  if (!week.final && now >= week.span.to) text.push('**The week has just ended.** The new list starts once RSClanTrack registers the reset, usually within a few hours.');
  else if (!week.final) {
    text.push(`**Next reset** about ${ts(week.span.to)} (${ts(week.span.to, 'R')})`,
      `**Capped but not on the list?** Tracking is automatic, but it can run a few hours behind and doesn't see everyone. Post a screenshot of your cap in ${where} **before the reset**. Making sure you're on the list is up to you.`);
  }
  if (week.final && winners.length) text.push(`🎲 Raffle: congratulations **${winners.slice(0, 10).join(', ')}**!`);
  const { more } = cards.paginate(names);
  if (more) text.push(`…and ${more} more.`);
  if (legend) text.push(`-# ${legend}`);
  return {
    color: week.final ? DUSK : DAWN,
    card: { title: week.final ? `${names.length} capped*` : `${names.length} capped so far*`, sub: `${week.final ? 'Last week' : 'This week'}, ${day(week.span.from)} - ${day(week.span.to)}`, facts, names,
      note: record ? `Record: ${record.n} in one week${Math.abs(record.from - week.span.from) < DAY ? ' (this one!)' : ''}` : '', foot: COUNT_NOTE, done: week.final },
    text: text.join('\n'),
    button: week.final ? '' : entriesId, remind: !week.final
  };
}

/** The in-game total counts everyone, so it can be higher than ours: the * in the title points here. */
const COUNT_NOTE = '* Caps tracked automatically or submitted by screenshot. The in-game total can be higher.';

/**
 * The saved message ids, handed out again so the channel reads last week → needs → this week.
 * A message keeps its place in Discord, so only what it shows changes: nothing is reposted.
 */
const ORDER = ['last', 'needs', 'live'];
function inOrder(saved) {
  const slots = ORDER.filter(k => saved[k]);
  const ids = slots.map(k => saved[k]).sort((a, b) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0)); // oldest first
  return { ...saved, ...Object.fromEntries(slots.map((k, i) => [k, ids[i]])) };
}

/** needs: { text, open, at } or null. No text = the general message; open = [] or missing = any resource. */
function needsView(needs) {
  const open = resources.cleanOpen(needs?.open);
  const lines = [
    open.length ? `**Open this week:** ${resources.openNames(open).join(', ')}` : '',
    needs?.text || (open.length ? '' : DEFAULT_NEEDS),
    needs?.text || open.length ? `-# Updated ${ts(needs.at, 'R')}` : ''
  ];
  return {
    color: DAWN, button: '', text: lines.filter(Boolean).join('\n'),
    card: { title: 'The citadel needs', sub: 'Myriad clan citadel', open }
  };
}

/** A view → Discord message. If drawing fails, the same information goes in as text. */
function viewPayload(view, guildId = '', draw = cards) {
  const { card } = view;
  const box = new ContainerBuilder().setAccentColor(view.color);
  let files = [];
  try {
    const pics = card.names ? draw.listCards(card) : [draw.bannerCard(card)];
    files = pics.map((attachment, i) => ({ attachment, name: `citadel-${i + 1}.png` }));
    const all = card.names ? `: ${card.names.map(n => (n.streak >= 2 ? `${n.name} (${n.streak} weeks in a row)` : n.name)).join(', ') || 'nobody yet'}` : `. Open: ${resources.openNames(card.open || []).join(', ')}`;
    const alt = `${card.sub}: ${card.title}${all}`;
    // One gallery per picture: several in one gallery become small tiles.
    files.forEach((f, i) => box.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(
      new MediaGalleryItemBuilder().setURL(`attachment://${f.name}`).setDescription(i ? `${card.title}, continued` : alt.length > 1000 ? `${alt.slice(0, 999)}…` : alt))));
  } catch (err) {
    console.warn(`⚠️ Citadel board: drawing the card failed, using text: ${err.message}`);
    files = [];
    const stats = card.names ? `\n${[card.sub, ...card.facts, card.note].filter(Boolean).join('\n')}\n\n${listText(card.names, 2000)}${card.foot ? `\n-# ${card.foot.replace('*', '\\*')}` : ''}` : '';
    box.addTextDisplayComponents(new TextDisplayBuilder().setContent(`## ${card.title.replace('*', '\\*')}${stats}`));
  }
  if (view.text) box.addTextDisplayComponents(new TextDisplayBuilder().setContent(view.text));
  const buttons = [];
  if (view.remind) buttons.push(new ButtonBuilder().setCustomId(REMIND_ID).setLabel('Remind me to cap').setEmoji('🔔').setStyle(ButtonStyle.Primary));
  if (view.button && guildId) buttons.push(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Post a screenshot').setURL(`https://discord.com/channels/${guildId}/${view.button}`));
  if (view.remind) buttons.push(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Are my caps tracked?').setURL(HELP_URL));
  if (buttons.length) box.addActionRowComponents(new ActionRowBuilder().addComponents(buttons));
  return { components: [box], files, flags: MessageFlags.IsComponentsV2, allowedMentions: NO_PINGS };
}

/** The scheduled reminder time that is due now, or null. Up to a day late (bot was off), never twice. */
function reminderDue(now, time, sentFor) {
  if (!time) return null;
  const at = resetBefore(now, time);
  return now - at < DAY && !(Number(sentFor) >= at) ? at : null;
}

/** The weekly check DM. */
function reminderText({ last, live, readAt }, { winners, needs, entriesId, channelId, now }) {
  const stale = !readAt || now - readAt > 6 * HOUR;
  const waiting = live && now >= live.span.to;
  const shots = last ? boardNames(last.rows).filter(n => n.shot).length : 0;
  return [
    '🏰 **Weekly citadel check**',
    stale ? `⚠️ RSClanTrack could not be read ${readAt ? `since ${ts(readAt, 'R')}` : 'since the bot started'}, so the list may be out of date.` : `✅ RSClanTrack was last read ${ts(readAt, 'R')}.`,
    waiting ? '⚠️ RSClanTrack has not registered the reset yet, so last week\'s list is not final. Wait with the raffle.'
      : last ? `✅ Last week's list is final: **${boardNames(last.rows).length}** cappers${shots ? `, ${shots} of them by screenshot` : ''}.` : '⚠️ There is no finished week yet.',
    '',
    '**Please check:**',
    `1. Does the list in <#${channelId}> look right?`,
    `2. Are there screenshots${entriesId ? ` in <#${entriesId}>` : ''} still waiting for a 👍? Do this before the raffle.`,
    winners.length ? `3. Raffle: already drawn (${winners.join(', ')}).` : '3. Raffle: not drawn yet. An admin can draw it with `/caps draw`.',
    needs?.text || needs?.open?.length ? `4. What the citadel needs was last updated ${ts(needs.at, 'R')}. Still right? The citadel owner can change it with \`/citadel\`.`
      : '4. No specific citadel needs are set, so the board says any resource helps. The citadel owner can change it with `/citadel`.'
  ].join('\n');
}

/** May this person write the "needs" text? Manage Server, or listed (person or role) in Cap_Owner_IDs. */
function mayEdit(i, ownerIds) {
  if (i.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) return true;
  if (ownerIds.includes(String(i.user.id))) return true;
  const roles = i.member?.roles?.cache ? [...i.member.roles.cache.keys()] : Array.isArray(i.member?.roles) ? i.member.roles : [];
  return roles.some(r => ownerIds.includes(String(r)));
}

/**
 * freezes() → streak freezes bought in the Bounty shop: [{ id, time, names }].
 * weeks() → { live, last, readAt } from caps-auto.js; live/last = { span, rows, final } or null.
 * raffle() → caps.js' last finished week ({ start, winners }) or null.
 */
function start({ client, sheet, weeks: readWeeks, raffle = () => null, freezes = () => [], now = Date.now }) {
  let saved;            // { channelId, needs, last, live } = message ids
  let running = null;
  let again = false;
  let timeWarned = '';
  let streaks;          // caps-streaks.js state; undefined = not read yet
  let streaksSaved = '';
  let weekCounts;       // how many capped per finished week, for the record; undefined = not read yet
  let record;           // readAdded; undefined = not read yet
  const addedRecord = () => {
    if (record === undefined && sheet.isAvailable()) record = readAdded(sheet.getRawSettings().Cap_Added);
    return record || [];
  };
  /** The weeks of caps-auto.js, with the names admins added. */
  const weeks = () => { const w = readWeeks(); return { ...w, live: withAdded(w.live, addedRecord()), last: withAdded(w.last, addedRecord()) }; };
  const shown = new Map(); // message id -> what it shows (skip edits that change nothing)

  const winnersOf = week => { const r = raffle(); return week && r && Math.abs(r.start - week.span.from) < DAY ? r.winners || [] : []; };

  /** Everyone's streak before that week (last week: before it; this week: including last week). */
  const beforeOf = week => (week?.final ? streaks?.base : streakLib.after(streaks)) || {};

  /** Keeps the streaks up to date with last week's list (late screenshots included). */
  async function trackStreaks(raw, last) {
    if (streaks === undefined) { streaks = streakLib.read(raw.Cap_Streaks); streaksSaved = streaks ? JSON.stringify(streaks) : ''; }
    if (weekCounts === undefined) weekCounts = streakLib.readCounts(raw.Cap_Week_Counts);
    if (!last?.final) return;
    const next = streakLib.setCount(weekCounts, { from: last.span.from, n: boardNames(last.rows).length });
    if (JSON.stringify(next) !== JSON.stringify(weekCounts)) {
      const ok = await sheet.setSetting('Cap_Week_Counts', JSON.stringify(next));
      if (!ok || ok.ok !== false) weekCounts = next; // else: tried again on the next refresh
    }
    streaks = streakLib.update(streaks, { from: last.span.from, to: last.span.to, names: boardNames(last.rows).map(n => n.name) }, freezes());
    if (!streaks) return; // nothing to count before 2027
    const text = JSON.stringify(streaks);
    if (text === streaksSaved) return;
    const res = await sheet.setSetting('Cap_Streaks', text);
    if (res && res.ok === false) console.warn('⚠️ Citadel board: could not save the streaks, trying again in 5 minutes.');
    else streaksSaved = text;
  }

  /** The list that counts for the week starting at `start`. undefined = board off. */
  function listFor({ start: from }) {
    const s = readStatusSettings(sheet.getRawSettings());
    if (!s.channelId) return undefined;
    const { live, last } = weeks();
    const week = [last, live].find(w => w && Math.abs(w.span.from - from) < DAY);
    if (!week) return { channelId: s.channelId, names: null, final: false, embed: null };
    return { channelId: s.channelId, names: boardNames(week.rows).map(n => n.name), final: week.final, embed: statusEmbed(week, s.entriesId, { winners: winnersOf(week), before: beforeOf(week), now: now() }) };
  }

  const logged = new Set(); // Cap Log lines the sheet has
  let logWarned = false;
  /** Sends new /caps add and remove lines to the Cap Log tab; what fails is sent again on the next refresh. */
  async function syncLog() {
    const rows = addedRecord().map(logRow).filter(r => !logged.has(r.opId));
    if (!rows.length || !sheet.saveCapLog) return;
    const res = await Promise.resolve(sheet.saveCapLog(rows)).catch(err => ({ ok: false, error: err.message }));
    if (res?.ok) { rows.forEach(r => logged.add(r.opId)); logWarned = false; return; }
    if (!logWarned) console.error(`⚠️ Cappers list: can't write the Cap Log tab (${res?.error}). ${/unknown action/.test(res?.error || '') ? 'Paste the new gas/Code.gs into Apps Script and redeploy (Manage deployments → New version).' : 'Will retry.'}`);
    logWarned = true;
  }

  /**
   * /caps add and remove: puts a name on (or takes it off) the list of the week starting at `from`.
   * Only names added this way can be removed. Returns the answer for the admin.
   */
  async function editList({ from, name, by, who = '', remove = false }) {
    if (!readStatusSettings(sheet.getRawSettings()).channelId) return 'The citadel board is switched off, so there is no list to change.';
    if (!sheet.isAvailable()) return 'The sheet is not reachable right now, so nothing was changed. Please try again later.';
    const clean = String(name).replace(/\s+/g, ' ').trim();
    if (!/^[a-z0-9 _-]{1,12}$/i.test(clean)) return 'That is not a RuneScape name (at most 12 letters, numbers, spaces, - or _). Nothing was changed.';
    const mine = addedNames(addedRecord(), from);
    const { live, last } = weeks();
    const week = [last, live].find(w => w && Math.abs(w.span.from - from) < DAY);
    const list = week ? boardNames(week.rows) : mine.map(n => ({ name: n, added: true }));
    const there = list.find(n => streakLib.same(n.name, clean));
    const label = `the week of ${ts(from, 'D')}`;
    if (!remove && there) return `**${there.name}** is already on the list for ${label}. Nothing was changed.`;
    if (remove && !mine.some(n => streakLib.same(n, clean))) {
      return there ? `**${there.name}** is on the list through RSClanTrack or a screenshot, so it can't be removed with this command.`
        : `**${clean}** was not added by an admin for ${label}.${mine.length ? ` Added names: ${mine.join(', ')}.` : ''}`;
    }
    const old = record;
    record = [...addedRecord().filter(e => now() - e.from < 8 * 7 * DAY), { from, name: clean, by, who, at: now(), ...(remove ? { off: true } : {}) }];
    const res = await Promise.resolve(sheet.setSetting('Cap_Added', JSON.stringify(record))).catch(() => ({ ok: false }));
    if (res && res.ok === false) { record = old; return 'It could not be saved in the sheet, so nothing was changed. Please try again later.'; }
    console.log(`✍️ Cappers list: ${by} ${remove ? 'removed' : 'added'} ${clean} (week ${new Date(from).toISOString().slice(0, 10)}).`);
    await run();
    if (remove) return `Removed **${clean}** from ${label}.${there && !there.added ? ' The name stays on the list, because RSClanTrack or a screenshot has it too.' : ''}`;
    return `Added **${clean}** to ${label}. ${week ? 'The name counts for the board and the raffle' : 'It shows on the board once RSClanTrack has registered the reset'}. Typed it wrong? Undo it with \`/caps remove\`.`;
  }

  /** Edits the message, or posts it if it is really gone. Returns its id ('' = could not). */
  async function show(channel, id, view) {
    const text = JSON.stringify(view);
    if (id && shown.get(id) === text) return id;
    try {
      const payload = viewPayload(view, channel.guild?.id);
      if (id) {
        const msg = await channel.messages.fetch(id).catch(err => { if (err.code === 10008) return null; throw err; });
        if (msg) { await msg.edit({ ...payload, attachments: [] }); shown.set(id, text); return id; }
      }
      const sent = await channel.send(payload);
      shown.set(sent.id, text);
      return sent.id;
    } catch (err) {
      console.error(`⚠️ Citadel board: can't update a message in Cap_Status_Channel_ID (needs View Channel, Send Messages, Attach Files, Read Message History): ${err.message}`);
      return id || '';
    }
  }

  async function remind(s, raw) {
    if (!s.reminderIds.length) return;
    if (!s.reminderTime) {
      const bad = String(raw.Cap_Reminder_Time);
      if (timeWarned !== bad) { timeWarned = bad; console.error(`⚠️ Citadel reminder: can't read Cap_Reminder_Time "${bad}" (write it like "Saturday 12:00", UTC). No reminders until it is fixed.`); }
      return;
    }
    const t = now();
    const due = reminderDue(t, s.reminderTime, raw.Cap_Reminder_Sent);
    if (!due) return;
    const all = weeks();
    if (!all.live && t - due < HOUR) return; // just started: give the first read a chance
    // Saved first: better one missed DM than the same DM every 5 minutes.
    const res = await sheet.setSetting('Cap_Reminder_Sent', String(due));
    if (res && res.ok === false) console.warn('⚠️ Citadel reminder: could not save that it was sent; it may come again after a restart.');
    const text = reminderText(all, { winners: winnersOf(all.last), needs: parse(raw.Cap_Citadel_Needs), entriesId: s.entriesId, channelId: s.channelId, now: t });
    for (const id of s.reminderIds) {
      try { const user = await client.users.fetch(id); await user.send({ content: text, allowedMentions: NO_PINGS }); }
      catch (err) { console.error(`⚠️ Citadel reminder: could not DM ${id} (are their DMs closed?): ${err.message}`); }
    }
  }

  async function refresh() {
    const raw = sheet.getRawSettings();
    const s = readStatusSettings(raw);
    if (!sheet.isAvailable()) return;
    await syncLog();
    const { live, last } = weeks();
    await trackStreaks(raw, last).catch(err => console.error(`⚠️ Citadel board: streaks failed: ${err.message}`));
    if (!s.channelId) return;
    await remind(s, raw).catch(err => console.error(`⚠️ Citadel reminder failed: ${err.message}`));
    const channel = await client.channels.fetch(s.channelId).catch(() => null);
    if (!channel?.send) { console.error('⚠️ Citadel board: the bot cannot see Cap_Status_Channel_ID.'); return; }
    if (!saved) saved = parse(raw.Cap_Status_Messages) || {};
    if (saved.channelId !== s.channelId) saved = { channelId: s.channelId };
    const before = JSON.stringify(saved);
    saved = inOrder(saved);
    // The first time, wait for the lists, so the three messages are posted in the right order.
    if (!saved.needs && !live) return;
    if (last) saved.last = await show(channel, saved.last, weekView(last, s.entriesId, { winners: winnersOf(last), before: beforeOf(last), frozen: (last.final && streaks?.frozen || []).map(f => ({ ...f, streak: streakLib.lookup(streaks.base, f.name) })), now: now() }));
    saved.needs = await show(channel, saved.needs, needsView(parse(raw.Cap_Citadel_Needs)));
    if (live) saved.live = await show(channel, saved.live, weekView(live, s.entriesId, { before: beforeOf(live), record: streakLib.record(weekCounts || [], { from: live.span.from, n: boardNames(live.rows).length }), risk: streakLib.atRisk(streaks, boardNames(live.rows).map(n => n.name)), now: now() }));
    if (JSON.stringify(saved) !== before) await sheet.setSetting('Cap_Status_Messages', JSON.stringify(saved));
  }

  /**
   * For the shop: someone's streak right now, and how many unused freezes they have. null = the board is off.
   * who: { id, names } (server name, RuneScape name from their cap reminder).
   */
  function streakOf({ id, names }) {
    if (!readStatusSettings(sheet.getRawSettings()).channelId) return null;
    const mine = n => names.some(x => streakLib.same(x, n));
    const { live } = weeks();
    const done = streakLib.after(streaks);
    const now_ = (live && !live.final ? rankedNames(live.rows, done) : []).filter(n => mine(n.name));
    const best = [...now_, ...Object.entries(done).map(([name, streak]) => ({ name, streak })).filter(n => mine(n.name))].sort((a, b) => b.streak - a.streak)[0];
    const spent = new Set([...(streaks?.used || []), ...(streaks?.frozen || []).map(f => f.id)]);
    return { name: best?.name || '', streak: best?.streak || 0, freezes: freezes().filter(f => f.playerId === id && !spent.has(f.id)).length };
  }

  /** What the cap reminders (caps-remind.js) need to know. Any source counts here, so nobody who capped is bothered. */
  const forReminders = {
    isOn: () => Boolean(readStatusSettings(sheet.getRawSettings()).channelId),
    capped(name) {
      const { live, readAt } = weeks();
      if (!live || now() >= live.span.to || now() - readAt > 6 * HOUR) return null;
      return live.rows.some(x => (x.r || x.m === true || x.x || x.t === true || x.a === true) && streakLib.same(x.name, name));
    },
    resetAt: () => { const { live } = weeks(); return live && now() < live.span.to ? live.span.to : null; },
    link: () => (saved?.live && client.guilds?.cache?.size ? `https://discord.com/channels/${client.channels.cache.get(saved.channelId)?.guild?.id || client.guilds.cache.first().id}/${saved.channelId}/${saved.live}` : '')
  };

  /** One refresh at a time; a call during a refresh runs once more afterwards. */
  function run() {
    if (running) { again = true; return running; }
    running = (async () => {
      do { again = false; await refresh().catch(err => console.error(`❌ Citadel board failed: ${err.message}`)); } while (again);
    })().finally(() => { running = null; });
    return running;
  }

  /** /citadel and its form. Returns true if the interaction was ours. */
  async function handle(i) {
    const slash = i.isChatInputCommand() && i.commandName === 'citadel';
    const form = i.isModalSubmit() && i.customId === MODAL_ID;
    if (!slash && !form) return false;
    const raw = sheet.getRawSettings();
    const s = readStatusSettings(raw);
    const refuse = content => i.reply({ content, flags: MessageFlags.Ephemeral });
    if (!s.channelId) { await refuse('The citadel board is switched off.'); return true; }
    if (!mayEdit(i, s.ownerIds)) { await refuse('Only the citadel owner and admins can change this.'); return true; }
    if (slash) {
      const saved_ = parse(raw.Cap_Citadel_Needs);
      const open = resources.cleanOpen(saved_?.open);
      const pick = new StringSelectMenuBuilder().setCustomId(OPEN_FIELD).setPlaceholder('All resources are open').setRequired(false)
        .setMinValues(0).setMaxValues(resources.RESOURCES.length)
        .addOptions(resources.RESOURCES.map(r => ({ label: r.name, value: r.id, default: open.includes(r.id) })));
      const input = new TextInputBuilder().setCustomId(FIELD_ID)
        .setStyle(TextInputStyle.Paragraph).setMaxLength(NEEDS_MAX).setRequired(false);
      const current = saved_?.text;
      if (current) input.setValue(String(current).slice(0, NEEDS_MAX));
      await i.showModal(new ModalBuilder().setCustomId(MODAL_ID).setTitle('What the citadel needs').addLabelComponents(
        new LabelBuilder().setLabel('Open resources').setDescription('The others turn grey on the board. Pick none = all are open.').setStringSelectMenuComponent(pick),
        new LabelBuilder().setLabel('Message (optional)').setDescription('For example what is needed for the next tier.').setTextInputComponent(input)));
      return true;
    }
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    const needs = { text: i.fields.getTextInputValue(FIELD_ID).trim(), open: resources.cleanOpen([...i.fields.getStringSelectValues(OPEN_FIELD)]), by: i.user.id, at: now() };
    let stored = true;
    await sheet.setSetting('Cap_Citadel_Needs', JSON.stringify(needs)).then(r => { if (r && r.ok === false) stored = false; }).catch(() => { stored = false; });
    await run();
    await i.editReply({ content: !stored ? 'It could not be saved in the sheet, so it may be lost when the bot restarts. Please try again later.'
      : needs.text || needs.open.length ? `Saved. It shows in <#${s.channelId}>.` : `Saved. <#${s.channelId}> now says any resource helps.` });
    return true;
  }

  const s = readStatusSettings(sheet.getRawSettings());
  console.log(`🧱 Citadel board: ${s.channelId ? `ON (channel ${s.channelId}, ${s.reminderIds.length} people get the weekly DM)` : 'OFF (Settings: Cap_Status_Channel_ID is empty)'}.`);
  setTimeout(run, 2 * 60 * 1000); // after the first read of the sources
  setInterval(run, EVERY_MS);
  return { run, handle, listFor, editList, forReminders, streakOf };
}

module.exports = {
  inOrder, readAdded, addedNames, withAdded, logRow,  readStatusSettings, enabled, parseTime, boardNames, rankedNames, statusEmbed, weekView, needsView, viewPayload, reminderDue, reminderText, mayEdit, start,
  command: command.toJSON(), MODAL_ID, DEFAULT_NEEDS
};
