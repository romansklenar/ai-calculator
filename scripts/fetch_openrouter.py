"""Prices of catalog models at OpenRouter -> data/openrouter.json, added to the hosted APIs by the build.
Uses only the two documented public endpoints (models, model endpoints), once per refresh. Every model gets at most two rows:
the cheapest reliable provider and the cheapest one within EU routing. Prices include the fee for buying credits.
To switch OpenRouter off, delete data/openrouter.json and remove this script from the Makefile.
Usage: python3 scripts/fetch_openrouter.py"""
import datetime, json, os, re
from common import DATA, FETCH_ERRORS, each, get_json, model_ids, problem

OUT = os.path.join(DATA, 'openrouter.json')
AGENT = {'User-Agent': 'ai-calculator (+https://github.com/romansklenar/ai-calculator)'}
HOSTS = {'': ('openrouter.ai', 1.055), 'EU': ('eu.openrouter.ai', 1.08)}  # fee for card payments, fee of the Business plan needed for EU routing
SPECIAL = {'spot', 'flex', 'batch', 'free', 'fast', 'prime', 'contributor'}  # no guarantee, slower, faster or conditional tiers


def usable(e):
    p = e['pricing']
    return (e.get('status') == 0 and not e.get('service_tier') and not SPECIAL & set(e['tag'].split('/')) and (e.get('uptime_last_1d') or 0) >= 98
            and not p.get('discount') and float(p['prompt']) > 0 and float(p['completion']) > 0)


def below_8_bits(quantization):
    """The number at the end of fp4, int4, mxfp4, fp6 ...; an unknown format does not count as low."""
    bits = re.search(r'\d+$', quantization or '')
    return bool(bits) and int(bits[0]) < 8


def cheapest(endpoints):
    """By a typical mix of nine input tokens per output token; 8 bits and more first, 4-bit offers only when there is nothing else."""
    ok = [e for e in endpoints if usable(e)]
    precise = [e for e in ok if not below_8_bits(e.get('quantization'))]
    return min(precise or ok, key=lambda e: 9 * float(e['pricing']['prompt']) + float(e['pricing']['completion']), default=None)


def one(job):
    slug, region = job
    host, fee = HOSTS[region]
    try:
        e = cheapest(get_json(f'https://{host}/api/v1/models/{slug}/endpoints', tries=3, headers=AGENT)['data']['endpoints'])
    except FETCH_ERRORS as err:
        return err
    if not e:
        return None
    usd = {k: round(float(e['pricing'][f]) * 1e6 * fee, 5) for k, f in (('pin', 'prompt'), ('pcache', 'input_cache_read'), ('pout', 'completion')) if float(e['pricing'].get(f) or 0) > 0}
    quant = e.get('quantization')
    return {'region': region, **usd, 'via': e['provider_name'] + (f' {quant.upper()}' if quant and quant != 'unknown' else ''), 'slug': slug}


def main():
    known = {m.lower(): m for m in model_ids()}
    rows = get_json('https://openrouter.ai/api/v1/models', tries=3, headers=AGENT)['data']
    slugs = {}
    for m in rows:
        mid = known.get((m.get('hugging_face_id') or '').lower())
        if mid and ':' not in m['id']:
            slugs.setdefault(mid, m['id'])
    jobs = {(slug, region): mid for mid, slug in slugs.items() for region in HOSTS}
    old = json.load(open(OUT)) if os.path.exists(OUT) else {'models': {}}
    out, failed = {}, 0
    for job, r in each(one, jobs):
        if isinstance(r, Exception):
            failed += 1  # keeps its last known price, with the date of that price
            out.setdefault(jobs[job], []).extend({'date': old['date'], **x} for x in old['models'].get(jobs[job], []) if x['region'] == job[1])
        elif r:
            out.setdefault(jobs[job], []).append(r)
    if len(slugs) < 20 or failed > len(jobs) * 0.2:
        raise ValueError(f'{len(slugs)} models, {failed} requests failed')
    if failed:
        problem(f'{failed} of {len(jobs)} OpenRouter requests failed, the last known prices are kept.')
    out = {mid: found for mid, found in out.items() if found}
    json.dump({'date': datetime.date.today().isoformat(), 'models': dict(sorted(out.items()))}, open(OUT, 'w'), indent=1, ensure_ascii=False)
    print(f'openrouter: {len(out)} models, {sum(map(len, out.values()))} prices, {failed} requests failed')


if __name__ == '__main__':
    try:
        main()
    except FETCH_ERRORS as e:
        problem(f'OpenRouter prices not updated ({e.__class__.__name__}: {e}), the previous ones are kept.')
