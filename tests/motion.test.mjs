// 动效总开关（设置项 motion）纯逻辑单测。
// 规则：设置关掉或系统 reduced-motion 时，动效一律退化为瞬时（等待 0ms、不挂动画）。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  MOTION_OFF_CLASS,
  FLIP_MS,
  prefersReducedMotion,
  motionEnabled,
  motionDelay,
  applyMotionClass,
} from '../public/js/motion.js';

test('动效默认开启，设置关掉或系统减弱时为关', () => {
  assert.equal(motionEnabled(), true);
  assert.equal(motionEnabled({ setting: true, reduce: false }), true);
  assert.equal(motionEnabled({ setting: false }), false);
  assert.equal(motionEnabled({ reduce: true }), false);
  assert.equal(motionEnabled({ setting: false, reduce: true }), false);
});

test('动效时长在关闭时归零，开启时保留并夹掉非法值', () => {
  assert.equal(motionDelay(FLIP_MS), FLIP_MS);
  assert.equal(motionDelay(FLIP_MS, { setting: false }), 0);
  assert.equal(motionDelay(FLIP_MS, { reduce: true }), 0);
  assert.equal(motionDelay(-5), 0);
  assert.equal(motionDelay(undefined), 0);
  assert.equal(motionDelay('240'), 240);
});

test('prefersReducedMotion 读系统媒体查询并对异常兜底', () => {
  const yes = () => ({ matches: true });
  const no = () => ({ matches: false });
  const boom = () => { throw new Error('unsupported'); };
  assert.equal(prefersReducedMotion(yes), true);
  assert.equal(prefersReducedMotion(no), false);
  assert.equal(prefersReducedMotion(boom), false);
  assert.equal(prefersReducedMotion(null), false);
});

test('applyMotionClass 按设置同步 .motion-off，返回动效状态', () => {
  const classes = new Set();
  const root = {
    classList: {
      toggle(name, on) { if (on) classes.add(name); else classes.delete(name); },
      contains(name) { return classes.has(name); },
    },
  };
  assert.equal(applyMotionClass(root, false), false);
  assert.equal(classes.has(MOTION_OFF_CLASS), true);
  assert.equal(applyMotionClass(root, true), true);
  assert.equal(classes.has(MOTION_OFF_CLASS), false);
  // 老数据里没有 motion 字段（undefined）时按默认开启处理
  assert.equal(applyMotionClass(root, undefined), true);
  assert.equal(classes.has(MOTION_OFF_CLASS), false);
  // 无 DOM 环境不抛错
  assert.equal(applyMotionClass(null, false), false);
});