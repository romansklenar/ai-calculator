"""Current CNB (Czech National Bank) exchange rates (EUR, USD, GBP) -> data/rates.json. Usage: python3 scripts/fetch_rates.py"""
import json, os, sys, urllib.error
from common import DATA, get, problem

SRC = 'https://www.cnb.cz/cs/financni-trhy/devizovy-trh/kurzy-devizoveho-trhu/kurzy-devizoveho-trhu/'
try:
    lines = get(SRC + 'denni_kurz.txt', pause=0).decode('utf-8').strip().splitlines()
except (urllib.error.URLError, TimeoutError) as e:
    problem(f'CNB unavailable ({e}), previous exchange rates kept.')
    sys.exit()
out = {'date': lines[0].split(' #')[0].strip(), 'src': SRC}
for l in lines[2:]:
    _, _, amount, code, rate = l.split('|')
    if code in ('EUR', 'USD', 'GBP'):
        out[code] = round(float(rate.replace(',', '.')) / int(amount), 4)
json.dump(out, open(os.path.join(DATA, 'rates.json'), 'w'), ensure_ascii=False)
print(out)
