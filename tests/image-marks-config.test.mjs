import { test } from 'node:test';
import assert from 'node:assert/strict';

class Storage {
  constructor() { this.values = new Map(); }
  getItem(key) { return this.values.get(key) ?? null; }
  setItem(key, value) { this.values.set(key, String(value)); }
  removeItem(key) { this.values.delete(key); }
  clear() { this.values.clear(); }
}

class Element {
  constructor() {
    this.value = '';
    this.checked = false;
    this.classList = { toggle() {} };
    this.listeners = {};
  }
  addEventListener(type, fn) { this.listeners[type] = fn; }
  replaceChildren() {}
  showModal() {}
}

globalThis.localStorage = new Storage();
globalThis.sessionStorage = new Storage();
const elements = new Map();
globalThis.document = {
  querySelector(selector) {
    if (!elements.has(selector)) elements.set(selector, new Element());
    return elements.get(selector);
  },
};

const { state } = await import('../public/js/state.js');
const { openImageMarks, initImageMarks } = await import('../public/js/image-marks-ui.js');
state.song = { lines: [{ id: 'a', text: 'Example' }] };
state.settings.songLang = 'en';
initImageMarks();

test('默认带入 AI 校对的自定义接口、模型和会话密钥', () => {
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem('jls-ai-config', JSON.stringify({ baseUrl: 'https://vision.example', model: 'vision', remember: false }));
  sessionStorage.setItem('jls-ai-key', 'session-key');
  openImageMarks();
  assert.equal(document.querySelector('#im-base').value, 'https://vision.example');
  assert.equal(document.querySelector('#im-model').value, 'vision');
  assert.equal(document.querySelector('#im-key').value, 'session-key');
  assert.equal(document.querySelector('#im-remember').checked, false);
});

test('不将 AI 校对密钥带入已保存的不同接口', () => {
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem('jls-ai-config', JSON.stringify({ baseUrl: 'https://one.example', model: 'one', remember: true }));
  localStorage.setItem('jls-ai-key', 'shared-key');
  localStorage.setItem('jls-image-ai-config', JSON.stringify({ base: 'https://two.example', model: 'two', remember: false }));
  openImageMarks();
  assert.equal(document.querySelector('#im-base').value, 'https://two.example');
  assert.equal(document.querySelector('#im-key').value, '');
});

test('手动更换地址时清空已带入的密钥', () => {
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem('jls-ai-config', JSON.stringify({ baseUrl: 'https://one.example', model: 'one', remember: true }));
  localStorage.setItem('jls-ai-key', 'shared-key');
  openImageMarks();
  assert.equal(document.querySelector('#im-remember').checked, true);
  const base = document.querySelector('#im-base');
  base.value = 'https://two.example';
  base.listeners.input();
  assert.equal(document.querySelector('#im-key').value, '');
});
