import { engine } from './digest.js';
import { modelApi } from './model.js';
import { check, profile, shanghai, snapshot, updateProfile, validDay } from './store.js';

async function body(request) {
  const text = await request.text();
  check(text.length <= 1024 * 1024, '请求过大');
  const data = JSON.parse(text || '{}');
  check(data && typeof data === 'object' && !Array.isArray(data));
  return data;
}

async function route(request, db, env) {
  const { pathname, searchParams } = new URL(request.url);
  const { method } = request;
  const day = searchParams.get('day') ?? undefined;
  const api = engine(db, env);
  const json = Response.json;
  if (pathname === '/api/health' && method === 'GET') return json({ ok: true, day: shanghai() });
  if (pathname === '/api/digest' && method === 'GET') return json(await api.digest(day));
  const mac = pathname.startsWith('/api/mac/');
  const secret = mac ? env.MAC_TOKEN : env.ADMIN_TOKEN;
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return json({ error: '需要有效的访问令牌' }, { status: 401 });
  }
  if (mac || pathname === '/api/assignments' || pathname === '/api/models' || pathname.startsWith('/api/models/')) return modelApi(request, db, env);
  if (pathname === '/api/export' && method === 'GET') return json(await snapshot(db));
  if (pathname === '/api/profile') {
    if (method === 'GET') return json(await profile(db));
    if (method === 'PUT') return json(await updateProfile(db, await body(request)));
  }
  if (pathname === '/api/feedback') {
    if (method === 'GET') {
      check(validDay(day));
      const rows = await db.all('SELECT articleId, verdict FROM feedback WHERE day=?',day);
      return json({ day, feedback: Object.fromEntries(rows.map(r => [r.articleId,r.verdict])) });
    }
    if (method === 'POST') {
      const { day, articleId, verdict } = await body(request);
      check(validDay(day) && typeof articleId === 'string' && [null,'useful','known','irrelevant'].includes(verdict));
      check(await db.get('SELECT 1 FROM seen WHERE day=? AND id=?',day,articleId), '当期无此文章');
      if (verdict === null) await db.run('DELETE FROM feedback WHERE day=? AND articleId=?',day,articleId);
      else await db.run('INSERT OR REPLACE INTO feedback VALUES (?,?,?)',day,articleId,verdict);
      return json({ ok: true, day, articleId, verdict });
    }
  }
  if (method === 'POST' && ['/api/run','/api/collect','/api/publish','/api/jobs'].includes(pathname)) {
    const args = await body(request);
    return json((await api[pathname.slice(5)](args.day ?? shanghai())) ?? { ok: true });
  }
  return json({ error: '接口不存在' }, { status: 404 });
}

export async function handle(request, db, env) {
  try {
    const response = await route(request, db, env);
    response.headers.set('cache-control', 'no-store');
    response.headers.set('x-content-type-options', 'nosniff');
    return response;
  } catch (error) {
    const status = error instanceof SyntaxError ? 400 : error.status || 500;
    const message = error instanceof SyntaxError ? 'JSON 无效' : status < 500 ? error.message : '服务执行失败';
    return Response.json({ error: message }, { status });
  }
}

export const security = {
  'content-security-policy': "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'",
  'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
  'cross-origin-resource-policy': 'same-origin', 'x-frame-options': 'DENY'
};
