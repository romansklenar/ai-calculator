"""Quality of models as they run at home, i.e. quantized -> data/quality.json.
Terminal-Bench-Local Core-19 by Donato Capitella (https://github.com/kyuz0/terminal-bench-mini, Apache 2.0): 19 programming and
administration tasks in a terminal, at most two attempts each, mostly a single run per setup. Usage: python3 scripts/fetch_quality.py"""
import json, os, re, sys
from common import DATA, FETCH_ERRORS, get_json, problem

URL = 'https://raw.githubusercontent.com/kyuz0/terminal-bench-mini/main/docs/data.json'
OUT = os.path.join(DATA, 'quality.json')
# name in the benchmark -> HF repository; None = no such model in the catalog, or a fine-tune
MODELS = {
    'DeepSeek-V4-Flash-0731': 'deepseek-ai/DeepSeek-V4-Flash-0731',
    'DeepSeek-V4.1-Flash': 'deepseek-ai/DeepSeek-V4.1-Flash',
    'DeepSeek-V4.1-Flash-1017': None,
    'DeepSeek-V4.1-Flash-1214': 'deepseek-ai/DeepSeek-V4.1-Flash-1214',
    'GLM-5.3-Flash': 'zai-org/GLM-5.3-Flash',
    'GLM 5.3 Flash': 'zai-org/GLM-5.3-Flash',
    'Inkling-2-Mini': 'thinkingmachines/Inkling-2-Mini',
    'MiMo-V2.6-Flash-RL': None,
    'Muse-Glimmer-30B': 'meta-models/Muse-Glimmer-30B',
    'NemoChonk-Flash-422B-A24B-Preview': 'mistralai/NemoChonk-Flash-422B-A24B-Preview',
    'Qwen3.6-27B': 'Qwen/Qwen3.6-27B',
    'Qwen3.6-35B-A3B': 'Qwen/Qwen3.6-35B-A3B',
    'Qwen3.8-27B': 'Qwen/Qwen3.8-27B',
    'Qwen3.8-Flash-Next': 'Qwen/Qwen3.8-Flash-Next',
    'Qwen4-35B-A3B': 'Qwen/Qwen4-35B-A3B',
    'Qwen4-35B-A3B-Ciru-MASTERCLASS': None,
}


def bits(quant):
    """Bits of most weights. Mixed formats name several sizes ('Q8_0-Q2_K', 'IQ2XXS-...-OutQ8'): the experts have the smallest one."""
    found = [int(d) for d in re.findall(r'(?:Q|HT|FP?|INT|W)(\d+)', quant) + re.findall(r'(\d+)-?bit', quant)] + [int(d) for d in re.findall(r'(\d)\.\d+bpw', quant)]
    return min(found, default=None)


def parse(data):
    """Returns ({model: [run]}, names missing in MODELS, formats without a known size). Unfinished runs and those formats are left out."""
    out, unknown, odd = {}, set(), set()
    for m in data['models']:
        if m['name'] not in MODELS:
            unknown.add(m['name'])
        if m['incomplete'] or not MODELS.get(m['name']):
            continue
        b = bits(m['quant'])
        if not b:
            odd.add(' '.join(m['quant'].split()))  # printed to the log: one line, so that it cannot start a workflow command
            continue
        out.setdefault(MODELS[m['name']], []).append({
            'bits': b, 'quant': m['quant'], 'engine': m['engine'], 'pass1': m['passAt1'], 'pass': m['passedWithinAttempts'], 'total': m['totalTasks'], 'date': m['exportedAt'][:10]})
    return {k: sorted(v, key=lambda r: (-r['bits'], r['date'])) for k, v in sorted(out.items())}, unknown, odd


if __name__ == '__main__':
    try:
        found, unknown, odd = parse(get_json(URL, tries=3))
        if len(found) < 5:
            raise ValueError(f'only {len(found)} models')
    except FETCH_ERRORS as e:
        problem(f'Quality of quantized models not updated ({e.__class__.__name__}: {e}), previous results kept.')
        sys.exit()
    if unknown:
        problem(f'New models in terminal-bench-mini, add them to MODELS in scripts/fetch_quality.py: {", ".join(sorted(unknown))}.')
    json.dump(found, open(OUT, 'w'), indent=1, ensure_ascii=False)
    print(f'quality: {len(found)} models, {sum(map(len, found.values()))} runs' + (f', left out formats of unknown size: {", ".join(sorted(odd))}' if odd else ''))
