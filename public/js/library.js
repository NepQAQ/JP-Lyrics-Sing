// 曲库侧栏 + 导入本地歌曲（音频 / NCM / LRC）+ 歌曲信息编辑
import { $, $$, h, escapeHTML, toast, bus, setStatus } from './util.js';
import { fmtSize, progressLabel } from './download-progress.js';
import { state } from './state.js';
import { api } from './api.js';
import { openSong, updateSongHeader } from './song.js';
import { loadSongAudio } from './player.js';
import { initMusicdl, renderMusicdl } from './musicdl.js';
import { privateInfo } from './musicdl-cache.js';
import { readTextFile } from './editor.js';
import { cloudAudioReady, cacheSongAudio, cacheAllAudio, removeSongAudioCache } from './cloud.js';
import { getActivePlaylist, sortedPlaylistTracks, TRACK_SORT_MODES } from './playlist-core.js';
import { openSongPlaylistPicker, setPlaylistSort, reorderPlaylist, removeTrackFromPlaylist, removePlaylistDuplicates } from './playlists.js';
import { titleReadingsFor } from './analyzer.js';
import { isStudy } from './studies.js';
import { bindCover, resetCoverList } from './covers.js';
import { toHiragana } from './kana.js';

const SOURCE_LABEL = { studio:'本机示例', local: '本地', netease: '网易云', lrclib: 'LRCLIB', marumaru: 'Marumaru' };
const LANG_LABEL = { ja: '日语', en: '英语', ko: '韩语' };

let lastLibCount = null;
const titleReadings = new Map();
let readingTask = null;
let readingFailed = false;

async function prepareTitleReadings(playlist) {
  const titles = (playlist.tracks || []).map((t) => t.title).filter((title) => title && !titleReadings.has(title));
  if (!titles.length) return;
  const readings = titles.some(title=>/[\u3400-\u9fff]/u.test(title)) ? await titleReadingsFor(titles) : titles;
  titles.forEach((title,i)=>titleReadings.set(title,toHiragana(readings[i])));
}

/** 数量角标：仅在曲库变多时脉冲两次（有限次、不循环；动效关闭时 CSS 侧自动跳过）。 */
function pulseCount(el) {
  if (!el) return;
  clearTimeout(pulseCount.timer);
  el.classList.remove('count-pulse');
  void el.offsetWidth;           // 同一个 class 连续触发时也能重新播放
  el.classList.add('count-pulse');
  pulseCount.timer = setTimeout(() => el.classList.remove('count-pulse'), 900);
}

let libraryRequest = 0;
let latestLibraryLoad;
export function refreshLibrary({deferRender=false, background=false}={}) {
  // 启动时云端状态可能触发第二次刷新，打开上次歌曲前要等实际生效的请求。
  latestLibraryLoad = loadLibrary(++libraryRequest,deferRender,background);
  return latestLibraryLoad;
}

async function loadLibrary(request,deferRender,background) {
  try {
    const rows = await api.songs();
    if (request !== libraryRequest) return latestLibraryLoad;
    const localAudio = cloudAudioReady() ? await api.audioIndex() : null;
    if (request !== libraryRequest) return latestLibraryLoad;
    if (background && JSON.stringify(rows) === JSON.stringify(state.songs)) {
      if (localAudio) {
        const next = new Map(localAudio.map(r => [r.songId, r]));
        const changed = rows.filter(s => next.get(s.id)?.size !== cacheIdx.get(s.id)?.size);
        cacheIdx = next;
        for (const song of changed) updateCacheRow(song.id);
        if (changed.length) renderCacheSummary();
      }
      return;
    }
    state.songs = rows;
    if (localAudio) cacheIdx = new Map(localAudio.map((r) => [r.songId, r]));
  } catch (e) {
    if (request !== libraryRequest) return latestLibraryLoad;
    toast('曲库加载失败：' + e.message, { error: true });
    state.songs = [];
  }
  if (!deferRender || !state.songs.length) renderLibrary();
}

function songBadges(s) {
  const badges = [];
  if (s.lang) badges.push(`<span class="badge lang" title="语种：${LANG_LABEL[s.lang] || s.lang}">${LANG_LABEL[s.lang] || s.lang}</span>`);
  if (s.hasAudio) badges.push('<span class="badge ok" title="已上传音频">♪ 音频</span>');
  if (privateInfo(s.id)) badges.push('<span class="badge ok" title="Musicdl · 不参与云同步">♪ 仅本机</span>');
  if (s.timeline === 'synced') badges.push('<span class="badge" title="有同步时间轴">同步</span>');
  else if (s.timeline === 'synthetic') badges.push('<span class="badge warn" title="纯文本歌词，时间为估算，可打轴">估算</span>');
  else badges.push('<span class="badge warn">无歌词</span>');
  if (s.editedCount) badges.push(`<span class="badge edit" title="手动修改过的行">✎ ${s.editedCount}</span>`);
  return badges;
}

const PLAYLIST_STATUS = {
  pending: '待导入', imported: '已导入', failed: '导入失败 · 点击重试', 'no-lyric': '无歌词',
};

function prependCover(item, song) {
  const art = h('span', {class:'cover', 'aria-hidden':'true'});
  bindCover(art, song);
  item.prepend(art);
}

// 旧歌单和压缩歌单可能缺少时长、标题等，只在显示时用本机数据补齐。
function playlistView(playlist) {
  const bySourceId = new Map(state.songs
    .filter((s) => s.source === 'netease' && s.sourceId)
    .map((s) => [String(s.sourceId), s]));
  const byLocalId = new Map(state.songs.map((s) => [s.id, s]));
  const tracks = Array.isArray(playlist.tracks) ? playlist.tracks : [];
  const links = tracks.map(t => byLocalId.get(t.localId) || bySourceId.get(String(t.id)));
  const display = tracks.map((t, index) => {
    const song = links[index];
    if (!song) return t;
    return { ...t, title: t.title || song.title, artist: t.artist || song.artist,
      album: t.album || song.album, duration: t.duration || (song.duration || 0) * 1000 };
  });
  return { ...playlist, tracks: display, links };
}

/** 排序只改变显示位置，移除和拖动始终使用歌单原始下标。 */
function renderPlaylistItems(list, playlist, q, lang) {
  const { tracks, links } = playlist;
  const rows = sortedPlaylistTracks(playlist, titleReadings).map(({ track: t, index }) => (
    { t, linked: links[index], index }
  )).filter(({ t, linked }) => {
    const hay = `${t.title || ''} ${t.artist || ''} ${linked?.title || ''} ${linked?.artist || ''}`.toLowerCase();
    return (!q || hay.includes(q)) && (!lang || linked?.lang === lang);
  });
  if (!rows.length) {
    list.replaceChildren(h('div', {
      class: 'lib-empty muted',
      text: tracks.length ? '该歌单里没有匹配的歌曲' : '歌单为空，或元数据尚未补齐。打开「歌单」管理面板重新读取。',
    }));
    return;
  }
  list.replaceChildren(...rows.map(({ t, linked, index }) => {
    const label = PLAYLIST_STATUS[t.status] || t.status || '待导入';
    const badges = linked ? songBadges(linked) : [];
    if (!linked) badges.push('<span class="badge warn">未导入</span>');
    if (!t.title) badges.push('<span class="badge">元数据待补齐</span>');
    const item = h('div', {
      role: 'button', tabindex: '0',
      class: `lib-item pl-item${linked && state.song?.id === linked.id ? ' current' : ''}`,
      dataset: { id: linked?.id || '', playlistTrack: String(t.id), trackIndex: String(index) },
      html: `<div class="lib-info">
               <div class="lib-title">${escapeHTML(t.title || linked?.title || `曲目 ${t.id}`)}</div>
               <div class="lib-meta">${escapeHTML(t.artist || linked?.artist || '')}${t.artist ? ' · ' : ''}${escapeHTML(label)}</div>
               <div class="lib-badges">${badges.join('')}</div>
             </div>`,
    });
    prependCover(item, linked || {...t, source:'netease', sourceId:t.id});
    if ((!playlist.sortMode || playlist.sortMode === 'manual') && !q && !lang) {
      const handle = h('span', { class: 'drag-handle', title: '拖动调整歌单顺序', 'aria-label': '拖动调整歌单顺序', text: '⠿' });
      handle.addEventListener('pointerdown', (e) => startDrag(e, item));
      item.prepend(handle);
      for (const [label, delta] of [['上移', -1], ['下移', 1]]) {
        const move = h('button', { type: 'button', class: 'icon-btn tiny pl-item-action', text: delta < 0 ? '↑' : '↓', title: label, 'aria-label': label });
        move.disabled = index + delta < 0 || index + delta >= tracks.length;
        move.addEventListener('click', async (e) => {
          e.stopPropagation();
          const order = tracks.map((_, i) => i);
          [order[index], order[index + delta]] = [order[index + delta], order[index]];
          try { await reorderPlaylist(playlist.id, order); }
          catch (err) { toast('调整顺序失败：' + err.message, { error: true }); }
        });
        item.append(move);
      }
    }
    if (linked || /^\d{1,20}$/.test(String(t.id))) {
      const add = h('button', { type: 'button', class: 'icon-btn tiny pl-item-action', text: '＋', title: '添加到其他歌单', 'aria-label': '添加到歌单' });
      add.addEventListener('click', (e) => { e.stopPropagation(); openSongPlaylistPicker(linked, t); });
      item.append(add);
    }
    const remove = h('button', { type: 'button', class: 'icon-btn tiny pl-item-action', text: '×', title: '移出此歌单', 'aria-label': '移出此歌单' });
    remove.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (!confirm(`将「${t.title || linked?.title || t.id}」移出此歌单？曲库歌曲不会删除。`)) return;
      try { await removeTrackFromPlaylist(playlist.id, index); toast('已移出歌单'); }
      catch (err) { toast('移出失败：' + err.message, { error: true }); }
    });
    item.append(remove);
    const open = async () => {
      if (linked) {
        if (await openSong(linked.id)) bus.emit('app:mode','lyrics');
      } else if (/^\d{1,20}$/.test(String(t.id))) {
        bus.emit('playlist:import-track', { playlistId: playlist.id, trackId: String(t.id) });
      } else {
        toast('此歌曲尚未同步到本设备', { error: true });
      }
    };
    item.addEventListener('click', (e) => {
      if (e.target.closest('.drag-handle, .pl-item-action')) return;
      open().catch((err) => toast('打开歌曲失败：' + err.message, { error: true }));
    });
    item.addEventListener('keydown', (e) => {
      if (e.target.closest('.pl-item-action')) return;
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      open().catch(() => {});
    });
    return item;
  }));
}

function renderLibrary() {
  if (drag) return; // 拖动中不重建列表
  const expanded = new Set();
  for (const [id, row] of libraryRows) {
    if (row.item.classList.contains('expanded')) expanded.add(id);
  }
  libraryRows.clear();
  resetCoverList();
  const q = $('#lib-filter').value.trim().toLowerCase();
  const lang = $('#lib-lang')?.value || '';
  const list = $('#lib-list');
  const playlist = getActivePlaylist(state.settings);
  const source = playlist ? playlistView(playlist) : { tracks: state.songs, sortMode: state.settings.librarySort };
  const mode = TRACK_SORT_MODES.includes(source.sortMode) ? source.sortMode : 'manual';
  $('#pl-sort').value = mode;
  $('#pl-deduplicate').hidden = !playlist;
  if (mode === 'reading' && !readingFailed && !readingTask
      && (source.tracks || []).some((t) => t.title && !titleReadings.has(t.title))) {
    readingTask = prepareTitleReadings(source).catch((err) => {
      readingFailed = true;
      toast('读音词典加载失败，暂按歌名排序：' + err.message, { error: true });
    }).finally(() => { readingTask = null; renderLibrary(); });
  }
  const count = source.tracks.length;
  const countEl = $('#lib-count');
  countEl.textContent = String(count);
  if (lastLibCount !== null && count > lastLibCount) pulseCount(countEl);
  lastLibCount = count;
  renderCacheSummary();
  list.classList.toggle('filtering', !!(q || lang));
  if (playlist) {
    renderPlaylistItems(list, source, q, lang);
    return;
  }
  const songs = mode === 'manual' ? state.songs : sortedPlaylistTracks(source, titleReadings).map(row => row.track);
  const items = songs.filter(s => (!q || `${s.title} ${s.artist} ${s.album}`.toLowerCase().includes(q))
    && (!lang || s.lang === lang));
  if (!items.length) {
    list.replaceChildren(h('div', { class: 'lib-empty muted', text: state.songs.length ? '没有匹配的歌曲' : '曲库为空。导入本地歌曲或联网搜索歌词后会保存在这里。' }));
    return;
  }
  list.replaceChildren(...items.map(s => {
    const badges = isStudy(s.id) && !s.editedCount ? [] : songBadges(s);
    const description = [s.artist, SOURCE_LABEL[s.source] || s.source, s.lineCount + ' 行'].filter(Boolean).join(' · ');
    // div 而非 button：HTML 不允许 button 嵌套 button（删除按钮）
    const item = h('div', {
      role: 'button',
      tabindex: '0',
      class: `lib-item${state.song?.id === s.id ? ' current' : ''}`,
      dataset: { id: s.id },
      html: `<div class="lib-info">
               <div class="lib-title">${escapeHTML(s.title || '未命名')}</div>
               <div class="lib-meta" title="${escapeHTML(description)}">${escapeHTML(isStudy(s.id) ? s.artist + " · " + LANG_LABEL[s.lang] + "示例" : description)}</div>
               <div class="lib-badges">${badges.join('')}</div>
             </div>
             <button class="icon-btn tiny lib-del" type="button" aria-label="从曲库删除" title="从曲库删除">×</button>`,
    });
    prependCover(item, s);
    const more = h('button', { type:'button', class:'icon-btn lib-more', title:'整理歌曲', 'aria-label':'整理歌曲',
      html:'<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19" cy="12" r="1.7"/></svg>' });
    more.addEventListener('click', event => {
      event.stopPropagation();
      item.classList.toggle('expanded');
    });
    item.append(more);
    if (expanded.has(s.id)) item.classList.add('expanded');
    libraryRows.set(s.id, { item, song: s });
    const cw = cacheWidget(s);
    if (cw) item.querySelector('.lib-info').append(cw);
    const add = h('button', { type: 'button', class: 'icon-btn tiny lib-add-playlist', text: '＋', title: '添加到歌单', 'aria-label': '添加到歌单' });
    add.addEventListener('click', (e) => { e.stopPropagation(); openSongPlaylistPicker(s); });
    item.insertBefore(add, item.querySelector('.lib-del'));
    const handle = h('span', { class: 'drag-handle', title: (q || lang) ? '筛选时不能排序' : '拖动排序（登录云同步后所有设备一致）', 'aria-label': '拖动排序', html: '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="9" cy="6" r="1.5"/><circle cx="15" cy="6" r="1.5"/><circle cx="9" cy="12" r="1.5"/><circle cx="15" cy="12" r="1.5"/><circle cx="9" cy="18" r="1.5"/><circle cx="15" cy="18" r="1.5"/></svg>' });
    if (mode === 'manual') item.prepend(handle);
    const open = async () => {
      if (await openSong(s.id)) bus.emit('app:mode','lyrics');
    };
    item.addEventListener('click', (e) => {
      if (e.target.closest('.lib-del, .lib-add-playlist, .drag-handle')) return; // 删除 / 拖拽手柄由自己的处理器接管
      open().catch(() => {});
    });
    item.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      if (e.target.closest('.lib-del, .lib-add-playlist, .lib-more, .cache-btn')) return;
      e.preventDefault();
      open().catch(() => {});
    });
    item.querySelector('.lib-del').addEventListener('click', (e) => {
      e.stopPropagation(); // 防误触打开歌曲
      deleteLibrarySong(s).catch(() => {});
    });
    handle.addEventListener('pointerdown', (e) => startDrag(e, item));
    return item;
  }));
}

// ---------------------------------------------------------------- 本设备音频缓存（云用户：徽章 / 全部下载 / 清除缓存）
let cacheIdx = new Map(); // songId → { size }（api.audioIndex()，不含 Blob）
const downloads = new Map(); // songId → { loaded, total }（cache:progress 维护）

// 进度事件只修改当前行的缓存区域，避免重建封面、滚动位置和菜单。
const libraryRows = new Map();
function updateCacheRow(id) {
  const row = libraryRows.get(id);
  if (!row) return;
  const info = row.item.querySelector('.lib-info');
  const previous = info.querySelector('.lib-cache');
  if (previous?.classList.contains('st-downloading') && downloads.has(id)) {
    paintProgress(previous, downloads.get(id));
    return;
  }
  const widget = cacheWidget(row.song);
  if (!widget) previous?.remove();
  else if (previous) previous.replaceWith(widget);
  else info.append(widget);
}

function paintProgress(wrap, { loaded, total }) {
  const bar = wrap.querySelector('.mini-progress');
  if (loaded && total) bar.value = Math.min(1, loaded / total);
  else bar.removeAttribute('value');
  wrap.querySelector('.cache-pct').textContent = progressLabel(loaded, total);
}

/** 本设备缓存状态：none（无音频）| cached | outdated（云端尺寸变了）| missing | downloading。 */
function cacheState(s) {
  if (!s.hasAudio) return 'none';
  if (downloads.has(s.id)) return 'downloading';
  const c = cacheIdx.get(s.id);
  if (!c) return 'missing';
  return !s.audioSize || c.size === s.audioSize ? 'cached' : 'outdated';
}

function cacheWidget(s) {
  if (isStudy(s.id) || !cloudAudioReady()) return null; // 未登录 / 云端音频未配置：完全静默
  const st = cacheState(s);
  if (st === 'none') return null;
  const wrap = h('div', { class: `lib-cache st-${st}` });
  if (st === 'cached') {
    const btn = h('button', { type: 'button', class: 'cache-btn ok', title: '已缓存到本设备（点击删除本设备缓存，云端文件不受影响）', text: '✓ 已缓存' });
    btn.addEventListener('click', (e) => {
      e.stopPropagation(); // 防误触打开歌曲
      if (!confirm(`删除本设备上「${s.title || '未命名'}」的音频缓存？（云端文件不受影响，之后可重新下载）`)) return;
      removeSongAudioCache(s.id).catch(err => toast(err.message, { error: true }));
    });
    wrap.append(btn);
  } else if (st === 'downloading') {
    wrap.append(
      h('progress', { class: 'mini-progress', max: 1, 'aria-label': '音频下载进度' }),
      h('span', { class: 'cache-pct' }),
    );
    paintProgress(wrap, downloads.get(s.id));
  } else {
    const label = st === 'outdated' ? `↻ 更新 ${fmtSize(s.audioSize)}` : `⬇ ${fmtSize(s.audioSize)}`;
    const btn = h('button', {
      type: 'button', class: 'cache-btn', text: label,
      title: st === 'outdated' ? '云端音频已更新，点击重新下载到本设备' : '音频还没缓存到本设备，点击下载（带进度）',
    });
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      cacheSongAudio(s.id).catch(() => {}); // cache:error 已提示
    });
    wrap.append(btn);
  }
  return wrap;
}

function renderCacheSummary() {
  const el = $('#lib-cache-summary');
  if (!el) return;
  const btn = $('#lib-download-all');
  if (!cloudAudioReady()) { el.textContent = ''; if (btn) btn.hidden = true; return; }
  const withAudio = state.songs.filter((s) => s.hasAudio && !isStudy(s.id));
  const missing = withAudio.filter((s) => ['missing', 'outdated'].includes(cacheState(s)));
  const cached = withAudio.filter((s) => cacheState(s) === 'cached');
  const dl = withAudio.filter((s) => cacheState(s) === 'downloading');
  if (btn) {
    btn.hidden = !missing.length;
    if (missing.length) btn.textContent = `全部下载（${missing.length} 首，${fmtSize(missing.reduce((a, s) => a + (s.audioSize || 0), 0))}）`;
  }
  el.textContent = withAudio.length
    ? `本设备已缓存 ${cached.length}/${withAudio.length} 首` + (dl.length ? ` · 下载中 ${dl.length}` : '')
    : '';
}

// ---------------------------------------------------------------- 拖拽排序（鼠标 / 触屏通用，Pointer Events）
let drag = null;

function startDrag(e, item) {
  const playlist = getActivePlaylist(state.settings);
  const mode = playlist ? playlist.sortMode : state.settings.librarySort;
  if (mode && mode !== 'manual') { toast('请先切换到手动顺序'); return; }
  if ($('#lib-filter').value.trim() || ($('#lib-lang')?.value || '')) { toast('请先清空筛选再拖动排序'); return; }
  e.preventDefault();
  const list = $('#lib-list');
  const rect = item.getBoundingClientRect();
  const key = playlist ? 'trackIndex' : 'id';
  drag = { item, list, playlistId: playlist?.id || '', key, offsetY: e.clientY - rect.top, startOrder: [...list.querySelectorAll('.lib-item')].map(el => el.dataset[key]), pointerId: e.pointerId };
  item.classList.add('dragging');
  item.style.setProperty('--drag-y', '0px');
  e.target.setPointerCapture?.(e.pointerId);
  document.addEventListener('pointermove', onDragMove);
  document.addEventListener('pointerup', endDrag, { once: true });
  document.addEventListener('pointercancel', endDrag, { once: true });
}

function onDragMove(e) {
  if (!drag) return;
  const { item, list } = drag;
  const others = [...list.querySelectorAll('.lib-item:not(.dragging)')];
  let before = null;
  for (const el of others) {
    const r = el.getBoundingClientRect();
    if (e.clientY < r.top + r.height / 2) { before = el; break; }
  }
  if (before) { if (item.nextElementSibling !== before) list.insertBefore(item, before); }
  else if (list.lastElementChild !== item) list.appendChild(item);
  // 靠近边缘时自动滚动
  const lr = list.getBoundingClientRect();
  if (e.clientY < lr.top + 30) list.scrollTop -= 12;
  else if (e.clientY > lr.bottom - 30) list.scrollTop += 12;
}

async function endDrag() {
  document.removeEventListener('pointermove', onDragMove);
  if (!drag) return;
  const { item, list, startOrder, playlistId, key } = drag;
  drag = null;
  item.classList.remove('dragging');
  const ids = [...list.querySelectorAll('.lib-item')].map(el => el.dataset[key]);
  if (ids.join() === startOrder.join()) return;
  if (playlistId) {
    try { await reorderPlaylist(playlistId, ids.map(Number)); toast('歌单顺序已保存', { ms: 1400 }); }
    catch (err) { toast('排序保存失败：' + err.message, { error: true }); }
    renderLibrary();
    return;
  }
  const byId = new Map(state.songs.map(s => [s.id, s]));
  state.songs = ids.map(id => byId.get(id)).filter(Boolean);
  try {
    state.songs = await api.setOrder(ids);
    toast('顺序已保存', { ms: 1400 });
  } catch (err) {
    toast('排序保存失败：' + err.message, { error: true });
  }
  renderLibrary();
}

/** 侧栏曲库删除：确认后删本地（云清理经 local:dirty song-delete 自动推送）。 */
async function deleteLibrarySong(s) {
  if (!s?.id) return;
  const title = s.title || '未命名';
  if (!confirm(`从曲库删除「${title}」？音频、歌词和全部修改记录都会被删除，无法恢复。`)) return;
  try {
    await api.deleteSong(s.id);
    if (state.song?.id === s.id) {
      state.song = null;
      try { localStorage.removeItem('jls-last-song'); } catch {}
      bus.emit('song:closed');
    }
    await refreshLibrary();
    toast(`已删除「${title}」`);
  } catch (e) {
    toast('删除失败：' + (e.message || e), { error: true });
  }
}

// ---------------------------------------------------------------- NCM 解码（Web Worker，本机完成）
function decodeNcm(file) {
  return new Promise((resolve, reject) => {
    const worker = new Worker('ncm-worker.js');
    worker.onmessage = (e) => {
      worker.terminate();
      const d = e.data;
      if (d.error) { reject(new Error(d.error)); return; }
      const blob = new Blob([d.buffer.slice(d.offset)], { type: d.mime });
      const ext = { 'audio/flac': 'flac', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/ogg': 'ogg', 'audio/wav': 'wav' }[d.mime] || 'mp3';
      resolve({ blob, ext, format: d.format, meta: d.meta });
    };
    worker.onerror = (e) => { worker.terminate(); reject(new Error(e.message || 'NCM 解析失败')); };
    worker.postMessage(file);
  });
}

/** 判断是否 NCM 文件：扩展名或文件头魔数（Android 选择器可能返回无扩展名的文件名）。 */
export async function isNcmFile(file) {
  if (/\.ncm$/i.test(file.name || '')) return true;
  try {
    const head = new Uint8Array(await file.slice(0, 8).arrayBuffer());
    return String.fromCharCode(...head) === 'CTENFDAM';
  } catch {
    return false;
  }
}

/** 统一准备上传的音频：NCM 先还原；返回 {blob, filename, meta} */
export async function prepareAudio(file) {
  if (await isNcmFile(file)) {
    setStatus('正在本机还原 NCM…');
    const res = await decodeNcm(file);
    setStatus(`NCM 已还原为 ${res.format}`);
    const base = file.name.replace(/\.ncm$/i, '');
    return { blob: res.blob, filename: `${base}.${res.ext}`, meta: res.meta };
  }
  return { blob: file, filename: file.name, meta: null };
}

// ---------------------------------------------------------------- 导入对话框
// 一次选择 / 拖入多个文件，自动识别「歌曲」与「歌词」：扩展名 → MIME → 文件头魔数 / 文本内容。
// 多首歌一起导入时按文件名配对（「歌手 - 歌名.mp3」配「歌手 - 歌名.lrc」）。
const AUDIO_EXT = new Set(['mp3', 'm4a', 'mp4', 'aac', 'flac', 'ogg', 'oga', 'opus', 'wav', 'webm', 'ncm', 'wma', 'ape']);
const LYRIC_EXT = new Set(['lrc', 'yrc', 'txt', 'krc', 'qrc']);
const imp = { files: [], songs: [] };   // files: [{file, kind, text?, prepared?, meta?}]

const baseName = (name) => String(name || '').replace(/\.[^.]+$/, '');
const normName = (name) => baseName(name).toLowerCase()
  .replace(/[\s　_\-－—–~〜()（）\[\]【】「」『』.,，。・･'"]+/g, '');

async function sniff(file) {
  const head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
  const str = String.fromCharCode(...head);
  if (str.startsWith('CTENFDAM')) return 'audio';
  if (str.startsWith('ID3') || str.startsWith('fLaC') || str.startsWith('OggS') || str.startsWith('RIFF')
      || str.slice(4, 8) === 'ftyp' || (head[0] === 0xff && (head[1] & 0xe0) === 0xe0)) return 'audio';
  if (file.size < 2 * 1024 * 1024) {
    const text = await readTextFile(file.slice(0, 64 * 1024));
    if (/\[\d{1,3}:\d{1,2}([.:]\d{1,3})?\]/.test(text) || /[぀-ヿ一-鿿]/.test(text)) return 'lyrics';
  }
  return 'unknown';
}

async function classify(file) {
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  if (AUDIO_EXT.has(ext)) return 'audio';
  if (LYRIC_EXT.has(ext)) return 'lyrics';
  if ((file.type || '').startsWith('audio/')) return 'audio';
  if ((file.type || '').startsWith('text/')) return 'lyrics';
  return sniff(file);
}

function guessFromName(name) {
  const stem = baseName(name).trim();
  const m = stem.match(/^(.+?)\s+-\s+(.+)$/);
  return m ? { artist: m[1].trim(), title: m[2].trim() } : { title: stem, artist: '' };
}

function lrcMeta(text) {
  const ti = text.match(/^\s*\[ti:(.*)\]\s*$/mi)?.[1]?.trim() || '';
  const ar = text.match(/^\s*\[ar:(.*)\]\s*$/mi)?.[1]?.trim() || '';
  return { title: ti, artist: ar };
}

/** 文件 → 待导入歌曲列表 [{audio, lyrics, title, artist}] */
function pairFiles() {
  const audios = imp.files.filter(f => f.kind === 'audio');
  const lyrics = imp.files.filter(f => f.kind === 'lyrics');
  const songs = [];
  const used = new Set();
  if (audios.length <= 1) {
    // 单首：唯一的音频 + 最像的那份歌词（同名优先，其次带时间标签的）
    const audio = audios[0] || null;
    let lyric = null;
    if (lyrics.length) {
      const key = audio ? normName(audio.file.name) : '';
      lyric = lyrics.find(l => key && normName(l.file.name) === key)
        || lyrics.find(l => /\[\d{1,3}:\d{2}/.test(l.text || ''))
        || lyrics[0];
      used.add(lyric);
    }
    if (audio || lyric) songs.push({ audio, lyric });
  } else {
    for (const a of audios) {
      const key = normName(a.file.name);
      let lyric = lyrics.find(l => !used.has(l) && normName(l.file.name) === key)
        || lyrics.find(l => !used.has(l) && (normName(l.file.name).includes(key) || key.includes(normName(l.file.name))));
      if (lyric) used.add(lyric);
      songs.push({ audio: a, lyric: lyric || null });
    }
  }
  // 没配上音频的歌词也各自成为一首（只有歌词）
  if (audios.length > 1) lyrics.filter(l => !used.has(l)).forEach(l => songs.push({ audio: null, lyric: l }));
  for (const sg of songs) {
    const fromNcm = sg.audio?.meta;
    const fromLrc = sg.lyric ? lrcMeta(sg.lyric.text || '') : {};
    const fromName = guessFromName((sg.audio || sg.lyric).file.name);
    sg.title = fromNcm?.title || fromLrc.title || fromName.title;
    sg.artist = fromNcm?.artist || fromLrc.artist || fromName.artist;
  }
  imp.songs = songs;
  imp.unused = lyrics.filter(l => !used.has(l) && audios.length <= 1);
}

function renderImport() {
  pairFiles();
  const list = $('#imp-filelist');
  const single = imp.songs.length <= 1;
  $('#imp-single').hidden = !single;
  list.replaceChildren(...imp.files.map((f, i) => {
    const extra = f.kind === 'audio' && f.prepared && f.prepared.filename !== f.file.name ? ` → ${f.prepared.filename.split('.').pop().toUpperCase()}` : '';
    const row = h('div', { class: `imp-file kind-${f.kind}` },
      h('select', { class: 'imp-kind', 'aria-label': '文件类型', title: '识别错了可以手动改' },
        h('option', { value: 'audio', text: '🎵 歌曲', selected: f.kind === 'audio' }),
        h('option', { value: 'lyrics', text: '📝 歌词', selected: f.kind === 'lyrics' }),
        h('option', { value: 'unknown', text: '忽略', selected: f.kind === 'unknown' })),
      h('span', { class: 'imp-fname', title: f.file.name, text: f.file.name + extra }),
      h('span', { class: 'muted small', text: `${(f.file.size / 1048576).toFixed(f.file.size > 1048576 ? 1 : 2)} MB` }),
      h('button', { type: 'button', class: 'icon-btn tiny', 'aria-label': '移除', text: '×' }));
    row.querySelector('select').addEventListener('change', async (e) => {
      f.kind = e.target.value;
      if (f.kind === 'lyrics' && f.text === undefined) f.text = await readTextFile(f.file);
      renderImport();
    });
    row.querySelector('button').addEventListener('click', () => { imp.files.splice(i, 1); renderImport(); });
    return row;
  }));
  const summary = $('#imp-summary');
  if (!imp.files.length) {
    summary.textContent = '';
  } else if (single) {
    const sg = imp.songs[0];
    summary.textContent = sg
      ? `将导入 1 首：${sg.audio ? '有音频' : '无音频'} · ${sg.lyric ? '有歌词' : '无歌词'}`
        + (imp.unused?.length ? `（另有 ${imp.unused.length} 份歌词未使用）` : '')
      : '';
    if (sg) {
      if (!$('#imp-title').dataset.touched) $('#imp-title').value = sg.title || '';
      if (!$('#imp-artist').dataset.touched) $('#imp-artist').value = sg.artist || '';
      if (!$('#imp-lrc').dataset.touched) $('#imp-lrc').value = sg.lyric?.text || '';
    }
  } else {
    summary.replaceChildren(
      h('div', { text: `将导入 ${imp.songs.length} 首（按文件名配对）：` }),
      ...imp.songs.map(sg => h('div', { class: 'imp-pair' },
        h('b', { text: sg.title || '未命名' }), sg.artist ? ` · ${sg.artist}` : '',
        h('span', { class: 'muted small', text: `  ${sg.audio ? '🎵' : '—'} ${sg.lyric ? '📝 ' + sg.lyric.file.name : '无歌词'}` }))));
  }
  $('#imp-submit').textContent = imp.songs.length > 1 ? `导入 ${imp.songs.length} 首` : '导入';
}

async function addFiles(fileList) {
  const files = [...fileList];
  for (const file of files) {
    const entry = { file, kind: await classify(file) };
    if (entry.kind === 'lyrics') entry.text = await readTextFile(file);
    imp.files.push(entry);
  }
  renderImport();
  // NCM 先在本机还原（并读出歌名 / 歌手）
  for (const entry of imp.files) {
    if (entry.kind === 'audio' && !entry.prepared && await isNcmFile(entry.file)) {
      try {
        entry.prepared = await prepareAudio(entry.file);
        entry.meta = entry.prepared.meta;
      } catch (e) {
        toast(`NCM 还原失败（${entry.file.name}）：${e.message}`, { error: true });
        entry.kind = 'unknown';
      }
      renderImport();
    }
  }
}

export function openImport(files = [], { pick = false } = {}) {
  imp.files = [];
  imp.songs = [];
  for (const id of ['#imp-title', '#imp-artist', '#imp-lrc']) { $(id).value = ''; delete $(id).dataset.touched; }
  $('#imp-progress').hidden = true;
  $('#imp-submit').disabled = false;
  renderImport();
  if (!$('#dlg-import').open) $('#dlg-import').showModal();
  if (files.length) addFiles(files);
  else if (pick) $('#imp-files').click();
}

function songFormData(sg, overrides = {}) {
  const fd = new FormData();
  fd.append('title', overrides.title ?? sg.title ?? '');
  fd.append('artist', overrides.artist ?? sg.artist ?? '');
  fd.append('lrc', overrides.lrc ?? sg.lyric?.text ?? '');
  return fd;
}

async function submitImport() {
  pairFiles();
  const single = imp.songs.length <= 1;
  let jobs;
  if (single) {
    const sg = imp.songs[0] || { audio: null, lyric: null };
    const lrc = $('#imp-lrc').value;
    if (!sg.audio && !lrc.trim()) { toast('请选择音频 / 歌词文件，或粘贴歌词', { error: true }); return; }
    jobs = [{ sg, fd: songFormData(sg, { title: $('#imp-title').value.trim(), artist: $('#imp-artist').value.trim(), lrc }) }];
  } else {
    jobs = imp.songs.map(sg => ({ sg, fd: songFormData(sg) }));
  }
  $('#imp-submit').disabled = true;
  $('#imp-progress').hidden = false;
  const created = [];
  try {
    for (let i = 0; i < jobs.length; i++) {
      const { sg, fd } = jobs[i];
      if (sg.audio) {
        const prepared = sg.audio.prepared || await prepareAudio(sg.audio.file);
        fd.append('audio', prepared.blob, prepared.filename);
      }
      setStatus(jobs.length > 1 ? `导入 ${i + 1}/${jobs.length}：${sg.title || ''}` : '正在上传…');
      const song = await api.createSong(fd, (p) => {
        $('#imp-progress-bar').style.width = `${Math.round(((i + p) / jobs.length) * 100)}%`;
      });
      created.push(song);
    }
    $('#dlg-import').close();
    await refreshLibrary();
    const first = created[0];
    if (await openSong(first.id)) bus.emit('app:mode','lyrics');
    renderLibrary();
    toast(created.length > 1 ? `已导入 ${created.length} 首` : `已导入「${first.title}」`);
    setStatus('');
    if (created.length === 1 && !first.lines?.length && $('#imp-autosearch').checked) {
      bus.emit('search:open', { q: [first.title, first.artist].filter(Boolean).join(' '), bind: true });
    }
  } catch (e) {
    toast('导入失败：' + e.message, { error: true });
    if (created.length) refreshLibrary();
  } finally {
    $('#imp-submit').disabled = false;
  }
}

// ---------------------------------------------------------------- 歌曲信息
export function openSongInfo() {
  const s = state.song;
  if (!s) return;
  $('#dlg-info h3').textContent = isStudy(s.id) ? '本机示例 · 修改仅保存在此设备' : '歌曲信息';
  $('#si-title').value = s.title || '';
  $('#si-artist').value = s.artist || '';
  $('#si-album').value = s.album || '';
  $('#si-audio').textContent = s.audio ? `${s.audio.name}（${(s.audio.size / 1048576).toFixed(1)} MB）` : '未上传';
  $('#si-remove-audio').hidden = !s.audio;
  renderMusicdl();
  $('#dlg-info').showModal();
}

async function replaceAudio(file) {
  const s = state.song;
  if (!s || !file) return;
  try {
    const prepared = await prepareAudio(file);
    setStatus('正在上传音频…');
    const song = await api.uploadAudio(s.id, prepared.blob, prepared.filename, p => setStatus(`正在上传音频 ${Math.round(p * 100)}%`));
    if (state.song !== s) return;
    state.song.audio = song.audio;
    state.song.updatedAt = song.updatedAt;
    loadSongAudio(state.song);
    setStatus('音频已更新');
    toast('音频已保存在本机浏览器，下次打开无需重新上传');
    refreshLibrary();
    if ($('#dlg-info').open) openSongInfo();
  } catch (e) {
    toast('上传失败：' + e.message, { error: true });
  }
}

export function initLibrary() {
  initMusicdl();
  document.addEventListener('click', event => {
    for (const row of $$('.lib-item.expanded')) {
      if (!row.contains(event.target)) row.classList.remove('expanded');
    }
  }, true);
  $('#lib-filter').addEventListener('input', renderLibrary);
  $('#lib-lang').addEventListener('change', renderLibrary);
  $('#pl-sort').addEventListener('change', async (e) => {
    const playlist = getActivePlaylist(state.settings);
    const mode = e.target.value;
    try {
      if (mode === 'reading') readingFailed = false;
      if (playlist) {
        await setPlaylistSort(playlist.id, mode);
      } else {
        await api.saveSettings({ librarySort: mode });
        state.settings.librarySort = mode;
        renderLibrary();
      }
      $('#lib-list').scrollTop = 0;
    } catch (err) {
      toast('排序设置失败：' + err.message, { error: true });
      renderLibrary();
    }
  });
  $('#pl-deduplicate').addEventListener('click', async () => {
    const playlist = getActivePlaylist(state.settings);
    if (!playlist || !confirm(`清除「${playlist.name}」中的重复曲目？仅移除歌单引用，不删除曲库歌曲。`)) return;
    try {
      const count = await removePlaylistDuplicates(playlist.id);
      toast(count ? `已移除 ${count} 首重复曲目` : '没有发现重复曲目');
    } catch (err) { toast('清除重复失败：' + err.message, { error: true }); }
  });

  $('#imp-files').addEventListener('change', e => { const fs = [...e.target.files]; e.target.value = ''; if (fs.length) addFiles(fs); });
  ['#imp-title', '#imp-artist', '#imp-lrc'].forEach(id => $(id).addEventListener('input', () => { $(id).dataset.touched = '1'; }));
  $('#imp-submit').addEventListener('click', submitImport);
  $('#imp-cancel').addEventListener('click', () => $('#dlg-import').close());
  const drop = $('#imp-drop');
  drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', e => {
    e.preventDefault();
    drop.classList.remove('over');
    addFiles(e.dataTransfer.files);
  });

  // 拖文件到页面任意位置：打开导入框
  window.addEventListener('dragover', e => { if ([...e.dataTransfer.types].includes('Files')) e.preventDefault(); });
  window.addEventListener('drop', e => {
    if (e.target.closest?.('#imp-drop')) return;
    if (!e.dataTransfer.files.length) return;
    e.preventDefault();
    if ($('#dlg-import').open) addFiles(e.dataTransfer.files);
    else openImport([...e.dataTransfer.files]);
  });

  $('#si-save').addEventListener('click', async () => {
    const patch = { title: $('#si-title').value.trim(), artist: $('#si-artist').value.trim(), album: $('#si-album').value.trim() };
    try {
      const owner = state.song;
      const song = await api.patchSong(owner.id, patch);
      if (state.song !== owner) return;
      Object.assign(state.song, { title: song.title, artist: song.artist, album: song.album });
      updateSongHeader();
      refreshLibrary();
      $('#dlg-info').close();
    } catch (e) { toast('保存失败：' + e.message, { error: true }); }
  });
  $('#si-audio-file').addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; replaceAudio(f); });
  $('#si-remove-audio').addEventListener('click', async () => {
    if (!confirm('删除这首歌的音频文件？歌词与修改会保留。')) return;
    const owner = state.song;
    const song = await api.deleteAudio(owner.id);
    if (state.song !== owner) return;
    state.song.audio = song.audio;
    loadSongAudio(state.song);
    refreshLibrary();
    openSongInfo();
  });
  $('#si-delete').addEventListener('click', async () => {
    const s = state.song;
    if (!confirm(`从曲库删除「${s.title}」？音频、歌词和全部修改记录都会被删除，无法恢复。`)) return;
    await api.deleteSong(s.id);
    $('#dlg-info').close();
    state.song = null;
    try { localStorage.removeItem('jls-last-song'); } catch {}
    bus.emit('song:closed');
    refreshLibrary();
  });
  $('#si-cancel').addEventListener('click', () => $('#dlg-info').close());
  bus.on('song:opened', refreshLibrary);
  bus.on('covers:changed', () => { updateSongHeader(); renderLibrary(); });
  window.addEventListener('online', () => { updateSongHeader(); renderLibrary(); });
  // 其它设备可能改了曲库（新增 / 排序）：回到本页面时刷新
  let lastRefresh = Date.now();
  const maybeRefresh = () => {
    if (document.visibilityState !== 'visible' || Date.now() - lastRefresh < 5000 || drag) return;
    lastRefresh = Date.now();
    refreshLibrary({ background: true });
  };
  window.addEventListener('focus', maybeRefresh);
  document.addEventListener('visibilitychange', maybeRefresh);
  setInterval(maybeRefresh, 30000);
  bus.on('library:refresh', refreshLibrary);
  bus.on('musicdl:changed', ({ songId }) => {
    const song = state.songs.find(s => s.id === songId);
    if (!song) return;
    for (const row of $$('#lib-list .lib-item')) {
      if (row.dataset.id === songId) row.querySelector('.lib-badges').innerHTML = songBadges(song).join('');
    }
  });
  bus.on('audio:replace', replaceAudio);
  const pending = new Set();
  bus.on('cache:progress', ({ songId, loaded, total }) => {
    const start = !downloads.has(songId);
    downloads.set(songId, { loaded, total });
    if (start) {
      updateCacheRow(songId);
      renderCacheSummary();
    } else if (!pending.has(songId)) {
      pending.add(songId);
      requestAnimationFrame(() => {
        pending.delete(songId);
        if (downloads.has(songId)) updateCacheRow(songId);
      });
    }
  });
  const finish = songId => {
    downloads.delete(songId);
    updateCacheRow(songId);
    renderCacheSummary();
  };
  bus.on('cache:changed', ({ songId, size }) => {
    if (size) cacheIdx.set(songId, { songId, size });
    else cacheIdx.delete(songId);
    finish(songId);
  });
  bus.on('cache:error', ({ songId, error }) => {
    finish(songId);
    toast('音频下载失败：' + (error?.message || error), { error: true });
  });
  bus.on('auth:changed', () => {
    for (const id of downloads.keys()) finish(id);
  });
  let showingAudio=cloudAudioReady();
  const updateBadges=()=>{
    const enabled=cloudAudioReady();
    if(showingAudio===enabled) return;
    showingAudio=enabled;
    refreshLibrary().catch(()=>{});
  };
  bus.on('cloud:status', updateBadges);
  bus.on('auth:changed', updateBadges);
  $('#lib-download-all')?.addEventListener('click', (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    cacheAllAudio()
      .then((n) => { if (n) toast(`已下载 ${n} 个音频到本设备`); })
      .catch((e) => toast('全部下载失败：' + (e?.message || e), { error: true }))
      .finally(() => { button.disabled = false; });
  });
}
