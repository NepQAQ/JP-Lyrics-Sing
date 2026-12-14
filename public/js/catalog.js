import { detectLyricLang } from './langdetect.js';

export function songSummary(s) {
  return {
    id: s.id,
    title: s.title,
    artist: s.artist,
    album: s.album,
    duration: s.duration,
    source: s.source,
    sourceId: s.sourceId,
    lyricSource: s.lyricSource,
    hasAudio: !!s.audio,
    audioSize: s.audio?.size || 0,
    timeline: s.timeline,
    lang: s.lang || detectLyricLang(s.lines) || null, // 旧歌未存语种时按内容识别展示（打开时写回）
    lineCount: (s.lines || []).length,
    editedCount: (s.lines || []).filter((l) => l.wordsEdited || l.romaji != null).length,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
    lastOpenedAt: s.lastOpenedAt,
    audio: s.audio && {size:s.audio.size, mime:s.audio.mime, name:s.audio.name},
  };
}
