// 多句（选区）播放区间 rangeForLines 纯逻辑单元测试（public/js/timing.js）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rangeForLines, segmentRange } from '../public/js/timing.js';
import { state } from '../public/js/state.js';

// 构造带时间轴的行（无逐字时间轴，走 sungEnd 估算）
const mk = (t) => ({ id: 'L' + t, time: t, text: 'テスト' });
const lines = [mk(10), mk(12), mk(14), mk(16), mk(18)];
state.settings.estimateSungEnd = true;

test('rangeForLines：首句 start 带提前量（< lineStart），末句 end 带 trim', () => {
  const { start, end } = rangeForLines(lines, 1, 3);
  const singleFirst = segmentRange(lines, 1);
  const singleLast = segmentRange(lines, 3);
  assert.equal(start, singleFirst.start);
  assert.equal(end, singleLast.end);
  assert.ok(start < lines[1].time, '首句起点应早于行开始（lead）');
  assert.ok(end <= lines[4].time, '末句终点不应越过下一句开始');
});

test('rangeForLines：单句等价于 segmentRange', () => {
  const r = rangeForLines(lines, 2, 2);
  const s = segmentRange(lines, 2);
  assert.equal(r.start, s.start);
  assert.equal(r.end, s.end);
});

test('rangeForLines：索引倒序自动交换', () => {
  const a = rangeForLines(lines, 3, 1);
  const b = rangeForLines(lines, 1, 3);
  assert.deepEqual(a, b);
});

test('rangeForLines：保证 end > start（防死循环）', () => {
  // 全部无时间轴的行：start/end 兜底仍应为正长度区间
  const untimed = [{ id: 'u1', text: 'x' }, { id: 'u2', text: 'y' }];
  const r = rangeForLines(untimed, 0, 1);
  assert.ok(r.end > r.start, `end(${r.end}) 应大于 start(${r.start})`);
});

test('rangeForLines：越界索引被夹紧；空数组兜底', () => {
  const r = rangeForLines(lines, -5, 99);
  assert.ok(r.start <= lines[0].time);
  assert.ok(r.end > r.start);
  const empty = rangeForLines([], 0, 1);
  assert.ok(empty.end > empty.start);
});
