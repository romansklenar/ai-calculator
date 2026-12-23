"""Current hardware and cloud prices from sources that need no API key -> data/prices.json, a layer over data/hardware.base.json.
  apple  apple.com/cz configurator (all configurations, incl. VAT)
  azure  Azure Retail Prices API · aws  price files behind the EC2 pricing page · ovh  public OVHcloud catalog
Optional: APPLE_PRICELIST_URL = shared Airtable view of a reseller. Only its retail price column is read, matching
configurations take precedence. The URL is not public: keep it in the environment / repository secret, never print it.
A failing source keeps its last known prices; implausible changes (outside 0.4-2.5x) are ignored.
Usage: python3 scripts/fetch_prices.py [apple azure aws ovh]"""
import datetime, gzip, json, os, re, sys, urllib.parse
from common import DATA, get, get_json, problem
from airtable import shared_view

VAT = 1.21
OUT = os.path.join(DATA, 'prices.json')
HW = json.load(open(os.path.join(DATA, 'hardware.base.json')))['hw']
APPLE = 'https://www.apple.com/cz/shop/api/cto/update-config'
CHIP, MEM, SSD, SIZE = ('processor-dimensionChip-cpuCoreCount-gpuCoreCount', 'memory-dimensionMemory', 'storage-dimensionCapacity',
                        'chassis-dimensionScreensize')
FAMILY = {  # id prefix -> configurator collection and its starting configuration
    'macmini': ('MAC_MINI_2026_COLLECTION', {'processor-dimensionChip': 'm6', CHIP: 'm6-12-12'}),
    'macstudio': ('MACSTUDIO_2026_COLLECTION', {'processor-dimensionChip': 'm5max', CHIP: 'm5max-18-32'}),
    'macbookpro': ('MBP_2026_COLLECTION', {'processor-dimensionChip': 'm6', CHIP: 'm6-12-12', SIZE: '14inch',
                                           'chassis-dimensionColor': 'silver', 'display-dimensionFinish': 'standard'}),
}


def of(group):
    return [h for h in HW if h['group'] == group]


def apple_config(h):
    """'apple-macbookpro14in-applem5pro-18-20-64' -> family, screen size, chip key, memory (GB), SSD ('1TB')."""
    fam, size, chip, mem = re.match(r'apple-(macmini|macstudio|macbookpro)(\d\d)?(?:in)?-apple(\w+-\d+-\d+)-(\d+)$', h['id']).groups()
    return fam, size, chip, int(mem), re.search(r'(\d+[GT]B) SSD', h['sub'])[1]


def pricelist():
    """Retail prices (CZK incl. VAT) keyed like apple_config(), from the optional reseller price list."""
    url = os.environ.get('APPLE_PRICELIST_URL')
    out = {}
    for r in shared_view(url) if url else []:
        name, price = re.sub(r'[\s\u2011]+', ' ', r.get('Název produktu') or '').strip(), r.get('Maloobchodní cena')
        m = re.match(r'(?:(\d\d)-inch )?(Mac ?mini|Mac Studio|MacBook Pro): Apple (M\d+(?: Pro| Max| Ultra)?) chip with (\d+).core CPU(?: and|,) (\d+).core GPU, (\d+)GB, (\d+[GT]B)', name)
        if m and price:
            size, fam, chip, cpu, gpu, mem, ssd = m.groups()
            out[fam.replace(' ', '').lower(), size, f"{chip.replace(' ', '').lower()}-{cpu}-{gpu}", int(mem), ssd] = round(price * VAT)
    return out


def apple():
    def call(coll, selected, update):
        q = [('collection', coll), ('fae', 'true')] + [('sv.' + k, v) for k, v in selected.items()] + [('uv.' + k, v) for k, v in update.items()]
        kits = json.loads(get(APPLE + '?' + urllib.parse.urlencode(q), tries=3, headers={'User-Agent': 'Mozilla/5.0', 'Accept': 'application/json'}))['body']['selectedKits']
        return {k: v['dimensionValue'] for k, v in kits['dimensions'].items()}, kits['priceData']['amount']
    out, base = {}, {}
    for h in of('apple'):
        fam, size, chip, mem, ssd = apple_config(h)
        coll, sel = FAMILY[fam]
        if (fam, size, chip) not in base:
            if size and sel.get(SIZE) != size + 'inch':
                sel, _ = call(coll, sel, {SIZE: size + 'inch'})
            base[fam, size, chip] = call(coll, sel, {CHIP: chip})
        got, price = base[fam, size, chip]
        if got.get(MEM) != f'{mem}gb':
            got, price = call(coll, got, {MEM: f'{mem}gb'})
        # the configurator silently switches to another chip when a combination is not sold
        if (got.get(CHIP), got.get(MEM), got.get(SSD)) == (chip, f'{mem}gb', ssd.lower()):
            out[h['id']] = {'buy': round(price)}
        else:
            print('  not sold in this configuration:', h['id'])
    return out


def apple_pricelist():
    prices = pricelist()
    return {h['id']: {'buy': prices[apple_config(h)]} for h in of('apple') if apple_config(h) in prices}


def azure():
    out = {}
    for h in of('azure'):
        region = 'westeurope' if 'West Europe' in h['sub'] else 'germanywestcentral'
        flt = f"armRegionName eq '{region}' and armSkuName eq 'Standard_{h['name'].removeprefix('Azure ')}' and priceType eq 'Consumption'"
        items = get_json('https://prices.azure.com/api/retail/prices?' + urllib.parse.urlencode({'$filter': flt}), tries=3)['Items']
        p = [i['retailPrice'] for i in items if i['unitOfMeasure'] == '1 Hour' and 'Windows' not in i['productName'] and not re.search('Spot|Low Priority', i['skuName'])]
        if p:
            out[h['id']] = {'hour': min(p)}
    return out


def aws():
    out = {}
    for loc, mark in (('EU (Frankfurt)', 'eu-central-1'), ('US East (N. Virginia)', 'us-east-1')):
        url = 'https://b0.p.awsstatic.com/pricing/2.0/meteredUnitMaps/ec2/USD/current/ec2-ondemand-without-sec-sel/' + urllib.parse.quote(loc, safe='()') + '/Linux/index.json'
        raw = get(url, tries=3)
        rows = json.loads(gzip.decompress(raw) if raw[:2] == b'\x1f\x8b' else raw)['regions'][loc].values()
        price = {r['Instance Type']: float(r['price']) for r in rows}
        for h in of('aws'):
            if mark in h['sub'] and price.get(h['name'].removeprefix('AWS ')):
                out[h['id']] = {'hour': round(price[h['name'].removeprefix('AWS ')], 4)}
    return out


def ovh():
    cat = get_json('https://api.ovh.com/1.0/order/catalog/public/cloud?ovhSubsidiary=IE', tries=3)
    price = {a['planCode']: a['pricings'][0]['price'] / 1e8 for a in cat['addons'] if a.get('pricings')}
    out = {}
    for h in of('ovh'):
        plan = h['id'].removeprefix('ovh-')
        hour, month = price.get(plan + '.consumption'), price.get(plan + '.monthly.postpaid')
        if hour:
            out[h['id']] = {'hour': hour, **({'month': month} if month and 'month' in h['rent'] else {})}
    return out


def current(h, field, saved):
    return saved.get(h['id'], {}).get(field) or (h['buy'] if field == 'buy' else h['rent'].get(field))


def main():
    saved = json.load(open(OUT)) if os.path.exists(OUT) else {}
    today = datetime.date.today().isoformat()
    sources = {'apple': [apple, apple_pricelist], 'azure': [azure], 'aws': [aws], 'ovh': [ovh]}
    for group in sys.argv[1:] or sources:
        for fetch in sources[group]:
            try:
                found = fetch()
            except Exception as e:  # the class only: messages may contain the private price list URL
                problem(f'Price source {fetch.__name__} failed ({e.__class__.__name__}), its prices were not updated.')
                continue
            changes = 0
            for h in of(group):
                new = found.get(h['id'])
                if not new:
                    continue
                old = {f: current(h, f, saved) for f in new}
                if any(o and not 0.4 <= v / o <= 2.5 for o, v in zip(old.values(), new.values())):
                    problem(f"Implausible price change ignored: {h['id']} {old} -> {new}.")
                    continue
                if old != new:
                    changes += 1
                    print('  changed:', h['id'], old, '->', new)
                saved[h['id']] = {**new, 'date': today}
            # the price list covers only some configurations; for the others a price that used to be there and is not means
            # a discontinued machine or a changed format
            gone = [h['id'] for h in of(group) if h['id'] in saved and h['id'] not in found]
            if gone and fetch is not apple_pricelist:
                problem(f'Price source {fetch.__name__} no longer lists {len(gone)} of {len(of(group))} machines, their last prices are kept: {", ".join(gone)}.')
            print(f'{fetch.__name__}: {len(found)} of {len(of(group))} prices, {changes} changed')
    json.dump(dict(sorted(saved.items())), open(OUT, 'w'), indent=1)


if __name__ == '__main__':
    main()
