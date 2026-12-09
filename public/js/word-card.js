// 练习卡 / 单词本的注音组合规则：与 DOM 无关，便于单测（tests/word-card-render.test.mjs）。
// 卡片正面只给汉字注假名（假名自身不注音、也不显示罗马音，否则就没得考了）；
// 卡片背面与单词本词面给假名逐字注罗马音；读音行的平假名改成「假名上方是罗马音」，片假名保持纯文本。
import { rubyHTML, rubyRomajiHTML, kanaRomajiHTML, toHiragana, toKatakana } from './kana.js';

/** 卡片正面：<ruby>漢<rt>かん</rt></ruby>かな（假名不带 rt）。 */
export function cardFrontHTML(entry, script = 'hiragana', esc = (s) => s) {
  return rubyHTML(entry.t, entry.k, script, esc);
}

/** 卡片背面 / 单词本词面：汉字上方是假名，假名上方是各自的罗马音。 */
export function wordFuriganaHTML(entry, script = 'hiragana', esc = (s) => s) {
  return rubyRomajiHTML(entry.t, entry.k, script, esc);
}

/** 读音行的平假名项：每个假名上方是它自己的罗马音；读音缺失时用「—」占位。 */
export function hiraReadHTML(entry, esc = (s) => s) {
  const hira = toHiragana(entry.k || '');
  return hira ? kanaRomajiHTML(hira, esc) : '—';
}

/** 读音行的片假名项：保持纯文本；读音缺失时用「—」占位。 */
export function kataReadText(entry) {
  return toKatakana(entry.k || '') || '—';
}
