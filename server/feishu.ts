import type { Config } from './config.js';
import { day, fail, token, type Row, type Store } from './store.js';
const accounts = 'https://accounts.feishu.cn';
const spendReminders = [
  '小薯用肉垫轻轻拍了拍你 🐾\n今天的 Claude 用量有点多啦，记得瞄一眼「使用明细」喵～',
  '小薯叼来一张小纸条 🐟\n今天 Claude 用得有点多，瞧瞧有没有任务还在偷偷加餐喵？',
  '喵呜～今天 Claude 用得有点多啦 🐈\n跟小薯一起伸个懒腰，让 Claude 也打个盹吧～',
];

type Pending = {
  device: string;
  expires: number;
  interval: number;
  next: number;
  busy: boolean;
  access?: string;
};
export class Feishu {
  private pending = new Map<string, Pending>();
  constructor(
    private c: Config,
    private db: Store,
    private http: typeof fetch,
  ) {}
  private async call(url: string, headers: Record<string, string>, form?: Record<string, string>) {
    try {
      const res = await this.http(url, {
        method: form ? 'POST' : 'GET',
        redirect: 'error',
        headers,
        body: form ? new URLSearchParams(form) : undefined,
        signal: AbortSignal.timeout(10000),
      });
      if (res.status >= 500 || res.status === 429) throw Error();
      return (await res.json()) as Row;
    } catch {
      fail(502, '暂时无法连接飞书，请重试');
    }
  }
  clean() {
    for (const [id, p] of this.pending) if (p.expires < Date.now()) this.pending.delete(id);
  }
  async sendSpendReminder(
    chatId: string,
    oid: string,
    date: string,
    uuid: string,
    sequence: number,
    canSend: () => boolean,
  ) {
    if (!/^ou_[\w-]+$/.test(oid)) throw Error('无效的飞书用户 ID');
    const auth = await this.call(
      accounts + '/oauth/v3/token',
      {},
      {
        grant_type: 'client_credentials',
        client_id: this.c.appId,
        client_secret: this.c.appSecret,
        scope: 'im:message:send_as_bot',
      },
    );
    if (!auth.access_token || auth.code) throw Error('无法获取飞书机器人凭证');
    if (date !== day()) throw Error('提醒已跨日');
    if (!canSend()) return false;
    const reminder = spendReminders[(sequence - 1) % spendReminders.length];
    const text = `<at user_id="${oid}"></at> ${reminder}`;
    const res = await this.http('https://open.feishu.cn/open-apis/im/v1/messages?receive_id_type=chat_id', {
      method: 'POST',
      redirect: 'error',
      headers: { Authorization: 'Bearer ' + auth.access_token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ receive_id: chatId, msg_type: 'text', content: JSON.stringify({ text }), uuid }),
      signal: AbortSignal.timeout(10000),
    });
    const result = (await res.json()) as Row;
    if (!res.ok || result.code !== 0) throw Object.assign(Error('飞书发送失败'), { code: result.code });
    return true;
  }
  async start(old: string) {
    this.clean();
    this.pending.delete(old);
    if (this.pending.size >= 300) fail(429, '登录请求过多，请稍后重试');
    const auth = Buffer.from(this.c.appId + ':' + this.c.appSecret).toString('base64');
    const res = await this.call(
      accounts + '/oauth/v1/device_authorization',
      { Authorization: 'Basic ' + auth },
      { client_id: this.c.appId },
    );
    const url = res.verification_uri_complete;
    if (
      !res.device_code ||
      !res.user_code ||
      typeof url !== 'string' ||
      !url.startsWith(accounts + '/oauth/v1/device/verify?') ||
      !url.includes(res.user_code)
    )
      fail(502, '飞书未提供有效的授权链接，请检查应用配置');
    const id = token(),
      interval = Math.max(1, Number(res.interval) || 5),
      life = Math.min(600, Number(res.expires_in) || 240);
    this.pending.set(id, {
      device: res.device_code,
      interval,
      expires: Date.now() + life * 1000,
      next: Date.now() + interval * 1000,
      busy: false,
    });
    return { id, url, code: res.user_code, interval, life };
  }
  async poll(id: string) {
    const p = this.pending.get(id);
    if (!p || p.expires <= Date.now()) {
      this.pending.delete(id);
      fail(410, '授权已过期，请重新登录');
    }
    if (p.busy || Date.now() < p.next) return { interval: p.interval };
    p.busy = true;
    try {
      if (!p.access) {
        const res = await this.call(
          accounts + '/oauth/v3/token',
          {},
          {
            client_id: this.c.appId,
            client_secret: this.c.appSecret,
            device_code: p.device,
            grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
          },
        );
        if (res.error === 'slow_down') p.interval += 5;
        if (res.error === 'authorization_pending' || res.error === 'slow_down')
          return { interval: p.interval };
        if (!res.access_token) {
          this.pending.delete(id);
          fail(403, res.error === 'access_denied' ? '已取消飞书授权' : '飞书授权失败或已过期，请重新登录');
        }
        p.access = res.access_token;
      }
      const info = await this.call('https://open.feishu.cn/open-apis/authen/v1/user_info', {
        Authorization: 'Bearer ' + p.access,
      });
      if (!this.pending.delete(id) || p.expires < Date.now()) fail(410, '授权已过期，请重新登录');
      if (info.code || !info.data?.open_id) fail(403, '无法读取飞书身份，请确认应用可用范围');
      return { session: this.db.login(info.data) };
    } finally {
      p.busy = false;
      p.next = Date.now() + p.interval * 1000;
    }
  }
}
