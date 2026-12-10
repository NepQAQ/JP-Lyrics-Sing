// 网易云歌单：纯数据层（无 DOM / 无网络 / 无副作用），供 api.js、cloud.js、playlists.js 共用。
// 歌单定义存在 configJson.playlists 里随云同步；歌曲本体仍在 IndexedDB，靠 source+sourceId 幂等关联。
//
// 单个歌单文档：
//   { id, source, name, cover, creator, trackCount, createdAt, updatedAt, deleted,
//     slim?, tracks: [{ id, index, title, artist, album, duration, localId, status, retries, error }],
//     import: { state:'idle|running|paused|done', startedAt, finishedAt } }
// status: pending | imported | failed | no-lyric
// deleted:true 是跨设备删除墓碑，必须保留（否则另一设备会把旧歌单重新推回来）。

export const PLAYLIST_LIMITS = {
  delayMs: 600,           // 每首之间的间隔，降低网易云风控概率
  maxRetries: 3,          // 单首失败重试次数
  baseBackoffMs: 1000,    // 指数退避 1s → 2s → 4s
  persistEvery: 3,        // 每 N 首持久化一次进度
  trackBatch: 100,        // /api/playlist/tracks 单批 id 数
  maxTotalTracks: 5000,   // 所有歌单累计曲目上限（防止 configJson 撑爆 1MB 列）
  maxConfigBytes: 900 * 1024,
};

const str = (value) => String(value ?? '');
const num = (value) => Number(value) || 0;
const now = () => Date.now();

/**
 * 解析用户粘贴的歌单输入：分享链接 / 带 id= 的 URL / 路径式 URL / 纯数字 ID / 分享文本。
 * 只认网易云的数字歌单 ID，其余返回 null。
 */
export function parsePlaylistInput(value) {
  const text = str(value).trim();
  if (!text) return null;
  if (/^\d{1,20}$/.test(text)) return { source: 'netease', id: text };
  const idParam = text.match(/(?:[?&#]|\b)id=(\d{1,20})/i);
  if (idParam) return { source: 'netease', id: idParam[1] };
  const pathId = text.match(/\/playlist\/(\d{1,20})/i);
  if (pathId) return { source: 'netease', id: pathId[1] };
  // 分享文本里可能夹着用户名、时间等数字，取最后一段 5 位以上的数字更可靠
  const candidates = text.match(/\d{5,20}/g);
  if (candidates && candidates.length) {
    return { source: 'netease', id: candidates[candidates.length - 1] };
  }
  return null;
}

export function visiblePlaylists(playlists) {
  return (Array.isArray(playlists) ? playlists : []).filter((p) => p && p.id && !p.deleted);
}

export function getActivePlaylist(settings) {
  const id = str(settings?.activePlaylistId);
  if (!id) return null;
  return visiblePlaylists(settings?.playlists).find((p) => str(p.id) === id) || null;
}

/** 把 Worker 的 /api/playlist 响应变成本地歌单文档；重新导入时保留已导入状态与顺序。 */
export function makePlaylistFromDetail(detail, existing = null) {
  const src = detail || {};
  const id = str(src.id || existing?.id);
  if (!id) return null;
  const detailed = (Array.isArray(src.tracks) ? src.tracks : []).filter((t) => t && t.id);
  const byId = new Map(detailed.map((t) => [str(t.id), t]));
  const oldById = new Map(
    (Array.isArray(existing?.tracks) ? existing.tracks : [])
      .filter((t) => t && t.id).map((t) => [str(t.id), t])
  );
  // v6 返回全量 trackIds（可能 1212 个），v3 只返回前 1000 首的 id
  const ids = (Array.isArray(src.trackIds) && src.trackIds.length)
    ? src.trackIds.map(str)
    : [...byId.keys()];
  let structureChanged = false;
  let nextAddedOrder = (existing?.tracks || []).reduce((max, track, i) =>
    Math.max(max, Number.isFinite(track.addedOrder) ? track.addedOrder : i), -1) + 1;
  let tracks = ids.map((tid, index) => {
    const d = byId.get(tid) || {};
    const old = oldById.get(tid) || {};
    return {
      id: tid,
      index,
      addedOrder: Number.isFinite(old.addedOrder) ? old.addedOrder
        : existing && !old.id ? nextAddedOrder++ : index,
      title: str(d.title || old.title),
      artist: str(d.artist || old.artist),
      album: str(d.album || old.album),
      duration: num(d.duration || old.duration), // 毫秒
      localId: old.localId || null,
      status: old.status || 'pending',
      retries: num(old.retries),
      error: str(old.error),
    };
  });
  if (existing?.tracksEditedAt) {
    const freshById = new Map(tracks.map((t) => [str(t.id), t]));
    const removed = new Set(existing.removedTrackIds || []);
    const oldTracks = Array.isArray(existing.tracks) ? existing.tracks : [];
    tracks = oldTracks.map((old) => {
      const fresh = freshById.get(str(old.id)) || {};
      return { ...fresh, ...old, title: old.title || fresh.title || '',
        artist: old.artist || fresh.artist || '', album: old.album || fresh.album || '',
        duration: num(old.duration || fresh.duration) };
    });
    const existingIds = new Set(tracks.map((t) => str(t.id)));
    let nextOrder = Math.max(-1, ...tracks.map((t, i) => Number.isFinite(t.addedOrder) ? t.addedOrder : i)) + 1;
    for (const track of freshById.values()) {
      if (!existingIds.has(str(track.id)) && !removed.has(str(track.id))) {
        tracks.push({ ...track, addedOrder: nextOrder++ });
        structureChanged = true;
      }
    }
  }
  const updatedAt = structureChanged ? Math.max(now(), num(existing?.updatedAt) + 1) : now();
  return {
    ...(existing || {}),
    id,
    source: str(src.source || 'netease'),
    name: str((existing?.customName && existing.name) || src.name || existing?.name) || `歌单 ${id}`,
    cover: str(src.cover || existing?.cover),
    creator: str(src.creator || existing?.creator),
    trackCount: tracks.length,
    createdAt: num(existing?.createdAt) || now(),
    updatedAt,
    ...(structureChanged ? { tracksEditedAt: updatedAt } : {}),
    deleted: false,
    tracks,
    import: {
      state: 'idle', startedAt: 0, finishedAt: 0,
      ...(existing?.import || {}),
    },
  };
}

/** 用 /api/playlist/tracks 补齐第 1001 首之后的元数据，返回新文档（不改入参）。 */
export function applyTrackMeta(doc, metas) {
  if (!doc) return doc;
  const byId = new Map((Array.isArray(metas) ? metas : [])
    .filter((t) => t && t.id).map((t) => [str(t.id), t]));
  if (!byId.size) return doc;
  const tracks = (Array.isArray(doc.tracks) ? doc.tracks : []).map((t) => {
    const m = byId.get(str(t.id));
    if (!m) return t;
    return {
      ...t,
      title: str(m.title || t.title),
      artist: str(m.artist || t.artist),
      album: str(m.album || t.album),
      duration: num(m.duration || t.duration),
    };
  });
  return { ...doc, tracks, slim: false, updatedAt: now() };
}

/** 需要补元数据的 id（歌单详情被截断，或存储降级后只剩 id）。 */
export function missingMetaIds(doc) {
  return (Array.isArray(doc?.tracks) ? doc.tracks : [])
    .filter((t) => !t.title && /^\d{1,20}$/.test(str(t.id)))
    .map((t) => str(t.id));
}

export function playlistImportStats(doc) {
  const tracks = Array.isArray(doc?.tracks) ? doc.tracks : [];
  const out = { total: tracks.length, imported: 0, failed: 0, noLyric: 0, pending: 0, done: 0 };
  for (const t of tracks) {
    if (t.status === 'imported') out.imported += 1;
    else if (t.status === 'failed') out.failed += 1;
    else if (t.status === 'no-lyric') out.noLyric += 1;
    else out.pending += 1;
  }
  out.done = out.imported + out.failed + out.noLyric;
  return out;
}

/** 单首导入结果写回（不可变更新）。 */
export function updatePlaylistTrack(doc, trackId, patch) {
  if (!doc) return doc;
  const tracks = (Array.isArray(doc.tracks) ? doc.tracks : [])
    .map((t) => (str(t.id) === str(trackId) ? { ...t, ...patch } : t));
  return { ...doc, tracks, updatedAt: now() };
}

/** 待导入队列：pending 优先，failed 由「重试失败项」单独触发。 */
export function pendingTracks(doc, { includeFailed = false } = {}) {
  return (Array.isArray(doc?.tracks) ? doc.tracks : [])
    .filter((t) => t.status === 'pending' || (includeFailed && t.status === 'failed'));
}

/** 生成一次导入任务的目标曲目（已 imported 的不会重复拉取，天然去重 / 支持续跑）。 */
export function buildImportPlan(doc, { includeFailed = false, singleTrackId = '' } = {}) {
  const tracks = Array.isArray(doc?.tracks) ? doc.tracks : [];
  if (singleTrackId) {
    return tracks.filter((t) => str(t.id) === str(singleTrackId));
  }
  return pendingTracks(doc, { includeFailed });
}

/** 无歌词属于确定性结果，不重试；其余（网络 / 限流 / 代理错误）走指数退避。 */
export function classifyImportError(message) {
  return /没有歌词|没有可用歌词|NO_LYRIC|该歌曲没有歌词/.test(str(message))
    ? 'no-lyric' : 'retry';
}

export function backoffDelay(attempt, base = PLAYLIST_LIMITS.baseBackoffMs) {
  return base * (2 ** Math.max(0, attempt - 1));
}

export function withImportState(doc, state) {
  if (!doc) return doc;
  const importState = { ...(doc.import || {}) };
  if (state === 'running' && !importState.startedAt) importState.startedAt = now();
  if (state === 'done') importState.finishedAt = now();
  importState.state = state;
  return { ...doc, import: importState, updatedAt: now() };
}

/** 两设备上的同一歌单合并：整体取较新版本，但 tracks 按 id 补齐 localId / 已导入状态。 */
function mergePlaylistPair(winner, loser) {
  const structure = num(loser.tracksEditedAt) > num(winner.tracksEditedAt) ? loser : winner;
  const otherDoc = structure === winner ? loser : winner;
  const wTracks = Array.isArray(structure.tracks) ? structure.tracks : [];
  const lById = new Map((Array.isArray(otherDoc.tracks) ? otherDoc.tracks : [])
    .filter((t) => t && t.id).map((t) => [str(t.id), t]));
  const tracks = wTracks.map((t) => {
    const other = lById.get(str(t.id));
    if (!other) return t;
    const wDone = t.status === 'imported' || Boolean(t.localId);
    const oDone = other.status === 'imported' || Boolean(other.localId);
    const base = (!wDone && oDone) ? { ...t, ...other } : t;
    return {
      ...base,
      index: t.index,
      addedOrder: t.addedOrder,
      localId: base.localId || t.localId || other.localId || null,
      status: (t.status === 'imported' || other.status === 'imported') ? 'imported' : base.status,
      title: base.title || t.title || other.title || '',
      artist: base.artist || t.artist || other.artist || '',
      album: base.album || t.album || other.album || '',
      duration: num(base.duration || t.duration || other.duration),
    };
  });
  if (!structure.tracksEditedAt) {
    for (const [id, other] of lById) {
      if (!tracks.some((t) => str(t.id) === id)) tracks.push(other);
    }
  }
  return {
    ...winner, tracks, trackCount: tracks.length,
    ...(structure.tracksEditedAt ? {
      tracksEditedAt: structure.tracksEditedAt,
      removedTrackIds: structure.removedTrackIds || [],
    } : {}),
  };
}

function editedTracks(doc, tracks, removedTrackIds = doc.removedTrackIds || []) {
  const stamp = Math.max(now(), num(doc.updatedAt) + 1, num(doc.tracksEditedAt) + 1);
  return { ...doc, tracks, trackCount: tracks.length, removedTrackIds, tracksEditedAt: stamp, updatedAt: stamp };
}

function withAddedOrder(tracks) {
  return tracks.map((track, i) => ({
    ...track, addedOrder: Number.isFinite(track.addedOrder) ? track.addedOrder : i,
  }));
}

export function createLocalPlaylist(name, id) {
  const title = str(name).trim();
  if (!title || !id) throw new Error('请输入歌单名称');
  const stamp = now();
  return {
    id: str(id), source: 'local', name: title, creator: '', cover: '', deleted: false,
    createdAt: stamp, updatedAt: stamp, tracksEditedAt: stamp,
    sortMode: 'manual', trackCount: 0, tracks: [], removedTrackIds: [],
  };
}

export function songTrackId(song) {
  return song?.source === 'netease' && /^\d{1,20}$/.test(str(song.sourceId))
    ? str(song.sourceId) : `local:${str(song?.id)}`;
}

export function trackMatchesSong(track, song) {
  return Boolean(song?.id && (str(track.localId) === str(song.id) || str(track.id) === songTrackId(song)));
}

export function addSongToPlaylist(doc, song) {
  if (!song?.id) throw new Error('歌曲无效');
  const old = withAddedOrder(Array.isArray(doc.tracks) ? doc.tracks : []);
  if (old.some((track) => trackMatchesSong(track, song))) return doc;
  const id = songTrackId(song);
  const addedOrder = old.reduce((max, track) => Math.max(max, track.addedOrder), -1) + 1;
  const track = {
    id, localId: song.id, title: str(song.title), artist: str(song.artist),
    album: str(song.album), duration: num(song.duration) * 1000,
    status: 'imported', index: old.length, addedOrder, retries: 0, error: '',
  };
  return editedTracks(doc, [...old, track], (doc.removedTrackIds || []).filter((x) => str(x) !== id));
}

export function addTrackToPlaylist(doc, sourceTrack) {
  const id = str(sourceTrack?.id);
  if (!/^\d{1,20}$/.test(id)) throw new Error('该歌曲尚未同步到本设备，无法添加');
  const old = withAddedOrder(Array.isArray(doc.tracks) ? doc.tracks : []);
  if (old.some((track) => str(track.id) === id || (sourceTrack.localId && track.localId === sourceTrack.localId))) return doc;
  const addedOrder = old.reduce((max, track) => Math.max(max, track.addedOrder), -1) + 1;
  return editedTracks(doc, [...old, { ...sourceTrack, index: old.length, addedOrder }],
    (doc.removedTrackIds || []).filter((x) => str(x) !== id));
}

export function removePlaylistTrack(doc, index) {
  const tracks = withAddedOrder(Array.isArray(doc.tracks) ? doc.tracks : []);
  if (!Number.isInteger(index) || index < 0 || index >= tracks.length) throw new Error('歌单曲目不存在');
  const [removed] = tracks.splice(index, 1);
  const tombstones = new Set(doc.removedTrackIds || []);
  if (!tracks.some((t) => str(t.id) === str(removed.id))) tombstones.add(str(removed.id));
  return editedTracks(doc, tracks, [...tombstones]);
}

export function reorderPlaylistTracks(doc, indices) {
  const tracks = withAddedOrder(Array.isArray(doc.tracks) ? doc.tracks : []);
  if (!Array.isArray(indices) || indices.length !== tracks.length ||
      new Set(indices).size !== tracks.length ||
      indices.some((i) => !Number.isInteger(i) || i < 0 || i >= tracks.length)) {
    throw new Error('歌单排序无效');
  }
  return editedTracks(doc, indices.map((i) => tracks[i]));
}

export function deduplicatePlaylist(doc, songs = []) {
  const tracks = withAddedOrder(Array.isArray(doc.tracks) ? doc.tracks : []);
  const byLocal = new Map(songs.map((song) => [str(song.id), song]));
  const bySource = new Map(songs.filter((song) => song.source === 'netease' && song.sourceId)
    .map((song) => [str(song.sourceId), song]));
  const seen = new Set();
  const unique = [];
  const removed = new Set(doc.removedTrackIds || []);
  for (const track of tracks) {
    const song = byLocal.get(str(track.localId)) || bySource.get(str(track.id));
    const keys = [`track:${str(track.id)}`];
    if (track.localId) keys.push(`local:${str(track.localId)}`);
    if (song) {
      keys.push(`local:${str(song.id)}`);
      if (song.source === 'netease' && song.sourceId) keys.push(`track:${str(song.sourceId)}`);
    }
    if (keys.some((key) => seen.has(key))) {
      removed.add(str(track.id));
    } else {
      unique.push(track);
      keys.forEach((key) => seen.add(key));
    }
  }
  for (const track of unique) removed.delete(str(track.id));
  return unique.length === tracks.length ? doc : editedTracks(doc, unique, [...removed]);
}

export function sortedPlaylistTracks(doc, readings = new Map()) {
  const tracks = (Array.isArray(doc?.tracks) ? doc.tracks : []).map((track, index) => ({ track, index }));
  if (doc?.sortMode === 'added') {
    tracks.sort((a, b) => (Number.isFinite(a.track.addedOrder) ? a.track.addedOrder : a.index)
      - (Number.isFinite(b.track.addedOrder) ? b.track.addedOrder : b.index) || a.index - b.index);
  } else if (doc?.sortMode === 'reading') {
    const collator = new Intl.Collator('ja', { numeric: true, sensitivity: 'base' });
    tracks.sort((a, b) => collator.compare(readings.get(a.track.title) || a.track.title || '',
      readings.get(b.track.title) || b.track.title || '') || a.index - b.index);
  }
  return tracks;
}

/**
 * configJson.playlists 合并：按歌单 id 做 LWW，删除墓碑优先。
 * 不能像普通设置那样整份覆盖，否则多端会互相冲掉别的设备新建的歌单与导入进度。
 * 返回包含墓碑的完整列表（UI 用 visiblePlaylists 过滤）。
 */
export function mergePlaylists(local = [], remote = []) {
  const out = new Map();
  for (const p of (Array.isArray(local) ? local : [])) {
    if (p && p.id) out.set(str(p.id), p);
  }
  for (const r of (Array.isArray(remote) ? remote : [])) {
    if (!r || !r.id) continue;
    const id = str(r.id);
    const l = out.get(id);
    if (!l) { out.set(id, r); continue; }
    const lTs = num(l.updatedAt), rTs = num(r.updatedAt);
    let winner = rTs > lTs ? r : l;
    let loser = rTs > lTs ? l : r;
    // 删除是明确意图：较新的墓碑必须压过较旧的普通文档
    if (Boolean(l.deleted) !== Boolean(r.deleted)) {
      const tomb = l.deleted ? l : r;
      if (num(tomb.updatedAt) >= Math.max(lTs, rTs)) {
        winner = tomb;
        loser = tomb === l ? r : l;
      }
    }
    out.set(id, winner.deleted ? winner : mergePlaylistPair(winner, loser));
  }
  return [...out.values()].sort((a, b) => num(a.createdAt) - num(b.createdAt));
}

/**
 * configJson 体积保护：Dataverse 列上限 1MB。超限按「最旧优先」把歌单降级为
 * 只保留 id + localId + status（slim），UI 发现 slim 时会重新拉元数据。
 * 降级不丢导入进度，也不丢曲目顺序。
 */
export function compactPlaylistsForStorage(playlists, maxBytes = PLAYLIST_LIMITS.maxConfigBytes) {
  const docs = (Array.isArray(playlists) ? playlists : []).map((p) => ({ ...p }));
  if (JSON.stringify(docs).length <= maxBytes) return docs;
  const order = docs.map((_, i) => i)
    .sort((a, b) => num(docs[a].updatedAt) - num(docs[b].updatedAt));
  for (const i of order) {
    docs[i] = {
      ...docs[i],
      slim: true,
      tracks: (Array.isArray(docs[i].tracks) ? docs[i].tracks : []).map((t) => ({
        id: str(t.id), index: num(t.index), localId: t.localId || null, status: t.status || 'pending',
        ...(Number.isFinite(t.addedOrder) ? { addedOrder: t.addedOrder } : {}),
        ...(!/^\d{1,20}$/.test(str(t.id)) ? {
          title: str(t.title), artist: str(t.artist), album: str(t.album), duration: num(t.duration),
        } : {}),
      })),
    };
    if (JSON.stringify(docs).length <= maxBytes) break;
  }
  return docs;
}

export function totalPlaylistTracks(playlists) {
  return visiblePlaylists(playlists)
    .reduce((sum, p) => sum + (Array.isArray(p.tracks) ? p.tracks.length : 0), 0);
}
