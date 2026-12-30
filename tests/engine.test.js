// Tests of the compute engine. Expected values are derived by hand from published model configs and datasheets,
// not from the engine itself. Usage: node --test tests/*.test.js  (part of make check)
const test = require('node:test'), assert = require('node:assert/strict');
const E = require('../site/engine.js');
const cat = require('../site/catalog.json'), HW = require('../site/hardware.json'), BENCH = require('../site/benchmarks.json');
E.setCal(HW.cal);

// fixed copies of reference models: the tests must not depend on what is in the catalog this week
const entry = id => require('./fixtures.json').find(e => e.id === id);
const problems = require('../scripts/check_model.js');
const Q = id => E.QUANTS.find(q => q.id === id);
const hw = id => HW.hw.find(h => h.id === id);
const scen = (o = {}) => ({ ctx: 32768, users: 1, kvBytes: 2, prompt: 4000, wired: false, fill: 0.5, ...o });
const near = (got, want, tol, msg) => assert.ok(Math.abs(got / want - 1) <= tol, `${msg}: got ${got}, want ${want}`);

test('KV cache per token matches hand-computed values', () => {
  const cases = {
    // layers · 2 (K+V) · KV heads · head dim · 2 bytes
    'unsloth/Llama-3.3-70B-Instruct': 80 * 2 * 8 * 128 * 2,
    'Qwen/Qwen3-30B-A3B': 48 * 2 * 4 * 128 * 2,
    'Qwen/Qwen3-8B': 36 * 2 * 8 * 128 * 2,
    // MLA: layers · (kv_lora_rank + rope dim) · 2 bytes
    'deepseek-ai/DeepSeek-R1': 61 * (512 + 64) * 2
  };
  for (const [id, bytes] of Object.entries(cases)) {
    const m = E.modelFromEntry(entry(id));
    assert.equal(E.memory(m, Q('q4'), scen({ ctx: 1000 })).kvTotal, bytes * 1000, id);
  }
});

test('sliding window layers store only their window', () => {
  // gpt-oss-120b: 36 layers alternating full and 128-token sliding attention, 8 KV heads of 64
  const m = E.modelFromEntry(entry('openai/gpt-oss-120b')), layer = 2 * 8 * 64 * 2;
  assert.equal(E.memory(m, Q('native'), scen({ ctx: 10000 })).kvTotal, 18 * layer * 10000 + 18 * layer * 128);
});

test('memory adds up and scales with users', () => {
  const m = E.modelFromEntry(entry('unsloth/Llama-3.3-70B-Instruct'));
  const one = E.memory(m, Q('bf16'), scen()), four = E.memory(m, Q('bf16'), scen({ users: 4 }));
  near(one.W, 70.55e9 * 2, 0.01, 'BF16 weights of a 70.55B model');
  assert.equal(four.kvTotal, 4 * one.kvTotal);
  assert.equal(one.need, one.W + one.kvTotal + one.state + 1e9 + 0.06 * one.W);
});

test('active parameters of MoE models match the model cards', () => {
  const cards = { 'openai/gpt-oss-120b': 5.1, 'openai/gpt-oss-20b': 3.6, 'deepseek-ai/DeepSeek-R1': 37, 'Qwen/Qwen3-30B-A3B': 3, 'mistralai/Mistral-Large-3-675B-Instruct-2512': 39 };
  for (const [id, b] of Object.entries(cards)) near(E.modelFromEntry(entry(id)).active / 1e9, b, 0.12, id);
});

test("Mistral params.json gives the same model as config.json", () => {
  const p = { dim: 6144, n_layers: 4, n_heads: 64, n_kv_heads: 64, head_dim: 128, hidden_dim: 24576, vocab_size: 204800, max_position_embeddings: 1048576, kv_lora_rank: 512, qk_rope_head_dim: 64, qk_nope_head_dim: 64, v_head_dim: 128,
    moe: { num_experts: 128, num_experts_per_tok: 4, num_shared_experts: 1, expert_hidden_dim: 6144, first_k_dense_replace: 1 }, dsa: { topk: 2048, head_dim: 128 }, kv_sharing: { source_layers_str: '0,1,2,1' } };
  const c = { hidden_size: 6144, num_hidden_layers: 4, num_attention_heads: 64, num_key_value_heads: 64, intermediate_size: 24576, vocab_size: 204800, max_position_embeddings: 1048576, kv_lora_rank: 512, qk_rope_head_dim: 64, qk_nope_head_dim: 64, v_head_dim: 128,
    n_routed_experts: 128, num_experts_per_tok: 4, n_shared_experts: 1, moe_intermediate_size: 6144, first_k_dense_replace: 1, index_topk: 2048, index_head_dim: 128, layer_types: Array(4).fill('indexed_attention'), kv_source_layers: [0, 1, 2, 1] };
  const [a, b] = [p, c].map(x => E.normalize(E.trimConfig(x), null, 'x/y'));
  for (const k of ['L', 'h', 'E', 'k', 'mi', 'full', 'slide', 'lin', 'kvFull', 'total', 'active']) assert.equal(a[k], b[k], k);
  assert.equal(a.full, 3, 'one layer reuses the KV cache of another');
});

test('untrusted config fields cannot carry markup', () => {
  const c = E.trimConfig({ num_hidden_layers: '<img>', hidden_size: 1024, vocab_size: { a: 1 }, model_type: 'x'.repeat(500) });
  assert.equal(c.num_hidden_layers, undefined);
  assert.equal(c.vocab_size, undefined);
  assert.equal(c.model_type.length, 200);
});

test('usable memory: GiB capacity, Apple limits, ECC', () => {
  assert.equal(E.usableBytes({ mem: 64, kind: 'apple' }), 64 * 2 ** 30 * 0.81);
  assert.equal(E.usableBytes({ mem: 64, kind: 'apple' }, 2, true), 2 * 64 * 2 ** 30 * 0.9);
  assert.equal(E.usableBytes({ mem: 48, kind: 'gpu', ecc: 0.9375 }), 45 * 2 ** 30 * 0.92);
});

test('fit: yes, offload to RAM, no', () => {
  const m = E.modelFromEntry(entry('unsloth/Llama-3.3-70B-Instruct')), q = Q('q4'), s = scen({ ctx: 4096 }), mem = E.memory(m, q, s);
  const base = { kind: 'gpu', bw: 1000, tf: 400, n: 1 };
  assert.equal(E.perf(m, q, s, mem, { ...base, mem: 64 }).fit, 'ok');
  assert.equal(E.perf(m, q, s, mem, { ...base, mem: 24, ram: 64 }).fit, 'off');
  assert.equal(E.perf(m, q, s, mem, { ...base, mem: 24, ram: 8 }).fit, 'no');
  assert.equal(E.perf(m, q, s, mem, { ...base, kind: 'apple', mem: 48, ram: 48 }).fit, 'no', 'a Mac has no extra RAM to offload to');
  assert.equal(E.perf(m, q, s, { ...mem, need: NaN }, { ...base, mem: 1e6 }).fit, 'no');
});

test('offload moves only weights, the KV cache limits the users', () => {
  const m = E.modelFromEntry(entry('Qwen/Qwen3-14B') || entry('Qwen/Qwen3-8B')), s = scen({ users: 8 }), mem = E.memory(m, Q('q4'), s);
  const card = { kind: 'gpu', vendor: 'nvidia', bw: 960, tf: 225, n: 1, ram: 64 };
  // weights do not fit, one user's KV cache does: 8 GiB card, 4.8 GB per user
  const p = E.perf(m, Q('q4'), s, mem, { ...card, mem: 8 });
  assert.equal(p.fit, 'off');
  assert.ok(p.active < 8 && p.active === p.room && p.off <= 0.97, `${p.active} users, ${p.off}`);
  const inVram = p.active * mem.perSeq + mem.overhead + mem.W * (1 - p.off);
  assert.ok(inVram <= E.usableBytes({ ...card, mem: 8 }) * 1.0001, 'what stays in VRAM fits');
  assert.equal(E.perf(m, Q('q4'), s, mem, { ...card, mem: 5 }).fit, 'no', 'not even one KV cache fits');
});

test('a cached prompt saves only its own part of the attention work', () => {
  const m = E.modelFromEntry(entry('unsloth/Llama-3.3-70B-Instruct')), gpu = hw('own-pro6000');
  const t = (prompt, cached) => { const s = scen({ ctx: 131072, prompt, cached }); return E.perf(m, Q('q4'), s, E.memory(m, Q('q4'), s), gpu).ttft; };
  near(t(128000, 0.9), t(128000, 0) - t(115200, 0), 1e-9, 'whole prompt minus the cached beginning');
});

test('performance moves in the right direction', () => {
  const m = E.modelFromEntry(entry('Qwen/Qwen3-30B-A3B')), q = Q('q4');
  const run = (h, o) => { const s = scen(o); return E.perf(m, q, s, E.memory(m, q, s), h); };
  const gpu = { ...hw('own-pro6000') };
  assert.ok(run(gpu, { ctx: 32768 }).tps1 < run(gpu, { ctx: 4096 }).tps1, 'longer context is slower');
  assert.ok(run(gpu, { users: 8 }).tpsAgg > run(gpu, { users: 1 }).tpsAgg, 'batching raises the total');
  assert.ok(run(gpu, { users: 8 }).tpsAgg / 8 < run(gpu, { users: 1 }).tps1, 'but each user gets less');
  assert.ok(run(gpu, { prompt: 32000 }).ttft > 8 * run(gpu, { prompt: 4000 }).ttft, 'attention makes long prompts superlinear');
  assert.ok(run({ ...gpu, bw: gpu.bw * 2 }).tps1 > run(gpu).tps1, 'bandwidth helps');
});

test('decode never beats the bandwidth limit', () => {
  for (const e of cat) for (const h of HW.hw) {
    const m = E.modelFromEntry(e), s = scen(), mem = E.memory(m, Q('q4'), s), p = E.perf(m, Q('q4'), s, mem, h);
    if (p.fit !== 'ok') continue;
    assert.ok(p.tps1 > 0 && isFinite(p.tps1) && isFinite(p.tpsAgg) && p.ttft > 0 && isFinite(p.ttft), `${e.id} on ${h.id}`);
    assert.ok(p.tps1 <= h.bw * 1e9 / (m.active * mem.bpw), `${e.id} on ${h.id} exceeds memory bandwidth`);
  }
});

test('the catalog contains only plausible models', () => {
  for (const e of cat) assert.deepEqual(problems(e), [], e.id);
  assert.ok(cat.length > 60, `only ${cat.length} models`);
});

test('a model with bad data is recognized', () => {
  const good = entry('Qwen/Qwen3-8B'), bad = change => { const e = structuredClone(good); change(e); return problems(e).join('; '); };
  assert.equal(problems(good).length, 0);
  assert.match(bad(e => { e.r.gguf.sizes.Q4_K_M = e.st.total * 9.7 / 8; }), /not increasing/, 'double-counted file');
  assert.match(bad(e => { delete e.c.num_hidden_layers; }), /layer count/);
  assert.match(bad(e => { e.st = { total: 5 }; }), /parameter count/);
  assert.match(bad(e => { e.c.layer_types = Array(99).fill('full_attention'); }), /layer types/);
  assert.match(bad(e => { e.id = 'x/Model-700B'; e.st = null; }), /differs from the name/);
});

test('costs: VAT, exchange rate, depreciation, electricity', () => {
  const cs = { rate: { EUR: 25, USD: 20 }, vat: false, hours: 730, amort: 36, kwh: 6, tin: 100, tout: 10, cached: 0 };
  // 121 000 CZK incl. VAT = 100 000 net; 100 W · 730 h · 6 CZK / 1.21
  const own = { buy: 121000, buyVat: true, watt: 100 };
  near(E.monthly(cs, own, 1).buy, 100000, 1e-9, 'net purchase');
  near(E.monthly(cs, own, 1).month, 100000 / 36 + 0.1 * 730 * 6 / 1.21, 1e-9, 'own monthly');
  near(E.monthly({ ...cs, vat: true }, own, 2).month, 2 * (121000 / 36 + 438), 1e-9, 'two machines incl. VAT');
  near(E.monthly(cs, { rent: { hour: 2, cur: 'USD' } }, 1).month, 2 * 730 * 20, 1e-9, 'hourly rental');
  near(E.monthly({ ...cs, vat: true }, { rent: { hour: 2, cur: 'USD' } }, 1).month, 2 * 730 * 20 * 1.21, 1e-9, 'hourly rental incl. VAT');
  // the monthly fee applies only when it is cheaper than the hourly rate; setup is spread over the depreciation period
  near(E.monthly(cs, { rent: { month: 360, setup: 36, hour: 1, cur: 'EUR' } }, 1).month, 361 * 25, 1e-9, 'monthly fee');
  near(E.monthly({ ...cs, hours: 40 }, { rent: { month: 360, setup: 36, hour: 1, cur: 'EUR' } }, 1).month, 41 * 25, 1e-9, 'hourly is cheaper');
  // half busy: (20 + (100 - 20) / 2) W = 60 W; overloaded machines run at full power
  near(E.monthly(cs, { ...own, idle: 20 }, 1, 0.5).power, 0.06 * 730 * 6 / 1.21, 1e-9, 'idle and busy power');
  near(E.monthly(cs, { ...own, idle: 20 }, 1, 3).power, 0.1 * 730 * 6 / 1.21, 1e-9, 'power is capped');
  near(E.monthly(cs, { ...own, idle: 20, wattIn: 140 }, 1, 0.5, 0.5).power, 0.07 * 730 * 6 / 1.21, 1e-9, 'half of the busy time on prompts at 140 W');
  // a commitment is used when chosen and cheaper, also for machines that run only part of the month
  const r = { rent: { hour: 2, c1: 1000, cur: 'USD' } };
  assert.deepEqual(E.monthly({ ...cs, commit: 1 }, r, 2), { month: 2 * 1000 * 20, committed: 1 });
  assert.deepEqual(E.monthly({ ...cs, commit: 1, hours: 40 }, r, 1), { month: 2 * 40 * 20 });
  assert.deepEqual(E.monthly({ ...cs, commit: 3 }, r, 1), { month: 2 * 730 * 20 }, 'no 3-year price');
  near(E.costPer1M(1000, cs), 100, 1e-9, 'cost per 1M output tokens');
  near(E.costPer1M(1000, cs, 2), 200, 1e-9, 'an overloaded machine delivers half of them');
});

test('volume: busy share, cached API input, cost by volume', () => {
  const cs = { rate: { EUR: 25, USD: 20 }, vat: false, hours: 100, amort: 36, kwh: 6, tin: 36, tout: 3.6, cached: 0 };
  // 3.6M tokens at 100 tok/s = 10 h; 36M input tokens = 9 000 prompts of 4 000 tokens, 4 s each = 10 h; together 20 of 100 hours
  const p = { tpsGen: 100, ttft: 4 }, s = { prompt: 4000 };
  assert.deepEqual(E.busyShare(cs, p, s), { load: 0.2, reading: 0.5 });
  near(E.busyShare(cs, { ...p, copies: 2 }, s).load, 0.15, 1e-9, 'copies process prompts in parallel');
  const api = { pin: 1, pout: 5, pcache: 0.1, cur: 'USD' };
  near(E.apiPrice(cs, api), (36 + 18) * 20, 1e-9, 'API without cache');
  near(E.apiPrice({ ...cs, cached: 0.9 }, api), (3.6 + 3.24 + 18) * 20, 1e-9, '90 % of the input from cache');
  near(E.apiPrice({ ...cs, cached: 0.9 }, { ...api, pcache: undefined }), (36 + 18) * 20, 1e-9, 'no cache price published');
  // five times the volume just fits, a little more needs a second machine
  const h = { rent: { hour: 1, cur: 'USD' } }, row = { h, u: 1, load: 0.2 };
  assert.deepEqual([1, 5, 5.1].map(k => E.costAt(cs, row, k)), [2000, 2000, 4000]);
  // the busiest hour decides about the number of machines: 0.2 · 2.5 · 2 = 1, more needs another one
  assert.deepEqual([2, 2.1].map(k => E.costAt({ ...cs, peak: 2.5 }, row, k)), [2000, 4000]);
  assert.equal(E.costAt(cs, { api, month: 100 }, 3), 300);
});

test('a prompt longer than the context of the model takes the same time per token', () => {
  // the comparison keeps the entered prompt, the main table cuts it to the context: the same volume must give the same load
  const m = E.modelFromEntry(entry('Qwen/Qwen3-8B')), cs = { tin: 100, tout: 2, hours: 730 };
  const load = prompt => { const s = scen({ ctx: 4 * m.maxCtx, prompt, out: 500 }); return E.busyShare(cs, E.perf(m, Q('q4'), s, E.memory(m, Q('q4'), s), hw('own-pro6000')), s).load; };
  near(load(3 * m.maxCtx), load(m.maxCtx), 1e-9, 'load');
});

test('cost curves may cross more than once', () => {
  assert.deepEqual(E.cheaperSpans([1, 1, 3, 3, 2], [2, 1, 2, 2, 2]), [[0, 1], [4, 4]]);
  assert.deepEqual([E.cheaperSpans([1, 1], [2, 2]), E.cheaperSpans([3, 3], [2, 2])], [[[0, 1]], []]);
});

test('machines that may be interrupted have no commitment price', () => {
  // committed use discounts and reservations belong to the regular machines
  for (const h of HW.hw.filter(h => /DWS|spot/.test(h.sub))) assert.ok(!h.rent.c1 && !h.rent.c3, h.id);
});

test('every hosted API says how long ahead a model ends', () => {
  for (const a of HW.api) assert.ok(a.end?.txt && /^https:/.test(a.end.src), `${a.provider}: ${a.model}`);
  assert.equal(HW.retire, undefined);
});

test('load of a machine with several GPUs counts a copy of the model on each of them', () => {
  const m = E.modelFromEntry(entry('Qwen/Qwen3-8B')), four = hw('gcp-g2-standard-48'), q = Q('q4'), cs = { tin: 100, tout: 10, hours: 730 };
  const one = { ...four, n: 1, mem: four.mem / 4, bw: four.bw / 4, tf: four.tf / 4 };
  const load = (h, users) => { const s = scen({ users, ctx: 8192, prompt: 2000, out: 500 }); return E.busyShare(cs, E.perf(m, q, s, E.memory(m, q, s), h), s).load; };
  const speed = h => { const s = scen({ users: 1, ctx: 8192, prompt: 2000, out: 500 }); return E.perf(m, q, s, E.memory(m, q, s), h).tps1; };
  near(speed(four), speed(one), 1e-9, 'a copy is as fast as the same card alone');
  near(load(four, 1), load(one, 1) / 4, 1e-9, 'one user: the other cards take the next requests');
  near(load(four, 8), load(one, 2) / 4, 1e-9, 'two users per card');
  assert.ok(load(four, 5) <= load(four, 1), 'more users never lower the capacity');
});

test('hardware data are complete', () => {
  const ids = new Set();
  for (const h of HW.hw) {
    assert.ok(!ids.has(h.id), `duplicate ${h.id}`); ids.add(h.id);
    for (const k of ['mem', 'bw', 'tf', 'n']) assert.ok(h[k] > 0, `${h.id}.${k}`);
    assert.ok(h.buy ? typeof h.buyVat === 'boolean' && h.watt > 0 : (h.rent.hour > 0 || h.rent.month > 0) && HW.rates[h.rent.cur] > 0, `${h.id}: price`);
    assert.ok(Array.isArray(h.geo) && h.geo.length && /^https:/.test(h.src), `${h.id}: region and source`);
  }
});

test('the same GPU has the same specification everywhere', () => {
  const seen = {};
  for (const h of HW.hw) {
    const g = h.sub.match(/\d+× (.+? \d+) GB/)?.[1];
    if (!g || g === 'A100 80') continue; // A100 80 GB is sold as SXM (2039 GB/s) and PCIe (1935 GB/s)
    const spec = `${h.bw / h.n}/${h.tf / h.n}/${h.ecc || 1}`;
    assert.equal(seen[g] ??= spec, spec, `${h.id}: ${g}`);
  }
});

test('calibration stays accurate on held-out models', () => {
  assert.ok(BENCH.summary.points >= 900, 'enough measurements');
  assert.ok(BENCH.summary.gen <= 27, `generation error ${BENCH.summary.gen} %`);
  assert.ok(BENCH.summary.genMulti <= 32, `multi-user error ${BENCH.summary.genMulti} %`);
  assert.ok(BENCH.summary.prompt <= 38, `prompt error ${BENCH.summary.prompt} %`);
});

test('no measurement is counted twice', () => {
  const seen = new Map();
  for (const b of require('../data/serving.json').series) for (const [users, , ttft] of b.runs) {
    if (!ttft) continue;
    const key = [b.model, b.gpu, b.n, users, b.date, ttft.toPrecision(3), b.isl > 3000].join('|'), other = seen.get(key);
    assert.ok(!other || other === b, `${key}: listed in two series`);
    seen.set(key, b);
  }
});

test('several users: KV cache limits, queueing and prompt share', () => {
  const m = E.modelFromEntry(entry('unsloth/Llama-3.3-70B-Instruct')), s = scen({ ctx: 8192 }), mem = E.memory(m, Q('fp8'), s);
  const gpu = { kind: 'gpu', vendor: 'nvidia', mem: 141, bw: 4800, tf: 989, n: 1 };
  // (141 GiB · 0.92 − weights − runtime reserve) / (327 680 bytes per token · 8192 tokens)
  assert.equal(E.maxUsers(mem, gpu), Math.floor((141 * 2 ** 30 * 0.92 - mem.W - 1e9 - 0.06 * mem.W) / (327680 * 8192)));
  const run = o => E.perf(m, Q('fp8'), { ...s, users: 8, ...o }, E.memory(m, Q('fp8'), { ...s, users: 8 }), gpu);
  assert.equal(run({}).engine, 'vllm');
  assert.ok(run({ out: 500 }).tpsAgg < run({}).tpsAgg, 'prompts of others slow generation');
  near(run({ out: 500, cached: 1 }).tpsAgg, run({}).tpsAgg, 1e-9, 'a fully cached prompt costs nothing');
  // more users than the KV cache can hold: the running ones keep their speed, the others queue
  const cap = E.maxUsers(mem, gpu), many = E.perf(m, Q('fp8'), { ...s, users: cap + 10, out: 500 }, E.memory(m, Q('fp8'), { ...s, users: cap + 10 }), gpu), full = E.perf(m, Q('fp8'), { ...s, users: cap, out: 500 }, E.memory(m, Q('fp8'), { ...s, users: cap }), gpu);
  assert.deepEqual([full.fit, many.fit, many.active], ['ok', 'queue', cap]);
  near(many.tpsAgg, full.tpsAgg, 1e-9, 'throughput stays at the capacity limit');
  near(many.ttftMax, full.ttftMax + 10 * 500 / full.tpsAgg, 1e-9, 'queueing time');
  near(run({}).ttftMax, 8 * run({}).ttft, 1e-9, 'the last of 8 simultaneous prompts waits for all');
});

test('n-gram table may stay in system RAM', () => {
  // Qwen4-35B-A3B: 10M rows of 2048 values; published llama.cpp Q4_K_M runs on one 32 GB RTX 5090 reach 169-231 tok/s
  const m = E.modelFromEntry(entry('Qwen/Qwen4-35B-A3B')), s = scen({ ctx: 16384 }), mem = E.memory(m, Q('q4'), s);
  assert.equal(m.ngram, 10e6 * 2048);
  const gpu = { kind: 'gpu', vendor: 'nvidia', mem: 32, bw: 1792, tf: 419, n: 1, ram: 64 };
  const p = E.perf(m, Q('q4'), s, mem, gpu);
  assert.equal(p.fit, 'ok');
  assert.ok(p.tps1 > 150 && p.tps1 < 235, `${p.tps1} tok/s`);
  assert.equal(E.perf(m, Q('q4'), s, mem, { ...gpu, ram: 8 }).fit, 'off', 'without RAM for the whole table only a partial offload is left');
});

test('speculative decoding matches published medians and fades with users', () => {
  const dense = E.modelFromEntry(entry('unsloth/Llama-3.3-70B-Instruct')), moe = E.modelFromEntry(entry('Qwen/Qwen3-30B-A3B'));
  near(E.specBoost(dense, 1), 2.1, 0.05, 'dense, one user');
  near(E.specBoost(moe, 1), 1.4, 0.05, 'MoE, one user');
  near(E.specBoost(dense, 1, 'dflash2'), 2.9, 0.05, 'block drafts, dense');
  near(E.specBoost(moe, 1, 'dflash2'), 1.7, 0.05, 'block drafts, MoE');
  assert.ok(E.specBoost(moe, 8, 'dflash2') < E.specBoost(moe, 8, 'mtp'), 'block drafts of MoE models fade faster');
  assert.ok(E.specBoost(dense, 64) < 1.3 && E.specBoost(moe, 32) < 1.05 && E.specBoost(moe, 1000) >= 1);
  const s = scen(), mem = E.memory(moe, Q('q4'), s), run = spec => E.perf(moe, Q('q4'), { ...s, spec }, mem, hw('own-pro6000'));
  near(run(true).tps1 / run(false).tps1, E.specBoost(moe, 1), 1e-9, 'applied to generation');
  assert.equal(run(true).ttft, run(false).ttft);
});

test('memory of a Mac: share for the GPU by size, as reported by Metal', () => {
  const gib = (mem, wired) => E.usableBytes({ kind: 'apple', mem }, 1, wired) / 2 ** 30;
  for (const [mem, limit] of [[16, 11.84], [24, 17.76], [32, 24.96], [36, 28.08], [48, 37.44], [64, 51.84], [128, 107.52], [256, 222.72], [512, 464]]) near(gib(mem), limit, 0.002, mem + ' GB');
  near(gib(64, true), 57.6, 1e-9, 'raised limit');
  assert.ok(gib(512, true) >= gib(512), 'raising never lowers it');
});

test('n-gram table: on the SSD of a Mac only when the memory is short', () => {
  // 20.48B of 56.8B parameters are a table that is only looked up; oMLX keeps it on the SSD
  const m = { ...E.modelFromEntry(entry('Qwen/Qwen3-30B-A3B')), qs: {} }, big = { ...m, total: m.total + 20e9, ngram: 20e9 }, s = scen({ ctx: 8192 }), q = Q('q4'), mem = E.memory(big, q, s);
  const mac = gb => ({ kind: 'apple', mem: gb, bw: 170, tf: 18.5, n: 1, unified: true });
  const need = mem.need / E.macShare(64) / 2 ** 30, short = E.perf(big, q, s, mem, mac(need - 4)), enough = E.perf(big, q, s, mem, mac(need + 4));
  assert.deepEqual([enough.fit, enough.tableOnSsd, short.fit], ['ok', undefined, 'ok']);
  near(short.tableOnSsd, 20e9 * mem.bpw, 1, 'the whole table');
  near(short.tps1 / enough.tps1, 0.95, 1e-6, 'slower generation');
  near(short.ttft, enough.ttft, 1e-9, 'prompts unchanged');
  assert.equal(E.perf(big, q, s, mem, { ...hw('own-strixhalo'), mem: need - 4 }).tableOnSsd, undefined, 'other machines with unified memory: not measured');
});

test('linked GB10 machines', () => {
  // NVIDIA, Qwen3.8-27B NVFP4 on DGX Spark: 11.86 / 21.71 / 36.34 tok/s on 1 / 2 / 4 units
  const m = E.modelFromEntry(entry('unsloth/Llama-3.3-70B-Instruct')), s = scen({ ctx: 4096 }), spark = { ...hw('own-dgxspark'), mem: 1000 };
  const speed = (q, u) => E.perf(m, Q(q), s, E.memory(m, Q(q), s), spark, u).tps1;
  near(speed('nvfp4', 2) / speed('nvfp4', 1), 21.71 / 11.86, 0.15, '2 units');
  near(speed('nvfp4', 4) / speed('nvfp4', 1), 36.34 / 11.86, 0.15, '4 units');
  assert.ok(speed('q4', 2) < speed('q4', 1), 'llama.cpp only adds memory');
});

test('speeds come with an interval', () => {
  const m = E.modelFromEntry(entry('Qwen/Qwen3-30B-A3B')), s = scen({ users: 4, out: 500 }), mem = E.memory(m, Q('q4'), s);
  for (const id of ['own-pro6000', 'own-dgxspark', 'own-strixhalo', 'apple-macstudio-applem5max-18-40-128']) {
    const p = E.perf(m, Q('q4'), s, mem, hw(id));
    assert.ok(p.range1[0] < p.tps1 && p.tps1 < p.range1[1], id);
    assert.ok(p.rangeAgg[0] < p.tpsAgg && p.tpsAgg < p.rangeAgg[1], id);
  }
  assert.equal(E.perf(m, Q('bf16'), s, E.memory(m, Q('bf16'), s), { kind: 'tpu', mem: 500, bw: 6000, tf: 1000, n: 1 }).range1, null, 'nothing measured on TPU');
});

test('several GPUs: independent copies when the model fits on one', () => {
  const m = E.modelFromEntry(entry('openai/gpt-oss-20b')), q = Q('native'), s = scen({ users: 64, ctx: 8192, out: 500 }), mem = E.memory(m, q, s);
  const one = { kind: 'gpu', vendor: 'nvidia', mem: 96, bw: 1792, tf: 503.8, n: 1 }, four = { ...one, mem: 384, bw: 7168, tf: 2015.2, n: 4, link: 'pcie' };
  const p = E.perf(m, q, s, mem, four);
  assert.equal(p.copies, 4);
  assert.ok(p.tpsAgg <= 4 * E.perf(m, q, s, mem, one).tpsAgg, 'copies never beat linear scaling');
  // users above the capacity of the copies wait, the total speed stays
  const long = users => { const x = scen({ users, ctx: 131072, out: 500 }); return E.perf(m, q, x, E.memory(m, q, x), { ...four, mem: 96 }); };
  const room = long(long(1).room).room, [full, over] = [long(room), long(room + 1)];
  assert.deepEqual([full.copies, full.fit, over.copies, over.fit, over.active], [4, 'ok', 4, 'queue', room]);
  near(over.tpsAgg, full.tpsAgg, 1e-9, 'no jump at the limit');
  // 5 users on 4 cards: one card serves two, the others one each
  const single = E.perf(m, q, scen({ users: 1, ctx: 8192, out: 500 }), E.memory(m, q, scen({ users: 1, ctx: 8192 })), one).tpsAgg, pair = E.perf(m, q, scen({ users: 2, ctx: 8192, out: 500 }), E.memory(m, q, scen({ users: 2, ctx: 8192 })), one).tpsAgg;
  const five = scen({ users: 5, ctx: 8192, out: 500 }), p5 = E.perf(m, q, five, E.memory(m, q, five), four);
  if (p5.copies) near(p5.tpsAgg, pair + 3 * single, 1e-9, 'uneven split');
  // llama.cpp places whole layers on GPUs: memory adds up, speed does not
  const big = E.modelFromEntry(entry('unsloth/Llama-3.3-70B-Instruct')), s1 = scen(), m1 = E.memory(big, Q('q8'), s1), two = { ...one, mem: 96, bw: 2688, tf: 516, n: 2, link: 'pcie' };
  near(E.perf(big, Q('q8'), s1, m1, two).tps1, E.perf(big, Q('q8'), s1, m1, { ...one, bw: 1344, tf: 258 }).tps1, 1e-9, 'layer split');
});

test('looped transformer: repeated layers cost speed, not memory', () => {
  // GLM-5.4: 26 + 28 + 24 layers, the middle block runs twice = 106 layer passes; the second pass keeps a 128-token window (SGLang cookbook)
  const c = { hidden_size: 6144, num_hidden_layers: 78, num_attention_heads: 64, intermediate_size: 12288, vocab_size: 154880, max_position_embeddings: 1048576, kv_lora_rank: 512, qk_head_dim: 256, qk_rope_head_dim: 64,
    n_routed_experts: 256, num_experts_per_tok: 8, n_shared_experts: 1, num_nextn_predict_layers: 1, moe_intermediate_size: 2048, first_k_dense_replace: 3, layer_types: Array(78).fill('indexed_attention') };
  const st = { total: 754e9, totalFileSize: 780e9 }, big = { kind: 'gpu', vendor: 'nvidia', mem: 2304, bw: 64000, tf: 40000, n: 8 }, s = scen({ ctx: 10000 });
  const [flat, loop] = [c, { ...c, loop_layers: 28, loop_cycles: 2, loop_swa_window: 128 }].map(x => E.normalize(E.trimConfig(x), st, 'x/y'));
  const [mf, ml] = [flat, loop].map(m => E.memory(m, Q('native'), s));
  assert.equal(ml.W, mf.W);
  assert.equal(ml.kvTotal - mf.kvTotal, 28 * (512 + 64) * 2 * 128);
  near(loop.active * 106 / 78 / 1e9, 56, 0.05, 'compute-equivalent active parameters');
  const [pf, pl] = [E.perf(flat, Q('native'), s, mf, big), E.perf(loop, Q('native'), s, ml, big)];
  assert.ok(pl.tps1 < pf.tps1 && pl.tps1 > pf.tps1 * 78 / 106 * 0.98, 'slower by at most the extra passes');
  near(pl.ttft / pf.ttft, 106 / 78, 0.02, 'prompt processing');
  // weights left in RAM are read again in every pass
  const small = { kind: 'gpu', vendor: 'nvidia', mem: 384, bw: 6400, tf: 1000, n: 1, ram: 2048, cpubw: 400 }, [of, ol] = [[flat, mf], [loop, ml]].map(([m, mem]) => E.perf(m, Q('native'), scen({ ctx: 10000, prompt: 1 }), mem, small));
  assert.equal(of.fit, 'off');
  near(ol.ttft / of.ttft, 106 / 78, 0.02, 'prompt processing with offload');
});

test('best quantization for a given machine', () => {
  const m = E.modelFromEntry(entry('unsloth/Llama-3.3-70B-Instruct')), s = scen({ ctx: 8192 }), mac = mem => ({ kind: 'apple', mem, bw: 800, tf: 30 });
  const bits = r => r.mem.W * 8 / m.total;
  assert.equal(E.bestQuant(m, s, mac(16), 1), null, 'a 70B model does not run on 16 GB');
  const slow = E.bestQuant(m, s, mac(512), 1), fast = E.bestQuant(m, s, mac(512), 1e6);
  assert.equal(slow.q.id, 'native', 'the most precise one when the target speed is low');
  assert.ok(bits(fast) >= 4 && bits(fast) < 5 && fast.p.tps1 > slow.p.tps1, 'the fastest one with about 4 bits when nothing reaches the target');
  const tight = E.bestQuant(m, s, mac(64), 1);
  assert.ok(tight.p.fit === 'ok' && tight.mem.need <= E.usableBytes(mac(64)), 'fits in the usable memory');
  for (const h of HW.hw) for (const q of E.quantChoices(m, h)) assert.ok(E.fmtSupported(q, h, m), `${h.id} ${q.id}`);
  // packed native weights (MXFP4) need vLLM, a Mac gets the GGUF or MLX file
  assert.ok(!E.quantChoices(E.modelFromEntry(entry('openai/gpt-oss-120b')), mac(128)).some(q => q.id === 'native'));
  // published files that only vLLM reads (NVFP4) must not hide the model from a Mac: Q8 and Q4 stay available as an estimate
  const c = { hidden_size: 4096, num_hidden_layers: 40, num_attention_heads: 32, vocab_size: 128000 }, e = { id: 'x/y', c, st: { total: 100e9, totalFileSize: 105e9 }, r: { nvfp4: { repo: 'x/y-NVFP4', size: 58e9 } } };
  assert.deepEqual(E.quantChoices(E.modelFromEntry(e), mac(512)).map(q => q.id), ['q8', 'q4']);
});

test('cluster size: the smallest one that holds everybody, within the limit', () => {
  const m = E.modelFromEntry(entry('unsloth/Llama-3.3-70B-Instruct')), s = scen({ ctx: 8192 }), q = Q('q8'), mem = E.memory(m, q, s), h = { kind: 'apple', mem: 64, bw: 400, tf: 20, maxUnits: 4 };
  assert.deepEqual([E.pickUnits(m, q, s, mem, h).u, E.pickUnits(m, q, s, mem, h).p.fit], [2, 'ok']);
  assert.equal(E.pickUnits(m, q, s, mem, h, 1).p.fit, 'no');
  assert.equal(E.pickUnits(m, q, s, mem, h, 4, u => u < 2).u, 1, 'the budget stops the cluster');
});

test('linked Macs: only Thunderbolt 5 and MLX formats split every layer', () => {
  const at = (id, q, h, u, ctx = 8320) => { const m = E.modelFromEntry(entry(id)), s = scen({ ctx, prompt: 8192, fill: 1 }), big = { ...h, mem: 4096 }; return E.perf(m, Q(q), s, E.memory(m, Q(q), s), big, u); };
  const ultra = { kind: 'apple', chip: 'Apple M5 Ultra', mem: 512, bw: 1200, tf: 128 }, dense = 'unsloth/Llama-3.3-70B-Instruct', moe = 'Qwen/Qwen3-30B-A3B';
  const gain = (id, q, h, u) => at(id, q, h, u).tps1 / at(id, q, h, 1).tps1;
  // Apple, MLX on M5 Ultra: dense models 1.69x and 1.78x on two machines, 2.58x and 3.03x on four
  near(gain(dense, 'bf16', ultra, 2), 1.73, 0.08, 'dense, 2 machines');
  near(gain(dense, 'bf16', ultra, 4), 2.8, 0.12, 'dense, 4 machines');
  assert.ok(gain(moe, 'q4', ultra, 4) > 1 && gain(moe, 'q4', ultra, 4) < gain(dense, 'q4', ultra, 4), 'MoE models gain less');
  assert.ok(gain(dense, 'q6', ultra, 2) < 1, 'GGUF sizes run on llama.cpp, which only passes the layers on');
  assert.ok(gain(dense, 'q4', ultra, 3) < 1, '64 attention heads cannot be divided by three');
  const kv = nKV => E.macTensor({ nH: 96, nKV }, Q('q4'), ultra, 3);
  assert.deepEqual([8, 6, 1].map(kv), [false, true, true], 'KV heads must be divided or repeated too');
  assert.ok(gain(dense, 'q4', { ...ultra, chip: 'Apple M6' }, 2) < 1, 'Thunderbolt 4 has no RDMA');
  const rdma = chip => E.hasRdma({ kind: 'apple', chip });
  assert.deepEqual(['Apple M6', 'Apple M4', 'Apple M3 Max', 'Apple M4 Pro', 'Apple M5 Max', 'Apple M3 Ultra', 'Apple M2 Ultra'].map(rdma), [false, false, false, true, true, true, false]);
});

test('the gain of linked Macs that nobody measured is marked and its interval includes the speed without it', () => {
  const m = E.modelFromEntry(entry('unsloth/Llama-3.3-70B-Instruct')), s = scen({ ctx: 8192 }), h = chip => ({ kind: 'apple', chip, mem: 128, bw: 614, tf: 64 });
  const at = (chip, q, u) => E.perf(m, Q(q), s, E.memory(m, Q(q), s), h(chip), u), max = at('Apple M5 Max', 'q4', 2), ultra = at('Apple M5 Ultra', 'q4', 2), slow = at('Apple M6', 'q4', 2);
  assert.deepEqual([max.guess, ultra.guess, slow.guess, at('Apple M5 Max', 'q4', 1).guess, at('Apple M5 Max', 'q6', 2).guess].map(Boolean), [true, false, false, false, false]);
  assert.equal(max.tps1, ultra.tps1);
  assert.deepEqual([max.range1[0], max.range1[1], max.rangeTtft[0], max.rangeTtft[1]], [slow.range1[0], ultra.range1[1], ultra.rangeTtft[0], slow.rangeTtft[1]]);
  assert.equal(max.rangeAgg[0], slow.rangeAgg[0]);
});

test('Inkling 2: looped layers with a KV cache of every pass', () => {
  // config of Inkling 2 Mini: 24 layers, four of them global; layers 6-17 run three times = 48 passes, 8 of them global, 40 with a window of 1,024 tokens
  const local = [0, 1, 2, 3, 4, 6, 7, 8, 9, 10, 12, 13, 14, 15, 16, 18, 19, 20, 21, 22];
  const cfg = { text_config: { model_type: 'inkling2_loop_text', model_max_length: 1048576, hidden_size: 2304, num_hidden_layers: 24, vocab_size: 201024, num_attention_heads: 24, num_key_value_heads: 8, head_dim: 128,
    local_layer_ids: local, sliding_window_size: 1024, n_routed_experts: 128, num_experts_per_tok: 8, n_shared_experts: 0, intermediate_size: 1152, loop_config: { core_start: 6, core_end: 18, num_passes: 3 } } };
  const c = E.trimConfig(cfg), m = E.normalize(c, { total: 26.4e9, totalFileSize: 19.5e9 }, 'x/y');
  assert.deepEqual([m.L, m.loop, m.full, m.slide, m.win, m.maxCtx], [24, 24, 8, 40, 1024, 1048576]);
  assert.deepEqual(E.trimConfig(c), c, 'trimming twice changes nothing');
  assert.equal(E.memory(m, Q('q4'), scen({ ctx: 10000 })).kvTotal, 2 * 8 * 128 * 2 * (8 * 10000 + 40 * 1024));
  near(m.active * 48 / 24 / 1e9, 5.4, 0.12, 'effective active parameters of the model card');
  assert.deepEqual(problems({ id: 'x/y', c, st: { total: 26.4e9, totalFileSize: 19.5e9 } }), []);
  const odd = o => E.memory(E.normalize({ ...c, ...o }, { total: 26.4e9 }, 'x/y'), Q('q4'), scen({ ctx: 10000 })).kvTotal;
  assert.ok(odd({ loop_cycles: 1e6 }) < 64 * odd({}), 'absurd number of passes');
  assert.ok(odd({ loop_start: -3 }) >= odd({ loop_cycles: 1 }), 'block outside the model');
  assert.equal(E.normalize(E.trimConfig({ ...cfg.text_config, loop_config: undefined }), { total: 26.4e9 }, 'x/y').loop, 0, 'without the loop');
  near(E.normalize(c, null, 'x/y').total, E.normalize({ ...c, loop_cycles: 1 }, null, 'x/y').total, 1e-9, 'repeated passes add no weights');
});

test('dense layers listed one by one and the lookup table are not counted as active experts', () => {
  // Flint 1.1: 49 layers, the first two dense, about 2.5B active parameters (model card)
  const c = { hidden_size: 2048, num_hidden_layers: 49, num_attention_heads: 32, num_key_value_heads: 4, head_dim: 128, intermediate_size: 6144, moe_intermediate_size: 512, num_experts: 256, num_experts_per_tok: 6, shared_expert_intermediate_size: 1024, vocab_size: 150144, mlp_only_layers: [0, 1] };
  near(E.normalize(E.trimConfig(c), { total: 39.785e9 }, 'x/y').active / 1e9, 2.5, 0.05, 'Flint 1.1');
  const act = o => E.normalize(E.trimConfig({ ...c, ...o }), { total: 39.785e9 }, 'x/y');
  assert.equal(act({ first_k_dense_replace: 2 }).active, act({}).active, 'the same layers named twice');
  assert.ok(act({ mlp_only_layers: Array.from({ length: 200 }, (_, i) => i) }).active <= 39.785e9, 'more layers than the model has');
  // Qwen4 35B under another name: 56.8B parameters, 20.5B of them in the n-gram table, 3-4B active
  const q4 = { hidden_size: 2048, num_hidden_layers: 40, num_attention_heads: 16, num_key_value_heads: 2, head_dim: 256, num_experts: 256, num_experts_per_tok: 8, moe_intermediate_size: 512, shared_expert_intermediate_size: 512, mtp_num_hidden_layers: 1, vocab_size: 248320, ngram_vocab_size_base: 10000000, ple_embed_dim: 2048 };
  const t = E.normalize(E.trimConfig(q4), { total: 56.8e9 }, 'me/finetune');
  assert.ok(t.ngram === 20.48e9 && t.active > 2.5e9 && t.active < 4.5e9, `active ${t.active / 1e9}B`);
});

test('sparse attention: vLLM reads the selected tokens only', () => {
  const c = { hidden_size: 2048, num_hidden_layers: 40, num_attention_heads: 16, num_key_value_heads: 2, head_dim: 256, vocab_size: 1000, max_position_embeddings: 1048576 }, sparse = { ...c, indexer_budget: 2048, indexer_head_dim: 128, indexer_kv_heads: 1, indexer_compress_ratio: 4 };
  const gpu = { kind: 'gpu', vendor: 'nvidia', n: 1, mem: 288, bw: 8000, tf: 5000, fp8: true }, mac = { kind: 'apple', mem: 512, bw: 1200, tf: 128 };
  const at = (cfg, q, h, ctx) => { const m = E.normalize(E.trimConfig(cfg), { total: 30e9 }, 'x/y'), s = scen({ ctx, fill: 1 }); return E.perf(m, Q(q), s, E.memory(m, Q(q), s), h); };
  assert.ok(at(sparse, 'fp8', gpu, 200000).tps1 > at(c, 'fp8', gpu, 200000).tps1);
  assert.equal(at(sparse, 'fp8', gpu, 2000).tps1, at(c, 'fp8', gpu, 2000).tps1, 'short context');
  assert.equal(at(sparse, 'q4', mac, 200000).tps1, at(c, 'q4', mac, 200000).tps1, 'llama.cpp and MLX as before');
});

test('prices belong to known items and API rows have unique ids', () => {
  const base = require('../data/hardware.base.json'), prices = require('../data/prices.json');
  const ids = [...base.hw.map(h => h.id), ...base.api.map(a => `api-${a.provider}-${a.name}`)];
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(Object.keys(prices).filter(id => !ids.includes(id)), []);
  for (const a of HW.api) assert.ok(a.pin > 0 && a.pout > 0 && !('key' in a), a.name);
  // every fetched field (price, setup fee, cached input) reaches the page
  const items = new Map([...HW.hw.map(h => [h.id, { ...h, ...h.rent }]), ...HW.api.map(x => [`api-${x.provider}-${x.name}`, x])]);
  for (const [id, { date, ...p }] of Object.entries(prices)) for (const [k, v] of Object.entries({ ...p, asOf: date })) assert.equal(items.get(id)[k], v, `${id} ${k}`);
  assert.ok([...HW.hw, ...HW.api].filter(x => x.auto).length > 0.85 * ids.length, 'most prices are refreshed automatically');
});

test('natively quantized weights need a chip with FP8 arithmetic', () => {
  const r1 = E.modelFromEntry(entry('deepseek-ai/DeepSeek-R1')), llama = E.modelFromEntry(entry('unsloth/Llama-3.3-70B-Instruct')); // FP8 and BF16 files
  const v6e = { kind: 'tpu', fp8: false }, v7x = { kind: 'tpu', fp8: true }, ids = (m, h) => E.quantChoices(m, h).map(q => q.id);
  assert.deepEqual([E.fmtSupported(Q('native'), v6e, r1), E.fmtSupported(Q('native'), v7x, r1), E.fmtSupported(Q('native'), v6e, llama)], [false, true, true]);
  assert.ok(E.fmtSupported(Q('bf16'), v6e, r1) && !E.fmtSupported(Q('fp8'), v6e, r1));
  assert.deepEqual(ids(r1, v6e), ['bf16']);
  assert.ok(ids(r1, v7x).includes('native') && !ids(r1, v7x).includes('bf16'));
  // Q8 of an FP8 model is no better than the original where vLLM runs, a Mac needs it
  assert.ok(!ids(r1, hw('own-pro6000')).includes('q8') && ids(r1, { kind: 'apple' }).includes('q8'));
});

test('n-gram table and copies: every card is short of memory on its own', () => {
  const m = { ...E.modelFromEntry(entry('Qwen/Qwen3-30B-A3B')), qs: {} }, big = { ...m, total: m.total + 20e9, ngram: 20e9 }, q = Q('q4');
  const card = { kind: 'gpu', vendor: 'nvidia', mem: 32, bw: 1792, tf: 210, n: 1, ram: 64 }, two = { ...card, mem: 64, bw: 3584, tf: 420, n: 2, link: 'pcie', ram: 128 };
  const at = (users, h, model = big) => { const s = scen({ users, ctx: 8192, out: 500 }); return E.perf(model, q, s, E.memory(model, q, s), h); };
  const one = at(1, card), pair = at(2, two);
  assert.deepEqual([one.fit, pair.fit, pair.copies], ['ok', 'ok', 2]);
  near(pair.tableInRam, one.tableInRam, 1, 'one table for each copy');
  near(pair.tpsAgg, 2 * one.tpsAgg, 1e-9, 'the table is not read as inactive experts');
  assert.equal(at(2, { ...two, ram: 20 }).copies, undefined, 'the RAM holds one table, not two');
  let last = 0;
  for (let users = 2; users <= 200; users += 2) { const { tpsAgg } = at(users, two); assert.ok(tpsAgg >= last * 0.99, users + ' users'); last = tpsAgg; }
});

test('n-gram table: places for users count with the table moved out', () => {
  const m = { ...E.modelFromEntry(entry('Qwen/Qwen3-30B-A3B')), qs: {} }, big = { ...m, total: m.total + 20e9, ngram: 20e9 }, q = Q('q4');
  const at = (users, h) => { const s = scen({ users, ctx: 32768, out: 500 }); return E.perf(big, q, s, E.memory(big, q, s), h); };
  for (const h of [{ kind: 'apple', mem: 64, bw: 300, tf: 30, n: 1, unified: true }, { kind: 'gpu', vendor: 'nvidia', mem: 48, bw: 1344, tf: 258, n: 1, ram: 64 }]) {
    const first = at(1, h), { room } = first;
    assert.ok(!first.tableOnSsd && !first.tableInRam, 'one user: the table stays in');
    assert.deepEqual([at(room, h).fit, at(room + 1, h).fit, at(room + 1, h).active, at(room, h).room], ['ok', 'queue', room, room], h.kind);
    const over = at(room + 10, h);
    near(over.ttftMax, room * over.ttft + 10 * 500 / over.tpsAgg, 1e-9, 'the queue moves at the shown speed');
  }
});

test('places on several GPUs: nobody waits up to the limit, the next one does', () => {
  let moved = 0;
  for (const id of ['unsloth/Llama-3.3-70B-Instruct', 'Qwen/Qwen3-30B-A3B']) for (const ctx of [8192, 32768, 131072]) for (const mem of [24, 48, 80, 96]) for (const link of ['pcie', 'nvlink']) for (const id2 of ['q4', 'fp8']) {
    const m = { ...E.modelFromEntry(entry(id)), qs: {} }, q = Q(id2), h = { kind: 'gpu', vendor: 'nvidia', mem: mem * 4, bw: 4 * 1500, tf: 4 * 200, n: 4, link, ram: 64 };
    const at = users => { const s = scen({ users, ctx, out: 500 }); return E.perf(m, q, s, E.memory(m, q, s), h); }, s = scen({ users: 1, ctx, out: 500 }), p = at(1);
    if (p.fit !== 'ok') continue;
    const n = E.placesOf(m, q, s, h, 1, p);
    assert.equal(at(n).active, n, [id, ctx, mem, link, id2].join());
    assert.ok(at(n + 1).active <= n, [id, ctx, mem, link, id2].join());
    for (let u = 2, step = Math.max(1, Math.floor(n / 60)); u < n; u += step) assert.equal(at(u).active, u, `${[id, ctx, mem, link, id2]}: ${u} of ${n} users`);
    if (n !== p.room) moved++;
  }
  assert.ok(moved > 0, 'the layout changes with the number of users at least once');
});

test('block drafts and MTP of MoE models meet at three users, as the page says', () => {
  const moe = E.modelFromEntry(entry('Qwen/Qwen3-30B-A3B')), better = n => E.specBoost(moe, n, 'mtp') > E.specBoost(moe, n, 'dflash2');
  assert.deepEqual([2, 3, 8].map(better), [false, true, true]);
  for (const f of ['index.html', 'app.js']) assert.match(require('fs').readFileSync(require('path').join(__dirname, '..', 'site', f), 'utf8'), /vychází zhruba od 3 (lidí|uživatelů) naráz/);
});

test('nonsense numbers of heads and experts do not lead to endless places or NaN', () => {
  const c = { num_hidden_layers: 10, hidden_size: 1024, num_attention_heads: 8 }, st = { total: 1e9 };
  for (const x of [0, -4]) assert.equal(E.normalize({ ...c, num_key_value_heads: x }, st, 'a/b').nKV, 8);
  const m = E.normalize({ ...c, num_experts: 4, num_experts_per_tok: 9, moe_intermediate_size: 10 }, st, 'a/b'), s = scen({ users: 5 });
  assert.ok(isFinite(E.perf(m, Q('q4'), s, E.memory(m, Q('q4'), s), hw('own-pro6000')).tpsAgg));
});
