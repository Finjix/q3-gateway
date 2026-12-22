import { useState, useEffect, useRef, lazy, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { ArrowRight, LoaderCircle, ArrowUpRight } from 'lucide-react';
import { Brand } from './shared';
import { api, type Data } from './api';
import { Landscape } from './art';
import { encrypt } from './secure';
import './style.css';
const Dashboard = lazy(() => import('./Dashboard'));
function Invitation({ invite, reload }: { invite: Data; reload: () => void }) {
  const { name, setup, publicKey } = invite;
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(logout = false) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      if (logout) await api('logout', {});
      else {
        const action = setup ? 'setup' : 'invite';
        await api('auth/' + action, encrypt(publicKey, action, { inviteCode: code }));
      }
      setCode('');
      reload();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      className="invite"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <h1>{setup ? '设置邀请码' : '输入邀请码'}</h1>
      <p>{name}</p>
      <input
        aria-label="邀请码"
        type="password"
        placeholder={setup ? '设置首次登录邀请码' : '邀请码'}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        required
        maxLength={128}
        value={code}
        onChange={(e) => {
          setCode(e.target.value);
          setError('');
        }}
      />
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <button className="action" type="submit" disabled={busy || !code.trim()}>
        {busy ? (
          <LoaderCircle className="animate-spin" />
        ) : (
          <>
            {setup ? '保存并进入' : '进入网关'}
            <ArrowRight size={19} />
          </>
        )}
      </button>
      <button className="cancel" type="button" disabled={busy} onClick={() => void submit(true)}>
        切换账号
      </button>
    </form>
  );
}
function Login({ reload, invite }: { reload: () => void; invite?: Data }) {
  const [info, set] = useState<Data>(),
    [busy, wait] = useState(false),
    [error, err] = useState(''),
    [seconds, count] = useState(0);
  const popup = useRef<Window | null>(null);
  async function login() {
    wait(true);
    err('');
    const win = window.open('about:blank', '_blank');
    if (win) win.opener = null;
    try {
      const x = await api('auth/start', {});
      popup.current = win;
      if (win && !win.closed) win.location.replace(x.url);
      set({ ...x, until: Date.now() + x.life * 1000 });
      count(x.life);
    } catch (e: any) {
      win?.close();
      err(e.message);
    } finally {
      wait(false);
    }
  }
  useEffect(() => {
    if (!info) return;
    let stop = false,
      timer: number;
    const clock = setInterval(() => {
      const s = Math.ceil((info.until - Date.now()) / 1000);
      count(s);
      if (s <= 0) {
        set(undefined);
        err('授权已过期，请重新登录');
      }
    }, 1000);
    async function poll() {
      try {
        const v = await api('auth/poll', {});
        if (stop) return;
        if (!v.pending) {
          popup.current?.close();
          reload();
          return;
        }
        timer = window.setTimeout(poll, v.interval * 1000 + 120);
      } catch (e: any) {
        if (!stop) {
          err(e.message);
          set(undefined);
        }
      }
    }
    timer = window.setTimeout(poll, info.interval * 1000 + 120);
    return () => {
      stop = true;
      clearTimeout(timer);
      clearInterval(clock);
    };
  }, [info]);
  return (
    <div className="login">
      <Brand dark />
      <Landscape />
      <main className="loginContent">
        {invite ? (
          <Invitation invite={invite} reload={reload} />
        ) : info ? (
          <>
            <h1>等待飞书确认</h1>
            <p>请核对飞书授权码</p>
            <div className="verification">
              {info.code}
              <small>{seconds} 秒</small>
            </div>
            <a className="action" href={info.url} target="_blank" rel="noreferrer">
              打开飞书
              <ArrowUpRight size={18} />
            </a>
            <button
              className="cancel"
              onClick={() => {
                set(undefined);
                popup.current?.close();
              }}
            >
              取消
            </button>
          </>
        ) : (
          <>
            <h1 className="product">
              Q3 Gateway
              <span aria-hidden />
            </h1>
            <button className="action" disabled={busy} onClick={login}>
              {busy ? (
                <LoaderCircle className="animate-spin" />
              ) : (
                <>
                  飞书登录
                  <ArrowUpRight size={21} strokeWidth={2.1} />
                </>
              )}
            </button>
          </>
        )}
        {error && <p className="error">{error}</p>}
      </main>
    </div>
  );
}
function App() {
  const [me, set] = useState<Data>(),
    [failed, fail] = useState(false);
  const reload = () =>
    api('me')
      .then(set)
      .catch(() => fail(true));
  useEffect(() => {
    void reload();
  }, []);
  if (failed)
    return (
      <div className="centered">
        网关暂时不可用{' '}
        <button className="btn" onClick={() => location.reload()}>
          重试
        </button>
      </div>
    );
  if (!me)
    return (
      <div className="centered">
        <LoaderCircle className="animate-spin" />
      </div>
    );
  return me.user ? (
    <Suspense
      fallback={
        <div className="centered">
          <LoaderCircle className="animate-spin" />
        </div>
      }
    >
      <Dashboard me={me} />
    </Suspense>
  ) : (
    <Login
      key={me.inviteRequired ? 'invite' : 'login'}
      invite={me.inviteRequired ? me : undefined}
      reload={reload}
    />
  );
}
createRoot(document.getElementById('root')!).render(<App />);
