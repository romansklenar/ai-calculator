// Tests of the page itself (site/app.js) without a browser, see page.js. Usage: node --test tests/*.test.js
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('fs'), path = require('path');
const { execFileSync } = require('child_process');
const { open, plain } = require('./page.js');
const ROOT = path.join(__dirname, '..'), site = name => JSON.parse(fs.readFileSync(path.join(ROOT, 'site', name)));
const rowOf = (page, table, text) => plain(page.$(table).tBodies[0].innerHTML.split('</tr>').find(r => r.includes(text)) || '');

test('data are fetched under the version of the scripts, without one under plain names', async () => {
  const own = page => page.fetched.filter(u => !/^(https:|\/)/.test(u));
  assert.deepEqual(own(await open()), ['catalog.json', 'hardware.json', 'benchmarks.json']);
  assert.deepEqual(own(await open({ version: '12ab' })), ['catalog.json?v=12ab', 'hardware.json?v=12ab', 'benchmarks.json?v=12ab']);
});

test('a page cached before the last deployment reloads itself once', async () => {
  assert.deepEqual((await open({ version: '12ab', live: '34cd' })).reloads, ['?v=34cd']);
  assert.deepEqual((await open({ version: '12ab', live: '34cd', reloaded: '?v=34cd' })).reloads, [], 'only once');
  assert.deepEqual((await open({ version: '12ab' })).reloads, [], 'current');
  assert.ok(!(await open()).fetched.includes('/'), 'no version, nothing to compare');
});

test('the deployment adds a version to every script of the page', () => {
  const [, command] = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'pages.yml'), 'utf8').match(/sed -i -E "(s\/.*)" site\/index\.html/);
  const out = execFileSync('sed', ['-E', command.replace(/\\"/g, '"').replace('$version', '12ab'), path.join(ROOT, 'site', 'index.html')], { encoding: 'utf8' });
  assert.deepEqual([...out.matchAll(/<script src="([^"]+)"/g)].map(m => m[1]), ['engine.js?v=12ab', 'share.js?v=12ab', 'app.js?v=12ab']);
});

test('leaving a shared link brings back the number of own machines', async () => {
  const page = await open({ stored: { inputs: { fhw: 'own-dgxspark', fhwn: '2' } }, search: '?users=8' });
  assert.deepEqual([page.$('fhw').value, page.$('fhwn').value], ['', '1']);
  page.click('sharedBack');
  assert.deepEqual([page.$('fhw').value, page.$('fhwn').value], ['own-dgxspark', '2']);
});

test('the number of GPUs of a measured machine is written once', async () => {
  const page = await open(), text = plain(page.$('bench').tBodies[0].innerHTML);
  assert.doesNotMatch(text, /\d× \d× /);
  assert.match(text, /2× Radeon AI PRO R9700/);
});

test('copies of a model on several GPUs are started with the switch of the engine and the vendor', async () => {
  const text = async (hw, quant, users) => { const page = await open({ search: `?model=Qwen/Qwen3-8B&hw=${hw}&quant=${quant}&users=${users}` }); return plain(page.$('req').innerHTML + page.$('cmds').innerHTML); };
  const radeon = await text('own-r9700x2', 'q4', 1);
  assert.match(radeon, /samostatnou kopii \(--device Vulkan0,/);
  assert.match(radeon, /llama-server [^]* --device Vulkan0 /);
  assert.doesNotMatch(radeon, /--gpus/);
  assert.match(await text('gcp-g2-standard-48', 'q4', 1), /samostatnou kopii \(--device CUDA0,/);
  const instinct = await text('do-gpu-mi300x8-1536gb', 'fp8', 256);
  assert.match(instinct, /samostatnou kopii \(-e HIP_VISIBLE_DEVICES=0,/);
  assert.match(instinct, /docker run --device \/dev\/kfd --device \/dev\/dri -e HIP_VISIBLE_DEVICES=0 /);
});

test('the test of a quantized model belongs to the size chosen for the own machine', async () => {
  const hardware = site('hardware.json'), id = 'Qwen/Qwen3-8B', run = (bits, pass) => ({ bits, quant: 'Q' + bits, engine: 'E', pass1: 1, pass, total: 19, date: '2026-12-01' });
  hardware.quality = { [id]: [run(8, 15), run(4, 11)] };
  const tested = async stored => rowOf(await open({ files: { 'hardware.json': hardware }, stored }), 'mt', `data-id="${id}"`);
  assert.match(await tested({}), /11 z 19/);
  const own = await tested({ inputs: { fhw: 'gcp-a3-highgpu-1g', tpsMin: '10' } });
  assert.match(own, /Nativní/);
  assert.match(own, /15 z 19/);
});

test('users above the capacity of the copies wait: cause and effect of the limit', async () => {
  const at = async users => { const page = await open({ search: `?model=Qwen/Qwen3-14B&hw=gcp-g2-standard-48&quant=q4&users=${users}&ctx=32768&kv=2` }); return { page, text: plain(page.$('limitTxt').innerHTML), cmds: plain(page.$('cmds').innerHTML) }; };
  const total = page => +page.$('hwt').tBodies[0].innerHTML.split('</tr>').find(r => r.includes('data-id="gcp-g2-standard-48"')).match(/data-l="tok\/s · celkem"><span[^>]*>(\d+)/)[1];
  const full = await at(8), over = await at(9);
  assert.match(full.text, /kopie modelu, naráz tedy obslouží 8 uživatelů/);
  assert.match(full.text, /právě na limitu/);
  assert.match(over.text, /Zadali jste 9, ve frontě tedy čeká 1\./);
  assert.match(over.text, /Jeden model rozdělený mezi karty by obsloužil všechny naráz/);
  assert.equal(total(over.page), total(full.page), 'no jump at the limit');
  assert.match(over.cmds, / -np 2 /, 'one card is started for as many users as fit on it');
  assert.equal(over.page.$('limitCharts').innerHTML.match(/<svg/g).length, 2);
});

test('hosted APIs show how the provider runs the model and limits below the entered load', async () => {
  const hardware = site('hardware.json'), id = 'Qwen/Qwen3-8B', api = (name, spec) => ({ provider: 'P', model: id, name, pin: 1, pout: 1, cur: 'EUR', src: 'https://example.com', geo: ['EU'], notes: [], ...(spec ? { spec: { src: 'https://example.com', ...spec } } : {}) });
  hardware.api = [api('short', { quant: 'FP8', ctx: 8192 }), api('long', { ctx: 40960, out: 16384 }), api('silent')];
  const page = await open({ files: { 'hardware.json': hardware }, search: `?model=${id}&ctx=32768` });
  const row = name => rowOf(page, 'hwt', `data-id="api-P-${name}"`);
  assert.match(row('short'), /FP8 · kontext 8k/);
  assert.match(row('short'), /kontext jen 8k/);
  assert.match(row('long'), /kvantizace neuvedena · kontext 40k, odpověď až 16k/);
  assert.doesNotMatch(row('long'), / jen /);
  assert.match(row('silent'), /kvantizace neuvedena · kontext neuveden/);
  assert.match(plain(page.$('recs').innerHTML), /Hostované API.*kontext 40k|Hostované API.*kontext neuveden/, 'one that can take the load is recommended');
});

test('every hand-checked API parameter belongs to a listed model', () => {
  const specs = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'api_specs.json'))), listed = new Set(site('hardware.json').api.map(a => a.provider + '|' + a.model));
  for (const [p, { models }] of Object.entries(specs.providers)) for (const m of Object.keys(models)) assert.ok(listed.has(p + '|' + m), p + ' ' + m);
});

test('a Mac with little memory keeps the n-gram table on the SSD and says so', async () => {
  const id = site('hardware.json').hw.find(h => h.name === 'Mac mini M6 32 GB').id;
  const page = await open({ search: `?model=Qwen/Qwen4-35B-A3B&hw=${id}&quant=q4&users=1&ctx=8192&spec=2` });
  assert.match(rowOf(page, 'hwt', `data-id="${id}"`), /ano.*část na SSD/);
  const text = plain(page.$('req').innerHTML);
  assert.match(text, /SSD N-gram Offload/);
  assert.match(text, /Paměť je na doraz/);
  assert.match(rowOf(page, 'hwt', `data-id="${id}"`), /paměť na doraz/);
  const roomy = site('hardware.json').hw.find(h => h.name === 'Mac mini M5 Pro 64 GB').id;
  assert.doesNotMatch(rowOf(page, 'hwt', `data-id="${roomy}"`), /na doraz|na SSD/);
  assert.match(text, /DFlash2: k modelu musí existovat pomocný model/);
  assert.match(plain(page.$('cmds').innerHTML), /omlx serve/);
});
