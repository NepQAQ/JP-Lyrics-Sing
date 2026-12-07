// 来源罗马音（网易云 romalrc）与原文对齐 + 阿拉伯数字的日语读法 —— 纯函数，无 DOM 依赖（可在 Node 中单测）
//
// 背景：歌词的演唱读法 kuromoji 经常猜错（「宝物」→ ほうもつ，歌里唱的是 たからもの），
// 阿拉伯数字（1人 / 2人 / 1歩）更是原样留在罗马音行里。网易云的 romalrc 是「逐假名」的罗马音：
//   ポッケの宝物         → po kke no ta ka ra mo no
//   1人にさえならなきゃ  → hi to ri ni sa e na ra na kya
// 把它对齐回原文：假名部分逐字对应，汉字 / 数字部分是「空位」，由前后假名的位置夹出读音范围，
// 再用 kuromoji 的读音长度做轻量约束（消歧：大いに = da i i ni → 大 = だい）。对齐结果写成
// token 的 forcedKana，之后与用户词典走同一条路（文节分组、罗马音分段都不变）。
import { toHiragana, romajiToKana, isKanjiChar } from './kana.js';

/** 读音校正算法版本：算法变化时 +1，旧的分词结果会自动重新分析（line.romaVer !== ROMA_VER） */
export const ROMA_VER = 1;

const RE_HIRA = /^[ぁ-ゖーっ]+$/;
const RE_SMALL = /^[ぁぃぅぇぉゃゅょゎァィゥェォャュョヮ]$/;
const RE_KANA = /[ぁ-ゖァ-ヺーゝゞヽヾ]/;
const RE_DIGIT = /[0-9０-９]/;
const RE_NUM_TOK = /^[0-9０-９]+$/;
// 网易云歌词常用康熙部首代替汉字来绕过审核（⼀⼈ ⾔葉 ⽇々 ⼤）：对齐时同样当汉字
const RE_RADICAL = /[\u2E80-\u2FDF]/;
const isKanjiLike = (c) => isKanjiChar(c) || RE_RADICAL.test(c);

// ---------------------------------------------------------------- 罗马音 → 假名串
/** 把一行罗马音转成一串假名。非罗马音的片段（标点、原样保留的英文 A BEAUTIFUL STAR / You know?）跳过。 */
export function romaToKanaString(roma, text = '') {
  const latin = new Set(String(text || '').match(/[A-Za-z]+/g) || []);
  const out = [];
  const tokens = String(roma || '').normalize('NFC')
    .split(/[\s、，。！？!?…‥・･「」『』（）()“”‘’"<>《》【】〈〉:,.;~〜♪☆★♡♥→←↑↓◆●○×÷+*=\\/]+/);
  for (const raw of tokens) {
    if (!raw) continue;
    // “Bde su”（Bです）：拉丁词粘着了后面的罗马音。只有该拉丁串在原文里是独立的词时才剥离
    const glued = /^([A-Z]+)([a-z][a-z']*)$/.exec(raw);
    let t = raw;
    if (glued && latin.has(glued[1])) t = glued[2];
    else if (/[A-Z]/.test(raw)) continue;
    // n'a = ん + あ（ん在元音前用隔音撇号）
    for (const part of t.toLowerCase().split("'")) {
      if (!part) continue;
      const k = romajiToKana(part, { final: true });
      if (k && RE_HIRA.test(k)) out.push(k);
    }
  }
  return out.join('');
}

// ---------------------------------------------------------------- 拍
/** 切成拍：小书き假名并入前一拍，促音っ与后一拍相连。きょ → ['きょ']、っけ → ['っけ'] */
function moraSplit(kana) {
  const out = [];
  for (const ch of kana) {
    const last = out[out.length - 1];
    if (last !== undefined && (RE_SMALL.test(ch) || last.endsWith('っ'))) out[out.length - 1] = last + ch;
    else out.push(ch);
  }
  return out;
}
const moraCount = (kana) => (kana ? moraSplit(kana).length : 0);
const range = (a, b) => Array.from({ length: b - a }, (_, i) => a + i);

// ---------------------------------------------------------------- 原文 → 单元
// 单元种类：H 假名（逐拍，必须与来源对上）、K 汉字（至少吃 1 个假名）、D 数字（可吃 0 个）、X 其它（标点 / 拉丁词）
const ALT = { 'は': ['は', 'わ'], 'へ': ['へ', 'え'], 'を': ['を', 'お'], 'ぢ': ['ぢ', 'じ'], 'づ': ['づ', 'ず'] };
// 歌词里的长音常写成小写假名（まぁ = ma a），网易云罗马音统一写成あ
const SMALL_ALT = { 'ぁ': 'あ', 'ぃ': 'い', 'ぅ': 'う', 'ぇ': 'え', 'ぉ': 'お', 'ゎ': 'わ' };
const VOWELS = ['あ', 'い', 'う', 'え', 'お'];

function alternatives(re) {
  if (re === 'ー' || re === '〜' || re === '‐') return [...VOWELS, 'ー'];
  if (re.length === 1) return ALT[re] || (SMALL_ALT[re] ? [re, SMALL_ALT[re]] : [re]);
  // 撥音 / 濁音的书写差异：っけ ↔ つけ、ぢゃ ↔ じゃ、ヴぁ ↔ ば
  const out = [re];
  if (SMALL_ALT[re[re.length - 1]]) out.push(re.slice(0, -1) + SMALL_ALT[re[re.length - 1]]);  // まぁ → まあ
  if (re.startsWith('っ')) out.push('つ' + re.slice(1));
  if (re.startsWith('ぢ')) out.push('じ' + re.slice(1));
  if (re.startsWith('づ')) out.push('ず' + re.slice(1));
  if (re.startsWith('ゔ')) out.push('ぶ' + re.slice(1));
  return out;
}

function buildUnits(text, cuts) {
  const units = [];
  const last = () => units[units.length - 1];
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (RE_KANA.test(c)) {
      const prev = last();
      const h = toHiragana(c);
      // 小书き假名 / 促音后的假名并入前一拍（きょ、っけ）
      if (prev && prev.kind === 'H' && (RE_SMALL.test(c) || prev.re.endsWith('っ')) && prev.re !== 'ー') { prev.re += h; prev.len++; continue; }
      units.push({ kind: 'H', re: h, len: 1, start: i, alt: null });
      continue;
    }
    const kind = isKanjiLike(c) ? 'K' : RE_DIGIT.test(c) ? 'D' : 'X';
    const prev = last();
    const latin = /[A-Za-z]/.test(c);
    // 汉字 / 数字的空位不能跨过一个分词边界：「2人離さ」→ 2、人、離さ 三个空位，
    // 否则只能靠词典拍数去猜哪几个音属于「人」，而量词读音（り）常与词典（にん）完全不同
    if (prev && prev.kind === kind && !cuts.has(i)) { prev.len++; prev.latin = prev.latin || latin; continue; }
    units.push({ kind, len: 1, start: i, latin });
  }
  for (const u of units) if (u.kind === 'H') u.alt = alternatives(u.re);
  return units;
}

// ---------------------------------------------------------------- 动态规划对齐
const MISS = 1;    // 原文的假名在来源里找不到
const STRAY = 1;   // 来源多出来的假名
const TAIL = 0.5;  // 来源结尾没对上的假名
const DIFF = 0.3;  // 汉字读音长度与词典相差一拍
const UNREAD = 0.8; // 数字在来源里原样留着（4443）而不是读出来

/** 把来源假名串 s 对齐到原文单元。返回对齐记录，或 null（对不上：来源与原文不是同一句）。 */
function alignUnits(units, s) {
  const n = units.length;
  const m = s.length;
  if (!m || !n) return null;
  // 没有假名做锚点的行（全是汉字 / 拉丁字母）无法判断来源对不对，不采用
  if (!units.some(u => u.kind === 'H')) return null;
  // 拍数前缀和：M[j] = s[0..j) 的拍数
  const M = new Int16Array(m + 1);
  for (let j = 1; j <= m; j++) M[j] = M[j - 1] + (RE_SMALL.test(s[j - 1]) ? 0 : 1);
  const INF = 1e9;
  const best = [];
  const prev = [];
  for (let i = 0; i <= n; i++) { best.push(new Float64Array(m + 1).fill(INF)); prev.push(new Array(m + 1).fill(null)); }
  best[0][0] = 0;
  const relax = (i, j, cost, from) => {
    if (cost < best[i][j] - 1e-9) { best[i][j] = cost; prev[i][j] = from; }
  };
  for (let i = 0; i <= n; i++) {
    for (let j = 0; j <= m; j++) {
      const c = best[i][j];
      if (c >= INF) continue;
      if (i < n) {
        const u = units[i];
        if (u.kind === 'H') {
          for (const a of u.alt) if (s.startsWith(a, j)) relax(i + 1, j + a.length, c, [i, j, 'm', a]);
          relax(i + 1, j, c + MISS, [i, j, 'x', '']);                      // 来源缺了这个假名
        } else {
          // X（标点 / 拉丁词）不占读音；拉丁词只在来源给的正是它自己的读音时才取（You know → you know）
          const minL = u.kind === 'K' ? 1 : 0;
          const maxL = Math.min(m - j, u.kind === 'K' ? 40 : u.kind === 'D' ? 12 : u.latin ? 8 : 0);
          for (let L = minL; L <= maxL; L++) {
            let gc;
            if (u.kind === 'X') gc = 0.05 * L;
            else if (L === 0) gc = UNREAD;                                   // 数字没读到音（来源把 4443 原样留着）
            else gc = Math.min(1.5, DIFF * Math.abs(M[j + L] - M[j] - (u.exp || 1)));
            // 空位读音与词典读音一致时更可信（油/汚れ 的切分歧义靠它消解）
            if (u.expKana && s.substr(j, L) === u.expKana) gc -= 0.25;
            if (u.kind === 'X' && L && !(u.kana && s.startsWith(u.kana, j) && L === u.kana.length)) continue;
            relax(i + 1, j + L, c + gc, [i, j, 'g', L]);
          }
        }
      }
      if (j < m) relax(i, j + 1, c + STRAY, [i, j, 's', '']);            // 来源多出的假名
    }
  }
  let endJ = -1;
  let endC = INF;
  for (let j = 0; j <= m; j++) {
    const c = best[n][j] + TAIL * (m - j);
    if (c < endC) { endC = c; endJ = j; }
  }
  if (endJ < 0) return null;

  // 回溯
  const steps = new Array(n).fill(null);   // 每个单元：{ type: m|x|g, kana?, a, b }
  let strayN = 0;
  let i = n;
  let j = endJ;
  while (i > 0 || j > 0) {
    const p = prev[i][j];
    if (!p) return null;
    const [pi, pj, type, extra] = p;
    if (type === 's') strayN++;
    else steps[pi] = { type, kana: extra, a: pj, b: pj + (type === 'g' ? extra : type === 'm' ? extra.length : 0) };
    i = pi;
    j = pj;
  }
  let hTotal = 0;
  let hMiss = 0;
  for (let k = 0; k < n; k++) {
    if (units[k].kind !== 'H') continue;
    hTotal++;
    if (!steps[k] || steps[k].type !== 'm') hMiss++;
  }
  let tail = m - endJ;
  // 是否采用：假名基本都对上；多出来 / 缺掉的都只是零星
  const ok = hMiss <= Math.max(1, Math.floor(hTotal * 0.25)) && strayN <= Math.max(1, Math.floor(m * 0.15)) && tail <= Math.max(1, Math.floor(m * 0.2));
  return ok ? { steps, strayN, tail, hTotal, hMiss } : null;
}

/** 拍序列的最长公共子序列长度（判断来源读音与词典读音是否「像同一个词」） */
function lcsLen(a, b) {
  let prev = new Uint16Array(b.length + 1);
  for (let i = 1; i <= a.length; i++) {
    const cur = new Uint16Array(b.length + 1);
    for (let j = 1; j <= b.length; j++) cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
    prev = cur;
  }
  return prev[b.length];
}

/**
 * 一个空位跨多个 token（日本 + 語）时，把空位读音按拍分给它们。parts=[{ kana: 词典读音 }]。
 * 切分点只能靠词典读音的长度来定：某一片与该 token 的词典读音完全不像时（分词本身就不对，如「りい油」），
 * 分出来的一定是错的，返回 null 表示这一组都不动。
 */
function splitGapKana(kana, parts) {
  const morae = moraSplit(kana);
  const p = parts.length;
  const T = morae.length;
  if (T < p) return null;
  const want = parts.map((x) => moraSplit(x.kana || ''));
  const exp = want.map((w) => Math.max(1, w.length));
  const INF = 1e9;
  const f = [];
  const from = [];
  for (let i = 0; i <= p; i++) { f.push(new Float64Array(T + 1).fill(INF)); from.push(new Int8Array(T + 1).fill(-1)); }
  f[0][0] = 0;
  for (let i = 0; i < p; i++) {
    for (let j = 0; j <= T; j++) {
      if (f[i][j] >= INF) continue;
      for (let k = j + 1; k <= T - (p - i - 1); k++) {
        const piece = morae.slice(j, k);
        const same = piece.join('') === parts[i].kana;
        const c = f[i][j] + DIFF * Math.abs(k - j - exp[i]) + (same ? -0.2 : 0);
        if (c < f[i + 1][k]) { f[i + 1][k] = c; from[i + 1][k] = j; }
      }
    }
  }
  let end = -1;
  let endC = INF;
  for (let j = p; j <= T; j++) if (f[p][j] < endC) { endC = f[p][j]; end = j; }
  if (end < 0) return null;
  const out = new Array(p);
  let j = end;
  for (let i = p; i > 0; i--) {
    out[i - 1] = morae.slice(from[i][j], j);
    j = from[i][j];
    // 这一片与词典读音相差 2 拍以上、或者一个相同的拍都没有：切分不可信
    const piece = out[i - 1];
    if (piece.join('') !== parts[i - 1].kana && (Math.abs(piece.length - exp[i - 1]) > 1 || lcsLen(piece, want[i - 1]) === 0)) return null;
  }
  return out.map((x) => x.join(''));
}

// ---------------------------------------------------------------- 对外接口
/**
 * 用来源罗马音给 token 标 forcedKana（原地修改）。
 * tokens：分词 token（surface_form 拼起来 === text）；tokenKana：取词典读音的函数（analyzer 的内部函数）。
 * 只动含汉字或数字的 token；用户词典 / 默认读音表里的固定词条（fixed）与已带读音的 token 不动。
 * 返回是否至少改了一个 token。
 */
export function alignSourceRoma(tokens, roma, tokenKana) {
  if (!Array.isArray(tokens) || !tokens.length || !roma) return false;
  const text = tokens.map(t => t.surface_form).join('');
  const s = romaToKanaString(roma, text);
  if (!s) return false;
  // token 的字符范围；每个汉字 / 数字预期的读音拍数（给空位做长度约束）
  const ranges = [];
  let pos = 0;
  for (const tok of tokens) { ranges.push([pos, pos + tok.surface_form.length]); pos += tok.surface_form.length; }
  const units = buildUnits(text, new Set(ranges.map(([a]) => a)));
  if (!units.some(u => u.kind === 'K' || u.kind === 'D')) return false;
  const perKanji = new Float32Array(text.length);
  const perDigit = new Float32Array(text.length);
  const expChars = [];   // 每个 token 的「预期假名」，用来给对齐算法做同音奖励
  // 量词 token 由前面的数字统一指定预期拍数（2人 → ふた + り），跳过默认算法
  const ctrDone = new Set();
  tokens.forEach((tok, ti) => {
    const [a, b] = ranges[ti];
    const surf = tok.surface_form;
    if (RE_NUM_TOK.test(surf)) {
      const ctr = counterOf(tokens.slice(ti), tokenKana);
      const ctrToks = tokens.slice(ti + 1, ti + 1 + ctr.n);
      const kc = ctrToks.reduce((n, t) => n + [...t.surface_form].filter(isKanjiLike).length, 0);
      // 数字 + 量词的整体读法（じゅっかい・さんぼん）按「数字部分 / 量词部分」拆开
      let numK = numberToKana(surf, ctr.kana);
      let ctrK = '';
      if (ctr.kana && numK.endsWith(ctr.kana)) { ctrK = ctr.kana; numK = numK.slice(0, -ctrK.length); }
      else if (ctr.kana && kc === 1 && numK.length > 1) {
        // 不规则量词（2人 = ふたり、1歩 = いっぽ）没有后缀可拆：最后一个音给量词（ふた + り）
        const morae = moraSplit(numK);
        ctrK = morae.pop();
        numK = morae.join('');
      }
      for (let k = a; k < b; k++) perDigit[k] = Math.max(1, moraCount(numK)) / Math.max(1, b - a);
      if (ctrK && kc) {
        const each = Math.max(1, moraCount(ctrK)) / kc;
        ctrToks.forEach((t, i) => {
          const [ca, cb] = ranges[tokens.indexOf(t)];
          const chars = [];
          for (let k = ca; k < cb; k++) if (isKanjiLike(text[k])) { perKanji[k] = each; chars.push(k); }
          expChars.push({ chars, reading: i === 0 ? ctrK : '' });
          ctrDone.add(t);
        });
      }
      expChars.push({ chars: range(a, b), reading: numK });
      return;
    }
    if (ctrDone.has(tok)) return;
    // 词面里的假名（送假名 上げる 的 げる）在原文里是独立的拍，要从读音拍数里扣掉
    const kanaInTok = [...surf].reduce((n, c) => n + (RE_KANA.test(c) ? (n > 0 && RE_SMALL.test(c) ? 0 : 1) : 0), 0);
    const kc = [...surf].filter(isKanjiLike).length;
    if (!kc) return;
    const each = Math.max(1, moraCount(tokenKana(tok)) - kanaInTok) / kc;
    const chars = [];
    for (let k = a; k < b; k++) if (isKanjiLike(text[k])) { perKanji[k] = each; chars.push(k); }
    const mr = moraSplit(tokenKana(tok) || toHiragana(tok.forcedKana || ''));
    const base = mr.slice(0, Math.max(1, mr.length - kanaInTok)).join('');   // 去掉送假名对应的拍
    expChars.push({ chars, reading: base });
  });
  // 把每个 token 的预期读音按拍分给它旗下的汉字 / 数字（宝物 = ほう + もつ）
  const expKana = new Array(text.length).fill('');
  for (const e of expChars) {
    const morae = moraSplit(e.reading);
    let at = 0;
    for (const k of e.chars) {
      const take = Math.max(1, Math.round(perKanji[k] || perDigit[k]));
      expKana[k] = morae.slice(at, at + take).join('');
      at += take;
    }
  }
  for (const u of units) {
    if (u.kind === 'K' || u.kind === 'D') {
      let e = 0;
      for (let k = u.start; k < u.start + u.len; k++) e += u.kind === 'K' ? perKanji[k] : perDigit[k];
      u.exp = e || 1;
      u.expKana = expKana.slice(u.start, u.start + u.len).join('');
    } else if (u.kind === 'X' && u.latin) {
      // 拉丁词按罗马音转出来的假名（与 romaToKanaString 的处理一致），来源若正是这个读音才算到它头上
      let k = '';
      for (const w of (text.slice(u.start, u.start + u.len).toLowerCase().match(/[a-z][a-z']*/g) || [])) {
        const kk = romajiToKana(w, { final: true });
        if (kk && RE_HIRA.test(kk)) k += kk;
      }
      u.kana = k;
    }
  }

  const res = alignUnits(units, s);
  if (!res) return false;

  // 每个字符的来源读音：{ t: 'k', kana } 来源给的假名；{ t: 'lit' } 来源缺了这个假名，用原文；{ gap: 空位序号 }
  const info = new Array(text.length).fill(null);
  const gaps = [];   // { a, b, start, len }：来源假名 s[a,b) 属于原文 [start, start+len) 这些汉字 / 数字
  units.forEach((u, ui) => {
    const st = res.steps[ui];
    if (!st) return;
    for (let k = u.start; k < u.start + u.len; k++) {
      if (u.kind === 'H') info[k] = st.type === 'm' ? { t: 'k', kana: st.kana[k - u.start] || u.re[k - u.start] } : { t: 'lit' };
      else if (u.kind !== 'X' && st.type === 'g' && st.b > st.a) {
        if (k === u.start) gaps.push({ a: st.a, b: st.b, start: u.start, len: u.len, idx: gaps.length });
        info[k] = { gap: gaps[gaps.length - 1].idx };
      }
    }
  });
  // 每个空位跨了哪些 token，各自的读音片段（只跨一个 token 时整段都给它）
  const gapParts = gaps.map((g) => {
    const tis = [];
    tokens.forEach((tok, ti) => {
      const [a, b] = ranges[ti];
      if (a < g.start + g.len && b > g.start) tis.push(ti);
    });
    const kana = s.slice(g.a, g.b);
    const pieces = tis.length === 1 ? [kana] : splitGapKana(kana, tis.map(ti => ({ kana: tokenKana(tokens[ti]) })));
    return { tis, pieces };
  });

  let changed = 0;
  tokens.forEach((tok, ti) => {
    const [a, b] = ranges[ti];
    const surf = tok.surface_form;
    if (tok.fixed || tok.forcedRomaji) return;
    if (!RE_DIGIT.test(surf) && ![...surf].some(isKanjiLike)) return;
    let out = '';
    let lastGap = -1;
    for (let k = a; k < b; k++) {
      const ci = info[k];
      if (ci && ci.t === 'k') out += ci.kana;
      else if (ci && ci.t === 'lit') out += toHiragana(text[k]);
      else if (ci && ci.gap !== undefined) {
        // 一个空位（连续的汉字 / 数字）只追加一次：整段或本 token 的那一片
        if (ci.gap === lastGap) continue;
        const part = gapParts[ci.gap];
        if (!part.pieces) return;                     // 空位读音分不到每个 token：都不动
        out += part.pieces[part.tis.indexOf(ti)] || '';
        lastGap = ci.gap;
      } else if (isKanjiLike(text[k]) || RE_DIGIT.test(text[k]) || RE_KANA.test(text[k])) return;   // 假名没对上 / 汉字、数字没读到音
      // 其它字符（标点、拉丁字母）不占读音
    }
    if (!out) return;
    tok.forcedKana = out;
    changed++;
  });
  return changed > 0;
}

// ---------------------------------------------------------------- 阿拉伯数字的日语读法
const ONES = ['', 'いち', 'に', 'さん', 'よん', 'ご', 'ろく', 'なな', 'はち', 'きゅう'];
const GEM = { 1: 'いっ', 6: 'ろっ', 8: 'はっ', 10: 'じゅっ' };

/** 1–9999 的音读。sokuon=true：末一段的 1 / 6 / 8 / 10 / 100 写成促音形式（いっぽ・ろっぽん・はっさい・じゅっかい・ひゃっぽん） */
function smallNumKana(n, sokuon) {
  if (!(n > 0)) return '';
  const th = Math.floor(n / 1000);
  const hu = Math.floor(n / 100) % 10;
  const te = Math.floor(n / 10) % 10;
  const on = n % 10;
  let out = '';
  if (th === 3) out += 'さんぜん';
  else if (th === 8) out += 'はっせん';
  else if (th === 1) out += 'せん';
  else if (th) out += ONES[th] + 'せん';
  if (hu === 3) out += 'さんびゃく';
  else if (hu === 6) out += 'ろっぴゃく';
  else if (hu === 8) out += 'はっぴゃく';
  else if (hu === 1) out += (sokuon && te === 0 && on === 0) ? 'ひゃっ' : 'ひゃく';
  else if (hu) out += ONES[hu] + 'ひゃく';
  if (te) out += te === 1 ? ((sokuon && on === 0) ? 'じゅっ' : 'じゅう') : ONES[te] + 'じゅう';
  if (on) out += (sokuon && GEM[on]) || ONES[on];
  return out;
}

// 量词读音 → 类型。A = 促音型（いっ/ろっ/はっ/じゅっ + 量词）；B = 音读型（いち/ろく/はち/じゅう + 量词）；
// Av = 还会随数字发生半浊音 / 浊音变化（一本 いっぽん・三千本 さんぜんぼん）；Ah = 只半浊不变浊（一歩 いっぽ・三歩 さんぽ）；
// fun = いっぷん・さんぱつ 这一类
const COUNTERS = {
  'かい': 'A', 'こ': 'A', 'さつ': 'A', 'しゅう': 'A', 'かげつ': 'A', 'さい': 'A', 'せき': 'A', 'こく': 'A', 'き': 'A',
  'たい': 'Av', 'ちゃく': 'Av', 'そく': 'Av', 'とう': 'Av', 'しゃ': 'Av', 'たん': 'Av', 'ちょう': 'Av', 'はい': 'Av', 'ぱい': 'Av',
  'ほん': 'Av', 'ひき': 'Av', 'ぽん': 'Av', 'ふく': 'Av', 'わ': 'Av',
  'ほ': 'Ah',
  'じ': 'B', 'じかん': 'B', 'びょう': 'B', 'まい': 'B', 'ばん': 'B', 'ど': 'B', 'だい': 'B', 'えん': 'B', 'ねん': 'B',
  'め': 'B', 'てん': 'B', 'にち': 'B', 'がつ': 'B', 'にん': 'B', 'つ': 'B', 'つき': 'B', 'とし': 'B',
  'ふん': 'fun', 'はつ': 'fun',
};
// 常用量词按字面定读音（单个汉字读音有歧义：日 = ひ / にち / か，月 = つき / げつ / がつ）
const COUNTER_SURFACE = {
  '日': 'にち', '月': 'がつ', '人': 'にん', '分': 'ふん', '時': 'じ', '年': 'ねん', '歩': 'ほ', '匹': 'ひき', '本': 'ほん',
  '杯': 'はい', '個': 'こ', '箇': 'こ', '回': 'かい', '階': 'かい', '度': 'ど', '台': 'だい', '枚': 'まい', '冊': 'さつ',
  '発': 'はつ', '羽': 'わ', '歳': 'さい', '才': 'さい', '週': 'しゅう', '秒': 'びょう', '円': 'えん', '番': 'ばん',
  '着': 'ちゃく', '対': 'たい', '体': 'たい', '足': 'そく', '隻': 'せき', '頭': 'とう', '機': 'き',   '国': 'こく', '服': 'ふく', 'ヶ': 'か', 'か': 'か', 'ケ': 'か',
};
const DAY = { 1: 'ついたち', 2: 'ふつか', 3: 'みっか', 4: 'よっか', 5: 'いつか', 6: 'むいか', 7: 'なのか', 8: 'ようか', 9: 'ここのか', 10: 'とおか' };
const IRREG = {
  'つ': { 1: 'ひとつ', 2: 'ふたつ', 3: 'みっつ', 4: 'よっつ', 5: 'いつつ', 6: 'むっつ', 7: 'ななつ', 8: 'やっつ', 9: 'ここのつ', 10: 'とお' },
  'にん': { 1: 'ひとり', 2: 'ふたり' },
  'にち': DAY,
  'がつ': { 1: 'いちがつ', 2: 'にがつ', 3: 'さんがつ', 4: 'しがつ', 5: 'ごがつ', 6: 'ろくがつ', 7: 'しちがつ', 8: 'はちがつ', 9: 'くがつ', 10: 'じゅうがつ', 11: 'じゅういちがつ', 12: 'じゅうにがつ' },
  'じ': { 4: 'よじ', 7: 'ななじ', 9: 'くじ' },
  'わ': { 1: 'いちわ' },
  'つき': { 1: 'ひとつき', 2: 'ふつき', 3: 'みつき', 4: 'よつき' },
  'とし': { 1: 'ひととし' },
};
const FUN_SET = { 'ふん': [1, 3, 4, 6, 8], 'はつ': [1, 3, 6, 8] };
const shiftKana = (str, d) => (/[はひふへほ]/.test(str[0]) ? String.fromCharCode(str[0].charCodeAt(0) + d) : /[かきくけこ]/.test(str[0]) && d === 1 ? String.fromCharCode(str[0].charCodeAt(0) + 1) : str[0]) + str.slice(1);

/** 数字串 + 量词读音 → 假名。counter 为空时按普通音读（3 → さん、10 → じゅう、365 → さんびゃくろくじゅうご）。 */
export function numberToKana(numStr, counter = '') {
  const digits = String(numStr || '').replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0));
  if (!/^\d+$/.test(digits)) return '';
  const n = parseInt(digits, 10);
  if (n > 99999999) return [...digits].map(d => ['れい', 'いち', 'に', 'さん', 'よん', 'ご', 'ろく', 'なな', 'はち', 'きゅう'][+d]).join('');
  if (n === 0) return 'れい' + counter;
  const on = n % 10;
  // 「日」：10 日以内按日期读（ついたち・ふつか…），之后个位 2–9 延续（14 日 = じゅうよっか、24 日 = にじゅうよっか）
  if (counter === 'にち' && n > 10 && n <= 31 && on >= 2 && on <= 9) return smallNumKana(n - on, false) + DAY[on];
  if (counter === 'にち' && n === 20) return 'はつか';
  const ir = IRREG[counter];
  if (ir && ir[n]) return ir[n];
  // 末段：去掉末尾的零（10 → 1、60 → 6、300 → 3、3000 → 3）
  let g = n;
  while (g % 10 === 0 && g >= 10) g /= 10;
  const gem = [1, 6, 8].includes(g) && n < 1000;
  let num;
  let ctr = counter;
  const type = COUNTERS[counter] || 'B';
  if (n >= 10000) {
    const man = Math.floor(n / 10000);
    const rem = n % 10000;
    num = smallNumKana(man, false) + 'まん' + (rem ? smallNumKana(rem, false) : '');
  } else if (type === 'fun') {
    // いっぷん・さんぱつ：1/6/8/10/100 促音 + 半浊音；分（ふん）的 3 / 4、発（はつ）的 3 也半浊音
    num = smallNumKana(n, gem);
    if (gem || FUN_SET[counter].includes(on)) ctr = shiftKana(ctr, 2);
  } else if (type === 'Av') {
    if (gem) { num = smallNumKana(n, true); ctr = shiftKana(ctr, 2); }          // 一本 いっぽん
    else if (n >= 1000 || on === 3 || g === 3) { num = smallNumKana(n, false); ctr = shiftKana(ctr, 1); }   // 三本 さんぼん・千本 せんぼん
    else num = smallNumKana(n, false);
    if (ctr === 'わ') {                                                         // 羽：さんばわ・ろっぱわ・いちわ
      if (gem) ctr = 'ぱわ';
      else if (n >= 1000 || on === 3 || g === 3) ctr = 'ばわ';
    }
  } else if (type === 'Ah') {
    // 一歩 いっぽ・三歩 さんぽ：促音 + 半浊音，但不变浊
    if (gem || n >= 1000 || on === 3 || g === 3) { num = smallNumKana(n, gem); ctr = shiftKana(ctr, 2); }
    else num = smallNumKana(n, false);
  } else {
    num = smallNumKana(n, type === 'A');
  }
  if (counter === 'じ' && on === 4) num = num.replace(/よん$/, 'よ');            // 四時 よじ・二十四時 にじゅうよじ
  return num + ctr;
}

/**
 * 数字后面紧跟的量词：tokens[0] 全为数字。只取紧跟数字的名词（2人、3本、1時間）和「3つ」的つ，
 * 再往后的助词（2人で 的 で）不算量词。返回 { kana: 量词读音, n: 占了几个 token }。
 */
function counterOf(tokens, tokenKana) {
  let kana = '';
  let n = 0;
  for (const tok of tokens.slice(1)) {
    const surf = toHiragana(tok.surface_form);
    const isTsu = tok.pos === '助動詞' && surf === 'つ';
    if (!isTsu && !(tok.pos === '名詞' && !['固有名詞', '代名詞'].includes(tok.pos_detail_1))) break;
    const k = isTsu ? 'つ' : COUNTER_SURFACE[surf] || toHiragana(tok.forcedKana || tokenKana(tok) || '');
    if (!k || !/^[ぁ-ゖー]+$/.test(k)) break;
    kana += k;
    n++;
    if (isTsu) break;
  }
  return { kana, n };
}

/** 数字读法 + 数字/量词占的 token 数（后面附着的助词不在此列，但读音要保留） */
export function numberReadingInfo(tokens, tokenKana) {
  if (!Array.isArray(tokens) || !tokens.length || !RE_NUM_TOK.test(tokens[0].surface_form)) return null;
  const ctr = counterOf(tokens, tokenKana);
  return { reading: numberToKana(tokens[0].surface_form, ctr.kana), count: ctr.n + 1 };
}

/** 分词后的一组 token（数字 + 量词，后面可能还跟着助词）的日语读法；数字没有读法（如 2K）时返回 '' */
export function numberReading(tokens, tokenKana) {
  const info = numberReadingInfo(tokens, tokenKana);
  return info ? info.reading : '';
}

/** 分词结果里还有「罗马音仍是阿拉伯数字」的词（旧版本分析过的歌会这样） */
export function hasUnreadDigits(words) {
  return Array.isArray(words) && words.some(w => !w.p && RE_NUM_TOK.test(w.t) && (w.r || '') === w.t);
}
