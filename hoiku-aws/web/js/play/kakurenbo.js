import { mascot, sticker } from './kit.js';

// これから作る遊び（いまは仮の画面）
function start(stage) { stage.innerHTML = '<p style="padding:40px;text-align:center;font-size:22px">じゅんびちゅう</p>'; return null; }

export default { id: 'kakurenbo', name: 'かくれんぼ', color: 'red', art: () => mascot('ho', ''), start };
