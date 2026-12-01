/**
 * tests/geometry.mjs — proves the camera puts nodes on screen.
 *
 * jsdom has no layout, so the harness fakes a viewport of a known size and
 * checks the actual CSS transform maths: after fit(), after zoomAt(), after a
 * pan, and after centerOn(). If a node's projected box lands outside the
 * viewport, this fails — which is exactly the bug that made the canvas look
 * empty.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const canvasDir = path.join(root, 'canvas');

const html = fs.readFileSync(path.join(canvasDir, 'index.html'), 'utf8');
const dom = new JSDOM(html, { url: 'http://localhost/', pretendToBeVisual: true });
const { window } = dom;

// A 1440×780 workspace: panes are laid over it in CSS, the viewport gets what's left.
const VIEW = { w: 1440, h: 780, left: 264, top: 52 };
window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
window.HTMLElement.prototype.scrollIntoView = () => {};

// Fake layout for the elements the canvas measures.
const proto = window.HTMLElement.prototype;
Object.defineProperty(proto, 'clientWidth', {
  get() { return this.id === 'viewport' ? VIEW.w : 0; },
  configurable: true,
});
Object.defineProperty(proto, 'clientHeight', {
  get() { return this.id === 'viewport' ? VIEW.h : 0; },
  configurable: true,
});
Object.defineProperty(proto, 'offsetHeight', {
  get() { return this.classList?.contains('node-body') ? 150 : 0; },
  configurable: true,
});
proto.getBoundingClientRect = function () {
  if (this.id === 'viewport') {
    return { left: VIEW.left, top: VIEW.top, width: VIEW.w, height: VIEW.h, right: VIEW.left + VIEW.w, bottom: VIEW.top + VIEW.h, x: VIEW.left, y: VIEW.top };
  }
  return { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0, x: 0, y: 0 };
};

globalThis.window = window;
globalThis.document = window.document;
Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true });
globalThis.localStorage = window.localStorage;
globalThis.HTMLElement = window.HTMLElement;
globalThis.Event = window.Event;
globalThis.CustomEvent = window.CustomEvent;
globalThis.getComputedStyle = window.getComputedStyle.bind(window);
globalThis.requestAnimationFrame = (fn) => setTimeout(() => fn(Date.now()), 8);
globalThis.fetch = async () => { throw new Error('offline'); };

const { Graph } = await import(path.join(canvasDir, 'js', 'graph.js'));
const { CanvasView } = await import(path.join(canvasDir, 'js', 'canvas.js'));
const { TEMPLATES, templateDoc } = await import(path.join(canvasDir, 'js', 'templates.js'));

const results = [];
const check = (name, fn) => {
  try {
    const detail = fn();
    results.push({ name, ok: true, detail });
  } catch (err) {
    results.push({ name, ok: false, detail: err.message });
  }
};

function makeView(doc) {
  const graph = new Graph();
  graph.load(doc, { silent: true });
  const view = new CanvasView({
    graph,
    nodesLayer: document.getElementById('nodes'),
    wires: document.getElementById('wires'),
    viewport: document.getElementById('viewport'),
    world: document.getElementById('world'),
    marquee: document.getElementById('marquee'),
  });
  return { graph, view };
}

/** Where a node's top-left lands on screen, in viewport-local pixels. */
function project(view, node) {
  return {
    x: (node.x - view.cam.x) * view.cam.z,
    y: (node.y - view.cam.y) * view.cam.z,
  };
}

function assertOnScreen(view, label) {
  const nodes = view.graph.nodes;
  if (!nodes.length) throw new Error('no nodes');
  const off = [];
  for (const n of nodes) {
    const p = project(view, n);
    const w = 268 * view.cam.z;
    const h = 150 * view.cam.z;
    const overlaps = p.x + w > 0 && p.x < VIEW.w && p.y + h > 0 && p.y < VIEW.h;
    if (!overlaps) off.push(`${n.v.name || n.type} at (${Math.round(p.x)},${Math.round(p.y)})`);
  }
  if (off.length) throw new Error(`${label}: ${off.length}/${nodes.length} off screen — ${off.slice(0, 3).join('; ')}`);
  return `${nodes.length} nodes visible @ ${Math.round(view.cam.z * 100)}% · camera (${Math.round(view.cam.x)},${Math.round(view.cam.y)})`;
}

/* ── 1. fit puts every template on screen ─────────────────────────────── */

for (const tpl of TEMPLATES) {
  check(`fit() frames "${tpl.name}"`, () => {
    const { view } = makeView(templateDoc(tpl));
    view.fit();
    const detail = assertOnScreen(view, 'after fit');
    const tr = document.getElementById('world').style.transform;
    if (!/^translate\(-?\d/.test(tr)) throw new Error(`transform not applied: "${tr}"`);
    return `${detail} · ${tr}`;
  });
}

/* ── 2. the transform never double-applies the zoom ───────────────────── */

check('transform translates and scales exactly once', () => {
  const { view } = makeView(templateDoc(TEMPLATES[0]));
  view.fit();
  const tr = document.getElementById('world').style.transform;
  const m = tr.match(/^translate\((-?[\d.]+)px, (-?[\d.]+)px\) scale\(([\d.]+)\)$/);
  if (!m) throw new Error(`unexpected transform: ${tr}`);
  const [, tx, ty, scale] = m;
  const expectX = -view.cam.x * view.cam.z;
  const expectY = -view.cam.y * view.cam.z;
  if (Math.abs(Number(tx) - expectX) > 0.5) throw new Error(`x drift: ${tx} vs ${expectX}`);
  if (Math.abs(Number(ty) - expectY) > 0.5) throw new Error(`y drift: ${ty} vs ${expectY}`);
  if (Math.abs(Number(scale) - view.cam.z) > 1e-6) throw new Error('scale mismatch');
  // the world element must stay at its natural size — no width multiplication
  const cssW = document.getElementById('world').style.width;
  if (cssW) throw new Error(`world width was rewritten (${cssW}) — zoom applied twice`);
  return `translate(${tx}, ${ty}) scale(${scale}), world width untouched`;
});

/* ── 3. zoom keeps the point under the cursor fixed ───────────────────── */

check('zoomAt keeps the cursor point pinned', () => {
  const { view } = makeView(templateDoc(TEMPLATES[0]));
  view.fit();
  const cx = VIEW.left + 620;
  const cy = VIEW.top + 300;
  const before = view.screenToWorld(cx, cy);
  view.zoomAt(view.cam.z * 1.6, cx, cy);
  const after = view.screenToWorld(cx, cy);
  if (Math.abs(before.x - after.x) > 0.6 || Math.abs(before.y - after.y) > 0.6)
    throw new Error(`drifted ${Math.abs(before.x - after.x).toFixed(1)}px`);
  return `kept (${Math.round(before.x)},${Math.round(before.y)}) under the cursor at ${Math.round(view.cam.z * 100)}%`;
});

/* ── 4. panning cannot lose the graph, and recover always finds it ────── */

check('pan far away, then recover with fit()', () => {
  const { view } = makeView(templateDoc(TEMPLATES[0]));
  view.fit();
  view.cam.x += 40000;
  view.cam.y -= 25000;
  view.applyCamera();
  if (view.visibleNodes() !== 0) throw new Error('expected an empty viewport after the pan');
  view.fit();
  if (view.visibleNodes() === 0) throw new Error('fit() failed to recover');
  return `recovered ${view.visibleNodes()} nodes after a 40k px pan`;
});

/* ── 5. centerOn a single node ────────────────────────────────────────── */

check('centerOn frames one node without losing it', () => {
  const { graph, view } = makeView(templateDoc(TEMPLATES[0]));
  view.fit();
  const target = graph.nodes[graph.nodes.length - 1];
  view.centerOn(target.id);
  const p = project(view, target);
  if (p.x < 0 || p.x > VIEW.w || p.y < 0 || p.y > VIEW.h)
    throw new Error(`target landed at (${Math.round(p.x)},${Math.round(p.y)})`);
  return `node ${target.id} at (${Math.round(p.x)},${Math.round(p.y)}) in a ${VIEW.w}×${VIEW.h} view`;
});

/* ── 6. dragging a node updates its wire endpoints ────────────────────── */

check('wires follow a moved node', () => {
  const { graph, view } = makeView(templateDoc(TEMPLATES[0]));
  view.fit();
  const edge = graph.edges[0];
  const from = graph.node(edge.from.node);
  const pos = view.portPos(from.id, edge.from.port, 'out');
  if (!pos) throw new Error('no port position');
  from.x += 220;
  from.y += 140;
  const moved = view.portPos(from.id, edge.from.port, 'out');
  if (!moved || moved.x === pos.x || moved.y === pos.y) throw new Error('port position did not move');
  view.drawWires();
  const d = document.querySelector('path[data-edge]')?.getAttribute('d');
  if (!d || !d.includes(String(Math.round(moved.x)))) throw new Error('wire path did not redraw at the new port');
  return `port moved to (${Math.round(moved.x)},${Math.round(moved.y)}), wire follows`;
});

/* ── 7. a new node from the palette is placed in view ─────────────────── */

check('a node added from the palette lands inside the viewport', () => {
  const { graph, view } = makeView(templateDoc(TEMPLATES[0]));
  view.fit();
  const c = view.viewCenterWorld();
  const n = graph.addNode('still-nano', c.x - 134, c.y - 40);
  view.render();
  const p = project(view, n);
  if (p.x < 0 || p.x > VIEW.w - 268 * view.cam.z || p.y < 0 || p.y > VIEW.h)
    throw new Error(`new node at (${Math.round(p.x)},${Math.round(p.y)}) is off screen`);
  return `placed at (${Math.round(p.x)},${Math.round(p.y)})`;
});

/* ── report ───────────────────────────────────────────────────────────── */

const pass = results.filter((r) => r.ok).length;
console.log('');
for (const r of results) {
  console.log(`${r.ok ? '  ok  ' : ' FAIL '} ${r.name}`);
  if (r.detail) console.log(`        ${r.detail}`);
}
console.log(`\n${pass}/${results.length} geometry checks passed${pass === results.length ? '' : ' — FAILED'}\n`);
process.exit(pass === results.length ? 0 : 1);
