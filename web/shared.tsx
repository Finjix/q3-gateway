import { useEffect, useState, type ReactNode } from 'react';
import { Check, Copy, X, Terminal, CircleHelp, Monitor, Download, ShieldCheck } from 'lucide-react';
import { copy } from './api';

export function Brand({ dark = false }: { dark?: boolean }) {
  return (
    <img
      className="brand"
      alt="Century Games"
      src={
        dark
          ? new URL('./century-games.svg', import.meta.url).href
          : new URL('./century-games-black.png', import.meta.url).href
      }
    />
  );
}
export function CopyButton({
  value,
  label = '',
  name = '复制',
}: {
  value: string;
  label?: string;
  name?: string;
}) {
  const [state, set] = useState('');
  return (
    <button
      className="copy"
      title={name}
      aria-label={name}
      onClick={async () => {
        const ok = await copy(value);
        set(ok ? '已复制' : '请手动复制');
        setTimeout(() => set(''), 1800);
      }}
    >
      {state ? <Check size={15} /> : <Copy size={15} />}
      {state || label}
    </button>
  );
}
export function Modal({ title, children, close }: { title: string; children: ReactNode; close: () => void }) {
  useEffect(() => {
    const listener = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, [close]);
  return (
    <div
      className="overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div className="dialog" role="dialog" aria-modal="true" aria-label={title}>
        <div className="between">
          <h2>{title}</h2>
          <button className="icon" aria-label="关闭" onClick={close}>
            <X size={18} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
export function Snippets({ base, secret = '替换为你的 Q3 Key' }: { base: string; secret?: string }) {
  const [tab, set] = useState(0);
  const examples = [
    JSON.stringify({ env: { ANTHROPIC_BASE_URL: base, ANTHROPIC_AUTH_TOKEN: secret } }, null, 2),
    '$env:ANTHROPIC_BASE_URL = "' + base + '"\n$env:ANTHROPIC_AUTH_TOKEN = "' + secret + '"\nclaude',
    'export ANTHROPIC_BASE_URL="' + base + '"\nexport ANTHROPIC_AUTH_TOKEN="' + secret + '"\nclaude',
  ];
  return (
    <>
      <div className="tabs">
        {['settings.json', 'PowerShell', 'macOS / Linux'].map((v, i) => (
          <button key={i} className={tab === i ? 'selected' : ''} onClick={() => set(i)}>
            {v}
          </button>
        ))}
      </div>
      <div className="code">
        <CopyButton value={examples[tab]} />
        <pre>{examples[tab]}</pre>
      </div>
      <p className="note">
        {tab === 0 ? '合并到 ~/.claude/settings.json 后重启。' : '仅当前终端生效。'} 请勿提交密钥。
      </p>
    </>
  );
}
type Desktop = { fingerprint: string };
type Connection = {
  desktop?: Desktop;
  url: string;
  showDesktop: boolean;
  switchMode: (desktop: boolean) => void;
};
export function ClientAddress({ connection, children }: { connection: Connection; children?: ReactNode }) {
  const { desktop, url, showDesktop, switchMode } = connection;
  const selected = showDesktop && desktop;
  const client = selected ? 'Claude Desktop' : 'Claude Code';
  return (
    <div className="clientAddress">
      <div className="between wrap">
        {desktop ? (
          <div className="tabs clientMode" role="group" aria-label="选择客户端">
            <button aria-pressed={showDesktop} onClick={() => switchMode(true)}>
              <Monitor size={15} /> Claude Desktop
            </button>
            <button aria-pressed={!showDesktop} onClick={() => switchMode(false)}>
              <Terminal size={15} /> Claude Code
            </button>
          </div>
        ) : (
          <strong>Claude Code</strong>
        )}
        {children}
      </div>
      <div className="endpoint">
        <span>{selected ? 'Gateway base URL' : 'ANTHROPIC_BASE_URL'}</span>
        <code>{url}</code>
        <CopyButton key={client} value={url} label="复制" name={'复制 ' + client + ' 地址'} />
      </div>
    </div>
  );
}
function CertificateGuide({ desktop }: { desktop: Desktop }) {
  return (
    <>
      <h3>
        <ShieldCheck />
        安装证书 · 每台电脑一次
      </h3>
      <div className="caDownload">
        <a className="btn primary" download href="/api/desktop/windows.zip">
          <Download size={16} />
          Windows 安装包
        </a>
        <a className="btn primary" download href="/api/desktop/mac.zip">
          <Download size={16} />
          Mac 安装包
        </a>
        <details>
          <summary>手动下载与证书指纹</summary>
          <a download href="/api/desktop/ca.cer">
            下载根证书
          </a>
          <code>SHA-256　{desktop.fingerprint}</code>
        </details>
      </div>
      <p>
        <strong>Windows</strong>　右键压缩包，选「全部解压」。双击 <code>Install.cmd</code>，弹窗点「是」。
      </p>
      <p>
        <strong>Mac</strong>　双击压缩包解压。双击 <code>Install.command</code>，按提示输入管理员密码。
      </p>
      <p className="note">只安装来源可信的证书，整台电脑都会信任它。安装后完全退出并重开 Claude 或终端。</p>
    </>
  );
}
function DesktopGuide() {
  return (
    <>
      <h3>
        <Monitor />
        配置 Claude Desktop
      </h3>
      <p>在第三方推理设置中选择 Gateway。复制上方 HTTPS 地址，末尾不加 /v1。</p>
      <dl className="gatewayFields">
        <dt>Credential kind</dt>
        <dd>Static API key</dd>
        <dt>Gateway base URL</dt>
        <dd>上方 HTTPS 地址</dd>
        <dt>Gateway API key</dt>
        <dd>我的密钥中的 Q3 Key</dd>
        <dt>Gateway auth scheme</dt>
        <dd>Bearer</dd>
      </dl>
      <p className="note">点击 Test connection，验证成功后应用并重启。</p>
    </>
  );
}
export function Guide({ models = [], connection }: { models?: string[]; connection: Connection }) {
  const { desktop, url, showDesktop } = connection;
  return (
    <div className="guide">
      <ClientAddress connection={connection} />
      {desktop && <CertificateGuide desktop={desktop} />}
      {desktop && showDesktop ? (
        <DesktopGuide />
      ) : (
        <>
          <h3>
            <Terminal />
            配置 Claude Code
          </h3>
          <p>在「我的密钥」创建密钥，填入以下配置。</p>
          <Snippets base={url} />
          <h3>
            <CircleHelp />
            检查连接
          </h3>
          <p>
            在{' '}
            <a href="https://code.claude.com/docs/zh-CN/quickstart" target="_blank" rel="noreferrer">
              Claude Code
            </a>{' '}
            中用 <code>/status</code> 检查连接，<code>/model</code> 切换模型。
          </p>
          <p className="note">如提示证书不受信任，请核对并安装网关根证书，重新打开终端。</p>
        </>
      )}
      {models.length > 0 && (
        <details>
          <summary>可用模型 · {models.length}</summary>
          <div className="flex flex-wrap gap-2">
            {models.map((id) => (
              <span className="tag mono" key={id}>
                {id}
              </span>
            ))}
          </div>
        </details>
      )}
    </div>
  );
}
