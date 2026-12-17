import { $, toast } from './util.js';
import { state } from './state.js';
import { api } from './api.js';
import { privateBlob, usesPrivate } from './musicdl-cache.js';
import { clearSegment, isPlaying, pause, play, player, seekLyric, setMode, setRate } from './player.js';
import { SAMPLE_RATE } from './ktv-fingerprint.js';

const CAPTURE_SECONDS = 8;
let operation = null;

function status(text, error = false) {
  $('#ktv-status').textContent = text;
  $('#ktv-status').classList.toggle('error', error);
}

function cancel() {
  operation?.abort();
}

function check(signal, song) {
  if (signal.aborted) throw new DOMException('已取消', 'AbortError');
  if (state.song !== song) throw new Error('歌曲已切换，请重新识别');
}

function cancellable(promise, signal) {
  if (signal.aborted) return Promise.reject(new DOMException('已取消', 'AbortError'));
  return new Promise((resolve, reject) => {
    const abort = () => reject(new DOMException('已取消', 'AbortError'));
    signal.addEventListener('abort', abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

async function monoResample(buffer) {
  const length = Math.ceil(buffer.duration * SAMPLE_RATE);
  const offline = new OfflineAudioContext(1, length, SAMPLE_RATE);
  const source = offline.createBufferSource();
  source.buffer = buffer;
  source.connect(offline.destination);
  source.start();
  return (await offline.startRendering()).getChannelData(0);
}

function record(context, stream, signal) {
  return new Promise((resolve, reject) => {
    const source = context.createMediaStreamSource(stream);
    const processor = context.createScriptProcessor(4096, 1, 1);
    const mute = context.createGain();
    mute.gain.value = 0;
    source.connect(processor);
    processor.connect(mute);
    mute.connect(context.destination);
    const chunks = [];
    const target = Math.ceil(CAPTURE_SECONDS * context.sampleRate);
    let length = 0;
    let timer;
    const finish = (error, endAt) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      processor.onaudioprocess = null;
      source.disconnect(); processor.disconnect(); mute.disconnect();
      if (error) return reject(error);
      const buffer = context.createBuffer(1, length, context.sampleRate);
      let offset = 0;
      for (const chunk of chunks) { buffer.copyToChannel(chunk, 0, offset); offset += chunk.length; }
      resolve({ buffer, endAt });
    };
    const onAbort = () => finish(new DOMException('已取消', 'AbortError'));
    signal.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => finish(new Error('麦克风没有持续提供音频，请检查权限或重试')), 18000);
    processor.onaudioprocess = e => {
      const input = e.inputBuffer.getChannelData(0);
      const count = Math.min(input.length, target - length);
      chunks.push(input.slice(0, count));
      length += count;
      if (length >= target) {
        const endAt = performance.now() - (input.length - count) / context.sampleRate * 1000;
        finish(null, endAt);
      }
    };
  });
}

function match(reference, query, signal) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./ktv-worker.js', import.meta.url), { type: 'module' });
    const finish = (error, result) => {
      signal.removeEventListener('abort', abort);
      worker.terminate();
      if (error) reject(error); else resolve(result);
    };
    const abort = () => finish(new DOMException('已取消', 'AbortError'));
    signal.addEventListener('abort', abort, { once: true });
    worker.onmessage = ({ data }) => finish(data.error ? new Error(data.error) : null, data.result);
    worker.onerror = () => finish(new Error('音频匹配线程启动失败，请检查浏览器是否支持'));
    worker.postMessage({ reference, query }, [reference.buffer, query.buffer]);
  });
}

async function start() {
  if (operation) return;
  const song = state.song;
  if (!song?.audio && !usesPrivate(song)) return status('请先为当前歌曲上传参考音频，并确保音频已下载到本机。', true);
  if (song.timeline !== 'synced') return status('请先导入或打好带时间的歌词。', true);
  if (player.mode === 'audio' && isPlaying()) return status('请先暂停网站播放的音频，再识别 KTV 的声音。', true);
  if (!navigator.mediaDevices?.getUserMedia) return status('浏览器不支持麦克风，或当前页面不是 HTTPS 安全环境。', true);
  const controller = new AbortController();
  const signal = controller.signal;
  operation = controller;
  $('#ktv-start').disabled = true;
  $('#ktv-stop').hidden = false;
  let stream, context;
  try {
    status('请允许麦克风权限…');
    context = new AudioContext();
    const resumed = context.resume();
    const request = navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
    const managedRequest = request.then(s => {
      if (signal.aborted) s.getTracks().forEach(t => t.stop());
      else stream = s;
      return s;
    });
    await cancellable(Promise.all([managedRequest, resumed]), signal);
    check(signal, song);
    status('正在读取参考音频，请稍候…');
    const rec = await cancellable(usesPrivate(song) ? privateBlob(song.id) : api.getAudioBlob(song.id), signal);
    if (!rec?.blob) throw new Error('本机没有这首歌的音频，请先上传或下载音频。');
    const bytes = await cancellable(rec.blob.arrayBuffer(), signal);
    const decoded = await cancellable(context.decodeAudioData(bytes), signal);
    if (decoded.duration > 900) throw new Error('参考音频超过 15 分钟，无法在浏览器中识别。');
    const reference = await cancellable(monoResample(decoded), signal);
    check(signal, song);
    status(`正在聆听 KTV（约 ${CAPTURE_SECONDS} 秒），请将手机靠近音箱…`);
    const captured = await record(context, stream, signal);
    stream.getTracks().forEach(t => t.stop());
    stream = null;
    check(signal, song);
    status('正在本地匹配音频…');
    const query = await cancellable(monoResample(captured.buffer), signal);
    const result = await match(reference, query, signal);
    check(signal, song);
    if (!result) throw new Error('未能可靠定位，可能是声音太嘈杂、伴奏版本不同或片段重复；请重试或手动对齐。');
    if (player.mode === 'audio' && isPlaying()) throw new Error('网站音频在识别期间开始播放，请暂停后重试。');
    const audioTime = result.startSeconds + captured.buffer.duration + (performance.now() - captured.endAt) / 1000;
    clearSegment();
    pause();
    setMode('timer');
    setRate(1, { save: false });
    player.timerDuration = Math.max(0, decoded.duration - (Number(song.offset) || 0));
    seekLyric(audioTime - (Number(song.offset) || 0));
    play();
    status(`已对齐到参考音频 ${Math.floor(audioTime / 60)}:${String(Math.floor(audioTime % 60)).padStart(2, '0')}，正在以计时模式跟随。KTV 暂停或跳转后请重新识别。`);
    toast('KTV 音频已对齐');
  } catch (error) {
    const message = error.name === 'NotAllowedError' ? '麦克风权限被拒绝，请在浏览器设置中允许后重试。'
      : error.name === 'NotFoundError' ? '没有找到麦克风，请检查设备连接。'
        : error.message;
    status(error.name === 'AbortError' ? '已停止识别。' : `识别失败：${message}`, error.name !== 'AbortError');
  } finally {
    controller.abort();
    if (stream) stream.getTracks().forEach(t => t.stop());
    if (context && context.state !== 'closed') await context.close();
    if (operation === controller) operation = null;
    $('#ktv-start').disabled = false;
    $('#ktv-stop').hidden = true;
  }
}

export function openKtvSync() {
  if (!state.song) return toast('请先打开一首歌');
  status('');
  $('#dlg-ktv').showModal();
}

export function initKtvSync() {
  $('#ktv-start').addEventListener('click', start);
  $('#ktv-stop').addEventListener('click', cancel);
  $('#ktv-close').addEventListener('click', () => $('#dlg-ktv').close());
  $('#dlg-ktv').addEventListener('close', cancel);
}
