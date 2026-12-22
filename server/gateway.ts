import { once } from 'node:events';
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { claudeId, calculate, Meter, prices } from './billing.js';
import type { Store, Row } from './store.js';
import { fail } from './store.js';
import type { SpendAlerts } from './spend-alerts.js';

const base = 'https://lumos.diandian.info/winky/claude';
function error(reply: FastifyReply, code: number, message: string) {
  const type =
    code === 401
      ? 'authentication_error'
      : code === 429
        ? 'rate_limit_error'
        : code < 500
          ? 'invalid_request_error'
          : 'api_error';
  return reply.code(code).send({ type: 'error', error: { type, message } });
}
function bearer(req: FastifyRequest) {
  const a = req.headers.authorization?.match(/^Bearer\s+(q3-[\w-]{43})$/i)?.[1];
  const x = req.headers['x-api-key'];
  if (a && typeof x === 'string' && x.startsWith('q3-') && x !== a) return '';
  return a || (typeof x === 'string' ? x : '');
}
export function gateway(app: FastifyInstance, db: Store, request: typeof fetch, alerts?: SpendAlerts) {
  let models: Row[] = Object.keys(prices.models).map((id) => ({ id, type: 'model' }));
  let refreshAt = 0,
    online = false;
  async function check(key: string, timeout = 6000) {
    try {
      const r = await request(base + '/v1/models?limit=1000', {
        headers: { authorization: 'Bearer ' + key, 'anthropic-version': '2023-06-01' },
        signal: AbortSignal.timeout(timeout),
        redirect: 'error',
      });
      if (r.status === 401 || r.status === 403) {
        await r.body?.cancel();
        fail(400, '上游 Key 验证失败，未保存');
      }
      const data = ((await r.json()) as Row).data;
      if (!r.ok || !Array.isArray(data)) throw Error();
      const next = data
        .filter((x) => claudeId(x.id))
        .map(({ id, display_name, created_at }) => ({ id, type: 'model', display_name, created_at }));
      if (!next.length) throw Error();
      return next;
    } catch (e) {
      if ((e as Row)?.public) throw e;
      fail(502, '无法获取上游模型列表，未保存。请稍后重试');
    }
  }
  function useModels(next: Row[]) {
    models = next;
    online = true;
    refreshAt = Date.now() + 300000;
  }
  async function refresh() {
    const current = db.settings.upstream;
    if (!current || Date.now() < refreshAt) return;
    refreshAt = Date.now() + 30000;
    try {
      const next = await check(current, 2300);
      if (current === db.settings.upstream) useModels(next);
    } catch {
      if (current === db.settings.upstream) online = false;
    }
  }
  const active = new Set<AbortController>();
  app.addHook('preClose', async () => {
    for (const client of active) client.abort();
  });
  app.head('/api/hello', async (_, reply) => reply.code(204).send());
  app.get('/v1/models', async (req, reply) => {
    const key = db.authorize(bearer(req));
    if (!key) return error(reply, 401, '无效或已停用的 Q3 Key');
    if (!db.settings.upstream) return error(reply, 503, '请联系管理员配置上游 Key');
    db.run('UPDATE keys SET used=? WHERE id=?', Date.now(), key.id);
    await refresh();
    return { data: models, has_more: false, first_id: models[0]?.id, last_id: models.at(-1)?.id };
  });
  for (const path of ['/v1/messages', '/v1/messages/count_tokens']) {
    const inference = path === '/v1/messages';
    app.post(path, async (req, reply) => {
      const key = db.authorize(bearer(req));
      if (!key) return error(reply, 401, '无效或已停用的 Q3 Key');
      // A running stream keeps its original credential, including for error redaction.
      const upstreamKey = db.settings.upstream;
      if (!upstreamKey) return error(reply, 503, '请联系管理员配置上游 Key');
      const body = req.body as Row;
      if (!claudeId(body?.model)) return error(reply, 400, '仅支持 Claude 模型');
      const payload = JSON.stringify(body);
      const start = Date.now();
      if (!inference) db.run('UPDATE keys SET used=? WHERE id=?', start, key.id);
      const id = inference ? db.begin(key, body.model, start) : 0;
      const ctl = new AbortController();
      active.add(ctl);
      const disconnected = () => {
        if (!reply.raw.writableEnded) ctl.abort();
      };
      reply.raw.on('close', disconnected);
      const timer = setTimeout(() => ctl.abort('timeout'), 300000);
      let code = 502,
        status = '上游错误',
        meter = new Meter(false);
      try {
        const headers = new Headers({
          'content-type': 'application/json',
          'anthropic-version': '2023-06-01',
          authorization: 'Bearer ' + upstreamKey,
          accept: 'application/json, text/event-stream',
        });
        for (const [name, value] of Object.entries(req.headers)) {
          if (
            typeof value === 'string' &&
            (/^anthropic-(?!api-key|auth)/.test(name) ||
              name.startsWith('x-claude-code-') ||
              name === 'x-app' ||
              name === 'user-agent')
          )
            headers.set(name, value);
        }
        const url = new URL(base + path);
        if ((req.query as Row).beta === 'true') url.searchParams.set('beta', 'true');
        const res = await request(url, {
          method: 'POST',
          headers,
          body: payload,
          signal: ctl.signal,
          redirect: 'error',
        });
        code = res.status;
        for (const [name, value] of res.headers)
          if (
            ['request-id', 'retry-after', 'x-request-id'].includes(name) ||
            name.startsWith('anthropic-ratelimit-')
          )
            reply.header(name, value);
        if (!res.ok || !res.body) {
          const message = (await res.text())
            .replaceAll(upstreamKey, '[redacted]')
            .replaceAll(bearer(req), '[redacted]');
          if (code === 403 || code === 401) return error(reply, 502, '上游身份验证失败，请联系管理员');
          let data;
          try {
            data = JSON.parse(message);
          } catch {}
          if (data?.type === 'error' && data.error?.message) return reply.code(code).send(data);
          return error(
            reply,
            code >= 400 ? code : 502,
            String(data?.msg || data?.message || '上游请求失败').slice(0, 500),
          );
        }
        const sse = res.headers.get('content-type')?.includes('text/event-stream') ?? false;
        meter = new Meter(sse);
        reply.header(
          'content-type',
          sse ? 'text/event-stream; charset=utf-8' : 'application/json; charset=utf-8',
        );
        reply.header('cache-control', 'no-store');
        reply.hijack();
        reply.raw.writeHead(code, reply.getHeaders() as import('node:http').OutgoingHttpHeaders);
        reply.raw.flushHeaders();
        for await (const chunk of res.body) {
          timer.refresh();
          if (inference) meter.feed(chunk);
          if (!reply.raw.write(chunk)) await once(reply.raw, 'drain', { signal: ctl.signal });
        }
        if (inference) meter.finish();
        status = meter.failed ? '响应异常' : meter.ended || !inference ? '完成' : '流中断';
        reply.raw.end();
      } catch {
        status = ctl.signal.reason === 'timeout' ? '请求超时' : ctl.signal.aborted ? '已取消' : '上游中断';
        code = status === '请求超时' ? 504 : ctl.signal.aborted ? 499 : 502;
        if (reply.raw.headersSent || reply.raw.destroyed) {
          reply.raw.destroy();
          return;
        }
        return error(reply, code, status);
      } finally {
        clearTimeout(timer);
        active.delete(ctl);
        reply.raw.off('close', disconnected);
        if (id) {
          const params = {
            speed: body.speed,
            inference_geo: body.inference_geo,
            hour: /"ttl":"1h"/.test(payload),
            freeCode:
              Array.isArray(body.tools) &&
              body.tools.some(
                (t: Row) => /^web_(search|fetch)_\d+/.test(t?.type) && Number(t.type.slice(-8)) >= 20260209,
              ),
          };
          const line = calculate(
            meter.model || body.model,
            meter.usage,
            params,
            meter.ended && !meter.failed,
          );
          db.finish(id, meter.model, status, code, Date.now() - start, {
            ...line,
            reason: code >= 400 && code < 500 && code !== 499 && !meter.model ? null : line.reason,
          });
          if (line.amount) alerts?.charged(key.user_id, start, line.amount);
        }
      }
    });
  }
  return { refresh, check, useModels, info: () => ({ models: models.map((x) => x.id), online }) };
}
