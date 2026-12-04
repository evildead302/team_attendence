// db.js - phone storage (IndexedDB), one database per user
let db = null;
let userId = '';
const name = id => `TeamAttendance_${id}`;
export const FORMAT = 5; // changes when the shape of saved records changes
const done = tx => new Promise((res, rej) => {
  tx.oncomplete = () => res();
  tx.onerror = tx.onabort = () => rej(tx.error || new Error('Storage failed'));
});
const ask = req => new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });

export function openDB(id) {
  userId = id;
  return new Promise((res, rej) => {
    const r = indexedDB.open(name(id), 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore('records', { keyPath: 'id' });
      r.result.createObjectStore('meta');
    };
    r.onsuccess = () => { db = r.result; db.onversionchange = () => db.close(); res(); };
    r.onerror = () => rej(r.error);
  });
}
export const allRecords = () => ask(db.transaction('records').objectStore('records').getAll());
export function putRecords(list) {
  const tx = db.transaction('records', 'readwrite');
  for (const r of list) tx.objectStore('records').put(r);
  return done(tx);
}
export function removeRecords(ids) {
  const tx = db.transaction('records', 'readwrite');
  for (const id of ids) tx.objectStore('records').delete(id);
  return done(tx);
}
export const getMeta = key => ask(db.transaction('meta').objectStore('meta').get(key));
export function setMeta(key, value) {
  const tx = db.transaction('meta', 'readwrite');
  tx.objectStore('meta').put(value, key);
  return done(tx);
}
export function clearDB() {
  const tx = db.transaction(['records', 'meta'], 'readwrite');
  tx.objectStore('records').clear();
  tx.objectStore('meta').clear();
  tx.objectStore('meta').put(FORMAT, 'format');
  return done(tx);
}
export async function dropDB() {
  await clearDB();
  db.close();
  db = null;
  indexedDB.deleteDatabase(name(userId));
}
