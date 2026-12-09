// 练习卡片抽题：按单词出现频率加权。
// 一轮内按频率加权抽题，抽过的词权重衰减（不直接移除），
// 一轮共抽 total 次后重置，因此高频词整体出现得更多。
// 纯函数 + 可注入随机源，便于 node --test 做确定性验证。

export const MAX_WEIGHT = 6;
export const DAMP = 0.35;

/** 频率 → 权重。开方 + 截断，避免最高频词垄断整轮。 */
export function weightFor(count) {
  const c = Math.max(1, Number(count) || 0);
  return Math.min(Math.sqrt(c), MAX_WEIGHT);
}

/** 默认权重：读 entry.count */
export function entryWeight(e) {
  return weightFor(Number(e?.count) || 0);
}

/** 按权重从池子里挑一个，返回下标；池子为空返回 -1 */
export function pickIndex(pool, rng = Math.random, weightFn = entryWeight) {
  if (!pool.length) return -1;
  const weights = pool.map((e, i) => Math.max(0.0001, Number(weightFn(e, i)) || 0));
  const total = weights.reduce((a, b) => a + b, 0);
  let r = rng() * total;
  for (let i = 0; i < pool.length; i++) {
    r -= weights[i];
    if (r < 0) return i;
  }
  return pool.length - 1;
}

/**
 * 牌堆：一轮抽 total 次（total = 词表长度），抽过的词权重乘以 DAMP。
 * next() 抽完本轮返回 null，需调用 reset() 开始新一轮（练习页会自动重置）。
 */
export function createDeck(entries, { rng = Math.random, weightFn = entryWeight } = {}) {
  const all = Array.isArray(entries) ? entries.slice() : [];
  const total = all.length;
  const uses = new Array(total).fill(0);
  let drawn = 0;
  const reset = () => {
    drawn = 0;
    uses.fill(0);
  };
  return {
    get total() { return total; },
    get remaining() { return Math.max(0, total - drawn); },
    get done() { return Math.min(drawn, total); },
    reset,
    /** 抽一张；本轮抽完返回 null */
    next() {
      if (!total || drawn >= total) return null;
      const i = pickIndex(all, rng, (e, idx) => weightFn(e, idx) * DAMP ** uses[idx]);
      if (i < 0) return null;
      uses[i] += 1;
      drawn += 1;
      return all[i];
    },
  };
}