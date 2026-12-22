import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calculate, prices, Meter, SCALE } from '../dist/server/billing.js';

const fixture = {
  'claude-sonnet-5-6': [2, 10, 2.5, 4, 0.1],
  'claude-opus-5-6': [4, 20, 5, 8, 0.2],
  'claude-fable-5-2': [8, 40, 10, 16, 0.2],
  'claude-fable-5-1': [10, 50, 12.5, 20, 0.25],
  'claude-fable-5': [10, 50, 12.5, 20, 1],
  'claude-haiku-5-5': [0.1, 0.5, 0.125, 0.2, 0.01],
  'claude-opus-5-5': [4, 20, 5, 8, 0.2],
  'claude-sonnet-5-5': [2, 10, 2.5, 4, 0.1],
  'claude-sonnet-5': [2, 10, 2.5, 4, 0.2],
  'claude-sonnet-4-6': [3, 15, 3.75, 6, 0.3],
  'claude-haiku-4-5-20251001': [1, 5, 1.25, 2, 0.1],
  ...Object.fromEntries(
    ['5', '4-8', '4-7', '4-6', '4-5-20251101'].map((id) => ['claude-opus-' + id, [5, 25, 6.25, 10, 0.5]]),
  ),
};
const base = { input_tokens: 0, output_tokens: 0 };
for (const [model, rates] of Object.entries(fixture)) {
  test('all five price columns ' + model, () => {
    for (const [i, u] of [
      { input_tokens: 1000 },
      { output_tokens: 1000 },
      { cache_creation_input_tokens: 1000 },
      { cache_creation_input_tokens: 1000, cache_creation: { ephemeral_1h_input_tokens: 1000 } },
      { cache_read_input_tokens: 1000 },
    ].entries()) {
      assert.equal(
        calculate(model, { ...base, ...u }, {}, true).amount,
        Math.round((rates[i] * SCALE) / 1000),
      );
    }
  });
}
test('the built-in model list matches the pricing fixtures', () => {
  assert.deepEqual(Object.keys(prices.models).sort(), Object.keys(fixture).sort());
});
test('5.6 provider names resolve to their own prices and only Opus 5.6 has fast rates', () => {
  const usage = { input_tokens: 1000, output_tokens: 1000 };
  for (const family of ['sonnet', 'opus']) {
    const model = 'anthropic/claude-' + family + '-5.6';
    const line = calculate(model, usage, {}, true);
    assert.equal(JSON.parse(line.price).id, 'claude-' + family + '-5-6');
    const fast = calculate(model, usage, { speed: 'fast' }, true);
    if (family === 'opus') assert.equal(fast.amount, 2 * line.amount);
    else assert.equal(fast.reason, '快速模式未定价');
  }
});
test('price boundaries use all prompt tokens and support returned provider names', () => {
  const calc = (read) =>
    calculate(
      'anthropic/claude-haiku-5.5',
      {
        input_tokens: 50000,
        output_tokens: 10,
        cache_creation_input_tokens: 20000,
        cache_read_input_tokens: read,
      },
      {},
      true,
    ).amount;
  assert.equal(calc(30000), 78050000);
  assert.equal(calc(30001), 390250500);
  assert.equal(
    calculate(
      'claude-opus-5-5',
      {
        ...base,
        input_tokens: 1000000,
        inference_geo: 'us',
        speed: 'fast',
        server_tool_use: { web_search_requests: 1 },
      },
      {},
      true,
    ).amount,
    8.81 * SCALE,
  );
  assert.equal(calculate('claude-new', base, {}, true).amount, null);
  assert.equal(calculate('claude-opus-5', {}, {}, true).amount, null);
  assert.equal(
    calculate('claude-opus-5', { ...base, cache_creation_input_tokens: 888 }, { hour: true }, true).amount,
    null,
  );
});
test('split SSE bytes, UTF-8, unrelated event, multiple deltas and merged cache', () => {
  const stream = new Meter(true);
  const data = [
    {
      type: 'message_start',
      message: {
        model: 'anthropic/claude-haiku-5.5',
        usage: { input_tokens: 4, output_tokens: 1, cache_creation_input_tokens: 783 },
      },
    },
    { type: 'ping' },
    { type: 'content_block_delta', delta: { text: '中文' } },
    { type: 'message_delta', usage: { output_tokens: 50 } },
    { type: 'message_delta', usage: { output_tokens: 52 } },
    { type: 'message_stop' },
  ];
  for (const b of Buffer.from(
    data.map((e) => 'event: ' + e.type + '\r\ndata: ' + JSON.stringify(e) + '\r\n\r\n').join(''),
  ))
    stream.feed(Uint8Array.of(b));
  stream.finish();
  assert.equal(stream.ended, true);
  assert.equal(stream.failed, false);
  assert.equal(stream.usage.output_tokens, 52);
  assert.equal(stream.model, 'anthropic/claude-haiku-5.5');
  assert.equal(calculate(stream.model, stream.usage, {}, stream.ended).amount, 1242750);
});
test('interruption is not free usage', () => {
  const m = new Meter(true);
  m.feed(
    Buffer.from(
      'data: {"type":"message_start","message":{"usage":{"input_tokens":30,"output_tokens":0}}}\n\ndata: {"type":"error"}\n\n',
    ),
  );
  m.finish();
  assert.equal(m.failed, true);
  assert.equal(m.ended, false);
  assert.equal(m.usage.input_tokens, 30);
  assert.equal(calculate('claude-opus-5', m.usage, {}, false).amount, null);
});
test('a stop event without final usage cannot settle the preliminary output', () => {
  const meter = new Meter(true);
  meter.feed(
    Buffer.from(
      'data: {"type":"message_start","message":{"usage":{"input_tokens":100,"output_tokens":1}}}\n\ndata: {"type":"message_stop"}\n\n',
    ),
  );
  meter.finish();
  assert.equal(meter.ended, false);
  assert.equal(calculate('claude-sonnet-5', meter.usage, {}, meter.ended).amount, null);
  assert.equal(calculate('claude-sonnet-5', { ...base, cache_read_input_tokens: -9 }, {}, true).amount, null);
});
