import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildReviewInput, validateSuggestions, applySuggestions, parseAiJson, chatEndpoint, normalizeRomaji,
} from '../public/js/ai-review.js';

const lines = () => [
  { id: 'a', text: '今日は雨', words: [{ t: '今日', k: 'こんにち', r: 'konnichi' }, { t: 'は', k: 'は', r: 'ha' }, { t: '雨', k: 'あめ', r: 'ame' }] },
  { id: 'b', text: '今日は雨', words: [{ t: '今日', k: 'こんにち', r: 'konnichi' }, { t: 'は', k: 'は', r: 'ha' }, { t: '雨', k: 'あめ', r: 'ame' }] },
  { id: 'c', text: '明日、晴れ', wordsEdited: true, words: [{ t: '明日', k: 'あす', r: 'asu' }, { t: '、', p: 1 }, { t: '晴れ', k: 'はれ', r: 'hare' }] },
  { id: 'd', text: 'Hello', words: [{ t: 'Hello', k: '', r: 'hello' }] },
];

test('相同原文只发送一次，跳过手动编辑与无日文的行', () => {
  const { batches, groups } = buildReviewInput(lines());
  assert.equal(batches.length, 1);
  assert.deepEqual(batches[0].lines.map(l => l.text), ['今日は雨']);
  assert.deepEqual(groups.get(0), ['a', 'b']);
  assert.deepEqual(batches[0].lines[0].tokens.map(t => t.word), [0, 1, 2]);
});

test('只接受指向真实词、读音为假名且确有修改的建议', () => {
  const { batches } = buildReviewInput(lines());
  const sugs = validateSuggestions({
    suggestions: [
      { line: 0, word: 0, reading: 'キョウ', confidence: 0.9, reason: '歌词语境' },
      { line: 0, word: 0, reading: 'きょ', confidence: 0.9 }, // 重复
      { line: 0, word: 1, reading: 'わ', romaji: 'wa', confidence: 0.8 }, // 无汉字：只改罗马音
      { line: 0, word: 2, reading: 'あめ', confidence: 0.9 }, // 无变化
      { line: 0, word: 2, reading: 'rain', confidence: 0.9 },
      { line: 0, word: 9, reading: 'あ', confidence: 0.9 },
      { line: 5, word: 0, reading: 'あ', confidence: 0.9 },
      { line: 0, word: 2, reading: 'う', confidence: 0.3 },
    ],
  }, batches[0]);
  assert.deepEqual(sugs.map(s => [s.word, s.newK, s.newR]), [[0, 'きょう', 'kyou'], [1, 'は', 'wa']]);
});

test('应用建议会同步到相同原文的行，并跳过之后被改动的行', () => {
  const ls = lines();
  const { batches, groups } = buildReviewInput(ls);
  const sugs = validateSuggestions({ suggestions: [
    { line: 0, word: 0, reading: 'きょう', confidence: 0.9 },
    { line: 0, word: 1, romaji: 'wa', confidence: 0.9 },
  ] }, batches[0]);
  ls[1].words[0].k = 'けふ';
  const patches = applySuggestions(ls, groups, sugs);
  assert.equal(patches.length, 2);
  assert.deepEqual(patches[0], {
    id: 'a', wordsEdited: true,
    words: [{ t: '今日', k: 'きょう', r: 'kyou' }, { t: 'は', k: 'は', r: 'wa' }, { t: '雨', k: 'あめ', r: 'ame' }],
  });
  assert.deepEqual(patches[1].words.map(w => w.r), ['konnichi', 'wa', 'ame']);
  assert.equal(ls[0].words[0].k, 'こんにち');
});

test('读音须覆盖整个词面，罗马音须与读音一致', () => {
  const batch = { lines: [{ line: 0, text: '明日も晴れ', tokens: [
    { word: 0, t: '明日も', k: 'あしたも', r: 'ashita mo' },
    { word: 1, t: '晴れ', k: 'はれ', r: 'hare' },
  ] }] };
  const sugs = validateSuggestions({ suggestions: [
    { line: 0, word: 0, reading: 'あす', confidence: 0.9 }, // 丢了「も」
    { line: 0, word: 1, reading: 'はれ', romaji: 'kumori', confidence: 0.9 }, // 罗马音与读音不符
    { line: 0, word: 0, reading: 'あすも', romaji: 'asu mo', confidence: 0.9 },
  ] }, batch);
  assert.deepEqual(sugs.map(s => [s.word, s.newK, s.newR]), [[0, 'あすも', 'asu mo']]);
  const fallback = validateSuggestions({ suggestions: [
    { line: 0, word: 0, reading: 'あすも', romaji: 'kyou', confidence: 0.9 },
  ] }, batch);
  assert.deepEqual(fallback.map(s => s.newR), ['asumo']);
});

test('解析带代码块的 JSON 与接口地址校验', () => {
  assert.deepEqual(parseAiJson('好的：\n```json\n{"suggestions":[]}\n```'), { suggestions: [] });
  assert.throws(() => parseAiJson('no json'));
  assert.equal(chatEndpoint('https://api.deepseek.com/'), 'https://api.deepseek.com/chat/completions');
  assert.equal(chatEndpoint('https://x.test/v1/chat/completions'), 'https://x.test/v1/chat/completions');
  assert.equal(chatEndpoint('http://localhost:11434/v1'), 'http://localhost:11434/v1/chat/completions');
  assert.throws(() => chatEndpoint('http://api.example.com'));
  assert.equal(normalizeRomaji(' Kyō '), 'kyou');
  assert.equal(normalizeRomaji('きょう'), '');
});
