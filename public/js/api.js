// 客户端数据层（无后端）：
//   设置 → localStorage；歌曲 / 编辑历史 / 快照 / 音频 / 词典 → IndexedDB（音频以 Blob 存储）
//   在线歌词源 → 浏览器直连（LRCLIB / PetitLyrics / MyMemory 翻译）
//               + Cloudflare Worker 代理（网易云 / Marumaru，路由见 worker/src/index.js）
// 接口签名与衍生版 jp-lyrics-studio 的 server/app.py 保持一致，前端模块无需感知存储差异。
import { songSummary } from './catalog.js';
import { cleanLine } from './state.js';
import { retimeLines } from './timing.js';
import { parseWordYrc } from './word-timing.js';
import { downloadText, bus } from './util.js';
import { collectWords } from './vocab-data.js';
import { makeAnalysisCache, canFillMeaning } from './ai-word-core.js';
import { detectLyricLang } from './langdetect.js';

// =============================================================== 常量
import { online } from './providers.js';
export { proxyBase } from './providers.js';
import { openDB, idbGet, idbPut, idbIndexAll, idbGetAll, songTx, purgeByIndex } from './storage.js';
import { isStudy } from './studies.js';

const SETTINGS_KEY = 'jls-settings';
const DEFAULT_SETTINGS = {
  songLang: 'ja',          // ja | en | ko（歌曲语言：日语走假名/罗马音，英语走 IPA，韩语走罗马字；英韩用按词标记）
  theme: 'dusk',            // dusk | auto | light | dark | mint | sand | sakura | sky | lavender
  viewMode: 'sing',         // sing（跟唱，高亮当前句并居中） | read（阅读平铺）
  layout: 'stack',          // stack（原文/罗马音/中文分行） | inline（逐词对照）
  wordStyle: 'none',         // none | box（边框） | tint（交替底色） | underline
  wordStyleLongOnly: false, // 仅对长句启用单词样式
  longLineChars: 14,
  showFurigana: true,
  showRomaji: true,
  romajiOnKana: false,    // 汉字和假名上方标注罗马音（日语）
  showEnIpa: true,        // 英语：音标行显示开关
  showKoRo: true,         // 韩语：罗马字行显示开关
  showZh: true,
  albumArt: true,
  kanaScript: 'hiragana',   // 注音显示：hiragana | katakana
  playbackRate: 1.0,
  preservePitch: true,
  volume: 1.0,              // 音量（0~1）
  muted: false,             // 静音（volume 保留原值，取消静音恢复）
  applySameLines: true,     // 编辑一行时同步到本曲相同歌词行
  motion: true,             // 界面动效（关掉后与系统「减弱动态效果」走同一套静态路径）
  voice: 'cn-default',
  fontScale: 1.0,          // 全局字号倍率（所有行统一缩放）
  // 分行字号（独立调整、单独持久化）：日语栈 + 英语栈 + 韩语栈 + 中文
  fontKa: 1.0,             // 日语：假名注音（ruby 上标）
  fontJp: 1.0,             // 日语：原文
  fontRo: 1.0,             // 日语：罗马音
  fontEnJp: 1.0,           // 英语：原文
  fontEnIpa: 1.0,          // 英语：音标行
  fontKoJp: 1.0,           // 韩语：原文
  fontKoRo: 1.0,           // 韩语：罗马字行
  fontZh: 1.0,             // 中文翻译（各语种共用）
  // 同步 / 单句播放
  estimateSungEnd: true,    // 无逐字时间轴时按假名音拍估算句尾
  estimateWordHighlight: false, // 无精确逐字时间时默认整行点亮
  segLead: 0.15,            // 单句播放提前开始（秒）
  segTrim: 0.2,             // 单句播放在下一句开始前提前结束（秒）
  autoWordTiming: true,     // 打开没有逐字时间轴的歌曲时自动获取
  cloudSync: true,          // 登录后启用云同步（本地变更防抖推送）
  songOrder: [],            // 曲库手动排序（歌曲 id 列表；随设置云同步）
  librarySort: 'manual',
  playlistListSort: 'default',
  vocabNotes: {},           // 单词本笔记（按词面：{meaning, source, note, starred}；随设置云同步）
  vocabCollections: [],
  playlists: [],            // 网易云歌单定义与逐首导入进度（随设置云同步，见 playlist-core.js）
  activePlaylistId: '',     // 当前选中的歌单（设备专属，mergeConfig 会跳过，不跨设备同步）
};

const SONG_FIELDS = new Set(['title', 'artist', 'album', 'offset', 'timeline', 'duration', 'syncInfo', 'lang', 'langManual', 'romaSynced']);
const LINE_FIELDS = new Set(['time', 'end', 'text', 'zh', 'words', 'wordsEdited', 'romaji', 'ruby', 'roma', 'romaVer', 'wordTiming', 'enMarks', 'koMarks', 'enWords', 'koWords', 'enIpa', 'koRomaji', 'roMarks', 'koRoMarks']);

const EXT_MIME = {
  mp3: 'audio/mpeg', m4a: 'audio/mp4', mp4: 'audio/mp4', aac: 'audio/aac',
  flac: 'audio/flac', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg',
  wav: 'audio/wav', webm: 'audio/webm',
};
const AUDIO_EXT = {
  'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a',
  'audio/aac': 'aac', 'audio/flac': 'flac', 'audio/x-flac': 'flac', 'audio/ogg': 'ogg',
  'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/wave': 'wav', 'audio/webm': 'webm', 'audio/opus': 'opus',
};

// =============================================================== 小工具
const now = () => Date.now();

function hex(n) {
  const bytes = new Uint8Array(n);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function deepClone(v) {
  if (typeof structuredClone === 'function') {
    try { return structuredClone(v); } catch { /* 含不可克隆值时回退 JSON */ }
  }
  return JSON.parse(JSON.stringify(v));
}

function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a), kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => deepEqual(a[k], b[k]));
}

function dateStamp() { // %y%m%d
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${String(d.getFullYear() % 100).padStart(2, '0')}${p(d.getMonth() + 1)}${p(d.getDate())}`;
}

function fullStamp() { // %Y%m%d%H%M%S
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

// 与衍生版 server/app.py 的 _norm 一致（用于替换歌词时的原文匹配）
function normKey(s) {
  return String(s || '').replace(/[\s　「」『』“”"'’‘.,，。！？!?…・･♪\-－—–~〜]+/g, '').toLowerCase();
}

function looksJapanese(s) {
  return /[぀-ヿ]/.test(s || '');
}

function guessMetaFromFilename(name) {
  const stem = String(name || '').replace(/\.[^.]+$/, '').trim();
  const m = /^(.+?)\s+-\s+(.+)$/.exec(stem);
  if (m) return { title: m[2].trim(), artist: m[1].trim() }; // 「歌手 - 歌名」
  return { title: stem, artist: '' };
}

// 多编码文本解码（与衍生版 _decode_text 对齐：BOM → utf-8 → gb18030 → shift_jis）
async function decodeTextFile(file) {
  const raw = new Uint8Array(await file.arrayBuffer());
  if (raw[0] === 0xff && raw[1] === 0xfe) return new TextDecoder('utf-16le').decode(raw);
  if (raw[0] === 0xfe && raw[1] === 0xff) return new TextDecoder('utf-16be').decode(raw);
  for (const enc of ['utf-8', 'gb18030', 'shift_jis']) {
    try {
      return new TextDecoder(enc, { fatal: true }).decode(raw).replace(/^\uFEFF/, '');
    } catch { /* 尝试下一种编码 */ }
  }
  return new TextDecoder('utf-8').decode(raw);
}

// =============================================================== LRC（移植自衍生版 server/lrc.py）
const TAG_RE = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
const META_RE = /^\[(ti|ar|al|by|offset|length|re|ve|au):(.*)\]\s*$/i;

function newLineId() {
  return 'l_' + hex(4);
}

function makeLine(time, text, extra) {
  const line = {
    id: newLineId(),
    time: Math.round(Number(time) * 1000) / 1000,
    end: null,
    text: String(text),
    zh: '',
    words: null,
    wordsEdited: false,
    romaji: null,
    ruby: null,
    wordTiming: null,
  };
  if (extra) {
    for (const [k, v] of Object.entries(extra)) {
      if (v != null) line[k] = v;
    }
  }
  return line;
}

// 增强 LRC 在句内用 <mm:ss.xx> 标出词的开始或上一词的结束。
function enhancedLine(content, start, offsetMs) {
  const markers = [...content.matchAll(/<(\d{1,3}):([0-5]?\d)(?:[.:](\d{1,3}))?>/g)];
  if (!markers.length) return null;
  let pos = 0, time = Math.round(start * 1000);
  const words = [];
  for (const m of markers) {
    const next = Math.max(0, (+m[1] * 60 + +m[2]) * 1000 + +(m[3] || '').padEnd(3, '0') - offsetMs);
    if (next < time) return null;
    const text = content.slice(pos, m.index);
    if (text) words.push({ text, starttime: time, endtime: next });
    time = next;
    pos = m.index + m[0].length;
  }
  if (pos < content.length) words.push({ text: content.slice(pos), starttime: time, endtime: null });
  const text = words.map(w => w.text).join('');
  return text.trim() ? { text, wordTiming: words } : null;
}

export function parseLrc(text) {
  const meta = {};
  const rawLines = String(text || '').replace(/\uFEFF/g, '').split(/\r\n|\n|\r/);
  const out = [];
  const boundaries = [];
  let offsetMs = 0;
  let hasTags = false;

  for (const raw of rawLines) {
    const m = META_RE.exec(raw.trim());
    if (m) {
      const key = m[1].toLowerCase();
      const val = m[2].trim();
      if (key === 'offset') {
        const n = parseInt(val, 10);
        if (Number.isFinite(n)) offsetMs = n;
      } else {
        meta[key] = val;
      }
      continue;
    }
    const stamps = [];
    TAG_RE.lastIndex = 0;
    let tm;
    while ((tm = TAG_RE.exec(raw)) !== null) {
      const mi = parseInt(tm[1], 10);
      const se = parseInt(tm[2], 10);
      const frac = tm[3];
      const ms = frac ? parseInt(frac.padEnd(3, '0').slice(0, 3), 10) : 0;
      if (se < 60) stamps.push(mi * 60 + se + ms / 1000);
    }
    if (stamps.length) hasTags = true;
    const content = raw.replace(TAG_RE, '').trim();
    boundaries.push(...stamps);
    if (!stamps.length || !content) continue;
    for (const t of stamps) {
      const time = Math.max(0, t - offsetMs / 1000);
      const enhanced = stamps.length === 1 && content.includes('<') && enhancedLine(content, time, offsetMs);
      out.push({ time, ...(enhanced || { text: content }) });
    }
  }

  if (!hasTags) {
    const yrc = parseWordYrc(rawLines.join('\n'));
    if (yrc.length) {
      const lines = yrc.map(l => makeLine(l.time, l.text, l));
      recomputeEnds(lines);
      return { lines, meta, timeline: 'synced' };
    }
    // 纯文本歌词：每行 4 秒的估算时间轴
    const plain = rawLines.filter((ln) => ln.trim() && !META_RE.test(ln.trim())).map((ln) => ln.trim());
    const lines = plain.map((t, i) => makeLine(i * 4, t));
    for (let i = 0; i < lines.length; i++) {
      lines[i].end = i + 1 < lines.length ? lines[i + 1].time : lines[i].time + 4;
    }
    return { lines, meta, timeline: 'synthetic' };
  }

  out.sort((a, b) => a.time - b.time);
  // 双语 LRC：同一时间戳的第二行视为翻译
  const merged = [];
  for (const item of out) {
    const last = merged[merged.length - 1];
    if (last && Math.abs(last.time - item.time) < 1e-6 && !last.zh) {
      if (looksJapanese(last.text) && !looksJapanese(item.text)) {
        last.zh = item.text;
        continue;
      }
    }
    merged.push(item);
  }

  const uniq = [...new Set(boundaries.map((b) => Math.round((b - offsetMs / 1000) * 1000) / 1000))].sort((a, b) => a - b);
  const lines = [];
  for (const item of merged) {
    const ln = makeLine(item.time, item.text, { zh: item.zh || '' });
    ln.end = uniq.find((b) => b > ln.time + 1e-6) ?? null;
    if (item.wordTiming?.length > 1) {
      const last = item.wordTiming.at(-1);
      if (last.endtime == null) last.endtime = Math.max(last.starttime, Math.round(ln.end * 1000));
      ln.wordTiming = item.wordTiming;
    }
    lines.push(ln);
  }
  return { lines, meta, timeline: 'synced' };
}

export function recomputeEnds(lines) {
  lines.sort((a, b) => (a.time || 0) - (b.time || 0));
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    const nxt = i + 1 < lines.length ? lines[i + 1].time : null;
    const curEnd = ln.end;
    if (nxt == null) {
      if (curEnd == null || curEnd <= ln.time) ln.end = null;
    } else if (curEnd == null || curEnd <= ln.time || curEnd > nxt) {
      ln.end = nxt;
    }
  }
}

function fmtTimeTag(t) {
  t = Math.round(Math.max(0, Number(t) || 0)*100)/100;
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${String(m).padStart(2, '0')}:${s.toFixed(2).padStart(5, '0')}`;
}

function buildLrc(lines, meta, withZh) {
  const head = [];
  if (meta) {
    if (meta.title) head.push(`[ti:${meta.title}]`);
    if (meta.artist) head.push(`[ar:${meta.artist}]`);
  }
  const body = [];
  for (const ln of lines || []) {
    if (!ln.text) continue;
    body.push(`[${fmtTimeTag(ln.time || 0)}]${ln.text}`);
    if (withZh && ln.zh) body.push(`[${fmtTimeTag(ln.time || 0)}]${ln.zh}`);
  }
  return [...head, ...body].join('\n');
}

// 与衍生版 app.py 的 _normalize_lines 一致
function normalizeLines(items) {
  const lines = [];
  for (const it of items || []) {
    const text = String(it.text || '').trim();
    if (!text) continue;
    const t = Number(it.time);
    if (!Number.isFinite(t)) continue;
    const ln = makeLine(t, text);
    for (const k of LINE_FIELDS) {
      if (k === 'time' || k === 'text') continue;
      if (k in it && it[k] != null && it[k] !== '') ln[k] = it[k];
    }
    if (it.id) ln.id = String(it.id);
    lines.push(cleanLine(ln));
  }
  recomputeEnds(lines);
  return lines;
}

// =============================================================== 设置（localStorage）
function readSettings() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') || {}; } catch { saved = {}; }
  const out = { ...DEFAULT_SETTINGS };
  for (const k of Object.keys(DEFAULT_SETTINGS)) {
    if (k in saved) out[k] = saved[k];
  }
  return out;
}

async function settings() {
  return readSettings();
}

async function saveSettings(patch) {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') || {}; } catch { saved = {}; }
  for (const [k, v] of Object.entries(patch || {})) {
    if (k in DEFAULT_SETTINGS) saved[k] = v;
  }
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(saved));
  bus.emit('local:dirty', { type: 'settings', keys:Object.keys(patch || {}) });
  return readSettings();
}

// =============================================================== 词典（IndexedDB）
async function dictionary() {
  const rows = await idbGetAll('dictionary');
  const out = {};
  for (const r of rows) {
    out[r.surface] = { k: r.k, r: r.r, fixed: !!r.fixed, updatedAt: r.updatedAt };
  }
  return out;
}

async function saveDictionary(entries, remove = []) {
  const db = await openDB();
  await new Promise((resolve, reject) => {
    const t = db.transaction('dictionary', 'readwrite');
    const store = t.objectStore('dictionary');
    for (const [surface, val] of Object.entries(entries || {})) {
      const key = String(surface).trim();
      if (!key || !val || typeof val !== 'object') continue;
      store.put({
        surface: key,
        k: String(val.k || ''),
        r: String(val.r || ''),
        fixed: val.fixed === undefined ? true : !!val.fixed,
        updatedAt: now(),
      });
    }
    for (const surface of remove || []) {
      store.delete(String(surface));
    }
    t.oncomplete = resolve;
    t.onerror = () => reject(t.error || new Error('IndexedDB 写入失败'));
    t.onabort = () => reject(t.error || new Error('IndexedDB 事务中止'));
  });
  bus.emit('local:dirty', { type: 'dictionary' });
  return dictionary();
}

// =============================================================== 歌曲（IndexedDB）
function makeSongRecord({ title, artist, album, source = 'local', sourceId, lines, timeline = 'none', duration = 0, lang = null }) {
  return {
    id: `${dateStamp()}-${hex(3)}`,
    title: title || '未命名歌曲',
    artist: String(artist || ''),
    album: String(album || ''),
    source: source || 'local',
    sourceId: String(sourceId || ''),
    lang: lang || detectLyricLang(lines) || null, // 语种：自动识别（识别不出为 null，随歌保存）
    duration: Number(duration) || 0,
    audio: null,
    timeline: lines ? timeline : 'none',
    offset: 0,
    syncInfo: null,
    lyricSource: null,
    lines: lines || [],
    createdAt: now(),
    updatedAt: now(),
    lastOpenedAt: now(),
  };
}

/**
 * 按手动排序整理曲库列表：order 里的按序在前，不在 order 里的新歌按最近打开置顶，
 * order 为空时退回「最近打开优先」。
 */
export function sortSongsByOrder(songs, order) {
  const pos = new Map((order || []).map((id, i) => [id, i]));
  const recency = (s) => s.lastOpenedAt || s.updatedAt || 0;
  const known = songs.filter((s) => pos.has(s.id)).sort((a, b) => pos.get(a.id) - pos.get(b.id));
  const fresh = songs.filter((s) => !pos.has(s.id)).sort((a, b) => recency(b) - recency(a));
  if (!order || !order.length) return songs.slice().sort((a, b) => recency(b) - recency(a));
  return [...fresh, ...known];
}

// Only retain lightweight metadata. Update it after committed writes, never on abort.
let catalog, catalogTask, catalogExpires = 0;
function invalidateCatalog(){
  catalog = null;
  catalogTask = null;
}
// A different tab may edit the same IndexedDB. Never forward lyrics over
// the channel. The short expiry also covers older clients without a sender.
let catalogChannel;
if (typeof window !== 'undefined' && typeof window.BroadcastChannel === 'function') {
  try {
    catalogChannel = new window.BroadcastChannel('jls-catalog-v1');
    catalogChannel.onmessage = () => {
      invalidateCatalog();
      bus.emit('study:dirty');
    };
  } catch { /* private browsing */ }
}
bus.on('catalog:write',({id,song})=>{
  catalogChannel?.postMessage(id);
  catalogTask=null;
  if(!catalog) return;
  if(song) catalog.set(id,songSummary(song));
  else catalog.delete(id);
});

async function readCatalog(){
  // First open must run on the page so the guest seed can read localStorage.
  await openDB();
  if(typeof Worker!=='undefined'){
    let worker;
    try{
      worker=new Worker(new URL('./catalog-worker.js',import.meta.url),{type:'module'});
      return await new Promise((resolve,reject)=>{
        worker.onmessage=({data})=>data.error?reject(new Error(data.error)):resolve(data.rows);
        worker.onerror=worker.onmessageerror=reject;
        worker.postMessage(null);
      });
    }catch{}finally{worker?.terminate();}
  }
  return (await idbGetAll('songs')).map(songSummary);
}

async function catalogRows(){
  if (catalog && performance.now() >= catalogExpires) invalidateCatalog();
  while(!catalog){
    const task=catalogTask ??= readCatalog();
    try{
      const rows=await task;
      if(task===catalogTask){
        catalog=new Map(rows.map(s=>[s.id,s]));
        catalogExpires=performance.now()+4000;
      }
    }finally{ if(task===catalogTask) catalogTask=null; }
  }
  return Array.from(catalog.values(),s=>({...s}));
}
async function songs() {
  return sortSongsByOrder(await catalogRows(), readSettings().songOrder);
}
async function cloudCatalog(){
  return (await catalogRows()).filter(s=>!isStudy(s.id));
}

/** 保存曲库手动排序（存进设置，随云同步传播），返回排序后的列表。 */
async function setOrder(ids) {
  const known = new Set((await catalogRows()).map((s) => s.id));
  const order = (ids || []).filter((id) => known.has(id));
  await saveSettings({ songOrder: order });
  return songs();
}

// =============================================================== 单词本（纯客户端整理，笔记随设置云同步）

/** 整理单词：songId 省略或 'all' 时覆盖全部歌曲。释义 / 收藏笔记按词面合并（跨歌曲共享）。 */
async function vocab(songId, { includeExcluded = false, signal } = {}) {
  const { songOrder: order, vocabNotes: notes } = readSettings();
  const query = { songId, order, notes, includeExcluded };
  signal?.throwIfAborted();
  if ((songId && songId !== 'all') || typeof Worker === 'undefined') return collectWords(query);
  let worker;
  let cancel;
  try {
    worker = new Worker(new URL('./vocab-worker.js', import.meta.url), { type: 'module' });
    return await new Promise((resolve, reject) => {
      cancel = () => reject(signal.reason);
      signal?.addEventListener('abort', cancel, { once: true });
      worker.onmessage = ({data}) => data.error ? reject(new Error(data.error)) : resolve(data);
      worker.onmessageerror = worker.onerror = reject;
      worker.postMessage(query);
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    // 旧版 WebView 或离线无法加载 worker 时回退到同一份统计逻辑。
    return collectWords(query);
  } finally {
    if (cancel) signal?.removeEventListener('abort', cancel);
    worker?.terminate();
  }
}

/** 保存单词笔记、收藏归属与错题状态；只更新传入字段，按词面跨歌曲共享。 */
async function saveVocabNotes(items) {
  const settings = readSettings();
  const notes = { ...(settings.vocabNotes || {}) };
  for (const it of items || []) {
    const key = String(it?.surface || '').trim();
    if (!key) continue;
    if (it.collectionIds !== undefined && !Array.isArray(it.collectionIds)) throw new Error('词库选择无效');
    if (it.collectionIds?.some(id => !settings.vocabCollections.some(c => c.id === id))) throw new Error('所选词库不存在，请重新选择');
    if (it.studiedAt !== undefined && (!Number.isFinite(it.studiedAt) || it.studiedAt < 0)) throw new Error('学习时间无效');
    const old = notes[key] || {};
    const keepMeaning = it.source === 'ai'
      ? !canFillMeaning({ t: key, meaning: old.meaning, meaningSource: old.source })
      : it.source === 'auto' && (old.source === 'user' || old.source === 'ai' || !!old.meaning?.trim());
    const updatedAt = Math.max(Date.now(), (Number(old.updatedAt) || 0) + 1);
    const next = {
      kana: it.kana !== undefined ? String(it.kana || '') : (old.kana || ''),
      meaning: !keepMeaning && it.meaning !== undefined ? String(it.meaning || '') : (old.meaning || ''),
      source: !keepMeaning && it.source !== undefined ? String(it.source || '') : (old.source || ''),
      meaningAt: !keepMeaning && (it.meaning !== undefined || it.source !== undefined) ? updatedAt : (old.meaningAt || 0),
      note: it.note !== undefined ? String(it.note || '') : (old.note || ''),
      starred: it.starred !== undefined ? !!it.starred : !!old.starred,
      collectionIds: it.collectionIds !== undefined
        ? [...new Set(it.collectionIds)]
        : (old.collectionIds || []),
      mistake: it.mistake !== undefined ? !!it.mistake : !!old.mistake,
      mistakeCount: (old.mistakeCount || 0) + (it.mistake === true ? 1 : 0),
      romaji: it.romaji !== undefined ? String(it.romaji || '') : (old.romaji || ''),
      studiedAt: it.studiedAt !== undefined ? it.studiedAt : (old.studiedAt || 0),
      excluded: it.excluded !== undefined ? !!it.excluded : !!old.excluded,
      excludedAt: it.excluded !== undefined ? updatedAt : (old.excludedAt || 0),
      analysis: it.analysis !== undefined
        ? (it.analysis === null ? null : makeAnalysisCache({ k: it.kana ?? old.kana }, it.analysis.data))
        : (old.analysis || null),
      analysisAt: it.analysis !== undefined ? updatedAt : (old.analysisAt || 0),
      updatedAt,
    };
    notes[key] = next;
  }
  await saveSettings({ vocabNotes: notes });
  return { ok: true };
}

async function markVocabStudied(entry) {
  const surface = String(entry?.t || '').trim();
  if (!surface) throw new Error('无法记录空单词');
  const note = readSettings().vocabNotes?.[surface];
  if (note?.excluded || note?.studiedAt) return { studiedAt: note.studiedAt || 0 };
  const studiedAt = Date.now();
  await saveVocabNotes([{ surface, kana: entry.k, romaji: entry.r, studiedAt }]);
  return { studiedAt };
}

async function createVocabCollection(name) {
  const clean = String(name || '').trim();
  if (!clean || clean.length > 50) throw new Error('词库名称需为 1～50 个字符');
  const collections = readSettings().vocabCollections;
  if (collections.some(c => c.name.toLowerCase() === clean.toLowerCase())) throw new Error('词库名称已存在');
  const collection = { id: 'vc_' + hex(8), name: clean };
  await saveSettings({ vocabCollections: [...collections, collection] });
  bus.emit('vocab:collections-changed');
  return collection;
}

// “最近打开”也要原子更新，避免旧副本覆盖同时提交的歌词。
async function song(id) {
  return songTx(id, record => { record.lastOpenedAt = now(); }, { notify: false });
}

async function createSong(input, onProgress) {
  const fd = input instanceof FormData ? input : null;
  const get = (k) => (fd ? fd.get(k) : input[k]);
  let title = String(get('title') || '').trim();
  let artist = String(get('artist') || '').trim();
  const album = String(get('album') || '').trim();

  let lrc = String(get('lrc') || '');
  const lrcFile = get('lrcFile');
  if (lrcFile && lrcFile.name) lrc = await decodeTextFile(lrcFile);

  let parsed = null;
  if (String(lrc || '').trim()) parsed = parseLrc(lrc);

  const audioFile = get('audio');
  const hasAudio = !!(audioFile && audioFile.name);

  // 标题优先级：手填 > LRC 元信息 > 音频文件名 > LRC 文件名
  if (!title && parsed?.meta?.ti) title = parsed.meta.ti;
  if (!artist && parsed?.meta?.ar) artist = parsed.meta.ar;
  if (!title && hasAudio) {
    const g = guessMetaFromFilename(audioFile.name);
    title = g.title;
    if (!artist) artist = g.artist;
  }
  if (!title && lrcFile && lrcFile.name) {
    const g = guessMetaFromFilename(lrcFile.name);
    title = g.title;
    if (!artist) artist = g.artist;
  }

  const rec = makeSongRecord({
    title, artist, album,
    source: 'local',
    lines: parsed ? parsed.lines : [],
    timeline: parsed ? parsed.timeline : 'none',
    lang: detectLyricLang(parsed ? parsed.lines : []),
  });
  await idbPut('songs', rec);

  if (hasAudio) {
    try {
      Object.assign(rec, await storeAudio(rec, audioFile, audioFile.name, audioFile.type || ''));
    } catch (e) {
      await deleteSong(rec.id);
      throw e;
    }
  }
  if (onProgress) onProgress(1);
  bus.emit('local:dirty', { type: 'song', id: rec.id });
  return rec;
}

/** 从联网来源导入（网易云 / LRCLIB / Marumaru）。同来源同 ID 已存在时直接返回旧条目（保留用户修改）。 */
async function importSong(payload) {
  const source = payload.source || 'online';
  const sourceId = String(payload.sourceId || '');
  if (sourceId) {
    const all = await idbGetAll('songs');
    const existing = all.find((s) => s.source === source && s.sourceId === sourceId);
    if (existing && !payload.force) return { song: existing, existed: true };
  }
  const lines = normalizeLines(payload.lines);
  const rec = makeSongRecord({
    title: payload.title, artist: payload.artist, album: payload.album,
    source, sourceId, lines,
    timeline: payload.timeline || 'synced',
    duration: payload.duration,
    lang: detectLyricLang(lines),
  });
  await idbPut('songs', rec);
  bus.emit('local:dirty', { type: 'song', id: rec.id });
  return { song: rec, existed: false };
}

async function patchSong(id, patch) {
  return songTx(id, (songRec) => {
    for (const [k, v] of Object.entries(patch || {})) {
      if (SONG_FIELDS.has(k)) songRec[k] = v;
    }
    songRec.updatedAt = now();
  });
}

async function deleteSongData(id) {
  const db = await openDB();
  await new Promise((resolve, reject) => {
    const t = db.transaction(['songs', 'history', 'snapshots', 'audio'], 'readwrite');
    t.objectStore('songs').delete(id);
    purgeByIndex(t.objectStore('history'), 'bySong', id);
    purgeByIndex(t.objectStore('snapshots'), 'bySong', id);
    t.objectStore('audio').delete(id);
    t.oncomplete = resolve;
    t.onerror = () => reject(t.error || new Error('IndexedDB 写入失败'));
    t.onabort = () => reject(t.error || new Error('IndexedDB 事务中止'));
  });
  bus.emit('catalog:write',{id});
  revokeAudioUrl(id);
  return { ok: true };
}

async function deleteSong(id) {
  const s = await idbGet('songs', id);
  if (!s) throw new Error(`未找到：${id}`);
  const out = await deleteSongData(id);
  if (!isStudy(id)) bus.emit('local:dirty', { type: 'song-delete', id });
  else bus.emit('study:dirty');
  return out;
}

// =============================================================== 音频（IndexedDB Blob + object URL）
async function storeAudio(songRec, blob, filename, contentType) {
  let ext = String(filename || '').split('.').pop().toLowerCase();
  if (!EXT_MIME[ext]) {
    ext = AUDIO_EXT[String(contentType || '').split(';')[0].trim().toLowerCase()];
  }
  if (!EXT_MIME[ext]) {
    throw new Error('无法识别的音频格式，请上传 mp3 / m4a / flac / ogg / wav（NCM 会在浏览器里先还原）');
  }
  const meta = { file: songRec.id + '.' + ext, mime: EXT_MIME[ext], size: blob.size, name: filename };
  const result = await songTx(songRec.id, (latest, tx) => {
    tx.objectStore('audio').put({ songId: latest.id, blob, ...meta });
    latest.audio = meta;
    latest.updatedAt = now();
  });
  revokeAudioUrl(songRec.id);
  return result;
}

async function uploadAudio(id, blob, filename, onProgress) {
  const s = await idbGet('songs', id);
  if (!s) throw new Error(`未找到：${id}`);
  if (onProgress) onProgress(1); // 本地写入即时完成
  return storeAudio(s, blob, filename || 'audio', blob.type || '');
}

async function deleteAudio(id) {
  revokeAudioUrl(id);
  return songTx(id, (songRec, t) => {
    t.objectStore('audio').delete(id);
    songRec.audio = null;
    songRec.updatedAt = now();
  });
}

/** 本设备音频索引（不含 Blob）：[{songId, size, mime, name}]，曲库缓存徽章用。 */
async function audioIndex() {
  const rows = await idbGetAll('audio');
  return rows.map((r) => ({ songId: r.songId, size: r.size || (r.blob && r.blob.size) || 0, mime: r.mime || '', name: r.name || '' }));
}

/** 仅删除本设备的音频 Blob（不动歌曲记录——云用户的「清除本设备缓存」，下次同步可重新下载）。 */
async function removeAudioBlob(id) {
  const db = await openDB();
  await new Promise((resolve, reject) => {
    const t = db.transaction('audio', 'readwrite');
    t.objectStore('audio').delete(id);
    t.oncomplete = resolve;
    t.onerror = () => reject(t.error || new Error('IndexedDB 写入失败'));
    t.onabort = () => reject(t.error || new Error('IndexedDB 事务中止'));
  });
  revokeAudioUrl(id);
  return { ok: true };
}

const audioUrlCache = new Map(); // songId → { bust, url }

/** 取音频的 object URL（Blob 从 IndexedDB 读出后生成；同 bust 复用，换 bust 时重建）。 */
async function audioUrl(id, bust = '') {
  const key = String(bust);
  const hit = audioUrlCache.get(id);
  if (hit && hit.bust === key) {
    audioUrlCache.delete(id);
    audioUrlCache.set(id, hit);
    return hit.url;
  }
  if (isStudy(id) && (await idbGet('songs', id))?.audio?.bundled) return 'music/' + id.at(-1) + '.mp3';
  const rec = await idbGet('audio', id);
  if (!rec) throw new Error('该歌曲还没有音频');
  // 并发的播放器和例句预览可能请求同一个 Blob。
  const existing = audioUrlCache.get(id);
  if (existing?.bust === key) return existing.url;
  const url = URL.createObjectURL(rec.blob);
  revokeAudioUrl(id);
  audioUrlCache.set(id, { bust: key, url });
  // 避免长歌单的每一首曲目都一直占用对象 URL。
  while (audioUrlCache.size > 6) revokeAudioUrl(audioUrlCache.keys().next().value);
  return url;
}

function revokeAudioUrl(id) {
  const hit = audioUrlCache.get(id);
  if (hit) {
    URL.revokeObjectURL(hit.url);
    audioUrlCache.delete(id);
  }
}

// =============================================================== 编辑历史（IndexedDB）
let histSeq = Date.now(); // 单调递增，模拟 SQLite rowid 的插入顺序

function addHistory(t, songId, entries) {
  const store = t.objectStore('history');
  for (const e of entries || []) {
    const rec = {
      id: 'h_' + hex(4),
      songId,
      ts: now(),
      seq: ++histSeq,
      lineId: e.lineId ?? null,
      kind: e.kind || 'edit',
      summary: e.summary || '',
      before: e.before ?? null,
      after: e.after ?? null,
    };
    if (e.group) rec.group = e.group;
    if (e.snapshot) rec.snapshot = e.snapshot;
    store.put(rec);
  }
}

/** 全文编辑前给整首歌词做快照，返回快照 ID（写进历史，撤销时整体恢复）。 */
function snapshotLines(t, songRec) {
  const sid = 's_' + fullStamp() + hex(2);
  t.objectStore('snapshots').put({
    id: sid,
    songId: songRec.id,
    createdAt: now(),
    timeline: songRec.timeline,
    lang: songRec.lang ?? null,
    syncInfo: songRec.syncInfo ?? null,
    lyricSource: songRec.lyricSource ?? null,
    romaSynced: songRec.romaSynced ?? false,
    lines: deepClone(songRec.lines || []),
  });
  return sid;
}

function wordsSig(line) {
  return (line.words || []).map((w) => [w.t ?? '', w.k ?? '', w.r ?? '', w.m ?? ''].join('\u0000')).join('\u0001');
}

function lineSummary(before, after) {
  if (before == null) return '新增行';
  const parts = [];
  if (before.text !== after.text) parts.push('原文');
  if (wordsSig(before) !== wordsSig(after)) {
    const bw = (before.words || []).map((w) => w.t ?? '').join('\u0001');
    const aw = (after.words || []).map((w) => w.t ?? '').join('\u0001');
    parts.push(bw === aw ? '读音/标记' : '分词');
  }
  if (wmSig(before) !== wmSig(after)
    || marksSig(before.enMarks) !== marksSig(after.enMarks)
    || marksSig(before.koMarks) !== marksSig(after.koMarks)) parts.push('注音/标记');
  if (marksSig(before.roMarks) !== marksSig(after.roMarks)
    || marksSig(before.koRoMarks) !== marksSig(after.koRoMarks)) parts.push('读音标记');
  if (before.romaji !== after.romaji) parts.push('罗马音');
  if (before.enIpa !== after.enIpa || before.koRomaji !== after.koRomaji) parts.push('注音');
  if (before.zh !== after.zh) parts.push('中文');
  if (before.time !== after.time) parts.push('时间');
  return parts.join('、') || '无变化';
}

function wmSig(line) {
  const words = line.enWords || line.koWords;
  if (!words) return '';
  return words.map((w) => [w.t ?? '', w.p ?? 0, w.r ?? ''].join('\u0000')).join('\u0001');
}

function marksSig(marks) {
  if (!marks || typeof marks !== 'object') return '';
  return JSON.stringify(marks);
}

/** 按行 ID 局部更新歌词行。lines: [{id, ...要修改的字段}]；record=true 写入编辑历史。 */
async function patchLines(id, patches, opts = {}) {
  const { record = false, kind = 'edit', note = '' } = opts;
  return songTx(id, (songRec, t) => {
    const byId = new Map((songRec.lines || []).map((ln) => [ln.id, ln]));
    const hist = [];
    const changed = [];
    let timeChanged = false;
    for (const patch of patches || []) {
      const ln = byId.get(patch.id);
      if (!ln) continue;
      if (opts.guard === 'analysis' && (ln.wordsEdited || ln.text !== patch.expectedText)) continue;
      if (opts.guard === 'translation' && (ln.zh || ln.text !== patch.expectedText)) continue;
      if (opts.guard === 'timing' && (ln.wordTiming?.length || ln.text !== patch.expectedText || ln.time !== patch.expectedTime)) continue;
      const before = deepClone(ln);
      for (const [k, v] of Object.entries(patch)) {
        if (!LINE_FIELDS.has(k)) continue;
        if (opts.guard === 'timing') {
          if (k === 'zh' && ln.zh) continue;
          if (['roma','words','romaVer'].includes(k) && (before.wordsEdited || before.romaji || before.roMarks || before.roma)) continue;
        }
        ln[k] = v;
        if (k === 'time') timeChanged = true;
      }
      if (deepEqual(before, ln)) continue;
      changed.push(ln);
      if (record) {
        const summary = lineSummary(before, ln);
        hist.push({
          lineId: ln.id, kind,
          summary: summary + (note ? '：' + note : ''),
          before, after: deepClone(ln),
        });
      }
    }
    if (hist.length > 1) {
      // 同一次操作（如同步到副歌的多行）归为一组，撤销时一起恢复
      const group = 'g_' + hex(4);
      for (const e of hist) e.group = group;
    }
    if (timeChanged) recomputeEnds(songRec.lines);
    if (changed.length) {
      songRec.updatedAt = now();
      addHistory(t, id, hist);
    }
    return {
      updated: changed.map((ln) => ln.id),
      lines: timeChanged ? songRec.lines : changed,
      resorted: timeChanged,
    };
  });
}

/** 整体替换歌词（全文编辑 / 绑定联网歌词 / 补传 LRC）。
 *  keepEdits：新旧行按原文匹配，原文未变的行保留分词/读音/标记/中文与行 ID。 */
async function replaceLyrics(id, payload) {
  const keepEdits = payload.keepEdits === undefined ? true : !!payload.keepEdits;
  return songTx(id, (songRec, t) => {
    let newLines;
    let timeline;
    if (payload.lrc != null) {
      const parsed = parseLrc(payload.lrc);
      newLines = parsed.lines;
      timeline = parsed.timeline;
    } else {
      newLines = normalizeLines(payload.lines);
      timeline = payload.timeline || (newLines.length ? 'synced' : 'none');
    }
    if (payload.timeline) timeline = payload.timeline;

    if (keepEdits && songRec.lines && songRec.lines.length) {
      const oldSource = songRec.lyricSource || { source: songRec.source, sourceId: songRec.sourceId };
      const sourceChanged = payload.source && (oldSource.source !== payload.source
        || String(oldSource.sourceId || '') !== String(payload.sourceId || ''));
      const pool = new Map();
      for (const old of songRec.lines) {
        const key = normKey(old.text);
        if (!pool.has(key)) pool.set(key, []);
        pool.get(key).push(old);
      }
      const usedIds = new Set();
      for (const ln of newLines) {
        const cands = pool.get(normKey(ln.text)) || [];
        let old = cands.find((c) => !usedIds.has(c.id)) || null;
        if (old == null && cands.length) old = cands[0];
        if (!old) continue;
        if (!usedIds.has(old.id)) {
          ln.id = old.id;
          usedIds.add(old.id);
        }
        for (const k of ['words', 'wordsEdited', 'romaji', 'ruby', 'roma', 'romaVer', 'enMarks', 'koMarks', 'enWords', 'koWords', 'enIpa', 'koRomaji', 'roMarks', 'koRoMarks']) {
          if (sourceChanged && (k === 'roma' || k === 'romaVer')) continue;
          const empty = (v) => v == null || v === false || v === '';
          if (empty(ln[k]) && !empty(old[k])) ln[k] = deepClone(old[k]);
        }
        if (!ln.wordsEdited && (sourceChanged || (ln.roma || '') !== (old.roma || ''))) {
          ln.words = null;
          ln.romaVer = 0;
        }
        if (!ln.zh && old.zh) ln.zh = old.zh;
        if (!ln.wordTiming && old.wordTiming && Math.abs(old.time - ln.time) < 0.5) {
          ln.wordTiming = old.wordTiming;
        }
      }
    }

    const snap = snapshotLines(t, songRec);
    songRec.lines = newLines.map(cleanLine);
    songRec.timeline = newLines.length ? timeline : 'none';
    songRec.syncInfo = null; // 歌词变了：允许重新自动获取逐字时间轴
    // 用户手动指定过语种则以手动为准；否则按新歌词重新自动识别
    if (!songRec.langManual) {
      const detected = detectLyricLang(songRec.lines);
      if (detected && detected !== songRec.lang) songRec.lang = detected;
      else if (!detected) songRec.lang = null;
    }
    if (payload.source) {
      songRec.lyricSource = { source: payload.source, sourceId: String(payload.sourceId || '') };
      songRec.romaSynced = false;
    }
    songRec.updatedAt = now();
    addHistory(t, id, [{
      lineId: null, kind: 'lyrics',
      summary: payload.note || `替换歌词（${newLines.length} 行）`,
      snapshot: snap,
    }]);
  });
}

// 保存打点时将歌词与时间轴元数据放入同一个事务，撤销也用同一份快照。
async function saveTapTiming(id, lineIds, stamps) {
  return songTx(id, (song, tx) => {
    if (song.lines.length !== lineIds.length || song.lines.some((line,i) => line.id !== lineIds[i])) {
      throw new Error('打轴期间歌词已更改，请重新打开歌曲');
    }
    const lines = retimeLines(song.lines, stamps);
    const snapshot = snapshotLines(tx, song);
    recomputeEnds(lines);
    song.lines = lines;
    song.timeline = 'synced';
    song.syncInfo = { source:'手动打轴' };
    song.updatedAt = now();
    addHistory(tx, id, [{ kind:'lyrics', summary:'手动打轴 ' + stamps.length + ' 句', snapshot }]);
  });
}

async function history(id) {
  const rows = await idbIndexAll('history', 'bySong', id);
  rows.sort((a, b) => (b.ts - a.ts) || (b.seq - a.seq));
  return rows.slice(0, 300).map(({ songId, seq, ...rest }) => rest);
}

/** 把某条历史恢复到修改前：行级 → 还原该行；全文级 → 还原整首快照。 */
async function revert(id, hid) {
  const entry = await idbGet('history', hid);
  if (!entry || entry.songId !== id) throw new Error('历史记录不存在');

  if (entry.kind === 'lyrics' || entry.lineId == null) {
    const snap = entry.snapshot ? await idbGet('snapshots', entry.snapshot) : null;
    if (!snap || snap.songId !== id) throw new Error('这条记录没有可恢复的快照');
    return songTx(id, (songRec, t) => {
      const newSnap = snapshotLines(t, songRec); // 先给当前歌词做快照，便于再撤销
      songRec.lines = (snap.lines || []).map(cleanLine);
      songRec.timeline = snap.timeline ?? songRec.timeline;
      // 旧快照只有时间轴和歌词。保留用户在替换后手动选择的语种。
      if (!songRec.langManual) {
        songRec.lang = Object.hasOwn(snap, 'lang') ? snap.lang : detectLyricLang(songRec.lines) || null;
      }
      for (const key of ['syncInfo', 'lyricSource', 'romaSynced']) {
        if (Object.hasOwn(snap, key)) songRec[key] = snap[key];
      }
      songRec.updatedAt = now();
      addHistory(t, id, [{
        lineId: null, kind: 'lyrics',
        summary: `撤销：${entry.summary || ''}`, snapshot: newSnap,
      }]);
    });
  }

  // 行级撤销（同组的多条一起恢复）
  let entries = [entry];
  if (entry.group) {
    const rows = await idbIndexAll('history', 'bySong', id);
    entries = rows.filter((r) => r.group === entry.group).sort((a, b) => (a.ts - b.ts) || (a.seq - b.seq));
  }
  return songTx(id, (songRec, t) => {
    const byId = new Map((songRec.lines || []).map((ln, i) => [ln.id, i]));
    const newHist = [];
    const newGroup = entries.length > 1 ? 'g_' + hex(4) : null;
    for (const e of entries) {
      const before = e.before;
      const idx = before ? byId.get(e.lineId) : undefined;
      if (idx == null || !before) continue;
      const cur = deepClone(songRec.lines[idx]);
      songRec.lines[idx] = deepClone(before);
      newHist.push({
        lineId: before.id, kind: 'revert', summary: `撤销：${e.summary || ''}`,
        before: cur, after: deepClone(before), group: newGroup,
      });
    }
    if (!newHist.length) throw new Error('该行已不存在（可能已被全文编辑替换）');
    recomputeEnds(songRec.lines);
    songRec.updatedAt = now();
    addHistory(t, id, newHist);
  });
}

/** 导出 LRC 文件（含可选中文翻译行），通过浏览器下载。 */
async function downloadLrc(id, zh = false) {
  const s = await idbGet('songs', id);
  if (!s) throw new Error(`未找到：${id}`);
  const text = buildLrc(s.lines || [], { title: s.title, artist: s.artist }, !!zh);
  const fname = `${s.artist || ''} - ${s.title || ''}`
    .replace(/^[\s-]+|[\s-]+$/g, '')
    .replace(/[\\/:*?"<>|]+/g, '_') || 'lyrics';
  downloadText(`${fname}.lrc`, text);
  return { ok: true };
}

async function rawSongs() {
  const rows = await idbGetAll('songs');
  return rows.filter(s => !isStudy(s.id)).map((s) => ({ ...s, lines: (s.lines || []).map(cleanLine) }));
}

async function rawSong(id) {
  if (isStudy(id)) return null;
  const s = await idbGet('songs', id);
  if (!s) return null;
  s.lines = (s.lines || []).map(cleanLine);
  return s;
}

/** 按原样写入歌曲记录（不更新 updatedAt，不触发同步事件）。 */
async function putSongRaw(song) {
  const rec = { ...song, lines: (song.lines || []).map(cleanLine) };
  await idbPut('songs', rec);
  return rec;
}

/** 写入音频 Blob（不动歌曲记录的 updatedAt）。返回与 song.audio 一致的元数据。 */
async function putAudioRaw(songId, blob, mime, size, name) {
  let ext = String(name || '').split('.').pop().toLowerCase();
  if (!EXT_MIME[ext]) ext = AUDIO_EXT[String(mime || '').split(';')[0].trim().toLowerCase()];
  if (!EXT_MIME[ext]) throw new Error(`无法识别的音频格式：${mime || name}`);
  const meta = {
    file: `${songId}.${ext}`,
    mime: EXT_MIME[ext],
    size: size || blob.size,
    name: name || `${songId}.${ext}`,
  };
  await idbPut('audio', { songId, blob, ...meta });
  return meta;
}

async function getAudioBlob(id) {
  if (isStudy(id) && (await idbGet('songs', id))?.audio?.bundled) {
    const response = await fetch('music/' + id.at(-1) + '.mp3');
    if (!response.ok) throw new Error('示例音频加载失败');
    return { songId: id, blob: await response.blob() };
  }
  return (await idbGet('audio', id)) || null;
}

/** 按原样写入词典条目（保留各自的 updatedAt，不触发同步事件）。 */
async function putDictionaryRaw(entries) {
  const db = await openDB();
  await new Promise((resolve, reject) => {
    const t = db.transaction('dictionary', 'readwrite');
    const store = t.objectStore('dictionary');
    for (const [surface, val] of Object.entries(entries || {})) {
      const key = String(surface).trim();
      if (!key || !val || typeof val !== 'object') continue;
      store.put({
        surface: key,
        k: String(val.k || ''),
        r: String(val.r || ''),
        fixed: val.fixed === undefined ? true : !!val.fixed,
        updatedAt: Number(val.updatedAt) || now(),
      });
    }
    t.oncomplete = resolve;
    t.onerror = () => reject(t.error || new Error('IndexedDB 写入失败'));
    t.onabort = () => reject(t.error || new Error('IndexedDB 事务中止'));
  });
  return dictionary();
}

// =============================================================== 对外接口（与衍生版 server/app.py 的 API 形状一致）
export const api = {
  settings,
  saveSettings,
  dictionary,
  saveDictionary,

  songs,
  setOrder,
  vocab,
  saveVocabNotes,
  markVocabStudied,
  createVocabCollection,
  song,
  createSong,
  importSong,
  patchSong,
  deleteSong,
  uploadAudio,
  deleteAudio,
  audioUrl,
  audioIndex,
  removeAudioBlob,

  // 云同步底层（cloud.js 使用；不触发 local:dirty）
  rawSongs,
  cloudCatalog,
  rawSong,
  putSongRaw,
  putAudioRaw,
  getAudioBlob,
  putDictionaryRaw,
  deleteSongRaw: deleteSongData,

  /** lines: [{id, ...fields}]；record=true 写入编辑历史 */
  patchLines,
  replaceLyrics,
  saveTapTiming,
  history,
  revert,
  downloadLrc,
  parseLrc: async (lrc) => parseLrc(lrc),

  online,
};
