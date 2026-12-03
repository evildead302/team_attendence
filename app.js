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
const editSel = new Set();
const editDates = new Set();
let importPlan = [];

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

// A name typed anywhere is added to the saved list. Returns [spelling to use, records to add].
function listName(type, value) {
  const name = L.norm(value);
  if (!name) return ['', []];
  const list = type === 'craft' ? state.ix.crafts : state.ix.locs;
  const found = list.find(x => x.name.toLowerCase() === name.toLowerCase());
  if (found) return [found.name, []];
  return [name, [{ id: L.newId(uid()), type, name }]];
}

// ---------- render ----------
function render() {
  if (!state.user) return;
  const pending = store.pendingCount();
  $('syncBtn').textContent = state.syncing ? 'Syncing…' : pending ? `${pending} not synced` : state.syncError ? state.syncError : 'Synced ✓';
  $('craftList').innerHTML = state.ix.crafts.map(c => `<option value="${esc(c.name)}">`).join('');
  $('locList').innerHTML = state.ix.locs.map(c => `<option value="${esc(c.name)}">`).join('');
  ({ mark: renderMark, edit: renderEdit, reports: renderReport, settings: renderSettings })[tab]();
}

const matchText = (q, ...fields) => !q || fields.join(' ').toLowerCase().includes(q.toLowerCase());

// ---------- mark ----------
function currentList() {
  return L.markList(state.ix, $('mDate').value, $('mShift').value, L.norm($('mLoc').value));
}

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
      : prev ? `Last: ${prev.status}${prev.ot ? ` +${prev.ot} OT` : ''} · ${esc(prev.shift)} · ${esc(prev.location)}` : '';
    const badge = t ? `<span class="badge ${t.status}">${t.status === 'P' ? 'Present' : 'Absent'}${t.ot ? ` +${t.ot}` : ''}</span>` : '';
    return `<label class="item"><input type="checkbox" data-id="${esc(emp.id)}" ${ticked.has(emp.id) ? 'checked' : ''}>
      <span class="grow"><b>${esc(emp.name)}</b><small>${esc(emp.sap)} · ${esc(r.craft || 'No craft')}${info ? ' · ' + info : ''}</small></span>
      ${badge}<button type="button" data-craft="${esc(emp.id)}" title="Change craft">Craft</button></label>`;
  };
  const group = (title, rows) => {
    const shown = rows.filter(r => matchText(q, r.emp.name, r.emp.sap, r.craft));
    return shown.length ? `<div class="group">${esc(title)} (${shown.length})</div>${shown.map(row).join('')}` : '';
  };
  let html = group(`Marked ${prevName} · same shift and location`, list.here)
    + group(`Marked ${prevName} · other shift or location`, list.elsewhere)
    + group('Others', list.others)
    + group('Marked for this date', list.done);
  if (!html) {
    html = state.ix.emps.length ? '<p class="muted">No one matches. Add new people in Settings.</p>'
      : '<p class="card">No employees yet. Open <b>Settings → Import employees</b>.</p>';
  }
  $('mList').innerHTML = html;
  const left = list.here.length + list.elsewhere.length + list.others.length;
  $('mCount').textContent = `Not marked: ${left} · Marked: ${list.done.length}`;
  $('mSelected').textContent = `${ticked.size} selected`;
}

async function mark(status) {
  const date = $('mDate').value;
  const shift = $('mShift').value;
  if (!date) throw new Error('Choose a date');
  if (!L.norm($('mLoc').value)) throw new Error('Choose a location at the top');
  if (!ticked.size) throw new Error('Tick at least one person');
  const ot = status === 'P' ? L.parseOT($('mOT').value) : 0;
  const list = currentList();
  const rows = [...list.here, ...list.elsewhere, ...list.others, ...list.done].filter(r => ticked.has(r.emp.id));
  const again = rows.filter(r => r.today).length;
  if (again && !(await confirmBox(`${again} selected already marked for ${L.showDate(date)}. Update them?`, 'Update'))) return;
  if (date > today() && !(await confirmBox(`${L.showDate(date)} is a future date. Continue?`))) return;

  const [location, extra] = listName('loc', $('mLoc').value);
  const changes = [...extra];
  for (const r of rows) {
    const rec = {
      ...(r.today || { id: L.newId(uid()), type: 'att', empId: r.emp.id, date, craftAt: L.stamp() }),
      status, ot, shift, location, craft: r.craft
    };
    changes.push(rec);
    const emp = L.currentValues(state.ix, r.emp, rec);
    if (emp) changes.push(emp);
  }
  ticked.clear();
  $('mOT').value = '';
  $('mSearch').value = '';
  await store.saveUndoable(`${rows.length} marked`, changes);
  toast(`${rows.length} marked ${status === 'P' ? 'present' : 'absent'}`);
}

async function changeCraftOnMark(empId) {
  const emp = state.ix.empById.get(empId);
  const { choice, values } = await dialog(`Craft for ${emp.name} on ${L.showDate($('mDate').value)}`,
    [['Cancel', 'no'], ['Save', 'yes', 'primary']], [['craft', 'Craft', 'text']]);
  if (choice !== 'yes' || !L.norm(values.craft)) return;
  const [craft, extra] = listName('craft', values.craft);
  const rec = state.ix.byKey.get(`${empId}|${$('mDate').value}`);
  const changes = [...extra];
  if (rec) {
    const next = { ...rec, craft, craftAt: L.stamp() };
    changes.push(next);
    const e = L.currentValues(state.ix, emp, next);
    if (e) changes.push(e);
  } else changes.push({ ...emp, craft, craftChangedAt: L.stamp() });
  await store.saveUndoable('craft change', changes);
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

function editableEmps() {
  const q = $('eSearch').value;
  return state.ix.emps.filter(e => matchText(q, e.name, e.sap, e.craft));
}

function renderEdit() {
  $('eList').innerHTML = editableEmps().map(e => `<label class="item"><input type="checkbox" data-id="${esc(e.id)}" ${editSel.has(e.id) ? 'checked' : ''}>
    <span class="grow">${esc(e.name)}<small>${esc(e.sap)} · ${esc(e.craft)}${e.active === false ? ' · inactive' : ''}</small></span></label>`).join('') || '<p class="muted">No employees.</p>';
  $('eChips').innerHTML = [...editDates].sort().map(d => `<button data-date="${d}">${L.showDate(d)} ✕</button>`).join('');
  const dates = selectedDates();
  const night = dates.length === 1 && $('eShift').value !== 'Day';
  const wanted = new Set(dates);
  const found = state.ix.att.filter(a => editSel.has(a.empId) && wanted.has(a.date) && state.ix.empById.has(a.empId))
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
  let extra = [];
  if (!remove) {
    if ($('eStatus').value) change.status = $('eStatus').value;
    if ($('eOT').value !== '') change.ot = L.parseOT($('eOT').value);
    if ($('eShift').value) change.shift = $('eShift').value;
    for (const [field, type, input] of [['location', 'loc', 'eLoc'], ['craft', 'craft', 'eCraft']]) {
      const [name, add] = listName(type, $(input).value);
      if (name) { change[field] = name; extra = extra.concat(add); }
    }
    if (!Object.keys(change).length) throw new Error('Choose what to change');
    if ($('eCreate').checked && !change.status) throw new Error('Choose a status to create missing entries');
  }
  const plan = L.planBulk(state.ix, { empIds, dates, change, createMissing: $('eCreate').checked, remove }, uid());
  if (!plan.records.length) throw new Error(plan.skipped ? 'No entries on these dates' : 'Nothing to change');
  const text = `${remove ? 'DELETE' : 'Change'} ${plan.records.length} entries?\n${empIds.length} employee(s), ${dates.length} date(s).`
    + (plan.skipped ? `\n${plan.skipped} missing entries will be skipped.` : '');
  if (!(await confirmBox(text, remove ? 'Delete' : 'Apply', remove ? 'danger' : 'primary'))) return;
  await store.saveUndoable(`${plan.records.length} entries ${remove ? 'deleted' : 'edited'}`, [...extra, ...plan.records]);
  for (const id of ['eStatus', 'eOT', 'eShift', 'eLoc', 'eCraft']) $(id).value = '';
  $('eCreate').checked = false;
  render();
  toast('Done. Use Undo if it was a mistake.');
}

// ---------- reports ----------
function reportData() {
  const filter = { shift: $('rShift').value, location: $('rLoc').value };
  const sub = `Shift: ${filter.shift || 'All'}   Location: ${filter.location || 'All'}`;
  if ($('rType').value === 'daily') {
    const date = $('rDate').value;
    if (!date) return null;
    const r = L.dailyReport(state.ix, date, filter);
    const notes = [sub];
    if (r.rows.some(x => x.shift === 'Night')) notes.push(L.nightNote(date));
    return {
      file: `attendance_${date}`, title: `Daily attendance - ${L.showDate(date)}`, notes, empty: !r.rows.length,
      tables: [
        { title: 'Summary', head: ['Location', 'Shift', 'Craft', 'Present', 'Absent', 'OT hrs'], widths: [4, 2, 4, 2, 2, 2],
          rows: r.summary.map(s => [s.location, s.shift, s.craft, s.p, s.a, Math.round(s.ot * 100) / 100]) },
        { title: 'Details', head: ['SAP ID', 'Name', 'Craft', 'Location', 'Shift', 'Status', 'OT hrs'], widths: [3, 5, 3, 3, 2, 2, 2],
          rows: r.rows.map(x => [x.emp.sap, x.emp.name, x.craft, x.location, x.shift, x.status === 'P' ? 'Present' : 'Absent', x.ot]) }
      ]
    };
  }
  const month = $('rMonth').value;
  if (!month) return null;
  const r = L.monthlyReport(state.ix, month, filter);
  const days = Array.from({ length: r.days }, (_, i) => String(i + 1));
  return {
    file: `monthly_${month}`, title: `Monthly attendance - ${L.showDate(month + '-01').slice(3)}`,
    notes: [sub, 'P = present, A = absent, +n = overtime hours. Night shift is dated on the day it starts.'], empty: !r.rows.length,
    tables: [{ title: '', head: ['SAP ID', 'Name', 'Craft', ...days, 'P', 'A', 'OT'], widths: [6, 10, 7, ...days.map(() => 2.7), 2.5, 2.5, 3],
      rows: r.rows.map(x => [x.emp.sap, x.emp.name, x.craft, ...x.cells, x.p, x.a, x.ot]) }]
  };
}

function renderReport() {
  const chosen = $('rLoc').value;
  const used = [...new Set([...state.ix.locs.map(l => l.name), ...state.ix.att.map(a => a.location)])].filter(Boolean).sort();
  $('rLoc').innerHTML = '<option value="">All</option>' + used.map(n => `<option>${esc(n)}</option>`).join('');
  $('rLoc').value = used.includes(chosen) ? chosen : '';
  const daily = $('rType').value === 'daily';
  $('rDateWrap').hidden = !daily;
  $('rMonthWrap').hidden = daily;
  const d = reportData();
  if (!d || d.empty) { $('rView').innerHTML = '<p class="muted">No entries.</p>'; return; }
  $('rView').innerHTML = `<h2>${esc(d.title)}</h2>` + d.notes.map(n => `<p class="muted">${esc(n)}</p>`).join('')
    + d.tables.map(t => `<h2>${esc(t.title)}</h2><table><tr>${t.head.map(h => `<th>${esc(h)}</th>`).join('')}</tr>
      ${t.rows.map(row => `<tr>${row.map(c => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</table>`).join('');
}

function exportReport(kind) {
  const d = reportData();
  if (!d || d.empty) throw new Error('No entries to export');
  if (kind === 'pdf') return download(makePdf(d.title, d.notes, d.tables), `${d.file}.pdf`, 'application/pdf');
  const sheets = d.tables.map(t => {
    const top = [[d.title], ...d.notes.map(n => [n]), []];
    return { name: t.title || 'Monthly', rows: [...top, t.head, ...t.rows], bold: [0, top.length],
      widths: t.widths.map((w, i) => t.head.length > 20 ? (i === 1 ? 24 : i === 0 || i === 2 ? 14 : 6) : w * 5) };
  });
  download(makeXlsx(sheets), `${d.file}.xlsx`, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
}

// ---------- settings ----------
function renderSettings() {
  const q = $('sSearch').value;
  $('sList').innerHTML = state.ix.emps.filter(e => matchText(q, e.name, e.sap, e.craft)).map(e => `<div class="item">
    <span class="grow">${esc(e.name)}<small>${esc(e.sap)} · ${esc(e.craft || 'No craft')}${e.active === false ? ' · <b>inactive</b>' : ''}</small></span>
    <button data-edit="${esc(e.id)}">Edit</button><button data-toggle="${esc(e.id)}">${e.active === false ? 'Activate' : 'Inactive'}</button></div>`).join('') || '<p class="muted">No employees.</p>';
  for (const [el, list] of [['craftItems', state.ix.crafts], ['locItems', state.ix.locs]]) {
    $(el).innerHTML = list.map(x => `<div class="item"><span class="grow">${esc(x.name)}</span>
      <button data-rename="${esc(x.id)}">Rename</button><button class="danger" data-remove="${esc(x.id)}">Delete</button></div>`).join('') || '<p class="muted">Empty.</p>';
  }
  $('who').textContent = `Logged in as ${state.user.email}`;
}

function resetEmpForm() {
  $('empForm').reset();
  $('fId').value = '';
  $('fSave').textContent = 'Add employee';
  $('fCancel').hidden = true;
}

async function saveEmployee() {
  const old = state.ix.empById.get($('fId').value);
  const sap = L.norm($('fSap').value), name = L.norm($('fName').value);
  if (!sap || !name) throw new Error('SAP ID and name are needed');
  if (state.ix.emps.some(e => e.id !== old?.id && L.sapKey(e.sap) === L.sapKey(sap))) throw new Error(`SAP ID ${sap} already exists`);
  const [craft, extra] = listName('craft', $('fCraft').value);
  if (old && (old.sap !== sap || old.name !== name)) {
    const n = state.ix.att.filter(a => a.empId === old.id).length;
    if (!(await confirmBox(`Correct ${old.sap} ${old.name} to ${sap} ${name}?\n${n} entries will show the new details.`, 'Correct'))) return;
  }
  const emp = old ? { ...old, sap, name, craft } : { id: L.newId(uid()), type: 'emp', sap, name, craft, active: true, shift: 'Day', location: '' };
  if (old && craft !== old.craft) emp.craftChangedAt = L.stamp();
  await store.save([...extra, emp]);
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
  const crafts = new Map(state.ix.crafts.map(c => [c.name.toLowerCase(), c.name]));
  const craftName = v => {
    if (!v) return '';
    const k = v.toLowerCase();
    if (!crafts.has(k)) { crafts.set(k, v); changes.push({ id: L.newId(uid()), type: 'craft', name: v }); }
    return crafts.get(k);
  };
  let n = 0;
  for (const r of importPlan) {
    const sap = r.sap.slice(0, 30), name = r.name.slice(0, 80), craft = r.craft.slice(0, 60);
    if (r.state === 'new') changes.push({ id: L.newId(uid()), type: 'emp', sap, name, craft: craftName(craft), active: true, shift: 'Day', location: '' });
    else if (r.state === 'exists' && $('iUpdate').checked) {
      const c = craftName(craft) || r.old.craft;
      changes.push({ ...r.old, name, craft: c, ...(c !== r.old.craft ? { craftChangedAt: L.stamp() } : {}) });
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

async function listAction(target) {
  const id = target.dataset.rename || target.dataset.remove;
  const item = state.records.get(id);
  if (target.dataset.remove) {
    if (await confirmBox(`Delete "${item.name}" from the list?\nOld entries keep it.`, 'Delete', 'danger')) await store.save([{ ...item, deleted: true }]);
    return;
  }
  const { choice, values } = await dialog(`Rename "${item.name}"\nOld entries keep the old name.`,
    [['Cancel', 'no'], ['Rename', 'yes', 'primary']], [['name', 'New name', 'text']]);
  const name = L.norm(values.name).slice(0, 60);
  if (choice !== 'yes' || !name) return;
  const list = item.type === 'craft' ? state.ix.crafts : state.ix.locs;
  if (list.some(x => x.id !== id && x.name.toLowerCase() === name.toLowerCase())) throw new Error('That name already exists');
  const changes = [{ ...item, name }];
  // "from today": people whose current value is the old name use the new one next time
  const field = item.type === 'craft' ? 'craft' : 'location';
  for (const e of state.ix.emps.filter(e => e[field] === item.name)) {
    changes.push({ ...e, [field]: name, ...(field === 'craft' ? { craftChangedAt: L.stamp() } : {}) });
  }
  if (field === 'location' && $('mLoc').value === item.name) $('mLoc').value = name;
  await store.save(changes);
}

// ---------- account ----------
async function logout() {
  await store.sync();
  if (!state.user) return;
  let n = store.pendingCount();
  if (!n) {
    if (await confirmBox('Log out? Data on this phone will be removed. Your cloud data stays.', 'Log out')) await store.wipeAndSignOut();
    return;
  }
  const { choice } = await dialog(`${n} records are NOT synced and will be lost if you log out.`,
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
    const data = await store.api(`auth?action=${registering ? 'register' : 'login'}`, { email, password });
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
  for (const id of ['mDate', 'eFrom', 'eTo', 'rDate']) $(id).value = today();
  $('rMonth').value = today().slice(0, 7);
  let last = {};
  try { last = JSON.parse(localStorage.getItem(`team_att_top_${uid()}`)) || {}; } catch { /* ignore */ }
  $('mShift').value = last.shift || 'Day';
  $('mLoc').value = last.location || '';
  render();
  store.sync();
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

for (const id of ['mDate', 'mShift']) on(id, 'change', () => { if (!$('mDate').value) $('mDate').value = today(); ticked.clear(); rememberTop(); renderMark(); });
on('mLoc', 'input', () => { rememberTop(); renderMark(); });
on('mSearch', 'input', renderMark);
on('mList', 'change', e => {
  const id = e.target.dataset.id;
  if (!id) return;
  e.target.checked ? ticked.add(id) : ticked.delete(id);
  $('mSelected').textContent = `${ticked.size} selected`;
});
on('mList', 'click', e => { if (e.target.dataset.craft) { e.preventDefault(); return changeCraftOnMark(e.target.dataset.craft); } });
on('mSelectPrev', 'click', () => {
  const list = currentList();
  const present = list.here.filter(r => r.prev.status === 'P');
  if (!present.length) return toast('No one from yesterday left for this shift and location');
  for (const r of present) ticked.add(r.emp.id);
  renderMark();
});
on('mClear', 'click', () => { ticked.clear(); renderMark(); });
on('mPresent', 'click', () => mark('P'));
on('mAbsent', 'click', () => mark('A'));
on('mUndo', 'click', doUndo);

on('eSearch', 'input', renderEdit);
on('eList', 'change', e => { e.target.checked ? editSel.add(e.target.dataset.id) : editSel.delete(e.target.dataset.id); renderEdit(); });
on('eAll', 'click', () => { for (const e of editableEmps()) editSel.add(e.id); renderEdit(); });
on('eNone', 'click', () => { editSel.clear(); renderEdit(); });
for (const id of ['eFrom', 'eTo', 'eShift']) on(id, 'change', renderEdit);
on('eAdd', 'click', () => { if ($('eOne').value) editDates.add($('eOne').value); $('eOne').value = ''; renderEdit(); });
on('eChips', 'click', e => { if (e.target.dataset.date) { editDates.delete(e.target.dataset.date); renderEdit(); } });
on('eApply', 'click', () => bulk(false));
on('eDelete', 'click', () => bulk(true));
on('eUndo', 'click', doUndo);

for (const id of ['rType', 'rDate', 'rMonth', 'rShift', 'rLoc']) on(id, 'change', renderReport);
on('rXlsx', 'click', () => exportReport('xlsx'));
on('rPdf', 'click', () => exportReport('pdf'));

submit('empForm', saveEmployee);
on('fCancel', 'click', resetEmpForm);
on('sSearch', 'input', renderSettings);
on('sList', 'click', async e => {
  const { edit, toggle } = e.target.dataset;
  if (edit) {
    const emp = state.ix.empById.get(edit);
    $('fId').value = emp.id; $('fSap').value = emp.sap; $('fName').value = emp.name; $('fCraft').value = emp.craft;
    $('fSave').textContent = 'Save changes';
    $('fCancel').hidden = false;
    $('empForm').scrollIntoView({ block: 'center' });
  } else if (toggle) {
    const emp = state.ix.empById.get(toggle);
    await store.save([{ ...emp, active: emp.active === false }]);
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

for (const form of document.querySelectorAll('[data-add]')) {
  form.addEventListener('submit', e => {
    e.preventDefault();
    run(async () => {
      const [, add] = listName(form.dataset.add, form.querySelector('input').value);
      if (!add.length) throw new Error('Already in the list');
      await store.save(add);
      form.reset();
    })();
  });
}
for (const id of ['craftItems', 'locItems']) on(id, 'click', e => { if (e.target.dataset.rename || e.target.dataset.remove) return listAction(e.target); });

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

state.onChange = render;
state.onSignedOut = showAuth;
state.onExpired = () => { $('expired').hidden = false; };
addEventListener('online', () => store.sync());
document.addEventListener('visibilitychange', () => { if (!document.hidden && state.user) store.sync(); });

if ('serviceWorker' in navigator) navigator.serviceWorker.register('service-worker.js').catch(() => {});

run(async () => {
  const session = store.loadSession();
  if (session?.token && session.user) { await store.open(session); await enter(); }
  else showAuth();
})();
