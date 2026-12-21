"""Aktuální kurzy ČNB (EUR, USD, GBP) -> data/rates.json. Spuštění: python3 scripts/fetch_rates.py"""
import json, os, urllib.request
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
URL = 'https://www.cnb.cz/cs/financni-trhy/devizovy-trh/kurzy-devizoveho-trhu/kurzy-devizoveho-trhu/denni_kurz.txt'
txt = urllib.request.urlopen(URL, timeout=30).read().decode('utf-8')
lines = txt.strip().splitlines()
out = {'date': lines[0].split(' #')[0].strip(), 'src': 'https://www.cnb.cz/cs/financni-trhy/devizovy-trh/kurzy-devizoveho-trhu/kurzy-devizoveho-trhu/'}
for l in lines[2:]:
    země, měna, množství, kód, kurz = l.split('|')
    if kód in ('EUR', 'USD', 'GBP'):
        out[kód] = round(float(kurz.replace(',', '.')) / int(množství), 4)
json.dump(out, open(os.path.join(ROOT, 'data', 'rates.json'), 'w'), ensure_ascii=False)
print(out)
