import { networkInterfaces } from 'node:os';
import { parseEnv } from 'node:util';
import { readFileSync, existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import ipaddr from 'ipaddr.js';
export type Config = {
  host: string;
  port: number;
  cidr: string;
  upstream?: string;
  appId: string;
  appSecret: string;
  spendChatId?: string;
  tenant: string;
  admin: string;
  inviteCode?: string;
  db: string;
  web: string;
};
export function allowed(cidr: string) {
  const networks = cidr.split(',').map((s) => ipaddr.IPv4.parseCIDR(s.trim()));
  return (ip: string) => {
    try {
      const v = ipaddr.process(ip);
      return v.kind() === 'ipv4' && networks.some((net) => (v as ipaddr.IPv4).match(net));
    } catch {
      return false;
    }
  };
}
export function config(): Config {
  const env = { ...(existsSync('.env') ? parseEnv(readFileSync('.env', 'utf8')) : {}), ...process.env };
  const get = (k: string) => {
    if (!env[k]?.trim()) throw Error('请在 .env 中填写 ' + k);
    return env[k]!.trim();
  };
  const port = Number(env.PORT || 11451);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('PORT 应在 1 至 65535 之间');
  const spendChatId = env.FEISHU_SPEND_CHAT_ID?.trim();
  if (spendChatId && !/^oc_[\w-]+$/.test(spendChatId))
    throw Error('FEISHU_SPEND_CHAT_ID 应为 oc_ 开头的飞书群 ID，留空可关闭用量提醒');
  const cidr = env.ALLOW_CIDR || '10.0.0.0/8';
  const match = allowed(cidr);
  const ips = Object.entries(networkInterfaces()).flatMap(([name, x]) =>
    (x ?? []).filter((a) => !a.internal && match(a.address)).map((a) => ({ name, address: a.address })),
  );
  const host = env.HOST?.trim() || (ips.find((x) => /以太网|Ethernet/i.test(x.name)) ?? ips[0])?.address;
  if (!host || !ips.some((a) => a.address === host))
    throw Error('找不到允许网段内的本机 IPv4，请检查 .env 的 HOST 和 ALLOW_CIDR');
  mkdirSync('data', { recursive: true });
  return {
    port,
    host,
    cidr,
    upstream: env.UPSTREAM_KEY?.trim(),
    appId: get('FEISHU_APP_ID'),
    appSecret: get('FEISHU_APP_SECRET'),
    spendChatId,
    tenant: get('FEISHU_TENANT'),
    admin: get('INITIAL_ADMIN_OPEN_ID'),
    inviteCode: env.INVITE_CODE?.trim(),
    db: resolve('data/gateway.sqlite'),
    web: resolve('dist/web'),
  };
}
