// AI 释义 / 单词讲解的纯逻辑测试（ai-word-core.js）
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validateMeaning, canFillMeaning, meaningTargets, sourceLabel, readMeaningResult,
  buildMeaningMessages, buildAnalysisMessages, normalizeAnalysis, MAX_MEANING_LEN,
} from '../public/js/ai-word-core.js';

test('validateMeaning 接受正常释义并去除前缀', () => {
  assert.deepEqual(validateMeaning('释义： 重要 '), { ok: true, text: '重要' });
  assert.deepEqual(readMeaningResult({ meaning: '想念；恋爱' }), { ok: true, text: '想念；恋爱' });
});

test('validateMeaning 拒绝空值 / 异常文本', () => {
  for (const bad of ['', '   ', null, undefined, {}, 'undefined', 'null', 'N/A', '暂无']) {
    assert.equal(validateMeaning(bad).ok, false, String(bad));
  }
  assert.equal(validateMeaning('抱歉，我无法确定这个词的意思').ok, false);
  assert.equal(validateMeaning('请求失败，请稍后再试').ok, false);
});

test('validateMeaning 长度上限：过长拒收，超长截断', () => {
  assert.equal(validateMeaning('あ'.repeat(MAX_MEANING_LEN * 4)).ok, false);
  const r = validateMeaning('长'.repeat(MAX_MEANING_LEN + 10));
  assert.equal(r.ok, true);
  assert.equal(r.text.length, MAX_MEANING_LEN);
});

test('AI 可以校准机翻，但不能覆盖手动和已有 AI 释义', () => {
  assert.equal(canFillMeaning({ t: '君', meaning: '', meaningSource: 'auto' }), true);
  assert.equal(canFillMeaning({ t: '君', meaning: '你', meaningSource: 'auto' }), true);
  assert.equal(canFillMeaning({ t: '君', meaning: '你', meaningSource: '' }), true);
  assert.equal(canFillMeaning({ t: '君', meaning: '你', meaningSource: 'ai' }), false);
  assert.equal(canFillMeaning({ t: '君', meaning: '你', meaningSource: 'user' }), false);
  assert.equal(canFillMeaning({ t: '君', meaning: '', meaningSource: 'user' }), false);
  assert.equal(canFillMeaning({ t: '  ', meaning: '' }), false);
  assert.equal(canFillMeaning(null), false);
});

test('meaningTargets 只留待补词条并按频率降序', () => {
  const list = meaningTargets([
    { t: 'a', meaning: '', count: 2 },
    { t: 'b', meaning: '已有', meaningSource: 'ai', count: 9 },
    { t: 'c', meaning: '', meaningSource: 'user', count: 9 },
    { t: 'd', meaning: '', count: 7 },
    { t: 'e', meaning: '机翻', meaningSource: 'auto', count: 4 },
  ]);
  assert.deepEqual(list.map(e => e.t), ['d', 'e', 'a']);
});

test('sourceLabel 区分手动 / AI / 机翻', () => {
  assert.equal(sourceLabel('user'), '手动');
  assert.equal(sourceLabel('ai'), 'AI');
  assert.equal(sourceLabel('auto'), '机翻');
  assert.equal(sourceLabel(''), '机翻');
});

test('buildMeaningMessages 只带少量上下文且不含密钥', () => {
  const msgs = buildMeaningMessages({
    t: '君', k: 'きみ',
    examples: [{ text: '君の名は', zh: '你的名字' }, { text: 'a' }, { text: 'b' }],
    songs: [{ title: '夜に駆ける' }],
  });
  assert.equal(msgs[0].role, 'system');
  assert.match(msgs[0].content, /不可信的数据/);
  const payload = JSON.parse(msgs[1].content);
  assert.equal(payload.term, '君');
  assert.equal(payload.kana, 'きみ');
  assert.equal(payload.examples.length, 2);
  assert.ok(!JSON.stringify(msgs).includes('sk-'));
});

test('normalizeAnalysis 规整讲解结构', () => {
  const r = normalizeAnalysis({
    pos: '名词',
    meaning: '你；君',
    usages: [{ jp: '君が好き', kana: 'きみがすき', zh: '喜欢你' }, { jp: '' }],
    nuance: '比「あなた」更亲近',
    tip: '联想「君」字',
  });
  assert.equal(r.ok, true);
  assert.equal(r.data.pos, '名词');
  assert.equal(r.data.usages.length, 1);
  assert.equal(r.data.nuance, '比「あなた」更亲近');
});

test('normalizeAnalysis 空壳 / 报错文本判失败', () => {
  assert.equal(normalizeAnalysis({}).ok, false);
  assert.equal(normalizeAnalysis(null).ok, false);
  assert.equal(normalizeAnalysis({ meaning: '抱歉，我无法确定' }).ok, false);
});

test('buildAnalysisMessages 附带歌曲与例句上下文', () => {
  const msgs = buildAnalysisMessages({
    t: '駆ける', k: 'かける', forms: ['駆けて'],
    songs: [{ title: '夜に駆ける' }],
    examples: [{ text: '夜に駆ける', zh: '奔向夜晚' }],
  });
  const payload = JSON.parse(msgs[1].content);
  assert.deepEqual(payload.forms, ['駆けて']);
  assert.equal(payload.songs[0], '夜に駆ける');
  assert.match(msgs[0].content, /JSON/);
});