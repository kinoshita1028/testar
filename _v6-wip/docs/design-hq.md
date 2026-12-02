# ほいくAI v6: design notes for the 法人本部・経営層・管理者 lens

Baseline: commit 7671814 (clean tree). Every code reference below was checked against `src/` and `dev/`; nothing in the repo was changed. Paths are under `src/` unless they start with `dev/`. The structured spec list (HQ-01 … HQ-21) returned to the orchestrator is the condensed version; this file adds the reasoning, the GAS feasibility notes and the cross-lens contracts.

---

## 0. What 本部・経営層・管理者 do across the year, and where the app fails them today

| When | Task | Today in ほいくAI (verified) | Gap |
|---|---|---|---|
| Before rollout | Decide where the app is the official record, run a 1園・1クラス parallel trial (reviewer's advice) | Nothing distinguishes trial from official. Print/export look final. Setup checklist (Code.gs:431-442) has 6 items that are all "done" right after setup. | No 試行/正式 state, no go-live gate, no check of approver coverage, policy acknowledgement, data-sheet sharing, deploying account. |
| Daily/weekly | See which facility is behind (未提出・確認の滞留) | `Dashboard.overview` (Oversight.gs:309-351): monthly counts; `waiting` = all `submitted`, no age; Mon–Fri fixed (320-325); no per-class gaps; admin's home `counts.review` counts every facility because admin has `approve` (Records.gs:565, Auth.gs:78). | No aging, no drill-down, no holidays, no "who is it stuck on", noise for admin. |
| On any accident | Know immediately about 受診・重大事故, track 自治体への報告 and 再発防止策 | `INCIDENT_LEVELS` has 3 levels (Config.gs:175). `Notify.submitted` mails only facility leader/director, only on submit (Export.gs:656-680). hq/admin are never mailed. | 本部 learns late; no 第1報/第2報 tracking; no corp register of 対応状況. |
| 入職・異動・退職 | Give/remove access; hand over unfinished work | `master.user` status 停止 or `master.delete` (Master.gs:145-226) only blocks `Auth.context` (Auth.gs:96-100). `Exporter.share` (Export.gs:42-57) grants per-person Drive access with **no registry**; nothing revokes. Doc writers can re-share (`setShareableByEditors` never called, Export.gs:359-370). Mask skips deleted users (Ai.gs:662) and uses only the current `facilityId`. | **Reviewer #3b.** Former staff keep Drive access; drafts orphaned; former staff names stop being masked. |
| Quarterly | 権限の棚卸し (who can see what) | No screen. `canView` = facility only (Auth.gs:116-118); `classIds` never limits reading. README §4 describes roles in prose only. The Auth.gs header says the DB sheet "is not shared with staff", but nothing checks it. | **Reviewer #3a.** Cannot verify, cannot evidence a review. |
| Any time | AI governance: what was sent, cost, policy | `materials.save` auto-summarises unmasked (Master.gs:382-393). Images/PDF/audio unmasked. Only switch: `useAudioAI`. `Logs.ai` stores tokens but not whether media/unmasked content left the corp; log `facilityId` is client-supplied in refine/transcribe/extract (Generate.gs:225, 271, 306). No record that staff read the AI policy. | **Reviewer #2** from the corp side; no evidence for the owner's "privacy by policy" decision. |
| Yearly (監査) | Hand 行政 the records of a facility/年度 with who approved what | `export.bulk` ≤100/PDF, ≤30 ZIP (Export.gs:20-21), one request at a time, 6-min limit; CSV column 確認した人 ignores status (Export.gs:550). | No resumable batch pack, no index, no completeness list. |
| Yearly (年度更新) | 進級, クラス替え, 担任の付け替え, archive old year | Classes have no year; `Records.className(classId)` renders the current class name for old records; staff `classIds` edited one by one. `記録`/`記録の内容` are single sheets read in full by every list/counts/boot (`Db.all('records')`, Records.gs:133, 557). | Old records relabel when a class is renamed; performance and the 10M-cell limit degrade within 1-2 years at 10 facilities. |
| Always | Backups, 法人標準書式 | No backup job; no triggers (`ScriptApp.newTrigger` never used; scope `script.scriptapp` absent from appsscript.json). Templates: `duplicate` (Templates.gs:248-256) does not record the source → no diff vs 法人の書式. | No recovery point other than Sheets version history; cannot see how far each 園 drifted from the 法人標準. |
| Closing a facility | Keep its records for the 保存期間 | `active=false` drops the facility from `activeFacilityIds` (Auth.gs:32-36) → records vanish for everyone, admin and auditor included. | Retention breach risk. |

---

## 1. Design principles for this lens

1. **The app must say what is official.** A facility/class is either 試行中 (paper is official) or 正式運用 (from a date). Every screen, print and export shows it. This is the reviewer's rollout made explicit.
2. **One place decides access, and the corp can see it.** `Access.canView/canEdit` is the only gate for record data; the 見える範囲の一覧 screen is computed by the same functions, so what HQ sees is what the server enforces.
3. **Access ends when the job ends.** Every Drive share is written to a ledger with an expiry; stop/move/leave revokes it; a nightly sweep catches the rest.
4. **Privacy by policy, with evidence.** Nothing restricts what staff type (owner decision). The corp chooses which AI features exist, the app records that each person read the policy (versioned), and the AI log records what kind of content left unmasked.
5. **Nothing is lost.** Closing a facility, archiving a year, deleting a person never removes records; everything stays readable to hq/admin/auditors for `retentionYears`.
6. **Only what GAS does reliably.** Long work is chunked into resumable client-driven steps (< 4 min each) or night jobs with a status panel and a manual fallback. No Admin SDK, no Groups, no Calendar scope.
7. **Keep the crayon UI and the 保育士 wording.** New chips reuse existing tokens (`.chip.*`); every status uses text + icon, not colour only; 44px targets; 16px inputs; tables collapse to cards at 390px (the e2e `shot()` overflow check covers it).

---

## 2. Spec items

| id | P | title |
|---|---|---|
| HQ-01 | P0 | 試行と正式運用を分ける（園・クラスごと）＋ 正式運用の準備チェック |
| HQ-02 | P0 | ドライブ共有の台帳と、期限・回収 |
| HQ-03 | P0 | 見える範囲を1か所で決める（クラス単位・本部と管理者の権限の整理） |
| HQ-04 | P0 | 見える範囲の一覧（権限の棚卸し）と自動の安全チェック |
| HQ-05 | P0 | 異動・休職・退職の手続き（共有の回収・書きかけの引き継ぎ・名前の置き換えの継続） |
| HQ-06 | P0 | AIに送るものを法人で決める（機能ごとの設定・資料は保存だけが基本・送った内容の種類を記録） |
| HQ-07 | P0 | 「AIの利用ルール」を読んだ記録（版ごと） |
| HQ-08 | P0 | 記録を失わない：利用を終えた園は読み取り専用で残す・保存年数・園の削除の制限 |
| HQ-09 | P0 | 役割×読み取り口の自動テストと、実アカウントの確認表 |
| HQ-10 | P1 | 法人の状況ボード（未提出・確認の滞留・確認する人がいない・保育日と休園日） |
| HQ-11 | P1 | 事故・ヒヤリハットの法人台帳と、重大事故の自治体報告の期限管理 |
| HQ-12 | P1 | 監査の資料づくり（園×年度の一括書き出し・目次・抜けの一覧、途中から再開） |
| HQ-13 | P1 | 法人標準書式の配布と、園ごとの違い・取り込み |
| HQ-14 | P1 | AI利用のレポートと費用の目安・上限の知らせ |
| HQ-15 | P1 | 年度の切り替え（進級・担任の付け替え・クラス名の記録） |
| HQ-16 | P1 | データの大きさの見守りと、年度ごとの保管庫 |
| HQ-17 | P1 | 毎晩の自動処理（バックアップ・共有の期限切れ・まとめメール） |
| HQ-18 | P1 | 権限や大事な設定が変わったら管理者全員に知らせる |
| HQ-19 | P2 | 理事会・本部会議向けの月のまとめ |
| HQ-20 | P2 | 保存年数を過ぎた記録の整理（廃棄の記録つき） |
| HQ-21 | P2 | よい実践を法人の資料に（名前を伏せて共有） |

---

### HQ-01 (P0) 試行と正式運用を分ける ＋ 正式運用の準備チェック

**Why:** The reviewer says the app is fine for drafts but too early for official records, and recommends a 1園・1クラス parallel trial. Today a trial diary prints exactly like an official one, the dashboard mixes trial and live data, and the setup checklist cannot tell whether a facility is ready.

**Data (Db.header adds columns automatically, Db.gs:63-93):**
- `園` (facilities): `mode` 運用の段階 (`trial` 試行中 / `live` 正式運用 / `closed` 利用を終えた), `liveFrom` 正式運用の開始日, `trialClassIds` 試行するクラス (empty = all), `checks` 確かめたこと (json `{key:{by,name,at,note}}`), `closedAt`.
- Migration: rows with no `mode` → `trial`; rows with `active===false` → `closed` (see HQ-08).
- `設定`: `ownerConfirmedAt`, `ownerConfirmedBy` (manual confirmation that the deploying account is a shared corp account).

**Rule:** `official(rec) = facility.mode==='live' && rec.date >= facility.liveFrom`. Computed at render time by `Records.slim` → `official:true|false`. LDR-02's approved snapshot also stores `official` at approval time.

**Readiness (`Readiness.check(facilityId)` in a new `src/Admin.gs`; API `golive.check`):** each item `{key, label, state:'ok'|'warn'|'ng', detail, route}`.

| key | label (UI) | ok when | state if not |
|---|---|---|---|
| aiKey | AIのAPIキーが登録されている | `Ai.hasKey()` | ng |
| approvers | 書類ごとに、確認できる人がいる | `Approval.coverage(facilityId)` (LDR-01/16) has no gaps | ng, detail 「確認できる人がいない書類：月案・園だより」 |
| leaders | 園長と主任が登録されている | ≥1 active director and ≥1 active leader | warn |
| classes | 保育者の担当クラスが決まっている | every active staff has `classIds` (or `*`) | warn, lists names |
| viewScope | 見える範囲を決めた | setting `viewScope` stored explicitly (HQ-03) | ng |
| policy | 全員が「AIの利用ルール」を読んだ | all active users of the facility acked the current version (HQ-07) | warn 「まだ読んでいない人：3人」 |
| dataPrivate | データのスプレッドシートとフォルダが職員に共有されていない | `Access.securityChecks()` (HQ-04) | ng |
| admins | 管理者が2人以上いる | ≥2 active admins | warn |
| owner | アプリを動かすアカウントが法人の共用アカウント | `ownerConfirmedAt` set (manual; shows `Session.getEffectiveUser()` email) | warn |
| auditor | 利用記録を確認する人を指名した | existing checklist item | warn |
| template | 書式を今の用紙に合わせた | existing checklist item, per facility | warn |
| backup | 7日以内のバックアップがある | HQ-17 status | warn (「まだありません」 until HQ-17 ships) |
| device.* | 実機で確かめた：話して入力／録音／写真／A4印刷100%／iPhoneでPDF | `facilities.checks['device.mic']` etc. set by 「確かめた」 button | warn |
| account.* | 3つのアカウントで見える範囲を確かめた（HQ-09） | `checks['account.staff'|'account.director'|'account.hq'|'account.stopped']` | ng (these are the reviewer's unverified items) |

**Actions:**
- `golive.check {facilityId}`: hq (facility in scope) / admin; director read-only for own facility.
- `golive.start {facilityId, liveFrom, reasons:{key:text}}`: hq/admin. Refuses with code `NOT_READY` and `items` if any `ng`; each `warn` needs a reason. Writes `mode='live'`, `liveFrom`; `History.add` facility; `Logs.op` 「正式運用を開始」 with the checklist snapshot as detail.
- `golive.stop {facilityId, reason}` (admin): back to `trial`, op 「試行に戻す」.
- `golive.mark {facilityId, key, note}`: records a manual 「確かめた」 (any role ≥ leader for device.*; hq/admin for account.*).

**UI:**
- Facility list (`/master/facilities`, js_manage.html): chip 「試行中」 (`.chip.trial`, sky tokens) / 「正式運用 2027/01/06〜」 (`.chip.approved`-style green) / 「利用を終えた」 (gray). Button 「正式運用の準備」 → `/golive/:facilityId`.
- `/golive/:facilityId` 「正式運用の準備」 (js_admin.html): list with ✓ / ！ / × icons and text 「できています」「確かめてください」「このままでは始められません」, each with a 「直しにいく」 link (route). Bottom: date picker 「正式運用をはじめる日」, button 「この園の正式運用をはじめる」 (disabled while any ×).
- Editor head (js_editor.html `renderHead`) when `official===false`: muted note 「試行中の記録です（正式な記録は紙の帳票です）」.
- print.html: footer line 「試行中の記録です。正式な記録は紙の帳票です。」 + small chip 「試行」 top-right, on every print style (sheet/letter/newsletter/form/paste). Combines with LDR-05's 「確認前」/「下書き」 watermark; 試行 never replaces it.
- Export.gs `writeRecord`: same line under the title; `baseName` suffix `_試行`; `listRows` new column 「正式な記録」 (はい/いいえ).
- Home (admin/hq): card 「試行中の園：さくら保育園（うさぎ組）」 with link to `/golive/:id`.
- Dashboard (HQ-10) counts expectations only for `trialClassIds` in trial facilities and labels them 「試行中」.

**Acceptance (dev/test-server.js):**
- New facility → `mode==='trial'`; `records.get` of its diary → `official:false`; `export.record {format:'docx'}` text contains 「試行中の記録です」 and file name ends `_試行.docx`.
- `golive.start` on f2 (no approvers) → `NOT_READY`, items include `approvers` ng; on f1 after marking account.* checks and choosing viewScope → ok; op log 「正式運用を開始」.
- A diary dated before `liveFrom` stays `official:false`; one on/after → `true`.
- staff/leader/director calling `golive.start` → FORBIDDEN; hq with scope f2 on f1 → FORBIDDEN.
- e2e shots `pc_golive_checklist`, `phone_golive_checklist`, `print_diary_sheet_trial` (footer present).

**Risks:** Must never block daily work (trial mode disables nothing). Wording must read as a corp decision, not as "the app is unreliable".

---

### HQ-02 (P0) ドライブ共有の台帳と、期限・回収

**Why:** Reviewer #3b. Every Drive share is permanent and unrecorded. Five call sites share files (map §4): `toDoc` (writer), `archive`/autoArchive (reader), `openSaved` (reader), `saveTemp` (reader, 14 days but cleaned only when another export runs), `Audit.exportSheet` (reader; contains raw AI inputs).

**Data:** new table `shares` sheet 「共有の台帳」 (not partitioned; a few thousand rows a year):
`id, fileId, fileName, kind (doc|pdf|temp|auditSheet|auditPack|report), recordId, facilityId, email, role (reader|writer), permissionId, grantedAt, grantedBy, reason (開いた／保管した／自動で保管／書き出し／監査資料), expiresAt, lastUsedAt, state (active|revoked|expired|gone|failed), revokedAt, revokedBy, revokeReason, note`.
Settings: `shareDays` 「ドライブのファイルを開けるようにしておく日数」 default 30 (applies to reader and writer shares; 0 = 期限なし, not recommended).

**Server (new `src/Shares.gs`):**
- `Shares.grant(fileId, email, role, meta)` replaces the body of `Exporter.share` (keep `Exporter.share` as a thin wrapper so call sites stay):
  - skip owner / existing editor as today (`hasEditAccess`, Export.gs:60-69);
  - `Drive.Permissions.create({role, type:'user', emailAddress, expirationTime?}, fileId, {sendNotificationEmail:false, supportsAllDrives:true, fields:'id'})`. `expirationTime` is best-effort: try with it, and on an error mentioning expiration retry without it (Drive's rules on which files/roles accept expiry are not guaranteed; the ledger + sweep is the real control);
  - upsert ledger row by (fileId, email): new row or refresh `expiresAt`/`lastUsedAt`.
- `toDoc`: after creating the Doc, `DriveApp.getFileById(id).setShareableByEditors(false)` so the writer cannot re-share.
- `Shares.revoke(rows, reason, ctx)`: `Drive.Permissions.remove(fileId, permissionId, {supportsAllDrives:true})`; if `permissionId` is missing, `Drive.Permissions.list(fileId,{fields:'permissions(id,emailAddress,role)'})` to find it; fallback `DriveApp.getFileById(fileId).removeViewer/removeEditor(email)`. 404/not found → `gone`; other errors → `failed` + entry in admin issues (reuse `Exporter.noteIssue` pattern with key `SHARE_ISSUES`). Idempotent.
- `Shares.revokeFor({email, facilityIds?, recordId?}, reason, ctx, budgetMs)`: selects active rows, revokes until the time budget (default 20 s inside a user action, 4 min in a job step); returns `{done, remaining}`. Remaining rows are marked `state='revoking'` and finished by `shares.step` (client loop) or the nightly job (HQ-17).
- `Shares.sweep(budgetMs)`: expired rows → revoke (`expired`); temp files past 14 days → `Exporter.trash` + `gone` (moves the cleanup out of `tempFolder()`'s opportunistic loop, which stays as a fallback).
- `Shares.scan(step)`: one-time backfill for shares made before the ledger. Walks `ほいくAIのファイル` subfolders (`書類`, `ダウンロード用（一時）`, `利用記録の書き出し`) with `Drive.Files.list({q:"'<id>' in parents and trashed=false", fields:'nextPageToken,files(id,name,mimeType,permissions(id,emailAddress,role,type))', pageSize:100, pageToken})`; page token kept in Props `SHARE_SCAN`; inserts rows with `reason='以前の共有（台帳を作る前）'`, `expiresAt=now+shareDays`; any `type:'anyone'|'domain'` permission → flagged ng in HQ-04 checks.
- Hooks: `Master.transition` (HQ-05), `Master.remove` users, `Records.remove` (revoke shares of that record's files for everyone except the deleting user), `Audit.exportSheet` (kind `auditSheet`).
- `openSaved` keeps working after expiry: it re-checks `canView` and re-grants (new row), so legitimate users are never locked out.

**API:** `shares.list {email?, facilityId?, state?}` (admin; hq for scope), `shares.revoke {ids}` (admin/hq), `shares.step` (finish queued revocations), `shares.scan {restart?}` (admin).

**UI `/shares` 「ドライブの共有」** (js_admin.html; nav under 設定 for admin/hq):
- Summary chips: 「開けるようになっている共有 124件」「止めた職員に残っている共有 3件」(red, `.chip.returned`) 「期限切れを待つ共有 18件」.
- Filters: 人 / 園 / 状態. Table → cards on phone: ファイル名, 書類, 人, 権限（見る／直す）, いつから, いつまで, 状態, button 「共有を外す」.
- Button 「止めた職員・異動した職員の共有をすべて外す」 (progress 「ドライブの共有を外しています（12件中 8件）」).
- Note 「ダウンロードしたファイルや印刷した紙は、アプリでは回収できません。」
- First visit when the ledger is empty: 「今までの共有を調べる」 → runs `shares.scan` in steps.

**Mock (dev/gas-mock-drive.js):** `Drive.Permissions.create` returns `{id}`; implement `list`, `get`, `remove` (whitelist already has them, dev/gas-api.json); `File.removeViewer/removeEditor/getViewers/setShareableByEditors/isShareableByEditors`; `Drive.Files.list` supporting `'<id>' in parents` and the `permissions` field; a fake clock hook (`g.state.now`) for expiry tests.

**Acceptance:**
- staff `export.open {kind:'pdf'}` → ledger row `active` with `permissionId`, `expiresAt = +30d`; `g.drive.peek(id).shares` has staff.
- admin stops staff (`master.transition kind:'stop'`) → response `{revoked:n, remaining:0}`; rows `revoked`; `peek().shares` no longer has staff; op log 「ドライブの共有を外した（停止）」.
- staff moved f1→f2 → only f1 file shares revoked.
- `toDoc` → `isShareableByEditors()===false`.
- revoke on a file deleted in Drive → `gone`, no exception.
- fake clock +31 days → `Shares.sweep` revokes; temp file trashed after 14 days.
- `shares.scan` finds a permission created directly through `Drive.Permissions.create` in the test and inserts one row; re-running does not duplicate.
- staff calling `shares.*` → FORBIDDEN.
- e2e `pc_shares_list`, `phone_shares_list`.

---

### HQ-03 (P0) 見える範囲を1か所で決める

**Why:** Reviewer #3a. `Auth.canView` (Auth.gs:116-118) checks only the facility; `classIds` limits editing only (Auth.gs:125). Read paths each re-implement the facility filter (`Records.list` 133, `Records.counts` 557, `Dashboard.overview` 316, `Exporter.collect` 445, `Records.asText`, `suggestRefs`, `Restore.trash` via list). hq has `editOthers` (Auth.gs:87) and edits reset records to draft; admin sees and approves everything.

**Settings (`SETTING_DEFS`):**
- `viewScope` 「保育者が見られる記録の範囲」: `class` = 「担当クラスの日誌・週案・月案と、園全体の書類（おすすめ）」 / `facility` = 「同じ園のすべての記録（今までと同じ）」. Default for new installs `class`. Readiness item `viewScope` stays ng until the value is stored explicitly by an admin.
- `hqEdit` 「本部・経営の人が園の記録を直せる」 default FALSE.

**Doc types:** `DOC_TYPES[k].visibility`: `class` for diary, weekly, monthly (and staff lens's future individual/growth types); `facility` for notice, newsletter, event, minutes, incident (園全体で再発防止を学ぶ), custom.

**Users:** `classIds='*'` = 「すべてのクラス（フリー・延長保育・看護師など）」 (staff lens S5 agrees). `Master.saveUser` rejects class ids outside the user's facility (today it accepts any string).

**Rule (`Access` module, added to Auth.gs and exported as `Access`):**
```
canView(ctx, rec) =
  rec && ctx.readFacilities ∋ rec.facilityId              // HQ-08 adds closed facilities here
  && ( viewScope==='facility' || DOC_TYPES[rec.docType].visibility==='facility'
       || role ∈ {leader, director, hq, admin}
       || rec.createdBy===ctx.email || !rec.classId
       || ctx.classIds ∋ '*' || ctx.classIds ∋ rec.classId )
canEdit(ctx, rec) = canView && rec.facilityId ∈ ctx.facilities (writable)
  && ( rec.createdBy===ctx.email || (ctx.can.editOthers) || ctx.classIds ∋ rec.classId || ctx.classIds ∋ '*' )
visibleRecords(ctx, filter) = Db.all('records').filter(canView ∧ filter)   // the one list used everywhere
```
- `can.editOthers` for hq = `Settings.bool('hqEdit')`.
- **Admin record scope:** admin's record facilities = `parseScope(u.scope)` when `u.scope` is set, else all (backward compatible). Management rights (users, facilities, settings) stay corp-wide. This lets a corp give the IT person admin rights without record content (`scope` = 「担当する園なし」). The user form shows 「担当する園」 for admin too (js_manage.html:496 shows it only for hq today).
- Admin approval is removed by LDR-01 (`approveScope`); HQ-03 relies on it and does not re-specify it.

**Refactor every read path to `Access`:** `Records.list/get/review/counts/suggestRefs/asText`, `Exporter.collect/listRows/openSaved/record/toDoc/toPdf`, `Print.page`, `Restore.list/trash`, `Dashboard.incidents` items (aggregates remain facility-level for dashboard roles), staff S5 handover, consult context refs.

**UI:**
- Settings card 「見える範囲」 (js_admin.html): radio for `viewScope` with the two labels above, sub-text 「延長保育やフリーの先生は、職員の画面で『すべてのクラス』を選んでください。」; checkbox for `hqEdit`.
- User form: class picker gains 「すべてのクラス」.
- A record opened by URL without rights → existing FORBIDDEN text 「この記録を見る権限がありません。」.

**Acceptance (see HQ-09 for the full matrix):**
- `viewScope=class`: staff(usagi) `records.list` has no risu diary; `records.get` risu diary → FORBIDDEN; `export.bulk {preset:'monthDiary'}` includes only usagi; `export.list {docType:'diary'}` excludes risu rows; `ai.draft {refs:[{kind:'record', id: risuDiary}]}` → FORBIDDEN; `history.list` risu → FORBIDDEN; risu incident visible.
- staff with `classIds:'*'` sees risu diary. leader sees all.
- `viewScope=facility` restores today's behaviour (existing tests pass unchanged).
- `hqEdit` FALSE: hq `records.save` on an f1 diary → FORBIDDEN; `records.get` ok.
- admin with `scope:'F2'` → `records.list` excludes f1; `settings.get` still ok.

**Risks:** 延長保育/フリー lose context unless given `*` → setting text and HQ-04 flag 「保育者で担当クラスが空」. Performance: `canView` stays O(1) per row.

---

### HQ-04 (P0) 見える範囲の一覧（権限の棚卸し）と自動の安全チェック

**Why:** The reviewer could not verify per-account visibility; a 社会福祉法人 needs a periodic 権限の棚卸し as evidence under its 個人情報保護規程. The DB spreadsheet must not be shared directly (the whole access model depends on it), but nothing checks this.

**Server (`Access` in Auth.gs + `src/Admin.gs`):**
- `access.matrix {facilityId?}` (admin: all; hq: scope; director: own facility, read-only): per user (active, pending, stopped, recently deleted): `name, email, role, facility, classes, status, view: [{facilityId, level:'all'|'classes'|'facility-docs'|'none', classes:[...]}], edit, approve (from LDR approveScope/eligible), audit (auditScope), manageUsers, settings, sharesActive (HQ-02), policyAck (HQ-07), lastSeenAt, flags:[...]`.
- Flags: 「停止中なのに共有が残っている」, 「保育者で担当クラスが空（園全体の書類だけ見られます）」, 「90日以上使っていない」, 「本部・管理者で範囲が『すべての園』」, 「利用記録を確認できる」, 「30日以内に役割や範囲が変わった」 (from history), 「管理者が1人だけ」 (corp-level).
- `access.preview {email}`: builds the target's context with `Auth.build(userRow)` (no impersonation, no content) and returns counts: per facility × docType × class → 見られる／直せる／確認できる. Logged 「見える範囲を確かめた」.
- `access.checks`: `DriveApp.getFileById(DB_ID)` and `Folders.root()`: `getSharingAccess()` must be `PRIVATE`, `getEditors()`/`getViewers()` must be empty (owner excluded). Each extra person → ng 「データのスプレッドシートが ○○ さんに共有されています。アプリの見える範囲が守られません。共有を外してください。」 with a link to the file. Also flags `anyone/domain` permissions found by `shares.scan`.
- `access.reviewed {note}` (admin/hq): Logs.op 「権限の棚卸しをした」 with a summary snapshot (counts per role, flags); settings `accessReviewedAt`, `accessReviewedBy`.
- `users.lastSeenAt` updated by `Page.boot` at most once a day per user (compare date; one `Db.update`).

**UI `/access` 「見える範囲の一覧」** (nav under 設定, `show: can('manageUsers')`):
- Top: 「最後の棚卸し：2026/09/01（管理 次郎）」 or 「まだ棚卸しをしていません」; safety check card (✓/×); button 「この内容で確かめました（棚卸し）」.
- Filters: 園 / 役割 / 気になる点だけ.
- Rows (cards on phone): 名前・役割・所属; chips 「見る：うさぎ組」「見る：園のすべて」「見る：2園」; 「直す」「確認する」「利用記録」; flags in warn chips; tap → drawer 「この人に見えるもの」 (preview counts table) and links 「職員の画面で直す」「共有を見る」.
- 「Excelに書き出す」 via the existing export pipeline (xlsx/csv) for 監査.
- Home card for admin when `accessReviewedAt` is older than 90 days: 「権限の棚卸しから3か月たちました」.

**Acceptance:**
- admin `access.matrix`: staff → view `[{f1, 'classes', [usagi]}]`; leader → `[{f1,'all'}]`; hq → f1 and f2; staff2 → `[{f2,'facility-docs'}]` + flag 担当クラスが空.
- `access.preview {email: staff}` → diary visible only for usagi.
- director for staff2 (f2) → FORBIDDEN; staff → FORBIDDEN.
- mock DB file with an extra viewer → `access.checks` ng; clean → ok.
- `access.reviewed` writes op log and settings; readiness/home card disappears.
- e2e `pc_access_matrix`, `phone_access_matrix` (no horizontal overflow).

---

### HQ-05 (P0) 異動・休職・退職の手続き

**Why:** Reviewer #3b plus everyday HR reality. Today: a status select (js_manage.html:494) and delete. No Drive revocation; drafts of a moved/leaving person become invisible to them and nobody is told; `classIds` keep ids of the old facility; `Mask.build` skips deleted users (Ai.gs:662) and uses only `u.facilityId`, so names of former or moved staff are sent unmasked when old records are used as AI references.

**Data:** `職員`: `movedAt`, `leftAt`, `pastFacilityIds` (comma list), `lastSeenAt` (HQ-04), `policyAckAt/Version` (HQ-07). `記録`: `handover` 引き継ぎ (bool), `handoverNote`.

**Server `Master.transition {email, kind:'move'|'stop'|'leave'|'resume', facilityId?, classIds?, note}`:**
- Same permission rules as `saveUser` (director: staff/leader of own facility; hq: ≤ director in scope; admin: all; only admin can `resume` a stopped user, as today Master.gs:163-165).
- `move`: set facilityId, `pastFacilityIds += old`, `classIds` = new (validated), `movedAt`. `stop`: status 停止. `leave`: `deleted=true`, `leftAt`.
- Then `Shares.revokeFor({email, facilityIds: old facility (move) | all (stop/leave)})` (HQ-02).
- Handover: records with `createdBy=email`, status ∈ {draft, returned}, facility = old → `handover=true`; `Notify.handover` mails the facility's director and leaders 「○○さんの書きかけの書類が3件あります。アプリの『引き継ぎが必要な書類』から開いてください。」; `Records.counts.handover` for approvers; home today-strip shows 「引き継ぎが必要な書類（3）」. Submitted records stay in the review queue unchanged. `createdBy` is never rewritten (audit trail).
- `Mask.build(facilityIds)`: include users whose `facilityId` or `pastFacilityIds` intersect, including stopped and deleted users while `leftAt` is within `retentionYears` (HQ-08); include hq/admin users always.
- Returns `{revoked, remaining, handover}`.

**UI (js_manage.html user list/editor):** replace the raw status select with buttons 「異動する」「利用を止める（休職など）」「退職する」, and for admins on stopped users 「利用を再開する」. Each opens a confirm dialog that previews the effects (`master.transition` with `dryRun:true`):
- 「さくら保育園の記録は見られなくなります。」
- 「ドライブで共有しているファイル 4件の共有を外します。」
- 「書きかけの書類 2件（下書き1・差し戻し1）を、さくら保育園の園長・主任に引き継ぎます。」
- 退職: 「名前は、過去の記録に残るため、AIに送る前の置き換えに引き続き使います。」
Buttons 「異動する」/「止める」/「退職の手続きをする」 and 「やめる」.
- Add-user (onboarding) gets a checkbox 「アプリの案内をメールで送る」 (default on): `Notify.welcome` with app URL, how to open (separate tab for mic), and link to the AI policy.

**Acceptance:**
- `master.transition {kind:'move'}` staff f1→f2: `classIds` has no f1 class; f1 shares revoked; staff's f1 draft `handover:true`; director `home.counts.handover===1`; one mail to director+leader.
- `dryRun:true` returns the same counts and changes nothing.
- After `leave`, an `ai.draft` (as leader) whose input contains 「先生 一郎」 is sent with `[職員` (check `g.state.aiCalls`).
- director moving an hq user → FORBIDDEN; director resuming a stopped user → FORBIDDEN (existing rule kept).
- e2e `pc_user_move_dialog`, `phone_user_stop_dialog`.

---

### HQ-06 (P0) AIに送るものを法人で決める

**Why:** Reviewer #2, corp side. The staff lens (S4) designs the per-action chooser; this item gives the corp the switches, enforces them on the server, and makes the AI log say what kind of content left unmasked.

**Settings (`SETTING_DEFS`, card 「AIに送るもの」 in /settings):**

| key | label | values (default first) |
|---|---|---|
| `ai.summary` | 資料をAIで要約する | `ask` 保存するときに選ぶ / `off` 使わない |
| `ai.vision` | 写真・PDFの文字をAIで読む | `ask` 読むときに選ぶ / `ocr` AIに送らずドライブで読む / `off` 使わない |
| `useAudioAI` (existing, relabelled) | 録音をAIで文字にする（音声はそのまま送られます） | TRUE / FALSE |
| `ai.consult` | AIに相談 | TRUE / FALSE |
| `ai.template` | 用紙の写真から書式を作る | TRUE / FALSE |
| `ai.import` | 名簿をAIで読み取る（名前はそのまま送られます） | TRUE / FALSE |
| `maskNames` (existing) | 名前を記号に置き換えてから送る | TRUE |

- Nothing restricts what staff type (owner decision); the corp only decides which AI features exist.
- Server guard `AiPolicy.assert(feature)` at every entry point (`Generate.extract`, `Generate.transcribe`, `Materials.save`, `Consult.send`, `Templates.aiPropose`, `Master.aiImport`) → code `AI_OFF` 「この機能は、法人の設定で使わないことになっています。」. `boot.settings.ai` carries the values so the client hides or greys the buttons.

**Materials (`Materials.save`, Master.gs:382-393):** AI only when `p.aiSummary===true` and `ai.summary!=='off'`; prompt built with `Mask.build([facilityId])` (or all scope facilities for `ALL`), `Mask.apply` before, `Mask.restore` after; log `masked`. Without the flag: `summary` = the user's text or the first 120 characters. Client (js_manage.html:620-621): stop blanking `summary` on text change; buttons 「保存する」 and 「AIで要約して保存」 (S4 wording); overlay 「AIで要約しています（名前は記号に置き換えて送ります）…」.

**Extract:** `ai.extract` takes `mode:'ocr'|'ai'`; with `ai.vision='ocr'` the server forces OCR (`Files.convertToText` for PDFs and images); `off` refuses mode `ai`.

**AI log (`aiLog` new columns):** `sent` 送った種類 (`text`, `image`, `pdf`, `audio`, comma list), `maskMode` 名前の置き換え (`あり` / `設定でオフ` / `対象外（写真・音声）`), `files` 件数. `Ai.chat`/`Ai.transcribe` return `sentKinds`; `Logs.ai` writes them.

**Attribution:** `Generate.refine/transcribe/extract` use `p.facilityId` only after `Auth.assertFacility`, else `ctx.facilityId`; `Logs.ai/op` drop a `facilityId` outside `ctx.readFacilities` and log the user's facility instead. (Same fix appears in S4.)

**Audit list:** chip 「写真をそのまま送信」「音声をそのまま送信」「名前の置き換えなし」 on rows (js_admin.html audit table).

**Acceptance:**
- `materials.save` without `aiSummary` → `g.state.aiCalls.length` unchanged; summary = first 120 chars.
- with `aiSummary:true` and text 「山田 はなちゃんが…」 → the request body contains `[子ども` and not 「山田」; stored summary contains the real name.
- `ai.vision='ocr'` → `ai.extract` of an image makes no AI call; `'off'` + `mode:'ai'` → `AI_OFF`.
- `ai.consult=false` → `consult.send` → `AI_OFF`; boot shows the flag.
- staff (f1) `ai.refine {facilityId: F2}` → FORBIDDEN; normal call logs `facilityId===F1`.
- aiLog row of an image extract: `sent==='image'`, `maskMode==='対象外（写真・音声）'`.
- e2e `pc_settings_ai_send`.

---

### HQ-07 (P0) 「AIの利用ルール」を読んだ記録

**Why:** The owner chose privacy by notice/policy, not by restricting input. A formal rollout needs evidence that each person was told. Today the policy is just shown on /help and next to inputs.

**Data:** `職員.policyAckAt`, `policyAckVersion`; settings `aiPolicyVersion` (number; `AppSettings.save` increments it when `aiPolicy` text changes; the default text counts as version 1); `policyAckRequired` default TRUE.

**Behaviour:**
- Boot sends `user.policyAckVersion` and `settings.aiPolicyVersion`. If they differ, the client shows a modal on the first AI action (not on app open, so reading/printing is never blocked): title 「AIの利用ルール（第3版）」, the policy text, buttons 「読みました」 and 「あとで」. 
- API `policy.ack {version}` → user row update; `Logs.op` 「AIの利用ルールを読みました（第3版）」.
- Server guard in `AiPolicy.assert`: if required and not acked → code `POLICY_ACK` 「AIを使う前に、法人の『AIの利用ルール』を読んでください。」; the client's `call()` error handler opens the modal and retries once after ack.
- `access.matrix` (HQ-04) shows 「ルール：第3版を読んだ（11/02）」 or 「まだ」; readiness item `policy` (HQ-01).

**Acceptance:** new staff `ai.draft` → `POLICY_ACK`; after `policy.ack {version:1}` → ok; admin edits `aiPolicy` → version 2 → staff `ai.draft` → `POLICY_ACK` again; `records.save` and `export.record` never require ack. e2e `phone_policy_ack_modal`.

---

### HQ-08 (P0) 記録を失わない

**Why:** Setting a facility `active=false` hides its records from everyone, admin and auditors included (Auth.gs:32-36, 50-59; `Audit` scope uses the same list). A 保育所 must keep records for the period its 自治体 sets (commonly 5 years after the record is completed). `Master.remove` can soft-delete a facility that still has records.

**Design:**
- `Auth.build` returns `facilities` (writable: mode ≠ closed) and `readFacilities` (adds `closed` facilities in the user's scope; for hq/admin/auditors only). `Access.canView` uses `readFacilities`; every write uses `facilities` → closed facility = read-only: 「この園は利用を終えています。記録は見ることだけできます。」 (code `CLOSED`).
- `auditFacilities` include closed facilities in `auditScope`.
- Migration: `active===false` → `mode='closed'`; `publicFacilities` (registration list, Code.gs:142-146) excludes closed.
- 「利用を終える」 (`golive.close {facilityId, reason}`, hq/admin): requires no active staff left (or lists them with a link to HQ-05 moves); op log.
- `Master.remove` for facilities with any record → `HAS_RECORDS` 「記録が残っている園は削除できません。『利用を終える』を選んでください。」
- Settings `retentionYears` 「記録を残す年数（完結した年度の翌年度から数えます）」 default 5, note 「自治体の条例や法人の規程に合わせてください」. Used by HQ-05 (mask), HQ-16 (archive never deletes), HQ-20 (disposal, P2).
- Staff lens S9 ひとことメモ (working notes): `memoKeepDays` 「ひとことメモを残す日数」 default 60; memos are not records; nightly job (HQ-17) deletes expired memos; AI log rows keep what was sent.

**Acceptance:** f2 set closed → staff2 `records.save` → `CLOSED`; admin `records.list {facilityId:F2}` returns its records with `closed:true`; admin `records.save` on f2 → `CLOSED`; hq auditor `audit.search {facilityId:F2}` returns rows; `master.delete facilities F1` → `HAS_RECORDS`; register screen no longer lists f2.

---

### HQ-09 (P0) 役割×読み取り口の自動テストと、実アカウントの確認表

**Why:** The reviewer lists access as unverified with real accounts. Code-level confidence comes from a table-driven test over every read path; field confidence comes from a short, recorded real-account check.

**Test harness (dev/test-server.js):**
- Seed additions (dev/seed.js): `staffAll` (f1, `classIds:'*'`), `hqF1` (hq, scope f1, not auditor), `itAdmin` (admin, `scope:''`), plus records: usagi diary, risu diary, f1 incident (risu), f1 minutes, f2 diary.
- `ACCESS_MATRIX`: for each user × each action that returns record data — `records.list`, `records.get`, `records.review`, `home.counts`, `records.refs`, `ai.draft` (refs), `export.record`, `export.bulk`, `export.list`, `export.open`, `records.doc`, `history.list`, `trash.list`, `dash.incidents`, `Print.page` (doGet `?page=print&id=`), consult context — assert the exact visible id set or FORBIDDEN. Run once with `viewScope=class` and once with `facility`.
- Stopped user: every API → `STOPPED`; Drive shares revoked (HQ-02).
- Static guard: read `src/*.gs`, find `Db.all('records'`, `Db.get('records'`, `Db.getMany('records'` and fail if a call site is outside an allowlist (Access, Records internals that then call canView, Dashboard aggregates, archive), so later code cannot bypass `Access`.

**Real-account check (README section 「本番の前に：アカウントを分けて確かめる」 and readiness items `account.*`):**

| account | do | expect |
|---|---|---|
| 保育者（うさぎ組） | 「記録をさがす」で日誌を見る／りす組の日誌のURL（#/record/ID）を開く | うさぎ組だけ出る／「この記録を見る権限がありません」 |
| 園長 | 同じ操作 | 全クラスが出る |
| 本部（担当1園） | 「記録をさがす」「園の状況」 | 担当の園だけ |
| 停止した職員 | アプリを開く／前に開いたPDFのリンクを開く | 「利用が止められています」／ドライブで「アクセス権が必要です」 |

Each row has a 「確かめた」 button on `/golive/:id` (`golive.mark`) storing who/when.

**Acceptance:** the matrix test and static guard exist and pass; README section present; `/golive` shows the four account items.

---

### HQ-10 (P1) 法人の状況ボード

**Why:** HQ's daily question is "which facility needs a call today?". `Dashboard.overview` gives monthly totals only.

**Data/settings:** `園.openDays` 保育する曜日 (default `月火水木金`, option 土); corp `closedDates` 「休園日（年末年始など。1行に1日）」; `U.jpHolidays(year)` rule-based (fixed days, ハッピーマンデー, 春分・秋分 by the standard formula valid to 2099, 振替休日, 国民の休日) with a unit test against a known year; due rules `DUE_RULES` shared with staff lens S8 (weekly plan by Friday, monthly by 25th).

**`dash.overview` per facility:** `mode` (HQ-01); 日誌 expected (保育日 × active or trial classes), submitted, approved, `missing:[{classId, date}]` (≤20); 週案/月案 due and missing per class; 確認待ち by age bucket (〜1日 / 2〜3日 / 4日以上, counted in 保育日 from `submittedAt`) with oldest item and `waitingOn` (route step from LDR-02/07); 差し戻しのまま3日以上; 確認する人がいない書類 (LDR coverage); ヒヤリハット count, 未確認, 再発防止策の確認待ち (LDR-12), 受診・重大 (HQ-11).

**UI:**
- `/dashboard` for hq/admin starts with 「今日、声をかけたいこと」: lines such as 「確認が4日以上止まっている書類：3件（ひまわり 2・さくら 1）」「きのうの日誌がまだ：2クラス」「確認できる人がいない書類：ひまわりこども園の月案」. Each line links to a filtered list.
- Facility table (cards on phone) with text+icon status, not colour only.
- Tap a facility → `/dashboard/:facilityId` class × day grid (shares the component of LDR-14's 朝の確認ボード; read-only for hq).
- Admin home: `counts.review` only for facilities in `approveScope` (LDR-01), so 0 by default.

**Acceptance:** with a fixture month containing a holiday, `missing` excludes it; aging buckets and `oldestWaitDays` computed in 保育日; trial facility counts only `trialClassIds`; `U.jpHolidays(2027)` equals the published list; e2e `pc_dashboard_hq`, `tablet_dashboard_facility_grid`.

---

### HQ-11 (P1) 事故・ヒヤリハットの法人台帳と、重大事故の自治体報告の期限管理

**Why:** 本部 must know at once about serious accidents and track the 自治体 reports (under the national guideline for 教育・保育施設等の事故報告, 重大事故 such as death or injury needing 30+ days of treatment are reported to the 市町村, with a 第1報 on the day or next day and a 第2報 in about a month; the corp follows its 自治体's own form and deadlines). Today only facility leaders are mailed, only on submit.

**Design:**
- `INCIDENT_LEVELS` add 「重大な事故（自治体への報告が必要なもの）」; field hint 「死亡、治療に30日以上かかるけがや病気など。くわしくは自治体の決まりを確かめてください。」 (custom templates already accept options).
- Escalation: on **save** (draft included) of an incident whose level is 受診 or 重大, once per record (`escalatedAt`): `Notify.serious` to the facility's director and leaders, hq whose scope covers the facility, and admins. Subject 「【至急】重大な事故の報告：さくら保育園」 / 「受診が必要なけがの報告：…」. Setting `notifySerious` default TRUE.
- Report tracking for 重大: record column `report` json `{first:{at,to,by}, second:{at,by}, final:{at,by}, closedAt}`; due dates from settings `seriousDue1Days` (1) and `seriousDue2Days` (30). API `incidents.report {id, step, at, to}` (director/hq/admin).
- Corp register `/incidents` 「事故・ヒヤリハットの台帳」 (director: own; hq/admin: scope): columns 発生日時・園・クラス・種類・程度・状態・再発防止策の確認 (LDR-12 `followUp`)・自治体への報告（第1報 12/02 済／第2報 期限 01/01）・経過日数; filters; CSV for 安全委員会; overdue rows top with 「期限を過ぎています」.
- Nightly job (HQ-17) mails overdue report steps.

**Acceptance:** staff saves a draft incident with level 重大 → mails to director, leader, hq, admin (exactly once; second save sends none); register returns due dates; `incidents.report` by staff → FORBIDDEN, by director → ok; overdue fixture → appears first.

---

### HQ-12 (P1) 監査の資料づくり

**Why:** 行政の指導監査 asks for a facility's records for a 年度, with who checked them. Today each export is a single request with 100/30 limits and the 6-minute cap.

**Design (shares the completeness logic with LDR-17 — one function `AuditReady.scan(facilityId, fy, types)`):**
- Table `jobs` 「書き出しの予約」: `id, kind ('auditPack'|'archive'|'scan'), params(json), state (queued|running|done|failed|cancelled), total, done, folderId, indexId, createdBy, createdAt, updatedAt, error`.
- `pack.start {facilityId, fy, types, approvedOnly:true}` (hq/admin; director own facility): creates folder 「監査資料／さくら保育園／2026年度／作成 2027-03-02」 and an index spreadsheet; returns job id.
- `pack.step {id}`: processes the next ≤ 20 records within a 4-minute budget into monthly PDFs per type and class (`2026年度_保育日誌_うさぎ組_2026-04.pdf`), using LDR-02's approved snapshot when `approvedOnly`, else current content with 「確認前」; appends index rows (日付・種類・クラス・タイトル・状態・作成者・提出日時・確認した人と日時・版・確認コード・正式な記録・ファイル名). A sheet 「抜け」 lists missing diaries by 保育日 (HQ-10) and records not approved.
- Client loop on `/audit-pack` with progress 「12か月中 5か月分をつくりました」; jobs list lets a user resume after closing the tab.
- On done: folder and index shared to the requester via `Shares.grant` (kind `auditPack`, 30 days); op log 「監査の資料をつくった」.

**Acceptance:** with 5 seeded diaries: start → step until done; folder has PDF(s) and an index with 5 rows; ledger row kind `auditPack`; staff → FORBIDDEN; director for f2 → FORBIDDEN; calling `pack.step` from a fresh context after a simulated interruption continues without duplicates.

---

### HQ-13 (P1) 法人標準書式の配布と、園ごとの違い・取り込み

**Design:**
- `書式` new columns `baseId` (元にした法人の書式), `baseVersion`; `Templates.duplicate` sets them when the source is `ALL` or builtin.
- Corp-required fields: ALL-template field flag `corpLocked` (editor checkbox for `manageCorp`: 「法人で必ず使う項目（園では消せない）」); `ensureLocked` also restores corpLocked fields from the facility template's base.
- `templates.diff {id}` → `{added, removed, renamed, required, options, print:{paper, orientation}}` vs base; `templates.adopt {id}` merges base changes (adds new fields, applies corpLocked, keeps the facility's labels and print boxes), bumps version, history 「法人の書式から取り込み」.
- `/templates/corp` 「法人の書式と園の書式」 (hq/admin): docType × facility grid: 「法人の書式」/「園の書式（法人の版3から）」/「園の書式（独自）」/「標準」, badges 「法人の書式が新しくなっています」「違い 3」.
- Saving an ALL template with 「園に知らせる」 → home card for that facility's template managers: 「法人の『保育日誌』の書式が新しくなりました。違いを見る」.
- Stamp-label UI (`print.stamps`) is owned by LDR-05.

**Acceptance:** duplicate ALL diary → `baseId` set; corp adds a field → `templates.diff` shows it in `added`; `templates.adopt` adds it and keeps facility boxes; a facility save that drops a corpLocked field gets it back; the grid returns the right state per cell.

---

### HQ-14 (P1) AI利用のレポートと費用の目安・上限の知らせ

**Design:**
- `/ai-usage` 「AIの使われ方」 (admin; hq for scope): month picker; by facility × feature: 回数・失敗・トークン・名前の置き換え数・写真や音声をそのまま送った回数 (from HQ-06 columns); by model; by role (counts only; content stays in 利用記録の確認 for auditors).
- Cost estimate: setting `aiRates` (admin-entered table 「モデルごとの目安（100万トークンあたりの円）」); blank → tokens only. No hard-coded prices (they change).
- `aiMonthlyTokens` soft limit: when the month's total passes 80% and 100%, one mail each to admins (month counter in Props, approximate). Nothing is blocked (owner prefers non-restrictive).

**Acceptance:** seeded AI calls → counts by feature; image extract increments 「そのまま送った」; crossing 80% sends exactly one mail.

---

### HQ-15 (P1) 年度の切り替え

**Design:**
- `記録` new columns `className`, `facilityName` (snapshots written on create/save); display, print and export prefer the snapshot. Backfill through a `jobs` step.
- `/year` 「年度の切り替え」 (director own facility; hq/admin scope), suggested from March: (1) 新しい年度のクラス (default 「そのまま使う」 for 年齢別クラス; rename/age/count editable); (2) 子どもの進級 (map class→class, 卒園 = active false, 入園 via bulk import); (3) 担任の付け替え (staff × class checkboxes); (4) 確かめる → 「4月1日に切り替える」 (night job, HQ-17) or 「いま切り替える」.
- `year.plan` saves a draft plan; `year.apply` applies it under `Db.withLock` with History per change and one op log.

**Acceptance:** after renaming うさぎ組 to うさぎ組（3歳）, an old diary still prints 「うさぎ組」; `year.apply` moves children and updates `classIds`; director for another facility → FORBIDDEN.

---

### HQ-16 (P1) データの大きさの見守りと、年度ごとの保管庫

**Why (estimate for 10 facilities, ~60 classes):** about 15k diaries + 3k weekly + 0.7k monthly + others ≈ 20k records a year; every list, count and boot reads the whole `記録` sheet (`Db.all('records')`). Logs grow faster: every sheet is created with at least 26 columns (`createSheet`), so 10k AI calls and 30k operations a month allocate roughly 1M cells a month. A Google spreadsheet holds at most 10 million cells, so the DB reaches the limit in about a year and slows well before.

**Design:**
- Settings card 「データの大きさ」: rows per table, allocated cells vs 10,000,000, time to read 記録 (ms), number of log sheets; warn at 50% cells, 30,000 records, or > 8 s.
- Archive `archive.plan {fy}` / `archive.step` (a `jobs` kind): moves `記録`+`記録の内容` rows of fiscal years ≤ current−2, `変更履歴_YYYY` of those years, and `AI利用記録`/`操作記録` month sheets older than 13 months into 「ほいくAI（保管庫）2024年度」 in folder 「保管庫」 (never shared). Steps: mark rows with a helper column → sort so marked rows are contiguous → copy the block → verify counts → `deleteRows` on the block. Each step under the DB lock (message 「年度の整理をしています。数分間、保存できません。」), designed for the night job.
- Manifest sheet 「保管庫の目録」: fy, spreadsheet id, tables, counts, moved at/by.
- Reading: `/records` gains 「過去の年度（保管庫）」; `Records.list/get` with `fy` read the archive; records come back `archived:true` (read-only: no save/status/delete; print/export ok).

**Acceptance:** with records in two fiscal years, archiving the older one removes its rows from the main sheet, `records.list {fy}` returns them `archived:true`, `records.save` on one → `ARCHIVED`; an interrupted step re-run copies nothing twice.

---

### HQ-17 (P1) 毎晩の自動処理

**GAS facts:** time triggers need scope `https://www.googleapis.com/auth/script.scriptapp` (add to appsscript.json; the deploying account re-authorizes once, README step). Triggers run as the account that created them; creating them from the web app (executeAs USER_DEPLOYING) makes them the deployer's. Workspace accounts allow ~6 h/day of trigger runtime and ~1500 mail recipients/day.

**Design (`src/Jobs.gs`):**
- `jobs.install` (admin; button 「毎晩の自動処理を始める」) creates `nightly_` daily around 02:10 and `weekly_` Monday around 06:40 (fixed off-hour minutes); `jobs.uninstall`; status via `ScriptApp.getProjectTriggers()` and Props `JOB_STATUS {lastRun, ok, steps, errors}`. System context `{email: owner, name:'ほいくAI（自動）', role:'system'}` for logs.
- `nightly_` (stops at 5 min, resumes next night): 1) backup `DriveApp.getFileById(DB_ID).makeCopy('ほいくAI（データ）のバックアップ_2026-12-01', 'バックアップ' folder)`, keep 14 daily + 12 first-of-month, verify the copy has no editors/viewers; 2) `Shares.sweep` + queued revocations; 3) overdue 重大事故 reminders (HQ-11); 4) LDR-19 daily digest if enabled; 5) scheduled year switch (HQ-15); 6) memo expiry (HQ-08).
- `weekly_`: 「本部への週のまとめ」 mail to hq (scope) and admins: 滞留, 未提出, 重大事故, 止めた人に残っている共有, AIの使用量. Setting `weeklyDigest` default TRUE.
- Settings card 「毎晩の自動処理」: 動いています／止まっています, last run, last backup with folder link, 「いまバックアップを取る」 (`jobs.backupNow`), 「止める」.
- Fallback without triggers: when an admin opens the app and `lastRun` is older than 26 h, run `Shares.sweep` for ≤ 20 s and show 「毎晩の自動処理が止まっています」.
- Restore: README 「バックアップから戻す」 steps (open the copy, then the existing setup menu sets `DB_ID`); no in-app switch in this release.
- Mock: `ScriptApp.newTrigger().timeBased().everyDays().atHour().nearMinute().create()` recording to `g.state.triggers`, `getProjectTriggers`, `deleteTrigger`.

**Acceptance:** `jobs.install` creates 2 triggers; calling `nightly_()` creates one backup and prunes beyond retention; expired shares revoked; `JOB_STATUS` updated; `weekly_()` mails hq+admin only; non-admin → FORBIDDEN.

---

### HQ-18 (P1) 権限や大事な設定が変わったら管理者全員に知らせる

**Design:** `Notify.privileged` mails all active admins (except the actor) when: a user becomes admin/hq/director or auditor; `scope`/`auditScope` becomes `*`; a stopped user is resumed; settings `maskNames`, `viewScope`, `hqEdit`, any `ai.*`, `policyAckRequired` change; an API key is replaced. Body names who, what, before → after, with a link to `/access`. Same events listed on `/access` 「最近の権限の変更」 (from History/op log).

**Acceptance:** hq promotes a staff to director → mail to admins; admin turns `maskNames` off → mail to the other admins; no mail for a pure name change.

---

### HQ-19 (P2) 理事会・本部会議向けの月のまとめ
From `/dashboard` 「月のまとめを作る」 → a Google Doc/PDF in 「本部の資料/2026-12」: per facility KPIs (HQ-10), incident trends (optional masked AI analysis), AI usage (HQ-14), staff changes (counts). Shared via `Shares.grant`. Coordinate with LDR-23 (園→本部 monthly report): the corp summary is built from those facility reports when they exist.

### HQ-20 (P2) 保存年数を過ぎた記録の整理
List records past `retentionYears` (by fiscal year completed); disposal needs director + hq approval; records move to 「廃棄予定」 archive and are deleted after 30 days; a 廃棄の記録 (what, count, who, when) is kept permanently.

### HQ-21 (P2) よい実践を法人の資料に
Director/hq can 「法人の資料にする」 from an approved record: creates an `ALL` material whose text has registered names replaced by 「Aちゃん」「担任」 (Mask tokens mapped to neutral words), with the facility named as the source; usable as AI reference and for 研修.

---

## 3. Data model summary (all additive; Db.header appends columns)

| sheet | new columns / rows |
|---|---|
| 園 | `mode`, `liveFrom`, `trialClassIds`, `checks`(json), `closedAt`, `openDays` |
| 職員 | `movedAt`, `leftAt`, `pastFacilityIds`, `lastSeenAt`, `policyAckAt`, `policyAckVersion` (+ LDR `approveScope`) |
| 記録 | `handover`, `handoverNote`, `className`, `facilityName`, `escalatedAt`, `report`(json) (+ LDR columns) |
| 書式 | `baseId`, `baseVersion`; field attr `corpLocked` |
| AI利用記録 | `sent`, `maskMode`, `files` |
| new 共有の台帳 (`shares`) | see HQ-02 |
| new 書き出しの予約 (`jobs`) | see HQ-12 |
| new 保管庫の目録 (`archives`) | fy, ssId, tables, counts, movedAt, movedBy |
| 設定 | `viewScope`, `hqEdit`, `shareDays`, `ai.summary`, `ai.vision`, `ai.consult`, `ai.template`, `ai.import`, `aiPolicyVersion`, `policyAckRequired`, `retentionYears`, `memoKeepDays`, `closedDates`, `notifySerious`, `seriousDue1Days`, `seriousDue2Days`, `weeklyDigest`, `aiRates`, `aiMonthlyTokens`, `accessReviewedAt/By`, `ownerConfirmedAt/By` |

## 4. New API actions (Code.gs `Handlers_`)
`golive.check`, `golive.start`, `golive.stop`, `golive.mark`, `golive.close`, `shares.list`, `shares.revoke`, `shares.step`, `shares.scan`, `access.matrix`, `access.preview`, `access.checks`, `access.reviewed`, `master.transition`, `policy.ack`, `incidents.register`, `incidents.report`, `pack.start`, `pack.step`, `pack.list`, `templates.diff`, `templates.adopt`, `ai.usage`, `year.plan`, `year.apply`, `archive.plan`, `archive.step`, `data.size`, `jobs.install`, `jobs.uninstall`, `jobs.status`, `jobs.backupNow`. Trigger entry points (top-level functions): `nightly_`, `weekly_`.

## 5. Screens and navigation
- 設定 group gains (shown by permission): 「見える範囲の一覧」 `/access`, 「ドライブの共有」 `/shares`, 「AIの使われ方」 `/ai-usage`, 「年度の切り替え」 `/year`; さがす・確認する gains 「事故・ヒヤリハットの台帳」 `/incidents` and 「監査の資料」 `/audit-pack` for hq/admin/director.
- `/golive/:facilityId` from the facility list and the admin home card.
- `/settings` new cards: 見える範囲, AIに送るもの, ドライブの共有の期限, 保存年数, データの大きさ, 毎晩の自動処理.
- `/dashboard` restructured for hq/admin (HQ-10); `/templates/corp` (HQ-13).
- All new tables use the existing `.table-wrap/.tbl` on PC and stack as cards under 600px; every new screen gets a phone and a PC e2e shot.

## 6. Mock and harness work (do first)
- dev/gas-mock-drive.js: Permissions `create` returns id; `list/get/remove`; File `removeViewer/removeEditor/getViewers/setShareableByEditors/isShareableByEditors`; `Drive.Files.list` with parents + permissions; `getSharingAccess`; `Utilities.computeDigest` (also needed by LDR-02).
- dev/gas-mock.js: `ScriptApp` trigger stubs; `LockService.tryLock` honouring `g.state.lockBusy`; `MailApp.getRemainingDailyQuota`; a controllable clock (`g.state.now`) used by `U.now/U.today`.
- dev/seed.js: `staffAll`, `hqF1`, `itAdmin`, risu diary, f1 minutes, f2 diary.
- dev/fake-ai.js: no change for this lens beyond S7.

## 7. Rollout (matches the reviewer's advice)
1. Ship P0 (HQ-01…09 together with LDR P0 and staff S1/S3/S4/S5).
2. All facilities start in 試行中. Admin chooses `viewScope`, AI switches, `shareDays`; runs 「今までの共有を調べる」; does the first 棚卸し.
3. One facility, one class: `trialClassIds=[うさぎ組]`; staff read the AI policy (ack ≥ 100%); the three-account check is recorded on `/golive`.
4. Parallel with paper for at least one month-end cycle (diary, weekly, monthly, one incident drill). Measure: zero stamps on edited content, zero self-approvals, zero active shares for stopped staff, no `AI_OFF`/`POLICY_ACK` confusion in support questions.
5. 「正式運用をはじめる」 for that facility only when every × is gone; then the next facility. P1 items (board, register, backups, archive) must be in place before more than 3 facilities go live (data volume).

## 8. Cross-lens contracts and conflicts
- **Staff S5 (class visibility):** same rule; HQ-03 adds the corp setting `viewScope` (staff lens left this to the admin lens), the `hqEdit` flag and the admin record scope. Incidents stay facility-wide in both.
- **Staff S4 (AI chooser):** S4 renders the chooser; HQ-06 decides whether it appears (`ask`), is skipped (`ocr`) or the AI option is hidden (`off`). Materials buttons and wording are S4's; server masking is HQ-06's.
- **Staff S8/S22 (due dates, facility days):** HQ-10 owns `openDays`, `closedDates`, `U.jpHolidays`, `DUE_RULES`; S8 consumes them.
- **Staff S9 memos:** retention `memoKeepDays` defined in HQ-08.
- **Leader LDR-01 (`approveScope`, no admin blanket approval)** is assumed by HQ-03/HQ-10. **LDR-16 coverage** feeds HQ-01 readiness. **LDR-17** and HQ-12 share `AuditReady.scan`. **LDR-12** `followUp` feeds the HQ-11 register. **LDR-19** digest runs inside HQ-17's `nightly_`. **LDR-23** and HQ-19 share the facility report.
- **Owner decisions respected:** no input restrictions (HQ-06/07 control features and record acknowledgement only); GPT stays default; records stay rows (archive keeps the same row shape in a second spreadsheet); 別保存 untouched.
- **Open questions for the owner:**
  - Default `viewScope` = `class` for the existing deployment too? (Recommended; it only holds fake data now.)
  - Should hq ever edit facility records (`hqEdit`)? Default no.
  - `shareDays` 30 vs 期限なし: 30 is safer; `openSaved` re-shares on demand, so users are not locked out.
