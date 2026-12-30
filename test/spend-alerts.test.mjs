import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as settled } from 'node:timers/promises';
import { buildApp } from '../dist/server/app.js';

const config = {
  host: '127.0.0.1',
  port: 11451,
  cidr: '127.0.0.1/32',
  tenant: 'tenant',
  appId: 'app',
  appSecret: 'secret',
  admin: 'ou_admin',
  inviteCode: 'invite',
  upstream: 'fake-upstream',
  spendChatId: 'oc_test_group',
  db: ':memory:',
  web: '',
};
const model = 'claude-sonnet-5';
const usd300 = 30_000_000; // Output tokens at $10 per million.
const ok = () => Response.json({ code: 0, data: { message_id: 'om_test' } });

function setup(t, options = {}, deliver = ok, beforeToken) {
  const messages = [],
    tokens = [];
  const { app, db } = buildApp({ ...config, ...options }, async (url, opts) => {
    if (String(url).startsWith('https://accounts.feishu.cn/')) {
      tokens.push({ url, body: Object.fromEntries(opts.body) });
      if (beforeToken) await beforeToken();
      return Response.json({ code: 0, access_token: 'bot-token' });
    }
    const payload = JSON.parse(opts.body);
    if (String(url).startsWith('https://open.feishu.cn/')) {
      messages.push({ url, headers: opts.headers, payload });
      return deliver();
    }
    const usage = { input_tokens: 0, output_tokens: payload.max_tokens };
    if (payload.stream)
      return new Response(
        [
          { type: 'message_start', message: { model, usage: { input_tokens: 0 } } },
          { type: 'message_delta', usage },
          { type: 'message_stop' },
        ]
          .map((e) => 'data: ' + JSON.stringify(e) + '\n\n')
          .join(''),
        { headers: { 'Content-Type': 'text/event-stream' } },
      );
    return Response.json({ model: payload.model, usage });
  });
  t.after(() => app.close());
  function key(oid = 'ou_first') {
    const session = db.login({ open_id: oid, name: 'private name', tenant_key: config.tenant });
    const { id, verified } = db.session(session);
    if (!verified) db.activate(id, config.inviteCode);
    return db.createKey(id, 'private key name').secret;
  }
  async function send(secret, output, extra = {}, url = '/v1/messages') {
    const res = await app.inject({
      url,
      method: 'POST',
      headers: { host: config.host + ':' + config.port, 'x-api-key': secret },
      payload: {
        model,
        max_tokens: output,
        messages: [{ role: 'user', content: 'private prompt' }],
        ...extra,
      },
    });
    assert.equal(res.statusCode, 200);
    await settled();
  }
  return { app, db, key, send, messages, tokens };
}

test('only costs strictly above $300 trigger one real mention per user across keys and concurrent streams', async (t) => {
  const slow = Promise.withResolvers();
  const { db, key, send, messages, tokens } = setup(t, {}, () => slow.promise.then(ok));
  const first = key(),
    second = key(),
    other = key('ou_other');
  await send(first, usd300 + 1, {}, '/v1/messages/count_tokens');
  await send(first, usd300 + 1, { model: 'claude-unpriced' });
  await send(first, usd300 / 2);
  await send(other, usd300);
  await send(second, usd300 / 2, { stream: true });
  assert.equal(tokens.length, 0);
  await Promise.all([send(first, 1, { stream: true }), send(second, 1)]);
  await send(first, usd300);
  await send(other, 1);
  assert.equal(messages.length, 2);
  assert.equal(tokens.length, 2);
  assert.deepEqual(tokens[0], {
    url: 'https://accounts.feishu.cn/oauth/v3/token',
    body: {
      grant_type: 'client_credentials',
      client_id: config.appId,
      client_secret: config.appSecret,
      scope: 'im:message:send_as_bot',
    },
  });
  const { url, headers, payload } = messages[0];
  assert.equal(url, 'https://open.feishu.cn/open-apis/im/v1/messages?receive_id_type=chat_id');
  assert.equal(headers.Authorization, 'Bearer bot-token');
  assert.equal(payload.receive_id, config.spendChatId);
  assert.equal(payload.msg_type, 'text');
  const text = JSON.parse(payload.content).text;
  assert.match(text, /^<at user_id="ou_first"><\/at>.*🐾.*用量有点多.*喵/s);
  assert.doesNotMatch(text, /\d|\$|USD|美元|美金|费用|花费|超额|超过/i);
  assert.doesNotMatch(text, /private|user_id="all"|q3-|bot-token|fake-upstream/);
  assert.match(messages[1].payload.content, /ou_other/);
  assert.notEqual(payload.uuid, messages[1].payload.uuid);
  assert.equal(db.one('SELECT count(*) n FROM spend_alerts WHERE sent_at IS NULL').n, 2);
  slow.resolve();
  await settled();
  assert.equal(db.one('SELECT count(*) n FROM spend_alerts WHERE sent_at IS NOT NULL').n, 2);
});

test('admins are billed but never queued, and promotion prevents a pending retry', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.parse('2026-12-22T01:00:00Z') });
  t.mock.method(console, 'warn', () => {});
  const { db, key, send, messages, tokens } = setup(t, {}, () => Response.json({ code: 1 }));
  const admin = key(config.admin);
  const member = key();
  await send(admin, usd300 + 1);
  assert.equal(db.overview(1, 7).today.cost, 300.00001);
  assert.equal(db.one('SELECT count(*) n FROM spend_alerts').n, 0);
  assert.equal(tokens.length, 0);
  await send(member, usd300 + 1);
  assert.equal(messages.length, 1);
  db.changeUser(1, 2, { admin: true });
  t.mock.timers.tick(60000);
  await settled();
  assert.equal(tokens.length, 1);
  assert.equal(messages.length, 1);
  db.changeUser(2, 1, { admin: false });
  await send(admin, 1);
  assert.equal(messages.length, 2);
});

test('promotion during token acquisition prevents an in-flight mention', async (t) => {
  const auth = Promise.withResolvers();
  const { app, db, key, send, messages, tokens } = setup(t, {}, ok, () => auth.promise);
  key(config.admin);
  await send(key(), usd300 + 1);
  db.changeUser(1, 2, { admin: true });
  auth.resolve();
  await app.close();
  assert.equal(tokens.length, 1);
  assert.equal(messages.length, 0);
});

test('raising the threshold suppresses retries while spend stays below the new threshold', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.parse('2026-12-22T01:00:00Z') });
  t.mock.method(console, 'warn', () => {});
  const { db, key, send, tokens } = setup(t, {}, () => Response.json({ code: 1 }));
  key(config.admin);
  const secret = key();
  await send(secret, usd300 + 1);
  db.settings.save(1, db.settings.prepare({ version: 0, spendThreshold: 350 }));
  t.mock.timers.tick(60000);
  await settled();
  assert.equal(tokens.length, 1);
  await send(secret, 5_000_000);
  t.mock.timers.tick(60000);
  await settled();
  assert.equal(tokens.length, 2);
});

test('live threshold changes keep cached spend and never duplicate a daily reminder', async (t) => {
  const { db, key, send, messages } = setup(t);
  key(config.admin);
  const member = key();
  const setThreshold = (spendThreshold) => {
    const { version } = db.settings.status();
    db.settings.save(1, db.settings.prepare({ version, spendThreshold }));
  };
  await send(member, 20_000_000);
  setThreshold(150.25);
  assert.equal(messages.length, 0);
  await send(member, 1);
  assert.equal(messages.length, 1);
  setThreshold(400);
  await send(member, usd300);
  assert.equal(messages.length, 1);
  const second = key('ou_second');
  await send(second, usd300 + 1);
  assert.equal(messages.length, 1);
  setThreshold(300.01);
  await send(second, 999);
  assert.equal(messages.length, 1);
  await send(second, 1);
  assert.equal(messages.length, 2);
});

test('three cat reminders rotate in order without disclosing the threshold or spend', async (t) => {
  const { key, send, messages } = setup(t);
  const users = ['ou_first', 'ou_second', 'ou_third', 'ou_fourth'];
  for (const oid of users) await send(key(oid), usd300 + 1);
  assert.equal(messages.length, users.length);
  const reminders = messages.map(({ payload }, i) => {
    const text = JSON.parse(payload.content).text;
    const mention = `<at user_id="${users[i]}"></at> `;
    assert.ok(text.startsWith(mention));
    const reminder = text.slice(mention.length);
    for (const word of ['小薯', 'Claude', '有点多', '喵']) assert.ok(reminder.includes(word));
    assert.doesNotMatch(reminder, /\d|\$|USD|美元|美金|费用|花费|超额|超过|<at/i);
    return reminder;
  });
  assert.equal(new Set(reminders.slice(0, 3)).size, 3);
  assert.equal(reminders[3], reminders[0]);
});

test('daily totals reset at Beijing midnight and sending can be disabled entirely', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-22T15:59:59Z') });
  const { key, send, messages } = setup(t);
  const secret = key();
  await send(secret, usd300 + 1);
  t.mock.timers.tick(1000);
  await send(secret, usd300);
  assert.equal(messages.length, 1);
  await send(secret, 1);
  assert.equal(messages.length, 2);
  assert.notEqual(messages[0].payload.uuid, messages[1].payload.uuid);
  const disabled = setup(t, { spendChatId: '' });
  await disabled.send(disabled.key(), usd300 + 1);
  assert.equal(disabled.tokens.length, 0);
});

test('restart preserves today’s earlier spend and retries failed sends with the same UUID only until success', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.parse('2026-12-22T01:00:00Z') });
  const warn = t.mock.method(console, 'warn', () => {});
  const folder = mkdtempSync(join(tmpdir(), 'q3-spend-'));
  const conf = { db: join(folder, 'gateway.sqlite') };
  const a = setup(t, conf);
  const secret = a.key();
  await a.send(secret, usd300);
  await a.app.close();
  const b = setup(t, conf, () => Response.json({ code: 230020, msg: 'private error' }));
  await b.send(secret, 1);
  assert.equal(b.messages.length, 1);
  assert.equal(b.db.one('SELECT sent_at FROM spend_alerts').sent_at, null);
  assert.equal(warn.mock.callCount(), 1);
  assert.doesNotMatch(JSON.stringify(warn.mock.calls[0].arguments), /private|bot-token/);
  await b.app.close();
  const c = setup(t, conf);
  await c.send(secret, 1);
  assert.equal(c.messages.length, 0);
  await c.send(c.key('ou_other'), usd300 + 1);
  assert.equal(c.messages.length, 1);
  t.mock.timers.tick(60_000);
  await settled();
  assert.equal(c.messages.length, 2);
  assert.deepEqual(c.messages[1].payload, b.messages[0].payload);
  await c.app.close();
  const d = setup(t, conf);
  await d.send(secret, 1);
  t.mock.timers.tick(600_000);
  await settled();
  assert.equal(d.messages.length, 0);
  await d.app.close();
  rmSync(folder, { recursive: true, force: true });
});

test('a failed notification is never retried the following day', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.parse('2026-12-22T15:59:59Z') });
  t.mock.method(console, 'warn', () => {});
  const { send, key, messages } = setup(t, {}, () => {
    throw Error('network');
  });
  await send(key(), usd300 + 1);
  t.mock.timers.tick(60_000);
  await settled();
  assert.equal(messages.length, 1);
});
