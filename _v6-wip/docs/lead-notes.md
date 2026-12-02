# Lead notes for the v6 implementation (these override spec.md where they differ)

Spec: `scratchpad/v6/spec.md` (the merged, critiqued design). Code map: `scratchpad/v6/map.md`.
Lens notes with deeper detail: `scratchpad/v6/design-*.md` (consult them for wording and edge cases; the spec wins on conflicts).
Scratchpad root: `/tmp/claude-0/-home-user-testar/8fee5ed7-9c25-504d-a592-94b019ec12b1/scratchpad`.

## Scope of this round
- Build **every P0 item in spec 1.8** (A1–A10, V1–V8, I1–I6, N1–N6, H1–H6, F0). Do not build P1/P2 items.
- **Trimmed by the lead:** the History hash chain (`prevHash`/`hash` on 変更履歴 status entries, spec 1.1-7 last bullet) is **not built** (moved to P2). Do not add those columns. Everything else in 1.1-7 (snapshot sheet 確認した版 with `rowSeal`) stays.
- When the spec leaves a detail open, choose the simplest behaviour that satisfies the acceptance tests in spec 6.4/6.5 and write the choice in a short code comment.

## Who uses this (keep it in mind for every screen and message)
- 保育者: writes diaries in a 10-minute nap window on a phone or class iPad; must never lose text; must never be blocked from 下書き保存.
- 園長・主任: approve many records quickly but each approval must be a real, version-bound confirmation.
- 本部・管理者: need oversight, auditability, safe offboarding (shares revoked), and settings that explain themselves.
- All UI text is plain Japanese for non-technical childcare staff, exactly as worded in the spec where the spec gives wording.

## Owner decisions (never change)
- Privacy = notices and policy; never block or filter what users type.
- GPT is the default AI. API keys only in Script Properties (never in code, sheets, logs, client payloads).
- Records are spreadsheet rows; concurrent saves create a 別保存 copy.
- Do not put any Claude/Anthropic model identifiers in code, comments or commits. (The app's own GPT/Gemini catalog in Models.gs is fine.)
- Do not write any real person's email into code or tests; use the example-hoiku.jp test users.

## Code rules
- Server: Google Apps Script V8. Follow the existing style (IIFE-free module objects like `var Records = { ... }`, `var` / functions, `ok_` JSON responses via `api()`, `AppError(message, code, detail)`, `Db.*` helpers, `Db.withLock`).
  - **No top-level cross-file references** (GAS loads files in project order, and a manual paste can change that order): resolve other modules at call time inside functions.
  - Do not use `?.`, `??`, regex lookbehind, or class fields anywhere (server or client).
- Client (`src/*.html` parts): ES2017 at most, no `?.`/`??`/lookbehind; never write the two-character sequence `<` followed by `?` inside included html (GAS templating); every part keeps its end-marker line as its last line.
- Every new `.gs` file must be added to the Code.gs self-check module list and to the README file list; every new html part to `APP_PARTS`, `index.html` includes, and the README file list.
- Mobile first: 16px inputs, 44px touch targets, no horizontal overflow at 390px and 360px, AA contrast, crayon design tokens in styles.html, `prefers-reduced-motion` respected.
- Mail bodies never contain field text (labels + link only).

## Tests (must stay green after every step)
- Server: `cd <tree>/hoiku-ai && node dev/test-server.js` → all ✓, exit code 0.
- e2e: start `PORT=<port> node dev/server.js &` then `NODE_PATH=/opt/node22/lib/node_modules PORT=<port> node dev/e2e.js <outdir>` → 0 errors; kill the server afterwards. Never leave background servers running.
- Ports: main tree 8787; stream worktrees A 8791, B 8792, C 8793, D 8794, E 8795; review/fix agents 8799.
- Write new server tests in Japanese names like the existing ones. Prefer behaviour assertions through `g.api(...)` over internal calls.

## Git
- Commit locally with a Japanese subject in the existing style (「ほいくAI: …」) and a short Japanese body, ending with exactly these two trailer lines:
  ```
  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  Claude-Session: https://claude.ai/code/session_01CfhZNXkwMPU3muLTi8p2p7
  ```
- **Never push**, never rewrite history, never switch the main tree's branch. The lead pushes.
- Do not commit `dev/shots*` output or anything under node_modules.

## Added after F0 (binding for streams)
- F0 is commit `5ace6f7`. Read `git log 7671814..5ace6f7` messages and README section 11 (per-stream notes) to see what F0 built and left for you.
- **Every `.gs` file ends with a version line** `var GS_V_<File> = '6.0.0';` (static-checks enforces it). A new `.gs` file must also be added to `GS_FILES` in Code.gs and the README file list.
- Error messages: add codes to `ERROR_TEXT` in your own Config.gs block (`ERROR_TEXT.X = '…'`); throw `new AppError(ERROR_TEXT.X, 'X', detail)`.
- Static guards in `dev/tools/static-checks.js`: streams enable the guards they own (A: rawApprovals, recordsWrite; C: sendDeclared, maskOutsideAi) and keep allowlists exact. Any new direct read of records/bodies rows must go through Access or be added to the `recordsRead` allowlist with a reason.
- `migrate` contracts are per row: `Approval.migrate(rec, tx)`, `Access.migrate(user, tx)`, `RecordSave.backfill(rec, tx)` return a patch; `Setup.runMaintenance` owns batching.
- Public GAS entry points are `authorize()`, `selfTest()`, `migrateStep()` (aliases of the `_` versions) — keep them.
- Stream worktrees: `/home/user/wt/<A..E>` (repo root; the app is in `hoiku-ai/`), branch `v6/<A..E>`, all based on 5ace6f7. Work and commit ONLY in your stream's worktree on its branch.
- Shared-file etiquette (spec 7.3/7.4): touch only the regions your stream owns; if you must touch another stream's region, keep the change minimal and mention it in your result.
