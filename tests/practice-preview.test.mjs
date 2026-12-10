import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { api } from '../public/js/api.js';
import { state } from '../public/js/state.js';
import { player, playLinePreview, stopLinePreview } from '../public/js/player.js';

const mainAudio = { paused: true, ended: false, pause() { this.paused = true; } };
const button = { innerHTML: '', setAttribute() {} };
globalThis.document = {
  querySelector: s => s === '#audio' ? mainAudio : s === '#btn-play' ? button : null,
  body: { classList: { toggle() {} } },
};
let frames;
let instances;
globalThis.requestAnimationFrame = fn => { frames.push(fn); return frames.length; };
globalThis.cancelAnimationFrame = () => {};
globalThis.Audio = class {
  constructor(url) { this.url = url; this.listeners = {}; this.paused = true; instances.push(this); }
  addEventListener(name, fn) { this.listeners[name] = fn; }
  removeAttribute(name) { if (name === 'src') this.url = ''; }
  pause() { this.paused = true; }
  async play() { this.paused = false; }
};

const target = { id: 'target', timeline: 'synced', offset: 2, audio: { size: 2 }, lines: [
  { id: 'l1', time: 10, end: 12, text: '一' }, { id: 'l2', time: 14, end: 16, text: '二' },
] };
beforeEach(() => {
  stopLinePreview();
  frames = [];
  instances = [];
  state.song = { id: 'current' };
  state.appMode = 'practice';
  state.settings = { volume: 0.4 };
  player.mode = 'audio';
  player.hasAudio = true;
  player.rate = 1.25;
  mainAudio.paused = false;
  api.song = async () => target;
  api.audioUrl = async () => 'blob:test';
});

test('跨歌曲直接播放指定句，按时间轴和偏移截取并保持练习页面及当前歌曲', async () => {
  assert.equal(await playLinePreview('target', 'l1'), true);
  const a = instances[0];
  assert.equal(state.song.id, 'current');
  assert.equal(state.appMode, 'practice');
  assert.equal(mainAudio.paused, true);
  assert.equal(a.currentTime, 11.85);
  assert.equal(a.volume, 0.4);
  assert.equal(a.playbackRate, 1.25);
  a.currentTime = 14.19;
  frames.shift()();
  assert.equal(a.paused, false);
  a.currentTime = 14.2;
  frames.shift()();
  assert.equal(a.paused, true);
});

test('后台页面动画帧暂停时，音频时间更新也能结束片段', async () => {
  await playLinePreview('target', 'l1');
  const a = instances[0];
  a.currentTime = 14.2;
  a.listeners.timeupdate();
  assert.equal(a.paused, true);
});

test('缺少音频或歌词时明确报错，快速切换不会让过时请求播放', async () => {
  api.song = async () => ({ ...target, audio: null });
  await assert.rejects(playLinePreview('target', 'l1'), /没有音频/);
  api.song = async () => target;
  await assert.rejects(playLinePreview('target', 'missing'), /找不到这句/);
  let release;
  api.audioUrl = () => new Promise(resolve => { release = resolve; });
  const pending = playLinePreview('target', 'l1');
  await Promise.resolve();
  stopLinePreview();
  release('blob:test');
  assert.equal(await pending, false);
  assert.equal(instances.length, 0);
});
