# AI Hardware Calculator

**What hardware do you need to run an open-weight LLM, how fast will it be, and what will it cost?**

Pick a model from Hugging Face, set the quantization, context length, number of concurrent users and your target speed. The calculator works out the memory requirement from the model's `config.json`, estimates generation speed (calibrated against published llama.cpp and MLX benchmarks) and compares owned hardware with cloud rentals and hosted APIs, including the software stack and ready-to-run commands.

**Live:** https://romansklenar.github.io/ai-hardware-calculator/ · The UI is in Czech, prices are in CZK (converted at Czech National Bank rates).

![Calculation for Qwen4-35B-A3B: 38 GB of memory, breakdown of weights and KV cache, and the cheapest owned, rented and hosted options](docs/screenshot-calculation.jpg)

## Features

- **Model selection by requirements.** 86 preloaded models (the 50 most popular on Hugging Face plus a curated list) with filters for context length, image input, tool calling, reasoning, MoE, license and memory budget, sorted by the [Epoch Capabilities Index](https://epoch.ai/benchmarks) or [LMArena](https://lmarena.ai) Elo. Outside the claude.ai sandbox the search also covers all of Hugging Face live.
- **Accurate memory model.** Weights use the actual file sizes of GGUF, MLX, FP8, AWQ and NVFP4 quantizations on Hugging Face. The KV cache only counts layers that need it: full attention, sliding windows, linear attention (Gated DeltaNet, KDA, Mamba), MLA latents and DeepSeek V4 compression are all handled from the config. MoE models need memory for all experts but run at the speed of the active ones.
- **Calibrated speed estimates.** Generation speed is modelled as memory-bandwidth bound with per-layer overhead, fitted to 10 published benchmarks (mean error 5 % on that data). A colour meter shows whether each option meets your target tokens per second, together with time to first token.
- **Hardware and prices** across 124 options with region flags (🇪🇺 🇺🇸 🇨🇦 🇬🇧) and filters for region, purchase budget and speed:
  - owned: Apple Mac mini, Mac Studio and MacBook Pro (apple.com/cz), PCs with GeForce and RTX PRO GPUs, NVIDIA GB10 (DGX Spark), AMD Ryzen AI Max+ 395, multi-machine clusters;
  - rented: Hetzner, OVHcloud, Google Cloud (GPU and TPU), AWS, Azure, DigitalOcean;
  - hosted APIs: Hetzner Inference API, Amazon Bedrock, Microsoft Foundry, DigitalOcean Serverless Inference, OVHcloud AI Endpoints.
- **Monthly cost and cost per million tokens,** including amortization, electricity, utilization and VAT settings.
- **Software requirements and commands** for the selected machine: vLLM / SGLang on NVIDIA and AMD ROCm, llama.cpp with MoE offload, MLX and Ollama on Mac, vLLM on TPU and Inferentia, with links to the actual quantized repositories.

| Hardware comparison | Model selection |
|---|---|
| ![Hardware table with speed meters, monthly cost and cost per million tokens](docs/screenshot-hardware.jpg) | ![Model table sorted by the Epoch Capabilities Index with capability tags](docs/screenshot-models.jpg) |

## How it works

| Step | Source |
|---|---|
| Model architecture | `config.json` from Hugging Face (or Mistral's native `params.json` when a repo has none), sanitized and normalized in `site/engine.js` |
| Parameter counts, quantized file sizes | Hugging Face API (`safetensors` metadata, `base_model:quantized` repositories) |
| Capabilities (tools, reasoning) | chat templates of each model |
| Quality indicators | Epoch Capabilities Index and LMArena leaderboard (both CC-BY 4.0) |
| Speed calibration | published llama.cpp / MLX benchmarks in `data/benchmarks.json` |
| Hardware specs and prices | vendor datasheets and price lists, snapshots in `data/hardware.base.json` |
| Exchange rates | Czech National Bank daily rates |

All sources and their dates are listed on the page. Estimates are indicative; verify on the target hardware before buying.

## Project structure

| Path | Contents |
|---|---|
| `site/` | static page (`index.html`, `app.js`), compute engine (`engine.js`) and built data (`catalog.json`, `hardware.json`, `benchmarks.json`) |
| `scripts/` | data fetching (Hugging Face, Epoch AI, LMArena, CNB), build and calibration |
| `data/` | source data: hardware price lists, calibration benchmarks, fetched intermediates |
| `.github/workflows/pages.yml` | weekly data refresh and deployment to GitHub Pages |

## Usage

Tool versions are pinned in `mise.toml` (Python 3.13.18, Node.js 24.24.0) and locked in `mise.lock`; run `mise install` once and `make` uses them through `mise exec`. The scripts use only the standard libraries, so there are no package dependencies.

```sh
make help       # list targets
make refresh    # fetch models, quantizations, benchmarks and rates, build data and recalibrate
make build      # build site/ from data/ only
make check      # syntax check
python3 -m http.server -d site 8000   # local preview at http://localhost:8000
```

The optional `HF_TOKEN` environment variable raises Hugging Face API rate limits.

## Automatic updates

GitHub Actions runs `make refresh` every Monday, commits the refreshed data and deploys the site to GitHub Pages (also on every push to `main`). The job is capped at 40 minutes and uses the `HF_TOKEN` repository secret.

Prices of hardware and cloud instances are snapshots that are updated manually in `data/hardware.base.json`; the claude.ai version of the calculator can additionally refresh prices via web search.
