import test from 'node:test';
import assert from 'node:assert/strict';
import { romajiGaps, readingPosition } from '../public/js/romaji-rhythm.js';
import { romajiHTML, jpHTML } from '../public/js/render.js';
import { state } from '../public/js/state.js';

state.settings = { songLang: 'ja' };
const note = (text, starttime, endtime) => ({ text, starttime, endtime });
const sample = () => ({
  text: '君の手を空へ',
  words: [
    { t: '君の', k: 'きみの', r: 'kimi no' },
    { t: '手を', k: 'てを', r: 'te o' },
    { t: '空へ', k: 'そらへ', r: 'sora e' },
  ],
  wordTiming: [
    note('君',0,400), note('の',400,900),
    note('手',900,1100), note('を',1100,1300),
    note('空',1600,2000), note('へ',2000,2400),
  ],
});

test('按拍长区分拖音和休止，来源罗马音保留原拼写和空格', () => {
  const l = { ...sample(), roma:'ki mi no te wo  so ra e' };
  const html = romajiHTML(l);
  assert.equal(html.replace(/<[^>]+>/g,''),l.roma);
  assert.match(html,/>ki mi no<\/span><span class="ro-gap ro-hold"/);
  assert.match(html,/>te wo<\/span><span class="ro-gap ro-rest"/);
  assert.equal(romajiGaps(l).get(1).progress,4/6);
});

test('自动罗马音保留词号，逐词对照的词框和读音一起分组，连音不拆', () => {
  const l = sample();
  l.wordTiming[1].endtime = 600;
  l.wordTiming[2].starttime = 600;
  assert.match(romajiHTML(l),/ro-gap ro-beat/);
  assert.match(jpHTML(l,{inline:true}),/ro-rest" data-wi="1"/);
  l.roMarks = {1:{link:true}};
  l.words[0].m = {brk:true};
  assert.doesNotMatch(romajiHTML(l),/ro-gap/);
  assert.match(romajiHTML(l),/ro-brk/);
});

test('无精确时间、原文不匹配或整行手动覆盖时保持原样',()=>{
  const l=sample();
  for (const wt of [null,[note('君の手を',0,0),note('空へ',1,1)],[note('今',0,300),note('天',600,1000)]]) {
    assert.doesNotMatch(romajiHTML({...l,wordTiming:wt}),/ro-gap/);
  }
  assert.equal(romajiHTML({...l,romaji:'my <words>'}),'<span class="ro-override">my &lt;words&gt;</span>');
});

test('罗马音进度在原文的时间边界落在正确字母，跳过间隔',()=>{
  const stops = [{progress:.5,end:8,next:9}];
  assert.equal(readingPosition(.25,11,stops),4);
  assert.equal(readingPosition(.5,11,stops),9);
  assert.equal(readingPosition(.75,11,stops),10);
  assert.equal(readingPosition(1,11,stops),11);
  assert.equal(readingPosition(.5,10,[]),5);
});
