import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';

class Element {
  constructor() {
    this.listeners = {};
    this.attrs = {};
    this.children = [];
    this.classes = new Set();
    this.classList = {
      add: (...names) => names.forEach(name => this.classes.add(name)),
      remove: (...names) => names.forEach(name => this.classes.delete(name)),
      contains: name => this.classes.has(name),
      toggle: (name, value) => value ? this.classes.add(name) : this.classes.delete(name),
    };
  }
  addEventListener(type, fn) { this.listeners[type] = fn; }
  setAttribute(name, value) { this.attrs[name] = value; }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
}

const elements = new Map([
  '#pr-scope', '#pr-empty', '#pr-card', '#pr-front', '#pr-back', '#pr-status',
  '#pr-progress', '#pr-prev', '#pr-next', '#pr-restart', '#pr-voice',
].map(id => [id, new Element()]));
globalThis.Node = Element;
globalThis.document = {
  querySelector: selector => elements.get(selector) || null,
  createElement: () => new Element(),
  createTextNode: text => text,
  addEventListener() {},
};
let reduced = false;
globalThis.window = { matchMedia: () => ({ matches: reduced }) };

const { state } = await import('../public/js/state.js');
const { api } = await import('../public/js/api.js');
const { openPractice, initPractice } = await import('../public/js/practice.js');
api.vocab = async () => ({ entries: [
  { t: '例', k: 'れい', count: 10 },
  { t: '声', k: 'こえ', count: 5 },
  { t: '空', k: 'そら', count: 3 },
] });
initPractice();
const card = elements.get('#pr-card');
const progress = () => elements.get('#pr-progress').textContent;
const point = (x, y) => ({ screenX: x, screenY: y });
const begin = (x = 200, y = 200) => card.listeners.touchstart({ touches: [point(x, y)] });
const end = (x, y = 200) => card.listeners.touchend({ touches: [], changedTouches: [point(x, y)] });

beforeEach(async () => {
  state.settings.motion = false;
  state.song = { id: 'test-song' };
  reduced = false;
  await openPractice();
});

test('正面左滑下一题，背面左右滑同样切题并回正面', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  begin(); end(100);
  assert.match(progress(), /第 2 题/);
  t.mock.timers.tick(401);
  card.listeners.click();
  assert.equal(card.classList.contains('flipped'), true);
  begin(); end(100);
  assert.match(progress(), /第 3 题/);
  assert.equal(card.classList.contains('flipped'), false);
  t.mock.timers.tick(401);
  card.listeners.click();
  begin(); end(300);
  assert.match(progress(), /第 2 题/);
  assert.equal(card.classList.contains('flipped'), false);
});

test('纵滑、短滑、取消及多指触摸不切题', () => {
  begin(); end(210, 320);
  begin(); end(170);
  begin();
  card.listeners.touchcancel();
  end(100);
  begin();
  card.listeners.touchstart({ touches: [point(200, 200), point(220, 200)] });
  end(100);
  assert.match(progress(), /第 1 题/);
});

test('滑动后的合成点击不会误翻面，稍后点击仍可翻面', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  begin(); end(100);
  card.listeners.click();
  assert.equal(card.classList.contains('flipped'), false);
  t.mock.timers.tick(401);
  card.listeners.click();
  assert.equal(card.classList.contains('flipped'), true);
});

test('有动效时防止重入，系统减弱动效时即时切题', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  state.settings.motion = true;
  begin(); end(100);
  begin(); end(100);
  assert.match(progress(), /第 1 题/);
  t.mock.timers.tick(300);
  assert.match(progress(), /第 2 题/);
  t.mock.timers.tick(300);
  assert.equal(card.classList.contains('pr-slide-in-right'), false);
  reduced = true;
  begin(); end(100);
  assert.match(progress(), /第 3 题/);
});
