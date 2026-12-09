// logic.js - data rules (no screen or storage code here)
const B61 = '123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

export function newId(userId) {
  // the date and time as digits, YYYYMMDDHHMMSS (phone time), written in base 61, then 5 random characters
  const d = new Date(), two = v => String(v).padStart(2, '0');
  let n = Number(`${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`), t = '';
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

export const KEEP_DAYS = 45;   // days downloaded from cloud
export const STALE_DAYS = 15;  // not marked for longer than this: moved to a separate list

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
  const emps = [], att = [], added = [];
  for (const r of records) {
    if (r.deleted) continue;
    if (r.type === 'emp') emps.push(r);
    else if (r.type === 'att') att.push(r);
    else if (r.type === 'craft' || r.type === 'loc') added.push(r);
  }
  emps.sort((a, b) => a.name.localeCompare(b.name));
  // names used by people and entries, plus those added in Settings, minus those removed there.
  // A removed name comes back if a person gets it again or a newer entry uses it.
  const removed = (field, type, name) => {
    const low = name.toLowerCase();
    const same = r => norm(r[field]).toLowerCase() === low;
    const mark = added.find(r => r.type === type && r.hidden && r.name.toLowerCase() === low);
    return !!mark && !emps.some(same) && !att.some(a => same(a) && a.updatedAt > mark.updatedAt);
  };
  const used = (field, type) => {
    const names = new Map();
    for (const value of [...[...emps, ...att].map(r => r[field]), ...added.filter(r => r.type === type && !r.hidden).map(r => r.name)]) {
      const name = norm(value);
      if (name && !names.has(name.toLowerCase()) && !removed(field, type, name)) names.set(name.toLowerCase(), name);
    }
    return [...names.values()].sort((a, b) => a.localeCompare(b));
  };
  const byKey = new Map(att.map(a => [`${a.empId}|${a.date}`, a]));
  return { emps, att, byKey, crafts: used('craft', 'craft'), locs: used('location', 'loc'), added, empById: new Map(emps.map(e => [e.id, e])) };
}

// Groups for the Mark screen. "Yesterday" means the last date that has any marking.
export function markList(ix, date, shift, location) {
  let prevDate = '';
  for (const a of ix.att) if (a.date < date && a.date > prevDate) prevDate = a.date;
  const groups = { here: [], elsewhere: [], others: [], stale: [], done: [] };
  const lastDate = new Map();
  for (const a of ix.att) if (a.date < date && a.date > (lastDate.get(a.empId) || '')) lastDate.set(a.empId, a.date);
  const limit = addDays(date, -STALE_DAYS);
  for (const emp of ix.emps) {
    const today = ix.byKey.get(`${emp.id}|${date}`);
    const prev = prevDate ? ix.byKey.get(`${emp.id}|${prevDate}`) : undefined;
    if (emp.active === false) continue; // left: never on the Mark screen
    const row = { emp, today, prev, craft: today ? today.craft : emp.craft, lastDate: lastDate.get(emp.id) };
    if (today) groups.done.push(row);
    else if (row.lastDate && row.lastDate < limit) groups.stale.push(row);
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
export function planBulk(ix, { empIds, dates, change, createMissing, remove, onlyStatus }, userId) {
  const out = [];
  let skipped = 0;
  for (const empId of empIds) {
    const emp = ix.empById.get(empId);
    if (!emp) continue;
    for (const date of dates) {
      const old = ix.byKey.get(`${empId}|${date}`);
      if (onlyStatus && (!old || old.status !== onlyStatus)) continue; // the filter picks entries, it never creates them
      if (remove) { if (old) out.push({ ...old, deleted: true }); continue; }
      if (!old && !(createMissing && change.status)) { skipped++; continue; }
      let rec;
      if (old) rec = { ...old };
      else {
        rec = {
          id: newId(userId), type: 'att', empId, sap: emp.sap, name: emp.name, date, status: change.status, ot: 0,
          shift: emp.shift || 'Day', location: emp.location || '', craft: emp.craft || '', left: emp.active === false
        };
      }
      if (change.status) rec.status = change.status;
      if (change.ot !== undefined) rec.ot = change.ot;
      if (change.shift) rec.shift = change.shift;
      if (change.location) rec.location = change.location;
      if (change.craft) rec.craft = change.craft;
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
  return [...changes.values()];
}

// Attendance is the only data in the cloud. The employee list on the phone is built from it.
// Newer entries (from another phone) update the list; a newer correction on this phone updates the entries.
export function linkEmployees(records) {
  const emps = new Map(records.filter(r => r.type === 'emp').map(r => [r.id, r]));
  const byEmp = new Map();
  for (const a of records) {
    if (a.type !== 'att' || a.deleted) continue;
    if (!byEmp.has(a.empId)) byEmp.set(a.empId, []);
    byEmp.get(a.empId).push(a);
  }
  const out = [];
  // deleted on another phone (see deleteEmployee)
  for (const a of records) {
    if (a.type !== 'att' || !a.deleted || a.name !== '' || byEmp.has(a.empId)) continue;
    const e = emps.get(a.empId);
    if (e && !e.deleted && a.updatedAt > (e.seenAt || 0)) {
      emps.set(e.id, { ...e, deleted: true });
      out.push(emps.get(e.id));
    }
  }
  for (const [id, list] of byEmp) {
    const latest = list.reduce((x, y) => (y.date > x.date ? y : x));
    const named = list.filter(a => a.name && a.sap);
    const newest = named.length ? named.reduce((x, y) => (y.updatedAt > x.updatedAt ? y : x)) : null;
    let old = emps.get(id);
    if (old?.deleted) {
      if (!list.some(a => a.updatedAt > old.updatedAt)) continue;
      old = undefined;
    }
    let e = old;
    if (!e) {
      if (!newest) continue;
      e = { id, type: 'emp', sap: newest.sap, name: newest.name, craft: latest.craft, shift: latest.shift, location: latest.location,
        active: !latest.left, nameAt: newest.updatedAt, seenAt: latest.updatedAt };
    } else {
      if (newest && newest.updatedAt > (e.nameAt || 0)) e = { ...e, sap: newest.sap, name: newest.name, nameAt: newest.updatedAt };
      if (latest.updatedAt > (e.seenAt || 0)) {
        e = { ...e, craft: latest.craft, shift: latest.shift, location: latest.location, seenAt: latest.updatedAt };
        if (typeof latest.left === 'boolean') e.active = !latest.left;
      }
    }
    if (e !== old) out.push(e);
    for (const a of list) {
      if ((a.sap !== e.sap || a.name !== e.name) && (!a.name || a.updatedAt <= (e.nameAt || 0))) out.push({ ...a, sap: e.sap, name: e.name });
    }
  }
  return out;
}

// The cloud knows a person by SAP ID only. The phone links each downloaded entry to its own employee record,
// so that a later SAP ID correction keeps the person's entries together.
export function assignEmpIds(incoming, records) {
  const bySap = new Map();
  for (const r of records.values()) if (r.type === 'emp' && !r.deleted) bySap.set(sapKey(r.sap), r.id);
  // entries already on this phone keep their link; new entries of the same SAP ID follow them
  for (const r of incoming) {
    const mine = records.get(r.id);
    if (mine) bySap.set(sapKey(r.sap), mine.empId);
  }
  return incoming.map(r => {
    const mine = records.get(r.id);
    if (mine) return { ...r, empId: mine.empId };
    const key = sapKey(r.sap);
    if (!bySap.has(key)) bySap.set(key, records.has(`emp_${key}`) ? `emp_${key}_${r.id}` : `emp_${key}`);
    return { ...r, empId: bySap.get(key) };
  });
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
const matches = (a, f) => (!f.empId || a.empId === f.empId) && (!f.shift || a.shift === f.shift) && (!f.location || a.location === f.location) && (!f.craft || a.craft === f.craft);
const round = n => Math.round(n * 100) / 100;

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
  const summary = [...sum.values()].map(s => ({ ...s, ot: round(s.ot) }));
  const total = { p: rows.filter(r => r.status === 'P').length, a: rows.filter(r => r.status === 'A').length, ot: round(rows.reduce((n, r) => n + r.ot, 0)) };
  return { rows, summary, total, byCraft: totalsBy(rows, 'craft') };
}

// every entry between two dates, plus totals for each person
export function rangeReport(ix, from, to, filter) {
  const rows = ix.att.filter(a => a.date >= from && a.date <= to && matches(a, filter) && ix.empById.has(a.empId))
    .map(a => ({ ...a, emp: ix.empById.get(a.empId) }))
    .sort((a, b) => a.date.localeCompare(b.date) || a.emp.name.localeCompare(b.emp.name));
  const byEmp = new Map();
  for (const r of rows) {
    if (!byEmp.has(r.empId)) byEmp.set(r.empId, { emp: r.emp, craft: r.craft, p: 0, a: 0, ot: 0 });
    const s = byEmp.get(r.empId);
    s.craft = r.craft; // latest in the period, because rows are in date order
    if (r.status === 'P') s.p++; else s.a++;
    s.ot = round(s.ot + r.ot);
  }
  const people = [...byEmp.values()].sort((a, b) => a.emp.name.localeCompare(b.emp.name));
  const total = { p: rows.filter(r => r.status === 'P').length, a: rows.filter(r => r.status === 'A').length, ot: round(rows.reduce((n, r) => n + r.ot, 0)) };
  return { rows, people, total, byCraft: totalsBy(rows, 'craft') };
}

// totals of entries by location or by craft, as recorded on each date
function totalsBy(entries, field) {
  const groups = new Map();
  for (const a of entries) {
    const name = a[field] || '-';
    if (!groups.has(name)) groups.set(name, { name, people: new Set(), p: 0, a: 0, ot: 0 });
    const g = groups.get(name);
    g.people.add(a.empId);
    if (a.status === 'P') g.p++; else g.a++;
    g.ot = round(g.ot + a.ot);
  }
  return [...groups.values()].map(g => ({ ...g, people: g.people.size })).sort((a, b) => a.name.localeCompare(b.name));
}

export function monthlyReport(ix, month, filter) {
  const [y, m] = month.split('-').map(Number);
  const days = new Date(y, m, 0).getDate();
  const rows = new Map();
  const entries = ix.att.filter(a => a.date.startsWith(month + '-') && matches(a, filter) && ix.empById.has(a.empId));
  for (const a of entries) {
    if (!rows.has(a.empId)) rows.set(a.empId, { emp: ix.empById.get(a.empId), cells: Array(days).fill(''), p: 0, a: 0, ot: 0, craft: '', last: '' });
    const r = rows.get(a.empId);
    r.cells[Number(a.date.slice(8)) - 1] = a.status + (a.ot ? `+${a.ot}` : '');
    if (a.status === 'P') r.p++; else r.a++;
    r.ot = Math.round((r.ot + a.ot) * 100) / 100;
    if (a.date > r.last) { r.last = a.date; r.craft = a.craft; }
  }
  const list = [...rows.values()].sort((a, b) => a.emp.name.localeCompare(b.emp.name));
  const total = {
    cells: Array.from({ length: days }, (_, i) => list.filter(r => r.cells[i].startsWith('P')).length || ''),
    p: list.reduce((n, r) => n + r.p, 0), a: list.reduce((n, r) => n + r.a, 0), ot: round(list.reduce((n, r) => n + r.ot, 0))
  };
  return { days, rows: list, total, byLocation: totalsBy(entries, 'location'), byCraft: totalsBy(entries, 'craft') };
}
