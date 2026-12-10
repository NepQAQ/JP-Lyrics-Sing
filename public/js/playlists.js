// 网易云歌单：左侧歌单条 + 导入对话框 + 批量全量导入队列。
//
// 设计要点：
//   1. 歌单只存「元数据 + 导入进度」到 configJson.playlists，歌曲本体由 api.importSong() 落 IndexedDB。
//   2. 批量导入只走 api.online.neteaseSongPayload() + api.importSong()，
//      绝不调用 openSong() / autoEnrich() / confirm()，千首导入不会弹窗、不会触发注音与翻译请求。
//   3. 单并发 + 每首间隔 + 指数退避；进度持久化，刷新页面后从 pending/failed 续跑。
//   4. 导入期间通过 cloud.beginBulkImport() 挂起自动推送，结束后一次性冲刷。
import { $, $$, h, escapeHTML, toast, bus, sleep } from './util.js';
import { state } from './state.js';
import { api } from './api.js';
import { beginBulkImport, endBulkImport } from './cloud.js';
import {
  PLAYLIST_LIMITS, parsePlaylistInput, visiblePlaylists, getActivePlaylist,
  makePlaylistFromDetail, applyTrackMeta, missingMetaIds, playlistImportStats,
  updatePlaylistTrack, buildImportPlan, classifyImportError, backoffDelay,
  withImportState, compactPlaylistsForStorage, totalPlaylistTracks,
  createLocalPlaylist, addSongToPlaylist, addTrackToPlaylist, trackMatchesSong, removePlaylistTrack,
  reorderPlaylistTracks, deduplicatePlaylist,
} from './playlist-core.js';

const { delayMs, maxRetries, trackBatch, maxTotalTracks } = PLAYLIST_LIMITS;

let docs = [];                 // 内存中的完整歌单文档（可能与落盘的 slim 版本不同）
let running = false;
let paused = false;
let cancelled = false;
let currentPlaylistId = '';
let resumeResolve = null;
let persistTimer = null;
let refreshCount = 0;

const str = (v) => String(v ?? '');

// ---------------------------------------------------------------- 持久化

function syncFromSettings() {
  docs = (Array.isArray(state.settings.playlists) ? state.settings.playlists : [])
    .map((d) => ({ ...d }));
}

function commitDoc(next, { refresh = true } = {}) {
  docs = docs.map((d) => (d.id === next.id ? next : d));
  state.settings.playlists = docs;
  renderProgress();
  if (refresh && ++refreshCount % 8 === 0) bus.emit('library:refresh');
  schedulePersist();
}

function schedulePersist() {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    void persistNow().catch((e) => toast('歌单进度保存失败：' + str(e?.message || e), { error: true }));
  }, 1200);
}

async function persistNow() {
  if (persistTimer) { clearTimeout(persistTimer); persistTimer = null; }
  // 落盘时做体积保护；内存里的 docs 保持完整元数据，UI 不受影响
  const compacted = compactPlaylistsForStorage(docs);
  await api.saveSettings({ playlists: compacted });
}

async function setActivePlaylist(id) {
  try {
    await api.saveSettings({ activePlaylistId: id });
  } catch (e) {
    toast('切换歌单失败：' + str(e?.message || e), { error: true });
    throw e;
  }
  state.settings.activePlaylistId = id;
  renderPlaylistBar();
  renderProgress();
  bus.emit('library:refresh');
  const doc = docs.find((d) => d.id === str(id));
  if (!doc) return;
  if (doc.slim || missingMetaIds(doc).length) void ensureMeta(doc);
  const st = playlistImportStats(doc);
  if (st.pending && !running) {
    toast(`「${doc.name}」还有 ${st.pending} 首未导入，可在「＋ 歌单 → 管理」里开始批量导入`);
  }
}

// ---------------------------------------------------------------- 歌单条 / 进度条

export function renderPlaylistBar() {
  const bar = $('#playlist-bar');
  if (!bar) return;
  const activeId = str(state.settings.activePlaylistId);
  const all = h('button', {
    type: 'button', class: `pl-chip${activeId ? '' : ' active'}`, text: '曲库',
    title: '显示全部曲库',
    onclick: () => { void setActivePlaylist('').catch(() => {}); },
  });
  const chips = visiblePlaylists(docs).map((p) => {
    const st = playlistImportStats(p);
    const chip = h('button', {
      type: 'button',
      class: `pl-chip${activeId === str(p.id) ? ' active' : ''}`,
      title: `${p.name} · ${p.creator || (p.source === 'local' ? '自建' : '网易云')} · ${st.total} 首 · 已导入 ${st.imported}`,
      html: `<span class="pl-chip-name">${escapeHTML(p.name)}</span><span class="pl-chip-count">${st.total}</span>`,
      onclick: () => { void setActivePlaylist(str(p.id)).catch(() => {}); },
      oncontextmenu: (e) => { e.preventDefault(); openPlaylistDialog('manage'); },
    });
    return chip;
  });
  const add = h('button', {
    type: 'button', class: 'pl-chip pl-chip-add', text: '＋ 歌单',
    title: '新建歌单或导入网易云公开歌单',
    onclick: () => openPlaylistDialog('link'),
  });
  bar.replaceChildren(all, ...chips, add);
}

function renderProgress() {
  const box = $('#playlist-progress');
  if (!box) return;
  const doc = running || paused
    ? docs.find((d) => d.id === currentPlaylistId)
    : (getActivePlaylist(state.settings) || null);
  const st = doc ? playlistImportStats(doc) : null;
  const show = Boolean(doc && (running || paused || (st && st.pending + st.failed > 0 && st.total > 0)));
  box.hidden = !show;
  if (!doc || !st) return;
  const pct = st.total ? Math.round((st.done / st.total) * 100) : 0;
  const stateLabel = cancelled ? '已停止' : paused ? '已暂停' : running ? '导入中'
    : (st.pending || st.failed) ? '待导入' : '导入完成';
  const text = `${stateLabel} · ${escapeHTML(doc.name)} ${st.done}/${st.total}` +
    (st.failed ? ` · 失败 ${st.failed}` : '') + (st.noLyric ? ` · 无歌词 ${st.noLyric}` : '');
  const label = $('#pl-progress-text');
  if (label) label.innerHTML = text;
  const fill = $('#pl-progress-fill');
  if (fill) fill.style.width = `${pct}%`;
  const pauseBtn = $('#pl-pause');
  if (pauseBtn) {
    pauseBtn.hidden = !running;
    pauseBtn.textContent = paused ? '继续' : '暂停';
  }
  const cancelBtn = $('#pl-cancel');
  if (cancelBtn) cancelBtn.hidden = !running;
  const startBtn = $('#pl-start');
  if (startBtn) {
    startBtn.hidden = running || !st || (st.pending === 0 && st.failed === 0);
    startBtn.textContent = st?.failed ? '重试失败项' : '开始导入';
    startBtn.dataset.playlistId = doc?.id || '';
  }
}

// ---------------------------------------------------------------- 元数据补齐

/** 歌单详情最多给 1000 首元数据，其余只有 id；按 100 个一批从 /api/playlist/tracks 补齐。 */
async function ensureMeta(doc) {
  const ids = missingMetaIds(doc);
  if (!ids.length) return;
  for (let i = 0; i < ids.length; i += trackBatch) {
    if (cancelled) return;
    await waitWhilePaused();
    const batch = ids.slice(i, i + trackBatch);
    try {
      const res = await api.online.playlistTracks(batch);
      const cur = docs.find((d) => d.id === doc.id);
      if (!cur) return;
      commitDoc(applyTrackMeta(cur, res?.tracks || []), { refresh: false });
    } catch (e) {
      toast('补齐歌单元数据失败：' + str(e?.message || e), { error: true });
      return;
    }
    await sleep(300);
  }
  bus.emit('library:refresh');
}

// ---------------------------------------------------------------- 批量导入队列

function waitWhilePaused() {
  if (!paused) return Promise.resolve();
  return new Promise((resolve) => { resumeResolve = resolve; });
}

function setPaused(value) {
  paused = Boolean(value);
  if (!paused && resumeResolve) {
    const resolve = resumeResolve;
    resumeResolve = null;
    resolve();
  }
  renderProgress();
}

function stopQueue() {
  cancelled = true;
  setPaused(false);
  if (resumeResolve) { const r = resumeResolve; resumeResolve = null; r(); }
  renderProgress();
}

/** 单首：拉歌词 → 映射 → importSong；失败按 1s/2s/4s 退避，无歌词不重试。 */
async function importOne(track) {
  let attempt = 0;
  for (;;) {
    try {
      const payload = await api.online.neteaseSongPayload({
        id: track.id,
        title: track.title,
        artist: track.artist,
        album: track.album,
        duration: track.duration,
      });
      const res = await api.importSong(payload);
      return { patch: { status: 'imported', localId: res.song.id, error: '', retries: attempt } };
    } catch (e) {
      const message = str(e?.message || e);
      if (classifyImportError(message) === 'no-lyric') {
        return { patch: { status: 'no-lyric', error: '', retries: attempt } };
      }
      if (attempt >= maxRetries) {
        return { patch: { status: 'failed', error: message.slice(0, 140), retries: attempt } };
      }
      attempt += 1;
      await sleep(backoffDelay(attempt));
    }
  }
}

export async function runPlaylistImport(playlistId, { includeFailed = false, singleTrackId = '' } = {}) {
  if (running) { toast('已有歌单正在导入，请先暂停或停止', { error: true }); return; }
  const first = docs.find((d) => d.id === str(playlistId));
  if (!first) return;
  running = true;
  paused = false;
  cancelled = false;
  currentPlaylistId = first.id;
  refreshCount = 0;
  beginBulkImport();
  commitDoc(withImportState(first, 'running'), { refresh: false });
  try {
    await ensureMeta(first);
    const targets = buildImportPlan(docs.find((d) => d.id === first.id), {
      includeFailed, singleTrackId,
    });
    for (const target of targets) {
      if (cancelled) break;
      await waitWhilePaused();
      if (cancelled) break;
      const cur = docs.find((d) => d.id === first.id);
      const track = (cur?.tracks || []).find((t) => str(t.id) === str(target.id));
      if (!track || (track.status === 'imported' && !singleTrackId)) continue;
        const { patch } = await importOne(track);
        const latest = docs.find((d) => d.id === first.id);
        if (latest) commitDoc(updatePlaylistTrack(latest, target.id, patch), { refresh: true });
      await sleep(delayMs);
    }
  } finally {
    const last = docs.find((d) => d.id === currentPlaylistId);
    if (last) {
      commitDoc(withImportState(last, cancelled ? 'paused' : 'done'), { refresh: false });
    }
    running = false;
    cancelled = false;
    currentPlaylistId = '';
    endBulkImport();
    let saved = true;
    try { await persistNow(); } catch (e) {
      saved = false;
      toast('歌单进度保存失败：' + str(e?.message || e), { error: true });
    }
    bus.emit('library:refresh');
    renderPlaylistBar();
    renderProgress();
    renderManage();
    const st = last ? playlistImportStats(last) : null;
    if (saved && st && st.total) {
      toast(`歌单导入完成：成功 ${st.imported}、失败 ${st.failed}、无歌词 ${st.noLyric}`);
    }
  }
}

// ---------------------------------------------------------------- 添加 / 删除 / 管理

function assertEditable() {
  if (running) throw new Error('歌单导入期间请先停止导入，再编辑歌单');
}

async function saveEditedDocs(next) {
  assertEditable();
  if (totalPlaylistTracks(next) > maxTotalTracks) throw new Error(`所有歌单累计不能超过 ${maxTotalTracks} 首`);
  const compacted = compactPlaylistsForStorage(next);
  if (JSON.stringify(compacted).length > PLAYLIST_LIMITS.maxConfigBytes) {
    throw new Error('歌单数据过大，请先移除部分歌单或曲目');
  }
  await api.saveSettings({ playlists: compacted });
  docs = next;
  state.settings.playlists = docs;
  renderPlaylistBar();
  renderManage();
  renderProgress();
  bus.emit('library:refresh');
}

async function editPlaylist(id, edit) {
  assertEditable();
  const doc = docs.find((d) => d.id === str(id) && !d.deleted);
  if (!doc) throw new Error('歌单不存在');
  const next = edit(doc);
  if (next !== doc) await saveEditedDocs(docs.map((d) => d === doc ? next : d));
  return next;
}

export async function setPlaylistSort(id, sortMode) {
  if (!['manual', 'reading', 'added'].includes(sortMode)) throw new Error('无效的排序方式');
  await editPlaylist(id, (doc) => ({ ...doc, sortMode, updatedAt: Math.max(Date.now(), Number(doc.updatedAt) + 1) }));
}

export async function reorderPlaylist(id, indices) {
  await editPlaylist(id, (doc) => reorderPlaylistTracks(doc, indices));
}

export async function removeTrackFromPlaylist(id, index) {
  await editPlaylist(id, (doc) => removePlaylistTrack(doc, index));
}

export async function removePlaylistDuplicates(id) {
  let count = 0;
  await editPlaylist(id, (doc) => {
    const next = deduplicatePlaylist(doc, state.songs);
    count = doc.tracks.length - next.tracks.length;
    return next;
  });
  return count;
}

export function openSongPlaylistPicker(song, track = null) {
  const dlg = $('#dlg-playlist-picker');
  const list = $('#pl-picker-list');
  const playlists = visiblePlaylists(docs);
  $('#pl-picker-title').textContent = `添加「${song?.title || track?.title || '未命名'}」到歌单`;
  list.replaceChildren(...playlists.map((doc) => {
    const exists = (doc.tracks || []).some((item) => song
      ? trackMatchesSong(item, song)
      : str(item.id) === str(track?.id) || Boolean(track?.localId && item.localId === track.localId));
    const checkbox = h('input', { type: 'checkbox', value: doc.id, disabled: exists });
    return h('label', { class: 'pl-picker-option' }, checkbox,
      h('span', { text: `${doc.name}${exists ? '（已在歌单中）' : ''}` }));
  }));
  if (!playlists.length) list.append(h('div', { class: 'muted', text: '还没有歌单，请先在「＋ 歌单」中创建。' }));
  const form = $('#pl-picker-form');
  form.onsubmit = async (e) => {
    e.preventDefault();
    const selected = new Set([...list.querySelectorAll('input:checked')].map((input) => input.value));
    if (!selected.size) { toast('请先选择歌单'); return; }
    try {
      assertEditable();
      await saveEditedDocs(docs.map((doc) => selected.has(str(doc.id))
        ? (song ? addSongToPlaylist(doc, song) : addTrackToPlaylist(doc, track)) : doc));
      dlg.close();
      toast(`已添加到 ${selected.size} 个歌单`);
    } catch (err) { toast('添加失败：' + str(err?.message || err), { error: true }); }
  };
  dlg.showModal();
}

async function upsertPlaylist(detail) {
  assertEditable();
  const existing = docs.find((d) => d.id === str(detail.id));
  const next = makePlaylistFromDetail(detail, existing || null);
  if (!next) throw new Error('歌单 ID 无效');
  const rest = docs.filter((d) => d.id !== next.id);
  if (totalPlaylistTracks([...rest, next]) > maxTotalTracks) {
    throw new Error(`所有歌单累计曲目超过 ${maxTotalTracks} 首上限，请先删除部分歌单`);
  }
  await saveEditedDocs([...rest, next]);
  await setActivePlaylist(next.id);
  renderPlaylistBar();
  renderManage();
  bus.emit('library:refresh');
  return next;
}

async function deletePlaylist(id) {
  const doc = docs.find((d) => d.id === str(id));
  if (!doc) return;
  if (!confirm(`从歌单列表移除「${doc.name}」？\n（已导入曲库的歌曲不会被删除）`)) return;
  // 保留墓碑，保证其它设备上的同一歌单也会被移除
  await saveEditedDocs(docs.map((d) => (d.id === doc.id ? { ...d, deleted: true, updatedAt: Math.max(Date.now(), Number(d.updatedAt) + 1) } : d)));
  if (str(state.settings.activePlaylistId) === doc.id) {
    await setActivePlaylist('');
  }
  renderPlaylistBar();
  renderManage();
  bus.emit('library:refresh');
  toast('已移除歌单');
}

function managementRow(doc) {
  const st = playlistImportStats(doc);
  const buttons = h('div', { class: 'pl-row-actions' });
  const addBtn = (label, cls, onclick, disabled = false) => {
    const b = h('button', { type: 'button', class: `btn small ${cls}`, text: label });
    b.disabled = disabled;
    b.addEventListener('click', onclick);
    buttons.append(b);
  };
  if (doc.source === 'netease' || st.pending || st.failed) {
    addBtn(st.pending ? '开始导入' : '续跑未导入', 'primary',
    () => void runPlaylistImport(doc.id), running || !st.pending);
    addBtn(`重试失败 (${st.failed})`, '',
    () => void runPlaylistImport(doc.id, { includeFailed: true }), running || !st.failed);
  }
  if (doc.source === 'netease') {
    addBtn('重新读取', 'ghost', async () => {
      try {
        const detail = await api.online.playlist(doc.id);
        await upsertPlaylist(detail);
        toast('已重新读取歌单曲目');
      } catch (e) { toast('重新读取失败：' + str(e?.message || e), { error: true }); }
    }, running);
  }
  addBtn('重命名', 'ghost', async () => {
    const name = prompt('歌单名称', doc.name);
    if (name === null) return;
    if (!name.trim()) { toast('歌单名称不能为空', { error: true }); return; }
    try {
      await editPlaylist(doc.id, (current) => ({ ...current, name: name.trim(), customName: true, updatedAt: Math.max(Date.now(), Number(current.updatedAt) + 1) }));
      toast('歌单已重命名');
    } catch (e) { toast('重命名失败：' + str(e?.message || e), { error: true }); }
  }, running);
  addBtn('移除', 'ghost', () => { void deletePlaylist(doc.id).catch((e) => toast('移除失败：' + str(e?.message || e), { error: true })); }, running);
  return h('div', {
    class: 'pl-row',
    html: `<div class="pl-row-main">
             <div class="pl-row-title">${escapeHTML(doc.name)} <span class="muted small">${escapeHTML(doc.creator || '')}</span></div>
             <div class="pl-row-meta muted small">${st.total} 首 · 已导入 ${st.imported} · 待导入 ${st.pending} · 失败 ${st.failed} · 无歌词 ${st.noLyric}${doc.slim ? ' · 元数据已压缩' : ''}</div>
           </div>`,
  }, buttons);
}

export function renderManage() {
  const box = $('#pl-manage-list');
  if (!box) return;
  const list = visiblePlaylists(docs);
  if (!list.length) {
    box.replaceChildren(h('div', { class: 'muted pad', text: '还没有歌单。可新建歌单，或添加网易云公开歌单。' }));
    return;
  }
  box.replaceChildren(...list.map(managementRow));
}

// ---------------------------------------------------------------- 导入对话框

export function openPlaylistDialog(tab = 'link') {
  const dlg = $('#dlg-playlist');
  if (!dlg) return;
  if (!dlg.open) dlg.showModal();
  switchTab(tab);
  renderManage();
  if (tab === 'link') $('#pl-link-input')?.focus();
  if (tab === 'search') $('#pl-q')?.focus();
}

function switchTab(tab) {
  $$('#dlg-playlist .pl-tab').forEach((t) => t.classList.toggle('active', t.dataset.plTab === tab));
  $$('#dlg-playlist .pl-pane').forEach((p) => { p.hidden = p.dataset.plPane !== tab; });
}

async function addByLink() {
  const input = $('#pl-link-input');
  const status = $('#pl-link-status');
  const btn = $('#pl-link-submit');
  const parsed = parsePlaylistInput(input.value);
  if (!parsed) {
    status.textContent = '无法识别：请粘贴网易云歌单分享链接、带 id= 的地址，或直接填纯数字歌单 ID。';
    status.classList.add('error');
    return;
  }
  btn.disabled = true;
  status.classList.remove('error');
  status.textContent = `正在读取歌单 ${parsed.id}…`;
  try {
    const detail = await api.online.playlist(parsed.id);
    const doc = await upsertPlaylist(detail);
    $('#dlg-playlist').close();
    input.value = '';
    status.textContent = '';
    toast(`已添加「${doc.name}」：${doc.tracks.length} 首。点进度条旁的「开始导入」或管理面板批量拉取歌词。`);
  } catch (e) {
    status.textContent = '读取失败：' + str(e?.message || e) + '（只支持公开歌单）';
    status.classList.add('error');
  } finally {
    btn.disabled = false;
  }
}

async function doPlaylistSearch() {
  const q = $('#pl-q').value.trim();
  const box = $('#pl-results');
  if (!q) return;
  box.replaceChildren(h('div', { class: 'muted pad', text: '正在搜索公开歌单…' }));
  try {
    const data = await api.online.playlistSearch(q, 12);
    const results = Array.isArray(data?.results) ? data.results : [];
    if (!results.length) {
      box.replaceChildren(h('div', { class: 'muted pad', text: '没有找到歌单，换个关键词试试' }));
      return;
    }
    box.replaceChildren(...results.map((p) => {
      const item = h('button', {
        type: 'button', class: 'pl-result',
        html: `${p.cover ? `<img class="pl-cover" src="${escapeHTML(p.cover)}" alt="" loading="lazy" />` : '<span class="pl-cover pl-cover-empty">♪</span>'}
               <span class="pl-result-main"><span class="pl-result-title">${escapeHTML(p.name)}</span>
               <span class="pl-result-meta muted small">${escapeHTML(p.creator || '')} · ${p.trackCount || 0} 首</span></span>
               <span class="badge">导入</span>`,
      });
      item.addEventListener('click', async () => {
        if (item.disabled) return;
        item.disabled = true;
        item.classList.add('loading');
        try {
          const detail = await api.online.playlist(p.id);
          const doc = await upsertPlaylist(detail);
          $('#dlg-playlist').close();
          toast(`已添加「${doc.name}」：${doc.tracks.length} 首`);
        } catch (e) {
          toast('歌单读取失败：' + str(e?.message || e), { error: true });
        } finally {
          item.disabled = false;
          item.classList.remove('loading');
        }
      });
      return item;
    }));
  } catch (e) {
    box.replaceChildren(h('div', { class: 'error pad', text: '歌单搜索失败：' + str(e?.message || e) }));
  }
}

// ---------------------------------------------------------------- 接线

export function initPlaylists() {
  syncFromSettings();
  renderPlaylistBar();
  renderProgress();

  $$('#dlg-playlist .pl-tab').forEach((t) => {
    t.addEventListener('click', () => switchTab(t.dataset.plTab || 'link'));
  });
  $('#pl-close').addEventListener('click', () => $('#dlg-playlist').close());
  $('#pl-link-form').addEventListener('submit', (e) => { e.preventDefault(); void addByLink(); });
  $('#pl-search-form').addEventListener('submit', (e) => { e.preventDefault(); void doPlaylistSearch(); });
  $('#pl-create-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      assertEditable();
      const doc = createLocalPlaylist($('#pl-create-name').value, `local:${crypto.randomUUID()}`);
      await saveEditedDocs([...docs, doc]);
      await setActivePlaylist(doc.id);
      $('#pl-create-name').value = '';
      $('#dlg-playlist').close();
      toast(`已创建「${doc.name}」`);
    } catch (err) { toast('创建歌单失败：' + str(err?.message || err), { error: true }); }
  });
  $('#pl-pause').addEventListener('click', () => setPaused(!paused));
  $('#pl-cancel').addEventListener('click', stopQueue);
  $('#pl-start').addEventListener('click', (e) => {
    const id = e.currentTarget.dataset.playlistId;
    if (id) void runPlaylistImport(id, { includeFailed: true });
  });

  bus.on('playlist:open', (tab) => openPlaylistDialog(str(tab) || 'link'));
  bus.on('playlist:import-track', ({ playlistId, trackId } = {}) => {
    void runPlaylistImport(str(playlistId), { singleTrackId: str(trackId), includeFailed: true });
  });
  bus.on('cloud:config-applied', ({ config } = {}) => {
    // 直接用事件里的配置，不依赖监听器注册顺序（main.js 的 Object.assign 可能更晚执行）
    if (running) return;
    if (config && Array.isArray(config.playlists)) {
      docs = config.playlists.map((d) => ({ ...d }));
      state.settings.playlists = docs;
    } else {
      syncFromSettings();
    }
    renderPlaylistBar();
    renderProgress();
    renderManage();
    bus.emit('library:refresh');
  });
}
