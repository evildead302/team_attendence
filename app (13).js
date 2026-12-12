// app.js - screens
import * as store from './store.js';
import * as L from './logic.js';
import { makeXlsx, readXlsx, makePdf, download } from './files.js';

const { state } = store;
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const today = () => L.toDate(new Date());
const uid = () => state.user.id;

let tab = 'mark';
let registering = false;
const ticked = new Set();
const otOf = new Map(); // overtime typed for each person on the Mark page (empId -> text)
const editSel = new Set();
const editDates = new Set();
let importPlan = [];
let staleOpen = false;

// ---------- small helpers ----------
let toastTimer;
function toast(msg) {
  $('toast').textContent = msg;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 3500);
}

// buttons: [[label, value, class]]; fields: [[name, label, type]]
function dialog(text, buttons, fields = []) {
  const d = $('dlg');
  $('dlgText').textContent = text;
  $('dlgFields').innerHTML = fields.map(([n, label, type]) => `<label>${esc(label)}<input data-f="${n}" type="${type}"></label>`).join('');
  $('dlgButtons').innerHTML = buttons.map(([label, value, cls]) => `<button value="${value}" class="${cls || ''}">${esc(label)}</button>`).join('');
  d.returnValue = '';
  d.showModal();
  return new Promise(resolve => d.addEventListener('close', () => {
    const values = Object.fromEntries([...d.querySelectorAll('[data-f]')].map(i => [i.dataset.f, i.value]));
    resolve({ choice: d.returnValue, values });
  }, { once: true }));
}
const confirmBox = async (text, yes = 'Yes', cls = 'primary') =>
  (await dialog(text, [['Cancel', 'no'], [yes, 'yes', cls]])).choice === 'yes';

const run = fn => async (...args) => {
  try { await fn(...args); } catch (e) { toast(e.message === 'Failed to fetch' ? 'No internet' : e.message); }
};

// Use the existing spelling if the same craft / location is already in the data
function listName(type, value) {
  const name = L.norm(value);
  const list = type === 'craft' ? state.ix.crafts : state.ix.locs;
  return list.find(x => x.toLowerCase() === name.toLowerCase()) || name;
}

// ---------- render ----------
function render() {
  if (!state.user) return;
  const pending = store.pendingCount();
  $('syncBtn').textContent = state.syncing ? 'Syncing…' : pending ? `${pending} not synced` : state.syncError ? state.syncError : 'Synced ✓';
  fillDropdowns();
  ({ mark: renderMark, edit: renderEdit, reports: renderReport, settings: renderSettings })[tab]();
}

// Real drop-downs, with "+ Add new" at the bottom
const ADD = '__add__';
function fillSelect(id, type, blank, value = $(id).value) {
  const names = [...(type === 'craft' ? state.ix.crafts : state.ix.locs)];
  if (value && value !== ADD && !names.includes(value)) names.push(value);
  $(id).innerHTML = `<option value="">${esc(blank)}</option>` + names.map(n => `<option value="${esc(n)}">${esc(n)}</option>`).join('')
    + `<option value="${ADD}">+ Add new…</option>`;
  $(id).value = value && value !== ADD ? value : '';
}
const DROPDOWNS = [['mLoc', 'loc', 'Choose location'], ['eLoc', 'loc', 'No change'], ['eCraft', 'craft', 'No change'], ['fCraft', 'craft', 'Choose craft']];
function fillDropdowns() {
  for (const [id, type, blank] of DROPDOWNS) fillSelect(id, type, blank);
}
async function addNewFromDropdown(id, type, blank) {
  if ($(id).value !== ADD) return;
  $(id).value = '';
  const { choice, values } = await dialog(type === 'craft' ? 'New craft' : 'New location',
    [['Cancel', 'no'], ['Add', 'yes', 'primary']], [['name', 'Name', 'text']]);
  const typed = L.norm(values.name).slice(0, 60);
  if (choice !== 'yes' || !typed) return;
  // it is remembered once an employee or an entry is saved with it
  fillSelect(id, type, blank, listName(type, typed));
}

const matchText = (q, ...fields) => !q || fields.join(' ').toLowerCase().includes(q.toLowerCase());

// ---------- mark ----------
function currentList() {
  return L.markList(state.ix, $('mDate').value, $('mShift').value, L.norm($('mLoc').value));
}

// People not marked for more than 15 days sit in a closed list, so the main list stays short
function staleGroup(rows, q, row) {
  const shown = rows.filter(r => matchText(q, r.emp.name, r.emp.sap, r.craft));
  if (!shown.length) return '';
  const open = staleOpen || q !== '' || shown.some(r => ticked.has(r.emp.id));
  return `<details class="stale" ${open ? 'open' : ''}><summary>Not marked for ${L.STALE_DAYS}+ days (${shown.length})</summary>${shown.map(row).join('')}</details>`;
}

const initials = name => String(name).trim().split(/\s+/).slice(0, 2).map(w => Array.from(w)[0] || '').join('').toUpperCase();

function renderMark() {
  const date = $('mDate').value;
  const list = currentList();
  $('mNight').hidden = $('mShift').value !== 'Night';
  $('mNight').textContent = `🌙 ${L.nightNote(date)}`;
  const q = $('mSearch').value;
  const prevName = list.prevDate === L.addDays(date, -1) ? 'yesterday' : list.prevDate ? L.showDate(list.prevDate) : '';

  const row = r => {
    const { emp, today: t, prev } = r;
    const info = t ? `${esc(t.shift)} · ${esc(t.location)}`
      : !prev && r.lastDate ? `Last marked ${L.showDate(r.lastDate)}`
      : prev ? `Last: ${prev.status}${prev.ot ? ` +${prev.ot} OT` : ''} · ${esc(prev.shift)} · ${esc(prev.location)}` : '';
    const on = ticked.has(emp.id);
    const ot = otOf.get(emp.id) ?? (t && t.ot ? t.ot : '');
    return `<div class="item mrow st-${t ? t.status : 'N'} ${on ? 'sel' : ''}"><label class="pick"><input type="checkbox" data-id="${esc(emp.id)}" ${on ? 'checked' : ''}>
      <span class="av">${esc(initials(emp.name))}</span></label>
      <b class="nm">${esc(emp.name)}</b>
      <span class="pas"><button class="pa P ${t && t.status === 'P' ? 'on' : ''}" data-pa="P" data-id="${esc(emp.id)}" aria-label="Present">P</button><button class="pa A ${t && t.status === 'A' ? 'on' : ''}" data-pa="A" data-id="${esc(emp.id)}" aria-label="Absent">A</button></span>
      <small class="info">${esc(emp.sap)} · ${esc(r.craft || 'No craft')}${info ? ' · ' + info : ''}</small>
      <input class="ot" data-ot="${esc(emp.id)}" type="number" min="0" max="24" step="0.5" inputmode="decimal" placeholder="OT" value="${esc(ot)}"></div>`;
  };
  const group = (title, rows) => {
    const shown = rows.filter(r => matchText(q, r.emp.name, r.emp.sap, r.craft));
    return shown.length ? `<div class="group">${esc(title)} (${shown.length})</div>${shown.map(row).join('')}` : '';
  };
  let html = group(`Marked ${prevName} · same shift and location`, list.here)
    + group(`Marked ${prevName} · other shift or location`, list.elsewhere)
    + group('Others', list.others)
    + staleGroup(list.stale, q, row)
    + group('Marked for this date', list.done);
  if (!html) {
    html = state.ix.emps.length ? '<p class="muted">No one matches. Add new people in Settings.</p>'
      : '<p class="card">No employees yet. Open <b>Settings → Import employees</b>.</p>';
  }
  $('mList').innerHTML = html;
  const left = list.here.length + list.elsewhere.length + list.others.length + list.stale.length;
  $('mCount').textContent = `Not marked: ${left} · Marked: ${list.done.length}`;
  const count = s => list.done.filter(r => r.today.status === s).length;
  $('mStats').innerHTML = `<div class="stat pos"><b>${count('P')}</b>Present</div><div class="stat neg"><b>${count('A')}</b>Absent</div><div class="stat todo"><b>${left}</b>To mark</div>`;
  $('mSelected').textContent = `${ticked.size} selected`;
  syncSelectAll();
}

// "Select all" = everyone shown and not yet marked for this date
function unmarkedShown() {
  const list = currentList(), q = $('mSearch').value;
  return [...list.here, ...list.elsewhere, ...list.others, ...(staleOpen || q ? list.stale : [])].filter(r => matchText(q, r.emp.name, r.emp.sap, r.craft));
}
function syncSelectAll() {
  const rows = unmarkedShown();
  $('mAll').checked = rows.length > 0 && rows.every(r => ticked.has(r.emp.id));
}

// onlyId: the P / A button on one person's row marks just that person
async function mark(status, onlyId) {
  const date = $('mDate').value;
  const shift = $('mShift').value;
  if (!date) throw new Error('Choose a date');
  if (!L.norm($('mLoc').value)) throw new Error('Choose a location at the top');
  if (!onlyId && !ticked.size) throw new Error('Tick at least one person');
  const list = currentList();
  const rows = [...list.here, ...list.elsewhere, ...list.others, ...list.stale, ...list.done]
    .filter(r => onlyId ? r.emp.id === onlyId : ticked.has(r.emp.id));
  if (!rows.length) return;
  // each person has an own OT box; the top box fills all of them. A box left alone keeps the OT already saved.
  const otFor = r => status === 'P' ? L.parseOT(otOf.get(r.emp.id) ?? r.today?.ot) : 0;
  rows.forEach(otFor);
  const again = onlyId ? 0 : rows.filter(r => r.today).length;
  if (again && !(await confirmBox(`${again} selected already marked for ${L.showDate(date)}. Update them?`, 'Update'))) return;
  if (date > today() && !(await confirmBox(`${L.showDate(date)} is a future date. Continue?`))) return;

  const location = listName('loc', $('mLoc').value);
  const changes = [];
  for (const r of rows) {
    const rec = {
      ...(r.today || { id: L.newId(uid()), type: 'att', empId: r.emp.id, date }),
      sap: r.emp.sap, name: r.emp.name, status, ot: otFor(r), shift, location, craft: r.craft, left: false
    };
    changes.push(rec);
    const emp = L.currentValues(state.ix, r.emp, rec);
    if (emp) changes.push(emp);
  }
  if (onlyId) { ticked.delete(onlyId); otOf.delete(onlyId); }
  else { ticked.clear(); otOf.clear(); $('mOT').value = ''; $('mSearch').value = ''; }
  await store.saveUndoable(`${rows.length} marked`, changes);
  toast(`${rows.length} marked ${status === 'P' ? 'present' : 'absent'}`);
}

async function doUndo() {
  const u = await store.lastUndo();
  if (!u) return toast('Nothing to undo');
  if (!(await confirmBox(`Undo the last change (${u.label})?`, 'Undo'))) return;
  await store.undo();
  toast('Undone');
}

// ---------- edit ----------
const selectedDates = () => editDates.size ? [...editDates].sort()
  : $('eFrom').value && $('eTo').value ? L.datesBetween($('eFrom').value, $('eTo').value) : [];

// With "Present only" or "Absent only", only people who have such an entry on the chosen dates are listed
function editableEmps() {
  const q = $('eSearch').value, only = $('eFilter').value, dates = new Set(selectedDates());
  let list = state.ix.emps.filter(e => matchText(q, e.name, e.sap, e.craft));
  if (only && dates.size) {
    const has = new Set(state.ix.att.filter(a => a.status === only && dates.has(a.date)).map(a => a.empId));
    list = list.filter(e => has.has(e.id));
  }
  return list;
}

function renderEdit() {
  const only = $('eFilter').value;
  $('eFilterNote').hidden = !only;
  $('eFilterNote').textContent = !only ? '' : !selectedDates().length ? 'Choose dates in step 2 to see the people.'
    : `Only ${only === 'P' ? 'present' : 'absent'} entries are shown and changed. Missing entries are not created.`;
  $('eList').innerHTML = editableEmps().map(e => `<label class="item"><input type="checkbox" data-id="${esc(e.id)}" ${editSel.has(e.id) ? 'checked' : ''}>
    <span class="grow">${esc(e.name)}<small>${esc(e.sap)} · ${esc(e.craft)}${e.active === false ? ' · left' : ''}</small></span></label>`).join('') || '<p class="muted">No employees.</p>';
  $('eChips').innerHTML = [...editDates].sort().map(d => `<button data-date="${d}">${L.showDate(d)} ✕</button>`).join('');
  const dates = selectedDates();
  const night = dates.length === 1 && $('eShift').value !== 'Day';
  const wanted = new Set(dates);
  const found = state.ix.att.filter(a => editSel.has(a.empId) && wanted.has(a.date) && state.ix.empById.has(a.empId) && (!$('eFilter').value || a.status === $('eFilter').value))
    .sort((a, b) => a.date.localeCompare(b.date) || state.ix.empById.get(a.empId).name.localeCompare(state.ix.empById.get(b.empId).name));
  const hasNight = $('eShift').value === 'Night' || found.some(a => a.shift === 'Night');
  $('eNight').hidden = !hasNight;
  $('eNight').textContent = night ? `🌙 ${L.nightNote(dates[0])}` : '🌙 Night shift dates are the day the shift starts. It ends the next day.';
  $('ePreview').innerHTML = found.slice(0, 300).map(a => `<div class="item"><span class="grow">${esc(state.ix.empById.get(a.empId).name)}
    <small>${L.showDate(a.date)} · ${esc(a.shift)} · ${esc(a.location)} · ${esc(a.craft)}</small></span>
    <span class="badge ${a.status}">${a.status}${a.ot ? ` +${a.ot}` : ''}</span></div>`).join('')
    || '<p class="muted">Select employees and dates.</p>';
  if (found.length > 300) $('ePreview').innerHTML += `<p class="muted">${found.length - 300} more not shown.</p>`;
}

async function bulk(remove) {
  const empIds = [...editSel].filter(id => state.ix.empById.has(id));
  const dates = selectedDates();
  if (!empIds.length) throw new Error('Select employees');
  if (!dates.length) throw new Error('Select dates (From must not be after To)');
  const change = {};
  if (!remove) {
    if ($('eStatus').value) change.status = $('eStatus').value;
    if ($('eOT').value !== '') change.ot = L.parseOT($('eOT').value);
    if ($('eShift').value) change.shift = $('eShift').value;
    for (const [field, type, input] of [['location', 'loc', 'eLoc'], ['craft', 'craft', 'eCraft']]) {
      const name = listName(type, $(input).value);
      if (name) change[field] = name;
    }
    if (!Object.keys(change).length) throw new Error('Choose what to change');
    if ($('eCreate').checked && $('eFilter').value) throw new Error('Missing entries cannot be created while only present or absent entries are shown');
    if ($('eCreate').checked && !change.status) throw new Error('Choose a status to create missing entries');
  }
  const plan = L.planBulk(state.ix, { empIds, dates, change, createMissing: $('eCreate').checked, remove, onlyStatus: $('eFilter').value }, uid());
  if (!plan.records.length) throw new Error(plan.skipped ? 'No entries on these dates' : 'Nothing to change');
  const text = `${remove ? 'DELETE' : 'Change'} ${plan.records.length} entries?\n${empIds.length} employee(s), ${dates.length} date(s).`
    + (plan.skipped ? `\n${plan.skipped} missing entries will be skipped.` : '');
  if (!(await confirmBox(text, remove ? 'Delete' : 'Apply', remove ? 'danger' : 'primary'))) return;
  const changes = [];
  const current = new Map();
  for (const rec of plan.records) {
    changes.push(rec);
    // if the newest entry of a person changes, that becomes their current craft / location / shift
    if (!remove) {
      const emp = L.currentValues(state.ix, state.ix.empById.get(rec.empId), rec);
      if (emp && (!current.has(rec.empId) || rec.date > current.get(rec.empId).date)) current.set(rec.empId, { date: rec.date, emp });
    }
  }
  changes.push(...[...current.values()].map(c => c.emp));
  await store.saveUndoable(`${plan.records.length} entries ${remove ? 'deleted' : 'edited'}`, changes);
  for (const id of ['eStatus', 'eOT', 'eShift', 'eLoc', 'eCraft']) $(id).value = '';
  $('eCreate').checked = false;
  render();
  toast('Done. Use Undo if it was a mistake.');
}

// ---------- reports ----------
const oldNote = start => start < L.addDays(today(), -L.KEEP_DAYS)
  ? [`WARNING: only the last ${L.KEEP_DAYS} days are downloaded from cloud. Older entries may be missing on this phone.`] : [];

function reportData() {
  const filter = { shift: $('rShift').value, location: $('rLoc').value, craft: $('rCraft').value };
  const strengthOnly = $('rView2').value === 'strength' && $('rType').value !== 'person';
  const sub = `Shift: ${filter.shift || 'All'}   Location: ${filter.location || 'All'}   Craft: ${filter.craft || 'All'}`
    + (strengthOnly ? '   Strength by craft only' : '');
  // strength: number of employees in each craft, with present, absent and total
  // (a daily report has no Persons column: each person has one entry a day, so it would equal Total)
  const strength = (groups, persons, t, daily) => {
    const keep = (row, i) => !daily || i !== 1;
    return {
      title: 'Strength by craft', widths: daily ? [4, 2, 2, 2, 2] : [4, 2, 2, 2, 2, 2],
      head: ['Craft', 'Persons', 'Present', 'Absent', 'Total', 'OT hrs'].filter(keep),
      rows: groups.map(g => [g.name, g.people, g.p, g.a, g.p + g.a, g.ot].filter(keep)),
      total: ['TOTAL', persons, t.p, t.a, t.p + t.a, t.ot].filter(keep)
    };
  };
  const by = `Name: ${state.user.name || '-'}   SAP ID: ${state.user.sapId || '-'}`;
  if ($('rType').value === 'daily') {
    const date = $('rDate').value;
    if (!date) return null;
    const r = L.dailyReport(state.ix, date, filter);
    const notes = [by, sub, ...oldNote(date)];
    if (r.rows.some(x => x.shift === 'Night')) notes.push(L.nightNote(date));
    const t = r.total;
    return {
      file: `attendance_${date}${strengthOnly ? '_strength' : ''}`, title: `Daily attendance - ${L.showDate(date)}`, notes, empty: !r.rows.length,
      tables: strengthOnly ? [strength(r.byCraft, r.rows.length, t, true)] : [
        { title: 'Summary', head: ['Location', 'Shift', 'Craft', 'Present', 'Absent', 'Total', 'OT hrs'], widths: [4, 2, 4, 2, 2, 2, 2],
          rows: r.summary.map(s => [s.location, s.shift, s.craft, s.p, s.a, s.p + s.a, s.ot]), total: ['TOTAL', '', '', t.p, t.a, t.p + t.a, t.ot] },
        { title: 'Details', head: ['SAP ID', 'Name', 'Craft', 'Location', 'Shift', 'Status', 'OT hrs'], widths: [3, 5, 3, 3, 2, 2, 2],
          rows: r.rows.map(x => [x.emp.sap, x.emp.name, x.craft, x.location, x.shift, x.status === 'P' ? 'Present' : 'Absent', x.ot]),
          total: ['TOTAL', `${r.rows.length} persons`, '', '', '', `P ${t.p} / A ${t.a}`, t.ot] }
      ]
    };
  }
  if ($('rType').value === 'person') {
    const emp = state.ix.empById.get($('rEmp').value);
    let from = $('rFrom').value, to = $('rTo').value;
    if (!emp || !from || !to) return null;
    if (from > to) [from, to] = [to, from];
    const r = L.rangeReport(state.ix, from, to, { empId: emp.id });
    const t = r.total;
    return {
      file: `employee_${emp.sap.replace(/[^\w-]/g, '_')}_${from}_to_${to}`, title: `${emp.name} (${emp.sap})`,
      notes: [by, `Period: ${L.showDate(from)} to ${L.showDate(to)}   Craft: ${emp.craft || '-'}${emp.active === false ? '   (left)' : ''}`,
        'Only marked days are listed.', ...oldNote(from)], empty: !r.rows.length,
      tables: [
        { title: 'Total', head: ['Present days', 'Absent days', 'Days marked', 'OT hrs'], widths: [3, 3, 3, 2],
          rows: [], total: [t.p, t.a, r.rows.length, t.ot] },
        { title: 'Date by date', head: ['Date', 'Location', 'Shift', 'Craft', 'Status', 'OT hrs'], widths: [3, 3, 2, 3, 2, 2],
          rows: r.rows.map(x => [L.showDate(x.date), x.location, x.shift, x.craft, x.status === 'P' ? 'Present' : 'Absent', x.ot]),
          total: ['TOTAL', '', '', '', `P ${t.p} / A ${t.a}`, t.ot] }
      ]
    };
  }
  if ($('rType').value === 'range') {
    let from = $('rFrom').value, to = $('rTo').value;
    if (!from || !to) return null;
    if (from > to) [from, to] = [to, from];
    const r = L.rangeReport(state.ix, from, to, filter);
    const t = r.total;
    return {
      file: `attendance_${from}_to_${to}${strengthOnly ? '_strength' : ''}`, title: `Attendance ${L.showDate(from)} to ${L.showDate(to)}`,
      notes: [by, sub, ...oldNote(from)], empty: !r.rows.length,
      tables: strengthOnly ? [strength(r.byCraft, r.people.length, t)] : [
        { title: 'Total for each person', head: ['SAP ID', 'Name', 'Craft', 'Present', 'Absent', 'Total', 'OT hrs'], widths: [3, 5, 3, 2, 2, 2, 2],
          rows: r.people.map(x => [x.emp.sap, x.emp.name, x.craft, x.p, x.a, x.p + x.a, x.ot]),
          total: ['TOTAL', `${r.people.length} persons`, '', t.p, t.a, t.p + t.a, t.ot] },
        { title: 'Date by date', head: ['Date', 'SAP ID', 'Name', 'Craft', 'Location', 'Shift', 'Status', 'OT hrs'], widths: [3, 3, 5, 3, 3, 2, 2, 2],
          rows: r.rows.map(x => [L.showDate(x.date), x.emp.sap, x.emp.name, x.craft, x.location, x.shift, x.status === 'P' ? 'Present' : 'Absent', x.ot]),
          total: ['TOTAL', '', `${r.rows.length} entries`, '', '', '', `P ${t.p} / A ${t.a}`, t.ot] }
      ]
    };
  }
  const month = $('rMonth').value;
  if (!month) return null;
  const r = L.monthlyReport(state.ix, month, filter);
  const days = Array.from({ length: r.days }, (_, i) => String(i + 1));
  const totals = (title, label, groups) => ({
    title, head: [label, 'Persons', 'Present', 'Absent', 'Total', 'OT hrs'], widths: [4, 2, 2, 2, 2, 2],
    rows: groups.map(g => [g.name, g.people, g.p, g.a, g.p + g.a, g.ot]),
    total: ['TOTAL', r.rows.length, r.total.p, r.total.a, r.total.p + r.total.a, r.total.ot]
  });
  return {
    file: `monthly_${month}${strengthOnly ? '_strength' : ''}`, title: `Monthly attendance - ${L.showDate(month + '-01').slice(3)}`,
    notes: [by, sub, ...oldNote(`${month}-01`), 'P = present, A = absent, +n = overtime hours. Last row of the sheet = number present each day. Total = days marked (present + absent). In totals, Present and Absent are days. Night shift is dated on the day it starts.'], empty: !r.rows.length,
    tables: strengthOnly ? [strength(r.byCraft, r.rows.length, r.total)] : [{ title: '', head: ['SAP ID', 'Name', 'Craft', ...days, 'P', 'A', 'Total', 'OT'], widths: [6, 10, 7, ...days.map(() => 2.7), 2.5, 2.5, 3, 3],
      rows: r.rows.map(x => [x.emp.sap, x.emp.name, x.craft, ...x.cells, x.p, x.a, x.p + x.a, x.ot]),
      total: ['TOTAL', `${r.rows.length} persons`, '', ...r.total.cells, r.total.p, r.total.a, r.total.p + r.total.a, r.total.ot] },
      totals('Total by location', 'Location', r.byLocation), totals('Total by craft', 'Craft', r.byCraft)]
  };
}

// One box to find an employee: type, then tap the name in the list under it
const empLabel = e => `${e.name} · ${e.sap}${e.active === false ? ' (left)' : ''}`;
function showPicker() {
  const chosen = state.ix.empById.get($('rEmp').value);
  const q = chosen && $('rFind').value === empLabel(chosen) ? '' : $('rFind').value;
  const list = state.ix.emps.filter(e => matchText(q, e.name, e.sap)).sort((a, b) => a.name.localeCompare(b.name));
  $('rList').innerHTML = list.map(e => `<button type="button" data-id="${esc(e.id)}">${esc(empLabel(e))}</button>`).join('')
    || '<p class="muted">No match</p>';
  $('rList').hidden = false;
}

function renderReport() {
  const inEntries = field => [...new Set(state.ix.att.map(a => a[field]).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  for (const [id, used] of [['rLoc', inEntries('location')], ['rCraft', inEntries('craft')]]) {
    const chosen = $(id).value;
    $(id).innerHTML = '<option value="">All</option>' + used.map(n => `<option>${esc(n)}</option>`).join('');
    $(id).value = used.includes(chosen) ? chosen : '';
  }
  const type = $('rType').value;
  const person = type === 'person';
  const chosen = state.ix.empById.get($('rEmp').value);
  if (chosen && document.activeElement !== $('rFind')) $('rFind').value = empLabel(chosen);
  $('rFindWrap').hidden = !person;
  for (const id of ['rShift', 'rLoc', 'rCraft', 'rView2']) $(id).parentElement.hidden = person;
  $('rDateWrap').hidden = type !== 'daily';
  $('rFromWrap').hidden = $('rToWrap').hidden = type !== 'range' && !person;
  $('rMonthWrap').hidden = type !== 'monthly';
  const d = reportData();
  if (!d || d.empty) { $('rView').innerHTML = `<p class="muted">${person && !chosen ? 'Choose an employee.' : 'No entries.'}</p>`; return; }
  const tr = (row, cls = '') => `<tr class="${cls}">${row.map(c => `<td>${esc(c)}</td>`).join('')}</tr>`;
  $('rView').innerHTML = `<h2>${esc(d.title)}</h2>` + d.notes.map(n => `<p class="muted">${esc(n)}</p>`).join('')
    + d.tables.map(t => `<h2>${esc(t.title)}</h2><table><tr>${t.head.map(h => `<th>${esc(h)}</th>`).join('')}</tr>
      ${t.rows.map(row => tr(row)).join('')}${tr(t.total, 'total')}</table>`).join('');
}

function exportReport(kind) {
  const d = reportData();
  if (!d || d.empty) throw new Error('No entries to export');
  if (kind === 'pdf') return download(makePdf(d.title, d.notes, d.tables.map(t => ({ ...t, rows: [...t.rows, t.total] }))), `${d.file}.pdf`, 'application/pdf');
  const sheets = d.tables.map(t => {
    const top = [[d.title], ...d.notes.map(n => [n]), []];
    return { name: (t.title || 'Monthly').slice(0, 31), rows: [...top, t.head, ...t.rows, t.total], bold: [0, top.length, top.length + t.rows.length + 1],
      widths: t.widths.map((w, i) => t.head.length > 20 ? (i === 1 ? 24 : i === 0 || i === 2 ? 14 : 6) : w * 5) };
  });
  download(makeXlsx(sheets), `${d.file}.xlsx`, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
}

// ---------- settings ----------
function renderSettings() {
  const q = $('sSearch').value;
  $('sList').innerHTML = state.ix.emps.filter(e => matchText(q, e.name, e.sap, e.craft)).map(e => `<div class="item">
    <span class="grow">${esc(e.name)}<small>${esc(e.sap)} · ${esc(e.craft || 'No craft')}${e.active === false ? ' · <b>left</b>' : ''}</small></span>
    <button data-edit="${esc(e.id)}">Edit</button><button data-toggle="${esc(e.id)}">${e.active === false ? 'Rejoin' : 'Left'}</button>
    <button class="danger" data-delete="${esc(e.id)}">Delete</button></div>`).join('') || '<p class="muted">No employees.</p>';
  $('who').textContent = `Logged in as ${state.user.email}`;
  if (document.activeElement !== $('myName') && document.activeElement !== $('mySap')) {
    $('myName').value = state.user.name || '';
    $('mySap').value = state.user.sapId || '';
  }
  renderLists();
  $('autoSync').checked = store.autoSync();
  $('appVersion').textContent = `Version ${APP_VERSION}`;
}

// Craft and location lists. A name added here is kept on this phone; once used it is part of the data.
const LISTS = [['craft', 'craftForm', 'craftNew', 'craftList', 'crafts', 'craft'], ['loc', 'locForm', 'locNew', 'locList', 'locs', 'location']];
function renderLists() {
  for (const [, , , listId, key] of LISTS) {
    $(listId).innerHTML = state.ix[key].map(n => `<div class="item"><span class="grow">${esc(n)}</span>
      <button class="danger" data-remove="${esc(n)}">Delete</button></div>`).join('') || '<p class="muted">Nothing yet.</p>';
  }
}
const marks = (type, name) => state.ix.added.filter(r => r.type === type && r.name.toLowerCase() === name.toLowerCase());
async function addToList(type, input, key) {
  const name = L.norm($(input).value).slice(0, 60);
  if (!name) throw new Error('Type a name first');
  if (state.ix[key].some(x => x.toLowerCase() === name.toLowerCase())) throw new Error(`${name} is already in the list`);
  $(input).value = '';
  await store.save([...marks(type, name).map(r => ({ ...r, deleted: true })), { id: L.newId(uid()), type, name }]);
  toast('Added');
}
// Delete a craft or location from the lists. Attendance already saved is not changed.
async function removeFromList(type, name) {
  const field = type === 'craft' ? 'craft' : 'location';
  const same = r => L.norm(r[field]).toLowerCase() === name.toLowerCase();
  const people = state.ix.emps.filter(same);
  const entries = state.ix.att.filter(same).length;
  const text = `Delete "${name}" from the list?`
    + (people.length ? `\n${people.length} employee(s) have it now. Their ${field} will become empty.` : '')
    + (entries ? `\n${entries} old entries keep it in reports.` : '');
  if (!(await confirmBox(text, 'Delete', 'danger'))) return;
  if (type === 'loc' && $('mLoc').value.toLowerCase() === name.toLowerCase()) { $('mLoc').value = ''; rememberTop(); }
  for (const id of ['eCraft', 'eLoc', 'fCraft']) if ($(id).value.toLowerCase() === name.toLowerCase()) $(id).value = '';
  await store.save([
    ...marks(type, name).map(r => ({ ...r, deleted: true })),
    ...people.map(e => ({ ...e, [field]: '' })),
    ...(entries ? [{ id: L.newId(uid()), type, name, hidden: true }] : [])
  ]);
  toast('Deleted');
}

// Delete a person: the name and the attendance entries on this phone (and the same ones in cloud)
async function deleteEmployee(id) {
  const emp = state.ix.empById.get(id);
  const entries = state.ix.att.filter(a => a.empId === id);
  const text = `Delete ${emp.sap} ${emp.name}?`
    + (entries.length ? `\n\nThis also DELETES ${entries.length} attendance entries, from phone and cloud.\n\nIf the person only left and you want to keep the records, press Cancel and use "Left".` : '');
  if (!(await confirmBox(text, 'Delete', 'danger'))) return;
  ticked.delete(id);
  editSel.delete(id);
  if ($('fId').value === id) resetEmpForm();
  await store.saveUndoable(`${emp.name} deleted`, // a deleted entry without a name tells other phones that the person was deleted
    [...entries.map(a => ({ ...a, name: '', deleted: true })), { ...emp, deleted: true }]);
  toast('Deleted. Undo is on the Mark and Edit pages.');
}

function resetEmpForm() {
  $('empForm').reset();
  $('fId').value = '';
  $('fCraft').value = '';
  $('fSave').textContent = 'Add employee';
  $('fCancel').hidden = true;
}

async function saveEmployee() {
  const old = state.ix.empById.get($('fId').value);
  const sap = L.norm($('fSap').value), name = L.norm($('fName').value);
  if (!sap || !name) throw new Error('SAP ID and name are needed');
  if (state.ix.emps.some(e => e.id !== old?.id && L.sapKey(e.sap) === L.sapKey(sap))) throw new Error(`SAP ID ${sap} already exists`);
  const craft = listName('craft', $('fCraft').value);
  if (old && (old.sap !== sap || old.name !== name)) {
    const n = state.ix.att.filter(a => a.empId === old.id).length;
    if (!(await confirmBox(`Correct ${old.sap} ${old.name} to ${sap} ${name}?\n${n} entries will show the new details.`, 'Correct'))) return;
  }
  const emp = old ? { ...old, sap, name, craft } : { id: L.newId(uid()), type: 'emp', sap, name, craft, active: true, shift: 'Day', location: '' };
  await store.save([emp]);
  resetEmpForm();
  render();
  toast('Saved');
}

function previewImport(rows) {
  importPlan = L.planImport(rows, state.ix);
  const count = s => importPlan.filter(r => r.state === s).length;
  const bad = importPlan.length - count('new') - count('exists');
  $('iResult').innerHTML = `<p class="muted">${count('new')} new · ${count('exists')} already exist · ${bad} with problems (skipped)</p>`
    + importPlan.map(r => `<div class="item"><span class="grow">${esc(r.name || '—')}<small>${esc(r.sap || '—')} · ${esc(r.craft)}</small></span><small>${esc(r.state)}</small></div>`).join('');
  $('iRun').disabled = !(count('new') || count('exists'));
}

async function runImport() {
  const changes = [];
  const crafts = new Map(state.ix.crafts.map(c => [c.toLowerCase(), c]));
  const craftName = v => {
    if (v && !crafts.has(v.toLowerCase())) crafts.set(v.toLowerCase(), v);
    return v ? crafts.get(v.toLowerCase()) : '';
  };
  let n = 0;
  for (const r of importPlan) {
    const sap = r.sap.slice(0, 30), name = r.name.slice(0, 80), craft = r.craft.slice(0, 60);
    if (r.state === 'new') changes.push({ id: L.newId(uid()), type: 'emp', sap, name, craft: craftName(craft), active: true, shift: 'Day', location: '' });
    else if (r.state === 'exists' && $('iUpdate').checked) {
      const c = craftName(craft) || r.old.craft;
      if (name === r.old.name && c === r.old.craft) continue;
      changes.push({ ...r.old, name, craft: c });
    } else continue;
    n++;
  }
  if (!n) throw new Error('Nothing new to import');
  await store.save(changes);
  importPlan = [];
  $('iText').value = '';
  $('iFile').value = '';
  $('iResult').innerHTML = '';
  $('iRun').disabled = true;
  toast(`${n} employees imported`);
}

// ---------- account ----------
async function logout() {
  await store.sync();
  if (!state.user) return;
  let n = store.pendingCount();
  const only = store.phoneOnly();
  const lost = only ? `\n\n${only} employee(s) have no attendance yet. They are saved only on this phone and will be removed.` : '';
  if (!n) {
    if (await confirmBox(`Log out? Data on this phone will be removed. Only the last ${L.KEEP_DAYS} days come back from cloud.${lost}`, 'Log out')) await store.wipeAndSignOut();
    return;
  }
  const { choice } = await dialog(`${n} records are NOT synced and will be lost if you log out.${lost}`,
    [['Cancel', 'no'], ['Sync now', 'sync', 'primary'], ['Log out anyway', 'force', 'danger']]);
  if (choice === 'sync') {
    await store.sync();
    if (!state.user) return;
    n = store.pendingCount();
    if (n) return toast(`Could not sync: ${state.syncError || 'try again'}`);
    await store.wipeAndSignOut();
  } else if (choice === 'force' && await confirmBox(`Really delete ${n} unsynced records?`, 'Delete and log out', 'danger')) {
    await store.wipeAndSignOut();
  }
}

async function destroy(action) {
  const account = action === 'delete-account';
  const { choice, values } = await dialog(
    account ? 'Delete your ACCOUNT and everything in it, from cloud and phone. This cannot be undone.'
      : 'Delete ALL employees, lists and attendance, from cloud and phone. Your login stays. This cannot be undone.',
    [['Cancel', 'no'], ['Delete', 'yes', 'danger']], [['password', 'Your password', 'password'], ['word', 'Type DELETE', 'text']]);
  if (choice !== 'yes') return;
  if (values.word.trim() !== 'DELETE') throw new Error('Type DELETE to confirm');
  const data = await store.api(`account?action=${action}`, { password: values.password });
  if (account) await store.wipeAndSignOut();
  else {
    await store.wipeData(data.epoch);
    ticked.clear(); editSel.clear(); $('mLoc').value = '';
    render();
  }
  toast('Deleted');
}

// ---------- login ----------
function showAuth() {
  $('appView').hidden = true;
  $('authView').hidden = false;
  $('authForm').reset();
  $('authError').textContent = '';
}
function setRegister(on) {
  registering = on;
  $('regExtra').hidden = !on;
  $('authTitle').textContent = on ? 'Create account' : 'Log in';
  $('authSubmit').textContent = on ? 'Create account' : 'Log in';
  $('authSwitch').textContent = on ? 'I already have an account' : 'Create a new account';
  $('authError').textContent = '';
}

async function submitAuth() {
  const email = $('authEmail').value.trim(), password = $('authPass').value;
  if (registering && password !== $('authPass2').value) throw new Error('Passwords do not match');
  $('authSubmit').disabled = true;
  try {
    const name = L.norm($('authName').value), sapId = L.norm($('authSap').value);
    if (registering && (!name || !sapId)) throw new Error('Enter your name and SAP ID');
    const data = await store.api(`auth?action=${registering ? 'register' : 'login'}`, { email, password, name, sapId });
    const session = { token: data.token, user: data.user };
    await store.open(session);
    store.saveSession();
    await enter();
  } finally { $('authSubmit').disabled = false; }
}

async function enter() {
  $('authView').hidden = true;
  $('appView').hidden = false;
  $('expired').hidden = true;
  ticked.clear(); editSel.clear(); editDates.clear();
  for (const id of ['mDate', 'eFrom', 'eTo', 'rDate', 'rTo']) $(id).value = today();
  $('rFrom').value = `${today().slice(0, 7)}-01`;
  $('rMonth').value = today().slice(0, 7);
  let last = {};
  try { last = JSON.parse(localStorage.getItem(`team_att_top_${uid()}`)) || {}; } catch { /* ignore */ }
  $('mShift').value = last.shift || 'Day';
  fillSelect('mLoc', 'loc', 'Choose location', last.location || '');
  render();
  if (store.autoSync()) store.sync();
}

const rememberTop = () => {
  try { localStorage.setItem(`team_att_top_${uid()}`, JSON.stringify({ shift: $('mShift').value, location: $('mLoc').value })); } catch { /* ignore */ }
};

// ---------- events ----------
const on = (id, ev, fn) => $(id).addEventListener(ev, run(fn));
const submit = (id, fn) => $(id).addEventListener('submit', e => { e.preventDefault(); run(fn)(); });

submit('authForm', async () => {
  try { await submitAuth(); } catch (e) { $('authError').textContent = e.message === 'Failed to fetch' ? 'No internet' : e.message; }
});
on('authSwitch', 'click', () => setRegister(!registering));

document.querySelector('nav').addEventListener('click', e => {
  const name = e.target.dataset.tab;
  if (!name) return;
  tab = name;
  for (const b of document.querySelectorAll('nav button')) b.classList.toggle('on', b.dataset.tab === name);
  for (const t of ['mark', 'edit', 'reports', 'settings']) $(`tab-${t}`).hidden = t !== name;
  scrollTo(0, 0);
  render();
});
on('syncBtn', 'click', async () => { const ok = await store.sync(); toast(ok ? 'Synced' : state.syncError || 'Not synced yet'); });
on('reloginBtn', 'click', async () => {
  const { choice, values } = await dialog(`Password for ${state.user.email}`, [['Cancel', 'no'], ['Log in', 'yes', 'primary']], [['password', 'Password', 'password']]);
  if (choice !== 'yes') return;
  const data = await store.api('auth?action=login', { email: state.user.email, password: values.password });
  if (data.user.id !== uid()) throw new Error('This email now belongs to a new account. Log out first.');
  state.token = data.token;
  store.saveSession();
  $('expired').hidden = true;
  await store.sync();
});

for (const id of ['mDate', 'mShift']) on(id, 'change', () => { if (!$('mDate').value) $('mDate').value = today(); ticked.clear(); staleOpen = false; rememberTop(); renderMark(); });
for (const [id, type, blank] of DROPDOWNS) {
  on(id, 'change', async () => {
    await addNewFromDropdown(id, type, blank);
    if (id === 'mLoc') { ticked.clear(); rememberTop(); renderMark(); }
  });
}
on('mSearch', 'input', renderMark);
// OT for everyone: fills every person's box. A person's own box can then be changed.
on('mOT', 'input', () => {
  const value = $('mOT').value;
  for (const e of state.ix.emps) value === '' ? otOf.delete(e.id) : otOf.set(e.id, value);
  for (const box of $('mList').querySelectorAll('input.ot')) box.value = value;
});
on('mList', 'input', e => {
  const id = e.target.dataset.ot;
  if (!id) return;
  otOf.set(id, e.target.value); // an emptied box means 0 OT
});
on('mList', 'click', e => {
  const b = e.target.closest('button.pa');
  if (b) return mark(b.dataset.pa, b.dataset.id);
});
on('mList', 'change', e => {
  // OT typed for someone already marked present is saved when the box is left
  const otId = e.target.dataset.ot;
  if (otId) {
    const l = currentList();
    const r = l.done.find(x => x.emp.id === otId);
    if (r && r.today.status === 'P' && String(r.today.ot || '') !== String(L.parseOT(e.target.value) || '')) return mark('P', otId);
    return;
  }
  const id = e.target.dataset.id;
  if (!id || e.target.type !== 'checkbox') return;
  e.target.checked ? ticked.add(id) : ticked.delete(id);
  e.target.closest('.mrow')?.classList.toggle('sel', e.target.checked);
  $('mSelected').textContent = `${ticked.size} selected`;
  syncSelectAll();
});
// remember whether the 15+ days list is open
$('mList').addEventListener('click', e => {
  if (!e.target.closest('.stale > summary')) return;
  staleOpen = !e.target.closest('details').open;
  setTimeout(syncSelectAll);
});
on('mAll', 'change', () => {
  if ($('mAll').checked) for (const r of unmarkedShown()) ticked.add(r.emp.id);
  else ticked.clear();
  renderMark();
});
on('mSelectPrev', 'click', () => {
  const list = currentList();
  const present = list.here.filter(r => r.prev.status === 'P');
  if (!present.length) return toast('No one from yesterday left for this shift and location');
  for (const r of present) ticked.add(r.emp.id);
  renderMark();
});
on('mPresent', 'click', () => mark('P'));
on('mAbsent', 'click', () => mark('A'));
on('mUndo', 'click', doUndo);

on('eSearch', 'input', renderEdit);
on('eFilter', 'change', renderEdit);
on('eList', 'change', e => { e.target.checked ? editSel.add(e.target.dataset.id) : editSel.delete(e.target.dataset.id); renderEdit(); });
on('eAll', 'click', () => { for (const e of editableEmps()) editSel.add(e.id); renderEdit(); });
on('eNone', 'click', () => { editSel.clear(); renderEdit(); });
for (const id of ['eFrom', 'eTo', 'eShift']) on(id, 'change', renderEdit);
on('eAdd', 'click', () => { if ($('eOne').value) editDates.add($('eOne').value); $('eOne').value = ''; renderEdit(); });
on('eChips', 'click', e => { if (e.target.dataset.date) { editDates.delete(e.target.dataset.date); renderEdit(); } });
on('eApply', 'click', () => bulk(false));
on('eDelete', 'click', () => bulk(true));
on('eUndo', 'click', doUndo);

on('rFind', 'focus', () => { $('rFind').select(); showPicker(); });
on('rFind', 'click', showPicker);
on('rFind', 'input', () => { $('rEmp').value = ''; renderReport(); showPicker(); });
on('rList', 'click', e => {
  const id = e.target.closest('button')?.dataset.id;
  if (!id) return;
  $('rEmp').value = id;
  $('rList').hidden = true;
  $('rFind').blur();
  renderReport();
});
document.addEventListener('click', e => { if (!e.target.closest('#rFindWrap')) $('rList').hidden = true; });
for (const id of ['rType', 'rDate', 'rFrom', 'rTo', 'rMonth', 'rShift', 'rLoc', 'rCraft', 'rView2']) on(id, 'change', renderReport);
on('rXlsx', 'click', () => exportReport('xlsx'));
on('rPdf', 'click', () => exportReport('pdf'));

submit('empForm', saveEmployee);
on('fCancel', 'click', resetEmpForm);
on('sSearch', 'input', renderSettings);
on('sList', 'click', async e => {
  const { edit, toggle, delete: gone } = e.target.dataset;
  if (gone) return deleteEmployee(gone);
  if (edit) {
    const emp = state.ix.empById.get(edit);
    $('fId').value = emp.id; $('fSap').value = emp.sap; $('fName').value = emp.name; fillSelect('fCraft', 'craft', 'Choose craft', emp.craft);
    $('fSave').textContent = 'Save changes';
    $('fCancel').hidden = false;
    $('empForm').scrollIntoView({ block: 'center' });
  } else if (toggle) {
    const emp = state.ix.empById.get(toggle);
    const leaving = emp.active !== false;
    // the mark is kept on the person's latest entry, so it also reaches the cloud
    const latest = state.ix.att.filter(a => a.empId === emp.id).sort((a, b) => b.date.localeCompare(a.date))[0];
    await store.save([...(latest ? [{ ...latest, left: leaving }] : []), { ...emp, active: !leaving }]);
    ticked.delete(toggle);
  }
});
on('iPreview', 'click', () => previewImport(L.parseDelimited($('iText').value)));
on('iFile', 'change', async () => {
  const f = $('iFile').files[0];
  if (!f) return;
  if (f.size > 5e6) throw new Error('File is too large');
  previewImport(/\.xlsx$/i.test(f.name) ? await readXlsx(await f.arrayBuffer()) : L.parseDelimited(await f.text()));
});
on('iRun', 'click', runImport);
on('iTemplate', 'click', () => download(makeXlsx([{ name: 'Employees', rows: [['SAP ID', 'Name', 'Craft']], bold: [0], widths: [14, 30, 20] }]),
  'employees_template.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'));

submit('passForm', async () => {
  if ($('pNew').value !== $('pNew2').value) throw new Error('New passwords do not match');
  const data = await store.api('account?action=change-password', { password: $('pOld').value, newPassword: $('pNew').value });
  state.token = data.token;
  store.saveSession();
  $('passForm').reset();
  toast('Password changed');
});
on('logoutBtn', 'click', logout);
on('delData', 'click', () => destroy('delete-data'));
on('delAccount', 'click', () => destroy('delete-account'));

for (const [type, form, input, listId, key] of LISTS) {
  submit(form, () => addToList(type, input, key));
  on(listId, 'click', e => { if (e.target.dataset.remove) return removeFromList(type, e.target.dataset.remove); });
}

submit('myForm', async () => {
  const data = await store.api('account?action=profile', { name: $('myName').value, sapId: $('mySap').value });
  Object.assign(state.user, data.profile);
  store.saveSession();
  toast('Saved');
});

// ---------- sync buttons ----------
on('upBtn', 'click', async () => {
  const n = store.pendingCount();
  await store.sync('up');
  toast(state.syncError || (n ? `Uploaded ${n - store.pendingCount()} records` : 'Nothing to upload'));
});
on('downBtn', 'click', async () => {
  await store.sync('down');
  toast(state.syncError || 'Downloaded from cloud');
});
// ---------- day / night ----------
const THEME = 'team_att_theme';
const themePref = () => { try { return localStorage.getItem(THEME) || 'auto'; } catch { return 'auto'; } };
const isNight = () => { const p = themePref(); return p === 'night' || (p === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches); };
function applyTheme() {
  const p = themePref(), root = document.documentElement;
  p === 'auto' ? root.removeAttribute('data-theme') : root.setAttribute('data-theme', p);
  document.querySelector('meta[name="theme-color"]').setAttribute('content', isNight() ? '#0b1220' : '#ffffff');
  $('themeBtn').textContent = isNight() ? '☀️' : '🌙';
  $('theme').value = p;
}
function setTheme(p) { try { localStorage.setItem(THEME, p); } catch { /* private mode */ } applyTheme(); }
on('theme', 'change', () => setTheme($('theme').value));
on('themeBtn', 'click', () => setTheme(isNight() ? 'day' : 'night'));
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);
applyTheme();

on('autoSync', 'change', () => { store.setAutoSync($('autoSync').checked); if ($('autoSync').checked) store.sync(); });

// ---------- install ----------
// No install button. When the app is not installed, the phone's own install window opens by itself.
// Browsers only allow that window after a touch, so it opens on the first tap anywhere.
let installEvent = null;
let installAsked = false;
const installed = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
function installNote(text) {
  $('installNote').textContent = `${text} (tap to close)`;
  $('installNote').hidden = false;
}
addEventListener('beforeinstallprompt', e => {
  e.preventDefault();
  installEvent = e;
  if (!installAsked) installNote('Not installed yet. Touch the screen to see the install window.');
});
addEventListener('click', () => {
  if (!installEvent || installAsked) return;
  installAsked = true;
  $('installNote').hidden = true;
  installEvent.prompt().catch(() => {});
  installEvent = null;
}, true);
addEventListener('appinstalled', () => { installEvent = null; installAsked = true; $('installNote').hidden = true; toast('App installed'); });
$('installNote').addEventListener('click', () => { $('installNote').hidden = true; });

// If the browser has not offered installing, say what to do, or what is broken
async function explainInstall() {
  if (installed() || installEvent || installAsked || !navigator.onLine) return;
  if (/iphone|ipad|ipod/i.test(navigator.userAgent)) return installNote('To install on iPhone: open in Safari, tap Share, then "Add to Home Screen".');
  for (const file of ['manifest.json', 'icon-192.png', 'icon-512.png', 'service-worker.js']) {
    const res = await fetch(`${file}?v=${Date.now()}`, { credentials: 'same-origin' }).catch(() => null);
    if (res && !res.ok) return installNote(`Cannot install: the server gives error ${res.status} for ${file}.`);
  }
  installNote('To install: open this link in Chrome, tap the ⋮ menu, then "Add to Home screen" or "Install app". If it is already installed, open it from the home screen.');
}
setTimeout(explainInstall, 6000);

// ---------- updates ----------
// A fingerprint of the app files on the server tells us when they have changed.
const APP_FILES = ['index.html', 'style.css', 'app.js', 'logic.js', 'db.js', 'store.js', 'files.js', 'service-worker.js'];
const VERSION_KEY = 'team_att_version';
const APP_VERSION = 17; // shown in Settings, About; raise it with every release
async function serverVersion() {
  const parts = await Promise.all(APP_FILES.map(async f => {
    const res = await fetch(`${f}?v=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`${f} gives error ${res.status}`);
    return res.text();
  }));
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(parts.join('\u0000')));
  return [...new Uint8Array(hash)].map(b => b.toString(16).padStart(2, '0')).join('');
}
async function applyUpdate() {
  // Only app files are replaced. Attendance data and login stay on the phone.
  // One file that cannot be fetched (a missing icon, say) must not stop the update.
  const files = [...APP_FILES, './', 'manifest.json', 'icon.svg', 'icon-192.png', 'icon-512.png'];
  const fresh = (await Promise.all(files.map(f => fetch(f, { cache: 'reload' })
    .then(res => res.ok ? [f, res] : null, () => null)))).filter(Boolean);
  const reg = await navigator.serviceWorker?.getRegistration();
  if (reg) await reg.update().catch(() => {});
  for (const key of await caches.keys()) {
    const cache = await caches.open(key);
    await Promise.all(fresh.map(([f, res]) => cache.put(f, res.clone())));
  }
}
// Do not reload while the user is in the middle of something
// Only the open screen counts: an old selection on another screen must not block updates for ever
const busy = () => $('dlg').open || state.syncing || (tab === 'mark' && ticked.size > 0) || (tab === 'edit' && editSel.size > 0)
  || (tab === 'settings' && $('iText').value !== '') || document.activeElement?.matches('textarea, input:not([type=checkbox])');
let checking = false;
async function checkUpdate() {
  if (checking || !navigator.onLine) return;
  checking = true;
  try {
    const latest = await serverVersion();
    const mine = localStorage.getItem(VERSION_KEY);
    if (!mine) localStorage.setItem(VERSION_KEY, latest);
    else if (latest !== mine && !busy()) {
      await applyUpdate();
      localStorage.setItem(VERSION_KEY, latest);
      location.reload();
    }
  } catch (e) {
    console.warn('Update check failed:', e.message); // offline or server problem: tried again later
  } finally { checking = false; }
}
checkUpdate();
setInterval(checkUpdate, 60 * 1000);

state.onChange = render;
state.onSignedOut = showAuth;
state.onExpired = () => { $('expired').hidden = false; };
addEventListener('online', () => { if (store.autoSync()) store.sync(); });
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  checkUpdate();
  if (state.user && store.autoSync()) store.syncIfStale();
});

if ('serviceWorker' in navigator) navigator.serviceWorker.register('service-worker.js').catch(() => {});

run(async () => {
  const session = store.loadSession();
  if (session?.token && session.user) { await store.open(session); await enter(); }
  else showAuth();
})();
