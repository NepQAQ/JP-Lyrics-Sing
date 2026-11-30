// 简体字歌词修复（v1.13 上游采纳）：normalizeKanji 等长映射 + hasUnreadWords 重分析判定
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeKanji, KANJI_NORMALIZE_KEYS } from '../public/js/kanji-normalize.js';
import { hasUnreadWords, wordsMatchText } from '../public/js/analyzer.js';

test('normalizeKanji：歌词里的简体字换成日本汉字', () => {
  assert.equal(normalizeKanji('见つめたいんだ梦を'), '見つめたいんだ夢を');
  assert.equal(normalizeKanji('运命なんて'), '運命なんて');
  assert.equal(normalizeKanji('时间が'), '時間が');
});

test('normalizeKanji：逐字等长，替换后长度不变', () => {
  const src = '见つめたいんだ梦を 変わらない运命';
  const out = normalizeKanji(src);
  assert.equal(out.length, src.length);
  // 等长保证 analyzer 的词面回贴（text.slice 按偏移）不会错位
  for (let i = 0; i < src.length; i++) {
    if (!KANJI_NORMALIZE_KEYS.includes(src[i])) assert.equal(out[i], src[i]);
  }
});

test('normalizeKanji：没有可替换字时原样返回同一个字符串', () => {
  const s = 'ふたりのまち';
  assert.equal(normalizeKanji(s), s);
  assert.equal(normalizeKanji(s), s); // 幂等
  const en = 'I woke up to the fire';
  assert.equal(normalizeKanji(en), en);
  assert.equal(normalizeKanji(''), '');
  assert.equal(normalizeKanji(null), '');
});

test('normalizeKanji：假名 / 英文 / 标点 / 简体本身即日本新字体的字不动', () => {
  assert.equal(normalizeKanji('体国恋気会'), '体国恋気会'); // 这些不在表里
  assert.equal(normalizeKanji('ハローHELLO！'), 'ハローHELLO！');
});

test('hasUnreadWords：旧版本分析出的「罗马音是汉字」的无读音词 → true', () => {
  // 旧 bug 现场见 tsumetainda 梦 o：无读音词的 r 直接是词面（含汉字）
  assert.equal(hasUnreadWords([
    { t: '见', k: '', r: '见' },
    { t: 'つめたいんだ', k: 'つめたいんだ', r: 'tsumetainda' },
  ]), true);
});

test('hasUnreadWords：正常词 / 标点词 / 空数据 → false', () => {
  assert.equal(hasUnreadWords([
    { t: '見', k: 'み', r: 'mi' },
    { t: ' ', p: 1 },
    { t: '，', p: 1, r: '，' }, // 标点词 r 含字符但有 p 标志，忽略
  ]), false);
  assert.equal(hasUnreadWords([]), false);
  assert.equal(hasUnreadWords(null), false);
  assert.equal(hasUnreadWords(undefined), false);
  // 英语词 / 韩语罗马字行同样不受影响
  assert.equal(hasUnreadWords([{ t: 'fire', r: '/faɪər/' }, { t: ' ', p: 1 }]), false);
});

test('wordsMatchText 语义不变（词面仍与原文逐字一致）', () => {
  const words = [{ t: '见' }, { t: 'つめたいんだ' }];
  assert.equal(wordsMatchText(words, '见つめたいんだ'), true);
  assert.equal(wordsMatchText(words, '見つめたいんだ'), false); // 词面保留原文（简体字）
});
