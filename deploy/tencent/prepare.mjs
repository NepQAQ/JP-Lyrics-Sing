// Run in a staged release only, never in the source checkout.
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
const release = process.argv[2];
if (!release || !release.startsWith('/opt/se-no/releases/') || resolve(release) !== release) {
  throw new Error('Expected an absolute release directory under /opt/se-no/releases/');
}
const path = release + '/public/index.html';
const html = await readFile(path, 'utf8');
if (!html.includes('</body>') || html.includes('id="site-icp"')) throw new Error('Expected fresh site HTML');
const footer = '<a id="site-icp" href="https://beian.miit.gov.cn/" target="_blank" rel="noopener noreferrer">苏ICP备2026103692号-1</a>';
const style = `<style>
  html body:not(.focus) { padding-bottom: max(var(--player-safe), calc(16px + env(safe-area-inset-bottom, 0px))) }
  body.focus[data-app="lyrics"] #site-icp { display: none }
  #site-icp {
    position: fixed; bottom: env(safe-area-inset-bottom, 0px); left: 50%; transform: translateX(-50%);
    white-space: nowrap; color: var(--text-2); font: 11px/16px var(--font); text-decoration: none;
  }
  #site-icp:hover { text-decoration: underline }
</style>`;
await writeFile(path, html.replace('</head>', style + '\n</head>').replace('</body>', footer + '\n</body>'));
