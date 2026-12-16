import { normalizeNeteaseLine } from './netease-lyrics.js';
import { isCoarseTiming, lineStart } from './timing.js';

// 只接受有词级标记的 YRC。行时间单位为秒，词时间单位为绝对毫秒。
export function parseWordYrc(text) {
  const lines = [];
  for (const raw of text.split(/\r?\n/)) {
    const header = /^\[(\d+),(\d+)\](.*)$/.exec(raw.trim());
    if (!header) continue;
    const words = [];
    for (const [, start, duration, chunk] of header[3].matchAll(/\((\d+),(\d+),\d+\)(.*?)(?=\(\d+,\d+,\d+\)|$)/g)) {
      if (chunk) words.push({ text: chunk, starttime: +start, endtime: +start + +duration });
    }
    if (!validWords(words)) continue;
    const text = words.map(w => w.text).join('');
    if (!text.trim()) continue;
    lines.push({ time: +header[1] / 1000, end: (+header[1] + +header[2]) / 1000, text, wordTiming: words });
  }
  return lines;
}

function validWords(words) {
  return Array.isArray(words) && words.length && words.every((w, i) =>
    typeof w?.text === 'string' && Number.isSafeInteger(w.starttime) && w.starttime >= 0 &&
    Number.isSafeInteger(w.endtime) && w.endtime >= w.starttime &&
    (!i || w.starttime >= words[i - 1].starttime));
}

const keyOf = text => normalizeNeteaseLine({ text: text || '' }).text.normalize('NFKC')
  .toLowerCase().replace(/[\s\p{P}\p{S}\u200b\ufeff]/gu, '');

// 匹配时忽略的空格、标点仍占用 DOM 字符。把词边界投回本地原文，避免逐词高亮错位。
function localWords(words, text) {
  if (words.map(w => w.text).join('') === text) return words;
  const chars = [...text], keys = chars.map(keyOf);
  const result = [];
  let pos = 0;
  for (const word of words) {
    const key = keyOf(word.text);
    if (!key) continue;
    const start = pos;
    let part = '';
    while (pos < chars.length && part.length < key.length) part += keys[pos++];
    if (part !== key) return words;
    while (pos < chars.length && !keys[pos]) pos++;
    result.push({ ...word, text: chars.slice(start, pos).join('') });
  }
  return pos === chars.length && result.length ? result : words;
}

// 外部一行对应本地多行时只在真实词边界切开，绝不杜撰切分点。
function splitWords(item, keys) {
  const parts = [];
  let pos = 0;
  for (const key of keys) {
    const start = pos;
    let joined = '';
    while (pos < item.words.length && joined.length < key.length) joined += keyOf(item.words[pos++].text);
    if (!key || joined !== key) return null;
    parts.push(item.words.slice(start, pos));
  }
  parts.at(-1).push(...item.words.slice(pos));
  return parts;
}

/** 同时检验原文、分行和时间；重复副歌只能使用各自的时间段。 */
export function matchTiming(song, ext) {
  const items = ext.filter(e => validWords(e.words))
    .map(e => ({ ...e, key: keyOf(e.text || e.words.map(w => w.text).join('')), t: e.words[0].starttime / 1000 }))
    .filter(e => e.key).sort((a, b) => a.t - b.t);
  const keys = song.lines.map(l => keyOf(l.text));
  const candidates = [];
  for (const [i, key] of keys.entries()) {
    if (!key) continue;
    const ln = song.lines[i];
    for (const [j, item] of items.entries()) {
      const d = item.t - ln.time;
      if (Math.abs(d) >= 12) continue;
      if (key === item.key) {
        candidates.push({ i, j, d, parts: [item.words], count: 1, zh: item.zh, roma: item.roma });
      } else if (key.startsWith(item.key)) {
        let joined = item.key;
        for (let k = j + 1; k < items.length && k < j + 4 && key.startsWith(joined); k++) {
          if (items[k].t - item.t > 10) break;
          joined += items[k].key;
          if (joined !== key) continue;
          const words = items.slice(j, k + 1).flatMap(e => e.words);
          if (validWords(words)) candidates.push({ i, j, d, parts: [words], count: k - j + 1 });
          break;
        }
      } else if (item.key.startsWith(key)) {
        for (let k = i + 1; k < keys.length && k < i + 4; k++) {
          const group = keys.slice(i, k + 1);
          if (group.join('') !== item.key) continue;
          const parts = splitWords(item, group);
          if (parts) candidates.push({ i, j, d, parts, count: 1 });
          break;
        }
      }
    }
  }
  const used = new Set(), pairs = new Map();
  for (const c of candidates.sort((a, b) => Math.abs(a.d) - Math.abs(b.d))) {
    const indices = Array.from({length: c.count}, (_, k) => c.j + k);
    if (indices.some(j => used.has(j)) || c.parts.some((_, k) => pairs.has(c.i + k))) continue;
    indices.forEach(j => used.add(j));
    c.parts.forEach((words, k) => {
      const i = c.i + k, ln = song.lines[i];
      pairs.set(i, { ln, words, d: words[0].starttime / 1000 - ln.time, zh: c.zh || '', roma: c.roma || '' });
    });
  }
  const total = keys.length;
  const minimum = Math.min(total, Math.max(2, Math.ceil(keys.filter(Boolean).length * .3)));
  if (!pairs.size || pairs.size < minimum) return null;
  const offsets = [...pairs.values()].map(p => p.d).sort((a, b) => a - b);
  const median = offsets[Math.floor(offsets.length / 2)];
  if (Math.abs(median) > 5) return { rejected: true, median, matched: pairs.size };
  const good = [];
  let lastStart = -Infinity;
  for (const [i, p] of [...pairs].sort(([a], [b]) => a - b)) {
    if (Math.abs(p.d - median) > 1.5) continue;
    // 混用原行时间和逐字时间时也要保证二分查找所需的升序。
    const t = p.words[0].starttime / 1000;
    if (t < lastStart || (i && t < lineStart(song.lines[i - 1])) ||
        (i + 1 < total && t > lineStart(song.lines[i + 1]))) continue;
    p.words = localWords(p.words, p.ln.text);
    lastStart = t;
    good.push(p);
  }
  if (good.length < minimum) return null;
  return { pairs: good, median, matched: good.length, total, ratio: good.length / total };
}

function rankCandidates(list, song) {
  const title = keyOf(song.title);
  const artists = (song.artist || '').split(/[/,、&]/).map(keyOf).filter(Boolean);
  const score = c => {
    const t = keyOf(c.title), a = keyOf(c.artist);
    const related = t && title && (t.includes(title) || title.includes(t));
    return (t && t === title ? 3 : related ? 1 : 0)
      + (artists.some(x => a.includes(x)) ? 2 : 0)
      - (/\binst(?:rumental)?\b|カラオケ|off ?vocal|伴奏/i.test(c.title) ? 5 : 0);
  };
  return list.filter(c => c.id && score(c) > 0).sort((a, b) => score(b) - score(a));
}

export const TIMING_VERSION = 2;
export function shouldAutoFetch(song, now = Date.now() / 1000) {
  if (song.timeline !== 'synced' || !song.title || !song.lines?.length) return false;
  const info = song.syncInfo;
  if (info && info.status !== 'none' && info.status !== 'ok') return false;
  if (info?.version === TIMING_VERSION && now - info.at < 7 * 86400) return false;
  return song.lines.filter(l => l.wordTiming?.length).length < song.lines.length * .7;
}

// 直查绑定的 ID，避免多歌手、别名和同名翻唱挤掉原曲。单个来源失败不影响其它候选。
export async function findWordTiming(song, online, { japanese, current = () => true }) {
  const notes = new Set(), seen = new Set();
  let best = null, failed = false;
  const consider = (source, ext) => {
    if (!ext.length) return;
    const match = matchTiming(song, ext);
    if (!match || match.rejected) {
      notes.add(source + (match?.rejected ? '版本时间差过大' : '歌词或时间不匹配'));
      return;
    }
    const pairs = match.pairs.filter(p => !p.ln.wordTiming?.length);
    if (!pairs.length) return;
    const fine = pairs.filter(p => !isCoarseTiming(p.words)).length;
    if (!best || fine > best.fine || (fine === best.fine && pairs.length > best.pairs.length)) {
      best = { ...match, source, pairs, fine };
    }
  };
  const missing = song.lines.filter(l => !l.wordTiming?.length).length;
  const done = () => !current() || (best && best.fine >= missing * .7);
  const attempt = async (source, fn) => {
    try { return await fn(); }
    catch (e) {
      if (e.message === '该歌曲没有歌词' || /没有可用歌词/.test(e.message)) return;
      failed = true;
      notes.add(source + '请求失败');
    }
  };
  const check = async id => {
    if (!id || seen.has(String(id)) || done()) return;
    seen.add(String(id));
    const data = await attempt('网易云', () => online.neteaseLyric(id));
    consider('网易云', (data?.lines || []).filter(l => l.wordTiming?.length)
      .map(l => ({ text: l.text, words: l.wordTiming, zh: l.zh, roma: l.romaji })));
    if (done() || !/^\d+$/.test(String(id))) return;
    const yrc = await attempt('AMLL', () => online.amllYrc(id));
    if (yrc) consider('AMLL', parseWordYrc(yrc).map(l => ({ text: l.text, words: l.wordTiming })));
  };
  const src = song.lyricSource || song;
  if (src.source === 'netease') await check(src.sourceId);
  const artist = (song.artist || '').split(/[/,、&]/)[0].trim();
  const queries = new Set([[song.title, artist].filter(Boolean).join(' '), song.title]);
  for (const q of queries) {
    if (!q || done() || seen.size >= 4) break;
    const res = await attempt('网易云搜索', () => online.neteaseSearch(q));
    for (const c of rankCandidates(res?.results || [], song)) {
      if (done() || seen.size >= 4) break;
      await check(c.id);
    }
    if (best) break;
  }
  if (japanese && !done()) {
    const res = await attempt('PetitLyrics', () => online.petit(song.title || '', song.artist || ''));
    consider('PetitLyrics', res?.lines || []);
  }
  return { best, failed, note: [...notes].join('；') };
}
