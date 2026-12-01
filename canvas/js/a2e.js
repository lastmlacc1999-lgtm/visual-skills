/**
 * a2e.js — every A2E model as a canvas node.
 *
 * Each node declares the exact REST call it compiles to:
 *   endpoint  "POST /v1/klingVideo/start"   (shown in the UI)
 *   buildRequest(v, inp) -> { method, path, body }
 *
 * Execution has two paths:
 *   simulate  local slate, no network, no token — the default
 *   live      POST through canvas/server.js proxy -> task id -> poll detail
 *
 * The detail endpoint for each family is in DETAIL_PATHS below. A2E's task
 * API is: submit returns { code: 0, data: { _id } }, terminal status is
 * `completed` (or `failed` / `blocked` / `canceled`).
 *
 * Docs verified against video.a2e.ai/dev (April 2026 schema). A2E changes
 * fields; the inspector always shows the compiled request so a mismatch is
 * visible before you spend credits.
 */

import {
  g,
  skip,
  hash,
  slate,
  simLatency,
  sleep,
  findBanned,
  truncate,
  coerceList,
  cleanObject,
  words,
} from './lib.js';

const f = (id, label, type, def, extra = {}) => ({ id, label, type, default: def, ...extra });
const RATIOS = ['16:9', '9:16', '1:1', '4:3', '3:4', '2:3', '3:2', '4:5', '5:4', '21:9'];
const opts = (arr) => arr.map((v) => [v, v]);

/* ── task families ─────────────────────────────────────────────────────── */

/** GET path (or POST for batch) used to poll a submitted task. */
export const DETAIL_PATHS = {
  nano: (id) => `/v1/userNanoBanana/detail/${id}`,
  gptImage: (id) => `/v1/userGptImage/detail/${id}`,
  klingImage: (id) => `/v1/userKlingImage/detail/${id}`,
  klingVideo: (id) => `/v1/klingVideo/${id}`,
  veo: () => `/v1/veoVideo/batchDetail`,
  seedance: (id) => `/v1/seedance2Video/${id}`,
  wan: (id) => `/v1/userWan25/${id}`,
  image2video: (id) => `/v1/userImage2Video/${id}`,
  wanR2V: (id) => `/v1/userWan26R2V/${id}`,
  talkingPhoto: (id) => `/v1/talkingPhoto/${id}`,
  talkingVideo: (id) => `/v1/talkingVideo/${id}`,
  avatar: (id) => `/v1/video/detail?id=${encodeURIComponent(id)}`,
  faceSwap: (id) => `/v1/userFaceSwapTask/${id}`,
  motionTransfer: (id) => `/v1/motionTransfer/${id}`,
  upscale: (id) => `/v1/userUpscale/${id}`,
  suno: (id) => `/v1/suno/${id}`,
  seedAudio: (id) => `/v1/seedAudio/${id}`,
  userVoice: (id) => `/v1/userVoice/${id}`,
};

const SUCCESS = new Set(['completed', 'succeeded', 'success', 'done']);
const FAILURE = new Set(['failed', 'blocked', 'canceled', 'cancelled']);

/** A2E detail responses differ per family; find the media wherever it sits. */
export function extractUrls(payload) {
  const images = [];
  const videos = [];
  const audios = [];
  const seen = new Set();

  const push = (arr, url) => {
    if (typeof url !== 'string' || !url || seen.has(url)) return;
    if (!/^https?:\/\//i.test(url)) return;
    seen.add(url);
    arr.push(url);
  };

  const walk = (node, key = '') => {
    if (!node) return;
    if (typeof node === 'string') {
      if (/audio|mp3|wav|voice/i.test(key) || /\.(mp3|wav|m4a|aac)(\?|$)/i.test(node)) push(audios, node);
      else if (/\.(mp4|mov|webm)(\?|$)/i.test(node) || /video/i.test(key)) push(videos, node);
      else if (/\.(png|jpe?g|webp|gif)(\?|$)/i.test(node) || /image|cover/i.test(key)) push(images, node);
      return;
    }
    if (Array.isArray(node)) {
      node.forEach((n) => walk(n, key));
      return;
    }
    if (typeof node !== 'object') return;
    // Suno: tracks[] carry audio
    if (Array.isArray(node.tracks)) node.tracks.forEach((t) => {
      push(audios, t.audio_url);
      push(images, t.image_url);
    });
    for (const [k, v] of Object.entries(node)) {
      if (k === 'tracks' || k === 'result_assets') continue;
      if (typeof v === 'string') {
        if (/^(current_status|_id|name|prompt|failed_.*)$/i.test(k)) continue;
        if (/result|url|cover|preview|output/i.test(k)) {
          if (/audio/i.test(k) || /\.(mp3|wav|m4a)(\?|$)/i.test(v)) push(audios, v);
          else if (/video/i.test(k) && /\.(mp4|mov|webm)(\?|$)/i.test(v)) push(videos, v);
          else if (/image/i.test(k) && /\.(png|jpe?g|webp|gif)(\?|$)/i.test(v)) push(images, v);
          else if (/\.(png|jpe?g|webp|gif)(\?|$)/i.test(v)) push(images, v);
          else if (/\.(mp4|mov|webm)(\?|$)/i.test(v)) push(videos, v);
          else if (/\.(mp3|wav|m4a)(\?|$)/i.test(v)) push(audios, v);
        }
        continue;
      }
      walk(v, k);
    }
  };
  walk(payload);
  const kind = videos.length ? 'video' : audios.length ? 'audio' : 'image';
  const url = videos[0] || audios[0] || images[0] || '';
  return { kind, url, images, videos, audios };
}

export function statusOf(payload) {
  const d = payload?.data ?? payload ?? {};
  const s = (Array.isArray(d) ? d[0]?.current_status : d.current_status) || d.status || '';
  return String(s || '').toLowerCase();
}

/* ── media → URL for the live API ──────────────────────────────────────── */

export const isLocalData = (u) => typeof u === 'string' && u.startsWith('data:');

/**
 * Resolve a media input to a public URL. Wires may carry an object result
 * ({url, kind}) or a bare string; the field is the fallback. Local slates are
 * never returned — a live request must not carry a data: URI.
 */
export function publicUrl(wire, field) {
  const w = wire && typeof wire === 'object' ? wire.url : typeof wire === 'string' ? wire : '';
  const u = w || field || '';
  return isLocalData(u) ? '' : u;
}

/** A2E reads public URLs. A simulated slate is a data: URI and cannot be sent. */
export function checkPublicUrl(url) {
  if (!url) return { ok: false, why: 'missing' };
  if (isLocalData(url)) return { ok: false, why: 'simulated slate is not a public URL' };
  if (!/^https?:\/\//i.test(url)) return { ok: false, why: 'not an http(s) URL' };
  return { ok: true };
}

/* ── shared gate helpers ───────────────────────────────────────────────── */

const promptGate = (text, required = true, label = 'Prompt written') =>
  g('prompt', label, !required || words(text) > 0, 'Empty prompt — A2E will fall back to its own defaults.');

const bannedOn = (text) => {
  const hits = findBanned(text || '');
  return g('banned', 'No banned words in prompt', hits.length === 0, hits.length ? `Remove: ${hits.join(', ')}.` : '');
};

/** In live mode, every wired media input must be a real public URL. */
const mediaGate = (ctx, pairs, label = 'Media is a public URL') => {
  if (ctx.mode !== 'live') return skip('media-url', label, 'Simulation accepts local slates.');
  const bad = pairs.filter(([, url]) => url && !checkPublicUrl(url).ok);
  return g('media-url', label, bad.length === 0, bad.length ? `${bad[0][0]}: ${checkPublicUrl(bad[0][1]).why}` : '');
};


/**
 * A required media input is satisfied by a wire OR by a URL in the field.
 * Optional media is skipped entirely when absent. In live mode a wired
 * slate (data: URI) still fails, because A2E cannot read it.
 */
function mediaGate2(ctx, spec, label = 'Media is a public URL') {
  const { v, inp } = ctx;
  const wires = [];
  for (const { field, port, key, label: l, optional } of spec) {
    const rawWire = inp[port];
    const wired = rawWire && typeof rawWire === 'object' ? rawWire.url : typeof rawWire === 'string' ? rawWire : '';
    const typed = field === '__none' ? '' : v[field];
    const url = wired || typed;
    if (!url) {
      if (!optional) {
        wires.push({ fail: g(`${key}-missing`, `${l} supplied`, false, `Wire a ${l.toLowerCase()} or paste its URL.`) });
      }
      continue;
    }
    if (ctx.mode === 'live' && !checkPublicUrl(url).ok) {
      wires.push({ fail: g(`${key}-url`, `${l} is a public URL`, false, checkPublicUrl(url).why) });
    }
  }
  if (!wires.length) return [skip('media-url', label, spec.some((x) => x.optional) ? 'Optional media absent or fine.' : 'All media present.')];
  return wires.map((w) => w.fail);
}

/* ── simulate helpers ──────────────────────────────────────────────────── */

const simResult = (kind, { title, meta, ratio, seed, duration, text }) => ({
  kind,
  url: slate({ kind, title, meta, ratio, seed, duration }),
  meta: meta.filter(Boolean),
  text: text || '',
  sim: true,
});

const titleFor = (v, fallback) => v.name || v.title || fallback;

/* ── still image nodes ─────────────────────────────────────────────────── */

function stillNode(cfg) {
  return {
    detailKey: cfg.detailKey,
    cat: 'still',
    group: 'Stills',
    live: true,
    inputs: [
      { id: 'prompt', label: 'Prompt', type: 'prompt' },
      { id: 'image', label: 'Reference image', type: 'image', optional: true },
    ],
    outputs: [
      { id: 'image', label: 'Image', type: 'image' },
      { id: 'raw', label: 'Task JSON', type: 'json' },
    ],
    fields: [
      f('name', 'Task name', 'text', cfg.title, {}),
      f('prompt', 'Prompt', 'textarea', '', { tall: true, placeholder: 'Leave empty and wire a Prompt lab output.' }),
      f('imageUrl', 'Reference image URL', 'url', '', { placeholder: 'https://… (wiring overrides)' }),
      ...cfg.fields,
      f('negative', 'Negative list (kept in prompt for these models)', 'text', '', {}),
    ],
    gates(ctx) {
      const { v, inp, mode } = ctx;
      const prompt = String(inp.prompt || v.prompt || '');
      return [
        promptGate(prompt, false),
        bannedOn(prompt),
        ...mediaGate2(ctx, [{ field: 'imageUrl', port: 'image', key: 'ref', label: 'Reference image', optional: true }]),
        g('api', 'Endpoint is wired', true, ''),
      ];
    },
    buildRequest(v, inp) {
      const images = [publicUrl(inp.image, v.imageUrl)].filter(Boolean);
      return cfg.request(v, inp, images);
    },
    compile({ v, inp }) {
      const prompt = String(inp.prompt || v.prompt || '').trim();
      return { kind: 'prompt', value: prompt, text: prompt };
    },
    async simulate({ v, inp, mode }) {
      const prompt = String(inp.prompt || v.prompt || '');
      const ratio = v.aspect_ratio || v.ratio || '16:9';
      await sleep(simLatency('image'));
      return simResult('image', {
        title: titleFor(v, cfg.title),
        meta: [v.model || cfg.model, ratio, mode === 'live' ? 'sim fallback' : 'local slate'],
        ratio,
        seed: hash(prompt + (v.name || '')),
        text: prompt,
      });
    },
    summary: ({ v, inp }) => {
      const p = String(inp.prompt || v.prompt || '');
      return p ? truncate(p, 70) : `${v.model || cfg.model} · no prompt yet`;
    },
  };
}

export const stillNano = {
  type: 'still-nano',
  title: 'Nano Banana',
  short: 'Nano Banana',
  badge: 'NB',
  about:
    'Google Gemini image model on A2E. Natural-prose prompts, extreme ratios, up to 10 reference images on 2.1. Use for grounded places and cheap batches.',
  cite: 'image/references/nano-banana.md · /v1/userNanoBanana/start',
  ...stillNode({
    detailKey: 'nano',
    title: 'Nano Banana still',
    model: 'nano-banana-pro',
    fields: [
      f('model', 'Model', 'select', 'nano-banana-pro', {
        options: [
          ['nano-banana', 'nano-banana'],
          ['nano-banana-pro', 'nano-banana-pro'],
          ['nano-banana-2', 'nano-banana-2'],
          ['nano-banana-2-1', 'nano-banana-2-1'],
          ['nano-banana-2-lite', 'nano-banana-2-lite'],
        ],
      }),
      f('aspect_ratio', 'Aspect ratio', 'select', '16:9', { options: opts(['auto', ...RATIOS, '1:8', '8:1', '1:4', '4:1']) }),
      f('image_size', 'Size', 'select', '2K', { options: opts(['1K', '2K', '4K']) }),
      f('google_search', 'Google Search grounding', 'toggle', false),
    ],
    request(v, inp, images) {
      return {
        method: 'POST',
        path: '/v1/userNanoBanana/start',
        body: cleanObject({
          name: v.name || 'Canvas still',
          prompt: String(inp.prompt || v.prompt || ''),
          model: v.model,
          aspect_ratio: v.aspect_ratio,
          image_size: v.image_size === '1K' && v.model === 'nano-banana-2-lite' ? undefined : v.image_size,
          google_search: v.google_search || undefined,
          input_images: images.length ? images : undefined,
        }),
      };
    },
  }),
};

export const stillGpt = {
  type: 'still-gpt',
  title: 'GPT Image 2.6',
  short: 'GPT Image',
  badge: 'GI',
  about:
    'OpenAI image model on A2E. Labeled 5-slot prompts, dense text rendering, preservation-critical edits with up to 16 references. quality is a deliberate fidelity lever.',
  cite: 'image/references/gpt-image.md · /v1/userGptImage/start',
  ...stillNode({
    detailKey: 'gptImage',
    title: 'GPT Image still',
    model: 'gpt-image-2.6-flare',
    fields: [
      f('model', 'Model', 'select', 'gpt-image-2.6-flare', {
        options: [
          ['gpt-image-2.6-flare', '2.6 Flare'],
          ['gpt-image-2.6-sunburst', '2.6 Sunburst'],
          ['gpt-image-2.6-economy', '2.6 Economy'],
          ['gpt-image-2.5-flare', '2.5 Flare'],
          ['gpt-image-2.5-sunburst', '2.5 Sunburst'],
          ['gpt-image-2', '2'],
          ['gpt-image-1.5', '1.5'],
        ],
      }),
      f('quality', 'Quality', 'select', 'high', { options: opts(['low', 'medium', 'high', 'xhigh', 'max', 'auto']) }),
      f('resolution', 'Resolution', 'select', '2K', { options: opts(['1K', '2K', '4K']) }),
      f('aspect_ratio', 'Aspect ratio', 'select', '16:9', {
        options: opts(['auto', '1:1', '3:2', '2:3', '16:9', '9:16', '4:3', '3:4', '5:4', '2:1', '3:1', '21:9']),
      }),
      f('output_format', 'Format', 'select', 'png', { options: opts(['png', 'jpeg', 'webp']) }),
      f('background', 'Background', 'select', 'auto', { options: opts(['auto', 'opaque', 'transparent']) }),
    ],
    request(v, inp, images) {
      return {
        method: 'POST',
        path: '/v1/userGptImage/start',
        body: cleanObject({
          name: v.name || 'Canvas still',
          prompt: String(inp.prompt || v.prompt || ''),
          model: v.model,
          quality: v.quality,
          resolution: v.resolution,
          aspect_ratio: v.aspect_ratio,
          output_format: v.output_format,
          background: v.background === 'auto' ? undefined : v.background,
          input_images: images.length ? images : undefined,
        }),
      };
    },
  }),
};

export const stillKling = {
  type: 'still-kling',
  title: 'Kling Image 4.0',
  short: 'Kling Image',
  badge: 'KI',
  about: 'Kling stills with connected series (2–10 images) — useful for character sheets that must stay consistent.',
  cite: 'image/references/characters.md · /v1/userKlingImage/start',
  ...stillNode({
    detailKey: 'klingImage',
    title: 'Kling Image still',
    model: 'kling-image-3.0',
    fields: [
      f('model', 'Model', 'select', 'kling-image-3.0', { options: opts(['kling-image-3.0', 'kling-image-4.0']) }),
      f('aspect_ratio', 'Aspect ratio', 'select', '16:9', { options: opts(['auto', ...RATIOS]) }),
      f('resolution', 'Resolution', 'select', '2k', { options: opts(['1k', '2k', '4k', '8k']) }),
      f('output_type', 'Output', 'select', 'single', { options: opts(['single', 'series', 'ecommerce', 'webpage']) }),
      f('n', 'Images', 'number', 1, { min: 1, max: 9, step: 1 }),
    ],
    request(v, inp, images) {
      return {
        method: 'POST',
        path: '/v1/userKlingImage/start',
        body: cleanObject({
          name: v.name || 'Canvas still',
          prompt: String(inp.prompt || v.prompt || ''),
          model: v.model,
          aspect_ratio: v.aspect_ratio,
          resolution: v.resolution,
          output_type: v.output_type,
          n: Number(v.n) || 1,
          input_images: images.length ? images : undefined,
        }),
      };
    },
  }),
};

/* ── video nodes ───────────────────────────────────────────────────────── */

function videoNode(cfg) {
  return {
    detailKey: cfg.detailKey,
    cat: 'motion',
    group: 'Video',
    live: true,
    inputs: [
      { id: 'prompt', label: 'Prompt', type: 'prompt' },
      { id: 'image', label: 'First frame', type: 'image', optional: true },
      { id: 'end', label: 'Last frame', type: 'image', optional: true },
      { id: 'audio', label: 'Audio', type: 'audio', optional: true },
    ],
    outputs: [
      { id: 'video', label: 'Video', type: 'video' },
      { id: 'raw', label: 'Task JSON', type: 'json' },
    ],
    fields: [
      f('name', 'Task name', 'text', cfg.title, {}),
      f('prompt', 'Prompt', 'textarea', '', { tall: true, placeholder: 'Wire a Storyboard or Prompt lab node, or write here.' }),
      f('imageUrl', 'First frame URL', 'url', '', { placeholder: 'https://… (or wire an image)' }),
      f('endUrl', 'Last frame URL', 'url', '', { placeholder: 'https://… optional' }),
      ...cfg.fields,
      f('negative', 'Negative prompt', 'text', cfg.negative ?? 'blurry, extra fingers, morphing faces, text overlays'),
    ],
    gates(ctx) {
      const { v, inp, mode } = ctx;
      const prompt = String(inp.prompt || v.prompt || '');
      const dur = Number(v.duration ?? v.video_time ?? 5);
      const warns = [];
      const shotCount = (prompt.match(/\bcut\b/gi) || []).length + 1;
      if (words(prompt) > 320 && !/seedance|kling/i.test(v.model || '')) warns.push('long prompt for a single clip');
      return [
        promptGate(prompt, true),
        bannedOn(prompt),
        g(
          'duration',
          'Duration discipline',
          dur > 0 && dur <= (cfg.maxDuration || 10),
          `U10: keep clips at ${cfg.maxDuration || 10}s or split the story. Currently ${dur}s.`
        ),
        ...mediaGate2(ctx, [
          { field: 'imageUrl', port: 'image', key: 'first', label: 'First frame', optional: true },
          { field: 'endUrl', port: 'end', key: 'last', label: 'Last frame', optional: true },
          { field: v.audioUrl !== undefined ? 'audioUrl' : '__none', port: 'audio', key: 'audio', label: 'Audio', optional: true },
        ]),
        g('shots', 'Shot count fits the clip', shotCount <= (cfg.maxShots || 3), `${shotCount} shot markers in one generation — split into clips.`),
      ];
    },
    buildRequest(v, inp) {
      return cfg.request(v, {
        ...inp,
        image: publicUrl(inp.image, v.imageUrl) ? { url: publicUrl(inp.image, v.imageUrl) } : null,
        end: publicUrl(inp.end, v.endUrl) ? { url: publicUrl(inp.end, v.endUrl) } : null,
        audio: publicUrl(inp.audio, '') ? { url: publicUrl(inp.audio, '') } : null,
      });
    },
    compile({ v, inp }) {
      const prompt = String(inp.prompt || v.prompt || '');
      return { kind: 'prompt', value: prompt, text: prompt };
    },
    async simulate({ v, inp }) {
      const prompt = String(inp.prompt || v.prompt || '');
      const ratio = v.aspect_ratio || v.ratio || '16:9';
      const duration = Number(v.duration ?? v.video_time ?? 5);
      await sleep(simLatency('video'));
      return simResult('video', {
        title: titleFor(v, cfg.title),
        meta: [v.model || v.version || cfg.model, ratio, `${duration}s`],
        ratio,
        seed: hash(prompt + (v.name || '')),
        duration,
        text: prompt,
      });
    },
    summary: ({ v, inp }) => {
      const p = String(inp.prompt || v.prompt || '');
      const dur = v.duration ?? v.video_time ?? 5;
      return `${v.model || v.version || cfg.model} · ${dur}s${p ? ' · ' + truncate(p, 40) : ' · no prompt'}`;
    },
  };
}

export const videoKling = {
  type: 'video-kling',
  title: 'Kling Video',
  short: 'Kling',
  badge: 'KL',
  about:
    'Kling 2.6 / 3.0 / 4.0 on A2E. 3.0 does 3–15s with native audio and dialogue; 4.0 does 3–30s and motion control. Element binding keeps a character’s face across clips.',
  cite: 'video/references/kling.md · /v1/klingVideo/start',
  maxDuration: 15,
  maxShots: 6,
  ...videoNode({
    detailKey: 'klingVideo',
    title: 'Kling clip',
    model: '3.0',
    fields: [
      f('version', 'Version', 'select', '3.0', { options: opts(['2.6', '3.0', '4.0', '4.0-flash']) }),
      f('mode', 'Mode', 'select', 'text-to-video', { options: opts(['text-to-video', 'image-to-video', 'motion-control']) }),
      f('quality_mode', 'Quality', 'select', 'pro', { options: opts(['std', 'pro', '4k']) }),
      f('duration', 'Duration (s)', 'number', 5, { min: 3, max: 30, step: 1 }),
      f('aspect_ratio', 'Aspect ratio', 'select', '16:9', { options: opts(['16:9', '9:16', '1:1', '21:9']) }),
      f('sound', 'Native audio', 'toggle', false),
      f('seed', 'Seed', 'number', '', { min: 0, max: 999999, placeholder: 'optional' }),
    ],
    request(v, inp) {
      return {
        method: 'POST',
        path: '/v1/klingVideo/start',
        body: cleanObject({
          name: v.name || 'Canvas clip',
          mode: v.mode,
          prompt: String(inp.prompt || v.prompt || ''),
          version: v.version,
          quality_mode: v.quality_mode,
          duration: String(v.duration ?? 5),
          aspect_ratio: v.aspect_ratio,
          sound: Boolean(v.sound),
          negative_prompt: v.negative || undefined,
          image_url: inp.image?.url || v.imageUrl || undefined,
          end_image_url: v.endUrl || undefined,
          seed: v.seed === '' ? undefined : Number(v.seed),
        }),
      };
    },
  }),
};

export const videoVeo = {
  type: 'video-veo',
  title: 'Veo 3.1',
  short: 'Veo',
  badge: 'VE',
  about:
    'Google DeepMind Veo on A2E. Dialogue, synced SFX and commercial polish. first-and-last-frames and reference-to-video modes accept 1–3 images.',
  cite: 'video/references/veo.md · /v1/veoVideo/start',
  maxDuration: 8,
  maxShots: 2,
  ...videoNode({
    detailKey: 'veo',
    title: 'Veo clip',
    model: 'veo3_fast',
    fields: [
      f('model', 'Model', 'select', 'veo3_fast', { options: opts(['veo3_fast', 'veo3']) }),
      f('generationType', 'Mode', 'select', 'TEXT_2_VIDEO', {
        options: opts(['TEXT_2_VIDEO', 'FIRST_AND_LAST_FRAMES_2_VIDEO', 'REFERENCE_2_VIDEO']),
      }),
      f('aspectRatio', 'Aspect ratio', 'select', '16:9', { options: opts(['16:9', '9:16', 'Auto']) }),
      f('duration', 'Duration (s)', 'number', 8, { min: 4, max: 8, step: 1 }),
      f('watermark', 'Watermark text', 'text', '', {}),
    ],
    request(v, inp) {
      const images = [inp.image?.url || v.imageUrl, v.endUrl].filter(Boolean);
      return {
        method: 'POST',
        path: '/v1/veoVideo/start',
        body: cleanObject({
          name: v.name || 'Canvas clip',
          prompt: String(inp.prompt || v.prompt || ''),
          generationType: v.generationType,
          model: v.model,
          aspectRatio: v.aspectRatio,
          watermark: v.watermark || undefined,
          imageUrls: images.length ? images : undefined,
        }),
      };
    },
  }),
};

export const videoSeedance = {
  type: 'video-seedance',
  title: 'Seedance 2.x',
  short: 'Seedance',
  badge: 'SD',
  about:
    'ByteDance Seedance on A2E. Up to 30s in one pass on 2.5, reference mode with image/video/audio references, first-last-frames.',
  cite: 'video/references/seedance-25.md · /v1/seedance2Video/start',
  maxDuration: 30,
  maxShots: 4,
  ...videoNode({
    detailKey: 'seedance',
    title: 'Seedance clip',
    model: '2.5',
    fields: [
      f('model_version', 'Version', 'select', '2.5', { options: opts(['2.5', '2.5-flash', 'standard', 'mini', 'fast']) }),
      f('mode', 'Mode', 'select', 'text-to-video', {
        options: opts(['text-to-video', 'image-to-video', 'first-last-frames', 'reference']),
      }),
      f('duration', 'Duration (s)', 'number', 5, { min: 2, max: 30, step: 1 }),
      f('ratio', 'Aspect ratio', 'select', '16:9', { options: opts(['16:9', '9:16', '1:1', '4:3', '3:4', '21:9']) }),
      f('resolution', 'Resolution', 'select', '720p', { options: opts(['480p', '720p', '1080p']) }),
      f('referenceUrls', 'Reference images (URLs)', 'list', '', { placeholder: 'one per line' }),
    ],
    request(v, inp) {
      const refs = coerceList(v.referenceUrls);
      return {
        method: 'POST',
        path: '/v1/seedance2Video/start',
        body: cleanObject({
          name: v.name || 'Canvas clip',
          prompt: String(inp.prompt || v.prompt || ''),
          model_version: v.model_version,
          mode: v.mode,
          duration: Number(v.duration),
          ratio: v.ratio,
          resolution: v.resolution,
          image_url: inp.image?.url || v.imageUrl || undefined,
          first_frame_url: inp.image?.url || v.imageUrl || undefined,
          last_frame_url: inp.end?.url || v.endUrl || undefined,
          reference_urls: refs.length ? refs : undefined,
          audio_urls: inp.audio?.url ? [inp.audio.url] : undefined,
        }),
      };
    },
  }),
};

export const videoWan = {
  type: 'video-wan',
  title: 'Wan 2.7',
  short: 'Wan',
  badge: 'WA',
  about:
    'Alibaba Wan on A2E. 2.7 adds text-to-video, first-last-frame, reference-to-video, video extend and video edit behind one task_type.',
  cite: 'video/references/universal-rules.md · /v1/userWan25/start',
  maxDuration: 15,
  maxShots: 3,
  ...videoNode({
    detailKey: 'wan',
    title: 'Wan clip',
    model: 'wan2.6-i2v-flash',
    fields: [
      f('model', 'Model', 'select', 'wan2.6-i2v-flash', {
        options: opts(['wan2.5-i2v-preview', 'wan2.6-i2v', 'wan2.6-i2v-flash', 'wan2.7-i2v']),
      }),
      f('task_type', 'Task type', 'select', 'first_frame', {
        options: opts(['text_to_video', 'first_frame', 'first_last_frame', 'reference_image', 'video_extend', 'video_edit']),
      }),
      f('duration', 'Duration (s)', 'number', 5, { min: 2, max: 15, step: 1 }),
      f('resolution', 'Resolution', 'select', '720p', { options: opts(['480p', '720p', '1080p']) }),
      f('ratio', 'Aspect ratio', 'select', '16:9', { options: opts(['16:9', '9:16', '1:1', '4:3', '3:4']) }),
      f('enable_prompt_expansion', 'LLM prompt expansion', 'toggle', false),
      f('multi_shots', 'Multi-shot segmentation', 'toggle', false),
    ],
    request(v, inp) {
      return {
        method: 'POST',
        path: '/v1/userWan25/start',
        body: cleanObject({
          name: v.name || 'Canvas clip',
          prompt: String(inp.prompt || v.prompt || ''),
          model: v.model,
          task_type: v.task_type,
          duration: String(v.duration),
          resolution: v.resolution,
          ratio: v.ratio,
          negative_prompt: v.negative || undefined,
          enable_prompt_expansion: Boolean(v.enable_prompt_expansion),
          multi_shots: Boolean(v.multi_shots),
          image_url: inp.image?.url || v.imageUrl || undefined,
          last_frame_url: inp.end?.url || v.endUrl || undefined,
        }),
      };
    },
  }),
};

export const videoA2E = {
  type: 'video-a2e',
  title: 'A2E Image→Video',
  short: 'A2E I2V',
  badge: 'I2V',
  about:
    'A2E’s own image-to-video. a2e-v2 adds native audio; FLF2V gives first-and-last-frame control; reference mode takes up to 9 images, 3 videos, 3 audios.',
  cite: '/v1/userImage2Video/start',
  maxDuration: 20,
  maxShots: 3,
  ...videoNode({
    detailKey: 'image2video',
    title: 'A2E clip',
    model: 'a2e-v2',
    fields: [
      f('model_version', 'Model', 'select', 'a2e-v2', { options: opts(['a2e', 'a2e-v2', 'a2e-v2-flash']) }),
      f('generation_mode', 'Mode', 'select', 'image-to-video', {
        options: opts(['image-to-video', 'text-to-video', 'reference-to-video']),
      }),
      f('model_type', 'Model type', 'select', 'GENERAL', { options: opts(['GENERAL', 'FLF2V']) }),
      f('video_time', 'Duration (s)', 'number', 5, { min: 3, max: 20, step: 1 }),
      f('aspect_ratio', 'Aspect ratio', 'select', '16:9', { options: opts(['16:9', '9:16', '1:1', '4:3', '3:4', '21:9']) }),
      f('auto_add_audio', 'Add audio', 'toggle', true),
    ],
    request(v, inp) {
      return {
        method: 'POST',
        path: '/v1/userImage2Video/start',
        body: cleanObject({
          name: v.name || 'Canvas clip',
          prompt: String(inp.prompt || v.prompt || ''),
          model_version: v.model_version,
          generation_mode: v.generation_mode,
          model_type: v.model_type,
          video_time: Number(v.video_time),
          auto_add_audio: Boolean(v.auto_add_audio),
          negative_prompt: v.negative || undefined,
          image_url: inp.image?.url || v.imageUrl || undefined,
          end_image_url: v.endUrl || undefined,
          generation_params: { aspect_ratio: v.aspect_ratio },
        }),
      };
    },
  }),
};

export const videoR2V = {
  type: 'video-r2v',
  title: 'Wan R2V',
  short: 'Wan R2V',
  badge: 'R2V',
  about: 'Reference-to-video with Wan 2.6: feed character sheets and let the prompt call them character1, character2.',
  cite: '/v1/userWan26R2V/start',
  maxDuration: 10,
  maxShots: 2,
  ...videoNode({
    detailKey: 'wanR2V',
    title: 'R2V clip',
    model: 'wan2.6-r2v-flash',
    fields: [
      f('model', 'Model', 'select', 'wan2.6-r2v-flash', { options: opts(['wan2.6-r2v-flash', 'wan2.6-r2v']) }),
      f('duration', 'Duration (s)', 'number', 5, { min: 2, max: 10, step: 1 }),
      f('resolution', 'Resolution', 'select', '720p', { options: opts(['720p', '1080p']) }),
      f('aspect_ratio', 'Aspect ratio', 'select', '16:9', { options: opts(['16:9', '9:16', '1:1', '4:3', '3:4']) }),
      f('shot_type', 'Shot type', 'select', 'multi', { options: opts(['single', 'multi']) }),
      f('referenceUrls', 'Reference image URLs', 'list', '', { placeholder: 'one per line, max 5' }),
      f('audio', 'Native audio', 'toggle', true),
    ],
    request(v, inp) {
      const refs = coerceList(v.referenceUrls);
      const img = inp.image?.url || v.imageUrl;
      return {
        method: 'POST',
        path: '/v1/userWan26R2V/start',
        body: cleanObject({
          name: v.name || 'Canvas clip',
          prompt: String(inp.prompt || v.prompt || ''),
          model: v.model,
          duration: String(v.duration),
          resolution: v.resolution,
          aspect_ratio: v.aspect_ratio,
          shot_type: v.shot_type,
          audio: Boolean(v.audio),
          reference_urls: [...(img ? [img] : []), ...refs].slice(0, 5),
        }),
      };
    },
  }),
};

/* ── audio nodes ───────────────────────────────────────────────────────── */

function audioNode(cfg) {
  return {
    detailKey: cfg.detailKey,
    cat: 'audio',
    group: 'Voice & music',
    live: true,
    inputs: [
      { id: 'text', label: 'Script', type: 'prompt', optional: true },
      { id: 'voice', label: 'Voice sample', type: 'audio', optional: true },
    ],
    outputs: [
      { id: 'audio', label: 'Audio', type: 'audio' },
      { id: 'raw', label: 'Task JSON', type: 'json' },
    ],
    fields: cfg.fields,
    gates(ctx) {
      const { v, inp } = ctx;
      const text = String(inp.text || v.script || v.text_prompt || v.msg || '');
      return [promptGate(text, cfg.requiredText !== false, cfg.textLabel || 'Script written'), bannedOn(text)];
    },
    buildRequest: (v, inp) => cfg.request(v, inp),
    compile({ v, inp }) {
      const text = String(inp.text || v.script || v.text_prompt || v.msg || '');
      return { kind: 'prompt', value: text, text };
    },
    async simulate({ v, inp }) {
      const text = String(inp.text || v.script || v.text_prompt || v.msg || '');
      await sleep(simLatency('audio'));
      return simResult('audio', {
        title: titleFor(v, cfg.title),
        meta: [cfg.tag, `${words(text)} words`, 'sim'],
        ratio: '16:9',
        seed: hash(text + cfg.tag),
        duration: Math.max(3, Math.round(text.length / 15)),
        text,
      });
    },
    summary: ({ v, inp }) => {
      const t = String(inp.text || v.script || v.text_prompt || v.msg || '');
      return t ? truncate(t, 64) : `${cfg.tag} · empty script`;
    },
  };
}

export const audioTts = {
  type: 'audio-tts',
  title: 'Text to speech',
  short: 'TTS',
  badge: 'TTS',
  about:
    'A2E TTS: 400+ system voices or a cloned voice, returns an audio URL directly (no polling). 3000 weighted units on web, no local limit with an API token.',
  cite: '/v1/video/send_tts',
  direct: true,
  ...audioNode({
    title: 'Voiceover',
    tag: 'TTS',
    fields: [
      f('script', 'Script', 'textarea', '', { rows: 4, placeholder: 'Wire a script or type here.' }),
      f('tts_id', 'System voice id', 'text', '66dc3c1b7dc1f1c483cc5ab8', { hint: 'Mongo ObjectId from the voice list.' }),
      f('country', 'Locale — language', 'text', 'en', {}),
      f('region', 'Locale — region', 'text', 'US', {}),
      f('speechRate', 'Speech rate', 'number', 1, { min: 0.5, max: 2, step: 0.05 }),
    ],
    request(v, inp) {
      return {
        method: 'POST',
        path: '/v1/video/send_tts',
        body: cleanObject({
          msg: String(inp.text || v.script || ''),
          tts_id: v.tts_id,
          country: v.country,
          region: v.region,
          speechRate: Number(v.speechRate),
        }),
      };
    },
  }),
};

export const audioSeed = {
  type: 'audio-seed',
  title: 'Seed Audio',
  short: 'Seed Audio',
  badge: 'SA',
  about:
    'ByteDance Seed Audio: dialogue, ambience, Foley and music from one prompt, with a performance direction field. 1.5 adds dubbing and separation.',
  cite: '/v1/seedAudio/generate',
  ...audioNode({
    detailKey: 'seedAudio',
    title: 'Seed audio',
    tag: 'SeedAudio',
    fields: [
      f('text_prompt', 'Audio prompt', 'textarea', '', { rows: 4, placeholder: 'Rain on a car roof, wipers at full sweep, one distant horn.' }),
      f('model_version', 'Model', 'select', 'seed-audio-1.5', { options: opts(['seed-audio-1.0', 'seed-audio-1.5']) }),
      f('mode', 'Mode', 'select', 'generate', { options: opts(['generate', 'dubbing', 'separate']) }),
      f('performance_direction', 'Performance direction', 'textarea', '', { rows: 2, placeholder: 'Restrained, almost whispered, one long exhale at the end.' }),
      f('speech_rate', 'Speech rate', 'number', 0, { min: -50, max: 100, step: 5 }),
    ],
    request(v, inp) {
      return {
        method: 'POST',
        path: '/v1/seedAudio/generate',
        body: cleanObject({
          text_prompt: String(inp.text || v.text_prompt || ''),
          model_version: v.model_version,
          mode: v.mode,
          performance_direction: v.performance_direction || undefined,
          audio_config: { speech_rate: Number(v.speech_rate) },
        }),
      };
    },
  }),
};

export const audioMusic = {
  type: 'audio-music',
  title: 'Suno music',
  short: 'Suno',
  badge: 'SN',
  about: 'Suno on A2E: generate, extend, cover, separate stems. Style and lyrics live in input.* fields.',
  cite: '/v1/suno/start',
  ...audioNode({
    detailKey: 'suno',
    title: 'Music bed',
    tag: 'Suno',
    fields: [
      f('operation', 'Operation', 'select', 'generate', {
        options: opts(['generate', 'extend', 'sounds', 'lyrics', 'boost_style', 'separate_vocals', 'music_video']),
      }),
      f('style', 'Style', 'text', 'sparse piano, tape hiss, no drums', {}),
      f('lyrics', 'Lyrics / prompt', 'textarea', '', { rows: 3 }),
      f('title', 'Title', 'text', 'Bed', {}),
      f('instrumental', 'Instrumental', 'toggle', true),
      f('model', 'Model', 'select', 'V6', { options: opts(['V6', 'V6_MINI', 'V6_WILD']) }),
    ],
    request(v, inp) {
      return {
        method: 'POST',
        path: '/v1/suno/start',
        body: {
          operation: v.operation,
          name: v.title || undefined,
          input: cleanObject({
            prompt: String(inp.text || v.lyrics || ''),
            style: v.style,
            title: v.title,
            instrumental: Boolean(v.instrumental),
            model: v.model,
          }),
        },
      };
    },
  }),
};

export const audioClone = {
  type: 'audio-clone',
  title: 'Voice clone',
  short: 'Clone',
  badge: 'VC',
  about: 'Train a voice model from 1+ audio samples. Returns a user_voice_id for TTS.',
  cite: '/v1/userVoice/training',
  ...audioNode({
    detailKey: 'userVoice',
    title: 'Voice clone',
    tag: 'Clone',
    requiredText: false,
    textLabel: 'Nothing to write',
    fields: [
      f('name', 'Voice name', 'text', 'Mara voice', {}),
      f('voice_urls', 'Sample URLs', 'list', '', { placeholder: 'https://… one per line, min 1' }),
      f('gender', 'Gender', 'select', 'female', { options: opts(['female', 'male']) }),
      f('model', 'Model', 'select', 'a2e', { options: opts(['a2e', 'cartesia', 'minimax', 'elevenlabs']) }),
      f('language', 'Language', 'text', 'en-US', {}),
      f('denoise', 'Denoise samples', 'toggle', true),
    ],
    request(v, inp) {
      return {
        method: 'POST',
        path: '/v1/userVoice/training',
        body: {
          name: v.name || 'Canvas voice',
          voice_urls: coerceList(v.voice_urls),
          gender: v.gender,
          model: v.model,
          language: v.language,
          denoise: Boolean(v.denoise),
        },
      };
    },
  }),
};

/* ── avatar / face nodes ───────────────────────────────────────────────── */

export const talkingPhoto = {
  type: 'talking-photo',
  title: 'Talking photo',
  short: 'Talking photo',
  badge: 'TP',
  cat: 'face',
  group: 'Avatars & faces',
  live: true,
  detailKey: 'talkingPhoto',
  about:
    'Animate one portrait to lip-sync a driving audio track. v1 is the original model; v2 is OmniHuman 2.0 (4–300s of audio, 30 coins/audio second).',
  cite: '/v1/talkingPhoto/start',
  inputs: [
    { id: 'image', label: 'Portrait', type: 'image' },
    { id: 'audio', label: 'Driving audio', type: 'audio' },
  ],
  outputs: [
    { id: 'video', label: 'Video', type: 'video' },
    { id: 'raw', label: 'Task JSON', type: 'json' },
  ],
  fields: [
    f('name', 'Task name', 'text', 'Talking portrait', {}),
    f('imageUrl', 'Portrait URL', 'url', '', { placeholder: 'https://…' }),
    f('audioUrl', 'Audio URL', 'url', '', { placeholder: 'https://… (or wire TTS output)' }),
    f('product_version', 'Version', 'select', 'v2', { options: opts(['v1', 'v2']) }),
    f('prompt', 'Prompt (required on v1)', 'textarea', '', { rows: 2 }),
    f('negative_prompt', 'Negative (required on v1)', 'text', 'blurry, distorted mouth, extra teeth', {}),
    f('duration', 'Audio duration (s)', 'number', 8, { min: 1, max: 300, step: 1 }),
  ],
  gates(ctx) {
    return [
      ...mediaGate2(ctx, [
        { field: 'imageUrl', port: 'image', key: 'portrait', label: 'Portrait' },
        { field: 'audioUrl', port: 'audio', key: 'audio', label: 'Driving audio' },
      ]),
      bannedOn(ctx.v.prompt || ''),
      g(
        'duration',
        'Duration within model limits',
        Number(ctx.v.duration) <= (ctx.v.product_version === 'v2' ? 300 : 120),
        'v1 caps at 120s of billed audio.'
      ),
    ];
  },
  buildRequest(v, inp) {
    return {
      method: 'POST',
      path: '/v1/talkingPhoto/start',
      body: cleanObject({
        name: v.name || 'Talking portrait',
        image_url: publicUrl(inp.image, v.imageUrl),
        audio_url: publicUrl(inp.audio, v.audioUrl),
        product_version: v.product_version,
        prompt: v.product_version === 'v1' ? v.prompt || 'natural head movement' : v.prompt || undefined,
        negative_prompt: v.product_version === 'v1' ? v.negative_prompt : undefined,
        duration: Number(v.duration),
      }),
    };
  },
  compile({ v, inp }) {
    return { kind: 'image', value: inp.image?.url || v.imageUrl || '', text: v.prompt || '' };
  },
  async simulate({ v, inp }) {
    await sleep(simLatency('video'));
    return simResult('video', {
      title: v.name || 'Talking portrait',
      meta: [v.product_version || 'v2', `${v.duration}s`, ctxLabel(inp)],
      seed: hash(v.name + String(v.duration)),
      duration: Number(v.duration) || 8,
    });
  },
  summary: ({ v }) => `${v.product_version || 'v2'} · ${v.duration || 8}s of audio → lip-sync`,
};

function ctxLabel(inp) {
  if (inp.audio?.url) return 'audio wired';
  if (inp.image?.url) return 'portrait wired';
  return 'no media wired';
}

export const talkingVideo = {
  type: 'talking-video',
  title: 'Talking video',
  short: 'Lip-sync',
  badge: 'TV',
  cat: 'face',
  group: 'Avatars & faces',
  live: true,
  detailKey: 'talkingVideo',
  about: 'Re-lip-sync an existing video to new audio. Billing follows audio duration, capped at 120s.',
  cite: '/v1/talkingVideo/start',
  inputs: [
    { id: 'video', label: 'Source video', type: 'video' },
    { id: 'audio', label: 'New audio', type: 'audio' },
  ],
  outputs: [
    { id: 'video', label: 'Video', type: 'video' },
    { id: 'raw', label: 'Task JSON', type: 'json' },
  ],
  fields: [
    f('name', 'Task name', 'text', 'Lip-sync pass', {}),
    f('videoUrl', 'Source video URL', 'url', '', {}),
    f('audioUrl', 'Audio URL', 'url', '', {}),
    f('prompt', 'Prompt', 'text', 'same performance, new audio', {}),
    f('negative_prompt', 'Negative', 'text', 'warped jaw, drifting eyes, extra teeth', {}),
    f('duration', 'Fallback duration (s)', 'number', 8, { min: 1, max: 300, step: 1 }),
  ],
  gates(ctx) {
    return [
      ...mediaGate2(ctx, [
        { field: 'videoUrl', port: 'video', key: 'video', label: 'Source video' },
        { field: 'audioUrl', port: 'audio', key: 'audio', label: 'New audio' },
      ]),
      bannedOn(ctx.v.prompt || ''),
    ];
  },
  buildRequest(v, inp) {
    return {
      method: 'POST',
      path: '/v1/talkingVideo/start',
      body: cleanObject({
        name: v.name || 'Lip-sync pass',
        video_url: publicUrl(inp.video, v.videoUrl),
        audio_url: publicUrl(inp.audio, v.audioUrl),
        prompt: v.prompt,
        negative_prompt: v.negative_prompt,
        duration: Number(v.duration),
      }),
    };
  },
  compile: ({ inp }) => ({ kind: 'video', value: inp.video?.url || '', text: '' }),
  async simulate({ v, inp }) {
    await sleep(simLatency('video'));
    return simResult('video', {
      title: v.name || 'Lip-sync pass',
      meta: ['lip-sync', `${v.duration}s`, inp.audio?.url ? 'audio wired' : 'no audio'],
      seed: hash(v.name),
      duration: Number(v.duration) || 8,
    });
  },
  summary: ({ v }) => `re-sync · ${v.duration || 8}s audio`,
};

export const aiAvatar = {
  type: 'ai-avatar',
  title: 'AI avatar',
  short: 'AI avatar',
  badge: 'AV',
  cat: 'face',
  group: 'Avatars & faces',
  live: true,
  detailKey: 'avatar',
  about:
    'System or trained avatar speaks an audio source. Needs anchor_id (from A2E → Avatars) and anchor_type 0 (system) or 1 (custom).',
  cite: '/v1/video/generate',
  inputs: [
    { id: 'audio', label: 'Audio', type: 'audio' },
    { id: 'image', label: 'Background', type: 'image', optional: true },
  ],
  outputs: [
    { id: 'video', label: 'Video', type: 'video' },
    { id: 'raw', label: 'Task JSON', type: 'json' },
  ],
  fields: [
    f('title', 'Title', 'text', 'Avatar take', {}),
    f('audioUrl', 'Audio URL', 'url', '', {}),
    f('anchor_id', 'Avatar id', 'text', '', { placeholder: 'Mongo ObjectId from your avatar list' }),
    f('anchor_type', 'Avatar type', 'select', '0', { options: [['0', '0 · system'], ['1', '1 · custom']] }),
    f('resolution', 'Resolution (height)', 'number', 1080, { min: 360, max: 2160, step: 120 }),
    f('isSkipRs', 'Skip resolution scaling', 'toggle', false),
  ],
  gates(ctx) {
    return [
      ...mediaGate2(ctx, [{ field: 'audioUrl', port: 'audio', key: 'audio', label: 'Audio' }]),
      g('anchor', 'Avatar id set', words(ctx.v.anchor_id) > 0, 'Without anchor_id A2E rejects the request (400).'),
    ];
  },
  buildRequest(v, inp) {
    return {
      method: 'POST',
      path: '/v1/video/generate',
      body: cleanObject({
        title: (v.title || 'Avatar take').slice(0, 40),
        audioSrc: publicUrl(inp.audio, v.audioUrl),
        anchor_id: v.anchor_id || '',
        anchor_type: Number(v.anchor_type),
        resolution: Number(v.resolution),
        isSkipRs: Boolean(v.isSkipRs),
      }),
    };
  },
  compile: ({ v }) => ({ kind: 'prompt', value: `Avatar ${v.anchor_id || 'unset'} speaks the wired audio.`, text: '' }),
  async simulate({ v }) {
    await sleep(simLatency('video'));
    return simResult('video', { title: v.title || 'Avatar take', meta: ['avatar', `anchor ${v.anchor_id || '—'}`, `${v.resolution}p`], seed: hash(v.title) });
  },
  summary: ({ v }) => `avatar ${v.anchor_id || 'no anchor'} · ${v.resolution}p`,
};

export const faceSwap = {
  type: 'face-swap',
  title: 'Face swap',
  short: 'Face swap',
  badge: 'FS',
  cat: 'face',
  group: 'Avatars & faces',
  live: true,
  detailKey: 'faceSwap',
  about: 'Swap a face onto an image or video with identity-preserving blending. v2 is image-only.',
  cite: '/v1/userFaceSwapTask/add',
  inputs: [
    { id: 'video', label: 'Target', type: 'video' },
    { id: 'image', label: 'Target image', type: 'image', optional: true },
    { id: 'face', label: 'Face', type: 'image' },
  ],
  outputs: [
    { id: 'video', label: 'Result', type: 'video' },
    { id: 'raw', label: 'Task JSON', type: 'json' },
  ],
  fields: [
    f('name', 'Task name', 'text', 'Face swap', {}),
    f('videoUrl', 'Target URL', 'url', '', { placeholder: 'image or video' }),
    f('faceUrl', 'Face image URL', 'url', '', {}),
    f('model_version', 'Model', 'select', 'v1', { options: opts(['v1', 'v2']) }),
  ],
  gates(ctx) {
    const target =
      ctx.inp.video?.url || ctx.inp.image?.url || (ctx.inp.video ? String(ctx.inp.video) : '') || ctx.v.videoUrl;
    const face = ctx.inp.face?.url || ctx.v.faceUrl;
    const out = [
      g('target', 'Target supplied', Boolean(target), 'Point the swap at an image or video.'),
      g('face', 'Face supplied', Boolean(face), 'No face, no swap.'),
    ];
    if (ctx.mode === 'live') {
      for (const [l, u] of [['Target', target], ['Face', face]]) {
        if (u && !checkPublicUrl(u).ok) out.push(g(`${l}-url`, `${l} is a public URL`, false, checkPublicUrl(u).why));
      }
    }
    return out;
  },
  buildRequest(v, inp) {
    return {
      method: 'POST',
      path: '/v1/userFaceSwapTask/add',
      body: cleanObject({
        name: v.name || 'Face swap',
        video_url: publicUrl(inp.video, '') || publicUrl(inp.image, '') || publicUrl(null, v.videoUrl),
        face_url: publicUrl(inp.face, v.faceUrl),
        model_version: v.model_version,
      }),
    };
  },
  compile: ({ v }) => ({ kind: 'video', value: v.videoUrl || '', text: '' }),
  async simulate({ v }) {
    await sleep(simLatency('video'));
    return simResult('video', { title: v.name || 'Face swap', meta: ['swap', v.model_version || 'v1'], seed: hash(v.name) });
  },
  summary: ({ v }) => `${v.model_version || 'v1'} swap`,
};

export const motionTransfer = {
  type: 'motion-transfer',
  title: 'Motion transfer',
  short: 'Motion',
  badge: 'MT',
  cat: 'face',
  group: 'Avatars & faces',
  live: true,
  detailKey: 'motionTransfer',
  about: 'Drive a still subject’s body from a reference video, preserving its appearance and background.',
  cite: '/v1/motionTransfer/start',
  inputs: [
    { id: 'image', label: 'Subject', type: 'image' },
    { id: 'video', label: 'Motion source', type: 'video' },
  ],
  outputs: [
    { id: 'video', label: 'Video', type: 'video' },
    { id: 'raw', label: 'Task JSON', type: 'json' },
  ],
  fields: [
    f('name', 'Task name', 'text', 'Motion transfer', {}),
    f('imageUrl', 'Subject image URL', 'url', '', {}),
    f('videoUrl', 'Motion video URL', 'url', '', {}),
    f('positive_prompt', 'Positive prompt', 'text', 'natural pose transition, smooth movement', {}),
    f('negative_prompt', 'Negative', 'text', 'blurry, distorted limbs, unnatural poses', {}),
    f('timeout', 'Timeout (s)', 'number', 300, { min: 60, max: 900, step: 30 }),
  ],
  gates(ctx) {
    return mediaGate2(ctx, [
      { field: 'imageUrl', port: 'image', key: 'subject', label: 'Subject' },
      { field: 'videoUrl', port: 'video', key: 'motion', label: 'Motion source' },
    ]);
  },
  buildRequest(v, inp) {
    return {
      method: 'POST',
      path: '/v1/motionTransfer/start',
      body: cleanObject({
        name: v.name || 'Motion transfer',
        image_url: publicUrl(inp.image, v.imageUrl),
        video_url: publicUrl(inp.video, v.videoUrl),
        positive_prompt: v.positive_prompt,
        negative_prompt: v.negative_prompt,
        timeout: Number(v.timeout),
      }),
    };
  },
  compile: ({ inp }) => ({ kind: 'image', value: inp.image?.url || '', text: '' }),
  async simulate({ v }) {
    await sleep(simLatency('video'));
    return simResult('video', { title: v.name || 'Motion transfer', meta: ['motion', 'video→image'], seed: hash(v.name) });
  },
  summary: ({ v }) => `motion → ${v.imageUrl ? 'image set' : 'no subject'}`,
};

/* ── utility nodes ─────────────────────────────────────────────────────── */

export const upscale = {
  type: 'upscale',
  title: 'AI upscale',
  short: 'Upscale',
  badge: 'UP',
  cat: 'util',
  group: 'Utility',
  live: true,
  detailKey: 'upscale',
  about: 'Upscale an image or video. v1 handles both (video capped at 15s); v2 is video up to 60s, kie_image is image up to 8×.',
  cite: '/v1/userUpscale/start',
  inputs: [{ id: 'media', label: 'Media', type: 'media' }],
  outputs: [
    { id: 'media', label: 'Upscaled', type: 'media' },
    { id: 'raw', label: 'Task JSON', type: 'json' },
  ],
  fields: [
    f('name', 'Task name', 'text', 'Upscale', {}),
    f('source_url', 'Source URL', 'url', '', {}),
    f('model_version', 'Model', 'select', 'v1', { options: opts(['v1', 'v2', 'kie_image']) }),
    f('upscale_factor', 'Image factor', 'select', '2', { options: opts(['1', '2', '4', '8']) }),
    f('mediakit_resolution', 'Video tier', 'select', '1080p', { options: opts(['1080p', '2k', '4k']) }),
  ],
  gates(ctx) {
    const src = ctx.inp.media?.url || ctx.v.source_url;
    if (!src) return [skip('source', 'Source supplied', 'Nothing wired yet — upscale waits for media.')];
    if (ctx.mode === 'live' && !checkPublicUrl(src).ok)
      return [g('source-url', 'Source is a public URL', false, checkPublicUrl(src).why)];
    return [g('source', 'Source supplied', true)];
  },
  buildRequest(v, inp) {
    const isVideo = (inp.media?.kind || '').includes('video') || /\.(mp4|mov|webm)/i.test(inp.media?.url || v.source_url || '');
    return {
      method: 'POST',
      path: '/v1/userUpscale/start',
      body: cleanObject({
        name: v.name || 'Upscale',
        source_url: publicUrl(inp.media, v.source_url),
        model_version: v.model_version,
        upscale_factor: v.model_version === 'kie_image' ? Number(v.upscale_factor) : undefined,
        mediakit_resolution: isVideo && v.model_version === 'v2' ? v.mediakit_resolution : undefined,
      }),
    };
  },
  compile: ({ inp, v }) => ({ kind: 'media', value: inp.media || { url: v.source_url }, text: '' }),
  async simulate({ v, inp }) {
    await sleep(simLatency('media'));
    const src = publicUrl(inp.media, v.source_url);
    return simResult(inp.media?.kind || 'image', {
      title: v.name || 'Upscale',
      meta: [v.model_version || 'v1', v.model_version === 'kie_image' ? `${v.upscale_factor}×` : v.mediakit_resolution],
      seed: hash(String(src) + 'up'),
    });
  },
  summary: ({ v, inp }) => `${v.model_version || 'v1'} · ${inp.media?.kind || 'media'}`,
};

export const rawRequest = {
  type: 'raw',
  title: 'Raw request',
  short: 'Raw',
  badge: 'API',
  cat: 'util',
  group: 'Utility',
  live: true,
  about:
    'Any documented A2E endpoint the canvas does not model yet. Compiles to the exact HTTP call and polls nothing — read the response in the inspector.',
  cite: 'video.a2e.ai/dev',
  direct: true,
  inputs: [{ id: 'in', label: 'Upstream', type: 'media', optional: true }],
  outputs: [{ id: 'raw', label: 'Response', type: 'json' }],
  fields: [
    f('method', 'Method', 'select', 'POST', { options: opts(['POST', 'GET', 'PUT', 'DELETE']) }),
    f('path', 'Path', 'text', '/v1/', { placeholder: '/v1/…' }),
    f('body', 'JSON body', 'textarea', '{\n  \n}', { tall: true }),
    f('taskId', 'Poll task id (optional)', 'text', '', { hint: 'If this returns a task, put its _id here to poll.' }),
  ],
  gates() {
    return [skip('craft', 'Craft gates', 'Raw requests bypass the dramaturgy layer by design.')];
  },
  buildRequest(v) {
    let body;
    try {
      body = v.body && v.body.trim() ? JSON.parse(v.body) : undefined;
    } catch {
      body = undefined;
    }
    return { method: v.method || 'POST', path: v.path || '/v1/', body };
  },
  compile({ v }) {
    let parsed = null;
    try {
      parsed = JSON.parse(v.body || '{}');
    } catch {
      parsed = { invalidJson: true };
    }
    return { kind: 'json', value: parsed, text: v.body || '' };
  },
  simulate: async () => {
    await sleep(200);
    return { kind: 'json', value: { note: 'simulation — raw requests are not simulated' }, meta: [] };
  },
  summary: ({ v }) => `${v.method || 'POST'} ${v.path || '/v1/'}`,
};

/* ── registry ──────────────────────────────────────────────────────────── */

export const A2E_NODES = [
  stillNano,
  stillGpt,
  stillKling,
  videoKling,
  videoVeo,
  videoSeedance,
  videoWan,
  videoA2E,
  videoR2V,
  audioTts,
  audioSeed,
  audioMusic,
  audioClone,
  talkingPhoto,
  talkingVideo,
  aiAvatar,
  faceSwap,
  motionTransfer,
  upscale,
  rawRequest,
];

/**
 * The full documented catalog, so nothing in A2E is unreachable: entries the
 * canvas models insert their node, the rest insert a prefilled Raw request.
 */
export const CATALOG = [
  ['AI Avatar Video', '/v1/video/generate', 'ai-avatar'],
  ['Text to Speech', '/v1/video/send_tts', 'audio-tts'],
  ['Voice Clone', '/v1/userVoice/training', 'audio-clone'],
  ['Seed Audio', '/v1/seedAudio/generate', 'audio-seed'],
  ['Suno Music', '/v1/suno/start', 'audio-music'],
  ['Text to Image', '/v1/userText2Image/start', null],
  ['Nano Banana', '/v1/userNanoBanana/start', 'still-nano'],
  ['GPT Image', '/v1/userGptImage/start', 'still-gpt'],
  ['Kling Image', '/v1/userKlingImage/start', 'still-kling'],
  ['Kling Video', '/v1/klingVideo/start', 'video-kling'],
  ['Kling Omni', '/v1/klingOmni/start', null],
  ['Veo Video', '/v1/veoVideo/start', 'video-veo'],
  ['Seedance 2.x Video', '/v1/seedance2Video/start', 'video-seedance'],
  ['Wan Video', '/v1/userWan25/start', 'video-wan'],
  ['Wan 3.0 Video', '/v1/userWan3/start', null],
  ['Reference to Video (Wan R2V)', '/v1/userWan26R2V/start', 'video-r2v'],
  ['Image to Video', '/v1/userImage2Video/start', 'video-a2e'],
  ['Talking Photo', '/v1/talkingPhoto/start', 'talking-photo'],
  ['Talking Video', '/v1/talkingVideo/start', 'talking-video'],
  ['Face Swap', '/v1/userFaceSwapTask/add', 'face-swap'],
  ['Head Swap', '/v1/headSwap/start', null],
  ['Actor Swap', '/v1/userActorSwap/start', null],
  ['Motion Transfer', '/v1/motionTransfer/start', 'motion-transfer'],
  ['Virtual Try-On', '/v1/virtualTryOn/start', null],
  ['Product Avatar', '/v1/productAvatar/start', null],
  ['AI Upscale', '/v1/userUpscale/start', 'upscale'],
  ['Caption Removal', '/v1/userCaptionRemoval/start', null],
  ['Video to Audio', '/v1/videoToAudio/start', null],
  ['Photobook', '/v1/userPhotoBook/start', null],
];
