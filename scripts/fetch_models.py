"""Downloads the 50 most popular LLMs from Hugging Face (by 30-day downloads) plus a curated list (curated.txt).
Saves config.json (or Mistral's native params.json when config.json is missing) and metadata to data/cfg/.
Usage: python3 scripts/fetch_models.py [org/model ...]  (with arguments: only these models, popular.json untouched)"""
import datetime, json, os, re, sys, urllib.error, urllib.parse
from common import DATA, FETCH_ERRORS, HF_API, ROOT, each, get, get_json, problem

CFG = os.path.join(DATA, 'cfg')
EXPAND = ['safetensors', 'gated', 'likes', 'cardData', 'createdAt', 'siblings']  # siblings (file list) is for fetch_meta.py
BAD = re.compile(r'gguf|awq|gptq|fp8|nvfp4|mxfp4|int4|int8|bnb|4bit|8bit|mlx|exl|abliterat|uncensor|heretic|obliterat|distill|onnx|quant|-q\d|lora'
                 r'|tiny|test|random|ocr|parse|gpt2|bloomz|translate|florence|moondream|surya|chandra|dolphin|-base$|smol', re.I)
LINES = [l.strip() for l in open(os.path.join(os.path.dirname(__file__), 'curated.txt')) if l.strip() and not l.startswith('#')]
CURATED = [l for l in LINES if not l.startswith('?')]
# '? org/model 2026-12-25' = announced without weights: joins the catalog once they are published, no problem is reported for MAX_WAIT days
AWAITED = dict(l[1:].split() for l in LINES if l.startswith('?'))
MAX_WAIT = 60
# models of the calibration benchmarks must stay in the catalog even when they leave the popular list
MEASURED = json.load(open(os.path.join(DATA, 'benchmarks.json'))) + json.load(open(os.path.join(DATA, 'serving.json')))['series']
CURATED += sorted({b['model'] for b in MEASURED} - set(CURATED))


def text_config(c):
    """Same rules as trimConfig in site/engine.js."""
    return c.get('text_config') or c.get('llm_config') or c.get('language_config') or (c.get('thinker_config') or {}).get('text_config') or c


def usable(c):
    t = text_config(c)
    layers = next((t[k] for k in ('num_hidden_layers', 'n_layer', 'num_layers', 'n_layers') if isinstance(t.get(k), int)), 0)
    hidden = next((t[k] for k in ('hidden_size', 'd_model', 'dim') if isinstance(t.get(k), int)), 0)
    return layers > 0 and hidden > 0


def popular(n=50):
    seen = {}
    for pipe in ('text-generation', 'image-text-to-text'):
        q = urllib.parse.urlencode({'pipeline_tag': pipe, 'sort': 'downloads', 'limit': 300, 'filter': 'safetensors'})
        for m in get_json(f'{HF_API}?{q}'):
            if not BAD.search(m['id']) and m.get('likes', 0) >= 100:
                seen[m['id']] = m.get('downloads', 0)
    return [i for i, _ in sorted(seen.items(), key=lambda x: -x[1])][:n * 2]


def config(mid):
    """config.json, or Mistral's params.json for repos without it (site/engine.js converts it)."""
    try:
        return get(f'https://huggingface.co/{mid}/raw/main/config.json')
    except urllib.error.HTTPError as e:
        if e.code != 404:
            raise
        return get(f'https://huggingface.co/{mid}/raw/main/params.json')


def file_size(mid):
    """Weight size from the file list when HF has no safetensors metadata (Mistral consolidated files).
    Repos may carry both consolidated and sharded copies: count one set only."""
    files = [(f['rfilename'], f.get('size') or 0) for f in get_json(f'{HF_API}/{mid}?blobs=true').get('siblings', [])
             if f['rfilename'].endswith('.safetensors') and '/' not in f['rfilename']]
    cons = [s for n, s in files if n.startswith('consolidated')]
    return sum(cons) or sum(s for n, s in files if not n.startswith('consolidated'))


def restore(mid):
    """Files rebuilt from the last published catalog, so that an outage does not remove a model from the site."""
    path = os.path.join(ROOT, 'site', 'catalog.json')
    e = next((x for x in json.load(open(path)) if x['id'] == mid), None) if os.path.exists(path) else None
    if not e:
        return None
    api = {'id': mid, 'likes': e['meta'].get('likes'), 'createdAt': e['meta'].get('created'), 'cardData': {'license': e['meta'].get('license')}, 'safetensors': e.get('st')}
    return {'.config.json': json.dumps(e['c']).encode(), '.api.json': json.dumps(api).encode()}


def fetch(mid, curated=False):
    """Returns (status, files): status 'ok' or the reason for skipping, files = {suffix: content} for save()."""
    try:
        raw = config(mid)
        cfg = json.loads(raw)
        if not usable(cfg):
            return 'skip (config without layer count / hidden_size)', None
        q = '&'.join(f'expand[]={e}' for e in EXPAND)
        meta = json.loads(get(f'{HF_API}/{mid}?{q}'))
        st = meta.get('safetensors')
        if not st and curated:
            size = file_size(mid)
            if not size and mid in AWAITED:  # the config may come out before the weights
                return 'skip (no weights yet)', None
            meta['safetensors'] = {'totalFileSize': size}  # parameter count is then estimated from the config
    except Exception as e:
        code = getattr(e, 'code', 0)
        if 400 <= code < 500 and code != 429:  # gated or gone
            return f'skip (HTTP {code})', None
        return f'failed ({e.__class__.__name__})', restore(mid)  # outage: use the published entry if there is one
    if not curated and (st or {}).get('total', 0) < 4e8:
        return 'skip (< 0.4B)', None
    return 'ok', {'.config.json': raw, '.api.json': json.dumps(meta).encode()}


def save(mid, files):
    for suffix, content in files.items():
        with open(os.path.join(CFG, mid.replace('/', '_') + suffix), 'wb') as f:
            f.write(content)


def fetch_curated(ids):
    for mid, (status, files) in each(lambda m: fetch(m, curated=True), ids):
        print(mid, status)
        if files:
            save(mid, files)
        if status != 'ok':
            since = AWAITED.get(mid)
            # once it is on the site, its failures are reported like those of any other model
            if since and (datetime.date.today() - datetime.date.fromisoformat(since)).days <= MAX_WAIT and not restore(mid):
                continue
            problem(f'Curated model {mid} could not be fetched: {status}{", previous data kept" if files else ""}.')


if __name__ == '__main__':
    os.makedirs(CFG, exist_ok=True)
    if sys.argv[1:]:
        fetch_curated(sys.argv[1:])
        sys.exit()
    pop_path = os.path.join(DATA, 'popular.json')
    try:
        candidates = popular()
        if len(candidates) < 50:
            raise ValueError(f'only {len(candidates)} models listed')
    except FETCH_ERRORS as e:
        candidates = json.load(open(pop_path))
        problem(f'List of popular models not updated ({e.__class__.__name__}), the previous one is used.')
    pop = []
    while candidates and len(pop) < 50:  # some are skipped, so take the next batch until there are 50
        batch, candidates = candidates[:50 - len(pop)], candidates[50 - len(pop):]
        for mid, (status, files) in each(fetch, batch):
            print(mid, status)
            if files:
                save(mid, files)
                pop.append(mid)
            if status.startswith('failed'):
                problem(f'Popular model {mid} could not be fetched: {status}{", previous data kept" if files else ""}.')
    fetch_curated([m for m in [*CURATED, *AWAITED] if m not in pop])
    json.dump(pop, open(pop_path, 'w'))
