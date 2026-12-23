"""Extra model data for model selection: HF benchmark results (evalResults) and capabilities from the
chat template (tool calling, reasoning). Reads the file lists and results saved by fetch_models.py. Output: data/meta.json. Usage: python3 scripts/fetch_meta.py [org/model ...]"""
import glob, json, os, re, sys
from common import DATA, each, get, problem


TEMPLATE_FILE = re.compile(r'(chat_template[^/]*\.(jinja|json)|(^|/)tokenizer_config\.json|(^|/)(encoding|tokenization)[^/]*\.py)$')


def template(mid, files):
    """Chat template text: tokenizer_config.json, chat_template.* (also in subfolders) or encoder code (encoding_*.py)."""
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


def one(mid):
    info = json.load(open(os.path.join(DATA, 'cfg', mid.replace('/', '_') + '.api.json')))
    files = [s['rfilename'] for s in info['siblings']]
    out = {'evals': [{'ds': e['data']['dataset']['id'], 'task': e['data']['dataset'].get('task_id'), 'v': e['data']['value'],
                      'verified': bool(e.get('verified')), 'src': (e['data'].get('source') or {}).get('url')}
                     for e in info.get('evalResults') or [] if isinstance(e.get('data', {}).get('value'), (int, float))]}
    t = template(mid, files)
    if t:
        out['tools'] = bool(re.search(r'\btools?\b', t))
        out['thinking'] = bool(re.search(r'enable_thinking|<think>|reasoning_effort|\bthinking\b', t))
    elif 'tekken.json' in files:  # Mistral tokenizers carry no chat template: the model card is the only source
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
    def safe(mid):
        try:
            return one(mid)
        except Exception as e:
            return e

    failed = []
    for mid, r in each(safe, ids):
        if isinstance(r, Exception):  # keep the previous data
            print('error', mid, r)
            failed.append(mid)
            continue
        res[mid] = r
        print(mid, len(res[mid].get('evals', [])), 'tools' if res[mid].get('tools') else '', 'thinking' if res[mid].get('thinking') else '')
    if failed:
        problem(f'Capabilities of {len(failed)} models could not be read, previous data kept: {", ".join(failed)}.')
    json.dump(res, open(path, 'w'))
