/* src/audio.js
 * Lightweight shared WebAudio synth with cached white-noise buffer per AudioContext.
 */

const noiseBuffers = new WeakMap();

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

export function playWebAudioSpec(ac, spec) {
  if (!ac || !spec || typeof spec !== "object") return;
  const now = ac.currentTime;
  const vol = Math.min(1, Math.max(0.01, Number(spec.vol ?? 0.25)));
  const dur = Math.min(2, Math.max(0.02, Number(spec.dur ?? 0.15)));
  const notes = Array.isArray(spec.notes) && spec.notes.length ? spec.notes : null;

  if (spec.noise) {
    const src = ac.createBufferSource();
    src.buffer = getNoiseBuffer(ac);
    const gain = ac.createGain();
    gain.gain.setValueAtTime(vol, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + dur);
    src.connect(gain).connect(ac.destination);
    src.start(now, 0, dur);
    return;
  }

  const wave = ["sine", "square", "sawtooth", "triangle"].includes(spec.wave) ? spec.wave : "triangle";

  const playTone = (start, f0, f1, d) => {
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    osc.type = wave;
    osc.frequency.setValueAtTime(Math.max(40, Number(f0) || 440), start);
    if (f1 && f1 !== f0) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(40, Number(f1)), start + d);
    }
    gain.gain.setValueAtTime(vol, start);
    gain.gain.exponentialRampToValueAtTime(0.001, start + d);
    osc.connect(gain).connect(ac.destination);
    osc.start(start);
    osc.stop(start + d + 0.01);
  };

  if (notes) {
    const step = dur / notes.length;
    for (let i = 0; i < notes.length; i++) {
      playTone(now + i * step, notes[i], notes[i], step * 0.95);
    }
  } else {
    playTone(now, spec.freq ?? 440, spec.endFreq ?? spec.freq ?? 440, dur);
  }
}
