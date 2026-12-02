# v6 作業の一時保存（途中まで）

このフォルダは、v6 の組み直しを途中で止めたときの保存です。アプリ本体（`hoiku-ai/`）は変わっていません。
続きを再開して、v6 をまとめて完成させたら、このフォルダは消します。

- 止めた日：2026-12-02
- 終わっていること：5つの領域（A 確認のしくみ／B 見える範囲・共有／C AIに送るもの／D 使いやすさ／E 書類9種類）の作成。それぞれに別の目で見直し済み（指摘あり）。
- 途中のこと：C と E の指摘の直し（1回目）を作業中に止めた。A・B・D の直しはまだ。
- このあと：直し → 5つをまとめる → まとめたものを見直し・直し → GAS一式の zip とご報告。

---

## Resume notes (for the lead)

State when paused (workflow run `wf_534baa63-7a8` stopped by request):

| Stream | Steps | Review | Fix |
|---|---|---|---|
| A approval | A-1..A-3 committed (`bbaaf07`) | done, 12 issues (3 major) | not started |
| B access/shares | B-1..B-3 committed (`85a34ec`) | done, 14 issues (2 major) | not started |
| C AI send | C-1..C-2 committed (`33a6b59`) | done, 13 issues (2 major) | fix1 cut off: partial diff saved |
| D UX | D-1..D-2 committed (`103cb46`) | done, ok=true, 12 minor | not started |
| E doc types | E-1..E-2 committed (`a4c123b`) | done, 10 issues (1 major) | fix1 cut off: partial diff saved |

The review verdicts (full issue text) are in `workflow/journal.jsonl` (`type: "result"` entries whose key maps to labels `A-review` … `E-review`).

### Files
- `streams/<S>/*.patch`: `git format-patch 5ace6f7..v6/<S>` for each stream.
- `streams/C-uncommitted-fix1.diff`, `streams/E-uncommitted-fix1.diff`: the uncommitted partial work of the interrupted fix round.
- `docs/`: spec.md, lead-notes.md, map.md, design-*.md (were in the scratchpad `v6/`).
- `workflow/streams.js`: the streams workflow script; `workflow/journal.jsonl`: its journal.

Restoring was checked on 2026-12-02: each stream's tree and uncommitted diff came back byte-identical.

### Restore in a fresh container
```bash
cd /home/user/testar && W=$PWD/_v6-wip && SP=<scratchpad>
for s in A B C D E; do git worktree add -b v6/$s /home/user/wt/$s 5ace6f7 && git -C /home/user/wt/$s am $W/streams/$s/*.patch; done
git -C /home/user/wt/C apply $W/streams/C-uncommitted-fix1.diff
git -C /home/user/wt/E apply $W/streams/E-uncommitted-fix1.diff
mkdir -p $SP/v6 && cp $W/docs/* $SP/v6/
```

### Next
1. Same container still alive: resume with `Workflow({scriptPath, resumeFromRunId: 'wf_534baa63-7a8'})`. Add a RESUMED note for `C-fix1` and `E-fix1` (the partial diff is in the worktree). Steps and reviews come from cache.
   New container: the run cache is gone. Restore as above, then run a fix workflow fed with each stream's review issues from the journal. C/E: continue from the partial diff. Then re-review until clean.
2. Task #7: merge A→B→C→D→E into `claude/blissful-einstein-3h43n1`, running npm test and e2e after each merge. Cross-stream assertions (spec 7.6 step 2), migration rehearsal, perf test, multi-lens adversarial review, and a fix loop.
   Known merge hot spots from the reviews:
   - RecordLife (A vs E hooks);
   - static-checks allowlists;
   - js_admin privacy card (C vs A);
   - RecordRead.slim (A/B/E);
   - Export.toDoc (A vs B);
   - RecordFind.makeBlocks vs Access.summary (D vs B).
3. Task #8: screenshots, push, GAS zip (with はじめに.txt), Japanese report, delete this `_v6-wip/` folder.
