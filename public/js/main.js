// 入口：加载设置 → 初始化各模块 → 绑定全局交互
import { $, $$, toast, bus, isTypingTarget, hideAllPopovers } from './util.js';
import { initWorkspace, setAppMode } from './workspace.js';
import { initSettingsUI, syncSettingsUI } from './preferences.js';
import { state, lineById } from './state.js';
import { api } from './api.js';
import { applyDisplayClasses, renderSong, rerenderAllLines } from './render.js';
import { setUserDict } from './analyzer.js';
import {
  initPlayer, setRate, loadSongAudio, stepRate, togglePlay, stepLine, toggleLoopCurrent, seekLyric, playLine, loopSelection,
  player, noteUserScroll, startTapSync, tap, untap, tapSync, clearSegment, centerLine, RATES, calibrateOffset, stepVolume,
} from './player.js';
import { selection } from './selection.js';
import { initEditor, setEditing, openLineEditor, openFulltext, openHistory, openDictionary } from './editor.js';
import { initSong, openSong, updateSongHeader, translateMissing, analyzeSong, fetchWordTiming, clearWordTiming } from './song.js';
import { initLibrary, refreshLibrary, openImport, openSongInfo } from './library.js';
import { initSearch, openSearch, openMarumaru } from './search.js';
import { initPlaylists, openPlaylistDialog } from './playlists.js';
import { initAiReview, openAiReview } from './ai.js';
import { initImageMarks, openImageMarks } from './image-marks-ui.js';
import { initKtvSync, openKtvSync } from './ktv-sync.js';
import { initPractice, syncPracticeVoice } from './practice.js';
import { initVocab } from './vocab.js';
import { initVocabLists } from './vocab-lists.js';
import { initExport, openExport } from './export.js';
import { speak } from './tts.js';
import { lineSpeechText } from './speech-core.js';
import { lineStart, LINE_PREROLL } from './timing.js';
import { init as initAuth } from './auth.js';
import { init as initCloud } from './cloud.js';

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
    case 'playlist': return openPlaylistDialog('manage');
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
    case 'tapsync': setAppMode('lyrics'); setEditing(false); selection.setActive(false); selection.clear(); return startTapSync();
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
    if (e.defaultPrevented || (e.target.closest('button,[role=button]') && [' ', 'Enter'].includes(e.key))) return;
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
    else if (k === 'e' || k === 'E') toggleEdit();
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
function toggleEdit() {
  if (!state.song) return toast('请先打开一首歌');
  selection.setActive(false);
  selection.clear();
  setEditing(!state.editing);
}

function toggleMultiSelect(force) {
  const on = force === undefined ? !selection.isActive() : !!force;
  selection.setActive(on);
  if (on && state.editing) setEditing(false);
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
  bus.on('song:opened', () => { selection.setActive(false); selection.clear(); lastClickLineId = null; });
  bus.on('song:closed', () => { selection.setActive(false); lastClickLineId = null; });
  refreshBar();
}

// ---------------------------------------------------------------- 云同步 UI
function initCloudUI() {
  bus.on('cloud:config-applied', ({ config } = {}) => {
    if (!config) return;
    const language = state.song?.lang;
    Object.assign(state.settings, config);
    if (language) state.settings.songLang = language;
    rerenderAllLines();
    syncSelLineClasses();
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
      if (tapSync.active || state.editing || $('dialog[open]')) {
        toast('此曲云端有更新，结束编辑后重新打开查看');
        return;
      }
      openSong(state.song.id, { keepPosition:true }).catch(() => {});
    }
  });
}

// ---------------------------------------------------------------- 启动
async function boot() {
  try {
    state.settings = await api.settings();
  } catch (e) {
    state.settings = {};
    toast('本地设置读取失败：' + e.message, { error: true, ms: 6000 });
  }
  applyDisplayClasses();
  initSettingsUI(syncSelLineClasses);
  syncSettingsUI();
  initPlayer();
  initWorkspace();
  initEditor();
  document.addEventListener('close', event => {
    if (event.target.contains?.($('#toast'))) document.body.append($('#toast'));
  }, true);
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

    el.addEventListener('click', (e) => { e.stopPropagation(); runCommand(el.dataset.cmd); });
  });
  $('#btn-edit-mode').addEventListener('click', () => toggleEdit());
  $$('button[data-app]').forEach(b => b.addEventListener('click', () => setAppMode(b.dataset.app)));
  bus.on('app:mode', (mode) => setAppMode(mode));          // 单词本例句跳转等模块间切换
  bus.on('song:open', (id) => { if (id) openSong(id).catch(() => {}); });

  bus.on('song:closed', () => { loadSongAudio(null); renderSong(); updateSongHeader(); });

  try { setUserDict(await api.dictionary()); } catch {}
  // song:opened renders the selected row and the populated lyrics together.
  await refreshLibrary({deferRender:true});
  let last = null;
  try { last = localStorage.getItem('jls-last-song'); } catch {}
  if (!(last && state.songs.some(s => s.id === last))) last = state.songs[0]?.id || null;
  if (!last || !await openSong(last)) {
    renderSong();
    updateSongHeader();
    if(last) await refreshLibrary();
  }
  if(state.appMode==='lyrics') setAppMode('lyrics');
}

boot().catch(error => {
  console.error(error);
  toast('应用加载失败：' + error.message, {error:true,ms:10000});
});
