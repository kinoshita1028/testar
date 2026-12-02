# ほいくAI v6: design notes for the 園長・主任 lens (checking, approval, coaching, parent communication, safety)

Baseline: commit 7671814. I checked every code reference below against `src/` and `dev/`; nothing in the repo was changed. These notes are for the implementer. The structured spec list (LDR-01 … LDR-23) returned to the orchestrator is the condensed version.

---

## 0. What 園長・主任 actually do, and where the app fails them today

| When | Task | What the app does today (verified) | Gap that blocks 正式運用 or wastes time |
|---|---|---|---|
| Every morning | Read yesterday's diaries for every class, stamp them, and note concerns for the 担任 | `/review` lists submitted records sorted by `updatedAt`, one at a time. There is no class × day view. | You cannot see at a glance which class has not submitted. Approving is a blind click: it is not tied to the version that was read (Records.gs:378-384). |
| Every morning | Approve or return | `Auth.canApprove` = facility + role (Auth.gs:129-131). No creator ≠ approver check, no status precondition (Records.gs:362-406). | **Reviewer #1:** you can approve your own record, admin approves anything, and approval works on a draft through the API. |
| Through the day | Fix small things in a staff record | An approver saving an approved record keeps `approved` and the stamps (Records.gs:306). | **Reviewer #1:** the stamp survives an edit, so the paper record no longer equals what was checked. |
| Through the day | Coach staff (指導) | Return needs one free-text comment (Records.gs:387). Return mail is off by default (`notifySubmit` FALSE, Export.gs:683). | Staff are not told they were returned. Comments are not tied to fields. There is no 「よかったところ」. |
| After a ヒヤリハット | Check, discuss, follow up on 再発防止策 | Incidents go into the same flow as diaries. There is no follow-up state. The dashboard counts incidents only. | Nobody confirms that the prevention measure was actually done. 受診が必要なけが is not escalated to 本部. |
| Weekly | Check 週案 before the week starts; read 評価・反省 at the end of the week | One approval per record. `reflection` is `required` (Config.gs weekly), yet the guide says to leave it empty until the week ends. | A plan approved on Monday loses its stamp when the reflection is added on Friday (or keeps a stale one today). The required-field check fights the real workflow. |
| Before sending | Check 保護者への連絡 and 園だより | You can copy or print a notice for parents before it is approved, and the letter print has no 「確認前」 mark (print.html:305-313). | Unchecked text can reach parents. There is no record of what was handed out, or when. |
| Monthly | Report to 本部; staff meeting and 研修 records | The dashboard has submission and incident counts (Oversight.gs:309-351). | There is no aging view and no 「誰の確認で止まっているか」. |
| Yearly | Prepare for 行政の指導監査 | There are print and bulk export. Stamps print from `approvals` regardless of status (print.html:276-289, Export.gs:252, 550). | Printed or exported stamps can belong to a different version. No version or code ties paper to data. There is no completeness check. |

---

## 1. Design principles

1. **A 確認印 is a statement about one exact content version.** It is shown only while that version is current. An edit always removes it, with no exceptions per role.
2. **Four eyes.** The person who wrote a record never confirms it. When the only remaining approver is the author (for example the 園長's own 園だより), a named fallback applies. If no fallback exists, the gap is shown to the people who can fix it, and no stamp is invented.
3. **The server decides and the UI explains.** Every rule lives in one place, the new `Approval` module. The UI renders the server's reasons (`approveBlock`, `submitBlocked`, `route.steps`) in plain Japanese, such as 「自分で作った書類は、自分では確認できません」.
4. **Never lose evidence.** Each approved version is snapshotted, history records every status change with its version and code, and old PDFs stay as labelled older versions.
5. **No bulk stamps.** Reviewing can be fast (in order, a day view, diff-only rechecks), but every stamp is one API call bound to one version.
6. **The existing owner decisions stand.** Concurrent saves become 別保存. Records are spreadsheet rows. GPT is the default. The crayon design stays, with new chips built from the existing tokens.

---

## 2. The approval model (P0 core)

### 2.1 Statuses (`STATUS_DEFS`, Config.gs:21-26)
- `draft` 下書き
- `submitted` 確認待ち
- **`recheck` 再確認待ち (new)**: a record that was approved before and is back in the queue.
  - New chip `.chip.recheck` in styles.html: the 荷札 (tag) shape of `.chip.submitted`, plus a small circular-arrow mark. It uses `--warn` / `--warn-soft` and needs no new colour.
- `returned` 差し戻し
- `approved` 確認済み

Every place that treats `submitted` as 「待ち」 must include `recheck` too:
- `Records.review` / `counts`
- `Dashboard.overview` `waiting`
- `Notify`
- the `/records` status filter (it reads `S.boot.statuses`)
- the home today-strip

### 2.2 Route (確認の流れ) per document type
Stored in the settings sheet as `approveRoute.<docType>`. A per-facility override comes in P1 (LDR-16).

| key | UI wording | Requires (all for the **same version and cycle**) |
|---|---|---|
| `any` | 「主任か園長のどちらか1人が確認したら完了」 | 1 approval by a leader or director |
| `director` | 「園長が確認したら完了（主任は途中で確認できます）」 | 1 director approval; a leader approval is optional and shown as a stamp |
| `both` | 「主任と園長の両方が確認したら完了」 | 1 leader approval and 1 director approval, in any order |

- **Defaults (the recommended preset):**
  - `any`: diary, weekly, monthly, event, minutes, custom
  - `director`: incident, notice, newsletter
- **Migration:** if the existing `approveFlow` is `director`, every type gets `director`; otherwise use the preset.
- `approveFlow` stays readable for one release, then is removed from SETTING_DEFS.

### 2.3 Who may approve (`Approval.eligible(user, rec, step)`)
1. **Hard rule:** `user.email !== rec.createdBy`. Error code `SELF_APPROVE`: 「自分で作った書類は、自分では確認できません。」
2. The user is active and not deleted.
3. **Normal:** the user's role is in the step's roles, and `user.facilityId === rec.facilityId`.
4. **Proxy (代理):** hq or admin users whose new `approveScope` covers the facility. They count for the `director` step only when:
   - (a) the record was created by that facility's director, with `directorDocCheck=hq`, or
   - (b) the facility has no active director.

   Their stamp reads 「本部 ○○（代理）」.
5. **Director-authored records:** the `director` step is satisfied by the facility's leader when `directorDocCheck=leader` (the default when a leader exists). The stamp reads 「主任 ○○（園長作成のため）」.
6. **Waived step:** a `leader` step is waived when the creator is a leader and no other active leader exists in the facility. The 主任 cell shows 「作成」, not a 確認印. At least one independent approval is still required.
7. **Admin:** admin loses blanket approval. `ctx.can.approve` becomes `approveFacilities.length > 0`, where `approveFacilities` is:
   - for leader and director: their own facility;
   - for hq and admin: `approveScope`.
8. **Strict option** (`approverEdit=strict`, 「確認する人が内容を直したら、ほかの確認者が必要」): a user who saved content during the current cycle (`cycleEditors`) cannot approve that cycle. Error code `EDITED_BY_APPROVER`.
   - The default is `notice`: allowed, but the stamp is marked 「修正して確認」 and the creator is told what changed.
9. **No eligible person at submit:** the record is still submitted (staff work is never blocked). The response carries `noApprover:true`.
   - The editor shows 「この書類を確認できる人がまだ登録されていません。管理者に知らせました。」
   - `AppSettings.checklist` and the hq dashboard list the facility and document type.

### 2.4 Binding to a version (`version`, `cycle`, `hash`)
- **Cycle:** `cycle` (num) starts at 0 and goes up on every submit. A return ends the cycle, and approvals from older cycles never count.
- **Approve payload:** `records.status {action:'approve', id, version}`.
  - The whole `setStatus` runs inside `Db.withLock(fn, ['records','bodies'])`.
  - A missing `version` raises `STALE_CLIENT`: 「画面が古いままです。開き直してください。」
  - A mismatch raises `CONFLICT`: 「確認しているあいだに内容が直されました。もう一度開いて、新しい内容を確かめてから確認してください。」
- **Approval entry:** `{type:'approve'|'return', role, roleLabel, name, email, at, comment, version, cycle, step, proxy, edited, notes?}`.
- **Hash:** `Approval.hash(rec, content)` is the hex SHA-256 (via `Utilities.computeDigest`) of canonical JSON with recursively sorted keys of `{docType, facilityId, classId, date, title, templateId, content}`.
  - The 確認コード is the first 8 hex characters, uppercased and split as `3F9A-21C7`.
- **When the route is satisfied:**
  - set `status='approved'`, `approvedVersion=version`, `approvedHash`, `approvedAt`, `approvedBy` (names);
  - insert a snapshot row (see 2.6).
- **Final** means `status==='approved' && approvedVersion===version`. The server computes it in `Approval.stamps(rec)`.

### 2.5 Transitions (`Approval.TRANSITIONS`; every write is locked)

| from | action | who | to | notes |
|---|---|---|---|---|
| draft, returned | submit | `canEdit` | `recheck` if `approvedVersion` is set, else `submitted`; `cycle+1` | Gates (LDR-04): no unresolved 要確認, no open AI checks, no empty required field (except `phase:'after'`). A 別保存 copy whose original exists cannot be submitted: 「別保存は提出できません。「見くらべる」から元の記録に反映してから提出してください。」 |
| submitted, recheck | withdraw | creator, or a `canEdit` user without approve right | draft | The cycle's approvals no longer count |
| submitted, recheck | approve | eligible for a step not yet satisfied for the current version and cycle | approved when the route is satisfied, else unchanged | Re-runs the gates (catches legacy data) |
| submitted, recheck | return | eligible approver (not the creator) | returned | Needs a comment or at least one field note |
| approved | save, restoreFields, applyCopy **without** `reopen:true` | – | error `REOPEN_REQUIRED` | 「確認済みの書類です。直すときは「直す（確認をやり直す）」を押してください。」 |
| approved | content write with `reopen:true` by the creator, or by a class staff member without approve right for this record | | draft (`reopened:'resubmit'`) | `approvedVersion` is kept for the diff; current files move to `files[]` |
| approved | content write with `reopen:true` by an approver, hq or proxy who is not the creator | | recheck (`reopened:'recheck'`) | Creator notified (`notifyEdited`). `cycleEditors` += editor |
| submitted, recheck | content write | `canEdit` | unchanged | Version +1, so earlier stamps in the cycle stop counting. The response has `staleApprovals:n`, and the toast says 「確認のあとに直したので、もう一度確認が必要になりました」 |
| any | delete | see LDR-08 | | Approved, or once-approved: director, hq or admin, with a reason |
| approved | anything else (submit, withdraw) | | error `INVALID_STATE` | |

Today `submit`, `withdraw`, `approve` and `return` have **no** from-state check at all (Records.gs:370-393).

### 2.6 New data (Db.header adds the columns automatically, Db.gs:63-93)

- **`記録` (records) new columns:**
  - `cycle` 提出の回数 (num)
  - `approvedVersion` 確認した版 (num)
  - `approvedHash` 確認コード
  - `approvedAt` 確認日時
  - `checks` 確かめること (json `[{id, text, field, source:'ai'|'user', at, resolvedBy, resolvedName, resolvedAt}]`)
  - `cycleEditors` この回に直した人 (json)
  - `files` 保管したファイル (json `[{kind:'pdf'|'doc', fileId, url, version, final, at, by}]`)
  - `deleteReason` 削除の理由
  - `creatorSeenAt` 作成者が見た日時
  - P1: `phase`, `followUp`, `distributedAt`/`distributedBy`/`distributedVersion`, `correctionOf`
- **New table `approvedVersions`** (sheet 「確認した版」, `part:'year'`):
  - `id`, `recordId`, `facilityId`, `docType`, `version`, `cycle`, `hash`, `at`
  - `approvers` (json; names, roles and `at`, no emails)
  - `meta` (json: title, classId, className, date, templateId, createdByName, submittedAt)
  - `content` (json)
  - `template` (json: fields and print)
  - If `template` would overflow `Db.CELL_LIMIT` (49000, Db.gs:9), store it as `''` and log `Logs.op`.
- **`職員` (users):**
  - `approveScope`: 「確認できる園（本部・管理者が代理で確認するとき。園ID / *）」. Only admin can edit it, and it goes into `USER_ADMIN_KEYS` (Oversight.gs:56).
- **`設定` (settings):**
  - `approveRoute.<docType>` ×9
  - `directorDocCheck` (`leader`|`hq`): 「園長が作った書類を確認する人」
  - `approverEdit` (`notice`|`strict`)
  - `notifyReturn` (TRUE): 「差し戻したら、作成した人にメールで知らせる」
  - `notifyEdited` (TRUE): 「確認する人が内容を直したら、作成した人に知らせる」
  - P1: `followUpDays` (14), `dailyDigest` (FALSE)

### 2.7 What each surface shows (one source: `Approval.stamps(rec)`)

`Approval.stamps(rec)` returns:
- `{ final, version, code, cells:[{step, label, name, roleLabel, at, proxy, edited, waived}] }`
- `previous`: the last approved version's summary, when it is not final

Where the result is used:
- **`Records.slim`:** expose `stamps` and `lastReturn {name, roleLabel, at, comment}`. **Stop exposing `approvals` with emails** to every viewer (Records.gs:14).
- **`Records.get`:** add the following.

  | field | contents |
  |---|---|
  | `timeline` | every approve and return, without emails |
  | `route` | `{key, label, steps:[{label, state:'done'\|'waiting'\|'waived', name, at}]}` |
  | `canApprove` | |
  | `approveBlock` | `'own'`, `'role'`, `'done-by-me'`, `'state'` or `'edited'` |
  | `candidates` | names only |
  | `locked` | `status==='approved'` |
  | `openChecks` | |
  | `sinceApproved` | diff against the snapshot |
- **Editor head (js_editor.html:301-308):** stamps come from `stamps.cells`.
  - When not final and `previous` exists: 「前に確認した版：版3（12/03 園長 花子）」 in muted text.
  - Route strip: 「提出 12/02 → 主任 美香 ✓ 12/02 → 園長（まだ）」.
- **print.html `stampsHtml` (276-289):** use `D.stamps`.
  - The 園長 cell takes only the `director` step, never admin. Proxy shows 「代」 under the name. The 担任/記録/作成 cell shows the creator with `submittedAt`, not `updatedAt`.
  - When not final, add a watermark: 「確認前」 for submitted/recheck, 「下書き」 for draft/returned. It covers every style, including letter and newsletter.
  - Footer: 「版3・確認コード 3F9A-21C7」, or 「まだ確認されていない書類です」.
- **`Exporter.writeRecord` (Export.gs:249-253):**
  - final: a 「確認：…」 line from `stamps.cells`, plus 「版3・確認コード 3F9A-21C7」;
  - not final: 「※まだ確認されていない書類です（下書き）」 and the file name suffix `_確認前`.
- **`Exporter.listRows` (Export.gs:547-551):** 「確認した人」 is filled only when final. New columns 「確認した版」「確認コード」「確認後の変更」 (あり/なし).
- **Archived PDF:**
  - On reopen, the `pdfUrl`/`docUrl` entries move to `files[]` with `final:true`, and `pdfUrl`/`docUrl` are cleared, so `hasPdf` means the current version.
  - The print menu shows 「前に保管したPDF（版3・確認済み）」.
  - The `autoArchive` file name gets `_版3_確認済み`.

---

## 3. The 要確認 gate (reviewer #1, first half)

**Server: `Checks.scan(tpl, content)`**
- Markers are bracketed only: `/[（(]\s*要確認[^）)]*[）)]|【\s*要確認[^】]*】/g`.
- It scans text fields and table cells (key `days.2.note`, label 「日ごとの活動（水）準備・配慮」).
- Bare 要確認 in prose, such as 「要確認事項を話し合った」 in minutes, is **not** a marker. This avoids false positives.

**AI `missing` items** (Generate.gs:203-206)
- The client sends them with the next `records.save` as `checksAdd:[text…]`.
- The server stores them in `checks` as open items with `source:'ai'`, deduplicated by text.
- Today they are discarded on save (js_editor.html:569).

**`records.check {id, checkId, resolved:true, note?}`**
- Marks a check resolved with name and time. It does not bump the version.
- History action 「確かめた」.
- Being able to prove that a person verified the AI's draft is itself an audit asset.

**Required fields**
- An empty required field blocks submit, with no 「このまま提出する」 bypass.
- Fields marked `phase:'after'` (new attribute) are not required at plan submission: weekly `reflection`, monthly `reflection` and event `review`. LDR-13 adds the second phase.
- The hint for 健康・安全 already says 「特になければ「特になし」」.

**Submit behaviour**
- `records.status submit` throws `NEEDS_CHECK` with `items:[{kind:'marker'|'check'|'required', key, label, text}]`.
- `records.save {submit:true}` saves the content, then returns the record still in draft with `submitBlocked: items`. It does not throw, so the client knows the content was saved.

**Client (js_editor.html)**
- **Head card:** 「確かめること（3）」. Each row has the label, a snippet and 「この欄へ」.
- **Marker fields:**
  - badge 「要確認」 beside the label, and under the field 「この欄に「要確認」が1か所あります」;
  - a button 「確かめて直す」 opens a modal with the sentence in an editable textarea, and 「確かめた（印を消す）」 removes the marker after the user has seen the sentence.
- **AI items:** each has a checkbox 「確かめた」.
- **Submit with items open:** modal 「提出の前に確かめてください」 with the list and a single button, 「確かめる」.

**`dev/fake-ai.js`:** must write 「（要確認：欠席の理由）」 into the attendance field. Today it only returns `missing` (fake-ai.js:125).

---

## 4. Spec items (also returned as structured output)

**P0** (must ship before 1園・1クラス parallel trial):
- LDR-01 Route + separation of duties
- LDR-02 Version/hash binding, snapshots, locks
- LDR-03 State machine + reopen + `recheck`
- LDR-04 要確認 / required gate
- LDR-05 Stamps only for the final version everywhere, watermark, versioned files
- LDR-06 Locked approved view + 「直す」 + diff since approval + creator notice
- LDR-07 Review queue / counts / panel correctness + route strip
- LDR-08 Delete and withdraw protection with reason
- LDR-09 Return and edit notifications, route-aware recipients, deep links, quota guard

**P1:**
- LDR-10 順番に確認 (safe sequential review)
- LDR-11 赤ペン field notes + 指導 comments
- LDR-12 ヒヤリハット 再発防止策の実施確認 + 重いけが escalation
- LDR-13 計画と振り返りの2段階 (weekly, monthly, event)
- LDR-14 朝の確認ボード (class × day) + 日誌まとめ読み + aging
- LDR-15 保護者向け文書: 配布前の確認と配布記録 + 訂正版
- LDR-16 確認の流れ settings UI (per facility) + coverage checklist
- LDR-17 監査の準備 (completeness, approved-version bundle, 確認コード照合)
- LDR-18 確認時の書式で表示 (template pinning)
- LDR-19 毎日のまとめメール (time trigger)

**P2:**
- LDR-20 代理確認 (delegation during absence)
- LDR-21 会議録の「読みました」
- LDR-22 指導の記録
- LDR-23 本部への月次報告

The full design, files and acceptance criteria for each item are in the structured output. The sections below add implementation detail that did not fit there.

### 4.1 Code locations to change (P0)

**`src/Approval.gs` (new)**
- Contents: `Approval.route`, `eligible`, `candidates`, `canApprove`, `stamps`, `hash`, `canonical`, `TRANSITIONS`, `assertTransition`, `coverage`, plus `Checks.scan`.
- Put it in the README file list.
- Add a server self-check, `typeof Approval`, so that a missing file gives the existing 「版をそろえる」 hint (Code.gs:236).

**`src/Records.gs`**
- `setStatus` (362-406): lock, transitions, version check, entries, snapshot, notify.
- `writeExisting` (257-316): `reopen`, invalidation, `cycleEditors`, `staleApprovals`.
- `applyCopy` (322-360), `restoreFields` (429-471): same rules.
- `remove` (408-416): reason and role.
- `review` and `counts` (483-491, 556-572): shared predicate.
- `get` and `slim` (11-19, 160-174): new fields; no emails.

**`src/Auth.gs`**
- `build`: `approveFacilities`, `can.approve`.
- `canApprove` delegates to `Approval.canApprove`.

**`src/Config.gs`**
- `STATUS_DEFS` + `recheck`.
- `TABLES.records` new columns; `TABLES.approvedVersions`; `TABLES.users.approveScope`.
- `SETTING_DEFS` new keys.
- `phase:'after'` on three fields.

**`src/Export.gs`**
- `writeRecord`, `listRows`, `archive`/`autoArchive` file naming and `files[]`.
- `Notify`: route-aware recipients, `returned` with `notifyReturn`, `edited`, quota guard, deep link `appUrl + '#/record/' + id`. The deep link works through `google.script.url.getLocation` → `startAt` (js_core.html:877-878).

**Other server files**
- `src/Code.gs`: `Print.page` passes `stamps`, `final`, `code`; boot `user.can.approve` and `approveFacilities`; handlers `records.check`, later `records.followUp`, `records.board`, `records.verify`, `dash.readiness`; checklist coverage.
- `src/Oversight.gs`: `Dashboard.overview` `waiting` includes `recheck` and adds `oldestWaitDays`; `Restore.list` shows status/approval history rows; `USER_ADMIN_KEYS` + `approveScope`.
- `src/Master.gs`: `saveUser` accepts `approveScope` (admin only).

**Client**
- `src/js_editor.html`: `renderHead`, `renderFields` (locked), `renderActions`, `save` (reopen, `checksAdd`, `submitBlocked`), `status` (version), `approve`; new check UI; recheck diff card; route strip.
- `src/js_home.html`: `approverStamps` → `stamps.final`; `/review` list with wait days and recheck tag; today-strip 「直された書類」.
- `src/js_admin.html`: settings section 「確認の流れ」 (minimal P0: the route select per type, `directorDocCheck`, `approverEdit`, notify toggles).
- `src/js_manage.html`: user form 「確認できる園（代理）」 for admin.
- `src/print.html`: `stampsHtml`, watermark, footer.
- `src/styles.html`: `.chip.recheck`, `.wm` print watermark (light grey, rotated; `print-color-adjust: exact`), the check badge. All of it uses existing tokens.

### 4.2 Mock and test-harness changes (needed before the tests can be written)

**`dev/gas-mock-drive.js`**
- `Utilities.computeDigest(alg, value, charset)` returns a signed byte array, as Java does: `[...crypto.createHash('sha256').update(value,'utf8').digest()].map(b => b>127?b-256:b)`.
- `Utilities.DigestAlgorithm.SHA_256='SHA_256'` (DigestAlgorithm is `{}` today, line 502).

**`dev/gas-mock.js`**
- `LockService.getScriptLock().tryLock` returns `!g.state.lockBusy` (line 125 is always `true` today).
- `MailApp.getRemainingDailyQuota()` returns `g.state.mailQuota ?? 100`.
- P1: `ScriptApp.newTrigger(...).timeBased().everyDays().atHour().create()` stub recording to `g.state.triggers`, plus `ScriptApp.getProjectTriggers`.

**`dev/seed.js`**
- Add `leader2` (f1, class hiyoko) to test strict mode and the waived leader step.
- Keep f2 with no approvers, to test `noApprover`.
- Keep the seed submissions complete.

**`dev/test-server.js`**
- Add a helper `fullDiary(date, over)` (complete required fields).
- Migrate these tests, which submit incomplete content and would now hit `NEEDS_CHECK`:

  | test name | line |
  |---|---|
  | 「提出 → 確認 → 編集すると下書きに戻る」 | 146 |
  | 「がんばりシール」 | 159 |
  | 「差し戻しには理由が必要」 | 176 |
  | 「ヒヤリハットの提出で…メール」 | 185 |
  | 「自動保管」 | 866 |
  | 「同時に保存…」 | 951-1018 |
- Edits to approved records in tests must pass `reopen:true`.

**`dev/e2e.js`**
- New shots:
  - `phone_diary_check_gate`
  - `phone_diary_checks_resolved`
  - `tablet_review_route_strip`
  - `tablet_approved_locked`
  - `tablet_recheck_diff`
  - `print_diary_sheet_draft_watermark`
  - `print_diary_sheet_final_code`
  - `phone_staff_returned_notes` (P1)
  - `tablet_review_sequential` (P1)
  - `tablet_morning_board` (P1)
  - `pc_audit_readiness` (P1)
- Each new shot also runs the existing overflow check at 390px.

### 4.3 Rollout for the 1園・1クラス parallel trial
1. Ship P0.
2. In the trial facility, the admin sets `approveRoute` for each type using the preset.
3. The admin checks 「確認する人がいない園」 = 0 on the setup checklist.
4. 担任 write in the app and keep paper in parallel. 主任 and 園長 approve in the app, print the approved version and compare it with the paper.
5. **Success signals:**
   - zero stamps on edited content;
   - zero self-approvals in 操作記録;
   - every printed approved record carries a 確認コード that `records.verify` (P1) resolves;
   - the return → fix → recheck loop takes under one day.

### 4.4 Cross-lens dependencies and open questions (for the orchestrator)
- **Class confidentiality (reviewer #3):** `canView` is facility-only (Auth.gs:116-118). That is fine for leader and director, who need every class. The 保育者 lens should decide whether staff see other classes. `records.board` (LDR-14) must use the same `canView` filter.
- **Menu (reviewer #4):** directors need monthly, newsletter, event, minutes and custom in 「書類を作る」. That is owned by the navigation lens, and LDR-15 and LDR-13 assume those types are reachable.
- **Materials AI (reviewer #2):** owned by the privacy lens. LDR-23's monthly report must use only masked AI calls.
- **Open questions:**
  - Should `approveRoute` also allow `none` (「確認なし」) for minutes or custom? This spec leaves it out: one fewer state, and every record stays confirmable.
  - Should a staff edit of a *submitted* record keep it submitted (this spec) or send it back to draft (today)? Keeping it submitted is lower friction and safe, because stamps are version-bound.
