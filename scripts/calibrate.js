// Calibrates the performance model against published measurements:
//   data/benchmarks.json  llama.cpp / MLX, runs [context tokens, users, total generation tok/s, prompt tok/s or null];
//                         out = answer length when the speed is wall clock, i.e. includes prompt processing;
//                         weight = less than 1 for a series measured under doubtful conditions (a laptop on battery);
//                         chunk = the prompt speed belongs to that many new tokens after the given context
//   data/serving.json     vLLM / SGLang / TensorRT-LLM, runs [users, total output tok/s, time to first token (s)];
//                         steady = every request has its own prompt, so throughput includes prompt processing
// Every class is fitted separately (Nelder-Mead on a robust log error with weak priors, each series weighs the same).
// Accuracy is reported on held-out models: each model is predicted by a calibration that never saw it.
// Writes data/calibration.json (embedded into hardware.json by the build) and site/benchmarks.json.
// Usage: node scripts/build.js && node scripts/calibrate.js && node scripts/build.js
const fs = require('fs'), path = require('path'), os = require('os'), { Worker, isMainThread, parentPort, workerData } = require('worker_threads');
const ROOT = path.join(__dirname, '..'), J = p => JSON.parse(fs.readFileSync(path.join(ROOT, p)));
const E = require(path.join(ROOT, 'site', 'engine.js'));
const cat = J('site/catalog.json'), HW = J('site/hardware.json').hw, B = J('data/benchmarks.json'), SV = J('data/serving.json');

// parameter: [prior, prior width in log units, upper bound]
const GEN = { eff: [0.8, 0.3, 1], lay: [0.05, 0.7], kvEff: [0.85, 0.3, 1], attD: [0.055, 1.5, 1], moeLay: [0.03, 1.5], linLay: [0.01, 1.5], mlaLay: [0.01, 1.5], phi: [0.6, 0.7, 1.5], tok: [1, 1, 3] };
const PROMPT = { fl: [0.45, 1, 1.5], moeF: [0.35, 0.7, 1], attE: [0.12, 1, 2], mlaE: [1, 0.7] };
const SERVE = { ...GEN, ...PROMPT, dsaLay: [0.01, 1.5], fl: [0.7, 1, 1.5], attE: [0.2, 1, 2], nv: [0.035, 0.7], pcie: [0.15, 0.7], nvN: [0.0004, 1.5], pcieN: [0.003, 1.5], tpC: [0.93, 0.1, 1], tpP: [0.9, 0.3, 1.2], amdMoe: [0.7, 0.5, 1.3], amdNew: [0.9, 0.3, 1.2], radeon: [0.7, 0.5, 1.3] };

const model = id => { const e = cat.find(x => x.id === id); return e && { ...E.modelFromEntry(e), maxCtx: Infinity }; }; // benchmarks may exceed the nominal context limit
const Q = id => E.QUANTS.find(x => x.id === id);
const skipped = new Set(), cases = [];
for (const b of B) {
  const m = model(b.model), h = b.spec || HW.find(x => x.id === b.hw);
  if (!m || !h) { skipped.add(b.model + ' on ' + (b.hw || b.spec.name)); continue; }
  const hw = { n: 1, ...h, mem: Infinity, ...(b.tf ? { tf: b.tf } : {}) }; // tf: the measured card is a faster edition
  for (const [ctx, users, tps, pp] of b.runs) {
    const s = { ctx: Math.max(1, ctx) + (b.out || 0) / 2, users, kvBytes: 2, prompt: Math.max(1, ctx), wired: true, fill: 1, engine: 'llama', ...(b.out ? { out: b.out } : {}) }, q = Q(b.q);
    cases.push({ b, m, q, s, hw, cls: E.hwClass(hw), mem: E.memory(m, q, s), tps, pp, chunk: b.chunk, w: (b.weight || 1) / b.runs.length, group: b.hw || b.spec.name });
  }
}
const setup = b => [b.model, b.gpu, b.n, b.q, b.engine, b.isl, b.osl].join('|'), setupRuns = {}; // some sources list one setup as several series; together they weigh as one
for (const b of SV.series) setupRuns[setup(b)] = (setupRuns[setup(b)] || 0) + b.runs.length;
for (const b of SV.series) {
  const m = model(b.model), g = SV.gpus[b.gpu], q = Q(b.q);
  if (!m || !g) { skipped.add(b.model + ' on ' + b.gpu); continue; }
  const hw = { kind: 'gpu', vendor: 'nvidia', ...g, n: b.n, mem: g.mem * b.n, bw: g.bw * b.n, tf: g.tf * b.n };
  // requests beyond the KV cache capacity wait in a queue and do not slow the running ones
  const full = { ctx: b.isl + b.osl * 0.75, users: 1, kvBytes: b.kv, prompt: b.isl, fill: 1, engine: 'vllm' };
  const room = E.perf(m, q, full, E.memory(m, q, full), { ...hw, ram: 256 }).room; // RAM may hold an n-gram table
  for (const [N, tps, ttft] of b.runs) {
    const s = { ctx: b.isl + b.osl / 2, users: Math.min(N, Math.max(1, room)), kvBytes: b.kv, prompt: b.isl, fill: 1, engine: 'vllm', ...(b.steady ? { out: b.osl } : {}) };
    cases.push({ b, m, q, s, hw: { ...hw, mem: Infinity }, cls: 'vllm', mem: E.memory(m, q, s), tps, pp: N === 1 && ttft && b.steady ? b.isl / ttft : null, users: N, w: 1 / setupRuns[setup(b)], group: b.gpu });
  }
}
const MIN_PROMPT = 1500; // a fixed start-up time dominates shorter prompts
for (const c of cases) if (c.pp && !c.chunk && c.s.prompt < MIN_PROMPT) c.pp = null;
for (const x of skipped) console.warn('skipped (not in catalog):', x);
const ttft = (c, prompt) => { const s = { ...c.s, ctx: prompt, prompt }; return E.perf(c.m, c.q, s, E.memory(c.m, c.q, s), c.hw).ttft; };
const predict = c => {
  const p = E.perf(c.m, c.q, c.s, c.mem, c.hw);
  if (c.chunk) return { tps: p.tpsAgg, pp: c.chunk / (ttft(c, c.s.prompt + c.chunk) - ttft(c, c.s.prompt)) }; // speed of the next tokens at a given depth
  return { tps: p.tpsAgg, pp: c.s.prompt / (p.ttft + (c.cls === 'vllm' ? 1 / p.tps1 : 0)) };
};

function nelderMead(f, x0) {
  const n = x0.length;
  let S = [x0, ...x0.map((_, i) => x0.map((v, j) => i === j ? v + 0.5 : v))].map(x => [f(x), x]);
  for (let it = 0; it < 5000; it++) {
    S.sort((a, b) => a[0] - b[0]);
    if (S[n][0] - S[0][0] < 1e-8) break;
    const mid = x0.map((_, j) => S.slice(0, n).reduce((s, p) => s + p[1][j], 0) / n);
    const at = t => { const x = mid.map((v, j) => v + t * (S[n][1][j] - v)); return [f(x), x]; };
    const r = at(-1);
    if (r[0] < S[0][0]) { const e = at(-2); S[n] = e[0] < r[0] ? e : r; }
    else if (r[0] < S[n - 1][0]) S[n] = r;
    else { const k = at(0.5); if (k[0] < S[n][0]) S[n] = k; else S = S.map((p, i) => { if (!i) return p; const x = p[1].map((v, j) => (v + S[0][1][j]) / 2); return [f(x), x]; }); }
  }
  return S.sort((a, b) => a[0] - b[0])[0][1];
}
const robust = (a, b) => { const e = Math.abs(Math.log(a / b)); return e < 0.4 ? e * e : 0.8 * e - 0.16; }; // outliers count linearly
// Fits a parameter group of a class to the given cases; leaves the result in E.CAL
function fitGroup(cls, train, P, keys, start) {
  const K = Object.keys(P);
  const set = x => K.forEach((k, i) => { E.CAL[cls][k] = Math.min(P[k][2] ?? Infinity, Math.exp(x[i])); });
  const loss = x => {
    set(x);
    let sum = 0.01 * K.reduce((s, k, i) => s + ((x[i] - Math.log(P[k][0])) / P[k][1]) ** 2, 0);
    for (const c of train) { const p = predict(c); for (const k of keys) if (c[k]) sum += (k === 'pp' && cls === 'vllm' ? 0.5 : c.w) * robust(p[k], c[k]); }
    return sum;
  };
  let x = K.map(k => Math.log(start ? start[k] : P[k][0]));
  for (let i = 0; i < (start ? 2 : 4); i++) x = nelderMead(loss, x); // restarts escape a collapsed simplex
  set(x);
}
// start = coefficients to begin the search from (held-out fits begin at the full fit, which is close and saves time)
// Radeon has no separate prompt speeds; its short answers after a prompt tell them only together with the generation
const JOINT = { vllm: SERVE, radeon: { ...GEN, ...PROMPT } };
const fit = (cls, train, start) => JOINT[cls] ? fitGroup(cls, train, JOINT[cls], ['tps', 'pp'], start) : (fitGroup(cls, train, PROMPT, ['pp'], start), fitGroup(cls, train, GEN, ['tps'], start));
const errors = (cs, key, pred) => cs.filter(c => c[key] && c[pred]).map(c => Math.abs(c[pred][key] / c[key] - 1));
const mape = (...a) => { const v = errors(...a); return v.length ? Math.round(v.reduce((s, x) => s + x, 0) / v.length * 100) : null; };
const mdape = (...a) => { const v = errors(...a).sort((a, b) => a - b); return v.length ? Math.round(v[v.length >> 1] * 100) : null; }; // typical error

const folds = own => [[c => c.b.model, 'heldOut'], [c => c.group, 'heldHw']].flatMap(([by, key]) => {
  const groups = [...new Set(own.map(by))];
  return groups.length > 1 ? groups.map(g => [by, key, g]) : [];
});
const toCal = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'number' ? +v.toPrecision(3) : v]));
// Worker: fits one class; the held-out fits of a class are shared among several workers
if (!isMainThread) {
  try { os.setPriority(os.constants.priority.PRIORITY_LOW); } catch { }
  const { cls, part, parts } = workerData, own = cases.filter(c => c.cls === cls), held = [];
  fit(cls, own);
  const full = { ...E.CAL[cls] };
  folds(own).forEach(([by, key, g], i) => {
    if (i % parts !== part) return;
    fit(cls, own.filter(c => by(c) !== g), full);
    own.forEach((c, k) => { if (by(c) === g) held.push([k, key, predict(c)]); });
  });
  parentPort.postMessage({ cls, full, held });
  return;
}
const run = data => new Promise((ok, no) => new Worker(__filename, { workerData: data }).on('message', ok).on('error', no));

(async () => {
const fitted = {}, report = {}, classes = [...new Set(cases.map(c => c.cls))], cpus = process.env.CI ? os.availableParallelism() : 2; // on a desktop two quiet threads, all cores only in CI
const cost = classes.map(cls => { const own = cases.filter(c => c.cls === cls); return own.length * folds(own).length; }), total = cost.reduce((a, b) => a + b, 0);
const jobs = classes.flatMap((cls, i) => { const parts = Math.max(1, Math.round(cost[i] / total * cpus)); return Array.from({ length: parts }, (_, part) => ({ cls, part, parts })); });
const results = [];
await Promise.all(Array.from({ length: cpus }, async () => { for (let j; (j = jobs.shift());) results.push(await run(j)); }));
for (const cls of classes) {
  const own = cases.filter(c => c.cls === cls), mine = results.filter(r => r.cls === cls), full = mine[0].full;
  for (const r of mine) for (const [k, key, p] of r.held) own[k][key] = p;
  fitted[cls] = toCal(full);
  E.CAL[cls] = { ...E.CAL[cls], ...fitted[cls] };
  for (const c of own) c.fit = predict(c);
  const multi = own.filter(c => (c.users || c.s.users) > 1);
  // interval that contained 80 % of the measurements, as multiples of the estimate (held-out predictions)
  const interval = (cs, key = 'tps') => {
    const r = cs.filter(c => c.heldOut && c[key]).map(c => c[key] / c.heldOut[key]).sort((a, b) => a - b), at = p => +r[Math.round(p * (r.length - 1))].toFixed(2);
    return r.length >= 10 ? [Math.min(1, at(0.1)), Math.max(1, at(0.9))] : null;
  };
  const one = interval(own.filter(c => (c.users || c.s.users) === 1)), many = interval(multi);
  fitted[cls].range = one || many; fitted[cls].rangeMulti = many || one; fitted[cls].rangePrompt = interval(own, 'pp');
  report[cls] = { points: own.length, models: new Set(own.map(c => c.b.model)).size, hardware: new Set(own.map(c => c.group)).size, gen: mape(own, 'tps', 'fit'), genHeldOut: mape(own, 'tps', 'heldOut'), genNewHw: mape(own, 'tps', 'heldHw'), genMulti: mape(multi, 'tps', 'heldOut'), prompt: mape(own, 'pp', 'fit'), promptHeldOut: mape(own, 'pp', 'heldOut'), genMedian: mdape(own, 'tps', 'heldOut'), promptMedian: mdape(own, 'pp', 'heldOut') };
}
// one row per series for the page
const rows = [...new Set(cases.map(c => c.b))].map(b => {
  const cs = cases.filter(c => c.b === b), pred = cs[0].heldOut ? 'heldOut' : 'fit', u = cs.map(c => c.users || c.s.users), ctx = cs.map(c => c.s.ctx);
  const r0 = cs[0], r1 = cs[cs.length - 1], x = v => v == null ? null : +v.toPrecision(3), at = c => [c.users || c.s.users, Math.round(c.s.ctx), x(c.tps), x(c[pred].tps)];
  return { hw: b.hw || b.gpu || b.spec.name, n: b.n || b.spec?.n || 1, model: b.model, q: b.q, engine: b.note || b.engine, points: cs.length, users: [Math.min(...u), Math.max(...u)], ctx: [Math.min(...ctx), Math.max(...ctx)].map(Math.round), first: at(r0), last: at(r1), gen: mape(cs, 'tps', pred), prompt: mape(cs, 'pp', pred), src: b.src, date: b.date, heldOut: pred === 'heldOut' };
});
const multi = cases.filter(c => (c.users || c.s.users) > 1);
const summary = { points: cases.length, models: new Set(cases.map(c => c.b.model)).size, hardware: new Set(cases.map(c => c.group)).size, gen: mape(cases, 'tps', 'heldOut'), genMulti: mape(multi, 'tps', 'heldOut'), multiPoints: multi.length, prompt: mape(cases, 'pp', 'heldOut'), genMedian: mdape(cases, 'tps', 'heldOut'), genMultiMedian: mdape(multi, 'tps', 'heldOut'), promptMedian: mdape(cases, 'pp', 'heldOut'), classes: report };
console.log('calibration:', JSON.stringify(fitted));
console.table(report);
console.log(`held-out error: generation ${summary.gen} %, several users ${summary.genMulti} %, prompt ${summary.prompt} %; typical (median) ${summary.genMedian} / ${summary.genMultiMedian} / ${summary.promptMedian} % (${cases.length} points)`);
fs.writeFileSync(path.join(ROOT, 'data', 'calibration.json'), JSON.stringify(fitted));
fs.writeFileSync(path.join(ROOT, 'site', 'benchmarks.json'), JSON.stringify({ summary, rows }));
})();
