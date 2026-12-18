import { useState } from 'react';
import { Check, Eye, EyeOff, KeyRound, LoaderCircle, Ticket } from 'lucide-react';
import { api, type Data } from './api';
import { encrypt } from './secure';

type Field = 'upstreamKey' | 'inviteCode';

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
      />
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
          <button
            className="icon"
            type="button"
            disabled={disabled || !text}
            aria-label={(show ? '隐藏' : '显示') + label}
            onClick={() => reveal(!show)}
          >
            {show ? <EyeOff size={17} /> : <Eye size={17} />}
          </button>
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
