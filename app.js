/* INR Stock v2 4.3.2 — built file: Code.js (shared logic) + src/app-ui.js. Edit those, then run build.py. */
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

var INR_VERSION = '4.3.2';

/* ---------- Sheet schema (column order = sheet column order) ---------- */
var SCHEMA = {
  Inventory: ['Item ID', 'HO Item ID', 'Device Name', 'Category', 'Buy Price', 'Sell Price',
    'Main Stock', 'Retail Stock', 'Total Stock', 'HO Stock', 'Stock Diff', 'Stock/Month',
    'Exceed %', 'Order Estimate', 'Buy Point', 'Safety Stock', 'Is Free Item', '', '', 'Notes',
    'Company/Vendor', 'Group ID', 'HO Last Checked'],
  Raw_data: ['Date', 'Transaction ID', 'Transaction Type', 'Patient HN', 'Device', 'Quantity',
    'From Location', 'To Location', 'Disease', 'Procedure', 'Shift', 'Tech', 'Complication',
    'Contrast Media', 'Deleted'],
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
