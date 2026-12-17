// Private recordings live outside the song/audio stores. Cloud sync, export and
// cross-user matching must never see a Musicdl blob or a private selection.
let owner = null;
let entries = new Map();
let connection;
const urls = new Map();

function openCache() {
  if (!connection) connection = new Promise((resolve, reject) => {
    const req = indexedDB.open('seno-private-musicdl', 1);
    req.onupgradeneeded = () => {
      for (const name of ['audio', 'info']) req.result.createObjectStore(name);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }).catch(e => { connection = null; throw e; });
  return connection;
}

function revoke(id) {
  if (urls.has(id)) URL.revokeObjectURL(urls.get(id));
  urls.delete(id);
}

export async function setPrivateOwner(uid) {
  const scope = owner = uid ? { uid } : null;
  entries = new Map();
  for (const id of urls.keys()) revoke(id);
  if (!scope) return;
  const db = await openCache();
  const req = db.transaction('info').objectStore('info').getAll(IDBKeyRange.bound([uid], [uid, []]));
  await new Promise((resolve, reject) => {
    req.onsuccess = () => {
      if (owner === scope) entries = new Map(req.result.map(row => [row.id, row]));
      resolve();
    };
    req.onerror = () => reject(req.error);
  });
}

export const privateInfo = id => entries.get(id);
export const usesPrivate = song => {
  const info = entries.get(song?.id);
  return !!info && (!song.audio || info.preferred);
};

export async function writePrivate(uid, id, info, blob) {
  const scope = owner;
  const db = await openCache();
  if (!scope || scope !== owner || uid !== scope.uid) throw Error('账号已切换');
  const key = [uid, id];
  await new Promise((resolve, reject) => {
    const tx = db.transaction(['audio', 'info'], 'readwrite');
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error || Error('本机空间不足'));
    if (info) {
      if (blob) tx.objectStore('audio').put(blob, key);
      tx.objectStore('info').put({ ...info, id }, key);
    } else {
      for (const name of ['audio', 'info']) tx.objectStore(name).delete(key);
    }
  });
  if (owner !== scope) return;
  revoke(id);
  if (info) entries.set(id, { ...info, id });
  else entries.delete(id);
}

export async function privateBlob(id) {
  const scope = owner, info = entries.get(id);
  if (!scope || !info) throw Error('未选择本机音频');
  const req = (await openCache()).transaction('audio').objectStore('audio').get([scope.uid, id]);
  const blob = await new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  if (!blob || owner !== scope || info !== entries.get(id)) throw Error('本机音频已变更');
  return { blob };
}

export async function privateUrl(id) {
  if (urls.has(id)) return urls.get(id);
  const { blob } = await privateBlob(id);
  if (!urls.has(id)) urls.set(id, URL.createObjectURL(blob));
  if (urls.size > 5) revoke(urls.keys().next().value);
  return urls.get(id);
}
