"""Private download worker. Only selected official catalogues, never a client URL."""
import html
import json
import re
import secrets
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor, wait
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import BoundedSemaphore, Lock
from urllib.parse import urlsplit

import requests
from bs4 import BeautifulSoup
from musicdl.modules.sources.base import BaseMusicClient, SongInfo
from mutagen.mp3 import MP3

MAX = 50 * 1024 * 1024
NET = 'https://music.163.com/api/'
FMA = 'https://freemusicarchive.org'
CC = 'https://ccmixter.org'
POOL = ThreadPoolExecutor(6)
SLOTS = BoundedSemaphore(3)
LOCK = Lock()
TICKETS = {}
ACTIVE = {}


def safe(url, host, prefix):
    parts = urlsplit(url)
    return (parts.scheme == 'https' and parts.netloc == host and parts.path.startswith(prefix)
            and not parts.fragment and '\\' not in url and '..' not in parts.path.split('/'))


def request(url, *, referer='', **kwargs):
    headers = {'User-Agent': 'SE-NO/1.0 (private practice)', 'Referer': referer}
    with requests.get(url, timeout=(4, 6), allow_redirects=False, stream=True, headers=headers, **kwargs) as r:
        if r.status_code != 200:
            raise ValueError('catalogue')
        data = bytearray()
        for block in r.iter_content(65536):
            data.extend(block)
            if len(data) > 2_500_000:
                raise ValueError('size')
        return bytes(data)


def licensed(url):
    return re.fullmatch(r'https?://creativecommons\.org/(?:licenses/by(?:-nc)?(?:-sa|-nd)?|publicdomain/zero)/[1-4]\.0/(?:[a-z]{2}/)?', url or '')


def netease(q, sid):
    if sid:
        ids = [int(sid)]
    else:
        hits = json.loads(request(NET+'search/get/web', referer='https://music.163.com/',
                                  params={'s': q, 'type': 1, 'limit': 12}))
        ids = [i['id'] for i in hits['result'].get('songs', [])][:12]
    if not ids:
        return []
    details = json.loads(request(NET+'v3/song/detail', referer='https://music.163.com/',
                                 params={'c': json.dumps([{'id': i} for i in ids])}))
    grants = {g['id']: g for g in details['privileges']}
    rows = []
    for track in details['songs'][:6]:
        i = track['id']
        grant = grants.get(i, {})
        allowed = grant.get('fee') == 0 and grant.get('st') == 0 and grant.get('dl', 0) >= 128000
        rows.append(dict(source='网易云', title=track['name'], artist=' / '.join(a['name'] for a in track['ar']),
                         seconds=track.get('dt', 0)//1000, page='https://music.163.com/song?id='+str(i),
                         ref=i if allowed else None, note='需平台确认下载权限' if allowed else '未获下载授权'))
    return rows


def mixter(q):
    data = json.loads(request(CC+'/api/query', params={'f': 'json', 'search': q, 'limit': 3}))
    out = []
    for row in data:
        link = row.get('file_page_url', '')
        if not licensed(row.get('license_url')) or not safe(link, 'ccmixter.org', '/files/'):
            continue
        for item in row['files']:
            url = item.get('download_url', '')
            if safe(url, 'ccmixter.org', '/content/') and url.lower().endswith('.mp3'):
                out.append(dict(source='ccMixter', title=html.unescape(row['upload_name']),
                                artist=html.unescape(row['user_real_name'] or row['user_name']),
                                page=link, ref=url, note=row['license_name']))
                break
    return out


def archive(q):
    doc = BeautifulSoup(request(FMA+'/search/', params={'quicksearch': q}), 'lxml')
    out = []
    for node in doc.select('.play-item[data-track-info]')[:8]:
        row = json.loads(node['data-track-info'])
        url = row.get('url', '')
        if safe(url, 'freemusicarchive.org', '/music/'):
            out.append(dict(source='Free Music Archive', title=row['title'], artist=row['artistName'],
                            page=url, ref=str(row['id']), note='仅限开放许可音频'))
    return out


def resolve(row):
    if row['source'] == '网易云':
        data = json.loads(request(NET+'song/enhance/download/url', referer='https://music.163.com/',
                                  params={'id': row['ref'], 'br': 128000}))
        track = data.get('data') or {}
        url = track.get('url') or ''
        if (data.get('code') != 200 or track.get('id') != row['ref'] or track.get('freeTrialInfo')
                or track.get('fee', 0) or not re.fullmatch(r'https?://[a-z0-9-]+\.music\.126\.net/[^\\]+', url)):
            raise PermissionError('平台未提供公开下载，请使用已获授权的本地音频')
        return 'https://' + url.split('://', 1)[1]
    if row['source'] == 'Free Music Archive':
        doc = BeautifulSoup(request(row['page']), 'lxml')
        track = json.loads(doc.select_one('[data-track-info]')['data-track-info'])
        url = track.get('fileUrl') or ''
        if (str(track['id']) != row['ref'] or not safe(url, 'files.freemusicarchive.org', '/storage-freemusicarchive-org/music/')
                or not any(licensed(a.get('href')) for a in doc.select('a[rel~=license]'))):
            raise PermissionError('未找到开放许可的下载文件')
        return url
    return row['ref']


class LimitedClient(BaseMusicClient):
    # Musicdl retries some failed downloads without TLS verification. Never do that here.
    def get(self, url, **kwargs):
        if url != self.target or kwargs.get('verify') is False:
            raise ValueError('refused retry')
        response = requests.get(url, headers={'Referer': self.page}, stream=True,
                                timeout=(5, 12), allow_redirects=False)
        if response.status_code != 200 or int(response.headers.get('Content-Length', 0)) > MAX:
            response.close()
            raise ValueError('download')
        stream = response.iter_content
        length = 0 if response.headers.get('Content-Encoding') else int(response.headers.get('Content-Length', 0))

        def limited(**kw):
            total = 0
            deadline = time.monotonic() + 62
            with response:
                for chunk in stream(**kw):
                    total += len(chunk)
                    if total > MAX or time.monotonic() > deadline:
                        raise ValueError('limit')
                    with LOCK:
                        ACTIVE[self.key] = (total, length)
                    yield chunk
        response.iter_content = limited
        return response


def download(row, key):
    url = resolve(row)
    with tempfile.TemporaryDirectory() as folder:
        client = LimitedClient(work_dir=folder, disable_print=True, max_retries=1)
        client.target, client.page = url, row['page']
        client.key = key
        track = SongInfo(source=client.source, song_name='track', identifier='1', ext='mp3',
                         download_url=url, download_url_status={'ok': True}, work_dir=folder)
        result = client.download([track], num_threadings=1, auto_supplement_song=False)
        if not result:
            raise ValueError('failed')
        path = Path(result[0].save_path)
        if path.stat().st_size > MAX or MP3(path).info.length < 1:
            raise ValueError('invalid')
        return path.read_bytes()


def search(payload):
    q = payload['q']
    tasks = {'网易云': POOL.submit(netease, q, payload.get('sid')),
             'ccMixter': POOL.submit(mixter, q), 'Free Music Archive': POOL.submit(archive, q)}
    done, _ = wait(tasks.values(), timeout=10)
    results, failed = [], []
    for name, job in tasks.items():
        if job not in done or job.exception():
            failed.append(name)
            continue
        for row in job.result():
            key = None
            if row['ref']:
                key = secrets.token_hex(20)
                with LOCK:
                    now = time.monotonic()
                    while TICKETS and (len(TICKETS) >= 600 or next(iter(TICKETS.values()))[0] < now):
                        TICKETS.pop(next(iter(TICKETS)))
                    TICKETS[key] = (now+600, payload['uid'], row)
            results.append({**{k: v for k, v in row.items() if k != 'ref'}, 'ticket': key})
    return {'results': results, 'failed': failed}


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, code, value):
        audio = isinstance(value, bytes)
        data = value if audio else json.dumps(value).encode()
        self.send_response(code)
        self.send_header('Content-Type', 'audio/mpeg' if audio else 'application/json')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        limited = self.path != '/progress'
        if limited and not SLOTS.acquire(blocking=False):
            return self.reply(429, {'message': '下载任务较多，请稍后再试'})
        try:
            self.connection.settimeout(15)
            size = int(self.headers.get('Content-Length', '0'))
            if not 0 < size <= 4096:
                return self.reply(400, {})
            body = json.loads(self.rfile.read(size))
            if self.path == '/search':
                return self.reply(200, search(body))
            key = (body['uid'], body.get('ticket'))
            if self.path == '/progress':
                with LOCK:
                    loaded, total = ACTIVE.get(key, (0, 0))
                return self.reply(200, {'loaded': loaded, 'total': total})
            with LOCK:
                item = TICKETS.get(body.get('ticket'))
            if self.path != '/download' or not item or item[0] < time.monotonic() or item[1] != body['uid']:
                return self.reply(404, {'message': '结果已失效，请重新搜索'})
            with LOCK:
                busy = key in ACTIVE
                if not busy:
                    ACTIVE[key] = (0, 0)
            if busy:
                return self.reply(409, {'message': '此版本正在下载'})
            try:
                self.reply(200, download(item[2], key))
            finally:
                with LOCK:
                    ACTIVE.pop(key, None)
        except PermissionError as err:
            self.reply(403, {'message': str(err)})
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception:
            self.reply(502, {'message': '音源暂不可用、文件不完整或超过 50 MB，请尝试其他版本'})
        finally:
            if limited:
                SLOTS.release()


if __name__ == '__main__':
    ThreadingHTTPServer(('127.0.0.1', 18768), Handler).serve_forever()
