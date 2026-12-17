// Isolated profile. No live network requests, credentials or production mutations.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { preview } from './preview.mjs';

const server = preview().listen(0, '127.0.0.1');
const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || undefined });
try {
  for (const width of [390, 840, 1440]) {
    const page = await browser.newPage({ viewport: { width, height: 825 } });
    const errors = [], uploads = [];
    page.on('pageerror', err => errors.push(err.message));
    page.on('dialog', d => d.accept());
    let account = 'owner';
    await page.route('**/*', async route => {
      const req = route.request(), path = new URL(req.url()).pathname;
      if (!path.startsWith('/api/')) {
        return req.url().startsWith('http://127.0.0.1:') ? route.continue() : route.abort();
      }
      const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*',
        'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS' };
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      const reply = json => route.fulfill({ json, headers });
      if (path.includes('/auth/')) return reply({ user: { id: account, username: account, musicdl: account !== 'guest' }, token: 'fixture' });
      if (path.endsWith('/musicdl/search')) return reply({ results: [{ title: 'example', source: 'ccMixter', artist: 'test',
        note: 'CC BY', ticket: '1'.repeat(40), page: 'https://ccmixter.org/' }], failed: [] });
      if (path.endsWith('/musicdl/progress')) return reply({ loaded: 7, total: 10 });
      if (req.method() === 'PUT') uploads.push(path);
      return reply({ cloud: { sync: false }, songs: [] });
    });
    await page.goto('http://127.0.0.1:' + server.address().port);
    await page.waitForSelector('#mdl-controls', { state: 'attached', timeout: 6000 });
    await page.evaluate(async () => {
      const { api } = await import('/js/api.js');
      const song = await api.createSong({ title: 'test song', artist: 'local', lrc: '[00:00.00]test' });
      await (await import('/js/song.js')).openSong(song.id);
      (await import('/js/library.js')).openSongInfo();
    });
    const login = () => page.evaluate(async () => (await import('/js/auth.js')).login({username:'fixture',password:'fixture'}));
    const logout = () => page.evaluate(async () => (await import('/js/auth.js')).logout());
    const info = () => page.evaluate(async () => {
      const { api } = await import('/js/api.js');
      const { state } = await import('/js/state.js');
      const id = state.song.id;
      return { row: JSON.stringify(await api.rawSong(id)), regular: !!await api.getAudioBlob(id),
        private: !!(await import('/js/musicdl-cache.js')).privateInfo(id) };
    });
    assert.equal(await page.isVisible('#mdl-controls'), false);
    await login();
    await page.waitForSelector('#mdl-controls', { timeout: 4000 });
    const before = await info();
    await page.click('#mdl-controls button');
    await page.evaluate(async () => {
      const original = window.fetch;
      const bytes = new Uint8Array(await (await original('/music/0.mp3')).arrayBuffer());
      window.fetch = async (url, options) => {
        if (!String(url).endsWith('/musicdl/download')) return original(url, options);
        await new Promise(resolve => { window.startTransfer = resolve; });
        const stream = new ReadableStream({ start(controller) {
          const n = Math.floor(bytes.length / 2);
          controller.enqueue(bytes.slice(0, n));
          window.finishTransfer = () => { controller.enqueue(bytes.slice(n)); controller.close(); };
        } });
        return new Response(stream, { headers: { 'Content-Length': bytes.length, 'Content-Type': 'audio/mpeg' } });
      };
    });
    await page.waitForSelector('.mdl-result button', { timeout: 5000 });
    assert.equal(await page.evaluate(() => {
      const el = document.querySelector('#dlg-musicdl .dlg-body');
      return el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth;
    }), true);
    await page.click('.mdl-result button');
    await page.waitForFunction(() => document.getElementById('mdl-progress').value === 0.7, null, { timeout: 4000 });
    await page.evaluate(() => window.startTransfer());
    await page.waitForFunction(() => Math.abs(document.getElementById('mdl-progress').value - 0.5) < .01);
    await page.evaluate(() => window.finishTransfer());
    await page.waitForFunction(() => document.querySelector('#audio').duration > 0, null, { timeout: 6000 });
    assert.deepEqual(await info(), { ...before, private: true });
    await logout();
    assert.equal((await info()).private, false);
    assert.equal(await page.getAttribute('#audio', 'src'), null);
    account = 'other';
    await login();
    await page.waitForSelector('#mdl-controls');
    assert.equal((await info()).private, false);
    await logout();
    account = 'guest';
    await login();
    assert.equal(await page.isVisible('#mdl-controls'), false);
    await logout();
    account = 'owner';
    await login();
    await page.waitForSelector('#mdl-controls');
    assert.equal((await info()).private, true);
    await page.locator('#mdl-controls button').filter({ hasText: '移除本机副本' }).click();
    await page.waitForFunction(() => !document.querySelector('#audio').hasAttribute('src'), null, { timeout: 4000 });
    assert.deepEqual(await info(), before);
    assert.deepEqual(uploads, []);
    assert.deepEqual(errors, []);
    console.log('Private audio isolation, playback, sign-out and removal passed at', width);
    await page.close();
  }
} finally {
  await browser.close();
  server.close();
}
