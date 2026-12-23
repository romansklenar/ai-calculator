"""Shared helpers for the fetch scripts."""
import json, os, re, threading, time, urllib.error, urllib.request
from concurrent.futures import ThreadPoolExecutor

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HF_API = 'https://huggingface.co/api/models'
DATA = os.path.join(ROOT, 'data')
PROBLEMS = os.path.join(ROOT, 'log', 'problems.md')  # collected during a refresh, reported by the workflow as a GitHub issue


WORKERS = 8 if os.environ.get('HF_TOKEN') else 4  # parallel downloads
_resume = 0.0  # no Hugging Face API request before this time
_lock = threading.Lock()


def _respect_limit(headers):
    """Hugging Face reports the remaining API quota (ratelimit: "api";r=remaining;t=seconds to reset): wait before it runs out."""
    global _resume
    m = re.search(r'"api";r=(\d+);t=(\d+)', headers.get('ratelimit') or '')
    if m and int(m[1]) <= 2 * WORKERS:
        with _lock:
            if time.time() + int(m[2]) > _resume + 1:
                print(f'Hugging Face API quota used up, waiting {m[2]} s', flush=True)
            _resume = max(_resume, time.time() + int(m[2]) + 1)


def get(url, tries=6, headers=None):
    """Fetches a URL (bytes). Retries only transient errors (429, 5xx, network); 404 and similar raise immediately."""
    req = urllib.request.Request(url, headers=headers or {})
    api = url.startswith(HF_API)
    if os.environ.get('HF_TOKEN') and url.startswith('https://huggingface.co/'):  # optional higher rate limits (GitHub Actions secret)
        req.add_header('Authorization', 'Bearer ' + os.environ['HF_TOKEN'])
    for i in range(tries):
        while api and (wait := _resume - time.time()) > 0:
            time.sleep(wait)
        delay = 5 * 2 ** i  # 5, 10, 20... s
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                if api:
                    _respect_limit(r.headers)
                return r.read()
        except urllib.error.HTTPError as e:
            if e.code != 429 and e.code < 500 or i == tries - 1:
                raise
            if e.code == 429 and api:
                _respect_limit(e.headers)
        except (urllib.error.URLError, TimeoutError):
            if i == tries - 1:
                raise
        time.sleep(delay)


def each(fn, items):
    """Runs fn for all items in parallel and yields (item, result) in the original order. fn must handle its own errors."""
    items = list(items)
    with ThreadPoolExecutor(WORKERS) as pool:
        yield from zip(items, pool.map(fn, items))


def get_json(url, **kw):
    return json.loads(get(url, **kw))


def problem(text):
    """Records a problem that did not stop the refresh, so that it does not go unnoticed."""
    print('::warning::' + text)
    os.makedirs(os.path.dirname(PROBLEMS), exist_ok=True)
    with open(PROBLEMS, 'a') as f:
        f.write(f'- {text}\n')
