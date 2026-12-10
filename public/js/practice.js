// 卡片练习：题目来自单词本，按出现频率加权抽题（quiz-core.js）。
// 正面 = 汉字 + 假名注音；背面 = 读音 / 释义 / 出处歌词，可播放原句；AI 讲解按需请求并缓存。
import { $, h, escapeHTML, toast, bus, debounce } from './util.js';
import { state } from './state.js';
import { api } from './api.js';
import { cardFrontHTML, wordFuriganaHTML, hiraReadHTML, kataReadText } from './word-card.js';
import { speak, stopSpeech, VOICES } from './tts.js';
import { createDeck } from './quiz-core.js';
import { highlightForm } from './line-jump.js';
import { playLinePreview, stopLinePreview } from './player.js';
import { loadConfig, openAiSettings } from './ai.js';
import { getWordAnalysis, requestWordMeaning } from './ai-client.js';
import { canFillMeaning, sourceLabel, cachedWordAnalysis } from './ai-word-core.js';
import { FLIP_MS, motionDelay, prefersReducedMotion } from './motion.js';
import { filterVocabScope } from './vocab-core.js';
import { syncVocabScopes, openWordCollections } from './vocab-lists.js';

const ps = {
  entries: [],
  scope: 'song',
  deck: null,
  history: [],
  idx: -1,
  flipped: false,
  loading: false,
  saving: false,
  loadId: 0,
  context: null,
  analysis: new Map(),   // t -> { data } | { error } | { loading: true }
};

const script = () => state.settings.kanaScript || 'hiragana';
const cur = () => ps.history[ps.idx] || null;

function aiConfigOrGuide() {
  const cfg = loadConfig();
  if (!cfg.apiKey) {
    toast('请先填写 AI API Key');
    openAiSettings();
    return null;
  }
  return cfg;
}

export async function openPractice() {
  if (ps.scope === 'song' && !state.song) ps.scope = 'all';
  await syncVocabScopes();
  $('#pr-scope').value = ps.scope;
  await loadPracticeVocab({ preserveProgress: true });
}

async function loadPracticeVocab({ preserveProgress = false } = {}) {
  const loadId = ++ps.loadId;
  const scope = ps.scope;
  cancelNavigation();
  const sid = scope === 'song' ? state.song?.id : 'all';
  const context = JSON.stringify([scope, sid]);
  ps.loading = false;
  if (!sid) { setEmpty('还没有打开歌曲。可以在上方切换到「全部歌曲」。'); return; }
  ps.loading = true;
  setStatus('正在准备题目…');
  try {
    const res = await api.vocab(sid);
    if (loadId !== ps.loadId) return;
    const entries = filterVocabScope(res.entries || [], scope);
    const resume = preserveProgress && ps.context === context && ps.deck && cur()
      && entries.length === ps.entries.length
      && entries.every((entry, i) => entry.t === ps.entries[i].t && entry.count === ps.entries[i].count);
    if (resume) {
      // 牌堆和历史共享词条对象，刷新释义等数据而不改变抽题进度。
      entries.forEach((entry, i) => Object.assign(ps.entries[i], entry));
      ps.loading = false;
      render();
      setStatus('已继续上次练习');
      return;
    }
    ps.entries = entries;
    ps.context = context;
  } catch (e) {
    if (loadId !== ps.loadId) return;
    ps.entries = [];
    setStatus('加载失败：' + e.message, { error: true });
    setEmpty('题目加载失败，可稍后点「重抽」再试。');
    ps.loading = false;
    return;
  }
  ps.loading = false;
  restart();
}

function restart() {
  cancelNavigation();
  stopLinePreview();
  stopSpeech();
  ps.deck = createDeck(ps.entries);
  ps.history = [];
  ps.idx = -1;
  if (!ps.entries.length) {
    setEmpty(ps.scope === 'studied' ? '还没有学习记录。展示练习卡片或成功朗读单词后，会自动加入这里。'
      : ps.scope === 'mistakes' ? '错题本为空。练习时点击「记不住」或按 M 可加入错题。'
      : ps.scope.startsWith('collection:') || ps.scope === 'starred' ? '这里还没有单词。可在单词本点击 ☆ 收藏并选择词库。'
      : '这个词表里还没有可练习的单词（歌词分析完成后会自动出现）。');
    setStatus('');
    return;
  }
  $('#pr-empty').hidden = true;
  $('#pr-card').hidden = false;
    setStatus('按出现频率加权抽题：出现越多的词越常被抽到');
  next();
}

function setEmpty(msg) {
  cancelNavigation();
  ps.history = [];
  ps.idx = -1;
  ps.deck = null;
  const box = $('#pr-empty');
  box.textContent = msg;
  box.hidden = false;
  $('#pr-card').hidden = true;
  $('#pr-review').hidden = true;
  $('#pr-progress').textContent = '';
  $('#pr-prev').disabled = true;
  $('#pr-next').disabled = true;
}

function setStatus(msg, { error = false } = {}) {
  const el = $('#pr-status');
  el.textContent = msg || '';
  el.classList.toggle('error', !!error);
}

function next() {
  if (!ps.deck) return;
  stopLinePreview();
  stopSpeech();
  if (ps.idx < ps.history.length - 1) {
    ps.idx++;
  } else {
    const e = ps.deck.next();
    if (!e) {
      ps.deck.reset();
      const again = ps.deck.next();
      if (!again) { setEmpty('没有可练习的单词。'); return; }
      ps.history = [];
      ps.idx = -1;
      ps.history.push(again);
      ps.idx = 0;
      setStatus('本轮已抽完，重新洗牌（仍按出现频率加权）');
    } else {
      ps.history.push(e);
      ps.idx = ps.history.length - 1;
    }
  }
  ps.flipped = false;
  render();
  if (state.appMode === 'practice') recordStudied(cur());
}

function prev() {
  if (ps.idx <= 0) { toast('已经是第一题'); return; }
  stopLinePreview();
  stopSpeech();
  ps.idx--;
  ps.flipped = false;
  render();
}

let swipeLock = false;
let suppressCardClick = false;
let navigationTimer = null;

function cancelNavigation() {
  clearTimeout(navigationTimer);
  swipeLock = false;
  $('#pr-card').classList.remove('pr-swipe-left', 'pr-swipe-right', 'pr-slide-in-right', 'pr-slide-in-left');
}

function navigate(forward) {
  if (swipeLock || ps.saving || ps.loading || !cur()) return;
  if (!forward && ps.idx <= 0) return toast('已经是第一题');
  const ms = motionDelay(300, { setting: state.settings.motion, reduce: prefersReducedMotion() });
  if (!ms) { forward ? next() : prev(); return; }
  swipeLock = true;
  const card = $('#pr-card');
  card.classList.add(forward ? 'pr-swipe-left' : 'pr-swipe-right');
  navigationTimer = setTimeout(() => {
    forward ? next() : prev();
    card.classList.remove('pr-swipe-left', 'pr-swipe-right');
    card.classList.add(forward ? 'pr-slide-in-right' : 'pr-slide-in-left');
    navigationTimer = setTimeout(() => {
      card.classList.remove('pr-slide-in-right', 'pr-slide-in-left');
      swipeLock = false;
    }, ms);
  }, ms);
}

function bindCardSwipe() {
  const card = $('#pr-card');
  let start = null;
  card.addEventListener('touchstart', (ev) => {
    start = ev.touches.length === 1
      ? { x: ev.touches[0].screenX, y: ev.touches[0].screenY } : null;
  }, { passive: true });
  card.addEventListener('touchcancel', () => { start = null; }, { passive: true });
  card.addEventListener('touchend', (ev) => {
    const origin = start;
    start = null;
    if (!origin || swipeLock || !cur() || ev.touches.length || !ev.changedTouches.length) return;
    const dx = ev.changedTouches[0].screenX - origin.x;
    const dy = ev.changedTouches[0].screenY - origin.y;
    if (Math.abs(dx) < 50 || Math.abs(dx) <= Math.abs(dy)) return;
    suppressCardClick = true;
    setTimeout(() => { suppressCardClick = false; }, 400);
    navigate(dx < 0);
  }, { passive: true });
}

function flip() {
  if (!cur() || swipeLock) return;
  ps.flipped = !ps.flipped;
  render({ animate: true });
}

function updateProgress() {
  const e = cur();
  const total = ps.deck?.total || ps.entries.length;
  const remaining = ps.deck ? ps.deck.remaining : 0;
  $('#pr-progress').textContent = e
    ? `第 ${ps.idx + 1} 题 · 本轮剩 ${remaining} / ${total} 次`
    : '';
  $('#pr-prev').disabled = ps.idx <= 0;
  $('#pr-next').disabled = !e;
}

function render(opts = {}) {
  const e = cur();
  const front = $('#pr-front');
  const back = $('#pr-back');
  const card = $('#pr-card');
  $('#pr-review').hidden = !e;
  $('#pr-wrong').disabled = ps.saving || !e;
  $('#pr-remove').disabled = ps.saving || !e;
  $('#pr-known').disabled = ps.saving || !e?.mistake;
  $('#pr-wrong').textContent = e?.mistake ? `再次记不住（已错 ${e.mistakeCount || 1} 次）` : '记不住 · 加入错题本';
  updateProgress();
  if (!e) {
    front.replaceChildren();
    back.replaceChildren();
    card.classList.remove('flipped');
    return;
  }

  front.replaceChildren(
    speakButton(state.settings.songLang === 'ja' ? (e.k || e.base || e.t) : (e.base || e.t), e),
    h('div', { class: 'pr-word', lang: 'ja', html: cardFrontHTML(e, script(), escapeHTML) }),
    h('div', { class: 'pr-hint muted small', text: '点击卡片 / 空格 翻面' }),
  );
  back.replaceChildren(...backParts(e));
  applyFaces(card, front, back, !!opts.animate);
  refreshAiBox();
}

function recordStudied(entry) {
  if (!entry || entry.studiedAt || entry.excluded) return;
  api.markVocabStudied(entry).then(({ studiedAt }) => { entry.studiedAt = studiedAt; })
    .catch(error => toast(`学习记录保存失败：${error.message}`, { error: true }));
}

async function removeWord() {
  const entry = cur();
  if (!entry || ps.saving || ps.loading || swipeLock) return;
  if (!confirm(`将「${entry.t}」移出单词本？所有歌曲的单词本和练习都将隐藏此词，歌词不受影响。可在单词本「已移除的词」中恢复。`)) return;
  ps.saving = true;
  render();
  try {
    await api.saveVocabNotes([{ surface: entry.t, kana: entry.k, romaji: entry.r, excluded: true }]);
    ps.entries = ps.entries.filter(e => e.t !== entry.t);
    restart();
    bus.emit('vocab:notes-changed', { source: 'practice' });
    toast('已移出单词本，可在「已移除的词」中恢复');
  } catch (error) {
    toast(`移除失败：${error.message}`, { error: true });
  } finally {
    ps.saving = false;
    render();
  }
}

async function markMistake(mistake) {
  const entry = cur();
  if (!entry || ps.saving || ps.loading || swipeLock) return;
  ps.saving = true;
  render();
  try {
    await api.saveVocabNotes([{ surface: entry.t, kana: entry.k, romaji: entry.r, mistake }]);
    entry.mistake = mistake;
    if (mistake) entry.mistakeCount = (entry.mistakeCount || 0) + 1;
    if (!mistake && ps.scope === 'mistakes') {
      ps.entries = ps.entries.filter(e => e.t !== entry.t);
      restart();
    }
    bus.emit('vocab:notes-changed', { source: 'practice' });
    toast(mistake ? '已加入错题本，可在题目范围中选择复习' : '已移出错题本');
  } catch (error) {
    toast(`保存失败：${error.message}`, { error: true });
  } finally {
    ps.saving = false;
    render();
  }
}

  /** 动效时长：关掉「界面动效」或系统要求减弱动态效果时直接返回 0（瞬时切换）。 */
function flipMs() {
  return motionDelay(FLIP_MS, { setting: state.settings.motion, reduce: prefersReducedMotion() });
}

/**
   * 同步翻面状态。两面始终留在布局里（背面靠 3D 旋转的 backface-visibility 遮住，
   * 什么时候收起交给 CSS 的 visibility 延迟），所以卡片高度恒取较高的一面、翻面不跳动；
   * aria-hidden 跟着状态走，读屏软件只会读到当前这一面。
   * 连续快速点击时只改 .flipped，rotateY 过渡会从中途的角度平滑折返，不会错位。
 */
function applyFaces(card, front, back, animate) {
  const want = ps.flipped;
  const ms = animate ? flipMs() : 0;
  front.setAttribute('aria-hidden', String(want));
  back.setAttribute('aria-hidden', String(!want));
  front.inert = want;
  back.inert = !want;
    if (!ms) card.classList.add('no-flip');
    // 内容刚被 replaceChildren 重建，先让浏览器落一次样式，rotateY 的过渡才会真正播放
    void card.offsetWidth;
    card.classList.toggle('flipped', want);
  if (!ms) {
    void card.offsetWidth;
    card.classList.remove('no-flip');
  }
}

function speakButton(text, entry) {
  const btn = h('button', { type: 'button', class: 'btn small ghost pr-say', text: '🔊', title: '朗读单词', 'aria-label': '朗读单词' });
  btn.addEventListener('click', async (ev) => { ev.stopPropagation(); stopLinePreview(); if (await speak(text)) recordStudied(entry); });
  return btn;
}

function backParts(e) {
  const meanings = h('div', { class: 'pr-mean' },
    h('span', { class: 'pr-mean-text', lang: 'zh-CN', text: e.meaning || '还没有释义' }),
    e.meaning ? h('span', { class: `vb-src ${e.meaningSource || ''}`, text: sourceLabel(e.meaningSource) }) : null,
    canFillMeaning(e) ? aiMeaningButton(e) : null);

  const songTitles = (e.songs || []).map(s => s.title).filter(Boolean);
  const examples = (e.examples || []).slice(0, 3).map(x => {
    const btn = h('button', { type: 'button', class: 'pr-ex', title: '播放这一句原曲', lang: 'ja' });
    btn.innerHTML = highlightForm(x.text, x.form || e.t) + (x.zh ? `<span class="pr-ex-zh">${escapeHTML(x.zh)}</span>` : '');
    btn.addEventListener('click', async (ev) => {
      ev.stopPropagation();
      stopSpeech();
      try { await playLinePreview(x.songId, x.lineId); }
      catch (error) { toast(`播放这句失败：${error.message}`, { error: true }); }
    });
    return btn;
  });

  return [
    h('div', { class: 'pr-head' },
      h('span', { class: 'pr-word-sm', lang: 'ja', html: wordFuriganaHTML(e, script(), escapeHTML) }),
      speakButton(state.settings.songLang === 'ja' ? (e.k || e.base || e.t) : (e.base || e.t), e)),
    meanings,
    h('div', { class: 'pr-reads' },
      h('span', { class: 'vb-kana', lang: 'ja', title: '平假名（上方为罗马音）', html: hiraReadHTML(e, escapeHTML) }),
      h('span', { class: 'vb-kana kata', lang: 'ja', title: '片假名', text: kataReadText(e) })),
    h('div', { class: 'pr-section-title', text: '出处歌词' }),
    songTitles.length ? h('div', { class: 'pr-songs muted small', text: '出自：' + songTitles.join('、') }) : null,
    examples.length ? h('div', { class: 'pr-exs' }, ...examples) : h('div', { class: 'muted small', text: '没有例句' }),
    h('div', { class: 'pr-ai' }),
  ].filter(Boolean);
}

function aiMeaningButton(e) {
  const btn = h('button', { type: 'button', class: 'btn small ai-btn', text: e.meaning ? 'AI 校准' : 'AI 释义' });
  btn.addEventListener('click', async (ev) => {
    ev.stopPropagation();
    const cfg = aiConfigOrGuide();
    if (!cfg) return;
    btn.disabled = true;
    btn.textContent = '生成中…';
    try {
      const text = await requestWordMeaning(cfg, e);
      if (!canFillMeaning(e)) { render(); return; }
      await api.saveVocabNotes([{ surface: e.t, kana: e.k, meaning: text, source: 'ai' }]);
      const note = (await api.settings()).vocabNotes[e.t];
      e.meaning = note.meaning;
      e.meaningSource = note.source;
      render();
    } catch (err) {
      toast('AI 释义失败：' + err.message, { error: true });
      btn.disabled = false;
      btn.textContent = e.meaning ? 'AI 校准' : 'AI 释义';
    }
  });
  return btn;
}

function analysisBox(e) {
  const box = h('div', { class: 'pr-ai-body' });
  const cached = ps.analysis.get(analysisKey(e)) || { data: cachedWordAnalysis(e) };
  if (cached?.loading) {
    box.append(h('div', { class: 'muted small', text: 'AI 正在分析…' }));
    return box;
  }
  if (cached?.error) {
    box.append(
      h('div', { class: 'error small', text: cached.error }),
      analysisButton(e, '重试（优先复用缓存）'),
    );
    return box;
  }
  if (cached?.data) {
    const d = cached.data;
    if (d.pos) box.append(row('词性', d.pos));
    if (d.meaning) box.append(row('含义', d.meaning));
    if (d.usages?.length) {
      const list = h('div', { class: 'pr-ai-usages' });
      for (const u of d.usages) {
        list.append(h('div', { class: 'pr-ai-usage', lang: 'ja' },
          h('span', { text: u.jp }),
          u.kana ? h('span', { class: 'muted small', text: `（${u.kana}）` }) : null,
          u.zh ? h('div', { class: 'muted small', lang: 'zh-CN', text: u.zh }) : null));
      }
      box.append(row('例句', list));
    }
    if (d.nuance) box.append(row('区别', d.nuance));
    if (d.tip) box.append(row('记忆', d.tip));
    box.append(h('div', { class: 'muted small', text: '已保存到本机；开启云同步后可跨设备复用。讲解沿用首次生成的上下文。' }),
      analysisButton(e, '重新分析（消耗 Token）', true));
    return box;
  }
  box.append(analysisButton(e, 'AI 分析'));
  return box;
}

function row(label, value) {
  return h('div', { class: 'pr-ai-row' },
    h('span', { class: 'pr-ai-label muted small', text: label }),
    h('div', { class: 'pr-ai-value' }, typeof value === 'string' ? document.createTextNode(value) : value));
}

const analysisKey = e => JSON.stringify([e.t, e.k || '']);

function analysisButton(e, text, refresh = false) {
  const btn = h('button', { type: 'button', class: 'btn small ai-btn', text });
  btn.addEventListener('click', (ev) => { ev.stopPropagation(); return analyze(e, refresh); });
  return btn;
}

async function analyze(e, refresh = false) {
  if (refresh && !confirm('重新分析会再次调用 AI 并消耗 Token，替换已保存的讲解。继续吗？')) return;
  const cfg = aiConfigOrGuide();
  if (!cfg) return;
  const key = analysisKey(e);
  if (ps.analysis.get(key)?.loading) return;
  ps.analysis.set(key, { loading: true });
  if (cur() === e) refreshAiBox();
  try {
    const data = await getWordAnalysis(cfg, e, { refresh });
    const note = (await api.settings()).vocabNotes?.[e.t];
    Object.assign(e, { analysis: note?.analysis, meaning: note?.meaning || e.meaning, meaningSource: note?.source || e.meaningSource });
    ps.analysis.set(key, { data });
  } catch (err) {
    ps.analysis.set(key, { error: 'AI 分析或保存失败：' + err.message });
  } finally {
    if (cur() === e) render();
  }
}

function refreshAiBox() {
  const e = cur();
  const box = $('#pr-back .pr-ai');
  if (!e || !box) return;
  box.replaceChildren(analysisBox(e));
}

function initVoice() {
  const sel = $('#pr-voice');
  sel.replaceChildren(...Object.entries(VOICES).map(([k, v]) => h('option', { value: k, text: v.label })));
  sel.value = state.settings.voice || 'cn-default';
  sel.addEventListener('change', () => bus.emit('settings:patch', { voice: sel.value }));
}

/** 设置变更后同步音色下拉（main.js 在应用设置时调用） */
export function syncPracticeVoice() {
  const sel = $('#pr-voice');
  if (sel) sel.value = state.settings.voice || 'cn-default';
}

export function initPractice() {
  initVoice();
  $('#pr-card').addEventListener('click', () => {
    if (suppressCardClick) { suppressCardClick = false; return; }
    flip();
  });
  bindCardSwipe();
  $('#pr-next').addEventListener('click', () => navigate(true));
  $('#pr-prev').addEventListener('click', () => navigate(false));
  $('#pr-wrong').addEventListener('click', () => markMistake(true));
  $('#pr-known').addEventListener('click', () => markMistake(false));
  $('#pr-collect').addEventListener('click', () => {
    if (cur()) openWordCollections(cur()).catch(error => toast(error.message, { error: true }));
  });
  $('#pr-remove').addEventListener('click', removeWord);
  $('#pr-restart').addEventListener('click', () => { if (ps.entries.length) restart(); else loadPracticeVocab(); });
  $('#pr-scope').addEventListener('change', (ev) => { ps.scope = ev.target.value; cancelNavigation(); return loadPracticeVocab(); });
  document.addEventListener('keydown', (ev) => {
    if (state.appMode !== 'practice' || ev.ctrlKey || ev.metaKey || ev.altKey) return;
    const t = ev.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
    if (document.querySelector('dialog[open]')) return;
    if ((ev.key === ' ' || ev.code === 'Space' || ev.key === 'Enter') && t?.tagName !== 'BUTTON') { ev.preventDefault(); flip(); }
    else if (ev.key === 'ArrowRight') { ev.preventDefault(); navigate(true); }
    else if (ev.key === 'ArrowLeft') { ev.preventDefault(); navigate(false); }
    else if (ev.key.toLowerCase() === 'm' && !ev.repeat) { ev.preventDefault(); markMistake(true); }
  });
  bus.on('song:opened', () => { if (state.appMode === 'practice' && ps.scope === 'song') loadPracticeVocab(); });
  bus.on('song:changed', debounce(() => {
    if (state.appMode === 'practice' && ps.scope === 'song') loadPracticeVocab();
  }, 800));
  bus.on('vocab:notes-changed', ({ source } = {}) => {
    if (source !== 'practice' && state.appMode === 'practice') loadPracticeVocab();
  });
  bus.on('cloud:config-applied', () => ps.analysis.clear());
}