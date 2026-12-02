# ほいくAI v6: security, privacy and data-integrity design (reviewer items 1-3 in depth)

Lens: security, privacy and data integrity. Code read at commit 7671814; nothing under /home/user/testar/hoiku-ai was changed.
Every claim below was checked against the source (file:line). Sibling notes in the same folder:
- design-leader.md (approval model LDR-*)
- design-staff.md (S1-S22)

This design reuses their names (`cycle`, `approvedVersion`, the `approvedVersions` sheet, `Checks.scan`, `DOC_TYPES[*].view`, `classIds='*'`), so the orchestrator can merge without renaming.

---

## 0. What I verified beyond the colleague's map (new or sharper findings)

| # | Finding | Where | Severity |
|---|---|---|---|
| F1 | `Mask.build` skips children with `active === false` and users with `deleted`. Old diaries used as AI references (newsletter, monthly, annual reflection) send the names of children who have left and staff who have quit **unmasked**. | Ai.gs:651 (`c.active === false` → skip), Ai.gs:660 (`u.deleted` → skip) | P0 |
| F2 | hq and admin users (facilityId `''`) are never in any mask, so their names always go to the AI vendor as typed. | Ai.gs:660 (`!fset[u.facilityId]`) | P0 |
| F3 | Consult masks only one facility. An hq or admin user (ctx.facilityId = first facility in scope) who names a child of another facility sends that name unmasked. An hq user with empty scope gets `Mask.build([])`, which is no masking at all. | Consult.gs:61, 68 | P0 |
| F4 | refine: if the client sends a `facilityId` outside scope, the mask becomes `[]`. Every name goes unmasked, and the AI log is attributed to the client-supplied facility. | Generate.gs:225-227, 248 | P0 |
| F5 | PDF read silently falls back to vision AI when Drive OCR returns empty. The user cannot tell it was sent to the vendor. | Generate.gs:301-302 | P0 |
| F6 | `Templates.aiPropose` puts the free text `p.text` into the prompt unmasked. | Templates.gs:339 | P1 |
| F7 | The AI log does not record what actually left the corporation, as these features show. | Log.gs:29-56 | P0 (audit) |
| F8 | `Records.setStatus` reads the row outside any lock, then `Db.update` takes the lock only for the write, so two approvers can overwrite each other's approvals JSON. `Records.save` with `submit:true` calls `setStatus` after releasing the lock. | Records.gs:246-250, 362-396; Db.gs:164-177, 266-271 | P0 |
| F9 | History of a status change stores only `{status}`. Who approved, the comment and the version appear only in the `approvals` JSON, which every later status change overwrites in place, and in opLog free text. | Records.gs:397 | P1 |
| F10 | Drive shares: `Exporter.share` discards the permission id the API returns. `openSaved` adds a permanent reader share for every viewer who ever opened the file. `toDoc` grants writer and never calls `setShareableByEditors(false)`, so an editor can re-share the copy outside the app. No `expirationTime` is set anywhere. | Export.gs:42-57, 359-370, 399-412 | P0 |
| F11 | The client keeps the stopped user's screen. `call()` turns a `STOPPED` error into a toast; the DOM, `S.boot` and any local drafts (planned by staff lens S6) stay. | js_core.html:249-289, 980 | P1 |
| F12 | `Records.get` returns `FORBIDDEN` for an existing record outside scope and `NOT_FOUND` for a missing one, so a user can tell whether a record id exists. Ids are `R-yymmdd-<8 hex>` (Util.gs:28-31), so ids are not guessable at scale; this is low risk, but cheap to remove. | Records.gs:162-163 | P1 |
| F13 | Logs are attributed by `ctx.facilityId` by default. An hq user's analysis across facilities, or a consult with facility `本部`, is logged under the hq user's first facility, so the auditor for that facility sees content about other facilities. | Log.gs:43; Oversight.gs:418-421 | P1 |
| F14 | Every API call that changes state reads the cached rows first (`Db.get`). Only `writeExisting` and `applyCopy` re-read inside the lock (`fresh` list). `remove`, `undelete` and `restoreFields` do not. | Records.gs:408-471 | P0 (with F8) |

Confirmed from the map (not repeated in detail):
- `canView` is facility-only (Auth.gs:116-118).
- Self-approval is possible: `canApprove` (Auth.gs:129), `get` (Records.gs:170), `review` (483-491) and `counts` (565) all ignore the creator.
- An approver's edit keeps the record approved (Records.gs:306-309). `applyCopy` (345) and `restoreFields` (429-471) never touch status.
- An approved record can be deleted by its creator (408-416).
- Materials auto-summary sends up to 8000 characters unmasked (Master.gs:382-393); the client blanks the summary on any text change (js_manage.html:620).
- Stamps ignore status in print (print.html:276-289) and in export (Export.gs:252-253, 550).
- Mock gaps:
  - `LockService` always succeeds (gas-mock.js:125).
  - `Drive.Permissions` has only `create` (gas-mock-drive.js:454-465); `gas-api.json` lists `create, get, list, remove, update`.
  - `File` lacks `removeViewer`, `removeEditor`, `getViewers` and `setShareableByEditors` (`gas-api.json` has them, along with the `Access` enum `ANYONE`, `ANYONE_WITH_LINK`, `DOMAIN`, `DOMAIN_WITH_LINK`, `PRIVATE`).
  - `ScriptApp` has no `newTrigger`.
  - `Utilities` has no `computeDigest` or `computeHmacSha256Signature`.

### Every path that sends data to an AI vendor (10 call sites, verified by grep)
| # | Call | Text masked today | Files/audio | Logged "input" today |
|---|---|---|---|---|
| 1 | Generate.draft, Generate.gs:160 | yes, for the one record facility | – | raw input; reference **titles only** |
| 2 | Generate.refine, Generate.gs:241 | yes, but `[]` if facilityId is out of scope (F4) | – | raw text |
| 3 | Generate.transcribe, Generate.gs:269 | n/a | raw audio | 「音声 n秒（KB・mime）」 |
| 4 | Generate.visionText, Generate.gs:315 (via extract) | prompt only | raw image/PDF | file name |
| 5 | Consult.send, Consult.gs:83 | yes, for one facility (F3) | (attachText is text) | raw userContent |
| 6 | Materials.save, Master.gs:385 | **no** | – | **title only** |
| 7 | Dashboard.analyze, Oversight.gs:416 | yes | – | 「n件の報告」 |
| 8 | Templates.aiPropose, Templates.gs:351 | **no** (p.text) | raw image/PDF | text + count |
| 9 | Master.aiImport, Master.gs:285 | no (by design, roster) | raw image/PDF | text + count |
| 10 | AppSettings.test, Code.gs:385 | n/a (fixed sentence) | – | – |

---

## 1. Principles

1. **The app is the only gate.**
   - Spreadsheet rows and Drive files are never the access boundary.
   - A Drive share is a short-lived ticket, issued after a fresh `canView`, recorded, and revocable.
   - 「共有は期限つき。いつでもアプリから開き直せます。」
2. **One chokepoint per risk.**
   - Every content write goes through one function.
   - Every AI call goes through `Ai.chat`/`Ai.transcribe` with a declaration.
   - Every record read goes through `Access.canView`.
   - Every Drive share goes through `Shares.grant`.
   - Tests can then sweep all handlers instead of trusting call sites.
3. **Choices, not restrictions (owner decision).**
   - Nothing limits what users type.
   - Sending a photo, PDF or recording to the AI vendor is an explicit per-action choice with plain wording.
   - The corporation has policy switches (default ON) to turn file or audio AI off.
4. **What was approved stays provable.**
   - Approvals bind to a version and a seal.
   - Stamps show only when the current content is the approved content.
   - A snapshot of the approved version is kept (append-only).
5. **Everything that leaves the corporation is logged as it left.** That means the masked text and file fingerprints, not just the raw input.

---

## 2. Spec items

IDs: SEC-01…SEC-15. P0 means it must ship before the 1園・1クラス parallel trial.

### SEC-01 (P0) 承認＝記録の確定：サーバーで守る状態の決まり

Scope: the data side of the approval model; LDR §2.5 has the full table.

**Server.** New `src/Approval.gs` (or a section of Records.gs) with these parts:

`Approval.TRANSITIONS` and `Approval.apply(action, rec, ctx, p)`:
- `Records.setStatus` runs entirely inside `Db.withLock(fn, ['records','bodies'])` and re-reads the row inside the lock.
- `records.save {submit:true}` runs the submit in the same lock as the content write.

From-state checks (error `INVALID_STATE`: 「この書類の状態が変わっています。画面を開き直してください。」):
- submit: only from draft or returned;
- withdraw: only from submitted or recheck;
- approve and return: only from submitted or recheck.

Version binding:
- approve and return need `p.version`. If it is missing, raise `STALE_CLIENT` 「画面が古いままです。開き直してください。」.
- If it differs from the current version, raise `CONFLICT` 「確認しているあいだに内容が直されました。もう一度開いて、新しい内容を確かめてから確認してください。」.

Separation of duties:
- **Self-approval:** if `rec.createdBy === ctx.email`, raise `SELF_APPROVE` 「自分で作った書類は、自分では確認できません。」.
  - The check uses the email, so it holds even if the person's role changed between creating and approving.
  - Extend `Auth.canApprove`, `Records.get.canApprove`, `Records.review` and `counts.review` with `r.createdBy !== ctx.email`.
- **Approver edits:**
  - `cycleEditors` (json) = everyone who saved content in this cycle, **including the creator of a 別保存 copy applied with `applyCopy`, and the person who applied it** (closes the "director rewrites in a conflict copy, applies it, then approves" bypass).
  - Under `approverEdit=strict` an editor cannot approve (`EDITED_BY_APPROVER`).
  - Under `notice` (the default), the approval entry carries `edited:true` and the stamp reads 「修正して確認」.

One content-write gateway, `Records.writeContent(existing, d, ctx, opts)`, used by `writeExisting`, `applyCopy` and `restoreFields`:
- **approved + !opts.reopen:** raise `REOPEN_REQUIRED` 「確認済みの書類です。直すときは「直す（確認をやり直す）」を押してください。」
- **approved + reopen:**
  - the status goes to `draft` when the creator or class staff edits, or to `recheck` when an approver or hq user (not the creator) edits;
  - `pdfUrl`/`docUrl` move into `files[]`;
  - `cycleEditors` gets the editor;
  - History records 「確認済みを開き直す」.
- **submitted or recheck write:** version+1. Earlier stamps in the cycle stop counting automatically, because `final` requires `approvedVersion === version`.

Submit gates on the server (LDR §3 `Checks.scan`):
- the gates are 要確認 markers, open AI checks and empty required fields;
- they raise `NEEDS_CHECK` with `items[]`, and there is no bypass;
- approve re-runs the gates for legacy data.

Delete and undelete:
- An approved or once-approved record (`approvedVersion` set) can be deleted only by a director, hq or admin user, and only with `reason`: 「確認済みの書類を削除するときは、理由を書いてください。」
- Deleting an incident report notifies the director.
- `remove`, `undelete` and `restoreFields` run in the lock with a fresh read (F14).

**Client** (js_editor.html):
- `save(true)` loses the 「このまま提出する」 bypass (550-556) and shows the NEEDS_CHECK list (LDR wording 「提出の前に確かめてください」).
- The approve panel (314-315) is shown only when `rec.canApprove`. For the creator, show the muted line 「自分で作った書類は、ほかの確認する人が確認します。」
- An approved record opens read-only with the button 「直す（確認をやり直す）」. Pressing it shows 「直すと、もう一度確認が必要になります。今の確認印は「前に確認した版」として残ります。」 [直す] [やめる].
- The approve call sends `version: E.rec.version`.

**Mock and tests:**
- `gas-mock.js` LockService gets `state.lockBusy`, so `tryLock` returns false when it is set.
- `dev/fake-ai.js` writes 「（要確認：欠席の理由）」 into `attendance` (LDR, S7).

### SEC-02 (P0) 確認した版の封印と、印を出す条件（アプリの外での書き換えに気づく）

**Columns** (auto-added by `Db.header`):
- `cycle`, `approvedVersion`, `approvedSeal`, `approvedAt`, `approvedBy` (names only).
- Same names as LDR, except `approvedSeal`, which is LDR's `approvedHash` made keyed (see below).

**Seal:** `Approval.seal(rec, content)` = hex HMAC-SHA-256 (`Utilities.computeHmacSha256Signature`).
- The canonical JSON has recursively sorted keys of `{id, docType, facilityId, classId, date, title, templateId, version, content}`.
- The key is `INTEGRITY_KEY`, created by `setup` from two `Utilities.getUuid()` values. It is stored in Script Properties and never returned to the client, logged, or exported.
- 確認コード = the first 8 hex characters, uppercased: `3F9A-21C7`.
- Honest limit: with a container-bound script, a spreadsheet editor can read Script Properties. The seal is tamper-evident for anyone who does not also open the script. SEC-09 therefore checks that the DB spreadsheet has no editors besides the owner (and the listed backup admins).

**Snapshot sheet 「確認した版」** (`approvedVersions`, `part:'year'`, append-only; as LDR §2.6, plus `seal`):
- Written in the same lock as the status change.
- It is the legal "what was approved" copy: content, the template's fields and print settings, and the approvers (names, roles, at).

**Verify:** `Approval.verify(rec, content)` runs in `Records.get`, `Print.page` and every export.
- When `status==='approved' && approvedVersion===version`, it recomputes the seal.
- On a mismatch:
  - `integrity:'changed-outside'`, `stamps.final=false`;
  - opLog 「確認後にアプリの外で内容が変わっていた」 (once per record per day);
  - an admin home notice 「確認したあとに、アプリの外で内容が変わった書類があります（n件）」;
  - the editor notice 「この書類は、確認したあとにアプリの外（スプレッドシート）で内容が変わっています。確認印は表示していません。管理者に知らせました。」

**Display only when final, from one source, `Approval.stamps(rec)`:**
- editor head (js_editor.html:301-308);
- `print.html` `stampsHtml` (276-289): the 園長 cell takes only director-step approvals, never admin;
- the watermark 「確認前」/「下書き」 on every print style, letter and newsletter included;
- `Exporter.writeRecord` (Export.gs:249-253) and `listRows` 「確認した人」 (550).

Footer on print and export:
- final: 「版3・確認コード 3F9A-21C7」;
- otherwise: 「※まだ確認されていない書類です」.

The autoArchive file name gets `_版3_確認済み`.

**Sheet protection:** setup and migration add warning-only protection (`protect().setWarningOnly(true)`) on 記録, 記録の内容 and 確認した版, so a person who edits these sheets directly gets a warning first.

**Mock:** `Utilities.computeHmacSha256Signature` and `computeDigest` (Node crypto; return signed byte arrays like GAS); Sheet `protect()` stub.

### SEC-03 (P0) AIへの送信は1つの入口：送るものの宣言と、すべての文章の名前の置き換え

**`Ai.chat(messages, opts)` and `Ai.transcribe(blob, opts)` require `opts.send`:**
```
send: { facilityIds: [..], mask?: MaskObj,
        files?: 'consented', audio?: 'consented',
        unmasked?: 'roster' | 'connection-test' }
```
- A missing `send` raises `AI_SEND_UNDECLARED`, a developer error.
- `Ai.chat` applies `Mask.apply` to **every text part of every message**: system, user and assistant, string or parts.
  - It uses `send.mask`, or else `Mask.build(send.facilityIds)`.
  - It returns `res.text` restored and `res.sent` (see SEC-06).
  - This is idempotent with callers that already mask, because tokens never match names.
- File parts need `send.files==='consented'` and `Settings.bool('aiFiles')`. Otherwise raise `NEEDS_CONSENT` or `FILE_AI_OFF`.
- Audio needs `send.audio==='consented'` and `useAudioAI`.

**Mask coverage fixes:**
- Include inactive (left) and soft-deleted children and soft-deleted staff (F1).
- Include hq and admin users always (F2).
- Callers that are not bound to one record (consult, refine, template text, materials ALL) use `ctx.facilities`. If that is empty (hq with empty scope), they use all active facilities. Masking only replaces what the user typed and grants no access (F3, F4).
- Cache the built mask per execution, keyed by the facility set.

**Call-site table (all 10):**
- draft: `facilityIds: [facilityId]`.
- refine: the facility is validated server-side (out of scope falls back to `ctx.facilityId`); the mask uses `ctx.facilities`.
- transcribe: audio consent.
- extract/vision: file consent.
- consult: `ctx.facilities`.
- materials: SEC-04.
- analyze: the facilities of the rows.
- aiPropose: text masked; files need consent.
- aiImport: `unmasked:'roster'` plus consent.
- settings.test: `unmasked:'connection-test'`.

### SEC-04 (P0) 資料：「保存する」と「AIで要約して保存」を分ける

Server, `Materials.save` (Master.gs:373-418):
- It never calls AI unless `p.aiSummary === true`.
- `item.summary` is user-editable. If empty, use the first 120 characters.
- With `aiSummary`:
  - the mask covers `[facilityId]`, or every facility for `ALL`;
  - the AI log records `sent`;
  - on failure the material is still saved, and the response carries `summaryNote: 'AIの要約ができなかったため、本文のはじめを要約にしました。'`

Client (js_manage.html:600-622):
- A new field 「要約（一覧に出る短い説明）」 with placeholder 「空欄なら、本文のはじめを使います」.
- Two buttons:
  - 「保存する」, primary;
  - 「AIで要約して保存」, with the note under it 「本文をAIの会社に送って要約を作ります（登録した名前は記号に置き換えます）。」
- Overlays: 「保存しています…」 / 「AIで要約しています（名前は記号に置き換えて送ります）…」.
- Remove the auto-blank of the summary (620). When the text changes and the summary was made by AI, show 「本文を変えました。要約も直しますか？」 [要約はそのまま] [AIで要約し直す].
- New column `summaryBy` ('ai' or 'user') in 資料.

`seed.js`: the materials seed now makes no AI call, so tests that count `aiCalls` change.

### SEC-05 (P0) 写真・PDF・録音：送る前に選ぶ／法人の「AIに送るもの」設定

**Client chooser** (wording shared with staff S4):
- Title 「この写真・PDFをどう読みますか」.
- Option 「文字だけ読む（AIに送らない）」, sub-line 「法人のGoogleドライブの中で文字を読み取ります。印刷された文字に向いています。」
- Option 「AIで読む（手書きに強い）」, sub-line 「写真・PDFは、そのままAIの会社（GPT・Gemini）に送られます。名前の置き換えはされません。顔・名前・連絡先が写っていないか確かめてください。」
- First use on a device has nothing preselected; later the last choice is remembered (localStorage, try/catch).
- With `aiFiles` off, the AI option is hidden and the line 「AIで読むことは、法人の設定で止められています」 shows instead.
- Weak OCR (under 20 characters) shows 「文字をうまく読み取れませんでした。『AIで読む』を選ぶと読めることがあります。」

**`Img.normalize(file)` in js_core.html** (new): canvas re-encode to JPEG 0.85, longest side at most 2000px.
- It strips EXIF (GPS, time, device), converts HEIC where the browser can decode it (fixing Ai.gs:283), and keeps images within Drive OCR size.

**Server:** `ai.extract {mode:'drive'|'ai', consent}`.
- drive mode:
  - images go through `Files.convertToText(blob, DOC)` (Drive OCR, `ocrLanguage ja`);
  - PDFs go through Drive conversion only, with **no silent vision fallback** (F5);
  - weak output returns `weak:true`.
- ai mode needs consent and `aiFiles`.

**Audio:** `ai.transcribe {consent:true}` is required.
- The line under the record button: 「録音した声は、そのままAIの会社に送って文字にします（名前の置き換えはされません）。」
- First use per device: [わかりました] [やめる].
- 「話して入力」 notice: 「『話して入力』は、端末やブラウザの音声認識（Google・Apple）を使います。」 Chrome's Web Speech sends audio to Google, so the notice is honest about that.

**Template photo:** the consent line 「記入していない用紙を使ってください。写真はそのままAIの会社に送られます。」

**Roster import:** a modal every time: 「名簿の名前・写真は、そのままAIの会社に送られます（名簿を読み取るため、名前の置き換えはしません）。」 [送って読み取る] [やめる].

**Settings group 「AIに送るもの」** (js_admin.html:160-226; SETTING_DEFS):
- `maskNames` (existing)
- `aiFiles` (new, TRUE): 「写真・PDFを『AIで読む』を使えるようにする」
- `useAudioAI` (existing)
- `aiRoster` (new, TRUE): 「名簿の文章・写真をAIで読み取って登録する」

**Policy text:** `AI_POLICY_DEFAULT` item 2 is rewritten to describe the choices.

### SEC-06 (P0) AI利用記録に「実際に送ったもの」を残す

New aiLog columns:

| column | 見出し | contents |
|---|---|---|
| `sent` | 送った内容（置き換え後） | `Logs.fit`; long text goes to a Drive file as today |
| `sentHash` | 送った内容の指紋 | SHA-256 hex |
| `sentChars` | | |
| `files` | 送ったファイル | json `[{kind, name, mime, bytes, sha256}]`; the file itself is **not** kept |
| `consent` | 送り方 | `masked-text` / `ai-file` / `audio` / `roster` / `test` |
| `maskOn` | | bool |
| `refs` | 参考にした記録・資料 | ids, plus a dropped count for refs outside view |
| `facilityIds` | | |

- All of these are filled from `res.sent` in `Ai.chat`/`Ai.transcribe` (and from `err.aiSent`), so call sites cannot forget them.
- The log facility is derived on the server:
  - a validated record or requested facility;
  - multi-facility work is logged as `本部` with `facilityIds`;
  - `Audit.inScope` for such rows needs `auditAll` or full coverage of every facility listed (F13).
- Remove the use of client `p.facilityId` in refine, transcribe and extract logs (Generate.gs:225, 248, 271, 274, 303).
- `Audit.detail` shows 「AIに送った内容（名前の置き換えのあと）」 and 「送ったファイル（ファイルそのものは保存していません）」.

### SEC-07 (P0) 見える範囲：書類の種類ごとの範囲と、1つの判定をすべての読み出しに

**Config:**

| `DOC_TYPES[k].view` | types |
|---|---|
| `'class'` | diary, weekly, monthly |
| `'facility'` | notice, newsletter, event, incident, minutes, custom |

`custom` can be overridden by its template.

**Settings:**
- `staffView`: 「保育者が見られる書類」. Values: `class` = 「担当クラスの書類と、園全体の書類」 (default), or `facility` = 「園のすべての書類」.
- Per-type override `view.<docType>`: a small table in the settings screen, meaningful only when `staffView=class`.
- An upgrade notice tells admins about the new default.

**Users:** `classIds='*'` = 「すべてのクラス（フリー・延長保育など）」 in the user editor.

**`Access.canView(ctx, rec)`** (new; `Auth.canView` delegates to it). It returns true when:
1. the facility is in `ctx.facilities`; and
2. any of these holds:
   - the role is leader, director, hq or admin;
   - `rec.createdBy === ctx.email`;
   - the type's view is facility;
   - the record's class is in `classIds`, or `classIds` is `*`;
   - the record is a 別保存 copy whose original passes `canView`.

A class-type record with an empty `classId` is visible only to its creator and to approvers.

`Access.filter(ctx, rows)` is the list form.

**Paths** (each must call `canView`/`filter`):

| path | location | today |
|---|---|---|
| Records.list (q, deleted, mine) | Records.gs:132 | **facility only** |
| Records.get | 160 | ✓ via `Auth.canView` |
| Records.counts (`todayDiary`) | 556-571 | **facility only** |
| Records.review | 483 | approver-only, OK |
| Records.suggestRefs (labels and ids) | 494-553 | **facility only** |
| Records.asText (AI refs) | 575 | ✓ |
| Generate.resolveRefs, materials | Generate.gs:76-82 | ✓ facility |
| Print.page | Code.gs:260 | ✓ via get |
| Exporter.record / toDoc / toPdf | | ✓ via get |
| Exporter.openSaved | Export.gs:399 | ✓ |
| Exporter.collect | 439-462 | ✓ |
| Exporter.listRows | 532 | via list |
| Restore.list (history) | Oversight.gs:16 | ✓ `assertEntity` |
| Restore.trash | 139 | via list |
| Records.undelete | | ✓ |
| Records.applyCopy | | ✓ |
| Dashboard | | role-gated |
| new handover / board / todo endpoints | other lenses | **must use `Access.filter`** |

Error uniformity: any record outside view returns `NOT_FOUND`, the same as a missing one (SEC-10).

UI, records list for staff in class mode: the muted line 「担当クラスの書類と、園全体の書類が出ます」.

In class mode, the newsletter reference label for staff becomes 「先月からの日誌（見られるクラスの分・n件）」.

### SEC-08 (P0) ドライブの共有は「期限つきの通行証」：台帳・即時回収・再共有させない

**New sheet 「ファイルの共有」** (`shares`, key `id`). Columns:
- `id`, `fileId`, `fileName`, `kind` (pdf | doc | temp | auditExport | legacy)
- `purpose` (open | archive | autoArchive | doc | temp | audit)
- `recordId`, `facilityId`, `email`, `role` (reader | writer), `permissionId`
- `grantedAt`, `grantedBy`, `expiresAt`
- `state` (active | revoked | expired | replaced | error)
- `revokedAt`, `revokedBy`, `revokeReason`, `error`

**`Shares.grant(fileId, email, role, meta)`** replaces `Exporter.share` (Export.gs:42):
- type is always `user`; `anyone` and `domain` throw;
- no notification mail;
- the existing "never downgrade an editor" rule stays;
- it stores the returned `permissionId`;
- it sets `expirationTime` where Drive accepts it (to be verified on the corp's Workspace; the registry sweep covers it otherwise);
- re-granting extends the existing row.

Expiry settings:

| setting | default | meaning |
|---|---|---|
| `shareDays` | 7 | opening a saved file |
| `docShareDays` | 30 | editable Google Doc copy |
| `TEMP_DAYS` | 14 | temporary downloads (already in code) |
| `auditExportDays` | 30 | 利用記録の書き出し |

After expiry, `export.open` re-checks `canView` and shares again.

**Docs:**
- `setShareableByEditors(false)`.
- First paragraph: 「この文書は、ほいくAIの記録（版3・確認前）をもとにした編集用のコピーです。正式な記録はアプリの中にあります。」
- When `docUrl` is replaced, the old doc's shares go to `replaced`.

**Revoke on events.** `Shares.revalidate(email, reason)` runs from:
- `Master.saveUser`: status to stopped, role change, facility change, `classIds` change;
- `Master.remove(users)`;
- Settings: a change to `staffView` or `view.*`, auditor off, or an `auditScope` change;
- `Records.remove`: every share of that record's files.

A share stays only if it is still justified:
- the user is active and not deleted; and
- for record files, `Access.canView(Auth.build(user), rec)` and the record is not deleted; or
- for audit exports, the user is an auditor and the scope covers it; or
- for temp files, the share is not expired.

Removal uses `Drive.Permissions.remove(fileId, permissionId)`, falling back to `removeViewer`/`removeEditor`.

**Budget:** at most 150 revocations inline (about 30 s). The rest are queued for SEC-09's job, and the UI says 「残りn件は、このあと自動で外します」.

**UI, stopping a user:**
- Confirm: 「利用を止めると、この人に共有していたドライブのファイル（n件）も見られなくなります。」
- Result: 「利用を止めました。共有していたファイル n件の共有を外しました。」

### SEC-09 (P0) 共有の点検：毎日の片づけ・今ある共有の棚卸し・管理者画面

**`Maintenance.daily()`:**
- A time-driven trigger installed **by the deploying account**, because Drive permission removal must run as the file owner.
- The admin screen shows 「アプリの持ち主のアカウントで開いて『毎日の点検を始める』を押してください」 when another account opens it.
- Steps, each within a 4.5-minute budget with a cursor in Props and a one-off trigger after 1 minute when unfinished:
  1. Revoke expired shares.
  2. Revalidate active shares in rotation.
  3. Delete temp files older than 14 days. Today this happens only when another export runs (Export.gs:308-320).
  4. Revoke and trash audit exports past `auditExportDays`.
  5. Check that the app root folder, its subfolders and the DB spreadsheet are PRIVATE.
     - Folders and files with ANYONE or DOMAIN access are reset to PRIVATE and reported.
     - DB spreadsheet editors other than the owner are reported, not removed.
  6. (P1) Rotate the seal check of approved records (SEC-02).
- Each run writes an opLog summary and `MAINT_LAST`.

**Inventory 「今ある共有を調べる（はじめに1回）」:**
- Walks the app folder tree with continuation tokens (`DriveApp.continueFileIterator`).
- Reads `getViewers`/`getEditors` and `Drive.Permissions.list` (for ids).
- Imports each share as a `legacy` row, matched to a record through the `pdfUrl`/`docUrl` file ids.
- Then revalidates. Justified legacy shares get an expiry; unjustified ones are revoked.

**Admin screen 「共有の点検」** (`/admin/shares`, admin only):
- Cards:
  - 「いま共有しているファイル n件（m人）」
  - 「止めた職員に残っている共有 0件」 (red if above 0)
  - 「期限が来て外した共有（今月）」
  - 「最後の点検 12/01 03:12（外した共有 4件・失敗 0件）」
- Buttons: 「今すぐ点検する」, 「今ある共有を調べる」, 「毎日の点検を始める／止める」.
- Per-person filter, with 「この人の共有をすべて外す」.
- Failures list, with 「もう一度外す」.

**Checklist** (`AppSettings.checklist`):
- 「毎日の点検が動いている」
- 「データのスプレッドシートは持ち主以外に共有されていない」

### SEC-10 (P0) すり抜けの決まりと回帰テスト

Each rule comes with its test.

**a. Guessing ids from another facility or class.**
- Every id-taking action returns `NOT_FOUND`: records.get/save/status/delete/applyCopy/doc/pdf, export.record/open/bulk, history.list/restore, trash.restore, print, templates.get/bg and materials.get.
- An `ai.draft` reference outside view is dropped, and the AI log `refs` records the dropped count.
- opLog 「見る権限のない記録を開こうとした」, at most 1 per user per record per day.

**b. Self-approval:**
- The check is by email.
- It still holds after the person's role changes.
- It also holds when the record was created by the same person under another role.
- It covers the `applyCopy`/conflict-copy path (`cycleEditors`).
- 1 person = 1 account is a README rule.

**c. hq with empty scope:**
- Every read is empty or `FORBIDDEN`, and creating a record is refused.
- The boot notice: 「担当する園が決まっていません。管理者に担当範囲を設定してもらってください。」
- Consult still works, masked with every facility's names.

**d. Stopped user with an open tab:**
- Every API call returns STOPPED (exists today).
- The client lockout handler in `call()` (for STOPPED, NOT_REGISTERED and PENDING):
  - clears `#view`, modals, `S.boot`, `S.cache` and the `hoiku-draft:<email>:*` localStorage keys;
  - renders the stopped screen.
- Drive shares are revoked (SEC-08).

**e. Cached print URLs:**
- `Print.page` re-checks auth and `canView` on every load (true today).
- New: a `pageshow` listener with `e.persisted` reloads the page (back-forward cache).
- The print data carries `version` and `stamps.final`, so a stale print shows the watermark.
- The print page has no static file cache.

**f. Client-supplied facility for logs:** derived on the server (SEC-06).

**g. Restore or apply a copy to bypass approval:** `REOPEN_REQUIRED` (SEC-01).

**h. Creator deletes an approved incident:** `FORBIDDEN` (SEC-01).

### SEC-11 (P1) 「この人に見える範囲」と実アカウントでの確かめ

- `access.preview {email}`:
  - admin can use it for anyone; a director for their own facility's staff;
  - it is read-only, not impersonation, and is logged.
  - It returns:
    - per doc type, 「見られる（担当クラスだけ／園全体）」 plus counts;
    - 3 sample titles the person cannot see;
    - their active shares;
    - which AI sending features are allowed;
    - their audit scope.
- UI: the button 「この人に見える範囲を見る」 in the user editor.
- `dev/role-matrix.js` prints a role × doc type × class table of canView, canEdit, canApprove and canDelete from the code.
  - A test checks that it equals README §4, so the README table comes from the code.
- README section 「実アカウントでの確かめ（園長・保育者・本部）」: a manual checklist with the expected result per role, including after a stop and after a transfer.

### SEC-12 (P1) 監査の記録をそろえる

- **History of a status change:** `{status, version, cycle, approval:{type, roleLabel, name, at, comment, step, edited}}`.
- **New opLog actions:**
  - 共有した／共有を外した（理由）
  - 確認済みを開き直した（理由）
  - 記録を削除（理由）
  - 見る権限のない記録を開こうとした
  - 毎日の点検
  - 封印のずれ
- **Audit:** a new kind `share` for the shares registry, scoped by facility. Audit exports are named 「…_持ち出し注意」 and expire (SEC-09).
- **Append-only:** no API deletes log rows, and the log sheets get warning-only protection.

### SEC-13 (P1) 「AIに送る文章を見る」と、名前の置き換えの精度

- `ai.preview {facilityId, text}` makes no AI call. It returns the masked text and the count.
- The client link 「AIに送る文章を見る（名前の置き換えのあと）」 opens a modal:
  - tokens appear as chips;
  - the mapping 「子ども1＝山田 はな」 is shown only to the user, locally;
  - hint: 「置き換わっていない名前があれば、園児の『呼び名』に登録すると、次から置き換わります。」
- A stoplist of facility and class names excludes them from `any:true` variants, so a child named さくら does not turn 「さくら保育園」 into 「[子ども3]保育園」.

### SEC-14 (P2) 保存期間と最小化

Settings `logKeepMonths` (default 36), `fullTextKeepMonths` and `auditExportDays`.

The purge drops whole monthly sheets (`AI利用記録_YYYY-MM`) and 「利用記録の全文」 folders after an admin preview. Records and history are never auto-purged; their retention follows municipal rules (README).

### SEC-15 (P2) 埋め込み先の確認（クリックジャッキング対策）

`setXFrameOptionsMode(ALLOWALL)` (Code.gs:139) is needed for Google Sites, so the client must check where it is embedded:

- If `location.ancestorOrigins` contains an origin that is not `sites.google.com`, `script.google.com` or one of the setting `embedHosts`:
  - disable approve, return, delete and stop;
  - show 「このページは登録されていない場所に埋め込まれています。アプリを別のタブで開いてください。」
- If `ancestorOrigins` is unsupported, allow.

---

## 3. Mock and harness changes (prerequisites)

**dev/gas-mock.js:**
- LockService: `state.lockBusy`.
- ScriptApp: `newTrigger().timeBased().everyDays().atHour().after().create()`, `getProjectTriggers()`, `deleteTrigger()`; record into `state.triggers`.
- `state.now` override for time travel, used by `U.now`/`U.today`.

**dev/gas-mock-drive.js:**
- `Drive.Permissions.list`, `get`, `remove`, `update`; stable permission ids; store `expirationTime`.
- File: `removeViewer`, `removeEditor`, `getViewers`, `setShareableByEditors`, `isShareableByEditors`, `getSharingAccess`, `setSharing`, all recorded on the file.
- `Utilities.computeDigest` and `computeHmacSha256Signature`, returning signed bytes like GAS.

**dev/fake-ai.js:**
- Inline 要確認 markers.
- Expose the last request's text parts and file parts for the `sent` comparison.

**dev/test-server.js:** new sections:
- 「確定と封印」
- 「AIに送るもの」
- 「見える範囲」
- 「共有の台帳」
- 「すり抜け」
- 「毎日の点検」

**Leak sweep helper:** `sweepHandlers(as, payloads, marker)` iterates over `Object.keys(Handlers_())` (exported via the mock) and asserts that `marker` and the secret id never appear in the JSON response. Errors are allowed.

**dev/e2e.js** scenarios:
- `phone_file_choice`
- `phone_material_save_choice`
- `phone_staff_records_scope`
- `tablet_creator_no_approve`
- `phone_stopped_lockout`
- `print_recheck_watermark`
- `pc_admin_shares`

---

## 4. Cross-lens alignment and open questions

- **LDR (approval):** this note keeps LDR's model. It adds:
  - the seal (keyed) instead of an un-keyed hash;
  - `cycleEditors` covering `applyCopy`;
  - locking and fresh reads for remove, undelete and restore;
  - verify with tamper notice;
  - History contents.
- **Staff S4 and S5:** the wording is reused. This note adds:
  - the corp switch `staffView` plus per-type overrides (S5 had per-type only);
  - the full path table;
  - Drive revalidation on `classIds` change;
  - `Img.normalize` (EXIF strip and HEIC).
- **Menu (reviewer #4):** not covered here; owned by the navigation/staff lens. The new types must use `Access`.
- **Open questions:**
  1. **`staffView` default on upgrade.** This note says `class`; the corp can switch.
  2. **Whether `expirationTime` on writer shares works in the corp's Workspace.** Verify on the real domain; fall back to the sweep.
  3. **DB spreadsheet editors.** Recommend the owner plus 1 backup admin only, because the seal key is readable by script editors.

## 5. Rollout order

1. SEC-01, SEC-02, SEC-03 to SEC-06, SEC-10 (with the mock work in §3).
2. SEC-07 (before any new per-child data from S15/S16).
3. SEC-08 and SEC-09, including the inventory run on the real deployment to clear shares created during the reviewer's testing.
4. Then the 1園・1クラス parallel trial, with the README real-account checklist (SEC-11) and P1 items.
