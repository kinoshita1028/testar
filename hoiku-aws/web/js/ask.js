// AI に送る前後の、みんなで使う小さな部品。
//   askAbout({ feature, title, context })  … ほかの画面から「この画面について AI に相談」を開く（E04）
//   checkBeforeSend(text)                   … 個人の情報の組み合わせがあれば「このまま送る／直す」を出す（B04。送信は止めない）
//   aiNotice()                              … はじめて使うときに「入力した内容は AI の提供元に送られます」と免責を出す（E05）
import { S, esc, go, can, UI, store, icon } from './core.js';
import { piiCheck } from './pii.js';

export const AI_NOTICE = '入力した内容（文・写真・ファイル）は、答えをつくるために AI の提供元（外部の会社）に送られます。AI の答えや絵は、まちがうことがあります。大事なことは、園の資料や園長・主任に確かめてから使ってください。';

// 文脈は、ログインしているアカウント（と役割）ごとに分けて置く。ほかの人がログインしても引き継がない。タブを閉じると消える。
const ctxKey = () => `hoiku_ctx:${S.me?.id ?? ''}:${S.me?.role ?? ''}`;
/**
 * いま見ている画面のことを、AI に相談する。相談の画面が、文脈つきで開く。
 * @param {{ feature?: string, title?: string, context?: string }} about
 *   feature＝機能キー（例 'docs' 'shift_view'）、title＝画面の名前（例「保育日誌 12月5日」）、context＝AI に見せる文（その画面の中身。4000 字まで）
 */
export function askAbout({ feature = '', title = '', context = '' } = {}) {
  if (!S.me || !can('consult')) { UI.toast('AIに相談は、いまは使えません。', true); return; }
  try { sessionStorage.setItem(ctxKey(), JSON.stringify({ feature: String(feature), title: String(title).slice(0, 80), context: String(context).slice(0, 4000) })); } catch { /* 置けなくても、相談は開く */ }
  go('/consult/new');
}
/** 相談の画面が、渡された文脈を受け取る（1 回だけ。自分のアカウントのものだけ） */
export function takeContext() {
  try { const k = ctxKey(); const v = sessionStorage.getItem(k); sessionStorage.removeItem(k); const c = v ? JSON.parse(v) : null; return c && (c.title || c.context) ? c : null; } catch { return null; }
}
/** ほかの画面に置くボタンの HTML（押したときの動きは、置いた側で askAbout を呼ぶ） */
export const askButtonHtml = (id = 'ask-about') => `<button type="button" class="btn btn-sm" id="${esc(id)}">${icon('chat')}この画面について AI に相談</button>`;

/**
 * 送る前の確かめ。氏名らしい語と、病気・アレルギー・住所などの語が いっしょに入っているときだけ たずねる。
 * @returns {Promise<boolean>} true＝送ってよい（何もなかった、または「このまま送る」）／false＝直す
 */
export async function checkBeforeSend(text) {
  const r = piiCheck(text); if (!r.warn) return true;
  const m = UI.modal('送る前に 確かめてください', `<p>名前と いっしょに、<b>${esc(r.topics.join('、'))}</b> のことが書かれているようです。</p>
    <p class="small muted">見つけた名前らしい言葉：${esc(r.names.join('、'))}</p>
    <p class="small">この内容は、AI の提供元（外部の会社）に送られます。名前を「Aさん」などに変えられるときは、直してから送ってください。</p>
    <p class="tiny">（言葉の組み合わせで見つけているだけなので、見のがしや、まちがいがあります）</p>
    <div class="btn-row end" style="margin-top:14px"><button class="btn" data-close="send">このまま送る</button><button class="btn btn-primary" data-close="fix" autofocus>直す</button></div>`);
  return (await m.done) === 'send';
}

const noticeKey = () => `hoiku_ai_notice:${S.me?.id ?? ''}`;
/** はじめてのときだけ、注意と免責を出す。「わかりました」で true。閉じただけなら false（次にまた出る） */
export async function aiNotice() {
  if (store.get(noticeKey()) === '1') return true;
  const m = UI.modal('AI を使う前に', `<p>${esc(AI_NOTICE)}</p>
    <ul class="small" style="padding-left:1.2em;line-height:1.8"><li>子どもや保護者の名前は、できるだけ「Aさん」などに変えてください。</li><li>添付した写真・ファイル、つくった絵は、法人の保存先に置かれます。</li></ul>
    <div class="btn-row end" style="margin-top:14px"><button class="btn btn-primary" data-close="ok" autofocus>わかりました</button></div>`);
  if ((await m.done) !== 'ok') return false;
  store.set(noticeKey(), '1'); return true;
}
