const assert = require('node:assert/strict');
const c = require('../caps-status');
const caps = require('../caps');
const st = require('../caps-streaks');
const cards = require('../caps-card');
const textOf = p => JSON.stringify(p.components.map(x => x.toJSON()));

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; } catch (err) { console.error(`✗ ${name}`); throw err; }
};
const H = 3600 * 1000;
const row = (name, r, t, a, m) => ({ name, r, t, a, m });
const span = { from: Date.UTC(2026, 11, 25, 21, 57), to: Date.UTC(2027, 0, 1, 21, 57) };
const lastSpan = { from: span.from - 7 * 24 * H, to: span.from };
const NOW = Date.UTC(2026, 11, 26, 13); // Saturday
const rows = [row('Auto', true, false, null, false), row('Shot', false, false, null, true), row('TrackerOnly', false, true, true, false)];

/** Fake Discord + sheet. */
function setup(raw) {
  const msgs = new Map(); let n = 0; const log = { sent: 0, edits: 0 }; const ctl = { fetchError: null }; const dms = [];
  const channel = {
    messages: { fetch: async id => { if (ctl.fetchError) throw ctl.fetchError; const m = msgs.get(id); if (!m) throw Object.assign(new Error('Unknown Message'), { code: 10008 }); return m; } },
    send: async p => { const m = { id: `m${++n}`, p, edit: async q => { m.p = q; log.edits++; } }; msgs.set(m.id, m); log.sent++; return m; }
  };
  const sheet = { getRawSettings: () => raw, isAvailable: () => true, setSetting: async (k, v) => { raw[k] = v; return { ok: true }; }, saveCapWeek: async () => ({ ok: true }) };
  const users = { fetch: async id => ({ send: async p => { if (id === '66666') throw new Error('closed'); dms.push([id, p.content]); } }) };
  return { msgs, log, ctl, sheet, dms, client: { channels: { fetch: async () => channel }, users, on() {} } };
}
const interaction = (extra = {}) => ({ user: { id: '55555', tag: 'x' }, member: { roles: [] }, isButton: () => false, isChatInputCommand: () => false, isModalSubmit: () => false, replies: [], async reply(p) { this.replies.push(p.content); }, async deferReply() {}, async editReply(p) { this.replies.push(p.content); return p; }, ...extra });

(async () => {
  await test('settings: off by default; reminder time in UTC', () => {
    assert.equal(c.enabled({}), false);
    assert.deepEqual(c.readStatusSettings({ Cap_Owner_IDs: '11111, 22222' }).ownerIds, ['11111', '22222']);
    assert.deepEqual(c.parseTime('sunday 9:30 UTC'), { day: 0, hour: 9, minute: 30 });
    assert.deepEqual(c.parseTime(''), { day: 6, hour: 12, minute: 0 });
    assert.equal(c.parseTime('Someday 25:00'), null);
  });

  await test('list: RSClanTrack + screenshots only, other sources never count, nobody twice', () => {
    assert.deepEqual(c.boardNames(rows), [{ name: 'Auto', shot: false, added: false }, { name: 'Shot', shot: true, added: false }]);
    assert.deepEqual(c.boardNames([row('Diodegro', true, false, null, false), row('Dio | diodegro', false, false, null, true)]).length, 1);
    const live = c.statusEmbed({ span, rows, final: false }, '99999', { now: NOW }).description;
    assert.match(live, /2 capped so far/); assert.match(live, /<#99999>/); assert.match(live, /2\. Shot 📷/);
    assert.match(c.statusEmbed({ span, rows, final: false }, '9', { now: span.to + 1 }).description, /just ended/);
    assert.match(c.statusEmbed({ span, rows, final: true }, '9', { winners: ['Auto'] }).description, /Raffle winner: \*\*Auto/);
    const big = Array.from({ length: 450 }, (_, i) => row(`Player number ${i}`, true, true, true, false));
    assert.ok(c.statusEmbed({ span, rows: big, final: false }, '9', { now: NOW }).description.length <= 4096);
  });

  await test('board: posts three messages once, then only edits; survives restarts and temporary errors', async () => {
    const raw = { Cap_Status_Channel_ID: '77777' };
    const x = setup(raw);
    let live = { span, rows: rows.slice(0, 1), final: false };
    const opts = { client: x.client, sheet: x.sheet, now: () => NOW, weeks: () => ({ live, last: { span: lastSpan, rows, final: true }, readAt: NOW }) };
    const b1 = c.start(opts);
    await b1.run(); await b1.run();
    assert.deepEqual(x.log, { sent: 3, edits: 0 });
    live = { span, rows, final: false };
    await b1.run();
    assert.deepEqual(x.log, { sent: 3, edits: 1 });
    const b2 = c.start(opts); // restart
    x.ctl.fetchError = new Error('Discord is down');
    await b2.run();
    x.ctl.fetchError = null;
    await b2.run();
    assert.equal(x.log.sent, 3);
    x.msgs.delete(JSON.parse(raw.Cap_Status_Messages).live);
    await c.start(opts).run();
    assert.equal(x.log.sent, 4);
  });

  await test('board order: last week, needs, this week; older boards are swapped without reposting', async () => {
    const raw = { Cap_Status_Channel_ID: '77777' };
    const x = setup(raw);
    const opts = { client: x.client, sheet: x.sheet, now: () => NOW, weeks: () => ({ live: { span, rows, final: false }, last: { span: lastSpan, rows, final: true }, readAt: NOW }) };
    const seen = () => [...x.msgs.values()].map(m => (/Last week/.test(textOf(m.p)) ? 'last' : /This week/.test(textOf(m.p)) ? 'live' : 'needs'));
    await c.start(opts).run();
    assert.deepEqual(seen(), ['last', 'needs', 'live']);
    raw.Cap_Status_Messages = JSON.stringify({ channelId: '77777', needs: 'm1', last: 'm2', live: 'm3' }); // the first version's order
    await c.start(opts).run();
    assert.deepEqual([seen(), x.log.sent], [['last', 'needs', 'live'], 3]);
    assert.deepEqual(JSON.parse(raw.Cap_Status_Messages), { channelId: '77777', needs: 'm2', last: 'm1', live: 'm3' });
    assert.deepEqual(c.inOrder({ needs: '99', live: '100' }), { needs: '99', live: '100' });
  });

  await test('off: nothing posted, no DMs, the raffle keeps its own list', async () => {
    const x = setup({ Cap_Reminder_IDs: '55555' });
    const b = c.start({ client: x.client, sheet: x.sheet, now: () => NOW, weeks: () => ({ live: { span, rows, final: false }, last: null }) });
    await b.run();
    assert.deepEqual([x.log.sent, x.dms.length, b.listFor({ start: span.from })], [0, 0, undefined]);
  });

  await test('/citadel: owner or admins only; empty = the general message', async () => {
    assert.equal(c.command.default_member_permissions, caps.command.default_member_permissions);
    const raw = { Cap_Status_Channel_ID: '77777', Cap_Owner_IDs: '88888' };
    const x = setup(raw);
    const b = c.start({ client: x.client, sheet: x.sheet, now: () => NOW, weeks: () => ({ live: { span, rows, final: false }, last: null }) });
    await b.run();
    const needs = () => textOf([...x.msgs.values()][0].p);
    assert.match(needs(), /any resource/);
    const form = (text, open = []) => ({ customId: c.MODAL_ID, isModalSubmit: () => true, fields: { getTextInputValue: () => text, getStringSelectValues: () => open } });
    const no = interaction(form('x'));
    assert.equal(await b.handle(no), true);
    assert.match(no.replies[0], /Only the citadel owner/);
    await b.handle(interaction({ ...form(' 5000 stone '), member: { roles: ['88888'] } }));
    assert.match(needs(), /5000 stone/);
    let modal = null;
    await b.handle(interaction({ commandName: 'citadel', isChatInputCommand: () => true, user: { id: '88888' }, showModal: async m => { modal = m.toJSON(); } }));
    assert.equal(modal.components[1].component.value, '5000 stone');
    assert.equal(modal.components[0].component.options.length, 10);
    await b.handle(interaction({ ...form('', ['stone', 'timber', 'junk']), user: { id: '88888' } }));
    assert.match(needs(), /Open this week:\*\* Timber, Stone/); assert.doesNotMatch(needs(), /any resource/);
    await b.handle(interaction({ commandName: 'citadel', isChatInputCommand: () => true, user: { id: '88888' }, showModal: async m => { modal = m.toJSON(); } }));
    assert.deepEqual(modal.components[0].component.options.filter(o => o.default).map(o => o.value), ['timber', 'stone']);
    const all = require('../caps-resources').RESOURCES.map(q => q.id);
    assert.deepEqual(c.needsView({ text: '', open: all, at: 1 }).card.open, []); // all = any
    await require('../caps-resources').ready; assert.equal(require('../caps-resources').icons.size, 10);
    await b.handle(interaction({ ...form(''), user: { id: '88888' } }));
    assert.match(needs(), /any resource/);
    assert.equal(await b.handle(interaction()), false);
  });

  await test('weekly DM: once per week at the set time, also after a restart; one closed DM does not stop the rest', async () => {
    const raw = { Cap_Status_Channel_ID: '77777', Cap_Reminder_IDs: '66666, 55555' };
    const x = setup(raw);
    let t = NOW - 2 * H; // Saturday 11:00: too early
    const opts = { client: x.client, sheet: x.sheet, now: () => t, raffle: () => null, weeks: () => ({ live: { span, rows, final: false }, last: { span: lastSpan, rows, final: true }, readAt: t }) };
    const b = c.start(opts);
    await b.run(); assert.equal(x.dms.length, 0);
    t = NOW; await b.run(); await b.run(); await c.start(opts).run();
    assert.equal(x.dms.length, 1);
    assert.match(x.dms[0][1], /\*\*2\*\* cappers/); assert.match(x.dms[0][1], /not drawn yet/);
    t = NOW + 7 * 24 * H; await b.run();
    assert.equal(x.dms.length, 2);
    assert.match(x.dms[1][1], /not registered the reset/);
    assert.equal(c.reminderDue(NOW + 3 * 24 * H, c.parseTime(''), ''), null);
  });

  await test('raffle: draws from the board list, refuses while last week is not final', async () => {
    const start = lastSpan.from;
    const raw = { Cap_Status_Channel_ID: '77777', Cap_Log_Channel_ID: '99999', Cap_Last_Week: JSON.stringify({ v: 2, start, end: lastSpan.to, names: ['Shot'], messageId: 'f1', winners: [] }) };
    const x = setup(raw);
    let final = false;
    const lastRows = [row('Auto', true, false, null, false), row('TrackerOnly', false, true, true, false)];
    const b = c.start({ client: x.client, sheet: x.sheet, now: () => NOW, weeks: () => ({ live: null, last: { span: lastSpan, rows: lastRows, final }, readAt: NOW }) });
    const f = caps.start({ client: x.client, sheet: x.sheet, isAdmin: async () => true, board: w => b.listFor(w) });
    const click = () => interaction({ isButton: () => true, customId: 'caps:draw', message: { id: 'f1' }, memberPermissions: { has: () => true } });
    const early = click(); await f.handle(early);
    assert.match(early.replies[0], /not final yet/);
    assert.deepEqual(JSON.parse(raw.Cap_Last_Week).winners, []);
    const copy = id => interaction({ isButton: () => true, customId: 'caps:copy', message: { id }, memberPermissions: { has: () => true } });
    const c1 = copy('f1'); await f.handle(c1); assert.match(c1.replies[0], /Auto/); assert.doesNotMatch(c1.replies[0], /TrackerOnly/);
    const unread = c.start({ client: x.client, sheet: x.sheet, now: () => NOW, weeks: () => ({ live: null, last: null }) });
    const f2 = caps.start({ client: x.client, sheet: x.sheet, isAdmin: async () => true, board: w => unread.listFor(w) });
    const c2 = copy('f1'); await f2.handle(c2); assert.match(c2.replies[0], /not been read/); // never the 👍-only list
    final = true;
    await f.handle(click());
    assert.deepEqual(JSON.parse(raw.Cap_Last_Week).winners, ['Auto']); // the only RSClanTrack name
  });

  await test('streaks: weeks in a row, late screenshots, misses, gaps and nicknames', () => {
    const W = 7 * 24 * H, w = (i, names) => ({ from: span.to + i * W, names });
    let s = st.update(null, w(0, ['Ann', 'Bob']));
    s = st.update(s, w(0, ['Ann', 'Bob', 'Late'])); // approved after the reset
    assert.deepEqual(st.after(s), { Ann: 1, Bob: 1, Late: 1 });
    s = st.update(st.read(JSON.stringify(s)), w(1, ['ann', 'x | Late']));
    s = st.update(s, w(1, ['ann', 'x | Late'])); // same week again: not counted twice
    assert.deepEqual(st.after(s), { ann: 2, 'x | Late': 2 }); // Bob missed a week
    assert.deepEqual(st.atRisk(s, ['Ann']), [{ name: 'x | Late', streak: 2 }]);
    s = st.update(s, w(4, ['Ann', 'Bob'])); // bot was off for two weeks
    assert.deepEqual(st.after(s), { Ann: 3, Bob: 1 });
    assert.equal(st.update(s, w(2, ['Bob'])), s); // an older week changes nothing
    assert.equal(st.read('junk'), null);
    assert.deepEqual([st.counts(span.from), st.counts(span.to), st.counts(span.to - 24 * H)], [false, true, true]);
    assert.match(JSON.stringify(c.weekView({ span, rows, final: false }, '9', { now: NOW }).card.facts), /first reset of 2027/);
  });

  await test('streaks: saved while the board is off, once per change; shown on the board', async () => {
    const raw = {}; const x = setup(raw); let saves = 0;
    const set = x.sheet.setSetting; x.sheet.setSetting = async (k, v) => { if (k === 'Cap_Streaks') saves++; return set(k, v); };
    const W = 7 * 24 * H, at = (i, final) => ({ span: { from: span.from + i * W, to: span.to + i * W }, rows, final });
    let wk = { live: at(0, false), last: at(-1, true), readAt: NOW };
    const b = c.start({ client: x.client, sheet: x.sheet, now: () => NOW, weeks: () => wk });
    await b.run();
    assert.equal(raw.Cap_Streaks, undefined); // December 2026 never counts
    wk = { live: at(1, false), last: at(0, true), readAt: NOW };
    await b.run();
    assert.equal(raw.Cap_Streaks, undefined);
    wk = { live: at(2, false), last: at(1, true), readAt: NOW };
    await b.run(); await b.run();
    assert.deepEqual([x.log.sent, saves], [0, 1]);
    assert.deepEqual(st.after(st.read(raw.Cap_Streaks)), { Auto: 1, Shot: 1 });
    raw.Cap_Status_Channel_ID = '77777';
    await b.run();
    const [last, , live] = [...x.msgs.values()].map(m => textOf(m.p));
    assert.match(live, /Auto \(2 weeks in a row\)/); assert.doesNotMatch(last, /weeks in a row\)/);
  });

  await test('cards: valid pictures, landscape, all names shown or counted; text when drawing fails', () => {
    for (const n of [0, 1, 18, 19, 300]) {
      const many = Array.from({ length: n }, (_, i) => row(`Player ${i}`, true, true, true, false));
      const view = c.weekView({ span, rows: many, final: false }, '99999', { now: NOW });
      const p = c.viewPayload(view, '12345');
      for (const f of p.files) { assert.equal(f.attachment.toString('latin1', 1, 4), 'PNG'); assert.ok(f.attachment.readUInt32BE(20) < f.attachment.readUInt32BE(16)); }
      const { pages, more } = cards.paginate(view.card.names);
      assert.equal(pages.flat().length + more, n); assert.equal(p.files.length, pages.length);
      if (more) assert.match(view.text, new RegExp(`${more} more`));
      const text = textOf(p);
      assert.match(text, /channels\/12345\/99999/);
      assert.match(view.card.title, /capped( so far)?\*$/); assert.match(view.card.foot, /^\* .*automatically or submitted by screenshot/);
      const broken = c.viewPayload(view, '12345', { listCards() { throw new Error('no canvas'); } });
      assert.equal(broken.files.length, 0);
      if (n) assert.match(textOf(broken), /Player 0/);
    }
  });

  await test('entries: never read from the board channel; last week is re-read once after the channel is corrected', async () => {
    const lw = { v: 2, start: lastSpan.from, end: lastSpan.to, names: ['Kept'], messageId: '', winners: ['Kept'] };
    const raw = { Cap_Status_Channel_ID: '77777', Cap_Log_Channel_ID: '77777', Cap_Last_Week: JSON.stringify(lw) };
    const x = setup(raw);
    const f = caps.start({ client: x.client, sheet: x.sheet, isAdmin: async () => true });
    assert.match(await f.run(), /same channel/);
    assert.deepEqual(JSON.parse(raw.Cap_Last_Week), lw);
    assert.equal(caps.readLastWeek(JSON.stringify({ ...lw, channelId: '9' })).channelId, '9');
  });

  await test('/caps add and remove: admins only, both weeks, no doubles, locked after the draw, survives a restart', async () => {
    const raw = { Cap_Status_Channel_ID: '77777', Cap_Log_Channel_ID: '99999',
      Cap_Week_State: JSON.stringify({ v: 2, start: span.from, names: [], messageId: 'f2' }),
      Cap_Last_Week: JSON.stringify({ v: 2, start: lastSpan.from, end: lastSpan.to, names: [], messageId: 'f1', winners: [] }) };
    const x = setup(raw);
    let liveRows = rows;
    const mk = () => c.start({ client: x.client, sheet: x.sheet, now: () => NOW, weeks: () => ({ live: { span, rows: liveRows, final: false }, last: { span: lastSpan, rows: [], final: true }, readAt: NOW }) });
    let b = mk();
    const f = caps.start({ client: x.client, sheet: x.sheet, isAdmin: async () => true, board: w => b.listFor(w), edit: o => b.editList(o) });
    const cmd = async (sub, player, week, admin = true) => {
      const i = interaction({ commandName: 'caps', isChatInputCommand: () => true, memberPermissions: { has: () => admin }, options: { getSubcommand: () => sub, getString: k => ({ player, week })[k] } });
      await f.handle(i); return i.replies.at(-1);
    };
    const names = w => b.listFor({ start: w.from }).names;
    assert.match(await cmd('add', 'New One', 'this', false), /Only admins/);
    assert.match(await cmd('add', ' New  One ', 'this'), /Added \*\*New One\*\*/);
    assert.match(await cmd('add', 'new_one', 'this'), /already on the list/);
    assert.match(await cmd('add', 'auto', 'this'), /already on the list/);
    assert.match(await cmd('add', '<@123>', 'this'), /not a RuneScape name/);
    assert.deepEqual([names(span), names(lastSpan)], [['Auto', 'Shot', 'New One'], []]);
    assert.match(textOf([...x.msgs.values()][2].p), /added by an admin/);
    b = mk(); // restart
    assert.deepEqual(names(span), ['Auto', 'Shot', 'New One']);
    assert.match(await cmd('remove', 'Auto', 'this'), /can't be removed/);
    assert.match(await cmd('remove', 'NEW ONE', 'this'), /Removed/);
    assert.deepEqual(names(span), ['Auto', 'Shot']);
    assert.equal(JSON.parse(raw.Cap_Added).length, 2); // the record keeps both, with who did it
    assert.equal(JSON.parse(raw.Cap_Added)[0].by, '55555');
    await cmd('add', 'Later', 'this');
    liveRows = [...rows, row('Later', true, false, null, false)]; // RSClanTrack caught up: once, without the mark
    assert.deepEqual(c.boardNames(c.withAdded({ span, rows: liveRows }, c.readAdded(raw.Cap_Added)).rows).filter(n => n.name === 'Later'), [{ name: 'Later', shot: false, added: false }]);
    const save = x.sheet.setSetting; x.sheet.setSetting = async () => ({ ok: false });
    assert.match(await cmd('add', 'Unsaved', 'last'), /nothing was changed/);
    x.sheet.setSetting = save;
    assert.deepEqual(names(lastSpan), []);
    await cmd('add', 'Winner', 'last');
    assert.match(await cmd('draw', null, null), /Winner/); // the raffle draws from the added names too
    assert.match(await cmd('add', 'Too Late', 'last'), /locked/);
    assert.match(await cmd('remove', 'Winner', 'last'), /locked/);
    assert.deepEqual(names(lastSpan), ['Winner']);
  });

  await test('Cap Log: every add and remove once, with the admin; waits while the sheet script is old', async () => {
    const raw = { Cap_Status_Channel_ID: '77777' };
    const x = setup(raw);
    // The real capLog_ of the sheet script, with an array as its tab.
    const gs = require('fs').readFileSync(require('path').join(__dirname, '../gas/Code.gs'), 'utf8');
    const tab = [];
    const capLog = new Function('TABS', 'readTab_', 'appendObj_', `${gs.match(/function capLog_[\s\S]*?\n}\n/)[0]} return capLog_;`)({}, () => tab, (_, r) => tab.push(r));
    let old = true;
    x.sheet.saveCapLog = async rows => (old ? { ok: false, error: 'unknown action capLog' } : capLog(rows));
    let t = NOW;
    const mk = () => c.start({ client: x.client, sheet: x.sheet, now: () => t, weeks: () => ({ live: { span, rows, final: false }, last: null, readAt: t }) });
    const b = mk();
    assert.match(await b.editList({ from: span.from, name: 'Newbie', by: '5', who: '=Dio' }), /Added/);
    t += 1000; await b.editList({ from: span.from, name: 'Newbie', by: '6', who: 'Other', remove: true });
    assert.equal(tab.length, 0);
    old = false;
    await b.run(); await b.run(); await mk().run(); // also after a restart: no doubles
    assert.deepEqual(tab.map(r => [r.action, r.player, r.admin, r.adminId, r.week]), [['added', 'Newbie', 'Dio', '5', span.from], ['removed', 'Newbie', 'Other', '6', span.from]]);
  });

  await test('streak freeze: kept without +1, one per missed week, bought in time, given back after a late screenshot', async () => {
    const W = 7 * 24 * H, w = (i, names) => ({ from: span.to + i * W, to: span.to + (i + 1) * W, names });
    const buy = (id, i, names) => ({ id, time: span.to + i * W + H, playerId: '5', names });
    const go = (weeks, fz) => weeks.reduce((s, n, i) => st.update(st.read(JSON.stringify(s)), w(i, n), fz), null);
    const two = [['Ann'], ['Ann']];
    assert.deepEqual(st.after(go([...two, []], [buy('P1', 2, ['x | Ann'])])), { Ann: 2 }); // frozen: not 3, not lost
    assert.deepEqual(st.after(go([...two, [], ['Ann']], [buy('P1', 0, ['Ann'])])), { Ann: 3 }); // and it goes on
    assert.deepEqual(st.after(go([...two, [], []], [buy('P1', 0, ['Ann'])])), {}); // one freeze = one week
    assert.deepEqual(st.after(go([...two, [], []], [buy('P1', 0, ['Ann']), buy('P2', 0, ['Ann'])])), { Ann: 2 });
    assert.deepEqual(st.after(go([...two, []], [buy('P1', 3, ['Ann'])])), {}); // bought after the reset: too late
    assert.deepEqual(st.after(go([...two, []], [buy('P1', 0, ['Bob'])])), {}); // someone else's
    assert.deepEqual(st.after(go([['Ann'], []], [buy('P1', 0, ['Ann'])])), {}); // no streak yet: freeze not spent
    const late = st.update(go([...two, []], [buy('P1', 0, ['Ann'])]), w(2, ['Ann']), [buy('P1', 0, ['Ann'])]);
    assert.deepEqual([st.after(late), late.frozen, late.used], [{ Ann: 3 }, [], []]);

    const raw = { Cap_Status_Channel_ID: '77777', Cap_Streaks: JSON.stringify(go(two, [])) };
    const x = setup(raw);
    const at = (i, final, names) => ({ span: { from: span.to + i * W, to: span.to + (i + 1) * W }, rows: names.map(n => row(n, true, false, null, false)), final });
    const b = c.start({ client: x.client, sheet: x.sheet, now: () => span.to + 3 * W + H, freezes: () => [buy('P1', 0, ['Ann']), buy('P2', 3, ['Ann'])],
      weeks: () => ({ live: at(3, false, ['Zed']), last: at(2, true, ['Zed']), readAt: span.to + 3 * W + H }) });
    await b.run();
    assert.deepEqual(b.streakOf({ id: '5', names: ['Ann'] }), { name: 'Ann', streak: 2, freezes: 1 });
    assert.equal(b.streakOf({ id: '6', names: ['Zed'] }).streak, 2);
    assert.equal(b.streakOf({ id: '7', names: ['Nobody'] }).streak, 0);
    const view = c.weekView(at(2, true, ['Zed']), '9', { frozen: [{ name: 'Ann', streak: 2 }] });
    assert.ok(view.card.facts.includes('Streak saved by a freeze: Ann (2)'));
  });

  await test('record: most cappers in one week corrected with last week, never resets', async () => {
    const W = 7 * 24 * H, at = i => span.to + i * W;
    let log = st.setCount([], { from: lastSpan.from, n: 17 }); // December 2026 counts too
    assert.equal(st.record(log, { from: span.from, n: 9 }).n, 17);
    log = st.setCount(st.setCount(log, { from: at(0), n: 20 }), { from: at(1), n: 25 });
    assert.deepEqual(st.record(log, { from: at(2), n: 3 }), { n: 25, from: at(1) });
    log = st.setCount(log, { from: at(1) + H, n: 18 }); // names removed, reset guess moved a little
    assert.deepEqual([log.length, st.record(log, { from: at(2), n: 3 }).n, st.record(log, { from: at(2), n: 21 }).n], [3, 20, 21]);
    const years = st.setCount(st.setCount(log, { from: at(53), n: 4 }), { from: at(110), n: 5 }); // 2028 and 2029
    assert.deepEqual(st.record(years, { from: at(111), n: 6 }), { n: 20, from: at(0) });

    const raw = { Cap_Status_Channel_ID: '77777' }; const x = setup(raw); let saves = 0;
    const set = x.sheet.setSetting; x.sheet.setSetting = async (k, v) => { if (k === 'Cap_Week_Counts') saves++; return set(k, v); };
    const wk = (i, n, final) => ({ span: { from: at(i), to: at(i + 1) }, final, rows: Array.from({ length: n }, (_, k) => row(`P${k}`, true, false, null, false)) });
    const b = c.start({ client: x.client, sheet: x.sheet, now: () => at(1) + H, weeks: () => ({ live: wk(1, 2, false), last: wk(0, 7, true), readAt: at(1) + H }) });
    await b.run(); await b.run();
    assert.equal(saves, 1); assert.deepEqual(st.readCounts(raw.Cap_Week_Counts), [{ from: at(0), n: 7 }]);
    const note = r => c.weekView(wk(1, 2, false), '9', { record: r }).card.note;
    assert.equal(note({ n: 7, from: at(0) }), 'Record: 7 in one week');
    assert.match(note({ n: 9, from: at(1) }), /this one!/); assert.equal(note(null), '');
  });

  await test('screenshot channel: points to the board while it is on', () => {
    const w = { start: span.from, names: ['A'] };
    assert.match(caps.weekEmbed(w, { boardId: '77777' }).description, /<#77777>/);
    assert.ok(caps.weekEmbed(w, { boardId: '77777' }).description.includes(caps.HELP_URL));
    const buttons = final => (textOf(c.viewPayload(c.weekView({ span, rows, final }, '9', { now: NOW }), '1')).match(/"label":"[^"]*"/g) || []).length;
    assert.deepEqual([buttons(false), buttons(true)], [3, 0]);
    assert.match(caps.weekEmbed(w).description, /1 entry so far/);
    assert.ok(caps.weekEmbed(w, { boardId: '77777' }).title.startsWith(caps.CAP_TITLE));
  });

  console.log(`✅ caps-status: ${passed} tests passed`);
  process.exit(0); // start() keeps timers running
})().catch(err => { console.error(err); process.exit(1); });
