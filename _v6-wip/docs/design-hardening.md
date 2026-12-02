# ほいくAI v6: hardening the parts the reviewer could not verify

Lens: everything the reviewer marked 未検証 (the 8 non-diary types, the real microphone and camera, printing onto existing forms, notifications, simultaneous editing) plus GAS platform limits. The goal is to make these correct before any 園 depends on them.

Baseline: commit 7671814. `node dev/test-server.js` reports 66 passed. Nothing under `/home/user/testar/hoiku-ai` was changed.

Repro scripts used for this note live next to it:
- `/tmp/claude-0/-home-user-testar/8fee5ed7-9c25-504d-a592-94b019ec12b1/scratchpad/v6/repro/probe.js`
- `/tmp/claude-0/-home-user-testar/8fee5ed7-9c25-504d-a592-94b019ec12b1/scratchpad/v6/repro/race.js`

Both run against the dev mock and change no repo files.

Other lenses already cover approval semantics (design-leader LDR-*, design-integrity SEC-01/02), AI send controls (SEC-03..06), visibility (SEC-07, HQ-03), Drive share revocation (SEC-08/09, HQ-02) and nightly jobs (HQ-17). This note does not redesign those. Where it touches them, it names the dependency instead.

---

## 0. New findings (confirmed by running the mock or by reading code; `file:line` = src/ unless noted)

| # | Finding | Evidence |
|---|---|---|
| F1 | **A lost approval stamp under concurrency.** The leader reads the row, then the director approves, then the leader writes. The result is `approvals = [leader]`, status `approved`, and the director's stamp is lost. `setStatus` reads the row outside the lock (Records.gs:363). Only the single `Db.update` is locked (Db.gs:266). | race.js prints `approvals after race: leader \| status: approved` |
| F2 | **A conflict copy (別保存) can be submitted.** This leaves two submitted records for the same day and class. | probe.js #3 → `submitted` |
| F3 | **Two originals of the same class diary on the same day.** Two people (or one retried request) can create them. `insertNew` has no uniqueness check, and the new-record path does not lock check+insert (Records.gs:247-249). | probe.js #4 |
| F4 | **A network retry after a successful save makes a 別保存 of your own text.** The client never learned the new version, so the next save sends an old `baseVersion` (js_editor.html:566; Records.gs:285). A retry of a **new** record makes a duplicate record. | code reading |
| F5 | **Pressing submit twice sends the mail twice.** There is no status precondition and no dedupe. | probe.js #6 → 2 mails |
| F6 | **Weekly plans accept any start day.** Print labels the week as `X月Y日（月）〜…（土）` no matter which day was stored (print.html:243). AI table rows are mapped by index, so a plan for a week with a Monday holiday shifts every day by one (Generate.gs:180-182). | probe.js #5 stores Wednesday 2026-12-02 |
| F7 | **The AI's date, datetime, month, time and number values are not normalised** (Generate.gs:190). For example, `"2026-12-01 10:30"` or `"10時半ごろ（要確認）"` in incident `occurredAt` is silently dropped by `<input type=datetime-local>` (js_editor.html:379). `describeFields` describes `time` and `number` as "文章（改行可）" (Generate.gs:54). | code reading |
| F8 | **Minutes and custom records store a stray `issueDate`.** `defaultContent` adds it (js_editor.html:31), and `cleanContent` keeps unknown keys (Records.gs:119). The change history then shows the raw label `c.issueDate`. The incident key `reporter` is stored but is never a field, so it is never printed or exported. | probe.js #1 |
| F9 | **その他の書類 loses its fields in CSV and Excel.** Export uses `DOC_TYPES.custom.fields` (date, body), not the facility template (Export.gs:539-543). Titles are all `12/2の書類` (Records.gs:58). | probe.js #2: header has only 「内容」 |
| F10 | **The newsletter print hardcodes the column keys `class` and `text`** for 各クラスの様子 (print.html:330). If a 園 edits those columns, the section disappears. | code reading |
| F11 | **Paste mode never offers date or select fields** (print.html:408). For example, the incident's 場所, 種類 and けがの程度 cannot be cut and pasted onto a paper 事故報告書. | code reading |
| F12 | **"Today" is frozen at page load** (`todayIso()` = `S.boot.today`, js_core.html:205). A classroom tablet left open overnight creates the next day's 日誌 dated yesterday. The fallback `new Date().toISOString()` is the UTC date, which is wrong before 09:00 JST. | code reading |
| F13 | **A save can fail halfway.** `History.add` runs after the body and record are written (Records.gs:310-313). `History.shrink` truncates only values over 8,000 chars (Log.gs:107-116). A content of about 48k chars with many quote characters (tables) can pass the body cell limit but fail on the history cell. The user then sees an error for a save that did happen, and the retry makes a 別保存 (F4). The TOO_LONG message says 「1項目あたり」, but the limit applies to the whole record (Db.gs:122). | code reading |
| F14 | **Live speech recognition in Chrome or Safari sends audio to the browser vendor.** The AI policy text does not mention this (Config.gs:83). Android Chrome with `continuous=true` can return the same final result more than once, and `startLive` appends each one (js_core.html:574). | code reading plus known platform behaviour (verify on device) |
| F15 | **Recording stops quietly when the phone screen locks or the tab is hidden.** No wake lock and no `visibilitychange` handling (js_core.html:601-625). | code reading |
| F16 | **Drive OCR runs first for PDFs** (Generate.gs:295). Drive OCR is documented as limited (about 2 MB, first pages only; verify the current limits). A longer PDF returns partial text, and nothing warns that the AI fallback was skipped. The OCR working copies of photos and PDFs go to the deploying account's trash with `setTrashed` (Generate.gs:341), where they stay for 30 days. `Exporter.trash` removes files for good instead. | code reading |
| F17 | **Every PDF, Word and xlsx export creates a Google Doc or Sheet.** These count against the daily Document and Spreadsheet creation quotas. A 30-item ZIP export, which converts each record one at a time, can approach the 6-minute limit (Export.gs:495-501). When the run is killed, the `finally` that trashes the temporary documents never runs. | code reading |
| F18 | **`Out.env().sites` tests only `sites.google.com`** (js_export.html:52). Embeds served from `*-sites.googleusercontent.com` may be missed. | code reading |

What is uncertain and must be checked on real devices (none of these can be settled in the mock):
- Whether the HtmlService web-app iframe (`*.script.googleusercontent.com` inside `script.google.com`) has `allow="microphone"`. Public material only says that add-on iframes carry camera and microphone, and that developers cannot set the `allow` attribute (feature request: gist.github.com/mhawksey/5229abc45a0c39fc7cc4b60b9145f0b7). A forum thread reports a `NotAllowedError` for the camera in a web app. The design must therefore **detect** what works and must never assume it.
- The `google.script.run` argument limit. The only figure found is about 50 MiB, from a single community test; Google documents no limit.
- Whether `window.print()` inside the iframe paginates on iOS Safari.
- Whether Safari honours `@page { size }`.

These go into the 端末の確かめ page (HD-15). That way each 園 verifies them on its own devices, and HQ sees a matrix of the results.

---

## 1. Principles for this lens

1. **Detect, then offer what works.** Never show a button that silently fails. Every failure has a named cause and a next step in plain Japanese.
2. **Every write that compares and then changes runs inside one lock with fresh reads.** This covers status, approvals, delete, restore, apply-copy and create-with-uniqueness.
3. **Every retry is idempotent.** This covers saves, submits, approvals, mails and exports.
4. **Validate before any write.** A save either writes everything (body, record, history) or nothing.
5. **Each of the 9 types is a first-class test subject.** One fixture file drives server tests and browser tests for every output.
6. **Field verification is built into the app.** A 「端末の確かめ」 page and a 「動作の点検」 button let 園 and 本部 verify microphone, camera, printing and mail on their own devices and deployment before going live.
7. **Long jobs are split into steps the client drives.** No single call should come near 6 minutes.

---

## 2. Spec items

### HD-01 (P0) The 9 document types: an end-to-end matrix and the type-specific fixes

**Who:** 保育者 (they write every type), 主任・園長 (they approve and print), 本部 (yearly binding).

**Problem:** Only the diary was tested end to end. F6, F8, F9, F10 and F11 are real bugs in the other types. The existing export test (dev/test-server.js:713-743) checks only the first text field and the first table column of each type.

**Design**

1. **Fixture.** `dev/fixtures/doc-types.js` holds one realistic record per type. Every field gets a distinct, searchable value, such as 「月案ねらい★」. Table cells are numbered.
   - weekly: 6 day rows.
   - newsletter: 4 schedule rows and 3 class rows.
   - event: 5 program rows.
   - minutes: 3 todo rows.
   - diary: 2 rows of 個別の記録.
   - incident: a datetime, 3 selects and 「記入者」.
2. **Coverage helper.** `coverage(text, docType, fixture)` returns the fixture values missing from an output. It knows the intentional omissions in `OMIT`: notice `kind` in the letter layouts. Every other field must appear.
3. **Fix F6 (weekly).**
   - `Records.prepare` snaps the weekly `weekStart` to Monday with `U.weekStart` and returns `adjusted:{weekStart:'2026-11-30'}`.
   - The editor shows the toast 「週のはじめを月曜日（11/30）にそろえました」.
   - The editor shows the range under the date field: 「11月30日（月）〜12月5日（土）」.
   - print.html `weekLabel(v, rows)` computes the end as start + rows.length−1 and prints the real weekdays.
4. **Fix F8 (stray keys).**
   - `defaultContent` sets `issueDate` only for newsletter.
   - `cleanContent(fields, content, prevContent)` keeps an unknown key only if it was already in the stored content. This still protects data from fields a template removed, but new stray keys from the client are dropped.
   - `Records.labelOf` renders an unknown key as 「（今の書式にない項目）issueDate」 instead of `c.issueDate`.
   - Incident: add the field `{key:'reporter', label:'記入者', type:'text'}` (not locked) after `parentContact`. It is prefilled, so it prints and exports.
5. **Fix F9 (custom).**
   - Add `{key:'subject', label:'件名', type:'text', required:true}` to `DOC_TYPES.custom`.
   - `autoTitle(docType, content, classId, date, tpl)` → `c.subject || tpl.name + ' ' + md`. Example: 「12/2 避難訓練の記録」.
   - Drive folder for custom: `その他の書類/<書式名>`.
   - `Exporter.listRows`:
     - When `docType` is given, take the columns from the union of fields of the templates actually used by the rows (`Templates.resolve` per `templateId`, cached), keyed by field key.
     - Add a 「書式」 column.
     - Accept an optional `templateId` filter. The `/records` filter offers 書式 when the type is custom.
6. **Fix F10 (newsletter).** The class section uses `f.columns[0]` as the heading and `f.columns[1]` as the text, not the hardcoded keys.
7. **Fix F11 (paste).** `pasteItems` lists every field. date, datetime, month and select fields are listed **unchecked** by default.
8. **Status mark on parent-facing outputs.** This means letter and newsletter in print, PDF and Word. While the status is not `approved`, show the band 「確認前の下書きです」:
   - on screen in the print toolbar;
   - as a small grey footer line in the printed or exported file.

   Stamps and other status rules follow LDR 2.7 and SEC-02.
9. **Server matrix test.** For each type:
   - staff, or leader for non-class types, saves → submits;
   - a different approver approves;
   - check the print data (`doGet page=print`, both `mode=sheet` and `mode=paste`), `export.record` pdf / docx / gdoc / drive, `export.bulk` pdf of 2 records of the type, and `export.list` csv / xlsx with `docType`;
   - `coverage()` must be empty for each output.
10. **Browser matrix (dev/e2e.js).** For each type:
    - phone 390px: `/make/<type>` → fill from the fixture → 下書き保存 → 提出する;
    - tablet: the leader opens `/review` → 確認しました;
    - open print `sheet`, `paste` and `form` (when the type has boxes, see HD-11);
    - assert that the print page's `innerText` contains every fixture value and that the editor has no horizontal overflow;
    - screenshots `type_<docType>_{edit,print_sheet,print_paste}`.

**Files:** src/Config.gs, src/Records.gs, src/Export.gs, src/print.html, src/js_editor.html, src/js_home.html (filter), src/Templates.gs, dev/fixtures/doc-types.js (new), dev/test-server.js, dev/e2e.js

**Acceptance**
- test-server 「9種類：保存→提出→別の人が確認→印刷データ・PDF・Word・ドキュメント・ドライブ・まとめて・CSV/Excelに、全部の項目が出る」 passes with an empty `coverage()` for 9 × 9 outputs.
- Weekly saved with `weekStart:'2026-12-02'` returns `date:'2026-11-30'`, `adjusted.weekStart:'2026-11-30'`. print `weekLabel('2026-11-30', 6 rows)` → 「11月30日（月）〜12月5日（土）」.
- A minutes record saved with an extra `issueDate` has no `issueDate` in `records.get().content`. No `history.list` item label starts with `c.`.
- A custom template with fields 訓練の種類 and 避難にかかった時間: the CSV header contains both labels and 「書式」. The title is 「<件名>」 or 「12/2 避難訓練の記録」.
- A newsletter template whose class columns are renamed to keys c1/c2 still prints the class sections.
- The incident paste list contains 場所・種類・けがの程度, unchecked.
- e2e produces 27 new screenshots with no overflow failures.

**Risks**
- Snapping `weekStart` changes the meaning for 園 whose week starts on Sunday. The fix applies only when the template's day rows begin with 月, and the toast tells the user what happened.
- Adding `custom.subject` to existing custom templates: `ensureLocked` adds only locked fields. Make `subject` required but not locked, so existing templates are unaffected and `autoTitle` falls back to the template name.

---

### HD-02 (P0) Take AI drafts in the exact shape of each field

**Who:** 保育者 (incident time, weekly days), 主任 (checks values that were dropped without warning).

**Problem:** F7 and F6. A datetime or date the AI returns in a slightly different format disappears without warning. 「（要確認）」 cannot be put into a date or select input. Fixed-row tables shift by one day.

**Design**
1. **Normalise every typed value.** Add `Generate.normalize(f, v, baseDate)` → `{value, ok, raw}`:
   - **date:** accepts `YYYY-MM-DD`, `YYYY/M/D`, 「12月1日」 (year taken from `baseDate`), and 「今日」「昨日」 relative to `baseDate`.
   - **datetime:** accepts `YYYY-MM-DD HH:MM`, `…THH:MM(:SS)`, and 「10時半」「10:30」 (date taken from `baseDate`). Output is `YYYY-MM-DDTHH:MM`.
   - **month:** `YYYY-MM` or 「12月」.
   - **time:** `HH:MM` or 「10時半」.
   - **number:** full-width or half-width digits; for example 「１２名」 → `12`.
   - **select:** an exact or partial match. Falling back to 「その他」 adds a note.
2. **Report values that do not fit.** When `ok` is false, the value becomes `''` and `missing` gets 「発生日時：AIの答え『10時半ごろ』を日時にできませんでした（要確認）」. The raw text comes back in `rawTyped[key]`. The editor shows it under the field as a hint, 「AIの読み取り：10時半ごろ」. This stays compatible with the 要確認 gate in LDR §3: an empty required field blocks submit.
3. **Describe every type in the prompt.** `describeFields`:
   - time → 「形式: 時刻 HH:MM」
   - number → 「形式: 数字だけ」
   - all typed fields → 「わからないときは空にして missing に書く（『要確認』を値に入れない）」
4. **Map fixed-row tables by label.** Rows go into `f.rows` by their row label (`row`/`曜日` normalised, so 「火曜」→「火」). Index order is used only when no row label matches.
5. **Defensive client check.** After filling, if `input.value !== v` for a date, datetime, month, time or number input, the editor marks the field 要確認 and shows the raw value.

**Files:** src/Generate.gs, src/js_editor.html, dev/fake-ai.js (add a `state.fake.draft` override), dev/test-server.js

**Acceptance**
- With fake draft `{occurredAt:'2026-12-01 10:30'}`, the API returns `'2026-12-01T10:30'`.
- With `{occurredAt:'10時半ごろ（要確認）'}`, the API returns `''`, `missing` has an item containing 「発生日時」, and `rawTyped.occurredAt` is set.
- Weekly fake rows `[{row:'火',activity:'A'},{row:'水',activity:'B'}]` land on index 1 and 2, with 月 empty.
- The prompt in `g.state.aiCalls` contains 「形式: 時刻」 and 「形式: 数字だけ」 for a template with time and number fields.
- e2e: an incident draft whose datetime does not fit shows the hint and the 要確認 mark, and submit is blocked by the 要確認 gate.

**Risks:** Over-eager parsing could invent a date. Parse only from explicit patterns and `baseDate`, never by guessing the year from a free sentence.

---

### HD-03 (P0) Every status change under one lock, bound to the version that was read

**Who:** 主任・園長 (two approvers), 保育者 (withdrawing while being approved), 本部 (trust in stamps).

**Problem:** F1 is confirmed. `setStatus`, `remove`, `undelete` and `restoreFields` read outside the lock (Records.gs:362-471). An approval can land on content the approver never saw.

**Design.** This is the mechanism under LDR §2.5 and SEC-01.

1. **One locked wrapper.** `Records.mutate(id, ctx, fn)` = `Db.withLock(() => { const r = Db.get('records', id) /* fresh */; … fn(r) … }, ['records','bodies'])`.
   - It is used by `setStatus`, `remove`, `undelete`, `restoreFields`, `applyCopy` and `writeExisting`.
   - `Notify.*` and `Exporter.autoArchive` run **after** the lock is released, so the lock is never held during Drive work or mail.
2. **Approve and return carry `version`.** The approve and return payload carries the `version` the approver saw. Inside the lock:
   - if `r.version !== p.version`, fail with `CHANGED` and the message 「開いたあとに内容が直されました（○○さん 10:42）。新しい内容を読んでから確認してください。」;
   - the client reloads and highlights the fields changed since that version, using the history entries between the two versions.
3. **A record-wide revision.** Add the column `rev` (num). It goes up on every write: content, status, delete or approval. `version` stays the content version.
   - The editor sends `baseRev` with saves.
   - If only `rev` changed (for example, an approval happened while staff were editing), the server returns `STATUS_CHANGED` with the new status and approvals.
   - The client asks: 「開いているあいだに 園長が確認しました。保存すると確認がはずれ、もう一度確認が必要になります。保存しますか？」.
   - A save with `confirmReopen:true` goes through.
4. **Delete during approval.** `remove` refuses `submitted` records unless the caller withdraws first, and refuses `approved` records as in LDR. An approver whose record was deleted meanwhile gets 「この記録は○○さんが削除しました（削除したものから戻せます）」.
5. **Mock support for interleaving.** dev/gas-mock.js:
   - `LockService.getScriptLock().tryLock()` runs any functions queued in `g.state.onLock` before granting. A queued function is "another user's request that held the lock first".
   - `g.state.lockBusy = n` makes the next n `tryLock` calls return false.

**Files:** src/Records.gs, src/Oversight.gs (Restore.apply), src/Config.gs (`rev` column), src/js_editor.html, dev/gas-mock.js, dev/test-server.js

**Acceptance**
- With an `onLock` hook in which the director approves during the leader's approve, the final `approvals` contains **both** director and leader.
- Approve with a stale `version` → `CHANGED`, and the status is unchanged.
- An editor save after a concurrent approve → `STATUS_CHANGED`; with `confirmReopen` it saves and the status follows the reopen rule.
- `lockBusy=1` on save → the client retries once automatically (HD-04 `saveId`), and the user sees no error.
- All 5 functions above are covered by a test asserting that they read inside the lock: count `Db.get` calls made before `tryLock` in the mock = 0.

**Risks**
- Longer lock hold times. Keep Drive, mail and AI work outside the lock, and measure with `console.warn` when the wait exceeds 5 s.
- This item depends on the transition table from LDR. It does not define its own.

---

### HD-04 (P0) No double sends, no duplicate originals

**Who:** 保育者 on weak Wi-Fi in the classroom, 主任 (cleaning up duplicates), 本部 (counts).

**Problem:** F2, F3, F4 and F5.

**Design**
1. **`saveId` on every save.** The client generates a `saveId` (uuid) per attempt and keeps `E.lastSaveId`. The server stores `lastSaveId` and `lastSaveBy` on the record (new columns).
   - If `baseVersion` is stale **but** `p.prevSaveId === existing.lastSaveId` and `existing.contentBy === ctx.email`, the intervening version came from this same screen. The save is applied normally, with no 別保存.
   - If `p.saveId === existing.lastSaveId`, the request is a retry of a save that already happened. Return the current record unchanged.
2. **`clientKey` for new records.** The client generates `clientKey` once per new screen (`/make/...`). `insertNew` first searches `records.clientKey` for that key, created by the same user in the last 48 h. If found, it behaves as an update of that record. The `clientKey` column is new.
3. **One original per class and date for class types.** diary (class+date), weekly (class+weekStart) and monthly (class+month) get a uniqueness check inside the lock on create.
   - If a live, non-copy original exists, the new content is saved as a 別保存 of it (`conflictOf`), and the response carries `conflict{reason:'sameDay'}`.
   - The UI says 「この日のうさぎ組の日誌は、○○さんがもう作っていました。あなたの内容は『別保存』にしました。見くらべて反映できます。」.

   This is the server half of design-staff S17, which also opens the existing diary from the 今日の日誌 strip.
4. **A conflict copy cannot be submitted.** `submit` refuses records with `conflictOf` with the code `COPY`: 「別保存のままでは提出できません。『見くらべる』から元の記録に反映してください。」. The editor hides 提出する on copies and shows 見くらべる instead.
5. **Repeated status actions are no-ops.** A second submit, approve or return with the same intent returns the current record with `already:true` and sends no new notification. The mail dedupe key is `kind + recordId + to + submittedAt` (see HD-12).
6. **Client behaviour.**
   - Buttons are disabled while a call is in flight.
   - On `NETWORK` or `TIMEOUT` the client retries once with the same `saveId` or `clientKey`, then shows 「保存できたか確かめています…」 and re-reads the record before saying it failed.

**Files:** src/Records.gs, src/Config.gs (`lastSaveId`, `lastSaveBy`, `clientKey`), src/js_editor.html, src/js_core.html (call retry), dev/test-server.js, dev/e2e.js

**Acceptance**
- A save with a stale `baseVersion` and a matching `prevSaveId` from the same user → no copy. The same call from another user → a copy, as today.
- `records.save` new, called twice with the same `clientKey` → 1 record.
- A second new diary for usagi on 2026-12-03 → `conflict.reason==='sameDay'`, and `conflictOf` = the first record.
- Submitting a conflict copy → `COPY`.
- A double submit → status submitted and exactly 1 mail.
- e2e: block the first `/__run` response (Playwright `route` abort after the server handled it), then tap 保存 again → no 別保存 modal, and one record in `/records`.

**Risks:** `clientKey` lookups scan the records sheet. Use `Db.whereEquals` on the `clientKey` column (TextFinder), not `Db.all`.

---

### HD-05 (P0) Check sizes before writing; never half-write

**Who:** 主任 (long meeting minutes from a transcript), 保育者 (notices with several translations), 本部 (no lost or partial records).

**Problem:** F13. The 49,000-character limit applies to the whole record's content JSON. History can fail after the body has been written.

**Design**
1. **Measure first.** `Records.prepare` measures `JSON.stringify(content).length` and the projected history JSON size **before** any write.
2. **Content larger than one cell is split.**
   - The body is stored as chunks: column `content` plus new column `contentMore` (json array of up to 3 extra chunks of 45,000 chars each). That gives about 180k chars per record.
   - `Db` gets `bodyWrite` and `bodyRead` helpers that join the chunks.
   - Search (`Db.search('bodies', …, 'content')`) also searches `contentMore`.
3. **Over the hard cap (180k): refuse before writing,** naming the longest field: 「内容が長すぎて保存できません（書類全体で約18万字まで）。いちばん長い項目：『話し合った内容・学んだこと』（12万字）。文字起こしは要点にまとめてから貼ってください。」.
4. **History is always written.**
   - `History.shrink(obj, budget)` truncates values from the largest down, iteratively, until `JSON.stringify` ≤ 45,000. Each truncated value is marked 「…（長いため一部だけ記録）」.
   - Writes happen in the order history first, then body, then record. Because sizes were validated first, nothing can fail on size halfway.
5. **AI logs and op logs keep using `Logs.fit`** (Drive overflow), which already works.
6. **Client warning.** The editor's per-field counter warns at 20,000 chars in any one field with 「とても長い文章です。印刷や保存に時間がかかります」.

**Files:** src/Records.gs, src/Db.gs, src/Log.gs, src/js_editor.html, dev/test-server.js

**Acceptance**
- A monthly record with seven 7,500-char fields plus a 200-row table saves. `records.get` returns identical content, and one history row exists.
- A 200k-char record → `TOO_LONG` naming the field, with no body, record or history row written (check sheet row counts before and after).
- A crafted case that makes the history JSON exceed 49k → history row written with the truncation mark, and the save succeeds.

**Risks:** Changing the body storage shape. Reads must accept both the old single-cell shape and the new one; no migration is needed.

---

### HD-06 (P0) Screens left open for a long time

**Who:** classroom tablets that are never closed, 保育者 on the early shift (before 09:00 JST), everyone after the admin redeploys.

**Problem:** F12. The Google session can also expire mid-edit. After a redeploy, old pages keep running old client code against the new server.

**Design**
1. **The client keeps its own clock.**
   - At boot, store `S.clockSkew = serverNowMs - Date.now()` (boot returns `nowMs`).
   - `todayIso()` = the JST date of `Date.now() + S.clockSkew + 9h`. Asia/Tokyo has no DST.
   - `nowLocalInput()` uses the same clock.
2. **Day rollover.**
   - On `visibilitychange` to visible, on route to `/`, and every 10 minutes while visible, compare `todayIso()` with `S.lastDay`.
   - If the day has changed: refresh `home.counts`, which now also returns `today` and `nowMs`, and re-render home.
   - In the editor, a new (unsaved) diary whose date equals yesterday shows the notice 「日付が変わりました。今日（12/2）の日誌にしますか？」 with the buttons [今日にする] [このまま].
3. **Session expiry.** When the error is `AUTH` (js_core.html:267), keep the editor content and show a dialog: 「ログインが切れました。いまの内容はこの端末に一時保存しました。『開き直す』を押すと続きから書けます。」. The local backup (design-staff S6) is restored after re-open.
4. **Version skew.** Every `api()` response includes `v: APP_VERSION`. When the client sees a different version:
   - the banner 「新しい版になりました。保存してから『開き直す』を押してください。」 appears;
   - saves keep working;
   - unknown actions return the existing message with the code `OLD_CLIENT`.

**Files:** src/Code.gs (boot `nowMs`, `v` in `ok_`), src/Records.gs (counts → `today`), src/js_core.html, src/js_home.html, src/js_editor.html, dev/e2e.js

**Acceptance**
- e2e with Playwright `page.clock`:
  - open at 2026-12-01 23:50 JST and advance 20 min → the home strip shows 12/2, and `/make/diary` defaults to 2026-12-02;
  - a new diary opened before midnight shows the 日付が変わりました prompt after.
- At 08:30 JST with the server boot `today` missing, the date is the JST date, not the UTC date.
- A response with `v` different from the client version shows the banner exactly once.

**Risks:** A badly set device clock. The server offset (`clockSkew`) corrects it.

---

### HD-07 (P0) Microphone: check first, always offer a working path

**Who:** 保育者 (「話して入力」 is the core time-saver), 園長 (support calls).

**Problem:** It is unknown whether `getUserMedia` and Web Speech work inside the GAS web-app iframe, inside a Google Sites embed, on iOS Safari and on Android Chrome. Today the help dialog appears only after a failure, and it gives no cause. F14 and F15 add duplicated text and lost recordings.

**Design**
1. **`Voice.probe()`** runs on the first mic tap, not at boot, so no permission prompt appears before the user asks. It returns:
   - `env`: ios, android, desktop, inSites (ancestorOrigins match `sites.google.com` or `sites.googleusercontent.com`, fixing F18), frameDepth;
   - `policy`: `(document.permissionsPolicy || document.featurePolicy)?.allowsFeature('microphone')`, written without `?.` in code; true, false or unknown;
   - `perm`: `navigator.permissions.query({name:'microphone'})` inside try; granted, denied, prompt or unknown;
   - `canLive` and `canRecord`.
2. **Mic sheet 「声で入力する」.** The sheet lists only the options that can work, in this order:
   - **A.** 「この画面で話す（その場で文字に）」 — when `canLive` and policy is not false.
   - **B.** 「録音して文字にする」 — when `canRecord`, policy is not false, and `useAudioAI`.
   - **C.** 「キーボードのマイクで話す」 — always shown. It focuses the target field so the keyboard opens, and shows a device hint:
     - iPhone: 「キーボードの🎤（右下か左下）」;
     - Android (Gboard): 「キーボード右上の🎤」;
     - Windows: 「Windowsキー＋H」;
     - Mac: 「fnキー（🌐）を2回」.
   - **D.** 「録音アプリのファイルを読み込む」 — `useAudioAI`. Includes the iPhone tip 「ボイスメモ → 共有 → “ファイル”に保存」.
   - **E.** 「別のタブで開く」 — only when `inSites`.

   After a successful A or B, the sheet remembers the choice and skips itself on later taps, unless an error happens.
3. **Error taxonomy.** One function, `Voice.explain(err, probe)`, maps each failure to a cause and next step:
   - `NotAllowedError` with policy false → 「この開き方（埋め込み）ではマイクが使えません」 → C, D, E.
   - `NotAllowedError` with permission denied → 「マイクが『許可しない』になっています」 + per-browser steps:
     - Chrome: 「アドレスバー左の鍵 → マイク → 許可」;
     - iPhone: 「ぁあ → Webサイトの設定 → マイク」.
   - `NotFoundError` → 「マイクが見つかりません」.
   - `NotReadableError` / `AbortError` → 「ほかのアプリがマイクを使っています（通話や録音を終えてから）」.
   - Speech `network` → 「音声認識につながりません」 → falls back to B.
   - `service-not-allowed` → 「iPhoneの『Siriと音声入力』がオフかもしれません」 → B.
   - `language-not-supported` → C.
   - Each failure is logged with `Logs.op('マイクが使えなかった', env/policy/error name)` (no audio, no text), and counted in HD-15.
4. **Live recognition robustness.**
   - Android dedupe: if a new final result starts with the previous final text, append only the new suffix.
   - Cap restarts at 3 per 10 seconds, so a broken service cannot cause endless beeps.
5. **Recording robustness.**
   - Request `navigator.wakeLock.request('screen')` in try/catch; the iframe policy may block it.
   - On `visibilitychange` to hidden, stop the recording and transcribe what was recorded, with the toast 「画面が消えたので、そこまでを文字にしました」.
   - Show the elapsed time and the remaining time against the 10-minute cap.
6. **Privacy notice, consistent with the owner's notice-based policy.**
   - The mic sheet and `AI_POLICY_DEFAULT` item 2 add: 「『この画面で話す』は、ブラウザの会社（Google・Apple）の音声認識を使います。録音の文字起こしは、法人が選んだAIの会社に送られます。」.
   - Nothing restricts what users may say.

**Files:** src/js_core.html (Voice), src/js_editor.html, src/js_consult.html, src/js_export.html (`env()` fix), src/Config.gs (policy text), src/Log.gs (none), dev/server.js (frame modes), dev/e2e.js

**Acceptance (e2e; Chromium can emulate all of these)**
- **Strict-iframe test.** `dev/server.js /__frame?mode=strict` wraps `/exec` in an `<iframe>` without `allow="microphone"`. Tapping 話して入力 shows the sheet without A or B, and with C as the first option. No permission prompt and no exception appear.
- **Fake device test.** `--use-fake-device-for-media-stream --use-fake-ui-for-media-stream` with `grantPermissions(['microphone'])` on the top-level page: B records → `ai.transcribe` is called → text is inserted.
- **Speech stubs** via `addInitScript`:
  - an `android-dup` script that emits cumulative finals 「今日は」「今日は園庭で」 → the field contains 「今日は園庭で。」 once;
  - `network` → falls back to recording;
  - `not-allowed` → the denied message.
- Hiding the page during recording (`page.evaluate` fires `visibilitychange`) → transcribe is called with the partial blob.
- test-server: the AI policy default contains 「ブラウザの会社」.

**Risks:** `document.featurePolicy` is Chrome-only, so it is a hint and never the only gate. The real GAS iframe behaviour must be confirmed through HD-15 on each device type before go-live.

---

### HD-08 (P0) Test harness: make the unverified testable

**Who:** developers. Indirectly everyone, because each item's acceptance needs these.

**Design**
- **dev/gas-mock.js**
  - `LockService`: an `onLock` queue and `lockBusy` (HD-03).
  - A controllable clock `g.state.now` used by `U.now` and `U.today`. It already partly exists as `state.clock` for `Date.now`.
  - `MailApp`:
    - `getRemainingDailyQuota()` returns `g.state.mailQuota`, default 100;
    - `sendEmail` throws when `g.state.mailFail` matches the recipient;
    - `noReply` is accepted.
  - `ScriptApp`: `newTrigger(fn).timeBased().everyHours(n)/everyDays(n).atHour(h).nearMinute(m).create()`, `getProjectTriggers()` and `deleteTrigger()`, recorded in `g.state.triggers`. This is shared with HQ-17 and SEC-09.
  - A Sheet API counter: `g.state.io = {reads: cells, writes: cells, calls}`, for the read budgets in HD-14.
- **dev/fake-ai.js:** `state.fake.draft` overrides the draft fields (HD-02).
- **dev/server.js:**
  - `/__frame?mode=strict|sites` serves an outer page with an iframe without `allow` (strict), or two nested iframes (sites), for HD-07 and HD-09;
  - `/__clock` sets the mock time.
- **dev/fixtures/doc-types.js** (HD-01), plus fixtures: `fixtures/voice.webm` (2 s), `photo.jpg`, `photo.heic`, `long.pdf` (12 pages).
- **dev/e2e.js**
  - Launch with fake media flags, and add a `type` loop.
  - `page.pdf({preferCSSPageSize:true})` on print pages, then parse the PDF `/MediaBox` to assert the page size per template paper: A4 595×842 pt; B4 729×1032 pt; landscape swaps the two.
  - Add a `--only <group>` flag so groups can run alone.

**Files:** dev/gas-mock.js, dev/gas-mock-drive.js, dev/fake-ai.js, dev/server.js, dev/e2e.js, dev/fixtures/* (new)

**Acceptance**
- A self-test in test-server shows that each mock addition behaves as documented: a trigger can be created and listed; the quota decreases per recipient; `onLock` runs before the guarded function.
- The e2e PDF MediaBox check passes for A4 portrait diary, A4 landscape weekly, and B4 landscape on a custom template.

**Risks:** The mock may drift from real GAS. Keep the strict-mock rule (dev/test-server.js:702): only methods that real Apps Script has.

---

### HD-09 (P1) Camera and photos

**Who:** 保育者 (photographing handwritten notes and paper 連絡帳), 主任 (photographing old forms for templates).

**Problem**
- No caller opens the camera directly (`pickFile` supports `capture`, but nothing passes it; js_core.html:483).
- Multi-page handwritten notes need one tap per page.
- HEIC fails late, at the server (Ai.gs:283), after an upload.

**Design**
1. **A direct camera button.** On phones (`env.ios || env.android`), add 「カメラで撮る」 next to 写真・ファイル. It is a file input with `accept="image/*" capture="environment"`. It uses no `getUserMedia`, so the iframe permission policy does not matter.
2. **Several pages at once.** `multiple` is allowed for photos, up to 5 pages:
   - each page is shrunk on the client;
   - one `ai.extract` call is made per page, in sequence, with the progress text 「2/3枚目を読み取っています」;
   - the texts are joined with 「――2枚目――」.
3. **HEIC check before sending.** When the file type or name is HEIC/HEIF and canvas decoding fails, tell the user before any upload. The check is skipped when the vision provider is Gemini, which accepts HEIC. The message: 「この写真の形式（HEIC）はこの端末では読めません。iPhoneは『設定 → カメラ → フォーマット → 互換性優先』にするか、スクリーンショットにしてから選んでください。」.
4. **Photo size.** Keep 2000px by default, and 2400px when the purpose is 手書きの読み取り. Show the shrunk size in the toast.
5. **Privacy notice (no restriction).** Before the first photo, show this once per user: 「写真はそのままAIに送られます（顔や名札が写っていないか確かめてください）」. This aligns with SEC-05.

**Files:** src/js_core.html, src/js_editor.html, src/js_consult.html, src/js_manage.html, dev/e2e.js

**Acceptance**
- e2e at 390px: 「カメラで撮る」 exists and has `capture="environment"`.
- `setInputFiles` with 2 JPEGs → 2 `ai.extract` calls, and the reference text contains 「2枚目」.
- `photo.heic` in Chromium (cannot decode) with the OpenAI vision model → the message appears, and `g.state.aiCalls` does not grow.

**Risks:** `capture` is ignored by desktop browsers, so the button is shown only on phones.

---

### HD-10 (P1) Printing onto existing forms: calibration you can trust

**Who:** 主任・園長 (they print onto 週案簿 and 日誌 forms), 事務 (the printer owners).

**Problem**
- Offsets are saved per template, not per printer (Templates.gs:274-282).
- Nothing checks the print scale; Chrome's default is often "fit".
- Hardware margins clip boxes near the paper edge.
- Mobile printing of iframe content is unverified.

**Design**
1. **Test page with a ruler.** The print page in mode `test` adds:
   - a 100 mm horizontal and a 100 mm vertical bar with mm ticks, labelled 「ここが10cmになっていれば倍率100%」;
   - corner crosses at 5 mm, which already exist;
   - a centre cross;
   - a box listing the paper size, orientation and the printer name the user entered.
2. **Step-by-step wizard 「用紙合わせ」.** It opens from the template editor and from the print toolbar.
   1. Choose or name the printer, for example 「事務室のプリンター」.
   2. 試し刷り with the per-browser settings:
      - Chrome / Edge: 「詳細設定 → 用紙サイズ（A4/B4）・倍率：カスタム100・余白：なし・ヘッダーとフッター：オフ」;
      - Safari (Mac): 「拡大縮小 100%・用紙サイズ」.
   3. Enter the measured length of the 10 cm bar. If it is outside 99–101 mm, show 「倍率が100%になっていません。設定を直して、もう一度試し刷りしてください」. If the user wants to keep the printer as it is, they can save a scale correction (0.95–1.05).
   4. 「4つの角の十字が全部印刷されましたか？」. On no, save `unprintable: 6` (mm). The box editor then warns about boxes inside that margin.
   5. Lay the test sheet over the real form, hold both to the light, and enter the shift in mm right and down.
   6. Save.
3. **Printer profiles live on the server.** `templates.print.printers: [{id, name, ox, oy, sx, sy, unprintable, savedBy, savedAt}]`. The user's last profile per template is stored in `prefs.printer[templateId]`. The print toolbar offers a profile `<select>`.
   - Form mode applies `translate(ox,oy)` and `scale(sx,sy)` to the page container.
   - The legacy `offsetX/Y` becomes the profile 「標準」.
   - `saveBoxes` only touches boxes and profiles, under the template lock.
4. **Edge and overlap checks in the box editor.**
   - Warn when a box is within `unprintable` (default 4 mm) of the edge: 「この枠は紙の端に近いので、プリンターによっては切れます」.
   - Warn about overlapping boxes.
5. **Print through the in-page button.** The toolbar hint says 「ブラウザのメニューからではなく、この画面の『印刷する』を押してください」. Browser-menu printing of the top-level page adds the GAS wrapper and shifts the output.

**Files:** src/print.html, src/Templates.gs (`normalizePrint` printers, `saveBoxes`), src/js_manage.html (wizard, edge warnings), src/Master.gs (`prefs.printer`), dev/e2e.js, dev/test-server.js

**Acceptance**
- `templates.boxes` with `printers:[{name:'事務室', ox:1.5, oy:-1, sx:1.0, sy:0.99}]` → `templates.get` round-trips it. A second printer is kept separately. A non-manager → FORBIDDEN.
- e2e: in the test page the 100 mm bar measures 100mm × 96/25.4 px ±0.5.
- e2e: form mode with profile sx 0.98 has transform `scale(0.98…)`.
- A box at x=2 shows the edge warning.
- `page.pdf` MediaBox equals the template paper (HD-08).

**Risks:** Some drivers ignore CSS page size. The wizard's ruler step catches that, which is why it is mandatory before the first form print, per template and printer.

---

### HD-11 (P1) Print choices that fit each type, default boxes and printing from phones

**Who:** 保育者 (they print from phones), 主任 (they set up forms).

**Problem**
- The 「用紙の枠に合わせて」 option is disabled for 7 of the 9 types (js_editor.html:637).
- The option is meaningless for letters and newsletters.
- Phone printing of iframe content is unverified.

**Design**
1. **Choices by print style.** Letter and newsletter types do not show form or paste modes. Their print menu shows:
   - 書類として印刷;
   - PDFで受け取る (server PDF);
   - 連絡アプリ用にコピー (notice).
2. **Default boxes.** Add `DEFAULT_PRINT` for monthly (A4 landscape grid), event (A4 portrait), incident (A4 portrait, the common 事故報告書 layout) and minutes (A4 portrait). Diary adds an `individual` box. Form mode then works out of the box as 「白い紙に枠つき」, and 園 adjust it from there.
3. **Types with no boxes.** Instead of a disabled item, the menu shows 「この書類の用紙に合わせるには、まず書式に枠を作ります」 with a button 「用紙の写真から枠を作る」. The button goes to `/template/<id>` with the AI panel open, for `manageTemplates` users only.
4. **Phones and tablets.**
   - On `env.ios || env.android`, form mode shows the warning 「スマホからの用紙への直接印刷はずれやすいです。パソコンから印刷してください」 (still allowed).
   - 書類として印刷 shows a secondary button 「PDFにして印刷（うまく印刷できないとき）」, which uses `export.record pdf` and the existing iOS 「共有 → プリント」 tip.
5. **Large forms on small printers.** B4 and A3 templates get 「A4に縮小して白い紙に印刷」 (scale = paper ratio) for offices without a B4 tray.

**Files:** src/Config.gs (`DEFAULT_PRINT`), src/js_editor.html (`printMenu`), src/print.html, dev/test-server.js, dev/e2e.js

**Acceptance**
- `Templates.builtin(t).print.boxes.length > 0` for diary, weekly, monthly, event, incident and minutes.
- notice and newsletter print menus have no `data-mode="form"`.
- e2e iPhone emulation shows the warning and the PDF button.
- A B4 template prints at 0.816 scale in 「A4に縮小」 mode, and the MediaBox is A4.

**Risks:** Default boxes will not match any real form. They are labelled 「標準の枠（白い紙用）」.

---

### HD-12 (P1) One outbox for notifications: quotas, failures, digests, reminders, opt-out

**Who:**
- 保育者: told when a record is returned, and reminded about missing plans.
- 主任・園長: told about submissions and urgent incidents, and reminded about records waiting too long.
- 本部: sees delivery problems.

**Problem**
- `Notify` calls `MailApp` inline and ignores quota and failures (Export.gs:667-672).
- There is no dedupe (F5), no digest, no reminders and no in-app list.
- Content rules (who gets what) are in LDR-09, HQ-11/18 and design-staff S8/S11. This item is the delivery machinery they all use.

**Design**
1. **The `通知` sheet** (`TABLES.notices`, monthly part) has these columns:
   - `id, at, kind, facilityId, recordId, to, channel (mail|app), title, body, dedupeKey`;
   - `status (queued|sent|failed|skipped_quota|skipped_optout|read)`, `tries`, `sentAt`, `error`.
2. **`Notify.enqueue(kind, rec, recipients, opts)`** writes one row per recipient. It skips any `dedupeKey` already present, such as `submitted:R1:a@x:2026-12-01T10:00`.
   - Kinds marked immediate (returned, incidentUrgent, submitted when the approver chose 「すぐ」) are sent right after the request's lock is released, with a 10-second budget.
   - Everything else waits for the next tick or the daily digest.
3. **Quota guard.**
   - Before sending, `MailApp.getRemainingDailyQuota()`. The documented recipient limits are 100 per day on consumer accounts and 1,500 on Workspace; verify for the account type.
   - Below 20, only urgent kinds are sent; the rest become `skipped_quota` and are folded into the next day's digest.
   - At 0, nothing is sent, and the admin banner says 「今日のメールの上限に達しました。アプリの中のお知らせは届いています。」.
4. **Failures.**
   - An invalid address is marked `failed` permanently. The admin issue says 「メールが届かない職員：○○（アドレスを確かめてください）」.
   - Other errors are retried up to 3 ticks, then `failed` + an admin issue, using the same pattern as `EXPORT_ISSUES`.
5. **Sender and privacy.**
   - `MailApp.sendEmail({…, name:'ほいくAI', noReply:true})`, so replies do not land in the deploying admin's mailbox. Fall back to no `noReply` if it throws.
   - The body holds only: the type, the title, who and when, the field **labels** to fix for a return (as in S11), and the deep link `appUrl + '#/record/' + id`.
   - The return comment text is included only if the setting `notifyIncludeComment` is TRUE (default FALSE), because a mail copy lives outside the app's retention.
6. **Per-user preferences** (`prefs.notify`): `{mail:'each'|'daily'|'off', kinds:{…}}`, set on a new 「お知らせの受け取り方」 card in `/prefs`.
   - Defaults: staff `each` for returned and approved; approvers `daily` for submitted, `each` for incidents.
   - Urgent incidents (level 受診が必要なけが or above) cannot be turned off for 園長 and 主任 of that 園, consistent with HQ-11.
7. **In-app list.** A bell in the topbar shows unread `通知` rows for me (all channels). Opening a row marks it read and opens the record. This becomes design-staff S8's data source.
8. **Ticks and digest.**
   - One hourly installable trigger `notifyTick_` (owned by the deploying account; needs the `script.scriptapp` scope shared with HQ-17) does three things:
     - flushes queued and retry rows within 4.5 minutes;
     - builds the digest at `digestHour` (default 12:50 JST, during 午睡, when records are written);
     - runs reminders.
   - Reminders, skipping `closedDates` (HQ-15) and weekends:
     - 確認待ち for 2 or more business days → approvers;
     - 差し戻し for 3 or more days → creator;
     - next week's 週案 missing on Thursday → class teachers (users with `classIds`);
     - next month's 月案 missing from the 25th → class teachers;
     - yesterday's 日誌 missing or still a draft at 09:40 → class teachers.
   - One trigger keeps the project well under the 20-triggers-per-user limit and the daily trigger runtime quota.
   - Without the trigger, immediate sends still work, and the admin card says 「自動のお知らせ（まとめ・リマインド）は止まっています」.
9. **Admin card 「お知らせ」 in /settings.** It shows:
   - trigger status, last tick, today's remaining quota, failed count;
   - the buttons 「始める／止める」 and 「自分にテストメールを送る」.

**Files:** src/Export.gs (`Notify`, moved to a new src/Notify.gs), src/Config.gs (`notices` table, settings `notifyIncludeComment` and `digestHour`), src/Records.gs (enqueue after lock), src/Code.gs (handlers `notify.list`, `notify.read`, `notify.test`, `notify.install`, `notify.uninstall`, `notify.status`), src/js_core.html (bell), src/js_home.html (`/prefs` card), src/js_admin.html (card), src/appsscript.json (scope), dev/gas-mock.js, dev/test-server.js

**Acceptance**
- Double submit → 1 queued, then 1 sent.
- `mailQuota=10` → a non-urgent submit is `skipped_quota`, and an urgent incident is still sent.
- `mailFail` for an address → after 3 ticks `failed`, with an admin issue present.
- A staff user with `mail:'off'` gets no mail but an app row; an urgent incident to the director ignores `off`.
- `notifyTick_` with `g.state.now` at Thursday 12:50 → a reminder row for usagi's missing next-week 週案, and none on a `closedDates` day.
- No mail body contains the content of a field.
- `notify.install` creates exactly 1 trigger and is idempotent.

**Risks**
- Mail noise. Defaults stay conservative, and reminders are folded into the digest.
- Adding a scope forces a one-time re-authorisation by the deploying account; the README step is shared with HQ-17.

---

### HD-13 (P1) The 6-minute wall: bulk export in steps, auto-PDF later, year-end binding

**Who:** 主任・園長 (monthly binding, audits), 本部 (yearly archive).

**Problem**
- F17. A bulk export of 100 records, or a ZIP of 30, runs in one call.
- `autoArchive` runs inside the approve request and makes the approver wait.
- Presets exist only for diary and incident.

**Design**
1. **Export jobs.**
   - `export.start` validates and collects record ids, then stores the job `{ids, format, cursor, docId, blobs:[fileIds]}` in Script Properties or the `処理待ち` sheet, and returns `jobId`.
   - `export.step` processes for up to 60 s: appends records to the temporary document, or converts N records to PDF for ZIP. It returns progress.
   - `export.finish` converts or zips, delivers, and cleans up.
   - The client shows 「12/52件 できました」 with a cancel button, which calls `export.cancel` and trashes temporary files.
   - Orphaned temporary files (killed runs) are removed by the nightly job (HQ-17). `tempFolder()` also sweeps `一時_` documents older than 1 day.
2. **Auto-PDF on approve** is enqueued (`処理待ち` kind `archive`) and processed by the next tick, or immediately after the response when no trigger is installed. Approve returns at once with `autoPdf:{queued:true}`. Failures go to `EXPORT_ISSUES` as today.
3. **Presets for year-end binding.** Add to `Exporter.PRESETS` and `Out.PRESETS`:
   - `yearMonthly` この年度の月案, by class;
   - `monthWeekly` この月の週案, by class;
   - `yearWeekly` この年度の週案, by class, PDF only, which needs jobs;
   - `monthMinutes` この月の会議・研修;
   - `yearEvent` この年度の行事;
   - `monthNotice` この月のおたより・連絡.

   For custom, a preset per template: 「この年度の『避難訓練の記録』」.
4. **Quota guard.** Count document creates per day (`DOC_CREATES_<date>` in Props). Above 1,200 (Workspace limit about 1,500/day; verify), refuse bulk jobs with 「今日はファイルを作れる数の上限に近づいています。明日お試しください。」 and keep single exports working.

**Files:** src/Export.gs, src/Code.gs, src/js_export.html, src/Records.gs (enqueue archive), dev/test-server.js, dev/e2e.js

**Acceptance**
- A job over 52 weekly records completes over at least 2 `export.step` calls (mock with `state.clock` elapse per record). The final PDF contains all 52 titles in date order, and no `一時_` file remains.
- `export.cancel` mid-job leaves no temporary files.
- Approve with `autoPdf` on returns without creating a PDF in the same call; the tick creates it.
- Each new preset returns only the matching type and range.

**Risks:** Job state left behind after a client disappears. Jobs expire after 1 hour and are swept.

---

### HD-14 (P1) Stay fast as data grows

**Who:** everyone, because the home screen waits on `boot`. 本部 owns the spreadsheet.

**Problem**
- Every call re-reads the whole 記録 sheet: `Records.counts`, `list`, `review`, `suggestRefs` and `Dashboard`.
- AI logs (input and output up to 45k each) and history live in the same spreadsheet.
- 10 園 produce roughly 25k–40k records a year.

**Design**
1. **A separate log spreadsheet per fiscal year.** `aiLog`, `opLog` and `notices` go to `ほいくAI（利用記録 2026年度）`, with its id in Props `LOG_DB_2026`. `Db` routes tables with `store:'log'` there. The main DB keeps records, bodies, master data and history.
2. **Fiscal-year archive of records** (HQ-16 decides the policy). Records whose `date` is before the previous fiscal year move to `記録_2024年度`, and their bodies to `記録の内容_2024年度`. This is done by the nightly job in batches.
   - `Records.get` falls back to archive sheets by id prefix and date.
   - `/records` offers 「前の年度もさがす」.
3. **Caching.** `CacheService.getScriptCache()` keeps `counts:<email>` for 60 s and a `recordsGen` counter. Every records write increments the counter; a cached entry with an older generation is ignored.
4. **Read budgets as tests.** With 50,000 seeded records in the mock, `g.state.io` must stay under fixed budgets:
   - `boot` ≤ 1 full scan of 記録;
   - `records.get` ≤ 2 row reads + 1 body read;
   - `records.save` (existing) ≤ 6 row writes.
5. **Size monitor** in 動作の点検 (HD-15): sheets with their rows and columns against the 10-million-cell limit, the largest body length, and the log spreadsheet size. The admin is warned at 60% of the cell limit.

**Files:** src/Db.gs, src/Config.gs (`store` flag), src/Records.gs, src/Log.gs, src/Oversight.gs, src/Setup.gs, dev/seed.js (bulk seed), dev/test-server.js

**Acceptance**
- Mock with 50k records: the budgets above hold.
- `Logs.ai` writes to the log spreadsheet (a different id).
- After archiving 2024年度, `records.get` of an archived id works, and `records.list({from:'2024-04-01', past:true})` finds it.
- `counts` is served from cache within 60 s and invalidated by a save.

**Risks:** Archived data must keep working with restore, history and audit. History rows carry `entityId`, so history stays where it is.

---

### HD-15 (P1) 「動作の点検」 for the deployment and 「端末の確かめ」 for each device

**Who:**
- 本部・管理者: proof before go-live (HQ-01 readiness);
- 園長: knows which tablets work;
- support: device facts instead of guesses.

**Problem:** The reviewer could not verify the microphone, camera, printing, mail or locks on the real deployment. Several platform facts (iframe permissions, iOS printing, OCR limits) cannot be settled in the mock.

**Design**
1. **`/check` 「この端末で使えるか確かめる」.** Any user can run it. The user names the device, for example 「さくら1階タブレット」. Each step shows ✓ or ✗ with the HD-07 explanation:
   1. microphone: 3 s live recognition, if A is available;
   2. recording: 2 s → transcribe;
   3. camera: take a photo of any printed text → extract;
   4. file download: a small PDF;
   5. print dialog: opens the test page with the ruler and asks the 10 cm question (HD-10);
   6. mail: 「自分にテストメール」, then 「届きましたか？」;
   7. copy to clipboard.

   Results go to the sheet `端末の確かめ` (`id, at, email, facilityId, deviceName, env, results json`). No audio, photo or text is stored.
2. **Matrix for 本部 and admin.** `/dashboard` shows the matrix 園 × device × check, plus a summary such as 「マイク：iPhone 3台中2台○」.
3. **`/settings` 「動作の点検」** (admin) runs server-side checks on the real deployment, each with a time limit:
   - Drive root folder access and write+remove;
   - one Doc create → PDF → remove, with timing;
   - `LockService` acquire time;
   - `MailApp` remaining quota;
   - triggers present;
   - Drive advanced service on;
   - Script Properties size;
   - spreadsheet size (HD-14);
   - AI connection (the existing `settings.test`);
   - an OCR probe on a bundled 1-page sample PDF.

   It shows pass, warn or fail with fixes, and stores the last result for HQ-01.

**Files:** src/js_home.html (`/check`), src/js_admin.html, src/Code.gs (`check.save`, `check.list`, `settings.selfcheck`), src/Config.gs (`deviceChecks` table), src/Oversight.gs, dev/test-server.js, dev/e2e.js

**Acceptance**
- `check.save` stores results without payload content; staff cannot read others' results except through `dashboard` roles.
- `settings.selfcheck` in the mock returns all checks, and a simulated Drive failure shows fail with a fix text.
- e2e: `/check` at 390px runs all steps with the fake devices and records a row.

**Risks:** Users may skip the page. HQ-01 makes 「各園で1台以上の端末の確かめ」 a go-live checklist item.

---

### HD-16 (P1) File reading limits and cleanup

**Who:** 保育者・主任 (they read PDFs, Excel files and photos), 本部 (personal data left in trash).

**Problem**
- F16.
- Gemini rejects inline requests over about 20 MB, but `pickFile` allows 15 MB PDFs, which is about 20 MB as base64.
- Spreadsheet conversion exports only the first sheet as CSV (Generate.gs:334).

**Design**
1. **Long PDFs.** After Drive OCR, if the PDF has more than 10 pages (count `/Type /Page` objects in the bytes) or the OCR text is much shorter than expected, fall back to the vision model when the file is within its size limit. Otherwise tell the user: 「最初の10ページだけ読み取りました。残りはPDFを分けて読み込んでください。」. The method used and the page count are returned and shown.
2. **Large inline requests.** When the provider is Gemini and the file is over 14 MB, use the Files API path (already used for audio, Ai.gs `geminiUpload`), or show a size message before the call.
3. **Multi-sheet Excel.** Convert to a Google Sheet, then read every sheet with `SpreadsheetApp.openById(...).getSheets()` (up to 10), each headed 「【シート名】」.
4. **Delete working copies for good.** `Files.convertToText` removes its working copy with `Drive.Files.remove` (like `Exporter.trash`), so photos and PDFs of children's documents do not stay in the owner's trash for 30 days.

**Files:** src/Generate.gs, src/Ai.gs, dev/gas-mock-drive.js, dev/test-server.js

**Acceptance**
- A 12-page fixture PDF → the response includes `pages:12` and either vision text or the 10-page warning.
- After `ai.extract` of a PDF, no `tmp_` file exists in the mock Drive, not even in trash.
- A 2-sheet xlsx fixture → text contains both sheet names.
- A Gemini vision request with a 15 MB PDF uses the upload path (`g.state.aiCalls` shows the upload URL).

**Risks:** Real Drive OCR limits are not documented precisely. HD-15's OCR probe records actual behaviour.

---

## 3. Rollout order (matches the reviewer's advice: fix approval and AI sending first, then a trial with 1 園 and 1 クラス)

1. **Harness:** HD-08, together with the mock changes the other lenses need (permissions list/delete, triggers, clock).
2. **Correctness before the trial:**
   - HD-03 (with LDR and SEC-01);
   - HD-04;
   - HD-05;
   - HD-06;
   - HD-02;
   - HD-01 fixes and the matrix;
   - HD-07 probe and fallbacks.
3. **Trial setup at the 1 園:**
   - HD-15 device checks on the 園's tablets and phones;
   - HD-10 calibration with the 園's own printer and forms (diary and weekly first);
   - HD-12 immediate kinds only, with the trigger off.
4. **During the trial:** HD-11, HD-09, the rest of HD-12 (digest and reminders), HD-13 jobs.
5. **Before 10 園:** HD-14 growth work, HD-16.

## 4. Cross-lens contracts and conflicts

- **HD-03 vs LDR 2.5 / SEC-01.** LDR defines the transitions. HD-03 supplies the locked `mutate` and the `rev` and `version` checks. There must be one implementation, not two.
- **HD-04 sameDay vs design-staff S17.** S17 is the UI path that opens an existing diary. HD-04 is the server guard for races S17 cannot see.
- **HD-12 vs LDR-09, HQ-11/18 and design-staff S8/S11.** Those decide recipients and wording, and all of them must call `Notify.enqueue`.
  - **Conflict:** S11 wants the fields to fix in the return mail, and LDR-09 may include the comment. HD-12 allows field labels and keeps the comment text behind `notifyIncludeComment` (default off). The orchestrator should decide.
- **HD-13 / HD-14 / HD-16 vs HQ-17.** They share one trigger owner, the scope addition and the nightly sweep of temporary files.
- **HD-07 privacy text vs SEC-05 and HQ-06.** HD-07 only adds the statement that live recognition goes to the browser vendor. It does not restrict input, which respects the owner's decision.
- **HD-01 status band on letters and newsletters vs LDR 2.7.** Use LDR's `Approval.stamps(rec)` to decide whether the band shows.

## 5. GAS limits referenced (verify against the current quota page; developers.google.com was not reachable from this session)

- Execution time: 6 minutes per call (Ai.gs already budgets 330 s).
- Script lock: one per project. `tryLock(30000)` gives the `BUSY` error.
- Spreadsheet: 10 million cells; 50,000 characters per cell (`Db.CELL_LIMIT` 49,000).
- MailApp recipients per day: about 100 on consumer accounts and about 1,500 on Workspace. `getRemainingDailyQuota()` is available.
- Triggers: 20 per user per script. Trigger total runtime per day: about 90 minutes on consumer accounts and about 6 hours on Workspace.
- UrlFetch: about 50 MB per request and per response.
- Properties: 9 KB per value, 500 KB in total.
- `google.script.run` arguments: not documented. One community test found about 50 MiB.
- Document and Spreadsheet creates per day: limited (about 1,500 and 3,200 on Workspace); every PDF, Word and xlsx export uses one.
- Gemini inline request: about 20 MB.
- Drive OCR: limited size and pages (exact limits to be measured by HD-15).

Sources consulted: gist.github.com/mhawksey/5229abc45a0c39fc7cc4b60b9145f0b7 (HtmlService iframe `allow` feature request); blog.addpipe.com (camera and microphone in cross-origin iframes need `allow`); the Apps Script community thread reporting a `google.script.run` send limit of about 52,428,700 bytes; discuss.google.dev "Camera permission in web app" (seen in search results only).
