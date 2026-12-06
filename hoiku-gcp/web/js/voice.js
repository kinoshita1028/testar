// 声で入力（ブラウザの音声認識が使えるときだけボタンを出す。使えない端末では、キーボードのマイクを使う）
import { UI } from './core.js';

export function attachVoice(btn, textarea, onChange) {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!btn || !SR) return;
  btn.hidden = false; let rec = null; let base = '';
  const stop = () => { try { rec?.stop(); } catch { /* もう止まっている */ } };
  btn.addEventListener('click', () => {
    if (rec) return stop();
    rec = new SR(); rec.lang = 'ja-JP'; rec.interimResults = true; rec.continuous = true; base = textarea.value;
    rec.onresult = (e) => { let t = ''; for (const r of e.results) t += r[0].transcript; textarea.value = base + (base && !/\n$/.test(base) ? '\n' : '') + t; onChange?.(); textarea.dispatchEvent(new Event('input', { bubbles: true })); };
    rec.onerror = (e) => { if (e.error === 'not-allowed' || e.error === 'service-not-allowed') UI.toast('マイクが使えませんでした。キーボードのマイクでも入力できます。', true); };
    rec.onend = () => { rec = null; btn.classList.remove('rec'); btn.setAttribute('aria-pressed', 'false'); };
    try { rec.start(); btn.classList.add('rec'); btn.setAttribute('aria-pressed', 'true'); } catch { rec = null; }
  });
  return stop;
}
