/**
 * graph.js — document state, mutations, undo/redo, persistence.
 *
 * The document is plain JSON so a workflow can be exported, reviewed in a
 * PR, or re-imported anywhere:
 *   { version, meta, nodes: [{id,type,x,y,v,title}], edges: [{id,from,to}] }
 */

import { uid, clamp } from './lib.js';
import { nodeDef } from './registry.js';

const STORAGE_KEY = 'a2e-canvas/doc/v1';
const PREFS_KEY = 'a2e-canvas/prefs/v1';
const HISTORY_CAP = 80;

const TYPE_WILDCARDS = new Set(['media', 'json']);

export function portsCompatible(outType, inType) {
  if (outType === inType) return true;
  if (outType === 'media' || inType === 'media') return true;
  if (outType === 'prompt' && inType === 'prompt') return true;
  if (outType === 'json' && inType === 'json') return true;
  if (TYPE_WILDCARDS.has(outType) && TYPE_WILDCARDS.has(inType)) return true;
  return false;
}

export class Graph {
  constructor() {
    this.doc = { version: 1, meta: { name: 'Untitled workflow', mode: 'sim' }, nodes: [], edges: [] };
    this.selection = new Set();
    this.selectedEdge = null;
    this.history = [];
    this.future = [];
    this.listeners = new Set();
    this.dirty = false;
  }

  /* ── events ─────────────────────────────────────────────────────────── */

  on(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(reason = 'change') {
    for (const fn of this.listeners) fn(reason);
  }

  /* ── history ────────────────────────────────────────────────────────── */

  snapshot() {
    return JSON.stringify({ nodes: this.doc.nodes, edges: this.doc.edges, meta: this.doc.meta });
  }

  pushHistory() {
    this.history.push(this.snapshot());
    if (this.history.length > HISTORY_CAP) this.history.shift();
    this.future.length = 0;
  }

  undo() {
    if (!this.history.length) return false;
    this.future.push(this.snapshot());
    const prev = JSON.parse(this.history.pop());
    Object.assign(this.doc, prev);
    this.selection.clear();
    this.selectedEdge = null;
    this.emit('undo');
    return true;
  }

  redo() {
    if (!this.future.length) return false;
    this.history.push(this.snapshot());
    const next = JSON.parse(this.future.pop());
    Object.assign(this.doc, next);
    this.selection.clear();
    this.selectedEdge = null;
    this.emit('redo');
    return true;
  }

  /* ── nodes ──────────────────────────────────────────────────────────── */

  get nodes() {
    return this.doc.nodes;
  }

  get edges() {
    return this.doc.edges;
  }

  node(id) {
    return this.doc.nodes.find((n) => n.id === id);
  }

  defaultsFor(type) {
    const def = nodeDef(type);
    if (!def) throw new Error(`Unknown node type: ${type}`);
    const v = {};
    for (const fld of def.fields || []) v[fld.id] = fld.default ?? '';
    return v;
  }

  addNode(type, x, y, values = {}, opts = {}) {
    const def = nodeDef(type);
    if (!def) throw new Error(`Unknown node type: ${type}`);
    if (!opts.silent) this.pushHistory();
    const node = {
      id: uid('n'),
      type,
      x: Math.round(x),
      y: Math.round(y),
      v: { ...this.defaultsFor(type), ...values },
      status: 'idle',
      result: null,
      error: null,
    };
    this.doc.nodes.push(node);
    if (!opts.silent) this.emit('add');
    return node;
  }

  moveNode(id, x, y) {
    const n = this.node(id);
    if (!n) return;
    n.x = Math.round(x);
    n.y = Math.round(y);
  }

  updateField(id, key, value, { history = true } = {}) {
    const n = this.node(id);
    if (!n) return;
    if (history) this.pushHistory();
    n.v[key] = value;
    n.status = n.status === 'done' && n.result ? 'stale' : n.status;
    this.emit('field');
  }

  setMeta(patch, { history = false } = {}) {
    if (history) this.pushHistory();
    Object.assign(this.doc.meta, patch);
    this.emit('meta');
  }

  removeNodes(ids) {
    const set = new Set(ids);
    if (!set.size) return;
    this.pushHistory();
    this.doc.nodes = this.doc.nodes.filter((n) => !set.has(n.id));
    this.doc.edges = this.doc.edges.filter((e) => !set.has(e.from.node) && !set.has(e.to.node));
    for (const id of set) this.selection.delete(id);
    this.emit('remove');
  }

  duplicateNodes(ids) {
    const set = new Set(ids);
    const picked = this.doc.nodes.filter((n) => set.has(n.id));
    if (!picked.length) return;
    this.pushHistory();
    const map = new Map();
    const copies = picked.map((n) => {
      const copy = {
        ...structuredClone(n),
        id: uid('n'),
        x: n.x + 36,
        y: n.y + 36,
        status: 'idle',
        result: null,
        error: null,
      };
      map.set(n.id, copy.id);
      return copy;
    });
    this.doc.nodes.push(...copies);
    // copy internal wires too
    for (const e of [...this.doc.edges]) {
      if (set.has(e.from.node) && set.has(e.to.node)) {
        this.doc.edges.push({
          id: uid('e'),
          from: { node: map.get(e.from.node), port: e.from.port },
          to: { node: map.get(e.to.node), port: e.to.port },
        });
      }
    }
    this.selection = new Set(copies.map((c) => c.id));
    this.emit('duplicate');
  }

  setResult(id, result, status = 'done') {
    const n = this.node(id);
    if (!n) return;
    n.result = result;
    n.status = status;
    n.error = null;
    this.emit('result');
  }

  setError(id, message) {
    const n = this.node(id);
    if (!n) return;
    n.status = 'failed';
    n.error = message;
    this.emit('error');
  }

  clearResults() {
    for (const n of this.doc.nodes) {
      n.status = 'idle';
      n.result = null;
      n.error = null;
    }
    this.emit('clear');
  }

  /* ── edges ──────────────────────────────────────────────────────────── */

  connect(fromNode, fromPort, toNode, toPort) {
    const a = this.node(fromNode);
    const b = this.node(toNode);
    if (!a || !b || fromNode === toNode) return null;
    const out = nodeDef(a.type)?.outputs?.find((p) => p.id === fromPort);
    const inp = nodeDef(b.type)?.inputs?.find((p) => p.id === toPort);
    if (!out || !inp) return null;
    if (!portsCompatible(out.type, inp.type)) return null;

    // One wire per input port.
    this.doc.edges = this.doc.edges.filter((e) => !(e.to.node === toNode && e.to.port === toPort));
    // No duplicate source→target.
    const dup = this.doc.edges.find(
      (e) => e.from.node === fromNode && e.from.port === fromPort && e.to.node === toNode && e.to.port === toPort
    );
    if (dup) return dup;

    const edge = { id: uid('e'), from: { node: fromNode, port: fromPort }, to: { node: toNode, port: toPort } };
    this.doc.edges.push(edge);
    // A new wire closes a loop only if the target can already reach the source.
    if (this.reaches(toNode, fromNode)) {
      this.doc.edges.pop();
      this.emit('edge-rejected');
      return null;
    }
    this.emit('connect');
    return edge;
  }

  removeEdge(id) {
    if (!this.doc.edges.some((e) => e.id === id)) return;
    this.pushHistory();
    this.doc.edges = this.doc.edges.filter((e) => e.id !== id);
    if (this.selectedEdge === id) this.selectedEdge = null;
    this.emit('disconnect');
  }

  /** Does `from` reach `to` by following edges downstream? */
  reaches(from, to) {
    if (from === to) return true;
    const adj = new Map(this.doc.nodes.map((n) => [n.id, []]));
    for (const e of this.doc.edges) adj.get(e.from.node)?.push(e.to.node);
    const seen = new Set();
    const stack = [from];
    while (stack.length) {
      const id = stack.pop();
      if (id === to) return true;
      if (seen.has(id)) continue;
      seen.add(id);
      for (const next of adj.get(id) || []) stack.push(next);
    }
    return false;
  }

  hasCycle() {
    const adj = new Map();
    for (const n of this.doc.nodes) adj.set(n.id, []);
    for (const e of this.doc.edges) adj.get(e.from.node)?.push(e.to.node);
    const state = new Map();
    const visit = (id) => {
      if (state.get(id) === 1) return true;
      if (state.get(id) === 2) return false;
      state.set(id, 1);
      for (const next of adj.get(id) || []) if (visit(next)) return true;
      state.set(id, 2);
      return false;
    };
    return this.doc.nodes.some((n) => visit(n.id));
  }

  /** Resolved inputs for a node: upstream values by input port id. */
  /**
   * Resolved inputs for a node. Prefers a node's last result, but falls back
   * to computing its compiled value statically — so a Prompt lab wired into a
   * Kling node feeds the prompt into the request, the gates and the exported
   * plan *before anything has run*. That is what makes the graph reviewable.
   */
  inputsFor(id, seen = new Set()) {
    const out = {};
    for (const e of this.doc.edges) {
      if (e.to.node !== id) continue;
      const src = this.node(e.from.node);
      if (!src) continue;
      let value = src.result?.value ?? null;
      if (value === null && src.result?.url) value = src.result.url;
      if (value === null && !seen.has(src.id)) {
        value = this.staticValue(src, seen);
      }
      out[e.to.port] = value;
    }
    return out;
  }

  /** Compile a node's output without running it (for plans and gates). */
  staticValue(node, seen = new Set()) {
    const def = nodeDef(node.type);
    if (!def?.compile) return null;
    if (seen.has(node.id)) return null;
    const next = new Set(seen).add(node.id);
    try {
      const compiled = def.compile({ v: node.v, inp: this.inputsFor(node.id, next), graph: this });
      return compiled?.value ?? compiled?.text ?? null;
    } catch {
      return null;
    }
  }

  incomingCount(id) {
    return this.doc.edges.filter((e) => e.to.node === id).length;
  }

  /** Kahn topological order; ties broken by vertical position, then insertion. */
  topoOrder() {
    const indeg = new Map();
    const adj = new Map();
    for (const n of this.doc.nodes) {
      indeg.set(n.id, 0);
      adj.set(n.id, []);
    }
    for (const e of this.doc.edges) {
      if (!indeg.has(e.to.node) || !adj.has(e.from.node)) continue;
      indeg.set(e.to.node, indeg.get(e.to.node) + 1);
      adj.get(e.from.node).push(e.to.node);
    }
    const idx = new Map(this.doc.nodes.map((n, i) => [n.id, i]));
    const ready = this.doc.nodes
      .filter((n) => indeg.get(n.id) === 0)
      .sort((a, b) => a.y - b.y || idx.get(a.id) - idx.get(b.id));
    const order = [];
    while (ready.length) {
      const n = ready.shift();
      order.push(n);
      for (const nextId of adj.get(n.id)) {
        indeg.set(nextId, indeg.get(nextId) - 1);
        if (indeg.get(nextId) === 0) {
          ready.push(this.node(nextId));
          ready.sort((a, b) => a.y - b.y || idx.get(a.id) - idx.get(b.id));
        }
      }
    }
    return order;
  }

  /** Nodes that must run before this one. */
  ancestors(id) {
    const seen = new Set();
    const walk = (nid) => {
      for (const e of this.doc.edges) {
        if (e.to.node !== nid || seen.has(e.from.node)) continue;
        seen.add(e.from.node);
        walk(e.from.node);
      }
    };
    walk(id);
    return seen;
  }

  bounds() {
    if (!this.doc.nodes.length) return { x: 0, y: 0, w: 800, h: 600 };
    const xs = this.doc.nodes.map((n) => n.x);
    const ys = this.doc.nodes.map((n) => n.y);
    const minX = Math.min(...xs);
    const minY = Math.min(...ys);
    const maxX = Math.max(...this.doc.nodes.map((n) => n.x + 268));
    const maxY = Math.max(...this.doc.nodes.map((n) => n.y + 220));
    return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
  }

  /* ── serialisation ──────────────────────────────────────────────────── */

  toJSON() {
    return {
      version: 1,
      app: 'a2e-canvas',
      meta: { ...this.doc.meta, exportedAt: new Date().toISOString() },
      nodes: this.doc.nodes.map((n) => ({
        id: n.id,
        type: n.type,
        x: n.x,
        y: n.y,
        v: n.v,
      })),
      edges: this.doc.edges,
    };
  }

  load(doc, { silent = false } = {}) {
    if (!doc || !Array.isArray(doc.nodes)) throw new Error('Not a canvas workflow file.');
    if (!silent) this.pushHistory();
    this.doc = {
      version: 1,
      meta: { name: 'Untitled workflow', mode: 'sim', ...(doc.meta || {}) },
      nodes: doc.nodes.map((n) => {
        const base = this.defaultsFor(n.type);
        return {
          id: n.id || uid('n'),
          type: n.type,
          x: Number(n.x) || 0,
          y: Number(n.y) || 0,
          v: { ...base, ...(n.v || {}) },
          status: 'idle',
          result: null,
          error: null,
        };
      }),
      edges: (doc.edges || []).map((e) => ({
        id: e.id || uid('e'),
        from: { node: e.from.node, port: e.from.port },
        to: { node: e.to.node, port: e.to.port },
      })),
    };
    // drop wires that point at missing nodes or ports
    const ids = new Set(this.doc.nodes.map((n) => n.id));
    this.doc.edges = this.doc.edges.filter(
      (e) =>
        ids.has(e.from.node) &&
        ids.has(e.to.node) &&
        nodeDef(this.node(e.from.node)?.type)?.outputs?.some((p) => p.id === e.from.port) &&
        nodeDef(this.node(e.to.node)?.type)?.inputs?.some((p) => p.id === e.to.port)
    );
    this.selection.clear();
    this.selectedEdge = null;
    this.emit('load');
  }

  saveLocal() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.toJSON()));
      this.dirty = false;
      return true;
    } catch {
      return false;
    }
  }

  static loadLocal() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  static clearLocal() {
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      /* ignore */
    }
  }
}

/* ── preferences ────────────────────────────────────────────────────────── */

export const prefs = {
  get() {
    try {
      return JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
    } catch {
      return {};
    }
  },
  set(patch) {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify({ ...this.get(), ...patch }));
    } catch {
      /* ignore */
    }
  },
  token() {
    return this.get().token || '';
  },
  setToken(t) {
    this.set({ token: t });
  },
};

export { clamp };
