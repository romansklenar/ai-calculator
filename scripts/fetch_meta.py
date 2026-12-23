"""Model capabilities (tool calling, reasoning) from the chat template. Uses the file lists saved by fetch_models.py.
Output: data/meta.json. Usage: python3 scripts/fetch_meta.py [org/model ...]"""
import json, os, re, sys, urllib.error
from common import DATA, get, model_ids, update

TEMPLATE_FILE = re.compile(r'(chat_template[^/]*\.(jinja|json)|(^|/)tokenizer_config\.json|(^|/)(encoding|tokenization)[^/]*\.py)$')


def raw_file(mid, path):
    return get(f'https://huggingface.co/{mid}/raw/main/{path}').decode('utf-8', 'replace')


def template(mid, files):
    """Chat template text: tokenizer_config.json, chat_template.* (also in subfolders) or encoder code (encoding_*.py)."""
    texts = []
    for path in sorted((f for f in files if TEMPLATE_FILE.search(f)), key=lambda f: f.count('/'))[:4]:
        try:
            raw = raw_file(mid, path)
        except urllib.error.HTTPError as e:
            if e.code in (401, 403, 404):  # not public
                continue
            raise  # an outage must not look like a model without tools
        if path.endswith('tokenizer_config.json'):
            t = json.loads(raw).get('chat_template')
            raw = ' '.join(x.get('template', '') for x in t if isinstance(x, dict)) if isinstance(t, list) else (t or '')
        texts.append(raw)
    return ' '.join(texts)


def one(mid):
    info = json.load(open(os.path.join(DATA, 'cfg', mid.replace('/', '_') + '.api.json')))
    files = [s['rfilename'] for s in info['siblings']]
    t = template(mid, files)
    if t:
        return {'tools': bool(re.search(r'\btools?\b', t)), 'thinking': bool(re.search(r'enable_thinking|<think>|reasoning_effort|\bthinking\b', t))}
    if 'tekken.json' in files:  # Mistral tokenizers carry no chat template: the model card is the only source
        card = raw_file(mid, 'README.md')
        return {'tools': bool(re.search(r'tool[- ]call|function[- ]call', card, re.I)),
                'thinking': bool(re.search(r'reasoning[_ ]effort|\[THINK\]|reasoning parser', card, re.I))}
    return {}


if __name__ == '__main__':
    update(os.path.join(DATA, 'meta.json'), one, sys.argv[1:] or model_ids(), 'Capabilities', lambda r: ' '.join(k for k, v in r.items() if v))
