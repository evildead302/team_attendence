// store.js - records in memory + phone, and cloud sync
import * as db from './db.js';
import { index, reconcile, stamp, linkEmployees, assignEmpIds } from './logic.js';

export const state = {
  token: '', user: null, records: new Map(), ix: index([]), fixes: [],
  syncing: false, syncError: '', onChange: () => {}, onSignedOut: () => {}, onExpired: () => {}
};

const SESSION = 'team_att_session';
export function loadSession() {
  try { return JSON.parse(localStorage.getItem(SESSION)); } catch { return null; }
}
export function saveSession() {
  localStorage.setItem(SESSION, JSON.stringify({ token: state.token, user: state.user }));
}

export async function open(session) {
  state.token = session.token;
  state.user = session.user;
  await db.openDB(session.user.id);
  // data saved by an earlier test version is not carried over
  if ((await db.getMeta('format')) !== db.FORMAT) await db.clearDB();
  await reload();
  await tidy();
}
async function reload() {
  const all = await db.allRecords();
  state.records = new Map(all.map(r => [r.id, r]));
  state.fixes = (await db.getMeta('fixes')) || [];
  rebuild();
}
function rebuild() { state.ix = index([...state.records.values()]); }

// Only attendance goes to the cloud. "fixes" are name / SAP ID corrections waiting to be sent.
const unsent = () => [...state.records.values()].filter(r => r.type === 'att' && r.dirty);
export const pendingCount = () => unsent().length + state.fixes.length;
// people who exist only on this phone because they have no attendance yet
export const phoneOnly = () => {
  const marked = new Set(state.ix.att.map(a => a.empId));
  return state.ix.emps.filter(e => !marked.has(e.id)).length;
};

// Save changes. Returns the previous versions so the change can be undone.
export async function save(list) {
  const before = await write(list);
  await tidy();
  state.onChange();
  scheduleSync();
  return before;
}

// Memory is updated in the same instant the save starts. Waiting for the save first would let a
// download or upload that is running at the same time put an older copy back over a newer change.
function keep(list) {
  const saved = db.putRecords(list);
  for (const r of list) state.records.set(r.id, r);
  return saved;
}

// derived = worked out by the app from existing data, not a change made by the user
async function write(list, derived = false) {
  const before = [];
  const fixes = [];
  const after = list.map(r => {
    const old = state.records.get(r.id);
    before.push(old ? { ...old } : { ...r, deleted: true });
    const next = { ...r, deleted: !!r.deleted };
    if (next.type === 'att') return { ...next, updatedAt: stamp(), dirty: 1 };
    next.dirty = 0;
    next.updatedAt = stamp();
    if (!derived) {
      next.seenAt = next.updatedAt;
      const renamed = next.type === 'emp' && old && (old.sap !== next.sap || old.name !== next.name);
      next.nameAt = !old || renamed ? next.updatedAt : old.nameAt;
      if (renamed && !next.deleted) {
        // if an earlier correction is still waiting, the cloud knows the person by that older SAP ID
        const waiting = state.fixes.find(f => f.empId === next.id);
        fixes.push({ empId: next.id, oldSap: waiting ? waiting.oldSap : old.sap, sap: next.sap, name: next.name, at: next.updatedAt });
      }
    }
    return next;
  });
  await keep(after);
  if (fixes.length) {
    state.fixes = [...state.fixes.filter(f => !fixes.some(n => n.empId === f.empId)), ...fixes];
    await db.setMeta('fixes', state.fixes);
  }
  rebuild();
  return before;
}

// Remove doubles, keep names matching, and collect craft/location names from the data
async function tidy() {
  for (const step of [linkEmployees, reconcile]) {
    const fixes = step([...state.records.values()]);
    if (fixes.length) await write(fixes, true);
  }
}

export async function saveUndoable(label, list) {
  if (!list.length) return;
  const before = await save(list);
  await db.setMeta('undo', { label, before });
}
export const lastUndo = () => db.getMeta('undo');
export async function undo() {
  const u = await db.getMeta('undo');
  if (!u) return null;
  await save(u.before);
  await db.setMeta('undo', null);
  return u.label;
}

export async function api(path, body, method = 'POST') {
  const res = await fetch(`/api/${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(state.token ? { Authorization: `Bearer ${state.token}` } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
  let data = {};
  try { data = await res.json(); } catch { /* not JSON */ }
  if (!res.ok) {
    const err = new Error(data.message || `Server error (${res.status})`);
    err.status = res.status;
    err.code = data.code;
    throw err;
  }
  return data;
}

export const autoSync = () => localStorage.getItem('team_att_auto') !== 'off';
export const setAutoSync = on => localStorage.setItem('team_att_auto', on ? 'on' : 'off');

let timer = null;
export function scheduleSync() {
  clearTimeout(timer);
  if (!autoSync()) return;
  // after marking, only send our changes (1 request); downloading happens when the app opens or on the sync button
  timer = setTimeout(() => sync('up'), 1500);
}

// used when the app comes back to the screen: skip the request if we synced a moment ago and nothing is waiting
let lastRun = 0;
export function syncIfStale(ms = 5 * 60 * 1000) {
  if (pendingCount() === 0 && Date.now() - lastRun < ms) return Promise.resolve(true);
  return sync();
}

let running = null;
// mode: 'both' (automatic), 'up' (upload only), 'down' (download only)
export async function sync(mode = 'both') {
  while (running) await running;
  running = doSync(mode).finally(() => { running = null; });
  return running;
}

// dirty and empId are only used on the phone
const strip = ({ dirty, empId, ...r }) => r;

async function doSync(mode) {
  if (!state.user || !state.token) return false;
  if (!navigator.onLine) { state.syncError = 'No internet'; state.onChange(); return false; }
  const uid = state.user.id;
  state.syncing = true;
  state.syncError = '';
  state.onChange();
  try {
    let epoch = await db.getMeta('epoch');
    let cursor = (await db.getMeta('cursor')) || 0;

    const check = async data => {
      // "Delete data" was used on another phone: clear this phone too.
      if (epoch !== undefined && data.epoch !== epoch) {
        await db.clearDB();
        await reload();
        cursor = 0;
        epoch = data.epoch;
        await db.setMeta('epoch', epoch);
        return false;
      }
      if (epoch === undefined) { epoch = data.epoch; await db.setMeta('epoch', epoch); }
      return true;
    };

    const pull = async () => {
      // step back a little so nothing saved at the same moment by another phone is missed
      let after = Math.max(0, cursor - 500);
      for (;;) {
        const data = await api(`sync?after=${after}`, null, 'GET');
        if (state.user?.id !== uid) return;
        if (data.profile) { Object.assign(state.user, data.profile); saveSession(); }
        if (!(await check(data))) { after = 0; continue; }
        const incoming = assignEmpIds(data.records, state.records).filter(r => {
          const mine = state.records.get(r.id);
          return !mine || !mine.dirty || r.updatedAt >= mine.updatedAt;
        });
        if (incoming.length) {
          const saved = keep(incoming);
          rebuild();
          await saved;
        }
        after = data.cursor;
        cursor = Math.max(cursor, data.cursor);
        await db.setMeta('cursor', cursor);
        if (!data.more) return;
      }
    };

    const push = async () => {
      if (state.fixes.length) {
        const sending = state.fixes.slice(0, 200);
        const data = await api('sync', { epoch, records: [], corrections: sending.map(({ empId, ...f }) => f) });
        if (state.user?.id !== uid) return;
        if (!(await check(data))) return;
        state.fixes = state.fixes.filter(f => !sending.includes(f));
        await db.setMeta('fixes', state.fixes);
      }
      const dirty = unsent();
      for (let i = 0; i < dirty.length; i += 400) {
        const batch = dirty.slice(i, i + 400);
        const data = await api('sync', { epoch, records: batch.map(strip) });
        if (state.user?.id !== uid) return;
        if (!(await check(data))) return;
        const clean = [];
        for (const r of batch) {
          const now = state.records.get(r.id);
          if (now && now.updatedAt === r.updatedAt) clean.push({ ...now, dirty: 0 });
        }
        await keep(clean);
      }
    };

    // a phone that never downloaded must do it once, or the server would not accept its upload
    if (mode !== 'up' || epoch === undefined) { await pull(); await tidy(); }
    if (mode !== 'down') { await tidy(); await push(); }
    // no second download after uploading: it only repeated what was just sent
    lastRun = Date.now();
    await db.setMeta('lastSync', Date.now());
    return mode === 'down' || pendingCount() === 0;
  } catch (e) {
    if (e.code === 'ACCOUNT_DELETED') { await wipeAndSignOut(); return false; }
    if (e.status === 401) { state.syncError = 'Please log in again'; state.onExpired(); }
    else state.syncError = e.message === 'Failed to fetch' ? 'No internet' : e.message;
    return false;
  } finally {
    state.syncing = false;
    state.onChange();
  }
}

export async function wipeAndSignOut() {
  clearTimeout(timer);
  const had = state.user;
  state.user = null;
  state.token = '';
  localStorage.removeItem(SESSION);
  if (had) await db.dropDB();
  state.records = new Map();
  rebuild();
  state.onSignedOut();
}

export async function wipeData(epoch) {
  clearTimeout(timer);
  await db.clearDB();
  await db.setMeta('epoch', epoch);
  await reload();
}
export const getMeta = db.getMeta;
