// Marumaru 站内歌曲本地模糊匹配（纯函数模块，node --test 可直接 import）。
//
// 背景：上游站内搜索已改为 Google CSE，服务端搜索不再返回歌曲卡片；前端改为
// 加载一次性构建的离线索引 public/data/marumaru-index.json（scripts/build-marumaru-index.mjs
// 生成），在本地做标题/歌手模糊匹配。worker 的旧搜索路径保留作兜底。
//
// 索引条目为紧凑数组 [id, title, artist]；本模块同时兼容对象形式 {id, title, artist}。

// 结果 URL 必须能通过 worker 的 SSRF 白名单（worker/src/index.js marumaruLyricPath）
const PLAY_ID_RE = /^[A-Za-z0-9_-]+$/;

// 噪声标点（NFKC 后全角 ASCII 已转半角，这里收 ASCII 标点 + 日文标点，不含长音符ー）
const PUNCT_RE = /[\u0021-\u002F\u003A-\u0040\u005B-\u0060\u007B-\u007E\u00B7\u2010-\u201F\u3001-\u303F\u30FB]/g;

// 连字符分段中的「版本/形态」噪声段：整段仅由这些词构成且不含假名/汉字时丢弃
const VARIANT_TOKEN = /^(?:[\s.]*(?:tv|short|full|anime|game|regular|complete|movie|original|new|another|acoustic|piano|band|inst|instrumental|off|vocal|karaoke|remix|edit|cover|live|ver|version|size|mix|type|arrange|non|drop|night|day|dawn|dusk)+[\s.]*)+$/i;

const HIRA_A = 0x3041, KATA_A = 0x30a1, KATA_END = 0x30f6;

function katakanaToHiragana(s) {
  let out = '';
  for (const ch of s) {
    const c = ch.codePointAt(0);
    out += (c >= KATA_A && c <= KATA_END) ? String.fromCodePoint(c - 0x60) : ch;
  }
  return out;
}

// 々 → 前一个字符重复（時々/時時 互写归一）
function expandRepeatMark(s) {
  let out = '';
  for (const ch of s) {
    if (ch === '々' && out) { out += out[out.length - 1]; continue; }
    out += ch;
  }
  return out;
}

function stripVariantSegments(s) {
  // 先去掉成对括号内容（副标题、版本注记等）：( ) （ ） 【 】 [ ] 「 」『 』〔 〕
  s = s.replace(/[(（【\u3010「『〔\uFF3B].*?[)）】\u3011」』〕\uFF3D]/g, ' ');
  // feat. / featuring 尾部
  s = s.replace(/\s*(?:feat\.?|featuring|with\s+feat)\s+.*$/i, ' ');
  // 连字符分段：不含假名/汉字且整段是版本词的丢弃（- TV size - 之类）
  return s.split(/[-\u2010-\u2015\u2212\uFF0D~〜]/)
    .filter((seg) => seg && !(!/[\u3040-\u30ff\u4e00-\u9fff]/.test(seg) && VARIANT_TOKEN.test(seg)))
    .join('');
}

// 标题归一化：NFKC、小写、片假名→平假名、剥副标题括号/版本噪声、去空白标点
export function normalizeTitle(input) {
  let s = String(input || '');
  try { s = s.normalize('NFKC'); } catch { /* 忽略不支持的怪字符 */ }
  s = s.toLowerCase();
  s = katakanaToHiragana(s);
  s = stripVariantSegments(s);
  s = expandRepeatMark(s);
  return s.replace(/\s+/g, '').replace(PUNCT_RE, '');
}

// 歌手归一化：同标题逻辑，但保留括号内真名（上伊那ぼたん(鈴代紗弓) 双向包含可命中）
export function normalizeArtist(input) {
  let s = String(input || '');
  try { s = s.normalize('NFKC'); } catch { /* 同上 */ }
  s = s.toLowerCase();
  s = katakanaToHiragana(s);
  s = s.replace(/\s*(?:feat\.?|featuring)\s+.*$/i, ' ');
  return s.replace(/\s+/g, '').replace(PUNCT_RE, '');
}

// 单条打分：标题完全等(100) > 归一化等(90) > 前缀(55~90按长度比) > 包含(≤45按交集比)；
// 歌手归一化命中加分（完全等+20 / 包含+12）；0 = 不相关。
export function scoreEntry(entry, title, artist) {
  let id, eTitle, eArtist;
  if (Array.isArray(entry)) { [id, eTitle, eArtist] = entry; }
  else { id = entry?.id; eTitle = entry?.title; eArtist = entry?.artist; }
  const qTitle = normalizeTitle(title);
  if (!qTitle) return 0;

  const rawQ = String(title || '').trim().toLowerCase();
  const rawE = String(eTitle || '').trim().toLowerCase();
  const nTitle = normalizeTitle(eTitle);

  let score = 0;
  if (rawQ && rawE && rawQ === rawE) score = 100;
  else if (nTitle === qTitle) score = 90;
  else if (nTitle && (nTitle.startsWith(qTitle) || qTitle.startsWith(nTitle))) {
    score = 55 + Math.round(35 * Math.min(nTitle.length, qTitle.length) / Math.max(nTitle.length, qTitle.length, 1));
  } else if (nTitle && (nTitle.includes(qTitle) || qTitle.includes(nTitle))) {
    score = Math.round(45 * Math.min(nTitle.length, qTitle.length) / Math.max(nTitle.length, qTitle.length, 1));
    // 包含层门槛：过短的标题（如单字符 Y / Q）会被几乎任何查询"包含"，
    // 低于 10 分视为噪声，不再作为候选（完全等/前缀/宽松二轮不受影响）
    if (score < 10) score = 0;
  }
  if (score <= 0) return 0;

  const qArtist = normalizeArtist(artist);
  const nArtist = normalizeArtist(eArtist);
  if (qArtist && nArtist) {
    if (nArtist === qArtist) score += 20;
    else if (nArtist.includes(qArtist) || qArtist.includes(nArtist)) score += 12;
  }
  return score;
}

// id → 歌词页 URL（与 worker 白名单一致的绝对地址）
export function buildResultUrl(id) {
  const raw = String(id || '').trim();
  if (!PLAY_ID_RE.test(raw)) return '';
  return `https://www.marumaru-x.com/japanese-song/play-${raw}`;
}

// 用户粘贴兜底：接受完整 URL / play-xxxx / 纯 id，解析出 {id, url}；无效返回 null
export function parseMarumaruLink(input) {
  const raw = String(input || '').trim();
  if (!raw) return null;
  const m = raw.match(/play-([A-Za-z0-9_-]+)/i);
  const id = m ? m[1] : (PLAY_ID_RE.test(raw) ? raw : '');
  if (!id) return null;
  return { id, url: buildResultUrl(id) };
}

// 宽松二轮：bigram 相似度（交集/较长者），容忍少量错字/漏字
function bigrams(s) {
  const set = new Set();
  for (let i = 0; i < s.length - 1; i++) set.add(s.slice(i, i + 2));
  return set;
}
function bigramSim(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const A = bigrams(a), B = bigrams(b);
  if (!A.size || !B.size) return a === b ? 1 : 0;
  let hit = 0;
  for (const g of A) if (B.has(g)) hit++;
  return hit / Math.max(A.size, B.size);
}

// 索引检索：先标准打分；全部落空时用 bigram 宽松匹配兜底（去掉副标题括号后的近似匹配）。
// 返回 [{id, title, artist}]（原始字段，非归一化），分数降序、同分短标题优先、再按原始顺序稳定。
export function searchIndex(index, title, artist, limit = 10) {
  const songs = Array.isArray(index) ? index : (index?.songs || []);
  if (!songs.length) return [];
  const qTitle = normalizeTitle(title);
  if (!qTitle) return [];
  const qArtist = normalizeArtist(artist);

  const hits = [];
  const titleLen = (entry) => String((Array.isArray(entry) ? entry[1] : entry?.title) || '').length;
  let matched = false;
  for (let i = 0; i < songs.length; i++) {
    const sc = scoreEntry(songs[i], title, artist);
    if (sc > 0) { matched = true; hits.push({ i, sc, tl: titleLen(songs[i]) });
    }
  }
  if (!matched) {
    for (let i = 0; i < songs.length; i++) {
      const entry = songs[i];
      const eTitle = Array.isArray(entry) ? entry[1] : entry?.title;
      const eArtist = Array.isArray(entry) ? entry[2] : entry?.artist;
      const sim = bigramSim(qTitle, normalizeTitle(eTitle));
      if (sim >= 0.5) {
        let sc = 20 + Math.round(20 * sim);
        const nArtist = normalizeArtist(eArtist);
        if (qArtist && nArtist) {
          if (nArtist === qArtist) sc += 20;
          else if (nArtist.includes(qArtist) || qArtist.includes(nArtist)) sc += 12;
        }
        hits.push({ i, sc, tl: titleLen(songs[i]) });
      }
    }
  }
  hits.sort((a, b) => b.sc - a.sc || a.tl - b.tl || a.i - b.i);

  const out = [];
  for (const h of hits.slice(0, Math.max(1, limit))) {
    const entry = songs[h.i];
    if (Array.isArray(entry)) out.push({ id: entry[0], title: entry[1], artist: entry[2] });
    else out.push({ id: entry?.id, title: entry?.title, artist: entry?.artist });
  }
  return out;
}
