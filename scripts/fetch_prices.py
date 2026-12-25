"""Current hardware, cloud and hosted model prices from sources that need no API key -> data/prices.json, a layer over
data/hardware.base.json. Price lists: Azure Retail Prices API (VMs, Foundry), AWS (EC2, Bedrock), OVHcloud catalogs, the Google Cloud
price file of Cyclenerd/google-cloud-pricing-cost-calculator. Public pages: apple.com/cz configurator, Hetzner, DigitalOcean,
Google accelerator machines and TPU, IONOS, STACKIT, Mistral, Fireworks, Groq, OVHcloud AI Endpoints and product pages of two shops.
Optional: APPLE_PRICELIST_URL = shared Airtable view of a reseller. Only its retail price column is read, matching
configurations take precedence. The URL is not public: keep it in the environment / repository secret, never print it.
A failing source keeps its last known prices; implausible changes (outside 0.4-2.5x) are ignored. Prices without an automatic
source are reported when they get old. Items are matched exactly (field "key" in hardware.base.json where the name is not enough).
Usage: python3 scripts/fetch_prices.py [apple azure aws ovh hetzner gcp do own api]"""
import datetime, gzip, html, json, os, re, sys, time, urllib.error, urllib.parse
from common import DATA, FETCH_ERRORS, each, get, get_json, problem
from airtable import shared_view

VAT = 1.21
OUT = os.path.join(DATA, 'prices.json')
BASE = json.load(open(os.path.join(DATA, 'hardware.base.json')))
HW = BASE['hw']
API = [{**a, 'id': f"api-{a['provider']}-{a['name']}"} for a in BASE['api']]
APPLE = 'https://www.apple.com/cz/shop/api/cto/update-config'
CHIP, MEM, SSD, SIZE = ('processor-dimensionChip-cpuCoreCount-gpuCoreCount', 'memory-dimensionMemory', 'storage-dimensionCapacity',
                        'chassis-dimensionScreensize')
FAMILY = {  # id prefix -> configurator collection and its starting configuration
    'macmini': ('MAC_MINI_2026_COLLECTION', {'processor-dimensionChip': 'm6', CHIP: 'm6-12-12'}),
    'macstudio': ('MACSTUDIO_2026_COLLECTION', {'processor-dimensionChip': 'm5max', CHIP: 'm5max-18-32'}),
    'macbookpro': ('MBP_2026_COLLECTION', {'processor-dimensionChip': 'm6', CHIP: 'm6-12-12', SIZE: '14inch',
                                           'chassis-dimensionColor': 'silver', 'display-dimensionFinish': 'standard'}),
}


MONTH = 730  # hours; commitments are paid for all of them. c1 / c3 = monthly price with a 1- / 3-year commitment


def of(group):
    return [h for h in HW if h['group'] == group]


def api(provider):
    return [a for a in API if a['provider'] == provider]


def with_key(items):
    return [x for x in items if 'key' in x]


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
    out = {h['id']: {'buy': prices[apple_config(h)]} for h in of('apple') if apple_config(h) in prices}
    if os.environ.get('APPLE_PRICELIST_URL') and not out:  # missing items are normal, but not all of them
        raise ValueError('no known configuration in the price list')
    return out


def azure():
    out = {}
    for h in of('azure'):
        region = 'westeurope' if 'West Europe' in h['sub'] else 'germanywestcentral'
        flt = f"armRegionName eq '{region}' and armSkuName eq 'Standard_{h['name'].removeprefix('Azure ')}'"
        items = [i for i in get_json('https://prices.azure.com/api/retail/prices?' + urllib.parse.urlencode({'$filter': flt}), tries=5)['Items'] if 'Windows' not in i['productName']]
        p = [i['retailPrice'] for i in items if i['type'] == 'Consumption' and i['unitOfMeasure'] == '1 Hour' and not re.search('Spot|Low Priority', i['skuName'])]
        if p:
            # a reservation carries the price of the whole term, whatever its unit says
            terms = {c: [i['retailPrice'] / months for i in items if i['type'] == 'Reservation' and i.get('reservationTerm') == t] for c, t, months in (('c1', '1 Year', 12), ('c3', '3 Years', 36))}
            out[h['id']] = {'hour': min(p), **{c: round(min(v), 2) for c, v in terms.items() if v}}
    return out


def aws_plan(kind, term, loc, family=''):
    """Hourly prices with a savings plan without upfront payment: {instance type: USD}. No plan of that kind = empty."""
    path = '/'.join(urllib.parse.quote(x, safe='()') for x in (f'{kind}-savings-plan-ec2', term, 'No Upfront', family, loc) if x)
    try:
        raw = get(f'https://b0.p.awsstatic.com/pricing/2.0/meteredUnitMaps/computesavingsplan/USD/current/{path}/Linux/Shared/index.json', tries=3)
    except urllib.error.HTTPError as e:
        if e.code == 404:  # anything else must not silently switch to the dearer general plan
            return {}
        raise
    rows = json.loads(gzip.decompress(raw) if raw[:2] == b'\x1f\x8b' else raw)['regions'][loc].values()
    return {r['ec2:InstanceType']: float(r['price']) for r in rows}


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
        # the plan of one instance family is the cheapest; the general plan fills the gaps
        here = {h['name'].removeprefix('AWS '): h['id'] for h in of('aws') if h['id'] in out and mark in h['sub']}
        for c, term in (('c1', '1 year'), ('c3', '3 year')):
            plans = aws_plan('compute', term, loc)
            for family in sorted({t.split('.')[0] for t in here}):
                plans.update(aws_plan('instance', term, loc, family))
            for t, hid in here.items():
                if t in plans:
                    out[hid][c] = round(plans[t] * MONTH, 2)
    return out


def ovh():
    cat = get_json('https://api.ovh.com/1.0/order/catalog/public/cloud?ovhSubsidiary=IE', tries=3)
    price = {a['planCode']: a['pricings'][0]['price'] / 1e8 for a in cat['addons'] if a.get('pricings')}
    out = {}
    for h in of('ovh'):
        if 'key' in h:  # dedicated server, see ovh_dedicated()
            continue
        plan = h['id'].removeprefix('ovh-')
        hour, month = price.get(plan + '.consumption'), price.get(plan + '.monthly.postpaid')
        if hour:
            out[h['id']] = {'hour': hour, **({'month': month} if month and 'month' in h['rent'] else {})}
            # reserved capacity (B300 only): the listed down payment is 1 monthly payment for 12 months and 3 of them for 36 months
            down = next((a for a in cat['addons'] if a['planCode'] == plan + '_down_payment'), {'pricings': []})
            for x in down['pricings']:
                c, n = {'degressivity12': ('c1', 1), 'degressivity36': ('c3', 3)}.get(x['mode'], (None, 1))
                if c and x['price']:
                    out[h['id']].setdefault(c, round(x['price'] / 1e8 / n, 2))
    return out


def ovh_dedicated():
    cat = get_json('https://api.ovh.com/1.0/order/catalog/public/baremetalServers?ovhSubsidiary=IE', tries=3)
    out = {}
    for h in with_key(of('ovh')):
        plan = next((x for x in cat['plans'] if x['planCode'] == h['key']), None)  # the plan price covers the default configuration
        price = [x['price'] / 1e8 for x in (plan or {}).get('pricings', []) if x['mode'] == 'default' and 'renew' in x['capacities'] and x['intervalUnit'] == 'month']
        if price:
            def total(mode, capacity):
                return next((x['price'] / 1e8 for x in plan['pricings'] if x['mode'] == mode and capacity in x['capacities']), None)
            year = total('upfront12', 'renew')  # a year paid in advance, without the installation fee
            out[h['id']] = {'month': price[0], 'setup': total('default', 'installation') or 0, **({'c1': round(year / 12, 2)} if year else {})}
    return out


AGENT = {'User-Agent': 'Mozilla/5.0 (compatible; price-check)'}


def page(url):
    """Text of a public price page; tags become '|' so that table cells and headings stay apart."""
    raw = get(url, tries=3, headers=AGENT).decode('utf-8', 'replace')
    raw = re.sub(r'(?s)<(script|style)\b.*?</\1>', ' ', raw)
    return re.sub(r'\s*\|[|\s]*', '|', html.unescape(re.sub(r'<[^>]+>', '|', raw)))


def money(s):
    return float(re.sub(r'[\s,]', '', s))


def hetzner():
    t, out = page('https://www.hetzner.com/dedicated-rootserver/matrix-gpu/'), {}
    for h in of('hetzner'):
        # heading of the card, then its monthly, hourly and setup price
        m = re.search(re.escape('|' + h['name'].removeprefix('Hetzner ') + '|') + r'.{0,200}?€ ([\d.,]+) per month, excl\. VAT.{0,80}?€ ([\d.,]+) per hour, excl\. VAT.{0,80}?€ ([\d.,]+) one-time setup', t, re.S)
        if m:
            out[h['id']] = dict(zip(('month', 'hour', 'setup'), map(money, m.groups())))
    return out


def hetzner_api():
    t, out = page('https://www.hetzner.com/ai/inference-api/'), {}
    for a in api('Hetzner Inference API'):
        m = re.search(re.escape('|' + a['name'] + '|') + r'[^€]{0,80}€ ([\d.]+), excl\. VAT[^€]{0,60}€ ([\d.]+), excl\. VAT[^€]{0,40}cached[^€]{0,40}€ ([\d.]+), excl\. VAT', t)
        if m:
            out[a['id']] = dict(zip(('pin', 'pcache', 'pout'), map(money, m.groups())))
    return out


GCP_YML = 'https://raw.githubusercontent.com/Cyclenerd/google-cloud-pricing-cost-calculator/master/pricing.yml'


def gcp_vms(official):
    """Machines without a regular price in the community file (H200 and B200 in us-central1) are read from the Google page."""
    return [h for h in of('gcp') if 'TPU' not in h['sub'] and ('us-central1' in h['sub']) == official]


def gcp_page():
    """Tables in the page data: [header rows, rows, 'Iowa (us-central1)', ...]; a cell carries its text at [3][1][1]."""
    raw = get('https://cloud.google.com/products/compute/pricing/accelerator-optimized', tries=3, headers=AGENT).decode('utf-8', 'replace')
    out = {}

    def cell(c):
        try:
            return re.sub(r'\s+', ' ', re.sub(r'<[^>]+>', ' ', c[3][1][1])).strip()
        except (IndexError, TypeError):
            return ''

    def tables(x):
        if isinstance(x, list):
            if len(x) > 2 and isinstance(x[2], str) and x[2].endswith('(us-central1)') and isinstance(x[0], list) and isinstance(x[1], list):
                yield x
            for y in x:
                yield from tables(y)

    for block in re.findall(r"(?s)AF_initDataCallback\(\{key: '[^']+'.*?data:(.*?), sideChannel", raw):
        for t in tables(json.loads(block)):
            head = [cell(c) for c in t[0][0][0]] if t[0] and t[0][0] else []
            for row in t[1]:
                cells = [cell(c) for c in row[0]] if row and row[0] else ['']
                for h in gcp_vms(True):
                    column = 'DWS Flex-start price (USD)' if 'DWS' in h['sub'] else 'Price (USD)'
                    if cells[0] != h['name'].removeprefix('Google Cloud '):
                        continue
                    for field, title in (('hour', column), ('c1', 'Compute Resource CUDs - 1 Year (USD)'), ('c3', 'Compute Resource CUDs - 3 Year (USD)')):
                        if field != 'hour' and 'DWS' in h['sub']:  # commitments apply to the regular machine, not to Flex-start
                            continue
                        m = title in head and head.index(title) < len(cells) and re.match(r'\$([\d. ]+)/ 1 hour', cells[head.index(title)])
                        if m:
                            out.setdefault(h['id'], {})[field] = round(money(m[1]) * (1 if field == 'hour' else MONTH), 4)
    return {k: v for k, v in out.items() if 'hour' in v}


def gcp():
    """Virtual machines: community price file generated from the Google billing catalog (Apache 2.0), which needs an API key itself."""
    out, want, commit = {}, {}, {}
    for h in gcp_vms(False):
        want[h['name'].removeprefix('Google Cloud '), re.search(r'\beurope-\w+\d\b', h['sub'])[0]] = h['id']
    machine = region = ''
    for line in get(GCP_YML, tries=3).decode().splitlines():  # indentation: 4 = machine type, 8 = region, 10 = price
        if m := re.match(r'  timestamp: (\d+)$', line):
            age = (time.time() - int(m[1])) / 86400
            if age > 45:
                problem(f'The Google Cloud price file has not been updated for {age:.0f} days.')
        elif m := re.match(r'    ([\w-]+):$', line):
            machine = m[1]
        elif m := re.match(r'        ([\w-]+):$', line):
            region = m[1]
        elif (m := re.match(r'          hour: ([\d.]+)$', line)) and (machine, region) in want:
            out[want[machine, region]] = {'hour': round(float(m[1]), 4)}
        elif (m := re.match(r'          month_([13])y: ([\d.]+)$', line)) and (machine, region) in want:
            commit.setdefault(want[machine, region], {})['c' + m[1]] = round(float(m[2]), 2)  # resource-based commitment
    for hid, prices in commit.items():
        if hid in out:
            out[hid].update(prices)
    return out


def gcp_tpu():
    """TPU prices per chip and hour: | version | then rows of region | location | on demand | ..."""
    t, out = page('https://cloud.google.com/tpu/pricing'), {}
    label = {'TPU v5e': 'TPU v5e', 'TPU v6e': 'Trillium', 'TPU7x Ironwood': 'Ironwood'}
    for h in gcp_tpus():
        n, chip, region = re.match(r'(\d+)× (TPU7x Ironwood|TPU \w+) \d+ GB · ([\w-]+)', h['sub']).groups()
        part = re.search(re.escape('|' + label[chip] + '|') + r'(.*?)(?=\|(?:Trillium|TPU v\d\w*(?: pod| device)?)\||$)', t, re.S)
        # location | on demand | flex-start | calendar mode | 1 year | 3 years
        m = part and re.search(re.escape(f'|{region}|') + r'[^|$]+\|\$([\d.]+)\|(?:([^|]*)\|([^|]*)\|([^|]*)\|([^|]*)(?:\||$))?', '|' + part[1])
        if m:
            years = {c: re.fullmatch(r'\$([\d.]+)', x or '') for c, x in (('c1', m[4]), ('c3', m[5]))}
            out[h['id']] = {'hour': round(int(n) * float(m[1]), 4), **{c: round(int(n) * float(x[1]) * MONTH, 2) for c, x in years.items() if x}}
    return out


def gcp_tpus():
    return [h for h in of('gcp') if 'TPU' in h['sub']]


DO_GPU = {'h100': 'NVIDIA HGX H100', 'h200': 'NVIDIA HGX H200', 'b300': 'NVIDIA HGX B300', 'mi300': 'AMD Instinct™ MI300X', 'mi325': 'AMD Instinct™ MI325X', 'mi350': 'AMD Instinct™ MI350X',
          'l40s': 'NVIDIA L40S', '6000ada': 'NVIDIA RTX 6000 Ada Generation', '4000ada': 'NVIDIA RTX 4000 Ada Generation'}


def digitalocean():
    t, out = page('https://www.digitalocean.com/pricing/gpu-droplets'), {}
    for h in of('do'):
        gpu, n, spot = re.match(r'do-gpu-(\w+?)x(\d)-\d+gb(-spot)?$', h['id']).groups()
        m = re.search(re.escape('|' + DO_GPU[gpu] + '|') + r'\$([\d.]+)\|/GPU/hour\|' + ('Current Spot Price' if spot else 'On-Demand Price'), t)
        if m:
            year = not spot and re.search(re.escape('|' + DO_GPU[gpu] + '|') + r'\$([\d.]+)\|/GPU/hour\|12 Month Reserved Price', t)  # contract through their sales
            out[h['id']] = {'hour': round(int(n) * float(m[1]), 4), **({'c1': round(int(n) * float(year[1]) * MONTH, 2)} if year else {})}
    return out


def digitalocean_api():
    md, out = get('https://docs.digitalocean.com/products/inference/details/pricing/index.html.md', tries=3, headers=AGENT).decode(), {}
    for a in api('DigitalOcean Serverless Inference'):
        name = a['name'].removesuffix(' (preview)')
        m = re.search(r'\| \[' + re.escape(name) + r'\]\([^)]*\)[^|]*\| USD per 1 million tokens\. Standard(?:, list price)?, All prompts: Input \$([\d.]+); Output \$([\d.]+)(?:; Cache read \$([\d.]+))?[;.]', md)
        if m:
            out[a['id']] = {'pin': float(m[1]), 'pout': float(m[2]), **({'pcache': float(m[3])} if m[3] else {})}
    return out


def ovh_api():
    out = {}
    cards = page('https://www.ovhcloud.com/en-ie/public-cloud/ai-endpoints/catalog/').split('Try this model')
    for a in api('OVHcloud AI Endpoints'):
        name = f"|{a.get('key', a['name'])}|".lower()
        for card in cards:
            m = name in card.lower() and re.search(r'€([\d.]+)\|/\|Mtoken\|\([\s|]*input[\s|]*\)\|€([\d.]+)\|/\|Mtoken\|\([\s|]*output', card)
            if m:
                out[a['id']] = {'pin': float(m[1]), 'pout': float(m[2])}
                break
    return out


def bedrock():
    """key = 'region/model' or 'region/model/global' (cross-region inference), names as in the AWS price list."""
    out, items = {}, with_key(api('Amazon Bedrock'))
    for region in sorted({a['key'].split('/')[0] for a in items}):
        d = get_json(f'https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonBedrock/current/{region}/index.json', tries=3)
        price = {}
        for sku, p in d['products'].items():
            at = p['attributes']
            kind = re.fullmatch(r'(input|output|cache read) tokens( global)?', at.get('inferenceType', '').lower())
            if not kind or 'Batch' in at.get('feature', '') or at.get('service_tier', '') not in ('', 'standard', 'global-standard'):
                continue
            for term in d['terms']['OnDemand'].get(sku, {}).values():
                for x in term['priceDimensions'].values():
                    per_1m = float(x['pricePerUnit']['USD']) * {'1K tokens': 1000, '1M tokens': 1}[x['unit']]
                    price.setdefault((at.get('model', '') + ('/global' if kind[2] else ''), kind[1]), set()).add(round(per_1m, 6))
        for a in items:
            r, model = a['key'].split('/', 1)
            pin, pout = price.get((model, 'input'), ()), price.get((model, 'output'), ())
            if r == region and len(pin) == len(pout) == 1:  # more prices for one item = an unknown variant, better none than a wrong one
                cached = price.get((model, 'cache read'), ())
                out[a['id']] = {'pin': min(pin), 'pout': min(pout), **({'pcache': min(cached)} if len(cached) == 1 else {})}
    return out


def foundry():
    """key = 'product|input meter|output meter[|cached input meter]' of the Azure Retail Prices API."""
    out, items = {}, with_key(api('Microsoft Foundry'))
    for product in sorted({a['key'].split('|')[0] for a in items}):
        url, price = 'https://prices.azure.com/api/retail/prices?' + urllib.parse.urlencode({'$filter': f"productName eq '{product}' and armRegionName eq 'eastus2' and priceType eq 'Consumption'"}), {}
        while url:
            d = get_json(url, tries=3)
            for x in d['Items']:
                price.setdefault(x['meterName'], set()).add(round(x['retailPrice'] * {'1K': 1000, '1M': 1}.get(x['unitOfMeasure'], 0), 6))
            url = d.get('NextPageLink')
        for a in items:
            prod, pin, pout, cached = (a['key'].split('|') + [''])[:4]
            if prod == product and len(price.get(pin, ())) == len(price.get(pout, ())) == 1:
                out[a['id']] = {'pin': min(price[pin]), 'pout': min(price[pout]), **({'pcache': min(price[cached])} if len(price.get(cached, ())) == 1 else {})}
    return out


def deepinfra():
    """Public model list, prices in cents per token; key = model id. Models past their end date are left out."""
    rows, out = {m['model_name']: m for m in get_json('https://api.deepinfra.com/models/list', tries=3, headers=AGENT)}, {}
    for a in with_key(api('DeepInfra')):
        m = rows.get(a['key'])
        if m and m['pricing'].get('type') == 'tokens' and not (m.get('deprecated') and m['deprecated'] < time.time()):
            p, pin = m['pricing'], m['pricing']['cents_per_input_token'] * 1e4
            cached = p.get('rate_per_input_token_cached')
            out[a['id']] = {'pin': round(pin, 5), 'pout': round(p['cents_per_output_token'] * 1e4, 5), **({'pcache': round(pin * cached, 5)} if cached else {})}
    return out


def fireworks():
    """Table row: | [Model](link) | $input / $cached / $output | ... (Standard tier first)."""
    md, out = get('https://docs.fireworks.ai/serverless/pricing.md', tries=3, headers=AGENT).decode().replace('\\$', '$'), {}
    for a in with_key(api('Fireworks AI')):
        m = re.search(r'\| \[' + re.escape(a['key']) + r'\]\([^)]*\) \| \$([\d.]+) / \$([\d.]+) / \$([\d.]+) \|', md)
        if m:
            out[a['id']] = dict(zip(('pin', 'pcache', 'pout'), map(float, m.groups())))
    return out


def google_api():
    t, out = page('https://cloud.google.com/model-garden/partner-models/pricing') + page('https://cloud.google.com/model-garden/pricing'), {}
    # the price page keeps models after their retirement
    retired = page('https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/deprecations/open-models').lower()
    for a in with_key(api('Google Vertex AI')):
        end = re.search(re.escape(f"|{a['key'].lower().replace(' ', '-')}-maas|") + r'[^|]+\|([^|]+)\|', retired)
        if end:
            problem(f"{a['id']} is announced as retired on {end[1]}, remove it from data/hardware.base.json.")
        m = re.search(re.escape(f"|{a['key']}|") + r'Input\|\$([\d.]+)\|Output\|\$([\d.]+)\|(?:(?:Cache Hit|Cached Input)\|\$([\d.]+)\|)?', t)
        if m:
            out[a['id']] = {'pin': float(m[1]), 'pout': float(m[2]), **({'pcache': float(m[3])} if m[3] else {})}
    return out


def ionos():
    t, out = page('https://cloud.ionos.de/managed/ai-model-hub'), {}
    for a in with_key(api('IONOS AI Model Hub')):
        m = re.search(re.escape(f"|{a['key']}|") + r'(?:Neu\|)?([\d,]+) €\|([\d,]+) €\|', t)
        if m:
            out[a['id']] = {'pin': float(m[1].replace(',', '.')), 'pout': float(m[2].replace(',', '.'))}
    return out


def stackit():
    t, out = page('https://stackit.com/en/products/data-ai/stackit-ai-model-serving'), {}
    for a in with_key(api('STACKIT AI Model Serving')):
        m = re.search(re.escape(f"|{a['key']}|Chat|EU01|") + r'([\d.]+)€\|([\d.]+)€\|', t)
        if m:
            out[a['id']] = {'pin': float(m[1]), 'pout': float(m[2])}
    return out


def mistral():
    """One documentation page per model; key = its slug."""
    out = {}
    for a in with_key(api('Mistral AI Studio')):
        try:
            text = page('https://docs.mistral.ai/models/' + a['key'])
        except FETCH_ERRORS as e:  # main() reports the model as missing
            print(f"  {a['id']}: page failed ({e.__class__.__name__})")
            continue
        m = re.search(r'\|Input \(/M Tokens\)\|\$\|([\d.]+)\|(?:Cached input \(/M Tokens\)\|\$\|([\d.]+)\|)?Output \(/M Tokens\)\|\$\|([\d.]+)\|', text)
        if m:
            out[a['id']] = {'pin': float(m[1]), 'pout': float(m[3]), **({'pcache': float(m[2])} if m[2] else {})}
    return out


def groq():
    md, out = get('https://console.groq.com/docs/models.md', tries=3, headers=AGENT).decode(), {}
    for a in with_key(api('Groq')):
        m = re.search(re.escape(a['key']) + r'\s*\|\s*[\d,]+\s*\|\s*\$([\d.]+) input\s*\$([\d.]+) output', md)
        if m:
            out[a['id']] = {'pin': float(m[1]), 'pout': float(m[2])}
    return out


def cerebras():
    rows, out = {m['id']: m for m in get_json('https://api.cerebras.ai/public/v1/models', tries=3, headers=AGENT)['data']}, {}
    for a in with_key(api('Cerebras')):
        m = rows.get(a['key'])
        if m and not m.get('deprecated'):
            out[a['id']] = {'pin': round(float(m['pricing']['prompt']) * 1e6, 5), 'pout': round(float(m['pricing']['completion']) * 1e6, 5)}
    return out


SHOPS = ('https://www.senetic.cz/product/', 'https://www.hellocomp.cz/')


def in_shops():
    return [h for h in of('own') if h['src'].startswith(SHOPS)]


def shop_price(url):
    """Price with VAT from the structured data of a product page (Senetic without VAT, HelloComp with VAT), None when it is not there."""
    raw = get(url, tries=3, headers=AGENT).decode('utf-8', 'replace')
    price = None
    if url.startswith(SHOPS[0]):
        for block in re.findall(r'(?s)<script[^>]*application/ld\+json[^>]*>(.*?)</script>', raw):
            d = json.loads(block)
            offers = d.get('offers') if isinstance(d, dict) and d.get('@type') == 'Product' else None
            for o in offers if isinstance(offers, list) else [offers] if offers else []:
                if o.get('priceCurrency') == 'CZK' and 'Discontinued' not in o.get('availability', ''):
                    price = float(o['price']) * VAT
    elif '<meta property="product:price:currency" content="CZK"' in raw:
        m = re.search(r'<meta property="product:price:amount" content="([\d.]+)"', raw)
        price = m and float(m[1])
    return price


def shops():
    """Complete machines sold by a single shop. A removed or broken page affects only its own item, which main() then reports as missing."""
    out = {}
    for h in in_shops():
        try:
            price = shop_price(h['src'])
        except FETCH_ERRORS as e:
            print(f"  {h['id']}: product page failed ({e.__class__.__name__})")
            continue
        if price:
            out[h['id']] = {'buy': round(price)}
    return out


# group on the command line -> [(fetcher, items it covers)]
SOURCES = {
    'apple': [(apple, lambda: of('apple')), (apple_pricelist, lambda: of('apple'))],
    'azure': [(azure, lambda: of('azure')), (foundry, lambda: with_key(api('Microsoft Foundry')))],
    'aws': [(aws, lambda: of('aws')), (bedrock, lambda: with_key(api('Amazon Bedrock')))],
    'ovh': [(ovh, lambda: [h for h in of('ovh') if 'key' not in h]), (ovh_dedicated, lambda: with_key(of('ovh'))), (ovh_api, lambda: api('OVHcloud AI Endpoints'))],
    'hetzner': [(hetzner, lambda: of('hetzner')), (hetzner_api, lambda: api('Hetzner Inference API'))],
    'gcp': [(gcp, lambda: gcp_vms(False)), (gcp_page, lambda: gcp_vms(True)), (gcp_tpu, gcp_tpus)],
    'do': [(digitalocean, lambda: of('do')), (digitalocean_api, lambda: api('DigitalOcean Serverless Inference'))],
    'own': [(shops, in_shops)],
    'api': [(f, lambda p=p: with_key(api(p))) for f, p in ((deepinfra, 'DeepInfra'), (fireworks, 'Fireworks AI'), (google_api, 'Google Vertex AI'), (ionos, 'IONOS AI Model Hub'),
                                                           (stackit, 'STACKIT AI Model Serving'), (mistral, 'Mistral AI Studio'), (groq, 'Groq'), (cerebras, 'Cerebras'))],
}
MAX_AGE = 60  # days after which a price maintained by hand is reported as old
MAX_AGE_RETIRE = 90  # the same for the notice periods of API providers


def implausible(old, new):
    """Outside 0.4-2.5x of the last price; a setup fee may drop to zero."""
    return any(old[f] and not 0.4 <= v / old[f] <= 2.5 and not (f == 'setup' and v == 0) for f, v in new.items())


def keep_odd_commitments(old, new):
    """A strange commitment price must not block the regular one: puts the last c1 / c3 back. Returns (prices, replaced fields)."""
    odd = [f for f in ('c1', 'c3') if f in new and implausible({f: old[f]}, {f: new[f]})]
    return {**new, **{f: old[f] for f in odd}}, odd


def report_old(covered):
    """Prices without an automatic source and notice periods: remind of them instead of letting them age silently."""
    limit = (datetime.date.today() - datetime.timedelta(days=MAX_AGE)).isoformat()
    old = [x['id'] for x in HW + API if x['id'] not in covered and x.get('asOf', BASE['read']) < limit]
    if old:
        problem(f'{len(old)} prices maintained by hand in data/hardware.base.json are older than {MAX_AGE} days: {", ".join(old)}.')
    limit = (datetime.date.today() - datetime.timedelta(days=MAX_AGE_RETIRE)).isoformat()
    if BASE['retire']['read'] < limit:
        problem(f"The notice periods of API providers were last checked on {BASE['retire']['read']}, see 'Checked by hand' in README.md.")
    specs = json.load(open(os.path.join(DATA, 'api_specs.json')))
    if specs['read'] < limit:
        problem(f"The parameters of models at API providers were last checked on {specs['read']}, see 'Checked by hand' in README.md.")


def current(h, field, saved):
    if field in saved.get(h['id'], {}):
        return saved[h['id']][field]
    return (h if field in ('buy', 'pin', 'pout', 'pcache') else h['rent']).get(field)


def attempt(source):
    try:
        return source[0]()
    except Exception as e:  # reported by main()
        return e


def main():
    saved = json.load(open(OUT)) if os.path.exists(OUT) else {}
    today = datetime.date.today().isoformat()
    sources = [s for group in sys.argv[1:] or SOURCES for s in SOURCES[group]]
    for (fetch, items), found in each(attempt, sources):
        covered = items()
        if isinstance(found, Exception):  # the class only: messages may contain the private price list URL
            problem(f'Price source {fetch.__name__} failed ({found.__class__.__name__}), its prices were not updated.')
            continue
        changes = 0
        for h in covered:
            new = found.get(h['id'])
            if not new:
                continue
            old = {f: current(h, f, saved) for f in new}
            fetched = new
            new, odd = keep_odd_commitments(old, fetched)
            if odd:
                problem(f"Implausible commitment price ignored: {h['id']} {', '.join(f'{f} {old[f]} -> {fetched[f]}' for f in odd)}.")
            if implausible(old, new):
                problem(f"Implausible price change ignored: {h['id']} {old} -> {new}.")
                continue
            if old != new:
                changes += 1
                print('  changed:', h['id'], old, '->', new)
            saved[h['id']] = {**new, 'date': today}
        # the price list covers only some configurations; for the others a price that used to be there and is not means
        # a discontinued item or a changed format
        gone = [h['id'] for h in covered if h['id'] not in found]
        if gone and fetch is not apple_pricelist:
            problem(f'Price source {fetch.__name__} does not list {len(gone)} of {len(covered)} items, their last prices are kept: {", ".join(gone)}.')
        print(f'{fetch.__name__}: {len(found)} of {len(covered)} prices, {changes} changed')
    automatic = {x['id'] for group in SOURCES.values() for _, items in group for x in items()}
    report_old(automatic)
    # an item that is no longer fetched goes back to its price in hardware.base.json
    json.dump({k: v for k, v in sorted(saved.items()) if k in automatic}, open(OUT, 'w'), indent=1, ensure_ascii=False)


if __name__ == '__main__':
    main()
