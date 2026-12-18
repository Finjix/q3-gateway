export type Data = Record<string, any>;
export const base = location.origin;
export async function api(path: string, data?: Data, method = 'POST') {
  const r = await fetch('/api/' + path, {
    method: data ? method : 'GET',
    headers: { 'x-q3': '1', ...(data ? { 'Content-Type': 'application/json' } : {}) },
    body: data ? JSON.stringify(data) : undefined,
  });
  const response = await r.json();
  if (r.status === 401) location.reload();
  if (!r.ok) throw new Error(response.message || '请求失败');
  return response;
}
export const number = (v: number = 0) => Number(v || 0).toLocaleString('en-US');
export const compact = (v: number = 0) =>
  v < 10000
    ? number(v)
    : Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 2 }).format(v);
export const money = (v = 0) =>
  '$' +
  (v || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: v < 0.01 ? 10 : 6 });
export const time = (v: number) =>
  v ? new Date(v + 28800000).toISOString().slice(0, 19).replace('T', ' ') : '—';
export const hit = (r: Data) =>
  r.input + r.read + r.write1 + r.write5
    ? ((r.read * 100) / (r.input + r.read + r.write1 + r.write5)).toFixed(1) + '%'
    : '—';
export const title = (id: string) =>
  id
    .replace(/^anthropic\//, '')
    .replace(/^claude-/, '')
    .replace(/-\d{8}$/, '')
    .replace(/-(\d+)-(\d+)$/, ' $1.$2')
    .replaceAll('-', ' ')
    .replace(/^./, (s) => s.toUpperCase());
export const query = (q: Data) =>
  new URLSearchParams(Object.entries(q).filter(([, v]) => v !== undefined && v !== '')).toString();
export async function copy(value: string) {
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    const el = document.createElement('textarea');
    el.value = value;
    el.style.cssText = 'position:fixed;left:0;top:0;opacity:0;';
    document.body.append(el);
    try {
      el.select();
      return document.execCommand('copy');
    } finally {
      el.remove();
    }
  }
}
