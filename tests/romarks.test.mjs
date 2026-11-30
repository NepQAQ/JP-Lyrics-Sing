// 读音行标记（日语罗马音 / 韩语罗马字上的划掉 + 连音）纯函数单元测试
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  readingMarksField, readingWordText, getReadingMarks, normalizeReadingMarks,
  remapReadingMarks, toggleReadingSlash, setReadingLinkOn, clearReadingRange,
  readingLettersHTML, lettersHTML, ARC_HTML,
} from '../public/js/romarks.js';
import { romanizeWord } from '../public/js/korean.js';
import { state } from '../public/js/state.js';

const setLang = (l) => { state.settings.songLang = l; };

test('readingMarksField 按语种映射：ja→roMarks / ko→koRoMarks / en→null', () => {
  setLang('ja');
  assert.equal(readingMarksField(), 'roMarks');
  setLang('ko');
  assert.equal(readingMarksField(), 'koRoMarks');
  setLang('en');
  assert.equal(readingMarksField(), null);
  setLang('ja');
});

test('readingWordText：日语取 w.r，韩语取手动读音或算法罗马字', () => {
  setLang('ja');
  assert.equal(readingWordText({ t: '夢', r: 'yume' }), 'yume');
  assert.equal(readingWordText({ t: '夢' }), '');
  assert.equal(readingWordText(null), '');
  setLang('ko');
  assert.equal(readingWordText({ t: '사랑', r: 'sa-rang' }), 'sa-rang');
  assert.equal(readingWordText({ t: '사랑' }), romanizeWord('사랑'));
  assert.equal(readingWordText({ t: '사랑', r: '  ' }), romanizeWord('사랑'));
  setLang('ja');
});

test('getReadingMarks 按语种取行字段，无效返回空对象', () => {
  setLang('ja');
  const line = { roMarks: { 1: { slash: [0] } }, koRoMarks: { 2: { link: true } } };
  assert.deepEqual(getReadingMarks(line), { 1: { slash: [0] } });
  setLang('ko');
  assert.deepEqual(getReadingMarks(line), { 2: { link: true } });
  setLang('en');
  assert.deepEqual(getReadingMarks(line), {});
  setLang('ja');
  assert.deepEqual(getReadingMarks({}), {});
  assert.deepEqual(getReadingMarks(null), {});
  setLang('ja');
});

test('normalizeReadingMarks 剔除非法项，slash 去重排序', () => {
  const dirty = {
    x: { link: true },            // 非数字键
    '-1': { link: true },         // 负序号
    3: null,                      // 空标记
    4: {},                        // 空对象
    5: { slash: [] },
    6: { slash: [2, 0, 2, '1'], link: 1 },
  };
  assert.deepEqual(normalizeReadingMarks(dirty), {
    6: { slash: [0, 1, 2], link: true },
  });
  assert.deepEqual(normalizeReadingMarks(null), {});
});

test('toggleReadingSlash 添加 / 移除划掉，空标记自动删除', () => {
  let marks = {};
  marks = toggleReadingSlash(marks, 2, 1);
  assert.deepEqual(marks, { 2: { slash: [1] } });
  marks = toggleReadingSlash(marks, 2, 0);
  assert.deepEqual(marks, { 2: { slash: [0, 1] } });
  marks = toggleReadingSlash(marks, 2, 1);
  assert.deepEqual(marks, { 2: { slash: [0] } });
  marks = toggleReadingSlash(marks, 2, 0);
  assert.deepEqual(marks, {});
  // 与连音共存
  marks = setReadingLinkOn({ 2: { link: true } }, [2], true);
  marks = toggleReadingSlash(marks, 2, 3);
  assert.deepEqual(marks, { 2: { link: true, slash: [3] } });
});

test('setReadingLinkOn 区间设置 / 取消，保留其他标记', () => {
  let marks = { 0: { slash: [1] }, 2: { slash: [0], link: true } };
  marks = setReadingLinkOn(marks, [0, 1, 2], true);
  assert.deepEqual(marks, {
    0: { slash: [1], link: true },
    1: { link: true },
    2: { slash: [0], link: true },
  });
  marks = setReadingLinkOn(marks, [1, 2], false);
  assert.deepEqual(marks, {
    0: { slash: [1], link: true },
    2: { slash: [0] },
  });
  // 词 2 没有 link（只剩 slash）→ 取消后原样保留
  marks = setReadingLinkOn(marks, [2], false);
  assert.deepEqual(marks, { 0: { slash: [1], link: true }, 2: { slash: [0] } });
});

test('clearReadingRange 清除区间内标记，区间外保留', () => {
  const marks = { 0: { link: true }, 1: { slash: [0] }, 2: { link: true }, 3: { link: true } };
  assert.deepEqual(clearReadingRange(marks, 1, 2), { 0: { link: true }, 3: { link: true } });
  assert.deepEqual(clearReadingRange(marks, 0, 3), {});
});

test('remapReadingMarks 合并（3 词并 1）与拆分（1 词拆 3）后平移', () => {
  const marks = { 0: { slash: [1] }, 1: { link: true }, 2: { link: true }, 3: { slash: [0] }, 4: { link: true } };
  // 词 1..2 合并成 1 个词 → 词 1..2 上的标记失效，之后 -1（3→2, 4→3）
  const merged = remapReadingMarks(marks, 1, 2, 1);
  assert.deepEqual(merged, { 0: { slash: [1] }, 2: { slash: [0] }, 3: { link: true } });
  // 词 1 拆成 3 个词 → 词 1 上的标记失效，之后 +2（2→4, 3→5, 4→6）
  const split = remapReadingMarks(marks, 1, 1, 3);
  assert.deepEqual(split, { 0: { slash: [1] }, 4: { link: true }, 5: { slash: [0] }, 6: { link: true } });
  // 区间外不受影响
  assert.deepEqual(remapReadingMarks(marks, 10, 12, 1), marks);
});

test('readingLettersHTML：无划掉 = 转义原文；有划掉 = 字母 span（划掉段包 en-slash-run）', () => {
  assert.equal(readingLettersHTML('yume', null), 'yume');
  assert.equal(readingLettersHTML('yume', []), 'yume');
  assert.equal(readingLettersHTML('a<b', null), 'a&lt;b');
  const html = readingLettersHTML('yume', [1, 3]);
  assert.equal(html,
    '<span class="en-ltr">y</span>'
    + '<span class="en-slash-run"><span class="en-ltr slashed">u</span></span>'
    + '<span class="en-ltr">m</span>'
    + '<span class="en-slash-run"><span class="en-ltr slashed">e</span></span>');
  // 代理对（谚文）按字位计数
  const ko = readingLettersHTML('사랑', [1]);
  assert.equal(ko,
    '<span class="en-ltr">사</span><span class="en-slash-run"><span class="en-ltr slashed">랑</span></span>');
});

test('readingLettersHTML：连续划掉的字母段合并为一个 run（整段一条长斜线）', () => {
  // night 划掉 igh（3 个连续字母）→ 一个 run 包裹整段
  assert.equal(readingLettersHTML('night', [1, 2, 3]),
    '<span class="en-ltr">n</span>'
    + '<span class="en-slash-run">'
    + '<span class="en-ltr slashed">i</span><span class="en-ltr slashed">g</span><span class="en-ltr slashed">h</span>'
    + '</span>'
    + '<span class="en-ltr">t</span>');
  // 全词划掉 → 整词一个 run
  assert.equal(readingLettersHTML('ok', [0, 1]),
    '<span class="en-slash-run"><span class="en-ltr slashed">o</span><span class="en-ltr slashed">k</span></span>');
  // 两段连续 + 中间未划掉 → 两个独立 run（取消中间字母后长条正确拆分）
  assert.equal(readingLettersHTML('abcde', [0, 1, 3, 4]),
    '<span class="en-slash-run"><span class="en-ltr slashed">a</span><span class="en-ltr slashed">b</span></span>'
    + '<span class="en-ltr">c</span>'
    + '<span class="en-slash-run"><span class="en-ltr slashed">d</span><span class="en-ltr slashed">e</span></span>');
  // 越界 / 非整数偏移忽略，全部失效则退回转义原文（旧数据容错）
  assert.equal(readingLettersHTML('abc', [5, -1, 1.5]), 'abc');
  assert.equal(readingLettersHTML('abc', [0, 5, -1, 1.5]),
    '<span class="en-slash-run"><span class="en-ltr slashed">a</span></span><span class="en-ltr">b</span><span class="en-ltr">c</span>');
  // 偏移乱序输入按位置归段
  assert.equal(readingLettersHTML('ab', [1, 0]),
    '<span class="en-slash-run"><span class="en-ltr slashed">a</span><span class="en-ltr slashed">b</span></span>');
});

test('lettersHTML：alwaysWrap 无划掉时也逐字母包 span（英语原文行既有行为）', () => {
  assert.equal(lettersHTML('ok', null, true),
    '<span class="en-ltr">o</span><span class="en-ltr">k</span>');
  assert.equal(lettersHTML('ok', [0], true),
    '<span class="en-slash-run"><span class="en-ltr slashed">o</span></span><span class="en-ltr">k</span>');
  assert.equal(lettersHTML('a<b', null, true),
    '<span class="en-ltr">a</span><span class="en-ltr">&lt;</span><span class="en-ltr">b</span>');
});

test('ARC_HTML 是绝对定位弧（类名与英语一致）', () => {
  assert.equal(ARC_HTML, '<span class="liaison-arc" aria-hidden="true">⌒</span>');
});
