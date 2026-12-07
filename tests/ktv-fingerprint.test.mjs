import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchAudio, SAMPLE_RATE } from '../public/js/ktv-fingerprint.js';

function track(seconds, seed = 17) {
  const out = new Float32Array(seconds * SAMPLE_RATE);
  let state = seed;
  const random = () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296);
  const notes = Array.from({ length: Math.ceil(seconds * 4) + 1 }, () =>
    Array.from({ length: 4 }, () => 180 + Math.floor(random() * 90) * 7));
  for (let i = 0; i < out.length; i++) {
    const t = i / SAMPLE_RATE;
    const segment = Math.floor(t * 4);
    for (const f of notes[segment]) out[i] += 0.12 * Math.sin(2 * Math.PI * f * t);
  }
  return out;
}

test('定位有环境噪声的录音片段，返回片段起点', () => {
  const reference = track(24);
  const start = 7.31;
  const sample = reference.slice(Math.round(start * SAMPLE_RATE), Math.round((start + 8) * SAMPLE_RATE));
  let noise = 73;
  for (let i = 0; i < sample.length; i++) {
    noise = (Math.imul(noise, 1664525) + 1013904223) >>> 0;
    sample[i] = sample[i] * 0.7 + (noise / 4294967296 - 0.5) * 0.08;
  }
  const result = matchAudio(reference, sample);
  assert.ok(result);
  assert.ok(Math.abs(result.startSeconds - start) < 0.12, JSON.stringify(result));
});

test('不相关音频与静音不产生匹配', () => {
  const reference = track(20);
  assert.equal(matchAudio(reference, track(8, 41)), null);
  assert.equal(matchAudio(reference, new Float32Array(8 * SAMPLE_RATE)), null);
});

test('相同片段在多个位置时拒绝不确定的匹配', () => {
  const clip = track(8);
  const reference = new Float32Array(25 * SAMPLE_RATE);
  reference.set(clip, 2 * SAMPLE_RATE);
  reference.set(clip, 14 * SAMPLE_RATE);
  assert.equal(matchAudio(reference, clip), null);
});
