# ほいくAI v6 — design notes, lens: 保育者（担任・フリー・パート）

Baseline: commit 7671814. Everything below was checked against the code (file:line under `src/` unless `dev/`). Nothing in the repo was edited.
Spec language is English; proposed UI wording is quoted in Japanese exactly as it should appear.

---

## 0. Verified facts this design relies on (beyond map.md)

| Fact | Where |
|---|---|
| `Auth.canView` = facility only; `canEdit` adds creator / editOthers / own class | Auth.gs:116-127 |
| `Templates.ensureLocked` forces `required=true` on every locked field. weekly `reflection`, monthly `reflection` are locked+required, so a **plan** can never be submitted cleanly before the week/month ends → staff learn to click 「このまま提出する」 every time (alarm fatigue; undermines any 要確認 gate) | Templates.gs:83-100, Config.gs:220, 243 |
| Submit confirm lets you skip required fields: 「このまま提出する」 | js_editor.html save(), ~line 549-556 |
| AI `missing` list lives only in `E.aiMissing`, wiped on every save (`E.aiMissing = []`) | js_editor.html save(), ~569 |
| Nothing scans text for 「要確認」; fake AI returns `missing` but no inline marker | Records.gs (none), dev/fake-ai.js:125 |
| `AppError(message, code)` has no data payload; `api()` serializes only `error`+`code` | Util.gs:6-13, Code.gs:22-43 |
| Client maps transport failures to code `NETWORK` | js_core.html:258-268 |
| No local autosave of editor content (localStorage only for theme / vibrate) | js_core.html:126-127, 361, 809, 935 |
| `/make/:type` always creates a new record; only the home today-strip links to an existing today's diary | js_editor.html route `/make/:type`; js_home.html:98-102 |
| `NAV` 「つくる」 = ホーム, 保育日誌, 週案, 保護者への連絡, ヒヤリハット, AIに相談; `/menu` renders NAV | js_core.html:743-766; js_home.html:135-144 |
| Bottom nav = ホーム / AIに相談 / さがす / メニュー (4-col grid) | js_core.html:793-798; styles.html:271-295 |
| Consult 「書類にする」 omits monthly | js_consult.html:86 |
| `Voice.startLive` auto-restarts on `onend`; no Wake Lock; errors → `Voice.help` alert modal | js_core.html:556-600, 651-661 |
| `pickFile` supports `capture` but no caller passes it; images shrunk to JPEG 2000px | js_core.html:477-517 |
| `ai.extract`: images **always** vision AI; PDFs Drive OCR then vision AI; Drive OCR helper exists (`Files.convertToText`, `ocrLanguage:'ja'`) and could OCR images too | Generate.gs:279-342 |
| `materials.save` calls AI summary unmasked whenever summary blank; client blanks summary on any text change | Master.gs:382-393; js_manage.html:620-621 |
| `Notify.returned` gated by `notifySubmit` (default FALSE) → staff get **no mail** when returned | Export.gs:682-685; Config.gs:68 |
| Incident default content sets `child` = class name, `reporter` = user name (reporter not a template field) | js_editor.html defaultContent |
| Diary has `individual` table {child, note} with free-text child | Config.gs:197 |
| `suggestRefs` already offers 前回の日誌 / 週案 / 先週の日誌 / 前回の週案 / 月案 / 前月の週案 | Records.gs suggestRefs |
| `dup` ("この内容をもとに新しく作る") deletes only the date key, copies everything else incl. 評価・反省 | js_editor.html moreMenu() |
| Deep link: app start reads `google.script.url.getLocation(loc.hash)` → `#/record/ID` works as a deep link | js_core.html App.start |
| `Utilities.computeDigest` is in dev/gas-api.json whitelist but not implemented in the strict mock | dev/gas-mock-drive.js:470 |
| Dashboard counts weekdays Mon–Fri only | Oversight.gs:320-325 |

---

## 1. The 保育者's real time, and where the app sits

Persona set: 担任 of a 2歳児 class (3 担任 share 12 children), フリー保育士 (no class), パート (延長保育・早番, low ICT confidence, sometimes shared tablet), 幼児クラス担任 (行事 heavy).

| Time | What actually happens | Today in ほいくAI | Gap / opportunity |
|---|---|---|---|
| 7:00-9:00 受け入れ | 視診, 連絡帳の確認, 保護者から口頭伝達（熱・お迎え変更）, 早番→担任へ申し送り | Nothing; diary has 「連絡・引き継ぎ」 field only | **今日の引き継ぎ** board (S5) and **ひとことメモ** (S9) |
| 9:30-11:00 午前の活動 | 散歩・製作・園庭; ヒヤリハットはここで多い | incident editor (full form, AI-first) | **30秒の速報** then finish later (S10) |
| 11:00-12:30 給食 | 食事・アレルギー対応 | – | (out of scope: 給食チェック) |
| 12:30-15:00 午睡 | 午睡チェック（0歳5分/1-2歳10分）, **記録の時間**：日誌・連絡帳・週案 | diary draft by voice → AI; 要確認 not enforced; no autosave | **日誌10分** flow (S1, S6, S9, S14), **連絡帳のひとこと** (S16) |
| 15:00-16:00 おやつ・自由遊び | – | – | – |
| 16:00-18:00 降園 | 保護者へ口頭で伝える（けが・体調） | incident `parentContact` required but nothing reminds | todo 「保護者への連絡を記録」 (S8, S10) |
| 18:00-20:00 延長保育 | 合同保育, パートが他クラスの子を見る; 申し送りが命 | can read all diaries today (but reviewer wants class scope) | handover board must survive class scoping (S5) |
| 木・金 | 来週の週案 (締切 金曜が多い), 今週の振り返り | weekly AI from 先週の日誌; reflection required at plan time | **2段階**（計画→振り返り）(S2), 前回から作る (S12), due list (S8) |
| 20日〜月末 | 月案, 0-2歳 **個別の指導計画**（子どもの数だけ）, 月の振り返り, 園だより原稿 | monthly unreachable for most roles (only staff tile); no per-child plan type | hub (S3), 個別の指導計画 (S15), due list (S8) |
| 行事前 | 行事計画の分担, 保護者向け案内 | event → notice auto | parent-doc distribution guard (S18) |

Non-goals (state explicitly in README so staff don't expect them): 午睡チェック表（SIDS の見守りはリアルタイムの確実さが要るので紙・センサーで）, 登降園・出席簿（既存の ICT システム）, 保護者が見る連絡帳アプリそのもの（アクセスは組織内のみ）.

---

## 2. Friction inventory (current UI, staff path)

1. Staff home has 12 tiles; NAV/menu shows only 4 doc types; monthly/newsletter/event/minutes/custom are tile-only or consult-only (reviewer #4). A staff member who hides a tile in `/prefs` loses the type entirely.
2. `/make/diary` from tile/menu ignores an existing diary for the same class/day → duplicates with 複数担任.
3. Submitting a weekly plan always complains about 評価・反省 (locked+required) → 「このまま提出する」 becomes muscle memory.
4. AI's 「確かめてください」 disappears after the first save; inline 「（要確認：…）」 text is not highlighted, not counted, not blocking, and prints on paper.
5. iPhone screen auto-locks (30s-1min) during dictation → recognition/recording stops. iOS tab eviction while switching apps (e.g. to the 連絡帳 app) loses unsaved input. No autosave.
6. Mic unavailable in Sites iframe → an alert modal; the reliable path (keyboard mic) is described in text instead of being offered in-place.
7. Phone editor: soft keyboard + sticky actionbar + bottom nav leave ~1/3 of the screen; 11-field diary has no jump navigation; selects for place/category/level are 3 extra taps each on iOS wheels.
8. Returned record: one general comment; staff hunt for what to fix; no mail with defaults.
9. Copying last week's plan copies the old 評価・反省 too.
10. Photo of a handwritten memo/連絡帳 always goes to GPT/Gemini unmasked; no non-AI option.
11. 連絡帳-style per-child writing (biggest daily writing load in 0-2歳) has no support.
12. No "what is due" anywhere for staff.

---

## 3. Spec items (summary; full fields in the structured output)

| id | P | title |
|---|---|---|
| S1 | P0 | 提出前の確認：要確認・必須・AIの確認事項をサーバーで止める |
| S2 | P0 | 計画と振り返りの2段階／確認印は「確認した内容」にだけ有効 |
| S3 | P0 | 「書類をつくる」ハブ（全種類・用途別・よく使う順）とメニュー・下のメニュー |
| S4 | P0 | AIに送る前に選べる：写真・PDF・録音・資料（保存だけ／AIで） |
| S5 | P0 | 担当クラスの見える範囲と「今日の引き継ぎ」（延長保育・フリー） |
| S6 | P0 | 書きかけを失わない（端末に一時保存・電波が切れても） |
| S7 | P0 | 全種類の通し確認（E2E・偽AIの要確認・実機チェック表） |
| S8 | P1 | 「やること」：今日・今週・今月の期限をホームに |
| S9 | P1 | ひとことメモ（保育の合間に話す → 午睡に日誌の材料） |
| S10 | P1 | ヒヤリハットをその場で（30秒の速報 → 午睡で仕上げ → 降園で保護者連絡） |
| S11 | P1 | 差し戻しの直し方（項目ごとのコメント・直すところへ・再提出のひとこと・既定でメール） |
| S12 | P1 | 前回から作る（週案・月案のうつし、振り返りは空、去年の同じ月） |
| S13 | P1 | 声で入力を端末に合わせる（画面を消さない・キーボードのマイクへ） |
| S14 | P1 | スマホで書きやすい書類画面（項目へジャンプ・入力中は下のメニューを隠す・選択はチップ） |
| S15 | P1 | 個別の指導計画（0〜2歳児）を新しい書類に・クラス全員分を順に下書き |
| S16 | P1 | 連絡帳のひとこと（個別の記録から保護者向けの短い文） |
| S17 | P1 | 同じ日・同じクラスの日誌を2つ作らない |
| S18 | P1 | 保護者に出す書類は「確認前」と分かる |
| S19 | P2 | 発達の記録（経過記録） |
| S20 | P2 | いま開いている人の表示 |
| S21 | P2 | 会議・行事で決まった「わたしのやること」 |
| S22 | P2 | 園ごとの保育日・締切の設定と出欠の入力補助 |

Order of implementation: S1+S2 together (they share the readiness/fingerprint core) → S5 (before S15/S16, which add per-child data) → S3 → S4 → S6 → S7 continuously → P1.

---

## 4. Item details

### S1 (P0) 提出前の確認
**Server**
- `Config.gs`: `var CHECK_MARK_RE = /[（(]\s*要確認[^）)]{0,80}[）)]|要確認[：:]/;` — canonical marker 「（要確認：○○）」. Unify Generate.gs:11 and the incident guide (Config.gs:338 「（要確認）」) to the canonical form. `Generate.draft` normalizes AI variants (「要確認」 without brackets, 「確認が必要」) to the canonical marker before returning.
- `Records.readiness(rec, tpl, content, stage)` → `{ ok, items: [{ key, label, reason: 'empty'|'mark'|'aiCheck', text }] }`.
  - `empty`: required fields, skipping `stage:'review'` fields while the record is in stage `plan` (S2).
  - `mark`: any string or table cell matching `CHECK_MARK_RE`.
  - `aiCheck`: entries in new column `checks` (json `[{ id, text, field, done, doneBy, doneAt }]`) with `done !== true`.
- `AppError(message, code, detail)`; `api()` adds `detail` to the error JSON; client `AppErr` keeps `.detail`.
- `setStatus('submit')` (and `save` with `submit`) run `readiness` inside `Db.withLock`; failure → `AppError('まだ提出できません。…', 'NOT_READY', { items })`.
- `records.save` accepts `aiChecks: [text]` → merged into `checks` (dedupe by text). New API `records.check { id, checkId, done }` (no version bump, locked).
- `Records.get` returns `readiness` and `checks`.

**Client (js_editor.html)**
- After `renderFields`, fields whose value matches the marker get `.needs-check` (orange ring + chip 「要確認」 next to the label). The marker text inside the input is left as-is so staff see what to fix.
- Header: chip 「要確認 2か所」 → each tap scrolls to the next marked field.
- The transient 「確かめてください」 notice becomes a persistent card 「AIからの確認（あと2つ）」 with one checkbox per item: 「確かめた」.
- Submit: local readiness (same rules) → if not ok, sheet 「提出の前に、ここだけ確かめてください」:
  - mark: 「『子どもの姿』に「要確認」が残っています。確かめて、文を直してください。」 [この項目へ]
  - empty: 「『出欠』がまだ書かれていません。なければ「なし」と書けます。」 [この項目へ]
  - aiCheck: 「AIからの確認：欠席の理由」 [確かめた]
  - **No** 「このまま提出する」. 「下書き保存」 is never blocked.
- print.html: when content has markers, the screen banner 「要確認が残っています」 and the marker highlighted (on paper too, so it cannot pass silently).

**Tests**: see structured output.

### S2 (P0) 2段階＋確認は内容に結びつく
- `DOC_TYPES.weekly|monthly|event|individual.stages = ['plan','review']`; fields `stage:'review'`: weekly.reflection, monthly.reflection, event.review, individual.reflection.
- `Templates.ensureLocked` copies `stage` (and new flags `fresh`, `handover`) from the standard field onto the saved template field; the template editor gets 「振り返りで書く項目」 checkbox for non-locked fields.
- New record columns: `stage` ('plan'|'review'|''), `checks` (S1). Approval entries gain `{ stage, fp, version }`.
- Fingerprint: `U.digest(obj)` = base64 SHA-256 (Utilities.computeDigest) of stable-stringified values of the stage's fields; plan fp = fields without `stage:'review'`; review fp = all fields.
- One rule function `Records.afterContentChange(existing, oldContent, newContent, ctx)` called by `writeExisting`, `applyCopy`, `restoreFields`:
  - changed plan-stage field and status ∈ {submitted, approved} → status `draft`, stage `plan`, plan approvals no longer live. Exception: approver edit while `submitted` keeps `submitted` (赤ペン) and is recorded for S11.
  - only review-stage fields changed and plan approved → stage `review`, status `draft`; plan approval stays live.
  - approved and anything changed by anyone (approvers included) → back to draft for that stage.
- "Live stamps" = approve entries whose `fp` equals the current fp for their stage; computed in `Records.get` (`out.stamps`) and used by editor header, print.html `stampsHtml` (rows 「計画」「振り返り」 for 2-stage), `Exporter.writeRecord`, CSV 「確認した人」. List view keeps status gate.
- Not-approved prints show a 「確認前」 mark in the stamp area.
- Staff UI: approved record → fields read-only, button 「直す（もう一度確認を受けます）」 → confirm 「確認済みの書類です。直すと確認印が外れ、もう一度提出が必要になります。」 (approvers get the same). 2-stage after plan approval: plan fields read-only with 「計画を直す」, review fields editable inside a card 「週の終わりに：評価・反省を書いて『振り返りを提出』」; submit label 「振り返りを提出」; chip text 「計画：確認済み」「振り返り：下書き」.
- Monthly gets the same helper as weekly: 「今月の週案・日誌から評価・反省を書く」.
- Migration: existing approve entries without `fp` are live iff `entry.at >= record.contentAt`; first content change stamps fps.

### S3 (P0) 書類をつくる hub
- `DOC_GROUPS` constant (js_core.html) — single source for hub, NAV, consult 「書類にする」, `/records` filter order, `/templates` order:
  - 「毎日の記録」: diary, incident
  - 「計画」: weekly, monthly, individual (S15)
  - 「保護者へ」: notice, newsletter
  - 「行事・会議」: event, minutes
  - 「園の書式」: custom + each `custom` template visible to the user listed by its own name (e.g. 「延長保育日誌」「保健日誌」) → `/make/custom?templateId=…`
  - 「まよったら」: consult 「何を書くか相談する」
- Top row 「よく作る書類」: up to 4 types by the user's own count in the last 60 days (from `home.counts.mine`), role defaults when empty.
- Card badges: 「下書き 2」, due flag from S8 (「今週まだ」), 「前回 11/28」.
- Route `/make` (title 「書類をつくる」) in js_editor.html; `/make/:type` honors `?templateId=`.
- NAV group 「つくる」: ホーム, 書類をつくる, 保育日誌, ヒヤリハット, AIに相談. Bottom nav 5 columns: ホーム / つくる / AIに相談 / さがす / メニュー (add `--crayon-5`, grid `repeat(5,1fr)`, ≥44px).
- Home tile `make` 「書類をつくる」 sub 「日誌・計画・おたより・報告…すべての書類」 added to every role's `DEFAULT_TILES` (staff/leader position 1; director/hq/admin within first 3).
- `Records.counts` adds `mine: { docType: { n60, last, drafts } }`.

### S4 (P0) AIに送る前に選べる
- `ai.extract` takes `mode: 'ocr'|'ai'`. Images with `ocr` → `Files.convertToText(blob, DOC)` (Drive OCR, no third-party AI). PDFs: Drive OCR; vision AI only when `mode:'ai'`. Office/text unchanged.
- Chooser sheet after picking a photo/PDF (editor 写真・ファイル, consult attach, materials):
  - Title 「この写真・PDFをどう読みますか」
  - 「文字だけ読む（AIに送らない）」 sub 「法人のGoogleドライブの中で文字を読み取ります。印刷された文字に向いています。」
  - 「AIで読む（手書きに強い）」 sub 「写真はそのままAIの会社（GPT・Gemini）に送られます。名前の置き換えはされません。顔や名前が写っていないか確かめてください。」
  - Remember last choice per device (localStorage, try/catch).
  - If OCR yields < 20 chars: 「文字をうまく読み取れませんでした。『AIで読む』を選ぶと読めることがあります。」
- Recording/録音ファイル: first use per device → 「録音した声は、そのままAIの会社に送って文字にします（名前の置き換えはされません）。」 [わかりました] [やめる]. 「話して入力」 notice: 「『話して入力』は、端末（Google・Apple）の音声認識を使います。」
- Materials: buttons [保存する] (no AI; summary = editable field or first 120 chars) and [AIで要約して保存] (Mask.build([facilityId]) → apply → restore). Overlay texts 「保存しています…」 / 「AIで要約しています（名前は記号に置き換えて送ります）…」. Payload flag `aiSummary:true`.
- Log attribution: `ai.extract`, `ai.refine`, `ai.transcribe` use the server-side facility (`ctx.facilityId` or the asserted facility), never an unchecked client id.

### S5 (P0) 見える範囲と今日の引き継ぎ
- `DOC_TYPES[*].scope`: `'class'` for diary, weekly, monthly, individual, growth; `'facility'` for notice, newsletter, event, minutes, incident (園全体で再発防止を学ぶため), custom (template flag `scope`, default facility).
- `Auth.canView`: facility in scope AND (role ∈ leader/director/hq/admin OR scope facility OR createdBy me OR classId ∈ classIds OR classIds === '*').
- `users.classIds = '*'` → 「すべてのクラス（フリー・延長保育）」 in the user editor.
- Every read path uses canView per record (list, get, print, history, trash, export collect/listRows, refs asText, suggestRefs, search, memos).
- `Records.handover(p, ctx)` / API `handover.list`: today's and yesterday's diaries in the user's facility → only fields flagged `handover:true` (diary.contact 「連絡・引き継ぎ」) plus memos of kind `handover` (S9). Returns `{ classId, className, date, text, by, at, recordId? }` (recordId only when canView). Route `/handover` 「今日の引き継ぎ」, home card for staff, empty state 「今日の引き継ぎはまだありません」.

### S6 (P0) 書きかけを失わない
- `Draft` module in js_core.html: key `hoiku-draft:<email>:<recordId | new:<docType>:<classId>:<date>>`, value `{ content, input, aiChecks, baseVersion, at }`. Save on input (debounce 1.5s), `visibilitychange:hidden`, `pagehide`. Clear on successful save/submit. Expire 72h; keep at most 10 per user.
- On opening a new/existing record with a newer local draft: card 「この端末に、保存していない書きかけがあります（12/01 13:20）」 [書きかけを戻す] [すてる]. Restored saves still send the draft's `baseVersion` → existing 別保存 protects others' edits.
- `NETWORK` on save → dialog 「保存できませんでした（電波が弱いようです）。書いた内容はこの端末に残っています。電波のよい場所で、もう一度『保存』を押してください。」 [もう一度保存する].
- Admin setting `localDrafts` (default TRUE); help text 「共有の端末では、保存すると書きかけは端末から消えます。」

### S7 (P0) 全種類の通し確認
- dev/fake-ai.js: diary attendance returns 「在籍12名／出席11名／欠席1名（要確認：欠席の理由）」; table cells can carry markers; `missing` still returned.
- dev/test-server.js loop over every `DOC_TYPES` key: save (as staff) → readiness → submit → approve (leader; director for leader-created) → `export.record` pdf/docx/gdoc/drive → output contains every required field label and live stamps; edit after approve → stamps gone in export.
- dev/e2e.js section 「書類ぜんぶ（スマホ・先生）」: for each type, open from `/make` hub card → fill via fake AI → fix 要確認 → save → submit; leader approves on tablet; print `mode=sheet` screenshot `print_<type>_sheet` with no horizontal overflow; shots `phone_make_<type>`.
- README 「園で使う前の確かめ（実機）」 checklist: iPhone Safari (タブ／ホーム画面に追加), Android Chrome, Google サイト埋め込み × {話して入力, 録音, 録音ファイル, 写真（カメラ）, A4印刷100%, iPhoneでPDF}; expected result per row; record results in 操作記録 via a 「確かめた」 button in /help? (keep manual).

### S8 (P1) やること
- `Todo.list(ctx, today)` (Records.gs or new Todo.gs), API `home.todo`. Rules in Config.gs `DUE_RULES`:
  - diary per own class per 保育日 (Mon–Fri default; S22) → 「うさぎ組の今日の日誌」 due today; up to 3 missed days → 「きのう（11/30）の日誌がまだです」.
  - weekly: from Thursday 「来週（12/8〜）の週案」 due Friday; from Friday 「今週の週案の振り返り」 due next Monday.
  - monthly: from 20th 「1月の月案」 due 25th; last 5 days 「12月の月案の振り返り」 due 3rd.
  - individual (S15): 「1月の個別の指導計画（あと8人）」 due 25th.
  - own incidents in draft → 「書きかけのヒヤリハット（12/01 10:30 園庭）」 due today; incidents with empty parentContact → 「保護者への連絡を記録してください」.
  - own returned; own drafts with 要確認.
- Home: 「やること」 list replacing the class part of today-strip; max 6 + 「ほかに3件」 → `/todo`. Due labels 「今日まで」「金曜まで」「12/25まで」「2日すぎています」 (warn color, never red alarm). Done items vanish (submitted counts as done).

### S9 (P1) ひとことメモ
- Table `memos` (sheet 「メモ」, part month): id, facilityId, classId, date, at, email, name, text, kind ('memo'|'handover'), usedIn, deleted.
- APIs `memos.add`, `memos.list`, `memos.delete` (own). Class-scoped like diary.
- Home card 「ひとことメモ（話すだけ）」 → sheet: class select, big mic, textarea, checkbox 「引き継ぎにも出す」, [残す]; toast 「メモを残しました。午睡のときに日誌の材料になります。」
- `suggestRefs(diary)` adds `{ kind:'memo', ids, label:'今日のメモ（3件）', checked:true }`; `Generate.resolveRefs` handles `memo` (masked like other refs).

### S10 (P1) ヒヤリハットをその場で
- New incident on phone opens 「まず残す」 mode: いつ (now), どこ (INCIDENT_PLACES chips), けがの程度 (3 chips), 何があった（big mic + textarea), [まず残す] → `records.save` draft without AI. After save: 「続きは落ち着いてから（午睡のときなど）書けます。」 and todo item.
- If 「受診が必要なけが」: 「園長・主任にすぐ口頭で伝えてください。」 + [メールでも知らせる] → `records.alert` → `Notify.urgent` (setting `notifyIncidentUrgent` TRUE).
- Completion: 「AIで報告書にする」 fills cause/prevention etc. with 要確認 where unknown (S1 gate applies).
- parentContact quick fill: [お迎えのときに口頭で伝えた] → 「12/01 17:40 担任（先生 一郎）がお迎えのときに口頭で説明」 (editable).

### S11 (P1) 差し戻しの直し方
- Return entry gains `fields: [{ key, text }]`, `version`. Approver UI 「この項目にコメント」 (leader-lens dependency).
- Staff: header 「主任 美香さんから差し戻されました（12/01 15:10）」 + 「直すところ 2か所」 chips; per-field note (ばんそうこう style) under the label; auto 「直しました」 when the field changed after the return (server `get().returnNotes[].fixed` from History after return `at`).
- 「直して再提出」 sheet lists 「直したところ」 + optional 「ひとこと（任意）」 → stored as approvals entry `type:'resubmit'`.
- Approver 赤ペン edits while submitted → staff sees 「主任 美香さんが直したところ（2か所）」 with before/after from History.
- Mail: new setting `notifyReturn` default TRUE; body includes 「直すところ：子どもの姿、健康・安全」 and deep link `<appUrl>#/record/<id>`.

### S12 (P1) 前回から作る
- Field flag `fresh:true` = cleared on copy: weekly reflection, days; monthly lastMonth, events, reflection; event date, review; minutes summary, decisions, todo; diary attendance, children, health, reflection, individual.
- 「この内容をもとに新しく作る」 respects `fresh` and advances the period (weekly +7 days, monthly +1 month).
- New weekly/monthly with a previous plan: card 「前回の週案から始める」 → [先週の日誌をふまえてAIで下書き] (draft with refs, no input needed) / [前回の週案をうつして自分で直す].
- `suggestRefs(monthly)` adds 「去年の12月の月案（うさぎ組）」 (same class, same month last year), unchecked.

### S13 (P1) 声で入力
- Screen Wake Lock during Voice sessions (`navigator.wakeLock.request('screen')`, released on stop; ignore if unsupported).
- Unsupported/blocked mic → no alert: focus the textarea and a coach bubble 「キーボードのマイクを押して話してください」 (+ 「別のタブで開く」 when inside an iframe). `Voice._liveBroken` persisted per device.
- `/help` card 「この端末で使える入力」: 話しながら文字になる ○/× ・ 録音して文字にする ○/× ・ キーボードのマイク ○.
- Recording: remaining time in recbar 「あと1分」 from 9:00; file limit 20MB with 「長い録音は分けて読み込んでください」.

### S14 (P1) スマホの書類画面
- Sticky jump chips under the header (済／要確認／必須まだ／AI states, text labels not color only).
- `html[data-typing]` while a field has focus on <1024px → hide `.bottomnav`; actionbar shows [保存] [完了].
- `select` with ≤8 options → radio chips on phone (incident place/category/level, notice kind, minutes kind).
- New-record panel: 「参考：前回の日誌・週案（変える）」 one-liner; 「AIへの追加のお願い」 stays collapsed.
- Persistent 「保存しました 13:24」 in the actionbar.
- e2e at 390px (iPhone 13) and 360px (Galaxy).

### S15 (P1) 個別の指導計画
- `DOC_TYPES.individual` label 「個別の指導計画」, perClass, perChild, dateKey month, stages, scope class. Fields: month (req, locked), child (type `child`, req, locked), lastMonth 「前月の姿」 (req), aim 「ねらい」 (req, locked), contents 「内容（養護・教育）」 (req, locked), support 「保育者の援助・配慮」 (req), health 「健康（食事・睡眠・排泄）」, family 「家庭との連携」, reflection 「評価・反省」 (stage review, req, locked). Guide: 0-2歳児の発達の個人差, 事実ベース, 肯定的.
- Record column `childId`; title 「うさぎ組 山田 はな 1月の個別の指導計画」.
- Field type `child` and table column type `child` (diary individual.child) → `<input list>` with class children; stores name + hidden childId.
- API `children.ofClass { classId }` (canView class) → [{ id, name, nickname }].
- suggestRefs(individual): previous month's plan for the child; this month's diary individual rows for that child only (childId or name/nickname match) as one text ref 「今月の日誌の個別の記録（はなちゃん・9件）」.
- Class bulk screen `/individual?classId&month`: list children with 「作成済み／まだ」, [まだの子をまとめて下書き] → client loops ai.draft + records.save per child; progress 「3/12人目を書いています…」, [止める], failures listed.

### S16 (P1) 連絡帳のひとこと
- diary `individual` table gets column `parent` 「保護者へのひとこと（連絡帳）」 with column flag `print:false`.
- Diary extra card 「連絡帳の下書き」 [個別の記録から保護者へのひとことを作る] → `ai.draft` with `purpose:'parentNotes'` → rows' `parent` filled: 2〜3文・です・ます・事実のみ・その子の楽しんでいたこと中心; per row [コピー]; [表に入れる].
- Note 「保護者に渡す前に、必ず読み直してください。」 Setting `parentNotes` (default TRUE).

### S17 (P1) 同じ日の日誌を2つ作らない
- On `/make/diary|weekly|monthly|individual` with class (+child) and date, client calls `records.find` → modal 「うさぎ組の 12/01 の日誌は、先生 二郎さんがもう作っています」 [その日誌を開く] [別に新しく作る]; same check when date/class changes.
- Server save of a new record with an existing same-slot record returns `duplicateOf` (not blocked).

### S18 (P1) 保護者に出す書類
- `DOC_TYPES.notice|newsletter.audience = 'parents'`. Setting `parentDocsNeedApproval` (default TRUE).
- Unapproved: 「連絡アプリ用にコピー」/印刷 → confirm 「まだ園長・主任の確認を受けていません。園の決まりで確認が必要なときは、先に『提出する』を押してください。」 [提出する] [このままコピーする]; logged 「確認前の保護者向け書類をコピー」. Print shows 「確認前」 mark.

### S19-S22 (P2)
- S19 発達の記録（経過記録）: per child per 期; fields 健康・人間関係・環境・言葉・表現・養護・特記; refs = child's individual plans + diary rows of the period; class bulk like S15.
- S20 presence: CacheService `edit:<id>` {email,name,at} TTL 120s; `records.ping` every 60s while visible; header 「先生 二郎さんが 3分前から開いています」.
- S21 わたしのやること: minutes `todo` rows / event `program` rows whose owner matches my name → todo items; row `done` checkbox.
- S22 facility columns `diaryDays` (例 「月火水木金」), `weeklyDue` (曜日), `monthlyDue` (日); attendance helper (在籍 from class.count, 欠席 stepper + 理由) writes the text.

---

## 5. Cross-lens dependencies / conflicts to flag
- S2 needs leader-lens rules: creator ≠ approver, approve only from `submitted`, `approveFlow=director` not downgrading, setStatus under lock.
- S5 class scope vs. peer learning and 延長保育: solved by `*` classes and the handover board; admin lens decides whether class scope is a facility setting.
- S4 respects owner decision (privacy by notice, not restriction): nothing is forbidden; staff choose; defaults lean to non-AI only where quality allows.
- S15/S16/S9 add personal data; ship after S5. Masking covers registered child names; retention policy (memos) belongs to the admin lens.
- S8/S22 deadlines differ per facility; defaults are common practice, facility overrides P2.
