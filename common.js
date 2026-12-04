"use strict";

/* Used by both pages: the data, small helpers and the search boxes. */

/* ------------------------------------------------------------------ data */

const D = window.TWINS;
if (!D || !window.maplibregl) {
  document.getElementById("hint").textContent = !D
    ? "The city data (data/cities.js) did not load. Keep the data folder next to index.html."
    : "The map library did not load. Check your internet connection and reload.";
  throw new Error("missing data or map library");
}

const cities = D.cities.map((a, i) => ({
  i, qid: a[0], name: a[1], lon: a[2], lat: a[3],
  countries: a[4].map(k => D.countries[k]),
  pop: a[5], popYear: a[6], area: a[7], elev: a[8], founded: a[9],
  capitalOf: a[10] < 0 ? null : D.countries[a[10]][0],
  wiki: a[11] === 1 ? a[1] : a[11] || null,
  native: a[12] || null, image: a[13] || null,
  twins: [],
}));
for (let k = 0; k < D.links.length; k += 4) {
  const [a, b, since, ended] = D.links.slice(k, k + 4);
  cities[a].twins.push({ to: cities[b], since, ended });
  cities[b].twins.push({ to: cities[a], since, ended });
}
for (const c of cities) c.live = c.twins.filter(t => !t.ended).length;
const byQid = new Map(cities.map(c => [c.qid, c]));

/* Colours of the town-limit signs drivers see in some countries: [background, text, border] */
const SIGNS = {
  de: ["#ffcc00", "#111", "#111"],
  fr: ["#fff", "#111", "#d0021b"],
  at: ["#fff", "#111", "#0a56a4"],
  ch: ["#0a56a4", "#fff", "#fff"],
  nl: ["#0a56a4", "#fff", "#fff"],
  jp: ["#0a56a4", "#fff", "#fff"],
  pl: ["#00703c", "#fff", "#fff"],
  us: ["#006b3f", "#fff", "#fff"],
};

/* --------------------------------------------------------------- helpers */

const $ = id => document.getElementById(id);
const nf = new Intl.NumberFormat("en");
const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
const narrow = () => innerWidth <= 720;

function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else el.setAttribute(k, v);
  }
  el.append(...kids.flat().filter(x => x != null));
  return el;
}

const flag = iso => iso
  ? h("img", { class: "flag", src: `https://flagcdn.com/w40/${iso}.png`, alt: "", loading: "lazy" })
  : h("span", { class: "flag none" });
const countryText = c => c.countries.map(x => x[0]).join(" / ");
const fold = s => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
  .replace(/ł/g, "l").replace(/ø/g, "o").replace(/đ/g, "d").replace(/ß/g, "ss").replace(/ı/g, "i").replace(/æ/g, "ae");

/** For each city, the positions in `cities` of the ones it is currently twinned with. */
const near = cities.map(c => c.twins.filter(t => !t.ended).map(t => t.to.i));

function townSign(c) {
  const [bg, fg, edge] = SIGNS[c.countries[0] && c.countries[0][1]] || ["#fff", "#111", "#111"];
  return h("div", { class: "sign", style: `--sign-bg:${bg};--sign-fg:${fg};--sign-edge:${edge}` + (edge === "#fff" ? `;box-shadow:0 0 0 3px ${bg}` : "") },
    h("h2", {}, c.name),
    c.native && fold(c.native) !== fold(c.name) ? h("p", {}, c.native) : null);
}

/* ---------------------------------------------------------------- search */

const plain = s => fold(s).replace(/[.'’]/g, "").trim();
const bare = s => plain(s).replace(/,/g, "");
const index = cities.map(c => ({ c, key: bare(c.name), alt: c.native ? bare(c.native) : "", land: plain(countryText(c)) }));

function search(text, most) {
  const find = (name, land) => {
    const score = x => x.key === name || x.alt === name ? 0
      : x.key.startsWith(name) || x.alt.startsWith(name) ? 1
        : x.key.includes(" " + name) || x.key.includes("-" + name) ? 2
          : x.key.includes(name) ? 3 : 9;
    return index.map(x => ({ c: x.c, s: land && !x.land.startsWith(land) ? 9 : score(x) })).filter(x => x.s < 9)
      .sort((a, b) => a.s - b.s || (b.c.pop || 0) - (a.c.pop || 0)).slice(0, most).map(x => x.c);
  };
  const whole = plain(text), comma = whole.lastIndexOf(",");
  if (!whole) return [];
  const found = find(bare(text), "");
  // "Paris, France", but not "Washington, D.C.", which has been found already
  return found.length || comma < 1 ? found : find(bare(whole.slice(0, comma)), whole.slice(comma + 1).trim());
}

/** Suggests cities under a text box. `field.leave` is called when the box loses focus, with the best match for its text. */
function suggest(input, list, most, choose, field = {}) {
  let hits = [], sel = -1;
  const paint = on => {
    on = on && !!input.value.trim();
    list.hidden = !on;
    input.setAttribute("aria-expanded", String(on));
    const same = c => hits.filter(x => x.name === c.name && countryText(x) === countryText(c)).length > 1;
    list.replaceChildren(...(!on ? [] : hits.length
      ? hits.map((c, k) => h("li", { role: "option", id: `${list.id}-${k}`, "aria-selected": String(k === sel), onmousedown: e => { e.preventDefault(); take(c); } },
        flag(c.countries[0] && c.countries[0][1]), h("b", {}, c.name),
        h("span", {}, countryText(c) + (same(c) && c.pop ? `, pop. ${nf.format(c.pop)}` : ""))))
      : [h("li", { class: "none" }, "No twinned city by that name")]));
    if (on && sel >= 0) input.setAttribute("aria-activedescendant", `${list.id}-${sel}`); else input.removeAttribute("aria-activedescendant");
  };
  const clear = () => { hits = []; sel = -1; paint(false); };
  const take = c => { clear(); choose(c); };
  input.addEventListener("input", () => { hits = search(input.value, most); sel = hits.length ? 0 : -1; paint(true); });
  input.addEventListener("focus", () => { if (field.leave) input.select(); else paint(true); });
  // a click that enters a filled box selects its text too; the browser would otherwise drop the selection again
  let entering = false;
  input.addEventListener("pointerdown", () => { entering = !!field.leave && document.activeElement !== input; });
  input.addEventListener("click", () => { if (entering) input.select(); entering = false; });
  input.addEventListener("blur", () => { const top = hits[0]; paint(false); if (field.leave) { clear(); field.leave(top); } });
  input.addEventListener("keydown", e => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (hits.length) { sel = (sel + (e.key === "ArrowDown" ? 1 : hits.length - 1)) % hits.length; paint(true); }
    } else if (hits[sel] && (e.key === "Enter" || (e.key === "Tab" && field.leave))) take(hits[sel]);
    else if (e.key === "Escape") { if (!field.leave) input.value = ""; clear(); input.blur(); }
  });
}

/* ------------------------------------------------- degrees of separation */

/** The shortest chain from a to b, found by searching outwards from a. Of equally short ones it takes the chain through the
    biggest cities, which are the easiest to recognise. `reach` is the number of other places that can be reached from a. */
function findChain(a, b) {
  const N = cities.length, dist = new Int32Array(N).fill(-1), prev = new Int32Array(N).fill(-1), ways = new Float64Array(N), fame = new Float64Array(N);
  dist[a.i] = 0;
  ways[a.i] = 1;
  let ring = [a.i], reach = 0;
  while (ring.length && dist[b.i] < 0) {
    const next = [];
    for (const u of ring) for (const v of near[u]) {
      if (dist[v] < 0) { dist[v] = dist[u] + 1; next.push(v); }
      if (dist[v] !== dist[u] + 1) continue;
      ways[v] += ways[u];
      if (prev[v] < 0 || fame[u] > fame[prev[v]]) prev[v] = u;
    }
    for (const v of next) fame[v] = fame[prev[v]] + Math.log10((cities[v].pop || 0) + 10);
    reach += next.length;
    ring = next;
  }
  if (dist[b.i] < 0) return { a, b, path: null, reach };
  const path = [];
  for (let v = b.i; v >= 0; v = prev[v]) path.unshift(cities[v]);
  return { a, b, path, ways: ways[b.i] };
}

const fullName = c => `${c.name}, ${countryText(c)}`;

/** Fills `box` with the form that finds a chain. `page` says how the page deals with one:
    show(chain) draws it, shown() is the one being drawn, hide() and close() take away what is drawn (close as a step that Back
    can undo), open(city) selects a city, tab() brings the form to the front, away() uncovers the drawing on a small screen,
    and `where` is the drawing's name. */
function chainForm(box, page) {
  const pair = { from: null, to: null };
  let answer = null;
  const picker = (end, label) => [
    h("label", { for: end }, label),
    h("div", { class: "pick" },
      h("input", { id: end, type: "text", placeholder: "Type a city", autocomplete: "off", spellcheck: "false", role: "combobox", "aria-expanded": "false", "aria-controls": end + "-hits" }),
      h("ul", { id: end + "-hits", class: "hits", role: "listbox", "aria-label": label, hidden: "" })),
  ];
  const reply = h("div", { id: "answer", role: "status" }), record = h("div", { id: "longest" });
  box.append(h("h3", {}, "Degrees of separation"), h("p", { class: "note" }, "The shortest chain of current twinnings between two cities."),
    ...picker("from", "From"), ...picker("to", "To"), reply, record);

  function set(end, c) {
    pair[end] = c;
    $(end).value = c ? fullName(c) : "";
  }
  const drawable = () => answer && answer.path && answer.path.length > 1;
  function solve() {
    const { from, to } = pair;
    if (!from || !to) answer = null;
    else if (!answer || answer.a !== from || answer.b !== to) answer = findChain(from, to);
    if (drawable()) draw();
    else if (page.shown()) page.close();
    else paint();
  }
  function draw() {
    const hash = `#${answer.a.qid}-${answer.b.qid}`;
    if (location.hash === hash) page.show(answer); else location.hash = hash;   // every chain has its own link
  }
  function open(a, b) {
    set("from", a);
    set("to", b);
    if (!answer || answer.a !== a || answer.b !== b) answer = findChain(a, b);
    page.tab();
    if (drawable()) page.show(answer); else page.hide();
  }
  function paint() {
    const say = (...kids) => reply.replaceChildren(...kids.filter(Boolean));
    if (!answer) return say();
    const { a, b, path, ways } = answer;
    if (a === b) return say(h("p", {}, "That is the same city twice."));
    if (!path) {
      const back = findChain(b, a);
      const [x, y, n] = answer.reach <= back.reach ? [a, b, answer.reach] : [b, a, back.reach];
      return say(h("p", { class: "big" }, h("b", {}, "No connection")), h("p", {}, n === 0 ? `${x.name} has no current twins.`
        : `Following twinnings from ${x.name} leads to only ${nf.format(n)} other ${n === 1 ? "place" : "places"}, and ${y.name} is not ${n === 1 ? "it" : "one of them"}.`));
    }
    const n = path.length - 1;
    say(
      h("p", { class: "big" }, h("b", {}, nf.format(n)), n === 1 ? " degree of separation" : " degrees of separation"),
      h("p", { class: "note" }, n === 1 ? "They are twinned with each other."
        : ways > 1 ? `One of ${nf.format(ways)} chains this short. This one goes through the biggest cities.` : "There is no other chain this short."),
      page.shown() === answer && !narrow() ? null
        : h("button", { type: "button", class: "plain", onclick: () => { if (narrow()) page.away(); draw(); } }, `Show ${page.where}`),
      h("ol", { class: "chain" }, path.map((c, k) => {
        const link = k && c.twins.find(t => !t.ended && t.to === path[k - 1]);
        return h("li", {}, h("button", { type: "button", title: `Show the twins of ${c.name}`, onclick: () => page.open(c) },
          flag(c.countries[0][1]), h("span", { class: "name" }, c.name, h("small", {}, countryText(c))),
          link && link.since ? h("span", { class: "since", title: `${path[k - 1].name} and ${c.name} have been twinned since ${link.since}` }, `since ${link.since}`) : null));
      })));
  }

  for (const end of ["from", "to"]) {
    const other = end === "from" ? "to" : "from";
    const choose = c => {
      set(end, c);
      if (!pair[other]) $(other).focus(); else $(end).blur();
      solve();
    };
    suggest($(end), $(end + "-hits"), 6, choose, {
      leave(top) {
        const text = $(end).value.trim(), c = pair[end];
        if (c && text === fullName(c)) return;
        if (text && top && plain(top.name) === plain(text)) { set(end, top); solve(); }   // typed in full but not picked
        else if (!text && c) { set(end, null); solve(); }
        else if (c) $(end).value = fullName(c);
      },
    });
  }
  if (D.longest) {
    const { steps, pairs } = D.longest;
    record.append(
      h("h3", {}, `Longest separation: ${steps} degrees`),
      h("p", { class: "note" }, `No two connected places are further apart${pairs.length > 1 ? `. ${pairs.length} pairs share the record` : ""}:`),
      ...pairs.slice(0, 5).map(p => {
        const [a, b] = p.map(k => cities[k]);
        return h("button", { type: "button", class: "plain", title: "Show this chain", onclick: () => { set("from", a); set("to", b); solve(); } },
          flag(a.countries[0][1]), a.name, " to ", flag(b.countries[0][1]), b.name);
      }));
  }
  return { set, solve, open, paint, pair };
}
