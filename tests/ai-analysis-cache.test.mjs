import { beforeEach, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { api } from '../public/js/api.js';
import { getWordAnalysis, requestWordMeaning } from '../public/js/ai-client.js';
import { cachedWordAnalysis } from '../public/js/ai-word-core.js';

const storage = new Map();
let writeError = false;
globalThis.localStorage = {
  getItem: key => storage.get(key) || null,
  setItem: (key, value) => {
    if (writeError) throw new Error('storage full');
    storage.set(key, value);
  },
};
const cfg = { baseUrl: 'https://ai-test.invalid', model: 'test-model', apiKey: 'test-only-key' };
const originalFetch = globalThis.fetch;
let calls = 0;
let result;
beforeEach(() => {
  storage.clear();
  writeError = false;
  calls = 0;
  result = { pos: '名词', meaning: '风；流动的空气', tip: '联系风的声音记忆', usages: [{ jp: '風が吹く', kana: 'かぜがふく', zh: '风吹拂' }] };
  globalThis.fetch = async () => {
    calls++;
    return { ok: true, text: async () => JSON.stringify({ choices: [{ message: { content: JSON.stringify(result) } }] }) };
  };
});
after(() => { globalThis.fetch = originalFetch; });

test('并发分析只请求一次，完整结果持久化且新模块实例无需 Key 即可复用', async () => {
  const entry = { t: '風', k: 'かぜ', r: 'kaze' };
  const [a, b] = await Promise.all([getWordAnalysis(cfg, entry), getWordAnalysis(cfg, { ...entry, k: 'カゼ' })]);
  assert.deepEqual(a, b);
  assert.equal(calls, 1);
  const note = (await api.settings()).vocabNotes['風'];
  assert.deepEqual(cachedWordAnalysis({ ...entry, analysis: note.analysis }), a);
  assert.equal(note.meaning, '风；流动的空气');
  assert.equal(note.source, 'ai');
  assert.equal(JSON.stringify(note).includes(cfg.apiKey), false);
  const reloaded = await import('../public/js/ai-client.js?cache-reload');
  assert.deepEqual(await reloaded.getWordAnalysis({}, entry), a);
  assert.equal(await requestWordMeaning({}, entry), note.meaning);
  assert.equal(calls, 1);
});

test('换读音或主动刷新才重新请求，旧版本缓存不复用', async () => {
  const entry = { t: '生', k: 'せい' };
  await getWordAnalysis(cfg, entry);
  await getWordAnalysis(cfg, entry);
  assert.equal(calls, 1);
  await getWordAnalysis(cfg, entry, { refresh: true });
  assert.equal(calls, 2);
  await getWordAnalysis(cfg, { ...entry, k: 'なま' });
  assert.equal(calls, 3);
  const settings = await api.settings();
  settings.vocabNotes['生'].analysis.version = 0;
  await api.saveSettings({ vocabNotes: settings.vocabNotes });
  await getWordAnalysis(cfg, { ...entry, k: 'なま' });
  assert.equal(calls, 4);
});

test('无效结果不缓存，完整讲解不能覆盖手写释义或复活已移除的词', async () => {
  const entry = { t: '声', k: 'こえ' };
  result = {};
  await assert.rejects(getWordAnalysis(cfg, entry), /没有给出/);
  assert.equal((await api.settings()).vocabNotes['声'], undefined);
  result = { meaning: '声音', tip: '听到的声音' };
  await api.saveVocabNotes([{ surface: '声', kana: 'こえ', meaning: '我的解释', source: 'user', excluded: true }]);
  await getWordAnalysis(cfg, entry);
  const note = (await api.settings()).vocabNotes['声'];
  assert.equal(note.meaning, '我的解释');
  assert.equal(note.source, 'user');
  assert.equal(note.excluded, true);
  assert.ok(note.analysis);
});

test('保存失败明确报错，重试只写入已有生成结果而不重复消耗 Token', async () => {
  const entry = { t: '空', k: 'そら' };
  writeError = true;
  await assert.rejects(getWordAnalysis(cfg, entry), /storage full/);
  assert.equal(calls, 1);
  writeError = false;
  const data = await getWordAnalysis({}, entry);
  assert.equal(calls, 1);
  assert.deepEqual((await api.settings()).vocabNotes['空'].analysis.data, data);
});

test('AI 可替换机翻并持久化；迟到结果不能覆盖手动或已有 AI 释义', async () => {
  await api.saveVocabNotes([{ surface: '風', meaning: '机器结果', source: 'auto' }]);
  await getWordAnalysis(cfg, { t: '風', k: 'かぜ', meaning: '机器结果', meaningSource: 'auto' });
  let note = (await api.settings()).vocabNotes['風'];
  assert.equal(note.meaning, '风；流动的空气');
  assert.equal(note.source, 'ai');
  await api.saveVocabNotes([{ surface: '風', meaning: '迟到的机翻', source: 'auto' }]);
  await api.saveVocabNotes([{ surface: '風', meaning: '迟到的 AI', source: 'ai' }]);
  note = (await api.settings()).vocabNotes['風'];
  assert.equal(note.meaning, '风；流动的空气');
  await api.saveVocabNotes([{ surface: '風', meaning: '我的解释', source: 'user' }]);
  await api.saveVocabNotes([{ surface: '風', meaning: '迟到的 AI', source: 'ai' }]);
  await api.saveVocabNotes([{ surface: '風', meaning: '迟到的机翻', source: 'auto' }]);
  note = (await api.settings()).vocabNotes['風'];
  assert.equal(note.meaning, '我的解释');
  assert.equal(note.source, 'user');
});
