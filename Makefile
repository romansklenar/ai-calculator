# AI Calculator: data refresh and site build (site/).
# Usage: make refresh   (full data refresh, run weekly by GitHub Actions)   ·   make help
# Python and Node come from mise.toml (exact versions, locked in mise.lock); without mise, fall back to the system ones.
MISE := $(shell command -v mise 2>/dev/null)
RUN  := $(if $(MISE),mise exec --,)
PY   ?= $(RUN) python3
NODE ?= $(RUN) node

.PHONY: help weekly refresh clean-problems data models repos meta bench rates prices build calibrate check screenshots publish

# claude.ai artifact the site is published to
ARTIFACT ?= 1d8f8528-a307-4d42-8242-3834d33e812f
SITE_FILES = index.html app.js engine.js share.js catalog.json hardware.json benchmarks.json

help:
	@echo "make weekly     refresh + check + publish to the claude.ai artifact (the weekly run is done by GitHub Actions)"
	@echo "make refresh    fetch models, quantizations, benchmarks, rates and prices, build data and recalibrate"
	@echo "make data       fetch only: models + repos + meta + bench + rates + prices"
	@echo "make models     50 most popular HF models + scripts/curated.txt -> data/cfg/"
	@echo "make repos      quantized repositories and file sizes -> data/repos.json"
	@echo "make meta       HF evalResults and capabilities from chat templates -> data/meta.json"
	@echo "make bench      Epoch Capabilities Index, LMArena Elo -> data/bench_ext.json, tests of quantized models -> data/quality.json"
	@echo "make rates      CNB exchange rates -> data/rates.json"
	@echo "make prices     hardware, cloud and hosted model prices -> data/prices.json"
	@echo "make build      data/ -> site/catalog.json, site/hardware.json"
	@echo "make calibrate  speed calibration against benchmarks -> data/calibration.json, site/benchmarks.json"
	@echo "make check      syntax check of scripts and site + tests of the compute engine"
	@echo "make screenshots  docs/screenshot-*.jpg from the current site/ (needs Google Chrome)"
	@echo "make publish    upload site/ to the claude.ai artifact (via Claude Code CLI)"

weekly: refresh check publish

# problems that did not stop the refresh are collected in log/problems.md
refresh: export REFRESH = 1
refresh: clean-problems
	@$(MAKE) --no-print-directory -j6 data
	@$(MAKE) --no-print-directory calibrate

clean-problems:
	@rm -f log/problems.md

# the sources are independent, so refresh runs them in parallel (repos, meta, bench and prices wait for models)
data: models repos meta bench rates prices

models:
	$(PY) scripts/fetch_models.py

repos: models
	$(PY) scripts/fetch_repos.py

meta: models
	$(PY) scripts/fetch_meta.py

bench: models
	$(PY) scripts/fetch_bench.py
	$(PY) scripts/fetch_quality.py

rates:
	$(PY) scripts/fetch_rates.py

prices: models
	$(PY) scripts/fetch_prices.py
	$(PY) scripts/fetch_openrouter.py

build:
	$(NODE) scripts/build.js

# calibration needs the current catalog; the result is then embedded into hardware.json again
calibrate: build
	$(NODE) scripts/calibrate.js
	$(NODE) scripts/build.js

check:
	$(NODE) --check site/engine.js
	$(NODE) --check site/app.js
	$(NODE) --check site/share.js
	$(NODE) --check scripts/build.js
	$(NODE) --check scripts/calibrate.js
	$(NODE) --check scripts/check_model.js
	$(NODE) --check scripts/screenshots.js
	$(PY) -m py_compile scripts/common.py scripts/fetch_models.py scripts/fetch_repos.py scripts/fetch_meta.py scripts/fetch_bench.py scripts/fetch_quality.py scripts/fetch_rates.py scripts/fetch_prices.py scripts/fetch_openrouter.py scripts/airtable.py scripts/measure_prompts.py
	$(NODE) --test tests/*.test.js
	@rm -rf scripts/__pycache__

screenshots:
	$(NODE) scripts/screenshots.js

# Publish via Claude Code in non-interactive mode. Restrictions: --restricted (no code-running tools,
# no user settings), --tools "" (no built-in tools), only 2 artifact tools allowed,
# anything else is denied without prompting (--permission-prompts none).
publish: check
	claude -p "Update the artifact with slug $(ARTIFACT) with these files from $(CURDIR)/site: $(SITE_FILES). \
	Steps: get_artifact (read version and read), then publish_files with the slug, base_version and shared_live per read \
	(omit it if owner), each file as {as: name, path: absolute path}. Change nothing else. \
	At the end print only the new version or the error." \
	  --restricted --tools "" --permission-prompts none \
	  --allowedTools "mcp__claude-artifacts__get_artifact mcp__claude-artifacts__publish_files"

