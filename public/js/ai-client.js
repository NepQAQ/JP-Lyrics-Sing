// AI 服务客户端：配置读写 + OpenAI 兼容 Chat Completions 请求。
// API Key 只保存在本机浏览器（记住时才进 localStorage），不进云同步 / 导出。
import { chatEndpoint, parseAiJson } from './ai-review.js';
import {
  buildMeaningMessages, readMeaningResult, buildAnalysisMessages, normalizeAnalysis,
  cachedWordAnalysis, makeAnalysisCache, validateMeaning, canFillMeaning,
} from './ai-word-core.js';
import { api } from './api.js';
import { toHiraStr } from './vocab-core.js';

const pendingAnalyses = new Map();
const unsavedAnalyses = new Map();

export const CONFIG_KEY = 'jls-ai-config';
export const KEY_KEY = 'jls-ai-key';
export const TIMEOUT_MS = 90_000;
export const DEFAULTS = { baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat', remember: false };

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

export function httpError(status, detail) {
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

/**
 * 发送一次 JSON 模式对话，返回解析后的对象。
 * signal 用于批量任务中断；超时 / 网络 / 非 JSON 都转成用户可读的中文错误。
 */
export async function aiChatJson(cfg, messages, { maxTokens = 4000, signal = null } = {}) {
  const url = chatEndpoint(cfg.baseUrl);
  if (!cfg.apiKey) throw new Error('请先填写 API Key');
  const body = {
    model: cfg.model, messages, stream: false, max_tokens: maxTokens,
    temperature: 0.1, response_format: { type: 'json_object' },
  };
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  if (signal?.aborted) ctrl.abort();
  else signal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => ctrl.abort(new DOMException('timeout', 'TimeoutError')), TIMEOUT_MS);
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.apiKey}` },
      body: JSON.stringify(body),
      signal: ctrl.signal,
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    });
  } catch (e) {
    if (e?.name === 'TimeoutError' || ctrl.signal.reason?.name === 'TimeoutError') throw new Error('AI 请求超时');
    if (e?.name === 'AbortError') throw new Error('已取消');
    throw new Error('无法连接 AI 服务（网络错误或该服务不允许浏览器跨域访问）');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* 非 JSON 错误页 */ }
  if (!res.ok) throw httpError(res.status, String(data?.error?.message || '').slice(0, 160));
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || !content.trim()) throw new Error('AI 返回内容为空');
  return parseAiJson(content);
}

  /** 让 AI 给一个单词补中文释义，返回已校验的文本（无效则抛错） */
  export async function requestWordMeaning(cfg, entry, { signal = null } = {}) {
    const note = (await api.settings()).vocabNotes?.[entry.t];
    const cached = cachedWordAnalysis({ ...entry, analysis: note?.analysis || entry.analysis });
    const meaning = validateMeaning(cached?.meaning?.slice(0, 120));
    if (meaning.ok) return meaning.text;
    const obj = await aiChatJson(cfg, buildMeaningMessages(entry), { maxTokens: 200, signal });
    const r = readMeaningResult(obj);
    if (!r.ok) throw new Error(r.reason || 'AI 返回的释义不可用');
    return r.text;
  }

  /** 让 AI 讲解一个单词，返回规整后的结构 */
  export async function requestWordAnalysis(cfg, entry, { signal = null } = {}) {
    const obj = await aiChatJson(cfg, buildAnalysisMessages(entry), { maxTokens: 900, signal });
    const r = normalizeAnalysis(obj);
    if (!r.ok) throw new Error(r.reason);
    return r.data;
  }

export async function getWordAnalysis(cfg, entry, { refresh = false, signal = null } = {}) {
  const key = JSON.stringify([entry.t, toHiraStr(String(entry.k || '').trim())]);
  if (pendingAnalyses.has(key)) return pendingAnalyses.get(key);
  const request = (async () => {
    const note = (await api.settings()).vocabNotes?.[entry.t];
    const saved = cachedWordAnalysis({ ...entry, analysis: note?.analysis });
    if (!refresh && saved && !unsavedAnalyses.has(key)) return saved;
    const data = (!refresh && unsavedAnalyses.get(key)) || await requestWordAnalysis(cfg, entry, { signal });
    unsavedAnalyses.set(key, data);
    const latest = (await api.settings()).vocabNotes?.[entry.t];
    const meaning = validateMeaning(data.meaning.slice(0, 120));
    const patch = { surface: entry.t, kana: entry.k, romaji: entry.r, analysis: makeAnalysisCache(entry, data) };
    if (meaning.ok && canFillMeaning({ ...entry,
      meaning: latest?.meaning ?? entry.meaning, meaningSource: latest?.source ?? entry.meaningSource,
    })) Object.assign(patch, { meaning: meaning.text, source: 'ai' });
    await api.saveVocabNotes([patch]);
    unsavedAnalyses.delete(key);
    return data;
  })();
  pendingAnalyses.set(key, request);
  try {
    return await request;
  } finally {
    pendingAnalyses.delete(key);
  }
}