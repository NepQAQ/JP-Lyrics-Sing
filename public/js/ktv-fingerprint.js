// Spectral landmark pairs: offsets supported by many distinct query frames win.
export const SAMPLE_RATE = 11025;
const SIZE = 2048;
const HOP = 512;
const STEPS = [2, 4, 6];
const PEAKS = 5;

function spectrumPeaks(samples, start) {
  const re = new Float64Array(SIZE);
  const im = new Float64Array(SIZE);
  for (let i = 0; i < SIZE; i++) {
    let j = 0;
    for (let x = i, b = SIZE >> 1; b; b >>= 1, x >>= 1) j = (j << 1) | (x & 1);
    re[j] = samples[start + i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / (SIZE - 1)));
  }
  for (let len = 2; len <= SIZE; len *= 2) {
    const angle = -2 * Math.PI / len;
    const wr0 = Math.cos(angle), wi0 = Math.sin(angle);
    for (let i = 0; i < SIZE; i += len) {
      let wr = 1, wi = 0;
      for (let j = 0; j < len / 2; j++) {
        const a = i + j, b = a + len / 2;
        const tr = wr * re[b] - wi * im[b], ti = wr * im[b] + wi * re[b];
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
        const next = wr * wr0 - wi * wi0;
        wi = wr * wi0 + wi * wr0; wr = next;
      }
    }
  }
  const power = new Float64Array(SIZE / 2);
  let total = 0;
  for (let i = 20; i < 740; i++) {
    power[i] = re[i] * re[i] + im[i] * im[i];
    total += power[i];
  }
  if (total < 0.01) return [];
  const peaks = [];
  for (let i = 21; i < 739; i++) {
    if (power[i] > power[i - 1] && power[i] >= power[i + 1] && power[i] > total * 0.002) {
      peaks.push({ bin: Math.round(i / 2), power: power[i] });
    }
  }
  peaks.sort((a, b) => b.power - a.power);
  return [...new Set(peaks.slice(0, PEAKS).map(p => p.bin))];
}

function landmarks(samples) {
  const frames = [];
  for (let start = 0; start + SIZE <= samples.length; start += HOP) {
    frames.push(spectrumPeaks(samples, start));
  }
  const marks = [];
  for (let frame = 0; frame < frames.length; frame++) {
    for (const step of STEPS) {
      if (!frames[frame + step]) continue;
      for (const a of frames[frame]) for (const b of frames[frame + step]) {
        marks.push([`${a},${b},${step}`, frame]);
      }
    }
  }
  return { frames: frames.length, marks };
}

/** Returns null when evidence is weak or another distant location is similarly plausible. */
export function matchAudio(reference, query) {
  if (!(reference instanceof Float32Array) || !(query instanceof Float32Array) ||
      query.length < SAMPLE_RATE * 4 || reference.length < query.length) return null;
  const ref = landmarks(reference);
  const q = landmarks(query);
  const index = new Map();
  for (const [hash, frame] of ref.marks) {
    let positions = index.get(hash);
    if (!positions) index.set(hash, positions = []);
    if (positions.length <= 60) positions.push(frame);
  }
  const votes = new Map();
  for (const [hash, frame] of q.marks) {
    const positions = index.get(hash);
    if (!positions || positions.length > 60) continue;
    for (const pos of positions) {
      const offset = pos - frame;
      if (offset < 0 || offset + q.frames > ref.frames + 1) continue;
      let evidence = votes.get(offset);
      if (!evidence) votes.set(offset, evidence = new Set());
      evidence.add(frame);
    }
  }
  const ranked = [...votes].map(([frame, evidence]) => ({ frame, score: evidence.size }))
    .sort((a, b) => b.score - a.score);
  const best = ranked[0];
  const second = ranked.find(v => Math.abs(v.frame - (best?.frame ?? 0)) > 20);
  if (!best || best.score < 25 || best.score / q.frames < 0.25 ||
      (second && second.score >= best.score * 0.8)) return null;
  return { startSeconds: best.frame * HOP / SAMPLE_RATE, score: best.score, frames: q.frames };
}
