import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { request } from 'node:https';
import { X509Certificate } from 'node:crypto';
import { unzipSync, strFromU8 } from 'fflate';
import { buildApp } from '../dist/server/app.js';
import { buildInstaller, installers } from '../dist/server/installer.js';
import { issueCertificate, caName } from '../dist/server/https.js';

const temp = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'q3-https-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
test('same CA survives reboot and IP changes, server keys rotate, no silent root replacement', (t) => {
  const dir = temp(t);
  const a = issueCertificate(dir, '10.9.168.64');
  const b = issueCertificate(dir, '10.9.168.65');
  const caFile = join(dir, 'client', caName);
  const ca = new X509Certificate(readFileSync(caFile));
  assert.equal(a.ca.fingerprint256, b.ca.fingerprint256);
  assert.equal(ca.fingerprint256, b.ca.fingerprint256);
  assert.ok(ca.ca && ca.verify(ca.publicKey));
  assert.deepEqual(ca.keyUsage, ['1.3.6.1.5.5.7.3.1']);
  const cert = new X509Certificate(b.cert);
  assert.equal(cert.ca, false);
  assert.ok(cert.verify(ca.publicKey));
  assert.ok(cert.checkIP('10.9.168.65'));
  assert.equal(cert.checkIP('10.9.168.64'), undefined);
  assert.notEqual(a.key, b.key);
  if (process.platform === 'win32')
    assert.equal(readFileSync(join(dir, 'tls', 'issuer.dat')).includes('PRIVATE KEY'), false);
  writeFileSync(caFile, 'invalid');
  assert.throws(() => issueCertificate(dir, '10.9.168.65'), /不匹配/);
});
test(
  'native installer --check validates the bundle without administrator access',
  {
    skip: !['win32', 'darwin'].includes(process.platform),
  },
  (t) => {
    const dir = temp(t);
    const { ca } = issueCertificate(dir, '127.0.0.1');
    const win = process.platform === 'win32';
    const platform = win ? 'windows' : 'mac';
    const { entry } = installers[platform];
    const files = unzipSync(buildInstaller(ca, platform));
    writeFileSync(join(dir, entry), files[entry], { mode: 0o755 });
    const check = () =>
      spawnSync(win ? 'cmd.exe' : '/bin/sh', win ? ['/d', '/c', entry, '--check'] : [entry, '--check'], {
        cwd: dir,
        encoding: 'utf8',
        windowsHide: true,
        timeout: 10000,
      });
    const missing = check();
    assert.equal(missing.status, 1);
    assert.match(missing.stderr + missing.stdout, /解压/);
    writeFileSync(join(dir, caName), 'wrong certificate');
    const wrong = check();
    assert.equal(wrong.status, 1);
    assert.match(wrong.stderr + wrong.stdout, /不匹配/);
    writeFileSync(join(dir, caName), files[caName]);
    const good = check();
    assert.equal(good.status, 0, good.stderr + good.stdout);
    assert.match(good.stdout, /检查模式未安装证书/);
  },
);

test('one port serves the HTTP workbench and HTTPS inference with separate origins and cookies', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'q3-https-'));
  const c = {
    host: '127.0.0.1',
    cidr: '127.0.0.1/32',
    port: 0,
    db: join(dir, 'test.sqlite'),
    appId: 'test',
    tenant: 'test',
    admin: 'admin',
    inviteCode: 'invite',
    upstream: 'mock-only',
  };
  const { app, db, listen } = buildApp(c, async (url, options) => {
    if (String(url).includes('/v1/models')) return Response.json({ data: [{ id: 'claude-sonnet-4-6' }] });
    if (String(url).includes('device_authorization'))
      return Response.json({
        device_code: 'fake',
        user_code: 'XYZ',
        verification_uri_complete: 'https://accounts.feishu.cn/oauth/v1/device/verify?user_code=XYZ',
      });
    assert.equal(options.headers.get('authorization'), 'Bearer mock-only');
    return new Response(
      'data: {"type":"message_start","message":{"model":"claude-sonnet-4-6","usage":{"input_tokens":3}}}\n\ndata: {"type":"message_delta","usage":{"output_tokens":2}}\n\ndata: {"type":"message_stop"}\n\n',
      { headers: { 'content-type': 'text/event-stream' } },
    );
  });
  const { address: insecure, api: address, fingerprint } = await listen();
  let closed = false;
  t.after(async () => {
    if (!closed) await app.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const ca = new X509Certificate(readFileSync(join(dir, 'client', caName)));
  assert.equal(fingerprint, ca.fingerprint256);
  const send = (path, headers = {}, payload, options = {}) =>
    new Promise((resolve, reject) => {
      const r = request(
        address + path,
        { ca: ca.toString(), agent: false, headers, method: payload ? 'POST' : 'GET', ...options },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () =>
            resolve({ status: res.statusCode, headers: res.headers, data: Buffer.concat(chunks) }),
          );
        },
      );
      r.on('error', reject);
      r.end(payload ? JSON.stringify(payload) : undefined);
    });
  await assert.rejects(send('/health', {}, null, { ca: undefined }), /certificate|issuer/i);
  await assert.rejects(send('/health', {}, null, { servername: 'unrelated.example' }), {
    code: 'ERR_TLS_CERT_ALTNAME_INVALID',
  });
  assert.equal((await send('/health')).status, 200);
  assert.equal(insecure, address.replace('https:', 'http:'));
  assert.equal(new URL(address).protocol, 'https:');
  assert.equal((await fetch(insecure + '/health')).status, 200);
  assert.equal((await fetch(insecure + '/v1/models')).status, 400);
  assert.equal((await fetch(insecure + '/v1/messages', { method: 'POST' })).status, 400);
  assert.equal((await send('/health', { host: '127.0.0.1:1' })).status, 403);
  assert.equal((await send('/health', { origin: insecure })).status, 403);
  assert.equal((await send('/health', { origin: address })).status, 200);
  assert.equal((await send('/api/desktop/ca.cer')).status, 401);
  assert.equal((await send('/data/tls/issuer.dat')).status, 404);
  const packages = [
    ['windows', 'Q3-Gateway-Windows.zip', 'Install.cmd'],
    ['mac', 'Q3-Gateway-Mac.zip', 'Install.command'],
  ];
  for (const [platform] of packages) {
    assert.equal((await send('/api/desktop/' + platform + '.zip')).status, 401);
  }
  const session = db.login({ tenant_key: c.tenant, open_id: 'admin', name: 'test' });
  const cookie = 'q3_sid=' + session;
  const secure = { cookie: '__Secure-' + cookie };
  const uid = db.session(session).id;
  assert.equal((await send('/api/desktop/ca.cer', secure)).status, 403);
  for (const [platform] of packages) {
    assert.equal((await send('/api/desktop/' + platform + '.zip', secure)).status, 403);
  }
  db.activate(uid, c.inviteCode);
  const renewed = await send('/api/me', secure);
  assert.equal(
    renewed.headers['set-cookie'][0],
    secure.cookie + '; Path=/api; HttpOnly; SameSite=Lax; Max-Age=34560000; Secure',
  );
  assert.equal((await send('/api/desktop/ca.cer', { cookie })).status, 401);
  const portal = await (await fetch(insecure + '/api/me', { headers: { cookie } })).json();
  assert.equal(portal.baseUrl, address);
  assert.equal(portal.desktop.url, address);
  assert.equal((await fetch(insecure + '/api/desktop/ca.cer', { headers: { cookie } })).status, 200);
  const downloaded = await send('/api/desktop/ca.cer', secure);
  assert.equal(downloaded.status, 200);
  assert.deepEqual(downloaded.data, ca.raw);
  for (const [platform, filename, entry] of packages) {
    const path = '/api/desktop/' + platform + '.zip';
    const zip = await send(path, secure);
    assert.equal(zip.status, 200);
    assert.equal(zip.headers['content-type'], 'application/zip');
    assert.equal(zip.headers['content-disposition'], 'attachment; filename="' + filename + '"');
    const web = await fetch(insecure + path, { headers: { cookie } });
    assert.equal(web.status, 200);
    assert.deepEqual(Buffer.from(await web.arrayBuffer()), zip.data);
    const files = unzipSync(zip.data);
    assert.deepEqual(Object.keys(files).sort(), [entry, caName].sort());
    assert.deepEqual(Buffer.from(files[caName]), ca.raw);
    const script = strFromU8(files[entry]);
    assert.ok(script.includes(fingerprint.replaceAll(':', '')));
    assert.ok(!script.includes('PRIVATE KEY'));
    if (platform === 'mac') {
      const central = zip.data.indexOf(Buffer.from('504b0102', 'hex'));
      assert.equal(zip.data[central + 5], 3);
      assert.equal(zip.data.readUInt16LE(central + 40), 0o100755);
      assert.ok(script.startsWith('#!/bin/sh\n'));
      assert.ok(!script.includes('\r'));
      assert.ok(
        script.includes('add-trusted-cert -d -r trustRoot -p ssl -k /Library/Keychains/System.keychain'),
      );
    } else {
      assert.ok(script.startsWith('@echo off\r\n'));
      assert.ok(script.includes('Cert:\\LocalMachine\\Root'));
      assert.ok(script.includes('-Verb RunAs'));
      assert.ok(!script.includes('-ExecutionPolicy'));
    }
  }
  const me = JSON.parse((await send('/api/me', secure)).data);
  assert.equal(me.baseUrl, address);
  assert.equal(me.desktop.url, address);
  assert.equal(me.desktop.fingerprint, fingerprint);
  const login = await send(
    '/api/auth/start',
    { 'x-q3': '1', 'content-type': 'application/json', origin: address },
    {},
  );
  assert.equal(login.status, 200);
  assert.match(login.headers['set-cookie'][0], /^__Secure-q3_flow=.*; Secure(?:;|$)/);
  const { secret } = db.createKey(uid, 'desktop');
  const auth = { authorization: 'Bearer ' + secret, 'content-type': 'application/json' };
  assert.equal((await send('/v1/models', auth)).status, 200);
  assert.equal((await send('/v1/models')).status, 401);
  const stream = await send('/v1/messages?beta=true', auth, { model: 'claude-sonnet-4-6', stream: true });
  assert.equal(stream.status, 200);
  assert.match(stream.data.toString(), /message_stop/);
  const report = JSON.parse((await send('/api/report', secure)).data);
  assert.equal(report.summary.tokens, 5);
  assert.equal(report.summary.requests, 1);
  await app.close();
  closed = true;
  await assert.rejects(send('/health'), { code: 'ECONNREFUSED' });
});
