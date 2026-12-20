const assert = require('node:assert/strict');
const c = require('../caps');

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; } catch (err) { console.error(`✗ ${name}`); throw err; }
};
const DAY = 24 * 3600 * 1000;
const T = Date.UTC(2026, 11, 12, 22);

const row = (name, yes) => `<div role="row" class="v3-clan-row"><div role="cell"><h3><a href="/players/1/profile" class="x">${name}</a></h3></div>
  <div role="cell"><span class="a"><span class="dot"></span> ${yes ? 'Yes' : 'No'}</span></div></div>`;
const page = (rows, p = 1, of = 1) => `<div role="row"><span role="columnheader">Member</span></div>${rows.join('')}
  <div>Page <span>${p}</span> of <span>${of}</span></div>`;

(async () => {
  await test('parse: names, Yes/No, html entities, page count', () => {
    const r = c.parseRoster(page([row('Chubz5', true), row('S B A', true), row('Tom &amp; Jerry', false)], 1, 9));
    assert.deepEqual(r.rows, [{ name: 'Chubz5', capped: true }, { name: 'S B A', capped: true }, { name: 'Tom & Jerry', capped: false }]);
    assert.equal(r.pages, 9);
    assert.deepEqual(c.parseRoster('<html>nothing</html>').rows, []);
  });

  await test('fetch: stops at the first page with a "No", and throws on an empty first page', async () => {
    const pages = { 1: page([row('A', true), row('B', true)], 1, 3), 2: page([row('C', true), row('D', false)], 2, 3), 3: page([row('E', false)], 3, 3) };
    const asked = [];
    const names = await c.fetchCappers('3313', async (_, p) => { asked.push(p); return c.parseRoster(pages[p]); });
    assert.deepEqual(names, ['A', 'B', 'C']);
    assert.deepEqual(asked, [1, 2]);
    await assert.rejects(c.fetchCappers('3313', async () => ({ rows: [], pages: 1 })));
  });

  await test('first read starts a partial week', () => {
    const r = c.step(null, ['A', 'B'], T);
    assert.equal(r.state.partial, true);
    assert.deepEqual(r.state.names, ['A', 'B']);
    assert.equal(r.finished, null);
  });

  await test('new cappers are added; nobody is ever removed (leaving the clan is not a reset)', () => {
    let s = c.step(null, ['A', 'B', 'C', 'D'], T).state;
    let r = c.step(s, ['a', 'B', 'C', 'D', 'E'], T + 3600e3); // same name in other case = same person
    assert.deepEqual(r.state.names, ['A', 'B', 'C', 'D', 'E']);
    assert.equal(r.changed, true);
    r = c.step(r.state, ['B', 'C', 'D', 'E'], T + 7200e3); // A left the clan
    assert.deepEqual(r.state.names, ['A', 'B', 'C', 'D', 'E']);
    assert.equal(r.changed, false);
    assert.equal(r.finished, null);
  });

  await test('reset needs two reads in a row; names seen in between go to the new week', () => {
    const s0 = { start: T, names: ['A', 'B', 'C', 'D'], messageId: 'm1', partial: false, pending: null };
    const r1 = c.step(s0, ['X'], T + 6 * DAY);
    assert.equal(r1.finished, null);
    assert.deepEqual(r1.state.pending, ['X']);
    const r2 = c.step(r1.state, ['Y'], T + 6 * DAY + 1800e3);
    assert.deepEqual(r2.finished.names, ['A', 'B', 'C', 'D']);
    assert.equal(r2.finished.messageId, 'm1');
    assert.deepEqual(r2.state.names, ['X', 'Y']);
    assert.equal(r2.state.messageId, '');
    assert.equal(r2.state.partial, false);
  });

  await test('a one-off glitch (everyone "No" once) does not end the week', () => {
    const s0 = { start: T, names: ['A', 'B', 'C'], messageId: 'm1', partial: false, pending: null };
    const r1 = c.step(s0, [], T + DAY);
    assert.deepEqual(r1.state.pending, []);
    const r2 = c.step(r1.state, ['A', 'B', 'C', 'D'], T + DAY + 1800e3);
    assert.equal(r2.finished, null);
    assert.deepEqual(r2.state.names, ['A', 'B', 'C', 'D']);
    assert.equal(r2.state.pending, null);
  });

  await test('tiny weeks (1-2 cappers) only reset after 5 days', () => {
    assert.equal(c.looksReset(['A'], [], T, T + DAY), false);
    assert.equal(c.looksReset(['A'], [], T, T + 5 * DAY), true);
    assert.equal(c.looksReset([], [], T, T + 9 * DAY), false);
  });

  await test('state survives a restart (Settings JSON)', () => {
    const s = { start: T, names: ['A'], messageId: '123', partial: true, pending: null };
    assert.deepEqual(c.readState(JSON.stringify(s)), s);
    assert.equal(c.readState(''), null);
    assert.equal(c.readState('not json'), null);
  });

  await test('embed: sorted numbered list, final vs live, partial note, long lists cut', () => {
    const live = c.weekEmbed({ start: T, names: ['b', 'A'], partial: true }, { now: T, clanId: '3313' });
    assert.ok(live.title.startsWith(c.CAP_TITLE));
    assert.match(live.description, /2 capped so far/);
    assert.match(live.description, /1\. A\n2\. b/);
    assert.match(live.description, /middle of this week/);
    const fin = c.weekEmbed({ start: T, end: T + 7 * DAY, names: ['A'], partial: false }, { now: T, clanId: '3313' });
    assert.match(fin.title, /final/);
    const many = Array.from({ length: 450 }, (_, i) => `Player number ${i}`);
    assert.ok(c.weekEmbed({ start: T, names: many }, { now: T, clanId: '1' }).description.length < 4096);
  });

  await test('settings: off without a channel, clan 3313 by default', () => {
    assert.deepEqual(c.readCapSettings({}), { channelId: '', clanId: '3313', trackerChannelId: '1258202167655796826' });
    assert.equal(c.readCapSettings({ Cap_Tracker_Channel_ID: 'off' }).trackerChannelId, '');
    assert.deepEqual(c.readCapSettings({ Cap_Log_Channel_ID: '<#123456789012>', Cap_RSClanTrack_Clan_ID: '42' }), { channelId: '123456789012', clanId: '42', trackerChannelId: '1258202167655796826' });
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

  await test('citadel tracker: parse caps, ✅ only when both lists agree over a covered week', () => {
    assert.deepEqual(c.parseTrackerCap('<:ClanChat:1> Thanks **Blingbling 1** for capping in the Citadel on <t:1797730460:F>!'), { name: 'Blingbling 1', t: 1797730460000 });
    assert.equal(c.parseTrackerCap('<:ClanChat:1> Thanks **UKTTT** for visiting the Citadel on <t:1797733998:F>!'), null);
    const H = 3600 * 1000, wk = { from: 100 * H, to: 268 * H };
    const caps = [{ name: 'Blingbling_1', t: 120 * H }, { name: 'tune o', t: 130 * H }, { name: 'Late', t: 280 * H }];
    const ok = c.reconcile(['Blingbling 1', 'Tune O'], caps, wk, 50 * H);
    assert.equal(ok.ok, true);
    assert.ok(c.reconcileText(ok).startsWith('✅'));
    const bad = c.reconcile(['Tune O', 'Splonge'], caps, wk, 50 * H);
    assert.deepEqual([bad.ok, bad.onlyTracker, bad.onlyRs], [false, ['Blingbling_1'], ['Splonge']]);
    assert.ok(c.reconcileText(bad).startsWith('⚠️'));
    const early = c.reconcile(['Blingbling 1', 'Tune O'], caps, wk, 110 * H); // tracker began after the week did
    assert.equal(early.ok, false);
    assert.ok(c.reconcileText(early).startsWith('ℹ️'));
  });

  await test('citadel tracker: caps just after the reset guess are no difference in either week (18 Dec case)', () => {
    const reset = Date.parse('2026-12-18T21:57:00Z'), W = 7 * 24 * 3600 * 1000;
    const caps = [['Eagleshot87', '2026-12-18T21:59Z'], ['98raddemons', '2026-12-18T22:11Z'], ['slickprodigy', '2026-12-18T22:24Z'], ['Tune O', '2026-12-19T17:00Z']]
      .map(([name, t]) => ({ name, t: Date.parse(t) }));
    // RSClanTrack put the three in the OLD week: no ⚠️ in the new week...
    const now = c.reconcile(['Tune O'], caps, { from: reset, to: reset + W }, reset - W);
    assert.deepEqual([now.ok, now.onlyTracker, now.onlyRs], [true, [], []]);
    // ...and none in the old week either.
    const old = c.reconcile(['Eagleshot87', '98raddemons', 'slickprodigy'], caps, { from: reset - W, to: reset }, reset - 2 * W);
    assert.deepEqual([old.ok, old.onlyTracker, old.onlyRs], [true, [], []]);
    // A real miss mid-week still shows.
    assert.deepEqual(c.reconcile([], caps, { from: reset, to: reset + W }, reset - W).onlyTracker, ['Tune O']);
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

  await test('/caps command is admin-only with list + draw', () => {
    assert.equal(c.command.name, 'caps');
    assert.ok(c.command.default_member_permissions);
    assert.deepEqual(c.command.options.map(o => o.name), ['list', 'draw']);
  });

  console.log(`✅ caps: ${passed} tests passed`);
})().catch(() => process.exit(1));
