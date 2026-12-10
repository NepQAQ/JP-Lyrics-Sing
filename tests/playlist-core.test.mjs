// 歌单纯数据层测试：链接解析、详情转文档、元数据补齐、导入计划（去重 / 续跑 / 重试）、
// 多端合并（按 id LWW + 墓碑 + 保留 localId）、configJson 体积保护。
// 运行：node --test tests/playlist-core.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PLAYLIST_LIMITS, parsePlaylistInput, visiblePlaylists, getActivePlaylist,
  makePlaylistFromDetail, applyTrackMeta, missingMetaIds, playlistImportStats,
  updatePlaylistTrack, buildImportPlan, classifyImportError, backoffDelay,
  mergePlaylists, compactPlaylistsForStorage, totalPlaylistTracks,
  createLocalPlaylist, addSongToPlaylist, addTrackToPlaylist, removePlaylistTrack, reorderPlaylistTracks,
  deduplicatePlaylist, sortedPlaylistTracks,
} from '../public/js/playlist-core.js';

const t = (id, status = 'pending', extra = {}) => ({
  id: String(id), index: Number(id), title: `歌${id}`, artist: '歌手', album: '', duration: 300000,
  localId: null, status, retries: 0, error: '', ...extra,
});

const detail = (ids, metas = ids) => ({
  source: 'netease', id: '777', name: '测试歌单', cover: 'https://p/c.jpg', creator: '作者',
  trackCount: ids.length, trackIds: ids.map(String),
  tracks: metas.map((id) => ({ id: String(id), title: `歌${id}`, artist: '歌手', album: '专辑', duration: 300000 })),
});

// ---------------------------------------------------------------- 链接解析

test('parsePlaylistInput：常见网易云歌单链接与分享文本', () => {
  const cases = [
    'https://music.163.com/#/playlist?id=2137987910',
    'https://music.163.com/playlist?id=2137987910&userid=123456789',
    'https://music.163.com/#/my/m/music/playlist?id=2137987910',
    'https://music.163.com/playlist/2137987910',
    '2137987910',
    '分享寂静和光的歌单《评论过万日语歌合集》: https://music.163.com/playlist?id=2137987910 (来自@网易云音乐)',
    'id=2137987910',
  ];
  for (const input of cases) {
    assert.deepEqual(parsePlaylistInput(input), { source: 'netease', id: '2137987910' }, input);
  }
});

test('parsePlaylistInput：无效输入返回 null', () => {
  for (const input of ['', '   ', '随便一段文字', 'https://example.com/page', null, undefined]) {
    assert.equal(parsePlaylistInput(input), null, String(input));
  }
});

// ---------------------------------------------------------------- 详情 → 文档

test('makePlaylistFromDetail：按全量 trackIds 保序，第 1001 首之后留待补齐占位', () => {
  const ids = Array.from({ length: 1205 }, (_, i) => 100000 + i);
  const doc = makePlaylistFromDetail(detail(ids, ids.slice(0, 1000)));
  assert.equal(doc.id, '777');
  assert.equal(doc.tracks.length, 1205);
  assert.equal(doc.trackCount, 1205);
  assert.equal(doc.tracks[0].id, '100000');
  assert.equal(doc.tracks[1000].id, '101000');
  assert.equal(doc.tracks[1000].title, '', '没有元数据的曲目留空标题');
  assert.equal(doc.tracks[1000].status, 'pending');
  assert.deepEqual(missingMetaIds(doc).slice(0, 2), ['101000', '101001']);
  assert.equal(doc.deleted, false);
});

test('makePlaylistFromDetail：重新读取时保留已导入状态与 localId，新增曲目为 pending', () => {
  const old = makePlaylistFromDetail(detail([1, 2, 3]));
  const imported = updatePlaylistTrack(old, '2', { status: 'imported', localId: 'song-2' });
  const next = makePlaylistFromDetail(detail([1, 2, 3, 4]), imported);
  assert.equal(next.tracks.length, 4);
  assert.equal(next.tracks[1].status, 'imported');
  assert.equal(next.tracks[1].localId, 'song-2');
  assert.equal(next.tracks[3].status, 'pending');
  assert.equal(next.createdAt, imported.createdAt, '保留原创建时间');
});

test('applyTrackMeta：按 id 填元数据，不改变曲目顺序与导入状态', () => {
  const ids = [1, 2, 3];
  const doc = makePlaylistFromDetail(detail(ids, [1]));
  const withStatus = updatePlaylistTrack(doc, '1', { status: 'imported', localId: 's1' });
  const filled = applyTrackMeta(withStatus, [
    { id: '3', title: '歌3', artist: 'C', duration: 1000 },
    { id: '2', title: '歌2', artist: 'B', duration: 2000 },
  ]);
  assert.deepEqual(filled.tracks.map((x) => x.id), ['1', '2', '3']);
  assert.equal(filled.tracks[0].status, 'imported');
  assert.equal(filled.tracks[0].localId, 's1');
  assert.equal(filled.tracks[1].title, '歌2');
  assert.equal(missingMetaIds(filled).length, 0);
  assert.equal(doc.tracks[1].title, '', '不改入参');
});

test('playlistImportStats / updatePlaylistTrack：进度统计与不可变更新', () => {
  const original = makePlaylistFromDetail(detail([1, 2, 3, 4]));
  let doc = original;
  assert.deepEqual(playlistImportStats(doc), { total: 4, imported: 0, failed: 0, noLyric: 0, pending: 4, done: 0 });
  doc = updatePlaylistTrack(doc, '1', { status: 'imported', localId: 's1' });
  doc = updatePlaylistTrack(doc, '2', { status: 'no-lyric' });
  doc = updatePlaylistTrack(doc, '3', { status: 'failed', error: 'timeout' });
  assert.deepEqual(playlistImportStats(doc), { total: 4, imported: 1, failed: 1, noLyric: 1, pending: 1, done: 3 });
  assert.equal(original.tracks[0].status, 'pending', '不可变更新：原始文档不被改动');
  assert.equal((doc.tracks.find((x) => x.id === '1')).localId, 's1');
});

// ---------------------------------------------------------------- 导入队列（去重 / 续跑 / 重试）

test('buildImportPlan：只排 pending，已导入不重复拉取（天然去重）', () => {
  let doc = makePlaylistFromDetail(detail([1, 2, 3, 4]));
  doc = updatePlaylistTrack(doc, '1', { status: 'imported', localId: 's1' });
  doc = updatePlaylistTrack(doc, '3', { status: 'no-lyric' });
  assert.deepEqual(buildImportPlan(doc).map((x) => x.id), ['2', '4']);
});

test('buildImportPlan：includeFailed 重试失败项，singleTrackId 精确补导', () => {
  let doc = makePlaylistFromDetail(detail([1, 2, 3]));
  doc = updatePlaylistTrack(doc, '1', { status: 'failed' });
  assert.deepEqual(buildImportPlan(doc).map((x) => x.id), ['2', '3']);
  assert.deepEqual(buildImportPlan(doc, { includeFailed: true }).map((x) => x.id), ['1', '2', '3']);
  assert.deepEqual(buildImportPlan(doc, { singleTrackId: '1' }).map((x) => x.id), ['1'], '失败项可单首重试');
  assert.deepEqual(buildImportPlan(doc, { singleTrackId: '999' }), []);
});

test('buildImportPlan：模拟导入中断后刷新，剩下的才是待跑队列', () => {
  let doc = makePlaylistFromDetail(detail([1, 2, 3, 4, 5]));
  for (const id of ['1', '2']) doc = updatePlaylistTrack(doc, id, { status: 'imported', localId: 's' + id });
  assert.deepEqual(buildImportPlan(doc).map((x) => x.id), ['3', '4', '5']);
});

test('classifyImportError / backoffDelay：无歌词不重试，其它错误 1s→2s→4s', () => {
  assert.equal(classifyImportError('该歌曲没有歌词'), 'no-lyric');
  assert.equal(classifyImportError('该歌曲没有可用歌词'), 'no-lyric');
  assert.equal(classifyImportError('NO_LYRIC'), 'no-lyric');
  assert.equal(classifyImportError('代理 HTTP 429'), 'retry');
  assert.deepEqual([1, 2, 3, 4].map((n) => backoffDelay(n)), [1000, 2000, 4000, 8000]);
  assert.equal(PLAYLIST_LIMITS.maxRetries, 3);
});

// ---------------------------------------------------------------- 多端合并

test('mergePlaylists：本地 / 远端独有歌单都保留', () => {
  const local = [{ id: 'a', updatedAt: 100, tracks: [] }];
  const remote = [{ id: 'b', updatedAt: 100, tracks: [] }];
  assert.deepEqual(mergePlaylists(local, remote).map((p) => p.id), ['a', 'b']);
});

test('mergePlaylists：同一歌单取较新版本，但不丢另一设备的 localId / 已导入状态', () => {
  const olderLocal = {
    id: 'a', updatedAt: 100, createdAt: 1, deleted: false,
    tracks: [t(1, 'imported', { localId: 'song-1' }), t(2, 'pending')],
  };
  const newerRemote = {
    id: 'a', updatedAt: 200, createdAt: 1, deleted: false,
    tracks: [t(1, 'pending'), t(2, 'pending')],
  };
  const [merged] = mergePlaylists([olderLocal], [newerRemote]);
  assert.equal(merged.updatedAt, 200);
  assert.equal(merged.tracks[0].status, 'imported', '已导入状态不能被较新的 pending 冲掉');
  assert.equal(merged.tracks[0].localId, 'song-1');
  assert.equal(merged.tracks[1].status, 'pending');
});

test('mergePlaylists：较新的删除墓碑压过普通文档，且墓碑本身保留', () => {
  const live = { id: 'a', updatedAt: 100, createdAt: 1, deleted: false, tracks: [t(1)] };
  const tomb = { id: 'a', updatedAt: 300, createdAt: 1, deleted: true, tracks: [] };
  const out = mergePlaylists([live], [tomb]);
  assert.equal(out.length, 1);
  assert.equal(out[0].deleted, true, '墓碑必须保留，否则另一设备会把它推回来');
  assert.deepEqual(visiblePlaylists(out), []);
});

test('visiblePlaylists / getActivePlaylist：设备专属选中态只在本地生效', () => {
  const playlists = [
    { id: 'a', deleted: false }, { id: 'b', deleted: true },
  ];
  assert.deepEqual(visiblePlaylists(playlists).map((p) => p.id), ['a']);
  assert.equal(getActivePlaylist({ playlists, activePlaylistId: 'a' }).id, 'a');
  assert.equal(getActivePlaylist({ playlists, activePlaylistId: 'b' }), null);
  assert.equal(getActivePlaylist({ playlists, activePlaylistId: '' }), null);
});

test('totalPlaylistTracks：累计曲目数用于 5000 首上限判断', () => {
  assert.equal(totalPlaylistTracks([
    { id: 'a', tracks: [t(1), t(2)] },
    { id: 'b', deleted: true, tracks: [t(3), t(4), t(5)] },
  ]), 2);
});

// ---------------------------------------------------------------- configJson 体积保护

test('compactPlaylistsForStorage：超限时按最旧优先降级为仅 id，不丢导入状态与顺序', () => {
  const make = (id, updatedAt) => ({
    id, updatedAt, createdAt: 1, deleted: false,
    tracks: Array.from({ length: 100 }, (_, i) => t(i, i % 2 ? 'imported' : 'pending', { localId: i % 2 ? 's' + i : null })),
  });
  const docs = [make('old', 100), make('new', 200)];
  const raw = JSON.stringify(docs).length;
  const out = compactPlaylistsForStorage(docs, raw - 1000);
  assert.ok(JSON.stringify(out).length <= raw - 1000);
  assert.equal(out[0].slim, true, '最旧的先降级');
  assert.equal(out[0].tracks.length, 100);
  assert.deepEqual(Object.keys(out[0].tracks[0]).sort(), ['id', 'index', 'localId', 'status']);
  assert.equal(out[0].tracks[1].localId, 's1', '不丢 localId');
  assert.equal(out[0].tracks[1].status, 'imported');
  assert.equal(docs[0].slim, undefined, '不改入参');
});

test('compactPlaylistsForStorage：体积充足时原样返回', () => {
  const docs = [{ id: 'a', tracks: [t(1)] }];
  assert.deepEqual(compactPlaylistsForStorage(docs), docs);
});

test('自建歌单添加歌曲，手动重排不影响添加顺序或读音顺序', () => {
  let doc = createLocalPlaylist('收藏', 'local:1');
  doc = addSongToPlaylist(doc, { id: 's1', source: 'local', title: '海' });
  doc = addSongToPlaylist(doc, { id: 's2', source: 'netease', sourceId: '23', title: '空' });
  assert.equal(addSongToPlaylist(doc, { id: 'other', source: 'netease', sourceId: '23' }), doc);
  doc = reorderPlaylistTracks(doc, [1, 0]);
  assert.deepEqual(sortedPlaylistTracks(doc).map(({ track }) => track.id), ['23', 'local:s1']);
  assert.deepEqual(sortedPlaylistTracks({ ...doc, sortMode: 'added' }).map(({ track }) => track.id), ['local:s1', '23']);
  assert.deepEqual(sortedPlaylistTracks({ ...doc, sortMode: 'reading' }, new Map([['海', 'うみ'], ['空', 'そら']]))
    .map(({ track }) => track.id), ['local:s1', '23']);
  assert.throws(() => reorderPlaylistTracks(doc, [0, 0]), /排序无效/);
});

test('移除和去重后云合并不会复活旧曲目，同时保留另一设备的导入进度', () => {
  const old = makePlaylistFromDetail(detail([1, 2, 2, 3]));
  const cleaned = deduplicatePlaylist(old);
  const edited = removePlaylistTrack(cleaned, 0);
  const stale = updatePlaylistTrack(old, '3', { status: 'imported', localId: 's3' });
  stale.updatedAt = edited.updatedAt + 1;
  const [merged] = mergePlaylists([edited], [stale]);
  assert.deepEqual(merged.tracks.map((track) => track.id), ['2', '3']);
  assert.equal(merged.tracks[1].localId, 's3');
  assert.equal(merged.tracks[1].status, 'imported');
});

test('重新读取网易云歌单保留手动顺序、移除和其他来源歌曲，只追加上游新歌', () => {
  let doc = makePlaylistFromDetail(detail([1, 2, 3]));
  doc = removePlaylistTrack(doc, 1);
  doc = addSongToPlaylist(doc, { id: 'local-song', source: 'local', title: '本地歌' });
  doc = reorderPlaylistTracks(doc, [2, 1, 0]);
  const refreshed = makePlaylistFromDetail(detail([1, 2, 3, 4]), doc);
  assert.deepEqual(refreshed.tracks.map((track) => track.id), ['local:local-song', '3', '1', '4']);
  assert.ok(refreshed.tracksEditedAt > doc.tracksEditedAt);
  assert.deepEqual(sortedPlaylistTracks({ ...refreshed, sortMode: 'added' }).map(({ track }) => track.id),
    ['1', '3', 'local:local-song', '4']);
  const [merged] = mergePlaylists([refreshed], [{ ...doc, updatedAt: refreshed.updatedAt + 1 }]);
  assert.deepEqual(merged.tracks.map((track) => track.id), ['local:local-song', '3', '1', '4']);
});

test('跨来源去重只按稳定身份匹配，压缩保留自建歌曲元数据和添加顺序', () => {
  const song = { id: 's1', source: 'netease', sourceId: '23', title: '同名歌' };
  const doc = { id: 'a', tracks: [
    t(23, 'imported', { localId: 's1', addedOrder: 0 }),
    t('local:s1', 'imported', { localId: 's1', addedOrder: 1 }),
    t('local:s2', 'imported', { localId: 's2', title: '同名歌', addedOrder: 2 }),
  ] };
  const clean = deduplicatePlaylist(doc, [song]);
  assert.deepEqual(clean.tracks.map((track) => track.id), ['23', 'local:s2']);
  const [slim] = compactPlaylistsForStorage([clean], 1);
  assert.equal(slim.tracks[1].title, '同名歌');
  assert.equal(slim.tracks[1].addedOrder, 2);
  assert.deepEqual(missingMetaIds({ tracks: [{ id: 'local:s2', title: '' }, { id: '23', title: '' }] }), ['23']);
});

test('未导入网易云曲目可加入自建歌单并保持待导入状态', () => {
  const source = makePlaylistFromDetail(detail([12]));
  let doc = createLocalPlaylist('新歌单', 'local:1');
  doc = addTrackToPlaylist(doc, source.tracks[0]);
  assert.equal(doc.tracks[0].id, '12');
  assert.equal(buildImportPlan(doc)[0].status, 'pending');
  assert.equal(addTrackToPlaylist(doc, source.tracks[0]), doc);
  assert.throws(() => addTrackToPlaylist(doc, { id: 'local:missing' }), /尚未同步/);
});
