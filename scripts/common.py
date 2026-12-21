"""Společné pomocné funkce pro stahovací skripty."""
import json, os, time, urllib.error, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HF_API = 'https://huggingface.co/api/models'
DATA = os.path.join(ROOT, 'data')


def get(url, tries=6, pause=0.6):
    """Stáhne URL (bajty). Opakuje jen dočasné chyby (429, 5xx, síť); 404 apod. vyhodí hned."""
    time.sleep(pause)  # šetrně k limitům anonymního API
    for i in range(tries):
        try:
            with urllib.request.urlopen(url, timeout=30) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            if e.code != 429 and e.code < 500 or i == tries - 1:
                raise
        except (urllib.error.URLError, TimeoutError):
            if i == tries - 1:
                raise
        time.sleep(20 * (i + 1))


def get_json(url, **kw):
    return json.loads(get(url, **kw))
