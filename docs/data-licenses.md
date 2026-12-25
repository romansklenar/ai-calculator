# Licenses of the measurements

The MIT license of this repository covers its code. The published measurements in [`data/benchmarks.json`](../data/benchmarks.json) and
[`data/serving.json`](../data/serving.json) (also built into `site/benchmarks.json`) keep the terms of their authors. Every series links its source in `src`.

| Source | Terms |
|---|---|
| [kyuz0/amd-strix-halo-toolboxes](https://github.com/kyuz0/amd-strix-halo-toolboxes) (Strix Halo) | [Apache 2.0](licenses/Apache-2.0.txt); use in this project confirmed by the author in [issue #141](https://github.com/kyuz0/amd-strix-halo-toolboxes/issues/141) on 2026-12-24 |
| [kyuz0/strixhalo-homelab](https://github.com/kyuz0/strixhalo-homelab) | one cited series; the repository has no license of its own |
| Spheron gpu-benchmarks, Radiance rtx-pro-6000-4gpu-llm-serving-benchmark, khadim-hussain llama-bench-consumer-gpus | CC BY 4.0 |
| radeonrun, dual-radeon-vllm | MIT |
| [InferenceX](https://inferencex.semianalysis.com/) (SemiAnalysis) | its app declares the data Apache 2.0 with attribution; confirmation requested in [issue #5989](https://github.com/SemiAnalysisAI/InferenceX/issues/5989) |
| NVIDIA NIM documentation and other pages | single cited results |

**Changes:** selected results were converted to the JSON format described in [calibration.md](calibration.md#7-adding-a-measurement). Units, model
names and quantization names were unified, repeated runs may be merged, and InferenceX prompt and answer lengths are the real averages
(0.9 × nominal). The measured speeds themselves were not altered.

When you add a source, add its terms here. If an author asks for removal, delete the series and run `make calibrate build check`.
