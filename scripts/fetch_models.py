"""Stáhne 50 nejpopulárnějších LLM z Hugging Face (podle stažení za 30 dní) + kurátorovaný seznam (curated.txt).
Uloží config.json a metadata do data/cfg/. Spuštění: python3 scripts/fetch_models.py"""
import json, os, re, urllib.parse
from common import DATA, HF_API, get, get_json

CFG = os.path.join(DATA, 'cfg')
EXPAND = ['safetensors', 'gated', 'likes', 'cardData', 'createdAt']
BAD = re.compile(r'gguf|awq|gptq|fp8|nvfp4|mxfp4|int4|int8|bnb|4bit|8bit|mlx|exl|abliterat|uncensor|heretic|obliterat|distill|onnx|quant|-q\d|lora'
                 r'|tiny|test|random|ocr|parse|gpt2|bloomz|translate|florence|moondream|surya|chandra|dolphin|-base$|smol', re.I)
CURATED = [l.strip() for l in open(os.path.join(os.path.dirname(__file__), 'curated.txt')) if l.strip() and not l.startswith('#')]


def text_config(c):
    """Stejná pravidla jako trimConfig v site/engine.js."""
    return c.get('text_config') or c.get('llm_config') or c.get('language_config') or (c.get('thinker_config') or {}).get('text_config') or c


def usable(c):
    t = text_config(c)
    layers = next((t[k] for k in ('num_hidden_layers', 'n_layer', 'num_layers') if isinstance(t.get(k), int)), 0)
    hidden = next((t[k] for k in ('hidden_size', 'd_model') if isinstance(t.get(k), int)), 0)
    return layers > 0 and hidden > 0


def popular(n=50):
    seen = {}
    for pipe in ('text-generation', 'image-text-to-text'):
        q = urllib.parse.urlencode({'pipeline_tag': pipe, 'sort': 'downloads', 'limit': 300, 'filter': 'safetensors'})
        for m in get_json(f'{HF_API}?{q}'):
            if not BAD.search(m['id']) and m.get('likes', 0) >= 100:
                seen[m['id']] = m.get('downloads', 0)
    return [i for i, _ in sorted(seen.items(), key=lambda x: -x[1])][:n * 2]


def fetch(mid):
    try:
        raw = get(f'https://huggingface.co/{mid}/raw/main/config.json')
        cfg = json.loads(raw)
        if not usable(cfg):
            return 'skip (config bez počtu vrstev / hidden_size)'
        q = '&'.join(f'expand[]={e}' for e in EXPAND)
        meta = get(f'{HF_API}/{mid}?{q}')
    except Exception as e:
        return f'skip ({e.__class__.__name__})'
    if (json.loads(meta).get('safetensors') or {}).get('total', 0) < 4e8:
        return 'skip (< 0.4B)'
    base = os.path.join(CFG, mid.replace('/', '_'))
    open(base + '.config.json', 'wb').write(raw)
    open(base + '.api.json', 'wb').write(meta)
    return 'ok'


if __name__ == '__main__':
    os.makedirs(CFG, exist_ok=True)
    pop = []
    for mid in popular():
        if len(pop) >= 50:
            break
        r = fetch(mid); print(mid, r)
        if r == 'ok':
            pop.append(mid)
    for mid in CURATED:
        if mid not in pop:
            print(mid, fetch(mid))
    json.dump(pop, open(os.path.join(DATA, 'popular.json'), 'w'))
