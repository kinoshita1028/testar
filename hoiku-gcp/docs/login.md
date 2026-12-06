# ログインとアカウント（B01・B02・B03・B06・C05・C08）

## 入り方は 4 つ

| 入り方 | だれが使う | そなえ |
|---|---|---|
| 法人コード＋ログインID＋パスワード | みんな。園の**共有アカウント**（主任用・職員用）は これ | なし |
| メールアドレス＋パスワード | メールを登録したアカウント（共有アカウントも可） | 本部・園長が「職員」の画面でメールを入れる |
| Google でログイン | メールを登録した**個人の**アカウント | 下の環境変数 |
| Microsoft でログイン | 同上 | 下の環境変数 |

- メールアドレスは、**全体で 1 つだけ**（ほかの法人が使っているメールは登録できない）。だから、法人コードなしで入れる。
- Google・Microsoft は、**登録済みのメールと一致したアカウントにだけ**入れる。アカウントを自動では作らない。共有アカウントには入れない。
- 招待メールは ない。本部（自園については園長）が、登録・止める・消す・パスワードの出し直しをする。

## Google・Microsoft の設定（提供元の作業）

環境変数は、ドライブ連携（`GOOGLE_CLIENT_ID` など）とは**分けた**（連携を入れただけで、戻り先を登録していないログインのボタンが出てしまわないように）。同じ OAuth クライアントを使うなら、同じ値を両方に入れる。

| 名前 | 内容 |
|---|---|
| `LOGIN_GOOGLE_CLIENT_ID` `LOGIN_GOOGLE_CLIENT_SECRET` | Google の OAuth クライアント。戻り先に `https://（公開の入口）/api/login/google/callback` を登録する |
| `LOGIN_MS_CLIENT_ID` `LOGIN_MS_CLIENT_SECRET` | Microsoft（Entra ID）のアプリ。戻り先は `https://（公開の入口）/api/login/microsoft/callback` |
| `LOGIN_MS_TENANT` | 省略可（既定 `common`）。1 つの組織だけにするなら、そのテナント ID |
| `APP_BASE_URL` | 公開の入口（連携と共通）。戻り先のアドレスを作るのに使う |

鍵がそろっていない方式は、ログイン画面にボタンが出ず、入口（`/api/login/…/start`）も 404 になる。

### Google Cloud での入れ方

- `LOGIN_GOOGLE_CLIENT_SECRET`・`LOGIN_MS_CLIENT_SECRET` は **Secret Manager**（`hoiku-login-google-client-secret`・`hoiku-login-ms-client-secret`）に入れ、Cloud Run が環境変数として差し込む。`LOGIN_GOOGLE_CLIENT_ID`・`LOGIN_MS_CLIENT_ID`・`LOGIN_MS_TENANT`・`OPERATOR_EMAILS`・`APP_BASE_URL` は、ふつうの環境変数。
  - gcloud：`PROJECT_ID=… infra/deploy.sh secrets` で値を入れ、`ENV_VARS='LOGIN_GOOGLE_CLIENT_ID=…|LOGIN_MS_CLIENT_ID=…' OPERATOR_EMAILS=… APP_BASE_URL=https://… infra/deploy.sh deploy`。
  - Terraform：`gcloud secrets versions add … --data-file=-` で値を入れ、`terraform.tfvars` の `secrets_enabled`・`env`・`operator_emails`・`app_base_url` に書いて `terraform apply`。
  - 使わない方式のシークレットは、値を入れず、差し込みもしない（AWS 版のように、空の文字を入れておく必要は ない）。
- **OAuth 同意画面は、Cloud Run を置くのと同じ Google Cloud プロジェクトのものを使える。** 同意画面はプロジェクトに 1 つで、ドライブ連携（`docs/connect.md`）・「Google でログイン」・運営者画面のログインが共通で使う。OAuth クライアントを 1 つにまとめるときは、「承認済みのリダイレクト URI」に次の 3 つを登録し、`GOOGLE_CLIENT_…` と `LOGIN_GOOGLE_CLIENT_…` に同じ値を入れる。
  - `https://（公開の入口）/api/login/google/callback`（Google でログイン）
  - `https://（公開の入口）/operator/api/login/callback`（運営者画面）
  - `https://（公開の入口）/api/connect/google/callback`（ドライブ連携・保存先）
- 「公開の入口」は、独自ドメインを使うなら そのドメイン、使わないなら Cloud Run の既定の URL（`https://…run.app`）。**独自ドメインに切りかえたら、戻り先も登録し直す**（両方を登録しておいてもよい）。
- Google Workspace の契約は要らない（個人の Google アカウントでも、Google Cloud のプロジェクトと OAuth クライアントは作れる）。ログインだけなら、求めるのは `openid email profile` だけで、Google の「アプリの確認」が要るスコープは使わない。

### しくみ（`server/oidc.ts`・`server/accounts.ts`）

- OpenID Connect の認可コード＋PKCE（S256）。`state` は 1 回きり・10 分（DB には SHA-256 だけ）。
- PKCE の合い言葉と `nonce` は、そのブラウザのクッキー（HttpOnly・10 分）と `state` から作る。DB には置かない。ほかのブラウザで始めた流れは通らない。
- ID トークンは、発行元の公開鍵（JWKS）で署名（RS256）を確かめ、`iss`・`aud`・`exp`・`nonce` を確かめる。
- メール：Google は `email_verified` が true のものだけ。Microsoft は、`email_verified` か `xms_edov` が true の `email`、なければ職場・学校のアカウントのサインイン名（`preferred_username`）。個人用の Microsoft アカウントで確かめ済みの印がないものは、入れない。
- トークンやメールは、ログに書かない（失敗の種類だけ）。

**本番の前に確かめること**：実際の Google／Microsoft での戻り先の登録、Microsoft のサインイン名とメールが組織でそろっているか（そろわない組織は、テナントをしぼるか、アプリに `email`・`xms_edov` の任意クレームを足す）。実機では まだ確かめていない（テストは にせの発行元サーバー）。

## 共有アカウント

- 園ごとに、主任用 1 つ・職員用 1 つ（`users.is_shared`）。本部と園長は 1 人ずつ。
- 園を作ると、共有アカウントを作る案内が出る（「園・クラス・職員」→「共有アカウントを作る」でも作れる）。ログインID は `shunin3`・`staff3` のように決まる。
- 画面の名前は「○○園 主任」「○○園 職員」。はじめてのパスワード決めは しない。自分ではパスワードを変えられない。
- 本部と その園の園長が、パスワードを変えられる（決めた文字か、自動）。**変えると、そのアカウントでログイン中の端末は すべて切れる**。退職者が出たら変える。
- 相談の履歴は、アカウントごと（共有アカウントでは、みんなで 1 つ）。

## 止める・消す

- **止める**：ログインできなくなる。一覧に残り、あとで戻せる。
- **消す**：一覧から消え、ログインID とメールが空く。元には戻せない。作った書類と相談の記録は残る（DB の行は残し、`deleted_at` を入れる）。

## 機能ごとの権限（本部の「機能と権限」の画面）

- 役割ごと（職員・主任・園長）の入・切と、アカウントごとの増減。職員に入れた機能は、主任・園長にも入る。本部は、いつも全部。
- 切った機能は、メニューとホームから消え、API でも 403 になる（`requireFeature` と、`server/accounts.ts` の `guardPath`）。
- 資料・書式・クラスと職員・ドライブ連携の**登録**は、いまは園長・主任からに決まっている（職員には足せない）。
- 「つかうほど ひらく」を使うか、はじめから全部ひらくかは、本部の「設定」で法人まとめて決める（1 人ずつの切り替えは ない）。全部ひらいても、権限は増えない。
- 上位の AI モデルを使えるアカウントは、本部が「職員」の画面で付ける（`users.tier`）。
