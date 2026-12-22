"""Finds quantized HF repositories (base_model:quantized filter) and actual file sizes for every model in data/cfg.
Output: data/repos.json. Usage: python3 scripts/fetch_repos.py [org/model ...]  (no arguments = all models)"""
import glob, json, os, re, sys, urllib.parse
from collections import defaultdict
from common import DATA, HF_API, get_json

PAT = {'gguf': r'-gguf', 'mlx4': r'(-mlx)?-4bit', 'mlx8': r'(-mlx)?-8bit', 'fp8': r'-fp8(-dynamic|-block)?',
       'awq': r'-awq(-4bit|-int4)?', 'nvfp4': r'-nvfp4(-v\d)?'}
GGUF_ORGS = ['unsloth', 'bartowski', 'lmstudio-community', 'ggml-org']
TRUST = set(GGUF_ORGS) | {'mlx-community', 'nvidia', 'RedHatAI', 'QuantTrio', 'cyankiwi'}
GQ = ['Q8_0', 'Q6_K', 'Q5_K_M', 'Q4_K_M', 'Q3_K_M', 'Q2_K']  # = gguf field of QUANTS (site/engine.js)
SHARD = re.compile(r'-(\d{5})-of-(\d{5})\.gguf$')


def gguf_sizes(repo):
    """Total file size of one quantization: within a single folder and only a complete set of split files.
    Unsloth's dynamic variants (UD-) are used only when the plain quantization is not published."""
    groups = defaultdict(list)  # (folder, quant) -> [(file, size)]
    for f in get_json(f'{HF_API}/{repo}/tree/main?recursive=1'):
        path = f.get('path', '')
        name = path.split('/')[-1]
        if not name.endswith('.gguf') or re.search(r'mmproj|(^|/)(mtp|dflash|eagle|draft)', path, re.I):  # vision and draft side files
            continue
        for q in GQ:
            if re.search(r'[-_.]' + q + r'(-\d{5}-of-\d{5})?\.gguf$', name, re.I):
                groups[('UD-' in name, path.rsplit('/', 1)[0] if '/' in path else '', q)].append((name, f.get('size', 0)))
    out = {}
    for (dynamic, _, q), files in sorted(groups.items()):  # plain variants first
        if dynamic and q in out:
            continue
        whole = [f for f in files if not SHARD.search(f[0])]
        if len(whole) == 1:
            files = whole  # some repos publish the same quant both whole and split: count it once
        shards = [SHARD.search(n) for n, _ in files]
        if any(shards):
            want = int(next(s for s in shards if s).group(2))
            if len({s.group(1) for s in shards if s}) != want:
                print('  incomplete split files', repo, q); continue
        size = sum(s for _, s in files)
        out[q] = max(out.get(q, 0), size)  # same quant in several folders = copies, take one set
    return out


def candidates(mid, name):
    """Quantized derivatives via base_model metadata, complemented by a name search among trusted authors."""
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
    for mid in ids:  # sequential: the anonymous HF API has strict rate limits
        try:
            res[mid] = one(mid)
        except Exception as e:  # on error, keep the previous data
            print('error', mid, e)
            continue
        print(mid, {t: x.get('sizes') or round((x.get('size') or 0) / 1e9, 1) for t, x in res[mid].items()})
    json.dump(res, open(out_path, 'w'), indent=0)
