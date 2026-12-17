// 云同步引擎：登录后拉取合并（逐曲 LWW）、防抖推送（约 3 秒）、
// 音频上传一次 / 下载缓存进 IndexedDB、同步状态指示。
// 在 api.js 本地层之上包装；未登录 / 未配置时完全静默。
// UI 刷新经 bus 事件交给 main.js（cloud:songs-applied / cloud:config-applied / cloud:dict-applied）。
import { $, bus, toast } from './util.js';
import { api, proxyBase } from './api.js';
import { readAudio } from './download-progress.js';
import { authFetch, authSession, authToken, authUser, isLoggedIn } from './auth.js';
import { mergePlaylists } from './playlist-core.js';
import { privateInfo } from './musicdl-cache.js';

const PUSH_DEBOUNCE_MS = 3000;
const RETRY_DELAY_MS = 30000;
const AUDIO_SIG_PREFIX = 'jls-cloud-audio-sig';
const AUDIO_DECISION_PREFIX = 'jls-cloud-audio-decision';
const BACKLOG_DECLINED_PREFIX = 'jls-cloud-backlog-declined';

let cloudStatus = null; // { sync, auth, audio } | null
let statusPromise = null;
let pulling = false;
let pushing = false;
let applyingRemote = false; // 拉取应用期间吞掉 local:dirty，避免推送回环
let lastError = null;
let pushTimer = null;
let retryTimer = null;
let bulkImporting = false; // 歌单批量导入期间挂起自动推送，结束后一次性冲刷（见 cloudBulkImport）
const pushQueue = new Map(); // key → { type, id? }
const noAudioAsked = new Set(); // 本同步周期已弹过查重弹窗的歌曲 id（弹窗被关闭不存决策，防同周期重复询问）

// =============================================================== 纯函数（node --test 可测）

/**
 * 逐曲双向 LWW：
 * - toPull：远端较新或本地不存在的歌曲（需拉取写入本地）
 * - toPush：本地较新或云端不存在的歌曲 id（需上传云端）
 */
export function mergeSongs(localSongs, remoteSongs) {
  const toPull = [];
  const toPush = [];
  const remoteById = new Map();
  for (const r of remoteSongs || []) {
    if (r?.songId) remoteById.set(r.songId, r);
  }
  const localById = new Map();
  for (const l of localSongs || []) {
    if (l?.id) localById.set(l.id, l);
  }
  for (const [id, remote] of remoteById) {
    const local = localById.get(id);
    if (!local) {
      toPull.push(remote);
      continue;
    }
    const rTs = Number(remote.updatedAt) || 0;
    const lTs = Number(local.updatedAt) || 0;
    if (rTs > lTs) toPull.push(remote);
    else if (lTs > rTs) toPush.push(id);
  }
  for (const id of localById.keys()) {
    if (!remoteById.has(id)) toPush.push(id);
  }
  return { toPull, toPush };
}

/** 词典逐条 LWW 合并（按 updatedAt 取较新；本地独有条目保留）。 */
export function mergeDictionary(localDict, remoteDict) {
  const out = { ...(localDict || {}) };
  for (const [surface, remote] of Object.entries(remoteDict || {})) {
    if (!remote || typeof remote !== 'object') continue;
    const local = out[surface];
    if (!local) {
      out[surface] = remote;
      continue;
    }
    const rTs = Number(remote.updatedAt) || 0;
    const lTs = Number(local.updatedAt) || 0;
    if (rTs > lTs) out[surface] = remote;
  }
  return out;
}

/**
 * 配置合并：普通设置由云端覆盖；词库按 ID 合并，词条笔记按更新时间合并；
 * 歌单按 id 做 LWW + 墓碑（整份覆盖会让多端互相冲掉对方的歌单与导入进度）。
 * cloudSync / activePlaylistId 是设备级状态，不参与云端合并。
 */
export function mergeConfig(localConfig, remoteConfig) {
  const out = { ...(localConfig || {}) };
  for (const [k, v] of Object.entries(remoteConfig || {})) {
    if (k === 'cloudSync' || k === 'activePlaylistId') continue;
    if (k === 'playlists') {
      out[k] = mergePlaylists(out[k] || [], v || []);
    } else if (k === 'vocabCollections') {
      out[k] = [...new Map([...(out[k] || []), ...(v || [])].map(c => [c.id, c])).values()];
    } else if (k === 'vocabNotes') {
      const notes = { ...(out[k] || {}) };
      for (const [surface, note] of Object.entries(v || {})) {
        if (!note || typeof note !== 'object') continue;
        const local = notes[surface] || {};
        const merged = { ...((Number(note.updatedAt) || 0) >= (Number(local.updatedAt) || 0) ? note : local) };
        // 自动学习记录不能覆盖另一设备上的移除/恢复或已生成的 AI 分析。
        for (const [field, stamp] of [['excluded', 'excludedAt'], ['analysis', 'analysisAt'], ['meaning', 'meaningAt']]) {
          const winner = (Number(note[stamp]) || 0) >= (Number(local[stamp]) || 0) ? note : local;
          if (Number(winner[stamp]) > 0) {
            merged[field] = winner[field];
            merged[stamp] = winner[stamp];
            if (field === 'meaning') merged.source = winner.source || '';
          }
        }
        const studied = [local.studiedAt, note.studiedAt].map(Number).filter(n => Number.isFinite(n) && n > 0);
        if (studied.length) merged.studiedAt = Math.min(...studied);
        notes[surface] = merged;
      }
      out[k] = notes;
    } else out[k] = v;
  }
  return out;
}

export function parseJsonSafe(text) {
  if (text === null || text === undefined || text === '') return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** 音频签名（size:mime:name）——「上传一次」语义的指纹；无音频返回 null。 */
export function audioSig(song) {
  const a = song?.audio;
  return a ? `${a.size}:${a.mime}:${a.name}` : null;
}

/**
 * 需要补传音频的歌曲 id：有音频元数据且签名缺失或变化。
 * sharepoint 未配置期间 syncAudioForSong 不记录签名，因此配置翻转后
 * 全部本地音频都会出现在这里——「立即同步」/登录自动补传，无需清缓存。
 */
export function songsNeedingAudioUpload(songs, sigs) {
  const out = [];
  for (const song of songs || []) {
    if (!song?.id) continue;
    const sig = audioSig(song);
    if (sig && sigs?.[song.id] !== sig) out.push(song.id);
  }
  return out;
}

/**
 * pushSong 应发送的 audioPath：
 * - 已记录「使用云端副本」决策（sig 一致）→ 共享路径
 * - 已记录「自己上传」决策或本地签名表明已上传过（sig 一致）→ 自己的路径
 * - 首次上传前 → null（不发，PUT audio 成功后由 Worker 回写行内路径）
 * - 无本地音频但已接受云端共享副本（决策无 sig，下载未完成/进行中）→ 共享路径
 * audio_path 由此可靠表示「云端存在音频及其位置」，查重不会命中幽灵路径。
 */
export function resolvePushAudioPath({ sig, uid, id, decisions, sigs }) {
  if (!uid || !id) return null;
  const decision = decisions?.[id];
  if (sig) {
    if (decision?.sig === sig) {
      if (decision.choice === 'cloud' && decision.path) return decision.path;
      if (decision.choice === 'own') return `Songs/${uid}/${id}`;
    }
    if (sigs?.[id] === sig) return `Songs/${uid}/${id}`;
    return null;
  }
  if (decision?.choice === 'cloud' && decision.path && !decision.sig) return decision.path;
  return null;
}

/**
 * 无音频查重决策键：规范化 title+artist（与 Worker 查重匹配键同规则）。
 * 无本地音频的歌 sig 为空，不能沿用 songId:sig 键控；歌名 / 歌手变化
 * （键变）后重新走查重流程。
 */
export function noAudioDecisionKey(title, artist) {
  const norm = (v) => String(v ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  const t = norm(title);
  const a = norm(artist);
  return a ? `${t} ${a}` : t;
}

// =============================================================== 初始化

export function init() {
  fetchStatus();

  bus.on('auth:changed', ({ user }) => {
    for (const job of audioJobs.values()) job.controller.abort();
    audioJobs.clear();
    pushQueue.clear();
    lastError = null;
    noAudioAsked.clear();
    if (user) {
      // 登录时刷新云端状态（捕获会话期间 sharepoint 配置翻转），拉取合并后补传本地音频
      fetchStatus()
        .then(() => pullAndMerge())
        .then(() => uploadMissingAudio())
        .catch(() => {});
    } else {
      updateStatusUI();
    }
  });

  bus.on('local:dirty', (event) => {
    if (applyingRemote) return;
    schedulePush(event);
  });

  bus.on('cloud:sync-now', () => {
    if (!isLoggedIn()) return;
    noAudioAsked.clear();
    (async () => {
      // 先刷新云端状态：部署后 sharepoint 翻转在此生效（失败保留已知状态）
      await fetchStatus();
      await flushPushes().catch(() => {});
      await pullAndMerge().catch(() => {});
      const downloaded = await cacheAllAudio().catch(() => 0);
      const uploaded = await uploadMissingAudio().catch(() => 0);
      if (downloaded || uploaded) {
        const parts = [];
        if (downloaded) parts.push(`下载 ${downloaded} 个音频`);
        if (uploaded) parts.push(`上传 ${uploaded} 个音频`);
        toast(`云同步完成：${parts.join('、')}`);
      }
    })();
  });

  // 页面隐藏 / 卸载前冲刷待推送内容
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && pushQueue.size) flushPushes().catch(() => {});
  });
  window.addEventListener('pagehide', () => {
    if (pushQueue.size) flushPushes().catch(() => {});
  });
}

function fetchStatus() {
  statusPromise = fetch(proxyBase() + '/api/cloud/status')
    .then((r) => (r.ok ? r.json() : null))
    .then((data) => {
      // 仅成功响应覆盖已知状态；失败/无效响应保留旧值（首次加载失败则保持 null = 未配置），
      // 避免离线时把已知配置清空导致「立即同步」静默无动作
      if (data?.cloud) {
        // Older Workers advertise the same capabilities under their provider names.
        const c = data.cloud;
        cloudStatus = { ...c, sync: c.sync ?? c.dataverse, audio: c.audio ?? c.sharepoint };
      }
      return cloudStatus;
    })
    .catch(() => cloudStatus)
    .then((status) => {
      bus.emit('cloud:status', status);
      updateStatusUI();
      return status;
    });
  return statusPromise;
}

async function ensureStatus() {
  if (!statusPromise) fetchStatus();
  try {
    await statusPromise;
  } catch {
    // 状态获取失败按未配置处理
  }
  return cloudStatus;
}

// =============================================================== 拉取合并

async function pullAndMerge() {
  if (pulling || !isLoggedIn()) return;
  pulling = true;
  updateStatusUI();
  try {
    const status = await ensureStatus();
    if (!status?.sync) return;

    const [userData, list, localSongs] = await Promise.all([
      authFetch('/api/cloud/user-data'),
      authFetch('/api/cloud/songs'),
      api.cloudCatalog(),
    ]);
    const remoteSongs = list.songs || [];
    const remoteConfig = parseJsonSafe(userData.configJson);
    const remoteDict = parseJsonSafe(userData.dictionaryJson);
    const cloudEmpty = !remoteSongs.length && remoteConfig === null && remoteDict === null;

    const { toPull, toPush } = mergeSongs(localSongs, remoteSongs);

    if (cloudEmpty && toPush.length) {
      // 首次登录且云端为空：提供「上传本地数据到云端」流程
      const declinedKey = `${BACKLOG_DECLINED_PREFIX}:${authUser()?.id}`;
      let declined = false;
      try {
        declined = localStorage.getItem(declinedKey) === '1';
      } catch {}
      if (!declined && (await confirmUploadBacklog(toPush.length))) {
        await pushUserData();
        for (const id of toPush) await pushSong(id);
        toast(`已上传 ${toPush.length} 首歌曲到云端`);
      } else {
        try {
          localStorage.setItem(declinedKey, '1');
        } catch {}
      }
    } else {
      await applyRemoteUserData(remoteConfig, remoteDict);
      const appliedIds = await applyRemoteSongs(toPull);
      for (const id of toPush) await pushSong(id);
      if (appliedIds.length) {
        bus.emit('cloud:songs-applied', { ids: appliedIds });
        toast(`已从云端同步 ${appliedIds.length} 首歌曲`);
      }
    }
    lastError = null;
  } catch (err) {
    lastError = err;
    toast(`云同步拉取失败：${err.message || err}`, { error: true });
  } finally {
    pulling = false;
    updateStatusUI();
  }
}

/** 应用云端配置与词典（写本地不触发推送回环）。 */
async function applyRemoteUserData(remoteConfig, remoteDict) {
  if (remoteConfig && typeof remoteConfig === 'object' && Object.keys(remoteConfig).length) {
    const local = await api.settings();
    const merged = mergeConfig(local, remoteConfig);
    if (JSON.stringify(local) !== JSON.stringify(merged)) {
      applyingRemote = true;
      try {
        await api.saveSettings(merged); // local:dirty 被吞掉
      } finally {
        applyingRemote = false;
      }
      bus.emit('cloud:config-applied', { config: merged });
    }
  }
  if (remoteDict && typeof remoteDict === 'object' && Object.keys(remoteDict).length) {
    const local = await api.dictionary();
    const merged = mergeDictionary(local, remoteDict);
    if (JSON.stringify(local) !== JSON.stringify(merged)) {
      applyingRemote = true;
      try {
        await api.putDictionaryRaw(merged);
      } finally {
        applyingRemote = false;
      }
      bus.emit('cloud:dict-applied', { dict: merged });
    }
  }
}

/** 拉取整曲（含 lyric_json）写入本地；返回实际应用的 id 列表。 */
async function applyRemoteSongs(remoteSongs) {
  const applied = [];
  for (const remote of remoteSongs) {
    let full;
    try {
      full = await authFetch(`/api/cloud/songs/${encodeURIComponent(remote.songId)}`);
    } catch (err) {
      if (err.status === 404) continue; // 云端行已被删除
      throw err;
    }
    const record = parseJsonSafe(full.lyricJson);
    if (!record || typeof record !== 'object') continue;
    const song = { ...record, id: remote.songId };
    song.updatedAt = Number(full.updatedAt) || Number(record.updatedAt) || Date.now();
    const local = await api.rawSong(song.id);
    if (Number(local?.updatedAt) > song.updatedAt) continue;
    await api.putSongRaw(song);
    applied.push(remote.songId);

    // 音频：本地缺失或尺寸不一致（其它设备更新过）→ 下载缓存（失败不阻断歌词同步）
    if (song.audio && cloudStatus?.audio) {
      const existing = await api.getAudioBlob(remote.songId);
      const sig = audioSig(song);
      const outdated = !!existing && (audioSig(local) !== sig || (Number(song.audio.size) > 0 && existing.size !== Number(song.audio.size)));
      // A pulled cloud recording already belongs to this row. Never echo it back
      // as a fresh upload, even when the old local blob is still being replaced.
      if (full.audioPath && sig) {
        const own = full.audioPath === 'Songs/' + authUser()?.id + '/' + song.id;
        saveAudioSigs({ ...loadAudioSigs(), [song.id]: sig });
        saveAudioDecisions({ ...loadAudioDecisions(), [song.id]: { sig, choice: own ? 'own' : 'cloud', path: full.audioPath } });
      }
      if (!existing || outdated) {
        try {
          await cacheSongAudio(song.id, song);
        } catch {
          // 单曲失败不阻断歌词同步，可从曲库重试。
        }
      }
    }
  }
  return applied;
}

/**
 * 补传本地音频：sharepoint 配置后（含会话期间状态翻转）扫描签名缺失/变化的
 * 歌曲自动上传。未配置期间不记录签名，翻转后此处把全部本地音频补传一遍；
 * 已上传的（签名一致）自动跳过，维持「上传一次」语义。
 * 统一走 syncAudioForSong 的查重决策流程（命中其他用户副本时弹窗询问）。
 */
async function uploadMissingAudio() {
  if (!isLoggedIn() || !cloudStatus?.audio) return 0;
  const songs = await api.cloudCatalog();
  const ids = songsNeedingAudioUpload(songs, loadAudioSigs());
  const byId = new Map((songs || []).filter((s) => s?.id).map((s) => [s.id, s]));
  let count = 0;
  for (const id of ids) {
    const song = byId.get(id);
    const record = await api.getAudioBlob(id);
    if (!record?.blob) continue; // 本地无音频数据（仅元数据），跳过
    try {
      await syncAudioForSong(id, song);
      // 上传或复用云端副本均视为处理完成（签名已记录）
      if (loadAudioSigs()[id] === audioSig(song)) count++;
    } catch {
      // 单曲失败跳过，下次「立即同步」重试
    }
  }
  // 无本地音频的歌曲也查重：云端已有其他用户副本时提示复用（顺序执行，避免多弹窗并发）
  for (const song of songs || []) {
    if (!song?.id || audioSig(song)) continue;
    try {
      await syncNoAudioSong(song.id, song);
    } catch {
      // 单曲失败跳过
    }
  }
  return count;
}

// =============================================================== 推送

/**
 * 歌单批量导入会连续产生上千个 local:dirty。若沿用 3 秒防抖，
 * user-data 会被反复重写，歌曲 PUT 也会被打散成很多小批次。
 * 导入期间只把事件累积进 pushQueue，结束后一次性冲刷。
 */
export function beginBulkImport() {
  bulkImporting = true;
  if (pushTimer) { clearTimeout(pushTimer); pushTimer = null; }
}

export function endBulkImport() {
  bulkImporting = false;
  flushPushes().catch(() => {});
}

function schedulePush(event) {
  if (!isLoggedIn()) return;
  const type = event?.type;
  if (!type) return;
  const key = type === 'song' ? `song:${event.id}` : type === 'song-delete' ? `del:${event.id}` : type;
  if (type === 'song' && pushQueue.has(`del:${event.id}`)) return; // 已删除，跳过过期编辑
  pushQueue.set(key, { type, id: event.id });
  if (bulkImporting) return; // 批量导入结束后统一冲刷
  if (pushTimer) clearTimeout(pushTimer);
  pushTimer = setTimeout(() => {
    pushTimer = null;
    flushPushes().catch(() => {});
  }, PUSH_DEBOUNCE_MS);
}

async function flushPushes() {
  if (pushTimer) {
    clearTimeout(pushTimer);
    pushTimer = null;
  }
  if (pushing || !pushQueue.size) return;
  if (!isLoggedIn()) {
    pushQueue.clear();
    return;
  }
  const settings = await api.settings();
  if (settings.cloudSync === false) {
    pushQueue.clear();
    return;
  }
  const status = await ensureStatus();
  if (!status?.sync) {
    pushQueue.clear();
    return;
  }

  pushing = true;
  updateStatusUI();
  const batch = [...pushQueue.values()];
  pushQueue.clear();
  try {
    // settings / dictionary 共用一行 user-data，合并为一次推送
    if (batch.some((e) => e.type === 'settings' || e.type === 'dictionary')) {
      await pushUserData();
    }
    for (const event of batch) {
      if (event.type === 'song') await pushSong(event.id);
      else if (event.type === 'song-delete') await pushSongDelete(event.id);
    }
    lastError = null;
    updateStatusUI();
  } catch (err) {
    lastError = err;
    updateStatusUI();
    retryLater(batch);
  } finally {
    pushing = false;
    updateStatusUI();
  }
}

function retryLater(batch) {
  for (const event of batch) {
    const key = event.type === 'song' ? `song:${event.id}` : event.type === 'song-delete' ? `del:${event.id}` : event.type;
    if (!pushQueue.has(key)) pushQueue.set(key, event);
  }
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = setTimeout(() => {
    retryTimer = null;
    flushPushes().catch(() => {});
  }, RETRY_DELAY_MS);
}

async function pushUserData() {
  const [config, dict] = await Promise.all([api.settings(), api.dictionary()]);
  await authFetch('/api/cloud/user-data', {
    method: 'PUT',
    body: {
      configJson: JSON.stringify(config),
      dictionaryJson: JSON.stringify(dict),
    },
  });
}

/** 推送歌曲行（不含音频同步）；返回推送时的本地记录（已删除返回 null）。 */
async function pushSongRow(id) {
  const song = await api.rawSong(id);
  if (!song) return null; // 本地已删除，交给 song-delete 事件
  const uid = authUser()?.id;

  const badges = {
    album: song.album || '',
    source: song.source || '',
    sourceId: song.sourceId || '',
    duration: song.duration || 0,
    timeline: song.timeline || '',
    lyricSource: song.lyricSource || '',
    lineCount: (song.lines || []).length,
    createdAt: song.createdAt || null,
    lastOpenedAt: song.lastOpenedAt || null,
    audio: song.audio ? { mime: song.audio.mime, size: song.audio.size, name: song.audio.name } : null,
  };

  await authFetch(`/api/cloud/songs/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: {
      title: song.title || '',
      artist: song.artist || '',
      badges: JSON.stringify(badges),
      lyricJson: JSON.stringify(song),
      updatedAt: song.updatedAt || Date.now(),
      audioPath: resolvePushAudioPath({
        sig: audioSig(song),
        uid,
        id,
        decisions: loadAudioDecisions(),
        sigs: loadAudioSigs(),
      }),
    },
  });
  return song;
}

async function pushSong(id) {
  const song = await pushSongRow(id);
  if (song) await syncAudioForSong(id, song);
}

/**
 * 音频只上传一次：签名（size:mime:name）变化才重传；删除音频时清理云端。
 * 上传前查重：云端已有其他用户上传的同名歌曲音频时，询问是否直接复用
 * 云端副本（决策按 songId:sig 记忆，文件更换后重新走流程）。
 */
async function syncAudioForSong(id, song) {
  const sigs = loadAudioSigs();
  const sig = audioSig(song);

  if (!sig) {
    // 本地已删除音频：若此前上传过，清理云端文件、签名与查重决策
    if (sigs[id]) {
      delete sigs[id];
      saveAudioSigs(sigs);
      clearAudioDecision(id);
      if (cloudStatus?.audio) {
        try {
          await deleteCloudAudio(id, song.updatedAt);
        } catch {
          // 清理失败不影响主流程
        }
      }
      return;
    }
    // 无本地音频：也做查重（云端已有其他用户副本时提示复用）
    await syncNoAudioSong(id, song);
    return;
  }

  if (sigs[id] === sig || !cloudStatus?.audio) return;

  const choice = await resolveAudioDecision(id, song, sig);
  if (choice === 'cloud') {
    // 使用云端共享副本：记录签名防止自动重传，重推歌曲行带上共享 audioPath
    // （决策已存、签名已一致，pushSong 内的 syncAudioForSong 不会递归）
    sigs[id] = sig;
    saveAudioSigs(sigs);
    await pushSong(id);
    return;
  }

  const record = await api.getAudioBlob(id);
  if (!record?.blob) return; // 本地无音频数据（仅元数据），跳过
  if (audioSig(await api.rawSong(id)) !== sig || record.blob.size !== Number(song.audio.size)) return;
  await putCloudAudio(id, record.blob, song.audio.mime, song.updatedAt);
  sigs[id] = sig;
  saveAudioSigs(sigs);
}

/**
 * 无本地音频歌曲的查重：云端已有其他用户副本时弹窗询问是否复用。
 * 接受 → 引用共享路径并下载到本地（离线可播）；拒绝 → 记住决策不再问。
 */
async function syncNoAudioSong(id, song) {
  if (privateInfo(id)) return;
  if (!isLoggedIn() || !cloudStatus?.audio) return;
  if (noAudioAsked.has(id)) return; // 本周期已问过（弹窗被关闭不存决策）

  const key = noAudioDecisionKey(song?.title, song?.artist);
  if (!key) return;
  const existing = loadAudioDecisions()[id];
  // 无音频期已接受过同一首歌（键一致）→ 重试下载共享副本
  if (!existing?.sig && existing?.key === key && existing.choice === 'cloud' && existing.path) {
    await adoptCloudAudio(id, song, existing.path, key);
    return;
  }
  // 无音频期已拒绝过同一首歌 → 不再问
  if (!existing?.sig && existing?.key === key && existing.choice === 'own') return;

  let hit = null;
  try {
    hit = await lookupCloudAudio(song?.title, song?.artist);
  } catch {
    return; // 查重失败不阻断
  }
  if (!hit?.found) return;

  noAudioAsked.add(id);
  const choice = await confirmReuseCloudAudio(hit, { localAudio: false });
  if (choice === 'cloud') {
    // 先存 pending 决策（无 sig）：行推送引用共享路径后才能行驱动下载
    saveAudioDecisions({ ...loadAudioDecisions(), [id]: { key, choice: 'cloud', path: hit.audioPath } });
    await adoptCloudAudio(id, song, hit.audioPath, key);
  } else if (choice === 'own') {
    saveAudioDecisions({ ...loadAudioDecisions(), [id]: { key, choice: 'own' } });
  }
  // 关闭弹窗：不存决策，本周期 noAudioAsked 已防重复
}

/**
 * 采用云端共享副本：行引用共享路径 → 下载 → 本地落盘 → 升级决策（带 sig）
 * → 重推歌曲行（音频元数据随 badges/lyricJson 上行，其他设备才会重新拉取）。
 */
async function adoptCloudAudio(id, song, path, key) {
  // 1. 行内 audio_path 指向共享路径（GET 音频按行驱动路径解析）
  await pushSongRow(id);
  // 2. 下载共享副本（行驱动路径；mime 交给 Worker 按行/上游解析）
  const blob = await downloadAudio(id, '');
  if (!blob) return false; // 云端副本已被删除：清 pending 决策，下次重新查重
  clearAudioDecision(id);

  // 3. 本地落盘（IndexedDB），sig 与决策升级为 sig 键控
  const mime = blob.type && blob.type.startsWith('audio/') ? blob.type : 'audio/mpeg';
  const name = `${sanitizeFileBase(song?.title || id)}.${mimeExt(mime)}`;
  const meta = await api.putAudioRaw(id, blob, mime, blob.size, name);
  const sigs = loadAudioSigs();
  sigs[id] = audioSig({ audio: meta });
  saveAudioSigs(sigs);
  saveAudioDecisions({ ...loadAudioDecisions(), [id]: { key, sig: audioSig({ audio: meta }), choice: 'cloud', path } });

  // 4. updatedAt 前移 + 重推行：其他设备 mergeSongs 才会重新拉取这首歌
  const fresh = await api.rawSong(id);
  if (fresh) {
    await api.putSongRaw({ ...fresh, audio: meta, updatedAt: Date.now() });
    await pushSongRow(id);
  }
  bus.emit('cloud:songs-applied', { ids: [id] });
  toast(`已使用云端副本：《${song?.title || '未知歌曲'}》`);
  return true;
}

/** 文件名安全化（去掉路径分隔符与控制字符）。 */
function sanitizeFileBase(v) {
  return String(v || '').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').slice(0, 80) || 'audio';
}

/** mime → 常见扩展名（本地落盘文件名用）。 */
function mimeExt(mime) {
  const map = {
    'audio/mpeg': 'mp3',
    'audio/mp4': 'm4a',
    'audio/aac': 'aac',
    'audio/flac': 'flac',
    'audio/ogg': 'ogg',
    'audio/wav': 'wav',
    'audio/webm': 'webm',
  };
  return map[mime] || 'mp3';
}

/** 查重决策：已有决策（sig 一致）直接沿用；否则查云端并按需弹窗询问。 */
async function resolveAudioDecision(id, song, sig) {
  const decisions = loadAudioDecisions();
  const existing = decisions[id];
  if (existing?.sig === sig && (existing.choice === 'cloud' || existing.choice === 'own')) {
    return existing.choice;
  }
  // 无音频期拒绝过同一首歌（键一致）：升级为 sig 键控，不再询问
  if (
    !existing?.sig &&
    existing?.key === noAudioDecisionKey(song.title, song.artist) &&
    existing.choice === 'own'
  ) {
    saveAudioDecisions({ ...decisions, [id]: { sig, choice: 'own' } });
    return 'own';
  }

  let hit = null;
  try {
    hit = await lookupCloudAudio(song.title, song.artist);
  } catch {
    // 查重失败不阻断上传
  }
  if (!hit?.found) return 'own'; // 云端无匹配：正常上传

  const choice = await confirmReuseCloudAudio(hit);
  if (choice === 'cloud') {
    saveAudioDecisions({ ...decisions, [id]: { sig, choice: 'cloud', path: hit.audioPath } });
    return 'cloud';
  }
  if (choice === 'own') {
    saveAudioDecisions({ ...decisions, [id]: { sig, choice: 'own' } });
    return 'own';
  }
  return 'own'; // 关闭弹窗：不存决策，本次按自己上传
}

async function pushSongDelete(id) {
  try {
    await authFetch(`/api/cloud/songs/${encodeURIComponent(id)}`, { method: 'DELETE' });
  } catch (err) {
    if (err.status === 404) return; // 云端本就不存在
    throw err;
  }
  const sigs = loadAudioSigs();
  if (sigs[id]) {
    delete sigs[id];
    saveAudioSigs(sigs);
  }
  clearAudioDecision(id);
}

// =============================================================== 音频传输

async function putCloudAudio(songId, blob, mime, version) {
  const url = `${proxyBase()}/api/cloud/audio?songId=${encodeURIComponent(songId)}&mime=${encodeURIComponent(mime || 'audio/mpeg')}&version=${encodeURIComponent(version || '')}`;
  const response = await fetch(url, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${authToken()}`,
      'Content-Type': mime || 'audio/mpeg',
    },
    body: blob,
  });
  await assertOk(response, '音频上传失败');
}

async function downloadAudio(songId, mime, onProgress, expected, signal) {
  const url = `${proxyBase()}/api/cloud/audio?songId=${encodeURIComponent(songId)}&mime=${encodeURIComponent(mime || '')}`;
  const session = authSession();
  const options = { headers: { Authorization: `Bearer ${authToken()}` }, signal, cache: 'no-store' };
  let response = await fetch(url + '&delivery=direct', options);
  if (response.status === 404) return null;
  await assertOk(response, '音频下载失败');
  if (response.headers.get('content-type')?.startsWith('application/json')) {
    const ticket = await response.json();
    try {
      return await readCosAudio(ticket, onProgress, signal);
    } catch {
      if (signal?.aborted || session !== authSession()) throw Error('下载已取消');
      // 签名过期、网络不通或校验失败，使用同一账号的原下载接口重试一次。
      onProgress?.(0, expected);
      response = await fetch(url, options);
      if (response.status === 404) return null;
      await assertOk(response, '音频下载失败');
    }
  }
  return readAudio(response, onProgress, expected);
}

async function readCosAudio({ url, size, sha256 }, onProgress, signal) {
  const target = new URL(url);
  if (target.protocol !== 'https:' || !/^[a-z0-9-]+-\d+\.cos\.ap-shanghai\.myqcloud\.com$/.test(target.host) ||
      !/^[a-f0-9]{64}$/.test(sha256) || target.pathname !== '/audio-v1/' + sha256 ||
      !Number.isSafeInteger(size) || size <= 0 || size > 50 * 1024 * 1024) throw Error('音频链接无效');
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) throw Error('下载已取消');
  signal?.addEventListener('abort', abort, { once: true });
  let timeout = setTimeout(abort, 8000);
  try {
    // 仅发送短期签名，绝不携带 SE-NO! 登录信息。
    const res = await fetch(target.href, { credentials: 'omit', referrerPolicy: 'no-referrer',
      redirect: 'error', cache: 'no-store', signal: controller.signal });
    if (!res.ok || Number(res.headers.get('content-length')) !== size) throw Error('音频长度不匹配');
    const blob = await readAudio(res, (loaded, total) => {
      clearTimeout(timeout);
      timeout = setTimeout(abort, 15000);
      onProgress?.(loaded, total);
    }, size);
    if (crypto.subtle) {
      const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()));
      if (Array.from(bytes, n => n.toString(16).padStart(2, '0')).join('') !== sha256) throw Error('音频校验失败');
    }
    return blob;
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', abort);
    controller.abort();
  }
}

async function deleteCloudAudio(songId, version) {
  const url = `${proxyBase()}/api/cloud/audio?songId=${encodeURIComponent(songId)}&version=${encodeURIComponent(version || '')}`;
  const response = await fetch(url, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${authToken()}` },
  });
  if (response.status === 404) return;
  await assertOk(response, '音频删除失败');
}

async function assertOk(response, fallback) {
  if (response.ok) return;
  const data = await response.json().catch(() => null);
  const err = new Error(data?.error?.message || `${fallback}（${response.status}）`);
  err.code = data?.error?.code || 'UNKNOWN';
  err.status = response.status;
  throw err;
}

// =============================================================== 本设备音频缓存（曲库徽章 / 全部下载）

/** 曲库缓存徽章的显示条件：已登录且云端音频（SharePoint）可用。 */
export function cloudAudioReady() {
  return isLoggedIn() && !!cloudStatus?.audio;
}

// 同一会话、同一音频的手动下载和同步共用一个任务。旧任务不能覆盖用户刚换的音频。
const audioJobs = new Map();

export async function cacheSongAudio(id, songRecord) {
  const session = authSession();
  let song;
  try {
    if (!cloudAudioReady()) throw new Error('云同步未配置');
    song = songRecord || await api.rawSong(id);
    if (!song?.audio) throw new Error('该歌曲没有云端音频');
  } catch (error) {
    bus.emit('cache:error', { songId: id, error });
    throw error;
  }
  if (authSession() !== session) return false;
  const sig = audioSig(song);
  const prior = audioJobs.get(id);
  if (prior && prior.session === session && prior.sig === sig) return prior.promise;
  prior?.controller.abort();
  const job = { session, sig, controller: new AbortController() };
  audioJobs.set(id, job);
  const current = () => audioJobs.get(id) === job && authSession() === session;
  const progress = (loaded, total) => {
    if (current()) bus.emit('cache:progress', { songId: id, loaded, total });
  };
  job.promise = (async () => {
    try {
      progress(0, song.audio.size);
      const blob = await downloadAudio(id, song.audio.mime, progress, song.audio.size, job.controller.signal);
      if (!blob) throw new Error('云端没有这首歌曲的音频');
      const fresh = await api.rawSong(id);
      if (!current()) return false;
      if (audioSig(fresh) !== sig) throw new Error('音频已更改，已取消旧下载');
      await api.putAudioRaw(id, blob, song.audio.mime, blob.size, song.audio.name);
      if (current()) bus.emit('cache:changed', { songId: id, size: blob.size });
      return true;
    } catch (error) {
      if (!current()) return false;
      bus.emit('cache:error', { songId: id, error });
      throw error;
    } finally {
      if (audioJobs.get(id) === job) audioJobs.delete(id);
    }
  })();
  return job.promise;
}

/** 全部下载：补齐缺失与过期的本设备缓存（顺序执行），返回处理数量。 */
export async function cacheAllAudio() {
  if (!cloudAudioReady()) return 0;
  const session = authSession();
  const songs = await api.cloudCatalog();
  let count = 0;
  for (const song of songs) {
    if (!song?.audio) continue;
    const existing = await api.getAudioBlob(song.id);
    const outdated = !!existing && Number(song.audio.size) > 0 && existing.size !== Number(song.audio.size);
    if (authSession() !== session) break;
    if (existing && !outdated) continue;
    try {
      if (await cacheSongAudio(song.id, song)) count++;
    } catch {
      // 单曲失败跳过（cache:error 已提示）
    }
  }
  return count;
}

/** 清除单曲的本设备缓存（云端文件不受影响，下次同步可重新下载）。 */
export async function removeSongAudioCache(id) {
  await api.removeAudioBlob(id);
  bus.emit('cache:changed', { songId: id, size: 0 });
}

// =============================================================== 音频签名（上传一次）

function loadAudioSigs() {
  const uid = authUser()?.id || 'anon';
  try {
    return JSON.parse(localStorage.getItem(`${AUDIO_SIG_PREFIX}:${uid}`) || '{}') || {};
  } catch {
    return {};
  }
}

function saveAudioSigs(map) {
  const uid = authUser()?.id || 'anon';
  try {
    localStorage.setItem(`${AUDIO_SIG_PREFIX}:${uid}`, JSON.stringify(map));
  } catch {
    // 存储失败时退化为每次都重传
  }
}

// =============================================================== 音频查重决策（跨用户副本复用）

function loadAudioDecisions() {
  const uid = authUser()?.id || 'anon';
  try {
    return JSON.parse(localStorage.getItem(`${AUDIO_DECISION_PREFIX}:${uid}`) || '{}') || {};
  } catch {
    return {};
  }
}

function saveAudioDecisions(map) {
  const uid = authUser()?.id || 'anon';
  try {
    localStorage.setItem(`${AUDIO_DECISION_PREFIX}:${uid}`, JSON.stringify(map));
  } catch {
    // 存储失败时退化为每次都询问
  }
}

function clearAudioDecision(id) {
  const decisions = loadAudioDecisions();
  if (!(id in decisions)) return;
  delete decisions[id];
  saveAudioDecisions(decisions);
}

/** 查云端是否已有其他用户上传的同名歌曲音频（title+artist 规范化匹配）。 */
async function lookupCloudAudio(title, artist) {
  const url = `${proxyBase()}/api/cloud/audio/lookup?title=${encodeURIComponent(title || '')}&artist=${encodeURIComponent(artist || '')}`;
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${authToken()}` },
  });
  if (!response.ok) return null; // 查重失败不阻断上传
  return await response.json().catch(() => null);
}

/** 弹窗询问是否复用云端副本；返回 'cloud' | 'own' | null（关闭弹窗）。 */
function confirmReuseCloudAudio(hit, { localAudio = true } = {}) {
  return new Promise((resolve) => {
    const dlg = $('#dlg-audio-reuse');
    if (!dlg || typeof dlg.showModal !== 'function') {
      resolve('own'); // 无弹窗环境默认自己上传
      return;
    }
    const titleEl = $('#audio-reuse-title');
    const artistEl = $('#audio-reuse-artist');
    const hintEl = $('#audio-reuse-hint');
    if (titleEl) titleEl.textContent = hit.title || '未知歌曲';
    if (artistEl) artistEl.textContent = hit.artist || '未知歌手';
    if (hintEl) {
      hintEl.textContent = localAudio
        ? '云端已有这首歌的音频（其他用户上传过），是否直接使用云端副本？'
        : '云端已有其他用户上传的这首歌音频，是否使用云端副本？';
    }
    const cloudBtn = $('#audio-reuse-cloud');
    const ownBtn = $('#audio-reuse-own');
    const cleanup = () => {
      cloudBtn?.removeEventListener('click', onCloud);
      ownBtn?.removeEventListener('click', onOwn);
      dlg.removeEventListener('close', onClose);
    };
    const done = (val) => {
      cleanup();
      try {
        if (dlg.open) dlg.close();
      } catch {}
      resolve(val);
    };
    const onCloud = () => done('cloud');
    const onOwn = () => done('own');
    const onClose = () => done(null);
    cloudBtn?.addEventListener('click', onCloud);
    ownBtn?.addEventListener('click', onOwn);
    dlg.addEventListener('close', onClose);
    dlg.showModal();
  });
}

// =============================================================== 首次登录上传确认

function confirmUploadBacklog(count) {
  return new Promise((resolve) => {
    const dlg = $('#dlg-cloud-upload');
    if (!dlg || typeof dlg.showModal !== 'function') {
      resolve(false);
      return;
    }
    const countEl = $('#cloud-upload-count');
    if (countEl) countEl.textContent = String(count);
    const ok = $('#cloud-upload-ok');
    const cancel = $('#cloud-upload-cancel');
    const cleanup = () => {
      ok?.removeEventListener('click', onOk);
      cancel?.removeEventListener('click', onCancel);
      dlg.removeEventListener('close', onClose);
    };
    const done = (val) => {
      cleanup();
      try {
        if (dlg.open) dlg.close();
      } catch {}
      resolve(val);
    };
    const onOk = () => done(true);
    const onCancel = () => done(false);
    const onClose = () => done(false);
    ok?.addEventListener('click', onOk);
    cancel?.addEventListener('click', onCancel);
    dlg.addEventListener('close', onClose);
    dlg.showModal();
  });
}

// =============================================================== 状态指示

function updateStatusUI() {
  const btn = $('#btn-cloud-status');
  const show = isLoggedIn() && Boolean(cloudStatus?.sync);
  if (btn) {
    btn.hidden = !show;
    if (show) {
      btn.classList.toggle('busy', pulling || pushing);
      btn.classList.toggle('error', Boolean(lastError));
      const audioNote = cloudStatus?.audio ? '' : '；音频未配置云端存储，仅本地';
      if (lastError) btn.title = `云同步出错：${lastError.message || lastError}`;
      else if (pulling || pushing) btn.title = '云同步进行中…';
      else btn.title = `云同步已就绪${audioNote}`;
    }
  }
  const stateEl = $('#cloud-sync-state');
  if (stateEl) {
    if (!isLoggedIn()) {
      stateEl.textContent = '未登录，数据仅保存在本地';
    } else if (lastError) {
      stateEl.textContent = `同步出错：${lastError.message || lastError}`;
    } else if (pulling || pushing) {
      stateEl.textContent = '同步中…';
    } else {
      stateEl.textContent = cloudStatus?.audio ? '已同步' : '已同步（音频仅本地）';
    }
  }
}

// =============================================================== 对外（调试 / 测试）

export function cloudState() {
  return {
    status: cloudStatus,
    pulling,
    pushing,
    pending: pushQueue.size,
    lastError: lastError ? String(lastError.message || lastError) : null,
  };
}

export function syncNow() {
  bus.emit('cloud:sync-now');
}
