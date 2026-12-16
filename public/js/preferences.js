import { $, $$, toast, bus, showPopover, hidePopover, hideAllPopovers } from './util.js';
import { state } from './state.js';
import { api } from './api.js';
import { applyDisplayClasses, rerenderAllLines } from './render.js';
import { analyzeSong } from './song.js';
import { centerLine, syncHighlight } from './player.js';

// ---------------------------------------------------------------- 设置
// localStorage 是同步写入，只合并同一事件循环中的设置。离开页面时不留防抖队列。
let pending = null;
const settingInputs = () => $$('#settings [data-set], #estimate-word-option [data-set]');
function queueSettings(patch) {
  if (pending) { Object.assign(pending, patch); return; }
  pending = { ...patch };
  queueMicrotask(() => {
    const batch = pending;
    pending = null;
    api.saveSettings(batch).catch(e => toast('设置保存失败：' + e.message, { error:true }));
  });
}
function patchSettings(patch, { rerender = false } = {}) {
  Object.assign(state.settings, patch);
  queueSettings(patch);
  applyDisplayClasses();
  syncSettingsUI();
  if (rerender) { rerenderAllLines(); syncSelection(); }
  if (rerender || 'estimateWordHighlight' in patch) syncHighlight();
}
bus.on('settings:patch', (p) => patchSettings(p));
// 打开歌曲时语种随歌曲恢复（song.js）：只同步 UI（单选钮），不改全局设置
bus.on('lang:changed', ({ fromSong }) => { if (fromSong) syncSettingsUI(); });

export function syncSettingsUI() {
  const s = state.settings;
  settingInputs().forEach(el => {
    const key = el.dataset.set;
    if (el.type === 'checkbox') el.checked = !!s[key];
    else if (el.type === 'radio') el.checked = String(s[key]) === el.value;
    else el.value = String(s[key] ?? '');
    if (el.type === 'range') el.oninput?.();
  });
  for (const el of $$('[data-view]')) {
    const active = s.viewMode === el.dataset.view;
    el.classList.toggle('active', active);
    el.setAttribute('aria-pressed', String(active));
  }
  bus.emit('settings:rendered');
}

let syncSelection;
export function initSettingsUI(onRender) {
  syncSelection = onRender;
  for (const el of $$('.fs-row input[type=range]')) {
    const out = document.createElement('output');
    el.after(out);
    el.oninput = () => {
      out.textContent = Math.round(el.valueAsNumber * 100) + '%';
      const progress = (el.valueAsNumber - Number(el.min)) / (Number(el.max) - Number(el.min));
      el.style.setProperty('--range-progress', `${progress * 100}%`);
    };
  }
  const RERENDER = new Set(['layout', 'kanaScript', 'longLineChars', 'songLang', 'romajiOnKana']);
  settingInputs().forEach(el => {
    el.addEventListener('change', () => {
      const key = el.dataset.set;
      let val;
      if (el.type === 'checkbox') val = el.checked;
      else if (el.type === 'radio') { if (!el.checked) return; val = el.value; }
      else if (el.type === 'range' || el.type === 'number') val = Number(el.value);
      else val = el.value;
      const patch = { [key]: val };
      if (key === 'romajiOnKana' && val) patch.showFurigana = true;
      patchSettings(patch, { rerender: RERENDER.has(key) });
      if (key === 'albumArt') bus.emit('covers:changed');
      if (key === 'preservePitch') $('#audio').preservesPitch = val;
      if (key === 'songLang') {
        bus.emit('lang:changed', { lang: val });
        analyzeSong();
        // 手动切换 → 保存到当前歌曲（langManual 防止换歌词时被自动识别覆盖）
        if (state.song) {
          const id = state.song.id;
          state.song.lang = val;
          state.song.langManual = true;
          api.patchSong(id, { lang: val, langManual: true })
            .then(() => {
              const s = (state.songs || []).find((x) => x.id === id);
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
  for (const btn of $$('[data-view]')) btn.onclick = () => {
    patchSettings({viewMode:btn.dataset.view});
    if (btn.dataset.view === 'sing') {
      syncHighlight();
      centerLine(state.song?.lines?.[state.activeIdx]?._el, 'instant');
    }
  };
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

function togglePopover(sel, anchorSel) {
  const pop = $(sel);
  const willOpen = pop.hidden || pop.classList.contains('pop-anim');
  hideAllPopovers(willOpen ? pop : null);
  if (!willOpen) { hidePopover(pop); return; }
  showPopover(pop);
  pop.dataset.anchor = anchorSel;
  place(pop);
}

function place(pop) {
  const a = $(pop.dataset.anchor).getBoundingClientRect();
  pop.style.maxHeight = Math.max(80, innerHeight - a.bottom - 18) + 'px';
  const w = pop.offsetWidth;
  pop.style.top = `${a.bottom + 6}px`;
  pop.style.left = `${Math.max(8, Math.min(window.innerWidth - w - 8, a.right - w))}px`;
}

window.addEventListener('resize', () => {
  for (const pop of $$('.popover[data-anchor]:not([hidden])')) place(pop);
});
