// 朗读文本生成 —— 纯函数，无 DOM 依赖（可在 Node 中单测）
// 日语朗读一律用假名读音，避免把汉字词面直接交给 TTS 读错。

const cleanSpeech = (s) => String(s || '').replace(/\s+/g, ' ').trim();

/** 单词/卡片朗读文本：优先假名读音 w.k，其次词面 w.t。 */
export function wordSpeechText(w) {
  if (!w || typeof w !== 'object') return '';
  return w.k || w.t || '';
}

/**
 * 整行朗读文本：
 *   1. line.ruby 非空（整行读音覆盖）时优先；
 *   2. 否则按 line.words 拼接：普通词取假名 w.k || w.t，标点/空白占位（p:1）保留 w.t 便于停顿；
 *   3. 没有分词时退回 line.text。
 */
export function lineSpeechText(line) {
  if (!line || typeof line !== 'object') return '';
  if (typeof line.ruby === 'string' && line.ruby.trim()) return cleanSpeech(line.ruby);
  const words = Array.isArray(line.words) ? line.words : null;
  if (words && words.length) {
    return cleanSpeech(words.map(w => {
      if (!w) return '';
      return w.p ? (w.t || '') : (w.k || w.t || '');
    }).join(''));
  }
  return cleanSpeech(line.text || '');
}
