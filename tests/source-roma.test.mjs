// 来源罗马音对齐 + 阿拉伯数字日语读法（v1.14）纯函数单元测试
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ROMA_VER, romaToKanaString, alignSourceRoma, numberToKana, numberReadingInfo, numberReading, hasUnreadDigits,
} from '../public/js/source-roma.js';
import { kanaToRomaji } from '../public/js/kana.js';
import { hasUnreadDigits as analyzerHasUnreadDigits, lineRomaji } from '../public/js/analyzer.js';
import { romajiHTML, renderLineContent } from '../public/js/render.js';
import { state } from '../public/js/state.js';
import { api } from '../public/js/api.js';
import { backfillNeteaseRoma, fetchWordTiming } from '../public/js/song.js';

test('ROMA_VER 暴露版本号（romaVer 落后的旧分析会触发重新分析）', () => {
  assert.equal(typeof ROMA_VER, 'number');
  assert.ok(ROMA_VER >= 1);
});

test('来源罗马音优先于自动生成，手动读音和标记优先于来源', () => {
  state.settings = { songLang: 'ja', layout: 'lines' };
  const line = { text: '夢', words: [{ t: '夢', k: 'ゆめ', r: 'yume' }], roma: 'yu me' };
  assert.equal(lineRomaji(line), 'yu me');
  assert.match(romajiHTML(line), />yu me</);
  assert.equal(lineRomaji({ ...line, romaji: 'manual' }), 'manual');
  assert.equal(lineRomaji({ ...line, wordsEdited: true }), 'yume');
  assert.equal(lineRomaji({ ...line, roMarks: { 0: { slash: [0] } } }), 'yume');
  assert.equal(lineRomaji({ ...line, roma: '' }), 'yume');
  assert.match(romajiHTML({ ...line, roma: '<unsafe>' }), /&lt;unsafe&gt;/);
});

test('逐词布局有来源罗马音时不混入自动读音', () => {
  state.settings = { songLang: 'ja', layout: 'inline', romajiOnKana: true };
  const elements = {
    '.jp': {},
    '.ro': { textContent: 'yu me', classList: { toggle() {} } },
    '.zh': {},
  };
  const line = {
    text: '夢', words: [{ t: '夢', k: 'ゆめ', r: 'yume' }], roma: 'yu me',
    _el: { querySelector: (selector) => elements[selector], classList: { toggle() {} } },
  };
  renderLineContent(line);
  assert.match(elements['.ro'].innerHTML, />yu me</);
  assert.doesNotMatch(elements['.jp'].innerHTML, /class="w-ro"|>yume</);
});

test('补取罗马音使用当前绑定来源，保存失败不标记完成且可重试', async () => {
  state.settings = { songLang: 'ja' };
  const song = { id: 'song', source: 'netease', sourceId: 'old',
    lyricSource: { source: 'netease', sourceId: 'new' },
    lines: [{ id: 'line', text: '夢', words: null }] };
  state.song = song;
  const oldFetch = api.online.neteaseLyric;
  const oldPatchLines = api.patchLines;
  const oldPatchSong = api.patchSong;
  let fetchedId;
  try {
    api.online.neteaseLyric = async (id) => {
      fetchedId = id;
      return { lines: [{ text: '夢', romaji: 'yu me' }] };
    };
    api.patchLines = async () => { throw new Error('存储失败'); };
    api.patchSong = async () => {};
    await assert.rejects(() => backfillNeteaseRoma(song), /存储失败/);
    assert.equal(fetchedId, 'new');
    assert.equal(song.romaSynced, undefined);
    assert.equal(song.lines[0].roma, undefined);
    api.patchLines = async () => { state.song = null; };
    assert.equal(await backfillNeteaseRoma(song), 1);
    assert.equal(song.lines[0].roma, 'yu me');
    assert.equal(song.romaSynced, 3);
  } finally {
    api.online.neteaseLyric = oldFetch;
    api.patchLines = oldPatchLines;
    api.patchSong = oldPatchSong;
    state.song = null;
  }
});

test('旧版已尝试的网易云歌曲重新补取同源罗马音，保留手动编辑', async () => {
  state.settings = { songLang: 'ja' };
  const song = { id: 'song', source: 'netease', sourceId: '123', romaSynced: true, lines: [
    { id: 'a', text: '夢', roma: 'other version' },
    { id: 'b', text: '空', wordsEdited: true },
    { id: 'c', text: '海', romaji: 'manual' },
    { id: 'd', text: '花', roMarks: { 0: {} } },
  ] };
  state.song = song;
  const oldFetch = api.online.neteaseLyric;
  const oldPatchLines = api.patchLines;
  const oldPatchSong = api.patchSong;
  let fetches = 0;
  try {
    api.online.neteaseLyric = async () => {
      fetches++;
      return { lines: ['夢', '空', '海', '花'].map(text => ({ text, romaji: 'source' })) };
    };
    api.patchLines = async () => { state.song = null; };
    api.patchSong = async () => {};
    assert.equal(await backfillNeteaseRoma(song), 1);
    assert.equal(song.lines[0].roma, 'source');
    assert.equal(song.lines[1].roma, undefined);
    assert.equal(song.lines[2].roma, undefined);
    assert.equal(song.lines[3].roma, undefined);
    assert.equal(song.romaSynced, 3);
    state.song = song;
    assert.equal(await backfillNeteaseRoma(song), 0);
    assert.equal(fetches, 1);
  } finally {
    api.online.neteaseLyric = oldFetch;
    api.patchLines = oldPatchLines;
    api.patchSong = oldPatchSong;
    state.song = null;
  }
});

test('重复歌词按时间匹配对应的来源罗马音', async () => {
  state.settings = { songLang: 'ja' };
  const song = { id: 'song', source: 'netease', sourceId: '123', romaSynced: 2, lines: [
    { id: 'a', time: 10, text: '夢' },
    { id: 'b', time: 30, text: '夢' },
  ] };
  state.song = song;
  const oldFetch = api.online.neteaseLyric;
  const oldPatchLines = api.patchLines;
  const oldPatchSong = api.patchSong;
  try {
    api.online.neteaseLyric = async () => ({ lines: [
      { time: 10, text: '夢', romaji: 'first' },
      { time: 30, text: '夢', romaji: 'second' },
    ] });
    api.patchLines = async () => { state.song = null; };
    api.patchSong = async () => {};
    assert.equal(await backfillNeteaseRoma(song), 2);
    assert.deepEqual(song.lines.map(line => line.roma), ['first', 'second']);
  } finally {
    api.online.neteaseLyric = oldFetch;
    api.patchLines = oldPatchLines;
    api.patchSong = oldPatchSong;
    state.song = null;
  }
});

test('补逐字时间轴不会覆盖来源罗马音，也不会给网易云歌曲写入其他候选的罗马音', async () => {
  state.settings = { songLang: 'ja' };
  const oldSearch = api.online.neteaseSearch;
  const oldFetch = api.online.neteaseLyric;
  const oldPatchLines = api.patchLines;
  const texts = ['夢', '空', '海'];
  let patches;
  try {
    api.online.neteaseSearch = async () => ({ results: [{ id: 'other', title: 'title', artist: 'artist' }] });
    api.online.neteaseLyric = async () => ({ lines: texts.map((text, i) => ({
      text, romaji: `candidate${i}`,
      wordTiming: [{ text, starttime: (i + 1) * 1000, endtime: (i + 1) * 1000 + 500 }],
    })) });
    api.patchLines = async (id, value) => { patches = value; throw new Error('test stop'); };
    for (const source of ['netease', 'lrclib']) {
      const song = { id: source, source, title: 'title', artist: 'artist', lines: texts.map((text, i) => ({
        id: String(i), text, time: i + 1, ...(i === 0 ? { roma: 'selected source' } : {}),
      })) };
      state.song = song;
      await assert.rejects(() => fetchWordTiming(song, { quiet: true }), /test stop/);
      assert.equal(song.lines[0].roma, 'selected source');
      assert.equal(patches[0].roma, undefined);
      assert.equal(patches[1].roma, source === 'netease' ? undefined : 'candidate1');
    }
  } finally {
    api.online.neteaseSearch = oldSearch;
    api.online.neteaseLyric = oldFetch;
    api.patchLines = oldPatchLines;
    state.song = null;
  }
});

test('romaToKanaString：逐假名罗马音 → 假名串', () => {
  assert.equal(romaToKanaString('po kke no ta ka ra mo no', 'ポッケの宝物'), 'ぽっけのたからもの');
  assert.equal(romaToKanaString('hi to ri ni sa e na ra na kya', '1人にさえならなきゃ'), 'ひとりにさえならなきゃ');
  // 全大写的拉丁词（原样保留的英文歌词）跳过
  assert.equal(romaToKanaString('A BEAUTIFUL STAR', 'A BEAUTIFUL STAR'), '');
  // 隔音撇号：n'a = ん + あ
  assert.equal(romaToKanaString("ho n' a", '本は'), 'ほんあ');
});

test('numberToKana：数字 + 量词 → 假名（交付清单用例）', () => {
  const cases = [
    ['1', 'にん', 'ひとり'],
    ['2', 'にん', 'ふたり'],
    ['10', 'かい', 'じゅっかい'],
    ['3', 'つ', 'みっつ'],
    ['14', 'にち', 'じゅうよっか'],
    ['1', 'ほ', 'いっぽ'],
    ['3', 'ほん', 'さんぼん'],
    ['1000', 'ほん', 'せんぼん'],
    ['3', 'わ', 'さんばわ'],
    ['4', 'がつ', 'しがつ'],
    ['4', 'じ', 'よじ'],
    ['365', '', 'さんびゃくろくじゅうご'],
    ['0', '', 'れい'],
    ['20', 'にち', 'はつか'],
    ['12', 'がつ', 'じゅうにがつ'],
  ];
  for (const [n, c, exp] of cases) assert.equal(numberToKana(n, c), exp, `${n}+${c} → ${exp}`);
  // 全角数字同样接受
  assert.equal(numberToKana('１', 'にん'), 'ひとり');
  // 非数字输入返回空
  assert.equal(numberToKana('abc', 'にん'), '');
});

test('numberToKana 的假名经 kanaToRomaji 后是熟悉的罗马音', () => {
  assert.equal(kanaToRomaji(numberToKana('1', 'にん')), 'hitori');
  assert.equal(kanaToRomaji(numberToKana('2', 'にん')), 'futari');
  assert.equal(kanaToRomaji(numberToKana('10', 'かい')), 'jukkai');
  assert.equal(kanaToRomaji(numberToKana('3', 'つ')), 'mittsu');
  assert.equal(kanaToRomaji(numberToKana('14', 'にち')), 'juuyokka');
});

const numTok = (surface) => ({ surface_form: surface, pos: '名詞', pos_detail_1: '数' });
const nounTok = (surface) => ({ surface_form: surface, pos: '名詞', pos_detail_1: '一般' });
const partTok = (surface) => ({ surface_form: surface, pos: '助詞' });

test('numberReadingInfo：数字 + 量词 + 助词（2人で → ふたり，で 不计入 count）', () => {
  const tokens = [numTok('2'), nounTok('人'), partTok('で')];
  const tokenKana = (t) => ({ '2': '', '人': 'にん', 'で': 'で' }[t.surface_form] || '');
  const info = numberReadingInfo(tokens, tokenKana);
  assert.deepEqual(info, { reading: 'ふたり', count: 2 });
});

test('numberReading：整组 token 的日语读法；纯数字无读法时返回空', () => {
  const tokenKana = () => '';
  assert.equal(numberReading([numTok('1'), nounTok('人')], tokenKana), 'ひとり');
  assert.equal(numberReading([numTok('10'), nounTok('回')], tokenKana), 'じゅっかい');
  // 没有可用量词（2K 的 K 是拉丁字母）→ 纯音读
  assert.equal(numberReading([numTok('2')], tokenKana), 'に');
});

test('alignSourceRoma：宝物 houmotsu → 歌里唱的 takaramono', () => {
  const tokens = [
    { surface_form: 'ポッケ' }, { surface_form: 'の' }, { surface_form: '宝物' },
  ];
  const tokenKana = (t) => ({ 'ポッケ': 'ぽっけ', 'の': 'の', '宝物': 'ほうもつ' }[t.surface_form] || '');
  const changed = alignSourceRoma(tokens, 'po kke no ta ka ra mo no', tokenKana);
  assert.equal(changed, true);
  assert.equal(tokens[2].forcedKana, 'たからもの');
});

test('alignSourceRoma：数字拿到来源读法（1人 → ひとり）', () => {
  const tokens = [numTok('1'), nounTok('人'), partTok('に')];
  const tokenKana = (t) => ({ '1': '', '人': 'にん', 'に': 'に' }[t.surface_form] || '');
  const changed = alignSourceRoma(tokens, 'hi to ri ni', tokenKana);
  assert.equal(changed, true);
  assert.equal(tokens[0].forcedKana, 'ひと');
  assert.equal(tokens[1].forcedKana, 'り');
});

test('alignSourceRoma：fixed 词条与已带 forcedRomaji 的 token 不动', () => {
  const tokens = [{ surface_form: '宝物', fixed: true }];
  const changed = alignSourceRoma(tokens, 'ta ka ra mo no', () => 'ほうもつ');
  assert.equal(changed, false);
  assert.equal(tokens[0].forcedKana, undefined);

  const tokens2 = [{ surface_form: '夢', forcedRomaji: 'yume' }];
  assert.equal(alignSourceRoma(tokens2, 'yu me', () => 'ゆめ'), false);
});

test('alignSourceRoma：来源与原文不是同一句时返回 false', () => {
  const tokens = [{ surface_form: '夜に' }, { surface_form: '駆ける' }];
  assert.equal(alignSourceRoma(tokens, 'ta ka ra mo no', (t) => 'よる'), false);
});

test('hasUnreadDigits（source-roma 与 analyzer 两处导出一致）：罗马音仍是数字的词需要重新分析', () => {
  const f = hasUnreadDigits;
  assert.equal(f([{ t: '1', r: '1' }]), true);
  assert.equal(f([{ t: '１', r: '１' }]), true);
  // 已有读法 / 标点 / 空数组
  assert.equal(f([{ t: '1', r: 'hitori' }]), false);
  assert.equal(f([{ t: '1', r: '1', p: 1 }]), false);
  assert.equal(f([{ t: '，', r: '' }]), false);
  assert.equal(f([]), false);
  assert.equal(f(null), false);
  // analyzer.js 导出的同名函数行为一致
  assert.equal(analyzerHasUnreadDigits([{ t: '10', r: '10' }]), true);
  assert.equal(analyzerHasUnreadDigits([{ t: '10', r: 'jukkai' }]), false);
});
