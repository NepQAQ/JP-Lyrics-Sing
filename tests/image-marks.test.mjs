import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractImageSuggestions, imageMarkPatches } from '../public/js/image-marks.js';

const makeLines = () => [
  { id: 'a', text: 'Walk to me!', enMarks: { 0: { hl: 'y', slash: [0] }, 2: { note: 'keep' } } },
  { id: 'b', text: 'Walk to me!' },
  { id: 'c', text: 'Walk to you!' },
];
const result = { lines: [{ text: 'Walk to me!', marks: [
  { word_index: 0, word: 'Walk', slash: [0, 3], link_to_next: true, next_word: 'to' },
] }] };

test('精确匹配每一处重复歌词，保留已有标记并按字符索引合并', () => {
  const lines = makeLines();
  const suggestions = extractImageSuggestions(result, lines);
  assert.deepEqual(suggestions.map(s => [s.id, s.index, s.slash, s.link]), [
    ['a', 0, [3], true], ['b', 0, [0, 3], true],
  ]);
  const { patches, stale } = imageMarkPatches(lines, suggestions);
  assert.equal(stale, 0);
  assert.deepEqual(patches[0].enMarks, { 0: { hl: 'y', slash: [0, 3], link: true }, 2: { note: 'keep' } });
  assert.deepEqual(patches[1].enMarks, { 0: { slash: [0, 3], link: true } });
  assert.deepEqual(lines[0].enMarks[0].slash, [0]);
});

test('拒绝词面、位置、连音目标或数据格式不正确的结果', () => {
  const lines = makeLines();
  const invalid = [
    { word_index: 0, word: 'wrong', slash: [1], link_to_next: false },
    { word_index: 0, word: 'Walk', slash: [4], link_to_next: false },
    { word_index: 0, word: 'Walk', slash: [1], link_to_next: true, next_word: 'me' },
    { word_index: 0, word: 'Walk', slash: ['1'], link_to_next: false },
    { word_index: '0', word: 'Walk', slash: [1], link_to_next: false },
  ];
  assert.deepEqual(extractImageSuggestions({ lines: [{ text: 'Walk to me!', marks: invalid }] }, lines), []);
  assert.deepEqual(extractImageSuggestions({ lines: [{ text: 'Walk to me', marks: result.lines[0].marks }] }, lines), []);
  assert.throws(() => extractImageSuggestions({}, lines), /格式无效/);
  assert.throws(() => extractImageSuggestions({ lines: [{ text: 'Walk to me!' }] }, lines), /格式无效/);
});

test('不跨标点添加连音，也不静默处理损坏的已有划线数据', () => {
  const comma = [{ id: 'a', text: 'Walk, to me!' }];
  const data = { lines: [{ text: comma[0].text, marks: result.lines[0].marks }] };
  assert.deepEqual(extractImageSuggestions(data, comma), []);
  const broken = makeLines();
  broken[0].enMarks[0].slash = 3;
  assert.throws(() => extractImageSuggestions(result, broken), /已有英语划线标记格式无效/);
});

test('识别后歌词或原有标记发生变化时跳过该行', () => {
  const lines = makeLines();
  const suggestions = extractImageSuggestions(result, lines);
  lines[0].enMarks[0].hl = 'b';
  lines[1].text = 'Changed!';
  const { patches, stale } = imageMarkPatches(lines, suggestions);
  assert.equal(stale, 2);
  assert.deepEqual(patches, []);
});

test('兼容保存过的手动分词，并合并重复图片片段中的不同建议', () => {
  const lines = [{ id: 'a', text: 'Walk to me!', enWords: [
    { t: 'Walk' }, { t: ' ', p: 1 }, { t: 'to' }, { t: ' ', p: 1 },
    { t: 'me' }, { t: '!', p: 1 },
  ] }];
  const data = { lines: [
    { text: 'Walk to me!', marks: [{ word_index: 1, word: 'to', slash: [0], link_to_next: false }] },
    { text: 'Walk to me!', marks: [{ word_index: 1, word: 'to', slash: [1], link_to_next: true, next_word: 'me' }] },
    { text: 'Walk to me!', marks: [{ word_index: 1, word: 'to', slash: [0], link_to_next: false }] },
  ] };
  const suggestions = extractImageSuggestions(data, lines);
  assert.equal(suggestions.length, 2);
  assert.deepEqual(imageMarkPatches(lines, suggestions).patches[0].enMarks, {
    2: { slash: [0, 1], link: true },
  });
});
