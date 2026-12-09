// 例句定位：单词本 / 练习卡片共用。高亮词形并跳到歌词里的对应行。
import { escapeHTML, bus } from './util.js';
import { state, lineById } from './state.js';

/** 把歌词原文里的词形包成 <mark>（找不到时只做转义） */
export function highlightForm(text, form) {
  const src = String(text || '');
  const needle = String(form || '');
  if (!needle) return escapeHTML(src);
  const i = src.indexOf(needle);
  if (i < 0) return escapeHTML(src);
  return escapeHTML(src.slice(0, i)) + `<mark>${escapeHTML(needle)}</mark>` + escapeHTML(src.slice(i + needle.length));
}

/** 切回歌词模式并滚动 / 闪烁目标行；歌曲未打开时先打开 */
export async function jumpToLine(songId, lineId) {
  bus.emit('app:mode', 'lyrics');
  if (state.song?.id !== songId) {
    bus.emit('song:open', songId);
    await new Promise(r => {
      const off = bus.on('song:opened', () => { off(); r(); });
      setTimeout(r, 5000);
    });
  }
  const line = lineById(lineId);
  if (!line?._el) return;
  line._el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  line._el.classList.add('flash-line');
  setTimeout(() => line._el?.classList.remove('flash-line'), 2200);
}