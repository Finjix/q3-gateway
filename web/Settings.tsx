import { useEffect, useState, type ReactNode } from 'react';
import { Check, Eye, EyeOff, KeyRound, LoaderCircle, Ticket } from 'lucide-react';
import { api, type Data } from './api';
import { encrypt, revealRequest } from './secure';

type Field = 'upstreamKey' | 'inviteCode';

function CurrentValue({ field, label, settings }: { field: Field; label: string; settings: Data }) {
  const [visible, setVisible] = useState(false);
  const [current, setCurrent] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    if (!visible) return;
    let active = true;
    const hide = () => {
      setVisible(false);
      setCurrent('');
    };
    const timer = window.setTimeout(hide, 30000);
    document.addEventListener('visibilitychange', hide);
    async function load() {
      try {
        const request = revealRequest(settings.publicKey, settings.version, field);
        const response = await api('settings/reveal', request.packet);
        if (active) setCurrent(request.read(response));
      } catch (e: any) {
        if (active) {
          hide();
          setError(e.message || '读取失败，请重试');
        }
      }
    }
    void load();
    return () => {
      active = false;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', hide);
    };
  }, [visible, settings.publicKey, settings.version, field]);
  if (field === 'inviteCode' && !settings.inviteReadable)
    return <p className="note">当前邀请码仍有效。重新保存或下次验证成功后，刷新即可查看。</p>;
  const action = (visible ? '隐藏当前' : '查看当前') + label;
  return (
    <>
      <div className="currentValue">
        <span>当前值</span>
        <code>{current || '••••••••'}</code>
        <button
          type="button"
          className="icon"
          title={action}
          aria-label={action}
          onClick={() => {
            setError('');
            setCurrent('');
            setVisible(!visible);
          }}
        >
          {visible ? (
            current ? (
              <EyeOff size={17} />
            ) : (
              <LoaderCircle className="animate-spin" size={17} />
            )
          ) : (
            <Eye size={17} />
          )}
        </button>
      </div>
      {error && (
        <div role="alert" className="error">
          {error}
        </div>
      )}
    </>
  );
}

export default function Settings({ value, saved }: { value: Data; saved: (v: Data) => void }) {
  const [busy, setBusy] = useState<Field>();
  const [message, setMessage] = useState<{ field: Field; error?: string }>();
  function field(key: Field, label: string, configured: boolean, Icon: typeof KeyRound) {
    const upstream = key === 'upstreamKey';
    return (
      <Setting
        key={key}
        label={label}
        upstream={upstream}
        Icon={Icon}
        configured={configured}
        online={upstream && value.online}
        disabled={!!busy}
        pending={busy === key}
        result={message?.field === key ? message : undefined}
        reset={() => {
          if (message?.field === key) setMessage(undefined);
        }}
        submit={async (text) => {
          setBusy(key);
          setMessage(undefined);
          try {
            const input = encrypt(value.publicKey, 'settings', { version: value.version, [key]: text });
            const updated = await api('settings', input, 'PATCH');
            saved(updated);
            setMessage({ field: key });
            return true;
          } catch (e) {
            setMessage({ field: key, error: e instanceof Error ? e.message : '保存失败' });
            return false;
          } finally {
            setBusy(undefined);
          }
        }}
      >
        {configured && <CurrentValue key={value.version} field={key} label={label} settings={value} />}
      </Setting>
    );
  }
  return (
    <section className="panel settingsPanel">
      {field('upstreamKey', '上游网关 Key', value.upstreamConfigured, KeyRound)}
      {field('inviteCode', '邀请码', value.inviteConfigured, Ticket)}
    </section>
  );
}

function Setting({
  label,
  upstream,
  configured,
  online,
  disabled,
  pending,
  result,
  submit,
  reset,
  Icon,
  children,
}: {
  label: string;
  upstream: boolean;
  configured: boolean;
  online: boolean;
  disabled: boolean;
  pending: boolean;
  result?: { error?: string };
  submit: (text: string) => Promise<boolean>;
  reset: () => void;
  Icon: typeof KeyRound;
  children: ReactNode;
}) {
  const [text, set] = useState('');
  const [show, reveal] = useState(false);
  return (
    <form
      autoComplete="off"
      onSubmit={async (e) => {
        e.preventDefault();
        if (disabled || !text.trim()) return;
        reveal(false);
        if (await submit(text.trim())) set('');
      }}
    >
      <div className="between">
        <h2>
          <Icon size={18} />
          {label}
        </h2>
        <span className={'tag' + (configured ? ' active' : '')}>
          {configured ? (online ? '已连接' : '已配置') : '未配置'}
        </span>
      </div>
      {children}
      <div className="settingForm">
        <div className="settingInput">
          <input
            aria-label={label}
            autoComplete="new-password"
            autoCapitalize="none"
            spellCheck={false}
            type={show ? 'text' : 'password'}
            value={text}
            disabled={disabled}
            required
            maxLength={upstream ? 4096 : 128}
            placeholder={configured ? (upstream ? '输入新的上游 Key' : '输入新邀请码') : '输入' + label}
            onChange={(e) => {
              set(e.target.value);
              reset();
            }}
          />
          {text && (
            <button
              className="icon"
              type="button"
              disabled={disabled}
              aria-label={(show ? '隐藏新' : '显示新') + label}
              onClick={() => reveal(!show)}
            >
              {show ? <EyeOff size={17} /> : <Eye size={17} />}
            </button>
          )}
        </div>
        <button className="btn primary" disabled={!text.trim() || disabled} type="submit">
          {pending ? <LoaderCircle size={16} className="animate-spin" /> : null}
          {pending ? (upstream ? '验证中' : '保存中') : upstream ? '验证并保存' : '保存邀请码'}
        </button>
      </div>
      {result?.error ? (
        <div role="alert" className="error">
          {result.error}
        </div>
      ) : result ? (
        <p role="status" className="saved">
          <Check size={15} />
          {upstream ? '已验证并生效' : '邀请码已更新'}
        </p>
      ) : !upstream ? (
        <p className="note">已验证的账号无需重新填写。</p>
      ) : null}
    </form>
  );
}
