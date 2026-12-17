// One systemd oneshot at a time. Upload and verify outside transactions, publish
// only if the original bytes are still current. The SQLite copy is the fallback.
import { pathToFileURL } from 'node:url';
import { openStore, transaction } from './store.mjs';
import { loadCos, digest } from './cos.mjs';

export function ensureCosIndex(db) {
  db.exec('CREATE TABLE IF NOT EXISTS cos_objects(hash TEXT PRIMARY KEY, verified INTEGER, unusedSince INTEGER) STRICT;' +
    'CREATE TABLE IF NOT EXISTS cos_audio(path TEXT PRIMARY KEY REFERENCES audio(path) ON DELETE CASCADE,' +
    ' hash TEXT NOT NULL REFERENCES cos_objects(hash)) STRICT;' +
    'CREATE INDEX IF NOT EXISTS cos_by_hash ON cos_audio(hash);' +
    'CREATE TRIGGER IF NOT EXISTS cos_invalidate AFTER UPDATE OF data ON audio BEGIN ' +
    ' DELETE FROM cos_audio WHERE path=OLD.path; END;');
}

export async function syncCos(db, cos, { audit = false, now = Date.now() } = {}) {
  ensureCosIndex(db);
  const pending = db.prepare('SELECT path FROM audio LEFT JOIN cos_audio USING(path) LEFT JOIN cos_objects USING(hash) WHERE verified IS NULL');
  const failed = new Set();
  let copied = 0;
  if (audit) {
    for (const { hash, size } of db.prepare('SELECT hash, length(data) size FROM audio JOIN cos_audio USING(path) GROUP BY hash').all()) {
      try {
        await cos.verify(hash, size);
        db.prepare('UPDATE cos_objects SET verified=? WHERE hash=?').run(now, hash);
      } catch {
        db.prepare('UPDATE cos_objects SET verified=NULL WHERE hash=?').run(hash);
      }
    }
  }
  for (const { path } of pending.all()) {
    const audio = db.prepare('SELECT mime,data FROM audio WHERE path=?').get(path);
    if (!audio) continue;
    const hash = digest(audio.data);
    if (failed.has(hash)) continue;
    db.prepare('INSERT OR IGNORE INTO cos_objects(hash) VALUES (?)').run(hash);
    if (!db.prepare('SELECT verified FROM cos_objects WHERE hash=?').get(hash).verified) {
      try {
        await cos.upload(hash, audio.data, audio.mime);
        await cos.verify(hash, audio.data.length);
      } catch (error) {
        console.error('COS copy failed', /^COS (GET|PUT) HTTP \d+$/.test(error.message) ? error.message : 'network or integrity error');
        failed.add(hash);
        continue;
      }
      db.prepare('UPDATE cos_objects SET verified=? WHERE hash=?').run(now, hash);
      copied++;
    }
    transaction(db, () => {
      const fresh = db.prepare('SELECT data FROM audio WHERE path=?').get(path);
      if (fresh && digest(fresh.data) === hash) {
        db.prepare('INSERT OR REPLACE INTO cos_audio(path,hash) VALUES (?,?)').run(path, hash);
      }
    });
  }

  // Never remove a shared object while any row still uses it. Allow one day
  // for replacements and outstanding download URLs. Only touch tracked keys.
  const unused = 'NOT EXISTS (SELECT 1 FROM cos_audio WHERE cos_audio.hash=cos_objects.hash)';
  db.prepare('UPDATE cos_objects SET unusedSince=NULL WHERE unusedSince IS NOT NULL AND NOT ' + unused).run();
  db.prepare('UPDATE cos_objects SET unusedSince=? WHERE unusedSince IS NULL AND ' + unused).run(now);
  if (!pending.get()) {
    for (const { hash } of db.prepare('SELECT hash FROM cos_objects WHERE unusedSince < ? AND ' + unused).all(now - 86400000)) {
      await cos.remove(hash);
      db.prepare('DELETE FROM cos_objects WHERE hash=? AND ' + unused).run(hash);
    }
  }
  const counts = db.prepare('SELECT count(*) AS total, count(verified) AS ready, count(DISTINCT hash) AS objects FROM audio LEFT JOIN cos_audio USING(path) LEFT JOIN cos_objects USING(hash)').get();
  return { ...counts, copied, failed: failed.size };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const db = openStore('/var/lib/se-no/library.db');
  try {
    const result = await syncCos(db, loadCos(process.env.CREDENTIALS_DIRECTORY), { audit: process.argv.includes('--audit') });
    if (result.copied || result.failed || process.argv.includes('--audit')) console.log(result);
    if (result.failed) process.exitCode = 1;
  } finally {
    db.close();
  }
}
