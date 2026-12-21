"""Aktuální kurzy ČNB (EUR, USD, GBP) -> data/rates.json. Spuštění: python3 scripts/fetch_rates.py"""
import json, os
from common import DATA, get

SRC = 'https://www.cnb.cz/cs/financni-trhy/devizovy-trh/kurzy-devizoveho-trhu/kurzy-devizoveho-trhu/'
lines = get(SRC + 'denni_kurz.txt', pause=0).decode('utf-8').strip().splitlines()
out = {'date': lines[0].split(' #')[0].strip(), 'src': SRC}
for l in lines[2:]:
    _, _, množství, kód, kurz = l.split('|')
    if kód in ('EUR', 'USD', 'GBP'):
        out[kód] = round(float(kurz.replace(',', '.')) / int(množství), 4)
json.dump(out, open(os.path.join(DATA, 'rates.json'), 'w'), ensure_ascii=False)
print(out)
