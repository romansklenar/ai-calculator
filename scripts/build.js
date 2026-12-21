// Sestaví site/catalog.json a site/hardware.json z data/. Spuštění: node scripts/build.js
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..'), D = p => path.join(ROOT, 'data', p);
const E = require(path.join(ROOT, 'site', 'engine.js'));
const read = (p, dflt) => { try { return JSON.parse(fs.readFileSync(p)); } catch { return dflt; } };

// Aktivní parametry z model cards tam, kde je nelze vyčíst z názvu (…-A3B)
const OV = {
  'deepseek-ai/DeepSeek-R1': { active: 37 }, 'deepseek-ai/DeepSeek-V3': { active: 37 }, 'deepseek-ai/DeepSeek-V3.2': { active: 37 },
  'deepseek-ai/DeepSeek-V4-Pro': { active: 49 }, 'deepseek-ai/DeepSeek-V4-Flash-0731': { active: 13 },
  'deepseek-ai/DeepSeek-V4.1-Flash-1214': { active: 14, src: 'hrubý odhad' },
  'moonshotai/Kimi-K3': { active: 104 }, 'moonshotai/Kimi-K3.1-Pro': { active: 104 }, 'moonshotai/Kimi-K2.6': { active: 32 },
  'Qwen/Qwen3.8-Flash-Next': { active: 6 }, 'openai/gpt-oss-120b': { active: 5.1 }, 'openai/gpt-oss-20b': { active: 3.6 },
  'zai-org/GLM-5.3-Flash': { active: 18 }, 'zai-org/GLM-4.5-Air': { active: 12 },
  'MiniMaxAI/MiniMax-M3': { active: 23 }, 'MiniMaxAI/MiniMax-M3.1-Flash': { total: 428, active: 23 },
  'mistralai/Mistral-Small-4-119B-2603': { active: 6.5 },
  'Aleph-Alpha/Bienenelfe-1': { active: 3.46 }, 'Aleph-Alpha/Bienenelfe-Mini': { active: 0.65 }
};
const repos = read(D('repos.json'), {});
// Kontrola věrohodnosti velikostí z HF: součty GGUF souborů bývají chybné (vedlejší soubory, duplicitní dělené soubory).
const GQ = { Q8_0: 'q8', Q6_K: 'q6', Q5_K_M: 'q5', Q4_K_M: 'q4', Q3_K_M: 'q3', Q2_K: 'q2' };
function cleanRepos(r, m, dropped) {
  const out = JSON.parse(JSON.stringify(r || {}));
  const bits = id => E.QUANTS.find(q => q.id === id)?.bits;
  const ratio = (bytes, id) => bytes * 8 / m.total / bits(id);
  const nativeQuant = m.fileSize && m.fileSize < m.total * 1.5; // model je už nativně kvantizovaný (např. MXFP4)
  const ok = (bytes, id, lo, hi) => (ratio(bytes, id) >= lo && ratio(bytes, id) <= hi) || (nativeQuant && Math.abs(bytes / m.fileSize - 1) < 0.15);
  if (out.gguf?.sizes) for (const [k, v] of Object.entries(out.gguf.sizes)) if (!ok(v, GQ[k], 0.7, 1.35)) { delete out.gguf.sizes[k]; dropped.push(`${m.id} ${k}`); }
  for (const [t, id] of [['mlx4', 'q4'], ['mlx8', 'q8'], ['fp8', 'fp8'], ['awq', 'awq'], ['nvfp4', 'nvfp4']])
    if (out[t]?.size && !ok(out[t].size, id, 0.5, 2)) { delete out[t].size; dropped.push(`${m.id} ${t}`); }
  return out;
}
const dropped = [];
const popular = read(D('popular.json'), []);
const cat = [];
for (const f of fs.readdirSync(D('cfg')).filter(f => f.endsWith('.config.json'))) {
  const cfg = read(D('cfg/' + f)), a = read(D('cfg/' + f.replace('config.json', 'api.json')));
  if (!cfg || !a) continue;
  const st = a.safetensors ? { total: a.safetensors.total, totalFileSize: a.safetensors.totalFileSize, parameters: a.safetensors.parameters } : null;
  const e = {
    id: a.id, c: E.trimConfig(cfg), st, ov: OV[a.id], r: repos[a.id] || {},
    meta: { likes: a.likes, downloads: a.downloads, pipe: a.pipeline_tag, created: (a.createdAt || '').slice(0, 10), license: a.cardData?.license || null, pop: popular.indexOf(a.id) + 1 || null }
  };
  const m = E.normalize(e.c, e.st, e.id, e.ov);
  if (!m.L || !m.h) { console.warn('přeskočeno (neznámý config):', a.id); continue; }
  e.r = cleanRepos(e.r, m, dropped);
  cat.push(e);
}
cat.sort((x, y) => (x.meta.pop || 999) - (y.meta.pop || 999) || y.meta.likes - x.meta.likes);
fs.writeFileSync(path.join(ROOT, 'site', 'catalog.json'), JSON.stringify(cat));
const hw = read(D('hardware.base.json')); hw.rates = read(D('rates.json')); hw.built = new Date().toISOString().slice(0, 10);
fs.writeFileSync(path.join(ROOT, 'site', 'hardware.json'), JSON.stringify(hw));
console.log('vyřazené nevěrohodné velikosti:', dropped.length, dropped.slice(0, 12).join(', '));
console.log('modelů:', cat.length, '· hardware:', hw.hw.length, '· kurzy:', hw.rates.date);
