"""Comparable model quality indicators -> data/bench_ext.json:
- Epoch Capabilities Index (ECI), https://epoch.ai/benchmarks (CC-BY 4.0)
- LMArena Elo (text, webdev, vision), HF dataset lmarena-ai/leaderboard-dataset (CC-BY 4.0)
Names are matched to HF repositories by normalization; exceptions in ALIAS. Usage: python3 scripts/fetch_bench.py"""
import csv, glob, io, json, os, re, sys, urllib.error, urllib.parse
from common import DATA, get, get_json, problem

ECI_URL = 'https://epoch.ai/data/eci_scores.csv'
ARENA = 'https://datasets-server.huggingface.co/filter?'
# HF repository -> ECI name (None = not in ECI); "≈" marks an approximate match to a different checkpoint
ALIAS = {
    'mistralai/NemoChonk-Nano-95B-A7B-Preview': 'Mistral 5 Nano Preview',
    'mistralai/NemoChonk-Flash-422B-A24B-Preview': 'Mistral 5 Flash Preview',
    'mistralai/Mistral-Large-4-1T-A52B': 'Mistral Large 4',
    'mistralai/Mistral-Medium-3.5-128B': 'Mistral Medium 3.5',
    'meta-models/Muse-Glimmer-1.5-30B': 'Muse Glimmer 1.5',
    'meta-models/Muse-Glimmer-30B': 'Muse Glimmer',
    'deepseek-ai/DeepSeek-V4.1-Flash-1214': '≈DeepSeek V4.1 Flash 1017',
    'mistralai/Mistral-Small-4-119B-2603': None,
    'Qwen/Qwen3-30B-A3B-Instruct-2507': '≈Qwen3-30B-A3B',
    'deepseek-ai/DeepSeek-V4-Flash-0731': '≈DeepSeek-V4-Flash',
}


def norm(s):
    s = re.sub(r'\([^)]*\)', '', s.split('/')[-1].lower()).strip().replace(' ', '-')
    s = re.sub(r'-(it|instruct|chat|gguf|fp8|bf16|hf)\b', '', s)
    s = re.sub(r'-\d{8}$|-\d{4}$', '', s)  # date suffixes in Arena names (-20261214, -2512)
    return re.sub(r'[^a-z0-9.]', '', s)


def eci():
    rows = list(csv.DictReader(io.StringIO(get(ECI_URL, tries=3).decode('utf-8'))))
    return {r['Model']: r for r in rows if r.get('eci')}


def arena(config):
    out, off = {}, 0
    while True:
        q = urllib.parse.urlencode({'dataset': 'lmarena-ai/leaderboard-dataset', 'config': config, 'split': 'latest',
                                    'where': "\"category\"='overall'", 'offset': off, 'length': 100})
        page = get_json(ARENA + q, tries=3)
        for r in (x['row'] for x in page.get('rows', [])):
            k = norm(r['model_name'])
            if k not in out or r.get('vote_count', 0) > out[k]['vote_count']:  # duplicates: keep the row with the most votes
                out[k] = {'rating': round(r['rating']), 'vote_count': r.get('vote_count', 0), 'name': r['model_name'], 'date': r.get('leaderboard_publish_date')}
        off += 100
        if off >= page.get('num_rows_total', 0):
            return out


if __name__ == '__main__':
    ids = [json.load(open(f))['id'] for f in sorted(glob.glob(os.path.join(DATA, 'cfg', '*.api.json')))]
    try:
        E = eci()
        A = {c: arena(c) for c in ('text', 'webdev', 'vision')}
    except (urllib.error.URLError, TimeoutError) as e:  # an outage must not block the refresh of everything else
        problem(f'Benchmark source unavailable ({e}), previous model ratings kept.')
        sys.exit()
    by_norm = {norm(k): r for k, r in E.items()}
    res = {}
    for mid in ids:
        r, approx = {}, False
        if mid in ALIAS:
            name = ALIAS[mid]
            if name and name.startswith('≈'):
                name, approx = name[1:], True
            row = E.get(name) if name else None
        else:
            row = by_norm.get(norm(mid))
        if row:
            r.update(eci=round(float(row['eci']), 1), eci_name=row['Model'], eci_approx=approx)
            if row.get('eci_ci_low'):
                r.update(eci_lo=round(float(row['eci_ci_low']), 1), eci_hi=round(float(row['eci_ci_high']), 1))
        for c, key in (('text', 'arena'), ('webdev', 'arena_web'), ('vision', 'arena_vis')):
            a = A[c].get(norm(mid))
            if a:
                r[key] = a['rating']
        if r:
            res[mid] = r
    json.dump(res, open(os.path.join(DATA, 'bench_ext.json'), 'w'), ensure_ascii=False, indent=0)
    print('ECI:', sum('eci' in v for v in res.values()), '· Arena text:', sum('arena' in v for v in res.values()),
          '· webdev:', sum('arena_web' in v for v in res.values()), '· vision:', sum('arena_vis' in v for v in res.values()), 'z', len(ids))
