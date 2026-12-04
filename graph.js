"use strict";

/* The graph is drawn by the map library on an empty map: places at positions worked out beforehand (data/layout.js),
   not where they are on Earth. */

const L = window.TWINS_LAYOUT;
let check = 0;
for (const c of cities) check = Math.imul(check ^ Number(c.qid.slice(1)), 16777619);
for (const x of D.links) check = Math.imul(check ^ x, 16777619);
if (!L || L.check !== check) {
  $("hint").textContent = "The graph's positions (data/layout.js) are missing or belong to other city data. Run pipeline/step4_layout.mjs.";
  throw new Error("layout does not match the data");
}

/* ---------------------------------------------------------------- groups */

const placed = cities.filter(c => near[c.i].length);   // the others have no current twins, so there is nothing to draw
const groups = [];
for (const c of placed) {
  if (c.group !== undefined) continue;
  const all = [c];
  c.group = -1;
  for (let k = 0; k < all.length; k++) for (const v of near[all[k].i]) if (cities[v].group === undefined) { cities[v].group = -1; all.push(cities[v]); }
  groups.push(all);
}
const best = (a, b) => b.live - a.live || (b.pop || 0) - (a.pop || 0) || a.i - b.i;
for (const g of groups) g.sort(best);
groups.sort((a, b) => b.length - a.length || best(a[0], b[0]));
groups.forEach((g, k) => { for (const c of g) c.group = k; });
const lands = g => new Set(g.map(c => c.countries[0]));

/* --------------------------------------------------------------- colours */

/* Three hues that stay apart for colour-blind eyes, and grey. A fourth hue would not. */
const PARTS = [
  { name: "Europe", colour: "#2a78d6", iso: "ad al at ba be bg by ch cz de dk ee es fi fo fr gb gg gi gr hr hu ie im is it je li lt lu lv mc md me mk mt nl no pl pt ro rs ru se si sk sm ua va xk" },
  { name: "Americas", colour: "#eb6834", iso: "ag ai ar aw bb bl bm bo bq br bs bz ca cl co cr cu cw dm do ec fk gd gf gl gp gt gy hn ht jm kn ky lc mf mq ms mx ni pa pe pm pr py sr sv sx tc tt us uy vc ve vg vi" },
  { name: "Asia", colour: "#1baf7a", iso: "ae af am az bd bh bn bt cn cy ge hk id il in iq ir jo jp kg kh kp kr kw kz la lb lk mm mn mo mv my np om ph pk ps qa sa sg sy th tj tl tm tr tw uz vn ye" },
  { name: "Africa and Oceania", colour: "#5a6675", iso: null },   // all the rest
];
const NO_CODE = { "West Bank": 2, "Republic of Abkhazia": 2, "Northern Cyprus": 2 };
const partOf = new Map(PARTS.flatMap((p, k) => p.iso ? p.iso.split(" ").map(x => [x, k]) : []));
for (const c of placed) {
  const [name, iso] = c.countries[0];
  c.part = partOf.get(iso) ?? NO_CODE[name] ?? 3;
}
const MIXED = "#8d97a3";   // a line between two parts of the world
const byPart = other => ["match", ["get", "p"], ...PARTS.flatMap((p, k) => [k, p.colour]), other];

/* ------------------------------------------------------------------ page */

const roomy = () => innerWidth >= 1100;
let panelOpen = false;
function setPanel(on) {
  panelOpen = on;
  $("side").classList.toggle("closed", !on);
  document.body.classList.toggle("panel", on);
  $("toggle").setAttribute("aria-expanded", String(on));
}
$("toggle").addEventListener("click", () => {
  if (!panelOpen && chosen && !roomy()) close();
  setPanel(!panelOpen);
});
function notice(text) {
  $("notice").replaceChildren(text, h("button", { type: "button", "aria-label": "Dismiss", onclick: () => notice("") }, "×"));
  $("notice").hidden = !text;
}
const plural = (n, one, many) => `${nf.format(n)} ${n === 1 ? one : many}`;

/* ----------------------------------------------------------------- canvas */

const FONTS = "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf";
maplibregl.setWorkerCount(Math.min(4, Math.max(2, (navigator.hardwareConcurrency || 4) >> 1)));
const map = new maplibregl.Map({
  container: "map",
  style: { version: 8, glyphs: FONTS, sources: {}, layers: [{ id: "background", type: "background", paint: { "background-color": "#fcfcfb" } }] },
  center: [0, 0], zoom: 2.5, minZoom: 1, maxZoom: 10, maxBounds: [[-90, -70], [90, 70]],
  attributionControl: false, dragRotate: false, pitchWithRotate: false, renderWorldCopies: false,
});
map.touchZoomRotate.disableRotation();
map.keyboard.disableRotation();
map.addControl(new maplibregl.AttributionControl({
  compact: true,
  customAttribution: 'City data: <a href="https://www.wikidata.org/">Wikidata</a>, <a href="https://en.wikipedia.org/">Wikipedia</a>',
}), "bottom-left");
map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "bottom-left");

// the whole picture is a fifth of the world wide; y is turned into the latitude that the map draws at that height
const toMap = (x, y) => [x * 360, Math.atan(Math.sinh(-2 * Math.PI * y)) * 180 / Math.PI];
for (const c of placed) {
  c.xy = [L.xy[2 * c.i] / L.radius * 0.1, L.xy[2 * c.i + 1] / L.radius * 0.1];
  c.at = toMap(...c.xy);
}
const collection = features => ({ type: "FeatureCollection", features });
const EMPTY = collection([]);
const point = c => ({ type: "Feature", id: c.i, geometry: { type: "Point", coordinates: c.at }, properties: { i: c.i, name: c.name, n: c.live, s: Math.sqrt(c.live), g: c.group, p: c.part, f: c.countries[0][1] } });
const line = (a, b) => ({ type: "Feature", geometry: { type: "LineString", coordinates: [a.at, b.at] }, properties: { g: a.group, p: a.part === b.part ? a.part : 9 } });
const linesOf = list => list.flatMap(c => near[c.i].filter(v => v > c.i).map(v => line(c, cities[v])));

/* As on the map, a circle's area is proportional to the number of twins. */
const SCALE = [[1, 0.2], [3, 0.58], [4.5, 1.5], [6, 3.5], [7, 5.5], [8, 8], [10, 12]];   // [zoom, px radius for one twin]
function scale(zoom) {
  const k = SCALE.findIndex(([z]) => z >= zoom);
  if (k === 0) return SCALE[0][1];
  if (k < 0) return SCALE.at(-1)[1];
  const [[z0, a], [z1, b]] = [SCALE[k - 1], SCALE[k]];
  return a + (b - a) * (zoom - z0) / (z1 - z0);
}
const byZoom = f => ["interpolate", ["linear"], ["zoom"], ...SCALE.flatMap(([z, k]) => [z, f(k, z)])];
const sized = least => byZoom(k => ["max", least, ["*", k, ["get", "s"]]]);
const clear = (size, least) => byZoom(k => ["+", 0.4, ["max", least / size, ["*", k / size, ["get", "s"]]]]);
const DOT = 0.85;
// lines of the largest group are faint, because there are so many; those of the small groups are not
const faintIn = (big, small) => ["case", ["==", ["get", "g"], 0], big, small];
const EDGE = ["interpolate", ["linear"], ["zoom"], 2, faintIn(0.1, 0.75), 4, faintIn(0.2, 0.75), 6, faintIn(0.4, 0.75), 9, faintIn(0.6, 0.75)];

map.once("style.load", () => {
  map.addSource("edges", { type: "geojson", data: collection(linesOf(placed)), tolerance: 0, maxzoom: 7, buffer: 8 });
  map.addSource("nodes", { type: "geojson", data: collection(placed.map(point)), maxzoom: 8, buffer: 64 });
  map.addSource("labels", { type: "geojson", data: collection(placed.map(point)), maxzoom: 8, buffer: 64 });
  for (const id of ["links", "twins", "me"]) map.addSource(id, { type: "geojson", data: EMPTY, tolerance: 0 });

  map.addLayer({
    id: "edges", type: "line", source: "edges",
    paint: { "line-color": byPart(MIXED), "line-opacity": EDGE, "line-width": ["interpolate", ["linear"], ["zoom"], 3, 0.6, 6, 1, 9, 1.6] },
  });
  map.addLayer({
    id: "nodes", type: "circle", source: "nodes",
    layout: { "circle-sort-key": ["-", 0, ["get", "n"]] },
    paint: {
      "circle-color": byPart(PARTS[3].colour), "circle-radius": byZoom(k => ["max", faintIn(0, 1.1), ["*", k, ["get", "s"]]]), "circle-opacity": DOT,
      "circle-stroke-color": "#fff", "circle-stroke-width": byZoom(k => ["case", [">=", ["*", k, ["get", "s"]], 2.4], 0.8, 0]),
    },
  });
  addFlags();
  const named = least => ["case", [">=", ["get", "n"], least], ["get", "name"], ""];
  map.addLayer({
    id: "names", type: "symbol", source: "labels",
    layout: {
      "text-field": ["step", ["zoom"], named(40), 4, named(22), 5, named(10), 6, named(5), 7, named(2), 8, named(1)],
      "text-font": ["Noto Sans Regular"], "text-size": 12, "symbol-sort-key": ["-", 0, ["get", "n"]], "text-padding": 4,
      "text-variable-anchor": ["bottom", "top", "right", "left"], "text-radial-offset": clear(12, 0), "text-max-width": 9,
    },
    paint: { "text-color": "#17202b", "text-halo-color": "#fff", "text-halo-width": 1.4 },
  });

  map.addLayer({ id: "links", type: "line", source: "links", layout: { "line-cap": "round" }, paint: { "line-color": "#c81e4a", "line-width": 1.8, "line-opacity": ["interpolate", ["linear"], ["get", "many"], 20, 1, 400, 0.35, 4000, 0.15] } });
  map.addLayer({
    id: "twins", type: "circle", source: "twins", layout: { "circle-sort-key": ["-", 0, ["get", "n"]] },
    paint: { "circle-color": byPart(PARTS[3].colour), "circle-radius": sized(4), "circle-stroke-color": "#fff", "circle-stroke-width": 1.4 },
  });
  map.addLayer({
    id: "me", type: "circle", source: "me",
    paint: { "circle-color": "#ffc400", "circle-radius": byZoom(k => ["+", 4, ["max", 7, ["*", k, ["get", "s"]]]]), "circle-stroke-color": "#17202b", "circle-stroke-width": 2 },
  });
  const label = { "text-font": ["Noto Sans Bold"], "text-field": ["get", "name"], "text-max-width": 9 };
  map.addLayer({
    id: "twin-names", type: "symbol", source: "twins",
    layout: { ...label, "text-size": 12.5, "symbol-sort-key": ["-", 0, ["get", "n"]], "text-variable-anchor": ["top", "bottom", "left", "right"], "text-radial-offset": clear(12.5, 4) },
    paint: { "text-color": "#17202b", "text-halo-color": "#fff", "text-halo-width": 1.6 },
  });
  map.addLayer({
    id: "me-name", type: "symbol", source: "me",
    layout: { ...label, "text-size": 15, "text-variable-anchor": ["top"], "text-radial-offset": byZoom(k => ["+", 0.6, ["max", 9 / 15, ["*", k / 15, ["get", "s"]]]]), "text-allow-overlap": true },
    paint: { "text-color": "#17202b", "text-halo-color": "#fff", "text-halo-width": 2 },
  });
  wire();
  frameWhole(0);
  openFromHash();
});

/* ------------------------------------------------------------------ flags */

/* Each dot big enough to see it in gets its country's flag, with a ring in the colour of the part of the world. The images
   are made twice: small ones stay sharp in small dots, large ones in large dots. */
const FLAGS = "https://cdn.jsdelivr.net/npm/circle-flags@2.8.3/flags/";
const DOT_PX = 48;   // nominal width of an image at icon-size 1
const SIZES = { s: 26, l: 112 };

function flagDot(img, colour, px) {
  const cv = document.createElement("canvas"), g = cv.getContext("2d"), r = px / 2;
  cv.width = cv.height = px;
  const disc = (f, fill) => { g.beginPath(); g.arc(r, r, r * f, 0, 7); g.fillStyle = fill; g.fill(); };
  disc(1, colour);
  disc(0.79, "#fff");
  g.drawImage(img, r * 0.25, r * 0.25, r * 1.5, r * 1.5);   // the flags are round already
  return g.getImageData(0, 0, px, px);
}
async function addFlags() {
  const wanted = [...new Map(placed.map(c => [c.countries[0][1], c.part]))].filter(([iso]) => iso);
  const made = await Promise.all(wanted.map(([iso, part]) => new Promise(done => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => done([iso, part, img]);
    img.onerror = () => done(null);          // that country keeps plain dots
    img.src = `${FLAGS}${iso}.svg`;
  })));
  const ok = made.filter(Boolean);
  if (!ok.length) return;
  for (const [iso, part, img] of ok) for (const [k, px] of Object.entries(SIZES)) map.addImage(`${k}-${iso}`, flagDot(img, PARTS[part].colour, px), { pixelRatio: px / DOT_PX });
  const have = ok.map(x => x[0]);
  const image = large => ["case", [">=", ["get", "n"], large], ["concat", "l-", ["get", "f"]], ["concat", "s-", ["get", "f"]]];
  const icon = least => ({
    "icon-image": ["step", ["zoom"], image(999), 4, image(50), 5, image(20), 6, image(7), 7, image(4), 8, image(2), 9, image(0)],
    "icon-size": byZoom(k => ["*", 2 / DOT_PX, ["max", least, ["*", k, ["get", "s"]]]]),
    "icon-allow-overlap": true, "icon-ignore-placement": true, "symbol-sort-key": ["-", 0, ["get", "n"]],
  });
  const known = ["in", ["get", "f"], ["literal", have]];
  map.addLayer({
    id: "flags", type: "symbol", source: "nodes", layout: icon(0),
    filter: ["all", known, [">=", ["get", "n"], ["step", ["zoom"], 45, 3, 25, 4, 6, 5, 2, 6, 1]]],
  }, "names");
  map.addLayer({ id: "twin-flags", type: "symbol", source: "twins", layout: icon(4), filter: known }, "me");
  map.addLayer({ id: "me-flags", type: "symbol", source: "me", layout: icon(7), filter: known }, "twin-names");
  if (chosen !== null) dim(true, typeof chosen === "number" ? chosen : undefined);
}

const HIT = ["me", "twins", "nodes"];
function cityAt(pt) {
  const pad = matchMedia("(pointer: coarse)").matches ? 14 : 6, zoom = map.getZoom();
  let found = null, low = Infinity;
  for (const f of map.queryRenderedFeatures([[pt.x - pad, pt.y - pad], [pt.x + pad, pt.y + pad]], { layers: HIT })) {
    const c = cities[f.properties.i];
    if (chosen && f.layer.id === "nodes" && typeof chosen === "number" && c.group !== chosen) continue;   // dimmed
    const p = map.project(c.at);
    const score = Math.hypot(p.x - pt.x, p.y - pt.y) / (scale(zoom) * Math.sqrt(c.live)) + (chosen instanceof Object && f.layer.id === "nodes" ? 2 : 0);
    if (score < low) { low = score; found = c; }
  }
  return found;
}

function wire() {
  const tip = new maplibregl.Popup({ closeButton: false, closeOnClick: false, className: "tip", offset: 12, maxWidth: "260px" });
  let last = null, pending = 0;
  map.on("mousemove", e => {
    const c = cityAt(e.point);
    $("map").classList.toggle("over-city", !!c);
    if (c === last) return;
    last = c;
    if (!c) return tip.remove();
    tip.setLngLat(c.at).setDOMContent(h("div", {}, c.name, h("span", {}, `${countryText(c)}, ${plural(c.live, "twin", "twins")}`))).addTo(map);
  });
  map.on("mouseout", () => { tip.remove(); last = null; });
  map.on("click", e => {
    const second = pending;
    clearTimeout(pending);
    pending = 0;
    const c = cityAt(e.point);
    if (c) { tip.remove(); openCity(c); return; }
    if (chosen === null || second) return;
    const was = chosen;   // an empty click deselects, after a moment so that double-clicking to zoom in does not
    pending = setTimeout(() => { pending = 0; if (chosen === was) close(); }, 250);
  });
}

/* ------------------------------------------------- choosing a city or group */

let chosen = null;   // a city, the number of a group, a chain between two cities, or null
let frame = 0;
const isChain = x => !!(x && x.path);

const go = hash => { if (location.hash === hash) openFromHash(); else location.hash = hash; };
const openCity = c => go("#" + c.qid);
const openGroup = k => go("#group-" + (k + 1));
function close() { history.pushState(null, "", location.pathname + location.search); hide(); }
function openFromHash() {
  const hash = location.hash.slice(1), k = /^group-\d+$/.test(hash) ? hash.slice(6) - 1 : -1;
  const [a, b] = hash.split("-").map(q => byQid.get(q));   // one city, or two for the chain between them
  if (groups[k]) showGroup(k);
  else if (a && b) chains.open(a, b);
  else if (a && a.at) showCity(a);
  else {
    hide();
    if (a) notice(`${a.name} has no current twins, so it is not in the graph.`);
  }
}
addEventListener("hashchange", openFromHash);
addEventListener("popstate", openFromHash);
addEventListener("keydown", e => { if (e.key === "Escape" && chosen !== null && !document.activeElement.matches("#q, #from, #to")) close(); });

/** Dims everything, or everything outside one group. */
function dim(on, group) {
  const keep = (yes, no) => group === undefined ? no : ["case", ["==", ["get", "g"], group], yes, no];
  map.setPaintProperty("nodes", "circle-opacity", on ? keep(DOT, 0.13) : DOT);
  map.setPaintProperty("nodes", "circle-stroke-opacity", on ? keep(1, 0.2) : 1);
  map.setPaintProperty("edges", "line-opacity", on
    ? (group === undefined ? 0.04 : ["interpolate", ["linear"], ["zoom"], 2, keep(faintIn(0.1, 0.8), 0.02), 4, keep(faintIn(0.2, 0.8), 0.02), 6, keep(faintIn(0.5, 0.8), 0.02), 9, keep(0.8, 0.02)]) : EDGE);
  if (map.getLayer("flags")) map.setPaintProperty("flags", "icon-opacity", on ? keep(1, 0.14) : 1);
  map.setPaintProperty("names", "text-opacity", on ? keep(1, 0.3) : 1);
}
function draw(lines, places, me, labelled = [...places, ...me]) {
  cancelAnimationFrame(frame);
  for (const l of lines) l.properties.many = lines.length;
  map.getSource("links").setData(collection(lines));
  map.getSource("twins").setData(collection(places.map(point)));
  map.getSource("me").setData(collection(me.map(point)));
  // what is highlighted has its own label
  const own = labelled.map(c => c.i);
  map.setFilter("names", own.length ? ["!", ["in", ["get", "i"], ["literal", own]]] : null);
}
function hide() {
  chosen = null;
  $("other").href = "index.html";
  $("card").hidden = true;
  document.body.classList.remove("city");
  markGroup();
  chains.paint();
  if (!map.getSource("links")) return;
  draw([], [], []);
  dim(false);
}
function showCity(c) {
  if (!map.getSource("links")) return;
  chosen = c;
  $("other").href = `index.html#${c.qid}`;
  document.body.classList.add("city");
  if (!roomy()) setPanel(false);
  notice("");
  const twins = near[c.i].map(v => cities[v]);
  dim(true);
  draw(twins.map(t => line(c, t)), twins, [c]);
  cityCard(c, twins);
  markGroup();
  chains.paint();
  fit([c, ...twins], 8);
}
function showGroup(k) {
  if (!map.getSource("links")) return;
  chosen = k;
  $("other").href = "index.html";
  document.body.classList.add("city");
  if (!roomy()) setPanel(false);
  notice("");
  draw([], [], []);
  dim(true, k);
  groupCard(k);
  markGroup();
  chains.paint();
  fit(groups[k], 8);
}
/** Draws a chain one link at a time. */
function showChain(x) {
  if (!map.getSource("links")) return;
  chosen = x;
  $("other").href = `index.html#${x.a.qid}-${x.b.qid}`;
  $("card").hidden = true;
  document.body.classList.add("city");
  notice("");
  dim(true);
  const { path } = x, mids = path.slice(1, -1), steps = path.length - 1;
  const part = (k, p) => {
    const [a, b] = [path[k], path[k + 1]], end = p >= 1 ? b.at : toMap(a.xy[0] + (b.xy[0] - a.xy[0]) * p, a.xy[1] + (b.xy[1] - a.xy[1]) * p);
    return { type: "Feature", properties: { many: 1 }, geometry: { type: "LineString", coordinates: [a.at, end] } };
  };
  const lines = p => Array.from({ length: Math.min(steps, Math.ceil(p)) }, (_, k) => part(k, p - k));
  if (calm) draw(lines(steps), mids, [x.a, x.b], path);
  else {
    draw([], [], [x.a, x.b], path);
    const t0 = performance.now(), ms = Math.min(2400, 500 * steps);
    let reached = 0;
    const step = now => {
      const p = Math.max(0, Math.min(1, (now - t0) / ms)) * steps;
      map.getSource("links").setData(collection(lines(p)));
      if (Math.floor(p) > reached) { reached = Math.floor(p); map.getSource("twins").setData(collection(mids.slice(0, reached).map(point))); }
      if (p < steps) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
  }
  chains.paint();
  markGroup();
  fit(path, 7.5, calm ? 0 : 1100, 44);
}

function padding() {
  const side = panelOpen && !narrow() ? $("side").getBoundingClientRect().right + 30 : 40;
  if ($("card").hidden) return narrow() ? { top: 150, left: 16, right: 16, bottom: 60 } : { top: 80, left: side, right: 40, bottom: 40 };
  const box = $("card").getBoundingClientRect();
  return narrow() ? { top: 76, left: 30, right: 30, bottom: Math.min(box.height, innerHeight * .56) + 26 } : { top: 80, left: side, right: box.width + 60, bottom: 50 };
}
function fit(list, maxZoom, duration = calm ? 0 : 900, room = 0) {
  let w = 180, e = -180, s = 90, n = -90;
  for (const { at: [x, y] } of list) { w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y); }
  const pad = padding();
  for (const side of Object.keys(pad)) pad[side] += room;   // for the dots themselves
  map.fitBounds([[w, s], [e, n]], { padding: pad, maxZoom, duration });
}
const frameWhole = duration => fit(placed, 8, duration);

/* ---------------------------------------------------------------- pop-ups */

const CLOSE = () => h("button", { class: "close", type: "button", "aria-label": "Close", onclick: close }, "×");

function cityRows(list, most) {
  const ul = h("ul", { class: "places" });
  let shown = 0;
  const more = h("button", { type: "button", class: "plain" });
  const add = () => {
    ul.append(...list.slice(shown, shown + most).map(c => h("li", {}, h("button", { type: "button", onclick: () => openCity(c) },
      flag(c.countries[0][1]), h("span", { class: "name" }, c.name, h("small", {}, countryText(c))), h("span", { class: "n" }, nf.format(c.live))))));
    shown = Math.min(list.length, shown + most);
    more.hidden = shown === list.length;
    more.textContent = `Show more (${nf.format(list.length - shown)} left)`;
  };
  more.addEventListener("click", add);
  add();
  return [ul, more];
}
function cityCard(c, twins) {
  const g = groups[c.group];
  $("card").replaceChildren(CLOSE(),
    h("div", { class: "body" }, townSign(c),
      h("div", { class: "where" }, ...c.countries.flatMap(x => [flag(x[1]), x[0]])),
      h("section", {}, h("button", { type: "button", class: "plain", onclick: () => openGroup(c.group) },
        c.group === 0 ? `In the largest group, with ${nf.format(g.length)} places` : `In a group of ${nf.format(g.length)} places`)),
      h("section", {}, h("h3", {}, `${plural(twins.length, "twin", "twins")}`),
        h("p", { class: "note" }, "The number is how many twins each of them has."), ...cityRows([...twins].sort(best), 60))),
    h("footer", {}, h("a", { href: `index.html#${c.qid}` }, "Show on the map")));
  $("card").hidden = false;
}
function groupCard(k) {
  const g = groups[k], links = g.reduce((s, c) => s + near[c.i].length, 0) / 2, where = lands(g).size;
  $("card").replaceChildren(CLOSE(),
    h("div", { class: "body" },
      h("section", {}, h("h2", {}, k === 0 ? "The largest group" : g.length === 2 ? "A pair" : `A group of ${nf.format(g.length)}`),
        h("p", {}, `${nf.format(g.length)} places in ${plural(where, "country", k === 0 ? "countries and territories" : "countries")}, held together by ${plural(links, "twinning", "twinnings")}.`)),
      h("section", {}, h("h3", {}, "Places"), h("p", { class: "note" }, "The number is how many twins each place has."), ...cityRows(g, 60))));
  $("card").hidden = false;
}

/* ------------------------------------------------------------- left panel */

const linkCount = placed.reduce((s, c) => s + near[c.i].length, 0) / 2;
$("hint").replaceChildren(
  h("b", {}, nf.format(placed.length)), " places and ", h("b", {}, nf.format(linkCount)), " current twinnings, in ",
  h("b", {}, nf.format(groups.length)), " groups. Click a dot or a group, or find the connection between two cities.");

const TABS = ["grp", "sep"];
function setTab(k) {
  for (const t of TABS) {
    $(t).hidden = t !== k;
    $("tab-" + t).setAttribute("aria-selected", String(t === k));
    $("tab-" + t).tabIndex = t === k ? 0 : -1;
  }
}
for (const t of TABS) {
  $("tab-" + t).addEventListener("click", () => setTab(t));
  $("tab-" + t).addEventListener("keydown", e => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    const to = TABS[1 - TABS.indexOf(t)];
    setTab(to);
    $("tab-" + to).focus();
  });
}
setTab("grp");
const chains = chainForm($("sep"), {
  where: "in the graph", show: showChain, shown: () => isChain(chosen) ? chosen : null, hide, close, open: openCity,
  tab() { setTab("sep"); },
  away() { setPanel(false); },
});

$("colours").replaceChildren(...PARTS.map((p, k) => h("li", {}, h("i", { style: `color:${p.colour}` }), p.name, h("span", {}, nf.format(placed.filter(c => c.part === k).length)))),
  h("li", {}, h("i", { class: "dash", style: `color:${MIXED}` }), "Line between two of these"));

const BANDS = [[2, 2], [3, 4], [5, 9], [10, 99], [100, Infinity]];
$("sizes").querySelector("tbody").replaceChildren(...[...BANDS].reverse().map(([lo, hi]) => {
  const list = groups.filter(g => g.length >= lo && g.length <= hi), sizes = list.map(g => g.length);
  if (!list.length) return "";
  const a = Math.min(...sizes), b = Math.max(...sizes);
  return h("tr", {}, h("td", {}, a === b ? nf.format(a) : `${nf.format(a)} to ${nf.format(b)}`), h("td", {}, nf.format(list.length)));
}));

let listed = 0;
function moreGroups(by) {
  $("groups").append(...groups.slice(listed, listed + by).map((g, j) => {
    const k = listed + j, rest = g.length - 3;
    const names = g.slice(0, 3).map(c => c.name).join(", ") + (rest > 0 ? ` and ${nf.format(rest)} more` : "");
    return h("li", {}, h("button", { type: "button", id: "g" + k, title: names, onclick: () => openGroup(k) },
      h("b", {}, nf.format(g.length)),
      h("span", { class: "name" }, names),
      h("span", { class: "flags" }, ...[...lands(g)].slice(0, 6).map(x => flag(x[1])))));
  }));
  listed = Math.min(groups.length, listed + by);
  $("more").hidden = listed === groups.length;
  $("more").textContent = `Show more groups (${nf.format(groups.length - listed)} left)`;
  markGroup();
}
/** Marks the group of whatever is selected in the list. */
function markGroup() {
  const k = chosen === null ? -1 : typeof chosen === "number" ? chosen : isChain(chosen) ? chosen.a.group : chosen.group;
  for (const b of $("groups").querySelectorAll("button")) b.setAttribute("aria-current", String(b.id === "g" + k));
}
$("more").addEventListener("click", () => moreGroups(100));
moreGroups(30);
setPanel(roomy());

suggest($("q"), $("hits"), 9, c => { $("q").value = ""; $("q").blur(); openCity(c); });
