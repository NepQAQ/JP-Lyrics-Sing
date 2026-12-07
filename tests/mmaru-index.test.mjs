// Marumaru 离线索引本地匹配的纯逻辑测试（不依赖网络与真实索引文件）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeTitle, normalizeArtist, scoreEntry, searchIndex, buildResultUrl, parseMarumaruLink } from '../public/js/mmaru-index.js';

// 小型假索引（紧凑数组格式 [id, title, artist]）
const IDX = {
  v: 1,
  built: '2026-12-07',
  songs: [
    ['tg001', '残酷な天使のテーゼ', '高橋洋子'],
    ['tg002', '残酷な天使のテーゼ (2015 MIX)', '高橋洋子'],
    ['tg003', '残酷な天使のテーゼ', '佐藤ひろ美'],
    ['gn001', '紅蓮華', 'LiSA'],
    ['gn002', 'グレンゲ', 'LiSA'],
    ['lm001', 'Lemon', '米津玄師'],
    ['lm002', 'レモン (Cover)', 'カバー歌手'],
    ['yk001', '夜に駆ける', 'YOASOBI'],
    ['st001', 'ストロボメモリー', '中島みゆき'],
    ['fk001', 'Fiction Love', '中島健人'],
    ['fw001', 'half· Fiction Love feat. Someone', '中島健人'],
    ['no001', 'Y', 'C&K'],
    ['no002', 'Q?', 'Reol'],
  ],
};

test('normalizeTitle：完全匹配（原文逐字相等）打最高分并返回首条', () => {
  const hits = searchIndex(IDX, '残酷な天使のテーゼ', '高橋洋子');
  assert.ok(hits.length >= 2);
  assert.equal(hits[0].id, 'tg001');
  assert.equal(hits[0].title, '残酷な天使のテーゼ');
  assert.equal(hits[0].artist, '高橋洋子');
  assert.ok(hits.some(h => h.id === 'tg002'));   // 副标题括号版本也入榜
});

test('normalizeTitle：片假名/平假名差异归一后命中', () => {
  const hits = searchIndex(IDX, 'ぐれんげ', 'LiSA');      // 平假名查询 → 索引内片假名 グレンゲ
  assert.equal(hits.length, 1);
  assert.equal(hits[0].id, 'gn002');
});

test('normalizeTitle：全角/半角与 NFKC 归一（大写、全角字母）', () => {
  // Ｌｅｍｏｎ（全角）→ NFKC → lemon → 命中 Lemon
  const hits = searchIndex(IDX, 'Ｌｅｍｏｎ', '米津玄師');
  assert.equal(hits[0].id, 'lm001');
});

test('normalizeTitle：副标题括号剥离（查询侧含括号版本注记）', () => {
  const hits = searchIndex(IDX, '残酷な天使のテーゼ (Director\'s Edit Version)', '高橋洋子');
  assert.ok(hits.some(h => h.id === 'tg001'));
  // feat. 后缀剥离
  const hits2 = searchIndex(IDX, 'Fiction Love feat. Someone', '中島健人');
  assert.equal(hits2[0].id, 'fk001');
});

test('歌手消歧：同名不同歌手时歌手命中者优先', () => {
  const byYoko = searchIndex(IDX, '残酷な天使のテーゼ', '高橋洋子');
  const bySato = searchIndex(IDX, '残酷な天使のテーゼ', '佐藤ひろ美');
  assert.equal(byYoko[0].id, 'tg001');
  assert.equal(bySato[0].id, 'tg003');
});

test('无命中返回空数组', () => {
  assert.deepEqual(searchIndex(IDX, '完全不存在的歌名呀', ''), []);
  // 与任何条目都无包含关系的外来词
  assert.deepEqual(searchIndex(IDX, 'zzzzqqq', ''), []);
});

test('包含层噪声过滤：单字符标题不被任意查询"包含"命中', () => {
  // 真实索引中存在 Y / Q? 之类单字符标题，旧逻辑下会被任何含该字母的查询当作"包含"命中
  assert.equal(scoreEntry(['no001', 'Y', 'C&K'], '鬱蒼饕餮xyzq', ''), 0);
  assert.equal(scoreEntry(['no002', 'Q?', 'Reol'], '任意查询q在里面', ''), 0);
  // 无关查询不再列出单字符噪声条目
  assert.ok(searchIndex(IDX, '鬱蒼饕餮贔屓試験xyzq', '').every(h => !['no001', 'no002'].includes(h.id)));
  // 真实命中（完全等）不受门槛影响
  assert.equal(scoreEntry(['no001', 'Y', 'C&K'], 'Y', 'C&K'), 120);
});

test('宽松二轮：少量错字仍可通过 bigram 兜底命中', () => {
  const hits = searchIndex(IDX, '夜に駆げる', 'YOASOBI');   // 漏一个「か」
  assert.ok(hits.length >= 1);
  assert.equal(hits[0].id, 'yk001');
});

test('scoreEntry：打分层级 完全等 > 归一化等 > 前缀 > 包含', () => {
  const exact = scoreEntry(['x1', 'Lemon', '米津玄師'], 'Lemon', '米津玄師');                    // 原文逐字相等
  const norm = scoreEntry(['x1', 'Lemon', '米津玄師'], 'Ｌｅｍｏｎ', '米津玄師');                  // NFKC 归一后等
  const prefix = scoreEntry(['x1', 'Lemonade', '米津玄師'], 'Lemon', '米津玄師');                // 前缀
  const contains = scoreEntry(['x1', 'Lemon Tree', '米津玄師'], 'Lemon', '米津玄師');            // 包含
  assert.ok(exact > norm && norm > prefix && prefix > contains && contains > 0);
  assert.equal(scoreEntry(['x1', '無関係', ''], 'Lemon', ''), 0);
});

test('normalizeArtist：片假名歌手归一后包含加分', () => {
  // 查询「よあそび」（平假名）命中 YOASOBI 归一化（不加分不扣分，仅验证不抛错）
  assert.equal(typeof normalizeArtist('ヨアソビ'), 'string');
  assert.equal(normalizeArtist('ヨアソビ'), 'よあそび');
});

test('normalizeTitle：々 展开归一', () => {
  assert.equal(normalizeTitle('人々'), normalizeTitle('人人'));
  assert.equal(normalizeTitle('時々'), normalizeTitle('時時'));
});

test('buildResultUrl：输出可过 worker SSRF 白名单的绝对地址', () => {
  assert.equal(buildResultUrl('evr846xdnm'), 'https://www.marumaru-x.com/japanese-song/play-evr846xdnm');
  // 非法 id（含路径/斜杠/空白）拒绝
  assert.equal(buildResultUrl('../evil'), '');
  assert.equal(buildResultUrl('a b'), '');
  assert.equal(buildResultUrl(''), '');
  // 输出形状必须匹配 worker/src/index.js marumaruLyricPath 的正则
  const re = /^(?:https:\/\/www\.marumaru-x\.com)?\/?(japanese-song\/play-[A-Za-z0-9_-]+)\/?$/i;
  assert.ok(re.test(buildResultUrl('abc123')));
  assert.ok(re.test(buildResultUrl('_-09AZ')));
});

test('parseMarumaruLink：接受完整 URL / play-xxx / 纯 id，拒绝无效输入', () => {
  assert.deepEqual(parseMarumaruLink('https://www.marumaru-x.com/japanese-song/play-evr846xdnm'), { id: 'evr846xdnm', url: 'https://www.marumaru-x.com/japanese-song/play-evr846xdnm' });
  assert.deepEqual(parseMarumaruLink('https://www.marumaru-x.com/japanese-song/play-abc_123/'), { id: 'abc_123', url: 'https://www.marumaru-x.com/japanese-song/play-abc_123' });
  assert.deepEqual(parseMarumaruLink('play-xyz789'), { id: 'xyz789', url: 'https://www.marumaru-x.com/japanese-song/play-xyz789' });
  assert.deepEqual(parseMarumaruLink('japanese-song/play-abc123'), { id: 'abc123', url: 'https://www.marumaru-x.com/japanese-song/play-abc123' });
  assert.deepEqual(parseMarumaruLink('  evr846xdnm  '), { id: 'evr846xdnm', url: 'https://www.marumaru-x.com/japanese-song/play-evr846xdnm' });
  assert.equal(parseMarumaruLink(''), null);
  assert.equal(parseMarumaruLink('随便输入'), null);
  assert.equal(parseMarumaruLink('https://evil.example.com/steal'), null);
});

test('searchIndex：limit 截断与同分短标题优先', () => {
  const many = {
    songs: [
      ['a', '夜に駆ける～長い題名の別バージョン', ''],
      ['b', '夜に駆ける', ''],
      ['c', '夜に駆ける!', ''],
      ['d', '夜に駆ける', ''],
      ['e', '夜に駆ける', ''],
    ],
  };
  const hits = searchIndex(many, '夜に駆ける', '', 3);
  assert.equal(hits.length, 3);
  // 索引里「夜に駆ける」逐字相等者（b/d/e）应在归一化等价（c）与包含（a）之前
  assert.ok(['b', 'd', 'e'].includes(hits[0].id));
});

test('searchIndex：兼容对象形式条目', () => {
  const idx = { songs: [{ id: 'obj1', title: '夜に駆ける', artist: 'YOASOBI' }] };
  const hits = searchIndex(idx, '夜に駆ける', 'YOASOBI');
  assert.equal(hits.length, 1);
  assert.deepEqual(hits[0], { id: 'obj1', title: '夜に駆ける', artist: 'YOASOBI' });
});
