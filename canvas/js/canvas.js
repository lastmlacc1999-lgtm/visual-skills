/**
 * canvas.js — the node graph surface: drag, wire, pan, zoom, marquee.
 * DOM nodes positioned absolutely inside a scaled world div; the SVG wire
 * layer shares that coordinate space, so no manual transform math on wires.
 */

import { esc, clamp, truncate } from './lib.js';
import { nodeDef } from './registry.js';
import { portsCompatible } from './graph.js';

const NODE_W = 268;
const HEAD_H = 44;
const PORT_GAP = 18;
const WORLD_W = 3600;
const WORLD_H = 2400;

export class CanvasView {
  constructor({ graph, root, nodesLayer, wires, viewport, world, marquee, onSelect, onOpen }) {
    this.graph = graph;
    this.nodesLayer = nodesLayer;
    this.wires = wires;
    this.viewport = viewport;
    this.world = world;
    this.marqueeEl = marquee;
    this.onSelect = onSelect || (() => {});
    this.onOpen = onOpen || (() => {});

    this.els = new Map();
    this.cam = { x: 0, y: 0, z: 1 };
    this.zoom = 1;
    this.panning = false;
    this.snap = true;
    this.drag = null;
    this.connect = null;
    this.spacePan = false;

    this.bind();
    this.render();
    this.applyCamera();
  }

  /* ── rendering ──────────────────────────────────────────────────────── */

  render() {
    // remove elements for deleted nodes
    const live = new Set(this.graph.nodes.map((n) => n.id));
    for (const [id, el] of this.els) {
      if (!live.has(id)) {
        el.remove();
        this.els.delete(id);
      }
    }
    for (const node of this.graph.nodes) {
      const el = this.els.get(node.id);
      if (el) this.updateNode(node, el);
      else this.createNode(node);
    }
    this.drawWires();
    this.updateHint();
  }

  createNode(node) {
    const def = nodeDef(node.type);
    if (!def) return;
    const el = document.createElement('div');
    el.className = 'node';
    el.dataset.id = node.id;
    el.style.left = `${node.x}px`;
    el.style.top = `${node.y}px`;
    el.dataset.type = node.type;
    el.innerHTML = `
      <div class="node-head">
        <div class="node-icon cat-${def.cat}">${esc(def.badge)}</div>
        <div class="node-titles">
          <span class="node-title">${esc(node.v.name || def.title)}</span>
          <span class="node-sub">${esc(def.short)}</span>
        </div>
        <button class="node-menu" data-menu="1" title="Node menu" aria-label="Node menu">⋯</button>
      </div>
      <div class="node-body"></div>
      <div class="ports">
        <div class="port-group in"></div>
        <div class="port-group out"></div>
      </div>`;

    this.nodesLayer.append(el);
    this.els.set(node.id, el);

    const inGroup = el.querySelector('.port-group.in');
    const outGroup = el.querySelector('.port-group.out');
    def.inputs?.forEach((port, i) => {
      const p = document.createElement('div');
      p.className = 'port';
      p.dataset.type = port.type;
      p.dataset.port = port.id;
      p.dataset.dir = 'in';
      p.style.marginTop = i === 0 ? '0' : '';
      p.innerHTML = `<span class="port-label">${esc(port.label)}</span>`;
      p.title = `${port.label} · ${port.type}${port.optional ? ' (optional)' : ''}`;
      inGroup.append(p);
    });
    def.outputs?.forEach((port) => {
      const p = document.createElement('div');
      p.className = 'port';
      p.dataset.type = port.type;
      p.dataset.port = port.id;
      p.dataset.dir = 'out';
      p.innerHTML = `<span class="port-label">${esc(port.label)}</span>`;
      p.title = `${port.label} · ${port.type}`;
      outGroup.append(p);
    });

    el.addEventListener('pointerdown', (e) => this.onNodePointerDown(e, node));
    el.addEventListener('dblclick', (e) => {
      if (e.target.closest('.port, .node-menu, .mini-btn')) return;
      this.onOpen(node.id);
    });
    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      this.openNodeMenu(node, e.clientX, e.clientY);
    });

    this.updateNode(node, el);
  }

  updateNode(node, el) {
    const def = nodeDef(node.type);
    el.dataset.status = node.status || 'idle';
    el.classList.toggle('selected', this.graph.selection.has(node.id));
    const orphan = !def.inputs?.length && this.graph.incomingCount(node.id) === 0 && def.cat !== 'craft';
    el.classList.toggle('orphan', false);
    el.querySelector('.node-title').textContent = node.v.name || def.title;

    const body = el.querySelector('.node-body');
    const parts = [];

    if (node.status === 'running') parts.push('<div class="node-progress"><i></i></div>');

    // preview of the last result
    const r = node.result;
    if (r?.url && r.kind !== 'json') {
      if (r.kind === 'audio') {
        parts.push(`<div class="node-preview"><div class="slate-label">AUDIO · ${esc(r.meta?.[0] || '')}</div><span class="frame-badge">${esc(r.meta?.[2] || '')}</span></div>`);
      } else if (r.kind === 'video') {
        parts.push(
          `<div class="node-preview"><img src="${esc(r.url)}" alt="" loading="lazy"/><span class="frame-badge">${
            r.sim ? 'SIM' : 'A2E'
          } · ${esc(String(r.meta?.find((m) => /s$/.test(m)) || ''))}</span></div>`
        );
      } else {
        parts.push(
          `<div class="node-preview"><img src="${esc(r.url)}" alt="" loading="lazy"/><span class="frame-badge">${
            r.sim ? 'SIM' : 'A2E'
          }</span></div>`
        );
      }
    }

    const summary = def.summary ? safe(() => def.summary({ v: node.v, inp: this.graph.inputsFor(node.id) }), '') : '';
    if (summary) parts.push(`<div class="node-summary">${esc(summary)}</div>`);

    const preview = def.preview ? safe(() => def.preview({ v: node.v, inp: this.graph.inputsFor(node.id) }), '') : '';
    if (preview) parts.push(preview);

    // compiled prompt peek
    if (def.buildRequest && node.v.prompt === '' && this.graph.inputsFor(node.id).prompt) {
      parts.push(`<div class="pill muted">prompt wired</div>`);
    }

    // gate strip: only on craft + prompt-bearing nodes, so the card stays calm
    const gates = this.gatesFor ? safe(() => this.gatesFor(node) || [], []) : [];
    const live = gates.filter((x) => !x.skipped);
    if (live.length) {
      const failing = live.filter((x) => !x.pass);
      const rows = (failing.length ? failing : live.slice(0, 2))
        .map(
          (x) =>
            `<div class="gate-row ${x.pass ? 'pass' : 'fail'}"><span class="g-ico">${
              x.pass ? '✓' : '✕'
            }</span><span>${esc(truncate(x.label, 52))}</span></div>`
        )
        .join('');
      parts.push(
        `<div class="gate-strip">${rows}${
          failing.length ? '' : `<div class="gate-row pass"><span class="g-ico">✓</span><span>All ${live.length} gates pass</span></div>`
        }</div>`
      );
    }

    const meta = [];
    if (node.status === 'failed') meta.push(`<span class="pill bad" title="${esc(node.error || '')}">failed</span>`);
    if (node.status === 'blocked') meta.push(`<span class="pill warn" title="${esc(node.error || '')}">gated</span>`);
    if (node.sim || r?.sim) meta.push(`<span class="pill muted">simulated</span>`);
    if (node.status === 'stale') meta.push(`<span class="pill warn">stale</span>`);
    if (meta.length) parts.push(`<div class="node-meta">${meta.join('')}</div>`);

    const canRun = def.live || def.simulate;
    parts.push(`<div class="node-actions">
      ${
        canRun
          ? `<button class="mini-btn run" data-act="run">▶ Run</button>`
          : `<button class="mini-btn" data-act="compile">⚙ Compile</button>`
      }
      <button class="mini-btn" data-act="inspect">Edit</button>
      <button class="mini-btn ghost-icon" data-act="menu" title="Menu">⋯</button>
    </div>`);

    body.innerHTML = parts.join('');

    body.querySelector('[data-act="run"]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.emitRun(node.id);
    });
    body.querySelector('[data-act="compile"]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.emitRun(node.id);
    });
    body.querySelector('[data-act="inspect"]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.onSelect(node.id);
    });
    body.querySelector('[data-act="menu"]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      const rect = el.getBoundingClientRect();
      this.openNodeMenu(node, rect.right - 180, rect.top + 40);
    });

    this.layoutPorts(node, el);
    this.drawWires();
  }

  layoutPorts(node, el) {
    const def = nodeDef(node.type);
    const body = el.querySelector('.node-body');
    const h = body ? body.offsetHeight : 60;
    const inG = el.querySelector('.port-group.in');
    const outG = el.querySelector('.port-group.out');
    const inCount = def.inputs?.length || 0;
    const outCount = def.outputs?.length || 0;
    const inH = inCount ? (inCount - 1) * PORT_GAP + 13 : 0;
    const outH = outCount ? (outCount - 1) * PORT_GAP + 13 : 0;
    const top = Math.max(HEAD_H + 10, HEAD_H + Math.round(h / 2) - 14);
    if (inG) inG.style.top = `${top}px`;
    if (outG) outG.style.top = `${top + (outCount - 1) * PORT_GAP - (inCount - 1) * PORT_GAP}px`;
    el.dataset.height = String(HEAD_H + h);
  }

  /* ── camera ─────────────────────────────────────────────────────────── */

  /**
   * The view is a camera, not a scroll container: world → screen is
   * (wx - cam.x) * z. One transform does the work, so zoom and pan can
   * never disagree about where a node is.
   */
  applyCamera() {
    const { x, y, z } = this.cam;
    this.zoom = z;
    this.world.style.transform = `translate(${-x * z}px, ${-y * z}px) scale(${z})`;
    this.viewport.dispatchEvent(new CustomEvent('zoom', { detail: z }));
  }

  screenToWorld(clientX, clientY) {
    const r = this.viewport.getBoundingClientRect();
    const { x, y, z } = this.cam;
    return { x: (clientX - r.left) / z + x, y: (clientY - r.top) / z + y };
  }

  viewCenterWorld() {
    const r = this.viewport.getBoundingClientRect();
    return this.screenToWorld(r.left + r.width / 2, r.top + r.height / 2);
  }

  /** Zoom keeping the world point under (clientX, clientY) fixed. */
  zoomAt(z2, clientX, clientY) {
    const r = this.viewport.getBoundingClientRect();
    const sx = clientX - r.left;
    const sy = clientY - r.top;
    const before = this.screenToWorld(clientX, clientY);
    this.cam.z = clamp(z2, 0.2, 2);
    this.cam.x = before.x - sx / this.cam.z;
    this.cam.y = before.y - sy / this.cam.z;
    this.applyCamera();
  }

  zoomBy(f) {
    const r = this.viewport.getBoundingClientRect();
    this.zoomAt(this.cam.z * f, r.left + r.width / 2, r.top + r.height / 2);
  }

  /** Bring a rectangle of world space into view, centred, at a legible zoom. */
  frameRect(rect, { maxZoom = 1, pad = 72, minZoom = 0.2 } = {}) {
    const r = this.viewport.getBoundingClientRect();
    const vw = r.width || 960;
    const vh = r.height || 640;
    const w = Math.max(rect.w, 260);
    const h = Math.max(rect.h, 160);
    const z = clamp(Math.min((vw - pad * 2) / w, (vh - pad * 2) / h, maxZoom), minZoom, 2);
    this.cam.z = z;
    this.cam.x = rect.x + w / 2 - vw / 2 / z;
    this.cam.y = rect.y + h / 2 - vh / 2 / z;
    this.applyCamera();
  }

  /**
   * Open on something readable: frame the first nodes of the chain at a legible
   * zoom rather than shrinking the whole graph to fit. Panning right is a much
   * better first impression than a field of tiny cards.
   */
  focusStart(zoom = 0.9) {
    if (!this.graph.nodes.length) return this.fit();
    const ordered = this.graph.topoOrder();
    const first = ordered[0];
    const xs = this.graph.nodes.map((n) => n.x);
    const minX = Math.min(...xs);
    // everything within a screen-ish band of the chain start
    const band = ordered.filter((n) => n.x <= minX + 900 * zoom);
    const ys = band.map((n) => n.y);
    const maxY = Math.max(...band.map((n) => n.y + (Number(this.els.get(n.id)?.dataset.height) || 220)));
    const w = Math.max(...band.map((n) => n.x + NODE_W)) - minX;
    const h = maxY - Math.min(...ys);
    const r = this.viewport.getBoundingClientRect();
    this.cam.z = clamp(zoom, 0.2, 2);
    this.cam.x = minX - 48 / this.cam.z + Math.max(0, 0);
    // centre the band horizontally if it is narrower than the viewport
    const bandW = w * this.cam.z;
    if (bandW < r.width - 120) this.cam.x = minX - (r.width / this.cam.z - w) / 2;
    this.cam.y = Math.min(...ys) - 60 / this.cam.z;
    this.applyCamera();
    void first;
    void h;
  }

  fit() {
    if (!this.graph.nodes.length) {
      this.cam = { x: 0, y: 0, z: 1 };
      this.applyCamera();
      return;
    }
    this.frameRect(this.graph.bounds(), { maxZoom: 1 });
  }

  /** After any pan/zoom/drag, is anything actually on screen? */
  visibleNodes() {
    const r = this.viewport.getBoundingClientRect();
    const { x, y, z } = this.cam;
    let count = 0;
    for (const n of this.graph.nodes) {
      const sx = (n.x - x) * z;
      const sy = (n.y - y) * z;
      const el = this.els.get(n.id);
      const h = Number(el?.dataset.height || 200);
      if (sx + NODE_W * z > 0 && sx < r.width && sy + h * z > 0 && sy < r.height) count++;
    }
    return count;
  }

  setZoom(z) {
    const r = this.viewport.getBoundingClientRect();
    this.zoomAt(z, r.left + r.width / 2, r.top + r.height / 2);
  }

  /** Frame one node with breathing room, at a zoom you can actually read. */
  centerOn(nodeId) {
    const n = this.graph.node(nodeId);
    if (!n) return;
    const el = this.els.get(nodeId);
    const h = Number(el?.dataset.height || 220);
    const pad = 60;
    this.frameRect(
      { x: n.x - pad, y: n.y - pad, w: NODE_W + pad * 2, h: h + pad * 2 },
      { maxZoom: 1, pad: 40 }
    );
  }

  /* ── wires ──────────────────────────────────────────────────────────── */

  portPos(nodeId, portId, dir) {
    const node = this.graph.node(nodeId);
    const el = this.els.get(nodeId);
    if (!node || !el) return null;
    const def = nodeDef(node.type);
    const list = dir === 'out' ? def.outputs || [] : def.inputs || [];
    const idx = list.findIndex((p) => p.id === portId);
    if (idx < 0) return null;
    const body = el.querySelector('.node-body');
    const h = body ? body.offsetHeight : 60;
    const inCount = def.inputs?.length || 0;
    const outCount = def.outputs?.length || 0;
    const top =
      Math.max(HEAD_H + 10, HEAD_H + Math.round(h / 2) - 14) +
      (dir === 'out' ? idx * PORT_GAP + (outCount - 1) * PORT_GAP - (inCount - 1) * PORT_GAP : idx * PORT_GAP) +
      6.5;
    const x = dir === 'out' ? node.x + NODE_W : node.x;
    return { x, y: node.y + top };
  }

  bezier(a, b) {
    const dx = Math.max(40, Math.abs(b.x - a.x) * 0.5);
    return `M ${a.x} ${a.y} C ${a.x + dx} ${a.y}, ${b.x - dx} ${b.y}, ${b.x} ${b.y}`;
  }

  drawWires(temp) {
    const typeOf = (nodeId, portId, dir) => {
      const n = this.graph.node(nodeId);
      if (!n) return 'json';
      const d = nodeDef(n.type);
      return (dir === 'out' ? d.outputs : d.inputs)?.find((p) => p.id === portId)?.type || 'json';
    };

    let html = '';
    for (const e of this.graph.edges) {
      const a = this.portPos(e.from.node, e.from.port, 'out');
      const b = this.portPos(e.to.node, e.to.port, 'in');
      if (!a || !b) continue;
      const t = typeOf(e.from.node, e.from.port, 'out');
      const sel = this.graph.selectedEdge === e.id ? ' selected' : '';
      html += `<path class="wire ty-${t}${sel}" data-edge="${e.id}" d="${this.bezier(a, b)}"></path>`;
      html += `<circle class="wire-dot" cx="${a.x}" cy="${a.y}" r="2.5"></circle>`;
    }
    if (temp) html += `<path class="wire hot" d="${this.bezier(temp.a, temp.b)}"></path>`;
    this.wires.innerHTML = `<defs></defs>${html}`;

    this.wires.querySelectorAll('path[data-edge]').forEach((p) => {
      p.addEventListener('pointerdown', (e) => {
        e.stopPropagation();
        this.graph.selectedEdge = p.dataset.edge;
        this.drawWires();
      });
      p.addEventListener('dblclick', (e) => {
        e.stopPropagation();
        this.graph.removeEdge(p.dataset.edge);
      });
    });
  }

  /* ── interaction ────────────────────────────────────────────────────── */

  bind() {
    this.viewport.addEventListener('pointerdown', (e) => this.onViewportDown(e));
    window.addEventListener('pointermove', (e) => this.onPointerMove(e));
    window.addEventListener('pointerup', (e) => this.onPointerUp(e));
    this.viewport.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    this.viewport.addEventListener('contextmenu', (e) => e.preventDefault());

    window.addEventListener('keydown', (e) => {
      if (e.code === 'Space' && !isTyping(e.target)) {
        e.preventDefault();
        this.spacePan = true;
        this.viewport.classList.add('panning');
      }
    });
    window.addEventListener('keyup', (e) => {
      if (e.code === 'Space') {
        this.spacePan = false;
        if (!this.panning) this.viewport.classList.remove('panning');
      }
    });
    // drop from library
    this.viewport.addEventListener('dragover', (e) => {
      if (e.dataTransfer?.types.includes('application/x-a2e-node')) e.preventDefault();
    });
    this.viewport.addEventListener('drop', (e) => {
      const type = e.dataTransfer?.getData('application/x-a2e-node');
      if (!type) return;
      e.preventDefault();
      const p = this.screenToWorld(e.clientX, e.clientY);
      this.emitAdd(type, p.x - NODE_W / 2, p.y - 24);
    });

    // Pan with the wheel; zoom with ctrl/cmd/alt + wheel at the cursor.
    this.viewport.addEventListener('wheel', (e) => {
      const raw = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      if (e.ctrlKey || e.metaKey || e.altKey) {
        e.preventDefault();
        this.zoomAt(this.cam.z * (raw < 0 ? 1.1 : 0.9), e.clientX, e.clientY);
        return;
      }
      e.preventDefault();
      const k = (e.shiftKey ? 1 : 1) / this.cam.z;
      this.cam.x += (e.shiftKey ? raw : 0) * k;
      this.cam.y += (e.shiftKey ? 0 : raw) * k;
      this.applyCamera();
    }, { passive: false });

    this.viewport.addEventListener('pointermove', (e) => {
      const hint = this.viewport.querySelector('.cursor-hint');
      if (this.drag || this.connect) return;
      this.cursorWorld = this.screenToWorld(e.clientX, e.clientY);
      if (hint) this.drawCursorHint();
    });
  }

  emitAdd(type, x, y) {
    this.onAdd?.(type, x, y);
  }

  onViewportDown(e) {
    if (e.target.closest('.node')) return;
    const isPan = e.button === 1 || e.button === 2 || this.spacePan || e.target === this.wires;
    this.graph.selectedEdge = null;
    this.drawWires();

    if (isPan) {
      this.panning = true;
      this.panStart = { x: e.clientX, y: e.clientY, camX: this.cam.x, camY: this.cam.y };
      this.viewport.classList.add('panning');
      return;
    }
    if (e.button !== 0) return;

    // marquee
    const world = this.screenToWorld(e.clientX, e.clientY);
    this.marquee = { x0: world.x, y0: world.y, additive: e.shiftKey };
    if (!e.shiftKey) {
      this.graph.selection.clear();
      this.emitSelection();
    }
    this.marqueeEl.hidden = false;
    this.positionMarquee(e);
  }

  onNodePointerDown(e, node) {
    if (e.button === 2) return;
    const portEl = e.target.closest('.port');
    if (portEl) {
      e.stopPropagation();
      e.preventDefault();
      const dir = portEl.dataset.dir;
      const port = portEl.dataset.port;
      if (dir === 'out') {
        this.connect = { from: { node: node.id, port }, a: this.portPos(node.id, port, 'out') };
        document.body.classList.add('connecting');
        this.markCompatible(portEl.dataset.type, 'in');
      } else {
        // grab the wire already feeding this input and re-route it
        const existing = this.graph.edges.find((x) => x.to.node === node.id && x.to.port === port);
        if (existing) {
          this.graph.removeEdge(existing.id);
          this.connect = { from: { ...existing.from }, a: this.portPos(existing.from.node, existing.from.port, 'out') };
          document.body.classList.add('connecting');
        }
      }
      return;
    }
    if (e.target.closest('.node-menu') || e.target.closest('button')) return;

    e.stopPropagation();
    if (!this.graph.selection.has(node.id)) {
      if (!e.shiftKey) this.graph.selection.clear();
      this.graph.selection.add(node.id);
      this.emitSelection();
      this.render();
    } else if (e.shiftKey) {
      this.graph.selection.delete(node.id);
      this.emitSelection();
      this.render();
      return;
    }

    const start = this.screenToWorld(e.clientX, e.clientY);
    const startX = start.x;
    const startY = start.y;
    this.drag = {
      startX,
      startY,
      moved: false,
      nodes: [...this.graph.selection]
        .map((id) => this.graph.node(id))
        .filter(Boolean)
        .map((n) => ({ id: n.id, x: n.x, y: n.y })),
    };
    this.dragPushed = false;
  }

  onPointerMove(e) {
    if (this.panning && this.panStart) {
      this.cam.x = this.panStart.camX - (e.clientX - this.panStart.x) / this.cam.z;
      this.cam.y = this.panStart.camY - (e.clientY - this.panStart.y) / this.cam.z;
      this.applyCamera();
      return;
    }

    if (this.marquee) {
      this.positionMarquee(e);
      const r = this.normalizedMarquee(e);
      this.graph.selection.clear();
      for (const n of this.graph.nodes) {
        const el = this.els.get(n.id);
        const w = NODE_W;
        const h = Number(el?.dataset.height || 160);
        if (n.x + w > r.x1 && n.x < r.x2 && n.y + h > r.y1 && n.y < r.y2) this.graph.selection.add(n.id);
      }
      for (const [id, el] of this.els) el.classList.toggle('selected', this.graph.selection.has(id));
      this.emitSelection();
      return;
    }

    if (this.connect) {
      this.drawWires({ a: this.connect.a, b: this.screenToWorld(e.clientX, e.clientY) });
      return;
    }

    if (this.drag) {
      const p = this.screenToWorld(e.clientX, e.clientY);
      const x = p.x;
      const y = p.y;
      const dx = x - this.drag.startX;
      const dy = y - this.drag.startY;
      if (!this.drag.moved && Math.abs(dx) + Math.abs(dy) > 3) {
        this.drag.moved = true;
        this.graph.pushHistory();
      }
      if (!this.drag.moved) return;
      for (const start of this.drag.nodes) {
        let nx = start.x + dx;
        let ny = start.y + dy;
        if (this.snap) {
          nx = Math.round(nx / 12) * 12;
          ny = Math.round(ny / 12) * 12;
        }
        nx = clamp(nx, 0, WORLD_W - NODE_W);
        ny = clamp(ny, 0, WORLD_H - 120);
        this.graph.moveNode(start.id, nx, ny);
        const el = this.els.get(start.id);
        if (el) {
          el.style.left = `${Math.round(nx)}px`;
          el.style.top = `${Math.round(ny)}px`;
        }
      }
      this.drawWires();
    }
  }

  normalizedMarquee(e) {
    const p = this.screenToWorld(e.clientX, e.clientY);
    return {
      x1: Math.min(this.marquee.x0, p.x),
      y1: Math.min(this.marquee.y0, p.y),
      x2: Math.max(this.marquee.x0, p.x),
      y2: Math.max(this.marquee.y0, p.y),
    };
  }

  /** The marquee lives in world space, so it scales with the camera. */
  positionMarquee(e) {
    const r = this.normalizedMarquee(e);
    Object.assign(this.marqueeEl.style, {
      left: `${r.x1}px`,
      top: `${r.y1}px`,
      width: `${r.x2 - r.x1}px`,
      height: `${r.y2 - r.y1}px`,
    });
  }

  onPointerUp(e) {
    if (this.panning) {
      this.panning = false;
      this.panStart = null;
      this.viewport.classList.remove('panning');
    }
    if (this.marquee) {
      this.marquee = null;
      this.marqueeEl.hidden = true;
    }
    if (this.connect) {
      const target = document.elementFromPoint(e.clientX, e.clientY)?.closest('.port');
      if (target && target.dataset.dir === 'in') {
        const nodeEl = target.closest('.node');
        this.graph.connect(this.connect.from.node, this.connect.from.port, nodeEl.dataset.id, target.dataset.port);
      }
      this.connect = null;
      document.body.classList.remove('connecting');
      this.clearCompatible();
      this.render();
    }
    if (this.drag) {
      const moved = this.drag.moved;
      this.drag = null;
      if (moved) this.graph.emit('moved');
    }
  }

  markCompatible(type, dir) {
    this.clearCompatible();
    for (const el of this.els.values()) {
      el.querySelectorAll(`.port[data-dir="${dir}"]`).forEach((p) => {
        if (portsCompatible(type, p.dataset.type)) p.classList.add('compatible');
        else p.classList.add('incompatible');
      });
    }
  }

  clearCompatible() {
    this.nodesLayer.querySelectorAll('.port.compatible, .port.incompatible').forEach((p) => {
      p.classList.remove('compatible', 'incompatible');
    });
  }

  emitSelection() {
    this.onSelect(this.graph.selection.size === 1 ? [...this.graph.selection][0] : null);
  }

  emitRun(id) {
    this.onRun?.(id);
  }

  drawCursorHint() {
    const hint = this.viewport.querySelector('.cursor-hint');
    const p = this.cursorWorld;
    if (!hint || !p) return;
    hint.textContent = `${Math.round(p.x)} , ${Math.round(p.y)}`;
  }

  updateHint() {
    const hint = document.getElementById('stage-hint');
    if (hint) hint.classList.toggle('hidden', this.graph.nodes.length > 0);
  }

  /* ── node menu ──────────────────────────────────────────────────────── */

  openNodeMenu(node, x, y) {
    document.querySelector('.ctx-menu')?.remove();
    const def = nodeDef(node.type);
    const menu = document.createElement('div');
    menu.className = 'ctx-menu';
    menu.style.left = `${x}px`;
    menu.style.top = `${y}px`;
    const items = [
      ['Run this node', () => this.onRun?.(node.id)],
      ['Inspect', () => this.onSelect(node.id)],
      ['Duplicate', () => this.graph.duplicateNodes([node.id])],
      ['Copy values', () => navigator.clipboard?.writeText(JSON.stringify(node.v, null, 2))],
      ['Delete', () => this.graph.removeNodes([node.id])],
    ];
    menu.innerHTML = items
      .map(([label], i) => `<button data-i="${i}">${label}</button>`)
      .join('');
    menu.addEventListener('pointerdown', (e) => e.stopPropagation());
    menu.addEventListener('click', (e) => {
      const i = e.target.closest('button')?.dataset.i;
      if (i !== undefined) items[Number(i)][1]();
      menu.remove();
      this.render();
    });
    document.body.append(menu);
    setTimeout(() => {
      const close = (ev) => {
        if (!menu.contains(ev.target)) {
          menu.remove();
          window.removeEventListener('pointerdown', close);
        }
      };
      window.addEventListener('pointerdown', close);
    }, 0);
  }
}

function isTyping(el) {
  return el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable || el.tagName === 'SELECT');
}

function safe(fn, fallback) {
  try {
    return fn();
  } catch {
    return fallback;
  }
}

export { NODE_W, truncate };
