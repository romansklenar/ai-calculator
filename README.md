# AI Hardware Calculator

Kalkulačka hardwaru pro provoz jazykových modelů (LLM) z Hugging Face. Z `config.json` modelu spočítá potřebnou paměť (váhy, KV cache s ohledem na MoE, MLA, sliding-window a lineární attention), odhadne rychlost generování kalibrovanou na publikovaných benchmarcích a porovná ceny vlastního hardwaru (Apple Mac, NVIDIA, AMD) i pronájmu (Hetzner, OVHcloud, Google Cloud, AWS, Azure, DigitalOcean) a hostovaných API. Ke každému stroji navrhne potřebný software a příkazy.

*A calculator that sizes hardware for running open-weight LLMs from Hugging Face: memory, calibrated speed estimates, owned vs. rented hardware costs and the software stack. The UI is in Czech.*

## Struktura

| Cesta | Obsah |
|---|---|
| `site/` | statická stránka (`index.html`, `app.js`, výpočetní jádro `engine.js`) a sestavená data (`catalog.json`, `hardware.json`, `benchmarks.json`) |
| `scripts/` | stahování dat z Hugging Face, Epoch AI, LMArena a ČNB, sestavení a kalibrace |
| `data/` | zdrojová data: ceníky hardwaru (`hardware.base.json`), benchmarky pro kalibraci, mezivýsledky stahování |
| `.github/workflows/pages.yml` | týdenní obnova dat a nasazení na GitHub Pages |

## Použití

```sh
make help       # přehled cílů
make refresh    # stáhne modely, kvantizace, benchmarky a kurzy, sestaví data a překalibruje
make build      # jen sestaví site/ z data/
make check      # kontrola syntaxe
python3 -m http.server -d site 8000   # lokální náhled na http://localhost:8000
```

Potřeba je Python 3.10+ a Node.js 20+, bez dalších závislostí. Volitelná proměnná `HF_TOKEN` zvýší limity API Hugging Face (v GitHub Actions jako secret).

## Data a zdroje

- Modely a velikosti kvantizací: [Hugging Face](https://huggingface.co) API
- Ukazatele kvality: [Epoch Capabilities Index](https://epoch.ai/benchmarks) a [LMArena](https://huggingface.co/datasets/lmarena-ai/leaderboard-dataset) (obojí CC-BY 4.0)
- Kurzy: [ČNB](https://www.cnb.cz)
- Ceny hardwaru: snímky ceníků výrobců a poskytovatelů (apple.com/cz, Hetzner, Google Cloud, AWS, Azure Retail Prices API, DigitalOcean, OVHcloud, Zboží.cz), zdroje jsou uvedené na stránce

Odhady jsou orientační, před nákupem je ověřte na cílovém hardwaru.
