"""Prices of catalog models at OpenRouter -> data/openrouter.json, added to the hosted APIs by the build.
Uses only the two documented public endpoints (models, model endpoints), once per refresh. Every model gets at most two rows:
the cheapest reliable provider and the cheapest one within EU routing. Prices include the fee for buying credits.
The same answers also describe how other providers in the calculator run the model (precision, context, longest answer); kept in `specs`.
To switch OpenRouter off, delete data/openrouter.json and remove this script from the Makefile.
Usage: python3 scripts/fetch_openrouter.py"""
import datetime, json, os, re
from common import DATA, FETCH_ERRORS, each, get_json, model_ids, problem

OUT = os.path.join(DATA, 'openrouter.json')
AGENT = {'User-Agent': 'ai-calculator (+https://github.com/romansklenar/ai-calculator)'}
HOSTS = {'': ('openrouter.ai', 1.055), 'EU': ('eu.openrouter.ai', 1.08)}  # fee for card payments, fee of the Business plan needed for EU routing
SPECIAL = {'spot', 'flex', 'batch', 'free', 'fast', 'prime', 'contributor'}  # no guarantee, slower, faster or conditional tiers
# providers with rows of their own in data/hardware.base.json and their names at OpenRouter
DIRECT = {'Amazon Bedrock': 'Amazon Bedrock', 'Azure': 'Microsoft Foundry', 'Cerebras': 'Cerebras', 'DeepInfra': 'DeepInfra', 'DigitalOcean': 'DigitalOcean Serverless Inference',
          'Fireworks': 'Fireworks AI', 'Google': 'Google Vertex AI', 'Groq': 'Groq', 'Mistral': 'Mistral AI Studio'}
OTHER_TIERS = SPECIAL | {'priority', 'turbo', 'ultrafast'}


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


def spec(e):
    """How the provider runs the model. 80 or 90 % of the context as the longest answer is a default of OpenRouter, not a limit of the provider."""
    ctx, out, quant = e.get('context_length') or 0, e.get('max_completion_tokens') or 0, e.get('quantization')
    found = {'quant': quant.upper() if quant and quant != 'unknown' else None, 'ctx': ctx, 'out': 0 if out in (int(ctx * 0.8), int(ctx * 0.9)) else out}
    return {k: v for k, v in found.items() if v}


def direct(endpoints):
    """{provider: spec} of the ordinary tier of the providers in DIRECT."""
    out = {}
    for e in endpoints:
        name = DIRECT.get(e['provider_name'])
        if name and not e.get('service_tier') and not OTHER_TIERS & set(e['tag'].split('/')) and spec(e):
            out.setdefault(name, spec(e))
    return out


def one(job):
    slug, region = job
    host, fee = HOSTS[region]
    try:
        endpoints = get_json(f'https://{host}/api/v1/models/{slug}/endpoints', tries=3, headers=AGENT)['data']['endpoints']
        e, specs = cheapest(endpoints), {} if region else direct(endpoints)
    except FETCH_ERRORS as err:
        return err
    if not e:
        return None, specs
    usd = {k: round(float(e['pricing'][f]) * 1e6 * fee, 5) for k, f in (('pin', 'prompt'), ('pcache', 'input_cache_read'), ('pout', 'completion')) if float(e['pricing'].get(f) or 0) > 0}
    return {'region': region, **usd, **spec(e), 'via': e['provider_name'], 'slug': slug}, specs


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
    out, specs, failed = {}, {}, 0
    for job, r in each(one, jobs):
        if isinstance(r, Exception):
            failed += 1  # keeps its last known price, with the date of that price
            out.setdefault(jobs[job], []).extend({'date': old['date'], **x} for x in old['models'].get(jobs[job], []) if x['region'] == job[1])
            if not job[1]:
                specs.update({k: v for k, v in old.get('specs', {}).items() if k == jobs[job]})
            continue
        row, found = r
        if row:
            out.setdefault(jobs[job], []).append(row)
        if found:
            specs[jobs[job]] = found
    if len(slugs) < 20 or failed > len(jobs) * 0.2:
        raise ValueError(f'{len(slugs)} models, {failed} requests failed')
    if failed:
        problem(f'{failed} of {len(jobs)} OpenRouter requests failed, the last known prices are kept.')
    out = {mid: found for mid, found in out.items() if found}
    json.dump({'date': datetime.date.today().isoformat(), 'models': dict(sorted(out.items())), 'specs': dict(sorted(specs.items()))}, open(OUT, 'w'), indent=1, ensure_ascii=False)
    print(f'openrouter: {len(out)} models, {sum(map(len, out.values()))} prices, {failed} requests failed')


if __name__ == '__main__':
    try:
        main()
    except FETCH_ERRORS as e:
        problem(f'OpenRouter prices not updated ({e.__class__.__name__}: {e}), the previous ones are kept.')
