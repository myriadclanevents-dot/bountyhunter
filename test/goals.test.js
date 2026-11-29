const assert = require('node:assert/strict');
const g = require('../goals');

let passed = 0;
const test = (name, fn) => {
  try { fn(); passed++; } catch (err) { console.error(`✗ ${name}`); throw err; }
};

const NOW = Date.parse('2026-11-29T12:00:00Z');
const DAY = 86400000;

function caskets() {
  const { goal, error } = g.newGoal({ id: 'g1', playerId: '1', player: 'Diodegro', slot: 'main', title: '500 of each casket',
    target: 500, partsText: 'Easy, Medium, Hard, Elite, Master', now: NOW - 10 * DAY });
  assert.equal(error, undefined);
  [500, 420, 310, 180, 120].forEach((n, i) => { goal.parts[i].progress = n; });
  return goal;
}
const rax = () => ({ ...g.newGoal({ id: 'g2', playerId: '1', player: 'Diodegro', slot: 'upcoming', title: '5,000 Rax kills', target: 5000, now: NOW - 5 * DAY }).goal, progress: 1140 });
const pet = () => g.newGoal({ id: 'g3', playerId: '1', player: 'Diodegro', slot: 'upcoming', title: 'Vorago pet', target: 0, now: NOW }).goal;

test('numbers: commas, dots, k', () => {
  assert.equal(g.toNumber('1,140'), 1140);
  assert.equal(g.toNumber('1.140'), 1140);
  assert.equal(g.toNumber('1.5', 'k'), 1500);
  assert.equal(g.toNumber('2', 'k'), 2000);
  assert.equal(g.toNumber('200'), 200);
});

test('sub-goals: one target for all, or own targets', () => {
  assert.deepEqual(g.parseParts('easy, hard', 500).parts.map(p => [p.name, p.target]), [['easy', 500], ['hard', 500]]);
  assert.deepEqual(g.parseParts('Easy 500, Hard=300; Elite: 1,000', 0).parts.map(p => [p.name, p.target]), [['Easy', 500], ['Hard', 300], ['Elite', 1000]]);
  assert.match(g.parseParts('easy, hard', 0).error, /needs a number/);
  assert.match(g.parseParts('easy', 5).error, /2 or more/);
  assert.match(g.parseParts('easy, Easy', 5).error, /twice/);
});

test('overall % = average of capped parts; text shows sums when targets match', () => {
  const c = caskets();
  assert.equal(g.percent(c), 61);
  assert.equal(g.progressText(c), '1,530/2,500');
  c.parts[0].progress = 5000; // extra easies don't count
  assert.equal(g.percent(c), 61);
  const mixed = g.newGoal({ id: 'x', playerId: '1', player: 'a', slot: 'main', title: 't', partsText: 'A 10, B 20', now: NOW }).goal;
  mixed.parts[0].progress = 10;
  assert.equal(g.progressText(mixed), '1/2 parts');
  assert.equal(g.percent(mixed), 50);
});

test('DM: "update progress main goal: +20 master caskets"', () => {
  const r = g.parseUpdate('update progress main goal: +20 master caskets', [caskets(), rax()]);
  assert.deepEqual(r.changes, [{ goalId: 'g1', part: 4, mode: 'add', amount: 20 }]);
});

test('DM: "update progress main goal 200 total master caskets" sets the total', () => {
  const r = g.parseUpdate('update progress main goal 200 total master caskets', [caskets()]);
  assert.deepEqual(r.changes, [{ goalId: 'g1', part: 4, mode: 'set', amount: 200 }]);
});

test('DM: short names, = and several parts in one message', () => {
  assert.deepEqual(g.parseUpdate('=200 el', [caskets()]).changes[0], { goalId: 'g1', part: 3, mode: 'set', amount: 200 });
  assert.equal(g.parseUpdate('+5 med', [caskets()]).changes[0].part, 1);
  assert.equal(g.parseUpdate('+3 elites', [caskets()]).changes[0].part, 3);
  assert.equal(g.parseUpdate('+1 easies', [caskets()]).changes[0].part, 0);
  const multi = g.parseUpdate('+20 master, +5 elite and +3 hard', [caskets()]).changes;
  assert.deepEqual(multi.map(c => [c.part, c.amount]), [[4, 20], [3, 5], [2, 3]]);
});

test('DM: unclear messages get a question back, not a guess', () => {
  assert.match(g.parseUpdate('200', [caskets()]).ask, /Add 200 or set the total/);
  assert.match(g.parseUpdate('+20', [caskets()]).ask, /Which part/);
  assert.match(g.parseUpdate('hello', [caskets()]).ask, /didn't find a number/);
  assert.match(g.parseUpdate('+20', []).ask, /goal set/);
  assert.match(g.parseUpdate('+1', [{ ...pet(), slot: 'main' }]).ask, /goal done/);
});

test('DM: naming an upcoming goal updates that one instead', () => {
  const r = g.parseUpdate('+50 rax', [caskets(), rax()]);
  assert.deepEqual(r.changes, [{ goalId: 'g2', part: -1, mode: 'add', amount: 50 }]);
  // a plain counter main goal: "+12" just works
  const simple = { ...rax(), slot: 'main' };
  assert.deepEqual(g.parseUpdate('+12', [simple]).changes, [{ goalId: 'g2', part: -1, mode: 'add', amount: 12 }]);
  assert.equal(g.parseUpdate('total 2,000', [simple]).changes[0].amount, 2000);
  assert.equal(g.parseUpdate('-10 oops', [simple]).changes[0].mode, 'sub');
});

test('apply: before → after, milestones, finished parts, never below 0', () => {
  const c = caskets();
  const r = g.applyChanges(c, [{ part: 4, mode: 'add', amount: 20 }], NOW);
  assert.deepEqual(r.lines, ['Master 120 → 140/500']);
  assert.equal(c.parts[4].progress, 120, 'input untouched');
  assert.equal(r.afterPct, 62);
  assert.deepEqual(r.crossed, []);

  const half = g.applyChanges({ ...rax(), progress: 2400 }, [{ part: -1, mode: 'add', amount: 200 }], NOW);
  assert.deepEqual(half.crossed, [50]);
  const again = g.applyChanges({ ...half.goal, progress: 2400 }, [{ part: -1, mode: 'add', amount: 200 }], NOW);
  assert.deepEqual(again.crossed, [], 'a milestone is only posted once');

  const fin = g.applyChanges(c, [{ part: 1, mode: 'set', amount: 500 }], NOW);
  assert.deepEqual(fin.partsFinished, ['Medium']);
  assert.equal(g.applyChanges(c, [{ part: 4, mode: 'sub', amount: 999 }], NOW).goal.parts[4].progress, 0);

  const all = g.applyChanges(c, [0, 1, 2, 3, 4].map(part => ({ part, mode: 'set', amount: 500 })), NOW);
  assert.equal(all.complete, true);
  assert.deepEqual(all.crossed, [], 'no 75% post when it jumps to 100%');
});

test('board: main goals only, newest update first, parts line under', () => {
  const c = caskets();
  const r = { ...rax(), slot: 'main', player: 'Donini', playerId: '2', updatedAt: NOW };
  const lines = g.boardLines([c, r, { ...pet(), playerId: '3' }], NOW);
  assert.match(lines[0], /MYRIAD GOAL WHITEBOARD · updated 29 Nov/);
  assert.match(lines[2], /^Donini/);
  assert.match(lines[3], /^Diodegro\s+500 of each casket\s+██████░░░░  1,530\/2,500 +\(61%\)/);
  assert.equal(lines[4].trim(), 'Easy 500 ✓ · Medium 420 · Hard 310 · Elite 180 · Master 120');
  assert.equal(lines.length, 5);
  const msgs = g.boardMessages([c], NOW);
  assert.equal(msgs.length, 1);
  assert.ok(msgs[0].startsWith('```'));
});

test('board splits into several messages when long', () => {
  const many = Array.from({ length: 80 }, (_, i) => ({ ...rax(), id: 'r' + i, playerId: String(i), player: 'Player' + i, slot: 'main' }));
  const msgs = g.boardMessages(many, NOW);
  assert.ok(msgs.length >= 3);
  assert.ok(msgs.every(m => m.length <= 2000));
});

test('view: main with part bars, upcoming, completed', () => {
  const done = { ...pet(), id: 'g9', status: 'done', doneAt: Date.parse('2026-10-03T00:00:00Z') };
  const v = g.viewText('Diodegro', [caskets(), rax(), done], NOW);
  assert.match(v, /Main: {6}500 of each casket · 1,530\/2,500 \(61%\) · updated 10 days ago/);
  assert.match(v, /Master {2}██░░░░░░░░ {2}120\/500/);
  assert.match(v, /Upcoming: {2}1\. 5,000 Rax kills · 1,140\/5,000 \(22%\)/);
  assert.match(v, /Completed: Vorago pet \(Oct 2026\)/);
});

test('sheet rows round-trip', () => {
  const c = caskets();
  c.milestones = [25, 50];
  const row = g.toRow(c);
  assert.equal(row.parts, 'Easy 500/500; Medium 420/500; Hard 310/500; Elite 180/500; Master 120/500');
  const back = g.fromRow(row);
  assert.deepEqual(back.parts, c.parts);
  assert.deepEqual(back.milestones, [25, 50]);
  assert.equal(g.percent(back), 61);
  assert.equal(g.fromRow({ goalId: '', playerId: '1' }), null);
});

test('brag line and settings', () => {
  const c = caskets();
  assert.equal(g.bragLine(c, NOW), '500 of each casket · 1,530/2,500 in 10 days');
  const s = g.readSettings({ Whiteboard_Channel_ID: 'https://discord.com/channels/1/123456789', Whiteboard_Message_ID: '111111, 222222' });
  assert.equal(s.boardChannelId, '123456789');
  assert.deepEqual(s.boardMessageIds, ['111111', '222222']);
  assert.equal(s.maxUpcoming, 5);
});

test('names: formatting characters removed (board code block stays intact)', () => {
  const x = g.newGoal({ id: 'x', playerId: '1', player: 'Bob`', slot: 'main', title: '```**500** <@1> ~~caskets~~', target: 5, now: NOW }).goal;
  assert.equal(x.title, '500 @1 caskets');
  assert.equal(x.player, "Bob'");
  assert.equal(g.fromRow({ ...g.toRow(x), title: 'a`b' }).title, 'ab');
  assert.equal(g.newGoal({ id: 'x', playerId: '1', player: 'a', slot: 'main', title: '```', target: 5, now: NOW }).error, 'Give your goal a name.');
});

test('sub-goals typed with spaces instead of commas: clear hint', () => {
  assert.match(g.parseParts('Easy Medium Hard', 500).error, /Separate sub-goals with commas/);
  assert.match(g.parseParts('Easy 500 Hard 300', 0).error, /Separate sub-goals with commas/);
});

test('typo-sized numbers are flagged, normal ones are not', () => {
  const c = caskets(); // Master 120/500
  assert.deepEqual(g.suspicious(c, [{ part: 4, mode: 'add', amount: 5000 }]), ['+5,000 Master (target 500)']);
  assert.deepEqual(g.suspicious(c, [{ part: 4, mode: 'add', amount: 50 }]), []);
  assert.deepEqual(g.suspicious(c, [{ part: 4, mode: 'set', amount: 600 }]), [], 'a bit over target is fine');
  assert.deepEqual(g.suspicious(c, [{ part: 4, mode: 'set', amount: 1200 }]), ['=1,200 Master (target 500)']);
  assert.deepEqual(g.suspicious({ ...rax(), slot: 'main' }, [{ part: -1, mode: 'add', amount: 300 }]), []);
});

console.log(`✓ goals: ${passed} tests passed`);
