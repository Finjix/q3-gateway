import Fastify, { type FastifyRequest } from 'fastify';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { caName, startGateway } from './https.js';
import { buildInstaller, installers } from './installer.js';
import { Readable } from 'node:stream';
import { Store, hash, fail, keyName, identifier, type Row, type Viewer } from './store.js';
import { allowed, type Config } from './config.js';
import { gateway } from './gateway.js';
import { Feishu } from './feishu.js';
import { SpendAlerts } from './spend-alerts.js';

const csvColumns: Row = {
  at: '请求时间（北京时间）',
  owner: '用户',
  keyName: '密钥名',
  hint: '密钥标识',
  requested: '请求模型',
  model: '返回模型',
  title: '分组',
  requests: '请求次数',
  success: '成功',
  input: '普通输入',
  output: '输出',
  read: '缓存读取',
  write5: '5分钟缓存写入',
  write1: '1小时缓存写入',
  tokens: '总 Token',
  searches: '网络搜索',
  cost: '费用（USD）',
  status: '状态',
  http: '状态码',
  ms: '耗时（毫秒）',
  reason: '备注',
  incomplete: '待核对',
};
function* csv(rows: Iterable<Row>, group: boolean) {
  const keys = Object.keys(csvColumns).filter((k) =>
    group
      ? ![
          'at',
          'owner',
          'keyName',
          'hint',
          'requested',
          'model',
          'searches',
          'status',
          'http',
          'ms',
          'reason',
        ].includes(k)
      : !['title', 'requests', 'success', 'incomplete'].includes(k),
  );
  yield '\uFEFF' + keys.map((k) => csvColumns[k]).join(',') + '\r\n';
  for (const row of rows)
    yield (
      keys
        .map((k) => {
          let s =
            k === 'at'
              ? new Date(row[k] + 28800000).toISOString().slice(0, 19).replace('T', ' ')
              : String(row[k] ?? '');
          if (/^\s*[=+@-]/.test(s)) s = "'" + s;
          return '"' + s.replaceAll('"', '""') + '"';
        })
        .join(',') + '\r\n'
    );
}
const cookie = (r: FastifyRequest, name: string) =>
  r.headers.cookie
    ?.split(';')
    .map((x) => x.trim())
    .find((x) => x.startsWith(name + '='))
    ?.slice(name.length + 1) || '';
const setCookie = (name: string, value: string, age: number) =>
  name + '=' + value + '; Path=/api; HttpOnly; SameSite=Lax; Max-Age=' + age;
export function buildApp(c: Config, http: typeof fetch = fetch) {
  const app = Fastify({
    logger: false,
    bodyLimit: 32 * 1024 * 1024,
    requestTimeout: 90000,
    forceCloseConnections: 'idle',
  });
  const db = new Store(c),
    feishu = new Feishu(c, db, http),
    alerts = c.spendChatId ? new SpendAlerts(db, feishu, c.spendChatId) : undefined,
    match = allowed(c.cidr);
  const configuredUrl = new URL('https://' + c.host + ':' + c.port).origin;
  let tls: Awaited<ReturnType<typeof startGateway>> | undefined;
  const webUrl = new URL('http://' + c.host + ':' + c.port).origin;
  const secure = (r: FastifyRequest) => r.protocol === 'https';
  const apiUrl = () => tls?.url ?? configuredUrl;
  const limits = new Map<string, number>();
  const sweep = setInterval(() => {
    limits.clear();
    feishu.clean();
    alerts?.flush();
  }, 60000);
  sweep.unref();
  app.addHook('onClose', async () => {
    clearInterval(sweep);
    await alerts?.close();
    db.db.close();
  });
  app.addHook('onRequest', async (req, reply) => {
    reply
      .header('cache-control', 'no-store')
      .header('x-content-type-options', 'nosniff')
      .header('referrer-policy', 'no-referrer');
    reply.header(
      'content-security-policy',
      "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    );
    const expected = secure(req) ? apiUrl() : (tls?.webUrl ?? webUrl);
    const actual = req.protocol + '://' + req.headers.host;
    const defaultHost = req.protocol + '://' + c.host;
    const validHost =
      actual === expected ||
      (expected === defaultHost && actual === defaultHost + (secure(req) ? ':443' : ':80'));
    if (!match(req.ip) || !validHost) fail(403, '不允许的来源或地址');
    const path = req.url.split('?')[0];
    if (tls && !secure(req) && path.startsWith('/v1/')) fail(400, 'Claude API 请使用 ' + tls.url);
    const write = req.method !== 'GET' && req.method !== 'HEAD';
    if (req.headers.origin && req.headers.origin !== expected) fail(403, '只允许同源请求');
    if (write && !path.startsWith('/v1/') && req.headers['x-q3'] !== '1') fail(403, '请通过平台发起操作');
    const auth = path === '/api/auth/start',
      key = req.ip + (auth ? '-login' : '');
    const n = (limits.get(key) || 0) + 1;
    limits.set(key, n);
    if (n > (auth ? 12 : 1200)) fail(429, '请求过于频繁，请稍后再试');
  });
  app.setErrorHandler((err: any, req, reply) => {
    const status = err.statusCode >= 400 && err.statusCode <= 599 ? err.statusCode : 500;
    if (!err.public && status === 500) console.error('处理失败', req.id, err.code || err.name);
    const msg = err.public
      ? err.message
      : status === 413
        ? '请求体过大'
        : status === 500
          ? '内部处理失败'
          : '无效请求';
    reply.code(status).send(
      req.url.startsWith('/v1/')
        ? {
            type: 'error',
            error: { type: status === 429 ? 'rate_limit_error' : 'invalid_request_error', message: msg },
          }
        : { message: msg },
    );
  });
  const upstream = gateway(app, db, http, alerts);
  app.addHook('preClose', async () => {
    await tls?.close();
  });
  async function listen() {
    try {
      await app.ready();
      tls = await startGateway(app, dirname(c.db), c.host, c.port);
      return { address: tls.webUrl, api: tls.url, fingerprint: tls.ca.fingerprint256 };
    } catch (e) {
      await app.close();
      throw e;
    }
  }
  const cookieName = (r: FastifyRequest, name: string) => (secure(r) ? '__Secure-' + name : name);
  const issueCookie = (r: FastifyRequest, name: string, value: string, age: number) =>
    setCookie(cookieName(r, name), value, age) + (secure(r) ? '; Secure' : '');
  const session = (req: FastifyRequest) => cookie(req, cookieName(req, 'q3_sid'));
  // Renew on page load within Chromium's 400-day cookie lifetime limit.
  const sessionCookie = (req: FastifyRequest, sid: string) => issueCookie(req, 'q3_sid', sid, 400 * 86400);
  const identity = (req: FastifyRequest): Viewer => db.session(session(req)) || fail(401, '请先登录');
  function user(req: FastifyRequest): Viewer {
    const v = identity(req);
    if (!v.verified) fail(403, '请先验证邀请码');
    return v;
  }
  function admin(r: FastifyRequest) {
    const v = user(r);
    if (!v.admin) fail(403, '需要管理员权限');
    return v;
  }
  function uid(r: FastifyRequest) {
    if ((r.query as Row).scope === 'all') {
      admin(r);
      return undefined;
    }
    return user(r).id;
  }
  const body = (req: FastifyRequest) => (req.body || {}) as Row;
  app.get('/health', async () => ({ ok: true, service: 'q3-gateway' }));
  app.get('/api/me', async (req, reply) => {
    const sid = session(req);
    const v = db.session(sid);
    if (!v) return { user: null };
    reply.header('set-cookie', sessionCookie(req, sid));
    if (!v.verified)
      return {
        user: null,
        inviteRequired: true,
        name: v.name,
        setup: db.settings.canSetup(v.id),
        publicKey: db.settings.publicKey(sid),
      };
    void upstream.refresh();
    return {
      user: v,
      publicKey: db.settings.publicKey(sid),
      baseUrl: apiUrl(),
      desktop: tls ? { url: tls.url, fingerprint: tls.ca.fingerprint256 } : undefined,
      ...upstream.info(),
      needsSetup: !!v.admin && !db.settings.upstream,
    };
  });
  for (const platform of ['windows', 'mac'] as const) {
    let installer: Buffer | undefined;
    app.get('/api/desktop/' + platform + '.zip', async (req, reply) => {
      user(req);
      if (!tls) fail(404, 'HTTPS 未启用');
      installer ??= buildInstaller(tls.ca, platform);
      return reply
        .type('application/zip')
        .header('content-disposition', 'attachment; filename="' + installers[platform].name + '"')
        .send(installer);
    });
  }
  app.get('/api/desktop/ca.cer', async (req, reply) => {
    user(req);
    if (!tls) fail(404, 'HTTPS 未启用');
    return reply
      .type('application/pkix-cert')
      .header('content-disposition', 'attachment; filename="' + caName + '"')
      .send(tls.ca.raw);
  });
  app.post('/api/auth/setup', { bodyLimit: 4096 }, async (req) => {
    const v = identity(req);
    if (!db.settings.canSetup(v.id)) fail(403, '不允许初始化邀请码');
    const { inviteCode } = db.settings.open(body(req), 'setup', session(req));
    const change = db.settings.prepare({ version: db.settings.status().version, inviteCode });
    db.settings.save(v.id, change, true);
    return { ok: true };
  });
  app.post('/api/auth/invite', { bodyLimit: 4096 }, async (req) => {
    const v = identity(req);
    if (!v.verified) {
      const key = 'invite:' + v.id;
      const failures = limits.get(key) || 0;
      if (failures >= 5) fail(429, '尝试次数过多，请一分钟后再试');
      limits.set(key, failures + 1);
      const input = body(req);
      db.activate(v.id, input.box ? db.settings.open(input, 'invite', session(req)).inviteCode : input.code);
      limits.delete(key);
    }
    return { ok: true };
  });
  app.post('/api/auth/start', async (req, reply) => {
    const { id, ...info } = await feishu.start(cookie(req, cookieName(req, 'q3_flow')));
    reply.header('set-cookie', issueCookie(req, 'q3_flow', id, info.life));
    return info;
  });
  app.post('/api/auth/poll', async (req, reply) => {
    const v = await feishu.poll(cookie(req, cookieName(req, 'q3_flow')));
    if (!v.session) return { pending: true, interval: v.interval };
    db.run('DELETE FROM sessions WHERE digest=?', hash(session(req)));
    reply.header('set-cookie', [
      sessionCookie(req, v.session),
      issueCookie(req, 'q3_flow', '', 0),
    ]);
    return { pending: false };
  });
  app.post('/api/logout', async (req, reply) => {
    db.run('DELETE FROM sessions WHERE digest=?', hash(session(req)));
    reply.header('set-cookie', issueCookie(req, 'q3_sid', '', 0));
    return { ok: true };
  });
  app.get('/api/overview', async (r) => db.overview(uid(r), (r.query as Row).days === '30' ? 30 : 7));
  app.get('/api/keys', async (r) => db.keys(uid(r)));
  app.post('/api/keys', async (r) => db.createKey(user(r).id, keyName(body(r).name)));
  app.post('/api/keys/:id/reveal', { bodyLimit: 4096 }, async (r) =>
    db.settings.revealPersonalKey(user(r).id, identifier((r.params as Row).id), body(r), session(r)),
  );
  app.patch('/api/keys/:id', async (r) => {
    db.changeKey(user(r), identifier((r.params as Row).id), body(r));
    return { ok: true };
  });
  app.get('/api/users', async (r) => {
    admin(r);
    return db.users();
  });
  app.patch('/api/users/:id', async (r) => {
    db.changeUser(admin(r).id, identifier((r.params as Row).id), body(r));
    return { ok: true };
  });
  const settings = (r: FastifyRequest) => ({
    ...db.settings.status(),
    spendAlertsEnabled: !!alerts,
    ...upstream.info(),
    publicKey: db.settings.publicKey(session(r)),
  });
  app.get('/api/settings', async (r) => {
    admin(r);
    return settings(r);
  });
  app.post('/api/settings/reveal', { bodyLimit: 4096 }, async (r) =>
    db.settings.reveal(admin(r).id, body(r), session(r)),
  );
  app.patch('/api/settings', { bodyLimit: 16384 }, async (r) => {
    admin(r);
    const change = db.settings.prepare(db.settings.open(body(r), 'settings', session(r)));
    const models = change.upstreamKey ? await upstream.check(change.upstreamKey) : null;
    // Re-check the role and version after the network call.
    db.settings.save(admin(r).id, change);
    if (models) upstream.useModels(models);
    return settings(r);
  });
  app.get('/api/report', async (r, reply) => {
    const q = r.query as Row,
      owner = uid(r);
    if (q.csv === '1') {
      const rows = db.report(owner, q, true) as Iterable<Row>;
      reply
        .type('text/csv; charset=utf-8')
        .header('content-disposition', 'attachment; filename="q3-usage.csv"');
      return reply.send(Readable.from(csv(rows, !!q.group), { objectMode: false }));
    }
    return db.report(owner, q, false);
  });
  if (c.web) {
    const html = readFileSync(join(c.web, 'index.html'));
    app.get('/', async (_, r) => r.type('text/html; charset=utf-8').send(html));
    const types: Record<string, string> = {
      '.js': 'text/javascript',
      '.css': 'text/css',
      '.svg': 'image/svg+xml',
      '.woff2': 'font/woff2',
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.txt': 'text/plain; charset=utf-8',
    };
    for (const asset of readdirSync(join(c.web, 'assets'))) {
      const bytes = readFileSync(join(c.web, 'assets', asset));
      app.get('/assets/' + asset, async (_, r) =>
        r
          .header('cache-control', 'public,max-age=31536000,immutable')
          .type(types[extname(asset)] || 'application/octet-stream')
          .send(bytes),
      );
    }
  }
  return { app, db, upstream, listen };
}
