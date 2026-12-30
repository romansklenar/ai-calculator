// Tests of the page itself (site/app.js) without a browser, see page.js. Usage: node --test tests/*.test.js
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('fs'), path = require('path');
const { execFileSync } = require('child_process');
const { open, plain, fixture } = require('./page.js');
const ROOT = path.join(__dirname, '..'), site = name => JSON.parse(fs.readFileSync(path.join(ROOT, 'site', name)));
const rowOf = (page, table, text) => plain(page.$(table).tBodies[0].innerHTML.split('</tr>').find(r => r.includes(text)) || '');

test('data are fetched under the version of the scripts, without one under plain names', async () => {
  const own = page => page.fetched.filter(u => !/^(https:|\/)/.test(u));
  assert.deepEqual(own(await open()), ['catalog.json', 'hardware.json', 'benchmarks.json']);
  assert.deepEqual(own(await open({ version: '12ab' })), ['catalog.json?v=12ab', 'hardware.json?v=12ab', 'benchmarks.json?v=12ab']);
});

test('a page cached before the last deployment reloads itself once', async () => {
  assert.deepEqual((await open({ version: '12ab', live: '34cd' })).reloads, ['?v=12ab?v=34cd']);
  assert.deepEqual((await open({ version: '12ab', live: '34cd', reloaded: '?v=34cd' })).reloads, [], 'only once');
  assert.deepEqual((await open({ version: '34cd', live: '12ab', reloaded: '?v=12ab?v=34cd' })).reloads, [], 'servers answering with the old and the new page in turns');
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
  const page = await open({ real: true }), text = plain(page.$('bench').tBodies[0].innerHTML);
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
  const hardware = fixture('hardware.json'), id = 'Qwen/Qwen3-8B', run = (bits, pass) => ({ bits, quant: 'Q' + bits, engine: 'E', pass1: 1, pass, total: 19, date: '2026-12-01' });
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
  const hardware = fixture('hardware.json'), id = 'Qwen/Qwen3-8B', api = (name, spec) => ({ provider: 'P', model: id, name, pin: 1, pout: 1, cur: 'EUR', src: 'https://example.com', geo: ['EU'], notes: [], ...(spec ? { spec: { src: 'https://example.com', ...spec } } : {}) });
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
  const id = fixture('hardware.json').hw.find(h => h.name === 'Mac mini M6 32 GB').id;
  const page = await open({ search: `?model=Qwen/Qwen4-35B-A3B&hw=${id}&quant=q4&users=1&ctx=8192&spec=2` });
  assert.match(rowOf(page, 'hwt', `data-id="${id}"`), /ano.*část na SSD/);
  const text = plain(page.$('req').innerHTML);
  assert.match(text, /SSD N-gram Offload/);
  assert.match(text, /Paměť je na doraz/);
  assert.match(rowOf(page, 'hwt', `data-id="${id}"`), /paměť na doraz/);
  const roomy = fixture('hardware.json').hw.find(h => h.name === 'Mac mini M5 Pro 64 GB').id;
  assert.doesNotMatch(rowOf(page, 'hwt', `data-id="${roomy}"`), /na doraz|na SSD/);
  assert.match(text, /DFlash2: k modelu musí existovat pomocný model/);
  assert.match(plain(page.$('cmds').innerHTML), /omlx serve/);
});

test('linked Macs without a measurement are marked in the table', async () => {
  const hardware = fixture('hardware.json'), mac = hardware.hw.find(h => h.name === 'Mac mini M5 Pro 64 GB'), row = async chip => {
    const files = { 'hardware.json': { ...hardware, hw: [...hardware.hw, { ...mac, id: 'mac-test', name: 'Mac test', chip, mem: 32, ram: 32 }] } };
    return rowOf(await open({ files, search: '?model=Qwen/Qwen4-35B-A3B&hw=mac-test&quant=q8&users=1&ctx=8192' }), 'hwt', 'data-id="mac-test"');
  };
  const pro = await row('Apple M5 Pro');
  assert.match(pro, /cluster \d×/);
  assert.match(pro, /odhad bez měření/);
  assert.doesNotMatch(await row('Apple M6'), /odhad bez měření/);
});

test('the warning of a full Mac goes by the users really served and by the default limit', async () => {
  const id = 'apple-test', at = async (gb, search) => {
    const hardware = fixture('hardware.json'), mac = hardware.hw.find(h => h.kind === 'apple');
    hardware.hw = [{ ...mac, id, name: 'Mac', mem: gb, maxUnits: 1 }];
    const page = await open({ files: { 'hardware.json': hardware }, search: `?model=Qwen/Qwen3-8B&hw=${id}&kv=2&` + search });
    return rowOf(page, 'hwt', `data-id="${id}"`) + plain(page.$('req').innerHTML);
  };
  // 18 GB: one user takes 78 % of the memory for the GPU, the second one does not fit and waits
  const queue = await at(18, 'quant=q4&users=9&ctx=32768');
  assert.match(queue, /s frontounaráz max 1 uživ/);
  assert.doesNotMatch(queue, /na doraz|wired_limit/);
  const full = 'quant=q8&users=1&ctx=8192';
  assert.match(await at(15, full), /paměť na doraz/);
  assert.match(await at(15, full + '&wired=1'), /paměť na doraz/, 'raising the limit adds no memory');
  assert.match(await at(14, full + '&wired=1'), /iogpu\.wired_limit_mb=12902/, 'needed to load the model at all');
  assert.doesNotMatch(await at(512, 'quant=q4&users=10000&ctx=32768'), /wired_limit/, '0.9 would lower the default limit of 512 GB');
});

test('a context stated as 128,000 or 131,072 tokens is 128k', async () => {
  const hardware = fixture('hardware.json'), id = 'Qwen/Qwen3-8B';
  hardware.api = [[128000, 'a'], [131072, 'b'], [1000000, 'c'], [1536000, 'd']].map(([ctx, name]) => ({ provider: 'P', model: id, name, pin: 1, pout: 1, cur: 'EUR', src: 'https://example.com', geo: ['EU'], notes: [], spec: { src: 'https://example.com', ctx } }));
  const page = await open({ files: { 'hardware.json': hardware }, search: `?model=${id}` });
  assert.deepEqual(['a', 'b', 'c', 'd'].map(n => rowOf(page, 'hwt', `data-id="api-P-${n}"`).match(/kontext ([\d,]+[kM])/)[1]), ['128k', '128k', '1M', '1,5M']);
});

test('the limit box agrees with the table when the n-gram table leaves the memory for further users', async () => {
  const hardware = fixture('hardware.json'), mac = hardware.hw.find(h => h.kind === 'apple');
  hardware.hw = [{ ...mac, id: 'm', name: 'Mac', mem: 64, maxUnits: 1 }];
  const page = async users => open({ files: { 'hardware.json': hardware }, search: `?model=Qwen/Qwen4-35B-A3B&quant=q4&hw=m&ctx=32768&users=${users}` });
  const one = await page(1), places = +rowOf(one, 'hwt', 'data-id="m"').match(/naráz max (\d+)/)[1];
  assert.doesNotMatch(rowOf(one, 'hwt', 'data-id="m"'), /na SSD/);
  assert.match(plain(one.$('limitTxt').innerHTML), new RegExp(`KV cache pro ${places} uživatelů.* Tabulka n-gramů je přitom na SSD\\.`));
  assert.match(plain((await page(places)).$('limitTxt').innerHTML), /právě na limitu/);
  assert.match(plain((await page(places + 1)).$('limitTxt').innerHTML), /ve frontě tedy čeká 1\./);
});

test('the page works with the current data', async () => {
  const page = await open({ real: true, search: '?users=8' }), shown = ['recs', 'limitTxt', 'limitCharts', 'req', 'cmds'].map(id => page.$(id).innerHTML).join('') + ['hwt', 'mt'].map(id => page.$(id).tBodies[0].innerHTML).join('');
  assert.ok(shown.length > 50000);
  assert.doesNotMatch(plain(shown), /NaN|undefined|Infinity/);
});
