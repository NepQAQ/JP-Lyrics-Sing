import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { readFileSync, openSync, closeSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolve, dirname } from 'node:path';

const schema = `
  CREATE TABLE users(
    id TEXT PRIMARY KEY, username TEXT NOT NULL, nameKey TEXT NOT NULL UNIQUE,
    email TEXT, salt TEXT NOT NULL, hash TEXT NOT NULL, iterations INTEGER NOT NULL CHECK(iterations>0)
  ) STRICT;
  CREATE TABLE settings(
    owner TEXT PRIMARY KEY REFERENCES users(id), configJson TEXT, dictionaryJson TEXT, updatedAt TEXT
  ) STRICT;
  CREATE TABLE audio(
    path TEXT PRIMARY KEY, mime TEXT NOT NULL, data BLOB NOT NULL
  ) STRICT;
  CREATE TABLE songs(
    owner TEXT REFERENCES users(id), songId TEXT, title TEXT, artist TEXT, badges TEXT,
    lyricJson TEXT, audioPath TEXT REFERENCES audio(path), updatedAt TEXT, PRIMARY KEY(owner,songId)
  ) STRICT;
  CREATE INDEX audio_refs ON songs(audioPath);
  PRAGMA user_version=1;
`;

export function openStore(path) {
  const db = new DatabaseSync(path);
  if (db.prepare('PRAGMA user_version').get().user_version !== 1) {
    db.close();
    throw new Error('Expected an initialized SE-NO! database');
  }
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL');
  return db;
}

export function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export const nameKey = username => username.normalize('NFKC').toLowerCase();
const sha256 = data => createHash('sha256').update(data).digest('hex');

export function importSnapshot(source, target) {
  const snapshot = JSON.parse(readFileSync(source, 'utf8'));
  // Never open an existing database for import, even if the import is retried.
  closeSync(openSync(target, 'wx', 0o600));
  const db = new DatabaseSync(target);
  try {
    db.exec('PRAGMA foreign_keys=ON');
    transaction(db, () => {
      db.exec(schema);
      const user = db.prepare('INSERT INTO users VALUES (?,?,?,?,?,?,?)');
      for (const r of snapshot.jls_users) {
        user.run(r.jls_userid, r.jls_username, nameKey(r.jls_username), r.jls_email ?? null,
          r.jls_salt, r.jls_password_hash, r.jls_iterations);
      }
      const settings = db.prepare('INSERT INTO settings VALUES (?,?,?,?)');
      for (const r of snapshot.jls_user_datas) {
        settings.run(r._jls_owner_value, r.jls_config_json ?? null, r.jls_dictionary_json ?? null, r.jls_updated_at ?? null);
      }
      const audio = db.prepare('INSERT INTO audio VALUES (?,?,?)');
      for (const f of snapshot.files) {
        if (!/^[a-f0-9]{64}$/.test(f.blob)) throw new Error('Invalid blob name');
        const data = readFileSync(resolve(dirname(source), '../blobs', f.blob));
        if (data.length !== f.size || sha256(data) !== f.sha256) throw new Error('Audio checksum mismatch');
        audio.run(f.path, f.mime, data);
      }
      const song = db.prepare('INSERT INTO songs VALUES (?,?,?,?,?,?,?,?)');
      for (const r of snapshot.jls_songs) {
        song.run(r._jls_owner_value, r.jls_song_id, r.jls_title ?? '', r.jls_artist ?? '',
          r.jls_badges ?? null, r.jls_lyric_json ?? null, r.jls_audio_path || null, r.jls_updated_at ?? null);
      }
    });
    if (db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok' ||
        db.prepare('PRAGMA foreign_key_check').get()) throw new Error('Database integrity failure');
    const read = db.prepare('SELECT data FROM audio WHERE path=?');
    for (const f of snapshot.files) {
      if (sha256(read.get(f.path).data) !== f.sha256) throw new Error('Audio read-back mismatch');
    }
    return Object.fromEntries(['users', 'settings', 'songs', 'audio'].map(table =>
      [table, db.prepare('SELECT count(*) AS n FROM ' + table).get().n]));
  } finally {
    db.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(importSnapshot(process.argv[2], process.argv[3]));
}
