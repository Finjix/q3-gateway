import { config } from './config.js';
import { buildApp } from './app.js';
import { existsSync, unlinkSync } from 'node:fs';
try {
  const c = config();
  const { app, db, upstream, listen } = buildApp(c);
  const { address, api, fingerprint } = await listen();
  db.recover();
  console.log(
    '\n  Q3 Gateway   |   Claude Desktop / Claude Code\n\n  网页入口           ' +
      address +
      '\n  API Base URL      ' +
      api +
      '\n  允许访问网段      ' +
      c.cidr +
      '\n  Ctrl+C 停止服务\n',
  );
  console.log('  客户端根证书      data/client/Q3-Gateway-CA.cer\n  SHA-256           ' + fingerprint + '\n');
  const stopFile = 'data/stop.request';
  if (existsSync(stopFile)) unlinkSync(stopFile);
  const shutdown = () => {
    clearInterval(timer);
    void app.close();
  };
  const timer = setInterval(() => {
    if (existsSync(stopFile)) {
      unlinkSync(stopFile);
      shutdown();
    }
  }, 500);
  timer.unref();
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, shutdown);
  await upstream.refresh();
  console.log(
    !db.settings.upstream
      ? '  请登录管理后台，在「网关设置」中配置上游 Key。'
      : upstream.info().online
        ? '  已同步 ' + upstream.info().models.length + ' 个模型'
        : '  上游同步失败，暂用本地列表。请检查网络与凭证。',
  );
} catch (e: any) {
  console.error('启动失败：', e.code === 'EADDRINUSE' ? '端口被占用，请检查是否已经启动网关。' : e.message);
  process.exit(1);
}
