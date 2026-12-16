import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseLrc} from '../public/js/api.js';
import {karaokeProgress} from '../public/js/timing.js';
import {state} from '../public/js/state.js';
import {matchTiming, findWordTiming, parseWordYrc, shouldAutoFetch, TIMING_VERSION} from '../public/js/word-timing.js';

const word = (text, ms) => ({text, starttime: ms, endtime: ms + 400});
const line = (text, time) => ({text, time});
const ext = (text, time) => ({text, words: [word(text, time * 1000)]});
const sample = '[1000,1000](1000,400,0)春(1600,400,0)天\n[3000,800](3000,400,0)青(3400,400,0)空';
const song = () => ({title:'test', artist:'A / B', timeline:'synced', lines:[line('春天',1),line('青空',3)]});

test('缺词时间和仅分段的行默认始终填满，开启估算才逐词推进，精确行不受影响', () => {
  const prev = state.settings;
  const lines = [...song().lines, {text:'春天', time:5, wordTiming:[word('春',5000),word('天',5400)]}];
  lines[1].wordTiming = ['青','空'].map(text => ({text,starttime:3000,endtime:3000}));
  try {
    state.settings = {};
    for (const i of [0,1]) {
      for (const offset of [0,.1,1.9]) {
        const progress = karaokeProgress(lines,i,lines[i].time+offset);
        assert.equal(progress.p,1);
        assert.equal(progress.active,false);
      }
    }
    const exact = karaokeProgress(lines,2,5.4);
    assert.equal(exact.p,.5);
    state.settings.estimateWordHighlight = true;
    for (const i of [0,1]) {
      const progress = karaokeProgress(lines,i,lines[i].time+.1);
      assert.ok(progress.p > 0 && progress.p < 1);
    }
    assert.deepEqual(karaokeProgress(lines,2,5.4),exact);
  } finally {
    state.settings = prev;
  }
});

test('本地 YRC 保留毫秒和词间停顿，拒绝倒序时间', () => {
  const data = parseLrc(sample);
  assert.equal(data.timeline, 'synced');
  assert.equal(data.lines[0].text, '春天');
  assert.equal(data.lines[0].wordTiming[1].starttime, 1600);
  assert.equal(karaokeProgress(data.lines,0,1.5).active, false);
  assert.equal(karaokeProgress(data.lines,0,1.7).active, true);
  assert.deepEqual(parseWordYrc('[100,900](600,10,0)後(200,40,0)先'), []);
});

test('增强 LRC 去除词标签并同步应用 offset，普通 LRC 仍按行', () => {
  const {lines} = parseLrc('[offset:100]\n[00:01.1]<00:01.10>one <00:01.5>two<00:02.1>\n[00:03]next');
  assert.equal(lines[0].text,'one two');
  assert.deepEqual(lines[0].wordTiming,[word('one ',1000),{text:'two', starttime:1400, endtime:2000}]);
  assert.equal(lines[1].wordTiming,null);
});

test('全半角、括号假名、英文大小写及两种分行方式均能匹配', () => {
  const data = {lines:[line('夢（ゆめ）　Ａ!',1), line('tie',4), line('break',5)]};
  const m = matchTiming(data,[ext('夢',1),ext('a',2),{text:'tie-break',words:[word('tie-',4000),word('break',5000)]}]);
  assert.equal(m.matched,3);
  assert.deepEqual(m.pairs.map(p=>p.words[0].starttime),[1000,4000,5000]);
});

test('同一时间段不能重复套给两段副歌，时间异常不能穿过相邻行', () => {
  const data = {lines:[line('a',1),line('a',3),line('b',5)]};
  const match = matchTiming(data,[ext('a',3),ext('b',5)]);
  assert.deepEqual(match.pairs.map(p=>p.ln.time),[3,5]);
  assert.equal(matchTiming(song(),[ext('春天',8),ext('青空',10)]).rejected,true);
  assert.equal(matchTiming(song(),[ext('春天',3.2),ext('青空',5)]),null);
  assert.equal(matchTiming(song(),[ext('春天',1),ext('青空',6)]),null);
});

test('外部数据缺空格时，英文词时间仍对准本地歌词中的单词起点', () => {
  const data = {lines:[line('One, TWO!',1)]};
  const m = matchTiming(data,[{words:[word('one',1000),word('two',2000)]}]);
  assert.deepEqual(m.pairs[0].words,[word('One, ',1000),word('TWO!',2000)]);
});

test('优先查绑定 ID，AMLL 补齐短歌，保留已有时间',async()=>{
  const data = song();
  data.lyricSource = {source:'netease',sourceId:'731'};
  data.lines[0].wordTiming = [word('春天',950)];
  const calls = [];
  const res = await findWordTiming(data,{
    async neteaseLyric(id){calls.push(id);return {lines:[]};},
    async amllYrc(id){calls.push(id);return sample;},
  },{japanese:false});
  assert.deepEqual(calls,['731','731']);
  assert.equal(res.best.source,'AMLL');
  assert.equal(res.best.pairs.length,1);
  assert.equal(res.best.pairs[0].ln,data.lines[1]);
});

test('多歌手搜索失败可按歌名重试，单个候选无歌词仍继续',async()=>{
  const calls=[];
  const res=await findWordTiming(song(),{
    async neteaseSearch(q){
      calls.push(q);
      if(q!=='test') throw Error('timeout');
      return {results:[{title:'test',id:1},{title:'test',id:2}]};
    },
    async neteaseLyric(id){
      if(id===1) throw Error('该歌曲没有歌词');
      return {lines:parseWordYrc(sample)};
    },
    async amllYrc(){return '';},
  },{japanese:false});
  assert.deepEqual(calls,['test A','test']);
  assert.equal(res.best.source,'网易云');
  assert.equal(res.best.matched,2);
});

test('未命中记录可升级或过期重试，保留手动打轴和主动清除',()=>{
  const data=song();
  for(const info of [{source:'手动打轴'},{status:'cleared'},{status:'none',at:1,version:TIMING_VERSION}]){
    assert.equal(shouldAutoFetch({...data,syncInfo:info},10),false);
  }
  assert.equal(shouldAutoFetch({...data,syncInfo:{status:'none',at:1}},10),true);
  assert.equal(shouldAutoFetch({...data,syncInfo:{status:'none',at:1,version:TIMING_VERSION}},700000),true);
  assert.equal(shouldAutoFetch({...data,timeline:'synthetic'}),false);
});
