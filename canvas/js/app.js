/**
 * app.js — wiring. Owns the graph, the view, the runner, and every control
 * in the chrome. No framework; the DOM is small enough to drive directly.
 */

import { Graph, prefs } from './graph.js';
import { CanvasView } from './canvas.js';
import { Inspector } from './inspector.js';
import { Runner } from './runner.js';
import { API } from './api.js';
import { library, searchNodes, nodeDef, CATALOG } from './registry.js';
import { TEMPLATES, templateDoc } from './templates.js';
import { buildPlan, planToCurl, planToMarkdown } from './plan.js';
import { esc, debounce, download, nowTime, truncate, uid, copy } from './lib.js';

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

/* ── boot ──────────────────────────────────────────────────────────────── */

const graph = new Graph();
const logs = [];
let mode = 'sim';

const view = new CanvasView({
  graph,
  nodesLayer: $('#nodes'),
  wires: $('#wires'),
  viewport: $('#viewport'),
  world: $('#world'),
  marquee: $('#marquee'),
  onSelect: (id) => inspector.select(id),
  onOpen: (id) => inspector.select(id),
});
view.onAdd = (type, x, y) => addNode(type, x, y);
view.onRun = (id) => runNode(id);
view.gatesFor = (node) => inspector.gatesFor(node);

const inspector = new Inspector({
  graph,
  root: $('#inspector-body'),
  titleEl: $('#inspector-title'),
  onRun: (id) => runNode(id),
  onToast: (m) => toast(m),
});
inspector.onFocus = (id) => view.centerOn(id);

const runner = new Runner(graph, {
  onLog: (level, msg) => log(level, msg),
  onNode: () => {
    view.render();
    if (inspector.currentId) inspector.scheduleRender();
    updateStats();
  },
  onState: ({ state, text }) => setRunState(state, text),
});

graph.on((reason) => {
  view.render();
  updateStats();
  if (reason !== 'result' && reason !== 'error') inspector.scheduleRender();
  scheduleSave();
});

/* ── library ───────────────────────────────────────────────────────────── */

function renderLibrary(q = '') {
  const host = $('#library-list');
  const needle = q.trim().toLowerCase();
  const groups = needle
    ? [{ id: 'search', label: `Matches · ${searchNodes(needle).length}`, items: searchNodes(needle) }]
    : library();

  host.innerHTML = groups
    .map(
      (grp) => `
      <div class="lib-group">${esc(grp.label)}</div>
      ${grp.items
        .map(
          (n) => `<button class="lib-item" draggable="true" data-type="${esc(n.type)}" title="${esc(n.about || n.title)}">
            <span class="lib-badge cat-${n.cat}">${esc(n.badge)}</span>
            <span class="lib-item-body"><b>${esc(n.title)}</b><span>${esc(n.short)}</span></span>
            <span class="io">${(n.inputs || []).length}→${(n.outputs || []).length}</span>
          </button>`
        )
        .join('')}`
    )
    .join('');

  host.querySelectorAll('.lib-item').forEach((btn) => {
    btn.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData('application/x-a2e-node', btn.dataset.type);
      e.dataTransfer.effectAllowed = 'copy';
    });
    btn.addEventListener('click', () => {
      const b = graph.bounds();
      addNode(btn.dataset.type, b.x + 60 + (graph.nodes.length % 3) * 40, b.y + b.h + 80);
    });
  });
}

function addNode(type, x, y, values = {}) {
  const node = graph.addNode(type, x, y, values);
  graph.selection = new Set([node.id]);
  graph.emit('add');
  inspector.select(node.id);
  view.centerOn(node.id);
  toast(`Added ${nodeDef(type).title}`);
  return node;
}

/* ── run ───────────────────────────────────────────────────────────────── */

async function runAll() {
  if (mode === 'live') {
    const ok = await ensureLiveReady();
    if (!ok) return;
  }
  $('#btn-run').disabled = true;
  await runner.runAll(mode);
  $('#btn-run').disabled = false;
  updateStats();
  if (graph.nodes.length && view.visibleNodes() === 0) view.fit();
}

async function runNode(id) {
  const node = graph.node(id);
  if (!node) return;
  const def = nodeDef(node.type);
  if (mode === 'live' && def.buildRequest) {
    const ok = await ensureLiveReady();
    if (!ok) return;
  }
  runner.onState({ state: 'running', text: `Running ${node.v.name || def.title}` });
  if (def.live) await runner.runFrom(id, mode);
  else await runner.runNode(node, mode);
  const failed = node.status === 'failed' || node.status === 'blocked';
  runner.onState({ state: failed ? 'failed' : 'done', text: failed ? 'Blocked' : 'Done' });
  updateStats();
  inspector.select(id);
}

async function ensureLiveReady() {
  if (!API.hasToken() && !(await hasServerToken())) {
    openTokenDialog();
    toast('Live mode needs an A2E token — simulation runs without one.', 'error');
    return false;
  }
  const health = await API.health();
  if (health || API.proxyAvailable) return true;
  openTokenDialog(true);
  return false;
}

async function hasServerToken() {
  const h = await API.health();
  return Boolean(h?.live);
}

function setRunState(state, text) {
  const el = $('#run-status');
  el.dataset.state = state;
  $('#run-status-text').textContent = text;
}

/* ── stats ─────────────────────────────────────────────────────────────── */

function updateStats() {
  $('#stat-nodes').textContent = graph.nodes.length;
  $('#stat-edges').textContent = graph.edges.length;
  const total = graph.nodes.length;
  let pass = 0;
  let assessed = 0;
  for (const n of graph.nodes) {
    const gates = inspector.gatesFor(n).filter((g) => !g.skipped);
    if (!gates.length) continue;
    assessed += gates.length;
    pass += gates.filter((g) => g.pass).length;
  }
  const el = $('#stat-gates');
  if (!assessed) {
    el.textContent = '—';
    el.parentElement.title = 'No gated nodes yet';
  } else {
    el.textContent = `${pass}/${assessed}`;
    el.parentElement.title = pass === assessed ? 'Every gate passes' : `${assessed - pass} gates failing`;
    el.style.color = pass === assessed ? 'var(--green)' : 'var(--rose)';
  }
  $('#stat-mode').textContent = mode === 'live' ? 'Live A2E' : 'Simulation';
  $('#stat-mode').classList.toggle('live', mode === 'live');
  $('#stage-hint')?.classList.toggle('hidden', total > 0);
  void total;
  updateVisibleCount();
}

/* ── persistence ───────────────────────────────────────────────────────── */

const scheduleSave = debounce(() => {
  const ok = graph.saveLocal();
  const el = $('#save-state');
  el.textContent = ok ? `Saved ${nowTime()}` : 'Could not save locally';
  el.classList.toggle('flash', ok);
  setTimeout(() => el.classList.remove('flash'), 900);
}, 500);

/* ── dialogs ───────────────────────────────────────────────────────────── */

const dlg = (id) => document.getElementById(id);

function openTokenDialog(proxyMissing = false) {
  const d = dlg('dlg-token');
  $('#token-input').value = API.token();
  $('#token-hint').textContent = proxyMissing
    ? 'The A2E proxy is not reachable. Start it with: node canvas/server.js — then reload.'
    : 'Leave empty to stay in simulation.';
  d.showModal();
}

$('#token-save')?.addEventListener('click', () => {
  API.setToken($('#token-input').value.trim());
  toast('Token saved in this browser');
});

function renderTemplates() {
  $('#template-grid').innerHTML = TEMPLATES.map(
    (t) => `<button class="template-card" data-tpl="${t.id}">
      <h3>${esc(t.name)}</h3>
      <p>${esc(t.blurb)}</p>
      <div class="template-tags">${t.tags.map((tag) => `<span class="pill muted">${esc(tag)}</span>`).join('')}</div>
    </button>`
  ).join('');
  $('#template-grid')
    .querySelectorAll('[data-tpl]')
    .forEach((b) =>
      b.addEventListener('click', () => {
        const tpl = TEMPLATES.find((t) => t.id === b.dataset.tpl);
        graph.load(templateDoc(tpl));
        graph.doc.meta.name = tpl.doc.meta.name;
        $('#project-name').value = tpl.doc.meta.name;
        dlg('dlg-templates').close();
        view.focusStart();
        toast(`Loaded “${tpl.name}”`);
      })
    );
}

function renderCatalog(q = '') {
  const needle = q.trim().toLowerCase();
  const rows = CATALOG.filter(([name, path]) => `${name} ${path}`.toLowerCase().includes(needle));
  $('#catalog-list').innerHTML = rows
    .map(
      ([name, path, type], i) => `<div class="catalog-row">
        <span class="lib-badge cat-${type ? nodeDef(type).cat : 'util'}">${type ? esc(nodeDef(type).badge) : 'API'}</span>
        <span class="name">${esc(name)}</span>
        <span class="path">${esc(path)}</span>
        <button class="mini-btn" data-cat="${i}" style="flex:0 0 auto">${type ? 'Insert' : 'Raw node'}</button>
      </div>`
    )
    .join('');
  $('#catalog-list')
    .querySelectorAll('[data-cat]')
    .forEach((b) =>
      b.addEventListener('click', () => {
        const [name, path, type] = rows[Number(b.dataset.cat)];
        const b2 = graph.bounds();
        if (type) addNode(type, b2.x + b2.w + 80, b2.y + 40);
        else
          addNode('raw', b2.x + b2.w + 80, b2.y + 40, {
            method: path.includes('generate') ? 'POST' : 'POST',
            path,
            body: JSON.stringify({ name }, null, 2),
          });
        dlg('dlg-catalog').close();
      })
    );
}

/* ── log + toast ───────────────────────────────────────────────────────── */

function log(level, msg) {
  logs.unshift({ t: nowTime(), level, msg });
  if (logs.length > 200) logs.pop();
  $('#log-count').textContent = logs.length;
  if (!dlg('dlg-log').open) return;
  renderLog();
}

function renderLog() {
  $('#log-list').innerHTML = logs
    .map(
      (l) => `<div class="log-row ${l.level}">
        <span class="t">${esc(l.t)}</span><span class="lvl">${esc(l.level)}</span><span class="msg">${esc(l.msg)}</span>
      </div>`
    )
    .join('') || '<p class="muted">No runs yet.</p>';
}

function toast(text, kind = '') {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = text;
  $('#toasts').append(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transform = 'translateY(4px)';
    el.style.transition = 'opacity .2s ease, transform .2s ease';
    setTimeout(() => el.remove(), 220);
  }, 2600);
}

/* ── chrome wiring ─────────────────────────────────────────────────────── */

$('#project-name').addEventListener('change', (e) => {
  graph.setMeta({ name: e.target.value || 'Untitled workflow' }, { history: true });
  scheduleSave();
});

$('#mode-live').addEventListener('change', async (e) => {
  if (e.target.checked) {
    const ok = await ensureLiveReady();
    if (!ok) {
      e.target.checked = false;
      mode = 'sim';
    } else {
      mode = 'live';
      toast('Live mode — runs will call A2E through the local proxy');
    }
  } else {
    mode = 'sim';
  }
  graph.setMeta({ mode });
  updateStats();
});

$('#btn-run').addEventListener('click', runAll);
$('#btn-fit').addEventListener('click', () => {
  view.fit();
  toastAfterFit();
});
$('#btn-recover').addEventListener('click', () => {
  view.fit();
  toastAfterFit();
});
$('#btn-recover-2').addEventListener('click', () => {
  view.fit();
  toastAfterFit();
});
// pressing F frames the graph, the way every editor does
window.addEventListener('keydown', (e) => {
  if (e.key.toLowerCase() === 'f' && !e.metaKey && !e.ctrlKey && !/INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) {
    if (e.target.isContentEditable) return;
    view.fit();
    toastAfterFit();
  }
});

function toastAfterFit() {
  const visible = view.visibleNodes();
  if (!visible && graph.nodes.length) toast('Still nothing in view — press ⌘K to add a node', 'error');
  else if (visible) toast(`${visible} node${visible > 1 ? 's' : ''} in view`);
}
$('#btn-zoom-in').addEventListener('click', () => view.zoomBy(1.15));
$('#btn-zoom-out').addEventListener('click', () => view.zoomBy(0.87));
$('#zoom-level').addEventListener('click', () => {
  view.setZoom(1);
  updateZoomLabel(1);
});
$('#btn-snap').addEventListener('click', (e) => {
  view.snap = !view.snap;
  e.currentTarget.setAttribute('aria-pressed', String(view.snap));
});
$('#btn-undo').addEventListener('click', () => {
  if (!graph.undo()) toast('Nothing to undo');
  view.render();
  inspector.render();
});
$('#btn-redo').addEventListener('click', () => {
  if (!graph.redo()) toast('Nothing to redo');
  view.render();
  inspector.render();
});
$('#viewport').addEventListener('zoom', (e) => {
  updateZoomLabel(e.detail);
  updateVisibleCount();
});

function updateVisibleCount() {
  const total = graph.nodes.length;
  const visible = view.visibleNodes();
  const v = $('#count-visible');
  const t = $('#count-total');
  if (v) v.textContent = visible;
  if (t) t.textContent = total;
  $('#node-count')?.classList.toggle('empty', total > 0 && visible === 0);
  const banner = $('#lost-banner');
  if (banner) banner.hidden = !(total > 0 && visible === 0);
}

function updateZoomLabel(z) {
  $('#zoom-level').textContent = `${Math.round(z * 100)}%`;
}

$('#btn-templates').addEventListener('click', () => {
  renderTemplates();
  dlg('dlg-templates').showModal();
});
$('#btn-catalog').addEventListener('click', () => {
  renderCatalog();
  dlg('dlg-catalog').showModal();
});
$('#btn-run-log').addEventListener('click', () => {
  renderLog();
  dlg('dlg-log').showModal();
});
$('#btn-clear-log').addEventListener('click', (e) => {
  e.preventDefault();
  logs.length = 0;
  $('#log-count').textContent = '0';
  renderLog();
});
$('#btn-shortcuts').addEventListener('click', () => dlg('dlg-shortcuts').showModal());
$('#catalog-search').addEventListener(
  'input',
  debounce((e) => renderCatalog(e.target.value), 120)
);
$('#node-search').addEventListener('input', debounce((e) => renderLibrary(e.target.value), 100));

$('#btn-export').addEventListener('click', () => {
  const name = (graph.doc.meta.name || 'workflow').replace(/[^\w\- ]+/g, '').trim() || 'workflow';
  download(`${name}.a2ecanvas.json`, JSON.stringify(graph.toJSON(), null, 2));
  toast('Workflow exported');
});

$('#btn-plan').addEventListener('click', () => {
  const plan = buildPlan(graph);
  const curl = planToCurl(graph);
  const md = planToMarkdown(graph);
  const bundle = `# a2e canvas — API plan\n\n## Run plan (JSON)\n\n\`\`\`json\n${JSON.stringify(
    plan,
    null,
    2
  )}\n\`\`\`\n\n## run.sh\n\n\`\`\`bash\n${curl}\n\`\`\`\n\n${md}\n`;
  download(`${(graph.doc.meta.name || 'plan').replace(/[^\w\- ]+/g, '')}-plan.md`, bundle, 'text/markdown');
  toast('Exported plan, curl chain and brief as one .md');
});

$('#btn-import').addEventListener('click', () => {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.json,application/json';
  input.onchange = async () => {
    const file = input.files?.[0];
    if (!file) return;
    const text = await file.text();
    let doc;
    try {
      doc = JSON.parse(text);
    } catch {
      // accept a plan export too
      const m = text.match(/## Run plan \(JSON\)\s*```json\s*([\s\S]*?)```/);
      if (m) {
        try {
          const plan = JSON.parse(m[1]);
          doc = {
            meta: { name: plan.workflow },
            nodes: plan.steps.map((s, i) => ({
              id: `n_${i}`,
              type: s.type,
              x: 80 + (i % 3) * 360,
              y: 80 + Math.floor(i / 3) * 300,
              v: {},
            })),
            edges: [],
          };
          toast('Imported plan skeleton — wires were not in the file');
        } catch {
          toast('That file is not a workflow or a plan export', 'error');
          return;
        }
      } else {
        toast('That file is not valid JSON', 'error');
        return;
      }
    }
    try {
      graph.load(doc);
      $('#project-name').value = graph.doc.meta.name;
      view.focusStart();
      toast(`Imported ${graph.nodes.length} nodes`);
    } catch (err) {
      toast(err.message, 'error');
    }
  };
  input.click();
});

$('#btn-collapse-left').addEventListener('click', () => $('.workspace').classList.toggle('left-collapsed'));
$('#btn-collapse-right').addEventListener('click', () => $('.workspace').classList.toggle('right-collapsed'));

/* ── shortcuts + palette ───────────────────────────────────────────────── */

window.addEventListener('keydown', (e) => {
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable;
  const mod = e.metaKey || e.ctrlKey;

  if (mod && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    openPalette();
    return;
  }
  if (mod && e.key === 'Enter') {
    e.preventDefault();
    runAll();
    return;
  }
  if (mod && e.key.toLowerCase() === 's') {
    e.preventDefault();
    $('#btn-export').click();
    return;
  }
  if (typing) return;

  if (e.key === 'Delete' || e.key === 'Backspace') {
    if (graph.selectedEdge) {
      graph.removeEdge(graph.selectedEdge);
      return;
    }
    if (graph.selection.size) {
      graph.removeNodes([...graph.selection]);
      inspector.render();
    }
    return;
  }
  if (mod && e.key.toLowerCase() === 'd') {
    e.preventDefault();
    graph.duplicateNodes([...graph.selection]);
    return;
  }
  if (mod && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    if (e.shiftKey) graph.redo();
    else graph.undo();
    view.render();
    inspector.render();
    return;
  }
  if (e.key === 'Escape') {
    graph.selectedEdge = null;
    graph.selection.clear();
    view.render();
    inspector.render();
    closePalette();
    return;
  }
  if (e.key === '?') {
    dlg('dlg-shortcuts').showModal();
  }
});

/* palette */

let paletteIndex = 0;
let paletteRows = [];

function openPalette() {
  const el = $('#palette');
  el.hidden = false;
  const input = $('#palette-input');
  input.value = '';
  input.focus();
  renderPalette('');
}

function closePalette() {
  $('#palette').hidden = true;
}

function renderPalette(q) {
  paletteRows = searchNodes(q).slice(0, 40);
  paletteIndex = 0;
  $('#palette-list').innerHTML = paletteRows
    .map(
      (n, i) => `<div class="palette-item ${i === 0 ? 'active' : ''}" data-i="${i}">
        <span class="lib-badge cat-${n.cat}">${esc(n.badge)}</span>
        <span><b style="font-size:12.5px;font-weight:550">${esc(n.title)}</b>
          <span style="display:block;font-size:10.5px;color:var(--ink-3)">${esc(n.short)}</span></span>
        <span class="io">${(n.inputs || []).length}→${(n.outputs || []).length}</span>
      </div>`
    )
    .join('');
  $$('#palette-list .palette-item').forEach((el) =>
    el.addEventListener('click', () => {
      const n = paletteRows[Number(el.dataset.i)];
      if (n) {
        const b = graph.bounds();
        addNode(n.type, b.x + b.w + 80, b.y + 60);
        closePalette();
      }
    })
  );
}

$('#palette-input').addEventListener('input', (e) => renderPalette(e.target.value));
$('#palette').addEventListener('pointerdown', (e) => {
  if (e.target.id === 'palette') closePalette();
});
$('#palette-input').addEventListener('keydown', (e) => {
  const items = $$('#palette-list .palette-item');
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    paletteIndex = Math.max(0, Math.min(items.length - 1, paletteIndex + (e.key === 'ArrowDown' ? 1 : -1)));
    items.forEach((el, i) => el.classList.toggle('active', i === paletteIndex));
    items[paletteIndex]?.scrollIntoView({ block: 'nearest' });
  }
  if (e.key === 'Enter') {
    e.preventDefault();
    const n = paletteRows[paletteIndex];
    if (n) {
      const b = graph.bounds();
      addNode(n.type, b.x + b.w + 80, b.y + 60);
      closePalette();
    }
  }
  if (e.key === 'Escape') closePalette();
});

/* ── start ─────────────────────────────────────────────────────────────── */

async function boot() {
  renderLibrary();
  updateZoomLabel(1);

  const saved = Graph.loadLocal();
  if (saved && saved.nodes?.length) {
    graph.load(saved, { silent: true });
    $('#project-name').value = graph.doc.meta.name;
    view.render();
    view.fit();
    toast('Restored your last graph');
  } else {
    graph.load(templateDoc(TEMPLATES[0]), { silent: true });
    $('#project-name').value = graph.doc.meta.name;
    view.render();
    view.focusStart();
  }
  updateStats();

  const health = await API.health();
  if (!health) {
    // static hosting: live mode simply cannot work, say so once
    API.proxyAvailable = false;
  }
}

boot();
