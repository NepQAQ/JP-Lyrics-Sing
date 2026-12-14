// 日语分析：kuromoji 分词 → 文节式「单词」分组 → 读音 / 罗马音。
//
// 单词结构（存进 song.json 的 line.words[]）：
//   { t: 词面, k: 读音(假名), r: 罗马音, p?: 1 表示标点/空白, m?: 标记 }
//   m = { hl: 'y'|'g'|'b'|'p'|'o', box: true, note: '备注', tone: 1..4, link: true(与下一个词连读), brk: true(词后停顿) }
// 约束：words.map(w => w.t).join('') === line.text （编辑器依赖它做字符级切分）
import { toHiragana, kanaToRomaji, wordKanaToRomaji, RE_KANA_ONLY, RE_PUNCT, hasKanji } from './kana.js';
import { escapeHTML, normText } from './util.js';

// 歌词原文里的简体字（见 / 梦 / 运…）→ 日本汉字：只用于分词，词面仍保留原文
import { normalizeKanji } from './kanji-normalize.js';
import { alignSourceRoma, numberReading, numberReadingInfo } from './source-roma.js';

const DICT_PATH = 'dict/';

// 原项目内置的常见误读修正（kuromoji-IPADIC 在歌词里常读错）
const DEFAULT_READINGS = {
  '二人': 'ふたり', '一人': 'ひとり', '大人': 'おとな', '今日': 'きょう', '明日': 'あした',
  '昨日': 'きのう', '今朝': 'けさ', '今宵': 'こよい', '今夜': 'こんや', '一日': 'いちにち',
  '一晩': 'ひとばん', '一度': 'いちど', '一瞬': 'いっしゅん', '一生': 'いっしょう', '一緒': 'いっしょ',
  '上手': 'じょうず', '下手': 'へた', '何処': 'どこ', '何時': 'いつ', '何故': 'なぜ', '此処': 'ここ',
  '其処': 'そこ', '彼方': 'かなた', '何時か': 'いつか', '貴方': 'あなた', '貴女': 'あなた',
  '私達': 'わたしたち', '僕達': 'ぼくたち', '君達': 'きみたち', '彼等': 'かれら', '世界中': 'せかいじゅう',
  '夜空': 'よぞら', '夕焼け': 'ゆうやけ', '朝焼け': 'あさやけ', '雪月花': 'せつげっか', '暁': 'あかつき',
};

let tokenizer = null;
let loading = null;
let userDict = {};

let worker, nextId=0, ready=false, dictChanged=true;
let offload=typeof window!=='undefined' && typeof Worker!=='undefined';
const pending=new Map();
export const isReady = () => ready || !!tokenizer;
export function setUserDict(dict) { userDict = dict || {}; dictChanged=true; }
export function getUserDict() { return userDict; }

// One dictionary per WebView. Only send strings and small results across threads.
function disableWorker(){
  offload=false;
  ready=false;
  worker?.terminate();
  worker=null;
  for(const finish of [...pending.values()]) finish(null);
}
async function runAnalysis(kind, payload, local){
  if(offload){
    const result=await new Promise(resolve=>{
      const id=++nextId;
      const timer=setTimeout(disableWorker,95000);
      pending.set(id,reply=>{ clearTimeout(timer); pending.delete(id); resolve(reply); });
      try{
        if(!worker){
          worker=new Worker(new URL('../analysis-worker.js',import.meta.url));
          worker.onerror=worker.onmessageerror=disableWorker;
          worker.onmessage=({data})=>data.unsupported?disableWorker():pending.get(data.id)?.(data);
        }
        worker.postMessage({id,kind,payload,dict:dictChanged?userDict:undefined});
        dictChanged=false;
      }catch{ disableWorker(); }
    });
    if(result?.error) throw new Error(result.error);
    if(result){ ready=true; return result.value; }
  }
  await loadTokenizer();
  return local();
}

export function ensureTokenizer() {
  return runAnalysis('ready',null,()=>true);
}
export function dictionaryForms(surfaces){
  return runAnalysis('forms',surfaces,()=>surfaces.map(baseFormOf));
}
export function titleReadingsFor(titles){
  return runAnalysis('titles',titles,()=>titles.map(title=>tokenizer.tokenize(title)
    .map(t=>t.reading && t.reading!=='*'?t.reading:t.surface_form).join('')));
}

let fallbackScript;
async function loadTokenizer() {
  // Only the fallback path needs kuromoji on the page. The normal path
  // loads and inflates it entirely inside analysis-worker.js.
  if (!globalThis.kuromoji && !globalThis.window?.kuromoji && typeof document!=='undefined') {
    fallbackScript ??= new Promise((resolve,reject)=>{
      const tag=document.createElement('script');
      tag.src=new URL('../lib/kuromoji.js',import.meta.url);
      tag.onload=resolve;
      tag.onerror=()=>{fallbackScript=null;reject(new Error('kuromoji 未加载'));};
      document.head.append(tag);
    });
    await fallbackScript;
  }
  const engine=globalThis.kuromoji || globalThis.window?.kuromoji;
  if (tokenizer) return Promise.resolve(tokenizer);
  if (loading) return loading;
  loading = new Promise((resolve, reject) => {
    if (!engine) { reject(new Error('kuromoji 未加载')); return; }
    const timer = setTimeout(() => reject(new Error('词典加载超时（17MB，首次较慢）')), 90000);
    engine.builder({ dicPath: DICT_PATH }).build((err, tk) => {
      clearTimeout(timer);
      if (err) { reject(err); return; }
      tokenizer = tk;
      resolve(tk);
    });
  }).catch(e => { loading = null; throw e; });
  return loading;
}

// ---------------------------------------------------------------- 词典预切分
function dictEntries() {
  const map = new Map();
  for (const [surface, kana] of Object.entries(DEFAULT_READINGS)) map.set(surface, { k: kana, r: '', fixed: false });
  for (const [surface, v] of Object.entries(userDict)) {
    if (surface && v) map.set(surface, { k: v.k || '', r: v.r || '', fixed: v.fixed !== false });
  }
  return map;
}

function splitByDict(text) {
  const map = dictEntries();
  const keys = [...map.keys()].sort((a, b) => b.length - a.length);
  const out = [];
  let buf = '';
  let i = 0;
  while (i < text.length) {
    const hit = keys.find(k => text.startsWith(k, i));
    if (hit) {
      if (buf) { out.push({ text: buf }); buf = ''; }
      out.push({ text: hit, entry: map.get(hit) });
      i += hit.length;
    } else {
      buf += text[i++];
    }
  }
  if (buf) out.push({ text: buf });
  return out;
}

// ---------------------------------------------------------------- token 处理
function tokenKana(tok) {
  if (tok.reading && tok.reading !== '*') return toHiragana(tok.reading);
  if (RE_KANA_ONLY.test(tok.surface_form)) return toHiragana(tok.surface_form);
  return '';
}

function isPunctTok(tok) {
  return RE_PUNCT.test(tok.surface_form) || (tok.pos === '記号' && !/[A-Za-z0-9]/.test(tok.surface_form));
}
const isLatinTok = (tok) => /^[A-Za-z0-9'’&.\-]+$/.test(tok.surface_form);
// 纯数字（半角 / 全角）：与后面的量词合成一个词，按日语读法转成罗马音
const isNumTok = (tok) => /^[0-9０-９]+$/.test(tok.surface_form);

/** 当前 token 是否并入前一个单词（文节式分组） */
function attaches(prev, tok) {
  if (!prev) return false;
  if (isPunctTok(tok) || isPunctTok(prev)) return false;
  if (tok.fixed || prev.fixed) return false;
  if (isLatinTok(tok) && !isNumTok(tok)) return false;
  if (isLatinTok(prev) && !isNumTok(prev)) return false;
  if (prev.pos === '接頭詞') return true;
  // 数字 + 量词 / 名词合成一个词：2人 → futari、3回 → sankai、5月 → gogatsu
  if (isNumTok(prev) && tok.pos === '名詞' && !['固有名詞', '代名詞'].includes(tok.pos_detail_1)) return true;
  switch (tok.pos) {
    case '助詞':
    case '助動詞':
      return true;
    case '動詞':
      return ['非自立', '接尾'].includes(tok.pos_detail_1)
        || (prev.pos === '名詞' && prev.pos_detail_1 === 'サ変接続' && ['する', 'できる'].includes(tok.basic_form));
    case '形容詞':
      return ['非自立', '接尾'].includes(tok.pos_detail_1);
    case '名詞':
      return tok.pos_detail_1 === '接尾' || (tok.pos_detail_1 === '非自立' && ['の', 'ん', 'ン'].includes(tok.surface_form));
    default:
      return false;
  }
}

/** 单词内部的罗马音分段：独立助词 / 非自立动词前加空格，便于阅读（kaze ni / sawatte ita） */
function startsRomajiRun(tok, idx, prev) {
  if (idx === 0) return true;
  // 名词 / 形容动词词干 + です・だ：kirei desu / tenki da
  if (tok.pos === '助動詞' && ['です', 'だ'].includes(tok.basic_form)
      && prev?.pos === '名詞' && prev.pos_detail_1 !== '非自立') return true;
  // 前一个 token 以促音结尾时不能断开，否则 っ 的双写辅音会丢失（hoshigatteru）
  if (/[っッ]$/.test(prev?.surface_form || '')) return false;
  if (tok.pos === '助詞' && tok.pos_detail_1 !== '接続助詞') return true;
  // 「見て いる」「して しまう」：只在接续助词 て/で 之后的非自立动词前断开；「てる」等缩约形不断开
  if (tok.pos === '動詞' && tok.pos_detail_1 === '非自立') return prev?.pos === '助詞' && ['て', 'で'].includes(prev.surface_form);
  return false;
}

function tokensToWord(tokens) {
  const t = tokens.map(x => x.surface_form).join('');
  if (tokens.every(isPunctTok)) return { t, k: '', r: '', p: 1 };
  // 纯拉丁字母 / 数字：原样当罗马音；带来源读音的数字除外（网易云会把 1人 写成 hi to ri）
  if (tokens.length === 1 && isLatinTok(tokens[0]) && !tokens[0].forcedKana) return { t, k: '', r: t };
  // 阿拉伯数字没有来源读音时，按日语读法转成罗马音：1人 → hitori、3つ → mittsu、10回 → jukkai、365日 → sanbyakurokujugonichi
  const numTok = tokens.find(isNumTok);
  if (numTok && !numTok.forcedKana && !numTok.forcedRomaji) {
    const info = numberReadingInfo(tokens, tokenKana);
    const nk = info && info.reading;
    if (nk && !tokens.some(tok => tok.forcedKana || tok.forcedRomaji)) {
      const rest = tokens.slice(info.count).map(tok => tok.forcedKana ?? tokenKana(tok));
      // 数字 + 量词后面的助词（2人で 的 で）仍要发出音来，不能随早退一起丢掉
      return { t, k: nk + rest.join(''), r: [kanaToRomaji(nk), ...rest.map(kanaToRomaji).filter(Boolean)].join(' ') };
    }
    // 量词有来源读音、数字没有（来源把 4443 原样留着）：数字单独按读法补上
    const nk1 = tokens.length > 1 ? numberReading([numTok], tokenKana) : '';
    if (nk1) numTok.forcedKana = nk1;
  }
  const k = tokens.map(tok => tok.forcedKana ?? tokenKana(tok)).join('');
  // 罗马音分段
  const runs = [];
  tokens.forEach((tok, i) => {
    if (startsRomajiRun(tok, i, tokens[i - 1])) runs.push([tok]);
    else runs[runs.length - 1].push(tok);
  });
  const r = runs.map(run => {
    if (run.length === 1) {
      const tok = run[0];
      if (tok.forcedRomaji) return tok.forcedRomaji;
      if (tok.pos === '助詞') {
        if (tok.surface_form === 'は') return 'wa';
        if (tok.surface_form === 'へ') return 'e';
        if (tok.surface_form === 'を') return 'o';
      }
    }
    const kana = run.map(tok => tok.forcedKana ?? tokenKana(tok)).join('');
    return kana ? kanaToRomaji(kana) : run.map(x => x.surface_form).join('').toLowerCase();
  }).filter(Boolean).join(' ');
  return { t, k, r };
}

/** 文本 → token 列表（词典条目作为伪 token 强制插入）
 *
 * 分词前先把词典不认识的简体字换成对应的日本汉字（见→見、梦→夢、运→運，逐字等长），
 * 否则这些字会整段变成「没有读音的词」，罗马音行里直接出现汉字。
 * 分词完再把每个词的词面换回原文，保证 words.map(w => w.t).join('') === line.text。 */
function tokenize(text) {
  const norm = normalizeKanji(text);
  const out = [];
  let off = 0;
  for (const seg of splitByDict(norm)) {
    const len = seg.text.length;
    const surface = text.slice(off, off + len);
    if (seg.entry) {
      out.push({
        surface_form: surface, pos: '名詞', pos_detail_1: '一般', basic_form: surface,
        reading: seg.entry.k, forcedKana: toHiragana(seg.entry.k), forcedRomaji: seg.entry.r || '',
        fixed: seg.entry.fixed,
      });
    } else {
      const toks = tokenizer.tokenize(seg.text);
      let pos = off;
      for (const tok of toks) {
        const n = tok.surface_form.length;
        tok.surface_form = text.slice(pos, pos + n);
        pos += n;
      }
      // 理论上不会发生：分词结果拼起来不等于输入时，退回按原文分词
      if (pos !== off + len) { toks.length = 0; toks.push(...tokenizer.tokenize(surface)); }
      out.push(...toks);
    }
    off += len;
  }
  return out;
}

function groupTokens(tokens) {
  const groups = [];
  let prev = null;
  for (const tok of tokens) {
    if (groups.length && attaches(prev, tok)) groups[groups.length - 1].push(tok);
    else if (groups.length && isPunctTok(tok) && isPunctTok(prev)) groups[groups.length - 1].push(tok);
    else groups.push([tok]);
    prev = tok;
  }
  return groups;
}

// ---------------------------------------------------------------- 外部注音（Marumaru ruby HTML）
/** ruby HTML → [{b, rt}]（rt 为 null 表示普通文本） */
export function parseRubyHTML(html) {
  if (!html) return null;
  const tpl = document.createElement('template');
  tpl.innerHTML = `<p>${html}</p>`;
  const p = tpl.content.firstElementChild;
  if (!p) return null;
  const segs = [];
  const walk = (node) => {
    node.childNodes.forEach(n => {
      if (n.nodeType === Node.TEXT_NODE) {
        if (n.nodeValue) segs.push({ b: n.nodeValue.replace(/ /g, ' '), rt: null });
      } else if (n.nodeType === Node.ELEMENT_NODE) {
        const tag = n.tagName.toLowerCase();
        if (tag === 'ruby') {
          const clone = n.cloneNode(true);
          const rtEl = clone.querySelector('rt, rtc');
          const rt = rtEl?.textContent?.trim() || '';
          clone.querySelectorAll('rt, rtc, rp').forEach(x => x.remove());
          segs.push({ b: clone.textContent, rt: rt || null });
        } else if (tag === 'br') {
          segs.push({ b: ' ', rt: null });
        } else if (!['rt', 'rtc', 'rp'].includes(tag)) {
          walk(n);
        }
      }
    });
  };
  walk(p);
  return segs;
}

export function rubyPlainText(html) {
  const segs = parseRubyHTML(html);
  return segs ? segs.map(s => s.b).join('').trim() : '';
}

/** 将来源注音对齐到当前歌词原文；不完整的 ruby 块留给分词器处理。 */
export function normRubyText(text) {
  return normText(text).replace(/、/g, '');
}

function rubyTargetPositions(target) {
  const key = normRubyText(target);
  const positions = [];
  let offset = 0;
  for (const char of target) {
    const normalized = normRubyText(char);
    if (normalized.length > 1) return null;
    if (normalized) positions.push({ start: offset, end: offset + char.length });
    offset += char.length;
  }
  if (positions.length !== key.length) return null;
  return { key, positions };
}

export function alignRubyToText(text, segs) {
  const target = String(text || '');
  const targetInfo = rubyTargetPositions(target);
  if (!targetInfo) return null;
  const { key, positions } = targetInfo;
  const sourceKey = normRubyText(segs.map(s => s.b).join(''));
  if (!key || !sourceKey) return null;
  const start = sourceKey.indexOf(key);
  if (start < 0 || (start > 0 || key.length !== sourceKey.length) &&
      (key.length < 4 || sourceKey.indexOf(key, start + 1) !== -1)) return null;

  let sourcePos = 0;
  let targetPos = 0;
  let html = '';
  let hasRuby = false;
  for (const seg of segs) {
    const length = normRubyText(seg.b).length;
    const a = sourcePos - start;
    const b = a + length;
    sourcePos += length;
    if (!seg.rt || !length || a < 0 || b > positions.length) continue;
    const from = positions[a].start;
    const to = positions[b - 1].end;
    if (target.slice(from, to) !== seg.b) continue;
    html += escapeHTML(target.slice(targetPos, from));
    html += `<ruby><rb>${escapeHTML(seg.b)}</rb><rt>${escapeHTML(seg.rt)}</rt></ruby>`;
    targetPos = to;
    hasRuby = true;
  }
  html += escapeHTML(target.slice(targetPos));
  return { html, hasRuby, exact: key.length === sourceKey.length };
}

/** 按注音词及其相邻原文匹配；相同上下文存在不同读法时不覆盖。 */
export function alignRubyByContext(text, sources) {
  const target = String(text || '');
  const targetInfo = rubyTargetPositions(target);
  if (!targetInfo?.key) return null;
  const { key, positions } = targetInfo;
  const candidates = new Map();
  for (const segs of sources) {
    const sourceKey = normRubyText(segs.map(s => s.b).join(''));
    let sourcePos = 0;
    for (const seg of segs) {
      const base = normRubyText(seg.b);
      const start = sourcePos;
      sourcePos += base.length;
      if (!seg.rt || !base) continue;
      for (let at = key.indexOf(base); at !== -1; at = key.indexOf(base, at + 1)) {
        const from = positions[at].start;
        const to = positions[at + base.length - 1].end;
        if (target.slice(from, to) !== seg.b) continue;
        let left = 0;
        while (at > left && start > left && key[at - left - 1] === sourceKey[start - left - 1]) left++;
        let right = 0;
        while (at + base.length + right < key.length && sourcePos + right < sourceKey.length &&
               key[at + base.length + right] === sourceKey[sourcePos + right]) right++;
        const score = base.length + left + right;
        if (score < 4 || left + right < 2) continue;
        const id = `${from}:${to}`;
        const prior = candidates.get(id);
        const reading = toHiragana(seg.rt);
        if (!prior || score > prior.score) candidates.set(id, { from, to, reading, score, ambiguous: false });
        else if (score === prior.score && prior.reading !== reading) prior.ambiguous = true;
      }
    }
  }
  const chosen = [];
  const ranked = [...candidates.values()].filter(c => !c.ambiguous)
    .sort((a, b) => b.score - a.score || (b.to - b.from) - (a.to - a.from));
  for (const candidate of ranked) {
    if (!chosen.some(c => candidate.from < c.to && c.from < candidate.to)) chosen.push(candidate);
  }
  if (!chosen.length) return null;
  chosen.sort((a, b) => a.from - b.from);
  let html = '';
  let pos = 0;
  for (const c of chosen) {
    html += escapeHTML(target.slice(pos, c.from));
    html += `<ruby><rb>${escapeHTML(target.slice(c.from, c.to))}</rb><rt>${escapeHTML(c.reading)}</rt></ruby>`;
    pos = c.to;
  }
  html += escapeHTML(target.slice(pos));
  return { html, hasRuby: true, exact: false };
}

/** 用外部注音给一个词范围 [a,b) 推读音；注音块跨越词边界时返回 null */
function readingFromRuby(segs, a, b) {
  let pos = 0;
  let out = '';
  for (const seg of segs) {
    const len = seg.b.length;
    const s0 = pos, s1 = pos + len;
    pos = s1;
    if (s1 <= a || s0 >= b) continue;
    if (seg.rt) {
      if (s0 < a || s1 > b) return null;
      out += toHiragana(seg.rt);
    } else {
      out += toHiragana(seg.b.slice(Math.max(a, s0) - s0, Math.min(b, s1) - s0));
    }
  }
  return out;
}

// ---------------------------------------------------------------- 对外接口
/**
 * 分析一行文本 → words[]。
 * opts.ruby：外部注音 HTML（来自 Marumaru），用于覆盖 kuromoji 的读音（演唱读法更准）。
 */
export async function analyzeText(text, { ruby = null, roma = null } = {}) {
  const src = String(text || '');
  if (!src.trim()) return [];
  const segs = Array.isArray(ruby) ? ruby : ruby ? parseRubyHTML(ruby) : null;
  return runAnalysis('line',{src,ruby:segs,roma},()=>analyzeTokens(src,segs,roma));
}
function analyzeTokens(src,segs,roma) {
  const toks = tokenize(src);
  // 来源罗马音（网易云）：对齐到原文，校正词典猜错的读音，并给阿拉伯数字补上读法
  if (roma) alignSourceRoma(toks, roma, tokenKana);
  const groups = groupTokens(toks);
  let words = groups.map(tokensToWord);

  // 外部注音覆盖读音
  const segText = segs ? segs.map(s => s.b).join('') : '';
  if (segs && segText.replace(/\s+/g, '') === src.replace(/\s+/g, '') && segText.length === src.length) {
    let pos = 0;
    words = words.map(w => {
      const a = pos;
      pos += w.t.length;
      if (w.p || !hasKanji(w.t)) return w;
      const k = readingFromRuby(segs, a, pos);
      if (k && !hasKanji(k) && k !== w.k) return { ...w, k, r: wordKanaToRomaji(w.t, k) };
      return w;
    });
  }
  return words;
}

/** 校验 words 是否与原文一致（原文被修改后需重新分析） */
export function wordsMatchText(words, text) {
  return Array.isArray(words) && words.map(w => w.t).join('') === String(text || '');
}

/** 分词结果里是否还有「没有读音、罗马音直接是汉字」的词（旧版本分析过的歌会这样），有则需要重新分析 */
export function hasUnreadWords(words) {
  return Array.isArray(words) && words.some(w => !w.p && hasKanji(w.r || ''));
}

/** 分词结果里还有「罗马音仍是阿拉伯数字」的词（旧版本分析过的歌会这样），有则需要重新分析 */
export function hasUnreadDigits(words) {
  return Array.isArray(words) && words.some(w => !w.p && /^[0-9０-９]+$/.test(w.t) && (w.r || '') === w.t);
}

/** 整行罗马音：手动编辑优先，其次来源罗马音，最后自动生成。 */
export function usesSourceRomaji(line) {
  return !line.romaji && !line.wordsEdited && !Object.keys(line.roMarks || {}).length
    && typeof line.roma === 'string' && !!line.roma.trim();
}

export function lineRomaji(line) {
  if (line.romaji) return line.romaji;
  if (usesSourceRomaji(line)) return line.roma.trim();
  return (line.words || []).filter(w => !w.p && w.r).map(w => w.r).join(' ');
}

/** 无分词器时的兜底：整行一个词，无读音 */
export function fallbackWords(text) {
  return String(text || '') ? [{ t: String(text), k: '', r: '' }] : [];
}

/** 给一段文本（拆分出的新词）求读音与罗马音 */
export async function readingFor(surface) {
  const words = await analyzeText(surface);
  const k = words.map(w => w.k || (w.p ? '' : '')).join('');
  const r = words.filter(w => !w.p).map(w => w.r).filter(Boolean).join(' ');
  return { k, r };
}


/** 动词 / 形容词的原形（辞书形），用于单词本：触った → {base: '触る', baseKana: 'さわる'}；不是活用词或已是原形时返回 null。需要分词器已加载。 */
export function baseFormOf(surface) {
  if (!tokenizer || !surface) return null;
  const toks = tokenizer.tokenize(normalizeKanji(surface));
  const i = toks.findIndex(t => ['動詞', '形容詞'].includes(t.pos) && t.pos_detail_1 !== '非自立');
  if (i < 0) return null;
  const tk = toks[i];
  if (!tk.basic_form || tk.basic_form === '*' || (tk.basic_form === tk.surface_form && i === toks.length - 1)) return null;
  const prefix = toks.slice(0, i);
  const base = prefix.map(t => t.surface_form).join('') + tk.basic_form;
  if (base === surface) return null;
  const baseToks = tokenizer.tokenize(tk.basic_form);
  const kana = prefix.map(t => tokenKana(t)).join('') + baseToks.map(t => tokenKana(t)).join('');
  return { base, baseKana: kana };
}
