// 播放控制：本地音频 / 计时器两种音源、全局倍速、歌词同步高亮、逐字 KTV 进度、单句播放/循环、打轴。
import { $, $$, fmtTime, toast, bus, setStatus } from './util.js';
import { state } from './state.js';
import { api } from './api.js';
import { usesPrivate, privateUrl } from './musicdl-cache.js';
import { renderLineContent } from './render.js';
import { isWordMarks } from './english.js';
import { readingPosition } from './romaji-rhythm.js';
import { lineStart, segmentRange, rangeForLines, karaokeProgress, weightedChars, findActiveLineIdx, LINE_PREROLL } from './timing.js';
import { selection } from './selection.js';

export const RATES = [0.5, 0.6, 0.75, 0.85, 1, 1.25, 1.5];
const audio = () => $('#audio');

export const player = {
  mode: 'audio',          // audio | timer
  rate: 1,
  timerRunning: false,
  timerBase: 0,           // 计时器：暂停时累计的歌词时间
  timerStartedAt: 0,      // performance.now()
  timerDuration: null,
  segment: null,          // {lineId, lineIds, start, end, loop}（单句时 lineIds 长度 1）
  hasAudio: false,
};

// ------------------------------------------------------------ 时间
const offset = () => Number(state.song?.offset) || 0;

/** 当前「歌词时间」（秒）：音频时间 − 偏移 */
export function lyricTime() {
  if (player.mode === 'timer') {
    if (!player.timerRunning) return player.timerBase;
    return player.timerBase + (performance.now() - player.timerStartedAt) / 1000 * player.rate;
  }
  return (audio().currentTime || 0) - offset();
}

export function seekLyric(t) {
  t = Math.max(0, t);
  if (player.mode === 'timer') {
    player.timerBase = t;
    if (player.timerRunning) player.timerStartedAt = performance.now();
  } else if (player.hasAudio) {
    audio().currentTime = Math.max(0, t + offset());
  }
  syncHighlight(true);
  updateTimeUI();
}

export function isPlaying() {
  return player.mode === 'timer' ? player.timerRunning : (player.hasAudio && !audio().paused && !audio().ended);
}

export function play() {
  stopLinePreview();
  if (player.mode === 'timer') {
    if (!state.song) return toast('请先打开一首歌');
    if (timerEnd() && player.timerBase >= timerEnd()) player.timerBase = 0;
    if (!player.timerRunning) {
      player.timerRunning = true;
      player.timerStartedAt = performance.now();
    }
    startLoop();
  } else if (player.hasAudio) {
    audio().play().catch(e => toast('播放失败：' + e.message, { error: true }));
  } else {
    toast('这首歌还没有音频：可上传音频，或切换到「计时」音源配合外部播放器');
    return;
  }
  updatePlayUI();
}

export function pause() {
  if (player.mode === 'timer') {
    if (player.timerRunning) {
      player.timerBase = lyricTime();
      player.timerRunning = false;
    }
  } else {
    audio().pause();
  }
  updatePlayUI();
}

export const togglePlay = () => (isPlaying() ? pause() : play());

// ------------------------------------------------------------ 倍速
export function setRate(rate, { save = true } = {}) {
  rate = Math.min(2, Math.max(0.25, Number(rate) || 1));
  if (player.mode === 'timer' && player.timerRunning) {
    player.timerBase = lyricTime();
    player.timerStartedAt = performance.now();
  }
  player.rate = rate;
  if (previewAudio) previewAudio.playbackRate = rate;
  const a = audio();
  a.playbackRate = rate;
  a.defaultPlaybackRate = rate;
  a.preservesPitch = state.settings.preservePitch !== false;
  $$('[data-rate]').forEach(b => b.classList.toggle('active', Number(b.dataset.rate) === rate));
  const sel = $('#rate-select');
  if (sel) sel.value = String(rate);
  $('#rate-label').textContent = `${rate}×`;
  if (save) bus.emit('settings:patch', { playbackRate: rate });
}

export function stepRate(dir) {
  const i = RATES.findIndex(r => r >= player.rate - 1e-6);
  const next = RATES[Math.min(RATES.length - 1, Math.max(0, (i < 0 ? RATES.length - 1 : i) + dir))];
  setRate(next);
  toast(`播放速度 ${next}×`, { ms: 900 });
}

// ------------------------------------------------------------ 音量
/** 把 volume/muted 设置同步到 <audio> 与音量控件（集中调用点：init / src 变更 / 设置变化） */
export function applyVolume() {
  const s = state.settings || {};
  const muted = s.muted === true;
  const vol = Math.max(0, Math.min(1, Number(s.volume ?? 1)));
  audio().volume = muted ? 0 : vol;
  if (previewAudio) previewAudio.volume = muted ? 0 : vol;
  const slider = $('#volume');
  if (slider) {
    slider.value = String(vol);
    slider.style?.setProperty('--progress', vol*100 + '%');
    slider.disabled = player.mode === 'timer';
    slider.title = player.mode === 'timer' ? '计时模式下音量由外部播放器控制' : '音量（- / = 调节，Ctrl+↑/↓ 微调）';
  }
  const btn = $('#btn-mute');
  if (btn) {
    btn.classList.toggle('muted', muted);
    btn.setAttribute('aria-pressed', muted ? 'true' : 'false');
    btn.title = muted ? '取消静音' : '静音';
  }
}

/** 设置音量（0~1）。save=false 仅即时生效不持久化 */
export function setVolume(v, { save = true } = {}) {
  v = Math.max(0, Math.min(1, Number(v) || 0));
  const patch = { volume: v };
  if (v > 0) patch.muted = false;
  if (save) bus.emit('settings:patch', patch);
  else Object.assign(state.settings, patch);
  applyVolume();
}

/** 静音切换：volume 字段保持原值，取消静音后恢复 */
export function toggleMute() {
  bus.emit('settings:patch', { muted: !(state.settings?.muted === true) });
  applyVolume();
}

/** 快捷键步进音量（±0.05），从静音恢复 */
export function stepVolume(d) {
  const s = state.settings || {};
  const cur = s.muted === true ? 0 : Math.max(0, Math.min(1, Number(s.volume ?? 1)));
  const next = Math.round(Math.max(0, Math.min(1, cur + d)) * 100) / 100;
  setVolume(next);
  toast(s.muted === true && d > 0 ? `取消静音，音量 ${Math.round(next * 100)}%` : `音量 ${Math.round(next * 100)}%`, { ms: 900 });
}

// ------------------------------------------------------------ 音源
let audioLoadToken = 0;
export function loadSongAudio(song) {
  stopLinePreview();
  const a = audio();
  const token = ++audioLoadToken;
  clearSegment();
  pause();
  a.removeAttribute('src');
  a.load();
  if (usesPrivate(song) || song?.audio) {
    // 音频以 Blob 存于 IndexedDB，object URL 异步生成；期间先进入音频模式
    player.hasAudio = true;
    setMode('audio');
    playbackUrl(song).then((url) => {
      if (token !== audioLoadToken) return; // 已切换到其他歌曲
      a.src = url;
      a.load();
      a.playbackRate = player.rate;
      updateTimeUI();
      updatePlayUI();
    }).catch(() => {
      if (token !== audioLoadToken) return;
      player.hasAudio = false;
      setMode(song?.lines?.length ? 'timer' : 'audio', { quiet: true });
      updateTimeUI();
      updatePlayUI();
    });
    applyVolume(); // src 变更后部分浏览器会重置音量
  } else {
    player.hasAudio = false;
    setMode(song?.lines?.length ? 'timer' : 'audio', { quiet: true });
  }
  player.timerBase = 0;
  player.timerRunning = false;
  player.timerDuration = null;
  syncHighlight();
  a.playbackRate = player.rate;
  updateTimeUI();
  updatePlayUI();
}

async function playbackUrl(song) {
  if (usesPrivate(song)) return privateUrl(song.id);
  if (!song.audio) throw new Error('这首歌没有音频，请先上传或下载音频');
  return api.audioUrl(song.id, String(song.audio.size || '') + (song.updatedAt || ''));
}

export function setMode(mode, { quiet = false } = {}) {
  if (mode === 'audio' && !player.hasAudio && !quiet) {
    toast('当前歌曲没有音频，请先上传音频');
    mode = 'timer';
  }
  const change = player.mode !== mode;
  const position = change ? Math.max(0, lyricTime()) : 0;
  if (change) pause();
  player.mode = mode;
  if (mode === 'audio') player.timerDuration = null;
  if (change) {
    clearSegment();
    if (mode === 'timer') player.timerBase = position;
    else if (player.hasAudio && audio().getAttribute('src')) audio().currentTime = Math.max(0, position + offset());
    syncHighlight(true);
  }
  document.body.dataset.source = mode;
  $$('button[data-source]').forEach(b => b.classList.toggle('active', b.dataset.source === mode));
  applyVolume(); // 计时模式下音量滑杆置灰
  updateTimeUI();
  updatePlayUI();
}

// ------------------------------------------------------------ 高亮同步 & KTV
let rafId = null;
let lastCenterAt = 0;

function startLoop() {
  if (rafId) return;
  const tick = () => {
    rafId = null;
    syncHighlight();
    checkSegment();
    updateTimeUI();
    if (player.mode === 'timer' && !player.segment && timerEnd() > 0 && lyricTime() >= timerEnd()) {
      pause();
      seekLyric(timerEnd());
    }
    if (isPlaying()) rafId = requestAnimationFrame(tick);
  };
  rafId = requestAnimationFrame(tick);
}

export function syncHighlight(forceCenter = false) {
  const lines = state.song?.lines;
  if (!lines?.length) return;
  const t = lyricTime();
  const idx = findActiveLineIdx(lines, t);
  if (idx !== state.activeIdx) {
    const prev = lines[state.activeIdx];
    if (prev?._el) {
      prev._el.classList.remove('active');
      clearKaraoke(prev);
    }
    state.activeIdx = idx;
    const cur = lines[idx];
    if (cur?._el) {
      cur._el.classList.add('active');
      if (shouldCenter() || forceCenter) centerLine(cur._el);
    }
    bus.emit('line:active', idx);
  } else if (idx >= 0 && shouldCenter() && performance.now() - lastCenterAt > 1500) {
    centerLine(lines[idx]._el, 'smooth', true);
  }
  if (idx >= 0) updateKaraoke(lines[idx], t);
}

function shouldCenter() {
  return state.settings.viewMode !== 'read' && isPlaying() && !state.editing && !userScrolling;
}

let userScrolling = false;
let userScrollTimer = null;
export function noteUserScroll() {
  userScrolling = true;
  clearTimeout(userScrollTimer);
  userScrollTimer = setTimeout(() => { userScrolling = false; }, 2500);
}

export function centerLine(el, behavior = 'smooth', onlyIfFar = false) {
  if (!el) return;
  lastCenterAt = performance.now();
  const view = $('#lyrics');
  const rect = el.getBoundingClientRect();
  const vr = view.getBoundingClientRect();
  const target = vr.height * 0.45;
  const delta = rect.top - vr.top - target + rect.height / 2;
  if (onlyIfFar && Math.abs(delta) < vr.height * 0.18) return;
  view.scrollTo({ top: Math.max(0, view.scrollTop + delta), behavior });
}

function buildKaraoke(container, skipSelector) {
  if (container._karaoke) return container._karaoke;
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node.nodeValue) return NodeFilter.FILTER_REJECT;
      if (node.parentElement?.closest(skipSelector)) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  const nodes = [];
  let n;
  while ((n = walker.nextNode())) nodes.push(n);
  const chars = [];
  const stops = [];
  for (const tn of nodes) {
    const progress = Number(tn.parentElement.dataset.roProgress);
    if (progress > 0 && progress < 1 && progress > (stops.at(-1)?.progress || 0)) {
      stops.push({ progress, end: chars.length, next: chars.length + tn.nodeValue.length });
    }
    const frag = document.createDocumentFragment();
    for (const ch of tn.nodeValue) {
      const span = document.createElement('span');
      span.className = 'kc';
      span.textContent = ch;
      frag.append(span);
      chars.push(span);
    }
    tn.parentNode.replaceChild(frag, tn);
  }
  container._karaoke = { chars, stops, sung: 0 };
  return container._karaoke;
}

function applySung(k, n) {
  const target = Math.max(0, Math.min(k.chars.length, Math.floor(n)));
  if (target === k.sung) return;
  const lo = Math.min(k.sung, target), hi = Math.max(k.sung, target);
  for (let i = lo; i < hi; i++) k.chars[i].classList.toggle('sung', i < target);
  k.sung = target;
}

function updateKaraoke(line, t) {
  if (!line._el || state.settings.viewMode === 'read' && !isPlaying()) return;
  const jp = line._el.querySelector('.jp');
  const en = isWordMarks();
  const lines = state.song.lines;
  const kj = buildKaraoke(jp, 'rt, .w-ro, .en-note, .liaison-arc, .en-brk');
  const { p, weighted, active, wholeLine = false } = karaokeProgress(lines, state.activeIdx, t);
  line._el.classList.toggle('whole-line', wholeLine);
  // 无逐字时间轴时按音拍加权（汉字按读音拍数），有逐字时间轴时按字；英语按字符均匀推进
  const pos = (!en && weighted) ? weightedChars(line, p, kj.chars.length) : p * kj.chars.length;
  applySung(kj, pos);
  // 指向正在唱的词。停顿时只保留已唱颜色，不提前标出下一个词。
  const word = active ? kj.chars[Math.floor(pos + 1e-8)]?.closest('.w:not(.w-p)') : null;
  if (word !== kj.word) {
    kj.word?.classList.remove('singing');
    word?.classList.add('singing');
    kj.word = word;
  }
  const ro = line._el.querySelector('.ro');
  if (ro && ro.textContent.trim()) {
    const kr = buildKaraoke(ro, '.ro-brk, .ro-link, .liaison-arc');
    applySung(kr, readingPosition(p, kr.chars.length, kr.stops));
  }
}

function clearKaraoke(line) {
  const jp = line._el?.querySelector('.jp');
  const ro = line._el?.querySelector('.ro');
  if (jp?._karaoke || ro?._karaoke) renderLineContent(line);
}

// ------------------------------------------------------------ 单句 / 选区播放
export function lineRange(line) {
  const lines = state.song.lines;
  return segmentRange(lines, lines.indexOf(line));
}

/** segment.lineIds（旧数据 / 手写兜底：单句 shape 无 lineIds 字段时视为 [lineId]） */
function segmentLineIds(seg) {
  if (Array.isArray(seg?.lineIds) && seg.lineIds.length) return seg.lineIds;
  return seg?.lineId ? [seg.lineId] : [];
}

/** 播放多句区间（歌词行 id 列表，顺序无关，按歌曲行序取范围）；loop=true 时循环 */
export function playLines(lineIds, { loop = false } = {}) {
  const all = state.song?.lines || [];
  const lines = (lineIds || [])
    .map((id) => all.find((l) => l.id === id))
    .filter(Boolean)
    .sort((a, b) => all.indexOf(a) - all.indexOf(b));
  if (!lines.length) return;
  if (player.mode === 'audio' && !player.hasAudio) {
    toast('没有音频，无法播放原曲片段');
    return;
  }
  const idxs = lines.map((l) => all.indexOf(l));
  const { start, end } = rangeForLines(all, Math.min(...idxs), Math.max(...idxs));
  player.segment = { lineId: lines[0].id, lineIds: lines.map((l) => l.id), start, end, loop };
  seekLyric(start);
  play();
  updateSegmentUI();
}

export function playLine(line, { loop = false } = {}) {
  if (!line) return;
  playLines([line.id], { loop });
}

let previewAudio = null;
let previewGeneration = 0;
let previewFrame = null;

export function stopLinePreview() {
  previewGeneration++;
  if (previewFrame !== null) cancelAnimationFrame(previewFrame);
  previewFrame = null;
  if (previewAudio) {
    previewAudio.pause();
    previewAudio.removeAttribute('src');
    previewAudio = null;
  }
}

/** 不切换当前歌曲，以独立音频播放词条出处的一句。 */
export async function playLinePreview(songId, lineId) {
  stopLinePreview();
  const generation = previewGeneration;
  const song = state.song?.id === songId ? state.song : await api.song(songId);
  if (generation !== previewGeneration) return false;
  const lines = song?.lines || [];
  const index = lines.findIndex(line => line.id === lineId);
  if (index < 0) throw new Error('找不到这句歌词，歌曲可能已修改');
  const url = await playbackUrl(song);
  if (generation !== previewGeneration) return false;
  if (!url) throw new Error('找不到本地音频，请先下载或上传音频');
  const { start, end } = segmentRange(lines, index);
  const offset = Number(song.offset) || 0;
  const segmentEnd = Math.max(0, end + offset);
  const a = new Audio(url);
  previewAudio = a;
  a.volume = state.settings.muted ? 0 : Math.max(0, Math.min(1, Number(state.settings.volume ?? 1)));
  a.playbackRate = player.rate;
  a.preservesPitch = state.settings.preservePitch !== false;
  a.currentTime = Math.max(0, start + offset);
  const finish = () => { if (previewAudio === a) stopLinePreview(); };
  a.addEventListener('ended', finish);
  a.addEventListener('timeupdate', () => { if (a.currentTime >= segmentEnd) finish(); });
  a.addEventListener('error', () => {
    if (previewAudio !== a) return;
    finish();
    toast('片段播放失败：音频格式不受支持或文件不可用', { error: true });
  });
  pause();
  try {
    await a.play();
  } catch (error) {
    if (previewAudio === a) { finish(); throw error; }
    return false;
  }
  if (previewAudio !== a) return false;
  const checkEnd = () => {
    if (previewAudio !== a) return;
    if (a.currentTime >= segmentEnd) { finish(); return; }
    previewFrame = requestAnimationFrame(checkEnd);
  };
  checkEnd();
  if (song.timeline !== 'synced') toast('当前歌词时间轴为估算，片段可能不准确');
  return true;
}

/** 练习当前多行选区：循环播放选中的整段，并退出多行选择模式 */
export function loopSelection() {
  const ids = selection.get();
  if (!ids.length) return;
  // 先清空选区（会触发 refreshBar 复位标题），再 playLines 让 updateSegmentUI 的标题最终生效
  selection.setActive(false);
  selection.clear();
  playLines(ids, { loop: true });
  toast(`选区循环：${ids.length} 句`, { ms: 1400 });
}

export function clearSegment() {
  player.segment = null;
  updateSegmentUI();
}

export function toggleLoopCurrent() {
  if (player.segment?.loop) {
    clearSegment();
    toast('已关闭循环', { ms: 1000 });
    return;
  }
  // 有多行选区时对选区循环，否则对当前句
  if (selection.size() > 0) { loopSelection(); return; }
  const lines = state.song?.lines || [];
  const line = lines[state.activeIdx >= 0 ? state.activeIdx : 0];
  if (!line) return;
  playLines([line.id], { loop: true });
  updateSegmentUI();
  toast(`单句循环：第 ${lines.indexOf(line) + 1} 句`, { ms: 1200 });
  if (!isPlaying()) { seekLyric(player.segment.start); play(); }
}

function checkSegment() {
  const seg = player.segment;
  if (!seg) return;
  const t = lyricTime();
  if (t >= seg.end - 0.02) {
    if (seg.loop) {
      seekLyric(seg.start);
    } else {
      pause();
      seekLyric(seg.end - 0.04);
      clearSegment();
    }
  } else if (t < seg.start - 1.5) {
    // 用户手动拖到了片段之前：退出片段模式
    clearSegment();
  }
}

function updateSegmentUI() {
  const seg = player.segment;
  const ids = seg ? segmentLineIds(seg) : [];
  $('#btn-loop').classList.toggle('active', !!seg?.loop);
  const btnLoop = $('#btn-loop');
  if (btnLoop) {
    btnLoop.title = seg?.loop && ids.length > 1 ? `循环：选区 ${ids.length} 句（R）` : '单句循环（R）';
    btnLoop.setAttribute('aria-label', btnLoop.title);
  }
  $$('.line.segment').forEach(el => el.classList.remove('segment'));
  if (seg) {
    // 区间内每一句都高亮（单句时 lineIds 长度 1）
    ids.forEach(id => {
      state.song?.lines?.find(l => l.id === id)?._el?.classList.add('segment');
    });
  }
  $$('.line .tool[data-act="play"]').forEach(btn => {
    const id = btn.closest('.line')?.dataset.id;
    const on = !!seg && !seg.loop && seg.lineId === id;
    btn.classList.toggle('active', on);
  });
}

export function stepLine(dir) {
  const lines = state.song?.lines || [];
  if (!lines.length) return;
  const cur = state.activeIdx;
  let next;
  if (dir < 0) {
    // 当前句已经唱了 1.2s 以上时，「上一句」先回到本句开头
    next = (cur >= 0 && lyricTime() - lineStart(lines[cur]) > 1.2) ? cur : Math.max(0, cur - 1);
  } else {
    next = Math.min(lines.length - 1, cur + 1);
  }
  if (player.segment?.loop) {
    const ids = segmentLineIds(player.segment);
    if (ids.length > 1) {
      // 多句区间：区间内移动只 seek（区间保持不变）；越界退化为单句循环
      const idxs = ids.map(id => lines.findIndex(l => l.id === id)).filter(i => i >= 0);
      const lo = Math.min(...idxs), hi = Math.max(...idxs);
      if (next >= lo && next <= hi) {
        seekLyric(Math.max(0, lineStart(lines[next]) - LINE_PREROLL));
        centerLine(lines[next]._el);
        return;
      }
    }
    const { start, end } = lineRange(lines[next]);
    player.segment = { lineId: lines[next].id, lineIds: [lines[next].id], start, end, loop: true };
    updateSegmentUI();
  }
  seekLyric(Math.max(0, lineStart(lines[next]) - LINE_PREROLL));
  centerLine(lines[next]._el);
}

// ------------------------------------------------------------ 偏移（整体对齐歌词与音频）
async function saveOffset(id, v) {
  try { await api.patchSong(id, { offset: v }); } catch (err) { toast('偏移保存失败：' + err.message, { error: true }); }
}

export function setOffset(v, { quiet = false } = {}) {
  if (!state.song) return;
  v = Math.round(Math.max(-30, Math.min(30, v)) * 100) / 100;
  state.song.offset = v;
  $('#offset-input').value = String(v);
  if (player.segment) clearSegment();
  syncHighlight();
  saveOffset(state.song.id, v);
  if (!quiet) toast(`歌词偏移 ${v > 0 ? '+' : ''}${v.toFixed(2)} 秒（正数 = 歌词延后）`, { ms: 1200 });
}

export function nudgeOffset(d) {
  setOffset((Number(state.song?.offset) || 0) + d);
}

/**
 * 一键对齐：播放时，在听到某一句「刚开始唱」的瞬间按下（快捷键 A），
 * 取时间上最接近的一句，把偏移设为「当前音频时间 − 该句开始时间 − 反应时间」。
 */
export function calibrateOffset() {
  const lines = state.song?.lines || [];
  if (!lines.length) return;
  if (player.mode !== 'audio' || !player.hasAudio) { toast('对齐需要本地音频'); return; }
  if (!isPlaying()) { toast('先播放，在某一句刚开始唱时点「对齐」（快捷键 A）', { ms: 3000 }); return; }
  const REACTION = 0.18;
  const at = audio().currentTime - REACTION;
  const cur = offset();
  let best = -1, gap = Infinity;
  lines.forEach((ln, i) => {
    const d = Math.abs(lineStart(ln) + cur - at);
    if (d < gap) { gap = d; best = i; }
  });
  if (best < 0 || gap > 8) { toast('附近没有可对齐的歌词行', { error: true }); return; }
  const v = at - lineStart(lines[best]);
  if (Math.abs(v - cur) > 4 && !confirm(`将以第 ${best + 1} 句「${lines[best].text}」对齐，偏移从 ${cur.toFixed(2)} 改为 ${v.toFixed(2)} 秒，变化较大，确定吗？`)) return;
  setOffset(v, { quiet: true });
  toast(`已以第 ${best + 1} 句对齐：偏移 ${v > 0 ? '+' : ''}${v.toFixed(2)} 秒`, { ms: 2200 });
}

// ------------------------------------------------------------ 打轴（给纯文本歌词打时间）
export const tapSync = { active: false, idx: 0, stamps: [] };

export function startTapSync() {
  if (tapSync.active || tapSync.saving) return;
  const lines = state.song?.lines || [];
  if (!lines.length) { toast('没有歌词可打轴'); return; }
  if (!player.hasAudio) { toast('打轴需要先上传音频'); return; }
  setMode('audio');
  tapSync.active = true;
  tapSync.idx = 0;
  tapSync.stamps = [];
  $('#tapbar').hidden = false;
  document.body.classList.add('tapping');
  pause();
  seekLyric(0);
  updateTapUI();
  toast('打轴：播放后，在每一句开始唱时按 T（或点「打点」）');
}

export function tap() {
  if (!tapSync.active || tapSync.saving) return;
  const lines = state.song.lines;
  if (tapSync.idx >= lines.length) return;
  const time = Math.max(0, (audio().currentTime || 0) - offset());
  if (Math.round(time * 1000) <= Math.round(tapSync.stamps.at(-1) * 1000)) {
    toast('请在上一个打点之后继续，或先撤销打点');
    return;
  }
  tapSync.stamps[tapSync.idx] = time;
  tapSync.idx++;
  updateTapUI();
  if (tapSync.idx >= lines.length) toast('全部打完，点「完成」保存');
}

export function untap() {
  if (!tapSync.active || tapSync.saving || tapSync.idx === 0) return;
  tapSync.idx--;
  tapSync.stamps.length = tapSync.idx;
  const t = tapSync.stamps[tapSync.idx - 1] ?? 0;
  audio().currentTime = Math.max(0, t + offset() - 1);
  updateTapUI();
}

export async function finishTapSync(save = true) {
  if (!tapSync.active || (save && tapSync.saving)) return;
  const song = state.song;
  const stamps = [...tapSync.stamps];
  if (save && !stamps.length) { toast('请先打点，或点击取消退出'); return; }
  if (save) {
    tapSync.saving = true;
    $('#tapbar').inert = true;
    try {
      await api.saveTapTiming(song.id, song.lines.map(line => line.id), stamps);
    } catch (e) {
      toast('保存失败：' + e.message, { error: true });
      return;
    } finally {
      tapSync.saving = false;
      $('#tapbar').inert = false;
    }
  }
  tapSync.active = false;
  $('#tapbar').hidden = true;
  document.body.classList.remove('tapping');
  $$('.line.tap-next').forEach(el => el.classList.remove('tap-next'));
  if (save && state.song === song) {
    bus.emit('song:reload', { keepPosition: true });
    toast('已保存 ' + stamps.length + ' 句时间');
  }
}

function updateTapUI() {
  const lines = state.song?.lines || [];
  $('#tap-progress').textContent = `${Math.min(tapSync.idx, lines.length)}/${lines.length}`;
  const next = lines[tapSync.idx];
  $('#tap-next').textContent = next ? next.text : '（已全部打完）';
  $$('.line.tap-next').forEach(el => el.classList.remove('tap-next'));
  if (next?._el) {
    next._el.classList.add('tap-next');
    centerLine(next._el);
  }
}

// ------------------------------------------------------------ UI
function timerEnd() {
  const last = state.song?.lines?.at(-1);
  return player.timerDuration ?? (last ? Math.max(last.end || 0, last.time + 5) : 0);
}

function updateTimeUI() {
  const cur = $('#time-cur');
  const dur = $('#time-dur');
  const bar = $('#seek');
  const timer = player.mode === 'timer';
  const time = timer ? lyricTime() : audio().currentTime || 0;
  const total = timer ? timerEnd() : audio().duration;
  const currentText = fmtTime(time);
  const durationText = Number.isFinite(total) && total > 0 ? fmtTime(total, 0) : '--:--';
  // 逐字同步跟随每一帧，时间文本只在显示值改变时更新。
  if (cur.textContent !== currentText) cur.textContent = currentText;
  if (dur.textContent !== durationText) dur.textContent = durationText;
  const progress = total > 0 ? Math.round(Math.min(1, Math.max(0, time / total)) * 1000) : 0;
  if (!bar._dragging && Number(bar.value) !== progress) bar.value = String(progress);
  const fill = Number(bar.value) / 10 + '%';
  if (bar.style?.getPropertyValue?.('--progress') !== fill) bar.style?.setProperty('--progress', fill);
}

function updatePlayUI() {
  const playing = isPlaying();
  const btn = $('#btn-play');
  if (btn.dataset?.playing === String(playing)) return;
  if (btn.dataset) btn.dataset.playing = String(playing);
  btn.innerHTML = playing
    ? '<svg viewBox="0 0 24 24"><rect x="6.5" y="5" width="4" height="14" rx="1" fill="currentColor"/><rect x="13.5" y="5" width="4" height="14" rx="1" fill="currentColor"/></svg>'
    : '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z" fill="currentColor"/></svg>';
  btn.setAttribute('aria-label', playing ? '暂停' : '播放');
  document.body.classList.toggle('playing', playing);
}

export function initPlayer() {
  const a = audio();
  a.addEventListener('play', () => { stopLinePreview(); startLoop(); updatePlayUI(); applyVolume(); });
  a.addEventListener('pause', () => { updatePlayUI(); syncHighlight(); });
  a.addEventListener('ended', updatePlayUI);
  a.addEventListener('timeupdate', () => { if (!isPlaying()) { syncHighlight(); updateTimeUI(); } });
  a.addEventListener('seeked', () => { syncHighlight(); updateTimeUI(); });
  a.addEventListener('loadedmetadata', () => {
    a.playbackRate = player.rate;
    a.preservesPitch = state.settings.preservePitch !== false;
    applyVolume();
    updateTimeUI();
  });
  a.addEventListener('error', () => {
    if (!a.getAttribute('src')) return;
    player.hasAudio = false;
    setStatus('音频无法播放：浏览器可能不支持该格式（可换 mp3 / m4a）', { error: true });
  });

  $('#btn-play').addEventListener('click', togglePlay);
  $('#btn-prev').addEventListener('click', () => stepLine(-1));
  $('#btn-next').addEventListener('click', () => stepLine(1));
  const nudgeTime = (delta) => {
    if (!state.song || (player.mode === 'audio' && !player.hasAudio)) return;
    clearSegment();
    const duration = player.mode === 'timer' ? player.timerDuration
      : (Number.isFinite(a.duration) ? Math.max(0, a.duration - offset()) : null);
    const target = lyricTime() + delta;
    seekLyric(duration == null ? target : Math.min(duration, target));
  };
  $('#btn-back-tenth').addEventListener('click', () => nudgeTime(-0.1));
  $('#btn-forward-tenth').addEventListener('click', () => nudgeTime(0.1));
  $('#btn-loop').addEventListener('click', toggleLoopCurrent);
  $('#btn-back5').addEventListener('click', () => seekLyric(lyricTime() - 3));

  const bar = $('#seek');
  bar.addEventListener('input', () => {
    if (!bar._dragging) clearSegment();
    bar._dragging = true;
    const frac = Number(bar.value) / 1000;
    if (player.mode === 'timer') {
      seekLyric(frac * (timerEnd()));
    } else if (Number.isFinite(a.duration)) {
      a.currentTime = frac * a.duration;
    }
  });
  for (const event of ['change','pointerup','pointercancel','blur']) bar.addEventListener(event, () => { bar._dragging = false; });

  $('#rate-select').addEventListener('change', (e) => setRate(Number(e.target.value)));
  $$('button[data-source]').forEach(b => b.addEventListener('click', () => setMode(b.dataset.source)));

  // 音量
  const vol = $('#volume');
  if (vol) {
    vol.addEventListener('input', (e) => setVolume(Number(e.target.value)));
    vol.addEventListener('wheel', (e) => {
      e.preventDefault();
      stepVolume(e.deltaY < 0 ? 0.05 : -0.05);
    }, { passive: false });
  }
  $('#btn-mute')?.addEventListener('click', toggleMute);
  // 设置变化（含云同步回填）后重新应用音量
  bus.on('settings:patch', (patch) => { if ('volume' in patch || 'muted' in patch) applyVolume(); });
  bus.on('cloud:config-applied', applyVolume);
  applyVolume();

  $('#offset-input').addEventListener('change', (e) => {
    const v = Number(e.target.value);
    if (state.song && Number.isFinite(v)) setOffset(v);
  });
  $('#btn-offset-minus').addEventListener('click', () => nudgeOffset(-0.1));
  $('#btn-offset-plus').addEventListener('click', () => nudgeOffset(0.1));
  $('#btn-offset-align').addEventListener('click', calibrateOffset);

  $('#btn-tap').addEventListener('click', tap);
  $('#btn-untap').addEventListener('click', untap);
  $('#btn-tap-done').addEventListener('click', () => finishTapSync(true));
  $('#btn-tap-cancel').addEventListener('click', () => finishTapSync(false));
  $('#btn-tap-play').addEventListener('click', togglePlay);

  setInterval(() => { if (player.mode === 'timer' && !isPlaying()) updateTimeUI(); }, 500);
  updatePlayUI();
}
