// デモ法人（架空）を入れる。人の名前・園の名前は、すべて作りものです。
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Db } from '../server/db.ts';
import type { Ai } from '../server/ai.ts';
import { hashPassword } from '../server/auth.ts';
import { addMaterial, fiscalYearOf, todayJst } from '../server/materials.ts';
import { scanTemplate } from '../server/forms.ts';
import { readPackage, getText, writePackage } from '../server/lib/ooxml/zip.ts';

export const DEMO_PASSWORD = 'hoiku-demo';
const enc = (s: string) => new TextEncoder().encode(s);

export async function seedDemo(db: Db, ai: Ai, code = 'mihon'): Promise<boolean> {
  if (await db.one('select 1 as x from orgs where code = $1', [code])) return false;
  const fy = fiscalYearOf(todayJst()); const pw = await hashPassword(DEMO_PASSWORD);
  // 2 台が同時に起動したとき：先に入れた台だけが続ける（あとの台は、何もしないで返る）
  const made = await db.one<{ id: string }>('insert into orgs (code, name) values ($1,$2) on conflict (code) do nothing returning id', [code, 'みほん福祉会（デモ）']);
  if (!made) return false;
  const org = made.id;
  const nursery = async (name: string, sort: number) => (await db.one('insert into nurseries (org_id, name, sort) values ($1,$2,$3) returning id', [org, name, sort]))!.id as string;
  const n1 = await nursery('みほん第一保育園', 1), n2 = await nursery('みほん第二保育園', 2);
  const cls = async (n: string, name: string, age: string, head: number, sort: number) => (await db.one('insert into classes (org_id, nursery_id, name, age, headcount, fiscal_year, sort) values ($1,$2,$3,$4,$5,$6,$7) returning id', [org, n, name, age, head, fy, sort]))!.id as string;
  const c1 = { hiyoko: await cls(n1, 'ひよこ組', '0歳児', 9, 1), usagi: await cls(n1, 'うさぎ組', '1歳児', 12, 2), risu: await cls(n1, 'りす組', '2歳児', 15, 3), panda: await cls(n1, 'ぱんだ組', '3歳児', 18, 4), kirin: await cls(n1, 'きりん組', '4歳児', 20, 5), zou: await cls(n1, 'ぞう組', '5歳児', 22, 6) };
  const c2 = { kuma: await cls(n2, 'くま組', '3歳児', 16, 1), tori: await cls(n2, 'ことり組', '1歳児', 10, 2) };
  const user = async (login: string, name: string, role: string, n: string | null, classes: string[] = [], extra: { owner?: boolean; audit?: boolean } = {}) => {
    const id = (await db.one('insert into users (org_id, login_id, name, role, nursery_id, pw_hash, must_change, is_owner, can_audit) values ($1,$2,$3,$4,$5,$6,false,$7,$8) returning id', [org, login, name, role, n, pw, !!extra.owner, !!extra.audit]))!.id as string;
    for (const c of classes) await db.q('insert into class_staff (org_id, class_id, user_id) values ($1,$2,$3)', [org, c, id]);
    return id;
  };
  const rijicho = await user('rijicho', '大野 さとこ', 'hq', null, [], { owner: true, audit: true });
  await user('honbu', '川村 まなぶ', 'hq', null);
  const encho = await user('encho', '石井 ようこ', 'director', n1);
  await user('shunin', '小林 あきら', 'chief', n1);
  const hana = await user('hana', '山田 はな', 'staff', n1, [c1.panda]);
  await user('midori', '佐藤 みどり', 'staff', n1, [c1.panda]);
  await user('taiyo', '中野 たいよう', 'staff', n1, [c1.usagi]);
  await user('encho2', '森本 かずえ', 'director', n2);
  await user('sora', '青木 そら', 'staff', n2, [c2.kuma]);
  // 共有アカウント（園ごとに、主任用と職員用を 1 つずつ。みんなで同じ ID とパスワードを使う）
  const shared = (login: string, name: string, role: string, n: string) => db.q('insert into users (org_id, login_id, name, role, nursery_id, pw_hash, must_change, is_shared) values ($1,$2,$3,$4,$5,$6,false,true)', [org, login, name, role, n, pw]);
  await shared('shunin1', 'みほん第一保育園 主任', 'chief', n1); await shared('staff1', 'みほん第一保育園 職員', 'staff', n1);
  await shared('shunin2', 'みほん第二保育園 主任', 'chief', n2); await shared('staff2', 'みほん第二保育園 職員', 'staff', n2);
  // メールアドレスでも入れる見本（架空のアドレス。Google／Microsoft でログインは、このメールと一致したときだけ入れる）
  await db.q(`update users set email = 'honbu@mihon.example' where org_id = $1 and login_id = 'honbu'`, [org]);

  const me = (id: string, role: string, n: string | null) => ({ id, orgId: org, role, nurseryId: n } as any);
  const mat = (title: string, kind: string, filename: string, text: string, nurseryId: string | null, audience: 'all' | 'leaders' | 'hq' = 'all', year: number | null = fy) =>
    addMaterial(db, ai, me(rijicho, 'hq', null), { title, kind, fiscalYear: year, nurseryId, audience, filename, bytes: enc(text) });
  await mat('みほん福祉会 保育方針', '方針', '保育方針.md', `# みほん福祉会 保育方針\n\n## 保育理念\n一人ひとりの「やってみたい」を大切にし、あそびの中で育つ力を信じて見守ります。\n\n## 保育目標\n- よく食べ、よくあそび、よく眠る子ども\n- 自分の気持ちを言葉で伝え、友だちの気持ちに気づく子ども\n- 自然にふれ、ふしぎを楽しむ子ども\n\n## 大切にしていること\n### あそび\n雨の日でも体を動かす時間を1日30分以上つくります。室内あそびでは、走りまわるあそびはホールで行い、保育室では行いません。\n### 食事\n苦手な食べ物は、ひと口だけ挑戦することをすすめ、無理に食べさせません。\n### 保護者とのかかわり\nけが（小さなすり傷を含む）があった日は、お迎えのときに担任が口頭で伝え、連絡帳にも書きます。\n`, null, 'all', null);
  await mat(`${fy}年度 年間行事計画（みほん第一保育園）`, '年間計画', '年間行事計画_第一.csv', `月,日,行事,担当,備考\n4月,4月1日,入園式・進級式,石井 ようこ,ホール\n5月,5月14日,春の遠足（3〜5歳児）,小林 あきら,みどり公園。雨のときは5月21日\n6月,6月10日,避難訓練（火災）,佐藤 みどり,10時から。給食室から出火の想定\n7月,7月7日,七夕の会,山田 はな,各クラスで笹かざり\n9月,9月1日,避難訓練（地震・引き渡し）,小林 あきら,保護者への引き渡し訓練をふくむ\n10月,10月10日,運動会,石井 ようこ,雨のときは10月17日\n11月,11月18日,避難訓練（不審者）,,担当はあとで決める\n12月,12月15日,避難訓練（地震）,佐藤 みどり,午睡中の想定。13時30分から\n12月,12月22日,おたのしみ会,山田 はな,ホール\n1月,1月20日,避難訓練（火災）,,\n2月,2月3日,節分の会,中野 たいよう,\n3月,3月19日,卒園式,石井 ようこ,ホール\n`, n1);
  await mat(`${fy}年度 年間行事計画（みほん第二保育園）`, '年間計画', '年間行事計画_第二.csv', `月,日,行事,担当,備考\n6月,6月12日,避難訓練（火災）,青木 そら,\n10月,10月3日,運動会,森本 かずえ,\n12月,12月9日,避難訓練（地震）,森本 かずえ,10時から\n`, n2);
  await mat('災害時対応マニュアル', 'マニュアル', '災害時対応マニュアル.md', `# 災害時対応マニュアル\n\n## 1. 火災のとき\n火災を見つけた職員は、大きな声で周りに知らせ、非常ベルを押します。園長（不在のときは主任）が119番に通報します。\n園児は保育室ごとに園庭へ避難します。0・1歳児は避難車を使います。\n\n## 2. 地震のとき\nゆれている間は、子どもを机の下か部屋の中央に集め、頭を守ります。ゆれがおさまったら、担任が人数を確かめ、園庭へ避難します。\n避難のあと、主任が全クラスの人数を園長に報告します。\n\n## 3. 保護者への連絡\n震度5弱以上のとき、または園長が必要と判断したときは、連絡アプリで全保護者に一斉に知らせます。引き渡しは、引き渡しカードに書かれた人にだけ行います。\n\n## 4. 備蓄\n水と非常食は3日分を倉庫に置きます。毎年9月と3月に、主任が賞味期限を確かめます。\n`, null, 'all', null);
  await mat('保護者対応の手引き（園長・主任用）', 'マニュアル', '保護者対応の手引き.md', `# 保護者対応の手引き（園長・主任用）\n\n## 苦情を受けたとき\n職員から報告を受けたら、その日のうちに園長が保護者に電話をします。内容は苦情記録に残し、3日以内に本部へ報告します。\n\n## けがの報告\n受診が必要なけがは、園長が保護者に直接電話で伝え、事故報告書を当日中に本部へ出します。\n`, null, 'leaders', null);

  // Word の書式の見本（先に入れて、一覧では Excel の日誌が上に来るようにする）。フッターに残っている作業用の注意書きは消す。
  const wPkg = readPackage(readFileSync(fileURLToPath(new URL('./nisshi_lo.docx', import.meta.url))));
  const wChanged = new Map<string, string>();
  for (const e of wPkg.entries) if (/^word\/footer\d*\.xml$/.test(e.name)) { const x = getText(wPkg, e.name); const y = x.replace(/<w:r>(?:(?!<\/w:r>)[\s\S])*?<w:t[^>]*>([^<]*)<\/w:t><\/w:r>/g, (run, t: string) => (/フッターの目印|^P0\s*$|では記入しない/.test(t) ? '' : run)); if (y !== x) wChanged.set(e.name, y); }
  const wBytes = writePackage(wPkg, wChanged, new Date('2026-01-01T00:00:00Z'));
  const wScan = scanTemplate(wBytes, 'クラス日誌.docx');
  await db.q(`insert into templates (org_id, nursery_id, name, filename, kind, bytes, fields, notices, published, created_by, created_at) values ($1,null,$2,$3,$4,$5,$6::jsonb,$7::jsonb,true,$8, now() - interval '1 minute')`,
    [org, 'クラス日誌（Word）', 'クラス日誌.docx', wScan.kind, Buffer.from(wBytes), JSON.stringify(wScan.fields), JSON.stringify(wScan.notices), rijicho]);

  const tplBytes = readFileSync(fileURLToPath(new URL('./nisshi_lo.xlsx', import.meta.url)));
  const scan = scanTemplate(tplBytes, '保育日誌.xlsx');
  const tpl = (await db.one('insert into templates (org_id, nursery_id, name, filename, kind, bytes, fields, notices, published, created_by) values ($1,null,$2,$3,$4,$5,$6::jsonb,$7::jsonb,true,$8) returning id',
    [org, '保育日誌', '保育日誌.xlsx', scan.kind, tplBytes, JSON.stringify(scan.fields), JSON.stringify(scan.notices), rijicho]))!.id;
  const yd = new Date(Date.parse(todayJst() + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10); const today = yd; const [, m, d] = today.split('-').map(Number);   // きのうの日誌（確認待ち）
  await db.q(`insert into documents (org_id, nursery_id, class_id, user_id, template_id, title, doc_date, memo, vals, status) values ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,'requested')`,
    [org, n1, c1.panda, hana, tpl, `保育日誌 ${m}月${d}日 ぱんだ組`, today, '園庭で落ち葉ひろい。集めた葉っぱで「はっぱの顔」を作った。赤い葉を見つけて見せに来る子がいた。けがなし。',
      JSON.stringify({ weather: '晴れ', present: '17', absent: '1', aim: '秋の自然にふれ、見つけたものを友だちや保育者に伝える。', activities: '園庭で落ち葉ひろいをした。集めた葉を画用紙にはり、「はっぱの顔」を作った。', children: '赤い葉を見つけて、保育者に見せに来る子がいた。', health: 'けがなし。' })]);
  // ポータルの見本：お知らせ・必須タスク（本部から全園へ／第一の園長から自園へ）と、外部リンク（架空の行き先）
  const inDays = (n: number) => new Date(Date.parse(todayJst() + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
  const notice = (from: string | null, by: string, kind: string, title: string, body: string, due: string | null, target: object) =>
    db.q(`insert into notices (org_id, nursery_id, kind, title, body, due, target, created_by) values ($1,$2,$3,$4,$5,$6,$7::jsonb,$8)`, [org, from, kind, title, body, due, JSON.stringify(target), by]);
  await notice(null, rijicho, 'task', '健康診断の書類を出してください', '今年度の健康診断の書類を、園長にわたしてください。', inDays(6), { nurseries: [], roles: [] });
  await notice(null, rijicho, 'notice', '年末年始のお休みについて', '12月29日から1月3日まで、全園お休みです。', inDays(20), { nurseries: [], roles: [] });
  await notice(n1, encho, 'task', '避難訓練のふりかえりを書く', '気づいたことを、ひとこと書いて 主任にわたしてください。', inDays(3), { nurseries: [n1], roles: ['chief', 'staff'] });
  const link = (name: string, url: string, icon: string, color: string, sort: number, target: object) =>
    db.q(`insert into portal_links (org_id, name, url, icon, color, target, sort, created_by) values ($1,$2,$3,$4,$5,$6::jsonb,$7,$8)`, [org, name, url, icon, color, JSON.stringify(target), sort, rijicho]);
  await link('勤怠システム（見本）', 'https://kintai.mihon.example/', 'calendar', 'teal', 1, { nurseries: [], roles: [] });
  await link('自治体のお知らせ（見本）', 'https://city.mihon.example/hoiku', 'board', 'sky', 2, { nurseries: [], roles: ['hq', 'director', 'chief'] });
  // 業務の見本：職員台帳（架空の人）と、第一の園の今月のシフト（確定）。本体は保存先（試用モードでは内蔵）に置かれる
  // （自動テストでは入れない：ほかのテストが「保存先に移したあと DB が空」を数えているため。業務のテストは seedBizDemo を自分で呼ぶ）
  if (!process.env.NODE_TEST_CONTEXT) await (await import('../server/biz.ts')).seedBizDemo(db, org);
  // 書類のカテゴリーと標準ひな形のボタンを、はじめから入れておく（書類の入口が すぐ見える）
  await (await import('../server/docmenu.ts')).ensureStandard(db, org);
  // はじめの設定（F10）：見本の法人は「案内を一度見た」ことにする（ログインのたびに設定画面へ飛ばないように。ホームには「つづき」が出る）
  await db.q(`update orgs set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{setup}', $2::jsonb) where id = $1`, [org, JSON.stringify({ seenAt: new Date().toISOString() })]);
  return true;
}

if (process.argv[1]?.endsWith('seed.ts')) {
  const { openDb } = await import('../server/db.ts'); const { makeAi } = await import('../server/ai.ts');
  const db = await openDb(); console.log((await seedDemo(db, makeAi())) ? 'デモ法人を入れました。' : 'デモ法人は、もう入っています。'); await db.close();
}
