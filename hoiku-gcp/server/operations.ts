// F04–06　本文は法人の保存先。DBには公開する版の参照と集計だけを残す。
import type { Hono } from 'hono';
import { randomUUID } from 'node:crypto';
import {
  type Deps,
  type Env,
  type C,
  audit,
  bad,
  forbidden,
  notFound,
  HttpError,
  download,
  uuidOrNull,
  readUpload,
  str,
} from './http.ts';
import { requireFeature, hasFeature } from './features.ts';
import { getJson, putJson, storeFor } from './storage.ts';
import { tableXlsx } from './biz_xlsx.ts';
import { todayJst } from './materials.ts';
import type { Staff } from './biz.ts';
import { readTable } from './app.ts';

const specs = {
  contracts: { name: '雇用契約', states: ['準備中', '締結済み', '更新手続き中', '終了'] },
  inspection: { name: '監査対応', states: ['未着手', '準備中', '要修正', '確認済み'] },
  allowance: { name: '処遇改善・加算', states: ['試算中', '確認待ち', '確認済み'] },
};
type Kind = keyof typeof specs;
type Entry = Record<string, any>;
const closed = (kind: Kind, row: Entry) => row.status === specs[kind].states.at(-1);
function date(v: unknown) {
  const d = str(v, 30);
  if (
    !/^20\d\d-\d\d-\d\d$/.test(d) ||
    !Number.isFinite(Date.parse(d)) ||
    new Date(d).toISOString().slice(0, 10) !== d
  )
    throw bad('日付を確認してください。');
  return d;
}
function required(v: unknown, label: string) {
  const t = str(v, 120);
  if (!t) throw bad(label + 'を入力してください。');
  return t;
}
function whole(v: unknown, max: number, min = 0) {
  const s = String(v ?? '')
    .normalize('NFKC')
    .replace(/,/g, '')
    .trim();
  if (!/^\d+$/.test(s) || +s < min || +s > max) throw bad('金額・人数を確認してください。');
  return +s;
}
export function allowance(b: Entry) {
  const unit = whole(b.unit, 1000000000),
    count = whole(b.count, 10000, 1),
    planned = whole(b.planned, 10000000000000);
  const rate = String(b.rate ?? '')
    .normalize('NFKC')
    .trim();
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(rate) || +rate > 100) throw bad('加算率は0〜100％、小数第2位までです。');
  // 1万円×25人×2.75% など。浮動小数点の切り捨て誤差を避ける。
  const basis = Math.round(+rate * 100);
  const total = Number((BigInt(unit) * BigInt(count) * BigInt(basis)) / 10000n);
  return { unit, count, rate: +rate, planned, total, balance: total - planned };
}
function clean(kind: Kind, b: Entry, staff: Staff[]) {
  if (!specs[kind].states.includes(b.status)) throw bad('進み具合を選んでください。');
  const common = {
    title: required(b.title, '件名'),
    due: date(b.due),
    owner: required(b.owner, '担当者'),
    status: b.status,
    note: str(b.note, 1200),
    docId: uuidOrNull(b.docId),
  };
  if (kind === 'contracts') {
    const person = staff.find((x) => x.id === b.staffId);
    if (!person) throw bad('この園の職員台帳から選んでください。');
    const start = date(b.start),
      end = b.end ? date(b.end) : '';
    if (end && end < start) throw bad('契約の終了日が開始日より前です。');
    if (!['入職', '更新', '退職', '誓約書', 'その他'].includes(b.action)) throw bad('手続きを選んでください。');
    return { ...common, staffId: person.id, person: person.name, action: b.action, start, end };
  }
  if (kind === 'inspection') {
    const checks = String(b.checks ?? '')
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (
      !checks.length ||
      checks.length > 50 ||
      checks.some((t) => t.length > 150) ||
      new Set(checks).size !== checks.length
    )
      throw bad('確認項目を重複なしで1〜50行、1行150文字までで入力してください。');
    const done = checks.filter((t) => Array.isArray(b.done) && b.done.includes(t));
    if (closed(kind, b) && done.length !== checks.length)
      throw bad('全項目をチェックしてから確認済みにしてください。');
    return { ...common, checks, done };
  }
  const result = allowance(b);
  if (closed(kind, b) && result.balance !== 0 && !common.note)
    throw bad('差額があるため、理由をメモに記入してください。');
  return {
    ...common,
    ...result,
    municipality: required(b.municipality, '自治体'),
    basis: required(b.basis, '根拠資料'),
    updated: date(b.updated),
  };
}
const columns = ['基準額', '対象人数', '加算率', '配分予定額'];
function book(kind: Kind, nursery: string, rows: Entry[]) {
  const extra =
    kind === 'contracts'
      ? ['職員', '手続き', '開始日', '終了日']
      : kind === 'inspection'
        ? ['項目', '確認数', '未確認']
        : ['自治体', '根拠', '基準改定日', ...columns, '試算額', '差額'];
  return tableXlsx([
    {
      name: specs[kind].name,
      title: nursery + '　' + specs[kind].name,
      notes:
        kind === 'allowance'
          ? ['試算のみ。基準額 × 対象人数 × 加算率（％）を円未満切り捨て。自治体の最新の要項と照合してください。']
          : [],
      header: ['件名', '担当', '期限', '進捗', ...extra, 'メモ', '確認者', '確認日', '関連書類ID'],
      rows: rows.map((r) => [
        r.title,
        r.owner,
        r.due,
        r.status,
        ...(kind === 'contracts'
          ? [r.person, r.action, r.start, r.end]
          : kind === 'inspection'
            ? [r.checks.join('／'), r.done.length, r.checks.filter((t: string) => !r.done.includes(t)).join('／')]
            : [r.municipality, r.basis, r.updated, r.unit, r.count, r.rate, r.planned, r.total, r.balance]),
        r.note,
        r.checker,
        r.checked,
        r.docId,
      ]),
    },
  ]);
}

export function operationRoutes(app: Hono<Env>, deps: Deps) {
  const { db } = deps;
  async function context(c: C) {
    const k = c.req.param('kind') as Kind;
    if (!Object.hasOwn(specs, k)) throw notFound();
    const me = requireFeature(c, k);
    if (me.isShared || (me.role !== 'hq' && (k === 'contracts' || me.role !== 'director'))) throw forbidden();
    const nid = uuidOrNull(c.req.param('nid'));
    if (!nid || (me.role !== 'hq' && me.nurseryId !== nid)) throw notFound();
    const org = me.orgId;
    const n = await db.one('select name from nurseries where org_id=$1 and id=$2', [org, nid]);
    if (!n) throw notFound();
    const store = await storeFor(db, org);
    const ref = await db.one(
      "select path,version from biz_files where org_id=$1 and kind=$2 and scope=$3 and period=''",
      [org, k, nid],
    );
    const rows = ref ? await getJson<Entry[]>(store, ref.path) : [];
    if (!Array.isArray(rows)) throw bad('保存済みの台帳を読み出せません。保存先を確認してください。');
    const staff: Staff[] =
      k === 'contracts'
        ? ((await getJson(store, '業務/職員台帳/職員台帳.json'))?.staff ?? []).filter(
            (s: Staff) => s.nurseryId === nid,
          )
        : [];
    return { me, org, k, nid, store, rows, n, version: ref?.version ?? 0, staff };
  }
  const path = '/api/operations/:kind/:nid';
  app.get(path, async (c) => {
    const { me, k, nid, rows, version, staff } = await context(c);
    const docs = hasFeature(me, 'docs')
      ? await db.q(
          'select id,title from documents where org_id=$1 and nursery_id=$2 order by updated_at desc limit 300',
          [me.orgId, nid],
        )
      : [];
    return c.json({
      rows,
      version,
      states: specs[k].states,
      docs,
      staff: staff.map((s) => ({ id: s.id, name: s.name, no: s.no })),
    });
  });
  app.get(path + '/excel', async (c) => {
    const { k, n, rows } = await context(c);
    return download(c, book(k, n.name, rows), specs[k].name + '.xlsx');
  });
  app.post(path + '/import', async (c) => {
    const { k } = await context(c);
    if (k !== 'allowance') throw notFound();
    const { file } = await readUpload(c, 5 * 1024 * 1024);
    if (!file) throw bad('ファイルを選んでください。');
    const rows = readTable({ bytes: file.bytes, filename: file.name });
    const i = rows.findIndex((r) => columns.every((label) => r.cells.includes(label)));
    if (i < 0) throw bad('必要な列は「' + columns.join('」「') + '」です。率はパーセントの数値で入力してください。');
    const header = rows[i]!.cells;
    const options = rows
      .slice(i + 1)
      .filter((r) => r.cells.some(Boolean))
      .map((r) => {
        const [unit, count, rate, planned] = columns.map((label) => r.cells[header.indexOf(label)]);
        return {
          title: r.cells[header.indexOf('件名')] || r.where,
          ...allowance({ unit, count, rate: rate?.replace(/[%％]$/, ''), planned }),
        };
      });
    if (!options.length || options.length > 500) throw bad('1〜500件の表を選んでください。');
    return c.json({ options });
  });
  app.put(path, async (c) => {
    const { org, k, n, nid, rows, version, me, store, staff } = await context(c);
    const b = await c.req.json(),
      index = b?.id ? rows.findIndex((x) => x.id === b.id) : -1;
    const conflict = new HttpError(409, 'VERSION', 'ほかの人が台帳を更新しました。開き直して確認してください。');
    if (version !== b?.version) throw conflict;
    if (b.id && index < 0) throw notFound();
    if (b.remove === true && index >= 0) rows.splice(index, 1);
    else {
      const r = clean(k, b, staff);
      if (
        r.docId &&
        (!hasFeature(me, 'docs') ||
          !(await db.one('select 1 from documents where org_id=$1 and nursery_id=$2 and id=$3', [org, nid, r.docId])))
      )
        throw notFound();
      if (closed(k, r) && !b.confirmed) throw bad('内容を確認し、確認欄にチェックしてください。');
      const row = {
        ...r,
        id: b.id || randomUUID(),
        checker: closed(k, r) ? me.name : '',
        checked: closed(k, r) ? todayJst(deps.now()) : '',
      };
      if (index >= 0) rows[index] = row;
      else rows.push(row);
    }
    rows.sort((a, b) => a.due.localeCompare(b.due));
    // 同時保存時も他方のファイルを上書きしない。参照の入替だけをDBで原子的に行う。
    const target = '業務/' + specs[k].name + '/' + nid + '/第' + (version + 1) + '版-' + randomUUID();
    const jp = target + '.json',
      xp = target + '.xlsx';
    const j = await putJson(store, jp, rows);
    const x = await store.put(
      xp,
      book(k, n.name, rows),
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    const stats = { count: rows.length, closed: rows.filter((r) => closed(k, r)).length };
    const saved = await db.tx(async (tx) => {
      const next = await tx.one(
        `insert into biz_files(org_id,kind,scope,path,ref,xlsx_path,xlsx_ref,stats,updated_by)
        values($1,$2,$3,$4,$5,$6,$7,$8,$9) on conflict (org_id,kind,scope,period) do update set
        path=excluded.path,ref=excluded.ref,xlsx_path=excluded.xlsx_path,xlsx_ref=excluded.xlsx_ref,stats=excluded.stats,
        version=biz_files.version+1,updated_by=excluded.updated_by,updated_at=now() where biz_files.version=$10 returning version`,
        [org, k, nid, jp, j.ref, xp, x.ref, JSON.stringify(stats), me.id, version],
      );
      if (next) await audit(tx, me, k + '_save', nid, { version: next.version });
      return next;
    });
    if (!saved) throw conflict;
    return c.json({ version: saved.version, rows });
  });
}
