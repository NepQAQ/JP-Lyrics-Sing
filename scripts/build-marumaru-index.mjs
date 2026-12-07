// 构建 Marumaru 站内歌曲离线索引：public/data/marumaru-index.json
//
// 背景：上游 marumaru-x.com 的站内搜索已改为 Google CSE 宿主页，服务端搜索接口
// （/japanese-song/search-all/<q>）不再返回歌曲卡片，worker 的抓取搜索永远 0 结果。
// 但列表页 https://www.marumaru-x.com/japanese-song/new/<page>（路径分页，?page= 无效）
// 可以完整枚举全站目录（各分类 total 之和 = /new 的 data-total），且带卡片标题/歌手。
//
// 本脚本把 1..N 页全部抓下来，解析成紧凑 JSON，供前端 public/js/mmaru-index.js
// 本地模糊匹配。worker 的旧搜索路径保留作兜底，上游若恢复即自然生效。
//
// 用法：node scripts/build-marumaru-index.mjs [--pages=40] [--out=path] [--concurrency=5]
//   --pages          只抓前 N 页（增量调试）
//   --out            输出文件路径（默认 public/data/marumaru-index.json）
//   --concurrency    并发抓取页数（默认 5）
//
// 注意：仓库刻意不提供 package.json / npm run index:marumaru ——
// Cloudflare Workers Builds 检测到 package.json 后构建会失败（部署命令之外
// 还会走 npm 项目流程），保持纯静态 + wrangler 的仓库形态才能正常部署。
// 需要重建索引时直接运行上面的 node 命令即可。
//
// 抓取策略：普通 Chrome UA + Accept-Language: ja-JP（与 worker MARUMARU_HEADERS 一致），
// 并发 5、页间小抖动延迟、失败退避重试 2 次、单请求 30s 超时。
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASE = 'https://www.marumaru-x.com';
const OUT_DEFAULT = join(ROOT, 'public', 'data', 'marumaru-index.json');

const args = new Map(process.argv.slice(2).map((a) => {
  const m = a.match(/^--([a-z-]+)=(.*)$/i);
  return m ? [m[1].toLowerCase(), m[2]] : [a.toLowerCase(), '1'];
}));
const PAGES_LIMIT = Number(args.get('pages') || 0) || 0;
const OUT = args.get('out') || OUT_DEFAULT;
const CONCURRENCY = Math.max(1, Math.min(8, Number(args.get('concurrency') || 5)));

const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'ja-JP,ja;q=0.9',
};

// 与 worker/src/index.js 的 decodeHtmlEntities 保持同一套常见实体
function decodeEntities(s) {
  return String(s || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

// 卡片结构（与 worker parseMarumaruSearchHtml 的探测结论一致）：
//   <h2 class="card-title ..."><a href="japanese-song/play-xxx" title="歌名">…</a></h2>
//   <h3 class="card-subtitle ...">歌手</h3>
const ROW_RE = /<h2[^>]*class="[^"]*card-title[^"]*"[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*title="([^"]*)"[^>]*>[\s\S]*?<\/a>\s*<\/h2>\s*<h3[^>]*class="[^"]*card-subtitle[^"]*"[^>]*>([\s\S]*?)<\/h3>/g;
const ID_RE = /japanese-song\/play-([A-Za-z0-9_-]+)/i;

function parsePage(html) {
  const out = [];
  let m;
  ROW_RE.lastIndex = 0;
  while ((m = ROW_RE.exec(html))) {
    const id = (m[1].match(ID_RE) || [])[1];
    const title = decodeEntities(m[2]).trim();
    const artist = decodeEntities(m[3].replace(/<[^>]*>/g, '')).trim();
    if (!id || !title) continue;
    out.push([id, title, artist]);
  }
  return out;
}

async function fetchPage(page, attempt = 0) {
  try {
    const res = await fetch(`${BASE}/japanese-song/new/${page}`, {
      headers: HEADERS,
      signal: AbortSignal.timeout(30000),
      redirect: 'follow',
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } catch (e) {
    if (attempt >= 2) throw new Error(`第 ${page} 页抓取失败：${e.message}`);
    await new Promise(r => setTimeout(r, 1500 * (attempt + 1)));
    return fetchPage(page, attempt + 1);
  }
}

async function main() {
  console.log(`[1/3] 读取目录总页数…`);
  const first = await fetchPage(1);
  const pag = first.match(/data-total="(\d+)"[^>]*data-page-size="(\d+)"[^>]*data-page-count="(\d+)"/);
  if (!pag) throw new Error('列表页未找到 vt-pagination-info 分页元数据（结构可能已变化）');
  const total = Number(pag[1]), pageSize = Number(pag[2]), pageCount = Number(pag[3]);
  const lastPage = PAGES_LIMIT ? Math.min(PAGES_LIMIT, pageCount) : pageCount;
  console.log(`  目录共 ${total} 条 / ${pageCount} 页（每页 ${pageSize}），本次抓取 1..${lastPage}`);

  console.log(`[2/3] 抓取 ${lastPage} 页（并发 ${CONCURRENCY}）…`);
  const pages = Array.from({ length: lastPage }, (_, i) => i + 1);
  const byId = new Map();
  let done = 0, failed = 0;
  let cursor = 0;
  async function worker(wid) {
    while (cursor < pages.length) {
      const page = pages[cursor++];
      try {
        const html = await fetchPage(page);
        for (const row of parsePage(html)) byId.set(row[0], row);
      } catch (e) {
        failed++;
        console.warn(`  ! ${e.message}`);
      }
      done++;
      if (done % 25 === 0 || done === pages.length) console.log(`  进度 ${done}/${pages.length}，已收录 ${byId.size} 条`);
      // 页间小抖动延迟，避免瞬时打满
      await new Promise(r => setTimeout(r, 120 + Math.random() * 180));
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, (_, i) => worker(i)));

  const songs = [...byId.values()];
  const built = new Date().toISOString().slice(0, 10);
  const payload = { v: 1, built, count: songs.length, songs };
  const json = JSON.stringify(payload);   // 紧凑格式，控制体积

  console.log(`[3/3] 写出 ${songs.length} 条（失败页 ${failed}）→ ${OUT}`);
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, json);
  const kb = (Buffer.byteLength(json) / 1024).toFixed(1);
  console.log(`完成：${songs.length} 条 / ${(kb)} KB（构建日期 ${built}）`);
  if (songs.length < 1000) {
    console.warn('警告：条目数异常少，目录结构或抓取可能出问题，请检查后重跑');
    process.exitCode = 2;
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
