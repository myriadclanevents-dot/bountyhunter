const assert = require('node:assert/strict');
const c = require('../caps');

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; } catch (err) { console.error(`✗ ${name}`); throw err; }
};
const DAY = 24 * 3600 * 1000;
const T = Date.UTC(2026, 11, 12, 22);

(async () => {
  await test('state survives a restart (Settings JSON); old RSClanTrack state is dropped', () => {
    const s = { v: 2, start: T, names: ['A'], messageId: '123', partial: false };
    assert.deepEqual(c.readState(JSON.stringify(s)), s);
    assert.equal(c.readState(JSON.stringify({ start: T, names: ['A'], messageId: '1', partial: true, pending: null })), null);
    assert.equal(c.readState(''), null);
    assert.equal(c.readState('not json'), null);
  });

  await test('entries: 👍 in any skin tone, one per person (first entry), not custom emoji', () => {
    assert.equal(c.isEntryEmoji({ name: '👍' }), true);
    assert.equal(c.isEntryEmoji({ name: '👍🏽' }), true);
    assert.equal(c.isEntryEmoji({ name: '✅' }), false);
    assert.equal(c.isEntryEmoji({ name: 'thumbsup', id: '123' }), false);
    assert.deepEqual(c.entryNames([{ userId: '2', name: 'Bob', t: 5 }, { userId: '1', name: 'Ann', t: 1 }, { userId: '2', name: 'Bob', t: 9 }]), ['Ann', 'Bob']);
  });

  await test('screenshot needed: image attachment or image link, not plain text', () => {
    const msg = (atts = [], embeds = []) => ({ attachments: new Map(atts.map((x, i) => [String(i), x])), embeds });
    assert.equal(c.hasScreenshot(msg([{ contentType: 'image/png', name: 'cap.png' }])), true);
    assert.equal(c.hasScreenshot(msg([{ contentType: null, name: 'Screenshot 2026.JPG' }])), true);
    assert.equal(c.hasScreenshot(msg([{ contentType: 'text/plain', name: 'notes.txt' }])), false);
    assert.equal(c.hasScreenshot(msg([], [{ data: { type: 'image' }, thumbnail: { url: 'https://i.imgur.com/x.png' } }])), true);
    assert.equal(c.hasScreenshot(msg([], [{ data: { type: 'link' }, thumbnail: { url: 'https://site/x.png' } }])), false);
    assert.equal(c.hasScreenshot(msg()), false);
  });

  await test('weeks: reset → reset; a moved guess relabels, a passed reset finishes the week', () => {
    const g = { day: 5, hour: 21, minute: 57, guessed: true };
    const reset = Date.parse('2026-12-18T21:57:00Z');
    assert.deepEqual(c.weekPlan(null, Date.parse('2026-12-23T12:00Z'), g), { start: reset, finish: null });
    const st = { v: 2, start: reset, names: [], messageId: '' };
    assert.deepEqual(c.weekPlan(st, Date.parse('2026-12-25T21:56Z'), g), { start: reset, finish: null });
    assert.deepEqual(c.weekPlan(st, Date.parse('2026-12-25T21:58Z'), g), { start: reset + 7 * DAY, finish: { end: reset + 7 * DAY } });
    const later = { ...g, hour: 23, minute: 0 };
    assert.deepEqual(c.weekPlan(st, Date.parse('2026-12-23T12:00Z'), later), { start: Date.parse('2026-12-18T23:00Z'), finish: null });
    // bot down for 3 weeks: the saved week still ends one week after it began
    assert.deepEqual(c.weekPlan(st, Date.parse('2027-01-10T12:00Z'), g).finish, { end: reset + 7 * DAY });
  });

  await test('embed: sorted numbered list, final vs live, how to enter, partial note, long lists cut', () => {
    const live = c.weekEmbed({ start: T, names: ['b', 'A'], partial: true });
    assert.ok(live.title.startsWith(c.CAP_TITLE));
    assert.match(live.description, /2 entries so far/);
    assert.match(live.description, /admin gives it 👍/);
    assert.match(live.description, /1\. A\n2\. b/);
    assert.match(live.description, /middle of this week/);
    const fin = c.weekEmbed({ start: T, end: T + 7 * DAY, names: ['A'], partial: false });
    assert.match(fin.title, /final/);
    assert.match(fin.description, /Final: 1 entry\./);
    const many = Array.from({ length: 450 }, (_, i) => `Player number ${i}`);
    assert.ok(c.weekEmbed({ start: T, names: many }).description.length < 4096);
  });

  await test('settings: off without a channel, clan 3313 by default', () => {
    assert.deepEqual(c.readCapSettings({}), { channelId: '', clanId: '3313' });
    assert.deepEqual(c.readCapSettings({ Cap_Log_Channel_ID: '<#1585361566520311950>', Cap_RSClanTrack_Clan_ID: '42' }), { channelId: '1585361566520311950', clanId: '42' });
  });

  await test('draw: random pick, earlier winners left out, null when nobody is left', () => {
    const first = () => 0;
    assert.deepEqual(c.drawWinner(['c', 'B', 'a'], [], first), { winner: 'a', pool: 3, left: ['a', 'B', 'c'] });
    assert.deepEqual(c.drawWinner(['c', 'B', 'a'], ['A'], first), { winner: 'B', pool: 2, left: ['B', 'c'] });
    assert.equal(c.drawWinner(['a'], ['a']), null);
    assert.equal(c.drawWinner([], []), null);
    const seen = new Set();
    for (let k = 0; k < 200; k++) seen.add(c.drawWinner(['x', 'y', 'z']).winner);
    assert.equal(seen.size, 3);
  });

  await test('wheel: always stops on the winner, makes a GIF under 10 MB', () => {
    const w = require('../wheel');
    for (let k = 0; k < 500; k++) {
      const n = 1 + (k % 70), win = (k * 7) % n;
      assert.equal(w.sliceAt(n, w.stopAngle(n, win)), win);
    }
    const names = Array.from({ length: 30 }, (_, i) => 'Capper ' + i);
    const { buffer } = w.spinGif(names, 'Capper 17');
    assert.equal(buffer.subarray(0, 6).toString(), 'GIF89a');
    assert.ok(buffer.length < 10e6);
    assert.throws(() => w.spinGif(names, 'nobody'));
  });

  await test('copy names: sorted, comma separated; a file when too long', () => {
    assert.ok(c.copyPayload(['b', 'A']).content.includes('A, b'));
    const big = c.copyPayload(Array.from({ length: 300 }, (_, i) => 'Player Name ' + i));
    assert.equal(big.files.length, 1);
  });

  await test('reset guess: read from the clan page, weeks shown reset → reset', () => {
    const html = '<p class="x">Build Tick Reset:</p>\n<div><p class="y">\n   Friday 09:57 PM UTC</p></div><span>46% Confident</span>';
    const g = c.parseResetGuess(html);
    assert.deepEqual(g, { day: 5, hour: 21, minute: 57, confidence: 46, guessed: true });
    assert.equal(c.parseResetGuess('nothing here'), null);
    assert.equal(c.parseResetGuess(html.replace('09:57 PM', '12:05 AM')).hour, 0);
    const iso = x => new Date(x).toISOString();
    // first (partial) week: bot started Wed 16 Dec, saw the reset Sat 00:33
    const last = c.weekSpan({ start: Date.parse('2026-12-16T06:48:58Z'), end: Date.parse('2026-12-19T00:33:58Z'), partial: true }, g);
    assert.equal(iso(last.from), '2026-12-11T21:57:00.000Z');
    assert.equal(iso(last.to), '2026-12-18T21:57:00.000Z');
    const live = c.weekSpan({ start: Date.parse('2026-12-19T00:33:58Z'), partial: false }, g);
    assert.equal(iso(live.to), '2026-12-25T21:57:00.000Z');
    // a detection far from the guess is shown as it is
    const off = c.weekSpan({ start: Date.parse('2026-12-21T10:00:00Z'), partial: false }, g);
    assert.equal(iso(off.from), '2026-12-21T10:00:00.000Z');
    assert.equal(c.resetBefore(Date.parse('2026-12-18T21:57:00Z'), g), Date.parse('2026-12-18T21:57:00Z'));
  });

  await test('wheel title: week dates in words', () => {
    assert.equal(c.longDate(Date.parse('2026-12-18T21:57Z')), '18th of December');
    assert.deepEqual([1, 2, 3, 11, 12, 13, 21, 22, 23, 31].map(d => c.longDate(Date.UTC(2026, 0, d)).split(' ')[0]),
      ['1st', '2nd', '3rd', '11th', '12th', '13th', '21st', '22nd', '23rd', '31st']);
    const span = { from: Date.parse('2026-12-18T21:57Z'), to: Date.parse('2026-12-25T21:57Z') };
    assert.equal(c.wheelSubtitle(span), '18th of December - 25th of December');
    assert.equal(c.wheelSubtitle(span, true), 'TEST · 18th of December - 25th of December');
    const { buffer } = require('../wheel').spinGif(['a', 'b'], 'b', { title: c.WHEEL_TITLE || 'Myriad Capping Raffle', subtitle: c.wheelSubtitle(span) });
    assert.equal(buffer.readUInt16LE(8), 474); // 400 wheel + 74 header
  });

  await test('last finished week survives a restart', () => {
    const w = { start: T, end: T + 7 * DAY, names: ['A', 'B'], messageId: '9', winners: ['A'], partial: false };
    assert.deepEqual(c.readLastWeek(JSON.stringify(w)), w);
    assert.equal(c.readLastWeek(''), null);
  });

  await test('sheet row: one per week, same id live → final, names sorted', () => {
    const live = c.weekRow({ start: T, names: ['b', 'A'], partial: true }, 'live');
    assert.deepEqual(live, { weekId: `cap-${T}`, status: 'live', start: T, end: '', count: 2, names: 'A, b', winners: '', partial: 'TRUE' });
    const fin = c.weekRow({ start: T, end: T + 7 * DAY, names: ['b', 'A'], winners: ['b'], partial: false }, 'final');
    assert.equal(fin.weekId, live.weekId);
    assert.equal(fin.winners, 'b');
    assert.equal(fin.end, T + 7 * DAY);
  });

  await test('/caps command is admin-only: list, draw, add, remove', () => {
    assert.equal(c.command.name, 'caps');
    assert.ok(c.command.default_member_permissions);
    assert.deepEqual(c.command.options.map(o => o.name), ['list', 'draw', 'add', 'remove']);
  });

  await test('screenshots: listed under the given RuneScape name, both names shown; a drawn week keeps its names', async () => {
    const realFetch = global.fetch; global.fetch = async () => { throw new Error('offline'); };
    const { SnowflakeUtil } = require('discord.js');
    const now = Date.now(), start = c.resetBefore(now), W = 7 * DAY, posts = new Map();
    const shot = (uid, t) => { const id = SnowflakeUtil.generate({ timestamp: t }).toString(); posts.set(id, { id, author: { id: uid }, createdTimestamp: t, attachments: new Map([['1', { contentType: 'image/png' }]]), embeds: [],
      reactions: { cache: new Map([['x', { emoji: { name: '👍' }, users: { fetch: async () => new Map([['adm', { id: 'adm' }]]) } }]]) } }); };
    const own = new Map(); let n = 0;
    const mk = (id, p) => ({ id, pinned: true, last: p, async edit(q) { this.last = q; } });
    own.set('old', mk('old', null));
    const nicks = { 1: 'Bob', 2: 'Dio | Diodegro', 3: 'Carl', 4: 'Second acc' };
    const channel = { guild: { members: { fetch: async id => ({ displayName: nicks[id] }) } }, async send(p) { const m = mk(`own${++n}`, p); own.set(m.id, m); return m; },
      messages: { fetch: async q => (typeof q === 'string' ? own.get(q) : new Map([...posts].filter(([id]) => BigInt(id) > BigInt(q.after)))) } };
    for (const u of ['1', '2', '3', '4']) shot(u, start + 1);
    shot('1', start - DAY);
    const raw = { Cap_Log_Channel_ID: '12345', Cap_Last_Week: JSON.stringify({ v: 2, start: start - W, end: start, names: ['Bob'], messageId: 'old', winners: ['Bob'], channelId: '12345' }) };
    const given = {};
    const f = c.start({ client: { on() {}, channels: { fetch: async () => channel } }, isAdmin: async () => true, rsName: id => given[id] || '',
      sheet: { getRawSettings: () => raw, isAvailable: () => true, setSetting: async (k, v) => { raw[k] = v; return { ok: true }; }, saveCapWeek: async () => ({ ok: true }) } });
    const live = () => own.get(f.weeks().state.messageId).last.embeds[0].description;
    assert.equal(await f.run(), ''); assert.deepEqual(c.sorted(f.weeks().state.names), ['Bob', 'Carl', 'Dio | Diodegro', 'Second acc']);
    Object.assign(given, { 1: 'Zezima', 2: 'Diodegro', 4: 'zezima' });
    assert.equal(await f.run(), ''); assert.deepEqual(c.sorted(f.weeks().state.names), ['Carl', 'Diodegro', 'Zezima']); // the same name twice = one entry
    assert.match(live(), /Zezima \(server name: Bob\)/); assert.doesNotMatch(live(), /Diodegro \(server/);
    if (now - start < 3 * DAY) assert.deepEqual(f.weeks().lastWeek.names, ['Bob']);
    // the same for a week that is always re-read: the channel setting changed since
    raw.Cap_Last_Week = JSON.stringify({ v: 2, start: start - W, end: start, names: ['Bob'], messageId: 'old', winners: ['Bob'], channelId: '99999' });
    const again = w => { raw.Cap_Last_Week = JSON.stringify({ ...JSON.parse(raw.Cap_Last_Week), winners: w, names: ['Bob'], channelId: '99999' });
      return c.start({ client: { on() {}, channels: { fetch: async () => channel } }, isAdmin: async () => true, rsName: id => given[id] || '',
        sheet: { getRawSettings: () => raw, isAvailable: () => true, setSetting: async (k, v) => { raw[k] = v; return { ok: true }; }, saveCapWeek: async () => ({ ok: true }) } }); };
    let g = again(['Bob']); await g.run(); assert.deepEqual(g.weeks().lastWeek.names, ['Bob']);    // drawn: name stays, so Bob can't win twice
    g = again([]); await g.run(); assert.deepEqual(g.weeks().lastWeek.names, ['Zezima']);          // not drawn yet: corrected
    global.fetch = realFetch;
  });

  await test('account name in the text: only clan members, other words around it are fine, sentences are not', () => {
    const m = ['Account1', 'Account2', 'The Johnsonn', 'Zez-ima', 'S B A', 'Max', 'Main'];
    for (const [s, v] of [['Account1', 'Account1'], ['account2 capped!', 'Account2'], ['my alt: **Account2**', 'Account2'], ['The Johnsonn', 'The Johnsonn'], ['the johnsonn done', 'The Johnsonn'], ['zez ima', 'Zez-ima'], ['s_b_a', 'S B A'],
      ['capped this week\nAccount2', 'Account2'], ['<@123> Account1 https://x.y/a.png', 'Account1'], ['Max', 'Max'],
      ['thanks max', ''], ['Account1 Account2', ''], ['done', ''], ['my cap', ''], ['Acount1', ''], ['', ''], ['😀', '']]) assert.equal(c.accountIn(s, m), v, s);
    assert.equal(c.accountIn('Account1', []), '');
    assert.deepEqual(c.readMembers('A b, C'), ['A b', 'C']); assert.deepEqual(c.readMembers(undefined), []);
  });

  await test('entries of one person: every named account once; a post without a name only when it is surely another account', () => {
    const e = (name, t, named = false, sure = false, userId = '1') => ({ userId, name, t, named, sure });
    assert.deepEqual(c.entryNames([e('Main', 1, true), e('Alt', 2, true), e('alt', 3, true)]), ['Main', 'Alt']);
    assert.deepEqual(c.entryNames([e('Bob', 1), e('Main', 2, true)]), ['Main']);
    assert.deepEqual(c.entryNames([e('Main', 1, false, true), e('Alt', 2, true)]), ['Main', 'Alt']);
    assert.deepEqual(c.entryNames([e('Dio | Main', 1, false, true), e('Main', 2, true)]), ['Main']);
    assert.deepEqual(c.entryNames([e('Bob', 1), e('Bob', 2)]), ['Bob']);
  });

  await test('two accounts in the channel: both listed; saved member list after a restart; a drawn week ignores later edits', async () => {
    const realFetch = global.fetch; global.fetch = async () => { throw new Error('offline'); };
    const { SnowflakeUtil } = require('discord.js');
    const start = c.resetBefore(Date.now()), W = 7 * DAY, posts = new Map(), own = new Map(); let n = 0;
    const shot = (uid, t, content) => { const id = SnowflakeUtil.generate({ timestamp: t }).toString(); const m = { id, content, author: { id: uid }, createdTimestamp: t, attachments: new Map([['1', { contentType: 'image/png' }]]), embeds: [],
      reactions: { cache: new Map([['x', { emoji: { name: '👍' }, users: { fetch: async () => new Map([['adm', { id: 'adm' }]]) } }]]) } }; posts.set(id, m); return m; };
    const mk = (id, p) => ({ id, pinned: true, last: p, async edit(q) { this.last = q; } });
    const channel = { guild: { members: { fetch: async () => ({ displayName: 'Bob' }) } }, async send(p) { const m = mk(`own${++n}`, p); own.set(m.id, m); return m; },
      messages: { fetch: async q => (typeof q === 'string' ? own.get(q) : new Map([...posts].filter(([id]) => BigInt(id) > BigInt(q.after)))) } };
    const raw = { Cap_Log_Channel_ID: '12345' };
    const boot = list => c.start({ client: { on() {}, channels: { fetch: async () => channel } }, isAdmin: async () => true, rsName: () => 'Account1', fetchMembers: async () => list,
      sheet: { getRawSettings: () => raw, isAvailable: () => true, setSetting: async (k, v) => { raw[k] = v; return { ok: true }; }, saveCapWeek: async () => ({ ok: true }) } });
    shot('1', start + 1, ''); shot('1', start + 2, 'Account2 capped!'); shot('1', start + 3, 'account2');
    let f = boot(['Account1', 'Account2']); assert.equal(await f.run(), '');
    assert.deepEqual(f.weeks().state.names, ['Account1', 'Account2']); assert.equal(raw.Cap_Members, 'Account1,Account2');
    assert.match(own.get(f.weeks().state.messageId).last.embeds[0].description, /Account2 \(server name: Bob\)/);
    f = boot([]); await f.run(); assert.deepEqual(f.weeks().state.names, ['Account1', 'Account2']); // restart, site down
    // last week: approved as Account2, raffle drawn, then the text is edited
    const old = shot('1', start - DAY, 'Account2');
    const week = o => { raw.Cap_Last_Week = JSON.stringify({ v: 2, start: start - W, end: start, names: ['Account2'], messageId: '', winners: [], channelId: '99999', posts: { [old.id]: 'Account2' }, ...o }); };
    old.content = '';
    week({ winners: ['Account2'] }); f = boot([]); await f.run(); assert.deepEqual(f.weeks().lastWeek.names, ['Account2']);
    week({}); f = boot([]); await f.run(); assert.deepEqual(f.weeks().lastWeek.names, ['Account1']); // not drawn: follows the post
    assert.deepEqual(c.readLastWeek(raw.Cap_Last_Week).posts, { [old.id]: 'Account1' });
    global.fetch = realFetch;
  });

  console.log(`✅ caps: ${passed} tests passed`);
  process.exit(0); // start() keeps timers running
})().catch(() => process.exit(1));
