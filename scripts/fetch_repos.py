"""Ke každému modelu v data/cfg najde kvantizované repozitáře na HF (filtr base_model:quantized) a skutečné velikosti souborů.
Výstup: data/repos.json. Spuštění: python3 scripts/fetch_repos.py [org/model ...]  (bez argumentů = všechny modely)"""
import glob, json, os, re, sys, urllib.parse
from collections import defaultdict
from common import DATA, HF_API, get_json

PAT = {'gguf': r'-gguf', 'mlx4': r'(-mlx)?-4bit', 'mlx8': r'(-mlx)?-8bit', 'fp8': r'-fp8(-dynamic|-block)?',
       'awq': r'-awq(-4bit|-int4)?', 'nvfp4': r'-nvfp4(-v\d)?'}
GGUF_ORGS = ['unsloth', 'bartowski', 'lmstudio-community', 'ggml-org']
TRUST = set(GGUF_ORGS) | {'mlx-community', 'nvidia', 'RedHatAI', 'QuantTrio', 'cyankiwi'}
GQ = ['Q8_0', 'Q6_K', 'Q5_K_M', 'Q4_K_M', 'Q3_K_M', 'Q2_K']  # = pole gguf v QUANTS (site/engine.js)
SHARD = re.compile(r'-(\d{5})-of-(\d{5})\.gguf$')


def gguf_sizes(repo):
    """Součet velikostí souborů jedné kvantizace: v rámci jedné složky a jen kompletní sada dělených souborů."""
    groups = defaultdict(list)  # (složka, kvantizace) -> [(soubor, velikost)]
    for f in get_json(f'{HF_API}/{repo}/tree/main?recursive=1'):
        path = f.get('path', '')
        name = path.split('/')[-1]
        if not name.endswith('.gguf') or 'mmproj' in name.lower() or 'UD-' in name:
            continue
        for q in GQ:
            if re.search(r'[-_.]' + q + r'(-\d{5}-of-\d{5})?\.gguf$', name, re.I):
                groups[(path.rsplit('/', 1)[0] if '/' in path else '', q)].append((name, f.get('size', 0)))
    out = {}
    for (_, q), files in groups.items():
        shards = [SHARD.search(n) for n, _ in files]
        if any(shards):
            want = int(next(s for s in shards if s).group(2))
            if len({s.group(1) for s in shards if s}) != want:
                print('  neúplné dělené soubory', repo, q); continue
        size = sum(s for _, s in files)
        out[q] = max(out.get(q, 0), size)  # stejná kvantizace ve více složkách = kopie, vezme se jedna sada
    return out


def candidates(mid, name):
    """Kvantizované odvozeniny podle metadat base_model; doplněné hledáním podle názvu u důvěryhodných autorů."""
    seen = {}
    for q in ({'filter': f'base_model:quantized:{mid}', 'limit': 200}, {'search': name, 'sort': 'downloads', 'limit': 100}):
        for m in get_json(f'{HF_API}?' + urllib.parse.urlencode(q)):
            seen.setdefault(m['id'], m)
    return list(seen.values())


def one(mid):
    org, name = mid.split('/')
    cands = candidates(mid, name)
    r = {}
    for tag, p in PAT.items():
        rx = re.compile('^' + re.escape(name) + p + '$', re.I)
        c = [m for m in cands if rx.match(m['id'].split('/')[-1]) and m['id'].split('/')[0] in (TRUST | {org})]
        if tag.startswith('mlx'):
            c = [m for m in c if m['id'].startswith('mlx-community/')]
        if not c:
            continue
        if tag == 'gguf':
            c.sort(key=lambda m: (GGUF_ORGS.index(m['id'].split('/')[0]) if m['id'].split('/')[0] in GGUF_ORGS else 0 if m['id'].startswith(org + '/') else 9, -m.get('downloads', 0)))
        else:
            c.sort(key=lambda m: (0 if m['id'].split('/')[0] in (org, 'nvidia') else 1, -m.get('downloads', 0)))
        repo = c[0]['id']
        try:
            r[tag] = {'repo': repo, 'sizes': gguf_sizes(repo)} if tag == 'gguf' else \
                     {'repo': repo, 'size': (get_json(f'{HF_API}/{repo}?expand[]=safetensors').get('safetensors') or {}).get('totalFileSize')}
        except Exception:
            r[tag] = {'repo': repo}
    return r


if __name__ == '__main__':
    out_path = os.path.join(DATA, 'repos.json')
    ids = sys.argv[1:] or [json.load(open(f))['id'] for f in sorted(glob.glob(os.path.join(DATA, 'cfg', '*.api.json')))]
    old = json.load(open(out_path)) if os.path.exists(out_path) else {}
    res = dict(old) if sys.argv[1:] else {k: v for k, v in old.items() if k in ids}
    for mid in ids:  # sekvenčně: anonymní API HF má přísné limity
        try:
            res[mid] = one(mid)
        except Exception as e:  # při chybě zůstanou původní data
            print('chyba', mid, e)
            continue
        print(mid, {t: x.get('sizes') or round((x.get('size') or 0) / 1e9, 1) for t, x in res[mid].items()})
    json.dump(res, open(out_path, 'w'), indent=0)
