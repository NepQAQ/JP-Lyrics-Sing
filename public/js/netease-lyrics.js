// 网易云部分歌词把汉字读音直接写在原文括号里。
export function normalizeNeteaseLine(line) {
  const text = String(line?.text || '');
  const ranges = [];
  const pattern = /(?<=[\u3400-\u9fff々〆ヶ])(?:\([\u3041-\u3096\u30a1-\u30faー]+\)|（[\u3041-\u3096\u30a1-\u30faー]+）)/gu;
  for (const match of text.matchAll(pattern)) ranges.push([match.index, match.index + match[0].length]);
  if (!ranges.length) return line;
  const keep = (pos) => !ranges.some(([start, end]) => pos >= start && pos < end);
  const strip = (value, offset = 0) => value.split('').filter((_, i) => keep(offset + i)).join('');
  const normalized = { ...line, text: strip(text) };
  if (Array.isArray(line.wordTiming) && line.wordTiming.length) {
    if (line.wordTiming.map((word) => word.text || '').join('') !== text) {
      console.warn('[netease] 注音括号与逐字时间轴不一致，已保留行时间并停用该行逐字时间轴');
      normalized.wordTiming = null;
    } else {
      let offset = 0;
      normalized.wordTiming = line.wordTiming.map((word) => {
        const part = String(word.text || '');
        const result = { ...word, text: strip(part, offset) };
        offset += part.length;
        return result;
      }).filter((word) => word.text);
    }
  }
  return normalized;
}
