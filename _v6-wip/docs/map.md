# ほいくAI: implementation map (baseline commit 7671814, clean tree)

Scope: what the code does today, for the reviewer's 4 findings and for role workflows. `file:line` refers to `/home/user/testar/hoiku-ai/src` unless the path starts with `dev/`. **GAP** marks behaviour that conflicts with the reviewer's findings or the owner's goal. All GAPs were confirmed by reading the code; none were run.

API entry: every client call goes through `api(action, payload)` (Code.gs:22-43), which then calls `Auth.context()` and the handler from `Handlers_()` (Code.gs:49-127). `register.request` and `register.facilities` are the only calls without auth. The client uses `call()` (js_core.html:249) and `run()` (js_core.html:274, which shows the overlay).

---

## 1. Record lifecycle

### 1.1 Data model
- **`記録` sheet** (`TABLES.records`, Config.gs:128-135) has these columns: `id, facilityId, classId, docType, templateId, date, title, summary, facets(json), status, approvals(json), docUrl, pdfUrl, createdBy, createdByName, createdAt, updatedBy, updatedAt, deleted(bool), version(num), submittedAt, contentBy, contentAt, conflictOf`.
- **`記録の内容` sheet** (`bodies`, Config.gs:136-138) holds `id, content(json)`. Content is keyed by template field key. `cleanContent` keeps keys that are not in the template (Records.gs:119). For example, `reporter` is set by the incident default (js_editor.html:29) but is not a field.
- **New columns are added automatically.** `Db.header` appends any missing column at the right edge (Db.gs:63-93). Adding columns such as `approvedVersion`, `lockedAt` or `aiPending` to `TABLES.records` is enough.
- **`approvals` entry shape** (Records.gs:381, 388): `{type:'approve'|'return', role, roleLabel, name, email, at, comment}`. The array only ever grows; nothing clears it.
  - On approve, the same user's earlier `approve` entry is replaced (Records.gs:380).
  - `return` entries accumulate.
  - `slim()` exposes the array, including approver emails, to every viewer (Records.gs:14).
- **`version`** is the content version. It goes up only on a content write: `writeExisting` (Records.gs:303), `applyCopy` (343) and `restoreFields` (460). `setStatus` does **not** bump it.
- **`STATUS_DEFS`** (Config.gs:21-26) are `draft`=下書き, `submitted`=確認待ち, `approved`=確認済み and `returned`=差し戻し. There is no "locked/finalized" state, and no "approved version" is recorded.
- `DOC_TYPES[*].approvable` (Config.gs:185 etc.) is defined but **never read** anywhere.

### 1.2 Transitions as implemented (`Records.setStatus`, Records.gs:362-406)
| action | guard in code | effect | notes |
|---|---|---|---|
| `submit` | `canView` + `canEdit` (365, 371) | status `submitted`, `submittedAt=now`; mail via `Notify.submitted` (399) | **No status precondition.** It works from approved or submitted. **No check of required fields or 要確認.** |
| `withdraw` | `canEdit` (375) | status `draft` | **No status precondition**, so an approved record can be withdrawn to draft through the API. The UI shows the button only to the creator while submitted (js_editor.html:534). |
| `approve` | `canApprove` = canView && role ∈ {leader, director, admin} (Auth.gs:129-131) | push approve entry. If `approveFlow==='director'` and role is leader, status stays `submitted`; otherwise `approved` (382-383). `autoPdf` → `Exporter.autoArchive` (402) | **No status precondition** (works on draft or returned through the API). **No creator ≠ approver check, so self-approval works.** A leader approving after the director under the `director` flow downgrades approved back to submitted (383). |
| `return` | `canApprove`; comment required (387) | push return entry, status `returned`; `Notify.returned` (400) | No status precondition. |
| save (existing) `writeExisting` (Records.gs:257-316) | `canEdit` (261); under `Db.withLock` (246) | content written, version+1. **Only if the editor lacks `can.approve`**, submitted/approved are reset to `draft` with `reopened=true` (306-309) | **GAP:** if a leader, director or admin edits an approved record, it stays `approved` and the stamps stay. The `approvals` array is never cleared even when reset to draft. `returned` stays `returned` after an edit. |
| `applyCopy` (Records.gs:322-360) | canView(copy), canEdit(original), `originalVersion` check | same status rule as above (345) | same GAP |
| `restoreFields` (Records.gs:429-471), via `history.restore` → `Restore.apply` (Oversight.gs:100) | `canEdit` | content and meta restored, version+1 | **GAP: status is never touched**, so an approved record changed through 元に戻す stays approved. |
| `remove` (408-416) | creator or `editOthers` | soft delete `deleted=true` | It can delete **approved** records. There is no status guard. |
| `undelete` (418-426) | same | `deleted=false` | Status is kept as it was. |
| `Records.save` with `p.submit` (242-255) | runs after the write | calls `setStatus` submit, unless there was a conflict | `untouched:true` skips the content write (262), so submit-only works. |

Concurrency: `setStatus`, `remove`, `undelete` and `restoreFields` run **outside** `Db.withLock`. Only `writeExisting` and `applyCopy` lock.
- Two approvers at once can lose an approval entry, because the whole `approvals` JSON is rewritten.
- An approval can land on content that changed after the approver opened it. The approval is not tied to a `version`.

UI side of the lifecycle (js_editor.html):
- Action bar (526-545):
  - `ac-save` is shown if `canEdit`.
  - `ac-submit` is shown only when the record is new or `draft`/`returned`.
  - `ac-withdraw` is shown only to the creator while `submitted`.
- `Editor.save` (547-595):
  - Before submit it checks only required-but-empty fields (`Editor.missing`, 335-338). The confirm button 「このまま提出する」 lets the user submit anyway.
  - If the record is approved and the user is a non-approver, it shows the confirm 「確認済みの書類です…下書きに戻り」 (557-560). Approvers get no warning.
- Approve panel (314-315) appears when `rec.canApprove` (server: `Auth.canApprove && status==='submitted' && !deleted`, Records.gs:170). It shows for the creator too. Panel text: comment, 「確認しました」 and 「差し戻す」. `Editor.approve` (617-621) requires a comment for return.
- `Editor.status` (596-606) → `records.status`; `stampIn()` animation.
- Review queue: `Records.review` (483-491) lists all `submitted` records in `ctx.facilities` not yet approved by me, **including my own**. Home count `counts.review` (Records.gs:565) does the same. Route `/review` (js_home.html:284-290).

### 1.3 Reviewer finding #1, mapped
- "要確認が残っていても提出でき": nothing on the server inspects content on submit (Records.gs:370-373). The client checks only required fields (js_editor.html:550-556). `Records.get` already returns `missing` (Records.gs:172), but nothing uses it.
- "管理者が自分で作った日誌を承認できました": `Auth.canApprove` (Auth.gs:129-131) has no `createdBy` test. Admin has `approve` (Auth.gs:78). In print, admin approvals fill the 「園長」 cell (print.html:281).
- "承認後に本文を直しても確認印が残りました": approver edits keep `approved` (Records.gs:306). Every renderer prints stamps from `approvals` regardless of status (see 1.5). `restoreFields` ignores status.

### 1.4 Role capabilities (`Auth.build`, Auth.gs:50-90)
| flag | staff | leader | director | hq | admin |
|---|---|---|---|---|---|
| approve (also return) | | ✓ | ✓ | | ✓ |
| editOthers (edit any record in scope) | | ✓ | ✓ | ✓ | ✓ |
| manageClasses | | ✓ | ✓ | ✓ | ✓ |
| manageChildren | | ✓ | ✓ | | ✓ |
| manageUsers | | | ✓ (staff/leader only, Master.gs:153-158) | ✓ (≤director) | ✓ |
| manageFacilities | | | (edit own only, Master.gs:68) | ✓ | ✓ |
| manageTemplates (facility) / manageCorp (ALL) | | ✓ / | ✓ / | ✓ / ✓ | ✓ / ✓ |
| dashboard | | (incidents only, Oversight.gs:363) | ✓ | ✓ | ✓ |
| settings | | | | | ✓ |
| auditor | flag (admin always) | flag | flag | flag | ✓ (all) |

Staff can also edit a record if its `classId` ∈ their `classIds` (Auth.gs:125). Staff can delete only their own records (Records.gs:171, 411).

### 1.5 「要確認」 markers
- Prompt: `Generate.BASE_RULES` (Generate.gs:6-15). Line 11 says 「足りない情報は空欄にするか『（要確認：○○）』と書き、missing に挙げる」. The incident guide says 「（要確認）」 (Config.gs:338). The output contract is `{"fields","title","missing":[],"note"}` (Generate.gs:152). `draft()` returns `missing` (≤10) and `note` (Generate.gs:203-206).
- Client: `E.aiMissing` is shown as the notice 「確かめてください」 list in `renderHead` (js_editor.html:320-322). Fields filled by AI get class `filled-ai` (yellow), which is removed on input (349).
- **GAP:**
  - `E.aiMissing` is cleared after any save (569) and never persisted.
  - No code scans field text for `（要確認` or `要確認：`.
  - The marker is printed verbatim by print.html, Export docs and CSV.
  - There is no per-field 要確認 state in the data model.
- Dev fake AI: `dev/fake-ai.js:125` returns `missing:['欠席の理由（要確認）']` but puts **no** 要確認 text in fields. Tests for marker blocking need the fake to emit `（要確認：…）` in a field.

### 1.6 Where approval is displayed
| place | code | status-aware? |
|---|---|---|
| Editor header stamps | js_editor.html:301-308 (`approvals` type approve) plus the creator "mine" stamp when submitted/approved (305) | **No**: approve stamps show even on draft or returned |
| Approval comments | js_editor.html:313 | No |
| Last return reason | js_editor.html:312 (only when `returned`) | Yes |
| Records list stamps | `approverStamps` js_home.html:176-179 | Yes (approved only) |
| Print A4 sheet (form style) | `stampsHtml` print.html:276-289: 園長 cell = last director or **admin** approval, 主任 = last leader, 担任/記録/作成 = creator + `updatedAt` if submitted/approved. Comments at print.html:342 | **No** for 園長/主任 cells |
| Print letter/newsletter | print.html:305-330 | No stamps (good). But **no draft watermark**, so an unapproved parent-facing notice prints like a final one |
| Print form/paste modes | print.html:385-448 | No stamps at all |
| Word/PDF/GDoc (`Exporter.writeRecord`) | Export.gs:249-253: meta line includes the status label, then 「確認：role name（date）」 from approvals | **No** |
| Excel/CSV list column 「確認した人」 | Export.gs:550 | **No** |
| Archived PDF (`pdfUrl`) | Export.gs:377-388 | The snapshot is never invalidated. After edit or reopen, the old PDF with stamps stays linked (`hasPdf`) |
- Template label config `print.stamps` (default `['園長','主任','担任']`, Templates.gs:114) has **no UI**.
- The record renders with the **current** template (`Templates.resolve(r.docType, r.facilityId, r.templateId)`, Records.gs:165). Editing the template later changes how approved records print. The template version is not pinned.

### 1.7 version / baseVersion / 別保存
- The client sends `baseVersion: E.rec.version` and `untouched: !S.dirty` (js_editor.html:562-567).
- The server compares inside the lock (Records.gs:283-300). On a mismatch it inserts a copy:
  - fields: `conflictOf`, title suffix 「（name の別保存 MM/DD HH:MM）」
  - History entry 「別保存」 and Logs.op entry 「同時に直されたため別に保存」.
  - If the original was deleted in the meantime, it is saved as a new record (265-276).
- The response carries `conflict{originalId, copyId, savedBy, savedAt, savedByMe, canEditOriginal, originalDeleted?}`. The UI is `Conflict.show/compare` (js_editor.html:707-779). Apply goes through `records.applyCopy` with `originalVersion`.
- Copies are excluded from refs (Records.gs:499), today's diary (569) and dashboard counts (Oversight.gs:333).
- Templates use the same pattern (`Templates.updateExisting`, Templates.gs:185-219; print.html `saveTemplate` handles `conflict`, 514-530).
- The mock lock is a no-op (`dev/gas-mock.js:125`). Real `LockService` contention, the 30s `tryLock` (Db.gs:166-167) and the `BUSY` error are **untested**.

### 1.8 History and logs
- `History.add` (Log.gs:91-105) writes to the yearly `変更履歴_YYYY` sheets.
  - Records: `flatten()` stores the meta keys plus `c.<field>` (Records.gs:21-29).
  - Status changes store only `{status}` (Records.gs:397). `approvals` and comments are **not** in History; they are only in the `Logs.op` detail (Records.gs:398).
- `Logs.op` (Log.gs:56-66) writes the monthly `操作記録_YYYY-MM`. `Logs.ai` (Log.gs:29-54) writes the monthly `AI利用記録_YYYY-MM` and stores **unmasked** `input` and `instruction` (real names).
- Overlong text goes to Drive `利用記録の全文/<month>` (Log.gs:13-23, not shared).
- Viewers: `history.list` → `Restore.list` (Oversight.gs:16-36), gated by `canView` only. Any viewer in the facility sees the full before/after content. UI: `HistoryView` (js_editor.html:782-807).
- Audit: `Audit.search/detail/exportSheet` (Oversight.gs:202-304).

### 1.9 Notifications (the only channel is `MailApp`)
- `Notify` is at Export.gs:655-696. `send()` → `MailApp.sendEmail({to, subject:'【ほいくAI】…', body + appUrl, name})` (667-672). It sends plain text from the deploying account. Failures are only `console.error`.
- `submitted` (674-680):
  - incident → gated by `notifyIncident` (default TRUE); other docs → gated by `notifySubmit` (default **FALSE**).
  - Recipients are `approvers(facilityId)`: active **leader/director whose `facilityId` equals the record's**, excluding the actor (656-661). hq and admin are never notified. It ignores `approveFlow`.
- `returned` (682-685) goes to the creator and is gated by `notifySubmit`. **With default settings, staff are not emailed when their record is returned.**
- `request` (687-693) goes on a registration request to admins plus the director of the chosen facility.
- There is **no** mail on approve, no reminders or digests, and no time-driven triggers (`ScriptApp.newTrigger` is never used). MailApp daily quota is not checked.
- In-app signals: home `today-strip` (js_home.html:95-104, which shows review/returned/drafts/today's diary per class), sidebar badge `review` (js_core.html:754), and `Shell.refreshCounts` (860-862). These are counted by `Records.counts` (Records.gs:556-572).
- Mock: `MailApp` pushes to `g.state.mails` (`dev/gas-mock.js:156`). Test example: dev/test-server.js:185-191.

---

## 2. Visibility

- **Facilities in scope** come from `Auth.build` (Auth.gs:50-59):
  - admin sees all *active* facilities;
  - hq sees `parseScope(scope)` (empty means none) plus its own `facilityId`;
  - everyone else sees `[facilityId]`.
  - `activeFacilityIds` excludes facilities with `active===false` (Auth.gs:32-36). A deactivated facility's records disappear for everyone, admin included.
- **`canView(rec)` = facility membership only** (Auth.gs:116-118). `classIds` is **not** a visibility filter anywhere. A staff member therefore sees every record of their facility: all classes' diaries, weekly and monthly plans, incidents (with child descriptions), minutes, notices, newsletters, events and custom documents. The same holds for:
  - list/search: `Records.list` (Records.gs:132-158, filters `facilityId∈ctx.facilities`, optional class/status/mine/q);
  - open, print and export: `Records.get` (160-174), `Print.page` (Code.gs:260-287), `Exporter.collect` (Export.gs:438-468), `Exporter.listRows` (532-559, with **content columns** when filtered by docType);
  - history with content: `Restore.list` (Oversight.gs:16-36);
  - trash: `Restore.trash` → `Records.list({deleted:true})` (Oversight.gs:141);
  - as AI reference material: `Records.asText` (Records.gs:575-596), reachable through `ai.draft refs` with arbitrary record ids from the facility; `suggestRefs` (494-553).
- `classIds` is used only for:
  - edit rights (Auth.gs:125);
  - the home 「今日の日誌」 per class (js_home.html:81, 98-102);
  - editor default class (js_editor.html:56);
  - consult class context (Consult.gs:65).
- **Edit**: creator, `editOthers` roles, or staff in the record's class (Auth.gs:121-127). **Delete**: creator or `editOthers` (Records.gs:171, 411).
- **hq**: scope facilities. It has `editOthers` but not approve, so hq edits to submitted or approved records reset them to draft (Records.gs:306). It sees the dashboard, the children list (via `manageClasses`, Master.gs:45) and users up to director.
- **leader**: as well as records, `master.load` returns facility users with emails (Master.gs:32-44) and children.
- **auditor** (`users.auditor` + `auditScope`; admin is automatic):
  - Scope: `Audit.inScope` (Oversight.gs:209-212) works on the log row's `facilityId`.
  - Detail of a consult log includes the whole thread (Oversight.gs:271-273).
  - Viewing the audit screen is itself logged (Oversight.gs:246, 267).
  - **Log attribution is client-supplied** in `ai.refine` (Generate.gs:225 → log 243/247), `ai.transcribe` (271/274) and `ai.extract` (306). A user can pass another facility id, which hides a log from their auditor's scope.
- **Consult threads**: owner only (`getThread`, Consult.gs:41-46). Others see them only through audit.
- **Materials**: facility or `ALL` visible to everyone in scope (Master.gs:344-346). **Any role, staff included, can create** materials for their facility (Master.gs:375-381, no role check). Edit by creator or `editOthers`; `ALL` needs `manageCorp` (370-373).
- **Templates**: visible to facility plus ALL (Templates.gs:21-25); `get` asserts the facility (144).
- Dashboard: `overview` needs `can.dashboard`; `incidents/analyze` need `dashboard||approve` (Oversight.gs:309-424).
- Unauthenticated domain users can list active facility names (Code.gs:27-28, 142-146).
- **Stopped or deleted users**:
  - `Auth.context` throws `STOPPED` or `NOT_REGISTERED` (Auth.gs:96-100). This blocks every API call and the print page.
  - Stopped users cannot re-request access (Master.gs:240). Deleted users can, and get flagged in the note (252).
  - Only an admin can reactivate a stopped user (Master.gs:163-165).
  - Masking still includes stopped users' names (Ai.gs:662 skips only deleted users).
- Existing tests: dev/test-server.js:46-55 (cross-facility), 1070-1082 (hq empty scope). There are **no** tests for class-level confidentiality, multi-account visibility after a facility change, or stop and then Drive access.

---

## 3. Everything that sends data to AI

The `Mask` module is at Ai.gs:643-739.
- `build(facilityIds)` (648-676): only when `maskNames` is TRUE. It covers children and users whose `facilityId` ∈ set. hq or admin users with no facility are never masked. Users from other facilities are not masked.
- `apply`/`restore`: unregistered names, addresses and phone numbers pass through. **Images, PDFs and audio are never masked.**

All calls go through `Ai.chat` (Ai.gs:486-493) or `Ai.transcribe` (575-579). Every call is logged with **raw** input in `aiLog`.

| feature (action) | server code | what is sent | masked? | files/audio |
|---|---|---|---|---|
| Draft (`ai.draft`) | Generate.draft, Generate.gs:97-207 | facility name/kind/policy, class name/age/count, date, field schema, refs (record texts via `Records.asText`, material text ≤6000, client text ≤12000), current content, input, instruction | **Yes** for refs, current, input and instruction (132, 137, 144, 148). Facility/class info is not masked (not personal) | none (files become text first via extract) |
| Weekly reflection from diaries | js_editor.html:499-509 → `ai.draft` | that week's diaries | Yes | – |
| Event → parent notice | js_editor.html:493-497 → `ai.draft` with autoDraft | event record | Yes | – |
| Consult answer → document | js_consult.html:85-92 → `ai.draft` refs kind text | AI answer text | Yes | – |
| Refine/translate/やさしい日本語/枠に収める (`ai.refine`) | Generate.gs:222-252 | one field's text | Yes (237); mask facility only if in scope (229) | – |
| Consult (`consult.send`) | Consult.gs:53-104 | system prompt (role, facility, class), last ≤16 messages (≤16000 chars), text + `attachText` ≤12000 | **Yes** (74, 77) | attachments arrive as **text from `ai.extract`** |
| Transcribe (`ai.transcribe`) | Generate.gs:255-276 → Ai.gs:506-579 | raw audio (OpenAI `/audio/transcriptions` ≤25MB; Gemini inline ≤15MB or Files API ≤45MB) | **No** (audio). The transcript returns to the client unmasked and is logged | client: `Voice.transcribeBlob` / `Voice.fromFile` (js_core.html:626-650) |
| File/photo to text (`ai.extract`) | Generate.gs:279-308 | text/csv: no AI. PDF: Drive OCR first, then **vision AI** fallback (295-296). Images: **always vision AI** (`visionText`, 310-322) with the raw image. Word/Excel/PPT: Drive conversion only | **No** (image/PDF bytes) | callers: editor 写真・ファイル (js_editor.html:209-220), consult attach (js_consult.html:100-108), materials (js_manage.html:612-616), master import non-image files (js_manage.html:537-541) |
| **Materials save → summary** (`materials.save`) | Master.gs:382-393 (call at 385) | `U.truncate(m.text, 8000)` with the prompt 「120字以内で要約」 | **No Mask.apply** (**GAP**, reviewer #2) | Runs automatically whenever `summary` is empty and any key exists. The client blanks `summary` when text changes (js_manage.html:620). The save message says 「保存しています（AIが要約を作ります）…」 (621). There is no opt-out. A failure falls back to the first 120 chars. |
| Template from photo (`templates.ai`) | Templates.gs:313-382 | prompt + optional text + **form image/PDF** | No (expected to be a blank form; not enforced) | js_manage.html:308-315 |
| Roster import (`master.ai`) | Master.gs:265-296 | pasted roster text + images/PDF | **No, by design**. UI warning 「名前やメールアドレスがそのままAIに送られます」 (js_manage.html:525+) | – |
| Incident analysis (`dash.analyze`) | Oversight.gs:394-424 | ≤60 incidents via `Records.asText` (600 chars each) | Yes (401, 411) | – |
| Connection test (`settings.test`) | Code.gs:359-402 | fixed short prompt; transcribe only `checkModel` | n/a | – |
| Model list (`settings.models`) | Ai.gs:594-629 | GET model lists | n/a | – |

- UI copy about masking: draft panel (js_editor.html:112), consult 「写真・ファイルは、そのままAIに送られます。」 (js_consult.html:64), `piiNote` (js_core.html:232-234), help (js_home.html:320), `AI_POLICY_DEFAULT` item 2 (Config.gs:83).
- Kill switch: only `useAudioAI` for transcription (Generate.gs:256; client js_core.html:587/602/642). There is no "save without AI" path for materials, and no per-feature on/off switch.

---

## 4. Drive sharing

All files are owned by the deploying account under the root `ほいくAIのファイル` (`Folders`, Log.gs:144-164; `FOLDER_ID` prop). The single share primitive is `Exporter.share(fileId, email, role)` (Export.gs:42-57):
- It uses `Drive.Permissions.create({role,type:'user',emailAddress}, fileId, {sendNotificationEmail:false})`, falling back to `DriveApp.addViewer/addEditor`.
- It skips the owner, and skips anyone who already has edit access (`hasEditAccess`, 60-69).

| where | trigger | grantee/role | file and folder | lifetime |
|---|---|---|---|---|
| `toDoc` (Export.gs:359-370) | 「Googleドキュメントで開く」 (`export.record` gdoc / `records.doc`) | requester **writer** | Google Doc in `書類/<園>/<年度>/<種類>`; `records.docUrl` overwritten | permanent. **The writer can re-share** (`setShareableByEditors` is never called) |
| `archive` (377-388) via `toPdf` (391) / `export.record` drive | 「PDFをドライブに保管」 | requester reader | PDF in the same folder; `records.pdfUrl` overwritten | permanent |
| `archive` via `autoArchive` (616-628) | approve with `autoPdf` (Records.gs:402) | approver + creator reader (384) | same | permanent |
| `openSaved` (399-412) | 「保管したPDFを開く／前に作ったドキュメントを開く」 (`export.open`) | requester reader (after `canView`) | existing doc/pdf | permanent |
| `saveTemp` (323-329) via `deliver` (336-350) | export with delivery `link`/`both` (iOS or Sites embed, js_export.html:62-65) or file >3MB; for `export.record` pdf/docx, `export.bulk`, `export.list` | requester reader | `ダウンロード用（一時）` | removed after 14 days, but **only when someone exports later** (`tempFolder` cleanup of ≤40 files, 308-320) |
| `Audit.exportSheet` (Oversight.gs:278-301) | auditor 「スプレッドシートに書き出す」 | auditor reader | Spreadsheet in `利用記録の書き出し` with **raw AI inputs** | permanent, never cleaned |

Not shared: `利用記録の全文` text files (Log.gs:18-20), `書式の画像` backgrounds (Templates.gs:285-297, served as a dataUrl by `templates.bg`), `作業用` OCR temp files (trashed, Generate.gs:331-342), temp docs (`withTempDoc` removes them, Export.gs:276-285).

What is recorded about shares:
- Only `Logs.op` rows (actor email, record id, file name): 「ドキュメントに書き出し」, 「PDFで保管」/「PDFを自動で保管」, 「保管したPDFを開く」/「保存したドキュメントを開く」, 「PDFでダウンロード」/「Wordでダウンロード」, 「まとめて書き出し」, 「一覧を書き出し」, 「利用記録を書き出し」.
- There is **no share registry** (fileId, email, role, grantedAt).
- `docUrl`/`pdfUrl` keep only the latest file. Earlier files stay in Drive, still shared.

What happens on user changes:
- **Stop** (`master.user` status 停止, Master.gs:145-198) or **delete** (`master.delete` users, Master.gs:208-226): the app refuses access, but **no Drive permission is revoked**.
- **Facility change**: the user loses app visibility, but keeps Drive access to every file shared earlier.
- **Record deleted or reopened**: the files stay shared and stale. An old PDF still carries the stamps.

Mock gaps for writing tests:
- `Drive.Permissions` implements only `create` (dev/gas-mock-drive.js:454-465). The whitelist allows `get/list/remove/update` (dev/gas-api.json `PermissionsCollection`), but they are not implemented.
- `File` mocks lack `removeViewer/removeEditor/getViewers/setShareableByEditors` (dev/gas-mock-drive.js:340-352).
- The existing helper is `sharedWith(url,email)` (dev/test-server.js:675-679). Related tests: 713-743, 821-843, 866-902, 904-949.

---

## 5. Menus and navigation

- **Routes**:
  - js_home.html: `/`, `/menu`, `/prefs`, `/records`, `/review`, `/trash`, `/help`
  - js_editor.html: `/make/:type`, `/record/:id`
  - js_consult.html: `/consult`, `/consult/:id`
  - js_manage.html: `/templates`, `/template/:id`, `/master`, `/master/:tab`, `/materials`
  - js_admin.html: `/dashboard`, `/audit`, `/settings`
  - Router: js_core.html:665-724. Unknown routes go to home.
- **Side nav and `/menu`** both use `NAV` (js_core.html:743-766; `/menu` renders NAV, js_home.html:135-144).
  - The つくる group always shows 保育日誌, 週案, 保護者への連絡, ヒヤリハット and AIに相談. It has **no** monthly, newsletter, event, minutes or custom.
  - Then come さがす・確認する and 設定 (each with `show()` guards).
- **Bottom nav (phone)**: ホーム / AIに相談 / さがす / メニュー (js_core.html:793-798).
- **Home tiles**: `TILES` (js_home.html:5-26) contains all 9 doc types. `DEFAULT_TILES` per role (28-34) is used unless `prefs.home` is set (`/prefs`, 147-172, shows hidden tiles and stores via `prefs.save` → `Master.savePrefs`).
- Other entry points:
  - consult 「書類にする」: notice, minutes, diary, weekly, incident, event, newsletter, custom; **not monthly** (js_consult.html:86);
  - dashboard 「安全会議の記録を作る」 → minutes (js_admin.html:71);
  - event record → 保護者向けのお知らせ → notice (js_editor.html:493-497);
  - 「この内容をもとに新しく作る」 opens the same type (js_editor.html:680-686);
  - home today-strip → diary per class.

Reachability without customizing (tile = default home tile, nav = side nav//menu, consult = only via consult answer):
| doc type | staff | leader | director | hq | admin |
|---|---|---|---|---|---|
| diary 保育日誌 | tile, nav | tile, nav | nav | nav | nav |
| weekly 週案 | tile, nav | tile, nav | nav | nav | nav |
| notice 保護者への連絡 | tile, nav | tile, nav | tile, nav | tile, nav | nav |
| incident ヒヤリハット | tile, nav | tile, nav | tile, nav | nav | nav |
| monthly 月案 | tile | **none** | **none** | **none** | **none** |
| newsletter 園だより | tile | tile | tile | consult only | consult only |
| event 行事の書類 | tile | tile | tile | consult only | consult only |
| minutes 会議・研修の記録 | tile | tile | tile | tile | consult/dashboard only |
| custom その他の書類 | consult only | consult only | consult only | consult only | consult only |

The reviewer was probably admin: their 5 "missing" types match the admin column. Even with tiles, `/menu` (the only menu on phones) never lists the 5 extra types.

Other UI signals:
- `/records` filter lists all 9 types (js_home.html:205).
- `/templates` lists all 9 types (js_manage.html:10-21).

---

## 6. Settings and per-facility configuration today

- **Corp-wide settings** (sheet `設定`, admin only; `SETTING_DEFS` Config.gs:62-75; UI `/settings` js_admin.html:160-226; server `AppSettings` Code.gs:290-445):
  - `corpName`, `aiDepth` (fast/auto/deep), `maskNames` (TRUE)
  - `useAudioAI` (TRUE), `notifyIncident` (TRUE), `notifySubmit` (FALSE)
  - `approveFlow` (any | director), `autoPdf` (FALSE)
  - `consultNotice`, `aiPolicy` (default `AI_POLICY_DEFAULT` Config.gs:81-89)
  - `model.<feature>` for draft, refine, consult, vision, template, import, summary, analyze, transcribe
- Setup checklist: `AppSettings.checklist` (Code.gs:431-442).
- **Script Properties**: `OPENAI_API_KEY`, `GEMINI_API_KEY`, `AI_MODELS_OPENAI`, `AI_MODELS_GEMINI`, `AI_MODEL_ISSUES`, `EXPORT_ISSUES`, `FOLDER_ID`, `DB_ID`.
- **Per facility** (`園` sheet, Config.gs:100-104): `name, kind, address, tel, director (free text), policy` (fed into the draft prompt, Generate.gs:123), `order`, `active`. Edited by hq/admin, or a director for their own facility (Master.gs:64-89).
- **Per facility templates** (`書式`, Templates.gs):
  - fields: label, type, required, hint, aiHint, options, table rows/columns; locked standard fields cannot be removed (`ensureLocked` 83-100);
  - print: paper, orientation, offsetX/Y, fontMax/Min, frame, labels, `stamps` (no UI), `bgFileId`, boxes;
  - `isDefault`, `note`;
  - a corp-wide `ALL` tier;
  - default print boxes exist **only for diary and weekly** (`DEFAULT_PRINT` Config.gs:371-391).
- **Per facility data**: classes (`teachers` is free text, not linked to users), children (for masking), materials.
- **Per user**: role, facilityId, classIds, scope (hq), auditor, auditScope, status, prefs (home tile order).
- **Not configurable per facility**: approval route or required approver per docType, approveFlow, notification on/off or recipients, autoPdf, masking, AI on/off per feature, business days (the dashboard assumes Mon–Fri, Oversight.gs:321-325), retention, and stamp labels in the UI.

---

## 7. Known untested areas (code paths)

- **Mic: live recognition.** `Voice.startLive` uses the Web Speech API, `ja-JP`, continuous, and auto-restarts on `onend` (js_core.html:556-600). On error it does the following:
  - `not-allowed` → help dialog;
  - other errors → falls back to recording (585-589).
- **Mic: recording.** `Voice.startRecord`:
  - uses MediaRecorder with mime preference webm/opus → webm → mp4 → ogg;
  - auto-stops at 10 min;
  - rejects recordings under 2000 bytes (601-625).
  - The upload is a base64 data URL through `google.script.run` (626-633).
- **Mic: file upload.** `Voice.fromFile` accepts files up to 24MB, which is about 32MB as base64. The `google.script.run` payload limit and the 6-minute limit (`Ai` budget 330s, Ai.gs:18) are unverified on real devices. `Voice.help` (651-661).
- **Mic inside a Google Sites or GAS iframe**: permission is unverified. The README says to open the app in a separate tab.
- **Camera**: there is no `capture` attribute anywhere. `pickFile` supports `opts.capture` but no caller passes it (js_core.html:477-500).
  - Images are shrunk to JPEG (`shrinkImage` 504-517).
  - HEIC that the browser cannot decode passes through. OpenAI rejects HEIC (Ai.gs:283-285).
  - Template background uses `maxPx:1600` (js_manage.html:218).
- **Print onto existing forms**: print.html is opened by `UI.openTab(url?page=print&id&mode)` (js_editor.html:645-650; `Print.page` Code.gs:260-287).
  - Modes: `sheet` (A4), `form` (absolute mm boxes on the template paper; `onForm` toggles text-only vs frames and labels; offsets; `fit()` shrinks font from fontMax to fontMin and warns), `paste` (cut-out boxes) and `test` (grid alignment for templates) (print.html:220-541).
  - Offsets and boxes are saved back through `templates.boxes` → `Templates.saveBoxes` (Templates.gs:274-282). They are stored **per template, not per printer or device**.
  - Unverified: printer hardware margins (boxes under about 4mm get clipped), the user selecting 100% and no margins (print.html:486 hint only), `@page size` on Safari/iOS, B4/A3 trays, landscape weekly.
  - The `form` mode button is disabled when the template has no boxes (js_editor.html:637). That covers 7 of 9 types by default.
- **Notifications**: see 1.9. Real MailApp delivery, quota and the sender identity are unverified. There is no in-app inbox.
- **Concurrent edit**: see 1.7. Real LockService contention, `SpreadsheetApp.flush` timing, and `setStatus` without a lock are unverified. E2E covers the conflict UI (dev/e2e.js:340-415) with one mock process.
- **The 8 non-diary types**: server export works in the mock (dev/test-server.js:713-743, `fullRecord` 688-700). E2E covers diary, weekly (leader), incident, notice and consult only (dev/e2e.js shot list). There is no E2E coverage for save, submit, approve or print of monthly, newsletter, event, minutes or custom.

---

## 8. Test harness hooks (for acceptance criteria)

- `dev/test-server.js`:
  - `seed()` (dev/seed.js) returns `{g, f1(さくら), f2(ひまわり), usagi, risu}`.
  - Users (`USERS`): admin, hq (scope `*`, auditor), director(f1), leader(f1, class risu), staff(f1, class usagi), staff2(f2).
  - Helpers: `g.as(email)`, `g.api(action, payload)`, `throwsCode(fn, code)`, `tryCode`, `g.state.aiCalls` (all AI request bodies), `g.state.mails`, `g.drive.peek(id).shares`, `g.drive.find(pred)`, `sharedWith(url,email)`, `g.context.<GlobalName>` for monkey-patching.
- `dev/fake-ai.js`: deterministic draft, template and transcript answers. A draft returns `missing` but has no inline 要確認 (line 125).
- `dev/e2e.js`: Playwright; `open(browser, who, device)` via `?as=` cookie (dev/server.js:45-52), `shot()` (fails on horizontal overflow), `nav(page, path)`, `waitIdle`. It has 52 screenshots.
- Mock limits to fix before writing sharing or lock tests: Drive permission remove/list, `File.removeViewer/removeEditor/getViewers`, and LockService contention (always succeeds).
