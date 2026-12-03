// store.js - records in memory + phone, and cloud sync
import * as db from './db.js';
import { index, reconcile, stamp } from './logic.js';

export const state = {
  token: '', user: null, records: new Map(), ix: index([]),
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
  await reload();
}
async function reload() {
  state.records = new Map((await db.allRecords()).map(r => [r.id, r]));
  rebuild();
}
function rebuild() { state.ix = index([...state.records.values()]); }

export const pendingCount = () => [...state.records.values()].filter(r => r.dirty).length;

// Save changes. Returns the previous versions so the change can be undone.
export async function save(list) {
  const before = [];
  const after = list.map(r => {
    const old = state.records.get(r.id);
    before.push(old ? { ...old } : { ...r, deleted: true });
    return { ...r, deleted: !!r.deleted, updatedAt: stamp(), dirty: 1 };
  });
  await db.putRecords(after);
  for (const r of after) state.records.set(r.id, r);
  rebuild();
  state.onChange();
  scheduleSync();
  return before;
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

let timer = null;
export function scheduleSync() {
  clearTimeout(timer);
  timer = setTimeout(() => sync(), 1500);
}

let running = null;
export function sync() {
  if (!running) running = doSync().finally(() => { running = null; });
  return running;
}

const strip = ({ dirty, ...r }) => r;

async function doSync() {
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
        if (!(await check(data))) { after = 0; continue; }
        const incoming = data.records.filter(r => {
          const mine = state.records.get(r.id);
          return !mine || !mine.dirty || r.updatedAt >= mine.updatedAt;
        });
        if (incoming.length) {
          await db.putRecords(incoming);
          for (const r of incoming) state.records.set(r.id, r);
          rebuild();
        }
        after = data.cursor;
        cursor = Math.max(cursor, data.cursor);
        await db.setMeta('cursor', cursor);
        if (!data.more) return;
      }
    };

    const push = async () => {
      const dirty = [...state.records.values()].filter(r => r.dirty);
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
        await db.putRecords(clean);
        for (const r of clean) state.records.set(r.id, r);
      }
    };

    await pull();
    const fixes = reconcile([...state.records.values()]);
    if (fixes.length) await save(fixes);
    await push();
    await pull();
    await db.setMeta('lastSync', Date.now());
    return pendingCount() === 0;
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
