// 单词本：自动从歌词整理单词（vocab-core.js 按 line.words 统计，始终跟随你对分词 / 读音的编辑），
// 显示 平假名 / 片假名 / 罗马音 / 原形 / 释义 / 例句；释义可机器翻译（api.online.translate 的 MyMemory 路径）
// 或由 AI 校准机翻（复用 ai.js 的配置），手动和已有 AI 释义不会被覆盖。
// 笔记存进设置（vocabNotes），随云同步传播。
import { $, h, escapeHTML, toast, bus, debounce, downloadText } from './util.js';
import { state } from './state.js';
import { api } from './api.js';
import { toHiragana, toKatakana } from './kana.js';
import { wordFuriganaHTML, hiraReadHTML, kataReadText } from './word-card.js';
import { dictionaryForms } from './analyzer.js';
import { mountWordRows, releaseWordRows } from './vocab-window.js';
import { speak } from './tts.js';
import { highlightForm, jumpToLine } from './line-jump.js';
import { loadConfig, openAiSettings } from './ai.js';
import { requestWordMeaning } from './ai-client.js';
import { canFillMeaning, meaningTargets, sourceLabel } from './ai-word-core.js';
import { filterVocabScope } from './vocab-core.js';
import { syncVocabScopes, openWordCollections, openNewCollection } from './vocab-lists.js';

const AI_CONCURRENCY = 3;
const baseForms = new Map();
const kanaSort = new Intl.Collator('ja');

function supplyBase(e) {
  if (e.base) return;
  const b = baseForms.get(e.t);
  if (b) Object.assign(e, b);
}

export function closeVocab() {
  vs.loadId++;
  vs.controller?.abort();
  vs.loading = false;
  releaseWordRows();
  $('#vb-list').replaceChildren();
}

const vs = {
  entries: [],
  scope: 'song',
  loadId: 0,
  loading: false,
  translating: false,
  autoTried: new Set(),   // 本次会话已自动翻译过的歌曲
  aiRun: null,            // { aborted, done, total }
};

function scopeSongId() {
  return vs.scope === 'song' ? state.song?.id : 'all';
}

export async function openVocab() {
  if (vs.scope === 'song' && !state.song) vs.scope = 'all';
  await syncVocabScopes();
  if (state.appMode !== 'vocab') return;
  $('#vb-scope').value = vs.scope;
  await loadVocab();
}

async function loadVocab() {
  const loadId = ++vs.loadId;
  vs.controller?.abort();
  vs.controller = new AbortController();
  const { signal } = vs.controller;
  releaseWordRows();
  const sid = scopeSongId();
  if (!sid) { vs.loading = false; renderVocab(); return; }
  vs.loading = true;
  $('#vb-list').replaceChildren(h('div', { class: 'muted pad', text: '正在整理单词…' }));
  try {
    const res = await api.vocab(sid, { includeExcluded: vs.scope === 'excluded', signal });
    if (loadId !== vs.loadId) return;
    vs.entries = res.entries || [];
  } catch (e) {
    if (loadId !== vs.loadId) return;
    $('#vb-list').replaceChildren(h('div', { class: 'error pad', text: '加载失败：' + e.message }));
    vs.loading = false;
    return;
  }
  vs.loading = false;
  renderVocab(); // 先显示已有词条，词典下载不会挡住列表
  // 首屏优先。没有进入视口的词也分批补原形，供搜索、翻译与导出使用。
  try {
    for (let i=0;i<vs.entries.length;i+=96) {
      const batch=vs.entries.slice(i,i+96);
      const missing=batch.filter(e=>!e.base && !baseForms.has(e.t)).map(e=>e.t);
      if(missing.length){
        const forms=await dictionaryForms(missing);
        if(signal.aborted || loadId!==vs.loadId) return;
        missing.forEach((word,index)=>{
          if(baseForms.size>=20000) baseForms.delete(baseForms.keys().next().value);
          baseForms.set(word,forms[index]);
        });
      }
      batch.forEach(supplyBase);
      for(const row of $('#vb-list').querySelectorAll('.vb-row')) row.refreshBase?.();
    }
  } catch {}
  if (loadId !== vs.loadId) return;
  if ($('#vb-filter').value && !$('#vb-list').contains(document.activeElement)) renderVocab();
  // 当前歌曲第一次打开单词本：自动补全缺失的释义
  if (vs.scope === 'song' && sid && !vs.autoTried.has(sid)) {
    vs.autoTried.add(sid);
    const missing = vs.entries.filter(e => !e.meaning).length;
    if (missing && missing <= 200) translateMissing({ auto: true });
  }
}

function filtered() {
  const q = $('#vb-filter').value.trim().toLowerCase();
  let list = filterVocabScope(vs.entries, vs.scope);
  if (q) {
    const qh = toHiragana(q);
    list = list.filter(e => [e.t, e.k, toHiragana(e.k), e.r, e.base, e.meaning, ...(e.forms || [])]
      .some(x => x && (String(x).toLowerCase().includes(q) || toHiragana(String(x)).includes(qh))));
  }
  const sort = $('#vb-sort').value;
  const arr = [...list];
  if (sort === 'count') arr.sort((a, b) => b.count - a.count);
  else if (sort === 'kana') {
    const keys = new Map(arr.map(e => [e, toHiragana(e.k || e.t)]));
    arr.sort((a, b) => kanaSort.compare(keys.get(a), keys.get(b)));
  }
  return arr;
}

function renderVocab() {
  if (state.appMode !== 'vocab' || vs.loading) return;
  releaseWordRows();
  syncAiFillButton();
  const box = $('#vb-list');
  if (vs.scope === 'song' && !state.song) {
    box.replaceChildren(h('div', { class: 'muted pad', text: '还没有打开歌曲。可以在上方切换到「全部歌曲」。' }));
    $('#vb-count').textContent = '';
    return;
  }
  const list = filtered();
  const missing = list.filter(e => !e.meaning).length;
  $('#vb-count').textContent = `${list.length} 个单词` + (missing ? ` · ${missing} 个缺释义` : '');
  $('#vb-translate').disabled = vs.translating || !missing;
  if (!list.length) {
    box.replaceChildren(h('div', { class: 'muted pad', text: vs.scope === 'excluded' ? '没有已移除的单词。'
      : vs.scope === 'studied' ? '还没有学习记录。展示练习卡片或成功朗读单词后，会自动加入这里。'
      : vs.scope === 'mistakes' ? '错题本为空，在练习中点击「记不住」即可加入。'
      : vs.scope.startsWith('collection:') || vs.scope === 'starred' ? '没有匹配的单词。可切换到全部歌曲，点击 ☆ 收藏并选择词库。'
      : vs.entries.length ? '没有匹配的单词' : '这首歌还没有可整理的单词（歌词分析完成后会自动出现）' }));
    return;
  }
  mountWordRows(box, list, entryRow);
}

function entryRow(e) {
  supplyBase(e);
  const script = state.settings.kanaScript || 'hiragana';
  const row = h('div', { class: 'vb-row', dataset: { t: e.t } });
  const chooseCollection = () => openWordCollections(e).catch(err => toast(err.message, { error: true }));
  const star = h('button', { type: 'button', class: `vb-star${e.starred ? ' on' : ''}`,
    title: '收藏 / 选择词库', 'aria-label': `收藏 / 选择词库：${e.t}`, text: e.starred ? '★' : '☆' });
  star.addEventListener('click', chooseCollection);
  const word = h('button', { type: 'button', class: 'vb-word vb-word-open', lang: 'ja',
    title: '选择所属词库', html: wordFuriganaHTML(e, script, escapeHTML) });
  word.addEventListener('click', chooseCollection);
  const say = h('button', { type: 'button', class: 'tool', title: '朗读', html: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" fill="currentColor" stroke="none"/><path d="M15.5 9a4 4 0 0 1 0 6"/></svg>' });
  say.addEventListener('click', async () => {
    if (!await speak(state.settings.songLang === 'ja' ? (e.k || e.base || e.t) : (e.base || e.t))) return;
    try {
      const { studiedAt } = await api.markVocabStudied(e);
      e.studiedAt = studiedAt;
    } catch (error) { toast(`学习记录保存失败：${error.message}`, { error: true }); }
  });
  const restore = e.excluded ? h('button', { type: 'button', class: 'btn small ghost', text: '恢复到单词本' }) : null;
  restore?.addEventListener('click', async () => {
    restore.disabled = true;
    try {
      await api.saveVocabNotes([{ surface: e.t, excluded: false }]);
      bus.emit('vocab:notes-changed');
    } catch (error) {
      toast(`恢复失败：${error.message}`, { error: true });
      restore.disabled = false;
    }
  });

  const meaning = h('input', { class: 'input vb-mean', value: e.meaning || '', placeholder: '释义（可编辑，自动保存）', lang: 'zh-CN' });
    const tag = h('span', { class: `vb-src ${e.meaningSource || ''}`, text: e.meaning ? sourceLabel(e.meaningSource) : '' });
  let saveTimer;
  const commit = () => {
    if (!saveTimer) return;
    clearTimeout(saveTimer);
    saveTimer = null;
    saveNote(e, { meaning: meaning.value.trim(), source:'user' });
  };
  meaning.addEventListener('blur', commit);
  meaning.addEventListener('input', () => {
    e.meaning = meaning.value.trim();
    e.meaningSource = 'user';
    tag.textContent = e.meaning ? '手动' : '';
    tag.className = 'vb-src user';
    aiOne.disabled = true;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(commit, 600);
  });

  const aiOne = h('button', {
      type: 'button', class: 'tool vb-ai-one', title: '用 AI 补全或校准机翻释义',
      html: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M12 3.5l1.6 4.2 4.2 1.6-4.2 1.6L12 15.1l-1.6-4.2L6.2 9.3l4.2-1.6z"/><path d="M18 15l.8 2.1 2.2.8-2.2.8L18 21l-.8-2.3-2.2-.8 2.2-.8z"/></svg>',
    });
  aiOne.disabled = !canFillMeaning(e);
  if (!canFillMeaning(e)) aiOne.title = e.meaning ? '已有释义（AI 不会覆盖）' : '手动释义不会被覆盖';
  aiOne.addEventListener('click', () => fillOneMeaning(e, aiOne));

  const examples = (e.examples || []).map(x => {
    const a = h('button', { type: 'button', class: 'vb-ex', title: '跳到这句歌词', lang: 'ja' });
    a.innerHTML = highlightForm(x.text, x.form || e.t) + (x.zh ? `<span class="vb-ex-zh">${escapeHTML(x.zh)}</span>` : '');
    a.addEventListener('click', () => jumpToLine(x.songId, x.lineId));
    return a;
  });
  const songs = vs.scope !== 'song' && e.songs?.length
    ? h('div', { class: 'vb-songs muted small', text: '出自：' + e.songs.map(s => s.title).join('、') }) : null;

  const parts = [
    h('div', { class: 'vb-head' },
      star,
      word,
      say,
      restore,
      h('span', { class: 'vb-count muted small', text: `×${e.count}` }),
      e.edited ? h('span', { class: 'badge edit', title: '读音来自你编辑过的歌词', text: '已编辑' }) : null),
    e.mistake ? h('div', { class: 'muted small', text: `错题本 · 已错 ${e.mistakeCount || 1} 次` }) : null,
    h('div', { class: 'vb-read' },
      h('span', { class: 'vb-kana', lang: 'ja', title: '平假名（上方为罗马音）', html: hiraReadHTML(e, escapeHTML) }),
      h('span', { class: 'vb-kana kata', lang: 'ja', title: '片假名', text: kataReadText(e) })),
    (e.base || (e.altReadings?.length) || (e.forms?.length))
      ? h('div', { class: 'vb-extra muted small', lang: 'ja' },
        e.base ? h('span', { html: `原形：<b>${escapeHTML(e.base)}</b>（${escapeHTML(toHiragana(e.baseKana || ''))}）` }) : null,
        e.altReadings?.length ? h('span', { text: `其它读法：${e.altReadings.join('、')}` }) : null,
        e.forms?.length ? h('span', { text: `歌词中：${e.forms.join('、')}` }) : null)
      : null,
    h('div', { class: 'vb-mean-row' }, meaning, tag, aiOne),
    examples.length ? h('div', { class: 'vb-exs' }, ...examples) : null,
    songs,
  ];
  row.append(...parts.filter(Boolean));
  if (!e.base) {
    row.refreshBase = () => {
      if (!e.base) return;
      delete row.refreshBase;
      let extra = row.querySelector('.vb-extra');
      if (!extra) {
        extra = h('div', {class:'vb-extra muted small', lang:'ja'});
        row.querySelector('.vb-read').after(extra);
      }
      extra.prepend(h('span', {text: `原形：${e.base}（${toHiragana(e.baseKana || '')}）`}));
    };
  }
  return row;
}

async function saveNote(e, fields) {
  try {
    await api.saveVocabNotes([{ surface: e.t, kana: e.k, ...fields }]);
  } catch (err) {
    toast('保存失败：' + err.message, { error: true });
  }
}

/** 批量机器翻译缺失的释义（动词 / 形容词用原形翻译，结果更像词典释义） */
async function translateMissing({ auto = false } = {}) {
  if (vs.translating) return;
  if (vs.aiRun) { if (!auto) toast('正在用 AI 补全释义，请先停止'); return; }
  const todo = filtered().filter(e => !e.meaning);
  if (!todo.length) { if (!auto) toast('所有单词都已有释义'); return; }
  vs.translating = true;
  $('#vb-translate').disabled = true;
  const status = $('#vb-status');
  let done = 0;
  try {
    for (let i = 0; i < todo.length; i += 10) {
      const chunk = todo.slice(i, i + 10);
      status.textContent = `正在翻译释义 ${done}/${todo.length}…（MyMemory 免费接口，较慢）`;
      const res = await api.online.translate(chunk.map(e => e.base || e.t));
      const items = [];
      chunk.forEach((e, j) => {
        const m = String(res.results?.[j] || '').trim();
        if (m && !e.meaning) {
          items.push({ surface: e.t, kana: e.k, meaning: m, source: 'auto' });
        }
      });
      if (items.length) {
        await api.saveVocabNotes(items);
        const { vocabNotes } = await api.settings();
        for (const e of chunk) {
          if (e.meaningSource === 'user') continue;
          const note = vocabNotes[e.t];
          if (note) { e.meaning = note.meaning; e.meaningSource = note.source; }
        }
      }
      done += chunk.length;
      if ($('#vocab').offsetParent) renderVocab();
    }
    status.textContent = `释义已补全 ${done} 个（机翻仅供参考，可直接修改）`;
  } catch (e) {
    status.textContent = '翻译失败：' + e.message + (auto ? '（可稍后点「补全释义」重试）' : '');
  } finally {
    vs.translating = false;
    renderVocab();
  }
}

/** AI 是否已配置；未配置时引导到 #dlg-ai */
function aiConfigOrGuide() {
  const cfg = loadConfig();
  if (!cfg.apiKey) {
    toast('请先填写 AI API Key');
    openAiSettings();
    return null;
  }
  return cfg;
}

async function requestMeaning(cfg, e, signal) {
  return requestWordMeaning(cfg, e, { signal });
}

/** 单条 AI 补全或校准机翻释义；手动和已有 AI 释义不动。 */
async function fillOneMeaning(e, btn = null) {
  if (!canFillMeaning(e)) return toast('手动或已有 AI 释义不会被覆盖');
  const cfg = aiConfigOrGuide();
  if (!cfg) return;
  const status = $('#vb-status');
  status.classList.remove('error');
  status.textContent = `正在用 AI 补全「${e.t}」…`;
  if (btn) btn.disabled = true;
  try {
    const text = await requestMeaning(cfg, e);
    if (!canFillMeaning(e)) {
      status.textContent = `「${e.t}」的释义已修改，保留现有内容`;
      return;
    }
    await api.saveVocabNotes([{ surface: e.t, kana: e.k, meaning: text, source: 'ai' }]);
    const note = (await api.settings()).vocabNotes[e.t];
    e.meaning = note.meaning;
    e.meaningSource = note.source;
    status.textContent = note.source === 'ai'
      ? `「${e.t}」的释义：${e.meaning}` : `「${e.t}」的释义已修改，保留现有内容`;
    renderVocab();
  } catch (err) {
    status.classList.add('error');
    status.textContent = 'AI 释义失败：' + err.message;
  } finally {
    if (btn) btn.disabled = !canFillMeaning(e);
  }
}

/** 批量 AI 补全（并发上限 AI_CONCURRENCY，按钮再点一次 = 停止） */
async function aiFillMissing() {
  if (vs.aiRun) { vs.aiRun.aborted = true; vs.aiRun.ctrl.abort(); return; }
  if (vs.translating) return toast('正在机翻释义，请等它结束');
  const todo = meaningTargets(filtered());
  if (!todo.length) return toast('当前列表没有空释义或可校准的机翻');
  const cfg = aiConfigOrGuide();
  if (!cfg) return;
  const run = { aborted: false, done: 0, failed: 0, total: todo.length, ctrl: new AbortController(), lastError: '' };
  vs.aiRun = run;
  const status = $('#vb-status');
  status.classList.remove('error');
  renderVocab();
  const say = () => {
    status.textContent = `AI 补全释义 ${run.done}/${run.total}…` + (run.failed ? `（${run.failed} 个失败）` : '');
  };
  say();
  let cursor = 0;
  const worker = async () => {
    while (!run.aborted && cursor < todo.length) {
      const e = todo[cursor++];
      if (!canFillMeaning(e)) continue;
      try {
        const text = await requestMeaning(cfg, e, run.ctrl.signal);
        if (run.aborted) return;
        if (!canFillMeaning(e)) continue;
        await api.saveVocabNotes([{ surface: e.t, kana: e.k, meaning: text, source: 'ai' }]);
        const note = (await api.settings()).vocabNotes[e.t];
        e.meaning = note.meaning;
        e.meaningSource = note.source;
        run.done++;
      } catch (err) {
        if (run.aborted || err.message === '已取消') return;
        run.failed++;
        run.lastError = err.message;
      }
      say();
    }
  };
  try {
    const n = Math.min(AI_CONCURRENCY, todo.length);
    await Promise.all(Array.from({ length: n }, worker));
  } finally {
    vs.aiRun = null;
    renderVocab();
  }
  if (run.aborted) {
    status.textContent = `已停止，本次 AI 补全 ${run.done} 个`;
  } else if (run.failed) {
    status.classList.add('error');
    status.textContent = `AI 补全 ${run.done} 个，${run.failed} 个失败：${run.lastError}`;
  } else {
    status.textContent = `AI 已补全 ${run.done} 个释义（可手动修改，修改后标记为「手动」）`;
  }
}

function syncAiFillButton() {
  const btn = $('#vb-ai-fill');
  if (!btn) return;
  const running = !!vs.aiRun;
  btn.textContent = running ? '停止 AI 补全' : 'AI 补全 / 校准释义';
  btn.classList.toggle('on', running);
  btn.disabled = !running && vs.translating;
}

function exportCsv() {
  const rows = [['词', '平假名', '片假名', '罗马音', '原形', '释义', '出现次数', '例句']];
  for (const e of filtered()) {
    rows.push([e.t, toHiragana(e.k || ''), toKatakana(e.k || ''), e.r || '', e.base || '', e.meaning || '', String(e.count),
      e.examples?.[0]?.text || '']);
  }
  const csv = '﻿' + rows.map(r => r.map(c => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\r\n');
  const name = vs.scope === 'song' && state.song ? `单词本-${state.song.title}.csv` : '单词本.csv';
  downloadText(name, csv, 'text/csv;charset=utf-8');
}

export function initVocab() {
  const tools = $('.vb-tools');
  document.addEventListener('click', e => {
    if (!tools.contains(e.target) || e.target.closest('.vb-actions button')) tools.open = false;
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && tools.open) {
      tools.open = false;
      tools.querySelector('summary').focus();
    }
  });

  $('#vb-scope').addEventListener('change', (e) => { vs.scope = e.target.value; loadVocab(); });
  const showFirst = () => { $('#vocab').scrollTop = 0; renderVocab(); };
  $('#vb-filter').addEventListener('input', debounce(showFirst, 120));
  $('#vb-sort').addEventListener('change', showFirst);
  $('#vb-refresh').addEventListener('click', loadVocab);
  $('#vb-new-list').addEventListener('click', openNewCollection);
  $('#vb-translate').addEventListener('click', () => translateMissing());
  $('#vb-ai-fill').addEventListener('click', aiFillMissing);
  $('#vb-export').addEventListener('click', exportCsv);
  bus.on('song:opened', () => { if (document.body.dataset.app === 'vocab' && vs.scope === 'song') loadVocab(); });
  bus.on('vocab:notes-changed', () => { if (document.body.dataset.app === 'vocab') loadVocab(); });
}
