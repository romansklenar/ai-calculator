// Kalibrace výkonového modelu proti publikovaným benchmarkům (data/benchmarks.json).
// Ladí účinnost (eff) pro třídy HW minimalizací log-chyby; režii na vrstvu (lay) jen u GPU, kde jsou
// měření s různě velkými modely (u Apple a unified paměti je lay pevná, viz FIXED_LAY).
// Vypíše porovnání a uloží site/benchmarks.json. Pozor: jde o shodu na kalibračních datech, ne nezávislé ověření.
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..');
const E = require(path.join(ROOT, 'site', 'engine.js'));
const cat = JSON.parse(fs.readFileSync(path.join(ROOT, 'site', 'catalog.json')));
const HW = JSON.parse(fs.readFileSync(path.join(ROOT, 'site', 'hardware.json'))).hw;
const B = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'benchmarks.json')));
const GQ = { q8: 'Q8_0', q6: 'Q6_K', q5: 'Q5_K_M', q4: 'Q4_K_M', q3: 'Q3_K_M', q2: 'Q2_K' };
const cls = h => h.kind === 'apple' ? 'apple' : h.kind === 'tpu' ? 'tpu' : h.unified ? 'unified' : 'gpu';
function predict(b) {
  const e = cat.find(x => x.id === b.model), h = HW.find(x => x.id === b.hw);
  if (!e || !h) throw new Error('chybí ' + (e ? b.hw : b.model));
  const m = E.normalize(e.c, e.st, e.id, e.ov);
  const g = e.r?.gguf?.sizes || {}; m.qs = {}; for (const [k, v] of Object.entries(GQ)) if (g[v]) m.qs[k] = { b: g[v] };
  const q = E.QUANTS.find(x => x.id === b.q);
  const s = { ctx: b.ctx, users: 1, kvBytes: 2, prompt: 512, wired: true, fill: 0.5 };
  const mem = E.memory(m, q, s);
  return E.perf(m, q, s, mem, h).tps1;
}
const FIXED_LAY = { apple: 0.1, unified: 0.05 };
const err = () => B.reduce((a, b) => a + Math.log(predict(b) / b.tps) ** 2, 0);
const before = B.map(predict);
// souřadnicový sestup po mřížce pro každou třídu
for (let it = 0; it < 4; it++) for (const k of ['gpu', 'unified', 'apple']) {
  if (!B.some(b => cls(HW.find(h => h.id === b.hw)) === k)) continue;
  let best = [E.CAL[k].eff, E.CAL[k].lay, Infinity];
  // Režii na vrstvu lze odhadnout jen z měření s různě velkými modely (dense 70B vs. MoE 3B).
  // Tam, kde taková data chybí, zůstává pevná (apriorní) hodnota a ladí se jen účinnost.
  const lays = FIXED_LAY[k] != null ? [FIXED_LAY[k]] : Array.from({ length: 31 }, (_, i) => i / 100);
  for (let eff = 0.4; eff <= 0.95; eff += 0.025) for (const lay of lays) {
    E.CAL[k].eff = eff; E.CAL[k].lay = lay; const v = err(); if (v < best[2]) best = [eff, lay, v];
  }
  E.CAL[k].eff = +best[0].toFixed(3); E.CAL[k].lay = +best[1].toFixed(3);
}
const out = B.map((b, i) => ({ ...b, before: +before[i].toFixed(1), pred: +predict(b).toFixed(1) }));
for (const o of out) console.log(o.hw.padEnd(40), o.model.padEnd(36), o.q.padEnd(6), 'měřeno', String(o.tps).padStart(6), 'před', String(o.before).padStart(6), 'po', String(o.pred).padStart(6), ((o.pred / o.tps - 1) * 100).toFixed(0) + ' %');
console.log('CAL =', JSON.stringify({ gpu: E.CAL.gpu, unified: E.CAL.unified, apple: E.CAL.apple }));
const mape = out.reduce((a, o) => a + Math.abs(o.pred / o.tps - 1), 0) / out.length;
console.log('průměrná odchylka po kalibraci:', (mape * 100).toFixed(0), '%');
// zapsat kalibraci do engine.js
const ep = path.join(ROOT, 'site', 'engine.js');
let src = fs.readFileSync(ep, 'utf8');
for (const k of ['gpu', 'unified', 'apple']) src = src.replace(new RegExp(k + ': \\{ eff: [\\d.]+, lay: [\\d.]+ \\}'), `${k}: { eff: ${E.CAL[k].eff}, lay: ${E.CAL[k].lay} }`);
fs.writeFileSync(ep, src);
fs.writeFileSync(path.join(ROOT, 'site', 'benchmarks.json'), JSON.stringify(out));
