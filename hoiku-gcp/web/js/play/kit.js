// あそびばの共通の部品：音・マイク・くりかえし・ちいさな道具。
import { unlocked, reduceMotion } from '../core.js';
export { unlocked, reduceMotion };

/** しずかモード（設定）。音は鳴らさず、動きも少なくする */
export const quiet = () => document.documentElement.classList.contains('quiet');

let silent;
export function muted() {
  return silent ?? (quiet() || reduceMotion());
}
export function setMute(on) {
  silent = on;
  if (output) output.gain.value = on ? 0 : 1;
}
let actx = null,
  output = null;
export function clearSound() {
  const ctx = actx;
  actx = null;
  output = null;
  ctx?.close().catch(() => {});
}
/** みんなで使う AudioContext。音が出せない端末では null */
export function audio() {
  try {
    if (!actx) {
      actx = new (window.AudioContext || window.webkitAudioContext)();
      output = actx.createGain();
      output.connect(actx.destination);
    }
    if (actx.state === 'suspended') actx.resume();
    return actx;
  } catch {
    return null;
  }
}

/** みじかい音。slide は終わりの高さとの差（Hz） */
export function tone(freq, dur = 0.16, type = 'sine', vol = 0.12, slide = 0, delay = 0) {
  if (location.pathname.startsWith('/play') ? muted() : quiet()) return;
  const a = audio();
  if (!a) return;
  try {
    const o = a.createOscillator(),
      g = a.createGain(),
      t = a.currentTime + delay;
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(40, freq + slide), t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g).connect(output);
    o.start(t);
    o.stop(t + dur + 0.03);
  } catch {
    /* 音なしで遊ぶ */
  }
}

/** ざーっという音（水・風・花火など）。freq はこもり具合 */
export function noise(dur = 0.3, vol = 0.1, freq = 1200, q = 0.8, delay = 0) {
  if (location.pathname.startsWith('/play') ? muted() : quiet()) return;
  const a = audio();
  if (!a) return;
  try {
    const n = Math.floor(a.sampleRate * dur),
      buf = a.createBuffer(1, n, a.sampleRate),
      d = buf.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
    const src = a.createBufferSource(),
      f = a.createBiquadFilter(),
      g = a.createGain(),
      t = a.currentTime + delay;
    src.buffer = buf;
    f.type = 'bandpass';
    f.frequency.value = freq;
    f.Q.value = q;
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    src.connect(f).connect(g).connect(output);
    src.start(t);
  } catch {
    /* 音なしで遊ぶ */
  }
}

/** ドレミ…（ペンタトニック。どれを続けて鳴らしても、きれいに聞こえる） */
export const NOTES = [523, 587, 659, 784, 880, 1047, 1175, 1319];
/** 音をつづけて鳴らす。notes は Hz の配列（0 はおやすみ） */
export const melody = (notes, step = 0.16, type = 'triangle', vol = 0.1) =>
  notes.forEach((f, i) => {
    if (f) tone(f, step * 1.3, type, vol, 0, i * step);
  });
export const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/** 毎フレーム呼ぶ。fn(dt 秒, t ミリ秒)。もどり値を呼ぶと止まる */
export function loop(fn) {
  let raf = 0,
    last = 0;
  const frame = (t) => {
    raf = requestAnimationFrame(frame);
    const dt = Math.min(0.05, (t - last) / 1000 || 0.016);
    last = t;
    fn(dt, t);
  };
  raf = requestAnimationFrame(frame);
  return () => cancelAnimationFrame(raf);
}

/** マイクの大きさを読む。使えないときは例外。{ level(): 0〜1（なめらか）, stop() } */
export async function openMic() {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: false },
  });
  const a = audio();
  if (!a) {
    stream.getTracks().forEach((t) => t.stop());
    throw new Error('no audio');
  }
  try {
    await a.resume();
    const analyser = a.createAnalyser();
    analyser.fftSize = 1024;
    const data = new Uint8Array(analyser.fftSize);
    const src = a.createMediaStreamSource(stream);
    src.connect(analyser);
    let smooth = 0;
    return {
      /** gain：ひとりの声は 4.5、クラスみんなの声は 2.2 くらい */
      level(gain = 4.5) {
        analyser.getByteTimeDomainData(data);
        let sum = 0;
        for (const v of data) {
          const x = (v - 128) / 128;
          sum += x * x;
        }
        smooth += (Math.min(1, Math.sqrt(sum / data.length) * gain) - smooth) * 0.35;
        return smooth;
      },
      stop() {
        try {
          src.disconnect();
        } catch {
          /* もう切れている */
        }
        stream.getTracks().forEach((t) => t.stop());
      },
    };
  } catch (e) {
    stream.getTracks().forEach((t) => t.stop());
    throw e;
  }
}
