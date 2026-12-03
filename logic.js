// logic.js - data rules (no screen or storage code here)
const B61 = '123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

export function newId(userId) {
  let n = Date.now(), t = '';
  while (n > 0) { t = B61[n % 61] + t; n = Math.floor(n / 61); }
  const r = crypto.getRandomValues(new Uint8Array(5));
  for (const b of r) t += B61[b % 61];
  return `${t}_${userId}`;
}

let lastStamp = 0;
export function stamp() { lastStamp = Math.max(Date.now(), lastStamp + 1); return lastStamp; }

export const pad = n => String(n).padStart(2, '0');
export const toDate = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export function addDays(ds, n) {
  const [y, m, d] = ds.split('-').map(Number);
  return toDate(new Date(y, m - 1, d + n));
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function showDate(ds) {
  const [y, m, d] = ds.split('-');
  return `${d}-${MONTHS[m - 1]}-${y}`;
}
export const nightNote = ds => `Night shift: starts ${showDate(ds)}, ends ${showDate(addDays(ds, 1))}`;

export function datesBetween(from, to) {
  const out = [];
  for (let d = from; d <= to && out.length < 400; d = addDays(d, 1)) out.push(d);
  return out;
}

export const norm = s => String(s ?? '').trim().replace(/\s+/g, ' ');
export const sapKey = s => norm(s).toUpperCase();

export function parseOT(v) {
  if (v === '' || v === null || v === undefined) return 0;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 24) throw new Error('Overtime must be a number from 0 to 24');
  return Math.round(n * 100) / 100;
}

// ---- views over all records ----
export function index(records) {
  const emps = [], crafts = [], locs = [], att = [];
  for (const r of records) {
    if (r.deleted) continue;
    if (r.type === 'emp') emps.push(r);
    else if (r.type === 'craft') crafts.push(r);
    else if (r.type === 'loc') locs.push(r);
    else if (r.type === 'att') att.push(r);
  }
  const byName = (a, b) => a.name.localeCompare(b.name);
  emps.sort(byName); crafts.sort(byName); locs.sort(byName);
  const byKey = new Map(att.map(a => [`${a.empId}|${a.date}`, a]));
  return { emps, crafts, locs, att, byKey, empById: new Map(emps.map(e => [e.id, e])) };
}

export function lastBefore(ix, date) {
  const map = new Map();
  for (const a of ix.att) {
    if (a.date >= date) continue;
    const cur = map.get(a.empId);
    if (!cur || a.date > cur.date) map.set(a.empId, a);
  }
  return map;
}

// Craft shown for a person on a date:
// saved record > craft changed in Settings later > last marked craft > Settings craft
export function craftFor(emp, today, last) {
  if (today) return today.craft;
  if (last && last.craft && !((emp.craftChangedAt || 0) > (last.craftAt || 0))) return last.craft;
  return emp.craft || '';
}

// Groups for the Mark screen. "Yesterday" means the last date that has any marking.
export function markList(ix, date, shift, location) {
  let prevDate = '';
  for (const a of ix.att) if (a.date < date && a.date > prevDate) prevDate = a.date;
  const last = lastBefore(ix, date);
  const groups = { here: [], elsewhere: [], others: [], done: [] };
  for (const emp of ix.emps) {
    const today = ix.byKey.get(`${emp.id}|${date}`);
    const prev = prevDate ? ix.byKey.get(`${emp.id}|${prevDate}`) : undefined;
    if (!today && emp.active === false) continue;
    const row = { emp, today, prev, craft: craftFor(emp, today, last.get(emp.id)) };
    if (today) groups.done.push(row);
    else if (!prev) groups.others.push(row);
    else if (prev.shift === shift && (!location || prev.location === location)) groups.here.push(row);
    else groups.elsewhere.push(row);
  }
  return { prevDate, ...groups };
}

// Keep the "current" values of an employee in step with the newest marking only.
export function currentValues(ix, emp, rec) {
  const newer = ix.att.some(a => a.empId === emp.id && a.date > rec.date);
  if (newer) return null;
  if (emp.shift === rec.shift && emp.location === rec.location && emp.craft === rec.craft) return null;
  return { ...emp, shift: rec.shift, location: rec.location, craft: rec.craft };
}

// Plan a bulk edit. Returns the records to save and a count of skipped ones.
export function planBulk(ix, { empIds, dates, change, createMissing, remove }, userId) {
  const out = [];
  let skipped = 0;
  const last = new Map();
  for (const empId of empIds) {
    const emp = ix.empById.get(empId);
    if (!emp) continue;
    for (const date of dates) {
      const old = ix.byKey.get(`${empId}|${date}`);
      if (remove) { if (old) out.push({ ...old, deleted: true }); continue; }
      if (!old && !(createMissing && change.status)) { skipped++; continue; }
      let rec;
      if (old) rec = { ...old };
      else {
        if (!last.has(date)) last.set(date, lastBefore(ix, date));
        rec = {
          id: newId(userId), type: 'att', empId, date, status: change.status, ot: 0,
          shift: emp.shift || 'Day', location: emp.location || '',
          craft: craftFor(emp, null, last.get(date).get(empId)), craftAt: stamp()
        };
      }
      if (change.status) rec.status = change.status;
      if (change.ot !== undefined) rec.ot = change.ot;
      if (change.shift) rec.shift = change.shift;
      if (change.location) rec.location = change.location;
      if (change.craft) { rec.craft = change.craft; rec.craftAt = stamp(); }
      if (rec.status === 'A') rec.ot = 0;
      if (old && ['status', 'ot', 'shift', 'location', 'craft'].every(k => old[k] === rec[k])) continue;
      out.push(rec);
    }
  }
  return { records: out, skipped };
}

// Two phones can create the same thing twice. Keep one, so there is one entry per person per date.
export function reconcile(records) {
  const live = records.filter(r => !r.deleted);
  const changes = new Map();
  const change = (r, patch) => changes.set(r.id, { ...(changes.get(r.id) || r), ...patch });
  const now = r => changes.get(r.id) || r;

  const sap = new Map();
  const moved = new Map();
  for (const e of live.filter(r => r.type === 'emp').sort((a, b) => a.id < b.id ? -1 : 1)) {
    const k = sapKey(e.sap);
    const keep = sap.get(k);
    if (!keep) { sap.set(k, e); continue; }
    if (e.updatedAt > keep.updatedAt) {
      const { id, ...values } = e;
      change(keep, values);
    }
    change(e, { deleted: true });
    moved.set(e.id, keep.id);
  }
  for (const a of live.filter(r => r.type === 'att')) {
    if (moved.has(a.empId)) change(a, { empId: moved.get(a.empId) });
  }
  const seen = new Map();
  const atts = live.filter(r => r.type === 'att').sort((a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : 1));
  for (const a of atts) {
    const k = `${now(a).empId}|${a.date}`;
    if (seen.has(k)) change(a, { deleted: true });
    else seen.set(k, a);
  }
  const names = new Set();
  for (const r of live.filter(r => r.type === 'craft' || r.type === 'loc').sort((a, b) => a.id < b.id ? -1 : 1)) {
    const k = `${r.type}|${norm(r.name).toLowerCase()}`;
    if (names.has(k)) change(r, { deleted: true });
    else names.add(k);
  }
  return [...changes.values()];
}

// ---- import ----
export function parseDelimited(text) {
  const lines = String(text).replace(/\r/g, '').split('\n').filter(l => l.trim());
  if (!lines.length) return [];
  const sep = lines[0].includes('\t') ? '\t' : (lines[0].includes(';') && !lines[0].includes(',') ? ';' : ',');
  return lines.map(line => {
    const cells = [];
    let cur = '', q = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (q) {
        if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
        else if (c === '"') q = false;
        else cur += c;
      } else if (c === '"' && !cur) q = true;
      else if (c === sep) { cells.push(cur); cur = ''; }
      else cur += c;
    }
    cells.push(cur);
    return cells;
  });
}

export function planImport(rows, ix) {
  let cols = { sap: 0, name: 1, craft: 2 };
  let start = 0;
  const head = (rows[0] || []).map(c => norm(c).toLowerCase());
  const find = re => head.findIndex(h => re.test(h));
  if (find(/sap/) >= 0 && find(/name/) >= 0) {
    cols = { sap: find(/sap/), name: find(/name/), craft: find(/craft|trade|designation/) };
    start = 1;
  }
  const existing = new Map(ix.emps.map(e => [sapKey(e.sap), e]));
  const seen = new Set();
  const out = [];
  for (const row of rows.slice(start)) {
    const sap = norm(row[cols.sap]), name = norm(row[cols.name]);
    const craft = cols.craft >= 0 ? norm(row[cols.craft]) : '';
    if (!sap && !name && !craft) continue;
    const k = sapKey(sap);
    let state = 'new';
    if (!sap) state = 'Missing SAP ID';
    else if (!name) state = 'Missing name';
    else if (seen.has(k)) state = 'Repeated SAP ID';
    else if (existing.has(k)) state = 'exists';
    seen.add(k);
    out.push({ sap, name, craft, state, old: existing.get(k) });
  }
  return out;
}

// ---- reports ----
const matches = (a, f) => (!f.shift || a.shift === f.shift) && (!f.location || a.location === f.location);

export function dailyReport(ix, date, filter) {
  const rows = ix.att.filter(a => a.date === date && matches(a, filter) && ix.empById.has(a.empId))
    .map(a => ({ ...a, emp: ix.empById.get(a.empId) }))
    .sort((a, b) => a.location.localeCompare(b.location) || a.shift.localeCompare(b.shift) || a.emp.name.localeCompare(b.emp.name));
  const sum = new Map();
  for (const r of rows) {
    const k = [r.location, r.shift, r.craft].join('\u0001');
    if (!sum.has(k)) sum.set(k, { location: r.location, shift: r.shift, craft: r.craft, p: 0, a: 0, ot: 0 });
    const s = sum.get(k);
    if (r.status === 'P') s.p++; else s.a++;
    s.ot += r.ot;
  }
  return { rows, summary: [...sum.values()] };
}

export function monthlyReport(ix, month, filter) {
  const [y, m] = month.split('-').map(Number);
  const days = new Date(y, m, 0).getDate();
  const rows = new Map();
  for (const a of ix.att) {
    if (!a.date.startsWith(month + '-') || !matches(a, filter) || !ix.empById.has(a.empId)) continue;
    if (!rows.has(a.empId)) rows.set(a.empId, { emp: ix.empById.get(a.empId), cells: Array(days).fill(''), p: 0, a: 0, ot: 0, craft: '', last: '' });
    const r = rows.get(a.empId);
    r.cells[Number(a.date.slice(8)) - 1] = a.status + (a.ot ? `+${a.ot}` : '');
    if (a.status === 'P') r.p++; else r.a++;
    r.ot = Math.round((r.ot + a.ot) * 100) / 100;
    if (a.date > r.last) { r.last = a.date; r.craft = a.craft; }
  }
  return { days, rows: [...rows.values()].sort((a, b) => a.emp.name.localeCompare(b.emp.name)) };
}
