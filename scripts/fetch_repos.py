"""Ke každému modelu v data/cfg najde kvantizované repozitáře na HF a skutečné velikosti souborů.
Výstup: data/repos.json. Spuštění: python3 scripts/fetch_repos.py"""
import json, os, re, glob, time, urllib.request, urllib.parse
from concurrent.futures import ThreadPoolExecutor
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
API = 'https://huggingface.co/api/models'
PAT = {'gguf': r'-gguf', 'mlx4': r'(-mlx)?-4bit', 'mlx8': r'(-mlx)?-8bit', 'fp8': r'-fp8(-dynamic|-block)?',
       'awq': r'-awq(-4bit|-int4)?', 'nvfp4': r'-nvfp4(-v\d)?'}
GGUF_ORGS = ['unsloth', 'bartowski', 'lmstudio-community', 'ggml-org']
TRUST = set(GGUF_ORGS) | {'mlx-community', 'nvidia', 'RedHatAI', 'QuantTrio', 'cyankiwi'}
GQ = ['Q8_0', 'Q6_K', 'Q5_K_M', 'Q4_K_M', 'Q3_K_M', 'Q2_K']

def get(url, tries=6):
    time.sleep(0.6)  # šetrně k limitům anonymního API
    for i in range(tries):
        try:
            with urllib.request.urlopen(url, timeout=30) as r:
                return json.loads(r.read())
        except Exception:
            if i == tries - 1:
                raise
            time.sleep(20 * (i + 1))

def gguf_sizes(repo):
    files = get(f'{API}/{repo}/tree/main?recursive=1')
    out = {}
    for f in files:
        p = f.get('path', '').split('/')[-1]
        if not p.endswith('.gguf') or 'mmproj' in p.lower() or 'UD-' in p:
            continue
        for q in GQ:
            # přesná shoda kvantizace v názvu souboru (Q4_K_M, ne Q4_K_L ani UD-Q4_K_XL), i dělené soubory
            if re.search(r'[-_.]' + q + r'(-\d{5}-of-\d{5})?\.gguf$', p, re.I):
                out[q] = out.get(q, 0) + f.get('size', 0)
    return out

def one(mid):
    try:
        return _one(mid)
    except Exception as e:
        print('chyba', mid, e)
        return mid, None  # chyba: ponechat původní data

def _one(mid):
    org, name = mid.split('/')
    cands = get(f'{API}?' + urllib.parse.urlencode({'search': name, 'sort': 'downloads', 'limit': 100}))
    r = {}
    for tag, p in PAT.items():
        rx = re.compile('^' + re.escape(name) + p + '$', re.I)
        c = [m for m in cands if rx.match(m['id'].split('/')[-1]) and m['id'].split('/')[0] in (TRUST | {org})]
        if tag.startswith('mlx'):
            c = [m for m in c if m['id'].startswith('mlx-community/')]
        rank = (lambda m: (GGUF_ORGS.index(m['id'].split('/')[0]) if m['id'].split('/')[0] in GGUF_ORGS else (0 if m['id'].startswith(org + '/') else 9), -m.get('downloads', 0))) if tag == 'gguf' \
            else (lambda m: (0 if m['id'].split('/')[0] in (org, 'nvidia') else 1, -m.get('downloads', 0)))
        c.sort(key=rank)
        if not c:
            continue
        repo = c[0]['id']
        try:
            if tag == 'gguf':
                r[tag] = {'repo': repo, 'sizes': gguf_sizes(repo)}
            else:
                st = get(f'{API}/{repo}?expand[]=safetensors').get('safetensors') or {}
                r[tag] = {'repo': repo, 'size': st.get('totalFileSize') or None}
        except Exception:
            r[tag] = {'repo': repo}
    return mid, r

if __name__ == '__main__':
    import sys
    out_path = os.path.join(ROOT, 'data', 'repos.json')
    ids = sys.argv[1:] or [json.load(open(f))['id'] for f in sorted(glob.glob(os.path.join(ROOT, 'data', 'cfg', '*.api.json')))]
    with ThreadPoolExecutor(1) as ex:
        res = dict(ex.map(one, ids))
    old = json.load(open(out_path)) if os.path.exists(out_path) else {}
    # při chybě dotazu (None) zůstanou původní data; při úplném běhu se vynechají modely, které už v katalogu nejsou
    keep = old if sys.argv[1:] else {k: v for k, v in old.items() if k in res}
    res = {**keep, **{k: v for k, v in res.items() if v is not None}}
    # ruční doplnění repozitářů, které vyhledávání HF nevrátí mezi prvními 100 výsledky
    for mid, tag, repo in [('Qwen/Qwen4-35B-A3B', 'nvfp4', 'nvidia/Qwen4-35B-A3B-NVFP4'), ('Qwen/Qwen4-35B-A3B', 'mlx4', 'mlx-community/Qwen4-35B-A3B-4bit'), ('Qwen/Qwen4-35B-A3B', 'mlx8', 'mlx-community/Qwen4-35B-A3B-8bit')]:
        if mid in res and tag not in res[mid]:
            try:
                st = get(f'{API}/{repo}?expand[]=safetensors').get('safetensors') or {}
                res[mid][tag] = {'repo': repo, 'size': st.get('totalFileSize')}
            except Exception:
                pass
    json.dump(res, open(out_path, 'w'), indent=0)
    for k, v in res.items():
        if sys.argv[1:] and k not in sys.argv[1:]: continue
        print(k, {t: (x.get('sizes') or round((x.get('size') or 0) / 1e9, 1)) for t, x in v.items()})
