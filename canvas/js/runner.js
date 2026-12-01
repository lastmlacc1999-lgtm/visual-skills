/**
 * runner.js — executes the graph.
 *
 * Simulation (default): every node resolves locally with a slate derived
 * from its own inputs. No network, no token, nothing billed.
 *
 * Live: nodes with a `buildRequest` POST through the local proxy at
 * /api/a2e/…, then poll their detail endpoint until a terminal status.
 * Craft nodes never leave the browser.
 *
 * A node with failing gates is refused in both modes — that is the point of
 * the gates: the craft layer runs before the wallet.
 */

import { DETAIL_PATHS, extractUrls, statusOf, isLocalData } from './a2e.js';
import { nodeDef } from './registry.js';
import { sleep, nowTime } from './lib.js';
import { API } from './api.js';

const POLL_MS = 4000;
const POLL_CAP_MS = 15 * 60 * 1000;

export class Runner {
  constructor(graph, { onLog, onNode, onState } = {}) {
    this.graph = graph;
    this.onLog = onLog || (() => {});
    this.onNode = onNode || (() => {});
    this.onState = onState || (() => {});
    this.aborted = false;
    this.running = false;
  }

  stop() {
    this.aborted = true;
  }

  gatesFor(node, mode) {
    const def = nodeDef(node.type);
    if (!def?.gates) return [];
    const ctx = { v: node.v, inp: this.graph.inputsFor(node.id), mode, node, graph: this.graph };
    try {
      return def.gates(ctx) || [];
    } catch (err) {
      return [{ id: 'gate-error', label: 'Gate failed to evaluate', pass: false, detail: String(err.message || err) }];
    }
  }

  async runAll(mode) {
    if (this.running) return;
    this.running = true;
    this.aborted = false;
    const order = this.graph.topoOrder();
    const total = order.length;
    let done = 0;
    this.onState({ state: 'running', text: `Running 0/${total}` });
    this.onLog('info', `Run started · ${mode === 'live' ? 'LIVE A2E' : 'simulation'} · ${total} nodes`);

    for (const node of order) {
      if (this.aborted) break;
      try {
        await this.runNode(node, mode);
      } catch (err) {
        // runNode records its own failures; this is a belt-and-braces catch
        this.graph.setError(node.id, String(err.message || err));
        this.onLog('error', `${node.v.name || node.type}: ${err.message || err}`);
      }
      done += 1;
      this.onState({ state: 'running', text: `Running ${done}/${total}` });
    }

    const failed = this.graph.nodes.filter((n) => n.status === 'failed').length;
    const state = this.aborted ? 'failed' : failed ? 'failed' : 'done';
    const text = this.aborted
      ? 'Stopped'
      : failed
      ? `${failed} failed · ${total - failed} ok`
      : `Done · ${total} nodes`;
    this.onState({ state, text });
    this.onLog(state === 'failed' ? 'error' : 'success', text);
    this.running = false;
  }

  async runFrom(nodeId, mode) {
    const needed = this.graph.ancestors(nodeId);
    needed.add(nodeId);
    const order = this.graph.topoOrder().filter((n) => needed.has(n.id));
    this.onState({ state: 'running', text: 'Running chain' });
    for (const node of order) {
      if (this.aborted) break;
      if (node.id === nodeId || !node.result) await this.runNode(node, mode);
    }
    const failed = order.some((n) => n.status === 'failed');
    this.onState({ state: failed ? 'failed' : 'done', text: failed ? 'Chain failed' : 'Chain done' });
  }

  async runNode(node, mode) {
    const def = nodeDef(node.type);
    if (!def) return;
    const gates = this.gatesFor(node, mode);
    const gateFail = gates.filter((x) => !x.skipped && !x.pass);
    if (gateFail.length) {
      node.status = 'blocked';
      node.error = gateFail.map((x) => x.label).join(' · ');
      this.onNode(node);
      this.onLog('error', `${node.v.name || def.title}: blocked by ${gateFail.length} gate(s) — ${gateFail[0].label}`);
      return;
    }

    // upstream failures stop the chain
    const upstreamFailed = [...this.graph.ancestors(node.id)].some((id) => {
      const n = this.graph.node(id);
      return n && (n.status === 'failed' || n.status === 'blocked');
    });
    if (upstreamFailed) {
      node.status = 'blocked';
      node.error = 'Upstream node failed';
      this.onNode(node);
      this.onLog('warn', `${node.v.name || def.title}: skipped, upstream failed`);
      return;
    }

    node.status = 'running';
    node.error = null;
    this.onNode(node);
    const started = performance.now();

    try {
      let result;
      if (mode === 'live' && def.buildRequest) {
        result = await this.runLive(node, def);
      } else if (mode === 'live' && !def.buildRequest) {
        // craft node in live mode: identical to simulation
        result = await this.runSimulated(node, def);
      } else {
        result = await this.runSimulated(node, def);
      }
      node.status = 'done';
      node.result = result;
      node.error = null;
      const ms = Math.round(performance.now() - started);
      this.onNode(node);
      this.onLog('success', `${node.v.name || def.title}: ok in ${ms}ms${result.sim ? ' (sim)' : ''}`);
    } catch (err) {
      node.status = 'failed';
      node.error = String(err.message || err);
      this.onNode(node);
      this.onLog('error', `${node.v.name || def.title}: ${node.error}`);
    }
  }

  async runSimulated(node, def) {
    if (!def.simulate) {
      // a compile-only node with no simulate: use its compiled value
      const compiled = def.compile?.({ v: node.v, inp: this.graph.inputsFor(node.id), graph: this.graph });
      return {
        kind: compiled?.kind || 'json',
        value: compiled?.value ?? compiled?.text ?? '',
        text: compiled?.text || '',
        meta: [],
        sim: true,
      };
    }
    const result = await def.simulate({
      v: node.v,
      inp: this.graph.inputsFor(node.id),
      mode: 'sim',
      node,
      graph: this.graph,
    });
    return { ...result, sim: true, at: nowTime() };
  }

  async runLive(node, def) {
    const inp = this.graph.inputsFor(node.id);
    const req = def.buildRequest(node.v, inp);

    if (!req || !req.path) throw new Error('This node has no live endpoint.');
    if (isLocalData(req.body?.source_url) || isLocalData(req.body?.image_url)) {
      throw new Error('Input is a simulated slate (data: URI). A2E needs a public https URL — run the upstream node in live mode or paste a URL.');
    }

    const submitted = await API.call(req.method || 'POST', req.path, req.body);
    const taskId =
      submitted?.data?._id ||
      submitted?.data?.id ||
      (Array.isArray(submitted?.data) ? submitted.data[0]?._id : null) ||
      submitted?._id;

    // TTS returns a URL directly.
    const direct = typeof submitted?.data === 'string' ? submitted.data : null;
    if (direct && /^https?:/.test(direct)) {
      return { kind: 'audio', url: direct, value: direct, meta: ['tts', 'direct'], live: true, raw: submitted };
    }

    if (!taskId) {
      return {
        kind: 'json',
        value: submitted,
        url: '',
        meta: ['no task id returned'],
        live: true,
        raw: submitted,
      };
    }

    const detailPath = (DETAIL_PATHS[def.detailKey || ''] || null);
    if (!detailPath) {
      // No poller mapped — return the submission, which is still useful.
      return { kind: 'json', value: submitted, meta: [`task ${taskId}`], live: true, raw: submitted };
    }

    const started = Date.now();
    let last = null;
    while (!this.aborted && Date.now() - started < POLL_CAP_MS) {
      await sleep(POLL_MS);
      let detail;
      if (def.detailKey === 'veo') {
        detail = await API.call('POST', '/v1/veoVideo/batchDetail', { ids: [taskId] });
      } else {
        detail = await API.call('GET', detailPath(taskId));
      }
      last = detail;
      const status = statusOf(detail);
      this.onLog('info', `${node.v.name || node.type}: ${status || 'pending'} · task ${taskId}`);
      if (['completed', 'succeeded', 'success', 'done'].includes(status)) {
        const found = extractUrls(detail);
        const value = found.url || detail;
        return {
          kind: found.kind,
          url: found.url,
          value,
          images: found.images,
          videos: found.videos,
          audios: found.audios,
          taskId,
          meta: [`task ${taskId}`, status],
          live: true,
          raw: detail,
        };
      }
      if (['failed', 'blocked', 'canceled', 'cancelled'].includes(status)) {
        const reason =
          detail?.data?.failed_message || detail?.data?.failed_reason || detail?.message || status;
        throw new Error(`A2E task ${taskId} ${status}: ${reason}`);
      }
    }
    if (this.aborted) throw new Error('Run stopped while polling');
    throw new Error(
      `A2E task ${taskId} did not finish within 15 minutes. It may still be running — open it in A2E, or put the id into a Raw request node's "Poll task id".`
    );
  }
}
