// 提供元（Green）用の道具。法人を作る・代表管理者を出す・パスワードを出し直す。
//   npm run cli -- org:create --code sakura-kai --name "○○会" --owner-login rijicho --owner-name "理事長の名前"
//   npm run cli -- user:reset --code sakura-kai --login rijicho
//   npm run cli -- org:list
import { openDb } from '../server/db.ts';
import { hashPassword, initialPassword } from '../server/auth.ts';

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
  } else if (cmd === 'org:list') {
    for (const o of await db.q(`select o.code, o.name, (select count(*)::int from users u where u.org_id = o.id) as users from orgs o order by o.created_at`)) console.log(`${o.code}\t${o.name}\t${o.users}人`);
  } else console.log('使い方：org:create / user:reset / org:list（くわしくは README）');
} catch (e) { console.error('できませんでした：' + (e as Error).message); process.exitCode = 1; } finally { await db.close(); }
