"""Shared helpers: polite Wikimedia API access with an on-disk cache."""
import gzip
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

CACHE = os.environ.get("CACHE_DIR") or os.path.join(os.path.dirname(os.path.abspath(__file__)), "cache")
os.makedirs(CACHE, exist_ok=True)
UA = "generic-data-script/1.0"

sys.stdout.reconfigure(encoding="utf-8", line_buffering=True)


def _open(req, timeout):
    with urllib.request.urlopen(req, timeout=timeout) as r:
        raw = r.read()
        if r.headers.get("Content-Encoding") == "gzip":
            raw = gzip.decompress(raw)
        return raw


def http(url, data=None, accept="application/json", timeout=120, tries=7):
    body = urllib.parse.urlencode(data).encode() if data else None
    req = urllib.request.Request(url, data=body, headers={
        "User-Agent": UA, "Accept": accept, "Accept-Encoding": "gzip"})
    for i in range(tries):
        try:
            return _open(req, timeout)
        except urllib.error.HTTPError as e:
            ra = e.headers.get("Retry-After") or ""
            wait = int(ra) if ra.isdigit() else 5 * (i + 1)
            if e.code in (429, 500, 502, 503, 504) and i < tries - 1:
                time.sleep(min(wait, 65))
                continue
            raise
        except Exception:
            if i == tries - 1:
                raise
            time.sleep(5 * (i + 1))


_last = [0.0]


def api(params, host="en.wikipedia.org"):
    """MediaWiki API call, POSTed so long title lists fit.

    Anonymous clients get about 10 calls a minute, so calls are spaced out to stay under that.
    """
    p = {"format": "json", "formatversion": "2", "maxlag": "5", **params}
    for _ in range(12):
        time.sleep(max(0, _last[0] + 6.3 - time.time()))
        _last[0] = time.time()
        d = json.loads(http(f"https://{host}/w/api.php", data=p))
        if d.get("error", {}).get("code") == "maxlag":
            time.sleep(5)
            continue
        if "error" in d:
            raise RuntimeError(d["error"])
        return d
    raise RuntimeError("maxlag: gave up")


def cached(name, fn):
    path = os.path.join(CACHE, name)
    if os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    v = fn()
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(v, f, ensure_ascii=False)
    os.replace(tmp, path)
    return v


def sparql(q):
    raw = http("https://query.wikidata.org/sparql", data={"query": q},
               accept="application/sparql-results+json", timeout=100)
    d = json.loads(raw)
    return [{k: v["value"] for k, v in b.items()} for b in d["results"]["bindings"]]


def qid(iri):
    return iri.rsplit("/", 1)[-1]


def chunks(xs, n):
    xs = list(xs)
    for i in range(0, len(xs), n):
        yield xs[i:i + n]
