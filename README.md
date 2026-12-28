# AI Calculator

**Where to run an open-weight LLM: own hardware, rented GPUs or a hosted API? How fast will it be, and what will it cost?**

Pick a model from Hugging Face, set the quantization, context length, number of concurrent users and your target speed. The calculator works out the memory requirement from the model's `config.json`, estimates generation speed (calibrated against published llama.cpp, MLX and vLLM measurements) and compares owned hardware with cloud rentals and hosted APIs, including the software stack and ready-to-run commands.

**Live:** https://ai-kalkulacka.romansklenar.cz/ · The UI is in Czech, prices are in CZK (converted at Czech National Bank rates).

![Calculation for Qwen4-35B-A3B: required memory with a breakdown of weights and KV cache, and the cheapest owned, rented and hosted options](docs/screenshot-calculation.jpg)

## Features

- **Model selection by requirements.** More than 90 preloaded models (the 50 most popular on Hugging Face plus a curated list) with filters for context length, image input, tool calling, reasoning, MoE, license and memory budget, sorted by the [Epoch Capabilities Index](https://epoch.ai/benchmarks) or [LMArena](https://lmarena.ai) Elo. Outside the claude.ai sandbox the search also covers all of Hugging Face live.
- **Models for the machine you have.** Pick your hardware and the model table shows what runs on it, in which quantization and how fast: the most precise one that reaches the required speed. For some models it also shows how many terminal tasks they solved when quantized.
- **Side-by-side comparison** of up to 4 combinations of model, quantization and machine or hosted API under the same load, and one-click presets of typical loads.
- **Accurate memory model.** Weights use the actual file sizes of GGUF, MLX, FP8, AWQ and NVFP4 quantizations on Hugging Face. The KV cache only counts layers that need it: full attention, sliding windows, linear attention (Gated DeltaNet, KDA, Mamba), MLA latents and DeepSeek V4 compression are all handled from the config. MoE models need memory for all experts but run at the speed of the active ones.
- **Calibrated speed estimates, including many users.** Generation, prompt processing and queueing are modelled from memory bandwidth, compute, KV cache, attention cost and GPU interconnect, fitted to about 3,080 published measurements (56 models, 49 kinds of hardware, 1 to 1024 concurrent users) separately for vLLM-class servers and for llama.cpp / MLX. Speeds for one user and the time to the first token come with the interval that contained 80 % of the measurements (none for TPU, Inferentia and offloading, and none for the time to the first token on Radeon with llama.cpp, where there are no data). Cross-validated mean error on models the calibration never saw is 21 % for generation and 30 % for prompts (median 15 % and 21 %), more for unusual setups. Speculative decoding can be switched on.
- **Shareable links.** *Sdílet nastavení* copies a link with the selected model, machine and all changed inputs, e.g. [`?model=Qwen/Qwen4-35B-A3B&users=8&hw=own-rtx5090`](https://ai-kalkulacka.romansklenar.cz/?model=Qwen/Qwen4-35B-A3B&users=8&hw=own-rtx5090). Parameters are the ids of the form fields, so links can be written by hand. Pasted models and very long links are compressed into `?s=…` in the browser, no external shortener is involved (`site/share.js`).
- **Where the limit is.** For the selected machine: how much of the memory the model takes, how many users fit next to it, and how speed and waiting change behind that point.
- **Payback.** Monthly cost by volume (chart): from how many requests per day owned hardware beats renting and hosted APIs. Requests per day give the token volume, utilization and electricity (idle, generating, reading prompts) of every machine, and whether it copes with the busiest hour. Clouds with a 1- or 3-year commitment, API prices with cached input.
- **Hardware and prices** across more than 250 machines, instances and hosted APIs with region flags (🇪🇺 🇺🇸 🇨🇦 🇬🇧) and filters for region, purchase price, monthly cost, price per 1M tokens and speed:
  - owned: Apple Mac mini, Mac Studio and MacBook Pro (apple.com/cz), PCs with GeForce and RTX PRO GPUs, NVIDIA GB10 (DGX Spark), AMD Ryzen AI Max+ 395 and Radeon AI PRO R9700, multi-machine clusters;
  - rented: Hetzner, OVHcloud, Google Cloud (GPU and TPU), AWS, Azure, DigitalOcean;
  - hosted APIs: Amazon Bedrock, Microsoft Foundry, Google Vertex AI, Mistral, IONOS, STACKIT, OVHcloud, Hetzner, DigitalOcean, DeepInfra, Fireworks, Groq, Cerebras, OpenRouter (cheapest reliable offer, and within the EU). Every hosted model shows how the provider runs it: quantization, context and longest answer, or that the provider does not state it.
- **Monthly cost and cost per million tokens,** including amortization, electricity, utilization and VAT settings.
- **Software requirements and commands** for the selected machine: vLLM / SGLang on NVIDIA and AMD ROCm, llama.cpp with MoE offload, MLX and Ollama on Mac, vLLM on TPU and Inferentia, with links to the actual quantized repositories.

| Hardware and prices | Model selection |
|---|---|
| ![Hardware table with speed meters and intervals, time to the first token, monthly cost and cost per million tokens](docs/screenshot-hardware.jpg) | ![Model table sorted by the Epoch Capabilities Index with capability tags and memory needs](docs/screenshot-models.jpg) |

| Side-by-side comparison | Monthly cost by volume |
|---|---|
| ![Four combinations of a model with a hosted API, a Mac mini, a DGX Spark and a rented server](docs/screenshot-comparison.jpg) | ![Logarithmic chart of the monthly cost of an owned machine, a rental and an API by requests per day](docs/screenshot-costs.jpg) |

## How it works

| Step | Source |
|---|---|
| Model architecture | `config.json` from Hugging Face (or Mistral's native `params.json` when a repo has none), sanitized and normalized in `site/engine.js` |
| Parameter counts, quantized file sizes | Hugging Face API (`safetensors` metadata, `base_model:quantized` repositories) |
| Capabilities (tools, reasoning) | chat templates of each model |
| Quality indicators | Epoch Capabilities Index and LMArena leaderboard (both CC-BY 4.0); of quantized models Terminal-Bench-Local by Donato Capitella (Apache 2.0) |
| Speed calibration | published measurements of llama.cpp / MLX (`data/benchmarks.json`) and vLLM / SGLang / TensorRT-LLM (`data/serving.json`), cross-validated by `scripts/calibrate.js`; [how it works](docs/calibration.md) |
| Prices refreshed weekly | Apple CZ configurator; Azure Retail Prices API (VMs, Foundry); AWS price files (EC2, Bedrock); OVHcloud catalogs and AI Endpoints; Hetzner GEX servers and Inference API; Google Cloud VMs via [google-cloud-pricing-cost-calculator](https://github.com/Cyclenerd/google-cloud-pricing-cost-calculator) (Apache 2.0) and TPU; DigitalOcean GPU Droplets and Serverless Inference; price pages or public lists of Google Vertex AI, Mistral, IONOS, STACKIT, DeepInfra, Fireworks, Groq and Cerebras; commitments of AWS, Azure, Google Cloud, OVHcloud and DigitalOcean; complete machines from Senetic and HelloComp (`scripts/fetch_prices.py` → `data/prices.json`) |
| Prices maintained by hand | PCs with GeForce, RTX PRO and Strix Halo, a few NVIDIA GB10 machines, GLM 5.3 and 5.4 on Bedrock (`data/hardware.base.json`) |
| Hardware specs | vendor datasheets, in `data/hardware.base.json` |
| Exchange rates | Czech National Bank daily rates |

All sources and their dates are listed on the page. Estimates are indicative; verify on the target hardware before buying.

## Project structure

| Path | Contents |
|---|---|
| `site/` | static page (`index.html`, `app.js`), compute engine (`engine.js`), shareable links (`share.js`) and built data (`catalog.json`, `hardware.json`, `benchmarks.json`) |
| `scripts/` | data fetching (Hugging Face, Epoch AI, LMArena, CNB, hardware and cloud prices), build and calibration |
| `tests/` | tests of the compute engine against hand-computed values, run by `make check` and CI |
| `docs/` | [how the calibration works](docs/calibration.md), [how to measure long prompts](docs/measuring.md), [licenses of the measurements](docs/data-licenses.md), screenshots |
| `data/` | source data: hardware price lists, calibration benchmarks, fetched intermediates |
| `.github/workflows/pages.yml` | weekly data refresh and deployment to GitHub Pages |

## Usage

Tool versions are pinned in `mise.toml` (Python 3.13.18, Node.js 24.24.0) and locked in `mise.lock`; run `mise install` once and `make` uses them through `mise exec`. The scripts use only the standard libraries, so there are no package dependencies.

```sh
make help       # list targets
make refresh    # fetch models, quantizations, benchmarks, rates and prices, build data and recalibrate
make build      # build site/ from data/ (needs data/cfg, which is not in git: run make models first)
make prices     # fetch models, then hardware, cloud and hosted API prices
make check      # syntax check and engine tests
make screenshots  # retake docs/screenshot-*.jpg from the current site/ (needs Google Chrome)
python3 -m http.server -d site 8000   # local preview at http://localhost:8000
```

The optional `HF_TOKEN` environment variable raises Hugging Face API rate limits.

## Automatic updates

GitHub Actions runs `make refresh` every Monday, commits the refreshed data and deploys the site to GitHub Pages (also on every push to `main`). The deployed scripts and data carry a version in their addresses, so that browsers do not combine cached files of two deployments. A refresh takes one to two minutes: the sources are fetched in parallel, then the speed model is recalibrated. The job is capped at 20 minutes and uses the `HF_TOKEN` repository secret.

A model with implausible data (`scripts/check_model.js`) is left out instead of blocking the refresh. Left-out models, unavailable sources and failed runs are reported in a GitHub issue named *Data refresh problems*, which closes itself after a clean run; left-out models are also listed under the model table. The build stops when more than 10 % of the models fail.

More than 90 % of the prices are part of the refresh (see [how it works](#how-it-works)); a failing source keeps its last known prices and implausible changes are ignored. The optional `APPLE_PRICELIST_URL` secret points to a shared Airtable price list whose retail prices take precedence for matching Apple configurations. The remaining prices are snapshots maintained by hand in `data/hardware.base.json` and reported when they are older than 60 days; the claude.ai version of the calculator can additionally refresh prices via web search.

### Checked by hand

Two things about API providers have no complete machine-readable source. `make prices` reports a problem when the last check of either is older than 90 days.

**How they run a model** (quantization, context, longest answer) is kept in `data/api_specs.json`, for models listed in `api` in `data/hardware.base.json`. What is missing there is filled in from the OpenRouter endpoint list with every refresh. Read the `src` pages, write only what the provider states, leave out what it does not, and set `read` to the day of the check. Store an exact number as it is stated (128,000 stays 128,000); sizes written only as 128k, 256k or 1M are stored as 131,072, 262,144 and 1,048,576. The page shows both as 128k.

**How long ahead they announce the end of a model** is kept in `retire` in `data/hardware.base.json`:

1. Open the `src` page of every provider and compare the stated notice with `txt` (Czech, shown on the page). `own` and `others` tell a provider's own models from those of other authors.
2. Write what the provider states. If it states nothing, say so (*lhůta nenalezena*), with this year's experience if known.
3. Look for announced retirements of models we list, and remove those that have ended from `api`.
4. Set `read` to the day of the check, then run `make build check`.

## License

The code is released under the [MIT License](LICENSE). Data collected from third parties (model metadata, benchmark scores, published measurements, prices) remains subject to the terms of its sources; those of the measurements are [listed here](docs/data-licenses.md).
