# Licenses of the measurements

The MIT license of this repository covers its code. The published measurements in [`data/benchmarks.json`](../data/benchmarks.json) and
[`data/serving.json`](../data/serving.json) (also built into `site/benchmarks.json`) keep the terms of their authors. Every series links its source in `src`.

| Source | Terms |
|---|---|
| [kyuz0/amd-strix-halo-toolboxes](https://github.com/kyuz0/amd-strix-halo-toolboxes) (Strix Halo) | [Apache 2.0](licenses/Apache-2.0.txt); use in this project confirmed by the author in [issue #141](https://github.com/kyuz0/amd-strix-halo-toolboxes/issues/141) on 2026-12-24 |
| [kyuz0/strixhalo-homelab](https://github.com/kyuz0/strixhalo-homelab) | one cited series; the repository has no license of its own |
| Spheron gpu-benchmarks, Radiance rtx-pro-6000-4gpu-llm-serving-benchmark, khadim-hussain llama-bench-consumer-gpus | CC BY 4.0 |
| [Pratik Gandhi](https://huggingface.co/pratikgx), benchmark datasets of Mac mini M5 Pro and MacBook Pro M5 Max | CC BY 4.0 |
| [omlx-m1-max-benchmark](https://github.com/mahirfatih/omlx-m1-max-benchmark) (M1 Max), [Alzeo](https://github.com/hasso5703/alzeo) (DGX Spark) | MIT |
| [ThinkingCap-Qwen4-35B-A3B-NVFP4](https://huggingface.co/bottlecapai/ThinkingCap-Qwen4-35B-A3B-NVFP4) model card (BottleCap AI) | Apache 2.0 |
| radeonrun (Strix Halo, Radeon AI PRO R9700), dual-radeon-vllm | MIT |
| [InferenceX](https://inferencex.semianalysis.com/) (SemiAnalysis) | [Apache 2.0](licenses/Apache-2.0.txt); reuse with credits confirmed by the project in [issue #5989](https://github.com/SemiAnalysisAI/InferenceX/issues/5989#issuecomment-8112194001) on 2026-12-27 |
| NVIDIA NIM documentation and other pages | single cited results |

Results of quantized models in `data/quality.json` come from [terminal-bench-mini](https://github.com/kyuz0/terminal-bench-mini) by Donato Capitella,
[Apache 2.0](licenses/Apache-2.0.txt): finished runs of models in the catalog, with the format reduced to the size of most weights.

**Changes:** selected results were converted to the JSON format described in [calibration.md](calibration.md#7-adding-a-measurement). Units, model
names and quantization names were unified, repeated runs may be merged, and InferenceX prompt and answer lengths are the real averages
(0.9 × nominal). The measured speeds themselves were not altered.

When you add a source, add its terms here. If an author asks for removal, delete the series and run `make calibrate build check`.
