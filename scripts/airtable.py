"""Reads a publicly shared Airtable view the way its page does (no API key). The data come as MessagePack with the
"records" extension of msgpackr (object keys declared once, then referenced)."""
import http.cookiejar, json, re, struct, urllib.request


def unpack(b):
    pos, records = 0, {}

    def read(n):
        nonlocal pos
        pos += n
        return b[pos - n:pos]

    def uint(n):
        return int.from_bytes(read(n), 'big')

    def pairs(n):
        return {value(): value() for _ in range(n)}

    def value():
        t = uint(1)
        if t in records:
            return {k: value() for k in records[t]}
        if t < 0x80:
            return t
        if t < 0x90:
            return pairs(t & 15)
        if t < 0xa0:
            return [value() for _ in range(t & 15)]
        if t < 0xc0:
            return read(t & 31).decode()
        if t >= 0xe0:
            return t - 256
        if t in (0xc0, 0xc2, 0xc3):
            return {0xc0: None, 0xc2: False, 0xc3: True}[t]
        if 0xc4 <= t <= 0xc6:
            return read(uint(1 << (t - 0xc4)))
        if t in (0xca, 0xcb):
            return struct.unpack('>f', read(4))[0] if t == 0xca else struct.unpack('>d', read(8))[0]
        if 0xcc <= t <= 0xcf:
            return uint(1 << (t - 0xcc))
        if 0xd0 <= t <= 0xd3:
            return int.from_bytes(read(1 << (t - 0xd0)), 'big', signed=True)
        if 0xd9 <= t <= 0xdb:
            return read(uint(1 << (t - 0xd9))).decode()
        if t in (0xdc, 0xdd):
            return [value() for _ in range(uint(2 if t == 0xdc else 4))]
        if t in (0xde, 0xdf):
            return pairs(uint(2 if t == 0xde else 4))
        if t == 0xd4 and b[pos] == 0x72:  # record definition: id, keys, then the first record
            read(1)
            rid = uint(1)
            records[rid] = value()
            return {k: value() for k in records[rid]}
        if 0xd4 <= t <= 0xd8:
            read(1)
            return read(1 << (t - 0xd4))
        if 0xc7 <= t <= 0xc9:
            n = uint(1 << (t - 0xc7))
            read(1)
            return read(n)
        raise ValueError(f'unsupported MessagePack type {t:#x}')
    return value()


def shared_view(url):
    """Rows of a shared view as {column name: value}."""
    if not re.match(r'https://airtable\.com/(embed/)?app\w+/shr\w+', url):
        raise ValueError('not a shared Airtable view')
    opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
    opener.addheaders = [('User-Agent', 'Mozilla/5.0')]
    page = opener.open(re.sub(r'airtable\.com/(embed/)?', 'airtable.com/embed/', url, count=1), timeout=60).read().decode()
    path = json.loads('"' + re.search(r'urlWithParams = "([^"]+)"', page)[1] + '"')
    headers = {**json.loads(re.search(r'var headers = (\{.*?\})', page)[1]), 'x-time-zone': 'Europe/Prague'}
    data = unpack(opener.open(urllib.request.Request('https://airtable.com' + path, headers=headers), timeout=60).read())['data']
    table = data.get('table', data)
    names = {c['id']: c['name'] for c in table['columns']}
    return [{names[k]: v for k, v in r['cellValuesByColumnId'].items() if k in names} for r in table['rows']]
