// 多行选区纯逻辑单元测试（public/js/selection.js）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { selection } from '../public/js/selection.js';

const reset = () => { selection.setActive(false); selection.clear(); };

test('toggle 切换选中态并通知', () => {
  reset();
  const seen = [];
  const off = selection.onChange((ids) => seen.push([...ids]));
  assert.equal(selection.toggle('a'), true);
  assert.equal(selection.has('a'), true);
  assert.equal(selection.toggle('a'), false);
  assert.equal(selection.has('a'), false);
  assert.deepEqual(seen, [['a'], []]);
  off();
});

test('addRange 区间选择与顺序无关（正序 / 倒序结果一致）', () => {
  reset();
  const all = ['l1', 'l2', 'l3', 'l4', 'l5'];
  selection.addRange('l2', 'l4', all);
  assert.deepEqual(selection.get().sort(), ['l2', 'l3', 'l4']);
  selection.clear();
  selection.addRange('l4', 'l2', all); // 倒序
  assert.deepEqual(selection.get().sort(), ['l2', 'l3', 'l4']);
  reset();
});

test('addRange 越界 / 未知 id 不炸', () => {
  reset();
  selection.addRange('x', 'y', ['a', 'b']); // indexOf 均 -1
  assert.equal(selection.size(), 0);
  reset();
});

test('get 保持点击顺序；clear 清空并通知', () => {
  reset();
  ['c', 'a', 'b'].forEach((id) => selection.toggle(id));
  assert.deepEqual(selection.get(), ['c', 'a', 'b']);
  selection.clear();
  assert.equal(selection.size(), 0);
  reset();
});

test('setActive(false) 同时清空选区；模式开关通知', () => {
  reset();
  selection.toggle('a');
  const modes = [];
  const off = selection.onMode((on) => modes.push(on));
  assert.equal(selection.isActive(), false);
  selection.setActive(true);
  assert.equal(selection.isActive(), true);
  selection.toggle('b');
  assert.equal(selection.size(), 2);
  selection.setActive(false);
  assert.equal(selection.isActive(), false);
  assert.equal(selection.size(), 0); // 关模式时清空
  assert.deepEqual(modes, [true, false]);
  off();
  reset();
});
