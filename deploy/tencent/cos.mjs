// COS V5 signatures. Only the SHA-256 content address is accepted, never a user path.
import { createHash, createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';

export const digest = data => createHash('sha256').update(data).digest('hex');
const hmac = (key, input) => createHmac('sha1', key).update(input).digest('hex');

export function createCos({ bucket, secretId, secretKey }) {
  if (!/^[a-z0-9-]{3,50}-\d{5,20}$/.test(bucket) || !/^[a-zA-Z0-9_-]{8,100}$/.test(secretId) ||
      typeof secretKey !== 'string' || secretKey.length < 16) throw Error('Invalid COS credentials');
  const host = bucket + '.cos.ap-shanghai.myqcloud.com';
  function sign(hash, method, now = Math.floor(Date.now() / 1000)) {
    if (!/^[0-9a-f]{64}$/.test(hash)) throw Error('Invalid audio digest');
    const path = '/audio-v1/' + hash;
    const time = (now - 60) + ';' + (now + 300);
    const canonical = method.toLowerCase() + '\n' + path + '\n\nhost=' + host + '\n';
    const toSign = 'sha1\n' + time + '\n' + createHash('sha1').update(canonical).digest('hex') + '\n';
    const signature = hmac(hmac(secretKey, time), toSign);
    const auth = 'q-sign-algorithm=sha1&q-ak=' + secretId + '&q-sign-time=' + time + '&q-key-time=' + time +
      '&q-header-list=host&q-url-param-list=&q-signature=' + signature;
    return { url: 'https://' + host + path, auth };
  }
  async function send(hash, method, options) {
    const { url, auth } = sign(hash, method);
    const res = await fetch(url, {
      method, redirect: 'error', signal: AbortSignal.timeout(90000), body: options?.body,
      headers: { ...options?.headers, Authorization: auth },
    });
    if (!res.ok) {
      await res.body?.cancel();
      throw Error('COS ' + method + ' HTTP ' + res.status);
    }
    return res;
  }
  return {
    download(hash, now) {
      const { url, auth } = sign(hash, 'GET', now);
      return url + '?' + auth;
    },
    async upload(hash, data, mime) {
      if (digest(data) !== hash) throw Error('Invalid audio content');
      await send(hash, 'PUT', { body: data, headers: {
        'Content-MD5': createHash('md5').update(data).digest('base64'),
        'Content-Type': /^audio\/[\w.+-]+$/i.test(mime) ? mime : 'application/octet-stream',
        'x-cos-storage-class': 'STANDARD',
        'Cache-Control': 'private, no-store',
      } });
    },
    async verify(hash, size) {
      const res = await send(hash, 'GET');
      const sha = createHash('sha256');
      let bytes = 0;
      for await (const block of res.body) {
        sha.update(block);
        bytes += block.length;
      }
      if (bytes !== size || sha.digest('hex') !== hash) throw Error('COS checksum mismatch');
    },
    async remove(hash) { await send(hash, 'DELETE'); },
  };
}

export const loadCos = dir => createCos(JSON.parse(readFileSync(dir + '/cos.json', 'utf8')));
