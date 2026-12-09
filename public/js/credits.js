// 网易云歌词里的制作信息（作词 / 作曲 / 编曲 / 混音 …）识别与一键过滤。
// 纯函数、无 DOM 依赖：联网导入与全文编辑对话框共用同一套判定。

export const CREDIT_KEYS = [
  '作词', '作詞', '作曲', '编曲', '編曲', '混音', '母带', '母帶', '录音', '錄音',
  '制作人', '製作人', '监制', '監製', '出品', '发行', '發行', '统筹', '統籌',
  '策划', '策劃', '和声', '和聲', '吉他', '贝斯', '鼓', '钢琴', '鋼琴', '弦乐', '弦樂',
  'Program', 'Programming', 'OP', 'SP', '词', '詞', '曲',
  'Lyrics', 'Lyric', 'Composed', 'Composer', 'Arrangement', 'Arranged',
  'Producer', 'Produced', 'Mixed', 'Mixing', 'Mastered', 'Mastering',
  'Guitar', 'Bass', 'Drums', 'Piano', 'Strings', 'Vocal', 'Vocals', 'Written by',
];

// 英文键单独一套：允许 "Lyrics by X" / "Music: X" 这类写法
const EN_KEYS = [
  'Lyrics', 'Lyric', 'Music', 'Composed', 'Composer', 'Arrangement', 'Arranged',
  'Producer', 'Produced', 'Mixed', 'Mixing', 'Mastered', 'Mastering',
  'Guitar', 'Bass', 'Drums', 'Piano', 'Strings', 'Vocal', 'Vocals', 'Written', 'Programming',
  'OP', 'SP', 'Program',
];

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const byLength = (a, b) => b.length - a.length;

const CJK_KEYS = CREDIT_KEYS.filter(k => /^[^\x00-\x7F]+$/.test(k)).sort(byLength);
const ALL_KEYS = CREDIT_KEYS.slice().sort(byLength);

const CJK_ALT = `(?:${CJK_KEYS.map(escapeRe).join('|')})`;
const EN_ALT = `(?:${EN_KEYS.slice().sort(byLength).map(escapeRe).join('|')})`;
// 允许一行里并列多个关键词：「作词/作曲 : X」「Lyrics & Music: X」
const KEY_JOIN = '[\\s]*[/、,，&・·+][\\s]*';

const CJK_CREDIT_RE = new RegExp(
  `^${CJK_ALT}(?:${KEY_JOIN}${CJK_ALT})*\\s*(?:[:：]|by\\b)`,
  'i',
);
const BARE_CREDIT_RE = new RegExp(`^(?:${ALL_KEYS.map(escapeRe).join('|')})\\s*$`, 'i');
const EN_CREDIT_RE = new RegExp(
  `^${EN_ALT}(?:${KEY_JOIN}${EN_ALT})*[^。]{0,6}(?:by\\b|[:：])`,
  'i',
);

const LEADING_TIME_TAGS = /^(?:\s*\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]\s*)+/;
// 日语句读符号说明这更像歌词，直接放过（避免误删）
const LYRIC_PUNCT = /[、。「」『』！？]/;

function stripTimeTags(text) {
  return String(text == null ? '' : text).replace(LEADING_TIME_TAGS, '');
}

/**
 * 是否是一条制作信息行。
 * 规则（均为行首锚定，且长度 ≤ 40；冒号 / by 之后的内容若含日语句读符号则视为歌词）：
 *   1. 中文/日文关键词 + 冒号，如「作词: 米津玄師」「[00:00.00]作曲 : 米津玄師」；
 *   2. 中文/日文关键词 + by，如「作词 by xxx」；
 *   3. 整行只有关键词，如单独一行「作曲」；
 *   4. 英文关键词 + （6 字符内）by 或冒号，如「Lyrics by X」「Music: X」；
 *   5. 多个关键词并列：「作词/作曲：X」「作詞 / 作曲 : Y」「Lyrics & Music: X」「OP/SP: X」。
 * 刻意不匹配关键词出现在句中、无冒号的行，如「君が作詞した歌を歌う」「作曲を続ける日々」；
 * 也放过「作曲：君が、僕が」这类冒号后仍是歌词的写法。
 */
export function isCreditLine(text) {
  const s = stripTimeTags(text).trim();
  if (!s) return false;
  if (s.length > 40) return false;
  if (BARE_CREDIT_RE.test(s)) return true;
  const cjk = s.match(CJK_CREDIT_RE);
  if (cjk) return !LYRIC_PUNCT.test(s.slice(cjk[0].length));
  const en = s.match(EN_CREDIT_RE);
  if (en) return !LYRIC_PUNCT.test(s.slice(en[0].length));
  return false;
}

/**
 * 逐行过滤制作信息。保留行首时间标签（整行删除命中行，未命中的行原样保留）；
 * 删除后压缩连续空行、去掉首尾空行。
 * @returns {{ text: string, removed: number }}
 */
export function filterCreditLines(text) {
  const src = String(text == null ? '' : text).replace(/\r\n?/g, '\n');
  if (!src) return { text: '', removed: 0 };
  const kept = [];
  let removed = 0;
  for (const line of src.split('\n')) {
    if (isCreditLine(line)) { removed += 1; continue; }
    kept.push(line);
  }
  if (!removed) return { text: src, removed: 0 };
  const out = [];
  for (const line of kept) {
    const blank = !line.trim();
    if (blank && (!out.length || !out[out.length - 1].trim())) continue;
    out.push(line);
  }
  while (out.length && !out[out.length - 1].trim()) out.pop();
  return { text: out.join('\n'), removed };
}
