import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { preview } from './preview.mjs';

const server = preview().listen(0, '127.0.0.1');
const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || undefined });
try {
  for (const width of [390, 840, 1440]) {
    const page = await browser.newPage({ viewport: { width, height: 870 } });
    const errors = [];
    page.setDefaultTimeout(5000);
    page.on('pageerror', error => errors.push(error.message));
    page.on('dialog', dialog => dialog.accept());
    await page.addInitScript(() => {
      const original = window.fetch;
      window.count = 0;
      window.fetch = async (url, options = {}) => {
        const path = new URL(url, location.href).pathname;
        if (!path.startsWith('/api/')) return original(url, options);
        if (path.includes('/auth/')) return Response.json({ user: { id: 'u', username: 'test' }, token: 'fixture' });
        if (path.endsWith('/cloud/audio')) {
          if (options.method && options.method !== 'GET') throw Error('Unexpected upload');
          window.count++;
          if (window.fail) return new Response(null, { status: 404 });
          const headers = { 'Content-Type': 'audio/mpeg' };
          if (!window.noLength) headers['Content-Length'] = 4000;
          return new Response(new ReadableStream({ start(controller) {
            window.send = (size, end) => {
              controller.enqueue(new Uint8Array(size));
              if (end) controller.close();
            };
          } }), { headers });
        }
        return Response.json({ cloud: { sync: false, audio: true }, songs: [] });
      };
    });
    await page.goto('http://127.0.0.1:' + server.address().port);
    await page.waitForSelector('#mdl-controls', { state: 'attached' });
    await page.evaluate(async () => {
      await (await import('/js/auth.js')).login({ username: 'fixture', password: 'fixture' });
      const { api } = await import('/js/api.js');
      for (const id of ['first', 'second']) {
        await api.putSongRaw({ id, title: 'download ' + id, artist: 'demo', lines: [], source: 'local',
          audio: { name: 'sample.mp3', size: id === 'first' ? 4000 : 0, mime: 'audio/mpeg' } });
      }
      await (await import('/js/library.js')).refreshLibrary();
    });
    if (!await page.isVisible('#library')) await page.click('#btn-sidebar');
    await page.fill('#lib-filter', 'download');
    const row = '.lib-item[data-id=first]';
    const btn = row + ' .cache-btn';
    const tick = async (size, label) => {
      await page.evaluate(n => window.send(n), size);
      await page.waitForFunction(text => document.querySelector('.cache-pct')?.textContent === text, label);
    };
    await page.waitForSelector(btn);
    await page.evaluate(() => {
      window.covers = [...document.querySelectorAll('.lib-item .cover')];
      window.more = document.querySelector('[data-id=first] .lib-more');
    });
    await page.click(btn);
    await page.click(row + ' .lib-more');
    await tick(1000, '25%');
    await page.evaluate(async () => {
      const cloud = await import('/js/cloud.js');
      window.shared = cloud.cacheSongAudio('first');
      await (await import('/js/library.js')).refreshLibrary({ background: true });
    });
    await page.waitForTimeout(330);
    await tick(2000, '75%');
    await page.evaluate(() => window.send(1000, true));
    await page.waitForSelector(btn + '.ok');
    const stable = await page.evaluate(async () => ({
      same: window.covers.length === 2 && window.covers.every(c => c.isConnected) && window.more.isConnected,
      expanded: window.more.closest('.lib-item').classList.contains('expanded'),
      count: window.count, shared: await window.shared,
    }));
    assert.deepEqual(stable, { same: true, expanded: true, count: 1, shared: true });
    await page.click(btn);
    await page.waitForSelector(row + ' .st-missing');
    await page.evaluate(() => { window.fail = true; });
    await page.click(btn);
    await page.waitForFunction(() => window.count === 2 && document.querySelector('[data-id=first] .st-missing'));
    await page.evaluate(() => { window.fail = false; window.noLength = true; });
    await page.click(btn);
    await page.waitForFunction(() => window.count === 3);
    await tick(2000, '50%');
    await page.evaluate(() => window.send(2000, true));
    await page.waitForSelector(btn + '.ok');
    await page.click('#lib-download-all');
    await page.waitForFunction(() => window.count === 4);
    await tick(2048, '2 KB');
    await page.evaluate(() => window.send(2048, true));
    await page.waitForSelector('.lib-item[data-id=second] .cache-btn.ok');
    assert.equal(await page.evaluate(() => window.covers.every(c => c.isConnected)), true);
    assert.deepEqual(errors, []);
    console.log('Stable covers/menu, streamed %, deduplication, 404/retry, size fallback and batch bytes passed at', width);
    await page.close();
  }
} finally {
  await browser.close();
  server.close();
}
