# Kalkulačka AI hardwaru: obnova dat a sestavení stránky (site/).
# Použití: make refresh   (kompletní týdenní obnova)   ·   make help
PY   ?= python3
NODE ?= node

.PHONY: help weekly refresh data models repos meta bench rates build calibrate check publish schedule unschedule

# artifact na claude.ai, do kterého se publikuje stránka
ARTIFACT ?= 1d8f8528-a307-4d42-8242-3834d33e812f
SITE_FILES = index.html app.js engine.js catalog.json hardware.json benchmarks.json
PLIST = $(HOME)/Library/LaunchAgents/local.ai-hw-kalkulacka.weekly.plist

help:
	@echo "make weekly     týdenní úloha: refresh + check + publish (log do log/)"
	@echo "make refresh    stáhne modely, kvantizace a kurzy, sestaví data a překalibruje (týdenní úloha)"
	@echo "make data       jen stažení: models + repos + rates"
	@echo "make models     50 nejpopulárnějších modelů z HF + scripts/curated.txt -> data/cfg/"
	@echo "make repos      kvantizované repozitáře a velikosti souborů -> data/repos.json"
	@echo "make meta       benchmarky (HF evalResults) a schopnosti z chat šablon -> data/meta.json"
	@echo "make bench      Epoch Capabilities Index a LMArena Elo -> data/bench_ext.json"
	@echo "make rates      kurzy ČNB -> data/rates.json"
	@echo "make build      data/ -> site/catalog.json, site/hardware.json"
	@echo "make calibrate  kalibrace rychlosti na benchmarcích -> data/calibration.json, site/benchmarks.json"
	@echo "make check      kontrola syntaxe skriptů a stránky"
	@echo "make publish    nahraje site/ do artifactu na claude.ai (přes Claude Code CLI)"
	@echo "make schedule   nainstaluje týdenní úlohu (launchd, pondělí 6:17) · make unschedule ji odebere"

weekly: refresh check publish

refresh: data calibrate

data: models repos meta bench rates

models:
	$(PY) scripts/fetch_models.py

repos: models
	$(PY) scripts/fetch_repos.py

meta: models
	$(PY) scripts/fetch_meta.py

bench: models
	$(PY) scripts/fetch_bench.py

rates:
	$(PY) scripts/fetch_rates.py

build:
	$(NODE) scripts/build.js

# kalibrace potřebuje aktuální katalog; výsledek se pak znovu vloží do hardware.json
calibrate: build
	$(NODE) scripts/calibrate.js
	$(NODE) scripts/build.js

check:
	$(NODE) --check site/engine.js
	$(NODE) --check site/app.js
	$(NODE) --check scripts/build.js
	$(NODE) --check scripts/calibrate.js
	$(PY) -m py_compile scripts/common.py scripts/fetch_models.py scripts/fetch_repos.py scripts/fetch_meta.py scripts/fetch_bench.py scripts/fetch_rates.py
	@rm -rf scripts/__pycache__

# Publikace přes Claude Code v neinteraktivním režimu. Omezení: --restricted (bez nástrojů spouštějících kód,
# bez uživatelských nastavení), --tools "" (žádné vestavěné nástroje), povolené jen 2 nástroje artifactu,
# cokoli dalšího se bez dotazu zamítne (--permission-prompts none).
publish: check
	claude -p "Aktualizuj artifact se slugem $(ARTIFACT) soubory ze složky $(CURDIR)/site: $(SITE_FILES). \
	Postup: get_artifact (zjisti version a read), pak publish_files se slugem, base_version a shared_live podle read \
	(vynech, je-li owner), každý soubor jako {as: název, path: absolutní cesta}. Nic jiného neměň. \
	Na konci vypiš jen novou verzi nebo chybu." \
	  --restricted --tools "" --permission-prompts none \
	  --allowedTools "mcp__claude-artifacts__get_artifact mcp__claude-artifacts__publish_files"

schedule:
	sed 's|__DIR__|$(CURDIR)|' scripts/launchd/ai-hw-kalkulacka.weekly.plist > $(PLIST)
	launchctl bootout gui/$$(id -u) $(PLIST) 2>/dev/null || true
	launchctl bootstrap gui/$$(id -u) $(PLIST)
	@echo "Naplánováno: každé pondělí 6:17, log v log/weekly.log"

unschedule:
	launchctl bootout gui/$$(id -u) $(PLIST) 2>/dev/null || true
	rm -f $(PLIST)
