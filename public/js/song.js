// 歌曲生命周期：打开 / 重新加载 / 后台分词分析并回写 / 联网补充（Marumaru 注音、网易云 yrc / PetitLyrics 逐字时间轴、机器翻译）
import { $, toast, bus, setStatus, sleep, normText } from './util.js';
import { state } from './state.js';
import { api } from './api.js';
import { renderSong, renderLineContent, rerenderAllLines, applyDisplayClasses } from './render.js';
import { analyzeText, ensureTokenizer, wordsMatchText, hasUnreadWords, hasUnreadDigits, fallbackWords, parseRubyHTML, normRubyText, alignRubyToText, alignRubyByContext } from './analyzer.js';
import { ROMA_VER } from './source-roma.js';
import { loadSongAudio, lyricTime, seekLyric, syncHighlight } from './player.js';
import { isCoarseTiming } from './timing.js';
import { isEnglish, isKorean, isWordMarks } from './english.js';
import { loadCMUDict } from './ipa.js';
import { detectLyricLang } from './langdetect.js';
import { normalizeNeteaseLine } from './netease-lyrics.js';

let analysisGen = 0;
const ROMA_SYNC_VERSION = 3;
const offeredNeteaseRepair = new Set();

async function offerNeteaseAnnotationRepair(song) {
  const source = song.lyricSource?.source || song.source;
  if (source !== 'netease' || offeredNeteaseRepair.has(song.id)) return;
  offeredNeteaseRepair.add(song.id);
  const patches = [];
  for (const line of song.lines || []) {
    if (line.wordsEdited || line.romaji || line.ruby || line.roMarks
        || line.enMarks || line.koMarks || line.enWords || line.koWords
        || line.words?.some((word) => word.m && Object.keys(word.m).length)) continue;
    const next = normalizeNeteaseLine(line);
    if (next.text === line.text) continue;
    patches.push({ id: line.id, text: next.text, wordTiming: next.wordTiming || null, words: null, romaVer: 0 });
  }
  if (!patches.length || !confirm(`发现 ${patches.length} 行网易云歌词含括号假名，是否移除重复注记？\n已手动编辑或标记的行不会改动，可在修改历史中撤销。`)) return;
  await api.patchLines(song.id, patches, { record: true, note: '清理网易云括号假名' });
  const byId = new Map(patches.map((patch) => [patch.id, patch]));
  for (const line of song.lines) {
    const patch = byId.get(line.id);
    if (patch) Object.assign(line, patch);
  }
}

/** 语种随歌曲恢复：存了 lang 就切到该语种；旧歌没存的按歌词自动识别一次并回写（不动全局设置）。 */
function applySongLang(song) {
  let lang = song.lang || null;
  if (!lang) {
    lang = detectLyricLang(song.lines);
    if (lang) {
      song.lang = lang;
      api.patchSong(song.id, { lang }).catch(() => {});
    }
  }
  if (lang && lang !== state.settings.songLang) {
    state.settings.songLang = lang; // 只切内存（随歌曲），不写回全局默认
    applyDisplayClasses();
    bus.emit('lang:changed', { lang, fromSong: true });
  }
}

export async function openSong(id, { keepPosition = false } = {}) {
  const pos = keepPosition ? lyricTime() : 0;
  let song;
  try {
    song = await api.song(id);
  } catch (e) {
    toast('打开失败：' + e.message, { error: true });
    return null;
  }
  try {
    await offerNeteaseAnnotationRepair(song);
  } catch (e) {
    toast('清理括号假名失败：' + e.message, { error: true });
  }
  const sameSong = state.song?.id === song.id;
  state.song = song;
  applySongLang(song);
  try { localStorage.setItem('jls-last-song', song.id); } catch {}
  renderSong();
  updateSongHeader();
  if (!(keepPosition && sameSong)) loadSongAudio(song);
  else { seekLyric(pos); syncHighlight(); }
  bus.emit('song:opened', song);
  analyzeSong();
  maybeAutoWordTiming(song);
  maybeAutoRoma(song);
  return song;
}

/** 同步时间轴的歌曲第一次打开且没有逐字数据时，后台尝试获取一次（结果记在 song.syncInfo，不重复尝试） */
function maybeAutoWordTiming(song) {
  if (state.settings.autoWordTiming === false) return;
  if (song.timeline !== 'synced' || !song.title || song.syncInfo) return;
  if (song.lines.some(l => l.wordTiming?.length)) return;
  fetchWordTiming(song, { quiet: true }).catch(e => console.warn('[wordTiming]', e));
}

export function updateSongHeader() {
  const s = state.song;
  $('#song-title').textContent = s ? s.title || '未命名歌曲' : 'JP Lyrics Studio';
  $('#song-artist').textContent = s ? (s.artist || '') : '日语歌曲练习';
  $('#offset-input').value = String(s?.offset || 0);
  document.body.classList.toggle('has-song', !!s);
  document.body.classList.toggle('has-lyrics', !!s?.lines?.length);
  const tl = s?.timeline;
  const wt = s?.lines?.filter(l => l.wordTiming?.length).length || 0;
  const coarse = s?.lines?.filter(l => isCoarseTiming(l.wordTiming)).length || 0;
  $('#song-timeline').textContent = !s ? '' : tl === 'synced' ? (wt ? (coarse > wt / 2 ? '分段同步' : '逐字同步') : '同步时间轴') : tl === 'synthetic' ? '估算时间轴' : '无歌词';
  $('#song-timeline').title = wt ? `${wt}/${s.lines.length} 句有逐字时间轴（${s.syncInfo?.source || ''}）` : '';
  $('#song-timeline').dataset.tl = tl || '';
}

/** 对缺少分词结果（或原文已变）的行做分析，渲染并分批回写服务端（不记入历史） */
export async function analyzeSong({ onlyUnedited = false, force = false } = {}) {
  const song = state.song;
  if (!song?.lines?.length) return;
  // 英语 / 韩语模式：跳过日语分词器；英语懒加载发音词典（IPA 行），韩语罗马字为纯算法无需加载。
  if (isWordMarks()) {
    const gen = ++analysisGen;
    if (isEnglish()) {
      setStatus('正在加载英语发音词典…');
      try {
        await loadCMUDict();
      } catch (e) {
        setStatus('发音词典加载失败：' + e.message + '（歌词仍可显示，刷新重试）', { error: true });
      }
      if (gen !== analysisGen || state.song !== song) return;
    }
    rerenderAllLines();
    setStatus(`已就绪 · ${song.lines.length} 行`);
    syncHighlight();
    return;
  }
  const gen = ++analysisGen;
  const todo = song.lines.filter(ln => {
    if (force || onlyUnedited) return !ln.wordsEdited;
    // 旧版本的三类遗留：简体字没有读音、数字仍是数字、带来源罗马音但没用它校正读音（romaVer 落后）
    return !wordsMatchText(ln.words, ln.text)
      || (!ln.wordsEdited && (hasUnreadWords(ln.words) || hasUnreadDigits(ln.words)))
      || (!ln.wordsEdited && ln.roma && ln.romaVer !== ROMA_VER);
  });
  if (!todo.length) return;
  setStatus(`正在加载日语词典…（首次约 17MB）`);
  try {
    await ensureTokenizer();
  } catch (e) {
    setStatus('分词器加载失败：' + e.message + '（歌词仍可显示，刷新页面重试）', { error: true });
    todo.forEach(ln => { if (!Array.isArray(ln.words)) { ln.words = fallbackWords(ln.text); renderLineContent(ln); } });
    return;
  }
  if (gen !== analysisGen || state.song !== song) return;
  const cache = new Map();
  let pending = [];
  const flush = async () => {
    // 分析已被新一轮取代（如补回网易云罗马音）：丢弃这批结果，免得旧结果盖掉新状态
    if (gen !== analysisGen) { pending = []; return; }
    if (!pending.length) return;
    const batch = pending;
    pending = [];
    try {
      await api.patchLines(song.id, batch, { record: false });
    } catch (e) {
      console.warn('[analyze] 回写失败', e);
    }
  };
  for (let i = 0; i < todo.length; i++) {
    if (gen !== analysisGen || state.song !== song) return;
    const ln = todo[i];
    const key = ln.text + '\u0000' + (ln.ruby || '') + '\u0000' + (ln.roma || '');
    let words = cache.get(key);
    if (!words) {
      try {
        words = await analyzeText(ln.text, { ruby: ln.ruby, roma: ln.roma });
      } catch {
        words = fallbackWords(ln.text);
      }
      cache.set(key, words);
    }
    const staleRoMarks = !!ln.roMarks;
    ln.words = JSON.parse(JSON.stringify(words));
    if (ln.roma) ln.romaVer = ROMA_VER;   // 这次的读音已经按来源罗马音校正过
    if (onlyUnedited || force) ln.romaji = ln.wordsEdited ? ln.romaji : null;
    if (staleRoMarks) ln.roMarks = null; // 重分析后词序号变化，罗马音行标记失效
    renderLineContent(ln);
    pending.push({ id: ln.id, words: ln.words, ...(staleRoMarks ? { roMarks: null } : {}), ...(onlyUnedited || force ? { romaji: ln.romaji || null } : {}), ...(ln.romaVer ? { romaVer: ln.romaVer } : {}) });
    if (pending.length >= 40) await flush();
    if (i % 8 === 7) {
      setStatus(`分词分析 ${i + 1}/${todo.length}`);
      await sleep(0);
    }
  }
  await flush();
  if (gen === analysisGen) setStatus(`已就绪 · ${song.lines.length} 行`);
  syncHighlight();
}

// ---------------------------------------------------------------- 网易云罗马音（来源读音）
/**
 * 按当前网易云来源 ID 补取罗马音并按原文匹配；升级后重新补取一次以修复旧版缺少的来源读音。
 * 结果版本记在 song.romaSynced；网络或保存失败不记，下次打开再试。
 */
export async function backfillNeteaseRoma(song = state.song) {
  if (isWordMarks() || !song?.lines?.length) return 0;
  const src = song.lyricSource
    ? (song.lyricSource.source === 'netease' ? song.lyricSource : null)
    : (song.source === 'netease' ? song : null);
  if (!src?.sourceId || song.romaSynced === ROMA_SYNC_VERSION) return 0;
  const done = async () => {
    await api.patchSong(song.id, { romaSynced: ROMA_SYNC_VERSION });
    song.romaSynced = ROMA_SYNC_VERSION;
  };
  if (!song.lines.some(ln => !ln.wordsEdited && !ln.roMarks && !ln.romaji)) { await done(); return 0; }
  let data;
  try {
    data = await api.online.neteaseLyric(src.sourceId);
  } catch (e) {
    console.warn('[roma]', e.message);
    return 0;
  }
  if (state.song !== song) return 0;
  // 同一句歌词可能多次出现且读法不同，按时间选择对应的来源行。
  const byText = new Map();
  for (const l of data.lines || []) {
    const roma = typeof l.romaji === 'string' ? l.romaji.trim() : '';
    const key = normText(l.text || '');
    if (!roma || !key) continue;
    if (!byText.has(key)) byText.set(key, []);
    byText.get(key).push({ roma, time: l.time });
  }
  const patches = [];
  for (const ln of song.lines) {
    const matches = byText.get(normText(normalizeNeteaseLine({ text: ln.text }).text)) || [];
    let best = matches[0];
    if (Number.isFinite(ln.time)) {
      for (const match of matches) {
        if (Number.isFinite(match.time) && (!Number.isFinite(best?.time)
            || Math.abs(match.time - ln.time) < Math.abs(best.time - ln.time))) best = match;
      }
    }
    const roma = best?.roma;
    if (ln.wordsEdited || ln.roMarks || ln.romaji || !roma || ln.roma === roma) continue;
    patches.push({ id: ln.id, roma, words: null, romaVer: 0 });
  }
  if (patches.length) {
    analysisGen++;   // 作废正在进行的分析，免得旧结果盖掉新状态
    await api.patchLines(song.id, patches, { record: false });
    const byId = new Map(patches.map((patch) => [patch.id, patch]));
    for (const ln of song.lines) {
      const patch = byId.get(ln.id);
      if (patch) Object.assign(ln, patch);
    }
    if (state.song === song) analyzeSong();
  }
  await done();
  return patches.length;
}

function maybeAutoRoma(song) {
  backfillNeteaseRoma(song).catch(e => console.warn('[roma]', e.message));
}

// ---------------------------------------------------------------- Marumaru 注音 + 中文
export async function marumaruCandidates(song = state.song) {
  if (!song) return [];
  const res = await api.online.marumaruSearch(song.title || '', song.artist || '');
  return res.results || [];
}

/** 把 Marumaru 歌词页的注音与中文套到当前歌曲（按原文匹配；用户手动编辑过的行不动） */
export async function applyMarumaru(item, { quiet = false } = {}) {
  const song = state.song;
  if (!song) return 0;
  const data = await api.online.marumaruLyric(item.url);
  if (state.song !== song) return 0;
  const sourceLines = [];
  const byText = new Map();
  for (const raw of data.lines || []) {
    const segs = parseRubyHTML(raw.ja || '');
    if (!segs) continue;
    const text = segs.map(s => s.b).join('').trim();
    const key = normRubyText(text);
    if (!key) continue;
    const line = { ruby: raw.ja || '', text, segs, zh: String(raw.zh || '').trim() };
    sourceLines.push(line);
    if (!byText.has(key)) byText.set(key, line);
  }
  if (!sourceLines.length) throw new Error('Marumaru 页面没有可用歌词');
  if (!song.lines.length) {
    // 当前没有歌词：直接用 Marumaru 歌词（无时间轴）
    const lines = sourceLines.map((v, i) => ({ time: i * 4, text: v.text, zh: v.zh, ruby: v.ruby }));
    await api.replaceLyrics(song.id, { lines, timeline: 'synthetic', keepEdits: false, note: 'Marumaru 歌词', source: 'marumaru', sourceId: item.url });
    bus.emit('song:reload', {});
    return lines.length;
  }
  const patches = [];
  let matched = 0;
  const contextSources = sourceLines.flatMap((line, i) => i + 1 < sourceLines.length
    ? [line.segs, [...line.segs, ...sourceLines[i + 1].segs]] : [line.segs]);
  for (const ln of song.lines) {
    const exact = byText.get(normRubyText(ln.text));
    const candidates = exact ? [exact] : sourceLines;
    const hits = candidates.map(line => ({ line, aligned: alignRubyToText(ln.text, line.segs) }))
      .filter(hit => hit.aligned);
    const consistent = hits.length && hits.every(hit => hit.aligned.html === hits[0].aligned.html);
    const hit = consistent ? hits[0].line : null;
    const aligned = consistent ? hits[0].aligned : alignRubyByContext(ln.text, contextSources);
    if (!aligned) continue;
    matched++;
    const p = { id: ln.id };
    if (!ln.wordsEdited && aligned.hasRuby && aligned.html !== ln.ruby) { p.ruby = aligned.html; p.words = null; }
    if (aligned.exact && !ln.zh && hit?.zh) p.zh = hit.zh;
    if (Object.keys(p).length > 1) patches.push(p);
  }
  if (patches.length) {
    analysisGen++;
    await api.patchLines(song.id, patches, { record: false });
    if (state.song === song) {
      const byId = new Map(song.lines.map(ln => [ln.id, ln]));
      for (const patch of patches) {
        const ln = byId.get(patch.id);
        if (ln) { Object.assign(ln, patch); renderLineContent(ln); }
      }
      analyzeSong();
    }
  }
  if (!quiet) toast(patches.length ? `Marumaru：已补充 ${patches.length} 行注音/中文` : matched ? 'Marumaru：已匹配歌词，无需更新或已手动编辑' : 'Marumaru：没有可匹配的行');
  return patches.length;
}

/** 自动补充：Marumaru 注音 / 中文 + 逐字时间轴 */
export async function autoEnrich(song = state.song, { marumaru = true, timing = true } = {}) {
  if (!song?.lines?.length) return;
  const tasks = [];
  if (marumaru && !isWordMarks()) {
    tasks.push((async () => {
      const cands = await marumaruCandidates(song);
      if (cands.length && state.song === song) await applyMarumaru(cands[0], { quiet: true });
    })().catch(e => console.warn('[marumaru]', e.message)));
  }
  if (timing && song.timeline === 'synced' && !song.lines.some(l => l.wordTiming?.length)) {
    tasks.push(fetchWordTiming(song, { quiet: true }).catch(e => console.warn('[wordTiming]', e.message)));
  }
  await Promise.allSettled(tasks);
}

// ---------------------------------------------------------------- 逐字时间轴（网易云 yrc / PetitLyrics）
const median = (arr) => {
  const a = [...arr].sort((x, y) => x - y);
  return a.length ? a[Math.floor(a.length / 2)] : 0;
};

/**
 * 把外部逐字数据 ext=[{text, words:[{starttime,endtime,text}], zh?}] 按原文 + 时间就近匹配到本曲各行。
 * 用「时间差中位数」判断版本是否一致：差太多（不同版本/剪辑）则放弃；与中位数偏离过大的个别匹配也丢弃。
 */
export function matchTiming(song, ext) {
  const items = ext
    .filter(e => e.words?.length)
    .map(e => ({ key: normText(e.text || e.words.map(w => w.text).join('')), t: e.words[0].starttime / 1000, words: e.words, zh: e.zh || '', roma: e.roma || '' }))
    .filter(e => e.key)
    .sort((a, b) => a.t - b.t);
  if (!items.length) return null;
  const pairs = [];
  for (const ln of song.lines) {
    const key = normText(ln.text);
    if (!key) continue;
    let best = null, bestD = Infinity;
    for (const e of items) {
      if (e.key !== key) continue;
      const d = e.t - ln.time;
      if (Math.abs(d) < Math.abs(bestD)) { bestD = d; best = { words: e.words, zh: e.zh, roma: e.roma || '' }; }
    }
    if (!best) {
      // 一行 LRC 可能对应外部数据里相邻的几行（或反之被拆开）：在时间附近找能拼出整行的连续片段
      const near = items.filter(e => e.key.length >= 2 && key.includes(e.key) && Math.abs(e.t - ln.time) < 10);
      for (let i = 0; i < near.length && !best; i++) {
        let joined = '';
        const words = [];
        for (let j = i; j < near.length && joined.length < key.length; j++) {
          joined += near[j].key;
          words.push(...near[j].words);
          if (joined === key) { best = { words, zh: '' }; bestD = near[i].t - ln.time; }
        }
      }
    }
    if (best && Math.abs(bestD) < 12) pairs.push({ ln, d: bestD, ...best });
  }
  if (pairs.length < Math.max(2, song.lines.length * 0.3)) return null;
  const med = median(pairs.map(p => p.d));
  if (Math.abs(med) > 5) return { rejected: true, median: med, matched: pairs.length };
  const good = pairs.filter(p => Math.abs(p.d - med) <= 1.5);
  return {
    pairs: good, median: med, matched: good.length, total: song.lines.length,
    ratio: good.length / song.lines.length,
  };
}

function rankCandidates(list, song) {
  const nt = normText(song.title);
  const na = normText(song.artist).split(/[\/,、&]/).filter(Boolean);
  const score = (c) => {
    const t = normText(c.title);
    let s = 0;
    if (t === nt) s += 3; else if (t.includes(nt) || nt.includes(t)) s += 1;
    const a = normText(c.artist);
    if (na.some(x => x && a.includes(x))) s += 2;
    if (/inst|カラオケ|off ?vocal|伴奏/i.test(c.title || '')) s -= 5;
    return s;
  };
  return list.map((c, i) => ({ c, s: score(c), i })).sort((x, y) => y.s - x.s || x.i - y.i).map(x => x.c);
}

export async function fetchWordTiming(song = state.song, { quiet = false } = {}) {
  if (!song?.lines?.length) return null;
  const results = [];
  const notes = [];
  let answered = 0;   // 有来源正常返回（而不是网络错误）才记录「已尝试」，网络故障时下次打开还会重试
  const q = [song.title, song.artist].filter(Boolean).join(' ');
  if (!quiet) setStatus('正在从网易云查找逐字时间轴…');
  try {
    const res = await api.online.neteaseSearch(q);
    answered++;
    for (const c of rankCandidates(res.results || [], song).slice(0, 3)) {
      const data = await api.online.neteaseLyric(c.id);
      const ext = (data.lines || []).filter(l => l.wordTiming?.length)
        .map(l => ({ text: l.text, words: l.wordTiming, zh: l.zh || '', roma: l.romaji || '' }));
      if (ext.length < 3) { notes.push(`网易云「${c.title}」无逐字数据`); continue; }
      const m = matchTiming(song, ext);
      if (m?.rejected) { notes.push(`网易云「${c.title}」时间相差 ${m.median.toFixed(1)}s，疑似不同版本`); continue; }
      if (m) results.push({ source: '网易云', ...m });
      if (m && m.ratio >= 0.7) break;
    }
  } catch (e) {
    notes.push('网易云：' + e.message);
  }
  if (!isWordMarks() && !results.some(r => r.ratio >= 0.7)) {
    if (!quiet) setStatus('正在从 PetitLyrics 查找逐字时间轴…');
    try {
      const res = await api.online.petit(song.title || '', song.artist || '');
      answered++;
      const m = matchTiming(song, (res.lines || []).map(l => ({ text: l.text, words: l.words })));
      if (m?.rejected) notes.push(`PetitLyrics 时间相差 ${m.median.toFixed(1)}s，疑似不同版本`);
      else if (m) results.push({ source: 'PetitLyrics', ...m });
      else notes.push('PetitLyrics 未匹配');
    } catch (e) {
      notes.push('PetitLyrics：' + e.message);
    }
  }
  const best = results.sort((a, b) => b.matched - a.matched)[0];
  if (state.song !== song) return null;
  if (!best) {
    if (answered) {
      song.syncInfo = { status: 'none', at: Date.now() / 1000, note: notes.join('；') };
      api.patchSong(song.id, { syncInfo: song.syncInfo }).catch(() => {});
    }
    setStatus('');
    if (!quiet) toast('没有找到可用的逐字时间轴：' + (notes.join('；') || '无结果') + '。可用「按音拍估算句尾」+「对齐」校准。', { ms: 6000 });
    return null;
  }
  const patches = [];
  let romaLines = 0;
  const lyricSource = song.lyricSource?.source || song.source;
  for (const p of best.pairs) {
    const patch = { id: p.ln.id, wordTiming: p.words };
    p.ln.wordTiming = p.words;
    if (!p.ln.zh && p.zh) { patch.zh = p.zh; p.ln.zh = p.zh; renderLineContent(p.ln); }
    // 网易云来源只使用所选曲目的罗马音，避免并行补时间轴时混入其他版本。
    if (!isWordMarks() && lyricSource !== 'netease' && !p.ln.wordsEdited
        && !p.ln.romaji && !p.ln.roMarks && !p.ln.roma && p.roma) {
      patch.roma = p.roma;
      patch.words = null;
      patch.romaVer = 0;
      p.ln.roma = p.roma;
      p.ln.words = null;
      p.ln.romaVer = 0;
      romaLines++;
    }
    patches.push(patch);
  }
  await api.patchLines(song.id, patches, { record: false });
  if (romaLines) { analysisGen++; analyzeSong(); }
  const coarse = best.pairs.filter(p => isCoarseTiming(p.words)).length;
  song.syncInfo = { status: 'ok', source: best.source, matched: best.matched, total: best.total,
    median: Math.round(best.median * 100) / 100, coarse, at: Date.now() / 1000 };
  await api.patchSong(song.id, { syncInfo: song.syncInfo }).catch(() => {});
  updateSongHeader();
  syncHighlight();
  const msg = `已从${best.source}获取${coarse > best.matched / 2 ? '分段时间（不是真正的逐字数据，段内已按音拍补全）' : '逐字时间轴'}：${best.matched}/${best.total} 句`
    + (Math.abs(best.median) >= 0.3 ? `（与 LRC 平均相差 ${best.median > 0 ? '+' : ''}${best.median.toFixed(2)} 秒，若听感不同步可点「对齐」）` : '');
  setStatus(msg);
  toast(msg, { ms: 4500 });
  return best;
}

export async function clearWordTiming() {
  const song = state.song;
  if (!song) return;
  const lines = song.lines.filter(l => l.wordTiming?.length);
  if (!lines.length) { toast('当前歌曲没有逐字时间轴'); return; }
  await api.patchLines(song.id, lines.map(l => ({ id: l.id, wordTiming: null })), { record: false });
  lines.forEach(l => { l.wordTiming = null; });
  song.syncInfo = { status: 'cleared', at: Date.now() / 1000 };
  await api.patchSong(song.id, { syncInfo: song.syncInfo }).catch(() => {});
  updateSongHeader();
  toast(`已清除 ${lines.length} 句的逐字时间轴，改用音拍估算`);
}

export async function translateMissing() {
  const song = state.song;
  if (!song) return;
  const todo = song.lines.filter(l => !l.zh && l.text.trim());
  if (!todo.length) { toast('所有行都已有中文'); return; }
  setStatus(`机器翻译 ${todo.length} 行…（MyMemory 免费接口，较慢）`);
  const patches = [];
  for (let i = 0; i < todo.length; i += 10) {
    const chunk = todo.slice(i, i + 10);
    try {
      const res = await api.online.translate(chunk.map(l => l.text), { from: isEnglish() ? 'en' : (isKorean() ? 'ko' : 'ja') });
      chunk.forEach((ln, j) => {
        const zh = res.results?.[j] || '';
        if (zh) { ln.zh = zh; renderLineContent(ln); patches.push({ id: ln.id, zh }); }
      });
      setStatus(`机器翻译 ${Math.min(i + 10, todo.length)}/${todo.length}`);
    } catch (e) {
      setStatus('翻译失败：' + e.message, { error: true });
      break;
    }
  }
  if (patches.length) await api.patchLines(song.id, patches, { record: true, kind: 'edit', note: '机器翻译' });
  setStatus(`翻译完成：${patches.length} 行`);
}

export function initSong() {
  bus.on('song:reload', ({ keepPosition } = {}) => state.song && openSong(state.song.id, { keepPosition }));
  bus.on('song:reanalyze', (opts) => analyzeSong(opts));
  bus.on('song:changed', () => updateSongHeader());
}

