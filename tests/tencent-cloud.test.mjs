import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { get as httpGet } from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { createPasswordRecord } from '../worker/src/auth.js';
import { createCloudServer, loadConfig } from '../deploy/tencent/cloud.mjs';
import { importSnapshot, openStore } from '../deploy/tencent/store.mjs';

test('Shanghai migration, authentication, library isolation and shared audio work offline', async t => {
  const root = mkdtempSync(join(tmpdir(), 'seno-test-'));
  const dbPath = join(root, 'library.db');
  const source = join(root, 'snapshot', 'snapshot.json');
  mkdirSync(join(root, 'snapshot'));
  mkdirSync(join(root, 'blobs'));
  writeFileSync(join(root, 'jwt'), 'test-only-signing-secret-'.repeat(3));
  const env = { ...loadConfig(root), PBKDF2_ITERATIONS: 2000 };
  const old = await createPasswordRecord('test-pass', { PBKDF2_ITERATIONS: 1000 });
  const uid = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const data = Buffer.from([0, 1, 2, 254]);
  const digest = createHash('sha256').update(data).digest('hex');
  writeFileSync(join(root, 'blobs', digest), data);
  const path = 'Songs/' + uid + '/abc';
  const snapshot = {
    jls_users: [{ jls_userid: uid, jls_username: 'Alice', jls_password_hash: old.hash, jls_salt: old.salt, jls_iterations: 1000 }],
    jls_user_datas: [{ _jls_owner_value: uid, jls_dictionary_json: '{"歌":"うた"}' }],
    jls_songs: [{ _jls_owner_value: uid, jls_song_id: 'abc', jls_title: '星', jls_audio_path: path, jls_lyric_json: '{"notes":"升调"}' }],
    files: [{ path, mime: 'audio/mpeg', size: data.length, sha256: digest, blob: digest }],
  };
  writeFileSync(source, JSON.stringify(snapshot));
  assert.deepEqual(importSnapshot(source, dbPath), { users: 1, settings: 1, songs: 1, audio: 1 });
  assert.throws(() => importSnapshot(source, dbPath), /EEXIST/);
  snapshot.files[0].size++;
  writeFileSync(source, JSON.stringify(snapshot));
  assert.throws(() => importSnapshot(source, join(root, 'bad.db')), /checksum/);
  const db = openStore(dbPath);
  const server = createCloudServer(env, db);
  t.after(() => {
    server.close();
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port + '/api/';
  const client = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', () => { throw Error('Unexpected outbound fetch'); });
  async function call(route, method = 'GET', token = '', body, expected = 200, origin = 'https://www.nepqaq.asia') {
    const binary = Buffer.isBuffer(body);
    const response = await client(base + route, { method, headers: {
      Origin: origin, Authorization: 'Bearer ' + token, 'Content-Type': binary ? 'audio/mpeg' : 'application/json',
    }, body: binary ? body : JSON.stringify(body) });
    assert.equal(response.status, expected, route);
    assert.equal(response.headers.get('X-SE-NO-Cloud'), 'shanghai');
    if (expected === 204) return response.headers;
    if (response.headers.get('Content-Type').startsWith('audio/')) return Buffer.from(await response.arrayBuffer());
    return response.json();
  }
  assert.deepEqual((await call('cloud/status')).cloud, { auth: true, sync: true, audio: true, storage: 'sqlite' });
  const [response] = await once(httpGet(base + 'cloud/status', { headers: { Host: 'dev.jpop.nepqaq.asia' } }), 'response');
  let json = '';
  for await (const chunk of response) json += chunk;
  assert.deepEqual(JSON.parse(json).cloud, {
    auth: true, sync: true, audio: true, storage: 'sqlite', dataverse: true, sharepoint: true,
  });
  await call('cloud/status', 'GET', '', undefined, 200, 'https://jpop.nepqaq.asia');
  await call('cloud/status', 'GET', '', undefined, 403, 'https://other.invalid');
  const android = 'https://dev.jpop.nepqaq.asia';
  assert.equal((await call('cloud/audio', 'OPTIONS', '', undefined, 204, android)).get('Access-Control-Allow-Origin'), android);
  await call('auth/me', 'GET', '', undefined, 401);
  await call('auth/login', 'POST', '', { username: 'alice', password: 'bad' }, 401);
  const { token } = await call('auth/login', 'POST', '', { username: 'alice', password: 'test-pass' });
  assert.equal(db.prepare('SELECT iterations FROM users').get().iterations, 2000);
  assert.deepEqual((await call('auth/me', 'GET', token)).user, { username: 'Alice', id: uid, email: null });
  assert.equal((await call('cloud/user-data', 'GET', token)).dictionaryJson, '{"歌":"うた"}');
  assert.equal((await call('cloud/songs/abc', 'GET', token)).lyricJson, '{"notes":"升调"}');
  assert.deepEqual(await call('cloud/audio?songId=abc', 'GET', token), data);
  const bob = { username: 'Bob', password: '12345678' };
  const { token: other } = await call('auth/register', 'POST', '', bob);
  await call('auth/register', 'POST', '', bob, 409);
  assert.deepEqual((await call('cloud/songs', 'GET', other)).songs, []);
  await call('cloud/songs/abc', 'GET', other, undefined, 404);
  await call('cloud/audio?songId=abc', 'GET', other, undefined, 404);
  await call('cloud/user-data', 'PUT', other, { configJson: { mode: 'dark' } });
  assert.equal((await call('cloud/user-data', 'GET', other)).configJson, '{"mode":"dark"}');
  const hit = await call('cloud/audio/lookup?title=星', 'GET', other);
  assert.equal(hit.audioPath, path);
  await call('cloud/songs/def', 'PUT', other, { title: '星', audioPath: path, lyricJson: { notes: '降调' } });
  await call('cloud/songs/abc', 'DELETE', token);
  await call('cloud/audio?songId=abc', 'GET', token, undefined, 404);
  assert.deepEqual(await call('cloud/audio?songId=def', 'GET', other), data);
  await call('cloud/audio?songId=def', 'DELETE', other);
  await call('cloud/audio?songId=def', 'GET', other, undefined, 404);
  await call('cloud/audio?songId=def', 'PUT', other, data);
  assert.deepEqual(await call('cloud/audio?songId=def', 'GET', other), data);
  assert.equal(globalThis.fetch.mock.callCount(), 0);
});
