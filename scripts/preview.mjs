import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve, extname, sep } from 'node:path';

const root = fileURLToPath(new URL('../public/', import.meta.url));
const types = {
  '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8',
  '.css':'text/css; charset=utf-8', '.webp':'image/webp', '.png':'image/png', '.svg':'image/svg+xml',
  '.json':'application/json', '.mp3':'audio/mpeg', '.txt':'text/plain; charset=utf-8',
};
export function preview() {
  return createServer(async (req, res) => {
    try {
      const { pathname } = new URL(req.url, 'http://localhost');
      const file = resolve(root, '.' + decodeURIComponent(pathname === '/' ? '/index.html' : pathname));
      if (!file.startsWith(resolve(root) + sep)) throw new Error();
      const buffer = await readFile(file);
      res.setHeader('Content-Type',types[extname(file)] || 'application/octet-stream');
      res.setHeader('Accept-Ranges','bytes');
      const range = req.headers.range?.match(/^bytes=(\d+)-(\d*)$/);
      if (range) {
        const start = Number(range[1]);
        const end = Math.min(buffer.length-1, range[2] ? Number(range[2]) : Infinity);
        if (start > end) { res.writeHead(416).end(); return; }
        res.writeHead(206, { 'Content-Range':'bytes '+start+'-'+end+'/'+buffer.length, 'Content-Length':end-start+1 });
        res.end(buffer.subarray(start,end+1));
      } else {
        res.setHeader('Content-Length',buffer.length);
        res.end(buffer);
      }
    } catch { res.writeHead(404).end(); }
  });
}
if (resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 8765);
  preview().listen(port, '127.0.0.1', () => console.log('SE-NO!  http://127.0.0.1:'+port));
}
