import { useEffect, useState, type ReactNode } from 'react';
import { Check, Copy, X, Terminal, BookOpen, CircleHelp } from 'lucide-react';
import { base, copy } from './api';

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
export function CopyButton({ value, label = '' }: { value: string; label?: string }) {
  const [state, set] = useState('');
  return (
    <button
      className="copy"
      title="复制"
      aria-label={'复制' + label}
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
export function Snippets({ secret = '替换为你的 Q3 Key' }: { secret?: string }) {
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
export function Guide({ models = [] }: { models?: string[] }) {
  return (
    <div className="guide">
      <h3>
        <BookOpen />
        接入地址
      </h3>
      <div className="secret endpoint">
        <code>{base}</code>
        <CopyButton value={base} label="复制" />
      </div>
      <h3>
        <Terminal />
        配置 Claude Code
      </h3>
      <p>在「我的密钥」创建密钥，填入以下配置。</p>
      <Snippets />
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
      <p className="note">HTTP 明文传输，仅限可信内网。</p>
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
