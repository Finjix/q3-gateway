import { useState, useEffect, useCallback, lazy, Suspense, type ReactNode } from 'react';
import {
  LayoutDashboard,
  BookOpen,
  Users,
  KeyRound,
  Logs,
  ChartNoAxesCombined,
  LogOut,
  Menu,
  Plus,
  X,
  ArrowRight,
  RefreshCw,
  LoaderCircle,
  ArrowDownToLine,
  Pencil,
  Eye,
  ChevronLeft,
  ChevronRight,
  ArrowUpDown,
  ShieldCheck,
  Layers,
  DatabaseZap,
  Activity,
  Wallet,
  Settings2,
} from 'lucide-react';
import Settings from './Settings';
import { keyRevealRequest } from './secure';
import { api, compact, hit, money, number, query, time, title, type Data } from './api';
import { Brand, ClientAddress, CopyButton, Modal, Guide, Snippets } from './shared';
const Charts = lazy(() => import('./Charts'));
const nav = [
  ['overview', '个人概览', LayoutDashboard],
  ['keys', '我的密钥', KeyRound],
  ['logs', '使用明细', Logs],
  ['guide', '接入指南', BookOpen],
  ['admin', '全局概览', LayoutDashboard],
  ['users', '用户管理', Users],
  ['allkeys', '全局密钥', KeyRound],
  ['requests', '请求日志', Logs],
  ['cost', '费用统计', ChartNoAxesCombined],
  ['settings', '网关设置', Settings2],
] as const;
const fields: Data = {
  at: '请求时间',
  owner: '用户',
  keyName: '密钥',
  requested: '请求模型',
  model: '返回模型',
  input: '普通输入',
  output: '输出',
  write5: '写入 5m',
  write1: '写入 1h',
  read: '缓存读取',
  hit: '命中率',
  searches: '搜索',
  tokens: '总 Token',
  cost: '费用 (USD)',
  status: '状态',
  http: 'HTTP',
  ms: '耗时',
  title: '分组',
  requests: '请求数',
  success: '成功',
  incomplete: '待核对',
};
const stateText: Data = { active: '启用中', paused: '已停用', blocked: '管理员停用', revoked: '已撤销' };
const userCosts = [
  ['todayCost', '今日费用', 'today'],
  ['weekCost', '本周费用', 'week'],
  ['monthCost', '本月费用', 'month'],
  ['cost', '累计费用', ''],
] as const;
const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
function Spinner() {
  return (
    <div className="loading">
      <LoaderCircle className="animate-spin" />
    </div>
  );
}
function Avatar({ v }: { v: Data }) {
  return v.avatar ? (
    <img referrerPolicy="no-referrer" className="avatar" alt="" src={v.avatar} />
  ) : (
    <span className="avatar">{v.name.slice(0, 1)}</span>
  );
}
function Table({
  headers,
  children,
  empty = '暂无数据',
  layout,
}: {
  headers: ReactNode[];
  children: ReactNode[];
  empty?: string;
  layout?: 'items' | 'models' | 'members';
}) {
  return (
    <div className="tableScroll">
      <table className={layout && children.length ? 'responsive ' + layout : undefined}>
        <thead>
          <tr>
            {headers.map((h, i) => (
              <th key={i}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {children.length ? (
            children
          ) : (
            <tr>
              <td colSpan={headers.length}>
                <div className="loading">
                  <Layers size={20} />
                  {empty}
                </div>
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
function Overview({
  data: o,
  days,
  period,
  onPeriod,
  range,
  go,
}: {
  data: Data;
  days: number;
  period: string;
  onPeriod: (k: string) => void;
  range: (v: number) => void;
  go: (k: string) => void;
}) {
  const v = o[period],
    global = o.users !== undefined;
  const cards = [
    ['请求数', number(v.requests), '成功 ' + number(v.success), Activity],
    [
      '总 Token',
      compact(v.tokens),
      '输入 ' + compact(v.tokens - v.output) + ' · 输出 ' + compact(v.output),
      Layers,
    ],
    ['缓存命中率', hit(v), '读取 ' + compact(v.read) + ' Token', DatabaseZap],
    ['预估费用', money(v.cost), v.incomplete ? v.incomplete + ' 笔待核对' : 'USD', Wallet],
  ] as const;
  return (
    <>
      <div className="summaryBar">
        <div className="tabs small period">
          {[
            ['today', '今日'],
            ['week', '本周'],
            ['month', '本月'],
            ['all', '累计'],
          ].map(([k, t]) => (
            <button onClick={() => onPeriod(k)} key={k} className={period === k ? 'selected' : ''}>
              {t}
            </button>
          ))}
        </div>
        {global && (
          <button className="userCount" onClick={() => go('users')}>
            用户 {o.users} · 活跃 {v.active} · 密钥 {o.keys}
            <ArrowRight size={14} />
          </button>
        )}
      </div>
      <div className="cards panel">
        {cards.map(([label, value, note, Icon]) => (
          <section className="metric" key={label}>
            <div className="metricLabel">
              <Icon size={16} />
              {label}
            </div>
            <strong>{value}</strong>
            <small>{note}</small>
          </section>
        ))}
      </div>
      <div className="between trendHeading">
        <h2>使用分析</h2>
        <select aria-label="图表周期" value={days} onChange={(e) => range(Number(e.target.value))}>
          <option value={7}>近 7 天</option>
          <option value={30}>近 30 天</option>
        </select>
      </div>
      <Suspense fallback={<Spinner />}>
        <Charts o={o} days={days} />
      </Suspense>
      <section className="panel tablepanel">
        <div className="between">
          <h3>模型用量</h3>
          <button className="hint" onClick={() => go(global ? 'cost' : 'logs')}>
            查看明细 <ArrowRight size={15} />
          </button>
        </div>
        <Table
          layout="models"
          headers={['模型', '请求数', '总 Token', '缓存读取', '命中率', '费用 (USD)']}
          empty="暂无用量"
        >
          {o.models.map((r: Data) => (
            <tr key={r.title}>
              <td className="itemTitle" title={r.title}>
                {title(r.title)}
              </td>
              <td data-label="请求数">{number(r.requests)}</td>
              <td data-label="总 Token">{number(r.tokens)}</td>
              <td data-label="缓存读取">{number(r.read)}</td>
              <td data-label="命中率">{hit(r)}</td>
              <td className="itemStatus">{money(r.cost)}</td>
            </tr>
          ))}
        </Table>
      </section>
    </>
  );
}
const empty: Data = {};
function PersonalKey({ dialog, me, close }: { dialog: Data; me: Data; close: () => void }) {
  const [secret, show] = useState<string>(dialog.secret || '');
  const [error, fail] = useState('');
  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const request = keyRevealRequest(me.publicKey, dialog.key.id);
        const response = await api('keys/' + dialog.key.id + '/reveal', request.packet);
        if (active) show(request.read(response));
      } catch (e: any) {
        if (active) fail(e.message || '读取失败，请刷新后重试');
      }
    }
    if (!dialog.secret) void load();
    return () => {
      active = false;
    };
  }, [dialog, me.publicKey]);
  useEffect(() => {
    const timer = window.setTimeout(close, 30000);
    document.addEventListener('visibilitychange', close);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', close);
    };
  }, [close, secret]);
  if (error)
    return (
      <p className="error" role="alert">
        {error}
      </p>
    );
  if (!secret) return <Spinner />;
  return (
    <>
      <p className="note">可在「我的密钥」再次查看。切换标签页或 30 秒后自动隐藏。</p>
      <div className="secret">
        <code>{secret}</code>
        <CopyButton value={secret} name="复制个人密钥" />
      </div>
      <ClientAddress url={me.baseUrl} />
      {me.desktop && (
        <p className="note">Claude Desktop 认证方式选 Bearer。首次使用请按「接入指南」安装根证书。</p>
      )}
      <details open={!me.desktop}>
        <summary>Claude Code 配置</summary>
        <Snippets base={me.baseUrl} secret={secret} />
      </details>
      <div className="actions">
        <button className="btn primary" onClick={close}>
          完成
        </button>
      </div>
    </>
  );
}
export default function Dashboard({ me }: { me: Data }) {
  const [page, select] = useState(me.needsSetup ? 'settings' : 'overview'),
    [modelList, setModelList] = useState(me.models),
    [open, toggle] = useState(false),
    [filters, set] = useState<Data>(empty),
    [days, range] = useState(7),
    [period, when] = useState('today');
  const [data, save] = useState<Data>(),
    [busy, loading] = useState(false),
    [error, err] = useState(''),
    [dialog, modal] = useState<Data>(),
    [saving, lock] = useState(false),
    [warn, alert] = useState(''),
    [name, edit] = useState(''),
    [version, refresh] = useState(0),
    [userSort, sortUsers] = useState(''),
    [search, find] = useState('');
  const admin = !!me.user.admin,
    global = ['admin', 'requests', 'allkeys', 'users', 'cost', 'settings'].includes(page),
    overview = ['admin', 'overview'].includes(page),
    keys = ['allkeys', 'keys'].includes(page),
    grouped = page === 'cost',
    report = grouped || ['requests', 'logs'].includes(page);
  const qs = query({
    ...filters,
    scope: global ? 'all' : 'me',
    group: grouped ? filters.group || 'user' : '',
  });
  function go(k: string, f: Data = empty) {
    if (k === page && f === filters) {
      toggle(false);
      return;
    }
    select(k);
    set(f);
    save(undefined);
    toggle(false);
    find('');
    window.scrollTo(0, 0);
  }
  const update = (k: string, v: any) => set({ ...filters, page: 1, [k]: v });
  const reload = useCallback(() => refresh((i) => i + 1), []);
  useEffect(() => {
    if (page === 'guide') return;
    let ignore = false;
    async function load() {
      loading(true);
      err('');
      try {
        const [main, keys, users] = await Promise.all([
          api(
            overview
              ? 'overview?days=' + days + '&' + qs
              : report
                ? 'report?' + qs
                : page === 'users' || page === 'settings'
                  ? page
                  : 'keys?' + qs,
          ),
          report ? api('keys?scope=' + (global ? 'all' : 'me')) : null,
          report && global ? api('users') : null,
        ]);
        if (!ignore) save({ main, keys, users });
      } catch (e: any) {
        if (!ignore) {
          save(undefined);
          err(e.message);
        }
      } finally {
        if (!ignore) loading(false);
      }
    }
    void load();
    const id = setInterval(() => {
      if (!document.hidden && page !== 'settings') void load();
    }, 60000);
    return () => {
      ignore = true;
      clearInterval(id);
    };
  }, [page, qs, days, version]);
  const close = useCallback(() => {
    if (!saving) modal(undefined);
  }, [saving]);
  const ask = (title: string, path: string, body: Data, desc: string) => {
    alert('');
    modal({ title, path, body, desc });
  };
  const editKey = (key?: Data) => {
    edit(key?.name || '');
    alert('');
    modal({ title: key ? '重命名密钥' : '创建密钥', key, edit: true });
  };
  async function submit() {
    if (!dialog || saving) return;
    lock(true);
    alert('');
    try {
      const { key, edit: editing, path, body } = dialog;
      const v = editing
        ? await api(key ? 'keys/' + key.id : 'keys', { name }, key ? 'PATCH' : 'POST')
        : await api(path, body, 'PATCH');
      modal(v.secret ? { title: '密钥已创建', secret: v.secret } : undefined);
      if (path === 'users/' + me.user.id) {
        location.reload();
        return;
      }
      reload();
    } catch (e: any) {
      alert(e.message);
    } finally {
      lock(false);
    }
  }
  const rows: Data[] = Array.isArray(data?.main)
    ? data.main.filter((r: Data) =>
        [r.name, r.owner, r.hint].join(' ').toLowerCase().includes(search.toLowerCase()),
      )
    : [];
  if (page === 'users' && userSort) rows.sort((a, b) => b[userSort] - a[userSort]);
  const active = nav.find((v) => v[0] === page)!;
  const menu = (group: boolean) =>
    nav.slice(group ? 4 : 0, group ? nav.length : 4).map(([k, label, Icon]) => (
      <button
        key={k}
        aria-current={k === page ? 'page' : undefined}
        onClick={() => go(k)}
        className={k === page ? 'current' : ''}
      >
        <Icon size={18} />
        {label}
      </button>
    ));
  return (
    <div className="shell">
      {open && <div className="scrim" onClick={() => toggle(false)} />}
      <aside className={open ? 'show' : ''}>
        <Brand dark />
        <button aria-label="关闭菜单" className="icon mobile" onClick={() => toggle(false)}>
          <X />
        </button>
        <nav>
          <small>工作台</small>
          {menu(false)}
          {admin && (
            <>
              <small>管理后台</small>
              {menu(true)}
            </>
          )}
        </nav>
        <div className="profile">
          <Avatar v={me.user} />
          <div>
            {me.user.name}
            <small>{admin ? '管理员' : '成员'}</small>
          </div>
          <button
            className="icon"
            title="退出登录"
            onClick={async () => {
              await api('logout', {});
              location.reload();
            }}
          >
            <LogOut size={17} />
          </button>
        </div>
      </aside>
      <div className="workspace">
        <main className="content">
          <header className="between wrap pageHeading">
            <div className="pageName">
              <button aria-label="菜单" className="mobile icon" onClick={() => toggle(true)}>
                <Menu size={21} />
              </button>
              <h1>{active[1]}</h1>
            </div>
            <div className="flex items-center gap-3">
              {page !== 'guide' && (
                <button className="icon" title="刷新" onClick={reload}>
                  <RefreshCw className={busy ? 'animate-spin' : ''} size={16} />
                </button>
              )}
              {['overview', 'keys'].includes(page) && (
                <button className="btn primary" onClick={() => editKey()}>
                  <Plus size={17} />
                  创建密钥
                </button>
              )}
              {grouped && (
                <button className="btn" onClick={() => go('users')}>
                  <Users size={16} />
                  对比用户费用
                </button>
              )}
              {report && (
                <a className="btn" href={'/api/report?' + qs + '&csv=1'} download>
                  <ArrowDownToLine size={16} />
                  导出 CSV
                </a>
              )}
            </div>
          </header>
          {page === 'keys' && (
            <ClientAddress url={me.baseUrl}>
              <button className="hint" onClick={() => go('guide')}>
                接入指南 <ArrowRight size={14} />
              </button>
            </ClientAddress>
          )}
          {page === 'guide' ? (
            <section className="panel guidePanel">
              <Guide models={modelList} desktop={me.desktop} url={me.baseUrl} />
            </section>
          ) : error ? (
            <div className="error">{error}</div>
          ) : !data ? (
            <Spinner />
          ) : page === 'settings' && admin ? (
            <Settings
              value={data.main}
              saved={(value) => {
                setModelList(value.models);
                save((current) => (current?.main === data.main ? { ...current, main: value } : current));
              }}
            />
          ) : overview ? (
            <Overview data={data.main} days={days} period={period} onPeriod={when} range={range} go={go} />
          ) : report ? (
            <Report {...{ data, grouped, global, filters, update, set, me: { ...me, models: modelList } }} />
          ) : (
            <section className="panel tablepanel">
              <div className="between wrap">
                <h3>
                  {keys ? '密钥列表' : '成员列表'} <small>{rows.length}</small>
                </h3>
                <div className="flex flex-wrap items-center gap-2">
                  {!keys && (
                    <select
                      aria-label="成员排序"
                      value={userSort}
                      onChange={(e) => sortUsers(e.target.value)}
                    >
                      <option value="">最近活跃</option>
                      {userCosts.map(([key, label]) => (
                        <option key={key} value={key}>
                          {label}从高到低
                        </option>
                      ))}
                    </select>
                  )}
                  <input
                    type="search"
                    placeholder={keys ? (global ? '搜索密钥、用户' : '搜索密钥') : '搜索用户'}
                    value={search}
                    onChange={(e) => find(e.target.value)}
                  />
                </div>
              </div>
              {keys ? (
                <Table
                  layout="items"
                  headers={[
                    '名称 / 标识',
                    ...(global ? ['所属用户'] : []),
                    '状态',
                    '请求',
                    'Token',
                    '费用',
                    '最近使用',
                    '创建时间',
                    '操作',
                  ]}
                  empty="暂无密钥"
                >
                  {rows.map((k) => (
                    <tr key={k.id}>
                      <td className="itemTitle">
                        <b>{k.name}</b>
                        <small className="mono">{k.hint}</small>
                      </td>
                      {global && (
                        <td className="itemInfo" data-label="所属用户">
                          {k.owner}
                        </td>
                      )}
                      <td className="itemStatus">
                        <span className={'tag ' + k.state}>{stateText[k.state]}</span>
                      </td>
                      <td data-label="请求">{number(k.requests)}</td>
                      <td data-label="Token">{compact(k.tokens)}</td>
                      <td data-label="费用">{money(k.cost)}</td>
                      <td className="itemInfo" data-label="最近使用">
                        {time(k.used)}
                      </td>
                      <td className="itemInfo" data-label="创建时间">
                        {time(k.created)}
                      </td>
                      <td className="itemActions">
                        <div className="ops">
                          {k.user_id === me.user.id && ['active', 'paused'].includes(k.state) && (
                            <button
                              title="查看密钥"
                              onClick={() => modal({ title: '查看密钥', view: true, key: k })}
                            >
                              <Eye size={14} />
                              查看
                            </button>
                          )}
                          <button onClick={() => go(global ? 'requests' : 'logs', { key: k.id })}>
                            明细
                          </button>
                          {k.state !== 'revoked' && (
                            <>
                              <button title="重命名" onClick={() => editKey(k)}>
                                <Pencil size={14} />
                              </button>
                              {(admin || k.state !== 'blocked') && (
                                <button
                                  onClick={() =>
                                    ask(
                                      k.state === 'active' ? '停用密钥' : '启用密钥',
                                      'keys/' + k.id,
                                      { state: k.state === 'active' ? 'paused' : 'active' },
                                      k.name + ' · ' + k.hint,
                                    )
                                  }
                                >
                                  {k.state === 'active' ? '停用' : '启用'}
                                </button>
                              )}
                              <button
                                className="danger"
                                onClick={() =>
                                  ask(
                                    '永久撤销密钥',
                                    'keys/' + k.id,
                                    { state: 'revoked' },
                                    k.name + ' 撤销后无法恢复，历史账单将保留。',
                                  )
                                }
                              >
                                撤销
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </Table>
              ) : (
                <Table
                  layout="members"
                  headers={[
                    '飞书成员',
                    '状态',
                    ...userCosts.map(([, label]) => label),
                    '累计用量',
                    '最近活跃',
                    '操作',
                  ]}
                >
                  {rows.map((u) => (
                    <tr key={u.id}>
                      <td className="itemTitle">
                        <div className="flex items-center gap-2">
                          <Avatar v={u} />
                          <div>
                            <b>{u.name}</b>
                            <small>
                              {u.admin ? '管理员' : '成员'} · #{u.id}
                            </small>
                          </div>
                        </div>
                      </td>
                      <td className="itemStatus">
                        <span className={'tag ' + (u.enabled && u.verified_at ? 'active' : '')}>
                          {!u.enabled ? '已停用' : u.verified_at ? '已启用' : '待验证邀请码'}
                        </span>
                        <small>{u.total || 0} 个密钥</small>
                      </td>
                      {userCosts.map(([key, label, period]) => (
                        <td className="memberCost" data-label={label} key={key}>
                          <button
                            title={u.name + ' · ' + label + ' ' + money(u[key]) + '，查看模型明细'}
                            onClick={() => go('cost', { user: u.id, period, group: 'model' })}
                          >
                            {u[key] > 0 && u[key] < 0.01 ? '<$0.01' : dollars.format(u[key])}
                          </button>
                        </td>
                      ))}
                      <td className="itemInfo" data-label="累计用量">
                        <div>
                          {number(u.requests)} 次请求
                          <small>{compact(u.tokens)} Token</small>
                        </div>
                      </td>
                      <td className="itemInfo" data-label="最近活跃">
                        <time>{time(Math.max(u.last || 0, u.login))}</time>
                      </td>
                      <td className="itemActions">
                        <div className="ops">
                          <button onClick={() => go('requests', { user: u.id })}>明细</button>
                          <button
                            onClick={() =>
                              ask(
                                u.admin ? '移除管理员' : '设为管理员',
                                'users/' + u.id,
                                { admin: !u.admin },
                                u.name +
                                  (u.admin ? ' 将失去管理权限。' : ' 将可以查看所有用量并管理用户和密钥。'),
                              )
                            }
                          >
                            <ShieldCheck size={14} />
                            {u.admin ? '取消管理' : '设为管理'}
                          </button>
                          <button
                            className="danger"
                            onClick={() =>
                              ask(
                                u.enabled ? '停用账号' : '恢复账号',
                                'users/' + u.id,
                                { enabled: !u.enabled },
                                u.name +
                                  (u.enabled ? ' 将退出登录，所有密钥暂停使用。' : ' 的有效密钥将恢复使用。'),
                              )
                            }
                          >
                            {u.enabled ? '停用' : '恢复'}
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </Table>
              )}
            </section>
          )}
        </main>
      </div>
      {dialog && (
        <Modal title={dialog.title} close={close}>
          {dialog.secret || dialog.view ? (
            <PersonalKey dialog={dialog} me={me} close={close} />
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void submit();
              }}
            >
              {dialog.edit ? (
                <label className="formLabel">
                  密钥名称
                  <input
                    autoFocus
                    required
                    maxLength={48}
                    placeholder="例如，办公电脑"
                    value={name}
                    onChange={(e) => edit(e.target.value)}
                  />
                </label>
              ) : (
                <p className="my-6">{dialog.desc}</p>
              )}
              {warn && <p className="error">{warn}</p>}
              <div className="actions">
                <button type="button" className="btn" onClick={close}>
                  取消
                </button>
                <button disabled={saving} className="btn primary">
                  {dialog.edit && !dialog.key ? '创建' : '确认'}
                </button>
              </div>
            </form>
          )}
        </Modal>
      )}
    </div>
  );
}
function Report({ data, grouped, global, filters: f, update, set, me }: Data) {
  const [detail, inspect] = useState<Data>();
  const { rows, summary: s, total, periods } = data.main,
    page = Number(f.page || 1),
    pages = Math.max(1, Math.ceil(total / 25));
  const from = f.period ? periods.starts[f.period] : f.from || '';
  const to = f.period ? periods.starts.today : f.to || '';
  const changeDate = (key: string, value: string) =>
    set({ ...f, page: 1, period: '', from, to, [key]: value });
  const cols = grouped
    ? [
        'title',
        'requests',
        'tokens',
        'cost',
        'read',
        'hit',
        'input',
        'output',
        'write5',
        'write1',
        'success',
        'incomplete',
      ]
    : ['at', ...(global ? ['owner'] : []), 'keyName', 'requested', 'tokens', 'read', 'cost', 'status', 'ms'];
  const sel = (k: string, options: unknown[][], def = '') => (
    <select
      aria-label={k}
      value={f[k] ?? def}
      onChange={(e) => set({ ...f, [k]: e.target.value, page: 1, ...(k === 'user' ? { key: '' } : {}) })}
    >
      {options.map(([val, label]: any) => (
        <option key={val} value={val}>
          {label}
        </option>
      ))}
    </select>
  );
  return (
    <>
      {grouped && periods && (
        <div className="costPeriods" role="group" aria-label="按北京时间筛选费用">
          {[
            ['today', '今日'],
            ['week', '本周'],
            ['month', '本月'],
          ].map(([key, label]) => {
            const selected = f.period === key;
            const start = periods.starts[key];
            return (
              <button
                className="panel"
                key={key}
                aria-pressed={selected}
                title={selected ? '清除日期筛选' : '查看' + label + '明细'}
                onClick={() => set({ ...f, page: 1, from: '', to: '', period: selected ? '' : key })}
              >
                <span className="between">
                  {label}费用
                  <ArrowRight size={16} />
                </span>
                <strong>{money(periods.costs[key])}</strong>
                <small>
                  {start}
                  {key !== 'today' && ' 至 ' + periods.starts.today}
                </small>
              </button>
            );
          })}
        </div>
      )}
      <div className="panel filters">
        {grouped &&
          sel(
            'group',
            [
              ['user', '按用户'],
              ['key', '按密钥'],
              ['model', '按模型'],
              ['day', '按日期'],
            ],
            'user',
          )}
        <input
          aria-label="开始日期"
          type="date"
          value={from}
          onChange={(e) => changeDate('from', e.target.value)}
        />
        至
        <input
          type="date"
          aria-label="结束日期"
          value={to}
          onChange={(e) => changeDate('to', e.target.value)}
        />
        {global &&
          sel('user', [['', '全部用户'], ...data.users.map((u: Data) => [u.id, u.name + ' #' + u.id])])}
        {sel('key', [
          ['', '全部密钥'],
          ...data.keys
            .filter((x: Data) => !f.user || x.user_id == f.user)
            .map((x: Data) => [x.id, x.name + ' · ' + x.hint]),
        ])}
        {sel('model', [['', '全部模型'], ...me.models.map((m: string) => [m, m])])}
        {sel('status', [
          ['', '全部状态'],
          ...[
            '完成',
            '处理中',
            '上游错误',
            '已取消',
            '请求超时',
            '响应异常',
            '流中断',
            '上游中断',
            '服务中断',
          ].map((t) => [t, t]),
        ])}
        <button className="hint" onClick={() => set({})}>
          重置
        </button>
      </div>
      <section className="panel tablepanel">
        <div className="flex items-center gap-5 flex-wrap">
          <span>
            请求 <b>{number(s.requests)}</b>
          </span>
          <span>
            Token <b>{number(s.tokens)}</b>
          </span>
          <span>
            命中率 <b>{hit(s)}</b>
          </span>
          <span>
            费用 <b>{money(s.cost)}</b>
          </span>
          {s.incomplete > 0 && <span className="danger">含 {s.incomplete} 笔待核对</span>}
        </div>
        <Table
          headers={cols.map((k) =>
            ['cost', 'tokens', 'at', 'ms', 'title', 'requests'].includes(k) ? (
              <button
                onClick={() =>
                  set({ ...f, page: 1, sort: k, asc: f.sort === k && f.asc !== '1' ? '1' : '0' })
                }
              >
                {fields[k]}
                <ArrowUpDown size={12} />
              </button>
            ) : (
              fields[k]
            ),
          )}
        >
          {rows.map((r: Data, i: number) => (
            <tr key={i}>
              {cols.map((k) => (
                <td key={k}>
                  {k === 'at' ? (
                    <button className="logLink" onClick={() => inspect(r)}>
                      {time(r.at)} <ChevronRight size={14} />
                    </button>
                  ) : k === 'cost' ? (
                    r.cost == null ? (
                      '—'
                    ) : (
                      money(r.cost)
                    )
                  ) : k === 'keyName' ? (
                    <>
                      {r.keyName}
                      <small className="mono">{r.hint}</small>
                    </>
                  ) : k === 'hit' ? (
                    hit(r)
                  ) : k === 'ms' ? (
                    r.ms == null ? (
                      '—'
                    ) : (
                      r.ms + ' ms'
                    )
                  ) : k === 'status' ? (
                    <>
                      <span className={'tag ' + (r.status === '完成' ? 'active' : '')}>{r.status}</span>
                      {r.reason && <small>{r.reason}</small>}
                    </>
                  ) : typeof r[k] === 'number' ? (
                    number(r[k])
                  ) : (
                    r[k] || '—'
                  )}
                </td>
              ))}
            </tr>
          ))}
        </Table>
        <div className="between">
          <small>共 {total} 条</small>
          <div className="flex items-center gap-3">
            <button className="icon" disabled={page <= 1} onClick={() => update('page', page - 1)}>
              <ChevronLeft size={17} />
            </button>
            {page} / {pages}
            <button className="icon" disabled={page >= pages} onClick={() => update('page', page + 1)}>
              <ChevronRight size={17} />
            </button>
          </div>
        </div>
      </section>
      {detail && (
        <Modal title={'请求明细 #' + detail.id} close={() => inspect(undefined)}>
          <Receipt r={detail} />
        </Modal>
      )}
    </>
  );
}
function Receipt({ r }: { r: Data }) {
  const price = r.price ? JSON.parse(r.price) : null;
  return (
    <div className="receipt">
      <p>
        {time(r.at)} · {r.status} · HTTP {r.http || '—'} · {r.ms ?? '—'} ms
      </p>
      <p>
        {r.owner} · {r.keyName} ({r.hint})
      </p>
      <div className="between">
        请求模型 <code>{r.requested}</code>
      </div>
      <div className="between">
        返回模型 <code>{r.model || '—'}</code>
      </div>
      <div className="between">
        缓存命中率 <b>{hit(r)}</b>
      </div>
      <Table headers={['项目', 'Token / 次', '费用 (USD)']}>
        {['input', 'output', 'write5', 'write1', 'read', 'searches'].map((k, i) => (
          <tr key={k}>
            <td>{fields[k]}</td>
            <td>{number(r[k])}</td>
            <td>{price ? money(r[k] * (i === 5 ? price.search : price.rates[i] / 1e10)) : '—'}</td>
          </tr>
        ))}
      </Table>
      <div className="between">
        <b>合计 · {number(r.tokens)} Token</b>
        <h2>{r.cost == null ? '待核对' : money(r.cost)}</h2>
      </div>
      {price && (
        <small>
          价格版本 {price.version} · {price.id}
          {price.fast ? ' · 快速模式' : ''}
          {price.us ? ' · 美国区域' : ''}
        </small>
      )}
      {r.reason && <p className="warn">{r.reason}</p>}
    </div>
  );
}
