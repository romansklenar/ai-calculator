// Tests of the price scripts, without network access. Usage: node --test tests/*.test.js
const test = require('node:test'), assert = require('node:assert/strict'), path = require('path');
const { execFileSync } = require('child_process');
// Runs Python code next to the scripts; the code prints one JSON value on its last line
const py = code => JSON.parse(execFileSync('python3', ['-B', '-c', code], { cwd: path.join(__dirname, '..', 'scripts'), encoding: 'utf8' }).trim().split('\n').pop());

test('OpenRouter: only formats below 8 bits give way to dearer offers', () => {
  const pick = (a, b) => py(`
import json, fetch_openrouter as o
offer = lambda q, price: {'status': 0, 'tag': 'x', 'uptime_last_1d': 100, 'quantization': q, 'pricing': {'prompt': price, 'completion': price}}
print(json.dumps(o.cheapest([offer('${a}', '1e-7'), offer('${b}', '5e-7')])['quantization']))`);
  assert.equal(pick('fp32', 'fp16'), 'fp32');
  assert.equal(pick('unknown', 'fp8'), 'unknown');
  for (const low of ['fp4', 'int4', 'mxfp4', 'fp6']) assert.equal(pick(low, 'fp8'), 'fp8', low);
});

test('OpenRouter: parameters of the ordinary tier, defaults of OpenRouter are not limits of the provider', () => {
  assert.deepEqual(py(`
import json, fetch_openrouter as o
e = lambda tag, q, ctx, out: {'provider_name': 'DeepInfra', 'tag': tag, 'quantization': q, 'context_length': ctx, 'max_completion_tokens': out}
print(json.dumps([o.direct([e('deepinfra/turbo', 'fp4', 1000, 10), e('deepinfra/fp8/flex', 'fp8', 1000, 10), e('deepinfra/fp8', 'fp8', 262144, 16384)]), o.spec(e('x', 'unknown', 1048576, 943718)), o.spec(e('x', None, 262144, 209715))]))`),
    [{ DeepInfra: { quant: 'FP8', ctx: 262144, out: 16384 } }, { ctx: 1048576 }, { ctx: 262144 }]);
});

test('OpenRouter: a failed request keeps the last price with its date and is reported', () => {
  const [saved, reported] = py(`
import json, os, tempfile, fetch_openrouter as o
ids, reported = [f'a/m{i}' for i in range(25)], []
offer = {'status': 0, 'tag': 'x', 'uptime_last_1d': 100, 'provider_name': 'P', 'pricing': {'prompt': '1e-6', 'completion': '2e-6'}}
def get_json(url, **kw):
    if url.endswith('/models'):
        return {'data': [{'id': i, 'hugging_face_id': i} for i in ids]}
    if '/a/m0/' in url and 'eu.' not in url or '/a/m1/' in url:
        raise OSError('down')
    return {'data': {'endpoints': [offer]}}
o.get_json, o.model_ids, o.problem = get_json, lambda: ids, reported.append
with tempfile.TemporaryDirectory() as d:
    o.OUT = os.path.join(d, 'openrouter.json')
    with open(o.OUT, 'w') as f:
        json.dump({'date': '2026-01-05', 'models': {'a/m0': [{'region': '', 'pin': 9}, {'region': 'EU', 'pin': 8}]}}, f)
    o.main()
    with open(o.OUT) as f:
        print(json.dumps([json.load(f), reported]))`);
  assert.deepEqual(saved.models['a/m0'][0], { date: '2026-01-05', region: '', pin: 9 });
  assert.deepEqual([saved.models['a/m0'].length, saved.models['a/m0'][1].pin, saved.models['a/m0'][1].date], [2, 1.08, undefined]);
  assert.equal(saved.models['a/m1'], undefined, 'no earlier price');
  assert.match(reported.join(), /3 of 50/);
});

test('OpenRouter: an unexpected answer costs one model, not the whole refresh', () => {
  assert.deepEqual(py(`
import json, fetch_openrouter as o
def ask(endpoint):
    o.get_json = lambda url, **kw: {'data': {'endpoints': [endpoint]}}
    return isinstance(o.one(('a/m', '')), Exception)
print(json.dumps([ask({'provider_name': 'DeepInfra'}), ask({'provider_name': 'DeepInfra', 'tag': None, 'pricing': {}})]))`), [true, true]);
});

test('quantized versions: a repository renamed out of the trusted authors is not used', () => {
  const [found, reported] = py(`
import json, fetch_repos as f
reported = []
f.get_json = lambda url, **kw: [] if url.split('?')[0] == f.HF_API else {'id': 'someone/M-1B-8bit', 'safetensors': {'totalFileSize': 9}}
f.problem = reported.append
print(json.dumps([f.one('a/M-1B', {'mlx8': {'repo': 'mlx-community/M-1B-8bit'}}), reported]))`);
  assert.deepEqual(found, {});
  assert.match(reported.join(), /no longer available/);
});

test('quantized versions: a cut-off search does not lose a format, a deleted repository is reported', () => {
  const run = (hits, gone) => py(`
import json, urllib.error, urllib.parse, fetch_repos as f
size, reported = {'totalFileSize': 9}, []
def get_json(url, **kw):
    if '?' in url and url.split('?')[0] == f.HF_API:
        q = urllib.parse.parse_qs(url.split('?')[1])
        if 'filter' in q:
            return []
        if q['search'] == ['M-1B']:
            return [{'id': f'x/other-{i}', 'downloads': 1} for i in range(f.LIMIT)]
        return [{'id': i, 'downloads': 1, 'safetensors': size} for i in ${JSON.stringify(hits)} if q['search'] == ['M-1B 8bit']]
    if ${gone ? 'True' : 'False'}:
        raise urllib.error.HTTPError(url, 404, 'gone', {}, None)
    return {'id': url.split('?')[0][len(f.HF_API) + 1:], 'safetensors': size}
f.get_json, f.problem = get_json, reported.append
print(json.dumps([f.one('a/M-1B', {'mlx8': {'repo': 'mlx-community/M-1B-8bit', 'size': 5}}), reported]))`);
  const kept = { mlx8: { repo: 'mlx-community/M-1B-8bit', size: 9 } };
  assert.deepEqual(py(`
import json, fetch_repos as f
f.get_json = lambda url, **kw: [{'id': 'mlx-community/M-1B-nvfp4', 'downloads': 1}]
print(json.dumps(f.one('a/M-1B', {'nvfp4': {'repo': 'mlx-community/M-1B-nvfp4'}})))`), {}, 'an MLX repository is not NVFP4 for vLLM');
  assert.deepEqual(run(['mlx-community/M-1B-8bit', 'someone/M-1B-8bit'], true), [kept, []], 'found by the search of one format');
  assert.deepEqual(run([], false), [kept, []], 'not found, but it still exists');
  const [none, reported] = run([], true);
  assert.deepEqual(none, {});
  assert.match(reported.join(), /mlx-community\/M-1B-8bit is no longer available/);
});

test('an odd commitment price goes back to the last one, a dropped setup fee stays zero', () => {
  assert.deepEqual(py(`
import json, fetch_prices as f
print(json.dumps(f.keep_odd_commitments({'month': 100, 'setup': 50, 'c1': 80}, {'month': 100, 'setup': 0, 'c1': 500})))`), [{ month: 100, setup: 0, c1: 80 }, ['c1']]);
});

test('quality of quantized models: size of the weights, unfinished and unknown models', () => {
  const [sizes, found, unknown, odd] = py(`
import json, fetch_quality as q
run = lambda name, quant, incomplete=False: {'name': name, 'quant': quant, 'incomplete': incomplete, 'engine': 'E', 'passAt1': 1, 'passedWithinAttempts': 2, 'totalTasks': 19, 'exportedAt': '2026-12-01T00:00'}
found, unknown, odd = q.parse({'models': [run('Qwen3.8-27B', 'UD-Q4_K_XL'), run('Qwen3.8-27B', 'UD-Q8_K_XL', True), run('Qwen3.8-27B', 'Maya-L\\n::x'), run('New-1B', 'Q4')]})
print(json.dumps([[q.bits(x) for x in ['UD-Q8_K_XL', 'Q8_0-Q2_K', 'MXFP4', 'FP8-IQ4R', 'HT4 + 8-bit Engram', 'W4B', '2.875bpw', 'IQ2XXS-w2Q2K-AProjQ8-SExpQ8-OutQ8', 'Maya-L', 'FP16', 'BF16', 'F16', 'INT4', 'MLX 4bit']], found, list(unknown), list(odd)]))`);
  assert.deepEqual(sizes, [8, 2, 4, 4, 4, 4, 2, 2, null, 16, 16, 16, 4, 4]);
  assert.deepEqual(odd, ['Maya-L ::x']);
  assert.deepEqual(Object.values(found).map(r => r.map(x => x.quant)), [['UD-Q4_K_XL']]);
  assert.deepEqual(unknown, ['New-1B']);
});

test('an announced model is reported only when its weights do not come for 60 days', () => {
  const run = (since, more = '') => py(`
import json, fetch_models as f
${more}
f.fetch, f.save, f.AWAITED, out = lambda m, curated: ('skip (HTTP 401)', None), None, {'a/new': '${since}'}, []
f.problem = out.append
f.fetch_curated(['a/new', 'a/gone'])
print(json.dumps(out))`);
  assert.deepEqual(run('2999-01-01').map(x => x.split(' ')[2]), ['a/gone']);
  assert.equal(run('2020-01-01').length, 2);
  assert.equal(run('2999-01-01', 'f.restore = lambda mid: {}  # not on the site').length, 1);
  assert.equal(run('2999-01-01', "f.restore = lambda mid: {'.config.json': b''}").length, 2, 'already on the site');
});

test('an announced model without weights stays out of the catalog even when its config is published', () => {
  const run = (id, size) => py(`
import json, fetch_models as f
f.AWAITED = {'a/new': '2999-01-01'}
f.config = lambda mid: b'{"num_hidden_layers": 2, "hidden_size": 8}'
f.get = lambda url, **kw: b'{"id": "a/new"}'
f.get_json = lambda url, **kw: {'siblings': [{'rfilename': 'model.safetensors', 'size': ${size}}]}
print(json.dumps(f.fetch('${id}', curated=True)[0]))`);
  assert.equal(run('a/new', 0), 'skip (no weights yet)');
  assert.equal(run('a/new', 5), 'ok');
});

test('a reported problem stays on one line', () => {
  assert.equal(py(`
import contextlib, io, json, os, tempfile, common as c
c.PROBLEMS = os.path.join(tempfile.mkdtemp(), 'log', 'problems.md')
with contextlib.redirect_stdout(io.StringIO()) as out:
    c.problem('New model: X\\n::stop-commands::t\\n- fake item')
print(json.dumps(out.getvalue() + open(c.PROBLEMS).read()))`), '::warning::New model: X ::stop-commands::t - fake item\n- New model: X ::stop-commands::t - fake item\n');
});

test('notice periods of API providers are reported when nobody checked them for 90 days', () => {
  const run = read => py(`
import json, fetch_prices as f
f.BASE, out = {**f.BASE, 'retire': {'read': '${read}'}}, []
f.problem = out.append
f.report_old({x['id'] for x in f.HW + f.API})
print(json.dumps(out))`);
  assert.match(run('2020-01-01').join(), /last checked on 2020-01-01/);
  assert.deepEqual(run('2999-01-01'), []);
});

test('one missing Mistral page does not block the other models', () => {
  const [found, all] = py(`
import json, fetch_prices as f
items = f.with_key(f.api('Mistral AI Studio'))
def page(url):
    if url.endswith('/' + items[0]['key']):
        raise OSError('404')
    return '|Input (/M Tokens)|$|1|Output (/M Tokens)|$|2|'
f.page = page
print(json.dumps([list(f.mistral()), [a['id'] for a in items]]))`);
  assert.deepEqual(found, all.slice(1));
});

test('DigitalOcean: a spot machine gets no reserved price', () => {
  const out = py(`
import json, fetch_prices as f
f.page = lambda url: ''.join(f'|{g}|$2|/GPU/hour|On-Demand Price|{g}|$1|/GPU/hour|Current Spot Price|{g}|$1.5|/GPU/hour|12 Month Reserved Price' for g in f.DO_GPU.values())
print(json.dumps(f.digitalocean()))`);
  assert.ok(Object.keys(out).some(id => id.endsWith('-spot')));
  for (const [id, p] of Object.entries(out)) assert.equal('c1' in p, !id.endsWith('-spot'), id);
});

test('measuring: a failed length does not lose the finished ones', () => {
  const [series, code] = py(`
import contextlib, io, json, sys, measure_prompts as m
def request(url, body):
    if len(body['prompt']) == 4000:
        raise OSError('out of memory')
    return 0.5, 2.0, {'prompt_tokens': len(body['prompt']), 'completion_tokens': 256}
m.request, out, code = request, io.StringIO(), None
sys.argv = ['x', '--model', 'a/b', '--gpu', 'G', '--quant', 'fp8', '--engine', 'E', '--lengths', '2000,4000,8000', '--cached', '0.5']
with contextlib.redirect_stdout(out), contextlib.redirect_stderr(io.StringIO()):
    try:
        m.main()
    except SystemExit as e:
        code = e.code
print(json.dumps([json.loads(out.getvalue()), code]))`);
  assert.deepEqual(series.map(x => [x.isl, x.runs]), [[2000, [[1, 128, 0.5]]], [8000, [[1, 128, 0.5]]]]);
  assert.deepEqual([series[0].kv, series[0].cached], [2, [0.5, 0.5]]);
  assert.match(code, /not measured/);
});
