"""Read-only SE-NO! snapshot. Run on the target host, outside the web root."""
import base64
import concurrent.futures
import hashlib
import json
import os
from pathlib import Path
import sys
import time
import urllib.parse as parse
import urllib.request as http

os.umask(0o077)
dest = Path(sys.argv[1])
dest.mkdir(mode=0o700, parents=True, exist_ok=False)
blobs = dest.parent / 'blobs'
blobs.mkdir(mode=0o700, exist_ok=True)
src = Path('/etc/se-no')
cfg = json.loads((src / 'config.json').read_text())
dv = cfg['DATAVERSE_ENV_URL'].rstrip('/')
graph = 'https://graph.microsoft.com'
root = graph + '/v1.0/sites/' + cfg['SHAREPOINT_SITE_ID'] + '/drives/' + cfg['SHAREPOINT_DRIVE_ID']


def token(url):
    data = parse.urlencode(dict(client_id=cfg['DATAVERSE_CLIENT_ID'],
                                client_secret=(src / 'dataverse').read_text().strip(),
                                grant_type='client_credentials', scope=url + '/.default')).encode()
    endpoint = 'https://login.microsoftonline.com/' + cfg['DATAVERSE_TENANT_ID'] + '/oauth2/v2.0/token'
    return json.load(http.urlopen(endpoint, data, timeout=35))['access_token']


tokens = {dv: token(dv), graph: token(graph)}


def pages(url, base):
    while url:
        if not url.startswith(base + '/'):
            raise ValueError('Unexpected pagination host')
        req = http.Request(url, headers={'Authorization': 'Bearer ' + tokens[base], 'Accept': 'application/json'})
        with http.urlopen(req, timeout=90) as response:
            page = json.load(response)
        yield from page['value']
        url = page.get('@odata.nextLink')


def files(path, url):
    for item in pages(url, graph):
        name = path + '/' + item['name']
        if 'folder' in item:
            yield from files(name, root + '/items/' + item['id'] + '/children')
        else:
            yield name, item


def quickxor(data):
    # SharePoint QuickXorHash. Fold whole 160-byte periods before rotating.
    folded = 0
    for offset in range(0, len(data), 160):
        folded ^= int.from_bytes(data[offset:offset+160], 'little')
    bits = len(data) << 96
    for i, value in enumerate(folded.to_bytes(160, 'little')):
        bits ^= value << (11 * i % 160)
    return base64.b64encode((((1 << 160) - 1) & bits ^ (bits >> 160)).to_bytes(20, 'little')).decode()


def copy_file(pair):
    name, item = pair
    size = item['size']
    quick = item['file']['hashes']['quickXorHash']
    cache = blobs / hashlib.sha256((item['id'] + item['eTag']).encode()).hexdigest()
    for attempt in range(4):
        try:
            if not attempt and cache.exists():
                data = cache.read_bytes()
            else:
                url = item['@microsoft.graph.downloadUrl']
                if not url.startswith('https://'):
                    raise ValueError('Expected HTTPS')
                with http.urlopen(url, timeout=120) as response:
                    data = response.read()
            if len(data) != size or quickxor(data) != quick:
                raise ValueError('Checksum mismatch')
            digest = hashlib.sha256(data).hexdigest()
            if not cache.exists() or attempt:
                tmp = cache.with_suffix('.partial')
                tmp.write_bytes(data)
                tmp.replace(cache)
            print('verified', size, flush=True)
            return dict(path=name, size=size, sha256=digest, blob=cache.name,
                        mime=item['file'].get('mimeType', 'audio/mpeg'))
        except Exception as exc:
            print('download retry', type(exc).__name__, flush=True)
            time.sleep(2 ** attempt)
    raise RuntimeError('Unverified file, snapshot aborted')


tables = {
    'jls_users': 'jls_userid,jls_username,jls_email,jls_salt,jls_password_hash,jls_iterations',
    'jls_user_datas': 'jls_user_dataid,_jls_owner_value,jls_config_json,jls_dictionary_json,jls_updated_at',
    'jls_songs': 'jls_songid,_jls_owner_value,jls_song_id,jls_title,jls_artist,jls_badges,jls_lyric_json,jls_audio_path,jls_updated_at',
}
snapshot = {}
for table, columns in tables.items():
    snapshot[table] = list(pages(dv + '/api/data/v9.2/' + table + '?$select=' + columns, dv))
    print(table, len(snapshot[table]), flush=True)
items = list(files('Songs', root + '/root:/Songs:/children'))
with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
    snapshot['files'] = list(pool.map(copy_file, items))
paths = {f['path'] for f in snapshot['files']}
refs = {s['jls_audio_path'] for s in snapshot['jls_songs'] if s.get('jls_audio_path')}
print('files', len(paths), 'referenced', len(refs), 'missing', len(refs - paths), flush=True)
(dest / 'snapshot.json').write_text(json.dumps(snapshot, ensure_ascii=False))
