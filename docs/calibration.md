# How the speed calibration works

The calculator predicts tokens per second from hardware specifications and the model architecture. The formulas come from
how inference works; **calibration** finds the few coefficients that specifications do not reveal, such as what share of the
memory bandwidth a server really uses. It is fitted to published measurements, nothing is measured by this project.

- Formulas: `perf()` in [`site/engine.js`](../site/engine.js)
- Fitting and validation: [`scripts/calibrate.js`](../scripts/calibrate.js) (`make calibrate`, also part of the weekly refresh)
- Measurements: [`data/benchmarks.json`](../data/benchmarks.json) (llama.cpp, MLX) and [`data/serving.json`](../data/serving.json) (vLLM, SGLang, TensorRT-LLM), each with its source URL
- Result: `data/calibration.json`, embedded into `site/hardware.json` by the build. Accuracy per series: `site/benchmarks.json`

## 1. The formula

One decode step produces one token for each of the `N` users served at once:

```
step(N) = weights read / (bandwidth · eff)
        + layers · lay + MoE layers · moeLay + linear-attention layers · linLay + layers with MLA or compressed attention · mlaLay + sparse-attention layers · dsaLay
        + N · ( KV cache / (bandwidth · kvEff) + attention FLOPs / (TFLOPS · attD) + 2 · active parameters / (TFLOPS · tok) )
        + GPU synchronization
```

- **Weights read** are shared by the whole batch, which is why more users raise the total throughput. For MoE models it is the
  active part plus `phi` × the additional experts touched by `N` users, `1 − (1 − k/E)^(N^0.95)`.
- **Looped transformers** (GLM-5.4) run a block of layers several times: weights read, layer overheads and FLOPs count every pass, the
  memory for weights does not change. The repeated passes read the KV cache of the first one and keep only a short window of their own.
- **Prompt processing** per token = `2 · active / (TFLOPS · fl · moeF)` + attention FLOPs at the average depth `· mlaE / (TFLOPS · attE)` (`mlaE` only with MLA or compressed attention).
  The attention part grows with the prompt, so long prompts are slower than proportional. `active` are the parameters used for input, which
  some models (DeepSeek V4.1 Flash) state separately, times the number of passes of a looped model. With several GPUs in `vllm`, TFLOPS shrink by `tpC` and `tpP` per doubling.
- **Total throughput** = `N / (step(N) + N · prompt time / answer length)`: a busy server also processes the prompts of the others.
- **Active users** are limited by memory: `(usable memory − weights − reserve) / KV cache per user`. The rest waits in a queue.
- **Several GPUs:** a model that fits on one GPU may run as an independent copy on each. The layout with the higher total speed is used, also when the copies
  hold fewer users at once than one model split across the GPUs. Copies with several users per GPU are calculated from one GPU, no published measurement covers them.
  An n-gram table leaves a GPU for the system RAM when its memory is short; with copies only if the RAM holds one table for each of them.

## 2. Classes: which coefficients apply

The same GPU behaves differently under different software, so every class has its own set of coefficients.

| Class | Applies to |
|---|---|
| `vllm` | vLLM, SGLang, TensorRT-LLM: BF16, FP8, NVFP4, AWQ and native formats on discrete GPUs |
| `gpu` | llama.cpp (GGUF) on NVIDIA GPUs, also with a model partly offloaded to RAM (every machine keeps its class then) |
| `radeon` | llama.cpp on Radeon cards (measured on the Radeon AI PRO R9700, one and two cards) |
| `unified` | NVIDIA GB10 machines (DGX Spark and its OEM variants) |
| `unifiedAmd` | AMD Strix Halo |
| `apple` | Macs with llama.cpp or MLX |
| `tpu` | TPU and Inferentia: **not calibrated**, default values only |

`engineOf()` selects `vllm` or llama.cpp / MLX from the quantization and the hardware.

## 3. Coefficients

| Name | Meaning |
|---|---|
| `eff`, `kvEff` | share of the memory bandwidth used when reading weights and KV cache |
| `lay`, `moeLay`, `linLay`, `mlaLay` | fixed overhead per layer, and extra per MoE, linear-attention and MLA layer (ms) |
| `range`, `rangeMulti` | interval that contained 80 % of the measurements, as multiples of the estimate, for one and for several users |
| `rangePrompt` | the same interval for the speed of prompt processing; shown under the time to the first token |
| `attD`, `tok` | compute efficiency of attention and of the weights during generation |
| `phi` | relative cost of additional experts in a MoE batch |
| `fl`, `moeF`, `attE` | compute efficiency of prompt processing, its reduction for MoE, and of attention in prompts |
| `nv`, `pcie` | synchronization between GPUs over NVLink / PCIe (ms per layer) |
| `nvN`, `pcieN` | the same per layer and user |
| `tpC` | compute efficiency per doubling of the number of GPUs |
| `amdMoe` | relative MoE speed of AMD MI300X / MI325X |
| `amdNew` | relative speed of AMD MI350X / MI355X |
| `radeon` | relative speed of Radeon cards with vLLM and SGLang |
| `dsaLay` | ms per layer with sparse attention (DSA: GLM-5, DeepSeek V3.2 / V4) |
| `tpP` | compute efficiency of prompt processing per doubling of GPUs |
| `mlaE` | cost of prompt attention in models with MLA or compressed attention (all classes) |

The rows from `nv` to `tpP` are fitted only in `vllm`. Constants that are not fitted: `beta` 0.95 (independence of users in
expert selection), `ppEff` 0.8 (cluster of machines that pass layers on), `TP_UNITS` 0.75 (linked GB10 machines with vLLM formats: speed
grows with units^0.75), `TP_MAC` 0.8 / 0.5 (linked Macs, below), `SPEC` (speculative decoding) and `cpuEff` 0.55 (RAM bandwidth when offloading).

## 4. Fitting

1. For every measurement the engine predicts the speed for the same model, quantization, context and number of users.
2. The error is the logarithm of predicted / measured, so 2× too fast and 2× too slow count the same. Above about 50 % it counts
   linearly, so a single odd measurement cannot bend the result.
3. Every setup (one model on one machine with one engine and prompt length) from `data/serving.json` has the same weight, however many points or series it has; in `data/benchmarks.json` every series has the same weight. Prompt speeds of the `vllm` class count half each.
4. Weak priors keep coefficients near plausible values where there are few data.
5. A Nelder-Mead search with restarts minimizes the sum. The result is deterministic. On a desktop it uses two low-priority threads and takes a few minutes; in CI it uses all cores.

## 5. Validation

Errors on the data used for fitting would be too optimistic. The published numbers are therefore **cross-validated**: each model is
left out, the coefficients are fitted on the others, and the model is then predicted. The same is done for each piece of hardware
(`genNewHw`). `make check` fails when the error exceeds a limit, which also guards the weekly refresh.

The 10th and 90th percentile of measured / predicted from this test give the interval shown under the speed for one user (and as a tooltip of the total speed). TPU, Inferentia and offloading have none.

An independent check in December 2026, before the data were added to the calibration: 352 measurements of Macs had a mean error of
22 % (median ratio 0.99); 199 of GPUs, GB10 and Strix Halo with stock engines 29 % (22 % on GB10, 42 % on Strix Halo). Heavily
modified engines differ much more and are not covered.

The page shows the **median** error first and the mean per class next to it: a few extremes raise the mean of `vllm` prompts to
40 %, while half of them are within about 24 %. The largest one, DeepSeek V4 Pro on H200, is a real result (two engines agree) and stays in.

In December 2026 the serving data were cleaned: 27 InferenceX series had been entered twice under different prompt lengths, its lengths are
now the real averages (0.9 × nominal), and 5 series from development builds gave way to stable releases of the same configuration.
This corrected the count of measurements; on the same points the prompt error did not change beyond noise (mean 40 → 42 %, median 27 → 26 %).

Speculative decoding (`SPEC` in the engine) is a separate multiplier from published pairs with and without it, one for heads trained with the model
(MTP) and one for block drafters (DFlash2), each for dense and for MoE models. Every source and model has the same weight, however many pairs it lists:

| Method | Dense: gain, users | MoE: gain, users | Pairs | Sources |
|---|---|---|---|---|
| MTP | 1.1, 10 | 0.4, 3 | 197 | 29 |
| DFlash2 | 1.9, 10 | 0.7, 1 | 77 | 11 |

Speed × (1 + gain / (1 + (N − 1) / users)). DFlash2 on dense models rests on two sources. How it fades there is unclear: the gain of
Muse Glimmer 1.5 is gone at 8 users, while the first DFlash on Muse Glimmer still gives 3× and Qwen3.8 27B on DGX Spark about 2.6× (Alzeo, against our
estimate without drafts), so the fading of MTP is used. Drafters are measured mostly on
code, reasoning and mixed prompts; free prose gains less.

A third source since then, [Muse Glimmer 1.5 on M5 Pro](https://huggingface.co/datasets/pratikgx/muse-glimmer-15-30b-m5-pro-mac-mini-bench) in llama.cpp, shows how
little it may be: 1.3× at 512 tokens, 0.8× from 4,000 (filler text, 10-20 % of drafts accepted). [Qwen3.8 27B in TensorFold](https://huggingface.co/datasets/pratikgx/qwen3.8-27b-tensorfold-1.3.5-m5-pro-mac-mini-bench)
on the same Mac gives 2.5-3.5× in chat prompts, so the constant stays; the page tells the reader to measure on their own data.

**Linked Macs** (`TP_MAC`): with Thunderbolt 5 and RDMA (macOS 26.2, M4 Pro / Max, M3 Ultra and newer) MLX splits every layer. Bandwidth and compute grow
with units^0.8 for dense and units^0.5 for MoE models, chosen so that the whole estimate matches the measurements on M5 Ultra (speed-up of generation):

| Model | 2 Macs | 4 Macs | Source |
|---|---|---|---|
| Qwen3.8 27B, BF16 | 1.69 | 2.58 | [Apple](https://machinelearning.apple.com/research/mlx-distributed-inference) |
| Mistral Medium 3.5 128B, FP8 | 1.78 | 3.03 | Apple |
| GLM-5.3, 4-bit, 73K prompt | 1.27 | 1.50 | [Heretik](https://heretik.io/best-local-llm-512gb-m5-ultra-part-1/) |
| DeepSeek V4.1 Flash | 1.25 | – | Heretik (one machine in another engine) |

There is no measurement of other chips or of three Macs: they get the same gain, are marked as a guess and their interval reaches down to the speed without it. mlx-lm divides both the attention heads and the KV heads among the machines (few KV heads are
repeated), so three Macs work only for some models. Everything else, GGUF sizes and Macs with Thunderbolt 4 (M6), passes layers on (`ppEff`).

**Sparse attention** (DSA, Qwen Sparse Attention: a small indexer picks 2,048 tokens): in the `vllm` class generation and prompts read only the selected tokens.
In a comparison on all data this lowered the error of these models above 16,000 tokens from 0.55 to 0.21 (generation, 3 points only) and from 0.34 to 0.17 (prompts, 9 points; mean absolute log
error). On Macs it made things worse (0.39 to 0.54), because it depends on the engine: Qwen4 in MLX profits (M5 Pro at 128K: 53 tok/s, estimate without it 35), Qwen3.8 Flash Next in
llama.cpp slows down even more than a full attention would. Macs are therefore estimated without it and the page says so. The repeated
passes of GLM-5.4 are assumed to read the selected tokens too (not measured).

The n-gram table of some models may stay on the SSD of a Mac (`SSD_TABLE` 0.95): generation 4-8 % slower in two tests with the table in memory and on
the SSD on the same machine ([M5 Pro](https://vogella.com/blog/using-and-optimizing-qwen4-35b-a3b/), [M4 Max](https://huggingface.co/tc3oliver/Qwen4-35B-A3B-oQ3.5h-hc8-mtp)),
prompts unchanged. Other tests of the table alone give 1-8 %, among them one on a Mac with 32 GB ([M2 Pro](https://github.com/incoai/splash/issues/958),
Splash, 6-8 % of the time spent on reading). The warning of oMLX about 2.5× slower generation rests on one test from September 2026
([PR 3299](https://github.com/jundot/omlx/pull/3299)), before three speed-ups of the reading.

A Mac whose memory is nearly full may slow down 4-10×, whether the table is on the SSD or not: the memory of the GPU can no longer stay resident
([M2 Max 32 GB](https://github.com/jundot/omlx/issues/5996), 69 → 12 tok/s). The estimate does not include this, the page warns above 90 % of the
memory that macOS gives the GPU by default, also when the limit is raised.
Nobody has measured the table in memory and on the SSD on one Mac that is short of memory. Experts streamed from the SSD (oMLX on 16-24 GB) are about
3× slower and not calculated.

The current accuracy is printed by `make calibrate` and shown on the page under "Ověření odhadu proti publikovaným benchmarkům".

## 6. Limits

- Weak data: Strix Halo, several GPUs over PCIe (RTX 3090 / 4090 mostly), MoE models on AMD MI300X / MI325X. Few llama.cpp
  measurements with several users on discrete GPUs, no data for TPU and Inferentia.
- `radeon`: the source has no separate prompt speeds, so prompts are fitted together with the generation and have no interval. Vulkan and ROCm builds
  of llama.cpp differ up to 1.7×. Runs of llama.cpp on four cards are left out: passing layers between cards slows them down, which the model ignores.
- Latency of a burst (`ttftMax`) is derived from the formula, not calibrated.
- Prompts of the `vllm` class are measured mostly around 8,000 tokens; longer ones come from one model on one card. [How to measure more](measuring.md).
- New engine versions get faster; measurements age. When a newer measurement of the same model, machine and engine is available, replace the
  old one instead of adding to it. Series without `date` were collected before December 2026.

Sources: every series links its own, their terms are listed in [Licenses of the measurements](data-licenses.md).
InferenceX results are updated by hand, a few requests at a time, through its [documented public API](https://inferencex.semianalysis.com/api). The site's `robots.txt`
keeps crawlers out of `/api/`, so nothing here fetches it on a schedule.

## 7. Adding a measurement

`data/benchmarks.json`, one object per series; `out` = answer length, only when the speed is wall clock including the prompt; `weight` below 1 for a series measured under doubtful conditions (the M5 Max runs on battery have 0.5); `runs` are `[context tokens, users, total generation tok/s, prompt tok/s or null]`.
`hw` is an id from `data/hardware.base.json`; for other machines use `"spec": {"name", "kind", "bw", "tf"}` instead.

Do not enter one run twice (a test checks `data/serving.json` where the time to the first token is given), and prefer a stable release to a nightly build of the same configuration.

`data/serving.json`, `runs` are `[users, total output tok/s, time to first token in s (optional)]`; `isl` / `osl` = input / output
length as really sent (InferenceX: 0.9 × nominal), `kv` = bytes per KV cache value, `steady` = every request had its own prompt. The GPU must be listed in `gpus`.

Prompt speeds of prompts under 1,500 tokens are ignored (`MIN_PROMPT`): a fixed start-up time dominates there. With `"chunk": 2048` the prompt speed is that
of 2,048 new tokens after the given context (llama-bench `-d`), not the average over the whole prompt. `date` is the day of the measurement.
Use stock builds of the engines only, not forks with custom kernels. With several users enter only sustained throughput: a short batch with
answers of different lengths ends with most places empty (why the 64-request results of ThinkingCap-Qwen4 are left out).

Use output tokens only (not input + output), a fixed number of concurrent requests and runs without speculative decoding. The model
must be in the catalog. Then run `make calibrate check` and compare the held-out error before and after.
