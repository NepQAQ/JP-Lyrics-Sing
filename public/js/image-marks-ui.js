import { $, h, toast, bus } from './util.js';
import { state } from './state.js';
import { api } from './api.js';
import { renderLineContent } from './render.js';
import { isEnglish } from './english.js';
import { chatEndpoint, parseAiJson } from './ai-review.js';
import { loadConfig as loadAiConfig, saveConfig as saveAiConfig } from './ai.js';
import { IMAGE_MARKS_PROMPT, extractImageSuggestions, imageMarkPatches } from './image-marks.js';

const CONFIG = 'jls-image-ai-config';
const KEY = 'jls-image-ai-key';
const HEIGHT = 1400;
const OVERLAP = 200;
const MAX_SLICES = 20;
let current = null;
let controller = null;
let busy = false;
let keyBoundBase = '';

const sameBase = (a, b) => a.trim().replace(/\/+$/, '') === b.trim().replace(/\/+$/, '');

function status(message, error = false) {
  $('#im-status').textContent = message;
  $('#im-status').classList.toggle('error', error);
}

function setBusy(value) {
  busy = value;
  $('#im-run').disabled = value;
  $('#im-file').disabled = value;
  $('#im-apply').disabled = value || !current?.suggestions.length;
  $('#im-stop').hidden = !value || !controller;
}

function config() {
  return {
    base: $('#im-base').value.trim(), model: $('#im-model').value.trim(),
    key: $('#im-key').value.trim(), remember: $('#im-remember').checked,
  };
}

function saveConfig(cfg) {
  localStorage.setItem(CONFIG, JSON.stringify({ base: cfg.base, model: cfg.model, remember: cfg.remember }));
  const ai = loadAiConfig();
  localStorage.removeItem(KEY);
  sessionStorage.removeItem(KEY);
  if (sameBase(cfg.base, ai.baseUrl)) {
    saveAiConfig({ ...ai, apiKey: cfg.key, remember: cfg.remember });
  } else {
    (cfg.remember ? localStorage : sessionStorage).setItem(KEY, cfg.key);
  }
}

function throwIfCancelled(signal) {
  if (signal.aborted) throw new DOMException('已取消', 'AbortError');
}

async function request(cfg, image, requestController) {
  const signal = requestController.signal;
  const timer = setTimeout(() => requestController.abort('timeout'), 90000);
  let response;
  try {
    response = await fetch(chatEndpoint(cfg.base), {
      method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer', signal,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.key}` },
      body: JSON.stringify({
        model: cfg.model, stream: false, max_tokens: 4000, temperature: 0.1,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: IMAGE_MARKS_PROMPT },
          { role: 'user', content: [
            { type: 'text', text: 'Extract only the visible annotations from this image.' },
            { type: 'image_url', image_url: { url: image, detail: 'high' } },
          ] },
        ],
      }),
    });
    const body = await response.text();
    if (!response.ok) throw new Error(`视觉模型请求失败（HTTP ${response.status}），请检查地址、密钥、余额及模型是否支持图片和 JSON 输出`);
    let data;
    try { data = JSON.parse(body); } catch { throw new Error('视觉模型返回的响应不是 JSON'); }
    if (data?.choices?.[0]?.finish_reason === 'length') throw new Error('AI 输出被截断，请使用更短的图片分段重试');
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || !content.trim()) throw new Error('视觉模型返回内容为空');
    return parseAiJson(content);
  } catch (error) {
    if (signal.aborted) {
      if (signal.reason === 'timeout') throw new Error('视觉模型请求超时');
      throw new DOMException('已取消', 'AbortError');
    }
    if (error instanceof TypeError) throw new Error('无法连接视觉模型，请检查网络及服务是否允许浏览器跨域访问');
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function render() {
  const suggestions = current?.suggestions || [];
  $('#im-apply').disabled = busy || !suggestions.length;
  const lines = new Map((state.song?.lines || []).map((line, i) => [line.id, i + 1]));
  $('#im-list').replaceChildren(...suggestions.map((s, i) => {
    const chars = [...s.word];
    const details = [];
    if (s.slash.length) details.push(`划掉 ${s.slash.map(n => `${chars[n]}（第 ${n + 1} 个字符）`).join('、')}`);
    if (s.link) details.push(`与 ${s.next} 连音`);
    return h('label', { class: 'ai-item' },
      h('input', { type: 'checkbox', checked: true, dataset: { i: String(i) } }),
      h('div', { class: 'ai-main' },
        h('div', { class: 'ai-line', text: `第 ${lines.get(s.id)} 行：${s.text}` }),
        h('div', { class: 'ai-diff', text: `${s.word}：${details.join('；')}` })));
  }));
}

async function run() {
  if (busy) return;
  const song = state.song;
  if (!song?.lines?.length || !isEnglish()) return status('请先打开英语歌曲并切换到英语模式。', true);
  const file = $('#im-file').files[0];
  if (!file || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) return status('请选择 PNG、JPEG 或 WebP 图片。', true);
  if (file.size > 20 * 1024 * 1024) return status('图片超过 20 MB，请缩小后重试。', true);
  const cfg = config();
  try { chatEndpoint(cfg.base); } catch (error) { return status(error.message, true); }
  if (!cfg.model || !cfg.key) return status('请填写支持图片的模型和 API Key。', true);
  controller = new AbortController();
  const signal = controller.signal;
  setBusy(true);
  current = null;
  render();
  let bitmap;
  try {
    saveConfig(cfg);
    status('正在读取图片…');
    bitmap = await createImageBitmap(file);
    throwIfCancelled(signal);
    if (bitmap.width * bitmap.height > 40000000) throw new Error('图片尺寸过大，请缩小后重试。');
    const scale = Math.min(1, 1600 / bitmap.width);
    const width = Math.round(bitmap.width * scale);
    const height = Math.round(bitmap.height * scale);
    const count = Math.max(1, Math.ceil((height - OVERLAP) / (HEIGHT - OVERLAP)));
    if (count > MAX_SLICES) throw new Error('图片过长，请分成较短的图片再上传。');
    const suggestions = [];
    const seen = new Set();
    for (let i = 0; i < count; i++) {
      throwIfCancelled(signal);
      if (state.song !== song || !isEnglish()) throw new Error('歌曲或语言已切换，请重新识别。');
      status(`正在识别图片 ${i + 1}/${count}，请勿关闭对话框…`);
      const top = i * (HEIGHT - OVERLAP);
      const sliceHeight = Math.min(HEIGHT, height - top);
      const canvas = document.createElement('canvas');
      canvas.width = width; canvas.height = sliceHeight;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('浏览器无法处理图片');
      ctx.drawImage(bitmap, 0, top / scale, bitmap.width, sliceHeight / scale, 0, 0, width, sliceHeight);
      const result = await request(cfg, canvas.toDataURL('image/png'), controller);
      if (state.song !== song || !isEnglish()) throw new Error('歌曲或语言已切换，请重新识别。');
      for (const suggestion of extractImageSuggestions(result, song.lines)) {
        const key = JSON.stringify([suggestion.id, suggestion.index, suggestion.slash, suggestion.link]);
        if (!seen.has(key)) { seen.add(key); suggestions.push(suggestion); }
      }
    }
    throwIfCancelled(signal);
    current = { song, suggestions };
    render();
    status(suggestions.length
      ? `识别到 ${suggestions.length} 条可匹配建议，请检查后勾选应用。重复歌词分别列出。`
      : '未找到可可靠匹配的新标记；请检查图片清晰度、歌词及模型识图能力。');
  } catch (error) {
    status(error.name === 'AbortError' ? '已取消识别。' : `识别失败：${error.message}`, error.name !== 'AbortError');
  } finally {
    bitmap?.close();
    controller = null;
    setBusy(false);
  }
}

async function apply() {
  if (busy || !current) return;
  const song = current.song;
  if (state.song !== song || !isEnglish()) return status('歌曲或语言已切换，请重新识别。', true);
  const picked = [...$('#im-list').querySelectorAll('input:checked')].map(el => current.suggestions[Number(el.dataset.i)]).filter(Boolean);
  if (!picked.length) return status('请先勾选要应用的建议。', true);
  const { patches, stale } = imageMarkPatches(song.lines, picked);
  if (!patches.length) return status('选中的歌词或标记已变化，请重新识别。', true);
  setBusy(true);
  try {
    const result = await api.patchLines(song.id, patches, { record: true, kind: 'ai', note: '图片识别英语标记' });
    if (state.song === song) {
      for (const patch of patches) {
        if (!result.updated.includes(patch.id)) continue;
        const line = song.lines.find(item => item.id === patch.id);
        if (line) { line.enMarks = patch.enMarks; renderLineContent(line); }
      }
      bus.emit('song:changed');
    }
    current = null;
    render();
    status(`已保存 ${result.updated.length} 行${stale ? `，跳过 ${stale} 条已变化的建议` : ''}；可在修改历史中撤销。`);
    toast('图片标记已应用');
  } catch (error) {
    status(`保存失败：${error.message}`, true);
  } finally {
    setBusy(false);
  }
}

export function openImageMarks() {
  if (!state.song?.lines?.length) return toast('请先打开有歌词的歌曲');
  if (!isEnglish()) return toast('请先切换到英语模式');
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(CONFIG) || '{}'); } catch (error) { console.warn('无法读取视觉模型设置', error); }
  const ai = loadAiConfig();
  const base = saved.base || ai.baseUrl;
  const shared = sameBase(base, ai.baseUrl);
  const oldKey = (saved.remember ? localStorage : sessionStorage).getItem(KEY) || '';
  const key = shared ? (ai.apiKey || oldKey) : oldKey;
  $('#im-base').value = base;
  $('#im-model').value = saved.model || ai.model;
  $('#im-remember').checked = shared && ai.apiKey ? ai.remember : (saved.remember === true || (!saved.base && ai.remember));
  $('#im-key').value = key;
  keyBoundBase = key ? base : '';
  if (current?.song !== state.song) current = null;
  render();
  status('');
  $('#dlg-image-marks').showModal();
}

export function initImageMarks() {
  $('#im-base').addEventListener('input', () => {
    if (keyBoundBase && !sameBase($('#im-base').value, keyBoundBase)) {
      $('#im-key').value = '';
      keyBoundBase = '';
    }
  });
  $('#im-run').addEventListener('click', run);
  $('#im-apply').addEventListener('click', apply);
  $('#im-stop').addEventListener('click', () => controller?.abort());
  $('#im-close').addEventListener('click', () => $('#dlg-image-marks').close());
  $('#dlg-image-marks').addEventListener('close', () => controller?.abort());
}
