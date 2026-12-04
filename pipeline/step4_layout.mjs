// Step 4: work out where each place goes in the graph (graph.html).  Run with: node step4_layout.mjs
//
// The places that can reach each other through current twinnings form a group. The largest group gets a force layout
// (places repel, twins attract), started from distances within the network. The small groups are packed in rings around it.
// Everything is seeded, so the same data always gives the same picture.

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const data = name => fileURLToPath(new URL("../data/" + name, import.meta.url));
const D = JSON.parse(readFileSync(data("cities.js"), "utf8").replace(/^[^]*?window\.TWINS=/, "").replace(/;\s*$/, ""));
const N = D.cities.length;
const near = Array.from({ length: N }, () => []);
for (let k = 0; k < D.links.length; k += 4) {
  if (D.links[k + 3]) continue;                       // ended
  near[D.links[k]].push(D.links[k + 1]);
  near[D.links[k + 1]].push(D.links[k]);
}
let seed = 20261125;
const random = () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

/* ------------------------------------------------------------------ groups */

function search(s, dist) {
  const queue = [s];
  dist[s] = 0;
  for (let k = 0; k < queue.length; k++) for (const v of near[queue[k]]) if (dist[v] < 0) { dist[v] = dist[queue[k]] + 1; queue.push(v); }
  return queue;
}
const seen = new Int32Array(N).fill(-1), groups = [];
for (let i = 0; i < N; i++) if (seen[i] < 0 && near[i].length) groups.push(search(i, seen).sort((a, b) => a - b));
groups.sort((a, b) => b.length - a.length || a[0] - b[0]);
console.log(`${groups.length} groups, the largest with ${groups[0].length} places`);

/* ---------------------------------------------------- starting positions */

/** PivotMDS: positions whose distances resemble the number of steps between places, from a sample of 120 of them. */
function pivotStart(ids) {
  const n = ids.length, K = Math.min(120, n), at = new Map(ids.map((v, k) => [v, k]));
  const C = [], closest = new Float64Array(n).fill(Infinity);
  let p = ids.reduce((a, b) => near[b].length > near[a].length ? b : a);
  for (let k = 0; k < K; k++) {
    const dist = new Int32Array(N).fill(-1);
    search(p, dist);
    const row = new Float64Array(n);
    let far = 0;
    ids.forEach((v, j) => { row[j] = dist[v] ** 2; closest[j] = Math.min(closest[j], dist[v]); if (closest[j] > closest[far]) far = j; });
    C.push(row);
    p = ids[far];                                     // next pivot: the place furthest from all so far
  }
  const rowMean = C.map(r => r.reduce((a, b) => a + b, 0) / n), colMean = new Float64Array(n);
  for (const r of C) for (let j = 0; j < n; j++) colMean[j] += r[j] / K;
  const all = rowMean.reduce((a, b) => a + b, 0) / K;
  C.forEach((r, k) => { for (let j = 0; j < n; j++) r[j] = -0.5 * (r[j] - rowMean[k] - colMean[j] + all); });
  const M = C.map(a => C.map(b => { let s = 0; for (let j = 0; j < n; j++) s += a[j] * b[j]; return s; }));
  const axes = [];
  for (let d = 0; d < 2; d++) {
    let v = Array.from({ length: K }, () => random() - 0.5);
    for (let it = 0; it < 300; it++) {
      for (const u of axes) { const dot = u.reduce((s, x, k) => s + x * v[k], 0); v = v.map((x, k) => x - dot * u[k]); }
      const w = M.map(r => r.reduce((s, x, k) => s + x * v[k], 0)), len = Math.hypot(...w);
      v = w.map(x => x / len);
    }
    axes.push(v);
  }
  const pos = axes.map(v => { const x = new Float64Array(n); v.forEach((c, k) => { for (let j = 0; j < n; j++) x[j] += c * C[k][j]; }); return x; });
  const spread = Math.sqrt(pos[0].reduce((s, x) => s + x * x, 0) / n);
  return pos.map(x => x.map(y => y / spread));
}

/* ------------------------------------------------------------ force layout */

/** ForceAtlas2 in LinLog mode, with a quadtree standing in for far-away places. */
function forceLayout(ids, rounds, [X, Y], { gravity }) {
  const n = ids.length, at = new Map(ids.map((v, k) => [v, k]));
  const A = [], B = [];
  ids.forEach((v, k) => { for (const u of near[v]) if (at.get(u) > k) { A.push(k); B.push(at.get(u)); } });
  const mass = Float64Array.from(ids, v => near[v].length + 1);
  const size = 12 * Math.sqrt(n);
  const x = Float64Array.from(X, v => v * size + (random() - 0.5) * size * 0.05), y = Float64Array.from(Y, v => v * size + (random() - 0.5) * size * 0.05);
  const fx = new Float64Array(n), fy = new Float64Array(n), gx = new Float64Array(n), gy = new Float64Array(n);
  const cap = 4 * n + 64, child = new Int32Array(cap * 4), m = new Float64Array(cap), cx = new Float64Array(cap), cy = new Float64Array(cap), leaf = new Int32Array(cap), wide = new Float64Array(cap);
  const bx = new Float64Array(cap), by = new Float64Array(cap), stack = new Int32Array(4096);
  let speed = 1;
  for (let it = 0; it < rounds; it++) {
    // quadtree
    let lo = Infinity, hi = -Infinity;
    for (let k = 0; k < n; k++) { lo = Math.min(lo, x[k], y[k]); hi = Math.max(hi, x[k], y[k]); }
    let cells = 1;
    child.fill(-1, 0, 4); m[0] = cx[0] = cy[0] = 0; leaf[0] = -1; wide[0] = hi - lo + 1e-6; bx[0] = by[0] = lo;
    for (let k = 0; k < n; k++) {
      let c = 0, deep = 0;
      for (;;) {
        const empty = m[c] === 0;
        cx[c] += x[k] * mass[k]; cy[c] += y[k] * mass[k]; m[c] += mass[k];
        if (empty) { leaf[c] = k; break; }
        if (++deep > 40 || cells + 2 >= cap) { break; }
        const half = wide[c] / 2, place = (px, py) => (px >= bx[c] + half ? 1 : 0) + (py >= by[c] + half ? 2 : 0);
        const sprout = q => {
          const d = cells++;
          child.fill(-1, d * 4, d * 4 + 4); m[d] = cx[d] = cy[d] = 0; leaf[d] = -1; wide[d] = half;
          bx[d] = bx[c] + (q & 1 ? half : 0); by[d] = by[c] + (q & 2 ? half : 0); child[c * 4 + q] = d;
          return d;
        };
        if (leaf[c] >= 0) {                           // move the place already here one level down
          const o = leaf[c], q = place(x[o], y[o]), d = sprout(q);
          leaf[c] = -1; leaf[d] = o; m[d] = mass[o]; cx[d] = x[o] * mass[o]; cy[d] = y[o] * mass[o];
        }
        const q = place(x[k], y[k]);
        c = child[c * 4 + q] >= 0 ? child[c * 4 + q] : sprout(q);
      }
    }
    // forces
    for (let k = 0; k < n; k++) {
      let sx = 0, sy = 0, top = 0;
      stack[top++] = 0;
      while (top) {
        const c = stack[--top];
        if (leaf[c] === k && m[c] === mass[k]) continue;
        const dx = x[k] - cx[c] / m[c], dy = y[k] - cy[c] / m[c], d2 = dx * dx + dy * dy + 1e-4;
        if (leaf[c] >= 0 || wide[c] * wide[c] < 1.0 * d2) { const f = 2 * mass[k] * m[c] / d2; sx += dx * f; sy += dy * f; continue; }
        for (let q = 0; q < 4; q++) { const d = child[c * 4 + q]; if (d >= 0) stack[top++] = d; }
      }
      const r = Math.hypot(x[k], y[k]) + 1e-6, g = gravity * mass[k];
      fx[k] = sx - g * x[k] / r * Math.sqrt(r); fy[k] = sy - g * y[k] / r * Math.sqrt(r);
    }
    for (let e = 0; e < A.length; e++) {
      const a = A[e], b = B[e], dx = x[a] - x[b], dy = y[a] - y[b], d = Math.hypot(dx, dy) + 1e-6, f = 3.2 * Math.log1p(d) / d;
      fx[a] -= dx * f; fy[a] -= dy * f; fx[b] += dx * f; fy[b] += dy * f;
    }
    // speed: slow down where places jitter back and forth
    let swing = 0, pull = 0;
    for (let k = 0; k < n; k++) { swing += mass[k] * Math.hypot(fx[k] - gx[k], fy[k] - gy[k]); pull += mass[k] * Math.hypot(fx[k] + gx[k], fy[k] + gy[k]) / 2; }
    speed = Math.min(speed * 1.5, pull / (swing + 1e-9));
    for (let k = 0; k < n; k++) {
      const s = speed / (1 + Math.sqrt(speed * mass[k] * Math.hypot(fx[k] - gx[k], fy[k] - gy[k])));
      x[k] += fx[k] * s; y[k] += fy[k] * s;
      gx[k] = fx[k]; gy[k] = fy[k];
    }
    if (n > 1000 && it % 100 === 99) console.log(`  round ${it + 1}, speed ${speed.toFixed(3)}`);
  }
  return [x, y];
}

/** Push apart circles that overlap. */
function spread(x, y, r, rounds) {
  const n = x.length, cell = 2 * Math.max(...r);
  for (let it = 0; it < rounds; it++) {
    const grid = new Map();
    for (let k = 0; k < n; k++) { const g = Math.floor(x[k] / cell) * 73856093 ^ Math.floor(y[k] / cell) * 19349663; (grid.get(g) || grid.set(g, []).get(g)).push(k); }
    let moved = 0;
    for (let k = 0; k < n; k++) {
      const i = Math.floor(x[k] / cell), j = Math.floor(y[k] / cell);
      for (let a = i - 1; a <= i + 1; a++) for (let b = j - 1; b <= j + 1; b++) for (const o of grid.get(a * 73856093 ^ b * 19349663) || []) {
        if (o <= k) continue;
        let dx = x[k] - x[o], dy = y[k] - y[o], d = Math.hypot(dx, dy);
        const want = r[k] + r[o];
        if (d >= want) continue;
        if (d < 1e-6) { dx = random() - 0.5; dy = random() - 0.5; d = Math.hypot(dx, dy); }
        const push = (want - d) / d * 0.45, wk = r[o] / want, wo = r[k] / want;
        x[k] += dx * push * wk; y[k] += dy * push * wk; x[o] -= dx * push * wo; y[o] -= dy * push * wo;
        moved++;
      }
    }
    if (!moved) break;
  }
}

const px = new Float64Array(N).fill(NaN), py = new Float64Array(N).fill(NaN);
const t0 = Date.now();
const big = groups[0], rounds = Number(process.argv[2]) || 700;
const [bx, by] = forceLayout(big, rounds, pivotStart(big), { gravity: 0.04 });

// centre it, and scale so that the typical distance between neighbours on the page is 1
let mx = 0, my = 0;
for (let k = 0; k < big.length; k++) { mx += bx[k] / big.length; my += by[k] / big.length; }
const reach = Float64Array.from(bx, (v, k) => Math.hypot(v - mx, by[k] - my)).sort();
const unit = reach[Math.floor(big.length * 0.9)] / Math.sqrt(big.length * 0.9 / Math.PI) * 0.8;
for (let k = 0; k < big.length; k++) { bx[k] = (bx[k] - mx) / unit; by[k] = (by[k] - my) / unit; }
spread(bx, by, Float64Array.from(big, v => 0.2 * Math.sqrt(near[v].length) + 0.12), 120);
big.forEach((v, k) => { px[v] = bx[k]; py[v] = by[k]; });
let R = 0;
for (const v of big) R = Math.max(R, Math.hypot(px[v], py[v]));
console.log(`largest group laid out in ${((Date.now() - t0) / 1000).toFixed(0)} s, radius ${R.toFixed(0)}, 99% within ${(reach[Math.floor(big.length * 0.99)] / unit).toFixed(0)}`);

/* ------------------------------------------- small groups, in rings around */

const small = groups.slice(1).map(ids => {
  const n = ids.length;
  let x, y;
  if (n === 2) { const a = random() * Math.PI; x = [-Math.cos(a) * 0.5, Math.cos(a) * 0.5]; y = [-Math.sin(a) * 0.5, Math.sin(a) * 0.5]; }
  else {
    [x, y] = forceLayout(ids, 400, [ids.map(() => random() - 0.5), ids.map(() => random() - 0.5)], { gravity: 0.3 });
    let total = 0, count = 0;
    ids.forEach((v, k) => { for (const u of near[v]) { const j = ids.indexOf(u); total += Math.hypot(x[k] - x[j], y[k] - y[j]); count++; } });
    const f = 1.2 / (total / count), ox = x.reduce((a, b) => a + b, 0) / n, oy = y.reduce((a, b) => a + b, 0) / n;
    x = Float64Array.from(x, v => (v - ox) * f); y = Float64Array.from(y, v => (v - oy) * f);
    spread(x, y, ids.map(v => 0.2 * Math.sqrt(near[v].length) + 0.25), 60);
  }
  const r = Math.max(...Array.from(x, (v, k) => Math.hypot(v, y[k]))) + 0.4;
  return { ids, x, y, r };
});
let ring = R + 4, k = 0;
while (k < small.length) {
  const start = k, thick = small[k].r, mid = ring + thick;
  let used = 0;
  while (k < small.length) {
    const need = 2 * Math.asin(Math.min(1, small[k].r / mid));
    if (used + need > 2 * Math.PI) break;
    used += need;
    k++;
  }
  const last = k === small.length, gap = last ? 0 : (2 * Math.PI - used) / (k - start);
  let a = -Math.PI / 2;
  for (let j = start; j < k; j++) {
    const g = small[j], half = Math.asin(Math.min(1, g.r / mid)) + gap / 2;
    a += half;
    g.ids.forEach((v, i) => { px[v] = Math.cos(a) * mid + g.x[i]; py[v] = Math.sin(a) * mid + g.y[i]; });
    a += half;
  }
  ring += 2 * thick + 0.1;
}
console.log(`rings end at radius ${ring.toFixed(0)}`);

const whole = v => Number.isNaN(v) ? null : Math.round(v * 100);
let check = 0;   // the page works this out too, to notice a layout that belongs to other data
for (const c of D.cities) check = Math.imul(check ^ Number(c[0].slice(1)), 16777619);
for (const x of D.links) check = Math.imul(check ^ x, 16777619);
const out = { check, radius: Math.round(ring * 100), xy: Array.from({ length: N }, (_, i) => [whole(px[i]), whole(py[i])]).flat() };
writeFileSync(data("layout.js"), "// Generated by pipeline/step4_layout.mjs: where each place of cities.js goes in the graph (null: no current twins).\nwindow.TWINS_LAYOUT=" + JSON.stringify(out) + ";\n");
console.log(`data/layout.js written, ${(JSON.stringify(out).length / 1e3).toFixed(0)} KB, ${((Date.now() - t0) / 1000).toFixed(0)} s in all`);
