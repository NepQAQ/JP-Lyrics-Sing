// 歌单接线回归测试：云同步合并分支、网易云歌词 payload 契约、批量导入不触发交互副作用。
// 运行：node --test tests/playlist-integration.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mergeConfig } from '../public/js/cloud.js';
import { api } from '../public/js/api.js';
import { normalizeNeteaseLine } from '../public/js/netease-lyrics.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
// 静态接线检查只看代码，不看注释（注释里会描述「不调用 openSong」之类的话）
const codeOnly = (p) => read(p).split('\n')
  .filter((line) => !line.trimStart().startsWith('//'))
  .join('\n');

// ---------------------------------------------------------------- mergeConfig

test('mergeConfig：playlists 按 id 合并，不再被远端整份覆盖', () => {
  const local = {
    playlists: [{ id: 'a', updatedAt: 100, tracks: [{ id: '1', status: 'imported', localId: 's1' }] }],
    fontJp: 1.2,
  };
  const remote = {
    playlists: [{ id: 'b', updatedAt: 200, tracks: [{ id: '2', status: 'pending' }] }],
    fontJp: 1.5,
  };
  const merged = mergeConfig(local, remote);
  assert.deepEqual(merged.playlists.map((p) => p.id), ['a', 'b']);
  assert.equal(merged.playlists[0].tracks[0].localId, 's1');
  assert.equal(merged.fontJp, 1.5, '普通设置仍由云端覆盖');
});

test('mergeConfig：删除墓碑跨设备生效，本地独有的歌单不丢', () => {
  const local = { playlists: [{ id: 'a', updatedAt: 100, deleted: false, tracks: [] }] };
  const remote = { playlists: [{ id: 'a', updatedAt: 300, deleted: true, tracks: [] }] };
  const merged = mergeConfig(local, remote);
  assert.equal(merged.playlists.length, 1);
  assert.equal(merged.playlists[0].deleted, true);
});

test('mergeConfig：activePlaylistId 是设备专属，不被云端覆盖', () => {
  assert.equal(mergeConfig({ activePlaylistId: 'a' }, { activePlaylistId: 'b' }).activePlaylistId, 'a');
  assert.equal(mergeConfig({ cloudSync: false }, { cloudSync: true }).cloudSync, false);
});

// ---------------------------------------------------------------- api.online 契约

function withMockFetch(handler, fn) {
  const originalFetch = globalThis.fetch;
  const originalStorage = globalThis.localStorage;
  const originalLocation = globalThis.location;
  globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  globalThis.location = { hostname: 'jp.example.com' }; // 同源部署，proxyBase() 返回 ''
  globalThis.fetch = async (url, init = {}) => {
    const result = handler(String(url), init);
    return result instanceof Response
      ? result
      : new Response(JSON.stringify(result), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  return Promise.resolve(fn()).finally(() => {
    globalThis.fetch = originalFetch;
    globalThis.localStorage = originalStorage;
    globalThis.location = originalLocation;
  });
}

test('neteaseSongPayload：时间轴 / 翻译 / 逐字 / 罗马音映射，制作信息过滤，毫秒转秒', async () => {
  const lyric = {
    id: 999,
    lines: [
      { time: 1.2, duration: 2.5, text: '風に触った', zh: '迎着风', romaji: 'ka ze ni fu re tta', wordTiming: [[0, 300, '風']] },
      { time: 4.0, duration: 0, text: '作词：某某', zh: '' },
      { time: 5.0, duration: 0, text: '空を見た', zh: '望向天空' },
    ],
  };
  await withMockFetch((url) => {
    assert.ok(url.includes('/api/lyric?id=999'), url);
    return lyric;
  }, async () => {
    const payload = await api.online.neteaseSongPayload({
      id: 999, title: '歌名', artist: '歌手', album: '专辑', duration: 305000,
    });
    assert.equal(payload.source, 'netease');
    assert.equal(payload.sourceId, '999');
    assert.equal(payload.title, '歌名');
    assert.equal(payload.duration, 305, '毫秒 → 秒');
    assert.equal(payload.timeline, 'synced');
    assert.equal(payload.lines.length, 2, '制作信息行被过滤');
    assert.equal(payload.filteredCount, 1);
    assert.equal(payload.lines[0].end, 3.7);
    assert.equal(payload.lines[0].zh, '迎着风');
    assert.equal(payload.lines[0].roma, 'ka ze ni fu re tta');
    assert.deepEqual(payload.lines[0].wordTiming, [[0, 300, '風']]);
    assert.equal(payload.lines[1].end, null);
    assert.equal(payload.lines[1].roma, null);
  });
});

test('neteaseSongPayload：整首都是制作信息时抛错（批量队列标 no-lyric）', async () => {
  await withMockFetch(() => ({
    id: 1, lines: [{ time: 1, duration: 1, text: '作曲：某某' }],
  }), async () => {
    await assert.rejects(
      () => api.online.neteaseSongPayload({ id: 1, title: 'x' }),
      /没有可用歌词/
    );
  });
});

test('网易云注音括号只在汉字后清理，逐字时间轴随文本同步裁剪', async () => {
    const lyric = {
      id: 123,
      lines: [{
        time: 1, duration: 2, text: '心(こころ)を（歌って）',
        romaji: 'ko ko ro wo',
        wordTiming: [
          { text: '心(', starttime: 1000, endtime: 1200 },
          { text: 'こころ)', starttime: 1200, endtime: 1500 },
          { text: 'を（歌って）', starttime: 1500, endtime: 3000 },
        ],
      }],
    };
    await withMockFetch(() => lyric, async () => {
      const [line] = (await api.online.neteaseSongPayload({ id: 123 })).lines;
      assert.equal(line.text, '心を（歌って）');
      assert.equal(line.roma, 'ko ko ro wo');
      assert.deepEqual(line.wordTiming.map((word) => word.text), ['心', 'を（歌って）']);
      assert.equal(line.wordTiming[1].starttime, 1500);
    });
    assert.equal(normalizeNeteaseLine({ text: '愛（アイ）を(ああ) 永遠(とわ)' }).text, '愛を(ああ) 永遠');
    assert.equal(normalizeNeteaseLine({ text: '歌 (うた) (yeah) 空（sora）' }).text, '歌 (うた) (yeah) 空（sora）');
});

test('注音清理遇到不匹配逐字内容时保留行时间并弃用不可信逐字时间', () => {
    const originalWarn = console.warn;
    const warnings = [];
    console.warn = (...args) => warnings.push(args);
    try {
      const out = normalizeNeteaseLine({ time: 1, text: '心(こころ)', wordTiming: [{ text: '其他' }] });
      assert.equal(out.text, '心');
      assert.equal(out.time, 1);
      assert.equal(out.wordTiming, null);
      assert.equal(warnings.length, 1);
    } finally { console.warn = originalWarn; }
});

test('歌单接口挂到 api.online，DEFAULT_SETTINGS 含新键', () => {
  for (const name of ['playlistSearch', 'playlist', 'playlistTracks', 'neteaseSongPayload']) {
    assert.equal(typeof api.online[name], 'function', name);
  }
  const source = read('public/js/api.js');
  assert.match(source, /playlists:\s*\[\]/);
  assert.match(source, /activePlaylistId:\s*''/);
});

// ---------------------------------------------------------------- 批量导入接线

test('批量导入只走数据层，不调用 openSong / autoEnrich / confirm', () => {
  const source = codeOnly('public/js/playlists.js');
  assert.doesNotMatch(source, /openSong\s*\(/);
  assert.doesNotMatch(source, /autoEnrich/);
  assert.doesNotMatch(source, /confirm\s*\([^)]*歌词/);
  assert.doesNotMatch(source, /from '\.\/song\.js'/);
  assert.match(source, /api\.online\.neteaseSongPayload/);
  assert.match(source, /api\.importSong/);
  assert.match(source, /beginBulkImport\(\)/);
  assert.match(source, /endBulkImport\(\)/);
});

test('搜索弹窗复用同一份 payload，歌词映射不再有两套实现', () => {
  const search = read('public/js/search.js');
  assert.match(search, /neteaseSongPayload/);
  assert.doesNotMatch(search, /wordTiming:\s*Array\.isArray/, '映射逻辑已收敛到 api.js');
});

test('importSong 仍是按 source + sourceId 幂等，批量导入天然去重', () => {
  const source = read('public/js/api.js');
  assert.match(source, /s\.source === source && s\.sourceId === sourceId/);
});

test('侧栏 / 对话框 / 样式 / 入口均已接线', () => {
  const html = read('public/index.html');
  for (const id of ['playlist-bar', 'playlist-progress', 'dlg-playlist', 'pl-link-input', 'pl-q',
    'pl-manage-list', 'pl-pause', 'pl-cancel', 'pl-start', 'pl-results', 'pl-progress-fill']) {
    assert.ok(html.includes(`id="${id}"`), `缺少 #${id}`);
  }
  assert.ok(html.includes('css/playlists.css'));
  assert.ok(html.includes('data-cmd="playlist"'));
  assert.ok(fs.existsSync(path.join(root, 'public/css/playlists.css')));
  const main = read('public/js/main.js');
  assert.match(main, /initPlaylists\(\)/);
  assert.match(main, /case 'playlist'/);
  const library = read('public/js/library.js');
  assert.match(library, /getActivePlaylist/);
  assert.match(library, /playlist:import-track/);
});
