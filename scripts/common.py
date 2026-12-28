"""Shared helpers for the fetch scripts."""
import glob, http.client, json, os, re, threading, time, urllib.error, urllib.request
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
        except (OSError, http.client.HTTPException):  # network: refused, reset, timeout, incomplete response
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


FETCH_ERRORS = (OSError, http.client.HTTPException, ValueError, KeyError, TypeError, IndexError, AttributeError)  # source down or returning something unexpected


def model_ids():
    """Ids of all models saved by fetch_models.py."""
    return [json.load(open(f))['id'] for f in sorted(glob.glob(os.path.join(DATA, 'cfg', '*.api.json')))]


def update(path, fn, ids, what, show):
    """Runs fn(id) for all ids and saves {id: result} to path. A model whose fn raises keeps its previous data and is reported."""
    old = json.load(open(path)) if os.path.exists(path) else {}
    known = set(model_ids())
    res, failed = {k: v for k, v in old.items() if k in known}, []

    def safe(mid):
        try:
            return fn(mid)
        except Exception as e:
            return e

    for mid, r in each(safe, ids):
        if isinstance(r, Exception):
            print('error', mid, r)
            failed.append(mid)
        else:
            res[mid] = r
            print(mid, show(r))
    if failed:
        problem(f'{what} of {len(failed)} models could not be fetched, previous data kept: {", ".join(failed)}.')
    with open(path, 'w') as f:
        json.dump(res, f, indent=0)


def problem(text):
    """Records a problem that did not stop the refresh, so that it does not go unnoticed."""
    text = ' '.join(text.split())  # one line: names from other people's data must not start a workflow command or a new item
    print('::warning::' + text)
    os.makedirs(os.path.dirname(PROBLEMS), exist_ok=True)
    with open(PROBLEMS, 'a') as f:
        f.write(f'- {text}\n')
