"""Current CNB (Czech National Bank) exchange rates (EUR, USD, GBP) -> data/rates.json. Usage: python3 scripts/fetch_rates.py"""
import json, os
from common import DATA, FETCH_ERRORS, get, problem

SRC = 'https://www.cnb.cz/cs/financni-trhy/devizovy-trh/kurzy-devizoveho-trhu/kurzy-devizoveho-trhu/'
OUT = os.path.join(DATA, 'rates.json')
CODES = ('EUR', 'USD', 'GBP')


def fetch():
    lines = get(SRC + 'denni_kurz.txt').decode('utf-8').strip().splitlines()
    out = {'date': lines[0].split(' #')[0].strip(), 'src': SRC}
    for l in lines[2:]:
        _, _, amount, code, rate = l.split('|')
        if code in CODES:
            out[code] = round(float(rate.replace(',', '.')) / int(amount), 4)
    return out


if __name__ == '__main__':
    old = json.load(open(OUT)) if os.path.exists(OUT) else {}
    try:
        new = fetch()
        for c in CODES:
            if not 0.75 <= new[c] / old.get(c, new[c]) <= 1.25:
                raise ValueError(f'implausible {c} rate {new[c]}, previous {old[c]}')
    except FETCH_ERRORS as e:
        problem(f'CNB exchange rates not updated ({e.__class__.__name__}: {e}), previous rates kept.')
    else:
        with open(OUT, 'w') as f:
            json.dump(new, f, ensure_ascii=False)
        print(new)
