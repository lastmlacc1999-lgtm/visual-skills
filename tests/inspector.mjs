/**
 * tests/inspector.mjs — the anti-irritation contract.
 *
 * The inspector used to rebuild its whole DOM on every keystroke, which stole
 * focus mid-word. These checks drive real typing and assert that the field the
 * user is in stays alive, stays focused, and keeps its caret.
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

window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
const proto = window.HTMLElement.prototype;
Object.defineProperty(proto, 'clientWidth', { get() { return this.id === 'viewport' ? 1100 : 0; }, configurable: true });
Object.defineProperty(proto, 'clientHeight', { get() { return this.id === 'viewport' ? 700 : 0; }, configurable: true });
proto.getBoundingClientRect = function () {
  if (this.id === 'viewport') return { left: 0, top: 0, width: 1100, height: 700, right: 1100, bottom: 700, x: 0, y: 0 };
  // jsdom's focus() ignores elements with no geometry; give every element a box
  // so this test measures focus behaviour, not the fake layout.
  return { left: 0, top: 0, width: 300, height: 28, right: 300, bottom: 28, x: 0, y: 0 };
};
Object.defineProperty(proto, 'offsetParent', {
  get() { return this.parentElement || document.body; },
  configurable: true,
});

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
const { Inspector } = await import(path.join(canvasDir, 'js', 'inspector.js'));
const { TEMPLATES, templateDoc } = await import(path.join(canvasDir, 'js', 'templates.js'));

const results = [];
const check = async (name, fn) => {
  try {
    results.push({ name, ok: true, detail: await fn() });
  } catch (err) {
    results.push({ name, ok: false, detail: err.message });
  }
};

function setup(templateIndex = 0) {
  const graph = new Graph();
  graph.load(templateDoc(TEMPLATES[templateIndex]), { silent: true });
  const rootEl = document.getElementById('inspector-body');
  const titleEl = document.getElementById('inspector-title');
  rootEl.innerHTML = '';
  const insp = new Inspector({
    graph,
    root: rootEl,
    titleEl,
    onRun: () => {},
    onToast: () => {},
    onFocus: () => {},
  });
  // every graph change in the app triggers this
  graph.on(() => insp.scheduleRender());
  return { graph, insp, rootEl };
}

/* ── 1. typing must not destroy the field ─────────────────────────────── */

await check('typing keeps the same input element and its focus', async () => {
  const { graph, insp, rootEl } = setup();
  const node = graph.nodes.find((n) => n.type === 'scene-brief');
  insp.select(node.id);

  const input = rootEl.querySelector('input[data-field="emotion"]');
  if (!input) throw new Error('emotion field not rendered');
  input.focus();
  input.value = 'Shame and relief';
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
  input.dispatchEvent(new window.Event('change', { bubbles: true }));

  // the app then fires a debounced soft render
  await new Promise((r) => setTimeout(r, 260));

  const after = rootEl.querySelector('input[data-field="emotion"]');
  if (after !== input) throw new Error('the input element was replaced — focus would be lost');
  if (document.activeElement !== input) {
    const a = document.activeElement;
    const where = a === document.body ? 'body' : a?.id || a?.dataset?.field || a?.tagName;
    throw new Error(`focus left the field for <${where}> (element survived: ${after !== input ? 'no' : 'yes'})`);
  }
  if (graph.node(node.id).v.emotion !== 'Shame and relief') throw new Error('value was not committed');
  return 'same element, still focused, value committed';
});

/* ── 2. a long typing burst commits every keystroke ───────────────────── */

await check('a burst of keystrokes loses nothing', async () => {
  const { graph, insp, rootEl } = setup();
  const node = graph.nodes.find((n) => n.type === 'scene-brief');
  insp.select(node.id);
  const input = rootEl.querySelector('textarea[data-field="desire"]');
  input.focus();

  const sentence = 'To get through the night without reading it.';
  let typed = '';
  for (const ch of sentence) {
    typed += ch;
    input.value = typed;
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 4));
  }
  input.dispatchEvent(new window.Event('change', { bubbles: true }));
  await new Promise((r) => setTimeout(r, 260));

  const committed = graph.node(node.id).v.desire;
  if (committed !== sentence) throw new Error(`committed ${JSON.stringify(committed)}`);
  if (rootEl.querySelector('textarea[data-field="desire"]') !== input) throw new Error('field was replaced mid-sentence');
  return `${sentence.length} characters, one element, exact value`;
});

/* ── 3. gates update live while typing, without touching the field ───── */

await check('gates re-evaluate live while the field stays put', async () => {
  const { graph, insp, rootEl } = setup();
  const node = graph.nodes.find((n) => n.type === 'scene-brief');
  insp.select(node.id);
  const gateEl = rootEl.querySelector('#gates');
  if (!gateEl) throw new Error('no gates panel');
  const before = gateEl.textContent;

  const input = rootEl.querySelector('input[data-field="motif"]');
  input.focus();
  input.value = 'cinematic masterpiece light';
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
  await new Promise((r) => setTimeout(r, 260));

  if (rootEl.querySelector('#gates').textContent === before) throw new Error('gates did not update');
  if (!/banned/i.test(rootEl.querySelector('#gates').textContent)) throw new Error('banned gate did not fire');
  if (document.activeElement !== input) throw new Error('focus lost during the gate update');
  return 'banned gate fired, field untouched and focused';
});

/* ── 4. switching nodes rebuilds exactly once ─────────────────────────── */

await check('switching nodes rebuilds the panel for that node only', () => {
  const { graph, insp, rootEl } = setup();
  const brief = graph.nodes.find((n) => n.type === 'scene-brief');
  const kling = graph.nodes.find((n) => n.type === 'video-kling');

  insp.select(brief.id);
  const firstHead = rootEl.querySelector('.insp-head');
  const firstName = rootEl.querySelector('#insp-name')?.value;

  insp.select(kling.id);
  const secondHead = rootEl.querySelector('.insp-head');
  if (secondHead === firstHead) throw new Error('panel was not rebuilt on selection change');
  if (!/kling/i.test(rootEl.textContent)) throw new Error('wrong node rendered');
  if (firstName === rootEl.querySelector('#insp-name')?.value && firstName === 'Kling clip')
    throw new Error('names look confused');

  insp.select(brief.id);
  if (!/Scene formula/i.test(rootEl.textContent)) throw new Error('did not return to the brief');
  return 'three switches, correct node each time';
});

/* ── 5. sections collapse and stay collapsed ──────────────────────────── */

await check('sections are collapsible and remember their state', () => {
  const { graph, insp, rootEl } = setup();
  const node = graph.nodes.find((n) => n.type === 'prompt-lab');
  insp.select(node.id);

  const params = rootEl.querySelector('details[data-sec="params"]');
  if (!params) throw new Error('no params section');
  if (!params.open) throw new Error('params should start open');

  // simulate the user folding it
  params.open = false;
  params.querySelector('summary').dispatchEvent(new window.Event('click', { bubbles: true }));
  insp.open.params = false;

  // leave and come back
  insp.select(graph.nodes.find((n) => n.type === 'video-kling').id);
  insp.select(node.id);
  const again = rootEl.querySelector('details[data-sec="params"]');
  if (again.open) throw new Error('folded section reopened by itself');
  return 'collapsed state persisted across selection changes';
});

/* ── 6. the request preview tracks the fields ─────────────────────────── */

await check('the A2E request panel reflects edits', async () => {
  const { graph, insp, rootEl } = setup();
  const node = graph.nodes.find((n) => n.type === 'video-kling');
  insp.select(node.id);
  rootEl.querySelector('details[data-sec="request"]').open = true;
  insp.patchRequest(node);

  const first = rootEl.querySelector('#request').textContent;
  const durField = rootEl.querySelector('input[data-field="duration"]');
  durField.value = '11';
  durField.dispatchEvent(new window.Event('input', { bubbles: true }));
  await new Promise((r) => setTimeout(r, 260));

  const second = rootEl.querySelector('#request').textContent;
  if (first === second) throw new Error('request preview did not change');
  if (!second.includes('"duration": "11"')) throw new Error('new duration missing from the request body');
  return 'duration 5 → 11 appears in the compiled body';
});

/* ── 7. no panel is taller than it needs to be ────────────────────────── */

await check('the default panel is compact', () => {
  const { graph, insp, rootEl } = setup();
  const node = graph.nodes.find((n) => n.type === 'scene-brief');
  insp.select(node.id);
  const openSections = [...rootEl.querySelectorAll('details[open]')].map((d) => d.dataset.sec);
  if (openSections.includes('request')) throw new Error('request panel should start folded');
  if (openSections.includes('about')) throw new Error('about panel should start folded');
  if (openSections.length > 2) throw new Error(`too many sections open by default: ${openSections.join(', ')}`);
  return `open by default: ${openSections.join(', ') || 'none'}`;
});

/* ── report ───────────────────────────────────────────────────────────── */

const pass = results.filter((r) => r.ok).length;
console.log('');
for (const r of results) {
  console.log(`${r.ok ? '  ok  ' : ' FAIL '} ${r.name}`);
  if (r.detail) console.log(`        ${r.detail}`);
}
console.log(`\n${pass}/${results.length} inspector checks passed${pass === results.length ? '' : ' — FAILED'}\n`);
process.exit(pass === results.length ? 0 : 1);
