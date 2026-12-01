/**
 * inspector.js — the right panel.
 *
 * Three rules learned the hard way:
 *
 *  1. Never rebuild the DOM while the user is typing. Fields are created once
 *     per node and patched in place; the gate/request/result panels update
 *     independently, debounced. No focus loss, no scroll jump, no flicker.
 *  2. Everything is collapsible and remembers its state. A panel you can fold
 *     is a panel that cannot irritate you.
 *  3. The panel answers three questions in order: what is this, is it legal,
 *     what will it send. Details are one click away, not in your face.
 */

import { esc, truncate, copy, gateScore } from './lib.js';
import { nodeDef } from './registry.js';

const SECTIONS_KEY = 'a2e-canvas/inspector/sections';

export class Inspector {
  constructor({ graph, root, titleEl, onRun, onToast, onFocus }) {
    this.graph = graph;
    this.root = root;
    this.titleEl = titleEl;
    this.onRun = onRun || (() => {});
    this.onToast = onToast || (() => {});
    this.onFocus = onFocus || (() => {});
    this.currentId = null;
    this.builtFor = null; // node id whose field DOM is live
    this.timer = null;
    this.open = this.loadOpenState();

    // Delegated handlers, bound once. Nothing is re-bound on re-render.
    this.root.addEventListener('input', (e) => this.onInput(e));
    this.root.addEventListener('change', (e) => this.onChange(e));
    this.root.addEventListener('click', (e) => this.onClick(e));
  }

  /* ── section folding ────────────────────────────────────────────────── */

  loadOpenState() {
    try {
      return JSON.parse(localStorage.getItem(SECTIONS_KEY) || '{}');
    } catch {
      return {};
    }
  }

  isOpen(key, fallback = true) {
    return this.open[key] === undefined ? fallback : Boolean(this.open[key]);
  }

  toggleSection(key) {
    this.open[key] = !this.isOpen(key);
    try {
      localStorage.setItem(SECTIONS_KEY, JSON.stringify(this.open));
    } catch {
      /* ignore */
    }
  }

  /* ── selection ──────────────────────────────────────────────────────── */

  select(id) {
    this.currentId = id;
    this.render();
  }

  /** Called on graph changes; never disturbs a field the user is editing. */
  scheduleRender() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.render({ soft: true }), 140);
  }

  gatesFor(node) {
    const def = nodeDef(node.type);
    if (!def?.gates) return [];
    try {
      return (
        def.gates({
          v: node.v,
          inp: this.graph.inputsFor(node.id),
          mode: this.graph.doc.meta.mode,
          node,
          graph: this.graph,
        }) || []
      );
    } catch (err) {
      return [{ id: 'err', label: `Gate error: ${err.message}`, pass: false, skipped: false }];
    }
  }

  /* ── render ─────────────────────────────────────────────────────────── */

  render({ soft = false } = {}) {
    if (this.graph.selection.size > 1) {
      this.builtFor = null;
      this.titleEl.textContent = `${this.graph.selection.size} selected`;
      this.root.innerHTML = `<div class="empty-state"><h3>${this.graph.selection.size} nodes selected</h3>
        <p>Drag to move · <kbd>⌘D</kbd> duplicate · <kbd>⌫</kbd> delete</p>
        <p class="fineprint">Select a single node to edit it.</p></div>`;
      return;
    }

    const node = this.graph.node(this.currentId) || this.graph.node([...this.graph.selection][0]);
    if (!node) {
      this.builtFor = null;
      this.titleEl.textContent = 'Inspector';
      this.root.innerHTML = `<div class="empty-state">
        <h3>Nothing selected</h3>
        <p>Click a node to edit it. Drag from a port to wire nodes together.</p>
        <p class="fineprint">The canvas runs without this panel — collapse it with the › button.</p>
      </div>`;
      return;
    }

    this.currentId = node.id;
    const def = nodeDef(node.type);
    this.titleEl.textContent = def.short;

    // Same node + soft refresh → patch only the volatile panels.
    const sameNode = this.builtFor === node.id && this.root.querySelector('.insp-head');
    if (sameNode) {
      this.patchGates(node);
      this.patchRequest(node);
      this.patchResult(node);
      this.patchStatus(node);
      return;
    }

    this.builtFor = node.id;
    this.root.innerHTML = this.shell(node, def);
    this.fillFields(node, def);
    this.patchGates(node);
    this.patchRequest(node);
    this.patchResult(node);
    this.patchStatus(node);
  }

  shell(node, def) {
    const gates = this.gatesFor(node);
    const score = gateScore(gates);
    const failing = gates.filter((g) => !g.skipped && !g.pass).length;

    return `
      <div class="insp-head">
        <div class="node-icon cat-${def.cat}">${esc(def.badge)}</div>
        <div class="insp-head-text">
          <input class="insp-name" id="insp-name" value="${esc(node.v.name || def.title)}"
                 spellcheck="false" aria-label="Node name" />
          <p>${esc(node.type)}${node.result?.sim ? ' · simulated' : ''}</p>
        </div>
      </div>

      <div class="insp-pills" id="insp-status"></div>

      <details class="sec" data-sec="about">
        <summary>About this node</summary>
        <div class="sec-body">
          <p class="fineprint">${esc(def.about || '')}</p>
          ${def.cite ? `<p class="fineprint mono">${esc(def.cite)}</p>` : ''}
        </div>
      </details>

      ${
        (def.fields || []).length
          ? `<details class="sec" data-sec="params" ${this.isOpen('params') ? 'open' : ''}>
               <summary>Parameters <span class="sec-count">${def.fields.length}</span></summary>
               <div class="sec-body" id="fields"></div>
             </details>`
          : ''
      }

      <details class="sec" data-sec="gates" ${this.isOpen('gates') ? 'open' : ''}>
        <summary>
          Gates
          <span class="sec-badge ${failing ? 'bad' : 'ok'}" id="gate-badge">${
            score.total ? `${score.pass}/${score.total}` : 'none'
          }</span>
        </summary>
        <div class="sec-body" id="gates"></div>
      </details>

      ${
        def.buildRequest
          ? `<details class="sec" data-sec="request" ${this.isOpen('request', false) ? 'open' : ''}>
               <summary>A2E request</summary>
               <div class="sec-body" id="request"></div>
             </details>`
          : ''
      }

      <details class="sec" data-sec="result" ${
        node.result || this.isOpen('result', false) ? 'open' : ''
      }>
        <summary>Result</summary>
        <div class="sec-body" id="result"></div>
      </details>

      <div class="insp-actions">
        <button class="btn primary" data-act="run">▶ ${def.buildRequest ? 'Run node' : 'Compile'}</button>
        <button class="btn ghost" data-act="focus">Center</button>
        <button class="btn ghost icon-only" data-act="menu" title="More">⋯</button>
      </div>`;
  }

  /* ── fields: built once per node ────────────────────────────────────── */

  fillFields(node, def) {
    const host = this.root.querySelector('#fields');
    if (!host) return;
    const frag = document.createDocumentFragment();

    for (const fld of def.fields || []) {
      const value = node.v[fld.id] ?? '';
      const wrap = document.createElement('div');
      wrap.className = 'ctrl';
      wrap.dataset.field = fld.id;
      const id = `f_${node.id}_${fld.id}`;
      const hint = fld.hint ? `<span class="hint">${esc(fld.hint)}</span>` : '';

      if (fld.type === 'toggle') {
        wrap.innerHTML = `<label class="check" for="${id}">
          <input type="checkbox" id="${id}" data-field="${fld.id}" data-kind="toggle" ${value ? 'checked' : ''}/>
          <span>${esc(fld.label)}</span>${hint}</label>`;
      } else if (fld.type === 'select') {
        wrap.innerHTML = `<label for="${id}">${esc(fld.label)}${hint}</label>
          <select id="${id}" data-field="${fld.id}" data-kind="select">
            ${(fld.options || [])
              .map(
                ([v, t]) =>
                  `<option value="${esc(v)}" ${String(v) === String(value) ? 'selected' : ''}>${esc(t)}</option>`
              )
              .join('')}
          </select>`;
      } else if (fld.type === 'number') {
        wrap.innerHTML = `<label for="${id}">${esc(fld.label)}${hint}</label>
          <input type="number" id="${id}" data-field="${fld.id}" data-kind="number"
            value="${esc(value)}" ${fld.min !== undefined ? `min="${fld.min}"` : ''} ${
          fld.max !== undefined ? `max="${fld.max}"` : ''
        } step="${fld.step || 1}"/>`;
      } else if (fld.type === 'textarea' || fld.type === 'list') {
        const text = Array.isArray(value) ? value.join('\n') : value;
        wrap.innerHTML = `<label for="${id}">${esc(fld.label)}${hint}</label>
          <textarea id="${id}" data-field="${fld.id}" data-kind="text" class="${fld.tall ? 'tall' : ''}"
            rows="${fld.rows || 3}" placeholder="${esc(fld.placeholder || '')}" spellcheck="false">${esc(
          text
        )}</textarea>`;
      } else {
        wrap.innerHTML = `<label for="${id}">${esc(fld.label)}${hint}</label>
          <input type="text" id="${id}" data-field="${fld.id}" data-kind="text"
            value="${esc(value)}" placeholder="${esc(fld.placeholder || '')}" spellcheck="false"/>`;
      }
      frag.append(wrap);
    }
    host.append(frag);
  }

  /** Typing: update state, patch only the cheap panels. No re-render. */
  onInput(e) {
    const el = e.target.closest('[data-field]');
    if (!el) {
      if (e.target.id === 'insp-name') {
        const node = this.graph.node(this.currentId);
        if (node) {
          node.v.name = e.target.value;
          this.graph.emit('rename');
        }
      }
      return;
    }
    const node = this.graph.node(this.currentId);
    if (!node) return;
    node.v[el.dataset.field] = el.dataset.kind === 'number' ? Number(el.value) : el.value;
    if (node.result) node.status = 'stale';
    this.graph.emit('field');
    this.patchStatus(node);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.patchGates(this.graph.node(this.currentId));
      this.patchRequest(this.graph.node(this.currentId));
    }, 180);
  }

  onChange(e) {
    const el = e.target.closest('[data-field]');
    if (el) {
      this.graph.pushHistory();
      this.graph.emit('field-commit');
      return;
    }
    if (e.target.id === 'insp-name') this.graph.pushHistory();
  }

  /* ── gates / request / result panels ────────────────────────────────── */

  patchStatus(node) {
    if (!node) return;
    const host = this.root.querySelector('#insp-status');
    if (!host) return;
    const pills = [];
    if (node.status === 'running') pills.push('<span class="pill warn">running…</span>');
    if (node.status === 'failed') pills.push(`<span class="pill bad">failed</span>`);
    if (node.status === 'blocked') pills.push('<span class="pill warn">blocked by gates</span>');
    if (node.status === 'stale') pills.push('<span class="pill muted">edited since last run</span>');
    if (node.result?.sim) pills.push('<span class="pill muted">simulated</span>');
    if (node.result?.live) pills.push('<span class="pill ok">live A2E</span>');
    if (!pills.length) pills.push('<span class="pill muted">idle</span>');
    host.innerHTML = pills.join('');
  }

  patchGates(node) {
    if (!node) return;
    const host = this.root.querySelector('#gates');
    const badge = this.root.querySelector('#gate-badge');
    if (!host) return;
    const gates = this.gatesFor(node);
    const score = gateScore(gates);
    const failing = gates.filter((g) => !g.skipped && !g.pass);

    if (badge) {
      badge.textContent = score.total ? `${score.pass}/${score.total}` : 'none';
      badge.className = `sec-badge ${failing.length ? 'bad' : score.total ? 'ok' : ''}`;
    }

    if (!gates.length) {
      host.innerHTML = `<p class="fineprint">No craft gates on this node — it is execution, not direction.</p>`;
      return;
    }

    host.innerHTML = `
      <div class="gate-summary ${failing.length ? 'bad' : 'ok'}">
        <span class="g-ico">${failing.length ? '✕' : '✓'}</span>
        <span>${
          failing.length
            ? `${failing.length} gate${failing.length > 1 ? 's' : ''} failing — this node will not run`
            : 'Every gate passes'
        }</span>
      </div>
      <ul class="gate-list">
        ${gates
          .map(
            (g) => `<li class="${g.skipped ? 'skip' : g.pass ? 'pass' : 'fail'}">
              <span class="g-ico">${g.skipped ? '–' : g.pass ? '✓' : '✕'}</span>
              <div><b>${esc(g.label)}</b>${g.detail ? `<span>${esc(g.detail)}</span>` : ''}</div>
            </li>`
          )
          .join('')}
      </ul>`;
  }

  patchRequest(node) {
    const host = this.root.querySelector('#request');
    if (!host || !node) return;
    const def = nodeDef(node.type);
    if (!def.buildRequest) return;
    let req;
    try {
      req = def.buildRequest(node.v, this.graph.inputsFor(node.id));
    } catch (err) {
      host.innerHTML = `<div class="code-block">${esc(err.message)}</div>`;
      return;
    }
    host.innerHTML = `
      <div class="req-line"><span class="pill">${esc(req?.method || 'POST')}</span>
        <code>${esc(req?.path || '—')}</code>
        <button class="copy-btn" data-act="copy-curl">curl</button></div>
      <div class="code-block">${esc(JSON.stringify(req?.body ?? {}, null, 2))}</div>`;
    const btn = host.querySelector('[data-act="copy-curl"]');
    if (btn)
      btn.addEventListener('click', () => {
        const curl = `curl -X ${req.method || 'POST'} "https://api.a2e.ai${req.path}" \\\n  -H "Authorization: Bearer $A2E_API_TOKEN" \\\n  -H "Content-Type: application/json" \\\n  -d '${JSON.stringify(req.body, null, 2)}'`;
        copy(curl).then(() => this.onToast('Copied as curl'));
      });
  }

  patchResult(node) {
    const host = this.root.querySelector('#result');
    if (!host || !node) return;
    const r = node.result;
    if (!r) {
      host.innerHTML = `<p class="fineprint">Nothing yet. Run this node — or Run all from the top bar.</p>`;
      return;
    }
    const meta = (r.meta || []).map((m) => esc(String(m))).filter(Boolean).join(' · ');
    const open =
      r.url && !r.sim ? `<a href="${esc(r.url)}" target="_blank" rel="noreferrer">open ↗</a>` : '';

    if (r.kind === 'video' && r.url) {
      host.innerHTML = `<div class="result-card">
        <video src="${esc(r.url)}" controls preload="metadata" playsinline></video>
        <div class="result-meta"><span>${meta || 'video'}</span>${r.sim ? '<span class="pill muted">sim</span>' : open}</div>
      </div>`;
      return;
    }
    if (r.kind === 'audio' && r.url) {
      host.innerHTML = `<div class="result-card">
        <audio src="${esc(r.url)}" controls preload="metadata"></audio>
        <div class="result-meta"><span>${meta || 'audio'}</span>${r.sim ? '<span class="pill muted">sim</span>' : open}</div>
      </div>`;
      return;
    }
    if (r.kind === 'image' && r.url) {
      host.innerHTML = `<div class="result-card">
        <img src="${esc(r.url)}" alt=""/>
        <div class="result-meta"><span>${meta || 'image'}</span>${r.sim ? '<span class="pill muted">sim</span>' : open}</div>
      </div>`;
      return;
    }
    const text = typeof r.value === 'string' ? r.value : JSON.stringify(r.value ?? r, null, 2);
    host.innerHTML = `<div class="code-block">${esc(truncate(text, 3000))}</div>`;
  }

  /* ── actions ────────────────────────────────────────────────────────── */

  onClick(e) {
    const sec = e.target.closest('.sec > summary');
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act) {
      const node = this.graph.node(this.currentId);
      if (!node) return;
      if (act === 'run') this.onRun(node.id);
      if (act === 'focus') this.onFocus(node.id);
      if (act === 'menu') {
        const r = e.target.getBoundingClientRect();
        document.querySelector('.ctx-menu')?.remove();
        const menu = document.createElement('div');
        menu.className = 'ctx-menu';
        menu.style.left = `${r.left - 150}px`;
        menu.style.top = `${r.bottom + 4}px`;
        menu.innerHTML = `
          <button data-m="dup">Duplicate</button>
          <button data-m="copy">Copy values</button>
          <button data-m="del">Delete</button>`;
        menu.addEventListener('click', (ev) => {
          const m = ev.target.dataset.m;
          if (!m) return;
          if (m === 'dup') this.graph.duplicateNodes([node.id]);
          if (m === 'copy') copy(JSON.stringify(node.v, null, 2)).then(() => this.onToast('Values copied'));
          if (m === 'del') {
            this.graph.removeNodes([node.id]);
            this.currentId = null;
            this.render();
          }
          menu.remove();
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
      return;
    }
    if (sec) {
      const details = sec.parentElement;
      // Let the native toggle settle, then remember it.
      requestAnimationFrame(() => {
        this.open[details.dataset.sec] = details.open;
        try {
          localStorage.setItem(SECTIONS_KEY, JSON.stringify(this.open));
        } catch {
          /* ignore */
        }
      });
    }
  }
}
