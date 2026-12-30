// Builds site/catalog.json and site/hardware.json from data/. Usage: node scripts/build.js
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..'), D = p => path.join(ROOT, 'data', p);
const E = require(path.join(ROOT, 'site', 'engine.js')), problems = require('./check_model.js');
// the default is for a missing file only: a corrupted one must fail loudly
const read = (p, dflt) => dflt !== undefined && !fs.existsSync(p) ? dflt : JSON.parse(fs.readFileSync(p));
if (!fs.existsSync(D('cfg'))) { console.error('data/cfg is missing (not in git): run make models first'); process.exit(1); }

// Model-card overrides only where the config-based estimate fails (n-gram embeddings, packed FP4 weights, error > 10 %)
const OV = {
  'bottlecapai/ThinkingCap-Qwen3.8-27B-NVFP4': { total: 27.78 }, // packed FP4 again; the BF16 repository is gated
  'deepseek-ai/DeepSeek-V4-Flash-0731': { active: 13 },
  // causal encoder-decoder: 8B active per prompt token, 16B per generated one; 196B sit in a lookup table (Engram), see the model card
  'deepseek-ai/DeepSeek-V4.1-Flash': { active: 16, activeIn: 8, ngram: 196 },
  'deepseek-ai/DeepSeek-V4.1-Flash-1214': { active: 16, activeIn: 8, ngram: 196 },
  'tencent/Hy4.1-flash': { active: 11.3, ngram: 63.4 }, // text only; the lookup table is Engram again
  'Qwen/Qwen3.8-Flash-Next': { active: 6 },
  'zai-org/GLM-4.5-Air': { active: 12 },
  'MiniMaxAI/MiniMax-M3': { active: 23 },
  'MiniMaxAI/MiniMax-M3.1-Flash': { total: 428, active: 23 } // experts in packed FP4: HF reports half the parameters
};
const NOTES = read(D('model_notes.json'), {});
const repos = read(D('repos.json'), {}), popular = read(D('popular.json'), []), metaX = read(D('meta.json'), {});
const BENCH = read(D('bench_defs.json'), []), extBench = read(D('bench_ext.json'), {});
// Quality indicators: Epoch ECI and LMArena
const benchOf = id => Object.fromEntries(BENCH.map(b => [b.key, extBench[id]?.[b.key]]).filter(([, v]) => typeof v === 'number'));

// Plausibility check of HF sizes: clearly bogus values (outside 0.4–2.5×, GGUF 0.4–1.6×, of the expected size) are dropped with a warning.
function cleanRepos(r, m, dropped) {
  const out = structuredClone(r || {});
  const sizes = E.quantSizes(out);
  for (const q of E.QUANTS) {
    const s = sizes[q.id]; if (!s || !q.bits) continue;
    const ratio = s.b * 8 / m.total / q.bits;
    const nativeQuant = m.fileSize && m.fileSize < m.total * 1.5 && Math.abs(s.b / m.fileSize - 1) < 0.15; // already-quantized model (MXFP4)
    // GGUF has a fixed number of bits, so a double-counted file shows up clearly; AWQ/NVFP4 keep embeddings and vision unquantized
    const max = q.gguf && m.total > 2e9 ? 1.6 : 2.5;
    if ((ratio >= 0.4 && ratio <= max) || nativeQuant) continue;
    if (q.gguf && out.gguf?.sizes?.[q.gguf]) delete out.gguf.sizes[q.gguf];
    else for (const t of [q.repo, 'mlx' + q.mlx]) if (out[t]?.size) delete out[t].size;
    dropped.push(`${m.id} ${q.id}`);
  }
  return out;
}

const cat = [], dropped = [], rejected = [];
for (const f of fs.readdirSync(D('cfg')).filter(f => f.endsWith('.config.json'))) {
  const cfg = read(D('cfg/' + f)), a = read(D('cfg/' + f.replace('config.json', 'api.json')));
  if (!cfg || !a) continue;
  const st = a.safetensors ? { total: a.safetensors.total, totalFileSize: a.safetensors.totalFileSize } : null;
  const e = { id: a.id, c: E.trimConfig(cfg), st, ov: OV[a.id], meta: { likes: a.likes, created: (a.createdAt || '').slice(0, 10), license: (a.cardData?.license === 'other' ? a.cardData.license_name : null) || a.cardData?.license || null, note: NOTES[a.id], pop: popular.indexOf(a.id) + 1 || null, tools: metaX[a.id]?.tools, thinking: metaX[a.id]?.thinking }, b: benchOf(a.id), bn: extBench[a.id]?.eci_name ? { eciName: extBench[a.id].eci_name, eciLo: extBench[a.id].eci_lo, eciHi: extBench[a.id].eci_hi, eciApprox: !!extBench[a.id].eci_approx } : undefined };
  const m = E.normalize(e.c, e.st, e.id, e.ov);
  e.r = cleanRepos(repos[a.id], m, dropped);
  const why = problems(e);
  if (why.length) rejected.push({ id: a.id, why }); else cat.push(e);
}
// A model with implausible data is left out so that it cannot block the refresh of everything else, but never silently:
// the reason goes to the log, to the page and to log/problems.md, which the weekly workflow turns into a GitHub issue.
for (const r of rejected) console.warn(`::warning::Model left out: ${r.id} (${r.why.join('; ')})`);
if (rejected.length && process.env.REFRESH) {
  fs.mkdirSync(path.join(ROOT, 'log'), { recursive: true });
  const file = path.join(ROOT, 'log', 'problems.md'), old = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const lines = rejected.map(r => `- Model left out of the catalog: \`${r.id}\` (${r.why.join('; ')}).\n`).filter(l => !old.includes(l)); // the refresh builds twice
  fs.appendFileSync(file, lines.join(''));
}
// many failures at once mean a bug or a changed source, not bad models: stop before anything is published
if (rejected.length > (cat.length + rejected.length) * 0.1) { console.error(`${rejected.length} models failed the checks, refusing to build`); process.exit(1); }
cat.sort((x, y) => (x.meta.pop || 999) - (y.meta.pop || 999) || y.meta.likes - x.meta.likes);
fs.writeFileSync(path.join(ROOT, 'site', 'catalog.json'), JSON.stringify(cat));
const hw = { ...read(D('hardware.base.json')), rates: read(D('rates.json')), cal: read(D('calibration.json'), {}), quality: read(D('quality.json'), {}), bench: BENCH.map(({ key, name, unit, desc, dec }) => ({ key, name, unit, desc, dec })), built: new Date().toISOString().slice(0, 10), rejected };
// automatically fetched prices (scripts/fetch_prices.py) override the hand-maintained ones; asOf = date of the price
const prices = read(D('prices.json'), {});
for (const a of hw.api) {
  const p = prices[`api-${a.provider}-${a.name}`];
  delete a.key; // only for the fetch script
  if (!p) continue;
  const { date, ...price } = p; // pin, pout, pcache
  Object.assign(a, price, { asOf: date, auto: true });
}
// OpenRouter: rows are generated (scripts/fetch_openrouter.py), not kept in hardware.base.json
const router = read(D('openrouter.json'), { models: {} });
for (const [model, rows] of Object.entries(router.models)) for (const r of rows) hw.api.push({
  provider: 'OpenRouter', model, name: r.region ? 'jen v EU' : 'nejlevnější poskytovatel', via: r.via, pin: r.pin, ...(r.pcache ? { pcache: r.pcache } : {}), pout: r.pout, cur: 'USD', spec: { quant: r.quant, ctx: r.ctx, out: r.out, src: 'https://openrouter.ai/' + r.slug },
  src: 'https://openrouter.ai/' + r.slug, endpoint: `https://${r.region ? 'eu.' : ''}openrouter.ai/api/v1`, geo: r.region ? ['EU'] : ['?'], asOf: r.date || router.date, auto: true,
  notes: [`Rozcestník mnoha poskytovatelů s jedním API kompatibilním s OpenAI. Cena platí pro ${r.via}: nejlevnější spolehlivou nabídku bez slev, spot a flex režimů. Chcete-li právě ji, zvolte poskytovatele v parametru provider, jinak OpenRouter vybírá sám.`,
    r.region ? 'Směrování jen v EU vyžaduje tarif Business, jeho poplatek 8 % je v ceně započítaný.' : 'V ceně je poplatek 5,5 % za dobití kreditu kartou. Kde se data zpracují, záleží na poskytovateli.']
});
// how the provider runs the model: its own documentation (data/api_specs.json, checked by hand), the rest as listed by OpenRouter
const specs = read(D('api_specs.json'));
for (const a of hw.api) {
  if (a.spec) continue;
  const own = specs.providers[a.provider], doc = own?.models[a.model], listed = router.specs?.[a.model]?.[a.provider];
  if (!doc && !listed) continue;
  const list = 'https://openrouter.ai/models', filled = doc && listed && Object.keys(listed).some(k => !(k in doc)); // also = second source of what the first one leaves out
  a.spec = { ...listed, ...doc, src: doc ? own.src : list, ...(filled ? { also: list } : {}) };
}
// how long ahead the provider announces the end of a model
for (const a of hw.api) {
  const r = hw.retire.providers[a.provider];
  if (r) a.end = { txt: r.own && !a.model.startsWith(r.own) ? r.others : r.txt, src: r.src, read: hw.retire.read };
}
delete hw.retire;
for (const h of hw.hw) {
  const p = prices[h.id];
  delete h.key;
  if (!p) continue;
  const { date, ...price } = p; // buy, or hour, month and setup
  Object.assign(h.rent || h, price);
  Object.assign(h, { asOf: date, auto: true });
}
fs.writeFileSync(path.join(ROOT, 'site', 'hardware.json'), JSON.stringify(hw));
if (dropped.length) console.warn('dropped implausible sizes:', dropped.join(', '));
console.log('models:', cat.length, '· hardware:', hw.hw.length, '· rates:', hw.rates.date);
