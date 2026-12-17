// Read-only music API. Account requests use a separate loopback service.
import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import worker from '../../worker/src/index.js';

const origin = 'https://www.nepqaq.asia';
const env = { ALLOWED_ORIGINS: origin + ',https://dev.jpop.nepqaq.asia,https://jpop.nepqaq.asia' };
createServer(async (req, res) => {
  try {
    if (!req.url.startsWith('/api/')) return res.writeHead(404).end();
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      return res.writeHead(405, { Allow: 'GET, HEAD, OPTIONS' }).end();
    }
    const headers = new Headers();
    for (const name of ['origin', 'accept', 'access-control-request-method', 'access-control-request-headers']) {
      if (req.headers[name]) headers.set(name, req.headers[name]);
    }
    const request = new Request(origin + req.url, {
      headers, method: req.method === 'HEAD' ? 'GET' : req.method,
    });
    const response = await worker.fetch(request, env);
    res.writeHead(response.status, Object.fromEntries(response.headers));
    if (response.body && req.method !== 'HEAD') await pipeline(Readable.fromWeb(response.body), res);
    else res.end();
  } catch {
    if (res.headersSent) res.destroy();
    else res.writeHead(502, { 'Content-Type': 'application/json' }).end('{"error":"Music service unavailable"}');
  }
}).listen(18766, '127.0.0.1');
