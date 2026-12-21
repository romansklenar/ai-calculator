// Kalibrace výkonového modelu proti publikovaným benchmarkům (data/benchmarks.json).
// Ladí účinnost (eff) pro třídy HW minimalizací log-chyby; režii na vrstvu (lay) jen u GPU, kde jsou měření
// s různě velkými modely (u Apple a unified paměti je lay pevná, viz FIXED_LAY).
// Zapíše data/calibration.json (build ho vloží do hardware.json) a site/benchmarks.json.
// Pozor: shoda je měřená na kalibračních datech, ne nezávislé ověření.
// Spuštění: node scripts/build.js && node scripts/calibrate.js && node scripts/build.js
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..'), J = p => JSON.parse(fs.readFileSync(path.join(ROOT, p)));
const E = require(path.join(ROOT, 'site', 'engine.js'));
const cat = J('site/catalog.json'), HW = J('site/hardware.json').hw, B = J('data/benchmarks.json');
const FIXED_LAY = { apple: 0.1, unified: 0.05 };

// vše, co nezávisí na kalibraci, se připraví jednou
const cases = B.map(b => {
  const e = cat.find(x => x.id === b.model), h = HW.find(x => x.id === b.hw);
  if (!e || !h) throw new Error('chybí ' + (e ? b.hw : b.model));
  const m = E.modelFromEntry(e), q = E.QUANTS.find(x => x.id === b.q);
  const s = { ctx: b.ctx, users: 1, kvBytes: 2, prompt: 512, wired: true, fill: 0.5 };
  return { b, m, q, s, mem: E.memory(m, q, s), h, cls: E.hwClass(h) };
});
const predict = c => E.perf(c.m, c.q, c.s, c.mem, c.h).tps1;
const err = k => cases.filter(c => c.cls === k).reduce((a, c) => a + Math.log(predict(c) / c.b.tps) ** 2, 0);
const before = cases.map(predict);
const fitted = {};
for (const k of new Set(cases.map(c => c.cls))) {
  let best = [0, 0, Infinity];
  const lays = FIXED_LAY[k] != null ? [FIXED_LAY[k]] : Array.from({ length: 31 }, (_, i) => i / 100);
  for (let eff = 0.4; eff <= 0.951; eff += 0.025) for (const lay of lays) {
    E.CAL[k].eff = eff; E.CAL[k].lay = lay; const v = err(k); if (v < best[2]) best = [eff, lay, v];
  }
  fitted[k] = E.CAL[k] = { eff: +best[0].toFixed(3), lay: +best[1].toFixed(3) };
}
const out = cases.map((c, i) => ({ ...c.b, before: +before[i].toFixed(1), pred: +predict(c).toFixed(1) }));
for (const o of out) console.log(o.hw.padEnd(40), o.model.padEnd(36), o.q.padEnd(6), 'měřeno', String(o.tps).padStart(6), 'před', String(o.before).padStart(6), 'po', String(o.pred).padStart(6), ((o.pred / o.tps - 1) * 100).toFixed(0) + ' %');
console.log('kalibrace:', JSON.stringify(fitted));
console.log('průměrná odchylka po kalibraci:', (out.reduce((a, o) => a + Math.abs(o.pred / o.tps - 1), 0) / out.length * 100).toFixed(0), '%');
fs.writeFileSync(path.join(ROOT, 'data', 'calibration.json'), JSON.stringify(fitted));
fs.writeFileSync(path.join(ROOT, 'site', 'benchmarks.json'), JSON.stringify(out));
