// AI 校对读音 / 罗马音的纯逻辑部分（不依赖 DOM，便于测试）：
//   1. 从歌曲行构造发给 AI 的输入（相同原文只发一次，跳过手动编辑过的行）
//   2. 解析并严格校验 AI 返回的建议（只接受指向真实词、读音为假名、罗马音为拉丁字母的修改）
//   3. 把用户确认的建议应用回各行（同原文的行一起改）
import { hasKanji, toHiragana, wordKanaToRomaji, romajiToKana } from './kana.js';

export const MIN_CONFIDENCE = 0.55;
export const MAX_SUGGESTIONS_PER_BATCH = 30;

export const REVIEW_PROMPT = [
  'You proofread Japanese song lyrics for learners. Each line has tokens with surface (t), hiragana reading (k) and romaji (r).',
  'Flag only tokens whose reading or romaji is likely wrong in this lyric context, e.g. wrong kanji reading (今日 きょう/こんにち, 明日 あした/あす, 一人 ひとり, 何 なに/なん),',
  'song-specific readings, particles は/へ/を that must be romanized wa/e/o, or romaji that does not match the reading.',
  'Do not change correct tokens, do not change tokens without kanji unless only the romaji is wrong, and never change the surface.',
  'Return JSON: {"suggestions":[{"line":number,"word":number,"reading":"hiragana for the WHOLE token surface, including any kana or particles in it (e.g. 明日も → あすも)","romaji":"hepburn romaji for the whole token, particles separated by a space","confidence":number,"reason":"short Chinese reason"}]}.',
  `At most ${MAX_SUGGESTIONS_PER_BATCH} suggestions, confidence between 0 and 1, only include confidence >= ${MIN_CONFIDENCE}. Return {"suggestions":[]} if everything is fine.`,
].join(' ');

const RE_READING = /^[\u3041-\u3096\u30a1-\u30faー]+$/u;
const RE_ROMAJI = /^[a-z][a-z' -]*$/;

const clean = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 读音必须覆盖整个词面：词面里的假名（送假名、助词）须按顺序原样出现，汉字部分至少一个假名 */
export function readingFitsSurface(surface, reading) {
  const t = toHiragana(surface || '');
  const k = toHiragana(reading || '');
  let re = '';
  for (const part of t.match(/[\u3041-\u3096ー]+|[^\u3041-\u3096ー]+/gu) || []) {
    re += /^[\u3041-\u3096ー]+$/u.test(part) ? escRe(part) : (hasKanji(part) ? '.+' : '.*');
  }
  return new RegExp(`^${re}$`, 'u').test(k);
}

// 罗马音与读音是否一致：忽略空格，助词 は/へ/を 可写作 wa/e/o，ぢ/づ 可写作 ji/zu
const looseKana = (s) => toHiragana(s).replace(/[はわ]/g, 'わ').replace(/[へえ]/g, 'え').replace(/[をお]/g, 'お')
  .replace(/ぢ/g, 'じ').replace(/づ/g, 'ず');
export function romajiFitsReading(romaji, reading) {
  return looseKana(romajiToKana(String(romaji || '').replace(/ /g, ''))) === looseKana(reading || '');
}

/** 罗马音规范化：小写、合并空白；不合法返回 '' */
export function normalizeRomaji(v) {
  const s = clean(v, 120).toLowerCase().normalize('NFKC')
    .replace(/[āâ]/g, 'aa').replace(/[īî]/g, 'ii').replace(/[ūû]/g, 'uu').replace(/[ēê]/g, 'ee').replace(/[ōô]/g, 'ou')
    .replace(/\s+/g, ' ');
  return RE_ROMAJI.test(s) ? s : '';
}

/** 需要校对的词：非标点、有读音或含汉字（纯拉丁字母/数字的词跳过） */
function reviewable(w) {
  return w && !w.p && (w.k || hasKanji(w.t)) && /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff々〆ヶ]/u.test(w.t || '');
}

/**
 * 构造 AI 输入。返回 { batches: [{ lines: [{ line, text, tokens: [{ word, t, k, r }] }] }], groups }
 * - groups: Map(groupId → 行 id 数组)，同原文且分词一致的行共用一组，只发送一次
 * - 跳过手动编辑过（wordsEdited）或整行罗马音被手动覆盖（romaji）的行
 */
export function buildReviewInput(lines, { batchSize = 40 } = {}) {
  const groups = new Map();
  const byKey = new Map();
  const entries = [];
  for (const ln of lines || []) {
    if (!ln || ln.wordsEdited || ln.romaji || !Array.isArray(ln.words) || !ln.words.length) continue;
    if (ln.words.map(w => w.t).join('') !== String(ln.text || '')) continue;
    const tokens = [];
    ln.words.forEach((w, i) => { if (reviewable(w)) tokens.push({ word: i, t: w.t, k: w.k || '', r: w.r || '' }); });
    if (!tokens.length) continue;
    const key = JSON.stringify(ln.words.map(w => [w.t, w.k || '', w.r || '']));
    let gid = byKey.get(key);
    if (gid === undefined) {
      gid = entries.length;
      byKey.set(key, gid);
      groups.set(gid, []);
      entries.push({ line: gid, text: ln.text, tokens });
    }
    groups.get(gid).push(ln.id);
  }
  const batches = [];
  for (let i = 0; i < entries.length; i += batchSize) batches.push({ lines: entries.slice(i, i + batchSize) });
  return { batches, groups, lineCount: entries.length };
}

/** 从模型回复中取出 JSON 对象（容忍 ```json 包裹或前后说明文字） */
export function parseAiJson(content) {
  let s = String(content || '').trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1].trim();
  try {
    const v = JSON.parse(s);
    if (v && typeof v === 'object' && !Array.isArray(v)) return v;
  } catch { /* 尝试截取第一个 {…} */ }
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a >= 0 && b > a) {
    try {
      const v = JSON.parse(s.slice(a, b + 1));
      if (v && typeof v === 'object' && !Array.isArray(v)) return v;
    } catch { /* fallthrough */ }
  }
  throw new Error('AI 未返回可用的 JSON，请检查模型是否支持 JSON 输出');
}

/**
 * 校验 AI 返回的建议，只保留指向本批真实词、且确实改变了读音或罗马音的条目。
 * 返回 [{ group, word, text, t, k, r, newK, newR, confidence, reason }]
 */
export function validateSuggestions(result, batch) {
  const byLine = new Map((batch?.lines || []).map(l => [l.line, l]));
  const out = [];
  const seen = new Set();
  for (const item of Array.isArray(result?.suggestions) ? result.suggestions : []) {
    const entry = byLine.get(Number(item?.line));
    const word = Number(item?.word);
    const tok = entry?.tokens.find(x => x.word === word);
    if (!tok) continue;
    const key = `${entry.line}:${word}`;
    if (seen.has(key)) continue;
    const confidence = Number(item.confidence);
    if (!Number.isFinite(confidence) || confidence < MIN_CONFIDENCE || confidence > 1) continue;

    let newK = tok.k;
    const reading = clean(item.reading, 60);
    if (reading) {
      if (!RE_READING.test(reading)) continue;
      // 没有汉字的词读音就是词面本身，不允许 AI 改假名（只允许改罗马音，如 は→wa）
      if (hasKanji(tok.t)) newK = toHiragana(reading);
      if (!readingFitsSurface(tok.t, newK)) continue;
    }
    let newR = item.romaji === undefined || item.romaji === null || item.romaji === '' ? '' : normalizeRomaji(item.romaji);
    if (item.romaji && !newR) continue;
    if (newR && newK && !romajiFitsReading(newR, newK)) {
      if (newK === tok.k) continue;
      newR = '';
    }
    if (!newR) newR = newK !== tok.k ? wordKanaToRomaji(tok.t, newK) : tok.r;
    if (newK === tok.k && newR === tok.r) continue;
    seen.add(key);
    out.push({
      group: entry.line, word, text: entry.text, t: tok.t, k: tok.k, r: tok.r, newK, newR,
      confidence: Math.round(confidence * 100) / 100,
      reason: clean(item.reason, 200),
    });
    if (out.length >= MAX_SUGGESTIONS_PER_BATCH) break;
  }
  return out;
}

/**
 * 把选中的建议应用到歌曲行，返回 patches：[{ id, words, wordsEdited: true }]
 * 行在建议生成后被改动过（分词不一致）则跳过，避免改错词。
 */
export function applySuggestions(lines, groups, suggestions) {
  const byId = new Map((lines || []).map(ln => [ln.id, ln]));
  const patchById = new Map();
  for (const s of suggestions || []) {
    for (const id of groups.get(s.group) || []) {
      const ln = byId.get(id);
      if (!ln || ln.wordsEdited || ln.romaji) continue;
      let patch = patchById.get(id);
      const words = patch ? patch.words : ln.words;
      const w = words?.[s.word];
      if (!w || w.t !== s.t || (w.k || '') !== s.k || (w.r || '') !== s.r) continue;
      if (!patch) {
        patch = { id, words: JSON.parse(JSON.stringify(ln.words)), wordsEdited: true };
        patchById.set(id, patch);
      }
      patch.words[s.word] = { ...patch.words[s.word], k: s.newK, r: s.newR };
    }
  }
  return [...patchById.values()];
}

/** 规范化 OpenAI 兼容接口地址：公网必须 HTTPS；返回 /chat/completions 完整地址 */
export function chatEndpoint(baseUrl) {
  const base = clean(baseUrl, 2048).replace(/\/+$/, '');
  let url;
  try { url = new URL(base); } catch { throw new Error('AI 接口地址无效'); }
  const local = /^(localhost|127\.0\.0\.1|\[::1\])$/i.test(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) throw new Error('AI 接口地址必须使用 HTTPS（本机服务可用 http://localhost）');
  if (url.username || url.password || url.search || url.hash) throw new Error('AI 接口地址不能包含账号、查询参数或 #');
  return /\/chat\/completions$/.test(base) ? base : base + '/chat/completions';
}
