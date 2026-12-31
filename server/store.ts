import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { createHash, randomBytes } from 'node:crypto';
import { Settings } from './settings.js';
import { SCALE } from './billing.js';
import type { Config } from './config.js';
export const token = () => randomBytes(32).toString('base64url');
export const hash = (s: string) => createHash('sha256').update(s).digest('hex');
export function fail(statusCode: number, message: string): never {
  throw Object.assign(Error(message), { statusCode, public: true });
}
export const day = (ms = Date.now()) => new Date(ms + 28800000).toISOString().slice(0, 10);
function calendar(now = Date.now()) {
  const today = day(now);
  const daysSinceMonday = (new Date(today).getUTCDay() + 6) % 7;
  return {
    today,
    week: day(now - daysSinceMonday * 86400000),
    month: today.slice(0, 7) + '-01',
  };
}
export type Row = Record<string, any>;
export type Viewer = { id: number; name: string; avatar: string; admin: number; verified: number };
// Both callers bound the input rows at the next Beijing midnight.
const periodCosts = `coalesce(sum(amount) FILTER (WHERE at>=?),0)*1.0/${SCALE} today,
 coalesce(sum(amount) FILTER (WHERE at>=?),0)*1.0/${SCALE} week,
 coalesce(sum(amount) FILTER (WHERE at>=?),0)*1.0/${SCALE} month`;
const stats = `count(*) requests,coalesce(sum(input),0) input,coalesce(sum(output),0) output,coalesce(sum(read),0) read,
 coalesce(sum(write5),0) write5,coalesce(sum(write1),0) write1,
 coalesce(sum(input+output+read+write5+write1),0) tokens,coalesce(sum(amount),0)*1.0/${SCALE} cost,
 count(distinct user_id) active,count(reason) incomplete, count(*) filter(where status='完成') success`;
export class Store {
  db: DatabaseSync;
  readonly settings: Settings;
  get initialAdmin() {
    return this.c.admin;
  }
  constructor(private c: Config) {
    this.db = new DatabaseSync(c.db);
    this.db.exec(`pragma journal_mode=WAL; pragma foreign_keys=ON; pragma busy_timeout=5000;
   CREATE TABLE IF NOT EXISTS binding(app TEXT,tenant TEXT,PRIMARY KEY(app,tenant));
   CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY,oid TEXT UNIQUE,name TEXT,avatar TEXT,admin INTEGER DEFAULT 0,enabled INTEGER DEFAULT 1,created INTEGER,login INTEGER);
   CREATE TABLE IF NOT EXISTS activations(user_id INTEGER PRIMARY KEY REFERENCES users(id),verified_at INTEGER NOT NULL);
   CREATE TABLE IF NOT EXISTS sessions(digest TEXT PRIMARY KEY,user_id INTEGER REFERENCES users,expires INTEGER);
   CREATE TABLE IF NOT EXISTS keys(id INTEGER PRIMARY KEY,user_id INTEGER REFERENCES users,name TEXT,hint TEXT,digest TEXT UNIQUE,state TEXT,created INTEGER,used INTEGER);
   CREATE TABLE IF NOT EXISTS requests(id INTEGER PRIMARY KEY,user_id INTEGER REFERENCES users,key_id INTEGER REFERENCES keys,at INTEGER,requested TEXT,model TEXT,
     http INTEGER,status TEXT,ms INTEGER,input INTEGER DEFAULT 0,output INTEGER DEFAULT 0,read INTEGER DEFAULT 0,write5 INTEGER DEFAULT 0,write1 INTEGER DEFAULT 0,
     searches INTEGER DEFAULT 0,amount INTEGER,price TEXT,reason TEXT);
   CREATE INDEX IF NOT EXISTS user_time ON requests(user_id,at);
   CREATE INDEX IF NOT EXISTS key_time ON requests(key_id,at);
   CREATE INDEX IF NOT EXISTS time ON requests(at);
   CREATE INDEX IF NOT EXISTS processing ON requests(status) WHERE status='处理中';
   CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY,at INTEGER,actor INTEGER,action TEXT,target INTEGER);
  `);
    if (!this.all('PRAGMA table_info(keys)').some((col) => col.name === 'secret_box'))
      this.db.exec('ALTER TABLE keys ADD COLUMN secret_box TEXT');
    const prev = this.one('SELECT * FROM binding');
    if (!prev) this.run('INSERT INTO binding VALUES(?,?)', c.appId, c.tenant);
    else if (prev.app !== c.appId || prev.tenant !== c.tenant)
      throw Error('数据库绑定的飞书应用或企业与配置不一致');
    this.settings = new Settings(this, c);
    // Only legacy sessions have an expiry. Never revive an expired login.
    this.run('DELETE FROM sessions WHERE expires<=?', Date.now());
  }
  recover() {
    this.run("UPDATE requests SET status='服务中断',reason='用量不完整' WHERE status='处理中'");
  }
  run(sql: string, ...args: SQLInputValue[]) {
    return this.db.prepare(sql).run(...args);
  }
  one(sql: string, ...args: SQLInputValue[]) {
    return this.db.prepare(sql).get(...args) as Row | undefined;
  }
  all(sql: string, ...args: SQLInputValue[]) {
    return this.db.prepare(sql).all(...args) as Row[];
  }
  transaction<T>(fn: () => T) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const value = fn();
      this.db.exec('COMMIT');
      return value;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
  audit(actor: number, action: string, target: number) {
    this.run('INSERT INTO audit(at,actor,action,target) VALUES(?,?,?,?)', Date.now(), actor, action, target);
  }
  login(info: Row) {
    if (!info.open_id || info.tenant_key !== this.c.tenant) fail(403, '仅限本企业成员登录');
    const now = Date.now(),
      nonce = token();
    const avatar =
      typeof info.avatar_url === 'string' &&
      /^https:\/\/([\w-]+\.)+(feishu\.cn|larksuitecdn\.com|feishucdn\.com|byteimg\.com)\//i.test(
        info.avatar_url,
      )
        ? info.avatar_url
        : '';
    this.run(
      `INSERT INTO users(oid,name,avatar,admin,created,login) VALUES(?,?,?,?,?,?)
   ON CONFLICT(oid) DO UPDATE SET name=excluded.name,avatar=excluded.avatar,login=excluded.login WHERE users.enabled=1`,
      info.open_id,
      String(info.name || '飞书用户').slice(0, 90),
      avatar,
      Number(info.open_id === this.c.admin),
      now,
      now,
    );
    const user = this.one('SELECT id,enabled FROM users WHERE oid=?', info.open_id)!;
    if (!user.enabled) fail(403, '账号已停用，请联系管理员');
    this.run('INSERT INTO sessions(digest,user_id) VALUES(?,?)', hash(nonce), user.id);
    return nonce;
  }
  session(s: string): Viewer | undefined {
    if (!s) return;
    const digest = hash(s);
    const row = this.one(
      `SELECT u.id,name,avatar,admin,a.verified_at IS NOT NULL AS verified,s.expires FROM sessions s
       JOIN users u ON s.user_id=u.id LEFT JOIN activations a ON a.user_id=u.id
       WHERE s.digest=? AND (s.expires IS NULL OR s.expires>?) AND u.enabled=1`,
      digest,
      Date.now(),
    );
    if (!row) return;
    const { expires, ...viewer } = row;
    if (expires !== null) this.run('UPDATE sessions SET expires=NULL WHERE digest=?', digest);
    return viewer as Viewer;
  }
  activate(id: number, code: unknown) {
    this.settings.verify(code);
    this.run('INSERT OR IGNORE INTO activations(user_id,verified_at) VALUES(?,?)', id, Date.now());
  }
  changeUser(actor: number, id: number, body: Row) {
    const field = typeof body.admin === 'boolean' ? 'admin' : 'enabled';
    if (typeof body[field] !== 'boolean') fail(400, '请选择操作');
    const value = Number(body[field]);
    this.transaction(() => {
      const u = this.one('SELECT * FROM users WHERE id=?', id);
      if (!u) fail(404, '用户不存在');
      if (
        u.admin &&
        u.enabled &&
        !value &&
        !this.one(
          'SELECT id FROM users u JOIN activations a ON a.user_id=u.id WHERE enabled=1 AND admin=1 AND id<>?',
          id,
        )
      )
        fail(409, '必须保留至少一名已启用的管理员');
      this.run('UPDATE users SET ' + field + '=? WHERE id=?', value, id);
      if (field === 'enabled' && !value) this.run('DELETE FROM sessions WHERE user_id=?', id);
      this.audit(actor, field + '=' + value, id);
    });
  }
  createKey(actor: number, name: string) {
    const secret = 'q3-' + token();
    const hint = secret.slice(0, 8) + '…' + secret.slice(-4);
    const id = Number(
      this.run(
        "INSERT INTO keys(user_id,name,hint,digest,secret_box,state,created) VALUES(?,?,?,?,?,'active',?)",
        actor,
        name,
        hint,
        hash(secret),
        this.settings.sealPersonalKey(actor, secret),
        Date.now(),
      ).lastInsertRowid,
    );
    this.audit(actor, 'key:create', id);
    return { id, secret };
  }
  changeKey(actor: Viewer, id: number, body: Row) {
    const key = this.one('SELECT * FROM keys WHERE id=?', id);
    if (!key || (!actor.admin && key.user_id !== actor.id)) fail(404, '密钥不存在');
    if (key.state === 'revoked') fail(409, '已撤销的密钥不能恢复');
    if (body.name !== undefined) {
      this.run('UPDATE keys SET name=? WHERE id=?', keyName(body.name), id);
      this.audit(actor.id, 'key:rename', id);
      return;
    }
    if (!['active', 'paused', 'revoked'].includes(body.state)) fail(400, '无效状态');
    if (key.state === 'blocked' && !actor.admin && body.state !== 'revoked') fail(403, '管理员已停用此密钥');
    const state = body.state === 'paused' && actor.admin && actor.id !== key.user_id ? 'blocked' : body.state;
    if (state === 'revoked')
      this.run("UPDATE keys SET state='revoked',digest=NULL,secret_box=NULL WHERE id=?", id);
    else this.run('UPDATE keys SET state=? WHERE id=?', state, id);
    this.audit(actor.id, 'key:' + state, id);
  }
  authorize(secret: string) {
    if (!/^q3-[\w-]{43}$/.test(secret)) return;
    const digest = hash(secret);
    const key = this.one(
      "SELECT k.id,k.user_id,k.secret_box IS NULL AS legacy FROM keys k JOIN users u ON k.user_id=u.id JOIN activations a ON a.user_id=u.id WHERE k.digest=? AND k.state='active' AND u.enabled=1",
      digest,
    );
    if (!key) return;
    // Older keys have only a digest. Backfill only after successful authentication.
    if (key.legacy)
      this.run(
        'UPDATE keys SET secret_box=? WHERE id=? AND digest=? AND secret_box IS NULL',
        this.settings.sealPersonalKey(key.user_id, secret),
        key.id,
        digest,
      );
    return { id: key.id, user_id: key.user_id };
  }
  begin(key: Row, model: string, now: number) {
    return this.transaction(() => {
      this.run('UPDATE keys SET used=? WHERE id=?', now, key.id);
      return Number(
        this.run(
          "INSERT INTO requests(user_id,key_id,at,requested,status) VALUES(?,?,?,?,'处理中')",
          key.user_id,
          key.id,
          now,
          model,
        ).lastInsertRowid,
      );
    });
  }
  finish(id: number, model: string, status: string, code: number, ms: number, b: Row) {
    this.run(
      `UPDATE requests SET model=?,status=?,http=?,ms=?,input=?,output=?,read=?,write5=?,write1=?,searches=?,amount=?,price=?,reason=? WHERE id=? AND status='处理中'`,
      model,
      status,
      code,
      ms,
      b.input,
      b.output,
      b.read,
      b.write5,
      b.write1,
      b.searches,
      b.amount,
      b.price,
      b.reason,
      id,
    );
  }
  keys(uid?: number) {
    const filter = uid ? ' WHERE user_id=?' : '';
    return this.all(
      `SELECT k.id,k.name,k.user_id,k.hint,k.state,k.created,k.used,u.name owner,r.requests,r.cost,r.tokens FROM keys k JOIN users u ON u.id=k.user_id
    LEFT JOIN (SELECT key_id,${stats} FROM requests${filter} GROUP BY key_id) r ON r.key_id=k.id ${uid ? 'WHERE k.user_id=?' : ''} ORDER BY k.id DESC`,
      ...(uid ? [uid, uid] : []),
    );
  }
  users() {
    const starts = calendar();
    const today = midnight(starts.today);
    return this.all(
      `SELECT u.id,u.name,u.avatar,u.admin,u.enabled,u.login,u.created,a.verified_at,k.total,r.requests,r.tokens,r.last,
        coalesce(r.today,0) todayCost,coalesce(r.week,0) weekCost,coalesce(r.month,0) monthCost,coalesce(r.cost,0) cost
       FROM users u
       LEFT JOIN activations a ON a.user_id=u.id
       LEFT JOIN (SELECT user_id,count(*) total FROM keys WHERE state!='revoked' GROUP BY user_id) k ON k.user_id=u.id
       LEFT JOIN (SELECT user_id,max(at) last,count(*) requests,
         sum(input+output+read+write5+write1) tokens,sum(amount)*1.0/${SCALE} cost,${periodCosts}
         FROM requests WHERE at<? GROUP BY user_id) r ON r.user_id=u.id
       ORDER BY coalesce(r.last,u.login) DESC`,
      today,
      midnight(starts.week),
      midnight(starts.month),
      today + 86400000,
    );
  }
  overview(uid: number | undefined, period: number) {
    const now = Date.now(),
      { today, week, month } = calendar(now),
      from = day(now - (period - 1) * 86400000);
    const owner = uid ? ' AND user_id=' + uid : '';
    const totals = (start: string) =>
      this.one('SELECT ' + stats + ' FROM requests WHERE at>=?' + owner, midnight(start));
    const daily = this.all(
      `SELECT date(at/1000,'unixepoch','+8 hours') day,${stats} FROM requests WHERE at>=?${owner} GROUP BY day ORDER BY day`,
      midnight(from),
    );
    const models = this.all(
      `SELECT coalesce(nullif(model,''),requested) title,${stats} FROM requests WHERE at>=?${owner} GROUP BY title ORDER BY tokens DESC`,
      midnight(from),
    );
    return {
      today: totals(today),
      week: totals(week),
      month: totals(month),
      all: totals('1970-01-02'),
      period: totals(from),
      models,
      daily,
      users: uid ? undefined : this.one('SELECT count(*) n FROM users')!.n,
      keys: this.one("SELECT count(*) n FROM keys WHERE state='active'" + owner)!.n,
    };
  }
  report(uid: number | undefined, q: Row, csv: boolean) {
    const filter = ['1=1'],
      args: SQLInputValue[] = [];
    function where(s: string, v: SQLInputValue) {
      filter.push(s);
      args.push(v);
    }
    if (uid) where('r.user_id=?', uid);
    else if (q.user) where('r.user_id=?', identifier(q.user));
    if (q.key) where('r.key_id=?', identifier(q.key));
    if (q.status) where('r.status=?', q.status);
    if (q.model) {
      where('(r.requested=? OR r.model=?)', q.model);
      args.push(q.model);
    }
    const group: Record<string, string> = {
      model: "coalesce(nullif(r.model,''),r.requested)",
      user: 'r.user_id',
      key: 'r.key_id',
      day: "date(r.at/1000,'unixepoch','+8 hours')",
    };
    const groupBy = Object.hasOwn(group, q.group) ? group[q.group] : '';
    const title =
      q.group === 'user'
        ? "u.name || ' #' || u.id"
        : q.group === 'key'
          ? "k.name || ' · ' || k.hint"
          : groupBy;
    const source = () =>
      ` FROM requests r JOIN users u ON r.user_id=u.id JOIN keys k ON r.key_id=k.id WHERE ${filter.join(' AND ')}`;
    // Calendar totals share the report's non-date filters, independent of the selected date range.
    let periods;
    if (groupBy && !uid) {
      const starts = calendar();
      const today = midnight(starts.today),
        week = midnight(starts.week),
        month = midnight(starts.month);
      const tomorrow = today + 86400000;
      if (!csv) {
        const costs = this.one(
          `SELECT ${periodCosts} ${source()} AND r.at>=? AND r.at<?`,
          today,
          week,
          month,
          ...args,
          Math.min(week, month),
          tomorrow,
        );
        periods = { starts, costs };
      }
      const period: unknown = q.period;
      if (period === 'today' || period === 'week' || period === 'month') {
        where('r.at>=?', midnight(starts[period]));
        where('r.at<?', tomorrow);
      }
    }
    if (q.from) where('r.at>=?', midnight(q.from));
    if (q.to) where('r.at<?', midnight(q.to) + 86400000);
    const sql = source();
    const joinedStats = stats.replace('distinct user_id', 'distinct r.user_id');
    const select = groupBy
      ? `SELECT ${title} title,${joinedStats}${sql} GROUP BY ${groupBy}`
      : `SELECT r.id,r.at,u.name owner,k.hint,k.name keyName,r.requested,r.model,r.input,r.output,r.write5,r.write1,r.read,r.searches,r.amount*1.0/${SCALE} cost,r.price,r.http,r.status,r.reason,r.ms,
   (r.input+r.output+r.read+r.write1+r.write5) tokens${sql}`;
    const sort = ['cost', 'tokens', ...(groupBy ? ['title', 'requests'] : ['at', 'ms'])].includes(q.sort)
      ? q.sort
      : groupBy
        ? 'cost'
        : 'at';
    const order =
      ' ORDER BY ' + sort + (q.asc === '1' ? ' ASC' : ' DESC') + (groupBy ? ',title' : ',r.id DESC');
    if (csv) return this.db.prepare(select + order).iterate(...args);
    const summary = this.one('SELECT ' + joinedStats + sql, ...args);
    const page = identifier(q.page || '1');
    const total = groupBy
      ? this.one('SELECT count(*) n FROM (' + select + ')', ...args)!.n
      : summary!.requests;
    return {
      total,
      summary,
      periods,
      rows: this.all(select + order + ' LIMIT 25 OFFSET ?', ...args, (page - 1) * 25),
    };
  }
}
export function identifier(v: any) {
  if (!/^\d{1,9}$/.test(v) || Number(v) < 1) fail(400, '无效编号');
  return Number(v);
}
export function keyName(v: any) {
  if (typeof v !== 'string' || !v.trim() || v.trim().length > 48 || /[\x00-\x1f]/.test(v))
    fail(400, '请输入 1 到 48 个字符的名称');
  return v.trim();
}
export function midnight(s: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) fail(400, '日期格式错误');
  const n = Date.parse(s + 'T00:00:00+08:00');
  if (!Number.isFinite(n) || day(n) !== s) fail(400, '日期格式错误');
  return n;
}
