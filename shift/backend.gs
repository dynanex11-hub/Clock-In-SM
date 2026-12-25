
/* ================= MY SHIFT (staff see their roster on their own phone) =================
 * Page: /shift/ on the same site. Read only: it can never clock anyone in.
 * "Roster" tab: one row per date, one column per staff (same short names as the Staff tab).
 *   Publish = Y  → staff can see that day. Empty → hidden (still planning).
 *   Cell: 09-17   |   09-14 + 18-23   |   OFF   |   LEAVE   |   S2
 *   Personal note after a semicolon: 09-17; come back at closing (only that person sees it)
 * Everyone sees only their own shifts, except the names listed in the Settings tab:
 *   "My Shift: sees full roster"    → everyone's shifts
 *   "My Shift: sees kitchen roster" → Kitchen + Back kitchen shifts
 */
const SH_ROSTER = 'Roster';
const ROSTER_FIXED = ['Date', 'Day', 'Publish', 'Note for everyone'];
const SEE_ALL = 'My Shift: sees full roster', SEE_KITCHEN = 'My Shift: sees kitchen roster';
const KITCHEN_GROUPS = ['Kitchen', 'Back kitchen'];
const SHIFT_LOCK_MIN = 30;

function apiShiftNames() {
  return { outlet: OUTLET_NAME, staff: activeStaff_().filter(s => s.pin).map(s => ({ name: s.name, group: s.group })) };
}

// key = { pin } the first time, { token } afterwards. A new PIN in the Staff tab signs that phone out.
function apiShift(name, key) {
  key = key || {};
  let s;
  if (key.token) {
    s = activeStaff_().find(x => x.name === String(name));
    if (!s || !s.pin || shiftToken_(s) !== String(key.token)) throw new Error('SIGN_IN');
  } else {
    // own counter, so wrong tries here never lock the person on the shop tablet
    const c = CacheService.getScriptCache(), k = 'shiftfail:' + name, n = Number(c.get(k) || 0);
    if (n >= PIN_MAX_TRIES) throw new Error('LOCKED');
    s = activeStaff_().find(x => x.name === String(name));
    if (!s || !s.pin || ('0000' + s.pin).slice(-4) !== String(key.pin)) { c.put(k, String(n + 1), SHIFT_LOCK_MIN * 60); throw new Error('BAD_PIN'); }
    c.remove(k);
  }
  const today = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
  const from = Utilities.formatDate(new Date(Date.now() - 38 * 86400000), TZ, 'yyyy-MM-dd');
  const team = teamView_(s.name), sh = sheet_(SH_ROSTER), out = { name: s.name, token: shiftToken_(s), today, team, days: [], groups: {} };
  if (!sh || sh.getLastRow() < 2) return out;
  const v = sh.getDataRange().getDisplayValues(), head = v[0].map(h => h.trim());
  const cols = head.map((h, i) => ({ h, i })).filter(x => x.i >= ROSTER_FIXED.length && x.h);
  const grp = {}; activeStaff_().forEach(x => grp[x.name] = x.group);
  const seen = !team ? [] : cols.filter(c => team === 'all' || KITCHEN_GROUPS.includes(grp[c.h]));
  seen.forEach(c => out.groups[c.h] = grp[c.h] || 'Part-time');
  v.slice(1).forEach(r => {
    const d = r[0].trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || d < from || r[2].trim().toUpperCase() !== 'Y') return;
    const mine = cols.find(c => c.h === s.name), p = String(mine ? r[mine.i] : '').split(/[;；]/);
    const day = { d, note: r[3].trim(), shift: p[0].trim(), my: p.slice(1).join(';').trim() };
    if (team) {
      day.all = {};
      seen.forEach(c => {           // others: times only, no personal notes, leave is shown as OFF
        const x = r[c.i].split(/[;；]/)[0].trim();
        if (x) day.all[c.h] = /^leave$/i.test(x) ? 'OFF' : x;
      });
    }
    out.days.push(day);
  });
  out.days.sort((a, b) => a.d < b.d ? -1 : 1);
  return out;
}

function shiftToken_(s) {
  const props = PropertiesService.getScriptProperties();
  let k = props.getProperty('SHIFT_KEY');
  if (!k) { k = Utilities.getUuid() + Utilities.getUuid(); props.setProperty('SHIFT_KEY', k); }
  return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(s.name + '|' + s.pin, k));
}
// 'all', 'kitchen' or '' (own shifts only). Names come from the Settings tab, separated by commas.
function teamView_(name) {
  const v = sheet_(SH_SET).getDataRange().getDisplayValues();
  const has = label => v.some(r => r[0].trim() === label && String(r[1]).split(/[,，、]/).some(n => n.trim() === name));
  return has(SEE_ALL) ? 'all' : has(SEE_KITCHEN) ? 'kitchen' : '';
}

// Run once: makes the Roster tab (6 months of dates) and the two Settings rows. Safe to run again.
function setupRoster() {
  const ss = ss_(), se = sheet_(SH_SET);
  const has = se.getDataRange().getDisplayValues().map(x => x[0].trim());
  if (!has.includes(SEE_ALL)) se.appendRow([SEE_ALL, 'Cindy, Jayne']);
  if (!has.includes(SEE_KITCHEN)) se.appendRow([SEE_KITCHEN, 'Andy, Keat']);
  if (ss.getSheetByName(SH_ROSTER)) return;
  const sh = ss.insertSheet(SH_ROSTER, 0);
  const head = ROSTER_FIXED.concat(activeStaff_().map(s => s.name));
  const rows = [];
  for (let i = 0, t = new Date('2026-12-21T12:00:00+08:00').getTime(); i < 26 * 7; i++, t += 86400000)
    rows.push([Utilities.formatDate(new Date(t), TZ, 'yyyy-MM-dd'), Utilities.formatDate(new Date(t), TZ, 'EEE')]);
  sh.getRange(1, 1, sh.getMaxRows(), sh.getMaxColumns()).setNumberFormat('@');   // text, so 12-15 never turns into a date
  sh.getRange(1, 1, 1, head.length).setValues([head]).setFontWeight('bold').setBackground('#fde68a');
  sh.getRange(2, 1, rows.length, 2).setValues(rows);
  sh.setFrozenRows(1); sh.setFrozenColumns(3);
}
