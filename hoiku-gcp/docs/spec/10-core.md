# 10 土台の設計（ほいくAI AWS版）

> **注記（2026-12-06）**：この文書は、前の版（AWS 前提）の設計のままで、書きかえていません。オーナーの指示で、置き場所は Google Cloud（Cloud Run → Cloud SQL）に変わりました。AWS の言葉（ALB・Fargate・RDS・CDK など）は、`50-infra-ops.md` の読みかえ表で読みかえてください。いまの動きは `70-integrated.md` と `../gcp-runtime.md` が正しいです。

この文書は、ほかの設計（20 相談・資料／30 書式・書類・取り込み・外部ドライブ／40 画面・ホーム・あそび・解放／50 インフラ・運用）が上に乗る**土台**を決める。
`00-requirements.md`（要望）と `01-principles.md`（方針。以下「方針」）に従う。方針 10 章（あとからの決定）と、20・30・40・50 からの変更依頼は、**この版にすべて反映した**（何を決めたかは 14 章、作る順番と確かめ方は `60-build-plan.md`）。

**この文書が「ただ 1 つの出どころ」になるもの**（ほかの文書は、ここを指すだけにする）：

| もの | 場所 |
|---|---|
| 表・列・RLS・GRANT（S1〜S3 のマイグレーションの中身もふくむ） | 3 章 |
| 権限の表（役割 × 付与 × action） | 5.2 |
| 土台のエラーコード・API の形の約束・どのパスをどの文書が決めるか | 6 章（6.9 の終わりの表） |
| 設定（環境変数）の名前 | 8 章 |
| 担当どうしが呼び合う関数の形 | 9.8 |
| だれがどのファイルを書くか | 11 章 |
| P1（あとで）の一覧 | 13 章 |
| 画面の言葉（1 つのことに 1 つの言葉） | 15 章 |

- 識別子・表の名前・列の名前・API のパスは英語。説明は日本語。
- 例に出す法人・園・人はすべて架空（法人「みほん福祉会（デモ）」、園「みほん第一保育園」「みほん第二保育園」、職員「山田 はな」。方針 10）。
- AI のモデル名はこの文書にもコードにも書かない。設定（環境変数）で渡す。
- 「確かめた」と書いたものは、この環境で実際に動かした（12 章）。動かしたコードは
  `/tmp/claude-0/-home-user-testar/8fee5ed7-9c25-504d-a592-94b019ec12b1/scratchpad/aws/design/probe-core/` にある。

## 0. 先に結論（ほかの設計を書く人が最初に読むところ）

1. **組み合わせは動く**：Node 22.23 が `.ts` をそのまま実行（ビルドなし）＋ Hono 4 ＋ `pg` ＋ PGlite 0.6（`pg` の Pool にそのまま差しこめる）＋ pgvector ＋ RLS。同じテストが PGlite と本物の PostgreSQL 16 の両方で通った。
2. **DB の入口は 3 つだけ**：`db.tx(scope, fn)`（ふつうの処理。RLS が効く）／`db.system(fn)`（法人をまたぐ処理。使ってよい場所は決まっている）／`db.admin(fn)`（マイグレーションだけ）。どれも 1 回の呼び出しが 1 トランザクション。**入れ子は例外になる**（PGlite は接続が 1 本なので、入れ子は止まってしまう）。
3. **RLS は「法人」に加えて、方針 2 の「見える範囲」3 つ（相談・資料・書類）まで DB で守る**。そのために `db.tx` は `app.org_id` `app.user_id` `app.role` `app.nursery_id` の 4 つをトランザクションに入れる。AI の資料検索は `material_chunks` を読むだけで、見てはいけない資料が**結果に出ない**。
4. **ID は UUID v7**（アプリで作る。DB の既定値 `new_id()` もある）。
5. **API の形**：`/api/v1`、成功は `{ "data": … }`、失敗は `{ "error": { "code", "message" } }`。見えないものは 404（ない ID と完全に同じ答え）。作る API は `Idempotency-Key`、直す API は `version`。「別保存」は書類の本文だけ。
6. **AI を呼ぶあいだトランザクションを持たない**。AI を呼ぶ API は SSE（文字が流れる形）かジョブにする。
7. **ほかの人とぶつからない分け方**：共有ファイル（`server/src/modules.ts`、`web/js/routes.js` など）は土台（F0）がすべての行を先に書き、各担当は自分のフォルダだけを書く。マイグレーションのファイルも担当ごとに分ける（中身は 3 章で決めてある。11 章）。
8. **1 つのことは 1 か所で決める**：表は 3 章、API は「そのパスを持つ文書」1 つ（6.9 の終わりの表）、言葉は 15 章。食い違いを見つけたら、持ち主の文書を直し、ほかは指すだけにする。

---

## 1. リポジトリの形

### 1.1 フォルダとファイル

```
hoiku-aws/
  package.json  package-lock.json  tsconfig.json  tsconfig.web.json  .nvmrc  .gitignore  .dockerignore
  .env.example                 設定の見本（値は入れない）
  Dockerfile                   S4
  README.md                    S4
  docs/spec/                   設計
  server/
    migrations/
      0001_core.sql            この文書 3 章の DDL（F0）
      0002_vector.sql          埋め込みの列（F0）
      0100_consult_materials.sql   S1（中身は 3.6）
      0200_forms.sql               S2（中身は 3.7）
      0300_home_play.sql           S3（中身は 3.8）
    src/
      main.ts                  起動：設定を読む → DB を開く → 版を確かめる → アプリを組む → ジョブを動かす → 待ち受け
      shutdown.ts              止まり方（shutdown(deps, server, opts)。9.9）
      app.ts                   buildApp(deps)：ミドルウェアを並べ、modules.ts の各モジュールをつなぐ
      modules.ts               モジュールの一覧（F0 が全行を書く。各担当は触らない）
      deps.ts                  Deps 型と createDeps(config)
      config.ts                環境変数 → Config（足りなければ起動しない）
      lib/
        errors.ts              AppError と、土台のエラーコードの表
        ids.ts                 newId()（UUID v7）・isUuid()
        clock.ts               Clock・SystemClock・jstDate()・jstParts()
        fiscal.ts              fiscalYearOf()（4 月はじまり。1 か所だけ）
        logger.ts              Logger（本文を書かない）
        validate.ts            入力の確かめ（v.object など。外部パッケージなし）
        text.ts                normalizeLoginId()・normalizeName()・NFKC・全角半角
        crypto.ts              sha256()・randomToken()・seal(key, plain, aad)/open(key, sealed, aad)（AES-256-GCM。aad＝結びつける行の ID）
        cursor.ts              ページ送りのカーソル
        semaphore.ts           同時に動かす数の制限
        zip.ts                 unzipSafe()・listZip()・unzipOne()・zipBytes()（fflate。展開量の上限つき。6.6）
        xml.ts                 xmlTokens()・xmlEscape()（DOCTYPE があれば止める）
        bigram.ts              indexTokens()・queryTokens()・toTsQuery()（二文字の組。切り方は 20 4.6。fake の埋め込みと資料の検索が同じものを使う）
      db/
        types.ts               Db・Sql・DbScope
        pg.ts                  PgDb（pg.Pool の上の実装。PGlite も本物もこれ 1 つ）
        open.ts                openDb(config)：postgres:// か pglite://
        migrate.ts             migrate()・assertMigrated()
      http/
        route.ts               defineRoute()（権限の名前・入力の形・トランザクションの持ち方を 1 か所で宣言）
        respond.ts             ok()・created()・page()
        sse.ts                 sseStream()（イベントの形・ping）
        upload.ts              receiveUpload()（生の本文 → FileStore）
        download.ts            sendFile()・sendBytes()（ヘッダーをそろえて流す。6.6）
        static.ts              web/ の配信と SPA の戻り先
        middleware/
          request-id.ts  security-headers.ts  origin.ts  session.ts  kid-mode.ts
          body-limit.ts  access-log.ts  error.ts
      auth/
        password.ts            scrypt・パスワードの決まり・初期パスワード
        weak-passwords.ts      使えないパスワードの一覧
        login.ts               ログインの流れ・ロック
        sessions.ts            セッションを作る・読む・切る・setKidMode()（4.8）
        context.ts             AuthContext を組み立てる
        routes.ts              /auth/*・/me・/public/orgs/:code
      policy/
        actions.ts             Action の一覧（権限表の行）
        policy.ts              decide()・can()・assertCan()・見える範囲の関数（純粋な関数だけ）
        matrix.ts              権限表をデータにしたもの（テストが読む）
      audit/
        audit.ts               writeAudit()・action の名前
        routes.ts              /audit
      master/
        nurseries.ts  classes.ts  class-staff.ts  users.ts  rollover.ts  context.ts（getClassContext・masterCounts）  routes.ts  index.ts
      grants/
        grants.ts  routes.ts
      settings/
        settings.ts  routes.ts
      files/
        types.ts               FileStore
        local.ts  s3.ts        実装
        registry.ts            files の表（キーを作る・付けかえる・消す）
        sniff.ts               中身から種類を見分ける
        routes.ts              /uploads
      ai/
        types.ts               AiProvider・Ai（入口）
        gateway.ts             上限・呼び直し・利用の記録
        usage.ts               ai_usage・usage_counters への記録
        errors.ts              AiError → AppError
        providers/fake.ts      にせの AI（F0）
        providers/openai.ts  providers/gemini.ts  providers/http.ts     S1
      jobs/
        types.ts  queue.ts  worker.ts  schedule.ts  purge.ts（ops.purge。中身は 50 9.3）  routes.ts
      counters/
        counters.ts            bump()・read()・readToday()（9.8）
      home/        index.ts …  S3（F0 は役割ごとの固定の答えを返す仮の実装を置く）
      consult/     index.ts …  S1
      materials/   index.ts …  S1
      templates/   index.ts …  S2
      documents/   index.ts …  S2
      ooxml/       …           S2
      imports/     index.ts …  S2
      drive/       index.ts …  S2
      unlocks/     index.ts …  S3
      play/        index.ts …  S3
      usage/       index.ts …  S3
  web/
    index.html                 骨組みだけ（インラインの script / style なし）
    css/                       tokens.css base.css shell.css components.css overlays.css cast.css
      screens/                 login.css(F0) home.css(S3) consult.css(S1) docs.css(S2) admin.css(S3) play.css(S3)
    assets/                    sprite.svg  tex/*.svg  img/*.svg（img/play-*.svg は S3）
    js/
      main.js                  起動：スプライトを差しこむ → /me → ルーターを動かす
      routes.js                パス → 画面ファイル の表（F0 が全行を書く）
      nav.js                   役割ごとの入口・下タブ・横ナビの表（F0 が書き、S3 が引きつぐ）
      core/
        api.js                 fetch の包み（ヘッダー・エラー・SSE・アップロード・signal）
        router.js              History API のルーター（フォーカス・aria-current・題）
        session.js             ログイン状態・ログアウト
        idle.js                自動ログアウトの時計（4.4）
        net.js                 つながっているかの見はり（40 9.6）
        store.js               端末への保存（利用者ごとに分け、ログアウトで消す）
        dom.js  format.js  errors.js
      ui/                      icons.js cast.js fx.js overlays.js shell.js text.js form.js upload.js
      lib/
        ai-text.js             parseAiText()・renderAiText()（AI の文を描く、ただ 1 つの部品。中身は 50 7.3。F0）
      screens/
        login.js  password.js  not-found.js          F0
        home/      S3 ／ consult/ materials/ S1 ／ docs/ templates/ import/ drive/ S2
        admin/     S3（園・クラス・職員・付与・監査・設定） ／ play/ S3
  infra/                       S4（package.json は別。bin/ lib/ test/ cdk.json）
  tools/
    cli.ts                     運営用 CLI の入口（F0）
    cli/                       org.ts user.ts db.ts demo.ts usage.ts files.ts（F0。4.9）
    dev.ts                     ローカル起動（PGlite＋デモ法人）（F0）
    demo/
      seed.ts                  法人・園・クラス・職員・付与（F0）
      seed-materials.ts        S1 ／ seed-templates.ts S2 ／ seed-extras.ts S3
      files/                   デモ用の資料・書式（S1・S2）
    eval/                      S1（本物の AI での評価。キーがあるときだけ）
  tests/
    helpers/                   backend.ts app.ts client.ts fake-clock.ts demo.ts oracle.ts no-network.ts must.ts（F0）
    fixtures/                  forms/（S2。架空の用紙と見本合わせ） ほか、各担当のテスト用のファイル
    static/                    置いてはいけないものの検査（F0）
    unit/                      core/ web/（F0） consult/ materials/ ai/（S1） forms/（S2） home/（S3）
    api/                       core/（F0） consult/ materials/（S1） forms/（S2） home/（S3）
    pg/                        本物の PostgreSQL でだけ動かすもの（同時実行）（F0 ほか）
    e2e/                       run.ts helpers.ts core.e2e.ts security.e2e.ts（F0） *.e2e.ts（各担当）
  .github/workflows/ci.yml     CI（F0 が置く。中身は 50 10.6）
```

`server/src/` の決まり：

- 1 ファイル 1 つの役目。モジュールのフォルダ（`master/` など）は「`routes.ts`＝HTTP の入口」「それ以外＝仕事」で分ける。`routes.ts` は SQL を書かない。
- モジュールどうしは `index.ts` が出しているものだけを使う（たとえば取り込み（S2）は `master/users.ts` の `saveUser()` を呼ぶ。別の保存の道を作らない）。
- `lib/` はどのモジュールにも頼らない。`policy/` は `lib/` だけに頼り、DB を読まない。

### 1.2 コマンド

| コマンド | 中身 | すること |
|---|---|---|
| `npm run dev` | `node --watch --env-file-if-exists=.env tools/dev.ts` | PGlite（`.data/pglite`）・フォルダ保存（`.data/files`）・にせの AI・デモ法人でローカル起動。`http://localhost:8787/o/demo` |
| `npm start` | `node server/src/main.ts` | 本番と同じ起動（設定は環境変数） |
| `npm run typecheck` | `tsc -p tsconfig.json && tsc -p tsconfig.web.json` | 型の確かめ（出力なし） |
| `npm test` | `npm run typecheck && npm run test:unit` | 型＋置いてはいけないものの検査＋単体＋API。**キーなし・ネットなし・ブラウザなし**（PGlite・にせの AI）。方針 10 |
| `npm run test:unit` | `node --test "tests/static/**/*.test.ts" "tests/unit/**/*.test.ts" "tests/api/**/*.test.ts"` | 画面を使わないテスト |
| `npm run test:pg` | `TEST_DB=postgres node --test "tests/api/**/*.test.ts" "tests/pg/**/*.test.ts"` | 同じ API テスト＋同時実行のテストを本物の PostgreSQL 16 で。**納品前の必須チェック**（方針 10） |
| `npm run e2e` | `node tests/e2e/run.ts [名前…]` | Playwright（幅 390・820・1440 × 3 役割）。引数があれば、名前がその文字で始まる `*.e2e.ts` だけを動かす（例 `npm run e2e -- consult`）。Chromium が無ければ**失敗**して入れ方を出す（黙って飛ばさない）。スクリーンショットは `.data/e2e/shots/<幅>/<名前>.png`。各 `*.e2e.ts` は `export const requiredShots: string[]`（`'390/home-hana'` の形）を出し、`run.ts` は、動かしたファイルの分が**全部あること**を最後に確かめる（無ければ失敗。一覧は 60-build-plan） |
| `npm run check` | `npm test && npm run test:pg && npm run e2e && npm --prefix infra run check` | 全部（`infra/node_modules` が無ければ最後の 1 つは「入っていません」と出して失敗）。納品の条件は 60 |
| `npm run eval` | `node --env-file-if-exists=.env tools/eval/run.ts` | 本物の AI での確かめ（キーがあるときだけ。S1） |
| `npm run cli -- <命令>` | `node --env-file-if-exists=.env tools/cli.ts` | 運営用 CLI（4.9） |
| `npm run migrate` | `npm run cli -- db:migrate` | マイグレーション |
| `npm run synth` | `npm --prefix infra run synth` | `cdk synth`（S4） |

`infra/package.json` の `check` は `npm run typecheck && npm test && npm run synth`（S4）。CI の段は 50 10.6。

- **ビルドはしない**。Node 22.18 以上は `.ts` を型だけ取りのぞいてそのまま実行する（この環境の 22.23.5 で確かめた。警告も出ない）。本番のコンテナも `node server/src/main.ts`。
  そのための書き方の決まり（`tsconfig.json` の `erasableSyntaxOnly` が守らせる）：`enum`・`namespace`・コンストラクタ引数の `private x` を使わない／相対 import は `.ts` まで書く／型だけの import は `import type`。
- もしビルドが要るようになったら `tsc` の `rewriteRelativeImportExtensions` で `dist/` に出せる（出力できることは確かめた）。P0 では使わない。
- `web/` は素の JS。先頭に `// @ts-check` を書き、JSDoc の型を `tsconfig.web.json`（`allowJs` `checkJs` `noEmit`）で確かめる。

`tsconfig.json`（確かめたもの）：

```json
{
  "compilerOptions": {
    "target": "ES2023", "module": "NodeNext", "moduleResolution": "NodeNext",
    "strict": true, "noUncheckedIndexedAccess": true, "exactOptionalPropertyTypes": true,
    "noEmit": true, "allowImportingTsExtensions": true, "erasableSyntaxOnly": true,
    "verbatimModuleSyntax": true, "skipLibCheck": true, "types": ["node"]
  },
  "include": ["server/src", "tools", "tests"]
}
```

### 1.3 外部パッケージ

入れるのは下の表だけ。どれも 2026-12-03 に `npm view <名前> version` で実在と版を確かめた。

| 入れる場所 | パッケージ | 版 | 使いみち |
|---|---|---|---|
| dependencies | `hono` | 4.13.23 | ルーティング・Cookie・SSE |
| | `@hono/node-server` | 2.1.11 | Node の HTTP サーバー・静的ファイル |
| | `pg` | 8.23.1 | PostgreSQL |
| | `fflate` | 0.8.3 | ZIP（xlsx／docx／ZIP 取り込み） |
| | `@aws-sdk/client-s3` | 3.1184.0 | S3（`FILE_STORE=s3` のときだけ読みこむ） |
| devDependencies | `typescript` | 7.0.2 | 型の確かめだけ |
| | `@types/node` | 22.20.7 | Node 22 の型（`@types/node` の最新は 26 系なので 22 系を指定する） |
| | `@types/pg` | 8.23.1 | |
| | `@electric-sql/pglite` | 0.6.1 | ローカル・テストの DB |
| | `@electric-sql/pglite-pgvector` | 0.1.1 | PGlite 用の pgvector（0.6 では別パッケージ。peer は pglite 0.6.1 ちょうど） |
| | `playwright` | 1.65.2 | E2E |
| `infra/package.json` | `aws-cdk-lib` 2.278.0／`constructs` 10.8.1／`aws-cdk` 2.1149.0／`typescript` | | S4 |
| dependencies（S1 が使う） | `pdfjs-dist` | 6.5.438 | PDF から文字を取り出す（20 4.1。絵を描く任意の部品は入れない。イメージに入れるかどうかの確かめは 50 4.3） |

版の決まり：

- `package.json` には**ぴったりの版**を書く（`^` を付けない）。`package-lock.json` をコミットし、入れるときは `npm ci`。
- 上げるのは月に 1 回、まとめて。上げたら `npm test` と `npm run test:pg`。PGlite と `pglite-pgvector` は必ず組で上げる。
- PGlite は dev 用。本番のイメージは `npm ci --omit=dev` なので、`db/open.ts` は `pglite://` のときだけ動的 import する。
- **入れないもの**（Node 22 と自前の小さなコードで足りる）：ORM、`zod`、`dotenv`（`--env-file`）、テストランナー（`node:test`）、`uuid`、`bcrypt`／`argon2`（`node:crypto` の scrypt）、AI 各社の SDK（`fetch`）、`multer`、xlsx／docx を作り直すライブラリ、ログのライブラリ、日付のライブラリ、`iconv-lite`（`new TextDecoder('shift_jis')` で Shift_JIS が読めることを確かめた）。
- パッケージを足したいときは、この表に行を足す PR を F0 の担当に出す（勝手に足さない）。

---

## 2. データベースのしくみ（確かめたコードつき）

### 2.1 ロールは 3 つ

| ロール | 何か | RLS |
|---|---|---|
| `hoiku_app` | ふつうの処理が使うロール（ログイン不可。`SET LOCAL ROLE` でなる） | 効く。法人（＋相談・資料・書類は人）で絞られる |
| `hoiku_system` | 法人をまたぐ処理のロール（ログイン不可） | 効くが、全行を通す policy を持つ |
| 接続するロール | 本番は `hoiku_login`（`NOINHERIT`。自分では何の権限も持たない）。PGlite はスーパーユーザー `postgres` | — |

- スーパーユーザーと `BYPASSRLS` のロールは RLS を素通りする。PGlite はスーパーユーザーでつながるので、**どちらの DB でもトランザクションの最初に `SET LOCAL ROLE` を必ず行う**。これで同じコード・同じ SQL が両方で同じ意味になる。
- 本番の `hoiku_login` は `NOINHERIT` なので、`SET LOCAL ROLE` を忘れた SQL は「権限がありません（42501）」で必ず失敗する（開いたまま漏れる、が起きない）。本物の PostgreSQL 16 で確かめた。
- 表の持ち主（マイグレーションを流すロール。RDS ではマスターユーザー）にも `FORCE ROW LEVEL SECURITY` で RLS を効かせる。持ち主でも、ロールを選ばずに読むと 0 行（確かめた）。
- 表を作る・変えるのはマイグレーションだけ。`hoiku_app`／`hoiku_system` は表を作れない。

`db.system()` を呼んでよい場所（`tests/static/db-system.test.ts` がファイル名で検査する）：

| 場所 | 理由 |
|---|---|
| `auth/login.ts` `auth/sessions.ts` `auth/password.ts` | ログイン前は法人が分からない。パスワードの表は `hoiku_app` から書けない |
| `jobs/worker.ts` `jobs/schedule.ts` | 全法人のジョブを取る・全法人に定期のジョブを入れる |
| `jobs/purge.ts` | 古い記録の掃除（`ai_usage`・終わった `jobs`・日ごとの `usage_counters`。`hoiku_app` に DELETE が無い。50 9.3） |
| `consult/retention.ts` | 相談の保存期間の掃除（`conversations`・`messages` に `hoiku_app` の DELETE が無い。20 7.9）。**必ず `org_id = ジョブの法人` を条件に入れる**（`tests/static/system-sql.test.ts` が見る） |
| `tools/cli/*.ts` `tools/demo/*.ts` | 提供元の作業 |
| `tests/helpers/*.ts` | テストの準備 |

### 2.2 `Db` の実装（PGlite も本物も同じ 1 つ）

PGlite 0.6 には `pg` 用の差しこみ口（`@electric-sql/pglite/node-postgres` の `createPgConfig`）がある。これを `pg.Pool` に渡すと、PGlite が「接続 1 本の PostgreSQL」として動く。だから実装は `PgDb` の 1 つで足りる。

```ts
// server/src/db/pg.ts（確かめた形。細かい型は 9.1）
import pg from 'pg';
import { AsyncLocalStorage } from 'node:async_hooks';

pg.types.setTypeParser(1082, (v: string) => v);            // date は 'YYYY-MM-DD' の文字列で受け取る
pg.types.setTypeParser(20, (v: string) => {                 // bigint は number（安全な範囲だけ）
  const n = Number(v); if (!Number.isSafeInteger(n)) throw new Error('int8 out of range'); return n;
});

export class PgDb implements Db {
  readonly #pool: pg.Pool;
  readonly #inTx = new AsyncLocalStorage<true>();

  async #run<T>(setup: readonly Stmt[], fn: (sql: Sql) => Promise<T>): Promise<T> {
    if (this.#inTx.getStore()) throw new Error('Db: nested transaction (pass the Sql you already have)');
    const client = await this.#pool.connect();
    const sql: Sql = { /* client.query を包むだけ */ };
    try {
      await client.query('BEGIN');
      for (const [text, params] of setup) await client.query(text, params);
      const out = await this.#inTx.run(true, () => fn(sql));
      await client.query('COMMIT');
      return out;
    } catch (e) {
      try { await client.query('ROLLBACK'); } catch { /* 接続が切れている */ }
      throw e;
    } finally { client.release(); }
  }

  tx<T>(scope: DbScope, fn: (sql: Sql) => Promise<T>): Promise<T> {
    const s = scope.kind === 'job'
      ? { orgId: scope.orgId, userId: '', role: 'job', nurseryId: '' }
      : { orgId: scope.orgId, userId: scope.userId, role: scope.role, nurseryId: scope.nurseryId ?? '' };
    assertUuid(s.orgId); if (s.userId) assertUuid(s.userId); if (s.nurseryId) assertUuid(s.nurseryId);
    return this.#run([
      ['SET LOCAL ROLE hoiku_app'],
      [`SELECT set_config('app.org_id', $1, true), set_config('app.user_id', $2, true),
               set_config('app.role', $3, true), set_config('app.nursery_id', $4, true)`,
       [s.orgId, s.userId, s.role, s.nurseryId]],
    ], fn);
  }
  system<T>(fn: (sql: Sql) => Promise<T>): Promise<T> { return this.#run([['SET LOCAL ROLE hoiku_system']], fn); }
  admin<T>(fn: (sql: Sql) => Promise<T>): Promise<T> { return this.#run([], fn); }
}

// server/src/db/open.ts
export async function openDb(config: Config): Promise<Db> {
  if (config.databaseUrl.startsWith('pglite://')) {
    const { PGlite } = await import('@electric-sql/pglite');
    const { vector } = await import('@electric-sql/pglite-pgvector');
    const { createPgConfig } = await import('@electric-sql/pglite/node-postgres');
    const dataDir = config.databaseUrl === 'pglite://memory' ? undefined : config.databaseUrl.slice('pglite://'.length);
    const lite = await PGlite.create({ ...(dataDir ? { dataDir } : {}), extensions: { vector } });
    return new PgDb(new pg.Pool(createPgConfig(lite) as unknown as pg.PoolConfig), () => lite.close());
  }
  return new PgDb(new pg.Pool({
    connectionString: config.databaseUrl, max: config.dbPoolMax,
    statement_timeout: 15_000, idle_in_transaction_session_timeout: 30_000,
    ssl: config.dbSsl ? { rejectUnauthorized: true } : false,
  }));
}
```

大事な点：

- `SET LOCAL` と `set_config(…, true)` はそのトランザクションの中だけで効く。接続をプールに返したあと、次の利用者に前の人の値が残らない（同じ接続で続けて確かめた）。
- `set_config` の値は必ず `$1` で渡す。**SQL は文字列をつなげて作らない**（`tests/static/sql.test.ts` が、`query(` の第 1 引数に `${` と `+` が無いことを検査する。列名を切りかえたいときは、決まった文字列の表から選ぶ）。
- PGlite は接続が 1 本。並んだ `db.tx` は順番待ちになる（40 本を同時に流して、混ざらないことを確かめた）。入れ子は順番待ちのまま止まるので、`AsyncLocalStorage` で見つけて例外にする（確かめた）。
- だから**長い仕事（AI の呼び出し・scrypt・ファイルの読み書き）をトランザクションの中でしない**。`Ai`（9.3）は自分で短いトランザクションを開くので、`db.tx` の中から呼ぶと入れ子の例外になる。これが守らせる仕組み。
- 時刻は SQL の `now()` に頼らず、`clock.now()` を引数で渡す（テストで時計を進められる。列の `default now()` は書き忘れたときの保険）。
- 分離レベルは既定（READ COMMITTED）。行を取り合う処理は `SELECT … FOR UPDATE`（書類の保存）か `FOR UPDATE SKIP LOCKED`（ジョブ）を使う。

### 2.3 リクエストとトランザクション

```
リクエスト
 ├ middleware/session.ts   Cookie → db.system で sessions・users・orgs・grants を 1 回読む → AuthContext
 └ defineRoute の中
     tx: 'request'（既定）  db.tx(scopeOf(auth), sql => handler({ sql, … })) … 1 リクエスト 1 トランザクション
     tx: 'manual'          handler が自分で db.tx を必要な回数だけ開く（AI を呼ぶ・SSE・アップロード）
```

`scopeOf(auth)` は `{ kind: 'user', orgId, userId, role, nurseryId }`。役割と所属園は**毎回セッションの確認で DB から読んだ値**で、画面から来た値は使わない。

SSE の相談の例（20 がこの形で書く）：
①`db.tx`：会話が本人のものか確かめ、利用者の発言を保存、資料を検索 → コミット
②トランザクションなしで AI を呼び、文字を流す
③`db.tx`：AI の発言・出典を保存。

### 2.4 マイグレーション

- ファイル名は `NNNN_名前.sql`（`^\d{4}_[a-z0-9_]+\.sql$`）。番号の小さい順に、1 ファイルを 1 トランザクションで流す。
- 流した記録は `schema_migrations(name, checksum, applied_at)`。**流したあとでファイルを書きかえると、次の実行はエラーで止まる**（SHA-256 を比べる）。直すときは新しい番号のファイルを足す。
- 同時に 2 つ動いても壊れないよう `pg_advisory_xact_lock(4841001)` を取る。
- 先頭に `-- requires-extension: vector` と書いたファイルは、その拡張が入れられる DB でだけ流す。無いとき、ふつうはエラー。テストの本物の PostgreSQL（pgvector なし）でだけ `skipMissingExtensions` で飛ばす（2.6）。
- 番号の割り当て：`0001`〜`0099` F0／`0100`〜`0199` S1／`0200`〜`0299` S2／`0300`〜`0399` S3。P0 のファイルは `0001`・`0002`（F0）と `0100`・`0200`・`0300`（各担当が 1 本ずつ）の 5 本で、**中身は全部この文書の 3 章にある**。作っている途中で列を足したくなったら、3 章を直す PR を出してから、自分の番号で足す。
- 本番：アプリのコンテナはマイグレーションを流さない（表の持ち主のパスワードをアプリに渡さないため。方針 10）。デプロイの手順で `npm run cli -- db:migrate` を 1 回だけの ECS タスクとして流す（50 6.5）。アプリは起動のとき `assertMigrated()` で「ファイルが全部流れているか」を確かめ、足りなければ起動しない。
- 新旧のイメージが数分いっしょに動くので、マイグレーションは「前のイメージでも動く形」（足すだけ）にする。そうでないファイルは先頭に `-- breaking` と書く。`db:migrate` は、その行のあるファイルを `--allow-breaking` なしでは流さない（50 6.5）。
- `npm run dev` とテストは自動で流す（PGlite では接続するロールがそのまま持ち主）。
- データを直すマイグレーションは、先頭で `set local role hoiku_system` をする（持ち主にも RLS が効くため）。

`db/migrate.ts` の中身（確かめた形）：

```ts
export async function migrate(db: Db, dir: string, opts: { skipMissingExtensions?: boolean } = {}): Promise<string[]> {
  const files = (await readdir(dir)).filter((f) => /^\d{4}_[a-z0-9_]+\.sql$/.test(f)).sort();
  const applied: string[] = [];
  await db.admin(async (sql) => {
    await sql.query('select pg_advisory_xact_lock(4841001)');
    await sql.query(`create table if not exists schema_migrations (
      name text primary key, checksum text not null, applied_at timestamptz not null default now())`);
  });
  for (const name of files) {
    const body = await readFile(join(dir, name), 'utf8');
    const checksum = createHash('sha256').update(body).digest('hex');
    await db.admin(async (sql) => {
      await sql.query('select pg_advisory_xact_lock(4841001)');
      const done = await sql.query<{ checksum: string }>('select checksum from schema_migrations where name = $1', [name]);
      if (done.rows[0]) {
        if (done.rows[0].checksum !== checksum) throw new Error(`migration ${name} was changed after it was applied`);
        return;
      }
      const need = /^-- requires-extension: (\w+)$/m.exec(body)?.[1];
      if (need && (await sql.query('select 1 from pg_available_extensions where name = $1', [need])).rowCount === 0) {
        if (opts.skipMissingExtensions) return;
        throw new Error(`migration ${name} needs extension ${need}`);
      }
      await sql.query(body);                       // 引数なしの query は、複数の文をまとめて流せる
      await sql.query('insert into schema_migrations (name, checksum) values ($1, $2)', [name, checksum]);
      applied.push(name);
    });
  }
  return applied;
}
```

### 2.5 本番の DB の用意（1 回だけ。`npm run cli -- db:bootstrap`）

`DATABASE_ADMIN_URL`（または `DB_ADMIN_USER`・`DB_ADMIN_PASSWORD`。8 章）でマスターユーザーとしてつなぎ、次を行う。**何回流してもよい**（`hoiku_login` がもうあれば、`alter role hoiku_login password $1` で `APP_DB_PASSWORD` に合わせるだけ）。本物の PostgreSQL 16 で、スーパーユーザーではない `CREATEROLE` のロールを持ち主にして確かめた（RDS のマスターユーザーと同じ立場）。

```sql
-- ① マイグレーション（0001 が hoiku_app / hoiku_system を作る）
-- ② アプリがつなぐロール。パスワードは環境変数 APP_DB_PASSWORD（Secrets Manager）から $1 で渡す
create role hoiku_login login password $1 noinherit nosuperuser nobypassrls nocreaterole nocreatedb;
grant hoiku_app, hoiku_system to hoiku_login with inherit false, set true;
```

アプリは起動のとき、`db.tx` の中で次を確かめ、どれかが違えば起動しない：
`current_user = 'hoiku_app'`、`pg_roles` の `rolsuper = false`・`rolbypassrls = false`、`pg_class` に `relforcerowsecurity = false` の表が `schema_migrations` 以外に無い。

### 2.6 PostgreSQL の版のちがいと、テストがどちらの DB を使うか

- **PGlite 0.6.1 の中身は PostgreSQL 19.0、本番（方針）は 16**。「同じ SQL がそのまま動く」のは、16 にある書き方だけを使ったとき。16 に無いもの（`uuidv7()`、`MERGE … RETURNING`、`JSON_TABLE`、仮想の生成列 など）は使わない。これを守らせるのが `npm run test:pg`。
- この環境の PostgreSQL 16（`/usr/lib/postgresql/16/bin`）には pgvector が無い。

テストは環境変数 `TEST_DB` で DB を選ぶ（`tests/helpers/backend.ts`）：

| `TEST_DB` | 何を使うか | いつ |
|---|---|---|
| なし／`pglite` | テストファイルごとに、メモリの PGlite を作ってマイグレーションを流す（開くのに約 1.7 秒、全 DDL を流すのに約 0.3 秒） | `npm test`。全部のテスト |
| `postgres` | 一時のクラスタを作って使い、終わったら消す。`TEST_DATABASE_ADMIN_URL` があれば、作らずにその DB を使う | `npm run test:pg`。16 で動くこと・同時実行 |

`TEST_DB=postgres` の中身（確かめた手順）：

1. `PG_BIN`（既定 `/usr/lib/postgresql/16/bin`）に `postgres` が無ければ、分かる文を出して**失敗**（黙って飛ばさない）。
2. `initdb -D <一時フォルダ>/data -U postgres --pwfile … -A scram-sha-256 -E UTF8 --locale=C.UTF-8` → `postgres -p <空いているポート> -c listen_addresses=127.0.0.1 -c fsync=off`。
   root で動かしているとき（この環境）は、PostgreSQL が root では動かないので `runuser -u postgres --` を付ける。一時フォルダは `postgres` ユーザーが入れる場所（`os.tmpdir()`）に作る。
3. 本番と同じ立場を作る：スーパーユーザーではない `hoiku_owner`（`CREATEROLE`）がデータベースを持ち、マイグレーションを流す。2.5 の `hoiku_login` を作る。テストのアプリは `hoiku_login` でつなぐ。
4. pgvector が無ければ `skipMissingExtensions: true`。`HAS_VECTOR = false` になり、ベクトルを使うテストは `{ skip: 'no pgvector on this backend' }` で**見える形で**飛ばす。
5. 終わりに `pg_ctl -D … -m immediate -w stop`（プロセスに SIGINT を送るやり方は、`runuser` をはさむと止まらなかった）→ フォルダを消す。

`tests/pg/` に置くのは、接続が 2 本以上ないと確かめられないもの：書類の保存の取り合い（`FOR UPDATE`）、ジョブを 2 人のワーカーが同時に取らないこと（`SKIP LOCKED`）、ログインの同時の失敗。PGlite では `{ skip }`。
pgvector 入りの PostgreSQL 16 で全部を通したいときは、`TEST_DATABASE_ADMIN_URL` に pgvector 入りの 16（例：Docker の pgvector のイメージ）を渡す。CI ではこうする（50 10.6 の段 3）。

### 2.7 この章で確かめたこと（PGlite と PostgreSQL 16 の両方で同じテスト）

| 確かめたこと | PGlite | PG16 |
|---|---|---|
| トランザクションの中のロールは `hoiku_app`（スーパーユーザーでない・`BYPASSRLS` でない） | ○ | ○ |
| 別法人の行は見えない。同じログインID が 2 つの法人にあっても、API からは自分の法人だけ | ○ | ○ |
| 相談：本人だけ。`consult_audit` を持つ人は法人の全部を読める。`hq` だけでは 0 件。付与を外すと次のトランザクションから 0 件 | ○ | ○ |
| 人の相談に書きこめない（`consult_audit` があっても）。別法人・別の人の行を INSERT できない（42501） | ○ | ○ |
| 資料とそのかたまり：範囲 × 対象の正解表（8 人 × 6 資料）どおり。対象を変えるとかたまりも一緒に変わる | ○ | ○ |
| 書類：本人／同じ園の園長・主任／本部 の正解表どおり | ○ | ○ |
| `hoiku_app` は `password_hash`・`sessions`・`login_attempts` を読めない。AI の上限の列を書けない。監査を直せない・消せない | ○ | ○ |
| 別法人をまたぐ参照は `hoiku_system` でも作れない（複合の外部キー。23503） | ○ | ○ |
| 設定の値が次のトランザクションに残らない／失敗でロールバック／一意の違反は `23505` | ○ | ○ |
| 入れ子の `db.tx` は例外／マイグレーションは 2 回流しても何もしない | ○ | ○ |
| ロールを選ばない接続は何もできない（42501）。表の持ち主にも RLS が効く | （スーパーユーザーなので対象外） | ○ |
| `FOR UPDATE SKIP LOCKED`：2 本の接続で、片方だけが行を取る | （接続 1 本なので対象外） | ○ |
| 二文字の組の `tsvector`＋GIN で日本語が探せる／`vector(1536)` の近い順が RLS を通る | ○ | pgvector が無く対象外 |
| Hono：Cookie のセッション、Origin と独自ヘッダーの確認、ログアウトでサーバー側も切れる、SSE の形 | ○ | ○ |

---

## 3. 表の定義（P0 の全部。スキーマのただ 1 つの出どころ）

### 3.1 決まり

- **ID は UUID v7**。理由：(1) 連番とちがい、ID から件数やほかの法人の ID を当てられない（K2「ID で探らせない」）。(2) 先頭が時刻なので、索引の中で新しい行が近くに集まる（v4 より遅くならない）。(3) INSERT の前にアプリで作れる（ファイルのキー、ジョブの中身、作る API のやり直しに使う）。(4) 法人を別の DB に移す・合わせるときにぶつからない。
  PostgreSQL 16 には `uuidv7()` が無いので、アプリは `lib/ids.ts` の `newId()` で作り、DB には同じ形を返す `new_id()` を既定値として置く（両方の DB で形と時刻順を確かめた）。
- **どの法人の表にも `org_id` がある**。子の表は親を `(org_id, 親の id)` の複合の外部キーで指す。これで「A 法人のクラスに B 法人の職員を担当に入れる」のような行は、どのロールでも作れない。
- 法人の表ではないもの（`org_id` なし）は 2 つだけ：`login_attempts`（法人が分かる前の記録）と `schema_migrations`。どちらも `hoiku_app` から触れない。
- **全部の表に `ENABLE` と `FORCE ROW LEVEL SECURITY`**。P0 の表は 33 個（`0001` に 30、`0200` に 1、`0300` に 2）。policy は 81 個（`0001` に 75＝`hoiku_system` 用 30＋`hoiku_app` 用 45、`0200` に 2、`0300` に 4）。
- 消すのは「消した印」`deleted_at`。`hoiku_app` には `DELETE` の権限を与えない（例外：`class_staff`・`material_chunks`・`template_fields`・`user_pins` は入れかえるので与える）。
- 職員（`users`）は消さない。止めるだけ（`status`）。止めた人のログインID は使い回せない（一意の制約がそのまま守る）。
- 「だれがやったか」の列（`created_by`・`updated_by` など）は外部キーにしない（提供元の CLI は NULL。職員は消えないので迷子にならない）。持ち主を表す列（`conversations.user_id`・`documents.created_by` など）は外部キーにする。
- 画面から直す表は `version integer`（直すたびに +1。6.5）を持つ。
- 文字の長さは `char_length` の CHECK で DB でも止める（API の確かめと同じ値）。
- 時刻は `timestamptz`（UTC で保存）。日付は `date`（日本時間のその日）。年度は `integer`（4 月はじまり）。

### 3.2 表の一覧

| 表 | 中身 | `hoiku_app` の見える範囲（RLS） | 主に使う設計 |
|---|---|---|---|
| `orgs` | 法人 | 自分の法人の 1 行（読むだけ） | 10 |
| `org_settings` | 法人の設定 | 法人。AI の上限の列は書けない | 10 |
| `nurseries` | 園 | 法人 | 10 |
| `users` | 利用者（職員） | 法人 | 10 |
| `user_credentials` | パスワード | 法人。読めるのは 5 つの列だけ・書けない | 10 |
| `classes` | クラス（年度つき） | 法人 | 10 |
| `class_staff` | 担当 | 法人 | 10 |
| `grants` | 付与する権限 | 読む：法人。書く：`owner` を持つ人 | 10 |
| `sessions` | セッション | 触れない | 10 |
| `login_attempts` | ログインの試行 | 触れない | 10 |
| `audit_log` | 監査 | 法人。足す・読むだけ | 10 |
| `files` | ファイルの台帳 | 法人 | 10 |
| `conversations` `messages` `message_citations` | 相談 | **本人**。読むだけの例外が `consult_audit` | 20 |
| `materials` `material_versions` `material_chunks` | 資料 | **範囲 × 対象** | 20 |
| `templates` `template_versions` `template_fields` | 書式 | 法人 | 30 |
| `documents` `document_versions` `document_reviews` | 書類 | **本人／同じ園の園長・主任／本部** | 30 |
| `jobs` | 裏の処理 | 法人 | 10 |
| `usage_counters` | 数えたもの | 法人 | 10・40 |
| `ai_usage` | AI の呼び出しの記録 | 法人。足す・読むだけ | 10 |
| `unlocks` | 開いた機能 | 法人 | 40 |
| `drive_connections` | 外部ドライブ | 法人 | 30 |
| `drive_items`（`0200`） | 外部ドライブの向こうのファイル 1 つ＝1 行 | 法人 | 30 |
| `import_runs` | 取り込みの記録 | 法人 | 30 |
| `user_prefs` `user_pins`（`0300`） | ホームの好み・ピン | **本人だけ** | 40 |

「法人」と書いた表は、RLS では法人だけで絞る。その中の「だれが何をできるか」は `policy`（5 章）が API で決める。

**マイグレーションは 5 本**。ファイルを書く人は分かれているが、中身はこの章で決めてある（20・30・40 には DDL を書かない。列の**使い方**だけを書く）。

| ファイル | 書く人 | 中身 | この文書の節 |
|---|---|---|---|
| `0001_core.sql` | F0 | ロール・関数・30 表・RLS・GRANT | 3.3 |
| `0002_vector.sql` | F0 | `material_chunks.embedding` | 3.4 |
| `0100_consult_materials.sql` | S1 | 資料の種類・版ごとの取り込みの状態・答えの情報（列を足すだけ） | 3.6 |
| `0200_forms.sql` | S2 | 欄の選択肢・書類の自動の値と印と出力・取り込みの一時ファイル・`drive_items` | 3.7 |
| `0300_home_play.sql` | S3 | `user_prefs`・`user_pins` | 3.8 |

列・表を足したい・変えたいときは、**この章を直す PR**を F0 の担当に出す（自分の文書やコードだけで足さない）。

### 3.3 `server/migrations/0001_core.sql`

下の SQL は、そのままファイルにして PGlite と PostgreSQL 16 の両方で流し、2.7 の表のテストを通したもの。

```sql
-- 0001_core.sql  ほいくAI: P0 の全テーブル（ベクトル列だけ 0002）
-- PostgreSQL 16 で動く書き方だけを使う（PGlite は新しい版なので、16 に無い機能を使わない）。

-- ───────── 0. ロール（クラスタ全体のもの。何度流しても同じ） ─────────
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'hoiku_app') then create role hoiku_app nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'hoiku_system') then create role hoiku_system nologin; end if;
end $$;

-- ───────── 1. 共通の関数 ─────────
-- UUID v7（先頭 48bit がミリ秒の時刻）。PostgreSQL 16 には uuidv7() が無いので自前。
create function new_id() returns uuid language sql volatile as $$
  select encode(
    set_bit(set_bit(
      overlay(uuid_send(gen_random_uuid())
              placing substring(int8send((extract(epoch from clock_timestamp()) * 1000)::bigint) from 3)
              from 1 for 6),
      52, 1), 53, 1), 'hex')::uuid
$$;
-- トランザクションごとの文脈（Db.tx が set_config(..., true) で入れる。無ければ NULL → どの行にも合わない）
create function app_org_id() returns uuid language sql stable as $$
  select nullif(current_setting('app.org_id', true), '')::uuid $$;
create function app_user_id() returns uuid language sql stable as $$
  select nullif(current_setting('app.user_id', true), '')::uuid $$;
create function app_role() returns text language sql stable as $$
  select nullif(current_setting('app.role', true), '') $$;          -- hq / director / chief / staff / job
create function app_nursery_id() returns uuid language sql stable as $$
  select nullif(current_setting('app.nursery_id', true), '')::uuid $$;

-- ───────── 2. 法人・設定 ─────────
create table orgs (
  id          uuid primary key default new_id(),
  code        text not null,
  name        text not null check (char_length(name) between 1 and 80),
  status      text not null default 'active' check (status in ('active','suspended')),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint orgs_code_format check (code ~ '^[a-z0-9][a-z0-9-]{2,30}$'),
  constraint orgs_code_key unique (code)
);

create table org_settings (
  org_id                   uuid primary key references orgs (id),
  idle_timeout_min         integer not null default 15 check (idle_timeout_min between 5 and 120),
  personal_device_login    boolean not null default true,
  consult_retention_days   integer default 1095 check (consult_retention_days is null or consult_retention_days between 30 and 3650),
  unlock_all               boolean not null default false,
  ai_month_token_limit     bigint not null default 100000000 check (ai_month_token_limit >= 0),
  ai_user_day_token_limit  bigint not null default 300000 check (ai_user_day_token_limit >= 0),
  version                  integer not null default 1,
  updated_at               timestamptz not null default now(),
  updated_by               uuid
);

-- ───────── 3. 園・利用者・クラス・担当 ─────────
create table nurseries (
  id          uuid primary key default new_id(),
  org_id      uuid not null references orgs (id),
  name        text not null check (char_length(name) between 1 and 60),
  kind        text not null default '' check (char_length(kind) <= 20),
  sort_order  integer not null default 0,
  version     integer not null default 1,
  created_at  timestamptz not null default now(),
  created_by  uuid,
  updated_at  timestamptz not null default now(),
  updated_by  uuid,
  deleted_at  timestamptz,
  constraint nurseries_org_id_key unique (org_id, id)
);
create unique index nurseries_name_key on nurseries (org_id, name) where deleted_at is null;

create table users (
  id          uuid primary key default new_id(),
  org_id      uuid not null references orgs (id),
  login_id    text not null check (login_id ~ '^[a-z0-9][a-z0-9._-]{2,31}$'),
  name        text not null check (char_length(name) between 1 and 40),
  title       text not null default '' check (char_length(title) <= 20),
  role        text not null check (role in ('hq','director','chief','staff')),
  nursery_id  uuid,
  status      text not null default 'active' check (status in ('active','stopped')),
  stopped_at  timestamptz,
  stopped_by  uuid,
  version     integer not null default 1,
  created_at  timestamptz not null default now(),
  created_by  uuid,
  updated_at  timestamptz not null default now(),
  updated_by  uuid,
  constraint users_org_id_key unique (org_id, id),
  constraint users_login_id_key unique (org_id, login_id),
  constraint users_nursery_by_role check ((role = 'hq') = (nursery_id is null)),
  constraint users_stopped_pair check ((status = 'stopped') = (stopped_at is not null)),
  constraint users_nursery_fk foreign key (org_id, nursery_id) references nurseries (org_id, id)
);
create index users_by_nursery on users (org_id, nursery_id);

-- パスワードなど。hoiku_app には何の権限も与えない（hoiku_system だけ）。
create table user_credentials (
  user_id              uuid primary key,
  org_id               uuid not null references orgs (id),
  password_hash        text not null,
  must_change          boolean not null default true,
  initial_expires_at   timestamptz,
  password_changed_at  timestamptz,
  last_login_at        timestamptz,
  updated_at           timestamptz not null default now(),
  constraint user_credentials_user_fk foreign key (org_id, user_id) references users (org_id, id)
);

create table classes (
  id           uuid primary key default new_id(),
  org_id       uuid not null references orgs (id),
  nursery_id   uuid not null,
  fiscal_year  integer not null check (fiscal_year between 2000 and 2100),
  name         text not null check (char_length(name) between 1 and 40),
  age_min      smallint check (age_min between 0 and 5),
  age_max      smallint check (age_max between 0 and 5),
  headcount    integer check (headcount between 0 and 999),
  sort_order   integer not null default 0,
  version      integer not null default 1,
  created_at   timestamptz not null default now(),
  created_by   uuid,
  updated_at   timestamptz not null default now(),
  updated_by   uuid,
  deleted_at   timestamptz,
  constraint classes_org_id_key unique (org_id, id),
  constraint classes_age_range check ((age_min is null and age_max is null) or (age_min is not null and age_max is not null and age_min <= age_max)),
  constraint classes_nursery_fk foreign key (org_id, nursery_id) references nurseries (org_id, id)
);
create unique index classes_name_key on classes (nursery_id, fiscal_year, name) where deleted_at is null;
create index classes_by_year on classes (org_id, nursery_id, fiscal_year);

create table class_staff (
  org_id      uuid not null references orgs (id),
  class_id    uuid not null,
  user_id     uuid not null,
  sort_order  smallint not null default 0,
  created_at  timestamptz not null default now(),
  created_by  uuid,
  primary key (class_id, user_id),
  constraint class_staff_class_fk foreign key (org_id, class_id) references classes (org_id, id),
  constraint class_staff_user_fk foreign key (org_id, user_id) references users (org_id, id)
);
create index class_staff_by_user on class_staff (org_id, user_id);

-- ───────── 4. 付与する権限・セッション・ログインの試行・監査 ─────────
create table grants (
  id             uuid primary key default new_id(),
  org_id         uuid not null references orgs (id),
  user_id        uuid not null,
  kind           text not null check (kind in ('owner','consult_audit')),
  granted_by     uuid,                         -- NULL = 提供元の CLI
  granted_at     timestamptz not null default now(),
  revoked_by     uuid,
  revoked_at     timestamptz,
  revoke_reason  text check (revoke_reason in ('manual','role_changed','stopped','operator')),
  constraint grants_user_fk foreign key (org_id, user_id) references users (org_id, id),
  constraint grants_revoked_pair check ((revoked_at is null) = (revoke_reason is null))
);
create unique index grants_active_key on grants (org_id, user_id, kind) where revoked_at is null;

create function app_has_grant(p_kind text) returns boolean language sql stable as $$
  select exists (select 1 from grants g
                  where g.org_id = app_org_id() and g.user_id = app_user_id()
                    and g.kind = p_kind and g.revoked_at is null)
$$;

create table sessions (
  id              uuid primary key default new_id(),
  org_id          uuid not null references orgs (id),
  user_id         uuid not null,
  token_hash      bytea not null,
  device_kind     text not null default 'shared' check (device_kind in ('shared','personal')),
  kid_mode        boolean not null default false,
  user_agent      text not null default '' check (char_length(user_agent) <= 200),
  created_at      timestamptz not null default now(),
  last_seen_at    timestamptz not null default now(),
  expires_at      timestamptz not null,
  revoked_at      timestamptz,
  revoked_reason  text check (revoked_reason in ('logout','idle','expired','password_change','stopped','replaced','operator')),
  constraint sessions_token_key unique (token_hash),
  constraint sessions_user_fk foreign key (org_id, user_id) references users (org_id, id),
  constraint sessions_revoked_pair check ((revoked_at is null) = (revoked_reason is null))
);
create index sessions_live_by_user on sessions (org_id, user_id) where revoked_at is null;

-- 法人が分かる前の記録なので org_id は入れない（システムの表。hoiku_app は触れない）。
create table login_attempts (
  id        uuid primary key default new_id(),
  at        timestamptz not null default now(),
  org_code  text not null check (char_length(org_code) <= 64),
  login_id  text not null check (char_length(login_id) <= 64),
  ip        inet,
  ok        boolean not null
);
create index login_attempts_by_account on login_attempts (org_code, login_id, at desc);
create index login_attempts_by_ip on login_attempts (ip, at desc);

create table audit_log (
  id             uuid primary key default new_id(),
  org_id         uuid not null references orgs (id),
  at             timestamptz not null default now(),
  actor_kind     text not null check (actor_kind in ('user','operator','system')),
  actor_user_id  uuid,
  actor_name     text not null check (char_length(actor_name) <= 60),
  actor_role     text not null default '' check (actor_role in ('','hq','director','chief','staff')),
  action         text not null check (action ~ '^[a-z_]+(\.[a-z_]+)+$'),
  target_type    text not null default '' check (char_length(target_type) <= 30),
  target_id      uuid,
  nursery_id     uuid,
  detail         jsonb not null default '{}'::jsonb check (pg_column_size(detail) <= 2000),
  constraint audit_actor_pair check ((actor_kind = 'user') = (actor_user_id is not null))
);
create index audit_log_by_time on audit_log (org_id, at desc, id desc);
create index audit_log_by_action on audit_log (org_id, action, at desc);
create index audit_log_by_actor on audit_log (org_id, actor_user_id, at desc);
create index audit_log_by_target on audit_log (org_id, target_id, at desc) where target_id is not null;

-- ───────── 5. ファイルの台帳 ─────────
create table files (
  id             uuid primary key default new_id(),
  org_id         uuid not null references orgs (id),
  storage_key    text not null,
  purpose        text not null check (purpose in ('upload','material','template','document_output','import')),
  original_name  text not null check (char_length(original_name) between 1 and 255),
  mime           text not null check (char_length(mime) <= 120),
  size_bytes     bigint not null check (size_bytes >= 0),
  sha256         bytea not null check (octet_length(sha256) = 32),
  created_by     uuid,
  created_at     timestamptz not null default now(),
  expires_at     timestamptz,                    -- purpose='upload'（まだ何にも付いていない）だけが持つ
  deleted_at     timestamptz,
  constraint files_org_id_key unique (org_id, id),
  constraint files_storage_key_key unique (storage_key)
);
create index files_expiring on files (expires_at) where expires_at is not null and deleted_at is null;

-- ───────── 6. 相談 ─────────
create table conversations (
  id               uuid primary key default new_id(),
  org_id           uuid not null references orgs (id),
  user_id          uuid not null,
  nursery_id       uuid,                          -- 作ったときの所属園（履歴の一覧での絞り込み用）
  class_id         uuid,                          -- 相談の前提にしたクラス（年齢・人数）
  title            text not null default '' check (char_length(title) <= 60),
  title_by_user    boolean not null default false,
  client_key       text check (client_key ~ '^[A-Za-z0-9][A-Za-z0-9_-]{5,63}$'),
  message_count    integer not null default 0,
  last_message_at  timestamptz,
  archived_at      timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint conversations_org_id_key unique (org_id, id),
  constraint conversations_user_fk foreign key (org_id, user_id) references users (org_id, id),
  constraint conversations_nursery_fk foreign key (org_id, nursery_id) references nurseries (org_id, id),
  constraint conversations_class_fk foreign key (org_id, class_id) references classes (org_id, id)
);
create unique index conversations_client_key on conversations (user_id, client_key) where client_key is not null;
create index conversations_mine on conversations (org_id, user_id, last_message_at desc nulls last, id desc);
create index conversations_org_recent on conversations (org_id, last_message_at desc nulls last, id desc);

create table messages (
  id               uuid primary key default new_id(),
  org_id           uuid not null references orgs (id),
  conversation_id  uuid not null,
  seq              integer not null check (seq >= 1),
  role             text not null check (role in ('user','assistant')),
  content          text not null default '' check (char_length(content) <= 100000),
  status           text not null default 'complete' check (status in ('streaming','complete','stopped','failed')),
  error_code       text,
  reply_to         uuid,                          -- assistant の行が答えている user の行
  client_key       text check (client_key ~ '^[A-Za-z0-9][A-Za-z0-9_-]{5,63}$'),
  model            text,                          -- 実際に答えたモデル名（設定から来た値。コードに直書きしない）
  retrieval        jsonb not null default '[]'::jsonb,   -- AI に渡した箇所の ID と点数だけ（本文は入れない）
  created_at       timestamptz not null default now(),
  completed_at     timestamptz,
  constraint messages_org_id_key unique (org_id, id),
  constraint messages_seq_key unique (conversation_id, seq),
  constraint messages_conversation_fk foreign key (org_id, conversation_id) references conversations (org_id, id),
  constraint messages_error_pair check ((status = 'failed') = (error_code is not null))
);
create unique index messages_client_key on messages (conversation_id, client_key) where client_key is not null;

-- ───────── 7. 資料 ─────────
create table materials (
  id                  uuid primary key default new_id(),
  org_id              uuid not null references orgs (id),
  scope               text not null check (scope in ('org','nursery')),
  nursery_id          uuid,
  audience            text not null default 'all' check (audience in ('all','leaders','hq')),
  title               text not null check (char_length(title) between 1 and 120),
  fiscal_year         integer check (fiscal_year between 2000 and 2100),
  status              text not null default 'processing' check (status in ('processing','ready','unreadable','failed')),
  status_code         text,                        -- unreadable / failed のわけ（エラーコード）
  current_version_id  uuid,
  source              text not null default 'upload' check (source in ('upload','zip','gdrive','onedrive')),
  external_ref        text check (char_length(external_ref) <= 400),
  drive_connection_id uuid,
  client_key          text check (client_key ~ '^[A-Za-z0-9][A-Za-z0-9_-]{5,63}$'),
  version             integer not null default 1,
  created_at          timestamptz not null default now(),
  created_by          uuid,
  updated_at          timestamptz not null default now(),
  updated_by          uuid,
  deleted_at          timestamptz,
  constraint materials_org_id_key unique (org_id, id),
  constraint materials_scope_pair check ((scope = 'org') = (nursery_id is null)),
  constraint materials_nursery_audience check (scope = 'org' or audience in ('all','leaders')),
  constraint materials_nursery_fk foreign key (org_id, nursery_id) references nurseries (org_id, id)
);
create unique index materials_client_key on materials (created_by, client_key) where client_key is not null;
create unique index materials_external_key on materials (drive_connection_id, external_ref) where external_ref is not null and deleted_at is null;
create index materials_list on materials (org_id, nursery_id, updated_at desc) where deleted_at is null;

create table material_versions (
  id            uuid primary key default new_id(),
  org_id        uuid not null references orgs (id),
  material_id   uuid not null,
  version_no    integer not null check (version_no >= 1),
  file_id       uuid not null,
  content_hash  text,
  page_count    integer,
  char_count    integer,
  created_at    timestamptz not null default now(),
  created_by    uuid,
  constraint material_versions_org_id_key unique (org_id, id),
  constraint material_versions_no_key unique (material_id, version_no),
  constraint material_versions_material_fk foreign key (org_id, material_id) references materials (org_id, id),
  constraint material_versions_file_fk foreign key (org_id, file_id) references files (org_id, id)
);
alter table materials add constraint materials_current_version_fk
  foreign key (org_id, current_version_id) references material_versions (org_id, id);

-- 探せる文のかたまり。いつも「いまの版」の分だけを持つ（資料を消す・版を入れかえるとき、同じトランザクションで消す）。
create table material_chunks (
  id           uuid primary key default new_id(),
  org_id       uuid not null references orgs (id),
  material_id  uuid not null,
  version_id   uuid not null,
  ordinal      integer not null check (ordinal >= 0),
  nursery_id   uuid,                               -- materials から写す（下のトリガー）。RLS を軽くするため
  audience     text not null default 'hq' check (audience in ('all','leaders','hq')),
  heading      text not null default '' check (char_length(heading) <= 200),
  locator      text not null default '' check (char_length(locator) <= 120),   -- 「p.3」「シート『年間計画』12行目」
  body         text not null check (char_length(body) between 1 and 8000),
  bigrams      tsvector not null,                  -- アプリが作った二文字の組（array_to_tsvector）
  token_count  integer not null default 0,
  embed_model  text,                               -- NULL = まだ埋め込みが無い
  created_at   timestamptz not null default now(),
  constraint material_chunks_org_id_key unique (org_id, id),
  constraint material_chunks_ordinal_key unique (version_id, ordinal),
  constraint material_chunks_material_fk foreign key (org_id, material_id) references materials (org_id, id),
  constraint material_chunks_version_fk foreign key (org_id, version_id) references material_versions (org_id, id)
);
create index material_chunks_bigrams on material_chunks using gin (bigrams);
create index material_chunks_by_material on material_chunks (org_id, material_id);

create function material_chunks_copy_scope() returns trigger language plpgsql as $$
begin
  select m.nursery_id, m.audience into strict new.nursery_id, new.audience
    from materials m where m.org_id = new.org_id and m.id = new.material_id;
  return new;
end $$;
create trigger material_chunks_copy_scope before insert on material_chunks
  for each row execute function material_chunks_copy_scope();

create function materials_sync_chunks() returns trigger language plpgsql as $$
begin
  if new.nursery_id is distinct from old.nursery_id or new.audience <> old.audience then
    update material_chunks set nursery_id = new.nursery_id, audience = new.audience
     where org_id = new.org_id and material_id = new.id;
  end if;
  return null;
end $$;
create trigger materials_sync_chunks after update of nursery_id, audience on materials
  for each row execute function materials_sync_chunks();

create table message_citations (
  id                   uuid primary key default new_id(),
  org_id               uuid not null references orgs (id),
  message_id           uuid not null,
  ordinal              smallint not null check (ordinal >= 1),
  material_id          uuid not null,
  material_version_id  uuid not null,
  chunk_id             uuid,                       -- 版が入れかわると無くなるので外部キーにしない
  material_title       text not null check (char_length(material_title) <= 120),   -- そのときの題
  locator              text not null default '' check (char_length(locator) <= 120),
  quote                text not null default '' check (char_length(quote) <= 300),
  created_at           timestamptz not null default now(),
  constraint message_citations_ordinal_key unique (message_id, ordinal),
  constraint message_citations_message_fk foreign key (org_id, message_id) references messages (org_id, id),
  constraint message_citations_material_fk foreign key (org_id, material_id) references materials (org_id, id)
);

-- ───────── 8. 書式・書類 ─────────
create table templates (
  id                  uuid primary key default new_id(),
  org_id              uuid not null references orgs (id),
  scope               text not null check (scope in ('org','nursery')),
  nursery_id          uuid,
  name                text not null check (char_length(name) between 1 and 80),
  format              text not null check (format in ('xlsx','docx')),
  status              text not null default 'draft' check (status in ('draft','published','archived')),
  current_version_id  uuid,
  source              text not null default 'upload' check (source in ('upload','zip','gdrive','onedrive','starter')),
  external_ref        text check (char_length(external_ref) <= 400),
  drive_connection_id uuid,
  client_key          text check (client_key ~ '^[A-Za-z0-9][A-Za-z0-9_-]{5,63}$'),
  version             integer not null default 1,
  created_at          timestamptz not null default now(),
  created_by          uuid,
  updated_at          timestamptz not null default now(),
  updated_by          uuid,
  deleted_at          timestamptz,
  constraint templates_org_id_key unique (org_id, id),
  constraint templates_scope_pair check ((scope = 'org') = (nursery_id is null)),
  constraint templates_nursery_fk foreign key (org_id, nursery_id) references nurseries (org_id, id)
);
create unique index templates_client_key on templates (created_by, client_key) where client_key is not null;
create index templates_list on templates (org_id, nursery_id, status) where deleted_at is null;

create table template_versions (
  id           uuid primary key default new_id(),
  org_id       uuid not null references orgs (id),
  template_id  uuid not null,
  version_no   integer not null check (version_no >= 1),
  file_id      uuid not null,
  status       text not null default 'draft' check (status in ('draft','ready')),   -- ready = 欄の対応づけが済んだ
  created_at   timestamptz not null default now(),
  created_by   uuid,
  constraint template_versions_org_id_key unique (org_id, id),
  constraint template_versions_no_key unique (template_id, version_no),
  constraint template_versions_template_fk foreign key (org_id, template_id) references templates (org_id, id),
  constraint template_versions_file_fk foreign key (org_id, file_id) references files (org_id, id)
);
alter table templates add constraint templates_current_version_fk
  foreign key (org_id, current_version_id) references template_versions (org_id, id);

create table template_fields (
  id                   uuid primary key default new_id(),
  org_id               uuid not null references orgs (id),
  template_version_id  uuid not null,
  key                  text not null check (key ~ '^[a-z][a-z0-9_]{0,39}$'),
  label                text not null check (char_length(label) between 1 and 60),
  kind                 text not null check (kind in ('auto','text')),
  auto_source          text,                       -- kind='auto' のとき：date, weekday, nursery_name, class_name, class_staff, writer …（一覧は 30）
  ai_mode              text not null default 'none' check (ai_mode in ('none','polish')),
  required             boolean not null default false,
  max_chars            integer check (max_chars between 1 and 32767),
  hint                 text not null default '' check (char_length(hint) <= 200),
  sort_order           integer not null default 0,
  target               jsonb not null,             -- 書きこむ場所（形は 30）
  constraint template_fields_key_key unique (template_version_id, key),
  constraint template_fields_auto_pair check ((kind = 'auto') = (auto_source is not null)),
  constraint template_fields_ai_only_text check (kind = 'text' or ai_mode = 'none'),
  constraint template_fields_version_fk foreign key (org_id, template_version_id) references template_versions (org_id, id)
);

create table documents (
  id                   uuid primary key default new_id(),
  org_id               uuid not null references orgs (id),
  nursery_id           uuid not null,
  template_id          uuid not null,
  template_version_id  uuid not null,              -- 作ったときの書式の版（欄の対応づけを固定する）
  class_id             uuid,
  target_date          date,
  title                text not null check (char_length(title) between 1 and 120),
  status               text not null default 'draft' check (status in ('draft','submitted','recheck','approved','returned')),
  version              integer not null default 1, -- 内容を書いたときだけ +1
  memo                 text not null default '' check (char_length(memo) <= 20000),   -- 入力メモ（AI に渡したもと）
  content              jsonb not null default '{}'::jsonb,                             -- { 欄キー: 文字列 }
  content_hash         text not null,
  checks               jsonb not null default '[]'::jsonb,                             -- 「入力にないかもしれない箇所」の印（形は 30）
  last_save_id         text,
  last_save_by         uuid,
  content_by           uuid not null,
  content_at           timestamptz not null default now(),
  client_key           text check (client_key ~ '^[A-Za-z0-9][A-Za-z0-9_-]{5,63}$'),
  conflict_of          uuid,
  conflict_reason      text check (conflict_reason in ('version','deleted')),
  submitted_at         timestamptz,
  approved_version     integer,
  approved_by          uuid,
  approved_at          timestamptz,
  created_by           uuid not null,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  deleted_at           timestamptz,
  constraint documents_org_id_key unique (org_id, id),
  constraint documents_conflict_pair check ((conflict_of is null) = (conflict_reason is null)),
  constraint documents_nursery_fk foreign key (org_id, nursery_id) references nurseries (org_id, id),
  constraint documents_template_fk foreign key (org_id, template_id) references templates (org_id, id),
  constraint documents_template_version_fk foreign key (org_id, template_version_id) references template_versions (org_id, id),
  constraint documents_class_fk foreign key (org_id, class_id) references classes (org_id, id),
  constraint documents_creator_fk foreign key (org_id, created_by) references users (org_id, id),
  constraint documents_conflict_fk foreign key (org_id, conflict_of) references documents (org_id, id)
);
create unique index documents_client_key on documents (created_by, client_key) where client_key is not null;
create unique index documents_conflict_once on documents (conflict_of, last_save_id) where conflict_of is not null;
create index documents_mine on documents (org_id, created_by, updated_at desc) where deleted_at is null;
create index documents_by_nursery on documents (org_id, nursery_id, status, updated_at desc) where deleted_at is null;
create index documents_same_day on documents (org_id, template_id, class_id, target_date) where deleted_at is null;

create table document_versions (
  id            uuid primary key default new_id(),
  org_id        uuid not null references orgs (id),
  document_id   uuid not null,
  version       integer not null check (version >= 1),
  content       jsonb not null,
  content_hash  text not null,
  save_id       text,
  saved_by      uuid not null,
  saved_at      timestamptz not null default now(),
  constraint document_versions_key unique (document_id, version),
  constraint document_versions_document_fk foreign key (org_id, document_id) references documents (org_id, id)
);

create table document_reviews (
  id           uuid primary key default new_id(),
  org_id       uuid not null references orgs (id),
  document_id  uuid not null,
  type         text not null check (type in ('submit','withdraw','approve','return','reopen')),
  version      integer not null,
  by_user_id   uuid not null,
  comment      text not null default '' check (char_length(comment) <= 1000),
  at           timestamptz not null default now(),
  constraint document_reviews_document_fk foreign key (org_id, document_id) references documents (org_id, id)
);
create index document_reviews_by_document on document_reviews (document_id, at);

-- ───────── 9. 裏の処理・数える・AI の利用・解放・外部ドライブ・取り込み ─────────
create table jobs (
  id            uuid primary key default new_id(),
  org_id        uuid not null references orgs (id),
  kind          text not null check (kind ~ '^[a-z_]+(\.[a-z_]+)+$'),
  payload       jsonb not null default '{}'::jsonb,
  status        text not null default 'queued' check (status in ('queued','running','done','failed','cancelled')),
  dedupe_key    text check (char_length(dedupe_key) <= 200),
  run_after     timestamptz not null default now(),
  attempts      integer not null default 0,
  max_attempts  integer not null default 5 check (max_attempts between 1 and 20),
  locked_by     text,
  lease_until   timestamptz,
  progress      jsonb not null default '{}'::jsonb,
  result        jsonb,
  error_code    text,
  created_by    uuid,
  created_at    timestamptz not null default now(),
  started_at    timestamptz,
  finished_at   timestamptz,
  constraint jobs_org_id_key unique (org_id, id)
);
create index jobs_ready on jobs (run_after, id) where status = 'queued';
create index jobs_leases on jobs (lease_until) where status = 'running';
create unique index jobs_dedupe on jobs (org_id, kind, dedupe_key) where dedupe_key is not null and status in ('queued','running');

-- day = '1970-01-01' は「これまでの合計」。それ以外は日本時間のその日。
create table usage_counters (
  org_id      uuid not null references orgs (id),
  user_id     uuid not null,
  metric      text not null check (metric ~ '^[a-z_]+(\.[a-z_]+)+$'),
  day         date not null default '1970-01-01',
  value       bigint not null default 0,
  updated_at  timestamptz not null default now(),
  primary key (org_id, user_id, metric, day),
  constraint usage_counters_user_fk foreign key (org_id, user_id) references users (org_id, id)
);
create index usage_counters_org_day on usage_counters (org_id, metric, day);

create table ai_usage (
  id           uuid primary key default new_id(),
  org_id       uuid not null references orgs (id),
  user_id      uuid,
  at           timestamptz not null default now(),
  feature      text not null check (feature ~ '^[a-z_]+(\.[a-z_]+)*$'),
  op           text not null check (op in ('chat','json','embed')),
  provider     text not null,
  model        text not null,
  tokens_in    integer not null default 0,
  tokens_out   integer not null default 0,
  duration_ms  integer not null default 0,
  attempts     smallint not null default 1,
  ok           boolean not null,
  error_code   text,
  ref_type     text,
  ref_id       uuid
);
create index ai_usage_by_time on ai_usage (org_id, at desc);

create table unlocks (
  org_id       uuid not null references orgs (id),
  user_id      uuid not null,
  feature_key  text not null check (feature_key ~ '^[a-z][a-z0-9_.]{1,39}$'),
  unlocked_at  timestamptz not null default now(),
  seen_at      timestamptz,                        -- お祝いを見せた時刻
  primary key (org_id, user_id, feature_key),
  constraint unlocks_user_fk foreign key (org_id, user_id) references users (org_id, id)
);

create table drive_connections (
  id               uuid primary key default new_id(),
  org_id           uuid not null references orgs (id),
  provider         text not null check (provider in ('gdrive','onedrive')),
  target           text not null check (target in ('materials','templates')),
  nursery_id       uuid,                           -- NULL = 法人全体の資料・書式として取り込む
  audience         text not null default 'all' check (audience in ('all','leaders','hq')),
  folder_ref       text not null check (char_length(folder_ref) <= 400),
  folder_name      text not null default '' check (char_length(folder_name) <= 200),
  account_label    text not null default '' check (char_length(account_label) <= 120),
  token_enc        bytea,                          -- 更新トークン（DATA_KEY で暗号化）
  status           text not null default 'active' check (status in ('active','error','revoked')),
  sync_cursor      text,
  last_sync_at     timestamptz,
  last_error_code  text,
  version          integer not null default 1,
  created_at       timestamptz not null default now(),
  created_by       uuid,
  updated_at       timestamptz not null default now(),
  updated_by       uuid,
  deleted_at       timestamptz,
  constraint drive_connections_org_id_key unique (org_id, id),
  constraint drive_connections_nursery_fk foreign key (org_id, nursery_id) references nurseries (org_id, id)
);
alter table materials add constraint materials_drive_fk
  foreign key (org_id, drive_connection_id) references drive_connections (org_id, id);
alter table templates add constraint templates_drive_fk
  foreign key (org_id, drive_connection_id) references drive_connections (org_id, id);

create table import_runs (
  id             uuid primary key default new_id(),
  org_id         uuid not null references orgs (id),
  kind           text not null check (kind in ('nurseries','classes','users','zip','drive')),
  status         text not null default 'previewed' check (status in ('previewed','committed','failed')),
  nursery_id     uuid,
  source_name    text not null default '' check (char_length(source_name) <= 255),
  payload_hash   text,
  row_count      integer not null default 0,
  added          integer not null default 0,
  updated        integer not null default 0,
  unchanged      integer not null default 0,
  error_count    integer not null default 0,
  created_by     uuid,
  created_at     timestamptz not null default now(),
  committed_at   timestamptz,
  constraint import_runs_org_id_key unique (org_id, id)
);

-- ───────── 10. 見える範囲の関数（RLS で使う。TypeScript の policy と同じ決まり） ─────────
-- 範囲（園 or 法人全体）× 対象（all / leaders / hq）
create function app_can_read_scoped(p_nursery_id uuid, p_audience text) returns boolean language sql stable as $$
  select case app_role()
    when 'job' then true
    when 'hq' then true
    when 'director' then p_audience in ('all','leaders') and (p_nursery_id is null or p_nursery_id = app_nursery_id())
    when 'chief'    then p_audience in ('all','leaders') and (p_nursery_id is null or p_nursery_id = app_nursery_id())
    when 'staff'    then p_audience = 'all' and (p_nursery_id is null or p_nursery_id = app_nursery_id())
    else false end
$$;
-- 書類：本人／同じ園の園長・主任／本部
create function app_can_read_document(p_nursery_id uuid, p_created_by uuid) returns boolean language sql stable as $$
  select p_created_by = app_user_id()
      or app_role() in ('hq','job')
      or (app_role() in ('director','chief') and p_nursery_id = app_nursery_id())
$$;

-- ───────── 11. 行レベルセキュリティ ─────────
-- 11.1 どの表も ENABLE + FORCE（表の持ち主にも効かせる）。hoiku_system は全部の行を扱える。
do $$
declare t text;
begin
  foreach t in array array[
    'orgs','org_settings','nurseries','users','user_credentials','classes','class_staff','grants','sessions',
    'login_attempts','audit_log','files','conversations','messages','message_citations','materials',
    'material_versions','material_chunks','templates','template_versions','template_fields','documents',
    'document_versions','document_reviews','jobs','usage_counters','ai_usage','unlocks','drive_connections','import_runs']
  loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy sys_all on %I for all to hoiku_system using (true) with check (true)', t);
  end loop;
end $$;

-- 11.2 法人だけで分ける表（hoiku_app）
do $$
declare t text;
begin
  foreach t in array array[
    'org_settings','nurseries','users','classes','class_staff','files','material_versions',
    'templates','template_versions','template_fields','jobs','usage_counters','ai_usage','unlocks',
    'drive_connections','import_runs']
  loop
    execute format('create policy app_org on %I for all to hoiku_app using (org_id = app_org_id()) with check (org_id = app_org_id())', t);
  end loop;
end $$;

create policy app_org on orgs for select to hoiku_app using (id = app_org_id());
-- パスワードの表：読めるのは「初期パスワードのままか」「最後にログインした日時」の列だけ（下の GRANT）。書けない。
create policy app_select on user_credentials for select to hoiku_app using (org_id = app_org_id());

-- 11.3 付与：読むのは法人の全員（「いま確認できる人」を出すため）。書けるのは owner を持つ人だけ。
create policy app_select on grants for select to hoiku_app using (org_id = app_org_id());
create policy app_insert on grants for insert to hoiku_app with check (org_id = app_org_id() and app_has_grant('owner'));
create policy app_update on grants for update to hoiku_app
  using (org_id = app_org_id() and app_has_grant('owner')) with check (org_id = app_org_id());

-- 11.4 監査：足すことと読むことだけ（直す・消すは権限そのものを与えない）
create policy app_select on audit_log for select to hoiku_app using (org_id = app_org_id());
create policy app_insert on audit_log for insert to hoiku_app
  with check (org_id = app_org_id() and (actor_user_id = app_user_id() or (actor_kind = 'system' and app_role() = 'job')));

-- 11.5 相談：本人だけ。読むだけの例外が consult_audit（grants の表から SQL が直接たしかめる）。
create policy app_select on conversations for select to hoiku_app
  using (org_id = app_org_id() and (user_id = app_user_id() or app_has_grant('consult_audit') or app_role() = 'job'));
create policy app_insert on conversations for insert to hoiku_app
  with check (org_id = app_org_id() and user_id = app_user_id());
create policy app_update on conversations for update to hoiku_app
  using (org_id = app_org_id() and (user_id = app_user_id() or app_role() = 'job'))
  with check (org_id = app_org_id());

create policy app_select on messages for select to hoiku_app
  using (org_id = app_org_id() and exists (select 1 from conversations c where c.id = messages.conversation_id));
create policy app_insert on messages for insert to hoiku_app
  with check (org_id = app_org_id() and exists (
    select 1 from conversations c where c.id = messages.conversation_id and (c.user_id = app_user_id() or app_role() = 'job')));
create policy app_update on messages for update to hoiku_app
  using (org_id = app_org_id() and exists (
    select 1 from conversations c where c.id = messages.conversation_id and (c.user_id = app_user_id() or app_role() = 'job')))
  with check (org_id = app_org_id());

create policy app_select on message_citations for select to hoiku_app
  using (org_id = app_org_id() and exists (select 1 from messages m where m.id = message_citations.message_id));
create policy app_insert on message_citations for insert to hoiku_app
  with check (org_id = app_org_id() and exists (
    select 1 from messages m join conversations c on c.id = m.conversation_id
     where m.id = message_citations.message_id and (c.user_id = app_user_id() or app_role() = 'job')));

-- 11.6 資料：範囲 × 対象。かたまり（material_chunks）も同じ条件 → AI の検索も必ず同じ条件になる。
create policy app_select on materials for select to hoiku_app
  using (org_id = app_org_id() and app_can_read_scoped(nursery_id, audience));
create policy app_insert on materials for insert to hoiku_app with check (org_id = app_org_id());
create policy app_update on materials for update to hoiku_app
  using (org_id = app_org_id() and app_can_read_scoped(nursery_id, audience)) with check (org_id = app_org_id());

create policy app_select on material_chunks for select to hoiku_app
  using (org_id = app_org_id() and app_can_read_scoped(nursery_id, audience));
create policy app_insert on material_chunks for insert to hoiku_app with check (org_id = app_org_id());
create policy app_update on material_chunks for update to hoiku_app
  using (org_id = app_org_id() and app_can_read_scoped(nursery_id, audience)) with check (org_id = app_org_id());
create policy app_delete on material_chunks for delete to hoiku_app
  using (org_id = app_org_id() and app_can_read_scoped(nursery_id, audience));

-- 11.7 書類：本人／同じ園の園長・主任／本部
create policy app_select on documents for select to hoiku_app
  using (org_id = app_org_id() and app_can_read_document(nursery_id, created_by));
create policy app_insert on documents for insert to hoiku_app
  with check (org_id = app_org_id() and created_by = app_user_id());
create policy app_update on documents for update to hoiku_app
  using (org_id = app_org_id() and app_can_read_document(nursery_id, created_by)) with check (org_id = app_org_id());

create policy app_select on document_versions for select to hoiku_app
  using (org_id = app_org_id() and exists (select 1 from documents d where d.id = document_versions.document_id));
create policy app_insert on document_versions for insert to hoiku_app
  with check (org_id = app_org_id() and exists (select 1 from documents d where d.id = document_versions.document_id));
create policy app_select on document_reviews for select to hoiku_app
  using (org_id = app_org_id() and exists (select 1 from documents d where d.id = document_reviews.document_id));
create policy app_insert on document_reviews for insert to hoiku_app
  with check (org_id = app_org_id() and by_user_id = app_user_id()
              and exists (select 1 from documents d where d.id = document_reviews.document_id));

-- ───────── 12. 権限（GRANT） ─────────
grant usage on schema public to hoiku_app, hoiku_system;
grant select, insert, update, delete on all tables in schema public to hoiku_system;

grant select on orgs to hoiku_app;
grant select on org_settings to hoiku_app;
grant update (idle_timeout_min, personal_device_login, consult_retention_days, unlock_all, version, updated_at, updated_by)
  on org_settings to hoiku_app;                                   -- AI の上限は CLI（hoiku_system）だけ
grant select, insert, update on nurseries, users, classes, grants, files, conversations, messages,
  materials, material_versions, templates, template_versions, documents, jobs, usage_counters, unlocks,
  drive_connections, import_runs to hoiku_app;                    -- 消すのは「消した印」。DELETE は与えない
grant select, insert, update, delete on class_staff, material_chunks, template_fields to hoiku_app;
grant select, insert on audit_log, message_citations, document_versions, document_reviews, ai_usage to hoiku_app;
grant select (user_id, org_id, must_change, initial_expires_at, last_login_at) on user_credentials to hoiku_app;   -- password_hash は読めない
-- sessions / login_attempts：hoiku_app には何も与えない
```

### 3.4 `server/migrations/0002_vector.sql`

```sql
-- requires-extension: vector
-- 0002_vector.sql  埋め込みの列（pgvector）。次元は設定 AI_EMBED_DIM と同じ 1536 に固定。
create extension if not exists vector;
alter table material_chunks add column embedding vector(1536);
-- P0 は近似の索引（hnsw / ivfflat）を作らない：RLS と条件で絞ったあとの正確な並べかえで足りる規模のため。
```

### 3.5 DDL についての補足

- **埋め込みの次元は 1536 に固定**（方針 10）。`AI_EMBED_DIM` がこの値でなければ起動しない。モデルを変えたら `embed_model` が違う行を作り直す（ちがうモデルのベクトルは比べられない）。`AI_MODEL_EMBED` は、次元を 1536 に指定できるモデルであること（20 9 章。README の「人の手で確かめること」に入れる）。
- **近似の索引（HNSW など）は P0 では作らない**。近似の索引は「近い順に取ってから条件で落とす」ので、RLS や対象で絞ると件数が足りなくなることがある。約 10 園の資料（数万〜十数万かたまり）なら、絞ったあとの正確な並べかえで足りる（P1）。
- **二文字の組**：PostgreSQL の標準の日本語の語分けには頼らない。アプリが文を二文字ずつに切り（`lib/bigram.ts`）、`array_to_tsvector($1::text[])` で入れる。探すときは `bigrams @@ $1::tsquery`。`$1` は `'避難' | '難訓' | '訓練'` の形の文字列で、組の中の `'` と `\` は 2 つ重ねる（両方の DB で確かめた）。切り方・点数の付け方は 20。
- **`material_chunks` はいつも「いまの版・消していない資料」の分だけを持つ**。資料を消す・版を入れかえる処理は、同じトランザクションで古いかたまりを消す（20 の責任。テストで確かめる）。`nursery_id`・`audience` はトリガーが `materials` から写すので、取り込みのコードは入れなくてよい（入れても上書きされる）。
- `usage_counters.day = '1970-01-01'` は「これまでの合計」（解放の条件に使う）。それ以外は日本時間のその日（AI の 1 日の上限・利用のようす・`play.rounds` の 1 日の上限に使う）。`counters.bump()` は**両方の行**を +1 する（9.8）。
- `conversations`・`messages` に `hoiku_app` の `DELETE` は無い。保存期間の掃除（`consult.retention` ジョブ。中身は 20 7.9）は、ジョブの処理の中から `consult/retention.ts` が `db.system()` で消す（2.1）。
- `documents` の保存まわりの列は、調査（`understand-forms.md` 4.6）の形。使い方は 30。
- `files.storage_key` は `registry.ts` だけが作る（9.2）。

### 3.6 `server/migrations/0100_consult_materials.sql`（書くのは S1。使い方は 20 の 2 章）

列を足すだけ。表も policy も足さない（`hoiku_app` の権限は表ごとなので、足した列にもそのまま効く）。

```sql
-- 0100_consult_materials.sql  20-consult-rag.md の分（列を足すだけ。表は足さない）
-- 資料の種類
alter table materials add column category text not null default 'other'
  check (category in ('policy','plan','manual','duty','letter','training','other'));

-- 版ごとの取り込みの状態（materials.status は「いま使っている版」の状態。入れかえ中の新しい版の状態はここ）
alter table material_versions
  add column status      text not null default 'processing'
    check (status in ('processing','ready','unreadable','failed','superseded')),
  add column status_code text,                               -- unreadable / failed のわけ（MAT_* / AI_*）
  add column file_kind   text check (file_kind in ('pdf','docx','xlsx','txt','md','csv')),
  add column warnings    jsonb not null default '[]'::jsonb,  -- MAT_WARN_* の配列（コードだけ。文は入れない）
  add column scan_pages  integer,                            -- 文字が読めなかった（絵だけの）ページの数
  add column chunk_count integer,
  add column ingested_at timestamptz,
  add constraint material_versions_status_pair
    check ((status in ('unreadable','failed')) = (status_code is not null));

-- 答えの発言に付ける情報
alter table messages
  add column answer_kind  text check (answer_kind in ('fact','idea')),      -- 問いの整理の結果（6.1）
  add column search_query text check (char_length(search_query) <= 200),    -- 検索に使った問い（会話の一部として保存。ログには書かない）
  add column fiscal_year  integer check (fiscal_year between 2000 and 2100), -- 検索に使った年度
  add column notice_code  text check (notice_code in ('URGENT'));           -- 画面の上に出す決まった知らせ（6.7）

create index messages_streaming on messages (org_id, created_at) where status = 'streaming';
```

### 3.7 `server/migrations/0200_forms.sql`（書くのは S2。使い方は 30 の 2 章）

```sql
-- 0200_forms.sql（S2）。10-core 3.1 の決まりに従う。表の形を変えるだけ（データは直さないので set local role は要らない。10-core 2.4）。

-- 欄：入力の形と選択肢。{ "input": "area"|"line"|"number", "choices": ["晴れ","くもり"] }
alter table template_fields add column options jsonb not null default '{}'::jsonb;

-- 書類：自動の欄の値・欄ごとのメモ・印の数・見直しの状態・記入済みファイル
alter table documents add column auto_values       jsonb not null default '{}'::jsonb;   -- { 欄キー: 文字列 }。作ったとき・日付やクラスを変えたときに計算して固定
alter table documents add column field_notes       jsonb not null default '{}'::jsonb;   -- { 欄キー: 文字列 }。欄ごとのメモ（AI に渡すもと）
alter table documents add column open_checks       integer not null default 0 check (open_checks >= 0);
alter table documents add column ground_state      text not null default 'none'
  check (ground_state in ('none','pending','done','skipped'));
alter table documents add column ground_started_at timestamptz;
alter table documents add column ground_version    integer;                               -- 見直しを頼んだときの version
alter table documents add column output_file_id    uuid;
alter table documents add column output_version    integer;
alter table documents add column output_at         timestamptz;
alter table documents add column output_by         uuid;
alter table documents add constraint documents_output_file_fk
  foreign key (org_id, output_file_id) references files (org_id, id);
alter table documents add constraint documents_output_pair
  check ((output_file_id is null) = (output_version is null));
alter table documents add constraint documents_field_notes_size check (pg_column_size(field_notes) <= 65536);

-- 取り込み：ZIP の一時ファイル（基本データの取り込みでは NULL）
alter table import_runs add column file_id uuid;
alter table import_runs add column target text check (target in ('materials','templates'));
alter table import_runs add column audience text check (audience in ('all','leaders','hq'));
alter table import_runs add constraint import_runs_file_fk foreign key (org_id, file_id) references files (org_id, id);

-- 外部ドライブ：向こうのファイル 1 つ ＝ 1 行（「前に取り込んだときの姿」を覚える）
create table drive_items (
  id                  uuid primary key default new_id(),
  org_id              uuid not null references orgs (id),
  connection_id       uuid not null,
  external_id         text not null check (char_length(external_id) between 1 and 400),
  path                text not null default '' check (char_length(path) <= 1000),   -- フォルダの中での位置（表示用）
  name                text not null check (char_length(name) between 1 and 255),
  mime                text not null default '' check (char_length(mime) <= 200),
  size_bytes          bigint,
  remote_rev          text not null default '' check (char_length(remote_rev) <= 200),   -- 変わったかを見る値（8.5）
  remote_modified_at  timestamptz,
  kind                text not null check (kind in ('material','template','skipped')),
  target_id           uuid,                                -- materials.id か templates.id
  status              text not null check (status in ('imported','skipped','failed')),
  last_error_code     text,
  last_seen_at        timestamptz not null default now(),
  imported_at         timestamptz,
  constraint drive_items_org_id_key unique (org_id, id),
  constraint drive_items_key unique (connection_id, external_id),
  constraint drive_items_connection_fk foreign key (org_id, connection_id) references drive_connections (org_id, id)
);
create index drive_items_list on drive_items (org_id, connection_id, status, path, id);

alter table drive_items enable row level security;
alter table drive_items force row level security;
create policy sys_all on drive_items for all to hoiku_system using (true) with check (true);
create policy app_org on drive_items for all to hoiku_app using (org_id = app_org_id()) with check (org_id = app_org_id());
grant select, insert, update on drive_items to hoiku_app;
grant select, insert, update, delete on drive_items to hoiku_system;
```

- `documents` に足した列は、表全体への `GRANT`（3.3 の 12）がそのまま効く。`documents` の RLS は変えない。
- `drive_items` は 3.1 の決まり（`org_id`・複合の外部キー・`ENABLE`＋`FORCE`・`sys_all` と `app_org`・GRANT）に従う。`tests/api/core/rls-tables.test.ts` に自動で入る。

### 3.8 `server/migrations/0300_home_play.sql`（書くのは S3。使い方は 40 の 10 章）

```sql
-- 0300_home_play.sql  40-ux-play.md の分：ホームの好み・ピン（どれも本人のもの）
create table user_prefs (
  org_id           uuid not null references orgs (id),
  user_id          uuid not null,
  welcome_seen_at  timestamptz,                               -- 「ようこそ」を見た時刻
  buddy            text not null default 'auto'  check (buddy in ('auto','piyo','mimi','moko','ho','mojapo')),
  play_picks       jsonb not null default '{}'   check (jsonb_typeof(play_picks) = 'object'),
  last_open_day    date,                                      -- home.days を最後に数えた日（日本時間）
  updated_at       timestamptz not null default now(),
  primary key (org_id, user_id),
  constraint user_prefs_user_fk foreign key (org_id, user_id) references users (org_id, id)
);

create table user_pins (
  org_id      uuid not null references orgs (id),
  user_id     uuid not null,
  kind        text not null check (kind in ('template','conversation')),
  target_id   uuid not null,                                  -- templates.id か conversations.id（外部キーは張らない。見えるかは読むたびに確かめる）
  sort_order  smallint not null default 0 check (sort_order between 0 and 2),
  created_at  timestamptz not null default now(),
  primary key (org_id, user_id, kind, target_id),
  constraint user_pins_user_fk foreign key (org_id, user_id) references users (org_id, id)
);

do $$
declare t text;
begin
  foreach t in array array['user_prefs','user_pins'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy sys_all on %I for all to hoiku_system using (true) with check (true)', t);
    -- 法人だけでなく「本人」まで DB で分ける（ほかの人のピン・好みは、同じ法人の人にも見えない）
    execute format('create policy app_own on %I for all to hoiku_app
                      using (org_id = app_org_id() and user_id = app_user_id())
                      with check (org_id = app_org_id() and user_id = app_user_id())', t);
  end loop;
end $$;

grant select, insert, update on user_prefs to hoiku_app;
grant select, insert, update, delete on user_pins to hoiku_app;      -- 入れかえるので delete を与える（3.1 の例外）
grant select, insert, update, delete on user_prefs, user_pins to hoiku_system;
```

- `usage_counters`・`unlocks`・`sessions.kid_mode`・`org_settings.unlock_all` は `0001_core.sql` にある（S3 は列を足さない）。
- 人を「利用を止めた」にしても、この 2 つの表の行は残す（戻したら、そのまま使える）。

---

## 4. ログイン・セッション

### 4.1 入口

- 法人ごとの入口は `/o/<法人コード>`。画面はここを開くと `localStorage` の `hoiku.device.orgCode` に法人コードを覚える。`/` を開いたとき、覚えていれば `/o/<法人コード>` へ移る。覚えていなければ「法人コードを入れる」画面。
- 法人コード：`^[a-z0-9][a-z0-9-]{2,30}$`。使えない語：`api` `o` `play` `assets` `css` `js` `admin` `www` `healthz` `readyz`（`demo` は `--demo` を付けた CLI だけ）。
- ログインID：入力を NFKC にし、小文字にし、前後の空白を取ってから `^[a-z0-9][a-z0-9._-]{2,31}$` に合うこと（3〜32 字）。法人の中で一意。保存するのはそろえた形（T15）。
- 職員は「ログインID」と「パスワード」だけを入れる。メールアドレスは持たない。

### 4.2 パスワード

**保存**：`node:crypto` の scrypt。

| 項目 | 値 |
|---|---|
| 引数 | `N = 65536 (2^16)`、`r = 8`、`p = 2`、鍵の長さ 32 バイト、ソルト 16 バイト（乱数）、`maxmem = 128 MiB` |
| 保存の形 | `scrypt$N=65536,r=8,p=2$<ソルト base64url>$<ハッシュ base64url>` |
| 比べ方 | 保存の形から引数を読んで計算し、`timingSafeEqual` |
| 引数を上げたとき | ログインに成功したとき、保存の引数がいまの値と違えば計算し直して入れかえる |
| 同時に計算する数 | 2 つまで（`lib/semaphore.ts`）。待ちが 20 をこえたら 503 `BUSY` |
| 利用者がいないとき | 決まったにせのハッシュに対して同じ計算をする（かかる時間で「いる・いない」が分からない） |

- この環境での時間：`N=2^16, p=2` で約 300 ms（`N=2^15, p=1` は約 85 ms、`N=2^17, p=1` は約 310 ms でメモリ 128 MiB）。OWASP の勧めは `N=2^17, r=8, p=1` と、それと同じ強さの `N=2^16, p=2` など。メモリが半分（64 MiB）で済む後者にした（朝にログインが重なっても、2 つまでなら 128 MiB）。
- Node の `maxmem` の既定（32 MiB）では `N=2^15` でも「メモリの上限」のエラーになる。必ず `maxmem` を渡す（確かめた）。
- scrypt はトランザクションの外で行う（2.2）。

**決まり**（NIST の考え方：長さを求め、種類の混ぜ方や定期の変更は求めない）：

| 決まり | エラーの `reason` |
|---|---|
| NFKC にしたあと 8 文字以上 | `TOO_SHORT` |
| 128 文字以下 | `TOO_LONG` |
| ログインID と同じでない（大文字・小文字は区別しない） | `SAME_AS_LOGIN_ID` |
| 氏名（空白を除く）と同じでない | `SAME_AS_NAME` |
| 同じ 1 文字だけ・続き番号（`12345678` `abcdefgh` など）でない | `TOO_SIMPLE` |
| `auth/weak-passwords.ts` の一覧（約 100 語：`password` `qwertyui` `hoikuen1` など）に無い | `COMMON` |
| いまのパスワード（初期パスワードをふくむ）と同じでない | `SAME_AS_CURRENT` |

ひらがな・漢字も使える。空白も文字として数える。

**初期パスワード**：

- サーバーが作る。形は `xxxxx-xxxxx`（まぎらわしい字を除いた 31 文字 `23456789abcdefghjkmnpqrstuvwxyz` から 10 文字。約 49 ビット）。
- 出すのは、作った API・CLI の答えの中に **1 回だけ**。DB にはハッシュだけ。ログ・監査には書かない。
- 期限は 14 日（`user_credentials.initial_expires_at`）。過ぎてから正しい初期パスワードで入ろうとすると 401 `INITIAL_PASSWORD_EXPIRED`。
- `must_change = true` のあいだは、`GET /me`・`POST /auth/password`・`POST /auth/logout` 以外のすべての API が 403 `PASSWORD_CHANGE_REQUIRED`。画面はパスワードを変える画面だけを出す。
- 変えたら：その人のほかのセッションを全部切る（`password_change`）。いまのセッションはトークンを作り直す。
- 初期パスワードのハッシュは**トランザクションの外で**作る（scrypt を中で回さない。2.2）。`auth/password.ts` が `prepareInitialPassword(): Promise<PreparedCredential>`（`{ plain, hash, expiresAt }`）を出し、`master/users.ts` の `saveUser()`・出し直しの関数は、それを `{ credential }` で受け取る（9.8）。取り込みの下見のための、ハッシュを計算しない「にせの値」（`prepareDryRunCredential()`）も出す。

### 4.3 ログインの流れ（`POST /api/v1/auth/login`）

```
1. 入力をそろえる（法人コード・ログインID は 64 字で切る）
2. db.system（読むだけ）:
   a. その IP からの失敗が、直前 10 分に 30 回以上 → 429 TOO_MANY_REQUESTS（Retry-After つき）
   b. (法人コード, ログインID) の失敗が「最後の成功より後」かつ「直前 15 分」に 5 回以上
      → 429 LOGIN_LOCKED { retryAfterSec }（5 回前の失敗の時刻 + 15 分まで。パスワードは確かめない。試行も記録しない）
   c. 法人・利用者・パスワードの行を読む
3. scrypt（トランザクションの外。利用者がいなければにせのハッシュで）
4. db.system（書く）:
   失敗 → login_attempts に ok=false。これで 5 回目なら、利用者がいるときだけ監査 auth.lock
          → 401 LOGIN_FAILED（法人がない・利用者がいない・パスワード違い、どれも同じ答え）
   成功 → 次の順に確かめる（パスワードが合っているので、本人にわけを伝えてよい）
          法人が suspended → 403 ORG_SUSPENDED ／ 利用者が stopped → 401 ACCOUNT_STOPPED
          初期パスワードの期限切れ → 401 INITIAL_PASSWORD_EXPIRED
          login_attempts に ok=true、last_login_at を更新
          リクエストに付いていた古い Cookie のセッションがあれば切る（replaced）
          セッションを作る → Set-Cookie → 200 { data: { me } }
```

- ロックは `login_attempts` の数で決める。利用者の表に失敗の回数を持たない。こうすると、**いないログインID でも同じようにロックの答えになる**（いる・いないが分からない）。
- ロックは時間で解ける（15 分）。ずっとロックにはしない（同じ園の人のいたずらで使えなくなるのを防ぐ）。早く使いたいときは、園長・本部がパスワードを発行し直す（発行し直すと、その時点までの失敗は数えない：発行の時刻を「最後の成功」として扱う＝`ok=true` の行を 1 つ入れる）。
- `POST /auth/password` の「いまのパスワード」の間違いも同じ数え方に入れる。5 回でセッションを切る。
- IP は `X-Forwarded-For` の右から `TRUST_PROXY_HOPS`（既定 1＝ALB）番目。ヘッダーが無ければ接続元。
- `login_attempts` は 30 日で消す（`auth.cleanup` ジョブ）。

### 4.4 セッション

| 項目 | 決めたこと |
|---|---|
| トークン | 乱数 32 バイトを base64url にしたもの。DB には SHA-256 だけ（`sessions.token_hash`） |
| Cookie の名前 | `COOKIE_SECURE=true`（本番）のとき `__Host-hoiku_sid`、false（ローカルの http）のとき `hoiku_sid` |
| Cookie の属性 | `HttpOnly; Secure; SameSite=Lax; Path=/`。`Domain` は付けない。共有の端末は期限なし（ブラウザを閉じると消える）。自分の端末は `Max-Age=2592000`（30 日） |
| 署名の鍵 | 使わない（トークンは乱数で、DB と照らすだけ。方針 8 の「セッションの鍵」は不要になった） |
| 毎回の確かめ | `middleware/session.ts` が `db.system` で 1 回読む：セッション（切れていない・期限内・操作なしの時間内）、利用者（`active`）、法人（`active`）、付与、今年度の担当クラス。**役割・園・付与は毎回 DB から**（K3）。変えた・止めた・外したは次のリクエストから効く |
| `last_seen_at` | 前の値から 60 秒以上たっていたら更新。ヘッダー `X-Hoiku-Activity: 0` の付いたリクエスト（画面が裏で行う読み直し）では更新しない。**`kid_mode = true` のあいだは、ヘッダーに関係なく更新しない**（子どもが遊び続けても、大人のセッションは延びない。40 8.9） |
| 切る理由 | `logout` `idle` `expired` `password_change` `stopped` `replaced` `operator` |

**操作なしの時間と、共有・自分の端末**

ログイン画面に「この端末は自分だけが使う」のチェック（初期値はオフ＝共有）を置く（方針 10）。法人の設定 `personal_device_login` が false なら、チェックは出さず全部を共有として扱う（ログイン前に分かるよう、`GET /api/v1/public/orgs/:code` が `personalDeviceLogin` を返す。サーバーも、false の法人では `deviceKind: 'personal'` を `shared` として扱う）。

| | 共有の端末（既定） | 自分の端末 |
|---|---|---|
| 操作なしで切れるまで | 法人の設定 `idle_timeout_min`（既定 15 分。5〜120） | 7 日 |
| ログインからの上限 | 12 時間 | 30 日 |

- サーバー：`now − last_seen_at` が上の時間をこえていたら、セッションを切って 401 `SESSION_EXPIRED`。
- 画面（`core/idle.js`）：操作（タップ・キー・スクロール）からの時間を数える。残り 60 秒で「まだ使っていますか？」を出す。「はい」で `POST /auth/touch`。時間が来たら、書きかけを保存してから自分でログアウトの処理（4.5）を行い、ログイン画面に「しばらく操作がなかったので、ログアウトしました」と出す。サーバーだけでは画面に残った前の人の一覧を消せないので、画面の時計が要る。残りの秒は `Me.session.idleRemainingSec`（読み直したあとも時計が合う）。
- あそびば（ログイン中・こどもモードでない。40 の R29）にいるあいだは、おもちゃへのタッチを操作に数えない。時間が来たら、ログアウトの処理をしてから、ログイン画面ではなく `/play`（ログインなしのあそびば）へ移る（遊びは続き、仕事のデータは片づく。40 8.2）。

### 4.5 ログアウトと、端末に残さないこと

`POST /api/v1/auth/logout`：セッションを切る（`logout`）。Cookie を消す。`Clear-Site-Data: "cache", "storage"` を付ける。セッションがもう無くても 200（何度押しても同じ）。

`Clear-Site-Data` は効かないブラウザがあるので、画面（`core/session.js` の `logout()`）が必ず次を行う：

1. 書きかけがあれば保存を 1 回ためす（失敗したら「まだ保存できていない書きかけがあります。ログアウトすると消えます」と聞く。自動ログアウトのときは聞かずに 3 へ）。
2. `POST /auth/logout`（失敗しても先へ進む）。
3. `localStorage` の `hoiku.u.` で始まるキーを全部消す。`sessionStorage` を空にする。IndexedDB `hoiku-u-<userId>` と CacheStorage を消す。
4. `location.replace('/o/<法人コード>')`（ページごと読み直す。メモリに残った一覧も消える）。

端末への保存の決まり（`core/store.js` だけが `localStorage` に触る）：

| キーの頭 | 中身 | ログアウトで |
|---|---|---|
| `hoiku.device.` | 法人コード、動きを減らす・しずかモード、「自分だけが使う」の前回の選び | 残す |
| `hoiku.u.<userId>.` | 書きかけの控え、開いていた相談、画面の小さな設定 | 消す |

- ログインに成功したとき、`hoiku.u.` で始まるキーのうち、いまの利用者の ID でないものを全部消す（前の人がログアウトせずに時間切れになった場合の後始末）。
- `/api/` の答えはすべて `Cache-Control: no-store`。Service Worker は使わない。
- 要望 3 の「A がログアウトして B が入れば、B 自身の一覧」：一覧は毎回サーバーから読み、サーバーは Cookie のセッションの本人のものだけを返す。端末に前の人の一覧が残っていても、上の 3・4 と、ログイン時の後始末で消える。E2E で確かめる（A でログイン → 相談を作る → ログアウト → B でログイン → 一覧・`localStorage`・戻るボタンに A のものが無い）。
- 上の帯に、いまの利用者の名前とログアウトのボタンをいつも出す（1 タップ）。

### 4.6 よそのサイトからの操作を止める（CSRF）

`middleware/origin.ts`。`/api/` の全部に：

1. メソッドが `GET` `HEAD` `OPTIONS` 以外のとき、`Origin` ヘッダーが `APP_ORIGIN` と**完全に同じ**で、かつ `X-Hoiku-Client: web` が付いていること。どちらかが欠ければ 403 `BAD_ORIGIN`（`Origin` が無いときも断る）。
2. `Sec-Fetch-Site` が付いていて、`same-origin` でも `none` でもなければ 403 `BAD_ORIGIN`（`GET` も）。**例外は 2 つだけ**：`GET /api/v1/drive/oauth/gdrive/callback` と `GET /api/v1/drive/oauth/onedrive/callback`（よそのサイトからの画面の移動で戻ってくる。`state` で守る。30 8.5）。この 2 つは、セッションが無いとき 401 の JSON ではなく `/` へ 302。
3. CORS のヘッダーは返さない（`OPTIONS` は 204 だけ）。
4. `GET` は状態を変えない（`last_seen_at` を除く）。例外は外部ドライブの OAuth の戻り先（30。`state` で守る）。

本文は `Content-Type: application/json`（アップロードは 6.6）。それ以外は 415。

### 4.7 そのほかのヘッダー（`middleware/security-headers.ts`）

```
Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' https://fonts.googleapis.com;
  style-src-attr 'unsafe-inline'; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob:;
  media-src 'self' blob:; connect-src 'self'; frame-src 'none'; frame-ancestors 'none'; base-uri 'none';
  form-action 'self'; object-src 'none'
X-Content-Type-Options: nosniff
X-Frame-Options: DENY
Referrer-Policy: same-origin
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Resource-Policy: same-origin
Permissions-Policy: microphone=(self), camera=(), geolocation=()
Strict-Transport-Security: max-age=31536000   （COOKIE_SECURE=true のときだけ）
```

- ファイルのダウンロードの答え（`sendFile()`・`sendBytes()`）だけは、CSP を `sandbox; default-src 'none'` にする（落としたファイルがブラウザの中で開かれても、何も動かない。50 7.4）。
- スタイル：方針 10 は「sprite のために `'unsafe-inline'` を許す」。ここでは、その中でいちばん狭い `style-src-attr 'unsafe-inline'`（`style` **属性**だけ）を使う。スクリプトはインラインを許さない。**F0 がスプライトを移すとき、スプライトの中に `<style>` の要素が残るなら、`style-src` に `'unsafe-inline'` を足す**（方針の書き方に広げる。そのときは 50 7.4 と `infra` の検査も同じに直す）。新しく書く JS は、動きに必要な CSS 変数（`el.style.setProperty('--x', …)`）のほかに `style` を書かない。フォントを自分で配るようにしたら（P1）Google の 2 つを外す。
- マイクは「声チャリ」のため（40）。

### 4.8 こどもモード

`sessions.kid_mode = true` のあいだ、`middleware/kid-mode.ts` が `GET /me`・`/api/v1/play/*`・`POST /auth/logout` 以外を 423 `KID_MODE` で断る。画面を読み直しても、戻るボタンでも、仕事の画面のデータは取れない。入る・出る API と「大人の操作」は 40（8.9・10.4）。

- `sessions` の表は `hoiku_app` から触れないので、切りかえは `auth/sessions.ts` の `setKidMode(db, sessionId, on, now)`（`db.system` で `kid_mode` を変え、`last_seen_at = now` にする）だけが行う。呼ぶ側（`play/routes.ts`）のルートは `tx: 'manual'` にし、① `setKidMode()` ② `db.tx` で監査（`kid_mode.on`／`kid_mode.off`）の順に呼ぶ（入れ子にしない。2.2）。
- `kid_mode = true` のあいだ `last_seen_at` は進まない（4.4）。操作なしの時間を過ぎたら、次のリクエストは 401 `SESSION_EXPIRED`（仕事の画面には戻れず、ログインが要る）。

### 4.9 提供元の CLI（法人を作る・代表管理者を出す）

`npm run cli -- <命令>`。本番では運営用のタスクとして動かす（手順は 50 6 章）。どの命令も監査に `actor_kind = 'operator'`、`actor_name = 'operator:<--operator の値。無ければ OS のユーザー名>'` で残す。

| 命令 | すること |
|---|---|
| `db:migrate [--allow-breaking]` | マイグレーション（表の持ち主でつなぐ。2.4） |
| `db:check` | つないだ先の確かめ（PostgreSQL と `vector` の版、3 つのロールの `rolsuper`・`rolbypassrls`、流れていないマイグレーション）。データは出さない（50 6.2） |
| `db:bootstrap` | 2.5 のロールづくり（`APP_DB_PASSWORD`）。何回流してもよい |
| `org:create --code <コード> --name <名前> [--month-tokens N] [--user-day-tokens N]` | `orgs` と `org_settings` を作り、`templates/index.ts` の `installStarter(sql, orgId)` で見本の書式「保育日誌（xlsx）」を入れる（方針 10。30 3.10）。監査 `operator.org_create` |
| `org:owner --org <コード> --login-id <ID> --name <氏名>` | 役割 `hq` の利用者を作り、`owner` を付ける（`granted_by` は NULL）。初期パスワードを 1 回だけ表示。監査 `operator.owner_create`。`--existing` を付けると、いまいる `hq` の人に `owner` だけ付ける |
| `org:limits --org <コード> [--month-tokens N] [--user-day-tokens N]` | AI の上限を変える。監査 `operator.limits_set` |
| `org:list` ／ `org:suspend --org` ／ `org:resume --org` | 一覧・止める・戻す |
| `user:reset-password --org <コード> --login-id <ID>` | 初期パスワードを出し直す（代表管理者が入れなくなったとき）。監査 `operator.password_reset` |
| `usage:report --month YYYY-MM [--org <コード>]` | 法人ごとの AI の利用の数（数だけ。50 8.2） |
| `files:verify [--org <コード>]` | DB にあって FileStore に無い・その逆の**数**（50 6.11） |
| `org:export --org <コード> [--include-consult]` | 法人のデータの書き出し（契約の終わり・法人からの求め。中身と手順は 50 6.8）。監査 `operator.org_export` |
| `org:purge --org <コード> --confirm <コード>` | 法人ごとの消去（契約の終わり。`suspended` の法人だけ。中身と手順は 50 6.9）。`DATABASE_ADMIN_URL` か `DB_ADMIN_*` でつなぐ |
| `demo:seed [--reset]` | デモ法人を入れる。`NODE_ENV=production` では `--allow-demo` が無ければ断る |

法人を作る流れ（例）：

```
$ npm run cli -- org:create --code mihon --name "みほん福祉会"
法人を作りました: mihon（みほん福祉会）  入口: https://<APP_ORIGIN>/o/mihon
$ npm run cli -- org:owner --org mihon --login-id rijicho --name "森 みどり"
代表管理者を作りました: ログインID rijicho ／ 氏名 森 みどり（役割: 本部、付与: owner）
初期パスワード: k7m2p-9xq4w
  ・この表示は 1 回だけです。14 日以内に最初のログインをして、パスワードを変えてください。
  ・相談履歴の閲覧（consult_audit）は付けていません。必要なら、ログインしてから画面で自分に付けてください。
```

- `consult_audit` は CLI では付けない（方針 2「自分自身にも明示的に付与する」）。
- 導入支援で法人のデータを触るときは、その法人の `owner` に本部アカウントを作ってもらい、それで入る（方針 2）。CLI は法人の中のデータ（相談・資料・書類）を**画面に出す**命令を持たない（`org:export` はファイルに書き出すだけで、相談は `--include-consult` を付けたときだけ入る）。
- 初期パスワードを出す命令（`org:owner`・`user:reset-password`・`demo:seed`）は、標準出力が端末でないとき「exec で動かしてください」と断る（1 回だけのタスクの出力は CloudWatch Logs に残るため。50 6.1）。どの命令も、出力に氏名・パスワード・法人の中身を書かない（ログイン ID と法人コードはよい）。`org:owner` の例の「氏名」の行は、端末で動かしたときだけ出す。

---

## 5. 権限

### 5.1 3 つの層

| 層 | どこ | 何を守るか |
|---|---|---|
| 1 画面 | `GET /me` の `can`（5.5）で、できないことのボタン・メニューを出さない | 迷わせない |
| 2 API | `policy/policy.ts`（**決まりはここ 1 か所**）。`defineRoute` の `action` と、ハンドラの `assertCan` | 役割・園・本人の決まりの全部 |
| 3 DB | RLS（3 章） | 法人。それに加えて、読む範囲 3 つ（相談・資料・書類）と、相談の書きこみ・付与の書きこみ |

層 3 が SQL で持つ決まりは 4 つだけで、どれも `policy.ts` に同じ関数がある。食い違いは `tests/api/core/oracle.test.ts`（正解表を API と SQL の両方に当てる）が見つける。

| SQL の関数 | `policy.ts` の関数 | 決まり |
|---|---|---|
| `app_can_read_scoped(nursery_id, audience)` | `canReadScoped(ctx, { nurseryId, audience })` | R-MATERIAL（5.4） |
| `app_can_read_document(nursery_id, created_by)` | `canReadDocument(ctx, { nurseryId, createdBy })` | R-DOCUMENT |
| 相談の policy（`user_id = app_user_id() or app_has_grant('consult_audit')`） | `canReadConversation(ctx, { userId })`／`can(ctx, 'consult_audit.open')` | R-CONSULT |
| `app_has_grant('owner')`（付与の書きこみ） | `can(ctx, 'grant.add')` | R-GRANT |

### 5.2 権限表（これ 1 つ）

列は役割（`hq` 本部／`director` 園長／`chief` 主任／`staff` 保育士）と、付与（`owner`／`consult_audit`）。

- ○＝法人の全部　園＝自分の所属する園のものだけ　自＝自分のものだけ　×＝できない
- 付与の列　要＝役割の条件に**加えて**その付与が要る　だけ＝役割に関係なく、その付与を持つ人**だけ**　—＝関係なし

| # | action | できること | hq | director | chief | staff | owner | consult_audit |
|---|---|---|---|---|---|---|---|---|
| 1 | `me.read` | 自分の情報 | 自 | 自 | 自 | 自 | — | — |
| 2 | `auth.password.change` | 自分のパスワードを変える | 自 | 自 | 自 | 自 | — | — |
| 3 | `home.read` | ホーム | 自 | 自 | 自 | 自 | — | — |
| 4 | `nursery.list` | 園を見る | ○ | 園 | 園 | 園 | — | — |
| 5 | `nursery.create` | 園を足す | ○ | × | × | × | — | — |
| 6 | `nursery.update` | 園を直す | ○ | 園 | × | × | — | — |
| 7 | `nursery.delete` | 園を消す | ○ | × | × | × | — | — |
| 8 | `class.list` | クラスを見る | ○ | 園 | 園 | 園（自分の園の全部。`mine` で担当かどうかが分かる。方針 10） | — | — |
| 9 | `class.create` `class.update` `class.delete` | クラスを足す・直す・消す | ○ | 園 | 園 | × | — | — |
| 10 | `class.staff.set` | 担当を決める | ○ | 園 | 園 | × | — | — |
| 11 | `class.rollover` | 前の年度から写す | ○ | 園 | 園 | × | — | — |
| 12 | `user.list` | 職員を見る | ○ | 園 | 園 | × | — | — |
| 13 | `user.create` `user.update` | 職員を足す・直す | ○（相手が director・chief・staff） | 園（相手が chief・staff） | × | × | 相手が `hq` のとき要 | — |
| 14 | `user.stop` `user.resume` | 利用を止める・戻す | 13 と同じ | 13 と同じ | × | × | 13 と同じ | — |
| 15 | `user.password_reset` | 初期パスワードを出し直す | 13 と同じ | 13 と同じ | × | × | 13 と同じ | — |
| 16 | `grant.list` | 付与を見る（いま有効な分） | ○ | × | × | × | 履歴は要 | — |
| 17 | `grant.add` `grant.revoke` | 付与する・外す | × | × | × | × | だけ | — |
| 18 | `audit.list` | 監査の記録を見る | × | × | × | × | だけ | — |
| 19 | `settings.read` | 法人の設定を見る | ○ | × | × | × | — | — |
| 20 | `settings.update.basic` | 自動ログアウトの時間・最初から全部ひらく | ○ | × | × | × | — | — |
| 21 | `settings.update.privacy` | 相談の保存期間・自分の端末を許すか | × | × | × | × | だけ | — |
| 22 | `upload.create` | ファイルを送る | ○ | ○ | ○ | × | — | — |
| 23 | `job.read` | 頼んだ処理のようす | ○ | 自 | 自 | 自 | — | — |
| 24 | `consult.use` | 相談する（一覧・作る・読む・送る・名前を変える・しまう） | 自 | 自 | 自 | 自 | — | — |
| 25 | `consult_audit.list` `consult_audit.open` | 法人の全員の相談を一覧・開く（読むだけ） | × | × | × | × | — | **だけ** |
| 26 | `material.read` | 資料を見る・AI が使う | R-MATERIAL | R-MATERIAL | R-MATERIAL | R-MATERIAL | — | — |
| 27 | `material.manage` | 資料を登録・直す・入れかえ・消す | ○ | 園（対象は all・leaders） | 園（同じ） | × | — | — |
| 28 | `template.read` | 書式を見る・選ぶ（公開したもの） | ○ | 法人共通＋園 | 法人共通＋園 | 法人共通＋園 | — | — |
| 29 | `template.manage` | 書式を登録・欄を決める・公開・消す | ○ | 園 | 園 | × | — | — |
| 30 | `document.create` | 書類を作る（クラスは自分の園の全部から選べる） | × | 園 | 園 | 園 | — | — |
| 31 | `document.read` `document.download` | 書類を見る・記入済みファイルを受け取る | ○ | 園 | 園 | 自 | — | — |
| 32 | `document.update` `document.submit` `document.withdraw` `document.delete` | 書類を直す・確認を頼む・取り下げる・消す（戻す） | × | 園 | 園 | 自 | — | — |
| 33 | `document.review` | 確認した・差し戻す | ○（全部の園） | 園（自分が作った・最後に直した書類は不可） | 園（同じ） | × | — | — |
| 34 | `import.master` | 基本データの取り込み | ○ | 園（クラス・職員） | 園（クラスだけ） | × | — | — |
| 35 | `import.files` | ZIP からの資料・書式の取り込み | ○ | 園（資料は 27、書式は 29 と同じ範囲） | 園（同じ） | × | — | — |
| 36 | `drive.manage` | 外部ドライブをつなぐ・外す・取り込む | ○ | × | × | × | — | — |
| 37 | `usage.read` | 利用のようす（数だけ。中身は出さない） | ○ | 園 | 園 | × | — | — |
| 38 | `unlock.read` | 自分の開いた機能 | 自 | 自 | 自 | 自 | — | — |
| 39 | `play.use` `kid_mode.set` | ログイン中のあそびば（開いたあそび・回数）・こどもモード。ログインなしの `/play` は API を使わないので、権限の外 | 自 | 自 | 自 | 自 | — | — |

表に付く決まり（`policy.ts` に書く。番号はテストの名前に使う）：

- **P1 自分は変えられない**：自分の役割・所属園・利用の停止・再開・管理者によるパスワードの出し直しは、自分に対してはできない（400 `SELF_CHANGE`）。自分の氏名・役職の呼び名は `user.update` の範囲に入っていれば直せる。
- **P2 はしご**：`hq` は director・chief・staff を扱える。director は自分の園の chief・staff を扱える。相手が `hq`、または相手を `hq` にする変更は `owner` が要る。はしごの外の役割を指定したら 403 `ROLE_NOT_ALLOWED`。
- **P3 所属**：`role = 'hq'` の人は `nursery_id` が NULL。それ以外は必ず園を持つ（DB の CHECK も守る）。director が作る・直す相手の園は自分の園だけ。
- **P4 担当クラス**：担当に入れられるのは、そのクラスと同じ園に所属する、利用中の director・chief・staff（400 `CLASS_NOT_IN_NURSERY`）。所属園を変えたら、今年度以降のクラスの担当から外す（前の年度の行は履歴として残す）。
- **P5 付与を持てるのは `hq` だけ**：`owner`・`consult_audit` は、利用中の `role = 'hq'` の人にだけ付けられる（400 `GRANT_TARGET_INVALID`）。その人の役割を `hq` 以外に変える・利用を止めると、付与は自動で外れ（`revoke_reason` が `role_changed`／`stopped`）、監査に残る。
- **P6 最後の `owner`**：有効な `owner` が 1 人になる外し方・止め方・役割の変更はできない（409 `LAST_OWNER`）。
- **P7 状態は専用の操作だけ**：`user.update` は `status` を受け取らない（知らないキーは 400）。止めると、その人のセッションを全部切る。
- **P8 `hq` の書類**：`hq` は全部の園の書類を読め、**確認できる**（確認した・差し戻す）が、作らない・直さない（方針 10「確認できるのは、書いた本人以外の同じ園の園長・主任と本部」）。確認は、どの役割でも、その書類の `created_by` でも `content_by` でもない人だけ（自分の書類は 403 `DOC_SELF_REVIEW`。30 6.4）。書式のためし書きは、書類の行を作らない形で 30 が持つ（30 3.7）。
- **P9 保育士のクラス**：保育士は**自分の園のクラスの一覧**（と担当者の氏名）を見られ、書類を作るときは自園の全クラスから選べる（担当クラスを先頭に出す。`Class.mine`）。担当クラスが 0 の職員を許す。クラス・担当を直せるのは園長・主任・本部だけ（方針 10）。ほかの園のクラスは見えない。
- **P10 確認できる人がいなくなる変更は知らせる**：その園で最後の director・chief を止める・役割を変える・園を移すとき、止めはしないが、答えに `warnings: [{ code: 'LAST_LEADER', message }]` を付ける（T14）。

### 5.3 `consult_audit` と `hq` を分けること（正確に）

1. **持ち方**：`users.role`（役割）と `grants`（付与）は別の表。`role = 'hq'` の人を作っても `grants` に行はできない。
2. **判定**：`can(ctx, 'consult_audit.open')` は `ctx.grants.has('consult_audit')` だけを見る。役割の項は無い。`owner` を持っていても通らない（`owner` は自分に `consult_audit` を付けることはできる。付けたことは監査に残る）。
3. **DB**：人の相談を読めるのは、SQL の `app_has_grant('consult_audit')` が真のときだけ。この関数は**その場で `grants` の表を読む**（アプリが入れる `app.role` には頼らない）。アプリの判定に誤りがあっても、付与の行が無ければ 0 行。
4. **入口を分ける**：ふつうの相談の API（`/api/v1/consult/…`）は、いつも「本人のもの」だけを返す。`consult_audit` を持つ人が人の会話の ID を指しても 404。人の相談を読むのは `/api/v1/consult-audit/…`（読むだけ）からだけ。
5. **読むだけ**：`consult_audit` を持つ人も、人の会話に書けない・名前を変えられない・しまえない（API が無い。RLS の書きこみの policy も本人だけ）。
6. **記録**：一覧を出したら `consult_audit.list`（`detail` は絞り込みに使った項目名と件数。検索の言葉は入れない）、会話を開いたら `consult_audit.open`（`target_id` は会話、`detail` は `{ ownerUserId, ownerName }`）。監査の書きこみは読むのと同じトランザクション。**監査が書けなければ、読む API も失敗**する。会話の題は本文から作るので監査に入れない。
7. **付ける・外す**：`POST /api/v1/grants`・`POST /api/v1/grants/:id/revoke`。できるのは `owner` を持つ人だけ。**そのとき自分のパスワードをもう一度入れる**（共有の端末で席を外したすきに付けられるのを防ぐ）。監査 `grant.add`／`grant.revoke`（`detail` は `{ grant, userName }`）。付けた・外したは、相手の次のリクエストから効く。
8. **知らせ**：`GET /me` が `consultNotice.auditors`（いま `consult_audit` を持つ人の氏名と役職の呼び名）を返す。相談の画面は、入力欄のそばにいつも次を出す：
   「法人が許可した管理者が、相談の内容を確認することがあります（いま確認できる人：森 みどり さん）」。
   だれもいないときは「（いま確認できる人：いません）」。入力を止めたり伏せ字にしたりはしない（方針 2）。
9. **しまった相談**：しまった（アーカイブした）相談も `consult_audit` の一覧に出る（しまうは消すではない。方針 5）。

### 5.4 見える範囲の決まり

**R-CONSULT（相談）** 本人のものだけ。例外は 5.3。

**R-MATERIAL（資料）** 範囲（`scope`：`org` 法人全体／`nursery` 特定の園）× 対象（`audience`：`all` 全職員／`leaders` 園長・主任以上／`hq` 本部のみ）。

| 見る人 | 見える資料 |
|---|---|
| `hq` | 全部 |
| `director` `chief` | 対象が `all`・`leaders` で、（法人全体、または自分の園） |
| `staff` | 対象が `all` で、（法人全体、または自分の園） |

- 園の資料に対象 `hq` は付けられない（DB の CHECK）。
- 直せるのは：`hq` は全部。`director`・`chief` は自分の園の資料（範囲 `nursery`・自分の園）。法人全体の資料は `hq` だけ。
- AI の検索（`material_chunks`）にも同じ条件が RLS で必ずかかる。出典を開く API も `material.read` を通す（見えない人には 404）。

**R-DOCUMENT（書類）** 本人（`created_by`）／同じ園の `director`・`chief`／`hq`。

**R-MASTER（基本データ）**

| | 園 | クラス・担当 | 職員 |
|---|---|---|---|
| `hq` | 全部 | 全部 | 全部 |
| `director` `chief` | 自分の園 | 自分の園 | 自分の園（`hq` の人は見えない） |
| `staff` | 自分の園の 1 行（名前だけ） | 自分の園のクラスの全部と、その担当者の氏名（読むだけ） | 見えない |

基本データは RLS では法人で絞るだけ。園の絞り込みは `policy.ts` の `masterScope(ctx)` が返す範囲を、`master/*.ts` の SQL の `where` に必ず入れる（保育士も `{ kind: 'nursery' }`。職員の一覧は権限表 12 が先に断る）。

**見えないときの答え（K2）**

- 読めないものを ID で指したら、**ない ID と同じ** 404 `NOT_FOUND`・同じ文・同じ本文。直す・消す・確認する API でも同じ。
- 読めるが、その操作はできないとき（たとえば、主任が自分の園の職員を直そうとした。本部が園の書類を直そうとした）は 403 `FORBIDDEN`。
- 相手を指さない操作（一覧・作る）で、役割に力が無いときは 403 `FORBIDDEN`。
- 直す API に、ない ID を渡しても新しく作らない（T3）。

### 5.5 `policy` モジュールの形

`server/src/policy/policy.ts`。純粋な関数だけ（DB を読まない・時計を読まない）。引数は `AuthContext` と、ハンドラが RLS ごしに読んだ行。

```ts
// policy/actions.ts
export type Role = 'hq' | 'director' | 'chief' | 'staff';
export type GrantKind = 'owner' | 'consult_audit';
export type Audience = 'all' | 'leaders' | 'hq';

export type Action =
  | 'me.read' | 'auth.password.change' | 'home.read'
  | 'nursery.list' | 'nursery.create' | 'nursery.update' | 'nursery.delete'
  | 'class.list' | 'class.create' | 'class.update' | 'class.delete' | 'class.staff.set' | 'class.rollover'
  | 'user.list' | 'user.create' | 'user.update' | 'user.stop' | 'user.resume' | 'user.password_reset'
  | 'grant.list' | 'grant.add' | 'grant.revoke' | 'audit.list'
  | 'settings.read' | 'settings.update.basic' | 'settings.update.privacy'
  | 'upload.create' | 'job.read'
  | 'consult.use' | 'consult_audit.list' | 'consult_audit.open'
  | 'material.read' | 'material.manage'
  | 'template.read' | 'template.manage'
  | 'document.create' | 'document.read' | 'document.download' | 'document.update' | 'document.submit'
  | 'document.withdraw' | 'document.delete' | 'document.review'
  | 'import.master' | 'import.files' | 'drive.manage' | 'usage.read' | 'unlock.read' | 'play.use' | 'kid_mode.set';

// auth/context.ts
export interface AuthContext {
  readonly sessionId: string;
  readonly orgId: string; readonly orgCode: string; readonly orgName: string;
  readonly userId: string; readonly loginId: string; readonly name: string; readonly title: string;
  readonly role: Role;
  readonly nurseryId: string | null; readonly nurseryName: string | null;
  readonly grants: ReadonlySet<GrantKind>;
  readonly classIds: readonly string[];          // 今年度に担当しているクラス（見える範囲には使わない。`mine` と、ホームの「担当クラスなし」の知らせに使う）
  readonly mustChangePassword: boolean;
  readonly deviceKind: 'shared' | 'personal';
  readonly kidMode: boolean;
}

// policy/policy.ts
export type Decision =
  | { ok: true }
  | { ok: false; as: 'forbidden' | 'not_found'; code?: string };      // code：SELF_CHANGE・ROLE_NOT_ALLOWED など

/** 相手ごとに要る情報。相手を指さない action は undefined。 */
export interface ResourceOf {
  'nursery.update': { nurseryId: string };
  'class.create': { nurseryId: string };
  'class.update': { nurseryId: string };          // class.delete / class.staff.set / class.rollover も同じ形
  'user.create': { role: Role; nurseryId: string | null };
  'user.update': { target: UserRef; next?: { role?: Role; nurseryId?: string | null } };
  'user.stop': { target: UserRef };               // user.resume / user.password_reset も同じ形
  'grant.add': { target: UserRef; kind: GrantKind };
  'material.read': { nurseryId: string | null; audience: Audience };
  'material.manage': { nurseryId: string | null; audience: Audience };
  'template.read': { nurseryId: string | null };
  'template.manage': { nurseryId: string | null };
  'document.create': { nurseryId: string; classId: string | null };
  'document.read': { nurseryId: string; createdBy: string };          // document.update / submit / … も同じ形
  'document.review': { nurseryId: string; createdBy: string; contentBy: string };
  'import.master': { kind: 'nurseries' | 'classes' | 'users'; nurseryId: string | null };
  'job.read': { createdBy: string | null };
  // ここに無い action は相手なし
}
export interface UserRef { id: string; role: Role; nurseryId: string | null; status: 'active' | 'stopped'; grants: ReadonlySet<GrantKind> }

export function decide<A extends Action>(ctx: AuthContext, action: A,
  res: A extends keyof ResourceOf ? ResourceOf[A] : undefined): Decision;
export function can<A extends Action>(ctx: AuthContext, action: A,
  res: A extends keyof ResourceOf ? ResourceOf[A] : undefined): boolean;            // decide(...).ok
export function assertCan<A extends Action>(ctx: AuthContext, action: A,
  res: A extends keyof ResourceOf ? ResourceOf[A] : undefined): void;               // AppError(403 / 404) を投げる

// 見える範囲（SQL の関数と同じ決まり）
export function canReadScoped(ctx: AuthContext, r: { nurseryId: string | null; audience: Audience }): boolean;
export function canReadDocument(ctx: AuthContext, r: { nurseryId: string; createdBy: string }): boolean;
export function canReadConversation(ctx: AuthContext, r: { userId: string }): boolean;   // 本人だけ（閲覧権限は別の action）

// 基本データの範囲。master/*.ts の SQL の where に入れる
export type MasterScope =
  | { kind: 'org' }
  | { kind: 'nursery'; nurseryId: string };       // director・chief・staff（staff は読むだけ。職員の一覧は権限表 12 が断る）
export function masterScope(ctx: AuthContext): MasterScope;

// 扱える役割（P2）。画面の選択肢にも使う
export function assignableRoles(ctx: AuthContext): readonly Role[];   // GET /me の assignableRoles もこれ

// ホームの種類。home/・usage/ は役割を直接比べず、これを使う
export function homeKind(ctx: AuthContext): 'staff' | 'leader' | 'hq';   // director・chief は 'leader'

// 画面のための「できること」。GET /me が返す
export type UiCan = Record<
  'masterManage' | 'userManage' | 'materialManage' | 'templateManage' | 'documentCreate' | 'documentReview'
  | 'consultAudit' | 'grantManage' | 'auditRead' | 'settingsBasic' | 'settingsPrivacy' | 'importMaster' | 'importFiles'
  | 'driveManage' | 'usageRead', boolean>;
export function uiCan(ctx: AuthContext): UiCan;
// UiCan の名前と権限表の対応：masterManage＝9〜11（クラス・担当を直せる）／userManage＝13／materialManage＝27／templateManage＝29／
// documentCreate＝30／documentReview＝33／consultAudit＝25／grantManage＝17／auditRead＝18／settingsBasic＝20／settingsPrivacy＝21／
// importMaster＝34／importFiles＝35／driveManage＝36／usageRead＝37。画面はこの名前だけを見る（役割の名前で分けない）。
```

使い方（ハンドラの中）：

```ts
const row = await users.get(sql, params.id, masterScope(auth));     // 範囲の外・ない ID は null
if (!row) throw notFound();                                          // どちらも同じ 404
assertCan(auth, 'user.update', { target: row, next: body });         // 役割で断るときは 403
```

- `defineRoute` の `action` に書いた名前で、まず「相手なし」の判定（役割に力があるか）を行う。相手ごとの判定はハンドラが `assertCan` を呼ぶ。
- `policy/matrix.ts` は 5.2 の表をそのままデータにしたもの（action × 役割 → `'all' | 'nursery' | 'own' | 'none'`、付与の条件）。`tests/unit/core/policy.test.ts` が、`decide()` の答えがこの表と合うことを全部の組で確かめる。

---

## 6. API の約束

### 6.1 基本

- 土台のパスは `/api/v1`。本文は JSON（UTF-8）。キーは camelCase（DB は snake_case。変えるのは各モジュールの読み書きの関数）。
- 時刻は ISO 8601 の UTC（`2026-12-03T01:23:45.678Z`）。日付は `YYYY-MM-DD`（日本時間）。ID は UUID の文字列。年度は数（`2026`）。
- 入力の確かめは `lib/validate.ts`。**知らないキーがあれば 400**（黙って捨てない）。文字は前後の空白を取り、NFC にする（ログインID は NFKC）。
- 画面が付けるヘッダー：`X-Hoiku-Client: web`（必ず）、`Idempotency-Key`（6.4）、`X-Hoiku-Activity: 0`（裏の読み直しのとき）。
- サーバーが付けるヘッダー：`X-Request-Id`、`Cache-Control: no-store`。
- 時間の上限：ふつうの API 30 秒／アップロード 5 分／SSE 150 秒。ALB の「通信のない時間」の上限は **180 秒**に設定する（方針 10。50 2.4）。それでも、長く黙る API は作らない（AI を呼ぶものは SSE かジョブ。SSE は 15 秒ごとに ping）。
- 本文の大きさ：JSON は 1 MB まで（413 `PAYLOAD_TOO_LARGE`）。

### 6.2 成功と失敗の形

```jsonc
// 成功（200・201）
{ "data": { … } }
{ "data": [ … ], "meta": { "nextCursor": "…" } }          // 一覧
{ "data": { … }, "meta": { "replayed": true } }            // 同じ Idempotency-Key のやり直し

// 失敗（4xx・5xx）
{ "error": { "code": "CHANGED", "message": "ほかの人が先に変えていました。読み込み直してから、もう一度お試しください。",
             "detail": { "version": 4, "updatedAt": "…", "updatedByName": "中島 ゆり" },
             "requestId": "01a23b5c-…" } }
```

- `message` はそのまま利用者に見せてよい、やさしい日本語。画面は `code` で動きを決め、文は `message` を出す。
- `detail` はコードごとに形が決まっている（下の表）。入力の間違いは `detail.fields: [{ path: "name", code: "REQUIRED", message: "名前を入れてください。" }]`。
- 500 の `message` はいつも同じ文。中のわけは返さない（ログに `requestId` と一緒に残す）。

### 6.3 エラーコード（土台の分）

| code | HTTP | 利用者に見せる文 | detail |
|---|---|---|---|
| `UNAUTHENTICATED` | 401 | ログインしてください。 | |
| `SESSION_EXPIRED` | 401 | しばらく操作がなかったので、ログアウトしました。もう一度ログインしてください。 | |
| `LOGIN_FAILED` | 401 | ログインIDかパスワードがちがいます。 | |
| `LOGIN_LOCKED` | 429 | まちがいが続いたので、しばらくログインできません。{n}分ほど待ってから、もう一度お試しください。 | `retryAfterSec` |
| `ACCOUNT_STOPPED` | 401 | このアカウントは、いま使えなくなっています。園長か本部に聞いてください。 | |
| `INITIAL_PASSWORD_EXPIRED` | 401 | 初期パスワードの期限が切れています。園長か本部に、もう一度出してもらってください。 | |
| `ORG_SUSPENDED` | 403 | この法人は、いまご利用いただけません。 | |
| `ORG_NOT_FOUND` | 404 | この法人コードは見つかりませんでした。 | |
| `PASSWORD_CHANGE_REQUIRED` | 403 | はじめに、パスワードを自分のものに変えてください。 | |
| `PASSWORD_WRONG` | 400 | いまのパスワードがちがいます。 | |
| `PASSWORD_WEAK` | 400 | このパスワードは使えません。 | `reasons: string[]`（4.2） |
| `BAD_ORIGIN` | 403 | このページからは操作できません。画面を読み込み直してください。 | |
| `KID_MODE` | 423 | いまは こどもモード です。 | |
| `FORBIDDEN` | 403 | この操作はできません。 | |
| `NOT_FOUND` | 404 | 見つかりませんでした。 | |
| `VALIDATION` | 400 | 入力を確かめてください。 | `fields[]` |
| `CHANGED` | 409 | ほかの人が先に変えていました。読み込み直してから、もう一度お試しください。 | `version` `updatedAt` `updatedByName` |
| `LOGIN_ID_TAKEN` | 409 | このログインIDは使われています。 | |
| `NAME_TAKEN` | 409 | 同じ名前がもうあります。 | |
| `IN_USE` | 409 | 使われているので消せません。 | `users` `classes`（数） |
| `LAST_OWNER` | 409 | 代表管理者が 1 人もいなくなるので、できません。 | |
| `SELF_CHANGE` | 400 | 自分の役割・所属・利用の停止は、自分では変えられません。 | |
| `ROLE_NOT_ALLOWED` | 403 | この役割は設定できません。 | |
| `GRANT_TARGET_INVALID` | 400 | この権限は、利用中の本部の人にだけ付けられます。 | |
| `CLASS_NOT_IN_NURSERY` | 400 | 担当クラスは、所属する園のクラスから選んでください。 | |
| `IN_PROGRESS` | 409 | いま処理しています。少し待ってください。 | |
| `TOO_MANY_REQUESTS` | 429 | 操作が続いています。少し待ってから、もう一度お試しください。 | `retryAfterSec` |
| `BUSY` | 503 | いま混み合っています。少し待ってから、もう一度お試しください。 | |
| `PAYLOAD_TOO_LARGE` | 413 | ファイルが大きすぎます（{max}MB まで）。 | `maxBytes` |
| `UNSUPPORTED_FILE` | 415 | この種類のファイルは使えません。 | `allowed: string[]` |
| `UPLOAD_EXPIRED` | 400 | 送ったファイルが見つかりません。もう一度選んでください。 | |
| `NOT_ZIP` `ZIP_TOO_LARGE` | 400 | ファイルを開けませんでした。／中身が大きすぎます。 | |
| `XML_DOCTYPE` `XML_BROKEN` | 400 | このファイルは読み取れませんでした。 | |
| `AI_LIMIT_USER_DAY` | 429 | きょうの AI の利用が上限になりました。あしたまた使えます。 | |
| `AI_LIMIT_ORG_MONTH` | 429 | 法人の今月の AI の利用が上限になりました。本部に知らせてください。 | |
| `AI_UNAVAILABLE` | 503 | いま AI が使えません。少し待ってから、もう一度お試しください。 | |
| `AI_BUSY` | 503 | AI が混み合っています。少し待ってから、もう一度お試しください。 | |
| `AI_SAFETY` | 422 | AI が安全のため、この内容への返答を控えました。表現を変えて、もう一度お試しください。 | |
| `AI_TOO_LONG` | 422 | 送った内容が長すぎて、AI が一度に読めませんでした。短くして、もう一度お試しください。 | |
| `AI_TIMEOUT` `AI_NETWORK` | 504／502 | AI につながりませんでした。少し待ってから、もう一度お試しください。 | |
| `AI_LENGTH` `AI_EMPTY` `AI_PARSE` | 502 | AI の返答をうまく受け取れませんでした。もう一度お試しください。 | |
| `INTERNAL` | 500 | うまくいきませんでした。少し待ってから、もう一度お試しください。 | |

- `AI_UNAVAILABLE` は、キーの間違い・モデルが使えない・提供元の支払いの上限など、**職員にはどうにもできないわけ**をまとめたもの。くわしいわけはログの `aiErrorKind` に残す（キーは提供元が持つので「管理者に設定を…」とは言わない）。
- 20・30・40 が足すコードは、`server/src/<モジュール>/errors.ts` に `defineErrors({ … })` で宣言する（`lib/errors.ts` は書きかえない）。名前がぶつからないよう、頭に `CONSULT_` `MAT_`（S1）／`TPL_` `DOC_` `IMPORT_` `DRIVE_`（S2）／`HOME_` `PLAY_`（S3）を付ける。コードの一覧は、20 の 14.1、30 の 9.1、40 の 10.8（1 つのコードは 1 つの文書だけが決める）。OOXML の中のわけ（`OoxmlError.code`）は API のコードではなく `detail.reason`（30 4.8）。

### 6.4 作る API のやり直し（`Idempotency-Key`）

通信が切れて「作れたかどうか分からない」とき、同じものが 2 つできないようにする。

- 画面は、作る操作 1 回につき `crypto.randomUUID()` を 1 つ作り、`Idempotency-Key` ヘッダーで送る。やり直しのときは**同じ値**を送る。形は `^[A-Za-z0-9][A-Za-z0-9_-]{5,63}$`。
- サーバーは、その値を作る行の `client_key` に入れる。一意の索引 `(作った人, client_key)` に当たったら、新しく作らず、**前に作った行を 200 で返す**（`meta.replayed: true`。201 ではない）。
- 必ず要る API（無ければ 400 `VALIDATION`）：相談を作る・発言を送る（20）、資料を登録する（20）、書式を登録する・見本を入れる・版を足す（30）、書類を作る（30）、外部ドライブをつなぐ（30）。
- 要らない API：名前などの一意の制約が同じ役目をするもの（園・クラス・職員・付与）。職員を作る API のやり直しは 409 `LOGIN_ID_TAKEN` になり、初期パスワードは「出し直す」で受け取る。
- 書類の本文の保存は、これとは別に `saveId`／`prevSaveId`／`baseVersion` の決まりがある（6.5・30）。

### 6.5 同時に直したとき（`version`）と「別保存」

**ふつうの行**（園・クラス・職員・設定・資料や書式の題などの情報・外部ドライブ）：

- 読んだ答えに `version` がある。直す API（`PATCH`・`PUT`・止める・消す）は、読んだときの `version` を必ず送る（`DELETE` は `?version=`）。
- サーバーは `update … set …, version = version + 1 where id = $1 and version = $2`。0 行なら、行があれば 409 `CHANGED`（`detail` にいまの `version`・直した人・時刻）、なければ 404。
- 画面は「ほかの人が先に変えていました」を出し、読み直してもらう。上書きも別保存もしない（短い入力なので、打ち直しで足りる）。

**書類の本文だけは「別保存」**（方針 6）：長い文を書いた人の入力を失わないことを先にする。

- `PUT /api/v1/documents/:id/content` に `{ saveId, prevSaveId?, baseVersion, content, reopen? }`。
- ほかの人が先に保存していたら（`baseVersion` が古く、あいだの版が自分の前の保存ではない）、**元の書類には触らず、新しい書類（別保存）を作って 200 で返す**：
  `{ "data": { "id": "<別保存の id>", "version": 1, "status": "draft", "conflict": { "reason": "version", "originalId": "…", "copyId": "…", "savedByName": "…", "savedAt": "…" } } }`
- 内容が同じなら、版が古くても何もしない。同じ `saveId` の送り直しは何も増やさない。別保存になった保存の送り直しで、写しは 1 つ。
- 正確な判定の順番は 30（調査 `understand-forms.md` 4.6 の形）。**409 を返さないこと・元に触らないこと**が土台の約束。
- 確認（確認した・差し戻す）・確認を頼む・出力は、開いていた `version` を送る。違えば 409 `CHANGED`。

### 6.6 アップロードとダウンロード

**アップロードは 2 段**。ファイルを送る API は 1 つだけにして、種類・大きさの確かめを 1 か所に集める。

```
① POST /api/v1/uploads?purpose=material|template|import|zip
     本文：ファイルそのもの（multipart ではない）
     ヘッダー：Content-Type、Content-Length（必ず）、X-File-Name（ファイル名を UTF-8 でパーセント符号化）
   → 201 { "data": { "uploadId": "…", "name": "年間行事予定.xlsx", "sizeBytes": 48211,
                      "sha256": "…", "kind": "xlsx" } }
② 各モジュールの JSON の API に uploadId を渡す（例：POST /api/v1/materials { uploadId, title, scope, … }）
```

- ①は本文をためずに FileStore へ流しながら、大きさと SHA-256 を数える。`files` に `purpose = 'upload'`、`expires_at` = 24 時間後の行を作る。
- ②で、その行の `purpose` を付けかえ（`material`・`template`・`import`。`?purpose=zip` で送ったものは `import` になる）、`expires_at` を NULL にする（`files/registry.ts` の `adopt()`）。使えるのは**送った本人**だけ・1 回だけ。なければ 400 `UPLOAD_EXPIRED`。
- 使われなかった行は `files.cleanup` ジョブが消す（本体も）。
- 種類は**中身の先頭**で見分ける（`files/sniff.ts`）。拡張子や `Content-Type` は信じない。

| purpose | 受け付ける種類（`kind`） | 大きさの上限 |
|---|---|---|
| `material` | `pdf` `docx` `xlsx` `txt` `md` `csv` | 30 MB |
| `template` | `xlsx` `docx` | 10 MB |
| `import` | `csv` `xlsx` `txt`（貼り付けは JSON で送るので、ここを通らない） | 2 MB |
| `zip` | `zip` | 100 MB（30 8.7。取り込みはメモリに読むため） |

- 見分け方：`%PDF-`／ZIP（`PK\x03\x04`）で中に `[Content_Types].xml` と `xl/workbook.xml`（xlsx）か `word/document.xml`（docx）／それ以外の ZIP は `zip`／文字のファイルは UTF-8（BOM あり・なし）か Shift_JIS として読めること。マクロつき（`vbaProject.bin`）・古い形式（`.xls` `.doc`）・パスワードつきは 415 `UNSUPPORTED_FILE`。
- ZIP を開くときは必ず `lib/zip.ts`（`fflate` を直接使ってよいのは、ここと `ooxml/zip.ts` だけ）。`unzipSafe(bytes, limits?)`＝全部を開く／`listZip(bytes)`＝目次だけ読む（名前・大きさ。中身は開かない）／`unzipOne(bytes, rawName, maxBytes)`＝1 つだけ開く。どれも、入っている数 2,000 まで、開いた大きさの合計 1 GB まで、1 つ 50 MB まで、名前に `..`・先頭の `/`・`\` があれば断る（`limits` でもっと小さくできる。ZIP の取り込みは 500 個・合計 300 MB＝30 8.7）。UTF-8 の印の無い名前は Shift_JIS として読み直す。
- XML を読むときは必ず `lib/xml.ts`：`<!DOCTYPE`・`<!ENTITY` があれば `XML_DOCTYPE` で止める（外部実体を展開しない）。

**ダウンロード**は、持ち主の API から出す（ファイルの ID だけで取れる API は作らない）。例：`GET /api/v1/materials/:id/file`、`GET /api/v1/documents/:id/output`。

- ハンドラが権限を確かめたあと、`http/download.ts` の `sendFile(c, fileRow)` で流す。保存していないバイト列（書式のためし書きなど）は `sendBytes(c, { bytes, fileName, contentType })`（同じヘッダー）。**S3 の URL を画面に渡さない・リダイレクトしない**（方針 1）。
- ヘッダー：`Content-Type`（台帳の値。表にある種類だけ。それ以外は `application/octet-stream`）、`Content-Disposition: attachment; filename*=UTF-8''<パーセント符号化した名前>`、`Content-Length`、`X-Content-Type-Options: nosniff`、`Cache-Control: private, no-store`。
- 画面は `<a href download>` か `fetch` → `blob`。

### 6.7 一覧のページ送り

- 件数が増える一覧（職員・監査・相談・資料・書類など）は `?limit=`（既定 50、上限 200）と `?cursor=`。
- 答えの `meta.nextCursor` が次のページの `cursor`。もう無ければ `null`。
- カーソルは「並び順の値と ID」を JSON にして base64url にしたもの（`lib/cursor.ts`）。中身は画面が読まない。こわれたカーソルは 400 `VALIDATION`。
- 並びは必ず「何かの値 ＋ ID」（同じ時刻の行があっても、飛ばさない・重ねない）。総数は返さない。
- 件数の少ない一覧（園・クラス・付与）はページ送りなしで全部返す。

### 6.8 SSE（文字が流れる答え）

相談の発言（20 7.5）、書類の AI の下書き（30 5.3）、基本データの取り込みの本番（30 7.2）のための形。

- 画面は `fetch` の `POST`（`Accept: text/event-stream`）で読む（`EventSource` は `POST` ができないので使わない）。`core/api.js` の `api.stream()`。
- 始める前に分かる失敗（入力の間違い・権限・AI の上限）は、**ふつうの JSON のエラー**で返す（HTTP の状態もそれぞれの値）。流れはじめてからの失敗は `error` イベント。
- 答えのヘッダー：`Content-Type: text/event-stream; charset=utf-8`、`Cache-Control: no-store`、`X-Accel-Buffering: no`。圧縮しない。

1 つのイベントの形（Hono の `streamSSE` が出す形。確かめた）：

```
event: delta
data: {"text":"こん"}

```

| イベント | data | いつ |
|---|---|---|
| `start` | `{ "requestId": "…", …始まりの情報 }`（相談なら `conversationId` `userMessageId` `assistantMessageId` `replayed` `notices`。形は 20 7.5） | 最初に 1 回 |
| `status` | `{ "phase": "searching" }` など（`phase` の値は各設計） | 段階が変わったとき（0 回以上） |
| `delta` | `{ "text": "…" }` | 文字が来るたび |
| `done` | `{ …できあがったもの }`（相談なら保存した発言と出典） | 最後に 1 回。このあと閉じる |
| `error` | `{ "code": "AI_BUSY", "message": "…", "retryable": true }`（相談では `assistantMessageId` も入る） | 失敗したとき。このあと閉じる |
| （コメント）`: ping` | — | 15 秒ごと（ALB に切られないため） |

- `data` は 1 行の JSON。画面は空行で区切り、`:` で始まる行と知らないイベントは読み飛ばす。`id:` は使わない（途中からの続きはしない）。
- `done` も `error` も来ないまま閉じたら、画面は「途中で切れました」として扱い、会話を読み直す。
- 画面が止めたとき（`AbortController`）、サーバーは `c.req.raw.signal` で気づいて AI の呼び出しを止め、そこまでの文を `stopped` として保存する。
- 同じ `Idempotency-Key` の送り直し：前の答えができあがっていれば `start`（`replayed: true`）→ `done` だけを流す。まだ流れている途中なら 409 `IN_PROGRESS`。

### 6.9 API の一覧（土台が持つもの）

「だれ」は 5.2 の action。「公開」はログインなし。どれも 6.1〜6.5 の約束に従う。

**ログイン・自分**

| メソッド・パス | だれ | 送るもの | 返すもの |
|---|---|---|---|
| `GET /api/v1/public/orgs/:code` | 公開（IP ごとに 1 分 60 回まで） | — | `{ code, name, personalDeviceLogin }`。なければ 404 `ORG_NOT_FOUND`、止まっていれば 403 `ORG_SUSPENDED` |
| `POST /api/v1/auth/login` | 公開 | `{ orgCode, loginId, password, deviceKind?: 'shared' \| 'personal' }` | `{ me: Me }`＋Cookie。失敗は 4.3 |
| `POST /api/v1/auth/logout` | だれでも（セッションが無くても 200） | `{}` | `{}`＋Cookie を消す＋`Clear-Site-Data` |
| `POST /api/v1/auth/password` | `auth.password.change` | `{ currentPassword, newPassword }` | `{ me: Me }`＋新しい Cookie。400 `PASSWORD_WRONG`／`PASSWORD_WEAK` |
| `POST /api/v1/auth/touch` | `me.read` | `{}` | `{ idleRemainingSec }` |
| `GET /api/v1/me` | `me.read` | — | `Me` |

```ts
interface Me {
  user: { id: string; loginId: string; name: string; title: string; role: Role;
          nursery: { id: string; name: string } | null; classIds: string[] };
  org: { code: string; name: string };
  grants: GrantKind[];
  mustChangePassword: boolean;
  session: { deviceKind: 'shared' | 'personal'; idleTimeoutSec: number; idleRemainingSec: number; kidMode: boolean };
  can: UiCan;                                                   // 5.5
  assignableRoles: Role[];                                      // policy.assignableRoles(ctx)。職員を足す画面の「役割」の選択肢
  consultNotice: { auditors: { name: string; title: string }[];  // いま consult_audit を持つ人
                   retentionDays: number | null };               // org_settings.consult_retention_days（「◯年たつと消えます」の文に使う）
  today: string;            // 'YYYY-MM-DD'（日本時間）
  fiscalYear: number;       // 今日の年度
  ai: { available: boolean };
}
```

`GET /api/v1/home`（`home.read`）の形 `HomeData` は 40 の 3.2 が決める（ここには書かない）。

F0 は、40 3.2 の形で、方針 4 の入口を役割ごとに固定で返す仮の `home/` を置く（`primary`・`next` だけが入り、ほかは空・`null`・`{ pending: false }`）。S3 が引きつぐ。

**園**

| メソッド・パス | だれ | 送るもの | 返すもの |
|---|---|---|---|
| `GET /api/v1/nurseries` | `nursery.list` | — | `Nursery[]`（見える範囲だけ） |
| `POST /api/v1/nurseries` | `nursery.create` | `{ name, kind?, sortOrder? }` | 201 `Nursery`。409 `NAME_TAKEN` |
| `PATCH /api/v1/nurseries/:id` | `nursery.update` | `{ version, name?, kind?, sortOrder? }` | `Nursery` |
| `DELETE /api/v1/nurseries/:id?version=` | `nursery.delete` | — | `{}`。利用中の職員か、消していないクラスがあれば 409 `IN_USE` |

`Nursery = { id, name, kind, sortOrder, version, updatedAt }`。保育士には `{ id, name }` だけ。

**クラス・担当**

| メソッド・パス | だれ | 送るもの | 返すもの |
|---|---|---|---|
| `GET /api/v1/classes?nurseryId=&fiscalYear=` | `class.list` | `fiscalYear` を省くと今年度。`hq` は `nurseryId` を省くと全園。園長・主任・保育士は、いつも自分の園（`nurseryId` にほかの園を指したら 0 件） | `Class[]`（`mine` が真のもの → `sortOrder` の順） |
| `POST /api/v1/classes` | `class.create` | `{ nurseryId, fiscalYear, name, ageMin?, ageMax?, headcount?, sortOrder?, staffUserIds? }` | 201 `Class`。409 `NAME_TAKEN` |
| `PATCH /api/v1/classes/:id` | `class.update` | `{ version, name?, ageMin?, ageMax?, headcount?, sortOrder? }` | `Class` |
| `DELETE /api/v1/classes/:id?version=` | `class.delete` | — | `{}`（消した印。書類からの参照は残る） |
| `PUT /api/v1/classes/:id/staff` | `class.staff.set` | `{ version, userIds: string[] }`（並び順どおりに入れかえる） | `Class`。400 `CLASS_NOT_IN_NURSERY` |
| `POST /api/v1/classes/rollover` | `class.rollover` | `{ nurseryId, fromFiscalYear, toFiscalYear }`（`to = from + 1`） | `{ created: number, skipped: number }` |

`Class = { id, nurseryId, fiscalYear, name, ageMin, ageMax, headcount, sortOrder, version, staff: { userId, name }[], mine: boolean }`（`staff` は利用中の人だけ・`class_staff.sort_order` の順。`mine`＝見ている人が担当に入っている）。

- 年齢は 0〜5 の数。混合のクラスは `ageMin < ageMax`。どちらも入れるか、どちらも入れないか。数でない値は 400（黙って 0 にしない）。
- 「前の年度から写す」は、クラスの名前・年齢・並び順を写す。人数と担当は写さない。同じ年度に同じ名前がもうあれば、その行は写さず `skipped` に数える（2 回押しても増えない）。
- クラス・担当者は**書類の日付の年度**から引く（`lib/fiscal.ts` の `fiscalYearOf(date)`：`month >= 4 ? year : year - 1`）。テストは 3/31 と 4/1 を必ず入れる。

**職員**

| メソッド・パス | だれ | 送るもの | 返すもの |
|---|---|---|---|
| `GET /api/v1/users?nurseryId=&role=&status=&q=&limit=&cursor=` | `user.list` | `q` は氏名・ログインID の部分一致 | `User[]`＋`meta.nextCursor` |
| `GET /api/v1/users/:id` | `user.list` | — | `User` |
| `POST /api/v1/users` | `user.create` | `{ loginId, name, title?, role, nurseryId, classIds? }` | 201 `{ user: User, initialPassword: string }`（1 回だけ）。409 `LOGIN_ID_TAKEN` |
| `PATCH /api/v1/users/:id` | `user.update` | `{ version, name?, title?, role?, nurseryId?, classIds?, loginId? }` | `{ user: User, warnings: Warning[], revokedGrants: GrantKind[] }` |
| `POST /api/v1/users/:id/stop` | `user.stop` | `{ version }` | `{ user, warnings, revokedGrants }`。409 `LAST_OWNER` |
| `POST /api/v1/users/:id/resume` | `user.resume` | `{ version }` | `{ user }` |
| `POST /api/v1/users/:id/password-reset` | `user.password_reset` | `{}` | `{ initialPassword: string }`（1 回だけ）。その人のセッションを全部切る |

`User = { id, loginId, name, title, role, nurseryId, status, classIds, grants, passwordState: 'initial' | 'set', lastLoginAt, version, updatedAt }`
（`grants` は `hq` が見るときだけ入る。`classIds` は今年度の担当）。

- `status` は `PATCH` で受け取らない（P7）。`loginId` を直せるのは、その人がまだ 1 回もログインしていないあいだだけ（打ち間違いの直し）。それ以外は 400 `VALIDATION`。
- `classIds` を送ると、今年度の担当をその組に入れかえる（P4）。
- 作る・直す・止める・戻す・出し直すは、どれも `master/users.ts` の関数 1 つずつ。取り込み（30）も**同じ関数**を行ごとに呼ぶ（別の道を作らない。K12・T7）。

**付与**

| メソッド・パス | だれ | 送るもの | 返すもの |
|---|---|---|---|
| `GET /api/v1/grants?history=1` | `grant.list`（`history=1` は `owner`） | — | `Grant[]` |
| `POST /api/v1/grants` | `grant.add` | `{ userId, kind, currentPassword }` | 201 `Grant`（もう有効な行があれば、それを 200 で返す）。400 `PASSWORD_WRONG`／`GRANT_TARGET_INVALID` |
| `POST /api/v1/grants/:id/revoke` | `grant.revoke` | `{ currentPassword }` | `Grant`。409 `LAST_OWNER` |

`Grant = { id, kind, user: { id, name, title, loginId }, grantedBy: { name } | null, grantedAt, revokedAt, revokedBy: { name } | null, revokeReason }`（`grantedBy` が null は提供元の CLI）。

**監査**

| メソッド・パス | だれ | 送るもの | 返すもの |
|---|---|---|---|
| `GET /api/v1/audit?from=&to=&action=&actorUserId=&targetId=&limit=&cursor=` | `audit.list` | `from`・`to` は日付。`action` は前方一致（`user.` など） | `AuditEntry[]`＋`meta.nextCursor`（新しい順） |

`AuditEntry = { id, at, actor: { kind, userId, name, role }, action, targetType, targetId, nurseryId, detail }`。

**設定・アップロード・ジョブ・生きているか**

| メソッド・パス | だれ | 送るもの | 返すもの |
|---|---|---|---|
| `GET /api/v1/settings` | `settings.read` | — | `{ idleTimeoutMin, personalDeviceLogin, consultRetentionDays, unlockAll, aiMonthTokenLimit, aiUserDayTokenLimit, version }` |
| `PATCH /api/v1/settings` | `settings.update.basic`／`.privacy`（送った項目で決まる） | `{ version, idleTimeoutMin?, unlockAll?, consultRetentionDays?, personalDeviceLogin? }` | 同上。AI の上限は送れない（400） |
| `POST /api/v1/uploads?purpose=` | `upload.create` | 6.6 | 6.6 |
| `GET /api/v1/jobs/:id` | `job.read` | — | `{ id, kind, status, progress, result, errorCode, errorMessage }` |
| `GET /healthz` | 公開 | — | **DB を見ない**。プロセスが動いていて、止まりかけでなければ 200 `{ ok: true }`、止まりかけ（9.9）なら 503。ALB の確認用（DB が切りかわる 1〜2 分のあいだに、全部のタスクが入れかえられないように。50 2.5） |
| `GET /readyz` | 公開 | — | `{ ok, db }`。`select 1` を 2 秒で打ち切る。DB まで見たいとき（デプロイの確かめ・見はり）に使う |

**どのパスを、どの文書が決めるか**（1 つの入口は、1 つの文書だけが決める。ほかの文書は「形は ◯◯」と指すだけ）

| パスの頭 | 決める文書 | 中身 |
|---|---|---|
| `/api/v1/auth/` `/me` `/public/` `/nurseries` `/classes` `/users` `/grants` `/audit` `/settings` `/uploads` `/jobs/`・`/healthz` `/readyz` | **10（この章）** | ログイン・自分・基本データ・付与・監査・設定・アップロード・ジョブ |
| `/api/v1/consult/` | 20 の 12.2 | 自分の相談（一覧・作る・読む・発言を送る〈SSE〉・名前を変える・しまう） |
| `/api/v1/consult-audit/` | 20 の 8.1・12.3 | 相談履歴の閲覧（`consult_audit` だけ。読むだけ。5.3） |
| `/api/v1/materials` | 20 の 12.1 | 資料（登録・一覧・直す・入れかえ・消す・元のファイル・該当箇所） |
| `/api/v1/templates` | 30 の 3.11 | 書式（登録・欄を決める・ためし書き・公開・版・元のファイル） |
| `/api/v1/documents` | 30 の 6.10 | 書類（作る・保存・AI の下書き・印・確認・出力・プレビュー） |
| `/api/v1/imports` | 30 の 7.2・7.4・8.7 | 基本データの取り込み（読む → 下見 → 取り込む）・配る紙・ZIP の取り込み |
| `/api/v1/drive/` | 30 の 8.6 | 外部ドライブ（つなぐ・フォルダを選ぶ・取り込む・OAuth の戻り先） |
| `/api/v1/home` `/api/v1/home/` | 40 の 3.2・10.1・10.2 | ホーム・ようこそ・好み・ピン・入口のハブ |
| `/api/v1/unlocks` | 40 の 10.3 | 使うほど開く |
| `/api/v1/play/` | 40 の 10.4 | 開いたあそび・回数・こどもモード |
| `/api/v1/usage/` | 40 の 10.5 | 利用のようす |

画面のパス（`web/js/routes.js`）は **40 の 2.1 の表（R01〜R31）が決める**。F0 はその表のとおりに全部の行を書く。History API の形で、法人の中の画面は `/o/:code` の下（例 `/o/:code/consult`）。`/api/`・`/healthz`・`/readyz` と実在するファイル以外の `GET` は `index.html` を返す。

### 6.10 監査に残すもの（土台の分）

`audit/audit.ts` の `writeAudit(sql, auth, { action, targetType?, targetId?, nurseryId?, detail? })`。仕事と同じトランザクションで書く。

| action | いつ | detail |
|---|---|---|
| `auth.login` `auth.password_change` | ログインに成功・パスワードを変えた | `{ deviceKind }`／`{}` |
| `auth.lock` | 5 回目の失敗（利用者がいるとき。`actor_kind = 'system'`） | `{}` |
| `user.create` `user.update` | 職員を足す・直す | `{ fields: ["name","role"], from?: "staff", to?: "chief" }`（項目名と、役割・園のような決まった値だけ） |
| `user.stop` `user.resume` `user.password_reset` | | `{}` |
| `nursery.create` `nursery.update` `nursery.delete` `class.create` `class.update` `class.delete` | | `{ fields: […] }` |
| `class.staff_set` `class.rollover` | | `{ count }`／`{ created, skipped, toFiscalYear }` |
| `grant.add` `grant.revoke` | 自動で外れたときも（`{ reason }` つき） | `{ grant, userName }` |
| `settings.update` | | `{ fields: […] }` |
| `consult_audit.list` `consult_audit.open` | 5.3 | 5.3 |
| `operator.*` | CLI（4.9） | 命令ごと |

ほかの action は、それぞれの文書が決める：`material.*`・`consult.retention`（20 14.2）／`template.*`・`document.*`・`import.*`・`drive.*`（30 3.11・6.10・7.2・8.6）／`kid_mode.on`・`kid_mode.off`（40 10.8）。

`detail` に入れてよいのは、項目名・件数・決まった値（役割など）・氏名だけ。**入れないもの**：相談・書類・資料の文、題（本文から作るもの）、検索の言葉、コメント、パスワード。`detail` は 2,000 バイトまで（DB の CHECK）。
ログインの失敗は `login_attempts` にだけ残す（法人が分からないことがあるため）。

---

## 7. 画面の土台（F0 が作る分の約束）

デザイン（色・部品・なかま）と、画面に置くもの・言葉は 40（4〜6・9 章）が決める。ここでは、ほかの担当が使う JS の約束だけを決める。

```js
// web/js/core/api.js
api.get(path, { query, background, signal })    // background: true → X-Hoiku-Activity: 0。signal は AbortSignal（どの呼び出しも受ける）
api.post(path, body, { idempotencyKey })
api.patch(path, body)   api.put(path, body)   api.del(path, { query })
api.upload(file, purpose, { onProgress })       // 6.6 ①。→ { uploadId, name, sizeBytes, kind }
api.stream(path, body, { idempotencyKey, signal, onEvent })   // 6.8。onEvent({ event, data })
// 失敗は ApiError { status, code, message, detail, requestId } を投げる

// web/js/core/router.js
defineRoutes(table)     navigate(path, { replace })     currentRoute()
// 画面のファイルは export async function mount(el, { params, query, me, signal }) と、任意で unmount()
// signal：画面を移るときにルーターが止める。画面は通信に必ず渡す（前の画面の答えが、今の画面を書きかえない）
// routes.js の 1 行：{ path, load: () => import('./screens/…'), title, guard, frame: 'app' | 'bare' | 'kid', public?: true }
//   public の行（/play）では main.js が /me を呼ばず、api.js は 401 でログインへ送らない（40 9.1・9.2）

// web/js/core/session.js
session.me()            session.logout()        session.onChange(fn)
// web/js/core/store.js
store.user.get(key) / set(key, value) / remove(key)        // hoiku.u.<userId>.<key>
store.device.get(key) / set(key, value)                    // hoiku.device.<key>
```

- `api.js` がまとめて扱うもの：401（`SESSION_EXPIRED`・`UNAUTHENTICATED`・`ACCOUNT_STOPPED`）→ 4.5 の 3・4 を行ってログイン画面へ。403 `PASSWORD_CHANGE_REQUIRED` → パスワードを変える画面へ。423 `KID_MODE` → あそびば（`/o/:code/play`）へ。それ以外は呼んだ側へ投げる。
- 画面を移ったら、見出しにフォーカスを移し、ナビの今の場所に `aria-current="page"` を付け、`document.title` を変える。
- `routes.js` は F0 が全部の行を書く（40 2.1 の R01〜R31。まだ無い画面は「じゅんびちゅう」の仮の画面ファイルを置く）。`nav.js` は F0 が 40 2.2 の表のとおりに書き、S3 が引きつぐ。各担当は自分の画面ファイルの中身だけを書きかえる。
- `main.js` は、`assets/sprite.svg` を 1 回 `fetch` して文書に差しこむ（`ui/cast.js` の `loadSprite()`：`fetch` → `DOMParser`（`image/svg+xml`）→ `importNode`。外部 `<use>` は使わない。絵は飾り＝`aria-hidden`。失敗しても操作はできる。方針 10）。**`web/` では `innerHTML`・`insertAdjacentHTML` を使わない**（アイコン・なかまは `createElementNS` と `<use href="#…">` で作る）。`DOMParser` を使ってよいのは、この 1 か所だけ（`tests/static/web-dom.test.ts`。止めるものの一覧は 50 10.5）。
- **AI の文（相談の答え・AI の下書き・出典の引用）は `web/js/lib/ai-text.js` の `renderAiText()` だけで描く**（HTML を通さない決まった描き方。中身は 50 7.3）。20・30 の画面は、これ以外で AI の文を DOM に入れない。
- 対応の下限：iOS／iPadOS Safari 16.4 以上、Chrome／Edge 110 以上（方針 10）。画面幅の切れ目は 720px／1024px の 2 点（〜719 下タブ・720〜1023 下タブ＋広い配置・1024〜 横ナビ）。P0 はライトだけ（`color-scheme: light`）。細かい決まりは 40 6 章。

---

## 8. 設定（環境変数）

`server/src/config.ts` が読み、足りない・形が違うときは起動しない。起動のとき、名前と「入っている／いない」だけをログに出す（値は出さない）。

| 名前 | 必ず | 既定 | 中身 |
|---|---|---|---|
| `NODE_ENV` | | `development` | `production` のとき、`COOKIE_SECURE=true`・`AI_PROVIDER≠fake`・DB が PostgreSQL（`pglite://` でない）ことを確かめる。さらに、**テストと開発だけの設定**（`OPENAI_BASE_URL`・`GEMINI_BASE_URL`・`GOOGLE_*_BASE_URL`・`MS_*_BASE_URL`・`DRIVE_FAKE`・`DEMO_PASSWORD`）が入っていたら起動しない（相手先を環境変数ですりかえられないように） |
| `PORT` | | `8080`（`npm run dev` は 8787） | 待ち受けるポート |
| `APP_ORIGIN` | ○ | | 画面の元（例 `https://app.example.jp`）。4.6 の確認に使う |
| `DATABASE_URL` | どちらか | | `postgres://hoiku_login:…@host:5432/hoiku`／`pglite://./.data/pglite`／`pglite://memory` |
| `DB_HOST`・`DB_PORT`・`DB_NAME`・`DB_USER`・`DB_PASSWORD` | どちらか | —・`5432`・`hoiku`・`hoiku_login`・— | `DATABASE_URL` が無いとき、ここから組む（AWS はこちら。RDS の秘密は項目がばらばら。パスワードは URL に入れず `pg` の設定の項目で渡す。50 4.4） |
| `DATABASE_ADMIN_URL` | CLI の `db:*`・`org:purge` だけ | | 表の持ち主でつなぐ URL。アプリのコンテナには渡さない |
| `DB_ADMIN_USER`・`DB_ADMIN_PASSWORD` | 同じ | | `DATABASE_ADMIN_URL` が無いとき、これと `DB_HOST`・`DB_PORT`・`DB_NAME` から組む（運営用のタスクだけに渡す） |
| `APP_DB_PASSWORD` | `db:bootstrap` だけ | | `hoiku_login` に付けるパスワード |
| `DB_POOL_MAX` | | `10` | 接続の数 |
| `DB_SSL` | | 本番 `true` | `true` は「証明書を確かめてつなぐ」（`ssl: { rejectUnauthorized: true }`。追加の CA は `NODE_EXTRA_CA_CERTS`） |
| `FILE_STORE` | | `local` | `local`／`s3` |
| `FILE_LOCAL_DIR` | | `./.data/files` | |
| `S3_BUCKET`・`S3_PREFIX`・`AWS_REGION` | `s3` のとき | —・`''`・`ap-northeast-1` | |
| `COOKIE_SECURE` | | 本番 `true` | |
| `TRUST_PROXY_HOPS` | | `1` | `X-Forwarded-For` の右から何番目を信じるか |
| `DATA_KEY` | 外部ドライブを使うとき | | base64 の 32 バイト（詰めもの `=` なしの 43 文字も受ける。読んで 32 バイトになればよい）。外部ドライブのトークンの暗号化（AES-256-GCM） |
| `AI_PROVIDER` | | `fake` | `openai`／`gemini`／`fake` |
| `OPENAI_API_KEY`・`GEMINI_API_KEY` | 選んだ会社の分 | | Secrets Manager から |
| `AI_MODEL_CHAT`・`AI_MODEL_FAST`・`AI_MODEL_EMBED` | `fake` 以外 | | **モデル名はここだけ**。コードに書かない。モデルの一覧もコードに持たない（方針 10） |
| `AI_MODEL_CHAT_FALLBACK` | | | 任意。`AI_MODEL_CHAT` が `model`（使えない）で失敗したとき、`gateway.ts` が 1 回だけこのモデルで呼び直す（文字が流れる前だけ）。無ければ呼び直さない |
| `AI_EMBED_DIM` | | `1536` | DDL と同じでなければ起動しない |
| `OPENAI_BASE_URL`・`GEMINI_BASE_URL` | | 各社の既定 | テストで、きびしい HTTP のにせ物に向けるため（`production` では入れない） |
| `RAG_MIN_SIM` | | `fake` のとき `0.05`・ほかは `0.30` | 0〜1 の数。資料の検索の足切り（20 5.4。本物の埋め込みで合わせる値） |
| `WORKER_ENABLED`・`WORKER_CONCURRENCY` | | `true`・`2` | ジョブ（運営用のタスクは `false`） |
| `SHUTDOWN_GRACE_SEC` | | `100`（開発 `5`） | 止まるとき、流れている答えを待つ秒（9.9） |
| `GOOGLE_OAUTH_CLIENT_ID`・`GOOGLE_OAUTH_CLIENT_SECRET`・`MS_OAUTH_CLIENT_ID`・`MS_OAUTH_CLIENT_SECRET` | | | 入っている会社のコネクタだけが有効になる（30 8 章） |
| `GOOGLE_OAUTH_BASE_URL`・`GOOGLE_TOKEN_BASE_URL`・`GOOGLE_API_BASE_URL`・`MS_LOGIN_BASE_URL`・`MS_GRAPH_BASE_URL` | | 各社の本物 | テストで、HTTP のにせ物に向けるため（`production` では入れない。30 8.8） |
| `DRIVE_FAKE` | | | `1` で、にせのコネクタ（`drive/fake.ts`）を使う。開発用（`production` では入れない） |
| `LOG_LEVEL` | | `info` | `debug`／`info`／`warn`／`error` |
| `DEMO_PASSWORD` | | | `demo:seed` がデモの職員に付けるパスワード（無ければ作って 1 回表示） |

秘密の値（`DB_PASSWORD`・`DB_ADMIN_PASSWORD`・`APP_DB_PASSWORD`・`*_API_KEY`・`DATA_KEY`・`*_CLIENT_SECRET`）は、ECS のタスク定義の `secrets` で Secrets Manager から環境変数に入れる。モデル名は SSM パラメータから（50 2.9・4.4。どの環境で何を入れるかの表も 50 4.4）。アプリは Secrets Manager の SDK を使わない。`process.env` を読んでよいのは `config.ts` だけ（`tests/static/env.test.ts`）。

---

## 9. 横断のインターフェース

```ts
// server/src/deps.ts
export interface Deps {
  readonly config: Config;
  readonly db: Db;
  readonly files: FileStore;
  readonly ai: Ai;
  readonly jobs: JobQueue;
  readonly clock: Clock;
  readonly log: Logger;
  readonly drive: { get(provider: 'gdrive' | 'onedrive'): DriveConnector | null };   // 設定の無い会社は null。型は 30 8.3（drive/types.ts）
}
// server/src/modules.ts が呼ぶ、各モジュールの入口（<モジュール>/index.ts）
export interface AppModule {
  readonly name: string;
  routes?(app: RouteRegistrar, deps: Deps): void;       // defineRoute で API を足す
  jobs?(queue: JobQueue, deps: Deps): void;             // ジョブの処理を足す
  schedule?(): ScheduledJob[];                          // 定期のジョブ
}
```

### 9.1 Db

```ts
// server/src/db/types.ts
export interface QueryResult<T> { rows: T[]; rowCount: number }

export interface Sql {
  /** 値は必ず $1, $2 … で渡す。text は決まった文字列（組み立てない）。 */
  query<T = Record<string, unknown>>(text: string, params?: readonly unknown[]): Promise<QueryResult<T>>;
  /** ちょうど 1 行。0 行・2 行以上は例外。 */
  one<T = Record<string, unknown>>(text: string, params?: readonly unknown[]): Promise<T>;
  /** 0 行なら null。2 行以上は例外。 */
  maybe<T = Record<string, unknown>>(text: string, params?: readonly unknown[]): Promise<T | null>;
}

export type DbScope =
  | { kind: 'user'; orgId: string; userId: string; role: Role; nurseryId: string | null }
  | { kind: 'job'; orgId: string };          // jobs/worker.ts だけが作る（その法人の中で、人の制限なし）

export interface TxOptions { statementTimeoutMs?: number }   // 既定 15,000。ジョブは長くしてよい

export interface Db {
  /** hoiku_app として 1 トランザクション。RLS が効く。入れ子は例外。 */
  tx<T>(scope: DbScope, fn: (sql: Sql) => Promise<T>, opts?: TxOptions): Promise<T>;
  /** hoiku_system として 1 トランザクション。使ってよい場所は 2.1。 */
  system<T>(fn: (sql: Sql) => Promise<T>, opts?: TxOptions): Promise<T>;
  /** つないだロールのまま 1 トランザクション。マイグレーションだけ。 */
  admin<T>(fn: (sql: Sql) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export function scopeOf(auth: AuthContext): DbScope;          // auth/context.ts
```

- 受け取る型：`timestamptz` は `Date`、`date` は `'YYYY-MM-DD'` の文字列、`bigint` は `number`、`jsonb` は値、`bytea` は `Buffer`、`numeric` は使わない。（`pg` の既定のままだと `date` が「サーバーの時間帯の 0 時」の `Date` になって日付がずれる。確かめた。）
- `pg` のエラーは `code`（SQLSTATE）で見分ける：`23505` 一意、`23503` 外部キー、`23514` CHECK、`42501` 権限（RLS の WITH CHECK もこれ）。`http/middleware/error.ts` は、ハンドラが拾わなかった `42501` を 404 `NOT_FOUND`、そのほかの DB のエラーを 500 にする（`42501` が出るのはコードの間違いなので、ログには `error` で残す）。

### 9.2 FileStore

```ts
// server/src/files/types.ts
import type { Readable } from 'node:stream';

export interface FileStore {
  /** 流しながら保存し、大きさと SHA-256（16 進）を返す。maxBytes をこえたら途中でやめて AppError(PAYLOAD_TOO_LARGE)。 */
  put(key: string, body: Readable | Uint8Array, opts: { contentType: string; maxBytes: number }): Promise<{ sizeBytes: number; sha256: string }>;
  /** 無ければ FileMissingError。 */
  get(key: string): Promise<{ body: Readable; sizeBytes: number }>;
  /** 全部をメモリに読む。maxBytes をこえるなら読まずに例外。 */
  getBytes(key: string, maxBytes: number): Promise<Uint8Array>;
  /** 無くても成功。 */
  delete(key: string): Promise<void>;
}

// server/src/files/registry.ts（files の表。キーを作るのはここだけ）
export interface FileRow { id: string; purpose: FilePurpose; originalName: string; mime: string; sizeBytes: number; sha256: string; storageKey: string }
export type FilePurpose = 'upload' | 'material' | 'template' | 'document_output' | 'import';
export function newStorageKey(orgId: string, fileId: string, now: Date): string;      // 'o/<orgId>/<yyyy>/<fileId>'
export function adopt(sql: Sql, auth: AuthContext, uploadId: string, purpose: Exclude<FilePurpose, 'upload'>): Promise<FileRow>;
/** サーバーが作った・取ってきたバイト列を台帳に登録する（記入済みファイル・外部ドライブや ZIP から来たファイル）。
 *  先に FileStore へ put してから呼ぶ。id は newId()、storageKey は newStorageKey() で作ったもの。 */
export function newFile(sql: Sql, actor: { orgId: string; userId: string | null },
  f: { id: string; purpose: Exclude<FilePurpose, 'upload'>; originalName: string; mime: string;
       sizeBytes: number; sha256: string; storageKey: string }): Promise<FileRow>;
export function getFile(sql: Sql, fileId: string): Promise<FileRow | null>;
export function markDeleted(sql: Sql, fileId: string, now: Date): Promise<void>;       // 本体は files.cleanup ジョブが消す
```

- キーは `o/<法人の id>/<年>/<ファイルの id>`（`^[a-z0-9/-]+$`）。元のファイル名はキーに入れない（台帳だけが持つ）。
- `local`：`FILE_LOCAL_DIR/<キー>`。キーの形を確かめてからパスにする。`s3`：非公開のバケット（公開アクセスは全部ブロック。暗号化は S4）。
- 書きこみの順番：先に FileStore へ書き、うまくいったら DB の行を作る。DB が失敗したら本体は迷子になるが、`files.cleanup` が「台帳に無いキー」を消す（逆の順にすると、台帳にあるのに本体が無い行ができる）。

### 9.3 AI

```ts
// server/src/ai/types.ts
export type AiSlot = 'chat' | 'fast';                         // AI_MODEL_CHAT / AI_MODEL_FAST。機能はこの名前で選ぶ
export interface AiMessage { role: 'system' | 'user' | 'assistant'; content: string }
export interface AiUsage { tokensIn: number; tokensOut: number }          // out は「考える分」もふくむ
export interface AiCallOptions { signal?: AbortSignal; maxOutputTokens?: number; timeoutMs?: number }

export type ChatEvent =
  | { type: 'delta'; text: string }
  | { type: 'end'; finish: 'stop' | 'length'; usage: AiUsage; model: string };   // model は実際に答えたモデル名

/** JSON Schema のうち、各社の構造化出力がどちらも受け付ける範囲だけ。 */
export type JsonSchema =
  | { type: 'object'; properties: Record<string, JsonSchema>; required: string[]; additionalProperties: false }
  | { type: 'array'; items: JsonSchema }
  | { type: 'string'; enum?: string[] }
  | { type: 'integer' | 'number' | 'boolean' };

/** 会社ごとの実装。HTTP 1 回分。呼び直し・記録はしない。 */
export interface AiProvider {
  readonly name: 'openai' | 'gemini' | 'fake';
  chatStream(req: { slot: AiSlot; messages: AiMessage[] }, opts?: AiCallOptions): AsyncIterable<ChatEvent>;
  json(req: { slot: AiSlot; messages: AiMessage[]; schemaName: string; schema: JsonSchema }, opts?: AiCallOptions):
    Promise<{ value: unknown; usage: AiUsage; model: string }>;
  embed(req: { texts: string[]; purpose: 'document' | 'query' }, opts?: AiCallOptions):
    Promise<{ vectors: number[][]; usage: AiUsage; model: string }>;
}

export type AiErrorKind = 'key' | 'region' | 'model' | 'param' | 'safety' | 'too_long' | 'quota' | 'rate' | 'busy'
  | 'network' | 'timeout' | 'length' | 'empty' | 'parse' | 'other';
export class AiError extends Error { readonly kind: AiErrorKind; readonly retryAfterMs?: number }

/** 機能が使う入口（deps.ai）。上限・呼び直し・記録をここでまとめて行う。 */
export interface AiCaller {
  orgId: string; userId: string | null;       // userId が null は裏の処理（1 人の 1 日の上限には数えない）
  feature: string;                            // 'consult.answer' 'consult.query' 'doc.polish' 'material.embed' など
  ref?: { type: string; id: string };         // 関係する会話・書類・資料
}
export interface Ai {
  readonly available: boolean;                // 設定がそろっているか（fake はいつも true）
  readonly embedModel: string;                // 設定 AI_MODEL_EMBED の値（fake のときは 'fake'）。material_chunks.embed_model に入れる値と、検索の条件の値を同じ文字にする
  checkLimit(who: AiCaller): Promise<void>;   // こえていたら AppError(AI_LIMIT_USER_DAY / AI_LIMIT_ORG_MONTH)
  chatStream(who: AiCaller, req: { slot: AiSlot; messages: AiMessage[] }, opts?: AiCallOptions): AsyncIterable<ChatEvent>;
  json<T>(who: AiCaller, req: { slot: AiSlot; messages: AiMessage[]; schemaName: string; schema: JsonSchema;
          parse: (value: unknown) => T }, opts?: AiCallOptions): Promise<{ value: T }>;
  embed(who: AiCaller, req: { texts: string[]; purpose: 'document' | 'query' }, opts?: AiCallOptions): Promise<{ vectors: number[][] }>;
}
```

`ai/gateway.ts`（`Ai` の実装）が行うこと：

1. **トランザクションの外で呼ぶ**（中から呼ぶと 2.2 の入れ子の例外になる）。
2. 呼ぶ前に `checkLimit`：`usage_counters` の `ai.tokens` を読む。1 人の 1 日（日本時間）が `ai_user_day_token_limit` 以上、または法人の今月の合計が `ai_month_token_limit` 以上なら断る。埋め込み（`ai.embed_tokens`）は 1 人の上限には数えず、法人の月の合計には数える。少しのはみ出しは許す（厳密な取り合いはしない）。
3. 呼び直し（調査 `understand-ai.md` 1.6 から）：`rate`・`busy` は合計 3 回まで。待ちは相手の指定（`Retry-After` など）か 2 秒・4 秒、どちらも 20 秒まで。`network` は 1 秒待って 1 回だけ。`timeout`・`key`・`quota`・`safety`・`too_long` は呼び直さない。**文字が 1 つでも流れたあとは呼び直さない**。
4. 時間：1 回の HTTP は、相談（流れる形）が「最初の文字まで 30 秒・全体 120 秒」、JSON が 90 秒、埋め込みが 30 秒。呼び直しをふくめた全体は 150 秒。
5. `json` は、会社の構造化出力に頼ったうえで、返ってきた値を必ず `parse`（`lib/validate.ts` で書く）に通す。通らなければ 1 回だけ呼び直し、それでもだめなら `AI_PARSE`。
6. 終わったら（成功でも失敗でも）、短いトランザクションで `ai_usage` に 1 行と、`usage_counters` の `ai.tokens`（その日）への加算。**記録の失敗で本体を止めない**（ログに `error`）。記録するのは数と名前だけ（指示・入力・回答の文は入れない）。
7. `AiError` → `AppError`：`key`・`region`・`model`・`quota`・`param`・`other` → `AI_UNAVAILABLE`、`rate`・`busy` → `AI_BUSY`、`safety` → `AI_SAFETY`、`too_long` → `AI_TOO_LONG`、`timeout` → `AI_TIMEOUT`、`network` → `AI_NETWORK`、`length`・`empty`・`parse` → それぞれ。キーの文字はエラーの文・ログから消す。

`providers/fake.ts`（F0。キーなしで全部の画面とテストが動く）：

- 同じ入力には同じ答え。`json` は、スキーマどおりの決まった値（文字の欄には入力の文の一部）を返す。
- **答えの中身は、使うモジュールが登録する**：`system` の 1 行目が `[[hoiku:<名前>]]` のとき、`registerFakeResponder(name, fn)` で登録された関数が答えを作る（相談の答えの形を知っているのは S1、下書きの形を知っているのは S2。にせの答えも、それぞれのフォルダに置く。20 9.4・30 5.4）。登録が無ければ、上の決まった答え。
- `embed`：文を `lib/bigram.ts` で二文字の組に切り、組ごとのハッシュで 1536 次元の決まった場所に重みを足して長さを 1 にする（式は 20 9.4）。**似た文は近いベクトル**になるので、検索のテストが意味を持つ。
- テスト用：`fake.calls`（送られた中身の全部。`embed` の `texts` もふくむ。「見えないはずの文が AI に渡っていないか」の検査に使う）、`fake.script(name, …)`（次の答えを決める）、`fake.failNext({ kind: 'busy', afterDeltas? })`（失敗を起こす。途中で切れる・空の答えも）、`fake.hold()`／`fake.release()`（答えを止めておく・流す。同時のテスト用）。
- OpenAI・Gemini の実装と、HTTP のきびしいにせ物でのテストは S1（HTTP の形は 20）。

### 9.4 JobQueue

```ts
// server/src/jobs/types.ts
export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

export interface EnqueueInput {
  kind: string;                    // '<モジュール>.<仕事>' 例 'material.ingest'
  payload: { [k: string]: Json };  // ID と数だけ。本文を入れない
  dedupeKey?: string;              // 同じ法人・同じ kind・同じ key の、待ち・実行中のジョブは 1 つだけ
  runAfter?: Date;
  maxAttempts?: number;            // 既定 5
}
export interface JobRun {
  id: string; orgId: string; kind: string; payload: { [k: string]: Json };
  attempt: number;                 // 1 から
  createdBy: string | null;
}
export interface JobContext {
  deps: Deps;
  scope: DbScope;                  // { kind: 'job', orgId }。deps.db.tx(scope, …) で使う
  signal: AbortSignal;             // 時間切れ・終了のとき
  progress(p: { [k: string]: Json }): Promise<void>;     // jobs.progress を書きかえる（数だけ）
}
export type JobHandler = (job: JobRun, ctx: JobContext) => Promise<{ [k: string]: Json } | void>;
export interface HandlerOptions { timeoutMs?: number; concurrency?: number }   // 既定 300,000・1

export class JobError extends Error {           // retry = false：やり直しても同じ失敗になるもの
  readonly code: string; readonly retry: boolean;
  constructor(code: string, retry = false) { super(code); this.code = code; this.retry = retry; }   // 引数プロパティは使わない（1.2 の erasableSyntaxOnly）
}
export interface ScheduledJob { kind: string; everyMinutes: number; perOrg: boolean; payload?: { [k: string]: Json };
  offsetMinutes?: number }   // 区切りを UTC の 0:00 から何分ずらすか。everyMinutes = 1440 の既定は 960（＝日本時間の午前 1 時）

export interface JobQueue {
  /** 仕事の書きこみと同じトランザクションで入れる（sql を渡す）。 */
  enqueue(sql: Sql, auth: { orgId: string; userId: string | null }, job: EnqueueInput): Promise<{ id: string; deduped: boolean }>;
  register(kind: string, handler: JobHandler, opts?: HandlerOptions): void;
  start(): void;                   // WORKER_ENABLED のとき main.ts が呼ぶ
  stop(): Promise<void>;           // 新しく取らない。動いている分を 25 秒まで待つ。終わらないジョブは ctx.signal で止め、その行の lease_until を「いま」にして手放す（status は running のまま。回収が 1 分以内に queued に戻す）
  runUntilIdle(): Promise<void>;   // テスト用：待ちのジョブが無くなるまで、その場で順に動かす
}
```

決まり：

- **取る**（`jobs/worker.ts`。`db.system`。両方の DB で確かめた SQL）：

  ```sql
  update jobs set status = 'running', attempts = attempts + 1, locked_by = $1,
         started_at = coalesce(started_at, $2), lease_until = $2::timestamptz + interval '120 seconds'
   where id = (select id from jobs where status = 'queued' and run_after <= $2
                order by run_after, id for update skip locked limit 1)
  returning id, org_id, kind, payload, attempts, max_attempts, created_by
  ```

  待ちが無ければ 2 秒おいてまた見る。コンテナが 2 つあっても、同じ行は片方しか取れない。
- **動かす**：処理は `ctx.scope`（その法人の中）で DB を使う。法人をまたげない（RLS）。動いているあいだ 30 秒ごとに `lease_until` を延ばす。
- **終わり**：成功 → `done`（返した値を `result` に）。`JobError(code, false)` → すぐ `failed`。それ以外の例外 → `attempts < max_attempts` なら `queued` に戻し、`run_after = いま + 30 秒 × 4^(attempts−1)`（30 秒・2 分・8 分・30 分で頭打ち）＋ 0〜20% のゆらぎ。使い切ったら `failed`。`error_code` には `AppError`／`JobError` のコードか `JOB_FAILED`。例外の文は DB に入れない（ログへ。`pg` のエラーの文には値が入ることがあるので、ログにも `code` と `constraint` だけ）。
- **コンテナが落ちたとき**：`status = 'running'` で `lease_until` を過ぎた行を、1 分ごとに `queued` に戻す（回数を使い切っていれば `failed`）。
- **同じ仕事が 2 回動いても同じ結果**（少なくとも 1 回は動く、の作り）。処理は「いまの状態を読んで、足りない分だけ行う」形に書く。例：資料の取り込みは、その版のかたまりを消してから入れ直すのを 1 トランザクションで。
- **入れるときの重なりよけ**：`insert … on conflict (org_id, kind, dedupe_key) where dedupe_key is not null and status in ('queued','running') do nothing`。当たったら、いまあるジョブの ID を `deduped: true` で返す。
- **定期のジョブ**（`jobs/schedule.ts`）：1 分ごとに `tick(deps, now)`（外から呼べる関数。テストは時計を渡して呼ぶ）が、各モジュールの `schedule()` を見て、時間が来たものを利用中（`orgs.status = 'active'`）の法人ごとに入れる。
  - 入れる前に `pg_try_advisory_xact_lock(4841002)`（取れなければ、その回は何もしない＝コンテナが 2 つでも係は 1 つ）。
  - `dedupeKey` は `<kind>:<時間の区切り>`。入れるのは、同じ法人・同じ kind・同じ `dedupe_key` の行が**状態によらず**無いときだけ（`insert … select … where not exists (…)`。`jobs_dedupe` の索引は「待ち・実行中」しか見ないので、終わったあとにもう一度入るのを、これで止める）。
  - 区切りは `offsetMinutes` だけずらし、さらに法人ごとに `everyMinutes ÷ 48` 分までのゆらぎ（法人の ID から決まる。1 日 1 回なら 0〜29 分）を足す。SQL と区切りの計算は 50 9.2。
  - 土台が持つ定期のジョブ：`auth.cleanup`（切れたセッションを 30 日後に、`login_attempts` を 30 日後に消す。1 日 1 回）、`files.cleanup`（期限の切れたアップロード・消した印から 30 日のファイルの本体。1 日 1 回）、`ops.purge`（古い `ai_usage`・終わった `jobs`・日ごとの `usage_counters` を消す。1 日 1 回。`jobs/purge.ts`。何を何日で消すかは 50 9.3）。相談の保存期間の掃除（`consult.retention`）は S1（20 7.9）。定期の仕事の一覧は 50 9.1。
  - 5 分ごとに、10 分より古い `queued` の数をログに出す（`job.backlog`。9.6）。
- 画面は `GET /api/v1/jobs/:id` を 2 秒おきに見る（`background: true`）。`progress`・`result` の形はジョブごとに各設計が決める。
- PGlite では 1 つずつ動く（接続が 1 本）。`npm run dev` でも同じコードが動く。

### 9.5 Clock

```ts
// server/src/lib/clock.ts
export interface Clock { now(): Date }
export class SystemClock implements Clock { now(): Date { return new Date(); } }
export function jstDate(d: Date): string;                       // 日本時間の 'YYYY-MM-DD'（UTC+9 で計算。夏時間は無い）
export function jstParts(d: Date): { year: number; month: number; day: number; weekday: 0 | 1 | 2 | 3 | 4 | 5 | 6; hour: number; minute: number };
// server/src/lib/fiscal.ts
export function fiscalYearOf(date: string): number;             // 'YYYY-MM-DD' → 年度（month >= 4 ? year : year - 1）
// tests/helpers/fake-clock.ts
export class FakeClock implements Clock { constructor(start: string); now(): Date; set(iso: string): void; advance(ms: number): void }
```

- `new Date()`・`Date.now()` を直接呼んでよいのは `SystemClock` と、かかった時間をはかるところ（`performance.now()`）だけ（`tests/static/clock.test.ts` が検査）。
- サーバーの時間帯の設定には頼らない（日本時間は自分で計算する）。

### 9.6 Logger

```ts
// server/src/lib/logger.ts
export type LogValue = string | number | boolean | null;
/** 書いてよい項目はこの名前だけ（型で止める）。本文・題・検索の言葉・ファイル名を入れる項目は無い。 */
export interface LogFields {
  requestId?: string; orgId?: string; userId?: string; sessionId?: string;
  method?: string; route?: string; status?: number; ms?: number;
  action?: string; targetType?: string; targetId?: string;
  jobId?: string; jobKind?: string; attempt?: number;
  provider?: string; model?: string; feature?: string; aiErrorKind?: string; tokensIn?: number; tokensOut?: number;
  code?: string; sqlState?: string; constraint?: string; errorName?: string; stack?: string;
  count?: number; bytes?: number; kind?: string; reason?: string; name?: string;      // name は設定や部品の名前（人の名前ではない）
}
export interface Logger {
  debug(event: string, fields?: LogFields): void;
  info(event: string, fields?: LogFields): void;
  warn(event: string, fields?: LogFields): void;
  error(event: string, fields?: LogFields & { err?: unknown }): void;
  child(fields: LogFields): Logger;                 // requestId などを付けたまま使う
}
```

- 出す先は標準出力。1 行 1 つの JSON（`{ "t": "…", "level": "info", "event": "http.request", … }`）。CloudWatch がそのまま受ける。
- `event` は `'<場所>.<出来事>'` の決まった文字列（`http.request` `auth.login_failed` `job.failed` `ai.call` など）。文を組み立てない。
- `route` は `/api/v1/users/:id` の形（型紙のほう）。本当のパスの中の値・クエリ（`?q=…`）は書かない。
- `err` を渡したとき、書くのは `errorName`・`code`・`sqlState`・`constraint` と、`stack` の「ファイル名:行」だけ。**例外の文（`message`）は `AppError` のときだけ**書く（`pg` の文には「Key (login_id)=(…)」のように値が入る）。
- `console.log` などを直接使わない（`tests/static/logging.test.ts` が検査）。
- リクエストごとに 1 行（`http.request`：`requestId` `method` `route` `status` `ms` `orgId` `userId`）。
- **アラームが読む出来事**（名前と項目を変えない。50 2.10 のメトリクスフィルターがこの名前に頼る）：`job.backlog`（5 分ごと。`count`＝10 分より古い `queued` の数。0 でも出す）／`ai.call`（AI の呼び出し 1 回ごと。`provider` `model` `feature` `tokensIn` `tokensOut` `ms`、失敗のとき `aiErrorKind`）／`job.failed`（`jobKind` `code` `attempt`）／DB のエラーには `sqlState`／`level` は `"debug"` `"info"` `"warn"` `"error"` の小文字。

### 9.7 ルートの宣言（`http/route.ts`）

```ts
export interface RouteSpec<B> {
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  path: string;                                 // '/api/v1/users/:id'
  auth?: 'user' | 'public';                     // 既定 'user'
  action?: Action;                              // auth: 'user' のとき必ず。相手なしの判定に使う（5.5）
  ids?: Record<string, IdKind>;                 // パスの中の ID が何の ID か。例 { id: 'user' }
  body?: Validator<B>;                          // 無ければ本文なし。知らないキーは 400
  tx?: 'request' | 'manual';                    // 既定 'request'
  idempotent?: boolean;                         // true なら Idempotency-Key が必ず要る
  allowWhenMustChangePassword?: boolean;        // 既定 false
}
export type IdKind = 'nursery' | 'class' | 'user' | 'grant' | 'job' | 'conversation' | 'message' | 'material'
  | 'template' | 'document' | 'drive_connection' | 'import_run';

export interface RouteArgs<B> {
  c: Context; deps: Deps; auth: AuthContext;    // auth: 'public' のときは null
  params: Record<string, string>;               // UUID の形でなければ、ハンドラの前に 404
  query: URLSearchParams; body: B;
  sql: Sql;                                     // tx: 'request' のとき。'manual' のときは無い（deps.db.tx を自分で呼ぶ）
  idempotencyKey: string | null;
}
export function defineRoute<B>(app: RouteRegistrar, spec: RouteSpec<B>, handler: (a: RouteArgs<B>) => Promise<Response>): void;
```

- `defineRoute` は宣言を `app.specs` にためる。**総当たりのテスト（`tests/api/core/access-sweep.test.ts`）がこれを読み**、全部の API × 「別法人の人・同じ法人の別の園の人・同じ園の別の保育士」で、`ids` に合わせた「見えないはずの ID」を当てる。答えが、でたらめな ID のときと**完全に同じ**（状態・本文）であること、応答と `fake.calls` に目印の文字が無いことを確かめる（T1・T2）。各担当が API を足すと、自動でこの検査に入る。
- パスの ID が UUID の形でなければ 404（400 ではない。ない ID と同じに見せる）。
- `hono` のルートを直接 `app.get(…)` で足さない（`tests/static/routes.test.ts` が検査。例外は `static.ts` と `/healthz`・`/readyz`）。

### 9.8 担当どうしが呼び合う関数（形はここだけに書く）

相手の `index.ts` が出している関数だけを使う。**形（引数・返すもの）はこの節が正**で、20・30・40 は中身（どう作るか）だけを書く。F0 は、S1〜S3 の分の**仮の実装**（下の「仮」）を各 `index.ts` に置き、各担当が中身に入れかえる。

```ts
// ───────── F0 が出す ─────────
// master/index.ts
export interface ClassContext {
  classId: string; nurseryId: string; nurseryName: string; fiscalYear: number;
  name: string; ageMin: number | null; ageMax: number | null;
  ageLabel: string;                       // '3歳児'・'1〜2歳児'。年齢が入っていなければ ''
  headcount: number | null;
  staff: { userId: string; name: string }[];   // 利用中の人だけ。class_staff の並び順
  staffCount: number;                     // staff.length
}
/** RLS の中で読む。自分の園のクラスなら担当でなくても返す。範囲の外・消されたクラスは null（エラーにしない）。 */
export function getClassContext(sql: Sql, classId: string): Promise<ClassContext | null>;
export function masterCounts(sql: Sql, scope: MasterScope, fiscalYear: number): Promise<{
  nurseries: number; classes: number; classesWithoutStaff: number; activeUsers: number; neverLoggedIn: number }>;
/** 画面の API と取り込み（S2）が同じ関数を呼ぶ（保存の道は 1 つ）。権限・検査・監査は中で行う。 */
export function saveNursery(sql: Sql, auth: AuthContext, input: NurseryInput): Promise<{ id: string; created: boolean }>;
export function saveClass(sql: Sql, auth: AuthContext, input: ClassInput): Promise<{ id: string; created: boolean }>;
export function saveUser(sql: Sql, auth: AuthContext, input: UserInput,
  opts: { credential?: PreparedCredential }): Promise<{ id: string; created: boolean; initialExpiresAt: string | null }>;
// auth/password.ts（トランザクションの外で呼ぶ。4.2）
export function prepareInitialPassword(): Promise<PreparedCredential>;   // { plain, hash, expiresAt }
export function prepareDryRunCredential(): PreparedCredential;           // 下見用（ハッシュを作らない。保存に使うと例外）
// counters/counters.ts
export function bump(sql: Sql, auth: AuthContext, metric: string): Promise<void>;   // 合計の行（day='1970-01-01'）と、きょう（日本時間）の行を +1。失敗しても呼んだ側の仕事を止めない（中で握って warn を出す）
export function read(sql: Sql, auth: AuthContext, metrics: string[]): Promise<Record<string, number>>;   // 本人の合計。無い名前は 0
export function readToday(sql: Sql, auth: AuthContext, metric: string): Promise<number>;
// files/registry.ts：newFile()・adopt()（9.2）／http/download.ts：sendFile()・sendBytes()（6.6）／lib/zip.ts：unzipSafe()・listZip()・unzipOne()・zipBytes()（6.6）
// lib/bigram.ts：indexTokens()・queryTokens()・toTsQuery()（切り方は 20 4.6。中身は S1 が書いて F0 が置く。fake.ts と materials/ が同じものを使う）
// policy/index.ts：can()・assertCan()・masterScope()・homeKind()・assignableRoles()・uiCan()（5.5）

// ───────── S1 が出す ─────────
// materials/index.ts
export interface RegisterMaterialInput {
  fileId: string;                              // files の行（purpose='material'）。呼ぶ側が FileStore に put → newFile() で登録してから渡す
  title: string; category?: MaterialCategory;  // 既定 'other'
  fiscalYear: number | null;
  scope: 'org' | 'nursery'; nurseryId: string | null; audience: Audience;
  source: 'zip' | 'gdrive' | 'onedrive';
  externalRef?: string; driveConnectionId?: string;
}
export interface RegisterMaterialResult { materialId: string; versionId: string; jobId: string | null; outcome: 'created' | 'replaced' | 'unchanged' }
/** 資料を 1 つ登録して取り込みのジョブ（material.ingest）を入れる。呼ぶ側のトランザクション（sql）の中で動く。
 *  ジョブからも呼ぶので、受け取るのは AuthContext ではなく actor。権限（material.manage と範囲）は、
 *  このジョブを入れた API が確かめ済みであること（関数の中では範囲と対象の形の検査だけをする）。
 *  ・(driveConnectionId, externalRef) が同じ「消していない資料」があれば、ファイルの SHA-256 が違うときだけ新しい版（replaced）。同じなら unchanged（題・範囲は変えない）
 *  ・source='zip' で同じ externalRef がもうあれば unchanged（ジョブのやり直しで 2 つにならない）
 *  ・それ以外は created。数える（material.registered）のは created のときだけ */
export function registerMaterialFromFile(sql: Sql, actor: { orgId: string; userId: string | null },
  input: RegisterMaterialInput): Promise<RegisterMaterialResult>;                                   // 仮：例外 'NOT_READY'
export function searchMaterials(sql: Sql, a: SearchArgs): Promise<SearchResult>;                     // 20 5 章。使うのは consult/ だけ（書類の下書きは資料を引かない。30 5 章）
export function materialCounts(sql: Sql, auth: AuthContext): Promise<{ ready: number; unreadable: number }>;   // 仮：{0,0}。本人に見える資料の数
// consult/index.ts
export function recentConversations(sql: Sql, auth: AuthContext, limit: number):
  Promise<{ id: string; title: string; lastMessageAt: Date }[]>;          // 仮：[]。本人の、しまっていない、発言のある会話を新しい順
export function conversationRefs(sql: Sql, auth: AuthContext, ids: string[]):
  Promise<{ id: string; title: string }[]>;                               // 仮：[]。本人の、しまっていない会話だけ（見えない ID は答えに入れない）

// ───────── S2 が出す ─────────
// documents/index.ts
export function recentDocuments(sql: Sql, auth: AuthContext, limit: number):
  Promise<{ id: string; title: string; status: DocumentStatus; at: string }[]>;   // 仮：[]。自分が作った・消していない・updated_at の新しい順
export function reviewWaitingCount(sql: Sql, auth: AuthContext): Promise<number>;  // 仮：0。一覧の scope=review と同じ条件の数（保育士は 0）
// templates/index.ts
export function templateRefs(sql: Sql, auth: AuthContext, ids: string[]):
  Promise<{ id: string; name: string; format: 'xlsx' | 'docx' }[]>;        // 仮：[]。公開中で、本人に見える書式だけ
export function templateCounts(sql: Sql, auth: AuthContext): Promise<{ published: number; draft: number }>;   // 仮：{0,0}
export function installStarter(sql: Sql, orgId: string): Promise<void>;    // 仮：何もしない。法人に見本の書式が無ければ入れる（30 3.10）。org:create と seed が呼ぶ
// drive/index.ts
export function driveStatus(sql: Sql, auth: AuthContext): Promise<{ configured: boolean; connections: number }>;   // 仮：{false,0}

// ───────── S3 が出す（画面の部品。web/js/screens/home/extras.js）─────────
// export function pinToggle(kind: 'template' | 'conversation', id: string): HTMLElement | null
//   （3 つめの引数に { label?: boolean } を受ける。40 7.5）その人にピンが開いていれば「ピンでとめる／はずす」のボタンを返す。開いていなければ null（S1・S2 は null なら何も置かない）。
//   F0 は、いつも null を返す仮のファイルを置く。
```

- 画面どうしの約束（URL）：`/o/:code/consult/new?starter=play`（相談の入力欄に、あそびの相談の文を入れておく。文は 40 3.3）、`/o/:code/docs/new?templateId=<id>`（その書式が選ばれた状態から始める。見えない ID なら、ふつうの書式選びにもどる）。
- 数える名前（`usage_counters.metric`）と、だれがいつ `bump()` を呼ぶか：

  | metric | 呼ぶ担当・とき |
  |---|---|
  | `consult.turns` | S1：相談の答えが `complete` で保存できたとき |
  | `material.registered` | S1：資料が新しく登録されたとき（画面・ZIP・外部ドライブ。`created` だけ） |
  | `doc.created` | S2：書類を新しく作ったとき |
  | `doc.drafted` | S2：AI の下書きが 1 回入ったとき |
  | `doc.output` | S2：記入済みファイルを出力したとき |
  | `template.published` | S2：書式を公開したとき |
  | `import.committed` | S2：基本データ・ZIP の取り込みを確定したとき |
  | `home.days` | S3：その日（日本時間）はじめてホームを開いたとき |
  | `play.rounds` | S3：あそびを 1 回終えたとき（1 日の上限は 40 8 章） |
  | `ai.tokens`・`ai.embed_tokens` | F0：`gateway.ts`（法人の行。上限の判定用。`bump()` ではなく `ai/usage.ts` が足す） |

  S1・S2 は「使うほど開く」の条件を知らない（条件の表は 40 7.2 の 1 つだけ）。

### 9.9 止まり方（`server/src/shutdown.ts`）

```ts
export function installShutdown(deps: Deps, server: ServerType, opts: { graceSec: number }): void;   // main.ts が呼ぶ。SIGTERM・SIGINT
export function isDraining(): boolean;                                                               // /healthz・sse.ts・upload.ts が見る
```

1. `isDraining()` を true に（`/healthz` と `/readyz` が 503 になり、ALB が新しいリクエストを回さなくなる）。
2. `deps.jobs.stop()`（新しく取らない。動いている分は 25 秒まで。9.4）。
3. 新しい SSE とアップロードは 503 `BUSY`（`retryable: true`）。ふつうの API は答える。
4. 10 秒後に `server.close()`（新しい接続を受けない。ALB の登録解除の待ちは 50 2.5）。
5. 流れている答え（SSE）を `graceSec`（`SHUTDOWN_GRACE_SEC`）まで待つ。
6. 残った SSE に `error`（`BUSY`・`retryable: true`）を送り、相談は 20 7.6 の「止めた」と同じ形で途中までを保存する。
7. DB のプールを閉じて `exit 0`。2 回目の合図が来たら、すぐ `exit 1`。

テスト：`tests/api/core/shutdown.test.ts`（にせの時計で 1〜7 の順番、止まりかけの `/healthz` が 503、流れている SSE に `error` が届く）。

---

## 10. テストの土台（F0 が作る分）

```ts
// tests/helpers/app.ts
export interface TestApp {
  deps: Deps & { clock: FakeClock; ai: Ai & { fake: FakeAi } };
  demo: DemoIds;                                  // デモ法人の ID（下）
  as(who: DemoUserKey): TestClient;               // その人でログイン済みのクライアント（Cookie つき）
  anon: TestClient;
  runJobs(): Promise<void>;                       // deps.jobs.runUntilIdle()
  close(): Promise<void>;
}
export function makeTestApp(opts?: { seed?: 'demo' | 'empty' }): Promise<TestApp>;
// tests/helpers/client.ts
export interface TestClient {
  get(path: string): Promise<TestResponse>;
  post(path: string, body?: unknown, headers?: Record<string, string>): Promise<TestResponse>;
  patch(path: string, body: unknown): Promise<TestResponse>;
  put(path: string, body: unknown): Promise<TestResponse>;
  del(path: string): Promise<TestResponse>;
  upload(purpose: string, name: string, bytes: Uint8Array): Promise<TestResponse>;
  stream(path: string, body: unknown, headers?: Record<string, string>): Promise<{ status: number; events: { event: string; data: unknown }[] }>;
}
export interface TestResponse { status: number; json: any; headers: Headers }
```

- `makeTestApp` は、`TEST_DB` に合わせた新しい DB・`FakeClock`（`2026-06-10T01:00:00Z`）・にせの AI・一時フォルダの FileStore・止めたままのジョブ（`runJobs()` で動かす）でアプリを組む。HTTP サーバーは立てず、`app.request()` を使う（SSE も読める）。
- **デモ法人**（`tools/demo/seed.ts`。テストと `npm run dev` で同じもの）。全部架空。

  | キー | 人 | 役割・所属 | 付与・担当 |
  |---|---|---|---|
  | `rijicho` | 森 みどり | 本部 | `owner`・`consult_audit` |
  | `honbu` | 川口 あおい | 本部 | なし |
  | `encho1` | 小川 さくら | 園長・みほん第一保育園 | |
  | `shunin1` | 中島 ゆり | 主任・みほん第一保育園 | りす組 |
  | `hana` | 山田 はな | 保育士・みほん第一保育園 | うさぎ組 |
  | `sora` | 佐藤 そら | 保育士・みほん第一保育園 | ぱんだ組 |
  | `miyu` | 石田 みゆ | 保育士・みほん第一保育園 | 担当なし |
  | `encho2` | 大野 かえで | 園長・みほん第二保育園 | |
  | `tsubasa` | 林 つばさ | 保育士・みほん第二保育園 | もも組 |
  | `encho3` | 青山 ひかり | 園長・みほん第三保育園（主任のいない園） | |
  | `yoso` | 海野 なぎさ | 保育士・**別の法人**「べつの法人（デモ）」 | |

  法人コード `demo`「みほん福祉会（デモ）」（方針 10）。園は「みほん第一保育園」「みほん第二保育園」「みほん第三保育園」。クラスは今年度と前の年度の 2 年分（第一：ひよこ 0／りす 1／うさぎ 2／ぱんだ 3／きりん 4／ぞう 5、第二：もも 3／すみれ 4、第三：ほし 1〜2）。人の名前はすべて架空。初期のパスワードは `DEMO_PASSWORD`（無ければ起動のたびに作って端末に 1 回出す）。資料・書式・書類の種は S1・S2 が `seed-materials.ts`・`seed-templates.ts` に、ピンやあそびの種は S3 が `seed-extras.ts` に足す。
- `tests/helpers/oracle.ts`：人 × もの（相談・資料・書類・基本データ）の**見える・見えないの正解表**を 1 つ持つ（T19）。API のテスト・SQL のテスト・E2E が同じ表を使う。各担当は自分のものの行を足す。
- `tests/static/`（置いてはいけないものの検査。`npm test` でいつも動く）：モデル名らしい文字列がコード・設計・CDK に無い／`db.system` を使ってよい場所だけ（2.1）／SQL を組み立てていない／`console.` を使っていない／`new Date()` を直接使っていない／`process.env` は `config.ts` だけ／`app.get(` で直接ルートを足していない／`policy/` の外で `.role ===`・`grants.has(` を使っていない／`web/` にインラインの `<script>`・`onclick=`・13px 以下の文字が無い、`innerHTML` はスプライトの 1 か所だけ／`package.json` の版に `^`・`~` が無い／実在の名前・メールらしい文字が無い。**検査の一覧（ファイル名と、何を見るか）は 50 10.5 の表が正**で、F0 がその表の全部を作る。
- `tests/helpers/no-network.ts`：テストの間、外への通信（`fetch`・`net.connect` の、127.0.0.1 以外）を例外にする（`npm test` はキーなし・ネットなしで通る。方針 9）。`tests/helpers/must.ts`：「無いと納品できないテスト」に番号を付ける `must('T-07', '…', fn)` と、番号がそろっているかを見る `tests/static/must-tests.test.ts`（番号の表は 50 10.3）。
- 土台のもののテストで、50 が求めるもの（F0 が書く）：`tests/api/core/rls-tables.test.ts`（表を足した人が RLS・policy・`org_id` を忘れると落ちる）・`tests/api/core/log-scan.test.ts`（ひと通り動かしたあとのログに、本文・氏名・秘密らしい文字が無い）・`tests/pg/core/two-apps.pg.test.ts`（アプリ 2 つで同じ DB）・`jobs-two-workers.pg.test.ts`・`schedule-two.pg.test.ts`（定期の係が 2 つでも 1 回だけ入る）・`tests/api/core/shutdown.test.ts`（9.9）・`tests/e2e/security.e2e.ts`（ヘッダー・CSP・ログアウト後に前の人のものが残らない）。
- 統合のときに F0 の担当が足すもの：`tests/api/core/cross-stream.test.ts`（担当をまたぐ通し 6 個）・`tests/e2e/journey.e2e.ts`（3 つの役割の 1 日）。中身は 60-build-plan 7.1。
- E2E（`tests/e2e/run.ts`。`npm run e2e`）：`npm run dev` と同じ組み立てを空いているポートで立て、Playwright の Chromium で、幅 390（スマホ）・820（タブレット）・1440（PC）× `hana`・`encho1`・`rijicho`。スクリーンショットは `.data/e2e/shots/<幅>/<名前>.png`（名前の例 `home-hana`。一覧は 60-build-plan）（`helpers.ts` の `shot(page, name)`）。F0 が書くのは、ログイン → 初回のパスワード変更 → 役割ごとのホームが出る → ログアウトで前の人のものが残らない → 自動ログアウト、まで（`core.e2e.ts`）と `security.e2e.ts`。どの画面の絵が要るかは 60-build-plan。

---

## 11. 作業の分け方

### 11.1 F0（土台。1 人が最初に作る）

できあがりの条件：`npm run dev` でデモ法人にログインでき、3 つの役割のホーム（仮）が出て、`npm test` と `npm run test:pg` と `npm run e2e`（F0 の分）が通る。ここまでできたら S1〜S4 が同時に始められる。**作る順番・受け入れの確かめ・絵の一覧は `60-build-plan.md`**。

| まとまり | 作るもの |
|---|---|
| 骨組み | `package.json`・`tsconfig*.json`・`.env.example`・`server/src/main.ts` `app.ts` `modules.ts` `deps.ts` `config.ts`・`lib/` の全部 |
| DB | `server/migrations/` の 5 つ（`0001_core.sql` `0002_vector.sql` `0100_consult_materials.sql` `0200_forms.sql` `0300_home_play.sql`）を、**3 章の SQL のまま F0 が最初に置く**（総当たり・RLS のテスト・正解表が、最初から全部の表を見られるように）。そのあと `0100`・`0200`・`0300` は S1・S2・S3 が持ち、直すときは 3 章と同じ PR で直す（初回の納品までは、ファイルを直してよい＝開発の DB は作り直す。納品のあとは、新しい番号のファイルを足す）・`db/` の全部・起動のときの確かめ（2.5） |
| HTTP | `http/` の全部（`defineRoute`・ミドルウェア・SSE・アップロード・ダウンロード・静的ファイル） |
| ログイン | `auth/` の全部（4 章） |
| 権限 | `policy/` の全部（5 章の表の**全部の行**。20・30・40 の行もここで作る） |
| 基本データ・付与・監査・設定 | `master/` `grants/` `audit/` `settings/`（6.9 の API） |
| ファイル | `files/` の全部（`local`・`s3`・台帳・`/uploads`・`files.cleanup`） |
| AI | `ai/types.ts` `gateway.ts` `usage.ts` `errors.ts` `providers/fake.ts`（9.3）・`counters/` |
| ジョブ・止まり方 | `jobs/` の全部（9.4。`schedule.ts`・`purge.ts` もふくむ）・`auth.cleanup`・`shutdown.ts`（9.9） |
| 各モジュールの仮の入口 | `home/ consult/ materials/ templates/ documents/ imports/ drive/ unlocks/ play/ usage/` の `index.ts`（空の `AppModule` と、9.8 の「仮」の関数）。**これがあるので、各担当は `modules.ts` を触らない** |
| 画面の土台 | `web/index.html`・`css/`（`screens/` は `login.css` と、空のファイル 5 つ）・`assets/`（スプライト・フォントの指定）・`js/main.js` `routes.js` `nav.js`（40 2.2 の表のとおり。S3 が引きつぐ）・`js/core/`（`idle.js` `net.js` もふくむ）・`js/ui/`（`upload.js` もふくむ）・`js/lib/ai-text.js`・`js/screens/login.js` `password.js` `not-found.js`・各担当の画面の仮のファイル（`home/extras.js` の仮もふくむ） |
| CLI・デモ | `tools/cli.ts` `tools/cli/*`（4.9 の全部）・`tools/dev.ts`・`tools/demo/seed.ts`（＋空の `seed-materials.ts` `seed-templates.ts` `seed-extras.ts`） |
| テストの土台 | `tests/helpers/*`・`tests/static/*`（50 10.5 の全部）・`tests/fixtures/`・`tests/unit/core/*` `tests/unit/web/*`（`ai-text.js` など画面の部品）・`tests/api/core/*`（ログイン・ロック・セッション・基本データ・付与・監査・RLS・正解表・総当たり・止まり方・ログ）・`tests/pg/core/*`・`tests/e2e/run.ts` `helpers.ts` `core.e2e.ts` `security.e2e.ts`・`.github/workflows/ci.yml`（中身は 50 10.6） |

### 11.2 S1〜S4（同時に進める）

| 担当 | 中身 | 持つファイル（ここだけを書く） |
|---|---|---|
| **S1** 相談・資料・検索 | 相談（一覧・発言・SSE・しまう・保存期間）、相談履歴の閲覧、資料（登録・取り込み・文字の取り出し・かたまり・埋め込み・検索・出典）、本物の AI の実装、評価 | `server/src/consult/**` `server/src/materials/**` `server/src/ai/providers/openai.ts` `gemini.ts` `http.ts`／`server/migrations/0100_consult_materials.sql`（中身は 3.6）／`web/js/screens/consult/**` `web/js/screens/materials/**` `web/css/screens/consult.css`／`tools/demo/seed-materials.ts` `tools/demo/files/materials/**` `tools/eval/**`／`tests/unit/consult/**` `tests/unit/materials/**` `tests/unit/ai/**` `tests/api/consult/**` `tests/api/materials/**` `tests/pg/consult/**` `tests/e2e/consult.e2e.ts`／`docs/spec/20-*.md` |
| **S2** 書式・書類・取り込み・外部ドライブ | 書式（登録・欄の対応づけ）、書類（作る・保存・整える・照らす・確認・記入済みファイル）、OOXML の書きかえ、基本データの取り込み、ZIP・Google Drive・OneDrive | `server/src/templates/**` `documents/**` `ooxml/**` `imports/**` `drive/**`／`server/migrations/0200_forms.sql`（中身は 3.7）／`web/js/screens/docs/**` `templates/**` `import/**` `drive/**` `web/css/screens/docs.css`／`tools/demo/seed-templates.ts` `tools/demo/files/templates/**`／`tests/unit/forms/**` `tests/api/forms/**` `tests/pg/forms/**` `tests/e2e/docs.e2e.ts` `tests/e2e/import.e2e.ts`／`docs/spec/30-*.md` |
| **S3** ホーム・解放・あそび・本部と園長の画面 | 役割ごとのホーム、使うほど開く機能、あそびば・こどもモード・小さな仕掛け、基本データ・付与・監査・設定・利用のようすの**画面**（API は F0 のもの） | `server/src/home/**` `unlocks/**` `play/**` `usage/**`／`server/migrations/0300_home_play.sql`（中身は 3.8）／`web/js/nav.js`（F0 から引きつぐ）`web/js/screens/home/**` `admin/**` `play/**` `web/css/screens/home.css` `admin.css` `play.css`／`web/assets/img/play-*.svg`／`tools/demo/seed-extras.ts`／`tests/unit/home/**` `tests/api/home/**` `tests/e2e/home.e2e.ts` `admin.e2e.ts` `play.e2e.ts`／`docs/spec/40-*.md` |
| **S4** インフラ・運用・README | CDK（VPC・ALB・ECS・RDS・S3・Secrets Manager・CloudWatch）、Dockerfile、マイグレーションと CLI を動かす手順、README | `infra/**`（`infra/package.json`・`infra/test/**` もふくむ）／`Dockerfile` `.dockerignore`／`README.md`／`docs/spec/50-*.md`（サーバーの中のものは持たない。`.github/workflows/ci.yml` は F0） |

### 11.3 ぶつからないための決まり

1. **共有ファイルは F0 のもの**：`package.json`・`tsconfig*.json`・`server/src/` 直下・`lib/` `db/` `http/` `auth/` `policy/` `audit/` `master/` `grants/` `settings/` `files/` `jobs/` `counters/`・`ai/`（`providers/openai.ts` など S1 の 3 つを除く）・`server/migrations/00*.sql`・`web/index.html` `web/js/main.js` `routes.js` `core/` `ui/` `lib/`・`web/css/` 直下・`web/assets/`（`img/play-*.svg` は S3）・`tests/helpers/` `tests/static/` `tests/fixtures/`・`tools/cli*` `tools/dev.ts` `tools/demo/seed.ts`・`web/js/lib/`・`.github/`。直したいときは、F0 の担当に頼むか、小さな PR を F0 の担当に見てもらう。
2. **自分のものは自分のフォルダに足す**：エラーコード（`<モジュール>/errors.ts`）、ジョブ（`index.ts` の `jobs()`）、定期のジョブ（`schedule()`）、監査の action（文字列。`^[a-z_]+(\.[a-z_]+)+$`）、数える名前（`usage_counters.metric`。`consult.turns` `doc.created` など）、デモの種、正解表の行。
3. **権限の決まりを足さない**：5.2 の表に無い判定が要るときは、表に行を足す PR（`policy/` と、この文書）。モジュールの中に `if (auth.role === …)` を書かない（`tests/static/policy.test.ts` が、`policy/` の外で `.role ===`・`grants.has(` を使っていないことを検査する）。
4. **表は 3 章だけ**：スキーマの出どころは 3 章の 1 つ。表・列を足す・直すときは、3 章と自分の番号のマイグレーションを同じ PR で直す（F0 の担当が見る）。新しい表には、3.1 の決まり（`org_id`・複合の外部キー・`ENABLE`＋`FORCE`・`sys_all` と `hoiku_app` の policy・GRANT）を必ず付ける。`tests/api/core/rls-tables.test.ts` が、全部の表に `FORCE` と policy があること、`org_id` があることを検査する。
5. **担当どうしの頼りあい**は、相手の `index.ts` が出している関数だけ。形は 9.8（そこに無い呼び出しを足すときは、9.8 に行を足す PR）。
6. **AI の本物の実装（S1）ができるまで**、S2 は `fake` で進める。`Ai` の形（9.3）は変えない。
7. **API は 1 つの文書だけが決める**（6.9 の終わりの表「どのパスを、どの文書が決めるか」）。ほかの文書は、パスと節の番号で指すだけにして、形を書き写さない。エラーコードも、頭の文字（6.3）で持ち主が決まる。
8. **画面の言葉**は 15 章の用語集に合わせる。新しい言葉を足すときは、用語集に行を足す。

---

## 12. この文書のために確かめたこと

場所：`/tmp/claude-0/-home-user-testar/8fee5ed7-9c25-504d-a592-94b019ec12b1/scratchpad/aws/design/probe-core/`（`README.md` に動かし方）。

| # | 確かめたこと | 結果 |
|---|---|---|
| 1 | Node 22.23.5 が `.ts` をそのまま実行する（フラグなし・警告なし）。`tsc` 7.0.2 の `erasableSyntaxOnly`＋`allowImportingTsExtensions` で型が通る。`rewriteRelativeImportExtensions` で `dist/` にも出せる | ○ |
| 2 | PGlite 0.6.1 は PostgreSQL 19.0。pgvector は別パッケージ `@electric-sql/pglite-pgvector` 0.1.1。`@electric-sql/pglite/node-postgres` の `createPgConfig` で `pg.Pool` として使える（引数つきの問い合わせ・トランザクション・エラーの `code` がそのまま） | ○ |
| 3 | 3 章の DDL の全部（30 表・75 policy）を PGlite と PostgreSQL 16.15 に流し、2.7 のテスト（`test/full.test.ts` 10 件、`test/rls.test.ts` 18 件、`test/app.test.ts` 6 件）を両方で通した。PG16 で飛ばしたのはベクトルの 2 件だけ | ○ |
| 4 | 本物の PostgreSQL 16 を、スーパーユーザーでない持ち主＋`NOINHERIT` のログインロールで動かし、`SET LOCAL ROLE` なしでは何もできないこと、持ち主にも RLS が効くことを確かめた | ○ |
| 5 | Hono 4.13 ＋ `@hono/node-server` 2.1：Cookie のセッション、Origin と独自ヘッダー、ログアウト、SSE（本物のソケットで形を確かめた） | ○ |
| 6 | scrypt の時間（`N=2^15,p=1` 約 85 ms／`N=2^15,p=3` 約 225 ms／`N=2^16,p=2` 約 300 ms／`N=2^17,p=1` 約 310 ms）と、`maxmem` を渡さないとエラーになること | ○ |
| 7 | `pg` の既定では `date` が時間帯でずれること（`TZ=America/New_York` で `2026-04-01` が `…T04:00:00Z` の `Date` になった）と、型の読みかえで直ること。`bigint` は文字列で来ること | ○ |
| 8 | 列ごとの `GRANT SELECT (列…)` で、`password_hash` だけ読めなくできること（`select *` も断られる） | ○ |
| 9 | `new TextDecoder('shift_jis')` が Node 22 で動くこと。PGlite をフォルダに置くと、開き直してもデータとマイグレーションの記録が残ること | ○ |
| 10 | 入れ子のトランザクションは、PGlite（接続 1 本）では順番待ちのまま返らなくなること → `AsyncLocalStorage` で見つけて例外にする形にし、例外になることを確かめた | ○ |

確かめていないこと（人の手で確かめることの一覧は `60-build-plan.md`）：本物の RDS・S3・ALB、CDK、Playwright の Chromium がこの環境で動くか、pgvector 入りの PostgreSQL 16、各社の AI の HTTP。

参考にしたもの：

- Amazon RDS for PostgreSQL の pgvector：0.8.0 が PostgreSQL 16.5 以上で使える（AWS の発表）<https://aws.amazon.com/about-aws/whats-new/2024/11/amazon-rds-for-postgresql-pgvector-080>
- ALB の「通信のない時間」の上限は既定 60 秒（1〜4000 秒で変えられる）。HTTP/2 の PING では延びないので、SSE は本当のデータを送る必要がある <https://docs.aws.amazon.com/elasticloadbalancing/latest/application/edit-load-balancer-attributes.html>
- scrypt の引数：OWASP の Password Storage Cheat Sheet の値（`N=2^17, r=8, p=1` と、同じ強さの `N=2^16, p=2` など）。原文は開けず、それを引いている資料（Django のチケット #35428、Rust の `scrypt` クレートの説明）で確かめた <https://code.djangoproject.com/ticket/35428> <https://docs.rs/scrypt/latest/src/scrypt/params.rs.html>
- 試作の調査：`understand-access.md`（権限・基本データ・監査・テストの候補 T1〜T19）、`understand-forms.md`（保存のやり直し・確認の流れ）、`understand-ai.md`（エラーの分け方・呼び直し・利用記録）、`understand-design.md`（`web/` のファイル分け）。

---

## 13. P1（あとで）

**P1 の一覧はここ 1 つ**（20・30・40・50 の P1 もここに集めた）。名前だけ。設計しない。P0 のコード・表・API に、P1 のための用意（使わない列・切りかえの設定・空の画面）を入れない。

**ログイン・権限・基本データ**
- 共有の端末の「名前のタイル＋暗証番号」ログイン、端末の登録
- 本部の「担当する園」（エリアごとの本部）、不在のあいだの代理
- メール（SES）での知らせ（確認の頼み・差し戻し）、パスワードを自分で出し直す、2 段階の確かめ
- 監査の記録の書き出し（CSV）
- 職員の異動の専用の手続き（下見つき）、年度の切りかえの手続き（進級・卒園）、契約の終わりの日での自動の停止、園児の名簿
- API 全体の回数の制限（P0 はログイン・公開の API・AI の上限だけ）

**相談・資料（20）**
- スキャンの PDF・写真の文字の読み取り（OCR）、pptx、古い形式（.doc／.xls）
- PDF の表の列の見分け・2 段組みの読み順、docx のヘッダー・フッター・脚注・テキストボックスの中の文
- 近似のベクトル索引（HNSW）、検索の並べ直し（リランク）、問いを広げる検索
- 資料の古い版にもどす・消した資料をもどす・資料のダウンロードの記録
- 流れている途中の文を少しずつ保存する、切れても裏で答えを最後まで作る、ほかのタブ・端末から止める
- 答えへの「役に立った／ちがう」の印、「上限が近い」の知らせ
- 相談履歴の閲覧：言葉での検索・書き出し・「自分の相談がいつ見られたか」を本人に見せる
- 会話の本文の全文検索の索引、相談から書類の下書きへ送る
- 埋め込みのモデルを変えたときの、埋め込み直しの道具

**書式・書類・取り込み・外部ドライブ（30）**
- PDF での出力、正確な見た目のプレビュー（LibreOffice）
- `.xls` `.doc`、マクロつき・パスワードつきの用紙、図形・テキストボックス・ヘッダー／フッターの中の目印、画像の差しこみ、欄の中の太字
- 行が増える表（子どもごとの行）、1 冊に何日分も書きためる用紙、複数ページの個人別の記録
- 自動で入る欄を手で直す、書類の版の一覧と「前の版に戻す」、書類の複製、月案・週案などの見本の書式
- 書式の範囲をあとから変える、書式の複製
- 外部ドライブの定期の取り込み、差分 API、SharePoint のライブラリ、共有ドライブを選ぶ画面、Google Picker
- 取り込みの「元に戻す」

**ホーム・使うほど開く・あそび（40）**
- **よく使う言い回し**（相談・書類のメモに 1 タップで入れる）、**ホームの並べかえ**（統合のときに P0 から外した。要望 1〜6 のどれにも要らない）
- 見た目のテーマ（黒板・よぞら）、ダーク、季節の飾り、画面いっぱいのお祝い、開いたものの「シール帳」
- しずかモード・動きを減らすを人ごとに覚える、文字の大きさを人が選ぶ
- 人ごとの利用のようす、利用のようすの書き出し
- こどもモードを出るときの確かめを強くする（パスワード・園ごとの合言葉）、こどもモードの時間を別に決める
- おもちゃを足す（おえかき・かくれんぼ・パズル）、声チャリの道を季節で変える、あそびの記録を保育の記録に写す
- 電波なしで開く（サービスワーカー）、ホーム画面に置く（PWA）、画面のエラーをサーバーに集める
- ホームの入口を法人が決める、お知らせを本部から出す、日本語のほかの言葉

**インフラ・運用（50）**
- 大阪リージョンへのバックアップの写しと立ち上げ直し、法人ごとの時点を選んだ戻し
- 秘密の自動の入れかえ、`DATA_KEY` の入れかえの道具
- インターフェース型の VPC エンドポイント、出ていく通信の行き先の制限、読み取り専用の複製
- CloudWatch のダッシュボード、CSP の違反を集める口、「止まっています」の知らせの画面
- アップロードのウイルスの検査、第三者による脆弱性の診断
- staging を夜に止める自動化、提供元の人の権限（IAM）を CDK で作る、アカウントをまたぐ ECR
- 法人のデータの書き出し・消去の**画面**（P0 は提供元の CLI `org:export`・`org:purge` だけ）
- フォントを自分で配る、スプライトの `style` 属性をやめて CSP をさらにきびしく、Trusted Types
- イメージから使わない任意の部品を外して小さくする

---

## 14. 決まったこと（この文書の前の版の「未決」18 個）

どれも方針（`01-principles.md` 10 章）で決まり、この文書に入れた。**決めてもらうことは `60-build-plan.md` の終わりの一覧にまとめた**（20〜50 の「未決・気になる点」は、担当の気がかりの記録として残してある）。

| # | 前の未決 | 決まり | 入れた場所 |
|---|---|---|---|
| 1 | デモ法人の名前 | 「みほん福祉会（デモ）」、園は「みほん第一保育園」「みほん第二保育園」（3 つめは統合で「みほん第三保育園」と置いた） | 10 章 |
| 2 | PGlite（19）と本番（16）の差 | `npm run test:pg`（pgvector 入りの本物の 16）を必ず通す。CI にも入れる | 1.2・10 章・50 10.6 |
| 3 | RLS を法人より先まで使う | 使う（相談・資料・書類の読む範囲も RLS）。`policy.ts` との食い違いは正解表のテストで見つける | 3 章・5 章 |
| 4 | 保育士が見えるクラス | **自園のクラスを全部見られる・選べる**（直せない） | 5.2 の 8・P9 |
| 5 | 共有の端末と自分の端末 | 「この端末は自分だけが使う」を P0 に入れる（法人の設定で禁止できる） | 4.4 |
| 6 | `owner`・`consult_audit` は `hq` だけ | そのまま。付ける・外すときは `owner` のパスワードをもう一度 | 4.9・5.3 |
| 7 | 監査を見られるのは `owner` だけ | そのまま | 5.2 |
| 8 | 本部は書類を確認するか | **確認できる**（作らない・直さない）。自分の書類は確認できない（`DOC_SELF_REVIEW`） | 5.2 の 33・P8 |
| 9 | 相談の保存期間の既定 | 1095 日（3 年）。法人ごとに変えられる | 3 章・20 7.9 |
| 10 | AI の上限の既定 | 法人の月 1 億・1 人 1 日 30 万トークンで始め、提供元が CLI で変える（値の見直しは 60 の未決） | 9.3 |
| 11 | 埋め込みは 1536 次元 | 固定。モデルが出せることは人の手で確かめる | 3.4・60 |
| 12 | ビルドなしを本番でも | 使う（Node 22.18 以上） | 1.2 |
| 13 | マイグレーションは起動で流さない | 流さない（1 回だけのタスク。手順は 50 6 章） | 2.4 |
| 14 | ALB の「通信のない時間」 | 180 秒。SSE は 15 秒ごとに `ping` | 6.1・6.8 |
| 15 | RDS のマスターユーザーと RLS | どちらでも同じに動く作りのまま。`db:check` が本番で確かめる | 2.5・4.9 |
| 16 | `npm test` と E2E | `npm test`＝型＋静的＋単体＋API（ブラウザなし）、`npm run e2e`、`npm run check`＝全部 | 1.2 |
| 17 | 設計の番号 | 20＝相談・資料、30＝書式・書類・取り込み・外部ドライブ、40＝ホーム・解放・あそび、50＝インフラ、60＝作る順番 | 6.9・11 章 |
| 18 | セッションの鍵 | 要らない（乱数のトークンを DB と照らす）。秘密は DB のパスワード・AI のキー・`DATA_KEY`・OAuth の秘密 | 4.4・8 章 |

---

## 15. 用語集（画面の言葉と、中の名前）

**画面・README・エラーの文は、左の列の言葉だけを使う**（「使わない言葉」は書かない）。コード・表・API は右の列の名前を使う。言葉を足すときは、ここに行を足す。

| 画面の言葉 | 意味 | 中の名前 | 使わない言葉 |
|---|---|---|---|
| 法人／法人コード | 契約の単位（テナント）。ログイン画面で入れる短い文字 | `orgs`／`orgs.code`・`/o/:code` | テナント・組織 ID |
| 園 | 保育園・こども園 | `nurseries` | 施設・事業所 |
| クラス／担当 | 年度ごとの組／そのクラスを受け持つ職員 | `classes`／`class_staff` | 担任（書式の欄の名前としてだけ使う） |
| 職員 | このアプリに入る人の全部 | `users` | ユーザー・アカウント |
| 本部／園長／主任／保育士 | 役割（1 人に 1 つ） | `role`：`hq`／`director`／`chief`／`staff` | 管理者・一般 |
| 代表管理者 | 本部のうち、付与と監査を持つ人 | grant `owner` | オーナー・スーパーユーザー |
| 相談履歴の閲覧（権限の名前）／相談履歴の確認（画面の題） | 職員の相談を見る権限（本部だけが持てる）／その画面 | grant `consult_audit`、API `/consult-audit`、画面 R07・R08 | 監視・モニタリング |
| 基本データ | 園・クラス・職員 | `master/`、API `/nurseries` `/classes` `/users` | マスタ |
| ログイン ID／初期パスワード | 法人の中で 1 つの名前／最初だけ使う、期限つきのパスワード | `login_id`／`user_credentials.must_change`・`initial_expires_at` | 仮パスワード・ユーザー名 |
| 初期パスワードを出し直す | 新しい初期パスワードを作る（前のものは使えなくなる） | `POST /users/:id/password-reset`、CLI `user:reset-password` | リセット・再発行 |
| 利用を止める／利用を再開する | その職員がログインできなくする（消さない）／戻す | `users.status`：`stopped`／`active` | 無効化・削除・凍結 |
| この端末は自分だけが使う | 自動ログアウトまでを長くする選び | `sessions.device_kind = 'personal'`（選ばなければ `shared`） | ログインしたままにする |
| 相談／会話 | AI に聞くこと／そのひと続き | `consult/`、`conversations`・`messages` | チャット・スレッド |
| しまう／もどす | 一覧から外す（消さない）／一覧に戻す。相談と書類で同じ言葉 | `archived_at`（相談）・`deleted_at`（書類・資料・書式。30 日は戻せる） | アーカイブ・ごみ箱・削除（本当に消すときだけ「消す」） |
| 資料 | 法人が登録した規程・計画・マニュアルなど。相談の答えのもと | `materials`・`material_versions`・`material_chunks` | ナレッジ・ドキュメント・根拠資料 |
| 登録する | 資料・書式を入れる（1 つずつ） | `POST /materials`・`POST /templates` | アップロードする（操作の説明の中だけで使う） |
| 取り込む／まとめて入れる | 基本データの表・ZIP・外部ドライブから入れる | `imports/`・`drive/`、ジョブ `import.zip`・`drive.sync` | インポート・同期 |
| 範囲／対象 | どこのものか（法人共通・園）／だれに見せるか（全員・園長と主任まで・本部だけ） | `scope`：`org`／`nursery`、`audience`：`all`／`leaders`／`hq` | 公開範囲・アクセス権 |
| 取り込み中／使えます／読めませんでした | 資料の取り込みの進み | `materials.status`：`processing`／`ready`／`unreadable`（`failed` は「取り込めませんでした」） | 処理中・エラー |
| 【資料で確認できたこと】／【資料では確認できなかったこと】 | 相談の答えの 2 つの見出し（必ずこの文字） | `messages.answer_kind`（`fact`／`idea`）と、答えの `shape`（20 6.3） | 根拠あり・推測 |
| 出典 | 答えの文のもとになった資料の箇所（資料の題・版・見出し） | `message_citations` | 引用元・ソース |
| 書式 | 法人が使っている記入の形（Excel・Word）を登録したもの | `templates`・`template_versions`・`template_fields` | テンプレート・フォーマット・様式 |
| 用紙 | 書式のもとのファイル（.xlsx／.docx）そのもの | `template_versions.file_id` | 原本・ひな形 |
| 欄 | 書式の中の、文を入れる場所 | `template_fields`（`key`・`kind`） | フィールド・項目 |
| 下書き／公開中／公開をやめた（書式） | まだ職員に見えない／書類を作るのに使える／新しい書類には使えない | `templates.status`：`draft`／`published`／`archived` | 非公開・有効 |
| 書類 | 書式に文を入れて作る 1 件 | `documents` | 帳票・レコード・記録 |
| メモ | 書類を作るときに職員が打つ・話す短い文（AI の下書きの材料） | `documents.memo` | プロンプト・入力 |
| AI の下書き | メモから AI が作った欄の文 | `POST /documents/:id/draft`、metric `doc.drafted` | 生成・自動作成 |
| 要確認（の印） | AI の文のうち、メモから言えない所に付く印。残っていると、確認を頼めない・出力できない | `documents.checks`・`open_checks` | 警告・フラグ |
| 下書き／確認待ち／再確認待ち／確認済み／差し戻し | 書類の状態 | `documents.status`：`draft`／`submitted`／`recheck`／`approved`／`returned` | 申請中・承認・却下 |
| 確認を頼む／確認する／差し戻す | 書いた人が園長・主任（と本部）に見てもらう／よいとする／直しを頼む | `POST /documents/:id/submit`／`approve`／`return`、権限 `document.review` | 申請・承認・却下 |
| できあがり | 欄が埋まり、要確認の印が残っていない（状態ではなく、その場で数える） | 計算（30 6 章） | 完了 |
| 出力する | 記入済みの用紙（もとと同じ形式）を作って受け取る | `POST /documents/:id/output`、metric `doc.output` | エクスポート・印刷（印刷は端末の機能） |
| 別保存 | 同時に直してぶつかったとき、自分の分を別の書類として残す | `documents.conflict_of`・`conflict_reason`（6.5・30 6.3） | 競合コピー |
| 外部ドライブ／つなぐ／つながり | Google Drive・OneDrive／フォルダを読む許しをもらう／その 1 件 | `drive_connections`・`drive_items`、`provider`：`gdrive`／`onedrive` | クラウド・連携・同期先 |
| ホーム／入口 | ログインして最初の画面／そこに並ぶ大きなボタン | `/o/:code/`、`home/entries.ts` | ダッシュボード・メニュー |
| 利用のようす | 法人・園でどれだけ使われているかの数（人ごとには出さない） | `GET /usage/overview` | 分析・統計 |
| 操作の記録 | だれが何をしたかの記録（代表管理者だけ。設計の中では「監査の記録」と書く） | `audit_log`、`GET /audit`、画面 R25 | ログ・監査ログ |
| 権限の付与 | 代表管理者・相談履歴の閲覧を、本部の人に付ける・外す | `grants`、`/grants`、画面 R24 | ロール設定 |
| 使うほど開く／ひらく／ひらいたもの | 使った回数で少しずつ増える便利さ・かざり・あそび | `unlocks/catalog.ts`、表 `unlocks` | 解放・アンロック・実績 |
| ピンでとめる | よく使う書式・相談をホームに置く（3 つまで） | `user_pins` | お気に入り・ブックマーク |
| なかま | 画面に出る絵のキャラクター（ぴよ・ミミ・モコ・ホー・もじゃぽ） | `user_prefs.buddy`、`ui/cast.js` | マスコット・アバター |
| あそびば | 子どもと使うおもちゃの画面 | `/o/:code/play`、`play/` | ゲーム |
| こどもモード | あそびばだけに閉じる（仕事の画面・API に行けない） | `sessions.kid_mode`、423 `KID_MODE` | キッズロック |
| しずかモード | 音と大きな動きを止める（端末ごと） | `localStorage` の `hoiku.device.quiet` | ミュート |
| 自動ログアウト | 操作が無いまま時間がたつと出る（共有の端末は 15 分） | `sessions.last_seen_at` と 4.4 の時間、`core/idle.js` | タイムアウト |
