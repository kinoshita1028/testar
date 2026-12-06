# 60 作る順番と、受け入れの確かめ（ビルド計画）

> 注記（2026-12-06 オーナー指示で Google Cloud 前提に変更。AWS 版は hoiku-aws/ に保存）：この文書は前の版（AWS 前提）の計画で、書きかえていません。`infra/**`（CDK）・ALB・RDS などの所は `50-infra-ops.md` の「読みかえ表」で読みかえます。食いちがうときは `70-integrated.md` が勝ちます。

この文書は、`10-core.md`（土台）・`20-consult-rag.md`・`30-forms-docs.md`・`40-ux-play.md`・`50-infra-ops.md` を 1 つの計画にまとめたもの。**何を・だれが・どの順で作り、何が通れば「できた」と言えるか**だけを決める。中身の設計は、それぞれの文書にある（ここに書き写さない）。

- 例に出す法人・園・人はすべて架空（法人「みほん福祉会（デモ）」、園「みほん第一保育園」「みほん第二保育園」「みほん第三保育園」）。
- AI のモデル名は、この文書にもコードにも書かない（設定 `AI_MODEL_CHAT`／`AI_MODEL_FAST`／`AI_MODEL_EMBED`）。
- 識別子・表・列・API のパス・コマンドは英語。説明は日本語。画面の言葉は土台 15 章（用語集）。

## 0. どこに何が書いてあるか（1 つのことは 1 か所）

| 知りたいこと | 正しい場所 |
|---|---|
| 表・列・RLS（スキーマの全部） | 土台 3 章（`0001`・`0002`＝3.2〜3.5、`0100`＝3.6、`0200`＝3.7、`0300`＝3.8） |
| 権限の表（だれが何をできるか） | 土台 5.2 |
| API の形 | 土台 6.9 の終わりの表が「どのパスを、どの文書が決めるか」を決める。形はその文書だけに書く |
| エラーコード | 頭の文字で持ち主が決まる（土台 6.3）：なし＝土台／`CONSULT_` `MAT_`＝20／`TPL_` `DOC_` `IMPORT_` `DRIVE_`＝30／`HOME_` `PLAY_`＝40 |
| 環境変数 | 土台 8 章（どの環境で何を入れるかは 50 4.4） |
| 担当どうしが呼び合う関数・数える名前 | 土台 9.8 |
| ファイルの持ち主 | 土台 11 章 |
| 画面のパス・ナビ・画面の言葉 | 40 2 章・土台 15 章 |
| P1（あとで） | 土台 13 章（1 つだけ） |
| 作る順番・受け入れ・絵の一覧・要望との対応・未決 | **この文書** |

## 1. 全体の流れ

```
F0（土台。1 人）──┬── S1 相談・資料・検索（20）──┐
                  ├── S2 書式・書類・取り込み・外部ドライブ（30）──┤
                  ├── S3 ホーム・使うほど開く・あそび・管理の画面（40）──┼── 統合（I-1〜I-7）── 納品
                  └── S4 インフラ・運用・README（50）──┘
```

- **F0 が終わるまで S1〜S3 は始めない**（F0 の受け入れ＝2.3 が通ってから）。S4 は F0 と同時に始めてよい（サーバーのコードに触らない）。
- S1〜S4 は、自分の持つファイル（土台 11.2）だけを書く。共有のファイルを直したいときは F0 の担当に頼む（土台 11.3）。
- どの担当も、**自分の分の受け入れの確かめが通るまで「できた」と言わない**。確かめは、下の「通すコマンド」と「あるべき絵」。
- コミットのたびに `npm test` を通す。`npm run test:pg` と `npm run e2e` は、各担当の受け入れと統合のときに必ず。

### 1.1 コマンド（土台 1.2 と同じもの）

| コマンド | 要るもの | いつ |
|---|---|---|
| `npm test` | なし（キーなし・ネットなし・ブラウザなし） | いつも |
| `npm run test:pg` | PostgreSQL 16（pgvector 入りが望ましい。`TEST_DATABASE_ADMIN_URL`） | 受け入れ・統合・納品 |
| `npm run e2e`（`npm run e2e -- <名前>` で 1 つのファイルだけ） | Chromium | 受け入れ・統合・納品 |
| `npm run check` | 上の全部＋`infra/node_modules` | 統合・納品 |
| `npm run eval` | 本物の AI のキー | 納品の前（S1。人の手） |
| `npm run synth`／`npm --prefix infra run check` | `infra/node_modules` | S4・統合 |

### 1.2 絵（スクリーンショット）の決まり

- 置き場所：`.data/e2e/shots/<幅>/<名前>.png`（幅は `390`・`820`・`1440`）。`tests/e2e/helpers.ts` の `shot(page, name)` が書く。
- 各 `*.e2e.ts` は `export const requiredShots: string[]`（`'390/home-hana'` の形）を出す。`tests/e2e/run.ts` は、動かしたファイルの分が全部あることを最後に確かめ、**1 つでも無ければ失敗**にする。
- 下の各章の「あるべき絵」が、その `requiredShots` の中身。絵は、にせの AI・デモ法人・止めた時計（`2026-06-10` 日本時間 10:00）で撮る（毎回同じ絵になる）。
- 絵を**人が見る**のは統合の I-5。見るところは 7.2。

---

## 2. F0（土台）

### 2.1 作るもの（土台 11.1 の表の全部）

持つファイルは土台 11.1・11.3 の 1。中身は土台 1〜10 章。50 が土台に求めたもの（設定・止まり方・定期の係・CLI・テスト・CI）も F0 が作る。

### 2.2 作る順番

| # | まとまり | 中身（土台の節） | ここまでで通るもの |
|---|---|---|---|
| F0-1 | 骨組み | `package.json`（版は固定）・`tsconfig*.json`・`.env.example`・`config.ts`（8 章）・`lib/`・`deps.ts`・ロガー（9.6）・時計（9.5） | `npm run typecheck` |
| F0-2 | DB | マイグレーション 5 つ（**`0001`・`0002`・`0100`・`0200`・`0300` を、土台 3 章の SQL のまま F0 が置く**。あとは各担当が自分の番号を持つ）・`db/`（9.1）・テストの DB の切りかえ（2.6）・`db:bootstrap`・`db:migrate`・`db:check` | `tests/unit/core/db*.test.ts`、PGlite と 16 の両方で DDL が流れる |
| F0-3 | HTTP | `defineRoute`（9.7）・ミドルウェア（セッション・Origin・ヘッダー 4.7）・エラーの形（6.2・6.3）・SSE（6.8）・アップロード／ダウンロード（6.6）・`/healthz`・`/readyz` | `tests/api/core/http*.test.ts` |
| F0-4 | ログイン・権限 | `auth/`（4 章。ロック・初期パスワード・セッション・`setKidMode`）・`policy/`（5 章の表の**全部の行**）・`audit/` | ログイン・ロック・セッション・権限の表のテスト |
| F0-5 | 基本データ・付与・設定・ファイル・数える | `master/`（`saveNursery` `saveClass` `saveUser` `getClassContext` `masterCounts`）・`grants/`・`settings/`・`files/`（`newFile` も）・`counters/` | 6.9 の土台の API のテスト |
| F0-6 | AI・ジョブ・止まり方 | `ai/gateway.ts` `usage.ts`・`providers/fake.ts`（9.3）・`lib/bigram.ts`（中身は S1 から受け取る。F0 のうちは 20 4.6 のとおりに F0 が書く）・`jobs/`（9.4。`schedule.ts` `purge.ts`）・`shutdown.ts`（9.9） | AI の上限・ジョブ・定期の係・止まり方のテスト |
| F0-7 | 仮の入口・CLI・デモ | 各モジュールの `index.ts`（空の `AppModule` と 9.8 の「仮」）・`tools/cli*`（4.9 の全部）・`tools/demo/seed.ts`・`tools/dev.ts` | `npm run dev` で起動、`npm run cli -- org:create …` |
| F0-8 | 画面の土台 | `web/index.html`・`css/`（色・部品）・`assets/sprite.svg`・`js/main.js` `routes.js`（40 2.1 の R01〜R31）`nav.js`（40 2.2）・`core/`・`ui/`・`lib/ai-text.js`（50 7.3）・ログイン・パスワード変更・仮のホーム・各担当の仮の画面（`home/extras.js` の仮もふくむ） | ブラウザでログインできる |
| F0-9 | テストの土台 | `tests/helpers/*`（`app` `client` `oracle` `no-network` `must`）・`tests/static/*`（50 10.5 の全部）・50 10.3 の（F0）のテスト・`tests/pg/core/*`・`tests/e2e/run.ts` `helpers.ts` `core.e2e.ts` `security.e2e.ts`・`.github/workflows/ci.yml`（50 10.6） | 2.3 の全部 |

### 2.3 受け入れの確かめ（F0）

**通すコマンド**（どれも終了コード 0）

1. `npm ci && npm run typecheck`
2. `npm test`（ネットを切っても通る。`tests/helpers/no-network.ts` が外への通信を落とす）
3. `npm run test:pg`（本物の PostgreSQL 16。ベクトルのテストは、pgvector が無い 16 では「飛ばした」と出る。pgvector 入りでは飛ばしなし）
4. `npm run e2e -- core security`
5. `npm run cli -- db:check`（16 につないで：版・ロール 3 つの `rolbypassrls = false`・マイグレーション 5 つ）
6. `npm run dev` → `http://localhost:8787/o/demo` に `hana`・`encho1`・`rijicho` で入れる

**テストで見ること**（名前は 50 10.3・土台 10 章）

- 総当たり（`access-sweep`。ISO-01・02）が、**空の担当モジュールのままで**通る。あとから各担当が API を足すと、自動でこの検査に入る。
- `rls-tables`：33 表の全部に `FORCE` と policy と `org_id`（ISO-03・04・05・06）。
- F0 の分の「無いと納品できないテスト」：ISO-01〜09・12〜16・20、CP-06・07・08・12・15（書く人は 50 10.3 の表が正）。
- `shutdown`・`log-scan`・`two-apps.pg`・`jobs-two-workers.pg`・`schedule-two.pg`。
- `tests/static/*`：50 10.5 の表の全部（モデル名・`db.system` の場所・`process.env`・`innerHTML`・実在の名前らしい文字 など）。
- 9.8 の「仮」の関数が全部あり、形（型）が土台 9.8 と同じ（`tsc` が見る）。

**あるべき絵**（`core.e2e.ts`・`security.e2e.ts` の `requiredShots`。14 枚）

```
390/core-login  820/core-login  1440/core-login            （法人コード → ログイン。「あそびば」の入口が見える）
390/core-password                                           （初回のパスワード変更）
390/core-home-hana  820/core-home-hana  1440/core-home-hana （仮のホーム。役割の入口の名前が 3 人でちがう）
390/core-home-encho1  1440/core-home-encho1
390/core-home-rijicho  1440/core-home-rijicho
820/core-logged-out                                         （ログアウト後。前の人の名前・データが無い）
820/core-idle-out                                           （時計を 15 分 1 秒進めたあとのログイン画面）
390/core-not-found
```

**F0 が終わった合図**：上の 1〜6 と絵 14 枚。ここで `main` に入れ、S1〜S3 が枝を切る。

---

## 3. S1（相談・資料・検索。20）

### 3.1 持つファイル

土台 11.2 の S1 の行（`server/src/consult/**` `materials/**` `ai/providers/openai.ts` `gemini.ts` `http.ts`、`server/migrations/0100_consult_materials.sql`、`web/js/screens/consult/**` `materials/**`、`web/css/screens/consult.css`、`tools/demo/seed-materials.ts` `tools/demo/files/materials/**` `tools/eval/**`、`tests/unit/{consult,materials,ai}/**` `tests/api/{consult,materials}/**` `tests/pg/consult/**` `tests/e2e/consult.e2e.ts`）。`lib/bigram.ts` の中身は S1 が書き、F0 の担当に渡す。

### 3.2 作る順番

| # | 中身（20 の節） | 通すテスト（20 11 章） |
|---|---|---|
| S1-1 | 文字の取り出し（PDF・xlsx・docx・txt）・かたまり・二文字の組（4 章） | 11.1 |
| S1-2 | 資料の API・取り込みのジョブ・状態（3 章・4 章）。**`registerMaterialFromFile`・`materialCounts` の本物を早く入れる**（S2・S3 が待っている） | 11.2 |
| S1-3 | 検索（5 章。ベクトル＋語・年度・範囲 × 対象・足切り） | 11.3（`search.pg.test.ts` もふくむ） |
| S1-4 | 相談（6・7 章。問いの整理 → 検索 → 答え → 出典の検証 → 保存、SSE、止める・もう一度、前提のクラス、保存期間）。`recentConversations`・`conversationRefs` | 11.4、ISO-10・11・17、CP-01〜05・09・10・13・14・16 |
| S1-5 | 相談履歴の閲覧（8 章） | 11.5、CP-03〜05 |
| S1-6 | 本物の AI の実装（9 章。OpenAI・Gemini。HTTP のきびしいにせ物で） | 11.6 |
| S1-7 | 画面（13 章。相談・資料・相談履歴の確認）。AI の文は `ai-text.js` だけで描く。相談の一覧に `pinToggle('conversation', id)` | 11.7 |
| S1-8 | デモの資料（`seed-materials.ts`：年間計画・避難訓練の担当表・保育方針 など。全部架空）・評価（10 章。`npm run eval` をにせの AI でも流せる形に） | 評価の 15 例が、にせの AI で「しくみ」として通る |

### 3.3 受け入れの確かめ（S1）

**通すコマンド**：`npm test`／`npm run test:pg`／`npm run e2e -- consult`／`AI_PROVIDER=fake npm run eval`（しくみの確かめ。15 例）。

**テストで見ること**：20 11.1〜11.7 の全部、50 10.3 の（S1）の番号（ISO-10・11・17、CP-01〜05・09〜11・13・14・16。書く人は 50 10.3 の表が正）、総当たり（ISO-01）に S1 の API が入っている、正解表（`oracle.ts`）に相談・資料の行がある。

**あるべき絵**（`consult.e2e.ts` の `requiredShots`。12 枚）

```
390/consult-new-hana             （入力欄・「おくる」・知らせの 1 行目が 1 画面に入る。20 11.7 の 6）
390/consult-answer-hana  1440/consult-answer-hana   （見出し 2 つ【資料で確認できたこと】【資料では確認できなかったこと】と出典の札）
390/consult-citation-hana        （出典のシート：資料の題・場所・引用）
390/consult-stopped-hana         （「とめる」のあと。途中の文と「もう一度きく」）
820/consult-list-sora            （hana がログアウトしたあと sora で。hana の会話が無い）
390/consult-idea-hana            （「雨の日の室内あそび」。前提のクラスの 1 行つき）
1440/materials-list-encho1       （「使えます」と「読めませんでした」の札）
1440/materials-unreadable-encho1 （読めなかった資料の「次にすること」）
390/materials-list-hana          （保育士は読むだけ。登録のボタンが無い）
1440/consult-audit-list-rijicho  1440/consult-audit-open-rijicho
```

---

## 4. S2（書式・書類・取り込み・外部ドライブ。30）

### 4.1 持つファイル

土台 11.2 の S2 の行（`server/src/templates/**` `documents/**` `ooxml/**` `imports/**` `drive/**`、`server/migrations/0200_forms.sql`、`web/js/screens/docs/**` `templates/**` `import/**` `drive/**`、`web/css/screens/docs.css`、`tools/demo/seed-templates.ts` `tools/demo/files/templates/**`、`tests/unit/forms/**` `tests/api/forms/**` `tests/pg/forms/**` `tests/e2e/docs.e2e.ts` `import.e2e.ts`）。

### 4.2 作る順番

| # | 中身（30 の節） | 通すテスト（30 11 章） |
|---|---|---|
| S2-1 | 記入エンジン（4 章・付録 A。xlsx・docx を、元の形を保ったまま書きかえる） | 11.1（見本の用紙での「金の出力」）、11.5（LibreOffice で開ける） |
| S2-2 | 書式（3 章。登録・欄の提案・対応づけ・ためし書き・公開・版・見本 `installStarter`）。`templateRefs`・`templateCounts` | 11.2 の書式の分 |
| S2-3 | 書類（5・6 章。作る・自動で入る欄・メモ・自動保存・別保存・AI の下書き〈SSE〉・要確認の印 3 段・確認の流れ・出力）。`recentDocuments`・`reviewWaitingCount` | 11.2、ISO-17、CP-14 |
| S2-4 | 基本データの取り込み（7 章。読む → 下見 → 取り込む・配る紙） | 11.3 の取り込みの分、ISO-18 |
| S2-5 | ZIP の取り込み（8.7。資料は S1 の `registerMaterialFromFile`。S1-2 がまだなら、仮のままテストを書いておく） | 11.3 |
| S2-6 | 外部ドライブ（8 章。コネクタの形・にせのコネクタ・Google・OneDrive・OAuth・取り込みのジョブ・302 の先の検査）。`driveStatus` | 11.3 の外部ドライブの分、ISO-19 |
| S2-7 | 画面（書類・書式・まとめて入れる・外部ドライブ）。AI の文は `ai-text.js`。書式のカードに `pinToggle('template', id)`、`/docs/new?templateId=` | 11.4 |
| S2-8 | デモの種（`seed-templates.ts`：保育日誌の見本・書きかけの書類・確認待ちの書類） | E2E が種を使って通る |

### 4.3 受け入れの確かめ（S2）

**通すコマンド**：`npm test`／`npm run test:pg`／`npm run e2e -- docs import`／`LO_TESTS=1 node --test tests/unit/forms/lo-open.test.ts`（LibreOffice がある機械・CI で）。

**テストで見ること**：30 11.1〜11.5 の全部、50 10.3 の（S2）の番号（ISO-17・18・19、CP-14 の書類の分）、総当たりに S2 の API が入っている、正解表に書式・書類の行がある。とくに：

- 記入済みファイルが、元の用紙と**同じ形式・同じシート／表の形**で、日付・クラス名・担当者・文章が決まった欄に入っている（金の出力との比べ）。
- 要確認の印が残っているあいだ、`POST …/output` と `POST …/submit` が 409 `DOC_CHECKS_OPEN`。
- 本部（`rijicho`）が確認できる・自分の書類は確認できない（`DOC_SELF_REVIEW`）。

**あるべき絵**（`docs.e2e.ts`・`import.e2e.ts` の `requiredShots`。16 枚）

```
390/docs-new-hana                （書式を選ぶ。公開中の書式のカード）
390/docs-memo-hana               （日付・クラス・メモの 1 画面）
390/docs-checks-hana             （AI の下書きのあと。要確認の印があり「出力する」が押せない）
390/docs-ready-hana  1440/docs-ready-hana   （印を片づけたあと。「できあがり」と「出力する」）
1440/docs-preview-hana           （記入済みの見た目のプレビュー）
820/docs-conflict-copy           （「別の書類として保存しました」）
1440/docs-review-encho1          （確認待ちの書類を園長が開いたところ）
1440/docs-review-rijicho         （本部も確認できる）
390/docs-list-hana               （書類の一覧。差し戻しが先頭）
1440/templates-grid-encho1       （格子でセルを選んで欄を足す）
390/templates-phone-encho1       （スマホ：「タブレットかパソコンで」の文）
1440/import-preview-rijicho      （職員の取り込みの下見。エラーの行つき）
1440/import-handout-print        （配る紙の印刷の見た目）
1440/import-zip-rijicho          （ZIP の下見）
1440/drive-connections-rijicho   （にせのコネクタでつないだあと。「変わった 1」）
```

---

## 5. S3（ホーム・使うほど開く・あそび・管理の画面。40）

### 5.1 持つファイル

土台 11.2 の S3 の行（`server/src/home/**` `unlocks/**` `play/**` `usage/**`、`server/migrations/0300_home_play.sql`、`web/js/nav.js`、`web/js/screens/home/**` `admin/**` `play/**`、`web/css/screens/home.css` `admin.css` `play.css`、`web/assets/img/play-*.svg`、`tools/demo/seed-extras.ts`、`tests/unit/home/**` `tests/api/home/**` `tests/e2e/home.e2e.ts` `admin.e2e.ts` `play.e2e.ts`）。

### 5.2 作る順番

| # | 中身（40 の節） | 通すテスト（40 11 章） |
|---|---|---|
| S3-1 | 役割ごとのホーム（3 章。入口の表 `home/entries.ts`・`GET /home`・ようこそ・はじめにそろえるもの）。S1・S2 の関数は、仮（空）のままで作りはじめる | `unit/home/entries.test.ts`、`api/home/home.test.ts` |
| S3-2 | 骨組み（4 章。ナビ・枠・ログイン画面の仕上げ・共有の端末の片づけ・自動ログアウトの予告） | H4・H5・H11・H12 |
| S3-3 | 使うほど開く（7 章。表 `catalog.ts`〈9 行〉・`/unlocks`・`/unlocks/sync`・`/unlocks/seen`・ピン・なかま選び・`extras.js` の `pinToggle`）。**`pinToggle` の本物を早く入れる**（S1・S2 が置く） | `unit/home/catalog.test.ts`、`api/home/unlocks.test.ts`、`own-only.test.ts`、H6・H7 |
| S3-4 | 管理の画面（5 章。ハブ・園・クラスと担当・職員・権限の付与・操作の記録・設定・利用のようす）と `GET /usage/overview` | A1〜A7 |
| S3-5 | あそびば（8 章。しくみ・音・声チャリ・でんしゃ・どうぶつタッチ・しゃぼんだま・おとあそび・ログインなしの `/play`） | PL1〜PL5・PL9・PL10 |
| S3-6 | こどもモード（8.9） | PL7・PL8、CP-12 の画面の分 |
| S3-7 | 普段の画面の小さなしかけ（8.10）・しずかモード（8.11） | PL6・H10 |
| S3-8 | デモの種（`seed-extras.ts`：数える値・ピン） | E2E が種を使って通る |

### 5.3 受け入れの確かめ（S3）

**通すコマンド**：`npm test`／`npm run test:pg`／`npm run e2e -- home admin play`。

**テストで見ること**：40 11.1 の全部、E2E の H1〜H12・A1〜A7・PL1〜PL10、総当たりに S3 の API が入っている。とくに：

- H1：3 つの幅 × 4 人（`hana` `encho1` `rijicho` `honbu`）で、大きな入口が 1 つ・名前が役割ごとにちがう・390×664 でも入口が 1 画面に入る。
- 40 7.6：数える値が全部 0 の人でも、相談・書類・資料・あそびばが使える（「毎日の仕事は閉じない」）。
- PL1：ログインなしのあそびばは、`/api/` への通信が 0 回。

**あるべき絵**（`home.e2e.ts`・`admin.e2e.ts`・`play.e2e.ts` の `requiredShots`。40 11.2 の一覧の 44 枚。名前はそこが正）

```
<390|820|1440>/home-hana  home-encho1  home-rijicho  home-honbu      （12 枚）
390/home-hana-664  390/welcome-staff  1440/welcome-hq
820/login  820/login-logged-out  820/idle-warning
390/home-celebrate  1440/home-celebrate  390/unlocks
1440/home-setup  390/home-failed  390/home-quiet
1440/hub-library  820/hub-manage
1440/admin-classes  1440/admin-users-password  1440/admin-grants  1440/audit
390/settings-hana  1440/settings-rijicho  1440/usage-hq  820/usage-leader
390/play-index  820/play-index  820/play-bike-mic-sheet  820/play-bike
820/play-train  390/play-animals  390/play-bubbles  820/play-oto
820/kid-enter  820/kid-exit-dialog
```

---

## 6. S4（インフラ・運用・README。50）

### 6.1 持つファイル

`infra/**`（`package.json` `cdk.json` `bin/` `lib/` `test/` `certs/` `scripts/`）・`Dockerfile`・`.dockerignore`・`README.md`。**サーバーの中のもの・テスト・CI の定義は持たない**（F0）。

### 6.2 作る順番

| # | 中身（50 の節） | 通すもの |
|---|---|---|
| S4-1 | CDK の骨組み・設定（3 章・付録 A。3 つの大きさ `small` `standard` `resilient`） | `npm --prefix infra run typecheck` |
| S4-2 | データのスタック（VPC・KMS・RDS・S3・Secrets）・アプリのスタック（ECS・ALB・〈ドメインなしのとき CloudFront〉・WAF・ログ・アラーム）（2 章） | `infra/test/synth.test.ts` の 8 個、`npm run synth` |
| S4-3 | `Dockerfile`・`.dockerignore`（4 章。ビルドなし・`node server/src/main.ts`・root でない利用者・RDS の証明書） | `docker build --check .`、`docker build .`、50 4.3 の表 |
| S4-4 | 運営用のスクリプト（`ops.sh`＝1 回だけのタスク、`push-image.sh`） | `bash -n`、staging で 7.1 の 4 |
| S4-5 | `README.md`（11 章の 14 個：はじめ方・コマンド・環境変数・立ち上げ・デプロイ・戻し方・法人を作る・書き出しと消去・AI の費用・外部ドライブの準備・用紙のコツ・人の手で確かめること〈この文書の 7.1 をそのまま〉） | 人が読んで、README だけで `npm run dev` と staging の立ち上げができる |

### 6.3 受け入れの確かめ（S4）

**通すコマンド**：`npm --prefix infra ci && npm --prefix infra run check`（型・テスト 8 個・staging と prod の synth。AWS の鍵なしで通る）／`docker build --check . && docker build -t hoiku-aws:check .`／`docker run --rm hoiku-aws:check node -e "process.exit(0)"`。

**テストで見ること**：synth したテンプレートに、モデル名らしい文字・秘密の値が無い／RDS が公開でない・暗号化・削除の守り／S3 が公開でない／タスクに `secrets` で渡している／ALB の「通信のない時間」が 180 秒／`stopTimeout` と登録解除の待ちが 50 2.5 の値。

**絵**：なし（画面を作らない）。代わりに、`npm run synth` の出力（`infra/cdk.out/` のテンプレート 2 組）があること。

---

## 7. 統合

### 7.0 入れる順番

`main` ← F0 →（S1・S2・S3・S4 の枝を、できた順に）。ぶつかるのは共有ファイルだけのはずなので（土台 11.3）、ぶつかったら F0 の担当が見る。入れるたびに `npm test`。

### 7.1 統合の手順

| # | すること | 通るもの |
|---|---|---|
| I-1 | **仮が残っていないか**：各 `index.ts` の 9.8 の「仮」（`NOT_READY`・空の配列を返すだけの関数・`extras.js` の仮）が全部入れかわっている。`web/js/screens/` に「じゅんびちゅう」の仮の画面が残っていない | `grep -rn "NOT_READY\|じゅんびちゅう" server/src web/js` が 0 行 |
| I-2 | **担当をまたぐ通しのテスト**を足す（F0 の担当が書く。`tests/api/core/cross-stream.test.ts`）：①ZIP で資料を取り込む（S2）→ 取り込みのジョブ（S1）→ 相談の答えにその資料の出典が付く ②書類を 3 回出力（S2）→ `doc.output = 3` → `/unlocks/sync` の `fresh` に `pin_template`（S3）→ ピンした書式が `GET /home` の `pins` に出る ③相談 5 回（S1）→ `pin_conversation` → ピン → しまった会話は `pins` から消える ④差し戻された書類（S2）が `GET /home` の「つづき」の先頭と `badges.returned` に出る ⑤ハブの数（`materialCounts` `templateCounts` `driveStatus` `masterCounts`）が、種の数と合う ⑥基本データの取り込みで足した保育士が、初期パスワードで入り、パスワードを変え、相談できる | `npm test`・`npm run test:pg` |
| I-3 | **通しの E2E** を足す（F0 の担当。`tests/e2e/journey.e2e.ts`。3 つの幅）：保育士の 1 日（ログイン → 相談 → 書類を作って出力 → ログアウト）／園長（資料を登録 → 相談で確認 → 書類を確認）／本部（書式を登録して公開 → 職員をまとめて入れる → 権限を付与 → 相談履歴の確認） | `npm run e2e -- journey`。絵 9 枚：`<幅>/journey-staff-end` `journey-leader-end` `journey-hq-end` |
| I-4 | **全部を通す** | `npm run check`（飛ばしたテストは、pgvector の無い 16 でのベクトルのテストだけ）。pgvector 入りの 16 で `npm run test:pg` が飛ばしなし。50 10.3 の 36 個が全部ある（`must-tests`）。絵は F0 14＋S1 12＋S2 16＋S3 44＋通し 9＝**95 枚** |
| I-5 | **絵を人が見る**（7.2） | 見た人の名前と日付を、納品の記録に残す |
| I-6 | **本物の AI**：`npm run eval`（20 10.1 の合格の条件：漏れの確かめ 100%・例 1〜3 は 3 回とも・15 例中 14 以上）。書類の下書きの確かめ（7.3 の 2） | 人が結果を見る。`RAG_MIN_SIM` と AI の上限の値を決める |
| I-7 | **staging に立てる**（50 6.2）→ 7.3 の「人の手で確かめること」→ README を仕上げる | 7.3 の表が全部うまる |

### 7.2 絵を見るときの見るところ（I-5）

1. **ホーム**（`home-*`）：開いて最初に目に入るのが、その役割の大きな入口 1 つ。保育士＝「AIに相談する」、園長・主任＝「園の資料から確認する」、本部＝「資料と書式を整える」（名前は 40 3.3 が正）。スマホの 1 画面（390×664）に入口が入っている。試作のような「同じ形のタイルがたくさん」になっていない。
2. **可愛らしさ**：なかま・色・丸みが、試作の感じを保っている。仕事の画面では飾りが入力や文のじゃまをしていない。
3. **3 つの幅**：横スクロールが無い。押せるものが 44px 以上。1440 では横ナビ、390・820 では下タブ。
4. **言葉**：土台 15 章の用語集の言葉だけ（「テンプレート」「承認」「アーカイブ」「ダッシュボード」などが出ていない）。
5. **見えてはいけないもの**：`consult-list-sora`・`core-logged-out`・`login-logged-out` に、前の人の名前・会話が無い。`materials-list-hana` に登録のボタンが無い。保育士のナビに管理の入口が無い。
6. **相談の答え**：見出し 2 つと出典の札。資料に無いことは【資料では確認できなかったこと】に入っている。
7. **書類**：要確認の印が残っているあいだ「出力する」が押せない。プレビューが元の用紙の形。

### 7.3 人の手で確かめること（README にこのまま入れる。自動では確かめられない）

| # | こと | もと |
|---|---|---|
| 1 | 本物の AI で `npm run eval`（合格の条件は 20 10.1）。`AI_MODEL_EMBED` が 1536 次元を出せるモデルであること。足切り `RAG_MIN_SIM` の値を決める | 20 |
| 2 | 本物の AI で、保育日誌の下書きを 5 回：メモに無い子どもの発言・出来事が入らない／入ったら要確認の印が付く | 30 5 章（統合で足した） |
| 3 | 本物の Excel（Windows・Mac・iPad）で記入済みの xlsx を開く：「修復しますか」が出ない・式が計算されている・印刷プレビューが元と同じページ数 | 30 12 章の 5 |
| 4 | 本物の Word で記入済みの docx を開く：エラーが出ない・表の形と文字の大きさが元と同じ | 同上 |
| 5 | 利用者の本物の用紙を 3〜5 個登録して、ためし書き → 開く。本物の資料（Word・Excel・PDF・複合機のスキャン）を登録して、読める・読めないの出方を見る | 30・20 |
| 6 | 本物の Google ドライブ・OneDrive で、つなぐ → 取り込む → もう一度取り込む（各 1 回） | 30 |
| 7 | iPhone・iPad の Safari、Android の Chrome で「話して入力」 | 30 |
| 8 | 配る紙（初期パスワード）を実際に印刷する | 30 |
| 9 | 本物の iPad（iPadOS 16.4 が入るいちばん古い機種）と iPhone で声チャリ：許可のまど・静かな部屋・にぎやかな保育室。消音スイッチ・音量 0 のとき | 40 11.4 |
| 10 | 古い iPad で、おもちゃがひっかからずに動く。4 本以上の指・手のひら・2 人が同時に触ったとき | 同上 |
| 11 | こどもモード＋ iPad の「アクセスガイド」。ホームへ戻るしぐさ・通知・画面の回転 | 同上 |
| 12 | Google Fonts が届かない回線での見え方（入口がスマホの 1 画面に収まるか） | 同上 |
| 13 | staging で 50 10.8 の 13 個（立ち上げ A・B、ARM64 のイメージ、`db:check`、運営用のタスク、SSE が切れずに流れる、デプロイの最中の相談、自動で前の版に戻る、30 MB の PDF と 100 MB の ZIP、アラームのメール、戻す練習、`org:export` → `org:purge`、1 週間の費用、AI の会社の管理画面の設定） | 50 10.8 |

### 7.4 どこまで通れば納品か

1. I-4（`npm run check`・pgvector 入りの 16・36 個・絵 95 枚）。
2. I-5（絵を人が見た）。
3. I-6（本物の AI）。
4. I-7（staging と、7.3 の表）。
5. `infra`：型・テスト 8 個・synth。`docker build`。
6. README だけで、ほかの人が `npm run dev` と staging の立ち上げをできた。

---

## 8. 要望 → 設計 → テスト

`00-requirements.md` を文の単位に分け、番号を付けた（R0＝前書き、R1〜R6＝1〜6 章）。「テスト」の H・A・PL は 40 11.2、C1〜C6 は 20 11.7、D1〜D7・I1〜I3 は 30 11.4（`docs.e2e.ts`・`import.e2e.ts` の順）、ISO・CP は 50 10.3、X①〜⑥は 7.1 の I-2、J は I-3、「人」は 7.3 の番号。

| # | 要望（短く） | 設計 | テスト・絵 |
|---|---|---|---|
| R0.1 | 複数の園を運営する法人むけの Web アプリ。最初は約 10 園・約 300 人 | 方針 1。土台 3 章（法人 → 園 → クラス → 職員）。大きさの見積もり 50 2 章・20 5 章（検索の速さ） | `two-apps.pg`、`search.pg.test.ts`、人 13 |
| R0.2 | ほかの法人にも入れられる。園名・クラス名・職員・保育方針・書式は法人ごとに登録 | 土台 3 章（全部の表に `org_id` と RLS）・4.9（`org:create`）・6.9（基本データ）、20 3 章（資料）、30 3 章（書式） | ISO-01〜20、`rls-tables` |
| R0.3 | 開発・稼働の基盤は AWS | 50 2・3 章（東京。ALB・ECS Fargate・RDS・S3・Secrets Manager。CDK） | `infra/test/synth.test.ts`、人 13 |
| R1.1 | 同じアプリを開いても、立場ごとに自分の用事をすぐ始められる | 40 3 章（役割ごとのホーム。大きな入口 1 つ）・土台 5.5 `homeKind()` | H1、`home-*` の絵、J |
| R1.2 | 可愛らしく親しみやすいデザインを活かす | 40 6 章（「クレヨンおもちゃばこ」の持ち込み。なかま・色・部品） | 絵を人が見る（7.2 の 2） |
| R1.3 | 詰め込みすぎない。初めて開いて、何をするアプリか分かる | 40 3.1（入口 1 つ → 次の用事 2〜3 個 → つづき）・ようこそ（3 章）。P1 を土台 13 章に分けた | H1 ②（390×664 に入口が入る）・H2、`welcome-*` |
| R1.4 | 表示が一般保育士むけに偏らない | 40 3.3（入口の表：保育士・園長／主任・本部で別）・2.3（ハブ） | H1（4 人）、`home-encho1` `home-rijicho` `hub-*` |
| R1.5 | スマホ・タブレット・PC のどれでも、役割に合う入口が先に目に入る | 40 6 章（切れ目 720／1024）・土台 7 章 | H1・H11（3 つの幅）、全部の絵が 3 つの幅 |
| R2.1 | 個人アカウントに法人・園・役割をひも付け、ログインすると役割のホームが開く | 土台 3 章 `users`（`org_id` `nursery_id` `role`）・4 章（法人コード＋ログイン ID＋パスワード）・`GET /me`、40 3 章 | `login.test.ts`、ISO-07・08、`core.e2e.ts`、H1 |
| R2.2 | 本部：法人共通の情報・書式を整え、各園で使えるようにする（保育方針・共通書式の登録） | 20 3 章（資料の範囲 `org`・対象）、30 3 章（書式の範囲 `org`・公開）、40 2.3（ハブ「資料と書式」） | `materials` の API のテスト、30 11.2、D5、J（本部）、`hub-library` |
| R2.3 | 本部：閲覧権限のある管理者が、法人内の相談履歴をまとめて確認する | R3.4 と同じ。入口は付与のある人のホームとナビにだけ出る（40 3.3） | C5、A3、`consult-audit-*` |
| R2.4 | 園長・主任：自園の資料を確認し、職員の相談・書類作成を支える（年間計画に沿った行事の準備・自園のクラスと担当者を反映した書類） | 40 3.3（大きな入口「園の資料から確認する」）、20 5 章（園の資料・年度）、30 3.1・6.4（自動で入る欄・確認の流れ）、土台 6.9（クラスと担当） | H1、A1、D4、X④、J（園長）、`hub-manage` `docs-review-encho1` |
| R2.5 | 保育士：保育の相談、日々の記録・活動の準備（雨の日のあそびの相談・メモから園の書式で保育記録） | 40 3.3（大きな入口「AIに相談する」・次の用事「書類をつくる」）、20 6 章、30 5 章 | C1、D1、J（保育士）、`consult-idea-hana` `docs-ready-hana` |
| R2.6 | 毎日の仕事に要る機能は初回から使える | 40 7.1・7.6（開くのは近道・かざり・あそびだけ。仕事の API は `requireOpen` を呼ばない） | 40 7.6 のテスト（数が 0 の人で全部の仕事の API が通る）、H2 |
| R2.7 | 使い続けると少しずつ解放される楽しさ（例：何度か使うと「よく使う書式をホームに置く」） | 40 7 章（表 9 行：書式のホーム置き・相談のピン・なかま選び・あそび 6 つ）、土台 9.8（数える名前） | `catalog.test.ts`、`unlocks.test.ts`、H6・H7・PL9、X②③、`home-celebrate` `unlocks` |
| R3.1 | 「AIに相談する」は、保育・遊び・保護者対応・災害時の手順などを自由に聞けるチャット | 20 6・7 章（問いの整理・事実と考えの 2 通り・SSE） | 20 11.4、C1、評価の 15 例、人 1 |
| R3.2 | 個人でログインし、本人が過去の会話を開いて続きを相談できる | 20 7 章（会話の一覧・続き・しまう／もどす）、土台 3 章 `conversations` `messages` | 20 11.4、CP-01、`consult.e2e.ts` |
| R3.3 | 共用タブレットで A がログアウトして B が入れば、B 自身の一覧が出る | 土台 4.4・4.5（ログアウト・自動ログアウト・端末に残さない）、40 4 章（共有の端末の片づけ） | CP-11、C3、H4・H5、`consult-list-sora` `core-logged-out` |
| R3.4 | 閲覧権限を付与された管理者は、自法人の全利用者の相談履歴を一覧で見て、会話を開ける | 土台 5.3（付与 `consult_audit`）・3 章（RLS の例外）、20 8 章（`/consult-audit`。開くたびに監査） | CP-04・05、20 11.5、C5 |
| R3.5 | 「本部用の画面を使えること」と「他人の相談を読めること」は別の権限 | 土台 5.1〜5.3（役割 `hq` と付与 `consult_audit` は別。付けるのは代表管理者・パスワードの入れ直し） | CP-03・06、A3、`consult-audit` の入口が `honbu` に無い（C5） |
| R3.6 | ふつうの職員どうし・別法人には見えない。画面とデータ取得の両方で権限を適用 | 土台 2 章（RLS）・5 章（`policy`）・9.7（総当たり）、40 2.1（画面の門番） | ISO-01〜06・10、CP-01〜03・09・16、A7 |
| R4.1 | 法人共通の方針・自園の年間計画・マニュアル・過去の資料などを登録できる | 20 3・4 章（PDF・xlsx・docx・txt。範囲・対象・年度・種類。取り込みのジョブ） | 20 11.1・11.2、C4、`materials-*` |
| R4.2 | 利用者が閲覧できる資料から関連箇所を探し、答えに使う | 20 5 章（検索。範囲 × 対象を SQL と RLS で）・6 章（資料の箇所だけを渡す・出典の検証） | 20 11.3、ISO-10・11、CP-16、X① |
| R4.3 | 「今年度の避難訓練はいつ？担当は誰？」→ その園の今年度の年間計画・担当表から、日程・担当者と資料名を返す | 20 5.1（年度・園）・6.2〜6.4（【資料で確認できたこと】＋出典の札＝資料の題） | 評価の例 1（3 回とも）・5・10・11、C1、`consult-answer-hana` `consult-citation-hana` |
| R4.4 | 日程だけ書いてあれば日程を答え、担当者は資料から確認できなかったと伝える | 20 6.1（「確かめること」の一覧に分ける）・6.3（出典の無い行の扱い・【資料では確認できなかったこと】） | 評価の例 2・3（3 回とも）、20 11.4 の答えの形のテスト、人 1 |
| R4.5 | 「雨の日の室内遊びを考えて」では、年齢・人数に合う案を出す | 20 6.1（問いを `idea` と見分ける）・6.6（前提のクラス：`getClassContext` の年齢・人数）・6.5（指示の全文の「考え」の分） | 20 11.4（前提のクラス）、評価の例 9、`consult-idea-hana` |
| R5.1 | 園がふだん使っている書式を選び、欄が埋まったファイルを受け取れる（貼り直しをなくす） | 30 0 章・4 章（記入エンジン）・6.6（出力） | 30 11.1（金の出力）、D1、人 3・4 |
| R5.2 | 園が、書式と、クラス・職員などの基本データを登録する | 30 3 章（書式）、土台 6.9（園・クラス・職員の API）、40 5 章（管理の画面）、30 7 章（まとめて入れる） | 30 11.2、D5・D6、A1・A2、I1 |
| R5.3 | 保育士が日付とクラスを選び、活動や子どもの様子を短く入力する | 30 5.1〜5.2（書式 → 日付・クラス → メモ。話して入力も） | D1・D7、`docs-memo-hana` |
| R5.4 | 日付・クラス名・担当者を対応する欄に入れ、メモをもとに記録の文を整える | 30 3.1（自動で入る欄 `date` `class_name` `class_staff`）・5.3〜5.4（AI の下書き）、土台 9.8 `getClassContext` | 30 11.2（自動の欄・下書き）、D1 |
| R5.5 | 入力されていない子どもの発言・出来事は補わない | 30 5.4〜5.6（依頼の文・プログラムで照らす・速いモデルでもう 1 回＝要確認の印 3 段）、409 `DOC_CHECKS_OPEN` | 30 11.2（`ruleCheck`・`doc.ground`・出力と確認が断られる）、`docs-checks-hana`、人 2 |
| R5.6 | 保育士が確かめて直し、元の書式を保った記入済みファイルを出力する | 30 6.1〜6.3（保存・別保存）・6.6（出力。元と同じ形式）・4 章 | 30 11.1・11.5、D1〜D3、`docs-ready-hana` `docs-preview-hana`、人 3・4 |
| R5.7 | 資料・基本データは直接登録できる | 20 3 章（資料の登録の画面）、土台 6.9＋40 5 章（園・クラス・職員を 1 つずつ） | C4、A1・A2 |
| R5.8 | Google Drive・OneDrive の指定した保存先から取り込める | 30 8 章（つなぐ・フォルダを選ぶ・取り込む。読むだけの権限）。ZIP の道も（8.7） | 30 11.3（にせのコネクタ・HTTP のにせ物）、ISO-19、I2・I3、人 6 |
| R5.9 | 職員表・クラス表が既存の表にある場合、提供元が導入支援として整理し、取り込む | 30 7 章（CSV／Excel／貼り付け → 下見 → 取り込む・配る紙）。本部が自分でもできる。提供元は、法人を作る CLI（土台 4.9）と、この画面を使う | 30 11.3、ISO-18、I1、X⑥、人 8 |
| R5.10 | Google Workspace の契約を利用の条件にしない | 方針 3（アプリ自前のログイン）。外部ドライブは任意（設定が無ければ出ない）。ZIP と直接の登録でいつでも使える | `no-network`（Google なしで全部のテストが通る）、I2 |
| R6.1 | 保育士が子どもと一緒にタブレットで遊べる（保育・療育の場） | 40 8 章（あそびば・こどもモード） | PL1〜PL5・PL7、人 9〜11 |
| R6.2 | 遊び専用の画面に入って楽しむもの | 40 8.2〜8.7（あそびば：声チャリ・でんしゃ・どうぶつタッチ・しゃぼんだま・おとあそび） | PL1〜PL5・PL10、`play-*` |
| R6.3 | 普段の画面でふと見つかる小さな仕掛け | 40 8.10（10 個。仕事の部品には重ねない） | PL6、`unit/home/web-rules.test.ts` |
| R6.4 | 例：動物をタップ・線路に触ると電車・声の大きさで自転車がジャンプ（声チャリ）。「触ったらどうなるかな」と試せる場所がいくつもある | 40 8.5（声チャリ。マイクは音の大きさだけ・録音しない）・8.6・8.7 | PL2〜PL5、`play-bike` `play-train` `play-animals`、人 9 |
| R6.5 | 急いでいるときはすぐ仕事に入れ、子どもと使うときは遊びを見つけられる | 40 3.1（入口が先・あそびは下）・8.2（あそびばの入口・ログイン画面からも入れる）・8.11（しずかモード）・8.9（こどもモード） | H1 ②・H10、PL1・PL6・PL7、`home-quiet` `kid-enter` |

---

## 9. 統合で直したこと（各文書の食い違い）

1. **スキーマを 1 か所に**：20・30・40 にあった SQL（`0100`・`0200`・`0300`）を土台 3.6〜3.8 に移し、各文書は「土台を見る」だけにした。
2. **API を 1 か所に**：`GET /home` の形は 40 だけ（土台から消した）。土台 6.9 に「どのパスを、どの文書が決めるか」の表。画面のパスは 40 2.1 だけ（20 の `#/consult` の書き方をやめた）。
3. **担当どうしの関数の形を 1 か所に**（土台 9.8）：`registerMaterialFromFile` は、20 の案（`AuthContext`・`fileId`）と 30 の案（`actor`・バイト列）が食い違っていた → `actor`＋`fileId` の 1 つに。`recentDocuments` に `status`。`getClassContext` の返すもの。`pinToggle`。数える名前と、だれが `bump()` を呼ぶか。
4. **方針 10 章を土台に入れた**：保育士は自園の全クラスを見られる／本部は書類を確認できる／`npm test` に E2E を入れない／デモの園の名前／ALB 180 秒／`AI_MODEL_CHAT_FALLBACK` など。土台の未決 18 個は「決まったこと」の表にした（土台 14 章）。
5. **各文書の「土台への依頼」**（20：11、30：13、40：12＋6、50：15＋3）を全部土台に入れ、依頼の章は「反映済み」にした。
6. **大きさ・名前の食い違い**：ZIP の上限（土台 200 MB・30 は 100 MB → **100 MB**）／絵の置き場所（40 は `tests/e2e/shots/`・土台は `.data/e2e/shots/` → **`.data/e2e/shots/<幅>/<名前>.png`**）／`innerHTML` を使ってよい場所（土台・40・50 で 3 通り → **`web/` では使わない。`DOMParser` はスプライトの 1 か所**）／S3 の `web-rules` のテストの置き場所（`tests/static/` は F0 のもの → `tests/unit/home/`）／CI の定義の持ち主（だれでもなかった → **F0**）／`UiCan` の名前（30 の `template.manage` → `templateManage`、40 の ZIP の門番 `materialManage` → `importFiles`）／30 の「要望 6」→「要望 5」。
7. **P0 から外したもの**（土台 13 章へ）：40 の「よく使う言い回し」（表 `user_phrases`・API 2 つ・`phraseButton`）と「ホームの並べかえ」（列 `home_order`・`order`）。開くものは 11 → 9 個。
8. **画面の文から実在の会社の名前を外した**（40 の設定の画面の文。「導入の担当（提供元）」に）。
9. **用語集**（土台 15 章）と、**P1 の 1 つの一覧**（土台 13 章）を作った。

---

## 10. 未決（決めてほしいこと）

各文書の終わりの「未決・気になる点」のうち、**リードに決めてほしいもの**をここに集めた（番号は順不同）。

1. **`org:export`・`org:purge` を P0 に入れた**（CLI だけ。50 の依頼）。土台の前の版では P1。契約の終わりの手順に要るので入れたが、作る量が増える（F0）。
2. **CSP のスタイル**：方針 10 は `style-src` に `'unsafe-inline'`。設計は、より狭い `style-src-attr 'unsafe-inline'`（属性だけ）にした（土台 4.7・50 7.4）。スプライトに `<style>` の要素があれば方針の書き方に広げる、という逃げ道つき。方針の文字どおりにするか。
3. **「よく使う言い回し」「ホームの並べかえ」を P1 に移した**（統合の判断。要望 1〜6 に要らない）。戻すか。
4. **Google Drive は `drive.readonly`（制限つきの権限）**で、Google の審査（年ごとのセキュリティ評価をふくむ）が要る見こみ（30 8.2）。審査が済むまでは ZIP と OneDrive だけで出すか。フォルダを選ぶ形（`drive.file`＋Picker）に変えるか。
5. **`/healthz` が DB を見ない**形にした（DB の切りかえの間に全部のタスクが入れかわるのを防ぐ。DB は `/readyz` とアラームで見る）。
6. **AI の上限の既定**（法人の月 1 億・1 人 1 日 30 万トークン）。300 人が毎日使うと、月の上限に近い見積もり。本物の AI の評価のあとで値を決める人と時期。
7. **標準の大きさ（`standard`）は NAT 1 つ・DB は 1 つの AZ**（50 2 章）。最初の利用先（約 10 園・約 300 人）をどの大きさで始めるか。
8. **相談をふくむ書き出し**（`org:export --include-consult`）を、どんな条件で許すか。**監査の記録の保存期間**（いまは消さない）。
9. **Google Fonts を P0 で使う**（方針 10）。利用者の端末が Google につなぐことを、法人への知らせに入れる。
10. **こどもモードを出る確かめ**は、かんたんなもの（40 8.9）。パスワードにするか。あそんでいる間も 15 分で大人のデータは片づく。
11. **確かめられていないこと**：各社の AI の API の形・AWS の公式の文書は、この環境から直接は開けなかった（検索の要約で読んだ）。本物の Excel・Word・iPad・AWS でも動かしていない（7.3 で確かめる）。
12. **staging でにせの AI を使えない**（`NODE_ENV=production` では `AI_PROVIDER=fake` で起動しない決まり）。staging にも本物の AI のキーが要る。
13. **3 つめのデモの園の名前**「みほん第三保育園（主任のいない園）」と、**CI の定義の持ち主＝F0** は、統合で決めた。
14. **急ぎの言葉の知らせ**（相談に「誤飲」「けが」などがあると、先に「まず園長・主任に」と出す。20 6.7）を P0 に残した。多めに出る。要るか。
15. **検索の言葉が URL（`?q=`）に入る**（20・30 の一覧の API）ため、ALB のアクセスログを取らないことにした（50 7.8）。検索を `POST` に変えてログを取るか。
16. **通信が切れたら答えを止める**（土台 6.8）。園の Wi-Fi が切れやすいと「もう一度きく」が増える。裏で最後まで作る形は P1。
17. **必須の欄が空でも出力は止めない**（確かめを 1 回出すだけ。確認を頼むのは止める）。自動で入る欄（日付・クラス名・担当者）は、P0 では手で直せない（30 15 章）。
18. **方針の文書に実在の会社の名前がある**（`01-principles.md` の提供元の名前。`00-requirements.md` の提供元と最初の利用先）。設計・コード・画面の文には入れていない。方針の文書を「提供元」に直すか。
