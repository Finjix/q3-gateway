import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dpapi } from './protection.js';
import { SCALE } from './billing.js';

import nacl from 'tweetnacl';
import { fail, hash, type Row, type Store } from './store.js';
import type { Config } from './config.js';

const encode = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
const decode = (s: string) => Buffer.from(s, 'base64');
const defaultThresholdCents = 30_000;
const cent = SCALE / 100;

function storageKey(db: string) {
  if (db === ':memory:') return randomBytes(32);
  const file = db + '.key';
  const windows = process.platform === 'win32';
  if (!existsSync(file)) {
    const key = randomBytes(32);
    const sealed = windows ? dpapi('Protect', key) : key;
    writeFileSync(file, sealed, { flag: 'wx', mode: 0o600 });
  }
  const stored = readFileSync(file);
  const key = windows ? dpapi('Unprotect', stored) : stored;
  if (key.length !== 32) throw Error('网关加密文件无效');
  return key;
}

function inviteDigest(code: string) {
  const salt = randomBytes(16);
  return encode(salt) + '.' + encode(scryptSync(code, salt, 32));
}

export class Settings {
  #key: Buffer;
  #upstream = '';
  #thresholdCents = defaultThresholdCents;
  #sessionSeed = randomBytes(32);
  constructor(
    private db: Store,
    c: Config,
  ) {
    this.#key = storageKey(c.db);
    db.db.exec(
      'CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY CHECK(id=1),upstream TEXT,invite TEXT,invite_box TEXT,version INTEGER NOT NULL DEFAULT 0)',
    );
    const columns = db.all('PRAGMA table_info(settings)').map((col) => col.name);
    if (!columns.includes('invite_box')) db.db.exec('ALTER TABLE settings ADD COLUMN invite_box TEXT');
    if (!columns.includes('spend_threshold_cents'))
      db.db.exec(
        `ALTER TABLE settings ADD COLUMN spend_threshold_cents INTEGER NOT NULL DEFAULT ${defaultThresholdCents}`,
      );
    const saved = db.one('SELECT upstream,spend_threshold_cents FROM settings WHERE id=1');
    if (saved) this.#thresholdCents = saved.spend_threshold_cents;
    // Import only once. Existing settings always take precedence over legacy env values.
    if (!saved) {
      const key = c.upstream?.trim() || '';
      const invite = c.inviteCode?.trim();
      const digest = invite ? inviteDigest(invite) : null;
      db.run(
        'INSERT INTO settings(id,upstream,invite,invite_box) VALUES(1,?,?,?)',
        key ? this.seal(key) : null,
        digest,
        invite ? this.seal(digest + ':' + invite) : null,
      );
      this.#upstream = key;
    } else if (saved.upstream) {
      this.#upstream = this.unseal(saved.upstream);
      if (!this.#upstream) console.warn('上游 Key 无法解密，请在管理后台重新设置');
    }
  }
  private seal(value: string) {
    const nonce = randomBytes(nacl.secretbox.nonceLength);
    return encode(Buffer.concat([nonce, nacl.secretbox(Buffer.from(value), nonce, this.#key)]));
  }
  private unseal(sealed: string) {
    const blob = decode(sealed);
    const n = nacl.secretbox.nonceLength;
    const value = blob.length > n && nacl.secretbox.open(blob.subarray(n), blob.subarray(0, n), this.#key);
    return value ? Buffer.from(value).toString() : '';
  }
  // Bind the display copy to the active digest, even after a rollback to a hash-only build.
  private inviteValue(row: Row) {
    if (!row.invite || !row.invite_box) return '';
    const value = this.unseal(row.invite_box);
    const prefix = row.invite + ':';
    return value.startsWith(prefix) ? value.slice(prefix.length) : '';
  }
  get upstream() {
    return this.#upstream;
  }
  get spendThresholdAmount() {
    return this.#thresholdCents * cent;
  }
  private sessionKey(sid: string) {
    return createHmac('sha256', this.#sessionSeed).update(sid).digest();
  }
  publicKey(sid: string) {
    return encode(nacl.box.keyPair.fromSecretKey(this.sessionKey(sid)).publicKey);
  }
  status() {
    const r = this.db.one('SELECT version,invite,invite_box FROM settings WHERE id=1')!;
    return {
      version: r.version,
      spendThreshold: this.#thresholdCents / 100,
      upstreamConfigured: !!this.#upstream,
      inviteConfigured: !!r.invite,
      inviteReadable: !!this.inviteValue(r),
    };
  }
  // Encrypted form submissions. Bind a packet to its purpose and reject stale settings.
  open(packet: Row, purpose: 'invite' | 'setup' | 'settings' | 'reveal' | 'revealKey', sid: string): Row {
    let payload;
    try {
      const bytes = nacl.box.open(
        decode(packet.box),
        decode(packet.nonce),
        decode(packet.sender),
        this.sessionKey(sid),
      );
      if (bytes) payload = JSON.parse(Buffer.from(bytes).toString());
    } catch {}
    if (!payload || payload.purpose !== purpose) fail(400, '提交无效，请刷新后重试');
    return payload;
  }
  private encryptedValue(value: string, packet: Row, sid: string) {
    const nonce = randomBytes(nacl.box.nonceLength);
    const message = Buffer.from(JSON.stringify({ value }));
    const box = nacl.box(message, nonce, decode(packet.sender), this.sessionKey(sid));
    return { nonce: encode(nonce), box: encode(box) };
  }
  sealPersonalKey(owner: number, secret: string) {
    return this.seal(`personal:${owner}:${secret}`);
  }
  revealPersonalKey(actor: number, id: number, packet: Row, sid: string) {
    if (this.open(packet, 'revealKey', sid).id !== id) fail(400, '密钥编号不匹配');
    const row = this.db.one(
      "SELECT digest,secret_box FROM keys WHERE id=? AND user_id=? AND state IN ('active','paused')",
      id,
      actor,
    );
    if (!row) fail(404, '密钥不存在或不可查看');
    if (!row.secret_box) fail(409, '旧版密钥尚未保存加密副本。请用原密钥成功连接一次，再重新查看。');
    const value = this.unseal(row.secret_box);
    const prefix = `personal:${actor}:`;
    const secret = value.slice(prefix.length);
    if (!value.startsWith(prefix) || hash(secret) !== row.digest)
      fail(409, '无法读取密钥，请联系管理员检查网关加密文件。');
    const response = this.encryptedValue(secret, packet, sid);
    this.db.audit(actor, 'key:reveal', id);
    return response;
  }
  reveal(actor: number, packet: Row, sid: string) {
    const { field, version } = this.open(packet, 'reveal', sid);
    if (field !== 'upstreamKey' && field !== 'inviteCode') fail(400, '请选择有效的设置项');
    const row = this.db.one('SELECT version,invite,invite_box FROM settings WHERE id=1')!;
    if (version !== row.version) fail(409, '设置已更新，请刷新后重试');
    const value = field === 'upstreamKey' ? this.#upstream : this.inviteValue(row);
    if (!value) fail(409, '当前值无法显示，请重新保存');
    const response = this.encryptedValue(value, packet, sid);
    this.db.audit(actor, 'settings:reveal:' + field, 1);
    return response;
  }
  canSetup(id: number) {
    return (
      !this.status().inviteConfigured &&
      !!this.db.one(
        'SELECT id FROM users WHERE id=? AND oid=? AND enabled=1 AND admin=1',
        id,
        this.db.initialAdmin,
      )
    );
  }
  verify(code: unknown) {
    const row = this.db.one('SELECT invite,invite_box FROM settings WHERE id=1')!;
    const digest = row.invite;
    if (!digest) fail(403, '请等待管理员设置邀请码');
    const [salt, expected] = digest.split('.');
    if (
      typeof code !== 'string' ||
      code.length > 128 ||
      !timingSafeEqual(scryptSync(code.trim(), decode(salt), 32), decode(expected))
    )
      fail(403, '邀请码不正确，请重新输入');
    // Legacy databases have only a digest. Migrate only after successful verification.
    if (!this.inviteValue(row))
      this.db.run(
        'UPDATE settings SET invite_box=? WHERE id=1 AND invite=?',
        this.seal(digest + ':' + code.trim()),
        digest,
      );
  }
  prepare(data: Row) {
    const { version, upstreamKey, inviteCode, spendThreshold } = data;
    if (version !== this.status().version) fail(409, '设置已更新，请刷新后重试');
    if (upstreamKey === undefined && inviteCode === undefined && spendThreshold === undefined)
      fail(400, '请输入要更新的内容');
    let thresholdCents: number | undefined;
    if (spendThreshold !== undefined) {
      if (typeof spendThreshold !== 'number') fail(400, '请输入有效的每日提醒金额');
      thresholdCents = Math.round(spendThreshold * 100);
      if (
        thresholdCents <= 0 ||
        !Number.isSafeInteger(thresholdCents * cent) ||
        thresholdCents / 100 !== spendThreshold
      )
        fail(400, '请输入 0.01 至 900719.92 美元之间的金额，最多保留两位小数');
    }
    if (
      upstreamKey !== undefined &&
      (typeof upstreamKey !== 'string' ||
        !/^[\x21-\x7e]{1,4096}$/.test(upstreamKey.trim()) ||
        upstreamKey.trim().startsWith('q3-'))
    )
      fail(400, '请输入有效的上游 Key');
    if (
      inviteCode !== undefined &&
      (typeof inviteCode !== 'string' ||
        !inviteCode.trim() ||
        inviteCode.length > 128 ||
        /[\x00-\x1f\x7f]/.test(inviteCode))
    )
      fail(400, '请输入有效的邀请码');
    return {
      version,
      thresholdCents,
      upstreamKey: upstreamKey?.trim() as string | undefined,
      inviteCode: inviteCode?.trim() as string | undefined,
    };
  }
  save(actor: number, change: ReturnType<Settings['prepare']>, setup = false) {
    const { version, upstreamKey, inviteCode, thresholdCents } = change;
    const sealed = upstreamKey ? this.seal(upstreamKey) : null;
    const digest = inviteCode ? inviteDigest(inviteCode) : null;
    this.db.transaction(() => {
      if (setup && (!this.canSetup(actor) || !digest || sealed || thresholdCents !== undefined))
        fail(403, '不允许初始化邀请码');
      const result = this.db.run(
        `UPDATE settings SET upstream=coalesce(?,upstream), invite=coalesce(?,invite),
         invite_box=coalesce(?,invite_box), spend_threshold_cents=coalesce(?,spend_threshold_cents),
         version=version+1 WHERE id=1 AND version=?`,
        sealed,
        digest,
        inviteCode ? this.seal(digest + ':' + inviteCode) : null,
        thresholdCents ?? null,
        version,
      );
      if (!result.changes) fail(409, '设置已更新，请刷新后重试');
      if (sealed) this.db.audit(actor, 'settings:upstream', 1);
      if (digest) this.db.audit(actor, 'settings:invite', 1);
      if (thresholdCents !== undefined) this.db.audit(actor, 'settings:spendThreshold', 1);
      if (setup)
        this.db.run('INSERT OR IGNORE INTO activations(user_id,verified_at) VALUES(?,?)', actor, Date.now());
    });
    if (upstreamKey) this.#upstream = upstreamKey;
    if (thresholdCents !== undefined) this.#thresholdCents = thresholdCents;
  }
}
