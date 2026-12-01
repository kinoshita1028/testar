# dev/ — ローカル開発・テスト用ツール（本部掲示板 v2）

Google Apps Script（GAS）を手元で動かすための道具一式です。**依存パッケージはありません**
（Node.js 18 以上。22 推奨。E2E だけ Playwright を使います）。本番の GAS には何もアップロードしません。

| ファイル | 役割 |
|---|---|
| `gas-emulator.js` | GAS のエミュレーター（SpreadsheetApp・DriveApp・CacheService など）。Node とブラウザの両方で動く |
| `load-gas.js` | `gas/コード.gs` をエミュレーターのグローバルで評価し、トップレベルの関数を呼べるようにする |
| `rpc-shim.js` | ブラウザ用の `google.script.run` / `google.script.url` / `google.script.host` の代わり |
| `server.js` | 開発サーバー（`gas/Index.html` ＋ shim ＋ ペルソナ切替） |
| `api-test.js` | サーバー API の仕様テスト（SPEC §0・§2・§4・§5） |
| `build-demo.js` | `demo/demo.html`（1 ファイルで動くデモ）を作る |
| `e2e.js` | Playwright による画面テスト（主な操作の流れ・画面サイズ別のスクリーンショット・デモの確認） |

すべてのコマンドはリポジトリの `honbu-board/` で実行します。

## 開発サーバー

```sh
node dev/server.js --seed
# → http://localhost:8787/
```

| オプション | 意味 |
|---|---|
| `--port <番号>` | ポート（既定 8787。`0` なら空いている番号） |
| `--seed` | 起動時にサンプルデータを投入（管理者として `loadSampleData`） |
| `--latency <ms>` | `google.script.run` の応答遅延。`0` / `300` / `150-400`（既定 150〜400ms） |
| `--allow-select` | 設定「未登録アカウントでも園を選んで報告できる」を有効にして起動 |
| `--host <アドレス>` | 待ち受けアドレス（既定 127.0.0.1） |
| `--quiet` | 呼び出しのログを出さない |

起動時に、10 園それぞれに園長のメール `director-n01@shinjinsha.jp` 〜 `director-n10@shinjinsha.jp` を
管理者として `saveSettings` で登録します（本番と同じ経路）。

### 表示ユーザー（ペルソナ）の切り替え

画面右下の **DEV バー**（開発時だけ表示）で切り替えるか、URL の `?as=` で指定します。

| ペルソナ | URL |
|---|---|
| 本部管理者 | `/?as=tjn.n.kinoshita@gmail.com`（`as` を省略したときの既定） |
| 各園長 | `/?as=director-n01@shinjinsha.jp` 〜 `director-n10@…` |
| 未登録ユーザー | `/?as=guest@shinjinsha.jp` |
| メールを取得できない人 | `/?as=` （空） |

そのほかの URL パラメーター：

- `?notice=<id>` `?view=board|mine|responses|history|settings` … `google.script.url.getLocation` にそのまま渡ります
- `?devbar=0` … DEV バーを出さない（スクリーンショット用）
- `?latency=0` … このページだけ応答遅延を変える

### そのほかのエンドポイント

| | |
|---|---|
| `POST /rpc` `{fn, args, as}` | サーバー関数を実行 → `{ok:true, value}` / `{ok:false, error}`。末尾が `_` の関数は呼べない（GAS と同じ） |
| `GET /__dev/mail` | 送信されたメールの一覧（模擬送信。実際には送られません） |
| `GET /__dev/mails` | 同じものを JSON で |
| `GET /__dev/state` | ペルソナ・メール件数・エミュレーターの警告・`console.error` など |
| `POST /__dev/reset` | データを初期状態に戻す（`--seed` ならサンプルも再投入） |

- データはすべてメモリ上です。サーバーを止めると消えます。
- `gas/コード.gs` を保存すると、次の呼び出しから自動で読み直します（データはそのまま）。
- `gas/Index.html` はページを開くたびに読み直します（`doGet` 経由。タイトルも `boardTitle` になります）。
- サーバー関数の戻り値に `Date` などが含まれていると、端末に赤いエラーを出し、画面側には失敗として返します。

### 他のスクリプトから起動する（E2E など）

```js
const { startServer } = require('./dev/server.js');
const srv = await startServer({ port: 0, seed: true, latency: 0, quiet: true });
// srv.url → 'http://localhost:xxxxx/'、srv.world.env（エミュレーター）、srv.world.project（サーバー関数）
await page.goto(srv.url + '?as=director-n01@shinjinsha.jp&devbar=0');
await page.evaluate(() => window.__GAS_SHIM__.idle());   // 進行中の google.script.run が終わるまで待つ
await srv.close();
```

## API テスト

```sh
node dev/api-test.js              # すべて（1 秒ほど）
node dev/api-test.js --filter 10. # グループ名に「10.」を含むグループだけ
node dev/api-test.js --bail --verbose
```

SPEC.md に合わせて書いたテストです（実装に合わせたものではありません）。失敗が 1 件でもあれば終了コード 1。
主な内容：初期設定（シート・見出し・書式・Drive フォルダ・初期データ）、スナップショットの形、役割の判定、
管理者専用の操作の拒否、入力検証（長さ・型・許可されたキー）、報告（ack / task / submit・必須・型・ファイルの確認・
冪等性・期限後・代理・対象外・受付終了）、表示範囲（他園の内容・管理者専用の項目・メールアドレスが漏れないこと）、
本部確認・差し戻し、リマインドとメールの宛先、設定（ロックアウト防止・トリガー）、自動リマインド、書き出し、
サンプルデータ、シートの型変換と列の並べ替え、キャッシュ、1000 行を超えた後の動作、ロックの混雑、
そして全体として「戻り値に Date が無い」「書き込みはスクリプトロックの中」「握りつぶされた console.error が無い」。

各呼び出しは `google.script.run` と同じく、引数を JSON で複製 → 実行 → 戻り値を検査 → JSON で複製します。

## 画面テスト（E2E）

```sh
node dev/e2e.js                  # すべてのシナリオ（30秒〜1分ほど）
node dev/e2e.js --only admin     # 名前に「admin」を含むシナリオだけ
node dev/e2e.js --list           # シナリオの一覧
node dev/e2e.js --only demo --demo demo/demo.html   # ビルド済みのデモを確かめる
node dev/e2e.js --verbose        # サーバーのログ・console.warn も表示
```

Playwright（`require('playwright')`、Chromium）を使います。`dev/server.js --seed --latency 0` を空いているポートで
子プロセスとして起動し、シナリオごとにデータを初期状態（サンプル）に戻してから画面を操作します。

| シナリオ | 内容 |
|---|---|
| `director-1280` | 園長（東江）：コーチバナー・使い方・「確認しました」→「元に戻す」・完了報告（コメント）→ 取り消し → 再報告・提出（必須チェック・全角数字・ファイル）・検索（`/`）・自園のやること |
| `admin-1280` | 本部：新しい連絡（提出・回答＋項目2つ・添付ファイルとリンク）→ 公開（通知メール10通）・回答・提出タブで差し戻し（理由必須）・承認・代理で確認・書き出し・リマインド・設定（園長メール）・操作履歴・アーカイブ → 再公開 → 削除・園長画面のプレビュー |
| `viewer-1280` | 未登録ユーザー：一覧は見えるが報告カードはない（`allowNurserySelect` が FALSE） |
| `viewer-select` | 設定で「園を選んで報告」をオン → 未登録ユーザーが園を選んで報告・選んだ園の記憶 |
| `sites-1100` | 1100×620（Google サイトの埋め込み）でマトリクスが横スクロールしない・編集画面・回答一覧、880×495（横長の narrow） |
| `url-params` | `?notice=<id>`（メールのリンク）・`?view=mine` など |
| `large-1600` | 1600×900・回答公開の連絡の展開表示・設定 |
| `phone-390` | 390×844：一覧・詳細シート（マスをタップしても先頭から表示）・確認・自園のやること・提出フォーム・編集画面・設定 |
| `mini-390x220` | 390×220（ミニ表示）：件数・「大きな画面で開く」 |
| `dark-1280` | ダークモード：詳細・編集画面・破棄の確認・回答一覧・設定・使い方 |
| `demo` | `demo/demo.html` を file:// で開き、表示ユーザーを園長に切り替えて「確認しました」（既定は一時ファイルにビルドして確認） |

- スクリーンショットは `dev/screenshots/`（.gitignore 済み）に保存します。失敗したシナリオは `FAIL-<名前>.png` も残します。
- **失敗の条件**：画面の console.error・pageerror（Google Fonts の通信失敗だけは無視）、ページ全体の横・縦スクロール
  （シェルはビューポートに収まり、ペインの中でスクロールする約束）、詳細ペインの横はみ出し、
  サーバー側の console.error・エミュレーターの警告・スクリプトロックの外でのデータの書き込み（`/__dev/state` の `unlockedDataWrites`）。
- 画面の操作結果は、`POST /rpc` でサーバーの状態も確かめています（保存された回答・ファイル・代理の記録・メールなど）。

## デモのビルド

```sh
node dev/build-demo.js
# → demo/demo.html（外部リソースは Google Fonts のみ。そのままブラウザで開ける）
```

上部の小さなツールバーで「デモ表示：」（本部管理者／各園長／未登録）を切り替え、「初期状態に戻す」で
サンプルデータの状態に戻せます。「送信メール」で、公開時の通知やリマインドのメール（模擬）を確認できます。
エミュレーターと `コード.gs` は親ページで動き、アプリは `iframe srcdoc` の中で動きます。データはページの
メモリだけにあり、再読み込みで初期状態に戻ります。`demo.html?as=director-n01@shinjinsha.jp` のように
初期の表示ユーザーを指定することもできます。

ビルド時に Node 上で同じ手順（読み込み → 園長登録 → サンプル投入）を試し、埋め込んだスクリプトの構文も確認します。

## エミュレーターが再現すること（本物の GAS の「ハマりどころ」）

- **シートの型変換**：書式が `@`（書式なしテキスト）でないセルに文字列を書くと、スプレッドシートと同じように変換されます。
  `'2026-12-01'` → `Date`（スクリプトのタイムゾーンの 0 時）、`'17:00'` → `Date`（1899-12-30 17:00）、`'12'` → `12`、
  `'TRUE'` → `true`、`'1,234'` → `1234`、`'=…'` や `'- 箇条書き'` → 数式（`#ERROR!`）。`'@'` のセルは文字列のまま。
- 空のセルは `''`。1 セル 50,000 文字まで。オブジェクトをそのまま書くと `{a=1.0}` のような文字列になり警告を出します。
- **範囲**：新しいシートは 1000 行 × 26 列。`getRange` で範囲外を指すと
  `The coordinates of the range are outside the dimensions of the sheet.`。行が増えるのは `appendRow` と `insertRows*` だけ。
  `setValues` の行数・列数の不一致、`getRange(r, c, 0, …)`、固定行以外をすべて消す `deleteRows` も GAS と同じ例外。
- **CacheService**：値は 100KB まで、有効期限は最大 21600 秒（6 時間）。`setCacheEvictionRate()` で「消えていることがある」を再現。
- **PropertiesService**：値は 9KB まで、合計 500KB まで。スタンドアロンなので `getDocumentProperties()` は `null`。
- **LockService**：1 スレッドなので `tryLock` は常に成功。`setLockBusy(true)` で混雑（`tryLock`=false）を再現。
  実行が終わるとロックは解放されます。データのシートへの書き込みがロックの外で行われると `env.stats.unlockedWrites` に記録。
- **実行ごとにグローバルが初期化**：`load-gas.js` は呼び出しのたびにソースのトップレベルを評価し直します（GAS と同じ）。
- **ScriptApp**：トリガーは作成したユーザー（実行ユーザー）ごと・1 人 20 個まで。ビルダーの引数が足りないと GAS と同じ例外
  （例：`everyDays()` → `The parameters () don't match the method signature …`）。トリガーが自動で発火することはありません
  （`env.triggerEvent(uid)` でイベントオブジェクトを作れます）。
- **MailApp**：送信は記録だけ（`env.mail`）。1 日の上限（既定 1500 宛先）、`setFailingMailAddresses()` で宛先ごとの失敗を再現。
- **DriveApp**：メモリ上。ファイルの URL は `https://drive.google.com/file/d/<id>/view`。`setSharingFails(true)` で共有設定の失敗を再現。
- **Utilities.formatDate**：Java の SimpleDateFormat 互換（`yyyy MM dd HH mm ss SSS E EEE EEEE a Z XXX z` など）を Intl で正確に計算。
- **HtmlService**：`createHtmlOutputFromFile('Index')` などはチェーン可能。`getTitle()`・`getMetaTags()` で確認できます。

### 再現しないこと・注意

- 数式は評価しません（`#ERROR!` を返します）。書式の見た目（太字以外）は記録しません。
- ISO 形式（`2026-12-01T10:00:00Z`）の文字列は、スプレッドシートと同じく日付に変換しない扱いです。
- `DriveApp.searchFiles`、`Utilities.zip`、`UrlFetchApp` などは未対応（使うと分かりやすいエラーになります）。
- Node では `process.env.TZ` を `Asia/Tokyo` にしてから動かします（GAS の `Date` はスクリプトのタイムゾーンで動くため）。
  ブラウザのデモでは閲覧者のタイムゾーンのままです（`Utilities.formatDate` を使うコードには影響しません）。
- 実行時間の上限（6 分）や同時実行は再現しません。

## トラブルシューティング

- `gas/コード.gs が見つかりません` … サーバー側の実装がまだありません。
- `ポート 8787 は使用中です` … `--port 0` などで別の番号に。
- 端末に `[GAS console.error] …` … サーバーが例外を握りつぶしています（本番でも同じことが起きています）。
- 画面で「戻り値に、GAS では返せない値（Date）が含まれています」… サーバー関数が `Date` を返しています。ISO 文字列に変換してください。
