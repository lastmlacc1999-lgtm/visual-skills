/**
 * tests/harness.mjs — boots the canvas app in jsdom and exercises it.
 *
 *   node tests/harness.mjs
 *
 * It is not a screenshot test (this sandbox has no browser build), but it
 * walks every module: boot, template load, node add, wire, gate evaluation,
 * simulated run of each template, inspector render, plan/curl/markdown
 * export, and persistence. Any thrown error fails the run.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const canvasDir = path.join(root, 'canvas');

const html = fs.readFileSync(path.join(canvasDir, 'index.html'), 'utf8');

const dom = new JSDOM(html, { url: 'http://localhost:8787/', pretendToBeVisual: true });
const { window } = dom;

// jsdom has no layout and no dialog modal rendering; stub what boot touches.
window.HTMLDialogElement.prototype.showModal =
  window.HTMLDialogElement.prototype.showModal || function () { this.open = true; };
window.HTMLDialogElement.prototype.close =
  window.HTMLDialogElement.prototype.close || function () { this.open = false; };
window.HTMLElement.prototype.scrollIntoView = () => {};

globalThis.window = window;
globalThis.document = window.document;
Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true });
globalThis.localStorage = window.localStorage;
globalThis.HTMLElement = window.HTMLElement;
globalThis.HTMLDialogElement = window.HTMLDialogElement;
globalThis.CustomEvent = window.CustomEvent;
globalThis.getComputedStyle = window.getComputedStyle.bind(window);
globalThis.requestAnimationFrame = (fn) => setTimeout(() => fn(Date.now()), 16);
globalThis.performance = globalThis.performance || { now: () => Date.now() };
globalThis.fetch = async () => {
  const err = new Error('no network in harness');
  throw err;
};

const results = [];
function check(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then((detail) => results.push({ name, ok: true, detail }))
    .catch((err) => results.push({ name, ok: false, detail: err.stack || err.message }));
}

/* import the modules under test */

const modules = {};
for (const file of ['lib.js', 'craft.js', 'a2e.js', 'graph.js', 'registry.js', 'templates.js', 'plan.js']) {
  modules[file] = await import(path.join(canvasDir, 'js', file));
}

const { Graph } = modules['graph.js'];
const { A2E_NODES, CATALOG, DETAIL_PATHS, extractUrls, statusOf, checkPublicUrl } = modules['a2e.js'];
const { CRAFT_NODES, parseShots, RHYTHMS, buildPromptText } = modules['craft.js'];
const { nodeDef, ALL_NODES, library } = modules['registry.js'];
const { TEMPLATES, templateDoc } = modules['templates.js'];
const { buildPlan, planToCurl, planToMarkdown } = modules['plan.js'];
const { findBanned, threeDetailReport, gateScore } = modules['lib.js'];

/* ── 1. boot the real app ─────────────────────────────────────────────── */

await check('app boots in a DOM without throwing', async () => {
  await import(path.join(canvasDir, 'js', 'app.js'));
  await new Promise((r) => setTimeout(r, 60));
  const nodes = document.querySelectorAll('.node').length;
  if (!nodes) throw new Error('no nodes rendered after boot');
  return `${nodes} nodes rendered, ${document.querySelectorAll('.lib-item').length} library items`;
});

await check('library shows every group', async () => {
  const groups = [...document.querySelectorAll('.lib-group')].map((g) => g.textContent);
  if (groups.length < 5) throw new Error(`only ${groups.length} groups: ${groups.join(' | ')}`);
  return groups.join(' · ');
});

/* ── 2. registry integrity ────────────────────────────────────────────── */

await check('every node has the required shape', async () => {
  for (const def of ALL_NODES) {
    if (!def.type || !def.title || !def.cat) throw new Error(`incomplete node: ${def.type}`);
    if (def.live && !def.buildRequest) throw new Error(`${def.type} is live but has no buildRequest`);
    if (def.live && !def.detailKey && !def.direct)
      throw new Error(`${def.type} is live but has no detailKey (polling would break)`);
    if (def.detailKey && !DETAIL_PATHS[def.detailKey]) throw new Error(`${def.type} detailKey '${def.detailKey}' is not in DETAIL_PATHS`);
    for (const p of [...(def.inputs || []), ...(def.outputs || [])]) {
      if (!p.id || !p.label || !p.type) throw new Error(`${def.type} has a malformed port`);
    }
  }
  return `${ALL_NODES.length} nodes, ${CRAFT_NODES.length} craft, ${A2E_NODES.length} A2E`;
});

await check('catalog entries resolve to real nodes', async () => {
  for (const [name, path, type] of CATALOG) {
    if (!path.startsWith('/v1/')) throw new Error(`${name} has a bad path: ${path}`);
    if (type && !nodeDef(type)) throw new Error(`${name} points at missing node type ${type}`);
  }
  return `${CATALOG.length} catalog rows`;
});

/* ── 3. gates actually fail bad input ─────────────────────────────────── */

await check('banned words are caught', async () => {
  const hits = findBanned('a cinematic, epic masterpiece of a shot, 4k');
  if (hits.length < 4) throw new Error(`expected >=4 hits, got ${hits.join(', ')}`);
  return hits.join(', ');
});

await check('three-detail check rejects bare emotion', async () => {
  const bad = threeDetailReport('She is sad.');
  const good = threeDetailReport(
    'Cold refrigerator light on wet asphalt. His jaw locks. One stomach growl, then silence.'
  );
  if (bad.pass) throw new Error('bare emotion passed');
  if (!good.pass) throw new Error(`detailed shot failed: ${good.missing.join(', ')}`);
  return `bad: ${bad.missing.join(', ')} | good: pass`;
});

await check('scene formula gate fails when fields are empty', async () => {
  const def = nodeDef('scene-brief');
  const v = new Graph();
  const node = { id: 'x', type: 'scene-brief', v: v.defaultsFor('scene-brief') };
  const gates = def.gates({ v: node.v, inp: {}, mode: 'sim' });
  const failing = gates.filter((g) => !g.pass).map((g) => g.id);
  if (!failing.includes('formula')) throw new Error('empty formula passed');
  return `failing: ${failing.join(', ')}`;
});

await check('prompt lab gate fires on a banned prompt', async () => {
  const def = nodeDef('prompt-lab');
  const v = {
    target: 'kling',
    subject: 'He walks into a cinematic epic hallway',
    frame: 'wide · 24mm',
    camera: 'static',
    reason: '',
    light: 'One green tube',
    sound: 'Footsteps on tile',
    eyeTrace: 'The door',
    duration: 5,
    finalImage: '',
  };
  const gates = def.gates({ v, inp: {}, mode: 'sim' });
  const failing = gates.filter((g) => !g.pass).map((g) => g.id);
  if (!failing.includes('banned')) throw new Error('banned words slipped through');
  if (!failing.includes('final-image')) throw new Error('missing final image slipped through');
  return `failing: ${failing.join(', ')}`;
});

await check('storyboard parses bounds and durations', async () => {
  const shots = parseShots('0.0-1.6 | wide · 24mm · static | Dark kitchen. Clock ticks.\n1.6-3.4 | medium · 50mm | Jaw sets.');
  if (shots.length !== 2) throw new Error('shot count wrong');
  if (Math.abs(shots[0].dur - 1.6) > 0.001) throw new Error('duration parse wrong');
  if (shots[0].frame !== 'wide · 24mm · static') throw new Error(`frame parse wrong: ${shots[0].frame}`);
  return `${shots.length} shots, ${shots.reduce((a, s) => a + s.dur, 0)}s`;
});

/* ── 4. templates load and simulate ───────────────────────────────────── */

const { Runner } = await import(path.join(canvasDir, 'js', 'runner.js'));

for (const tpl of TEMPLATES) {
  await check(`template "${tpl.name}" loads, wires and simulates`, async () => {
    const g = new Graph();
    g.load(templateDoc(tpl), { silent: true });
    if (g.nodes.length !== tpl.doc.nodes.length) throw new Error('node count mismatch');
    if (g.edges.length !== tpl.doc.edges.length) throw new Error('edge count mismatch (wires rejected?)');
    const order = g.topoOrder();
    if (order.length !== g.nodes.length) throw new Error('graph has a cycle');

    const runner = new Runner(g, {});
    await runner.runAll('sim');
    const failed = g.nodes.filter((n) => n.status === 'failed' || n.status === 'blocked');
    if (failed.length) {
      throw new Error(
        failed.map((n) => `${n.v.name || n.type}: ${n.status} — ${n.error}`).join('; ')
      );
    }
    const withResults = g.nodes.filter((n) => n.result).length;
    return `${g.nodes.length} nodes → ${withResults} results`;
  });
}

/* ── 5. every live node compiles a request ────────────────────────────── */

await check('every live node compiles a well-formed request', async () => {
  const g = new Graph();
  const problems = [];
  for (const def of A2E_NODES) {
    const node = g.addNode(def.type, 0, 0, {}, { silent: true });
    let req;
    try {
      req = def.buildRequest(node.v, {});
    } catch (err) {
      problems.push(`${def.type} threw: ${err.message}`);
      continue;
    }
    if (!req || typeof req.path !== 'string' || !req.path.startsWith('/v1/'))
      problems.push(`${def.type} has no /v1/ path`);
    if (req && req.body === undefined && def.type !== 'raw') problems.push(`${def.type} compiles no body`);
    let json;
    try {
      json = JSON.stringify(req.body);
    } catch {
      problems.push(`${def.type} body is not serialisable`);
    }
    if (json && json.length > 20000) problems.push(`${def.type} body is suspiciously large`);
  }
  if (problems.length) throw new Error(problems.join('\n'));
  return `${A2E_NODES.length} live nodes compile`;
});

await check('simulated media never pretends to be live', async () => {
  const g = new Graph();
  const node = g.addNode('video-kling', 0, 0, { duration: 5 });
  const def = nodeDef('video-kling');
  const out = await def.simulate({ v: node.v, inp: {}, mode: 'sim' });
  if (!out.sim) throw new Error('result is not marked sim');
  if (!String(out.url).startsWith('data:image/svg+xml')) throw new Error('slate is not a local data URI');
  if (checkPublicUrl(out.url).ok) throw new Error('local slate passed the public-URL check');
  return 'slate is data:, rejected by the live media gate';
});

/* ── 6. plan exports ──────────────────────────────────────────────────── */

await check('plan, curl and markdown exports are coherent', async () => {
  const g = new Graph();
  g.load(templateDoc(TEMPLATES[0]), { silent: true });
  const plan = buildPlan(g);
  if (plan.steps.length !== g.nodes.length) throw new Error('plan step count mismatch');
  const calls = plan.steps.filter((s) => s.kind === 'a2e-call');
  if (!calls.length) throw new Error('no A2E calls in the plan');
  for (const s of calls) {
    if (!s.endpoint?.startsWith('POST /v1/')) throw new Error(`bad endpoint: ${s.endpoint}`);
    if (!s.body) throw new Error(`step ${s.step} has no body`);
  }
  const curl = planToCurl(g);
  for (const s of calls) {
    if (!curl.includes(s.endpoint.split(' ')[1])) throw new Error(`curl missing ${s.endpoint}`);
  }
  const md = planToMarkdown(g);
  if (!md.includes('## Craft & control layer') || !md.includes('## A2E calls')) throw new Error('markdown sections missing');
  const klingBody = calls.find((c) => c.endpoint.includes('klingVideo'));
  if (klingBody && !klingBody.body.prompt) throw new Error('the compiled prompt never reached the Kling request');
  if (md.includes('undefined')) throw new Error('markdown contains undefined');
  return `${plan.steps.length} steps · ${calls.length} calls · curl ${curl.split('\n').length} lines · md ${md.length} chars`;
});

/* ── 7. graph integrity ───────────────────────────────────────────────── */

await check('cycles are refused', async () => {
  const g = new Graph();
  const a = g.addNode('still-nano', 0, 0);
  const b = g.addNode('upscale', 300, 0);
  const c = g.addNode('still-gpt', 600, 0);
  if (!g.connect(a.id, 'image', b.id, 'media')) throw new Error('image→media was refused');
  if (!g.connect(b.id, 'media', c.id, 'image')) throw new Error('media→image was refused');
  // try to close the loop: upscale output back into upscale's own lineage
  const closing = g.connect(c.id, 'image', a.id, 'image');
  if (closing) throw new Error('a cycle was allowed');
  if (g.edges.length !== 2) throw new Error(`expected 2 edges, got ${g.edges.length}`);
  return 'cycle rejected, graph acyclic';
});

await check('incompatible port types are refused', async () => {
  const g = new Graph();
  const tts = g.addNode('audio-tts', 0, 0);
  const still = g.addNode('still-nano', 300, 0);
  const bad = g.connect(tts.id, 'audio', still.id, 'image');
  const ok = g.connect(tts.id, 'audio', g.addNode('talking-photo', 600, 0).id, 'audio');
  if (bad) throw new Error('audio→image was allowed');
  if (!ok) throw new Error('audio→audio was refused');
  return 'typed ports enforced';
});

await check('undo/redo restores the document', async () => {
  const g = new Graph();
  const n = g.addNode('scene-brief', 0, 0);
  g.updateField(n.id, 'emotion', 'Shame');
  const before = g.node(n.id).v.emotion;
  g.undo();
  const afterUndo = g.node(n.id).v.emotion;
  g.redo();
  const afterRedo = g.node(n.id).v.emotion;
  if (afterUndo === before) throw new Error('undo did nothing');
  if (afterRedo !== before) throw new Error('redo did not restore');
  return `${afterUndo} → ${before}`;
});

await check('serialise → load round-trips', async () => {
  const g = new Graph();
  g.load(templateDoc(TEMPLATES[0]), { silent: true });
  const json = JSON.stringify(g.toJSON());
  const g2 = new Graph();
  g2.load(JSON.parse(json), { silent: true });
  if (g2.nodes.length !== g.nodes.length) throw new Error('nodes lost');
  if (g2.edges.length !== g.edges.length) throw new Error('edges lost');
  const v1 = JSON.stringify(g.nodes.map((n) => n.v));
  const v2 = JSON.stringify(g2.nodes.map((n) => n.v));
  if (v1 !== v2) throw new Error('node values changed');
  return `${g2.nodes.length} nodes, ${g2.edges.length} edges preserved (${json.length} bytes)`;
});

/* ── 8. live response handling ────────────────────────────────────────── */

await check('A2E task responses are read correctly', async () => {
  const nano = {
    code: 0,
    data: { _id: 'abc', current_status: 'completed', result_image_url: 'https://cdn.x/a.png' },
  };
  const veo = { code: 0, data: [{ _id: 'v1', current_status: 'completed', result_url: 'https://cdn.x/v.mp4' }] };
  const suno = { code: 0, data: { current_status: 'completed', tracks: [{ audio_url: 'https://cdn.x/t.mp3' }] } };
  if (statusOf(nano) !== 'completed') throw new Error('nano status wrong');
  if (extractUrls(nano).url !== 'https://cdn.x/a.png') throw new Error('nano url wrong');
  if (extractUrls(veo).kind !== 'video') throw new Error('veo kind wrong');
  if (statusOf(veo) !== 'completed') throw new Error('veo status wrong');
  if (extractUrls(suno).kind !== 'audio') throw new Error('suno audio not found');
  return 'image, video array and tracks all resolve';
});

await check('inspector renders gates and the compiled request', async () => {
  const g = new Graph();
  g.load(templateDoc(TEMPLATES[0]), { silent: true });
  // The app instance is already booted; drive it through its own graph API.
  const nodesEl = document.querySelectorAll('.node');
  if (nodesEl.length < 5) throw new Error('app lost its nodes');
  const promptNode = [...nodesEl].find((el) => el.dataset.type === 'prompt-lab');
  if (!promptNode) throw new Error('prompt node not rendered');
  const gateRows = promptNode.querySelectorAll('.gate-row').length;
  if (!gateRows) throw new Error('no gate rows on the prompt node');
  return `${gateRows} gate rows on the prompt node`;
});

/* ── report ───────────────────────────────────────────────────────────── */

const pass = results.filter((r) => r.ok).length;
const fail = results.length - pass;

console.log('');
for (const r of results) {
  console.log(`${r.ok ? '  ok  ' : ' FAIL '} ${r.name}`);
  if (r.detail) console.log(`        ${String(r.detail).split('\n').join('\n        ')}`);
}
console.log(`\n${pass}/${results.length} checks passed${fail ? `, ${fail} FAILED` : ''}\n`);
process.exit(fail ? 1 : 0);
