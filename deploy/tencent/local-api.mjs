import { randomUUID } from 'node:crypto';
import { ApiError, CLOUD_CORS, corsHeaders, errorResponse, jsonResponse } from '../../worker/src/http.js';
import {
  createLoginLimiter, requireUser, clientIp, createPasswordRecord, verifyPassword, issueUserToken,
} from '../../worker/src/auth.js';
import {
  USERNAME_RE, EMAIL_RE, MAX_JSON_BYTES, MAX_AUDIO_BYTES, MAX_AUDIO_JSON_BYTES,
  readJsonBody, readBytesBody, base64ToBytes, stringifyField, parseJsonSafe,
  clampStr, assertSongId, lookupKey,
} from '../../worker/src/cloud.js';
import { nameKey, transaction } from './store.mjs';

function field(value, limit = 1048576) {
  const text = stringifyField(value);
  if (text.length > limit) throw new ApiError(413, 'PAYLOAD_TOO_LARGE', '内容过大');
  return text;
}

function songId(value) {
  const id = assertSongId(value);
  if (id.includes('/') || id.includes('\\') || id === '.' || id === '..') {
    throw new ApiError(400, 'BAD_REQUEST', '无效的歌曲 ID');
  }
  return id;
}

function audioType(value) {
  return /^audio\/[\w.+-]+$/i.test(value) ? value : 'application/octet-stream';
}

function enforceLimit(limiter, key) {
  const limit = limiter.check(key);
  if (!limit.allowed) throw new ApiError(429, 'RATE_LIMITED', '尝试过于频繁，请稍后再试', {
    'Retry-After': String(limit.retryAfterSeconds),
  });
}

export function localApi(env, db) {
  const login = createLoginLimiter();
  const register = createLoginLimiter();
  const mdlBuckets = new Map();
  const enabled = uid => env.musicdlIds?.has(uid) === true;
  const profile = user => enabled(user.id) ? { ...user, musicdl: true } : user;
  const get = (sql, ...args) => db.prepare(sql).get(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  const summary = 'songId,title,artist,badges,audioPath,updatedAt';
  const songRow = (uid, id) => get('SELECT ' + summary + ',lyricJson FROM songs WHERE owner=? AND songId=?', uid, id);
  const describe = row => ({ ...row, badges: parseJsonSafe(row.badges) });
  const removeUnused = path => run('DELETE FROM audio WHERE path=? AND NOT EXISTS (SELECT 1 FROM songs WHERE audioPath=?)', path, path);

  async function authenticate(request, signup) {
    const body = await readJsonBody(request, 16384);
    const username = String(body?.username ?? '').trim();
    const password = String(body?.password ?? '');
    const email = String(body?.email || '').trim() || null;
    const key = nameKey(username);
    const ip = clientIp(request);
    const bucket = signup ? ip : key + '|' + ip;
    const limiter = signup ? register : login;
    enforceLimit(limiter, bucket);
    limiter.record(bucket);
    let user;
    if (signup) {
      if (!USERNAME_RE.test(username) || password.length < 8 || password.length > 128 ||
          (email && (email.length > 254 || !EMAIL_RE.test(email)))) {
        throw new ApiError(400, 'BAD_REQUEST', '请检查用户名、密码长度（8–128 位）和邮箱格式');
      }
      const record = await createPasswordRecord(password, env);
      user = { id: randomUUID(), username, email };
      const inserted = run('INSERT INTO users VALUES (?,?,?,?,?,?,?) ON CONFLICT(nameKey) DO NOTHING',
        user.id, username, key, email, record.salt, record.hash, record.iterations);
      if (!inserted.changes) throw new ApiError(409, 'USERNAME_TAKEN', '用户名已被占用');
    } else {
      const row = get('SELECT * FROM users WHERE nameKey=?', key);
      if (!row || !await verifyPassword(password, row.salt, row.iterations, row.hash)) {
        throw new ApiError(401, 'BAD_CREDENTIALS', '用户名或密码错误');
      }
      user = { id: row.id, username: row.username, email: row.email };
      if (row.iterations < env.PBKDF2_ITERATIONS) {
        const next = await createPasswordRecord(password, env);
        run('UPDATE users SET salt=?,hash=?,iterations=? WHERE id=? AND hash=?',
          next.salt, next.hash, next.iterations, user.id, row.hash);
      }
    }
    limiter.reset(bucket);
    return { user: profile(user), token: await issueUserToken(user, env) };
  }

  async function route(request, url, headers, legacyAndroid) {
    const path = url.pathname.replace(/\/+$/, '');
    const method = request.method;
    if (path === '/api/cloud/status' && method === 'GET') {
      // Older Android clients use provider names as feature flags on their original API host.
      const legacy = legacyAndroid ? { dataverse: true, sharepoint: true } : {};
      return { cloud: { auth: true, sync: true, audio: true, storage: 'sqlite', ...legacy,
        ...(env.cos ? { audioDelivery: 'cos' } : {}) } };
    }
    if (method === 'POST' && ['/api/auth/register', '/api/auth/login'].includes(path)) {
      return authenticate(request, path.endsWith('/register'));
    }
    const { uid } = await requireUser(request, env);
    const user = get('SELECT id,username,email FROM users WHERE id=?', uid);
    if (!user) throw new ApiError(401, 'UNAUTHORIZED', '账号不存在');
    if (path === '/api/auth/me' && method === 'GET') return { user: profile(user) };
    if (/^\/api\/cloud\/musicdl\/(search|download|progress)$/.test(path)) {
      if (!enabled(uid)) throw new ApiError(403, 'FORBIDDEN', '此账号未开通音频获取');
      if (method !== 'POST') throw new ApiError(405, 'METHOD_NOT_ALLOWED', '请使用 POST');
      const input = await readJsonBody(request, 4096);
      const download = path.endsWith('/download');
      const progress = path.endsWith('/progress');
      const payload = { uid };
      if (download || progress) {
        if (!/^[0-9a-f]{40}$/.test(String(input?.ticket))) throw new ApiError(400, 'BAD_REQUEST', '请选择搜索结果');
        payload.ticket = String(input.ticket);
      } else {
        payload.q = String(input?.q || '').trim();
        if (!payload.q || payload.q.length > 120) throw new ApiError(400, 'BAD_REQUEST', '请输入歌名或歌手');
        if (/^[1-9]\d{0,14}$/.test(String(input?.sid))) payload.sid = String(input.sid);
      }
      const bucket = uid + path;
      const times = (mdlBuckets.get(bucket) || []).filter(t => t > Date.now() - 60000);
      if (times.length >= (progress ? 180 : download ? 8 : 18)) throw new ApiError(429, 'RATE_LIMITED', '请求频繁，请稍后重试');
      mdlBuckets.set(bucket, [...times, Date.now()]);
      const upstream = await fetch('http://127.0.0.1:18768/' + (progress ? 'progress' : download ? 'download' : 'search'), {
        method: 'POST', body: JSON.stringify(payload), redirect: 'error',
        headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(download ? 95000 : 16000),
      }).catch(() => { throw new ApiError(503, 'MUSICDL_OFFLINE', '音源服务暂不可用'); });
      if (!upstream.ok) {
        const problem = await upstream.json().catch(() => null);
        throw new ApiError(upstream.status, 'MUSICDL_ERROR', problem?.message || '获取失败，请重新搜索');
      }
      if (!download) return upstream.json();
      const length = Number(upstream.headers.get('content-length'));
      if (upstream.headers.get('content-type') !== 'audio/mpeg' || !(length > 0 && length <= MAX_AUDIO_BYTES)) {
        await upstream.body?.cancel();
        throw new ApiError(502, 'BAD_AUDIO', '音频文件无效');
      }
      return new Response(upstream.body, { headers: {
        ...headers, 'Content-Type': 'audio/mpeg', 'Content-Length': String(length), 'X-Content-Type-Options': 'nosniff',
      } });
    }
    if (path === '/api/cloud/user-data') {
      if (method === 'GET') return get('SELECT configJson,dictionaryJson,updatedAt FROM settings WHERE owner=?', uid)
        || { configJson: null, dictionaryJson: null, updatedAt: null };
      if (method === 'PUT') {
        const body = await readJsonBody(request, MAX_JSON_BYTES);
        const updatedAt = String(Date.now());
        run('INSERT OR REPLACE INTO settings VALUES (?,?,?,?)', uid, field(body?.configJson), field(body?.dictionaryJson), updatedAt);
        return { ok: true, updatedAt };
      }
    }
    if (path === '/api/cloud/songs' && method === 'GET') {
      return { songs: db.prepare('SELECT ' + summary + ' FROM songs WHERE owner=? ORDER BY CAST(updatedAt AS INTEGER) DESC')
        .all(uid).map(describe) };
    }
    if (path.startsWith('/api/cloud/songs/')) {
      let decoded;
      try { decoded = decodeURIComponent(path.slice('/api/cloud/songs/'.length)); }
      catch { throw new ApiError(400, 'BAD_REQUEST', '无效歌曲 ID'); }
      const id = songId(decoded);
      const own = 'Songs/' + uid + '/' + id;
      if (method === 'PUT') {
        const body = await readJsonBody(request, MAX_JSON_BYTES);
        const title = clampStr(body?.title, 200);
        const artist = clampStr(body?.artist, 200);
        const ts = Number(body?.updatedAt);
        const updatedAt = String(Number.isFinite(ts) && ts > 0 ? ts : Date.now());
        const prev = songRow(uid, id);
        if (prev && Number(prev.updatedAt) > Number(updatedAt)) {
          throw new ApiError(409, 'STALE_SONG', '云端已有更新版本，请先同步');
        }
        const requested = String(body?.audioPath || '');
        let audioPath = null;
        if (requested === own && get('SELECT 1 FROM audio WHERE path=?', own)) audioPath = own;
        else if (requested && requested === prev?.audioPath) audioPath = requested;
        else if (requested && lookupKey(title, artist)) {
          const refs = db.prepare('SELECT title,artist FROM songs WHERE audioPath=? AND owner<>?').all(requested, uid);
          if (refs.some(r => lookupKey(r.title, r.artist) === lookupKey(title, artist))) audioPath = requested;
        }
        run('INSERT OR REPLACE INTO songs VALUES (?,?,?,?,?,?,?,?)',
          uid, id, title, artist, field(body?.badges, 65536), field(body?.lyricJson), audioPath, updatedAt);
        return { ok: true, updatedAt };
      }
      const row = songRow(uid, id);
      if (!row) throw new ApiError(404, 'SONG_NOT_FOUND', '云端不存在该歌曲');
      if (method === 'GET') return describe(row);
      if (method === 'DELETE') return transaction(db, () => {
        run('DELETE FROM songs WHERE owner=? AND songId=?', uid, id);
        removeUnused(row.audioPath || own);
        return { ok: true };
      });
    }
    const query = url.searchParams;
    if (path === '/api/cloud/audio/lookup' && method === 'GET') {
      const key = lookupKey(query.get('title'), query.get('artist'));
      if (key) {
        const rows = db.prepare('SELECT title,artist,audioPath FROM songs WHERE owner<>? AND audioPath IS NOT NULL');
        for (const row of rows.iterate(uid)) {
          if (lookupKey(row.title, row.artist) === key) return { found: true, ...row };
        }
      }
      return { found: false };
    }
    if (path === '/api/cloud/audio') {
      const checkVersion = id => {
        const expected = query.get('version');
        if (expected && songRow(uid, id)?.updatedAt !== expected) {
          throw new ApiError(409, 'STALE_AUDIO', '歌曲已更新，请同步后再操作音频');
        }
      };
      if (method === 'PUT') {
        const type = request.headers.get('content-type') || '';
        const json = type.includes('application/json') ? await readJsonBody(request, MAX_AUDIO_JSON_BYTES) : null;
        const id = songId(json ? json.songId : query.get('songId'));
        const mime = audioType(json ? json.mime : query.get('mime') || type);
        const data = json ? base64ToBytes(json.data) : await readBytesBody(request, MAX_AUDIO_BYTES);
        if (!data?.byteLength) throw new ApiError(400, 'BAD_REQUEST', '缺少音频数据');
        const own = 'Songs/' + uid + '/' + id;
        return transaction(db, () => {
          checkVersion(id);
          run('INSERT INTO audio VALUES (?,?,?) ON CONFLICT(path) DO UPDATE SET mime=excluded.mime,data=excluded.data',
            own, mime, new Uint8Array(data));
          run('UPDATE songs SET audioPath=? WHERE owner=? AND songId=?', own, uid, id);
          return { ok: true, path: own };
        });
      }
      const id = songId(query.get('songId'));
      const own = 'Songs/' + uid + '/' + id;
      const row = songRow(uid, id);
      const audioPath = row?.audioPath || own;
      if (method === 'GET') {
        // The caller selects a song, never a COS key. Both delivery modes use
        // the same owner/shared-reference check, including orphan audio.
        const allowed = 'a.path=? AND (? OR NOT EXISTS (SELECT 1 FROM songs WHERE audioPath=a.path))';
        const params = [audioPath, row?.audioPath ? 1 : 0];
        if (env.cos && query.get('delivery') === 'direct') {
          const copy = get('SELECT hash,length(a.data) size FROM audio a JOIN cos_audio USING(path) ' +
            'JOIN cos_objects USING(hash) WHERE verified IS NOT NULL AND ' + allowed, ...params);
          if (copy) return { url: env.cos.download(copy.hash), size: copy.size, sha256: copy.hash };
        }
        const audio = get('SELECT data,mime FROM audio a WHERE ' + allowed, ...params);
        if (!audio) throw new ApiError(404, 'AUDIO_NOT_FOUND', '云端不存在该音频文件');
        return new Response(audio.data, { headers: {
          ...headers, 'Content-Type': audioType(query.get('mime') || parseJsonSafe(row?.badges)?.audio?.mime || audio.mime),
          'Content-Length': String(audio.data.byteLength),
          'X-Content-Type-Options': 'nosniff',
        } });
      }
      if (method === 'DELETE') return transaction(db, () => {
        checkVersion(id);
        run('UPDATE songs SET audioPath=NULL WHERE owner=? AND songId=?', uid, id);
        removeUnused(audioPath);
        return { ok: true };
      });
    }
    throw new ApiError(404, 'NOT_FOUND', '云同步接口不存在');
  }

  return async (request, url, legacyAndroid = false) => {
    const opts = { request, env, cors: CLOUD_CORS };
    try {
      const origin = request.headers.get('Origin');
      if (origin && !env.ALLOWED_ORIGINS.split(',').includes(origin)) {
        throw new ApiError(403, 'ORIGIN_NOT_ALLOWED', '来源未授权');
      }
      const headers = corsHeaders(request, env, CLOUD_CORS);
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
      const result = await route(request, url, headers, legacyAndroid);
      return result instanceof Response ? result : jsonResponse(result, opts);
    } catch (err) {
      return errorResponse(err, request, env, { cors: CLOUD_CORS, internalMessage: '云同步服务暂时不可用' });
    }
  };
}
