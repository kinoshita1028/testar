// 資料の登録、書式（園のファイル）の登録、書類づくり（書式に直接記入して出力）。
import type { Hono } from 'hono';
import { unzipSync } from 'fflate';
import type { Me } from './auth.ts';
import { isLeader } from './auth.ts';
import { HttpError, bad, forbidden, notFound, type Deps, type Env, str, uuidOrNull, can, audit, bump, readUpload, download } from './http.ts';
import { addMaterial, visibleWhere, KINDS, extOf, fiscalYearOf, todayJst } from './materials.ts';
import { scanTemplate, fillTemplate, autoValues, groundingFlags, FormError, AUTO_LABELS, AUTO_SOURCES, type Field } from './forms.ts';
import { parseYmd, type AutoContext } from './lib/ooxml/fields.ts';

const SUPPORTED = ['xlsx', 'docx', 'pdf', 'txt', 'md', 'csv'];
const guessKind = (name: string) => (/年間|行事|計画/.test(name) ? '年間計画' : /マニュアル|手順|対応/.test(name) ? 'マニュアル' : /方針|理念|目標/.test(name) ? '方針' : /担当|当番|分担/.test(name) ? '担当表' : 'その他');
const STATUS_LABEL: Record<string, string> = { draft: '下書き', done: 'できあがり', requested: '確認待ち', confirmed: '確認済み', returned: '差し戻し', recheck: '再確認待ち' };

export function docRoutes(app: Hono<Env>, deps: Deps): void {
  const { db, ai } = deps;

  /* ================= 資料 ================= */
  const scopeOf = (me: Me, f: Record<string, string>) => {
    const nurseryId = me.role === 'hq' ? uuidOrNull(f.nurseryId) : me.nurseryId;
    if (!can.manageScoped(me, nurseryId) && !(me.role === 'hq' && !nurseryId)) throw forbidden();
    const audience = (['all', 'leaders', 'hq'].includes(f.audience ?? '') ? f.audience : 'all') as 'all' | 'leaders' | 'hq';
    if (audience === 'hq' && me.role !== 'hq') throw forbidden();
    return { nurseryId, audience };
  };
  app.get('/api/materials', async (c) => {
    const me = c.get('me');
    const rows = await db.q(`select m.id, m.title, m.kind, m.fiscal_year, m.filename, m.status, m.note, m.audience, m.nursery_id, coalesce(n.name,'') as nursery, m.chunk_count, m.created_at
      from materials m left join nurseries n on n.id = m.nursery_id where ${visibleWhere(me)} order by m.created_at desc`, [me.orgId, me.nurseryId]);
    return c.json({ materials: rows.map((r) => ({ ...r, canManage: can.manageScoped(me, r.nursery_id) || me.role === 'hq' })), kinds: KINDS, canRegister: me.role !== 'staff' });
  });
  app.post('/api/materials', async (c) => {
    const me = c.get('me'); if (me.role === 'staff') throw forbidden();
    const { fields, file } = await readUpload(c); if (!file) throw bad('ファイルを選んでください。');
    if (!SUPPORTED.includes(extOf(file.name))) throw bad('このファイルの種類は読み取れません。Excel（.xlsx）・Word（.docx）・PDF・テキスト（.txt / .csv）で登録してください。');
    const { nurseryId, audience } = scopeOf(me, fields);
    const r = await addMaterial(db, ai, me, { title: str(fields.title, 80) || file.name.replace(/\.[a-z0-9]+$/i, ''), kind: KINDS.includes(fields.kind ?? '') ? fields.kind! : guessKind(file.name),
      fiscalYear: Number(fields.fiscalYear) || null, nurseryId, audience, filename: file.name, bytes: file.bytes });
    await audit(db, me, 'material_create', r.id);
    return c.json({ material: r });
  });
  /** Google ドライブ・OneDrive のフォルダを ZIP にしたものを、まとめて取り込む */
  app.post('/api/materials/zip', async (c) => {
    const me = c.get('me'); if (me.role === 'staff') throw forbidden();
    const { fields, file } = await readUpload(c, 60 * 1024 * 1024); if (!file || extOf(file.name) !== 'zip') throw bad('ZIP ファイルを選んでください。');
    const { nurseryId, audience } = scopeOf(me, fields);
    let total = 0, count = 0; const picked: { name: string; bytes: Uint8Array }[] = []; const skipped: string[] = [];
    let entries: Record<string, Uint8Array>;
    try {
      entries = unzipSync(file.bytes, { filter: (f) => { if (f.name.endsWith('/') || /(^|\/)(\.|__MACOSX)/.test(f.name)) return false; count++; total += f.originalSize; if (count > 300 || total > 200 * 1024 * 1024) throw new Error('too big'); return SUPPORTED.includes(extOf(f.name)) && f.originalSize <= 20 * 1024 * 1024; } });
    } catch { throw bad('この ZIP は取り込めませんでした（ファイルが多すぎる・大きすぎる・こわれている）。フォルダを小さく分けて、もう一度ためしてください。'); }
    for (const [name, bytes] of Object.entries(entries)) picked.push({ name: name.split('/').pop()!.normalize('NFC'), bytes });
    const results: unknown[] = [];
    for (const p of picked.slice(0, 100)) {
      const r = await addMaterial(db, ai, me, { title: p.name.replace(/\.[a-z0-9]+$/i, '').slice(0, 80), kind: guessKind(p.name), fiscalYear: Number(fields.fiscalYear) || null, nurseryId, audience, filename: p.name.slice(-120), bytes: p.bytes });
      results.push({ title: p.name, ...r });
    }
    if (count > picked.length) skipped.push(`読み取れない種類のファイル ${count - picked.length} 件は、とばしました。`);
    await audit(db, me, 'material_zip', '', { n: results.length });
    return c.json({ results, skipped });
  });
  const material = async (me: Me, id: string | undefined, cols = 'm.id, m.title, m.kind, m.fiscal_year, m.filename, m.status, m.note, m.audience, m.nursery_id, m.chunk_count, m.created_at') => {
    const m = await db.one(`select ${cols} from materials m where ${visibleWhere(me)} and m.id = $3`, [me.orgId, me.nurseryId, uuidOrNull(id)]);
    if (!m) throw notFound(); return m;
  };
  app.get('/api/materials/:id', async (c) => {
    const me = c.get('me'); const m = await material(me, c.req.param('id'));
    const chunks = await db.q('select ordinal, heading, locator, body from chunks where org_id = $1 and material_id = $2 order by ordinal limit 400', [me.orgId, m.id]);
    return c.json({ material: { ...m, canManage: can.manageScoped(me, m.nursery_id) || me.role === 'hq' }, chunks });
  });
  app.get('/api/materials/:id/file', async (c) => { const m = await material(c.get('me'), c.req.param('id'), 'm.filename, m.bytes'); return download(c, m.bytes, m.filename); });
  app.delete('/api/materials/:id', async (c) => {
    const me = c.get('me'); const m = await material(me, c.req.param('id'));
    if (!(can.manageScoped(me, m.nursery_id) || me.role === 'hq')) throw forbidden();
    await db.q('delete from materials where id = $1', [m.id]); await audit(db, me, 'material_delete', m.id);
    return c.json({ ok: true });
  });

  /* ================= 書式 ================= */
  const tplVisible = (me: Me) => (me.role === 'hq' ? 't.org_id = $1 and ($2::uuid is null or true)' : 't.org_id = $1 and (t.nursery_id is null or t.nursery_id = $2)');
  const canTpl = (me: Me, t: { nursery_id: string | null }) => me.role === 'hq' || can.manageScoped(me, t.nursery_id);
  const template = async (me: Me, id: string | undefined | null, cols = 't.id, t.name, t.filename, t.kind, t.fields, t.notices, t.published, t.nursery_id') => {
    const t = await db.one(`select ${cols} from templates t where ${tplVisible(me)} and t.id = $3`, [me.orgId, me.nurseryId, uuidOrNull(id)]);
    if (!t || (!t.published && t.published !== undefined && !canTpl(me, t))) throw notFound(); return t;
  };
  app.get('/api/templates', async (c) => {
    const me = c.get('me');
    const rows = await db.q(`select t.id, t.name, t.filename, t.kind, t.published, t.nursery_id, coalesce(n.name,'') as nursery, jsonb_array_length(t.fields) as field_count, t.created_at
      from templates t left join nurseries n on n.id = t.nursery_id where ${tplVisible(me)} order by t.created_at desc`, [me.orgId, me.nurseryId]);
    return c.json({ templates: rows.filter((t) => t.published || canTpl(me, t)).map((t) => ({ ...t, canManage: canTpl(me, t) })), canRegister: me.role !== 'staff', autoLabels: AUTO_LABELS, autoSources: AUTO_SOURCES });
  });
  app.post('/api/templates', async (c) => {
    const me = c.get('me'); if (me.role === 'staff') throw forbidden();
    const { fields, file } = await readUpload(c, 10 * 1024 * 1024); if (!file) throw bad('ファイルを選んでください。');
    const nurseryId = me.role === 'hq' ? uuidOrNull(fields.nurseryId) : me.nurseryId;
    let scan; try { scan = scanTemplate(file.bytes, file.name); } catch (e) { if (e instanceof FormError) throw bad(e.message); throw bad('このファイルは読み取れませんでした。Excel（.xlsx）か Word（.docx）のファイルを登録してください。'); }
    const t = await db.one('insert into templates (org_id, nursery_id, name, filename, kind, bytes, fields, notices, created_by) values ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9) returning id',
      [me.orgId, nurseryId, str(fields.name, 60) || file.name.replace(/\.[a-z0-9]+$/i, ''), file.name, scan.kind, Buffer.from(file.bytes), JSON.stringify(scan.fields), JSON.stringify(scan.notices), me.id]);
    await audit(db, me, 'template_create', t.id);
    return c.json({ id: t.id });
  });
  app.get('/api/templates/:id', async (c) => { const me = c.get('me'); const t = await template(me, c.req.param('id')); return c.json({ template: { ...t, canManage: canTpl(me, t) }, autoLabels: AUTO_LABELS }); });
  app.get('/api/templates/:id/file', async (c) => { const t = await template(c.get('me'), c.req.param('id'), 't.filename, t.bytes, t.published, t.nursery_id'); return download(c, t.bytes, t.filename); });
  app.put('/api/templates/:id', async (c) => {
    const me = c.get('me'); const t = await template(me, c.req.param('id')); if (!canTpl(me, t)) throw forbidden();
    const b = await c.req.json(); const old: Field[] = t.fields;
    // 欄は「読み取った欄」の中から選び直すだけ（場所は変えさせない）。名前・種類・AI で整えるか、を直せる。
    const fields: Field[] = (Array.isArray(b.fields) ? b.fields : old).map((f: any) => {
      const o = old.find((x) => x.key === f.key); if (!o) return null;
      const kind = f.kind === 'auto' ? 'auto' : 'text';
      return { ...o, label: str(f.label, 40) || o.label, kind, autoSource: kind === 'auto' ? ((AUTO_SOURCES as readonly string[]).includes(f.autoSource) ? f.autoSource : o.autoSource ?? 'date_dow') : undefined,
        ai: kind === 'text' && !!f.ai, input: ['area', 'line', 'number'].includes(f.input) ? f.input : o.input } as Field;
    }).filter(Boolean);
    if (!fields.length) throw bad('記入する欄が 1 つもありません。');
    await db.q('update templates set name = $2, fields = $3::jsonb, published = $4 where id = $1', [t.id, str(b.name, 60) || t.name, JSON.stringify(fields), !!b.published]);
    await audit(db, me, 'template_update', t.id);
    return c.json({ ok: true });
  });
  app.delete('/api/templates/:id', async (c) => {
    const me = c.get('me'); const t = await template(me, c.req.param('id')); if (!canTpl(me, t)) throw forbidden();
    await db.q('delete from templates where id = $1', [t.id]); await audit(db, me, 'template_delete', t.id);
    return c.json({ ok: true });
  });
  /** ためしに記入：見本の文字を入れたファイルを返す（登録した人が、欄の場所を目で確かめる） */
  app.get('/api/templates/:id/sample', async (c) => {
    const me = c.get('me'); const t = await template(me, c.req.param('id'), 't.id, t.name, t.filename, t.kind, t.fields, t.bytes, t.published, t.nursery_id'); if (!canTpl(me, t)) throw forbidden();
    const vals = Object.fromEntries((t.fields as Field[]).filter((f) => f.kind === 'text').map((f) => [f.key, f.input === 'number' ? '18' : f.choices?.[0] ?? `（${f.label}の見本）ここに文章が入ります。`]));
    const ctx: AutoContext = { date: todayJst(deps.now()), orgName: me.orgName, nurseryName: me.nurseryName || 'みほん保育園', className: 'ぱんだ組（3歳児）', classStaff: ['山田 はな', '佐藤 みどり'], writer: me.name };
    return download(c, fillTemplate(t.bytes, t.fields, vals, ctx), `見本_${t.name}.${t.kind}`);
  });

  /* ================= 書類 ================= */
  const docCols = `d.id, d.title, d.doc_date, d.memo, d.vals, d.flags, d.status, d.version, d.review_comment, d.reviewed_at, d.user_id, d.nursery_id, d.class_id, d.template_id, d.updated_at,
    u.name as writer, coalesce(c.name,'') as class_name, coalesce(c.age,'') as class_age, coalesce(n.name,'') as nursery, coalesce(r.name,'') as reviewer`;
  const docFrom = `documents d join users u on u.id = d.user_id left join classes c on c.id = d.class_id left join nurseries n on n.id = d.nursery_id left join users r on r.id = d.reviewed_by`;
  const doc = async (me: Me, id: string | undefined) => {
    const d = await db.one(`select ${docCols} from ${docFrom} where d.org_id = $1 and d.id = $2`, [me.orgId, uuidOrNull(id)]);
    if (!d || !can.viewDoc(me, d)) throw notFound(); return d;
  };
  const ctxOf = async (me: Me, d: any): Promise<AutoContext> => {
    const staff = d.class_id ? await db.q<{ name: string }>('select u.name from class_staff cs join users u on u.id = cs.user_id where cs.class_id = $1 order by u.name', [d.class_id]) : [];
    return { date: d.doc_date, orgName: me.orgName, nurseryName: d.nursery, className: d.class_name + (d.class_age ? `（${d.class_age}）` : ''), classStaff: staff.map((s) => s.name), writer: d.writer };
  };
  const present = async (me: Me, d: any) => {
    const t = d.template_id ? await db.one('select name, kind, fields from templates where org_id = $1 and id = $2', [me.orgId, d.template_id]) : null;
    const fields: Field[] = t?.fields ?? [];
    return { ...d, statusLabel: STATUS_LABEL[d.status], templateName: t?.name ?? '（書式が消されています）', fileKind: t?.kind ?? '', fields: fields.map(({ places, ...f }) => f), auto: autoValues(fields, await ctxOf(me, d)),
      mine: d.user_id === me.id, canReview: can.reviewDoc(me, d) && ['requested', 'recheck'].includes(d.status), openFlags: (d.flags as any[]).filter((f) => !f.resolved).length };
  };

  app.get('/api/documents', async (c) => {
    const me = c.get('me'); const scope = c.req.query('scope') ?? 'mine';
    const where = scope !== 'mine' && me.role === 'hq' ? 'true' : scope !== 'mine' && isLeader(me) ? 'd.nursery_id = $3::uuid' : 'd.user_id = $2::uuid';
    const rows = await db.q(`select d.id, d.title, d.doc_date, d.status, d.updated_at, d.user_id, u.name as writer, coalesce(c.name,'') as class_name, coalesce(n.name,'') as nursery
      from ${docFrom} where d.org_id = $1 and ${where} and ($2::uuid is not null) and ($3::uuid is null or true) order by d.updated_at desc limit 200`, [me.orgId, me.id, me.nurseryId]);
    return c.json({ documents: rows.map((r) => ({ ...r, statusLabel: STATUS_LABEL[r.status], mine: r.user_id === me.id })) });
  });
  app.post('/api/documents', async (c) => {
    const me = c.get('me'); if (me.role === 'hq') throw bad('本部の人は、書類を作りません（園の人が作った書類を見ることができます）。');
    const b = await c.req.json(); const t = await template(me, b.templateId); if (!t.published) throw bad('この書式は、まだ「使えるようにする」になっていません。');
    const date = str(b.date, 10); if (!parseYmd(date)) throw bad('日付を選んでください。');
    const cls = await db.one('select id, name, age from classes where org_id = $1 and id = $2 and nursery_id = $3', [me.orgId, uuidOrNull(b.classId), me.nurseryId]);
    const needsClass = (t.fields as Field[]).some((f) => f.kind === 'auto' && (f.autoSource === 'class_name' || f.autoSource === 'class_staff'));
    if (!cls && needsClass) throw bad('クラスを選んでください。');
    const p = parseYmd(date)!; const title = `${t.name} ${p.m}月${p.d}日${cls ? ' ' + cls.name : ''}`;
    const d = await db.one('insert into documents (org_id, nursery_id, class_id, user_id, template_id, title, doc_date) values ($1,$2,$3,$4,$5,$6,$7) returning id', [me.orgId, me.nurseryId, cls?.id ?? null, me.id, t.id, title, date]);
    const same = await db.q(`select id, title from documents where org_id = $1 and template_id = $2 and doc_date = $3 and coalesce(class_id::text,'') = $4 and id <> $5 limit 3`, [me.orgId, t.id, date, cls?.id ?? '', d.id]);
    return c.json({ id: d.id, same });
  });
  app.get('/api/documents/:id', async (c) => { const me = c.get('me'); return c.json({ document: await present(me, await doc(me, c.req.param('id'))) }); });

  const keepFlags = (flags: any[], vals: Record<string, string>) => flags.filter((f) => typeof f?.key === 'string' && typeof f.phrase === 'string' && String(vals[f.key] ?? '').includes(f.phrase))
    .map((f) => ({ key: f.key, phrase: f.phrase, reason: str(f.reason, 80), resolved: !!f.resolved }));
  /** 保存。ほかの端末で先に保存されていたら、上書きせずに別の書類として残す。確認済みを直したら再確認待ちに戻す。 */
  app.put('/api/documents/:id', async (c) => {
    const me = c.get('me'); const d = await doc(me, c.req.param('id')); if (d.user_id !== me.id) throw forbidden();
    const b = await c.req.json(); const t = d.template_id ? await db.one('select fields from templates where id = $1', [d.template_id]) : null;
    const keys = new Set(((t?.fields ?? []) as Field[]).filter((f) => f.kind === 'text').map((f) => f.key));
    const vals: Record<string, string> = {}; for (const [k, v] of Object.entries(b.vals ?? {})) if (keys.has(k)) vals[k] = String(v ?? '').slice(0, 8000);
    const memo = String(b.memo ?? '').slice(0, 8000); const flags = keepFlags(Array.isArray(b.flags) ? b.flags : [], vals);
    if (Number(b.version) !== d.version) {
      const copy = await db.one(`insert into documents (org_id, nursery_id, class_id, user_id, template_id, title, doc_date, memo, vals, flags) values ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb) returning id`,
        [me.orgId, d.nursery_id, d.class_id, me.id, d.template_id, (d.title + '（別保存）').slice(0, 120), d.doc_date, memo, JSON.stringify(vals), JSON.stringify(flags)]);
      return c.json({ copied: true, id: copy.id, message: 'ほかの端末で先に保存されていたので、上書きせず「別保存」として残しました。' });
    }
    const status = d.status === 'confirmed' ? 'recheck' : d.status === 'done' && flags.some((f) => !f.resolved) ? 'draft' : d.status;
    const r = await db.one(`update documents set memo = $3, vals = $4::jsonb, flags = $5::jsonb, status = $6, version = version + 1, updated_at = now() where id = $1 and version = $2 returning version, status`,
      [d.id, d.version, memo, JSON.stringify(vals), JSON.stringify(flags), status]);
    if (!r) throw new HttpError(409, 'CHANGED', 'ほかの端末で保存されました。画面を開き直してください。');
    return c.json({ version: r.version, status: r.status, statusLabel: STATUS_LABEL[r.status], flags });
  });

  /** AI で整える：入力メモだけを材料にして、欄ごとの文章を作る。入力にないことは足さない。 */
  app.post('/api/documents/:id/draft', async (c) => {
    const me = c.get('me'); const d = await doc(me, c.req.param('id')); if (d.user_id !== me.id) throw forbidden();
    const b = await c.req.json(); const memo = String(b.memo ?? '').trim().slice(0, 6000); if (memo.length < 5) throw bad('メモを入れてください（短くて大丈夫です）。');
    const t = await db.one('select name, fields from templates where org_id = $1 and id = $2', [me.orgId, d.template_id]); if (!t) throw bad('書式が見つかりません。');
    const targets = (t.fields as Field[]).filter((f) => f.kind === 'text'); if (!targets.some((f) => f.ai)) throw bad('この書式には、AI で整える欄がありません。');
    const ctx = await ctxOf(me, d);
    const sys = `あなたは、保育の記録を整える係です。保育者が書いた短いメモを、書類の欄ごとの文章に整えます。
# きまり（かならず守る）
1. 【入力メモ】に書いてあることだけを使う。メモにない出来事・子どもの発言・名前・人数・時刻・気持ちを、想像で足さない。
2. メモに材料がない欄は、空の文字 "" にする。むりに埋めない。
3. 保育の記録の書き方で、簡潔に書く（「〜した。」「〜していた。」）。メモの言葉をなるべく生かす。
4. 子どもの発言は、メモにあるものだけを「」で書く。
5. 欄の「めやす」の字数をこえない。「選ぶ」とある欄は、メモにはっきり書いてあるときだけ、選択肢の言葉をそのまま入れる。「数字だけ」とある欄は、メモにその数字があるときだけ、数字だけを入れる。
6. メモの内容があいまいで、書いてよいか迷った言い回しは unsure に入れる（key・phrase は書いた文の中の言葉そのまま・reason）。
# 出力（JSON だけ）
{"fields":{"欄のkey":"文章"},"unsure":[{"key":"欄のkey","phrase":"文の中の言葉","reason":"理由"}]}`;
    const user = `【書類】${t.name}（${ctx.date}・${ctx.className || 'クラスなし'}）\n【入力メモ】\n${memo}\n【整える欄】\n${targets.map((f) => `- ${f.key}（${f.label}）${f.choices?.length ? `選ぶ：${f.choices.join('／')}` : f.input === 'number' ? '数字だけ' : `めやす${f.multiline ? 200 : 40}字`}`).join('\n')}\n【出力】JSON`;
    const r = await ai.json([{ role: 'system', content: sys }, { role: 'user', content: user }]);
    await db.q('insert into ai_usage (org_id, user_id, kind, tokens_in, tokens_out) values ($1,$2,$3,$4,$5)', [me.orgId, me.id, 'draft', r.usage.in, r.usage.out]);
    const vals: Record<string, string> = {}; for (const f of targets) {
      const raw = r.data?.fields?.[f.key]; let v = typeof raw === 'string' ? raw.trim().slice(0, 4000) : typeof raw === 'number' ? String(raw) : null; if (v === null) continue;
      if (f.choices?.length) { if (!f.choices.includes(v)) continue; } else if (f.input === 'number') { v = (/\d+(?:\.\d+)?/.exec(v.normalize('NFKC'))?.[0]) ?? ''; }
      if (!f.ai && !v) continue;   // 自分で書く欄は、メモから拾えたときだけ入れる
      vals[f.key] = v;
    }
    const flags = groundingFlags(memo, vals, `${ctx.className} ${ctx.classStaff.join(' ')} ${ctx.writer}`).map((f) => ({ ...f, resolved: false }));
    for (const u of Array.isArray(r.data?.unsure) ? r.data.unsure : []) {
      if (typeof u?.key === 'string' && typeof u.phrase === 'string' && u.phrase && String(vals[u.key] ?? '').includes(u.phrase) && !flags.some((f) => f.key === u.key && f.phrase === u.phrase))
        flags.push({ key: u.key, phrase: u.phrase.slice(0, 80), reason: str(u.reason, 80) || 'AI が迷ったところです', resolved: false });
    }
    return c.json({ vals, flags, aiReal: ai.real, soft: targets.filter((f) => !f.ai).map((f) => f.key) });
  });

  app.post('/api/documents/:id/status', async (c) => {
    const me = c.get('me'); const d = await doc(me, c.req.param('id')); const b = await c.req.json(); const action = str(b.action, 20);
    const open = (d.flags as any[]).some((f) => !f.resolved); const gate = () => { if (open) throw bad('「たしかめてね」の印が残っています。文を直すか、「このままでよい」を押してください。', 'NEEDS_CHECK'); };
    let status = d.status; let comment = d.review_comment; let reviewer: string | null = null;
    if (action === 'finish' && d.user_id === me.id && ['draft', 'returned'].includes(d.status)) { gate(); status = 'done'; }
    else if (action === 'request' && d.user_id === me.id && ['draft', 'done', 'returned'].includes(d.status)) { gate(); status = 'requested'; }
    else if (action === 'reopen' && d.user_id === me.id && ['done', 'requested'].includes(d.status)) status = 'draft';
    else if (action === 'confirm' && can.reviewDoc(me, d) && ['requested', 'recheck'].includes(d.status)) { status = 'confirmed'; comment = str(b.comment, 500); reviewer = me.id; }
    else if (action === 'return' && can.reviewDoc(me, d) && ['requested', 'recheck'].includes(d.status)) { comment = str(b.comment, 500); if (!comment) throw bad('直してほしいところを、ひとこと書いてください。'); status = 'returned'; reviewer = me.id; }
    else throw bad('いまは、その操作はできません。');
    await db.q(`update documents set status = $2, review_comment = $3, reviewed_by = coalesce($4, reviewed_by), reviewed_at = case when $4::uuid is null then reviewed_at else now() end, version = version + 1, updated_at = now() where id = $1`, [d.id, status, comment, reviewer]);
    if (action === 'finish' || (action === 'request' && d.status !== 'done')) await bump(db, me, 'docs');
    await audit(db, me, 'doc_' + action, d.id);
    return c.json({ status, statusLabel: STATUS_LABEL[status] });
  });
  /** 記入済みファイル：元の書式の必要なところだけを書きかえて返す */
  app.get('/api/documents/:id/file', async (c) => {
    const me = c.get('me'); const d = await doc(me, c.req.param('id'));
    if ((d.flags as any[]).some((f) => !f.resolved)) throw bad('「たしかめてね」の印が残っています。先に片づけてください。', 'NEEDS_CHECK');
    const t = d.template_id ? await db.one('select kind, fields, bytes from templates where org_id = $1 and id = $2', [me.orgId, d.template_id]) : null;
    if (!t) throw bad('書式が消されているため、ファイルを作れません。');
    let bytes: Uint8Array; try { bytes = fillTemplate(t.bytes, t.fields, d.vals, await ctxOf(me, d)); } catch (e) { console.error('[fill]', String((e as Error)?.message ?? '').slice(0, 200)); throw bad('ファイルを作れませんでした。書式を登録し直すと直ることがあります。園長・本部に知らせてください。'); }
    return download(c, bytes, `${d.title.replace(/[\\/:*?"<>|]/g, '_')}.${t.kind}`);
  });
  app.delete('/api/documents/:id', async (c) => {
    const me = c.get('me'); const d = await doc(me, c.req.param('id')); if (d.user_id !== me.id || !['draft', 'returned', 'done'].includes(d.status)) throw forbidden();
    await db.q('delete from documents where id = $1', [d.id]); return c.json({ ok: true });
  });
}
