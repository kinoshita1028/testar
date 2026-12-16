// アプリ本体：ログイン・ホーム・基本データ（園・クラス・職員）・権限の付与・設定。相談と書類は別ファイル。
import { trialLab } from './trial.ts';
import { Hono } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join, normalize, extname } from 'node:path';
import { type Me, hashPassword, verifyPassword, initialPassword, createSession, loadSession, dropSession, dropUserSessions, tooManyFailures, clientIp, isLeader, idleMinutes, sessionHash } from './auth.ts';
import { HttpError, bad, forbidden, notFound, type Deps, type Env, type C, str, isUuid, uuidOrNull, can, requireRole, audit, bump, readUpload, ROLE_WORDS, ROLE_LABEL } from './http.ts';
import { consultRoutes, migrateConsult } from './consult.ts';
import { knowledgeRoutes, remotePlan, rejectChildTable, migrateMaterials } from './knowledge.ts';
import { docRoutes, migrateDocs } from './docs.ts';
import { connectRoutes } from './connect.ts';
import { storageRoutes } from './storage_drive.ts';
import { featureRoutes, featuresOf, featureForPath, hasFeature } from './features.ts';
import { portalRoutes, cleanTheme } from './portal.ts';
import { loginRoutes, accountRoutes, guardPath, normEmail, userByEmail, emailTaken, EMAIL_DUP } from './accounts.ts';
import { storageInfo } from './storage.ts';
import { fiscalYearOf, todayJst, visibleWhere, extOf } from './materials.ts';
import type { Db } from './db.ts';
import { operatorRoutes, orgUsageRoutes } from './operator.ts';
import { taskRoutes } from './tasks.ts';
import { logEvent, traceOf } from './log.ts';
import { canPremium } from './usage.ts';
import { operationRoutes } from './operations.ts';
import { bizRoutes } from './biz.ts';
import { setupRoutes, setupBrief } from './setup.ts';
import { extractXlsx } from './lib/extract/xlsx.ts';
import { decodeText, parseCsv } from './lib/extract/textfiles.ts';
import { cleanText, cellText } from './lib/extract/blocks.ts';

const WEB = fileURLToPath(new URL('../web/', import.meta.url));
const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.json': 'application/json', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };
const COOKIE = 'hoiku_sid';

/** 使うほど開く機能。毎日の仕事に要るものは入れない（便利さとあそびだけ）。 */
export const UNLOCKS = [
  { key: 'play_friends', title: 'あそびばに なかまが ふえる', hint: '書類を 1 回つくる', counter: 'docs', need: 1 },
  { key: 'play_colors', title: 'おはなしに 森の色が ふえる', hint: 'AIに 3 回相談する', counter: 'consults', need: 3 },
  { key: 'pin_templates', title: 'よく使う書式を ホームに置ける', hint: '書類を 3 回つくる', counter: 'docs', need: 3 },
  { key: 'quick_questions', title: 'よく聞くことを ホームに置ける', hint: 'AIに 5 回相談する', counter: 'consults', need: 5 },
  { key: 'buddy', title: 'ホームの なかまを えらべる', hint: 'あそびばを 3 回ひらく', counter: 'plays', need: 3 },
] as const;
export function unlocksOf(me: Me) {
  const all = !!me.orgSettings.unlockAll;
  return UNLOCKS.map((u) => { const have = Number(me.counters[u.counter] ?? 0); return { key: u.key, title: u.title, hint: u.hint, need: u.need, have: Math.min(have, u.need), open: all || have >= u.need }; });
}

/* ================= これからの行事（年間計画の資料から、日付のある行をひろう） ================= */
export interface PlanEvent { date: string; name: string; person: string; note: string; materialId: string; materialTitle: string }
const NONE = '（記載なし）';
const ymd = (y: number, m: number, d: number): string | null => { const t = new Date(Date.UTC(y, m - 1, d)); return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? t.toISOString().slice(0, 10) : null; };
/** 表の 1 行（「列: 値｜列: 値」）から行事を読む。日付がはっきりしない行は、出さない。 */
export function eventFromLine(line: string, fiscalYear: number): { date: string; name: string; person: string; note: string } | null {
  const pairs = line.split('｜').map((p) => { const i = p.search(/[:：]/); return i < 0 ? null : { k: p.slice(0, i).trim(), raw: p.slice(i + 1).trim(), v: p.slice(i + 1).trim().normalize('NFKC') }; }).filter((x): x is { k: string; raw: string; v: string } => !!x && x.raw !== '' && x.raw !== NONE);
  if (pairs.length < 2) return null;
  const isDateKey = (k: string) => (/日/.test(k) && !/曜|担当|当番|数/.test(k)) || /^(いつ|予定|日程|期日)$/.test(k);
  const isMonthKey = (k: string) => /^(月|実施月|予定月)$/.test(k);
  let date: string | null = null; let dateAt = -1;
  for (let i = 0; i < pairs.length && !date; i++) {
    const { k, v } = pairs[i]!; if (!isDateKey(k)) continue;
    let m: RegExpExecArray | null;
    if ((m = /(\d{4})\s*[年\/\-.]\s*(\d{1,2})\s*[月\/\-.]\s*(\d{1,2})/.exec(v))) date = ymd(+m[1]!, +m[2]!, +m[3]!);
    else if ((m = /令和\s*(\d{1,2}|元)\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/.exec(v))) date = ymd(2018 + (m[1] === '元' ? 1 : +m[1]!), +m[2]!, +m[3]!);
    else if ((m = /^(\d{1,2})\s*月\s*(\d{1,2})\s*日/.exec(v) ?? /^(\d{1,2})\s*\/\s*(\d{1,2})(?!\d|\s*\/)/.exec(v))) date = ymd(+m[1]! >= 4 ? fiscalYear : fiscalYear + 1, +m[1]!, +m[2]!);
    else if ((m = /^(\d{1,2})\s*日?$/.exec(v))) {       // 「月」と「日」が別の列のとき
      const mo = /^(\d{1,2})\s*月?$/.exec(pairs.find((x) => isMonthKey(x.k))?.v ?? '');
      if (mo) date = ymd(+mo[1]! >= 4 ? fiscalYear : fiscalYear + 1, +mo[1]!, +m[1]!);
    }
    if (date) dateAt = i;
  }
  if (!date) return null;
  const rest = pairs.filter((_, i) => i !== dateAt && !isMonthKey(pairs[i]!.k) && !/曜/.test(pairs[i]!.k));
  const person = rest.find((x) => /担当|係|責任者|リーダー/.test(x.k))?.raw ?? '';
  const note = rest.find((x) => /備考|メモ|場所|持ち物|注意/.test(x.k))?.raw ?? '';
  const name = (rest.find((x) => /行事|内容|予定|名称|項目|活動|イベント|件名|できごと|タイトル/.test(x.k)) ?? rest.find((x) => !/担当|係|責任者|リーダー|備考|メモ|場所|持ち物|注意|時間|時刻|列目/.test(x.k) && !/^\d/.test(x.v)))?.raw ?? '';
  if (!name) return null;
  return { date, name: name.slice(0, 60), person: person.slice(0, 40), note: note.slice(0, 80) };
}
/** きょうから days 日先までの行事を、日付の順に（同じ日・同じ名前は 1 つに）。 */
export function upcomingEvents(chunks: { materialId: string; title: string; fiscalYear: number | null; body: string }[], today: string, days = 42, max = 8): PlanEvent[] {
  const until = new Date(Date.parse(today + 'T00:00:00Z') + days * 86400000).toISOString().slice(0, 10);
  const out: PlanEvent[] = []; const seen = new Set<string>();
  for (const c of chunks) {
    const inTitle = /(\d{4})\s*年度/.exec(c.title.normalize('NFKC')) ?? null; const reiwa = /令和\s*(\d{1,2}|元)\s*年度/.exec(c.title.normalize('NFKC'));
    const fy = c.fiscalYear ?? (inTitle ? +inTitle[1]! : reiwa ? 2018 + (reiwa[1] === '元' ? 1 : +reiwa[1]!) : fiscalYearOf(today));
    for (const line of c.body.split('\n')) {
      if (!line.includes('｜')) continue;
      const e = eventFromLine(line, fy); if (!e || e.date < today || e.date > until) continue;
      const key = e.date + '|' + e.name; if (seen.has(key)) continue; seen.add(key);
      out.push({ ...e, materialId: c.materialId, materialTitle: c.title });
    }
  }
  return out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)).slice(0, max);
}

/* ================= 表（Excel・CSV・貼り付け）からの取り込み：職員とクラス ================= */
export type ImportKind = 'users' | 'classes';
export interface RawRow { where: string; cells: string[] }
export interface ImportRow { where: string; status: 'add' | 'update' | 'skip' | 'error'; message: string; show: Record<string, string>; data: Record<string, unknown> | null }
const HEADS: Record<ImportKind, [string, RegExp][]> = {
  users: [['name', /^(名前|氏名|職員名|職員氏名|なまえ|お名前|name)$/], ['loginId', /^(ログインid|ログイン|ログイン名|id|ユーザーid|ユーザid|アカウント|loginid|login)$/], ['role', /^(役割|役職|職種|職名|権限|role)$/],
    ['nursery', /^(園|園名|所属|所属園|保育園|保育園名|施設|施設名|勤務園|勤務先)$/], ['classes', /^(クラス|クラス名|担当クラス|担任クラス|組|担当)$/]],
  classes: [['nursery', /^(園|園名|所属|所属園|保育園|保育園名|施設|施設名)$/], ['name', /^(クラス|クラス名|クラスの名前|組|組名)$/], ['age', /^(年齢|年令|歳児|何歳児|対象年齢|年齢区分|学年)$/],
    ['headcount', /^(人数|園児数|在籍|在籍数|在籍人数|在籍児数|子どもの人数|児童数|定員)$/], ['staff', /^(担任|担任名|担当|担当者|職員|保育者|クラス担任)$/], ['fiscalYear', /^年度$/]],
};
const FALLBACK: Record<ImportKind, string[]> = { users: ['name', 'loginId', 'role', 'nursery', 'classes'], classes: ['nursery', 'name', 'age', 'headcount', 'staff'] };
export const IMPORT_LABEL: Record<string, string> = { name: '名前', loginId: 'ログインID', role: '役割', nursery: '園', classes: 'クラス', age: '年齢', headcount: '人数', staff: '担任', fiscalYear: '年度' };
const normHead = (s: string) => s.normalize('NFKC').replace(/[\s　]+/g, '').replace(/[（(][^）)]*[）)]/g, '').replace(/[:：*※]+$/, '').toLowerCase();
const squash = (s: string) => s.normalize('NFKC').replace(/[\s　]+/g, '');
const ROLE_MORE: Record<string, string> = { ...ROLE_WORDS, 保育教諭: 'staff', 担任: 'staff', パート: 'staff', 非常勤: 'staff', スタッフ: 'staff', 保育補助: 'staff', 副主任: 'chief', 主幹: 'chief', 主幹保育教諭: 'chief', 副園長: 'chief', 施設長: 'director', 園長先生: 'director', 理事長: 'hq', 事務局: 'hq', 本部職員: 'hq', 法人本部: 'hq' };
const splitNames = (s: string) => s.split(/[・、,，\/／\n]+/).map((x) => x.trim()).filter(Boolean);

/** ファイル（.xlsx / .csv / .txt）か、貼り付けた文字を、行の並びにする */
export function readTable(input: { bytes: Uint8Array; filename: string } | { text: string }): RawRow[] {
  const fromText = (text: string): RawRow[] => parseCsv(cleanText(text)).map((r, i) => ({ where: `${i + 1} 行目`, cells: r.map(cellText) })).filter((r) => r.cells.some(Boolean));
  if ('text' in input) return fromText(input.text.slice(0, 400_000));
  const ext = extOf(input.filename);
  if (ext === 'xls') throw bad('古い形式の Excel（.xls）は読めません。Excel で開いて「名前を付けて保存」から .xlsx にして、もう一度えらんでください。');
  if (ext === 'csv' || ext === 'txt' || ext === 'tsv') { try { return fromText(decodeText(input.bytes).text); } catch { throw bad('このファイルの文字を読めませんでした。Excel で開いて「CSV UTF-8」か .xlsx で保存し直してください。'); } }
  if (ext !== 'xlsx') throw bad('Excel（.xlsx）か CSV（.csv）のファイルをえらんでください。');
  let blocks; try { blocks = extractXlsx(input.bytes).blocks; } catch { throw bad('この Excel ファイルは開けませんでした。パスワードが付いていないか、こわれていないかを確かめてください。'); }
  const rows: RawRow[] = []; let sheet = '';
  for (const b of blocks) {
    if (b.kind === 'heading') { sheet = b.text; continue; }
    if (b.kind === 'para') { const cells = b.text.split(' ｜ ').map((x) => x.trim()); if (cells.length >= 2) rows.push({ where: sheet, cells }); continue; }
    rows.push({ where: `${sheet}の見出し`, cells: b.header.map((h) => (/^\d+列目$/.test(h) ? '' : h)) });
    for (const r of b.rows) rows.push({ where: `${sheet} ${r.n} 行目`, cells: r.cells });
  }
  return rows;
}
/** 見出しの行をさがして、列の意味を決める。見つからなければ「左から決まった順」として読む。 */
export function mapColumns(kind: ImportKind, rows: RawRow[]): { headerFound: boolean; columns: string[]; records: { where: string; rec: Record<string, string> }[] } {
  const match = (cells: string[]) => cells.map((c) => HEADS[kind].find(([, re]) => re.test(normHead(c)))?.[0] ?? '');
  const records: { where: string; rec: Record<string, string> }[] = []; let cols: string[] | null = null; let headerFound = false; const used = new Set<string>();
  for (const r of rows) {
    const m = match(r.cells); const hits = new Set(m.filter(Boolean));
    if (hits.size >= 2 && hits.has('name')) { cols = m.map((k, i) => (k && m.indexOf(k) === i ? k : '')); headerFound = true; cols.filter(Boolean).forEach((k) => used.add(k)); continue; }   // シートごとに見出しがあってもよい
    if (!cols) { cols = FALLBACK[kind].slice(); cols.forEach((k) => used.add(k)); }
    const rec: Record<string, string> = {}; cols.forEach((k, i) => { if (k) rec[k] = (r.cells[i] ?? '').trim(); });
    if (Object.values(rec).some(Boolean)) records.push({ where: r.where, rec });
  }
  return { headerFound, columns: (headerFound ? HEADS[kind].map(([k]) => k) : FALLBACK[kind]).filter((k) => used.has(k)), records };
}

/** 園・クラス・職員を登録する共通の手順（画面からも、取り込みからも、提供元の道具からも同じものを使う） */
export function makeBasics(db: Db, now: () => Date) {
  const fyNow = () => fiscalYearOf(todayJst(now()));
  const saveClass = async (me: Me, id: string | null, b: any) => {
    const name = str(b.name, 40); if (!name) throw bad('クラスの名前を入れてください。');
    const nurseryId = me.role === 'hq' ? uuidOrNull(b.nurseryId) : me.nurseryId; if (!nurseryId || !can.manageClass(me, nurseryId)) throw forbidden();
    if (!(await db.one('select 1 as x from nurseries where org_id = $1 and id = $2', [me.orgId, nurseryId]))) throw notFound();
    const fy = Number(b.fiscalYear) || fyNow(); const head = Math.max(0, Math.min(200, Math.round(Number(b.headcount)) || 0));
    const staffIds: string[] | null = Array.isArray(b.staffIds) ? b.staffIds.filter(isUuid) : null;
    return db.tx(async (t) => {
      let row;
      if (id) { row = await t.one('update classes set name = $3, age = $4, headcount = $5 where org_id = $1 and id = $2 and nursery_id = $6 returning id', [me.orgId, id, name, str(b.age, 20), head, nurseryId]); if (!row) throw notFound(); }
      else row = await t.one('insert into classes (org_id, nursery_id, name, age, headcount, fiscal_year, sort) values ($1,$2,$3,$4,$5,$6,(select coalesce(max(sort),0)+1 from classes where org_id = $1 and nursery_id = $2)) returning id', [me.orgId, nurseryId, name, str(b.age, 20), head, fy]);
      if (staffIds) {   // 担任の指定がないとき（取り込みで列がないとき）は、いまの担任をそのままにする
        await t.q('delete from class_staff where class_id = $1', [row.id]);
        for (const uid of staffIds) await t.q(`insert into class_staff (org_id, class_id, user_id) select $1, $2, u.id from users u where u.id = $3 and u.org_id = $1 and u.nursery_id = $4 on conflict do nothing`, [me.orgId, row.id, uid, nurseryId]);
      }
      return row.id as string;
    });
  };
  const createUser = async (me: Me, b: any) => {
    const name = str(b.name, 40), loginId = str(b.loginId, 40).toLowerCase(), role = str(b.role, 20);
    if (!name) throw bad('名前を入れてください。');
    if (!/^[a-z0-9._-]{3,40}$/.test(loginId)) throw bad('ログインID は、半角の英数字 3 文字以上で入れてください（例：yamada.hana）。');
    if (!['hq', 'director', 'chief', 'staff'].includes(role)) throw bad('役割を選んでください。');
    const nurseryId = role === 'hq' ? null : me.role === 'hq' ? uuidOrNull(b.nurseryId) : me.nurseryId;
    if (role !== 'hq' && !nurseryId) throw bad('所属する園を選んでください。');
    if (!can.manageUser(me, { role, nurseryId })) throw forbidden();
    if (nurseryId && !(await db.one('select 1 as x from nurseries where org_id = $1 and id = $2', [me.orgId, nurseryId]))) throw notFound();
    if (await db.one('select 1 as x from users where org_id = $1 and login_id = $2', [me.orgId, loginId])) throw bad(`ログインID「${loginId}」は、もう使われています。`, 'DUPLICATE');
    const email = normEmail(b.email);   // 任意。入れておくと、メール＋パスワード、Google、Microsoft でも入れる
    if (str(b.email, 254) && !email) throw bad('メールアドレスの形を確かめてください（例：name@example.jp）。');
    if (email && (await emailTaken(db, email, null))) throw EMAIL_DUP();
    const pw = initialPassword();
    const u = await db.one('insert into users (org_id, login_id, name, role, nursery_id, pw_hash, email, tier) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id', [me.orgId, loginId, name, role, nurseryId, await hashPassword(pw), email || null, me.role === 'hq' && b.tier === 'premium' ? 'premium' : 'standard']);
    for (const cid of (Array.isArray(b.classIds) ? b.classIds.filter(isUuid) : [])) await db.q(`insert into class_staff (org_id, class_id, user_id) select $1, c.id, $3 from classes c where c.id = $2 and c.org_id = $1 and c.nursery_id = $4 on conflict do nothing`, [me.orgId, cid, u.id, nurseryId]);
    await audit(db, me, 'user_create', u.id, { role });
    return { id: u.id as string, name, loginId, initialPassword: pw };
  };

  /** 取り込みの下見：どの行を登録し、どの行をとばすか（理由つき）。まだ何も保存しない。 */
  const planImport = async (me: Me, kind: ImportKind, raw: RawRow[], opts: { fiscalYear?: number; nurseryId?: string | null } = {}) => {
    if (kind === 'users' ? !(me.role === 'hq' || me.role === 'director') : !(me.role === 'hq' || isLeader(me))) throw forbidden();
    if (raw.length > 2000) throw bad('行が多すぎます（2000 行まで）。ファイルを分けてください。');
    const { headerFound, columns, records } = mapColumns(kind, raw);
    const fy = Number(opts.fiscalYear) || fyNow();
    const nurseries = await db.q<{ id: string; name: string }>('select id, name from nurseries where org_id = $1 order by sort, name', [me.orgId]);
    const fallbackNursery = me.role === 'hq' ? nurseries.find((n) => n.id === opts.nurseryId) ?? null : nurseries.find((n) => n.id === me.nurseryId) ?? null;
    const findNursery = (word: string): { id: string; name: string } | null | 'other' => {
      const w = squash(word);
      if (me.role !== 'hq') { const own = nurseries.find((n) => n.id === me.nurseryId) ?? null; return !w || !own || squash(own.name) === w || squash(own.name).includes(w) ? own : 'other'; }
      if (!w) return fallbackNursery;
      const exact = nurseries.filter((n) => squash(n.name) === w); if (exact.length === 1) return exact[0]!;
      const part = nurseries.filter((n) => squash(n.name).includes(w) || w.includes(squash(n.name))); return part.length === 1 ? part[0]! : null;
    };
    const classes = await db.q<{ id: string; name: string; age: string; headcount: number; nursery_id: string; fiscal_year: number; staff: string[] }>(`select c.id, c.name, c.age, c.headcount, c.nursery_id, c.fiscal_year,
      coalesce((select json_agg(cs.user_id) from class_staff cs where cs.class_id = c.id), '[]'::json) as staff from classes c where c.org_id = $1`, [me.orgId]);
    const users = await db.q<{ id: string; login_id: string; name: string; nursery_id: string | null; status: string }>('select id, login_id, name, nursery_id, status from users where org_id = $1', [me.orgId]);
    const clsKey = (s: string) => squash(s).replace(/(組|ぐみ|クラス)$/, '');
    const rows: ImportRow[] = []; const seen = new Map<string, string>();
    const push = (where: string, status: ImportRow['status'], message: string, show: Record<string, string>, data: Record<string, unknown> | null = null) => rows.push({ where, status, message, show, data });

    for (const { where, rec } of records) {
      if (kind === 'users') {
        const name = str(rec.name, 40); const loginId = squash(rec.loginId ?? '').toLowerCase(); const roleWord = squash(rec.role ?? '');
        const role = roleWord ? ROLE_MORE[roleWord] : 'staff';
        const show: Record<string, string> = { name, loginId, role: role ? ROLE_LABEL[role]! : rec.role ?? '', nursery: rec.nursery ?? '', classes: rec.classes ?? '' };
        if (!name) { push(where, 'error', '名前が入っていません。', show); continue; }
        if (!role) { push(where, 'error', `役割「${rec.role}」が分かりません（保育士・主任・園長・本部のどれかにしてください）。`, show); continue; }
        if (!loginId) { push(where, 'error', 'ログインID が入っていません（半角の英数字 3 文字以上。例：yamada.hana）。', show); continue; }
        if (!/^[a-z0-9._-]{3,40}$/.test(loginId)) { push(where, 'error', `ログインID「${loginId}」は使えません（半角の英数字と . _ - だけ、3 文字以上）。`, show); continue; }
        const n = role === 'hq' ? null : findNursery(rec.nursery ?? '');
        if (n === 'other') { push(where, 'error', 'ほかの園の人は登録できません（自分の園の人だけ登録できます）。', show); continue; }
        if (role !== 'hq' && !n) { push(where, 'error', rec.nursery ? `園「${rec.nursery}」が登録されていません。先に「園」を登録してください。` : '園が書かれていません（「園」の列を足すか、上で園を選んでください）。', show); continue; }
        show.nursery = role === 'hq' ? '本部' : (n as { name: string }).name;
        const nurseryId = role === 'hq' ? null : (n as { id: string }).id;
        if (!can.manageUser(me, { role, nurseryId })) { push(where, 'error', `「${ROLE_LABEL[role]}」の人は、あなたの権限では登録できません（${me.role === 'hq' ? '代表管理者' : '本部の人'}にたのんでください）。`, show); continue; }
        if (seen.has(loginId)) { push(where, 'error', `この表の中で、ログインID「${loginId}」が重なっています（${seen.get(loginId)}と同じ）。`, show); continue; }
        seen.set(loginId, where);
        const ex = users.find((u) => u.login_id === loginId);
        if (ex) { push(where, squash(ex.name) === squash(name) ? 'skip' : 'error', squash(ex.name) === squash(name) ? 'もう登録されています。' : `ログインID「${loginId}」は、ほかの人が使っています。別の ID にしてください。`, show); continue; }
        const want = role === 'hq' ? [] : splitNames(rec.classes ?? ''); const found = want.map((w) => classes.find((c) => c.nursery_id === nurseryId && c.fiscal_year === fy && clsKey(c.name) === clsKey(w)));
        const missing = want.filter((_, i) => !found[i]);
        show.classes = found.filter(Boolean).map((c) => c!.name).join('・');
        push(where, 'add', missing.length ? `クラス「${missing.join('・')}」が見つからないので、そのクラスの担当は付けずに登録します。` : '', show, { name, loginId, role, nurseryId, classIds: found.filter(Boolean).map((c) => c!.id) });
      } else {
        const name = str(rec.name, 40); const show: Record<string, string> = { nursery: rec.nursery ?? '', name, age: rec.age ?? '', headcount: rec.headcount ?? '', staff: rec.staff ?? '', fiscalYear: rec.fiscalYear ?? '' };
        if (!name) { push(where, 'error', 'クラスの名前が入っていません。', show); continue; }
        const n = findNursery(rec.nursery ?? '');
        if (n === 'other') { push(where, 'error', 'ほかの園のクラスは登録できません（自分の園だけ登録できます）。', show); continue; }
        if (!n) { push(where, 'error', rec.nursery ? `園「${rec.nursery}」が登録されていません。先に「園」を登録してください。` : '園が書かれていません（「園」の列を足すか、上で園を選んでください）。', show); continue; }
        show.nursery = n.name;
        const yRaw = (rec.fiscalYear ?? '').normalize('NFKC'); const yr = /(\d{4})/.exec(yRaw); const rw = /令和\s*(\d{1,2}|元)/.exec(yRaw);
        const year = yr ? +yr[1]! : rw ? 2018 + (rw[1] === '元' ? 1 : +rw[1]!) : fy;
        if (yRaw && !yr && !rw) { push(where, 'error', `年度「${rec.fiscalYear}」が読めません（例：${fy}）。`, show); continue; }
        show.fiscalYear = `${year}年度`;
        const aRaw = squash(rec.age ?? ''); const age = /^\d$/.test(aRaw) ? `${aRaw}歳児` : /^\d歳$/.test(aRaw) ? `${aRaw}児` : str(aRaw, 20);
        const hRaw = squash(rec.headcount ?? ''); const hm = /^(\d{1,3})(人|名)?$/.exec(hRaw);
        if (hRaw && (!hm || +hm[1]! > 200)) { push(where, 'error', `人数「${rec.headcount}」が読めません（数字で入れてください。200 人まで）。`, show); continue; }
        const key = `${n.id}|${year}|${clsKey(name)}`;
        if (seen.has(key)) { push(where, 'error', `この表の中で、同じクラスが重なっています（${seen.get(key)}と同じ）。`, show); continue; }
        seen.set(key, where);
        const want = splitNames(rec.staff ?? ''); const found = want.map((w) => users.find((u) => u.nursery_id === n.id && u.status === 'active' && squash(u.name) === squash(w)));
        const missing = want.filter((_, i) => !found[i]); const staffIds = found.filter(Boolean).map((u) => u!.id);
        const note = missing.length ? `担任「${missing.join('・')}」が職員の中に見つからないので、その人は担任に入れません（先に職員を登録すると入ります）。` : '';
        const ex = classes.find((c) => c.nursery_id === n.id && c.fiscal_year === year && clsKey(c.name) === clsKey(name));
        if (ex) {
          const next = { age: age || ex.age, headcount: hm ? +hm[1]! : ex.headcount, staffIds: want.length ? staffIds : null };
          const same = next.age === ex.age && next.headcount === ex.headcount && (!next.staffIds || [...next.staffIds].sort().join() === [...ex.staff].sort().join());
          show.age = next.age; show.headcount = next.headcount ? `${next.headcount}人` : '';
          if (same) push(where, 'skip', 'もう同じ内容で登録されています。', show);
          else push(where, 'update', ('登録済みのクラスです。年齢・人数・担任を、この表の内容に直します。' + note), show, { id: ex.id, name: ex.name, nurseryId: n.id, fiscalYear: year, age: next.age, headcount: next.headcount, ...(next.staffIds ? { staffIds: next.staffIds } : {}) });
          continue;
        }
        show.age = age; show.headcount = hm ? `${+hm[1]!}人` : ''; show.staff = found.filter(Boolean).map((u) => u!.name).join('・');
        push(where, 'add', note, show, { name, nurseryId: n.id, fiscalYear: year, age, headcount: hm ? +hm[1]! : 0, staffIds });
      }
    }
    const count = (st: string) => rows.filter((r) => r.status === st).length;
    return { kind, headerFound, columns, fiscalYear: fy, rows, counts: { add: count('add'), update: count('update'), skip: count('skip'), error: count('error') } };
  };
  /** 下見で「登録する」となった行を保存する。行ごとに、もう一度すべての確かめをする（権限・法人・重なり）。 */
  const commitImport = async (me: Me, kind: ImportKind, items: unknown[]) => {
    if (kind === 'users' ? !(me.role === 'hq' || me.role === 'director') : !(me.role === 'hq' || isLeader(me))) throw forbidden();
    const results: { ok: boolean; message?: string; user?: { id: string; name: string; loginId: string; initialPassword: string }; id?: string }[] = [];
    for (const it of items) {
      const b = (it && typeof it === 'object' ? it : {}) as any;
      try {
        if (kind === 'users') results.push({ ok: true, user: await createUser(me, b) });
        else { const id = await saveClass(me, b.id ? uuidOrNull(b.id) ?? '00000000-0000-0000-0000-000000000000' : null, b); await audit(db, me, b.id ? 'class_update' : 'class_create', id, { via: 'import' }); results.push({ ok: true, id }); }
      } catch (e) { results.push({ ok: false, message: e instanceof HttpError ? (e.status === 404 ? '登録先が見つかりませんでした。' : e.message) : '登録できませんでした。' }); }
    }
    return results;
  };
  return { saveClass, createUser, planImport, commitImport };
}


export function createApp(deps: Deps): Hono<Env> {
  const { db } = deps;
  const lab = trialLab(deps, COOKIE);
  if (lab) deps = lab.deps;
  const { saveClass, createUser, planImport, commitImport } = makeBasics(db, deps.now);
  const app = new Hono<Env>();
  const secure = process.env.COOKIE_SECURE === '1';

  app.onError((e, c) => {
    if (e instanceof HttpError) return c.json({ error: { code: e.code, message: e.message } }, e.status as any);
    const code = (e as any)?.code;
    if (typeof code === 'string' && code.startsWith('AI_')) return c.json({ error: { code, message: (e as Error).message } }, 502);
    // こわれた JSON が送られてきたとき（c.req.json() の失敗）は、500 ではなく 400。記録もしない
    if (e instanceof SyntaxError && c.req.method !== 'GET' && /json/i.test(c.req.header('content-type') ?? '')) return c.json({ error: { code: 'BAD_REQUEST', message: '送られた内容を読み取れませんでした。画面を読み込み直して、もう一度ためしてください。' } }, 400);
    const path = new URL(c.req.url).pathname;   // ? より後ろ（入力が入りうる）は記録しない
    // エラーは種類（name）だけを記録する。中の文には、送られた文字が まざることがある
    logEvent('ERROR', `[error] ${c.req.method} ${path} ${(e as Error)?.name ?? ''}`,
      { httpRequest: { requestMethod: c.req.method, requestUrl: path, status: 500 }, ...traceOf(c.req.header('x-cloud-trace-context')) });
    return c.json({ error: { code: 'SERVER', message: 'うまくいきませんでした。少し待ってから、もう一度ためしてください。' } }, 500);
  });

  app.use('*', async (c, next) => {
    await next();
    c.header('x-content-type-options', 'nosniff'); c.header('referrer-policy', 'same-origin'); c.header('x-frame-options', 'DENY');
    c.header('permissions-policy', 'microphone=(self), camera=(), geolocation=()');
    if (c.res.headers.get('content-security-policy')?.includes('sandbox')) return;   // 添付・つくった絵は、もっときびしい専用の決まり（sandbox）のまま返す
    c.header('content-security-policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
  });

  // 動いているかの確かめ（DB に 1 回 問い合わせる）。Cloud Run では「z で終わる道」が使えないことがあるので、/health を使う。/healthz は手元と Docker 用に残す
  const health = async (c: C) => { await db.one('select 1 as ok'); return c.json({ ok: true }); };
  app.get('/health', health); app.get('/healthz', health);
  taskRoutes(app, deps);       // 定期の仕事の入口 /tasks/<名前>（Cloud Scheduler から。OIDC トークンで守る）
  operatorRoutes(app, deps);   // 運営者画面 /operator（別の入口・別のセッション。法人の API とは交わらない）

  /* ---------- API：ログインの前に使えるもの ---------- */
  app.use('/api/*', async (c, next) => {
    c.header('cache-control', 'no-store');
    if (c.req.method !== 'GET' && c.req.header('x-hoiku') !== '1') throw new HttpError(403, 'CSRF', 'この操作はできません。画面を読み込み直してください。');
    await next();
  });
  app.get('/api/demo', c => c.json({ enabled: !!lab }));
  app.get('/api/org/:code', async (c) => {
    const o = await db.one('select name, settings from orgs where code = $1', [c.req.param('code').toLowerCase()]);
    if (!o) throw new HttpError(404, 'NO_ORG', '法人コードが見つかりません。もう一度たしかめてください。');
    return c.json({ name: o.name, theme: cleanTheme(o.settings?.theme) /* ログイン前の画面の見た目（法人の初期設定） */, allowPersonal: o.settings?.allowPersonal !== false, aiReal: deps.ai.real, aiSample: deps.ai.sample });
  });
  app.post('/api/login', async (c) => {
    const b = await c.req.json().catch(() => ({}));
    const password = typeof b.password === 'string' ? b.password : '';
    // 入り方は 2 つ：(1) 法人コード＋ログインID (2) メールアドレス（法人コードなし。メールは全体で一意）
    const email = str(b.orgCode, 60) ? '' : normEmail(b.email);
    const orgCode = email ? '@mail' : str(b.orgCode, 60).toLowerCase(), loginId = email || str(b.loginId, 60).toLowerCase();
    const wrong = new HttpError(401, 'LOGIN_FAILED', email || b.email ? 'メールアドレス か パスワードが ちがいます。' : 'ログインID か パスワードが ちがいます。');
    if (!orgCode || !loginId || !password) throw wrong;
    const ip = clientIp(c.req.header('x-forwarded-for'));
    if (await tooManyFailures(db, orgCode, loginId, ip)) throw new HttpError(429, 'LOCKED', '何回かまちがえたので、15分のあいだログインを止めています。少し待つか、園長・本部に新しいパスワードを出してもらってください。');
    const u = email ? await userByEmail(db, email) : await db.one(`select u.id, u.org_id, u.pw_hash, u.status, o.settings from users u join orgs o on o.id = u.org_id where o.code = $1 and u.login_id = $2`, [orgCode, loginId]);
    const ok = !!u && u.status === 'active' && (await verifyPassword(password, u.pw_hash));
    if (!u) await verifyPassword(password, 's1$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=');
    await db.q('insert into login_attempts (org_code, login_id, ok, ip) values ($1,$2,$3,$4)', [orgCode, loginId, ok, ip]);
    if (!ok) throw wrong;
    if (await db.one('select 1 as x from orgs where id = $1 and stopped_at is not null', [u.org_id])) throw new HttpError(403, 'ORG_STOPPED', 'この法人は、いま利用を止めています。提供元に問い合わせてください。');
    const personal = !!b.personal && u.settings?.allowPersonal !== false;
    lab?.clear(c);
    const token = await createSession(db, u, personal);
    setCookie(c, COOKIE, token, { httpOnly: true, sameSite: 'Lax', path: '/', secure, maxAge: personal ? 60 * 60 * 24 * 30 : undefined });
    await audit(db, { orgId: u.org_id, id: u.id }, 'login', '', { via: email ? 'email' : 'id' });
    return c.json({ ok: true });
  });
  loginRoutes(app, deps, { cookie: COOKIE, secure });   // Google／Microsoft でログイン（鍵があるときだけ）
  app.post('/api/logout', async (c) => {
    lab?.clear(c);
    const t = getCookie(c, COOKIE); if (t) await dropSession(db, t);
    deleteCookie(c, COOKIE, { path: '/' }); c.header('clear-site-data', '"cache", "storage"');
    return c.json({ ok: true });
  });

  /* ---------- ここから下はログインが要る ---------- */
  app.use('/api/*', async (c, next) => {
    const me = await loadSession(db, getCookie(c, COOKIE), deps.now());
    if (!me) throw new HttpError(401, 'NEED_LOGIN', 'ログインしてください。');
    const path = new URL(c.req.url).pathname;
    if (me.kids && !['/api/play/unlock','/api/play/lock'].includes(path)) throw new HttpError(423, 'KIDS', 'こどもモード中です。');
    if (me.mustChange && !['/api/me', '/api/password'].includes(path)) throw new HttpError(403, 'MUST_CHANGE', 'はじめに、自分のパスワードを決めてください。');
    me.features = featuresOf(me);
    const feat = featureForPath(path); if (path !== '/api/play/unlock' && feat && !feat.split('|').some((f) => me.features.includes(f))) throw forbidden();   // 本部が止めた機能は、API でも使えない
    guardPath(me, c.req.method, path);   // 職員・資料・書式・連携・利用のようす も、機能キーで守る
    c.set('me', me);
    await next();
  });

  lab?.routes(app);
  const myClasses = (me: Me, fy: number) => db.q(`select c.id, c.name, c.age, c.headcount, c.nursery_id, (cs.user_id is not null) as mine
    from classes c left join class_staff cs on cs.class_id = c.id and cs.user_id = $2
    where c.org_id = $1 and c.fiscal_year = $3 and ($4::uuid is null or c.nursery_id = $4) order by (cs.user_id is null), c.sort, c.name`, [me.orgId, me.id, fy, me.role === 'hq' ? null : me.nurseryId]);

  app.get('/api/me', async (c) => {
    const me = c.get('me'); const today = todayJst(deps.now()); const fy = fiscalYearOf(today);
    const auditors = await db.q<{ name: string }>(`select name from users where org_id = $1 and can_audit and role = 'hq' and status = 'active' order by name`, [me.orgId]);
    return c.json({
      user: { id: me.id, name: me.name, loginId: me.loginId, role: me.role, nurseryId: me.nurseryId, nurseryName: me.nurseryName, isOwner: me.isOwner, canAudit: me.canAudit, mustChange: me.mustChange, prefs: me.prefs, personal: me.personal,
        isShared: me.isShared, email: me.email, tier: me.tier, theme: me.theme },
      lab: lab?.info(c), features: me.features ?? featuresOf(me), storage: await storageInfo(db, me.orgId), aiSample: deps.ai.sample, aiPremium: canPremium(me) /* 相談で「高性能」を選べる人か */, setup: setupBrief(me) /* はじめの設定の案内 */,
      org: { code: me.orgCode, name: me.orgName, settings: { theme: cleanTheme(me.orgSettings.theme), idleMinutes: idleMinutes(me), unlockAll: !!me.orgSettings.unlockAll, allowPersonal: me.orgSettings.allowPersonal !== false } },
      today, fiscalYear: fy, classes: me.mustChange ? [] : await myClasses(me, fy), auditors: auditors.map((a) => a.name), unlocks: unlocksOf(me), aiReal: deps.ai.real,
    });
  });
  app.post('/api/password', async (c) => {
    const me = c.get('me'); const b = await c.req.json().catch(() => ({}));
    const cur = typeof b.current === 'string' ? b.current : '', nw = typeof b.next === 'string' ? b.next : '';
    if (me.isShared) throw new HttpError(403, 'SHARED', 'みんなで使うアカウントのパスワードは、園長・本部の人が変えます。');
    if (nw.length < 8 || nw.length > 128) throw bad('新しいパスワードは 8 文字以上にしてください。');
    const u = await db.one('select pw_hash from users where id = $1', [me.id]);
    if (!(await verifyPassword(cur, u.pw_hash))) throw bad('いまのパスワードが ちがいます。');
    if (cur === nw) throw bad('いまと同じパスワードは使えません。');
    await db.q('update users set pw_hash = $2, must_change = false where id = $1', [me.id, await hashPassword(nw)]);
    await db.q('delete from sessions where user_id = $1 and token_hash <> $2', [me.id, sessionHash(getCookie(c, COOKIE) ?? '')]);   // ほかの端末は切る
    await audit(db, me, 'password_change');
    return c.json({ ok: true });
  });
  app.put('/api/prefs', async (c) => {
    const me = c.get('me'); const b = await c.req.json().catch(() => ({})); const open = new Set(unlocksOf(me).filter((u) => u.open).map((u) => u.key));
    const p: Record<string, unknown> = { ...me.prefs };
    if (typeof b.quiet === 'boolean') p.quiet = b.quiet;
    if (Array.isArray(b.pinnedTemplates) && open.has('pin_templates')) p.pinnedTemplates = b.pinnedTemplates.filter(isUuid).slice(0, 4);
    if (Array.isArray(b.quickQuestions) && open.has('quick_questions')) p.quickQuestions = b.quickQuestions.map((x: unknown) => str(x, 80)).filter(Boolean).slice(0, 4);
    if (typeof b.buddy === 'string' && open.has('buddy') && ['mojapo', 'piyo', 'mimi', 'moko', 'ho'].includes(b.buddy)) p.buddy = b.buddy;
    if (Array.isArray(b.seenUnlocks)) p.seenUnlocks = UNLOCKS.map((u) => u.key).filter((k) => b.seenUnlocks.includes(k));   // 「あたらしく ひらきました」を見たしるし（入り直しても、もう出さない）
    await db.q('update users set prefs = $2::jsonb where id = $1', [me.id, JSON.stringify(p)]);
    return c.json({ prefs: p });
  });
  for (const action of ['lock','unlock']) app.post('/api/play/'+action, async c => {
    await db.q('update sessions set kids=$2 where token_hash=$1',[sessionHash(getCookie(c,COOKIE)!),action==='lock']);
    return c.json({ok:true});
  });
  app.post('/api/play/ping', async (c) => { await bump(db, c.get('me'), 'plays'); return c.json({ ok: true }); });

  /* ---------- ホーム（役割ごと） ---------- */
  app.get('/api/home', async (c) => {
    const me = c.get('me');
    // 機能を外された人には、その機能の題名も返さない
    const conversations = !hasFeature(me, 'consult') ? [] : await db.q(`select id, title, updated_at from conversations cv where org_id = $1 and user_id = $2 and not archived and cv.msg_count > 0 order by updated_at desc limit 3`, [me.orgId, me.id]);
    const drafts = me.role === 'hq' || !hasFeature(me, 'docs') ? [] : await db.q(`select id, title, status, doc_date, updated_at from documents where org_id = $1 and user_id = $2 and status in ('draft','returned') order by updated_at desc limit 3`, [me.orgId, me.id]);
    const out: Record<string, unknown> = { conversations, drafts, unlocks: unlocksOf(me) };
    const pins: string[] = Array.isArray(me.prefs.pinnedTemplates) ? me.prefs.pinnedTemplates.filter(isUuid) : [];
    out.pinnedTemplates = pins.length ? await db.q(`select id, name from templates where org_id = $1 and id = any($2::uuid[]) and published and (nursery_id is null or nursery_id = $3 or $4)`, [me.orgId, pins, me.nurseryId, me.role === 'hq']) : [];
    if (isLeader(me)) {
      out.reviews = await db.q(`select d.id, d.title, d.status, d.doc_date, d.updated_at, u.name as writer from documents d join users u on u.id = d.user_id
        where d.org_id = $1 and d.nursery_id = $2 and d.user_id <> $3 and d.status in ('requested','recheck') order by d.updated_at limit 20`, [me.orgId, me.nurseryId, me.id]);
      out.counts = await db.one(`select (select count(*)::int from classes where org_id = $1 and nursery_id = $2 and fiscal_year = $3) as classes,
        (select count(*)::int from users where org_id = $1 and nursery_id = $2 and status = 'active') as staff,
        (select count(*)::int from materials where org_id = $1 and (nursery_id is null or nursery_id = $2) and audience in ('all','leaders')) as materials`, [me.orgId, me.nurseryId, fiscalYearOf(todayJst(deps.now()))]);
      // これからの行事：見てよい年間計画の資料の、日付のある行から（読み取れないときは何も出さない）
      const today = todayJst(deps.now()); const fy = fiscalYearOf(today);
      const plan = (await remotePlan(db, me, today)) ?? await db.q(`select c.body, m.id as "materialId", m.title, m.fiscal_year as "fiscalYear" from chunks c join materials m on m.id = c.material_id
        where ${visibleWhere(me)} and m.status = 'ready' and (m.kind = '年間計画' or m.title like '%年間%' or m.title like '%行事%') and (m.fiscal_year is null or m.fiscal_year in ($3, $4))
        order by m.created_at desc, c.ordinal limit 3000`, [me.orgId, me.nurseryId, fy, fy + 1]);
      out.hasPlan = plan.length > 0;
      try { out.events = upcomingEvents(plan as any, today); } catch { out.events = []; }
    }
    if (me.role === 'hq') {
      out.counts = await db.one(`select (select count(*)::int from nurseries where org_id = $1) as nurseries, (select count(*)::int from users where org_id = $1 and status = 'active') as staff,
        (select count(*)::int from materials where org_id = $1) as materials, (select count(*)::int from templates where org_id = $1) as templates,
        (select count(*)::int from templates where org_id = $1 and not published) as "unpublished", (select count(*)::int from materials where org_id = $1 and status = 'failed') as "failedMaterials",
        (select count(*)::int from classes where org_id = $1 and fiscal_year = $2) as classes, (select count(*)::int from users where org_id = $1 and status = 'active' and can_audit) as auditors`, [me.orgId, fiscalYearOf(todayJst(deps.now()))]);
      out.reviews = await db.q(`select d.id, d.title, d.status, d.doc_date, d.updated_at, u.name as writer, coalesce(n.name,'') as nursery from documents d join users u on u.id = d.user_id left join nurseries n on n.id = d.nursery_id
        where d.org_id = $1 and d.user_id <> $2 and d.status in ('requested','recheck') and u.role in ('director','chief') order by d.updated_at limit 10`, [me.orgId, me.id]);
    }
    return c.json(out);
  });

  /* ---------- 園 ---------- */
  app.get('/api/nurseries', async (c) => {
    const me = c.get('me');
    return c.json({ nurseries: await db.q(`select n.id, n.name, (select count(*)::int from users u where u.nursery_id = n.id and u.status = 'active') as staff from nurseries n where n.org_id = $1 and ($2::uuid is null or n.id = $2) order by n.sort, n.name`, [me.orgId, me.role === 'hq' ? null : me.nurseryId]) });
  });
  app.post('/api/nurseries', async (c) => {
    const me = c.get('me'); requireRole(me, 'hq'); const name = str((await c.req.json()).name, 60); if (!name) throw bad('園の名前を入れてください。');
    const r = await db.one('insert into nurseries (org_id, name, sort) values ($1,$2,(select coalesce(max(sort),0)+1 from nurseries where org_id = $1)) returning id, name', [me.orgId, name]);
    await audit(db, me, 'nursery_create', r.id); return c.json({ nursery: r });
  });
  app.put('/api/nurseries/:id', async (c) => {
    const me = c.get('me'); requireRole(me, 'hq'); const name = str((await c.req.json()).name, 60); if (!name) throw bad('園の名前を入れてください。');
    const r = await db.one('update nurseries set name = $3 where org_id = $1 and id = $2 returning id, name', [me.orgId, uuidOrNull(c.req.param('id')), name]);
    if (!r) throw notFound();
    await db.q(`update users set name = $3 || (case when role = 'chief' then ' 主任' else ' 職員' end) where org_id = $1 and nursery_id = $2 and is_shared`, [me.orgId, r.id, name]);   // 共有アカウントの名前も合わせる
    return c.json({ nursery: r });
  });

  /* ---------- クラス ---------- */
  app.get('/api/classes', async (c) => {
    const me = c.get('me'); const fy = Number(c.req.query('fy')) || fiscalYearOf(todayJst(deps.now()));
    const nid = me.role === 'hq' ? uuidOrNull(c.req.query('nurseryId')) : me.nurseryId;
    const rows = await db.q(`select c.id, c.name, c.age, c.headcount, c.nursery_id, c.fiscal_year, n.name as nursery,
        coalesce((select json_agg(json_build_object('id', u.id, 'name', u.name) order by u.name) from class_staff cs join users u on u.id = cs.user_id where cs.class_id = c.id), '[]'::json) as staff
      from classes c join nurseries n on n.id = c.nursery_id where c.org_id = $1 and c.fiscal_year = $2 and ($3::uuid is null or c.nursery_id = $3) order by n.sort, c.sort, c.name`, [me.orgId, fy, nid]);
    return c.json({ classes: rows, fiscalYear: fy });
  });
  app.post('/api/classes', async (c) => { const me = c.get('me'); const id = await saveClass(me, null, await c.req.json()); await audit(db, me, 'class_create', id); return c.json({ id }); });
  app.put('/api/classes/:id', async (c) => { const me = c.get('me'); const id = await saveClass(me, uuidOrNull(c.req.param('id')) ?? '00000000-0000-0000-0000-000000000000', await c.req.json()); await audit(db, me, 'class_update', id); return c.json({ id }); });
  app.delete('/api/classes/:id', async (c) => {
    const me = c.get('me'); const row = await db.one('select id, nursery_id from classes where org_id = $1 and id = $2', [me.orgId, uuidOrNull(c.req.param('id'))]);
    if (!row) throw notFound(); if (!can.manageClass(me, row.nursery_id)) throw forbidden();
    await db.q('delete from classes where id = $1', [row.id]); await audit(db, me, 'class_delete', row.id); return c.json({ ok: true });
  });
  app.post('/api/classes/copy-year', async (c) => {
    const me = c.get('me'); const b = await c.req.json(); const nurseryId = me.role === 'hq' ? uuidOrNull(b.nurseryId) : me.nurseryId;
    if (!nurseryId || !can.manageClass(me, nurseryId)) throw forbidden();
    const to = Number(b.toYear); if (!to) throw bad('年度を選んでください。');
    if (await db.one('select 1 as x from classes where org_id = $1 and nursery_id = $2 and fiscal_year = $3 limit 1', [me.orgId, nurseryId, to])) throw bad(`${to}年度のクラスは、もう登録されています。`);
    const r = await db.q(`insert into classes (org_id, nursery_id, name, age, headcount, fiscal_year, sort) select org_id, nursery_id, name, age, headcount, $4, sort from classes where org_id = $1 and nursery_id = $2 and fiscal_year = $3 returning id`, [me.orgId, nurseryId, to - 1, to]);
    return c.json({ copied: r.length });
  });

  /* ---------- 職員 ---------- */
  const userList = (me: Me, nurseryId: string | null) => db.q(`select u.id, u.login_id, u.name, u.role, u.nursery_id, coalesce(n.name,'') as nursery, u.status, u.must_change, u.is_owner, u.can_audit, u.is_shared, coalesce(u.email,'') as email, u.tier,
      coalesce((select json_agg(json_build_object('id', c.id, 'name', c.name)) from class_staff cs join classes c on c.id = cs.class_id where cs.user_id = u.id and c.fiscal_year = $3), '[]'::json) as classes
    from users u left join nurseries n on n.id = u.nursery_id where u.org_id = $1 and u.deleted_at is null and ($2::uuid is null or u.nursery_id = $2) order by (u.role <> 'hq'), n.sort nulls first, array_position(array['director','chief','staff','hq'], u.role), u.name`, [me.orgId, nurseryId, fiscalYearOf(todayJst(deps.now()))]);
  app.get('/api/users', async (c) => {
    const me = c.get('me'); if (me.role === 'staff') throw forbidden();
    return c.json({ users: await userList(me, me.role === 'hq' ? uuidOrNull(c.req.query('nurseryId')) : me.nurseryId) });
  });
  app.post('/api/users', async (c) => c.json({ user: await createUser(c.get('me'), await c.req.json()) }));
  app.put('/api/users/:id', async (c) => {
    const me = c.get('me'); const b = await c.req.json();
    const t = await db.one('select id, role, nursery_id, is_owner, is_shared, name, email, tier from users where org_id = $1 and id = $2 and deleted_at is null', [me.orgId, uuidOrNull(c.req.param('id'))]);
    if (!t) throw notFound(); if (!can.manageUser(me, { role: t.role, nurseryId: t.nursery_id })) throw forbidden();
    // 共有アカウントは、役割・園・名前を変えられない（止める・メール・パスワードだけ）
    const role = t.is_shared ? t.role : ['hq', 'director', 'chief', 'staff'].includes(b.role) ? b.role : t.role;
    const nurseryId = t.is_shared ? t.nursery_id : role === 'hq' ? null : me.role === 'hq' ? (uuidOrNull(b.nurseryId) ?? t.nursery_id) : me.nurseryId;
    let email: string | null = t.email ?? null;
    if (b.email !== undefined) {
      email = normEmail(b.email) || null;
      if (str(b.email, 254) && !email) throw bad('メールアドレスの形を確かめてください（例：name@example.jp）。');
      if (email && (await emailTaken(db, email, t.id))) throw EMAIL_DUP();
    }
    // 上位モデルを使えるアカウントの指定は、本部だけ
    const tier = me.role === 'hq' && (b.tier === 'premium' || b.tier === 'standard') ? b.tier : t.tier;
    if (!can.manageUser(me, { role, nurseryId })) throw forbidden();
    if (role !== 'hq' && !nurseryId) throw bad('所属する園を選んでください。');
    const status = b.status === 'stopped' ? 'stopped' : 'active';
    if (t.is_owner && (status === 'stopped' || role !== 'hq')) throw bad('代表管理者は、止めたり役割を変えたりできません。先に、ほかの人を代表管理者にしてください。');
    if (t.id === me.id && status === 'stopped') throw bad('自分を止めることはできません。');
    await db.tx(async (x) => {
      await x.q(`update users set name = $2, role = $3, nursery_id = $4, status = $5, can_audit = (can_audit and $3 = 'hq'), email = $6, tier = $7 where id = $1`, [t.id, t.is_shared ? t.name : str(b.name, 40) || '（名前なし）', role, nurseryId, status, email, tier]);
      if (Array.isArray(b.classIds)) {
        await x.q('delete from class_staff where user_id = $1', [t.id]);
        for (const cid of b.classIds.filter(isUuid)) await x.q(`insert into class_staff (org_id, class_id, user_id) select $1, c.id, $3 from classes c where c.id = $2 and c.org_id = $1 and c.nursery_id = $4 on conflict do nothing`, [me.orgId, cid, t.id, nurseryId]);
      }
      if (status === 'stopped' || role !== t.role || nurseryId !== t.nursery_id) await x.q('delete from sessions where user_id = $1', [t.id]);
    });
    await audit(db, me, 'user_update', t.id, { role, status, emailChanged: email !== (t.email ?? null), tier });
    return c.json({ ok: true });
  });
  app.post('/api/users/:id/reset', async (c) => {
    const me = c.get('me'); const t = await db.one('select id, role, nursery_id, name, login_id, is_shared from users where org_id = $1 and id = $2 and deleted_at is null', [me.orgId, uuidOrNull(c.req.param('id'))]);
    if (!t) throw notFound(); if (!can.manageUser(me, { role: t.role, nurseryId: t.nursery_id })) throw forbidden();
    // 共有アカウント：本部・園長が決めたパスワードにもできる（空なら自動で作る）。「はじめてのパスワード決め」はしない。
    const b = await c.req.json().catch(() => ({})); const own = t.is_shared && typeof b.password === 'string' && b.password ? (b.password as string) : null;
    if (own && (own.length < 8 || own.length > 128)) throw bad('新しいパスワードは 8 文字以上にしてください。');
    const pw = own ?? initialPassword();
    await db.q('update users set pw_hash = $2, must_change = $3 where id = $1', [t.id, await hashPassword(pw), !t.is_shared]); await dropUserSessions(db, t.id);   // ログイン中の端末は、すべて切れる
    await audit(db, me, 'password_reset', t.id, { shared: !!t.is_shared });
    return c.json({ user: { id: t.id, name: t.name, loginId: t.login_id, initialPassword: own ? null : pw, shared: !!t.is_shared } });
  });
  /** 表（タブ区切り・カンマ区切り）からまとめて登録。列：名前, ログインID, 役割, 園, クラス（任意） */
  app.post('/api/users/import', async (c) => {
    const me = c.get('me'); if (me.role !== 'hq' && me.role !== 'director') throw forbidden();
    const text = String((await c.req.json()).text ?? '').slice(0, 200_000);
    const nurseries = await db.q('select id, name from nurseries where org_id = $1', [me.orgId]);
    const classes = await db.q('select id, name, nursery_id from classes where org_id = $1 and fiscal_year = $2', [me.orgId, fiscalYearOf(todayJst(deps.now()))]);
    const created: unknown[] = []; const errors: { line: number; message: string }[] = [];
    const lines = text.split(/\r?\n/).map((l) => l.split(/\t|,/).map((x) => x.trim())).filter((r) => r.some(Boolean));
    for (let i = 0; i < lines.length && i < 500; i++) {
      const [name, loginId, roleWord, nurseryName, className] = lines[i]!;
      if (i === 0 && /名前|氏名/.test(name ?? '')) continue;
      try {
        const role = ROLE_WORDS[roleWord ?? '']; if (!role) throw bad(`役割「${roleWord ?? ''}」が分かりません（本部・園長・主任・保育士のどれかにしてください）。`);
        const n = role === 'hq' ? null : me.role === 'hq' ? nurseries.find((x) => x.name === nurseryName) : { id: me.nurseryId };
        if (role !== 'hq' && !n) throw bad(`園「${nurseryName ?? ''}」が登録されていません。`);
        const cls = className ? classes.filter((x) => x.nursery_id === n?.id && className.split(/[・、\/]/).map((s) => s.trim()).includes(x.name)) : [];
        created.push(await createUser(me, { name, loginId, role, nurseryId: n?.id, classIds: cls.map((x) => x.id) }));
      } catch (e) { errors.push({ line: i + 1, message: e instanceof HttpError ? e.message : '登録できませんでした。' }); }
    }
    return c.json({ created, errors });
  });
  /** ファイル（Excel・CSV）か貼り付けた表から、職員・クラスを取り込む。まず下見（何も保存しない）、次に登録。 */
  app.post('/api/import/preview', async (c) => {
    const me = c.get('me'); let kind = '', fy = 0, nurseryId: string | null = null; let raw: RawRow[];
    if ((c.req.header('content-type') ?? '').startsWith('multipart/')) {
      const { fields, file } = await readUpload(c, 5 * 1024 * 1024); if (!file) throw bad('ファイルを選んでください。');
      kind = fields.kind ?? ''; fy = Number(fields.fiscalYear) || 0; nurseryId = uuidOrNull(fields.nurseryId);
      raw = readTable({ bytes: file.bytes, filename: file.name });
    } else {
      const b = await c.req.json().catch(() => ({})); kind = str(b.kind, 20); fy = Number(b.fiscalYear) || 0; nurseryId = uuidOrNull(b.nurseryId);
      raw = readTable({ text: String(b.text ?? '') });
    }
    if (kind !== 'users' && kind !== 'classes') throw bad('取り込むものを選んでください。');
    if (kind === 'classes') rejectChildTable(raw);   // B05：園児の名簿らしい表は取り込まない
    if (!raw.length) throw bad('表の中身が見つかりませんでした。1 行目に見出し（名前・ログインID など）、2 行目からデータを入れてください。');
    const plan = await planImport(me, kind, raw, { fiscalYear: fy, nurseryId });
    return c.json({ ...plan, columns: plan.columns.map((k) => ({ key: k, label: IMPORT_LABEL[k] ?? k })) });
  });
  app.post('/api/import/commit', async (c) => {
    const me = c.get('me'); const b = await c.req.json().catch(() => ({})); const kind = str(b.kind, 20);
    if (kind !== 'users' && kind !== 'classes') throw bad('取り込むものを選んでください。');
    const items: unknown[] = Array.isArray(b.rows) ? b.rows : []; if (!items.length) throw bad('登録する行がありません。'); if (items.length > 50) throw bad('一度に登録できるのは 50 行までです。');
    return c.json({ results: await commitImport(me, kind, items) });
  });

  /* ---------- 相談履歴を読める権限の付与（代表管理者だけ） ---------- */
  app.post('/api/grants', async (c) => {
    const me = c.get('me'); if (!me.isOwner) throw forbidden();
    const b = await c.req.json(); const u = await db.one('select pw_hash from users where id = $1', [me.id]);
    if (!(await verifyPassword(String(b.password ?? ''), u.pw_hash))) throw bad('パスワードが ちがいます。');
    const t = await db.one(`select id, role from users where org_id = $1 and id = $2 and status = 'active'`, [me.orgId, uuidOrNull(b.userId)]);
    if (!t) throw notFound(); if (t.role !== 'hq') throw bad('相談履歴を読める権限は、本部の人にだけ付けられます。');
    const on = !!b.canAudit;
    await db.q('update users set can_audit = $2, audit_granted_by = $3, audit_granted_at = now() where id = $1', [t.id, on, me.id]);
    await audit(db, me, on ? 'grant_audit' : 'revoke_audit', t.id);
    return c.json({ ok: true });
  });

  /* ---------- 法人の設定・利用のようす（本部） ---------- */
  app.put('/api/settings', async (c) => {
    const me = c.get('me'); requireRole(me, 'hq'); const b = await c.req.json(); const s = { ...me.orgSettings }; delete s.ai;   // ai は運営者だけが決める（別の列）
    if (b.idleMinutes != null) s.idleMinutes = Math.max(5, Math.min(240, Number(b.idleMinutes) || 15));
    if (typeof b.unlockAll === 'boolean') s.unlockAll = b.unlockAll;
    if (typeof b.allowPersonal === 'boolean') s.allowPersonal = b.allowPersonal;
    await db.q('update orgs set settings = $2::jsonb where id = $1', [me.orgId, JSON.stringify(s)]); await audit(db, me, 'settings_update');
    return c.json({ settings: s });
  });
  /** 園ごとの数だけ（だれが何を相談したかは出さない） */
  app.get('/api/usage', async (c) => {
    const me = c.get('me'); requireRole(me, 'hq');
    const rows = await db.q(`select n.id, n.name,
        (select count(*)::int from users u where u.nursery_id = n.id and u.status = 'active') as staff,
        (select count(*)::int from conversations cv join users u on u.id = cv.user_id where u.nursery_id = n.id and cv.msg_count > 0 and cv.updated_at > now() - interval '30 days') as consults /* 相談の本文は保存先にある。ここでは数だけ */,
        (select count(*)::int from documents d where d.nursery_id = n.id and d.created_at > now() - interval '30 days') as documents
      from nurseries n where n.org_id = $1 order by n.sort, n.name`, [me.orgId]);
    return c.json({ nurseries: rows });
  });

  knowledgeRoutes(app, deps);   // 保存先がつながっている法人の資料（試用モードは、下の道へ そのまま渡す）
  consultRoutes(app, deps);
  docRoutes(app, deps);
  connectRoutes(app, deps);
  storageRoutes(app, deps, [migrateDocs, migrateConsult, migrateMaterials]);   // 「保存先へ移す」で、ひな形・下書き・古い相談・資料も いっしょに移す
  featureRoutes(app, deps);
  portalRoutes(app, deps);     // テーマ・お知らせ・外部リンク・ホームの並べ替え・カレンダー
  accountRoutes(app, deps);
  orgUsageRoutes(app, deps);
  operationRoutes(app, deps);
  bizRoutes(app, deps);         // 業務：職員台帳・シフト・給与の目安・各園の状況
  setupRoutes(app, deps);       // はじめの設定（F10）：7 つの段の 済み／まだ と、動作確認
  app.all('/api/*', () => { throw notFound(); });

  /* ---------- 画面（静的ファイル）。知らない道は index.html を返す ---------- */
  app.get('*', async (c) => {
    let p = decodeURIComponent(new URL(c.req.url).pathname);
    if (p.includes('\0')) throw notFound();
    let file = normalize(join(WEB, p));
    if (!file.startsWith(WEB) || !extname(file)) file = join(WEB, 'index.html');
    try {
      const data = await readFile(file);
      return new Response(data, { headers: { 'content-type': MIME[extname(file)] ?? 'application/octet-stream', 'cache-control': extname(file) === '.html' ? 'no-store' : 'no-cache' } });
    } catch { return c.text('Not Found', 404); }
  });
  return app;
}
