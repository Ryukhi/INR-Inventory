/* INR Stock v2 4.7.0 — built file: Code.js (shared logic) + src/app-ui.js. Edit those, then run build.py. */
/* =====================================================================
 * INR Stock v2 — Back end (Google Apps Script) + shared logic
 *
 * HOW TO USE
 *  - In Google Apps Script: paste this whole file into Code.gs, run
 *    `setup` once, then Deploy > Web app (Execute as: Me, Access: Anyone).
 *  - In the browser: index.html also loads this file. The pure functions
 *    (stock maths, model building, IDs) are shared, and in Demo mode the
 *    whole API runs locally against browser storage.
 *
 * Sheet layouts are kept identical to the original INR system, so this
 * back end can be pointed at a COPY of the existing spreadsheet.
 * ===================================================================== */

var INR_VERSION = '4.7.0';

/* ---------- Sheet schema (column order = sheet column order) ---------- */
var SCHEMA = {
  Inventory: ['Item ID', 'HO Item ID', 'Device Name', 'Category', 'Buy Price', 'Sell Price',
    'Main Stock', 'Retail Stock', 'Total Stock', 'HO Stock', 'Stock Diff', 'Stock/Month',
    'Exceed %', 'Order Estimate', 'Buy Point', 'Safety Stock', 'Is Free Item', '', '', 'Notes',
    'Company/Vendor', 'Group ID', 'HO Last Checked'],
  Raw_data: ['Date', 'Transaction ID', 'Transaction Type', 'Patient HN', 'Device', 'Quantity',
    'From Location', 'To Location', 'Disease', 'Procedure', 'Shift', 'Tech', 'Complication',
    'Contrast Media', 'Deleted', 'Hold Link'], // Hold Link: see holdStates_
  Groups: ['Group ID', 'Group Name', 'HO Item ID', 'Buy Price', 'Sell Price', 'HO Stock',
    'HO Last Checked', 'Sub Item Order'],
  Others: ['Disease', 'Procedure Types', 'Shift', 'Category', 'Departments'],
  User: ['User name', 'User surname', 'User nickname', 'Position', 'Authorization',
    'Phone number', 'Date of birth'],
  Settings: ['Key', 'Value', 'Updated At'],
  Announcements: ['ID', 'Title', 'Content', 'Priority', 'Badge', 'Updated At', 'Deleted']
};

/* Columns that must be stored as plain text (1-based) so leading zeros survive */
var TEXT_COLUMNS = {
  Inventory: [1, 2], Raw_data: [2, 4, 5], Groups: [1, 3], User: [6, 7], Settings: [2]
};

var LIST_KEYS = ['diseases', 'procedures', 'shifts', 'categories', 'departments'];

var DEFAULT_LISTS = {
  diseases: ['Acute Ischemic Stroke', 'Intracranial Aneurysm', 'Ruptured Aneurysm (SAH)',
    'AVM / dAVF', 'Carotid Stenosis', 'Intracranial Stenosis', 'Vasospasm', 'Tumor', 'Other'],
  procedures: ['Activate INR Code', 'Off case', 'Cerebral Angiogram', 'Mechanical Thrombectomy',
    'Angioplasty', 'Carotid Stenting', 'Intracranial Stenting', 'Coil Embolization',
    'Transarterial Nimodipine', 'Embolization', 'Other'],
  shifts: ['In-time', 'On-call', 'SMC'],
  categories: ['Catheter', 'Guidewire', 'Sheath', 'Stent', 'Coil', 'Microcatheter', 'Balloon',
    'Contrast Media', 'Accessory', 'Other'],
  departments: ['Internal | Angio Suite', 'Internal | CT Room', 'Internal | BIR Room',
    'External | Operating Room (OR)']
};

var PASSCODE_SCOPES = ['settings_access', 'delete_home', 'delete_cases', 'delete_stock',
  'delete_swap', 'delete_assets', 'delete_procurement', 'delete_settings'];

var CATEGORY_PREFIX = {
  'catheter': 'CATH', 'guidewire': 'GW', 'sheath': 'SH', 'stent': 'STENT', 'coil': 'COIL',
  'microcatheter': 'MICRO', 'balloon': 'BALL', 'contrast media': 'CM'
};

var TXN_PREFIX = {
  'Procedure Use': 'USE', 'Stock In': 'RCV', 'Stock Out': 'TRF', 'Adjustment': 'ADJ',
  'Add Device': 'ADD', 'Edit Device': 'EDT', 'HO Check': 'HOC'
};

var AUDIT_TYPES = { 'Add Device': 1, 'Edit Device': 1, 'HO Check': 1 };
var LOCATIONS = ['Main', 'Retail', 'Buffer'];

/* =====================================================================
 * Small helpers (shared)
 * ===================================================================== */
function pad2_(n) { return (n < 10 ? '0' : '') + n; }

function nowParts_() {
  if (typeof Utilities !== 'undefined' && typeof Session !== 'undefined') {
    var tz = Session.getScriptTimeZone() || 'Asia/Bangkok';
    var s = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd-HH-mm-ss').split('-');
    return { y: +s[0], m: +s[1], d: +s[2], H: +s[3], M: +s[4], S: +s[5] };
  }
  var d = new Date();
  return { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate(), H: d.getHours(), M: d.getMinutes(), S: d.getSeconds() };
}

function today_() { var p = nowParts_(); return p.y + '-' + pad2_(p.m) + '-' + pad2_(p.d); }
function nowStamp_() { var p = nowParts_(); return today_() + ' ' + pad2_(p.H) + ':' + pad2_(p.M) + ':' + pad2_(p.S); }
function stamp14_() { var p = nowParts_(); return '' + p.y + pad2_(p.m) + pad2_(p.d) + '-' + pad2_(p.H) + pad2_(p.M) + pad2_(p.S); }
function stamp12_() { var p = nowParts_(); return String(p.y).slice(2) + pad2_(p.m) + pad2_(p.d) + pad2_(p.H) + pad2_(p.M) + pad2_(p.S); }

function num_(v) { var n = Number(v); return isFinite(n) ? n : 0; }
function str_(v) { return v === null || v === undefined ? '' : String(v).trim(); }
function isTrue_(v) { return v === true || String(v).toUpperCase() === 'TRUE'; }
function isDeleted_(v) { return String(v || '').toUpperCase() === 'DELETED'; }

function normDate_(v) {
  if (v instanceof Date) {
    if (typeof Utilities !== 'undefined') {
      return Utilities.formatDate(v, (typeof Session !== 'undefined' && Session.getScriptTimeZone()) || 'Asia/Bangkok', 'yyyy-MM-dd');
    }
    return v.getFullYear() + '-' + pad2_(v.getMonth() + 1) + '-' + pad2_(v.getDate());
  }
  var s = str_(v);
  var m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return m[1] + '-' + pad2_(+m[2]) + '-' + pad2_(+m[3]);
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/); // d/m/yyyy
  if (m) return m[3] + '-' + pad2_(+m[2]) + '-' + pad2_(+m[1]);
  return s;
}

function uniqueId_(base, existing) {
  if (!existing[base]) return base;
  for (var i = 2; i < 1000; i++) { if (!existing[base + '-' + i]) return base + '-' + i; }
  return base + '-' + Math.floor(Math.random() * 1e6);
}

function categoryPrefix_(cat) { return CATEGORY_PREFIX[str_(cat).toLowerCase()] || 'OTH'; }
function isContrast_(cat) { return str_(cat).toLowerCase().indexOf('contrast') >= 0; }

/* Thai fiscal year (Buddhist Era): Oct–Sep */
function fiscalYearBE_(dateStr) {
  var p = normDate_(dateStr).split('-');
  var y = +p[0], m = +p[1];
  return (m >= 10 ? y + 1 : y) + 543;
}

/* =====================================================================
 * Stock engine (shared) — live stock is derived from the Raw_data ledger
 * ===================================================================== */
function applyMovement_(lv, type, qty, from, to) {
  if (type === 'Procedure Use') { if (from === 'Buffer') lv.buffer -= qty; else lv.retail -= qty; return; }
  if (type === 'Stock In') {
    if (from === 'Main') lv.main -= qty;
    else if (from === 'Retail') lv.retail -= qty;
    else if (from === 'Buffer') lv.buffer -= qty;
    if (to === 'Retail') lv.retail += qty;
    else if (to === 'Buffer') lv.buffer += qty;
    else lv.main += qty;
    return;
  }
  if (type === 'Stock Out') {
    if (from === 'Retail') lv.retail -= qty;
    else if (from === 'Buffer') lv.buffer -= qty;
    else lv.main -= qty;
    return;
  }
  if (type === 'Adjustment') {
    var loc = (from === 'Retail' || to === 'Retail') ? 'retail' : ((from === 'Buffer' || to === 'Buffer') ? 'buffer' : 'main');
    lv[loc] += qty;
  }
}

function computeStock_(rawRows) {
  var levels = {};
  for (var i = 0; i < rawRows.length; i++) {
    var r = rawRows[i];
    if (isDeleted_(r[14])) continue;
    var type = str_(r[2]);
    if (AUDIT_TYPES[type]) continue;
    var id = str_(r[4]);
    if (!id) continue;
    var qty = num_(r[5]);
    if (!levels[id]) levels[id] = { main: 0, retail: 0, buffer: 0 };
    applyMovement_(levels[id], type, qty, str_(r[6]), str_(r[7]));
  }
  return levels;
}

/* =====================================================================
 * Model building (shared): raw sheet rows -> objects used by the UI
 * ===================================================================== */
function readLists_(othersRows) {
  var lists = {};
  LIST_KEYS.forEach(function (k, c) {
    lists[k] = [];
    othersRows.forEach(function (r) { var v = str_(r[c]); if (v) lists[k].push(v); });
  });
  if (!lists.shifts.length) lists.shifts = DEFAULT_LISTS.shifts.slice();
  if (!lists.categories.length) lists.categories = DEFAULT_LISTS.categories.slice();
  return lists;
}

function parseOrder_(v) {
  var s = str_(v);
  if (!s) return [];
  try { var a = JSON.parse(s); if (Array.isArray(a)) return a.map(String); } catch (e) { }
  return s.split(',').map(function (x) { return x.trim(); }).filter(Boolean);
}

function txnFromRow_(r, idx) {
  return {
    row: idx, date: normDate_(r[0]), id: str_(r[1]), type: str_(r[2]), hn: str_(r[3]),
    itemId: str_(r[4]), qty: num_(r[5]), from: str_(r[6]), to: str_(r[7]), disease: str_(r[8]),
    procedure: str_(r[9]), shift: str_(r[10]), tech: str_(r[11]), note: str_(r[12]),
    contrast: str_(r[13]), link: str_(r[15])
  };
}

function buildModel_(t) {
  var raw = t.Raw_data || [];
  var levels = computeStock_(raw);

  var groups = {};
  var groupList = [];
  (t.Groups || []).forEach(function (r, idx) {
    var id = str_(r[0]);
    if (!id) return;
    var g = {
      row: idx, groupId: id, name: str_(r[1]), hoId: str_(r[2]), buy: num_(r[3]), sell: num_(r[4]),
      ho: num_(r[5]), hoChecked: normDate_(r[6]), order: parseOrder_(r[7]), members: [],
      main: 0, retail: 0, buffer: 0, total: 0, safety: 0, orderEst: 0
    };
    groups[id] = g; groupList.push(g);
  });

  var items = [];
  var byId = {};
  (t.Inventory || []).forEach(function (r, idx) {
    if (isTrue_(r[17])) return; // legacy virtual parent row
    var name = str_(r[2]);
    var id = str_(r[0]) || ('ITEM-' + (idx + 2));
    if (!name && !str_(r[0])) return;
    var lv = levels[id];
    var main = lv ? lv.main : num_(r[6]);
    var retail = lv ? lv.retail : num_(r[7]);
    var buffer = lv ? lv.buffer : 0;
    var free = isTrue_(r[16]);
    var gid = str_(r[21]);
    var g = groups[gid];
    var total = main + retail;
    var safety = num_(r[15]);
    var orderEst = num_(r[13]);
    var ownHo = free ? 0 : num_(r[9]);
    var it = {
      row: idx, itemId: id, hoId: str_(r[1]), name: name, category: str_(r[3]),
      buy: g ? g.buy : (free ? 0 : num_(r[4])), sell: g ? g.sell : num_(r[5]),
      main: main, retail: retail, buffer: buffer, total: total,
      ownHo: ownHo, ho: g ? 0 : ownHo, diff: (g || free) ? 0 : total - ownHo,
      orderEst: orderEst, safety: safety,
      perMonth: safety > 0 ? total / safety : 0,
      exceed: orderEst > 0 ? (total - orderEst) / orderEst : 0,
      buyPoint: safety * 2, free: free, notes: str_(r[19]), company: str_(r[20]),
      groupId: g ? gid : '', ungrouped: gid === 'UNGROUPED', hoChecked: normDate_(r[22]),
      hasMoves: !!lv
    };
    it.consignmentOnly = it.main === 0 && it.retail === 0 && it.buffer > 0 && it.ownHo === 0 && !it.groupId;
    it.low = it.safety > 0 && it.total <= it.safety;
    items.push(it); byId[id] = it;
    if (g) {
      g.members.push(it);
      g.main += main; g.retail += retail; g.buffer += buffer; g.total += total;
      g.safety += safety; g.orderEst += orderEst;
    }
  });

  groupList.forEach(function (g) {
    g.diff = g.total - g.ho;
    g.low = g.safety > 0 && g.total <= g.safety;
    g.perMonth = g.safety > 0 ? g.total / g.safety : 0;
    g.exceed = g.orderEst > 0 ? (g.total - g.orderEst) / g.orderEst : 0;
    g.buyPoint = g.safety * 2;
    var pos = {};
    g.order.forEach(function (id, i) { pos[id] = i; });
    g.members.sort(function (a, b) {
      var pa = pos[a.itemId] === undefined ? 1e6 : pos[a.itemId];
      var pb = pos[b.itemId] === undefined ? 1e6 : pos[b.itemId];
      return pa - pb || a.name.localeCompare(b.name);
    });
  });

  var txns = [];
  raw.forEach(function (r, idx) {
    if (isDeleted_(r[14])) return;
    if (!str_(r[1]) && !str_(r[2])) return;
    txns.push(txnFromRow_(r, idx));
  });

  var users = [];
  (t.User || []).forEach(function (r, idx) {
    if (!str_(r[0]) && !str_(r[2])) return;
    users.push({
      row: idx, name: str_(r[0]), surname: str_(r[1]), nickname: str_(r[2]), position: str_(r[3]),
      authorization: str_(r[4]), phone: str_(r[5]), dob: normDate_(r[6])
    });
  });

  var announcements = [];
  (t.Announcements || []).forEach(function (r, idx) {
    if (isDeleted_(r[6]) || !str_(r[0])) return;
    announcements.push({ row: idx, id: str_(r[0]), title: str_(r[1]), content: str_(r[2]), priority: num_(r[3]), badge: str_(r[4]) || 'Info', updatedAt: str_(r[5]) });
  });
  announcements.sort(function (a, b) { return a.priority - b.priority; });

  return {
    items: items, itemsById: byId, groups: groupList, groupsById: groups, txns: txns,
    lists: readLists_(t.Others || []), users: users, announcements: announcements
  };
}

/* Store a case item was taken from: Retail unless the line says Buffer */
function useStore_(v) { return str_(v) === 'Buffer' ? 'Buffer' : 'Retail'; }

/* Group cases (Procedure Use rows sharing one transaction ID) */
function buildCases_(txns) {
  var map = {}, list = [];
  txns.forEach(function (x) {
    if (x.type !== 'Procedure Use') return;
    var c = map[x.id];
    if (!c) {
      c = map[x.id] = {
        id: x.id, date: x.date, hn: x.hn, disease: x.disease, procedure: x.procedure,
        procedures: x.procedure.split(',').map(function (s) { return s.trim(); }).filter(Boolean),
        shift: x.shift, tech: x.tech, note: x.note, contrast: x.contrast, lines: []
      };
      list.push(c);
    }
    if (x.itemId) c.lines.push({ itemId: x.itemId, qty: x.qty, row: x.row, from: useStore_(x.from), holdId: x.link });
  });
  list.sort(function (a, b) { return a.date < b.date ? 1 : a.date > b.date ? -1 : (a.id < b.id ? 1 : -1); });
  return list;
}

/* Parse "Name (60 ml, 1 btl); Name2 (...)" contrast summaries */
function parseContrast_(s) {
  var out = [], text = String(s || ''), last = 0, m;
  var re = /\(\s*([\d.]+)\s*ml\s*,\s*([\d.]+)\s*btl\s*\)/gi;
  while ((m = re.exec(text)) !== null) {
    var name = text.slice(last, m.index).replace(/^[\s,;]+/, '').trim();
    out.push({ name: name, ml: num_(m[1]), btl: num_(m[2]) });
    last = re.lastIndex;
  }
  return out;
}

/* =====================================================================
 * Storage adapters
 *   Store.rows(name)            -> array of row arrays (no header)
 *   Store.append(name, rows)
 *   Store.update(name, idx, row)
 *   Store.remove(name, idx)     (physical delete; Inventory/User/Groups only)
 *   Store.replaceAll(name, rows)
 * ===================================================================== */
var Store = null;
// The INR spreadsheet, used when this script is not bound to a sheet (a SPREADSHEET_ID script property overrides it)
var DEFAULT_SPREADSHEET_ID = '1K6YeTjk7QBXoZueysBwYjmHp260eLnnUPYZWNdEVTxY';

function sheetStore_() {
  var memo = {};
  var ss = null;
  function book() {
    if (!ss) {
      ss = SpreadsheetApp.getActiveSpreadsheet();
      if (!ss) {
        var id = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID') || DEFAULT_SPREADSHEET_ID;
        if (!id) throw new Error('No spreadsheet. Bind this script to a sheet or set the SPREADSHEET_ID script property.');
        ss = SpreadsheetApp.openById(id);
      }
    }
    return ss;
  }
  var byName = null;
  function sheet(name, create) {
    var want = name.toLowerCase();
    if (!byName) { byName = {}; book().getSheets().forEach(function (x) { byName[x.getName().trim().toLowerCase()] = x; }); }
    if (byName[want]) return byName[want];
    if (!create) return null;
    var sh = book().insertSheet(name);
    byName[want] = sh;
    sh.getRange(1, 1, 1, SCHEMA[name].length).setValues([SCHEMA[name]]).setFontWeight('bold');
    sh.setFrozenRows(1);
    (TEXT_COLUMNS[name] || []).forEach(function (c) { sh.getRange(1, c, sh.getMaxRows(), 1).setNumberFormat('@'); });
    return sh;
  }
  function width(name) { return SCHEMA[name].length; }
  function clean(name, row) {
    var w = width(name), out = [];
    for (var i = 0; i < w; i++) {
      var v = row[i];
      out.push(v === undefined || v === null ? '' : (v instanceof Date ? normDate_(v) : v));
    }
    return out;
  }
  return {
    sheet: sheet,
    rows: function (name) {
      if (memo[name]) return memo[name];
      var sh = sheet(name, false);
      if (!sh) return (memo[name] = []);
      var vals = sh.getDataRange().getValues(); // one call per sheet
      if (vals.length < 2) return (memo[name] = []);
      return (memo[name] = vals.slice(1).map(function (r) { return clean(name, r); }));
    },
    append: function (name, rows) {
      if (!rows.length) return;
      var sh = sheet(name, true);
      var data = this.rows(name);
      rows = rows.map(function (r) { return clean(name, r); });
      sh.getRange(data.length + 2, 1, rows.length, width(name)).setValues(rows);
      rows.forEach(function (r) { data.push(r); });
    },
    update: function (name, idx, row) {
      var sh = sheet(name, true);
      row = clean(name, row);
      sh.getRange(idx + 2, 1, 1, width(name)).setValues([row]);
      this.rows(name)[idx] = row;
    },
    remove: function (name, idx) {
      sheet(name, true).deleteRow(idx + 2);
      this.rows(name).splice(idx, 1);
    },
    replaceAll: function (name, rows) {
      var sh = sheet(name, true);
      var last = sh.getLastRow();
      if (last >= 2) sh.getRange(2, 1, last - 1, width(name)).clearContent();
      rows = rows.map(function (r) { return clean(name, r); });
      if (rows.length) sh.getRange(2, 1, rows.length, width(name)).setValues(rows);
      memo[name] = rows;
    }
  };
}

/* Browser demo store (localStorage) — used only by index.html in Demo mode */
function memoryStore_(tables, persist) {
  function t(name) { if (!tables[name]) tables[name] = []; return tables[name]; }
  function pad(name, r) { var w = SCHEMA[name].length, o = []; for (var i = 0; i < w; i++) o.push(r[i] === undefined || r[i] === null ? '' : r[i]); return o; }
  return {
    rows: t,
    append: function (n, rows) { rows.forEach(function (r) { t(n).push(pad(n, r)); }); persist && persist(); },
    update: function (n, i, row) { t(n)[i] = pad(n, row); persist && persist(); },
    remove: function (n, i) { t(n).splice(i, 1); persist && persist(); },
    replaceAll: function (n, rows) { tables[n] = rows.map(function (r) { return pad(n, r); }); persist && persist(); }
  };
}

function withLock_(fn) {
  if (typeof LockService === 'undefined') return fn();
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { return fn(); } finally { lock.releaseLock(); }
}

/* =====================================================================
 * Web app entry points (Apps Script)
 * ===================================================================== */
function doGet(e) {
  var action = (e && e.parameter && e.parameter.action) || 'ping';
  return jsonOut_(handle_(action, {}));
}

function doPost(e) {
  var body = {};
  try { body = JSON.parse((e && e.postData && e.postData.contents) || '{}'); } catch (err) {
    return jsonOut_({ success: false, error: 'Bad request body' });
  }
  return jsonOut_(handle_(body.action, body.payload || {}));
}

function jsonOut_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function handle_(action, payload) {
  try {
    if (!Store) Store = sheetStore_();
    var fn = action && action.charAt(0) !== '_' ? API[action] : null;
    if (!fn) return { success: false, error: 'Unknown action: ' + action };
    var res = fn(payload || {}) || {};
    res.success = true;
    return res;
  } catch (err) {
    return { success: false, error: String(err && err.message || err) };
  }
}

/* Run once from the Apps Script editor */
function setup() {
  Store = sheetStore_();
  return API.setup({});
}

/* =====================================================================
 * API (each action receives a payload and returns an object)
 * ===================================================================== */
var READ_TABLES = ['Inventory', 'Raw_data', 'Groups', 'Others', 'User', 'Announcements'];

function tables_() {
  var o = {};
  READ_TABLES.forEach(function (n) { o[n] = Store.rows(n); });
  return o;
}

function ok_(message, extra) {
  var r = { message: message || 'Saved', tables: tables_() };
  if (extra) for (var k in extra) r[k] = extra[k];
  return r;
}

function fail_(msg) { throw new Error(msg); }

function requireUser_(p) { if (!str_(p.user)) fail_('Please choose who is recording this (staff name).'); }

/* ----- passcodes ----- */
function passcodes_() {
  var map = {};
  Store.rows('Settings').forEach(function (r, i) { map[str_(r[0])] = { value: str_(r[1]), row: i }; });
  return map;
}

function defaultPasscode_(scope) { return scope === 'settings_access' ? '0000' : '1234'; }

function checkPasscode_(scope, code) {
  if (PASSCODE_SCOPES.indexOf(scope) < 0) fail_('Unknown passcode scope');
  var map = passcodes_();
  var expected = map[scope] ? map[scope].value : defaultPasscode_(scope);
  if (str_(code) !== expected) fail_('Wrong passcode');
}

/* ----- inventory helpers ----- */
function findRowIndex_(sheet, col, value) {
  var rows = Store.rows(sheet);
  for (var i = 0; i < rows.length; i++) if (str_(rows[i][col]) === str_(value)) return i;
  return -1;
}

function currentModel_() { return buildModel_(tables_()); }

function newTxnId_(type) {
  var existing = {};
  Store.rows('Raw_data').forEach(function (r) { existing[str_(r[1])] = 1; });
  return uniqueId_((TXN_PREFIX[type] || 'TXN') + '-' + stamp14_(), existing);
}

function rawRow_(o) {
  return [o.date || today_(), o.id, o.type, o.hn || '', o.itemId || '', o.qty || 0, o.from || '',
    o.to || '', o.disease || '', o.procedure || '', o.shift || '', o.tech || '', o.note || '',
    o.contrast || '', '', o.link || ''];
}

/* Auto-group: ungrouped items sharing an HO Item ID join/create a group */
function syncAutoGroups_() {
  var inv = Store.rows('Inventory');
  var groups = Store.rows('Groups');
  var groupByHo = {};
  groups.forEach(function (g) { var ho = str_(g[2]); if (ho) groupByHo[ho] = str_(g[0]); });
  var byHo = {};
  inv.forEach(function (r, i) {
    var ho = str_(r[1]);
    if (!ho || str_(r[21]) || isTrue_(r[17])) return;
    (byHo[ho] = byHo[ho] || []).push(i);
  });
  var existing = {};
  groups.forEach(function (g) { existing[str_(g[0])] = 1; });
  Object.keys(byHo).forEach(function (ho) {
    var idxs = byHo[ho];
    var gid = groupByHo[ho];
    if (!gid) {
      if (idxs.length < 2) return;
      var first = inv[idxs[0]];
      gid = uniqueId_('GRP-' + stamp14_(), existing);
      existing[gid] = 1;
      Store.append('Groups', [[gid, str_(first[2]), ho, num_(first[4]), num_(first[5]), num_(first[9]), '', '[]']]);
      groupByHo[ho] = gid;
    }
    idxs.forEach(function (i) { var r = inv[i].slice(); r[21] = gid; Store.update('Inventory', i, r); });
  });
}

/* Push a group's shared prices to member rows */
function propagateGroupPrices_(gid) {
  var gi = findRowIndex_('Groups', 0, gid);
  if (gi < 0) return;
  var g = Store.rows('Groups')[gi];
  Store.rows('Inventory').forEach(function (r, i) {
    if (str_(r[21]) !== gid) return;
    var n = r.slice();
    n[4] = isTrue_(r[16]) ? 0 : num_(g[3]);
    n[5] = num_(g[4]);
    Store.update('Inventory', i, n);
  });
}

var API = {
  ping: function () { return { version: INR_VERSION, time: nowStamp_() }; },

  setup: function () {
    Object.keys(SCHEMA).forEach(function (n) { if (Store.sheet) Store.sheet(n, true); });
    // Seed passcodes
    var pc = passcodes_();
    var add = [];
    PASSCODE_SCOPES.forEach(function (s) { if (!pc[s]) add.push([s, defaultPasscode_(s), nowStamp_()]); });
    if (add.length) Store.append('Settings', add);
    // Seed dropdown lists only if Others is empty
    if (!Store.rows('Others').length) API._writeLists(DEFAULT_LISTS);
    return { message: 'Setup complete', version: INR_VERSION };
  },

  getData: function () {
    // First run on an empty spreadsheet: create the tabs, passcodes and lists automatically
    if (Store.sheet && !Store.sheet('Settings', false)) withLock_(function () { API.setup({}); });
    return { tables: tables_(), version: INR_VERSION };
  },

  /* ---------------- Inventory ---------------- */
  saveItem: function (p) {
    return withLock_(function () {
      requireUser_(p);
      var name = str_(p.name), cat = str_(p.category);
      if (!name) fail_('Device name is required');
      if (!cat) fail_('Category is required');
      var inv = Store.rows('Inventory');
      var isNew = !!p.isNew || !p.itemId;
      var idx = isNew ? -1 : findRowIndex_('Inventory', 0, p.itemId);
      if (!isNew && idx < 0) fail_('Item not found');
      for (var i = 0; i < inv.length; i++) {
        if (i !== idx && str_(inv[i][2]).toLowerCase() === name.toLowerCase()) fail_('Another item already uses the name "' + name + '"');
      }
      var free = !!p.free;
      var model = currentModel_();
      var date = today_();
      var raws = [];
      var row;
      if (isNew) {
        var existing = {};
        inv.forEach(function (r) { existing[str_(r[0])] = 1; });
        var itemId = str_(p.itemId) || uniqueId_(categoryPrefix_(cat) + '-' + stamp12_(), existing);
        if (existing[itemId]) fail_('Item ID already exists');
        row = [itemId, str_(p.hoId), name, cat, free ? 0 : num_(p.buy), num_(p.sell), 0, 0, 0,
          free ? 0 : num_(p.hoStock), 0, 0, 0, num_(p.orderEst), 0, num_(p.safety), free ? 'TRUE' : '',
          '', '', str_(p.notes), str_(p.company), '', ''];
        Store.append('Inventory', [row]);
        var addId = newTxnId_('Add Device');
        raws.push(rawRow_({ date: date, id: addId, type: 'Add Device', itemId: itemId, tech: p.user, note: 'Added: ' + name }));
        var initId = newTxnId_('Stock In');
        if (num_(p.main) > 0) raws.push(rawRow_({ date: date, id: initId, type: 'Stock In', itemId: itemId, qty: num_(p.main), to: 'Main', tech: p.user, note: 'Initial Stock' }));
        if (num_(p.retail) > 0) raws.push(rawRow_({ date: date, id: initId + '-R', type: 'Stock In', itemId: itemId, qty: num_(p.retail), to: 'Retail', tech: p.user, note: 'Initial Stock' }));
        Store.append('Raw_data', raws);
        syncAutoGroups_();
        return ok_('Item added', { itemId: itemId });
      }
      var old = inv[idx];
      row = old.slice();
      row[1] = str_(p.hoId); row[2] = name; row[3] = cat;
      row[4] = free ? 0 : num_(p.buy); row[5] = num_(p.sell);
      row[9] = free ? 0 : num_(p.hoStock); row[13] = num_(p.orderEst); row[15] = num_(p.safety);
      row[16] = free ? 'TRUE' : ''; row[19] = str_(p.notes); row[20] = str_(p.company);
      if (str_(old[1]) !== str_(p.hoId) && str_(old[21]) && str_(old[21]) !== 'UNGROUPED') row[21] = '';
      Store.update('Inventory', idx, row);
      var cur = model.itemsById[str_(old[0])];
      var edtId = newTxnId_('Edit Device');
      raws.push(rawRow_({ date: date, id: edtId, type: 'Edit Device', itemId: old[0], tech: p.user, note: 'Edited: ' + name }));
      if (cur && p.main !== undefined && p.main !== '' && num_(p.main) !== cur.main) {
        raws.push(rawRow_({ date: date, id: newTxnId_('Adjustment'), type: 'Adjustment', itemId: old[0], qty: num_(p.main) - cur.main, from: 'Main', tech: p.user, note: 'Actual: ' + num_(p.main) + ' (edit item)' }));
      }
      if (cur && p.retail !== undefined && p.retail !== '' && num_(p.retail) !== cur.retail) {
        raws.push(rawRow_({ date: date, id: newTxnId_('Adjustment') + '-R', type: 'Adjustment', itemId: old[0], qty: num_(p.retail) - cur.retail, from: 'Retail', tech: p.user, note: 'Actual: ' + num_(p.retail) + ' (edit item)' }));
      }
      Store.append('Raw_data', raws);
      syncAutoGroups_();
      if (str_(row[21]) && str_(row[21]) !== 'UNGROUPED') propagateGroupPrices_(str_(row[21]));
      return ok_('Item updated', { itemId: old[0] });
    });
  },

  deleteItem: function (p) {
    return withLock_(function () {
      checkPasscode_('delete_stock', p.passcode);
      var idx = findRowIndex_('Inventory', 0, p.itemId);
      if (idx < 0) fail_('Item not found');
      var used = Store.rows('Raw_data').some(function (r) {
        return str_(r[4]) === str_(p.itemId) && !isDeleted_(r[14]) && !AUDIT_TYPES[str_(r[2])];
      });
      if (used) fail_('This item has stock movements or cases, so it cannot be deleted (history would lose its name). Adjust its stock to 0 instead.');
      Store.remove('Inventory', idx);
      return ok_('Item deleted');
    });
  },

  setItemFree: function (p) {
    return withLock_(function () {
      var idx = findRowIndex_('Inventory', 0, p.itemId);
      if (idx < 0) fail_('Item not found');
      var r = Store.rows('Inventory')[idx].slice();
      r[16] = p.free ? 'TRUE' : '';
      if (p.free) { r[4] = 0; r[9] = 0; }
      Store.update('Inventory', idx, r);
      return ok_(p.free ? 'Marked as free item' : 'Marked as paid item');
    });
  },

  /* ---------------- Stock movements ----------------
   * payload: { user, date, note, lines:[{itemId, qty, from, to}] }
   * kind 'in'  : external arrival (from '') into Main/Retail/Buffer  -> 'Stock In'
   * kind 'move': between locations                                  -> 'Stock In' with from/to (original convention)
   * kind 'out' : leaves the unit from a location                    -> 'Stock Out'
   */
  stockMove: function (p) {
    return withLock_(function () {
      requireUser_(p);
      var lines = (p.lines || []).filter(function (l) { return str_(l.itemId) && num_(l.qty) > 0; });
      if (!lines.length) fail_('Add at least one item with quantity > 0');
      var model = currentModel_();
      lines.forEach(function (l) { if (!model.itemsById[str_(l.itemId)]) fail_('Unknown item: ' + l.itemId); });
      var type = p.kind === 'out' ? 'Stock Out' : 'Stock In';
      var base = newTxnId_(type);
      var rows = lines.map(function (l, i) {
        var from = p.kind === 'in' ? '' : str_(l.from);
        var to = p.kind === 'out' ? '' : str_(l.to);
        if (p.kind === 'move' && (!from || !to || from === to)) fail_('Choose two different locations to move between');
        return rawRow_({ date: normDate_(p.date) || today_(), id: lines.length > 1 ? base + '-' + (i + 1) : base, type: type, itemId: l.itemId, qty: num_(l.qty), from: from, to: to, tech: p.user, note: str_(p.note) });
      });
      Store.append('Raw_data', rows);
      return ok_(rows.length + ' movement(s) saved');
    });
  },

  /* payload: { user, date, note, lines:[{itemId, location, actual}] } */
  adjust: function (p) {
    return withLock_(function () {
      requireUser_(p);
      var model = currentModel_();
      var base = newTxnId_('Adjustment');
      var rows = [];
      (p.lines || []).forEach(function (l) {
        var it = model.itemsById[str_(l.itemId)];
        if (!it || l.actual === '' || l.actual === undefined || l.actual === null) return;
        var loc = LOCATIONS.indexOf(l.location) >= 0 ? l.location : 'Main';
        var cur = it[loc.toLowerCase()];
        var delta = num_(l.actual) - cur;
        if (delta === 0) return;
        rows.push(rawRow_({ date: normDate_(p.date) || today_(), id: base, type: 'Adjustment', itemId: it.itemId, qty: delta, from: loc, tech: p.user, note: ('Actual: ' + num_(l.actual) + (p.note ? ' — ' + p.note : '')) }));
      });
      if (!rows.length) fail_('No changes: the counts match the system');
      rows.forEach(function (r, i) { if (rows.length > 1) r[1] = base + '-' + (i + 1); });
      Store.append('Raw_data', rows);
      return ok_(rows.length + ' adjustment(s) saved');
    });
  },

  /* payload: { user, lines:[{targetId (item or group id), hoStock}] } */
  hoCheck: function (p) {
    return withLock_(function () {
      requireUser_(p);
      var date = today_();
      var base = newTxnId_('HO Check');
      var rows = [];
      (p.lines || []).forEach(function (l) {
        if (l.hoStock === '' || l.hoStock === undefined || l.hoStock === null) return;
        var id = str_(l.targetId), val = num_(l.hoStock);
        var gi = findRowIndex_('Groups', 0, id);
        var old;
        if (gi >= 0) {
          var g = Store.rows('Groups')[gi].slice();
          old = num_(g[5]); g[5] = val; g[6] = date;
          Store.update('Groups', gi, g);
        } else {
          var ii = findRowIndex_('Inventory', 0, id);
          if (ii < 0) return;
          var r = Store.rows('Inventory')[ii].slice();
          if (isTrue_(r[16])) return;
          old = num_(r[9]); r[9] = val; r[22] = date;
          Store.update('Inventory', ii, r);
        }
        rows.push(rawRow_({ date: date, id: base, type: 'HO Check', itemId: id, tech: p.user, note: 'HO Stock: ' + old + ' -> ' + val + (str_(p.note) ? ' — ' + str_(p.note) : '') }));
      });
      if (!rows.length) fail_('Enter at least one HO count');
      Store.append('Raw_data', rows);
      return ok_('HO stock updated for ' + rows.length + ' item(s)');
    });
  },

  deleteTxn: function (p) {
    return withLock_(function () {
      checkPasscode_(p.scope === 'delete_cases' || p.scope === 'delete_swap' ? p.scope : 'delete_stock', p.passcode);
      var changes = holdMove_(str_(p.txnId), '', []);
      holdCheck_(changes, [], str_(p.txnId));
      applyRaw_(changes);
      var n = API._softDeleteTxn(p.txnId);
      if (!n) fail_('Transaction not found');
      return ok_('Deleted ' + n + ' row(s)');
    });
  },

  _softDeleteTxn: function (txnId) {
    var n = 0;
    Store.rows('Raw_data').forEach(function (r, i) {
      if (str_(r[1]) === str_(txnId) && !isDeleted_(r[14])) {
        var x = r.slice(); x[14] = 'DELETED'; Store.update('Raw_data', i, x); n++;
      }
    });
    if (n) quotaUntrack_(str_(txnId));
    return n;
  },

  /* ---------------- Cases (Procedure Use) ----------------
   * payload: { user, date, hn, disease, shift, procedures[], techs[], notes,
   *            devices:[{itemId, qty, volumeMl, from:'Retail'|'Buffer', holdId}], editOf? , passcode? }
   */
  saveCase: function (p) {
    return withLock_(function () {
      var hn = str_(p.hn);
      if (!hn) fail_('Patient HN is required');
      var procs = (p.procedures || []).map(str_).filter(Boolean);
      if (!procs.length) fail_('Choose at least one procedure');
      var techs = (p.techs || []).map(str_).filter(Boolean);
      if (!techs.length) fail_('Choose at least one technologist');
      var model = currentModel_();
      var devices = (p.devices || []).filter(function (d) { return str_(d.itemId); });
      var contrastParts = [];
      devices.forEach(function (d) {
        var it = model.itemsById[str_(d.itemId)];
        if (!it) fail_('Unknown item: ' + d.itemId);
        if (!(num_(d.qty) > 0)) fail_('Quantity must be more than 0 for ' + it.name);
        d.from = isContrast_(it.category) ? 'Retail' : useStore_(d.from);
        d.holdId = d.from === 'Buffer' ? str_(d.holdId) : '';
        if (isContrast_(it.category)) {
          if (!(num_(d.volumeMl) > 0)) fail_('Enter the volume (ml) used for ' + it.name);
          contrastParts.push(it.name + ' (' + num_(d.volumeMl) + ' ml, ' + num_(d.qty) + ' btl)');
        }
      });
      if (p.editOf) {
        checkPasscode_('delete_cases', p.passcode);
      }
      var id = newTxnId_('Procedure Use');
      var base = {
        date: normDate_(p.date) || today_(), id: id, type: 'Procedure Use', hn: hn, from: 'Retail',
        disease: str_(p.disease), procedure: procs.join(', '), shift: str_(p.shift),
        tech: techs.join(', '), note: str_(p.notes), contrast: contrastParts.join(', ')
      };
      var rows = devices.length ? devices.map(function (d) {
        var o = {}; for (var k in base) o[k] = base[k];
        o.itemId = str_(d.itemId); o.qty = num_(d.qty); o.from = d.from; o.link = d.holdId;
        return rawRow_(o);
      }) : [rawRow_(base)];
      // Exchanges already made for this case's deposit items follow the case to its new number
      var changes = p.editOf ? holdMove_(str_(p.editOf), id, devices) : {};
      holdCheck_(changes, rows, str_(p.editOf));
      if (p.editOf) {
        if (!API._softDeleteTxn(p.editOf)) fail_('Original case not found');
        applyRaw_(changes);
      }
      quotaCheck_(devices);
      Store.append('Raw_data', rows);
      if (devices.length) quotaTrack_(base, devices);
      return ok_(p.editOf ? 'Case updated' : 'Case saved', { txnId: id });
    });
  },

  /* ---------------- Groups ---------------- */
  saveGroup: function (p) {
    return withLock_(function () {
      var name = str_(p.name);
      if (!name) fail_('Group name is required');
      var groups = Store.rows('Groups');
      var idx = p.groupId ? findRowIndex_('Groups', 0, p.groupId) : -1;
      groups.forEach(function (g, i) { if (i !== idx && str_(g[1]).toLowerCase() === name.toLowerCase()) fail_('A group with this name already exists'); });
      var order = JSON.stringify((p.order || []).map(String));
      var gid;
      if (idx < 0) {
        var ex = {}; groups.forEach(function (g) { ex[str_(g[0])] = 1; });
        gid = uniqueId_('GRP-' + stamp14_(), ex);
        Store.append('Groups', [[gid, name, str_(p.hoId), num_(p.buy), num_(p.sell), num_(p.hoStock), '', order]]);
      } else {
        var g = groups[idx].slice();
        gid = str_(g[0]);
        g[1] = name; g[2] = str_(p.hoId); g[3] = num_(p.buy); g[4] = num_(p.sell); g[5] = num_(p.hoStock);
        if (p.order) g[7] = order;
        Store.update('Groups', idx, g);
      }
      (p.memberIds || []).forEach(function (id) { API._assign(id, gid); });
      propagateGroupPrices_(gid);
      return ok_('Group saved', { groupId: gid });
    });
  },

  _assign: function (itemId, gid) {
    var i = findRowIndex_('Inventory', 0, itemId);
    if (i < 0) return;
    var r = Store.rows('Inventory')[i].slice();
    r[21] = gid;
    Store.update('Inventory', i, r);
  },

  assignToGroup: function (p) {
    return withLock_(function () {
      if (findRowIndex_('Groups', 0, p.groupId) < 0) fail_('Group not found');
      API._assign(p.itemId, p.groupId);
      propagateGroupPrices_(p.groupId);
      return ok_('Item added to group');
    });
  },

  removeFromGroup: function (p) {
    return withLock_(function () {
      API._assign(p.itemId, 'UNGROUPED');
      return ok_('Item removed from group');
    });
  },

  deleteGroup: function (p) {
    return withLock_(function () {
      checkPasscode_('delete_settings', p.passcode);
      var idx = findRowIndex_('Groups', 0, p.groupId);
      if (idx < 0) fail_('Group not found');
      var members = Store.rows('Inventory').filter(function (r) { return str_(r[21]) === str_(p.groupId); }).length;
      if (members) fail_('Remove all ' + members + ' item(s) from the group first');
      Store.remove('Groups', idx);
      return ok_('Group deleted');
    });
  },

  /* ---------------- Lists (Others sheet) ---------------- */
  _writeLists: function (lists) {
    var max = 0;
    LIST_KEYS.forEach(function (k) { max = Math.max(max, (lists[k] || []).length); });
    var rows = [];
    for (var i = 0; i < max; i++) rows.push(LIST_KEYS.map(function (k) { return (lists[k] || [])[i] || ''; }));
    Store.replaceAll('Others', rows);
  },

  saveList: function (p) {
    return withLock_(function () {
      if (LIST_KEYS.indexOf(p.key) < 0) fail_('Unknown list');
      var lists = readLists_(Store.rows('Others'));
      var next = (p.list || []).map(str_).filter(Boolean);
      var removed = lists[p.key].filter(function (v) { return next.indexOf(v) < 0; });
      if (removed.length) checkPasscode_('delete_settings', p.passcode);
      lists[p.key] = next;
      API._writeLists(lists);
      return ok_('List saved');
    });
  },

  /* ---------------- Users ---------------- */
  saveUser: function (p) {
    return withLock_(function () {
      var name = str_(p.name), nick = str_(p.nickname);
      if (!name || !nick) fail_('First name and nickname are required');
      var rows = Store.rows('User');
      var idx = p.row === undefined || p.row === null || p.row === '' ? -1 : num_(p.row);
      rows.forEach(function (r, i) { if (i !== idx && str_(r[2]).toLowerCase() === nick.toLowerCase()) fail_('Nickname already used'); });
      var row = [name, str_(p.surname), nick, str_(p.position), str_(p.authorization) || 'Staff', str_(p.phone), str_(p.dob)];
      if (idx < 0) Store.append('User', [row]); else Store.update('User', idx, row);
      return ok_('Staff saved');
    });
  },

  deleteUser: function (p) {
    return withLock_(function () {
      checkPasscode_('delete_settings', p.passcode);
      var rows = Store.rows('User');
      var idx = num_(p.row);
      if (!rows[idx] || str_(rows[idx][2]) !== str_(p.nickname)) fail_('Staff not found (list changed — refresh and try again)');
      Store.remove('User', idx);
      return ok_('Staff deleted');
    });
  },

  /* ---------------- Passcodes ---------------- */
  verifyPasscode: function (p) { checkPasscode_(p.scope, p.passcode); return { message: 'OK' }; },

  updatePasscode: function (p) {
    return withLock_(function () {
      checkPasscode_('settings_access', p.adminPasscode);
      if (PASSCODE_SCOPES.indexOf(p.scope) < 0) fail_('Unknown passcode scope');
      var v = str_(p.newPasscode);
      if (v.length < 4) fail_('Passcode must be at least 4 characters');
      var map = passcodes_();
      if (map[p.scope]) Store.update('Settings', map[p.scope].row, [p.scope, v, nowStamp_()]);
      else Store.append('Settings', [[p.scope, v, nowStamp_()]]);
      return { message: 'Passcode updated' };
    });
  },

  /* ---------------- Announcements ---------------- */
  saveAnnouncement: function (p) {
    return withLock_(function () {
      var title = str_(p.title);
      if (!title) fail_('Title is required');
      var rows = Store.rows('Announcements');
      var stamp = nowStamp_().slice(0, 16);
      var idx = p.id ? findRowIndex_('Announcements', 0, p.id) : -1;
      if (idx < 0) {
        var maxP = 0; rows.forEach(function (r) { if (!isDeleted_(r[6])) maxP = Math.max(maxP, num_(r[3])); });
        var ex = {}; rows.forEach(function (r) { ex[str_(r[0])] = 1; });
        Store.append('Announcements', [[uniqueId_('ANN-' + stamp12_(), ex), title, str_(p.content), maxP + 1, str_(p.badge) || 'Info', stamp, '']]);
      } else {
        var r = rows[idx].slice();
        r[1] = title; r[2] = str_(p.content); r[4] = str_(p.badge) || 'Info'; r[5] = stamp;
        Store.update('Announcements', idx, r);
      }
      return ok_('Announcement saved');
    });
  },

  deleteAnnouncement: function (p) {
    return withLock_(function () {
      checkPasscode_('delete_home', p.passcode);
      var idx = findRowIndex_('Announcements', 0, p.id);
      if (idx < 0) fail_('Announcement not found');
      var r = Store.rows('Announcements')[idx].slice(); r[6] = 'DELETED';
      Store.update('Announcements', idx, r);
      return ok_('Announcement deleted');
    });
  },

  reorderAnnouncements: function (p) {
    return withLock_(function () {
      (p.ids || []).forEach(function (id, n) {
        var idx = findRowIndex_('Announcements', 0, id);
        if (idx < 0) return;
        var r = Store.rows('Announcements')[idx].slice(); r[3] = n + 1;
        Store.update('Announcements', idx, r);
      });
      return ok_('Order saved');
    });
  }
};

/* =====================================================================
 * Round 2 — Swap & Loan, Assets, Procurement
 * (same sheet layouts as the original system)
 * ===================================================================== */
SCHEMA.Exchange_Quotas = ['Quota ID', 'Created Date', 'Physical Item ID', 'Substituted Item ID', 'Total Quota',
  'Current Used', 'Status', 'Notes', 'Case History JSON', 'Deleted'];
SCHEMA.Consignment_Hold = ['Hold ID', 'Date Deposited', 'Vendor Name', 'Contact Person', 'Contact Phone', 'Item ID',
  'Item Name', 'Quantity', 'Status', 'Notes', 'Pickup Date', 'Pickup Rep', 'Deleted'];
SCHEMA.Loans_Transfers = ['Loan ID', 'Date', 'Scope', 'Direction', 'Department', 'Doc No', 'Item ID', 'Item Name',
  'Total Qty', 'Returned Qty', 'Status', 'Notes', 'Return History JSON', 'Tech/Staff', 'Location', 'Deleted'];
SCHEMA.Assets = ['Asset ID', 'Hospital Asset Code', 'Serial Number', 'Asset Name', 'Category', 'Room', 'Status',
  'Photo URL', 'Acquisition Date', 'Warranty Expiration', 'Notes', 'Maintenance History JSON', 'Damage Info JSON',
  'Updated At', 'Deleted'];
SCHEMA.EBidding = ['E-Bidding ID', 'Fiscal Year', 'Status', 'HO Item ID', 'Device Name', 'Unit Price',
  'Budget Plan Quantity', 'E-Bidding Company', 'Remarks', 'Deleted'];
SCHEMA.Contracts = ['Contract Record ID', 'Linked E-Bidding ID', 'Fiscal Year', 'Contract Number', 'Contract Start Date',
  'Contract End Date', 'HO Item ID', 'Device Name', 'Unit Price', 'Company', 'Total Contract Quantity', 'Status',
  'Remarks', 'Deleted'];
SCHEMA.Contract_PO = ['PO Record ID', 'Linked Contract Record ID', 'PO Issue Date', 'Unit Price', 'Ordered Quantity',
  'Status', 'Remarks', 'Deleted'];
SCHEMA.Specific_Purchase = ['Specific Purchase ID', 'PO Issue Date', 'Fiscal Year', 'HO Item ID', 'Device Name',
  'Unit Price', 'Company', 'Budget Plan Quantity', 'Ordered Quantity', 'Status', 'Remarks', 'Deleted'];
SCHEMA.Receiving = ['Receiving ID', 'Source Type', 'Source Record ID', 'Receiving Date', 'HO Item ID', 'Device Name',
  'Unit Price', 'Quantity on Receiving/Disbursement Document', 'Company/Vendor', 'Item ID Allocation',
  'Stock-In Transaction ID', 'Status', 'Remarks', 'Deleted'];

TEXT_COLUMNS.Exchange_Quotas = [1, 3, 4];
TEXT_COLUMNS.Consignment_Hold = [1, 5, 6];
TEXT_COLUMNS.Loans_Transfers = [1, 6, 7];
TEXT_COLUMNS.Assets = [1, 2, 3];
TEXT_COLUMNS.EBidding = [1, 2, 4];
TEXT_COLUMNS.Contracts = [1, 2, 3, 4, 7];
TEXT_COLUMNS.Contract_PO = [1, 2];
TEXT_COLUMNS.Specific_Purchase = [1, 3, 4];
TEXT_COLUMNS.Receiving = [1, 3, 5, 11];

READ_TABLES.push('Exchange_Quotas', 'Consignment_Hold', 'Loans_Transfers', 'Assets', 'EBidding', 'Contracts',
  'Contract_PO', 'Specific_Purchase', 'Receiving');

var LOAN_IN = 'We Borrowed (Inward)', LOAN_OUT = 'They Borrowed (Outward)';
var ASSET_CATEGORIES = ['Medical Device', 'IT & Electronics', 'Furniture & Office', 'General Tools'];
var ASSET_ACTIVE = ['Active', 'Under Repair', 'Standby'];
var ASSET_ARCHIVE = ['Damaged', 'Condemned'];

function parseJson_(v, d) {
  var s = str_(v);
  if (!s) return d;
  try { var x = JSON.parse(s); return x === null || x === undefined ? d : x; } catch (e) { return d; }
}
function rowsOf_(t, name) { return t[name] || []; }
function recIdx_(sheet, id) { var i = findRowIndex_(sheet, 0, id); if (i < 0) fail_('Record not found'); return i; }
function newRecId_(sheet, prefix) {
  var ex = {};
  Store.rows(sheet).forEach(function (r) { ex[str_(r[0])] = 1; });
  return uniqueId_(prefix, ex);
}
function setCols_(sheet, idx, cols) {
  var r = Store.rows(sheet)[idx].slice();
  for (var k in cols) r[+k] = cols[k];
  Store.update(sheet, idx, r);
}
function newRawId_(prefix) {
  var ex = {};
  Store.rows('Raw_data').forEach(function (r) { ex[str_(r[1])] = 1; });
  return uniqueId_(prefix + '-' + stamp14_(), ex);
}
function addDays_(dateStr, n) {
  var p = normDate_(dateStr).split('-');
  var d = new Date(+p[0], +p[1] - 1, +p[2] + n);
  return d.getFullYear() + '-' + pad2_(d.getMonth() + 1) + '-' + pad2_(d.getDate());
}

/* ----- File uploads: Google Drive in Apps Script, inline data in demo ----- */
function assetFolder_() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('ASSET_DRIVE_FOLDER_ID');
  if (id) { try { return DriveApp.getFolderById(id); } catch (e) { } }
  var f = DriveApp.createFolder('INR Assets');
  props.setProperty('ASSET_DRIVE_FOLDER_ID', f.getId());
  return f;
}
function saveUpload_(dataUrl, name) {
  dataUrl = str_(dataUrl);
  if (!dataUrl) return null;
  // Already stored in Supabase Storage by the browser: keep only its path ("sb:folder/file.jpg")
  if (/^sb:[\w\-\/.]+$/.test(dataUrl)) return { fileId: '', fileName: dataUrl.split('/').pop(), mimeType: /\.pdf$/i.test(dataUrl) ? 'application/pdf' : 'image/jpeg', url: dataUrl, viewUrl: dataUrl };
  var m = dataUrl.match(/^data:([^;]+);base64,([\s\S]*)$/);
  if (!m) fail_('Unsupported file');
  var mime = m[1];
  if (!/^image\//.test(mime) && mime !== 'application/pdf') fail_('Only images or PDF files');
  if (m[2].length > 14 * 1024 * 1024) fail_('File is larger than 10 MB');
  if (typeof DriveApp === 'undefined') return { fileId: '', fileName: name, mimeType: mime, url: dataUrl, viewUrl: dataUrl };
  var blob = Utilities.newBlob(Utilities.base64Decode(m[2]), mime, name);
  var f = assetFolder_().createFile(blob);
  f.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  var id = f.getId();
  return {
    fileId: id, fileName: name, mimeType: mime,
    url: /^image\//.test(mime) ? 'https://drive.google.com/thumbnail?id=' + id + '&sz=w1000' : 'https://drive.google.com/file/d/' + id + '/view',
    viewUrl: 'https://drive.google.com/file/d/' + id + '/view'
  };
}

/* ----- Model for round 2 (shared with the browser) ----- */
function buildExt_(t, M) {
  var nameOf = function (id) { var it = M && M.itemsById[id]; return it ? it.name : ''; };
  var today = today_();

  var quotas = [];
  rowsOf_(t, 'Exchange_Quotas').forEach(function (r, idx) {
    if (isDeleted_(r[9]) || !str_(r[0])) return;
    var hist = parseJson_(r[8], []);
    var pieces = {};
    hist.forEach(function (h) { if (h.pieceNo) pieces[h.pieceNo] = 1; });
    var used = hist.length ? Object.keys(pieces).length : num_(r[5]);
    var total = num_(r[4]);
    quotas.push({
      row: idx, id: str_(r[0]), created: normDate_(r[1]), physId: str_(r[2]), subId: str_(r[3]),
      physName: nameOf(str_(r[2])), subName: nameOf(str_(r[3])), total: total, used: used,
      status: used >= total ? 'Completed' : 'Active', notes: str_(r[7]), history: hist
    });
  });

  var holds = [], dues = [], holdById = {}, hst = holdStates_(rowsOf_(t, 'Raw_data'), rowsOf_(t, 'Consignment_Hold'));
  rowsOf_(t, 'Consignment_Hold').forEach(function (r, idx) {
    if (isDeleted_(r[12]) || !str_(r[0])) return;
    holds.push({
      row: idx, id: str_(r[0]), date: normDate_(r[1]), vendor: str_(r[2]), contact: str_(r[3]),
      phone: str_(r[4]).replace(/^'/, ''), itemId: str_(r[5]), itemName: nameOf(str_(r[5])) || str_(r[6]),
      qty: num_(r[7]), status: str_(r[8]) || 'Holding', notes: str_(r[9]), pickupDate: normDate_(r[10]), pickupRep: str_(r[11])
    });
    var h = holds[holds.length - 1], s = hst[h.id];
    holdById[h.id] = h;
    h.items = Object.keys(s.items).map(function (i) { return { itemId: i, name: nameOf(i) || (i === h.itemId ? h.itemName : i), qty: s.items[i] }; });
    h.left = s.items; h.due = s.due; h.used = Object.keys(s.uses).length > 0;
    Object.keys(s.uses).forEach(function (k) {
      var u = s.uses[k];
      if (u.used > u.done) dues.push({ holdId: h.id, vendor: h.vendor, txn: u.txn, itemId: u.itemId, itemName: nameOf(u.itemId) || u.itemId, date: u.date, hn: u.hn, used: u.used, qty: u.used - u.done });
    });
  });
  dues.sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });

  var loans = [];
  rowsOf_(t, 'Loans_Transfers').forEach(function (r, idx) {
    if (isDeleted_(r[15]) || !str_(r[0])) return;
    var total = num_(r[8]), ret = num_(r[9]);
    loans.push({
      row: idx, id: str_(r[0]), date: normDate_(r[1]), scope: str_(r[2]) || 'Internal', direction: str_(r[3]),
      dept: str_(r[4]), docNo: str_(r[5]), itemId: str_(r[6]), itemName: nameOf(str_(r[6])) || str_(r[7]),
      total: total, returned: ret, remaining: Math.max(0, total - ret),
      status: ret <= 0 ? 'Pending' : (ret >= total ? 'Fully Returned' : 'Partial'),
      notes: str_(r[11]), history: parseJson_(r[12], []), tech: str_(r[13]), location: str_(r[14]) || 'Track Only'
    });
  });

  var exMap = {}, exchanges = [];
  (M ? M.txns : []).forEach(function (x) {
    if (x.id.indexOf('EXH-') === 0) {
      var l = holdLink_(x.link), hd = holdById[l.hold], us = hst[l.hold] && hst[l.hold].uses[l.txn + '|' + l.item];
      exchanges.push({ id: x.id, date: x.date, tech: x.tech, outId: x.itemId, outQty: x.qty, outLoc: x.from, inId: l.item, inQty: x.qty, inLoc: '', dueHn: us ? us.hn : '', isDue: true, vendorName: hd ? hd.vendor : '', note: x.note });
      return;
    }
    if (x.id.indexOf('EXC-') !== 0) return;
    var e = exMap[x.id];
    if (!e) { e = exMap[x.id] = { id: x.id, date: x.date, tech: x.tech, note: x.note }; exchanges.push(e); }
    if (x.type === 'Stock Out') { e.outId = x.itemId; e.outQty = x.qty; e.outLoc = x.from; }
    else { e.inId = x.itemId; e.inQty = x.qty; e.inLoc = x.to; }
  });
  exchanges.forEach(function (e) {
    e.outName = nameOf(e.outId); e.inName = nameOf(e.inId);
    if (e.isDue) { e.vendor = e.vendorName; e.remark = str_(e.note.split(' — ').slice(1).join(' — ')); return; }
    var m = /^Vendor exchange:\s*([^—]*?)\s*(?:— (.*))?$/.exec(e.note || '');
    e.vendor = m ? str_(m[1]) : ''; e.remark = m ? str_(m[2]) : e.note;
  });

  var assets = [];
  rowsOf_(t, 'Assets').forEach(function (r, idx) {
    if (isDeleted_(r[14]) || !str_(r[0])) return;
    var maint = parseJson_(r[11], []);
    var damage = parseJson_(r[12], null);
    var status = str_(r[6]) || 'Active';
    var last = maint[0] || null;
    var nextDue = '';
    maint.forEach(function (m) { if (m.nextDueDate && (!nextDue || m.nextDueDate > nextDue)) nextDue = normDate_(m.nextDueDate); });
    if (last && last.nextDueDate) nextDue = normDate_(last.nextDueDate);
    var active = ASSET_ARCHIVE.indexOf(status) < 0;
    var due = active && !!last && (last.result === 'Action Required' || (!!nextDue && nextDue <= addDays_(today, 30)));
    assets.push({
      row: idx, id: str_(r[0]), code: str_(r[1]), serial: str_(r[2]), name: str_(r[3]), category: str_(r[4]),
      room: str_(r[5]), status: status, photo: str_(r[7]), acquired: normDate_(r[8]), warranty: normDate_(r[9]),
      notes: str_(r[10]), maint: maint, damage: damage, updated: normDate_(r[13]), active: active,
      nextDue: nextDue, due: due, warrantyOk: !!normDate_(r[9]) && normDate_(r[9]) >= today
    });
  });

  /* procurement */
  var ebs = [], ebById = {}, cts = [], ctById = {}, pos = [], poById = {}, sps = [], spById = {}, rcs = [], rcById = {};
  rowsOf_(t, 'EBidding').forEach(function (r, idx) {
    if (isDeleted_(r[9]) || !str_(r[0])) return;
    var e = {
      row: idx, id: str_(r[0]), fy: str_(r[1]), manual: str_(r[2]) || 'Planned', hoId: str_(r[3]), name: str_(r[4]),
      price: num_(r[5]), qty: num_(r[6]), company: str_(r[7]), remarks: str_(r[8]), contracts: [], allContracts: []
    };
    ebs.push(e); ebById[e.id] = e;
  });
  rowsOf_(t, 'Contracts').forEach(function (r, idx) {
    if (isDeleted_(r[13]) || !str_(r[0])) return;
    var c = {
      row: idx, id: str_(r[0]), ebId: str_(r[1]), fy: str_(r[2]), no: str_(r[3]), start: normDate_(r[4]), end: normDate_(r[5]),
      hoId: str_(r[6]), name: str_(r[7]), price: num_(r[8]), company: str_(r[9]), qty: num_(r[10]),
      cancelled: str_(r[11]) === 'Cancelled', remarks: str_(r[12]), pos: [], allPos: [], ordered: 0
    };
    cts.push(c); ctById[c.id] = c;
  });
  rowsOf_(t, 'Contract_PO').forEach(function (r, idx) {
    if (isDeleted_(r[7]) || !str_(r[0])) return;
    var p = { row: idx, id: str_(r[0]), ctId: str_(r[1]), date: normDate_(r[2]), price: num_(r[3]), qty: num_(r[4]), cancelled: str_(r[5]) === 'Cancelled', remarks: str_(r[6]) };
    pos.push(p); poById[p.id] = p;
  });
  rowsOf_(t, 'Specific_Purchase').forEach(function (r, idx) {
    if (isDeleted_(r[11]) || !str_(r[0])) return;
    var s = {
      row: idx, id: str_(r[0]), date: normDate_(r[1]), fy: str_(r[2]) || (normDate_(r[1]) ? String(fiscalYearBE_(r[1])) : ''),
      hoId: str_(r[3]), name: str_(r[4]), price: num_(r[5]), company: str_(r[6]), plan: num_(r[7]), qty: num_(r[8]),
      cancelled: str_(r[9]) === 'Cancelled', remarks: str_(r[10])
    };
    sps.push(s); spById[s.id] = s;
  });
  var rcBySrc = {};
  rowsOf_(t, 'Receiving').forEach(function (r, idx) {
    if (isDeleted_(r[13]) || !str_(r[0])) return;
    var c = {
      row: idx, id: str_(r[0]), srcType: str_(r[1]), srcId: str_(r[2]), date: normDate_(r[3]), hoId: str_(r[4]), name: str_(r[5]),
      price: num_(r[6]), qty: num_(r[7]), company: str_(r[8]), alloc: parseJson_(r[9], []), stockTxn: str_(r[10]),
      cancelled: str_(r[11]) === 'Cancelled', remarks: str_(r[12])
    };
    c.status = c.cancelled ? 'Cancelled' : (c.stockTxn ? 'Completed' : 'Awaiting Delivery');
    rcs.push(c); rcById[c.id] = c;
    if (!c.cancelled) rcBySrc[c.srcType + '|' + c.srcId] = c;
  });
  pos.forEach(function (p) {
    var c = ctById[p.ctId];
    p.contract = c || null;
    p.receipt = rcBySrc['Contract PO|' + p.id] || null;
    p.status = p.cancelled ? 'Cancelled' : (p.receipt && p.receipt.status === 'Completed' ? 'Completed' : 'Pending PO');
    p.name = c ? c.name : ''; p.hoId = c ? c.hoId : ''; p.company = c ? c.company : ''; p.fy = c ? c.fy : '';
    if (c) { c.allPos.push(p); if (!p.cancelled) { c.pos.push(p); c.ordered += p.qty; } }
  });
  cts.forEach(function (c) {
    c.remaining = c.qty - c.ordered;
    c.status = c.cancelled ? 'Cancelled' : (c.remaining <= 0 ? 'Completed' : 'In Progress');
    c.daysLeft = c.end ? Math.round((new Date(c.end) - new Date(today)) / 864e5) : null;
    var e = ebById[c.ebId];
    if (e) { e.allContracts.push(c); if (!c.cancelled) e.contracts.push(c); }
  });
  ebs.forEach(function (e) {
    e.status = e.manual === 'Cancelled' ? 'Cancelled' : (e.contracts.length ? 'Contract Awarded' : e.manual);
    e.awarded = e.contracts.reduce(function (a, c) { return a + c.qty; }, 0);
  });
  var spKey = function (s) { return s.fy + '|' + (s.hoId || s.name).toLowerCase(); };
  var spSum = {};
  sps.forEach(function (s) { if (!s.cancelled) spSum[spKey(s)] = (spSum[spKey(s)] || 0) + s.qty; });
  sps.forEach(function (s) {
    s.receipt = rcBySrc['Specific Purchase|' + s.id] || null;
    s.status = s.cancelled ? 'Cancelled' : (s.receipt && s.receipt.status === 'Completed' ? 'Completed' : 'Pending PO');
    s.orderedFy = spSum[spKey(s)] || 0;
    s.remaining = s.plan - s.orderedFy;
  });
  rcs.forEach(function (c) { c.source = c.srcType === 'Contract PO' ? poById[c.srcId] : spById[c.srcId]; });

  return {
    quotas: quotas, holds: holds, dues: dues, loans: loans, exchanges: exchanges.reverse(), assets: assets,
    ebs: ebs, ebById: ebById, cts: cts, ctById: ctById, pos: pos, poById: poById, sps: sps, spById: spById,
    rcs: rcs, rcById: rcById
  };
}

function currentExt_() { var t = tables_(); return buildExt_(t, buildModel_(t)); }

/* ----- Company deposits (รับฝาก) used in cases and exchanged later -----
 * The Raw_data column 'Hold Link' ties a movement to a deposit:
 *   case line (Procedure Use from Buffer):  "<hold id>"
 *   exchange 1:1 (Stock In, Main/Retail -> Buffer, id EXH-…): "<hold id>|<case txn id>|<used item id>"
 * What is left of a deposit is always worked out from these rows, so
 * items left + pieces still to exchange = the quantity deposited. */
function holdLink_(v) { var a = str_(v).split('|'); return { hold: a[0], txn: a[1] || '', item: a.slice(2).join('|') }; }
function holdStates_(raw, holdRows) {
  var st = {};
  holdRows.forEach(function (r) {
    if (isDeleted_(r[12]) || !str_(r[0])) return;
    var h = st[str_(r[0])] = { returned: str_(r[8]) === 'Returned', items: {}, uses: {}, due: 0 };
    h.items[str_(r[5])] = num_(r[7]);
  });
  raw.forEach(function (r) {
    if (!str_(r[15]) || isDeleted_(r[14])) return;
    var l = holdLink_(r[15]), h = st[l.hold], item = str_(r[4]), qty = num_(r[5]);
    if (!h) return;
    var k = l.txn ? l.txn + '|' + l.item : str_(r[1]) + '|' + item;
    var u = h.uses[k] = h.uses[k] || { txn: k.split('|')[0], itemId: l.txn ? l.item : item, date: '', hn: '', used: 0, done: 0 };
    if (l.txn) { u.done += qty; h.items[item] = (h.items[item] || 0) + qty; }
    else { u.used += qty; u.date = normDate_(r[0]); u.hn = str_(r[3]); h.items[item] = (h.items[item] || 0) - qty; }
  });
  Object.keys(st).forEach(function (id) {
    var h = st[id];
    Object.keys(h.items).forEach(function (i) { if (!h.items[i]) delete h.items[i]; });
    Object.keys(h.uses).forEach(function (k) { h.due += h.uses[k].used - h.uses[k].done; });
  });
  return st;
}
/* A case is replaced (newId + its devices) or deleted (no devices): what happens to the exchanges made for it.
 * Exchanges are kept up to the new quantity; the rest are removed, which puts the items back in their store. */
function holdMove_(oldTxn, newId, devices) {
  var left = {}, changes = {};
  devices.forEach(function (d) { if (d.holdId) left[d.holdId + '|' + str_(d.itemId)] = (left[d.holdId + '|' + str_(d.itemId)] || 0) + num_(d.qty); });
  Store.rows('Raw_data').forEach(function (r, i) {
    var l = holdLink_(r[15]);
    if (isDeleted_(r[14]) || !l.txn || l.txn !== oldTxn) return;
    var k = l.hold + '|' + l.item, keep = Math.min(num_(r[5]), left[k] || 0), x = r.slice();
    if (keep > 0) { left[k] -= keep; x[5] = keep; x[15] = [l.hold, newId, l.item].join('|'); } else x[14] = 'DELETED';
    changes[i] = x;
  });
  return changes;
}
function applyRaw_(changes) { Object.keys(changes).forEach(function (i) { Store.update('Raw_data', +i, changes[i]); }); }
/* Try the ledger changes on a copy first and stop if a deposit would not add up. goneTxn = transaction being deleted */
function holdCheck_(changes, added, goneTxn) {
  var raw = Store.rows('Raw_data'), holdRows = Store.rows('Consignment_Hold');
  var before = holdStates_(raw, holdRows);
  added.forEach(function (r) { var id = holdLink_(r[15]).hold; if (id && !before[id]) fail_('Record not found'); });
  var next = raw.map(function (r, i) { return changes[i] || r; }).filter(function (r) { return !goneTxn || str_(r[1]) !== goneTxn; }).concat(added);
  var after = holdStates_(next, holdRows);
  var sig = function (h) { return JSON.stringify([Object.keys(h.items).sort().map(function (i) { return [i, h.items[i]]; }), h.due]); };
  Object.keys(after).forEach(function (id) {
    var h = after[id];
    if (sig(before[id]) === sig(h)) return;
    if (h.returned) fail_('This deposit was already returned to the company');
    Object.keys(h.items).forEach(function (i) { if (h.items[i] < 0) fail_('The deposit does not have enough left'); });
    Object.keys(h.uses).forEach(function (k) { if (h.uses[k].done > h.uses[k].used) fail_('Only ' + h.uses[k].used + ' left to exchange'); });
  });
}
function holdStateOf_(id) { return holdStates_(Store.rows('Raw_data'), Store.rows('Consignment_Hold'))[str_(id)]; }

/* ----- Substitution quota piece tracking (called from saveCase / deletes) ----- */
function quotaCheck_(devices) {
  var rows = Store.rows('Exchange_Quotas'), seen = {};
  devices.forEach(function (d) {
    if (!Array.isArray(d.pieces)) return;
    d.pieces.forEach(function (pc) {
      var i = recIdx_('Exchange_Quotas', pc.quotaId), r = rows[i], n = num_(pc.pieceNo);
      if (isDeleted_(r[9]) || str_(r[2]) !== str_(d.itemId)) fail_('Quota does not match the item');
      if (!(n >= 1 && n <= num_(r[4]))) fail_('Piece ' + n + ' is out of range');
      if (seen[pc.quotaId + '|' + n] || parseJson_(r[8], []).some(function (h) { return num_(h.pieceNo) === n; })) fail_('Piece ' + n + ' was already used');
      seen[pc.quotaId + '|' + n] = 1;
    });
  });
}
function quotaTrack_(base, devices) {
  var rows = Store.rows('Exchange_Quotas');
  devices.forEach(function (d) {
    if (Array.isArray(d.pieces)) {
      // Pieces chosen on the case form: [{quotaId, pieceNo}]
      d.pieces.slice(0, num_(d.qty)).forEach(function (pc) {
        var i = recIdx_('Exchange_Quotas', pc.quotaId);
        var r = rows[i];
        if (str_(r[2]) !== str_(d.itemId)) fail_('Quota does not match the item');
        var total = num_(r[4]), n = num_(pc.pieceNo);
        if (!(n >= 1 && n <= total)) fail_('Piece ' + n + ' is out of range');
        var hist = parseJson_(r[8], []);
        if (hist.some(function (h) { return num_(h.pieceNo) === n; })) fail_('Piece ' + n + ' was already used');
        hist.push({ txnId: base.id, date: base.date, hn: base.hn, qty: 1, procedure: base.procedure, pieceNo: n, from: useStore_(d.from) });
        var used = {}; hist.forEach(function (h) { used[h.pieceNo] = 1; });
        var cnt = Object.keys(used).length;
        setCols_('Exchange_Quotas', i, { 5: cnt, 6: cnt >= total ? 'Completed' : 'Active', 8: JSON.stringify(hist) });
      });
      return;
    }
    var left = num_(d.qty);
    for (var i = 0; i < rows.length && left > 0; i++) {
      var r = rows[i];
      if (isDeleted_(r[9]) || str_(r[2]) !== str_(d.itemId)) continue;
      var total = num_(r[4]);
      var hist = parseJson_(r[8], []);
      var used = {};
      hist.forEach(function (h) { used[h.pieceNo] = 1; });
      var changed = false;
      for (var n = 1; n <= total && left > 0; n++) {
        if (used[n]) continue;
        hist.push({ txnId: base.id, date: base.date, hn: base.hn, qty: 1, procedure: base.procedure, pieceNo: n, from: useStore_(d.from) });
        used[n] = 1; left--; changed = true;
      }
      if (changed) {
        var cnt = Object.keys(used).length;
        setCols_('Exchange_Quotas', i, { 5: cnt, 6: cnt >= total ? 'Completed' : 'Active', 8: JSON.stringify(hist) });
      }
    }
  });
}
function quotaUntrack_(txnId) {
  Store.rows('Exchange_Quotas').forEach(function (r, i) {
    if (isDeleted_(r[9])) return;
    var hist = parseJson_(r[8], []);
    var keep = hist.filter(function (h) { return h.txnId !== txnId; });
    if (keep.length === hist.length) return;
    var used = {};
    keep.forEach(function (h) { used[h.pieceNo] = 1; });
    var cnt = Object.keys(used).length;
    setCols_('Exchange_Quotas', i, { 5: cnt, 6: cnt >= num_(r[4]) ? 'Completed' : 'Active', 8: JSON.stringify(keep) });
  });
}

/* ---------------- Swap & Loan ---------------- */
/* Used piece numbers as text ("1,2,5"): lets a save notice that another device changed them meanwhile */
function quotaPieces_(hist) {
  var o = {}; hist.forEach(function (h) { if (num_(h.pieceNo)) o[num_(h.pieceNo)] = 1; });
  return Object.keys(o).map(Number).sort(function (a, b) { return a - b; }).join(',');
}
API.saveQuota = function (p) {
  return withLock_(function () {
    if (p.id) {
      // Items and total are fixed once created; only the note and which pieces are used can change.
      // p.pieces: [{ pieceNo, src }]  src = the piece number a recorded use had before, 0 = used without a case
      var i = recIdx_('Exchange_Quotas', p.id);
      var r = Store.rows('Exchange_Quotas')[i], cols = { 7: str_(p.notes) };
      if (Array.isArray(p.pieces)) {
        var hist = parseJson_(r[8], []), max = num_(r[4]), seen = {}, srcSeen = {}, next = [];
        if (str_(p.base) !== quotaPieces_(hist)) fail_('This record was changed on another device');
        p.pieces.forEach(function (x) {
          var n = num_(x.pieceNo), src = num_(x.src);
          if (!(n >= 1 && n <= max && n === Math.floor(n))) fail_('Piece ' + n + ' is out of range');
          if (seen[n] || (src && srcSeen[src])) fail_('Piece ' + n + ' was already used');
          seen[n] = 1;
          if (!src) { next.push({ txnId: '', date: today_(), hn: '', qty: 1, procedure: '', pieceNo: n }); return; }
          srcSeen[src] = 1;
          var old = hist.filter(function (h) { return num_(h.pieceNo) === src; });
          if (!old.length) fail_('Record not found');
          old.forEach(function (h) { var o = {}; for (var k in h) o[k] = h[k]; o.pieceNo = n; next.push(o); });
        });
        next.sort(function (x, y) { return x.pieceNo - y.pieceNo; });
        cols[5] = p.pieces.length; cols[6] = p.pieces.length >= max ? 'Completed' : 'Active'; cols[8] = JSON.stringify(next);
      }
      setCols_('Exchange_Quotas', i, cols);
      return ok_('Saved');
    }
    var M = currentModel_();
    var phys = str_(p.physId), sub = str_(p.subId), total = num_(p.total);
    if (!M.itemsById[phys]) fail_('Choose the item actually used');
    if (!M.itemsById[sub]) fail_('Choose the substituted item');
    if (!(total > 0)) fail_('Quota must be more than 0');
    var id = newRecId_('Exchange_Quotas', 'EXQ-' + stamp12_());
    Store.append('Exchange_Quotas', [[id, today_(), phys, sub, total, 0, 'Active', str_(p.notes), '[]', '']]);
    return ok_('Saved');
  });
};
API.deleteQuota = function (p) {
  return withLock_(function () {
    checkPasscode_('delete_swap', p.passcode);
    setCols_('Exchange_Quotas', recIdx_('Exchange_Quotas', p.id), { 9: 'DELETED' });
    return ok_('Deleted');
  });
};

API.saveHold = function (p) {
  return withLock_(function () {
    requireUser_(p);
    var M = currentModel_();
    var it = M.itemsById[str_(p.itemId)];
    if (!it) fail_('Choose an item');
    var qty = num_(p.qty);
    if (!(qty > 0)) fail_('Quantity must be more than 0');
    if (!str_(p.vendor)) fail_('Vendor is required');
    var date = normDate_(p.date) || today_();
    var phone = str_(p.phone) ? "'" + str_(p.phone).replace(/^'/, '') : '';
    if (p.id) {
      var i = recIdx_('Consignment_Hold', p.id);
      var r = Store.rows('Consignment_Hold')[i];
      if (str_(r[8]) === 'Returned') fail_('This hold was already returned');
      if (str_(r[5]) !== it.itemId) fail_('The item of a hold cannot be changed. Delete it and add a new one.');
      var delta = qty - num_(r[7]);
      if ((holdStateOf_(p.id).items[it.itemId] || 0) + delta < 0) fail_('The deposit does not have enough left');
      if (delta) Store.append('Raw_data', [rawRow_({ id: newTxnId_('Adjustment'), type: 'Adjustment', itemId: it.itemId, qty: delta, from: 'Buffer', tech: p.user, note: 'Buffer Hold [' + p.id + '] qty ' + num_(r[7]) + ' → ' + qty })]);
      setCols_('Consignment_Hold', i, { 1: date, 2: str_(p.vendor), 3: str_(p.contact), 4: phone, 7: qty, 9: str_(p.notes) });
      return ok_('Saved');
    }
    var id = newRecId_('Consignment_Hold', 'CSG-' + stamp12_());
    Store.append('Consignment_Hold', [[id, date, str_(p.vendor), str_(p.contact), phone, it.itemId, it.name, qty, 'Holding', str_(p.notes), '', '', '']]);
    Store.append('Raw_data', [rawRow_({ date: date, id: newTxnId_('Stock In'), type: 'Stock In', itemId: it.itemId, qty: qty, to: 'Buffer', tech: p.user, note: 'Buffer Hold [' + id + '] ' + str_(p.vendor) })]);
    return ok_('Saved');
  });
};
/* Take everything left of a deposit out of Buffer, one movement per item */
function holdOut_(st, date, user, note) {
  var id = newTxnId_('Stock Out'), ids = Object.keys(st.items).filter(function (i) { return st.items[i] > 0; });
  if (ids.length) Store.append('Raw_data', ids.map(function (i, n) { return rawRow_({ date: date, id: ids.length > 1 ? id + '-' + (n + 1) : id, type: 'Stock Out', itemId: i, qty: st.items[i], from: 'Buffer', tech: user, note: note }); }));
}
API.returnHold = function (p) {
  return withLock_(function () {
    requireUser_(p);
    if (!normDate_(p.pickupDate)) fail_('Pickup date is required');
    if (!str_(p.pickupRep)) fail_('Pickup person is required');
    var i = recIdx_('Consignment_Hold', p.id);
    var r = Store.rows('Consignment_Hold')[i];
    if (str_(r[8]) === 'Returned') fail_('This hold was already returned');
    var st = holdStateOf_(p.id);
    if (st.due > 0) fail_('Exchange the ' + st.due + ' used piece(s) before returning this deposit');
    holdOut_(st, normDate_(p.pickupDate), p.user, 'Buffer Return [' + p.id + '] ' + str_(p.pickupRep));
    setCols_('Consignment_Hold', i, { 8: 'Returned', 10: normDate_(p.pickupDate), 11: str_(p.pickupRep) });
    return ok_('Saved');
  });
};
API.deleteHold = function (p) {
  return withLock_(function () {
    checkPasscode_('delete_swap', p.passcode);
    var i = recIdx_('Consignment_Hold', p.id);
    var r = Store.rows('Consignment_Hold')[i];
    var st = holdStateOf_(p.id);
    if (st && Object.keys(st.uses).length) fail_('This deposit was used in a case and cannot be deleted');
    if (str_(r[8]) !== 'Returned') {
      Store.append('Raw_data', [rawRow_({ id: newTxnId_('Stock Out'), type: 'Stock Out', itemId: str_(r[5]), qty: num_(r[7]), from: 'Buffer', tech: str_(p.user), note: 'Buffer Hold deleted [' + p.id + ']' })]);
    }
    setCols_('Consignment_Hold', i, { 12: 'DELETED' });
    return ok_('Deleted');
  });
};

/* Exchange a used deposit item 1:1 with any item from Main or Retail.
 * payload: { user, date, holdId, txn (case), usedItemId, itemId, from, qty, note } */
API.settleHold = function (p) {
  return withLock_(function () {
    requireUser_(p);
    var it = currentModel_().itemsById[str_(p.itemId)], st = holdStateOf_(p.holdId), qty = num_(p.qty);
    if (!it) fail_('Choose the item sent to the vendor');
    var u = st && st.uses[str_(p.txn) + '|' + str_(p.usedItemId)];
    if (!u) fail_('Record not found');
    if (!(qty > 0)) fail_('Quantity must be more than 0');
    if (qty > u.used - u.done) fail_('Only ' + (u.used - u.done) + ' left to exchange');
    var row = rawRow_({
      date: normDate_(p.date) || today_(), id: newRawId_('EXH'), type: 'Stock In', itemId: it.itemId, qty: qty, from: p.from === 'Main' ? 'Main' : 'Retail', to: 'Buffer', tech: p.user,
      note: 'Deposit exchange [' + str_(p.holdId) + ']' + (str_(p.note) ? ' — ' + str_(p.note) : ''), link: [str_(p.holdId), str_(p.txn), str_(p.usedItemId)].join('|')
    });
    holdCheck_({}, [row], '');
    Store.append('Raw_data', [row]);
    return ok_('Saved');
  });
};

API.vendorExchange = function (p) {
  return withLock_(function () {
    requireUser_(p);
    var M = currentModel_();
    var out = M.itemsById[str_(p.outItemId)], inn = M.itemsById[str_(p.inItemId)];
    if (!out) fail_('Choose the item sent to the vendor');
    if (!inn) fail_('Choose the item received from the vendor');
    if (!(num_(p.outQty) > 0) || !(num_(p.inQty) > 0)) fail_('Quantity must be more than 0');
    var outLoc = LOCATIONS.indexOf(p.outLocation) >= 0 ? p.outLocation : 'Buffer';
    var inLoc = LOCATIONS.indexOf(p.inLocation) >= 0 ? p.inLocation : 'Main';
    var id = newRawId_('EXC');
    var note = 'Vendor exchange: ' + str_(p.vendor) + (str_(p.note) ? ' — ' + str_(p.note) : '');
    var date = normDate_(p.date) || today_();
    Store.append('Raw_data', [
      rawRow_({ date: date, id: id, type: 'Stock Out', itemId: out.itemId, qty: num_(p.outQty), from: outLoc, tech: p.user, note: note }),
      rawRow_({ date: date, id: id, type: 'Stock In', itemId: inn.itemId, qty: num_(p.inQty), to: inLoc, tech: p.user, note: note })
    ]);
    return ok_('Saved');
  });
};

/* Checks the loan form and returns its clean values */
function loanValues_(p) {
  requireUser_(p);
  var M = currentModel_(), v = {};
  v.dept = str_(p.dept); v.scope = p.scope === 'External' ? 'External' : 'Internal'; v.docNo = str_(p.docNo);
  if (!v.dept) fail_('Department is required');
  if (v.scope === 'External' && !v.docNo) fail_('Document number is required for external loans');
  v.dir = p.direction === LOAN_IN ? LOAN_IN : LOAN_OUT;
  v.loc = LOCATIONS.indexOf(p.location) >= 0 ? p.location : 'Track Only';
  var it = M.itemsById[str_(p.itemId)];
  v.itemId = it ? it.itemId : ''; v.itemName = it ? it.name : str_(p.itemName);
  if (!v.itemName) fail_('Choose an item');
  if (!it && v.loc !== 'Track Only') fail_('Items not in stock can only be tracked (Track Only)');
  v.qty = num_(p.qty);
  if (!(v.qty > 0)) fail_('Quantity must be more than 0');
  v.date = normDate_(p.date) || today_();
  v.notes = str_(p.notes);
  return v;
}
/* Stock movement of a loan (h = null) or of one of its returns (h = { date, qty, returnedBy }) */
function loanMove_(id, v, h, user) {
  var isIn = (v.dir === LOAN_IN) !== !!h, type = isIn ? 'Stock In' : 'Stock Out';
  Store.append('Raw_data', [rawRow_({ date: h ? h.date : v.date, id: newTxnId_(type), type: type, itemId: v.itemId, qty: h ? h.qty : v.qty, from: isIn ? '' : v.loc, to: isIn ? v.loc : '', tech: user, note: (h ? 'Loan return [' : 'Loan [') + id + '] ' + v.dept })]);
}
API.saveLoan = function (p) {
  return withLock_(function () {
    var v = loanValues_(p);
    var id = newRecId_('Loans_Transfers', 'LN-' + stamp12_());
    Store.append('Loans_Transfers', [[id, v.date, v.scope, v.dir, v.dept, v.docNo, v.itemId, v.itemName, v.qty, 0, 'Pending', v.notes, '[]', p.user, v.loc, '']]);
    if (v.loc !== 'Track Only') loanMove_(id, v, null, p.user);
    return ok_('Saved');
  });
};
/* Edit a loan and its returns. payload: saveLoan fields + { id, returns:[{date, qty, returnedBy, notes}], base }
 * base = the return history the form was opened with. The old stock movements are replaced by new ones. */
API.updateLoan = function (p) {
  return withLock_(function () {
    var i = recIdx_('Loans_Transfers', p.id);
    var r = Store.rows('Loans_Transfers')[i], id = str_(r[0]);
    if (isDeleted_(r[15])) fail_('Record not found');
    var oldHist = parseJson_(r[12], []);
    if (str_(p.base) !== JSON.stringify(oldHist)) fail_('This record was changed on another device');
    var v = loanValues_(p), ret = 0;
    var hist = (p.returns || []).map(function (h) {
      var o = { date: normDate_(h.date), qty: num_(h.qty), returnedBy: str_(h.returnedBy), notes: str_(h.notes) };
      if (!o.date) fail_('Date is required');
      if (!(o.qty > 0)) fail_('Quantity must be more than 0');
      ret += o.qty;
      return o;
    });
    if (hist.length < oldHist.length) checkPasscode_('delete_swap', p.passcode);
    if (ret > v.qty) fail_('Returned quantity is more than the loan quantity');
    var key = function (d, dir, dept, item, qty, loc, tech, hs) {
      return JSON.stringify([d, dir, dept, item, qty, loc, tech, hs.map(function (h) { return [normDate_(h.date), num_(h.qty), str_(h.returnedBy)]; })]);
    };
    var oldLoc = LOCATIONS.indexOf(str_(r[14])) >= 0 ? str_(r[14]) : 'Track Only';
    if (key(normDate_(r[1]), str_(r[3]), str_(r[4]), str_(r[6]), num_(r[8]), oldLoc, str_(r[13]), oldHist) !== key(v.date, v.dir, v.dept, v.itemId, v.qty, v.loc, str_(p.user), hist)) {
      if (oldLoc !== 'Track Only' && str_(r[6])) {
        var olds = [];
        Store.rows('Raw_data').forEach(function (x, k) {
          var note = str_(x[12]);
          if (isDeleted_(x[14]) || (note.indexOf('Loan [' + id + ']') !== 0 && note.indexOf('Loan return [' + id + ']') !== 0)) return;
          var y = x.slice(); y[14] = 'DELETED'; olds.push([k, y]);
        });
        if (olds.length !== oldHist.length + 1) fail_('Stock movements of this loan do not match its history');
        olds.forEach(function (o) { Store.update('Raw_data', o[0], o[1]); });
      }
      if (v.loc !== 'Track Only') {
        loanMove_(id, v, null, p.user);
        hist.forEach(function (h) { loanMove_(id, v, h, h.returnedBy || p.user); });
      }
    }
    setCols_('Loans_Transfers', i, {
      1: v.date, 2: v.scope, 3: v.dir, 4: v.dept, 5: v.docNo, 6: v.itemId, 7: v.itemName, 8: v.qty, 9: ret,
      10: ret <= 0 ? 'Pending' : (ret >= v.qty ? 'Fully Returned' : 'Partial'), 11: v.notes, 12: JSON.stringify(hist), 13: str_(p.user), 14: v.loc
    });
    return ok_('Saved');
  });
};
API.returnLoan = function (p) {
  return withLock_(function () {
    requireUser_(p);
    var i = recIdx_('Loans_Transfers', p.id);
    var r = Store.rows('Loans_Transfers')[i];
    var total = num_(r[8]), prev = num_(r[9]), qty = num_(p.qty);
    if (!(qty > 0)) fail_('Quantity must be more than 0');
    if (qty > total - prev) fail_('Only ' + (total - prev) + ' left to return');
    var date = normDate_(p.date) || today_();
    var hist = parseJson_(r[12], []);
    hist.push({ date: date, qty: qty, returnedBy: p.user, notes: str_(p.notes) });
    var ret = prev + qty;
    setCols_('Loans_Transfers', i, { 9: ret, 10: ret >= total ? 'Fully Returned' : 'Partial', 12: JSON.stringify(hist) });
    var loc = str_(r[14]);
    if (LOCATIONS.indexOf(loc) >= 0 && str_(r[6])) {
      var inward = str_(r[3]) === LOAN_IN;
      var type = inward ? 'Stock Out' : 'Stock In';
      Store.append('Raw_data', [rawRow_({ date: date, id: newTxnId_(type), type: type, itemId: str_(r[6]), qty: qty, from: inward ? loc : '', to: inward ? '' : loc, tech: p.user, note: 'Loan return [' + p.id + '] ' + str_(r[4]) })]);
    }
    return ok_('Saved');
  });
};
API.deleteLoan = function (p) {
  return withLock_(function () {
    checkPasscode_('delete_swap', p.passcode);
    var i = recIdx_('Loans_Transfers', p.id);
    var r = Store.rows('Loans_Transfers')[i];
    var open = num_(r[8]) - num_(r[9]);
    var loc = str_(r[14]);
    if (open > 0 && LOCATIONS.indexOf(loc) >= 0 && str_(r[6])) {
      var inward = str_(r[3]) === LOAN_IN;
      var type = inward ? 'Stock Out' : 'Stock In';
      Store.append('Raw_data', [rawRow_({ id: newTxnId_(type), type: type, itemId: str_(r[6]), qty: open, from: inward ? loc : '', to: inward ? '' : loc, tech: str_(p.user), note: 'Loan deleted [' + p.id + ']' })]);
    }
    setCols_('Loans_Transfers', i, { 15: 'DELETED' });
    return ok_('Deleted');
  });
};

/* ---------------- Assets ---------------- */
API.saveAsset = function (p) {
  var photo = p.photo ? saveUpload_(p.photo, 'ASSET_' + stamp14_() + '.jpg') : null;
  return withLock_(function () {
    if (!str_(p.code)) fail_('Hospital asset code is required');
    if (!str_(p.name)) fail_('Asset name is required');
    if (!str_(p.room)) fail_('Room is required');
    var status = ASSET_ACTIVE.concat(ASSET_ARCHIVE).indexOf(p.status) >= 0 ? p.status : 'Active';
    if (p.id) {
      var i = recIdx_('Assets', p.id);
      var cols = { 1: str_(p.code), 2: str_(p.serial), 3: str_(p.name), 4: str_(p.category), 5: str_(p.room), 8: normDate_(p.acquired), 9: normDate_(p.warranty), 10: str_(p.notes), 13: today_() };
      if (ASSET_ARCHIVE.indexOf(str_(Store.rows('Assets')[i][6])) < 0 && ASSET_ACTIVE.indexOf(status) >= 0) cols[6] = status;
      if (photo) cols[7] = photo.url;
      if (p.removePhoto) cols[7] = '';
      setCols_('Assets', i, cols);
      return ok_('Saved', { assetId: p.id });
    }
    var max = 0;
    Store.rows('Assets').forEach(function (r) { var m = /^AST-(\d+)$/.exec(str_(r[0])); if (m) max = Math.max(max, +m[1]); });
    var id = 'AST-' + ('000' + (max + 1)).slice(-Math.max(4, String(max + 1).length));
    Store.append('Assets', [[id, str_(p.code), str_(p.serial), str_(p.name), str_(p.category) || ASSET_CATEGORIES[0], str_(p.room), ASSET_ACTIVE.indexOf(status) >= 0 ? status : 'Active', photo ? photo.url : '', normDate_(p.acquired), normDate_(p.warranty), str_(p.notes), '[]', '', today_(), '']]);
    return ok_('Saved', { assetId: id });
  });
};
API.addMaint = function (p) {
  var file = p.file ? saveUpload_(p.file, 'MAINT_' + stamp14_() + (/pdf/.test(String(p.file).slice(0, 40)) ? '.pdf' : '.jpg')) : null;
  return withLock_(function () {
    if (!normDate_(p.date)) fail_('Date is required');
    if (!str_(p.type)) fail_('Type is required');
    var i = recIdx_('Assets', p.assetId);
    var r = Store.rows('Assets')[i];
    var hist = parseJson_(r[11], []);
    hist.unshift({
      logId: newRecId_('Assets', 'MNT-' + stamp12_()), date: normDate_(p.date), type: str_(p.type), provider: str_(p.provider),
      result: str_(p.result), nextDueDate: normDate_(p.nextDue), notes: str_(p.notes), recordedBy: str_(p.user), attachment: file
    });
    var cols = { 11: JSON.stringify(hist), 13: today_() };
    if (ASSET_ACTIVE.indexOf(p.newStatus) >= 0 && ASSET_ARCHIVE.indexOf(str_(r[6])) < 0) cols[6] = p.newStatus;
    setCols_('Assets', i, cols);
    return ok_('Saved');
  });
};
API.deleteMaint = function (p) {
  return withLock_(function () {
    checkPasscode_('delete_assets', p.passcode);
    var i = recIdx_('Assets', p.assetId);
    var hist = parseJson_(Store.rows('Assets')[i][11], []).filter(function (m) { return m.logId !== p.logId; });
    setCols_('Assets', i, { 11: JSON.stringify(hist), 13: today_() });
    return ok_('Deleted');
  });
};
API.markDamaged = function (p) {
  checkPasscode_('delete_assets', p.passcode);
  var photo = p.photo ? saveUpload_(p.photo, 'DAMAGE_' + stamp14_() + '.jpg') : null;
  return withLock_(function () {
    if (!normDate_(p.damageDate)) fail_('Damage date is required');
    if (!str_(p.cause)) fail_('Cause is required');
    requireUser_(p);
    var target = p.targetStatus === 'Condemned' ? 'Condemned' : 'Damaged';
    var i = recIdx_('Assets', p.assetId);
    var info = { damageDate: normDate_(p.damageDate), cause: str_(p.cause), memoNo: str_(p.memoNo), photoUrl: photo ? photo.url : '', recordedBy: p.user, targetStatus: target };
    setCols_('Assets', i, { 6: target, 12: JSON.stringify(info), 13: today_() });
    return ok_('Saved');
  });
};
API.restoreAsset = function (p) {
  return withLock_(function () {
    checkPasscode_('delete_assets', p.passcode);
    setCols_('Assets', recIdx_('Assets', p.assetId), { 6: 'Active', 12: '', 13: today_() });
    return ok_('Saved');
  });
};
API.deleteAsset = function (p) {
  return withLock_(function () {
    checkPasscode_('delete_assets', p.passcode);
    setCols_('Assets', recIdx_('Assets', p.assetId), { 14: 'DELETED' });
    return ok_('Deleted');
  });
};

/* ---------------- Procurement ---------------- */
var PROC_SHEETS = {
  ebidding: { sheet: 'EBidding', status: 2, del: 9, prefix: 'EB' },
  contract: { sheet: 'Contracts', status: 11, del: 13, prefix: 'CT' },
  po: { sheet: 'Contract_PO', status: 5, del: 7, prefix: 'PO' },
  sp: { sheet: 'Specific_Purchase', status: 9, del: 11, prefix: 'SP' },
  receiving: { sheet: 'Receiving', status: 11, del: 13, prefix: 'RC' }
};
function procId_(kind) { var d = PROC_SHEETS[kind]; return newRecId_(d.sheet, d.prefix + '-' + stamp14_()); }

API.saveEBidding = function (p) {
  return withLock_(function () {
    var fy = str_(p.fy), name = str_(p.name), qty = num_(p.qty);
    if (!/^\d{4}$/.test(fy)) fail_('Fiscal year is required');
    if (!name) fail_('Device name is required');
    if (!(qty > 0)) fail_('Plan quantity must be more than 0');
    var status = ['Planned', 'In Progress', 'Cancelled'].indexOf(p.status) >= 0 ? p.status : 'Planned';
    var row = [fy, status, str_(p.hoId), name, num_(p.price), qty, str_(p.company), str_(p.remarks)];
    if (p.id) {
      var X = currentExt_(), e = X.ebById[p.id];
      if (!e) fail_('Record not found');
      if (status === 'Cancelled' && e.contracts.length) fail_('Cancel its contracts first');
      var i = recIdx_('EBidding', p.id);
      setCols_('EBidding', i, { 1: row[0], 2: row[1], 3: row[2], 4: row[3], 5: row[4], 6: row[5], 7: row[6], 8: row[7] });
      return ok_('Saved');
    }
    Store.append('EBidding', [[procId_('ebidding')].concat(row).concat([''])]);
    return ok_('Saved');
  });
};
API.saveContract = function (p) {
  return withLock_(function () {
    var X = currentExt_();
    var e = X.ebById[str_(p.ebId)];
    if (!e || e.status === 'Cancelled') fail_('Choose an active E-Bidding plan');
    if (!str_(p.no)) fail_('Contract number is required');
    var start = normDate_(p.start), end = normDate_(p.end);
    if (!start || !end) fail_('Start and end dates are required');
    if (end < start) fail_('End date must be on or after the start date');
    var qty = num_(p.qty);
    if (!(qty > 0)) fail_('Contract quantity must be more than 0');
    var price = str_(p.price) === '' ? e.price : num_(p.price);
    var company = str_(p.company) || e.company;
    if (p.id) {
      var c = X.ctById[p.id];
      if (!c) fail_('Record not found');
      setCols_('Contracts', recIdx_('Contracts', p.id), { 1: e.id, 2: e.fy, 3: str_(p.no), 4: start, 5: end, 6: e.hoId, 7: e.name, 8: price, 9: company, 10: qty, 12: str_(p.remarks) });
      return ok_('Saved');
    }
    Store.append('Contracts', [[procId_('contract'), e.id, e.fy, str_(p.no), start, end, e.hoId, e.name, price, company, qty, '', str_(p.remarks), '']]);
    return ok_('Saved');
  });
};
API.savePO = function (p) {
  return withLock_(function () {
    var X = currentExt_();
    var c = X.ctById[str_(p.ctId)];
    if (!c) fail_('Choose a contract');
    var qty = num_(p.qty);
    if (!(qty > 0)) fail_('Order quantity must be more than 0');
    var date = normDate_(p.date) || today_();
    var price = str_(p.price) === '' ? c.price : num_(p.price);
    if (p.id) {
      var po = X.poById[p.id];
      if (!po) fail_('Record not found');
      if (po.status === 'Completed') fail_('This PO was already received');
      setCols_('Contract_PO', recIdx_('Contract_PO', p.id), { 1: c.id, 2: date, 3: price, 4: qty, 6: str_(p.remarks) });
      return ok_('Saved');
    }
    if (c.status !== 'In Progress') fail_('This contract is ' + c.status.toLowerCase());
    Store.append('Contract_PO', [[procId_('po'), c.id, date, price, qty, '', str_(p.remarks), '']]);
    return ok_('Saved');
  });
};
API.saveSP = function (p) {
  return withLock_(function () {
    var name = str_(p.name), qty = num_(p.qty);
    if (!name) fail_('Device name is required');
    if (!(qty > 0)) fail_('Order quantity must be more than 0');
    var date = normDate_(p.date) || today_();
    var fy = String(fiscalYearBE_(date));
    var row = { 1: date, 2: fy, 3: str_(p.hoId), 4: name, 5: num_(p.price), 6: str_(p.company), 7: num_(p.plan), 8: qty, 10: str_(p.remarks) };
    if (p.id) {
      var s = currentExt_().spById[p.id];
      if (!s) fail_('Record not found');
      if (s.status === 'Completed') fail_('This order was already received');
      setCols_('Specific_Purchase', recIdx_('Specific_Purchase', p.id), row);
      return ok_('Saved');
    }
    Store.append('Specific_Purchase', [[procId_('sp'), date, fy, row[3], name, row[5], row[6], row[7], qty, '', row[10], '']]);
    return ok_('Saved');
  });
};
API.saveReceiving = function (p) {
  return withLock_(function () {
    var X = currentExt_();
    var type = p.srcType === 'Specific Purchase' ? 'Specific Purchase' : 'Contract PO';
    var src = type === 'Contract PO' ? X.poById[str_(p.srcId)] : X.spById[str_(p.srcId)];
    if (!src) fail_('Choose an order');
    if (src.cancelled) fail_('This order is cancelled');
    var other = X.rcs.filter(function (c) { return !c.cancelled && c.srcType === type && c.srcId === src.id && c.id !== p.id; })[0];
    if (other) fail_('This order already has a receipt (' + other.id + ')');
    var qty = num_(p.qty);
    if (!(qty > 0)) fail_('Quantity must be more than 0');
    var date = normDate_(p.date) || today_();
    var price = str_(p.price) === '' ? src.price : num_(p.price);
    var company = str_(p.company) || src.company;
    if (p.id) {
      var rc = X.rcById[p.id];
      if (!rc) fail_('Record not found');
      if (rc.status === 'Completed') fail_('Completed receipts are locked');
      setCols_('Receiving', recIdx_('Receiving', p.id), { 1: type, 2: src.id, 3: date, 4: src.hoId, 5: src.name, 6: price, 7: qty, 8: company, 12: str_(p.remarks) });
      return ok_('Saved', { receivingId: p.id });
    }
    var id = procId_('receiving');
    Store.append('Receiving', [[id, type, src.id, date, src.hoId, src.name, price, qty, company, '[]', '', '', str_(p.remarks), '']]);
    return ok_('Saved', { receivingId: id });
  });
};
API.completeReceiving = function (p) {
  return withLock_(function () {
    requireUser_(p);
    var X = currentExt_(), M = currentModel_();
    var rc = X.rcById[str_(p.id)];
    if (!rc) fail_('Record not found');
    if (rc.status !== 'Awaiting Delivery') fail_('This receipt is ' + rc.status.toLowerCase());
    var alloc = (p.alloc || []).filter(function (a) { return str_(a.itemId) && num_(a.quantity) > 0; });
    if (!alloc.length) fail_('Allocate the quantity to at least one stock item');
    var sum = 0;
    alloc.forEach(function (a) { if (!M.itemsById[str_(a.itemId)]) fail_('Unknown item: ' + a.itemId); sum += num_(a.quantity); });
    if (Math.abs(sum - rc.qty) > 1e-6) fail_('Allocated ' + sum + ' but the document says ' + rc.qty);
    var id = newTxnId_('Stock In');
    var date = normDate_(p.date) || rc.date || today_();
    Store.append('Raw_data', alloc.map(function (a) {
      return rawRow_({ date: date, id: id, type: 'Stock In', itemId: str_(a.itemId), qty: num_(a.quantity), to: 'Main', tech: p.user, note: 'Receiving: ' + rc.id + (rc.remarks ? ' — ' + rc.remarks : '') });
    }));
    setCols_('Receiving', rc.row, { 9: JSON.stringify(alloc.map(function (a) { return { itemId: str_(a.itemId), quantity: num_(a.quantity) }; })), 10: id });
    return ok_('Received into stock');
  });
};
API.cancelProc = function (p) {
  return withLock_(function () {
    var d = PROC_SHEETS[p.kind];
    if (!d) fail_('Unknown record type');
    var X = currentExt_();
    var rec = { ebidding: X.ebById, contract: X.ctById, po: X.poById, sp: X.spById, receiving: X.rcById }[p.kind][str_(p.id)];
    if (!rec) fail_('Record not found');
    if (p.kind === 'ebidding' && rec.contracts.length) fail_('Cancel its contracts first');
    if (p.kind === 'contract' && rec.pos.length) fail_('Cancel its PO lots first');
    if ((p.kind === 'po' || p.kind === 'sp') && rec.status === 'Completed') fail_('Received orders cannot be cancelled');
    if (p.kind === 'receiving' && rec.status === 'Completed') fail_('Completed receipts are locked');
    setCols_(d.sheet, rec.row, (function () { var o = {}; o[d.status] = 'Cancelled'; return o; })());
    return ok_('Cancelled');
  });
};
API.deleteProc = function (p) {
  return withLock_(function () {
    checkPasscode_('delete_procurement', p.passcode);
    var d = PROC_SHEETS[p.kind];
    if (!d) fail_('Unknown record type');
    var X = currentExt_();
    var rec = { ebidding: X.ebById, contract: X.ctById, po: X.poById, sp: X.spById, receiving: X.rcById }[p.kind][str_(p.id)];
    if (!rec) fail_('Record not found');
    if (p.kind === 'ebidding' && rec.allContracts.length) fail_('Delete its contracts first');
    if (p.kind === 'contract' && rec.allPos.length) fail_('Delete its PO lots first');
    if ((p.kind === 'po' || p.kind === 'sp') && rec.receipt) fail_('Delete or cancel its receipt first');
    if (p.kind === 'receiving' && rec.status === 'Completed') fail_('Completed receipts are locked');
    setCols_(d.sheet, rec.row, (function () { var o = {}; o[d.del] = 'DELETED'; return o; })());
    return ok_('Deleted');
  });
};

/* Optional: run from the editor to keep the web app warm (every 5 min) */
function keepWarm() { return 'ok'; }
function installKeepWarmTrigger() {
  var has = ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'keepWarm'; });
  if (!has) ScriptApp.newTrigger('keepWarm').timeBased().everyMinutes(5).create();
}

/* =====================================================================
 * Google Sheet backup of the Supabase database (Apps Script only)
 * The website reads and writes Supabase. Every 10 minutes a time trigger copies
 * the tables that changed into this Google Sheet. Turn it on from the app:
 * ตั้งค่า → เชื่อมต่อ → สำรองไป Google Sheet (after running installBackup once in the editor).
 * ===================================================================== */
function sbBackupCfg_() {
  var p = PropertiesService.getScriptProperties();
  var c = { url: p.getProperty('SB_URL'), key: p.getProperty('SB_KEY'), email: p.getProperty('SB_EMAIL'), password: p.getProperty('SB_PASSWORD') };
  return c.url && c.key ? c : null; // email/password optional (no-login setup uses the publishable key only)
}
function sbBackupLogin_(c) {
  if (!c.email || !c.password) return null;
  var r = UrlFetchApp.fetch(c.url + '/auth/v1/token?grant_type=password', {
    method: 'post', contentType: 'application/json', headers: { apikey: c.key },
    payload: JSON.stringify({ email: c.email, password: c.password }), muteHttpExceptions: true
  });
  var j = {}; try { j = JSON.parse(r.getContentText() || '{}'); } catch (e) { }
  if (r.getResponseCode() !== 200) fail_('Supabase login failed: ' + (j.error_description || j.msg || j.message || r.getResponseCode()));
  return j.access_token;
}
function sbBackupGet_(c, tok, query) {
  var out = [], off = 0, size = 1000;
  for (;;) {
    var r = UrlFetchApp.fetch(c.url + '/rest/v1/inr_rows?' + query + '&limit=' + size + '&offset=' + off, { headers: tok ? { apikey: c.key, Authorization: 'Bearer ' + tok } : { apikey: c.key }, muteHttpExceptions: true });
    if (r.getResponseCode() !== 200) fail_('Supabase: ' + r.getContentText().slice(0, 200));
    var rows = JSON.parse(r.getContentText());
    out = out.concat(rows);
    if (rows.length < size) return out;
    off += size;
  }
}
// A sheet cell holds at most 50,000 characters (an un-moved inline photo can be bigger)
function sbBackupCell_(v) { return typeof v === 'string' && v.length > 49000 ? '[file]' : v; }

/* Time trigger target: copy changed tables from Supabase into the Sheet */
function backupSync() {
  var props = PropertiesService.getScriptProperties();
  var c = sbBackupCfg_();
  if (!c) return 'Backup is not set up yet';
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return 'Busy, will run next time';
  try {
    var tok = sbBackupLogin_(c);
    var last = props.getProperty('SB_LAST') || '';
    var seen = {}; try { seen = JSON.parse(props.getProperty('SB_SEEN') || '{}'); } catch (e) { }
    // Look 2 minutes back too (a save can land with a slightly earlier time); skip rows already copied
    var since = last ? new Date(new Date(last).getTime() - 120000).toISOString() : '';
    var rows = sbBackupGet_(c, tok, 'select=id,tbl,updated_at&order=updated_at.asc' + (since ? '&updated_at=gt.' + encodeURIComponent(since) : ''));
    var tbls = {}, max = last, nextSeen = {};
    rows.forEach(function (r) {
      if (!since || !seen[r.id + '|' + r.updated_at]) tbls[r.tbl] = 1;
      if (r.updated_at > max) max = r.updated_at;
    });
    var cut = max ? new Date(new Date(max).getTime() - 120000).toISOString() : '';
    rows.forEach(function (r) { if (r.updated_at > cut) nextSeen[r.id + '|' + r.updated_at] = 1; });
    var st = sheetStore_(), names = Object.keys(tbls).filter(function (t) { return SCHEMA[t]; }), n = 0;
    names.forEach(function (t) {
      var data = sbBackupGet_(c, tok, 'select=data&tbl=eq.' + encodeURIComponent(t) + '&deleted=eq.false&order=pos.asc,id.asc');
      st.replaceAll(t, data.map(function (r) { return (r.data || []).map(sbBackupCell_); }));
      n += data.length;
    });
    if (typeof SpreadsheetApp !== 'undefined') SpreadsheetApp.flush();
    props.setProperties({ SB_LAST: max || '', SB_SEEN: JSON.stringify(nextSeen), SB_BACKUP_AT: new Date().toISOString(), SB_BACKUP_ERR: '' });
    return names.length ? 'Copied ' + names.join(', ') + ' (' + n + ' rows)' : 'No changes';
  } catch (e) {
    props.setProperties({ SB_BACKUP_ERR: String(e && e.message || e), SB_BACKUP_ERR_AT: new Date().toISOString() });
    throw e;
  } finally { lock.releaseLock(); }
}
function sbBackupTrigger_() {
  var has = ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'backupSync'; });
  if (!has) ScriptApp.newTrigger('backupSync').timeBased().everyMinutes(10).create();
}
/* Run once from the Apps Script editor: grants permission and starts the 10-minute timer */
function installBackup() {
  sbBackupTrigger_();
  var msg = sbBackupCfg_() ? backupSync() : 'Timer is on. Now open the app: ตั้งค่า → เชื่อมต่อ → สำรองไป Google Sheet';
  Logger.log(msg);
  return msg;
}
function sbBackupStatus_() {
  var p = PropertiesService.getScriptProperties();
  var timer = false; try { timer = ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'backupSync'; }); } catch (e) { }
  var cfg = !!sbBackupCfg_();
  return { on: cfg && timer, configured: cfg, timer: timer, email: p.getProperty('SB_EMAIL') || '', at: p.getProperty('SB_BACKUP_AT') || '', error: p.getProperty('SB_BACKUP_ERR') || '', errorAt: p.getProperty('SB_BACKUP_ERR_AT') || '' };
}
API.backupStatus = function () {
  if (typeof PropertiesService === 'undefined') return { backup: { on: false } };
  return { backup: sbBackupStatus_() };
};
API.backupNow = function () {
  if (typeof PropertiesService === 'undefined') fail_('Backup runs only in Apps Script');
  return { message: backupSync(), backup: sbBackupStatus_() };
};
API.backupConfig = function (p) {
  if (typeof PropertiesService === 'undefined') fail_('Backup runs only in Apps Script');
  checkPasscode_('settings_access', p.passcode);
  var url = str_(p.url).replace(/\/(rest\/v1\/?)?$/, '');
  if (!/^https:\/\/[a-z0-9-]+\.supabase\.(co|in)$/.test(url)) fail_('Bad Supabase URL');
  var c = { url: url, key: str_(p.key), email: str_(p.email), password: String(p.password || '') };
  if (!c.key) fail_('Key is required');
  sbBackupLogin_(c); // check before saving
  try { sbBackupTrigger_(); } catch (e) { fail_('NEED_AUTH'); }
  var props = PropertiesService.getScriptProperties();
  props.setProperties({ SB_URL: c.url, SB_KEY: c.key, SB_EMAIL: c.email, SB_PASSWORD: c.password, SB_LAST: '', SB_SEEN: '{}', SB_BACKUP_ERR: '' });
  if (!c.email) { props.deleteProperty('SB_EMAIL'); props.deleteProperty('SB_PASSWORD'); }
  var msg = backupSync();
  return { message: msg, backup: sbBackupStatus_() };
};

/* Make shared functions visible to the browser */
if (typeof window !== 'undefined') {
  window.INR = {
    SCHEMA: SCHEMA, API: API, DEFAULT_LISTS: DEFAULT_LISTS, PASSCODE_SCOPES: PASSCODE_SCOPES,
    buildModel: buildModel_, buildExt: buildExt_, buildCases: buildCases_, parseContrast: parseContrast_,
    computeStock: computeStock_, isContrast: isContrast_, today: today_, fiscalYearBE: fiscalYearBE_,
    memoryStore: memoryStore_, setStore: function (s) { Store = s; }, version: INR_VERSION,
    run: function (action, payload) {
      var fn = API[action];
      if (!fn || action.charAt(0) === '_') return { success: false, error: 'Unknown action: ' + action };
      try { var r = fn(payload || {}) || {}; r.success = true; return r; }
      catch (e) { return { success: false, error: String(e && e.message || e) }; }
    }
  };
}


/* =====================================================================
 * INR Stock v2 — front end (Thai UI)
 * Live mode: talks to the Apps Script web app.
 * Demo mode: runs the same API (Code.js) in the browser on local storage.
 * ===================================================================== */
(function () {
  'use strict';

  /* ---------------- Config & storage ---------------- */
  var LS = {
    get: function (k, d) { try { var v = localStorage.getItem(k); return v === null ? d : v; } catch (e) { return d; } },
    set: function (k, v) { try { localStorage.setItem(k, v); } catch (e) { } },
    del: function (k) { try { localStorage.removeItem(k); } catch (e) { } }
  };
  var SS = {
    get: function (k) { try { return sessionStorage.getItem(k); } catch (e) { return null; } },
    set: function (k, v) { try { sessionStorage.setItem(k, v); } catch (e) { } }
  };
  var KEY_API = 'inr2_api_url', KEY_USER = 'inr2_user', KEY_DEMO = 'inr2_demo_db', KEY_CACHE = 'inr2_cache', KEY_COLS = 'inr2_cols';

  // ใส่ URL /exec ของ Apps Script ที่นี่ เพื่อให้ทุกเครื่องเชื่อมต่ออัตโนมัติ
  var DEFAULT_API_URL = 'https://script.google.com/macros/s/AKfycbwJk1u6frvQ5OcXI01TdsJtceO_DeuDySLv2PMdJZ6ki8VMNb_9Vb85n76k8_2vl6kSyw/exec';

  function apiUrl() { var u = LS.get(KEY_API, ''); if (u === 'demo') return ''; u = u || DEFAULT_API_URL; return u ? u.replace(/\/dev$/, '/exec') : ''; }
  function isLive() { return sbOn() || !!apiUrl(); }

  /* =====================================================================
   * Supabase backend
   * All business rules run in the browser (the same Code.js as before) on a local copy of the data.
   * Changed rows are then written to Supabase (one table: inr_rows). Other devices pick up changes
   * by asking "what changed since ...", every few seconds and before every save.
   * ===================================================================== */
  // Put the project URL and anon key here so every device connects without typing them
  var DEFAULT_SB_URL = 'https://aehepitzbpfgvcceyenz.supabase.co';
  var DEFAULT_SB_KEY = 'sb_publishable_7-qjUmi6HMoI1Id9CfKeVA_zProCKME';
  var KEY_SB = 'inr2_sb', KEY_SB_SESSION = 'inr2_sb_session', KEY_SB_CACHE = 'inr2_sb_cache', KEY_SB_OUTBOX = 'inr2_sb_outbox';
  function sbCfg() {
    try { var c = JSON.parse(LS.get(KEY_SB, '') || 'null'); if (c && c.url && c.key) return c; } catch (e) { }
    return DEFAULT_SB_URL && DEFAULT_SB_KEY ? { url: DEFAULT_SB_URL, key: DEFAULT_SB_KEY } : null;
  }
  function sbOn() { return LS.get(KEY_API, '') !== 'demo' && !!sbCfg(); }
  var SB = { db: null, last: '', keys: {}, session: null, outbox: [], pushing: null, polling: null };
  function sbSession() { if (!SB.session) { try { SB.session = JSON.parse(LS.get(KEY_SB_SESSION, '') || 'null'); } catch (e) { SB.session = null; } } return SB.session; }
  function sbSaveSession(s) {
    SB.session = s ? { access_token: s.access_token, refresh_token: s.refresh_token, expires_at: s.expires_at || (Math.floor(Date.now() / 1000) + (s.expires_in || 3600)), email: (s.user && s.user.email) || (SB.session && SB.session.email) || '' } : null;
    if (SB.session) LS.set(KEY_SB_SESSION, JSON.stringify(SB.session)); else LS.del(KEY_SB_SESSION);
  }
  function sbAuth(grant, body) {
    var c = sbCfg();
    return fetch(c.url.replace(/\/$/, '') + '/auth/v1/token?grant_type=' + grant, { method: 'POST', headers: { apikey: c.key, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then(function (r) { return r.json().then(function (j) { if (!r.ok) { var e = new Error(j.error_description || j.msg || j.message || ('HTTP ' + r.status)); e.auth = r.status >= 400 && r.status < 500; throw e; } return j; }); });
  }
  function sbLogin(email, pw) { return sbAuth('password', { email: email, password: pw }).then(function (j) { sbSaveSession(j); return j; }); }
  function sbLogout() { sbSaveSession(null); LS.del(KEY_SB_CACHE); location.reload(); }
  var refreshing = null;
  function sbHdr(tok, extra) {
    var h = { apikey: sbCfg().key };
    if (tok) h.Authorization = 'Bearer ' + tok;
    for (var k in (extra || {})) h[k] = extra[k];
    return h;
  }
  function sbToken(force) {
    var s = sbSession();
    if (!s) return Promise.resolve(null); // no login: the publishable key alone (anon role)
    if (!force && s.expires_at - 60 > Date.now() / 1000) return Promise.resolve(s.access_token);
    if (!refreshing) refreshing = sbAuth('refresh_token', { refresh_token: s.refresh_token }).then(function (j) { sbSaveSession(j); refreshing = null; return j.access_token; }, function (e) { refreshing = null; if (e.auth) { sbSaveSession(null); return null; } throw e; });
    return refreshing;
  }
  function sbFetch(path, opts, retried) {
    var c = sbCfg();
    return sbToken().then(function (tok) {
      opts = opts || {};
      var h = sbHdr(tok, { 'Content-Type': 'application/json' });
      for (var k in (opts.headers || {})) h[k] = opts.headers[k];
      return fetch(c.url.replace(/\/$/, '') + '/rest/v1/' + path, { method: opts.method || 'GET', headers: h, body: opts.body });
    }).then(function (r) {
      if (r.status === 401 && !retried && sbSession()) return sbToken(true).then(function () { return sbFetch(path, opts, true); });
      if (!r.ok) return r.text().then(function (t) { var m = t; try { m = JSON.parse(t).message || t; } catch (e) { } throw new Error('Supabase: ' + m); });
      return r.status === 204 || (opts.method && opts.method !== 'GET') ? null : r.json();
    });
  }

  /* ----- local copy ----- */
  function sbLoadCache() {
    if (SB.db) return true;
    try {
      var c = JSON.parse(LS.get(KEY_SB_CACHE, '') || 'null');
      if (c && c.url === sbCfg().url && c.db) { SB.db = c.db; SB.last = c.last || ''; }
    } catch (e) { }
    try { SB.outbox = JSON.parse(LS.get(KEY_SB_OUTBOX, '') || '[]'); } catch (e) { SB.outbox = []; }
    return !!SB.db;
  }
  var cacheTimer = null;
  function sbSaveCache() {
    clearTimeout(cacheTimer);
    cacheTimer = setTimeout(function () { try { LS.set(KEY_SB_CACHE, JSON.stringify({ url: sbCfg().url, db: SB.db, last: SB.last })); } catch (e) { LS.del(KEY_SB_CACHE); } }, 300);
  }
  function sbTables() {
    var by = {};
    Object.keys(INR.SCHEMA).forEach(function (n) { by[n] = []; });
    Object.keys(SB.db || {}).forEach(function (id) { var r = SB.db[id]; if (!r.deleted) (by[r.tbl] = by[r.tbl] || []).push([r.pos, id, r.data]); });
    var t = {}; SB.keys = {};
    Object.keys(by).forEach(function (n) {
      by[n].sort(function (a, b) { return a[0] - b[0] || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0); });
      t[n] = by[n].map(function (x) { return x[2]; });
      SB.keys[n] = by[n].map(function (x) { return x[1]; });
    });
    return t;
  }
  function sbMerge(rows) {
    var changed = false, mine = {};
    SB.outbox.forEach(function (o) { mine[o.id] = 1; }); // not yet on the server: keep the local version
    rows.forEach(function (r) {
      if (r.updated_at > SB.last) SB.last = r.updated_at;
      if (mine[r.id]) return;
      var cur = SB.db[r.id];
      if (cur && cur.deleted === r.deleted && cur.pos === r.pos && JSON.stringify(cur.data) === JSON.stringify(r.data)) return;
      if (r.deleted && !cur) return;
      SB.db[r.id] = { tbl: r.tbl, pos: r.pos, data: r.data, deleted: r.deleted };
      changed = true;
    });
    return changed;
  }
  // Fetch rows changed since the last pull (all rows the first time)
  function sbPull() {
    if (!SB.db) SB.db = {};
    var first = !SB.last, since = '';
    if (!first) { var d = new Date(new Date(SB.last).getTime() - 15000); since = '&updated_at=gt.' + encodeURIComponent(d.toISOString()); }
    var all = [], page = 0, size = 1000;
    var step = function () {
      return sbFetch('inr_rows?select=id,tbl,pos,data,deleted,updated_at' + (first ? '&deleted=eq.false' : since) + '&order=updated_at.asc,id.asc&limit=' + size + '&offset=' + (page * size)).then(function (rows) {
        all = all.concat(rows);
        if (rows.length === size) { page++; return step(); }
        var ch = sbMerge(all);
        if (first && !SB.last) SB.last = new Date(0).toISOString();
        if (ch || first) sbSaveCache();
        return ch || first;
      });
    };
    return step();
  }

  /* ----- run an action on a copy, then write the changed rows ----- */
  function newRowId() { return 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
  function syncStore(tables, keys, meta) {
    var pad = function (n, r) { var w = INR.SCHEMA[n] ? INR.SCHEMA[n].length : r.length, o = []; for (var i = 0; i < w; i++) o.push(r[i] === undefined || r[i] === null ? '' : r[i]); return o; };
    var t = function (n) { if (!tables[n]) tables[n] = []; if (!keys[n]) keys[n] = []; return tables[n]; };
    var seq = 0;
    return {
      rows: t,
      append: function (n, rows) { t(n); rows.forEach(function (r) { var id = newRowId(); tables[n].push(pad(n, r)); keys[n].push(id); meta.pos[id] = Date.now() + (seq++) / 1000; }); meta.touched[n] = 1; },
      update: function (n, i, row) { t(n)[i] = pad(n, row); meta.touched[n] = 1; },
      remove: function (n, i) { t(n).splice(i, 1); keys[n].splice(i, 1); meta.touched[n] = 1; },
      replaceAll: function (n, rows) { tables[n] = rows.map(function (r) { return pad(n, r); }); keys[n] = rows.map(function (r, i) { var id = newRowId() + i; meta.pos[id] = i; return id; }); meta.touched[n] = 1; }
    };
  }
  function sbApplyLocal(action, payload) {
    var tables = JSON.parse(JSON.stringify(sbTables())), keys = JSON.parse(JSON.stringify(SB.keys));
    var meta = { touched: {}, pos: {} };
    INR.setStore(syncStore(tables, keys, meta));
    var r = INR.run(action, JSON.parse(JSON.stringify(payload || {})));
    if (!r.success) return r;
    var ops = [];
    Object.keys(meta.touched).forEach(function (n) {
      var seen = {};
      (keys[n] || []).forEach(function (id, i) {
        seen[id] = 1;
        var cur = SB.db[id], data = tables[n][i];
        if (!cur || cur.deleted) ops.push({ id: id, tbl: n, pos: meta.pos[id] !== undefined ? meta.pos[id] : Date.now(), data: data, deleted: false });
        else if (JSON.stringify(cur.data) !== JSON.stringify(data)) ops.push({ id: id, tbl: n, pos: cur.pos, data: data, deleted: false });
      });
      Object.keys(SB.db).forEach(function (id) { var cur = SB.db[id]; if (cur.tbl === n && !cur.deleted && !seen[id]) ops.push({ id: id, tbl: n, pos: cur.pos, data: cur.data, deleted: true }); });
    });
    ops.forEach(function (o) { SB.db[o.id] = { tbl: o.tbl, pos: o.pos, data: o.data, deleted: o.deleted }; });
    if (ops.length) { sbSaveCache(); sbQueue(ops); }
    r.tables = sbTables();
    return r;
  }
  function sbQueue(ops) {
    SB.outbox = SB.outbox.concat(ops);
    try { LS.set(KEY_SB_OUTBOX, JSON.stringify(SB.outbox)); } catch (e) { }
    sbFlush();
  }
  var flushFails = 0;
  function sbFlush() {
    if (SB.pushing || !SB.outbox.length) return SB.pushing || Promise.resolve();
    $('#sync').classList.add('on', 'saving');
    var batch = SB.outbox.slice(0, 500);
    SB.pushing = sbFetch('inr_rows?on_conflict=id', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify(batch) })
      .then(function () {
        flushFails = 0;
        SB.outbox = SB.outbox.slice(batch.length);
        try { LS.set(KEY_SB_OUTBOX, JSON.stringify(SB.outbox)); } catch (e) { }
        SB.pushing = null;
        if (SB.outbox.length) return sbFlush();
        $('#sync').classList.remove('on', 'saving');
      }, function (e) {
        SB.pushing = null;
        flushFails++;
        if (flushFails === 1) toast('ยังบันทึกขึ้นเซิร์ฟเวอร์ไม่ได้ จะลองใหม่อัตโนมัติ (' + e.message + ')', 'err');
        setTimeout(sbFlush, Math.min(30000, 3000 * flushFails));
        if (e.message === 'LOGIN') renderLogin();
      });
    return SB.pushing;
  }
  /* ----- photos and PDFs: Supabase Storage (private bucket, signed-in users only) ----- */
  var SB_BUCKET = 'inr-files';
  var UPLOAD_FIELDS = { saveAsset: ['photo', 'ASSET'], markDamaged: ['photo', 'DAMAGE'], addMaint: ['file', 'MAINT'] };
  function sbBase() { return sbCfg().url.replace(/\/$/, ''); }
  // Upload a data: URL, return "sb:<path>". Keeps the data: URL if the upload fails (moved later).
  function sbUpload(dataUrl, prefix) {
    var m = /^data:([^;,]+)[;,]/.exec(dataUrl || '');
    if (!m) return Promise.resolve(dataUrl);
    var mime = m[1], ext = mime === 'application/pdf' ? '.pdf' : mime === 'image/png' ? '.png' : mime === 'image/webp' ? '.webp' : '.jpg';
    var d = new Date(), path = prefix.toLowerCase() + '/' + d.getFullYear() + '/' + prefix + '_' + d.toISOString().replace(/\D/g, '').slice(0, 14) + '_' + Math.random().toString(36).slice(2, 7) + ext;
    var send = function (blob, retried) {
      return sbToken(retried).then(function (tok) {
        return fetch(sbBase() + '/storage/v1/object/' + SB_BUCKET + '/' + path, { method: 'POST', headers: sbHdr(tok, { 'Content-Type': mime, 'x-upsert': 'true' }), body: blob });
      }).then(function (r) {
        if (r.status === 401 && !retried && sbSession()) return send(blob, true);
        if (!r.ok) return r.text().then(function (t) { throw new Error('Storage ' + r.status + ': ' + t.slice(0, 120)); });
        SBF.cache['sb:' + path] = { url: dataUrl, exp: Date.now() + 36e5 }; // show the local copy until reload
        return 'sb:' + path;
      });
    };
    return fetch(dataUrl).then(function (r) { return r.blob(); }).then(function (b) { return send(b, false); });
  }
  function sbUploadPayload(action, payload) {
    var f = UPLOAD_FIELDS[action];
    if (!f || !payload || !/^data:/.test(payload[f[0]] || '')) return Promise.resolve(payload);
    return sbUpload(payload[f[0]], f[1]).then(function (p) { var o = {}; for (var k in payload) o[k] = payload[k]; o[f[0]] = p; return o; },
      function (e) { console.warn('upload later:', e.message); return payload; });
  }
  // Turn "sb:path" into short-lived signed links, for <img src> and <a href>
  var SBF = { cache: {}, busy: false, obs: null };
  function fattr(u, attr) {
    u = u || '';
    if (!/^sb:/.test(u)) return attr + '="' + esc(u) + '"';
    var c = SBF.cache[u], ok = c && c.exp > Date.now();
    return (ok ? attr + '="' + esc(c.url) + '" ' : '') + 'data-sbf="' + esc(u) + '" data-sbfa="' + attr + '"';
  }
  function sbResolveFiles() {
    if (SBF.busy || !sbOn()) return;
    var els = [].slice.call(document.querySelectorAll('[data-sbf]')), need = {};
    els.forEach(function (el) {
      var u = el.getAttribute('data-sbf'), a = el.getAttribute('data-sbfa'), c = SBF.cache[u];
      if (c && c.exp > Date.now()) { if (el.getAttribute(a) !== c.url) el.setAttribute(a, c.url); el.removeAttribute('data-sbf'); }
      else need[u.slice(3)] = 1;
    });
    var paths = Object.keys(need);
    if (!paths.length) return;
    SBF.busy = true;
    sbToken().then(function (tok) {
      return fetch(sbBase() + '/storage/v1/object/sign/' + SB_BUCKET, { method: 'POST', headers: sbHdr(tok, { 'Content-Type': 'application/json' }), body: JSON.stringify({ expiresIn: 43200, paths: paths }) });
    }).then(function (r) { return r.ok ? r.json() : []; }).then(function (list) {
      (list || []).forEach(function (x) {
        var s = x.signedURL || x.signedUrl; if (!s) return;
        SBF.cache['sb:' + x.path] = { url: /^https?:/.test(s) ? s : sbBase() + '/storage/v1' + (s.charAt(0) === '/' ? '' : '/') + s, exp: Date.now() + 42000e3 };
      });
    }).catch(function () { }).then(function () {
      SBF.busy = false;
      paths.forEach(function (p) { if (!SBF.cache['sb:' + p]) SBF.cache['sb:' + p] = { url: '', exp: Date.now() + 60000 }; }); // missing file: don't ask again for a minute
      sbResolveFiles();
    });
  }
  function sbWatchFiles() {
    if (SBF.obs || !window.MutationObserver) return;
    var t = null;
    SBF.obs = new MutationObserver(function () { clearTimeout(t); t = setTimeout(sbResolveFiles, 20); });
    SBF.obs.observe(document.body, { childList: true, subtree: true });
  }
  // Move photos that were saved inside the rows (older saves, or saved offline) into Storage
  var migrating = false;
  function sbMigrateFiles() {
    if (migrating || !SB.db || SB.outbox.length || !navigator.onLine) return;
    var jobs = [];
    Object.keys(SB.db).forEach(function (id) {
      var r = SB.db[id];
      if (r.tbl !== 'Assets' || r.deleted) return;
      var d = r.data;
      if (/^data:/.test(d[7] || '') || /"data:/.test(d[11] || '') || /"data:/.test(d[12] || '')) jobs.push(id);
    });
    if (!jobs.length) return;
    migrating = true;
    var moved = 0;
    var one = function (i) {
      if (i >= jobs.length) { migrating = false; if (moved) setTables(sbTables(), true, true); return; }
      var id = jobs[i], d0 = SB.db[id].data, urls = [];
      if (/^data:/.test(d0[7] || '')) urls.push([d0[7], 'ASSET']);
      [[11, 'MAINT'], [12, 'DAMAGE']].forEach(function (c) { var re = /"(data:[^"]+)"/g, x; while ((x = re.exec(d0[c[0]] || ''))) if (!urls.some(function (u) { return u[0] === x[1]; })) urls.push([x[1], c[1]]); });
      var swap = [];
      Promise.all(urls.map(function (u) { return sbUpload(u[0], u[1]).then(function (p) { swap.push([u[0], p]); }); })).then(function () {
        var cur = SB.db[id];
        if (!cur || cur.deleted) return;
        var d = cur.data.map(function (v, k) {
          if (k !== 7 && k !== 11 && k !== 12 || typeof v !== 'string') return v;
          swap.forEach(function (w) { v = v.split(w[0]).join(w[1]); });
          return v;
        });
        cur.data = d; sbSaveCache();
        sbQueue([{ id: id, tbl: cur.tbl, pos: cur.pos, data: d, deleted: false }]);
        moved++;
      }, function (e) { console.warn('photo move failed', id, e.message); }).then(function () { one(i + 1); });
    };
    one(0);
  }

  function sbApi(action, payload, uploaded) {
    sbLoadCache();
    if (!uploaded && UPLOAD_FIELDS[action]) return sbUploadPayload(action, payload).then(function (p) { return sbApi(action, p, true); });
    if (action === 'getData') {
      return sbPull().then(function () {
        var t = sbTables();
        if (!t.Settings.length && !t.Others.length) { var s = sbApplyLocal('setup', {}); if (!s.success) throw new Error(s.error); t = s.tables; }
        sbFlush();
        return { success: true, tables: t, version: INR.version };
      }).catch(function (e) { return e.message === 'LOGIN' ? { success: false, needLogin: true, error: 'กรุณาเข้าสู่ระบบ' } : { success: false, error: e.message }; });
    }
    // Get the latest from other devices first (quick), then apply. Works offline from the local copy.
    var pre = Promise.race([sbPull().catch(function () { }), new Promise(function (res) { setTimeout(res, 1200); })]);
    return pre.then(function () {
      try { return sbApplyLocal(action, payload); } catch (e) { return { success: false, error: String(e && e.message || e) }; }
    });
  }
  function sbStartPolling() {
    if (SB.polling) return;
    sbWatchFiles(); sbResolveFiles();
    setTimeout(sbMigrateFiles, 3000);
    var tick = function () {
      if (document.hidden || !S.M) return;
      sbPull().then(function (ch) { if (ch && !SB.outbox.length) setTables(sbTables(), true, true); }).catch(function () { });
    };
    SB.polling = setInterval(tick, 5000);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) tick(); });
    window.addEventListener('online', function () { sbFlush(); tick(); });
  }

  /* ----- login screen ----- */
  function renderLogin(msg, email) {
    $('#loading').classList.add('hidden');
    S.M = null;
    $('#view').innerHTML = '<div class="login card">' + cardH('เข้าสู่ระบบ', 'users') +
      '<div class="form-grid"><label class="f full"><span>อีเมล</span><input id="lg-email" type="email" autocomplete="username" value="' + esc(email || (sbSession() || {}).email || LS.get('inr2_last_email', '')) + '"></label>' +
      '<label class="f full"><span>รหัสผ่าน</span><input id="lg-pw" type="password" autocomplete="current-password"></label></div>' +
      (msg ? '<p class="neg small">' + esc(msg) + '</p>' : '') +
      '<button class="btn primary block mt" id="lg-go">' + ic('check', 'sm') + 'เข้าสู่ระบบ</button></div>';
    var go = function () {
      var e = $('#lg-email').value.trim(), p = $('#lg-pw').value;
      if (!e || !p) return;
      $('#lg-go').disabled = true;
      sbLogin(e, p).then(function () { LS.set('inr2_last_email', e); $('#loading').classList.remove('hidden'); loadData(); }, function (err) { renderLogin(/invalid/i.test(err.message) ? 'อีเมลหรือรหัสผ่านไม่ถูกต้อง' : err.message, e); });
    };
    $('#lg-go').onclick = go;
    $('#lg-pw').addEventListener('keydown', function (ev) { if (ev.key === 'Enter') go(); });
  }

  /* ----- one-time import from the Google Sheet (Apps Script web app) ----- */
  function sbImportFromSheet() {
    var url = DEFAULT_API_URL;
    return confirmBox('นำเข้าข้อมูลทั้งหมดจาก Google Sheet มาแทนข้อมูลใน Supabase?\n(รหัสผ่านต่างๆ ยังคงเดิม)', 'นำเข้า', true).then(function (ok) {
      if (!ok) return;
      toast('กำลังดึงข้อมูลจาก Google Sheet…');
      return fetch(url, { method: 'POST', redirect: 'follow', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action: 'getData', payload: {} }) })
        .then(function (r) { return r.json(); })
        .then(function (r) {
          if (!r.success || !r.tables) throw new Error(r.error || 'อ่านข้อมูลจาก Google Sheet ไม่ได้');
          var ops = [], n = 0;
          Object.keys(SB.db).forEach(function (id) { var c = SB.db[id]; if (!c.deleted && c.tbl !== 'Settings' && r.tables[c.tbl]) ops.push({ id: id, tbl: c.tbl, pos: c.pos, data: c.data, deleted: true }); });
          Object.keys(r.tables).forEach(function (tbl) {
            if (tbl === 'Settings' || !INR.SCHEMA[tbl]) return;
            r.tables[tbl].forEach(function (row, i) { ops.push({ id: 'g' + tbl.slice(0, 3) + '_' + i + '_' + Date.now().toString(36), tbl: tbl, pos: i, data: row, deleted: false }); n++; });
          });
          ops.forEach(function (o) { SB.db[o.id] = { tbl: o.tbl, pos: o.pos, data: o.data, deleted: o.deleted }; });
          sbSaveCache(); sbQueue(ops);
          setTables(sbTables());
          return sbFlush().then(function () { toast('นำเข้า ' + n0(n) + ' แถวแล้ว', 'ok'); });
        })
        .catch(function (e) { toast('นำเข้าไม่สำเร็จ: ' + e.message, 'err'); });
    });
  }

  /* ---------------- State ---------------- */
  var S = {
    page: 'home',
    user: LS.get(KEY_USER, ''),
    sub: { reports: 'overview', settings: 'lists' },
    tables: null, M: null, cases: [],
    f: {
      stockQ: '', stockCat: [], stockFilter: '', stockSort: { k: 'category', d: 1 },
      movQ: '', movType: '', movFrom: '', movTo: '', movLimit: 300,
      histQ: '', histFrom: '', histTo: '', histLimit: 200,
      repFrom: '', repTo: '', repQ: '', repView: 'month', repShift: '', repMonth: '',
      listKey: 'diseases'
    },
    cart: [], caseDraft: null, editingCase: null, listDraft: null,
    moveLines: null, countVals: {}, hoVals: {}
  };

  /* ---------------- Icons ---------------- */
  var IC = {
    home: '<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
    casePlus: '<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4V3h6v1M12 10v6M9 13h6"/>',
    history: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5M12 7v5l3 2"/>',
    box: '<path d="M21 8 12 3 3 8l9 5 9-5zM3 8v8l9 5 9-5V8M12 13v8"/>',
    swap: '<path d="M7 4 3 8l4 4M3 8h14M17 20l4-4-4-4M21 16H7"/>',
    count: '<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4V3h6v1M9 12l2 2 4-4"/>',
    building: '<path d="M4 21V5a1 1 0 0 1 1-1h9a1 1 0 0 1 1 1v16M15 9h4a1 1 0 0 1 1 1v11M3 21h18M8 8h3M8 12h3M8 16h3"/>',
    list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
    chart: '<path d="M4 20V10M10 20V4M16 20v-7M21 20H3"/>',
    gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    download: '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>',
    print: '<path d="M7 9V3h10v6M7 17H5a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-2"/><rect x="7" y="14" width="10" height="7"/>',
    columns: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16M15 4v16"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
    edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13 7 4 4"/>',
    trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
    refresh: '<path d="M20 11a8 8 0 0 0-14.6-4.5L4 8M4 4v4h4M4 13a8 8 0 0 0 14.6 4.5L20 16M20 20v-4h-4"/>',
    x: '<path d="M6 6l12 12M18 6 6 18"/>',
    up: '<path d="m6 15 6-6 6 6"/>', down: '<path d="m6 9 6 6 6-6"/>', right: '<path d="m9 6 6 6-6 6"/>',
    alert: '<path d="M12 3 2 20h20z"/><path d="M12 10v4M12 17h.01"/>',
    minus: '<path d="M5 12h14"/>',
    drop: '<path d="M12 3s6 7 6 11a6 6 0 0 1-12 0c0-4 6-11 6-11z"/>',
    bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10 21a2 2 0 0 0 4 0"/>',
    mega: '<path d="M3 10v4h4l6 4V6L7 10zM16 9a4 4 0 0 1 0 6M19 6a8 8 0 0 1 0 12"/>',
    menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
    grip: '<circle cx="9" cy="6" r="1.2"/><circle cx="15" cy="6" r="1.2"/><circle cx="9" cy="12" r="1.2"/><circle cx="15" cy="12" r="1.2"/><circle cx="9" cy="18" r="1.2"/><circle cx="15" cy="18" r="1.2"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
    moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>',
    users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 7M18 14a6 6 0 0 1 3.5 6"/>',
    layers: '<path d="m12 3 9 5-9 5-9-5z"/><path d="m3 13 9 5 9-5"/>',
    key: '<circle cx="8" cy="15" r="4"/><path d="m11 12 9-9M17 6l3 3M15 8l2 2"/>',
    link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
    pulse: '<path d="M3 12h4l3-8 4 16 3-8h4"/>',
    calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
    check: '<path d="m5 12 5 5 9-10"/>',
    inbox: '<path d="M3 13h5l1 3h6l1-3h5M5 5h14l2 8v6a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-6z"/>',
    archive: '<rect x="3" y="4" width="18" height="5" rx="1"/><path d="M5 9v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9M10 13h4"/>',
    undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-3"/>',
    monitor: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
    wrench: '<path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.6 2.6-2.4-.6-.6-2.4z"/>',
    scan: '<path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M7 12h10"/>',
    qr: '<rect x="4" y="4" width="6" height="6"/><rect x="14" y="4" width="6" height="6"/><rect x="4" y="14" width="6" height="6"/><path d="M14 14h2v2h-2zM18 18h2v2h-2zM14 18h2M18 14h2"/>',
    camera: '<path d="M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><circle cx="12" cy="13" r="3.5"/>',
    paperclip: '<path d="m21 11-8.5 8.5a5 5 0 0 1-7-7L14 4a3.3 3.3 0 0 1 4.7 4.7l-8.5 8.5a1.7 1.7 0 0 1-2.4-2.4L15.5 7"/>',
    file: '<path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8z"/><path d="M14 3v5h5M9 13h6M9 17h6"/>',
    cart: '<circle cx="9" cy="20" r="1.5"/><circle cx="18" cy="20" r="1.5"/><path d="M2 3h3l2.7 12.4a1 1 0 0 0 1 .8h9.6a1 1 0 0 0 1-.8L21 7H6"/>',
    truck: '<path d="M2 6h12v10H2zM14 10h4l3 3v3h-7"/><circle cx="6" cy="18" r="2"/><circle cx="17" cy="18" r="2"/>',
    repeat: '<path d="m17 2 4 4-4 4"/><path d="M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4"/><path d="M21 13v2a3 3 0 0 1-3 3H3"/>',
    copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4V5a1 1 0 0 1 1-1h10v1"/>',
    eye: '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>'
  };
  function ic(name, cls) { return '<svg class="ic ' + (cls || '') + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' + (IC[name] || '') + '</svg>'; }

  /* ---------------- Navigation ---------------- */
  var NAV = [
    { sec: '', items: [{ id: 'home', t: 'หน้าแรก', i: 'home' }, { id: 'cases', t: 'บันทึกเคส', i: 'casePlus' }] },
    { sec: 'คลังเวชภัณฑ์', items: [{ id: 'stock', t: 'คลังเวชภัณฑ์', i: 'box' }, { id: 'move', t: 'รับ / จ่าย / โอน', i: 'swap' }, { id: 'recon', t: 'กระทบยอด', i: 'count' }] },
    { sec: 'งานอื่น', items: [{ id: 'swap', t: 'แลก / ยืม', i: 'repeat' }, { id: 'proc', t: 'จัดซื้อ', i: 'cart' }, { id: 'assets', t: 'ครุภัณฑ์', i: 'monitor' }, { id: 'reports', t: 'สถิติ', i: 'chart' }, { id: 'settings', t: 'ตั้งค่า', i: 'gear' }] }
  ];
  var PAGES = {};
  NAV.forEach(function (s) { s.items.forEach(function (it) { PAGES[it.id] = it; }); });
  // Pages that hold sub-pages as tabs: [sub id, label, icon, render fn name]
  var GROUPS = {
    cases: [['new', 'บันทึกเคส', 'casePlus', 'pCase'], ['history', 'ประวัติเคส', 'history', 'pHistory']],
    recon: [['count', 'INR Stock', 'count', 'pCount'], ['ho', 'HO Stock', 'building', 'pHo']],
    swap: [['quota', 'ของทดแทน', 'repeat', 'pQuota'], ['buffer', 'คลังสำรอง', 'archive', 'pBuffer'], ['loans', 'ยืม / ให้ยืม', 'users', 'pLoans']],
    proc: [['ebidding', 'E-Bidding', 'list', 'pPlan'], ['contract', 'สัญญา', 'file', 'pPlan'], ['po', 'PO', 'file', 'pOrders'], ['sp', 'ซื้อเฉพาะ', 'cart', 'pOrders'], ['receiving', 'รับของ', 'truck', 'pReceiving']]
  };
  // Old page ids → [group, sub]
  var ALIAS = { 'case': ['cases', 'new'], history: ['cases', 'history'], count: ['recon', 'count'], ho: ['recon', 'ho'], movements: ['move', ''], quota: ['swap', 'quota'], buffer: ['swap', 'buffer'], vexchange: ['swap', 'buffer'], loans: ['swap', 'loans'], receiving: ['proc', 'receiving'] };
  var BNAV = [['home', 'หน้าแรก', 'home'], ['case', 'บันทึกเคส', 'casePlus'], ['stock', 'คลังเวชภัณฑ์', 'box'], ['move', 'รับ/จ่าย/โอน', 'swap'], ['more', 'เมนู', 'menu']];

  /* ---------------- Labels ---------------- */
  var LOC = { Main: 'คลัง INR', Retail: 'คลังปลีก', Buffer: 'คลังสำรอง' };
  function locName(l) { return LOC[l] || l || '—'; }
  var TYPE = { 'Procedure Use': 'ใช้ในเคส', 'Stock In': 'รับเข้า', 'Stock Out': 'จ่ายออก', 'Adjustment': 'ปรับยอด', 'Add Device': 'เพิ่มรายการ', 'Edit Device': 'แก้ไขรายการ', 'HO Check': 'ตรวจ HO' };
  function typeName(x) {
    if (x.type === 'Stock In' && x.from && x.to) return 'โอน';
    return TYPE[x.type] || x.type;
  }
  var MTH = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
  function monthLabel(k) { return MTH[+k.slice(5, 7) - 1] + ' ' + String(+k.slice(0, 4) + 543).slice(2); }
  function fmtDate(d) {
    if (!d || !/^\d{4}-\d{2}-\d{2}/.test(d)) return d || '';
    return +d.slice(8, 10) + ' ' + MTH[+d.slice(5, 7) - 1] + ' ' + String(+d.slice(0, 4) + 543).slice(2);
  }

  /* ---------------- Utils ---------------- */
  function $(s, r) { return (r || document).querySelector(s); }
  function $$(s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); }
  function esc(s) { return String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function n0(v) { return (Number(v) || 0).toLocaleString('en-US', { maximumFractionDigits: 2 }); }
  function money(v) { return (Number(v) || 0).toLocaleString('en-US', { maximumFractionDigits: 2 }); }
  function pct(v) { return (Math.round((Number(v) || 0) * 1000) / 10) + '%'; }
  function numTd(v, cls) { return '<td class="num' + (v < 0 ? ' neg' : '') + (cls ? ' ' + cls : '') + '">' + n0(v) + '</td>'; }
  function today() { return INR.today(); }
  function monthKey(d) { return (d || '').slice(0, 7); }
  function debounce(fn, ms) { var t; return function () { var a = arguments; clearTimeout(t); t = setTimeout(function () { fn.apply(null, a); }, ms); }; }
  function addMonths(k, n) { var y = +k.slice(0, 4), m = +k.slice(5, 7) - 1 + n; y += Math.floor(m / 12); m = ((m % 12) + 12) % 12; return y + '-' + (m < 9 ? '0' : '') + (m + 1); }
  function monthRange(a, b) { var o = [], k = a, g = 0; while (k <= b && g++ < 60) { o.push(k); k = addMonths(k, 1); } return o; }
  function daysInMonth(k) { return new Date(+k.slice(0, 4), +k.slice(5, 7), 0).getDate(); }
  function itemName(id) { var it = S.M && S.M.itemsById[id]; if (it) return it.name; var g = S.M && S.M.groupsById[id]; return g ? g.name : id; }
  function uniq(a) { var o = {}; return a.filter(function (x) { if (!x || o[x]) return false; o[x] = 1; return true; }).sort(); }
  function options(list, sel, blank) {
    return (blank !== undefined ? '<option value="">' + esc(blank) + '</option>' : '') + list.map(function (v) {
      var val = typeof v === 'object' ? v.v : v, lab = typeof v === 'object' ? v.l : v;
      return '<option value="' + esc(val) + '"' + (String(val) === String(sel) ? ' selected' : '') + '>' + esc(lab) + '</option>';
    }).join('');
  }
  function staffSelect(id, sel) {
    sel = sel || S.user;
    return '<label class="f req"><span>ผู้บันทึก</span><select id="' + id + '"><option value="">เลือก</option>' + S.M.users.map(function (u) {
      return '<option value="' + esc(u.nickname) + '"' + (u.nickname === sel ? ' selected' : '') + '>' + esc(u.nickname) + '</option>';
    }).join('') + '</select></label>';
  }
  /* Compact recorder picker that sits on the same row as the search box */
  function staffInline(id, sel) {
    sel = sel || S.user;
    return '<select id="' + id + '" class="staff-in" required title="ผู้บันทึก" aria-label="ผู้บันทึก"><option value="">ผู้บันทึก</option>' + S.M.users.map(function (u) {
      return '<option value="' + esc(u.nickname) + '"' + (u.nickname === sel ? ' selected' : '') + '>' + esc(u.nickname) + '</option>';
    }).join('') + '</select>';
  }
  function rememberUser(u) { if (u) { S.user = u; LS.set(KEY_USER, u); } }
  function locOptions(sel) { return options(['Main', 'Retail', 'Buffer'].map(function (l) { return { v: l, l: locName(l) }; }), sel); }
  function searchBox(id, val, ph) { return '<div class="search">' + ic('search', 'sm') + '<input type="search" id="' + id + '" value="' + esc(val) + '" placeholder="' + esc(ph || 'ค้นหา') + '"></div>'; }
  function catChips(id, cur) {
    return '<div class="cat-chips" id="' + id + '">' + S.M.lists.categories.map(function (c) { return '<button type="button" class="chip' + (c === cur ? ' on' : '') + '" data-cat="' + esc(c) + '">' + esc(c) + '</button>'; }).join('') + '</div>';
  }
  function bindCatChips(id, get, set) {
    var bs = $$('#' + id + ' [data-cat]');
    bs.forEach(function (b) { b.onclick = function () { var v = b.dataset.cat === get() ? '' : b.dataset.cat; bs.forEach(function (x) { x.classList.toggle('on', x.dataset.cat === v); }); set(v); }; });
  }
  function emptyHtml(msg, icon) { return '<div class="empty">' + ic(icon || 'inbox') + '<span>' + esc(msg) + '</span></div>'; }
  function cardH(title, icon, right) { return '<div class="card-h"><h2>' + (icon ? ic(icon) : '') + '<span>' + title + '</span></h2><span class="spacer"></span>' + (right || '') + '</div>'; }

  /* ---------------- Toast, modal, confirm, passcode ---------------- */
  function toast(msg, kind) {
    var el = document.createElement('div');
    el.className = 'toast ' + (kind || '');
    el.innerHTML = (kind === 'ok' ? ic('check', 'sm') : kind === 'err' ? ic('alert', 'sm') : '') + '<span>' + esc(msg) + '</span>';
    $('#toasts').appendChild(el);
    setTimeout(function () { el.remove(); }, kind === 'err' ? 5000 : 2800);
  }

  var stack = [];
  function openModal(o) {
    var ov = document.createElement('div');
    ov.className = 'overlay';
    ov.innerHTML = '<div class="modal ' + (o.size || '') + '" role="dialog" aria-modal="true"><div class="modal-h"><h3>' + o.title + '</h3><button class="icon-btn" data-x aria-label="ปิด">' + ic('x') + '</button></div><div class="modal-b">' + o.body + '</div>' + (o.footer ? '<div class="modal-f">' + o.footer + '</div>' : '') + '</div>';
    document.body.appendChild(ov);
    var m = { el: ov, close: function () { ov.remove(); stack = stack.filter(function (x) { return x !== m; }); if (o.onClose) o.onClose(); } };
    ov.addEventListener('mousedown', function (e) { if (e.target === ov) m.close(); });
    $('[data-x]', ov).onclick = m.close;
    stack.push(m);
    if (o.onMount) o.onMount(ov, m);
    if (!o.noFocus) { var f = $('input:not([readonly]), select, textarea', ov); if (f && window.innerWidth > 768) setTimeout(function () { f.focus(); }, 30); }
    return m;
  }
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && stack.length) stack[stack.length - 1].close(); });

  function confirmBox(msg, ok, danger) {
    return new Promise(function (res) {
      var done = false;
      var m = openModal({
        title: 'ยืนยัน', size: 'narrow', noFocus: true, body: '<div style="white-space:pre-wrap;overflow-wrap:anywhere">' + esc(msg) + '</div>',
        footer: '<button class="btn" data-no>ยกเลิก</button><button class="btn ' + (danger ? 'danger' : 'primary') + '" data-yes>' + (ok || 'ยืนยัน') + '</button>',
        onClose: function () { if (!done) res(false); },
        onMount: function (el, m) {
          $('[data-no]', el).onclick = function () { m.close(); };
          $('[data-yes]', el).onclick = function () { done = true; m.close(); res(true); };
        }
      });
    });
  }

  function askPasscode(desc) {
    return new Promise(function (res) {
      var done = false;
      var m = openModal({
        title: 'ใส่รหัส', size: 'narrow',
        body: '<p class="muted" style="margin:0 0 12px;overflow-wrap:anywhere">' + esc(desc) + '</p><input type="password" inputmode="numeric" autocomplete="off" id="pc-in" class="pin">',
        footer: '<button class="btn" data-no>ยกเลิก</button><button class="btn primary" data-yes>ยืนยัน</button>',
        onClose: function () { if (!done) res(null); },
        onMount: function (el, m) {
          var go = function () { var v = $('#pc-in', el).value; if (!v) return; done = true; m.close(); res(v); };
          $('[data-no]', el).onclick = function () { m.close(); };
          $('[data-yes]', el).onclick = go;
          $('#pc-in', el).addEventListener('keydown', function (e) { if (e.key === 'Enter') go(); });
          setTimeout(function () { $('#pc-in', el).focus(); }, 30);
        }
      });
    });
  }

  /* ---------------- API ---------------- */
  var demoTables = null;
  function demoInit() {
    try { demoTables = JSON.parse(LS.get(KEY_DEMO, '') || 'null'); } catch (e) { demoTables = null; }
    if (demoTables && !demoTables.EBidding) demoTables = null; // older demo without round 2 data
    if (!demoTables) { demoTables = buildDemoData(); LS.set(KEY_DEMO, JSON.stringify(demoTables)); }
    INR.setStore(INR.memoryStore(demoTables, function () { LS.set(KEY_DEMO, JSON.stringify(demoTables)); }));
  }

  var busy = 0;
  function setSync(on) { $('#sync').classList.toggle('on', on); }
  function api(action, payload) {
    if (sbOn()) return sbApi(action, payload);
    busy++; setSync(true);
    var done = function (r) { busy--; if (!busy) setSync(false); return r; };
    if (!isLive()) {
      return new Promise(function (res) {
        setTimeout(function () {
          var r = INR.run(action, JSON.parse(JSON.stringify(payload || {})));
          if (r.tables) r.tables = JSON.parse(JSON.stringify(r.tables));
          res(done(r));
        }, 100);
      });
    }
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, 45000);
    return fetch(apiUrl(), {
      method: 'POST', mode: 'cors', redirect: 'follow',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action: action, payload: payload || {} }),
      signal: ctrl ? ctrl.signal : undefined
    }).then(function (r) { return r.json(); })
      .catch(function (e) { return { success: false, error: 'เชื่อมต่อเซิร์ฟเวอร์ไม่ได้' + (e.name === 'AbortError' ? ' (หมดเวลา)' : '') }; })
      .then(function (r) { clearTimeout(timer); return done(r); });
  }

  var SERVER_TH = [
    [/^Item added$/, 'เพิ่มรายการแล้ว'], [/^Item updated$/, 'บันทึกแล้ว'], [/^Item deleted$/, 'ลบแล้ว'],
    [/^Marked as free item$/, 'ตั้งเป็นของฟรีแล้ว'], [/^Marked as paid item$/, 'ตั้งเป็นของเสียเงินแล้ว'],
    [/^(\d+) movement\(s\) saved$/, 'บันทึก $1 รายการแล้ว'], [/^(\d+) adjustment\(s\) saved$/, 'ปรับยอด $1 รายการแล้ว'],
    [/^HO stock updated for (\d+) item\(s\)$/, 'อัปเดตยอด HO $1 รายการแล้ว'], [/^Deleted (\d+) row\(s\)$/, 'ลบแล้ว'],
    [/^Case saved$/, 'บันทึกเคสแล้ว'], [/^Case updated$/, 'แก้ไขเคสแล้ว'], [/^Group saved$/, 'บันทึกกลุ่มแล้ว'],
    [/^Item added to group$/, 'เพิ่มเข้ากลุ่มแล้ว'], [/^Item removed from group$/, 'นำออกจากกลุ่มแล้ว'], [/^Group deleted$/, 'ลบกลุ่มแล้ว'],
    [/^List saved$/, 'บันทึกแล้ว'], [/^Staff saved$/, 'บันทึกแล้ว'], [/^Staff deleted$/, 'ลบแล้ว'],
    [/^Passcode updated$/, 'เปลี่ยนรหัสแล้ว'], [/^Announcement saved$/, 'บันทึกประกาศแล้ว'], [/^Announcement deleted$/, 'ลบประกาศแล้ว'], [/^Order saved$/, 'บันทึกลำดับแล้ว'],
    [/^Wrong passcode$/, 'รหัสไม่ถูกต้อง'], [/^Patient HN is required$/, 'กรุณากรอก HN'], [/^Choose at least one procedure$/, 'เลือกหัตถการอย่างน้อย 1 รายการ'],
    [/^Choose at least one technologist$/, 'เลือกผู้ปฏิบัติงานอย่างน้อย 1 คน'],
    [/^Please choose who is recording this.*$/, 'กรุณาเลือกผู้บันทึก'], [/^No changes: the counts match the system$/, 'ยอดตรงกับระบบ ไม่มีการเปลี่ยนแปลง'],
    [/^Another item already uses the name "(.*)"$/, 'มีชื่อ "$1" อยู่แล้ว'], [/^Remove all (\d+) item\(s\) from the group first$/, 'นำรายการออกจากกลุ่มก่อน ($1 รายการ)'],
    [/^This item has stock movements or cases.*$/, 'ลบไม่ได้ เพราะมีประวัติแล้ว ให้ปรับยอดเป็น 0 แทน'],
    [/^Piece (\d+) was already used$/, 'ของทดแทนชิ้นที่ $1 ถูกใช้ไปแล้ว'], [/^Piece (\d+) is out of range$/, 'ไม่มีของทดแทนชิ้นที่ $1'], [/^Quota does not match the item$/, 'โควตาไม่ตรงกับรายการ'],
    [/^Nickname already used$/, 'ชื่อเล่นนี้มีแล้ว'], [/^Passcode must be at least 4 characters$/, 'รหัสต้องมีอย่างน้อย 4 ตัว'],
    [/^Enter at least one HO count$/, 'กรอกยอด HO อย่างน้อย 1 รายการ'], [/^Add at least one item with quantity > 0$/, 'เลือกรายการและจำนวน'],
    [/^Device name is required$/, 'กรุณากรอกชื่อรายการ'], [/^Category is required$/, 'กรุณาเลือกหมวด'], [/^Group name is required$/, 'กรุณากรอกชื่อกลุ่ม'],
    [/^First name and nickname are required$/, 'กรุณากรอกชื่อและชื่อเล่น'], [/^Title is required$/, 'กรุณากรอกหัวข้อ'],
    [/^Saved$/, 'บันทึกแล้ว'], [/^Deleted$/, 'ลบแล้ว'], [/^Cancelled$/, 'ยกเลิกแล้ว'], [/^Received into stock$/, 'รับเข้าคลังแล้ว'], [/^Record not found$/, 'ไม่พบรายการ'],
    [/^Choose the item actually used$/, 'เลือกของที่ใช้จริง'], [/^Choose the substituted item$/, 'เลือกรายการที่ตัดแทน'], [/^Quota must be more than 0$/, 'โควตาต้องมากกว่า 0'],
    [/^Choose an item$/, 'เลือกรายการ'], [/^Quantity must be more than 0$/, 'จำนวนต้องมากกว่า 0'], [/^Vendor is required$/, 'กรุณากรอกบริษัท'],
    [/^This hold was already returned$/, 'รายการนี้คืนแล้ว'], [/^Pickup date is required$/, 'กรุณากรอกวันที่รับคืน'], [/^Pickup person is required$/, 'กรุณากรอกผู้มารับ'],
    [/^Choose the item sent to the vendor$/, 'เลือกรายการที่ส่งออก'], [/^Choose the item received from the vendor$/, 'เลือกรายการที่รับเข้า'],
    [/^Department is required$/, 'กรุณากรอกหน่วยงาน'], [/^Document number is required for external loans$/, 'ยืมภายนอกต้องมีเลขที่เอกสาร'],
    [/^Items not in stock can only be tracked \(Track Only\)$/, 'รายการที่ไม่มีในคลังเลือกได้เฉพาะ "ไม่กระทบสต็อก"'], [/^Only (\d+) left to return$/, 'คืนได้อีก $1 เท่านั้น'],
    [/^This record was changed on another device$/, 'รายการนี้ถูกแก้จากเครื่องอื่น ปิดแล้วเปิดใหม่'], [/^Returned quantity is more than the loan quantity$/, 'จำนวนที่คืนรวมมากกว่าจำนวนที่ยืม'],
    [/^Stock movements of this loan do not match its history$/, 'ประวัติสต็อกของรายการยืมนี้ไม่ครบ แก้ได้เฉพาะเลขที่เอกสารและหมายเหตุ'],
    [/^The deposit does not have enough left$/, 'ของในรายการรับฝากไม่พอ หรือถูกใช้ในเคสอื่นแล้ว'], [/^This deposit was already returned to the company$/, 'รายการรับฝากนี้คืนบริษัทแล้ว แก้จำนวนไม่ได้'],
    [/^Exchange the (\d+) used piece\(s\) before returning this deposit$/, 'ยังค้างแลก $1 ชิ้น แลกให้ครบก่อนคืนบริษัท'], [/^This deposit was used in a case and cannot be deleted$/, 'ลบไม่ได้ เพราะมีเคสที่ใช้ของฝากนี้แล้ว'],
    [/^Only (\d+) left to exchange$/, 'ค้างแลกอยู่ $1 ชิ้นเท่านั้น'],
    [/^Hospital asset code is required$/, 'กรุณากรอกเลขครุภัณฑ์'], [/^Asset name is required$/, 'กรุณากรอกชื่อครุภัณฑ์'], [/^Room is required$/, 'กรุณากรอกห้อง'],
    [/^Date is required$/, 'กรุณากรอกวันที่'], [/^Type is required$/, 'กรุณาเลือกประเภท'], [/^Damage date is required$/, 'กรุณากรอกวันที่'], [/^Cause is required$/, 'กรุณากรอกสาเหตุ'],
    [/^Only images or PDF files$/, 'รองรับเฉพาะรูปหรือ PDF'], [/^File is larger than 10 MB$/, 'ไฟล์ใหญ่เกิน 10 MB'],
    [/^Fiscal year is required$/, 'กรุณากรอกปีงบประมาณ'], [/^Plan quantity must be more than 0$/, 'จำนวนตามแผนต้องมากกว่า 0'], [/^Cancel its contracts first$/, 'ยกเลิกสัญญาที่ผูกอยู่ก่อน'],
    [/^Choose an active E-Bidding plan$/, 'เลือกแผน E-Bidding ที่ยังไม่ยกเลิก'], [/^Contract number is required$/, 'กรุณากรอกเลขที่สัญญา'], [/^Start and end dates are required$/, 'กรุณากรอกวันเริ่มและสิ้นสุด'],
    [/^End date must be on or after the start date$/, 'วันสิ้นสุดต้องไม่ก่อนวันเริ่ม'], [/^Contract quantity must be more than 0$/, 'จำนวนตามสัญญาต้องมากกว่า 0'], [/^Choose a contract$/, 'เลือกสัญญา'],
    [/^Order quantity must be more than 0$/, 'จำนวนสั่งต้องมากกว่า 0'], [/^This PO was already received$/, 'PO นี้รับของแล้ว'], [/^This contract is (.*)$/, 'สัญญานี้ปิดแล้ว'],
    [/^This order was already received$/, 'รายการนี้รับของแล้ว'], [/^Choose an order$/, 'เลือกใบสั่งซื้อ'], [/^This order is cancelled$/, 'ใบสั่งนี้ถูกยกเลิก'],
    [/^This order already has a receipt \((.*)\)$/, 'ใบสั่งนี้มีใบรับของแล้ว ($1)'], [/^Completed receipts are locked$/, 'ใบรับที่รับเข้าคลังแล้วแก้ไขไม่ได้'],
    [/^This receipt is (.*)$/, 'ใบรับนี้ดำเนินการแล้ว'], [/^Allocate the quantity to at least one stock item$/, 'เลือกรายการในคลังอย่างน้อย 1 รายการ'],
    [/^Allocated (.*) but the document says (.*)$/, 'จัดสรร $1 แต่ใบส่งของระบุ $2'], [/^Cancel its PO lots first$/, 'ยกเลิก PO ที่ผูกอยู่ก่อน'],
    [/^Received orders cannot be cancelled$/, 'รับของแล้ว ยกเลิกไม่ได้'], [/^Delete its contracts first$/, 'ลบสัญญาที่ผูกอยู่ก่อน'], [/^Delete its PO lots first$/, 'ลบ PO ที่ผูกอยู่ก่อน'],
    [/^Delete or cancel its receipt first$/, 'ลบหรือยกเลิกใบรับของก่อน'], [/^The item of a hold cannot be changed.*$/, 'เปลี่ยนรายการไม่ได้ ให้ลบแล้วเพิ่มใหม่']
  ];
  function trMsg(m) {
    if (!m) return m;
    for (var i = 0; i < SERVER_TH.length; i++) if (SERVER_TH[i][0].test(m)) return m.replace(SERVER_TH[i][0], SERVER_TH[i][1]);
    return m;
  }

  /* Saves that are shown at once: the same server code runs on a copy of the data in the browser,
     the screen updates immediately, and the Google Sheet is written in the background. */
  var INSTANT = { saveCase: 1, stockMove: 1, adjust: 1, hoCheck: 1, saveHold: 1, returnHold: 1, saveLoan: 1, returnLoan: 1, vendorExchange: 1, saveQuota: 1, saveAnnouncement: 1, reorderAnnouncements: 1, addMaint: 1, saveEBidding: 1, saveContract: 1, savePO: 1, saveSP: 1 };
  var pending = 0, pendingTables = null;
  function runLocal(action, payload) {
    var copy = JSON.parse(JSON.stringify(S.tables));
    INR.setStore(INR.memoryStore(copy, null));
    var r = INR.run(action, JSON.parse(JSON.stringify(payload || {})));
    if (r.success) r.tables = copy;
    return r;
  }
  function act(action, payload, okMsg) {
    if (isLive() && !sbOn() && S.tables && INSTANT[action] && !(action === 'saveCase' && payload.editOf)) {
      var t0 = Date.now(), local;
      try { local = runLocal(action, payload); } catch (e) { local = null; }
      if (local && !local.success) { toast(trMsg(local.error), 'err'); return Promise.resolve(false); }
      if (local) {
        S.lastSaveMs = Date.now() - t0;
        pending++; setSync(true); $('#sync').classList.add('saving');
        setTables(local.tables, true);
        toast(okMsg || trMsg(local.message) || 'บันทึกแล้ว', 'ok');
        api(action, payload).then(function (r) {
          pending--;
          if (!pending) $('#sync').classList.remove('saving');
          if (!r || !r.success) {
            toast('บันทึกลง Google Sheet ไม่สำเร็จ: ' + trMsg((r && r.error) || 'เกิดข้อผิดพลาด'), 'err');
            pendingTables = null; loadData();
            return;
          }
          if (r.tables) pendingTables = r.tables;
          if (!pending && pendingTables) { var t = pendingTables; pendingTables = null; setTables(t, false, true); }
        });
        return Promise.resolve(local);
      }
    }
    return api(action, payload).then(function (r) {
      if (!r || !r.success) { toast(trMsg((r && r.error) || 'เกิดข้อผิดพลาด'), 'err'); return false; }
      if (r.tables) setTables(r.tables);
      toast(okMsg || trMsg(r.message) || 'บันทึกแล้ว', 'ok');
      return r;
    });
  }

  function setTables(t, skipCache, quiet) {
    S.tables = t;
    S.M = INR.buildModel(t);
    S.X = INR.buildExt(t, S.M);
    S.cases = INR.buildCases(S.M.txns);
    if (!skipCache) { try { LS.set(KEY_CACHE, JSON.stringify({ url: apiUrl(), t: t })); } catch (e) { } }
    // A quiet refresh (server copy after an instant save) does not redraw while someone is typing on the page
    var a = document.activeElement;
    if (quiet && a && a !== document.body && $('#view').contains(a) && /INPUT|SELECT|TEXTAREA/.test(a.tagName)) return;
    render();
  }

  /* Never leave a blank page: show what went wrong */
  function showFatal(msg) {
    try { $('#loading').classList.add('hidden'); } catch (e) { }
    var v = document.getElementById('view'); if (!v) return;
    v.innerHTML = '<div class="card">' + cardH('แสดงหน้านี้ไม่ได้', 'alert') + '<p class="neg" style="overflow-wrap:anywhere">' + esc(msg) + '</p><div class="row"><button class="btn primary" id="fx-retry">' + ic('refresh', 'sm') + 'ลองใหม่</button><button class="btn" id="fx-home">หน้าแรก</button><button class="btn" id="fx-demo">ใช้ข้อมูลตัวอย่าง</button></div></div>';
    $('#fx-retry').onclick = function () { location.reload(); };
    $('#fx-home').onclick = function () { S.page = 'home'; render(); };
    $('#fx-demo').onclick = function () { LS.set(KEY_API, 'demo'); location.reload(); };
  }
  window.addEventListener('error', function (e) { if (e.message && (/(app|Code)\.js/.test(e.filename || '') || !$('#view').children.length)) showFatal(e.message + (e.filename ? ' (' + e.filename.split('/').pop() + ':' + e.lineno + ')' : '')); });
  window.addEventListener('unhandledrejection', function (e) { if (!$('#view').children.length || !S.M) showFatal(String(e.reason && e.reason.message || e.reason)); });

  function loadData() {
    return api('getData', {}).then(function (r) {
      $('#loading').classList.add('hidden');
      if (r.needLogin) { renderLogin(); return false; }
      if (sbOn() && r.success) { sbStartPolling(); setTables(r.tables); return true; }
      if (!r.success) { toast(trMsg(r.error), 'err'); if (!S.tables) renderConnectError(trMsg(r.error)); return false; }
      if (!r.tables || !r.tables.Inventory) { renderConnectError('เซิร์ฟเวอร์ตอบกลับไม่ถูกต้อง ให้วาง Code.js ล่าสุดใน Apps Script แล้ว Deploy เป็น New version'); return false; }
      S.serverVersion = r.version || '';
      if (pending) return true;
      setTables(r.tables);
      return true;
    });
  }

  /* ---------------- Shell ---------------- */
  function navHtml() {
    return NAV.map(function (s) {
      return (s.sec ? '<div class="nav-sec">' + s.sec + '</div>' : '') + s.items.map(function (it) {
        return '<button data-page="' + it.id + '" class="' + (S.page === it.id ? 'active' : '') + '">' + ic(it.i) + '<span>' + it.t + '</span></button>';
      }).join('');
    }).join('');
  }
  function renderShell() {
    $('#nav').innerHTML = navHtml();
    $('#more-nav').innerHTML = navHtml();
    $('#bnav').innerHTML = BNAV.map(function (b) {
      var on = b[0] === 'more' ? ['home', 'cases', 'stock', 'move'].indexOf(S.page) < 0 : (b[0] === 'case' ? S.page === 'cases' : S.page === b[0]);
      return '<button data-b="' + b[0] + '" class="' + (on ? 'active' : '') + '">' + ic(b[2]) + '<span>' + b[1] + '</span></button>';
    }).join('');
    $$('[data-page]').forEach(function (b) { b.onclick = function () { closeMore(); go(b.dataset.page); }; });
    $$('[data-b]').forEach(function (b) { b.onclick = function () { if (b.dataset.b === 'more') toggleMore(); else { closeMore(); go(b.dataset.b); } }; });
    var p = PAGES[S.page];
    $('#page-icon').innerHTML = ic(p.i);
    $('#page-title').textContent = p.t;
    document.title = 'INR Inventory · ' + p.t;
    $('#live').innerHTML = '<span class="dot ' + (isLive() ? '' : 'demo') + '" title="' + (isLive() ? 'ออนไลน์' : 'ข้อมูลตัวอย่าง') + '"></span>';
    $('#live').style.cursor = isLive() ? '' : 'pointer';
    $('#live').onclick = isLive() ? null : function () { confirmBox('กำลังใช้ข้อมูลตัวอย่าง\nกลับไปใช้ข้อมูลจริง?', 'ใช้ข้อมูลจริง').then(function (ok) { if (ok) { LS.del(KEY_API); location.reload(); } }); };
  }
  function toggleMore() { $('#more-sheet').classList.toggle('open'); }
  function closeMore() { $('#more-sheet').classList.remove('open'); }

  function go(page, sub) {
    if (page === 'plan' || page === 'orders') { sub = sub || (page === 'plan' ? (S.sub.plan || 'ebidding') : (S.sub.orders || 'po')); page = 'proc'; }
    var a = ALIAS[page];
    if (a) { page = a[0]; sub = a[1] || sub; }
    S.page = page;
    if (sub) S.sub[page] = sub;
    window.scrollTo(0, 0);
    render();
    animateView();
  }

  function render() {
    try { renderPage(); } catch (e) { showFatal((e && e.message || e) + ''); if (window.console) console.error(e); }
  }
  function renderPage() {
    renderShell();
    if (!S.M) { $('#view').innerHTML = '<div class="empty">' + ic('refresh') + '<span>กำลังโหลดข้อมูล…</span></div>'; return; }
    var v = $('#view');
    var FN = {
      home: pHome, pCase: pCase, pHistory: pHistory, stock: pStock, move: pMove, pCount: pCount, pHo: pHo, reports: pReports, settings: pSettings,
      pQuota: pQuota, pBuffer: pBuffer, pLoans: pLoans, pPlan: pPlan, pOrders: pOrders, pReceiving: pReceiving, assets: pAssets
    };
    var g = GROUPS[S.page], st = $('#subtabs');
    st.innerHTML = '';
    if (!g) { FN[S.page](v); return; }
    var cur = g.filter(function (x) { return x[0] === S.sub[S.page]; })[0] || g[0];
    S.sub[S.page] = cur[0];
    if (S.page === 'proc') { if (cur[3] === 'pPlan') S.sub.plan = cur[0]; if (cur[3] === 'pOrders') S.sub.orders = cur[0]; }
    st.innerHTML = tabsHtml(S.page, g.map(function (x) { return [x[0], x[1], x[2]]; }), true);
    v.innerHTML = '<div id="gv"></div>';
    bindTabs(st, S.page);
    FN[cur[3]]($('#gv'));
  }
  var INNER_TABS_OFF = { plan: 1, orders: 1 };

  function tabsHtml(key, list, main) {
    if (INNER_TABS_OFF[key]) return '';
    if (main) return list.map(function (s) { return '<button data-sub="' + s[0] + '" class="' + (S.sub[key] === s[0] ? 'active' : '') + '">' + (s[2] ? ic(s[2], 'sm') : '') + '<span>' + s[1] + '</span></button>'; }).join('');
    return '<div class="tabs' + (main ? ' gtabs' : '') + '">' + list.map(function (s) { return '<button data-sub="' + s[0] + '" class="' + (S.sub[key] === s[0] ? 'active' : '') + '">' + (s[2] ? ic(s[2], 'sm') : '') + s[1] + '</button>'; }).join('') + '</div>';
  }
  function bindTabs(root, key, cb) { $$('[data-sub]', root).forEach(function (b) { b.onclick = function () { S.sub[key] = b.dataset.sub; cb ? cb() : render(); animateView(); }; }); }
  function animateView() { var v = $('#view'); if (!v) return; v.classList.remove('enter'); void v.offsetWidth; v.classList.add('enter'); }

  function renderConnectError(err) {
    $('#view').innerHTML = '<div class="card">' + cardH('โหลดข้อมูลไม่ได้', 'alert') + '<p class="neg">' + esc(err) + '</p><div class="row"><button class="btn" id="ce-retry">' + ic('refresh', 'sm') + 'ลองใหม่</button><button class="btn" id="ce-demo">ใช้ข้อมูลตัวอย่าง</button></div></div>';
    $('#ce-retry').onclick = loadData;
    $('#ce-demo').onclick = function () { LS.set(KEY_API, 'demo'); location.reload(); };
  }

  /* ---------------- Charts ---------------- */
  // Statistics palette: distinct hues that read on light and dark backgrounds
  var SHADES = ['#10b981', '#3b82f6', '#f59e0b', '#8b5cf6', '#ec4899', '#06b6d4', '#ef4444', '#84cc16', '#6366f1', '#f97316', '#14b8a6', '#94a3b8'];
  function barsHtml(pairs, max, fmt) {
    if (!pairs.length) return emptyHtml('ไม่มีข้อมูล', 'chart');
    max = max || Math.max.apply(null, pairs.map(function (p) { return p[1]; })) || 1;
    fmt = fmt || n0;
    return '<div class="bars">' + pairs.map(function (p, i) {
      return '<div class="bar-r"><span class="lab" title="' + esc(p[0]) + '">' + esc(p[0]) + '</span><span class="track"><span class="fill" style="width:' + (p[1] / max * 100) + '%;background:' + SHADES[i % SHADES.length] + ';animation-delay:' + (i * 40) + 'ms"></span></span><span class="val">' + fmt(p[1]) + '</span></div>';
    }).join('') + '</div>';
  }
  function donutHtml(pairs) {
    var total = pairs.reduce(function (a, p) { return a + p[1]; }, 0);
    if (!total) return emptyHtml('ยังไม่มีเคส', 'chart');
    var r = 58, c = 2 * Math.PI * r, off = 0;
    var arcs = pairs.map(function (p, i) {
      var len = p[1] / total * c;
      var s = '<circle cx="75" cy="75" r="' + r + '" fill="none" stroke="' + SHADES[i % SHADES.length] + '" stroke-width="20" stroke-dasharray="' + len + ' ' + (c - len) + '" stroke-dashoffset="' + (-off) + '" transform="rotate(-90 75 75)"><title>' + esc(p[0]) + ': ' + p[1] + '</title></circle>';
      off += len; return s;
    }).join('');
    return '<div class="donut-wrap"><svg width="150" height="150" viewBox="0 0 150 150">' + arcs + '<text x="75" y="76" text-anchor="middle" font-size="24" font-weight="700" style="fill:var(--ink)">' + total + '</text><text x="75" y="95" text-anchor="middle" font-size="12" style="fill:var(--muted)">เคส</text></svg><div class="legend">' +
      pairs.map(function (p, i) { return '<div class="lg"><i style="background:' + SHADES[i % SHADES.length] + '"></i><span title="' + esc(p[0]) + '">' + esc(p[0]) + '</span><b>' + p[1] + '</b></div>'; }).join('') + '</div></div>';
  }
  function colsHtml(pairs) {
    var max = Math.max.apply(null, pairs.map(function (p) { return p[1]; }).concat([1]));
    return '<div class="cols">' + pairs.map(function (p, i) {
      return '<div class="col" title="' + esc(p[0]) + ': ' + p[1] + '"><span class="n">' + (p[1] || '') + '</span><span class="b" style="height:' + (p[1] / max * 125) + 'px;animation-delay:' + (i * 50) + 'ms' + (p[1] === max && max > 0 ? ';background:' + SHADES[1] : '') + '"></span><span class="x">' + esc(p[0]) + '</span></div>';
    }).join('') + '</div>';
  }
  function countBy(arr, fn) { var o = {}; arr.forEach(function (x) { var ks = fn(x); (Array.isArray(ks) ? ks : [ks]).forEach(function (k) { if (k) o[k] = (o[k] || 0) + 1; }); }); return o; }
  function sortedPairs(o, limit) { var a = Object.keys(o).map(function (k) { return [k, o[k]]; }).sort(function (x, y) { return y[1] - x[1]; }); return limit ? a.slice(0, limit) : a; }
  function topWithOther(pairs, n) {
    if (pairs.length <= n) return pairs;
    var rest = pairs.slice(n - 1).reduce(function (a, p) { return a + p[1]; }, 0);
    return pairs.slice(0, n - 1).concat([['อื่นๆ', rest]]);
  }

  /* ---------------- CSV & print ---------------- */
  function downloadCSV(name, rows) {
    var csv = rows.map(function (r) { return r.map(function (v) { var s = String(v === null || v === undefined ? '' : v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }).join(','); }).join('\r\n');
    var a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }));
    a.download = name + '_' + today() + '.csv';
    document.body.appendChild(a); a.click(); setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }
  function printHtml(title, html, noDate) {
    var w = window.open('', '_blank');
    if (!w) { toast('กรุณาอนุญาตป๊อปอัป', 'err'); return; }
    w.document.write('<!DOCTYPE html><html><head><meta charset="utf-8"><title>' + esc(title) + '</title><style>body{font-family:"Noto Sans Thai",sans-serif;font-size:11px;margin:16px}h1{font-size:16px;margin:0 0 4px}table{border-collapse:collapse;width:100%}th,td{border:1px solid #ccc;padding:4px 6px;text-align:left}th{background:#f3f4f6}.num{text-align:right}svg{display:none}</style></head><body><h1>' + esc(title) + '</h1>' + (noDate ? '' : '<div style="color:#666;margin-bottom:8px">' + esc(fmtDate(today())) + '</div>') + html + '<script>window.onload=function(){window.print()}<\/script></body></html>');
    w.document.close();
  }
  function tableHtml(head, rows) {
    return '<table><thead><tr>' + head.map(function (h) { return '<th>' + esc(h) + '</th>'; }).join('') + '</tr></thead><tbody>' + rows.map(function (r) { return '<tr>' + r.map(function (c) { return '<td' + (typeof c === 'number' ? ' class="num"' : '') + '>' + esc(typeof c === 'number' ? n0(c) : c) + '</td>'; }).join('') + '</tr>'; }).join('') + '</tbody></table>';
  }
  function makeSortable(table) {
    $$('th', table).forEach(function (th) {
      th.classList.add('sortable');
      th.onclick = function () {
        var ci = [].indexOf.call(th.parentNode.children, th);
        var tb = $('tbody', table), dir = th.dataset.dir === 'asc' ? -1 : 1;
        $$('th', table).forEach(function (x) { delete x.dataset.dir; });
        th.dataset.dir = dir === 1 ? 'asc' : 'desc';
        var rows = $$('tr', tb);
        rows.sort(function (a, b) {
          var x = (a.children[ci] || {}).textContent || '', y = (b.children[ci] || {}).textContent || '';
          var nx = parseFloat(x.replace(/,/g, '')), ny = parseFloat(y.replace(/,/g, ''));
          if (!isNaN(nx) && !isNaN(ny) && /^[-\d.,\s%]+$/.test(x) && /^[-\d.,\s%]+$/.test(y)) return (nx - ny) * dir;
          return x.localeCompare(y, 'th') * dir;
        });
        rows.forEach(function (r) { tb.appendChild(r); });
      };
    });
  }

  /* =====================================================================
   * หน้าแรก
   * ===================================================================== */
  function pHome(v) {
    var M = S.M, t = today(), mk = monthKey(t), yk = t.slice(0, 4);
    var monthCases = S.cases.filter(function (c) { return monthKey(c.date) === mk; });
    var todayCases = S.cases.filter(function (c) { return c.date === t; });
    var contrast = M.items.filter(function (i) { return INR.isContrast(i.category); });
    var yearCases = S.cases.filter(function (c) { return c.date.slice(0, 4) === yk; });
    var disease = topWithOther(sortedPairs(countBy(yearCases, function (c) { return c.disease || 'ไม่ระบุ'; })), 7);
    var procs = sortedPairs(countBy(monthCases, function (c) { return c.procedures; }), 8);
    var shifts = sortedPairs(countBy(monthCases, function (c) { return c.shift || 'ไม่ระบุ'; }));

    var kpi = function (k, label, val, icon, alert) { return '<div class="card kpi' + (alert ? ' alert' : '') + '" data-k="' + k + '"><span class="k-ic">' + ic(icon, 'lg') + '</span><div><div class="v">' + n0(val) + '</div><div class="l">' + label + '</div></div></div>'; };
    v.innerHTML =
      '<div class="grid g2 kpis2">' +
      kpi('today', 'เคสวันนี้', todayCases.length, 'calendar') +
      kpi('month', 'เคสเดือนนี้', monthCases.length, 'pulse') +
      '</div>' +
      '<div class="grid g2 mt masonry">' +
      '<div class="card">' + cardH('ประกาศ', 'mega', '<button class="btn sm" id="ann-add">' + ic('plus', 'sm') + 'เพิ่ม</button>') + '<div id="ann-list">' + annHtml() + '</div></div>' +
      '<div class="card">' + cardH('สารทึบรังสี', 'drop') +
      (contrast.length ? '<div class="list">' + contrast.map(function (i) { return '<div class="li"><span class="grow">' + esc(i.name) + '</span><span class="small muted nowrap hm">INR ' + n0(i.main) + ' · ปลีก ' + n0(i.retail) + '</span><span class="tag ' + (i.total < 0 ? 'red' : i.low ? 'amber' : 'g') + '">' + n0(i.total) + '</span></div>'; }).join('') + '</div>' : emptyHtml('ไม่มีรายการ')) + '</div>' +
      '<div class="card">' + cardH('ติดตาม', 'bell') + followHtml() + '</div>' +
      '<div class="card">' + cardH('การวินิจฉัย ปี ' + (+yk + 543), 'pulse') + donutHtml(disease) + '</div>' +
      '<div class="card">' + cardH('หัตถการเดือนนี้', 'chart') + barsHtml(procs) + '</div>' +
      '<div class="card">' + cardH('เคสตามเวร เดือนนี้', 'calendar') + barsHtml(shifts) + '</div>' +
      '</div>';

    $$('.kpi', v).forEach(function (k) {
      k.onclick = function () {
        var w = k.dataset.k;
        if (w === 'today') { S.f.histFrom = t; S.f.histTo = t; go('history'); }
        else if (w === 'month') { S.f.histFrom = mk + '-01'; S.f.histTo = ''; go('history'); }
        else { S.f.stockQ = ''; S.f.stockCat = []; S.f.stockSort = { k: 'total', d: 1 }; go('stock'); }
      };
    });
    $$('[data-go]', v).forEach(function (b) { b.onclick = function () { if (b.dataset.flt) { S.f.stockCat = []; S.f.stockSort = { k: 'total', d: 1 }; } go(b.dataset.go); }; });
    $$('[data-open]', v).forEach(function (r) { r.onclick = function () { openStockRow(r.dataset.open); }; });
    $('#ann-add').onclick = function () { openAnnouncement(null); };
    $$('[data-follow]', v).forEach(function (r) {
      r.onclick = function () {
        var k = r.dataset.follow;
        if (k === 'loans') { S.f.loans = { q: '', st: 'open', dir: '' }; }
        if (k === 'buffer' || k === 'vexchange') { S.f.buffer = { q: '', st: 'Holding' }; }
        if (k === 'receiving') { S.f.recv = { q: '', st: 'Awaiting Delivery' }; S.f.fy = 'all'; }
        if (k === 'orders' || k === 'plan') { S.f.fy = 'all'; S.sub[k] = k === 'plan' ? 'contract' : S.sub.orders; }
        if (k === 'assets') { S.f.assets = { tab: 'active', q: '', room: '', cat: '', st: '__due__' }; }
        go(k);
      };
    });
    bindAnn(v);
  }

  function annHtml() {
    var a = S.M.announcements;
    if (!a.length) return emptyHtml('ไม่มีประกาศ', 'mega');
    return a.map(function (x, i) {
      return '<div class="ann ' + esc(x.badge) + '"><span class="bar"></span><div style="flex:1;min-width:0"><div class="t">' + (x.badge === 'Critical' ? '<span class="tag red">สำคัญ</span> ' : '') + esc(x.title) + '</div>' + (x.content ? '<div class="c">' + esc(x.content) + '</div>' : '') + '<div class="small muted">' + esc(fmtDate(x.updatedAt.slice(0, 10))) + '</div></div>' +
        '<div class="acts"><button class="icon-btn" data-up="' + i + '"' + (i ? '' : ' disabled') + ' title="ขึ้น">' + ic('up', 'sm') + '</button><button class="icon-btn" data-down="' + i + '"' + (i < a.length - 1 ? '' : ' disabled') + ' title="ลง">' + ic('down', 'sm') + '</button><button class="icon-btn" data-edit="' + esc(x.id) + '" title="แก้ไข">' + ic('edit', 'sm') + '</button><button class="icon-btn danger" data-del="' + esc(x.id) + '" title="ลบ">' + ic('trash', 'sm') + '</button></div></div>';
    }).join('');
  }
  function bindAnn(v) {
    var a = S.M.announcements;
    $$('[data-edit]', v).forEach(function (b) { b.onclick = function () { openAnnouncement(a.filter(function (x) { return x.id === b.dataset.edit; })[0]); }; });
    $$('[data-del]', v).forEach(function (b) { b.onclick = function () { askPasscode('ลบประกาศนี้').then(function (pc) { if (pc) act('deleteAnnouncement', { id: b.dataset.del, passcode: pc }); }); }; });
    var move = function (i, d) { var ids = a.map(function (x) { return x.id; }); var t = ids[i]; ids[i] = ids[i + d]; ids[i + d] = t; act('reorderAnnouncements', { ids: ids }); };
    $$('[data-up]', v).forEach(function (b) { b.onclick = function () { move(+b.dataset.up, -1); }; });
    $$('[data-down]', v).forEach(function (b) { b.onclick = function () { move(+b.dataset.down, 1); }; });
  }
  function openAnnouncement(x) {
    x = x || { id: '', title: '', content: '', badge: 'Info' };
    var m = openModal({
      title: x.id ? 'แก้ไขประกาศ' : 'เพิ่มประกาศ',
      body: '<div class="form-grid"><label class="f req full"><span>หัวข้อ</span><input id="an-t" value="' + esc(x.title) + '"></label>' +
        '<label class="f full"><span>รายละเอียด</span><textarea id="an-c" rows="4">' + esc(x.content) + '</textarea></label>' +
        '<label class="f"><span>ระดับ</span><select id="an-b">' + options([{ v: 'Info', l: 'ทั่วไป' }, { v: 'Notice', l: 'แจ้งเตือน' }, { v: 'Critical', l: 'สำคัญ' }], x.badge) + '</select></label></div>',
      footer: '<button class="btn" data-c>ยกเลิก</button><button class="btn primary" data-s>บันทึก</button>',
      onMount: function (el, m) {
        $('[data-c]', el).onclick = function () { m.close(); };
        $('[data-s]', el).onclick = function () { act('saveAnnouncement', { id: x.id, title: $('#an-t', el).value, content: $('#an-c', el).value, badge: $('#an-b', el).value }).then(function (r) { if (r) m.close(); }); };
      }
    });
  }

  /* =====================================================================
   * คงคลัง
   * ===================================================================== */
  var COLS = [
    ['hoId', 'HO ID'], ['category', 'หมวด'], ['company', 'บริษัท'], ['buy', 'ราคาซื้อ'], ['sell', 'ราคาขาย'],
    ['main', 'คลัง INR'], ['retail', 'คลังปลีก'], ['buffer', 'คลังสำรอง'], ['total', 'รวม'],
    ['ho', 'HO'], ['diff', 'ผลต่าง'], ['perMonth', 'สต็อก/เดือน'], ['exceed', '% เกิน'],
    ['orderEst', 'ประมาณการ'], ['buyPoint', 'จุดสั่งซื้อ'], ['safety', 'ขั้นต่ำ'], ['hoChecked', 'ตรวจ HO'], ['notes', 'หมายเหตุ']
  ];
  var TEXT_COLS = ['hoId', 'category', 'company', 'notes', 'hoChecked'];
  var MOBILE_COLS = ['retail', 'total'];
  var DEFAULT_COLS = ['hoId', 'main', 'retail', 'buffer', 'total', 'ho'];
  var GROUP_ONLY = ['ho', 'diff', 'hoChecked', 'perMonth', 'exceed', 'buyPoint'];
  function visibleCols() { try { var c = JSON.parse(LS.get(KEY_COLS, '')); if (Array.isArray(c)) return c; } catch (e) { } return DEFAULT_COLS.slice(); }

  function stockRows() {
    var rows = [];
    S.M.groups.forEach(function (g) {
      if (!g.members.length) return;
      rows.push({
        key: 'G:' + g.groupId, isGroup: true, g: g, name: g.name, hoId: g.hoId, category: g.members[0].category, company: g.members[0].company,
        buy: g.buy, sell: g.sell, main: g.main, retail: g.retail, buffer: g.buffer, total: g.total, ho: g.ho, diff: g.diff,
        perMonth: g.perMonth, exceed: g.exceed, orderEst: g.orderEst, buyPoint: g.buyPoint, safety: g.safety, hoChecked: g.hoChecked, notes: '', low: g.low, members: g.members
      });
    });
    S.M.items.forEach(function (i) { if (i.groupId) return; var r = {}; for (var k in i) r[k] = i[k]; r.key = 'I:' + i.itemId; rows.push(r); });
    return rows;
  }
  function openStockRow(key) { if (key.indexOf('G:') === 0) openGroupModal(key.slice(2)); else openItemDetail(key.slice(2)); }

  function pStock(v) {
    S.f.stockFilter = '';
    v.innerHTML = '<div class="toolbar st-bar"><div class="st-row1">' + searchBox('st-q', S.f.stockQ, 'ค้นหารายการ') + msel('st-cat', S.M.lists.categories, S.f.stockCat).replace('class="msel"', 'class="msel compact"') + '</div>' +
      '<span style="position:relative"><button class="btn" id="st-cols">Filter</button></span>' +
      '<button class="btn" id="st-def">' + ic('refresh', 'sm') + 'ค่าเริ่มต้น</button>' +
      '<span class="spacer"></span>' +
      '<button class="icon-btn" id="st-csv" title="CSV">' + ic('download') + '</button><button class="icon-btn" id="st-print" title="พิมพ์">' + ic('print') + '</button>' +
      '<button class="icon-btn add" id="st-add" title="เพิ่มรายการ">' + ic('plus') + '</button>' +
      '</div>' +
      '<div class="tbl-wrap"><table class="tbl" id="st-table"></table></div><div class="small muted" style="margin-top:8px" id="st-count"></div>';
    $('#st-q').oninput = debounce(function (e) { S.f.stockQ = e.target.value; drawStock(); }, 200);
    bindMsel(v, 'st-cat', function (x) { S.f.stockCat = x; drawStock(); }, 'ทุกหมวด');
    $('#st-def').onclick = function () { LS.del(KEY_COLS); S.f.stockQ = ''; S.f.stockCat = []; S.f.stockFilter = ''; S.f.stockSort = { k: 'category', d: 1 }; pStock(v); };
    $('#st-add').onclick = function () { openItemForm(null); };
    $('#st-cols').onclick = function (e) { toggleCols(e.currentTarget.parentNode); };
    $('#st-csv').onclick = function () { var d = stockExport(); downloadCSV('INR_stock', [d.head].concat(d.rows)); };
    $('#st-print').onclick = function () { printHtml('คลังเวชภัณฑ์ INR วันที่ ' + fmtDate(today()), stockPrintHtml(), true); };
    drawStock();
  }

  function filteredStock() {
    var q = S.f.stockQ.toLowerCase(), cat = S.f.stockCat || [];
    var match = function (r) { return !q || [r.name, r.hoId, r.company, r.itemId, r.notes].join(' ').toLowerCase().indexOf(q) >= 0; };
    var rows = stockRows().filter(function (r) {
      if (cat.length && cat.indexOf(r.category) < 0) return false;
      return match(r) || (r.isGroup && r.members.some(match));
    });
    var s = S.f.stockSort, cats = S.M.lists.categories;
    // หมวด follows the order set in ตั้งค่า → รายการ (unknown ones last); names A→Z inside each หมวด
    var catIdx = function (c) { var i = cats.indexOf(c); return i < 0 ? cats.length : i; };
    var byName = function (a, b) { return String(a.name).localeCompare(String(b.name), 'th', { numeric: true, sensitivity: 'base' }); };
    rows.sort(function (a, b) {
      var x = a[s.k], y = b[s.k], r;
      if (s.k === 'category') r = (catIdx(x) - catIdx(y)) * s.d || String(x || '').localeCompare(String(y || ''), 'th') * s.d;
      else if (typeof x === 'number' || typeof y === 'number') r = ((x || 0) - (y || 0)) * s.d;
      else r = String(x || '').localeCompare(String(y || ''), 'th', { numeric: true }) * s.d;
      return r || byName(a, b);
    });
    return rows;
  }

  /* Column list for the stock table: user's choice, plus retail/total always (phones show only those) */
  function stockCols() {
    var vis = visibleCols();
    return COLS.filter(function (c) { return vis.indexOf(c[0]) >= 0; }).map(function (c) {
      var cls = (TEXT_COLS.indexOf(c[0]) < 0 ? 'num' : (c[0] === 'notes' ? '' : 'fit'));
      return { k: c[0], label: c[1], cls: cls.trim() };
    });
  }
  function cellVal(k, r) {
    var v = r[k];
    if (k === 'buy' || k === 'sell') return money(v);
    if (k === 'perMonth') return String(Math.round((v || 0) * 10) / 10);
    if (k === 'exceed') return pct(v);
    if (k === 'hoChecked') return esc(fmtDate(v));
    if (TEXT_COLS.indexOf(k) >= 0) return esc(v);
    return n0(v || 0);
  }
  function cellTd(c, r, blank) {
    if (blank) return '<td class="' + c.cls + '"></td>';
    var neg = TEXT_COLS.indexOf(c.k) < 0 && Number(r[c.k]) < 0 && ['buy', 'sell', 'exceed', 'perMonth'].indexOf(c.k) < 0;
    return '<td class="' + c.cls + (neg ? ' neg' : '') + '">' + cellVal(c.k, r) + '</td>';
  }

  function drawStock() {
    var cols = stockCols(), rows = filteredStock(), s = S.f.stockSort;
    var arrow = function (k) { return s.k === k ? (s.d > 0 ? ' ↑' : ' ↓') : ''; };
    var html = '<thead><tr><th class="sortable name" data-k="name">รายการ' + arrow('name') + '</th>' + cols.map(function (c) { return '<th class="sortable ' + c.cls + '" data-k="' + c.k + '">' + c.label + arrow(c.k) + '</th>'; }).join('') + '</tr></thead><tbody>';
    var lastCat = null, byCat = s.k === 'category';
    rows.forEach(function (r) {
      if (byCat && r.category !== lastCat) { lastCat = r.category; html += '<tr class="stock-cat"><td colspan="' + (cols.length + 1) + '">' + esc(r.category || 'ไม่ระบุหมวด') + '</td></tr>'; }
      var tags = r.free ? ' <span class="tag g">ฟรี</span>' : '';
      if (r.isGroup) {
        html += '<tr class="grp click" data-key="' + esc(r.key) + '"><td class="name">' + esc(r.name) + ' <span class="tag">' + r.members.length + ' ขนาด</span>' + tags + '</td>' + cols.map(function (c) { return cellTd(c, r); }).join('') + '</tr>';
        r.members.forEach(function (m) {
          html += '<tr class="sub click" data-key="I:' + esc(m.itemId) + '"><td class="name">' + esc(m.name) + (m.free ? ' <span class="tag g">ฟรี</span>' : '') + '</td>' + cols.map(function (c) { return cellTd(c, m, GROUP_ONLY.indexOf(c.k) >= 0); }).join('') + '</tr>';
        });
      } else {
        html += '<tr class="click" data-key="' + esc(r.key) + '"><td class="name">' + esc(r.name) + tags + '</td>' + cols.map(function (c) { return cellTd(c, r); }).join('') + '</tr>';
      }
    });
    if (!rows.length) html += '<tr><td colspan="' + (cols.length + 1) + '">' + emptyHtml('ไม่พบรายการ', 'search') + '</td></tr>';
    var tbl = $('#st-table');
    tbl.innerHTML = html + '</tbody>';
    $('#st-count').textContent = rows.length + ' รายการ';
    $$('th[data-k]', tbl).forEach(function (th) { th.onclick = function () { var k = th.dataset.k; S.f.stockSort = { k: k, d: s.k === k ? -s.d : 1 }; drawStock(); }; });
    $$('tr[data-key]', tbl).forEach(function (tr) { tr.onclick = function () { openStockRow(tr.dataset.key); }; });
  }

  function toggleCols(anchor) {
    var ex = $('.pop'); if (ex) { ex.remove(); return; }
    var vis = visibleCols();
    var pop = document.createElement('div');
    pop.className = 'pop';
    pop.innerHTML = COLS.map(function (c) { return '<label><input type="checkbox" value="' + c[0] + '"' + (vis.indexOf(c[0]) >= 0 ? ' checked' : '') + '>' + c[1] + '</label>'; }).join('') +
      '<div style="grid-column:1/-1" class="row"><button class="btn sm" data-all>ทั้งหมด</button><button class="btn sm" data-def>ค่าเริ่มต้น</button></div>';
    anchor.appendChild(pop);
    var save = function () { LS.set(KEY_COLS, JSON.stringify($$('input', pop).filter(function (i) { return i.checked; }).map(function (i) { return i.value; }))); drawStock(); };
    $$('input', pop).forEach(function (i) { i.onchange = save; });
    $('[data-all]', pop).onclick = function () { $$('input', pop).forEach(function (i) { i.checked = true; }); save(); };
    $('[data-def]', pop).onclick = function () { LS.del(KEY_COLS); pop.remove(); drawStock(); };
    setTimeout(function () {
      var off = function (e) { if (!pop.contains(e.target) && !anchor.contains(e.target)) { pop.remove(); document.removeEventListener('mousedown', off); } };
      document.addEventListener('mousedown', off);
    }, 0);
  }

  /* Print exactly what the stock table shows: same columns, rows and order */
  function stockPrintHtml() {
    var t = $('#st-table'); if (!t) return '';
    var head = $$('thead th', t).map(function (th) { return th.textContent.replace(/\s*[↑↓]\s*$/, ''); });
    var nums = $$('thead th', t).map(function (th) { return th.classList.contains('num'); });
    var body = $$('tbody tr', t).map(function (tr) {
      if (tr.classList.contains('stock-cat')) return '<tr class="cat"><td colspan="' + head.length + '">' + esc(tr.textContent) + '</td></tr>';
      if (!tr.dataset.key) return '';
      return '<tr class="' + (tr.classList.contains('grp') ? 'grp' : tr.classList.contains('sub') ? 'sub' : '') + '">' + $$('td', tr).map(function (td, i) { return '<td' + (nums[i] ? ' class="num"' : '') + '>' + esc(td.textContent) + '</td>'; }).join('') + '</tr>';
    }).join('');
    return '<style>tr.cat td{background:#e9f6f0;font-weight:600}tr.grp td{font-weight:600;background:#fafafa}tr.sub td:first-child{padding-left:18px}</style><table><thead><tr>' + head.map(function (h, i) { return '<th' + (nums[i] ? ' class="num"' : '') + '>' + esc(h) + '</th>'; }).join('') + '</tr></thead><tbody>' + body + '</tbody></table>';
  }

  function stockExport() {
    var head = ['Item ID', 'HO Item ID', 'ชื่อรายการ', 'กลุ่ม', 'หมวด', 'บริษัท', 'ราคาซื้อ', 'ราคาขาย', 'คลัง INR', 'คลังปลีก', 'คลังสำรอง', 'รวม', 'HO', 'ผลต่าง', 'ขั้นต่ำ', 'ประมาณการ', 'ฟรี', 'หมายเหตุ'];
    var rows = [];
    filteredStock().forEach(function (r) {
      (r.isGroup ? r.members : [r]).forEach(function (i) {
        rows.push([i.itemId, i.hoId, i.name, r.isGroup ? r.name : '', i.category, i.company, i.buy, i.sell, i.main, i.retail, i.buffer, i.total, r.isGroup ? r.ho : i.ho, r.isGroup ? r.diff : i.diff, i.safety, i.orderEst, i.free ? 'ฟรี' : '', i.notes]);
      });
    });
    return { head: head, rows: rows };
  }

  /* ----- Item detail / form ----- */
  /* Every calculated stock figure. s = item or its group (HO, จุดสั่งซื้อ … belong to the group), it = the item itself */
  function statPairs(s, it, tag) {
    return [['ผลต่าง HO' + tag, it.free ? '—' : '<span class="' + (s.diff < 0 ? 'neg' : '') + '">' + n0(s.diff) + '</span>'], ['ตรวจ HO ล่าสุด' + tag, esc(fmtDate(s.hoChecked)) || '—'],
      ['ขั้นต่ำ', n0(it.safety)], ['จุดสั่งซื้อ' + tag, n0(s.buyPoint)], ['ประมาณการ', n0(it.orderEst)],
      ['สต็อก/เดือน' + tag, String(Math.round((s.perMonth || 0) * 10) / 10)], ['% เกิน' + tag, pct(s.exceed)]];
  }
  /* HO Item ID that copies itself when tapped */
  function hoCopy(id) { return id ? '<button type="button" class="ho-copy" data-copy="' + esc(id) + '" title="แตะเพื่อคัดลอก"><span>' + esc(id) + '</span>' + ic('copy', 'sm') + '</button>' : ''; }
  function copyText(t) {
    var old = function () {
      var a = document.createElement('textarea'); a.value = t; a.setAttribute('readonly', ''); a.style.cssText = 'position:fixed;opacity:0';
      document.body.appendChild(a); a.select();
      var ok = false; try { ok = document.execCommand('copy'); } catch (e) { }
      a.remove(); return ok;
    };
    return navigator.clipboard && window.isSecureContext ? navigator.clipboard.writeText(t).then(function () { return true; }, old) : Promise.resolve(old());
  }
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-copy]'); if (!b) return;
    copyText(b.dataset.copy).then(function (ok) { toast(ok ? 'คัดลอก ' + b.dataset.copy + ' แล้ว' : 'คัดลอกไม่สำเร็จ', ok ? 'ok' : 'err'); });
  });
  function openItemDetail(itemId) {
    var it = S.M.itemsById[itemId];
    if (!it) return;
    var moves = S.M.txns.filter(function (x) { return x.itemId === itemId; }).slice(-30).reverse();
    var g = it.groupId ? S.M.groupsById[it.groupId] : null;
    var dl = function (pairs) { return '<dl class="d-list">' + pairs.map(function (p) { return '<dt>' + p[0] + '</dt><dd>' + p[1] + '</dd>'; }).join('') + '</dl>'; };
    var m = openModal({
      title: esc(it.name), size: 'wide', noFocus: true,
      body: '<div class="d-kpis k3">' + [['คลัง INR', it.main], ['คลังปลีก', it.retail], ['คลังสำรอง', it.buffer], ['รวม', it.total], ['ยอด HO' + (g ? ' (กลุ่ม)' : ''), g ? g.ho : it.ho]].map(function (k) { return '<div><small>' + k[0] + '</small><b class="' + (k[1] < 0 ? 'neg' : '') + '">' + n0(k[1]) + '</b></div>'; }).join('') + '</div>' +
        '<div class="d-cols">' + dl([['Item ID', esc(it.itemId)], ['HO Item ID', hoCopy(it.hoId) || '—'], ['หมวด', esc(it.category || '—')], ['บริษัท', esc(it.company || '—')], ['กลุ่ม', g ? esc(g.name) : '—'], ['ราคาซื้อ', money(it.buy)], ['ราคาขาย', money(it.sell)], ['หมายเหตุ', esc(it.notes || '—')]]) +
        dl(statPairs(g || it, it, g ? ' (กลุ่ม)' : '')) + '</div>' +
        '<div class="f-label" style="margin:18px 0 8px;font-weight:600">ความเคลื่อนไหวล่าสุด</div>' +
        '<div class="tbl-wrap" style="max-height:280px"><table class="tbl"><thead><tr><th class="fit">วันที่</th><th class="fit">ประเภท</th><th class="num">จำนวน</th><th class="hm">คลัง</th><th class="hm fit">ผู้บันทึก</th><th>หมายเหตุ</th></tr></thead><tbody>' +
        (moves.length ? moves.map(function (x) { return '<tr><td class="fit">' + esc(fmtDate(x.date)) + '</td><td class="fit">' + esc(typeName(x)) + '</td>' + numTd(x.qty) + '<td class="hm small">' + esc(x.from ? locName(x.from) : '') + (x.to ? ' → ' + esc(locName(x.to)) : '') + '</td><td class="hm fit">' + esc(x.tech) + '</td><td class="small">' + esc(x.hn ? 'HN ' + x.hn : x.note) + '</td></tr>'; }).join('') : '<tr><td colspan="6">' + emptyHtml('ยังไม่มีความเคลื่อนไหว') + '</td></tr>') +
        '</tbody></table></div>',
      footer: '<button class="icon-btn danger" data-del title="ลบ">' + ic('trash') + '</button><button class="btn free-tg' + (it.free ? ' on' : '') + '" data-free title="แตะเพื่อสลับ ฟรี / เสียเงิน">' + (it.free ? 'ฟรี' : 'เสียเงิน') + '</button><span class="spacer"></span><button class="icon-btn" data-move title="รับเข้า">' + ic('download') + '</button><button class="icon-btn add" data-edit title="แก้ไข">' + ic('edit') + '</button>',
      onMount: function (el, m) {
        $('[data-edit]', el).onclick = function () { m.close(); openItemForm(it); };
        $('[data-move]', el).onclick = function () { m.close(); moveForm('in', it.itemId); };
        $('[data-free]', el).onclick = function () { act('setItemFree', { itemId: it.itemId, free: !it.free }).then(function (r) { if (r) m.close(); }); };
        $('[data-del]', el).onclick = function () { askPasscode('ลบ "' + it.name + '"').then(function (pc) { if (pc) act('deleteItem', { itemId: it.itemId, passcode: pc }).then(function (r) { if (r) m.close(); }); }); };
      }
    });
  }

  function openItemForm(it, cb, preName) {
    var isNew = !it;
    it = it || { itemId: '', hoId: '', name: preName || '', category: '', company: '', notes: '', buy: '', sell: '', main: '', retail: '', ownHo: '', safety: '', orderEst: '', free: false };
    var inG = !!it.groupId;
    var f = function (id, label, val, type, req, extra) { return '<label class="f' + (req ? ' req' : '') + '"><span>' + label + '</span><input id="' + id + '" type="' + (type || 'text') + '" value="' + esc(val) + '"' + (extra || '') + '></label>'; };
    var m = openModal({
      title: isNew ? 'เพิ่มรายการ' : 'แก้ไขรายการ',
      body: '<div class="form-grid">' +
        f('if-name', 'ชื่อรายการ', it.name, 'text', true) +
        '<label class="f req"><span>หมวด</span><select id="if-cat">' + options(S.M.lists.categories, it.category, 'เลือก') + '</select></label>' +
        f('if-ho', 'HO Item ID', it.hoId) + f('if-co', 'บริษัท', it.company, 'text', false, ' list="dl-co"') +
        f('if-buy', 'ราคาซื้อ' + (inG ? ' (ตามกลุ่ม)' : ''), it.buy, 'number', false, inG ? ' readonly' : '') +
        f('if-sell', 'ราคาขาย' + (inG ? ' (ตามกลุ่ม)' : ''), it.sell, 'number', false, inG ? ' readonly' : '') +
        f('if-main', isNew ? 'ยอดเริ่มต้น คลัง INR' : 'คลัง INR', isNew ? '' : it.main, 'number') +
        f('if-retail', isNew ? 'ยอดเริ่มต้น คลังปลีก' : 'คลังปลีก', isNew ? '' : it.retail, 'number') +
        f('if-safety', 'ขั้นต่ำ (Safety)', it.safety, 'number') + f('if-order', 'ประมาณการสั่งซื้อ', it.orderEst, 'number') +
        f('if-hostock', 'ยอด HO' + (inG ? ' (ตามกลุ่ม)' : ''), it.ownHo, 'number', false, inG ? ' readonly' : '') +
        (isNew ? '' : f('if-id', 'Item ID', it.itemId, 'text', false, ' readonly')) +
        '<div class="full"><label class="chip' + (it.free ? ' on' : '') + '"><input type="checkbox" id="if-free"' + (it.free ? ' checked' : '') + '>ของฟรี</label></div>' +
        '<label class="f full"><span>หมายเหตุ</span><textarea id="if-notes" rows="2">' + esc(it.notes) + '</textarea></label>' +
        staffSelect('if-user') +
        '</div><datalist id="dl-co">' + uniq(S.M.items.map(function (i) { return i.company; })).map(function (c) { return '<option value="' + esc(c) + '">'; }).join('') + '</datalist>',
      footer: '<button class="btn" data-c>ยกเลิก</button><button class="btn primary" data-s>บันทึก</button>',
      onMount: function (el, m) {
        $('#if-free', el).onchange = function (e) { e.target.parentNode.classList.toggle('on', e.target.checked); };
        $('[data-c]', el).onclick = function () { m.close(); };
        $('[data-s]', el).onclick = function () {
          var p = {
            isNew: isNew, user: $('#if-user', el).value, itemId: isNew ? '' : it.itemId, name: $('#if-name', el).value, category: $('#if-cat', el).value,
            hoId: $('#if-ho', el).value, company: $('#if-co', el).value, buy: $('#if-buy', el).value, sell: $('#if-sell', el).value,
            main: $('#if-main', el).value, retail: $('#if-retail', el).value, hoStock: $('#if-hostock', el).value, safety: $('#if-safety', el).value,
            orderEst: $('#if-order', el).value, free: $('#if-free', el).checked, notes: $('#if-notes', el).value
          };
          if (!p.user) { toast('กรุณาเลือกผู้บันทึก', 'err'); return; }
          rememberUser(p.user);
          act('saveItem', p).then(function (r) { if (r) { m.close(); if (cb && r.itemId) cb(r.itemId); } });
        };
      }
    });
  }

  function itemOptions(sel) {
    return '<option value="">เลือกรายการ</option>' + S.M.items.slice().sort(function (a, b) { return a.name.localeCompare(b.name); }).map(function (i) {
      return '<option value="' + esc(i.itemId) + '"' + (i.itemId === sel ? ' selected' : '') + '>' + esc(i.name) + '</option>';
    }).join('');
  }

  /* =====================================================================
   * รับ / จ่าย / โอน
   * ===================================================================== */
  var MOVE_KINDS = { 'in': ['รับเข้า', 'download'], out: ['จ่ายออก', 'up'], move: ['โอนระหว่างคลัง', 'swap'] };
  function pMove(v) {
    v.innerHTML = '<div class="quick move-acts">' + ['in', 'out', 'move'].map(function (k) { return '<button data-mk="' + k + '">' + ic(MOVE_KINDS[k][1]) + '<span>' + MOVE_KINDS[k][0] + '</span></button>'; }).join('') + '</div>' +
      '<div class="card mt">' + cardH('ประวัติความเคลื่อนไหว', 'list') + '<div id="mv-hist"></div></div>';
    $$('[data-mk]', v).forEach(function (b) { b.onclick = function () { moveForm(b.dataset.mk); }; });
    pMovements($('#mv-hist'));
  }
  function moveForm(kind, itemId) {
    var lines = [{ itemId: itemId || '', qty: 1 }];
    var fromDef = 'Main', toDef = kind === 'move' ? 'Retail' : 'Main';
    var m = openModal({
      title: MOVE_KINDS[kind][0],
      body: '<div class="form-grid mf-form">' + staffSelect('mf-user') + fld('mf-date', 'วันที่', today(), 'date', true) +
        (kind !== 'in' ? sel('mf-from', kind === 'move' ? 'จากคลัง' : 'คลัง', LOC_ALL.map(function (l) { return { v: l, l: locName(l) }; }), fromDef, true) : '') +
        (kind !== 'out' ? sel('mf-to', kind === 'move' ? 'ไปยังคลัง' : 'คลัง', LOC_ALL.map(function (l) { return { v: l, l: locName(l) }; }), toDef, true) : '') +
        '<div class="full" id="mf-lines"></div>' +
        '<div class="full"><button class="btn sm" id="mf-add">' + ic('plus', 'sm') + 'เพิ่มรายการ</button></div>' +
        '<label class="f full"><span>เลขที่เอกสาร / หมายเหตุ</span><input id="mf-note"></label></div>',
      footer: '<button class="btn" data-c>ยกเลิก</button><button class="btn primary" data-s>' + ic('check', 'sm') + 'บันทึก</button>',
      onMount: function (el, m) {
        var loc = function () { return { from: val(el, 'mf-from'), to: val(el, 'mf-to') }; };
        var stockHint = function (id) {
          var it = S.M.itemsById[id]; if (!it) return '';
          var L = loc(), k = kind === 'in' ? L.to : L.from;
          return 'คงเหลือ ' + locName(k) + ' ' + n0(it[k.toLowerCase()]) + (kind === 'move' ? ' · ' + locName(L.to) + ' ' + n0(it[L.to.toLowerCase()]) : '');
        };
        var draw = function () {
          $('#mf-lines', el).innerHTML = '<div class="mf-head"><span>รายการ <span class="neg">*</span></span><span>จำนวน</span><span></span></div>' + lines.map(function (l, i) {
            return '<div class="mf-line"><div class="grow">' + itemPick('mf-item-' + i, l.itemId) + '<div class="small muted" data-hint="' + i + '">' + stockHint(l.itemId) + '</div></div>' +
              '<input type="number" class="mf-q" min="1" data-q="' + i + '" value="' + esc(l.qty) + '" aria-label="จำนวน">' +
              '<button class="icon-btn danger" data-rm="' + i + '" title="ลบ">' + ic('x', 'sm') + '</button></div>';
          }).join('');
          bindPick($('#mf-lines', el));
          lines.forEach(function (l, i) { $('#mf-item-' + i, el).addEventListener('change', function (e) { l.itemId = e.target.value; $('[data-hint="' + i + '"]', el).textContent = stockHint(l.itemId); }); });
          $$('[data-q]', el).forEach(function (q) { q.oninput = function () { lines[+q.dataset.q].qty = q.value; }; });
          $$('[data-rm]', el).forEach(function (b) { b.onclick = function () { lines.splice(+b.dataset.rm, 1); if (!lines.length) lines.push({ itemId: '', qty: 1 }); draw(); }; });
        };
        ['mf-from', 'mf-to'].forEach(function (id) { var x = $('#' + id, el); if (x) x.addEventListener('change', function () { lines.forEach(function (l, i) { $('[data-hint="' + i + '"]', el).textContent = stockHint(l.itemId); }); }); });
        $('#mf-add', el).onclick = function () { lines.push({ itemId: '', qty: 1 }); draw(); };
        $('[data-c]', el).onclick = function () { m.close(); };
        $('[data-s]', el).onclick = function () {
          var user = needUser(el, 'mf-user'); if (!user) return;
          var L = loc();
          var good = lines.filter(function (l) { return l.itemId && Number(l.qty) > 0; });
          if (!good.length) { toast('เลือกรายการและจำนวน', 'err'); return; }
          if (kind === 'move' && L.from === L.to) { toast('คลังต้นทางและปลายทางต้องต่างกัน', 'err'); return; }
          var neg = kind === 'in' ? [] : good.filter(function (l) { return S.M.itemsById[l.itemId][L.from.toLowerCase()] - Number(l.qty) < 0; });
          var send = function () {
            act('stockMove', { kind: kind, user: user, date: val(el, 'mf-date'), note: val(el, 'mf-note'), lines: good.map(function (l) { return { itemId: l.itemId, qty: Number(l.qty), from: L.from || 'Main', to: L.to || 'Main' }; }) })
              .then(function (r) { if (r) m.close(); });
          };
          if (neg.length) confirmBox('ยอดจะติดลบ:\n' + neg.map(function (l) { return '• ' + itemName(l.itemId) + ' (' + locName(L.from) + ')'; }).join('\n')).then(function (y) { if (y) send(); });
          else send();
        };
        draw();
      }
    });
  }

  /* =====================================================================
   * นับสต็อก (ปรับยอด)
   * ===================================================================== */
  /* Item order used on the stock page: หมวด as set in ตั้งค่า, then name (a group's items together, in the group's order) */
  function stockOrderCmp() {
    var cats = S.M.lists.categories, ci = function (c) { var k = cats.indexOf(c); return k < 0 ? cats.length : k; };
    var gpos = function (i) { var g = i.groupId && S.M.groupsById[i.groupId]; return g ? g.members.indexOf(i) : -1; };
    var nm = function (i) { var g = i.groupId && S.M.groupsById[i.groupId]; return g && g.members.length ? g.name : i.name; };
    return function (a, b) {
      return (ci(a.category) - ci(b.category)) || String(a.category || '').localeCompare(String(b.category || ''), 'th') ||
        String(nm(a)).localeCompare(String(nm(b)), 'th', { numeric: true, sensitivity: 'base' }) || (gpos(a) - gpos(b)) ||
        String(a.name).localeCompare(String(b.name), 'th', { numeric: true, sensitivity: 'base' });
    };
  }
  function pCount(v) {
    var q = '', cat = '', LOCS = ['Main', 'Retail', 'Buffer'];
    // Order: ผู้บันทึก | ค้นหารายการ (one row) → หมวด → หมายเหตุ → table
    v.innerHTML = '<div class="card recon">' +
      '<div class="toolbar one-row staff-row">' + staffInline('ad-user') + searchBox('ad-q', '', 'ค้นหารายการ') + '</div>' + catChips('ad-cats', '') +
      '<div class="form-grid"><label class="f full"><span>หมายเหตุ</span><input id="ad-note"></label></div>' +
      '<div class="tbl-wrap mt" style="max-height:60vh"><table class="tbl" id="ad-table"><thead><tr><th class="name">รายการ</th><th class="num">คลัง INR</th><th class="num">คลังปลีก</th><th class="num">คลังสำรอง</th></tr></thead><tbody id="ad-body"></tbody></table></div>' +
      '<div class="row mt"><button class="btn" id="ad-clear">ล้าง</button><span class="spacer"></span><button class="btn primary" id="ad-save">' + ic('check', 'sm') + 'บันทึก</button></div></div>';
    var counted = function () { return Object.keys(S.countVals).filter(function (k) { return S.countVals[k] !== ''; }); };
    var diffHtml = function (val, sys) {
      if (val === undefined || val === '') return 'เดิม ' + n0(sys);
      var d = Number(val) - sys;
      return 'เดิม ' + n0(sys) + (d ? ' · <span class="' + (d < 0 ? 'neg' : 'pos') + '">' + (d > 0 ? '+' : '') + n0(d) + '</span>' : ' · ตรง');
    };
    var draw = function () {
      var list = S.M.items.filter(function (i) { return (!cat || i.category === cat) && (!q || (i.name + ' ' + i.hoId).toLowerCase().indexOf(q) >= 0); }).sort(stockOrderCmp());
      $('#ad-body').innerHTML = list.map(function (i) {
        return '<tr><td class="name">' + esc(i.name) + '</td>' + LOCS.map(function (l) {
          var k = l + '|' + i.itemId, a = S.countVals[k], sys = i[l.toLowerCase()];
          return '<td class="num" data-l="' + locName(l) + '"><input type="number" class="ad-in loc-in" data-k="' + esc(k) + '" value="' + esc(a === undefined ? '' : a) + '"><div class="small muted nowrap" data-d="' + esc(k) + '">' + diffHtml(a, sys) + '</div></td>';
        }).join('') + '</tr>';
      }).join('') || '<tr><td colspan="4">' + emptyHtml('ไม่พบรายการ', 'search') + '</td></tr>';
      $$('.ad-in').forEach(function (inp) {
        inp.oninput = function () {
          var k = inp.dataset.k, loc = k.split('|')[0], id = k.split('|').slice(1).join('|');
          S.countVals[k] = inp.value;
          inp.nextSibling.innerHTML = diffHtml(inp.value, S.M.itemsById[id][loc.toLowerCase()]);
        };
      });
    };
    $('#ad-q').oninput = debounce(function (e) { q = e.target.value.toLowerCase(); draw(); }, 150);
    bindCatChips('ad-cats', function () { return cat; }, function (c) { cat = c; draw(); });
    $('#ad-clear').onclick = function () { S.countVals = {}; draw(); };
    $('#ad-save').onclick = function () {
      var user = $('#ad-user').value;
      if (!user) { toast('กรุณาเลือกผู้บันทึก', 'err'); return; }
      var lines = counted().map(function (k) { return { itemId: k.split('|').slice(1).join('|'), location: k.split('|')[0], actual: Number(S.countVals[k]) }; });
      if (!lines.length) { toast('กรอกจำนวนที่นับได้', 'err'); return; }
      rememberUser(user);
      act('adjust', { user: user, lines: lines, note: $('#ad-note').value }).then(function (r) { if (r) { S.countVals = {}; render(); } });
    };
    draw();
  }

  /* =====================================================================
   * ตรวจยอด HO
   * ===================================================================== */
  function pHo(v) {
    var q = '', cat = '';
    // Order: ผู้บันทึก | ค้นหารายการ (one row) → หมวด → หมายเหตุ → table
    v.innerHTML = '<div class="card recon">' +
      '<div class="toolbar one-row staff-row">' + staffInline('ho-user') + searchBox('ho-q', '', 'ค้นหารายการ / HO ID') + '</div>' + catChips('ho-cats', '') +
      '<div class="form-grid"><label class="f full"><span>หมายเหตุ</span><input id="ho-note"></label></div>' +
      '<div class="tbl-wrap mt" style="max-height:62vh"><table class="tbl" id="ho-table"><thead><tr><th class="name">รายการ / กลุ่ม</th><th class="fit">HO Item ID</th><th class="num">ยอดรวม</th><th class="num">HO เดิม</th><th class="num">HO ใหม่</th><th class="fit">ตรวจล่าสุด</th></tr></thead><tbody id="ho-body"></tbody></table></div>' +
      '<div class="row mt"><span class="spacer"></span><button class="btn primary" id="ho-save">' + ic('check', 'sm') + 'บันทึก</button></div></div>';
    var draw = function () {
      var rows = stockRows().filter(function (r) { return !r.free && (!cat || r.category === cat) && (!q || (r.name + ' ' + (r.hoId || '')).toLowerCase().indexOf(q) >= 0); });
      var cats = S.M.lists.categories, ci = function (c) { var k = cats.indexOf(c); return k < 0 ? cats.length : k; };
      rows.sort(function (a, b) { return (ci(a.category) - ci(b.category)) || String(a.category || '').localeCompare(String(b.category || ''), 'th') || String(a.name).localeCompare(String(b.name), 'th', { numeric: true, sensitivity: 'base' }); });
      $('#ho-body').innerHTML = rows.map(function (r) {
        var id = r.isGroup ? r.g.groupId : r.itemId;
        return '<tr><td class="name">' + esc(r.name) + (r.isGroup ? ' <span class="tag">กลุ่ม</span>' : '') + '</td><td class="ho-id">' + (hoCopy(r.hoId) || '—') + '</td>' + numTd(r.total).replace('<td ', '<td data-l="ยอดรวม" ') + '<td class="num">' + n0(r.ho) + '</td><td class="num"><input type="number" class="ho-in loc-in" data-id="' + esc(id) + '" value="' + esc(S.hoVals[id] === undefined ? '' : S.hoVals[id]) + '"></td><td class="fit small muted">' + esc(fmtDate(r.hoChecked)) + '</td></tr>';
      }).join('') || '<tr><td colspan="6">' + emptyHtml('ไม่พบรายการ', 'search') + '</td></tr>';
      $$('.ho-in').forEach(function (i) { i.oninput = function () { S.hoVals[i.dataset.id] = i.value; }; });
    };
    $('#ho-q').oninput = debounce(function (e) { q = e.target.value.toLowerCase(); draw(); }, 150);
    bindCatChips('ho-cats', function () { return cat; }, function (c) { cat = c; draw(); });
    $('#ho-save').onclick = function () {
      var user = $('#ho-user').value;
      if (!user) { toast('กรุณาเลือกผู้บันทึก', 'err'); return; }
      var lines = Object.keys(S.hoVals).filter(function (k) { return S.hoVals[k] !== ''; }).map(function (k) { return { targetId: k, hoStock: Number(S.hoVals[k]) }; });
      rememberUser(user);
      act('hoCheck', { user: user, lines: lines, note: $('#ho-note').value }).then(function (r) { if (r) { S.hoVals = {}; render(); } });
    };
    draw();
  }

  /* =====================================================================
   * ความเคลื่อนไหว
   * ===================================================================== */
  function pMovements(v) {
    v.innerHTML = '<div class="toolbar flt"><div class="frow">' + searchBox('mv-q', S.f.movQ, 'ค้นหา รายการ / HN / ผู้บันทึก') +
      '<select id="mv-type">' + options(Object.keys(TYPE).map(function (k) { return { v: k, l: TYPE[k] }; }), S.f.movType, 'ทุกประเภท') + '</select></div>' +
      '<div class="drow">' + dateBox('mv-from', S.f.movFrom, 'From') + dateBox('mv-to', S.f.movTo, 'To') +
      '<span class="spacer"></span><button class="icon-btn" id="mv-reset" title="ล้างตัวกรอง">' + ic('refresh') + '</button><button class="icon-btn" id="mv-csv" title="CSV">' + ic('download') + '</button></div></div>' +
      '<div class="tbl-wrap"><table class="tbl" id="mv-table"></table></div><div class="row" style="margin-top:8px"><span class="small muted" id="mv-count"></span><button class="btn sm hidden" id="mv-more">แสดงเพิ่ม</button></div>';
    var filtered = function () {
      var q = S.f.movQ.toLowerCase();
      return S.M.txns.filter(function (x) {
        if (S.f.movType && x.type !== S.f.movType) return false;
        if (S.f.movFrom && x.date < S.f.movFrom) return false;
        if (S.f.movTo && x.date > S.f.movTo) return false;
        return !q || [x.id, itemName(x.itemId), x.hn, x.tech, x.note].join(' ').toLowerCase().indexOf(q) >= 0;
      }).reverse();
    };
    var tagCls = { 'Stock In': 'g', 'Stock Out': 'amber' };
    var draw = function () {
      var list = filtered(), shown = list.slice(0, S.f.movLimit);
      $('#mv-table').innerHTML = '<thead><tr><th class="fit hm">วันที่</th><th class="fit">ประเภท</th><th class="name">รายการ</th><th class="num">จำนวน</th><th class="fit hm">จาก → ไป</th><th class="fit hm">ผู้บันทึก</th><th class="hm">หมายเหตุ</th></tr></thead><tbody>' +
        (shown.map(function (x) {
          return '<tr><td class="fit hm">' + esc(fmtDate(x.date)) + '</td><td class="fit"><span class="tag ' + (tagCls[x.type] || '') + '">' + esc(typeName(x)) + '</span></td><td class="name">' + esc(itemName(x.itemId) || '—') + '<div class="small muted sm-only">' + esc(fmtDate(x.date)) + '</div></td>' + numTd(x.qty) +
            '<td class="fit hm small">' + esc(x.from ? locName(x.from) : '') + (x.from && x.to ? ' → ' : '') + esc(x.to ? locName(x.to) : '') + '</td><td class="fit hm">' + esc(x.tech) + '</td><td class="hm small">' + esc(x.hn ? 'HN ' + x.hn : x.note) + '</td></tr>';
        }).join('') || '<tr><td colspan="7">' + emptyHtml('ไม่มีรายการ') + '</td></tr>') + '</tbody>';
      $('#mv-count').textContent = shown.length + ' / ' + list.length + ' รายการ';
      $('#mv-more').classList.toggle('hidden', shown.length >= list.length);
    };
    $('#mv-q').oninput = debounce(function (e) { S.f.movQ = e.target.value; draw(); }, 200);
    $('#mv-type').onchange = function (e) { S.f.movType = e.target.value; draw(); };
    $('#mv-from').onchange = function (e) { S.f.movFrom = e.target.value; draw(); };
    $('#mv-to').onchange = function (e) { S.f.movTo = e.target.value; draw(); };
    $('#mv-more').onclick = function () { S.f.movLimit += 500; draw(); };
    $('#mv-reset').onclick = function () { S.f.movQ = ''; S.f.movType = ''; S.f.movFrom = ''; S.f.movTo = ''; pMovements(v); };
    $('#mv-csv').onclick = function () {
      downloadCSV('INR_movements', [['วันที่', 'Transaction ID', 'ประเภท', 'HN', 'Item ID', 'รายการ', 'จำนวน', 'จาก', 'ไปยัง', 'การวินิจฉัย', 'หัตถการ', 'เวร', 'ผู้บันทึก', 'หมายเหตุ', 'สารทึบรังสี']].concat(filtered().map(function (x) {
        return [x.date, x.id, typeName(x), x.hn, x.itemId, itemName(x.itemId), x.qty, x.from ? locName(x.from) : '', x.to ? locName(x.to) : '', x.disease, x.procedure, x.shift, x.tech, x.note, x.contrast];
      })));
    };
    draw();
  }

  /* =====================================================================
   * บันทึกเคส
   * ===================================================================== */
  function blankDraft() { return { date: today(), hn: '', disease: '', shift: guessShift(), procedures: [], techs: S.user ? [S.user] : [], notes: '' }; }
  function guessShift() {
    var sh = S.M.lists.shifts, d = new Date(), wd = d.getDay(), h = d.getHours();
    var inT = sh.filter(function (s) { return /in.?time/i.test(s); })[0], onC = sh.filter(function (s) { return /on.?call/i.test(s); })[0];
    if (inT && onC) return (wd >= 1 && wd <= 5 && h >= 8 && h < 16) ? inT : onC;
    return sh[0] || '';
  }

  function pCase(v) {
    var L = S.M.lists;
    var d = S.caseDraft || (S.caseDraft = blankDraft());
    v.innerHTML = (S.editingCase ? '<div class="banner">' + ic('edit', 'sm') + '<span>กำลังแก้ไขเคส ' + esc(S.editingCase) + '</span><span class="spacer"></span><button class="btn sm" id="cf-cancel">ยกเลิกการแก้ไข</button></div>' : '') +
      '<div class="case-layout"><div class="stack">' +
      '<div class="card">' + cardH('ข้อมูลเคส', 'casePlus') + '<div class="form-grid">' +
      '<label class="f req half"><span>วันที่</span><input type="date" id="cf-date" value="' + esc(d.date) + '"></label>' +
      '<label class="f half"><span>เวร</span><select id="cf-shift">' + options(L.shifts, d.shift, 'เลือก') + '</select></label>' +
      '<label class="f req half"><span>HN</span><input id="cf-hn" value="' + esc(d.hn) + '" autocomplete="off" autocorrect="off" spellcheck="false"></label>' +
      '<label class="f half"><span>การวินิจฉัย</span><select id="cf-dis">' + options(L.diseases, d.disease, 'เลือก') + '</select></label>' +
      '<div class="f full req"><span>หัตถการ</span>' + msel('cf-procs', L.procedures, d.procedures) + '</div>' +
      '<div class="f full req"><span>ผู้ปฏิบัติงาน</span>' + msel('cf-techs', S.M.users.map(function (u) { return u.nickname; }), d.techs) + '</div>' +
      '<label class="f full"><span>ภาวะแทรกซ้อน / หมายเหตุ</span><textarea id="cf-notes" class="ta2" rows="2">' + esc(d.notes) + '</textarea></label>' +
      '</div></div>' +
      '<div class="card">' + cardH('เลือกอุปกรณ์', 'box') + '<div class="toolbar one-row pick-row">' + searchBox('cf-q', '', 'ค้นหาอุปกรณ์') + '<select id="cf-cat">' + options(L.categories, '', 'หมวด') + '</select></div><div class="picker" id="cf-picker"></div></div>' +
      '</div><div class="card cart">' + cardH('อุปกรณ์ที่ใช้', 'list', '<span class="tag g" id="cf-count">0</span>') + '<div id="cf-cart"></div>' +
      '<button class="btn primary block mt" id="cf-submit">' + ic('check', 'sm') + (S.editingCase ? 'บันทึกการแก้ไข' : 'บันทึกเคส') + '</button>' +
      '<button class="btn block" id="cf-clear" style="margin-top:8px">ล้างฟอร์ม</button></div></div>';

    bindMsel(v, 'cf-procs', function (x) { d.procedures = x; }, 'เลือกหัตถการ');
    bindMsel(v, 'cf-techs', function (x) { d.techs = x; }, 'เลือกผู้ปฏิบัติงาน');
    $('#cf-date').onchange = function (e) { d.date = e.target.value; };
    $('#cf-hn').oninput = function (e) { d.hn = e.target.value; };
    $('#cf-dis').onchange = function (e) { d.disease = e.target.value; };
    $('#cf-shift').onchange = function (e) { d.shift = e.target.value; };
    $('#cf-notes').oninput = function (e) { d.notes = e.target.value; };
    var pq = '', pcat = '', pickLoc = {};
    var locOf = function (i) { return INR.isContrast(i.category) ? 'Retail' : pickLoc[i.itemId] || (i.consignmentOnly ? 'Buffer' : 'Retail'); };
    var drawPicker = function () {
      var list = S.M.items.filter(function (i) {
        if (pcat && i.category !== pcat) return false;
        return !pq || (i.name + ' ' + i.hoId + ' ' + i.company).toLowerCase().indexOf(pq) >= 0;
      });
      var cats = S.M.lists.categories, catIdx = function (c) { var k = cats.indexOf(c); return k < 0 ? cats.length : k; };
      list.sort(function (a, b) { return (catIdx(a.category) - catIdx(b.category)) || String(a.category || '').localeCompare(String(b.category || ''), 'th') || String(a.name).localeCompare(String(b.name), 'th', { numeric: true, sensitivity: 'base' }); });
      var lastCat = null, open = false;
      var leftHtml = function (i) {
        var l = locOf(i), n = i[l.toLowerCase()];
        return '<span class="pi-left nowrap' + (n <= 0 ? ' neg' : '') + '">' + (INR.isContrast(i.category) ? '<small>คลังปลีก</small>' : '<select class="pi-loc" aria-label="คลัง">' + options(USE_LOCS.map(function (k) { return { v: k, l: locName(k) }; }), l) + '</select>') + '<b>' + n0(n) + '</b></span>';
      };
      $('#cf-picker').innerHTML = list.map(function (i) {
        var head = '';
        if (!pcat && i.category !== lastCat) { lastCat = i.category; head = (open ? '</div>' : '') + '<div class="pi-grp"><div class="pi-cat">' + esc(i.category || 'ไม่ระบุหมวด') + '</div>'; open = true; }
        var subs = caseQuotas(i.itemId).map(function (q2) { return '<span class="tag amber">' + ic('repeat', 'sm') + 'ทดแทน ' + esc(q2.subName) + ' · เหลือ ' + freePieces(q2).length + '/' + q2.total + '</span>'; }).join('');
        return head + '<div class="pi" data-id="' + esc(i.itemId) + '"><span class="grow"><span class="pi-t">' + esc(i.name) + '</span>' + (subs ? '<span class="pi-sub">' + subs + '</span>' : '') + '</span>' + leftHtml(i) + '<span class="add">' + ic('plus') + '</span></div>';
      }).join('') + (open ? '</div>' : '') || emptyHtml('ไม่พบรายการ', 'search');
      $$('.pi', $('#cf-picker')).forEach(function (p) { 
        var it = S.M.itemsById[p.dataset.id], s2 = $('.pi-loc', p);
        p.onclick = function (e) { if (!e.target.closest('.pi-loc')) addToCart(it.itemId, locOf(it)); };
        if (s2) s2.onchange = function () {
          var n = it[s2.value.toLowerCase()];
          pickLoc[it.itemId] = s2.value;
          $('.pi-left b', p).textContent = n0(n); $('.pi-left', p).classList.toggle('neg', n <= 0);
        };
      });
    };
    $('#cf-q').oninput = debounce(function (e) { pq = e.target.value.toLowerCase(); drawPicker(); }, 150);
    $('#cf-cat').onchange = function (e) { pcat = e.target.value; drawPicker(); };
    $('#cf-submit').onclick = submitCase;
    $('#cf-clear').onclick = resetCase;
    if ($('#cf-cancel')) $('#cf-cancel').onclick = resetCase;
    drawPicker();
    drawCart();
  }
  var USE_LOCS = ['Retail', 'Buffer'];
  function storeTag(l) { return '<span class="store-tag nowrap' + (l === 'Buffer' ? ' buf' : '') + '">' + locName(l) + '</span>'; }
  function resetCase() { S.cart = []; S.caseDraft = null; S.editingCase = null; render(); }

  /* ----- substitution quota pieces for the case form ----- */
  function caseQuotas(itemId) {
    return S.X.quotas.filter(function (q) { return q.physId === itemId && (q.status === 'Active' || q.history.some(function (h) { return S.editingCase && h.txnId === S.editingCase; })); });
  }
  function freePieces(q, except) {
    var used = {};
    q.history.forEach(function (h) { if (!(S.editingCase && h.txnId === S.editingCase)) used[h.pieceNo] = 1; });
    S.cart.forEach(function (c) { if (c === except) return; (c.pieces || []).forEach(function (k) { var a = k.split('|'); if (a[0] === q.id) used[a[1]] = 1; }); });
    var o = []; for (var n = 1; n <= q.total; n++) if (!used[n]) o.push(n);
    return o;
  }
  function fitPieces(c) {
    var qs = caseQuotas(c.itemId);
    if (!qs.length) { delete c.pieces; return; }
    var qty = Math.max(1, Number(c.qty) || 1), cur = (c.pieces || []).slice(0, qty);
    while (cur.length < qty) {
      var pick = '';
      for (var i = 0; i < qs.length && !pick; i++) {
        var taken = {}; cur.forEach(function (k) { taken[k] = 1; });
        var fr = freePieces(qs[i], c).filter(function (n) { return !taken[qs[i].id + '|' + n]; });
        if (fr.length) pick = qs[i].id + '|' + fr[0];
      }
      cur.push(pick);
    }
    c.pieces = cur;
  }
  function pieceLabel(k) {
    if (!k) return '';
    var a = k.split('|'), q = S.X.quotas.filter(function (x) { return x.id === a[0]; })[0];
    return q ? 'แทน ' + q.subName + ' #' + a[1] : '';
  }
  /* ----- company deposits (รับฝาก) for lines taken from คลังสำรอง ----- */
  /* Deposits that hold this item; while editing a case, what the case itself took counts as available */
  function caseHolds(itemId) {
    var own = {};
    if (S.editingCase) S.cases.forEach(function (c) { if (c.id === S.editingCase) c.lines.forEach(function (l) { if (l.holdId && l.itemId === itemId) own[l.holdId] = (own[l.holdId] || 0) + l.qty; }); });
    return S.X.holds.filter(function (h) { return own[h.id] || (h.status === 'Holding' && h.left[itemId] > 0); })
      .map(function (h) { return { id: h.id, vendor: h.vendor, date: h.date, left: (h.left[itemId] || 0) + (own[h.id] || 0) }; });
  }
  /* holdId: a deposit, '-' = not from a deposit, '' = still to choose */
  function fitHold(c) {
    if (c.from !== 'Buffer') { delete c.holdId; return; }
    var hs = caseHolds(c.itemId);
    if (!hs.length) c.holdId = '-';
    else if (c.holdId === undefined || (c.holdId !== '-' && !hs.some(function (h) { return h.id === c.holdId; }))) c.holdId = hs.length === 1 ? hs[0].id : '';
  }
  function holdSel(c, i) {
    var hs = c.from === 'Buffer' ? caseHolds(c.itemId) : [];
    if (!hs.length) return '';
    return '<div class="pieces-sel hold-sel"><label class="row small">' + ic('archive', 'sm') + '<span class="nowrap">รับฝาก</span><select data-hold="' + i + '">' + options(hs.map(function (h) { return { v: h.id, l: h.vendor + ' · เหลือ ' + n0(h.left) + ' · ' + fmtDate(h.date) }; }).concat([{ v: '-', l: 'ไม่ใช่ของฝาก' }]), c.holdId, 'เลือกรายการรับฝาก') + '</select></label></div>';
  }
  /* The same item can be on several lines when they come from different stores or deposits */
  function addToCart(id, from) {
    var same = S.cart.filter(function (c) { return c.itemId === id && c.from === from; }), hs = from === 'Buffer' ? caseHolds(id) : [];
    // a full deposit line does not grow: with several deposits, one more piece starts a new line
    var ex = hs.length < 2 ? same[0] : same.filter(function (c) { var h = hs.filter(function (x) { return x.id === c.holdId; })[0]; return !h || Number(c.qty) < h.left; })[0];
    if (ex) ex.qty = Number(ex.qty) + 1; else S.cart.push({ itemId: id, qty: 1, volumeMl: '', from: from });
    drawCart();
    if (window.innerWidth <= 1100) toast('เพิ่ม ' + itemName(id), 'ok');
  }
  function drawCart() {
    var el = $('#cf-cart'); if (!el) return;
    $('#cf-count').textContent = S.cart.length;
    S.cart.forEach(fitPieces);
    S.cart.forEach(fitHold);
    el.innerHTML = S.cart.map(function (c, i) {
      var it = S.M.itemsById[c.itemId]; if (!it) return '';
      var qs = c.pieces ? caseQuotas(c.itemId) : [];
      var tags = (c.pieces || []).filter(Boolean).map(function (k) { return '<span class="tag amber">' + esc(pieceLabel(k)) + '</span>'; }).join(' ');
      var pieceSel = c.pieces ? '<div class="pieces-sel">' + c.pieces.map(function (k, u) {
        var opts = [{ v: '', l: 'ไม่ตัดของทดแทน' }];
        qs.forEach(function (q) {
          freePieces(q, c).filter(function (n) { return c.pieces.indexOf(q.id + '|' + n) < 0 || k === q.id + '|' + n; }).forEach(function (n) { opts.push({ v: q.id + '|' + n, l: (qs.length > 1 ? q.subName + ' · ' : '') + 'ชิ้นที่ ' + n + ' / ' + q.total }); });
        });
        return '<label class="row small">' + ic('repeat', 'sm') + '<span class="nowrap">' + (c.pieces.length > 1 ? 'ชิ้น ' + (u + 1) : 'ทดแทน') + '</span><select data-pc="' + i + '|' + u + '">' + options(opts, k) + '</select></label>';
      }).join('') + '</div>' : '';
      return '<div class="cart-line"><div class="top"><span class="grow">' + esc(it.name) + '</span>' + (INR.isContrast(it.category) ? '<label class="ml-in" title="ปริมาณ (ml)"><input type="number" min="0" placeholder="ml *" data-ml="' + i + '" value="' + esc(c.volumeMl) + '"></label>' : storeTag(c.from)) + '<span class="qty"><button data-minus="' + i + '">−</button><input type="number" min="1" data-q="' + i + '" value="' + esc(c.qty) + '"><button data-plus="' + i + '">+</button></span><button class="icon-btn danger" data-rm="' + i + '">' + ic('x', 'sm') + '</button></div>' +
        holdSel(c, i) + (tags ? '<div class="cart-tags">' + tags + '</div>' : '') + pieceSel + '</div>';
    }).join('') || emptyHtml('ยังไม่ได้เลือกอุปกรณ์', 'box');
    $$('[data-minus]', el).forEach(function (b) { b.onclick = function () { var c = S.cart[+b.dataset.minus]; c.qty = Math.max(1, Number(c.qty) - 1); drawCart(); }; });
    $$('[data-plus]', el).forEach(function (b) { b.onclick = function () { var c = S.cart[+b.dataset.plus]; c.qty = Number(c.qty) + 1; drawCart(); }; });
    $$('[data-q]', el).forEach(function (b) { b.onchange = function () { S.cart[+b.dataset.q].qty = Math.max(1, Number(b.value) || 1); drawCart(); }; });
    $$('[data-ml]', el).forEach(function (b) { b.oninput = function () { S.cart[+b.dataset.ml].volumeMl = b.value; }; });
    $$('[data-rm]', el).forEach(function (b) { b.onclick = function () { S.cart.splice(+b.dataset.rm, 1); drawCart(); }; });
    $$('[data-hold]', el).forEach(function (s2) { s2.onchange = function () { S.cart[+s2.dataset.hold].holdId = s2.value; }; });
    $$('[data-pc]', el).forEach(function (s2) { s2.onchange = function () { var a = s2.dataset.pc.split('|'); S.cart[+a[0]].pieces[+a[1]] = s2.value; drawCart(); }; });
  }

  var submitting = false;
  function submitCase() {
    if (submitting) return;
    var d = S.caseDraft;
    if (!d.hn.trim()) { toast('กรุณากรอก HN', 'err'); return; }
    if (!d.procedures.length) { toast('เลือกหัตถการอย่างน้อย 1 รายการ', 'err'); return; }
    if (!d.techs.length) { toast('เลือกผู้ปฏิบัติงานอย่างน้อย 1 คน', 'err'); return; }
    if (S.cart.some(function (c) { var it = S.M.itemsById[c.itemId]; return it && INR.isContrast(it.category) && !(Number(c.volumeMl) > 0); })) { toast('กรอกปริมาณ (ml) ของสารทึบรังสี', 'err'); return; }
    var noHold = S.cart.filter(function (c) { return c.from === 'Buffer' && !c.holdId; })[0];
    if (noHold) { toast('เลือกรายการรับฝากของ ' + itemName(noHold.itemId), 'err'); return; }
    var steps = Promise.resolve(true);
    if (!S.cart.length) steps = steps.then(function () { return confirmBox('บันทึกเคสโดยไม่มีอุปกรณ์?'); });
    var neg = S.cart.filter(function (c) { var it = S.M.itemsById[c.itemId]; return it && it[c.from.toLowerCase()] - Number(c.qty) < 0; });
    if (neg.length) steps = steps.then(function (ok) { return ok && confirmBox('ยอดคลังจะติดลบ:\n' + neg.map(function (c) { return '• ' + itemName(c.itemId) + ' (' + locName(c.from) + ')'; }).join('\n')); });
    var passcode = null;
    if (S.editingCase) steps = steps.then(function (ok) { return ok && askPasscode('รหัสแก้ไขเคส').then(function (p) { passcode = p; return !!p; }); });
    steps.then(function (ok) {
      if (!ok) return;
      submitting = true;
      $('#cf-submit').disabled = true;
      act('saveCase', {
        date: d.date, hn: d.hn.trim(), disease: d.disease, shift: d.shift, procedures: d.procedures, techs: d.techs, notes: d.notes,
        devices: S.cart.map(function (c) {
          var o = { itemId: c.itemId, from: c.from, holdId: c.holdId === '-' ? '' : c.holdId || '', qty: Number(c.qty), volumeMl: Number(c.volumeMl) || 0 };
          if (c.pieces) o.pieces = c.pieces.filter(Boolean).map(function (k) { var a = k.split('|'); return { quotaId: a[0], pieceNo: Number(a[1]) }; });
          return o;
        }),
        editOf: S.editingCase || '', passcode: passcode
      }).then(function (r) {
        submitting = false;
        if (r) { var wasEdit = !!S.editingCase; S.cart = []; S.caseDraft = null; S.editingCase = null; if (wasEdit) go('history'); else render(); }
        else if ($('#cf-submit')) $('#cf-submit').disabled = false;
      });
    });
  }

  /* =====================================================================
   * ประวัติเคส
   * ===================================================================== */
  function pHistory(v) {
    v.innerHTML = '<div class="toolbar flt"><div class="frow">' + searchBox('ch-q', S.f.histQ, 'ค้นหา HN / การวินิจฉัย / หัตถการ') + '</div>' +
      '<div class="drow">' + dateBox('ch-from', S.f.histFrom, 'From') + dateBox('ch-to', S.f.histTo, 'To') +
      '<span class="spacer"></span><button class="icon-btn" id="ch-reset" title="ล้างตัวกรอง">' + ic('refresh') + '</button><button class="icon-btn" id="ch-csv" title="CSV">' + ic('download') + '</button><button class="icon-btn hm" id="ch-print" title="พิมพ์">' + ic('print') + '</button></div></div>' +
      '<div class="tbl-wrap"><table class="tbl" id="ch-table"></table></div><div class="row" style="margin-top:8px"><span class="small muted" id="ch-count"></span><button class="btn sm hidden" id="ch-more">แสดงเพิ่ม</button></div>';
    var filtered = function () {
      var q = S.f.histQ.toLowerCase();
      return S.cases.filter(function (c) {
        if (S.f.histFrom && c.date < S.f.histFrom) return false;
        if (S.f.histTo && c.date > S.f.histTo) return false;
        return !q || [c.hn, c.disease, c.procedure, c.tech, c.shift, c.note, c.id].join(' ').toLowerCase().indexOf(q) >= 0;
      });
    };
    var devText = function (c) { return c.lines.map(function (l) { return itemName(l.itemId) + (l.from === 'Buffer' ? ' (คลังสำรอง)' : '') + ' ×' + l.qty; }).join(', '); };
    var draw = function () {
      var list = filtered(), shown = list.slice(0, S.f.histLimit), t = $('#ch-table');
      t.innerHTML = '<thead><tr><th class="fit">วันที่</th><th class="fit">HN</th><th class="hm">การวินิจฉัย</th><th>หัตถการ</th><th class="fit hm">เวร</th><th class="hm">ผู้ปฏิบัติงาน</th><th class="num">อุปกรณ์</th></tr></thead><tbody>' +
        (shown.map(function (c) { return '<tr class="click" data-id="' + esc(c.id) + '"><td class="fit">' + esc(fmtDate(c.date)) + '</td><td class="fit">' + esc(c.hn) + '</td><td class="hm">' + esc(c.disease) + '</td><td>' + esc(c.procedure) + '</td><td class="fit hm">' + esc(c.shift) + '</td><td class="hm">' + esc(c.tech) + '</td><td class="num">' + c.lines.length + '</td></tr>'; }).join('') || '<tr><td colspan="7">' + emptyHtml('ไม่มีเคส') + '</td></tr>') + '</tbody>';
      makeSortable(t);
      $$('tr[data-id]', t).forEach(function (r) { r.onclick = function () { openCase(r.dataset.id); }; });
      $('#ch-count').textContent = shown.length + ' / ' + list.length + ' เคส';
      $('#ch-more').classList.toggle('hidden', shown.length >= list.length);
    };
    $('#ch-q').oninput = debounce(function (e) { S.f.histQ = e.target.value; draw(); }, 200);
    $('#ch-from').onchange = function (e) { S.f.histFrom = e.target.value; draw(); };
    $('#ch-to').onchange = function (e) { S.f.histTo = e.target.value; draw(); };
    $('#ch-reset').onclick = function () { S.f.histQ = S.f.histFrom = S.f.histTo = ''; pHistory(v); };
    $('#ch-more').onclick = function () { S.f.histLimit += 500; draw(); };
    var head = ['วันที่', 'Transaction ID', 'HN', 'การวินิจฉัย', 'หัตถการ', 'เวร', 'ผู้ปฏิบัติงาน', 'อุปกรณ์', 'สารทึบรังสี', 'หมายเหตุ'];
    var rows = function () { return filtered().map(function (c) { return [c.date, c.id, c.hn, c.disease, c.procedure, c.shift, c.tech, devText(c), c.contrast, c.note]; }); };
    $('#ch-csv').onclick = function () { downloadCSV('INR_cases', [head].concat(rows())); };
    $('#ch-print').onclick = function () { printHtml('ประวัติเคส INR', tableHtml(head, rows())); };
    draw();
  }

  function casePieces(txnId, itemId, from) {
    var o = [];
    S.X.quotas.forEach(function (q) { if (q.physId !== itemId) return; q.history.forEach(function (h) { if (h.txnId === txnId && (h.from || 'Retail') === from) o.push(q.id + '|' + h.pieceNo); }); });
    return o;
  }
  /* Substitute pieces of each case line; lines of the same item + store share them in order */
  function linePieces(c) {
    var given = {};
    return c.lines.map(function (l) {
      var k = casePieces(c.id, l.itemId, l.from).filter(function (x) { return !given[x]; }).slice(0, l.qty);
      k.forEach(function (x) { given[x] = 1; });
      return k;
    });
  }
  function holdOf(id) { return S.X.holds.filter(function (h) { return h.id === id; })[0]; }
  function openCase(id) {
    var c = S.cases.filter(function (x) { return x.id === id; })[0];
    if (!c) return;
    var kv = function (k, val) { return '<div><div class="k">' + k + '</div><div class="v">' + (val || '—') + '</div></div>'; };
    var total = 0, lp = linePieces(c), linked = c.lines.some(function (l) { return l.holdId; });
    var m = openModal({
      title: 'HN ' + esc(c.hn) + ' · ' + esc(fmtDate(c.date)), size: 'wide', noFocus: true,
      body: '<div class="kv">' + kv('การวินิจฉัย', esc(c.disease)) + kv('หัตถการ', esc(c.procedure)) + kv('เวร', esc(c.shift)) + kv('ผู้ปฏิบัติงาน', esc(c.tech)) +
        (c.note ? kv('หมายเหตุ', esc(c.note)) : '') + (c.contrast ? kv('สารทึบรังสี', esc(c.contrast)) : '') + kv('เลขที่', '<span class="small">' + esc(c.id) + '</span>') + '</div>' +
        '<div class="tbl-wrap mt"><table class="tbl case-lines"><thead><tr><th class="name">อุปกรณ์</th><th class="fit">คลัง</th><th class="num">จำนวน</th><th class="num">ราคาขาย</th><th class="num">รวม</th></tr></thead><tbody>' +
        (c.lines.length ? c.lines.map(function (l, i) { var it = S.M.itemsById[l.itemId] || { sell: 0 }, hd = l.holdId && holdOf(l.holdId); total += it.sell * l.qty; return '<tr><td class="name">' + esc(itemName(l.itemId)) + lp[i].map(function (k) { return ' <span class="tag amber nowrap">' + esc(pieceLabel(k)) + '</span>'; }).join('') + '</td><td class="fit">' + (INR.isContrast(it.category) ? '' : storeTag(l.from)) + (hd ? '<div class="small muted">' + esc(hd.vendor) + '</div>' : '') + '</td><td class="num">' + n0(l.qty) + '</td><td class="num">' + money(it.sell) + '</td><td class="num">' + money(it.sell * l.qty) + '</td></tr>'; }).join('') : '<tr><td colspan="5">' + emptyHtml('ไม่มีอุปกรณ์') + '</td></tr>') +
        '</tbody>' + (c.lines.length ? '<tfoot><tr><td colspan="4">รวม</td><td class="num">' + money(total) + '</td></tr></tfoot>' : '') + '</table></div>',
      footer: '<button class="btn danger" data-del>' + ic('trash', 'sm') + 'ลบ</button><span class="spacer"></span><button class="btn" data-print>' + ic('print', 'sm') + 'พิมพ์</button><button class="btn primary" data-edit>' + ic('edit', 'sm') + 'แก้ไข</button>',
      onMount: function (el, m) {
        $('[data-del]', el).onclick = function () { askPasscode('ลบเคสนี้ (อุปกรณ์' + (linked ? 'และของที่แลกไว้' : '') + 'จะคืนเข้าคลังเดิม)').then(function (pc) { if (pc) act('deleteTxn', { txnId: c.id, passcode: pc, scope: 'delete_cases' }).then(function (r) { if (r) m.close(); }); }); };
        $('[data-edit]', el).onclick = function () {
          m.close();
          S.editingCase = c.id;
          S.caseDraft = { date: c.date, hn: c.hn, disease: c.disease, shift: c.shift, procedures: c.procedures.slice(), techs: c.tech.split(',').map(function (s) { return s.trim(); }).filter(Boolean), notes: c.note };
          var ml = INR.parseContrast(c.contrast);
          S.cart = c.lines.map(function (l, i) {
            var it = S.M.itemsById[l.itemId]; var cm = it ? ml.filter(function (x) { return x.name === it.name; })[0] : null;
            var line = { itemId: l.itemId, from: l.from, holdId: l.from === 'Buffer' ? l.holdId || '-' : undefined, qty: l.qty, volumeMl: cm ? cm.ml : '' };
            if (caseQuotas(l.itemId).length) { line.pieces = lp[i].slice(); while (line.pieces.length < l.qty) line.pieces.push(''); }
            return line;
          });
          go('case');
        };
        $('[data-print]', el).onclick = function () { printHtml('HN ' + c.hn + ' — ' + fmtDate(c.date), $('.modal-b', el).innerHTML); };
      }
    });
  }

  /* =====================================================================
   * สถิติ
   * ===================================================================== */
  var REP_TABS = [['overview', 'ภาพรวม', 'home'], ['procedure', 'หัตถการ', 'pulse'], ['disease', 'การวินิจฉัย', 'list'], ['device', 'อุปกรณ์', 'box'], ['stroke', 'Stroke', 'alert'], ['contrast', 'สารทึบรังสี', 'drop'], ['shift', 'เวร', 'calendar'], ['staff', 'บุคลากร', 'users'], ['value', 'มูลค่าคลัง', 'chart']];
  function pReports(v) {
    var t = today();
    if (!S.f.repTo) S.f.repTo = monthKey(t);
    if (!S.f.repFrom) S.f.repFrom = addMonths(monthKey(t), -5);
    if (!S.f.repMonth) S.f.repMonth = monthKey(t);
    if (!S.f.repShift) S.f.repShift = S.M.lists.shifts[0] || '';
    var sub = S.sub.reports;
    if (!REP_TABS.some(function (x) { return x[0] === sub; })) sub = S.sub.reports = 'overview';
    var daily = (sub === 'contrast' || sub === 'shift') && S.f.repView === 'day';
    var months = monthRange(addMonths(monthKey(t), -59), monthKey(t)).reverse().map(function (k) { return { v: k, l: monthLabel(k) }; });
    var hasTable = sub !== 'overview';
    v.innerHTML = '<div class="rep-tabs">' + tabsHtml('reports', REP_TABS) + '</div>' +
      '<div class="toolbar">' +
      (sub === 'device' || sub === 'disease' || sub === 'procedure' || sub === 'staff' ? searchBox('rp-q', S.f.repQ, 'กรอง') : '') +
      ((sub === 'contrast' || sub === 'shift') ? '<select id="rp-view">' + options([{ v: 'month', l: 'รายเดือน' }, { v: 'day', l: 'รายวัน' }], S.f.repView) + '</select>' : '') +
      (sub === 'shift' ? '<select id="rp-shift">' + options(S.M.lists.shifts, S.f.repShift) + '</select>' : '') +
      (sub === 'value' ? '' : daily ? '<select id="rp-month">' + options(months, S.f.repMonth) + '</select>' : '<select id="rp-from">' + options(months, S.f.repFrom) + '</select><span class="muted">–</span><select id="rp-to">' + options(months, S.f.repTo) + '</select>') +
      '<span class="spacer"></span>' + (hasTable ? '<button class="icon-btn" id="rp-csv" title="CSV">' + ic('download') + '</button><button class="icon-btn hm" id="rp-print" title="พิมพ์">' + ic('print') + '</button>' : '') + '</div>' +
      '<div id="rp-body"></div>';
    bindTabs(v, 'reports');
    [['#rp-view', 'repView'], ['#rp-shift', 'repShift'], ['#rp-month', 'repMonth'], ['#rp-from', 'repFrom'], ['#rp-to', 'repTo']].forEach(function (b) {
      var el = $(b[0]); if (el) el.onchange = function () { S.f[b[1]] = el.value; pReports(v); };
    });
    var rq = $('#rp-q');
    if (rq) rq.oninput = debounce(function () { S.f.repQ = rq.value; pReports(v); var n = $('#rp-q'); n.focus(); n.setSelectionRange(n.value.length, n.value.length); }, 300);

    var body = $('#rp-body');
    if (sub === 'overview') { body.innerHTML = overviewHtml(); return; }
    var rep = sub === 'value' ? valueReport() : sub === 'staff' ? staffReport() : buildReport(sub, daily);
    body.innerHTML = (rep.kpis ? '<div class="grid g4 kpis">' + rep.kpis.map(function (k) { return statCard(k[0], k[1], k[2], k[3]); }).join('') + '</div>' : '') +
      '<div class="grid ' + (rep.cards && rep.cards.length > 1 ? 'g2' : '') + ' mt">' + (rep.cards || [[rep.title, 'chart', rep.chart]]).map(function (c) { return '<div class="card">' + cardH(esc(c[0]), c[1]) + c[2] + '</div>'; }).join('') + '</div>' +
      '<div class="card mt">' + cardH(esc(rep.title), 'list') + '<div class="tbl-wrap"><table class="tbl" id="rp-table"></table></div></div>';
    var tbl = $('#rp-table');
    tbl.innerHTML = '<thead><tr>' + rep.head.map(function (h, i) { return '<th class="' + (i ? 'num' : 'name') + '">' + esc(h) + '</th>'; }).join('') + '</tr></thead><tbody>' +
      (rep.rows.map(function (r) { return '<tr' + (r.cls ? ' class="' + r.cls + '"' : '') + '>' + r.cells.map(function (c, i) { return i === 0 ? '<td class="name">' + esc(c) + '</td>' : (c === 'X' ? '<td class="x">X</td>' : '<td class="num">' + (typeof c === 'number' ? (c ? n0(c) : '<span class="muted">0</span>') : esc(c)) + '</td>'); }).join('') + '</tr>'; }).join('') || '<tr><td colspan="' + rep.head.length + '">' + emptyHtml('ไม่มีข้อมูลในช่วงนี้', 'chart') + '</td></tr>') +
      '</tbody>' + (rep.foot ? '<tfoot><tr>' + rep.foot.map(function (c, i) { return '<td class="' + (i ? 'num' : '') + '">' + (typeof c === 'number' ? n0(c) : esc(c)) + '</td>'; }).join('') + '</tr></tfoot>' : '');
    makeSortable(tbl);
    var plain = function () { return rep.rows.map(function (r) { return r.cells; }).concat(rep.foot ? [rep.foot] : []); };
    $('#rp-csv').onclick = function () { downloadCSV('INR_report_' + sub, [rep.head].concat(plain())); };
    $('#rp-print').onclick = function () { printHtml(rep.title, tableHtml(rep.head, plain())); };
  }
  function statCard(label, value, icon, note) { return '<div class="card kpi stat"><span class="k-ic">' + ic(icon || 'chart', 'lg') + '</span><div style="min-width:0"><div class="v">' + value + '</div><div class="l">' + esc(label) + (note ? '<span class="note"> · ' + esc(note) + '</span>' : '') + '</div></div></div>'; }
  function repRange() {
    var from = S.f.repFrom <= S.f.repTo ? S.f.repFrom : S.f.repTo, to = S.f.repFrom <= S.f.repTo ? S.f.repTo : S.f.repFrom;
    return monthRange(from, to);
  }
  function rangeCases() { var cols = repRange(); return S.cases.filter(function (c) { return cols.indexOf(monthKey(c.date)) >= 0; }); }
  function techsOf(c) { return c.tech.split(',').map(function (x) { return x.trim(); }).filter(Boolean); }
  function caseValue(c) { return c.lines.reduce(function (a, l) { var it = S.M.itemsById[l.itemId]; return a + (it ? it.sell * l.qty : 0); }, 0); }
  function moneyShort(v) { v = Number(v) || 0; return Math.abs(v) >= 1e6 ? (Math.round(v / 1e5) / 10) + 'M' : Math.abs(v) >= 1e4 ? (Math.round(v / 100) / 10) + 'K' : money(Math.round(v)); }
  function overviewHtml() {
    var cols = repRange(), cases = rangeCases();
    var perMonth = cols.map(function (k) { return [monthLabel(k), cases.filter(function (c) { return monthKey(c.date) === k; }).length]; });
    var val = cases.reduce(function (a, c) { return a + caseValue(c); }, 0);
    var act = cases.filter(function (c) { return c.procedures.some(function (p) { return /activate/i.test(p); }); }).length;
    var dev = {}; cases.forEach(function (c) { c.lines.forEach(function (l) { var n = itemName(l.itemId); dev[n] = (dev[n] || 0) + l.qty; }); });
    var tech = countBy(cases, techsOf);
    var card = function (t, icon, html) { return '<div class="card">' + cardH(t, icon) + html + '</div>'; };
    return '<div class="grid g4 kpis">' +
      statCard('เคสทั้งหมด', n0(cases.length), 'casePlus', cols.length + ' เดือน') +
      statCard('เฉลี่ยต่อเดือน', n0(Math.round(cases.length / Math.max(1, cols.length) * 10) / 10), 'pulse') +
      statCard('มูลค่าอุปกรณ์ (ราคาขาย)', moneyShort(val), 'chart', cases.length ? 'เฉลี่ย ' + moneyShort(val / cases.length) + '/เคส' : '') +
      statCard('Activate INR Code', n0(act), 'alert') + '</div>' +
      '<div class="grid g2 mt">' +
      card('เคสรายเดือน', 'calendar', colsHtml(perMonth)) +
      card('การวินิจฉัย', 'list', donutHtml(topWithOther(sortedPairs(countBy(cases, function (c) { return c.disease || 'ไม่ระบุ'; })), 7))) +
      card('หัตถการ (Top 8)', 'pulse', barsHtml(sortedPairs(countBy(cases, function (c) { return c.procedures; }), 8))) +
      card('เคสตามเวร', 'calendar', donutHtml(sortedPairs(countBy(cases, function (c) { return c.shift || 'ไม่ระบุ'; })))) +
      card('อุปกรณ์ที่ใช้มากสุด', 'box', barsHtml(sortedPairs(dev, 8))) +
      card('ผู้ปฏิบัติงาน', 'users', barsHtml(sortedPairs(tech, 8))) +
      '</div>';
  }
  function staffReport() {
    var cols = repRange(), cases = rangeCases(), q = S.f.repQ.toLowerCase(), sum = function (a) { return a.reduce(function (x, y) { return x + y; }, 0); };
    var m = {};
    cases.forEach(function (c) { var ci = cols.indexOf(monthKey(c.date)); techsOf(c).forEach(function (n) { if (!m[n]) m[n] = cols.map(function () { return 0; }); m[n][ci]++; }); });
    var shifts = {};
    cases.forEach(function (c) { techsOf(c).forEach(function (n) { var k = c.shift || 'ไม่ระบุ'; shifts[k] = shifts[k] || {}; shifts[k][n] = (shifts[k][n] || 0) + 1; }); });
    var rows = Object.keys(m).filter(function (k) { return !q || k.toLowerCase().indexOf(q) >= 0; }).map(function (k) { return { cells: [k].concat(m[k]).concat([sum(m[k])]), tot: sum(m[k]) }; }).sort(function (a, b) { return b.tot - a.tot; });
    var tots = rows.map(function (r) { return r.tot; });
    var avg = rows.length ? Math.round(sum(tots) / rows.length * 10) / 10 : 0;
    var sk = Object.keys(shifts).sort();
    return {
      title: 'เคสต่อผู้ปฏิบัติงาน รายเดือน', head: ['ผู้ปฏิบัติงาน'].concat(cols.map(monthLabel)).concat(['รวม']), rows: rows, foot: null,
      kpis: [['ผู้ปฏิบัติงาน', n0(rows.length), 'users'], ['เคสเฉลี่ยต่อคน', n0(avg), 'pulse'], ['มากที่สุด', rows.length ? n0(rows[0].tot) : '0', 'up', rows.length ? rows[0].cells[0] : ''], ['เคสทั้งหมด', n0(cases.length), 'casePlus']],
      cards: [['จำนวนเคสต่อคน', 'users', barsHtml(rows.slice(0, 15).map(function (r) { return [r.cells[0], r.tot]; }))],
        ['แยกตามเวร', 'calendar', sk.length ? sk.map(function (k) { return '<div class="sub-h" style="margin-top:6px">' + esc(k) + '</div>' + barsHtml(sortedPairs(shifts[k], 6)); }).join('') : emptyHtml('ไม่มีข้อมูล', 'chart')]]
    };
  }
  function valueReport() {
    var cats = {}, items = S.M.items;
    var buyOf = function (i) { var g = i.groupId ? S.M.groupsById[i.groupId] : null; return g ? g.buy : i.buy; };
    items.forEach(function (i) {
      var c = i.category || 'ไม่ระบุ'; cats[c] = cats[c] || { n: 0, qty: 0, main: 0, retail: 0, buffer: 0, val: 0 };
      var b = buyOf(i) || 0, x = cats[c];
      x.n++; x.qty += i.total; x.main += i.main * b; x.retail += i.retail * b; x.buffer += i.buffer * b; x.val += Math.max(0, i.total) * b;
    });
    var keys = Object.keys(cats).sort(function (a, b) { return cats[b].val - cats[a].val; });
    var tot = keys.reduce(function (a, k) { return a + cats[k].val; }, 0), sumF = function (f) { return keys.reduce(function (a, k) { return a + cats[k][f]; }, 0); };
    var top = items.map(function (i) { return [i.name, Math.max(0, i.total) * (buyOf(i) || 0)]; }).filter(function (p) { return p[1] > 0; }).sort(function (a, b) { return b[1] - a[1]; }).slice(0, 10);
    var mb = function (pairs) { return barsHtml(pairs, 0, moneyShort); };
    return {
      title: 'มูลค่าคงคลังตามหมวด (ราคาซื้อ)', head: ['หมวด', 'รายการ', 'จำนวนรวม', 'คลัง INR (บาท)', 'คลังปลีก (บาท)', 'คลังสำรอง (บาท)', 'มูลค่ารวม (บาท)', '%'],
      rows: keys.map(function (k) { var x = cats[k]; return { cells: [k, x.n, x.qty, Math.round(x.main), Math.round(x.retail), Math.round(x.buffer), Math.round(x.val), tot ? (Math.round(x.val / tot * 1000) / 10) + '%' : '—'] }; }),
      foot: ['รวม', sumF('n'), sumF('qty'), Math.round(sumF('main')), Math.round(sumF('retail')), Math.round(sumF('buffer')), Math.round(tot), tot ? '100%' : ''],
      kpis: [['มูลค่าคงคลัง (บาท)', moneyShort(tot), 'chart'], ['คลัง INR', moneyShort(sumF('main')), 'box'], ['คลังปลีก', moneyShort(sumF('retail')), 'box'], ['รายการที่มีของ', n0(items.filter(function (i) { return i.total > 0; }).length), 'list', 'จาก ' + n0(items.length)]],
      cards: [['มูลค่าตามหมวด', 'chart', mb(keys.map(function (k) { return [k, Math.round(cats[k].val)]; }))], ['มูลค่าสูงสุด 10 รายการ', 'box', mb(top)]]
    };
  }

  function buildReport(sub, daily) {
    var from = S.f.repFrom <= S.f.repTo ? S.f.repFrom : S.f.repTo, to = S.f.repFrom <= S.f.repTo ? S.f.repTo : S.f.repFrom;
    var cols, colKey, colLabel;
    if (daily) {
      cols = []; for (var d = 1; d <= daysInMonth(S.f.repMonth); d++) cols.push(S.f.repMonth + '-' + (d < 10 ? '0' : '') + d);
      colKey = function (x) { return x; }; colLabel = function (k) { return String(+k.slice(8)); };
    } else { cols = monthRange(from, to); colKey = monthKey; colLabel = monthLabel; }
    var inRange = function (date) { return cols.indexOf(colKey(date)) >= 0; };
    var cases = S.cases.filter(function (c) { return inRange(c.date); });
    var q = S.f.repQ.toLowerCase();
    var head = [''].concat(cols.map(colLabel)).concat(['รวม']);
    var sum = function (a) { return a.reduce(function (x, y) { return x + y; }, 0); };
    var matrix = function (keyFn, title, valFn, src) {
      var rows = {}, colTot = cols.map(function () { return 0; });
      (src || cases).forEach(function (x) {
        var ks = keyFn(x), ci = cols.indexOf(colKey(x.date));
        (Array.isArray(ks) ? ks : [ks]).forEach(function (k) {
          if (!k) return;
          if (!rows[k]) rows[k] = cols.map(function () { return 0; });
          var val = valFn ? valFn(x) : 1; rows[k][ci] += val; colTot[ci] += val;
        });
      });
      var list = Object.keys(rows).filter(function (k) { return !q || k.toLowerCase().indexOf(q) >= 0; }).map(function (k) { return { cells: [k].concat(rows[k]).concat([sum(rows[k])]), tot: sum(rows[k]) }; }).sort(function (a, b) { return b.tot - a.tot; });
      return {
        title: title, head: head, rows: list, foot: ['รวม'].concat(colTot).concat([sum(colTot)]),
        chart: colsHtml(cols.map(function (c, i) { return [colLabel(c), colTot[i]]; })) + (list.length ? '<div class="mt">' + barsHtml(list.slice(0, 10).map(function (r) { return [r.cells[0], r.tot]; })) + '</div>' : '')
      };
    };
    var monthly = function (foot) { return colsHtml(cols.map(function (c, i) { return [colLabel(c), foot[i + 1]]; })); };
    var per = daily ? 'วัน' : 'เดือน';
    if (sub === 'device') {
      var dtx = S.M.txns.filter(function (x) { return x.type === 'Procedure Use' && x.itemId && inRange(x.date); });
      var dv = matrix(function (x) { return itemName(x.itemId); }, 'จำนวนอุปกรณ์ที่ใช้ในเคส (ชิ้น)', function (x) { return x.qty; }, dtx);
      var valBy = {}, totVal = 0;
      dtx.forEach(function (x) { var it = S.M.itemsById[x.itemId], n = itemName(x.itemId), v2 = it ? it.sell * x.qty : 0; valBy[n] = (valBy[n] || 0) + v2; totVal += v2; });
      dv.head = dv.head.concat(['มูลค่า (บาท)']);
      dv.rows.forEach(function (r) { r.cells.push(Math.round(valBy[r.cells[0]] || 0)); });
      dv.foot.push(Math.round(totVal));
      dv.kpis = [['ชิ้นที่ใช้', n0(dv.foot[dv.foot.length - 2]), 'box'], ['มูลค่า (ราคาขาย)', moneyShort(totVal), 'chart'], ['จำนวนรายการ', n0(dv.rows.length), 'list'], ['เคสที่ใช้อุปกรณ์', n0(cases.filter(function (c) { return c.lines.length; }).length), 'casePlus']];
      dv.cards = [['ใช้มากที่สุด (ชิ้น)', 'box', barsHtml(dv.rows.slice(0, 10).map(function (r) { return [r.cells[0], r.tot]; }))], ['มูลค่าสูงสุด (บาท)', 'chart', barsHtml(sortedPairs(valBy, 10).map(function (p) { return [p[0], Math.round(p[1])]; }), 0, moneyShort)]];
      return dv;
    }
    if (sub === 'procedure') {
      var pr = matrix(function (c) { return c.procedures; }, 'จำนวนหัตถการ', null);
      var ptot = pr.foot[pr.foot.length - 1];
      pr.kpis = [['หัตถการทั้งหมด', n0(ptot), 'pulse'], ['จำนวนเคส', n0(cases.length), 'casePlus'], ['เฉลี่ยต่อเคส', cases.length ? n0(Math.round(ptot / cases.length * 100) / 100) : '0', 'chart'], ['ชนิดหัตถการ', n0(pr.rows.length), 'list']];
      pr.cards = [['ตามหัตถการ', 'pulse', barsHtml(pr.rows.slice(0, 12).map(function (r) { return [r.cells[0], r.tot]; }))], ['ราย' + per, 'calendar', monthly(pr.foot)]];
      return pr;
    }
    if (sub === 'disease') {
      var ds = matrix(function (c) { return c.disease || 'ไม่ระบุ'; }, 'จำนวนเคสตามการวินิจฉัย');
      ds.kpis = [['จำนวนเคส', n0(cases.length), 'casePlus'], ['ชนิดการวินิจฉัย', n0(ds.rows.length), 'list'], ['พบมากที่สุด', ds.rows.length ? n0(ds.rows[0].tot) : '0', 'up', ds.rows.length ? ds.rows[0].cells[0] : ''], ['ไม่ระบุ', n0(cases.filter(function (c) { return !c.disease; }).length), 'alert']];
      ds.cards = [['สัดส่วน', 'list', donutHtml(topWithOther(ds.rows.map(function (r) { return [r.cells[0], r.tot]; }), 7))], ['ราย' + per, 'calendar', monthly(ds.foot)]];
      return ds;
    }
    if (sub === 'contrast') {
      var src = [];
      cases.forEach(function (c) { INR.parseContrast(c.contrast).forEach(function (p) { src.push({ date: c.date, name: p.name, ml: p.ml, btl: p.btl }); }); });
      var ml = matrix(function (x) { return x.name + ' (ml)'; }, '', function (x) { return x.ml; }, src);
      var bt = matrix(function (x) { return x.name + ' (ขวด)'; }, '', function (x) { return x.btl; }, src);
      var mlCases = cases.filter(function (c) { return c.contrast; }).length, mlTot = ml.foot[ml.foot.length - 1];
      return {
        title: 'สารทึบรังสีที่ใช้' + (daily ? ' · ' + monthLabel(S.f.repMonth) : ''), head: head,
        rows: ml.rows.concat(bt.rows).sort(function (a, b) { return a.cells[0].localeCompare(b.cells[0]); }), foot: null,
        kpis: ml.rows.slice(0, 3).map(function (r) { return [r.cells[0].replace(' (ml)', '') + ' (ml)', n0(r.tot), 'drop']; }).concat([['เฉลี่ยต่อเคส (ml)', mlCases ? n0(Math.round(mlTot / mlCases)) : '0', 'casePlus', n0(mlCases) + ' เคส']]),
        cards: [['ปริมาณราย' + per + ' (ml)', 'drop', monthly(ml.foot)], ['ตามชนิด (ml)', 'chart', barsHtml(ml.rows.map(function (r) { return [r.cells[0].replace(' (ml)', ''), r.tot]; }))]]
      };
    }
    if (sub === 'shift') {
      var sh = S.f.repShift, sc = cases.filter(function (c) { return c.shift === sh; });
      var counts = cols.map(function (k) { return sc.filter(function (c) { return colKey(c.date) === k; }).length; });
      var tr = {};
      sc.forEach(function (c) { c.tech.split(',').map(function (s) { return s.trim(); }).filter(Boolean).forEach(function (n) { if (!tr[n]) tr[n] = cols.map(function () { return 0; }); tr[n][cols.indexOf(colKey(c.date))]++; }); });
      var t = today();
      var rows = [{ cells: ['จำนวนเคส'].concat(counts.map(function (n, i) { return daily && !n ? (cols[i] > t ? '' : 'X') : n; })).concat([sum(counts)]), cls: 'grp' }];
      Object.keys(tr).sort().forEach(function (n) { rows.push({ cells: [n].concat(tr[n]).concat([sum(tr[n])]) }); });
      var days = {}; sc.forEach(function (c) { days[c.date] = 1; });
      return {
        title: 'เวร ' + sh + (daily ? ' · ' + monthLabel(S.f.repMonth) + ' (X = ไม่มีเคส)' : ''), head: head, rows: rows, foot: null,
        kpis: [['เคสในเวรนี้', n0(sc.length), 'casePlus'], ['วันที่มีเคส', n0(Object.keys(days).length), 'calendar'], ['เฉลี่ยต่อวันที่มีเคส', Object.keys(days).length ? n0(Math.round(sc.length / Object.keys(days).length * 10) / 10) : '0', 'pulse'], ['ผู้ปฏิบัติงาน', n0(Object.keys(tr).length), 'users']],
        cards: [['ราย' + per, 'calendar', colsHtml(cols.map(function (c, i) { return [colLabel(c), counts[i]]; }))], ['ผู้ปฏิบัติงานในเวร', 'users', barsHtml(Object.keys(tr).map(function (n) { return [n, sum(tr[n])]; }).sort(function (a, b) { return b[1] - a[1]; }).slice(0, 10))]]
      };
    }
    // Stroke / Activate INR Code
    var defs = [
      ['mt', 'Mechanical thrombectomy', function (p) { return p.indexOf('thrombectomy') >= 0; }],
      ['angio', 'Angioplasty', function (p) { return p.indexOf('angioplasty') >= 0; }],
      ['nimo', 'Transarterial nimodipine', function (p) { return p.indexOf('nimodipine') >= 0; }],
      ['diag', 'Cerebral angiography', function (p) { return p.indexOf('angiogram') >= 0 || p.indexOf('angiography') >= 0; }]
    ];
    var z = function () { return cols.map(function () { return 0; }); };
    var activ = z(), st = {}, other = z(), off = z(), direct = z();
    defs.forEach(function (d) { st[d[0]] = z(); });
    cases.forEach(function (c) {
      var ci = cols.indexOf(colKey(c.date)), pl = c.procedures.map(function (p) { return p.toLowerCase(); });
      if (pl.some(function (p) { return p.indexOf('activate') >= 0; })) {
        activ[ci]++;
        var follow = pl.filter(function (p) { return p.indexOf('activate') < 0 && p.indexOf('off case') < 0; });
        if (!follow.length) { off[ci]++; return; }
        var hit = false;
        defs.forEach(function (d) { if (follow.some(d[2])) { st[d[0]][ci]++; hit = true; } });
        if (!hit || follow.some(function (p) { return !defs.some(function (d) { return d[2](p); }); })) other[ci]++;
      } else if (pl.some(function (p) { return p.indexOf('thrombectomy') >= 0; })) direct[ci]++;
    });
    var tot = sum(activ);
    var pc = function (n) { return tot ? (Math.round(n / tot * 1000) / 10) + '%' : '—'; };
    var row = function (label, arr, cls) { return { cells: [label].concat(arr).concat([sum(arr), pc(sum(arr))]), cls: cls }; };
    var sub2 = defs.map(function (d) { return row('↳ ' + d[1], st[d[0]]); }).concat(sum(other) ? [row('↳ หัตถการอื่น', other)] : []).concat([row('↳ Off case', off)]);
    return {
      title: 'Activate INR Code และหัตถการที่ตามมา', head: head.concat(['%']),
      rows: [row('Activate INR Code', activ, 'grp')].concat(sub2).concat([{ cells: ['Thrombectomy (ไม่ Activate)'].concat(direct).concat([sum(direct), '']) }]), foot: null,
      kpis: [['Activate INR Code', n0(tot), 'alert'], ['Thrombectomy', n0(sum(st.mt)), 'pulse', pc(sum(st.mt))], ['Off case', n0(sum(off)), 'x', pc(sum(off))], ['Thrombectomy ไม่ Activate', n0(sum(direct)), 'list']],
      cards: [['Activate ราย' + per, 'calendar', colsHtml(cols.map(function (c, i) { return [colLabel(c), activ[i]]; }))], ['หัตถการที่ตามมา', 'chart', barsHtml(sub2.map(function (r) { return [r.cells[0].replace('↳ ', ''), r.cells[r.cells.length - 2]]; }), tot || 1)]]
    };
  }

  /* =====================================================================
   * ตั้งค่า
   * ===================================================================== */
  function pSettings(v) {
    v.innerHTML = tabsHtml('settings', [['lists', 'ตัวเลือก', 'list'], ['users', 'เจ้าหน้าที่', 'users'], ['groups', 'กลุ่มอุปกรณ์', 'layers'], ['passcodes', 'รหัส', 'key']].concat(sbOn() ? [] : [['connection', 'เชื่อมต่อ', 'link']])) + '<div id="set-body"></div>';
    if (sbOn() && S.sub.settings === 'connection') S.sub.settings = 'passcodes';
    bindTabs(v, 'settings');
    ({ lists: setLists, users: setUsers, groups: setGroups, passcodes: setPasscodes, connection: setConnection })[S.sub.settings]($('#set-body'));
  }

  var LIST_LABELS = { diseases: 'การวินิจฉัย', procedures: 'หัตถการ', shifts: 'เวร', categories: 'หมวดอุปกรณ์', departments: 'หน่วยงาน' };
  function setLists(v) {
    var key = S.f.listKey;
    if (!S.listDraft || S.listDraft.key !== key) S.listDraft = { key: key, list: S.M.lists[key].slice(), dirty: false };
    var d = S.listDraft;
    v.innerHTML = '<div class="card"><div class="checks" style="margin-bottom:14px">' + Object.keys(LIST_LABELS).map(function (k) { return '<button class="chip' + (k === key ? ' on' : '') + '" data-lk="' + k + '">' + LIST_LABELS[k] + '</button>'; }).join('') + '</div>' +
      '<div class="row" style="margin-bottom:8px;flex-wrap:nowrap"><input id="ls-new" placeholder="เพิ่มรายการใหม่" style="flex:1"><button class="btn" id="ls-add">' + ic('plus', 'sm') + 'เพิ่ม</button></div>' +
      '<div class="list">' + d.list.map(function (x, i) {
        return '<div class="li drow-s">' + gripHtml() + '<input value="' + esc(x) + '" data-ed="' + i + '" style="flex:1"><button class="icon-btn danger" data-rm="' + i + '">' + ic('trash', 'sm') + '</button></div>';
      }).join('') + '</div>' +
      '<div class="row mt"><span class="spacer"></span>' + (d.dirty ? '<span class="tag amber">ยังไม่บันทึก</span>' : '') + '<button class="btn primary" id="ls-save"' + (d.dirty ? '' : ' disabled') + '>' + ic('check', 'sm') + 'บันทึก</button></div></div>';
    var dirty = function () { d.dirty = true; setLists(v); };
    $$('[data-lk]', v).forEach(function (b) {
      b.onclick = function () {
        var next = function () { S.f.listKey = b.dataset.lk; S.listDraft = null; setLists(v); };
        if (d.dirty) confirmBox('ทิ้งการแก้ไขที่ยังไม่บันทึก?').then(function (y) { if (y) next(); }); else next();
      };
    });
    var add = function () { var val = $('#ls-new').value.trim(); if (!val) return; if (d.list.indexOf(val) >= 0) { toast('มีอยู่แล้ว', 'err'); return; } d.list.push(val); dirty(); setTimeout(function () { $('#ls-new').focus(); }, 0); };
    $('#ls-add').onclick = add;
    $('#ls-new').onkeydown = function (e) { if (e.key === 'Enter') add(); };
    $$('[data-ed]', v).forEach(function (i) { i.onchange = function () { d.list[+i.dataset.ed] = i.value.trim(); dirty(); }; });
    dragSort($('.list', v), '.drow-s', function (order) { d.list = order.map(function (i) { return d.list[i]; }); dirty(); });
    $$('[data-rm]', v).forEach(function (b) { b.onclick = function () { d.list.splice(+b.dataset.rm, 1); dirty(); }; });
    $('#ls-save').onclick = function () {
      var removed = S.M.lists[key].filter(function (x) { return d.list.indexOf(x) < 0; });
      var send = function (pc) { act('saveList', { key: key, list: d.list.filter(Boolean), passcode: pc }).then(function (r) { if (r) { S.listDraft = null; render(); } }); };
      if (removed.length) askPasscode('ลบ: ' + removed.join(', ')).then(function (pc) { if (pc) send(pc); }); else send('');
    };
  }

  function setUsers(v) {
    v.innerHTML = '<div class="card">' + cardH('เจ้าหน้าที่', 'users', '<button class="btn primary sm" id="us-add">' + ic('plus', 'sm') + 'เพิ่ม</button>') +
      '<div class="tbl-wrap"><table class="tbl"><thead><tr><th class="fit">ชื่อเล่น</th><th>ชื่อ-สกุล</th><th class="hm">ตำแหน่ง</th><th class="fit hm">สิทธิ์</th><th class="fit hm">โทร</th><th class="fit"></th></tr></thead><tbody>' +
      (S.M.users.map(function (u, i) { return '<tr><td class="fit"><b>' + esc(u.nickname) + '</b></td><td>' + esc(u.name + ' ' + u.surname) + '</td><td class="hm">' + esc(u.position) + '</td><td class="fit hm">' + esc(u.authorization) + '</td><td class="fit hm">' + esc(u.phone) + '</td><td class="fit"><button class="icon-btn" data-e="' + i + '" title="แก้ไข">' + ic('edit', 'sm') + '</button><button class="icon-btn danger" data-d="' + i + '" title="ลบ">' + ic('trash', 'sm') + '</button></td></tr>'; }).join('') || '<tr><td colspan="6">' + emptyHtml('ยังไม่มีเจ้าหน้าที่', 'users') + '</td></tr>') + '</tbody></table></div></div>';
    $('#us-add').onclick = function () { openUser(null); };
    $$('[data-e]', v).forEach(function (b) { b.onclick = function () { openUser(S.M.users[+b.dataset.e]); }; });
    $$('[data-d]', v).forEach(function (b) { b.onclick = function () { var u = S.M.users[+b.dataset.d]; askPasscode('ลบ ' + u.nickname).then(function (pc) { if (pc) act('deleteUser', { row: u.row, nickname: u.nickname, passcode: pc }); }); }; });
  }
  function openUser(u) {
    u = u || { row: '', name: '', surname: '', nickname: '', position: '', authorization: 'Staff', phone: '', dob: '' };
    var f = function (id, l, val, type, req) { return '<label class="f' + (req ? ' req' : '') + '"><span>' + l + '</span><input id="' + id + '" type="' + (type || 'text') + '" value="' + esc(val) + '"></label>'; };
    var m = openModal({
      title: u.nickname ? 'แก้ไขเจ้าหน้าที่' : 'เพิ่มเจ้าหน้าที่',
      body: '<div class="form-grid">' + f('u-nick', 'ชื่อเล่น', u.nickname, 'text', true) + f('u-name', 'ชื่อ', u.name, 'text', true) + f('u-sur', 'นามสกุล', u.surname) + f('u-pos', 'ตำแหน่ง', u.position) +
        '<label class="f"><span>สิทธิ์</span><select id="u-auth">' + options(['Admin', 'Staff', 'User', 'Viewer'], u.authorization) + '</select></label>' + f('u-phone', 'โทรศัพท์', u.phone, 'tel') + f('u-dob', 'วันเกิด', u.dob, 'date') + '</div>',
      footer: '<button class="btn" data-c>ยกเลิก</button><button class="btn primary" data-s>บันทึก</button>',
      onMount: function (el, m) {
        $('[data-c]', el).onclick = function () { m.close(); };
        $('[data-s]', el).onclick = function () { act('saveUser', { row: u.row, name: $('#u-name', el).value, surname: $('#u-sur', el).value, nickname: $('#u-nick', el).value, position: $('#u-pos', el).value, authorization: $('#u-auth', el).value, phone: $('#u-phone', el).value, dob: $('#u-dob', el).value }).then(function (r) { if (r) m.close(); }); };
      }
    });
  }

  function setGroups(v) {
    var ungrouped = S.M.items.filter(function (i) { return !i.groupId; }).sort(function (a, b) { return a.name.localeCompare(b.name); });
    v.innerHTML = '<div class="card">' + cardH('เพิ่มเข้ากลุ่ม', 'layers', '<button class="btn primary sm" id="gr-new">' + ic('plus', 'sm') + 'สร้างกลุ่ม</button>') +
      '<div class="row"><select id="gr-item" style="flex:1 1 200px">' + '<option value="">เลือกรายการ</option>' + ungrouped.map(function (i) { return '<option value="' + esc(i.itemId) + '">' + esc(i.name) + '</option>'; }).join('') + '</select>' +
      '<select id="gr-grp" style="flex:1 1 200px"><option value="">เลือกกลุ่ม</option>' + S.M.groups.map(function (g) { return '<option value="' + esc(g.groupId) + '">' + esc(g.name) + '</option>'; }).join('') + '</select><button class="btn" id="gr-assign">' + ic('plus', 'sm') + 'เพิ่ม</button></div></div>' +
      (S.M.groups.map(function (g) {
        return '<div class="card mt">' + cardH(esc(g.name) + ' <span class="tag">' + g.members.length + ' ขนาด</span>', '', '<button class="icon-btn" data-ge="' + esc(g.groupId) + '" title="แก้ไข">' + ic('edit', 'sm') + '</button><button class="icon-btn danger" data-gd="' + esc(g.groupId) + '" title="ลบ">' + ic('trash', 'sm') + '</button>') +
          '<div class="small muted" style="margin:-6px 0 8px">HO ID ' + esc(g.hoId || '—') + ' · ซื้อ ' + money(g.buy) + ' · ขาย ' + money(g.sell) + ' · HO ' + n0(g.ho) + '</div>' +
          '<div class="list g-list" data-gid="' + esc(g.groupId) + '">' + (g.members.map(function (m) { return '<div class="li drow-s" data-id="' + esc(m.itemId) + '">' + (g.members.length > 1 ? gripHtml() : '') + '<span class="grow">' + esc(m.name) + (m.free ? ' <span class="tag g">ฟรี</span>' : '') + '</span><span class="small muted nowrap">รวม ' + n0(m.total) + '</span><button class="btn sm" data-fr="' + esc(m.itemId) + '" data-v="' + (m.free ? '0' : '1') + '">' + (m.free ? 'เสียเงิน' : 'ฟรี') + '</button><button class="icon-btn" data-rm="' + esc(m.itemId) + '" title="นำออกจากกลุ่ม">' + ic('x', 'sm') + '</button></div>'; }).join('') || emptyHtml('ไม่มีรายการ')) + '</div></div>';
      }).join('') || '<div class="card mt">' + emptyHtml('ยังไม่มีกลุ่ม', 'layers') + '</div>');
    $('#gr-new').onclick = function () { openGroupModal(''); };
    $('#gr-assign').onclick = function () { var i = $('#gr-item').value, g = $('#gr-grp').value; if (!i || !g) { toast('เลือกรายการและกลุ่ม', 'err'); return; } act('assignToGroup', { itemId: i, groupId: g }); };
    $$('[data-ge]', v).forEach(function (b) { b.onclick = function () { openGroupModal(b.dataset.ge); }; });
    $$('[data-gd]', v).forEach(function (b) {
      b.onclick = function () {
        var g = S.M.groupsById[b.dataset.gd];
        if (g.members.length) { toast('นำรายการออกจากกลุ่มก่อน', 'err'); return; }
        askPasscode('ลบกลุ่ม ' + g.name).then(function (pc) { if (pc) act('deleteGroup', { groupId: g.groupId, passcode: pc }); });
      };
    });
    $$('[data-fr]', v).forEach(function (b) { b.onclick = function () { act('setItemFree', { itemId: b.dataset.fr, free: b.dataset.v === '1' }); }; });
    $$('[data-rm]', v).forEach(function (b) { b.onclick = function () { act('removeFromGroup', { itemId: b.dataset.rm }); }; });
    $$('.g-list', v).forEach(function (box) {
      dragSort(box, '.drow-s', function (order) {
        var g = S.M.groupsById[box.dataset.gid], ids = $$('.drow-s', box).map(function (r) { return r.dataset.id; });
        act('saveGroup', { groupId: g.groupId, name: g.name, hoId: g.hoId, buy: g.buy, sell: g.sell, hoStock: g.ho, order: order.map(function (i) { return ids[i]; }) });
      });
    });
  }

  function openGroupModal(gid) {
    var g = gid ? S.M.groupsById[gid] : null, isNew = !g;
    g = g || { groupId: '', name: '', hoId: '', buy: '', sell: '', ho: '', members: [] };
    var order = g.members.map(function (x) { return x.itemId; });
    var f = function (id, l, val, type, req) { return '<label class="f' + (req ? ' req' : '') + '"><span>' + l + '</span><input id="' + id + '" type="' + (type || 'text') + '" value="' + esc(val) + '"></label>'; };
    var dlRows = function (a) { return a.map(function (p) { return '<dt>' + p[0] + '</dt><dd>' + p[1] + '</dd>'; }).join(''); };
    var kv = function (k, val) { return '<div><div class="k">' + k + '</div><div class="v big">' + n0(val) + '</div></div>'; };
    var m = openModal({
      title: isNew ? 'สร้างกลุ่ม' : esc(g.name), size: 'wide',
      body: (isNew ? '' : '<div class="kv" style="margin-bottom:16px">' + kv('คลัง INR', g.main) + kv('คลังปลีก', g.retail) + kv('คลังสำรอง', g.buffer) + kv('รวม', g.total) + '</div>' +
        '<div class="d-cols" style="margin-bottom:16px"><dl class="d-list">' + dlRows([['หมวด', esc(uniq(g.members.map(function (x) { return x.category; })).join(', ') || '—')], ['บริษัท', esc(uniq(g.members.map(function (x) { return x.company; })).join(', ') || '—')], ['HO Item ID', hoCopy(g.hoId) || '—']]) + '</dl><dl class="d-list">' + dlRows(statPairs(g, g, '')) + '</dl></div>') +
        '<div class="form-grid">' + f('g-name', 'ชื่อกลุ่ม', g.name, 'text', true) + f('g-ho', 'HO Item ID', g.hoId) + f('g-buy', 'ราคาซื้อ', g.buy, 'number') + f('g-sell', 'ราคาขาย', g.sell, 'number') + f('g-hos', 'ยอด HO', g.ho, 'number') + '</div>' +
        (isNew ? '' : '<div class="f-label" style="margin:18px 0 6px;font-weight:600">ขนาด</div><div class="list" id="g-order"></div>'),
      footer: '<button class="btn" data-c>ยกเลิก</button><button class="btn primary" data-s>บันทึก</button>',
      onMount: function (el, m) {
        var drawOrder = function () {
          var box = $('#g-order', el); if (!box) return;
          box.innerHTML = order.map(function (id, i) { var it = S.M.itemsById[id]; return '<div class="li drow-s">' + gripHtml() + '<span class="grow">' + esc(it.name) + '</span><span class="small muted nowrap hm">INR ' + n0(it.main) + ' · ปลีก ' + n0(it.retail) + '</span><button class="icon-btn" data-o="' + esc(id) + '" title="เปิด">' + ic('eye', 'sm') + '</button></div>'; }).join('');
          dragSort(box, '.drow-s', function (o) { order = o.map(function (i) { return order[i]; }); drawOrder(); });
          $$('[data-o]', box).forEach(function (b) { b.onclick = function () { m.close(); openItemDetail(b.dataset.o); }; });
        };
        drawOrder();
        $('[data-c]', el).onclick = function () { m.close(); };
        $('[data-s]', el).onclick = function () { act('saveGroup', { groupId: g.groupId, name: $('#g-name', el).value, hoId: $('#g-ho', el).value, buy: $('#g-buy', el).value, sell: $('#g-sell', el).value, hoStock: $('#g-hos', el).value, order: order }).then(function (r) { if (r) m.close(); }); };
      }
    });
  }

  var SCOPES = {
    settings_access: 'เข้าหน้าตั้งค่า', delete_home: 'ลบประกาศ', delete_cases: 'ลบ / แก้ไขเคส', delete_stock: 'ลบรายการคลัง',
    delete_swap: 'ลบรายการแลก / ยืม', delete_assets: 'ลบครุภัณฑ์', delete_procurement: 'ลบรายการจัดซื้อ', delete_settings: 'ลบในหน้าตั้งค่า'
  };
  function setPasscodes(v) {
    v.innerHTML = '<div class="card">' + cardH('รหัส', 'key') + '<div class="list">' +
      INR.PASSCODE_SCOPES.map(function (s) { return '<div class="li"><span class="grow">' + esc(SCOPES[s]) + '</span><button class="btn sm" data-s="' + s + '">' + ic('edit', 'sm') + 'เปลี่ยน</button></div>'; }).join('') + '</div></div>' +
      (sbOn() ? sbSystemCards() : '');
    if (sbOn()) bindSystemCards();
    $$('[data-s]', v).forEach(function (b) {
      b.onclick = function () {
        var scope = b.dataset.s;
        var m = openModal({
          title: 'เปลี่ยนรหัส · ' + SCOPES[scope], size: 'narrow',
          body: '<div class="stack"><label class="f"><span>รหัสหน้าตั้งค่า</span><input type="password" id="pc-admin"></label><label class="f"><span>รหัสใหม่</span><input type="password" id="pc-new"></label><label class="f"><span>ยืนยันรหัสใหม่</span><input type="password" id="pc-new2"></label></div>',
          footer: '<button class="btn" data-c>ยกเลิก</button><button class="btn primary" data-ok>บันทึก</button>',
          onMount: function (el, m) {
            $('[data-c]', el).onclick = function () { m.close(); };
            $('[data-ok]', el).onclick = function () {
              var a = $('#pc-new', el).value;
              if (a !== $('#pc-new2', el).value) { toast('รหัสใหม่ไม่ตรงกัน', 'err'); return; }
              api('updatePasscode', { scope: scope, adminPasscode: $('#pc-admin', el).value, newPasscode: a }).then(function (r) {
                if (!r.success) { toast(trMsg(r.error), 'err'); return; }
                toast('เปลี่ยนรหัสแล้ว', 'ok'); m.close();
              });
            };
          }
        });
      };
    });
  }

  // Supabase mode: Google Sheet backup, restore and sign-out (shown under ตั้งค่า → รหัส)
  function sbSystemCards() {
    return '<div class="card mt">' + cardH('สำรองไป Google Sheet', 'refresh', '<span class="tag" id="bk-tag">…</span>') +
      '<div class="small muted" id="bk-info">กำลังตรวจสอบ…</div>' +
      '<div class="row mt"><button class="btn" id="bk-set">' + ic('edit', 'sm') + 'ตั้งค่า</button><button class="btn" id="bk-now">' + ic('refresh', 'sm') + 'สำรองตอนนี้</button>' +
      '<button class="btn" id="sb-import">' + ic('download', 'sm') + 'กู้คืนจาก Google Sheet</button></div>' +
      (SB.outbox.length ? '<div class="small neg mt">รอส่งขึ้นเซิร์ฟเวอร์ ' + SB.outbox.length + ' แถว</div>' : '') + '</div>' +
      '<div class="small muted mt">v' + INR.version + '</div>';
  }
  function bindSystemCards() {
    bindBackupCard();
    $('#sb-import').onclick = sbImportFromSheet;
  }
  function setConnection(v) {
    var c = sbCfg() || { url: '', key: '' }, ses = sbSession();
    var sbCard = '<div class="card" style="margin-bottom:16px">' + cardH('ฐานข้อมูลออนไลน์ (Supabase)', 'link', '<span class="tag ' + (sbOn() && ses ? 'g' : 'amber') + '">' + (sbOn() && ses ? 'เชื่อมต่อแล้ว' : 'ยังไม่เชื่อมต่อ') + '</span>') +
      '<div class="form-grid"><label class="f full"><span>Project URL</span><input id="sb-url" value="' + esc(c.url) + '" placeholder="https://xxxx.supabase.co"></label>' +
      '<label class="f full"><span>Publishable key</span><input id="sb-key" value="' + esc(c.key) + '" placeholder="sb_publishable_…"></label></div>' +
      '<div class="row mt"><button class="btn primary" id="sb-save">' + ic('link', 'sm') + 'บันทึก</button>' +
      (sbOn() && ses ? '<button class="btn" id="sb-import">' + ic('download', 'sm') + 'นำเข้าจาก Google Sheet</button><span class="spacer"></span><span class="small muted">' + esc(ses.email) + '</span><button class="btn" id="sb-out">ออกจากระบบ</button>' : '') + '</div>' +
      (SB.outbox.length ? '<div class="small neg mt">รอส่งขึ้นเซิร์ฟเวอร์ ' + SB.outbox.length + ' แถว</div>' : '') + '</div>';
    if (sbOn() && ses) sbCard += '<div class="card" style="margin-bottom:16px">' + cardH('สำรองไป Google Sheet', 'refresh', '<span class="tag" id="bk-tag">…</span>') +
      '<div class="small muted" id="bk-info">กำลังตรวจสอบ…</div>' +
      '<div class="row mt"><button class="btn" id="bk-set">' + ic('edit', 'sm') + 'ตั้งค่า</button><button class="btn" id="bk-now">' + ic('refresh', 'sm') + 'สำรองตอนนี้</button></div></div>';
    v.innerHTML = sbCard + '<div class="card">' + cardH(sbOn() ? 'Google Sheet เดิม (ใช้นำเข้าข้อมูล)' : 'เชื่อมต่อ Google Sheet', 'link', sbOn() ? '' : '<span class="tag ' + (isLive() ? 'g' : 'amber') + '">' + (isLive() ? 'เชื่อมต่อแล้ว' : 'ข้อมูลตัวอย่าง') + '</span>') +
      '<label class="f"><span>Web app URL (/exec)</span><input id="cn-url" value="' + esc(LS.get(KEY_API, '') === 'demo' ? DEFAULT_API_URL : (LS.get(KEY_API, '') || DEFAULT_API_URL)) + '" placeholder="https://script.google.com/macros/s/…/exec"></label>' +
      '<div class="row mt"><button class="btn primary" id="cn-save">' + ic('link', 'sm') + 'เชื่อมต่อ</button><button class="btn" id="cn-test">ทดสอบ</button><span class="spacer"></span>' + (isLive() ? '<button class="btn" id="cn-demo">ใช้ข้อมูลตัวอย่าง</button>' : '<button class="btn danger" id="cn-reset">' + ic('refresh', 'sm') + 'รีเซ็ตข้อมูลตัวอย่าง</button>') + '</div>' +
      '<div class="small muted mt">v' + INR.version + ' · ' + S.M.items.length + ' รายการ · ' + S.cases.length + ' เคส</div></div>';
    $('#sb-save').onclick = function () {
      var u = $('#sb-url').value.trim().replace(/\/(rest\/v1\/?)?$/, ''), k = $('#sb-key').value.trim();
      if (u && !/^https:\/\/[a-z0-9-]+\.supabase\.(co|in)$/.test(u)) { toast('URL ไม่ถูกต้อง', 'err'); return; }
      if (u && k) LS.set(KEY_SB, JSON.stringify({ url: u, key: k })); else LS.del(KEY_SB);
      if (LS.get(KEY_API, '') === 'demo') LS.del(KEY_API);
      LS.del(KEY_SB_CACHE); location.reload();
    };
    if ($('#sb-import')) $('#sb-import').onclick = sbImportFromSheet;
    if ($('#bk-set')) bindBackupCard(ses);
    if ($('#sb-out')) $('#sb-out').onclick = function () { confirmBox('ออกจากระบบ?').then(function (y) { if (y) sbLogout(); }); };
    $('#cn-save').onclick = function () {
      var u = $('#cn-url').value.trim();
      if (u && !/^https:\/\/script\.google(usercontent)?\.com\//.test(u)) { toast('URL ไม่ถูกต้อง', 'err'); return; }
      if (u) LS.set(KEY_API, u); else LS.del(KEY_API);
      location.reload();
    };
    $('#cn-test').onclick = function () {
      var u = $('#cn-url').value.trim(); if (!u) { toast('กรอก URL', 'err'); return; }
      fetch(u, { method: 'POST', redirect: 'follow', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action: 'ping', payload: {} }) })
        .then(function (r) { return r.json(); }).then(function (r) { toast(r.success ? 'เชื่อมต่อได้ (v' + r.version + ')' : r.error, r.success ? 'ok' : 'err'); })
        .catch(function () { toast('เชื่อมต่อไม่ได้ ตรวจสอบ Who has access: Anyone', 'err'); });
    };
    if ($('#cn-demo')) $('#cn-demo').onclick = function () { LS.set(KEY_API, 'demo'); location.reload(); };
    if ($('#cn-reset')) $('#cn-reset').onclick = function () { confirmBox('รีเซ็ตข้อมูลตัวอย่าง?', 'รีเซ็ต', true).then(function (y) { if (y) { LS.del(KEY_DEMO); location.reload(); } }); };
  }

  /* ----- Google Sheet backup (Apps Script copies Supabase into the Sheet every 10 minutes) ----- */
  function gasCall(action, payload) {
    return fetch(apiUrl() || DEFAULT_API_URL, { method: 'POST', redirect: 'follow', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action: action, payload: payload || {} }) })
      .then(function (r) { return r.json(); }, function () { throw new Error('NET'); })
      .catch(function (e) { return { success: false, error: e.message === 'NET' ? 'NET' : 'NEED_AUTH' }; });
  }
  function backupErr(e) {
    e = String(e || '');
    if (/NEED_AUTH|authoriz|permission|สิทธิ์/i.test(e)) return 'ต้องอนุญาตสิทธิ์ก่อน: เปิด Apps Script → เลือกฟังก์ชัน installBackup → กด Run 1 ครั้ง';
    if (/Unknown action/.test(e)) return 'อัปเดต Code.js ใน Apps Script แล้ว Deploy เวอร์ชันใหม่ก่อน';
    if (/login failed/i.test(e)) return 'อีเมลหรือรหัสผ่าน Supabase ไม่ถูกต้อง';
    if (e === 'NET') return 'ติดต่อ Apps Script ไม่ได้';
    return trMsg(e);
  }
  function showBackup(b) {
    var tag = $('#bk-tag'), info = $('#bk-info');
    if (!tag) return;
    var when = function (t) { try { return new Date(t).toLocaleString('th-TH', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); } catch (e) { return t; } };
    tag.className = 'tag ' + (b && b.on && !b.error ? 'g' : b && b.on ? 'red' : 'amber');
    tag.textContent = b && b.on ? (b.error ? 'มีปัญหา' : 'เปิดอยู่') : 'ยังไม่เปิด';
    info.innerHTML = !b ? '' : b.on ? ('ทุก 10 นาที · ล่าสุด ' + (b.at ? esc(when(b.at)) : '—') + (b.error ? '<div class="neg">' + esc(backupErr(b.error)) + '</div>' : '')) :
      b.configured && !b.timer ? esc(backupErr('NEED_AUTH')) : 'ยังไม่ได้ตั้งค่า';
  }
  function bindBackupCard() {
    gasCall('backupStatus').then(function (r) { if (r.success) showBackup(r.backup); else { showBackup(null); $('#bk-info') && ($('#bk-info').textContent = backupErr(r.error)); } });
    $('#bk-now').onclick = function () {
      var b = $('#bk-now'); b.disabled = true; toast('กำลังสำรอง…');
      gasCall('backupNow').then(function (r) { b.disabled = false; if (r.success) { showBackup(r.backup); toast('สำรองแล้ว', 'ok'); } else toast(backupErr(r.error), 'err'); });
    };
    $('#bk-set').onclick = function () {
      openModal({
        title: 'สำรองไป Google Sheet', size: 'narrow',
        body: '<div class="form-grid"><label class="f full"><span>รหัสตั้งค่า</span><input id="bk-pc" type="password" inputmode="numeric" autocomplete="off"></label></div>',
        footer: '<button class="btn" data-no>ยกเลิก</button><button class="btn primary" data-yes>' + ic('check', 'sm') + 'เปิดใช้</button>',
        onMount: function (el, m) {
          $('[data-no]', el).onclick = m.close;
          $('[data-yes]', el).onclick = function () {
            var pc = $('#bk-pc', el).value;
            if (!pc) { toast('กรอกรหัสตั้งค่า', 'err'); return; }
            var btn = $('[data-yes]', el); btn.disabled = true; btn.textContent = 'กำลังสำรองครั้งแรก…';
            gasCall('backupConfig', { url: sbCfg().url, key: sbCfg().key, passcode: pc }).then(function (r) {
              btn.disabled = false; btn.innerHTML = ic('check', 'sm') + 'เปิดใช้';
              if (!r.success) { toast(backupErr(r.error), 'err'); return; }
              m.close(); showBackup(r.backup); toast('เปิดสำรองข้อมูลแล้ว', 'ok');
            });
          };
        }
      });
    };
  }

  /* ---------- Tiny QR encoder (byte mode, EC level M, versions 1–10) ---------- */
  var QR = (function () {
    var EXP = [], LOG = [];
    (function () { var x = 1; for (var i = 0; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 256) x ^= 0x11d; } for (i = 255; i < 512; i++) EXP[i] = EXP[i - 255]; })();
    function mul(a, b) { return a && b ? EXP[LOG[a] + LOG[b]] : 0; }
    function rsGen(n) { var g = [1]; for (var i = 0; i < n; i++) { var ng = []; for (var j = 0; j <= g.length; j++) ng[j] = (g[j] || 0) ^ mul(g[j - 1] || 0, EXP[i]); g = ng; } return g; }
    function rsRem(data, n) {
      var g = rsGen(n), r = data.concat(new Array(n).fill(0));
      for (var i = 0; i < data.length; i++) { var c = r[i]; if (c) for (var j = 0; j < g.length; j++) r[i + j] ^= mul(g[j], c); }
      return r.slice(data.length);
    }
    // [ec per block, [count, data] groups]
    var M = [null, [10, [[1, 16]]], [16, [[1, 28]]], [26, [[1, 44]]], [18, [[2, 32]]], [24, [[2, 43]]], [16, [[4, 27]]], [18, [[4, 31]]], [22, [[2, 38], [2, 39]]], [22, [[3, 36], [2, 37]]], [26, [[4, 43], [1, 44]]]];
    var ALIGN = [null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];
    function utf8(s) { var o = [], b = unescape(encodeURIComponent(s)); for (var i = 0; i < b.length; i++) o.push(b.charCodeAt(i)); return o; }
    function make(text, forceMask) {
      var bytes = utf8(text), ver = 0, cap;
      for (var v = 1; v <= 10; v++) {
        cap = M[v][1].reduce(function (a, g) { return a + g[0] * g[1]; }, 0);
        if (4 + (v < 10 ? 8 : 16) + bytes.length * 8 <= cap * 8) { ver = v; break; }
      }
      if (!ver) throw new Error('Text too long for QR');
      var bits = [];
      var put = function (val, n) { for (var i = n - 1; i >= 0; i--) bits.push((val >> i) & 1); };
      put(4, 4); put(bytes.length, ver < 10 ? 8 : 16); bytes.forEach(function (b) { put(b, 8); });
      put(0, Math.min(4, cap * 8 - bits.length));
      while (bits.length % 8) bits.push(0);
      var data = [];
      for (var i = 0; i < bits.length; i += 8) { var x = 0; for (var j = 0; j < 8; j++) x = (x << 1) | bits[i + j]; data.push(x); }
      for (var pad = 0; data.length < cap; pad++) data.push(pad % 2 ? 0x11 : 0xEC);
      var ecn = M[ver][0], blocks = [], ecs = [], k = 0;
      M[ver][1].forEach(function (g) { for (var c = 0; c < g[0]; c++) { var d = data.slice(k, k + g[1]); k += g[1]; blocks.push(d); ecs.push(rsRem(d, ecn)); } });
      var cw = [], maxd = Math.max.apply(null, blocks.map(function (b) { return b.length; }));
      for (i = 0; i < maxd; i++) blocks.forEach(function (b) { if (i < b.length) cw.push(b[i]); });
      for (i = 0; i < ecn; i++) ecs.forEach(function (e) { cw.push(e[i]); });
      var n = ver * 4 + 17, mod = [], fn = [];
      for (i = 0; i < n; i++) { mod.push(new Array(n).fill(false)); fn.push(new Array(n).fill(false)); }
      var set = function (r, c, d) { mod[r][c] = d; fn[r][c] = true; };
      var finder = function (r, c) { for (var dr = -1; dr <= 7; dr++) for (var dc = -1; dc <= 7; dc++) { var y = r + dr, x2 = c + dc; if (y < 0 || x2 < 0 || y >= n || x2 >= n) continue; var on = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6 && (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4)); set(y, x2, on); } };
      finder(0, 0); finder(0, n - 7); finder(n - 7, 0);
      for (i = 8; i < n - 8; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
      var al = ALIGN[ver];
      var la = al.length - 1;
      al.forEach(function (r, ri) { al.forEach(function (c, ci) { if ((ri === 0 && ci === 0) || (ri === 0 && ci === la) || (ri === la && ci === 0)) return; for (var dr = -2; dr <= 2; dr++) for (var dc = -2; dc <= 2; dc++) set(r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1); }); });
      set(n - 8, 8, true);
      for (i = 0; i < 9; i++) { if (!fn[8][i]) fn[8][i] = true; if (!fn[i][8]) fn[i][8] = true; }
      for (i = 0; i < 8; i++) { fn[8][n - 1 - i] = true; fn[n - 1 - i][8] = true; }
      if (ver >= 7) for (i = 0; i < 6; i++) for (j = 0; j < 3; j++) { fn[i][n - 11 + j] = true; fn[n - 11 + j][i] = true; }
      var dbits = [];
      cw.forEach(function (b) { for (var q = 7; q >= 0; q--) dbits.push((b >> q) & 1); });
      if (ver >= 2 && ver <= 6) for (i = 0; i < 7; i++) dbits.push(0);
      var bi = 0;
      for (var col = n - 1; col >= 1; col -= 2) {
        if (col === 6) col = 5;
        var up = ((col + 1) & 2) === 0;
        for (var t = 0; t < n; t++) {
          var row = up ? n - 1 - t : t;
          for (var cc = 0; cc < 2; cc++) { var c2 = col - cc; if (fn[row][c2]) continue; mod[row][c2] = !!dbits[bi++]; }
        }
      }
      var MASKS = [function (r, c) { return (r + c) % 2 === 0; }, function (r) { return r % 2 === 0; }, function (r, c) { return c % 3 === 0; }, function (r, c) { return (r + c) % 3 === 0; },
        function (r, c) { return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0; }, function (r, c) { return (r * c) % 2 + (r * c) % 3 === 0; },
        function (r, c) { return ((r * c) % 2 + (r * c) % 3) % 2 === 0; }, function (r, c) { return ((r + c) % 2 + (r * c) % 3) % 2 === 0; }];
      var build = function (mk) {
        var g = mod.map(function (row2, r) { return row2.map(function (d, c) { return fn[r][c] ? d : (d !== MASKS[mk](r, c)); }); });
        var dat = mk, rem = dat;
        for (var q = 0; q < 10; q++) rem = (rem << 1) ^ ((rem >> 9) * 0x537);
        var fmt = ((dat << 10) | (rem & 0x3ff)) ^ 0x5412;
        var fb = function (k2) { return ((fmt >> k2) & 1) === 1; };
        for (q = 0; q <= 5; q++) g[q][8] = fb(q);
        g[7][8] = fb(6); g[8][8] = fb(7); g[8][7] = fb(8);
        for (q = 9; q < 15; q++) g[8][14 - q] = fb(q);
        for (q = 0; q < 8; q++) g[8][n - 1 - q] = fb(q);
        for (q = 8; q < 15; q++) g[n - 15 + q][8] = fb(q);
        g[n - 8][8] = true;
        if (ver >= 7) {
          var vr = ver; for (var q4 = 0; q4 < 12; q4++) vr = (vr << 1) ^ ((vr >> 11) * 0x1f25);
          var vb = (ver << 12) | (vr & 0xfff);
          for (q = 0; q < 18; q++) { var b2 = ((vb >> q) & 1) === 1; g[Math.floor(q / 3)][n - 11 + q % 3] = b2; g[n - 11 + q % 3][Math.floor(q / 3)] = b2; }
        }
        return g;
      };
      var penalty = function (g) {
        var s = 0, r, c, run, dark = 0;
        for (r = 0; r < n; r++) for (var dir = 0; dir < 2; dir++) {
          run = 1;
          for (c = 1; c < n; c++) { var a = dir ? g[c][r] : g[r][c], b = dir ? g[c - 1][r] : g[r][c - 1]; if (a === b) { run++; if (run === 5) s += 3; else if (run > 5) s++; } else run = 1; }
        }
        for (r = 0; r < n - 1; r++) for (c = 0; c < n - 1; c++) if (g[r][c] === g[r][c + 1] && g[r][c] === g[r + 1][c] && g[r][c] === g[r + 1][c + 1]) s += 3;
        var pat = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0], pat2 = pat.slice().reverse();
        for (r = 0; r < n; r++) for (c = 0; c <= n - 11; c++) for (var d2 = 0; d2 < 2; d2++) {
          var m1 = true, m2 = true;
          for (var z = 0; z < 11; z++) { var v2 = (d2 ? g[c + z][r] : g[r][c + z]) ? 1 : 0; if (v2 !== pat[z]) m1 = false; if (v2 !== pat2[z]) m2 = false; }
          if (m1) s += 40; if (m2) s += 40;
        }
        g.forEach(function (row3) { row3.forEach(function (x3) { if (x3) dark++; }); });
        s += Math.floor(Math.abs(dark * 20 - n * n * 10) / (n * n)) * 10;
        return s;
      };
      var best = null, bestS = Infinity;
      if (forceMask !== undefined) return build(forceMask);
      for (var mk = 0; mk < 8; mk++) { var g = build(mk), ps = penalty(g); if (ps < bestS) { bestS = ps; best = g; } }
      return best;
    }
    return { make: make };
  })();

  /* =====================================================================
   * Round 2 — shared helpers
   * ===================================================================== */
  var ST = {
    Active: 'ใช้งาน', Holding: 'ฝากอยู่', Returned: 'คืนแล้ว', Pending: 'ยังไม่คืน', Partial: 'คืนบางส่วน', 'Fully Returned': 'คืนครบ',
    'Under Repair': 'ส่งซ่อม', Standby: 'สำรอง', Damaged: 'ชำรุด', Condemned: 'จำหน่าย', Planned: 'วางแผน', 'In Progress': 'ดำเนินการ',
    'Contract Awarded': 'ได้สัญญา', Cancelled: 'ยกเลิก', 'Pending PO': 'รอรับของ', 'Awaiting Delivery': 'รอส่งของ', Completed: 'เสร็จสิ้น'
  };
  var ST_CLS = {
    Active: 'g', Holding: 'amber', Pending: 'amber', Partial: 'amber', 'Fully Returned': 'g', 'Under Repair': 'amber', Damaged: 'red', Condemned: 'red',
    'In Progress': 'g', 'Contract Awarded': 'g', 'Pending PO': 'amber', 'Awaiting Delivery': 'amber', Completed: 'g', Cancelled: 'red'
  };
  function stTag(s, label) { return '<span class="tag ' + (ST_CLS[s] || '') + '">' + esc(label || ST[s] || s) + '</span>'; }
  var DIR_TH = { 'We Borrowed (Inward)': 'เรายืม', 'They Borrowed (Outward)': 'ให้ยืม' };
  var LOC_ALL = ['Main', 'Retail', 'Buffer'];
  var ASSET_CATS = [{ v: 'Medical Device', l: 'เครื่องมือแพทย์' }, { v: 'IT & Electronics', l: 'ไอที / อิเล็กทรอนิกส์' }, { v: 'Furniture & Office', l: 'เฟอร์นิเจอร์ / สำนักงาน' }, { v: 'General Tools', l: 'เครื่องมือทั่วไป' }];
  function assetCatName(v) { var c = ASSET_CATS.filter(function (x) { return x.v === v; })[0]; return c ? c.l : v; }
  var MAINT_TYPES = ['Preventive Maintenance (PM)', 'Calibration', 'Quality Control (QC)', 'Corrective Repair', 'Inspection'];
  var MAINT_RESULTS = [{ v: 'Passed', l: 'ผ่าน' }, { v: 'Action Required', l: 'ต้องแก้ไข' }, { v: 'Failed', l: 'ไม่ผ่าน' }];
  function resultName(v) { var c = MAINT_RESULTS.filter(function (x) { return x.v === v; })[0]; return c ? c.l : v; }

  /* ---------- Combobox: type to search, pick from list ---------- */
  var PICKS = {};
  function itemOpts() {
    var cats = S.M.lists.categories, ci = function (c) { var k = cats.indexOf(c); return k < 0 ? cats.length : k; };
    return S.M.items.slice().sort(function (a, b) { return (ci(a.category) - ci(b.category)) || String(a.category || '').localeCompare(String(b.category || ''), 'th') || String(a.name).localeCompare(String(b.name), 'th', { numeric: true, sensitivity: 'base' }); }).map(function (i) {
      return { v: i.itemId, l: i.name, s: [i.hoId, i.category].filter(Boolean).join(' · '), k: i.company };
    });
  }
  function combo(id, getOpts, selv, ph, add) {
    PICKS[id] = { get: getOpts, add: add };
    var cur = getOpts().filter(function (o) { return o.v === selv; })[0];
    return '<div class="combo" data-combo="' + id + '"><div class="combo-in">' + ic('search', 'sm') + '<input class="combo-q" autocomplete="off" placeholder="' + esc(ph || 'พิมพ์เพื่อค้นหา') + '" value="' + esc(cur ? cur.l : '') + '">' +
      (add ? '<button type="button" class="combo-add" title="เพิ่มรายการใหม่">' + ic('plus', 'sm') + '</button>' : '') +
      '</div><input type="hidden" id="' + id + '" value="' + esc(cur ? cur.v : '') + '"><div class="combo-list hidden"></div></div>';
  }
  /* Drag to reorder: rows (sel) inside box, dragged by their .drag-h handle; onDrop(newOrderOfOldIndexes) */
  function dragSort(box, sel, onDrop) {
    $$(sel, box).forEach(function (row) {
      var h = $('.drag-h', row); if (!h) return;
      h.addEventListener('pointerdown', function (e) {
        e.preventDefault();
        var rows = $$(sel, box), from = rows.indexOf(row), y0 = e.clientY;
        var rect = row.getBoundingClientRect(), mids = rows.map(function (r) { var b = r.getBoundingClientRect(); return b.top + b.height / 2; });
        row.classList.add('dragging'); document.body.classList.add('dragging-any');
        var to = from;
        var move = function (ev) {
          var dy = ev.clientY - y0; row.style.transform = 'translateY(' + dy + 'px)';
          var c = rect.top + rect.height / 2 + dy; to = 0;
          mids.forEach(function (m, i) { if (i !== from && c > m) to = i >= from ? i : i + 1; });
          if (to > from) to = Math.min(to, rows.length - 1);
          rows.forEach(function (r, i) {
            if (i === from) return;
            var shift = (from < to && i > from && i <= to) ? -rect.height : (from > to && i >= to && i < from) ? rect.height : 0;
            r.style.transform = shift ? 'translateY(' + shift + 'px)' : '';
          });
        };
        var up = function () {
          document.removeEventListener('pointermove', move); document.removeEventListener('pointerup', up); document.removeEventListener('pointercancel', up);
          rows.forEach(function (r) { r.style.transform = ''; }); row.classList.remove('dragging'); document.body.classList.remove('dragging-any');
          if (to === from) return;
          var order = rows.map(function (r, i) { return i; }); order.splice(from, 1); order.splice(to, 0, from);
          onDrop(order);
        };
        document.addEventListener('pointermove', move); document.addEventListener('pointerup', up); document.addEventListener('pointercancel', up);
      });
    });
  }
  function gripHtml() { return '<span class="drag-h" title="ลากเพื่อเรียง">' + ic('grip', 'sm') + '</span>'; }
  /* Date filter box with a From / To hint while empty (iOS shows nothing in an empty date box) */
  function dateBox(id, v, hint) { return '<span class="dfbox' + (v ? '' : ' noval') + '"><input type="date" id="' + id + '" value="' + esc(v || '') + '" title="' + hint + '"><span class="ph">' + hint + '</span></span>'; }
  document.addEventListener('input', dateEmpty, true); document.addEventListener('change', dateEmpty, true);
  function dateEmpty(e) { var t = e.target; if (t && t.type === 'date' && t.parentNode && t.parentNode.classList && t.parentNode.classList.contains('dfbox')) t.parentNode.classList.toggle('noval', !t.value); }
  function itemPick(id, selv, add) { return combo(id, itemOpts, selv, 'พิมพ์ชื่อ / HO ID', add); }
  function bindPick(root) {
    $$('.combo', root).forEach(function (cb) {
      if (cb.dataset.bound) return;
      cb.dataset.bound = '1';
      var id = cb.dataset.combo, P = PICKS[id];
      var q = $('.combo-q', cb), hid = $('#' + id, cb), list = $('.combo-list', cb), hi = 0, shown = [];
      var label = function () { var o = P.get().filter(function (x) { return x.v === hid.value; })[0]; return o ? o.l : ''; };
      var set = function (v) {
        hid.value = v; q.value = label(); list.classList.add('hidden');
        hid.dispatchEvent(new Event('change'));
      };
      var draw = function () {
        var t = q.value.toLowerCase().trim();
        if (t === label().toLowerCase()) t = '';
        var words = t.split(/\s+/).filter(Boolean);
        shown = P.get().filter(function (o) { var h = (o.l + ' ' + (o.s || '') + ' ' + (o.k || '')).toLowerCase(); return words.every(function (w) { return h.indexOf(w) >= 0; }); }).slice(0, 80);
        hi = Math.min(hi, Math.max(0, shown.length - 1));
        list.innerHTML = shown.map(function (o, i) { return '<div class="co' + (i === hi ? ' hi' : '') + (o.v === hid.value ? ' on' : '') + '" data-i="' + i + '"><span>' + esc(o.l) + '</span>' + (o.s ? '<small>' + esc(o.s) + '</small>' : '') + '</div>'; }).join('') ||
          '<div class="co empty">ไม่พบรายการ' + (P.add ? ' · กด + เพื่อเพิ่ม' : '') + '</div>';
        list.classList.remove('hidden');
        $$('.co[data-i]', list).forEach(function (d) { d.onmousedown = function (e) { e.preventDefault(); set(shown[+d.dataset.i].v); }; });
      };
      q.onfocus = function () { hi = 0; q.select(); draw(); };
      q.oninput = function () { hi = 0; draw(); };
      q.onkeydown = function (e) {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); hi = Math.max(0, Math.min(shown.length - 1, hi + (e.key === 'ArrowDown' ? 1 : -1))); draw(); var h = $('.co.hi', list); if (h) h.scrollIntoView({ block: 'nearest' }); }
        else if (e.key === 'Enter') { e.preventDefault(); if (shown[hi]) set(shown[hi].v); }
        else if (e.key === 'Escape') { list.classList.add('hidden'); e.stopPropagation(); }
      };
      q.onblur = function () {
        setTimeout(function () {
          list.classList.add('hidden');
          if (!q.value.trim()) { if (hid.value) set(''); }
          else q.value = label();
        }, 120);
      };
      var addBtn = $('.combo-add', cb);
      if (addBtn) addBtn.onclick = function () {
        var typed = q.value.trim() !== label() ? q.value.trim() : '';
        openItemForm(null, function (newId) { if (document.body.contains(cb)) set(newId); }, typed);
      };
    });
  }
  /* ---------- Multi-select dropdown ---------- */
  function msel(id, list, selected, ph) {
    return '<div class="msel" id="' + id + '"><button type="button" class="msel-btn"><span class="msel-v"></span>' + ic('down', 'sm') + '</button><div class="msel-pop hidden"><div class="search">' + ic('search', 'sm') + '<input type="search" class="msel-q" placeholder="ค้นหา"></div><div class="msel-list">' +
      list.map(function (x) { return '<label class="mo"><input type="checkbox" value="' + esc(x) + '"' + (selected.indexOf(x) >= 0 ? ' checked' : '') + '><span>' + esc(x) + '</span></label>'; }).join('') + '</div></div></div>';
  }
  function bindMsel(root, id, onChange, ph) {
    var w = $('#' + id, root), btn = $('.msel-btn', w), pop = $('.msel-pop', w), q = $('.msel-q', w);
    var get = function () { return $$('input[type=checkbox]', w).filter(function (c) { return c.checked; }).map(function (c) { return c.value; }); };
    var show = function () {
      var v = get();
      if (w.classList.contains('compact')) { $('.msel-v', w).innerHTML = v.length ? esc(v.join(', ')) : '<span class="muted">' + esc(ph || 'เลือก') + '</span>'; return; }
      $('.msel-v', w).innerHTML = v.length ? v.map(function (x) { return '<span class="mchip">' + esc(x) + '<i data-un="' + esc(x) + '">×</i></span>'; }).join('') : '<span class="muted">' + esc(ph || 'เลือก') + '</span>';
      $$('[data-un]', w).forEach(function (u) { u.onclick = function (e) { e.stopPropagation(); $$('input[type=checkbox]', w).forEach(function (c) { if (c.value === u.dataset.un) c.checked = false; }); show(); onChange(get()); }; });
    };
    var close = function (e) { if (!w.contains(e.target)) { pop.classList.add('hidden'); document.removeEventListener('mousedown', close); } };
    btn.onclick = function () {
      var open = pop.classList.toggle('hidden') === false;
      if (open) { q.value = ''; q.oninput(); document.addEventListener('mousedown', close); if (window.innerWidth > 768) q.focus(); }
      else document.removeEventListener('mousedown', close);
    };
    q.oninput = function () { var t = q.value.toLowerCase(); $$('.mo', w).forEach(function (o) { o.classList.toggle('hidden', t && o.textContent.toLowerCase().indexOf(t) < 0); }); };
    $$('input[type=checkbox]', w).forEach(function (c) { c.onchange = function () { show(); onChange(get()); }; });
    show();
  }
  function fld(id, label, val, type, req, extra) { return '<label class="f' + (req ? ' req' : '') + '"><span>' + label + '</span><input id="' + id + '" type="' + (type || 'text') + '" value="' + esc(val === undefined || val === null ? '' : val) + '"' + (extra || '') + '></label>'; }
  function sel(id, label, opts, val, req, blank) { return '<label class="f' + (req ? ' req' : '') + '"><span>' + label + '</span><select id="' + id + '">' + options(opts, val, blank) + '</select></label>'; }
  function area(id, label, val, full) { return '<label class="f' + (full === false ? '' : ' full') + '"><span>' + label + '</span><textarea id="' + id + '" rows="2">' + esc(val || '') + '</textarea></label>'; }
  function val(el, id) { var x = $('#' + id, el); return x ? x.value : ''; }
  function companies() { return uniq(S.M.items.map(function (i) { return i.company; }).concat(S.X.holds.map(function (h) { return h.vendor; })).concat(S.X.ebs.map(function (e) { return e.company; })).concat(S.X.sps.map(function (s) { return s.company; }))); }
  function companyList(id) { return '<datalist id="' + id + '">' + companies().map(function (c) { return '<option value="' + esc(c) + '">'; }).join('') + '</datalist>'; }
  function stockLine(id) { var it = S.M.itemsById[id]; return it ? 'INR ' + n0(it.main) + ' · ปลีก ' + n0(it.retail) + ' · สำรอง ' + n0(it.buffer) : ''; }
  function kpiCard(k, label, v, icon, on, alert) { return '<div class="card kpi' + (alert ? ' alert' : '') + (on ? ' on' : '') + '" data-kpi="' + k + '"><span class="k-ic">' + ic(icon, 'lg') + '</span><div><div class="v">' + v + '</div><div class="l">' + label + '</div></div></div>'; }
  function chips(name, list, cur) { return '<div class="seg" data-seg="' + name + '">' + list.map(function (c) { return '<button class="' + (cur === c[0] ? 'on' : '') + '" data-v="' + esc(c[0]) + '">' + c[1] + '</button>'; }).join('') + '</div>'; }
  function bindChips(root, name, cb) { $$('[data-seg="' + name + '"] button', root).forEach(function (b) { b.onclick = function () { cb(b.dataset.v); }; }); }
  function readFile(input, maxPx) {
    return new Promise(function (res, rej) {
      var f = input.files && input.files[0];
      if (!f) return res('');
      if (f.size > 10 * 1024 * 1024) { toast('ไฟล์ใหญ่เกิน 10 MB', 'err'); return res(''); }
      var rd = new FileReader();
      rd.onerror = function () { rej(); };
      rd.onload = function () {
        if (!/^image\//.test(f.type)) return res(rd.result);
        var img = new Image();
        img.onload = function () {
          var s = Math.min(1, (maxPx || 1000) / Math.max(img.width, img.height));
          var c = document.createElement('canvas');
          c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
          c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
          res(c.toDataURL('image/jpeg', 0.8));
        };
        img.onerror = function () { res(rd.result); };
        img.src = rd.result;
      };
      rd.readAsDataURL(f);
    });
  }
  function needUser(el, id) { var u = val(el, id); if (!u) { toast('กรุณาเลือกผู้บันทึก', 'err'); return ''; } rememberUser(u); return u; }
  function fyNow() { return String(INR.fiscalYearBE(today())); }
  function loadScript(src) {
    return new Promise(function (res, rej) {
      if (document.querySelector('script[src="' + src + '"]')) { var t = setInterval(function () { res(); clearInterval(t); }, 50); return; }
      var s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.appendChild(s);
    });
  }

  /* =====================================================================
   * แลก / ยืม — ของทดแทน (Substitution quotas)
   * ===================================================================== */
  function pQuota(v) {
    var f = S.f.quota || (S.f.quota = { q: '', st: 'Active' });
    v.innerHTML = '<div class="toolbar">' + searchBox('qt-q', f.q, 'ค้นหารายการ') + chips('qt-st', [['Active', 'ใช้งาน'], ['Completed', 'ครบแล้ว'], ['', 'ทั้งหมด']], f.st) +
      '<span class="spacer"></span><button class="btn primary" id="qt-add">' + ic('plus', 'sm') + 'เพิ่มโควตา</button></div><div class="tbl-wrap"><table class="tbl" id="qt-t"></table></div>';
    var draw = function () {
      var q = f.q.toLowerCase();
      var list = S.X.quotas.filter(function (x) { return (!f.st || x.status === f.st) && (!q || (x.physName + ' ' + x.subName + ' ' + x.notes).toLowerCase().indexOf(q) >= 0); });
      $('#qt-t').innerHTML = '<thead><tr><th class="name">ของที่ใช้จริง</th><th class="name hm">ตัดเป็น</th><th class="fit">ใช้แล้ว</th><th class="fit">สถานะ</th></tr></thead><tbody>' +
        (list.map(function (x) {
          return '<tr class="click" data-id="' + esc(x.id) + '"><td class="name">' + esc(x.physName || x.physId) + '<div class="small muted sm-only">→ ' + esc(x.subName || x.subId) + '</div></td><td class="name hm">' + esc(x.subName || x.subId) + '</td>' +
            '<td class="fit"><div class="prog"><span style="width:' + Math.min(100, x.used / (x.total || 1) * 100) + '%"></span></div><span class="small">' + x.used + ' / ' + x.total + '</span></td><td class="fit">' + stTag(x.status, x.status === 'Completed' ? 'ครบแล้ว' : 'ใช้งาน') + '</td></tr>';
        }).join('') || '<tr><td colspan="4">' + emptyHtml('ไม่มีโควตา', 'layers') + '</td></tr>') + '</tbody>';
      $$('tr[data-id]', $('#qt-t')).forEach(function (r) { r.onclick = function () { openQuota(r.dataset.id); }; });
    };
    $('#qt-q').oninput = debounce(function (e) { f.q = e.target.value; draw(); }, 200);
    bindChips(v, 'qt-st', function (x) { f.st = x; pQuota(v); });
    $('#qt-add').onclick = function () { quotaForm(); };
    draw();
  }
  function openQuota(id) {
    var x = S.X.quotas.filter(function (q) { return q.id === id; })[0]; if (!x) return;
    var byPiece = {};
    x.history.forEach(function (h) { byPiece[h.pieceNo] = h; });
    var grid = '';
    for (var n = 1; n <= x.total; n++) { var h = byPiece[n]; grid += '<span class="piece' + (h ? ' on' : '') + '" title="' + (h ? esc(fmtDate(h.date) + ' · HN ' + h.hn) : 'ว่าง') + '">' + n + '</span>'; }
    var kv = function (k, val2) { return '<div><div class="k">' + k + '</div><div class="v">' + val2 + '</div></div>'; };
    var m = openModal({
      title: 'โควตาของทดแทน', size: 'wide', noFocus: true,
      body: '<div class="kv">' + kv('ของที่ใช้จริง', esc(x.physName)) + kv('ตัดเป็น', esc(x.subName)) + kv('ใช้แล้ว', x.used + ' / ' + x.total) + kv('สถานะ', stTag(x.status, x.status === 'Completed' ? 'ครบแล้ว' : 'ใช้งาน')) + (x.notes ? kv('หมายเหตุ', esc(x.notes)) : '') + kv('สร้างเมื่อ', esc(fmtDate(x.created))) + '</div>' +
        '<div class="pieces mt">' + grid + '</div>' +
        '<div class="tbl-wrap mt"><table class="tbl"><thead><tr><th class="fit">ชิ้นที่</th><th class="fit">วันที่</th><th class="fit">HN</th><th>หัตถการ</th></tr></thead><tbody>' +
        (x.history.slice().sort(function (a, b) { return a.pieceNo - b.pieceNo; }).map(function (h) { return '<tr><td class="fit">' + h.pieceNo + '</td><td class="fit">' + esc(fmtDate(h.date)) + '</td><td class="fit">' + esc(h.hn) + '</td><td>' + esc(h.procedure) + '</td></tr>'; }).join('') || '<tr><td colspan="4">' + emptyHtml('ยังไม่ได้ใช้') + '</td></tr>') + '</tbody></table></div>',
      footer: '<button class="btn danger" data-del>' + ic('trash', 'sm') + 'ลบ</button><span class="spacer"></span><button class="btn primary" data-edit>' + ic('edit', 'sm') + 'แก้ไข</button>',
      onMount: function (el, m) {
        $('[data-edit]', el).onclick = function () { m.close(); quotaEdit(x); };
        $('[data-del]', el).onclick = function () { askPasscode('ลบโควตานี้').then(function (pc) { if (pc) act('deleteQuota', { id: x.id, passcode: pc }).then(function (r) { if (r) m.close(); }); }); };
      }
    });
  }
  /* Edit a quota: items and total are locked; tap a piece to switch used / unused, or give a use another piece number */
  function quotaEdit(x) {
    var at = {}, freed = [], first = {}; // at[pieceNo] = the use on that piece { src, h }
    x.history.forEach(function (h) { var n = Number(h.pieceNo); if (n && !at[n]) { at[n] = { src: n, h: h }; first[n] = 1; } });
    var base = Object.keys(first).map(Number).sort(function (a, b) { return a - b; }).join(','), touched = false;
    var ro = function (label, v2, cls) { return '<label class="f ' + (cls || '') + '"><span>' + label + '</span><input value="' + esc(v2) + '" readonly tabindex="-1"></label>'; };
    openModal({
      title: 'แก้ไขโควตา', noFocus: true,
      body: '<div class="form-grid">' + ro('ของที่ใช้จริง', x.physName || x.physId, 'full') + ro('ตัดเป็น (ตามเอกสาร)', x.subName || x.subId, 'full') + ro('จำนวนโควตา', x.total) + '<label class="f"><span>ใช้แล้ว</span><input id="qe-used" readonly tabindex="-1"></label></div>' +
        '<div class="f-label qe-h">ชิ้นที่ใช้ <small class="muted">แตะเพื่อสลับ ใช้ / ไม่ได้ใช้</small></div><div class="pieces" id="qe-grid"></div>' +
        '<div class="tbl-wrap mt"><table class="tbl" id="qe-t"><thead><tr><th class="fit">ชิ้นที่</th><th class="fit">วันที่</th><th class="fit">HN</th><th>หัตถการ</th></tr></thead><tbody></tbody></table></div>' +
        '<div class="form-grid mt">' + area('qe-notes', 'หมายเหตุ', x.notes) + '</div>',
      footer: '<button class="btn" data-c>ยกเลิก</button><button class="btn primary" data-s>บันทึก</button>',
      onMount: function (el, m) {
        var draw = function () {
          var used = Object.keys(at).map(Number).sort(function (a, b) { return a - b; }), g = '', all = [];
          for (var n = 1; n <= x.total; n++) { all.push(n); g += '<button type="button" class="piece' + (at[n] ? ' on' : '') + '" data-p="' + n + '" aria-pressed="' + !!at[n] + '">' + n + '</button>'; }
          $('#qe-grid', el).innerHTML = g;
          $('#qe-used', el).value = used.length + ' / ' + x.total;
          $('#qe-t tbody', el).innerHTML = used.map(function (n) {
            var h = at[n].h;
            return '<tr><td class="fit"><select class="qe-no" data-n="' + n + '">' + options(all.map(function (k) { return { v: String(k), l: String(k) }; }), String(n)) + '</select></td><td class="fit">' + esc(h ? fmtDate(h.date) : fmtDate(today())) + '</td><td class="fit">' + esc(h && h.hn || '—') + '</td><td>' + esc(h ? h.procedure || 'ไม่ระบุเคส' : 'ไม่ระบุเคส') + '</td></tr>';
          }).join('') || '<tr><td colspan="4">' + emptyHtml('ยังไม่ได้ใช้') + '</td></tr>';
          $$('[data-p]', el).forEach(function (b) {
            b.onclick = function () {
              var n = +b.dataset.p; touched = true;
              // a use taken off one piece moves to the next piece switched on
              if (at[n]) { if (at[n].src) freed.push(at[n]); delete at[n]; } else at[n] = freed.pop() || { src: 0, h: null };
              draw();
            };
          });
          $$('.qe-no', el).forEach(function (s2) {
            s2.onchange = function () { var a = +s2.dataset.n, b = +s2.value, t = at[b]; touched = true; at[b] = at[a]; if (t) at[a] = t; else delete at[a]; draw(); };
          });
        };
        draw();
        $('[data-c]', el).onclick = function () { m.close(); };
        $('[data-s]', el).onclick = function () {
          var p = { id: x.id, notes: val(el, 'qe-notes') };
          if (touched) { p.base = base; p.pieces = Object.keys(at).map(function (n) { return { pieceNo: +n, src: at[n].src }; }); }
          var ask = freed.length ? confirmBox('ปลดการตัดของทดแทนออกจากเคส:\n' + freed.map(function (f) { return '• ' + fmtDate(f.h.date) + (f.h.hn ? ' · HN ' + f.h.hn : ''); }).join('\n')) : Promise.resolve(true);
          ask.then(function (y) { if (y) act('saveQuota', p).then(function (r) { if (r) m.close(); }); });
        };
      }
    });
  }
  function quotaForm() {
    var x = { id: '', physId: '', subId: '', total: '', notes: '' };
    var m = openModal({
      title: 'เพิ่มโควตา',
      body: '<div class="form-grid"><div class="f req full"><span>ของที่ใช้จริง</span>' + itemPick('qf-phys', x.physId) + '</div><div class="f req full"><span>ตัดเป็น (ตามเอกสาร)</span>' + itemPick('qf-sub', x.subId) + '</div>' +
        fld('qf-total', 'จำนวนโควตา', x.total, 'number', true, ' min="1"') + area('qf-notes', 'หมายเหตุ', x.notes) + '</div>',
      footer: '<button class="btn" data-c>ยกเลิก</button><button class="btn primary" data-s>บันทึก</button>',
      onMount: function (el, m) {
        bindPick(el);
        $('[data-c]', el).onclick = function () { m.close(); };
        $('[data-s]', el).onclick = function () { act('saveQuota', { id: x.id, physId: val(el, 'qf-phys'), subId: val(el, 'qf-sub'), total: val(el, 'qf-total'), notes: val(el, 'qf-notes') }).then(function (r) { if (r) m.close(); }); };
      }
    });
  }

  /* =====================================================================
   * แลก / ยืม — คลังสำรอง (Consignment hold)
   * ===================================================================== */
  function pBuffer(v) {
    var f = S.f.buffer || (S.f.buffer = { q: '', st: 'Holding' });
    var holding = S.X.holds.filter(function (h) { return h.status === 'Holding'; });
    v.innerHTML = '<div class="grid g3 kpis">' + kpiCard('n', 'รายการที่ฝาก', holding.length, 'archive') + kpiCard('u', 'จำนวนชิ้น', n0(holding.reduce(function (a, h) { return a + h.qty; }, 0)), 'box') + kpiCard('v', 'บริษัท', uniq(holding.map(function (h) { return h.vendor; })).length, 'building') + '</div>' +
      '<div class="toolbar mt">' + searchBox('bf-q', f.q, 'ค้นหา รายการ / บริษัท') + chips('bf-st', [['Holding', 'ฝากอยู่'], ['Returned', 'คืนแล้ว'], ['', 'ทั้งหมด']], f.st) +
      '<span class="spacer"></span><span class="btn-pair"><button class="btn" id="vx-add">' + ic('swap', 'sm') + 'แลก</button><button class="btn primary" id="bf-add">' + ic('plus', 'sm') + 'รับฝาก</button></span></div><div id="due-box"></div><div class="tbl-wrap"><table class="tbl" id="bf-t"></table></div>' +
      '<div class="f-label qe-h">ประวัติการแลก</div><div class="tbl-wrap"><table class="tbl" id="vx-t"></table></div>';
    var draw = function () {
      var q = f.q.toLowerCase();
      var list = S.X.holds.filter(function (h) { return (!f.st || h.status === f.st) && (!q || (h.itemName + ' ' + h.items.map(function (i) { return i.name; }).join(' ') + ' ' + h.vendor + ' ' + h.notes + ' ' + h.contact).toLowerCase().indexOf(q) >= 0); }).reverse();
      $('#bf-t').innerHTML = '<thead><tr><th class="fit hm">วันที่</th><th class="name">รายการ</th><th class="hm">บริษัท</th><th class="num">จำนวน</th><th class="fit">สถานะ</th><th class="fit"></th></tr></thead><tbody>' +
        (list.map(function (h) {
          return '<tr><td class="fit hm">' + esc(fmtDate(h.date)) + '</td><td class="name">' + holdItems(h) + '<div class="small muted sm-only">' + esc(fmtDate(h.date) + ' · ' + h.vendor) + '</div>' + (h.notes ? '<div class="small muted">' + esc(h.notes) + '</div>' : '') + '</td><td class="hm">' + esc(h.vendor) + (h.contact ? '<div class="small muted">' + esc(h.contact) + (h.phone ? ' · ' + esc(h.phone) : '') + '</div>' : '') + '</td><td class="num">' + n0(h.qty) + '</td><td class="fit">' + stTag(h.status) + (h.due ? '<div class="mt-s"><span class="tag red">ค้างแลก ' + n0(h.due) + '</span></div>' : '') + (h.status === 'Returned' ? '<div class="small muted">' + esc(fmtDate(h.pickupDate)) + '</div>' : '') + '</td>' +
            '<td class="fit nowrap">' + (h.status === 'Holding' ? '<button class="icon-btn" data-ret="' + esc(h.id) + '" title="คืนบริษัท">' + ic('undo', 'sm') + '</button><button class="icon-btn" data-ed="' + esc(h.id) + '" title="แก้ไข">' + ic('edit', 'sm') + '</button>' : '') + '<button class="icon-btn danger" data-del="' + esc(h.id) + '" title="ลบ">' + ic('trash', 'sm') + '</button></td></tr>';
        }).join('') || '<tr><td colspan="6">' + emptyHtml('ไม่มีรายการ', 'archive') + '</td></tr>') + '</tbody>';
      var t = $('#bf-t');
      var get = function (id) { return S.X.holds.filter(function (h) { return h.id === id; })[0]; };
      $$('[data-ret]', t).forEach(function (b) { b.onclick = function () { holdReturn(get(b.dataset.ret)); }; });
      $$('[data-ed]', t).forEach(function (b) { b.onclick = function () { holdForm(get(b.dataset.ed)); }; });
      $$('[data-del]', t).forEach(function (b) {
        b.onclick = function () {
          var h = get(b.dataset.del);
          askPasscode('ลบ ' + h.itemName + (h.status === 'Holding' ? ' (ตัดออกจากคลังสำรอง ' + h.qty + ')' : '')).then(function (pc) { if (pc) act('deleteHold', { id: h.id, passcode: pc, user: S.user }); });
        };
      });
    };
    $('#bf-q').oninput = debounce(function (e) { f.q = e.target.value; draw(); drawDues(f.q); drawExchanges(f.q); }, 200);
    bindChips(v, 'bf-st', function (x) { f.st = x; pBuffer(v); });
    $('#bf-add').onclick = function () { holdForm(null); };
    $('#vx-add').onclick = vexForm;
    draw();
    drawDues(f.q);
    drawExchanges(f.q);
  }
  function holdForm(h) {
    var isNew = !h;
    h = h || { id: '', date: today(), vendor: '', contact: '', phone: '', itemId: '', qty: '', notes: '' };
    var m = openModal({
      title: isNew ? 'รับฝากเข้าคลังสำรอง' : 'แก้ไขรายการฝาก',
      body: '<div class="form-grid">' + fld('hf-date', 'วันที่', h.date, 'date', true) + staffSelect('hf-user') +
        (isNew ? '<div class="f req full"><span>รายการ</span>' + itemPick('hf-item', h.itemId, true) + '</div>' : '<label class="f full"><span>รายการ</span><input value="' + esc(h.itemName) + '" readonly><input type="hidden" id="hf-item" value="' + esc(h.itemId) + '"></label>') +
        fld('hf-qty', 'จำนวน', h.qty, 'number', true, ' min="1"') + fld('hf-vendor', 'บริษัท', h.vendor, 'text', true, ' list="dl-co2"') +
        fld('hf-contact', 'ผู้ติดต่อ', h.contact) + fld('hf-phone', 'โทร', h.phone, 'tel') + area('hf-notes', 'Lot / วันหมดอายุ / หมายเหตุ', h.notes) + '</div>' + companyList('dl-co2'),
      footer: '<button class="btn" data-c>ยกเลิก</button><button class="btn primary" data-s>บันทึก</button>',
      onMount: function (el, m) {
        bindPick(el);
        var itemSel = $('#hf-item', el);
        if (isNew) itemSel.onchange = function () { var it = S.M.itemsById[itemSel.value]; if (it && !$('#hf-vendor', el).value) $('#hf-vendor', el).value = it.company; };
        $('[data-c]', el).onclick = function () { m.close(); };
        $('[data-s]', el).onclick = function () {
          var u = needUser(el, 'hf-user'); if (!u) return;
          act('saveHold', { id: h.id, user: u, date: val(el, 'hf-date'), itemId: val(el, 'hf-item'), qty: val(el, 'hf-qty'), vendor: val(el, 'hf-vendor'), contact: val(el, 'hf-contact'), phone: val(el, 'hf-phone'), notes: val(el, 'hf-notes') }).then(function (r) { if (r) m.close(); });
        };
      }
    });
  }
  function holdReturn(h) {
    if (h.due) { toast('ยังค้างแลก ' + n0(h.due) + ' ชิ้น แลกให้ครบก่อนคืนบริษัท', 'err'); return; }
    var m = openModal({
      title: 'คืนบริษัท', size: 'narrow',
      body: '<div class="banner">' + ic('archive', 'sm') + '<span>' + h.items.map(function (i) { return esc(i.name) + ' × ' + n0(i.qty); }).join('<br>') + '<br>' + esc(h.vendor) + '</span></div><div class="form-grid">' + fld('hr-date', 'วันที่รับคืน', today(), 'date', true) + fld('hr-rep', 'ผู้มารับ', h.contact, 'text', true) + staffSelect('hr-user') + '</div>',
      footer: '<button class="btn" data-c>ยกเลิก</button><button class="btn primary" data-s>' + ic('check', 'sm') + 'ยืนยันคืน</button>',
      onMount: function (el, m) {
        $('[data-c]', el).onclick = function () { m.close(); };
        $('[data-s]', el).onclick = function () { var u = needUser(el, 'hr-user'); if (!u) return; act('returnHold', { id: h.id, user: u, pickupDate: val(el, 'hr-date'), pickupRep: val(el, 'hr-rep') }).then(function (r) { if (r) m.close(); }); };
      }
    });
  }

  /* =====================================================================
   * แลก / ยืม — แลกกับบริษัท (Vendor exchange)
   * ===================================================================== */
  /* What is left of a deposit; the pieces per item show once something was used */
  function holdItems(h) {
    if (!h.used) return esc(h.itemName);
    return h.items.map(function (i) { return '<div class="hold-it">' + esc(i.name) + ' <b>×' + n0(i.qty) + '</b></div>'; }).join('') || esc(h.itemName) + ' <b>×0</b>';
  }
  /* ค้างแลก: deposit items used in cases that still have to be exchanged */
  function drawDues(text) {
    var q = text.toLowerCase(), box = $('#due-box');
    var list = S.X.dues.filter(function (d) { return !q || (d.itemName + ' ' + d.vendor + ' ' + d.hn).toLowerCase().indexOf(q) >= 0; });
    box.innerHTML = list.length ? '<div class="f-label due-h">ค้างแลก</div><div class="tbl-wrap due-wrap"><table class="tbl" id="due-t"><thead><tr><th class="fit hm">วันที่ใช้</th><th class="fit hm">HN</th><th class="name">ของฝากที่ใช้</th><th class="hm">บริษัท</th><th class="num">ค้างแลก</th><th class="fit"></th></tr></thead><tbody>' +
      list.map(function (d, i) {
        return '<tr><td class="fit hm">' + esc(fmtDate(d.date)) + '</td><td class="fit hm">' + esc(d.hn) + '</td><td class="name">' + esc(d.itemName) + '<div class="small muted sm-only">' + esc(fmtDate(d.date) + ' · HN ' + d.hn) + '</div><div class="small muted sm-only">' + esc(d.vendor) + '</div></td><td class="hm">' + esc(d.vendor) + '</td><td class="num">' + n0(d.qty) + '</td><td class="fit"><button class="btn sm primary" data-due="' + i + '">' + ic('swap', 'sm') + 'แลก</button></td></tr>';
      }).join('') + '</tbody></table></div>' : '';
    $$('[data-due]', box).forEach(function (b) { b.onclick = function () { dueForm(list[+b.dataset.due]); }; });
  }
  function dueForm(d) {
    openModal({
      title: 'แลกของฝาก',
      body: '<div class="banner">' + ic('archive', 'sm') + '<span>' + esc(d.itemName) + ' ค้างแลก ' + n0(d.qty) + ' ชิ้น · ' + esc(d.vendor) + ' · HN ' + esc(d.hn) + '</span></div><div class="form-grid">' +
        '<div class="f req full"><span>แลกด้วย</span>' + itemPick('du-item', '') + '</div>' +
        sel('du-from', 'จากคลัง', ['Retail', 'Main'].map(function (l) { return { v: l, l: locName(l) }; }), 'Retail', true) + fld('du-qty', 'จำนวน (1:1)', d.qty, 'number', true, ' min="1" max="' + d.qty + '"') +
        fld('du-date', 'วันที่', today(), 'date', true) + staffSelect('du-user') + area('du-note', 'หมายเหตุ', '') + '</div><div class="small muted" id="du-stock"></div>',
      footer: '<button class="btn" data-c>ยกเลิก</button><button class="btn primary" data-s>' + ic('check', 'sm') + 'แลก</button>',
      onMount: function (el, m) {
        bindPick(el);
        $('#du-item', el).addEventListener('change', function () { $('#du-stock', el).textContent = stockLine(val(el, 'du-item')); });
        $('[data-c]', el).onclick = function () { m.close(); };
        $('[data-s]', el).onclick = function () {
          var u = needUser(el, 'du-user'); if (!u) return;
          var it = S.M.itemsById[val(el, 'du-item')], from = val(el, 'du-from');
          var send = function () { act('settleHold', { user: u, date: val(el, 'du-date'), holdId: d.holdId, txn: d.txn, usedItemId: d.itemId, itemId: val(el, 'du-item'), from: from, qty: val(el, 'du-qty'), note: val(el, 'du-note') }).then(function (r) { if (r) m.close(); }); };
          if (it && it[from.toLowerCase()] - Number(val(el, 'du-qty')) < 0) confirmBox('ยอด ' + it.name + ' (' + locName(from) + ') จะติดลบ').then(function (y) { if (y) send(); });
          else send();
        };
      }
    });
  }
  /* Exchange history, shown under the คลังสำรอง list and filtered by the same search box */
  function drawExchanges(text) {
    var q = text.toLowerCase();
    var list = S.X.exchanges.filter(function (e) { return !q || (e.outName + ' ' + e.inName + ' ' + e.vendor + ' ' + e.remark + ' ' + (e.dueHn || '')).toLowerCase().indexOf(q) >= 0; });
    $('#vx-t').innerHTML = '<thead><tr><th class="fit hm">วันที่</th><th class="name">ส่งออก</th><th class="name">รับเข้า</th><th class="hm">บริษัท</th><th class="fit hm">ผู้บันทึก</th><th class="fit"></th></tr></thead><tbody>' +
      (list.map(function (e) {
        return '<tr><td class="fit hm">' + esc(fmtDate(e.date)) + '</td><td class="name"><div class="small muted sm-only">' + esc(fmtDate(e.date)) + '</div>' + esc(e.outName) + ' <b>×' + n0(e.outQty) + '</b><div class="small muted">' + esc(locName(e.outLoc)) + '</div></td><td class="name">' + esc(e.inName) + ' <b>×' + n0(e.inQty) + '</b><div class="small muted">' + esc(e.isDue ? 'ของฝากที่ใช้ · HN ' + e.dueHn : locName(e.inLoc)) + '</div></td><td class="hm">' + esc(e.vendor) + (e.remark ? '<div class="small muted">' + esc(e.remark) + '</div>' : '') + '</td><td class="fit hm">' + esc(e.tech) + '</td>' +
          '<td class="fit"><button class="icon-btn danger" data-del="' + esc(e.id) + '" title="ลบ">' + ic('trash', 'sm') + '</button></td></tr>';
      }).join('') || '<tr><td colspan="6">' + emptyHtml('ยังไม่มีการแลก', 'swap') + '</td></tr>') + '</tbody>';
    $$('[data-del]', $('#vx-t')).forEach(function (b) { b.onclick = function () { askPasscode('ลบรายการแลกนี้ (ยอดคลังจะย้อนกลับ)').then(function (pc) { if (pc) act('deleteTxn', { txnId: b.dataset.del, passcode: pc, scope: 'delete_swap' }); }); }; });
  }
  function vexForm() {
    var m = openModal({
      title: 'แลกสินค้ากับบริษัท', size: 'wide',
      body: '<div class="form-grid c3">' + fld('vx-date', 'วันที่', today(), 'date', true) + fld('vx-vendor', 'บริษัท', '', 'text', false, ' list="dl-co3"') + staffSelect('vx-user') + '</div>' +
        '<div class="grid g2 mt"><div class="sub-card"><div class="sub-h">' + ic('up', 'sm') + 'ส่งออก</div><div class="stack">' + itemPick('vx-out', '') + '<div class="row"><select id="vx-outloc" style="flex:1">' + locOptions('Buffer') + '</select><input type="number" id="vx-outqty" value="1" min="1" style="width:90px"></div><div class="small muted" id="vx-outstock"></div></div></div>' +
        '<div class="sub-card"><div class="sub-h">' + ic('down', 'sm') + 'รับเข้า</div><div class="stack">' + itemPick('vx-in', '') + '<div class="row"><select id="vx-inloc" style="flex:1">' + locOptions('Main') + '</select><input type="number" id="vx-inqty" value="1" min="1" style="width:90px"></div><div class="small muted" id="vx-instock"></div></div></div></div>' +
        '<div class="form-grid mt">' + area('vx-note', 'หมายเหตุ', '') + '</div>' + companyList('dl-co3'),
      footer: '<button class="btn" data-c>ยกเลิก</button><button class="btn primary" data-s>' + ic('check', 'sm') + 'บันทึก</button>',
      onMount: function (el, m) {
        bindPick(el);
        var upd = function () {
          var o = S.M.itemsById[val(el, 'vx-out')];
          var after = o ? o[val(el, 'vx-outloc').toLowerCase()] - Number(val(el, 'vx-outqty') || 0) : 0;
          $('#vx-outstock', el).innerHTML = o ? stockLine(o.itemId) + (after < 0 ? ' · <span class="neg">จะติดลบ ' + n0(after) + '</span>' : '') : '';
          $('#vx-instock', el).textContent = stockLine(val(el, 'vx-in'));
          if (o && !$('#vx-vendor', el).value) $('#vx-vendor', el).value = o.company;
        };
        ['vx-out', 'vx-outloc', 'vx-outqty', 'vx-in'].forEach(function (id) { $('#' + id, el).addEventListener('change', upd); $('#' + id, el).addEventListener('input', upd); });
        $('[data-c]', el).onclick = function () { m.close(); };
        $('[data-s]', el).onclick = function () {
          var u = needUser(el, 'vx-user'); if (!u) return;
          var o = S.M.itemsById[val(el, 'vx-out')];
          var send = function () {
            act('vendorExchange', { user: u, date: val(el, 'vx-date'), vendor: val(el, 'vx-vendor'), outItemId: val(el, 'vx-out'), outLocation: val(el, 'vx-outloc'), outQty: val(el, 'vx-outqty'), inItemId: val(el, 'vx-in'), inLocation: val(el, 'vx-inloc'), inQty: val(el, 'vx-inqty'), note: val(el, 'vx-note') }).then(function (r) { if (r) m.close(); });
          };
          if (o && o[val(el, 'vx-outloc').toLowerCase()] - Number(val(el, 'vx-outqty')) < 0) confirmBox('ยอด ' + o.name + ' (' + locName(val(el, 'vx-outloc')) + ') จะติดลบ').then(function (y) { if (y) send(); });
          else send();
        };
      }
    });
  }

  /* =====================================================================
   * แลก / ยืม — ยืม / ให้ยืม (Loans)
   * ===================================================================== */
  function depts(scope) {
    return S.M.lists.departments.map(function (d) { var p = d.split('|'); return p.length > 1 ? { scope: p[0].trim(), name: p.slice(1).join('|').trim() } : { scope: 'Internal', name: d.trim() }; })
      .filter(function (d) { return !scope || d.scope === scope; });
  }
  function pLoans(v) {
    var f = S.f.loans || (S.f.loans = { q: '', st: 'open', dir: '' });
    var open = S.X.loans.filter(function (l) { return l.remaining > 0; });
    var sumDir = function (d) { return open.filter(function (l) { return l.direction === d; }).reduce(function (a, l) { return a + l.remaining; }, 0); };
    v.innerHTML = '<div class="grid g2 kpis">' + kpiCard('in', 'เรายืมค้างคืน (ชิ้น)', n0(sumDir('We Borrowed (Inward)')), 'down', f.dir === 'We Borrowed (Inward)') + kpiCard('out', 'ให้ยืมค้างรับ (ชิ้น)', n0(sumDir('They Borrowed (Outward)')), 'up', f.dir === 'They Borrowed (Outward)') + '</div>' +
      '<div class="toolbar mt">' + searchBox('ln-q', f.q, 'ค้นหา รายการ / หน่วยงาน / เลขที่') + chips('ln-st', [['open', 'ค้างคืน'], ['', 'ทั้งหมด']], f.st) +
      '<select id="ln-dir">' + options([{ v: 'We Borrowed (Inward)', l: 'เรายืม' }, { v: 'They Borrowed (Outward)', l: 'ให้ยืม' }], f.dir, 'ทุกประเภท') + '</select>' +
      '<span class="spacer"></span><button class="btn primary" id="ln-add">' + ic('plus', 'sm') + 'ยืม / ให้ยืม</button></div><div class="tbl-wrap"><table class="tbl" id="ln-t"></table></div>';
    var draw = function () {
      var q = f.q.toLowerCase();
      var list = S.X.loans.filter(function (l) { return (!f.st || l.remaining > 0) && (!f.dir || l.direction === f.dir) && (!q || (l.itemName + ' ' + l.dept + ' ' + l.docNo + ' ' + l.notes).toLowerCase().indexOf(q) >= 0); }).reverse();
      $('#ln-t').innerHTML = '<thead><tr><th class="fit hm">วันที่</th><th class="fit">ประเภท</th><th class="hm">หน่วยงาน</th><th class="name">รายการ</th><th class="fit">คืนแล้ว</th><th class="fit hm">สถานะ</th></tr></thead><tbody>' +
        (list.map(function (l) {
          return '<tr class="click" data-id="' + esc(l.id) + '"><td class="fit hm">' + esc(fmtDate(l.date)) + '</td><td class="fit"><span class="tag ' + (l.direction === 'We Borrowed (Inward)' ? 'amber' : '') + '">' + DIR_TH[l.direction] + '</span></td><td class="hm">' + esc(l.dept) + (l.scope === 'External' ? '<div class="small muted">ภายนอก' + (l.docNo ? ' · ' + esc(l.docNo) : '') + '</div>' : '') + '</td><td class="name">' + esc(l.itemName) + '<div class="small muted sm-only">' + esc(l.dept + ' · ' + fmtDate(l.date)) + '</div></td><td class="fit">' + n0(l.returned) + ' / ' + n0(l.total) + '</td><td class="fit hm">' + stTag(l.status) + '</td></tr>';
        }).join('') || '<tr><td colspan="6">' + emptyHtml('ไม่มีรายการ', 'users') + '</td></tr>') + '</tbody>';
      $$('tr[data-id]', $('#ln-t')).forEach(function (r) { r.onclick = function () { openLoan(r.dataset.id); }; });
    };
    $('#ln-q').oninput = debounce(function (e) { f.q = e.target.value; draw(); }, 200);
    bindChips(v, 'ln-st', function (x) { f.st = x; pLoans(v); });
    $('#ln-dir').onchange = function (e) { f.dir = e.target.value; pLoans(v); };
    $$('[data-kpi]', v).forEach(function (k) { k.onclick = function () { var d = k.dataset.kpi === 'in' ? 'We Borrowed (Inward)' : 'They Borrowed (Outward)'; f.dir = f.dir === d ? '' : d; f.st = 'open'; pLoans(v); }; });
    $('#ln-add').onclick = function () { loanForm(null); };
    draw();
  }
  function loanForm(l) {
    var isNew = !l;
    l = l || { id: '', direction: 'They Borrowed (Outward)', scope: 'Internal', dept: '', docNo: '', itemId: '', itemName: '', total: 1, location: 'Main', date: today(), tech: undefined, notes: '', history: [] };
    var base = JSON.stringify(l.history), rets = l.history.map(function (h) { return { date: h.date, qty: h.qty, returnedBy: h.returnedBy, notes: h.notes }; });
    var m = openModal({
      title: isNew ? 'ยืม / ให้ยืม' : 'แก้ไขรายการยืม', size: rets.length ? 'wide' : '',
      body: '<div class="form-grid">' + sel('lf-dir', 'ประเภท', [{ v: 'They Borrowed (Outward)', l: 'ให้ยืม (ของออก)' }, { v: 'We Borrowed (Inward)', l: 'เรายืม (ของเข้า)' }], l.direction, true) +
        sel('lf-scope', 'หน่วยงาน', [{ v: 'Internal', l: 'ภายใน รพ.' }, { v: 'External', l: 'ภายนอก' }], l.scope, true) +
        fld('lf-dept', 'ชื่อหน่วยงาน / รพ.', l.dept, 'text', true, ' list="dl-dept"') + fld('lf-doc', 'เลขที่เอกสาร', l.docNo, 'text') +
        '<div class="f req full"><span>รายการ</span>' + itemPick('lf-item', l.itemId, true) + '</div>' +
        fld('lf-qty', 'จำนวน', l.total, 'number', true, ' min="1"') +
        sel('lf-loc', 'ตัดยอด / เพิ่มยอดที่', LOC_ALL.map(function (l) { return { v: l, l: locName(l) }; }).concat([{ v: 'Track Only', l: 'ไม่กระทบสต็อก' }]), l.location, true) +
        fld('lf-date', 'วันที่', l.date, 'date', true) + staffSelect('lf-user', l.tech) + area('lf-notes', 'หมายเหตุ', l.notes) + '</div><datalist id="dl-dept"></datalist><div class="small muted" id="lf-stock"></div>' +
        (rets.length ? '<div class="f-label qe-h">ประวัติการคืน</div><div class="lr-list" id="lf-rets"></div>' : ''),
      footer: '<button class="btn" data-c>ยกเลิก</button><button class="btn primary" data-s>บันทึก</button>',
      onMount: function (el, m) {
        bindPick(el);
        var upd = function () {
          var sc = val(el, 'lf-scope');
          $('#dl-dept', el).innerHTML = depts(sc).map(function (d) { return '<option value="' + esc(d.name) + '">'; }).join('');
          $('#lf-doc', el).parentNode.classList.toggle('req', sc === 'External');
          $('#lf-stock', el).textContent = stockLine(val(el, 'lf-item'));
        };
        $('#lf-scope', el).onchange = upd; $('#lf-item', el).addEventListener('change', function () { if (val(el, 'lf-item') && val(el, 'lf-loc') === 'Track Only') $('#lf-loc', el).value = 'Main'; upd(); });
        upd();
        var drawRets = function () {
          var box = $('#lf-rets', el); if (!box) return;
          box.innerHTML = rets.map(function (h, i) {
            var names = uniq(S.M.users.map(function (x) { return x.nickname; }).concat([h.returnedBy]));
            return '<div class="lr-line"><input type="date" aria-label="วันที่คืน" data-r="' + i + '|date" value="' + esc(h.date) + '"><input type="number" min="1" aria-label="จำนวน" data-r="' + i + '|qty" value="' + esc(h.qty) + '"><select aria-label="ผู้บันทึก" data-r="' + i + '|returnedBy">' + options(names, h.returnedBy, 'ผู้บันทึก') + '</select><input placeholder="หมายเหตุ" aria-label="หมายเหตุ" data-r="' + i + '|notes" value="' + esc(h.notes) + '"><button type="button" class="icon-btn danger" data-rx="' + i + '" title="ลบ">' + ic('trash', 'sm') + '</button></div>';
          }).join('') || '<div class="small muted">ยังไม่มีการคืน</div>';
          $$('[data-r]', box).forEach(function (x) { x.oninput = x.onchange = function () { var a = x.dataset.r.split('|'); rets[+a[0]][a[1]] = x.value; }; });
          $$('[data-rx]', box).forEach(function (x) { x.onclick = function () { rets.splice(+x.dataset.rx, 1); drawRets(); }; });
        };
        drawRets();
        $('[data-c]', el).onclick = function () { m.close(); };
        $('[data-s]', el).onclick = function () {
          var u = needUser(el, 'lf-user'); if (!u) return;
          var p = { user: u, date: val(el, 'lf-date'), direction: val(el, 'lf-dir'), scope: val(el, 'lf-scope'), dept: val(el, 'lf-dept'), docNo: val(el, 'lf-doc'), itemId: val(el, 'lf-item'), itemName: val(el, 'lf-item') ? '' : l.itemName, qty: val(el, 'lf-qty'), location: val(el, 'lf-loc'), notes: val(el, 'lf-notes') };
          var send = function () { act(isNew ? 'saveLoan' : 'updateLoan', p).then(function (r) { if (r) m.close(); }); };
          if (isNew) { send(); return; }
          p.id = l.id; p.base = base; p.returns = rets;
          if (rets.length < l.history.length) askPasscode('ลบประวัติการคืน').then(function (pc) { if (pc) { p.passcode = pc; send(); } });
          else send();
        };
      }
    });
  }
  function openLoan(id) {
    var l = S.X.loans.filter(function (x) { return x.id === id; })[0]; if (!l) return;
    var kv = function (k, v2) { return '<div><div class="k">' + k + '</div><div class="v">' + v2 + '</div></div>'; };
    var m = openModal({
      title: DIR_TH[l.direction] + ' · ' + esc(l.itemName), size: 'wide',
      body: '<div class="kv">' + kv('หน่วยงาน', esc(l.dept) + (l.scope === 'External' ? ' (ภายนอก)' : '')) + kv('เลขที่เอกสาร', esc(l.docNo || '—')) + kv('วันที่', esc(fmtDate(l.date))) + kv('คืนแล้ว', n0(l.returned) + ' / ' + n0(l.total)) +
        kv('สต็อก', l.location === 'Track Only' ? 'ไม่กระทบสต็อก' : esc(locName(l.location))) + kv('ผู้บันทึก', esc(l.tech)) + kv('สถานะ', stTag(l.status)) + (l.notes ? kv('หมายเหตุ', esc(l.notes)) : '') + '</div>' +
        '<div class="tbl-wrap mt"><table class="tbl"><thead><tr><th class="fit">วันที่คืน</th><th class="num">จำนวน</th><th class="fit">ผู้บันทึก</th><th>หมายเหตุ</th></tr></thead><tbody>' +
        (l.history.map(function (h) { return '<tr><td class="fit">' + esc(fmtDate(h.date)) + '</td><td class="num">' + n0(h.qty) + '</td><td class="fit">' + esc(h.returnedBy) + '</td><td>' + esc(h.notes) + '</td></tr>'; }).join('') || '<tr><td colspan="4">' + emptyHtml('ยังไม่มีการคืน') + '</td></tr>') + '</tbody></table></div>' +
        (l.remaining > 0 ? '<div class="sub-card mt"><div class="sub-h">' + ic('undo', 'sm') + 'บันทึกการคืน (ค้าง ' + n0(l.remaining) + ')</div><div class="form-grid c3">' + fld('lr-date', 'วันที่', today(), 'date', true) + fld('lr-qty', 'จำนวน', l.remaining, 'number', true, ' min="1" max="' + l.remaining + '"') + staffSelect('lr-user') + area('lr-notes', 'หมายเหตุ', '') + '</div></div>' : ''),
      footer: '<button class="btn danger" data-del>' + ic('trash', 'sm') + 'ลบ</button><span class="spacer"></span><button class="btn" data-edit>' + ic('edit', 'sm') + 'แก้ไข</button>' + (l.remaining > 0 ? '<button class="btn primary" data-ret>' + ic('check', 'sm') + 'บันทึกการคืน</button>' : ''),
      onMount: function (el, m) {
        $('[data-edit]', el).onclick = function () { m.close(); loanForm(l); };
        $('[data-del]', el).onclick = function () { askPasscode('ลบรายการยืมนี้' + (l.remaining > 0 && l.location !== 'Track Only' ? ' (ยอดค้าง ' + l.remaining + ' จะย้อนกลับ)' : '')).then(function (pc) { if (pc) act('deleteLoan', { id: l.id, passcode: pc, user: S.user }).then(function (r) { if (r) m.close(); }); }); };
        if ($('[data-ret]', el)) $('[data-ret]', el).onclick = function () {
          var u = needUser(el, 'lr-user'); if (!u) return;
          act('returnLoan', { id: l.id, user: u, date: val(el, 'lr-date'), qty: val(el, 'lr-qty'), notes: val(el, 'lr-notes') }).then(function (r) { if (r) m.close(); });
        };
      }
    });
  }

  /* =====================================================================
   * ครุภัณฑ์ (Assets)
   * ===================================================================== */
  function pAssets(v) {
    var f = S.f.assets || (S.f.assets = { tab: 'active', q: '', room: '', cat: '', st: '' });
    var A = S.X.assets;
    var act2 = A.filter(function (a) { return a.active; });
    var cnt = function (s) { return act2.filter(function (a) { return a.status === s; }).length; };
    var dueN = act2.filter(function (a) { return a.due; }).length;
    v.innerHTML = '<div class="tabs"><button data-tab="active" class="' + (f.tab === 'active' ? 'active' : '') + '">' + ic('monitor', 'sm') + 'ใช้งาน (' + act2.length + ')</button><button data-tab="archive" class="' + (f.tab === 'archive' ? 'active' : '') + '">' + ic('archive', 'sm') + 'ชำรุด / จำหน่าย (' + (A.length - act2.length) + ')</button></div>' +
      (f.tab === 'active' ? '<div class="grid g4 kpis">' + kpiCard('Active', 'ใช้งาน', cnt('Active'), 'check', f.st === 'Active') + kpiCard('Under Repair', 'ส่งซ่อม', cnt('Under Repair'), 'wrench', f.st === 'Under Repair') + kpiCard('Standby', 'สำรอง', cnt('Standby'), 'layers', f.st === 'Standby') + kpiCard('__due__', 'ถึงกำหนดตรวจ', dueN, 'calendar', f.st === '__due__', dueN > 0) + '</div>' : '') +
      '<div class="toolbar mt as-bar"><div class="frow">' + searchBox('as-q', f.q, 'ค้นหา ชื่อ / เลขครุภัณฑ์ / S/N') + '<button class="icon-btn" id="as-scan" title="สแกน QR / barcode">' + ic('scan') + '</button></div>' +
      '<div class="drow"><select id="as-room">' + options(uniq(A.map(function (a) { return a.room; })), f.room, 'ทุกห้อง') + '</select>' +
      '<select id="as-cat">' + options(ASSET_CATS, f.cat, 'ทุกประเภท') + '</select>' +
      '<button class="icon-btn" id="as-reset" title="ล้างตัวกรอง">' + ic('refresh') + '</button><button class="icon-btn" id="as-csv" title="CSV">' + ic('download') + '</button><button class="icon-btn hm" id="as-print" title="พิมพ์">' + ic('print') + '</button>' +
      '<button class="icon-btn add" id="as-add" title="เพิ่มครุภัณฑ์">' + ic('plus') + '</button></div></div><div class="tbl-wrap"><table class="tbl" id="as-t"></table></div><div class="small muted" style="margin-top:8px" id="as-n"></div>';
    var filtered = function () {
      var q = f.q.toLowerCase();
      return A.filter(function (a) {
        if ((f.tab === 'active') !== a.active) return false;
        if (f.room && a.room !== f.room) return false;
        if (f.cat && a.category !== f.cat) return false;
        if (f.tab === 'active' && f.st === '__due__' && !a.due) return false;
        if (f.tab === 'active' && f.st && f.st !== '__due__' && a.status !== f.st) return false;
        return !q || (a.name + ' ' + a.code + ' ' + a.serial + ' ' + a.id + ' ' + a.room).toLowerCase().indexOf(q) >= 0;
      });
    };
    var draw = function () {
      var list = filtered();
      $('#as-t').innerHTML = '<thead><tr><th class="fit"></th><th class="name">ครุภัณฑ์</th><th class="hm">ห้อง</th><th class="fit">สถานะ</th><th class="fit hm">' + (f.tab === 'active' ? 'ตรวจครั้งถัดไป' : 'วันที่ชำรุด') + '</th></tr></thead><tbody>' +
        (list.map(function (a) {
          return '<tr class="click" data-id="' + esc(a.id) + '"><td class="fit">' + (a.photo ? '<img class="thumb" ' + fattr(a.photo, 'src') + ' alt="" loading="lazy" onerror="this.style.visibility=\'hidden\'">' : '<span class="thumb ph">' + ic('monitor', 'sm') + '</span>') + '</td>' +
            '<td class="name">' + esc(a.name) + '<div class="small muted">' + esc(a.code || a.id) + (a.serial ? ' · S/N ' + esc(a.serial) : '') + '</div></td><td class="hm">' + esc(a.room) + '</td><td class="fit">' + stTag(a.status) + (a.due ? ' <span class="tag amber">ถึงกำหนด</span>' : '') + '</td>' +
            '<td class="fit hm">' + esc(fmtDate(f.tab === 'active' ? a.nextDue : (a.damage && a.damage.damageDate))) + '</td></tr>';
        }).join('') || '<tr><td colspan="5">' + emptyHtml('ไม่พบครุภัณฑ์', 'monitor') + '</td></tr>') + '</tbody>';
      $('#as-n').textContent = list.length + ' รายการ';
      $$('tr[data-id]', $('#as-t')).forEach(function (r) { r.onclick = function () { openAsset(r.dataset.id); }; });
    };
    $$('[data-tab]', v).forEach(function (b) { b.onclick = function () { f.tab = b.dataset.tab; f.st = ''; pAssets(v); }; });
    $$('[data-kpi]', v).forEach(function (k) { k.onclick = function () { f.st = f.st === k.dataset.kpi ? '' : k.dataset.kpi; pAssets(v); }; });
    $('#as-q').oninput = debounce(function (e) { f.q = e.target.value; draw(); }, 200);
    $('#as-room').onchange = function (e) { f.room = e.target.value; draw(); };
    $('#as-cat').onchange = function (e) { f.cat = e.target.value; draw(); };
    $('#as-reset').onclick = function () { f.q = f.room = f.cat = f.st = ''; pAssets(v); };
    $('#as-add').onclick = function () { assetForm(null); };
    $('#as-scan').onclick = openScanner;
    var exp = function () {
      return { head: ['Asset ID', 'เลขครุภัณฑ์', 'S/N', 'ชื่อ', 'ประเภท', 'ห้อง', 'สถานะ', 'วันที่ได้มา', 'หมดประกัน', 'ตรวจครั้งถัดไป', 'หมายเหตุ'], rows: filtered().map(function (a) { return [a.id, a.code, a.serial, a.name, assetCatName(a.category), a.room, ST[a.status] || a.status, a.acquired, a.warranty, a.nextDue, a.notes]; }) };
    };
    $('#as-csv').onclick = function () { var d = exp(); downloadCSV('INR_assets', [d.head].concat(d.rows)); };
    $('#as-print').onclick = function () { var d = exp(); printHtml('ทะเบียนครุภัณฑ์ INR', tableHtml(d.head, d.rows)); };
    draw();
  }
  function photoInput(id, cur) {
    return '<div class="full photo-in"><span class="f-label">รูปภาพ</span><div class="row"><span class="thumb lg" id="' + id + '-pv">' + (cur ? '<img ' + fattr(cur, 'src') + ' alt="">' : ic('camera')) + '</span>' +
      '<label class="btn">' + ic('camera', 'sm') + 'ถ่าย / เลือกรูป<input type="file" accept="image/*" capture="environment" id="' + id + '" hidden></label>' + (cur ? '<label class="chip"><input type="checkbox" id="' + id + '-rm">ลบรูป</label>' : '') + '</div></div>';
  }
  function bindPhoto(el, id, holder) {
    var inp = $('#' + id, el); if (!inp) return;
    inp.onchange = function () { readFile(inp, 1000).then(function (d) { holder.data = d; if (d) $('#' + id + '-pv', el).innerHTML = '<img src="' + d + '" alt="">'; }); };
  }
  function assetForm(a) {
    var isNew = !a;
    a = a || { id: '', code: '', serial: '', name: '', category: 'Medical Device', room: '', status: 'Active', acquired: '', warranty: '', notes: '', photo: '' };
    var ph = { data: '' };
    var m = openModal({
      title: isNew ? 'เพิ่มครุภัณฑ์' : 'แก้ไขครุภัณฑ์',
      body: '<div class="form-grid">' + fld('af-name', 'ชื่อครุภัณฑ์', a.name, 'text', true) + fld('af-code', 'เลขครุภัณฑ์ รพ.', a.code, 'text', true) + fld('af-serial', 'Serial No.', a.serial) +
        sel('af-cat', 'ประเภท', ASSET_CATS, a.category) + fld('af-room', 'ห้อง', a.room, 'text', true, ' list="dl-room"') +
        (a.active === false ? '' : sel('af-st', 'สถานะ', ['Active', 'Under Repair', 'Standby'].map(function (s) { return { v: s, l: ST[s] }; }), a.status)) +
        fld('af-acq', 'วันที่ได้มา', a.acquired, 'date') + fld('af-war', 'หมดประกัน', a.warranty, 'date') + photoInput('af-photo', a.photo) + area('af-notes', 'หมายเหตุ', a.notes) + '</div>' +
        '<datalist id="dl-room">' + uniq(S.X.assets.map(function (x) { return x.room; })).map(function (r) { return '<option value="' + esc(r) + '">'; }).join('') + '</datalist>',
      footer: '<button class="btn" data-c>ยกเลิก</button><button class="btn primary" data-s>บันทึก</button>',
      onMount: function (el, m) {
        bindPhoto(el, 'af-photo', ph);
        $('[data-c]', el).onclick = function () { m.close(); };
        $('[data-s]', el).onclick = function () {
          var rm = $('#af-photo-rm', el);
          act('saveAsset', { id: a.id, name: val(el, 'af-name'), code: val(el, 'af-code'), serial: val(el, 'af-serial'), category: val(el, 'af-cat'), room: val(el, 'af-room'), status: val(el, 'af-st') || a.status, acquired: val(el, 'af-acq'), warranty: val(el, 'af-war'), notes: val(el, 'af-notes'), photo: ph.data, removePhoto: !!(rm && rm.checked) })
            .then(function (r) { if (r) { m.close(); if (isNew && r.assetId) openAsset(r.assetId); } });
        };
      }
    });
  }
  function openAsset(id) {
    var a = S.X.assets.filter(function (x) { return x.id === id; })[0];
    if (!a) { toast('ไม่พบครุภัณฑ์ ' + id, 'err'); return; }
    var kv = function (k, v2) { return '<div><div class="k">' + k + '</div><div class="v">' + (v2 || '—') + '</div></div>'; };
    var dmg = a.damage;
    var file = { data: '' };
    var m = openModal({
      title: esc(a.name), size: 'wide', noFocus: true,
      body: (dmg ? '<div class="banner red">' + ic('alert', 'sm') + '<span>' + esc(ST[a.status]) + ' ' + esc(fmtDate(dmg.damageDate)) + ' · ' + esc(dmg.cause) + (dmg.memoNo ? ' · บันทึก ' + esc(dmg.memoNo) : '') + '</span></div>' : '') +
        '<div class="asset-head">' + (a.photo ? '<a ' + fattr(a.photo, 'href') + ' target="_blank" rel="noopener"><img class="asset-photo" ' + fattr(a.photo, 'src') + ' alt=""></a>' : '') +
        '<div class="kv" style="flex:1">' + kv('รหัส', esc(a.id)) + kv('เลขครุภัณฑ์', esc(a.code)) + kv('S/N', esc(a.serial)) + kv('ประเภท', esc(assetCatName(a.category))) + kv('ห้อง', esc(a.room)) + kv('สถานะ', stTag(a.status) + (a.due ? ' <span class="tag amber">ถึงกำหนด</span>' : '')) +
        kv('วันที่ได้มา', esc(fmtDate(a.acquired))) + kv('หมดประกัน', esc(fmtDate(a.warranty)) + (a.warranty ? (a.warrantyOk ? ' <span class="tag g">ในประกัน</span>' : ' <span class="tag">หมดแล้ว</span>') : '')) + (a.notes ? kv('หมายเหตุ', esc(a.notes)) : '') + '</div></div>' +
        (dmg && dmg.photoUrl ? '<div class="mt"><img class="asset-photo" ' + fattr(dmg.photoUrl, 'src') + ' alt=""></div>' : '') +
        '<div class="row mt"><b>ประวัติบำรุงรักษา / สอบเทียบ</b><span class="spacer"></span>' + (a.active ? '<button class="btn sm" id="am-toggle">' + ic('plus', 'sm') + 'บันทึก</button>' : '') + '</div>' +
        '<div class="sub-card mt hidden" id="am-form"><div class="form-grid c3">' + fld('am-date', 'วันที่', today(), 'date', true) + sel('am-type', 'ประเภท', MAINT_TYPES, MAINT_TYPES[0], true) + fld('am-prov', 'ผู้ให้บริการ', '') +
        sel('am-res', 'ผล', MAINT_RESULTS, 'Passed') + fld('am-next', 'ครั้งถัดไป', '', 'date') + sel('am-st', 'เปลี่ยนสถานะเป็น', ['Active', 'Under Repair', 'Standby'].map(function (s) { return { v: s, l: ST[s] }; }), '', false, 'ไม่เปลี่ยน') +
        staffSelect('am-user') + '<label class="f"><span>ไฟล์แนบ (รูป / PDF)</span><input type="file" id="am-file" accept="image/*,application/pdf"></label>' + area('am-notes', 'หมายเหตุ', '', false) + '</div><div class="row mt"><span class="spacer"></span><button class="btn primary" id="am-save">' + ic('check', 'sm') + 'บันทึก</button></div></div>' +
        '<div class="tbl-wrap mt"><table class="tbl"><thead><tr><th class="fit">วันที่</th><th>ประเภท</th><th class="fit">ผล</th><th class="fit hm">ครั้งถัดไป</th><th class="hm">ผู้ให้บริการ / หมายเหตุ</th><th class="fit"></th></tr></thead><tbody>' +
        (a.maint.map(function (x) {
          return '<tr><td class="fit">' + esc(fmtDate(x.date)) + '</td><td>' + esc(x.type) + '</td><td class="fit"><span class="tag ' + (x.result === 'Passed' ? 'g' : x.result ? 'amber' : '') + '">' + esc(resultName(x.result) || '—') + '</span></td><td class="fit hm">' + esc(fmtDate(x.nextDueDate)) + '</td><td class="hm small">' + esc([x.provider, x.notes].filter(Boolean).join(' · ')) + '</td>' +
            '<td class="fit nowrap">' + (x.attachment && x.attachment.viewUrl ? '<a class="icon-btn" ' + fattr(x.attachment.viewUrl, 'href') + ' target="_blank" rel="noopener" title="ไฟล์แนบ">' + ic('paperclip', 'sm') + '</a>' : '') + '<button class="icon-btn danger" data-mdel="' + esc(x.logId) + '" title="ลบ">' + ic('trash', 'sm') + '</button></td></tr>';
        }).join('') || '<tr><td colspan="6">' + emptyHtml('ยังไม่มีประวัติ', 'wrench') + '</td></tr>') + '</tbody></table></div>',
      footer: '<button class="btn danger" data-del>' + ic('trash', 'sm') + 'ลบ</button>' + (a.active ? '<button class="btn" data-dmg>' + ic('alert', 'sm') + 'แจ้งชำรุด / จำหน่าย</button>' : '<button class="btn" data-restore>' + ic('undo', 'sm') + 'กลับมาใช้งาน</button>') +
        '<span class="spacer"></span><button class="btn" data-qr>' + ic('qr', 'sm') + 'QR</button><button class="btn primary" data-edit>' + ic('edit', 'sm') + 'แก้ไข</button>',
      onMount: function (el, m) {
        if ($('#am-toggle', el)) $('#am-toggle', el).onclick = function () { $('#am-form', el).classList.toggle('hidden'); };
        if ($('#am-file', el)) $('#am-file', el).onchange = function () { readFile($('#am-file', el), 1400).then(function (d) { file.data = d; }); };
        if ($('#am-save', el)) $('#am-save', el).onclick = function () {
          act('addMaint', { assetId: a.id, date: val(el, 'am-date'), type: val(el, 'am-type'), provider: val(el, 'am-prov'), result: val(el, 'am-res'), nextDue: val(el, 'am-next'), newStatus: val(el, 'am-st'), notes: val(el, 'am-notes'), user: val(el, 'am-user'), file: file.data })
            .then(function (r) { if (r) { m.close(); openAsset(a.id); } });
        };
        $$('[data-mdel]', el).forEach(function (b) { b.onclick = function () { askPasscode('ลบประวัตินี้').then(function (pc) { if (pc) act('deleteMaint', { assetId: a.id, logId: b.dataset.mdel, passcode: pc }).then(function (r) { if (r) { m.close(); openAsset(a.id); } }); }); }; });
        $('[data-edit]', el).onclick = function () { m.close(); assetForm(a); };
        $('[data-qr]', el).onclick = function () { openQr(a); };
        $('[data-del]', el).onclick = function () { askPasscode('ลบ ' + a.name).then(function (pc) { if (pc) act('deleteAsset', { assetId: a.id, passcode: pc }).then(function (r) { if (r) m.close(); }); }); };
        if ($('[data-dmg]', el)) $('[data-dmg]', el).onclick = function () { m.close(); damageForm(a); };
        if ($('[data-restore]', el)) $('[data-restore]', el).onclick = function () { askPasscode('นำ ' + a.name + ' กลับมาใช้งาน').then(function (pc) { if (pc) act('restoreAsset', { assetId: a.id, passcode: pc }).then(function (r) { if (r) m.close(); }); }); };
      }
    });
  }
  function damageForm(a) {
    var ph = { data: '' };
    var m = openModal({
      title: 'แจ้งชำรุด / จำหน่าย',
      body: '<div class="banner">' + ic('monitor', 'sm') + '<span>' + esc(a.name) + ' · ' + esc(a.code) + '</span></div><div class="form-grid">' +
        sel('dm-st', 'สถานะ', [{ v: 'Damaged', l: 'ชำรุด' }, { v: 'Condemned', l: 'จำหน่าย' }], 'Damaged', true) + fld('dm-date', 'วันที่', today(), 'date', true) +
        area('dm-cause', 'สาเหตุ', '') + fld('dm-memo', 'เลขที่บันทึก', '') + staffSelect('dm-user') + photoInput('dm-photo', '') + '</div>',
      footer: '<button class="btn" data-c>ยกเลิก</button><button class="btn danger" data-s>บันทึก</button>',
      onMount: function (el, m) {
        $('#dm-cause', el).parentNode.classList.add('req');
        bindPhoto(el, 'dm-photo', ph);
        $('[data-c]', el).onclick = function () { m.close(); };
        $('[data-s]', el).onclick = function () {
          var u = needUser(el, 'dm-user'); if (!u) return;
          if (!val(el, 'dm-cause').trim()) { toast('กรุณากรอกสาเหตุ', 'err'); return; }
          askPasscode('ยืนยันแจ้ง' + (val(el, 'dm-st') === 'Condemned' ? 'จำหน่าย' : 'ชำรุด')).then(function (pc) {
            if (pc) act('markDamaged', { assetId: a.id, passcode: pc, targetStatus: val(el, 'dm-st'), damageDate: val(el, 'dm-date'), cause: val(el, 'dm-cause'), memoNo: val(el, 'dm-memo'), user: u, photo: ph.data }).then(function (r) { if (r) m.close(); });
          });
        };
      }
    });
  }
  function qrSvg(text) {
    var g = QR.make(text), n = g.length, d = '';
    for (var r = 0; r < n; r++) for (var c = 0; c < n; c++) if (g[r][c]) d += 'M' + c + ' ' + r + 'h1v1h-1z';
    return '<svg viewBox="-2 -2 ' + (n + 4) + ' ' + (n + 4) + '" shape-rendering="crispEdges"><rect x="-2" y="-2" width="' + (n + 4) + '" height="' + (n + 4) + '" fill="#fff"/><path d="' + d + '" fill="#000"/></svg>';
  }
  function stickerHtml(a) {
    return '<div class="sticker"><div class="qr">' + qrSvg(a.id) + '</div><div class="info"><b>' + esc(a.id) + '</b><div>' + esc(a.code) + '</div><div class="nm">' + esc(a.name) + '</div>' + (a.serial ? '<div>S/N ' + esc(a.serial) + '</div>' : '') + '<div>' + esc(a.room) + '</div></div></div>';
  }
  var STICKER_CSS = '.sticker{width:75mm;height:35mm;box-sizing:border-box;padding:6mm 1.5mm 1.5mm;display:flex;gap:2mm;font-family:"Noto Sans Thai",sans-serif;font-size:7.5pt;line-height:1.25;color:#000;background:#fff;overflow:hidden}.sticker .qr{width:27mm;height:27mm;flex-shrink:0}.sticker .qr svg{width:100%;height:100%}.sticker .info{min-width:0;overflow:hidden}.sticker .info b{font-size:10pt}.sticker .nm{font-weight:600;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}';
  function openQr(a) {
    (function () {
      var html = stickerHtml(a);
      openModal({
        title: 'สติกเกอร์ QR', size: 'narrow', noFocus: true, body: '<style>' + STICKER_CSS + '</style><div class="sticker-wrap">' + html + '</div>',
        footer: '<span class="spacer"></span><button class="btn primary" data-p>' + ic('print', 'sm') + 'พิมพ์ 75×35 มม.</button>',
        onMount: function (el, m) {
          $('[data-p]', el).onclick = function () {
            var w = window.open('', '_blank'); if (!w) { toast('กรุณาอนุญาตป๊อปอัป', 'err'); return; }
            w.document.write('<!DOCTYPE html><html><head><meta charset="utf-8"><title>' + esc(a.id) + '</title><style>@page{size:75mm 35mm;margin:0}html,body{margin:0}' + STICKER_CSS + '</style></head><body>' + html + '<script>window.onload=function(){window.print()}<\/script></body></html>');
            w.document.close();
          };
        }
      });
    })();
  }
  function findAsset(code) {
    code = String(code || '').trim().toLowerCase();
    if (!code) return null;
    return S.X.assets.filter(function (a) { return [a.id, a.code, a.serial].some(function (x) { return x && x.toLowerCase() === code; }); })[0] || null;
  }
  function openScanner() {
    var scanner = null, stream = null, timer = null;
    var stop = function () {
      if (timer) { clearInterval(timer); timer = null; }
      if (stream) { stream.getTracks().forEach(function (t) { t.stop(); }); stream = null; }
      if (scanner) { try { scanner.stop().catch(function () { }); } catch (e) { } scanner = null; }
    };
    var m = openModal({
      title: 'สแกน QR ครุภัณฑ์', size: 'narrow',
      body: '<div id="qr-reader" class="qr-reader"></div><div class="row mt" style="flex-wrap:nowrap"><input id="qr-code" placeholder="หรือพิมพ์รหัส / เลขครุภัณฑ์ / S/N" style="flex:1"><button class="btn primary" id="qr-go">เปิด</button></div>',
      onClose: stop,
      onMount: function (el, m) {
        var go = function (code) { var a = findAsset(code); if (!a) { toast('ไม่พบ ' + code, 'err'); return; } m.close(); openAsset(a.id); };
        $('#qr-go', el).onclick = function () { go(val(el, 'qr-code')); };
        $('#qr-code', el).onkeydown = function (e) { if (e.key === 'Enter') go(val(el, 'qr-code')); };
        var box = $('#qr-reader', el);
        var noCam = function (msg) { box.innerHTML = emptyHtml(msg || 'เปิดกล้องไม่ได้ พิมพ์รหัสแทน', 'camera'); };
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { noCam(); return; }
        if ('BarcodeDetector' in window) {
          var det = new window.BarcodeDetector({ formats: ['qr_code'] });
          navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } }).then(function (st) {
            if (!document.body.contains(el)) { st.getTracks().forEach(function (t) { t.stop(); }); return; }
            stream = st;
            var vid = document.createElement('video'); vid.setAttribute('playsinline', ''); vid.muted = true; vid.srcObject = st; vid.style.width = '100%';
            box.innerHTML = ''; box.appendChild(vid); vid.play();
            timer = setInterval(function () { det.detect(vid).then(function (codes) { if (codes.length) { var txt = codes[0].rawValue; stop(); go(txt); } }).catch(function () { }); }, 300);
          }).catch(function () { noCam(); });
          return;
        }
        loadScript('https://unpkg.com/html5-qrcode@2.3.8/html5-qrcode.min.js').then(function () {
          if (!document.body.contains(el)) return;
          scanner = new window.Html5Qrcode('qr-reader');
          scanner.start({ facingMode: 'environment' }, { fps: 10, qrbox: 220 }, function (txt) { stop(); go(txt); }, function () { })
            .catch(function () { $('#qr-reader', el).innerHTML = emptyHtml('เปิดกล้องไม่ได้ พิมพ์รหัสแทน', 'camera'); });
        }).catch(function () { $('#qr-reader', el).innerHTML = emptyHtml('โหลดตัวสแกนไม่ได้ พิมพ์รหัสแทน', 'camera'); });
      }
    });
  }

  /* =====================================================================
   * จัดซื้อ (Procurement)
   * ===================================================================== */
  function fyOptions(cur) {
    var ys = uniq(S.X.ebs.map(function (e) { return e.fy; }).concat(S.X.cts.map(function (c) { return c.fy; })).concat(S.X.sps.map(function (s) { return s.fy; })).concat([fyNow()])).sort().reverse();
    return options([{ v: 'all', l: 'ทุกปีงบ' }].concat(ys.map(function (y) { return { v: y, l: 'ปีงบ ' + y }; })), cur);
  }
  function procFy() { if (!S.f.fy) S.f.fy = fyNow(); return S.f.fy; }
  function fyOk(fy) { var f = procFy(); return f === 'all' || String(fy) === f; }
  function procToolbar(prefix, q, ph, addLabel) {
    return '<div class="toolbar fy-bar"><div class="frow"><select class="fy-sel" id="' + prefix + '-fy">' + fyOptions(procFy()) + '</select>' + searchBox(prefix + '-q', q, ph) + '</div><span class="spacer"></span>' +
      '<button class="icon-btn" id="' + prefix + '-csv" title="CSV">' + ic('download') + '</button>' + (addLabel ? '<button class="btn primary" id="' + prefix + '-add">' + ic('plus', 'sm') + addLabel + '</button>' : '') + '</div>';
  }
  function bindProcToolbar(v, prefix, fstate, redraw, rerender) {
    $('#' + prefix + '-q').oninput = debounce(function (e) { fstate.q = e.target.value; redraw(); }, 200);
    $('#' + prefix + '-fy').onchange = function (e) { S.f.fy = e.target.value; rerender(); };
  }
  function catalog() {
    var o = S.M.groups.filter(function (g) { return g.members.length; }).map(function (g) { return { key: 'G:' + g.groupId, name: g.name, hoId: g.hoId, price: g.buy, company: g.members[0].company }; });
    S.M.items.forEach(function (i) { if (!i.groupId && !i.free) o.push({ key: 'I:' + i.itemId, name: i.name, hoId: i.hoId, price: i.buy, company: i.company }); });
    return o.sort(function (a, b) { return a.name.localeCompare(b.name); });
  }
  function catalogPick(id) { return combo(id, function () { return catalog().map(function (c) { return { v: c.key, l: c.name, s: c.hoId, k: c.company }; }); }, '', 'พิมพ์เพื่อเลือกจากคลัง (เติมข้อมูลให้)'); }
  function bindCatalog(el, id, map) {
    $('#' + id, el).addEventListener('change', function () {
      var c = catalog().filter(function (x) { return x.key === val(el, id); })[0]; if (!c) return;
      $('#' + map.name, el).value = c.name; $('#' + map.hoId, el).value = c.hoId || ''; $('#' + map.price, el).value = c.price || ''; if (map.company) $('#' + map.company, el).value = c.company || '';
      $('#' + map.price, el).dispatchEvent(new Event('input'));
    });
  }
  function procKpis(list) { return '<div class="grid g3 kpis">' + list.map(function (k) { return kpiCard('', k[0], k[1], k[2]); }).join('') + '</div>'; }
  function progress(done, total) { return '<div class="prog"><span style="width:' + Math.min(100, total ? done / total * 100 : 0) + '%"></span></div><span class="small">' + n0(done) + ' / ' + n0(total) + '</span>'; }
  function procFooter(kind, rec, extra) {
    var canCancel = rec.status !== 'Cancelled' && rec.status !== 'Completed';
    return '<button class="btn danger" data-pdel>' + ic('trash', 'sm') + 'ลบ</button>' + (canCancel ? '<button class="btn" data-pcan>' + ic('x', 'sm') + 'ยกเลิก</button>' : '') + '<span class="spacer"></span>' + (extra || '') + (rec.status !== 'Cancelled' && !(kind === 'receiving' && rec.status === 'Completed') ? '<button class="btn primary" data-pedit>' + ic('edit', 'sm') + 'แก้ไข</button>' : '');
  }
  function bindProcFooter(el, m, kind, rec, edit) {
    if ($('[data-pedit]', el)) $('[data-pedit]', el).onclick = function () { m.close(); edit(rec); };
    if ($('[data-pcan]', el)) $('[data-pcan]', el).onclick = function () { confirmBox('ยกเลิกรายการนี้?', 'ยกเลิกรายการ', true).then(function (y) { if (y) act('cancelProc', { kind: kind, id: rec.id }).then(function (r) { if (r) m.close(); }); }); };
    $('[data-pdel]', el).onclick = function () { askPasscode('ลบรายการนี้').then(function (pc) { if (pc) act('deleteProc', { kind: kind, id: rec.id, passcode: pc }).then(function (r) { if (r) m.close(); }); }); };
  }
  var kvp = function (k, v2) { return '<div><div class="k">' + k + '</div><div class="v">' + (v2 === '' || v2 === undefined || v2 === null ? '—' : v2) + '</div></div>'; };

  /* ----- แผน & สัญญา ----- */
  function pPlan(v) {
    var sub = S.sub.plan || (S.sub.plan = 'ebidding');
    var f = S.f.plan || (S.f.plan = { q: '' });
    var ebs = S.X.ebs.filter(function (e) { return fyOk(e.fy); }), cts = S.X.cts.filter(function (c) { return fyOk(c.fy); });
    var live = ebs.filter(function (e) { return e.status !== 'Cancelled'; });
    v.innerHTML = tabsHtml('plan', [['ebidding', 'แผน E-Bidding', 'list'], ['contract', 'สัญญา', 'file']]) +
      procKpis([['แผนจัดซื้อ', live.length, 'list'], ['มูลค่าแผน (บาท)', money(live.reduce(function (a, e) { return a + e.price * e.qty; }, 0)), 'chart'], ['สัญญาที่ดำเนินการ', cts.filter(function (c) { return c.status === 'In Progress'; }).length, 'file']]) +
      '<div class="mt">' + procToolbar('pl', f.q, 'ค้นหา รายการ / บริษัท / เลขที่', sub === 'ebidding' ? 'เพิ่มแผน' : 'เพิ่มสัญญา') + '</div><div class="tbl-wrap"><table class="tbl" id="pl-t"></table></div>';
    bindTabs(v, 'plan');
    var rows = function () {
      var q = f.q.toLowerCase();
      return (sub === 'ebidding' ? ebs : cts).filter(function (x) { return !q || [x.name, x.hoId, x.company, x.no, x.remarks].join(' ').toLowerCase().indexOf(q) >= 0; });
    };
    var draw = function () {
      var list = rows(), t = $('#pl-t');
      if (sub === 'ebidding') {
        t.innerHTML = '<thead><tr><th class="fit">ปีงบ</th><th class="name">รายการ</th><th class="hm">บริษัท</th><th class="num hm">ราคา</th><th class="num">แผน</th><th class="num hm">มูลค่า</th><th class="fit">สถานะ</th></tr></thead><tbody>' +
          (list.map(function (e) { return '<tr class="click" data-id="' + esc(e.id) + '"><td class="fit">' + esc(e.fy) + '</td><td class="name">' + esc(e.name) + (e.hoId ? '<div class="small muted">' + esc(e.hoId) + '</div>' : '') + '</td><td class="hm">' + esc(e.company) + '</td><td class="num hm">' + money(e.price) + '</td><td class="num">' + n0(e.qty) + '</td><td class="num hm">' + money(e.price * e.qty) + '</td><td class="fit">' + stTag(e.status) + '</td></tr>'; }).join('') || '<tr><td colspan="7">' + emptyHtml('ไม่มีแผน', 'list') + '</td></tr>') + '</tbody>';
        $$('tr[data-id]', t).forEach(function (r) { r.onclick = function () { openEB(r.dataset.id); }; });
      } else {
        t.innerHTML = '<thead><tr><th class="fit hm">เลขที่สัญญา</th><th class="name">รายการ</th><th class="hm">บริษัท</th><th class="fit">สั่งแล้ว</th><th class="fit hm">สิ้นสุด</th><th class="fit">สถานะ</th></tr></thead><tbody>' +
          (list.map(function (c) { return '<tr class="click" data-id="' + esc(c.id) + '"><td class="fit hm">' + esc(c.no) + '</td><td class="name">' + esc(c.name) + '<div class="small muted sm-only">' + esc(c.no) + ' · ' + esc(fmtDate(c.end)) + '</div></td><td class="hm">' + esc(c.company) + '</td><td class="fit">' + progress(c.ordered, c.qty) + '</td><td class="fit hm">' + esc(fmtDate(c.end)) + expiryTag(c) + '</td><td class="fit">' + stTag(c.status) + '</td></tr>'; }).join('') || '<tr><td colspan="6">' + emptyHtml('ไม่มีสัญญา', 'file') + '</td></tr>') + '</tbody>';
        $$('tr[data-id]', t).forEach(function (r) { r.onclick = function () { openCT(r.dataset.id); }; });
      }
    };
    bindProcToolbar(v, 'pl', f, draw, function () { pPlan(v); });
    $('#pl-add').onclick = function () { if (sub === 'ebidding') ebForm(null); else ctForm(null); };
    $('#pl-csv').onclick = function () {
      if (sub === 'ebidding') downloadCSV('INR_ebidding', [['E-Bidding ID', 'ปีงบ', 'HO Item ID', 'รายการ', 'ราคา', 'แผน', 'มูลค่า', 'บริษัท', 'สถานะ', 'หมายเหตุ']].concat(rows().map(function (e) { return [e.id, e.fy, e.hoId, e.name, e.price, e.qty, e.price * e.qty, e.company, ST[e.status], e.remarks]; })));
      else downloadCSV('INR_contracts', [['Contract ID', 'เลขที่สัญญา', 'ปีงบ', 'รายการ', 'บริษัท', 'ราคา', 'จำนวนตามสัญญา', 'สั่งแล้ว', 'คงเหลือ', 'เริ่ม', 'สิ้นสุด', 'สถานะ']].concat(rows().map(function (c) { return [c.id, c.no, c.fy, c.name, c.company, c.price, c.qty, c.ordered, c.remaining, c.start, c.end, ST[c.status]]; })));
    };
    draw();
  }
  function expiryTag(c) {
    if (c.status !== 'In Progress' || c.daysLeft === null) return '';
    if (c.daysLeft < 0) return ' <span class="tag red">หมดอายุ</span>';
    if (c.daysLeft <= 60) return ' <span class="tag amber">' + c.daysLeft + ' วัน</span>';
    return '';
  }
  function openEB(id) {
    var e = S.X.ebById[id]; if (!e) return;
    var m = openModal({
      title: 'แผน E-Bidding', size: 'wide', noFocus: true,
      body: '<div class="kv">' + kvp('รายการ', esc(e.name)) + kvp('HO Item ID', esc(e.hoId)) + kvp('ปีงบ', esc(e.fy)) + kvp('สถานะ', stTag(e.status)) + kvp('ราคา', money(e.price)) + kvp('แผน', n0(e.qty)) + kvp('มูลค่า', money(e.price * e.qty)) + kvp('บริษัท', esc(e.company)) + (e.remarks ? kvp('หมายเหตุ', esc(e.remarks)) : '') + '</div>' +
        '<div class="mt"><b>สัญญา</b></div><div class="tbl-wrap mt"><table class="tbl"><thead><tr><th class="fit">เลขที่</th><th class="num">จำนวน</th><th class="fit">สั่งแล้ว</th><th class="fit">สถานะ</th></tr></thead><tbody>' +
        (e.allContracts.map(function (c) { return '<tr class="click" data-ct="' + esc(c.id) + '"><td class="fit">' + esc(c.no) + '</td><td class="num">' + n0(c.qty) + '</td><td class="fit">' + progress(c.ordered, c.qty) + '</td><td class="fit">' + stTag(c.status) + '</td></tr>'; }).join('') || '<tr><td colspan="4">' + emptyHtml('ยังไม่มีสัญญา', 'file') + '</td></tr>') + '</tbody></table></div>',
      footer: procFooter('ebidding', e, e.status !== 'Cancelled' ? '<button class="btn" data-newct>' + ic('plus', 'sm') + 'สร้างสัญญา</button>' : ''),
      onMount: function (el, m) {
        bindProcFooter(el, m, 'ebidding', e, ebForm);
        if ($('[data-newct]', el)) $('[data-newct]', el).onclick = function () { m.close(); ctForm(null, e.id); };
        $$('[data-ct]', el).forEach(function (r) { r.onclick = function () { m.close(); openCT(r.dataset.ct); }; });
      }
    });
  }
  function ebForm(e) {
    e = e || { id: '', fy: fyNow(), hoId: '', name: '', price: '', qty: '', company: '', manual: 'Planned', remarks: '' };
    var m = openModal({
      title: e.id ? 'แก้ไขแผน E-Bidding' : 'เพิ่มแผน E-Bidding',
      body: '<div class="form-grid"><div class="f full"><span>เลือกจากคลัง</span>' + catalogPick('eb-cat') + '</div>' + fld('eb-name', 'รายการ', e.name, 'text', true) + fld('eb-ho', 'HO Item ID', e.hoId) +
        fld('eb-fy', 'ปีงบประมาณ (พ.ศ.)', e.fy, 'number', true) + fld('eb-price', 'ราคาต่อหน่วย', e.price, 'number') + fld('eb-qty', 'จำนวนตามแผน', e.qty, 'number', true) + fld('eb-co', 'บริษัท', e.company, 'text', false, ' list="dl-co4"') +
        sel('eb-st', 'สถานะ', ['Planned', 'In Progress', 'Cancelled'].map(function (s) { return { v: s, l: ST[s] }; }), e.manual) + '<div class="f"><span>มูลค่ารวม</span><div class="v big" id="eb-total">0</div></div>' + area('eb-rem', 'หมายเหตุ', e.remarks) + '</div>' + companyList('dl-co4'),
      footer: '<button class="btn" data-c>ยกเลิก</button><button class="btn primary" data-s>บันทึก</button>',
      onMount: function (el, m) {
        bindPick(el); bindCatalog(el, 'eb-cat', { name: 'eb-name', hoId: 'eb-ho', price: 'eb-price', company: 'eb-co' });
        var calc = function () { $('#eb-total', el).textContent = money(Number(val(el, 'eb-price')) * Number(val(el, 'eb-qty'))); };
        $('#eb-price', el).oninput = calc; $('#eb-qty', el).oninput = calc; calc();
        $('[data-c]', el).onclick = function () { m.close(); };
        $('[data-s]', el).onclick = function () { act('saveEBidding', { id: e.id, fy: val(el, 'eb-fy'), name: val(el, 'eb-name'), hoId: val(el, 'eb-ho'), price: val(el, 'eb-price'), qty: val(el, 'eb-qty'), company: val(el, 'eb-co'), status: val(el, 'eb-st'), remarks: val(el, 'eb-rem') }).then(function (r) { if (r) m.close(); }); };
      }
    });
  }
  function openCT(id) {
    var c = S.X.ctById[id]; if (!c) return;
    var m = openModal({
      title: 'สัญญา ' + esc(c.no), size: 'wide', noFocus: true,
      body: '<div class="kv">' + kvp('รายการ', esc(c.name)) + kvp('บริษัท', esc(c.company)) + kvp('ปีงบ', esc(c.fy)) + kvp('สถานะ', stTag(c.status)) + kvp('ระยะสัญญา', esc(fmtDate(c.start)) + ' – ' + esc(fmtDate(c.end)) + expiryTag(c)) +
        kvp('ราคา', money(c.price)) + kvp('ตามสัญญา', n0(c.qty)) + kvp('คงเหลือ', '<span class="' + (c.remaining < 0 ? 'neg' : '') + '">' + n0(c.remaining) + '</span>') + (c.remarks ? kvp('หมายเหตุ', esc(c.remarks)) : '') + '</div>' +
        '<div class="mt"><b>PO</b></div><div class="tbl-wrap mt"><table class="tbl"><thead><tr><th class="fit">วันที่</th><th class="num">จำนวน</th><th class="num hm">มูลค่า</th><th>อ้างอิง</th><th class="fit">สถานะ</th></tr></thead><tbody>' +
        (c.allPos.map(function (p) { return '<tr class="click" data-po="' + esc(p.id) + '"><td class="fit">' + esc(fmtDate(p.date)) + '</td><td class="num">' + n0(p.qty) + '</td><td class="num hm">' + money(p.qty * p.price) + '</td><td class="small">' + esc(p.remarks) + '</td><td class="fit">' + stTag(p.status) + '</td></tr>'; }).join('') || '<tr><td colspan="5">' + emptyHtml('ยังไม่มี PO', 'file') + '</td></tr>') + '</tbody></table></div>',
      footer: procFooter('contract', c, c.status === 'In Progress' ? '<button class="btn" data-newpo>' + ic('plus', 'sm') + 'ออก PO</button>' : ''),
      onMount: function (el, m) {
        bindProcFooter(el, m, 'contract', c, ctForm);
        if ($('[data-newpo]', el)) $('[data-newpo]', el).onclick = function () { m.close(); poForm(null, c.id); };
        $$('[data-po]', el).forEach(function (r) { r.onclick = function () { m.close(); openPO(r.dataset.po); }; });
      }
    });
  }
  function ctForm(c, ebId) {
    c = c || { id: '', ebId: ebId || '', no: '', start: today(), end: '', price: '', company: '', qty: '', remarks: '' };
    var ebs = S.X.ebs.filter(function (e) { return e.status !== 'Cancelled' || e.id === c.ebId; });
    var m = openModal({
      title: c.id ? 'แก้ไขสัญญา' : 'เพิ่มสัญญา',
      body: '<div class="form-grid">' + sel('ct-eb', 'แผน E-Bidding', ebs.map(function (e) { return { v: e.id, l: e.fy + ' · ' + e.name }; }), c.ebId, true, 'เลือก') + fld('ct-no', 'เลขที่สัญญา', c.no, 'text', true) +
        fld('ct-start', 'เริ่มสัญญา', c.start, 'date', true) + fld('ct-end', 'สิ้นสุดสัญญา', c.end, 'date', true) + fld('ct-price', 'ราคาต่อหน่วย', c.price, 'number') + fld('ct-qty', 'จำนวนตามสัญญา', c.qty, 'number', true) +
        fld('ct-co', 'บริษัท', c.company, 'text', false, ' list="dl-co5"') + area('ct-rem', 'หมายเหตุ', c.remarks) + '</div>' + companyList('dl-co5'),
      footer: '<button class="btn" data-c>ยกเลิก</button><button class="btn primary" data-s>บันทึก</button>',
      onMount: function (el, m) {
        var fill = function () {
          var e = S.X.ebById[val(el, 'ct-eb')]; if (!e) return;
          if (!$('#ct-price', el).value) $('#ct-price', el).value = e.price;
          if (!$('#ct-co', el).value) $('#ct-co', el).value = e.company;
          if (!$('#ct-qty', el).value) $('#ct-qty', el).value = Math.max(0, e.qty - e.awarded) || e.qty;
        };
        $('#ct-eb', el).onchange = fill; if (!c.id) fill();
        $('[data-c]', el).onclick = function () { m.close(); };
        $('[data-s]', el).onclick = function () { act('saveContract', { id: c.id, ebId: val(el, 'ct-eb'), no: val(el, 'ct-no'), start: val(el, 'ct-start'), end: val(el, 'ct-end'), price: val(el, 'ct-price'), qty: val(el, 'ct-qty'), company: val(el, 'ct-co'), remarks: val(el, 'ct-rem') }).then(function (r) { if (r) m.close(); }); };
      }
    });
  }

  /* ----- ใบสั่งซื้อ ----- */
  function pOrders(v) {
    var sub = S.sub.orders || (S.sub.orders = 'po');
    var f = S.f.orders || (S.f.orders = { q: '' });
    var pos = S.X.pos.filter(function (p) { return fyOk(p.fy); }), sps = S.X.sps.filter(function (s) { return fyOk(s.fy); });
    var all = pos.concat(sps).filter(function (x) { return x.status !== 'Cancelled'; });
    v.innerHTML = tabsHtml('orders', [['po', 'PO ตามสัญญา', 'file'], ['sp', 'ซื้อเฉพาะ', 'cart']]) +
      procKpis([['รอรับของ', all.filter(function (x) { return x.status === 'Pending PO'; }).length, 'truck'], ['รับแล้ว', all.filter(function (x) { return x.status === 'Completed'; }).length, 'check'], ['มูลค่าสั่งซื้อ (บาท)', money(all.reduce(function (a, x) { return a + x.price * x.qty; }, 0)), 'chart']]) +
      '<div class="mt">' + procToolbar('od', f.q, 'ค้นหา รายการ / บริษัท / อ้างอิง', sub === 'po' ? 'ออก PO' : 'ซื้อเฉพาะ') + '</div><div class="tbl-wrap"><table class="tbl" id="od-t"></table></div>';
    bindTabs(v, 'orders');
    var rows = function () { var q = f.q.toLowerCase(); return (sub === 'po' ? pos : sps).filter(function (x) { return !q || [x.name, x.hoId, x.company, x.remarks, x.contract && x.contract.no].join(' ').toLowerCase().indexOf(q) >= 0; }).slice().reverse(); };
    var draw = function () {
      var list = rows(), t = $('#od-t');
      if (sub === 'po') {
        t.innerHTML = '<thead><tr><th class="fit">วันที่</th><th class="name">รายการ</th><th class="fit hm">สัญญา</th><th class="num">จำนวน</th><th class="num hm">มูลค่า</th><th class="fit">สถานะ</th></tr></thead><tbody>' +
          (list.map(function (p) { return '<tr class="click" data-id="' + esc(p.id) + '"><td class="fit">' + esc(fmtDate(p.date)) + '</td><td class="name">' + esc(p.name) + (p.remarks ? '<div class="small muted">' + esc(p.remarks) + '</div>' : '') + '</td><td class="fit hm">' + esc(p.contract ? p.contract.no : '') + '</td><td class="num">' + n0(p.qty) + '</td><td class="num hm">' + money(p.qty * p.price) + '</td><td class="fit">' + stTag(p.status) + '</td></tr>'; }).join('') || '<tr><td colspan="6">' + emptyHtml('ไม่มี PO', 'file') + '</td></tr>') + '</tbody>';
        $$('tr[data-id]', t).forEach(function (r) { r.onclick = function () { openPO(r.dataset.id); }; });
      } else {
        t.innerHTML = '<thead><tr><th class="fit">วันที่</th><th class="name">รายการ</th><th class="hm">บริษัท</th><th class="num">จำนวน</th><th class="num hm">คงเหลือแผน</th><th class="fit">สถานะ</th></tr></thead><tbody>' +
          (list.map(function (s) { return '<tr class="click" data-id="' + esc(s.id) + '"><td class="fit">' + esc(fmtDate(s.date)) + '</td><td class="name">' + esc(s.name) + (s.remarks ? '<div class="small muted">' + esc(s.remarks) + '</div>' : '') + '</td><td class="hm">' + esc(s.company) + '</td><td class="num">' + n0(s.qty) + '</td><td class="num hm' + (s.remaining < 0 ? ' neg' : '') + '">' + (s.plan ? n0(s.remaining) : '—') + '</td><td class="fit">' + stTag(s.status) + '</td></tr>'; }).join('') || '<tr><td colspan="6">' + emptyHtml('ไม่มีรายการ', 'cart') + '</td></tr>') + '</tbody>';
        $$('tr[data-id]', t).forEach(function (r) { r.onclick = function () { openSP(r.dataset.id); }; });
      }
    };
    bindProcToolbar(v, 'od', f, draw, function () { pOrders(v); });
    $('#od-add').onclick = function () { if (sub === 'po') poForm(null); else spForm(null); };
    $('#od-csv').onclick = function () {
      if (sub === 'po') downloadCSV('INR_contract_po', [['PO ID', 'วันที่', 'สัญญา', 'รายการ', 'บริษัท', 'ราคา', 'จำนวน', 'มูลค่า', 'สถานะ', 'อ้างอิง']].concat(rows().map(function (p) { return [p.id, p.date, p.contract ? p.contract.no : '', p.name, p.company, p.price, p.qty, p.price * p.qty, ST[p.status], p.remarks]; })));
      else downloadCSV('INR_specific_purchase', [['SP ID', 'วันที่', 'ปีงบ', 'HO Item ID', 'รายการ', 'บริษัท', 'ราคา', 'แผนทั้งปี', 'จำนวน', 'คงเหลือแผน', 'สถานะ', 'อ้างอิง']].concat(rows().map(function (s) { return [s.id, s.date, s.fy, s.hoId, s.name, s.company, s.price, s.plan, s.qty, s.remaining, ST[s.status], s.remarks]; })));
    };
    draw();
  }
  function receiptBtn(rec) { return rec.status === 'Pending PO' && !rec.receipt ? '<button class="btn" data-recv>' + ic('truck', 'sm') + 'รับของ</button>' : (rec.receipt ? '<button class="btn" data-openrc>' + ic('truck', 'sm') + 'ใบรับของ</button>' : ''); }
  function bindReceipt(el, m, type, rec) {
    if ($('[data-recv]', el)) $('[data-recv]', el).onclick = function () { m.close(); rcForm(null, type, rec.id); };
    if ($('[data-openrc]', el)) $('[data-openrc]', el).onclick = function () { m.close(); openRC(rec.receipt.id); };
  }
  function openPO(id) {
    var p = S.X.poById[id]; if (!p) return;
    var c = p.contract || {};
    var m = openModal({
      title: 'PO ตามสัญญา', size: 'wide', noFocus: true,
      body: '<div class="kv">' + kvp('รายการ', esc(p.name)) + kvp('สัญญา', esc(c.no)) + kvp('บริษัท', esc(p.company)) + kvp('วันที่ออก', esc(fmtDate(p.date))) + kvp('ราคา', money(p.price)) + kvp('จำนวน', n0(p.qty)) + kvp('มูลค่า', money(p.price * p.qty)) + kvp('สถานะ', stTag(p.status)) + (p.remarks ? kvp('อ้างอิง', esc(p.remarks)) : '') + '</div>',
      footer: procFooter('po', p, receiptBtn(p)),
      onMount: function (el, m) { bindProcFooter(el, m, 'po', p, poForm); bindReceipt(el, m, 'Contract PO', p); }
    });
  }
  function poForm(p, ctId) {
    p = p || { id: '', ctId: ctId || '', date: today(), price: '', qty: '', remarks: '' };
    var cts = S.X.cts.filter(function (c) { return c.status === 'In Progress' || c.id === p.ctId; });
    var m = openModal({
      title: p.id ? 'แก้ไข PO' : 'ออก PO ตามสัญญา',
      body: '<div class="form-grid">' + sel('po-ct', 'สัญญา', cts.map(function (c) { return { v: c.id, l: c.no + ' · ' + c.name }; }), p.ctId, true, 'เลือก') + fld('po-date', 'วันที่ออก PO', p.date, 'date', true) +
        fld('po-price', 'ราคาต่อหน่วย', p.price, 'number') + fld('po-qty', 'จำนวน', p.qty, 'number', true) + fld('po-rem', 'เลขที่ PO / อ้างอิง', p.remarks) + '<div class="f"><span>มูลค่า</span><div class="v big" id="po-total">0</div></div></div><div id="po-info" class="mt"></div>',
      footer: '<button class="btn" data-c>ยกเลิก</button><button class="btn primary" data-s>บันทึก</button>',
      onMount: function (el, m) {
        var calc = function () {
          var c = S.X.ctById[val(el, 'po-ct')];
          $('#po-total', el).textContent = money(Number(val(el, 'po-price')) * Number(val(el, 'po-qty')));
          if (!c) { $('#po-info', el).innerHTML = ''; return; }
          var rem = c.remaining + (p.id && p.ctId === c.id && p.status !== 'Cancelled' ? p.qty : 0) - Number(val(el, 'po-qty') || 0);
          $('#po-info', el).innerHTML = '<div class="banner' + (rem < 0 ? ' red' : '') + '">' + ic(rem < 0 ? 'alert' : 'file', 'sm') + '<span>สัญญา ' + esc(c.no) + ' · คงเหลือหลัง PO นี้ ' + n0(rem) + ' / ' + n0(c.qty) + ' · สิ้นสุด ' + esc(fmtDate(c.end)) + '</span></div>';
        };
        $('#po-ct', el).onchange = function () { var c = S.X.ctById[val(el, 'po-ct')]; if (c && !p.id) $('#po-price', el).value = c.price; calc(); };
        $('#po-price', el).oninput = calc; $('#po-qty', el).oninput = calc;
        if (!p.id && p.ctId) $('#po-ct', el).onchange(); else calc();
        $('[data-c]', el).onclick = function () { m.close(); };
        $('[data-s]', el).onclick = function () {
          var c = S.X.ctById[val(el, 'po-ct')];
          var warn = [];
          if (c) {
            var rem = c.remaining + (p.id && p.ctId === c.id ? p.qty : 0) - Number(val(el, 'po-qty') || 0);
            if (rem < 0) warn.push('เกินจำนวนตามสัญญา ' + n0(-rem));
            if (c.end && val(el, 'po-date') > c.end) warn.push('วันที่ออก PO เลยวันสิ้นสุดสัญญา');
          }
          var send = function () { act('savePO', { id: p.id, ctId: val(el, 'po-ct'), date: val(el, 'po-date'), price: val(el, 'po-price'), qty: val(el, 'po-qty'), remarks: val(el, 'po-rem') }).then(function (r) { if (r) m.close(); }); };
          if (warn.length) confirmBox(warn.join('\n') + '\nบันทึกต่อ?').then(function (y) { if (y) send(); }); else send();
        };
      }
    });
  }
  function openSP(id) {
    var s = S.X.spById[id]; if (!s) return;
    var m = openModal({
      title: 'ซื้อเฉพาะ', size: 'wide', noFocus: true,
      body: '<div class="kv">' + kvp('รายการ', esc(s.name)) + kvp('HO Item ID', esc(s.hoId)) + kvp('บริษัท', esc(s.company)) + kvp('วันที่', esc(fmtDate(s.date))) + kvp('ปีงบ', esc(s.fy)) + kvp('ราคา', money(s.price)) + kvp('จำนวน', n0(s.qty)) + kvp('มูลค่า', money(s.price * s.qty)) +
        kvp('แผนทั้งปี', s.plan ? n0(s.plan) : '—') + kvp('สั่งแล้วทั้งปี', n0(s.orderedFy)) + kvp('คงเหลือแผน', s.plan ? '<span class="' + (s.remaining < 0 ? 'neg' : '') + '">' + n0(s.remaining) + '</span>' : '—') + kvp('สถานะ', stTag(s.status)) + (s.remarks ? kvp('อ้างอิง', esc(s.remarks)) : '') + '</div>',
      footer: procFooter('sp', s, receiptBtn(s)),
      onMount: function (el, m) { bindProcFooter(el, m, 'sp', s, spForm); bindReceipt(el, m, 'Specific Purchase', s); }
    });
  }
  function spForm(s) {
    s = s || { id: '', date: today(), hoId: '', name: '', price: '', company: '', plan: '', qty: '', remarks: '' };
    var m = openModal({
      title: s.id ? 'แก้ไขซื้อเฉพาะ' : 'ซื้อเฉพาะ',
      body: '<div class="form-grid"><div class="f full"><span>เลือกจากคลัง</span>' + catalogPick('sp-cat') + '</div>' + fld('sp-name', 'รายการ', s.name, 'text', true) + fld('sp-ho', 'HO Item ID', s.hoId) +
        fld('sp-date', 'วันที่ออก PO', s.date, 'date', true) + '<div class="f"><span>ปีงบ</span><div class="v big" id="sp-fy"></div></div>' + fld('sp-price', 'ราคาต่อหน่วย', s.price, 'number') + fld('sp-co', 'บริษัท', s.company, 'text', false, ' list="dl-co6"') +
        fld('sp-plan', 'แผนทั้งปี', s.plan, 'number') + fld('sp-qty', 'จำนวนที่สั่ง', s.qty, 'number', true) + fld('sp-rem', 'เลขที่ PO / อ้างอิง', s.remarks) + '<div class="f"><span>มูลค่า</span><div class="v big" id="sp-total">0</div></div></div><div id="sp-info" class="mt"></div>' + companyList('dl-co6'),
      footer: '<button class="btn" data-c>ยกเลิก</button><button class="btn primary" data-s>บันทึก</button>',
      onMount: function (el, m) {
        bindPick(el); bindCatalog(el, 'sp-cat', { name: 'sp-name', hoId: 'sp-ho', price: 'sp-price', company: 'sp-co' });
        var remain = function () {
          var fy = String(INR.fiscalYearBE(val(el, 'sp-date') || today()));
          var key = (val(el, 'sp-ho') || val(el, 'sp-name')).toLowerCase();
          var other = S.X.sps.filter(function (x) { return !x.cancelled && x.id !== s.id && x.fy === fy && (x.hoId || x.name).toLowerCase() === key; });
          if (!val(el, 'sp-plan') && other.length && other[other.length - 1].plan) $('#sp-plan', el).value = other[other.length - 1].plan;
          var plan = Number(val(el, 'sp-plan') || 0);
          return { fy: fy, plan: plan, rem: plan - other.reduce(function (a, x) { return a + x.qty; }, 0) - Number(val(el, 'sp-qty') || 0) };
        };
        var calc = function () {
          var r = remain();
          $('#sp-fy', el).textContent = r.fy;
          $('#sp-total', el).textContent = money(Number(val(el, 'sp-price')) * Number(val(el, 'sp-qty')));
          $('#sp-info', el).innerHTML = r.plan ? '<div class="banner' + (r.rem < 0 ? ' red' : '') + '">' + ic(r.rem < 0 ? 'alert' : 'cart', 'sm') + '<span>คงเหลือแผนปีงบ ' + r.fy + ' หลังสั่งครั้งนี้ ' + n0(r.rem) + ' / ' + n0(r.plan) + '</span></div>' : '';
        };
        ['sp-date', 'sp-price', 'sp-plan', 'sp-qty', 'sp-name', 'sp-ho'].forEach(function (id) { $('#' + id, el).addEventListener('input', calc); $('#' + id, el).addEventListener('change', calc); });
        calc();
        $('[data-c]', el).onclick = function () { m.close(); };
        $('[data-s]', el).onclick = function () {
          var send = function () { act('saveSP', { id: s.id, date: val(el, 'sp-date'), name: val(el, 'sp-name'), hoId: val(el, 'sp-ho'), price: val(el, 'sp-price'), company: val(el, 'sp-co'), plan: val(el, 'sp-plan'), qty: val(el, 'sp-qty'), remarks: val(el, 'sp-rem') }).then(function (r) { if (r) m.close(); }); };
          var r = remain();
          if (r.plan && r.rem < 0) confirmBox('เกินแผนทั้งปี ' + n0(-r.rem) + '\nบันทึกต่อ?').then(function (y) { if (y) send(); }); else send();
        };
      }
    });
  }

  /* ----- รับของ ----- */
  function pReceiving(v) {
    var f = S.f.recv || (S.f.recv = { q: '', st: 'Awaiting Delivery' });
    var list0 = S.X.rcs.filter(function (c) { return fyOk(c.source ? c.source.fy : INR.fiscalYearBE(c.date)); });
    v.innerHTML = procKpis([['รอส่งของ', list0.filter(function (c) { return c.status === 'Awaiting Delivery'; }).length, 'truck'], ['รับเข้าคลังแล้ว', list0.filter(function (c) { return c.status === 'Completed'; }).length, 'check'], ['ใบสั่งที่ยังไม่มีใบรับ', S.X.pos.concat(S.X.sps).filter(function (x) { return x.status === 'Pending PO' && !x.receipt && fyOk(x.fy); }).length, 'file']]) +
      '<div class="toolbar mt fy-bar"><div class="frow"><select class="fy-sel" id="rc-fy">' + fyOptions(procFy()) + '</select>' + searchBox('rc-q', f.q, 'ค้นหา รายการ / บริษัท / อ้างอิง') + '</div>' + chips('rc-st', [['Awaiting Delivery', 'รอส่งของ'], ['Completed', 'รับแล้ว'], ['', 'ทั้งหมด']], f.st) + '<span class="spacer"></span>' +
      '<button class="icon-btn" id="rc-csv" title="CSV">' + ic('download') + '</button><button class="btn primary" id="rc-add">' + ic('plus', 'sm') + 'รับของ</button></div><div class="tbl-wrap"><table class="tbl" id="rc-t"></table></div>';
    var rows = function () { var q = f.q.toLowerCase(); return list0.filter(function (c) { return (!f.st || c.status === f.st) && (!q || [c.name, c.company, c.remarks, c.hoId].join(' ').toLowerCase().indexOf(q) >= 0); }).slice().reverse(); };
    var draw = function () {
      var t = $('#rc-t');
      t.innerHTML = '<thead><tr><th class="fit">วันที่</th><th class="fit hm">ที่มา</th><th class="name">รายการ</th><th class="num">จำนวน</th><th class="hm">บริษัท</th><th class="fit">สถานะ</th></tr></thead><tbody>' +
        (rows().map(function (c) { return '<tr class="click" data-id="' + esc(c.id) + '"><td class="fit">' + esc(fmtDate(c.date)) + '</td><td class="fit hm">' + (c.srcType === 'Contract PO' ? 'PO สัญญา' : 'ซื้อเฉพาะ') + '</td><td class="name">' + esc(c.name) + (c.remarks ? '<div class="small muted">' + esc(c.remarks) + '</div>' : '') + '</td><td class="num">' + n0(c.qty) + '</td><td class="hm">' + esc(c.company) + '</td><td class="fit">' + stTag(c.status) + '</td></tr>'; }).join('') || '<tr><td colspan="6">' + emptyHtml('ไม่มีรายการ', 'truck') + '</td></tr>') + '</tbody>';
      $$('tr[data-id]', t).forEach(function (r) { r.onclick = function () { openRC(r.dataset.id); }; });
    };
    $('#rc-q').oninput = debounce(function (e) { f.q = e.target.value; draw(); }, 200);
    $('#rc-fy').onchange = function (e) { S.f.fy = e.target.value; pReceiving(v); };
    bindChips(v, 'rc-st', function (x) { f.st = x; pReceiving(v); });
    $('#rc-add').onclick = function () { rcForm(null); };
    $('#rc-csv').onclick = function () { downloadCSV('INR_receiving', [['Receiving ID', 'ที่มา', 'เลขที่ใบสั่ง', 'วันที่', 'HO Item ID', 'รายการ', 'ราคา', 'จำนวน', 'บริษัท', 'สถานะ', 'Stock-In ID', 'อ้างอิง']].concat(rows().map(function (c) { return [c.id, c.srcType, c.srcId, c.date, c.hoId, c.name, c.price, c.qty, c.company, ST[c.status], c.stockTxn, c.remarks]; }))); };
    draw();
  }
  function eligibleSources(type, keepId) {
    var list = type === 'Contract PO' ? S.X.pos : S.X.sps;
    return list.filter(function (x) { return (!x.cancelled && !x.receipt) || x.id === keepId; });
  }
  function rcForm(c, type, srcId) {
    c = c || { id: '', srcType: type || 'Contract PO', srcId: srcId || '', date: today(), qty: '', price: '', company: '', remarks: '' };
    var m = openModal({
      title: c.id ? 'แก้ไขใบรับของ' : 'รับของ',
      body: '<div class="form-grid">' + sel('rf-type', 'ที่มา', [{ v: 'Contract PO', l: 'PO ตามสัญญา' }, { v: 'Specific Purchase', l: 'ซื้อเฉพาะ' }], c.srcType, true) + '<label class="f req"><span>ใบสั่งซื้อ</span><select id="rf-src"></select></label>' +
        fld('rf-date', 'วันที่รับ', c.date, 'date', true) + fld('rf-qty', 'จำนวนตามใบส่งของ', c.qty, 'number', true) + fld('rf-price', 'ราคาต่อหน่วย', c.price, 'number') + fld('rf-co', 'บริษัท', c.company) + fld('rf-rem', 'เลขที่ใบส่งของ / Invoice', c.remarks) + '</div>',
      footer: '<button class="btn" data-c>ยกเลิก</button><button class="btn primary" data-s>บันทึก</button>',
      onMount: function (el, m) {
        var fillSrc = function (keep) {
          var t = val(el, 'rf-type');
          $('#rf-src', el).innerHTML = '<option value="">เลือก</option>' + eligibleSources(t, c.srcId).map(function (x) { return '<option value="' + esc(x.id) + '"' + (x.id === keep ? ' selected' : '') + '>' + esc(fmtDate(x.date) + ' · ' + x.name + ' × ' + x.qty + (x.remarks ? ' · ' + x.remarks : '')) + '</option>'; }).join('');
        };
        var fillVals = function () {
          var t = val(el, 'rf-type'), x = (t === 'Contract PO' ? S.X.poById : S.X.spById)[val(el, 'rf-src')];
          if (!x) return;
          $('#rf-qty', el).value = x.qty; $('#rf-price', el).value = x.price; $('#rf-co', el).value = x.company;
        };
        fillSrc(c.srcId);
        if (!c.id && c.srcId) fillVals();
        $('#rf-type', el).onchange = function () { fillSrc(''); };
        $('#rf-src', el).onchange = fillVals;
        $('[data-c]', el).onclick = function () { m.close(); };
        $('[data-s]', el).onclick = function () {
          act('saveReceiving', { id: c.id, srcType: val(el, 'rf-type'), srcId: val(el, 'rf-src'), date: val(el, 'rf-date'), qty: val(el, 'rf-qty'), price: val(el, 'rf-price'), company: val(el, 'rf-co'), remarks: val(el, 'rf-rem') })
            .then(function (r) { if (r) { m.close(); if (r.receivingId) openRC(r.receivingId); } });
        };
      }
    });
  }
  function initialAlloc(c) {
    var g = S.M.groups.filter(function (x) { return c.hoId && x.hoId === c.hoId; })[0];
    var items = g ? g.members : S.M.items.filter(function (i) { return (c.hoId && i.hoId === c.hoId) || i.name.toLowerCase() === c.name.toLowerCase(); });
    items = items.filter(function (i) { return !i.free; });
    if (!items.length) return [{ itemId: '', quantity: c.qty }];
    return items.map(function (i, k) { return { itemId: i.itemId, quantity: k === 0 ? c.qty : 0 }; });
  }
  function openRC(id) {
    var c = S.X.rcById[id]; if (!c) return;
    var locked = c.status !== 'Awaiting Delivery';
    var alloc = locked ? c.alloc.slice() : initialAlloc(c);
    var m = openModal({
      title: 'ใบรับของ', size: 'wide', noFocus: true,
      body: (c.status === 'Completed' ? '<div class="banner">' + ic('check', 'sm') + '<span>รับเข้าคลัง INR แล้ว · ' + esc(c.stockTxn) + '</span></div>' : '') +
        '<div class="kv">' + kvp('รายการ', esc(c.name)) + kvp('HO Item ID', esc(c.hoId)) + kvp('ที่มา', (c.srcType === 'Contract PO' ? 'PO สัญญา ' + esc(c.source && c.source.contract ? c.source.contract.no : '') : 'ซื้อเฉพาะ')) + kvp('วันที่', esc(fmtDate(c.date))) +
        kvp('จำนวน', n0(c.qty)) + kvp('ราคา', money(c.price)) + kvp('บริษัท', esc(c.company)) + kvp('สถานะ', stTag(c.status)) + (c.remarks ? kvp('อ้างอิง', esc(c.remarks)) : '') + '</div>' +
        '<div class="row mt"><b>แยกเข้ารายการในคลัง</b><span class="spacer"></span><span class="tag" id="rc-sum"></span></div><div id="rc-alloc" class="mt"></div>' +
        (locked ? '' : '<div class="row mt"><button class="btn sm" id="rc-addrow">' + ic('plus', 'sm') + 'เพิ่มรายการ</button><span class="spacer"></span><div style="min-width:200px">' + staffSelect('rc-user') + '</div></div>'),
      footer: (c.status === 'Completed' ? '<span class="spacer"></span>' : procFooter('receiving', c, c.status === 'Awaiting Delivery' ? '<button class="btn primary" data-done>' + ic('check', 'sm') + 'รับเข้าคลัง</button>' : '').replace('btn primary" data-pedit', 'btn" data-pedit')),
      onMount: function (el, m) {
        var draw = function () {
          var sum = alloc.reduce(function (a, x) { return a + Number(x.quantity || 0); }, 0);
          var tag = $('#rc-sum', el);
          tag.textContent = 'จัดสรร ' + n0(sum) + ' / ' + n0(c.qty);
          tag.className = 'tag ' + (Math.abs(sum - c.qty) < 1e-6 ? 'g' : 'amber');
          $('#rc-alloc', el).innerHTML = '<div class="tbl-wrap"><table class="tbl"><thead><tr><th class="name">รายการในคลัง</th><th class="fit">จำนวน</th>' + (locked ? '' : '<th class="fit"></th>') + '</tr></thead><tbody>' + alloc.map(function (a, i) {
            return locked ? '<tr><td class="name">' + esc(itemName(a.itemId)) + '</td><td class="fit num">' + n0(a.quantity) + '</td></tr>' :
              '<tr><td class="name"><select data-ai="' + i + '" style="width:100%">' + itemOptions(a.itemId) + '</select></td><td class="fit"><input type="number" min="0" data-aq="' + i + '" value="' + esc(a.quantity) + '" style="width:84px;text-align:right"></td><td class="fit"><button class="icon-btn danger" data-ar="' + i + '">' + ic('x', 'sm') + '</button></td></tr>';
          }).join('') + '</tbody></table></div>';
          $$('[data-ai]', el).forEach(function (s) { s.onchange = function () { alloc[+s.dataset.ai].itemId = s.value; }; });
          $$('[data-aq]', el).forEach(function (s) { s.oninput = function () { alloc[+s.dataset.aq].quantity = s.value; var sum2 = alloc.reduce(function (a, x) { return a + Number(x.quantity || 0); }, 0); tag.textContent = 'จัดสรร ' + n0(sum2) + ' / ' + n0(c.qty); tag.className = 'tag ' + (Math.abs(sum2 - c.qty) < 1e-6 ? 'g' : 'amber'); }; });
          $$('[data-ar]', el).forEach(function (b) { b.onclick = function () { alloc.splice(+b.dataset.ar, 1); if (!alloc.length) alloc.push({ itemId: '', quantity: 0 }); draw(); }; });
        };
        draw();
        if ($('#rc-addrow', el)) $('#rc-addrow', el).onclick = function () { alloc.push({ itemId: '', quantity: 0 }); draw(); };
        if (c.status !== 'Completed') bindProcFooter(el, m, 'receiving', c, function (x) { rcForm(x); });
        if ($('[data-done]', el)) $('[data-done]', el).onclick = function () {
          var u = needUser(el, 'rc-user'); if (!u) return;
          act('completeReceiving', { id: c.id, user: u, alloc: alloc.map(function (a) { return { itemId: a.itemId, quantity: Number(a.quantity) || 0 }; }) }).then(function (r) { if (r) m.close(); });
        };
      }
    });
  }

  /* ----- Home: follow-up card ----- */
  function followHtml() {
    var X = S.X;
    var rows = [
      ['loans', 'ยืม / ให้ยืม ค้างคืน', X.loans.filter(function (l) { return l.remaining > 0; }).length, 'users'],
      ['buffer', 'ของฝากในคลังสำรอง', X.holds.filter(function (h) { return h.status === 'Holding'; }).length, 'archive'],
      ['vexchange', 'ของฝากค้างแลก (ชิ้น)', X.dues.reduce(function (a, d) { return a + d.qty; }, 0), 'swap'],
      ['receiving', 'รอส่งของ', X.rcs.filter(function (c) { return c.status === 'Awaiting Delivery'; }).length, 'truck'],
      ['orders', 'ใบสั่งซื้อยังไม่มีใบรับ', X.pos.concat(X.sps).filter(function (x) { return x.status === 'Pending PO' && !x.receipt; }).length, 'file'],
      ['plan', 'สัญญาใกล้หมดอายุ (60 วัน)', X.cts.filter(function (c) { return c.status === 'In Progress' && c.daysLeft !== null && c.daysLeft <= 60; }).length, 'calendar'],
      ['assets', 'ครุภัณฑ์ถึงกำหนดตรวจ', X.assets.filter(function (a) { return a.due; }).length, 'wrench']
    ].filter(function (r) { return r[2] > 0; });
    return rows.length ? '<div class="list">' + rows.map(function (r) { return '<div class="li click" data-follow="' + r[0] + '">' + ic(r[3], 'sm') + '<span class="grow">' + r[1] + '</span><span class="tag amber">' + r[2] + '</span>' + ic('right', 'sm') + '</div>'; }).join('') + '</div>' : emptyHtml('ไม่มีรายการค้าง', 'check');
  }

  /* =====================================================================
   * Demo data
   * ===================================================================== */
  function buildDemoData() {
    var rnd = (function (s) { return function () { s = (s * 16807) % 2147483647; return (s - 1) / 2147483646; }; })(42);
    var pick = function (a) { return a[Math.floor(rnd() * a.length)]; };
    var t = INR.today();
    var dayStr = function (back) { var d = new Date(+t.slice(0, 4), +t.slice(5, 7) - 1, +t.slice(8, 10) - back); return d.getFullYear() + '-' + (d.getMonth() < 9 ? '0' : '') + (d.getMonth() + 1) + '-' + (d.getDate() < 10 ? '0' : '') + d.getDate(); };
    var items = [
      ['SH-DEMO0001', '42203403INT00001', 'Introducer sheath 6F', 'Sheath', 480, 700, 40, 10],
      ['SH-DEMO0002', '42203403INT00002', 'Introducer sheath 8F long', 'Sheath', 950, 1300, 12, 6],
      ['CATH-DEMO0001', '42203401DIA00001', 'Diagnostic catheter 5F Simmons 2', 'Catheter', 1200, 1800, 20, 5],
      ['CATH-DEMO0002', '42203402DAC00005', 'Distal access catheter 0.070"', 'Catheter', 28000, 33000, 4, 2],
      ['GW-DEMO0001', '42203404GW000001', 'Hydrophilic guidewire 0.035" 150 cm', 'Guidewire', 900, 1400, 30, 8],
      ['GW-DEMO0002', '42203404GW000014', 'Microwire 0.014" 200 cm', 'Guidewire', 6500, 8200, 8, 3],
      ['MICRO-DEMO0001', '42203406MIC00021', 'Microcatheter 0.021"', 'Microcatheter', 17000, 21000, 5, 2],
      ['MICRO-DEMO0002', '', 'Delivery microcatheter 18 (free)', 'Microcatheter', 0, 0, 0, 3],
      ['STENT-DEMO0001', '42203405SOL00001', 'Stent retriever 4x20 mm', 'Stent', 85000, 95000, 2, 1],
      ['STENT-DEMO0002', '42203405SOL00001', 'Stent retriever 6x30 mm', 'Stent', 85000, 95000, 2, 1],
      ['COIL-DEMO0001', '42203407COI00012', 'Detachable coil 3 mm x 6 cm', 'Coil', 16000, 19500, 6, 2],
      ['COIL-DEMO0002', '42203407COI00012', 'Detachable coil 4 mm x 8 cm', 'Coil', 16000, 19500, 6, 2],
      ['COIL-DEMO0003', '42203407COI00012', 'Detachable coil 5 mm x 10 cm', 'Coil', 16000, 19500, 4, 1],
      ['BALL-DEMO0001', '42203408BAL00003', 'Balloon guide catheter 8F', 'Balloon', 22000, 26000, 3, 1],
      ['CM-DEMO0001', 'CM-IOP300', 'Contrast iopamidol 300 (100 ml)', 'Contrast Media', 600, 900, 40, 10],
      ['CM-DEMO0002', 'CM-IOP370', 'Contrast iopromide 370 (100 ml)', 'Contrast Media', 750, 1100, 20, 6]
    ];
    var safety = { 'Sheath': 10, 'Catheter': 3, 'Guidewire': 6, 'Microcatheter': 2, 'Stent': 1, 'Coil': 2, 'Balloon': 1, 'Contrast Media': 12 };
    var vendors = ['Vendor Alpha Co.', 'Vendor Beta Medical', 'Vendor Gamma Pharma'];
    var inv = items.map(function (r, i) {
      var free = r[2].indexOf('(free)') >= 0;
      return [r[0], r[1], r[2], r[3], r[4], r[5], 0, 0, 0, free ? 0 : r[6] + r[7] - 2, 0, 0, 0, (safety[r[3]] || 1) * 3, 0, safety[r[3]] || 1, free ? 'TRUE' : '', '', '', i % 3 ? '' : 'Shelf A' + (i + 1), r[3] === 'Contrast Media' ? vendors[2] : vendors[i % 2], free ? 'UNGROUPED' : '', ''];
    });
    var groups = [
      ['GRP-DEMO-STENT', 'Stent retriever family', '42203405SOL00001', 85000, 95000, 4, dayStr(20), JSON.stringify(['STENT-DEMO0001', 'STENT-DEMO0002'])],
      ['GRP-DEMO-COIL', 'Detachable coil system', '42203407COI00012', 16000, 19500, 14, dayStr(20), '[]']
    ];
    inv.forEach(function (r) { if (r[1] === '42203405SOL00001') r[21] = 'GRP-DEMO-STENT'; if (r[1] === '42203407COI00012') r[21] = 'GRP-DEMO-COIL'; });
    var raw = [], start = dayStr(170), n = 0;
    items.forEach(function (r, i) {
      if (r[6] > 0) raw.push([start, 'RCV-DEMO-INIT-' + i, 'Stock In', '', r[0], r[6] + 10, '', 'Main', '', '', '', 'Tech_A', 'Initial Stock', '', '']);
      if (r[7] > 0) raw.push([start, 'RCV-DEMO-INIT-' + i + '-R', 'Stock In', '', r[0], r[7] + 10, '', 'Retail', '', '', '', 'Tech_A', 'Initial Stock', '', '']);
    });
    var level = {};
    items.forEach(function (r) { level[r[0]] = { main: r[6] > 0 ? r[6] + 10 : 0, retail: r[7] > 0 ? r[7] + 10 : 0 }; });
    var users = [['Somchai', 'Jaidee', 'Tech_A', 'Radiological Technologist', 'Admin', '080-000-0001', '1990-04-15'], ['Suda', 'Rakngan', 'Tech_B', 'Radiological Technologist', 'Staff', '080-000-0002', '1993-08-22'], ['Niran', 'Srisuk', 'Nurse_C', 'Registered Nurse', 'User', '080-000-0003', '1995-11-09']];
    var templates = [
      { dis: 'Acute Ischemic Stroke', procs: ['Activate INR Code', 'Mechanical Thrombectomy'], dev: ['SH-DEMO0002', 'CATH-DEMO0002', 'MICRO-DEMO0001', 'GW-DEMO0002', 'STENT-DEMO0001', 'BALL-DEMO0001'] },
      { dis: 'Acute Ischemic Stroke', procs: ['Activate INR Code', 'Cerebral Angiogram'], dev: ['SH-DEMO0001', 'CATH-DEMO0001', 'GW-DEMO0001'] },
      { dis: 'Acute Ischemic Stroke', procs: ['Activate INR Code', 'Off case'], dev: [] },
      { dis: 'Intracranial Aneurysm', procs: ['Coil Embolization'], dev: ['SH-DEMO0002', 'MICRO-DEMO0001', 'MICRO-DEMO0002', 'COIL-DEMO0001', 'COIL-DEMO0002', 'GW-DEMO0002'] },
      { dis: 'Ruptured Aneurysm (SAH)', procs: ['Cerebral Angiogram'], dev: ['SH-DEMO0001', 'CATH-DEMO0001', 'GW-DEMO0001'] },
      { dis: 'Vasospasm', procs: ['Transarterial Nimodipine'], dev: ['SH-DEMO0001', 'CATH-DEMO0001'] },
      { dis: 'Carotid Stenosis', procs: ['Cerebral Angiogram', 'Angioplasty'], dev: ['SH-DEMO0002', 'GW-DEMO0001', 'BALL-DEMO0001'] },
      { dis: 'AVM / dAVF', procs: ['Cerebral Angiogram'], dev: ['SH-DEMO0001', 'CATH-DEMO0001', 'GW-DEMO0001'] }
    ];
    for (var back = 160; back >= 0; back--) {
      var k = rnd() < 0.55 ? (rnd() < 0.3 ? 2 : 1) : 0;
      for (var c = 0; c < k; c++) {
        var tp = pick(templates), date = dayStr(back), id = 'USE-DEMO-' + (++n);
        var shift = pick(['In-time', 'In-time', 'On-call', 'SMC']);
        var tech = rnd() < 0.5 ? 'Tech_A, Tech_B' : pick(['Tech_A', 'Tech_B', 'Nurse_C']);
        var cm = pick(['CM-DEMO0001', 'CM-DEMO0001', 'CM-DEMO0002']);
        var cmName = cm === 'CM-DEMO0001' ? 'Contrast iopamidol 300 (100 ml)' : 'Contrast iopromide 370 (100 ml)';
        var ml = 40 + Math.floor(rnd() * 8) * 10;
        var devs = tp.dev.slice(), contrast = '';
        if (devs.length) { devs.push(cm); contrast = cmName + ' (' + ml + ' ml, 1 btl)'; }
        var hn = String(6500000 + Math.floor(rnd() * 99999));
        var base = [date, id, 'Procedure Use', hn, '', 1, 'Retail', '', tp.dis, tp.procs.join(', '), shift, tech, rnd() < 0.1 ? 'Minor groin hematoma' : '', contrast, ''];
        devs.forEach(function (d) {
          var lv = level[d];
          if (lv.retail < 2) {
            if (lv.main < 10) { raw.push([date, 'RCV-DEMO-PO' + (++n), 'Stock In', '', d, 20, '', 'Main', '', '', '', 'Tech_A', 'Delivery', '', '']); lv.main += 20; }
            var mv = Math.min(10, lv.main); raw.push([date, 'RCV-DEMO-MV' + (++n), 'Stock In', '', d, mv, 'Main', 'Retail', '', '', '', 'Tech_B', 'Replenish retail', '', '']); lv.main -= mv; lv.retail += mv;
          }
          lv.retail -= 1;
        });
        if (!devs.length) { var z = base.slice(); z[5] = 0; raw.push(z); }
        devs.forEach(function (d) { var r = base.slice(); r[4] = d; raw.push(r); });
      }
    }
    raw.push([dayStr(12), 'ADJ-DEMO-1', 'Adjustment', '', 'GW-DEMO0001', -1, 'Retail', '', '', '', '', 'Tech_B', 'Actual: count', '', '']);
    var lists = INR.DEFAULT_LISTS, max = 0, others = [];
    Object.keys(lists).forEach(function (k2) { max = Math.max(max, lists[k2].length); });
    for (var i = 0; i < max; i++) others.push(['diseases', 'procedures', 'shifts', 'categories', 'departments'].map(function (k2) { return lists[k2][i] || ''; }));
    var db = {
      Inventory: inv, Raw_data: raw, Groups: groups, Others: others, User: users,
      Settings: INR.PASSCODE_SCOPES.map(function (s) { return [s, s === 'settings_access' ? '0000' : '1234', t + ' 08:00:00']; }),
      Announcements: [
        ['ANN-DEMO1', 'ของแถม Microcatheter', 'เปิด Stent retriever 1 ชิ้น ให้บันทึก Delivery microcatheter (ฟรี) 1 ชิ้น', 1, 'Critical', t + ' 08:30', ''],
        ['ANN-DEMO2', 'ตรวจยอด HO ประจำเดือน', 'ตรวจยอด HO ก่อนวันที่ 25 ของทุกเดือน', 2, 'Notice', t + ' 09:15', '']
      ]
    };
    seedDemoR2(db, dayStr);
    return db;
  }

  /* Round 2 sample records, created through the same API the app uses */
  function seedDemoR2(db, dayStr) {
    INR.setStore(INR.memoryStore(db));
    var run = function (a, p) { var r = INR.run(a, p); if (!r.success && window.console) console.warn('demo', a, r.error); return r; };
    var X = function () { var t = run('getData', {}).tables; return INR.buildExt(t, INR.buildModel(t)); };
    var u = 'Tech_A';
    run('saveQuota', { physId: 'MICRO-DEMO0002', subId: 'MICRO-DEMO0001', total: 10, notes: 'แถมตามสัญญา Lot A' });
    run('saveQuota', { physId: 'GW-DEMO0002', subId: 'GW-DEMO0001', total: 4, notes: 'ทดแทนรุ่นเดิม' });
    run('saveCase', { date: dayStr(2), hn: '6512345', disease: 'Acute Ischemic Stroke', shift: 'On-call', procedures: ['Activate INR Code', 'Mechanical Thrombectomy'], techs: ['Tech_A', 'Tech_B'], devices: [{ itemId: 'MICRO-DEMO0002', qty: 1 }, { itemId: 'GW-DEMO0002', qty: 1 }] });
    run('saveCase', { date: dayStr(1), hn: '6523456', disease: 'Intracranial Aneurysm', shift: 'In-time', procedures: ['Coil Embolization'], techs: ['Tech_B'], devices: [{ itemId: 'MICRO-DEMO0002', qty: 2 }] });
    run('saveHold', { user: u, date: dayStr(20), itemId: 'STENT-DEMO0002', qty: 2, vendor: 'Vendor Beta Medical', contact: 'คุณเอ', phone: '081-000-1111', notes: 'Lot B992 Exp 2028-05' });
    run('saveHold', { user: u, date: dayStr(9), itemId: 'COIL-DEMO0003', qty: 3, vendor: 'Vendor Alpha Co.', contact: 'คุณบี', phone: '081-000-2222', notes: 'ฝากขาย' });
    run('saveHold', { user: u, date: dayStr(40), itemId: 'SH-DEMO0002', qty: 5, vendor: 'Vendor Alpha Co.', contact: 'คุณบี' });
    var h = X().holds.filter(function (x) { return x.itemId === 'SH-DEMO0002'; })[0];
    if (h) run('returnHold', { id: h.id, user: u, pickupDate: dayStr(30), pickupRep: 'คุณบี' });
    run('vendorExchange', { user: u, date: dayStr(6), vendor: 'Vendor Beta Medical', outItemId: 'STENT-DEMO0002', outLocation: 'Buffer', outQty: 1, inItemId: 'STENT-DEMO0001', inLocation: 'Main', inQty: 1, note: 'เปลี่ยนขนาด' });
    run('saveLoan', { user: u, date: dayStr(8), direction: 'They Borrowed (Outward)', scope: 'Internal', dept: 'Operating Room (OR)', itemId: 'SH-DEMO0001', qty: 4, location: 'Main', notes: 'เคสด่วน OR' });
    run('saveLoan', { user: 'Tech_B', date: dayStr(4), direction: 'We Borrowed (Inward)', scope: 'External', dept: 'รพ.เครือข่าย A', docNo: 'DOC-2569-019', itemId: 'STENT-DEMO0001', qty: 1, location: 'Retail', notes: 'Stroke ฉุกเฉิน' });
    run('saveLoan', { user: 'Nurse_C', date: dayStr(25), direction: 'They Borrowed (Outward)', scope: 'Internal', dept: 'CT Room', itemId: 'CM-DEMO0001', qty: 2, location: 'Track Only' });
    var L = X().loans;
    if (L[0]) run('returnLoan', { id: L[0].id, user: u, date: dayStr(3), qty: 2, notes: 'คืนบางส่วน' });
    if (L[2]) run('returnLoan', { id: L[2].id, user: 'Nurse_C', date: dayStr(24), qty: 2 });
    run('saveAsset', { code: '7440-001-0001/67', serial: 'SN-DSA-9901', name: 'Biplane Angiography System', category: 'Medical Device', room: 'DSA Suite', acquired: '2024-05-10', warranty: '2029-05-10', notes: 'เครื่องหลัก' });
    run('saveAsset', { code: '7440-002-0014/66', serial: 'SN-INJ-4412', name: 'Contrast Power Injector', category: 'Medical Device', room: 'DSA Suite', status: 'Under Repair', acquired: '2023-08-01', warranty: '2026-08-01', notes: 'สายหัวฉีดมีปัญหา' });
    run('saveAsset', { code: '7445-010-0021/65', serial: 'SN-WS-2210', name: 'Post-processing Workstation', category: 'IT & Electronics', room: 'Control Room', acquired: '2022-03-15', warranty: '2025-03-15' });
    run('saveAsset', { code: '7110-004-0003/64', serial: '', name: 'Patient Transfer Board', category: 'General Tools', room: 'Prep Room', status: 'Standby' });
    run('saveAsset', { code: '7445-010-0008/63', serial: 'SN-PC-1029', name: 'PACS Workstation (old)', category: 'IT & Electronics', room: 'Control Room', acquired: '2020-03-15', warranty: '2023-03-15' });
    run('addMaint', { assetId: 'AST-0001', date: dayStr(170), type: 'Preventive Maintenance (PM)', provider: 'OEM Service', result: 'Passed', nextDue: dayStr(-12), notes: 'Cert #PM-88' });
    run('addMaint', { assetId: 'AST-0002', date: dayStr(15), type: 'Corrective Repair', provider: 'Vendor Service', result: 'Action Required', notes: 'รออะไหล่' });
    run('addMaint', { assetId: 'AST-0003', date: dayStr(60), type: 'Inspection', provider: 'IT', result: 'Passed', nextDue: dayStr(-120) });
    run('markDamaged', { assetId: 'AST-0005', passcode: '1234', targetStatus: 'Condemned', damageDate: dayStr(50), cause: 'เมนบอร์ดเสีย ซ่อมไม่คุ้ม', memoNo: 'MEMO-2569/044', user: u });
    var fy = String(INR.fiscalYearBE(dayStr(0)));
    run('saveEBidding', { fy: fy, status: 'In Progress', hoId: '42203405SOL00001', name: 'Stent retriever family', price: 85000, qty: 20, company: 'Vendor Beta Medical', remarks: 'ประกวดราคาประจำปี' });
    run('saveEBidding', { fy: fy, status: 'Planned', hoId: '42203407COI00012', name: 'Detachable coil system', price: 16000, qty: 100, company: 'Vendor Alpha Co.' });
    run('saveEBidding', { fy: fy, status: 'Planned', hoId: '42203402DAC00005', name: 'Distal access catheter 0.070"', price: 28000, qty: 15, company: 'Vendor Gamma Pharma' });
    var E = X().ebs;
    run('saveContract', { ebId: E[0].id, no: 'CNT-120/' + fy, start: dayStr(55), end: dayStr(-40), qty: 20, remarks: 'ยืนราคา 1 ปี' });
    run('saveContract', { ebId: E[1].id, no: 'CNT-135/' + fy, start: dayStr(40), end: dayStr(-300), qty: 60 });
    var C = X().cts;
    run('savePO', { ctId: C[0].id, date: dayStr(45), qty: 5, remarks: 'PO70-0012' });
    run('savePO', { ctId: C[0].id, date: dayStr(10), qty: 5, remarks: 'PO70-0089' });
    run('savePO', { ctId: C[1].id, date: dayStr(5), qty: 20, remarks: 'PO70-0101' });
    run('saveSP', { date: dayStr(35), hoId: 'CM-IOP300', name: 'Contrast iopamidol 300 (100 ml)', price: 600, company: 'Vendor Gamma Pharma', plan: 120, qty: 30, remarks: 'SP70-01' });
    run('saveSP', { date: dayStr(7), hoId: 'CM-IOP300', name: 'Contrast iopamidol 300 (100 ml)', price: 600, company: 'Vendor Gamma Pharma', plan: 120, qty: 40, remarks: 'SP70-14' });
    var P = X().pos, SP = X().sps;
    var r1 = run('saveReceiving', { srcType: 'Contract PO', srcId: P[0].id, date: dayStr(40), qty: 5, remarks: 'INV 88210' });
    if (r1.receivingId) run('completeReceiving', { id: r1.receivingId, user: u, date: dayStr(40), alloc: [{ itemId: 'STENT-DEMO0001', quantity: 3 }, { itemId: 'STENT-DEMO0002', quantity: 2 }] });
    run('saveReceiving', { srcType: 'Contract PO', srcId: P[1].id, date: dayStr(2), qty: 5, remarks: 'รอส่งของ' });
    var r3 = run('saveReceiving', { srcType: 'Specific Purchase', srcId: SP[0].id, date: dayStr(33), qty: 30, remarks: 'DN 4401' });
    if (r3.receivingId) run('completeReceiving', { id: r3.receivingId, user: u, date: dayStr(33), alloc: [{ itemId: 'CM-DEMO0001', quantity: 30 }] });
  }

  /* =====================================================================
   * Boot
   * ===================================================================== */
  function boot() {
    if (!window.INR || !INR.buildModel) { showFatal('โหลดไฟล์ app.js ไม่ครบ ให้อัปโหลด app.js ล่าสุดอีกครั้ง'); return; }
    $('#logo').innerHTML = ic('box');
    $('#sync').innerHTML = ic('refresh', 'sm');
    $('#btn-refresh').innerHTML = ic('refresh');
    $('#btn-refresh').onclick = function () { loadData().then(function (ok) { if (ok) toast('อัปเดตแล้ว', 'ok'); }); };
    $('#more-sheet').addEventListener('mousedown', function (e) { if (e.target.id === 'more-sheet') closeMore(); });
    window.addEventListener('beforeunload', function (e) { if (S.cart.length) { e.preventDefault(); e.returnValue = ''; } });
    renderShell();
    if (!isLive()) { demoInit(); return loadData(); }
    if (sbOn()) {
      if (sbLoadCache() && Object.keys(SB.db).length) { $('#loading').classList.add('hidden'); setTables(sbTables(), true); }
      return loadData();
    }
    try {
      var c = JSON.parse(LS.get(KEY_CACHE, ''));
      if (c && c.url === apiUrl() && c.t) { $('#loading').classList.add('hidden'); setTables(c.t); }
    } catch (e) { }
    loadData();
  }
  /* ----- Tables: drag the edge of a column header to resize (saved per table); double-click resets.
     Long text stays on one line (cut with …); hover shows the full text. ----- */
  var KEY_COLW = 'inr2_colw';
  function colwAll() { try { return JSON.parse(LS.get(KEY_COLW, '') || '{}'); } catch (e) { return {}; } }
  function tblKey(t, ths) { return (t.id || S.page + '/' + (S.sub[S.page] || '')) + ':' + ths.map(function (th) { return th.textContent.replace(/[↑↓\s]/g, ''); }).join('|'); }
  function tblHeads(t) { var r = t.tHead && t.tHead.rows[0]; if (!r) return null; var ths = [].slice.call(r.cells); return ths.some(function (th) { return th.colSpan > 1; }) ? null : ths; }
  function tblFix(t, ths, widths) {
    ths.forEach(function (th, i) { th.style.width = widths[i] + 'px'; });
    t.style.tableLayout = 'fixed';
    t.style.width = widths.reduce(function (a, b) { return a + b; }, 0) + 'px';
    t.classList.add('rz-fixed');
  }
  /* ----- Tables: drag a column header sideways to move the column (saved per table, mouse only) ----- */
  var KEY_COLO = 'inr2_colorder';
  function coloAll() { try { return JSON.parse(LS.get(KEY_COLO, '') || '{}'); } catch (e) { return {}; } }
  function colLabel(th) { return th.textContent.replace(/[↑↓]/g, '').replace(/\s+/g, ' ').trim(); }
  function colPermRows(t) {
    var n = t._perm && t._perm.length; if (!n) return;
    $$('tbody tr', t).forEach(function (tr) {
      if (tr.dataset.cp || tr.cells.length !== n) return;
      var cells = [].slice.call(tr.cells);
      t._perm.forEach(function (k) { tr.appendChild(cells[k]); });
      tr.dataset.cp = '1';
    });
  }
  function colApply(t, ths, savedLabels) {
    // data-oi = the column's place as the page drew it; body rows arrive in that order
    ths.forEach(function (th, i) { if (th.dataset.oi === undefined) th.dataset.oi = i; });
    var labels = ths.map(colLabel), pick = [];
    (savedLabels || []).forEach(function (l) { var k = labels.indexOf(l); if (k >= 0 && pick.indexOf(k) < 0) pick.push(k); });
    labels.forEach(function (l, k) { if (pick.indexOf(k) < 0) pick.push(k); });
    var row = t.tHead.rows[0], out = pick.map(function (k) { return ths[k]; });
    out.forEach(function (th) { row.appendChild(th); });
    var perm = out.map(function (th) { return +th.dataset.oi; });
    t._perm = perm.every(function (k, i) { return k === i; }) ? null : perm;
    colPermRows(t);
    return out;
  }
  function colDrag(t, th) {
    th.addEventListener('pointerdown', function (e) {
      if (e.pointerType !== 'mouse' || e.button !== 0 || e.target.closest('.col-rz')) return;
      var x0 = e.clientX, on = false, row = th.parentNode, ths = [].slice.call(row.cells), from = ths.indexOf(th), to = from;
      var move = function (ev) {
        if (!on) { if (Math.abs(ev.clientX - x0) < 8) return; on = true; th.classList.add('col-moving'); document.body.classList.add('col-drag'); }
        to = from;
        ths.forEach(function (x, i) { var b = x.getBoundingClientRect(); if (ev.clientX >= b.left && ev.clientX < b.right) to = i; x.classList.toggle('col-target', on && i === to && i !== from); });
      };
      var up = function () {
        document.removeEventListener('pointermove', move); document.removeEventListener('pointerup', up);
        ths.forEach(function (x) { x.classList.remove('col-target', 'col-moving'); }); document.body.classList.remove('col-drag');
        if (!on) return;
        var stop = function (ce) { ce.stopPropagation(); ce.preventDefault(); window.removeEventListener('click', stop, true); };
        window.addEventListener('click', stop, true); setTimeout(function () { window.removeEventListener('click', stop, true); }, 0);
        if (to === from) return;
        var idx = ths.map(function (x, i) { return i; }); idx.splice(from, 1); idx.splice(to, 0, from);
        idx.forEach(function (k) { row.appendChild(ths[k]); });
        $$('tbody tr', t).forEach(function (tr) {
          if (tr.cells.length !== ths.length) return;
          if (!tr.dataset.cp && t._perm) { var c0 = [].slice.call(tr.cells); t._perm.forEach(function (k) { tr.appendChild(c0[k]); }); }
          var cells = [].slice.call(tr.cells); idx.forEach(function (k) { tr.appendChild(cells[k]); }); tr.dataset.cp = '1';
        });
        var all = coloAll(); all[t.dataset.coKey] = [].slice.call(row.cells).map(colLabel); LS.set(KEY_COLO, JSON.stringify(all));
        var w = colwAll(); delete w[t.dataset.rzKey]; LS.set(KEY_COLW, JSON.stringify(w));
        [].slice.call(row.cells).forEach(function (x) { x.style.width = ''; }); t.style.tableLayout = ''; t.style.width = ''; t.classList.remove('rz-fixed');
        $$('.col-rz', row).forEach(function (x) { x.remove(); });
        tblEnhance();
      };
      document.addEventListener('pointermove', move); document.addEventListener('pointerup', up);
    });
  }
  function tblEnhance() {
    var saved = null, savedO = null;
    $$('table.tbl').forEach(function (t) {
      var ths = tblHeads(t); if (!ths || !ths.length) return;
      if (ths.some(function (th) { return th.querySelector('.col-rz'); })) { colPermRows(t); return; }
      savedO = savedO || coloAll();
      t.dataset.coKey = t.id || (S.page + '/' + (S.sub[S.page] || '')) + ':' + ths.length;
      ths = colApply(t, ths, savedO[t.dataset.coKey]);
      if (ths.length > 1) ths.forEach(function (th) { if (!th.dataset.cd) { th.dataset.cd = '1'; colDrag(t, th); } });
      saved = saved || colwAll();
      var key = tblKey(t, ths);
      t.dataset.rzKey = key;
      var w = saved[key];
      if (w && w.length === ths.length) tblFix(t, ths, w); else if (t.classList.contains('rz-fixed')) { t.style.tableLayout = ''; t.style.width = ''; t.classList.remove('rz-fixed'); }
      ths.forEach(function (th, i) {
        if (i === ths.length - 1 && ths.length > 1 && !th.textContent.trim()) return; // empty action column
        var h = document.createElement('span');
        h.className = 'col-rz';
        h.addEventListener('click', function (e) { e.stopPropagation(); });
        h.addEventListener('dblclick', function (e) {
          e.stopPropagation();
          var all = colwAll(); delete all[t.dataset.rzKey]; LS.set(KEY_COLW, JSON.stringify(all));
          ths.forEach(function (x) { x.style.width = ''; }); t.style.tableLayout = ''; t.style.width = ''; t.classList.remove('rz-fixed');
        });
        h.addEventListener('pointerdown', function (e) {
          e.preventDefault(); e.stopPropagation();
          if (!t.classList.contains('rz-fixed')) tblFix(t, ths, ths.map(function (x) { return x.getBoundingClientRect().width; }));
          var x0 = e.clientX, w0 = th.getBoundingClientRect().width, t0 = t.getBoundingClientRect().width;
          document.body.classList.add('rz-drag');
          var move = function (ev) { var nw = Math.max(40, w0 + ev.clientX - x0); th.style.width = nw + 'px'; t.style.width = (t0 + nw - w0) + 'px'; };
          var up = function () {
            document.removeEventListener('pointermove', move); document.removeEventListener('pointerup', up);
            document.body.classList.remove('rz-drag');
            var all = colwAll(); all[t.dataset.rzKey] = ths.map(function (x) { return Math.round(x.getBoundingClientRect().width); }); LS.set(KEY_COLW, JSON.stringify(all));
          };
          document.addEventListener('pointermove', move); document.addEventListener('pointerup', up);
        });
        th.appendChild(h);
      });
    });
  }
  (function () {
    var tm = null;
    new MutationObserver(function () { clearTimeout(tm); tm = setTimeout(tblEnhance, 30); }).observe(document.body, { childList: true, subtree: true });
    document.addEventListener('mouseover', function (e) {
      var td = e.target.closest && e.target.closest('.tbl td');
      if (td && !td.title && td.scrollWidth > td.clientWidth + 1) td.title = td.textContent.trim();
    });
  })();

  /* ----- Light / dark theme (saved per device) ----- */
  function setTheme(t) {
    var h = document.documentElement;
    h.classList.add('theme-anim'); setTimeout(function () { h.classList.remove('theme-anim'); }, 350);
    h.setAttribute('data-theme', t);
    LS.set('inr2_theme', t);
    var m = $('#theme-color'); if (m) m.content = t === 'dark' ? '#000000' : '#f4f4f5';
  }
  (function () {
    var b = $('#btn-theme'); if (!b) return;
    b.innerHTML = ic('sun', 'sun') + ic('moon', 'moon');
    b.onclick = function () { setTheme(document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark'); };
  })();
  (function () {
    var v = $('#view'), st = $('#subtabs'); if (!v || !st) return;
    new MutationObserver(function () {
      if (GROUPS[S.page]) return;
      var t = $('#view > .tabs, #view > .rep-tabs > .tabs');
      if (t) { st.innerHTML = ''; st.appendChild(t); }
    }).observe(v, { childList: true, subtree: true });
  })();

  window.INR_APP = { state: S, render: render, go: go };
  boot();
})();
