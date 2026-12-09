// 练习卡片抽题权重测试（quiz-core.js 纯函数）
import test from 'node:test';
import assert from 'node:assert/strict';
import { weightFor, pickIndex, createDeck, MAX_WEIGHT } from '../public/js/quiz-core.js';

function lcg(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

test('weightFor 与频率正相关且有上限', () => {
  assert.ok(weightFor(100) > weightFor(10));
  assert.ok(weightFor(10) > weightFor(1));
  assert.equal(weightFor(0), weightFor(1));
  assert.equal(weightFor(1e9), MAX_WEIGHT);
  assert.ok(weightFor(100) <= MAX_WEIGHT * 1.0001);
});

test('pickIndex 单元素池子总是返回 0', () => {
  assert.equal(pickIndex([{ count: 3 }], () => 0.99), 0);
  assert.equal(pickIndex([], () => 0.5), -1);
});

test('pickIndex 按权重分布（固定随机源确定性断言）', () => {
  const pool = [{ count: 100 }, { count: 1 }];
  // rng=0 → 落在第一项，rng≈1 → 落在最后一项
  assert.equal(pickIndex(pool, () => 0), 0);
  assert.equal(pickIndex(pool, () => 0.999999), 1);
  // 分界点 = w0 / (w0 + w1)
  const cut = weightFor(100) / (weightFor(100) + weightFor(1));
  assert.equal(pickIndex(pool, () => cut - 1e-9), 0);
  assert.equal(pickIndex(pool, () => cut + 1e-9), 1);
});

test('createDeck 高频词在整轮统计中更常先被抽出', () => {
  const entries = [
    { t: '高频', count: 60 },
    { t: '中频', count: 9 },
    { t: '低频', count: 1 },
  ];
  const rng = lcg(20240601);
  const firsts = { 高频: 0, 中频: 0, 低频: 0 };
  for (let i = 0; i < 400; i++) {
    const deck = createDeck(entries, { rng });
    firsts[deck.next().t] += 1;
  }
  assert.ok(firsts['高频'] > firsts['中频'], JSON.stringify(firsts));
  assert.ok(firsts['中频'] > firsts['低频'], JSON.stringify(firsts));
  assert.ok(firsts['高频'] < 400, '高频不应垄断到 100%');
});

test('createDeck 一轮内抽完 total 次后自动结束，重置后继续', () => {
  const deck = createDeck([{ t: 'a', count: 1 }, { t: 'b', count: 50 }], { rng: lcg(7) });
  assert.equal(deck.total, 2);
  assert.equal(deck.remaining, 2);
  assert.ok(deck.next());
  assert.equal(deck.remaining, 1);
  assert.ok(deck.next());
  assert.equal(deck.remaining, 0);
  assert.equal(deck.next(), null);
  deck.reset();
  assert.equal(deck.remaining, 2);
  assert.ok(deck.next());
});

test('createDeck 跨轮统计：高频词出现次数显著多于低频词', () => {
  const entries = [
    { t: '高频', count: 64 },
    { t: '中频', count: 9 },
    { t: '低频', count: 1 },
  ];
  const rng = lcg(20240602);
  const seen = { 高频: 0, 中频: 0, 低频: 0 };
  const deck = createDeck(entries, { rng });
  for (let i = 0; i < 300; i++) {
    let e = deck.next();
    if (!e) { deck.reset(); e = deck.next(); }
    seen[e.t] += 1;
  }
  assert.ok(seen['高频'] > seen['中频'], JSON.stringify(seen));
  assert.ok(seen['中频'] > seen['低频'], JSON.stringify(seen));
  assert.ok(seen['低频'] > 0, '低频词也要有机会出现');
  assert.ok(seen['高频'] < 300, '高频不应垄断到 100%');
});

test('createDeck 空词表安全', () => {
  const deck = createDeck([]);
  assert.equal(deck.total, 0);
  assert.equal(deck.next(), null);
});

test('createDeck 缺 count 时按最低权重参与', () => {
  const seq = [0.9, 0.1];
  let i = 0;
  const deck = createDeck([{ t: 'x' }, { t: 'y', count: 0 }], { rng: () => seq[i++] ?? 0.5 });
  assert.equal(deck.next().t, 'y');
  assert.equal(deck.next().t, 'x');
});