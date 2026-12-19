/**
 * Dynanex – Yonny SM Staff Clock-In (Google Sheet backend)
 * One shared tablet in the shop. Staff tap their name, enter their 4-digit PIN,
 * and the front camera takes a face snapshot. Time = Google server time.
 *
 * SETUP (once):
 *  1. Google Sheet "Yonny SM Clock-In" (dynanex11@gmail.com), id in SHEET_ID below.
 *     Extensions → Apps Script (or a project opened with ?parentId=<sheet id>). Paste this file as Code.gs.
 *  2. Run the function "setup" once (top bar ▶ Run) and allow the permissions.
 *     It creates the tabs, gives every staff a random PIN, creates the Drive
 *     photo folder, sets the ADMIN CODE (shown in the Settings tab) and a
 *     nightly trigger that rebuilds this month's attendance report.
 *  3. Deploy → New deployment → type "Web app"
 *       Execute as: Me   ·   Who has access: Anyone
 *     Copy the /exec URL into index.html (const API = '...').
 *  4. On the tablet, open the page, enter the ADMIN CODE once to register it.
 *  UPDATES: Deploy → Manage deployments → ✏️ → New version (keeps the same link).
 *
 * STAFF: edit the Staff tab. Active = N hides a person (keeps their history).
 *        PIN blank → run menu "Clock-In → Give PINs to staff without one".
 */

const OUTLET = 'SM';
const SHEET_ID = '1tHBVenHtAxQoaQTy8pm5-AI5KRQR8WTx8fkFACM39i4';   // Google Sheet "Yonny SM Clock-In" (dynanex11)
const OUTLET_NAME = 'Yonny 鱼你 · AEON Seri Manjung';
const TZ = 'Asia/Kuala_Lumpur';
const PHOTO_FOLDER = 'Yonny SM Clock-In Photos';

const MIN_GAP_SEC = 60;          // ignore a 2nd punch by the same person within 60 s (double tap)
const OPEN_SHIFT_MAX_H = 16;     // an IN older than this with no OUT counts as "forgot to clock out"
const PIN_MAX_TRIES = 5;         // wrong PINs before the name is locked
const PIN_LOCK_MIN = 10;         // lock length

const SH_STAFF = 'Staff', SH_PUNCH = 'Punches', SH_DEV = 'Devices', SH_SET = 'Settings';

const STAFF_HEADERS = ['Name', 'Full Name', 'Group', 'PIN', 'Active', 'Notes'];
const PUNCH_HEADERS = ['ID', 'Server Time', 'Date', 'Time', 'Name', 'Full Name', 'Group',
  'Action', 'Photo', 'Face Seen', 'Tablet', 'Note'];
const PC = {}; PUNCH_HEADERS.forEach((h, i) => PC[h] = i);
const DEV_HEADERS = ['Tablet ID', 'Tablet Name', 'Registered At', 'Active', 'Last Used'];

// Groups decide the order of the name buttons on the tablet.
const GROUPS = ['Front', 'Kitchen', 'Back kitchen', 'Part-time'];

// Only used to fill a NEW Staff tab. Names = the short names used on the roster.
// Full names = as on Bispoint payroll / offer letters. Edit the Staff tab after setup.
const DEFAULT_STAFF = [
  ['Cindy', 'Wong Chew Ling', 'Front'],
  ['Jayne', 'Ong Shu Jayne', 'Front'],
  ['Anis', 'Siti Anis Syazwani Binti Shahrizal Afzan', 'Front'],
  ['Vivian', 'Woon Jing Ning', 'Front'],
  ['Nurul', 'Nurul Syafiqah Binti Norazizam', 'Front'],
  ['Weiwei', 'Ku Wei Wei', 'Front'],
  ['Andy', 'Lang Sing Yit', 'Kitchen'],
  ['Keat', 'Ling Yon Keat', 'Kitchen'],
  ['Jayden', 'Jayden Lai Weng Zell', 'Kitchen'],
  ['Jiayin', 'Ng Jia Yin', 'Kitchen'],
  ['Isaac', '', 'Back kitchen'],
  ['Lowe', '', 'Back kitchen'],
  ['Chan', '', 'Back kitchen'],
  ['Zaw', '', 'Back kitchen'],
  ['John', '', 'Back kitchen'],
  ['Mei Qin', 'Guok Mei Qin', 'Part-time'],
  ['Hameera', 'Nurhameera Hanim Binti Zamri', 'Part-time'],
  ['Aiyshah', 'Nur Aiyshah Binti Suhaimi', 'Part-time'],
  ['Otaku', 'Mah Yang Jie', 'Part-time'],
  ['Suyee', '', 'Part-time']
];

/* ================= web app ================= */
function doGet() {
  return ContentService.createTextOutput('Yonny SM Clock-In API is running.');
}

// JSON API used by the hosted tablet page (no Google login needed on the tablet).
function doPost(e) {
  let req;
  try { req = JSON.parse(e.postData.contents); } catch (x) { return json_({ ok: false, error: 'BAD_REQUEST' }); }
  const fns = { init: apiInit, register: apiRegister, checkPin: apiCheckPin, punch: apiPunch };
  const f = fns[req.fn];
  if (!f) return json_({ ok: false, error: 'UNKNOWN_FN' });
  try { return json_({ ok: true, data: f.apply(null, req.args || []) }); }
  catch (err) { return json_({ ok: false, error: String(err && err.message || err) }); }
}
function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

/* ================= API ================= */

// Home screen data: staff names + who is clocked in now. Needs a registered tablet.
function apiInit(token) {
  const now = new Date();
  const dev = device_(token);
  if (!dev) return { registered: false, serverTime: now.getTime(), outlet: OUTLET_NAME };
  const open = openShifts_(now);
  const staff = activeStaff_().map(s => ({ name: s.name, group: s.group, inSince: open[s.name] || null }));
  return { registered: true, tablet: dev.name, serverTime: now.getTime(), outlet: OUTLET_NAME, staff };
}

// One-time tablet registration with the admin code (Settings tab).
function apiRegister(adminCode, tabletName) {
  const lock = LockService.getScriptLock(); lock.waitLock(10000);
  try {
    if (tooManyTries_('admin')) throw new Error('LOCKED');
    if (String(adminCode || '').trim() !== adminCode_()) { failTry_('admin'); throw new Error('BAD_ADMIN_CODE'); }
    clearTries_('admin');
    const token = Utilities.getUuid();
    sheet_(SH_DEV).appendRow([token, String(tabletName || 'Tablet').slice(0, 40), new Date(), 'Y', '']);
    return { token };
  } finally { lock.releaseLock(); }
}

// Checks the PIN before the camera opens. Returns the next action (IN or OUT).
function apiCheckPin(token, name, pin) {
  if (!device_(token)) throw new Error('NOT_REGISTERED');
  const s = checkPin_(name, pin);
  const open = openShifts_(new Date());
  return { name: s.name, next: open[s.name] ? 'OUT' : 'IN', inSince: open[s.name] || null };
}

// Records a punch. action = 'IN' | 'OUT'. photo = JPEG data URL from the front camera.
function apiPunch(token, name, pin, action, photo, faceSeen) {
  const dev = device_(token);
  if (!dev) throw new Error('NOT_REGISTERED');
  const s = checkPin_(name, pin);
  if (action !== 'IN' && action !== 'OUT') throw new Error('BAD_ACTION');
  if (!/^data:image\/jpeg;base64,/.test(String(photo || ''))) throw new Error('NO_PHOTO');

  const lock = LockService.getScriptLock(); lock.waitLock(15000);
  try {
    const now = new Date();
    const last = lastPunch_(s.name);
    if (last && (now - last.time) / 1000 < MIN_GAP_SEC) throw new Error('TOO_SOON');

    const id = Utilities.formatDate(now, TZ, 'yyyyMMdd-HHmmss') + '-' + s.name.replace(/\W+/g, '');
    const fileName = id + '-' + action + '.jpg';
    const blob = Utilities.newBlob(Utilities.base64Decode(photo.split(',')[1]), 'image/jpeg', fileName);
    const file = monthFolder_(now).createFile(blob);

    sheet_(SH_PUNCH).appendRow([
      id, now,
      Utilities.formatDate(now, TZ, 'yyyy-MM-dd'),
      Utilities.formatDate(now, TZ, 'HH:mm:ss'),
      s.name, s.full, s.group, action,
      '=HYPERLINK("' + file.getUrl() + '","photo")',
      faceSeen ? 'Y' : 'N',
      dev.name, ''
    ]);
    touchDevice_(dev.row, now);
    return { name: s.name, action, time: now.getTime(), timeText: Utilities.formatDate(now, TZ, 'HH:mm') };
  } finally { lock.releaseLock(); }
}

/* ================= helpers ================= */
function ss_() { return SpreadsheetApp.getActive() || SpreadsheetApp.openById(SHEET_ID); }
function sheet_(n) { return ss_().getSheetByName(n); }

function activeStaff_() {
  const v = sheet_(SH_STAFF).getDataRange().getValues().slice(1);
  return v.filter(r => String(r[0]).trim() && String(r[4]).trim().toUpperCase() !== 'N')
    .map(r => ({ name: String(r[0]).trim(), full: String(r[1]).trim(), group: String(r[2]).trim() || 'Front', pin: String(r[3]).trim() }));
}

function checkPin_(name, pin) {
  const key = 'pin:' + name;
  if (tooManyTries_(key)) throw new Error('LOCKED');
  const s = activeStaff_().find(x => x.name === String(name));
  if (!s) throw new Error('UNKNOWN_STAFF');
  if (!s.pin || ('0000' + s.pin).slice(-4) !== String(pin)) { failTry_(key); throw new Error('BAD_PIN'); }
  clearTries_(key);
  return s;
}
function tooManyTries_(key) { return Number(CacheService.getScriptCache().get('fail:' + key) || 0) >= PIN_MAX_TRIES; }
function failTry_(key) { const c = CacheService.getScriptCache(); c.put('fail:' + key, String(Number(c.get('fail:' + key) || 0) + 1), PIN_LOCK_MIN * 60); }
function clearTries_(key) { CacheService.getScriptCache().remove('fail:' + key); }

function device_(token) {
  if (!token) return null;
  const sh = sheet_(SH_DEV), v = sh.getDataRange().getValues();
  for (let i = 1; i < v.length; i++) {
    if (v[i][0] === token && String(v[i][3]).toUpperCase() !== 'N') return { name: String(v[i][1]), row: i + 1 };
  }
  return null;
}
function touchDevice_(row, now) { sheet_(SH_DEV).getRange(row, 5).setValue(now); }

function adminCode_() {
  const v = sheet_(SH_SET).getRange('B2').getValue();
  return String(v).trim();
}

// Reads the last ~3 days of punches (enough for open shifts + double-tap check).
function recentPunches_(now) {
  const sh = sheet_(SH_PUNCH), last = sh.getLastRow();
  if (last < 2) return [];
  const n = Math.min(last - 1, 600);
  const v = sh.getRange(last - n + 1, 1, n, PUNCH_HEADERS.length).getValues();
  const from = now.getTime() - 72 * 3600 * 1000;
  return v.filter(r => r[PC['Server Time']] instanceof Date && r[PC['Server Time']].getTime() >= from)
    .map(r => ({ name: String(r[PC['Name']]), action: String(r[PC['Action']]), time: r[PC['Server Time']].getTime() }));
}
function openShifts_(now) {
  const open = {};
  recentPunches_(now).forEach(p => {
    if (p.action === 'IN') open[p.name] = p.time; else delete open[p.name];
  });
  Object.keys(open).forEach(k => { if (now - open[k] > OPEN_SHIFT_MAX_H * 3600000) delete open[k]; });
  return open;
}
function lastPunch_(name) {
  const p = recentPunches_(new Date()).filter(x => x.name === name).pop();
  return p ? { time: new Date(p.time), action: p.action } : null;
}

function monthFolder_(d) {
  const props = PropertiesService.getScriptProperties();
  let rootId = props.getProperty('PHOTO_FOLDER_ID'), root;
  try { root = DriveApp.getFolderById(rootId); } catch (e) { root = DriveApp.createFolder(PHOTO_FOLDER); props.setProperty('PHOTO_FOLDER_ID', root.getId()); }
  const m = Utilities.formatDate(d, TZ, 'yyyy-MM');
  const it = root.getFoldersByName(m);
  return it.hasNext() ? it.next() : root.createFolder(m);
}

/* ================= setup + menu ================= */
function onOpen() {
  SpreadsheetApp.getUi().createMenu('Clock-In')
    .addItem('Build attendance report (this month)', 'buildThisMonth')
    .addItem('Build attendance report (last month)', 'buildLastMonth')
    .addItem('Build attendance report (choose month)…', 'buildChooseMonth')
    .addSeparator()
    .addItem('Give PINs to staff without one', 'fillPins')
    .addItem('New admin code', 'newAdminCode')
    .addToUi();
}

function setup() {
  const ss = ss_();
  const make = (name, headers) => {
    let sh = ss.getSheetByName(name);
    if (!sh) sh = ss.insertSheet(name);
    if (sh.getLastRow() === 0) {
      sh.appendRow(headers);
      sh.getRange(1, 1, 1, headers.length).setFontWeight('bold').setBackground('#fde68a');
      sh.setFrozenRows(1);
    }
    return sh;
  };
  const st = make(SH_STAFF, STAFF_HEADERS);
  if (st.getLastRow() === 1) {
    st.getRange(2, 1, DEFAULT_STAFF.length, 6).setValues(DEFAULT_STAFF.map(r => [r[0], r[1], r[2], '', 'Y', '']));
    st.getRange('D:D').setNumberFormat('@');
  }
  const pu = make(SH_PUNCH, PUNCH_HEADERS);
  pu.getRange('B:B').setNumberFormat('yyyy-mm-dd hh:mm:ss');
  make(SH_DEV, DEV_HEADERS);
  let se = ss.getSheetByName(SH_SET);
  if (!se) {
    se = ss.insertSheet(SH_SET);
    se.getRange('A1:B1').setValues([['Setting', 'Value']]).setFontWeight('bold');
    se.getRange('A2:A4').setValues([['Admin code (registers a tablet)'], ['Photo folder'], ['Note']]);
    se.getRange('B2').setNumberFormat('@').setValue(String(100000 + Math.floor(Math.random() * 900000)));
    se.getRange('B4').setValue('Keep this Sheet private. PINs and the admin code are secret.');
  }
  const ds = ss.getSheetByName('Sheet1'); if (ds && ds.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(ds);
  fillPins();
  se.getRange('B3').setValue(monthFolder_(new Date()).getParents().next().getUrl());
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'nightly').forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('nightly').timeBased().atHour(4).everyDays(1).inTimezone(TZ).create();
}

// Random unique 4-digit PINs for anyone without one (no 0000 / 1234 style PINs).
function fillPins() {
  const sh = sheet_(SH_STAFF), last = sh.getLastRow();
  if (last < 2) return;
  const rng = sh.getRange(2, 4, last - 1, 1); rng.setNumberFormat('@');
  const pins = rng.getValues().map(r => String(r[0]).trim());
  const used = new Set(pins.filter(Boolean));
  const bad = p => /^(\d)\1{3}$/.test(p) || '0123456789'.includes(p) || '9876543210'.includes(p);
  const names = sh.getRange(2, 1, last - 1, 1).getValues();
  pins.forEach((p, i) => {
    if (p || !String(names[i][0]).trim()) return;
    let n; do { n = ('000' + Math.floor(Math.random() * 10000)).slice(-4); } while (used.has(n) || bad(n));
    used.add(n); pins[i] = n;
  });
  rng.setValues(pins.map(p => [p]));
}

function newAdminCode() {
  const c = String(100000 + Math.floor(Math.random() * 900000));
  sheet_(SH_SET).getRange('B2').setNumberFormat('@').setValue(c);
  try { SpreadsheetApp.getUi().alert('New admin code: ' + c + '\nTablets already registered keep working.'); } catch (e) {}
}

/* ================= attendance report for Bispoint ================= */
function nightly() { buildMonth_(new Date()); const d = new Date(); if (d.getDate() <= 3) { d.setDate(0); buildMonth_(d); } }
function buildThisMonth() { done_(buildMonth_(new Date())); }
function buildLastMonth() { const d = new Date(); d.setDate(0); done_(buildMonth_(d)); }
function buildChooseMonth() {
  const ui = SpreadsheetApp.getUi();
  const r = ui.prompt('Which month? (YYYY-MM, e.g. 2027-01)');
  if (r.getSelectedButton() !== ui.Button.OK) return;
  const m = String(r.getResponseText()).trim().match(/^(\d{4})-(\d{2})$/);
  if (!m) { ui.alert('Please type the month as YYYY-MM.'); return; }
  done_(buildMonth_(new Date(Number(m[1]), Number(m[2]) - 1, 15)));
}
function done_(name) { try { SpreadsheetApp.getUi().alert('Done: tab "' + name + '"'); } catch (e) {} }

// Pairs IN/OUT per person into shifts, then writes:
//  "Attendance YYYY-MM": one row per person per day worked (up to 3 in/out pairs, hours, issues)
//  "Summary YYYY-MM":    one row per person (days, hours, issues) – this is the page for Bispoint
function buildMonth_(d) {
  const ym = Utilities.formatDate(d, TZ, 'yyyy-MM');
  const sh = sheet_(SH_PUNCH), last = sh.getLastRow();
  const rows = last < 2 ? [] : sh.getRange(2, 1, last - 1, PUNCH_HEADERS.length).getValues();
  const staff = {}; sheet_(SH_STAFF).getDataRange().getValues().slice(1)
    .forEach(r => { if (String(r[0]).trim()) staff[String(r[0]).trim()] = { full: String(r[1]), group: String(r[2]) }; });

  const by = {};
  rows.filter(r => r[PC['Server Time']] instanceof Date && String(r[PC['Note']]).toUpperCase() !== 'VOID')
    .forEach(r => { const n = String(r[PC['Name']]); (by[n] = by[n] || []).push({ t: r[PC['Server Time']], a: String(r[PC['Action']]) }); });

  const days = {}; // key name|date -> {pairs:[], issues:[]}
  const day = (n, t) => { const k = n + '|' + Utilities.formatDate(t, TZ, 'yyyy-MM-dd'); return days[k] = days[k] || { name: n, date: Utilities.formatDate(t, TZ, 'yyyy-MM-dd'), pairs: [], issues: [] }; };
  Object.keys(by).forEach(n => {
    const ps = by[n].sort((a, b) => a.t - b.t);
    let open = null;
    ps.forEach(p => {
      if (p.a === 'IN') {
        if (open) day(n, open).pairs.push({ i: open, o: null });
        open = p.t;
      } else {
        if (open && (p.t - open) <= OPEN_SHIFT_MAX_H * 3600000) { day(n, open).pairs.push({ i: open, o: p.t }); }
        else { if (open) day(n, open).pairs.push({ i: open, o: null }); day(n, p.t).pairs.push({ i: null, o: p.t }); }
        open = null;
      }
    });
    if (open) day(n, open).pairs.push({ i: open, o: null, still: (new Date() - open) <= OPEN_SHIFT_MAX_H * 3600000 });
  });

  const hm = t => t ? Utilities.formatDate(t, TZ, 'HH:mm') : '';
  const list = Object.values(days).filter(x => x.date.slice(0, 7) === ym)
    .sort((a, b) => (grpIdx_(staff[a.name]) - grpIdx_(staff[b.name])) || a.name.localeCompare(b.name) || a.date.localeCompare(b.date));

  const att = [['Date', 'Day', 'Name', 'Full Name', 'Group', 'In 1', 'Out 1', 'In 2', 'Out 2', 'In 3', 'Out 3', 'Hours worked', 'Issue']];
  const sum = {};
  list.forEach(x => {
    let mins = 0; const issues = [];
    x.pairs.forEach(p => {
      if (p.i && p.o) mins += Math.round((p.o - p.i) / 60000);
      else if (p.i && !p.o) issues.push(p.still ? 'Still clocked in' : 'No clock-out');
      else issues.push('No clock-in');
    });
    if (x.pairs.length > 3) issues.push(x.pairs.length + ' in/out pairs (only 3 shown, hours include all)');
    const cells = [];
    for (let k = 0; k < 3; k++) { const p = x.pairs[k] || {}; cells.push(hm(p.i), hm(p.o)); }
    const dt = new Date(x.date + 'T12:00:00+08:00');
    const st = staff[x.name] || { full: '', group: '' };
    att.push([x.date, Utilities.formatDate(dt, TZ, 'EEE'), x.name, st.full, st.group].concat(cells, [Math.round(mins / 6) / 10, issues.join('; ')]));
    const s = sum[x.name] = sum[x.name] || { days: 0, mins: 0, issues: 0, st };
    s.days++; s.mins += mins; s.issues += issues.length;
  });

  const smry = [['Name', 'Full Name', 'Group', 'Days worked', 'Hours worked', 'Days with issues to check', 'Month', 'Built at']];
  const built = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm');
  Object.keys(sum).sort((a, b) => (grpIdx_(staff[a]) - grpIdx_(staff[b])) || a.localeCompare(b)).forEach(n => {
    const s = sum[n]; smry.push([n, s.st.full, s.st.group, s.days, Math.round(s.mins / 6) / 10, s.issues, ym, built]);
  });

  writeTab_('Attendance ' + ym, att);
  writeTab_('Summary ' + ym, smry);
  return 'Summary ' + ym;
}
function grpIdx_(s) { const i = GROUPS.indexOf(s && s.group); return i < 0 ? 99 : i; }
function writeTab_(name, data) {
  const ss = ss_();
  let sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name); else sh.clear();
  sh.getRange(1, 1, data.length, data[0].length).setNumberFormat('@');
  ['Hours worked', 'Days worked', 'Days with issues to check'].forEach(h => {
    const c = data[0].indexOf(h) + 1;
    if (c) sh.getRange(1, c, data.length, 1).setNumberFormat(h === 'Hours worked' ? '0.0' : '0');
  });
  sh.getRange(1, 1, data.length, data[0].length).setValues(data);
  sh.getRange(1, 1, 1, data[0].length).setFontWeight('bold').setBackground('#fde68a');
  sh.setFrozenRows(1);
  sh.autoResizeColumns(1, data[0].length);
}
