import { normalizeNeteaseLine } from './netease-lyrics.js';
import { searchIndex, buildResultUrl } from './mmaru-index.js';
import { isCreditLine } from './credits.js';
import { sleep } from './util.js';

// =============================================================== 在线歌词源
// 网易云 / Marumaru 走本仓库的 Cloudflare Worker 代理（浏览器直连会被 CORS 拦截）；
// LRCLIB / AMLL / PetitLyrics / MyMemory 均允许跨域，浏览器直连。
// 本地开发 / GitHub Pages 下自动回落到独立部署的 Worker；可用 localStorage 键
// jplrc-proxy-base 覆盖（如本地 wrangler dev 的 http://127.0.0.1:8787），
// jplrc-proxy-off=1 可临时关闭网易云源。
const PROXY_FALLBACK = 'https://jp-lyrics-proxy.nepqaq.workers.dev';

export function proxyBase() {
  try {
    const custom = String(localStorage.getItem('jplrc-proxy-base') || '').trim();
    if (custom) return custom.replace(/\/+$/, '');
  } catch { /* localStorage 不可用时走默认 */ }
  try {
    const host = location.hostname;
    const isLocal = host === 'localhost' || host === '127.0.0.1' || host === '';
    const isGithubPages = /\.github\.io$/i.test(host);
    return (isLocal || isGithubPages) ? PROXY_FALLBACK : ''; // 同源部署（Worker 托管静态资源）
  } catch {
    return PROXY_FALLBACK;
  }
}

function neteaseDisabled() {
  try { return localStorage.getItem('jplrc-proxy-off') === '1'; } catch { return false; }
}

// 带超时的 JSON 请求：限流或线路不稳时不至于把整个搜索拖死
async function fetchJson(url, timeoutMs = 12000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      signal: ctrl.signal,
      // 跳过浏览器 HTTP 缓存：代理侧已有自己的缓存策略，浏览器再缓存一次
      // 会把一次临时的空结果固化下来，导致「明明有歌却搜不到」。
      cache: 'no-store',
    });
    let data = null;
    try { data = await response.json(); } catch { data = null; }
    if (!response.ok) {
      const err = data && data.error;
      const msg = typeof err === 'string' ? err : (err && err.message);
      throw new Error(msg || `代理 HTTP ${response.status}`);
    }
    return data || {};
  } catch (e) {
    if (e && e.name === 'AbortError') throw new Error(`请求超时（${Math.round(timeoutMs / 1000)}s）`);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

async function proxyJson(path, { timeout = 15000, retries = 0, retryDelay = 600 } = {}) {
  let lastErr = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fetchJson(proxyBase() + path, timeout);
    } catch (e) {
      lastErr = e;
      if (attempt < retries) await sleep(retryDelay);
    }
  }
  throw lastErr || new Error('代理请求失败');
}

function stamp() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

async function neteaseSearch(q, limit = 8) {
  if (neteaseDisabled()) throw new Error('网易云源已禁用（localStorage jplrc-proxy-off=1）');
  const norm = (s) => String(s ?? '').trim().toLowerCase();
  const matches = (data) => data?.query != null && norm(data.query) === norm(q);
  // 关键词放进路径（并附随机时间戳）：移动网络与中间缓存常把 URL 查询串丢掉，
  // 于是同一个 /api/search 缓存被不同关键词共用，返回上一个关键词的结果。
  // 同时保留 ?q= 形式，代理还没升级到路径式时仍可用。
  const buildUrls = () => {
    const tail = `limit=${limit}&_t=${stamp()}`;
    return [
      `/api/search/${encodeURIComponent(q)}?${tail}`,
      `/api/search?q=${encodeURIComponent(q)}&${tail}`,
    ];
  };
  let lastError = null;
  // 两轮：任一次都拿不到「关键词一致」的结果时，再换时间戳重新取
  for (let round = 0; round < 2; round++) {
    for (const url of buildUrls()) {
      let data;
      try {
        data = await fetchJson(proxyBase() + url, 9000);
      } catch (e) {
        lastError = e;
        continue;
      }
      if (matches(data)) {
        const results = Array.isArray(data?.results) ? data.results : [];
        return { query: q, results: results.slice(0, limit) };
      }
      lastError = new Error('返回结果与关键词不一致，请再点一次搜索');
    }
  }
  throw lastError || new Error('网易云搜索失败');
}

async function neteaseLyric(id) {
  if (neteaseDisabled()) throw new Error('网易云源已禁用（localStorage jplrc-proxy-off=1）');
  const data = await proxyJson(`/api/lyric?id=${encodeURIComponent(id)}&v=2`, { timeout: 15000 });
  if (!Array.isArray(data.lines) || !data.lines.length) throw new Error('该歌曲没有歌词');
  return { ...data, lines: data.lines.map(normalizeNeteaseLine) };
}

/**
 * 网易云单曲 → importSong 的标准 payload。
 * 搜索弹窗与歌单批量导入共用这一份映射（时间轴 / 翻译 / 逐字 / 罗马音 / 制作信息过滤），
 * 避免两套逻辑漂移。这里只做数据转换，绝不 openSong / autoEnrich / confirm，
 * 因此批量导入 1000 首不会弹窗、不会打开歌曲、不会触发额外的注音与翻译请求。
 */
async function neteaseSongPayload(item) {
  const data = await neteaseLyric(item.id);
  const lines = (data.lines || []).map((l) => ({
    time: Number(l.time),
    end: Number(l.duration) > 0 ? Number(l.time) + Number(l.duration) : null,
    text: l.text || '',
    zh: l.zh || '',
    wordTiming: Array.isArray(l.wordTiming) && l.wordTiming.length ? l.wordTiming : null,
    // 网易云自带的逐假名罗马音：分析时用来校正读音、给数字补读法
    roma: typeof l.romaji === 'string' && l.romaji.trim() ? l.romaji.trim() : null,
  })).filter((l) => Number.isFinite(l.time) && l.text);
  const kept = lines.filter((l) => !isCreditLine(l.text));
  if (!kept.length) throw new Error('该歌曲没有可用歌词');
  return {
    source: 'netease',
    sourceId: String(data.id || item.id),
    title: data.title || item.title || `歌曲 ${item.id}`,
    artist: data.artist || item.artist || '',
    album: data.album || item.album || '',
    duration: (Number(item.duration) || 0) / 1000, // 上游与歌单元数据都是毫秒
    lines: kept,
    timeline: 'synced',
    filteredCount: lines.length - kept.length,
  };
}

/** 搜公开歌单（路径式优先，兼容尚未升级的代理）。 */
async function playlistSearch(q, limit = 10) {
  if (neteaseDisabled()) throw new Error('网易云源已禁用（localStorage jplrc-proxy-off=1）');
  const norm = (s) => String(s ?? '').trim().toLowerCase();
  const tail = `limit=${limit}&_t=${stamp()}`;
  let lastError = null;
  for (const path of [
    `/api/playlist/search/${encodeURIComponent(q)}?${tail}`,
    `/api/playlist/search?q=${encodeURIComponent(q)}&${tail}`,
  ]) {
    try {
      const data = await proxyJson(path, { timeout: 12000 });
      if (data?.query != null && norm(data.query) !== norm(q)) continue; // 防串缓存
      return data;
    } catch (e) { lastError = e; }
  }
  throw lastError || new Error('歌单搜索失败');
}

/** 读取歌单详情（含全量 trackIds 与前 1000 首元数据）。 */
async function playlist(id) {
  if (neteaseDisabled()) throw new Error('网易云源已禁用（localStorage jplrc-proxy-off=1）');
  const data = await proxyJson(`/api/playlist?id=${encodeURIComponent(id)}`, { timeout: 20000, retries: 1 });
  if (!Array.isArray(data.tracks) || !data.tracks.length) {
    throw new Error('歌单为空或不可读（只支持公开歌单）');
  }
  return data;
}

/** 分批补齐第 1001 首之后的曲目元数据（Worker 单批上限 100）。 */
async function playlistTracks(ids, { artwork = false } = {}) {
  if (artwork && neteaseDisabled()) return { tracks: [] };
  const list = (Array.isArray(ids) ? ids : []).map(String).slice(0, 100);
  if (!list.length) return { tracks: [] };
  const path = `/api/playlist/tracks?ids=${encodeURIComponent(list.join(','))}`;
  if (artwork) return proxyJson(path + '&art=1', {timeout: 8500});
  return proxyJson(path, {
    timeout: 20000, retries: 1, retryDelay: 800,
  });
}

// LRCLIB 单次请求：限时 9s（限流时服务器会拖慢响应），503/429 退避重试一次
async function lrclibQuery(params) {
  const clean = {};
  for (const [k, v] of Object.entries(params)) {
    if (v) clean[k] = v;
  }
  if (!Object.keys(clean).length) return [];
  const url = new URL('https://lrclib.net/api/search');
  for (const [k, v] of Object.entries(clean)) url.searchParams.set(k, v);
  for (let attempt = 0; attempt < 2; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 9000);
    try {
      const r = await fetch(url.toString(), {
        signal: ctrl.signal,
        headers: { 'Lrclib-Client': 'jp-lyrics-studio' },
      });
      if (r.status === 429 || r.status === 503) {
        await sleep(500); // 服务器过载/限流，稍后重试
        continue;
      }
      if (r.status >= 400) return [];
      const data = await r.json();
      return Array.isArray(data) ? data : [];
    } catch (e) {
      if (attempt === 0) await sleep(500);
      else return [];
    } finally {
      clearTimeout(timer);
    }
  }
  return [];
}

// 搜索策略分两波：
// 第一波（并行）：全文 q + 整句当 track_name —— 覆盖绝大多数场景，一轮往返即出结果
// 第二波（并行）：「歌名 歌手」「歌手 歌名」拆分 —— 第一波结果不足时补充
async function lrclibSearch(q) {
  const query = String(q || '').trim();
  if (!query) return { query: q, results: [] };
  const waves = [[{ q: query }, { track_name: query }]];
  const tokens = query.split(/\s+/).filter(Boolean);
  if (tokens.length >= 2) {
    const second = [{ track_name: tokens.slice(0, -1).join(' '), artist_name: tokens[tokens.length - 1] }];
    if (tokens.slice(1).join(' ') !== tokens.slice(0, -1).join(' ')) {
      second.push({ track_name: tokens.slice(1).join(' '), artist_name: tokens[0] });
    }
    waves.push(second);
  }
  const seen = new Set();
  const out = [];
  for (const wave of waves) {
    const lists = await Promise.all(wave.map((p) => lrclibQuery(p)));
    for (const item of lists.flat()) {
      if (!item || item.id == null || seen.has(item.id)) continue;
      seen.add(item.id);
      out.push(item);
    }
    if (out.length >= 5) break;
  }
  // 有同步歌词的排前面
  out.sort((a, b) => (a.syncedLyrics ? 0 : 1) - (b.syncedLyrics ? 0 : 1));
  return { query: q, results: out.slice(0, 20) };
}

// marumaru 的 search-all 把整个关键词当一个词处理，「歌名 歌手」组合查询必然落空，
// 所以只按歌名搜，无结果时再用歌手名兜底
//
// 上游站内搜索已改为 Google CSE 宿主页（服务端搜索永远 0 结果），因此先走本地
// 离线索引 /data/marumaru-index.json 做模糊匹配；worker 的旧搜索路径保留作兜底，
// 上游若恢复可用即自然生效。
const MMARU_INDEX_LS_KEY = 'mmaru.index.v1';
const MMARU_INDEX_TTL = 7 * 24 * 3600 * 1000;   // 7 天
let mmaruIndexCache = null;                     // 解析后的索引（内存只解析一次）
let mmaruIndexPromise = null;

async function loadMarumaruIndex() {
  if (mmaruIndexCache) return mmaruIndexCache;
  if (mmaruIndexPromise) return mmaruIndexPromise;
  mmaruIndexPromise = (async () => {
    // localStorage 缓存 raw 文本（7 天 TTL），命中免网络
    try {
      const cell = JSON.parse(localStorage.getItem(MMARU_INDEX_LS_KEY) || 'null');
      if (typeof cell?.text === 'string' && Date.now() - (cell.fetched || 0) < MMARU_INDEX_TTL) {
        const idx = JSON.parse(cell.text);
        if (Number(idx?.v) === 1 && Array.isArray(idx.songs)) {
          mmaruIndexCache = idx;
          return idx;
        }
      }
    } catch (e) { console.debug('marumaru 索引 localStorage 缓存不可用', e); }
    // 网络加载（强缓存优先：索引随站点发布，内容随部署更新）
    const res = await fetch('data/marumaru-index.json', { cache: 'force-cache' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const text = await res.text();
    const idx = JSON.parse(text);
    if (Number(idx?.v) !== 1 || !Array.isArray(idx.songs)) throw new Error('索引格式不正确');
    mmaruIndexCache = idx;
    try { localStorage.setItem(MMARU_INDEX_LS_KEY, JSON.stringify({ fetched: Date.now(), text })); }
    catch (e) { console.debug('marumaru 索引写入 localStorage 失败（可能超出配额）', e); }
    return idx;
  })().catch((e) => {
    mmaruIndexPromise = null;   // 失败不固化，下次可重试；索引不可用时回落 worker 搜索
    console.debug('marumaru 离线索引加载失败，回落 worker 搜索', e);
    return null;
  });
  return mmaruIndexPromise;
}

async function marumaruSearch(title, artist = '') {
  // 1) 本地离线索引优先（含宽松二次匹配），命中即返回与 worker 相同的结果形状
  try {
    const idx = await loadMarumaruIndex();
    if (idx) {
      const items = searchIndex(idx, title, artist, 10)
        .map((r) => ({ url: buildResultUrl(r.id), title: r.title, artist: r.artist }))
        .filter((r) => r.url);
      if (items.length) return { results: items };
    }
  } catch (e) { console.debug('marumaru 本地索引匹配失败，回落 worker 搜索', e); }
  // 2) 兜底：原有 worker 抓取搜索（上游恢复后自然生效）
  const queries = [...new Set([String(title || '').trim(), String(artist || '').trim()])].filter(Boolean);
  for (const q of queries) {
    // 关键词走路径式并附时间戳（与网易云搜索同一套防移动缓存串结果的策略）；
    // marumaru 在国内移动网络上偶发较慢，超时放宽并重试一次，避免误报「暂不可用」
    const url = `/api/marumaru/search/${encodeURIComponent(q)}?_t=${stamp()}`;
    let data;
    try {
      data = await proxyJson(url, { timeout: 25000, retries: 1, retryDelay: 600 });
    } catch (e) {
      throw e;
    }
    if (data?.query != null && String(data.query).trim().toLowerCase() !== q.toLowerCase()) {
      throw new Error('返回结果与关键词不一致，请重试');
    }
    let items = Array.isArray(data?.results) ? data.results : [];
    if (!items.length) continue;
    if (artist) {
      const al = String(artist).toLowerCase();
      items = items.slice().sort((a, b) => {
        const aHit = `${a.title || ''} ${a.artist || ''}`.toLowerCase().includes(al) ? 1 : 0;
        const bHit = `${b.title || ''} ${b.artist || ''}`.toLowerCase().includes(al) ? 1 : 0;
        return bHit - aHit;
      });
    }
    return { results: items.slice(0, 10) };
  }
  return { results: [] };
}

async function marumaruLyric(url) {
  const data = await proxyJson(`/api/marumaru/lyric?url=${encodeURIComponent(url)}`, { timeout: 25000, retries: 1 });
  if (!Array.isArray(data?.lines) || !data.lines.length) {
    throw new Error('Marumaru 页面未能解析出歌词');
  }
  return data;
}

// AMLL TTML DB 按网易云 ID 发布的逐词歌词。只发数字 ID，不上传本地歌词和音频。
async function amllYrc(id) {
  if (!/^\d+$/.test(String(id))) return '';
  const response = await fetch('https://raw.githubusercontent.com/amll-dev/amll-ttml-db/refs/heads/main/ncm-lyrics/' + id + '.yrc', {
    signal: AbortSignal.timeout(7000), referrerPolicy: 'no-referrer',
  });
  if (response.status === 404) return '';
  if (!response.ok) throw new Error('HTTP ' + response.status);
  return response.text();
}

// =============================================================== PetitLyrics 逐字时间轴
function base64ToUtf8(b64) {
  const bin = atob(String(b64 || '').trim());
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder('utf-8').decode(bytes);
}

function parsePetitXml(xml) {
  try {
    const doc = new DOMParser().parseFromString(xml, 'text/xml');
    const ltype = doc.querySelector('lyricsType')?.textContent || '';
    const ldata = doc.querySelector('lyricsData')?.textContent || '';
    if (ltype !== '3' || !ldata) return [];
    const inner = new DOMParser().parseFromString(base64ToUtf8(ldata), 'text/xml');
    const lines = [];
    for (const lineEl of inner.querySelectorAll('line')) {
      const words = [];
      for (const wEl of lineEl.querySelectorAll('word')) {
        const text = (wEl.querySelector('wordstring')?.textContent || '').trim();
        if (!text) continue;
        words.push({
          starttime: parseInt(wEl.querySelector('starttime')?.textContent || '0', 10) || 0,
          endtime: parseInt(wEl.querySelector('endtime')?.textContent || '0', 10) || 0,
          text,
        });
      }
      const text = lineEl.querySelector('linestring')?.textContent || '';
      if (text || words.length) lines.push({ text, words });
    }
    return lines;
  } catch {
    return [];
  }
}

async function petit(title, artist = '') {
  let lastError;
  const cleanArtist = String(artist || '').split(/[,/&]| feat\.? /i)[0].trim();
  const keys = [...new Set([cleanArtist, ''])]; // 先带歌手名查，查不到再去掉
  for (const key of keys) {
    const form = new URLSearchParams();
    form.set('clientAppId', 'p1110417');
    form.set('lyricsType', '3');
    form.set('terminalType', '10');
    form.set('key_title', String(title || ''));
    if (key) form.set('key_artist', key);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 12000);
    try {
      const r = await fetch('https://p0.petitlyrics.com/api/GetPetitLyricsData.php', {
        method: 'POST',
        body: form,
        signal: ctrl.signal,
      });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const lines = parsePetitXml(await r.text());
      if (lines.length) return { lines };
    } catch (e) { lastError = e; }
    finally { clearTimeout(timer); }
  }
  if (lastError) throw lastError;
  return { lines: [] };
}

// =============================================================== MyMemory →中机器翻译（日/英/韩）
async function translate(texts, { from = 'ja' } = {}) {
  const langpair = (from === 'en' || from === 'ko' ? from : 'ja') + '|zh-CN';
  const list = (texts || []).map((t) => String(t)).slice(0, 200);
  const out = [];
  for (const t of list) {
    if (!t.trim()) {
      out.push('');
      await sleep(150);
      continue;
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 12000);
    try {
      const r = await fetch(
        `https://api.mymemory.translated.net/get?q=${encodeURIComponent(t)}&langpair=${langpair}`,
        { signal: ctrl.signal },
      );
      const data = r.ok ? await r.json() : null;
      out.push(data?.responseData?.translatedText || '');
    } catch {
      out.push('');
    } finally {
      clearTimeout(timer);
    }
    await sleep(150); // 免费接口限速
  }
  return { results: out };
}


// Background artwork requests use a single short attempt instead of interactive retries.
export async function searchAlbum(query) {
  if (neteaseDisabled()) return [];
  const data = await proxyJson('/api/search/' + encodeURIComponent(query) + '?limit=8&art=1', {timeout: 6500});
  return data.query === query && Array.isArray(data.results) ? data.results : [];
}

export const online = {
    amllYrc,
    neteaseSearch,
    neteaseLyric,
    neteaseSongPayload,
    playlistSearch,
    playlist,
    playlistTracks,
    lrclibSearch,
    marumaruSearch,
    marumaruLyric,
    petit,
    translate,
};
