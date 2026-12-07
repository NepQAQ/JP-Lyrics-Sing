import { test } from 'node:test';
import assert from 'node:assert/strict';
import { alignRubyToText, alignRubyByContext, analyzeText } from '../public/js/analyzer.js';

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

test('歌词有不同词句时，按词和上下文补充读音', () => {
  const segs = [
    { b: '今日は雨から', rt: null },
    { b: '未来', rt: 'みらい' },
    { b: 'へ歩く', rt: null },
  ];
  assert.equal(alignRubyToText('今日は晴れから未来へ', segs), null);
  assert.equal(alignRubyByContext('今日は晴れから未来へ', [segs]).html,
    '今日は晴れから<ruby><rb>未来</rb><rt>みらい</rt></ruby>へ');
});

test('不同读法的相同上下文以及无上下文的孤立词不匹配', () => {
  const first = [{ b: '今日は', rt: null }, { b: '晴れ', rt: 'はれ' }, { b: 'だよ', rt: null }];
  const second = [{ b: '今日は', rt: null }, { b: '晴れ', rt: 'ばれ' }, { b: 'だよ', rt: null }];
  assert.equal(alignRubyByContext('今日は晴れだよ', [first, second]), null);
  assert.equal(alignRubyByContext('晴れ', [first]), null);
  assert.equal(alignRubyByContext('全然違う晴れ', [first]), null);
});

test('词的一部分没有来源注音时保留分词器读音', async () => {
  const oldWindow = globalThis.window;
  const oldDocument = globalThis.document;
  const oldNode = globalThis.Node;
  globalThis.Node = { TEXT_NODE: 3, ELEMENT_NODE: 1 };
  const ruby = {
    nodeType: 1, tagName: 'RUBY',
    cloneNode: () => ({
      textContent: '東',
      querySelector: () => ({ textContent: 'とう' }),
      querySelectorAll: () => [{ remove() {} }],
    }),
  };
  globalThis.document = {
    createElement: () => ({
      content: { firstElementChild: { childNodes: [ruby, { nodeType: 3, nodeValue: '京に行く' }] } },
      set innerHTML(value) {},
    }),
  };
  globalThis.window = {
    kuromoji: { builder: () => ({ build: cb => cb(null, { tokenize: () => [
      { surface_form: '東京', pos: '名詞', reading: 'トウキョウ' },
      { surface_form: 'に', pos: '助詞', reading: 'ニ' },
      { surface_form: '行く', pos: '動詞', reading: 'イク' },
    ] }) }) },
  };
  try {
    const text = '東京に行く';
    const plain = await analyzeText(text);
    const partial = await analyzeText(text, { ruby: '<ruby><rb>東</rb><rt>とう</rt></ruby>京に行く' });
    assert.equal(partial[0].k, plain[0].k);
    assert.equal(partial[0].r, plain[0].r);
  } finally {
    globalThis.window = oldWindow;
    globalThis.document = oldDocument;
    globalThis.Node = oldNode;
  }
});
