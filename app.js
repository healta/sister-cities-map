"use strict";

/* ----------------------------------------------------- lines over the globe */

const RAD = Math.PI / 180;
function distance(a, b) {
  const s = Math.sin((b.lat - a.lat) * RAD / 2) ** 2 +
    Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin((b.lon - a.lon) * RAD / 2) ** 2;
  return 12742 * Math.asin(Math.min(1, Math.sqrt(s)));
}
function bearing(a, b) {
  const dl = (b.lon - a.lon) * RAD, p = a.lat * RAD, q = b.lat * RAD;
  return (Math.atan2(Math.sin(dl) * Math.cos(q),
    Math.cos(p) * Math.sin(q) - Math.sin(p) * Math.cos(q) * Math.cos(dl)) / RAD + 360) % 360;
}
const COMPASS = ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"];

/** Shortest path over the globe. Longitudes run on past ±180° so a line never jumps across the map. */
function arc(a, b) {
  const vec = c => [Math.cos(c.lat * RAD) * Math.cos(c.lon * RAD), Math.cos(c.lat * RAD) * Math.sin(c.lon * RAD), Math.sin(c.lat * RAD)];
  const u = vec(a), v = vec(b);
  const w = Math.acos(Math.max(-1, Math.min(1, u[0] * v[0] + u[1] * v[1] + u[2] * v[2])));
  const n = Math.max(2, Math.min(96, Math.ceil(w * 6371 / 110)));
  const pts = [];
  let prev = a.lon;
  for (let k = 0; k <= n; k++) {
    const t = k / n;
    const s = w < 1e-6 ? 1 - t : Math.sin((1 - t) * w) / Math.sin(w);
    const r = w < 1e-6 ? t : Math.sin(t * w) / Math.sin(w);
    const x = s * u[0] + r * v[0], y = s * u[1] + r * v[1], z = s * u[2] + r * v[2];
    let lon = Math.atan2(y, x) / RAD;
    while (lon - prev > 180) lon -= 360;
    while (lon - prev < -180) lon += 360;
    prev = lon;
    pts.push([lon, Math.atan2(z, Math.hypot(x, y)) / RAD]);
  }
  return pts;
}

/* ------------------------------------------------------------------- map */

const TILES = "https://tiles.openfreemap.org/";
const WATER = "#aecfe2", LAND = "#f8f4f0";   // the colours OpenFreeMap's own style uses

/* Map tiles are fetched by the page, with retries. By default the map's background worker does it,
   and some browser set-ups block or stall requests made from a worker. */
maplibregl.addProtocol("page", async ({ url }, abort) => {
  for (let tries = 1; ; tries++) {
    try {
      const r = await fetch(url.replace("page://", "https://"), { signal: abort.signal });
      if (r.status === 404) return { data: new ArrayBuffer(0) };
      if (!r.ok) throw new Error("HTTP " + r.status);
      return { data: await r.arrayBuffer() };
    } catch (err) {
      if (abort.signal.aborted || tries === 3) throw err;
      await new Promise(done => setTimeout(done, 1200 * tries));
    }
  }
});

maplibregl.setWorkerCount(Math.min(4, Math.max(2, (navigator.hardwareConcurrency || 4) >> 1)));
const map = new maplibregl.Map({
  container: "map",
  style: {
    version: 8, glyphs: TILES + "fonts/{fontstack}/{range}.pbf", sources: {},
    layers: [{ id: "background", type: "background", paint: { "background-color": WATER } }],
  },
  transformRequest: (url, type) => ({ url: type === "Tile" && url.startsWith(TILES) ? url.replace("https://", "page://") : url }),
  center: [12, 35], zoom: narrow() ? 1 : 2, minZoom: 0, maxZoom: 15,
  attributionControl: false, dragRotate: false, pitchWithRotate: false,
});
map.touchZoomRotate.disableRotation();
map.addControl(new maplibregl.AttributionControl({
  compact: true,
  customAttribution: 'City data: <a href="https://www.wikidata.org/">Wikidata</a>, <a href="https://en.wikipedia.org/">Wikipedia</a>',
}), "bottom-left");
map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "bottom-left");
map.addControl(new maplibregl.GlobeControl(), "bottom-left");

const collection = features => ({ type: "FeatureCollection", features });
const EMPTY = collection([]);
const cell = c => Math.round(c.lon / 3) + "," + Math.round(c.lat / 3);
const crowd = new Map();
for (const c of cities) crowd.set(cell(c), (crowd.get(cell(c)) || 0) + 1);
/** Opacity at world zoom: in a crowd small circles are faint, on their own they stand out. */
const faint = c => crowd.get(cell(c)) < 5 ? 0.9 : Math.min(0.75, 0.38 + 0.03 * c.live);

const point = c => ({
  type: "Feature", id: c.i, geometry: { type: "Point", coordinates: [c.lon, c.lat] },
  properties: { i: c.i, name: c.name, n: c.live, o: faint(c), s: Math.sqrt(Math.max(1, c.live)) },
});

/* A circle's area is proportional to the number of twins: radius = scale(zoom) x sqrt(twins). */
const SCALE = [[0, 0.35], [2, 1], [4, 1.35], [6, 2], [8, 2.8], [11, 3.8]];   // [zoom, px radius for one twin]
function scale(zoom) {
  const k = SCALE.findIndex(([z]) => z >= zoom);
  if (k === 0) return SCALE[0][1];
  if (k < 0) return SCALE.at(-1)[1];
  const [[z0, a], [z1, b]] = [SCALE[k - 1], SCALE[k]];
  return a + (b - a) * (zoom - z0) / (z1 - z0);
}
const radius = (c, zoom) => scale(zoom) * Math.sqrt(Math.max(1, c.live));
const byZoom = f => ["interpolate", ["linear"], ["zoom"], ...SCALE.flatMap(([z, k]) => [z, f(k, z)])];
const sized = least => byZoom(k => least ? ["max", least, ["*", k, ["get", "s"]]] : ["*", k, ["get", "s"]]);
/** Distance of a label from the centre of its circle, in ems. */
const clear = (size, least) => byZoom(k => ["+", 0.25, ["max", least / size, ["*", k / size, ["get", "s"]]]]);
const DOT_OPACITY = byZoom((k, z) => z < 3 ? ["get", "o"] : 0.72);

map.once("style.load", () => {
  // circles and names have a source each, so moving the slider redraws the circles without laying out every name again
  const places = collection(cities.map(point));
  for (const id of ["cities", "labels"]) map.addSource(id, { type: "geojson", data: places, maxzoom: 10, buffer: 64 });
  for (const id of ["arcs", "twins", "me"]) map.addSource(id, { type: "geojson", data: EMPTY });
  map.addLayer({
    id: "dots", type: "circle", source: "cities",
    layout: { "circle-sort-key": ["-", 0, ["get", "n"]] },   // small circles on top, so big ones never hide them
    paint: {
      "circle-color": "#0a56a4", "circle-radius": sized(0), "circle-opacity": DOT_OPACITY,
      "circle-stroke-color": "#fff",
      "circle-stroke-width": byZoom(k => ["case", [">=", ["*", k, ["get", "s"]], 2.4], 0.9, 0]),
    },
  });
  map.addLayer({
    id: "names", type: "symbol", source: "labels", minzoom: 5,
    layout: {
      "symbol-sort-key": ["-", 0, ["get", "n"]],
      "text-field": ["get", "name"], "text-font": ["Noto Sans Regular"], "text-size": 12,
      // above the circle, where the background map puts its own city names, so a city is not named twice
      "text-variable-anchor": ["bottom"], "text-radial-offset": clear(12, 0), "text-max-width": 8,
      "text-padding": ["interpolate", ["linear"], ["zoom"], 5, 10, 7, 3],
    },
    paint: { "text-color": "#17202b", "text-halo-color": "#fff", "text-halo-width": 1.3 },
  });

  const ended = ["boolean", ["get", "ended"], false];
  map.addLayer({
    id: "arc-edge", type: "line", source: "arcs",
    layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": "#fff", "line-width": 4, "line-opacity": 0.75 },
    filter: ["!", ended],
  });
  map.addLayer({
    id: "arc", type: "line", source: "arcs", filter: ["!", ended],
    layout: { "line-cap": "round", "line-join": "round" },
    paint: {
      "line-color": "#c81e4a",
      "line-width": ["case", ["boolean", ["feature-state", "hot"], false], 4.5, 1.9],
      "line-opacity": ["case", ["boolean", ["feature-state", "cold"], false], 0.25, 1],
    },
  });
  map.addLayer({
    id: "arc-ended", type: "line", source: "arcs", filter: ended,
    layout: { "line-join": "round" },
    paint: {
      "line-color": "#515c68", "line-dasharray": [2, 2.4],
      "line-width": ["case", ["boolean", ["feature-state", "hot"], false], 4, 1.6],
      "line-opacity": ["case", ["boolean", ["feature-state", "cold"], false], 0.25, 0.9],
    },
  });
  map.addLayer({
    id: "twins", type: "circle", source: "twins",
    layout: { "circle-sort-key": ["-", 0, ["get", "n"]] },
    paint: { "circle-color": "#c81e4a", "circle-opacity": 0.85, "circle-radius": sized(4.5), "circle-stroke-color": "#fff", "circle-stroke-width": 1.4 },
  });
  map.addLayer({
    id: "me", type: "circle", source: "me",
    paint: { "circle-color": "#ffc400", "circle-radius": sized(7), "circle-stroke-color": "#17202b", "circle-stroke-width": 3 },
  });
  const label = { "text-font": ["Noto Sans Bold"], "text-field": ["get", "name"], "text-max-width": 9 };
  map.addLayer({
    id: "twin-names", type: "symbol", source: "twins",
    layout: {
      ...label, "text-size": 12.5, "symbol-sort-key": ["-", 0, ["get", "n"]],
      "text-variable-anchor": ["top", "bottom", "left", "right"], "text-radial-offset": clear(12.5, 4.5),
    },
    paint: { "text-color": "#8f1233", "text-halo-color": "#fff", "text-halo-width": 1.6 },
  });
  map.addLayer({
    id: "me-name", type: "symbol", source: "me",
    layout: { ...label, "text-size": 15, "text-variable-anchor": ["top"], "text-radial-offset": clear(15, 9), "text-allow-overlap": true },
    paint: { "text-color": "#17202b", "text-halo-color": "#fff", "text-halo-width": 2 },
  });

  if (panelOpen) map.panBy([-$("side").offsetWidth / 2, 0], { duration: 0 });   // centre the world in the space left over
  wireMap();
  openFromHash();
  legend();
  map.on("zoom", legend);
  applyRange();
  addOutline();
  addDetail();
});

/* ------------------------------------------------------- background map */

/* A plain outline of the world is drawn first and stays until the detailed OpenStreetMap tiles have all
   arrived, so there is always a map to look at. */
let arriving = false, detailed = false, failed = false;
function hideOutline(...ids) {
  for (const id of ids) if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", "none");
}

async function addOutline() {
  try {
    const r = await fetch("https://cdn.jsdelivr.net/npm/world-atlas@2.0.2/countries-50m.json");
    if (!r.ok) throw new Error("HTTP " + r.status);
    const t = await r.json();
    if (detailed) return;
    const { scale: [kx, ky], translate: [dx, dy] } = t.transform;
    const arcs = t.arcs.map(a => { let x = 0, y = 0; return a.map(p => [(x += p[0]) * kx + dx, (y += p[1]) * ky + dy]); });
    const used = new Map();
    const ring = ids => {
      const pts = ids.flatMap((id, k) => {
        const n = id < 0 ? ~id : id;
        used.set(n, (used.get(n) || 0) + 1);
        const a = id < 0 ? [...arcs[n]].reverse() : arcs[n];
        return k ? a.slice(1) : a;
      }).map(p => [...p]);
      // let longitudes run on past ±180° instead of jumping to the other side of the map
      for (let k = 1; k < pts.length; k++) pts[k][0] += 360 * Math.round((pts[k - 1][0] - pts[k][0]) / 360);
      const a = pts[0], z = pts.at(-1);
      if (Math.abs(a[0] - z[0]) > 1) pts.push([z[0], -90], [a[0], -90], [...a]);   // Antarctica goes right round the pole
      return pts;
    };
    const shapes = t.objects.countries.geometries.filter(g => g.arcs).map(g => ({
      name: g.properties.name,
      polys: (g.type === "Polygon" ? [g.arcs] : g.arcs).map(p => p.map(ring)),
    }));
    const size = r => r.reduce((sum, p, k) => { const q = r[(k + 1) % r.length]; return sum + p[0] * q[1] - q[0] * p[1]; }, 0) / 2;
    const src = (id, features) => map.addSource(id, { type: "geojson", data: collection(features) });
    src("land", shapes.map(x => ({ type: "Feature", properties: {}, geometry: { type: "MultiPolygon", coordinates: x.polys } })));
    // a line shared by two countries is a land border; the rest is coast
    src("borders", [{ type: "Feature", properties: {}, geometry: { type: "MultiLineString", coordinates: [...used].filter(u => u[1] > 1).map(u => arcs[u[0]]) } }]);
    src("lands", shapes.map(x => {
      const big = x.polys.map(p => p[0]).sort((a, b) => Math.abs(size(b)) - Math.abs(size(a)))[0];
      const xs = big.map(p => p[0]), ys = big.map(p => p[1]), mid = v => (Math.min(...v) + Math.max(...v)) / 2;
      return { type: "Feature", properties: { name: x.name, size: Math.abs(size(big)) }, geometry: { type: "Point", coordinates: [mid(xs), mid(ys)] } };
    }));
    const first = map.getStyle().layers[1].id;   // just above the background
    map.addLayer({ id: "land", type: "fill", source: "land", paint: { "fill-color": LAND } }, first);
    map.addLayer({ id: "borders", type: "line", source: "borders", paint: { "line-color": "#aaa8b0", "line-width": ["interpolate", ["linear"], ["zoom"], 1, 0.6, 5, 1.2] } }, first);
    map.addLayer({
      id: "lands", type: "symbol", source: "lands", maxzoom: 7,
      layout: { "text-field": ["get", "name"], "text-font": ["Noto Sans Bold"], "text-size": 11.5, "text-max-width": 8, "symbol-sort-key": ["-", 0, ["get", "size"]] },
      paint: { "text-color": "#222", "text-halo-color": "#fff", "text-halo-width": 1 },
    }, "arc-edge");
    if (arriving) hideOutline("borders", "lands");
  } catch (err) { console.warn("Outline map not loaded:", err); }
}

async function addDetail() {
  const slow = setTimeout(() => notice("The detailed map is taking a while to load. Until then you see a simple outline."), 15000);
  const fail = err => {
    if (detailed || failed) return;
    failed = true;
    clearTimeout(slow);
    notice(`The detailed map did not load (${(err && err.message || "unknown error").replace(/\.$/, "")}), so you see a simple outline. Reload to try again. If it keeps happening, check whether an ad blocker or firewall stops tiles.openfreemap.org.`);
  };
  try {
    const r = await fetch(TILES + "styles/bright");
    if (!r.ok) throw new Error("HTTP " + r.status);
    const style = await r.json();
    map.setSprite(style.sprite);
    map.addSource("openmaptiles", style.sources.openmaptiles);
    map.on("error", e => { if (e.sourceId === "openmaptiles") fail(e.error); });
    const started = e => {
      if (e.sourceId !== "openmaptiles" || !e.tile || e.tile.state !== "loaded") return;
      map.off("sourcedata", started);
      arriving = true;
      hideOutline("borders", "lands");
    };
    map.on("sourcedata", started);
    const english = ["coalesce", ["get", "name:en"], ["get", "name_en"], ["get", "name:latin"], ["get", "name"]];
    for (const l of style.layers) {
      // dashed ferry routes look too much like twin lines
      if (l.type === "background" || (l.source && l.source !== "openmaptiles") || /ferry/i.test(l.id)) continue;
      const text = l.layout && l.layout["text-field"];
      if (text && JSON.stringify(text).includes("name")) l.layout["text-field"] = english;
      // country names go above the circles and lines, other place names above the circles, the rest below
      const over = l.type !== "symbol" ? "dots" : /country|continent/i.test(l.id) ? "twins"
        : /^label_/.test(l.id) ? "names" : "dots";
      map.addLayer(l, over);
    }
    const done = () => {
      if (failed || !map.isSourceLoaded("openmaptiles")) return;
      map.off("idle", done);
      clearTimeout(slow);
      detailed = true;
      notice("");
      map.setPaintProperty("background", "background-color", LAND);
      hideOutline("land");
    };
    map.on("idle", done);
  } catch (err) { fail(err); }
}

function notice(text) {
  $("notice").replaceChildren(text, h("button", { type: "button", "aria-label": "Dismiss", onclick: () => notice("") }, "×"));
  $("notice").hidden = !text;
}

/* ---------------------------------------------------- hovering, clicking */

const HIT = ["me", "twins", "dots"];
function cityAt(pt) {
  const pad = matchMedia("(pointer: coarse)").matches ? 14 : 6, zoom = map.getZoom(), at = map.unproject(pt);
  let best = null, low = Infinity;
  for (const f of map.queryRenderedFeatures([[pt.x - pad, pt.y - pad], [pt.x + pad, pt.y + pad]], { layers: HIT })) {
    const c = cities[f.properties.i];
    const p = map.project([c.lon + 360 * Math.round((at.lng - c.lon) / 360), c.lat]);
    // how far out from the centre, as a share of the radius: in a crowd the big circle wins unless you point right at a small one
    const score = Math.hypot(p.x - pt.x, p.y - pt.y) / radius(c, zoom) + ((current || route) && f.layer.id === "dots" ? 2 : 0);
    if (score < low) { low = score; best = c; }
  }
  return best;
}

function onLine(pt) {
  const r = 4;
  return map.queryRenderedFeatures([[pt.x - r, pt.y - r], [pt.x + r, pt.y + r]], { layers: ["arc", "arc-ended"] }).length > 0;
}

function wireMap() {
  const tip = new maplibregl.Popup({ closeButton: false, closeOnClick: false, className: "tip", offset: 12, maxWidth: "260px" });
  let last = null;
  map.on("mousemove", e => {
    const c = cityAt(e.point);
    $("map").classList.toggle("over-city", !!c);
    if (c === last) return;
    last = c;
    if (!c) { tip.remove(); return heat(null); }
    const n = c.live;
    tip.setLngLat([c.lon, c.lat])
      .setDOMContent(h("div", {}, c.name, h("span", {}, `${countryText(c)}, ${n} twin${n === 1 ? "" : "s"}`)))
      .addTo(map);
    heat(c);
  });
  map.on("mouseout", () => { tip.remove(); last = null; heat(null); });
  let pending = 0;
  map.on("click", e => {
    const second = pending;
    clearTimeout(pending);
    pending = 0;
    const c = cityAt(e.point);
    if (c) { tip.remove(); open(c); return; }
    if (!(current || route) || second || onLine(e.point)) return;
    // a click on empty land or sea deselects, after a moment so that double-clicking to zoom in does not
    const was = current || route;
    pending = setTimeout(() => { pending = 0; if ((current || route) === was) close(); }, 250);
  });
}

/* ------------------------------------------------------- choosing a city */

let current = null, route = null, frame = 0, arcIds = [];   // `route` is the chain between two cities, when one is drawn

function open(c) {
  if (location.hash === "#" + c.qid) show(c);
  else location.hash = c.qid;           // gives every city a link and makes Back work
}
function close() { history.pushState(null, "", location.pathname + location.search); hide(); }
function openFromHash() {
  const [a, b] = location.hash.slice(1).split("-").map(q => byQid.get(q));   // one city, or two for the chain between them
  if (a && b) chains.open(a, b);
  else if (a) show(a);
  else hide();
}
addEventListener("hashchange", openFromHash);
addEventListener("popstate", openFromHash);
addEventListener("keydown", e => { if (e.key === "Escape" && (current || route) && !document.activeElement.matches("#q, #from, #to")) close(); });

function fade(on) {
  map.setPaintProperty("dots", "circle-opacity", on ? 0.2 : DOT_OPACITY);
  map.setPaintProperty("dots", "circle-stroke-opacity", on ? 0.3 : 1);
  map.setPaintProperty("names", "text-opacity", on ? 0.4 : 1);
}

function hide() {
  current = route = null;
  $("other").href = "graph.html";
  chains.paint();
  cancelAnimationFrame(frame);
  $("card").hidden = true;
  document.body.classList.remove("city");
  if (!map.getSource("arcs")) return;
  for (const s of ["arcs", "twins", "me"]) map.getSource(s).setData(EMPTY);
  arcIds = [];
  fade(false);
}

/** Draws lines, all at once or one after another, then the places along them. `lines` is a list of { id, pts, ended }. */
function trace(lines, places, marked, inTurn) {
  cancelAnimationFrame(frame);
  map.removeFeatureState({ source: "arcs" });
  map.getSource("me").setData(collection(marked.map(point)));
  map.getSource("twins").setData(EMPTY);
  const draw = p => map.getSource("arcs").setData(collection(lines.flatMap(({ id, pts, ended }, k) => {
    const q = inTurn ? p * lines.length - k : p;
    return inTurn && q <= 0 ? [] : [{
      type: "Feature", id, properties: { ended: !!ended },
      geometry: { type: "LineString", coordinates: q >= 1 ? pts : pts.slice(0, Math.max(2, Math.ceil(q * pts.length))) },
    }];
  })));
  const finish = () => { draw(1); map.getSource("twins").setData(collection(places.map(point))); };
  if (calm) return finish();
  const t0 = performance.now(), ms = inTurn ? Math.min(2400, 500 * lines.length) : 750;
  const step = now => {
    const p = Math.max(0, Math.min(1, (now - t0) / ms));
    if (p < 1) { draw(inTurn ? p : 1 - (1 - p) ** 3); frame = requestAnimationFrame(step); } else finish();
  };
  draw(0);
  frame = requestAnimationFrame(step);
}

function show(c) {
  if (!map.getSource("arcs")) return;
  current = c;
  $("other").href = c.live ? `graph.html#${c.qid}` : "graph.html";
  route = null;
  chains.paint();
  document.body.classList.add("city");
  if (!roomy()) setPanel(false);
  fade(true);
  const arcs = c.twins.map(t => ({ id: t.to.i, pts: arc(c, t.to), ended: t.ended }));
  arcIds = c.twins.map(t => t.to.i);
  trace(arcs, c.twins.map(t => t.to), [c], false);
  renderCard(c);
  fit(c, arcs);
}

function fit(c, arcs) {
  let w = c.lon, e = c.lon, s = c.lat, n = c.lat;
  for (const { pts } of arcs) for (const [x, y] of pts) {
    w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y);
  }
  const box = $("card").getBoundingClientRect();
  const padding = narrow()
    ? { top: 76, left: 34, right: 34, bottom: Math.min(box.height, innerHeight * .56) + 30 }
    : { top: 84, left: leftEdge(), right: box.width + 70, bottom: 60 };
  if (e - w >= 330) {   // twins all round the globe: keep the city itself in view
    w = c.lon - 165; e = c.lon + 165;
  }
  map.fitBounds([[w, Math.max(s, -70)], [e, Math.min(n, 78)]], { padding, maxZoom: 8, duration: calm ? 0 : 1100 });
}

/** Emphasise one line and dim the rest. */
function heat(c) {
  if (!current || !arcIds.length) return;
  const hot = c && arcIds.includes(c.i) ? c.i : null;
  for (const id of arcIds) map.setFeatureState({ source: "arcs", id }, { hot: id === hot, cold: hot != null && id !== hot });
}

/* ------------------------------------------------------------ the pop-up */

function renderCard(c) {
  const card = $("card");
  const facts = [];
  const fact = (k, v, note) => facts.push(h("div", {}, h("dt", {}, k), h("dd", {}, v, note ? h("small", {}, " " + note) : null)));
  if (c.pop) fact("Population", nf.format(c.pop), c.popYear ? `(${c.popYear})` : "");
  if (c.area) fact("Area", `${nf.format(c.area < 100 ? Math.round(c.area * 10) / 10 : Math.round(c.area))} km²`);
  if (c.pop && c.area) {
    const d = c.pop / c.area;
    fact("Density", nf.format(d < 10 ? Math.round(d * 10) / 10 : Math.round(d)), "people per km²");
  }
  if (c.elev != null) fact("Elevation", `${nf.format(c.elev)} m`);
  if (c.founded) fact("Established", c.founded);

  const twins = c.twins.map(t => ({ ...t, km: distance(c, t.to), dir: bearing(c, t.to) }));
  const live = twins.filter(t => !t.ended), over = twins.length - live.length;
  const lands = new Set(live.map(t => t.to.countries[0] && t.to.countries[0][0]));

  const list = h("ul", { class: "twins" });
  const orders = {
    distance: (a, b) => a.km - b.km,
    name: (a, b) => a.to.name.localeCompare(b.to.name, "en"),
    year: (a, b) => (a.since || 9999) - (b.since || 9999) || a.km - b.km,
  };
  const fill = by => list.replaceChildren(...[...twins]
    .sort((a, b) => !!a.ended - !!b.ended || orders[by](a, b)).map(t => {
      const word = COMPASS[Math.round(t.dir / 45) % 8];
      const arrow = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      arrow.setAttribute("class", "arrow");
      arrow.setAttribute("viewBox", "0 0 24 24");
      arrow.innerHTML = `<title>${word}</title><g transform="rotate(${t.dir.toFixed(0)} 12 12)"><path d="M12 2 19 11H14V22H10V11H5Z" fill="#fff"/></g>`;
      const when = t.ended
        ? (t.ended > 1 ? `ended ${t.ended}` : "ended")
        : t.since ? `since ${t.since}` : "";
      return h("li", { class: t.ended ? "ended" : null },
        h("button", {
          type: "button", onclick: () => open(t.to),
          onmouseenter: () => heat(t.to), onmouseleave: () => heat(null),
          onfocus: () => heat(t.to), onblur: () => heat(null),
        }, arrow,
          h("span", { class: "name" }, h("b", {}, t.to.name),
            h("span", {}, flag(t.to.countries[0] && t.to.countries[0][1]), countryText(t.to) + (when ? `, ${when}` : ""))),
          h("span", { class: "km" }, `${nf.format(Math.round(t.km))} km`)));
    }));
  fill("distance");

  const sort = h("select", { id: "sort", "aria-label": "Sort twins", onchange: e => fill(e.target.value) },
    h("option", { value: "distance" }, "Nearest first"),
    h("option", { value: "name" }, "A to Z"),
    ...(twins.some(t => t.since) ? [h("option", { value: "year" }, "Oldest first")] : []));

  const about = h("div", { id: "about" });
  const body = h("div", { class: "body" },
    townSign(c),
    h("div", { class: "where" }, ...c.countries.flatMap(x => [flag(x[1]), x[0]]),
      c.capitalOf ? h("span", {}, `(capital of ${c.capitalOf})`) : null),
    facts.length ? h("dl", { class: "facts" }, facts) : null,
    about,
    h("section", {},
      h("div", { class: "twins-head" },
        h("h3", {}, live.length
          ? `Twinned with ${live.length} ${live.length === 1 ? "place" : "places"} in ${lands.size} ${lands.size === 1 ? "country" : "countries"}`
          : "No current twins"),
        twins.length > 2 ? sort : null),
      over ? h("p", { class: "note" }, `${over} more ${over === 1 ? "link has" : "links have"} ended (grey, dashed on the map).`) : null,
      list));

  card.replaceChildren(
    h("button", { class: "close", type: "button", "aria-label": "Close", onclick: close }, "×"),
    body,
    h("footer", {}, c.live ? h("a", { href: `graph.html#${c.qid}` }, "Show in the graph") : null, c.live ? ". " : null, "Wrong or missing? Fix it on ",
      h("a", { href: `https://www.wikidata.org/wiki/${c.qid}`, target: "_blank", rel: "noopener" }, "Wikidata"), "."));
  card.hidden = false;
  if (c.image) photo(c, body, `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(c.image)}?width=500`, c.image);
  loadAbout(c, body, about);
}

function photo(c, body, src, file) {
  const img = h("img", { class: "photo", src, alt: `View of ${c.name}` });
  const credit = h("p", { class: "credit" },
    h("a", { href: `https://commons.wikimedia.org/wiki/File:${encodeURIComponent(file)}`, target: "_blank", rel: "noopener" }, "Photo credit and licence"));
  img.addEventListener("error", () => { img.remove(); credit.remove(); });
  body.prepend(img);
  body.querySelector(".sign").after(credit);
}

/* Introduction and economy paragraph come live from Wikipedia, so they are always current. */
const aboutCache = new Map();
async function loadAbout(c, body, slot) {
  if (!c.wiki) return;
  try {
    if (!aboutCache.has(c.qid)) {
      const q = new URLSearchParams({
        action: "query", format: "json", formatversion: "2", origin: "*", redirects: "1",
        prop: "extracts|pageimages", explaintext: "1", exsectionformat: "wiki",
        piprop: "thumbnail|name", pithumbsize: "500", titles: c.wiki,
      });
      const r = await fetch("https://en.wikipedia.org/w/api.php?" + q);
      if (!r.ok) throw new Error(r.status);
      aboutCache.set(c.qid, (await r.json()).query.pages[0]);
    }
    if (current !== c) return;
    const page = aboutCache.get(c.qid);
    const { intro, economy } = digest(page.extract || "");
    const url = `https://en.wikipedia.org/wiki/${encodeURIComponent(c.wiki.replace(/ /g, "_"))}`;
    const more = text => h("a", { href: url, target: "_blank", rel: "noopener" }, text);
    if (economy) slot.append(h("section", {}, h("h3", {}, "Economy"), h("p", {}, economy)));
    if (intro) slot.append(h("section", {}, h("h3", {}, "About"), h("p", {}, intro, " "), h("p", { class: "note" }, more("Read more on Wikipedia"), " (text: CC BY-SA 4.0)")));
    if (!c.image && page.thumbnail && !/\.svg/i.test(page.pageimage || "")) photo(c, body, page.thumbnail.source, page.pageimage);
  } catch (err) {
    if (current === c) slot.append(h("section", {}, h("p", { class: "note" }, "Could not reach Wikipedia for a description. Check your connection and reopen this city.")));
  }
}

function sentences(text, max) {
  const parts = text.replace(/\s+/g, " ").trim().split(/(?<=[a-z0-9)\]"”%][.!?])\s+(?=[A-Z"“(])/);
  let out = "";
  for (const p of parts) {
    if (out && out.length + p.length > max) break;
    out += (out ? " " : "") + p;
  }
  return out.length > max * 1.6 ? out.slice(0, max).replace(/\s+\S*$/, "") + "…" : out;
}
/** Drop the bracketed pronunciation and translations that follow the name in a first sentence. */
function dropFirstBracket(s) {
  const a = s.indexOf("(");
  if (a < 0 || a > 60) return s;
  let depth = 0;
  for (let k = a; k < s.length; k++) {
    if (s[k] === "(") depth++;
    else if (s[k] === ")" && --depth === 0) return s.slice(0, a).trimEnd() + (/^[,.;]/.test(s[k + 1] || "") ? "" : " ") + s.slice(k + 1).trimStart();
  }
  return s;
}
function digest(text) {
  const parts = text.split(/^(={2,})\s*(.+?)\s*\1\s*$/m);
  const intro = sentences(dropFirstBracket(parts[0]), 420);
  let economy = "";
  for (let k = 2; k < parts.length && !economy; k += 3) {
    if (!/\b(econom|industr)/i.test(parts[k]) || /history|museum|heritage/i.test(parts[k])) continue;
    // the section itself may be empty with the text in its first subsections
    for (let j = k + 1; j < parts.length && j <= k + 7; j += 3) {
      const t = parts[j].trim();
      if (t.length > 80) { economy = sentences(t, 360); break; }
    }
  }
  return { intro, economy };
}

suggest($("q"), $("hits"), 9, c => { $("q").value = ""; $("q").blur(); open(c); });

$("random").addEventListener("click", () => {
  const pool = cities.filter(inRange), known = pool.filter(c => c.live >= 4 && c.pop > 20000);
  const from = known.length ? known : pool;
  open(from[Math.floor(Math.random() * from.length)]);
});

/* ------------------------------------------ side panel: filter and stats */

const roomy = () => innerWidth >= 1100;   // wide enough for this panel and the city pop-up side by side
let panelOpen = false;
function setPanel(on) {
  panelOpen = on;
  $("side").classList.toggle("closed", !on);
  document.body.classList.toggle("panel", on);
  $("toggle").setAttribute("aria-expanded", String(on));
}
$("toggle").addEventListener("click", () => {
  if (!panelOpen && current && !roomy()) close();
  setPanel(!panelOpen);
});
const leftEdge = () => panelOpen && !narrow() ? $("side").getBoundingClientRect().right + 36 : 60;

/* Filter by number of twins. Most cities have only a few, so the slider gives low numbers more room:
   its position is the square root of the count, which is also how circles are sized. */
const MOST = Math.max(...cities.map(c => c.live));
const ends = { lo: 1, hi: MOST };    // the two handles; they may pass each other, so neither gets stuck under the other
const range = { lo: 1, hi: MOST };   // the smaller and the larger of the two
const twinCount = c => Math.max(1, c.live);   // a city whose links have all ended is drawn like one with a single twin
const inRange = c => twinCount(c) >= range.lo && twinCount(c) <= range.hi;
const toPos = n => 1000 * Math.sqrt((n - 1) / (MOST - 1));
const toCount = p => Math.round(1 + (MOST - 1) * (p / 1000) ** 2);
const unfiltered = () => range.lo === 1 && range.hi === MOST;
const rangeText = () => range.lo === range.hi ? String(range.lo) : `${range.lo} to ${range.hi}`;

let waiting = 0, naming = 0;
function setRange(end, n) {
  ends[end] = Math.max(1, Math.min(MOST, n));
  paintRange();
  waiting = waiting || setTimeout(() => { waiting = 0; applyRange(); }, 40);
}
function paintRange() {
  range.lo = Math.min(ends.lo, ends.hi);
  range.hi = Math.max(ends.lo, ends.hi);
  for (const end of ["lo", "hi"]) {
    $(end).value = toPos(ends[end]);
    $(end).setAttribute("aria-valuetext", `${ends[end]} ${ends[end] === 1 ? "twin" : "twins"}`);
    $(end).setAttribute("aria-label", (end === "lo") === (ends.lo <= ends.hi) ? "Fewest twins" : "Most twins");
  }
  $("fill").style.left = toPos(range.lo) / 10 + "%";
  $("fill").style.right = 100 - toPos(range.hi) / 10 + "%";
  $("span").textContent = rangeText();
  $("reset").hidden = unfiltered();
}
function applyRange() {
  const n = ["max", 1, ["get", "n"]];
  const filter = unfiltered() ? null : ["all", [">=", n, range.lo], ["<=", n, range.hi]];
  if (map.getLayer("dots")) map.setFilter("dots", filter);
  clearTimeout(naming);
  naming = setTimeout(() => { if (map.getLayer("names")) map.setFilter("names", filter); }, 250);
  const left = cities.filter(inRange).length;
  $("shown").textContent = unfiltered() ? `Showing all ${nf.format(left)} places` : `Showing ${nf.format(left)} of ${nf.format(cities.length)} places`;
  $("random").disabled = !left;
  renderStats();
}
for (const end of ["lo", "hi"]) {
  $(end).addEventListener("input", e => setRange(end, toCount(+e.target.value)));
  $(end).addEventListener("keydown", e => {
    const step = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, PageDown: -10, PageUp: 10, Home: -MOST, End: MOST }[e.key];
    if (!step) return;
    e.preventDefault();
    setRange(end, ends[end] + step);
  });
}
$("reset").addEventListener("click", () => { ends.lo = 1; ends.hi = MOST; paintRange(); applyRange(); });
$("ticks").append(...[1, 5, 10, 25, 50, MOST].map(n => h("span", { style: `left:${toPos(n) / 10}%` }, String(n))));

/* Top-10 pages. They follow the filter, so they always describe the circles on the map. */
const PAGES = {
  countries: {
    title: "Countries with the most twinned cities",
    list(pool) {
      const tally = new Map();
      for (const c of pool) tally.set(c.countries[0], (tally.get(c.countries[0]) || 0) + 1);
      return [...tally].map(([land, n]) => ({ n, land })).sort((a, b) => b.n - a.n || a.land[0].localeCompare(b.land[0]));
    },
    row: x => ({ iso: x.land[1], name: x.land[0], go: () => zoomTo(x.land), does: `Zoom to ${x.land[0]}` }),
  },
  cities: {
    title: "Cities with the most twins",
    list: pool => pool.map(c => ({ n: c.live, c })).sort((a, b) => b.n - a.n || (b.c.pop || 0) - (a.c.pop || 0)),
    row: ({ c }) => ({ iso: c.countries[0][1], name: c.name, sub: countryText(c), go: () => open(c), does: `Show the twins of ${c.name}` }),
  },
};
const TABS = [...Object.keys(PAGES), "sep"];
let page = "countries";

function renderStats() {
  for (const k of TABS) {
    $("tab-" + k).setAttribute("aria-selected", String(k === page));
    $("tab-" + k).tabIndex = k === page ? 0 : -1;
  }
  $("page").hidden = page === "sep";
  $("sep").hidden = page !== "sep";
  if (page === "sep") return;
  const { title, list, row } = PAGES[page];
  $("page").setAttribute("aria-labelledby", "tab-" + page);
  const all = list(cities.filter(c => c.live && inRange(c))), ten = all.slice(0, 10);
  const tied = ten.length === 10 ? all.filter((x, k) => k >= 10 && x.n === ten[9].n).length : 0;
  $("page").replaceChildren(
    h("h3", {}, title),
    unfiltered() ? "" : h("p", { class: "note" }, `Counting only cities with ${rangeText()} ${range.hi === 1 ? "twin" : "twins"}.`),
    ten.length
      ? h("ol", {}, ten.map((x, k) => {
        const r = row(x);
        return h("li", {}, h("button", { type: "button", onclick: r.go, title: r.does },
          h("span", { class: "rank" }, String(k + 1)), flag(r.iso),
          h("span", { class: "name" }, r.name, r.sub ? h("small", {}, r.sub) : null),
          h("span", { class: "n" }, nf.format(x.n)),
          h("i", { style: `width:${100 * x.n / ten[0].n}%` })));
      }))
      : h("p", { class: "note" }, "Nothing to rank: no city has that many twins."),
    tied ? h("p", { class: "note" }, `${nf.format(tied)} more ${tied === 1 ? "is" : "are"} level with number 10.`) : "");
}
TABS.forEach((k, at) => {
  $("tab-" + k).addEventListener("click", () => { page = k; renderStats(); });
  $("tab-" + k).addEventListener("keydown", e => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    page = TABS[(at + (e.key === "ArrowRight" ? 1 : TABS.length - 1)) % TABS.length];
    renderStats();
    $("tab-" + page).focus();
  });
});

function zoomTo(land) {
  if (current) close();
  if (!roomy()) setPanel(false);
  const own = cities.filter(c => c.countries[0] === land && inRange(c));
  // leave out the far-flung few per cent (overseas islands), which would zoom out to half the world
  const span = key => { const v = own.map(c => c[key]).sort((a, b) => a - b), at = f => v[Math.round(f * (v.length - 1))]; return [at(0.03), at(0.97)]; };
  const [w, e] = span("lon"), [s, n] = span("lat");
  map.fitBounds([[w, s], [e, n]], { padding: { top: 84, left: leftEdge(), right: 60, bottom: 60 }, maxZoom: 8, duration: calm ? 0 : 1100 });
}

/* ------------------------------------------------- degrees of separation */

const chains = chainForm($("sep"), {
  where: "on the map", show: showChain, shown: () => route, hide, close, open,
  tab() { page = "sep"; renderStats(); },
  away() { setPanel(false); },
});
function showChain(x) {
  if (!map.getSource("arcs")) return;
  current = null;
  route = x;
  $("other").href = `graph.html#${x.a.qid}-${x.b.qid}`;
  arcIds = [];
  $("card").hidden = true;
  document.body.classList.add("city");
  fade(true);
  let turn = 0;   // whole turns of the globe so far, so that a chain across the date line stays in one piece
  const lines = x.path.slice(1).map((c, k) => {
    const pts = arc(x.path[k], c).map(([lon, lat]) => [lon + turn, lat]);
    turn = 360 * Math.round((pts.at(-1)[0] - c.lon) / 360);
    return { id: k, pts };
  });
  trace(lines, x.path.slice(1, -1), [x.a, x.b], true);
  chains.paint();

  const all = lines.flatMap(l => l.pts), span = v => [Math.min(...v), Math.max(...v)];
  let [w, e] = span(all.map(p => p[0]));
  const [s, n] = span(all.map(p => p[1]));
  if (e - w >= 330) [w, e] = span(x.path.map(c => c.lon));
  const padding = narrow() ? { top: 84, left: 40, right: 40, bottom: 70 } : { top: 84, left: leftEdge(), right: 70, bottom: 60 };
  map.fitBounds([[w, Math.max(s, -70)], [e, Math.min(n, 78)]], { padding, maxZoom: 8, duration: calm ? 0 : 1100 });
}

setPanel(roomy());
paintRange();
applyRange();

$("hint").prepend(
  h("b", {}, nf.format(cities.length)), " towns and cities, ", h("b", {}, nf.format(D.links.length / 4)),
  " twinnings. Click a circle to draw its links.");

/** Sample circles at the size they have on the map right now. */
function legend() {
  const k = scale(map.getZoom()), kids = [];
  for (const n of [1, 10, 50]) {
    const r = k * Math.sqrt(n), px = Math.ceil(2 * r + 2);
    kids.push(h("span", { class: "size", style: `width:${px}px;height:${px}px` }, h("i", { style: `width:${2 * r}px;height:${2 * r}px` })), String(n));
  }
  $("legend").replaceChildren("Twins: ", ...kids);
}
