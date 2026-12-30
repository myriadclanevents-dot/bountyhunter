'use strict';
/**
 * "Remind me to cap": a player presses the button on the citadel board (or uses /capreminder), gets a
 * DM and answers it with their own clock and a weekly day + time. At that time the bot checks the cap
 * list and only sends a DM if the player is not on it yet.
 *
 * Discord never tells a bot someone's time zone, so it is worked out from "what time is it for you now?".
 * That is a fixed offset: after a summer/winter time change the player answers `now 14:35` once.
 *
 * RuneScape names: the talk starts with "what is your RuneScape name?", and anyone can DM `name <RuneScape name>`
 * without wanting a reminder. Kept in Settings Cap_Names (bot-written): { userId: name }; also used for screenshots (caps.js).
 *
 * State: Settings Cap_Player_Reminders (bot-written): { userId: { n: name, o: minutes ahead of UTC, d: day, m: minute of the day, s: last handled } }
 * /capreminder is admin-only until Settings Cap_Player_Reminders_Open is TRUE.
 */
const { SlashCommandBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, PermissionFlagsBits } = require('discord.js');
const { resetBefore, HELP_URL } = require('./caps');

const HOUR = 3600 * 1000, WEEK = 7 * 24 * HOUR;
const LATE = 6 * HOUR;    // the bot was off: still send up to this late
const PATIENCE = 5 * HOUR; // the list is not readable, or waits for the reset: hold the reminder this long
const SESSION = 24 * HOUR;
const MAX_STATE = 45000;  // a sheet cell holds 50,000 characters (about 400 players)
const OPEN_ID = 'capremind:open', STOP_ID = 'capremind:stop';
const NO_PINGS = { parse: [] };
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const ts = (ms, f = 'F') => `<t:${Math.floor(ms / 1000)}:${f}>`;

const isOpen = raw => /^(true|yes|1)$/i.test(String(raw?.Cap_Player_Reminders_Open ?? '').trim());
const commandFor = raw => new SlashCommandBuilder().setName('capreminder').setDescription('Get a DM each week if you have not capped yet')
  .setDefaultMemberPermissions(isOpen(raw) ? null : PermissionFlagsBits.ManageGuild).toJSON();

/** "20:00", "20.00", "8pm", "8:30 pm" → minute of the day, or null. */
function parseClock(text) {
  const m = String(text).match(/(?:^|\s)(\d{1,2})(?:[:.h](\d{2}))?\s*([ap])?\.?(?:m\b\.?)?(?=\s|$|[,!])/i);
  if (!m || (!m[2] && !m[3])) return null; // a bare "8" could be morning or evening
  let h = Number(m[1]); const min = Number(m[2] || 0);
  if (min > 59 || (m[3] ? h < 1 || h > 12 : h > 23)) return null;
  if (m[3]) h = h % 12 + (/p/i.test(m[3]) ? 12 : 0);
  return h * 60 + min;
}
/** "thursday 20:00" → { d, m } or null. */
function parseWhen(text) {
  const day = String(text).match(/\b(sun(?:day)?|mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:rs?(?:day)?)?|fri(?:day)?|sat(?:urday)?)s?\b/i);
  const m = parseClock(text);
  return day && m !== null ? { d: DAYS.findIndex(x => x.slice(0, 3).toLowerCase() === day[1].slice(0, 3).toLowerCase()), m } : null;
}
/** Their clock (minute of the day) at a moment → minutes ahead of UTC, in quarters, from -10:45 to +13:00. */
function offsetFrom(local, ms) {
  const d = new Date(ms);
  let o = Math.round((local - d.getUTCHours() * 60 - d.getUTCMinutes()) / 15) * 15;
  while (o > 13 * 60) o -= 1440;
  while (o <= -11 * 60) o += 1440;
  return o;
}
/** The latest moment at or before `now` that this reminder was planned for. */
function lastDue(r, now) {
  const t = ((r.d * 1440 + r.m - r.o) % 10080 + 10080) % 10080;
  return resetBefore(now, { day: Math.floor(t / 1440), hour: Math.floor(t % 1440 / 60), minute: t % 60 });
}
const clock = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/** "name Zezima", "my name is Zezima", "rsn: Zezima" → "Zezima", else null. */
function parseRename(text) {
  const m = String(text).match(/^(?:my\s+(?:rs\s*|runescape\s+)?name\s+is|(?:my\s+)?(?:rs\s*|runescape\s+)?name|rsn)[\s:=]+(.+)$/i);
  return m ? m[1] : null;
}
/** A RuneScape name (1-12 letters, numbers, spaces, - or _), tidied up, or null. */
function parseName(text) {
  const n = String(text).replace(/[`"<>*]/g, '').replace(/\s+/g, ' ').trim();
  return /^[a-z0-9 _-]{1,12}$/i.test(n) && /[a-z0-9]/i.test(n) ? n : null;
}
function readNames(raw) {
  try {
    const all = JSON.parse(String(raw || '{}'));
    return Object.fromEntries(Object.entries(all).filter(([, n]) => typeof n === 'string' && parseName(n)));
  } catch (_) { return {}; }
}

function read(raw) {
  try {
    const all = JSON.parse(String(raw || '{}'));
    return Object.fromEntries(Object.entries(all).filter(([, r]) => r && [r.o, r.d, r.m].every(Number.isFinite)));
  } catch (_) { return {}; }
}

/** board: { isOn(), capped(name) → true | false | null (can't tell now), resetAt() → ms or null, link() → url or '' }. onName() is called after a RuneScape name was saved. */
function start({ client, sheet, board, onName = () => {}, now = Date.now }) {
  let users;                  // undefined = not read yet
  let names;                  // userId -> RuneScape name they gave; undefined = not read yet
  const sessions = new Map(); // userId -> { o, at }: someone setting up a reminder
  const load = () => { if (users === undefined && sheet.isAvailable()) users = read(sheet.getRawSettings().Cap_Player_Reminders); return users; };

  const loadNames = () => { if (names === undefined && sheet.isAvailable()) names = readNames(sheet.getRawSettings().Cap_Names); return names; };
  /** The name to look for: the RuneScape name they gave, else the server name from an older reminder. */
  const nameFor = (id, r) => loadNames()?.[id] || r?.n || '';

  async function saveName(id, name) {
    const old = names[id];
    if (old === name) return true;
    const next = { ...names, [id]: name }, text = JSON.stringify(next);
    if (text.length > MAX_STATE) { console.error('⚠️ Cap names: Cap_Names is full.'); return false; }
    names = next;
    const res = await Promise.resolve(sheet.setSetting('Cap_Names', text)).catch(() => ({ ok: false }));
    if (res && res.ok === false) { // only this player's name goes back: someone else may have saved meanwhile
      names = { ...names };
      if (old) names[id] = old; else delete names[id];
      return false;
    }
    onName();
    return true;
  }

  /** Saves `next`; on failure everything stays as it was. */
  async function save(next) {
    const text = JSON.stringify(next);
    if (text.length > MAX_STATE && text.length > JSON.stringify(users).length) return false;
    const old = users;
    users = next;
    const res = await Promise.resolve(sheet.setSetting('Cap_Player_Reminders', text)).catch(() => ({ ok: false }));
    if (res && res.ok === false) { users = old; return false; }
    return true;
  }

  const stopButton = () => new ButtonBuilder().setCustomId(STOP_ID).setLabel('Stop reminders').setStyle(ButtonStyle.Secondary);
  const dm = (content, buttons = []) => ({ content, components: buttons.length ? [new ActionRowBuilder().addComponents(buttons)] : [], allowedMentions: NO_PINGS });
  const NOT_SAVED = 'I could not save that right now. Please try again in a few minutes.';

  const bold = n => `**${n.replace(/[*_`~|]/g, '\\$&')}**`;
  const INTRO = '🔔 **Cap reminder**\nI can send you a DM each week, but only if you haven\'t capped yet.\n\n';
  const BAD_NAME = 'That is not a RuneScape name (at most 12 letters, numbers, spaces, - or _).';
  const askName = () => dm(`${INTRO}**What is your RuneScape name?** Reply with just the name, exactly as it is in game.`);
  const askClock = id => dm(`I look for ${bold(nameFor(id))} on the cap list. Not right? Reply \`name\` and your RuneScape name.\n\n` + '**What time is it for you right now?** Reply like `14:35` or `2:35 pm`.\n-# Discord doesn\'t tell me your time zone, so I work it out from your answer.');
  const askWhen = () => { const r = board.resetAt(); return dm(`Got it. **On which day and at what time should I check each week?** Reply like \`thursday 20:00\` or \`thursday 8 pm\`, in your own time.${r ? `\nThe citadel week resets about ${ts(r)} (shown in your time).` : ''}`); };
  const summary = (id, r) => dm(`✅ Every **${DAYS[r.d]} at ${clock(r.m)}** (your time) I check the cap list. You only get a DM if you're not on it.\n` +
    `**Next check:** ${ts(lastDue(r, now()) + WEEK)}. Discord shows that in your time. If it doesn't match, reply \`now\` and your current time, like \`now 14:35\`.\n` +
    `**I look for:** ${bold(nameFor(id, r))}. Is your RuneScape name different? Reply \`name\` and your RuneScape name.\n\nTo change the time, reply with a new day and time. To stop, reply \`stop\`.`, [stopButton()]);

  /** The button or command: starts the talk in DM. */
  async function open(i) {
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    if (!board.isOn()) return i.editReply({ content: 'Cap reminders are switched off right now.' });
    if (!load() || !loadNames()) return i.editReply({ content: 'I can\'t reach my notes right now. Please try again in a few minutes.' });
    const mine = users[i.user.id];
    try { await i.user.send(mine ? summary(i.user.id, mine) : names[i.user.id] ? askClock(i.user.id) : askName()); }
    catch (_) { return i.editReply({ content: 'I can\'t send you a DM. Allow direct messages from this server (server name → Privacy Settings → Direct Messages) and try again.' }); }
    if (!mine) sessions.set(i.user.id, { at: now() });
    return i.editReply({ content: 'I sent you a DM. Answer it there to set your reminder.' });
  }

  async function stop(id) {
    sessions.delete(id);
    const kept = names?.[id] ? ` I still use ${bold(names[id])} for your caps.` : '';
    if (!users[id]) return `You have no cap reminder.${kept}`;
    const { [id]: _, ...rest } = users;
    return await save(rest) ? 'Your cap reminder is off. You can set a new one with the button on the citadel board.' + kept : NOT_SAVED;
  }

  /** Buttons and /capreminder. Returns true if the interaction was ours. */
  async function handle(i) {
    if ((i.isButton() && i.customId === OPEN_ID) || (i.isChatInputCommand() && i.commandName === 'capreminder')) { await open(i); return true; }
    if (!i.isButton() || i.customId !== STOP_ID) return false;
    await i.deferReply();
    await i.editReply({ content: load() && loadNames() ? await stop(i.user.id) : NOT_SAVED });
    return true;
  }

  /** A DM. Returns true if it was an answer for us. */
  async function handleDM(message) {
    if (message.author?.bot || !load() || !loadNames()) return false;
    const id = message.author.id, text = String(message.content || '').trim();
    let talk = sessions.get(id);
    if (talk && now() - talk.at > SESSION) { sessions.delete(id); talk = undefined; }
    const mine = users[id];
    const wanted = parseRename(text);
    const asking = Boolean(talk && !names[id]); // waiting for their RuneScape name
    if (!talk && !mine && wanted === null && !(names[id] && /^stop\W*$/i.test(text))) return false;
    const say = p => message.channel.send(typeof p === 'string' ? dm(p) : p);
    const isStop = asking ? /^stop( (cap )?reminders?)?\W*$/i : /^stop\b/i; // asked for a name: "Stop Sign" can be one
    if (isStop.test(text)) { await say(await stop(id)); return true; }

    const store = async change => {
      const r = { ...(mine || { n: names[id] || message.author.username }), ...change, s: now() }; // s: never for a moment already past
      if (!await save({ ...users, [id]: r })) { await say(NOT_SAVED); return true; }
      sessions.delete(id);
      await say(summary(id, r));
      return true;
    };
    if (wanted !== null || asking) {
      const n = parseName(wanted ?? text);
      if (!n) { await say(asking && wanted === null ? `${BAD_NAME} **What is your RuneScape name?**` : BAD_NAME); return true; }
      if (!await saveName(id, n)) { await say(NOT_SAVED); return true; }
      if (mine) await say(summary(id, mine));
      else if (talk) await say(talk.o === undefined ? askClock(id) : askWhen());
      else await say(`✅ Saved. I use ${bold(n)} for your caps from now on, also when you post a screenshot. You won't get reminders.\n-# Typo or new RuneScape name? Send \`name\` and the right one. Want a weekly reminder after all? Press 🔔 on the citadel board.`);
      return true;
    }
    const local = /^now\b/i.test(text) || (talk && talk.o === undefined) ? parseClock(text.replace(/^now\b/i, '')) : null;
    if (local !== null) {
      const o = offsetFrom(local, message.createdTimestamp || now());
      if (mine) return store({ o });
      talk.o = o;
      await say(askWhen());
      return true;
    }
    const when = parseWhen(text);
    if (when && (mine || talk.o !== undefined)) return store({ ...when, o: mine ? mine.o : talk.o });
    if (!talk) return false; // just chatting
    await say(talk.o === undefined ? 'I couldn\'t read that time. What time is it for you right now? Reply like `14:35` or `2:35 pm`.'
      : 'I couldn\'t read that. Reply with a day and a time, like `thursday 20:00` or `thursday 8 pm`.');
    return true;
  }

  let ticking = false;
  /** Every minute: who is due, and not on the list yet? */
  async function tick() {
    if (ticking || !board.isOn() || !load()) return;
    ticking = true;
    try {
      const t = now(), send = [], done = {};
      for (const [id, r] of Object.entries(users)) {
        const due = lastDue(r, t);
        if (r.s >= due || t - due > LATE) continue;
        const capped = board.capped(nameFor(id, r));
        if (capped === null && t - due < PATIENCE) continue; // can't tell yet: look again in a minute
        done[id] = { ...r, s: t };
        if (!capped) send.push([id, r, capped]);
      }
      if (!Object.keys(done).length) return;
      // Saved first: better one missed DM than the same DM every minute.
      if (!await save({ ...users, ...done })) { users = { ...users, ...done }; console.warn('⚠️ Cap reminders: could not save what was sent; it may come again after a restart.'); }
      const reset = board.resetAt(), link = board.link();
      for (const [id, r, capped] of send) {
        const text = capped === null ? '🔔 **Did you cap this week?** I can\'t read the cap list right now, so I can\'t check it for you.'
          : `🔔 **You haven't capped yet this week**, as far as I can see.${reset ? ` The citadel resets about ${ts(reset)} (${ts(reset, 'R')}).` : ''}\n-# Just capped? The list can run a few hours behind. I looked for "${nameFor(id, r).replace(/[*_`~|]/g, '\\$&')}".`;
        const buttons = [...(link ? [new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('See the cap list').setURL(link)] : []),
          new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Are my caps tracked?').setURL(HELP_URL), stopButton()];
        try { const user = await client.users.fetch(id); await user.send(dm(text, buttons)); }
        catch (err) { console.warn(`⚠️ Cap reminders: could not DM ${id}: ${err.message}`); }
      }
      console.log(`🔔 Cap reminders: ${send.length} sent, ${Object.keys(done).length - send.length} already capped.`);
    } finally { ticking = false; }
  }

  setInterval(() => tick().catch(err => console.error(`❌ Cap reminders failed: ${err.message}`)), 60 * 1000);
  /** For the shop: the RuneScape name someone gave, else the name of their reminder, or ''. */
  const nameOf = id => nameFor(id, load()?.[id]);
  /** For screenshots: only a RuneScape name they gave themselves, or ''. */
  const givenName = id => loadNames()?.[id] || '';
  return { handle, handleDM, tick, nameOf, givenName };
}

module.exports = { parseClock, parseWhen, offsetFrom, lastDue, read, readNames, parseName, parseRename, commandFor, start, OPEN_ID, STOP_ID };
