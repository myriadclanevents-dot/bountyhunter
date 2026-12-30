const assert = require('node:assert/strict');
const r = require('../caps-remind');
const c = require('../caps-status');

let passed = 0;
const test = async (name, fn) => { try { await fn(); passed++; } catch (err) { console.error(`✗ ${name}`); throw err; } };
const H = 3600 * 1000, D = 24 * H;
const TUE = Date.UTC(2027, 0, 5, 13, 35); // Tuesday 13:35 UTC

function setup(raw = {}) {
  const x = { raw, t: TUE, out: [], capped: false, on: true, closed: false, saveOk: true };
  const user = id => ({ id, username: `user${id}`, send: async p => { if (x.closed) throw new Error('Cannot send messages to this user'); x.out.push([id, p.content, p]); } });
  const sheet = { getRawSettings: () => raw, isAvailable: () => true, setSetting: async (k, v) => { if (!x.saveOk) return { ok: false }; raw[k] = v; return { ok: true }; } };
  const board = { isOn: () => x.on, capped: n => (typeof x.capped === 'function' ? x.capped(n) : x.capped), resetAt: () => TUE + 3 * D, link: () => 'https://discord.com/channels/1/2/3' };
  x.boot = () => { x.f = r.start({ client: { users: { fetch: async id => user(id) } }, sheet, board, onName: () => { x.named = (x.named || 0) + 1; }, now: () => x.t }); };
  x.boot();
  x.press = async (id, customId = r.OPEN_ID) => { const i = { user: user(id), member: customId === r.OPEN_ID ? { displayName: 'Dio | Diodegro' } : null, customId, isButton: () => true, isChatInputCommand: () => false, async deferReply() {}, async editReply(p) { i.reply = p.content; } }; assert.equal(await x.f.handle(i), true); return i.reply; };
  x.say = async (id, content) => { const n = x.out.length; const mine = await x.f.handleDM({ author: { id, username: `user${id}` }, content, createdTimestamp: x.t, channel: { send: async p => { x.out.push([id, p.content, p]); } } }); return mine ? x.out.slice(n).map(o => o[1]).join('\n') : null; };
  return x;
}

(async () => {
  await test('clock and day are read in the usual ways; unclear ones are refused', () => {
    for (const [s, v] of [['14:35', 875], ['2:35 pm', 875], ['2:35PM', 875], ['8pm', 1200], ['12 am', 0], ['12:05 pm', 725], ['20.00', 1200], ['it is 9:05', 545], ['0:00', 0]]) assert.equal(r.parseClock(s), v, s);
    for (const s of ['8', '25:00', '13 pm', '12:75', 'hello', '']) assert.equal(r.parseClock(s), null, s);
    assert.deepEqual(r.parseWhen('Thursday 20:00'), { d: 4, m: 1200 });
    assert.deepEqual(r.parseWhen('thu at 8 pm'), { d: 4, m: 1200 });
    assert.deepEqual(r.parseWhen('8:30pm on sundays'), { d: 0, m: 1230 });
    assert.deepEqual(r.parseWhen('tues 7:00'), { d: 2, m: 420 });
    for (const s of ['thursday', '20:00', 'thursday 8', 'monkey 20:00']) assert.equal(r.parseWhen(s), null, s);
  });

  await test('time zones: works out the offset, also across midnight and for half hours', () => {
    const at = (h, m) => Date.UTC(2027, 0, 5, h, m);
    for (const [local, ms, o] of [[875, at(13, 35), 60], [515, at(13, 35), -300], [1145, at(13, 35), 330], [155, at(13, 35), 780], [30, at(23, 28), 60], [1410, at(4, 30), -300], [215, at(13, 35), -600], [870, at(13, 35), 60]]) assert.equal(r.offsetFrom(local, ms), o);
    // Thursday 20:00 at UTC-5 = Friday 01:00 UTC; Sunday 01:00 at UTC+2 = Saturday 23:00 UTC
    assert.equal(r.lastDue({ d: 4, m: 1200, o: -300 }, Date.UTC(2027, 0, 8, 2)), Date.UTC(2027, 0, 8, 1));
    assert.equal(r.lastDue({ d: 0, m: 60, o: 120 }, Date.UTC(2027, 0, 10, 12)), Date.UTC(2027, 0, 9, 23));
  });

  await test('whole talk: button → clock → day and time → DM at the right moment, once a week, only if not capped', async () => {
    const x = setup();
    assert.match(await x.press('1'), /sent you a DM/);
    assert.match(x.out[0][1], /What is your RuneScape name/);
    assert.match(await x.say('1', '14:35'), /not a RuneScape name/);
    assert.match(await x.say('1', 'Diodegro'), /I look for \*\*Diodegro\*\*[^]*What time is it for you/);
    assert.match(await x.say('1', 'eh?'), /couldn't read that time/);
    assert.match(await x.say('1', '14:35'), /which day/); // UTC+1
    assert.match(await x.say('1', 'thursday'), /couldn't read that/);
    const due = Date.UTC(2027, 0, 7, 19); // Thursday 20:00 at UTC+1
    const ok = await x.say('1', 'thursday 20:00');
    assert.match(ok, /Every \*\*Thursday at 20:00/); assert.ok(ok.includes(`<t:${due / 1000}:F>`)); assert.match(ok, /Diodegro/);
    const n = x.out.length, sent = () => x.out.length - n;
    x.t = due - 60000; await x.f.tick(); assert.equal(sent(), 0);
    x.t = due + 20000; x.boot(); await x.f.tick(); await x.f.tick(); assert.equal(sent(), 1); // also after a restart
    assert.match(x.out.at(-1)[1], /haven't capped yet/);
    assert.ok(JSON.stringify(x.out.at(-1)[2].components.map(q => q.toJSON())).includes(require('../caps').HELP_URL));
    x.boot(); await x.f.tick(); assert.equal(sent(), 1);
    x.t = due + 7 * D + 1000; x.capped = name => /Diodegro/.test(name); await x.f.tick(); assert.equal(sent(), 1); // capped: silent
    x.capped = false; x.t += 60000; await x.f.tick(); assert.equal(sent(), 1);
    x.t = due + 14 * D + 1000; await x.f.tick(); assert.equal(sent(), 2);
  });

  await test('list not readable: waits, then asks instead of claiming; long outage: no late DM', async () => {
    const due = Date.UTC(2027, 0, 7, 19);
    const x = setup({ Cap_Player_Reminders: JSON.stringify({ 1: { n: 'A', o: 60, d: 4, m: 1200, s: TUE } }) });
    x.capped = null; x.t = due + H; await x.f.tick(); assert.equal(x.out.length, 0);
    x.t = due + 5 * H; await x.f.tick(); assert.match(x.out[0][1], /can't check/);
    const y = setup({ Cap_Player_Reminders: JSON.stringify({ 1: { n: 'A', o: 60, d: 4, m: 1200, s: TUE } }) });
    y.t = due + 7 * H; await y.f.tick(); assert.equal(y.out.length, 0);
    y.t = due + 1000; y.on = false; await y.f.tick(); assert.equal(y.out.length, 0); // board off
  });

  await test('change, clock change, name, stop; setting it does not fire for a time just past', async () => {
    const x = setup({ Cap_Player_Reminders: JSON.stringify({ 1: { n: 'A', o: 60, d: 4, m: 1200, s: 0 } }) });
    const me = () => JSON.parse(x.raw.Cap_Player_Reminders)[1];
    assert.match(await x.press('1') && x.out.at(-1)[1], /Every \*\*Thursday/);
    assert.match(await x.say('1', 'tuesday 14:00'), /Tuesday at 14:00/);
    const n = x.out.length; await x.f.tick(); assert.equal(x.out.length, n);
    await x.say('1', 'now 15:35'); assert.equal(me().o, 120);
    assert.match(await x.say('1', 'name Dio Degro'), /I look for:\*\* \*\*Dio Degro/); assert.equal(JSON.parse(x.raw.Cap_Names)[1], 'Dio Degro');
    assert.match(await x.say('1', 'name way too long for runescape'), /not a RuneScape name/);
    assert.equal(await x.say('1', 'thanks!'), null); // just chatting: left alone
    x.saveOk = false; assert.match(await x.say('1', 'friday 10:00'), /could not save/); assert.equal(me().d, 2); x.saveOk = true;
    assert.match(await x.press('1', r.STOP_ID), /is off/); assert.equal(me(), undefined);
    assert.equal(await x.say('1', 'friday 10:00'), null); // strangers' DMs are not ours
    assert.equal(await x.say('2', '+20 master'), null);
    x.closed = true; assert.match(await x.press('3'), /can't send you a DM/);
    assert.equal(await x.say('3', '14:35'), null);
  });

  await test('name only: a DM saves it without a reminder; survives restart, stop keeps it, failure keeps the old one', async () => {
    const x = setup(), names = () => JSON.parse(x.raw.Cap_Names || '{}');
    assert.match(await x.say('7', 'name Zezima'), /Saved[^]*Zezima[^]*won't get reminders/);
    assert.deepEqual([names(), x.raw.Cap_Player_Reminders, x.named], [{ 7: 'Zezima' }, undefined, 1]);
    assert.equal(await x.say('7', 'thanks!'), null);
    assert.match(await x.say('8', 'name this is not a name at all'), /not a RuneScape name/); assert.equal(names()[8], undefined);
    x.boot(); assert.deepEqual([x.f.givenName('7'), x.f.nameOf('7'), x.f.givenName('8')], ['Zezima', 'Zezima', '']);
    x.saveOk = false; assert.match(await x.say('7', 'name Other'), /could not save/); assert.equal(x.f.givenName('7'), 'Zezima'); x.saveOk = true;
    assert.match(await x.say('7', 'stop'), /no cap reminder[^]*still use \*\*Zezima/);
    await x.say('7', 'My RS name is Zez-2'); assert.equal(names()[7], 'Zez-2');
    // name known: the button goes straight to the clock; the reminder looks for the given name
    await x.press('7'); assert.match(x.out.at(-1)[1], /I look for \*\*Zez-2[^]*What time/);
    await x.say('7', '13:35'); await x.say('7', 'thursday 20:00');
    const asked = []; x.capped = n => { asked.push(n); return false; };
    x.t = Date.UTC(2027, 0, 7, 20, 1); await x.f.tick(); assert.deepEqual(asked, ['Zez-2']); assert.match(x.out.at(-1)[1], /looked for "Zez-2"/);
    assert.match(await x.say('7', 'stop'), /is off[^]*still use/); assert.equal(names()[7], 'Zez-2');
    // names starting with "Stop" work; a plain stop still stops the talk
    await x.press('9'); await x.say('9', 'Stop Sign'); assert.equal(names()[9], 'Stop Sign');
    await x.press('10'); assert.match(await x.say('10', 'stop'), /no cap reminder/); assert.equal(names()[10], undefined);
  });

  await test('an older reminder without a given name keeps working with its saved name', async () => {
    const x = setup({ Cap_Player_Reminders: JSON.stringify({ 1: { n: 'Dio | Diodegro', o: 0, d: 4, m: 1200, s: TUE } }) });
    assert.deepEqual([x.f.nameOf('1'), x.f.givenName('1')], ['Dio | Diodegro', '']);
    x.capped = n => n === 'Dio | Diodegro'; x.t = Date.UTC(2027, 0, 7, 20, 1); await x.f.tick(); assert.equal(x.out.length, 0);
    assert.match(await x.say('1', 'name Diodegro'), /Every \*\*Thursday/); assert.equal(x.f.nameOf('1'), 'Diodegro');
  });

  await test('command is admin-only until opened; the board card has the button; any source counts as capped', () => {
    assert.ok(r.commandFor({}).default_member_permissions);
    assert.equal(r.commandFor({ Cap_Player_Reminders_Open: true }).default_member_permissions, null);
    const span = { from: TUE - D, to: TUE + 6 * D };
    const rows = [{ name: 'Rs', r: true, t: false, a: null, m: false }, { name: 'Track', r: false, t: true, a: null, m: false }, { name: 'Near', r: false, t: 'near', a: null, m: false }];
    const has = final => JSON.stringify(c.viewPayload(c.weekView({ span, rows, final }, '9', { now: TUE }), '1').components[0].toJSON()).includes(r.OPEN_ID);
    assert.deepEqual([has(false), has(true)], [true, false]);
    let readAt = TUE;
    const b = c.start({ client: { on() {} }, sheet: { getRawSettings: () => ({ Cap_Status_Channel_ID: '77777' }), isAvailable: () => true }, now: () => TUE, weeks: () => ({ live: { span, rows, final: false }, last: null, readAt }) }).forReminders;
    assert.deepEqual(['x | rs', 'track', 'near', 'nobody'].map(b.capped), [true, true, false, false]);
    readAt = TUE - 7 * H; assert.equal(b.capped('rs'), null);
  });

  console.log(`✅ caps-remind: ${passed} tests passed`);
  process.exit(0);
})().catch(err => { console.error(err); process.exit(1); });
