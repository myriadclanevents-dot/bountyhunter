/**
 * Bounty Hunter — Google Sheet back end + setup.
 *
 * ONE-TIME INSTALL (replaces the old setup script):
 *   1. Extensions → Apps Script. Delete everything in the editor, paste this file, Save.
 *   2. Run "setupBountyHunter" once (adds the new Drops tab; existing tabs are not touched).
 *   3. Deploy → New deployment → type "Web app"
 *        Execute as: Me      Who has access: Anyone
 *      Copy the URL ending in /exec — that is the bot's SHEET_URL.
 *
 * After pasting a NEWER version of this file later: Deploy → Manage deployments →
 * ✏️ edit → Version: "New version" → Deploy. (Same URL, the bot keeps working.)
 *
 * The bot reads and writes columns BY HEADER NAME, so admins may reorder
 * columns or add their own. Bot-written columns that are missing are added
 * automatically on the first write.
 */

var ADMIN_COLOR = '#FFF2CC'; // yellow = admins fill in
var BOT_COLOR = '#E7E9EE';   // grey   = the bot writes
var HEAD_FONT = '#1C2230';

// field, header, kind (date = timestamp, day = date only, id = Discord id kept as text)
var TABS = {
  submissions: { name: 'Submissions', cols: [
    ['submittedAt', 'Submitted (UTC)', 'date', 'When the screenshot was posted'],
    ['approvedAt', 'Approved (UTC)', 'date', 'When the admin reacted'],
    ['weekOf', 'Week Of', 'day', 'Which bounty (its Monday)'],
    ['part', 'Part', '', 'Which part of the bounty (1, 2, 3)'],
    ['item', 'Item', '', 'The item it was approved as'],
    ['player', 'Player', '', 'Discord display name'],
    ['playerId', 'Player ID', 'id', 'Discord user id'],
    ['approver', 'Approver', '', 'Admin who reacted'],
    ['approverId', 'Approver ID', 'id', 'Discord user id of the admin'],
    ['messageLink', 'Message Link', '', 'Link to the Discord message'],
    ['messageId', 'Message ID', 'id', 'Discord message id'],
    ['status', 'Status', '', 'approved / void. The LAST row for a message wins.']
  ]},
  points: { name: 'Points', cols: [
    ['time', 'Time (UTC)', 'date', 'When the points changed'],
    ['player', 'Player', '', 'Discord display name'],
    ['playerId', 'Player ID', 'id', 'Discord user id'],
    ['change', 'Change', '', 'Points added (+) or spent/removed (−)'],
    ['type', 'Type', '', 'first claim / claim / shop / wheel / donation / gift / sponsor / duel / admin / void'],
    ['detail', 'Detail', '', 'Which bounty, shop item or reason'],
    ['by', 'By', '', 'Admin who approved or gave the points'],
    ['weekOf', 'Week Of', 'day', 'Bounty week, for claims'],
    ['ref', 'Ref', '', 'Links a claim to its void, or a shop line to its purchase'],
    ['opId', 'Op ID', '', 'Unique id of this write (stops a retried write counting twice)']
  ]},
  purchases: { name: 'Purchases', cols: [
    ['time', 'Time (UTC)', 'date', 'When it was bought'],
    ['player', 'Player', '', 'Discord display name'],
    ['playerId', 'Player ID', 'id', 'Discord user id'],
    ['item', 'Item', '', 'Shop item'],
    ['cost', 'Cost', '', 'Points spent'],
    ['deliveredBy', 'Delivered By', '', 'Admin who reacted ✅ in the admin channel'],
    ['deliveredAt', 'Delivered (UTC)', 'date', 'When it was delivered'],
    ['id', 'Purchase ID', '', 'Unique purchase id'],
    ['adminMessageId', 'Admin Message ID', 'id', 'The ping in the admin channel'],
    ['message', 'Message', '', 'What the player wrote with a donation to the clan']
  ]},
  players: { name: 'Players', cols: [
    ['player', 'Player', '', 'Discord display name'],
    ['playerId', 'Player ID', 'id', 'Discord user id'],
    ['wallet', 'Wallet', '', 'Spendable points (goes down when buying)'],
    ['earned', 'Earned', '', 'All points ever earned (never goes down)'],
    ['month', 'This Month', '', 'Points earned this calendar month (UTC)'],
    ['claims', 'Claims', '', 'Bounties completed'],
    ['firsts', 'First Claims', '', 'Bounties claimed first']
  ]},
  // The LIST of bounties. The bot picks one at random each week (see History).
  bounties: { name: 'Bounties', cols: [
    ['weekOf', 'Week Of', 'day', 'OPTIONAL. Leave EMPTY: the bot picks bounties in random order\n(a boss never comes back within Repeat_Cooldown_Weeks weeks).\nType a Monday date to force this bounty that week.'],
    ['boss', 'Boss', '', ''],
    ['firstPoints', 'First Points', '', ''],
    ['laterPoints', 'Later Points', '', ''],
    ['active', 'Active', '', 'TRUE = can be picked. FALSE = skipped'],
    ['notes', 'Notes', '', ''],
    ['codeWord', 'Code Word', '', 'Usually leave EMPTY: the bot picks a new secret word every week.\nA word typed here is used EVERY time this bounty comes up.'],
    ['grand', 'Grand Bounty', '', 'OPTIONAL column. TRUE = this bounty is a Grand Bounty (big GP prize for the first finisher).\nWhen this column exists, ONLY ticked bounties are Grand Bounties.\nNo column = bounties with First Points >= Grand_Bounty_Min_First_Points.']
  ]},
  // One row per week, written by the bot: what went up (a copy), or a player's pick waiting for Monday.
  history: { name: 'History', cols: [
    ['weekOf', 'Week Of', 'day', 'Which week (its Monday)'],
    ['boss', 'Boss', '', ''],
    ['firstPoints', 'First Points', '', ''],
    ['laterPoints', 'Later Points', '', ''],
    ['part1', 'Part 1', '', ''], ['part2', 'Part 2', '', ''], ['part3', 'Part 3', '', ''],
    ['part4', 'Part 4', '', ''], ['part5', 'Part 5', '', ''], ['part6', 'Part 6', '', ''],
    ['codeWord', 'Code Word', '', ''],
    ['grand', 'Grand Bounty', '', 'TRUE = this week was a Grand Bounty (copied when posted)'],
    ['chosenBy', 'Chosen By', '', 'Player who bought "Pick next week\'s bounty" (empty = random)'],
    ['chosenById', 'Chosen By ID', 'id', 'Discord user id of that player'],
    ['postedAt', 'Posted At (UTC)', 'date', 'Empty = a pick waiting for Monday'],
    ['messageId', 'Message ID', 'id', 'The bounty post']
  ]},
  shop: { name: 'Shop', cols: [
    ['item', 'Item', '', ''], ['cost', 'Cost', '', ''], ['stock', 'Stock', '', ''],
    ['active', 'Active', '', ''], ['description', 'Description', '', ''], ['deliveredHow', 'Delivered How', '', '']
  ]},
  wheel: { name: 'Wheel', cols: [
    ['prize', 'Prize', '', 'What the player wins, as shown on the wheel (e.g. "+20 pts", "5m GP")'],
    ['weight', 'Weight', '', 'Relative chance. Weights 40 / 10 / 1 = 40:10:1. If they add up to 100 they are percentages. 0 = off'],
    ['kind', 'Kind', '', 'points = added to the wallet automatically\nitem = an admin delivers it (ping in the shop admin channel)\nnothing = no prize\nEmpty: points if Points > 0, else item'],
    ['points', 'Points', '', 'Only for Kind "points": how many points go into the wallet'],
    ['active', 'Active', '', 'TRUE/FALSE. Empty = on'],
    ['description', 'Description', '', 'Optional short text shown next to the prize in /bhspin']
  ]},
  drops: { name: 'Drops', cols: [['boss', 'Boss', '', ''], ['item', 'Item', '', '']] },
  approvers: { name: 'Approvers', cols: [['id', 'Discord User ID', 'id', ''], ['name', 'Name', '', '']] },
  settings: { name: 'Settings', cols: [['key', 'Setting', '', ''], ['value', 'Value', '', ''], ['meaning', 'Meaning', '', '']] },
  // Goal whiteboard: one row per goal, kept up to date by the bot.
  goals: { name: 'Goals', cols: [
    ['goalId', 'Goal ID', '', 'Unique id (the bot finds the row by it)'],
    ['player', 'Player', '', 'Discord display name'],
    ['playerId', 'Player ID', 'id', 'Discord user id'],
    ['slot', 'Slot', '', 'main = on the whiteboard, upcoming = next in line'],
    ['title', 'Goal', '', 'What the player is going for'],
    ['target', 'Target', '', 'Number to reach. Empty = a yes/no goal (e.g. a pet) or a goal with sub-goals'],
    ['progress', 'Progress', '', 'Where the player is now (goals without sub-goals)'],
    ['parts', 'Sub-goals', '', 'Name progress/target, separated by ; e.g. "Easy 500/500; Medium 420/500"'],
    ['status', 'Status', '', 'active / done / dropped'],
    ['createdAt', 'Created (UTC)', 'date', ''],
    ['updatedAt', 'Updated (UTC)', 'date', 'Last progress update'],
    ['doneAt', 'Done (UTC)', 'date', ''],
    ['milestones', 'Milestones Posted', '', '25,50,75 = already announced (never twice)'],
    ['comment', 'Comment', '', 'What the player wrote when finishing']
  ]},
  goalLog: { name: 'Goal Log', cols: [
    ['time', 'Time (UTC)', 'date', ''],
    ['player', 'Player', '', 'Discord display name'],
    ['playerId', 'Player ID', 'id', 'Discord user id'],
    ['goalId', 'Goal ID', '', 'Row in the Goals tab'],
    ['title', 'Goal', '', ''],
    ['action', 'Action', '', 'set / add / update / undo / promote / done / drop'],
    ['detail', 'Detail', '', 'e.g. "Master 120 → 140/500"'],
    ['via', 'Via', '', 'command / dm / button'],
    ['opId', 'Op ID', '', 'Unique id of this write (stops a retried write counting twice)']
  ]},
  // Citadel cappers log (separate feature, caps.js): one row per citadel week, kept up to date by the bot.
  cappers: { name: 'Cappers', cols: [
    ['weekId', 'Week ID', '', 'Unique id of the week (the bot finds the row by it)'],
    ['status', 'Status', '', 'live = this week, still updating / final = the week is over (a fixed record)'],
    ['start', 'Week Start (UTC)', 'date', 'When the bot saw the week start (first read after the citadel reset)'],
    ['end', 'Week End (UTC)', 'date', 'When the bot saw the reset (empty while live)'],
    ['count', 'Cappers', '', 'How many members capped'],
    ['names', 'Names', '', 'Everyone who capped, alphabetical, separated by commas'],
    ['winners', 'Raffle Winners', '', 'Drawn with the 🎲 button or /caps draw, in order'],
    ['partial', 'Partial', '', 'TRUE = the bot started tracking mid-week (caps before that are missing)']
  ]},
  // Who put a name on (or took it off) the cappers list by hand: /caps add and /caps remove.
  capLog: { name: 'Cap Log', cols: [
    ['time', 'Time (UTC)', 'date', 'When the admin used the command'],
    ['admin', 'Admin', 'id', 'Server name of the admin who did it'],
    ['action', 'Action', '', 'added / removed'],
    ['player', 'Player', 'id', 'RuneScape name as the admin typed it'],
    ['week', 'Cap Week Start (UTC)', 'date', 'Which citadel week it was for'],
    ['adminId', 'Admin ID', 'id', 'Discord user id of the admin'],
    ['opId', 'Op ID', 'id', 'Unique id of this line (stops a retried write counting twice)']
  ]}
};

// ===========================================================================
// Web app entry points
// ===========================================================================

function doGet(e) {
  try {
    var type = (e && e.parameter && e.parameter.type) || 'all';
    var config = {
      ok: true,
      bounties: readBounties_(),
      // null (not []) while the History tab doesn't exist yet: the bot then never posts.
      history: SpreadsheetApp.getActiveSpreadsheet().getSheetByName(TABS.history.name) ? readTab_(TABS.history) : null,
      drops: readTab_(TABS.drops),
      shop: readTab_(TABS.shop),
      wheel: readTab_(TABS.wheel),
      approvers: readTab_(TABS.approvers).map(function (r) { return r.id; }).filter(String),
      settings: readSettings_()
    };
    if (type === 'config') return json_(config);
    if (type === 'all') {
      config.submissions = readTab_(TABS.submissions);
      config.points = readTab_(TABS.points);
      config.purchases = readTab_(TABS.purchases);
      config.goals = readTab_(TABS.goals);
      return json_(config);
    }
    return json_({ ok: false, error: 'unknown type ' + type });
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message || err) });
  }
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(25000);
    var p = JSON.parse(e.postData.contents);
    switch (p.action) {
      case 'submission': appendObj_(TABS.submissions, p.row); return json_({ ok: true });
      case 'points': return json_(appendPoints_(p.row));
      case 'buy': return json_(buy_(p));
      case 'transfer': return json_(transfer_(p));
      case 'spend': return json_(spend_(p));
      case 'bountyPosted': return json_(bountyPosted_(p));
      case 'purchaseMessage': return json_(updatePurchase_(p.id, { adminMessageId: p.adminMessageId }));
      case 'purchaseDelivered': return json_(updatePurchase_(p.id, { deliveredBy: p.deliveredBy, deliveredAt: p.deliveredAt }));
      case 'setting': return json_(setSetting_(p.key, p.value));
      case 'players': return json_(writePlayers_(p.rows || []));
      case 'goalSave': return json_(goalSave_(p));
      case 'capWeek': return json_(capWeek_(p.row || {}));
      case 'capLog': return json_(capLog_(p.rows || []));
      default: return json_({ ok: false, error: 'unknown action ' + p.action });
    }
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message || err) });
  } finally {
    try { lock.releaseLock(); } catch (x) {}
  }
}

// ===========================================================================
// Reading
// ===========================================================================

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function norm_(h) { return String(h || '').toLowerCase().replace(/[^a-z0-9]/g, ''); }

function sheet_(spec) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(spec.name);
  if (!sh) {
    sh = ss.insertSheet(spec.name);
    header_(sh, spec.cols.map(function (c) { return [c[1], c[3]]; }), BOT_COLOR);
  }
  return sh;
}

/** field -> column number. With ensure, missing headers are added on the right. */
function columns_(sh, spec, ensure) {
  var width = Math.max(sh.getLastColumn(), 1);
  var heads = sh.getRange(1, 1, 1, width).getValues()[0].map(norm_);
  var map = {};
  spec.cols.forEach(function (c) {
    var i = heads.indexOf(norm_(c[1]));
    if (i === -1 && ensure) {
      width = heads[0] === '' && width === 1 ? 1 : width + 1;
      heads[width - 1] = norm_(c[1]);
      sh.getRange(1, width).setValue(c[1]).setFontWeight('bold').setBackground(BOT_COLOR).setNote(c[3] || '');
      i = width - 1;
    }
    if (i !== -1) map[c[0]] = i + 1;
  });
  return map;
}

function isoDay_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, 'Etc/UTC', 'yyyy-MM-dd');
  var s = String(v || '').trim();
  var m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s); // dd/mm/yyyy typed as text
  if (m) return m[3] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[1]).slice(-2);
  return s;
}

function readTab_(spec) {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(spec.name);
  if (!sh || sh.getLastRow() < 2) return [];
  var map = columns_(sh, spec, false);
  var values = sh.getRange(2, 1, sh.getLastRow() - 1, sh.getLastColumn()).getValues();
  var kinds = {};
  spec.cols.forEach(function (c) { kinds[c[0]] = c[2]; });
  var out = [];
  values.forEach(function (row) {
    if (row.join('') === '') return;
    var obj = {};
    Object.keys(map).forEach(function (f) {
      var v = row[map[f] - 1];
      if (kinds[f] === 'date') v = v instanceof Date ? v.getTime() : (v === '' ? null : Number(v) || null);
      else if (kinds[f] === 'day') v = isoDay_(v);
      else if (kinds[f] === 'id') v = String(v).replace(/^'/, '').trim();
      obj[f] = v;
    });
    out.push(obj);
  });
  return out;
}

function readBounties_() {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(TABS.bounties.name);
  if (!sh || sh.getLastRow() < 2) return [];
  var heads = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  var partCols = [];
  heads.forEach(function (h, i) {
    var m = /^part\s*(\d+)$/i.exec(String(h).trim());
    if (m) partCols.push({ n: Number(m[1]), col: i });
  });
  partCols.sort(function (a, b) { return a.n - b.n; });
  var rows = readTab_(TABS.bounties);
  var raw = sh.getRange(2, 1, sh.getLastRow() - 1, sh.getLastColumn()).getValues().filter(function (r) { return r.join('') !== ''; });
  return rows.map(function (r, i) {
    r.parts = partCols.map(function (p) { return String(raw[i][p.col] || ''); });
    return r;
  });
}

function readSettings_() {
  var out = {};
  readTab_(TABS.settings).forEach(function (r) {
    var k = String(r.key || '').trim();
    if (k) out[k] = r.value instanceof Date ? r.value.toISOString() : r.value;
  });
  return out;
}

// ===========================================================================
// Writing
// ===========================================================================

function cellValue_(kind, v) {
  if (v === null || v === undefined) return '';
  if (kind === 'date') return v === '' ? '' : new Date(Number(v));
  if (kind === 'day') return v ? new Date(String(v) + 'T12:00:00Z') : '';
  if (kind === 'id') return String(v);
  return v;
}

function appendObj_(spec, obj) {
  var sh = sheet_(spec);
  var map = columns_(sh, spec, true);
  var row = sh.getLastRow() + 1;
  var width = sh.getLastColumn();
  var arr = [];
  for (var i = 0; i < width; i++) arr.push('');
  spec.cols.forEach(function (c) {
    var col = map[c[0]];
    if (!col) return;
    var cell = sh.getRange(row, col);
    if (c[2] === 'id') cell.setNumberFormat('@');
    if (c[2] === 'date') cell.setNumberFormat('dd/mm/yyyy hh:mm');
    if (c[2] === 'day') cell.setNumberFormat('dd/mm/yyyy');
    arr[col - 1] = cellValue_(c[2], obj[c[0]]);
  });
  sh.getRange(row, 1, 1, width).setValues([arr]);
  return row;
}

function appendPoints_(row) {
  if (row.opId) {
    var seen = readTab_(TABS.points).some(function (r) { return String(r.opId) === String(row.opId); });
    if (seen) return { ok: true, duplicate: true };
  }
  appendObj_(TABS.points, row);
  return { ok: true };
}

function walletOf_(playerId) {
  var seen = {};
  return readTab_(TABS.points).reduce(function (sum, r) {
    if (String(r.playerId) !== String(playerId)) return sum;
    if (r.opId) { if (seen[r.opId]) return sum; seen[r.opId] = true; }
    return sum + (Number(String(r.change).replace(',', '.')) || 0);
  }, 0);
}

function buy_(p) {
  var sh = sheet_(TABS.shop);
  var map = columns_(sh, TABS.shop, false);
  if (!map.item || !map.cost) return { ok: false, error: 'the Shop tab needs Item and Cost columns' };
  var last = sh.getLastRow();
  if (last < 2) return { ok: false, error: 'the shop is empty' };
  var values = sh.getRange(2, 1, last - 1, sh.getLastColumn()).getValues();
  var want = norm_(p.item);
  for (var i = 0; i < values.length; i++) {
    if (norm_(values[i][map.item - 1]) !== want) continue;
    var active = map.active ? values[i][map.active - 1] : true;
    if (!(active === true || /^(true|yes|1|x)$/i.test(String(active)))) return { ok: false, error: 'that item is not for sale right now' };
    var cost = Number(String(values[i][map.cost - 1]).replace(',', '.'));
    // "Pick next week's bounty": 1 per week, checked here (the Stock cell is not used).
    var stockCell = map.stock && !p.pick ? values[i][map.stock - 1] : '';
    var stock = stockCell === '' ? null : Number(stockCell);
    if (stock !== null && stock <= 0) return { ok: false, error: 'sold out' };
    if (p.pick && findRow_(TABS.history, 'weekOf', p.pick.weekOf)) return { ok: false, error: 'someone already picked the bounty for that week' };
    var wallet = walletOf_(p.playerId);
    if (wallet < cost) return { ok: false, error: 'not enough points (wallet ' + wallet + ', cost ' + cost + ')' };
    if (stock !== null) sh.getRange(i + 2, map.stock).setValue(stock - 1);

    var time = Number(p.time) || Date.now();
    var itemName = String(values[i][map.item - 1]);
    var purchase = { id: 'P' + time, time: time, player: p.player, playerId: p.playerId, item: itemName, cost: cost };
    var history = null;
    if (p.pick) {
      // The boss goes in the Purchases tab (admins) only, never in Points (players see that in /bhme).
      purchase.item += ': ' + p.pick.boss + ' (week of ' + p.pick.weekOf + ')';
      purchase.deliveredBy = 'Bot (automatic)';
      purchase.deliveredAt = time;
      history = historyFields_(p.pick);
      appendObj_(TABS.history, history);
      history.parts = p.pick.parts || [];
    }
    appendObj_(TABS.purchases, purchase);
    var points = { time: time, player: p.player, playerId: p.playerId, change: -cost, type: 'shop', detail: itemName, by: '', ref: purchase.id, opId: p.opId || purchase.id };
    appendObj_(TABS.points, points);
    var win = wheelWin_(p, purchase);
    return { ok: true, purchase: purchase, points: points, stockLeft: stock === null ? null : stock - 1,
      wheelPoints: win.wheelPoints || null, wheelPurchase: win.wheelPurchase || null, history: history };
  }
  return { ok: false, error: 'no shop item called ' + p.item };
}

/** Text typed by a player: stored as plain text, never run as a sheet formula. */
function safeText_(v) {
  var s = String(v === null || v === undefined ? '' : v);
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}

/** Points this player has gifted since weekStart (ms). */
function giftedSince_(playerId, weekStart) {
  var seen = {};
  return readTab_(TABS.points).reduce(function (sum, r) {
    if (String(r.playerId) !== String(playerId) || String(r.type).trim().toLowerCase() !== 'gift') return sum;
    if (r.opId) { if (seen[r.opId]) return sum; seen[r.opId] = true; }
    var change = Number(String(r.change).replace(',', '.')) || 0;
    return change < 0 && Number(r.time) >= weekStart ? sum - change : sum;
  }, 0);
}

/** "Donate to clan" and "Gift to a clannie": every check and write in one locked step. */
function transfer_(p) {
  var kind = p.kind === 'gift' ? 'gift' : 'donate';
  var want = norm_(p.item);
  var item = readTab_(TABS.shop).filter(function (r) { return norm_(r.item) === want; })[0];
  if (!item || norm_(item.deliveredHow) !== kind) return { ok: false, error: 'that option is not set up in the shop' };
  if (!(item.active === true || /^(true|yes|1|x)$/i.test(String(item.active)))) return { ok: false, error: 'that option is not available right now' };
  var cost = Number(String(item.cost).replace(',', '.'));
  if (!(cost > 0)) return { ok: false, error: 'that option has no minimum set in the Cost column' };
  var min = Math.max(1, Math.ceil(cost));
  var amount = Number(p.amount);
  if (Math.floor(amount) !== amount || amount < min) return { ok: false, error: 'the minimum is ' + min + ' pts' };
  var wallet = walletOf_(p.playerId);
  if (wallet < amount) return { ok: false, error: 'not enough points (wallet ' + wallet + ')' };

  var time = Number(p.time) || Date.now();
  var opId = p.opId || String(time);
  var row = function (playerName, playerId, change, type, detail, ref, op) {
    return { time: time, player: safeText_(playerName), playerId: playerId, change: change, type: type, detail: detail, by: '', ref: ref, opId: op };
  };

  if (kind === 'donate') {
    var id = 'D' + time;
    var purchase = { id: id, time: time, player: safeText_(p.player), playerId: p.playerId, item: String(item.item).trim(), cost: amount,
      deliveredBy: 'Bot (automatic)', deliveredAt: time, message: safeText_(p.message) };
    var paid = row(p.player, p.playerId, -amount, 'donation', 'Donation to the clan', id, opId);
    appendObj_(TABS.purchases, purchase);
    appendObj_(TABS.points, paid);
    return { ok: true, id: id, purchase: purchase, points: [paid], wallet: wallet - amount };
  }

  if (!p.toPlayerId || String(p.toPlayerId) === String(p.playerId)) return { ok: false, error: 'you can only gift to another player' };
  var limit = Number(p.weeklyLimit);
  if (!(limit >= 0)) return { ok: false, error: 'the weekly gift limit is missing' };
  var left = Math.max(0, limit - giftedSince_(p.playerId, Number(p.weekStart) || 0));
  if (amount > left) return { ok: false, error: 'you can only gift ' + left + ' more pts this week' };
  var ref = 'G' + time;
  var sent = row(p.player, p.playerId, -amount, 'gift', 'Gift to ' + p.toPlayer, ref, opId + '-out');
  var received = row(p.toPlayer, p.toPlayerId, amount, 'gift', 'Gift from ' + p.player, ref, opId + '-in');
  appendObj_(TABS.points, sent);
  appendObj_(TABS.points, received);
  return { ok: true, id: ref, points: [sent, received], wallet: wallet - amount, giftLeft: left - amount };
}

/** Sponsor, duel, code word, emoji: checks the Shop row and wallet, then writes one Points row. */
function spend_(p) {
  var how = norm_(p.how);
  if (['sponsor', 'duel', 'codeword', 'emoji'].indexOf(how) === -1) return { ok: false, error: 'unknown shop extra' };
  var want = norm_(p.item);
  var item = readTab_(TABS.shop).filter(function (r) { return norm_(r.item) === want; })[0];
  if (!item || norm_(item.deliveredHow) !== how) return { ok: false, error: 'that option is not set up in the shop' };
  if (!(item.active === true || /^(true|yes|1|x)$/i.test(String(item.active)))) return { ok: false, error: 'that option is not available right now' };
  var cost = Number(String(item.cost).replace(',', '.'));
  if (!(cost > 0)) return { ok: false, error: 'that option has no price in the Cost column' };
  var fixedPrice = how === 'codeword' || how === 'emoji';
  var amount = fixedPrice ? cost : Number(p.amount);
  if (!fixedPrice) {
    var min = Math.max(1, Math.ceil(cost));
    if (Math.floor(amount) !== amount || amount < min) return { ok: false, error: 'the minimum is ' + min + ' pts' };
    if (Number(p.max) > 0 && amount > Number(p.max)) return { ok: false, error: 'the maximum is ' + Number(p.max) + ' pts' };
  }
  var wallet = walletOf_(p.playerId);
  if (wallet < amount) return { ok: false, error: 'not enough points (wallet ' + wallet + ')' };
  var ref = String(p.ref || '');
  if (!ref) return { ok: false, error: 'missing reference' };
  if (p.onceOnly && readTab_(TABS.points).some(function (r) {
    return String(r.ref) === ref && String(r.playerId) === String(p.playerId) && Number(r.change) < 0;
  })) return { ok: false, error: 'you have already paid for this' };

  var time = Number(p.time) || Date.now();
  var type = how === 'sponsor' || how === 'duel' ? how : 'shop';
  var row = { time: time, player: safeText_(p.player), playerId: p.playerId, change: -amount, type: type,
    detail: safeText_(p.detail), by: '', ref: ref, opId: p.opId || ref + ':' + time };
  var purchase = null;
  if (fixedPrice) {
    purchase = { id: 'X' + time, time: time, player: safeText_(p.player), playerId: p.playerId, item: String(item.item).trim(), cost: amount,
      deliveredBy: 'Bot (automatic)', deliveredAt: time, message: safeText_(p.note) };
    appendObj_(TABS.purchases, purchase);
  }
  appendObj_(TABS.points, row);
  return { ok: true, points: row, purchase: purchase, wallet: wallet - amount };
}

/** A bought wheel spin: the prize the bot picked is saved with the purchase. */
function wheelWin_(p, purchase) {
  var w = p.wheel;
  var out = {};
  if (!w) return out;
  var won = Number(w.points) || 0;
  if (w.kind === 'points' && won > 0) {
    out.wheelPoints = { time: purchase.time, player: p.player, playerId: p.playerId, change: won, type: 'wheel', detail: 'Wheel: ' + w.prize, by: '', ref: purchase.id, opId: (p.opId || purchase.id) + '-win' };
    appendObj_(TABS.points, out.wheelPoints);
  } else if (w.kind === 'item') {
    out.wheelPurchase = { id: 'W' + purchase.time, time: purchase.time, player: p.player, playerId: p.playerId, item: String(w.prize), cost: 0 };
    appendObj_(TABS.purchases, out.wheelPurchase);
  }
  return out;
}

function findRow_(spec, field, value) {
  var sh = sheet_(spec);
  var map = columns_(sh, spec, true);
  if (!map[field] || sh.getLastRow() < 2) return null;
  var kind = spec.cols.filter(function (c) { return c[0] === field; })[0][2];
  var vals = sh.getRange(2, map[field], sh.getLastRow() - 1, 1).getValues();
  for (var i = 0; i < vals.length; i++) {
    var v = kind === 'day' ? isoDay_(vals[i][0]) : String(vals[i][0]).replace(/^'/, '').trim();
    if (v === String(value)) return { sh: sh, map: map, row: i + 2 };
  }
  return null;
}

function setFields_(found, spec, fields) {
  spec.cols.forEach(function (c) {
    if (!(c[0] in fields) || !found.map[c[0]]) return;
    var cell = found.sh.getRange(found.row, found.map[c[0]]);
    if (c[2] === 'id') cell.setNumberFormat('@');
    if (c[2] === 'date') cell.setNumberFormat('dd/mm/yyyy hh:mm');
    cell.setValue(cellValue_(c[2], fields[c[0]]));
  });
}

/** A bounty (with a parts list) as History columns (Part 1…Part 6). */
function historyFields_(row) {
  var out = {};
  TABS.history.cols.forEach(function (c) { if (c[0] in row) out[c[0]] = row[c[0]]; });
  (row.parts || []).slice(0, 6).forEach(function (part, i) { out['part' + (i + 1)] = part; });
  return out;
}

/** A bounty went up: fills in its History row (a player's pick) or adds one. */
function bountyPosted_(p) {
  var row = p.row || {};
  if (!row.weekOf) return { ok: false, error: 'no week given' };
  var found = findRow_(TABS.history, 'weekOf', row.weekOf);
  if (!found) { appendObj_(TABS.history, historyFields_(row)); return { ok: true }; }
  var fields = { postedAt: row.postedAt, messageId: row.messageId };
  if (row.codeWord && found.map.codeWord &&
      String(found.sh.getRange(found.row, found.map.codeWord).getValue()).trim() === '') {
    fields.codeWord = row.codeWord;
  }
  setFields_(found, TABS.history, fields);
  return { ok: true };
}

/** Goal whiteboard: saves a goal's row (adds it, or overwrites the row with that Goal ID) + a Goal Log line. */
function goalSave_(p) {
  var row = p.row || {};
  if (!row.goalId) return { ok: false, error: 'no goal id' };
  if (p.log && p.log.opId) {
    var seen = readTab_(TABS.goalLog).some(function (r) { return String(r.opId) === String(p.log.opId); });
    if (seen) return { ok: true, duplicate: true };
  }
  var found = findRow_(TABS.goals, 'goalId', row.goalId);
  if (found) setFields_(found, TABS.goals, row);
  else appendObj_(TABS.goals, row);
  if (p.log) appendObj_(TABS.goalLog, p.log);
  return { ok: true };
}

/** Citadel cappers: adds or updates the row of one week (found by Week ID). */
function capWeek_(row) {
  if (!row.weekId) return { ok: false, error: 'no week id' };
  row.weekId = String(row.weekId);
  var found = findRow_(TABS.cappers, 'weekId', row.weekId);
  if (found) setFields_(found, TABS.cappers, row);
  else appendObj_(TABS.cappers, row);
  return { ok: true };
}

/** Citadel cappers: adds the /caps add and remove lines that are not in the Cap Log tab yet. */
function capLog_(rows) {
  var seen = {};
  readTab_(TABS.capLog).forEach(function (r) { seen[String(r.opId)] = true; });
  rows.forEach(function (row) {
    if (!row.opId || seen[row.opId]) return;
    seen[row.opId] = true;
    appendObj_(TABS.capLog, row);
  });
  return { ok: true };
}

function updatePurchase_(id, fields) {
  var found = findRow_(TABS.purchases, 'id', id);
  if (!found) return { ok: false, error: 'no purchase ' + id };
  setFields_(found, TABS.purchases, fields);
  return { ok: true };
}

function setSetting_(key, value) {
  var found = findRow_(TABS.settings, 'key', key);
  if (found) {
    found.sh.getRange(found.row, found.map.value).setNumberFormat('@').setValue(String(value));
  } else {
    appendObj_(TABS.settings, { key: key, value: String(value), meaning: 'Managed by the bot' });
  }
  return { ok: true };
}

function writePlayers_(rows) {
  var spec = TABS.players;
  var sh = sheet_(spec);
  var map = columns_(sh, spec, true);
  var width = sh.getLastColumn();
  if (sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, width).clearContent();
  if (!rows.length) return { ok: true };
  if (map.playerId) sh.getRange(2, map.playerId, rows.length, 1).setNumberFormat('@');
  var out = rows.map(function (r) {
    var arr = [];
    for (var i = 0; i < width; i++) arr.push('');
    spec.cols.forEach(function (c) { if (map[c[0]]) arr[map[c[0]] - 1] = cellValue_(c[2], r[c[0]]); });
    return arr;
  });
  sh.getRange(2, 1, out.length, width).setValues(out);
  return { ok: true };
}

// ===========================================================================
// Setup (run once by hand; safe to run again)
// ===========================================================================

function setupBountyHunter() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  ss.setSpreadsheetTimeZone('Etc/UTC');

  makeDrops_(ss);
  makeWheel_(ss);
  addWheelSettings_();
  var migrated = migrateToRandomOrder_(ss);
  addRandomOrderSettings_();
  addShopExtras_();
  // Bot tabs: create if missing (with their full column set).
  addWhiteboardSettings_();
  ['submissions', 'points', 'purchases', 'players', 'goals', 'goalLog', 'cappers', 'capLog'].forEach(function (k) {
    var spec = TABS[k];
    var existed = !!ss.getSheetByName(spec.name);
    var sh = sheet_(spec);
    columns_(sh, spec, true); // adds any new bot columns (Item, Message ID, Ref, Op ID…)
    if (!existed) {
      sh.protect().setDescription('Written by the bot — do not edit by hand').setWarningOnly(true);
      sh.setTabColor('#9AA2B3');
    }
  });

  var b = ss.getSheetByName('Bounties');
  if (b) {
    // Adds the Code Word column (and any other new one) if it is missing.
    var bmap = columns_(b, TABS.bounties, true);
    if (bmap.codeWord) {
      b.getRange(1, bmap.codeWord).setBackground(ADMIN_COLOR)
        .setNote(TABS.bounties.cols.filter(function (c) { return c[0] === 'codeWord'; })[0][3]);
    }
    if (bmap.grand) {
      // Tick boxes: only ticked bounties are Grand Bounties once this column exists.
      b.getRange(1, bmap.grand).setBackground(ADMIN_COLOR)
        .setNote(TABS.bounties.cols.filter(function (c) { return c[0] === 'grand'; })[0][3]);
      b.getRange(2, bmap.grand, Math.max(b.getLastRow() - 1, 1), 1).insertCheckboxes();
    }
    var heads = b.getRange(1, 1, 1, b.getLastColumn()).getValues()[0];
    heads.forEach(function (h, i) {
      if (/^part\s*\d+$/i.test(String(h).trim())) {
        b.getRange(1, i + 1).setNote(
          'What counts for this part. Separate with commas.\n' +
          '• A boss name from the Drops tab = any drop from that boss (e.g. Kerapac)\n' +
          '• An item name = that item\n' +
          '• Start with "2 of:" to need 2 DIFFERENT items, e.g. "2 of: Kerapac, Nex" (any mix)\n' +
          'No number = 1. Leave empty if not needed.');
      }
    });
  }

  var readMe = ss.getSheetByName('Read Me');
  if (readMe && readMe.getRange(13, 1).getValue() === '') {
    readMe.getRange(13, 1).setValue('Drops tab = every unique per boss. In Bounties, a boss name in a Part cell means "any drop from that boss". "2 of: Kerapac, Nex" = any 2 different items from either boss.');
  }

  SpreadsheetApp.getUi().alert('Bounty Hunter sheet updated.' +
    (migrated ? '\n\nRandom order is ON: the History tab was added, the Week Of dates in Bounties were cleared, ' +
      'and posted weeks were moved to History.' : '') +
    '\n\nNext: Deploy → Manage deployments → ✏️ edit → Version: New version → Deploy.');
}

/**
 * ONE TIME (only while there is no History tab): switches to random order.
 *  - adds the History tab (one row per week, written by the bot)
 *  - copies every posted week from Bounties into History
 *  - clears Week Of in Bounties (empty = random order) and removes the old
 *    Posted At / Message ID columns (that info now lives in History)
 *  - marks the "Pick next week's bounty" shop item (Delivered How = pick)
 */
function migrateToRandomOrder_(ss) {
  if (ss.getSheetByName(TABS.history.name)) return false;
  // A posted bounty needs its week: claims and submissions are saved under it.
  var OLD_CHECK = { name: TABS.bounties.name, cols: TABS.bounties.cols.concat([['postedAt', 'Posted At (UTC)', 'date', '']]) };
  var undated = readTab_(OLD_CHECK).filter(function (r) { return r.postedAt && !r.weekOf; });
  if (undated.length) {
    throw new Error('Not changed: the posted bounty "' + undated[0].boss + '" has an empty Week Of. ' +
      'Type its week back in (the Monday its claims use, e.g. 23/11/2026 for Araxxor) and run setupBountyHunter again.');
  }
  var hist = sheet_(TABS.history);
  hist.protect().setDescription('Written by the bot — do not edit by hand').setWarningOnly(true);
  hist.setTabColor('#9AA2B3');

  var b = ss.getSheetByName(TABS.bounties.name);
  if (b && b.getLastRow() >= 2) {
    var OLD = { name: TABS.bounties.name, cols: TABS.bounties.cols.concat([
      ['postedAt', 'Posted At (UTC)', 'date', ''], ['messageId', 'Message ID', 'id', '']]) };
    var rows = readBounties_();   // with parts
    var old = readTab_(OLD);      // same rows, with Posted At / Message ID
    var map = columns_(b, OLD, false);
    var rowNums = [];
    b.getRange(2, 1, b.getLastRow() - 1, b.getLastColumn()).getValues()
      .forEach(function (r, i) { if (r.join('') !== '') rowNums.push(i + 2); });
    rows.forEach(function (r, i) {
      if (!old[i] || !old[i].postedAt) return;
      appendObj_(TABS.history, historyFields_({
        weekOf: r.weekOf, boss: r.boss, firstPoints: r.firstPoints, laterPoints: r.laterPoints, parts: r.parts,
        codeWord: r.codeWord, postedAt: old[i].postedAt, messageId: old[i].messageId }));
      if (map.codeWord) b.getRange(rowNums[i], map.codeWord).setValue(''); // that word was used: don't reuse it
    });
    if (map.weekOf) {
      b.getRange(2, map.weekOf, b.getLastRow() - 1, 1).clearContent();
      b.getRange(1, map.weekOf).setNote(TABS.bounties.cols[0][3]);
    }
    if (map.codeWord) b.getRange(1, map.codeWord).setNote(TABS.bounties.cols[6][3]);
    if (map.active) b.getRange(1, map.active).setNote(TABS.bounties.cols[4][3]);
    [map.messageId, map.postedAt].filter(Boolean).sort(function (x, y) { return y - x; })
      .forEach(function (c) { b.deleteColumn(c); });
  }

  var shop = ss.getSheetByName(TABS.shop.name);
  if (shop && shop.getLastRow() >= 2) {
    var smap = columns_(shop, TABS.shop, true);
    var vals = shop.getRange(2, 1, shop.getLastRow() - 1, shop.getLastColumn()).getValues();
    vals.forEach(function (r, i) {
      if (!/pick next week/i.test(String(r[smap.item - 1]))) return;
      shop.getRange(i + 2, smap.deliveredHow).setValue('pick');
      if (smap.stock) shop.getRange(i + 2, smap.stock).setValue(''); // the bot allows 1 per week by itself
    });
  }
  return true;
}

function addRandomOrderSettings_() {
  if (!findRow_(TABS.settings, 'key', 'Repeat_Cooldown_Weeks')) {
    appendObj_(TABS.settings, { key: 'Repeat_Cooldown_Weeks', value: '8',
      meaning: 'Random order: number of WEEKS before the same boss can come back (also for a different task of that boss). Default 8' });
  }
  if (!findRow_(TABS.settings, 'key', 'Pick_Options')) {
    appendObj_(TABS.settings, { key: 'Pick_Options', value: '20',
      meaning: '"Pick next week\'s bounty": how many random bounties the buyer chooses from (a number from 1 to 25). Default 20' });
  }
}

/** Goal whiteboard settings (empty channel = that part is off). Never changes a row that exists. */
function addWhiteboardSettings_() {
  [
    ['Whiteboard_Enabled', 'FALSE', 'Goal whiteboard on/off. TRUE = /goal, DM updates and the board work. FALSE = all switched off'],
    ['Whiteboard_Channel_ID', '', 'Goal whiteboard: channel (id or link) for the pinned board. Empty = no board'],
    ['Whiteboard_Milestone_Channel_ID', '', 'Goal whiteboard: channel for 25/50/75% and finished sub-goal posts (main goals only). Empty = no posts'],
    ['Whiteboard_Brag_Channel_ID', '', 'Goal whiteboard: channel for finished goals (Humble Brags). Empty = no posts'],
    ['Whiteboard_Max_Upcoming', '5', 'Goal whiteboard: how many upcoming goals a player may have (0 to 10). Default 5']
  ].forEach(function (x) {
    if (!findRow_(TABS.settings, 'key', x[0])) appendObj_(TABS.settings, { key: x[0], value: x[1], meaning: x[2] });
  });
}

/** Adds the optional extras to the Shop tab, all switched OFF. Never changes a row that exists. */
function addShopExtras_() {
  var extras = [
    ['Clan goal: drop party', 100, 'Donations fill this goal. Cost = the donated points it needs', 'goal'],
    ['Sponsor this bounty', 5, 'Add points to the pot. The first player to claim wins it. Refunded if nobody claims', 'sponsor'],
    ['Bounty duel', 5, 'Challenge a clannie: first of you to claim this bounty takes both stakes', 'duel'],
    ['Choose next week\'s code word', 10, 'Pick the word. The bot adds 2 secret digits when the bounty goes up', 'codeword'],
    ['Winner\'s emoji (30 days)', 15, 'The bot adds your emoji to your approved submissions', 'emoji'],
    ['Choose the next clan event', 75, 'Pick the boss or theme, with admin approval', 'Admin arranges the event'],
    ['Learner session', 30, 'A clan veteran takes you on a teaching trip', 'Admin finds a teacher']
  ];
  var shop = readTab_(TABS.shop);
  extras.forEach(function (x) {
    var special = ['goal', 'sponsor', 'duel', 'codeword', 'emoji'].indexOf(x[3]) !== -1;
    var has = shop.some(function (r) {
      return special ? norm_(r.deliveredHow) === x[3] : norm_(r.item) === norm_(x[0]);
    });
    if (!has) appendObj_(TABS.shop, { item: x[0], cost: x[1], stock: '', active: false, description: x[2], deliveredHow: x[3] });
  });
  [['Gift_Weekly_Limit', '25', 'Gifts: most points one player can send per week (Monday 00:00 UTC). 0 = gifts off'],
    ['Sponsor_Max', '50', 'Sponsor this bounty: most points in one sponsorship'],
    ['Duel_Max_Stake', '25', 'Bounty duel: most points each player can stake']].forEach(function (s) {
    if (!findRow_(TABS.settings, 'key', s[0])) appendObj_(TABS.settings, { key: s[0], value: s[1], meaning: s[2] });
  });
}

function header_(sh, cols, color) {
  var r = sh.getRange(1, 1, 1, cols.length);
  r.setValues([cols.map(function (c) { return c[0]; })]).setBackground(color).setFontWeight('bold').setFontColor(HEAD_FONT);
  r.setNotes([cols.map(function (c) { return c[1] || ''; })]);
  sh.setFrozenRows(1);
  for (var i = 1; i <= cols.length; i++) sh.setColumnWidth(i, 150);
}

function makeWheel_(ss) {
  if (ss.getSheetByName('Wheel')) return;
  var sh = ss.insertSheet('Wheel');
  header_(sh, TABS.wheel.cols.map(function (c) { return [c[1], c[3]]; }), ADMIN_COLOR);
  // Placeholder prizes — weights add up to 100, so they read as percentages.
  var rows = [
    ['+5 pts', 40, 'points', 5, true, ''],
    ['Nothing', 25, 'nothing', '', true, ''],
    ['+20 pts', 15, 'points', 20, true, ''],
    ['5m GP', 15, 'item', '', true, 'Paid in game by an admin'],
    ['Custom Discord role (30 days)', 4, 'item', '', true, 'Your own colour and name'],
    ['JACKPOT: Bond', 1, 'item', '', true, '']
  ];
  sh.getRange(2, 1, rows.length, rows[0].length).setValues(rows);
  sh.setColumnWidth(1, 260);
  sh.setColumnWidth(6, 260);
  sh.getRange(1, 8).setValue('DRAFT — example prizes, change freely').setFontColor('#B4531A').setFontWeight('bold');
  sh.setTabColor('#F1C232');
}

function addWheelSettings_() {
  if (!findRow_(TABS.settings, 'key', 'Wheel_Channel_ID')) {
    appendObj_(TABS.settings, { key: 'Wheel_Channel_ID', value: '',
      meaning: 'Prize wheel: channel or thread id where bought spins are shown. Empty = the submissions channel' });
  }
  // The shop item that spins the wheel: Delivered How = "wheel". Added switched OFF.
  var shop = readTab_(TABS.shop);
  var has = shop.some(function (r) { return /^wheel$/i.test(String(r.deliveredHow || '').trim()); });
  if (!has) {
    appendObj_(TABS.shop, { item: 'Prize wheel spin', cost: 10, stock: '', active: false,
      description: 'Spin the wheel for a random prize', deliveredHow: 'wheel' });
  }
}

function makeDrops_(ss) {
  if (ss.getSheetByName('Drops')) return;
  var sh = ss.insertSheet('Drops');
  header_(sh, [
    ['Boss', 'Boss name. Use this name in a Bounties Part cell to mean "any drop from this boss".'],
    ['Item', 'Exact in-game item name (players type this when they post). One item per row.']
  ], ADMIN_COLOR);
  var list = {
    'Araxxor': ['Spider leg top', 'Spider leg middle', 'Spider leg bottom', "Araxxi's fang", "Araxxi's eye", "Araxxi's web"],
    'Vorago': ['Seismic wand', 'Seismic singularity', 'Tectonic energy'],
    'Raksha': ['Shadow spike', 'Greater Ricochet ability codex', 'Greater Chain ability codex', 'Divert ability codex'],
    'Telos': ['Dormant Zaros godsword', 'Dormant Seren godbow', 'Dormant staff of Sliske'],
    'Kerapac': ["Kerapac's wrist wraps", 'Greater Concentrated Blast ability codex', 'Fractured Armadyl symbol', 'Fractured stabilisation gem', "Staff of Armadyl's fractured shaft"],
    'Nex': ['Torva full helm', 'Torva platebody', 'Torva platelegs', 'Pernix cowl', 'Pernix body', 'Pernix chaps', 'Virtus mask', 'Virtus robe top', 'Virtus robe legs', 'Zaryte bow']
  };
  var rows = [];
  Object.keys(list).forEach(function (boss) { list[boss].forEach(function (it) { rows.push([boss, it]); }); });
  sh.getRange(2, 1, rows.length, 2).setValues(rows);
  sh.setColumnWidth(2, 320);
  sh.getRange(1, 3).setValue('DRAFT — please check every item name against the game').setFontColor('#B4531A').setFontWeight('bold');
  sh.setTabColor('#F1C232');
}
