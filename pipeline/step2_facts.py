"""Step 2: facts about every place that appears in a link, from Wikidata.

Output: cache/facts_*.json (one file per property group)
"""
import time

from common import api, cached, chunks, qid, sparql

# one query per property group keeps multi-valued properties from multiplying each other
QUERIES = {
    "label": ("""SELECT ?i ?l WHERE { VALUES ?i { %s }
        SERVICE wikibase:label { bd:serviceParam wikibase:language
          "en,mul,fr,de,es,it,pl,nl,pt,cs,sv,tr,uk,ru,zh,ja". ?i rdfs:label ?l } }""", 800),
    "coord": ("SELECT ?i ?c WHERE { VALUES ?i { %s } ?i wdt:P625 ?c }", 1500),
    "country": ("SELECT ?i ?c WHERE { VALUES ?i { %s } ?i wdt:P17 ?c }", 1500),
    "type": ("SELECT ?i ?c WHERE { VALUES ?i { %s } ?i wdt:P31 ?c }", 1200),
    "wiki": ("""SELECT ?i ?v WHERE { hint:Query hint:optimizer "None" . VALUES ?i { %s } ?a schema:about ?i .
        ?a schema:isPartOf <https://en.wikipedia.org/> . ?a schema:name ?v }""", 800),
    "links": ("SELECT ?i ?v WHERE { VALUES ?i { %s } ?i wikibase:sitelinks ?v }", 1500),
    "pop": ("""SELECT ?i ?v ?t ?r WHERE { VALUES ?i { %s } ?i p:P1082 ?s .
        ?s ps:P1082 ?v ; wikibase:rank ?r . FILTER(?r != wikibase:DeprecatedRank)
        OPTIONAL { ?s pq:P585 ?t } }""", 300),
    "area": ("""SELECT ?i ?v ?r WHERE { VALUES ?i { %s } ?i p:P2046 ?s .
        ?s psn:P2046/wikibase:quantityAmount ?v ; wikibase:rank ?r . FILTER(?r != wikibase:DeprecatedRank) }""", 1000),
    "elev": ("""SELECT ?i ?v WHERE { VALUES ?i { %s } ?i p:P2044 ?s .
        ?s psn:P2044/wikibase:quantityAmount ?v ; a wikibase:BestRank }""", 1200),
    "inception": ("""SELECT ?i ?v ?p WHERE { VALUES ?i { %s } ?i p:P571/psv:P571 ?n .
        ?n wikibase:timeValue ?v ; wikibase:timePrecision ?p }""", 1200),
    "image": ("SELECT ?i ?v WHERE { VALUES ?i { %s } ?i wdt:P18 ?v }", 1500),
    "native": ("SELECT ?i ?v WHERE { VALUES ?i { %s } ?i wdt:P1705 ?v }", 1500),
    "capital": ("SELECT ?i ?c WHERE { VALUES ?i { %s } ?i wdt:P1376 ?c . ?c wdt:P31 wd:Q3624078 }", 1500),
    # which twin statements cite an actual source (a URL or a work), rather than nothing
    "refs": ("""SELECT DISTINCT ?i ?c WHERE { VALUES ?i { %s } ?i p:P190 ?s . ?s ps:P190 ?c ; prov:wasDerivedFrom ?r .
        { ?r pr:P854 ?x } UNION { ?r pr:P248 ?x } }""", 1200),
}


def run(q, n, items):
    out, queue = [], list(chunks(items, n))
    while queue:
        ch = queue.pop(0)
        try:
            rows = sparql(q % " ".join("wd:" + x for x in ch))
        except ValueError:  # cut-off answer (the query timed out half way): halve the batch and retry
            if len(ch) < 20:
                raise
            queue[:0] = [ch[:len(ch) // 2], ch[len(ch) // 2:]]
            time.sleep(5)
            continue
        out += [{k: (qid(v) if v.startswith("http://www.wikidata.org/entity/Q") else v)
                 for k, v in r.items()} for r in rows]
        time.sleep(1.5)
    return out


if __name__ == "__main__":
    wd = cached("links_wikidata.json", lambda: None)
    wp = cached("links_wikipedia.json", lambda: None)
    items = sorted({x for L in (wd, wp) for r in L for x in r[:2]}, key=lambda s: int(s[1:]))
    print("places:", len(items))
    for name, (q, n) in QUERIES.items():
        t = time.time()
        r = cached(f"facts_{name}.json", lambda: run(q, n, items))
        print(f"  {name}: {len(r)} rows, {len({x['i'] for x in r})} places, {time.time() - t:.0f}s")

    # countries: name, ISO code, whether it still exists
    cs = sorted({x["c"] for x in cached("facts_country.json", lambda: [])})
    rows = cached("countries.json", lambda: sparql("""SELECT ?i ?l ?iso ?end WHERE { VALUES ?i { %s }
        ?i rdfs:label ?l . FILTER(LANG(?l) = "en") OPTIONAL { ?i wdt:P297 ?iso } OPTIONAL { ?i wdt:P576 ?end } }"""
        % " ".join("wd:" + c for c in cs)))
    print("countries:", len(rows))

    # type classes: which of them are kinds of settlement / administrative unit / region / country
    ts = sorted({x["c"] for x in cached("facts_type.json", lambda: [])})
    print("type classes:", len(ts))

    def classes():
        out = {}
        for nm, root in {"settlement": "Q486972", "admin": "Q56061", "first": "Q10864048",
                         "municipality": "Q15284", "country": "Q6256", "school": "Q2385804",
                         "second": "Q13220204"}.items():
            hits = []
            for ch in chunks(ts, 400):
                hits += [qid(r["c"]) for r in sparql(
                    "SELECT DISTINCT ?c WHERE { VALUES ?c { %s } ?c wdt:P279* wd:%s }"
                    % (" ".join("wd:" + c for c in ch), root))]
                time.sleep(1.5)
            out[nm] = sorted(set(hits))
            print("   ", nm, len(out[nm]))
        return out
    cached("classes.json", classes)
    cached("class_labels.json", lambda: [
        {"i": qid(r["i"]), "l": r["l"]} for ch in chunks(ts, 800) for r in sparql(
            'SELECT ?i ?l WHERE { VALUES ?i { %s } ?i rdfs:label ?l . FILTER(LANG(?l)="en") }'
            % " ".join("wd:" + c for c in ch))])

    # the few places with no coordinates on Wikidata: take them from their Wikipedia article
    def from_wikipedia():
        have = {r["i"] for r in cached("facts_coord.json", lambda: [])}
        titles = {r["v"]: r["i"] for r in cached("facts_wiki.json", lambda: []) if r["i"] not in have}
        out = {}
        for ch in chunks(sorted(titles), 50):
            for pg in api({"action": "query", "prop": "coordinates", "colimit": "max",
                           "titles": "|".join(ch)})["query"]["pages"]:
                c = (pg.get("coordinates") or [{}])[0]
                if "lat" in c and c.get("globe", "earth") == "earth":
                    out[titles[pg["title"]]] = [c["lon"], c["lat"]]
        return out
    print("coordinates from Wikipedia:", len(cached("coord_wiki.json", from_wikipedia)))
