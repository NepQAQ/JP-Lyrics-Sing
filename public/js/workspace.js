import { $, $$, bus, hideAllPopovers, toast } from './util.js';
import { state } from './state.js';
import { centerLine, stopLinePreview, pause, tapSync, finishTapSync } from './player.js';
import { openPractice } from './practice.js';
import { openVocab, closeVocab } from './vocab.js';
import { stopSpeech } from './tts.js';
import { setEditing } from './editor.js';
import { selection } from './selection.js';
import { motionEnabled, prefersReducedMotion } from './motion.js';

const wideQuery = '(min-width: 700px)';
let pinned = true;
let folded = false;
let practiceOverride = false;
let mainSlide;

export function onSmallDisplay() {
  return !window.matchMedia(wideQuery).matches;
}

export function toggleSidebar(force, { remember = true } = {}) {
  const wasOpen = document.body.classList.contains('sidebar-open');
  const open = force ?? !wasOpen;
  const animate = remember && motionEnabled({ setting: state.settings.motion, reduce: prefersReducedMotion() });
  document.body.classList.toggle('sidebar-motion', animate);
  if (remember && !onSmallDisplay()) pinned = open;
  document.body.classList.toggle('sidebar-open', open);
  $('#library').inert = !open;
  mainSlide?.cancel();
  if (animate && open !== wasOpen && !onSmallDisplay()) {
    const shift = $('#library').offsetWidth / 2 * (open ? -1 : 1);
    mainSlide = $('.main').animate([
      { transform: 'translateX(' + shift + 'px)', opacity: .68 },
      { transform: 'none', opacity: 1 },
    ], {duration:290, easing:'cubic-bezier(.22,.8,.3,1)'});
  }
  $('#btn-sidebar').setAttribute('aria-expanded', String(open));
  const modal = open && onSmallDisplay();
  for (const el of $$('.main,.topbar,.player')) el.inert = modal;
  $('#btn-player-expand').inert = modal || !document.documentElement.classList.contains('player-collapsed');
  if (modal) $('#lib-close').focus({ preventScroll: true });
}

function setFocus(on) {
  document.body.classList.toggle('focus', on);
  $('#btn-focus').setAttribute('aria-pressed', String(on));
  $('#btn-focus').title = on ? '退出专注模式' : '专注模式';
  $('#btn-focus').setAttribute('aria-label', $('#btn-focus').title);
}

export function setAppMode(mode) {
  if (!['lyrics','practice','vocab'].includes(mode)) return;
  hideAllPopovers();
  if (mode !== 'lyrics') {
    if (tapSync.active) {
      if (!confirm('正在打轴，切换页面将丢弃未保存的打点。继续吗？')) return;
      finishTapSync(false);
    }
    setFocus(false);
    if(state.editing) setEditing(false);
  }
  if (mode !== 'practice') {
    stopLinePreview();
    practiceOverride = false;
  }
  if (state.appMode === 'vocab' && mode !== 'vocab') closeVocab();
  state.appMode = mode;
  document.body.dataset.app = mode;
  for (const button of $$('button[data-app]')) {
    const active = button.dataset.app === mode;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  }
  syncDeck();
  if (mode === 'practice') {
    pause();
    stopSpeech();
    openPractice().catch(error => toast('练习加载失败：' + error.message, { error:true }));
  }
  if (mode === 'vocab') openVocab().catch(error => toast('单词本加载失败：' + error.message, { error:true }));
}

function syncDeck(animate = false) {
  const collapsed = state.appMode === 'practice' ? !practiceOverride : folded;
  document.body.classList.toggle('deck-motion', animate && motionEnabled({ setting: state.settings.motion, reduce: prefersReducedMotion() }));
  $('.player-slot').inert = collapsed;
  $('#btn-player-expand').inert = !collapsed;
  document.documentElement.classList.toggle('player-collapsed', collapsed);
  if (collapsed) setOptions(false);
}

function foldDeck(next) {
  if (state.appMode === 'practice') practiceOverride = !next;
  else {
    folded = next;
    try { localStorage.setItem('jls-player-collapsed', next ? '1' : '0'); }
    catch { toast('无法保存播放条偏好'); }
  }
  syncDeck(true);
  $(next ? '#btn-player-expand' : '#btn-player-collapse').focus({ preventScroll:true });
}

function setOptions(open) {
  $('#audio-options').hidden = !open;
  const btn = $('#btn-player-ellipsis');
  btn.setAttribute('aria-expanded', String(open));
  btn.classList.toggle('active', open);
  btn.title = open ? '收起播放控制' : '展开播放控制';
  btn.setAttribute('aria-label', btn.title);
}

function initDeck() {
  try { folded = localStorage.getItem('jls-player-collapsed') === '1'; } catch {}
  $('#btn-player-collapse').onclick = () => foldDeck(true);
  $('#btn-player-expand').onclick = () => foldDeck(false);
  $('#btn-player-ellipsis').onclick = () => setOptions($('#audio-options').hidden);
  $('.track').onkeydown = event => {
    if (['Enter',' '].includes(event.key)) {
      event.preventDefault();
      event.stopPropagation();
      $('.track').click();
    }
  };
  document.addEventListener('pointerdown', e => {
    if (!e.target.closest('#audio-options,#btn-player-ellipsis')) setOptions(false);
  });
  const compact = matchMedia('(max-width:699px), (max-height:500px) and (max-width:815px)');
  const arrangeVolume = () => {
    const volume = $('.volume');
    if (compact.matches) $('#audio-options').prepend(volume);
    else $('#btn-player-ellipsis').before(volume);
  };
  compact.addEventListener('change', arrangeVolume);
  arrangeVolume();
  syncDeck();
}

export function initWorkspace() {
  initDeck();
  const wide = matchMedia(wideQuery);
  const adapt = () => {
    toggleSidebar(wide.matches && pinned, { remember:false });
    // 设置按钮在两种布局里都可见，面板会随 resize 重新定位。
    hideAllPopovers($('#settings'));
    setOptions(false);
  };
  wide.addEventListener('change', adapt);
  adapt();
  $('#btn-focus').onclick = () => setFocus(!document.body.classList.contains('focus'));
  $('#btn-sidebar').onclick = () => toggleSidebar();
  for (const el of $$('#lib-close,#sidebar-scrim')) el.onclick = () => {
    toggleSidebar(false);
    $('#btn-sidebar').focus();
  };
  bus.on('song:opened', () => {
    if (onSmallDisplay()) toggleSidebar(false);
  });
  bus.on('song:closed', () => {
    if (state.appMode !== 'lyrics') setAppMode('lyrics');
    setFocus(false);
    selection.clear();
    setEditing(false);
  });
  document.addEventListener('keydown', e => {
    if ($('dialog[open]') || e.target?.tagName === 'OPTION') return;
    if (onSmallDisplay() && document.body.classList.contains('sidebar-open')) {
      if (e.key === 'Escape') $('#lib-close').click();
      e.stopImmediatePropagation();
      return;
    }
    if (e.key !== 'Escape') return;
    if ($('.popover:not([hidden])')) hideAllPopovers();
    else if (!$('#audio-options').hidden) setOptions(false);
    else if (document.body.classList.contains('focus')) setFocus(false);
    else return;
    e.stopImmediatePropagation();
  });
  if ('ResizeObserver' in window) {
    new ResizeObserver(() => {
      if (state.settings.viewMode === 'sing' && !state.editing && state.appMode === 'lyrics')
        centerLine(state.song?.lines?.[state.activeIdx]?._el, 'instant');
    }).observe($('#lyrics'));
    new ResizeObserver(() => {
      document.documentElement.style.setProperty('--player-h', $('.player').offsetHeight + 'px');
    }).observe($('.player'));
  }
}
