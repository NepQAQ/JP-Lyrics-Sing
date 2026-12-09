import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lineSpeechText, wordSpeechText } from '../public/js/speech-core.js';

test('有分词时用假名拼接（触った → さわった）', () => {
  const line = {
    text: '触った',
    words: [
      { t: '触', k: 'さわ' },
      { t: 'っ', k: 'っ' },
      { t: 'た', k: 'た' },
    ],
  };
  assert.equal(lineSpeechText(line), 'さわった');
});

test('line.ruby 整行读音优先', () => {
  const line = {
    text: '触った',
    ruby: 'さわった',
    words: [{ t: '触', k: 'さわ' }, { t: 'った', k: 'った' }],
  };
  assert.equal(lineSpeechText(line), 'さわった');
  assert.equal(lineSpeechText({ text: 'x', ruby: '  ' , words: [{ t: 'あ', k: 'あ' }] }), 'あ');
});

test('纯假名行原样返回', () => {
  const line = { text: 'さようなら', words: [{ t: 'さようなら', k: 'さようなら' }] };
  assert.equal(lineSpeechText(line), 'さようなら');
});

test('没有 words 或 words 为空时退回 line.text', () => {
  assert.equal(lineSpeechText({ text: '君の声' }), '君の声');
  assert.equal(lineSpeechText({ text: '君の声', words: [] }), '君の声');
});

test('标点占位词保留标点、不加多余空格', () => {
  const line = {
    text: '君、泣',
    words: [
      { t: '君', k: 'きみ' },
      { t: '、', p: 1 },
      { t: '泣', k: 'な' },
    ],
  };
  assert.equal(lineSpeechText(line), 'きみ、な');
});

test('剔除换行与连续空白并 trim', () => {
  assert.equal(lineSpeechText({ text: ' あ\n\n い  ' }), 'あ い');
  assert.equal(lineSpeechText({ text: '  ' }), '');
  assert.equal(lineSpeechText(null), '');
});

test('英文行不被破坏', () => {
  const line = { text: 'Hello world', words: [{ t: 'Hello', k: 'Hello' }, { t: ' ', p: 1 }, { t: 'world', k: 'world' }] };
  assert.equal(lineSpeechText(line), 'Hello world');
  assert.equal(lineSpeechText({ text: 'Hello world' }), 'Hello world');
});

test('wordSpeechText 优先假名', () => {
  assert.equal(wordSpeechText({ t: '触', k: 'さわ' }), 'さわ');
  assert.equal(wordSpeechText({ t: '触' }), '触');
  assert.equal(wordSpeechText(null), '');
});