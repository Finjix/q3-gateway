import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp } from '../dist/server/app.js';
import { Store, day } from '../dist/server/store.js';
import { SCALE } from '../dist/server/billing.js';
import { encrypt, keyRevealRequest, revealRequest } from '../web/secure.ts';
const c = {
  host: '10.9.168.64',
  port: 11451,
  cidr: '10.0.0.0/8',
  tenant: 'tenant',
  admin: 'admin',
  inviteCode: 'test-invite',
  appId: 'app',
  appSecret: 'app_secret',
  upstream: 'hidden-upstream',
  db: ':memory:',
  web: 'dist/web',
};
const origin = 'http://' + c.host + ':' + c.port;
const info = (id) => ({ open_id: id, name: id, tenant_key: c.tenant });
function setup(
  t,
  http = async () => Response.json({ data: [{ id: 'claude-sonnet-5' }, { id: 'other' }] }),
  conf = c,
) {
  const { app, db } = buildApp(conf, http);
  t.after(() => app.close());
  const login = (id) => {
    const session = db.login(info(id));
    if (conf.inviteCode) db.activate(db.session(session).id, conf.inviteCode);
    return 'q3_sid=' + session;
  };
  const admin = login('admin'),
    user = login('member'),
    other = login('other');
  const req = (
    url,
    cookie = '',
    payload,
    method = payload ? 'POST' : 'GET',
    headers = {},
    remoteAddress = '10.7.0.3',
  ) =>
    app.inject({
      url,
      method,
      payload,
      remoteAddress,
      headers: { host: c.host + ':' + c.port, origin, cookie, 'x-q3': '1', ...headers },
    });
  const key = async (cookie = user, name = 'key') => (await req('/api/keys', cookie, { name })).json();
  const patch = (path, cookie, body) => req('/api/' + path, cookie, body, 'PATCH');
  return { app, db, admin, user, other, req, key, patch };
}
test('settings status and updates are admin-only, omit credentials and reject empty or stale writes', async (t) => {
  const { db, admin, user, req, patch } = setup(t);
  const pending = 'q3_sid=' + db.login(info('pending'));
  for (const who of ['', user, pending]) {
    const expected = who ? 403 : 401;
    assert.equal((await req('/api/settings', who)).statusCode, expected);
    assert.equal((await req('/api/settings/reveal', who, {})).statusCode, expected);
    assert.equal((await patch('settings', who, {})).statusCode, expected);
  }
  const state = (await req('/api/settings', admin)).json();
  assert.equal(state.upstreamConfigured, true);
  assert.equal(state.inviteConfigured, true);
  assert.equal((await patch('settings', admin, { upstreamKey: 'plaintext' })).statusCode, 400);
  const update = (data) =>
    patch('settings', admin, encrypt(state.publicKey, 'settings', { version: state.version, ...data }));
  for (const invalid of [
    {},
    { upstreamKey: ' ' },
    { upstreamKey: 'abc\nx-header: hi' },
    { inviteCode: '' },
    { inviteCode: 123 },
    { inviteCode: 'x'.repeat(129) },
  ])
    assert.equal((await update(invalid)).statusCode, 400);
  const inviteCode = '新的-Invite-101';
  const changed = await update({ inviteCode });
  assert.equal(changed.statusCode, 200);
  assert.equal((await update({ inviteCode: 'overwritten' })).statusCode, 409);
  assert.equal((await req('/api/auth/invite', pending, { code: c.inviteCode })).statusCode, 403);
  const me = (await req('/api/me', pending)).json();
  const packet = encrypt(me.publicKey, 'invite', { inviteCode });
  const otherPending = 'q3_sid=' + db.login(info('another-pending'));
  assert.equal((await req('/api/auth/invite', otherPending, packet)).statusCode, 400);
  assert.equal((await req('/api/auth/invite', pending, packet)).statusCode, 200);
  assert.equal((await req('/api/me', user)).json().user.verified, 1);
  assert.equal(db.settings.upstream, c.upstream);
  const stored = JSON.stringify([
    state,
    changed.json(),
    db.all('SELECT * FROM audit'),
    db.all('SELECT * FROM settings'),
  ]);
  for (const secret of [c.upstream, c.inviteCode, inviteCode]) assert.ok(!stored.includes(secret));
});

test('spend threshold migrates, validates cents, and persists across settings changes and restarts', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'q3-threshold-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const conf = { ...c, db: join(folder, 'gateway.sqlite') };
  const legacy = new Store(conf);
  legacy.db.exec('ALTER TABLE settings DROP COLUMN spend_threshold_cents');
  legacy.db.close();
  const { app, db, req, patch, admin, user } = setup(t, undefined, conf);
  const state = (await req('/api/settings', admin)).json();
  assert.equal(state.spendThreshold, 300);
  assert.equal(state.spendAlertsEnabled, false);
  const update = (spendThreshold, cookie = admin) =>
    patch(
      'settings',
      cookie,
      encrypt(state.publicKey, 'settings', { version: state.version, spendThreshold }),
    );
  assert.equal((await update(100, user)).statusCode, 403);
  for (const invalid of [0, -1, 1.001, '300', null, 900719.93])
    assert.equal((await update(invalid)).statusCode, 400);
  const changed = (await update(125.29)).json();
  assert.equal(changed.spendThreshold, 125.29);
  assert.equal(db.settings.spendThresholdAmount, 1252900000000);
  assert.equal((await update(100)).statusCode, 409);
  assert.equal(db.one("SELECT actor FROM audit WHERE action='settings:spendThreshold'").actor, 1);
  db.settings.save(1, db.settings.prepare({ version: changed.version, inviteCode: 'updated' }));
  await app.close();
  const reopened = new Store(conf);
  assert.equal(reopened.settings.status().spendThreshold, 125.29);
  reopened.db.close();
});

test('Beijing calendar costs cross year boundaries and match filtered reports and CSV', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-01-01T16:01:00Z') });
  const { db, req, admin, user, key } = setup(t);
  const memberKey = await key();
  const adminKey = await key(admin);
  const charge = (at, dollars, id = memberKey.id) =>
    db.run(
      "INSERT INTO requests(user_id,key_id,at,amount,status,model) SELECT user_id,id,?,?,'完成','m' FROM keys WHERE id=?",
      Date.parse(at),
      dollars * SCALE,
      id,
    );
  charge('2025-12-28T15:59:59Z', 1);
  charge('2025-12-28T16:00:00Z', 2);
  charge('2025-12-31T16:00:00Z', 4);
  charge('2026-01-01T16:00:00Z', 8);
  charge('2026-01-01T16:00:00Z', 16, adminKey.id);
  const path = '/api/report?scope=all&group=day';
  const report = async (q) => (await req(path + q, admin)).json();
  const all = await report('');
  assert.deepEqual(all.periods.starts, { today: '2026-01-02', week: '2025-12-29', month: '2026-01-01' });
  assert.deepEqual(all.periods.costs, { today: 24, week: 30, month: 28 });
  assert.equal(all.summary.cost, 31);
  for (const [period, amount] of Object.entries(all.periods.costs)) {
    const result = await report('&period=' + period);
    assert.equal(result.summary.cost, amount);
    assert.deepEqual(result.periods, all.periods);
  }
  const custom = await report('&user=2&key=' + memberKey.id + '&model=m&to=2025-12-28');
  assert.deepEqual(custom.periods.costs, { today: 8, week: 14, month: 12 });
  assert.equal(custom.summary.cost, 1);
  const csv = await req(path + '&csv=1&period=week', admin);
  assert.match(csv.body, /2025-12-29/);
  assert.doesNotMatch(csv.body, /2025-12-28/);
  assert.equal((await req('/api/overview', user)).json().week.cost, 14);
  assert.equal((await req('/api/overview?scope=all', admin)).json().week.cost, 30);
  assert.equal((await req(path, user)).statusCode, 403);
  assert.equal((await req('/api/report?group=user', user)).json().periods, undefined);
});

test('admin member costs combine all keys and follow Beijing day, Monday and month boundaries', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-01-04T15:59:59Z') });
  const { db, req, admin, user, key, patch } = setup(t);
  const a = await key(),
    b = await key(),
    own = await key(admin);
  const charge = (k, at, amount) =>
    db.run(
      'INSERT INTO requests(user_id,key_id,at,amount) SELECT user_id,id,?,? FROM keys WHERE id=?',
      Date.parse(at),
      amount,
      k.id,
    );
  charge(a, '2025-12-28T15:59:59Z', SCALE);
  charge(a, '2025-12-28T16:00:00Z', 2 * SCALE);
  charge(b, '2025-12-31T16:00:00Z', 4 * SCALE);
  charge(a, '2026-01-03T16:00:00Z', 8 * SCALE);
  charge(b, '2026-01-04T15:59:59Z', 1);
  charge(b, '2026-01-04T15:59:59Z', null);
  charge(own, '2026-01-04T15:59:59Z', 16 * SCALE);
  await patch('keys/' + a.id, user, { state: 'revoked' });
  const costs = async () =>
    (await req('/api/users', admin))
      .json()
      .sort((a, b) => a.id - b.id)
      .map((u) => [u.todayCost, u.weekCost, u.monthCost, u.cost]);
  assert.equal((await req('/api/users', user)).statusCode, 403);
  assert.deepEqual(await costs(), [
    [16, 16, 16, 16],
    [8.0000000001, 14.0000000001, 12.0000000001, 15.0000000001],
    [0, 0, 0, 0],
  ]);
  t.mock.timers.tick(1000);
  assert.deepEqual(await costs(), [
    [0, 0, 16, 16],
    [0, 0, 12.0000000001, 15.0000000001],
    [0, 0, 0, 0],
  ]);
});

test('explicit reveal is encrypted for one admin session, field and settings version', async (t) => {
  const { db, admin, req, patch } = setup(t);
  const otherSession = 'q3_sid=' + db.login(info('admin'));
  const { publicKey, version } = (await req('/api/settings', admin)).json();
  const reveal = (packet, cookie = admin) => req('/api/settings/reveal', cookie, packet);
  const first = revealRequest(publicKey, version, 'upstreamKey');
  assert.equal((await reveal(first.packet, otherSession)).statusCode, 400);
  assert.equal((await reveal(revealRequest(publicKey, version, 'unknown').packet)).statusCode, 400);
  assert.equal(
    (await reveal(encrypt(publicKey, 'settings', { version, field: 'upstreamKey' }))).statusCode,
    400,
  );
  assert.equal((await patch('settings', admin, first.packet)).statusCode, 400);
  const response = await reveal(first.packet);
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.equal(first.read(response.json()), c.upstream);
  const second = revealRequest(publicKey, version, 'inviteCode');
  assert.throws(() => second.read(response.json()));
  const invite = await reveal(second.packet);
  assert.equal(second.read(invite.json()), c.inviteCode);
  const inviteCode = '新邀请码-2026';
  const change = await patch('settings', admin, encrypt(publicKey, 'settings', { version, inviteCode }));
  assert.equal(change.statusCode, 200);
  assert.equal((await reveal(second.packet)).statusCode, 409);
  const fresh = revealRequest(publicKey, change.json().version, 'inviteCode');
  const rotated = await reveal(fresh.packet);
  assert.equal(fresh.read(rotated.json()), inviteCode);
  const audit = db.all('SELECT * FROM audit');
  assert.equal(audit.filter((event) => event.action.startsWith('settings:reveal:')).length, 3);
  const stored = JSON.stringify([
    response.json(),
    invite.json(),
    rotated.json(),
    audit,
    db.all('SELECT * FROM settings'),
  ]);
  for (const secret of [c.upstream, c.inviteCode, inviteCode]) assert.ok(!stored.includes(secret));
});

test('legacy invites stay valid and only a verified shared code can populate the encrypted copy', (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'q3-invite-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const conf = { ...c, db: join(folder, 'gateway.sqlite') };
  let db = new Store(conf);
  db.db.exec('ALTER TABLE settings DROP COLUMN invite_box');
  db.db.close();
  db = new Store({ ...conf, inviteCode: 'ignored' });
  const sid = db.login(info('admin'));
  const read = () => {
    const request = revealRequest(db.settings.publicKey(sid), 0, 'inviteCode');
    return request.read(db.settings.reveal(1, request.packet, sid));
  };
  assert.equal(db.settings.status().inviteConfigured, true);
  assert.equal(db.settings.status().inviteReadable, false);
  assert.throws(() => read(), /无法显示/);
  assert.throws(() => db.activate(1, 'wrong'), /不正确/);
  assert.equal(db.one('SELECT invite_box FROM settings').invite_box, null);
  db.activate(1, ' ' + c.inviteCode + ' ');
  assert.equal(read(), c.inviteCode);
  db.db.close();
  db = new Store(conf);
  assert.equal(read(), c.inviteCode);
  assert.equal(db.settings.status().version, 0);
  db.db.close();
});

test('rejected keys do not replace settings, valid keys switch models and authorization immediately', async (t) => {
  let auth = '';
  const { admin, db, req, patch, key } = setup(t, async (url, opts) => {
    if (String(url).includes('/v1/models')) {
      if (opts.headers.authorization === 'Bearer invalid-key')
        return new Response('invalid-key', { status: 401 });
      if (opts.headers.authorization === 'Bearer offline') throw Error('offline');
      assert.equal(opts.headers.authorization, 'Bearer valid-key');
      return Response.json({ data: [{ id: 'claude-test-model' }] });
    }
    auth = opts.headers.get('authorization');
    return Response.json({ input_tokens: 8 });
  });
  const { publicKey, version } = (await req('/api/settings', admin)).json();
  const save = (upstreamKey, inviteCode) =>
    patch('settings', admin, encrypt(publicKey, 'settings', { version, upstreamKey, inviteCode }));
  const invalid = await save('invalid-key', 'not-saved');
  assert.equal(invalid.statusCode, 400);
  assert.ok(!invalid.payload.includes('invalid-key'));
  assert.equal((await save('offline')).statusCode, 502);
  assert.equal(db.settings.upstream, c.upstream);
  db.settings.verify(c.inviteCode);
  const res = await save('valid-key');
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().online, true);
  assert.ok(!res.payload.includes('valid-key'));
  db.settings.verify(c.inviteCode);
  const hdr = { 'x-api-key': (await key()).secret };
  assert.equal((await req('/v1/models', '', undefined, 'GET', hdr)).json().data[0].id, 'claude-test-model');
  assert.equal(
    (await req('/v1/messages/count_tokens', '', { model: 'claude-test-model' }, 'POST', hdr)).statusCode,
    200,
  );
  assert.equal(auth, 'Bearer valid-key');
});

test('fresh install requires the named initial administrator and fails closed until configured', async (t) => {
  const { admin, user, req, key } = setup(t, undefined, { ...c, upstream: undefined, inviteCode: undefined });
  const me = async (sid) => (await req('/api/me', sid)).json();
  assert.equal((await me(user)).setup, false);
  assert.equal((await req('/api/auth/setup', user, {})).statusCode, 403);
  assert.equal((await req('/api/auth/invite', user, { code: 'foo' })).statusCode, 403);
  assert.equal((await req('/api/settings', admin)).statusCode, 403);
  const first = await me(admin);
  assert.equal(first.setup, true);
  const packet = encrypt(first.publicKey, 'setup', { inviteCode: 'invite-test' });
  assert.equal((await req('/api/auth/setup', admin, packet)).statusCode, 200);
  assert.equal((await req('/api/auth/setup', admin, packet)).statusCode, 403);
  assert.equal((await me(admin)).needsSetup, true);
  const state = (await req('/api/settings', admin)).json();
  assert.equal(state.upstreamConfigured, false);
  const invite = revealRequest(state.publicKey, state.version, 'inviteCode');
  assert.equal(invite.read((await req('/api/settings/reveal', admin, invite.packet)).json()), 'invite-test');
  const missing = revealRequest(state.publicKey, state.version, 'upstreamKey');
  assert.equal((await req('/api/settings/reveal', admin, missing.packet)).statusCode, 409);
  assert.equal((await req('/api/auth/invite', user, { code: 'invite-test' })).statusCode, 200);
  const hdr = { 'x-api-key': (await key()).secret };
  assert.equal((await req('/v1/messages', '', { model: 'claude-opus-5' }, 'POST', hdr)).statusCode, 503);
  assert.equal((await req('/v1/models', '', undefined, 'GET', hdr)).statusCode, 503);
});

test('concurrent settings updates and permission changes cannot be overwritten by a slow key check', async (t) => {
  let unblock, started;
  const checkStarted = new Promise((resolve) => {
    started = resolve;
  });
  const pending = new Promise((resolve) => {
    unblock = resolve;
  });
  const { admin, req, patch, user, db } = setup(t, async () => {
    started();
    await pending;
    return Response.json({ data: [{ id: 'claude-test' }] });
  });
  await patch('users/2', admin, { admin: true });
  const { publicKey, version } = (await req('/api/settings', user)).json();
  const slow = patch(
    'settings',
    user,
    encrypt(publicKey, 'settings', { version, upstreamKey: 'rotated' }),
  ).then((r) => r.statusCode);
  await checkStarted;
  await patch('users/2', admin, { admin: false });
  unblock();
  assert.equal(await slow, 403);
  assert.equal(db.settings.upstream, c.upstream);
});

test('key rotation preserves in-flight error redaction and discards a slower earlier edit', async (t) => {
  let finishRequest, finishCheck, seenRequest, seenCheck;
  const started = new Promise((resolve) => {
    seenRequest = resolve;
  });
  const checking = new Promise((resolve) => {
    seenCheck = resolve;
  });
  const { req, key, patch, admin } = setup(t, async (url, options) => {
    if (String(url).endsWith('/v1/messages')) {
      assert.equal(options.headers.get('authorization'), 'Bearer ' + c.upstream);
      seenRequest();
      return new Promise((resolve) => {
        finishRequest = resolve;
      });
    }
    if (options.headers.authorization === 'Bearer slow') {
      seenCheck();
      return new Promise((resolve) => {
        finishCheck = resolve;
      });
    }
    return Response.json({ data: [{ id: 'claude-new' }] });
  });
  const { publicKey, version } = (await req('/api/settings', admin)).json();
  const hdr = { 'x-api-key': (await key()).secret };
  const flight = req('/v1/messages', '', { model: 'claude-opus-5' }, 'POST', hdr).then((r) => r);
  await started;
  const update = (k) =>
    patch('settings', admin, encrypt(publicKey, 'settings', { version, upstreamKey: k })).then(
      (r) => r.statusCode,
    );
  const slow = update('slow');
  await checking;
  assert.equal(await update('current'), 200);
  finishCheck(Response.json({ data: [{ id: 'claude-old' }] }));
  assert.equal(await slow, 409);
  finishRequest(Response.json({ message: 'failed ' + c.upstream }, { status: 400 }));
  const res = await flight;
  assert.equal(res.statusCode, 400);
  assert.ok(!res.payload.includes(c.upstream));
  assert.equal((await req('/v1/models', '', undefined, 'GET', hdr)).json().data[0].id, 'claude-new');
});

test('one-time settings import survives restart without env and ignores legacy values after rotation', (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'q3-settings-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const conf = { ...c, db: join(folder, 'gateway.sqlite') };
  let db = new Store(conf);
  db.db.close();
  db = new Store({ ...conf, upstream: undefined, inviteCode: undefined });
  assert.equal(db.settings.upstream, c.upstream);
  db.settings.verify(c.inviteCode);
  db.settings.save(
    1,
    db.settings.prepare({ version: 0, upstreamKey: 'rotated-upstream', inviteCode: 'rotated-invite' }),
  );
  db.db.close();
  db = new Store(conf);
  assert.equal(db.settings.upstream, 'rotated-upstream');
  db.settings.verify('rotated-invite');
  assert.throws(() => db.settings.verify(c.inviteCode), /不正确/);
  db.db.close();
});
test('invitation gates members, administrators and previously issued keys across all sessions', async (t) => {
  const { admin, user, req, key, db } = setup(t);
  const old = await key();
  db.run('DELETE FROM activations');
  const accept = (s, code) => req('/api/auth/invite', s, { code });
  assert.equal((await accept('', c.inviteCode)).statusCode, 401);
  for (const sid of [admin, user]) {
    const me = (await req('/api/me', sid)).json();
    assert.equal(me.user, null);
    assert.equal(me.inviteRequired, true);
    assert.equal(me.models, undefined);
    for (const path of ['overview', 'users', 'keys', 'report?csv=1', 'report?scope=all']) {
      assert.equal((await req('/api/' + path, sid)).statusCode, 403);
    }
    assert.equal((await req('/api/keys', sid, { name: 'invalid' })).statusCode, 403);
    assert.equal((await accept(sid, 'TEST-INVITE')).statusCode, 403);
    assert.equal((await accept(sid, '')).statusCode, 403);
  }
  assert.equal((await req('/v1/models', '', undefined, 'GET', { 'x-api-key': old.secret })).statusCode, 401);
  assert.equal((await accept(user, c.inviteCode)).statusCode, 200);
  assert.ok(db.authorize(old.secret));
  assert.equal((await req('/api/keys', user)).statusCode, 200);
  assert.equal((await req('/api/overview', admin)).statusCode, 403);
  await req('/api/logout', user, {});
  const newBrowser = 'q3_sid=' + db.login(info('member'));
  assert.equal((await req('/api/keys', newBrowser)).statusCode, 200);
  assert.equal((await accept(newBrowser, c.inviteCode)).statusCode, 200);
  assert.equal(db.one('SELECT count(*) n FROM activations').n, 1);
  assert.equal((await accept(admin, c.inviteCode)).statusCode, 200);
  assert.equal((await req('/api/users', admin)).statusCode, 200);
});
test('invitation rate limit follows the user across browsers', async (t) => {
  const { req, db } = setup(t);
  const login = () => 'q3_sid=' + db.login(info('new-user'));
  const sid = login();
  for (let i = 0; i < 5; i++)
    assert.equal((await req('/api/auth/invite', sid, { code: 'no' })).statusCode, 403);
  assert.equal((await req('/api/auth/invite', login(), { code: c.inviteCode })).statusCode, 429);
  assert.equal((await req('/api/keys', sid)).statusCode, 403);
});
test('host, subnet, session, CSRF, role isolation and basic frontend', async (t) => {
  const { req, user, db } = setup(t);
  assert.throws(() => db.login({ ...info('evil'), tenant_key: 'other' }), /本企业/);
  assert.match((await req('/')).payload, /Q3 Gateway/);
  assert.equal((await req('/.env')).statusCode, 404);
  assert.equal(
    (await req('/health', '', undefined, 'GET', { 'x-forwarded-for': c.host }, '192.168.0.1')).statusCode,
    403,
  );
  assert.equal((await req('/api/keys', user, {}, 'POST', { 'x-q3': '' })).statusCode, 403);
  assert.equal((await req('/api/keys', user, {}, 'POST', { origin: 'https://evil.test' })).statusCode, 403);
  assert.equal((await req('/health', '', undefined, 'GET', { host: 'evil.test' })).statusCode, 403);
  for (const path of ['/keys', '/users', '/overview', '/report?csv=1'])
    assert.equal((await req('/api' + path)).statusCode, 401);
  for (const path of ['/keys?scope=all', '/users', '/overview?scope=all', '/report?csv=1&scope=all'])
    assert.equal((await req('/api' + path, user)).statusCode, 403);
  assert.equal((await req('/api/me', user)).json().user.admin, 0);
  assert.equal((await req('/api/logout', user, {})).statusCode, 200);
  assert.equal((await req('/api/me', user)).json().user, null);
});
test('personal keys can be read repeatedly by their owner with session-bound encrypted responses', async (t) => {
  const { req, key, patch, admin, user, other, db } = setup(t);
  const a = await key(),
    b = await key();
  const path = '/api/keys/' + a.id + '/reveal';
  const request = async (cookie, id = a.id) =>
    keyRevealRequest((await req('/api/me', cookie)).json().publicKey, id);
  const read = async () => {
    const reveal = await request(user);
    const result = await req(path, user, reveal.packet);
    assert.equal(result.statusCode, 200);
    assert.equal(result.headers['cache-control'], 'no-store');
    assert.ok(!result.body.includes(a.secret));
    assert.equal(reveal.read(result.json()), a.secret);
    return result.json();
  };
  const first = await read();
  const fresh = await request(user);
  assert.throws(() => fresh.read(first));
  assert.equal((await req(path, '', fresh.packet)).statusCode, 401);
  assert.equal((await req(path, user, {})).statusCode, 400);
  const otherSession = 'q3_sid=' + db.login(info('member'));
  assert.equal((await req(path, otherSession, fresh.packet)).statusCode, 400);
  assert.equal((await req(path, user, (await request(user, b.id)).packet)).statusCode, 400);
  for (const who of [other, admin])
    assert.equal((await req(path, who, (await request(who)).packet)).statusCode, 404);
  await patch('keys/' + a.id, user, { state: 'paused' });
  await read();
  await patch('keys/' + a.id, admin, { state: 'paused' });
  assert.equal((await req(path, user, fresh.packet)).statusCode, 404);
  await patch('keys/' + a.id, admin, { state: 'active' });
  await read();
  const audit = db.all("SELECT * FROM audit WHERE action='key:reveal'");
  assert.equal(audit.length, 3);
  assert.ok(audit.every((row) => row.actor === 2 && row.target === a.id));
  const list = (await req('/api/keys', user)).body;
  assert.ok(!list.includes(a.secret) && !list.includes('secret_box') && !list.includes('digest'));
  assert.ok(!JSON.stringify([db.all('SELECT * FROM keys'), audit]).includes(a.secret));
  db.run('UPDATE keys SET secret_box=(SELECT secret_box FROM keys WHERE id=?) WHERE id=?', b.id, a.id);
  assert.equal((await req(path, user, fresh.packet)).statusCode, 409);
  await patch('keys/' + a.id, user, { state: 'revoked' });
  assert.equal((await req(path, user, fresh.packet)).statusCode, 404);
  assert.equal(db.one('SELECT secret_box FROM keys WHERE id=?', a.id).secret_box, null);
  db.run('DELETE FROM activations WHERE user_id=2');
  assert.equal((await req(path, user, fresh.packet)).statusCode, 403);
});

test('legacy key copies are added on valid authentication and survive a restart', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'q3-key-reveal-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const conf = { ...c, db: join(folder, 'gateway.sqlite') };
  const legacy = new Store(conf);
  legacy.login(info('member'));
  const { id, secret } = legacy.createKey(1, 'legacy');
  legacy.db.exec('ALTER TABLE keys DROP COLUMN secret_box');
  legacy.db.close();
  const { app, db, user, req } = setup(t, undefined, conf);
  const reveal = keyRevealRequest((await req('/api/me', user)).json().publicKey, id);
  const read = () => req('/api/keys/' + id + '/reveal', user, reveal.packet);
  assert.equal((await read()).statusCode, 409);
  assert.equal(db.authorize('q3-' + 'a'.repeat(43)), undefined);
  assert.equal(db.one('SELECT secret_box FROM keys').secret_box, null);
  assert.equal((await req('/v1/models', '', undefined, 'GET', { 'x-api-key': secret })).statusCode, 200);
  assert.equal(reveal.read((await read()).json()), secret);
  const box = db.one('SELECT secret_box FROM keys').secret_box;
  assert.ok(box && !box.includes(secret));
  assert.equal(db.authorize(secret).id, id);
  assert.equal(db.one('SELECT secret_box FROM keys').secret_box, box);
  await app.close();
  const reopened = new Store(conf);
  const sid = reopened.login(info('member'));
  const fresh = keyRevealRequest(reopened.settings.publicKey(sid), id);
  assert.equal(fresh.read(reopened.settings.revealPersonalKey(1, id, fresh.packet, sid)), secret);
  reopened.db.close();
});

test('key isolation, rename, pause, block, revoke and encrypted storage', async (t) => {
  const { req, key, patch, admin, user, other, db } = setup(t);
  const a = await key(),
    b = await key();
  assert.notEqual(a.secret, b.secret);
  assert.equal((await req('/api/keys', other)).json().length, 0);
  assert.equal((await req('/api/keys', user)).json().length, 2);
  assert.ok(!(await req('/api/keys?scope=all', admin)).payload.includes(a.secret));
  assert.ok(!JSON.stringify(db.all('select * from keys')).includes(a.secret));
  const path = 'keys/' + a.id;
  assert.equal((await patch(path, other, { name: 'stolen' })).statusCode, 404);
  assert.equal((await patch(path, user, { name: 'office' })).statusCode, 200);
  assert.equal((await patch(path, user, { state: 'paused' })).statusCode, 200);
  assert.ok(!db.authorize(a.secret));
  assert.ok(db.authorize(b.secret));
  await patch(path, user, { state: 'active' });
  assert.ok(db.authorize(a.secret));
  await patch(path, admin, { state: 'paused' });
  assert.equal((await patch(path, user, { state: 'active' })).statusCode, 403);
  await patch(path, admin, { state: 'active' });
  assert.ok(db.authorize(a.secret));
  await patch(path, user, { state: 'revoked' });
  assert.equal((await patch(path, admin, { state: 'active' })).statusCode, 409);
  assert.ok(!db.authorize(a.secret));
});
test('web sessions survive time and restarts, renew on page load and remain revocable', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'q3-sessions-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const conf = { ...c, db: join(folder, 'gateway.sqlite') };
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const { app, db, req, user, admin, other } = setup(t, undefined, conf);
  // Simulate two old cookies, only one of which returns before the original deadline.
  db.run('UPDATE sessions SET expires=? WHERE user_id IN (1,3)', Date.now() + 86400000);
  const renewed = await req('/api/me', admin);
  assert.equal(renewed.json().user.name, 'admin');
  assert.equal(
    renewed.headers['set-cookie'],
    admin + '; Path=/api; HttpOnly; SameSite=Lax; Max-Age=34560000',
  );
  t.mock.timers.tick(30 * 86400000);
  const expired = await req('/api/me', other);
  assert.equal(expired.json().user, null);
  assert.equal(expired.headers['set-cookie'], undefined);
  await app.close();

  const restarted = setup(t, undefined, conf);
  assert.equal((await restarted.req('/api/me', admin)).headers['set-cookie'], renewed.headers['set-cookie']);
  assert.equal((await restarted.req('/api/keys', other)).statusCode, 401);
  assert.equal((await restarted.req('/api/keys', user)).statusCode, 200);
  const logout = await restarted.req('/api/logout', user, {});
  assert.match(logout.headers['set-cookie'], /^q3_sid=; .*Max-Age=0$/);
  assert.equal((await restarted.req('/api/keys', user)).statusCode, 401);
  assert.equal((await restarted.req('/api/keys', restarted.user)).statusCode, 200);
  await restarted.app.close();
});
test('last active admin cannot be removed or disabled, disabled accounts lose sessions', async (t) => {
  const { req, key, patch, user, admin, db } = setup(t);
  const k = await key();
  assert.equal((await patch('users/1', admin, { enabled: false })).statusCode, 409);
  assert.equal((await patch('users/1', admin, { admin: false })).statusCode, 409);
  assert.equal((await patch('users/2', user, { admin: true })).statusCode, 403);
  assert.equal((await patch('users/2', admin, { admin: true })).statusCode, 200);
  assert.equal((await req('/api/users', user)).statusCode, 200);
  assert.equal((await patch('users/2', admin, { admin: false })).statusCode, 200);
  assert.equal((await req('/api/users', user)).statusCode, 403);
  await patch('users/2', admin, { enabled: false });
  assert.ok(!db.authorize(k.secret));
  assert.throws(() => db.login(info('member')), /停用/);
  await patch('users/2', admin, { enabled: true });
  assert.ok(db.authorize(k.secret));
  assert.equal((await req('/api/keys', user)).statusCode, 401);
});
test('device authorization binds identity to just one browser and consumes the code once', async (t) => {
  const calls = [];
  const { req } = setup(t, async (url, opts) => {
    calls.push(url);
    if (url.endsWith('device_authorization'))
      return Response.json({
        interval: 1,
        user_code: 'A1',
        verification_uri_complete: 'https://accounts.feishu.cn/oauth/v1/device/verify?user_code=A1',
        device_code: 'secret-code',
      });
    if (url.endsWith('/token')) return Response.json({ access_token: 'private_user_token' });
    if (url.endsWith('/user_info')) return Response.json({ code: 0, data: info('new-user') });
    return Response.json({ data: [] });
  });
  const a = await req('/api/auth/start', '', {});
  assert.ok(!a.payload.includes('secret-code'));
  assert.match(a.headers['set-cookie'], /^q3_flow=.*Max-Age=240$/);
  const cookie = a.headers['set-cookie'].split(';')[0];
  assert.equal((await req('/api/auth/poll', '', {})).statusCode, 410);
  assert.equal((await req('/api/auth/poll', cookie, {})).json().pending, true);
  await new Promise((r) => setTimeout(r, 1030));
  const b = await req('/api/auth/poll', cookie, {});
  assert.equal(b.json().pending, false);
  assert.ok(!b.payload.includes('private_user_token'));
  const session = b.headers['set-cookie'][0].split(';')[0];
  assert.match(b.headers['set-cookie'][0], /^q3_sid=.+; .*Max-Age=34560000$/);
  assert.equal((await req('/api/me', session)).json().inviteRequired, true);
  assert.equal((await req('/api/auth/invite', session, { code: c.inviteCode })).statusCode, 200);
  assert.equal((await req('/api/me', session)).json().user.name, 'new-user');
  assert.equal((await req('/api/auth/poll', cookie, {})).statusCode, 410);
});
test('model filter, count_tokens, json, SSE, errors, stats/CSV isolation and price retention', async (t) => {
  const model = 'claude-haiku-5-5',
    actual = 'anthropic/claude-haiku-5.5';
  const calls = [];
  const { req, key, db, user, other, admin } = setup(t, async (url, opts) => {
    calls.push({ url: String(url), opts });
    if (String(url).includes('/models')) return Response.json({ data: [{ id: model }, { id: 'other' }] });
    if (String(url).includes('count_tokens')) return Response.json({ input_tokens: 10 });
    if (JSON.parse(opts.body).stream)
      return new Response(
        'data: {"type":"message_start","message":{"model":"' +
          actual +
          '","usage":{"input_tokens":4,"output_tokens":1,"cache_creation_input_tokens":783}}}\n\ndata: {"type":"message_delta","usage":{"output_tokens":52}}\n\ndata: {"type":"message_stop"}\n\n',
        { headers: { 'Content-Type': 'text/event-stream', 'request-id': '123' } },
      );
    return Response.json({
      type: 'message',
      model: actual,
      usage: {
        input_tokens: 2,
        output_tokens: 11,
        cache_read_input_tokens: 783,
        cache_creation_input_tokens: 70,
      },
    });
  });
  const a = await key(user, '=evil'),
    b = await key(other);
  const url = '/v1/messages?beta=true',
    h = {
      authorization: 'Bearer ' + a.secret,
      'anthropic-beta': 'tools-test',
      'x-api-key': 'old',
      'x-unsafe': 'hidden',
    };
  const send = (data, headers = h) => req(url, user, { model, ...data }, 'POST', headers);
  assert.equal((await send({ model: 'other' })).statusCode, 400);
  assert.equal((await send({}, { authorization: 'Bearer NO' })).statusCode, 401);
  assert.equal((await req('/v1/models', '', undefined, 'GET', h)).json().data.length, 1);
  assert.equal((await req('/v1/messages/count_tokens', '', { model }, 'POST', h)).json().input_tokens, 10);
  assert.equal(db.all('select * from requests').length, 0);
  const streamed = await send({ stream: true, messages: [{ role: 'user', content: 'confidential' }] });
  assert.equal(streamed.headers['request-id'], '123');
  assert.match(streamed.payload, /message_stop/);
  const last = calls.at(-1);
  assert.equal(last.url, 'https://lumos.diandian.info/winky/claude/v1/messages?beta=true');
  assert.equal(last.opts.headers.get('authorization'), 'Bearer ' + c.upstream);
  for (const bad of ['x-api-key', 'cookie', 'x-unsafe']) assert.equal(last.opts.headers.get(bad), null);
  assert.equal(last.opts.headers.get('anthropic-beta'), 'tools-test');
  assert.equal((await send({})).json().type, 'message');
  await send({}, { 'x-api-key': b.secret });
  const report = (await req('/api/report?user=3', user)).json();
  assert.equal(report.total, 2);
  assert.equal(report.summary.tokens, 1705);
  assert.equal(report.summary.cost, 0.000146555);
  assert.equal(report.summary.read, 783);
  assert.equal(report.summary.write5, 853);
  assert.equal((await req('/api/report?key=' + b.id, user)).json().total, 0);
  assert.equal((await req('/api/report?from=' + day() + '&to=' + day(), user)).json().total, 2);
  assert.equal((await req('/api/report?from=2026-02-31', user)).statusCode, 400);
  for (const [group, n] of [
    ['user', 2],
    ['key', 2],
    ['day', 1],
    ['model', 1],
  ]) {
    const rr = (await req('/api/report?scope=all&sort=cost&group=' + group, admin)).json();
    assert.equal(rr.total, n);
    assert.equal(rr.summary.requests, 3);
  }
  assert.equal((await req('/api/overview', user)).json().today.requests, 2);
  const csv = await req('/api/report?csv=1', user);
  assert.match(csv.payload, /'=evil/);
  assert.equal(csv.payload.trim().split('\n').length, 3);
  const saved = JSON.stringify(db.all('select * from requests'));
  assert.ok(!saved.includes('confidential'));
  assert.ok(saved.includes('version'));
});
test('upstream errors and truncated streams are recorded once, secrets stay private', async (t) => {
  const { req, key, db } = setup(t, async (_, opt) => {
    if (JSON.parse(opt.body).stream)
      return new Response(
        'data: {"type":"message_start","message":{"usage":{"input_tokens":123,"output_tokens":0}}}\n\n',
        { headers: { 'content-type': 'text/event-stream' } },
      );
    return Response.json(
      { type: 'error', error: { type: 'rate_limit_error', message: 'failed ' + c.upstream } },
      { status: 429, headers: { 'retry-after': '3' } },
    );
  });
  const k = await key();
  const send = (stream) =>
    req('/v1/messages', '', { model: 'claude-sonnet-5', stream }, 'POST', { 'x-api-key': k.secret });
  const r = await send(false);
  assert.equal(r.statusCode, 429);
  assert.equal(r.headers['retry-after'], '3');
  assert.ok(!r.payload.includes(c.upstream));
  await send(true);
  const rows = db.all('select * from requests');
  assert.equal(rows.length, 2);
  assert.equal(rows[1].status, '流中断');
  assert.equal(rows[1].input, 123);
  assert.equal(rows[1].amount, null);
});
test('restart preserves users, key, history and marks interrupted requests', (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'q3-test-')),
    conf = { ...c, db: join(folder, 'test.sqlite') };
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  let s = new Store(conf);
  s.login(info('admin'));
  s.activate(1, c.inviteCode);
  const k = s.createKey(1, 'office');
  s.begin(s.authorize(k.secret), 'claude-sonnet-5', Date.now());
  s.db.close();
  s = new Store(conf);
  s.recover();
  assert.equal(s.authorize(k.secret).user_id, 1);
  assert.equal(s.one('select status from requests').status, '服务中断');
  s.db.close();
});
test('disconnect aborts a live SSE request and finalizes only one record', async (t) => {
  const { request } = await import('node:http');
  // Use an isolated loopback listener and the real client close event.
  const local = buildApp(
    { ...c, cidr: '127.0.0.1/32', db: ':memory:' },
    async (url, opts) =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(
              new TextEncoder().encode(
                'data: {"type":"message_start","message":{"model":"claude-opus-5","usage":{"input_tokens":23,"output_tokens":1}}}\n\n',
              ),
            );
            opts.signal.addEventListener('abort', () => controller.error(new Error('socket closed')));
          },
        }),
        { headers: { 'content-type': 'text/event-stream' } },
      ),
  );
  t.after(() => local.app.close());
  local.db.login(info('member'));
  local.db.activate(1, c.inviteCode);
  const { secret } = local.db.createKey(1, 'demo');
  const addr = await local.app.listen({ host: '127.0.0.1', port: 0 });
  await new Promise((resolve, reject) => {
    const r = request(
      addr + '/v1/messages',
      {
        method: 'POST',
        headers: { host: c.host + ':' + c.port, 'content-type': 'application/json', 'x-api-key': secret },
      },
      (res) => {
        res.once('data', () => {
          res.destroy();
          resolve();
        });
      },
    );
    r.on('error', reject);
    r.end(JSON.stringify({ model: 'claude-opus-5', stream: true }));
  });
  for (let i = 0; i < 50 && local.db.one('select status from requests')?.status === '处理中'; i++)
    await new Promise((r) => setTimeout(r, 10));
  const rows = local.db.all('select * from requests');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, '已取消');
  assert.equal(rows[0].amount, null);
  assert.equal(rows[0].input, 23);
});
