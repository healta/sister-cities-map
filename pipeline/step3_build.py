"""Step 3: clean and merge everything into data/cities.js, the one file the map reads.

Run with --all to keep the weak, unsourced claims too.
"""
import collections
import datetime
import json
import math
import os
import re
import sys
import unicodedata
import urllib.parse

from common import CACHE, cached, qid

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "..", "data", "cities.js")


def load(name):
    with open(os.path.join(CACHE, name), encoding="utf-8") as f:
        return json.load(f)


def group(name, val="c"):
    g = collections.defaultdict(list)
    for r in load(f"facts_{name}.json"):
        g[r["i"]].append(r[val])
    return g


# ------------------------------------------------------------- which places to keep
labels = {r["i"]: r["l"] for r in load("facts_label.json")}
types = group("type")
classes = {k: set(v) for k, v in load("classes.json").items()}
class_label = {r["i"]: r["l"] for r in load("class_labels.json")}
coords = {}
for r in load("facts_coord.json"):
    m = re.match(r"Point\(([-\d.eE]+) ([-\d.eE]+)\)", r["c"])
    if m and r["i"] not in coords:
        coords[r["i"]] = (float(m.group(1)), float(m.group(2)))
for i, (x, y) in load("coord_wiki.json").items():
    coords.setdefault(i, (x, y))
sitelinks = {r["i"]: int(r["v"]) for r in load("facts_links.json")}

# Wikidata files many local governments only as "administrative units", so for places not marked as a
# settlement or municipality, the names of their classes decide.
TOWNISH = re.compile(
    r"\b(city|cities|town|municipalit(?:y|ies)|commune|borough|village|county-level|local government area|shire|"
    r"council area|unitary authority|principal area|non-metropolitan district|county of (?:South Korea|China)|"
    r"civil parish|community|freguesia|parish|ward|quarter|neighbou?rhood|city district|urban district|"
    r"Samtgemeinde|Verbandsgemeinde|autonomous city|"
    r"district of (?:Seoul|Busan|Daegu|Incheon|Gwangju|Daejeon|Ulsan|South Korea|New Zealand|Peru|El Salvador|"
    r"Costa Rica|Turkey|Taiwan|the Philippines|Hong Kong|Macau|Vienna|Budapest|Prague|Berlin|Paris|Warsaw)|"
    r"canton of Costa Rica|arrondissement of Paris|territorial demarcation|former local government area)\b")
NOT_TOWNISH = {"Option municipality", "municipal district", "city-state", "autonomous community of Spain"}
REGION = re.compile(
    r"\b(country|countries|sovereign|state|states|realm|republic|province|provinces|prefecture|region|oblast|raion|"
    r"powiat|voivodeship|governorate|department|rural district|federal subject|federative unit|county|counties|"
    r"District of Bavaria|district of (?:Lower|Rhine|Saxony|Thuringia|Schles|Hesse|Baden|Brandenburg|Germany|"
    r"Mecklenburg|Moldova|Belarus|Kazakhstan|Tanzania|Rwanda|Pakistan|India|Mongolia|Bangladesh)\S*|"
    r"autonomous community|autonomous prefecture|autonomous okrug|canton of (?:France|Switzerland)|"
    r"lieutenancy|intermunicipal|métropole|electoral unit|school|lyc[ée]e|gymnasium|college|university|station|"
    r"educational|organi[sz]ation|protected area|reserve|park|valley|mountain\w*|river|lake|archaeological|peninsula|"
    r"airport|bridge|museum|company|association|church|monastery|castle|disambiguation|human|street|building|garden|heritage|landscape|legislature|coast|cape|pilgrimage|Mkhare|zone of Ethiopia)\b", re.I)


def is_town(q):
    ts = set(types.get(q, ()))
    if not ts or ts & (classes["settlement"] | classes["municipality"]):
        return True
    names = [class_label.get(t, "") for t in ts]
    if any(TOWNISH.search(n) and n not in NOT_TOWNISH for n in names):
        return True
    if any(REGION.search(n) or n == "municipal district" for n in names):
        # US and Taiwanese sister-city programmes are often run by the county
        return any(n.startswith(("county of", "county in the United", "county of Taiwan")) for n in names) \
            and bool({"Q30", "Q865"} & set(raw_country.get(q, ())))
    return True


# ------------------------------------------------------------- countries
country_rows = {}
raw_country = group("country")
for r in load("countries.json"):
    c = qid(r["i"])
    e = country_rows.setdefault(c, {"name": r["l"], "iso": None, "dead": False})
    e["iso"] = e["iso"] or (r.get("iso") or "").lower() or None
    e["dead"] = e["dead"] or bool(r.get("end"))
SAME = {"Q756617": "Q35", "Q29999": "Q55"}  # Kingdom of Denmark / of the Netherlands -> the country people mean
RENAME = {"People's Republic of China": "China", "Czech Republic": "Czechia", "State of Palestine": "Palestine",
          "Republic of Ireland": "Ireland", "Kingdom of the Netherlands": "Netherlands", "The Bahamas": "Bahamas",
          "Federated States of Micronesia": "Micronesia", "Turkish Republic of Northern Cyprus": "Northern Cyprus"}
ISO_FIX = {"Q55": "nl", "Q35": "dk", "Q1246": "xk"}


DISPUTED = [("Q212", "Q159"), ("Q1246", "Q403"), ("Q801", "Q219060"), ("Q6250", "Q1028")]  # shown with both names
_country = {}


def candidates(q):
    cs = list(dict.fromkeys(SAME.get(c, c) for c in raw_country.get(q, ())))
    alive = [c for c in cs if c in country_rows and not country_rows[c]["dead"]]
    with_iso = [c for c in alive if country_rows[c]["iso"] or c in ISO_FIX]
    return with_iso or alive


def country_of(q):
    if q in _country:
        return _country[q]
    cs = candidates(q)
    for pair in DISPUTED:
        if set(pair) <= set(cs):
            cs = list(pair)
            break
    else:
        if len(cs) > 1:   # a slip in the data: side with the nearest places that have one clear country
            x, y = coords.get(q, (0, 0))
            near = sorted((p for p in coords if abs(coords[p][1] - y) < 3 and abs(coords[p][0] - x) < 5
                           and len(candidates(p)) == 1), key=lambda p: (coords[p][0] - x) ** 2 + (coords[p][1] - y) ** 2)[:7]
            votes = collections.Counter(candidates(p)[0] for p in near)
            cs = [max(cs, key=lambda c: votes[c])]
    _country[q] = cs
    return cs


# ------------------------------------------------------------- numbers
def population(rows):
    best = [r for r in rows if r["r"].endswith("PreferredRank")] or rows
    everything, vals = [], []
    for r in rows:
        try:
            v = int(float(r["v"]))
        except ValueError:
            continue
        t = r.get("t", "")
        y = int(t[:4]) if re.match(r"\d{4}-", t) else 0
        if 0 < v < 60_000_000 and y <= datetime.date.today().year:
            everything.append((y, v))
            if r in best:
                vals.append((y, v))
    vals = [x for x in vals if x[1] >= 10]
    if not vals:
        return 0, 0
    # newest figure, unless it is wildly off the place's other figures (a typo, or the whole province's number)
    typical = sorted(v for _, v in everything)[len(everything) // 2]
    for y, v in sorted(vals, reverse=True):
        if len(everything) < 3 or typical / 5 <= v <= typical * 5:
            return v, y
    return max(vals)[1], max(vals)[0]


SPARSE = {"au", "ca", "gl", "dk", "us", "ru", "cn", "mn", "ar", "cl", "br", "bo", "py", "pe", "kz", "na", "bw", "ml", "ne",
          "td", "mr", "ly", "dz", "sa", "om", "is", "no", "se", "fi", "eh", "ma", "mx", "nz", "za", "cd", "cg", "ga"}


# wrong unit on Wikidata, but within the limits below: Queimados, Agadir, Ariel, Baikonur, Gorzyce
BAD_AREA = {"Q1800756", "Q170525", "Q169310", "Q165413", "Q554858"}


def plausible_area(vals, pop, iso):
    """Several sources mix up hectares, square metres and km2; keep only values that give a believable density."""
    good = []
    for v in vals:
        if not 0.01 < v < 200_000:
            continue
        d = pop / v if pop else None
        if d is not None and (d > 45_000 or (d < 0.6 and iso not in SPARSE) or d < 0.02):
            continue
        if v > 30_000 and iso not in SPARSE:
            continue
        good.append(v)
    return middle(good)


def middle(vals):
    vals = sorted(vals)
    return vals[len(vals) // 2] if vals else None


def century(n):
    suf = "th" if 10 <= n % 100 <= 20 else {1: "st", 2: "nd", 3: "rd"}.get(n % 10, "th")
    return f"{n}{suf} century"


def established(rows):
    out = []
    for v, p in rows:
        m = re.match(r"(-?)(\d{4,})-", v)
        if not m:
            continue
        y, p = int(m.group(2)), int(p)
        if y == 0:
            continue
        bc = m.group(1) == "-"
        if bc and p >= 9:
            y += 1  # exact years are exported with a year zero: -0752 is 753 BC
        if p >= 9:
            txt = f"{y} BC" if bc else str(y)
        elif p == 8:
            txt = f"{y // 10 * 10}s" + (" BC" if bc else "")
        elif p == 7:
            txt = century((y + 99) // 100) + (" BC" if bc else "")
        else:
            continue
        out.append((-y if bc else y, txt))
    return min(out)[1] if out else 0


pops, areas, elevs, incep = (collections.defaultdict(list) for _ in range(4))
for r in load("facts_pop.json"):
    pops[r["i"]].append(r)
for r in load("facts_area.json"):
    areas[r["i"]].append((r["r"].endswith("PreferredRank"), float(r["v"]) / 1e6))
for r in load("facts_elev.json"):
    elevs[r["i"]].append(float(r["v"]))
for r in load("facts_inception.json"):
    incep[r["i"]].append((r["v"], r["p"]))
images = {i: urllib.parse.unquote(v[0].rsplit("/", 1)[-1]) for i, v in group("image", "v").items()}
native = {i: v[0] for i, v in group("native", "v").items()}
wiki = {r["i"]: r["v"] for r in load("facts_wiki.json")}
capital = group("capital")
# Wikidata also lists former capitals: New York, Bonn, Versailles, Coimbra, Kutaisi, Abidjan, Nafplio, Dar es Salaam,
# Aden, Rio de Janeiro, Lagos, Zomba, Cetinje, Auckland, Yangon, Bujumbura
for q in ("Q60 Q586 Q621 Q45412 Q172415 Q1515 Q202337 Q1960 Q131694 Q8678 Q8673 Q219117 Q173338 Q37100 Q37995 Q3854").split():
    capital.pop(q, None)

# ------------------------------------------------------------- merge duplicates
wd, wp = load("links_wikidata.json"), load("links_wikipedia.json")
everything = {x for L in (wd, wp) for r in L for x in r[:2]}
keep = {q for q in everything if q in coords and is_town(q) and q in labels and not re.fullmatch(r"Q\d+", labels[q])
        and country_of(q)}

TRIM = re.compile(
    r"^(?:the\s+)?(?:(?:metropolitan|district|local|rural|urban|london|royal|special|former)\s+)*"
    r"(?:city|town|municipality|commune|borough|village|comune|gmina|hromada|shire)(?:\s+and\s+borough)?\s+of\s+|^gmina\s+|"
    r"\s+(?:(?:metropolitan|district|local|city|town|urban|rural|regional|special|state|municipal)\s+)*"
    r"(?:municipality|commune|city|town|township|hromada|district|okrug|council|shire|region|parish|canton)\s*$", re.I)


def norm(s):
    s = "".join(c for c in unicodedata.normalize("NFD", s) if not unicodedata.combining(c)).lower()
    prev = None
    while prev != s:
        prev, s = s, TRIM.sub("", s).strip()
    return re.sub(r"[^\w]+", " ", s).strip()


def km(a, b):
    (x1, y1), (x2, y2) = coords[a], coords[b]
    p = math.radians
    s = math.sin(p(y2 - y1) / 2) ** 2 + math.cos(p(y1)) * math.cos(p(y2)) * math.sin(p(x2 - x1) / 2) ** 2
    return 12742 * math.asin(min(1, math.sqrt(s)))


buckets = collections.defaultdict(list)
for q in sorted(keep, key=lambda q: int(q[1:])):
    buckets[(norm(labels[q]), country_of(q)[0])].append(q)
parent = {q: q for q in keep}
# one place, two Wikidata items with different names: duplicate -> the one to show
ALIAS = {
    "Q23306": "Q84", "Q240": "Q239", "Q9005": "Q239", "Q613": "Q612", "Q487704": "Q18094", "Q3305075": "Q173338",
    "Q188705": "Q111409", "Q2279198": "Q8969", "Q1533546": "Q219417", "Q2796543": "Q472822", "Q1158104": "Q921052",
    "Q252205": "Q192898", "Q291780": "Q106896", "Q1094328": "Q189361", "Q60847808": "Q185075", "Q57782245": "Q192393",
    "Q2157253": "Q781245", "Q21979810": "Q220684", "Q845307": "Q18812162", "Q853708": "Q158095", "Q854113": "Q158095",
    "Q3252409": "Q38888", "Q56420876": "Q193190", "Q1952899": "Q176924", "Q2317245": "Q2114866",
}
neighbours = collections.defaultdict(set)
for L in (wd, wp):
    for r in L:
        neighbours[r[0]].add(r[1])
        neighbours[r[1]].add(r[0])


def find(q):
    while parent[q] != q:
        parent[q] = parent[parent[q]]
        q = parent[q]
    return q


merged, merge_log = 0, []
for qs in buckets.values():
    for i, a in enumerate(qs):
        for b in qs[i + 1:]:
            if find(a) == find(b):
                continue
            # two places of the very same kind are usually neighbours that share a name (both Kansas Cities);
            # they are one place recorded twice only if they also share twins
            shared = len(neighbours[a] & neighbours[b])
            if set(types.get(a, ())) & set(types.get(b, ())) and not (
                    shared >= 2 and shared >= .4 * min(len(neighbours[a]), len(neighbours[b]))):
                continue
            renamed = labels[a].lower() != labels[b].lower()
            # in Lithuania these cities are separate from the district municipality named after them
            if any(re.fullmatch("(Vilnius|Kaunas|Klaipėda|Šiauliai|Panevėžys|Alytus) District Municipality", labels[x])
                   for x in (a, b)):
                continue
            d = km(a, b)
            if d < (35 if renamed else 12):
                # the better-known item (more Wikipedia editions) stands for both
                hi, lo = sorted((find(a), find(b)), key=lambda q: -sitelinks.get(q, 0))
                parent[lo] = hi
                merged += 1
                merge_log.append((round(d, 1), labels[hi], hi, labels[lo], lo))
for lo, hi in ALIAS.items():
    if lo in everything and hi in keep:
        keep.add(lo)
        parent[lo] = lo if lo not in parent else parent[lo]
        parent[find(lo)] = find(hi)
members = collections.defaultdict(list)
for q in sorted(keep, key=lambda q: int(q[1:])):
    members[find(q)].append(q)
for m in members.values():
    m.sort(key=lambda q: -sitelinks.get(q, 0))

dropped = everything - keep

# ------------------------------------------------------------- links
pairs = {}
today = datetime.date.today().year
for src, rows in (("d", wd), ("p", wp)):
    for r in rows:
        a, b = r[0], r[1]
        if a not in keep or b not in keep:
            continue
        a, b = find(a), find(b)
        if a == b:
            continue
        e = pairs.setdefault((min(a, b), max(a, b)), {"since": 0, "ended": 0, "src": set()})
        e["src"].add(src)
        y = r[2]
        if y and 1800 <= y <= today:
            e["since"] = min(e["since"] or y, y)
        if src == "d" and r[4]:
            y = r[3] or 1
            if y == 1 or y <= today:
                e["ended"] = max(e["ended"], y)
# A Wikidata claim with no date and no source, missing from the Wikipedia list of either city that has one,
# is more often a visit or a friendship than a twinning. Left out unless --all is given.
listed = {find(r[0]) for r in wp if r[0] in keep}
sourced = {tuple(sorted((find(r["i"]), find(r["c"])))) for r in load("facts_refs.json") if r["i"] in keep and r["c"] in keep}
weak = {p for p, e in pairs.items() if e["src"] == {"d"} and not e["since"] and not e["ended"]
        and p not in sourced and (p[0] in listed or p[1] in listed)}
if "--all" not in sys.argv:
    for p in weak:
        del pairs[p]
linked = {q for p in pairs for q in p}
order = sorted(linked, key=lambda q: int(q[1:]))

# ------------------------------------------------------------- write
ckeys, clist = {}, []


def cidx(c):
    if c not in ckeys:
        e = country_rows[c]
        ckeys[c] = len(clist)
        clist.append([RENAME.get(e["name"], e["name"]), ISO_FIX.get(c) or e["iso"] or ""])
    return ckeys[c]


def first(q, table):
    for m in members[q]:
        if table.get(m):
            return table[m]
    return None


rows_out, stats = [], collections.Counter()
pos = {q: i for i, q in enumerate(order)}
for q in order:
    ms = members[q]
    pop, py = 0, 0
    for m in ms:
        pop, py = population(pops.get(m, []))
        if pop:
            break
    a = first(q, areas)
    area = None
    if a and q not in BAD_AREA:
        iso = ISO_FIX.get(country_of(q)[0]) or country_rows[country_of(q)[0]]["iso"]
        area = plausible_area([v for p, v in a if p], pop, iso) or plausible_area([v for _, v in a], pop, iso)
        area = round(area, 1 if area >= 1 else 2) if area else None
    el = first(q, elevs)
    el = middle(el) if el else None
    el = round(el) if el is not None and -430 <= el <= 5200 else None
    w = next((wiki[m] for m in ms if m in wiki), None)
    name = labels[q]
    cap = next((c for m in ms for c in capital.get(m, ()) if c in country_rows and not country_rows[c]["dead"]), None)
    nat = first(q, native) or ""
    lon, lat = coords[q]
    rows_out.append([q, name, round(lon, 4), round(lat, 4), [cidx(c) for c in country_of(q)], pop, py, area, el,
                     established(first(q, incep) or []), cidx(cap) if cap else -1,
                     1 if w == name else (w or 0), nat if nat and nat != name else 0, first(q, images) or 0])
    stats["pop"] += bool(pop)
    stats["area"] += bool(area)
    stats["elev"] += el is not None
    stats["wiki"] += bool(w)
    stats["image"] += bool(rows_out[-1][13])
flat = []
for (a, b), e in sorted(pairs.items(), key=lambda kv: (pos[kv[0][0]], pos[kv[0][1]])):
    flat += [pos[a], pos[b], e["since"], e["ended"]]


# ------------------------------------------------------------- longest separation
# The places that are the most current twinnings apart. Searching from all 24,000 would take minutes, so keep bounds on
# how far each place's furthest place can be, and search only from those that could still hold or share the record.
near = [[] for _ in order]
for (a, b), e in pairs.items():
    if not e["ended"]:
        near[pos[a]].append(pos[b])
        near[pos[b]].append(pos[a])


def steps_from(s):
    dist, ring = {s: 0}, [s]
    while ring:
        following = []
        for u in ring:
            for v in near[u]:
                if v not in dist:
                    dist[v] = dist[u] + 1
                    following.append(v)
        ring = following
    return dist


groups, seen = [], set()
for s in range(len(order)):
    if s not in seen:
        groups.append(sorted(steps_from(s)))
        seen.update(groups[-1])
longest, furthest, searches = 0, set(), 0
for group in sorted(groups, key=len, reverse=True):
    if len(group) <= longest:   # even a straight chain of these would be shorter
        break
    low, high = dict.fromkeys(group, 0), dict.fromkeys(group, len(group))
    todo, outer = set(group), True
    while todo:
        s = max(todo, key=lambda v: (high[v], len(near[v]), -v)) if outer else min(todo, key=lambda v: (low[v], -len(near[v]), v))
        outer = not outer
        dist = steps_from(s)
        searches += 1
        far = max(dist.values())
        if far > longest:
            longest, furthest = far, set()
        if far == longest:
            furthest |= {(min(s, v), max(s, v)) for v, d in dist.items() if d == far}
        for v in todo:
            low[v] = max(low[v], far - dist[v], dist[v])
            high[v] = min(high[v], far + dist[v])
        todo = {v for v in todo if v != s and high[v] >= longest}

data = {"built": datetime.date.today().isoformat(), "countries": clist, "cities": rows_out, "links": flat,
        "longest": {"steps": longest, "pairs": sorted(furthest)}}
os.makedirs(os.path.dirname(OUT), exist_ok=True)
with open(OUT, "w", encoding="utf-8", newline="\n") as f:
    f.write("// Generated by pipeline/step3_build.py from Wikidata (CC0) and Wikipedia (CC BY-SA 4.0).\n")
    f.write("window.TWINS=" + json.dumps(data, ensure_ascii=False, separators=(",", ":")) + ";\n")

print(f"places in links: {len(everything)}, kept: {len(keep)}, merged duplicates: {merged}")
print("weak links left out:", len(weak))
print("cities on map:", len(order), "links:", len(pairs), "ended:", sum(bool(e["ended"]) for e in pairs.values()),
      "with a year:", sum(bool(e["since"]) for e in pairs.values()))
print("only Wikidata:", sum(e["src"] == {"d"} for e in pairs.values()),
      "only Wikipedia:", sum(e["src"] == {"p"} for e in pairs.values()),
      "both:", sum(len(e["src"]) == 2 for e in pairs.values()))
print(f"groups: {len(groups)}, largest: {max(map(len, groups))}; longest separation: {longest} ({searches} searches):",
      "; ".join(f"{labels[order[a]]} - {labels[order[b]]}" for a, b in sorted(furthest)[:6]))
print("coverage:", {k: f"{v / len(order):.0%}" for k, v in stats.items()})
print("file size: %.1f MB" % (os.path.getsize(OUT) / 1e6))
if "--why" in sys.argv:
    c = collections.Counter()
    for q in dropped:
        if q not in coords:
            c["(no coordinates)"] += 1
        elif not is_town(q):
            for t in types.get(q, ()):
                c[class_label.get(t, t)] += 1
        else:
            c["(no name or country)"] += 1
    print(c.most_common(70))
    for x in sorted(merge_log, reverse=True)[:40] + sorted(merge_log)[:25]:
        print(x)
