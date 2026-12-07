import { test } from 'node:test';
import assert from 'node:assert/strict';
import { alignRubyToText } from '../public/js/analyzer.js';

const source = [
  { b: '空', rt: 'そら' },
  { b: 'を見て ', rt: null },
  { b: '明日', rt: 'あした' },
  { b: 'へ歩く', rt: null },
];

test('分行和标点不同的歌词仍按当前原文对齐注音', () => {
  const first = alignRubyToText('空を見て', source);
  assert.deepEqual(first, {
    html: '<ruby><rb>空</rb><rt>そら</rt></ruby>を見て',
    hasRuby: true,
    exact: false,
  });
  const second = alignRubyToText('明日へ歩く！', source);
  assert.deepEqual(second, {
    html: '<ruby><rb>明日</rb><rt>あした</rt></ruby>へ歩く！',
    hasRuby: true,
    exact: false,
  });
  assert.equal(alignRubyToText('空を見て、明日へ歩く', source).exact, true);
});

test('不对过短、重复或不同歌词做子串匹配', () => {
  assert.equal(alignRubyToText('空を', source), null);
  assert.equal(alignRubyToText('星を見て', source), null);
  assert.equal(alignRubyToText('空を見て', [...source, { b: '空を見て', rt: null }]), null);
});

test('不拆分 ruby 块，且生成的内容经过转义', () => {
  const partial = alignRubyToText('日へ歩く', source);
  assert.equal(partial.html, '日へ歩く');
  assert.equal(partial.hasRuby, false);
  const escaped = alignRubyToText('猫&犬だよ', [{ b: '猫', rt: 'ねこ<&' }, { b: '&犬だよ', rt: null }]);
  assert.equal(escaped.html, '<ruby><rb>猫</rb><rt>ねこ&lt;&amp;</rt></ruby>&amp;犬だよ');
});
