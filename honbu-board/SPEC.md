# 本部掲示板 v2 — 仕様書 (SPEC)

Google Apps Script (GAS) web app embedded in the Google Sites page
"園長ポータル" (`sites.google.com/shinjinsha.jp/encho/ホーム`) of 社会福祉法人 真人舎.
本部 (HQ) posts notices/requests to the 10 nursery directors (園長). Directors
press 「確認しました」/ report completion / submit forms & files from the portal.
**Every nursery can see which nurseries have finished each item** (transparency),
while report *contents* are visible only to 本部, the nursery itself, and — if the
notice opts in — everyone.

This file is the contract between the three components:

* `gas/コード.gs` + `gas/appsscript.json` — server
* `gas/Index.html` — the entire client (HTML + CSS + JS in one file)
* `dev/*` — local GAS emulator + dev server + tests + demo builder

The original version of this tool is in `docs/original/` (read it for domain
context: it shows the 16:9 matrix board idea, seed data, nursery marks).

---------------------------------------------------------------------------

## 0. Hard constraints

* GAS V8 runtime. No npm modules on the server. Client is vanilla JS (no
  framework, no build step). Client may load ONLY Google Fonts stylesheets
  (`fonts.googleapis.com`): `Noto Sans JP` (400/500/700) and
  `Material Symbols Rounded` (variable). Nothing else external.
* `google.script.run` legal values: primitives, null, plain objects, arrays.
  **Never return a `Date` object** (or undefined inside arrays, functions,
  class instances) from a server function. All timestamps are ISO-8601 strings
  (`new Date().toISOString()`); calendar dates are `'yyyy-MM-dd'` strings (JST);
  times are `'HH:mm'`.
* Values read from Sheets can come back as `Date` / number / boolean even if
  we wrote strings — the server must normalise every cell on read (Date →
  ISO string, numbers → as appropriate, '' → default).
* All user-visible text is Japanese. Code comments may be Japanese.
* Time zone: `Asia/Tokyo` everywhere ("today" is computed server-side in JST).

## 1. Deployment model (documented in README; reflected in appsscript.json)

```json
{
  "timeZone": "Asia/Tokyo",
  "dependencies": {},
  "exceptionLogging": "STACKDRIVER",
  "runtimeVersion": "V8",
  "oauthScopes": [
    "https://www.googleapis.com/auth/userinfo.email",
    "https://www.googleapis.com/auth/spreadsheets",
    "https://www.googleapis.com/auth/drive",
    "https://www.googleapis.com/auth/script.send_mail",
    "https://www.googleapis.com/auth/script.scriptapp"
  ],
  "webapp": { "executeAs": "USER_DEPLOYING", "access": "DOMAIN" }
}
```

* Deploy from a **shinjinsha.jp Workspace account** (e.g. `jimu1@shinjinsha.jp`).
  Execute as: 自分. Access: `shinjinsha.jp` 内の全員. Then
  `Session.getActiveUser().getEmail()` returns the visitor's address, which is
  how we know who is 本部 (admin) and which 園 a director belongs to.
* One single URL serves everyone. Role is decided server-side per request.
* **Deploy checklist** (for the README): (1) deploy as above from the shinjinsha.jp account;
  (2) run `setup()` once from the editor as that account (shares the data folder with in-domain admins);
  (3) copy the deployment's `…/exec` URL into 設定 › システム › 「ウェブアプリのURL」 (ScriptApp can return a
  `/dev` URL, which directors cannot open); (4) publish a test notice with mail and open the mail's
  「掲示板で開く」 link while signed in as a **director** account; (5) turn 自動リマインド on from the
  設定 tab (the trigger must belong to the deploying account); (6) confirm with the organisation whether
  the gmail entry in `BOOTSTRAP_ADMINS` stays.
* `doGet(e)` returns `HtmlService.createHtmlOutputFromFile('Index')`
  `.setTitle(<boardTitle>)` `.addMetaTag('viewport','width=device-width, initial-scale=1')`
  `.setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL)` (needed for the
  Google Sites embed). Client reads URL params with `google.script.url.getLocation`.

## 2. Roles

| role       | who                                                             | can |
|------------|-----------------------------------------------------------------|-----|
| `admin`    | email ∈ `BOOTSTRAP_ADMINS` (code constant) ∪ settings `admins`   | everything; can act **on behalf of** any nursery (代理) |
| `director` | email listed in a nursery's `emails`                             | view all published/archived notices & all nurseries' **states**; respond for **own** nursery; see own response contents |
| `viewer`   | anyone else (incl. empty email)                                  | view only. If setting `allowNurserySelect` is true → may respond choosing a nursery **whose director emails are not registered** (stop-gap for unregistered nurseries; a registered nursery's report can never be written by another account); `canSelectNursery=true` |

Email comparison is case-insensitive. `normEmail_` = NFKC (full-width letters/＠/．→ ASCII) + trim +
strip trailing dots + lowercase; `RE.email` is ASCII-only. If an email is in both
admins and a nursery, role = `admin` and `user.nurseryId` = that nursery.

**Org domain:** `ALLOWED_EMAIL_DOMAINS = ['shinjinsha.jp']` (code constant; `[]` = no restriction).
`saveSettings` rejects nursery/admin addresses outside it (「…は shinjinsha.jp のアドレスではありません。」),
and addresses outside it read from a hand-edited sheet are ignored (never mailed, never shared).
`BOOTSTRAP_ADMINS` is not subject to this check, but Drive/Sheets are **never shared** with an
out-of-domain address (the gmail entry below can still be an admin in the dev harness; confirm with the
organisation before production whether to keep it).

```js
const BOOTSTRAP_ADMINS = Object.freeze([
  'tjn.n.kinoshita@gmail.com',
  'master@shinjinsha.jp',     // NOTE original code had the typo "shinjunsha.jp"
  'jimu1@shinjinsha.jp'
]);
```

## 3. Nurseries (default seed for the 園 sheet)

Stable ids — **all references use `nurseryId`, never the name** (renaming is safe).

| id  | order | name                     | short    | mark  | color   |
|-----|-------|--------------------------|----------|-------|---------|
| n01 | 1     | 東江こども園             | 東江     | 東江  | blue    |
| n02 | 2     | 今尾コスモスこども園     | コスモス | コス  | pink    |
| n03 | 3     | かわせみこども園         | かわせみ | かわ  | teal    |
| n04 | 4     | はなみずきこども園       | はなみずき | はな | amber   |
| n05 | 5     | もちのきこども園         | もちのき | もち  | green   |
| n06 | 6     | さくら保育園             | さくら   | さく  | red     |
| n07 | 7     | あおば保育園             | あおば   | あお  | emerald |
| n08 | 8     | 東郷あやめこども園       | 東郷     | あやめ | purple |
| n09 | 9     | 東山ガーデニアこども園   | 東山     | ガーデ | slate  |
| n10 | 10    | 沓掛けやき保育園         | 沓掛     | けやき | olive  |

`color` is a palette key: `blue pink teal amber green red emerald purple slate olive indigo orange`.
The client owns the palette → (light bg, light fg, dark bg, dark fg).
`emails` default empty. `active` default true.

## 4. Storage (created automatically on first use)

Script Properties: `DB_ID` (spreadsheet id), `ROOT_FOLDER_ID`, `ATTACH_FOLDER_ID`,
`UPLOAD_FOLDER_ID`, `EXPORT_FOLDER_ID`. If missing, `ensureSetup_()` (under lock)
creates spreadsheet 「本部掲示板 データ」 and Drive folders
「本部掲示板」/{「本部添付」,「提出ファイル」,「書き出し」}, moves the spreadsheet
into the root folder, writes headers, seeds 園 and 設定, and stores the ids.
`setup()` (run once from the editor by the deployer) does the same and also
shares the root folder + spreadsheet with all **in-domain** admin emails as editors (try/catch
each; out-of-domain admins are listed as 「法人外のアドレスのため共有しなかった管理者」).
When the root folder is first created automatically, it is shared the same way with the in-domain
`BOOTSTRAP_ADMINS`. `saveSettings` keeps this in sync: added admins get editor on root + DB,
removed admins lose it (never the deployer or `BOOTSTRAP_ADMINS`). `exportResponses` adds the
requesting admin as root editor if missing (so the returned URL opens).
If an admin-provided `DB_ID` exists in properties, use it.

Script property `SETUP_VERSION`: `ensureSetup_` skips `runSetup_` while it equals the code's
`SETUP_VERSION` (bumped when the schema changes); on mismatch it runs once under the lock, re-checking
after acquiring it. `APP_OWNER`: effective user of the web app (recorded by `getBootstrap`);
`installDailyReminder` refuses when run by anyone else.

All sheets: row 1 = header (frozen, bold), every column formatted as plain text
(`'@'`) except booleans. Columns are located **by header name** (so admins may
reorder columns); missing columns are appended on `ensureSetup_`.

### 4.1 `連絡` (notices)
`id, status, title, body, category, importance, responseType, fields, targets,
deadline, deadlineTime, attachments, pinned, shareResponses, memo, createdAt,
createdBy, updatedAt, updatedBy, publishedAt, version, lastRemindedAt, sample`

* `id`: `'nt_' + 12 hex chars`
* `status`: `draft | published | archived`
* `importance`: `normal | important | urgent` (UI: 通常 / 重要 / 至急)
* `responseType`: `none | ack | task | submit`
  * `none`  = お知らせのみ（応答不要） — no tracking
  * `ack`   = 確認のみ — one button 「確認しました」
  * `task`  = 対応して完了報告 — 「対応中にする」「完了を報告」 + comment
  * `submit`= 提出・回答 — custom form fields and/or files, 「提出する」
* `fields`: JSON array (only meaningful for `submit`), max 20:
  `{id:/^[a-z0-9_]{1,24}$/, type:'text'|'textarea'|'number'|'date'|'select'|'radio'|'checkbox'|'file', label(≤100), required:bool, options:[string≤100] (≤30, for select/radio/checkbox), help:string(≤200)}`
* `targets`: JSON array of nurseryIds; `[]` = all active nurseries **except** nurseries whose
  `addedAt` is later than the notice's `publishedAt || createdAt` (a nursery added later does not
  inherit past 全園 notices; listing it explicitly in `targets` still includes it)
* `deadline` `'yyyy-MM-dd'|''`, `deadlineTime` `'HH:mm'|''` (empty time = end of day, 23:59:59.999 JST)
* `attachments`: JSON array (≤10) `{kind:'file'|'link', name(≤200), url, mime?, fileId?, size?}`.
  `link` url must start with `https://`.
* limits: title ≤120, body ≤5000, memo ≤1000, category ≤30 and must be in settings categories.
* `version` integer, optimistic concurrency for admin edits.
* `sample` boolean — rows created by `loadSampleData`.

### 4.2 `報告` (responses) — one row per (noticeId, nurseryId), current state only
`noticeId, nurseryId, state, comment, answers, files, late, reviewed, reviewedAt,
reviewedBy, returnReason, doneAt, updatedAt, updatedBy, proxy, version, lastRequestId, submittedAt`

* `state`: `pending | in_progress | done | returned` (no row ⇒ `pending`)
* `answers`: JSON object `{fieldId: value}`; value: string (text/textarea/number/date/select/radio), string[] (checkbox), for `file` fields the answers value is the array of file objects.
* `files`: JSON array of `{fileId, name, url, mime, size, fieldId}` (all uploaded files).
* `submittedAt`: first submission (first `done`). Kept on `progress`, on re-`done` (報告を修正) and
  on re-submission after 差し戻し; cleared only by `withdraw`. `doneAt` = last submission.
* `late`: **derived, never trusted from the sheet**: `state==='done' && (submittedAt||doneAt) > deadline instant`
  with the notice's *current* deadline (`lateOf_`). Deadline edits take effect immediately. The column
  is still written for compatibility.
* `reviewed`: 本部確認済み flag (approve). `returnReason` for 差し戻し.
* `proxy`: true if last write was by an admin acting for the nursery.
* comment ≤1000.

### 4.3 `園` (nurseries): `id, order, name, short, mark, color, emails, active, addedAt`
`emails` = comma-separated. name ≤40, short ≤8, mark ≤3 chars. `addedAt` (ISO) is set by
`saveSettings` only for nurseries it appends; blank = existed from the start.

### 4.4 `設定` (settings): `key, value, 説明`
| key | default | note |
|-----|---------|------|
| `admins` | `''` | comma-separated (in addition to BOOTSTRAP_ADMINS) |
| `boardTitle` | `本部掲示板` | |
| `orgName` | `社会福祉法人 真人舎` | |
| `portalUrl` | `https://sites.google.com/shinjinsha.jp/encho/ホーム` | used in mail links |
| `webAppUrl` | `''` | production URL `https://script.google.com/…/exec` (validated by `RE.webAppUrl`; `/dev` rejected). Used for mail links and 「大きな画面で開く」 |
| `allowNurserySelect` | `FALSE` | let unregistered accounts report by choosing a 園 |
| `categories` | `周知,依頼,提出物,調査・アンケート,研修,安全・衛生,行事,事務` | |
| `notifyDefault` | `TRUE` | editor's 「公開時にメールで通知」 default |
| `autoRemind` | `FALSE` | daily reminder mail (installs a time trigger) |
| `remindHour` | `8` | 0-23 JST |
| `maxFileMb` | `10` | per uploaded file, 1–20 (`MAX_FILE_MB`; base64 through google.script.run) |

### 4.5 `履歴` (log): `at, actor, role, action, noticeId, nurseryId, detail`
Append-only. actions: `notice.create notice.update notice.publish notice.draft
notice.archive notice.delete response.progress response.done response.withdraw
response.approve response.unapprove response.return remind.send settings.save
sample.load sample.clear export`. `detail` ≤ 500 chars human-readable Japanese.

### 4.6 Caching
Snapshot of raw sheet rows cached in `CacheService.getScriptCache()` (chunked,
≤90KB per key, never splitting a surrogate pair, TTL 300s). **Every write invalidates** the cache. `getBootstrap({fresh:true})`
bypasses it. If a chunk is missing, read sheets.

**Cold archive:** an `archived` notice whose last activity (max of notice `createdAt/updatedAt/
publishedAt/lastRemindedAt` and its responses' `updatedAt/reviewedAt`) is older than
`ARCHIVE_DAYS = 180` days is *cold*: it and its responses are left out of the cache and of every
snapshot (`snapshot.archive.hidden` counts them) and are served by `getArchive`. Any later activity
(e.g. an approve) makes it hot again.

Writes inside the lock reuse the row numbers of the in-lock fresh read (`STATE_.rows`, never cached)
instead of re-reading the sheet; `withLock_` calls `SpreadsheetApp.flush()` before releasing the
outermost lock. A JSON cell longer than 49,000 chars is rejected with a Japanese error.

## 5. Server API (public functions callable via `google.script.run`)

Every function: authorise first, validate every input field (type, length,
allowed keys), run writes inside `LockService.getScriptLock()` (`tryLock(20000)`,
else throw 「ただいま混み合っています。数秒後にもう一度お試しください。」), and throw
`Error('<Japanese message>')` for user errors. Functions not meant to be called
by the client end with `_`. Admin-only functions call `requireAdmin_()`.

### 5.1 Snapshot shape — returned by `getBootstrap()` and as `snapshot` by every mutation

```ts
type Snapshot = {
  appVersion: '2.0.0',
  today: 'yyyy-MM-dd',          // JST
  now: string,                  // ISO
  user: {
    email: string,              // '' if unknown
    role: 'admin'|'director'|'viewer',
    nurseryId: string|null,     // mapped nursery (admins may also have one)
    canSelectNursery: boolean,  // viewer && allowNurserySelect
    displayName: string         // e.g. '東江こども園' / '本部（jimu1）' / 'ゲスト'
  },
  settings: {
    boardTitle, orgName, portalUrl,
    webAppUrl,                  // setting webAppUrl, else ScriptApp URL only if it is a …/exec URL, else ''
                                // ('' ⇒ client hides 「大きな画面で開く」/リンクをコピー instead of href="#")
    allowNurserySelect: boolean, categories: string[], maxFileMb: number /* ≤20 */, maxFiles: 5
  },
  nurseries: Nursery[],         // active only, sorted by order. {id,name,short,mark,color,order,addedAt}
                                // + selectable:boolean (no director emails) ONLY when user.canSelectNursery
  notices: Notice[],            // non-admin: published + archived. admin: all statuses. Cold archives excluded (§4.6)
  responses: Response[],        // all existing rows for visible notices, visibility-filtered (below)
  archive: { hidden: number, days: 180 },   // cold archived notices not included (fetch with getArchive)
  admin?: {                     // only for admins
    admins: string[],           // settings admins (editable)
    bootstrapAdmins: string[],  // code constant (read-only in UI)
    nurseries: (Nursery & {emails: string[], active: boolean, addedAt: string})[],   // all, incl inactive
    settings: { ...all settings keys incl. webAppUrl, typed },
    system: { dbUrl, folderUrl, triggerInstalled: boolean, mailQuota: number,
              allowedEmailDomains: string[], maxFileMbLimit: 20 },
    logs: Log[]                 // newest first, max 300
  }
}
type Notice = { id, status, title, body, category, importance, responseType, fields, targets,
  deadline, deadlineTime, attachments, pinned, shareResponses, createdAt, updatedAt,
  publishedAt, version, sample,
  /* admin only: */ memo?, createdBy?, updatedBy?, lastRemindedAt? }
type Response = { noticeId, nurseryId, state, late /* derived, §4.2 */, reviewed, doneAt, updatedAt, proxy, version,
  /* content — only if admin || own nursery || (notice.shareResponses && role==='director'): */
  comment?, answers?, files?, returnReason?,
  /* admin only: */ updatedBy?, reviewedAt?, reviewedBy? }
type Log = { at, actor, role, action, noticeId, nurseryId, detail }
```

`returnReason` is also visible to the nursery itself (it's addressed to them).
「回答内容を全園に公開」 (`shareResponses`) shares content with **directors** of other nurseries only;
viewers (in-domain accounts that are not directors) never receive content. Notice body/attachments
are visible to everyone in the domain regardless of `targets` (targets are not access control —
the editor must say so).

### 5.2 Functions

| function | who | input | returns |
|---|---|---|---|
| `getBootstrap(opts?)` | all | `{fresh?:boolean}` | `Snapshot` |
| `getArchive(p?)` | all | `{offset?:int≥0, limit?:1..200 (default 50)}` | `{notices: Notice[], responses: Response[], total: number, nextOffset: number\|null}` — cold archived notices (§4.6), newest activity first, same visibility rules as the snapshot |
| `respond(p)` | director (own), viewer if canSelectNursery, admin (any, proxy) | `{noticeId, nurseryId, action:'progress'\|'done'\|'withdraw', comment?, answers?, requestId}` | `{result:{state}, snapshot}` |
| `uploadFile(p)` | same as respond for `purpose:'response'`; admin for `purpose:'attachment'` | `{purpose:'response'\|'attachment', noticeId?, nurseryId?, name, mime, data /*base64, no data: prefix*/}` | `{file:{fileId,name,url,mime,size}, shared: boolean}` (no snapshot). `shared:false` = domain link sharing could not be set (directors may be unable to open it) |
| `saveNotice(p)` | admin | `{id?, version?, title, body, category, importance, responseType, fields, targets, deadline, deadlineTime, attachments, pinned, shareResponses, memo, status:'draft'\|'published', notify:boolean}` | `{result:{id, mailed:number}, snapshot}` |
| `setNoticeStatus(p)` | admin | `{id, version, status:'draft'\|'published'\|'archived'}` | `{result:{}, snapshot}` |
| `deleteNotice(p)` | admin | `{id, version}` (also deletes its 報告 rows, trashes 提出ファイル/<id>/ and 本部添付 files no other notice references) | `{result:{}, snapshot}` |
| `reviewResponse(p)` | admin | `{noticeId, nurseryId, action:'approve'\|'unapprove'\|'return', reason?, version?, notify?}` (reason required for return, ≤300; `version` = the response version the reviewer saw — mismatch ⇒ 「…が内容を更新しました…」; `notify` default true = mail the nursery on return) | `{result:{} \| {mailed:number} (return), snapshot}`. `return` only while the notice is `published`, the response is not `pending`, and the nursery is active & targeted; approve/unapprove also on archived; `unapprove` of an unreviewed row is a no-op |
| `sendReminder(p)` | admin | `{noticeId, nurseryIds?:string[], message?:string(≤500)}` default = targets whose state ≠ done | `{result:{sent:string[], skipped:string[]}, snapshot}` |
| `saveSettings(p)` | admin | `{settings:{boardTitle,orgName,portalUrl,webAppUrl,allowNurserySelect,categories,notifyDefault,autoRemind,remindHour,maxFileMb(1..20)}, nurseries:[{id,name,short,mark,color,emails,active,order}], admins:string[]}` (emails/admins must be in `ALLOWED_EMAIL_DOMAINS`) | `{result:{} \| {warning:string}, snapshot}` — `warning` when the auto-remind trigger could not be installed |
| `exportResponses(p)` | admin | `{noticeId}` | `{result:{url}, snapshot}` — new spreadsheet in 書き出し folder: one row per target nursery: 園, 状態, 完了日時, 期限後, 本部確認, コメント, each field label…, ファイル(URLs). Answers/files only for `done` rows (drafts/withdrawn/returned left blank); `number` fields written as numbers (numeric column format) |
| `loadSampleData()` | admin | – (only if there are no non-sample notices; else throw) | `{result:{}, snapshot}` |
| `clearSampleData()` | admin | – deletes notices with sample=TRUE and their responses | `{result:{}, snapshot}` |

Editor-only (not for client): `doGet`, `setup`, `dailyReminder` (trigger target),
`installDailyReminder` (deployer only, see `APP_OWNER`), `removeDailyReminder`.

### 5.3 respond() rules
* notice must exist, `status==='published'` (archived ⇒ 「この連絡は受付を終了しています。」; draft ⇒ not found), `responseType!=='none'`, nursery must be in effective targets & active.
* director: `nurseryId` must equal own; viewer: requires `allowNurserySelect` **and the nursery has no
  registered emails** (else 「この園は園長のアカウントが登録されています。園長のアカウントから報告してください。」;
  same check in `uploadFile`); admin: any (sets `proxy=true`).
* `progress`: not allowed for `ack`. → state `in_progress`, saves comment/answers (no required check).
* `done`: `ack` → done. `task` → done (+comment). `submit` → validate answers against fields: required fields must be non-empty; types checked; `file` field values are file objects that must have been uploaded by `uploadFile` for this notice+nursery (verify via cache token `upl_<fileId>` = `{noticeId,nurseryId}`, or already present in the existing row's files, or — when the token is gone — the Drive file's description `{p:'response',n:noticeId,u:nurseryId}` and its parent folder 提出ファイル/<noticeId>). Sets `doneAt`, `submittedAt` (if empty), clears `returnReason`, `reviewed=false`.
* `withdraw`: state → `pending` (keeps comment/answers as a draft), `reviewed=false`, clears `submittedAt` and `returnReason`.
* Files that were in the row but are no longer in the new answers are trashed (only inside 提出ファイル/<noticeId>/).
* Idempotency: if `requestId === lastRequestId` return current snapshot without changes.
* Log every action.

### 5.4 uploadFile()
* base64 decode, size ≤ `maxFileMb`, name sanitized (strip `/\\:*?"<>|`, ≤120 chars).
* Strips trailing dots/spaces and bidi/zero-width characters from the name first (`a.exe.` → `a.exe`).
* Blocks dangerous types (`BLOCKED_EXT`: `.exe .bat .cmd .js .vbs .scr .msi .ps1 .sh .com .jar .wsf .hta .lnk .jse .vbe .pif .cpl .msc .reg .dll .iso .img .vhd(x) .url .appref-ms .scf .inf .msp .psm1 .gadget .application .html .htm .xhtml .svg .mht(ml) .chm .ws(c/h) .msh .settingcontent-ms`, and `BLOCKED_MIME` incl. `application/x-msdownload`, `text/html`, `image/svg+xml`).
* Response uploads record `{p:'response', n:noticeId, u:nurseryId}` in the Drive file description.
* response uploads saved to 提出ファイル/<noticeId>/ as `<short>_<yyyyMMdd-HHmm>_<name>`; attachments to 本部添付/.
* `file.setSharing(DriveApp.Access.DOMAIN_WITH_LINK, DriveApp.Permission.VIEW)`; on failure retry once, `console.error`, and return `shared:false`.
* put cache token `upl_<fileId>` (6h).

### 5.5 Mail
* `saveNotice` with `notify:true` and resulting status `published`: send one mail per target nursery that has emails (to: all its emails). Kind `publish` for a never-published notice: subject `【本部掲示板】` + (`【至急】` if urgent) + title, lead 「本部から新しい連絡が届きました。…」. Kind `update` when the notice was published before (`publishedAt` set — edits and re-publishing an archive): subject `【本部掲示板・更新】` + (`【至急】`) + title, lead 「以下の連絡の内容が更新されました（期限など）。…」, plus 「※すでに報告済みの園は、内容に変更がなければ…不要です。」 for nurseries already done. Plain body + simple htmlBody: `■ 連絡：title`, 期限 (「なし」 when none), `■ お願いしたいこと：` (none: ご対応は不要です（お知らせのみ） / ack: …「確認しました」ボタンを押してください / task: …「完了を報告」ボタンを押してください / submit: …「提出する」ボタンを押してください), body as `■ 内容：` (or first 300 chars + 「（続きは掲示板でご覧ください）」), link = `webAppUrl + '?notice=' + id` (only if webAppUrl, §5.1) and portalUrl. Returns `mailed` count; the send result is appended to 履歴.
* `sendReminder`: similar, subject `【本部掲示板・リマインド】title`, includes optional message; updates `lastRemindedAt`. The same (notice, nurseries) reminder within 60 s is refused (「このリマインドは送信したばかりです…」); if the lock is busy *after* sending, bookkeeping is skipped and the call still succeeds (same for the 履歴 line of `exportResponses`).
* `reviewResponse` return (notify≠false): one mail, subject `【本部掲示板・差し戻し】title`, with 「差し戻しの理由」 block and link; outcome recorded in the 履歴 detail.
* `dailyReminder()`: if `autoRemind`, for each nursery: list its `returned` items of published notices (any deadline, first, tagged 【差し戻し】) and its other not-done items whose deadline is within 3 days or overdue (【期限切れ】); one digest mail, subject `【本部掲示板】未完了の連絡のお知らせ（N件・差し戻し・期限が近い／過ぎたもの）`, closing 「お手数ですが、ご対応をお願いします。」; skip if empty. A trigger run claims the day (`LAST_DAILY_REMINDER`) under the lock *before* sending. Sent and unsent nurseries (メール未登録・送信上限・送信失敗) are logged.
* All mail sending in try/catch per recipient; check `MailApp.getRemainingDailyQuota()`.

### 5.6 Sample data
`loadSampleData()` creates ~12 realistic notices (adapt the 14 from
`docs/original/コード.gs` seedData_: 避難訓練, 感染症週報, 健康診断日程, ヒヤリハット,
研修出欠, 口座振替確認, 防災備品, 児童票点検, 給食献立, 個人情報チェック, ストレスチェック,
年末年始日程, 入園説明会…) with a realistic mix of responseTypes (ack / task /
submit with fields such as 参加人数(number), 希望日(date), 区分(radio), 添付(file)),
deadlines relative to today (-2 … +20 days), importance mix, 1 pinned, 1 draft,
1 archived, 1 `none` お知らせ, and responses consistent with "pending" lists
(state mix: done incl. 1 late, in_progress, returned with reason, reviewed some).
All flagged `sample=TRUE`.

## 6. Client (Index.html) — UX specification

### 6.1 Context: Google Sites embed
The app lives in an iframe inside a Google Sites page (full-width embed box,
roughly 16:9, e.g. 1100×620 … 1600×900 on PCs; Sites scales the box
proportionally on smaller screens). It may also be opened directly in a tab
(e.g. from a mail link) on PC or phone.

* The app shell fills the iframe viewport (`100dvh`), never causes page-level
  scroll on desktop; panes scroll internally.
* **Proportional sizing**: set `html{font-size}` from the viewport width so the
  layout keeps its proportions in any embed size:
  `font-size: clamp(12px, calc(100vw / 80), 17px)` (≈16px at 1280px). All
  sizes in `rem`.
* **Layouts by viewport** (JS sets `data-layout` on `<html>` from `innerWidth/innerHeight`):
  * `wide`   (w ≥ 900): app bar + tabs + 2-pane (left list/board, right detail 38% min 26rem max 36rem).
  * `narrow` (w < 900 and h ≥ 420): single column; detail opens as full-height sheet over the list with back button.
  * `mini`   (h < 420 or w < 360 while h small — i.e. the embed got scaled tiny on a phone): compact card only:
    org/title line, my nursery's pending count (big number), the next 3 items (title + deadline chip),
    and a filled button 「大きな画面で開く」 (`<a target="_blank" href=webAppUrl>`). For viewers: overall counts.
* Theme: light by default, dark via `prefers-color-scheme` (tokens below).

### 6.2 Visual language — Google Material 3 (Workspace flavour)
Fonts: `"Google Sans Text","Google Sans","Noto Sans JP",Roboto,"Hiragino Sans","Yu Gothic UI",sans-serif`;
icons `Material Symbols Rounded` (`.ms` class, `font-variation-settings:'FILL' 0,'wght' 400,'GRAD' 0,'opsz' 24`, filled variant for active states).

Light tokens:
```
--primary:#0b57d0; --on-primary:#fff; --primary-container:#d3e3fd; --on-primary-container:#041e49;
--secondary-container:#c2e7ff; --on-secondary-container:#001d35;
--surface:#ffffff; --surface-low:#f8fafd; --surface-container:#f0f4f9; --surface-high:#e9eef6; --surface-highest:#dde3ea;
--on-surface:#1f1f1f; --on-surface-variant:#444746; --outline:#747775; --outline-variant:#c4c7c5;
--error:#b3261e; --error-container:#f9dedc; --on-error-container:#410e0b;
--success:#146c2e; --success-container:#c4eed0; --on-success-container:#072711;
--warning:#8a4a00; --warning-container:#ffe0b2; --on-warning-container:#2d1600;
--info:#0b57d0; --info-container:#d3e3fd;
--scrim: rgb(0 0 0 / .32); --elev1: 0 1px 2px rgb(0 0 0/.3),0 1px 3px 1px rgb(0 0 0/.15); --elev2/3 …
```
Dark tokens: bg `#131314`, surface `#1e1f20`, containers `#282a2c/#333537/#37393b`,
on-surface `#e3e3e3`, variant `#c4c7c5`, primary `#a8c7fa`, on-primary `#062e6f`,
primary-container `#0842a0`, on-primary-container `#d3e3fd`, secondary-container `#004a77`,
outline `#8e918f`, outline-variant `#444746`, error `#f2b8b5`, error-container `#8c1d18`,
success `#6dd58c`, success-container `#0f5223`, warning `#ffb870`, warning-container `#5c3200`.

Shapes: cards 12px (0.75rem) radius, chips 8px, buttons fully rounded (pill), dialogs 28px, text fields 4px (outlined).
Motion: 150–250ms `cubic-bezier(.2,0,0,1)`; respect `prefers-reduced-motion`.
State layers: hover 8%, pressed 12% overlay of the content colour.

### 6.3 Status vocabulary (視認性 — never colour alone: icon + text + colour)
| state | label (ack / task / submit) | cell glyph in matrix | colours |
|---|---|---|---|
| done (on time) | 確認済み / 完了 / 提出済み | filled circle check `check_circle` | success |
| done late | 同上 + 「期限後」 small tag | `check_circle` + dot | success + warning dot |
| done & reviewed | + 「本部確認済」 | `verified` | success |
| in_progress | 対応中 | `pending` (clock-ish) | info/primary-container |
| returned | 差し戻し | `undo` | warning |
| pending | 未対応 / 未確認 / 未提出 | text 「未」 in outlined pill | neutral; **error-container when overdue** |
| not targeted | 対象外 | `—` faint | |
| responseType none | 応答不要 | (row shows 「お知らせ」 chip instead of cells) | |

Deadline chip: 期限切れ(N日超過) error · 今日まで error · 明日まで warning · あと N日 (≤3) warning · M/D(曜) neutral · 期限なし. If all targets done, deadline chip is neutral.
Importance chips: 至急 = error-container + `priority_high`; 重要 = warning-container + `flag`; 通常 = none.

### 6.4 Screen structure (wide)

```
┌ App bar (surface) ───────────────────────────────────────────────────────────┐
│ [logo mark] 本部掲示板  社会福祉法人 真人舎 · 11月30日(月)    [🔍 連絡を検索      ]  [?] [⟳] [account chip: ● 東江こども園 ▾] │
├ Tabs ─────────────────────────────────────────────────────────────────────────┤
│ 一覧ボード | 自園のやること (3) | 本部メニュー: 回答・提出 | 操作履歴 | 設定      [＋ 新しい連絡] │
├──────────────────────────────────────────────┬──────────────────────────────┤
│ filter chips: [対応待ち][すべて][完了][アーカイブ*]  category ▾                │ detail pane                  │
│ ┌ matrix ─────────────────────────────────────────────┐  │                              │
│ │ 連絡 (sticky)           期限    東江 コス かわ … けやき │  │                              │
│ │ ★ 至急 避難訓練…        期限切れ  ✓   未   ✓  …  未  │  │                              │
│ │ …                                                     │  │                              │
│ │ footer: 未対応件数        —      0    3   1 … 4     │  │                              │
│ └──────────────────────────────────────────────────────┘  │                              │
└──────────────────────────────────────────────┴──────────────────────────────┘
```

**Tabs** (Google-style underline tabs with icons; counts as badges):
1. `board` 一覧ボード (default for everyone) — the matrix.
2. `mine` 自園のやること — only when the user has a nursery (director, admin with nursery, or viewer who picked one / admin preview). Grouped list: 期限切れ / 今日・明日 / 今週 / それ以降 / 期限なし / 差し戻し first; collapsible 「対応済み」.
3. Admin only: `responses` 回答・提出 (pick a notice → table of nurseries × answers/fields, files, approve/return, export), `history` 操作履歴 (log table with text filter), `settings` 設定.
4. Admin: extended FAB-like filled tonal button 「新しい連絡」 at the right end of the tab bar (icon `edit_square`).

**Matrix (一覧ボード)** — the heart of the portal:
* Columns: 連絡 (title, 2-line clamp, with importance chip, category text, pin icon, response-type icon) · 期限 (chip) · 進捗 (「7/10」 + tiny bar) · one column per active nursery (avatar circle with `mark` text in nursery colour + `short` label below; header sticky).
* The **current user's nursery column** is highlighted (primary-container tint full height + 「自園」 label) and moved? → NO, keep order; just highlight.
* Rows sorted: pinned first, then `none` rows (お知らせ) published within the last 3 days (「新着」), then rows with any non-done target (by deadline asc, urgent first), then fully done rows (dimmed), then older `none` rows by publishedAt desc. Notices published within the last 3 days carry a 「新着」 tag (rows, 自園のやること, mini) — time-based, no per-user read state. Selected row highlighted (secondary-container) with left accent bar.
* Cell = status glyph per §6.3, 2rem+ hit area, `title`/aria-label 「東江こども園：完了（11/29 10:12）」. Clicking a cell selects the row and scrolls the detail pane to that nursery's entry.
* Footer row (sticky bottom): per nursery count of not-done items among filtered rows (error colour if any overdue).
* Filter chips: 対応待ち (rows with any not-done target; default for admins), すべて (default for others? → default **すべて未完了優先** ordering handles it; use 「すべて」 default), 完了 (all done), and for admin: 下書き, アーカイブ. A category dropdown chip. Search filters title+body.
* Legend row (small, always visible above matrix): ✓完了 · ◔対応中 · ↶差し戻し · 未 未対応 · 赤=期限切れ.
* Empty state: illustration icon + 「表示する連絡はありません」.

**Detail pane** (selected notice):
1. Header: chips (importance, category, response type with icon), title (1.375rem/500), meta 「本部 · 11月28日(金) 掲載」 (+「更新 …」), admin action icons (編集 `edit`, 複製 `content_copy`, 公開/下書き/アーカイブ, more `more_vert`: 削除, スプレッドシートに書き出し).
2. Deadline banner (tonal, coloured by urgency): `event` icon 「期限 12月2日(水) 17:00 まで · あと2日」.
3. Body (pre-wrap, URLs auto-linked `target=_blank rel=noopener`), attachments as Drive-style chips (icon by mime: picture_as_pdf / description / table_chart / image / link) opening in new tab.
4. **「あなたの園の対応」 action card** (elevated, primary outline when pending), shown if responseType≠none and the acting nursery is targeted:
   * Acting nursery: director → own (display only); admin → dropdown 「代理で操作する園」 (+ note 「代理操作として記録されます」); viewer+canSelectNursery → required dropdown (remember last choice in localStorage, try/catch).
   * Current state line with icon & timestamp; if `returned`, warning banner with returnReason; if late, 「期限後に提出」.
   * ack: big filled button 「確認しました」 (`task_alt`). Done → tonal 「確認済み 11/29 10:12」 + text button 「取り消す」.
   * task: comment textarea (optional, 1000) + outlined 「対応中にする」 + filled 「完了を報告」. Done → summary + 「取り消す」/「報告を修正」.
   * submit: render fields (outlined text fields with floating labels or top labels; required `*`; help text), file field = drop zone 「ファイルを選択またはドラッグ」 + list with progress & remove; comment; buttons 「一時保存（対応中）」 + 「提出する」. Done → read-only summary of answers/files + 「内容を修正して再提出」.
   * Snackbar after success: 「確認済みにしました」 with action 「元に戻す」 (→ withdraw).
5. **「各園の状況」 card**: header 「7 / 10 園が完了」 + linear progress (success colour) + filter chips (すべて / 未対応 / 完了). Rows: avatar, name, state chip, time (完了 11/29 10:12, 期限後, 本部確認済), own row marked 「自園」. Expandable (if content visible): comment, answers (label: value), files chips, returnReason. Admin per-row menu: 承認 / 承認を取り消す / 差し戻す (dialog asks reason) / 代理で完了にする / 未対応に戻す.
6. Admin footer card: 管理メモ (private), 「未対応の園にリマインド（N園）」 button with last reminded time, (dialog lets edit message & see which nurseries have no email registered).
Empty detail: 「左の一覧から連絡を選んでください」 with icon.

**Editor** (admin, `<dialog>` full-screen sheet; wide: centered 64rem max, 90dvh):
* Top bar: close ×, title 「新しい連絡」/「連絡を編集」, right: 「下書き保存」 text button, 「公開する」/「更新する」 filled button.
* Left column: タイトル*, 本文 (auto-grow textarea, counter), 添付 (「ファイルをアップロード」 → uploadFile purpose attachment; 「リンクを追加」 name+URL; list chips removable).
* Right column (settings card): 応答方法 (4 radio cards with icon + 1-line explanation), 期限 (date + optional time), 重要度 (segmented button 通常/重要/至急), カテゴリ (select), 対象園 (「全園」 switch; when off, chips of nurseries toggleable), options switches: 一覧の上部に固定（ピン留め）, 回答内容を全園に公開, 公開時にメールで通知 (default from settings), 管理メモ.
* If responseType=submit: 「提出フォーム」 builder: each field row = type select, label input, required switch, options textarea (for select/radio/checkbox, one per line), help, up/down/delete icon buttons; 「＋ 項目を追加」; quick-add chips: 「ファイル提出」「人数」「日付」「はい/いいえ」.
* Inline validation; warn when changing type/fields of a notice that already has responses.
* Unsaved-changes guard on close.
* Duplicate = open editor prefilled, no id, status draft, title 「（コピー）」.

**Settings tab** (admin): cards — 園の設定 (rows: colour swatch picker, name, short, mark, 園長のメールアドレス (comma/newline), 有効 switch, order arrows), 管理者 (chips list + add field; bootstrap admins shown locked), 動作設定 (switches/fields for allowNurserySelect, notifyDefault, autoRemind + remindHour, maxFileMb, portalUrl, boardTitle, orgName, categories editable chips), システム (links: データのスプレッドシート, Drive フォルダ; triggers status; mail quota; サンプルデータ 「投入」「削除」). Save bar sticky at bottom when dirty.

**Help (使い方)** — `?` icon opens a dialog with two tabs 「園長の方へ」「本部の方へ」:
* 園長: 1) 一覧ボードで全園の状況を確認（記号の意味の凡例つき） 2) 連絡をクリックすると右に内容 3) 「確認しました」「完了を報告」「提出する」で報告 4) 間違えたら「取り消す」 5) 自園のやることタブ 6) 期限の色 7) 困ったら本部へ.
* 本部: 連絡の作り方 (応答方法の選び方), 対象園, 期限, 提出フォーム, リマインド, 差し戻し/承認, 書き出し, 設定（園長メール登録が必要）.
* First visit: show a dismissible coach banner at top of board 「はじめての方へ：…」 with 「使い方を見る」 (remember dismissal in localStorage, try/catch).

**Account chip menu**: shows email & role; for admins 「園長の画面をプレビュー」 → choose nursery (client-side preview: renders as that director; respond calls still go as admin proxy and a top banner shows 「プレビュー中：〇〇園の表示 [終了]」).

### 6.5 Behaviour
* Initial: show skeleton (shimmer rows) → `getBootstrap()`. URL params: `notice=<id>` selects it; `view=board|mine|responses|history|settings`.
* Auto-refresh: every 5 minutes when `document.visibilityState==='visible'` and no editor/dirty form; manual ⟳ calls `getBootstrap({fresh:true})`.
* Every mutation returns `snapshot` → replace state and re-render, preserving selection, scroll positions, open accordions, and **unsent form inputs**.
* Busy: thin indeterminate progress bar under app bar; disable only the acting controls (not the whole page).
* Errors: snackbar (error style) with message; editor errors inline in dialog.
* Keyboard: `/` focus search; `Esc` close dialog/sheet; matrix rows are buttons (Enter/Space); arrow up/down moves selection when matrix focused.
* Accessibility: semantic buttons, `aria-label`s on icon buttons, `role=tablist/tab`, focus rings (`:focus-visible` 2px primary outline offset 2px), contrast ≥ 4.5:1, hit targets ≥ 2.5rem in narrow layout.
* Never use `alert/confirm/prompt`; use M3 dialogs.
* All interpolated text escaped (`esc()`); linkify after escaping only `https?://` URLs.
* `google.script.run` wrapper `rpc(name, ...args) → Promise`; if `google.script` missing show a friendly error.
* Mutations that need idempotency send `requestId` (crypto.randomUUID fallback).
* File upload: FileReader → base64 (strip prefix) → `uploadFile`; client-side size check against `maxFileMb`; max 5 files per field; show per-file progress state (uploading/done/error) and allow remove before submit.

### 6.6 Client obligations from the server contract (review round)
* `targetsOf(n)` for `targets: []`: all snapshot nurseries **except** those with `addedAt > (n.publishedAt || n.createdAt)` (mirror `effectiveTargetIds_`).
* Viewer 「報告する園」 dropdown: only `nurseries.filter(x => x.selectable)`; drop a remembered pick that is no longer selectable.
* `settings.webAppUrl === ''`: hide mini 「大きな画面で開く」, mini item links and 「リンクをコピー」 (or fall back to `portalUrl`) — never `href="#"`.
* Settings › システム: field 「ウェブアプリのURL（…/exec）」 → `settings.webAppUrl` (server validates). Settings › 動作設定: `maxFileMb` max 20 + help 「大きなファイルは Google ドライブに置いて共有リンクを貼ってください」. Email fields: mirror `ALLOWED_EMAIL_DOMAINS` (`admin.system.allowedEmailDomains`) and NFKC-normalise before checking; inline error 「shinjinsha.jp のメールアドレスを入力してください」. Help under 園長のメールアドレス: 「園長が実際にログインする Google アカウントのアドレスを登録してください（グループや別名のアドレスではログインを判定できません）」.
* `saveSettings` result `warning` → error snack with that text.
* `uploadFile` result `shared === false` → warning on that attachment/file 「共有設定に失敗：園長が開けない可能性があります。削除してもう一度添付してください」.
* Editor 対象園: help 「本文と添付は、対象外の園を含む法人内の全員が閲覧できます。個人情報は書かないでください。」.
* Editor notify default in edit mode: `base.status === 'draft' && !base.publishedAt ? notifyDefault : false`; label for archived 「再公開をメールで通知」 (server sends the 「更新」 mail whenever `publishedAt` is set).
* Editor conflict (`MSG.conflict`): append 「入力した内容を控えてから編集画面を閉じてください。」 to the inline error.
* 差し戻す only when `n.status === 'published'`; `reviewResponse` sends `version: respOf(n.id, nid).version` for approve/return (not for the snackbar 元に戻す); the return dialog may offer 「メールでも知らせる」 (default on) → `notify`.
* Board: when `snapshot.archive.hidden > 0`, a 「過去の連絡を表示（N件）」 control that pages `getArchive({offset, limit})` and merges the returned notices/responses into view state (read-only list is enough; mutations on them return a snapshot that then contains them).
* Viewer note: show 「ログイン中のアカウント：<email>（園長として使うには、このアドレスを本部に登録してもらってください）」.

## 7. Dev harness (dev/)

* `dev/gas-emulator.js` — **isomorphic** (works in Node ≥18 and in a browser; no `require` of Node built-ins at top level; use `globalThis.TextEncoder`, `atob/btoa` or Buffer if present). `createGasEnvironment({timeZone:'Asia/Tokyo', webAppUrl}) → {globals, setActiveUser(email), mail:[], drive, reset()}`. Provides in-memory: `SpreadsheetApp` (create, openById, getActiveSpreadsheet?, Spreadsheet: getId/getUrl/getName/getSheetByName/insertSheet/getSheets/addEditor(s), Sheet: getName/getRange(a1 or r,c,nr,nc)/getDataRange/getLastRow/getLastColumn/appendRow/deleteRow/deleteRows/insertRowsAfter/setFrozenRows/getMaxRows/getMaxColumns/clear/clearContents/setColumnWidth(s)/autoResizeColumns/hideColumns/getFrozenRows, Range: getValues/setValues/getValue/setValue/setNumberFormat/setNumberFormats/setFontWeight/setBackground/setFontColor/setWrap/setHorizontalAlignment/getRow/getColumn/getNumRows/getNumColumns/clearContent/setDataValidation (no-op)), `SpreadsheetApp.newDataValidation()` chain no-op, `PropertiesService` (getScriptProperties/getUserProperties/getDocumentProperties with get/set/setProperties(props,deleteAllOthers)/getProperties/deleteProperty/getKeys/deleteAllProperties), `LockService` (getScriptLock/getUserLock: tryLock/waitLock/releaseLock/hasLock), `CacheService` (getScriptCache/getUserCache: get/getAll/put(ttl)/putAll/remove/removeAll; enforce 100KB value limit → throw like GAS), `Utilities` (formatDate(date, tz, pattern) supporting yyyy MM dd HH mm ss E EEE; getUuid; newBlob(data, mime?, name?) with getBytes/getDataAsString/getContentType/getName/setName/setContentType; base64Encode/base64Decode (returns byte array); sleep no-op; computeDigest optional; Charset), `Session` (getActiveUser().getEmail(), getEffectiveUser(), getScriptTimeZone()), `DriveApp` (createFolder, getFolderById, getFileById, getRootFolder, Access/Permission enums, Folder: getId/getName/getUrl/createFolder/createFile(blob)/getFoldersByName/getFilesByName (iterators hasNext/next)/addEditor(s)/setSharing/addFile/moveTo, File: getId/getName/getUrl/getSize/getMimeType/setSharing/setName/moveTo/getParents/setTrashed/getBlob/addEditor), `MailApp` (sendEmail(obj|to,subject,body,opts) → record; getRemainingDailyQuota → 1500-sent), `GmailApp.sendEmail` alias, `ScriptApp` (getService().getUrl(), newTrigger(fn).timeBased().atHour().everyDays().inTimezone().create(), getProjectTriggers, deleteTrigger, Trigger.getHandlerFunction), `HtmlService` (createHtmlOutputFromFile/createTemplateFromFile/createHtmlOutput returning chainable stubs; XFrameOptionsMode, SandboxMode enums), `Logger.log`, `console`.
  Values written to the fake sheet should mimic real Sheets coercion lightly: strings that look like dates/numbers are **kept as strings only if the range's number format is '@'**, otherwise converted (`'2026-12-01'` → Date, `'12'` → 12, `'TRUE'` → true) — this catches server normalisation bugs.
* `dev/load-gas.js` — `loadGasProject(env, gasDir)` evaluates `gas/コード.gs` source with the emulator globals (via `new Function(...names, src + '; return {…exports}')` collecting all top-level function names) → returns an object of callable server functions. Isomorphic too (source string passed in).
* `dev/rpc-shim.js` — browser script that defines `window.google.script.run` (chainable `withSuccessHandler/withFailureHandler/withUserObject`, any method name via Proxy) and `google.script.url.getLocation(cb)` and `google.script.host` stubs, transporting calls to a backend function `window.__GAS_BACKEND__(fnName, args) → Promise` (or `parent.__GAS_BACKEND__` when in an iframe). It deep-clones args/results via JSON, **rejects results containing Date/functions/undefined-in-arrays with a loud console error** (emulates GAS), and adds 150–400ms latency.
* `dev/server.js` — Node http server (no deps): `GET /?as=<email>&...` serves `gas/Index.html` with the shim injected and a backend that POSTs `/rpc` `{fn,args,as}`; the server runs the emulator in-process (persisting state in memory; optional `--seed` loads sample data via admin). A tiny floating persona switcher (only in dev) lets you choose: 本部管理者 / each 園長 / 未登録ユーザー.
* `dev/api-test.js` — Node test script (plain asserts, no deps) exercising every API & authorisation rule in §5 against the emulator: role resolution, respond flows for ack/task/submit incl. required-field validation, file token check, withdraw, idempotent requestId, archived/draft rejection, non-target rejection, director acting for another nursery rejected, admin proxy, review approve/return, reminder mail recipients & skipped, saveNotice version conflict, saveSettings lockout prevention, sample load/clear, snapshot has no Date objects anywhere (deep check), visibility filtering of response contents (other nursery cannot see comment unless shareResponses), export. Prints a summary; exit code ≠0 on failure.
* `dev/e2e.js` — Playwright (pre-installed; `require('playwright')`) script: starts dev server on a free port, for personas admin / director(n01) / viewer, viewports 1280×720 (Sites-like 16:9), 1100×620, 1600×900, 390×844 (phone direct), 390×220 (mini), dark mode; performs key flows (director: 確認しました → undo; task 完了を報告; submit with a file; admin: create notice with form → publish; return a response; open help; settings save) and saves screenshots to `dev/screenshots/` (gitignored). Fails on any console error / pageerror.
* `dev/build-demo.js` — builds `demo/demo.html`: a single self-contained page = demo toolbar (persona switcher, reset) + `<iframe srcdoc>` of Index.html with shim; the emulator + コード.gs run in the parent page (sample data auto-loaded). No external resources except Google Fonts.
