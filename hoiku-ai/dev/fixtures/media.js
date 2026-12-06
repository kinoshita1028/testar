/**
 * 写真・録音・PDF・Excel のお試しファイル（WS-C・WS-E のテストで使う）
 *
 *   photo.jpg       … 480×360 の絵。EXIF に撮影日時と GPS（東京駅のあたり）が入っている（Img.normalize で消えることを確かめる）
 *   photo.heic      … 同じ絵の HEIC（EXIF つき）。GPT には送れない・ドライブの OCR では読めない形
 *   voice.webm      … 2秒の音（Opus）。録音ファイルの読みこみ・文字起こしの確かめ用
 *   voice.wav       … 同じ音の WAV。e2e の偽物のマイク（Chromium の --use-file-for-fake-audio-capture）に流す
 *   long.pdf        … 40ページの英数字の PDF（A4）
 *   two-sheet.xlsx  … 「園児」「職員」の2つのシートのある名簿（架空の名前・example-hoiku.jp）
 *
 * 作り方（一度だけ。作業用のフォルダで）：Pillow と pillow-heif で photo.*、ffmpeg で voice.*（sine 330Hz）、
 * openpyxl で two-sheet.xlsx、long.pdf は手で組み立てた PDF。
 *
 * dataUrl(name) で、画面から送るときと同じ data:〜;base64,〜 の形にできます。
 */
'use strict';
const fs = require('fs');
const path = require('path');

const MIME = { 'photo.jpg': 'image/jpeg', 'photo.heic': 'image/heic', 'voice.webm': 'audio/webm', 'voice.wav': 'audio/wav', 'long.pdf': 'application/pdf', 'two-sheet.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
const file = (name) => path.join(__dirname, name);

module.exports = {
  MIME,
  file,
  bytes: (name) => fs.readFileSync(file(name)),
  dataUrl: (name) => 'data:' + MIME[name] + ';base64,' + fs.readFileSync(file(name)).toString('base64')
};
