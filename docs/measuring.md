# Measuring long prompts on a rented GPU

Almost all published prompt speeds of vLLM and SGLang belong to prompts of about 8,000 tokens. One session on a rented card fills the
gap up to 120,000 tokens. `data/serving.json` is for vLLM and SGLang; results of llama.cpp belong to `data/benchmarks.json` in its format. The script needs only Python and a running server; it has been tried against a mock server, not on a GPU yet.

1. Rent a machine with one GPU listed under `gpus` in [`data/serving.json`](../data/serving.json), e.g. RTX PRO 6000 (96 GB). On Google Cloud it is
   `g4-standard-48` (Netherlands, `europe-west4`; a new project may need a GPU quota first) and the card is called `RTX PRO 6000 Server Edition`. Allow
   about 3 hours including the model download, and note the price per hour. **You pay until you delete the machine and its disk.**
2. Start a stable release of the server, only for this machine:

   ```bash
   vllm serve Qwen/Qwen4-35B-A3B-FP8 --host 127.0.0.1 --port 8000 --max-model-len 131072
   ```

   Check the [recipe](https://recipes.vllm.ai/Qwen/Qwen4-35B-A3B.md) first: in December 2026 it asked for vLLM 0.36.0, which was not released yet, and one of its
   variants switches on a 4-bit KV cache and speculative decoding. Use neither here; when the KV cache is not 16-bit, say so with `--kv` in the next step.
   Write down `vllm --version` and the whole command.
3. Copy [`scripts/measure_prompts.py`](../scripts/measure_prompts.py) there and run it, with nothing else using the server:

   ```bash
   python3 measure_prompts.py --model Qwen/Qwen4-35B-A3B --served Qwen/Qwen4-35B-A3B-FP8 --gpu "RTX PRO 6000 Server Edition" --quant fp8 \
     --engine "vLLM 0.36.0" --cached 0.85 --src https://example.com/result > result.json
   ```

   `--cached 0.85` also sends each prompt with a new ending and stores in `cached` how long the first token takes when 85 % of it repeats.
   The prompts are random tokens, so this run cannot judge quality. Test quality on real documents with the same model files, engine and settings.
4. Download `result.json`, then delete the machine and its disk.
5. Append the series to `data/serving.json`, `src` should be a public URL with the result. Run `make calibrate build check` and compare
   the held-out error before and after ([how the calibration works](calibration.md)).
