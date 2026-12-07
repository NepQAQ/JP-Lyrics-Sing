// AI 校对读音 / 罗马音：设置、请求 OpenAI 兼容接口、展示建议并由用户确认应用。
// 浏览器直连用户自己配置的 AI 服务；API Key 只保存在本机浏览器，不进云同步 / 导出。
import { $, h, toast, bus } from './util.js';
import { state, lineById } from './state.js';
import { api } from './api.js';
import { renderLineContent } from './render.js';
import { isWordMarks } from './english.js';
import {
  REVIEW_PROMPT, buildReviewInput, parseAiJson, validateSuggestions, applySuggestions, chatEndpoint,
} from './ai-review.js';

const CONFIG_KEY = 'jls-ai-config';
const KEY_KEY = 'jls-ai-key';
const TIMEOUT_MS = 90_000;
const DEFAULTS = { baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat', remember: false };

export function loadConfig() {
  let cfg = {};
  try { cfg = JSON.parse(localStorage.getItem(CONFIG_KEY) || '{}') || {}; } catch { /* ignore */ }
  const c = { ...DEFAULTS, ...cfg };
  c.apiKey = (c.remember ? localStorage.getItem(KEY_KEY) : sessionStorage.getItem(KEY_KEY)) || '';
  return c;
}

export function saveConfig({ baseUrl, model, apiKey, remember }) {
  localStorage.setItem(CONFIG_KEY, JSON.stringify({ baseUrl, model, remember: !!remember }));
  localStorage.removeItem(KEY_KEY);
  sessionStorage.removeItem(KEY_KEY);
  if (apiKey) (remember ? localStorage : sessionStorage).setItem(KEY_KEY, apiKey);
}

function readForm() {
  return {
    baseUrl: $('#ai-base').value.trim() || DEFAULTS.baseUrl,
    model: $('#ai-model').value.trim() || DEFAULTS.model,
    apiKey: $('#ai-key').value.trim(),
    remember: $('#ai-remember').checked,
  };
}

function httpError(status, detail) {
  const map = {
    400: '请求被拒绝：模型名错误或不支持 JSON 输出',
    401: 'API Key 无效',
    402: 'AI 账户余额不足',
    403: '没有权限访问该模型',
    404: '接口地址或模型不存在',
    429: '请求太频繁或额度用尽，请稍后再试',
  };
  const msg = map[status] || (status >= 500 ? 'AI 服务暂时不可用' : `AI 请求失败（HTTP ${status}）`);
  return new Error(detail ? `${msg}：${detail}` : msg);
}

let controller = null;

async function chat(cfg, messages, { maxTokens = 4000 } = {}) {
  const url = chatEndpoint(cfg.baseUrl);
  if (!cfg.apiKey) throw new Error('请先填写 API Key');
  const body = {
    model: cfg.model, messages, stream: false, max_tokens: maxTokens,
    temperature: 0.1, response_format: { type: 'json_object' },
  };
  controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new DOMException('timeout', 'TimeoutError')), TIMEOUT_MS);
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.apiKey}` },
      body: JSON.stringify(body),
      signal: controller.signal,
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    });
  } catch (e) {
    if (e?.name === 'TimeoutError' || controller.signal.reason?.name === 'TimeoutError') throw new Error('AI 请求超时');
    if (e?.name === 'AbortError') throw new Error('已取消');
    throw new Error('无法连接 AI 服务（网络错误或该服务不允许浏览器跨域访问）');
  } finally {
    clearTimeout(timer);
  }
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* 非 JSON 错误页 */ }
  if (!res.ok) throw httpError(res.status, String(data?.error?.message || '').slice(0, 160));
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || !content.trim()) throw new Error('AI 返回内容为空');
  return parseAiJson(content);
}

// ---------------------------------------------------------------- 对话框
let current = null; // { groups, suggestions }

function setStatus(msg, { error = false } = {}) {
  const el = $('#ai-status');
  el.textContent = msg || '';
  el.classList.toggle('error', !!error);
}

function setBusy(busy) {
  $('#ai-run').disabled = busy;
  $('#ai-test').disabled = busy;
  $('#ai-cancel-run').hidden = !busy;
}

function renderSuggestions() {
  const list = $('#ai-list');
  const sugs = current?.suggestions || [];
  $('#ai-apply').disabled = !sugs.length;
  $('#ai-all').disabled = !sugs.length;
  if (!sugs.length) { list.replaceChildren(); return; }
  list.replaceChildren(...sugs.map((s, i) => {
    const box = h('input', { type: 'checkbox', checked: true, dataset: { i: String(i) } });
    const changed = (a, b) => (a !== b ? h('span', { class: 'ins', text: b }) : h('span', { text: b }));
    return h('label', { class: 'ai-item' },
      box,
      h('div', { class: 'ai-main' },
        h('div', { class: 'ai-line', lang: 'ja', text: s.text }),
        h('div', { class: 'ai-diff' },
          h('b', { lang: 'ja', text: s.t }), ' ',
          h('span', { class: 'del', lang: 'ja', text: s.k || '—' }), ' → ', changed(s.k, s.newK),
          h('span', { class: 'muted' }, ' · '),
          h('span', { class: 'del', text: s.r || '—' }), ' → ', changed(s.r, s.newR)),
        h('div', { class: 'muted small', text: `${s.reason || 'AI 认为读音可能有误'}（置信度 ${Math.round(s.confidence * 100)}%）` })));
  }));
}

async function runReview() {
  if (!state.song?.lines?.length) return toast('请先打开有歌词的歌曲');
  const cfg = readForm();
  try { chatEndpoint(cfg.baseUrl); } catch (e) { return setStatus(e.message, { error: true }); }
  if (!cfg.apiKey) return setStatus('请先填写 API Key', { error: true });
  saveConfig(cfg);
  const songId = state.song.id;
  const { batches, groups, lineCount } = buildReviewInput(state.song.lines);
  if (!batches.length) return setStatus('没有需要校对的行（手动编辑过的行会被跳过）');
  current = { songId, groups, suggestions: [] };
  renderSuggestions();
  setBusy(true);
  try {
    for (let i = 0; i < batches.length; i++) {
      setStatus(`正在校对 ${lineCount} 行不重复歌词…（${i + 1}/${batches.length}）`);
      const payload = { song: { title: state.song.title || '', artist: state.song.artist || '' }, lines: batches[i].lines };
      const result = await chat(cfg, [
        { role: 'system', content: REVIEW_PROMPT },
        { role: 'user', content: JSON.stringify(payload) },
      ]);
      if (state.song?.id !== songId) throw new Error('歌曲已切换，校对已停止');
      current.suggestions.push(...validateSuggestions(result, batches[i]));
      renderSuggestions();
    }
    setStatus(current.suggestions.length
      ? `AI 给出 ${current.suggestions.length} 条建议，请逐条确认后应用`
      : 'AI 没有发现明显的读音问题');
  } catch (e) {
    setStatus(e.message, { error: true });
  } finally {
    controller = null;
    setBusy(false);
  }
}

async function testConnection() {
  const cfg = readForm();
  setBusy(true);
  setStatus('正在测试连接…');
  try {
    await chat(cfg, [
      { role: 'system', content: 'Return only JSON.' },
      { role: 'user', content: 'Return {"ok":true}' },
    ], { maxTokens: 20 });
    saveConfig(cfg);
    setStatus('连接成功，设置已保存');
  } catch (e) {
    setStatus(e.message, { error: true });
  } finally {
    controller = null;
    setBusy(false);
  }
}

async function applySelected() {
  if (!current || state.song?.id !== current.songId) return setStatus('歌曲已切换，请重新校对', { error: true });
  const picked = [...$('#ai-list').querySelectorAll('input[type=checkbox]:checked')]
    .map(b => current.suggestions[Number(b.dataset.i)]).filter(Boolean);
  if (!picked.length) return setStatus('请先勾选要应用的建议', { error: true });
  const patches = applySuggestions(state.song.lines, current.groups, picked);
  if (!patches.length) return setStatus('这些行已被修改，请重新校对', { error: true });
  try {
    await api.patchLines(state.song.id, patches, { record: true, kind: 'ai', note: 'AI 校对读音' });
    for (const p of patches) {
      const ln = lineById(p.id);
      if (!ln) continue;
      Object.assign(ln, { words: p.words, wordsEdited: true });
      renderLineContent(ln);
    }
    bus.emit('song:changed');
    const done = new Set(picked);
    current.suggestions = current.suggestions.filter(s => !done.has(s));
    renderSuggestions();
    setStatus(`已应用 ${picked.length} 条建议（${patches.length} 行），可在「修改历史」撤销`);
    toast('AI 校对已应用');
  } catch (e) {
    setStatus('保存失败：' + e.message, { error: true });
  }
}

export function openAiReview() {
  if (!state.song) return toast('请先打开一首歌');
  if (isWordMarks()) return toast('AI 校对读音仅支持日语歌词');
  const cfg = loadConfig();
  $('#ai-base').value = cfg.baseUrl;
  $('#ai-model').value = cfg.model;
  $('#ai-key').value = cfg.apiKey;
  $('#ai-remember').checked = !!cfg.remember;
  $('#ai-settings').open = !cfg.apiKey;
  if (current?.songId !== state.song.id) current = null;
  renderSuggestions();
  setStatus('');
  $('#dlg-ai').showModal();
}

export function initAiReview() {
  $('#ai-close').addEventListener('click', () => $('#dlg-ai').close());
  $('#ai-run').addEventListener('click', runReview);
  $('#ai-test').addEventListener('click', testConnection);
  $('#ai-apply').addEventListener('click', applySelected);
  $('#ai-cancel-run').addEventListener('click', () => controller?.abort());
  $('#ai-all').addEventListener('click', () => {
    const boxes = [...$('#ai-list').querySelectorAll('input[type=checkbox]')];
    const all = boxes.every(b => b.checked);
    boxes.forEach(b => { b.checked = !all; });
  });
  $('#dlg-ai').addEventListener('close', () => controller?.abort());
}
