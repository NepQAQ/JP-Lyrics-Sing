import { test } from 'node:test';
import assert from 'node:assert/strict';
import { kanaToRomajiUnits, rubyRomajiHTML } from '../public/js/kana.js';

const units = (s) => kanaToRomajiUnits(s).map(u => `${u.kana}=${u.roma}`);

test('拗音合成一个单位（しゃ → sha）', () => {
  assert.deepEqual(kanaToRomajiUnits('しゃ'), [{ kana: 'しゃ', roma: 'sha' }]);
});

test('きょう → kyo + u', () => {
  assert.deepEqual(units('きょう'), ['きょ=kyo', 'う=u']);
});

test('促音并入后一个单位（っか → kka）', () => {
  assert.deepEqual(kanaToRomajiUnits('っか'), [{ kana: 'っか', roma: 'kka' }]);
});

test('长音 ー 并入前一个单位并延长元音', () => {
  assert.deepEqual(units('モンスター'), ['も=mo', 'ん=n', 'す=su', 'たー=taa']);
  assert.deepEqual(units('コーヒー'), ['こー=koo', 'ひー=hii']);
});

test('ん 单独成一个单位', () => {
  assert.deepEqual(units('かんたん'), ['か=ka', 'ん=n', 'た=ta', 'ん=n']);
});

test('纯假名词每个假名都有自己的罗马音', () => {
  const u = kanaToRomajiUnits('あいうえお');
  assert.equal(u.length, 5);
  assert.deepEqual(u.map(x => x.roma), ['a', 'i', 'u', 'e', 'o']);
});

test('非假名字符原样返回且没有罗马音', () => {
  assert.deepEqual(kanaToRomajiUnits('ABC'), [
    { kana: 'A', roma: '' }, { kana: 'B', roma: '' }, { kana: 'C', roma: '' },
  ]);
});

test('rubyRomajiHTML：汉字仍注假名，假名注罗马音', () => {
  const html = rubyRomajiHTML('触った', 'さわった');
  assert.ok(html.includes('<ruby>触<rt>さわ</rt></ruby>'));
  assert.ok(html.includes('<ruby>った<rt>tta</rt></ruby>'));
  assert.ok(!html.includes('<rt></rt>'));
});

test('rubyRomajiHTML：纯假名逐字罗马音', () => {
  assert.equal(
    rubyRomajiHTML('かな', 'かな'),
    '<ruby>か<rt>ka</rt></ruby><ruby>な<rt>na</rt></ruby>',
  );
});

test('rubyRomajiHTML：标点不产生 ruby', () => {
  const html = rubyRomajiHTML('あ、い', 'あ、い');
  assert.equal(html, '<ruby>あ<rt>a</rt></ruby>、<ruby>い<rt>i</rt></ruby>');
});

test('rubyRomajiHTML：HTML 转义正确', () => {
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const html = rubyRomajiHTML('<b>', '<b>', 'hiragana', esc);
  assert.ok(!html.includes('<b>'));
  assert.ok(html.includes('&lt;'));
  assert.ok(html.includes('&gt;'));
});