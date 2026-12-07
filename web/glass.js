// Glass optics and motion for the site's look (look.css): the lens that bends the ground along each
// glass pane's rim (Chromium only), the light that follows the pointer, the sliding highlight in
// segmented controls, and the page's arrival. Adapted from Split Finish's dashboard (glass.js and
// motion.js, dash.splitfinish.com), with permission. Nothing here moves with "reduce motion" or
// Save battery on.
(() => {
"use strict";
const lowPower = () => document.documentElement.classList.contains("low-power");
const GLASS_PARTS = ".glass, .panel, .source, .gr-class, dialog.settings";
const SVG_NS = "http://www.w3.org/2000/svg";
const LENS_OK = !!(navigator.userAgentData && navigator.userAgentData.brands.some((b) => b.brand === "Chromium"));
const LENS_MAX_AREA = 1300000; // px: bigger panes than this go without a lens (the map is built per pixel; maps are kept, see lensCache)
/* At full strength the edge pixel shows what's about half this many bezel-widths further in. Kept under
   1.25 so the bend magnifies and never folds back: past that, the rim would show the ground mirrored. */
const LENS_REACH = 1.1;
const lessGlass = matchMedia("(prefers-reduced-transparency: reduce), (prefers-contrast: more)");
const lessMotion = matchMedia("(prefers-reduced-motion: reduce)");

const glassPanes = new Map(); // pane -> { filter, w, h, r }; filter is null where the pane has no lens
let lensDefs = null;
let lensSeq = 0;
let glassTimer = 0;

/* ---------- The displacement map ----------
   Red is the shift along x and green along y, 128 meaning none. A pixel at depth d inside the edge
   (d < bezel) reaches inward, along the normal to the nearest edge, by (1 - d/bezel)^1.6 of the filter's
   scale: strongest right at the edge, gone by the time the pane is flat. The corners use the rounded
   rectangle's own geometry, so the bend follows the curve.
   The rim mask is drawn in the same pass: opaque over the outer part of the bezel, where the pane
   shows the bent ground sharp, fading out to nothing where the frosted middle takes over. */
// the maps for a size already seen are kept, so resizing back and forth doesn't redraw them (the
// slowest part: a big pane's map is millions of pixels)
const lensCache = new Map();
function lensImagesCached(w, h, r, bezel) {
  const key = `${w}|${h}|${r}|${bezel}`;
  let images = lensCache.get(key);
  if (!images) {
    images = lensImages(w, h, r, bezel);
    lensCache.set(key, images);
    if (lensCache.size > 40) lensCache.delete(lensCache.keys().next().value);
  }
  return images;
}
function lensImages(w, h, r, bezel) {
  // the way "in" is taken from a rounding at least as wide as the bezel: with the pane's own (tighter)
  // corner, the direction would flip across the corner's diagonal and leave a seam in the bend
  const R = Math.min(Math.max(r, bezel), w / 2, h / 2);
  const sheet = () => {
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    return { canvas, ctx, img: ctx.createImageData(w, h) };
  };
  const mapSheet = sheet(), rimSheet = sheet();
  const px = mapSheet.img.data, rim = rimSheet.img.data;
  new Uint32Array(px.buffer).fill(0xff808080); // every pixel neutral, opaque
  new Uint32Array(rim.buffer).fill(0x00ffffff); // white, fully transparent
  const hw = w / 2, hh = h / 2;
  for (let y = 0; y < h; y++) {
    const dy = y + 0.5 - hh;
    const ay = Math.abs(dy) - (hh - r);
    for (let x = 0; x < w; x++) {
      const dx = x + 0.5 - hw;
      const ax = Math.abs(dx) - (hw - r);
      // how far inside the edge (the pane's own shape)
      const depth = ax > 0 && ay > 0 ? r - Math.hypot(ax, ay) : r - Math.max(ax, ay);
      if (depth < 0 || depth >= bezel) continue;
      // and the unit vector pointing further in (the wider rounding)
      const bx = Math.abs(dx) - (hw - R), by = Math.abs(dy) - (hh - R);
      let nx, ny;
      if (bx > 0 && by > 0) {
        const len = Math.hypot(bx, by);
        nx = (dx < 0 ? bx : -bx) / len;
        ny = (dy < 0 ? by : -by) / len;
      } else if (bx > by) {
        nx = dx < 0 ? 1 : -1; ny = 0;
      } else {
        nx = 0; ny = dy < 0 ? 1 : -1;
      }
      const t = depth / bezel;
      const m = (1 - t) ** 1.6;
      const i = (y * w + x) * 4;
      px[i] = 128 + 127 * m * nx;
      px[i + 1] = 128 + 127 * m * ny;
      // sharp for the outer 45% of the bezel, then a smooth hand-over to the frosted middle
      const f = Math.min(1, Math.max(0, (t - 0.45) / 0.55));
      rim[i + 3] = 255 * (1 - f * f * (3 - 2 * f));
    }
  }
  mapSheet.ctx.putImageData(mapSheet.img, 0, 0);
  rimSheet.ctx.putImageData(rimSheet.img, 0, 0);
  return { map: mapSheet.canvas.toDataURL(), rim: rimSheet.canvas.toDataURL() };
}

function buildLens(pane, rec, w, h, r) {
  if (!lensDefs) {
    lensDefs = document.createElementNS(SVG_NS, "svg");
    lensDefs.setAttribute("width", "0");
    lensDefs.setAttribute("height", "0");
    lensDefs.setAttribute("aria-hidden", "true");
    lensDefs.style.cssText = "position:absolute;pointer-events:none";
    document.body.append(lensDefs);
  }
  rec.filter?.remove();
  // the bezel is wider than the corner's radius (a gentler bend, spread further in), and a capsule
  // (the search, a button) is all lens
  const bezel = Math.max(8, Math.min(48, r * 1.6, Math.min(w, h) / 2 - 1));
  const el = (name, attrs) => {
    const node = document.createElementNS(SVG_NS, name);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    return node;
  };
  const images = lensImagesCached(w, h, r, bezel);
  const whole = { x: 0, y: 0, width: w, height: h, preserveAspectRatio: "none" };
  const filter = el("filter", { id: `lens-${++lensSeq}`, "color-interpolation-filters": "sRGB" });
  // the frosted middle: the ground, blurred
  const soft = el("feGaussianBlur", { in: "SourceGraphic", stdDeviation: 0, result: "soft" });
  // the rim: the ground, bent, and kept only where the rim mask is
  // a window (it asks for its own frost, --win-blur-r) bends the frosted ground, not the sharp one: its
  // header sits right on the rim, and the page's text showing there sharp and warped would fight it
  const frosted = Number.isFinite(parseFloat(getComputedStyle(pane).getPropertyValue("--win-blur-r")));
  const bend = el("feDisplacementMap", { in: frosted ? "soft" : "SourceGraphic", in2: "map", xChannelSelector: "R", yChannelSelector: "G", result: "bent" });
  filter.append(
    el("feImage", { ...whole, href: images.map, result: "map" }),
    el("feImage", { ...whole, href: images.rim, result: "rim" }),
    soft,
    bend,
    el("feComposite", { in: "bent", in2: "rim", operator: "in", result: "edge" }),
  );
  const merge = el("feMerge", {});
  merge.append(el("feMergeNode", { in: "soft" }), el("feMergeNode", { in: "edge" }));
  filter.append(merge);
  lensDefs.append(filter);
  Object.assign(rec, { pane, filter, bend, soft, bezel, w, h, r });
  tuneLens(rec);
  pane.style.setProperty("--lens", `url(#${filter.id})`);
}

// How hard the lenses bend: Settings → Look → Lens bend, 100 being the built-in strength (0 is no bend).
function lensStrength() {
  const pct = 100;
  return (Number.isFinite(pct) ? pct : 100) / 100;
}

// The filter's scale, in pixels: how far the edge pixel reaches. Never as far as the pane's middle,
// or a small pane would show its own far side mirrored.
function lensScale(rec) {
  return Math.round(Math.min(rec.bezel * LENS_REACH * lensStrength(), Math.min(rec.w, rec.h) * 0.48));
}

// How frosted the middle of a pane is: the finish says (--glass-blur-r, in px: Glass more, Clear hardly).
function frost() {
  return parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--glass-blur-r")) || 0;
}

// a pane may ask for more frost than the finish's (the windows do: they hold a lot of text)
function tuneLens(rec, blur = frost()) {
  if (!rec.filter) return;
  const own = parseFloat(getComputedStyle(rec.pane).getPropertyValue("--win-blur-r"));
  rec.bend.setAttribute("scale", lensScale(rec));
  rec.soft.setAttribute("stdDeviation", Number.isFinite(own) ? own : blur);
}

// The strength and the frost can change without rebuilding a single map: only attributes move.
function setLensStrength() {
  const blur = frost();
  for (const rec of glassPanes.values()) tuneLens(rec, blur);
}

function dropPane(pane) {
  const rec = glassPanes.get(pane);
  if (!rec) return;
  rec.filter?.remove();
  for (const p of ["--lens", "--gx", "--gy"]) pane.style.removeProperty(p);
  glassWatch.unobserve(pane);
  glassPanes.delete(pane);
}

// Find the panes the CSS has made glass (--glass: 1) and give each a lens its own size.
function refreshGlassNow() {
  const body = document.documentElement;
  const on = ["glass", "clear"].includes(body.dataset.finish);
  const lens = on && LENS_OK && !lessGlass.matches;
  body.classList.toggle("no-lens", on && !LENS_OK); // the CSS lights the glass harder where it can't bend
  const found = new Set();
  if (on) {
    for (const pane of document.querySelectorAll(GLASS_PARTS)) {
      const cs = getComputedStyle(pane);
      if (cs.getPropertyValue("--glass").trim() !== "1" || !pane.offsetWidth) continue;
      found.add(pane);
      let rec = glassPanes.get(pane);
      if (!rec) {
        rec = { filter: null, w: 0, h: 0, r: 0 };
        glassPanes.set(pane, rec);
        glassWatch.observe(pane);
      }
      const w = pane.offsetWidth, h = pane.offsetHeight;
      const r = Math.min(parseFloat(cs.borderTopLeftRadius) || 0, w / 2, h / 2);
      if (!lens || w * h > LENS_MAX_AREA || r < 4) {
        if (rec.filter) { rec.filter.remove(); rec.filter = null; pane.style.removeProperty("--lens"); }
      } else if (!rec.filter || rec.w !== w || rec.h !== h || rec.r !== r) {
        buildLens(pane, rec, w, h, r);
      }
    }
  }
  for (const pane of [...glassPanes.keys()]) if (!found.has(pane)) dropPane(pane);
  setLensStrength(); // the setting may be what changed
  if (!on) body.style.removeProperty("--light-a");
}

// Sizes settle a moment after a change (the board lays itself out in a frame of its own), so wait a beat.
function refreshGlass() {
  clearTimeout(glassTimer);
  glassTimer = setTimeout(refreshGlassNow, 80);
}

const glassWatch = new ResizeObserver(refreshGlass);
// the board's groups and widgets are rebuilt whenever they change: new panes, new lenses
new MutationObserver(refreshGlass).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden"] });
addEventListener("sitelook", refreshGlass);
addEventListener("hashchange", refreshGlass);
lessGlass.addEventListener("change", refreshGlass);
// windows (Settings, the calendar, grades...) and the notes drawer get their lens as they open
// While one is open, the panes behind it trade their lenses for a plain blur (body.window-open): every
// lens under a window was being redrawn with each frame it scrolled or changed (~22ms a frame against
// ~10 without them), and behind a window the bend doesn't show anyway.
// A window that has just opened animates in under a plain blur (the lens would redraw every frame of
// it), then its lens forms: the bend grows from flat to full with a little wobble.
const openWindows = new Set();
let windowCloseTimer = 0;
function markWindowOpen() {
  const now = new Set(document.querySelectorAll("dialog[open], .drawer.open"));
  clearTimeout(windowCloseTimer);
  if (now.size) document.documentElement.classList.add("window-open");
  // after the last one closes, wait for its closing animation before the panes get their lenses back
  else windowCloseTimer = setTimeout(() => document.documentElement.classList.remove("window-open"), 300);
  for (const w of now) {
    if (openWindows.has(w)) continue;
    const pane = w.matches(".drawer") ? w.querySelector(".drawer-body") : w;
    if (pane) {
      pane.classList.add("glass-moving");
      setTimeout(() => { pane.classList.remove("glass-moving"); formLens(pane); }, 360);
    }
  }
  openWindows.clear();
  for (const w of now) openWindows.add(w);
}
function formLens(pane) {
  const rec = glassPanes.get(pane);
  if (!rec || !rec.filter || lessMotion.matches || lowPower()) return;
  const full = lensScale(rec);
  const start = performance.now(), length = 640;
  const step = (t) => {
    const p = Math.min(1, (t - start) / length);
    // a damped spring: rushes past full, settles back
    const s = p >= 1 ? 1 : 1 - Math.exp(-6 * p) * Math.cos(9.5 * p);
    rec.bend.setAttribute("scale", Math.round(full * s));
    if (p < 1 && glassPanes.get(pane) === rec) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
const windowWatch = new MutationObserver(() => { markWindowOpen(); refreshGlass(); });
for (const el of document.querySelectorAll("dialog, .drawer")) windowWatch.observe(el, { attributes: true, attributeFilter: ["open", "class"] });

/* ---------- Scrolling inside a pane ----------
   The lens is an SVG filter, and the browser runs it again for every frame while something inside the
   pane scrolls (a long deadline list took ~38ms a frame instead of ~22). So while a window's contents
   scroll it wears a plain blur of the same strength (.glass-moving, in the CSS), and gets its lens back
   a moment after the scrolling stops. Only the bend at the rim goes away meanwhile. */
const movingPanes = new Map(); // pane -> timer
addEventListener("scroll", (e) => {
  const t = e.target;
  if (!(t instanceof Element)) return; // the page itself: its panes move with it anyway
  const pane = t.closest(GLASS_PARTS);
  if (!pane || !glassPanes.get(pane)?.filter) return;
  clearTimeout(movingPanes.get(pane));
  pane.classList.add("glass-moving");
  movingPanes.set(pane, setTimeout(() => { pane.classList.remove("glass-moving"); movingPanes.delete(pane); }, 220));
}, { capture: true, passive: true });

/* ---------- The light ---------- */
let glowPane = null;
let lightFrame = 0;
let lastPointer = null;

function clearGlow() {
  if (!glowPane) return;
  glowPane.style.removeProperty("--gx");
  glowPane.style.removeProperty("--gy");
  glowPane = null;
}

// The light and the glow follow the pointer a little behind it, easing in rather than jumping: each frame
// they close a fifth of the gap, and stop asking for frames once they've caught up.
const lightAt = { a: 315, x: 0, y: 0 };
function moveLight() {
  lightFrame = 0;
  const still = lowPower() || lessMotion.matches;
  if (!glassPanes.size || still) { clearGlow(); return; }
  const e = lastPointer;
  // the light comes from the top left (315deg) and swings 35deg either way across the screen
  const a = 315 + (e.clientX / innerWidth - 0.5) * 70;
  const hit = e.target instanceof Element ? e.target.closest(GLASS_PARTS) : null;
  const pane = hit && glassPanes.has(hit) ? hit : null;
  let x = 0, y = 0;
  if (pane) {
    const box = pane.getBoundingClientRect();
    x = e.clientX - box.left; y = e.clientY - box.top;
  }
  if (pane !== glowPane) { clearGlow(); lightAt.x = x; lightAt.y = y; } // a new pane: its glow starts at the pointer
  glowPane = pane;
  lightAt.a += (a - lightAt.a) * 0.2;
  lightAt.x += (x - lightAt.x) * 0.25;
  lightAt.y += (y - lightAt.y) * 0.25;
  document.documentElement.style.setProperty("--light-a", `${lightAt.a.toFixed(1)}deg`);
  if (pane) {
    pane.style.setProperty("--gx", `${Math.round(lightAt.x)}px`);
    pane.style.setProperty("--gy", `${Math.round(lightAt.y)}px`);
  }
  const moving = Math.abs(a - lightAt.a) > 0.3 || Math.abs(x - lightAt.x) > 0.6 || Math.abs(y - lightAt.y) > 0.6;
  if (moving) lightFrame = requestAnimationFrame(moveLight);
}

addEventListener("pointermove", (e) => {
  lastPointer = e;
  if (!lightFrame) lightFrame = requestAnimationFrame(moveLight);
}, { passive: true });
document.documentElement.addEventListener("pointerleave", clearGlow);


/* ---------- Sliding highlight: one pill glides to the chosen choice (motion.js) ---------- */
const calm = lessMotion;
const ON = '[aria-pressed="true"], input:checked + span';
function offsetIn(el, group) {
  let x = 0, y = 0;
  for (let n = el; n && n !== group; n = n.offsetParent) { x += n.offsetLeft; y += n.offsetTop; }
  return [x, y];
}
function place(group) {
  const thumb = group._thumb, on = group.querySelector(ON);
  if (!on || !on.offsetWidth) { thumb.style.opacity = "0"; return; }
  const [x, y] = offsetIn(on, group);
  Object.assign(thumb.style, { width: `${on.offsetWidth}px`, height: `${on.offsetHeight}px`, transform: `translate(${x}px, ${y}px)`, borderRadius: getComputedStyle(on).borderRadius, opacity: "1" });
}
function slide(group) {
  if (group._thumb) return;
  const thumb = document.createElement("span");
  thumb.className = "seg-thumb";
  thumb.setAttribute("aria-hidden", "true");
  group.prepend(thumb);
  group._thumb = thumb;
  group.classList.add("has-thumb");
  place(group);
  requestAnimationFrame(() => thumb.classList.add("ready"));
  new MutationObserver(() => place(group)).observe(group, { subtree: true, attributes: true, attributeFilter: ["aria-pressed", "class"] });
  group.addEventListener("change", () => place(group));
  new ResizeObserver(() => place(group)).observe(group);
}
function slideAll() { if (!calm.matches) for (const g of document.querySelectorAll(".seg, .segs")) slide(g); }
slideAll();
new MutationObserver(slideAll).observe(document.body, { childList: true, subtree: true });

/* ---------- Arrival: panes rise in once, one after another (look.css .arriving .arrive) ---------- */
const ground = document.body;
if (ground.classList.contains("lk-ground") && !calm.matches && !lowPower()) {
  let i = 0;
  for (const el of document.querySelectorAll(".arrive")) if (el.offsetParent) el.style.setProperty("--i", String(Math.min(i++, 9)));
  ground.classList.add("arriving");
  setTimeout(() => ground.classList.remove("arriving"), 1300);
}
refreshGlass();
})();
