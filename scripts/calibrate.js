// Calibrates the performance model against published benchmarks (data/benchmarks.json).
// Each entry has runs [context tokens, concurrent users, total generation tok/s, prompt tok/s].
// Every hardware class is fitted separately (Nelder-Mead on squared log error with weak priors, each entry weighs the same).
// Accuracy is reported on held-out models: each model is predicted by a calibration that never saw it.
// Writes data/calibration.json (embedded into hardware.json by the build) and site/benchmarks.json.
// Usage: node scripts/build.js && node scripts/calibrate.js && node scripts/build.js
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..'), J = p => JSON.parse(fs.readFileSync(path.join(ROOT, p)));
const E = require(path.join(ROOT, 'site', 'engine.js'));
const cat = J('site/catalog.json'), HW = J('site/hardware.json').hw, B = J('data/benchmarks.json');

// parameter: [prior, prior width in log units, upper bound]
const GEN = { eff: [0.8, 0.3, 1], lay: [0.05, 0.7], kvEff: [0.85, 0.3, 1], attD: [0.055, 1.5, 1], moeLay: [0.03, 1.5], beta: [0.7, 0.4, 1], tok: [1, 1, 3] };
const PROMPT = { fl: [0.45, 1, 1], moeF: [0.35, 0.7, 1], attE: [0.12, 1, 2] };

const missing = B.filter(b => !cat.some(e => e.id === b.model) || !HW.some(h => h.id === b.hw));
for (const b of missing) console.warn('skipped (not in catalog):', b.model, 'on', b.hw);
const cases = B.filter(b => !missing.includes(b)).flatMap(b => {
  // benchmarks run past the nominal context limit of some models, so the limit must not clip the scenario
  const m = { ...E.modelFromEntry(cat.find(e => e.id === b.model)), maxCtx: Infinity };
  const hw = { ...HW.find(h => h.id === b.hw), mem: Infinity, ...(b.tf ? { tf: b.tf } : {}) }; // tf: the measured card is a faster edition
  const q = E.QUANTS.find(x => x.id === b.q);
  return b.runs.map(([ctx, users, tps, pp]) => {
    const s = { ctx, users, kvBytes: 2, prompt: ctx, wired: true, fill: 1 };
    return { b, m, q, s, hw, cls: E.hwClass(hw), mem: E.memory(m, q, s), tps, pp, w: 1 / b.runs.length };
  });
});
const predict = c => { const p = E.perf(c.m, c.q, c.s, c.mem, c.hw); return { tps: p.tpsAgg, pp: c.s.prompt / p.ttft }; };

function nelderMead(f, x0) {
  const n = x0.length;
  let S = [x0, ...x0.map((_, i) => x0.map((v, j) => i === j ? v + 0.5 : v))].map(x => [f(x), x]);
  for (let it = 0; it < 3000; it++) {
    S.sort((a, b) => a[0] - b[0]);
    if (S[n][0] - S[0][0] < 1e-9) break;
    const mid = x0.map((_, j) => S.slice(0, n).reduce((s, p) => s + p[1][j], 0) / n);
    const at = t => { const x = mid.map((v, j) => v + t * (S[n][1][j] - v)); return [f(x), x]; };
    const r = at(-1);
    if (r[0] < S[0][0]) { const e = at(-2); S[n] = e[0] < r[0] ? e : r; }
    else if (r[0] < S[n - 1][0]) S[n] = r;
    else { const k = at(0.5); if (k[0] < S[n][0]) S[n] = k; else S = S.map((p, i) => { if (!i) return p; const x = p[1].map((v, j) => (v + S[0][1][j]) / 2); return [f(x), x]; }); }
  }
  return S.sort((a, b) => a[0] - b[0])[0][1];
}
// Fits one parameter group of a class to the given cases; leaves the result in E.CAL
function fitGroup(cls, train, P, key) {
  const K = Object.keys(P);
  const set = x => K.forEach((k, i) => { E.CAL[cls][k] = Math.min(P[k][2] ?? Infinity, Math.exp(x[i])); });
  const loss = x => { set(x); return train.reduce((s, c) => s + c.w * Math.log(predict(c)[key] / c[key]) ** 2, 0) + 0.01 * K.reduce((s, k, i) => s + ((x[i] - Math.log(P[k][0])) / P[k][1]) ** 2, 0); };
  let x = K.map(k => Math.log(P[k][0]));
  for (let i = 0; i < 2; i++) x = nelderMead(loss, x); // restart escapes a collapsed simplex
  set(x);
}
const fit = (cls, train) => { fitGroup(cls, train, GEN, 'tps'); fitGroup(cls, train, PROMPT, 'pp'); };
const mape = (cs, key, pred) => cs.reduce((s, c) => s + Math.abs(pred(c)[key] / c[key] - 1), 0) / cs.length * 100;

const fitted = {}, report = {};
for (const cls of new Set(cases.map(c => c.cls))) {
  const own = cases.filter(c => c.cls === cls), models = [...new Set(own.map(c => c.b.model))];
  if (models.length > 1) for (const id of models) {
    fit(cls, own.filter(c => c.b.model !== id));
    for (const c of own) if (c.b.model === id) c.heldOut = predict(c);
  }
  fit(cls, own);
  fitted[cls] = Object.fromEntries(Object.entries(E.CAL[cls]).map(([k, v]) => [k, +v.toPrecision(3)]));
  E.CAL[cls] = fitted[cls];
  for (const c of own) c.pred = predict(c);
  const ho = own.filter(c => c.heldOut);
  report[cls] = { points: own.length, models: models.length, gen: Math.round(mape(own, 'tps', c => c.pred)), prompt: Math.round(mape(own, 'pp', c => c.pred)),
    ...(ho.length ? { genHeldOut: Math.round(mape(ho, 'tps', c => c.heldOut)), promptHeldOut: Math.round(mape(ho, 'pp', c => c.heldOut)) } : {}) };
}
const r1 = x => +x.toPrecision(3);
const rows = cases.map(c => ({ hw: c.b.hw, model: c.b.model, q: c.b.q, ctx: c.s.ctx, users: c.s.users, tps: c.tps, pred: r1((c.heldOut || c.pred).tps), pp: c.pp, ppPred: r1((c.heldOut || c.pred).pp), src: c.b.src, note: c.b.note, heldOut: !!c.heldOut }));
const ho = cases.filter(c => c.heldOut);
const summary = { points: ho.length, models: new Set(ho.map(c => c.b.model)).size, gen: Math.round(mape(ho, 'tps', c => c.heldOut)), prompt: Math.round(mape(ho, 'pp', c => c.heldOut)), classes: report };
console.log('calibration:', JSON.stringify(fitted, null, 1));
console.table(report);
console.log(`held-out error: generation ${summary.gen} %, prompt ${summary.prompt} % (${ho.length} points)`);
fs.writeFileSync(path.join(ROOT, 'data', 'calibration.json'), JSON.stringify(fitted));
fs.writeFileSync(path.join(ROOT, 'site', 'benchmarks.json'), JSON.stringify({ summary, rows }));
