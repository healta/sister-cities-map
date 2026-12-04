"""Step 1: collect every twin-town link from Wikidata and from Wikipedia's list pages.

Output: cache/links_wikidata.json, cache/links_wikipedia.json
"""
import json
import re
import time

from common import api, cached, chunks, qid, sparql


# ---------- Wikidata ----------
def fetch_wikidata():
    rows = sparql("""SELECT ?a ?b ?start ?end ?rank WHERE {
      ?a p:P190 ?st . ?st ps:P190 ?b ; wikibase:rank ?rank .
      OPTIONAL { ?st pq:P580 ?start } OPTIONAL { ?st pq:P582 ?end }
      FILTER(isIRI(?b)) }""")

    def yr(s):
        return int(s[:4]) if s and re.match(r"\d{4}-", s) else None

    out = []
    for r in rows:
        if r["rank"].endswith("DeprecatedRank"):
            continue
        a, b = qid(r["a"]), qid(r["b"])
        if not (re.fullmatch(r"Q\d+", a) and re.fullmatch(r"Q\d+", b)) or a == b:
            continue
        out.append([a, b, yr(r.get("start")), yr(r.get("end")), bool(r.get("end"))])
    return out


# ---------- Wikipedia ----------
def list_pages():
    titles = []
    for prefix in ("List of twin towns", "List of sister cities"):
        p = {"action": "query", "list": "allpages", "apprefix": prefix, "aplimit": "500",
             "apfilterredir": "nonredirects"}
        titles += [x["title"] for x in api(p)["query"]["allpages"]]
    return titles


def wikitext(titles):
    out = {}
    for ch in chunks(titles, 20):
        p = {"action": "query", "prop": "revisions", "rvprop": "content", "rvslots": "main",
             "titles": "|".join(ch)}
        cont = {}
        while True:
            d = api({**p, **cont})
            for pg in d["query"]["pages"]:
                if pg.get("revisions"):
                    out[pg["title"]] = pg["revisions"][0]["slots"]["main"]["content"]
            if "continue" not in d:
                break
            cont = d["continue"]
    return out


REF = re.compile(r"<ref[^>/]*/>|<ref[^>]*>.*?</ref>|<!--.*?-->", re.S | re.I)
LINK = re.compile(r"\[\[([^\[\]|#]+)(?:#[^\[\]|]*)?(?:\|([^\[\]]*))?\]\]")
HEAD = re.compile(r"^\s*[;*]?\s*'''(.+?)'''")


def links_in(s):
    return [x for x in LINK.finditer(s)
            if not re.match(r"(?i)\s*:?(file|image|category):", x.group(1))]


def parse_lists(text):
    """Most pages:  '''[[City]]'''  followed by  *{{flagicon|X}} [[Twin]], Country
    The Philippine ones:  *'''[[City]]'''  followed by  :{{flagicon|X}} [[Twin]], Country"""
    cur, out = None, []
    for line in text.split("\n"):
        if re.match(r"^\s*=+", line):
            cur = None
            if re.search(r"see also|references|notes|external", line, re.I):
                break
            continue
        m = HEAD.match(line)
        if m:
            found = links_in(m.group(1))
            cur = found[0].group(1).strip() if found else None
            continue
        if re.match(r"^\s*[*:]", line) and cur:
            found = links_in(line)
            if not found:
                continue
            y = re.search(r"(?:since|\()\s*((?:19|20)\d\d)\b", line[found[0].end():])
            out.append([cur, found[0].group(1).strip(), int(y.group(1)) if y else None])
    return out


def parse_tables(text):
    """Florida and Maryland: wikitables with columns  jurisdiction | twin | country | year"""
    out = []
    text = re.sub(r"<includeonly>.*?</includeonly>|</?onlyinclude>|</?noinclude>", "", text, flags=re.S)
    for table in re.findall(r"\{\|.*?\n\|\}", text, re.S):
        cur, left = None, 0
        for row in re.split(r"\n\|-[^\n]*", table)[1:]:
            cells = []
            for line in row.split("\n"):
                if line.startswith("|") and not line.startswith("|}"):
                    cells += re.split(r"\|\|", re.sub(r"^\|{1,2}", "", line))
            if len(cells) < 2:
                continue
            if left > 0:
                left -= 1
            else:
                m = re.search(r'rowspan\s*=\s*"?(\d+)', cells[0])
                left = int(m.group(1)) - 1 if m else 0
                found = links_in(cells.pop(0))
                cur = found[0].group(1).strip() if found else None
            found = links_in(cells[0]) if cells else []
            if cur and found:
                y = re.search(r"\b((?:19|20)\d\d)\b", " ".join(cells[2:]))
                out.append([cur, found[0].group(1).strip(), int(y.group(1)) if y else None])
    return out


def parse(text):
    text = REF.sub("", text)
    return parse_lists(text) or parse_tables(text)


def resolve_direct(titles):
    """Exact article titles -> Wikidata ids, in bulk through the query service."""
    out = {}
    for ch in chunks(sorted(titles), 1500):
        vals = " ".join(json.dumps(t, ensure_ascii=False) + "@en" for t in ch)
        rows = sparql("""SELECT ?t ?item WHERE { VALUES ?t { %s }
          ?art schema:name ?t ; schema:isPartOf <https://en.wikipedia.org/> ; schema:about ?item .
          FILTER NOT EXISTS { ?item wdt:P31 wd:Q4167410 } }""" % vals)
        for r in rows:
            out[r["t"]] = qid(r["item"])
        print("  direct", len(out))
        time.sleep(3)
    return out


def resolve_redirects(titles):
    """The rest (mostly redirects) go through the MediaWiki API, 50 at a time."""
    out = {}
    for ch in chunks(sorted(titles), 50):
        d = api({"action": "query", "prop": "pageprops", "ppprop": "wikibase_item|disambiguation",
                 "redirects": "1", "titles": "|".join(ch)})["query"]
        chain = {}
        for k in ("normalized", "redirects"):
            for x in d.get(k, []):
                # a redirect to a section lands on some broader topic, not on that place
                chain[x["from"]] = None if x.get("tofragment") else x["to"]
        pages = {p["title"]: p for p in d["pages"]}
        for t in ch:
            cur, seen = t, set()
            while cur in chain and cur not in seen:
                seen.add(cur)
                cur = chain[cur]
            p = pages.get(cur) if cur else None
            pp = (p or {}).get("pageprops", {})
            if p and "disambiguation" not in pp and pp.get("wikibase_item"):
                out[t] = pp["wikibase_item"]
    return out


def title(s):
    s = s.replace("_", " ").strip()
    return s[:1].upper() + s[1:]


if __name__ == "__main__":
    wd = cached("links_wikidata.json", fetch_wikidata)
    print("Wikidata statements:", len(wd))

    titles = cached("list_titles.json", list_pages)
    print("Wikipedia list pages:", len(titles))
    texts = cached("list_texts.json", lambda: wikitext(titles))
    raw, counts = [], {}
    for t, txt in texts.items():
        r = [[title(a), title(b), y] for a, b, y in parse(txt)]
        raw += r
        counts[t] = len(r)
    print("parsed entries:", len(raw))
    print("pages with nothing parsed:", [t for t, c in counts.items() if c == 0])
    names = {x[0] for x in raw} | {x[1] for x in raw}
    print("distinct names:", len(names))
    ids = cached("titles_direct.json", lambda: resolve_direct(names))
    rest = names - set(ids)
    print("need redirect lookup:", len(rest))
    ids = {**ids, **cached("titles_redirect.json", lambda: resolve_redirects(rest))}
    print("resolved:", len(ids), "of", len(names))
    wp = [[ids[a], ids[b], y] for a, b, y in raw if a in ids and b in ids and ids[a] != ids[b]]
    wp = cached("links_wikipedia.json", lambda: wp)

    def und(links):
        return {tuple(sorted(x[:2])) for x in links}

    A, B = und(wd), und(wp)
    print("undirected  wikidata", len(A), " wikipedia", len(B), " both", len(A & B), " union", len(A | B))
