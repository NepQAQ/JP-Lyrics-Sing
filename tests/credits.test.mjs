import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isCreditLine, filterCreditLines } from '../public/js/credits.js';

test('中文制作信息行命中', () => {
  for (const s of [
    '作词: 米津玄師',
    '[00:00.00]作曲 : 米津玄師',
    '編曲：X',
    '词：X',
    '曲：X',
    '作詞：A/B',
    '作词',
    '[00:00.00]作曲',
    '作词 by 米津玄師',
        '作词/作曲：X',
        '[00:00.00] 作詞 / 作曲 : Y',
        '作词、作曲：X',
        'Lyrics & Music: X',
        'OP/SP: X',
  ]) assert.equal(isCreditLine(s), true, s);
});

test('英文制作信息行命中', () => {
  for (const s of [
    'Lyrics by X',
    'Music: X',
    'Lyrics: X',
    'Composed by X',
    'Arranged by X',
    'Producer: X',
    'Mixed by X',
    'Mastered by X',
    'Written by X',
  ]) assert.equal(isCreditLine(s), true, s);
});

test('普通歌词行不命中（避免误删）', () => {
  for (const s of [
    '君が作詞した歌を歌う',
    '作曲を続ける日々',
    '[00:10.00]風に触った中で',
    '[00:12.00]君の声',
    '作詞家になりたい',
    'この曲が好き',
    'Lyrics are flowing in the wind',
    'I wrote the music for you',
    '',
    '[00:10.00]',
  ]) assert.equal(isCreditLine(s), false, s);
});

test('超长行与含日语句读符号的行视为歌词', () => {
  assert.equal(isCreditLine('作词：' + 'あ'.repeat(60)), false);
  assert.equal(isCreditLine('作曲：君が、僕が'), false);
});

test('filterCreditLines 保留时间戳与未命中行、计数正确', () => {
  const src = [
    '[00:00.00]作词: 米津玄師',
    '[00:00.00]作曲 : 米津玄師',
    '[00:01.00]風に触った中で',
    '[00:02.00]君の声',
    '編曲：X',
  ].join('\n');
  const res = filterCreditLines(src);
  assert.equal(res.removed, 3);
  assert.equal(res.text, '[00:01.00]風に触った中で\n[00:02.00]君の声');
});

test('filterCreditLines 压缩连续空行并去掉首尾空行', () => {
  const src = '\n\n[00:00.00]作词: X\n\n\n[00:01.00]あ\n\n';
  const res = filterCreditLines(src);
  assert.equal(res.removed, 1);
  assert.equal(res.text, '[00:01.00]あ');
});

test('没有制作信息时原样返回', () => {
  const src = '[00:01.00]あ\n\n[00:02.00]い';
  assert.deepEqual(filterCreditLines(src), { text: src, removed: 0 });
});