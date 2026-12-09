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
  setAttribute(name, value) { this.attrs[name] = value; if (name === 'value') this.value = value; }
  get options() { return this.children; }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
}

const elements = new Map([
  '#pr-scope', '#pr-empty', '#pr-card', '#pr-front', '#pr-back', '#pr-status',
  '#pr-progress', '#pr-prev', '#pr-next', '#pr-restart', '#pr-voice',
  '#vb-scope', '#pr-review', '#pr-wrong', '#pr-known', '#pr-collect',
].map(id => [id, new Element()]));
const documentListeners = {};
globalThis.Node = Element;
globalThis.document = {
  querySelector: selector => elements.get(selector) || null,
  createElement: () => new Element(),
  createTextNode: text => text,
  addEventListener(type, fn) { documentListeners[type] = fn; },
};
let reduced = false;
globalThis.window = { matchMedia: () => ({ matches: reduced }) };

const { state } = await import('../public/js/state.js');
const { api } = await import('../public/js/api.js');
const { openPractice, initPractice } = await import('../public/js/practice.js');
let notes = {};
let saveError = null;
api.settings = async () => ({ vocabCollections: [], vocabNotes: notes });
api.saveVocabNotes = async items => {
  if (saveError) throw saveError;
  for (const { surface, ...patch } of items) notes[surface] = { ...notes[surface], ...patch };
};
api.vocab = async () => ({ entries: [
  { t: '例', k: 'れい', count: 10 },
  { t: '声', k: 'こえ', count: 5 },
  { t: '空', k: 'そら', count: 3 },
].map(e => ({ ...e, ...notes[e.t] })) });
initPractice();
const card = elements.get('#pr-card');
const progress = () => elements.get('#pr-progress').textContent;
const point = (x, y) => ({ screenX: x, screenY: y });
const begin = (x = 200, y = 200) => card.listeners.touchstart({ touches: [point(x, y)] });
const end = (x, y = 200) => card.listeners.touchend({ touches: [], changedTouches: [point(x, y)] });

beforeEach(async () => {
  state.settings.motion = false;
  state.song = { id: 'test-song' };
  state.appMode = 'practice';
  notes = {};
  saveError = null;
  reduced = false;
  await elements.get('#pr-scope').listeners.change({ target: { value: 'song' } });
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

test('桌面按钮和键盘箭头共用双向动画，快速连按不跳题', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  state.settings.motion = true;
  elements.get('#pr-next').listeners.click();
  assert.equal(card.classList.contains('pr-swipe-left'), true);
  documentListeners.keydown({ key: 'ArrowRight', preventDefault() {} });
  t.mock.timers.tick(300);
  assert.match(progress(), /第 2 题/);
  assert.equal(card.classList.contains('pr-slide-in-right'), true);
  t.mock.timers.tick(300);
  documentListeners.keydown({ key: 'ArrowLeft', preventDefault() {} });
  assert.equal(card.classList.contains('pr-swipe-right'), true);
  t.mock.timers.tick(300);
  assert.match(progress(), /第 1 题/);
  assert.equal(card.classList.contains('pr-slide-in-left'), true);
  t.mock.timers.tick(300);
});

test('切题动画中重抽或切换词表会取消旧回调', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  state.settings.motion = true;
  elements.get('#pr-next').listeners.click();
  elements.get('#pr-restart').listeners.click();
  t.mock.timers.tick(600);
  assert.match(progress(), /第 1 题/);
  assert.equal(card.classList.contains('pr-swipe-left'), false);
  elements.get('#pr-next').listeners.click();
  await elements.get('#pr-scope').listeners.change({ target: { value: 'starred' } });
  t.mock.timers.tick(600);
  assert.equal(card.hidden, true);
  assert.equal(progress(), '');
});

test('记不住加入错题范围，掌握后移出且空卡片正确隐藏', async () => {
  await elements.get('#pr-wrong').listeners.click();
  assert.equal(Object.values(notes).filter(n => n.mistake).length, 1);
  assert.equal(elements.get('#pr-known').disabled, false);
  await elements.get('#pr-scope').listeners.change({ target: { value: 'mistakes' } });
  assert.equal(card.hidden, false);
  await elements.get('#pr-known').listeners.click();
  assert.equal(Object.values(notes).some(n => n.mistake), false);
  assert.equal(card.hidden, true);
  assert.equal(elements.get('#pr-review').hidden, true);
});

test('错题保存失败不伪造成功状态', async () => {
  saveError = new Error('storage full');
  await elements.get('#pr-wrong').listeners.click();
  assert.deepEqual(notes, {});
  assert.equal(elements.get('#pr-known').disabled, true);
  assert.equal(elements.get('#pr-wrong').disabled, false);
});

test('快速切换词表时忽略先前较慢的读取结果', async t => {
  const original = api.vocab;
  t.after(() => { api.vocab = original; });
  let release;
  api.vocab = sid => sid === 'test-song' ? new Promise(resolve => { release = resolve; }) : original(sid);
  const pending = elements.get('#pr-scope').listeners.change({ target: { value: 'song' } });
  await elements.get('#pr-scope').listeners.change({ target: { value: 'starred' } });
  release(await original());
  await pending;
  assert.equal(card.hidden, true);
  assert.equal(progress(), '');
});

test('M 快捷键加入错题，输入框和长按重复事件不会误标', async () => {
  documentListeners.keydown({ key: 'm', target: { tagName: 'INPUT' }, preventDefault() {} });
  documentListeners.keydown({ key: 'm', repeat: true, preventDefault() {} });
  assert.deepEqual(notes, {});
  documentListeners.keydown({ key: 'M', preventDefault() {} });
  await Promise.resolve();
  assert.equal(Object.values(notes).filter(n => n.mistake).length, 1);
});
