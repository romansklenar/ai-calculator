#!/usr/bin/env python3
"""Measures prompt processing of a running vLLM or SGLang server, for data/serving.json.
It works with llama.cpp too, but those results belong to data/benchmarks.json, whose format differs.

Every prompt consists of new random token ids, so the prefix cache cannot help. With --cached the script also sends each
prompt again with a new ending, which shows what the prefix cache saves in agent work. Random tokens say nothing about quality, and the
generation speed includes the wait for the first token.

Usage: python3 scripts/measure_prompts.py --model Qwen/Qwen4-35B-A3B --gpu "RTX PRO 6000" --quant fp8 --engine "vLLM 0.36.0"
See docs/measuring.md for the whole procedure.
"""
import argparse, datetime, http.client, json, random, statistics, sys, time, urllib.request


def request(url, body):
    """Sends one streaming completion; returns (seconds to the first token, seconds in total, usage)."""
    req = urllib.request.Request(url + "/v1/completions", json.dumps(body).encode(), {"Content-Type": "application/json"})
    start, first, usage = time.perf_counter(), None, {}
    with urllib.request.urlopen(req, timeout=1800) as res:
        for line in res:
            if not line.startswith(b"data:") or line.strip() == b"data: [DONE]":
                continue
            event = json.loads(line[5:])
            if "error" in event:
                raise RuntimeError(event["error"])
            if event.get("choices") and first is None:
                first = time.perf_counter() - start
            usage = event.get("usage") or usage
    if first is None:
        raise RuntimeError("the server returned no token")
    return first, time.perf_counter() - start, usage


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--url", default="http://127.0.0.1:8000")
    ap.add_argument("--model", required=True, help="model id in the catalog")
    ap.add_argument("--served", help="model name on the server when it differs from --model")
    ap.add_argument("--gpu", required=True, help='key from "gpus" in data/serving.json')
    ap.add_argument("--n", type=int, default=1, help="number of GPUs")
    ap.add_argument("--quant", required=True, help="fp8, nvfp4, bf16, native, ...")
    ap.add_argument("--engine", required=True, help="engine and its exact version")
    ap.add_argument("--src", default="own measurement", help="URL where the result will be published")
    ap.add_argument("--kv", type=float, default=2, choices=[2, 1, 0.5], help="bytes per KV cache value the server uses: 16-bit, FP8 or 4-bit")
    ap.add_argument("--lengths", default="2000,8000,16000,32000,64000,120000")
    ap.add_argument("--out", type=int, default=256, help="answer length")
    ap.add_argument("--repeat", type=int, default=5)
    ap.add_argument("--cached", type=float, default=0, help="share of the prompt that repeats, e.g. 0.85")
    ap.add_argument("--vocab", type=int, default=50000, help="random token ids are taken from 1000 up to this number")
    a = ap.parse_args()
    if not 0 <= a.cached < 1:
        ap.error("--cached must be from 0 to 1")
    rnd = random.SystemRandom()
    tokens = lambda n: [rnd.randrange(1000, a.vocab) for _ in range(n)]
    body = lambda prompt: {"model": a.served or a.model, "prompt": prompt, "max_tokens": a.out, "temperature": 0,
                           "ignore_eos": True, "stream": True, "stream_options": {"include_usage": True}}
    request(a.url, body(tokens(2000)))  # warm-up: the first request compiles kernels

    def measure(length):
        cold, warm, speed = [], [], []
        for _ in range(a.repeat):
            prompt = tokens(length)
            ttft, total, usage = request(a.url, body(prompt))
            if usage.get("prompt_tokens") not in (None, length, length + 1):  # some servers add a start token
                raise RuntimeError(f"the server counted {usage['prompt_tokens']} prompt tokens instead of {length}")
            cold.append(ttft)
            speed.append(usage.get("completion_tokens", a.out) / total)
            if a.cached:
                keep = int(length * a.cached)
                warm.append(request(a.url, body(prompt[:keep] + tokens(length - keep)))[0])
        ttft = statistics.median(cold)
        note = f", {a.cached:.0%} repeated: {statistics.median(warm):.3f} s" if warm else ""
        print(f"{length:>7} tokens: first token {ttft:.3f} s ({min(cold):.3f}-{max(cold):.3f}), {length / ttft:,.0f} tok/s{note}", file=sys.stderr)
        return {"gpu": a.gpu, "n": a.n, "model": a.model, "q": a.quant, "kv": a.kv, "engine": a.engine, "isl": length, "osl": a.out,
                "src": a.src, "date": datetime.date.today().isoformat(), "runs": [[1, round(statistics.median(speed), 2), round(ttft, 5)]], "steady": True,
                **({"cached": [a.cached, round(statistics.median(warm), 5)]} if warm else {})}  # [repeated share, seconds to the first token]

    series, failed = [], False
    for length in map(int, a.lengths.split(",")):
        try:
            series.append(measure(length))
        except (OSError, http.client.HTTPException, RuntimeError, ValueError) as e:  # keep what has been measured, the GPU is paid by the hour
            failed = True
            print(f"{length:>7} tokens: failed ({e.__class__.__name__}: {e})", file=sys.stderr)
    print(json.dumps(series, indent=1))
    if failed:
        sys.exit("some lengths were not measured")


if __name__ == "__main__":
    main()
