const assert = require('node:assert/strict');
const { parseMembers, parseFeed, createReader, GAP_MS, PAUSE_MS } = require('../caps-adv');

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; } catch (err) { console.error(`✗ ${name}`); throw err; }
};
const H = 3600 * 1000;
const T = Date.UTC(2026, 11, 26, 23);
const item = (title, t) => `<item><title>${title}</title><pubDate>${new Date(t).toUTCString()}</pubDate></item>`;
const feed = (...items) => `<?xml version="1.0"?><rss version="2.0"><channel>${items.join('')}</channel></rss>`;
const CAP = 'Capped at my Clan Citadel.';

/** Fake site: logs = { name: xml }, everyone else 404. site.limited = every feed 404s. */
function setup(members, logs) {
  const site = { limited: false, clock: T, calls: [] };
  const get = async url => {
    if (url.includes('members_lite')) return { status: 200, text: `Clanmate, Clan Rank, Total XP, Kills\n${members.map(m => `${m},Recruit,1,0`).join('\n')}\n` };
    const name = decodeURIComponent(url.split('searchName=')[1]);
    site.calls.push(name);
    return !site.limited && logs[name] ? { status: 200, text: logs[name] } : { status: 404, text: '<html>404</html>' };
  };
  const reader = createReader({ get, now: () => site.clock });
  const run = async n => { let w; for (let i = 0; i < n; i++) { w = await reader.tick(); site.clock += w; } return w; };
  return { site, reader, run };
}

(async () => {
  await test('parsing: members (nbsp names), feed caps only, non-feeds', () => {
    assert.deepEqual(parseMembers('Clanmate, Clan Rank, Total XP, Kills\nS2M-\u00a0x,Owner,1,0\nDiodegro,Coordinator,2,0\n'), ['S2M- x', 'Diodegro']);
    assert.deepEqual(parseMembers('<html>'), []);
    const f = parseFeed(feed(item(CAP, T), item('Visited my Clan Citadel.', T - H)));
    assert.deepEqual([f.caps, f.oldest, f.count], [[T], T - H, 2]);
    assert.equal(parseFeed('<html>404</html>'), null);
  });

  await test('reads caps; confirmed 404s = hidden = unknown, never "no cap"', async () => {
    const { reader, run } = setup(['Ann', 'Bob', 'Hid'], { Ann: feed(item(CAP, T - H)), Bob: feed(item('Visited my Clan Citadel.', T - H)) });
    await run(5); // members, Ann, Bob, Hid, check
    const wk = { from: T - 24 * H, to: T + 100 * H };
    assert.deepEqual(reader.capList(), [{ name: 'Ann', t: T - H }]);
    assert.equal(reader.noCap('bob', wk, false), false);
    assert.equal(reader.noCap('Hid', wk, false), null);
    assert.equal(reader.noCap('Bob', wk, true), null); // not read since the week ended
    assert.deepEqual([reader.stats().readable, reader.stats().hidden], [2, 1]);
  });

  await test('rate limited (all 404): backs off, marks nobody hidden, recovers', async () => {
    const names = ['P0', 'P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7'];
    const { site, reader, run } = setup(names, Object.fromEntries(names.map(n => [n, feed(item(CAP, T - H))])));
    await run(3); // members + 2 good
    site.limited = true;
    assert.equal(await run(6), PAUSE_MS); // 5 suspects + failed check
    assert.deepEqual([reader.stats().hidden, reader.stats().limited], [0, 1]);
    assert.ok(reader.stats().gap > GAP_MS);
    site.limited = false;
    await run(8);
    assert.equal(reader.stats().readable, 8);
    assert.equal(reader.stats().hidden, 0);
  });

  await test('looks hidden once: tried again after 6 h, then only every 2 days', async () => {
    const { site, reader, run } = setup(['Ann', 'Hid'], { Ann: feed(item(CAP, T - H)) });
    const tries = () => site.calls.filter(n => n === 'Hid').length;
    await run(4);
    assert.equal(tries(), 1);
    site.clock += 5 * H; await run(3);
    assert.equal(tries(), 1);
    site.clock += 2 * H; await run(4);
    assert.equal(tries(), 2);
    site.clock += 8 * H; await run(4);
    assert.equal(tries(), 2);
    assert.equal(reader.stats().hidden, 1);
  });

  await test('busy log: events may have scrolled out → unknown', async () => {
    const { reader, run } = setup(['Busy'], { Busy: feed(...Array.from({ length: 20 }, (_, i) => item('I killed Telos.', T - i * 60000))) });
    await run(2);
    assert.equal(reader.noCap('Busy', { from: T - 24 * H, to: T + H }, false), null);
    assert.equal(reader.noCap('Busy', { from: T, to: T + 24 * H }, false), false);
  });

  await test('caps survive a restart; saved only when something is new', async () => {
    const { reader, run } = setup(['Ann'], { Ann: feed(item(CAP, T - H)) });
    await run(2);
    const text = reader.toSave();
    assert.equal(reader.toSave(), null);
    const again = createReader({ now: () => T });
    again.load(text);
    assert.deepEqual(again.capList(), [{ name: 'Ann', t: T - H }]);
  });

  console.log(`✅ caps-adv: ${passed} tests passed`);
})().catch(err => { console.error(err); process.exit(1); });
