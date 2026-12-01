/**
 * inspector.js — the right panel. For a selected node it shows:
 *   1. the fields that define it
 *   2. the gate report, with the clause each gate enforces
 *   3. the exact A2E request it compiles to (method, path, body)
 *   4. whatever it last produced
 *
 * Every gate is re-evaluated on each keystroke, debounced, so the panel is a
 * live checklist rather than a post-mortem.
 */

import { esc, truncate, copy, gateScore, nowTime, words } from './lib.js';
import { nodeDef } from './registry.js';

const OPTION_WARN = 40;

export class Inspector {
  constructor({ graph, root, titleEl, onRun, onToast }) {
    this.graph = graph;
    this.root = root;
    this.titleEl = titleEl;
    this.onRun = onRun || (() => {});
    this.onToast = onToast || (() => {});
    this.currentId = null;
    this.timer = null;
  }

  select(id) {
    this.currentId = id;
    this.render();
  }

  scheduleRender() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.render(), 120);
  }

  gatesFor(node) {
    const def = nodeDef(node.type);
    if (!def?.gates) return [];
    try {
      return def.gates({ v: node.v, inp: this.graph.inputsFor(node.id), mode: this.graph.doc.meta.mode, node, graph: this.graph }) || [];
    } catch (err) {
      return [{ id: 'err', label: `Gate error: ${err.message}`, pass: false }];
    }
  }

  render() {
    if (this.graph.selection.size > 1) {
      this.titleEl.textContent = `${this.graph.selection.size} selected`;
      this.root.innerHTML = `<div class="empty-state"><h3>${this.graph.selection.size} nodes</h3><p>Drag to move, ⌘D to duplicate, ⌫ to delete. Select one node to edit its parameters.</p></div>`;
      return;
    }
    const node = this.graph.node(this.currentId) || this.graph.node([...this.graph.selection][0]);
    if (!node) {
      this.titleEl.textContent = 'Inspector';
      this.root.innerHTML = `<div class="empty-state"><div class="empty-icon">◫</div><h3>Nothing selected</h3><p>Select a node to edit its parameters, read the gate report, and see the exact A2E request it compiles to.</p></div>`;
      return;
    }
    this.currentId = node.id;
    const def = nodeDef(node.type);
    this.titleEl.textContent = def.short;

    const gates = this.gatesFor(node);
    const score = gateScore(gates);
    const compiled = this.compiledFor(node, def);

    this.root.innerHTML = `
      <div class="insp-head">
        <div class="node-icon cat-${def.cat}">${esc(def.badge)}</div>
        <div style="min-width:0">
          <h3>${esc(node.v.name || def.title)}</h3>
          <p>${esc(node.type)}</p>
        </div>
      </div>
      <p class="fineprint" style="margin-bottom:12px">${esc(def.about || '')}</p>
      ${def.cite ? `<p class="fineprint" style="margin-top:-6px">${esc(def.cite)}</p>` : ''}

      ${(def.fields || []).length ? `<div class="insp-section">Parameters</div><div id="fields"></div>` : ''}

      ${
        gates.length
          ? `<div class="insp-section">Gates ${score.total ? `· ${score.pass}/${score.total}` : ''}</div>
             <div id="gates"></div>`
          : ''
      }

      ${
        compiled
          ? `<div class="insp-section">Compiles to</div>
             <div class="code-block"><button class="copy-btn copy" data-copy="compiled">copy</button>${esc(compiled.text)}</div>`
          : ''
      }

      ${def.buildRequest ? `<div class="insp-section">A2E request</div><div id="request"></div>` : ''}

      ${node.result ? `<div class="insp-section">Result</div><div id="result"></div>` : ''}
      ${node.error ? `<div class="insp-section">Error</div><div class="code-block" style="color:#ffb3bf">${esc(node.error)}</div>` : ''}

      <div class="insp-actions">
        <button class="btn ghost" id="insp-run">▶ ${def.buildRequest ? 'Run node' : 'Compile'}</button>
        <button class="btn ghost" id="insp-focus">Center</button>
        <button class="btn danger" id="insp-delete">Delete</button>
      </div>`;

    this.renderFields(node, def);
    this.renderGates(gates, score);
    this.renderRequest(node, def);
    this.renderResult(node);

    this.root.querySelector('#insp-run')?.addEventListener('click', () => this.onRun(node.id));
    this.root.querySelector('#insp-focus')?.addEventListener('click', () => this.onFocus?.(node.id));
    this.root.querySelector('#insp-delete')?.addEventListener('click', () => {
      this.graph.removeNodes([node.id]);
      this.currentId = null;
      this.render();
    });
    this.root.querySelectorAll('[data-copy]').forEach((b) =>
      b.addEventListener('click', () => {
        const text = b.dataset.copy === 'compiled' ? compiled?.text || '' : b.dataset.text || '';
        copy(text).then(() => this.onToast('Copied to clipboard'));
      })
    );
  }

  compiledFor(node, def) {
    if (!def.compile) return null;
    try {
      const out = def.compile({ v: node.v, inp: this.graph.inputsFor(node.id), graph: this.graph });
      const text =
        typeof out?.text === 'string' && out.text.trim()
          ? out.text
          : typeof out?.value === 'string'
          ? out.value
          : JSON.stringify(out?.value ?? out, null, 2);
      return { text };
    } catch (err) {
      return { text: `compile error: ${err.message}` };
    }
  }

  /* ── fields ─────────────────────────────────────────────────────────── */

  renderFields(node, def) {
    const host = this.root.querySelector('#fields');
    if (!host) return;
    for (const fld of def.fields || []) {
      const wrap = document.createElement('div');
      wrap.className = 'ctrl';
      const value = node.v[fld.id] ?? '';
      const id = `fld_${fld.id}`;

      if (fld.type === 'toggle') {
        wrap.innerHTML = `<label class="check"><input type="checkbox" id="${id}" ${
          value ? 'checked' : ''
        }/> ${esc(fld.label)}</label>`;
        wrap.querySelector('input').addEventListener('change', (e) => this.update(node, fld.id, e.target.checked));
        host.append(wrap);
        continue;
      }

      const label = `<label for="${id}">${esc(fld.label)}${
        fld.hint ? `<span class="hint">${esc(fld.hint)}</span>` : ''
      }</label>`;

      if (fld.type === 'textarea' || fld.type === 'list') {
        wrap.innerHTML = `${label}<textarea id="${id}" class="${fld.tall ? 'tall' : ''}" rows="${
          fld.rows || 3
        }" placeholder="${esc(fld.placeholder || '')}">${esc(Array.isArray(value) ? value.join('\n') : value)}</textarea>`;
        const ta = wrap.querySelector('textarea');
        ta.addEventListener('input', () => this.update(node, fld.id, ta.value, { soft: true }));
        ta.addEventListener('change', () => {
          this.graph.pushHistory();
          this.update(node, fld.id, ta.value);
        });
      } else if (fld.type === 'select') {
        wrap.innerHTML = `${label}<select id="${id}">${(fld.options || [])
          .map(([v, t]) => `<option value="${esc(v)}" ${String(v) === String(value) ? 'selected' : ''}>${esc(t)}</option>`)
          .join('')}</select>`;
        wrap.querySelector('select').addEventListener('change', (e) => this.update(node, fld.id, e.target.value));
      } else if (fld.type === 'number') {
        wrap.innerHTML = `${label}<input type="number" id="${id}" value="${esc(value)}" ${
          fld.min !== undefined ? `min="${fld.min}"` : ''
        } ${fld.max !== undefined ? `max="${fld.max}"` : ''} step="${fld.step || 1}"/>`;
        wrap.querySelector('input').addEventListener('change', (e) => this.update(node, fld.id, Number(e.target.value)));
      } else {
        wrap.innerHTML = `${label}<input type="text" id="${id}" value="${esc(value)}" placeholder="${esc(
          fld.placeholder || ''
        )}" spellcheck="false"/>`;
        const input = wrap.querySelector('input');
        input.addEventListener('input', () => this.update(node, fld.id, input.value, { soft: true }));
        input.addEventListener('change', () => {
          this.graph.pushHistory();
          this.update(node, fld.id, input.value);
        });
      }
      host.append(wrap);
    }
  }

  update(node, key, value, { soft = false } = {}) {
    if (!soft) this.graph.pushHistory();
    node.v[key] = value;
    if (node.result) node.status = 'stale';
    this.graph.emit('field');
    this.scheduleRender();
  }

  /* ── gates ──────────────────────────────────────────────────────────── */

  renderGates(gates, score) {
    const host = this.root.querySelector('#gates');
    if (!host) return;
    const failing = gates.filter((x) => !x.skipped && !x.pass);
    host.innerHTML =
      `<div class="gate-card ${failing.length ? 'fail' : 'pass'}">
        <header>
          <span>${failing.length ? `${failing.length} gate${failing.length > 1 ? 's' : ''} failing` : 'All gates pass'}</span>
          <span class="pill ${failing.length ? 'bad' : 'ok'}">${score.pass}/${score.total}</span>
        </header>
        <ul>${gates
          .map(
            (x) => `<li class="${x.skipped ? 'miss' : x.pass ? '' : 'miss'}">
              <span class="ico">${x.skipped ? '–' : x.pass ? '✓' : '✕'}</span>
              <span>${esc(x.label)}${x.detail ? `<br/><span style="color:var(--ink-3)">${esc(x.detail)}</span>` : ''}</span>
            </li>`
          )
          .join('')}</ul>
      </div>`;
  }

  /* ── request ────────────────────────────────────────────────────────── */

  renderRequest(node, def) {
    const host = this.root.querySelector('#request');
    if (!host || !def.buildRequest) return;
    let req;
    try {
      req = def.buildRequest(node.v, this.graph.inputsFor(node.id));
    } catch (err) {
      host.innerHTML = `<div class="code-block" style="color:#ffb3bf">${esc(err.message)}</div>`;
      return;
    }
    const bodyText = JSON.stringify(req?.body ?? {}, null, 2);
    host.innerHTML = `
      <div class="node-meta" style="margin-bottom:6px">
        <span class="pill">${esc(req?.method || 'POST')}</span>
        <span class="pill">${esc(req?.path || '—')}</span>
        <span class="pill muted">${this.graph.doc.meta.mode === 'live' ? 'live' : 'simulated'}</span>
      </div>
      <div class="code-block"><button class="copy-btn copy" data-copy="req">copy body</button>${esc(bodyText)}</div>`;
    host.querySelector('[data-copy="req"]')?.addEventListener('click', () =>
      copy(`curl -X ${req.method || 'POST'} "https://api.a2e.ai${req.path}" \\\n  -H "Authorization: Bearer $A2E_API_TOKEN" \\\n  -H "Content-Type: application/json" \\\n  -d '${JSON.stringify(req.body, null, 2)}'`).then(() =>
        this.onToast('Copied as a curl request')
      )
    );
  }

  /* ── result ─────────────────────────────────────────────────────────── */

  renderResult(node) {
    const host = this.root.querySelector('#result');
    const r = node.result;
    if (!host || !r) return;
    const meta = (r.meta || []).map((m) => esc(String(m))).join(' · ');

    if (r.kind === 'video' && r.url) {
      host.innerHTML = `<div class="result-card">
        <video src="${esc(r.url)}" controls preload="metadata"></video>
        <div class="result-meta"><span>${meta || 'video'}</span>${
          r.sim ? '<span class="pill muted">sim</span>' : `<a href="${esc(r.url)}" target="_blank" rel="noreferrer">open ↗</a>`
        }</div></div>`;
      return;
    }
    if (r.kind === 'image' && r.url) {
      host.innerHTML = `<div class="result-card">
        <img src="${esc(r.url)}" alt=""/>
        <div class="result-meta"><span>${meta || 'image'}</span>${
          r.sim ? '<span class="pill muted">sim</span>' : `<a href="${esc(r.url)}" target="_blank" rel="noreferrer">open ↗</a>`
        }</div></div>`;
      return;
    }
    if (r.kind === 'audio' && r.url) {
      host.innerHTML = `<div class="result-card">
        <audio src="${esc(r.url)}" controls preload="metadata"></audio>
        <div class="result-meta"><span>${meta || 'audio'}</span>${
          r.sim ? '<span class="pill muted">sim</span>' : `<a href="${esc(r.url)}" target="_blank" rel="noreferrer">open ↗</a>`
        }</div></div>`;
      return;
    }
    const text = typeof r.value === 'string' ? r.value : JSON.stringify(r.value ?? r, null, 2);
    host.innerHTML = `<div class="code-block">${esc(truncate(text, 4000))}</div>`;
  }
}
