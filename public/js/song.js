import { isStudy } from './studies.js';
import { bindCover } from './covers.js';
// 歌曲生命周期：打开 / 重新加载 / 后台分词分析并回写 / 联网补充注音、逐字时间轴和翻译
import { $, toast, bus, setStatus, sleep, normText } from './util.js';
import { state } from './state.js';
import { api } from './api.js';
import { renderSong, renderLineContent, rerenderAllLines, applyDisplayClasses } from './render.js';
import { analyzeText, ensureTokenizer, wordsMatchText, hasUnreadWords, hasUnreadDigits, fallbackWords, parseRubyHTML, normRubyText, alignRubyToText, alignRubyByContext } from './analyzer.js';
import { ROMA_VER } from './source-roma.js';
import { loadSongAudio, tapSync, finishTapSync, lyricTime, seekLyric, syncHighlight } from './player.js';
import { findWordTiming, shouldAutoFetch, TIMING_VERSION } from './word-timing.js';
export { matchTiming } from './word-timing.js';
import { isCoarseTiming } from './timing.js';
import { isEnglish, isWordMarks } from './english.js';
import { loadCMUDict } from './ipa.js';
import { detectLyricLang } from './langdetect.js';
import { normalizeNeteaseLine } from './netease-lyrics.js';

let analysisGen = 0;
let openGeneration = 0;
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
  if (tapSync.active && !confirm('打开歌曲会取消尚未保存的打轴，继续吗？')) return null;
  if (tapSync.active) finishTapSync(false);
  const generation = ++openGeneration;
  const pos = keepPosition ? lyricTime() : 0;
  let song;
  try {
    song = await api.song(id);
    if (generation !== openGeneration) return null;
  } catch (e) {
    if (generation !== openGeneration) return null;
    toast('打开失败：' + e.message, { error: true });
    return null;
  }
  try {
    await offerNeteaseAnnotationRepair(song);
  } catch (e) {
    toast('清理括号假名失败：' + e.message, { error: true });
  }
  if (generation !== openGeneration) return null;
  ++analysisGen;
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

function maybeAutoWordTiming(song) {
  if (state.settings.autoWordTiming === false || !shouldAutoFetch(song)) return;
  return fetchWordTiming(song, { quiet: true }).catch(e => console.warn('[wordTiming]', e));
}

export function updateSongHeader() {
  const s = state.song;
  const art = $('#track-art');
  if (art) bindCover(art, s, true);
  $('#song-title').textContent = s ? s.title || '未命名歌曲' : 'JP Lyrics Sing';
  $('#song-artist').textContent = s ? [s.artist, isStudy(s.id) ? '原创练习曲' : ''].filter(Boolean).join(' · ') : '导入或搜索歌曲';
  $('#offset-input').value = String(s?.offset || 0);
  document.body.classList.toggle('has-song', !!s);
  document.body.classList.toggle('has-lyrics', !!s?.lines?.length);
  const tl = s?.timeline;
  const wt = s?.lines?.filter(l => l.wordTiming?.length).length || 0;
  const coarse = s?.lines?.filter(l => isCoarseTiming(l.wordTiming)).length || 0;
  $('#song-timeline').textContent = !s ? '' : tl === 'synced' ? (wt ? (coarse > wt / 2 ? '分段同步' : '逐字同步') : '同步时间轴') : tl === 'synthetic' ? '估算时间轴' : '无歌词';
  $('#estimate-word-option').hidden = !(s?.lines?.length > wt - coarse);
  const source = s?.syncInfo?.source;
  $('#song-timeline').title = wt
    ? `${wt}/${s.lines.length} 句有时间数据${source ? '（' + source + '）' : ''}，其中 ${coarse} 句为分段时间。`
    : tl === 'synced' ? '已同步到每句。可在菜单中获取逐字时间轴。' : '';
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
      await api.patchLines(song.id, batch, { record: false, guard: 'analysis' });
    } catch (e) {
      console.warn('[analyze] 回写失败', e);
    }
  };
  for (let i = 0; i < todo.length; i++) {
    if (gen !== analysisGen || state.song !== song) return;
    const ln = todo[i];
    const expectedText = ln.text;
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
    if (gen !== analysisGen || state.song !== song) return;
    if (ln.wordsEdited || ln.text !== expectedText) continue;
    const staleRoMarks = !!ln.roMarks;
    ln.words = JSON.parse(JSON.stringify(words));
    if (ln.roma) ln.romaVer = ROMA_VER;   // 这次的读音已经按来源罗马音校正过
    if (onlyUnedited || force) ln.romaji = ln.wordsEdited ? ln.romaji : null;
    if (staleRoMarks) ln.roMarks = null; // 重分析后词序号变化，罗马音行标记失效
    renderLineContent(ln);
    pending.push({ id: ln.id, expectedText, words: ln.words, ...(staleRoMarks ? { roMarks: null } : {}), ...(onlyUnedited || force ? { romaji: ln.romaji || null } : {}), ...(ln.romaVer ? { romaVer: ln.romaVer } : {}) });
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
  if (timing) tasks.push(maybeAutoWordTiming(song));
  await Promise.allSettled(tasks);
}

// openSong、导入后的自动补充和手动点击共享同一次查询。
const timingJobs = new WeakMap();

export async function fetchWordTiming(song = state.song, { quiet = false } = {}) {
  if (!song?.lines?.length) return null;
  const running = timingJobs.get(song);
  if (running) {
    if (!quiet) {
      running.quiet = false;
      setStatus('正在查找逐字时间轴…');
    }
    return running.promise;
  }
  if (song.lines.every(l => l.wordTiming?.length)) {
    if (!quiet) toast('所有歌词行已有逐字时间轴');
    return null;
  }
  const job = { quiet };
  timingJobs.set(song, job);
  try {
    job.promise = loadWordTiming(song, job);
    return await job.promise;
  } finally {
    timingJobs.delete(song);
  }
}

async function loadWordTiming(song, job) {
  if (!job.quiet) setStatus('正在查找逐字时间轴…');
  const original = song.lines.map(l => [l.text, l.time]);
  const current = () => state.song === song && !job.cancelled;
  const { best, failed, note } = await findWordTiming(song, api.online, { japanese: !isWordMarks(), current });
  if (!current()) return null;
  if (song.lines.length !== original.length || song.lines.some((l, i) => l.text !== original[i][0] || l.time !== original[i][1])) {
    if (!job.quiet) { setStatus(''); toast('歌词或行时间已修改，请重新获取逐字时间轴'); }
    return null;
  }
  if (!best) {
    if (!failed && (!song.syncInfo || ['ok', 'none'].includes(song.syncInfo.status))) {
      const status = song.lines.some(l => l.wordTiming?.length) ? 'ok' : 'none';
      song.syncInfo = { ...song.syncInfo, status, version: TIMING_VERSION, at: Date.now() / 1000, note };
      await api.patchSong(song.id, { syncInfo: song.syncInfo }).catch(() => {});
    }
    if (!job.quiet && current()) {
      setStatus('');
      const fallback = state.settings.estimateWordHighlight ? '缺少逐字时间的行按估算高亮。' : '缺少逐字时间的行将整行亮起。';
      toast('未找到可补充的逐字时间轴。' + (note ? note + '。' : '') + fallback, { ms: 5500 });
    }
    return null;
  }
  const patches = [];
  const lyricSource = song.lyricSource?.source || song.source;
  for (const p of best.pairs) {
    if (p.ln.wordTiming?.length) continue;
    const patch = { id: p.ln.id, expectedText: p.ln.text, expectedTime: p.ln.time, wordTiming: p.words };
    if (!p.ln.zh && p.zh) patch.zh = p.zh;
    // 网易云来源只使用所选曲目的罗马音，避免并行补时间轴时混入其他版本。
    if (!isWordMarks() && lyricSource !== 'netease' && !p.ln.wordsEdited
        && !p.ln.romaji && !p.ln.roMarks && !p.ln.roma && p.roma) {
      patch.roma = p.roma;
      patch.words = null;
      patch.romaVer = 0;
    }
    patches.push(patch);
  }
  const { lines } = await api.patchLines(song.id, patches, { record: false, guard: 'timing' });
  if (!current()) return null;
  if (!lines.length) {
    if (!job.quiet) { setStatus(''); toast('当前歌词已更新，没有可补充的行'); }
    return null;
  }
  const changed = new Map(lines.map(l => [l.id, l]));
  let reanalyze = false;
  for (const p of best.pairs) {
    const saved = changed.get(p.ln.id);
    if (!saved || p.ln.text !== saved.text || p.ln.time !== saved.time) continue;
    p.ln.wordTiming = saved.wordTiming;
    if (!p.ln.zh && saved.zh) p.ln.zh = saved.zh;
    if (!p.ln.roma && saved.roma && !p.ln.wordsEdited) {
      Object.assign(p.ln, { roma: saved.roma, words: null, romaVer: 0 });
      reanalyze = true;
    }
    renderLineContent(p.ln);
  }
  if (reanalyze) analyzeSong();
  const coarse = lines.filter(l => isCoarseTiming(l.wordTiming)).length;
  song.syncInfo = { status: 'ok', version: TIMING_VERSION, source: best.source, matched: song.lines.filter(l => l.wordTiming?.length).length, total: best.total,
    median: Math.round(best.median * 100) / 100, coarse, at: Date.now() / 1000 };
  await api.patchSong(song.id, { syncInfo: song.syncInfo }).catch(() => {});
  if (!current()) return null;
  updateSongHeader();
  syncHighlight();
  const msg = `已从${best.source}获取${coarse > lines.length / 2 ? '分段时间' : '逐字时间轴'}，补充了 ${lines.length}/${best.total} 句`
    + (Math.abs(best.median) >= 0.3 ? `（与 LRC 的时间差中位数为 ${best.median > 0 ? '+' : ''}${best.median.toFixed(2)} 秒，若听感不同步可点「对齐」）` : '');
  setStatus(msg);
  toast(msg, { ms: 4500 });
  return best;
}

export async function clearWordTiming() {
  const song = state.song;
  if (!song) return;
  const job = timingJobs.get(song);
  if (job) { job.cancelled = true; setStatus(''); }
  const lines = song.lines.filter(l => l.wordTiming?.length);
  if (!lines.length) { toast('当前歌曲没有逐字时间轴'); return; }
  await api.patchLines(song.id, lines.map(l => ({ id: l.id, wordTiming: null })), { record: false });
  lines.forEach(l => { l.wordTiming = null; renderLineContent(l); });
  song.syncInfo = { status: 'cleared', at: Date.now() / 1000 };
  await api.patchSong(song.id, { syncInfo: song.syncInfo }).catch(() => {});
  updateSongHeader();
  syncHighlight();
  toast(`已清除 ${lines.length} 句的逐字时间轴，改用${state.settings.estimateWordHighlight ? '逐词估算' : '整行高亮'}`);
}

export async function translateMissing() {
  const song = state.song;
  if (!song) return;
  const todo = song.lines.filter(l => !l.zh && l.text.trim());
  if (!todo.length) { toast('所有行都已有中文'); return; }
  setStatus(`机器翻译 ${todo.length} 行…（MyMemory 免费接口，较慢）`);
  const patches = [];
  const from = state.settings.songLang;
  let failure;
  for (let i = 0; i < todo.length; i += 10) {
    if (state.song !== song || from !== state.settings.songLang) return;
    const chunk = todo.slice(i, i + 10);
    try {
      const texts = chunk.map(l => l.text);
      const res = await api.online.translate(texts, { from });
      if (state.song !== song || from !== state.settings.songLang) return;
      chunk.forEach((ln, j) => {
        const zh = res.results?.[j] || '';
        if (zh && !ln.zh && ln.text === texts[j]) patches.push({ id: ln.id, expectedText: texts[j], zh });
      });
      setStatus(`机器翻译 ${Math.min(i + 10, todo.length)}/${todo.length}`);
    } catch (e) {
      failure = e;
      break;
    }
  }
  const result = patches.length ? await api.patchLines(song.id, patches, { record:true, note:'机器翻译', guard:'translation' }) : { lines:[] };
  if (state.song !== song) return;
  for (const saved of result.lines) {
    const ln = song.lines.find(line => line.id === saved.id);
    if (!ln || ln.zh || ln.text !== saved.text) continue;
    ln.zh = saved.zh;
    renderLineContent(ln);
  }
  const message = '已补充 ' + result.lines.length + ' / ' + todo.length + ' 行翻译';
  setStatus(failure ? message + '，翻译中断：' + failure.message : message, { error:!!failure });
}

export function initSong() {
  bus.on('song:closed', () => { ++analysisGen; ++openGeneration; finishTapSync(false); });
  bus.on('song:reload', ({ keepPosition } = {}) => state.song && openSong(state.song.id, { keepPosition }));
  bus.on('song:reanalyze', (opts) => analyzeSong(opts));
  bus.on('song:changed', () => updateSongHeader());
}
