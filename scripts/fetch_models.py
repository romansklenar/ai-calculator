"""Stáhne 50 nejpopulárnějších LLM z Hugging Face (podle stažení za 30 dní) + kurátorovaný seznam.
Uloží config.json a metadata do data/cfg/. Spuštění: python3 scripts/fetch_models.py"""
import json, os, re, urllib.request, urllib.parse
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CFG = os.path.join(ROOT, 'data', 'cfg')
API = 'https://huggingface.co/api/models'
EXPAND = ['safetensors', 'gated', 'pipeline_tag', 'likes', 'downloads', 'cardData', 'createdAt']
BAD = re.compile(r'gguf|awq|gptq|fp8|nvfp4|mxfp4|int4|int8|bnb|4bit|8bit|mlx|exl|abliterat|uncensor|heretic|obliterat|distill|onnx|quant|-q\d|lora'
                 r'|tiny|test|random|ocr|parse|gpt2|bloomz|translate|florence|moondream|surya|chandra|dolphin|-base$|smol', re.I)
CURATED = [l.strip() for l in open(os.path.join(ROOT, 'scripts', 'curated.txt')) if l.strip() and not l.startswith('#')]

def get(url):
    with urllib.request.urlopen(url, timeout=30) as r:
        return r.read()

def popular(n=50):
    seen = {}
    for pipe in ('text-generation', 'image-text-to-text'):
        q = urllib.parse.urlencode({'pipeline_tag': pipe, 'sort': 'downloads', 'limit': 300, 'filter': 'safetensors'})
        for m in json.loads(get(f'{API}?{q}')):
            if not BAD.search(m['id']) and m.get('likes', 0) >= 100:
                seen[m['id']] = m.get('downloads', 0)
    return [i for i, _ in sorted(seen.items(), key=lambda x: -x[1])][:n * 2]

def fetch(mid):
    base = os.path.join(CFG, mid.replace('/', '_'))
    try:
        cfg = get(f'https://huggingface.co/{mid}/raw/main/config.json')
        json.loads(cfg)
        q = '&'.join(f'expand[]={e}' for e in EXPAND)
        meta = get(f'{API}/{mid}?{q}')
    except Exception as e:
        return f'skip ({e.__class__.__name__})'
    c = json.loads(cfg); t = c.get('text_config') or c.get('llm_config') or c
    if not isinstance(t.get('num_hidden_layers'), int) or not isinstance(t.get('hidden_size'), int):
        return 'skip (config bez num_hidden_layers/hidden_size)'
    m = json.loads(meta)
    total = (m.get('safetensors') or {}).get('total', 0)
    if total < 4e8:
        return 'skip (< 0.4B)'
    open(base + '.config.json', 'wb').write(cfg)
    open(base + '.api.json', 'wb').write(meta)
    return 'ok'

if __name__ == '__main__':
    os.makedirs(CFG, exist_ok=True)
    pop, ok = [], 0
    for mid in popular():
        if ok >= 50: break
        r = fetch(mid); print(mid, r)
        if r == 'ok': pop.append(mid); ok += 1
    for mid in CURATED:
        if mid not in pop: print(mid, fetch(mid))
    json.dump(pop, open(os.path.join(ROOT, 'data', 'popular.json'), 'w'))
