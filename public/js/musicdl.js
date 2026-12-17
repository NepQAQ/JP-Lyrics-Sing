import { $, h, bus, toast } from './util.js';
import { state } from './state.js';
import { api, proxyBase } from './api.js';
import { authSession } from './auth.js';
import { privateInfo, setPrivateOwner, usesPrivate, writePrivate } from './musicdl-cache.js';
import { loadSongAudio } from './player.js';
import { readAudio, progressLabel } from './download-progress.js';

let dialog, field, results, note, meter, controls, option, target, pending;
let enabled = false;
const button = (text, onclick) => h('button', { type: 'button', class: 'btn small', text, onclick });
const caption = text => h('div', { class: 'muted small', text });

function selected() {
  return enabled && option.checked;
}

export function matchImported(song) {
  if (!selected() || song.id !== state.song?.id) return;
  option.checked = false;
  openMatcher();
}

function refresh(all = false) {
  if (state.song) loadSongAudio(state.song);
  if ($('#dlg-info').open) renderMusicdl();
  if (all) bus.emit('library:refresh');
  else if (state.song) bus.emit('musicdl:changed', { songId: state.song.id });
}

export function renderMusicdl() {
  if (!controls) return;
  controls.hidden = !enabled;
  if (!enabled || !state.song) return;
  const song = state.song, info = privateInfo(song.id);
  const uid = authSession().user.id;
  const actions = h('div', { class: 'form-row' }, button(info ? '重新匹配' : '匹配本机音频', openMatcher));
  controls.replaceChildren(h('div', { class: 'field-label', text: 'Musicdl · 仅本机' }), actions);
  if (!info) return;
  const active = usesPrivate(song);
  controls.append(caption((active ? '正在使用' : '已保留') + ' · ' + info.title + ' · ' + info.artist +
    ' · ' + info.source + ' · ' + (info.size / 1048576).toFixed(1) + ' MB'));
  const change = async next => {
    try {
      await writePrivate(uid, song.id, next);
      refresh();
    } catch (e) { toast(e.message, { error: true }); }
  };
  if (song.audio) actions.append(button(active ? '使用原音频' : '使用本机音频',
    () => change({ ...info, preferred: !active })));
  actions.append(button('移除本机副本', () => {
    if (confirm('仅移除这首歌的 Musicdl 副本，原音频和云端数据不变。')) change(null);
  }));
}

function openMatcher() {
  if (!enabled || !state.song) return;
  const song = state.song;
  target = { id: song.id, session: authSession(), title: song.title,
    sid: song.source === 'netease' ? song.sourceId : '' };
  field.value = (song.title || song.artist || '').slice(0, 120);
  $('#mdl-title').textContent = '匹配音频 · ' + song.title;
  results.replaceChildren();
  dialog.showModal();
  search();
}

function current(job) {
  return job === pending && !job.signal.aborted && dialog.open && enabled &&
    target?.session === authSession() && state.song?.id === target?.id;
}

async function request(action, body, job) {
  const response = await fetch(proxyBase() + '/api/cloud/musicdl/' + action, {
    method: 'POST', headers: { Authorization: 'Bearer ' + target.session.token, 'Content-Type': 'application/json' },
    body: JSON.stringify(body), signal: job.signal, redirect: 'error',
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw Error(data?.error?.message || '请求失败，请稍后重试');
  }
  return response;
}

async function search() {
  const q = field.value.trim();
  if (!q || !target) return;
  pending?.abort();
  const job = pending = new AbortController();
  results.inert = false;
  meter.hidden = true;
  note.textContent = '正在查询可用音源…';
  results.replaceChildren();
  try {
    const data = await (await request('search', { q, sid: q === target.title ? target.sid : '' }, job)).json();
    if (!current(job)) return;
    const items = data.results;
    note.textContent = (items.some(r => r.ticket) ? '请核对歌手和版本，翻唱或伴奏的时间轴可能不同。' :
      '没有可下载的版本，可换个关键词或上传本地文件。') +
      (data.failed.length ? ' 暂不可用：' + data.failed.join('、') : '');
    for (const row of items) {
      const type = row.seconds ? Math.floor(row.seconds / 60) + ':' + String(row.seconds % 60).padStart(2, '0') : '';
      const meta = [row.artist, row.source, type, row.note].filter(Boolean).join(' · ');
      const item = h('div', { class: 'mdl-result' },
        h('div', {}, h('strong', { text: row.title }), caption(meta),
          h('a', { href: row.page, target: '_blank', rel: 'noreferrer noopener', text: '来源与许可' })));
      if (row.ticket) item.append(button('下载', () => download(row)));
      results.append(item);
    }
  } catch (e) { if (current(job)) note.textContent = e.message; }
}

async function download(row) {
  const { id, session } = target;
  if (!confirm('确认有权下载「' + row.title + '」用于个人练习？\n' +
    '将绑定到「' + target.title + '」，仅保存在此设备，不上传云端。' +
    (privateInfo(id) ? '会替换之前的 Musicdl 副本。' : '') +
    (state.song?.audio ? '原音频仍保留，可在歌曲信息中切换。' : ''))) return;
  const job = pending = new AbortController();
  note.textContent = '正在连接音源…';
  meter.removeAttribute('value');
  meter.hidden = false;
  note.scrollIntoView({ block: 'nearest' });
  results.inert = true;
  const ticket = { ticket: row.ticket };
  let receiving = false;
  function show(phase, loaded, total) {
    if (!current(job)) return;
    if (total > 0) meter.value = Math.min(1, loaded / total);
    else meter.removeAttribute('value');
    note.textContent = phase + ' · ' + progressLabel(loaded, total);
  }
  // 音源先在服务器下载和校验。查询只报告字节数，失败不应中断音频传输。
  async function poll() {
    if (receiving || !current(job)) return;
    try {
      const { loaded, total } = await (await request('progress', ticket, job)).json();
      if (!receiving && loaded > 0) {
        show(total && loaded >= total ? '正在校验音频' : '正在从音源获取', loaded, total);
      }
    } catch { /* a polling failure does not invalidate the download */ }
    if (!receiving && current(job)) timer = setTimeout(poll, 750);
  }
  let timer = setTimeout(poll, 600);
  try {
    const response = await request('download', ticket, job);
    receiving = true;
    show('正在传到本机', 0, 0);
    const blob = await readAudio(response, (loaded, total) => show('正在传到本机', loaded, total));
    if (!current(job)) return;
    if (blob.type !== 'audio/mpeg' || !blob.size || blob.size > 50 * 1024 * 1024 ||
        blob.size !== Number(response.headers.get('content-length'))) throw Error('音频未完整下载');
    note.textContent = '正在保存到本机…';
    const song = await api.rawSong(id);
    if (!current(job) || !song) return;
    await writePrivate(session.user.id, id, {
      title: row.title, artist: row.artist, source: row.source, size: blob.size, preferred: !!song.audio,
    }, blob);
    if (!current(job)) return;
    dialog.close();
    refresh();
    toast('已绑定本机音频，原歌词与云端音频不变');
  } catch (e) { if (current(job)) note.textContent = e.message; }
  finally {
    receiving = true;
    clearTimeout(timer);
    if (pending === job) {
      results.inert = false;
      meter.hidden = true;
    }
  }
}

export function initMusicdl() {
  controls = h('div', { class: 'field', hidden: true, id: 'mdl-controls' });
  $('#dlg-info .dlg-body').append(controls);
  option = h('input', { type: 'checkbox', id: 'mdl-import' });
  const row = h('label', { class: 'chk bind-row', hidden: true }, option, '导入歌词后匹配本机音频');
  $('#sr-bind-row').after(row);
  field = h('input', { class: 'input', type: 'search', maxlength: 120, 'aria-label': '匹配歌名或歌手' });
  note = h('div', { class: 'small', role: 'status' });
  meter = h('progress', { id: 'mdl-progress', hidden: true, max: 1, 'aria-label': '匹配音频下载进度' });
  results = h('div', { id: 'mdl-results' });
  dialog = h('dialog', { id: 'dlg-musicdl', class: 'dlg', 'aria-labelledby': 'mdl-title' },
    h('div', { class: 'dlg-head' }, h('h3', { id: 'mdl-title' }), button('关闭', () => dialog.close())),
    h('div', { class: 'dlg-body' },
      caption('Musicdl · 仅限个人获授权的音频。本机副本不上传、不共享。'),
      h('form', { onsubmit: e => { e.preventDefault(); search(); } }, field, h('button', { type: 'submit', class: 'btn small', text: '搜索' })),
      note, meter, results));
  document.body.append(dialog);
  dialog.addEventListener('close', () => {
    pending?.abort();
    target = null;
    results.inert = false;
    results.replaceChildren();
  });
  bus.on('local:dirty', ({ type, id }) => {
    if (type === 'song-delete' && enabled && privateInfo(id)) {
      writePrivate(authSession().user.id, id, null).catch(() => toast('本机副本清理失败'));
    }
  });
  bus.on('auth:changed', async ({ user }) => {
    const previous = usesPrivate(state.song);
    dialog.close();
    option.checked = false;
    enabled = false;
    controls.hidden = row.hidden = true;
    const session = authSession();
    const ready = setPrivateOwner(user?.musicdl ? user.id : null);
    if (previous) refresh(true);
    try { await ready; } catch { toast('无法读取本机音频缓存'); return; }
    if (!session || session !== authSession() || user?.musicdl !== true) return;
    enabled = true;
    row.hidden = false;
    if (usesPrivate(state.song)) refresh(true);
    else { renderMusicdl(); bus.emit('library:refresh'); }
  });
}
