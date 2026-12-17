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
import { syncCos } from '../deploy/tencent/cos-sync.mjs';
import { createCos } from '../deploy/tencent/cos.mjs';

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
    if (response.headers.get('Content-Type').startsWith('audio/')) {
      const body = Buffer.from(await response.arrayBuffer());
      assert.equal(response.headers.get('Content-Length'), String(body.length));
      return body;
    }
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
  env.musicdlIds = new Set([uid]);
  const search = 'cloud/musicdl/search', download = 'cloud/musicdl/download';
  const progress = 'cloud/musicdl/progress';
  assert.equal((await call('auth/me', 'GET', token)).user.musicdl, true);
  assert.equal((await call('auth/me', 'GET', other)).user.musicdl, undefined);
  await call(search, 'POST', '', { q: 'test' }, 401);
  await call(search, 'POST', other, { uid, q: 'test' }, 403);
  await call(download, 'POST', other, { ticket: 'a'.repeat(40) }, 403);
  await call(progress, 'POST', other, { ticket: 'a'.repeat(40), uid }, 403);
  await call(progress, 'POST', token, { ticket: 'invalid' }, 400);
  await call(download, 'POST', token, { ticket: 'https://example.com' }, 400);
  await call(search, 'POST', token, { q: '  ' }, 400);
  await call(search, 'POST', token, { q: 'test' }, 403, 'https://other.invalid');
  await call(search, 'GET', token, undefined, 405);
  assert.equal(globalThis.fetch.mock.callCount(), 0);
  globalThis.fetch.mock.mockImplementation((url, init) => {
    assert.equal(init.headers.Authorization, undefined);
    if (url.endsWith('/progress')) {
      assert.deepEqual(JSON.parse(init.body), { ticket: 'a'.repeat(40), uid });
      return Promise.resolve(Response.json({ loaded: 7, total: 10 }));
    }
    if (url.endsWith('/search')) {
      assert.deepEqual(JSON.parse(init.body), { q: 'test', uid });
      return Promise.resolve(Response.json({ results: [] }));
    }
    return Promise.resolve(new Response(data, { headers: { 'Content-Type': 'audio/mpeg', 'Content-Length': data.length } }));
  });
  assert.deepEqual(await call(search, 'POST', token, { uid: 'wrong', q: 'test', url: 'bad' }, 200, android), { results: [] });
  assert.deepEqual(await call(download, 'POST', token, { ticket: 'a'.repeat(40) }), data);
  assert.deepEqual(await call(progress, 'POST', token, { ticket: 'a'.repeat(40), uid: 'wrong' }, 200, android),
    { loaded: 7, total: 10 });
  assert.equal(globalThis.fetch.mock.callCount(), 3);
  globalThis.fetch.mock.resetCalls();
  globalThis.fetch.mock.mockImplementation(() => { throw Error('Unexpected outbound fetch'); });
  for (let n = 1; n <= 5; n++) {
    const song = { title: 'temp', updatedAt: 1000 + n, lyricJson: { mark: n } };
    await call('cloud/songs/round', 'PUT', token, song);
    const audio = 'cloud/audio?songId=round';
    const bytes = Buffer.from([n, 4, 5]);
    await call(audio + '&version=' + song.updatedAt, 'PUT', token, bytes);
    await call('cloud/songs/round', 'PUT', token, { ...song, updatedAt: 990 }, 409);
    await call(audio + '&version=990', 'PUT', token, data, 409);
    await call(audio + '&version=990', 'DELETE', token, undefined, 409);
    assert.deepEqual(await call(audio, 'GET', token), bytes);
    assert.equal(JSON.parse((await call('cloud/songs/round', 'GET', token)).lyricJson).mark, n);
  }
  await call('cloud/songs/round', 'DELETE', token);
  await call('auth/register', 'POST', '', bob, 409);
  assert.deepEqual((await call('cloud/songs', 'GET', other)).songs, []);
  await call('cloud/songs/abc', 'GET', other, undefined, 404);
  await call('cloud/audio?songId=abc', 'GET', other, undefined, 404);
  const fixture = { bucket: 'demo-111111111', secretId: 'fixture-id', secretKey: 'local-only-test-key' };
  env.cos = createCos(fixture);
  const remote = new Map();
  const copies = {
    upload: async (key, bytes) => remote.set(key, Buffer.from(bytes)),
    verify: async (key, size) => {
      assert.equal(remote.get(key).length, size);
      assert.equal(createHash('sha256').update(remote.get(key)).digest('hex'), key);
    },
    remove: async key => remote.delete(key),
  };
  const direct = 'cloud/audio?delivery=direct&songId=';
  assert.equal((await syncCos(db, copies)).ready, 1);
  const ticket = await call(direct + 'abc', 'GET', token);
  assert.equal(ticket.sha256, digest);
  assert.equal(ticket.size, data.length);
  assert.equal(new URL(ticket.url).pathname, '/audio-v1/' + digest);
  assert.ok(new URL(ticket.url).searchParams.has('q-signature'));
  await call(direct + 'abc', 'GET', '', undefined, 401);
  await call(direct + 'abc', 'GET', other, undefined, 404);
  assert.deepEqual(await call('cloud/audio?songId=abc', 'GET', token), data);
  await call('cloud/user-data', 'PUT', other, { configJson: { mode: 'dark' } });
  assert.equal((await call('cloud/user-data', 'GET', other)).configJson, '{"mode":"dark"}');
  const hit = await call('cloud/audio/lookup?title=星', 'GET', other);
  assert.equal(hit.audioPath, path);
  await call('cloud/songs/def', 'PUT', other, { title: '星', audioPath: path, lyricJson: { notes: '降调' } });
  await call('cloud/songs/abc', 'DELETE', token);
  await call('cloud/audio?songId=abc', 'GET', token, undefined, 404);
  await call(direct + 'abc', 'GET', token, undefined, 404);
  assert.equal((await call(direct + 'def', 'GET', other)).sha256, digest);
  assert.deepEqual(await call('cloud/audio?songId=def', 'GET', other), data);
  await call('cloud/audio?songId=def', 'DELETE', other);
  await call('cloud/audio?songId=def', 'GET', other, undefined, 404);
  await call('cloud/audio?songId=def', 'PUT', other, data);
  assert.deepEqual(await call('cloud/audio?songId=def', 'GET', other), data);
  assert.equal(globalThis.fetch.mock.callCount(), 0);
  assert.deepEqual(await call(direct + 'def', 'GET', other), data);
  assert.equal((await syncCos(db, copies)).copied, 0);
  assert.equal((await call(direct + 'def', 'GET', other)).sha256, digest);
  const replace = bytes => call('cloud/audio?songId=def', 'PUT', other, Buffer.from(bytes));
  await replace([7, 8, 9]);
  const race = await syncCos(db, { ...copies, verify: async () => replace([8, 9, 0]) });
  assert.equal(race.ready, 0);
  assert.deepEqual(await call(direct + 'def', 'GET', other), Buffer.from([8, 9, 0]));
  assert.equal((await syncCos(db, copies)).ready, 1);
  const current = await call(direct + 'def', 'GET', other);
  assert.notEqual(current.sha256, digest);
  await syncCos(db, copies, { now: Date.now() + 90000000, audit: true });
  assert.deepEqual([...remote.keys()], [current.sha256]);
});
