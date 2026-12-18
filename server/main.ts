import { config } from './config.js';
import { buildApp } from './app.js';
import { existsSync, unlinkSync } from 'node:fs';
try {
  const c = config();
  const { app, db, upstream } = buildApp(c);
  const address = await app.listen({ host: c.host, port: c.port });
  db.recover();
  console.log(
    '\n  Q3 Gateway   |   Claude Code\n\n  网页 / Base URL   ' +
      address +
      '\n  允许访问网段      ' +
      c.cidr +
      '\n  Ctrl+C 停止服务\n',
  );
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
