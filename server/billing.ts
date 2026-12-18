import prices from './prices.json' with { type: 'json' };
export { prices };
type Info = Record<string, any>;
export const claudeId = (value: unknown): value is string =>
  typeof value === 'string' && /^claude-[a-z0-9][a-z0-9.-]{0,95}$/.test(value);
const valid = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= 100_000_000;
const n = (v: unknown) => (valid(v) ? v : 0);
export const SCALE = 10_000_000_000;
export function calculate(model: string, u: Info, params: Info, complete: boolean) {
  const canonical = model.replace(/^anthropic\//, '').replaceAll('.', '-');
  const id = Object.keys(prices.models).find(
    (k) => k === canonical || k.replace(/-\d{8}$/, '') === canonical.replace(/-\d{8}$/, ''),
  );
  const input = n(u.input_tokens),
    output = n(u.output_tokens),
    read = n(u.cache_read_input_tokens);
  const split = u.cache_creation;
  const write1 = n(split?.ephemeral_1h_input_tokens);
  const written = n(u.cache_creation_input_tokens ?? write1 + n(split?.ephemeral_5m_input_tokens));
  const write5 = Math.max(0, written - write1);
  const searches = n(u.server_tool_use?.web_search_requests);
  const count = { input, output, read, write5, write1, searches };
  const unknown = (reason: string) => ({ ...count, reason, amount: null, price: null });
  if (!complete || !valid(u.input_tokens) || !valid(u.output_tokens)) return unknown('用量不完整');
  const optionalCounts = [
    u.cache_read_input_tokens,
    u.cache_creation_input_tokens,
    split?.ephemeral_5m_input_tokens,
    split?.ephemeral_1h_input_tokens,
    u.server_tool_use?.web_search_requests,
  ];
  if (optionalCounts.some((value) => value != null && !valid(value))) return unknown('用量不完整');
  if (!id) return unknown('模型未定价');
  if (
    write1 > written ||
    (split?.ephemeral_5m_input_tokens != null && write5 !== split.ephemeral_5m_input_tokens) ||
    (written &&
      params.hour &&
      split?.ephemeral_1h_input_tokens == null &&
      split?.ephemeral_5m_input_tokens == null)
  )
    return unknown('缓存时长不明');
  const long = (prices.over100k as Record<string, number[]>)[id];
  const base =
    long && input + read + written > 100000 ? long : (prices.models as Record<string, number[]>)[id];
  const fast = (u.speed ?? params.speed) === 'fast';
  if (fast && !prices.fast.includes(id)) return unknown('快速模式未定价');
  const us = (u.inference_geo ?? params.inference_geo) === 'us';
  const rates = base.map((x) => Math.round((x * (fast ? 2 : 1) * (us ? 1.1 : 1) * SCALE) / 1e6));
  const amount =
    [input, output, write5, write1, read].reduce((s, x, i) => s + x * rates[i], 0) +
    Math.round(searches * prices.webSearchUSD * SCALE);
  if (!Number.isSafeInteger(amount)) return unknown('用量超出范围');
  const partial =
    (u.server_tool_use?.code_execution_requests && !params.freeCode) ||
    (Array.isArray(u.iterations) && u.iterations.some((i: Info) => i?.type === 'advisor_tool'));
  return {
    ...count,
    reason: partial ? '附加工具费用未计' : null,
    amount,
    price: JSON.stringify({ version: prices.version, id, rates, us, fast, search: prices.webSearchUSD }),
  };
}

// Consume a side copy of the response. Only the latest cumulative fields count.
export class Meter {
  model = '';
  usage: Info = {};
  ended = false;
  failed = false;
  private finalUsage = false;
  private buffer = '';
  private decoder = new TextDecoder();
  constructor(private sse: boolean) {}
  private collect(data: Info) {
    if (data?.type === 'error') {
      this.failed = true;
      return;
    }
    if (data?.type === 'message_delta' && valid(data.usage?.output_tokens)) this.finalUsage = true;
    if (data?.type === 'message_stop') this.ended = this.finalUsage;
    const msg = data?.type === 'message_start' ? data.message : data;
    if (typeof msg?.model === 'string' && claudeId(msg.model.replace(/^anthropic\//, '')))
      this.model = msg.model;
    if (msg?.usage) {
      const old = this.usage;
      const supplied = Object.entries(msg.usage).filter(([, value]) => value != null);
      this.usage = { ...old, ...Object.fromEntries(supplied) };
      for (const k of ['cache_creation', 'server_tool_use'])
        if (msg.usage[k]) this.usage[k] = { ...old[k], ...msg.usage[k] };
    }
  }
  private event(block: string) {
    const data = block
      .split(/\r?\n/)
      .filter((x) => x.startsWith('data:'))
      .map((x) => x.slice(5).trimStart())
      .join('\n');
    if (!data || data === '[DONE]') return;
    try {
      this.collect(JSON.parse(data));
    } catch {
      this.failed = true;
    }
  }
  feed(chunk: Uint8Array) {
    if (this.failed) return;
    this.buffer += this.decoder.decode(chunk, { stream: true });
    if (this.sse) {
      const blocks = this.buffer.split(/\r?\n\r?\n/);
      this.buffer = blocks.pop()!;
      for (const block of blocks) this.event(block);
    }
    if (this.buffer.length > 32 * 1024 * 1024) {
      this.failed = true;
      this.buffer = '';
    }
  }
  finish() {
    if (this.failed) return;
    this.buffer += this.decoder.decode();
    if (this.sse) this.event(this.buffer);
    else
      try {
        this.collect(JSON.parse(this.buffer));
        this.ended = true;
      } catch {
        this.failed = true;
      }
    this.buffer = '';
  }
}
