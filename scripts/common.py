"""Shared helpers for the fetch scripts."""
import json, os, time, urllib.error, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HF_API = 'https://huggingface.co/api/models'
DATA = os.path.join(ROOT, 'data')
PROBLEMS = os.path.join(ROOT, 'log', 'problems.md')  # collected during a refresh, reported by the workflow as a GitHub issue


def get(url, tries=6, pause=0.6, headers=None):
    """Fetches a URL (bytes). Retries only transient errors (429, 5xx, network); 404 and similar raise immediately."""
    time.sleep(pause)  # be gentle with anonymous API rate limits
    req = urllib.request.Request(url, headers=headers or {})
    if os.environ.get('HF_TOKEN') and '://huggingface.co/' in url:  # optional higher rate limits (GitHub Actions secret)
        req.add_header('Authorization', 'Bearer ' + os.environ['HF_TOKEN'])
    for i in range(tries):
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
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


def problem(text):
    """Records a problem that did not stop the refresh, so that it does not go unnoticed."""
    print('::warning::' + text)
    os.makedirs(os.path.dirname(PROBLEMS), exist_ok=True)
    with open(PROBLEMS, 'a') as f:
        f.write(f'- {text}\n')
