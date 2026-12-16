import { charWeights, isCoarseTiming } from './timing.js';
import { escapeHTML } from './util.js';

// 只在原文和时间轴都能确认的边界分组。空白、标点不占拍，汉字按读音折算。
const key = s => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const readingKey = s => key(s).replace(/wo/g, 'o');

function timedEdges(line) {
  const wt = line.wordTiming;
  if (!line.text || !wt?.length || wt.length < 2 || isCoarseTiming(wt)) return null;
  const weights = charWeights(line);
  const beats = [];
  for (const [i, ch] of [...line.text].entries()) {
    const n = key(ch).length;
    for (let j = 0; j < n; j++) beats.push(weights[i] / n);
  }
  let text = '', chars = 0;
  const notes = [];
  for (const w of wt) {
    const part = key(w.text);
    const before = chars;
    chars += [...w.text].length;
    if (!part) continue;
    const from = text.length;
    text += part;
    const count = beats.slice(from, text.length).reduce((a,b) => a+b, 0);
    notes.push({ from, before, start: w.starttime, end: w.endtime,
      duration: (w.endtime - w.starttime) / Math.max(1, count) });
  }
  if (text !== key(line.text) || notes.length < 2) return null;
  // 末音常被拖长，不参与典型拍长的计算。
  const durations = notes.slice(0,-1).map(n => n.duration).filter(d => d > 0).sort((a,b) => a-b);
  const typical = durations[Math.floor((durations.length - 1) / 2)] || 0;
  const edges = new Map();
  for (let i = 1; i < notes.length; i++) {
    const prev = notes[i-1], gap = notes[i].start - prev.end;
    const held = prev.duration >= Math.max(320, Math.min(500, typical * 1.55));
    const level = gap >= 120 ? 'rest' : held || gap >= 60 ? 'hold' : 'beat';
    edges.set(notes[i].from, { level, progress: notes[i].before / chars });
  }
  return edges;
}

// 返回前一个词的序号 → 间隔等级。保留手动连音和断句。
export function romajiGaps(line, marks = {}, edges = timedEdges(line)) {
  const gaps = new Map();
  if (line.romaji || !line.words?.length || !edges || line.words.map(w => w.t).join('') !== line.text) return gaps;
  let pos = 0, prev = -1;
  line.words.forEach((w, i) => {
    if (!w.p && w.r) {
      const m = line.words[prev]?.m;
      if (prev >= 0 && edges.has(pos) && !m?.link && !m?.brk && !marks[prev]?.link) {
        gaps.set(prev, edges.get(pos));
      }
      prev = i;
    }
    pos += key(w.t).length;
  });
  return gaps;
}

export function gapHTML(edge, space = ' ') {
  return edge ? `<span class="ro-gap ro-${edge.level}" data-ro-progress="${edge.progress}">${escapeHTML(space)}</span>` : escapeHTML(space);
}

// 来源罗马音通常按假名留空格。按读音匹配已有空格，保留原拼写和 KTV 字符序号。
export function sourceRhythmHTML(line, text) {
  const plain = escapeHTML(text);
  const edges = timedEdges(line);
  if (line.romaji || !edges) return plain;
  const gaps = romajiGaps(line, {}, edges);
  const cuts = new Map();
  let reading = '';
  line.words?.forEach((w, i) => {
    if (w.p || !w.r) return;
    reading += readingKey(w.r);
    if (gaps.has(i)) cuts.set(reading.length, gaps.get(i));
  });
  if (reading !== readingKey(text)) cuts.clear();

  // 没有分词结果或一个长词中间有停顿时，只在音节和时间一一对应时补充分隔。
  const tokens = [...text.matchAll(/\S+/gu)];
  const direct = tokens.length === edges.size + 1 ? [...edges.values()] : null;
  if (!cuts.size && !direct) return plain;
  let html = '', start = 0;
  let offset = 0;
  for (let i = 1; i < tokens.length; i++) {
    const end = tokens[i-1].index + tokens[i-1][0].length;
    offset += readingKey(tokens[i-1][0]).length;
    const edge = cuts.size ? cuts.get(offset) : direct[i-1];
    if (!cuts.size && edge.level === 'beat') continue;
    if (!edge) continue;
    html += '<span class="ro-phrase">' + escapeHTML(text.slice(start,end)) + '</span>';
    html += gapHTML(edge, text.slice(end,tokens[i].index));
    start = tokens[i].index;
  }
  return start ? html + '<span class="ro-phrase">' + escapeHTML(text.slice(start)) + '</span>' : plain;
}

// 时间轴按原文字数推进；用各组末尾的原文进度换算罗马音字母数。
export function readingPosition(progress, length, stops) {
  let from = 0, start = 0;
  for (const stop of stops) {
    if (progress < stop.progress) {
      return start + (stop.end - start) * (progress - from) / (stop.progress - from);
    }
    from = stop.progress;
    start = stop.next;
  }
  return start + (length - start) * (progress - from) / (1 - from);
}
