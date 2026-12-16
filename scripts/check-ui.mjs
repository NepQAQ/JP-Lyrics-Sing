// Run in a new browser profile. No production requests or remote mutations.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { preview } from './preview.mjs';

const server = preview().listen(0, '127.0.0.1');
let browser;
try {
  browser = await chromium.launch({ executablePath:process.env.CHROME_BIN || undefined });
  const page = await browser.newPage({ viewport:{width:390,height:844}, hasTouch:true, reducedMotion:'reduce' });
  const errors = [];
  page.on('pageerror', e => errors.push(String(e.stack)));
  page.on('console', m => { if (m.type()==='error' && !m.text().includes('Failed to load resource')) errors.push(m.text()); });
  const origin = 'http://127.0.0.1:' + server.address().port;
  await page.route('**/*', route => route.request().url().startsWith(origin+'/') ? route.continue() : route.abort());
  page.setDefaultTimeout(6000);
  const click = selector => page.locator(selector).first().click();
  const check = async (width,height) => {
    await page.setViewportSize({width,height});
    await page.waitForFunction(() => document.body.classList.contains('sidebar-open') === (innerWidth>=700));
    await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
    const overflow = await page.evaluate(() => [...document.querySelectorAll('.topbar,.player,.main,.app-tabs,.stage-tools,.lib-item,.player-main,.pr-toolbar,.vb-toolbar,.dlg[open] .dlg-body,#lyrics,#vocab,#practice')]
      .filter(el=>el.clientWidth && (el.scrollWidth>el.clientWidth+2 || el.getBoundingClientRect().right>innerWidth+1))
      .map(el=>[el.className,el.scrollWidth,el.clientWidth]));
    assert.deepEqual(overflow,[],width+' × '+height+' 溢出 '+JSON.stringify(overflow));
  };
  const paused = () => page.locator('#audio').evaluate(a=>a.paused);
  const time = () => page.locator('#audio').evaluate(a=>a.currentTime);
  const choose = async id => {
    if (!await page.isVisible('#library')) await click('#btn-sidebar');
    await click('[data-id="'+id+'"] .lib-title');
    await page.waitForFunction(id=>localStorage.getItem('jls-last-song')===id,id);
  };
  await page.goto(origin);
  await page.waitForSelector('.line.active');
  assert.equal(await page.locator('.lib-item').count(),6);
  await page.waitForFunction(()=>document.querySelector('#audio').readyState>=2);
  const brand = page.locator('.brand-logo');
  await brand.evaluate(img => img.decode());
  assert.equal(await brand.getAttribute('alt'), 'SE-NO!');
  const logoSize = await brand.boundingBox();
  const selectTheme = async theme => {
    await click('#btn-theme');
    await click('.theme-opt[data-theme="'+theme+'"]');
  };
  const nightLogo = () => brand.evaluate(img => getComputedStyle(img).filter.includes('brand-night'));
  await selectTheme('dark');
  assert.equal(await nightLogo(), true);
  await page.emulateMedia({colorScheme:'dark'});
  await selectTheme('light');
  assert.equal(await nightLogo(), false);
  await selectTheme('auto');
  assert.equal(await nightLogo(), true);
  await page.emulateMedia({colorScheme:'light'});
  assert.equal(await nightLogo(), false);
  await selectTheme('dusk');
  assert.equal(await nightLogo(), true);
  assert.deepEqual(await brand.boundingBox(), logoSize);
  console.log('✓ SE-NO! 字标跟随主题和系统模式切换，尺寸保持不变');
  async function checkTabs() {
    await page.waitForFunction(() => {
      const groups = [...document.querySelectorAll('.lt-seg')].filter(g=>g.offsetWidth);
      return groups.length>=2 && groups.every(g=>{
        const pill = g.querySelector('.lt-ind').getBoundingClientRect();
        const current = g.querySelector('button.active,label:has(input:checked)')?.getBoundingClientRect();
        return current && ['top','bottom','left','right'].every(k=>Math.abs(pill[k]-current[k])<=1);
      });
    });
  }
  async function checkFrame() {
    await checkTabs();
    const {radius,gap} = await page.evaluate(()=>{
      const box = document.querySelector('#lyrics');
      const line = box.querySelector('.line.active');
      const outer = parseFloat(getComputedStyle(box).borderRadius);
      const inner = parseFloat(getComputedStyle(line).borderRadius);
      return {radius:inner,gap:outer-inner-parseFloat(getComputedStyle(box).paddingLeft)-1};
    });
    assert.ok(radius>=12);
    assert.equal(gap,0);
  }
  async function checkFilter() {
    const group = page.locator('.lib-filter-row');
    await click('#lib-filter');
    for(const id of ['lib-filter','lib-lang']) {
      if(id==='lib-lang') await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(()=>document.activeElement.id),id);
      assert.ok(await group.evaluate(el=>el.matches(':focus-within')));
      const inner = await page.locator('#'+id).evaluate(el=>{
        const css=getComputedStyle(el);
        return [css.outlineStyle,css.boxShadow,css.borderTopWidth];
      });
      assert.deepEqual(inner,['none','none','0px']);
    }
  }
  async function openPicker(selector) {
    const field=page.locator(selector).first();
    await field.tap();
    await page.waitForSelector('select:open');
    const issue=await field.evaluate(el=>{
      const picker=getComputedStyle(el,'::picker(select)');
      const option=el.options[0].getBoundingClientRect();
      if (picker.appearance!=='base-select' || parseFloat(picker.borderRadius)<12) return '未使用圆角列表';
      if (el.scrollWidth>el.clientWidth+1) return '收起时文字溢出';
      if (option.left<0 || option.right>innerWidth || option.height<40) return '超出屏幕或触控目标过小';
      return '';
    });
    assert.equal(issue,'',selector+' '+issue);
  }
  async function dismissPicker(selector) {
    await openPicker(selector);
    await page.keyboard.press('Escape');
    await page.waitForSelector('select:open',{state:'hidden'});
  }
  async function checkSettings() {
    await page.emulateMedia({reducedMotion:'no-preference'});
    await click('#btn-settings');
    await checkTabs();
    const option = (key,value) => '#settings label:has([data-set="'+key+'"]'+(value?'[value="'+value+'"]':'')+')';
    const set = (key,value) => click(option(key,value));
    const highlight = await page.locator('#settings .seg label span, #settings .chk').evaluateAll(els =>
      els.map(el=>getComputedStyle(el).webkitTapHighlightColor));
    assert.ok(highlight.length && highlight.every(color=>color==='rgba(0, 0, 0, 0)'),'设置触摸标签不应带系统蓝色高亮');
    const moving = await page.locator(option('wordStyle','box')).evaluate(label=>{
      label.click();
      return label.parentNode.querySelector('.lt-ind').getAnimations().map(a=>a.transitionProperty);
    });
    assert.ok(moving.includes('left') && moving.includes('right'));
    await checkTabs();
    const readings = page.locator('.line.active .jp rt');
    assert.match((await readings.allTextContents()).join(''),/[ぁ-ゖ]/);
    const checkBounds = async () => {
      const inside = await readings.evaluateAll(all=>all.length && all.every(rt=>{
        const box = rt.closest('.w').getBoundingClientRect();
        const text = rt.getBoundingClientRect();
        return text.height>0 && text.top>=box.top+1 && text.left>=box.left && text.right<=box.right && text.bottom<=box.bottom;
      }));
      assert.ok(inside,'注音应完整落在单词框内');
    };
    await checkBounds();
    await set('showFurigana');
    await set('romajiOnKana');
    assert.ok((await readings.allTextContents()).every(t=>/^[a-z'-]+$/.test(t)));
    await checkBounds();
    await set('layout','inline');
    await set('wordStyle','tint');
    await page.locator('#settings [data-set=fontKa]').fill('1.8');
    await checkTabs();
    await checkBounds();
    await check(840,800);
    await checkTabs();
    assert.ok(await page.isVisible('#settings:not(.pop-anim)'));
    await set('romajiOnKana');
    await checkBounds();
    await page.locator('#settings [data-set=fontKa]').fill('1');
    await set('layout','stack');
    await set('wordStyle','none');
    await click('#btn-settings');
    await page.emulateMedia({reducedMotion:'reduce'});
  }
  await checkSettings();
  console.log('✓ 设置选中块滑动、罗马音切换、边框与底色内的注音');
  await check(1280,862);
  await click('[data-view=read]');
  await checkFilter();
  await checkFrame();
  await check(840,800);
  await checkFrame();
  await check(390,844);
  await checkFrame();
  await click('#btn-sidebar');
  await checkFilter();
  await dismissPicker('#lib-lang');
  await page.waitForSelector('.current .du-eq');
  await click('#lib-close');
  await click('[data-view=sing]');
  await openPicker('#rate-select');
  await page.tap('#rate-select option[value="1.25"]');
  assert.equal(await page.textContent('#rate-label'),'1.25×');
  await openPicker('#rate-select');
  await page.tap('#rate-select option[value="1"]');
  console.log('✓ 搜索与语种单一焦点框、阅读圆角和 DawnUI 标签定位');
  await click('#btn-play');
  await page.waitForFunction(()=>document.querySelector('#audio').currentTime > .15);
  const first = await time();
  await check(840,800);
  assert.ok((await time())>=first && !await paused());
  await check(380,850);
  assert.ok(!await paused());
  await click('#btn-play');
  await click('#btn-next');
  await page.waitForFunction(()=>document.querySelector('.line.active')?.dataset.idx==='1');
  await click('#btn-loop');
  await page.waitForSelector('#btn-loop.active');
  await click('#btn-loop');
  if (!await paused()) await click('#btn-play');
  await click('#btn-multi');
  await click('.line[data-idx="1"] .jp');
  await check(815,820);
  assert.equal(await page.locator('.line.sel').count(),1);
  await click('#btn-multi');
  console.log('✓ 音频、切句、循环、折叠连续性与选区');
  for (const size of [[320,680],[360,800],[412,915],[699,820],[700,820],[760,740],[920,450],[1024,768],[1440,900]]) await check(...size);
  await check(390,844);
  await click('[data-view=read]');
  await click('[data-idx="0"] [data-act=edit]');
  await check(390,844);
  await dismissPicker('#le-words .whl');
  await dismissPicker('#le-words .wtone');
  const original = await page.inputValue('#le-zh');
  await page.fill('#le-zh','测试翻译');
  await click('#le-save');
  await page.waitForSelector('#dlg-line',{state:'hidden'});
  await click('#btn-more');
  await click('[data-cmd=history]');
  page.once('dialog', d=>d.accept());
  await click('#hist-list .btn');
  await page.waitForFunction(t=>document.querySelector('[data-idx="0"] .zh')?.textContent===t,original);
  await click('#hist-close');
  await click('[data-view=sing]');
  await click('#btn-focus');
  assert.ok(!await page.isVisible('.topbar'));
  await click('#btn-focus');
  await click('#btn-player-ellipsis');
  await click('button[data-source=timer]');
  await click('button[data-source=audio]');
  await click('#btn-player-ellipsis');
  console.log('✓ 视口边界、阅读、行编辑、撤销、专注与音源切换');
  await click('.app-tabs [data-app=vocab]');
  await page.waitForSelector('.vb-row');
  await check(360,800);
  await dismissPicker('#vb-sort');
  await dismissPicker('#vb-scope');
  await click('.app-tabs [data-app=practice]');
  await page.waitForSelector('#pr-card');
  await check(320,680);
  await dismissPicker('#pr-voice');
  await openPicker('#pr-scope');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  assert.equal(await page.inputValue('#pr-scope'),'all');
  await page.waitForSelector('#pr-card');
  console.log('✓ 语种、倍速、编辑、单词本与练习下拉框，触摸选择、方向键和 Esc');
  assert.ok(!await page.isVisible('.player'));
  await check(390,844);
  await page.emulateMedia({reducedMotion:'no-preference'});
  const stable = await page.locator('#pr-card').evaluate(async card=>{
    const view = document.querySelector('#practice');
    const width = view.clientWidth;
    const height = view.scrollHeight;
    card.click();
    const flip = card.querySelector('.pr-inner').getAnimations().find(a=>a.transitionProperty==='transform');
    if (!flip) return false;
    while (flip.playState==='running') {
      await new Promise(requestAnimationFrame);
      if (view.clientWidth!==width || view.scrollHeight!==height) return false;
    }
    return card.classList.contains('flipped');
  });
  assert.ok(stable,'翻转时不应撑大练习页或引入滚动条');
  const cardFits = async () => page.evaluate(()=>{
    const find = s=>document.querySelector(s);
    const view = find('#practice');
    const card = find('#pr-card').getBoundingClientRect();
    const review = find('#pr-review').getBoundingClientRect();
    const back = find('#pr-back');
    const height = card.height;
    const fill = document.createElement('p');
    fill.textContent = '练习卡片长篇释义与出处歌词。'.repeat(160);
    back.append(fill);
    back.scrollTop = 0;
    const top = back.firstElementChild.getBoundingClientRect().top;
    back.scrollTop = back.scrollHeight;
    const ok = card.height > 60 && card.top >= find('.pr-toolbar').getBoundingClientRect().bottom
      && card.bottom <= review.top && review.bottom <= view.getBoundingClientRect().bottom
      && view.scrollHeight <= view.clientHeight + 1 && find('#pr-card').getBoundingClientRect().height === height
      && top >= card.top && back.scrollTop > 0 && fill.getBoundingClientRect().bottom <= card.bottom + 1;
    fill.remove();
    return ok;
  });
  await page.emulateMedia({reducedMotion:'reduce'});
  for (const [w,h] of [[390,650],[764,610],[720,360]]) {
    await check(w,h);
    if (w>=700) await click('#btn-sidebar');
    assert.ok(await cardFits(),w+'×'+h+' 练习页内容应在卡面内滚动');
    await click('#btn-player-expand');
    assert.ok(await cardFits(),w+'×'+h+' 展开播放条后应保留操作按钮');
    await click('#btn-player-collapse');
    if (w>=700) await click('#btn-sidebar');
  }
  console.log('✓ 内外屏与横屏下的固定卡面、长释义、播放器收放');
  await check(840,805);
  await click('#pr-next');
  await click('.app-tabs [data-app=lyrics]');
  assert.ok(await page.isVisible('.player'));
  await choose('studio-2');
  await page.waitForSelector('.lang-en .ipa-line');
  await choose('studio-4');
  await page.waitForSelector('.lang-ko .ro:not(.empty)');
  await choose('studio-0');
  await page.waitForSelector('.line .jp ruby');
  console.log('✓ 单词本、翻卡、切题、播放条恢复、三种语言');
  const winner = await page.evaluate(async()=>{
    const {api} = await import('/js/api.js');
    const {openSong} = await import('/js/song.js');
    const {state} = await import('/js/state.js');
    const original = api.song;
    let release;
    const gate = new Promise(resolve=>{ release=resolve; });
    api.song = async id => { if (id==='studio-1') await gate; return original(id); };
    try {
      const first = openSong('studio-1');
      await openSong('studio-3');
      release();
      await first;
      return state.song.id;
    } finally { api.song = original; }
  });
  assert.equal(winner,'studio-3');
  await choose('studio-0');
  await check(390,844);
  await click('#btn-edit-mode');
  await page.tap('.line[data-idx="0"] .jp [data-wi="0"]');
  await page.tap('#wt-range');
  await page.tap('.line[data-idx="0"] .jp [data-wi="1"]');
  assert.equal(await page.locator('.jp .w.selected').count(),2);
  assert.ok(await page.isEnabled('#wt-merge'));
  await click('#btn-edit-mode');
  console.log('✓ 快速切歌的乱序响应与触屏跨词选择');
  await page.waitForFunction(()=>document.querySelector('#audio').readyState>=2);
  await click('#btn-more');
  await click('#more-menu [data-cmd=tapsync]');
  await page.locator('#audio').evaluate(a=>{a.currentTime=1;});
  await page.tap('#btn-tap');
  await page.tap('#btn-tap-done');
  await page.waitForFunction(async()=>{
    const {state} = await import('/js/state.js');
    return state.song?.syncInfo?.source==='手动打轴' && state.song.lines[0].wordTiming?.[0].starttime===1000
      && state.song.lines[1].wordTiming?.[0].starttime===5000;
  });
  await click('#btn-more');
  await click('#more-menu [data-cmd=history]');
  page.once('dialog',d=>d.accept());
  await click('#hist-list .btn');
  await page.waitForFunction(async()=>{
    const {state} = await import('/js/state.js');
    return state.song?.syncInfo?.source==='练习节拍' && state.song.lines[0].wordTiming?.[0].starttime===0;
  });
  await click('#hist-close');
  console.log('✓ 触屏打点、局部保存、保留逐字信息与整次撤销');
  await check(390,844);
  await click('#btn-sidebar');
  await click('.sidebar [data-cmd=import]');
  await page.fill('#imp-title','本地回归测试');
  await page.fill('#imp-lrc','青い空を見ていた\n春の風が吹く');
  await click('#imp-submit');
  await page.waitForFunction(()=>document.querySelector('#song-title').textContent==='本地回归测试');
  await page.waitForSelector('.line .jp ruby',{timeout:25000});
  assert.equal(await page.getAttribute('body','data-source'),'timer');
  await click('#btn-edit-mode');
  await click('.line .jp .w');
  await page.waitForSelector('#word-toolbar');
  await click('#btn-edit-mode');
  await click('#btn-play');
  await page.waitForFunction(()=>document.querySelector('#seek').valueAsNumber>0);
  await click('#btn-play');
  await page.reload();
  await page.waitForFunction(()=>document.querySelector('#song-title').textContent==='本地回归测试');
  const records = await page.evaluate(async()=>{
    const {api} = await import('/js/api.js');
    const [{id,lines}] = await api.rawSongs();
    const line = lines[0];
    await api.patchLines(id,[{id:line.id,zh:'手工',wordsEdited:true}]);
    const result = await api.patchLines(id,[{id:line.id,expectedText:line.text,zh:'机翻'}],{guard:'translation'});
    const analysis = await api.patchLines(id,[{id:line.id,expectedText:line.text,words:null}],{guard:'analysis'});
    return [(await api.rawSongs()).length,result.updated.length,analysis.updated.length,(await api.song(id)).lines[0].zh];
  });
  assert.deepEqual(records,[1,0,0,'手工']);
  console.log('✓ 导入、词典、计时器、刷新持久化、后台写入保护与示例隔离');
  const undo = await page.evaluate(async()=>{
    const {api} = await import('/js/api.js');
    const song = await api.song('studio-0');
    await api.replaceLyrics(song.id,{lrc:'달빛 아래 함께 걸어요',source:'local',sourceId:'test'});
    const changed = await api.song(song.id);
    const [edit] = await api.history(song.id);
    await api.revert(song.id,edit.id);
    const restored = await api.song(song.id);
    return [changed.lang,restored.lang,restored.lyricSource,restored.syncInfo,restored.lines[0].text,restored.timeline];
  });
  assert.deepEqual(undo,['ko','ja',null,{source:'练习节拍'},'星降る夜に君と','synced']);
  console.log('✓ 全文撤销恢复语种、来源、原文及时间轴');
  await click('#btn-more');
  await click('#more-menu [data-cmd=search]');
  await click('#dlg-search .sr-tab[data-src=library]');
  await page.waitForSelector('.sr-tabs.lt-seg .lt-ind');
  await check(320,680);
  await click('#dlg-search .dlg-head button');
  await check(390,844);
  await click('#btn-more');
  await click('#more-menu [data-cmd=playlist]');
  await dismissPicker('#pl-list-sort');
  await page.selectOption('#pl-list-sort','most');
  await page.fill('#pl-create-name','测试歌单');
  await click('#pl-create-form button');
  await page.waitForFunction(()=>document.querySelector('#pl-manage-list').innerText.includes('测试歌单'));
  await check(390,844);
  console.log('✓ 外屏新建本地歌单');
  await page.waitForSelector('#dlg-playlist',{state:'hidden'});
  await click('#btn-sidebar');
  await dismissPicker('#pl-sort');
  await page.selectOption('#pl-sort','artist');
  await page.waitForFunction(()=>JSON.parse(localStorage.getItem('jls-settings')).playlists.some(p=>p.sortMode==='artist'));
  await click('#playlist-bar .pl-chip');
  await page.waitForFunction(()=>document.querySelector('#pl-sort').value==='manual');
  await page.selectOption('#pl-sort','title');
  assert.equal(await page.locator('#lib-list .drag-handle').count(),0);
  assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('jls-settings')).playlistListSort),'most');
  await page.selectOption('#pl-sort','manual');
  await click('.sidebar [data-cmd=import]');
  await page.setInputFiles('#imp-files',{name:'测试.lrc',mimeType:'text/plain',buffer:Buffer.from('[00:01.00]テスト')});
  await dismissPicker('.imp-kind');
  console.log('✓ 歌单排序和动态生成的导入类型下拉框');
  assert.deepEqual(errors,[]);
  await page.close();

  // Separate local profile: no remote requests or modifications to a real library.
  const phone = await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true});
  phone.setDefaultTimeout(8000);
  phone.on('pageerror', e=>errors.push(e.message));
  await phone.route('**/*', route=>route.request().url().startsWith(origin+'/') ? route.continue() : route.abort());
  await phone.goto(origin);
  await phone.waitForSelector('.line.active');
  for (const width of [390,840]) {
    await phone.setViewportSize({width,height:844});
    await phone.waitForFunction(()=>document.body.classList.contains('sidebar-open')===(innerWidth>=700));
    for (let i=0;i<2;i++) {
      const animated = await phone.evaluate(async()=>{
        const side = document.querySelector('#library');
        const button = side.inert || innerWidth>=700 ? '#btn-sidebar' : '#lib-close';
        document.querySelector(button).click();
        const slide = side.getAnimations().find(a=>a.transitionProperty==='transform');
        if (!slide) return false;
        await slide.finished;
        return side.inert === (getComputedStyle(side).visibility==='hidden');
      });
      assert.ok(animated,'曲库在内外屏均应有展开和收起动画');
    }
    for (const action of ['collapse','expand']) {
      const ok = await phone.evaluate(async action=>{
        const slot = document.querySelector('.player-slot');
        const height = slot.offsetHeight;
        document.querySelector('#btn-player-'+action).click();
        const slide = slot.getAnimations().find(a=>a.transitionProperty==='grid-template-rows');
        if (!slide) return false;
        await slide.finished;
        return height !== slot.offsetHeight && slot.inert === (action==='collapse')
          && (slot.offsetHeight===0) === slot.inert;
      },action);
      assert.ok(ok,'播放器在内外屏均应有展开和收起动画');
    }
  }
  await phone.setViewportSize({width:390,height:844});
  await phone.evaluate(async()=>{
    const {api} = await import('/js/api.js');
    const notes = {};
    for (let i=0;i<3000;i++) notes['単語'+i] = {kana:'たんご',starred:true};
    await api.saveSettings({vocabNotes:notes});
  });
  await phone.tap('.app-tabs [data-app=vocab]');
  await phone.waitForSelector('.vb-row');
  const worker = phone.waitForEvent('worker', w=>w.url().endsWith('/vocab-worker.js'));
  await phone.selectOption('#vb-scope','starred');
  await worker;
  await phone.waitForFunction(()=>document.querySelector('#vb-count').textContent.startsWith('3000 '));
  assert.ok(await phone.locator('.vb-row').count()<=36);
  await phone.evaluate(()=>{const view=document.querySelector('#vocab'); view.scrollTop=view.scrollHeight;});
  const last = phone.locator('[data-t="単語2999"] input.vb-mean');
  await last.fill('末尾测试');
  await phone.evaluate(()=>document.querySelector('#vocab').scrollTop=0);
  await phone.fill('#vb-filter','単語2999');
  await phone.waitForFunction(()=>document.querySelector('#vb-count').textContent.startsWith('1 '));
  assert.equal(await last.inputValue(),'末尾测试');
  await phone.waitForFunction(()=>JSON.parse(localStorage.getItem('jls-settings')).vocabNotes['単語2999'].meaning==='末尾测试');
  await phone.tap('.app-tabs [data-app=lyrics]');
  assert.equal(await phone.locator('.vb-row').count(),0);
  assert.deepEqual(errors,[]);
  console.log('✓ 内外屏曲库动画、三千个收藏词的后台统计、滚动、搜索及编辑保存');
  const toggle = phone.locator('#estimate-word-option input');
  await phone.evaluate(async()=>{
    const {state} = await import('/js/state.js');
    const {renderSong,applyDisplayClasses} = await import('/js/render.js');
    const {player,syncHighlight} = await import('/js/player.js');
    const {updateSongHeader} = await import('/js/song.js');
    Object.assign(state.settings,{viewMode:'sing',songLang:'ja',layout:'stack',showRomaji:true});
    Object.assign(player,{mode:'timer',timerRunning:false,timerBase:.4});
    const words = [{t:'空',k:'そら',r:'sora'},{t:'色',k:'いろ',r:'iro'}];
    state.song = {id:'highlight-test',timeline:'synced',lines:[
      {text:'空色',words,time:0},
      {text:'空色',words,time:4,wordTiming:[{text:'空',starttime:4000,endtime:5000},{text:'色',starttime:5000,endtime:6000}]},
    ]};
    applyDisplayClasses();
    renderSong();
    updateSongHeader();
    syncHighlight();
  });
  assert.ok(await toggle.isVisible() && !await toggle.isChecked());
  const unfilled = phone.locator('.line.active :is(.jp,.ro) .kc:not(.sung)');
  assert.equal(await unfilled.count(),0);
  assert.equal(await phone.locator('.line.active .jp .kc.sung').count(),2);
  assert.equal(await phone.locator('.line.active .singing').count(),0);
  await toggle.check();
  assert.ok(await unfilled.count()>0);
  assert.equal(await phone.locator('.line.active .singing').count(),1);
  assert.equal(await phone.evaluate(()=>JSON.parse(localStorage.getItem('jls-settings')).estimateWordHighlight),true);
  await toggle.uncheck();
  assert.equal(await unfilled.count(),0);
  await phone.evaluate(async()=>{
    const {player,syncHighlight}=await import('/js/player.js');
    player.timerBase=5.1;
    syncHighlight();
  });
  assert.equal(await phone.locator('.line.active .jp .kc.sung').count(),1);
  await phone.emulateMedia({reducedMotion:'no-preference'});
  const underline = await phone.evaluate(async()=>{
    const {player,syncHighlight}=await import('/js/player.js');
    const next = document.querySelector('.line.active .jp .w:not(.singing)');
    next.getBoundingClientRect();
    player.timerBase=4.4;
    syncHighlight();
    const css = getComputedStyle(next);
    return [next.classList.contains('singing'),css.backgroundImage!=='none',css.backgroundPositionY,
      next.getAnimations().some(a=>a.transitionProperty?.startsWith('background-position'))];
  });
  assert.deepEqual(underline,[true,true,'100%',false],'切词首帧底线应直接贴底，不从上方滑入');
  await phone.evaluate(async()=>{
    const {state}=await import('/js/state.js');
    const {updateSongHeader}=await import('/js/song.js');
    state.song.lines.shift();
    updateSongHeader();
  });
  assert.ok(await toggle.isHidden());
  console.log('✓ 默认整行高亮、即时切换与保存、保留精确逐字时间及自动隐藏复选框');
  for (const width of [390,1280]) {
    await phone.setViewportSize({width,height:844});
    const issues = await phone.evaluate(async()=>{
      const {state} = await import('/js/state.js');
      const {applyDisplayClasses,renderSong} = await import('/js/render.js');
      const {player,syncHighlight} = await import('/js/player.js');
      const issues = [];
      function show(line, options) {
        Object.assign(state.settings,{viewMode:'sing',showFurigana:true,showRomaji:true,wordStyleLongOnly:false,estimateWordHighlight:true},options);
        Object.assign(player,{mode:'timer',timerRunning:false,timerBase:.1});
        state.song = {lines:[line],timeline:'synced'};
        applyDisplayClasses();
        renderSong();
        syncHighlight();
        return line._el.querySelector('.jp');
      }
      const timed = {
        text:'光の中へ', time:0, roma:'hi ka ri no na ka e',
        words:[{t:'光の',k:'ひかりの',r:'hikari no'},{t:'中へ',k:'なかへ',r:'naka e'}],
        wordTiming:[{text:'光の',starttime:0,endtime:700},{text:'中へ',starttime:1000,endtime:1800}]
      };
      show(timed,{songLang:'ja',layout:'stack'});
      player.timerBase=.8;
      syncHighlight();
      const ro=timed._el.querySelector('.ro');
      const gap=ro.querySelector('.ro-rest');
      if (!gap || gap.getBoundingClientRect().width<=parseFloat(getComputedStyle(ro).fontSize)
          || ro.textContent!==timed.roma || ro.querySelectorAll('.ro-phrase .kc.sung').length!=='hi ka ri no'.length
          || ro.scrollWidth>ro.clientWidth+1) issues.push('罗马音休止间距或分组高亮不正确');
      for (const layout of ['stack','inline']) {
        for (const wordStyle of ['box','tint']) for (const fontKa of [1,1.8]) {
          const jp = show({time:0,text:'踊りzodiac',words:[{t:'踊り',k:'おどり',r:'odori'},{t:'zodiac'}]},
            {songLang:'ja',layout,wordStyle,fontKa,romajiOnKana:true});
          const [ja,en] = [...jp.querySelectorAll('.w')].map(w=>w.getBoundingClientRect());
          if (Math.abs(ja.height-en.height)>.5 || Math.abs(ja.top-en.top)>.5) issues.push([layout,wordStyle,fontKa,ja.height,en.height]);
          if (!jp.querySelector('.w.singing')) issues.push('估算时未标出当前词');
        }
        for (const songLang of ['en','ko']) {
          const jp = show({time:0,text:'编曲 Arranger 温菁 /张迦南 편곡'},{layout,songLang});
          const han = [...jp.querySelectorAll('.w-p .kc')].filter(ch=>/[一-龥]/.test(ch.textContent));
          for (const [start,end] of [[0,1],[2,3],[4,6]]) {
            const a=han[start].getBoundingClientRect(), b=han[end].getBoundingClientRect();
            if (Math.abs(a.top-b.top)>.5 || a.left>=b.left) issues.push([layout,songLang,start]);
          }
          if (jp.scrollWidth>jp.clientWidth+1) issues.push([layout,songLang,'overflow']);
        }
      }
      return issues;
    });
    assert.deepEqual(issues,[],width+' 混排歌词异常 '+JSON.stringify(issues));
  }
  console.log('✓ 日英注音框等高、英韩模式中文横排及当前词高亮');
} finally {
  await browser?.close();
  server.close();
}
