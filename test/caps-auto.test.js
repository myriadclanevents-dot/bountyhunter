const assert = require('node:assert/strict');
const a = require('../caps-auto');

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; } catch (err) { console.error(`✗ ${name}`); throw err; }
};
const DAY = 24 * 3600 * 1000;
const H = 3600 * 1000;
const T = Date.UTC(2026, 11, 12, 22);

const row = (name, yes) => `<div role="row" class="v3-clan-row"><div role="cell"><h3><a href="/players/1/profile" class="x">${name}</a></h3></div>
  <div role="cell"><span class="a"><span class="dot"></span> ${yes ? 'Yes' : 'No'}</span></div></div>`;
const page = (rows, p = 1, of = 1) => `<div role="row"><span role="columnheader">Member</span></div>${rows.join('')}
  <div>Page <span>${p}</span> of <span>${of}</span></div>`;

(async () => {
  await test('roster: parse names, Yes/No, entities; fetch stops at the first "No"', async () => {
    const r = a.parseRoster(page([row('Chubz5', true), row('Tom &amp; Jerry', false)], 1, 9));
    assert.deepEqual(r.rows, [{ name: 'Chubz5', capped: true }, { name: 'Tom & Jerry', capped: false }]);
    const pages = { 1: page([row('A', true), row('B', true)], 1, 3), 2: page([row('C', true), row('D', false)], 2, 3) };
    assert.deepEqual(await a.fetchCappers('3313', async (_, p) => a.parseRoster(pages[p])), ['A', 'B', 'C']);
    await assert.rejects(a.fetchCappers('3313', async () => ({ rows: [], pages: 1 })));
  });

  await test('week detection: reset needs two reads in a row, glitches ignored', () => {
    const s0 = { start: T, names: ['A', 'B', 'C', 'D'], messageId: 'm1', partial: false, pending: null };
    const r1 = a.step(s0, ['X'], T + 6 * DAY);
    assert.equal(r1.finished, null);
    const r2 = a.step(r1.state, ['Y'], T + 6 * DAY + 1800e3);
    assert.deepEqual(r2.finished.names, ['A', 'B', 'C', 'D']);
    assert.deepEqual(r2.state.names, ['X', 'Y']);
    const g = a.step(a.step(s0, [], T + DAY).state, ['A', 'B', 'C', 'D', 'E'], T + DAY + 1800e3);
    assert.equal(g.finished, null);
    assert.equal(a.looksReset(['A'], [], T, T + DAY), false);
  });

  await test('tracker lines: caps only', () => {
    assert.deepEqual(a.parseTrackerCap('Thanks **Blingbling 1** for capping in the Citadel on <t:1797730460:F>!'), { name: 'Blingbling 1', t: 1797730460000 });
    assert.equal(a.parseTrackerCap('Thanks **UKTTT** for visiting the Citadel on <t:1797733998:F>!'), null);
  });

  await test('compare: one row per name, marks per source, case/space-insensitive', () => {
    const wk = { from: 100 * H, to: 268 * H };
    const rows = a.compareSources({
      rs: ['Tune O', 'Splonge'],
      caps: [{ name: 'tune_o', t: 130 * H }, { name: 'Blingbling 1', t: 150 * H }, { name: 'Old week', t: 50 * H }],
      manual: ['TUNE O', 'Blingbling 1', 'Nick Only']
    }, wk);
    assert.deepEqual(rows.map(r => [r.name, r.r, r.t, r.m]), [
      ['Blingbling 1', false, true, true], ['Nick Only', false, false, true], ['Splonge', true, false, false], ['Tune O', true, true, true]]);
    const sum = a.compareSummary(rows);
    assert.deepEqual([sum.r, sum.t, sum.m, sum.agree, sum.total], [2, 2, 3, 1, 4]);
  });

  await test('compare: tracker caps near the reset are 〰️ (either week), unknown boundary caps left out', () => {
    const reset = Date.parse('2026-12-18T21:57:00Z'), W = 7 * DAY;
    const caps = [['Eagleshot87', '2026-12-18T21:59Z'], ['Stranger', '2026-12-18T22:05Z']].map(([name, t]) => ({ name, t: Date.parse(t) }));
    const old = a.compareSources({ rs: ['Eagleshot87'], caps, manual: null }, { from: reset - W, to: reset });
    assert.deepEqual(old.map(r => [r.name, r.t, r.m]), [['Eagleshot87', 'near', null]]);
    const embed = a.compareEmbed({ start: reset - W, end: reset, names: ['Eagleshot87'], partial: false }, old, { now: reset, trackerSince: reset - 2 * W, manualFound: false });
    assert.match(embed.description, /R✅ T〰️ A➖ M➖  Eagleshot87/);
    assert.match(embed.description, /No manual list/);
    assert.ok(embed.title.startsWith(a.AUTO_TITLE));
  });

  await test('compare: Adventurer\'s Log column, unreadable logs are ➖ and do not break agreement', () => {
    const wk = { from: 100 * H, to: 268 * H };
    const adv = { caps: [{ name: 'Only Log', t: 150 * H }, { name: 'Both', t: 150 * H }, { name: 'Edge', t: 99 * H }], noCap: n => (n === 'Hidden' ? null : false) };
    const rows = a.compareSources({ rs: ['Both', 'Hidden', 'Missed'], caps: ['Both', 'Hidden', 'Missed'].map(name => ({ name, t: 150 * H })), manual: null, adv }, wk);
    assert.deepEqual(rows.map(r => [r.name, r.a]), [['Both', true], ['Hidden', null], ['Missed', false], ['Only Log', true]]);
    assert.deepEqual([a.compareSummary(rows).a, a.compareSummary(rows).agree], [2, 2]);
    assert.equal(a.readAutoSettings({ Cap_Adventurers_Log: 'off' }).advLog, false);
  });

  await test('settings: old admin channel by default, off disables', () => {
    assert.deepEqual(a.readAutoSettings({}), { channelId: '1582649847310327930', clanId: '3313', trackerChannelId: '1258202167655796826', advLog: true, clanName: 'Myriad' });
    assert.equal(a.readAutoSettings({ Cap_Auto_Channel_ID: 'off' }).channelId, '');
  });

  console.log(`✅ caps-auto: ${passed} tests passed`);
})().catch(() => process.exit(1));
