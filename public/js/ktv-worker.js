import { matchAudio } from './ktv-fingerprint.js';

self.onmessage = ({ data }) => {
  try {
    self.postMessage({ result: matchAudio(data.reference, data.query) });
  } catch (error) {
    self.postMessage({ error: error.message || '音频匹配失败' });
  }
};
