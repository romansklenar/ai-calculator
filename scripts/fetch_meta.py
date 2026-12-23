"""Extra model data for model selection: HF benchmark results (evalResults) and capabilities from the
chat template (tool calling, reasoning). Output: data/meta.json. Usage: python3 scripts/fetch_meta.py [org/model ...]"""
import glob, json, os, re, sys
from common import DATA, HF_API, get, get_json


TEMPLATE_FILE = re.compile(r'(chat_template[^/]*\.(jinja|json)|(^|/)tokenizer_config\.json|(^|/)(encoding|tokenization)[^/]*\.py)$')


def template(mid):
    """Chat template text: tokenizer_config.json, chat_template.* (also in subfolders) or encoder code (encoding_*.py)."""
    try:
        files = [s['rfilename'] for s in get_json(f'{HF_API}/{mid}').get('siblings', [])]
    except Exception:
        files = ['tokenizer_config.json']
    texts = []
    for path in sorted((f for f in files if TEMPLATE_FILE.search(f)), key=lambda f: f.count('/'))[:4]:
        try:
            raw = get(f'https://huggingface.co/{mid}/raw/main/{path}').decode('utf-8', 'replace')
        except Exception:
            continue
        if path.endswith('tokenizer_config.json'):
            t = json.loads(raw).get('chat_template')
            raw = ' '.join(x.get('template', '') for x in t if isinstance(x, dict)) if isinstance(t, list) else (t or '')
        texts.append(raw)
    return ' '.join(texts)


def files_only_tekken(mid):
    try:
        return any(s['rfilename'] == 'tekken.json' for s in get_json(f'{HF_API}/{mid}').get('siblings', []))
    except Exception:
        return False


def one(mid):
    out = {}
    try:
        ev = get_json(f'{HF_API}/{mid}?expand[]=evalResults').get('evalResults') or []
        out['evals'] = [{'ds': e['data']['dataset']['id'], 'task': e['data']['dataset'].get('task_id'), 'v': e['data']['value'],
                         'verified': bool(e.get('verified')), 'src': (e['data'].get('source') or {}).get('url')}
                        for e in ev if isinstance(e.get('data', {}).get('value'), (int, float))]
    except Exception as e:
        print('  evals chyba', mid, e)
    t = template(mid)
    if t:
        out['tools'] = bool(re.search(r'\btools?\b', t))
        out['thinking'] = bool(re.search(r'enable_thinking|<think>|reasoning_effort|\bthinking\b', t))
    elif files_only_tekken(mid):  # Mistral tokenizers carry no chat template: the model card is the only source
        card = get(f'https://huggingface.co/{mid}/raw/main/README.md').decode('utf-8', 'replace')
        out['tools'] = bool(re.search(r'tool[- ]call|function[- ]call', card, re.I))
        out['thinking'] = bool(re.search(r'reasoning[_ ]effort|\[THINK\]|reasoning parser', card, re.I))
    return out


if __name__ == '__main__':
    path = os.path.join(DATA, 'meta.json')
    ids = sys.argv[1:] or [json.load(open(f))['id'] for f in sorted(glob.glob(os.path.join(DATA, 'cfg', '*.api.json')))]
    res = json.load(open(path)) if os.path.exists(path) else {}
    if '--missing' in ids:  # only models without detected capabilities
        ids = [i for i in (json.load(open(f))['id'] for f in sorted(glob.glob(os.path.join(DATA, 'cfg', '*.api.json')))) if 'tools' not in res.get(i, {})]
    for mid in ids:
        res[mid] = one(mid)
        print(mid, len(res[mid].get('evals', [])), 'tools' if res[mid].get('tools') else '', 'thinking' if res[mid].get('thinking') else '')
    json.dump(res, open(path, 'w'))
