// Sestaví site/catalog.json a site/hardware.json z data/. Spuštění: node scripts/build.js
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..'), D = p => path.join(ROOT, 'data', p);
const E = require(path.join(ROOT, 'site', 'engine.js'));
const read = (p, dflt) => { try { return JSON.parse(fs.readFileSync(p)); } catch { return dflt; } };

// Výjimky z model cards jen tam, kde výpočet z configu nestačí (n-gramové embeddingy, zabalené FP4 váhy, odchylka > 10 %)
const OV = {
  'deepseek-ai/DeepSeek-V4-Flash-0731': { active: 13 },
  'deepseek-ai/DeepSeek-V4.1-Flash-1214': { active: 14, src: 'hrubý odhad' },
  'Qwen/Qwen3.8-Flash-Next': { active: 6 },
  'zai-org/GLM-4.5-Air': { active: 12 },
  'MiniMaxAI/MiniMax-M3': { active: 23 },
  'MiniMaxAI/MiniMax-M3.1-Flash': { total: 428, active: 23 } // experti v zabaleném FP4: HF počítá parametry poloviční
};
const repos = read(D('repos.json'), {}), popular = read(D('popular.json'), []), metaX = read(D('meta.json'), {});
const BENCH = read(D('bench_defs.json'), []), extBench = read(D('bench_ext.json'), {});
// Výsledky benchmarků: z HF evalResults (hlášené autory); více záznamů téhož benchmarku = medián, škála 0–100 %
function benchOf(id) {
  const out = {}, ev = metaX[id]?.evals || [];
  for (const b of BENCH) {
    if (b.ext) { const v = extBench[id]?.[b.key]; if (typeof v === 'number') out[b.key] = v; continue; }  // Epoch ECI, LMArena
    const vs = ev.filter(e => e.ds === b.ds && e.task === b.task).map(e => e.v <= 1 ? e.v * 100 : e.v).filter(v => v >= 0 && v <= 100).sort((x, y) => x - y);
    if (vs.length) out[b.key] = +vs[Math.floor(vs.length / 2)].toFixed(1);
  }
  return out;
}

// Kontrola věrohodnosti velikostí z HF: zjevně nesmyslné hodnoty (mimo 0,4–2,5× očekávané velikosti) se zahodí s varováním.
function cleanRepos(r, m, dropped) {
  const out = structuredClone(r || {});
  const sizes = E.quantSizes(out);
  for (const q of E.QUANTS) {
    const s = sizes[q.id]; if (!s || !q.bits) continue;
    const ratio = s.b * 8 / m.total / q.bits;
    const nativeQuant = m.fileSize && m.fileSize < m.total * 1.5 && Math.abs(s.b / m.fileSize - 1) < 0.15; // už kvantizovaný model (MXFP4)
    if ((ratio >= 0.4 && ratio <= 2.5) || nativeQuant) continue;
    if (q.gguf && out.gguf?.sizes?.[q.gguf]) delete out.gguf.sizes[q.gguf];
    else for (const t of [q.repo, 'mlx' + q.mlx]) if (out[t]?.size) delete out[t].size;
    dropped.push(`${m.id} ${q.id}`);
  }
  return out;
}

const cat = [], dropped = [];
for (const f of fs.readdirSync(D('cfg')).filter(f => f.endsWith('.config.json'))) {
  const cfg = read(D('cfg/' + f)), a = read(D('cfg/' + f.replace('config.json', 'api.json')));
  if (!cfg || !a) continue;
  const st = a.safetensors ? { total: a.safetensors.total, totalFileSize: a.safetensors.totalFileSize } : null;
  const e = { id: a.id, c: E.trimConfig(cfg), st, ov: OV[a.id], meta: { likes: a.likes, created: (a.createdAt || '').slice(0, 10), license: a.cardData?.license || null, pop: popular.indexOf(a.id) + 1 || null, tools: metaX[a.id]?.tools, thinking: metaX[a.id]?.thinking }, b: benchOf(a.id), bn: extBench[a.id]?.eci_name ? { eci: `${extBench[a.id].eci_name}${extBench[a.id].eci_lo ? `, 90% interval ${extBench[a.id].eci_lo}–${extBench[a.id].eci_hi}` : ''}` } : undefined };
  const m = E.normalize(e.c, e.st, e.id, e.ov);
  if (!E.isUsableModel(m)) { console.warn('přeskočeno (neznámý config):', a.id); continue; }
  e.r = cleanRepos(repos[a.id], m, dropped);
  cat.push(e);
}
cat.sort((x, y) => (x.meta.pop || 999) - (y.meta.pop || 999) || y.meta.likes - x.meta.likes);
fs.writeFileSync(path.join(ROOT, 'site', 'catalog.json'), JSON.stringify(cat));
const hw = { ...read(D('hardware.base.json')), rates: read(D('rates.json')), cal: read(D('calibration.json'), {}), bench: BENCH.map(({ key, name, unit, desc, dec }) => ({ key, name, unit, desc, dec })), built: new Date().toISOString().slice(0, 10) };
fs.writeFileSync(path.join(ROOT, 'site', 'hardware.json'), JSON.stringify(hw));
if (dropped.length) console.warn('vyřazené nevěrohodné velikosti:', dropped.join(', '));
console.log('modelů:', cat.length, '· hardware:', hw.hw.length, '· kurzy:', hw.rates.date);
