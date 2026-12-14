// Run all writes on a throwaway loopback origin. No real accounts or remote APIs.
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import { preview } from './preview.mjs';

const server = preview().listen(0,'127.0.0.1');
await new Promise(done => server.once('listening',done));
const origin = 'http://127.0.0.1:' + server.address().port + '/';
const browser = await chromium.launch({ executablePath:process.env.CHROME_BIN || undefined });
try {
  const context = await browser.newContext({hasTouch:true,isMobile:true,viewport:{width:692,height:763}});
  const errors = [], workers = [];
  context.on('weberror', e => errors.push(e.error().message));
  await context.route('**/*', r => r.request().url().startsWith(origin) && !r.request().url().includes('/api/') ? r.continue() : r.abort());
  const page = await context.newPage();
  page.on('worker', w => workers.push(w.url().split('/').pop()));
  await page.goto(origin);
  await page.waitForSelector('.lib-item.current',{state:'attached'});
  const test = await page.evaluate(async () => {
    const {api} = await import('./js/api.js');
    const a = await import('./js/analyzer.js');
    const sizes = [(await api.songs()).length,(await api.cloudCatalog()).length];
    await api.putSongRaw({id:'unit-test',title:'one',lines:[],audio:{size:1000,name:'x',mime:'audio/mpeg'}});
    const put = (await api.cloudCatalog()).find(x => x.id === 'unit-test');
    await api.patchSong('unit-test',{title:'two'});
    const edit = (await api.songs()).find(x => x.id === 'unit-test').title;
    await api.deleteSong('unit-test');
    const after = (await api.songs()).length;
    let beats = 0;
    const timer = setInterval(() => beats++,16);
    const [forms,titles,line] = await Promise.all([
      a.dictionaryForms(['食べた','触った']), a.titleReadingsFor(['日本語']),
      a.analyzeText('空',{ruby:'<ruby>空<rt>から</rt></ruby>'})
    ]);
    a.setUserDict({'青空':{k:'あおいそら',fixed:true}});
    const custom = await a.analyzeText('青空');
    clearInterval(timer);
    return {sizes,put,edit,after,forms,titles,line,custom,beats,main:!!window.kuromoji};
  });
  assert.deepEqual(test.sizes,[6,0]);
  assert.equal(test.after,6);
  assert.equal(test.edit,'two');
  assert.equal(test.put.audio.size,1000);
  assert.equal(test.put.lines,undefined);
  assert.equal(test.forms[0].base,'食べる');
  assert.equal(test.titles[0],'ニホンゴ');
  assert.equal(test.line[0].k,'から');
  assert.equal(test.custom[0].k,'あおいそら');
  assert.ok(test.beats>1);
  assert.equal(test.main,false);
  assert.equal(workers.filter(w => w==='analysis-worker.js').length,1);
  assert.equal(workers.filter(w => w==='catalog-worker.js').length,1);
  console.log('✓ 曲库更新、词典后台解压、原形、读音和自定义注音');

  const other = await context.newPage();
  await other.addInitScript(() => { window.Worker = undefined; });
  await other.goto(origin);
  await other.waitForSelector('.lib-item.current',{state:'attached'});
  await page.evaluate(async () => (await import('./js/api.js')).api.songs());
  await other.evaluate(async () => (await import('./js/api.js')).api.putSongRaw({id:'other',title:'test',lines:[]}));
  await page.waitForFunction(async () => (await (await import('./js/api.js')).api.songs()).some(s=>s.id==='other'),null,{timeout:2500});
  assert.equal(await other.evaluate(async () => (await (await import('./js/analyzer.js')).dictionaryForms(['食べた']))[0].base),'食べる');
  assert.deepEqual(errors,[]);
  console.log('✓ 跨标签页曲库失效与禁用 Worker 时的回退');
} finally {
  await browser.close();
  server.close();
}
