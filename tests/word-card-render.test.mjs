// 练习卡 / 单词本注音结构（word-card.js）：卡片正面只注假名、背面与单词本给假名注罗马音、读音行替代并排罗马音。
import test from 'node:test';
import assert from 'node:assert/strict';

import { cardFrontHTML, wordFuriganaHTML, hiraReadHTML, kataReadText } from '../public/js/word-card.js';
import { kanaRomajiHTML } from '../public/js/kana.js';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const numRt = (html) => (html.match(/<rt>/g) || []).length;

test('卡片正面：汉字上方是假名，假名自身不再重复注音、也不出现罗马音', () => {
  const html = cardFrontHTML({ t: '触った', k: 'さわった' });
  assert.equal(html, '<ruby>触<rt>さわ</rt></ruby>った');
  assert.equal(numRt(html), 1);
  assert.ok(!/た<rt>/.test(html), '假名「た」不应带 rt');
  assert.ok(!/<rt>[a-z]+<\/rt>/.test(html), '正面不应出现罗马音 rt');
});

test('卡片背面 / 单词本：汉字上方是假名，假名上方是各自的罗马音', () => {
  const html = wordFuriganaHTML({ t: '触った', k: 'さわった' });
  assert.equal(html, '<ruby>触<rt>さわ</rt></ruby><ruby>った<rt>tta</rt></ruby>');
  assert.ok(html.includes('<ruby>触<rt>さわ</rt></ruby>'), '汉字仍带假名 rt');
  assert.ok(/<ruby>った<rt>tta<\/rt><\/ruby>/.test(html), '假名带自己的罗马音 rt');
});

test('卡片背面：片假名词面同样按汉字→假名、假名→罗马音渲染', () => {
  const html = wordFuriganaHTML({ t: 'モンスター', k: 'もんすたー' });
  assert.equal(html, '<ruby>モ<rt>mo</rt></ruby><ruby>ン<rt>n</rt></ruby><ruby>ス<rt>su</rt></ruby><ruby>ター<rt>taa</rt></ruby>');
  assert.ok(html.includes('ン<rt>n</rt>'), '拨音单独成单位');
  assert.ok(html.includes('ター<rt>taa</rt>'), '长音符并入前一单位并保留片假名字面');
});

test('纯假名词面：正面不注音，背面每字带罗马音', () => {
  assert.equal(cardFrontHTML({ t: 'さくら', k: 'さくら' }), 'さくら');
  assert.equal(wordFuriganaHTML({ t: 'さくら', k: 'さくら' }), kanaRomajiHTML('さくら'));
});

test('读音行平假名：逐假名注罗马音，替代原来的并排罗马音节点', () => {
  assert.equal(hiraReadHTML({ k: 'さわった' }), kanaRomajiHTML('さわった'));
  assert.ok(hiraReadHTML({ k: 'さわった' }).includes('<rt>sa</rt>'));
  assert.equal(numRt(hiraReadHTML({ k: 'さわった' })), 3);
});

test('读音行平假名：片假名读音会转成平假名后再注罗马音', () => {
  assert.equal(hiraReadHTML({ k: 'サクラ' }), kanaRomajiHTML('さくら'));
});

test('读音缺失时两项都用「—」占位，不抛错', () => {
  assert.equal(hiraReadHTML({}), '—');
  assert.equal(hiraReadHTML({ k: '' }), '—');
  assert.equal(kataReadText({}), '—');
  assert.equal(kataReadText({ k: '' }), '—');
});

test('读音行片假名：保持纯文本，不产生 ruby', () => {
  const text = kataReadText({ k: 'さわった' });
  assert.equal(text, 'サワッタ');
  assert.ok(!text.includes('<'));
});

test('HTML 转义对词面与罗马音都生效', () => {
  assert.equal(cardFrontHTML({ t: '<b>', k: '' }, 'hiragana', esc), '&lt;b&gt;');
  const html = hiraReadHTML({ k: 'かわ' }, esc);
  assert.equal(html, '<ruby>か<rt>ka</rt></ruby><ruby>わ<rt>wa</rt></ruby>');
  assert.equal(kanaRomajiHTML('', esc), '');
});