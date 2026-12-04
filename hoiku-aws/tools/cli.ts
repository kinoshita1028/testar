// 提供元（Green）用の道具。法人を作る・代表管理者を出す・パスワードを出し直す。
//   npm run cli -- org:create --code sakura-kai --name "○○会" --owner-login rijicho --owner-name "理事長の名前"
//   npm run cli -- user:reset --code sakura-kai --login rijicho
//   npm run cli -- org:list
// 導入支援：法人からあずかった職員表・クラス表（Excel / CSV）を取り込む。--dry を付けると、下見だけして何も保存しない。
//   npm run cli -- import:classes --code sakura-kai --file クラス表.xlsx [--fy 2026] [--dry] [--make-nurseries]
//     （--make-nurseries：表の「園」の列にある園が まだ無ければ、先に登録する）
//   npm run cli -- import:users   --code sakura-kai --file 職員表.xlsx --out 初期パスワード.csv [--dry]
import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { openDb } from '../server/db.ts';
import { hashPassword, initialPassword, type Me } from '../server/auth.ts';
import { makeBasics, readTable, mapColumns, IMPORT_LABEL } from '../server/app.ts';

const [cmd, ...rest] = process.argv.slice(2);
const arg = (k: string) => { const i = rest.indexOf('--' + k); return i >= 0 ? rest[i + 1] ?? '' : ''; };
const db = await openDb();
try {
  if (cmd === 'org:create') {
    const code = arg('code').toLowerCase(), name = arg('name'), login = (arg('owner-login') || 'rijicho').toLowerCase(), oname = arg('owner-name') || '代表管理者';
    if (!/^[a-z0-9-]{3,30}$/.test(code) || !name) throw new Error('--code（半角英数字 3 文字以上）と --name（法人の名前）を指定してください。');
    const pw = initialPassword();
    const org = await db.one('insert into orgs (code, name) values ($1,$2) returning id', [code, name]);
    await db.q(`insert into users (org_id, login_id, name, role, pw_hash, is_owner) values ($1,$2,$3,'hq',$4,true)`, [org.id, login, oname, await hashPassword(pw)]);
    console.log(`法人を作りました。\n  入口：/o/${code}\n  代表管理者のログインID：${login}\n  初期パスワード：${pw}\n（初期パスワードは、この 1 回しか表示されません。最初のログインで変更してもらいます）`);
  } else if (cmd === 'user:reset') {
    const pw = initialPassword();
    const r = await db.one(`update users u set pw_hash = $3, must_change = true from orgs o where o.id = u.org_id and o.code = $1 and u.login_id = $2 returning u.id`, [arg('code').toLowerCase(), arg('login').toLowerCase(), await hashPassword(pw)]);
    if (!r) throw new Error('その人は見つかりませんでした。'); await db.q('delete from sessions where user_id = $1', [r.id]);
    console.log(`新しい初期パスワード：${pw}`);
  } else if (cmd === 'import:users' || cmd === 'import:classes') {
    const kind = cmd === 'import:users' ? 'users' : 'classes'; const file = arg('file'); const dry = rest.includes('--dry');
    if (!file) throw new Error('--file（Excel か CSV のファイル）を指定してください。');
    // 代表管理者の権限で取り込む（画面からの取り込みと同じ確かめを通る）
    const o = await db.one(`select u.id, u.org_id, u.login_id, u.name, o.code, o.name as org_name, o.settings from users u join orgs o on o.id = u.org_id where o.code = $1 and u.is_owner and u.role = 'hq' order by u.created_at limit 1`, [arg('code').toLowerCase()]);
    if (!o) throw new Error('その法人（または代表管理者）が見つかりませんでした。先に org:create をしてください。');
    const me: Me = { id: o.id, orgId: o.org_id, orgCode: o.code, orgName: o.org_name, orgSettings: o.settings ?? {}, loginId: o.login_id, name: o.name, role: 'hq', nurseryId: null, nurseryName: '', isOwner: true, canAudit: false, mustChange: false, counters: {}, prefs: {}, personal: false };
    const basics = makeBasics(db, () => new Date());
    const table = readTable({ bytes: new Uint8Array(readFileSync(file)), filename: basename(file) });
    if (rest.includes('--make-nurseries')) {
      // 表の「園」の列にあって、まだ登録されていない園を先に作る（園が 10 あっても、画面で 1 つずつ作らなくてすむように）
      const key = (v: string) => v.normalize('NFKC').replace(/\s+/g, '');
      const have = (await db.q<{ name: string }>('select name from nurseries where org_id = $1', [o.org_id])).map((n) => key(n.name));
      for (const raw of mapColumns(kind, table).records.map((r) => (r.rec.nursery ?? '').normalize('NFKC').trim())) {
        if (!raw || have.includes(key(raw))) continue; have.push(key(raw));
        if (dry) console.log(`園「${raw}」は まだ登録されていません。--dry を外すと、新しく登録します（下見では、この園の行は「登録できない」と出ます）。`);
        else { await db.q('insert into nurseries (org_id, name, sort) values ($1,$2,(select coalesce(max(sort),0)+1 from nurseries where org_id = $1))', [o.org_id, raw.slice(0, 60)]); console.log(`園「${raw}」を登録しました。`); }
      }
    }
    const plan = await basics.planImport(me, kind, table, { fiscalYear: Number(arg('fy')) || undefined });
    const MARK = { add: '登録する', update: '直す', skip: 'とばす', error: '登録できない' } as const;
    if (!plan.headerFound) console.log(`見出しの行が見つからなかったので、左から「${plan.columns.map((k) => IMPORT_LABEL[k]).join('・')}」の順として読みました。`);
    for (const r of plan.rows) console.log(`${r.where}\t${MARK[r.status]}\t${plan.columns.map((k) => r.show[k] ?? '').join(' / ')}${r.message ? '\t' + r.message : ''}`);
    console.log(`登録する ${plan.counts.add} 件・直す ${plan.counts.update} 件・とばす ${plan.counts.skip} 件・登録できない ${plan.counts.error} 件`);
    const todo = plan.rows.filter((r) => r.data);
    if (dry || !todo.length) console.log(dry ? '（下見だけです。何も保存していません）' : '登録する行がありません。');
    else {
      const res = await basics.commitImport(me, kind, todo.map((r) => r.data));
      res.forEach((x, i) => { if (!x.ok) console.log(`${todo[i]!.where}\t登録できませんでした：${x.message}`); });
      const made = res.filter((x) => x.ok);
      console.log(`${made.length} 件を登録しました。`);
      if (kind === 'users' && made.length) {
        // 初期パスワードは、この 1 回しか出ない。画面やログには出さず、指定のファイルにだけ書く。
        const out = arg('out') || `初期パスワード_${o.code}.csv`; const q = (v: string) => `"${v.replace(/"/g, '""')}"`;
        writeFileSync(out, '\ufeff' + ['法人コード,名前,ログインID,はじめのパスワード', ...made.map((x) => [o.code, x.user!.name, x.user!.loginId, x.user!.initialPassword].map(q).join(','))].join('\r\n') + '\r\n', { mode: 0o600 });
        console.log(`はじめのパスワードを「${out}」に書きました（この 1 回だけです。本人に伝えたら、このファイルは消してください）。`);
      }
    }
  } else if (cmd === 'org:list') {
    for (const o of await db.q(`select o.code, o.name, (select count(*)::int from users u where u.org_id = o.id) as users from orgs o order by o.created_at`)) console.log(`${o.code}\t${o.name}\t${o.users}人`);
  } else console.log('使い方：org:create / user:reset / org:list / import:classes / import:users（くわしくは README）');
} catch (e) { console.error('できませんでした：' + (e as Error).message); process.exitCode = 1; } finally { await db.close(); }
