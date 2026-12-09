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
  '#pr-remove',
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
const { bus } = await import('../public/js/util.js');
const { openPractice, initPractice } = await import('../public/js/practice.js');
let notes = {};
let saveError = null;
api.settings = async () => ({ vocabCollections: [], vocabNotes: notes });
api.saveVocabNotes = async items => {
  if (saveError) throw saveError;
  for (const { surface, ...patch } of items) notes[surface] = { ...notes[surface], ...patch };
};
api.markVocabStudied = async entry => {
  if (saveError) throw saveError;
  if (!notes[entry.t]?.excluded) notes[entry.t] = { ...notes[entry.t], studiedAt: 1 };
  return { studiedAt: notes[entry.t]?.studiedAt || 0 };
};
globalThis.confirm = () => true;
api.vocab = async () => ({ entries: [
  { t: '例', k: 'れい', count: 10 },
  { t: '声', k: 'こえ', count: 5 },
  { t: '空', k: 'そら', count: 3 },
].map(e => ({ ...e, ...notes[e.t] })).filter(e => !e.excluded) });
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
  globalThis.confirm = () => true;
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
  const before = structuredClone(notes);
  saveError = new Error('storage full');
  await elements.get('#pr-wrong').listeners.click();
  assert.deepEqual(notes, before);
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
  const before = structuredClone(notes);
  documentListeners.keydown({ key: 'm', target: { tagName: 'INPUT' }, preventDefault() {} });
  documentListeners.keydown({ key: 'm', repeat: true, preventDefault() {} });
  assert.deepEqual(notes, before);
  documentListeners.keydown({ key: 'M', preventDefault() {} });
  await Promise.resolve();
  assert.equal(Object.values(notes).filter(n => n.mistake).length, 1);
});

test('已展示的练习词自动进入学过范围，取消移除不会更改数据', async () => {
  assert.ok(Object.values(notes).some(n => n.studiedAt));
  await elements.get('#pr-scope').listeners.change({ target: { value: 'studied' } });
  assert.equal(card.hidden, false);
  const before = structuredClone(notes);
  globalThis.confirm = () => false;
  await elements.get('#pr-remove').listeners.click();
  assert.deepEqual(notes, before);
});

test('卡片移除词语后重抽和重新打开都不再出现，失败则保留', async () => {
  saveError = new Error('storage full');
  await elements.get('#pr-remove').listeners.click();
  assert.equal(Object.values(notes).some(n => n.excluded), false);
  saveError = null;
  await elements.get('#pr-remove').listeners.click();
  const removed = Object.keys(notes).find(t => notes[t].excluded);
  assert.ok(removed);
  await openPractice();
  assert.equal((await api.vocab()).entries.some(e => e.t === removed), false);
});

test('AI 简短释义保存失败后不会在卡片内伪装成已保存', async t => {
  const original = { fetch: globalThis.fetch, localStorage: globalThis.localStorage, sessionStorage: globalThis.sessionStorage };
  t.after(() => Object.assign(globalThis, original));
  globalThis.localStorage = { getItem: () => null };
  globalThis.sessionStorage = { getItem: () => 'test-only-key' };
  globalThis.fetch = async () => ({ ok: true, text: async () => JSON.stringify({
    choices: [{ message: { content: JSON.stringify({ meaning: '测试释义' }) } }],
  }) });
  const findMeaningButton = node => {
    if (node?.textContent === 'AI 释义') return node;
    for (const child of node?.children || []) {
      const found = findMeaningButton(child);
      if (found) return found;
    }
    return null;
  };
  const button = findMeaningButton(elements.get('#pr-back'));
  assert.ok(button);
  saveError = new Error('storage full');
  await button.listeners.click({ stopPropagation() {} });
  assert.equal(button.disabled, false);
  card.listeners.click();
  card.listeners.click();
  assert.ok(findMeaningButton(elements.get('#pr-back')));
  assert.equal(Object.values(notes).some(n => n.meaning === '测试释义'), false);
});

test('点出处歌词再返回保留卡片、背面、上一题和抽题次数，同时刷新释义', async t => {
  const original = api.vocab;
  t.mock.method(api, 'vocab', async sid => ({
    entries: (await original(sid)).entries.map(e => ({
      ...e, examples: [{ songId: 'test-song', lineId: 'test-line', text: e.t }],
    })),
  }));
  t.after(bus.on('app:mode', mode => { state.appMode = mode; }));
  await elements.get('#pr-scope').listeners.change({ target: { value: 'song' } });
  const frontWord = () => elements.get('#pr-front').children.find(e => e.className === 'pr-word').innerHTML;
  const previous = frontWord();
  elements.get('#pr-next').listeners.click();
  card.listeners.click();
  const current = frontWord();
  const before = progress();
  elements.get('#pr-back').children.find(e => e.className === 'pr-exs')
    .children[0].listeners.click({ stopPropagation() {} });
  assert.equal(state.appMode, 'lyrics');
  for (const note of Object.values(notes)) note.meaning = '更新后的释义';
  state.appMode = 'practice';
  await openPractice();
  assert.equal(frontWord(), current);
  assert.equal(progress(), before);
  assert.equal(card.classList.contains('flipped'), true);
  assert.equal(elements.get('#pr-prev').disabled, false);
  assert.equal(elements.get('#pr-back').children.find(e => e.className === 'pr-mean').children[0].textContent, '更新后的释义');
  elements.get('#pr-prev').listeners.click();
  assert.equal(frontWord(), previous);
  assert.match(progress(), /第 1 题 · 本轮剩 1 \/ 3 次/);
  await openPractice();
  elements.get('#pr-next').listeners.click();
  assert.equal(frontWord(), current);
  assert.equal(progress(), before);
});

test('本歌范围换了歌曲会重新开始，全部范围跨歌曲返回仍保留进度', async () => {
  elements.get('#pr-next').listeners.click();
  state.song = { id: 'another-song' };
  await openPractice();
  assert.match(progress(), /第 1 题/);
  assert.equal(elements.get('#pr-prev').disabled, true);
  await elements.get('#pr-scope').listeners.change({ target: { value: 'all' } });
  elements.get('#pr-next').listeners.click();
  const before = progress();
  state.appMode = 'lyrics';
  state.song = { id: 'third-song' };
  state.appMode = 'practice';
  await openPractice();
  assert.equal(progress(), before);
  assert.equal(elements.get('#pr-prev').disabled, false);
});

test('离开后词表变化会重建题目，不恢复已移除的词，手动重抽仍清空历史', async () => {
  elements.get('#pr-next').listeners.click();
  state.appMode = 'vocab';
  for (const note of Object.values(notes)) note.excluded = true;
  state.appMode = 'practice';
  await openPractice();
  const entries = (await api.vocab()).entries;
  assert.equal(card.hidden, entries.length === 0);
  assert.equal(elements.get('#pr-prev').disabled, true);
  assert.ok(entries.every(e => !notes[e.t]?.excluded));
  notes = {};
  await openPractice();
  elements.get('#pr-next').listeners.click();
  elements.get('#pr-restart').listeners.click();
  assert.match(progress(), /第 1 题/);
  assert.equal(elements.get('#pr-prev').disabled, true);
});
