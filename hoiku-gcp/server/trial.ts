// 端末ごとの実API試験。明示的に有効にした内蔵DBのデモ法人だけ。
// キーはメモリのみ。プロセス共通の環境変数や運営者のモデル設定は変更しない。
import { AsyncLocalStorage } from 'node:async_hooks';
import { getCookie } from 'hono/cookie';
import type { Hono } from 'hono';
import { type C, type Env, type Deps, bad, notFound, HttpError } from './http.ts';
import { makeAi, type Ai } from './ai.ts';
import { makeImager, type Imager } from './image.ts';
import { sessionHash } from './auth.ts';
import { hasRealDb } from './db.ts';
import { meteredAi } from './usage.ts';

type Client = { ai: Ai; imager: Imager; model: string; image: string; expires: number };
type Session = { clients: Map<string, Client>; active: string };
const modelId = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const demo = (c: C) =>
  c.get('me').orgCode === 'mihon' &&
  c.get('me').orgName === 'みほん福祉会（デモ）' &&
  !c.get('me').orgSettings.storage;
export function trialLab(base: Deps, cookie: string) {
  if (process.env.HOIKU_LAB !== '1' || process.env.NODE_ENV === 'production' || hasRealDb() || !base.ai.sample)
    return null;
  const sessions = new Map<string, Session>();
  const local = new AsyncLocalStorage<Client>();
  const sid = (c: C) => sessionHash(getCookie(c, cookie) || '');
  const current = () => local.getStore()?.ai ?? base.ai;
  const baseImage = makeImager({ AI_SAMPLE: '1' });
  const imager: Imager = {
    get sample() {
      return !local.getStore();
    },
    generate(prompt) {
      return (local.getStore()?.imager ?? baseImage).generate(prompt);
    },
  };
  const ai: Ai = {
    get name() {
      return current().name;
    },
    get real() {
      return current().real;
    },
    get sample() {
      return current().sample;
    },
    chatStream: (messages, send, signal) => current().chatStream(messages, send, signal),
    json: (messages) => current().json(messages),
    embed: (texts) => current().embed(texts),
  };
  function expire(id: string, provider: string, expires: number) {
    setTimeout(() => {
      const s = sessions.get(id);
      if (!s || s.clients.get(provider)?.expires !== expires) return;
      s.clients.delete(provider);
      if (s.active === provider) s.active = '';
      if (!s.clients.size) sessions.delete(id);
    }, 1800000).unref();
  }
  function info(c: C) {
    if (!demo(c)) return null;
    const s = sessions.get(sid(c));
    return {
      active: s?.active || '',
      clients: Array.from(s?.clients ?? [], ([provider, v]) => ({
        provider,
        model: v.model,
        image: v.image,
        expires: v.expires,
      })),
    };
  }
  function routes(app: Hono<Env>) {
    app.use('/api/*', async (c, next) => {
      if (!demo(c)) return next();
      const s = sessions.get(sid(c));
      const v = s?.clients.get(s.active);
      if (
        c.req.method !== 'GET' &&
        !c.req.path.startsWith('/api/lab/') &&
        c.req.header('x-hoiku-provider') !== undefined &&
        c.req.header('x-hoiku-provider') !== (v ? s!.active : 'sample')
      )
        throw new HttpError(409, 'LAB_CHANGED', 'AIの接続が変わりました。画面を再読み込みしてください。');
      if (v && v.expires > Date.now()) return local.run(v, next);
      return next();
    });
    app.get('/api/lab/availability', async (c) => {
      if (!demo(c)) throw notFound();
      const check = async (url: string) => {
        try {
          const r = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(8000) });
          const msg: any = await r.json().catch(() => null);
          return { reachable: !!msg?.error && [400, 401, 403].includes(r.status), status: r.status };
        } catch {
          return { reachable: false, status: 0 };
        }
      };
      const [openai, gemini] = await Promise.all([
        check('https://api.openai.com/v1/models'),
        check('https://generativelanguage.googleapis.com/v1beta/models'),
      ]);
      return c.json({ openai, gemini });
    });
    app.get('/api/lab', (c) => {
      if (!demo(c)) throw notFound();
      return c.json(info(c));
    });
    app.post('/api/lab/:action', async (c) => {
      if (!demo(c)) throw notFound();
      const origin = c.req.header('origin');
      if (origin && !origin.startsWith('https://') && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin))
        throw bad('HTTPS で開いてください。');
      const id = sid(c),
        action = c.req.param('action');
      const b = await c.req.json(),
        provider = b?.provider;
      if (!['openai', 'gemini', ''].includes(provider)) throw bad('サービスを選んでください。');
      if (action === 'switch' || action === 'erase') {
        const s = sessions.get(id);
        if (action === 'erase') {
          if (!provider) sessions.delete(id);
          else if (s) {
            s.clients.delete(provider);
            if (s.active === provider) s.active = '';
          }
        } else {
          if (provider && !s?.clients.has(provider)) throw bad('キーの有効期限が切れました。接続し直してください。');
          if (s) s.active = provider;
        }
        return c.json(info(c));
      }
      if (!provider || !['models', 'test'].includes(action)) throw notFound();
      const key = typeof b.key === 'string' ? b.key.trim() : '';
      if (!/^[!-~]{12,512}$/.test(key)) throw bad('キーを確認してください。');
      const g = provider === 'gemini';
      if (action === 'models') {
        const res = await fetch(
          g
            ? 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000'
            : 'https://api.openai.com/v1/models',
          {
            headers: g ? { 'x-goog-api-key': key } : { Authorization: 'Bearer ' + key },
            redirect: 'error',
            signal: AbortSignal.timeout(15000),
          },
        ).catch(() => null);
        if (!res?.ok) throw bad('一覧を取得できません。キーと権限を確認するか、モデルIDを直接入力してください。');
        const data: any = await res.json();
        const models = g
          ? data.models
              .filter((m: any) => m.supportedGenerationMethods?.includes('generateContent'))
              .map((m: any) => m.name.replace(/^models\//, ''))
          : data.data.map((m: any) => m.id);
        return c.json({ models: models.filter((m: string) => modelId.test(m) && !m.includes(key)).sort() });
      }
      const model = String(b.model || '').trim(),
        image = String(b.image || '').trim();
      if (
        !modelId.test(model) ||
        (image && !modelId.test(image)) ||
        [model, image].some((v) => v.includes(key) || /^(sk-|AIza)/.test(v))
      )
        throw bad('正しいモデルIDを入力してください。');
      const env = {
        AI_SAMPLE: '0',
        AI_MODEL_CHAT: model,
        AI_MODEL_IMAGE: image,
        [g ? 'GEMINI_API_KEY' : 'OPENAI_API_KEY']: key,
      };
      const live = makeAi(env);
      const tester = meteredAi(
        { db: base.db, ai: { ...live, setModels: undefined } },
        { orgId: c.get('me').orgId, id: c.get('me').id },
        'api_test',
      );
      const response = await tester.chatStream(
        [{ role: 'user', content: '接続テストです。OK とだけ答えてください。' }],
        () => {},
        AbortSignal.timeout(45000),
      );
      if (!response.text.trim()) throw bad('相談の応答が空です。');
      const r = await tester.json([{ role: 'user', content: 'JSON形式で {"status":"ok"} とだけ答えてください。' }]);
      if (r.data?.status !== 'ok') throw bad('相談の応答はありましたが、書類用のJSONを確認できませんでした。');
      if (!(await base.db.one('select 1 from sessions where token_hash=$1', [id]))) throw notFound();
      const s: Session = sessions.get(id) ?? { clients: new Map(), active: '' };
      const expires = Date.now() + 1800000;
      const client = { ai: live, imager: makeImager(env), model, image, expires };
      s.clients.set(provider, client);
      s.active = provider;
      sessions.set(id, s);
      expire(id, provider, expires);
      return c.json(info(c));
    });
  }
  return { deps: { ...base, ai, imager }, routes, info, clear: (c: C) => sessions.delete(sid(c)) };
}
