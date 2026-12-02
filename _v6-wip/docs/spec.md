# ほいくAI v6: merged specification for the next implementation round (revision 2)

Baseline: commit `7671814` (clean tree, 66 server tests passing). This spec merges five design lenses, whose notes sit next to this file in `scratchpad/v6/`:
- design-staff (`S*`)
- design-leader (`LDR-*`)
- design-hq (`HQ-*`)
- design-integrity (`SEC-*`)
- design-hardening (`HD-*`)

Revision 2 applies the critic's 52 points. What changed, and the few points rejected or narrowed, are listed in 8.2. Source IDs appear in brackets so each decision can be traced. Merged item IDs carry a workstream prefix:
- `A`: approval integrity
- `V`: visibility, shares and users
- `I`: AI sending
- `N`: navigation and staff flow
- `H`: hardening and document types
- `F0`: foundation
- `P1-xx`: follow-ups

**Goal of the round.** The reviewer's verdict was: a draft-writing aid yes, an official record and approval not yet. After this round:
- An approval is a sealed confirmation of one exact version, by someone other than the writer. Corrections after approval need a stated reason.
- Nothing reaches an AI company without either name masking or a per-action choice the user made. Old cached screens cannot bypass this.
- Each person sees only what their role, classes and past classes allow. Drive access is a revocable, expiring ticket.
- Every document type can be found from one place and is proven end to end by tests.
- The 1園・1クラス trial can run without double work, with paper still official. The P0 version is frozen for the trial.
- The paths the reviewer could not verify have runtime fallbacks, a server self-test, and manual device and account checklists.

### Reviewer finding → spec items

| Reviewer finding | P0 items | P1 follow-ups |
|---|---|---|
| 1. Approval does not finalise a record: 要確認 can be submitted, self-approval works, stamps survive edits | A1–A10 | P1-01 full sequential review, P1-02 赤ペン notes, P1-08 audit readiness |
| 2. 「資料を保存」 sends text to AI unmasked; photos, PDFs and recordings are never masked | I1–I4 | P1-17 policy acknowledgement, P1-18 AI preview |
| 3. Visibility not checked per account; class scope missing; Drive shares not revoked | V1–V7, H5 (matrix tests, account checklist) | P1-13 access inventory, P1-14 go-live checklist |
| 4. Five document types cannot be found from the menus | N1 | P1-04 due list, P1-05 phone editor |
| Not yet verified: 8 non-diary types, mic and camera, printing on forms, notifications, simultaneous editing | H1–H6, I5, I6, N2–N5, A1, A8, F0 self-test | P1-20 printer profiles, P1-21 outbox, P1-22 export jobs, P1-24 device check |
| Advice: 1園・1クラス parallel trial before any wider rollout | 1.6 trial freeze, H6 printing on today's forms, V8 trial measures and feedback | P1-14 go-live checklist |

---

## 1. Principles and decisions

### 1.0 Owner decisions kept

- **Privacy is handled by notice and policy, never by limiting what people type.**
  - Nothing in this spec blocks or filters input text.
  - Users choose per action whether a file goes to AI.
  - The corporation gets switches, all defaulting to "available".
  - The log records what actually left.
  - When `maskNames` is off, every AI button says so (I1).
- **GPT stays the default AI.** No provider logic changes, except that every call now declares what it sends (I1).
- **Records stay spreadsheet rows.** The new data is extra columns plus five new sheets: 確認した版, ドライブの共有, 通知, メモ (handover only in P0) and 意見. Approved snapshots are rows too.
- **Concurrent saves still create a 別保存 copy.** Two refinements:
  - a user's own retried save no longer becomes a 別保存 (H2);
  - a second original for the same class slot becomes a 別保存 of the first (H2/N3), so the existing 見くらべる flow handles it.

### 1.1 Approval model

**Statuses.** `STATUS_DEFS` gains `recheck` 「再確認待ち」. Everything that treats `submitted` as waiting must treat `recheck` the same way: review queue, counts, dashboard `waiting`, notifications and today strip.

| from \ action | submit | withdraw | approve / return | content save | reopen (`records.reopen`) | delete |
|---|---|---|---|---|---|---|
| **draft / returned** | → `submitted`, or → `recheck` if `approvedVersion` is set. Gate must pass (A3). `cycle+1`, `cycleEditors=[]`. A 別保存 copy is refused (`COPY`). | INVALID_STATE | INVALID_STATE | allowed, version+1 | INVALID_STATE | Creator or `editOthers` (unchanged). A 別保存 / `sameDay` copy may also be deleted by the leader or director with a reason. Once approved: see the approved row. |
| **submitted / recheck** | INVALID_STATE, or `already:true` when the same user resends within the same cycle | → `draft` (creator, or an editor who cannot approve this record) | Allowed (A1/A2). Return needs a reason (or, in P1, a 'fix' note). | Status stays, version+1, so earlier stamps in this cycle stop counting. If the gate now fails, the record goes back to `draft` with `submitBlocked`. | INVALID_STATE | Creator: INVALID_STATE 「提出中の書類です。先に「提出を取り消す」を押してください。」. The leader or director of the facility may delete with a reason, to clean up duplicates. |
| **approved** | INVALID_STATE | INVALID_STATE | INVALID_STATE (a satisfied step is never downgraded) | `REOPEN_REQUIRED` | With a reason of ≥4 characters, following `reopenBy` (A7): creator → `draft`; approver 「自分で直す」 → `recheck`; approver 「作成した人に直してもらう」 → `returned`. `approvedVersion` is kept. | director / hq / admin only, with a reason of ≥4 characters. This also applies to any record with `approvedVersion` set. |

**Decisions**

1. **Separation of duties by email** [LDR-01, SEC-01].
   - `rec.createdBy === ctx.email` can never approve: `SELF_APPROVE` 「自分で作った書類は、自分では確認できません。」 The email comparison survives role changes.
   - **Shared accounts never approve.** `users.shared` (共有アカウント, e.g. a class iPad) is staff-only (V3).
   - `cycleEditors` records everyone who saved content in this cycle, including through `applyCopy`.
   - Setting `approverEdit`:
     - `notice` (default): an approver who edited may still approve. The stamp carries `edited:true` and prints 「修正して確認」, and the creator is told.
     - `strict`: that approver gets `EDITED_BY_APPROVER`.

2. **Steps and routes** [LDR-01, critic 8–9].
   - **Route per document type.** Setting `approveRoute.<docType>`:
     - `any`: 「主任か園長のどちらか1人が確認したら完了」
     - `director`: 「園長が確認したら完了（主任は途中で確認できます）」. A leader's approval is recorded as an optional pre-check.
     - `both`: 「主任と園長の両方が確認したら完了」. The steps can be approved in any order.

     Preset: `director` for incident, notice and newsletter; `any` for the rest.
   - **Custom templates have their own route** in `templates.route`. Blank means `approveRoute.custom`, so 保健日誌 and 延長保育日誌 can differ. Per-facility overrides are P1 (P1-09).
   - **Step rules**, in order:
     1. A step is filled by **any one** eligible person: any active leader of the facility for the `leader` step, any active director for the `director` step. Several directors (副園長 is entered as role director with the title 副園長) and several leaders (乳児主任・幼児主任) are therefore any-of. Per-class approvers are P1 (P1-27).
     2. **One person fills at most one step per stage and version.**
     3. **The creator's own step becomes 「作成」** (waived):
        - A leader-creator's `leader` step is filled by another leader if one exists, otherwise waived.
        - A director-creator's `director` step is replaced by a `check` step, filled per `directorDocCheck`.
     4. **Fallback chain for the `check` step and for a director step with no active director:**
        - `directorDocCheck=leader` (default): a leader of the facility, then an hq/admin proxy whose `approveScope` covers the facility, then `noApprover`.
        - `directorDocCheck=hq`: an hq proxy, then a leader, then `noApprover`.
     5. At least one non-waived step, filled by someone other than the creator, is always required.

   | route | creator | steps that must be filled |
   |---|---|---|
   | any | staff | one of leader / director |
   | any | leader | director, or another leader |
   | any | director | check (leader, else hq proxy) |
   | director | staff | director (leader optional) |
   | director | director | check (per `directorDocCheck` chain) |
   | both | staff | leader + director |
   | both | the only leader | director (leader step 「作成」) |
   | both | director | leader + check, filled by two different leaders; with `directorDocCheck=leader` and a single leader, that leader fills check and the leader step is waived (rule 2) |
   | both | director, facility without a leader | hq proxy, else `noApprover` |

   - **Print cells:**
     - 園長 cell: the director-step stamp; 「作成」 plus the name when the director wrote the document; 「代」 for a proxy or delegate.
     - 主任 cell: the leader-step stamp and/or the `check` stamp labelled 「確認（園長作成のため）」 (two stamps when two leaders filled them); 「作成」 when the leader wrote the document.
     - 担任/記録/作成 cell: the creator, or the 記入者 for shared accounts.
     - `users.title` (役職の呼び名) replaces the role label on the stamp, e.g. 「副園長 花子」.

3. **Delegation during absence** [LDR-20, promoted to P0, critic 10].
   - A director or leader, or hq/admin on their behalf, sets 「不在のあいだ確認を任せる」 `{to, from, until, reason}` in `users.away`.
   - While it is active, the absent person is not eligible and gets no mail. The delegate becomes eligible for that person's step, and the stamp reads 「主任 美香（園長代理）」.
   - The delegate must be an active leader or director of the facility, or hq with scope. They can never approve their own record, and rule 2 still applies.
   - Creating, changing or expiring a delegation is written to the op log.

4. **No eligible approver.**
   - Submit still succeeds; staff are never blocked. The response carries `noApprover:true`.
   - The editor shows 「この書類を確認できる人がまだ登録されていません。管理者に知らせました。」
   - `Approval.coverage()` runs **at setup time too** [critic 9]. It feeds:
     - the settings checklist 「確認する人がいない園・書類」;
     - a facility badge in /master 「確認する人がいない書類があります」;
     - the user editor when a change would create a gap.

5. **Bound to one version, under one lock** [LDR-02, SEC-01, HD-03].
   - Every transition and content write runs in `Records.mutate(id, ctx, fn)`: `Db.withLock(['records','bodies'])` with a fresh read inside the lock.
   - Mail, Drive and PDF work run after the lock is released.
   - approve and return must send the `version` the approver saw:
     - missing → `STALE_CLIENT`;
     - different → `CHANGED`.

     The code is `CHANGED`, not `CONFLICT`, because `CONFLICT` already means "the original changed while comparing a 別保存".

6. **What the seal covers** [SEC-02, critic 1 and 4].
   - `approvedSeal` = `v1:` + hex HMAC-SHA-256 with the Script Property `INTEGRITY_KEY`.
   - It is computed with `Utilities.computeHmacSha256Signature(value, key, Utilities.Charset.UTF_8)` over the canonical JSON of:
     `{v:1, id, docType, facilityId, classId, templateId, stage, content, approvedVersion, approvals, reopen, planSeal}`.
     - `content` is filtered by stage (1.1-11).
     - `approvals` are this stage's and version's approve entries: `step, role, roleLabel, title, name, at, comment, edited, proxy, delegateOf, pendingAtApproval`.
     - `reopen` is the reason and `fromVersion` of the correction that led to this version, or null.
     - `planSeal` applies to the review stage only, which chains it to the plan stage.
   - Keys are sorted recursively, strings are NFC-normalised, and numbers are rendered as text exactly as Db returns them.
   - **Excluded** are columns other code legitimately rewrites: `title` (autoTitle, class rename), `date` (recomputed by restoreFields; the date key field inside `content` *is* covered), `summary`, `facets`, URLs and update timestamps. Final records take their title and date for display from the snapshot.
   - 確認コード = the first 8 hex characters of the HMAC, uppercased, written 「3F9A-21C7」.
   - *Why HMAC:* an editor of the 記録 or 記録の内容 cells (content, approver names, comments or `approvedVersion`) cannot recompute it without the key.
   - *Known limit (README):* editors of the container spreadsheet can read Script Properties. Keep the DB spreadsheet's editors to the owner plus one backup admin; V5 reports any other editor.

7. **Snapshot, snapshot seal, history chain** [LDR-02, critic 1].
   - When a stage completes, a row is appended **in the same lock** to the new sheet 「確認した版」. It holds content, template, meta (title, date, className, createdByName), approvers without emails, the seal, version and stage. It is never edited.
   - Each snapshot row has its own `rowSeal`: an HMAC over the whole row except `rowSeal`. `records.version` and print/export of an approved version verify it.
   - Status-change History entries of each record form a chain: `prevHash` is the hash of that record's previous status entry, and `hash` is the HMAC of the entry. `history.list` and the self-test verify the chain; a break shows 「変更の記録の並びが変わっています」 and is written to the op log.

8. **Torn app write vs outside edit** [critic 3].
   - 記録の内容 gets `bodyVersion`, `contentHash` (sha256 of canonical content) and `bodySaveId`.
   - Write order inside `mutate`: history, body (`bodyVersion = version+1`), then record (`version+1`).
   - On read:
     - `bodyVersion === version` and the hash matches: ok.
     - `bodyVersion === version+1`: **torn** (the app stopped between the two writes). It is repaired under the lock with no alert and op log 「保存の途中で止まった記録を直した」:
       - a draft rolls forward (record version and `contentAt` updated);
       - an approved or submitted record rolls forward to `recheck` / `draft` by the content-save rule, with the History reason 「保存の途中で止まったため」.

       A retry carrying the same `saveId` (`bodySaveId`) is then answered as already done.
     - Anything else, or a content hash or seal mismatch with matching versions: **changed outside**. `sealState='changed'`, stamps hidden, op log (deduped per record and day through CacheService), and the admin home notice.

9. **Approved means locked; corrections need a reason** [LDR-06, SEC-01, critic 5].
   - `get()` returns `locked:true`, and content saves get `REOPEN_REQUIRED`.
   - The explicit action `records.reopen {id, reason, mode}` (reason ≥4 characters) moves the record out of `approved`. It also applies to `history.restore` and `records.applyCopy`, which must reopen first.
   - Setting `reopenBy.<docType>`:
     - `creator`: the creator and class staff may reopen (→ `draft`), and approvers may too;
     - `approver`: only someone eligible to approve the record, director, hq or admin may reopen. The creator sees 「この書類を直すには、園長・主任に『直す』を押してもらってください。」

     Defaults: `approver` for incident, notice and newsletter; `creator` for the rest.
   - Approver modes:
     - 「自分で直す（再確認待ちにする）」 → `recheck`;
     - 「作成した人に直してもらう（差し戻す）」 → `returned`, with the reason as the return comment.
   - The reason is stored in an approvals entry `{type:'reopen', name, at, reason, mode, fromVersion}`, in History, and in the next seal. It is shown in the DiffCard and on internal prints of the next final version as 「版4（版3を訂正：<reason>）」.
   - If a record is approved while somebody has it open, their save gets `REOPEN_REQUIRED` with `detail:{approvedByName, approvedAt}`, and the client offers the reopen dialog (A7). One mechanism: there is no `rev` column and no `STATUS_CHANGED`.

10. **The gate before submit, the 「確認中」 escape, and the incident first report** [S1, LDR-04, SEC-01, critic 11–12].
    - Submit is refused while any of these remain:
      - a 要確認 marker (any variant in 5.2);
      - an open AI check;
      - an empty required field in the current stage.
    - 「下書き保存」 is never blocked. `records.save {submit:true}` saves, then returns a draft with `submitBlocked:[items]`. `records.status submit` throws `NEEDS_CHECK`.
    - Approve re-runs the gate. 「このまま提出する」 is removed.
    - **「確認中」 instead of invented facts.** In the gate sheet, each marker offers 「確かめて直す」 or 「いまは分からない（確認中として残す）」.
      - The second option asks for a reason (e.g. 受診結果待ち) and rewrites the marker to 「（確認中：受診結果待ち）」. It records a check `{source:'pending', reason, by}`.
      - 確認中 marks do not block submit or approve. They are listed to the approver as 「確認中のまま提出された項目」, highlighted in print, and stored in the approval entry as `pendingAtApproval`.
    - **Incident first report, independent of the gate.**
      - The first save of an incident with level 受診が必要なけが mails the facility's directors and leaders, route-independent and after the lock: 「【至急】受診が必要なけがの第一報：<園> <クラス>」. It sets `escalatedAt`, so it is sent once.
      - Any incident draft has the button 「園長・主任に知らせる（第一報）」 (`records.alert`).
      - Both carry only the level, class, writer, time and link, never field text.

11. **Two stages for plans: 計画 → 振り返り** [S2 over LDR-13; P0].
    - Applies to weekly, monthly and event (and individual in P1).
    - Fields and table columns flagged `stage:'review'`:
      - weekly.reflection, and the weekly `days` column `actual` 「実際・変更」 (new);
      - monthly.reflection;
      - event.review, and event `changes` 「当日の変更」 (new).
    - Routine mid-week changes (rain, health) go into the review-stage columns, so they never reopen the plan. Reopen stays for ねらい and 内容 [critic 13].
    - The plan seal covers content with review fields and review columns stripped. The final seal covers everything plus `planSeal`.
    - Editing only review fields or columns after plan approval keeps the plan stamp live and moves the record to `stage:'review'`, `status:'draft'`.
    - Submitting the review stage requires the review fields; its approval makes the record final.
    - Editing a plan field after plan approval needs a reopen.

12. **One source for stamps; internal vs parent-facing outputs** [LDR-05, SEC-02, critic 6, 7, 15, 35].
    - `Approval.stamps(rec, body)` feeds the editor head, the records list, every print style, Word/PDF/Google Doc, CSV/Excel and auto-archive names.
    - **Final** = status approved, `approvedVersion === version`, and the seal verifies. Stamp cells come only from approvals of that version and stage.
    - **List views never read bodies.** They compute `final` from stored fields only: status, `approvedVersion === version`, `sealState !== 'changed'`. Seals are verified in get, print and export, and a mismatch found there sets `sealState='changed'`, which the next list then shows.
    - **Internal documents** (diary, weekly, monthly, event, incident, minutes, custom):
      - stamp rows;
      - footer 「版3・確認コード 3F9A-21C7」, or 「まだ確認されていない書類です」;
      - a watermark when not final: 「下書き」 (draft/returned) or 「確認前」 (submitted/recheck).
    - **Parent-facing documents** (`audience:'parents'`: notice, newsletter):
      - letter and newsletter styles print **no stamp rows and no code footer**;
      - the watermark stays while not final;
      - a separate print mode 「園の控え（確認印つき）」 adds a stamp-and-code block for the file copy.
    - **Final records render with the template they were approved under** (the snapshot template) in the read-only editor, print, Word/PDF and CSV. Keys that the current template no longer has are always rendered as 「（今の書式にない項目）<label>」, never dropped. (This was P1-07; moved to P0.)
    - **「確認した版を印刷」** prints or exports version N from 確認した版 with its stamps (`?page=print&id=…&version=N`, `export.record {version}`). It shows the band 「版3（確認済み）・いまの版は訂正中」 when the current version is not final.
    - Client payloads never contain approver emails; `slim()` stops sending raw `approvals`.

13. **Deleting** [LDR-08, SEC-01, critic 16]. See the table. Restoring keeps status and version. Every delete reason is kept in `deleteReason`, History and the op log.

14. **Notifications, minimum P0** [LDR-09, S11, HD-12].
    - New `Notify.gs`, sent after the lock is released:
      - route- and delegation-aware recipients;
      - return mail on by default;
      - approver-edit mail;
      - the incident first report;
      - deep link `<appUrl>#/record/<id>`;
      - quota guard;
      - dedupe through the 通知 sheet.
    - Mail never makes an API call fail. Mail bodies carry labels, never field text.
    - The approver's comment is included only when `notifyIncludeComment` is TRUE (default FALSE). *Why:* mail is forwarded and cannot be recalled, and comments often contain children's names.

15. **Migration never seals a self-approval** [critic 2]: see 2.7.

16. **Approver throughput in P0** [critic 14]:
    - /review rows show a two-line preview of the main field and counts of 要確認 / 確認中;
    - after 「この内容で確認しました」 inside the /review flow, the next record opens with 「次の書類へ（のこり4件）」;
    - every approval is still one call bound to its version.

### 1.2 Visibility model [S5, HQ-03, SEC-07, SEC-10, critic 17–24]

- **One rule, one module.** New `src/Access.gs`.
  - Every record read goes through `Access.canView`, `assertView` or `filter`.
  - `Auth.canView` delegates to it.
  - A static test with an exact `file:function` allowlist forbids any other read of `records` rows (H5).
- `Access.canView(ctx, rec)` is true when the record's facility is in `ctx.readFacilities` **and** any of these holds:
  1. the role is leader or director (own facility);
  2. the role is hq or admin and the facility is in their record scope;
  3. `staffView === 'facility'`;
  4. the type's view is `'facility'`;
  5. `rec.createdBy === ctx.email`;
  6. `ctx.classIds` contains `'*'` or `rec.classId`;
  7. **a past class**: `ctx.pastClasses` holds `{classId, until}` and `rec.date <= until`. Entries are recorded automatically when a class is removed from a user;
  8. **promotion (進級)**: the record's class P has `promotesTo` containing one of the user's classes, and `rec.date` falls in the previous fiscal year;
  9. it is a 別保存 copy whose original passes `canView`.
- **本部 records** (`facilityId:'ALL'`, defined further down): readable by hq and admin with scope covering `ALL`, by directors and leaders of any facility, and by staff for type notice.
- **Type view** comes from `DOC_TYPES[k].view`:
  - `'class'`: diary, weekly, monthly (individual in P1);
  - `'facility'`: notice, newsletter, event, minutes, incident (the whole 園 learns from near misses) and custom. A custom template may set `view:'class'`.
- **Creating** [critic 17]:
  - Staff create or edit `view:'class'` records only for classes in `classIds`, or any class with `*`. Otherwise `CLASS_NOT_MINE` 「担当していないクラスの書類は作れません。クラスを選び直してください。」
  - Staff with no class (看護師・栄養士・事務) create facility-view types only.
  - The `sameDay` 別保存 rule (H2) applies only when the original passes `canView`. Otherwise the conflict payload is trimmed to `{reason:'sameDay'}`, with no title or author.
- **Setting `staffView`** 「保育者が見られる記録の範囲」:
  - `class` (default) = 「担当クラスの書類と、園全体の書類（おすすめ）」;
  - `facility` = 「同じ園のすべての記録（今までと同じ）」.

  The default is `class` because the handover board with handover memos ships in P0 (V2). Admins see a one-time banner 「保育者が見られる記録が『担当クラスの書類と園全体の書類』になりました。設定で変えられます。」
- **`classIds='*'`** 「すべてのクラス（フリー・延長保育・看護師など）」 gives view and edit on every class of the facility.
- **Auditors** [critic 18]:
  - `auditor` may be granted only to director (own facility), hq and admin. `saveUser` refuses it for leader and staff, and the migration clears it with an op log entry and an admin banner.
  - Admin's audit facilities = `auditScope` if set, otherwise the record scope. An IT-only admin therefore sees no audit content.
- **hq and admin record scope.**
  - `users.scope` limits record access for admin as well as hq: `'*'` = all facilities plus `ALL`; a list = those ids; blank = no record access (an IT-only admin). The migration sets `'*'` for existing admins with a blank scope.
  - Management rights (settings, users) stay corp-wide for admin.
  - Setting `hqEdit` 「本部・経営の人が園の記録を直せる」, default FALSE. With FALSE, hq **cannot create or edit facility records**: `FORBIDDEN` 「本部の方は、園の記録は見ることだけできます（設定で変えられます）」.
- **本部 records** [critic 22]:
  - hq and admin create minutes (園長会・法人研修), notice (法人全体のお知らせ) and custom records in a corp-level place `facilityId:'ALL'` (本部), whatever `hqEdit` says.
  - Route: an hq user whose `approveScope` contains `ALL` (本部長・理事長), never the creator; if there is none, `noApprover`.
- **Hidden looks the same as missing.**
  - Any id-based record action outside view returns `NOT_FOUND` 「この記録は見つからないか、見る権限がありません。」
  - Role-based refusals, such as staff opening settings or a facility outside scope, stay `FORBIDDEN`.
- **Read paths that must use Access:**
  - `records.list` (incl. `q`, `deleted`, `mine`), `get`, `review`, `find`, `refs` / `suggestRefs`, `Records.asText`;
  - `home.counts`, `handover.list`;
  - `Print.page` (incl. `version`);
  - `export.record`, `doc`, `pdf`, `open`, `bulk`, `list`;
  - `history.list` / `restore`, `trash.list` / `restore`, `records.applyCopy`, `records.version`;
  - `dash.incidents` items, `audit.detail` (through the auditor scope);
  - every P1 endpoint.
- **Roles defined** [critic 23]:

| Real job | How it is registered | Notes |
|---|---|---|
| 副園長 | role director, `title`=副園長 | fills the director step (any-of) |
| 乳児主任・幼児主任 | role leader, `title` | any-of; per-class approver is P1-27 |
| 看護師・栄養士 | role staff, `classIds` blank or `*` | creates facility-view types (保健日誌 as a custom facility-view template) |
| 事務員 | P0: role staff with no class (sees only facility-wide documents, no approval). P1-26: role `office` (users, children and print setup, no record content) | |
| パート・派遣 | staff with `leftAt` set in the future (契約の終わり) | the nightly job stops the account on that date and revokes shares (V5/V6) |
| クラスの共有iPad | `shared:true`, role staff only | cannot approve; every save asks for 記入者 (`writerName`); shorter local drafts (N2) |
| アプリの持ち主（デプロイしたアカウント） | a corp admin account, not a person | README succession steps: if it is deleted, the web app and triggers stop |

- **`access.preview` is P0** (V7) [critic 24].
  - It is admin-only (and director-only for their own staff) and logged.
  - It uses `Auth.build(userRow)` plus the same `Access` functions as a real login.
  - It returns counts per facility × type × class (見られる／直せる／確認できる) and up to 3 titles the person cannot see, from facilities inside the caller's own scope.

### 1.3 AI-sending model [SEC-03..06, S4, HQ-06, HD-07, critic 37–38]

- **One gate.** `Ai.chat(messages, opts)` and `Ai.transcribe(blob, opts)` require
  `opts.send = {mask, facilityIds, files?:'consented', audio?:'consented', unmasked?:'roster'|'connection-test'}`.
  - A call without it throws `AI_SEND_UNDECLARED` (a developer error, also caught by a static test).
- **One mask instance per call** [critic 37a].
  - The caller builds `send.mask = Mask.build(facilityIds)` once, and `Ai.chat` applies and restores it.
  - All caller-side `Mask.apply` / `restore` calls are removed in the same change (stream C does every call site). This makes token collisions between two masks impossible.
- **What is masked** [critic 37b].
  - Every text part is masked except segments the prompt builder wraps with `Ai.trusted(text)`: system prompt, guides, field labels, format hints.
  - A stoplist of facility and class names is protected before masking, so a child called さくら does not turn 「さくら保育園」 or 「さくら組」 into tokens. This was P1-18; moved to P0.
- **Wider mask** [SEC-03, HQ-05]. `Mask.build` also covers:
  - children not enrolled and deleted children;
  - stopped and deleted staff;
  - staff whose `pastFacilityIds` include the facility;
  - all hq and admin users.
  - Callers not tied to one record (consult, refine, template text, corp-wide materials) use `ctx.facilities`, or every active facility when that is empty.
- **`maskNames=FALSE`** [critic 37c]:
  - every AI button shows the small label 「名前の置き換え：オフ」;
  - the log writes `maskOn:false`;
  - the policy text renders 「いまは、名前の置き換えをしない設定です」.
- **The facility for logs is decided on the server.** A client `facilityId` is used only when it passes `Auth.assertFacility`; otherwise `ctx.facilityId`. Work across facilities is logged as 本部 with `facilityIds`.

| Feature | What is sent | Masked | User choice | Corp switch | `consent` logged |
|---|---|---|---|---|---|
| 下書き (draft) | input, instruction, current fields, reference text | yes | — | `maskNames` | `masked-text` |
| 整える・翻訳 (refine) | text | yes | — | `maskNames` | `masked-text` |
| AIに相談 | text and attached text | yes | — | `maskNames` | `masked-text` |
| 資料の要約 | body | yes | **only** with 「AIで要約して保存」 | `aiSummary` | `masked-text` |
| ヒヤリハット分析 | incident bodies | yes | — | `maskNames` | `masked-text` |
| 写真・PDFを読む | the file as it is | no (it is an image) | chooser 「文字だけ読む（AIに送らない）」 / 「AIで読む（手書きに強い）」 | `aiFiles` = `ask` / `drive` | `ai-file` with sha256 |
| 録音の文字起こし | the audio as it is | no | notice at first use on each device; the server needs `consent:true` | `useAudioAI` | `audio` |
| 用紙の写真から書式 | text (masked) and the photo | text yes | consent line under the picker | `aiFiles` | `ai-file` |
| 名簿の読み取り | roster text and photos | no, by design | a modal every time | `aiRoster` | `roster` |
| 接続テスト | fixed test text | n/a | — | — | `test` |
| 話して入力 (live speech) | goes to the browser vendor, not our AI | n/a | notice only | — | none |

- **Files.** `ai.extract {mode:'drive'|'ai', consent}`.
  - `drive` mode uses Drive OCR (`ocrLanguage:'ja'`) for images and Drive conversion for PDFs. It never falls back silently to vision AI.
  - `ai` mode requires `consent:true` and `aiFiles === 'ask'`.
  - **Missing `mode` (an old cached client) means `drive`.**
  - The client re-encodes images with `Img.normalize` (JPEG 0.85, ≤2000px), which strips EXIF and converts HEIC where the browser can.
- **Materials.**
  - 「保存する」 never calls AI. **A `materials.save` without `aiSummary` (an old client) never calls AI.**
  - 「AIで要約して保存」 sends the body masked.
- **The log records what left.** New aiLog columns, filled centrally from `res.sent` and routed through `Logs.fit` (overflow to a Drive file) [critic 37d]:
  - `sent` and `sentHash`;
  - `files` (kind, name, mime, bytes, sha256; never the file);
  - `consent`, `maskOn`;
  - `refs` (incl. `dropped`, references removed because they were outside view);
  - `facilityIds`.
- **Policy text.** Item 2 of `AI_POLICY_DEFAULT` is rewritten for these choices. Acknowledgement is P1 (P1-17).

### 1.4 Drive share lifecycle [HQ-02, SEC-08, SEC-09, critic 25–28]

- **The app is the gate; a Drive share is a short ticket.** Every share goes through `Shares.grant(fileId, email, role, meta)`:
  - type `user` only (`anyone` and `domain` throw);
  - no notification mail;
  - the permission id is stored;
  - `expiresAt` is **always** written to the ledger 「ドライブの共有」;
  - Drive `expirationTime` is attempted, and when Drive refuses it (edition, shared drive, writer role, more than 1 year) the share is retried without it. The nightly job is the real enforcement.
- **Editable Google Doc copies:**
  - `setShareableByEditors(false)`;
  - the file description 「ほいくAIの記録（版3・確認前）をもとにした編集用のコピーです。正式な記録はアプリの中にあります。」 and the file-name prefix 「編集用_」.
  - **Nothing is inserted into the document body**, because parent letters are laid out from this copy [critic 15].
- **Setting `shareNoCopy`** (FALSE): when on, archived-PDF reader shares get `copyRequiresWriterPermission=true`.
- **Expiry.**

  | Setting | Default | Applies to |
  |---|---|---|
  | `shareDays` | 7 | opening a saved file; `export.open` re-checks `canView` and re-grants silently |
  | `docShareDays` | 30 | editable Google Doc copy |
  | temporary downloads | 14 | fixed |
  | `auditExportDays` | 30 | 利用記録の書き出し |

- **Revalidation.** `Shares.revalidate(email, reason)` runs on:
  - stop, move, leave, or a change of role, classIds or scope;
  - a `staffView` change;
  - removal of auditor rights;
  - record deletion (all non-owner shares of the record's files).

  A share survives only if it is still justified.
- **Never inside the lock** [critic 27].
  - Drive calls run outside `Db.withLock`, and ledger rows are updated in short locked batches.
  - `master.transition` updates the user under the lock (≤3 s), revokes for at most 20 s, then returns `{remaining}`. The client continues with `shares.step` and shows 「ドライブの共有を外しています（12件中 8件）」. The nightly job finishes anything left.
- **Folders** [critic 25]. A file in My Drive inherits its folder's sharing.
  - `shares.scan` and the nightly job inspect `ほいくAIのファイル` and every subfolder as well as files.
  - Link or domain sharing (ANYONE*, DOMAIN*) anywhere under the root is reset to private automatically and reported.
  - Non-owner **user** permissions on folders, and on the DB spreadsheet, are **reported, never auto-removed**.
  - Setting `keepShares` 「残す共有（バックアップの管理者など）」 lists emails that are never revoked.
  - The first inventory is a **dry run**: it lists 「外す予定」 and 「残す」, and the admin presses 「この内容で共有を外す」.
- **Nightly job.** `Jobs.nightly_` runs about 02:10 as the deploying account, in batches that hold the lock for ≤3 s:
  - expire shares;
  - revalidate shares in rotation;
  - trash temp files older than 14 days;
  - expire audit exports;
  - reset link sharing;
  - report spreadsheet and folder editors;
  - stop accounts whose `leftAt` has arrived and revoke their shares;
  - delete handover memos older than `memoKeepDays`.

  If it has not run for 26 h, the admin home makes a separate asynchronous 20-second sweep **after the home screen renders** and shows 「毎晩の自動処理が止まっています」.
- **Trigger owner** [critic 28].
  - A web-app call runs as the deploying account (`executeAs: USER_DEPLOYING`), so `jobs.install` from the app always creates deployer-owned triggers and needs no owner check.
  - From the spreadsheet menu (the bound script runs as whoever clicks), `Session.getEffectiveUser().getEmail()` must equal `OWNER_EMAIL` (stored at setup). Otherwise: 「アプリの持ち主のアカウントで開いて『毎晩の自動処理を始める』を押してください」.
- **Stated limit**, shown on screen: 「ダウンロードしたファイルや印刷した紙、ドキュメントの『コピーを作成』で作られたファイルは、アプリでは回収できません。」

### 1.5 Navigation model [S3, critic 22, 52]

- **One source.** A `DOC_GROUPS` constant in js_core.html drives the hub, the side menu, consult 「書類にする」, the `/records` type filter and the `/templates` order. Groups:
  - 「毎日の記録」: 保育日誌, ヒヤリハット報告
  - 「計画」: 週案, 月案 (+ 個別の指導計画 in P1)
  - 「保護者へ」: 保護者への連絡, 園だより
  - 「行事・会議」: 行事の書類, 会議・研修の記録
  - 「園の書式」: その他の書類, plus every visible custom template under its own name (`/make/custom?templateId=…`)
  - 「本部の書類」: hq and admin only
  - 「まよったら」: 「AIに相談（何を書くか相談する）」
- **New route `/make` 「書類をつくる」** in js_home.html.
  - A top row 「よく作る書類」 shows the user's top 4 types over 60 days.
  - Badges: 「下書き 2」, 「前回 11/28」.
  - **Cards a role cannot save are greyed, with the reason:**
    - hq without `hqEdit` sees 「本部の方は、園の書類は見ることだけできます」 on facility cards;
    - an IT-only admin sees 「記録を扱う担当範囲がありません」;
    - staff without a class see 「クラスの書類は、担当クラスがある人が作ります」 on class-view types.
- **Bottom nav (5 tabs):** ホーム / つくる / AIに相談 / さがす / メニュー.
- **Side menu group 「つくる」:** ホーム, 書類をつくる, 保育日誌, ヒヤリハット, AIに相談.
- **Home tile** 「書類をつくる」.
  - It is always injected into the user's tiles, **even when `prefs.home` is customised**: first for staff and leader, within the first 3 for others.
  - In /prefs it shows a disabled checkbox 「いつも出ます」.

### 1.6 Operating model: migration, staging, rollback, capacity, trial freeze [critic 29–33, 45]

- **Maintenance mode** for the migration and for any later schema step.
  - Props `MAINTENANCE = {since, by, step, done, total}`.
  - `api()` refuses write actions with `MAINTENANCE` 「アプリを更新しています（数分）。読むことはできます。書いている内容は、この端末に残ります。」 Reads work.
  - The client keeps the local draft (N2) and shows a banner with progress.
- **Migration** runs from the spreadsheet menu 「v6への更新を始める」, continued by a one-shot trigger every minute.
  - Never inside `boot`, and never holding the global lock for more than 3 s per batch (about 200 rows).
  - Half-migrated rows carry `schemaV<6`. Readers show their stamps by the legacy rule with `final:false` and the note 「更新中のため確認コードはまだありません」.
- **Deploy order** (README) [critic 29]:
  1. Paste the code.
  2. In the editor, run `authorize_()` as the deploying account; this grants the new `script.scriptapp` scope.
  3. Run `selfTest_()`.
  4. Only then update the deployment version.
  5. Start the migration from the menu.

  Until step 2, every web-app call would fail.
- **Staging** [critic 32].
  - Never test against production through the `/dev` URL, which shares Script Properties and the DB.
  - Staging = File → コピーを作成 of the DB spreadsheet. The copy carries the bound script but not Script Properties: set the API key, run setup (a new `INTEGRITY_KEY`), and deploy the copy as its own web app.
  - **`selfTest_()` is P0** (F0 skeleton, one check per stream). It runs on staging and then on production before the deployment version is switched. It covers:
    - HMAC and SHA-256 against known vectors, including Japanese, full-width, emoji and `=`-prefixed strings after a Db round trip;
    - Drive: create a temp file, add a permission with and without expiry (records which was accepted), list, remove, trash;
    - the MailApp remaining quota;
    - create and delete a dummy trigger;
    - LockService acquire time;
    - TextFinder on `slotKey`.

    Results go to the op log and the settings card 「動作の点検（最後の結果）」. Two-browser lock contention is a manual README step.
- **Rollback** [critic 31].
  - `approveFlow` is kept, not deleted.
  - `Setup.unmigrateV6()` (menu, maintenance mode):
    - maps `recheck` → `submitted`;
    - writes `approveFlow` from `approveRoute.*`: `director` if every type is `director`, otherwise `any`;
    - leaves the v6 columns, which v5 ignores.
  - The README states what v5 then shows: stamps by the old rule, and no class scope.
  - Rehearse it on a staging copy before every production migration.
- **Capacity** [critic 33, 48].
  - One script lock serialises every write from every 園, and v6 adds history, snapshot, notice, share and aiLog writes.
  - Budgets, measured in the mock with `g.state.io` and in production with logged lock waits:
    - lock hold per save ≤1.5 s;
    - no full-sheet read inside the lock;
    - list / counts / review: ≤1 full read of 記録 and 0 reads of history, with 20k records and 60k history rows seeded.
  - Supported scale: the 1園 trial comfortably. Going beyond 3 園 requires P1-23 (separate log spreadsheet, counts cache) and the yearly archive (P2).
  - GAS allows about 30 simultaneous executions for the deploying user. Long AI calls count against that, so the self-test logs the concurrency seen at nap time.
- **Trial freeze** [critic 45].
  - The P0 version is frozen for the 1園・1クラス trial.
  - P1 is built after P0 but released only at trial checkpoints (proposed: end of weeks 2 and 4). Each release has a staging rehearsal (`migrate` + `selfTest_` + `unmigrate`).
- **Trial measures and feedback** [critic 49]:
  - an in-app 「こまったこと・ほしいこと」 button (N6) writes to the 意見 sheet;
  - `dash.trial` (V8) gives 本部 the go-live evidence: create→submit and submit→approve times, returns, 要確認 resolved, 確認中 counts, AI use per feature, feedback count.
- **No double work** [critic 50].
  - Paper stays official, so diary and weekly must print onto the trial 園's existing forms. The calibration lite (H6) is P0, and is checked on the real forms before the trial starts.

### 1.7 Conflicts and choices resolved

| # | Topic | Options in the proposals or critique | Decision | Why |
|---|---|---|---|---|
| 1 | Approval fingerprint | SHA-256 (LDR-02, S2) vs HMAC (SEC-02) | **HMAC over content + approval entries + reopen reason + planSeal**; title and date excluded | Detects edits to content and to approver names or comments; avoids false alarms from legitimate title and date rewrites. |
| 2 | Approver edits an approved record | draft (S2) vs `recheck` (LDR-03) | **`recheck` via `records.reopen` mode 「自分で直す」**, or `returned` via 「作成した人に直してもらう」 | Stays in the approvers' queue; the approver can hand it back. |
| 3 | Staff edit a submitted record | draft vs stays submitted vs prompt | **Stays submitted, version+1**; draft only if the gate fails | Stamps are version-bound and a stale approve gets `CHANGED`. |
| 4 | Two-stage plans | P0 vs P1 | **P0**, with review-stage change columns | A strict gate plus version binding would otherwise wipe the plan stamp mid-week. |
| 5 | Naming | `stage` vs `phase` | **`stage`** (`plan`/`review`), flag `stage:'review'` | One vocabulary; UI says 計画/振り返り. |
| 6 | Error codes | NOT_READY / NEEDS_CHECK; CHANGED / CONFLICT; STATUS_CHANGED | **NEEDS_CHECK, CHANGED, REOPEN_REQUIRED** | `CONFLICT` already exists for 別保存. |
| 7 | How to leave `approved` | `reopen:true` on save (LDR, SEC) vs explicit action | **`records.reopen {reason, mode}`** | Gives the reason a single place to live; saves stay simple. |
| 8 | Who may reopen | anyone who can edit vs approver | **Setting `reopenBy` per type; approver-only for incident, notice, newsletter** | A 訂正 of a safety or parent document needs a responsible person. |
| 9 | Visibility setting | `viewScope` (HQ) vs `staffView` (SEC) | **`staffView`**; per-type overrides P2 | Simple to explain. |
| 10 | Default `staffView` | class vs facility until memos exist | **class**, because handover memos ship in P0 | Confidentiality without breaking 延長保育. |
| 11 | Hidden record error | FORBIDDEN vs NOT_FOUND | **NOT_FOUND** for id-based record access only | No id probing. |
| 12 | Admin record and audit scope | blank = all vs blank = none | **blank = none** for record and audit scope; migration sets `*` | Supports an IT-only admin; closes the audit bypass. |
| 13 | Auditor flag | any role (today) vs restricted | **director (own), hq, admin only** | aiLog and consult hold content from every class. |
| 14 | hq authoring | `hqEdit` only | **`hqEdit` for facility records + an `ALL` 本部 place for hq records** | 園長会・法人研修・法人のお知らせ need a home. |
| 15 | Approver absence | P2 (LDR-20) vs P0 | **P0 delegation** | Route `director` would block incidents and notices for days. |
| 16 | Share expiry | 30 (HQ) vs 7 (SEC) | **open 7 / doc 30 / temp 14 / audit 30**, ledger-enforced | Re-grant on open is invisible. |
| 17 | Nightly modules | Jobs / Maintenance / notifyTick | **One `Jobs.gs`** | One trigger owner, one scope, one status card. |
| 18 | Notify location | Export.gs vs `Notify.gs` | **`Notify.gs`** (moved in F0) | Removes a hotspot. |
| 19 | Mail content | comment vs labels | **Labels plus link**; comment behind `notifyIncludeComment` | Mail cannot be recalled. |
| 20 | Parent documents before approval | no copy (LDR-15) vs confirm (S18) | **P1 confirm with logged bypass**; watermark always (P0) | Urgent 感染症 notices. |
| 21 | Duplicate originals | client modal vs server 別保存 | **Both**; staff may create only for their classes | Modal for the common case, server for races. |
| 22 | Extract mode name | `ocr` vs `drive` | **`drive`**; missing mode = `drive` | Safe for old clients. |
| 23 | Masking scope | whole prompt vs user parts | **Everything except `Ai.trusted` segments, plus the name stoplist** | Safe by default without mangling labels. |
| 24 | Trial vs official labelling | P0 (HQ-01) | **P1-14** | Paper stays official during the trial. |
| 25 | Where code lives | shared Records.gs and js_editor.html | **Split files in F0** (7.2) | Parallel streams without function-level merges. |
| 26 | Migration execution | boot / 60 s slices | **Menu plus one-shot triggers, ≤3 s lock batches, maintenance mode** | Users never wait for `BUSY`. |

### 1.8 Prioritised backlog

**P0 (this round; frozen for the trial):**

| ID | Title | Sources | Stream |
|---|---|---|---|
| A1 | State machine, `Records.mutate`, version-bound approve and return, `recheck`, withdraw and delete rules (incl. duplicate cleanup) | LDR-02/03/07/08, SEC-01, HD-03 | A |
| A2 | Separation of duties; routes per type and per custom template; step rules; titles; fallback chain; coverage at setup; `noApprover`; delegation during absence | LDR-01/07/20, SEC-01 | A |
| A3 | Gate (wide marker detection and normalisation, AI checks, required fields), 「確認中」 escape, incident first report | S1, LDR-04, SEC-01, LDR-12(part) | A |
| A4 | Two stages with review-stage change columns | S2, LDR-13 | A |
| A5 | Seal over content and approval entries, snapshot `rowSeal`, history chain, torn-write classification and repair, `sealState` | SEC-02, LDR-02 | A |
| A6 | One stamp source; internal vs parent outputs; watermark; render final records with the snapshot template; 「確認した版を印刷」 | LDR-05/18, SEC-02, HD-01(f) | A |
| A7 | Locked approved records; `records.reopen` with reason and `reopenBy`; recheck diff; approver-edit notice (`editedUnseen`) | LDR-06, SEC-01 | A |
| A8 | `Notify.gs` minimum | LDR-09, S11(6), HD-12 | A |
| A9 | Approval migration (self-approval rule) and `unmigrate` mapping | S2(9), SEC-01 | A |
| A10 | /review throughput lite: preview rows, 「次の書類へ」 | LDR-10(part) | A |
| V1 | `Access` rule: create rule, past classes, promotion, auditor limits, NOT_FOUND, every read path | S5, HQ-03, SEC-07/10 | B |
| V2 | 今日の引き継ぎ: previous 保育日 (`openDays`, `closedDates`, `U.jpHolidays`), handover memos | S5, S9(part), HQ-10(part) | B (server), D (UI) |
| V3 | hq/admin scope, `hqEdit`, 本部 records, titles, shared accounts, future `leftAt` | HQ-03, critic 21–23 | B |
| V4 | Share ledger: grant / revoke / revalidate outside the lock, expiry fallback, no re-sharing, `shareNoCopy` | HQ-02, SEC-08 | B |
| V5 | `Jobs.nightly_`, inventory incl. folders with dry run, owner check, 「ドライブの共有」 screen | SEC-09, HQ-17(part), HQ-04(checks) | B |
| V6 | 異動・停止・退職・再開 dialog with revocation and mask continuity | HQ-05(part), SEC-08 | B |
| V7 | `access.preview` 「この人に見える範囲」 | SEC-11, HQ-04(part) | B |
| V8 | Trial measures (`dash.trial`), feedback store (`feedback.*`) | critic 49 | B (server), D (button) |
| I1 | `Ai.chat` `send` declaration; single mask; trusted segments; name stoplist; wider mask; mask-off label; server log facility | SEC-03, HQ-05/06, SEC-13(part) | C |
| I2 | Materials: 「保存する」 vs 「AIで要約して保存」; old-client safe | S4, HQ-06, SEC-04 | C |
| I3 | Photo, PDF, audio and roster choices plus server consent; `Img.normalize`; AI settings group; policy text | S4, SEC-05, HQ-06 | C |
| I4 | aiLog records what left (via `Logs.fit`) | SEC-06, HQ-06 | C |
| I5 | Voice: probe, input-method sheet, keyboard-mic fallback, wake lock, Android dedupe, notice | HD-07, S13 | C |
| I6 | AI typed values parsed per field format; fixed rows placed by label | HD-02 | C |
| N1 | Hub, `DOC_GROUPS`, 5-tab nav, greyed cards, injected home tile | S3 | D |
| N2 | Local drafts (best-effort; shared-device rules); network and login recovery; lockout when stopped | S6, HD-06(3), SEC-10d | D |
| N3 | `records.find` modal before a duplicate | S17 | D |
| N4 | Screens left open: clock offset, day change, new-version banner | HD-06 | D |
| N5 | Client timeouts and the retry policy | critic 40 | D |
| N6 | Feedback button; `/help` and one-page guides for staff and 園長・主任 | critic 49, 51 | D (+ C text) |
| H1 | Fixes for the 9 types; 記入者 for shared accounts | HD-01 | E |
| H2 | Idempotent saves (`saveId`, `clientKey`); `slotKey`; `insertNew` under the lock; `sameDay`; `COPY` | HD-04 | E |
| H3 | Size check before any write; history shrink budget | HD-05(part) | E |
| H4 | Harness: mocks, fixtures, fake AI, seed users | HD-08 and others | F0 |
| H5 | Test matrices and README checklists | S7, HQ-09, SEC-10/11, HD-01 | all |
| H6 | Printing on today's forms, lite: ruler test page, scale and offset per template, toolbar hint | HD-10(part), critic 50 | E |
| F0 | File splits, cross-stream signatures, maintenance framework, `selfTest_` skeleton, version tool, `Records.mutate` | critic 41–44 | F0 |

**P1 (built after P0 merges; released only at trial checkpoints, in this order; unfinished items move on without blocking):**

| ID | Title | Sources |
|---|---|---|
| P1-01 | Full sequential review: sticky bar, 「あとで」, 「園の確認待ち（全体）」 tab | LDR-10 |
| P1-02 | 赤ペン field notes (直してほしい / はなまる), 「直すところ」 chips, `fixed` detection, resubmit comment | S11, LDR-11 |
| P1-03 | Morning board (class × day) and HQ status board with `DUE_RULES` | LDR-14, HQ-10 |
| P1-04 | 「やること」 due list on home | S8 |
| P1-05 | Phone editor: jump chips, nav hidden while typing, selects as chips, collapsed references | S14 |
| P1-06 | ヒヤリハット: 「まず残す」 quick capture, serious-injury checklist, 再発防止策 follow-up, incident register with 自治体 report dates | S10, LDR-12, HQ-11 |
| P1-08 | Audit readiness (`dash.readiness`), `records.verify`, `export.approved` | LDR-17, HQ-12 |
| P1-09 | Per-facility route overrides and UI | LDR-16 |
| P1-10 | Parent documents: confirm before copy or print, bypass logged | S18, LDR-15(part) |
| P1-11 | ひとことメモ as AI references (general memos; handover memos are P0) | S9 |
| P1-12 | Start from last plan; last year's same month as reference | S12 |
| P1-13 | 「見える範囲の一覧」 (`access.matrix`, 棚卸し record) | HQ-04, SEC-11 |
| P1-14 | Trial and official mode per facility and class; `/golive` checklist | HQ-01 |
| P1-15 | Draft handover on transitions; closed facilities kept read-only; `HAS_RECORDS` | HQ-05(rest), HQ-08 |
| P1-16 | 個別の指導計画 (0〜2歳) | S15 |
| P1-17 | AI policy acknowledgement per version | HQ-07 |
| P1-18 | `ai.preview` (the stoplist is already P0) | SEC-13 |
| P1-19 | Camera button, several photos, HEIC check; file limits | HD-09, HD-16 |
| P1-20 | Printer profiles, per-type print options, default boxes, A4 shrink, phone print warning | HD-10, HD-11 |
| P1-21 | Notification outbox: `hourly_`, bell, reminders, daily summary, preferences | HD-12, LDR-19 |
| P1-22 | Export jobs, presets, background auto-PDF, daily file counter | HD-13 |
| P1-23 | Data growth: log spreadsheet, counts cache, `data.size`, chunked bodies, class/facility name snapshots | HD-14, HD-05, HQ-15/16(part) |
| P1-24 | 「この端末で使えるか確かめる」 (/check) device page | HD-15 |
| P1-25 | Nightly backup; mail to admins on privileged changes | HQ-17, HQ-18 |
| P1-26 | `office` role (事務員) | critic 23 |
| P1-27 | Per-class approvers (乳児主任・幼児主任 `approveClassIds`) | critic 8 |

---

## 2. Data model changes

`Db.header` auto-adds missing columns at the right edge, so adding columns to `TABLES` is enough. All tables and columns are added in F0, in the per-stream blocks of Config.gs. Headers are in Japanese as in the existing sheets.

### 2.1 記録 (`records`): small columns only (P0) [critic 34]

The 記録 sheet is read whole on every list, counts and review call, so it gets only short values.

| key | 見出し | type | meaning |
|---|---|---|---|
| `cycle` | 提出の回数 | num | +1 on each submit |
| `stage` | 段階 | text | `plan` / `review` / `''` |
| `approvedVersion` | 確認した版 | num | kept on reopen |
| `approvedAt` | 確認日時 | text | |
| `approvedBy` | 確認した人 | text | names, e.g. 「主任 美香・園長 花子」 |
| `sealState` | 封印の状態 | text | `ok` / `changed` / `torn` / `''` |
| `slotKey` | 書類の枠 | text | `docType|classId|dateKey` for diary, weekly, monthly originals; `''` for copies and other types (TextFinder index) |
| `reopened` | 開き直し | text | `draft` / `recheck` / `returned` / `''` |
| `openChecks` | 確かめること（残り） | num | for list badges |
| `editedUnseen` | 直されたことを未確認 | bool | set when an approver edited and approved; cleared on the creator's next get (a write only when true) [critic 36] |
| `escalatedAt` | 第一報の日時 | text | incident first report sent |
| `writerName` | 記入者 | text | required for shared accounts |
| `deleteReason` | 削除の理由 | text | |
| `lastSaveId` / `lastSaveBy` | 最後の保存ID / 保存した人 | text | idempotent saves |
| `clientKey` | 作成の識別子 | text | one per /make screen |
| `schemaV` | データの版 | num | 6 after migration |

The `approvals` entry shape (existing json column, append-only):
`{type:'approve'|'return'|'reopen'|'resubmit', role, roleLabel, title, name, email, at, comment, version, cycle, stage, step:'leader'|'director'|'check', proxy:''|'hq'|'delegate', delegateOf, edited, legacy, pendingAtApproval, reason, mode, fromVersion, notes?}`.
- `notes` and `resubmit` are P1.
- Waived steps are computed, never stored.
- Emails stay server-side.

### 2.2 記録の内容 (`bodies`): heavy columns (P0)

| key | 見出し | type |
|---|---|---|
| `bodyVersion` | 内容の版 | num |
| `contentHash` | 内容の指紋 | text |
| `bodySaveId` | 保存ID | text |
| `approvedSeal` | 確認の封印 | text |
| `planSeal` | 計画の確認 | json `{version, cycle, seal, at, byNames}` |
| `checks` | 確かめること | json `[{id, text, field, source:'ai'|'user'|'pending', reason, at, done, doneBy, doneName, doneAt}]` |
| `cycleEditors` | 今回直した人 | json (emails; server only) |
| `files` | 前に保管したファイル | json `[{kind, fileId, url, version, final, at, by}]` |

P1: `contentMore` (chunked bodies).

### 2.3 New sheets

| table key | sheet | part | columns |
|---|---|---|---|
| `approvedVersions` | 確認した版 | year | `id, recordId, facilityId, docType, stage, version, cycle, seal, keyId, at, approvers(json, no emails), meta(json: title, date, classId, className, templateId, createdByName, writerName, reopenReason), content(json), template(json or '' when above Db.CELL_LIMIT, logged), rowSeal` |
| `shares` | ドライブの共有 | none | `id, fileId, fileName, kind(open|doc|archive|temp|audit|legacy|folder), recordId, facilityId, email, role, permissionId, grantedAt, grantedBy, reason, expiresAt, driveExpiry(bool), lastUsedAt, state(active|revoking|revoked|expired|gone|error|reported|kept), revokedAt, revokedBy, revokeReason, error` |
| `notices` | 通知 | month | `id, at, kind, facilityId, recordId, to, channel, subject, dedupeKey, status(sent|failed|skipped_quota|skipped_off), error` (P1 adds `body, tries, readAt`) |
| `memos` | メモ | month | `id, facilityId, classId, date, at, email, name, text, kind('handover' in P0), deleted` |
| `feedback` | 意見 | none | `id, at, email, name, facilityId, role, route, device, text, state(new|seen|done), note` |
| P1: `jobs`, `deviceChecks` | 書き出しの予約, 端末の確かめ | | as in the lens notes |

History (変更履歴_YYYY) gains `prevHash` and `hash`, used by status entries only.

### 2.4 Changes to existing sheets

- **職員 (`users`)**, P0:
  - `approveScope` 「確認できる園（本部・管理者が代理で確認するとき。園ID / ALL / *）」 (admin-only edit);
  - `title` 「役職の呼び名（印に出ます）」;
  - `shared` 「共有アカウント（クラスのiPadなど）」;
  - `away` json `[{to, from, until, reason, at, by}]`;
  - `pastClasses` json `[{classId, until}]`;
  - `pastFacilityIds`, `movedAt`;
  - `leftAt` (may be in the future).
  - `classIds` accepts `*`. `auditor` is restricted (1.2).
  - P1: `lastSeenAt`, `policyAckAt`, `policyAckVersion`.
- **クラス (`classes`)**, P0: `promotesTo` 「進級先のクラス」 (ids).
- **園 (`facilities`)**, P0: `openDays` (default 「月火水木金」). P1: `mode`, `liveFrom`, `trialClassIds`, `goliveChecks`, `closedAt`, `approveRoutes`.
- **書式 (`templates`)**, P0:
  - `route` (custom only; blank = corp default);
  - `print.scale` (0.95–1.05, alongside the existing offsets);
  - `view` (custom only).
- **AI利用記録 (`aiLog`)**, P0: `sent`, `sentHash`, `sentChars`, `files`, `consent`, `maskOn`, `refs`, `facilityIds`.
- **資料 (`materials`)**, P0: `summaryBy`.
- **変更履歴**, P0, content only: status entries store `{status, version, cycle, approval:{type, roleLabel, title, name, at, comment, step, edited, code, reason}}` with no emails, plus `prevHash` and `hash`. Delete entries store `deleteReason`.

### 2.5 DOC_TYPES and field flags (F0)

- All types: `view`, `audience` (`'parents'` for notice and newsletter).
- weekly, monthly and event: `stages:['plan','review']`.
  - `stage:'review'` on weekly.reflection, monthly.reflection and event.review.
  - New weekly `days` column `{key:'actual', label:'実際・変更', stage:'review'}`.
  - New event field `{key:'changes', label:'当日の変更', stage:'review'}`.
- diary.contact: `handover:true`.
- incident: add `{key:'reporter', label:'記入者', type:'text'}`.
- custom: add `{key:'subject', label:'件名', type:'text', required:true}` (not locked).
- `Templates.ensureLocked` copies `stage`, `handover`, `view` and new standard columns onto saved templates on read. The template editor gains 「振り返りで書く項目」.

### 2.6 Settings (`SETTING_DEFS`)

| key | label (shown in 設定) | default |
|---|---|---|
| `staffView` | 保育者が見られる記録の範囲（class＝担当クラスの書類と園全体の書類 / facility＝園のすべての記録） | `class` |
| `hqEdit` | 本部・経営の人が園の記録を直せる | `FALSE` |
| `approveRoute.<docType>` | 確認の流れ：<label>（any / director / both） | preset (1.1) |
| `directorDocCheck` | 園長が作った書類を確認する人（leader＝主任 / hq＝本部の担当者） | `leader` |
| `approverEdit` | 確認する人が内容を直したとき（notice / strict） | `notice` |
| `reopenBy.<docType>` | 確認済みの書類を直せる人（creator＝作った人も / approver＝確認する人だけ） | approver: incident, notice, newsletter; creator: the rest |
| `notifyReturn` / `notifyEdited` | 差し戻したら／確認する人が直したら、作成した人に知らせる | `TRUE` |
| `notifyIncludeComment` | メールにコメントの文章も入れる（名前が入ることがあります） | `FALSE` |
| `aiFiles` | 写真・PDFの読み取り（ask / drive） | `ask` |
| `aiSummary` / `aiRoster` | 資料をAIで要約できる／名簿をAIで読み取れる | `TRUE` |
| `useAudioAI` (relabelled) | 録音をAIで文字にする（音声はそのままAIの会社に送られます） | `TRUE` |
| `shareDays` / `docShareDays` / `auditExportDays` | ドライブのファイルを開けるようにしておく日数 | 7 / 30 / 30 |
| `shareNoCopy` | 保管したPDFを、見る人がコピー・ダウンロードできないようにする | `FALSE` |
| `keepShares` | 残す共有（メールアドレス） | `''` |
| `localDrafts` | 書きかけをこの端末に一時保存する | `TRUE` |
| `closedDates` | 休園日（1行に1日） | `''` |
| `memoKeepDays` | 引き継ぎメモを残す日数 | `60` |
| `approveFlow` | kept for rollback; unused after migration | — |

P1: `parentDocsNeedApproval`, `policyAckRequired`, `aiPolicyVersion`, `followUpDays`, `notifySerious`, `seriousDue1Days`, `seriousDue2Days`, `dailyDigest`, `retentionYears`.

### 2.7 Script Properties and migration

- **Script Properties** (never sent to clients, logged or exported):
  - `INTEGRITY_KEY` `{id, key}` and `INTEGRITY_KEYS` (retired keys);
  - `OWNER_EMAIL`;
  - `MAINTENANCE`, `MIGRATED_V6` (cursor);
  - `SHARE_SCAN`;
  - `JOB_STATUS` `{lastRun, ok, steps, errors, owner}`;
  - `SELFTEST_LAST`.
- **`Setup.migrateV6()`** (F0 orchestrator; maintenance mode; menu plus one-shot trigger; ≤3 s lock batches; idempotent). Steps:
  1. Create `INTEGRITY_KEY` and `OWNER_EMAIL` if missing.
  2. Settings:
     - `approveFlow` → `approveRoute.*` (`director` → every type `director`; otherwise the preset); `approveFlow` is **kept**;
     - `staffView` missing → `class`, plus the banner flag.
  3. Users (`Access.migrate`):
     - admins with a blank `scope` → `*`;
     - `auditor` cleared on leader and staff (op log, banner list);
     - shared accounts are not detected automatically; the checklist asks.
  4. Records (`Approval.migrate`), for `status='approved'`:
     - **if every approve entry of the latest cycle is by `createdBy`, or only by admin-role users → `recheck`**, History 「確認のやり直しが必要（自分で確認していたため）」;
     - else if the latest approve entry is at or after `contentAt` → seal as is (`legacy:true`, `approvedVersion=version`, snapshot row);
     - else → `recheck`.

     Two-stage types approved with empty review fields → `stage='plan'` plus `planSeal`. `submitted` → `cycle=1` (old approve entries carry no version and stop counting). `slotKey`, `bodyVersion=version` and `contentHash` are backfilled, and `schemaV=6` is set.
  5. Warning-only protection on 記録, 記録の内容, 確認した版, 変更履歴_*, AI利用記録_* and 操作記録_*.
  6. Clear `MAINTENANCE`. The share inventory is a separate checklist item (V5).
- **`Setup.unmigrateV6()`**: see 1.6.

---

## 3. Server API changes

### 3.1 Error contract

- F0 **extends the existing `AppError(message, code)`** in Util.gs with a third `detail` argument. `api()` returns `{ok:false, error, code, detail}` plus `v: APP_VERSION` on every response.
- js_core `AppErr` keeps `.detail`.

| code | message | detail |
|---|---|---|
| `NEEDS_CHECK` | まだ確かめていないところがあります。 | `{items:[{kind:'marker'|'check'|'required'|'pending', key, label, text}]}` (`pending` only on approve without `ackPending`) |
| `SELF_APPROVE` | 自分で作った書類は、自分では確認できません。 | `{candidates:[names]}` |
| `INVALID_STATE` | この書類の状態が変わっています。画面を開き直してください。 | `{status}` |
| `STALE_CLIENT` | 画面が古いままです。開き直してください。 | |
| `CHANGED` | 確認しているあいだに内容が直されました。もう一度開いて、新しい内容を確かめてから確認してください。 | `{version, byName, at}` |
| `REOPEN_REQUIRED` | 確認済みの書類です。直すときは「直す（確認をやり直す）」を押してください。 | `{approvedByName, approvedAt, reopenBy}` |
| `REASON_REQUIRED` | 理由を4文字以上で書いてください。 | |
| `EDITED_BY_APPROVER` | あなたが直した内容は、ほかの確認者の確認が必要です。 | |
| `COPY` | 別保存のままでは提出できません。『見くらべる』から元の記録に反映してください。 | `{originalId}` |
| `CLASS_NOT_MINE` | 担当していないクラスの書類は作れません。クラスを選び直してください。 | |
| `NEEDS_CONSENT` | AIに送ってよいか、確かめてから進めてください。 | `{kind}` |
| `FILE_AI_OFF` / `ROSTER_AI_OFF` / `AUDIO_OFF` | …法人の設定で止められています。 | |
| `AI_SEND_UNDECLARED` | (developer error) | |
| `TOO_LONG` (changed) | 内容が長すぎて保存できません（書類全体で約4万5千字まで）。いちばん長い項目：『…』（…字）。 | `{field, chars}` |
| `NOT_FOUND` (widened) | この記録は見つからないか、見る権限がありません。 | |
| `MAINTENANCE` | アプリを更新しています（数分）。読むことはできます。書いている内容は、この端末に残ります。 | `{done, total}` |
| `OLD_CLIENT` | 新しい版になりました。保存してから『開き直す』を押してください。 | |

P1: `CLOSED`, `POLICY_ACK`, `HAS_RECORDS`. P2: `ARCHIVED`.

### 3.2 Changed actions (P0)

| action | new inputs | new outputs | permission rule |
|---|---|---|---|
| `records.save` | `checksAdd?`, `saveId`, `prevSaveId?`, `clientKey?`, `writerName?`, `submit?` | `submitBlocked?`, `staleApprovals?`, `duplicateOf?`, `adjusted?`, `noApprover?`, `record.stamps` | `Access.canEdit`; creating needs own class (`CLASS_NOT_MINE`); approved → `REOPEN_REQUIRED`; hq needs `hqEdit` (except `ALL`); shared accounts need `writerName` |
| `records.status` | `version` (approve, return), `comment`, `ackPending?` | `{record, already?, noApprover?}` | transition table; `Approval.canApprove` |
| `records.get` | — | `stamps`, `route:{steps:[{step, label, state:'done'|'waiting'|'waived', names}]}`, `checks`, `readiness`, `pending` (確認中 items), `locked`, `canApprove`, `approveBlock:'own'|'done'|'not-eligible'|'edited'|'shared'|''`, `canReopen`, `reopenModes`, `sinceApproved?`, `integrity:'ok'|'changed-outside'|'repaired'`, `stage`, `stageStatus`, `lastReturn`, `timeline` (names only), `previous`, `templatePinned`, `editedByApprover?` | `Access.assertView`; clears `editedUnseen` only when true |
| `records.list`, `records.review` | `status:'recheck'` filter | items: `stamps:{final, code}` from stored fields, `recheck`, `waitDays`, `stepLabel`, `preview`, `openChecks`, `pendingCount` (review) | `Access.filter`; review uses `Approval.canApprove` |
| `records.delete` | `reason?` | — | 1.1 table |
| `records.applyCopy`, `history.restore` | — | — | approved → `REOPEN_REQUIRED` |
| `home.counts` | — | `review`, `edited`, `handover`, `mine`, `today`, `nowMs` | composed from `RecordRead.countsBase` + `RecordLife.countsApproval` + `RecordFind.mineCounts` |
| `materials.save` | `aiSummary?` | `summaryNote?` | AI only when `aiSummary===true` |
| `ai.extract` | `mode` (default `drive`), `consent?` | `method`, `weak?`, `pages?` | `ai` needs consent and `aiFiles==='ask'` |
| `ai.transcribe` / `master.ai` | `consent:true` | — | `useAudioAI` / `aiRoster` |
| `ai.draft` | — | `missing` incl. typed-field failures; `rawTyped`; markers normalised | references outside view dropped and counted |
| `master.user` | `classIds:'*'`, `approveScope` (admin), `title`, `shared`, `away`, `leftAt` | `coverageWarnings` | classIds validated per facility; auditor restricted; shared ⇒ staff; status changes only via `master.transition` |
| `master.class` | `promotesTo` | — | director (own) / admin |
| `Print.page` (`doGet print`) | `version?`, `mode:'archive'` (園の控え) | — | `Access.assertView`; `pageshow` reload |
| `export.record` | `version?` | file names `_確認前` when not final | `Access` |
| `export.open` | — | — | re-checks `canView`, re-grants |
| `settings.get` / `save` | new keys | `checklist` adds: 確認する人がいない園・書類, 毎晩の自動処理, データのスプレッドシートの共有, 今までの共有を調べた, 1人1アカウント（共有アカウント n件）, 更新の準備（v6）, 動作の点検 | admin |

### 3.3 New actions (P0)

| action | input | output | permission |
|---|---|---|---|
| `records.reopen` | `{id, reason, mode:'creator'|'self'|'return'}` | `{record}` | `reopenBy`; reason ≥4 characters; under lock; History 「確認済みを開き直す」 |
| `records.check` | `{id, checkId, action:'done'|'pending', reason?}` | `{checks, readiness}` | `canEdit`; no version bump |
| `records.alert` | `{id}` | `{sent}` | creator or editor of an incident; once per level change |
| `records.version` | `{id, version}` | `{content, template, approvers, at, code, integrity}` | `Access.assertView`; verifies `rowSeal` |
| `records.find` | `{docType, classId, date}` | `{match?}` (viewable originals only) | `Access` |
| `handover.list` | `{date?}` | `{prevDay, items:[{classId, className, date, text, by, at, kind:'diary'|'memo', recordId?, memoId?}]}` | active users of the facility; `recordId` only when `canView` |
| `handover.add` / `handover.delete` | `{classId?, text}` / `{memoId}` | — | active users of the facility / author only |
| `master.transition` | `{email, kind:'move'|'stop'|'leave'|'resume', facilityId?, classIds?, leftAt?, note?, dryRun?}` | `{revoked, remaining, preview}` | `saveUser` rules; resume admin only |
| `access.preview` | `{email}` | counts and up to 3 hidden titles | admin; director for own staff; logged |
| `shares.list` / `revoke` / `step` / `scan` | `scan: {dryRun, confirm?}` | rows, counts, `{done, scanned, toRevoke, toKeep, cursor}` | admin |
| `jobs.install` / `uninstall` / `status` | — | `{installed, owner, lastRun, lastErrors}` | admin (menu path checks `OWNER_EMAIL`) |
| `feedback.add` / `feedback.list` | `{text, route, device}` / filters | — | any active user / admin, hq |
| `dash.trial` | `{facilityId, from, to}` | measures (1.6) | hq / admin (scope), director (own) |

Internal entry points: `Jobs.nightly_()`, `Setup.migrateV6()` and `migrateStep_()`, `Setup.unmigrateV6()`, `selfTest_()`, `authorize_()`.

### 3.4 New actions (P1, for reference)

| item | actions |
|---|---|
| P1-01 | `records.reviewQueue` |
| P1-02 | return with `notes` |
| P1-03 | `records.board`, `dash.overview` extended |
| P1-04 | `home.todo` |
| P1-06 | `records.followUp`, `incidents.register`, `incidents.report` |
| P1-08 | `records.verify`, `dash.readiness`, `export.approved` |
| P1-10 | `records.logUse` |
| P1-11 | `memos.*` |
| P1-13 | `access.matrix`, `access.checks`, `access.reviewed` |
| P1-14 | `golive.*` |
| P1-16 | `children.ofClass` |
| P1-17 | `policy.ack` |
| P1-18 | `ai.preview` |
| P1-21 | `notify.*` |
| P1-22 | `export.start` / `step` / `finish` / `cancel` |
| P1-23 | `data.size` |
| P1-24 | `check.save` |

### 3.5 Module contracts (created in F0 with these signatures)

```
Records (facade, Records.gs):  every public function delegates at call time, e.g.
        save: function (p, c) { return RecordLife.save(p, c); }   // never a top-level reference to another file
RecordLife (A):  mutate(id, ctx, fn) [implemented in F0] · save · writeContent · setStatus · reopen · remove · undelete
                 restoreFields · applyCopy · review · decorate(ctx, rec, body) · countsApproval(ctx, rows) · check · alert · version
RecordRead (B):  list · get (assertView → RecordLife.decorate) · suggestRefs · asText(ctx, refs) → {text, dropped} · countsBase · handover
RecordSave (E):  prepare · cleanContent · autoTitle · insertNew(d, ctx, opts) [under lock from F0] · sizeCheck · sameSaver · slotKey · labelOf
RecordFind (D):  find(p, ctx) · mineCounts(ctx, rows)
Approval (A):    route · steps(rec) · candidates · canApprove · eligible(user, rec, step) · readiness · scanMarkers · normalizeMarkers
                 seal · verify · stamps · coverage · snapshot · migrate · unmigrate · selfCheck
Access (B):      canView · assertView [NOT_FOUND in F0] · filter · canEdit · canCreate · typeView · readFacilities · migrate · preview
Shares (B):      grant · revoke · revalidate · revokeForRecord · step · sweep · scan · selfCheck
Notify (A):      submitted · returned · edited · stepDone · firstReport · send(kind, rec, to[], subject, body, dedupeKey)   // never throws
Jobs (B):        install · uninstall · status · nightly_
Ai (C):          chat(messages, {feature, send}) → {text, sent} · transcribe(blob, {send}) · trusted(text)
Mask (C):        build(facilityIds, opts) · stoplist(facilityIds)
Materials (C):   save · list · get · remove (moved out of Master.gs)
SelfTest (F0):   run() calls Approval.selfCheck, Shares.selfCheck, Jobs.selfCheck, Notify.selfCheck, RecordSave.selfCheck at call time
Auth.build (F0): ctx.approveFacilities, ctx.title, ctx.shared, ctx.pastClasses, ctx.away, ctx.readFacilities, ctx.recordScope, ctx.auditFacilities
                 (admin loses can.approve unless approveScope; ctx.can.approve = approveFacilities.length > 0)
```

---

## 4. Screens and flows per role

### 4.1 保育者 (職員)

**Morning and the day.**
- Home shows 「書類をつくる」 first. The bottom nav reads ホーム / つくる / AIに相談 / さがす / メニュー.
- The 「今日の引き継ぎ 3件」 card opens `/handover`.
  - Items read 「うさぎ組（先生 一郎・14:05）」 followed by the text.
  - The board covers today and the previous 保育日; on Monday it says 「前の保育日（12/4 金）からの引き継ぎ」.
  - 「引き継ぎを書く」 opens a sheet with a class select, a big mic and a textarea; 「残す」 shows the toast 「引き継ぎを残しました。」
  - Empty state: 「今日の引き継ぎはまだありません」.
- 「直された書類 1件」 appears when an approver edited and approved the user's record.

**Writing a diary.**
1. `/make/diary` only offers the user's own classes. When today's diary exists, a modal shows 「うさぎ組の 12/01 の日誌は、先生 二郎さんがもう作っています」 with [その日誌を開く] and [別に新しく作る].
2. A newer local draft shows 「この端末に、保存していない書きかけがあります（12/01 13:20）」 with [書きかけを戻す] and [すてる].
3. Input.
   - 「話して入力」 opens 「声で入力する」 (I5).
   - 「写真・ファイル」 opens 「この写真・PDFをどう読みますか」:
     - A 「文字だけ読む（AIに送らない）」, sub-line 「法人のGoogleドライブの中で文字を読み取ります。印刷された文字に向いています。」
     - B 「AIで読む（手書きに強い）」, sub-line 「写真・PDFは、そのままAIの会社（GPT・Gemini）に送られます。名前の置き換えはされません。顔・名前・連絡先が写っていないか確かめてください。」
     - When too little text is read: 「文字をうまく読み取れませんでした。『AIで読む』を選ぶと読めることがあります。」
   - With `maskNames` off, AI buttons carry 「名前の置き換え：オフ」.
4. After 「AIで下書き」:
   - marked fields get an orange ring and the chip 「要確認」;
   - the header chip 「要確認 2か所」 jumps to the next one;
   - the card 「確かめること（3）」 lists:
     - 「『出欠』に「要確認」があります」 [この項目へ];
     - 「AIからの確認：欠席の理由」 [確かめた];
   - a typed value the AI returned in an unusable form shows 「AIの読み取り：10時半ごろ」.
5. 「下書き保存」 always works.
   - On a network failure: 「保存できませんでした（電波が弱いようです）。書いた内容はこの端末に残っています。電波のよい場所で、もう一度『保存』を押してください。」 [もう一度保存する].
   - On a timeout: 「保存できたか確かめています…」.
   - The action bar keeps 「保存しました 13:24」.
6. 「提出する」 with open items shows the sheet 「提出の前に、ここだけ確かめてください」. Rows:
   - 「『子どもの姿』に「要確認」が残っています。確かめて、文を直してください。」 [この項目へ] [いまは分からない]
   - 「『出欠』がまだ書かれていません。なければ「なし」と書けます。」 [この項目へ]
   - 「AIからの確認：欠席の理由」 [確かめた]

   「いまは分からない」 asks 「分からない理由（例：受診結果待ち）」 and turns the mark into 「（確認中：受診結果待ち）」. The sheet has only 「閉じる」, with no bypass.

   Success: 「提出しました。確認する人：主任 美香さん・園長 花子さん」. With nobody to approve: 「この書類を確認できる人がまだ登録されていません。管理者に知らせました。」
7. Fixing a typo while it is being checked: 「提出中の書類を直しました。確認する人は、直したあとの内容を確認します。」
8. Returned record: 「主任 美香さんから差し戻されました（12/01 15:10）」 plus the reason. Mail subject: 「【ほいくAI】差し戻されました：うさぎ組 12/01 の保育日誌」.
9. Approved record. The fields are read-only, with 「確認済みの書類です（12/03 園長 花子さん）。内容は固定されています。」
   - Where the user may reopen: 「直す（確認をやり直す）」 → 「確認済みの書類を直しますか？」 / 「直すと確認印が外れて「下書き」に戻ります。直したら、もう一度「提出する」を押してください。前に確認された内容は「確認した版」として残ります。」, a required field 「直す理由」 (≥4 characters), and [直す] [やめる].
   - Where `reopenBy=approver`: 「この書類を直すには、園長・主任に『直す』を押してもらってください。」
   - The more menu offers 「確認した版を印刷（版3）」.
10. Someone approves while the user is editing. Their save shows 「開いているあいだに 園長 花子さんが確認しました。直すと確認印が外れ、もう一度確認が必要になります。」 with the reason field and [直す] [やめる] (the text is kept either way).
11. **Shared iPad accounts** see a required select 「記入者（だれが書きましたか）」 and the menu item 「この端末の書きかけを消す」.
12. `/records` shows 「担当クラスの書類と、園全体の書類が出ます」.
13. A link to a record outside view: 「この記録は見つからないか、見る権限がありません。」

**ヒヤリハット (P0 parts).**
- Saving a draft with けがの程度 受診が必要なけが shows 「園長・主任にメールで第一報を送りました。口頭でもすぐ伝えてください。」
- Any draft has 「園長・主任に知らせる（第一報）」.
- 「（確認中：受診結果待ち）」 lets the report be submitted honestly while the result is unknown.

**Weekly plan.**
- Monday: write and submit the plan.
- After approval:
  - chips 「計画：確認済み」 and 「振り返り：下書き」;
  - plan fields are read-only, with 「計画を直す」 (the reopen flow);
  - the day table's 「実際・変更」 column stays editable, with the hint 「雨や体調で変えたことは、ここに書けば計画の確認印はそのままです」;
  - the card 「週の終わりに：評価・反省を書いて『振り返りを提出する』」.
- Print shows two stamp rows, 「計画の確認」 and 「振り返りの確認」, and the band 「振り返り：確認前」 while the review stage is not final.

**Recording and voice.**
- First use per device: 「録音した声は、そのままAIの会社に送って文字にします（名前の置き換えはされません）。」 [わかりました] [やめる].
- Live speech: 「『この画面で話す』は、ブラウザの会社（Google・Apple）の音声認識を使います。」
- 「あと1分」 is shown from 9:00. When the screen turns off: 「画面が消えたので、そこまでを文字にしました」.

**Long-open tablet.**
- 「日付が変わりました。今日（12/2）の日誌にしますか？」 [今日にする] [このまま]
- Login expiry: 「ログインが切れました。いまの内容はこの端末に一時保存しました。『開き直す』を押すと続きから書けます。」
- New deploy: 「新しい版になりました。保存してから『開き直す』を押してください。」
- Maintenance: 「アプリを更新しています（数分）…」, with progress.

**Materials.**
- Buttons 「保存する」 and 「AIで要約して保存」, with the note 「本文をAIの会社に送って要約を作ります（登録した名前は記号に置き換えます）。」
- Field 「要約（一覧に出る短い説明）」, placeholder 「空欄なら、本文のはじめを使います」.
- After an AI summary, a body edit asks 「本文を変えました。要約も直しますか？」 [要約はそのまま] [AIで要約し直す].

**Help and feedback.**
- 「こまったこと・ほしいこと」 in the menu and at the foot of each screen.
  - Modal with a textarea and the checkbox 「この画面の場所を一緒に送る（書いた内容は送りません）」.
  - Toast 「ありがとうございます。本部に届きました。」
- `/help` and the printable 「保育者のための1枚ガイド」 (N6).

**Stopped while open.** Any `STOPPED` response:
- empties the view and closes modals;
- clears caches;
- removes this user's `hoiku-draft:*` keys;
- shows the stopped screen.

### 4.2 園長・主任

**`/review` 「確認・承認」.**
- Intro: 「提出された書類のうち、あなたが確認する書類です。確認印は1件ずつ、内容を開いて押します。押した内容（版）が記録に残ります。」
- Order: serious incidents, then recheck, then oldest.
- Rows show:
  - 「2日前に提出」;
  - a 「再確認待ち」 chip;
  - a step label 「主任の確認は済み・園長の確認待ち」;
  - a two-line preview;
  - badges 「要確認 0」 「確認中 1」.
- The user's own records never appear, and the home count uses the same rule.
- After approving inside the flow: 「次の書類へ（のこり4件）」 opens the next record; the last one shows 「ぜんぶ見終わりました」.

**Record view.**
- Route strip: 「提出 12/02 → 主任 美香 ✓ 12/02 → 園長（まだ）」.
- Approve panel, only when `canApprove`:
  - comment box;
  - 「この内容で確認しました」;
  - 「差し戻す」 (needs 「差し戻す理由を書いてください。」).
- If 確認中 items exist, the panel lists 「確認中のまま提出された項目：出欠（受診結果待ち）」 and the checkbox 「確認中の項目があることを確かめました」, which is required to approve (`ackPending`).
- Creator viewing their own record: 「自分で作った書類は、自分では確認できません。確認する人：主任 美香さん・園長 花子さん」.
- Shared account: 「共有アカウントでは確認できません」.
- Recheck: the card 「前に確認した版（版3）から変わったところ（2か所）」, with 「訂正の理由：…」 and 「前の版をぜんぶ見る」.
- `CHANGED` → toast 「内容が直されました」, then a reload with highlights.

**Reopening an approved record (approver).** The dialog 「確認済みの書類を直します」 has the required 「直す理由」 and two buttons:
- 「自分で直す（再確認待ちにする）」: 「直すと確認印が外れて「再確認待ち」になります。作成した○○さんに、直したところが知らされます。」
- 「作成した人に直してもらう（差し戻す）」

Approving after one's own edit prints 「修正して確認」.

**Absence.** In the user editor or on their own /prefs: 「不在のあいだ確認を任せる」, with 期間（から・まで）, 任せる人 (a select of eligible people), 理由. While active, the home shows 「12/3〜12/5 は 主任 美香さんが園長の確認を代わりにします」.

**Printing.**
- Internal documents: watermark when not final; 園長 / 主任 / 担任 cells per 1.1-2; footer 「版3・確認コード 3F9A-21C7」.
- Letters and newsletters: no stamps or code. 「園の控え（確認印つき）」 for the file copy.
- 「確認した版を印刷」 during a correction.
- Calibration lite for forms (H6).

**Delete.**
- Approved record (director only): 「確認済みの書類です。削除すると、監査のときに説明が必要になります。削除する理由を書いてください。」
- A submitted duplicate (leader or director): 「重なって作られた書類を削除します。理由を書いてください。」

**Staff management.**
- Buttons 「異動する」, 「利用を止める（休職など）」, 「退職する」 (4.3).
- Class editor: 「進級先のクラス」.
- 「この人に見える範囲を見る」 (V7).

**P1 for this role:** the full sequential bar, 赤ペン, the morning board, incident follow-up.

### 4.3 本部・管理者

**`/settings` cards (admin).**
- **「確認の流れ」**:
  - one row per type (custom templates are listed by name, with a link to their own route);
  - 「園長が作った書類を確認する人」;
  - 「確認する人が内容を直したとき」;
  - 「確認済みの書類を直せる人」;
  - 「おすすめに戻す」;
  - the coverage list 「確認する人がいない園・書類」.
- **「見える範囲」**:
  - the `staffView` radio, with 「延長保育やフリーの先生は、職員の画面で『すべてのクラス』を選んでください。前の年度・前のクラスの記録は、担任だった期間の分だけ見られます。」;
  - 「本部・経営の人が園の記録を直せる」.
- **「AIに送るもの」**: `maskNames`, `aiFiles`, `aiSummary`, `useAudioAI`, `aiRoster`, with the policy preview.
- **「ドライブの共有」**:
  - day settings, `shareNoCopy`, `keepShares`;
  - status 「毎晩の自動処理：動いています（最後 12/01 02:12・持ち主 hoiku-admin@…）」;
  - 「毎晩の自動処理を始める」 / 「止める」.
- **「メール」**: the notify keys and the remaining quota.
- **「休園日・保育日」**: `closedDates`, with 「今年の祝日を入れる」 (fills from `U.jpHolidays`), and per-facility 保育日 in /master.
- **「動作の点検（最後の結果）」**: the `selfTest_` result list.
- **Checklist additions** (3.2).

**`/shares` 「ドライブの共有」 (admin).**
- Chips:
  - 「開けるようになっている共有 124件」
  - 「止めた職員に残っている共有 3件」 (red when above 0)
  - 「期限切れを待つ共有 18件」
  - 「フォルダの共有（報告だけ）2件」
  - 「最後の点検 12/01 02:12（外した共有 4件・失敗 0件）」
- Filters: 人 / 園 / 状態. Each row has 「共有を外す」.
- First visit: 「今までの共有を調べる（まだ外しません）」 → the result 「外す予定 37件・残す 2件」 → 「この内容で共有を外す」.
- Note: 「ダウンロードしたファイルや印刷した紙、ドキュメントの『コピーを作成』で作られたファイルは、アプリでは回収できません。」

**User editor (`/master`).**
- Class option 「すべてのクラス（フリー・延長保育・看護師など）」.
- 「役職の呼び名」.
- 「共有アカウント（クラスのiPadなど）」, with the warning 「共有アカウントでは、だれが書いたかを毎回えらびます。確認（承認）はできません。」
- Admin-only 「確認できる園（代理で確認するとき）」.
- 「契約の終わりの日（パート・派遣）」.
- The status buttons, each with a `dryRun` preview:
  - 「異動する」:
    - 「さくら保育園の記録は見られなくなります（担任だった期間の記録は、前のクラスとして残ります）。」
    - 「ドライブで共有しているファイル 4件の共有を外します。」
  - 「利用を止める（休職など）」: 「利用を止めると、この人に共有していたドライブのファイル（4件）も見られなくなります。」
  - 「退職する」: adds 「名前は、過去の記録に残るため、AIに送る前の置き換えに引き続き使います。」
  - 「利用を再開する」: admin only.

  Progress: 「ドライブの共有を外しています（12件中 8件）」. Toast: 「利用を止めました。共有していたファイル 4件の共有を外しました。」
- 「この人に見える範囲を見る」 opens a table 書類の種類 / 見られる範囲 / 件数, plus 「見られない記録の例」.
- Saving auditor on leader or staff is refused: 「利用記録の確認は、園長・本部・管理者だけに任せられます。」

**hq.**
- Without `hqEdit`: hub cards for facility types are greyed with the explanation.
- 「本部の書類」 (会議・研修の記録, 法人全体のお知らせ, 本部の書式) is always available.
- hq with an empty scope: 「担当する園が決まっていません。管理者に担当範囲を設定してもらってください。」

**`/trial` 「試行のようす」 (hq / admin; director for their own facility).**
- Cards: 「書きはじめから提出まで（中央値）」, 「提出から確認まで」, 「差し戻し」, 「確かめた要確認・確認中」, 「AIの使われ方（機能ごと）」, 「職員からの声 12件」.
- The list `/feedback` with state 新しい / 見た / 対応した.

**Admin home after the upgrade.**
- Banners for `staffView` and the auditor changes.
- 「更新の準備（v6）」 until migration and inventory are done.
- The integrity notice 「確認したあとに、アプリの外で内容が変わった書類があります（n件）」 when there are any.

**P1 for this role:** `/access`, `/golive`, `/incidents`, the HQ board, audit readiness, policy acknowledgement.

### 4.4 Shared components (client) and file owners

| Component | File (after F0 split) | Owner |
|---|---|---|
| Review screens: `CheckSheet`, `ChecksCard`, marks, `RouteStrip`, `StampRow`, `DiffCard`, `ReopenDialog`, `/review` incl. 「次の書類へ」, 「直された書類」 strip item | js_review.html | A |
| `FileChoice`, `Img.normalize`, `Voice.probe` / `sheet` / `explain`, AI fill and the typed safety net, mask-off label | js_input.html | C |
| `Draft` store (key `hoiku-draft:<email>:<recordId or new:…>`; debounce 1.5 s; `visibilitychange` / `pagehide`; 72 h expiry, 12 h for shared accounts; ≤10 per user; try/catch everywhere; best-effort), `Editor.send` (saveId, clientKey, timeouts, retry), `find` modal, day-change prompt | js_savepath.html | D |
| `DOC_GROUPS`, hub, nav, tiles, `/handover`, feedback modal, `/help`, guides | js_core.html, js_home.html | D |
| Field rendering, type extras, weekly range, 記入者 select, print menu entries | js_editor.html (shell) | E |

All new UI uses the crayon tokens, 16px inputs, 44px targets, AA contrast, and no stamp or celebrate animation under `prefers-reduced-motion`.

### 4.5 Guidance content (N6, text for AI topics from C) [critic 51]

- **Where:** `/help` sections, plus two printable one-page guides (A4, crayon style, also reachable from 「メニュー」):
  - 「保育者のための1枚ガイド」;
  - 「園長・主任のための1枚ガイド」.
- **Topics,** each a heading, 2–3 plain sentences and one screenshot-sized illustration:
  - 「確かめること（要確認）と『いまは分からない』」
  - 「提出・差し戻し・再確認待ち」
  - 「直す（確認をやり直す）と、直す理由」
  - 「保存する と AIで要約して保存」
  - 「文字だけ読む と AIで読む」
  - 「録音・話して入力で、どこに声が送られるか」
  - 「見える範囲（担当クラスと園全体）」
  - 「今日の引き継ぎ」
  - 「共有のiPadで書くとき（記入者）」
  - 「書きかけが端末に残るしくみと、消し方」
- The 園長・主任 guide adds:
  - 「確認印は1件ずつ・版に押す」
  - 「確認中のまま提出された項目」
  - 「不在のあいだ確認を任せる」
  - 「確認した版を印刷」
  - 「用紙合わせ（かんたん）」
- The AI policy text (`AI_POLICY_DEFAULT`, item 2) is rewritten by C in the same words as these guides, so that the policy, the guides and the on-screen notices say the same thing.

---

## 5. Hardening of the areas the reviewer could not verify

### 5.1 Per document type (H1; acceptance in 6.4.9)

| Type | Problem found | Fix |
|---|---|---|
| 保育日誌 | the fake AI emits no marker; 出欠 is free text | the fake AI writes 「（要確認：欠席の理由）」; `handover:true` on 連絡・引き継ぎ; a `slotKey` per class and day |
| 週案 | any start day is accepted; print always shows 「（月）〜（土）」; AI rows are placed by position; mid-week changes would reopen the plan | `Records.prepare` snaps to Monday using the existing `U.weekStart` (the same rule as `suggestRefs`) when rows start with 月, returning `adjusted.weekStart` and the toast 「週のはじめを月曜日（11/30）にそろえました」; the editor shows 「11月30日（月）〜12月5日（土）」; print `weekLabel(v, rows)`; rows placed by label (I6); two stages with the 「実際・変更」 column |
| 月案 | reflection is required at plan time | two stages; `month` normalised |
| 保護者への連絡 | a draft prints like a final letter | watermark; no internal stamps or code on letters; 「園の控え」 mode; route `director`; `reopenBy=approver` |
| 園だより | fixed column keys `class`/`text` | sections use `columns[0]` and `columns[1]`; same output rules as notices |
| 行事の書類 | review fields are required too early | two stages; 「当日の変更」 |
| ヒヤリハット | `reporter` is not a field; AI datetimes are dropped; 場所・種類・けがの程度 cannot be pasted; no alert before submit | 記入者 field; datetime normalisation; paste list includes typed fields (unchecked); first report (A3); route `director`; `reopenBy=approver` |
| 会議・研修 | stray `issueDate`; raw label `c.issueDate` in History | `defaultContent` sets `issueDate` only for newsletter; `cleanContent` keeps unknown keys only when already stored; `labelOf` 「（今の書式にない項目）issueDate」; also creatable in 本部 (`ALL`) |
| その他の書類 | CSV loses each 園's own fields; titles 「12/2の書類」; one route for every form | 件名 field; `autoTitle` from 件名 or template name plus date; CSV columns from the union of the templates' fields plus 「書式」; Drive folder `その他の書類/<書式名>`; a hub card and its own route per template; `view` per template |

### 5.2 要確認 markers and AI field formats (A3, I6)

**Detection** (`Approval.scanMarkers`, the same list on the client). It runs over text fields and table cells, whatever produced the text (draft, refine, consult 書類にする, typing).

| Form | Detected | Normalised on save to |
|---|---|---|
| 「（要確認：○○）」, 「（要確認）」 | yes | unchanged (canonical) |
| `(要確認)`, `(要確認:○○)` | yes | 「（要確認）」 / 「（要確認：○○）」 |
| 【要確認】, 【要確認：○○】 | yes | 「（要確認）」 / 「（要確認：○○）」 |
| ※要確認, ※要確認：○○ | yes | unchanged |
| 要確認：○○ / 要確認:○○ | yes | unchanged |
| 要確認事項, 要確認の点 (prose) | no | — |
| 「（確認中：○○）」 | not blocking; listed and highlighted | — |

BASE_RULES and every guide use 「（要確認：○○）」. The incident guide's 「（要確認）」 stays valid.

**Typed values.** `Generate.normalize(field, value, baseDate)` returns `{value, ok, raw}`.

| Field type | Accepted forms | Stored form |
|---|---|---|
| date | `YYYY-MM-DD`, `YYYY/M/D`, 「12月1日」, 「今日」, 「昨日」 | `YYYY-MM-DD` |
| datetime | `YYYY-MM-DD HH:MM`, forms with `T`, 「10時半」 combined with `baseDate` | `YYYY-MM-DDTHH:MM` |
| month | `YYYY-MM`, 「12月」 | `YYYY-MM` |
| time | `HH:MM`, 「10時半」 | `HH:MM` |
| number | full-width or half-width digits | digits |
| select | exact or partial match | the option text |

- A year is never guessed from free text.
- On failure: the value stays empty; `missing` gets 「発生日時：AIの答え『10時半ごろ』を日時にできませんでした（要確認）」; `rawTyped[key]` is returned; and the editor shows 「AIの読み取り：10時半ごろ」.
- `describeFields` adds format hints and tells the AI never to put 要確認 inside a typed value.
- Fixed-row tables are placed by row label, falling back to position.
- Client safety net: a typed input whose value did not take is marked 要確認.

### 5.3 Microphone and camera (I5 P0; camera in P1-19)

- `Voice.probe()` runs on the first mic tap. It looks at:
  - the environment (ios, android, desktop, inSites, frameDepth);
  - `permissionsPolicy` / `featurePolicy`, as a hint only;
  - `navigator.permissions.query` (inside try);
  - live recognition and recording support.
- The sheet 「声で入力する」 shows only what can work:
  - A 「この画面で話す（その場で文字に）」
  - B 「録音して文字にする」
  - C 「キーボードのマイクで話す」 (always shown; device hints: iPhone 「キーボードの🎤」, Android 「キーボード右上の🎤」, Windows 「Windowsキー＋H」, Mac 「fn（🌐）を2回」)
  - D 「録音アプリのファイルを読み込む」 (iPhone: 「ボイスメモ → 共有 → “ファイル”に保存」)
  - E 「別のタブで開く」 (inside an iframe or Sites)

  The remembered method (`Voice._ok`) is best-effort storage.
- `Voice.explain` maps each failure to a cause and next step, with no modal:

  | Error | Message |
  |---|---|
  | NotAllowedError, policy false | 「この開き方（埋め込み）ではマイクが使えません」 |
  | NotAllowedError, permission denied | 「マイクが『許可しない』になっています」, plus browser steps |
  | NotFoundError | 「マイクが見つかりません」 |
  | NotReadableError | 「ほかのアプリがマイクを使っています」 |
  | speech `network` | switch to recording |
  | `service-not-allowed` | 「iPhoneの『Siriと音声入力』がオフかもしれません」 |

  Each failure is logged with `Logs.op('マイクが使えなかった')`, environment facts only.
- Live recognition: drop a repeated prefix (Android); at most 3 restarts per 10 s.
- Recording:
  - `wakeLock` while recording;
  - transcribe the partial recording on `visibilitychange` hidden;
  - a 10-minute cap with a countdown;
  - audio files ≤20MB, with 「長い録音は分けて読み込んでください」.
- `Out.env` adds `sites.googleusercontent.com`.
- Camera, P1-19: 「カメラで撮る」 (`capture=environment`), several photos, HEIC check.

### 5.4 Printing on existing forms

**P0 (A6, H1, H6):**
- watermark and footer rules per 1.1-12, `print-color-adjust: exact`;
- `.mark-check` and `.mark-pending` highlights, and the screen-only banner 「要確認が残っています」;
- `pageshow` with `e.persisted` reloads the page;
- the toolbar hint 「ブラウザのメニューからではなく、この画面の『印刷する』を押してください」.

**H6 calibration lite** (diary and weekly, the trial forms):
- The test page (print mode test) adds horizontal and vertical 100mm bars with mm ticks, labelled 「ここが10cmになっていれば倍率100%」, and a centre cross.
- The template editor's 「用紙合わせ（かんたん）」 has three steps:
  1. 試し刷り, with per-browser settings (Chrome/Edge 「倍率：カスタム100・余白：なし・ヘッダーとフッター：オフ」; Safari 「拡大縮小 100%」).
  2. 「10cmの線は何cmでしたか」. Outside 9.9–10.1 it says 「倍率が100%になっていません。設定を直して、もう一度試し刷りしてください」, or saves `print.scale` in 0.95–1.05.
  3. 「実際の用紙と重ねて、右・下に何mmずれていましたか」: offsets.
- Form mode applies `translate` and `scale`.
- README task: calibrate on the trial 園's real 日誌 and 週案 forms before day 1.

**P1-20:** printer profiles, edge warnings, per-type print options, default boxes, the phone warning, A4 shrink.

### 5.5 Notifications (A8 in P0; P1-21 outbox)

**P0:**
- immediate send after the lock;
- `getRemainingDailyQuota()` checked before each send; when too low, status `skipped_quota` and the op log entry 「メールの送信上限のため送らなかった」;
- dedupe key `kind:recordId:to:cycle`;
- `noReply:true` with sender name 「ほいくAI」 (falls back without `noReply`);
- no field text in bodies.

**Kinds:**
- submitted (route- and delegation-aware; `notifySubmit`);
- step done (`both`);
- returned (`notifyReturn`);
- edited by approver (`notifyEdited`);
- incident first report (always to the facility's directors and leaders; delegates included).

**P1-21:** queue, `hourly_`, bell, reminders, digest, per-user preferences, test mail.

### 5.6 Concurrency, retries and client timeouts (A1, H2, N3, N5)

- Every lifecycle write goes through `Records.mutate` (lock plus fresh read). `insertNew` runs under the same lock (F0). Notify, Drive and PDF work run after the lock. Lock waits above 5 s are logged.
- `saveId` / `prevSaveId`:
  - a stale `baseVersion` from the same user whose `prevSaveId` equals the stored `lastSaveId` is applied normally;
  - a repeated `saveId` returns the current record.

  `bodySaveId` covers torn writes (1.1-8).
- `clientKey`: a retried new record within 48 h updates the existing one (TextFinder on the column).
- One original per class slot via `slotKey` (TextFinder inside the lock). A second one becomes a 別保存 with `conflict.reason='sameDay'`; the full payload is sent only when the original is viewable. UI: 「この日のうさぎ組の日誌は、○○さんがもう作っていました。あなたの内容は『別保存』にしました。見くらべて反映できます。」
- Submitting a 別保存 → `COPY`. Repeated submit, approve or return → `already:true`.
- **Client timeouts** (`google.script.run` has none) [critic 40]:

  | Calls | Timeout | After a timeout |
  |---|---|---|
  | reads | 30 s | — |
  | `records.save` | 45 s | one silent retry with the same `saveId`, then a re-read |
  | `records.status`, `records.reopen` | 45 s | no retry; re-read and show the true state |
  | AI | 150 s | **never retried automatically**: 「時間がかかっています。少し待ってから、もう一度開いて結果を確かめてください。」 |
  | `export.*`, `master.transition` | 330 s | **never retried automatically**: same message |

  GAS keeps running after the client gives up, which is why only id-protected saves retry.
- `BUSY` on save: one silent retry. `MAINTENANCE`: no retry; the draft is kept.
- Presence display is P2.

### 5.7 Limits

| Limit | Handling |
|---|---|
| Cell of 49,000 characters | `RecordSave.sizeCheck` before any write (content JSON plus projected history JSON); `TOO_LONG` names the largest field; `History.shrink(obj, budget)` trims the largest values to 45,000 characters, marked 「…（長いため一部だけ記録）」; editor warning at 20,000 characters in one field; P1-23 chunked bodies |
| 6-minute execution | Drive revocation outside the lock in 20 s slices plus `shares.step` and the nightly job; inventory, migration and nightly work in budgeted slices with cursors; P1-22 export jobs |
| Lock contention | ≤3 s lock batches for background work; per-save budget (1.6); waits logged |
| MailApp quota | guard (5.5) |
| Drive file creations per day | P1-22 counter |
| Spreadsheet growth (10M cells) | P1-23 log spreadsheet and monitor; the yearly archive (P2) before more than 3 園 |
| Screens left open | `boot.nowMs` → `S.clockSkew`; JST `todayIso()`; rollover checks; `home.counts.today` |
| New deploy | `v` in every response, banner once, `OLD_CLIENT` for unknown actions. `dev/tools/bump-version.js` sets `APP_VERSION` and each part's version on its end-marker line; the parts check flags mixed versions with the existing 「版をそろえる」 hint |
| Old cached clients | `ai.extract` without mode → `drive`; `materials.save` without `aiSummary` → no AI; approve without version → `STALE_CLIENT`; save without `saveId` still works |
| Browser storage in the GAS sandbox iframe | best-effort (partitioned in Safari; separate for a home-screen app; may change with the deployment): local drafts, the remembered file choice and `Voice._ok` must never be the only copy of anything; checklist row in 5.8 |
| File reading | P1-19 |

### 5.8 Checks on real devices and real accounts (README, part of H5)

**「園で使う前の確かめ（実機）」:** actions × environments, with expected result and a tester column.
- Environments: iPhone Safari (tab), iPhone (ホーム画面に追加), Android Chrome, Google Sites embed, Windows PC Chrome, the class iPad if shared.
- Actions:
  - 話して入力, 録音, 録音ファイル, 写真（カメラ）;
  - A4印刷100%, 用紙への印刷 (calibrated), iPhoneでPDFを開く;
  - メールが届く (incl. the first report);
  - 書きかけを残す → デプロイを更新 → 書きかけが出るか.

**「本番の前に：アカウントを分けて確かめる」** (also doable with 「この人に見える範囲を見る」):

| Account | Expected |
|---|---|
| 保育者（うさぎ組） | only うさぎ組 class documents plus facility-wide ones; a りす組 diary link shows 「この記録は見つからないか、見る権限がありません。」; cannot create a りす組 diary |
| 園長 | every class; cannot approve their own documents; their notice goes to the 主任 |
| 主任 | every class; cannot approve their own documents |
| 本部（担当1園） | only that facility plus 本部; cannot edit facility records with `hqEdit` off |
| 停止した職員 | 「利用が止められています」; an old PDF link shows Drive's 「アクセス権が必要です」 |
| 共有iPad | asks for 記入者; no approve button |

**「アプリの持ち主のアカウント」:** it must be a corp admin account, not a person. Succession: before the person who manages it leaves, move ownership of the DB spreadsheet and folders, re-deploy from the new owner, and re-install the nightly job. If the account is deleted, the web app and triggers stop.

**「試験用の環境」, 「更新の手順」 and 「元に戻す手順」:** as in 1.6.

**Release note:**
- admins no longer approve by default;
- the creator never approves;
- incident, notice and newsletter default to 園長 approval and to approver-only correction;
- staff see their own classes by default, plus past classes for the time they taught them;
- 本部 reads facility records but does not edit them by default;
- leaders and staff can no longer be auditors.

---

## 6. Test plan

### 6.1 Harness (F0, from HD-08, LDR 4.2, SEC 3, HQ 6)

- **dev/gas-mock.js**
  - `LockService`: `g.state.lockBusy = n`; `g.state.onLock = [fn]`; records the hold time and the reads inside the lock.
  - `g.state.now` drives `U.now` / `U.today`.
  - `MailApp`: quota, `mailFail`, `noReply`.
  - `ScriptApp` triggers in `g.state.triggers`.
  - `CacheService`.
  - `Session.getEffectiveUser()` from `g.state.effectiveUser`, plus a call context flag (`webapp` / `menu`).
  - `g.state.io` cell counters.
  - `g.state.failAfter = {table, op}` throws after a chosen write, to simulate a torn save.
- **dev/gas-mock-drive.js**
  - `Utilities.computeDigest(alg, value, charset)` and `computeHmacSha256Signature(value, key, charset)` returning Java-style signed bytes, `DigestAlgorithm.SHA_256`, `Charset.UTF_8`.
  - `Drive.Permissions.create` (stable ids; `g.state.driveRefuseExpiry` makes it throw when `expirationTime` is set), `list`, `get`, `remove`, `update`.
  - File: `removeViewer` / `removeEditor` / `getViewers` / `getEditors` / `setShareableByEditors` / `isShareableByEditors` / `getSharingAccess` / `setSharing` / `setDescription`. Folders carry permissions too.
  - `Drive.Files.list` with parents and permissions.
  - Drive OCR for images.
  - Trash vs remove.
  - Every stub is added to `dev/tools/gas-whitelist.js` (the strict-mock rule stays).
- **dev/fake-ai.js**
  - diary 出欠 「在籍12名／出席11名／欠席1名（要確認：欠席の理由）」;
  - a marker in one weekly and one event table cell;
  - a refine variant that returns 【要確認】;
  - `state.fake.draft` override;
  - records text and file parts.
- **dev/seed.js**
  - Users:
    - `leader2` (f1, ひよこ組, title 乳児主任);
    - `director2` (f1, title 副園長);
    - `staffAll` (f1, `*`);
    - `staffNurse` (f1, no class, title 看護師);
    - `ipadUsagi` (f1, shared, usagi);
    - `hqF1` (hq, scope f1);
    - `hqBoss` (hq, approveScope `ALL`);
    - `itAdmin` (admin, scope blank);
    - f3: a facility with a director and no leader.
  - Records:
    - R1 うさぎ組 diary (staff);
    - R2 りす組 diary (leader) containing 「ひみつのしるしQ7」;
    - R3 f1 incident with class りす;
    - R4 f1 minutes;
    - R5 f2 diary;
    - R6 うさぎ組 weekly;
    - R7 ひよこ組 diary from the previous fiscal year (ひよこ.promotesTo = うさぎ);
    - R8 本部 minutes.
  - All submissions are complete, and approvals are made by someone other than the creator. No AI call for materials.
- **dev/fixtures/**: `doc-types.js`, `v5-snapshot.json` (baseline rows incl. a self-approved admin diary), `voice.webm`, `photo.jpg` (EXIF GPS), `photo.heic`, `long.pdf`, `two-sheet.xlsx`.
- **dev/test-server.js**
  - harness plus a loader for `dev/tests/*.test.js`;
  - helpers `fullDiary`, `asUser`, `snapshotState()` / `restoreState()`, `sweepHandlers(asEmail, payloads, marker)` (snapshot and restore per handler, so results do not depend on order) [critic 46], `peekShares`, `aiBodiesSince`, `seedBulk(nRecords, nHistory)`.
- **dev/e2e.js**
  - loader for `dev/e2e/*.js`;
  - fake-media flags; `--only`;
  - `noOverflow`, `pdfMediaBox`, `delayApi(action, ms)` (for timeouts).
- **dev/server.js**: `/__frame?mode=strict|sites`, `/__clock`, `/__state`.

### 6.2 Existing tests to migrate (F0)

- **Incomplete submissions → `fullDiary()`:** 146, 159, 176, 185, 866, 951–1018.
- **Edit-after-approve (146):** F0 keeps only the save part. The approved-edit assertions (`REOPEN_REQUIRED`, `records.reopen`, `reopened`) move to `dev/tests/approval.test.js`, owned by A [critic 43].
- **FORBIDDEN on another facility's record by id → `NOT_FOUND`:** lines 53, 771, 773. The F0 `Access.assertView` stub already throws `NOT_FOUND`, so these pass in F0. A preset for a facility outside scope stays `FORBIDDEN` (774).
- **Admin approvals:** move to the leader or director, or set `approveScope`.

### 6.3 Test files and owners

| File | Owner | Contents |
|---|---|---|
| dev/tests/approval.test.js | A | 6.4.1–6.4.4 |
| dev/tests/access.test.js | B | 6.4.5, 6.4.6 |
| dev/tests/shares.test.js | B | 6.4.8 |
| dev/tests/ai-send.test.js | C | 6.4.7 |
| dev/tests/nav.test.js | D | `find`, `counts.mine`, handover shape, feedback |
| dev/tests/doctypes.test.js | E | 6.4.9, 6.4.10 |
| dev/tests/ops.test.js | F0 | 6.4.11 (migration, maintenance, unmigrate, self-test, performance, static guards) |
| dev/e2e/approval.js, access.js, ai-send.js, nav.js, doctypes.js | per stream | 6.5 |

### 6.4 Server tests (names in Japanese, like the existing ones)

**6.4.1 承認の決まり (A1, A2, A10)**
- 「状態の決まり」: each of these throws `INVALID_STATE`:
  - submit or withdraw on an approved record;
  - approve or return on a draft;
  - the creator deleting a submitted record (after withdraw it succeeds).
- 「重なった書類の片づけ」: the leader deletes a submitted duplicate with a reason → ok; without a reason → `REASON_REQUIRED`; a `sameDay` 別保存 copy likewise.
- 「自分で作った書類は確認できない」: the leader submits R2 → leader approve `SELF_APPROVE`; `approveBlock='own'`; absent from the leader's review, present in the director's; director approve → approved.
- 「役割が変わっても自己承認できない」.
- 「管理者は代理の指定がなければ確認できない」 (incl. `home.counts.review === 0`).
- 「共有アカウントは確認できない」: `ipadUsagi` cannot be saved with role leader; it gets `approveBlock='shared'`.
- 「一人は一つの段階だけ」: route `both`, `leader2` approves the leader step, and the same `leader2` cannot also fill check or director.
- 「園長が二人」: `director2` (副園長) completes a director-route notice; the stamp label is 「副園長」.
- 「主任が二人」: either leader fills the leader step.
- 「園長が作った書類・両方の確認」: route `both`, director-authored, with `leader` and `leader2` → both steps filled by different leaders; with a single leader → that leader fills check, and the print shows the 「作成」 cell.
- 「主任がいない園」: f3 director-authored → hq proxy with `approveScope f3` completes it. Without a proxy → `noApprover`, and **`settings.get().checklist` lists f3 before any submit**.
- 「本部の書類」: hq creates R8-like minutes in `ALL`; `hqBoss` approves; hq cannot approve its own; staff can read an `ALL` notice but not `ALL` minutes.
- 「不在のあいだの代理」: the director sets `away` to leader for today; a director-route notice by staff is completed by the leader with label 「園長代理」; the director gets no submit mail; outside the period the leader alone does not complete it; the leader cannot approve their own record as delegate.
- 「書式ごとの確認の流れ」: a custom template with `route:'director'` needs the director, while another custom template uses the corp default.
- 「確認待ちの数と一覧が同じ」 for every seeded user.
- 「確認は開いた版にだけ」 (`CHANGED`, `STALE_CLIENT`).
- 「同時に確認しても印が消えない」 (`onLock`); 0 record reads before `tryLock` in `mutate` users.
- `lockBusy` → `BUSY`, row unchanged.
- 「確認済みの削除」 matrix; restore keeps final.
- 「別保存は提出できない」 (`COPY`).
- `records.review` items carry `preview` and `pendingCount`.

**6.4.2 封印・確認印・訂正 (A5, A6, A7, A9)**
- After approval:
  - `approvedSeal` matches `/^v1:[0-9a-f]{64}$/`;
  - code `/^[0-9A-F]{4}-[0-9A-F]{4}$/`;
  - one snapshot row with a valid `rowSeal`;
  - content deep-equal.
- **Known vectors with real-world strings:** a record whose content holds 「はなちゃん🌸」, full-width 「ＡＢＣ１２３」, 「=SUM(A1)」 and a leading apostrophe survives a Db round trip, and its seal equals Node's `createHmac('sha256', key).update(canonicalJson, 'utf8')` [critic 4].
- **Outside edits detected:**
  - content cell changed → `integrity:'changed-outside'`, `final:false`, docx without 「確認：」;
  - **`approvals[0].name` changed** → changed-outside;
  - **`approvedVersion` changed** → changed-outside;
  - **snapshot content changed** → `records.version` reports `integrity:'changed-outside'`;
  - **history status entry edited** → `history.list` flags the chain break.
- **Torn write:** `failAfter={table:'bodies', op:'update'}` during a save of a draft → error. The next `records.get` returns `integrity:'repaired'` with no admin notice and no integrity op log; the same `saveId` retried → no copy. For an approved record → `recheck` with the reason 「保存の途中で止まったため」.
- **Title and date rewrites do not break the seal:** a class rename and autoTitle rerun leave `final:true`; print of the final record shows the snapshot title.
- **Static guard:** writes to `records` / `bodies` happen only in `RecordLife.mutate`, `RecordSave.insertNew`, `RecordSave.backfill` and `Setup.unmigrateV6` (exact `file:function` allowlist). Every other writer (file links from Export.gs, `editedUnseen`, `sealState`, torn repair) calls `RecordLife.mutate`. A runtime mock assertion fails if a `bodies` row of an existing record is written outside `mutate`.
- **List views:** list says final while `sealState` is ok; after a content-cell change and a get, the list shows not final; list calls read no bodies (`g.state.io`).
- **Reopen:**
  - content save on approved → `REOPEN_REQUIRED`;
  - `records.reopen` without a reason → `REASON_REQUIRED`;
  - staff reopen on an approved incident (`reopenBy=approver`) → `FORBIDDEN`;
  - staff reopen on a diary → `draft`;
  - director mode `self` → `recheck`;
  - director mode `return` → `returned`, with the reason as comment;
  - the next final print footer contains 「版3を訂正：」 plus the reason;
  - `sinceApproved` lists the changed fields;
  - `history.restore` / `applyCopy` on approved → `REOPEN_REQUIRED`.
- **Approver edit:** `edited:true`; `editedUnseen` set and cleared by exactly one write on the creator's get; a creator get with the flag false performs 0 writes; `approverEdit='strict'` → `EDITED_BY_APPROVER`.
- **Outputs:**
  - **an approved notice prints in letter style without 「確認コード」 or stamp rows**;
  - an unapproved notice prints 「確認前」;
  - `mode:'archive'` shows stamps and the code;
  - **the Google Doc copy of a notice has a body starting with the letter's first field text, and the description contains 「編集用のコピー」.**
- **Snapshot template:** approve a diary → remove `weather` from the template and rename `children` → print, docx and CSV of the final record still show 天気 with its value and the label 子どもの姿; `templatePinned:true`. A draft whose stored content has a key the template lacks prints 「（今の書式にない項目）」.
- **Print approved version:** during recheck, `doGet print {version:3}` shows the stamps and code with the band 「いまの版は訂正中」; staff2 → `NOT_FOUND`.
- `autoPdf`: `files[]` keeps the final PDF on reopen.
- No emails in client payloads; `INTEGRITY_KEY` never leaks (extends the key-leak test).
- **Migration fixture (`v5-snapshot.json`):**
  - a legacy-approved diary → final, `legacy`;
  - **an admin-created, admin-approved diary → `recheck`**;
  - **a staff diary approved only by an admin → `recheck`**;
  - an approved-then-edited diary → `recheck`;
  - `approveFlow='director'` → every route `director`, and `approveFlow` is still present;
  - an admin with a blank scope → `*`;
  - a leader auditor → cleared;
  - running it twice changes nothing.

**6.4.3 提出前の確かめ (A3)**
- **A variant table:** each of `(要確認)`, `【要確認】`, `※要確認`, `要確認：日程`, `要確認:日程` and 「（要確認）」 in 出欠, and in a weekly table cell, blocks submit with the right label (cell label 「日ごとの活動（水）準備・配慮」). 「要確認事項を話し合った」 does not.
- Bracket variants are normalised on save.
- Markers arriving through `ai.refine` (fake 【要確認】) and consult 「書類にする」 are caught.
- `checksAdd` → `NEEDS_CHECK` kind `check`; `records.check done` → `doneName`, History 「確かめた」, version unchanged.
- **確認中:** `records.check {action:'pending', reason:'受診結果待ち'}` on a marker → field text 「（確認中：受診結果待ち）」 → submit ok → approve without `ackPending` → `NEEDS_CHECK` (kind `pending`) → with `ackPending` → approved, and the entry has `pendingAtApproval:['出欠']`. Print contains `.mark-pending`.
- **Incident first report:** staff saves an incident draft with level 受診が必要なけが and an open marker → exactly 1 mail each to the f1 directors and leaders (none to f2, none to staff); submit still returns `NEEDS_CHECK`; a second save sends nothing; `records.alert` on a 軽いけが draft sends one; mail bodies contain no field text.
- Empty required → `required`; a marker injected into a submitted record blocks approve.

**6.4.4 計画と振り返り (A4)**
- Plan with an empty reflection → submit and approve → `planSeal`.
- Editing only reflection, **or only the 「実際・変更」 column of 水**, keeps the plan stamp live and moves to `stage review`.
- Review submit with an empty reflection → `NEEDS_CHECK`; filled → both rows, final.
- Editing `aim` → `REOPEN_REQUIRED`.
- Monthly and event (`changes`) in a loop.

**6.4.5 見える範囲の表 (V1–V3, V7).** Table-driven, run under both `staffView` values.
- Users: admin, itAdmin, hq, hqF1, hqBoss, director, director2, leader, leader2, staff, staffAll, staffNurse, ipadUsagi, staff2.
- Records: R1–R8.
- Actions: `records.list`, `get`, `review`, `home.counts.todayDiary`, `refs`, `find`, `handover.list`, `ai.draft` refs, `export.record` / `bulk` / `list` / `open`, `records.doc`, `records.version`, `history.list`, `trash.list`, `dash.incidents`, `audit.detail`, print `doGet`.
- Expected under `class`:
  - staff sees R1, R3, R4, R6, **R7 (promotion)**, not R2, R5, R8;
  - staffAll sees R1–R4 and R6;
  - staffNurse sees R3 and R4;
  - leader, director and director2 see all of f1 plus R8;
  - hqF1 sees f1 only and cannot save;
  - itAdmin sees no records and **no `audit.detail` content**;
  - staff2 sees R5.
- **Past class:** staff's classIds changed from usagi to risu → R1 is still visible (date before `until`), and a usagi diary dated after the change is not.
- **Create rule:** staff saving a new risu diary → `CLASS_NOT_MINE`; staffNurse saving a diary → `CLASS_NOT_MINE`; staffNurse saving minutes → ok.
- **Auditor:** setting `auditor` on leader → refused; a director auditor's `audit.detail` on f2 → `FORBIDDEN`.
- **access.preview:** counts for staff equal what `records.list` as staff returns (same code path); a director previewing staff2 → `FORBIDDEN`; each call writes an op log entry.
- Saving a user with classIds of another facility → refused.
- **Handover:**
  - `handover.list` on Monday 2026-12-07 returns `prevDay` 2026-12-04 (Friday) and the 連絡・引き継ぎ text of Friday's diaries; for staff (うさぎ組) the りす組 item has no `recordId`, while the うさぎ組 item has one; staff2 (f2) gets none of f1's items;
  - with 2026-12-07 in `closedDates`, Tuesday returns Friday;
  - a facility with `openDays` 「月火水木金土」 returns Saturday;
  - `U.jpHolidays(2027)` equals the published list;
  - a handover memo appears on the board for its facility only and can be deleted only by its author.

**6.4.6 すり抜けの確かめ (SEC-10, H5)**
- Handler sweep with `snapshotState` / `restoreState` per handler: as staff, payloads pointing at R2 never return 「ひみつのしるしQ7」 or R2's id.
- staff2 on f1 ids → `NOT_FOUND` (rate-limited op log).
- An hq user with a blank scope: empty lists, saves refused, consult masked.
- Stop → every handler `STOPPED`, shares revoked.
- The records static guard (exact allowlist) plus a self-test fixture string.

**6.4.7 AIに送るもの (I1–I4, I6)**
- Static check of `send:` on every `Ai.chat` / `Ai.transcribe` call; `AI_SEND_UNDECLARED`.
- **No caller-side `Mask.apply(` outside Ai.gs** (static).
- 「名前が外に出ない」 sweep over draft, refine, consult, materials, analyze and template text with a child, staff, hq, a not-enrolled child and a deleted staff name.
- **Token collision:** a draft for f1 whose references mention an f1 child and whose input mentions an f2 child (consult across facilities as hq) → no names sent, and the restored reply puts each name back in the right place (no swapped children).
- **Stoplist:** a child named さくら in 「さくら保育園のさくら組のさくらちゃん」 → only 「さくらちゃん」 is masked; field labels and guides in the request are unchanged (`Ai.trusted`).
- `maskNames=FALSE` → `maskOn:false` logged; boot exposes the flag for the label.
- Log facility decided on the server.
- `materials.save`: without `aiSummary` no call; with it, masked; on error still saved; **an old-client payload `{title, text}` makes no call**.
- `ai.extract`: drive / ai / consent / `FILE_AI_OFF` / weak PDF; **`ai.extract` without `mode` → no AI call, method 「ドライブで読み取り」**.
- Transcribe and roster consent.
- aiLog `sent` / `sentHash` / `files` / `refs.dropped`; **a draft whose prompt exceeds 45k characters stores `sent` through `Logs.fit` (Drive overflow file)**.
- Cross-facility analyze logged as 本部.
- Typed fields (I6).

**6.4.8 ドライブの共有 (V4–V6)**
- Ledger row with `permissionId` and `expiresAt` 7 days later.
- **`driveRefuseExpiry=true` → the share is created without Drive expiry, `driveExpiry:false`, `expiresAt` still set, and the nightly job revokes it on day 8.**
- `records.doc`: not shareable by editors; **the body has no inserted line**; the description is set.
- **`master.transition stop` with 200 shares: returns within the 20 s budget (mock clock) with `remaining>0`, and no Drive call happens while the lock is held** (mock asserts); `shares.step` finishes; op log written.
- Move, classIds change, record delete, `gone`, `error`, `anyone`/`domain` refused.
- **Folder-level:** a user permission added on a subfolder is reported (`state:'reported'`), not removed; an ANYONE_WITH_LINK folder is reset; a `keepShares` email is `kept`.
- **Inventory dry run:** `shares.scan {dryRun:true}` changes nothing and returns `toRevoke` / `toKeep`; `confirm` revokes exactly `toRevoke`.
- Expiry and temp sweep by time travel.
- **`jobs.install`:** from the web-app context with an admin as the user → triggers created (owner = deployer); from the menu context with a non-owner effective user → refused with the owner message; twice → no duplicates.
- **A future `leftAt`:** `nightly_` on that date stops the account and revokes its shares.
- Handover memos older than `memoKeepDays` are deleted by `nightly_`.
- Re-open after expiry.

**6.4.9 書類ぜんぶ (H1, H5).** One loop over `Object.keys(DOC_TYPES)` plus one custom template with its own route. For each type:
1. save;
2. resolve readiness;
3. submit;
4. approve (two stages where applicable);
5. produce every output;
6. `coverage()` empty;
7. stamps and code on internal types, **none on letter styles**;
8. after a reopen the stamp is gone.

Type-specific checks:
- weekly `'2026-12-02'` → `'2026-11-30'` plus `adjusted`; `weekLabel` = 「11月30日（月）〜12月5日（土）」;
- minutes with an extra `issueDate` → stripped, and no History label starts with `c.`;
- custom with 訓練の種類 and 避難にかかった時間 → both in the CSV header plus 「書式」; the title comes from the 件名;
- a newsletter with renamed class columns still prints its sections;
- the incident paste list contains 場所・種類・けがの程度, and the incident 記入者 is in the docx;
- a shared-account save without `writerName` → refused, and with it the print shows 「記入：…」.

**6.4.10 保存の強さ (H2, H3, A8)**
- `prevSaveId`, `clientKey`, `sameDay`, double submit → 1 mail.
- **`sameDay` against a non-viewable original returns a trimmed payload.**
- **`records.find` and `sameDay` use TextFinder on `slotKey`** (io counter: no full read inside the lock).
- Size checks (44k ok; 60k `TOO_LONG` with nothing written; history truncation mark).
- Mail rules: return labels without comment; with `notifyIncludeComment`, the comment; route recipients; delegation recipients; quota 0; no field text.

**6.4.11 運用 (F0) [critic 30–33, 38, 48]**
- **Maintenance:** with `MAINTENANCE` set, `records.save` → `MAINTENANCE`, while `records.list` works.
- **Migration slices:** each batch holds the lock ≤3 s of mock time; a save between batches succeeds; half-migrated approved rows show `final:false` with the 更新中 note.
- **Unmigrate rehearsal:** migrate the v5 fixture, unmigrate → no `recheck` statuses remain and `approveFlow` equals the expected value; the v5-compatible fields are intact.
- **`selfTest_()` in the mock:** every check reports ok; with `driveRefuseExpiry` it reports 「期限つき共有：このドライブでは使えません（毎晩の点検で外します）」 as a warning, not a failure.
- **Version:** `bump-version.js` updates `APP_VERSION` and every end-marker; the parts check flags a part with a different version.
- **Performance** (`seedBulk(20000, 60000)`):
  - `records.list`, `home.counts` and `records.review`: ≤1 full read of 記録, 0 reads of history;
  - `records.get`: ≤2 row reads plus 1 body read;
  - save of an existing record: 0 full-sheet reads inside the lock, ≤6 row writes.

(Tile injection for a customised `prefs.home` is client logic and is tested in the navigation e2e, 6.5.)

### 6.5 e2e (every shot checks overflow at 390px; 360px where noted)

- **Navigation (D):**
  - for roles that can save, `/make` lists every type, and each opens 「<label>をつくる」;
  - **hq without `hqEdit`: facility cards are greyed with the explanation, and 「本部の書類」 is active; itAdmin sees 「記録を扱う担当範囲がありません」; staffNurse sees class types greyed**;
  - bottom nav 5 × 44px;
  - a custom template card per name;
  - consult 書類にする has 月案;
  - **a customised `prefs.home` still shows 「書類をつくる」 first**;
  - shots `phone_make_hub` (390, 360), `pc_make_hub`, `pc_make_hub_hq_readonly`.
- **Drafts (D):** restore card; cleared after save; network dialog; another email not offered; **a shared account shows 「この端末の書きかけを消す」 and the expiry is 12 h**; a stopped-in-the-middle save gives no 別保存.
- **Timeouts (D):** `delayApi('records.save', 50s)` → 「保存できたか確かめています…」 then the saved state, with one record; `delayApi('ai.draft', 160s)` → the waiting message and **no second `ai.draft` call**.
- **Duplicates, clock, version banner, maintenance banner (D).**
- **Feedback (D):** the modal sends and the admin `/feedback` lists it with the route.
- **Lockout (D/B).**
- **Approval (A):**
  - `phone_diary_check_gate`;
  - **`phone_gate_pending`: 「いまは分からない」 → reason → 確認中 text → submit succeeds**;
  - `phone_diary_checks_resolved`;
  - `tablet_review_route_strip`;
  - **`tablet_review_next`: approve → 「次の書類へ」 opens the next record**;
  - `tablet_approved_locked`;
  - **`tablet_reopen_reason` (the reason is required; both approver modes)**;
  - `tablet_recheck_diff`;
  - `phone_weekly_review_stage` (incl. 「実際・変更」 editable);
  - **`tablet_away_delegate`**;
  - print: `print_diary_sheet_draft_watermark`, `print_diary_sheet_final_code`, `print_recheck_watermark`, **`print_notice_letter_final` (no code), `print_notice_archive` (code), `print_approved_version_during_recheck`**, all single A4 via MediaBox.
- **AI sending (C):** `phone_extract_choice`; recording notice once; `phone_material_save_choice`; `Img.normalize` strips EXIF; voice (sheet, strict frame, fake media, android-dup, wakeLock); **`phone_mask_off_label`**; typed datetime hint.
- **Access (B):** `phone_staff_records_scope`, **`phone_handover_monday` (shows the Friday items and 「引き継ぎを書く」)**, `pc_admin_shares`, **`pc_shares_inventory_dryrun`**, `phone_shares_list`, `pc_user_move_dialog`, `phone_user_stop_dialog`, `pc_settings_visibility`, **`pc_access_preview`**, **`pc_trial_measures`**.
- **Document types (E):** the per-type loop (create from the hub, AI draft, fix 要確認, submit, leader approve, print sheet / paste / form, every fixture value present, the watermark rule). **`print_calibration_test_page`: the 100mm bar measures 100×96/25.4 px ±0.5, and form mode applies the saved scale.**

### 6.6 Manual (README 5.8)

Not automatable here, and tracked in the README:
- mic and camera in the real Apps Script frame and Sites;
- iOS print and PDF;
- the real trial forms;
- real mail delivery;
- Drive `expirationTime` in the corp's Workspace (`selfTest_` records it);
- Drive OCR limits;
- the account rows;
- whether a local draft survives a deployment update;
- lock contention with two browsers on staging.

---

## 7. Implementation plan

### 7.1 Overview

```
F0 Foundation (sequential; file splits, schema, signatures, harness) ──┬─► A Approval integrity ──────────┐
                                                                       ├─► B Visibility, shares, users ───┤
                                                                       ├─► C AI sending and voice ────────┼─► Integration ─► Staging ─► Production ─► Trial (P0 frozen)
                                                                       ├─► D Navigation and staff flow ───┤                                              │
                                                                       └─► E Document types and output ───┘                                              ▼
                                                                                                                         P1 waves, released only at trial checkpoints
```

F0 removes most merge conflicts up front [critic 41–44]:
- it **splits the contested files** so that each stream owns whole files;
- it makes every schema edit;
- it registers every new action;
- it fixes cross-stream signatures;
- it builds the harness.

After F0, the remaining shared files have pre-created per-stream blocks.

### 7.2 F0 Foundation (one branch; a server and a client developer may work in it one after the other; must merge before the streams branch)

**Server**
- **Config.gs**
  - Every P0 table, column, setting, DOC_TYPES flag and field fix in section 2; `STATUS_DEFS.recheck`; error constants; `APP_VERSION='6.0.0'`.
  - Pre-created blocks at the end: `// ==== WS-A ====` … `// ==== WS-E ====`. Streams add constants only inside their own block. C alone may edit `AI_POLICY_DEFAULT`, `BASE_RULES` and the guides' marker wording.
- **Util.gs**
  - **Extend** the existing `AppError(message, code)` with `detail`.
  - Add `U.canonicalJson`, `U.sha256Hex`, `U.hmacHex` (`Utilities.Charset.UTF_8`), `U.jstToday(nowMs)`.
  - Keep `U.weekStart` (Monday) unchanged; E reuses it.
  - `APP_PARTS` adds `js_review`, `js_input` and `js_savepath`.
  - The parts check compares part versions.
- **Auth.gs**
  - `build()` reads the new user fields into the context described in 3.5. Admin loses blanket `can.approve`.
  - `canView` / `canEdit` / `canApprove` delegate to Access / Approval.
  - B owns this file after F0.
- **Records.gs → facade.** Each stream gets a facade block for new public functions. The existing code moves verbatim into:
  - `RecordLife.gs`: lifecycle; `mutate` is fully implemented here (lock, fresh read, in-mutate flag);
  - `RecordRead.gs`: list, get, suggestRefs, `asText` now returning `{text, dropped}`, counts base;
  - `RecordSave.gs`: prepare, cleanContent, autoTitle, **`insertNew` now under the lock**;
  - `RecordFind.gs`: `find` returning `{}`, `mineCounts`.

  Every facade function resolves its target at call time; there is no top-level cross-file reference, because GAS loads files in project order and manual copy changes it.
- **New stubs** with the final signatures:
  - `Approval.gs`: `stamps` reproduces today's output plus `final`; `canApprove` keeps today's rule.
  - `Access.gs`: the facility rule; **`assertView` throws `NOT_FOUND`**.
  - `Shares.gs`: `grant` = today's share.
  - `Notify.gs`: moved verbatim from Export.gs.
  - `Jobs.gs`: `nightly_` defined and empty.
  - `Materials.gs`: moved verbatim from Master.gs.
  - `SelfTest.gs`: a runner that calls each module's `selfCheck` at call time.
- **Code.gs**
  - `api()`: `detail`, `v`, and **the `MAINTENANCE` gate** (an explicit list of read actions that stay open).
  - `Handlers_()` registers every P0 action as a thin lambda.
  - The self-check module list includes the 11 new files.
  - `Page.boot` adds `nowMs`.
  - `authorize_()` and `selfTest_()`.
- **Setup.gs**
  - `OWNER_EMAIL` at setup.
  - The maintenance framework: `Setup.runMaintenance(steps)` with ≤3 s lock batches, a cursor in Props, a one-shot trigger continuation, and menu items 「v6への更新を始める」, 「v6の更新を元に戻す」 and 「動作の点検」.
  - Orchestrators `migrateV6` / `unmigrateV6` calling `Approval.migrate`, `Access.migrate` and `RecordSave.backfill` (`slotKey`, `bodyVersion`, `contentHash`) at call time.
- **Mechanical call-site rewrite:**
  - `Auth.canView` checks → `Access.*`;
  - `share(` → `Shares.grant(…, meta)`;
  - Notify calls → `Notify.*`.

  `Mask.apply` call sites are left for C.

**Client**
- **js_core.html**
  - `AppErr.detail`.
  - `call()` with a per-action timeout table hook (D fills it in).
  - End-marker lines extended to carry the part version on the same last line, e.g.
    `(window.HOIKU_PARTS = window.HOIKU_PARTS || []).push('js_core'); (window.HOIKU_PV = window.HOIKU_PV || {}).js_core = '6.0.0';`
    The check in index.html and `Parts` is updated to match.
- **Split js_editor.html** into:
  - the shell (E): field rendering, type extras, print menu;
  - `js_review.html` (A): head, actions, approve panel, gate UI, and the `/review` route plus `approverStamps` moved from js_home;
  - `js_input.html` (C): `FileChoice`, `Img` and `Voice` moved from js_core, plus AI fill;
  - `js_savepath.html` (D): `Editor.send`, split out of `Editor.save`.

  The shell calls `Editor.hooks = {head, actions, input, send, init}` at run time. Each new file ends with its end-marker line, and is included in index.html and `APP_PARTS`.
- **js_admin / js_manage**: settings cards and the user form are composed from lists (`SettingsCards`, `UserFormFields`), one render function per stream. The new user fields ship as plain inputs.
- **styles.html**: shared tokens (`--crayon-5`, recheck chip, `.mark-check`, `.mark-pending`, watermark) plus a pre-created block per stream.

**dev**
- The harness and migrations of 6.1–6.2.
- Loaders and empty per-stream test files.
- Fixtures, including `v5-snapshot.json`.
- The whitelist.
- `dev/tools/bump-version.js`.
- `dev/tools/static-checks.js`, which runs in `npm test`:
  - client syntax (no `?.`, `??` or lookbehind);
  - no `"<"+"?"` in included html;
  - end-markers and versions;
  - records guard (exact `file:function` allowlist);
  - `send:` guard;
  - no `Mask.apply(` outside Ai.gs (enabled after C merges);
  - no `Exporter.share`;
  - no raw `approvals` in client payloads (enabled after A merges).

**README**
- Pre-created per-stream sections.
- File list with the 11 new .gs and 3 new .html files.
- Deploy order, staging, rollback (1.6).

**Exit criterion:** all migrated tests and the e2e suite are green with unchanged behaviour, apart from `NOT_FOUND` and the file moves.

### 7.3 Streams (parallel worktrees after F0)

| Stream | Items | Owns (whole file) | Owns regions in shared files |
|---|---|---|---|
| **A: Approval integrity** | A1–A10 | `Approval.gs`, `Notify.gs`, `RecordLife.gs`, `js_review.html`, `dev/tests/approval.test.js`, `dev/e2e/approval.js` | **print.html**: stamps, watermark, footer, marks, `pageshow`, archive mode, version band. **Export.gs**: `writeRecord`, auto-archive naming, `files[]`, version export, Doc description. **Oversight.gs**: `Restore.apply` reopen gate, trash reason. **Log.gs**: `History.addStatus` chain. **Templates.gs**: custom `route`. **Setup.gs**: `Approval.migrate` / `unmigrate`, protections. **js_manage**: template editor route and 「振り返りで書く項目」. **js_admin**: 「確認の流れ」 and 「メール」 cards. |
| **B: Visibility, shares, users** | V1–V8 | `Access.gs`, `Shares.gs`, `Jobs.gs`, `Auth.gs`, `RecordRead.gs`, `appsscript.json` (`script.scriptapp` scope), `dev/tests/access.test.js`, `dev/tests/shares.test.js`, `dev/e2e/access.js` | **Master.gs**: `saveUser`, users `remove`, `transition`, class `promotesTo`. **Export.gs**: `openSaved`, `toDoc` sharing, temp files, `collect`, record gate. **Oversight.gs**: `Restore.list` / `assertEntity`, audit scope, `Dashboard.incidents` filter, `Trial` and feedback store. **Code.gs**: checklist items. **js_manage**: user editor, transition dialogs, access preview, away editor, class editor. **js_admin**: `/shares`, 見える範囲, ドライブの共有, 休園日, `/trial`, `/feedback`, the self-test card renderer. |
| **C: AI sending and voice** | I1–I6, AI text for N6 | `Ai.gs`, `Generate.gs`, `Consult.gs`, `Materials.gs`, `js_input.html`, `dev/tests/ai-send.test.js`, `dev/e2e/ai-send.js` | **Log.gs**: `Logs.ai`. **Master.gs**: `aiImport`. **Templates.gs**: `aiPropose`. **Oversight.gs**: `analyze`, `Audit.detail` sent fields. **Code.gs**: `AppSettings.test`. **Config.gs**: policy text, `BASE_RULES`, guides. **js_consult**: attach chooser. **js_manage**: materials modal. **js_admin**: 「AIに送るもの」, audit detail. **js_export**: `Out.env`. |
| **D: Navigation and staff flow** | N1–N6, V2 UI, V8 button | `RecordFind.gs`, `js_savepath.html`, `js_home.html`, `dev/tests/nav.test.js`, `dev/e2e/nav.js` | **js_core**: `NAV`, `DOC_GROUPS`, `Shell` / bottom nav, `Draft`, clock, banners, `call()` timeouts and retry, AUTH / STOPPED / MAINTENANCE handling, feedback modal. **js_consult**: 書類にする list. |
| **E: Document types and output** | H1–H3, H6, H5 doc-type matrix, README checklists | `RecordSave.gs`, `js_editor.html` (shell), `dev/fixtures/*`, `dev/tests/doctypes.test.js`, `dev/e2e/doctypes.js` | **Log.gs**: `History.shrink`. **print.html**: `weekLabel`, newsletter columns, paste list, test-page ruler, scale. **Export.gs**: `listRows`, custom folder. **Templates.gs**: print scale. **js_manage**: 用紙合わせ（かんたん）. **README**: 5.8. |

### 7.4 Shared files that still need careful merging

| File | Streams | Rule |
|---|---|---|
| `Records.gs` (facade) | all | each stream adds facade lines only inside its own pre-created block |
| `Export.gs` | A, B, E | function-level ownership (7.3) |
| `print.html` | A, E | A: stamps and bands; E: labels, paste, ruler |
| `Master.gs` | B, C | B: users and classes; C: roster import |
| `Oversight.gs` | A, B, C | per function |
| `Log.gs` | A, C, E | per function |
| `Templates.gs` | A, C, E | per function |
| `js_manage.html` / `js_admin.html` | A, B, C, E | one render function per stream in F0's composed lists |
| `js_core.html` | D (C moved out in F0) | D only after F0 |
| `js_consult.html` | C, D | per function |
| `Config.gs`, `styles.html`, `README.md` | all | pre-created blocks; C edits the policy text |
| `Code.gs` | F0, B, C | F0 registers every action; B checklist; C connection test |

### 7.5 Dependencies and order

- **F0 → everything.**
- **A** needs only F0. It uses the F0 ctx fields (`approveFacilities`, `away`, `title`, `shared`), `RecordLife.mutate`, the `Access` stub and `Approval.coverage` called by B at run time.
- **B** needs only F0. Its user editor writes the A-owned fields (`approveScope`, `away`) per the data contract in 2.4, and calls `Approval.coverage()` for warnings.
- **C** needs only F0, and uses `asText → {text, dropped}`.
- **D** codes against the F0 stubs of `handover.list` and `records.find`; the handover e2e runs after B merges.
- **E** uses the F0 `insertNew` under the lock for `sameDay`, and `Approval.stamps` for the matrix. Its stamp assertions are switched on after A merges.

Merge order: **A → B → C → D → E**. Each later stream rebases and re-runs the full suite before merging.

### 7.6 Integration, staging and production

1. Merge in order; after each merge run `npm test` (incl. static checks) and `npm run e2e -- --only <stream>`.
2. Switch on the cross-stream assertions:
   - per-type stamps (E × A);
   - handover e2e (D × B);
   - `refs.dropped` (C × B);
   - lockout clearing drafts (D × B);
   - mail on reopen and the first report (A);
   - no `Mask.apply` outside Ai.gs;
   - no raw approvals in payloads.
3. Run the full e2e, then review the shots at 390 and 360 for overflow, contrast and 44px targets.
4. Migration rehearsal on `v5-snapshot.json`: migrate → test → migrate again (no change) → unmigrate → v5 behaviour check → migrate.
5. **Staging** (1.6):
   1. Copy the DB spreadsheet and paste the code.
   2. Run `authorize_()`, then `selfTest_()`.
   3. Deploy the copy, migrate, and rehearse unmigrate and migrate.
   4. Check lock contention with two browsers.
   5. Run the real-device checklist on the trial 園's devices.
   6. Calibrate on the trial 園's real 日誌 and 週案 forms.
   7. Have the account rows checked with real accounts (or 「この人に見える範囲を見る」).
6. **Production**, as the deploying account:
   1. Paste the code.
   2. Run `authorize_()`, then `selfTest_()`.
   3. Update the deployment version (same URL).
   4. Start 「v6への更新を始める」 and wait for it to finish.
   5. Press 「毎晩の自動処理を始める」.
   6. Run 「今までの共有を調べる（まだ外しません）」, review the list, then confirm (this clears the reviewer's test shares).
   7. Confirm the checklist is clear.
7. **Definition of done for P0:**
   - all P0 tests pass and e2e has 0 errors;
   - `selfTest_` is green on staging and production;
   - the README checklists exist and their rows for the trial devices and accounts are filled in;
   - the trial forms are calibrated.

   Then the 1園・1クラス parallel trial starts, with paper still official and the P0 version frozen.

### 7.7 P1 waves and release checkpoints

| Stream | Wave 1 (built during trial weeks 1–2; released at checkpoint 1) | Wave 2 (released at checkpoint 2 or later) |
|---|---|---|
| A | P1-02 赤ペン, P1-01 full sequential review, P1-21 outbox | P1-06 incident follow-up and register (with B), P1-08 audit readiness, P1-09 per-facility routes, P1-10 parent documents, P1-27 per-class approvers |
| B | P1-14 trial/go-live, P1-13 access inventory | P1-15 transitions handover and closed facilities, P1-25 backup and privileged-change mail, P1-03 board data, P1-26 office role |
| C | P1-17 policy acknowledgement, P1-18 AI preview | P1-19 camera and file limits, P1-11 memos as references (with D) |
| D | P1-05 phone editor, P1-04 やること | P1-11 memos UI, P1-12 start from last plan, P1-24 /check |
| E | P1-23 data growth | P1-20 printer profiles and print options, P1-22 export jobs, P1-16 個別の指導計画 (largest; may slip) |

Each checkpoint release:
1. staging copy;
2. `selfTest_`;
3. migration and unmigration rehearsal;
4. trial feedback reviewed in `/feedback` and `/trial`.

Nothing is released between checkpoints, except fixes for P0 defects.

---

## 8. Out of scope / P2

### 8.1 P2 list

| Item | One-line note |
|---|---|
| 連絡帳のひとこと (S16) | Some 園 forbid AI-written parent text; revisit with a per-facility switch after the trial. |
| 発達の記録（経過記録） (S19) | Builds on P1-16 per-child data; periods differ per facility. |
| Who has the record open (S20) | 別保存 plus version-bound approvals already make concurrent edits safe. |
| 「わたしのやること」 from minutes and events (S21) | Fuzzy name matching; needs a user picker in table columns first. |
| Attendance input helper (S22 part) | I6 plus the gate cover correctness. |
| Distribution record and correction notice for parent documents (LDR-15 rest) | After P1-10 shows how 園 send notices. |
| 「読みました」 for minutes (LDR-21) | Social pressure; only after the trial and with consent. |
| Coaching log (LDR-22) | HR-sensitive; needs a corp policy setting. |
| Monthly report to 本部 (LDR-23), board summary (HQ-19) | Built on P1-03 and P1-06 data. |
| Corp template diff and adopt (HQ-13) | Not needed for a single-facility trial. |
| AI usage and cost report (HQ-14) | P0 aiLog columns and `dash.trial` capture the data. |
| Year-switch wizard (HQ-15 rest) | `promotesTo` and `pastClasses` (P0) cover visibility; the wizard is needed before April 2027 if a 園 goes live. |
| Yearly archive of records (HQ-16) | Must land before more than 3 facilities go live; the P1-23 monitor warns. |
| Disposal of records past retention (HQ-20) | Irreversible; needs double approval and legal review. |
| Good practice to corp materials (HQ-21) | Unregistered names may leak; needs preview and editing. |
| Retention and purge of AI and operation logs (SEC-14) | Conservative defaults (keep) until a purge with confirmation exists. |
| Embedding check (SEC-15) | `ancestorOrigins` is not in Firefox; low risk inside the corp domain. |
| Per-type staff visibility overrides (SEC-07) | Type defaults plus the corp switch are enough for the trial. |
| Corp switches for consult and template AI features (HQ-06) | No reviewer need; avoids settings sprawl. |
| Urgent notice path with approval afterwards (LDR-15 risk) | Policy question for the owner; P1-10's logged bypass covers it. |
| Hash-chaining of content History rows | Status entries are chained (P0); content rows are large and may be shrunk. |

### 8.2 Critic points: applied, narrowed or rejected

**Applied as written:** 2, 3, 5, 6, 7, 9, 11, 12, 13, 14, 15, 16, 17, 19, 21, 24, 25, 27, 28, 29, 30, 32, 33, 35, 36, 37 (a, c and d), 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 50, 51, 52.
- Seal and history: 1.1-6–8 and 2.7.
- Visibility and roles: 1.2.
- Drive: 1.4.
- Operations: 1.6.
- Splits: 7.2.
- Tests: 6.4.x and 6.5.

**Applied, with a choice made where the critic offered options:**
- **1 (seal the approval event):**
  - approval entries, `approvedVersion`, the reopen reason and `planSeal` are sealed;
  - snapshot rows have `rowSeal`;
  - History is chained **for status entries only**, because content rows are large and are legitimately shrunk.
- **4 (narrow the seal):** title and date columns are excluded, but the date key **inside content** stays sealed, so the document's date is still protected.
- **8 (staff structures):** any-of for several directors and leaders, one person per step, a route per custom template; per-class approvers are P1-27, as the critic suggested.
- **10 (absence):** delegation is promoted to **P0**, not to the first P1 item, because route `director` is the preset for incidents and notices.
- **18 (audit bypass):** the auditor flag is **restricted** to director, hq and admin, rather than filtering `audit.detail` through Access. Auditors need raw aiLog rows, and one rule is easier to explain.
- **20 (handover):** handover memos ship in **P0**, so `staffView='class'` stays the default.
- **22 (hq):** an `ALL` 本部 place with its own route. `hqEdit=FALSE` blocks both creating and editing facility records.
- **23 (roles):** all roles are defined (1.2). The `office` role for 事務員 is **narrowed to P1-26**, with a P0 workaround (staff with no class). A new role touches every capability check and is not needed for a 1園 trial.
- **26 (Drive limits):** `copyRequiresWriterPermission` is a setting that is **off by default**, because it would also stop staff printing a saved PDF.
- **31 (rollback):** both parts: `approveFlow` is kept **and** `Setup.unmigrateV6` ships.
- **34 (narrow sheet):** the heavy new JSON moved to 記録の内容, and `slotKey` was added. The **existing `approvals` column stays on 記録**, because list and review views need approver names without reading bodies, and moving it would break v5 rollback.
- **37b (masking scope):** instead of "mask only user-originated parts", **everything is masked except segments explicitly wrapped with `Ai.trusted`**. A prompt part added later is then masked by default, which is safer.
- **49 (feedback and measures):** a minimal version (button, sheet, `dash.trial` cards); no charts.

**Rejected:** none outright. Each point above is either applied or narrowed, with the reason given.
