// 整词注音测试（kana.js rubyAllHTML / rubyHTML 行为保持）
import test from 'node:test';
import assert from 'node:assert/strict';
import { rubyHTML, rubyAllHTML, alignRuby } from '../public/js/kana.js';

const esc = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

test('rubyHTML 默认只注汉字，假名保持裸文本（歌词行为不变）', () => {
  assert.equal(rubyHTML('触った', 'さわった'), '<ruby>触<rt>さわ</rt></ruby>った');
  assert.equal(rubyHTML('ドア', 'ドア'), 'ドア');
});

test('rubyAllHTML 假名分片也带读音', () => {
  assert.equal(
    rubyAllHTML('触った', 'さわった'),
    '<ruby>触<rt>さわ</rt></ruby><ruby>った<rt>った</rt></ruby>',
  );
});

test('rubyAllHTML 纯假名词同样有 rt（不留空洞）', () => {
  assert.equal(rubyAllHTML('ドア', 'ドア'), '<ruby>ドア<rt>どあ</rt></ruby>');
  assert.equal(rubyAllHTML('きみ', 'きみ'), '<ruby>きみ<rt>きみ</rt></ruby>');
  assert.equal(rubyAllHTML('ラーメン'), '<ruby>ラーメン<rt>らーめん</rt></ruby>');
});

test('rubyAllHTML 按 script 转片假名', () => {
  assert.equal(
    rubyAllHTML('君の', 'きみの', 'katakana'),
    '<ruby>君<rt>キミ</rt></ruby><ruby>の<rt>ノ</rt></ruby>',
  );
  assert.equal(rubyAllHTML('ドア', 'ドア', 'katakana'), '<ruby>ドア<rt>ドア</rt></ruby>');
});

test('rubyAllHTML 多段汉字 + 假名混合', () => {
  const html = rubyAllHTML('取り戻す', 'とりもどす');
  assert.equal(html,
    '<ruby>取<rt>と</rt></ruby><ruby>り<rt>り</rt></ruby>' +
    '<ruby>戻<rt>もど</rt></ruby><ruby>す<rt>す</rt></ruby>');
  // 每个字符都在 ruby 内：标签数 = 字符数
  assert.equal((html.match(/<ruby>/g) || []).length, 4);
});

test('rubyAllHTML 符号与拉丁字母不注音', () => {
  assert.equal(rubyAllHTML('OK!', 'OK!'), 'OK!');
  assert.equal(rubyAllHTML('君！', 'きみ！'), '<ruby>君<rt>きみ</rt></ruby>！');
});

test('rubyAllHTML 对 HTML 特殊字符转义', () => {
  assert.equal(rubyAllHTML('a&b', 'a&b', 'hiragana', esc), 'a&amp;b');
});

test('对齐失败时整词一个 rt，不重复注音', () => {
  const segs = alignRuby('君', 'きみ');
  assert.deepEqual(segs, [{ b: '君', rt: 'きみ' }]);
  assert.equal(rubyAllHTML('君', 'きみ'), '<ruby>君<rt>きみ</rt></ruby>');
});