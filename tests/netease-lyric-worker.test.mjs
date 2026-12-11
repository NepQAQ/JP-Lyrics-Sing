import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/src/index.js';

test('网易云歌词请求包含罗马音参数并返回同源罗马音', async () => {
  const originalFetch = globalThis.fetch;
  const originalCaches = globalThis.caches;
  let upstream;
  let cacheKey;
  globalThis.fetch = async (input) => {
    upstream = new URL(input);
    return Response.json({
      code: 200,
      lrc: { lyric: '[00:01.00]夢\n[00:03.00]空' },
      romalrc: { lyric: '[00:01.00]yu me\n[00:03.00]so ra' },
    });
  };
  globalThis.caches = { default: {
    match: async (request) => { cacheKey = new URL(request.url); return null; },
    put: async () => {},
  } };
  try {
    const response = await worker.fetch(new Request('https://proxy.test/api/lyric?id=123'), {}, { waitUntil() {} });
    const data = await response.json();
    assert.equal(response.status, 200);
    assert.equal(upstream.searchParams.get('rv'), '-1');
    assert.equal(upstream.searchParams.get('yrv'), '-1');
    assert.equal(upstream.searchParams.get('ytv'), '-1');
    assert.equal(cacheKey.searchParams.get('__cache'), 'lyric-v2:v4');
    assert.equal(data.hasRomaji, true);
    assert.deepEqual(data.lines.map(line => line.romaji), ['yu me', 'so ra']);
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.caches = originalCaches;
  }
});
