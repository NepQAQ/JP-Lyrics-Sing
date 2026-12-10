// Worker 歌单端点回归测试：走 worker.fetch 全链路，fetch 上游用 mock 拦截。
// 重点覆盖响应裁剪（原始歌单详情 2.8MB）、v6 → v3 回退、全量 trackIds 与分批补齐顺序。
// 运行：node --test tests/playlist-worker.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/src/index.js';

const BASE = 'https://proxy.test';
const PID = '2137987910';

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status, headers: { 'Content-Type': 'application/json' },
  });
}

function install(handler, { cacheData = null } = {}) {
  const originalFetch = globalThis.fetch;
  const originalCaches = globalThis.caches;
  const calls = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input instanceof URL ? input.href : input);
    calls.push({ url, method: init.method || 'GET', body: init.body || '' });
    const result = handler(url, init);
    return result instanceof Response ? result : jsonResponse(result || {});
  };
  // 默认禁用 caches.default → cachedJson 走 BYPASS；传 cacheData 可验证脏缓存校验
  globalThis.caches = cacheData === null ? undefined : {
    default: {
      match: async () => (cacheData ? jsonResponse(cacheData) : null),
      put: async () => {},
    },
  };
  return {
    calls,
    restore() {
      globalThis.fetch = originalFetch;
      globalThis.caches = originalCaches;
    },
  };
}

async function call(path, env = {}) {
  const res = await worker.fetch(new Request(BASE + path), env, { waitUntil() {} });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* 非 JSON 响应 */ }
  return { status: res.status, json, text, headers: res.headers };
}

function bigTrack(id) {
  return {
    id, name: `歌曲 ${id}`,
    ar: [{ id: 1, name: '歌手A' }, { id: 2, name: '歌手B' }],
    al: { name: '专辑', picUrl: 'https://p/'.padEnd(500, 'x') },
    dt: 305000,
    privileges: Array.from({ length: 20 }, () => ({ id, fee: 0, cp: 1 })),
    alias: ['x'.repeat(200)],
  };
}

test('playlist/search：裁剪上游大字段，只返回 6 个必要字段', async () => {
  const m = install((url) => {
    if (url.includes('/api/search/get')) {
      return {
        code: 200,
        result: {
          playlistCount: 539,
          playlists: [{
            id: PID, name: '评论过万日语歌合集', coverImgUrl: 'http://p/1.jpg',
            creator: { nickname: '寂静和光', userId: 123, detail: 'x'.repeat(5000) },
            trackCount: 1212, description: '一些日语歌', subscribers: 99999,
            highQuality: true, specialType: 0,
          }],
        },
      };
    }
    return {};
  });

  try {
    const r = await call('/api/playlist/search?q=' + encodeURIComponent('日语') + '&limit=5');
    assert.equal(r.status, 200);
    assert.equal(r.json.source, 'netease');
    assert.equal(r.json.query, '日语');
    assert.equal(r.json.count, 1);
    assert.equal(r.json.total, 539);
    assert.deepEqual(Object.keys(r.json.results[0]),
      ['id', 'name', 'cover', 'creator', 'trackCount', 'description']);
    assert.equal(r.json.results[0].id, PID);
    assert.equal(r.json.results[0].creator, '寂静和光');
    assert.equal(r.json.results[0].cover, 'https://p/1.jpg', 'HTTP 封面必须升级，避免混合内容被拦');
    assert.ok(r.text.length < 2000, `响应应裁剪：实际 ${r.text.length} 字节`);
    assert.ok(m.calls[0].url.includes('type=1000'), '歌单搜索必须用 type=1000');
    assert.ok(m.calls[0].url.includes('limit=5'));
    assert.equal(r.headers.get('Cache-Control'), 'no-store');
  } finally { m.restore(); }
});

test('公开歌单接口不会将服务器上的网易云 Cookie 发送给上游', async () => {
  const m = install((url, init) => {
    assert.ok(!new Headers(init.headers).get('cookie')?.includes('test-secret-cookie'));
    if (url.includes('/api/search/get')) return { result: { playlists: [{ id: 1 }] } };
    if (url.includes('/api/v6/playlist/detail')) return { playlist: { tracks: [bigTrack(1)] } };
    if (url.includes('/api/v3/song/detail')) return { songs: [bigTrack(1)] };
    return {};
  });
  try {
    const env = { NETEASE_COOKIE: 'test-secret-cookie' };
    assert.equal((await call('/api/playlist/search?q=test', env)).status, 200);
    assert.equal((await call('/api/playlist?id=1', env)).status, 200);
    assert.equal((await call('/api/playlist/tracks?ids=1', env)).status, 200);
  } finally { m.restore(); }
});

test('playlist/search：路径式关键词生效，缓存命中关键词不一致时重新取', async () => {
  const m = install(() => ({
    code: 200,
    result: { playlistCount: 3, playlists: [{ id: 111, name: '日语歌单', trackCount: 10 }] },
  }), { cacheData: { source: 'netease', query: '别的词', count: 1, results: [{ id: 999, name: '串缓存' }] } });
  try {
    const r = await call('/api/playlist/search/' + encodeURIComponent('日语'));
    assert.equal(r.status, 200);
    assert.equal(r.json.query, '日语');
    assert.equal(r.json.results[0].id, '111', '脏缓存不能被返回');
    assert.equal(r.headers.get('X-Cache'), 'MISS');
  } finally { m.restore(); }
});

test('playlist：v6 详情保留全量 trackIds、裁出 1000 首元数据、标出待补齐 id', async () => {
  const allIds = Array.from({ length: 1205 }, (_, i) => ({ id: 100000 + i }));
  const m = install((url) => {
    if (url.includes('/api/v6/playlist/detail')) {
      return {
        code: 200,
        playlist: {
          id: PID, name: '大歌单', coverImgUrl: 'http://p/c.jpg',
          creator: { nickname: '作者' }, trackCount: 1205,
          trackIds: allIds,
          tracks: allIds.slice(0, 1000).map((t) => bigTrack(t.id)),
          subscribers: Array.from({ length: 50 }, () => ({ x: 1 })),
        },
      };
    }
    return {};
  });
  try {
    const r = await call('/api/playlist?id=' + PID);
    assert.equal(r.status, 200);
    assert.equal(r.json.via, 'v6');
    assert.equal(r.json.id, PID);
    assert.equal(r.json.name, '大歌单');
    assert.equal(r.json.creator, '作者');
    assert.equal(r.json.cover, 'https://p/c.jpg');
    assert.equal(r.json.trackCount, 1205);
    assert.equal(r.json.trackIds.length, 1205);
    assert.equal(r.json.tracks.length, 1000);
    assert.equal(r.json.missingIds.length, 205);
    assert.equal(r.json.missingIds[0], '101000');
    assert.equal(r.json.truncated, true);
    assert.deepEqual(Object.keys(r.json.tracks[0]), ['id', 'title', 'artist', 'album', 'duration']);
    assert.equal(r.json.tracks[0].artist, '歌手A / 歌手B');
    assert.equal(r.json.tracks[0].duration, 305000, 'duration 保持毫秒，与 /api/search 一致');
    assert.ok(r.text.length < 200 * 1024, `响应应远小于上游 2.8MB：实际 ${r.text.length}`);
  } finally { m.restore(); }
});

test('playlist：v6 失败时回退 v3 详情', async () => {
  const m = install((url) => {
    if (url.includes('/api/v6/playlist/detail')) return new Response('{}', { status: 502 });
    if (url.includes('/api/playlist/detail')) {
      return { code: 200, result: { trackCount: 2, tracks: [bigTrack(1), bigTrack(2)] } };
    }
    return {};
  });
  try {
    const r = await call('/api/playlist?id=' + PID);
    assert.equal(r.status, 200);
    assert.equal(r.json.via, 'v3');
    assert.equal(r.json.tracks.length, 2);
    assert.deepEqual(r.json.trackIds, ['1', '2']);
    assert.equal(r.json.missingIds.length, 0);
  } finally { m.restore(); }
});

test('playlist：两个策略都拿不到曲目时返回 502，不缓存空结果', async () => {
  const m = install(() => ({ code: 200, result: {}, playlist: {} }));
  try {
    const r = await call('/api/playlist?id=' + PID);
    assert.equal(r.status, 502);
    assert.equal(r.json.error.code, 'UPSTREAM_PLAYLIST_FAILED');
  } finally { m.restore(); }
});

test('playlist/tracks：POST v3/song/detail，按请求 ids 重排、裁字段、限 100 个', async () => {
  const m = install((url) => {
    if (url.includes('/api/v3/song/detail')) {
      // 上游故意乱序，验证按请求顺序重排
      return { code: 200, songs: [bigTrack(2), bigTrack(1), bigTrack(3)] };
    }
    return {};
  });
  try {
    const r = await call('/api/playlist/tracks?ids=1,2,3,3');
    assert.equal(r.status, 200);
    assert.equal(r.json.count, 3);
    assert.deepEqual(r.json.tracks.map((t) => t.id), ['1', '2', '3']);
    assert.deepEqual(Object.keys(r.json.tracks[0]), ['id', 'title', 'artist', 'album', 'duration']);
    assert.equal(m.calls[0].method, 'POST');
    const body = new URLSearchParams(m.calls[0].body);
    assert.deepEqual(JSON.parse(body.get('c')), [{ id: 1 }, { id: 2 }, { id: 3 }]);
    assert.ok(m.calls[0].url.includes('/api/v3/song/detail'));
  } finally { m.restore(); }
});

test('playlist/tracks：单批最多 100 个 id', async () => {
  const m = install(() => ({ songs: [] }));
  try {
    const ids = Array.from({ length: 140 }, (_, i) => String(1000 + i)).join(',');
    const r = await call('/api/playlist/tracks?ids=' + ids);
    assert.equal(r.status, 200);
    const body = new URLSearchParams(m.calls[0].body);
    assert.equal(JSON.parse(body.get('c')).length, 100);
  } finally { m.restore(); }
});

test('歌单端点：参数校验错误码', async () => {
  const m = install(() => ({}));
  try {
    assert.equal((await call('/api/playlist?id=abc')).json.error.code, 'INVALID_ID');
    assert.equal((await call('/api/playlist')).json.error.code, 'INVALID_ID');
    assert.equal((await call('/api/playlist/search')).json.error.code, 'MISSING_QUERY');
    assert.equal((await call('/api/playlist/tracks?ids=')).json.error.code, 'MISSING_IDS');
    assert.equal((await call('/api/playlist/tracks?ids=abc')).json.error.code, 'MISSING_IDS');
  } finally { m.restore(); }
});

test('歌单端点：根路由 /api 列出新接口', async () => {
  const m = install(() => ({}));
  try {
    const r = await call('/api');
    assert.equal(r.status, 200);
    assert.ok(r.json.endpoints.playlistSearch);
    assert.ok(r.json.endpoints.playlist);
    assert.ok(r.json.endpoints.playlistTracks);
  } finally { m.restore(); }
});
