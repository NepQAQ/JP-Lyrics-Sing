import { createServer } from 'node:http';
import { isIP } from 'node:net';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { isCloudPath } from '../../worker/src/cloud.js';
import { openStore } from './store.mjs';
import { localApi } from './local-api.mjs';
import { loadCos } from './cos.mjs';
import { assertJwtSecret } from '../../worker/src/auth.js';

const origin = 'https://www.nepqaq.asia';
// The Android WebView retains its existing origin for local songs and notes.
const android = 'https://dev.jpop.nepqaq.asia';

export function loadConfig(dir = process.env.CREDENTIALS_DIRECTORY) {
  const config = {
    ALLOWED_ORIGINS: [origin, android, 'https://jpop.nepqaq.asia'].join(','),
    JWT_SECRET: readFileSync(`${dir}/jwt`, 'utf8').trim(),
    cos: process.env.SENO_COS_DIRECT === '1' ? loadCos(dir) : null,
    PBKDF2_ITERATIONS: 600000,
    musicdlIds: new Set((process.env.SENO_MUSICDL_IDS || '').split(',').filter(Boolean)),
  };
  assertJwtSecret(config.JWT_SECRET);
  return config;
}

export function createCloudServer(config, db) {
  const handleCloudApi = localApi(config, db);
  return createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-SE-NO-Cloud', 'shanghai');
    try {
      const url = new URL(origin + req.url);
      if (url.origin !== origin || !isCloudPath(url.pathname.replace(/\/+$/, ''))) {
        return res.writeHead(404).end();
      }
      const headers = new Headers();
      for (const key of ['origin', 'authorization', 'content-type', 'content-length']) {
        if (req.headers[key]) headers.set(key, req.headers[key]);
      }
      // nginx overwrites X-Real-IP. Never trust client-supplied forwarding headers.
      const ip = req.headers['x-real-ip'];
      headers.set('CF-Connecting-IP', isIP(ip) ? ip : req.socket.remoteAddress);
      const init = { method: req.method, headers };
      if (['PUT', 'POST'].includes(req.method)) {
        init.body = Readable.toWeb(req);
        init.duplex = 'half';
      }
      const response = await handleCloudApi(new Request(url, init), url, req.headers.host === 'dev.jpop.nepqaq.asia');
      res.writeHead(response.status, Object.fromEntries(response.headers));
      if (response.body) await pipeline(Readable.fromWeb(response.body), res);
      else res.end();
    } catch {
      if (res.headersSent) res.destroy();
      else res.writeHead(502, { 'Content-Type': 'application/json' })
        .end('{"error":{"code":"CLOUD_UNAVAILABLE","message":"Cloud service unavailable"}}');
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  createCloudServer(loadConfig(), openStore('/var/lib/se-no/library.db')).listen(18767, '127.0.0.1');
}
