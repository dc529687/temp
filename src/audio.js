/* src/audio.js
 * Lightweight WebAudio synth with cached noise buffer per AudioContext,
 * anti-click envelope, optional biquad filter, and rest notes (0/null).
 */
const noiseBuffers = new WeakMap();
const FILTERS = new Set(["lowpass", "highpass", "bandpass"]);
const WAVES = new Set(["sine", "square", "sawtooth", "triangle"]);
const num = (v, fb) => (Number.isFinite(Number(v)) ? Number(v) : fb);

function getNoiseBuffer(ac) {
  let buf = noiseBuffers.get(ac);
  if (buf) return buf;
  const len = Math.max(1, Math.floor(ac.sampleRate * 2));
  buf = ac.createBuffer(1, len, ac.sampleRate);
  const ch = buf.getChannelData(0);
  for (let i = 0; i < len; i++) ch[i] = Math.random() * 2 - 1;
  noiseBuffers.set(ac, buf);
  return buf;
}

export function playWebAudioSpec(ac, spec, opts = {}) {
  if (!ac || !spec || typeof spec !== "object") return;
  const dest = opts.dest || ac.destination;
  const volScale = Math.min(2, Math.max(0, num(opts.vol, 1)));
  const rate = Math.min(4, Math.max(0.25, num(opts.rate, 1)));
  if (volScale <= 0) return;

  const now = ac.currentTime;
  const vol = Math.min(1, Math.max(0.005, num(spec.vol, 0.25) * volScale));
  const dur = Math.min(12, Math.max(0.02, num(spec.dur, 0.15)));
  const filterType = FILTERS.has(spec.filter) ? spec.filter : "";

  const route = (node, start) => {
    if (!filterType) return void node.connect(dest);
    const f = ac.createBiquadFilter();
    f.type = filterType;
    f.frequency.setValueAtTime(Math.max(60, Math.min(18000, num(spec.freq, 1200) * rate)), start);
    if (spec.q != null) f.Q.setValueAtTime(Math.max(0.1, Math.min(20, num(spec.q, 1))), start);
    node.connect(f).connect(dest);
  };

  if (spec.noise) {
    const src = ac.createBufferSource();
    src.buffer = getNoiseBuffer(ac);
    src.loop = dur > 1.8;
    const gain = ac.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(vol, now + Math.min(0.01, dur * 0.15));
    gain.gain.exponentialRampToValueAtTime(0.001, now + dur);
    src.connect(gain);
    route(gain, now);
    src.start(now);
    src.stop(now + dur + 0.02);
    return;
  }

  const wave = WAVES.has(spec.wave) ? spec.wave : "triangle";
  const playTone = (start, rawF0, rawF1, d) => {
    if (rawF0 == null || rawF0 === 0 || rawF0 === false) return;
    const f0 = Math.max(30, Math.min(16000, num(rawF0, 440) * rate));
    const f1 = rawF1 != null && rawF1 !== 0 ? Math.max(30, Math.min(16000, num(rawF1, f0) * rate)) : f0;
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    osc.type = wave;
    osc.frequency.setValueAtTime(f0, start);
    if (f1 !== f0) osc.frequency.exponentialRampToValueAtTime(f1, start + d);
    gain.gain.setValueAtTime(0.001, start);
    gain.gain.linearRampToValueAtTime(vol, start + Math.min(0.006, d * 0.2));
    gain.gain.exponentialRampToValueAtTime(0.001, start + d);
    osc.connect(gain);
    route(gain, start);
    osc.start(start);
    osc.stop(start + d + 0.015);
  };

  if (Array.isArray(spec.notes) && spec.notes.length) {
    const notes = spec.notes.slice(0, 128);
    const step = dur / notes.length;
    for (let i = 0; i < notes.length; i++) playTone(now + i * step, notes[i], notes[i], Math.max(0.02, step * 0.92));
  } else {
    playTone(now, spec.freq ?? 440, spec.endFreq ?? spec.freq ?? 440, dur);
  }
}
