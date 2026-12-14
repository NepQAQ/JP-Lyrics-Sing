import { bus } from './util.js';
import { cleanLine } from './state.js';
import { studySongs, isStudy } from './studies.js';

function isNewGuest() {
  try { return !localStorage.getItem('jls-auth') && !localStorage.getItem('jls-settings'); }
  catch { return false; }
}

const DB_NAME = 'jp-lyrics-studio';
const DB_VERSION = 1;

// =============================================================== IndexedDB
let dbPromise = null;

function openDB() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = event => {
        const db = req.result;
        const songs = db.createObjectStore('songs', { keyPath: 'id' });
        // 仅在首次新建的访客库中提供示例。升级和清空曲库都不重新植入。
        if (event.oldVersion === 0 && isNewGuest()) {
          for (const track of studySongs()) songs.add(track);
        }
        db.createObjectStore('history', { keyPath: 'id' }).createIndex('bySong', 'songId');
        db.createObjectStore('snapshots', { keyPath: 'id' }).createIndex('bySong', 'songId');
        db.createObjectStore('audio', { keyPath: 'songId' });
        db.createObjectStore('dictionary', { keyPath: 'surface' });
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => { db.close(); dbPromise = null; };
        db.onclose = () => { dbPromise = null; };
        resolve(db);
      };
      req.onerror = () => reject(new Error('无法打开本地数据库（IndexedDB）：' + (req.error && req.error.message || '')));
    });
  }
  return dbPromise.catch(error => { dbPromise = null; throw error; });
}

function idbReq(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB 请求失败'));
  });
}

async function idbGet(store, key) {
  const db = await openDB();
  return idbReq(db.transaction(store).objectStore(store).get(key));
}

async function idbGetAll(store) {
  const db = await openDB();
  return idbReq(db.transaction(store).objectStore(store).getAll());
}

async function idbIndexAll(store, index, key) {
  const db = await openDB();
  return idbReq(db.transaction(store).objectStore(store).index(index).getAll(key));
}

async function idbPut(store, value) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');
    const request = tx.objectStore(store).put(value);
    tx.oncomplete = () => {
      if(store==='songs') bus.emit('catalog:write',{id:value.id,song:value});
      resolve(request.result);
    };
    tx.onabort = () => reject(tx.error || new Error('IndexedDB 提交失败'));
  });
}

// 事务内按索引批量删除（游标逐条删，错误由事务统一上报）
function purgeByIndex(store, indexName, key) {
  const cursorReq = store.index(indexName).openCursor(IDBKeyRange.only(key));
  cursorReq.onsuccess = () => {
    const cursor = cursorReq.result;
    if (cursor) { cursor.delete(); cursor.continue(); }
  };
}

// 原子地读改写一首歌（songs + history + snapshots + audio 同一事务）。
// fn(song, tx) 同步执行；返回值作为 resolve 值（undefined → 返回 song 本身）。
async function songTx(id, fn, { notify = true } = {}) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const t = db.transaction(['songs', 'history', 'snapshots', 'audio'], 'readwrite');
    let result;
    let songRef = null;
    let settled = false;
    const fail = (err) => {
      if (!settled) { settled = true; reject(err); }
      try { t.abort(); } catch { /* 事务已完成 */ }
    };
    t.oncomplete = () => {
      if (!settled) {
        settled = true;
        bus.emit('catalog:write',{id,song:songRef});
        if (notify && !isStudy(id)) bus.emit('local:dirty', { type: 'song', id });
        if (notify && isStudy(id)) bus.emit('study:dirty');
        resolve(result !== undefined ? result : songRef);
      }
    };
    t.onerror = () => fail(t.error || new Error('IndexedDB 写入失败'));
    t.onabort = () => fail(t.error || new Error('IndexedDB 事务中止'));
    const getReq = t.objectStore('songs').get(id);
    getReq.onsuccess = () => {
      const song = getReq.result;
      if (!song) { fail(new Error(`未找到：${id}`)); return; }
      song.lines = (song.lines || []).map(cleanLine); // 防御：剔除 _el 等运行时字段
      songRef = song;
      try {
        result = fn(song, t);
        t.objectStore('songs').put(song);
      } catch (e) {
        fail(e);
      }
    };
  });
}

export { openDB, idbGet, idbPut, idbIndexAll, idbGetAll, songTx, purgeByIndex };
