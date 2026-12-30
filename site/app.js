{
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nf = (x, d = 0) => (x == null || !isFinite(x)) ? '–' : x.toLocaleString('cs-CZ', { maximumFractionDigits: d, minimumFractionDigits: d });
const gb = b => { const g = b / 1e9; return nf(g, g >= 100 ? 0 : g >= 10 ? 1 : 2) + ' GB'; };
const bn = p => p >= 1e12 ? nf(p / 1e12, 2) + ' bil.' : nf(p / 1e9, p < 1e10 ? 2 : 1) + ' mld.';
const kc = x => (x == null || !isFinite(x)) ? '–' : nf(x, x < 10 ? 2 : 0) + ' Kč';
const csDate = iso => /^\d{4}-\d{2}-\d{2}/.test(iso || '') ? iso.slice(0, 10).split('-').reverse().map(Number).join('. ') : String(iso || '');
const httpsUrl = u => { try { return typeof u === 'string' && new URL(u).protocol === 'https:' ? u : null; } catch { return null; } };
const srcLink = u => httpsUrl(u) ? `<a href="${esc(u)}">${esc(new URL(u).hostname)}</a>` : '–';
const CURS = ['EUR', 'USD', 'GBP'];
// The deployment to GitHub Pages adds ?v=<hash of all files> to the scripts in index.html; the data are asked for under the same version,
// so that a file cached before the deployment never meets the new ones. Elsewhere (artifact, local preview) there is no version.
const VERSION = document.currentScript?.src?.match(/\?v=\w+$/)?.[0] || '';
// A page cached before the last deployment (up to 10 minutes) asks for the current one and reloads itself. Never back to a version seen in this
// tab: right after a deployment the servers may answer with the old and the new page in turns.
if (VERSION) fetch(location.pathname + location.search, { cache: 'no-cache' }).then(r => r.ok ? r.text() : '').then(page => {
  const now = page.match(/app\.js(\?v=\w+)"/)?.[1];
  const seen = sessionStorage.getItem('reloaded') || '';
  if (!now || now === VERSION || seen.includes(now)) return;
  sessionStorage.setItem('reloaded', seen + VERSION + now);
  location.reload();
}).catch(() => { });

const CTX = [4096, 8192, 16384, 32768, 65536, 131072, 262144, 524288, 1048576];
const GROUPS = [['all', 'Vše'], ['apple', 'Apple Mac'], ['own', 'Vlastní PC / GPU'], ['hetzner', 'Hetzner'], ['gcp', 'Google Cloud'], ['aws', 'AWS'], ['azure', 'Azure'], ['do', 'DigitalOcean'], ['ovh', 'OVHcloud'], ['api', 'Hostované API']];
const OWNED = ['apple', 'own'], RENTED = ['hetzner', 'gcp', 'aws', 'azure', 'do', 'ovh'];
const FIELDS = ['quant', 'ctx', 'users', 'kv', 'prompt', 'out', 'cached', 'spec', 'tpsMin', 'onlyfast', 'maxBuy', 'maxMonth', 'maxTok', 'geo', 'hours', 'reqs', 'amort', 'commit', 'peak', 'kwh', 'vat', 'eur', 'usd', 'gbp', 'tin', 'tout', 'wired', 'onlyfit'];
const SCEN_FIELDS = new Set(['quant', 'ctx', 'users', 'kv', 'prompt', 'out', 'cached', 'spec', 'wired']);
const DRAW_ONLY = new Set(['onlyfit', 'onlyfast']);
const HW_FIELDS = ['fhw', 'fhwn', 'ffast']; // "my hardware" above the model table

// Static options right away so saved values can be restored
$('quant').innerHTML = QUANTS.map(q => `<option value="${q.id}"${q.id === 'q4' ? ' selected' : ''}>${esc(q.name)}</option>`).join('');
$('ctx').innerHTML = CTX.map(c => `<option value="${c}"${c === 32768 ? ' selected' : ''}>${c >= 1048576 ? '1M' : (c / 1024) + 'k'} tokenů</option>`).join('');
const midEl = Object.assign(document.createElement('input'), { type: 'hidden', id: 'mid' }); // restores the selection after a new page version
document.body.append(midEl);

let CAT = [], HW = { hw: [], api: [], rates: {} }, model = null, groups = new Set(), selHw = null, rows = [], calc = null;
// Settings storage: localStorage; if unavailable in the sandboxed frame, a private per-user record in the artifact db (see prefs below)
const LS_OK = (() => { try { localStorage.setItem('aihw:t', '1'); return localStorage.getItem('aihw:t') === '1'; } catch { return false; } })();
const MEM = {};
const store = {
  get(k) { try { return LS_OK ? JSON.parse(localStorage.getItem('aihw:' + k)) : MEM[k] ?? null; } catch { return null; } },
  set(k, v) { if (LS_OK) { try { localStorage.setItem('aihw:' + k, JSON.stringify(v)); } catch { } } else { MEM[k] = v; prefsDirty(); } }
};
const selectedRow = () => rows.find(r => r.h.id === selHw);

const CALCS = [
  ['ApX VRAM Calculator', 'https://apxml.com/tools/vram-calculator', 'Web', 'VRAM podle modelu, kvantizace, kontextu a batche, výběr GPU', 'Pevný seznam modelů, bez cen'],
  ['benchlm.ai LLM VRAM Calculator', 'https://www.benchlm.ai/tools/llm-vram-calculator', 'Web', 'Více karet, MoE modely', 'MoE počítá z celkových parametrů, KV cache jako klasický transformer'],
  ['modelfit.io GPU VRAM Calculator', 'https://modelfit.io/gpu-vram-calculator/', 'Web', 'Vejde se model na konkrétní GPU', 'Bez cen pronájmu, bez Apple unified paměti'],
  ['Capital & Compute: Can I run this LLM?', 'https://capitalandcompute.net/can-i-run-this-llm/', 'Web', 'RAM, VRAM a Apple Silicon, pravidla palce', 'Hrubý odhad, bez architektury modelu'],
  ['Inventive HQ LLM VRAM Calculator', 'https://inventivehq.com/tools/llm-vram-calculator', 'Web', 'Libovolný HF model, kvantizace, seznam GPU', 'Jen inference, bez hybridní attention'],
  ['NyxKrage LLM-Model-VRAM-Calculator', 'https://huggingface.co/spaces/NyxKrage/LLM-Model-VRAM-Calculator', 'HF Space', 'Načte config z Hubu, GGUF/EXL2 kvantizace, kontext', 'Starší architektury, MLA a lineární attention nezná'],
  ['llm-mem', 'https://pypi.org/project/llm-mem/', 'CLI (Python)', 'Načte config z Hubu, váhy + KV cache', 'Bez HW doporučení a cen'],
  ['hf-vram-calc', 'https://pypi.org/project/hf-vram-calc/', 'CLI (Python)', 'Navrhne tensor/pipeline paralelismus, export do JSON', 'Bez cen, bez Apple'],
  ['Flavio Copes LLM VRAM', 'https://flaviocopes.com/tools/llm-vram/', 'Web', 'Váhy, KV cache a režie, jednoduché', 'Autor sám uvádí, že nepočítá s GQA ani MLA'],
  ['Tato kalkulačka', '#vysledek', 'Web', 'Typy vrstev z configu (full / sliding / lineární / MLA / komprese DeepSeek V4), skutečné velikosti kvantizací, rychlost kalibrovaná na benchmarcích, ceny Apple CZ, Hetzner, GCP, API, software', 'Rychlost je odhad z publikovaných měření, část cen se udržuje ručně']
];
$('calcs').tBodies[0].innerHTML = CALCS.map(c => `<tr><td><a href="${esc(c[1])}">${esc(c[0])}</a></td><td>${esc(c[2])}</td><td>${esc(c[3])}</td><td>${esc(c[4])}</td></tr>`).join('');
$('tabs').innerHTML = GROUPS.map(([k, n]) => `<button type="button" class="ghost" data-g="${k}" aria-pressed="${k === 'all'}">${n}</button>`).join('');

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
// Context the visitor asked for. The field itself is lowered for models that support less, the wish stays for the next model,
// for the comparison and for the table of models (memory() limits every model to its own maximum).
let wantCtx = +$('ctx').value;
const scen = (ctx = wantCtx) => ({
  ctx, users: clamp(Math.round(+$('users').value) || 1, 1, 10000), kvBytes: +$('kv').value,
  prompt: clamp(+$('prompt').value || 1, 1, ctx), wired: $('wired').checked, fill: 0.5,
  spec: [false, 'mtp', 'dflash2'][+$('spec').value] || false, out: Math.max(1, +$('out').value || 500), cached: clamp(+$('cached').value || 0, 0, 100) / 100
});
// Typical loads. "users" are people waiting for an answer at the same moment, not the head count.
const PRESETS = [
  ['Osobní asistent', { ctx: 16384, users: 1, prompt: 2000, out: 500, cached: 50, tpsMin: 25, reqs: 50, peak: 2.5 }, 'Jeden člověk, běžné dotazy a texty'],
  ['Týmový chat', { ctx: 16384, users: 10, prompt: 3000, out: 500, cached: 50, tpsMin: 25, reqs: 2000, peak: 2.5 }, '10 lidí čeká na odpověď ve stejnou chvíli, to odpovídá zhruba stovce uživatelů'],
  ['Týmový asistent nad dokumenty', { ctx: 131072, users: 5, prompt: 60000, out: 1200, cached: 85, tpsMin: 30, reqs: 2500, peak: 5 }, 'Firma o 100 lidech, agent čte dlouhé spisy: asi 300 úloh denně po 8 voláních modelu. Spis a pokyny se mezi kroky opakují, proto je většina vstupu v cache'],
  ['Kódovací agent', { ctx: 131072, users: 1, prompt: 60000, out: 1000, cached: 90, tpsMin: 60, reqs: 1000, peak: 2.5 }, 'Dlouhý kontext, většina promptu zůstává v cache mezi kroky'],
  ['Hledání v dokumentech (RAG)', { ctx: 32768, users: 4, prompt: 12000, out: 500, cached: 10, tpsMin: 30, reqs: 1000, peak: 2.5 }, 'Dlouhé, pokaždé jiné úryvky dokumentů a krátká odpověď'],
  ['Dávkové zpracování', { ctx: 8192, users: 32, prompt: 3000, out: 300, cached: 0, tpsMin: 5, reqs: 20000, peak: 1 }, 'Mnoho úloh naráz, rozhoduje celková propustnost, ne rychlost jedné odpovědi']
];
const showCtx = () => { const ok = [...$('ctx').options].filter(o => !o.disabled && +o.value <= wantCtx); $('ctx').value = (ok.pop() || $('ctx').options[0]).value; }; // the most the model supports
const drawPresets = () => { $('presets').innerHTML = PRESETS.map(([n, v, t], i) => `<button type="button" class="ghost" data-i="${i}" title="${esc(t)}" aria-pressed="${Object.entries(v).every(([k, x]) => k === 'ctx' ? wantCtx === x : $(k).value === String(x))}">${esc(n)}</button>`).join(''); };
$('presets').addEventListener('click', e => {
  const b = e.target.closest('[data-i]'); if (!b) return;
  const i = +b.dataset.i;
  for (const [k, v] of Object.entries(PRESETS[i][1])) if (k === 'ctx') { wantCtx = v; showCtx(); } else $(k).value = String(v);
  saveInputs(); render(); $('presets').children[i]?.focus();
});
const tpsMin = () => Math.max(1, +$('tpsMin').value || 60);
// Cost inputs are read once per computation. Rate fields are optional: empty = current rate (CNB or web refresh).
// Monthly volume follows from requests per day and the load above; without them it is entered in tin / tout by hand.
const manualVol = { tin: $('tin').value, tout: $('tout').value };
const daysOf = hours => hours >= 730 ? 30.4 : 22; // other operating hours stand for working days
function volume() {
  const reqs = Math.max(0, +$('reqs').value || 0), s = scen(), n = reqs * daysOf(+$('hours').value) / 1e6;
  const v = reqs ? { tin: n * s.prompt, tout: n * s.out } : { tin: Math.max(0, +manualVol.tin || 0), tout: Math.max(0, +manualVol.tout || 0) };
  for (const id of ['tin', 'tout']) {
    $(id).disabled = !!reqs;
    if (reqs) $(id).value = String(+v[id].toPrecision(3)); else if ($(id).value !== manualVol[id]) $(id).value = manualVol[id];
  }
  return { ...v, reqs, cached: s.cached };
}
function costs() {
  const rate = Object.fromEntries(CURS.map(c => [c, +$(c.toLowerCase()).value > 0 ? +$(c.toLowerCase()).value : HW.rates[c]]));
  return {
    rate, vat: $('vat').value === '1', hours: +$('hours').value, commit: +$('commit').value, peak: +$('peak').value || 1, ...volume(),
    amort: Math.max(1, +$('amort').value || 36), kwh: Math.max(0, +$('kwh').value || 0)
  };
}
// Rental rate per month or hour (CZK) for the column and sorting
const rentRate = (cs, h, u) => h.rent.month ? { v: netKc(cs, h.rent.month * u, h.rent.cur, false), unit: '/měs.' } : { v: netKc(cs, h.rent.hour * u, h.rent.cur, false), unit: '/h' };

// Adds a model from Hugging Face, a pasted config or a link and returns the entry to select. It never replaces a catalog model:
// the same id from Hugging Face selects the catalog entry, other data under that id get a different name. Two different pasted
// configs under one name are numbered, because the comparison refers to models by id.
function addEntry(e) {
  const known = CAT.find(x => x.id === e.id && !x.custom);
  if (known && e.hf) return known;
  if (known) e = { ...e, id: e.id + ' (upravený)' };
  const data = x => JSON.stringify([x.c, x.st, x.ov || {}]), base = e.id;
  for (let i = 2; !e.hf && CAT.some(x => x.id === e.id && data(x) !== data(e)); i++) e = { ...e, id: `${base} (${i})` };
  CAT = [e, ...CAT.filter(x => x.id !== e.id)];
  return e;
}
function pickModel(entry) {
  model = { entry, m: modelFromEntry(entry) };
  $('q').value = entry.id; midEl.value = entry.id; store.set('model', entry.custom ? entry : entry.id);
  midEl.dispatchEvent(new Event('input', { bubbles: true }));
  const maxIdx = Math.max(1, CTX.filter(c => c <= model.m.maxCtx).length);
  [...$('ctx').options].forEach((o, i) => o.disabled = i >= maxIdx);
  showCtx();
  selHw = null; render();
}

// Search: item labels are computed once
const alt = x => x.bn?.eciName && !x.bn.eciApprox ? x.bn.eciName : ''; // common name, e.g. NemoChonk Nano = Mistral 5 Nano Preview
const matchesText = (x, s) => !s || `${x.id} ${alt(x)}`.toLowerCase().includes(s);
const label = x => x._label ??= (() => { const m = normalize(x.c, x.st, x.id, x.ov); return `${bn(m.total)}${m.E ? ' · MoE ' + bn(m.active) : ''} · ♥ ${nf(x.meta?.likes || 0)}`; })();
let hi = -1, matches = [], liveTimer = 0, liveSeq = 0;
function search() {
  const s = $('q').value.trim().toLowerCase();
  matches = CAT.filter(x => matchesText(x, s)).slice(0, 60);
  drawList();
  // outside claude.ai: add results from all of Hugging Face
  clearTimeout(liveTimer);
  if (LIVE && s.length >= 3) liveTimer = setTimeout(() => liveSearch(s), 300);
}
function drawList() {
  $('list').innerHTML = matches.map((x, i) => `<li role="option" id="o${i}" data-i="${i}" aria-selected="false"><span>${esc(x.id)}</span><span class="m">${x.live ? `HF · ♥ ${nf(x.meta?.likes || 0)}` : label(x)}</span></li>`).join('') || `<li>Nic nenalezeno${LIVE ? '' : ', použijte načtení config.json níže'}.</li>`;
  $('list').hidden = false; $('q').setAttribute('aria-expanded', 'true');
}

// ---- Live Hugging Face access (only outside the artifact sandbox, where the page can reach HF) ----
const HF = 'https://huggingface.co';
const HF_ID = MODEL_ID; // share.js
let LIVE = false;
async function liveSearch(s) {
  const seq = ++liveSeq;
  try {
    const q = new URLSearchParams({ search: s, sort: 'downloads', limit: '20', filter: 'safetensors' });
    const res = await fetch(`${HF}/api/models?${q}`).then(r => r.ok ? r.json() : []);
    if (seq !== liveSeq || !Array.isArray(res)) return;
    const known = new Set(matches.map(x => x.id));
    const extra = res.filter(m => typeof m?.id === 'string' && HF_ID.test(m.id) && !known.has(m.id) && /text-generation|image-text-to-text|any-to-any/.test(m.pipeline_tag || ''))
      .map(m => ({ id: m.id, live: true, meta: { likes: +m.likes || 0 } }));
    if (extra.length) { matches = [...matches, ...extra].slice(0, 80); drawList(); }
  } catch { }
}
// Fetches a model's config.json and metadata from HF and builds a catalog entry
async function fetchHfEntry(id) {
  if (!HF_ID.test(id)) throw new Error('neplatné ID modelu');
  const [cfg, api] = await Promise.all([
    // Mistral repos without config.json ship params.json (trimConfig converts it)
    fetch(`${HF}/${id}/resolve/main/config.json`).then(r => r.status === 404 ? fetch(`${HF}/${id}/resolve/main/params.json`) : r)
      .then(r => { if (!r.ok) throw new Error(r.status === 401 || r.status === 403 ? 'model vyžaduje přihlášení (gated)' : 'config.json nenalezen'); return r.json(); }),
    fetch(`${HF}/api/models/${id}?expand[]=safetensors&expand[]=likes&expand[]=createdAt&expand[]=cardData`).then(r => r.ok ? r.json() : {})
  ]);
  const st = +api?.safetensors?.total > 0 ? { total: +api.safetensors.total, totalFileSize: +api.safetensors.totalFileSize || 0 } : null;
  const entry = { hf: true, id, c: trimConfig(cfg), st, ov: {}, meta: { likes: +api?.likes || 0, created: String(api?.createdAt || '').slice(0, 10), license: typeof api?.cardData?.license === 'string' ? api.cardData.license : null }, custom: true };
  if (!isUsableModel(normalize(entry.c, st, id))) throw new Error('nepodporovaný config (chybí počet vrstev nebo hidden_size)');
  return entry;
}
async function chooseLive(id) {
  $('q').value = 'Načítám ' + id + '…';
  try { pickModel(addEntry(await fetchHfEntry(id))); }
  catch (err) { $('q').value = model?.entry.id || ''; $('perr').textContent = 'Model se nepodařilo načíst: ' + err.message; $('custWrap')?.setAttribute('open', ''); }
}
// Detects whether the page can reach HF (blocked by the artifact sandbox) and adjusts the UI
async function detectLive() {
  try { LIVE = (await withTimeout(fetch(`${HF}/api/models?limit=1`).then(r => r.ok), 5000)) === true; } catch { LIVE = false; }
  if (!LIVE) return;
  $('liveNote').hidden = false; $('pasteHelp').hidden = true; $('pfetch').hidden = false;
}
function highlight(i) {
  $('o' + hi)?.setAttribute('aria-selected', 'false');
  hi = i; $('o' + hi)?.setAttribute('aria-selected', 'true'); $('o' + hi)?.scrollIntoView({ block: 'nearest' });
}
const close = () => { $('list').hidden = true; $('q').setAttribute('aria-expanded', 'false'); };
const choose = x => { close(); $('q').blur(); if (x.live) chooseLive(x.id); else pickModel(x); };
$('q').addEventListener('focus', () => { $('q').select(); hi = -1; search(); });
$('q').addEventListener('input', () => { hi = -1; search(); });
$('q').addEventListener('keydown', e => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); highlight(Math.max(0, Math.min(matches.length - 1, hi + (e.key === 'ArrowDown' ? 1 : -1)))); }
  else if (e.key === 'Enter' && matches.length) { e.preventDefault(); choose(matches[Math.max(0, hi)]); }
  else if (e.key === 'Escape') { close(); if (model) $('q').value = model.entry.id; }
});
$('list').addEventListener('mousedown', e => e.preventDefault()); // keeps focus in the search field
$('list').addEventListener('click', e => { const li = e.target.closest('li[data-i]'); if (li) choose(matches[+li.dataset.i]); });
$('q').addEventListener('blur', () => setTimeout(() => { close(); if (model && !$('q').value) $('q').value = model.entry.id; }, 150));

// Custom model
$('hfid').addEventListener('input', () => {
  const id = $('hfid').value.trim();
  $('hflinks').innerHTML = HF_ID.test(id)
    ? `<a href="https://huggingface.co/${esc(id)}/raw/main/config.json">1. config.json</a> · <a href="https://huggingface.co/api/models/${esc(id)}?expand[]=safetensors">2. API (parametry)</a> · <a href="https://huggingface.co/${esc(id)}">stránka modelu</a>`
    : 'Odkazy se objeví po zadání ID.';
});
$('pfetch').addEventListener('click', async () => {
  $('perr').textContent = '';
  const id = $('hfid').value.trim();
  try { $('perr').textContent = 'Načítám…'; const e = addEntry(await fetchHfEntry(id)); pickModel(e); $('perr').textContent = 'Načteno: ' + id + (e.st ? '' : ' (počet parametrů odhadnut z configu)'); }
  catch (err) { $('perr').textContent = 'Nepodařilo se načíst: ' + err.message; }
});
$('pload').addEventListener('click', () => {
  $('perr').textContent = '';
  try {
    const cfg = JSON.parse($('pcfg').value);
    let st = null;
    if ($('papi').value.trim()) { const a = JSON.parse($('papi').value); const s = a.safetensors || a; if (+s.total > 0) st = { total: +s.total, totalFileSize: +s.totalFileSize || 0 }; }
    const ov = {}; if (+$('ptot').value) ov.total = +$('ptot').value; if (+$('pact').value) { ov.active = +$('pact').value; ov.src = 'zadáno'; }
    const id = $('hfid').value.trim() || 'vlastní model';
    const entry = { id, c: trimConfig(cfg), st, ov, meta: {}, custom: true };
    if (!isUsableModel(normalize(entry.c, st, id, ov))) throw new Error('V configu chybí num_hidden_layers nebo hidden_size.');
    const added = addEntry(entry);
    pickModel(added);
    $('perr').textContent = 'Načteno: ' + added.id + (st ? '' : ' (počet parametrů odhadnut z configu)');
    $('vysledek').scrollIntoView();
  } catch (err) { $('perr').textContent = 'Nepodařilo se načíst: ' + err.message; }
});

// Price caps (CZK, with/without VAT as selected); empty = no limit. Compared as displayed, so a row showing 35 Kč passes a cap of 35.
// maxBuy applies to owned hardware only, maxMonth and maxTok to everything including rentals and APIs.
const myHw = () => HW.hw.find(h => h.id === $('fhw').value);
// Machines to combine: what the price list allows; for the visitor's own machine at most the number they have
const unitsOf = h => Math.min(h.maxUnits || 1, h.id === $('fhw').value ? +$('fhwn').value : Infinity);
const capOf = id => +$(id).value > 0 ? +$(id).value : Infinity;
const maxBuy = () => capOf('maxBuy');
const asShown = x => x == null ? Infinity : x < 10 ? Math.round(x * 100) / 100 : Math.round(x);
const overBuy = (cs, h, units = 1) => h.buy > 0 && asShown(netKc(cs, h.buy * units, 'CZK', h.buyVat)) > maxBuy();
// without any output volume there is no price per 1M tokens to compare
const withinCaps = r => asShown(r.month) <= capOf('maxMonth') && (r.per1M == null && r.p.fit !== 'no' || asShown(r.per1M) <= capOf('maxTok'));
// One machine (or cluster) with its price
function hwRow(h, m, q, s, mem, cs, capped) {
  const best = pickUnits(m, q, s, mem, h, unitsOf(h), u => !capped || !overBuy(cs, h, u)), { load, reading } = best.p.fit === 'no' ? { load: 0, reading: 0 } : busyShare(cs, best.p, s), c = monthly(cs, h, best.u, load, reading);
  return { mem, ...best, places: placesOf(m, q, s, h, best.u, best.p), ...c, load, reading, machines: machinesFor(cs, load), fmtOk: fmtSupported(q, h, m), per1M: best.p.fit === 'no' ? null : costPer1M(c.month, cs, load) };
}
// How the provider runs the model; what it does not state is said, not guessed
const tokTxt = v => { const k = v % 1000 ? 1024 : 1000, M = v / k ** 2; return M >= 1 ? nf(M, M % 1 ? 1 : 0) + 'M' : nf(v / k) + 'k'; }; // some write 128,000, others 131,072 for 128k
const specTxt = a => `${a.spec?.quant || 'kvantizace neuvedena'} · ${a.spec?.ctx ? 'kontext ' + tokTxt(a.spec.ctx) : 'kontext neuveden'}${a.spec?.out ? `, odpověď až ${tokTxt(a.spec.out)}` : ''}`;
// limits of the provider below the entered load; 5 % tolerance, some write 128k for 131,072 and others for 128,000
const apiLimit = (a, s) => a.spec?.ctx < s.ctx * 0.95 ? `kontext jen ${tokTxt(a.spec.ctx)}` : a.spec?.out < s.out * 0.95 ? `odpověď jen ${tokTxt(a.spec.out)}` : '';
const apiRow = (a, cs, s, month = apiPrice(cs, a)) => ({
  limit: apiLimit(a, s),
  api: a, h: { id: 'api-' + a.provider + '-' + a.name, group: 'api', name: a.provider, sub: `${a.name}${a.via ? ` (${a.via})` : ''} · ${nf(a.pin, 3)} / ${nf(a.pout, 2)} ${curSym(a.cur)} za 1M vstup / výstup${a.pcache != null ? `, z cache ${nf(a.pcache, 3)}` : ''}`, src: a.src },
  u: 1, p: { fit: 'ok' }, fmtOk: true, month, per1M: costPer1M(month, cs)
});
const evalHw = (m, q, s, mem, cs) => [
  ...HW.hw.filter(h => !overBuy(cs, h)).map(h => hwRow(h, m, q, s, mem, cs, true)), // a single machine over the budget is out
  ...HW.api.filter(a => a.model === model.entry.id).map(a => apiRow(a, cs, s))
];

// Hosting region: flags and filter (owned hardware is on-premises and counts as EU in the filter)
const GEO = { EU: ['🇪🇺', 'EU'], US: ['🇺🇸', 'USA'], CA: ['🇨🇦', 'Kanada'], UK: ['🇬🇧', 'Velká Británie (mimo EU)'], global: ['🌐', 'globální směrování, region nezaručen'], local: ['🏠', 'vlastní hardware u vás'], '?': ['❔', 'region neuveden'] };
const geoOf = r => Array.isArray((r.api || r.h).geo) ? (r.api || r.h).geo : ['?'];
const geoFlags = r => geoOf(r).map(g => GEO[g] || GEO['?']).map(([f, t]) => `<span class="flag" title="${esc(t)}" aria-label="${esc(t)}">${f}</span>`).join('');
function geoMatch(r) {
  const want = $('geo').value, g = geoOf(r);
  if (!want) return true;
  if (want === 'EU') return g.includes('EU') || g.includes('local');
  if (want === 'US') return g.includes('US');
  return g.some(x => !['EU', 'US', 'local'].includes(x));
}

// Row state
const runs = r => r.p.fit !== 'no' && r.fmtOk;            // runs (possibly with offload)
const fitsVram = r => holdsAll(r.p) && r.fmtOk;           // fits entirely in (V)RAM, possibly as a cluster
const usable = r => !r.api && runs(r);                     // speed is meaningful to show
const fitRank = r => r.api ? 0 : !r.fmtOk ? 3 : holdsAll(r.p) ? (r.u > 1 ? 1 : 0) : r.p.fit === 'queue' ? 1.5 : r.p.fit === 'off' ? 2 : 4;
// speed vs. the user's target: s4 = meets it (optimal), s2 = at least 40 %, s1 = less
const speedCls = t => t >= tpsMin() ? 's4' : t >= tpsMin() * 0.4 ? 's2' : 's1';
const enough = r => r.api || r.machines === 1; // delivers the volume even in the busiest hour
const loadTxt = r => {
  if (r.api || !usable(r)) return '';
  const pct = nf(r.load * 100, r.load < 0.1 ? 1 : 0), n = nf(r.machines);
  return enough(r) ? `<div class="sub load">vytížení ${pct} %</div>`
    : `<div class="sub load s1" title="Průměrné vytížení ${pct} %. Aby stačil i ve špičce, bylo by potřeba ${n}× víc strojů.">${r.load > 1 ? 'objem nezvládne' : 've špičce nestačí'}, potřeba ${n}×</div>`;
};
const endTxt = r => r.api?.end ? `<div class="sub">Konec modelu: ${esc(r.api.end.txt)}</div>` : ''; // notice before the provider retires a model
const commitTxt = r => r.committed ? `<div class="sub">závazek ${r.committed === 1 ? '1 rok' : r.committed + ' roky'}</div>` : '';
const fast = r => usable(r) && r.p.tps1 >= tpsMin();
// meter: full width = 1.5× the target, tick = the target
const meter = t => `<span class="mt ${speedCls(t)}" title="${nf(t, 0)} z požadovaných ${nf(tpsMin(), 0)} tok/s"><i style="width:${Math.min(100, t / tpsMin() / 1.5 * 100).toFixed(1)}%"></i><b></b></span>`;
// interval in which 80 % of published measurements of similar machines fell
const rangeTxt = r => r ? `${nf(r[0], r[0] < 10 ? 1 : 0)}–${nf(r[1], r[1] < 10 ? 1 : 0)}` : '';
const GUESS = 'Zrychlení propojených Maců je změřené jen na dvou a čtyřech M5 Ultra. Tady se předpokládá stejné, rozmezí proto sahá dolů až k rychlosti bez něj.';
const guessSub = r => r.p.guess ? `<div class="sub s1" title="${GUESS}">odhad bez měření</div>` : '';
const rangeSub = r => `<div class="sub">${r.p.range1 ? rangeTxt(r.p.range1) : r.p.fit === 'off' ? 'hrubý odhad' : 'neověřeno'}</div>`;
const perUserTxt = r => { const v = r.p.tpsAgg / r.p.active; return nf(v, v < 10 ? 1 : 0); }; // users in a queue get nothing meanwhile
const ttftTxt = t => t == null || !isFinite(t) ? '–' : t < 1 ? nf(t * 1000, 0) + ' ms' : nf(t, 1) + ' s';
// the same interval for the wait; one unit for both ends
const ttftRange = r => { const v = r.p.rangeTtft; if (!v) return ''; const ms = v[1] < 1, f = x => ms ? nf(x * 1000, 0) : nf(x, x < 10 ? 1 : 0); return `${f(v[0])}–${f(v[1])} ${ms ? 'ms' : 's'}`; };
const ttftCell = (r, users) => ttftTxt(r.p.ttft) + (r.p.rangeTtft ? `<div class="sub" title="${r.p.guess ? GUESS : 'V tomto rozmezí skončilo 80 % publikovaných měření'}">${ttftRange(r)}</div>` : '') + (users > 1 ? `<div class="sub">nápor ${ttftTxt(r.p.ttftMax)}</div>` : '');
const fitTxt = r => r.p.fit === 'ok' ? (r.u > 1 ? `cluster ${r.u} strojů${r.p.guess ? ', odhad bez měření' : ''}` : tight(r) ? 'vejde se jen na doraz' : 'vejde se') : r.p.fit === 'queue' ? `naráz ${nf(r.p.active)} z ${nf(calc.s.users)} uživatelů` : r.p.fit === 'off' ? `offload ${nf(r.p.off * 100, 0)} % do RAM` : 'nevejde se';
// Memory really taken: only by the users served at once, without the table on the SSD
const taken = r => r.mem.need - 1.06 * (r.p.tableOnSsd || 0) - (calc.s.users - r.p.active) * (r.mem.perSeq + r.mem.stateSeq);
// A Mac whose memory is nearly full may stall (oMLX issue 5996: 69 -> 12 tok/s with about 93 % by this estimate). Raising the limit does not
// add memory, so the warning goes by the default one.
const tight = r => r.h.kind === 'apple' && runs(r) && taken(r) / usableBytes(r.h, r.u) > 0.9;
function fitBadge(r) {
  if (r.api) return r.limit ? `<span class="b off">${r.limit}</span>` : '<span class="b ok">API</span>';
  if (!r.fmtOk) return '<span class="b no">formát nelze</span><div class="sub">zvolte jinou kvantizaci</div>';
  const room = !r.places ? '' : `<div class="sub">naráz max ${nf(r.places)} uživ.</div>`;
  return (r.p.fit === 'ok' ? (r.u > 1 ? `<span class="b cl">cluster ${r.u}×</span>` : '<span class="b ok">ano</span>') : r.p.fit === 'queue' ? '<span class="b off">s frontou</span>' : r.p.fit === 'off' ? `<span class="b off">offload ${nf(r.p.off * 100, 0)} %</span>` : '<span class="b no">ne</span>') + guessSub(r) + room + (r.p.tableOnSsd ? `<div class="sub" title="Tabulka n-gramů (${gb(r.p.tableOnSsd)}) se čte z disku, jinak by se model nevešel">část na SSD</div>` : '') + (tight(r) ? '<div class="sub s1" title="Model zabere přes 90 % paměti pro grafiku. Rychlost pak může několikanásobně klesnout, podrobnosti jsou po výběru stroje v sekci Software.">paměť na doraz</div>' : '');
}

// Table sorting
const COLS = [
  ['name', 'Hardware', '', r => (r.h.name || '').toLowerCase()],
  ['mem', 'Paměť', 'r', r => r.api ? -1 : r.h.mem * r.u],
  ['fit', 'Vejde se?', '', fitRank],
  ['tps1', 'tok/s · 1 uživ.', 'r', r => usable(r) ? r.p.tps1 : -1],
  ['ttft', '1. token', 'r', r => usable(r) ? r.p.ttft : Infinity],
  ['tpsAgg', 'tok/s · celkem', 'r', r => usable(r) ? r.p.tpsAgg : -1],
  ['buy', 'Pořízení / sazba', 'r', r => r.buy ?? (r.h.rent ? rentRate(calc.cs, r.h, r.u).v * (r.h.rent.month ? 1 : calc.cs.hours) : -1)],
  ['month', 'Kč / měsíc', 'r', r => r.month],
  ['per1M', 'Kč / 1M tok.', 'r', r => r.per1M ?? Infinity]
];
let sortK = store.get('sortK') || 'month', sortDir = store.get('sortDir') || 1;
$('hwt').tHead.addEventListener('click', e => {
  const b = e.target.closest('[data-k]'); if (!b) return;
  const k = b.dataset.k;
  // first click: performance and memory descending, others ascending
  sortDir = k === sortK ? -sortDir : (['tps1', 'tpsAgg', 'mem'].includes(k) ? -1 : 1); sortK = k;
  store.set('sortK', sortK); store.set('sortDir', sortDir); draw();
});

// Computation (only when the model or inputs change) and rendering (also on row, group or sort selection)
function compute() {
  const m = model.m, q = QUANTS.find(x => x.id === $('quant').value) || QUANTS[6], s = kvScen(q, scen(+$('ctx').value));
  const mem = memory(m, q, s), cs = costs();
  const all = evalHw(m, q, s, mem, cs);
  rows = all.filter(withinCaps).sort((a, b) => fitRank(a) - fitRank(b) || a.month - b.month);
  const cheapest = (g, test) => rows.filter(r => g.includes(r.h.group) && geoMatch(r) && test(r)).sort((a, b) => a.month - b.month)[0];
  // machines that deliver the monthly volume first; among them prefer the target speed, then a single machine over a cluster
  const pick = (g, vol) => cheapest(g, r => vol(r) && fast(r) && fitsVram(r) && r.u === 1) || cheapest(g, r => vol(r) && fast(r) && fitsVram(r)) || cheapest(g, r => vol(r) && fitsVram(r) && r.u === 1) || cheapest(g, r => vol(r) && fitsVram(r)) || cheapest(g, r => vol(r) && runs(r));
  const bestOf = g => pick(g, enough) || pick(g, () => true);
  const recs = [
    ['Nejlevnější vlastní', bestOf(OWNED)],
    ['Nejlevnější pronájem', bestOf(RENTED)],
    ['Nejrychlejší vlastní HW', rows.filter(r => fitsVram(r) && geoMatch(r) && OWNED.includes(r.h.group)).sort((a, b) => b.p.tps1 - a.p.tps1 || a.month - b.month)[0]],
    ['Hostované API', rows.filter(r => r.api && geoMatch(r)).sort((a, b) => !!a.limit - !!b.limit || a.month - b.month)[0]]
  ].filter(r => r[1]);
  calc = { m, q, s, mem, cs, recs, capped: all.filter(r => (r.api || runs(r)) && !withinCaps(r)).length };
}
function render() { if (model) { compute(); drawModel(); draw(); renderModels(); } }

function drawModel() {
  const { m, q, s, mem } = calc, e = model.entry;
  $('need').textContent = gb(mem.need);
  $('figSub').textContent = `${q.name} · ${nf(mem.ctx)} tokenů × ${s.users} ${s.users === 1 ? 'uživatel' : s.users < 5 ? 'uživatelé' : 'uživatelů'}`;
  const parts = [['Váhy', mem.W, 'var(--w)'], ['KV cache', mem.kvTotal, 'var(--kv)'], ['Stav lin. attention', mem.state, 'var(--st)'], ['Rezerva runtime', mem.overhead, 'var(--ov)']].filter(p => p[1] > mem.need * 0.002);
  $('bar').innerHTML = parts.map(p => `<span style="width:${(p[1] / mem.need * 100).toFixed(2)}%;background:${p[2]}" title="${p[0]}"></span>`).join('');
  $('keys').innerHTML = parts.map(p => `<span><i style="background:${p[2]}"></i>${p[0]} ${gb(p[1])}</span>`).join('');
  $('mName').textContent = e.id;
  const linName = { gdn: 'Gated DeltaNet', kda: 'KDA', mamba: 'Mamba', conv: 'konvoluce' }[m.linKind] || esc(m.linKind);
  const kinds = [m.full && `${nf(m.full)}× plná${m.mla ? ' (MLA)' : ''}`, m.slide && `${nf(m.slide)}× sliding (okno ${nf(m.win)})`, m.lin && `${nf(m.lin)}× lineární (${linName})`].filter(Boolean).join(', ');
  $('mSub').innerHTML = `${esc(m.type)}${m.vision ? ' · obraz' : ''}${m.audio ? ' · zvuk' : ''}${e.meta?.license ? ' · licence ' + esc(e.meta.license) : ''}${e.meta?.created ? ' · vydáno ' + esc(csDate(e.meta.created)) : ''}${e.custom ? '' : ` · <a href="https://huggingface.co/${esc(e.id)}">Hugging Face</a> · <a href="https://openrouter.ai/models?q=${encodeURIComponent(e.id.split('/').pop())}">ceny na OpenRouteru</a>`}`;
  const F = [
    ['Parametry celkem', bn(m.total)],
    ['Aktivní na token', m.E ? bn(m.active) + (m.activeIn < m.active ? `, v promptu ${bn(m.activeIn)}` : '') + ` (${esc(m.activeSrc)})` : 'vše (dense)'],
    ['Architektura', m.E ? `MoE ${nf(m.k)} z ${nf(m.E)}${m.shared ? ' + ' + nf(m.shared) + ' sdílený' : ''}` : 'Dense'],
    ['Vrstvy', m.loop && !m.loopKv ? `${nf(m.L)}, průchodů na token ${nf(m.L + m.loop)}: ${kinds}` : `${nf(m.L)}: ${kinds}${m.loop ? ` · ${nf(m.L + m.loop)} průchodů na token` : ''}`],
    ['Max. kontext', nf(m.maxCtx) + ' tok.'],
    ['KV cache na token', mem.kvPerTok ? nf(mem.kvPerTok / 1024, 1) + ' KB' : 'jen okno'],
    ['Nativní soubory', (m.fileSize ? gb(m.fileSize) + ' · ' : '') + esc(String(m.dtype))],
    ['Váhy po kvantizaci', gb(mem.W) + (m.qs?.[q.id] ? ' <span class="sub">(soubory na HF)</span>' : q.id === 'native' ? '' : ' <span class="sub">(odhad)</span>')]
  ];
  const tests = testsOf(e.id), near = q.id in QBITS && tests.find(t => t.bits === QBITS[q.id]);
  if (tests.length) F.push(['Test po kvantizaci', tests.map(t => `<span title="${esc(testRuns(t))}">${t === near ? '' : '<span class="sub">'}${testTxt(t)} <span class="sub">(${testSub(t)})</span>${t === near ? '' : '</span>'}</span>`).join('<br>') + ` <a class="sub" href="${TEST_URL}">zdroj</a>`]);
  $('facts').innerHTML = F.map(f => `<div><dt>${f[0]}</dt><dd>${f[1]}</dd></div>`).join('');
  const notes = [...m.notes];
  if (m.E) notes.push(`Rychlost generování odpovídá ~${bn(m.active * (m.L + m.loop) / m.L)} aktivních parametrů${m.loop ? ' (včetně opakovaných průchodů)' : ''}, paměť ale musí pojmout všech ${bn(m.total)}`);
  if (q.vllm && +$('kv').value < 1) notes.push('vLLM a SGLang umí KV cache nejvýš v FP8, počítá se proto s ní místo Q4.');
  if (+$('ctx').value < wantCtx) notes.push(`Zadaný kontext ${nf(wantCtx / 1024)}k tento model nepodporuje, počítá se s ${nf(+$('ctx').value / 1024)}k. U dalšího modelu se vrátí původní hodnota.`);
  if (m.lin) notes.push('Hybridní attention: KV cache roste jen ve vrstvách s plnou attention, proto je dlouhý kontext levný.');
  if (q.id !== 'native' && m.fileSize && mem.W > m.fileSize * 1.05) notes.push('Zvolená přesnost je vyšší než nativní soubory: zbytečné, model je už kvantizovaný.');
  $('mNotes').textContent = notes.join(' ');
}

// Payback of the cheapest owned machine against the cheapest rental and hosted API, and whether it can deliver the entered token volume
function drawPayback() {
  const { recs, cs } = calc, by = k => recs.find(r => r[0] === k)?.[1], own = by('Nejlevnější vlastní'), rent = by('Nejlevnější pronájem'), api = by('Hostované API');
  const out = [];
  if (own && usable(own)) {
    const power = own.power, name = r => `${r.u > 1 ? r.u + '× ' : ''}${esc(r.h.name)}`;
    const months = alt => alt.month > power ? own.buy / (alt.month - power) : Infinity;
    const span = n => n < 1 ? 'za méně než měsíc' : n <= 120 ? `za ${nf(n, n < 10 ? 1 : 0)} měsíce`.replace(/^za ([\d\s]+) měsíce$/, 'za $1 měsíců') : 'prakticky nikdy (víc než 10 let)';
    if (rent) out.push(`<li><b>Proti pronájmu</b> ${name(rent)} (${kc(rent.month)} / měs.) se ${name(own)} za ${kc(own.buy)} zaplatí <b>${span(months(rent))}</b>.${own.p.tps1 < rent.p.tps1 * 0.5 ? ` Pronájem je ale výrazně rychlejší (${nf(rent.p.tps1, 0)} proti ${nf(own.p.tps1, 0)} tok/s).` : ''}</li>`);
    if (api && api.month > 0) out.push(`<li><b>Proti API</b> ${esc(api.h.name)} (${kc(api.month)} / měs.) se zaplatí <b>${span(months(api))}</b>. </li>`);
    const load = own.load;
    if (cs.tin + cs.tout > 0) out.push(`<li><b>Kapacita:</b> zadaný objem (${cs.reqs ? `${nf(cs.reqs)} dotazů denně, ` : ''}${nf(cs.tin, cs.tin < 10 ? 1 : 0)} mil. tokenů vstup, ${nf(cs.tout, cs.tout < 10 ? 1 : 0)} mil. výstup za měsíc) vytíží ${name(own)} na ${nf(load * 100, 0)} % doby provozu${enough(own) ? cs.peak > 1 ? ` a ve špičce na ${nf(load * cs.peak * 100, 0)} %` : '' : `, <b>${load > 1 ? 'nestačí tedy' : 've špičce tedy nestačí'}</b>: potřebujete ${nf(own.machines)}× víc těchto strojů, rychlejší stroj, nebo API`}.</li>`);
  }
  drawCostChart([['Vlastní stroj', own], ['Pronájem', rent], ['API', api]].filter(([, r]) => r && (r.api || usable(r))));
  $('payback').innerHTML = out.length ? `<h3>Kdy se vyplatí vlastní hardware</h3><ul class="req">${out.join('')}</ul>` : '';
}

// Monthly cost by volume: at which load the owned machine beats renting and the API. Log scales, the entered volume is k = 1.
const SERIES = { 'Vlastní stroj': 'var(--s1)', Pronájem: 'var(--s2)', API: 'var(--s3)' };
let chart = null;
function drawCostChart(series) {
  const box = $('costChart'), { cs } = calc;
  box.hidden = $('costBox').hidden = series.length < 2 || !(cs.tout > 0);
  if (box.hidden) { chart = null; return; }
  const unit = cs.reqs ? { v: cs.reqs, name: 'dotazů denně' } : { v: cs.tout, name: 'mil. výstupních tokenů měsíčně' };
  const ks = Array.from({ length: 161 }, (_, i) => 10 ** (-2 + i / 40)); // 0.01 to 100 times the entered volume
  const at = ([name, r]) => ({ name, r, color: SERIES[name], y: ks.map(k => costAt(cs, r, k)) });
  const S = series.map(at), W = Math.max(300, box.clientWidth), H = 300, M = { l: 64, r: 14, t: 14, b: 44 };
  const all = S.flatMap(x => x.y).filter(v => v > 0), y0 = Math.floor(Math.log10(Math.max(1, Math.min(...all)))), y1 = Math.ceil(Math.log10(Math.max(...all)));
  const X = k => M.l + (Math.log10(k) + 2) / 4 * (W - M.l - M.r), Y = v => H - M.b - (Math.log10(Math.max(v, 10 ** y0)) - y0) / (y1 - y0) * (H - M.t - M.b);
  const num = v => nf(v, v < 1 ? 2 : v < 10 ? 1 : 0), round = v => +v.toPrecision(2);
  const yt = Array.from({ length: y1 - y0 + 1 }, (_, i) => 10 ** (y0 + i)), xt = [0.01, 0.1, 1, 10, 100];
  // volumes at which the owned machine is cheaper than the other one
  const own = S.find(x => x.name === 'Vlastní stroj'), cross = own ? S.filter(x => x !== own).map(o => ({ o, spans: cheaperSpans(own.y, o.y) })) : [];
  const marks = cross.flatMap(({ o, spans }) => spans.filter(([i]) => i > 0).map(([i]) => `<circle cx="${X(ks[i])}" cy="${Y(own.y[i])}" r="5" fill="var(--bg)" stroke="${o.color}" stroke-width="2.5"/>`)).join('');
  box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" tabindex="0" role="img" aria-label="Měsíční náklady podle objemu, hodnoty jsou v tabulce pod grafem">
    ${yt.map(v => `<line x1="${M.l}" x2="${W - M.r}" y1="${Y(v)}" y2="${Y(v)}" class="grid"/><text x="${M.l - 8}" y="${Y(v) + 4}" text-anchor="end">${v >= 1e6 ? nf(v / 1e6) + ' mil.' : nf(v)}</text>`).join('')}
    ${xt.map(k => `<text x="${X(k)}" y="${H - M.b + 18}" text-anchor="${k === 0.01 ? 'start' : k === 100 ? 'end' : 'middle'}">${num(round(unit.v * k))}</text>`).join('')}
    <text x="${(W + M.l) / 2}" y="${H - 6}" text-anchor="middle">${unit.name}</text>
    <line x1="${X(1)}" x2="${X(1)}" y1="${M.t}" y2="${H - M.b}" class="now"/><text x="${X(1) + 6}" y="${M.t + 10}">vaše zátěž</text>
    ${S.map(x => `<path d="${x.y.map((v, i) => `${i ? 'L' : 'M'}${X(ks[i]).toFixed(1)} ${Y(v).toFixed(1)}`).join('')}" fill="none" stroke="${x.color}" stroke-width="2" stroke-linejoin="round"/>`).join('')}
    ${marks}<line class="cross" y1="${M.t}" y2="${H - M.b}" hidden/></svg><div class="tip" hidden></div>`;
  const label = x => `${x.name}: ${x.r.u > 1 ? x.r.u + '× ' : ''}${x.r.h.name}`;
  $('costKeys').innerHTML = S.map(x => `<span><i style="background:${x.color}"></i>${esc(label(x))}</span>`).join('');
  $('costTxt').textContent = cross.map(({ o, spans }) => {
    const [who, than] = o.name === 'API' ? ['API', 'než API'] : ['Pronájem', 'než pronájem'];
    const at = i => num(round(unit.v * ks[i])), end = ks.length - 1;
    const text = spans.map(([a, b]) => a === 0 ? `do ${at(b)}` : b === end ? `od ${at(a)}` : a === b ? `kolem ${at(a)}` : `mezi ${at(a)} a ${at(b)}`).join(', ');
    return !spans.length ? `${who} vychází levněji než vlastní stroj v celém zobrazeném rozsahu.` : spans[0][0] === 0 && spans[0][1] === end ? `Vlastní stroj je levnější ${than} v celém zobrazeném rozsahu.` : `Vlastní stroj je levnější ${than} zhruba ${text} ${unit.name}.${spans.at(-1)[1] < end || spans.length > 1 ? ' Pořadí se mění podle toho, kdy je potřeba další stroj.' : ''}`;
  }).join(' ');
  const rowsK = [0.01, 0.1, 0.3, 1, 3, 10, 100];
  $('costTable').innerHTML = `<thead><tr><th class="r">${unit.name}</th>${S.map(x => `<th class="r">${esc(x.name)}</th>`).join('')}</tr></thead><tbody>${rowsK.map(k => `<tr><td class="r">${num(round(unit.v * k))}</td>${S.map(x => `<td class="r">${kc(costAt(cs, x.r, k))}</td>`).join('')}</tr>`).join('')}</tbody>`;
  chart = { S, ks, X, unit, W, num, round, i: 80 };
}
function chartTip(i) {
  const line = $('costChart').querySelector('.cross'), tip = $('costChart').querySelector('.tip');
  if (!chart || !line) return;
  if (i == null) { line.setAttribute('hidden', ''); tip.hidden = true; return; }
  chart.i = i = clamp(i, 0, chart.ks.length - 1);
  const x = chart.X(chart.ks[i]);
  line.removeAttribute('hidden'); line.setAttribute('x1', x); line.setAttribute('x2', x);
  tip.innerHTML = `<div>${chart.num(chart.round(chart.unit.v * chart.ks[i]))} ${chart.unit.name}</div>${chart.S.map(s => `<div><i style="background:${s.color}"></i><b>${kc(s.y[i])}</b> ${esc(s.name)}</div>`).join('')}`;
  tip.hidden = false;
  tip.style.left = clamp(x + 12, 0, chart.W - tip.offsetWidth - 4) + 'px';
}
$('costChart').addEventListener('pointermove', e => {
  const svg = e.target.closest('svg'); if (!svg || !chart) return;
  const x = (e.clientX - svg.getBoundingClientRect().left) * chart.W / svg.getBoundingClientRect().width;
  chartTip(chart.ks.reduce((b, k, i) => Math.abs(chart.X(k) - x) < Math.abs(chart.X(chart.ks[b]) - x) ? i : b, 0));
});
$('costChart').addEventListener('pointerleave', () => chartTip(null));
$('costChart').addEventListener('focusin', () => chartTip(80));
$('costChart').addEventListener('focusout', () => chartTip(null));
$('costChart').addEventListener('keydown', e => { const d = { ArrowLeft: -4, ArrowRight: 4 }[e.key]; if (d && chart) { e.preventDefault(); chartTip(chart.i + d); } });
let chartW = 0;
new ResizeObserver(() => { const w = $('costBox').clientWidth; if (calc && w && Math.abs(w - chartW) > 1) { chartW = w; drawPayback(); } }).observe($('costBox').parentElement);

// Why the table is empty; hosted APIs offer only some models, usually not fine-tuned versions
function emptyTxt() {
  const id = model.entry.id, apis = HW.api.filter(a => a.model === id), only = groups.size === 1 && groups.has('api');
  if (only && !apis.length) {
    const base = CAT.find(x => x.id === model.entry.meta?.note?.base), n = base ? HW.api.filter(a => a.model === base.id).length : 0;
    return `Model <b>${esc(id)}</b> nenabízí žádné z hostovaných API, která kalkulačka sleduje. Není to tím, že by API zátěž nezvládlo. Model si můžete provozovat na vlastním nebo pronajatém stroji` +
      (n ? `, nebo použít původní <button type="button" class="lnk" data-base="${esc(base.id)}">${esc(base.id)}</button> (počet nabídek API: ${n}).` : '.');
  }
  if (only && !apis.some(a => geoMatch({ api: a }))) return `Ve zvoleném regionu model žádné hostované API nenabízí. V ostatních regionech je počet nabídek ${apis.length}.`;
  return 'Nic nevyhovuje. Zkuste nižší kvantizaci, kratší kontext, méně uživatelů nebo uvolněte cenové stropy a filtry.';
}
function draw() {
  if (!calc) return;
  drawPayback(); drawPresets(); drawCompare();
  const { recs, cs, s } = calc;
  if (!selHw || !selectedRow()) selHw = recs[0]?.[1].h.id || rows[0]?.h.id;
  $('recs').innerHTML = recs.map(([k, r]) => `<div class="rec${r.h.id === selHw ? ' sel' : ''}" data-id="${esc(r.h.id)}" tabindex="0" role="button"><div class="k">${k}</div><div class="n">${geoFlags(r)} ${r.u > 1 ? r.u + '× ' : ''}${esc(r.h.name)}</div><div class="sub">${esc(r.h.sub || '')}</div><div class="p">${kc(r.month)} / měs.</div><div class="sub">${r.api ? esc(specTxt(r.api)) + (r.limit ? `, <b>${r.limit}</b>` : '') : `<span class="sp ${speedCls(r.p.tps1)}">${nf(r.p.tps1, 0)} tok/s</span>${r.p.range1 ? ` (${rangeTxt(r.p.range1)})` : ''} pro 1 uživatele${fast(r) ? '' : `, požadavek ${nf(tpsMin(), 0)}`} · ${fitTxt(r)}`}</div>${r.api ? '' : meter(r.p.tps1)}</div>`).join('') || `<p>${calc.capped ? 'Zadaným cenovým stropům a filtrům nic nevyhovuje.' : 'Model se nevejde na žádný hardware v číselníku.'}</p>`;

  const col = COLS.find(c => c[0] === sortK) || COLS.find(c => c[0] === 'month');
  const shown = rows.filter(r => (!groups.size || groups.has(r.h.group)) && geoMatch(r) && (!$('onlyfit').checked || runs(r)) && (!$('onlyfast').checked || r.api || fast(r)))
    .map(r => [col[3](r), r]).sort(([x, a], [y, b]) => (x < y ? -1 : x > y ? 1 : 0) * sortDir || a.month - b.month).map(([, r]) => r);
  $('hwt').tHead.rows[0].innerHTML = COLS.map(([k, n, cl]) => `<th class="${cl}" aria-sort="${k === sortK ? (sortDir > 0 ? 'ascending' : 'descending') : 'none'}"><button type="button" class="th" data-k="${k}">${n}</button></th>`).join('');
  const L = COLS.map(c => esc(c[1]));
  $('hwt').tBodies[0].innerHTML = shown.map(r => {
    const h = r.h, rr = h.rent && rentRate(cs, h, r.u);
    const cells = [
      `<b>${geoFlags(r)} ${r.u > 1 ? r.u + '× ' : ''}${esc(h.name)}</b><div class="sub">${esc(h.sub || '')}</div>${r.api ? `<div class="sub">${esc(specTxt(r.api))}</div>` : ''}${endTxt(r)}<button type="button" class="lnk" data-cmp="${esc(h.id)}">${inCompare(h.id) ? '✓ v porovnání' : '+ porovnat'}</button>`,
      r.api ? '–' : gb(h.mem * r.u * 1e9),
      fitBadge(r),
      usable(r) ? `<span class="sp ${speedCls(r.p.tps1)}">${nf(r.p.tps1, r.p.tps1 < 10 ? 1 : 0)}</span>${meter(r.p.tps1)}${rangeSub(r)}` : '–',
      usable(r) ? ttftCell(r, s.users) : '–',
      usable(r) ? `<span title="${r.p.rangeAgg ? 'obvyklé rozmezí ' + rangeTxt(r.p.rangeAgg) : 'neověřeno'}">${nf(r.p.tpsAgg, 0)}</span>` + (s.users > 1 ? `<div class="sub">${perUserTxt(r)} na uživ.</div>` : '') : '–',
      // cluster: show the total and the per-machine breakdown so the multiplication is visible
      r.buy ? kc(r.buy) + (r.u > 1 ? `<div class="sub">${r.u}× ${kc(r.buy / r.u)}</div>` : '') : rr ? kc(rr.v) + rr.unit + (r.u > 1 ? `<div class="sub">${r.u}× ${kc(rr.v / r.u)}${rr.unit}</div>` : '') : '–',
      `<b>${kc(r.month)}</b>${commitTxt(r)}${loadTxt(r)}`,
      r.per1M == null ? '–' : kc(r.per1M)
    ];
    return `<tr data-id="${esc(h.id)}" class="${h.id === selHw ? 'sel' : ''}">${cells.map((c, i) => `<td class="${COLS[i][2]}" data-l="${L[i]}">${c}</td>`).join('')}</tr>`;
  }).join('') || `<tr><td colspan="9">${emptyTxt()}</td></tr>`;
  const capTxt = isFinite(maxBuy()) ? `Vlastní HW dražší než ${kc(maxBuy())} je skrytý (${HW.hw.filter(h => overBuy(cs, h)).length} položek). ` : '';
  const costTxt = calc.capped ? `Kvůli stropu měsíční ceny nebo ceny za 1M tokenů je skryto ${nf(calc.capped)} položek. ` : '';
  const mine = myHw(), mineTxt = !mine ? '' : !rows.some(r => r.h.id === mine.id) ? `Váš stroj ${mine.name} skrývají cenové stropy. ` : (mine.maxUnits || 1) > unitsOf(mine) ? `U stroje ${mine.name} se počítá nejvýš s počtem ${unitsOf(mine)} ks podle pole Můj hardware. ` : '';
  $('hwFoot').textContent = mineTxt + capTxt + costTxt + `Ceny ${cs.vat ? 's DPH' : 'bez DPH'} v Kč, kurz ${HW.rates.date}: 1 € = ${nf(cs.rate.EUR, 3)} Kč, 1 $ = ${nf(cs.rate.USD, 3)} Kč. Kč / 1M je měsíční náklad vydělený zadaným objemem výstupních tokenů, zahrnuje tedy i prompty. Rychlosti jsou odhad pro generování při kontextu zaplněném z poloviny; rozmezí pod nimi pokrylo 80 % publikovaných měření na podobných strojích, při výběru proto počítejte spíš s jeho dolní hranicí; „1. token“ je čas zpracování promptu o ${nf(s.prompt)} tokenech${s.cached ? ` (${nf(s.cached * 100)} % z cache)` : ''} pro jeden požadavek, „nápor“ platí, když pošlou prompt všichni naráz. „Celkem“ je trvalá propustnost všech uživatelů včetně zpracování jejich promptů při odpovědích o ${nf(s.out)} tokenech.${s.spec ? ' Rychlosti zahrnují obvyklý zisk ze spekulativního dekódování.' : ''}` +
    (!calc.q.vllm && s.users >= 4 ? ' Zvolená kvantizace běží na llama.cpp nebo MLX. Na kartách NVIDIA a AMD Instinct zvládne víc uživatelů lépe vLLM: zvolte FP8, NVFP4 nebo AWQ.' : '');
  renderSw();
}

// Where the selected machine has its limit: memory decides how many users fit at once (cause), the others wait (effect)
function drawLimit(r) {
  const { m, q, s } = calc, box = $('limitBox');
  box.hidden = r.api || !runs(r) || !r.places;
  if (box.hidden) return;
  const at = users => { const x = { ...s, users }; return perf(m, q, x, memory(m, q, x), r.h, r.u); };
  const limit = r.places, p = at(limit), n = p.copies || 1, each = memory(m, q, { ...s, users: Math.ceil(limit / n) }), slot = each.perSeq + each.stateSeq, slots = Math.floor(limit / n);
  const table = p.tableInRam || p.tableOnSsd || 0, W = each.W - table, has = usableBytes(r.h, r.u, s.wired) / n, extra = has - W - slots * slot, reserve = Math.min(extra, each.overhead - 0.06 * table), free = Math.max(0, extra - reserve);
  const people = (k, one, few, many) => `${nf(k)} ${k === 1 ? one : k < 5 ? few : many}`, forUsers = k => people(k, 'uživatele', 'uživatele', 'uživatelů');
  const where = p.copies ? 'Na jednu kartu' : r.u > 1 ? `Do ${r.u} strojů` : 'Do stroje', off = p.fit === 'off';
  const cause = off ? `Váhy se do paměti karty nevejdou celé, zbytek je v pomalejší RAM. Místo pak zbývá na KV cache pro ${forUsers(limit)} naráz.`
    : `${where} (${gb(has)} použitelných) se vejdou váhy modelu a KV cache pro ${forUsers(slots)}, každý zabere ${gb(slot)}.${n > 1 ? ` Na ${n} kartách běží ${n} kopie modelu, naráz tedy obslouží ${forUsers(limit)}.` : ''}${table ? ` Tabulka n-gramů je přitom ${p.tableOnSsd ? 'na SSD' : 'v systémové RAM'}.` : ''}`;
  const wait = s.users - r.p.active;
  const effect = wait > 0 ? `<b>Zadali jste ${nf(s.users)}, ve frontě tedy čeká ${nf(wait)}.</b> Když se zeptají všichni naráz, poslední začne dostávat odpověď asi za ${ttftTxt(r.p.ttftMax)}.`
    : `Zadali jste ${nf(s.users)}, ${limit > s.users ? `zbývá tedy místo ještě pro ${forUsers(limit - s.users)}` : 'stroj je tedy právě na limitu a každý další by čekal'}.`;
  const other = wait > 0 && r.p.tpsWhole ? ` Jeden model rozdělený mezi karty by obsloužil všechny naráz, ale celkem jen rychlostí ${nf(r.p.tpsWhole, 0)} místo ${nf(r.p.tpsAgg, 0)} tok/s.` : r.p.room > limit ? ` Jeden model rozdělený mezi karty by jich pojal až ${nf(r.p.room)}, při plném vytížení je ale celkem pomalejší.` : '';
  const more = off ? '' : ' Limit zvýší kratší kontext, úspornější KV cache nebo kvantizace, případně víc paměti.';
  $('limitTxt').innerHTML = `${cause} ${effect}${other}${more}`;
  const part = (v, color, name) => v > 0 ? `<span style="width:${(v / has * 100).toFixed(2)}%;background:${color}" title="${name} ${gb(v)}"></span>` : '';
  $('limitBar').hidden = $('limitKeys').hidden = off;
  $('limitBar').innerHTML = part(W, 'var(--w)', 'Váhy') + part(reserve, 'var(--ov)', 'Rezerva runtime') + (slots <= 16 ? Array(slots).fill(part(slot, 'var(--kv)', 'KV cache jednoho uživatele')).join('') : part(slots * slot, 'var(--kv)', 'KV cache'));
  $('limitKeys').innerHTML = [['var(--w)', `Váhy ${gb(W)}`], ['var(--ov)', `Rezerva runtime ${gb(reserve)}`], ['var(--kv)', `KV cache ${nf(slots)}× ${gb(slot)}`], ['var(--line)', `Volno ${gb(free)}`]].map(([c, t]) => `<span><i style="background:${c}"></i>${t}</span>`).join('');
  // the same loads in both charts: up to well behind the limit
  const last = Math.max(Math.ceil(limit * 1.6), Math.ceil(s.users * 1.15), limit + 3), step = Math.max(1, Math.ceil(last / 60));
  const xs = [...new Set([1, ...Array.from({ length: Math.floor(last / step) }, (_, i) => (i + 1) * step), limit, limit + 1, s.users, last])].sort((a, b) => a - b), ps = xs.map(at);
  const speed = ps.map(x => x.tpsAgg / x.active), waits = ps.map(x => x.ttftMax);
  $('limitCharts').innerHTML = miniChart('Rychlost pro obsluhovaného uživatele (tok/s)', xs, speed, limit, v => nf(v, v < 10 ? 1 : 0)) + miniChart('Nejdelší čekání na 1. token při náporu (s)', xs, waits, limit, v => nf(v, v < 10 ? 1 : 0));
  const few = [...new Set([1, Math.ceil(limit / 2), limit, limit + 1, s.users, last])].sort((a, b) => a - b);
  $('limitTable').innerHTML = '<thead><tr><th class="r">Uživatelé</th><th class="r">Obsloužených naráz</th><th class="r">tok/s celkem</th><th class="r">tok/s na obsluhovaného</th><th class="r">Nejdelší čekání</th></tr></thead><tbody>' +
    few.map(u => { const x = ps[xs.indexOf(u)] || at(u); return `<tr><td class="r">${nf(u)}</td><td class="r">${nf(x.active)}</td><td class="r">${nf(x.tpsAgg, 0)}</td><td class="r">${nf(x.tpsAgg / x.active, 0)}</td><td class="r">${ttftTxt(x.ttftMax)}</td></tr>`; }).join('') + '</tbody>';
}
// One line by the number of users; the part behind the limit is shaded, the dot is the entered load
function miniChart(title, xs, ys, limit, fmt) {
  const W = 420, H = 210, M = { l: 48, r: 12, t: 22, b: 38 }, last = xs.at(-1), raw = Math.max(...ys) || 1, unit = 10 ** Math.floor(Math.log10(raw)), top = [1, 2, 2.5, 5, 10].find(k => k * unit >= raw) * unit;
  const X = u => M.l + (u - 1) / (last - 1) * (W - M.l - M.r), Y = v => H - M.b - v / top * (H - M.t - M.b), me = xs.indexOf(calc.s.users), edge = X(Math.min(last, limit + 0.5)), w = (W - M.l - M.r) / xs.length;
  return `<figure><figcaption>${title}</figcaption><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${title} podle počtu uživatelů, hodnoty jsou v tabulce pod grafem">
    <rect x="${edge}" y="${M.t}" width="${W - M.r - edge}" height="${H - M.t - M.b}" class="queue"/>
    ${[0, 0.5, 1].map(k => `<line x1="${M.l}" x2="${W - M.r}" y1="${Y(k * top)}" y2="${Y(k * top)}" class="grid"/><text x="${M.l - 6}" y="${Y(k * top) + 4}" text-anchor="end">${k ? fmt(k * top) : 0}</text>`).join('')}
    <line x1="${edge}" x2="${edge}" y1="${M.t}" y2="${H - M.b}" class="now"/><text x="${edge + (edge > W * 0.7 ? -5 : 5)}" y="${M.t - 8}" text-anchor="${edge > W * 0.7 ? 'end' : 'start'}">limit ${nf(limit)}, dál fronta</text>
    <path d="${ys.map((v, i) => `${i ? 'L' : 'M'}${X(xs[i]).toFixed(1)} ${Y(v).toFixed(1)}`).join('')}" class="line"/>
    <circle cx="${X(xs[me])}" cy="${Y(ys[me])}" r="5" class="me"/>
    <text x="${M.l}" y="${H - M.b + 16}">1</text><text x="${W - M.r}" y="${H - M.b + 16}" text-anchor="end">${nf(last)}</text><text x="${(W + M.l) / 2}" y="${H - 6}" text-anchor="middle">souběžní uživatelé (bod = vaše zátěž, ${nf(calc.s.users)})</text>
    ${xs.map((u, i) => `<rect x="${X(u) - w / 2}" y="${M.t}" width="${w}" height="${H - M.t - M.b}" fill="transparent"><title>${nf(u)} uživ.: ${fmt(ys[i])}</title></rect>`).join('')}</svg></figure>`;
}

// Software
const repoOf = tag => { const v = model.entry.r?.[tag]?.repo; return typeof v === 'string' && HF_ID.test(v) ? v : null; };
function renderSw() {
  const r = selectedRow();
  if (!r) { $('limitBox').hidden = true; $('req').innerHTML = ''; $('cmds').innerHTML = ''; return; }
  const { m, q, s, mem } = calc, h = r.h, id = MODEL_ID.test(model.entry.id) ? model.entry.id : '<model>', name = id.split('/').pop(); // goes into shell commands
  const req = [], cmds = [];
  drawLimit(r);
  const slots = r.p.copies ? Math.ceil(r.p.active / r.p.copies) : r.p.active || s.users; // users one server instance handles at once
  const gb10 = r.u > 1 && h.unified && h.vendor === 'nvidia' && q.vllm; // linked GB10 machines split every layer
  const created = model.entry.meta?.created ? new Date(model.entry.meta.created + 'T12:00:00') : null;
  const fresh = created && (Date.now() - created) / 864e5 < 120;
  $('swTitle').textContent = 'Software pro ' + (r.u > 1 ? r.u + '× ' : '') + h.name;
  const powerTxt = !h.watt ? '' : ` Příkon ${h.wattEst ? 'odhadem ' : ''}${nf(h.idle)} W v klidu, ${nf(h.watt)} W při generování a ${nf(h.wattIn)} W při čtení promptu${r.u > 1 ? ' (jeden stroj)' : ''}, elektřina ${kc(r.power)} měsíčně.`;
  const it = r.api || h, priceTxt = ` Cena k ${csDate(it.asOf || HW.read)}, ${it.auto ? 'obnovuje se každý týden' : 'automaticky se neobnovuje'}.`;
  $('swLead').textContent = (r.api ? 'Hostované API nepotřebuje vlastní hardware, stačí HTTP klient kompatibilní s OpenAI nebo Anthropic API.' : `Model ${id}, ${q.name}, kontext ${nf(mem.ctx)} tokenů, ${s.users} souběžných uživatelů. Výběr stroje změníte kliknutím do tabulky.`) + priceTxt + powerTxt;
  const gg = repoOf('gguf') || `<GGUF repo pro ${name}>`, ggufQ = model.entry.r?.gguf?.tags?.[q.gguf || 'Q4_K_M'] || q.gguf || 'Q4_K_M', ctx = mem.ctx;
  const kvArg = s.kvBytes === 1 ? ' --cache-type-k q8_0 --cache-type-v q8_0' : s.kvBytes < 1 ? ' --cache-type-k q4_0 --cache-type-v q4_0' : '';
  const nCpuMoe = r.p.fit === 'off' && m.E ? Math.min(m.L, Math.ceil(r.p.off * m.moeL * 1.1)) : 0;
  const ngl = r.p.fit === 'off' && !m.E ? Math.max(0, Math.floor(m.L * (1 - r.p.off) * 0.95)) : 99;
  const gpu0 = !h.rocm ? 'CUDA0' : hwClass(h) === 'radeon' ? 'Vulkan0' : 'ROCm0'; // the first card as llama.cpp calls it (llama-server --list-devices)
  const llama = (bin = 'llama-server') => `${bin} -hf ${gg}:${ggufQ} \\\n  -c ${ctx * slots} -np ${slots} -ngl ${ngl} -fa on${nCpuMoe ? ' --n-cpu-moe ' + nCpuMoe : ''}${kvArg}${r.p.copies ? ' --device ' + gpu0 : ''} --jinja --port 8080`;
  const ollama = ['Ollama', `ollama run hf.co/${gg}:${ggufQ}`];
  const disk = `Disk: NVMe, min. ${gb((h.kind === 'apple' || h.vendor === 'amd' ? 0 : m.fileSize || 0) + mem.W * 1.2)} volného místa.`;
  for (const n of h.swNotes || []) req.push(esc(n));

  if (r.api) {
    const a = r.api;
    req.push(...(a.notes || []).map(esc));
    req.push(`Parametry nasazení: ${esc(specTxt(a))}${a.spec ? ` (<a href="${esc(a.spec.src)}">zdroj</a>${a.spec.also ? `, doplněno z <a href="${esc(a.spec.also)}">OpenRouteru</a>` : ''})` : ''}.${a.spec?.quant ? '' : ' Kvantizaci poskytovatel nezveřejňuje, kvalita se proto může lišit od původních vah.'}`);
    if (a.end) req.push(`Konec modelu poskytovatel oznamuje: ${esc(a.end.txt)} (<a href="${esc(a.end.src)}">zdroj</a>, stav k ${esc(csDate(a.end.read))}). Mějte vyzkoušený náhradní model.`);
    if (a.endpoint) cmds.push(['curl', `curl ${a.endpoint}/chat/completions \\\n  -H "Authorization: Bearer $API_TOKEN" \\\n  -H "Content-Type: application/json" \\\n  -d '{"model": "…", "messages": [{"role": "user", "content": "Ahoj"}]}'`]);
    if (a.endpoint) cmds.push(['Python (OpenAI SDK)', `from openai import OpenAI\nclient = OpenAI(base_url="${a.endpoint}", api_key="…")\nr = client.chat.completions.create(model="…", messages=[{"role": "user", "content": "Ahoj"}])`]);
  } else if (h.kind === 'apple') {
    // MLX has 4bit and 8bit builds; the other GGUF sizes run on llama.cpp only, so the command matches the computed memory
    const bits = q.id === 'q8' ? 8 : q.id === 'q4' ? 4 : 0, full = q.id === 'bf16' || q.id === 'native', mlx = bits ? repoOf('mlx' + bits) : full ? id : null;
    req.push(`macOS 26 (Tahoe) nebo novější, čip ${esc(h.chip || 'Apple Silicon')}.`);
    req.push(`Runtime: <b>MLX</b> (<code>mlx-lm</code>${m.vision ? ', pro obraz <code>mlx-vlm</code>' : ''}) je na Macu nejrychlejší. Alternativy jsou <b>llama.cpp</b>, <b>LM Studio</b> a <b>Ollama</b> s GGUF.`);
    req.push(`Formát: ${bits ? `MLX ${bits}bit (mlx-community) nebo ` : full ? 'původní váhy v MLX nebo ' : ''}GGUF ${ggufQ}${bits || full ? '' : ' v llama.cpp (MLX tuto velikost nemá)'}. FP8, NVFP4 a AWQ na Macu nefungují.`);
    if (taken(r) > usableBytes(h, r.u)) req.push(`Model potřebuje víc než výchozích ${nf(macShare(h.mem) * 100)} % paměti: <code>sudo sysctl iogpu.wired_limit_mb=${Math.round(h.mem * 0.9 * 1024)}</code> (platí do restartu). Skutečnou paměť to nepřidá, nechte proto dost místa systému. Na jednom Macu M5 Ultra s 256 GB po zvýšení limitu rychlost spadla ze 70–98 na 6–10 tok/s (<a href="https://github.com/jundot/omlx/issues/5996">měření</a>), po změně ji tedy ověřte.`);
    if (r.u > 1 && macTensor(m, q, h, r.u)) {
      req.push(`Cluster ${r.u} Maců: propojte každý s každým kabelem Thunderbolt 5 (${nf(r.u * (r.u - 1) / 2)}×, dva kabely na dvojici spojení zrychlí). Všechny potřebují stejný macOS, 26.2 nebo novější, a zapnuté RDMA: jednou na každém příkaz <code>rdma_ctl enable</code> v režimu obnovy.`);
      req.push(`MLX pak rozdělí každou vrstvu mezi všechny stroje (<code>mlx.launch --backend jaccl --env MLX_METAL_FAST_SYNCH=1</code>). Odhad vychází z měření na M5 Ultra od <a href="https://machinelearning.apple.com/research/mlx-distributed-inference">Applu</a> a <a href="https://heretik.io/best-local-llm-512gb-m5-ultra-part-1/">Heretiku</a>, pro jiné čipy měření nemáme. Ověřte, že <code>mlx-lm</code> umí rozdělit právě tento model.`);
    } else if (r.u > 1) {
      const why = !hasRdma(h) ? 'Tento Mac má jen Thunderbolt 4, který přímý přístup do paměti ostatních strojů (RDMA) neumí' : !inMlx(q) ? 'Tato velikost existuje jen jako GGUF pro llama.cpp' : `Attention tohoto modelu nejde rozdělit na ${nf(r.u)} stejné díly`;
      req.push(`Cluster ${r.u} Maců: ${why}. Stroje si proto vrstvy předávají postupně (llama.cpp RPC nebo <code>mlx.launch</code>): paměť se sečte, rychlost ale neporoste.${r.u === 3 && macTensor(m, q, h, 4) ? ' Se čtyřmi by rozdělit šel a běžel by rychleji.' : ''}`);
    }
    req.push(disk);
    if (r.p.tableOnSsd) req.push(`Tabulka n-gramových embeddingů (${gb(r.p.tableOnSsd)}) zůstane na SSD, do paměti by se model jinak nevešel. ${inMlx(q) ? 'V oMLX zapněte v nastavení modelu <b>SSD N-gram Offload</b>.' : 'V oMLX to umí volba SSD N-gram Offload, tato velikost ale existuje jen jako GGUF. Ověřte proto, že tabulku nechá na disku i váš engine.'} Odhad počítá se zpomalením o 5 %, měření ukazují 1 až 8 %. Varování oMLX před 2,5násobným zpomalením pochází ze starší verze a od té doby se čtení z disku zrychlilo. ${tight(r) ? '' : ' Pokud model odmítne načíst, povolte mu víc paměti v nastavení Memory Guard.'}`);
    if (m.topk && !m.mla && calc.s.ctx >= 32768) req.push('Model má řídkou attention, takže u dlouhého kontextu hodně záleží na enginu. MLX ji využije a bývá rychlejší než odhad: Qwen4 35B na Macu M5 Pro generoval při 128 tisících tokenů 53 tok/s, odhad vycházel na 35 (<a href="https://huggingface.co/datasets/pratikgx/qwen4-35b-a3b-round2-m5-pro-mac-mini-bench">měření</a>). Naopak llama.cpp s délkou kontextu zpomaluje víc, než odhad čeká.');
    if (tight(r)) req.push('<b>Paměť je na doraz:</b> model s kontextem zabere přes 90 % paměti, kterou macOS dává grafice. Rychlost pak může několikanásobně klesnout. Na Macu M2 Max s 32 GB se Qwen4 35B v oMLX propadl z 69 na 12 tok/s, jakmile měl prompt přes tisíc tokenů (<a href="https://github.com/jundot/omlx/issues/5996">měření</a>). Pomůže nižší kvantizace (třeba Q3), kratší kontext, zavřít ostatní aplikace, nebo Mac s větší pamětí.' + (m.E ? ' Část MoE modelu umí za běhu číst z SSD engine <a href="https://oxil.dev/hyprex">OXIL</a>, je ale nový a pomalejší než model celý v paměti.' : '') + ' Zvýšení limitu paměti pro grafiku proti zpomalení nepomůže.');
    req.push('<b>oMLX</b> je server postavený na MLX: obsluhuje víc uživatelů naráz, cache promptů odkládá na SSD a umí MTP i DFlash2. Stejný model v něm bývá znatelně rychlejší než v llama.cpp.');
    cmds.push(['oMLX (OpenAI API na portu 8000)', `brew install --cask omlx\nomlx serve --model-dir ~/models   # model ${mlx ? mlx : 've formátu MLX'} stáhnete v aplikaci`]);
    if (mlx || bits) cmds.push(mlx ? ['MLX server (OpenAI API na portu 8080)', `pip install -U mlx-lm${m.vision ? ' mlx-vlm' : ''}\nmlx_lm.server --model ${mlx} --port 8080`]
      : ['MLX server · MLX verze nenalezena, převod', `pip install -U mlx-lm\nmlx_lm.convert --hf-path ${id} -q --q-bits ${bits} --mlx-path ./${name}-mlx\nmlx_lm.server --model ./${name}-mlx --port 8080`]);
    cmds.push(['llama.cpp', `brew install llama.cpp\n${llama()}`], ollama);
  } else if (h.kind === 'tpu') {
    req.push('Google Cloud TPU VM nebo GKE s TPU node poolem, image <code>vllm/vllm-tpu</code> (případně SGLang/JAX).');
    req.push('Váhy BF16 nebo FP8 (TPU7x). GGUF, AWQ a NVFP4 na TPU nefungují.');
    if (fresh) req.push(`Model je nový (${esc(csDate(model.entry.meta.created))}), ověřte podporu architektury <code>${esc(m.type)}</code> ve vLLM TPU.`);
    cmds.push(['vLLM na TPU', `docker run --privileged --net host --shm-size=16G vllm/vllm-tpu:latest \\\n  vllm serve ${id} --tensor-parallel-size ${h.n * r.u} --max-model-len ${ctx} --max-num-seqs ${slots}`]);
  } else if (h.kind === 'npu') {
    req.push('AWS Neuron SDK (Inferentia2) a vLLM s backendem Neuron (Deep Learning AMI / kontejner Neuron DLC). Model se předem kompiluje pro Neuron, podporované jsou hlavně rozšířené architektury.');
    req.push('Váhy BF16. GGUF, AWQ, FP8 a NVFP4 na Inferentii nefungují.');
    if (fresh) req.push(`Model je nový (${esc(csDate(model.entry.meta.created))}), ověřte podporu architektury <code>${esc(m.type)}</code> v Neuron SDK.`);
    cmds.push(['vLLM na Inferentii (Neuron)', `vllm serve ${id} --device neuron --tensor-parallel-size ${h.n * 2} --max-model-len ${ctx} --max-num-seqs ${slots}`]);
  } else if (h.vendor === 'amd' && !h.rocm) {
    req.push(`Runtime: <b>llama.cpp</b> s backendem Vulkan (nejspolehlivější) nebo ROCm, případně <b>LM Studio</b> / <b>Ollama</b>. Formát GGUF ${ggufQ}. vLLM a FP8/NVFP4 tu nemají smysl.`);
    if (r.u > 1) req.push('Dva stroje: llama.cpp RPC (<code>rpc-server</code>) přes 5–10 GbE / USB4, rychlost klesne.');
    req.push(disk);
    cmds.push(['llama.cpp (Vulkan)', `cmake -B build -DGGML_VULKAN=ON && cmake --build build -j\n${llama('./build/bin/llama-server')}`], ollama);
  } else {
    req.push(h.rocm ? 'Linux (Ubuntu 22.04/24.04), AMD ROCm ' + (hwClass(h) === 'radeon' ? '≥ 7' : '≥ 6.4 (MI300X/MI325X) nebo ≥ 7 (MI350X)') + ', Docker s přístupem k /dev/kfd a /dev/dri.'
      : `Linux (Ubuntu 22.04/24.04), NVIDIA driver ${h.blackwell || h.fp4 ? '≥ 570 a CUDA ≥ 12.8 (Blackwell)' : '≥ 550 a CUDA ≥ 12.4'}, Docker s NVIDIA Container Toolkit.`);
    if (r.p.fit === 'off' && m.E) req.push('Odhad platí pro llama.cpp, které část vah počítá v pomalé RAM. Specializované enginy, například <a href="https://github.com/Niko1221/Strata">Strata</a>, drží na kartě nejčastěji používané experty a jejich autoři hlásí několikanásobně vyšší rychlost. Příklad: NemoChonk Nano 95B na kartě s 8 GB a 32 GB RAM píše podle autora <a href="https://github.com/Makdok/antchonk">antchonku</a> 78 až 142 tok/s, v llama.cpp 31 až 39. Nezávisle ověřené to zatím nemáme, proto s tím odhad nepočítá.');
    if (r.p.tableInRam) req.push(`Tabulka n-gramových embeddingů (${gb(r.p.tableInRam)}${r.p.copies ? ' pro každou kopii' : ''}) zůstane v systémové RAM, na kartě by se model jinak nevešel. Rychlost to neovlivní, runtime to ale musí podporovat (vLLM a llama.cpp ano).`);
    if (r.p.fit === 'off') {
      req.push(m.E ? `Model se nevejde do VRAM: použijte <b>llama.cpp</b> a odložte ${nf(r.p.off * 100, 0)} % vah (MoE expertů) do systémové RAM přes <code>--n-cpu-moe ${nCpuMoe}</code>. Rychlost pak určuje propustnost RAM.` : `Model se nevejde do VRAM: <b>llama.cpp</b> s částečným offloadem vrstev (<code>-ngl ${nf(ngl)}</code> z ${nf(m.L)}). U dense modelu je to výrazně pomalé.`);
      req.push(`Systémová RAM: min. ${gb(mem.W * r.p.off + 16e9)}.`);
    } else {
      req.push('Runtime: <b>vLLM</b> nebo <b>SGLang</b> (produkce, víc uživatelů), <b>llama.cpp</b> (jednoduchý provoz s GGUF).');
      req.push('Formát: ' + (q.id === 'fp8' ? (h.fp8 ? 'FP8 je nativně podporováno.' : 'FP8 tato GPU nativně neumí, vLLM použije weight-only Marlin (pomalejší).')
        : q.id === 'nvfp4' ? 'NVFP4 je nativně podporováno (Blackwell).'
        : q.id === 'awq' ? 'AWQ/GPTQ INT4 funguje na Ampere a novějších.' : q.gguf ? `GGUF ${ggufQ} je pro llama.cpp. Pro vLLM/SGLang zvolte FP8${h.fp4 ? ', AWQ nebo NVFP4' : ' nebo AWQ'}.` : 'BF16 bez kvantizace.'));
      if (!h.unified) req.push(`Systémová RAM: doporučeno ≥ ${gb(Math.max(32e9, mem.W / r.u))} na stroj (načítání vah).`);
    }
    if (m.mla) req.push('MLA attention: vLLM/SGLang používají FlashMLA (Hopper/Blackwell), na starších GPU pomalejší Triton backend.');
    if (m.lin) req.push(`Hybridní lineární attention vyžaduje aktuální vLLM/SGLang. V llama.cpp ověřte podporu typu <code>${esc(m.type)}</code>.`);
    if (m.vision) req.push('Model zpracuje i obrázky: v llama.cpp je potřeba soubor <code>mmproj</code>, ve vLLM <code>--limit-mm-per-prompt</code>.');
    if (gb10) req.push(`${r.u} stroje spojené přes ConnectX-7, vLLM s Ray rozdělí každou vrstvu mezi všechny (<code>--tensor-parallel-size ${r.u}</code>). S llama.cpp se sečte jen paměť, rychlost neporoste.`);
    else if (r.u > 1) req.push(`Víc strojů (${r.u}): síť 200–400 Gb/s s RDMA (InfiniBand/RoCE, na GCP GPUDirect), vLLM s Ray nebo SGLang multi-node.`);
    else if (r.p.copies) req.push(`Model se vejde na jednu kartu: spusťte na každé z ${h.n} GPU samostatnou kopii (<code>${r.p.engine !== 'vllm' ? '--device ' + gpu0 : h.rocm ? '-e HIP_VISIBLE_DEVICES=0' : '--gpus device=0'}</code>, pro další kartu 1 místo 0 atd., a jiný port) a před ně dejte load balancer (nginx, LiteLLM). Víc uživatelů tak obslouží rychleji než model rozdělený mezi karty.${r.p.fit === 'queue' ? ' Balancer musí umět požadavky nad limit podržet ve frontě.' : ''}`);
    else if (h.n > 1) req.push(r.p.engine === 'vllm' ? `Tensor parallel přes ${h.n} GPU (<code>--tensor-parallel-size ${h.n}</code>).${h.link === 'pcie' ? ' Karty jsou propojené jen přes PCIe, zrychlení při více uživatelích je proto malé.' : ''}` : `llama.cpp rozdělí vrstvy mezi ${h.n} GPU: sečte se paměť, rychlost zůstane na úrovni jedné karty.`);
    req.push(disk);
    if (q.vllm && r.p.fit !== 'off') {
      const repo = q.repo ? (repoOf(q.repo) || (q.id === 'fp8' ? id : `<${q.repo.toUpperCase()} repo pro ${name}>`)) : id;
      const qArg = q.id === 'fp8' && !repoOf('fp8') ? ' \\\n  --quantization fp8' : '';
      const docker = h.rocm ? `docker run --device /dev/kfd --device /dev/dri${r.p.copies ? ' -e HIP_VISIBLE_DEVICES=0' : ''}` + ' --group-add video --ipc=host -p 8000:8000 \\\n  -v ~/.cache/huggingface:/root/.cache/huggingface \\\n  rocm/vllm:latest vllm serve \\\n' : `docker run --gpus ${r.p.copies ? 'device=0' : 'all'}` + ' --ipc=host -p 8000:8000 \\\n  -v ~/.cache/huggingface:/root/.cache/huggingface \\\n  vllm/vllm-openai:latest \\\n';
      cmds.push([h.rocm ? 'vLLM na ROCm (OpenAI API na portu 8000)' : 'vLLM (OpenAI API na portu 8000)', `${docker}  --model ${repo} \\\n  --tensor-parallel-size ${gb10 ? r.u : r.p.copies ? 1 : h.n} ${r.u > 1 && !gb10 ? `--pipeline-parallel-size ${r.u} ` : ''}--max-model-len ${ctx} --max-num-seqs ${slots} \\\n  --gpu-memory-utilization 0.92${s.kvBytes <= 1 ? ' --kv-cache-dtype fp8' : ''}${qArg}`]);
    }
    cmds.push([q.gguf ? 'llama.cpp' : `llama.cpp (alternativa s GGUF ${ggufQ})`, llama()]);
  }
  if (s.spec && !r.api) req.push(`${s.spec === 'mtp' ? `Spekulativní dekódování MTP: ověřte, že soubory modelu obsahují MTP vrstvy, a zapněte ho (${r.p.engine === 'vllm' ? 'vLLM <code>--speculative-config</code>' : h.kind === 'apple' ? 'v nastavení modelu v oMLX, v llama.cpp <code>--spec-type draft-mtp</code>' : 'llama.cpp <code>--spec-type draft-mtp</code>'}).` : 'Spekulativní dekódování DFlash2: k modelu musí existovat pomocný model DFlash2 (na Hugging Face hledejte název modelu a „DFlash2“) a runtime ho musí podporovat (SGLang, vLLM, na Macu oMLX). Zisk závisí na textu a enginu, proto ho změřte na svých datech.' + (m.E ? '' : ' Muse Glimmer 1.5 se na Macu M5 Pro v llama.cpp u krátkého promptu zrychlil jen 1,3× a od 4 tisíc tokenů dokonce zpomalil (<a href="https://huggingface.co/datasets/pratikgx/muse-glimmer-15-30b-m5-pro-mac-mini-bench">měření</a>, výplňový text).') + (m.E ? ' U MoE modelů vychází zhruba od 3 uživatelů naráz stejně nebo o něco lépe MTP.' : '')}${r.p.fit === 'off' ? ' Při offloadu do RAM se zisk nepočítá.' : ''}`);
  if (s.cached && !r.api && h.kind !== 'tpu') req.push('Cache promptu: šetří jen tehdy, když se nový text přidává na konec a historie všech souběžných konverzací se vejde do paměti. Jinak se prompt počítá celý znovu.' +
    (r.p.engine === 'vllm' ? (m.lin ? ' U hybridního modelu přidejte ve vLLM <code>--prefix-match-unit 64 --enable-mamba-shared-prefix-checkpoint</code>.' : '') : h.kind === 'apple' ? '' : ' V llama.cpp pro delší konverzace zvyšte <code>--cache-ram</code> (výchozí strop je 8 GiB).'));
  const note = model.entry.meta?.note;
  if (note?.text && !r.api) req.push(`${esc(note.text)}${httpsUrl(note.url) ? ` <a href="${esc(note.url)}">Návod</a>` : ''}`);
  if (!r.api) {
    if (fresh && h.kind !== 'tpu') req.push(`Model je nový (${esc(csDate(model.entry.meta.created))}): potřeba nejnovější verze runtime (vLLM nightly / poslední llama.cpp)${m.tv ? ', transformers ≥ ' + esc(m.tv) : ''}.`);
    else if (m.tv) req.push(`Python 3.10–3.12, transformers ≥ ${esc(m.tv)} (podle config.json).`);
    if (h.kind !== 'tpu') {
      const list = Object.keys(model.entry.r || {}).map(repoOf).filter(Boolean).map(v => `<a href="https://huggingface.co/${esc(v)}">${esc(v)}</a>`).join(', ');
      req.push(list ? `Kvantizované verze na HF (stav ${esc(csDate(HW.built))}): ${list}.` : `Kvantizované verze hledejte na <a href="https://huggingface.co/models?search=${encodeURIComponent(name)}">HF</a> (GGUF, MLX, FP8, AWQ).`);
    }
  }
  $('req').innerHTML = req.map(x => `<li>${x}</li>`).join('');
  $('cmds').innerHTML = '<h3>Příkazy</h3>' + cmds.map((c, i) => `<div class="cmd"><div class="h"><b>${esc(c[0])}</b><button type="button" class="ghost" data-copy="${i}">Kopírovat</button></div><pre><code>${esc(c[1])}</code></pre></div>`).join('');
  $('cmds').onclick = async ev => {
    const b = ev.target.closest('[data-copy]'); if (!b) return;
    try { await navigator.clipboard.writeText(cmds[+b.dataset.copy][1]); b.textContent = 'Zkopírováno'; } catch { b.textContent = 'Kopírování nedostupné'; }
    setTimeout(() => b.textContent = 'Kopírovat', 1800);
  };
}

const selectHw = id => { selHw = id; store.set('selHw', id); draw(); };
$('hwt').addEventListener('click', e => {
  const c = e.target.closest('[data-cmp]'); if (c) return toggleCompare(c.dataset.cmp);
  const b = e.target.closest('[data-base]'); if (b) return pickModel(CAT.find(x => x.id === b.dataset.base));
  const tr = e.target.closest('tr[data-id]'); if (tr) selectHw(tr.dataset.id);
});
$('recs').addEventListener('click', e => { const d = e.target.closest('[data-id]'); if (d) { selectHw(d.dataset.id); $('software').scrollIntoView(); } });
$('recs').addEventListener('keydown', e => { if (e.key === 'Enter') { const d = e.target.closest('[data-id]'); if (d) selectHw(d.dataset.id); } });
// Group filter: groups combine (empty set = everything); "all" clears the selection
const KNOWN_GROUPS = new Set(GROUPS.map(([k]) => k).filter(k => k !== 'all'));
function setGroups(list) {
  groups = new Set((Array.isArray(list) ? list : []).filter(g => KNOWN_GROUPS.has(g)));
  [...$('tabs').children].forEach(x => x.setAttribute('aria-pressed', x.dataset.g === 'all' ? !groups.size : groups.has(x.dataset.g)));
}
$('tabs').addEventListener('click', e => {
  const b = e.target.closest('[data-g]'); if (!b) return;
  const g = b.dataset.g, next = new Set(groups);
  if (g === 'all') next.clear(); else if (next.has(g)) next.delete(g); else next.add(g);
  setGroups([...next]); store.set('groups', [...groups]); draw();
});
for (const f of FIELDS) $(f).addEventListener('input', () => {
  if (!model) return;
  if (f === 'geo') { compute(); return draw(); } // recommendations respect the region
  if (DRAW_ONLY.has(f)) return draw();
  compute(); if (SCEN_FIELDS.has(f)) drawModel(); draw();
  if (myHw() && (SCEN_FIELDS.has(f) || f === 'tpsMin')) renderModels();
});
midEl.addEventListener('input', e => { if (!e.isTrusted && model && midEl.value !== model.entry.id) { const x = CAT.find(c => c.id === midEl.value); if (x) pickModel(x); } });

function sources() {
  const auto = (g, list = HW.hw.filter(x => x.group === g)) => `${csDate(list.filter(x => x.auto).map(x => x.asOf).sort().pop() || HW.read)}, automaticky každý týden`;
  const autoApi = p => auto('', HW.api.filter(a => a.provider === p)), L = [
    [`Modely: Hugging Face API a config.json (staženo ${csDate(HW.built)})`, 'https://huggingface.co/models'],
    [`Apple Mac mini, Mac Studio, MacBook Pro: ceny s DPH z apple.com/cz (${auto('apple')})`, 'https://www.apple.com/cz/shop/buy-mac'],
    ['Propustnost pamětí Apple: technické specifikace apple.com/cz', 'https://www.apple.com/cz/mac-studio/specs/'],
    [`Hetzner GPU servery GEX, ceny bez DPH (${auto('hetzner')})`, 'https://www.hetzner.com/dedicated-rootserver/matrix-gpu/'],
    [`Hetzner Inference API, ceny za 1M tokenů bez DPH (${autoApi('Hetzner Inference API')})`, 'https://www.hetzner.com/ai/inference-api/'],
    [`Google Cloud GPU VM, on-demand USD/h (${auto('gcp')}): H200 a B200 v us-central1 ze stránky Googlu`, 'https://cloud.google.com/products/compute/pricing/accelerator-optimized'],
    ['Google Cloud GPU VM v europe-west4: ceník projektu google-cloud-pricing-cost-calculator (Nils Knieling, Apache 2.0)', 'https://github.com/Cyclenerd/google-cloud-pricing-cost-calculator'],
    [`Google Cloud TPU, USD za čip-hodinu (${auto('gcp')})`, 'https://cloud.google.com/tpu/pricing'],
    ['Google AI Hypercomputer, návody pro inference na GKE', 'https://docs.cloud.google.com/ai-hypercomputer/docs/tutorials'],
    [`AWS EC2 on-demand USD/h (eu-central-1, H200/B200/B300 us-east-1), ${auto('aws')}`, 'https://aws.amazon.com/ec2/pricing/on-demand/'],
    [`Amazon Bedrock, USD za 1M tokenů (Standard on-demand; ${autoApi('Amazon Bedrock')}, jen GLM 5.3 a 5.4 ručně)`, 'https://aws.amazon.com/bedrock/pricing/'],
    [`Microsoft Azure VM pay-as-you-go USD/h (Germany West Central, ND H100 v5 West Europe; Azure Retail Prices API), ${auto('azure')}`, 'https://azure.microsoft.com/en-us/pricing/details/virtual-machines/linux/'],
    [`Microsoft Foundry Models, USD za 1M tokenů (Global Standard; Retail Prices API; ${autoApi('Microsoft Foundry')})`, 'https://azure.microsoft.com/en-us/pricing/details/ai-foundry-models/'],
    [`DigitalOcean GPU Droplets USD/h (bez DPH, převážně USA; H100 i AMS3), ${auto('do')}`, 'https://www.digitalocean.com/pricing/gpu-droplets'],
    [`DigitalOcean Serverless Inference, USD za 1M tokenů (${autoApi('DigitalOcean Serverless Inference')})`, 'https://docs.digitalocean.com/products/gradient-ai-platform/details/pricing/'],
    [`OVHcloud Public Cloud GPU a dedikované servery, EUR bez DPH (veřejné katalogové API), ${auto('ovh')}`, 'https://www.ovhcloud.com/en/public-cloud/prices/'],
    [`OVHcloud AI Endpoints, EUR za 1M tokenů (${autoApi('OVHcloud AI Endpoints')})`, 'https://www.ovhcloud.com/en/public-cloud/ai-endpoints/catalog/'],
    ...['Google Vertex AI', 'Mistral AI Studio', 'IONOS AI Model Hub', 'STACKIT AI Model Serving', 'DeepInfra', 'Fireworks AI', 'Groq', 'Cerebras', 'OpenRouter'].map(p => [`${p}, ceny za 1M tokenů (${autoApi(p)})`, p === 'OpenRouter' ? 'https://openrouter.ai/models' : HW.api.find(a => a.provider === p)?.src || '#metodika']),
    [`Ceny cloudů se závazkem na 1 a 3 roky: AWS Savings Plans bez platby předem, rezervace Azure, committed use discounts Google Cloud, OVHcloud a DigitalOcean (jen 1 rok); přepočteno na měsíc (${auto('aws')})`, 'https://aws.amazon.com/savingsplans/compute-pricing/'],
    ['Specifikace NVIDIA (datasheety, whitepaper Blackwell) a Google TPU', 'https://www.nvidia.com/en-us/data-center/h100/'],
    ['InferenceX, SemiAnalysis: měření rychlosti na serverových GPU (Apache 2.0, délky přepočtené na skutečné)', 'https://inferencex.semianalysis.com/'],
    ['Ostatní měření rychlosti: autoři a licence, každá série má v tabulce ověření odkaz na zdroj', 'https://github.com/romansklenar/ai-calculator/blob/main/docs/data-licenses.md'],
    ['Pratik Gandhi: měření na Macích M5 Pro a M5 Max (CC-BY 4.0)', 'https://huggingface.co/pratikgx'],
    ['Terminal-Bench-Local Core-19, Donato Capitella: kvalita kvantizovaných modelů (Apache 2.0)', TEST_URL],
    ['Spekulativní dekódování: 274 publikovaných dvojic měření s MTP nebo DFlash2 a bez nich, doplněné o testy BottleCap AI (Apache 2.0)', 'https://huggingface.co/bottlecapai/ThinkingCap-Qwen4-35B-A3B-NVFP4'],
    ['Epoch AI: Epoch Capabilities Index (CC-BY 4.0)', 'https://epoch.ai/benchmarks'],
    ['LMArena: leaderboard dataset (CC-BY 4.0)', 'https://huggingface.co/datasets/lmarena-ai/leaderboard-dataset'],
    [`Kurzy ČNB ${HW.rates.date}`, HW.rates.src || 'https://www.cnb.cz']
  ];
  $('srcs').innerHTML = L.map(([t, u]) => `<li><a href="${esc(u)}">${esc(t)}</a></li>`).join('') +
    '<li>Propustnost a výpočetní výkon: NVIDIA a Google z datasheetů (FP16 tensor, dense). U RTX PRO 4500, H100 NVL, B300, GB200, AMD Instinct, RTX 4000 Ada, A10 a Inferentia2 jde o obecně známé hodnoty, neověřené. RTX PRO 5000/4000 a DGX Spark mají BF16 odvozené z udaných FP4 TOPS. Apple výkon nepublikuje: použité hodnoty vycházejí z nezávislých měření (M5 ≈ 14, M5 Max ≈ 64 TFLOPS) a jsou přepočtené na počet GPU jader. Výpočetní výkon ovlivňuje hlavně čas do prvního tokenu a rychlost při dlouhém kontextu nebo mnoha uživatelích.</li>' +
    `<li>Ceny PC s NVIDIA/AMD: kompletní sestavy z agregátoru Zboží.cz a HelloComp.cz, počítače s NVIDIA GB10 ze Senetic.cz, Zboží.cz a gpuwerk.com (nejnižší nabídky k ${csDate(HW.read)}; stroje ze Senetic.cz a HelloComp.cz se obnovují každý týden, ostatní se udržují ručně), kde hotová sestava v ČR není, tak karta + sečtená cena dílů hostitelského PC s 64 GB DDR5. Ceny výrazně kolísají kvůli nedostatku pamětí (128 GB DDR5 ≈ 64 000 Kč). Spotřeba pod zátěží je odhad.</li>` +
    '<li>Aktivní parametry MoE: z názvu modelu (…-A3B), jinak z configu (vše kromě neaktivních expertů, MTP vrstev a vstupních embeddingů). U modelů s n-gramovými embeddingy (Qwen3.8-Flash-Next, DeepSeek V4.x) a u GLM-4.5-Air a MiniMax-M3 z model cards.</li>';
}

// ---- Remember inputs across page reloads ----
// Saves every field with an id except search and pasted configs; tolerant to changes (unknown ids are ignored).
const NO_PERSIST = new Set(['q', 'mid', 'pcfg', 'papi', 'shareLink']);
const persistable = () => [...document.querySelectorAll('input[id], select[id]')].filter(e => !NO_PERSIST.has(e.id) && !/hidden|file|password/.test(e.type));
let restoring = false;
const readInput = e => e.type === 'checkbox' ? e.checked : e.id === 'ctx' ? String(wantCtx) : e.id in manualVol ? manualVol[e.id] : e.value;
function saveInputs() { if (!restoring) store.set('inputs', Object.fromEntries(persistable().map(e => [e.id, readInput(e)]))); }
function restoreInputs(saved) {
  if (!saved || typeof saved !== 'object') return;
  restoring = true;
  for (const id of ['ctx', 'fhwn']) for (const o of $(id).options) o.disabled = false; // limited to the previous model and machine; render() limits them again
  for (const e of persistable()) {
    if (!(e.id in saved)) continue;
    const v = saved[e.id];
    if (e.type === 'checkbox') e.checked = !!v;
    else if (typeof v === 'string' && (e.tagName !== 'SELECT' || [...e.options].some(o => o.value === v && !o.disabled))) e.value = v;
  }
  wantCtx = +$('ctx').value;
  for (const id in manualVol) if (typeof saved[id] === 'string') manualVol[id] = saved[id];
  // settings from the time before requests per day: a volume entered by hand stays in force
  if (!('reqs' in saved) && Object.keys(manualVol).some(id => id in saved && saved[id] !== DEFAULTS[id])) $('reqs').value = '';
  restoring = false;
}
addEventListener('input', e => {
  if (e.target?.id === 'ctx') wantCtx = +e.target.value;
  if (e.target?.id in manualVol) manualVol[e.target.id] = e.target.value;
  if (e.target?.id && !NO_PERSIST.has(e.target.id)) saveInputs();
}, true);

// Fallback in the artifact db: private document data/users/<id>/prefs (only when localStorage is unavailable, typically on claude.ai)
let prefsTimer = 0, prefsLoaded = false;
function prefsDirty() { clearTimeout(prefsTimer); prefsTimer = setTimeout(savePrefs, 1500); }
async function prefsDoc() {
  const [db, user] = await Promise.all([useCap('db'), useCap('user')]);
  const id = await user?.id?.().catch?.(() => null);
  return db && id ? db.doc(`data/users/${id}/prefs`) : null;
}
async function readPrefs() { // merges the stored record under the settings made meanwhile; throws when the db does not answer
  const doc = await prefsDoc(), s = doc && await withTimeout(doc.get(), 10000);
  if (!s) throw new Error('db unavailable');
  if (s.exists) Object.assign(MEM, { ...JSON.parse(s.data().v || '{}'), ...MEM });
  prefsLoaded = true;
  return !!s.exists;
}
// never saves over a record that could not be read
async function savePrefs() { try { if (!prefsLoaded) await readPrefs(); await (await prefsDoc()).set({ v: JSON.stringify(MEM), at: new Date().toISOString() }); } catch { } }
async function loadPrefs() { if (LS_OK) return false; try { return await readPrefs(); } catch { return false; } }

// Markdown export of the page: all rows, not only the visible ones
addEventListener('claude:export', e => e.detail?.setRows?.('#hwt', rows.map(r => ({ Hardware: (r.u > 1 ? r.u + '× ' : '') + r.h.name, Popis: r.h.sub || '', Region: geoOf(r).map(g => (GEO[g] || GEO['?'])[1]).join(', '), 'Vejde se': r.api ? 'API' : fitTxt(r), 'tok/s 1 uživ.': r.api ? '' : nf(r.p.tps1, 1), 'Kč/měsíc': nf(r.month, 0), 'Kč/1M tok.': r.per1M == null ? '' : nf(r.per1M, 2), Zdroj: r.h.src || '' }))));

// ---- Web price refresh (Claude with web search) and shared price overrides in the db ----
let BASE = null, OVR = null, pending = null;
const withTimeout = (p, ms) => Promise.race([p, new Promise(r => setTimeout(() => r(null), ms))]);
const useCap = name => withTimeout(Promise.resolve(window.claude?.use?.(name)).catch(() => null), 10000);
// Which price of an item is refreshed: data field, currency, VAT and what to search for
const PRICE = {
  buy: { get: x => x.buy, set: (x, v) => x.buy = v },
  month: { get: x => x.rent?.month, set: (x, v) => x.rent.month = v },
  hour: { get: x => x.rent?.hour, set: (x, v) => x.rent.hour = v }
};
const fieldOf = x => x.buy ? 'buy' : x.rent?.month ? 'month' : 'hour';
const ASK = {
  buy: x => 'retail price in the Czech Republic in CZK incl. VAT' + (x.group === 'own' ? ' of the GPU card or complete system named (cheapest common offer, e.g. zbozi.cz, alza.cz)' : ' on apple.com/cz'),
  month: x => `monthly price in ${x.rent.cur} excl. VAT on ${x.group === 'ovh' ? 'ovhcloud.com' : 'hetzner.com'}`,
  hour: x => `on-demand (pay-as-you-go) Linux price of the whole instance/VM in ${x.rent.cur} per hour, excl. VAT, on ${({ gcp: 'Google Cloud', aws: 'AWS EC2', azure: 'Microsoft Azure', do: 'DigitalOcean', ovh: 'OVHcloud Public Cloud' })[x.group] || 'the provider'}, region as given (GPU + vCPU + RAM)`
};
function refItems(g) {
  // OpenRouter rows are left out: they are generated weekly and share one name across models, so a price could reach a wrong model
  if (g === 'api') return HW.api.filter(a => a.provider !== 'OpenRouter').map(a => ({ id: 'api:' + a.provider + ':' + a.name, label: `${a.provider}: ${a.name}`, field: 'api', cur: a.cur, cur0: { pin: a.pin, pout: a.pout }, src: a.src, ask: `price per 1M input tokens and per 1M output tokens, ${a.cur} excl. VAT, ${a.name}` }));
  return HW.hw.filter(x => x.group === g).map(x => { const f = fieldOf(x); return { id: x.id, label: `${x.name} (${x.sub})`, field: f, cur: f === 'buy' ? 'CZK' : x.rent.cur, cur0: PRICE[f].get(x), src: x.src, ask: ASK[f](x) }; });
}
const curSym = c => ({ CZK: 'Kč', EUR: '€', USD: '$' }[c] || c);
const fmtCur0 = (it, v = it.cur0) => it.field === 'api' ? `${nf(v.pin, 3)} / ${nf(v.pout, 3)} ${curSym(it.cur)}` : `${nf(v, it.field === 'hour' ? 2 : 0)} ${curSym(it.cur)}`;

// shared data is untrusted: a price must be a number within a sane ratio of the default price
const sane = (v, base) => v > 0 && base > 0 && v / base <= 2.5 && v / base >= 0.4;
function applyOverrides(o) {
  BASE ??= structuredClone({ hw: HW.hw, api: HW.api, rates: HW.rates });
  ({ hw: HW.hw, api: HW.api } = structuredClone({ hw: BASE.hw, api: BASE.api })); HW.rates = { ...BASE.rates };
  OVR = o && typeof o === 'object' ? o : null;
  const items = OVR?.items && typeof OVR.items === 'object' ? OVR.items : {};
  for (const [id, v] of Object.entries(items)) {
    if (!v || typeof v !== 'object') continue;
    if (id.startsWith('api:')) { const a = HW.api.find(x => 'api:' + x.provider + ':' + x.name === id); if (a && a.asOf && !(String(v.date) >= a.asOf)) continue; // the weekly refresh has a newer price
      if (a && sane(+v.pin, a.pin) && sane(+v.pout, a.pout)) { if (a.pcache != null) a.pcache *= v.pin / a.pin; a.pin = +v.pin; a.pout = +v.pout; a.asOf = String(v.date); a.auto = false; } continue; }
    const x = HW.hw.find(h => h.id === id), p = Object.hasOwn(PRICE, v.field) ? PRICE[v.field] : null;
    if (x && x.asOf && !(String(v.date) >= x.asOf)) continue; // the weekly refresh has a newer price
    if (x && p && sane(+v.value, p.get(x))) { for (const c of ['c1', 'c3']) if (x.rent?.[c]) x.rent[c] *= v.value / p.get(x); /* only the regular price was looked up: the discount stays */ p.set(x, +v.value); x.asOf = String(v.date); x.auto = false; }
  }
  const isoOf = d => String(d || '').split('.').map(x => x.trim().padStart(2, '0')).reverse().join('-'); // '3.12.2026' -> '2026-12-03'
  const freshRates = isoOf(OVR?.rates?.date) >= isoOf(BASE.rates.date); // otherwise the weekly refresh has newer rates
  for (const c of CURS) {
    const v = freshRates ? +OVR.rates[c] : 0;
    if (v > 0 && Math.abs(v / BASE.rates[c] - 1) < 0.25) HW.rates[c] = v;
    $(c.toLowerCase()).placeholder = nf(HW.rates[c], 3);
  }
  if (freshRates) HW.rates.date = String(OVR.rates.date).slice(0, 20);
  const n = Object.keys(items).length;
  $('refReset').hidden = !n && !OVR?.rates;
  $('refStatus').textContent = OVR?.updated ? `Ceny ${n ? `(${n} položek) ` : ''}aktualizovány z webu ${csDate(String(OVR.updated))}${OVR.shared ? ', uloženo pro všechny' : ', uloženo jen v tomto prohlížeči'}.` : '';
}
async function loadOverrides() {
  const db = await useCap('db'), own = store.get('ovr');
  let shared = null;
  if (db) { try { const s = await withTimeout(db.doc('prices/current').get(), 10000); if (s?.exists) shared = { ...s.data(), shared: true }; } catch { } }
  return shared && !(String(own?.updated || '') > String(shared.updated || '')) ? shared : own; // the newer of the two
}
// Only the owner and editors may write the shared db (db rules); others save to their browser only.
async function saveOverrides(o) {
  o.updated = new Date().toISOString();
  const db = await useCap('db');
  let shared = false;
  if (db) { try { await db.doc('prices/current').set({ items: o.items || {}, rates: o.rates || null, updated: o.updated }); shared = true; } catch { } }
  if (!shared) store.set('ovr', o);
  applyOverrides({ ...o, shared }); render();
}

async function refresh() {
  const g = $('refGroup').value, st = $('refStatus');
  const sample = await useCap('sample');
  if (!sample) { st.textContent = 'Vyhledávání cen není v tomto zobrazení dostupné (vyžaduje otevření stránky přihlášeným uživatelem v Claude).'; return; }
  let lim = null; try { lim = await sample.limits?.(); } catch { }
  if (lim && !lim.webSearch) { st.textContent = 'Vyhledávání na webu není pro váš účet dostupné.'; return; }
  $('refresh').disabled = true;
  try {
    if (g === 'rates') {
      st.textContent = 'Hledám aktuální kurzy ČNB…';
      const r = await sample.json(`Find today's official Czech National Bank (ČNB) exchange rates: CZK per 1 EUR, per 1 USD and per 1 GBP. Return only JSON: {"date":"DD.MM.YYYY","EUR":number,"USD":number,"GBP":number,"source_url":"https://..."}`, { webSearch: true });
      if (!CURS.every(c => +r?.[c] > 0 && Math.abs(+r[c] / HW.rates[c] - 1) < 0.15)) { st.textContent = 'Kurzy se nepodařilo spolehlivě zjistit, nic jsem nezměnil.'; return; }
      pending = { g, rates: { ...Object.fromEntries(CURS.map(c => [c, +r[c]])), date: String(r.date || '').slice(0, 20) } };
      showPanel(CURS.map(c => ({ label: `Kurz ${c} (Kč)`, now: nf(HW.rates[c], 3), next: nf(pending.rates[c], 3), src: httpsUrl(r.source_url), ok: true })));
      return;
    }
    const items = refItems(g), found = [];
    for (let i = 0; i < items.length; i += 12) {
      const chunk = items.slice(i, i + 12);
      st.textContent = `Hledám ceny ${i + 1}–${i + chunk.length} z ${items.length}… (může trvat minutu)`;
      const r = await sample.json(`You are updating a hardware price list. For each item below, search the web for its CURRENT price (${new Date().toLocaleDateString('cs-CZ')}). Use only prices you actually found on a page; skip items you cannot verify. Return only JSON: {"items":[{"id":"<id from list>","price":number,"pin":number,"pout":number,"currency":"CZK|EUR|USD","source_url":"https://..."}]} (use pin/pout only for API token prices, otherwise price).\nItems:\n` + chunk.map(it => `- id=${it.id}; ${it.label}; wanted: ${it.ask}; current value in list: ${fmtCur0(it)}; reference page: ${it.src || '-'}`).join('\n'), { webSearch: true });
      for (const x of (Array.isArray(r?.items) ? r.items : [])) {
        const it = chunk.find(c => c.id === x?.id);
        if (!it || found.some(f => f.it.id === it.id) || (x.currency && x.currency !== it.cur)) continue;
        const v = it.field === 'api' ? { pin: +x.pin, pout: +x.pout } : +x.price;
        const ok = it.field === 'api' ? v.pin > 0 && v.pout > 0 : v > 0;
        if (!ok) continue;
        const sus = it.field === 'api' ? !sane(v.pin, it.cur0.pin) || !sane(v.pout, it.cur0.pout) : !sane(v, it.cur0);
        const same = it.field === 'api' ? v.pin === it.cur0.pin && v.pout === it.cur0.pout : v === it.cur0;
        found.push({ it, v, src: httpsUrl(x.source_url), sus, same });
      }
    }
    if (!found.length) { st.textContent = 'Žádnou cenu se nepodařilo ověřit, nic jsem nezměnil.'; return; }
    pending = { g, found };
    showPanel(found.map(f => ({ label: f.it.label, now: fmtCur0(f.it), next: fmtCur0(f.it, f.v), src: f.src, ok: !f.sus && !f.same, sus: f.sus })));
    st.textContent = `Nalezeno ${found.length} z ${items.length} cen. Zkontrolujte je a potvrďte.`;
  } catch (e) {
    st.textContent = e?.code === 'rate_limited' ? 'Překročen limit dotazů, zkuste to později.' : e?.code === 'not_granted' ? 'Bez povolení nelze ceny vyhledat.' : 'Vyhledání se nezdařilo: ' + (e?.message || e);
  } finally { $('refresh').disabled = false; }
}
function showPanel(list) {
  const p = $('refPanel'); p.hidden = false;
  p.innerHTML = `<h3>Navržené změny</h3><p class="small">Ceny našel Claude vyhledáváním na webu. Ověřte je podle odkazů. Nepravděpodobné změny (víc než 2,5× nebo méně než 0,4×) nejsou předvybrané a ani po potvrzení se nepoužijí.</p>
  <div class="scroll"><table class="stack"><thead><tr><th>Použít</th><th>Položka</th><th class="r">Nyní</th><th class="r">Nově</th><th>Zdroj</th></tr></thead><tbody>${list.map((x, i) => `<tr><td><input type="checkbox" class="rk" data-i="${i}" aria-label="Použít ${esc(x.label)}" ${x.ok ? 'checked' : ''}></td><td>${esc(x.label)}${x.sus ? ' <span class="b off">ověřte</span>' : ''}</td><td class="r">${esc(x.now)}</td><td class="r"><b>${esc(x.next)}</b></td><td>${srcLink(x.src)}</td></tr>`).join('')}</tbody></table></div>
  <div class="acts"><button type="button" id="refApply">Použít vybrané</button><button type="button" class="ghost" id="refCancel">Zrušit</button></div>`;
}
$('refPanel').addEventListener('click', async e => {
  if (e.target.id === 'refCancel') { $('refPanel').hidden = true; pending = null; return; }
  if (e.target.id !== 'refApply' || !pending) return;
  const pick = new Set([...$('refPanel').querySelectorAll('.rk:checked')].map(c => +c.dataset.i));
  const o = { items: { ...(OVR?.items || {}) }, rates: OVR?.rates || null }, date = new Date().toISOString().slice(0, 10);
  if (pending.g === 'rates') { if (pick.size) o.rates = { ...(o.rates || {}), date: pending.rates.date }; CURS.forEach((c, i) => { if (pick.has(i)) o.rates[c] = pending.rates[c]; }); }
  else pending.found.forEach((f, i) => { if (pick.has(i)) o.items[f.it.id] = f.it.field === 'api' ? { pin: f.v.pin, pout: f.v.pout, src: f.src, date } : { field: f.it.field, value: f.v, src: f.src, date }; });
  $('refPanel').hidden = true; pending = null;
  await saveOverrides(o);
});
$('refresh').addEventListener('click', refresh);
$('updBox').hidden = !window.claude?.use; // web search is available only inside claude.ai; the public site refreshes prices weekly
$('refReset').addEventListener('click', async () => { await saveOverrides({ items: {}, rates: null }); $('refStatus').textContent = 'Obnoveny výchozí ceny.'; });

function renderBench(B) {
  const S = B?.summary, R = B?.rows;
  if (!S || !Array.isArray(R) || !R.length) return;
  const C = S.classes, pct = v => v == null ? '–' : nf(v) + ' %';
  const cls = [['apple', 'Macy'], ['gpu', 'GPU NVIDIA s llama.cpp'], ['radeon', 'Radeon s llama.cpp'], ['vllm', 'GPU s vLLM'], ['unified', 'NVIDIA GB10'], ['unifiedAmd', 'Strix Halo']];
  $('benchNote').textContent = `Odhad je kalibrovaný na ${nf(S.points)} publikovaných měřeních (${nf(S.models)} modelů, ${nf(S.hardware)} typů hardwaru, 1 až 1024 uživatelů). Typická (mediánová) odchylka u modelů, které kalibrace neviděla, je ${pct(S.genMedian)} u generování a ${pct(S.promptMedian)} u zpracování promptu. Průměr je kvůli několika extrémům vyšší: ` +
    cls.filter(([k]) => C[k]).map(([k, n]) => `${n} ${pct(C[k].genHeldOut)}`).join(', ') + ` u generování, ${pct(S.prompt)} u promptu. U úplně nových modelů, neobvyklého nastavení nebo upraveného softwaru bývá odchylka větší, při nezávislé zkoušce to bylo 22 až 42 %. ` +
    'TPU a Inferentia ověřené nejsou vůbec, slabší podklady mají Strix Halo a AMD Instinct MI300X / MI325X. Před nákupem si nechte rezervu a najděte skutečné měření pro stejný model a stroj.';
  $('benchLead').textContent = `Každý řádek je jedna publikovaná série měření. Odchylka je průměr přes všechny její body, předpovězené kalibrací, která daný model neviděla. Vzorek ukazuje první a poslední bod série: uživatelé, naměřeno a odhad (součet za všechny uživatele).`;
  const name = id => HW.hw.find(h => h.id === id)?.name || id, rng = ([a, b], f = nf) => a === b ? f(a) : `${f(a)}–${f(b)}`;
  const k = v => v < 1024 ? nf(v) : nf(v / 1024, v < 10240 ? 1 : 0) + 'k', pt = ([u, , t, p]) => t == null ? 'jen prompt' : `${nf(u)}×: ${nf(t, 0)} / ${nf(p, 0)}`;
  $('bench').tBodies[0].innerHTML = R.map(b => `<tr><td>${b.n > 1 && !/^\d+× /.test(name(b.hw)) ? b.n + '× ' : ''}${esc(name(b.hw))}</td><td>${esc(b.model)} · ${esc(b.q)}<div class="sub">${esc(b.engine)}${b.date ? ' · ' + esc(csDate(b.date)) : ''}${b.heldOut ? '' : ' · použito i ke kalibraci'}</div></td><td class="r">${rng(b.users)}</td><td class="r">${rng(b.ctx, k)}</td><td class="r">${nf(b.points)}</td><td class="r">${pt(b.first)}${b.points > 1 ? '<br>' + pt(b.last) : ''}</td><td class="r">${pct(b.gen)}</td><td class="r">${pct(b.prompt)}</td><td>${srcLink(b.src)}</td></tr>`).join('');
}

// ---- Model selection by requirements ----
// Table data is computed once per entry: memory for Q4, Q8 and BF16 at 8k context, 1 user
const MSCEN = { ctx: 8192, users: 1, kvBytes: 2, prompt: 1000, wired: false, fill: 0.5 };
const minfo = e => e._mi ??= (() => {
  const m = modelFromEntry(e), need = id => memory(m, QUANTS.find(x => x.id === id), MSCEN).need;
  return { m, need: need('q4'), need8: need('q8'), need16: need('bf16'), lic: String(e.meta?.license || '').toLowerCase() };
})();
const OPEN_LIC = /^(apache-2\.0|mit|bsd|openrail)/;
// Best variant of every model on the visitor's machine for the load entered below; null = does not run
const onMyHw = (e, h) => { const { m } = minfo(e), r = bestQuant(m, scen(), h, tpsMin(), unitsOf(h)); return r && { ...r, total: m.total }; };
let mine = new Map(); // model id -> result, refilled by renderModels
let msortK = store.get('msortK') || 'eci', msortDir = store.get('msortDir') || -1;
const benchDefs = () => Array.isArray(HW.bench) ? HW.bench : [];
const bval = (e, k) => { const v = e.b?.[k]; return typeof v === 'number' && isFinite(v) ? v : null; };
// Terminal tasks solved by the model as people run it, i.e. quantized (scripts/fetch_quality.py). Runs are grouped by the size of most weights.
const QBITS = { bf16: 16, q8: 8, fp8: 8, q6: 6, q5: 5, q4: 4, awq: 4, nvfp4: 4, q3: 3, q2: 2 };
const testsOf = id => {
  const runs = HW.quality?.[id];
  return !Array.isArray(runs) ? [] : [...new Set(runs.map(r => r.bits))].map(bits => {
    const g = runs.filter(r => r.bits === bits), p = g.map(r => r.pass);
    return { bits, n: g.length, total: g[0].total, lo: Math.min(...p), hi: Math.max(...p), avg: p.reduce((a, b) => a + b, 0) / p.length, runs: g };
  });
};
const testNear = (id, bits) => testsOf(id).sort((a, b) => Math.abs(a.bits - bits) - Math.abs(b.bits - bits) || b.bits - a.bits)[0];
// size of most weights in the quantization chosen for the visitor's machine; 4 bits without a machine
const myBits = e => { const r = mine.get(e.id); return !r ? 4 : QBITS[r.q.id] ?? r.mem.W * 8 / r.total; };
const testOf = r => r.api ? null : testsOf(r.e.id).find(t => t.bits === QBITS[r.q.id]); // the comparison shows only the chosen size
const testTxt = t => `${t.lo === t.hi ? '' : nf(t.lo) + '–'}${nf(t.hi)} z ${nf(t.total)}`;
const testSub = t => `${nf(t.bits)} ${t.bits < 5 ? 'bity' : 'bitů'}, ${nf(t.n)} ${t.n === 1 ? 'běh' : t.n < 5 ? 'běhy' : 'běhů'}`;
const testRuns = t => t.runs.map(r => `${r.quant} (${r.engine}): ${r.pass1} na první pokus, ${r.pass} celkem`).join('; ');
const testCell = t => t ? `<span title="${esc(testRuns(t))}">${testTxt(t)}<div class="sub">${testSub(t)}</div></span>` : '–';
const TEST_URL = 'https://kyuz0.github.io/terminal-bench-mini/';
function mcols() {
  const own = f => e => { const r = mine.get(e.id); return r ? f(r) : -Infinity; };
  return [
    ['name', 'Model', '', e => e.id.toLowerCase()],
    ...(myHw() ? [ // right after the name, so that they are visible without scrolling
      ['hq', 'Nejlepší kvantizace', '', own(r => r.mem.W / r.total)],
      ['hmem', 'Paměť', 'r', own(r => r.mem.need)],
      ['htps', 'tok/s · 1 uživ.', 'r', own(r => r.p.tps1)],
      ['httft', '1. token', 'r', own(r => r.p.ttft)]
    ] : []),
    ['pop', 'Popularita', 'r', e => e.meta?.pop || 999 - Math.log10((e.meta?.likes || 0) + 1)],
    ...benchDefs().map(b => [b.key, b.name, 'r', e => bval(e, b.key) ?? -Infinity]),
    ['test', 'Test kvantizace', 'r', e => testNear(e.id, myBits(e))?.avg ?? -Infinity],
    ['params', 'Parametry', 'r', e => minfo(e).m.total],
    ['ctx', 'Kontext', 'r', e => minfo(e).m.maxCtx],
    ['caps', 'Umí', '', e => (minfo(e).m.vision ? 4 : 0) + (e.meta?.tools ? 2 : 0) + (e.meta?.thinking ? 1 : 0)],
    ...(myHw() ? [] : [
      ['need', 'Paměť (Q4)', 'r', e => minfo(e).need],
      ['need8', 'Paměť (Q8)', 'r', e => minfo(e).need8],
      ['need16', 'Paměť (BF16)', 'r', e => minfo(e).need16]
    ]),
    ['created', 'Vydáno', 'r', e => e.meta?.created || '']
  ];
}
function modelRows() {
  const q = $('fq').value.trim().toLowerCase(), ctx = +$('fctx').value, mem = +$('fmem').value, size = $('fsize').value;
  return CAT.filter(e => !e.custom).filter(e => {
    const { m, need, lic } = minfo(e), p = m.total / 1e9;
    return matchesText(e, q) && m.maxCtx >= ctx && (!mem || need <= mem * 1e9)
      && (!size || (size === 's' ? p < 15 : size === 'm' ? p >= 15 && p < 80 : size === 'l' ? p >= 80 && p < 400 : p >= 400))
      && (!$('fvis').checked || m.vision) && (!$('ftools').checked || e.meta?.tools) && (!$('fthink').checked || e.meta?.thinking)
      && (!$('fmoe').checked || m.E > 0) && (!$('flic').checked || OPEN_LIC.test(lic));
  });
}
// ECI tooltip: model name in Epoch, 90% confidence interval and whether it is a different checkpoint
const eciNote = n => n?.eciName ? `${n.eciName}${n.eciApprox ? ' (jiný checkpoint)' : ''}${n.eciLo ? `, 90% interval ${nf(n.eciLo, 1)}–${nf(n.eciHi, 1)}` : ''}` : '';
const ownFit = r => (r.p.fit === 'ok' ? (r.u > 1 ? `<span class="b cl">cluster ${r.u}×</span>` : '<span class="b ok">vejde se</span>') : r.p.fit === 'queue' ? `<span class="b off">naráz ${nf(r.p.active)} z ${nf(scen().users)}</span>` : `<span class="b off">offload ${nf(r.p.off * 100, 0)} %</span>`) + guessSub(r);
function renderModels() {
  const h = myHw(), all = modelRows();
  const max = h?.maxUnits || 1;
  $('fhwnBox').hidden = max < 2;
  for (const o of $('fhwn').options) o.disabled = +o.value > max; // Strix Halo: at most two
  if (+$('fhwn').value > max && max > 1) $('fhwn').value = String(max);
  $('ffastBox').hidden = $('fhwInfo').hidden = !h;
  mine = new Map(h ? all.map(e => [e.id, onMyHw(e, h)]).filter(([, r]) => r) : []);
  const found = !h ? all : all.filter(e => mine.has(e.id) && (!$('ffast').checked || mine.get(e.id).p.tps1 >= tpsMin()));
  if (h) {
    const s = scen();
    $('fhwInfo').innerHTML = `Na <b>${unitsOf(h) > 1 ? `až ${unitsOf(h)}× ` : ''}${esc(h.name)}</b> poběží <b>${nf(mine.size)}</b> z ${nf(all.length)} modelů odpovídajících filtrům. Počítá se se <a href="#zatez">zátěží zadanou níže</a>: kontext ${nf(s.ctx / 1024)}k, ${nf(s.users)} naráz, prompt ${nf(s.prompt)} tokenů, požadavek ${nf(tpsMin())} tok/s. Vybírá se nejpřesnější kvantizace, která požadavek splní; když ho nesplní žádná, tak nejrychlejší z těch s aspoň 4 bity.${max < 2 ? ' Počet strojů tu nejde zvolit: tento stroj kalkulačka s dalšími nespojuje, takže větší model by na víc kusech nespustil. Další kus by jen obsloužil další uživatele.' : ''}`;
  }
  const cols = mcols(), col = cols.find(c => c[0] === msortK) || cols.find(c => c[0] === 'eci') || cols[1];
  const dir = col[0] === msortK ? msortDir : -1; // the chosen column may be missing in this mode: best models first
  const list = found.map(e => [col[3](e), e]).sort(([x, a], [y, b]) => (x < y ? -1 : x > y ? 1 : 0) * dir || a.id.localeCompare(b.id)).map(([, e]) => e);
  $('mt').tHead.rows[0].innerHTML = cols.map(([k, n, cl]) => `<th class="${cl}" aria-sort="${k === col[0] ? (dir > 0 ? 'ascending' : 'descending') : 'none'}"><button type="button" class="th" data-k="${k}">${esc(n)}</button></th>`).join('');
  const L = cols.map(c => esc(c[1])), defs = benchDefs();
  $('mt').tBodies[0].innerHTML = list.map(e => {
    const { m, need, need8, need16 } = minfo(e);
    const caps = [m.vision && 'obraz', m.audio && 'zvuk', e.meta?.tools && 'nástroje', e.meta?.thinking && 'reasoning', m.E && 'MoE'].filter(Boolean);
    const cells = [
      `<b>${esc(e.id)}</b><div class="sub">${/chonk/i.test(e.id) && alt(e) ? esc(alt(e)) + ' · ' : ''}${esc(e.meta?.license || 'licence neuvedena')}</div>`,
      ...(h ? (r => [
        `<b>${esc(r.q.id === 'native' ? 'Nativní (' + String(m.dtype).replace(/^bfloat16$/, 'BF16') + ')' : r.q.name)}</b>${r.q.id === 'native' || m.qs[r.q.id] ? '' : '<div class="sub">velikost odhadnuta</div>'}<div>${ownFit(r)}</div>`,
        gb(r.mem.need) + `<div class="sub">z ${gb(usableBytes(h, r.u, $('wired').checked))}</div>`,
        `<span class="sp ${speedCls(r.p.tps1)}">${nf(r.p.tps1, r.p.tps1 < 10 ? 1 : 0)}</span>${meter(r.p.tps1)}${rangeSub(r)}`,
        ttftCell(r, 1)
      ])(mine.get(e.id)) : []),
      e.meta?.pop ? `#${nf(e.meta.pop)}` : `♥ ${nf(e.meta?.likes || 0)}`,
      ...defs.map(b => { const v = bval(e, b.key), note = b.key === 'eci' ? eciNote(e.bn) : ''; return v == null ? '–' : `<span class="bs"${note ? ` title="${esc(note)}"` : ''}>${nf(v, b.dec ?? 1)}${b.unit ? `<small> ${esc(b.unit)}</small>` : ''}${b.key === 'eci' && e.bn?.eciApprox ? '<small> ≈</small>' : ''}</span>`; }),
      testCell(testNear(e.id, myBits(e))),
      `${bn(m.total)}${m.E ? `<div class="sub">aktivní ${bn(m.active)}</div>` : ''}`,
      tokTxt(m.maxCtx),
      `<span class="cap2">${caps.map(c => `<span class="tag">${c}</span>`).join('') || '<span class="sub">text</span>'}</span>`,
      ...(h ? [] : [gb(need), gb(need8), gb(need16)]),
      esc(csDate(e.meta?.created))
    ];
    return `<tr data-id="${esc(e.id)}" class="${model?.entry.id === e.id ? 'sel' : ''}">${cells.map((c, i) => `<td class="${cols[i][2]}" data-l="${L[i]}">${c}</td>`).join('')}</tr>`;
  }).join('') || `<tr><td colspan="${cols.length}">Žádný model nesplňuje filtry.</td></tr>`;
  const out = Array.isArray(HW.rejected) ? HW.rejected : [];
  $('mtFoot').textContent = `${list.length} z ${CAT.filter(e => !e.custom).length} modelů. ${out.length ? `Vynecháno kvůli chybným údajům na Hugging Face: ${out.map(r => r.id).join(', ')}. ` : ''}${h ? 'Paměť platí pro uvedenou kvantizaci a zátěž zadanou níže, filtr paměti pro Q4 a kontext 8k.' : 'Paměť je odhad pro kvantizace Q4, Q8 a BF16/FP16 a kontext 8k pro 1 uživatele.'} ` +
    defs.map(b => b.desc).join(' ') + ' Tyto benchmarky platí pro plnou přesnost modelu, kvantizace je mírně snižuje. Test kvantizace ukazuje model tak, jak běží doma: kolik z 19 programátorských a správcovských úloh v terminálu vyřešil nejvýš na dva pokusy (Terminal-Bench-Local, Donato Capitella). Jsou to jednotlivé běhy, rozdíl jedné až dvou úloh může být náhoda, a test neměří češtinu ani práci s dokumenty. „≈“ = hodnota jiného checkpointu téhož modelu, „–“ = model v žebříčku není. Schopnosti „nástroje“ a „reasoning“ jsou odvozené z chat šablony modelu.';
}
$('mt').tHead.addEventListener('click', e => {
  const b = e.target.closest('[data-k]'); if (!b) return;
  const k = b.dataset.k, numeric = !['name', 'pop'].includes(k);
  msortDir = k === msortK ? -msortDir : (numeric && !/^need|^hmem|^httft/.test(k) ? -1 : 1); msortK = k;
  store.set('msortK', msortK); store.set('msortDir', msortDir); renderModels();
});
$('mt').tBodies[0].addEventListener('click', e => {
  const tr = e.target.closest('tr[data-id]'); if (!tr) return;
  const x = CAT.find(c => c.id === tr.dataset.id); if (!x) return;
  const own = mine.get(x.id);
  if (own) { $('quant').value = own.q.id; saveInputs(); }
  pickModel(x);
  if (own && rows.some(r => r.h.id === own.h.id)) selectHw(own.h.id);
  $('vysledek').scrollIntoView();
});
for (const id of ['fq', 'fctx', 'fmem', 'fsize', 'fvis', 'ftools', 'fthink', 'fmoe', 'flic', 'ffast']) $(id).addEventListener('input', renderModels);
for (const id of ['fhw', 'fhwn']) $(id).addEventListener('input', render);
function fillMyHw() {
  $('fhw').innerHTML = '<option value="">nezadáno</option>' + GROUPS.filter(([g]) => g !== 'all' && g !== 'api').map(([g, n]) => `<optgroup label="${esc(n)}">${HW.hw.filter(h => h.group === g).map(h => `<option value="${esc(h.id)}">${esc(h.name)}${h.sub ? ' · ' + esc(h.sub.slice(0, 70)) : ''}</option>`).join('')}</optgroup>`).join('');
}

// ---- Comparison of up to 4 combinations (model + quantization + machine) under the same load and prices ----
let cmp = [], cmpLoads = 0; // [{ model, quant, hw }], number of loadCompare() calls
const cmpModels = new WeakMap(); // entry -> normalized model; not a field of the entry, entries of pasted models are stored
const cmpKey = c => [c.model, c.quant, c.hw].join('~');
const current = hw => ({ model: model.entry.id, quant: hw.startsWith('api-') ? 'native' : $('quant').value, hw });
const inCompare = hw => cmp.some(c => cmpKey(c) === cmpKey(current(hw)));
// pasted models are kept with their config, the rest by id
const setCompare = list => { cmp = list.slice(0, MAX_CMP); store.set('cmp', cmp.map(c => { const e = CAT.find(x => x.id === c.model); return e?.custom ? { ...c, entry: e } : c; })); $('cmpMsg').textContent = ''; draw(); };
function toggleCompare(hw) {
  const c = current(hw), rest = cmp.filter(x => cmpKey(x) !== cmpKey(c));
  if (rest.length === cmp.length && cmp.length >= MAX_CMP) { $('cmpBarTxt').textContent = `Porovnat jde nejvýš ${MAX_CMP} kombinace, nejdřív některou odeberte.`; return; }
  setCompare(rest.length < cmp.length ? rest : [...cmp, c]);
}
function cmpRow(c, cs) {
  const e = CAT.find(x => x.id === c.model), q = QUANTS.find(x => x.id === c.quant);
  if (!e || !q) return null;
  if (!cmpModels.has(e)) cmpModels.set(e, modelFromEntry(e));
  const m = cmpModels.get(e);
  if (c.hw.startsWith('api-')) { const a = HW.api.find(a => a.model === e.id && c.hw === 'api-' + a.provider + '-' + a.name); return a ? { c, e, m, q, ...apiRow(a, cs, scen()) } : null; }
  const h = HW.hw.find(h => h.id === c.hw); if (!h) return null;
  const s = kvScen(q, scen()), mem = memory(m, q, s);
  return { c, e, m, q, mem, ...hwRow(h, m, q, s, mem, cs, false) };
}
function drawCompare() {
  const cs = calc.cs, s = scen(), list = cmp.map(c => cmpRow(c, cs)).filter(Boolean), n = list.length;
  $('cmpBar').hidden = !n; $('cmpBarTxt').textContent = `V porovnání: ${n} ze ${MAX_CMP}`;
  $('cmpEmpty').hidden = n > 0; $('cmpClear').hidden = !n; $('cmpt').hidden = !n; $('cmpFoot').hidden = !n;
  if (!n) { $('cmpt').innerHTML = ''; return; }
  $('cmpLoad').textContent = `Společná zátěž: kontext ${nf(s.ctx / 1024)}k, ${nf(s.users)} naráz, prompt ${nf(s.prompt)} a odpověď ${nf(s.out)} tokenů. Změníte ji výše a porovnání se přepočítá.`;
  const run = f => r => usable(r) ? f(r) : null, num = v => v != null && isFinite(v);
  // label, value for picking the best one (1 = higher is better, -1 = lower), cell
  const R = [
    ['Vejde se?', null, 0, fitBadge],
    ['Kvantizace', null, 0, r => r.api ? esc(r.api.spec?.quant || 'neuvedena') : `${esc(r.q.name)}<div class="sub">${nf(r.mem.W * 8 / r.m.total, 1)} bitu na parametr</div>`],
    ['Paměť', null, 0, r => r.api ? '–' : `${gb(r.mem.need)}<div class="sub">z ${gb(usableBytes(r.h, r.u, $('wired').checked))} použitelných${r.p.tableInRam ? `, ${gb(r.p.tableInRam * (r.p.copies || 1))} v RAM` : r.p.tableOnSsd ? `, ${gb(r.p.tableOnSsd)} na SSD` : ''}</div>`],
    ['Rychlost pro 1 uživatele', run(r => r.p.tps1), 1, r => usable(r) ? `${nf(r.p.tps1, r.p.tps1 < 10 ? 1 : 0)} tok/s${meter(r.p.tps1)}${rangeSub(r)}${guessSub(r)}` : '–'],
    ['Propustnost celkem', run(r => r.p.tpsAgg), 1, r => usable(r) ? `${nf(r.p.tpsAgg, 0)} tok/s${s.users > 1 ? `<div class="sub">${perUserTxt(r)} na uživ.</div>` : ''}` : '–'],
    ['Čekání na 1. token', run(r => r.p.ttft), -1, r => usable(r) ? ttftCell(r, s.users) : '–'],
    ['Pořízení / sazba', null, 0, r => r.buy ? kc(r.buy) : r.h.rent ? kc(rentRate(cs, r.h, r.u).v) + rentRate(cs, r.h, r.u).unit : '–'],
    ['Kč / měsíc', r => r.api || runs(r) ? r.month : null, -1, r => kc(r.month) + commitTxt(r)],
    ['Vytížení', run(r => r.load), 0, r => usable(r) ? (enough(r) ? nf(r.load * 100, r.load < 0.1 ? 1 : 0) + ' %' : loadTxt(r)) : '–'],
    ['Kč / 1M tokenů', r => r.api || runs(r) ? r.per1M : null, -1, r => r.per1M == null ? '–' : kc(r.per1M)],
    ...benchDefs().map(b => [b.name, r => bval(r.e, b.key), 1, r => { const v = bval(r.e, b.key); return v == null ? '–' : nf(v, b.dec ?? 1); }]),
    ['Test kvantizace', r => testOf(r)?.avg ?? null, 1, r => testCell(testOf(r))],
    ['Max. kontext', null, 0, r => { const v = r.api?.spec?.ctx ?? r.m.maxCtx; return `${tokTxt(v)}${v < s.ctx * 0.95 ? '<div class="sub">méně než zadaná zátěž</div>' : ''}${r.api && !r.api.spec?.ctx ? '<div class="sub">podle modelu, poskytovatel ho neuvádí</div>' : ''}`; }],
    ...(list.some(r => r.api) ? [['Nejdelší odpověď', null, 0, r => r.api ? (r.api.spec?.out ? tokTxt(r.api.spec.out) : 'neuvedena') : 'jen podle kontextu']] : []),
    ['Licence modelu', null, 0, r => esc(r.e.meta?.license || 'neuvedena')]
  ];
  $('cmpt').style.setProperty('--n', n); // equally wide columns, scrolling sideways when they do not fit
  $('cmpt').innerHTML = `<thead><tr><th scope="col" rowspan="2">Kombinace</th>${list.map(r => `<th scope="col"><b>${esc(r.e.id.split('/').pop())}</b><div class="sub">${geoFlags(r)} ${r.u > 1 ? r.u + '× ' : ''}${esc(r.h.name)}</div></th>`).join('')}</tr><tr>${list.map((r, i) => `<td>${r.api ? '' : `<select data-q="${i}" aria-label="Kvantizace">${QUANTS.map(q => `<option value="${q.id}"${q.id === r.q.id ? ' selected' : ''}>${esc(q.name)}</option>`).join('')}</select>`}<div class="sub">${esc(r.h.sub || '')}</div>${endTxt(r)}<button type="button" class="lnk" data-open="${i}">Zobrazit výpočet</button> <button type="button" class="lnk" data-del="${i}">Odebrat</button></td>`).join('')}</tr></thead><tbody>` +
    R.map(([name, val, dir, cell]) => {
      const v = val ? list.map(val) : [], ok = v.filter(num), best = ok.length > 1 && Math.min(...ok) < Math.max(...ok) ? (dir > 0 ? Math.max(...ok) : Math.min(...ok)) : null;
      return `<tr><th scope="row">${esc(name)}</th>${list.map((r, i) => `<td class="${best != null && v[i] === best ? 'best' : ''}">${cell(r)}</td>`).join('')}</tr>`;
    }).join('') + '</tbody>';
  shownCmp = list.map(r => r.c);
}
let shownCmp = []; // items in the order of the columns (unknown machines are left out)
$('cmpt').addEventListener('input', e => {
  const i = e.target.dataset?.q; if (i == null) return;
  const next = { ...shownCmp[i], quant: e.target.value }, dup = cmp.some(c => cmpKey(c) === cmpKey(next));
  setCompare(dup ? cmp.filter(c => c !== shownCmp[i]) : cmp.map(c => c === shownCmp[i] ? next : c));
  $('cmpt').querySelector(`[data-q="${i}"]`)?.focus(); // the table is drawn again, the keyboard must stay in the list
});
$('cmpt').addEventListener('click', e => {
  const d = e.target.closest('[data-del]'), o = e.target.closest('[data-open]');
  if (d) return setCompare(cmp.filter(c => c !== shownCmp[d.dataset.del]));
  const c = o && shownCmp[o.dataset.open], x = c && CAT.find(y => y.id === c.model);
  if (!x) return;
  if (!c.hw.startsWith('api-')) $('quant').value = c.quant;
  saveInputs(); pickModel(x);
  const found = rows.some(r => r.h.id === c.hw);
  $('cmpMsg').textContent = found ? '' : 'Výpočet pro tento stroj nejde zobrazit, skrývají ho cenové stropy v sekci Hardware a ceny.';
  if (!found) return;
  selectHw(c.hw); $('vysledek').scrollIntoView();
});
$('cmpClear').addEventListener('click', () => setCompare([]));
$('cmpAdd').addEventListener('click', () => { if (selHw && !inCompare(selHw)) toggleCompare(selHw); $('porovnani').scrollIntoView(); });
// Restores a stored or shared list; models outside the catalog are loaded from Hugging Face
async function loadCompare(list) {
  const load = ++cmpLoads, want = (Array.isArray(list) ? list : []).slice(0, MAX_CMP).filter(c => typeof c?.model === 'string' && typeof c.hw === 'string');
  cmp = []; // whatever the visitor adds while models are loading is kept
  const items = await Promise.all(want.map(async ({ model, quant, hw, entry }) => {
    try {
      if (entry?.c) model = addEntry({ ...entry, c: trimConfig(entry.c) }).id; // another config may already use the name
      else if (!CAT.some(x => x.id === model)) addEntry(await withTimeout(fetchHfEntry(model), 10000));
    } catch { }
    return { model, quant, hw };
  }));
  if (load !== cmpLoads) return; // another list was requested meanwhile
  // an item that cannot be shown (unknown model, quantization or machine) would take one of the places invisibly
  const cs = costs(), ok = items.filter(c => cmpRow(c, cs));
  setCompare([...new Map([...ok, ...cmp].map(c => [cmpKey(c), c])).values()]);
  $('cmpMsg').textContent = ok.length < items.length ? `Některé kombinace v porovnání chybí (${items.length - ok.length}): model se nepodařilo načíst nebo stroj už není v nabídce.` : '';
}

// Restores saved fields (new key 'inputs', older 'f' for backward compatibility), group and sorting
function applyStored() {
  const old = store.get('f');
  if (old && typeof old === 'object') restoreInputs(Object.fromEntries(Object.entries(old).filter(([, v]) => v !== '' && v != null).map(([k, v]) => [k, typeof v === 'boolean' ? v : String(v)])));
  restoreInputs(store.get('inputs'));
  const gs = store.get('groups'), g = store.get('group'); // 'group' = older single-choice key
  setGroups(Array.isArray(gs) ? gs : g && g !== 'all' ? [g] : []);
  sortK = store.get('sortK') || sortK; sortDir = store.get('sortDir') || sortDir;
  msortK = store.get('msortK') || msortK; msortDir = store.get('msortDir') || msortDir;
}

// ---- Shareable link (format and validation in share.js) ----
// values of a fresh page from the markup (the current ones may already be restored by the browser)
const DEFAULTS = Object.fromEntries(persistable().map(e => [e.id, e.type === 'checkbox' ? e.defaultChecked : e.tagName === 'SELECT' ? ([...e.options].find(o => o.defaultSelected) || e.options[0]).value : e.defaultValue]));
const PUBLIC_URL = 'https://ai-kalkulacka.romansklenar.cz/';
// links made in the claude.ai artifact (a private sandboxed frame) lead to the public site
const shareBase = () => /(^|\.)romansklenar\.cz$|^localhost$|^127\.0\.0\.1$/.test(location.hostname) ? location.origin + location.pathname : PUBLIC_URL;
$('share').addEventListener('click', async () => {
  const link = $('shareLink'), msg = $('shareMsg'), e = model?.entry;
  if (!e) return;
  try {
    const pasted = e.custom && !e.hf; // models from the catalog and Hugging Face travel by id only
    link.value = await shareUrl(shareBase(), { model: e.id, entry: pasted ? { c: e.c, st: e.st, ov: e.ov } : null, hw: selHw, groups: [...groups], inputs: Object.fromEntries([...FIELDS, ...HW_FIELDS].map(id => [id, readInput($(id))])),
      cmp: cmp.filter(c => { const x = CAT.find(y => y.id === c.model); return !x?.custom || x.hf; }) }, DEFAULTS); // pasted models stay out of a shared comparison
  } catch { msg.textContent = 'Odkaz se nepodařilo vytvořit, prohlížeč nepodporuje kompresi.'; return; }
  link.hidden = false; link.select();
  // the browser may refuse the clipboard or wait for a permission, so never wait for it long
  let copied = await withTimeout((async () => { try { await navigator.clipboard.writeText(link.value); return true; } catch { return false; } })(), 1500);
  if (!copied) { try { copied = document.execCommand('copy'); } catch { } }
  msg.textContent = copied ? 'Odkaz je zkopírovaný ve schránce.' : 'Schránka není dostupná, odkaz zkopírujte ručně:';
});
const MINE = ['inputs', 'model', 'selHw', 'groups', 'cmp']; // the visitor's own settings, kept while a shared link is shown
const snapshot = () => Object.fromEntries(MINE.map(k => [k, store.get(k)]));
// Shows settings from a link. Returns the model entry to select, or null to continue with the stored one.
async function applyShared(sh) {
  if (!store.get('mine')) { saveInputs(); store.set('mine', snapshot()); } // saved first: stored settings may predate requests per day
  const old = !('reqs' in sh.inputs) && ('tin' in sh.inputs || 'tout' in sh.inputs); // a link made before requests per day
  restoreInputs({ ...DEFAULTS, ...sh.inputs, ...(old ? { reqs: '' } : {}) }); saveInputs();
  setGroups(sh.groups || []); store.set('groups', [...groups]);
  let entry = sh.entry ? addEntry(sh.entry) : CAT.find(x => x.id === sh.model) || null, text = 'Zobrazuje se nastavení ze sdíleného odkazu.';
  if (sh.model && !entry) {
    try { entry = await withTimeout(fetchHfEntry(sh.model), 10000); if (entry) entry = addEntry(entry); } catch { }
    if (!entry) text += ` Model ${sh.model} se nepodařilo načíst, zobrazuje se jiný.`;
  }
  $('sharedTxt').textContent = text; $('sharedBar').hidden = false;
  return entry;
}
$('sharedKeep').addEventListener('click', () => { store.set('mine', null); $('sharedBar').hidden = true; });
$('sharedBack').addEventListener('click', () => {
  const own = store.get('mine') || {};
  store.set('mine', null); $('sharedBar').hidden = true;
  restoreInputs({ ...DEFAULTS, ...own.inputs }); saveInputs();
  setGroups(own.groups || []); store.set('groups', [...groups]);
  const m = own.model, entry = m && typeof m === 'object' && m.c ? addEntry({ ...m, c: trimConfig(m.c) }) : CAT.find(x => x.id === m);
  pickModel(entry || CAT.find(x => x.id === DEFAULT_MODEL) || CAT[0]);
  if (own.selHw && rows.some(r => r.h.id === own.selHw)) selectHw(own.selHw);
  loadCompare(own.cmp);
});
const DEFAULT_MODEL = 'Qwen/Qwen4-35B-A3B';

async function boot() {
  const [c, h, b] = await Promise.all(['catalog.json', 'hardware.json', 'benchmarks.json'].map(f => fetch(f + VERSION).then(r => r.json()).catch(() => null)));
  if (!c || !h) throw new Error('chybí datové soubory');
  CAT = c; HW = h; setCal(h.cal); fillMyHw();
  applyOverrides(store.get('ovr'));
  await withTimeout(loadPrefs(), 10000); // without localStorage: settings from the private db record
  applyStored();
  sources();
  let shared = null;
  try { shared = await readShare(location.search, DEFAULTS); }
  catch { $('sharedTxt').textContent = 'Odkaz s nastavením je poškozený nebo neúplný, zobrazuje se vaše poslední nastavení.'; $('sharedBack').hidden = true; $('sharedBar').hidden = false; }
  if (!shared && store.get('mine')) { $('sharedTxt').textContent = 'Zobrazuje se nastavení ze sdíleného odkazu.'; $('sharedBar').hidden = false; } // after a reload
  const saved = store.get('model');
  let entry = shared && await applyShared(shared);
  // the settings are stored now: a clean address lets later edits survive a reload
  if (location.search) { try { history.replaceState(null, '', location.pathname + location.hash); } catch { } }
  if (entry) { /* from the link */ }
  else if (saved && typeof saved === 'object' && saved.c) entry = addEntry({ ...saved, c: trimConfig(saved.c) });
  else entry = CAT.find(x => x.id === (midEl.value || saved)) || CAT.find(x => x.id === DEFAULT_MODEL) || CAT[0];
  const sh = shared ? shared.hw : store.get('selHw');
  pickModel(entry); if (sh && rows.some(r => r.h.id === sh)) selectHw(sh);
  renderBench(b);
  loadCompare(shared?.cmp || store.get('cmp')); // a link without a comparison leaves the visitor's own one
  detectLive();
  // shared refreshed prices from the db load in the background (may take a while)
  loadOverrides().then(o => { applyOverrides(o); render(); });
}
boot().catch(err => { $('mName').textContent = 'Data se nepodařilo načíst'; $('mSub').textContent = String(err); });
}
