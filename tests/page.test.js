// Tests of the page itself (site/app.js) without a browser, see page.js. Usage: node --test tests/*.test.js
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('fs'), path = require('path');
const { execFileSync } = require('child_process');
const { open, plain } = require('./page.js');
const ROOT = path.join(__dirname, '..'), site = name => JSON.parse(fs.readFileSync(path.join(ROOT, 'site', name)));
const rowOf = (page, table, text) => plain(page.$(table).tBodies[0].innerHTML.split('</tr>').find(r => r.includes(text)) || '');

test('data are fetched under the version of the scripts, without one under plain names', async () => {
  const own = page => page.fetched.filter(u => !u.startsWith('https:'));
  assert.deepEqual(own(await open()), ['catalog.json', 'hardware.json', 'benchmarks.json']);
  assert.deepEqual(own(await open({ version: '12ab' })), ['catalog.json?v=12ab', 'hardware.json?v=12ab', 'benchmarks.json?v=12ab']);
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
