import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { buildVocab, filterVocabScope } from '../public/js/vocab-core.js';

const storage = new Map();
globalThis.localStorage = {
  getItem: key => storage.get(key) || null,
  setItem: (key, value) => storage.set(key, value),
};
const { api } = await import('../public/js/api.js');
beforeEach(() => storage.clear());

test('新建词库持久化、名称去空格并拒绝空白/重复/过长名称', async () => {
  const first = await api.createVocabCollection('  N2  ');
  const second = await api.createVocabCollection('听力');
  assert.notEqual(first.id, second.id);
  assert.equal(first.name, 'N2');
  assert.deepEqual((await api.settings()).vocabCollections, [first, second]);
  await assert.rejects(api.createVocabCollection('n2'), /已存在/);
  await assert.rejects(api.createVocabCollection('  '), /1～50/);
  await assert.rejects(api.createVocabCollection('x'.repeat(51)), /1～50/);
});

test('词条可加入多词库，后续释义/收藏/错题更新互不丢字段', async () => {
  const a = await api.createVocabCollection('A');
  const b = await api.createVocabCollection('B');
  await api.saveVocabNotes([{ surface: '風', kana: 'かぜ', romaji: 'kaze', starred: true,
    collectionIds: [a.id, b.id, a.id] }]);
  await api.saveVocabNotes([{ surface: '風', mistake: true }]);
  await api.saveVocabNotes([{ surface: '風', meaning: '风', source: 'user' }]);
  const first = (await api.settings()).vocabNotes['風'];
  assert.deepEqual(first.collectionIds, [a.id, b.id]);
  assert.equal(first.kana, 'かぜ');
  assert.equal(first.romaji, 'kaze');
  assert.equal(first.mistakeCount, 1);
  assert.equal(first.mistake, true);
  assert.equal(first.meaning, '风');
  assert.equal(first.starred, true);
  await api.saveVocabNotes([{ surface: '風', mistake: true }]);
  await api.saveVocabNotes([{ surface: '風', mistake: false, starred: false, collectionIds: [] }]);
  const last = (await api.settings()).vocabNotes['風'];
  assert.equal(last.mistakeCount, 2);
  assert.equal(last.mistake, false);
  assert.deepEqual(last.collectionIds, []);
  assert.ok(last.updatedAt > first.updatedAt);
  assert.equal(last.meaning, '风');
  await assert.rejects(api.saveVocabNotes([{ surface: '風', collectionIds: 'bad' }]), /无效/);
  await assert.rejects(api.saveVocabNotes([{ surface: '風', collectionIds: ['missing'] }]), /不存在/);
});

test('旧收藏兼容，错题/自建词库筛选，保存词条不随源歌曲删除而丢失', () => {
  const notes = {
    '君': { kana: 'きみ', starred: true, meaning: '你' },
    '風': { kana: 'かぜ', romaji: 'kaze', mistake: true, mistakeCount: 2, collectionIds: ['a', 'b'] },
    '声': { kana: 'こえ', meaning: '声音' },
  };
  const entries = buildVocab([], notes, 3, { includeSaved: true });
  assert.deepEqual(filterVocabScope(entries, 'starred').map(e => e.t), ['君']);
  const mistakes = filterVocabScope(entries, 'mistakes');
  assert.equal(mistakes[0].t, '風');
  assert.equal(mistakes[0].r, 'kaze');
  assert.equal(mistakes[0].mistakeCount, 2);
  assert.deepEqual(filterVocabScope(entries, 'collection:a'), mistakes);
  assert.deepEqual(filterVocabScope(entries, 'collection:missing'), []);
  assert.equal(entries.length, 2);
  assert.deepEqual(buildVocab([], notes), []); // 当前歌曲范围不能混入其它歌曲的收藏
});

test('学习记录只保存一次，删除词跨歌隐藏且释义更新不会复活，可显式恢复', async () => {
  const word = { t: '風', k: 'かぜ', r: 'kaze' };
  const first = await api.markVocabStudied(word);
  const note = (await api.settings()).vocabNotes['風'];
  assert.ok(first.studiedAt > 0);
  assert.deepEqual(await api.markVocabStudied(word), first);
  assert.equal((await api.settings()).vocabNotes['風'].updatedAt, note.updatedAt);
  const songs = [{ id: 'a', lines: [{ words: [word] }] }, { id: 'b', lines: [{ words: [word] }] }];
  assert.equal(filterVocabScope(buildVocab(songs, { '風': note }), 'studied').length, 1);
  await api.saveVocabNotes([{ surface: '風', excluded: true }]);
  await api.saveVocabNotes([{ surface: '風', meaning: '风', source: 'user' }]);
  const removed = (await api.settings()).vocabNotes;
  assert.deepEqual(buildVocab(songs, removed), []);
  const excluded = buildVocab([], removed, 3, { includeSaved: true, includeExcluded: true });
  assert.equal(filterVocabScope(excluded, 'excluded').length, 1);
  assert.equal(filterVocabScope(excluded, 'studied').length, 0);
  await api.markVocabStudied(word);
  assert.equal((await api.settings()).vocabNotes['風'].excluded, true);
  await api.saveVocabNotes([{ surface: '風', excluded: false }]);
  assert.equal(buildVocab(songs, (await api.settings()).vocabNotes).length, 1);
});
