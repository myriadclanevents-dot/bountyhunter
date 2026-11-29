// Goal whiteboard: the Discord side (/goal commands, DM updates, the pinned board).
// The logic lives in goals.js; storage in sheet.js (Goals + Goal Log tabs).

const {
  SlashCommandBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, ChannelType
} = require('discord.js');
const gl = require('./goals');

const NO_PINGS = { parse: [] };
const UNDO_MINUTES = 30;

const command = new SlashCommandBuilder().setName('goal').setDescription('Goal whiteboard: post what you are grinding for')
  .addSubcommand(s => s.setName('set').setDescription('Set your main goal (shown on the whiteboard)')
    .addStringOption(o => o.setName('name').setDescription('e.g. "500 elite caskets" or "Vorago pet"').setRequired(true).setMaxLength(60))
    .addIntegerOption(o => o.setName('target').setDescription('Number to reach (each sub-goal gets it too). Empty = a yes/no goal like a pet').setMinValue(1).setMaxValue(1e9))
    .addStringOption(o => o.setName('subgoals').setDescription('Optional parts, comma separated: "Easy, Medium, Hard" or "Easy 500, Hard 300"').setMaxLength(300)))
  .addSubcommand(s => s.setName('add').setDescription('Add an upcoming goal (not on the board)')
    .addStringOption(o => o.setName('name').setDescription('e.g. "200 Croesus kills"').setRequired(true).setMaxLength(60))
    .addIntegerOption(o => o.setName('target').setDescription('Number to reach (each sub-goal gets it too). Empty = a yes/no goal').setMinValue(1).setMaxValue(1e9))
    .addStringOption(o => o.setName('subgoals').setDescription('Optional parts, comma separated: "Easy, Medium, Hard" or "Easy 500, Hard 300"').setMaxLength(300)))
  .addSubcommand(s => s.setName('update').setDescription('Update progress: "+20 master" adds, "=200 master" sets the total')
    .addStringOption(o => o.setName('progress').setDescription('"+20", "=200", "+20 master", "200 total elite"').setRequired(true).setMaxLength(200))
    .addStringOption(o => o.setName('goal').setDescription('A word from its name, e.g. "rax" (default: your main goal)').setMaxLength(60)))
  .addSubcommand(s => s.setName('view').setDescription("See someone's goals")
    .addUserOption(o => o.setName('player').setDescription('Who (default: you)')))
  .addSubcommand(s => s.setName('promote').setDescription('Make an upcoming goal your main goal (progress is kept)')
    .addStringOption(o => o.setName('goal').setDescription('A word from its name, e.g. "rax", or its number in /goal view').setRequired(true).setMaxLength(60)))
  .addSubcommand(s => s.setName('done').setDescription('Finish a goal and brag about it')
    .addStringOption(o => o.setName('goal').setDescription('A word from its name, e.g. "rax" (default: your main goal)').setMaxLength(60))
    .addStringOption(o => o.setName('comment').setDescription('Shown with your brag').setMaxLength(200))
    .addAttachmentOption(o => o.setName('screenshot').setDescription('Optional screenshot')))
  .addSubcommand(s => s.setName('drop').setDescription('Give up a goal (it leaves the board)')
    .addStringOption(o => o.setName('goal').setDescription('A word from its name, e.g. "rax"').setRequired(true).setMaxLength(60)))
  .addSubcommand(s => s.setName('remove').setDescription("ADMIN: take a player's goal off (e.g. a joke or rude goal)")
    .addUserOption(o => o.setName('player').setDescription('Whose goal').setRequired(true))
    .addStringOption(o => o.setName('reason').setDescription('Why (saved in the Goal Log)').setRequired(true).setMaxLength(200))
    .addStringOption(o => o.setName('goal').setDescription('A word from its name (default: their main goal)').setMaxLength(60)))
  .addSubcommand(s => s.setName('help').setDescription('How the goal whiteboard works'));

const HELP = [
  '**Goal whiteboard**',
  '`/goal set` your main goal: it goes on the whiteboard. `/goal add` up to a few upcoming goals.',
  'Sub-goals: `/goal set name:500 of each casket target:500 subgoals:Easy, Medium, Hard, Elite, Master`',
  '',
  '**Updating progress:** `/goal update`, or just DM me (or reply to any DM I sent you):',
  '• `+20 master caskets` adds 20',
  '• `200 total master` or `=200 master` sets your total',
  '• several at once: `+20 master, +5 elite`',
  '• name an upcoming goal to update that one instead, e.g. `+50 rax`',
  'I always answer with before → after and an Undo button.',
  '',
  '`/goal view` · `/goal promote` · `/goal done` (posts your brag) · `/goal drop`',
  'Admins: `/goal remove` takes a goal off the board.'
].join('\n');

module.exports = function whiteboard({ client, sheet, displayName, setSetting, isAdmin }) {
  const S = () => gl.readSettings(sheet.getRawSettings());
  const now = () => Date.now();
  const ephemeral = p => ({ ...p, flags: MessageFlags.Ephemeral, allowedMentions: NO_PINGS });
  const mine = id => sheet.getGoals().filter(g => g.playerId === String(id));
  const activeOf = id => mine(id).filter(g => g.status === 'active');
  const mainOf = id => activeOf(id).find(g => g.slot === 'main');
  const newId = () => 'G-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const notReady = "The goal whiteboard isn't switched on yet: an admin needs to update the sheet's Apps Script.";

  // Memory changes at once; the sheet write follows in the background (sheet.js keeps them in order).
  const save = (goal, log) => sheet.saveGoal(goal, log).then(res => {
    if (res && res.ok === false) console.error(`⚠️ Goal "${goal.title}" kept in memory, sheet write failed: ${res.error}`);
  });

  // Waiting "Are you sure?" questions: id -> { kind, userId, at, ... }. Lost on restart (then: run the command again).
  const pending = new Map();
  const CONFIRM_MINUTES = 15;
  function ask(kind, userId, data, question, yesLabel) {
    for (const [k, v] of pending) if (now() - v.at > CONFIRM_MINUTES * 60000) pending.delete(k);
    const id = Math.random().toString(36).slice(2, 10);
    pending.set(id, { kind, userId: String(userId), at: now(), ...data });
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`goal:yes:${id}`).setLabel(yesLabel).setStyle(kind === 'drop' ? ButtonStyle.Danger : ButtonStyle.Primary),
      new ButtonBuilder().setCustomId(`goal:cancel:${id}`).setLabel('Cancel').setStyle(ButtonStyle.Secondary));
    return { content: question, components: [row] };
  }

  /** An update, or an "is that number right?" question first when it looks like a typo. */
  async function updateOrAsk(userId, changes, via) {
    const goal = sheet.getGoals().find(g => g.id === changes[0].goalId);
    const odd = goal ? gl.suspicious(goal, changes) : [];
    if (odd.length) return ask('big', userId, { changes, via }, `⚠️ **${goal.title}**: ${odd.join(', ')}. That's a lot in one go. Is it right?`, 'Yes, save it');
    return apply(userId, changes, via);
  }

  // Goal changes run one at a time (a button press and a DM can't interleave).
  let chain = Promise.resolve();
  const queue = fn => { const run = chain.then(fn, fn); chain = run.catch(() => {}); return run; };

  // -------------------------------------------------------------------------
  // The pinned board
  // -------------------------------------------------------------------------
  let boardTimer = null;
  let lastBoard = '';
  function scheduleBoard() {
    clearTimeout(boardTimer);
    boardTimer = setTimeout(runBoard, 10 * 1000);
  }
  let boardRunning = false;
  async function runBoard() {
    if (boardRunning) return scheduleBoard(); // one at a time: try again shortly
    boardRunning = true;
    try { await refreshBoard(); } catch (err) { console.error(`⚠️ Whiteboard: ${err.message}`); } finally { boardRunning = false; }
  }

  async function refreshBoard() {
    const s = S();
    if (!s.boardChannelId || !sheet.goalsReady()) return;
    const texts = gl.boardMessages(sheet.getGoals(), now());
    const key = texts.join('\u0000') + '|' + s.boardMessageIds.join(',');
    if (key === lastBoard) return;
    const channel = await client.channels.fetch(s.boardChannelId).catch(() => null);
    if (!channel?.isTextBased()) { console.error(`⚠️ Whiteboard channel ${s.boardChannelId} can't be opened.`); return; }
    const ids = [];
    for (let i = 0; i < texts.length; i++) {
      const old = s.boardMessageIds[i] ? await channel.messages.fetch(s.boardMessageIds[i]).catch(() => null) : null;
      let msg = old && await old.edit({ content: texts[i], allowedMentions: NO_PINGS }).catch(() => null);
      if (!msg) {
        msg = await channel.send({ content: texts[i], allowedMentions: NO_PINGS }).catch(err => { console.error(`⚠️ Whiteboard post failed: ${err.message}`); return null; });
        if (!msg) return;
        if (i === 0) await msg.pin().catch(() => console.warn('⚠️ Whiteboard: no permission to pin (Manage Messages). Board works, it just isn\'t pinned.'));
      }
      ids.push(msg.id);
    }
    for (const extra of s.boardMessageIds.slice(texts.length)) {
      await channel.messages.fetch(extra).then(m => m.delete()).catch(() => {});
    }
    if (ids.join(',') !== s.boardMessageIds.join(',')) await setSetting('Whiteboard_Message_ID', ids.join(','));
    lastBoard = texts.join('\u0000') + '|' + ids.join(',');
  }

  // -------------------------------------------------------------------------
  // Progress updates (shared by /goal update and DMs)
  // -------------------------------------------------------------------------
  const undo = new Map(); // id -> { goalId, before, afterUpdatedAt, userId, at }

  async function announce(goal, result) {
    const s = S();
    if (goal.slot !== 'main' || !s.milestoneChannelId) return;
    const lines = [];
    for (const m of result.crossed) {
      lines.push(m === 50
        ? `🎯 <@${goal.playerId}> is halfway there: **${goal.title}** · ${gl.progressText(goal)} (${gl.percent(goal)}%)`
        : `🎯 <@${goal.playerId}> is ${m}% of the way: **${goal.title}** · ${gl.progressText(goal)} (${gl.percent(goal)}%)`);
    }
    for (const name of result.partsFinished) {
      const p = goal.parts.find(x => x.name === name);
      lines.push(`✅ <@${goal.playerId}> finished **${name}** (${gl.fmt(p.target)}/${gl.fmt(p.target)}) · ${goal.title}, ${gl.percent(goal)}% overall`);
    }
    if (!lines.length) return;
    const channel = await client.channels.fetch(s.milestoneChannelId).catch(() => null);
    await channel?.send({ content: lines.join('\n'), allowedMentions: NO_PINGS }).catch(err => console.error(`⚠️ Milestone post failed: ${err.message}`));
  }

  /** Applies parsed changes; returns a reply payload (content + Undo button). */
  async function apply(userId, changes, via) {
    const goal = sheet.getGoals().find(g => g.id === changes[0].goalId);
    if (!goal || goal.status !== 'active' || goal.playerId !== String(userId)) return { content: 'That goal is no longer active.' };
    const result = gl.applyChanges(goal, changes, now());
    save(result.goal, { action: 'update', detail: result.lines.join(', '), via });
    const undoId = Math.random().toString(36).slice(2, 10);
    undo.set(undoId, { goalId: goal.id, before: goal, afterUpdatedAt: result.goal.updatedAt, userId: String(userId), at: now() });
    for (const [k, v] of undo) if (now() - v.at > UNDO_MINUTES * 60000) undo.delete(k);
    await announce(result.goal, result);
    scheduleBoard();
    let content = `**${result.goal.title}** · ${result.lines.join(' · ')} · overall ${gl.percent(result.goal)}%`;
    if (gl.kindOf(result.goal) === 'counter') content = `**${result.goal.title}** · ${result.lines[0]} (${gl.percent(result.goal)}%)`;
    if (result.complete) content += '\n🏆 That\'s 100%! Use `/goal done` in the server to post your brag.';
    const row = new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`goal:undo:${undoId}`).setLabel('Undo').setStyle(ButtonStyle.Secondary));
    return { content, components: [row] };
  }

  // -------------------------------------------------------------------------
  // Slash command
  // -------------------------------------------------------------------------
  // No autocomplete on purpose: the event bots share this Discord app and answer every autocomplete with [].
  // Returns { goal } or { error } (the reply text).
  function pickGoal(i, { slot = null, userId = i.user.id } = {}) {
    const typed = String(i.options.getString('goal') || '').trim();
    const goals = activeOf(userId).filter(g => !slot || g.slot === slot);
    if (!typed && slot === 'upcoming') return { error: 'Name the upcoming goal (a word from it, or its number in `/goal view`).' };
    if (!typed) {
      const main = mainOf(userId);
      if (main) return { goal: main };
      return { error: userId === i.user.id ? "You don't have a main goal. Name the goal (a word from it), or set one with `/goal set`." : 'They have no main goal. Name the goal (a word from it).' };
    }
    const list = () => goals.length ? ' Yours: ' + goals.map(g => `**${g.title}**`).join(', ') + '.' : '';
    if (/^\d{1,2}$/.test(typed)) { // a number = position in the upcoming list (/goal view)
      const up = gl.upcoming(goals);
      const g = up[Number(typed) - 1];
      return g ? { goal: g } : { error: `You have no upcoming goal number ${typed}.${list()}` };
    }
    const low = typed.toLowerCase();
    const exact = goals.filter(g => g.title.toLowerCase() === low);
    const hits = exact.length ? exact : goals.filter(g => g.title.toLowerCase().includes(low));
    if (hits.length === 1) return { goal: hits[0] };
    if (!hits.length) return { error: `None of your ${slot === 'upcoming' ? 'upcoming ' : ''}goals has "${typed}" in its name.${list()}` };
    return { error: `"${typed}" fits more than one goal: ${hits.map(g => `**${g.title}**`).join(', ')}. Type more of the name.` };
  }

  async function create(i, slot) {
    const s = S();
    const name = await displayName(i.guild, i.user);
    const up = gl.upcoming(mine(i.user.id));
    const main = mainOf(i.user.id);
    if (slot === 'upcoming' && up.length >= s.maxUpcoming) {
      return i.reply(ephemeral({ content: s.maxUpcoming ? `You already have ${s.maxUpcoming} upcoming goals. Finish, drop or promote one first.` : 'Upcoming goals are switched off.' }));
    }
    if (slot === 'main' && main && up.length >= s.maxUpcoming) {
      return i.reply(ephemeral({ content: `You already have a main goal (**${main.title}**) and your upcoming list is full. Use \`/goal done\`, \`/goal drop\` or \`/goal promote\` first.` }));
    }
    const { goal, error } = gl.newGoal({
      id: newId(), playerId: i.user.id, player: name, slot,
      title: i.options.getString('name'), target: i.options.getInteger('target'), partsText: i.options.getString('subgoals'), now: now()
    });
    if (error) return i.reply(ephemeral({ content: `❌ ${error}` }));
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    let moved = '';
    if (slot === 'main' && main) {
      save({ ...main, slot: 'upcoming', createdAt: now() }, { action: 'move', detail: 'main → upcoming (new main goal set)', via: 'command' });
      moved = `\nYour old main goal **${main.title}** is now an upcoming goal (progress kept).`;
    }
    save(goal, { action: slot === 'main' ? 'set' : 'add', detail: gl.summary(goal), via: 'command' });
    if (slot === 'main') scheduleBoard();
    const how = gl.kindOf(goal) === 'parts'
      ? `Update it with \`/goal update\` or DM me, e.g. "+20 ${goal.parts[0].name.toLowerCase()}".`
      : gl.kindOf(goal) === 'counter' ? 'Update it with `/goal update` or DM me, e.g. "+20" or "=200".' : 'When you get it, use `/goal done`.';
    return i.editReply({ content: `✅ ${slot === 'main' ? 'Main goal set (on the whiteboard)' : 'Upcoming goal added'}: **${goal.title}**${gl.kindOf(goal) === 'yesno' ? '' : ` · ${gl.progressText(goal)}`}\n${how}${moved}`, allowedMentions: NO_PINGS });
  }

  async function handleCommand(i) {
    const sub = i.options.getSubcommand();
    if (sub === 'help') return i.reply(ephemeral({ content: HELP }));
    if (!sheet.goalsReady()) return i.reply(ephemeral({ content: notReady }));

    if (sub === 'set') return queue(() => create(i, 'main'));
    if (sub === 'add') return queue(() => create(i, 'upcoming'));

    if (sub === 'view') {
      const user = i.options.getUser('player') || i.user;
      const name = await displayName(i.guild, user);
      return i.reply(ephemeral({ content: gl.viewText(name, mine(user.id), now()) }));
    }

    if (sub === 'update') return queue(async () => {
      const { goal, error } = pickGoal(i);
      if (error) return i.reply(ephemeral({ content: error }));
      const parsed = gl.parseCommandUpdate(i.options.getString('progress'), goal);
      if (parsed.ask) return i.reply(ephemeral({ content: parsed.ask }));
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      return i.editReply({ ...(await updateOrAsk(i.user.id, parsed.changes, 'command')), allowedMentions: NO_PINGS });
    });

    if (sub === 'promote') return queue(async () => {
      const { goal, error } = pickGoal(i, { slot: 'upcoming' });
      if (error) return i.reply(ephemeral({ content: error }));
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      return i.editReply({ content: await promote(i.user.id, goal, 'command'), allowedMentions: NO_PINGS });
    });

    if (sub === 'drop') return queue(async () => {
      const { goal, error } = pickGoal(i);
      if (error) return i.reply(ephemeral({ content: error }));
      return i.reply(ephemeral(ask('drop', i.user.id, { goalId: goal.id },
        `Drop **${goal.title}**${gl.kindOf(goal) === 'yesno' ? '' : ` (${gl.progressText(goal)})`}? It leaves the board and can't be brought back.`, 'Yes, drop it')));
    });

    if (sub === 'done') return queue(async () => {
      const { goal, error } = pickGoal(i);
      if (error) return i.reply(ephemeral({ content: error }));
      const shot = i.options.getAttachment('screenshot');
      const where = S().bragChannelId ? ` and post your brag in <#${S().bragChannelId}>` : '';
      return i.reply(ephemeral(ask('done', i.user.id, { goalId: goal.id, comment: i.options.getString('comment') || '', shot: shot ? { url: shot.url, name: shot.name } : null },
        `Finish **${goal.title}**${where}? This can't be undone.`, "Yes, I'm done")));
    });

    if (sub === 'remove') return queue(async () => {
      if (!(await isAdmin(i.guild, i.user.id))) return i.reply(ephemeral({ content: 'Only admins can remove goals.' }));
      const user = i.options.getUser('player');
      const { goal, error } = pickGoal(i, { userId: user.id });
      if (error) return i.reply(ephemeral({ content: error }));
      const by = await displayName(i.guild, i.user);
      const reason = i.options.getString('reason');
      save({ ...goal, status: 'dropped', updatedAt: now() }, { action: 'remove', detail: `removed by ${by}: ${reason}`, via: 'command' });
      if (goal.slot === 'main') scheduleBoard();
      console.log(`🧹 ${by} removed goal "${goal.title}" of ${goal.player}: ${reason}`);
      return i.reply(ephemeral({ content: `Removed **${goal.title}** (${goal.player}). Saved in the Goal Log with your reason. They are not told: let them know if needed.` }));
    });
  }

  /** Marks a goal done and posts the brag. Returns the reply payload. */
  async function finish(userId, p) {
    const goal = activeOf(userId).find(g => g.id === p.goalId);
    if (!goal) return { content: 'That goal is no longer active.', components: [] };
    const t = now();
    const finished = { ...goal, status: 'done', doneAt: t, updatedAt: t, comment: gl.safe(p.comment).slice(0, 200),
      progress: gl.kindOf(goal) === 'counter' ? Math.max(goal.progress, goal.target) : goal.progress,
      parts: goal.parts.map(x => ({ ...x, progress: Math.max(x.progress, x.target) })) };
    save(finished, { action: 'done', detail: gl.bragLine(finished, t), via: 'command' });
    if (goal.slot === 'main') scheduleBoard();

    const s = S();
    let where = '';
    if (s.bragChannelId) {
      const channel = await client.channels.fetch(s.bragChannelId).catch(() => null);
      const lines = [`🏆 **GOAL COMPLETE** · <@${userId}>`, gl.bragLine(finished, t)];
      if (finished.comment) lines.push(`"${finished.comment}"`);
      const sent = await channel?.send({ content: lines.join('\n'), allowedMentions: NO_PINGS,
        files: p.shot ? [{ attachment: p.shot.url, name: p.shot.name }] : [] }).catch(err => { console.error(`⚠️ Brag post failed: ${err.message}`); return null; });
      if (sent) where = ` Posted in <#${s.bragChannelId}>.`;
    }
    const next = goal.slot === 'main' ? gl.upcoming(mine(userId))[0] : null;
    const content = `🏆 Congrats! **${goal.title}** is done.${where}` + (next ? `\n\nMake **${next.title}** your new main goal?` : '');
    const components = next ? [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`goal:promote:${next.id}`).setLabel('Promote').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId('goal:no').setLabel('Not now').setStyle(ButtonStyle.Secondary))] : [];
    return { content, components };
  }

  async function promote(userId, goal, via) {
    const main = mainOf(userId);
    if (main && main.id !== goal.id) save({ ...main, slot: 'upcoming', createdAt: now() }, { action: 'move', detail: 'main → upcoming (swapped)', via });
    save({ ...goal, slot: 'main', updatedAt: now() }, { action: 'promote', detail: gl.summary(goal), via });
    scheduleBoard();
    return `⬆️ **${goal.title}** is your main goal now (on the whiteboard).` + (main && main.id !== goal.id ? ` **${main.title}** moved to upcoming.` : '');
  }

  async function handleComponent(i) {
    const [, action, id] = i.customId.split(':');
    if (action === 'no') return i.update({ content: i.message.content.replace(/\n\nMake .*$/s, ''), components: [] });
    if (action === 'yes' || action === 'cancel') return queue(async () => {
      const p = pending.get(id);
      if (!p) return i.update({ content: 'This question has expired (or the bot restarted). Run the command again.', components: [] });
      if (p.userId !== i.user.id) return i.reply(ephemeral({ content: 'That button is not for you.' }));
      pending.delete(id);
      if (action === 'cancel') return i.update({ content: 'Cancelled. Nothing changed.', components: [] });
      if (p.kind === 'big') return i.update({ ...(await apply(i.user.id, p.changes, p.via)), allowedMentions: NO_PINGS });
      if (p.kind === 'done') {
        await i.deferUpdate();
        return i.editReply({ ...(await finish(i.user.id, p)), allowedMentions: NO_PINGS });
      }
      if (p.kind === 'drop') {
        const goal = activeOf(i.user.id).find(g => g.id === p.goalId);
        if (!goal) return i.update({ content: 'That goal is no longer active.', components: [] });
        save({ ...goal, status: 'dropped', updatedAt: now() }, { action: 'drop', detail: gl.summary(goal), via: 'button' });
        if (goal.slot === 'main') scheduleBoard();
        const next = gl.upcoming(mine(i.user.id))[0];
        return i.update({ content: `Dropped **${goal.title}**.` + (goal.slot === 'main' && next ? ` Make **${next.title}** your main goal with \`/goal promote\`.` : ''), components: [], allowedMentions: NO_PINGS });
      }
    });
    if (action === 'promote') return queue(async () => {
      const goal = activeOf(i.user.id).find(g => g.id === id && g.slot === 'upcoming');
      if (!goal) return i.update({ content: 'That goal is no longer upcoming.', components: [] });
      return i.update({ content: await promote(i.user.id, goal, 'button'), components: [], allowedMentions: NO_PINGS });
    });
    if (action === 'undo') return queue(async () => {
      const u = undo.get(id);
      if (!u) return i.update({ content: i.message.content + `\n(Undo is no longer possible: it lasts ${UNDO_MINUTES} minutes and is lost when the bot restarts. Fix it with "=" and your real total.)`, components: [] });
      if (u.userId !== i.user.id) return i.reply(ephemeral({ content: 'That is not your update.' }));
      const current = sheet.getGoals().find(g => g.id === u.goalId);
      if (!current || current.updatedAt !== u.afterUpdatedAt) {
        undo.delete(id);
        return i.update({ content: i.message.content + '\n(Not undone: the goal changed since. Fix it with "=" and your real total.)', components: [] });
      }
      undo.delete(id);
      save({ ...u.before, milestones: current.milestones, updatedAt: now() }, { action: 'undo', detail: `back to ${gl.summary(u.before)}`, via: 'button' });
      scheduleBoard();
      return i.update({ content: `~~${i.message.content}~~\n↩️ Undone · ${gl.summary(u.before)}`, components: [], allowedMentions: NO_PINGS });
    });
  }

  // -------------------------------------------------------------------------
  // DMs: "+20 master caskets", "200 total master"
  // -------------------------------------------------------------------------
  async function handleDM(message) {
    if (message.author.bot || message.channel.type !== ChannelType.DM) return;
    const text = String(message.content || '').trim();
    if (!text) return;
    const send = payload => message.reply({ ...payload, allowedMentions: NO_PINGS }).catch(err => console.error(`⚠️ DM reply failed: ${err.message}`));
    if (/^(help|\?|commands?|how)\b/i.test(text)) return send({ content: HELP });
    if (!sheet.goalsReady()) return send({ content: notReady });
    return queue(async () => {
      const parsed = gl.parseUpdate(text, activeOf(message.author.id));
      if (parsed.ask) return send({ content: parsed.ask + '\n(Type `help` for examples.)' });
      return send(await updateOrAsk(message.author.id, parsed.changes, 'dm'));
    });
  }

  const enabled = () => S().enabled;
  const off = i => i.reply(ephemeral({ content: 'The goal whiteboard is switched off for now.' }));
  return {
    command, enabled,
    handleCommand: i => enabled() ? handleCommand(i) : off(i),
    handleComponent: i => enabled() ? handleComponent(i) : off(i),
    handleDM: m => enabled() ? handleDM(m) : undefined, // off: DMs are ignored, no reply
    refreshBoard: () => enabled() ? runBoard() : undefined
  };
};
