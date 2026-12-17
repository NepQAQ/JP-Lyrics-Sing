// 以响应体实际接收的字节数为准。旧代理未提供长度时只把曲目大小用作进度提示。
export async function readAudio(response, onProgress, expected = 0) {
  const length = response.headers.get('Content-Encoding') ? 0 : Number(response.headers.get('Content-Length'));
  const total = length > 0 ? length : Number(expected) || 0;
  let blob;
  if (onProgress && response.body?.getReader) {
    const reader = response.body.getReader();
    const chunks = [];
    let loaded = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        loaded += value.byteLength;
        onProgress(loaded, total);
      }
    } finally {
      reader.releaseLock();
    }
    blob = new Blob(chunks, { type: response.headers.get('Content-Type') || '' });
  } else {
    blob = await response.blob();
  }
  if (!blob.size || (length > 0 && blob.size !== length)) throw Error('音频未完整下载，请重试');
  return blob;
}

export function fmtSize(n) {
  const v = Number(n) || 0;
  if (v >= 1024 * 1024) return (v / 1024 / 1024).toFixed(1) + ' MB';
  if (v >= 1024) return Math.round(v / 1024) + ' KB';
  return v + ' B';
}

export function progressLabel(loaded, total) {
  if (!loaded) return '连接中';
  if (!total) return fmtSize(loaded);
  return Math.min(100, Math.floor(loaded / total * 100)) + '%';
}
