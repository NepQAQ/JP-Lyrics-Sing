// 读音行标记：日语罗马音行（line.roMarks）与韩语罗马字行（line.koRoMarks）上的
// 「划掉」（词内字母斜杠）与「连音」（词界绝对定位 ⌒ 弧，不占文本流宽度）。
// 与英语原文标记（enMarks，存在词对象 m 里）互不影响，按词序号独立存储。
// 纯函数模块，不触碰浏览器 API，可在 Node 中单元测试。
import { state } from './state.js';
import { romanizeWord } from './korean.js';
import { escapeHTML } from './util.js';

/** 连音弧（绝对定位覆盖层，绝不占文本流宽度）。 */
export const ARC_HTML = '<span class="liaison-arc" aria-hidden="true">⌒</span>';

/** 当前语种读音行标记字段：日语 roMarks / 韩语 koRoMarks / 英语 null（英语标记在原文上）。 */
export function readingMarksField() {
  const lang = state.settings?.songLang;
  if (lang === 'ko') return 'koRoMarks';
  if (lang === 'en') return null;
  return 'roMarks';
}

/** 读音行的词文本：日语 = w.r（罗马音）；韩语 = 手动读音或算法罗马字；英语 = 原文（不用）。 */
export function readingWordText(w) {
  if (!w) return '';
  if (state.settings?.songLang === 'ko') {
    return (typeof w.r === 'string' && w.r.trim()) || romanizeWord(w.t || '');
  }
  return typeof w.r === 'string' ? w.r : '';
}

/** 安全取行上的读音标记（无效或缺失返回空对象）。 */
export function getReadingMarks(line) {
  const field = readingMarksField();
  const marks = field ? line?.[field] : null;
  return marks && typeof marks === 'object' ? marks : {};
}

/** 清洗：剔除非法词序号 / 空标记，slash 去重排序。 */
export function normalizeReadingMarks(marks) {
  const out = {};
  for (const [key, m] of Object.entries(marks || {})) {
    const i = Number(key);
    if (!Number.isInteger(i) || i < 0 || !m || typeof m !== 'object') continue;
    const clean = {};
    if (Array.isArray(m.slash) && m.slash.length) {
      const slash = [...new Set(m.slash.map(Number).filter(Number.isInteger))]
        .sort((a, b) => a - b);
      if (slash.length) clean.slash = slash;
    }
    if (m.link) clean.link = true;
    if (Object.keys(clean).length) out[i] = clean;
  }
  return out;
}

/** 词结构变化后按区间重排：旧词 [a, b] 被替换成 count 个新词，之后的词平移。 */
export function remapReadingMarks(marks, a, b, count) {
  const out = {};
  for (const [key, m] of Object.entries(marks || {})) {
    const i = Number(key);
    if (!Number.isInteger(i)) continue;
    if (i < a) out[i] = m;
    else if (i <= b) continue; // 被合并/拆分的词上的标记失效
    else out[i + count - (b - a + 1)] = m;
  }
  return out;
}

/** 切换词 wi 第 off 个字母的划掉标记。 */
export function toggleReadingSlash(marks, wi, off) {
  const out = { ...marks };
  const m = { ...(out[wi] || {}) };
  const slash = Array.isArray(m.slash) ? [...m.slash] : [];
  const idx = slash.indexOf(off);
  if (idx >= 0) slash.splice(idx, 1); else slash.push(off);
  if (slash.length) m.slash = slash.sort((x, y) => x - y); else delete m.slash;
  if (Object.keys(m).length) out[wi] = m; else delete out[wi];
  return out;
}

/** 对一组词序号设置 / 取消连音（保留同词上的划掉等其他标记）。 */
export function setReadingLinkOn(marks, indices, on) {
  const out = { ...marks };
  for (const i of indices) {
    if (on) {
      out[i] = { ...(out[i] || {}), link: true };
    } else if (out[i]) {
      const m = { ...out[i] };
      delete m.link;
      if (Object.keys(m).length) out[i] = m; else delete out[i];
    }
  }
  return out;
}

/** 清除词序号区间 [a, b] 上的全部读音行标记。 */
export function clearReadingRange(marks, a, b) {
  const out = {};
  for (const [key, m] of Object.entries(marks || {})) {
    const i = Number(key);
    if (Number.isInteger(i) && i >= a && i <= b) continue;
    out[key] = m;
  }
  return out;
}

/** 连续被划掉的字母段合并为一个 .en-slash-run 包裹（渲染为一条贯穿长斜线）；孤立字母单独成段，外观与原单字母斜杠一致。 */
function runsHTML(chars, set) {
  let html = '';
  let i = 0;
  while (i < chars.length) {
    if (set.has(i)) {
      let j = i;
      while (j + 1 < chars.length && set.has(j + 1)) j++;
      html += '<span class="en-slash-run">';
      for (let k = i; k <= j; k++) html += `<span class="en-ltr slashed">${escapeHTML(chars[k])}</span>`;
      html += '</span>';
      i = j + 1;
    } else {
      html += `<span class="en-ltr">${escapeHTML(chars[i])}</span>`;
      i++;
    }
  }
  return html;
}

/**
 * 按字母包 span；划掉的连续字母段合并为 .en-slash-run（一条长斜线）。
 * alwaysWrap：无划掉时也逐字母包 span（英语原文行既有行为）；默认无标记返回转义原文。
 */
export function lettersHTML(text, slash, alwaysWrap = false) {
  const chars = [...String(text ?? '')];
  const set = new Set(
    Array.isArray(slash) ? slash.filter(n => Number.isInteger(n) && n >= 0 && n < chars.length) : []);
  if (!set.size) {
    return alwaysWrap
      ? chars.map(ch => `<span class="en-ltr">${escapeHTML(ch)}</span>`).join('')
      : escapeHTML(chars.join(''));
  }
  return runsHTML(chars, set);
}

/** 读音文本按字母包 span（仅存在划掉时）；无标记时返回转义原文，与现有输出保持一致。 */
export function readingLettersHTML(text, slash) {
  return lettersHTML(text, slash, false);
}
