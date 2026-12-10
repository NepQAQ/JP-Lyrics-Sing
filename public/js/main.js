// 入口：加载设置 → 初始化各模块 → 绑定全局交互
import { $, $$, toast, bus, debounce, isTypingTarget, setStatus, showPopover, hidePopover, hideAllPopovers } from './util.js';
import { state, lineById } from './state.js';
import { api } from './api.js';
import { applyDisplayClasses, renderSong, rerenderAllLines } from './render.js';
import { setUserDict, ensureTokenizer } from './analyzer.js';
import {
  initPlayer, setRate, stepRate, togglePlay, stepLine, toggleLoopCurrent, seekLyric, playLine, loopSelection,
  player, noteUserScroll, startTapSync, tap, untap, tapSync, clearSegment, centerLine, RATES, calibrateOffset, stepVolume, stopLinePreview,
} from './player.js';
import { selection } from './selection.js';
import { initEditor, setEditing, openLineEditor, openFulltext, openHistory, openDictionary } from './editor.js';
import { initSong, openSong, updateSongHeader, translateMissing, analyzeSong, fetchWordTiming, clearWordTiming } from './song.js';
import { initLibrary, refreshLibrary, openImport, openSongInfo, toggleSidebar } from './library.js';
import { initSearch, openSearch, openMarumaru } from './search.js';
import { initPlaylists, openPlaylistDialog } from './playlists.js';
import { initAiReview, openAiReview } from './ai.js';
import { initImageMarks, openImageMarks } from './image-marks-ui.js';
import { initKtvSync, openKtvSync } from './ktv-sync.js';
import { initPractice, openPractice, syncPracticeVoice } from './practice.js';
import { initVocab, openVocab } from './vocab.js';
import { initVocabLists } from './vocab-lists.js';
import { initExport, openExport } from './export.js';
import { speak, stopSpeech } from './tts.js';
import { lineSpeechText } from './speech-core.js';
import { lineStart, LINE_PREROLL } from './timing.js';
import { init as initAuth } from './auth.js';
import { init as initCloud } from './cloud.js';

// ---------------------------------------------------------------- 设置
const saveSettings = debounce(async (patch) => {
  try { await api.saveSettings(patch); } catch (e) { console.warn('设置保存失败', e); }
}, 400);
let pendingPatch = {};
function patchSettings(patch, { rerender = false } = {}) {
  Object.assign(state.settings, patch);
  pendingPatch = { ...pendingPatch, ...patch };
  const p = pendingPatch;
  saveSettings(p);
  setTimeout(() => { if (pendingPatch === p) pendingPatch = {}; }, 500);
  applyDisplayClasses();
  syncSettingsUI();
  if (rerender) { rerenderAllLines(); syncSelLineClasses(); }
}
bus.on('settings:patch', (p) => patchSettings(p));
// 打开歌曲时语种随歌曲恢复（song.js）：只同步 UI（单选钮），不改全局设置
bus.on('lang:changed', ({ fromSong }) => { if (fromSong) syncSettingsUI(); });

function syncSettingsUI() {
  const s = state.settings;
  $$('#settings [data-set]').forEach(el => {
    const key = el.dataset.set;
    if (el.type === 'checkbox') el.checked = !!s[key];
    else if (el.type === 'radio') el.checked = String(s[key]) === el.value;
    else el.value = String(s[key] ?? '');
  });
  $('#btn-view').textContent = s.viewMode === 'read' ? '阅读' : '跟唱';
  $('#btn-view').title = s.viewMode === 'read' ? '阅读模式：平铺全文（点击切换到跟唱）' : '跟唱模式：高亮并居中当前句（点击切换到阅读）';
}

function initSettingsUI() {
  const RERENDER = new Set(['layout', 'kanaScript', 'longLineChars', 'songLang', 'romajiOnKana']);
  $$('#settings [data-set]').forEach(el => {
    el.addEventListener('change', () => {
      const key = el.dataset.set;
      let val;
      if (el.type === 'checkbox') val = el.checked;
      else if (el.type === 'radio') { if (!el.checked) return; val = el.value; }
      else if (el.type === 'range' || el.type === 'number') val = Number(el.value);
      else val = el.value;
      patchSettings({ [key]: val }, { rerender: RERENDER.has(key) });
      if (key === 'preservePitch') $('#audio').preservesPitch = val;
      if (key === 'songLang') {
        bus.emit('lang:changed', { lang: val });
        analyzeSong();
        // 手动切换 → 保存到当前歌曲（langManual 防止换歌词时被自动识别覆盖）
        if (state.song) {
          state.song.lang = val;
          state.song.langManual = true;
          api.patchSong(state.song.id, { lang: val, langManual: true })
            .then(() => {
              const s = (state.songs || []).find((x) => x.id === state.song.id);
              if (s) { s.lang = val; bus.emit('library:refresh'); }
            })
            .catch(() => {});
        }
      }
    });
  });
  $('#btn-settings').addEventListener('click', (e) => { e.stopPropagation(); togglePopover('#settings', '#btn-settings'); });
  $('#btn-more').addEventListener('click', (e) => { e.stopPropagation(); togglePopover('#more-menu', '#btn-more'); });
  document.addEventListener('click', (e) => {
    $$('.popover:not([hidden])').forEach(p => {
      if (!p.contains(e.target)) hidePopover(p);
    });
  });
  $('#btn-view').addEventListener('click', () => patchSettings({ viewMode: state.settings.viewMode === 'read' ? 'sing' : 'read' }));
  $('#btn-theme').addEventListener('click', (e) => { e.stopPropagation(); syncThemeMenu(); togglePopover('#theme-menu', '#btn-theme'); });
  $$('#theme-menu .theme-opt').forEach(btn => btn.addEventListener('click', () => {
    patchSettings({ theme: btn.dataset.theme });
    hidePopover($('#theme-menu'));
  }));
}

function syncThemeMenu() {
  const cur = state.settings.theme || 'auto';
  $$('#theme-menu .theme-opt').forEach(b => b.classList.toggle('active', b.dataset.theme === cur));
}

// ---------------------------------------------------------------- 播放条收起/展开
function setPlayerCollapsed(collapsed) {
  document.documentElement.classList.toggle('player-collapsed', collapsed);
  try {
    if (collapsed) localStorage.setItem('jls-player-collapsed', '1');
    else localStorage.removeItem('jls-player-collapsed');
  } catch (error) {
    toast(`播放条偏好保存失败：${error.message}`, { error: true });
  }
}

function initPlayerBar() {
  const root = document.documentElement;
  const player = document.querySelector('.player');
  const main = document.querySelector('.player-main');
  const side = document.querySelector('.player-side');
  const rate = document.querySelector('.player .rate');
  const source = document.querySelector('.player .seg.source');
  const offset = document.querySelector('.player .offset');
  const ellipsis = $('#btn-player-ellipsis');
  const extra = document.querySelector('.player-extra');
  $('#btn-player-collapse').addEventListener('click', () => setPlayerCollapsed(true));
  $('#btn-player-expand').addEventListener('click', () => setPlayerCollapsed(false));

  // 竖屏默认收起辅助控制；横屏仍按可用宽度选择单行或收起布局。
  const mq = window.matchMedia('(max-width: 720px)');
  const portrait = window.matchMedia('(max-width: 720px) and (orientation: portrait)');
  let portraitExpanded = false;
  let pmLeft = null;
  let pmRight = null;
  const setLayout = (mode) => {
    if (!player) return;
    if (portrait.matches) side.prepend(extra);
    else main.append(extra);
    if (mode === 'fit') {
      if (!pmLeft) {
        pmLeft = document.createElement('div');
        pmLeft.className = 'pm-left';
        pmRight = document.createElement('div');
        pmRight.className = 'pm-right';
      }
      main.prepend(pmLeft);
      main.append(pmRight);
      pmLeft.append(rate, source);
      pmRight.append(offset);
    } else {
      if (pmLeft) { pmLeft.remove(); pmRight.remove(); }
      side.append(rate, source, offset);
    }
    player.dataset.mode = mode;
    side.inert = mode !== 'expanded';
    ellipsis.setAttribute('aria-expanded', String(mode === 'expanded'));
    ellipsis.title = mode === 'expanded' ? '收起播放控制' : '展开播放控制';
    ellipsis.setAttribute('aria-label', ellipsis.title);
  };
  const setDesktop = () => {
    if (!player) return;
    delete player.dataset.mode;
    if (pmLeft) { pmLeft.remove(); pmRight.remove(); }
    main.append(extra);
    side.append(rate, source, offset);
    side.inert = false;
  };
  const updateMode = () => {
    if (!mq.matches) return setDesktop();
    if (portrait.matches) return setLayout(portraitExpanded ? 'expanded' : 'compact');
    if (localStorage.getItem('jls-player-expanded') === '1') return setLayout('expanded');
    setLayout('fit');
    const over = (pmLeft && pmLeft.scrollWidth > pmLeft.clientWidth + 1)
      || (pmRight && pmRight.scrollWidth > pmRight.clientWidth + 1);
    if (over) setLayout('compact');
  };
  ellipsis.addEventListener('click', () => {
    if (player.dataset.mode === 'expanded') {
      if (portrait.matches) portraitExpanded = false;
      else localStorage.removeItem('jls-player-expanded');
      setLayout('compact');
    } else {
      if (portrait.matches) portraitExpanded = true;
      else localStorage.setItem('jls-player-expanded', '1');
      setLayout('expanded');
    }
  });

  // 移动端卡片高度自适应：把实际高度写回 --player-h，保证歌词区/浮层占位一致（桌面保持常量）
  const syncHeight = () => {
    if (mq.matches && player) root.style.setProperty('--player-h', `${player.offsetHeight}px`);
    else root.style.removeProperty('--player-h');
  };
  let lastW = 0;
  let modeTimer = 0;
  const onPlayerResize = () => {
    syncHeight();
    const w = player ? player.clientWidth : 0;
    if (w !== lastW) {
      lastW = w;
      clearTimeout(modeTimer);
      modeTimer = setTimeout(updateMode, 120);
    }
  };
  if (player && 'ResizeObserver' in window) new ResizeObserver(onPlayerResize).observe(player);
  if (mq.addEventListener) mq.addEventListener('change', () => { lastW = 0; updateMode(); syncHeight(); });
  if (portrait.addEventListener) portrait.addEventListener('change', () => { portraitExpanded = false; updateMode(); syncHeight(); });
  updateMode();
  syncHeight();
}

function togglePopover(sel, anchorSel) {
  const pop = $(sel);
  const willOpen = pop.hidden;
  hideAllPopovers(willOpen ? pop : null);
  if (!willOpen) { hidePopover(pop); return; }
  showPopover(pop);
  const a = $(anchorSel).getBoundingClientRect();
  const w = pop.offsetWidth;
  pop.style.top = `${a.bottom + 6}px`;
  pop.style.left = `${Math.max(8, Math.min(window.innerWidth - w - 8, a.right - w))}px`;
}

// ---------------------------------------------------------------- 歌词区交互
let lastClickLineId = null; // Shift+点击的区间起点

function initLyricsInteractions() {
  const view = $('#lyrics');
  view.addEventListener('click', (e) => {
    const cmd = e.target.closest('[data-cmd]');
    if (cmd) { runCommand(cmd.dataset.cmd); return; }
    const lineEl = e.target.closest('.line');
    if (!lineEl) return;
    const line = lineById(lineEl.dataset.id);
    if (!line) return;
    const tool = e.target.closest('.tool');
    if (tool) {
      e.stopPropagation();
      const act = tool.dataset.act;
      if (act === 'play') {
        if (player.segment && !player.segment.loop && player.segment.lineId === line.id) { clearSegment(); togglePlay(); }
        else playLine(line);
      } else if (act === 'speak') {
        const lang = state.settings.songLang === 'en' || state.settings.songLang === 'ko' ? state.settings.songLang : 'ja';
        const text = lang === 'ja' ? (lineSpeechText(line) || line.text) : line.text;
        speak(text, { lang });
      }
      else if (act === 'edit') openLineEditor(line);
      return;
    }
    // 多行选择：Shift+点击做区间选择（从上次点击的行起）、开启模式或 Ctrl/Cmd+点击切换单行，均不 seek
    const allIds = () => (state.song?.lines || []).map(l => l.id);
    if (!state.editing && e.shiftKey && lastClickLineId && lastClickLineId !== line.id) {
      selection.addRange(lastClickLineId, line.id, allIds());
      return;
    }
    if (!state.editing && (selection.isActive() || e.ctrlKey || e.metaKey)) {
      selection.toggle(line.id);
      lastClickLineId = line.id;
      return;
    }
    if (state.editing) {
      const w = e.target.closest('.jp .w, .ro .rw, .ro .ipa-w');
      if (w) bus.emit('word:click', { ev: e, el: lineEl.querySelector(`.jp [data-wi="${w.dataset.wi}"]`) || w });
      return;
    }
    if (window.getSelection()?.toString()) return;
    lastClickLineId = line.id;
    clearSegment();
    seekLyric(Math.max(0, lineStart(line) - LINE_PREROLL));
    if (state.settings.viewMode !== 'read' || player.mode === 'timer') centerLine(lineEl);
  });
  view.addEventListener('dblclick', (e) => {
    const lineEl = e.target.closest('.line');
    if (!lineEl || e.target.closest('.tool')) return;
    const line = lineById(lineEl.dataset.id);
    if (line) {
      window.getSelection()?.removeAllRanges();
      const w = e.target.closest('[data-wi]');
      openLineEditor(line, { focusWord: w ? Number(w.dataset.wi) : -1 });
    }
  });
  // 悬停：原文词 ↔ 罗马音词 互相高亮
  view.addEventListener('mouseover', (e) => {
    const w = e.target.closest('[data-wi]');
    $$('.hover-pair').forEach(el => el.classList.remove('hover-pair'));
    if (!w) return;
    const lineEl = w.closest('.line');
    lineEl?.querySelectorAll(`[data-wi="${w.dataset.wi}"]`).forEach(el => el.classList.add('hover-pair'));
  });
  view.addEventListener('wheel', noteUserScroll, { passive: true });
  view.addEventListener('touchmove', noteUserScroll, { passive: true });
}

// ---------------------------------------------------------------- 命令
function runCommand(cmd) {
  hideAllPopovers();
  switch (cmd) {
    case 'import': return openImport([], { pick: true });
    case 'search': return openSearch({});
    case 'playlist': return openPlaylistDialog('link');
    case 'search-bind': return openSearch({ bind: true });
    case 'fulltext': return openFulltext();
    case 'history': return openHistory();
    case 'dictionary': return openDictionary();
    case 'export': return openExport();
    case 'info': return state.song ? openSongInfo() : toast('请先打开一首歌');
    case 'marumaru': return state.song ? openMarumaru() : toast('请先打开一首歌');
    case 'ai-review': return openAiReview();
    case 'image-marks': return openImageMarks();
    case 'ktv-sync': return openKtvSync();
    case 'translate': return translateMissing();
    case 'tapsync': return startTapSync();
    case 'wordtiming':
      if (!state.song?.lines?.length) return toast('请先打开有歌词的歌曲');
      if (state.song.timeline !== 'synced') return toast('当前是估算时间轴：先「打轴」或导入带时间的 LRC，再获取逐字时间轴');
      return fetchWordTiming(state.song, { quiet: false });
    case 'clear-wordtiming': return clearWordTiming();
    case 'reanalyze':
      if (!state.song) return;
      if (!confirm('重新自动分析本曲所有「未手动编辑」的行？手动修改过的行保持不变。')) return;
      return analyzeSong({ onlyUnedited: true });
    case 'upload-audio': return $('#si-audio-file').click();
    default: return null;
  }
}

// ---------------------------------------------------------------- 键盘
function initKeyboard() {
  document.addEventListener('keydown', (e) => {
    // 音量微调放在通用修饰键守卫之前（Ctrl/Cmd+↑/↓）
    if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      if (isTypingTarget(e.target) || document.querySelector('dialog[open]') || state.appMode !== 'lyrics') return;
      e.preventDefault();
      stepVolume(e.key === 'ArrowUp' ? 0.05 : -0.05);
      return;
    }
    if (isTypingTarget(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
    if (document.querySelector('dialog[open]')) return;
    if (state.appMode !== 'lyrics') return;
    const k = e.key;
    if (tapSync.active) {
      if (k === 't' || k === 'T' || k === 'Enter') { e.preventDefault(); tap(); return; }
      if (k === 'Backspace') { e.preventDefault(); untap(); return; }
    }
    if (k === ' ' || e.code === 'Space') { e.preventDefault(); togglePlay(); }
    else if (k === 'ArrowLeft') { e.preventDefault(); stepLine(-1); }
    else if (k === 'ArrowRight') { e.preventDefault(); stepLine(1); }
    else if (k === '[') stepRate(-1);
    else if (k === ']') stepRate(1);
    else if (k === 'r' || k === 'R') toggleLoopCurrent();
    else if (k === 'a' || k === 'A') calibrateOffset();
    else if (k === 'e' || k === 'E') setEditing(!state.editing);
    else if (k === 'm' || k === 'M') toggleMultiSelect();
    else if (k === '-' || k === '_') stepVolume(-0.05);
    else if (k === '=' || k === '+') stepVolume(0.05);
    else if (k === 'Escape') {
      if (state.editing) setEditing(false);
      else if (selection.isActive() || selection.size() > 0) {
        if (selection.isActive()) selection.setActive(false); // 关模式同时清选区
        else selection.clear();
      }
    }
  });
}

// ---------------------------------------------------------------- 多行选区
function toggleMultiSelect(force) {
  const on = force === undefined ? !selection.isActive() : !!force;
  selection.setActive(on);
  if (on) toast('多行选择：点击行加入选区，Shift+点击选区间，Esc 清空', { ms: 2200 });
}

/** 重渲染（设置变化等）后恢复选中行的 .sel 高亮 */
function syncSelLineClasses() {
  const ids = new Set(selection.get());
  $$('.line').forEach(el => el.classList.toggle('sel', ids.has(el.dataset.id)));
}

function initSelectionUI() {
  const bar = $('#selbar');
  const lyrics = $('#lyrics');
  const btnMulti = $('#btn-multi');
  const btnLoop = $('#btn-loop');
  const practice = $('#btn-sel-practice');
  function refreshBar() {
    const n = selection.size();
    bar.hidden = n === 0;
    $('#selbar-count').textContent = n > 0 ? `已选 ${n} 句` : '';
    practice.textContent = `练习选区（${n} 句）`;
    if (n > 0) { btnLoop.title = `循环：选区 ${n} 句（R）`; btnLoop.setAttribute('aria-label', btnLoop.title); }
    else { btnLoop.title = '单句循环（R）'; btnLoop.setAttribute('aria-label', '单句循环'); }
  }
  selection.onChange(() => { syncSelLineClasses(); refreshBar(); });
  selection.onMode((on) => {
    btnMulti.setAttribute('aria-pressed', on ? 'true' : 'false');
    lyrics.classList.toggle('selecting', on);
    syncSelLineClasses();
    refreshBar(); // 模式关闭时选区已清空，标题复位
  });
  btnMulti.addEventListener('click', () => toggleMultiSelect());
  practice.addEventListener('click', loopSelection);
  $('#btn-sel-clear').addEventListener('click', () => selection.clear());
  // 换歌 / 关闭歌曲时清空选区，避免跨歌曲串选
  bus.on('song:opened', () => { selection.clear(); lastClickLineId = null; });
  bus.on('song:closed', () => { selection.setActive(false); lastClickLineId = null; });
  refreshBar();
}

// ---------------------------------------------------------------- 应用模式（歌词 / 练习 / 单词本）
function setAppMode(mode) {
  hideAllPopovers();
  if (mode !== 'practice') stopLinePreview();
  state.appMode = mode;
  document.body.dataset.app = mode;
  $$('button[data-app]').forEach(b => b.classList.toggle('active', b.dataset.app === mode));
  if (mode === 'practice') {
    setPlayerCollapsed(true);
    stopSpeech();
    openPractice().catch(error => toast(`练习加载失败：${error.message}`, { error: true }));
  }
  if (mode === 'vocab') openVocab().catch(error => toast(`单词本加载失败：${error.message}`, { error: true }));
}

// ---------------------------------------------------------------- 云同步 UI
function initCloudUI() {
  bus.on('cloud:config-applied', ({ config } = {}) => {
    if (!config) return;
    Object.assign(state.settings, config);
    applyDisplayClasses();
    syncSettingsUI();
    setRate(state.settings.playbackRate || 1, { save: false });
        syncPracticeVoice();
    const audio = $('#audio');
    if (audio) audio.preservesPitch = !!state.settings.preservePitch;
  });
  bus.on('cloud:dict-applied', ({ dict } = {}) => {
    if (dict) setUserDict(dict);
  });
  bus.on('cloud:songs-applied', ({ ids } = {}) => {
    refreshLibrary().catch(() => {});
    if (state.song && Array.isArray(ids) && ids.includes(state.song.id)) {
      openSong(state.song.id).catch(() => {});
    }
  });
}

// ---------------------------------------------------------------- 启动
async function boot() {
  try {
    state.settings = await api.settings();
  } catch (e) {
    state.settings = {};
    toast('无法连接后端：' + e.message, { error: true, ms: 6000 });
  }
  applyDisplayClasses();
  initSettingsUI();
  syncSettingsUI();
  initPlayer();
  initPlayerBar();
  initEditor();
  initSong();
  initLibrary();
  initPlaylists(); // 歌单条须在曲库初始化之后、云同步事件注册之前
  initSearch();
  initAiReview();
  initImageMarks();
  initKtvSync();
  initPractice();
  initVocab();
  initVocabLists();
  initExport();
  initLyricsInteractions();
  initSelectionUI();
  initKeyboard();
  initCloudUI();
  initCloud(); // 绑定云同步监听（须在 initAuth 之前，确保收到 auth:changed）
  initAuth().catch(() => {}); // 恢复会话（异步，不阻塞启动）

  const rateSel = $('#rate-select');
  rateSel.replaceChildren(...RATES.map(r => new Option(`${r}×`, String(r))));
  setRate(state.settings.playbackRate || 1, { save: false });

  $$('[data-cmd]').forEach(el => {
    if (el.closest('#lyrics')) return;
    if (el.dataset.cmd === 'import') return; // 已在 library.js 绑定
    el.addEventListener('click', (e) => { e.stopPropagation(); runCommand(el.dataset.cmd); });
  });
  $('#btn-edit-mode').addEventListener('click', () => setEditing(!state.editing));
  $$('button[data-app]').forEach(b => b.addEventListener('click', () => setAppMode(b.dataset.app)));
  bus.on('app:mode', (mode) => setAppMode(mode));          // 单词本例句跳转等模块间切换
  bus.on('song:open', (id) => { if (id) openSong(id).catch(() => {}); });

  bus.on('song:closed', () => { renderSong(); updateSongHeader(); });

  try { setUserDict(await api.dictionary()); } catch {}
  await refreshLibrary();
  renderSong();
  updateSongHeader();
  let last = null;
  try { last = localStorage.getItem('jls-last-song'); } catch {}
  if (!(last && state.songs.some(s => s.id === last))) last = state.songs[0]?.id || null;
  if (last) await openSong(last);
  if (window.matchMedia('(min-width: 901px)').matches) toggleSidebar(true);
  setAppMode('lyrics');
  // 空闲时预热词典，首次分析更快
  setTimeout(() => ensureTokenizer().then(() => { if (!state.song) setStatus('词典已就绪'); }).catch(() => {}), 800);
}

boot();
