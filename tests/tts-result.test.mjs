import { test } from 'node:test';
import assert from 'node:assert/strict';
import { state } from '../public/js/state.js';
import { speak, stopSpeech } from '../public/js/tts.js';

state.settings.voice = 'browser-ja';
globalThis.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
globalThis.window = { speechSynthesis: null };
globalThis.speechSynthesis = {
  getVoices: () => [],
  cancel() {},
  speak(utterance) { queueMicrotask(() => utterance.onend()); },
};
window.speechSynthesis = speechSynthesis;

test('单词朗读成功返回 true，失败和取消返回 false 以免误记学习记录', async () => {
  assert.equal(await speak('君', { onStatus() {} }), true);
  const errors = [];
  speechSynthesis.speak = utterance => queueMicrotask(() => utterance.onerror());
  assert.equal(await speak('声', { onStatus: (message, error) => { if (error) errors.push(message); } }), false);
  assert.match(errors[0], /朗读失败/);
  speechSynthesis.speak = utterance => queueMicrotask(() => { stopSpeech(); utterance.onend(); });
  assert.equal(await speak('風', { onStatus() {} }), false);
  assert.equal(await speak(''), false);
});
