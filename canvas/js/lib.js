/**
 * lib.js — small shared helpers: ids, hashing, formatting, the banned-words
 * list from the video skill, deterministic simulated media, and the gate
 * object shape every craft node returns.
 */

/* ── identity ───────────────────────────────────────────────────────────── */

let seq = 0;
export const uid = (prefix = 'n') =>
  `${prefix}_${Date.now().toString(36)}${(seq++).toString(36)}${Math.random()
    .toString(36)
    .slice(2, 6)}`;

export function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export const debounce = (fn, ms = 300) => {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
};

/* ── text ──────────────────────────────────────────────────────────────── */

export const esc = (s = '') =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const words = (s = '') => String(s).trim().split(/\s+/).filter(Boolean).length;

export const truncate = (s = '', n = 120) =>
  s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s;

/**
 * The banned list from video/references/dramaturgy.md §2 — each word is a
 * placeholder for a detail the writer failed to invent. Kept as one list so
 * the Prompt lab, Storyboard and Still prompt gates agree.
 */
export const BANNED = [
  'cinematic',
  'epic',
  'stunning',
  'masterpiece',
  'amazing',
  'beautiful lighting',
  'dynamic camera',
  'ultra realistic',
  'hyper realistic',
  '4k',
  '8k',
  'high quality',
  'professional photo',
  'award winning',
  'breathtaking',
  'intense moment',
  'powerful scene',
];

const BANNED_RE = new RegExp(
  `\\b(${BANNED.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\b`,
  'gi'
);

export function findBanned(text = '') {
  const hits = new Set();
  const m = String(text).match(BANNED_RE);
  if (m) m.forEach((h) => hits.add(h.toLowerCase()));
  return [...hits];
}

/** Emotion words that do not render without a body doing something. */
export const EMOTION_ONLY = /\b(he|she|they|the (man|woman|boy|girl|hero))\s+(is|are|was|looks?|seems?)\s+(sad|angry|afraid|scared|happy|lonely|anxious|nervous|upset|furious|devastated|excited|guilty|ashamed|proud|tired|exhausted)\b/i;

/** Body micro-actions a camera could actually record. */
export const BODY_VERBS =
  /\b(jaw|knuckle|lip|eye|shoulder|hand|finger|thumb|palm|wrist|neck|throat|breath|swallow|blink|clench|tighten|whiten|press|grip|curl|drop|lift|lower|raise|turn|step|walk|run|sit|stand|lean|reach|pull|push|open|close|set|place|pick|put|drop|wipe|rub|shake|nod|freeze|halt|stare|look away|flinch|tremble|shiver|sweat|gasp|exhale|inhale|sigh)\w*/i;

/** Environmental pressure — a physical fact about the space. */
export const ENV_PRESSURE =
  /\b(light|lamp|neon|shadow|rain|snow|fog|steam|smoke|dust|wind|wet|damp|cold|heat|window|corridor|door|mirror|glass|asphalt|concrete|tile|wall|ceiling|fluorescent|flicker|street|kitchen|bathroom|elevator|car|train|room|floor|puddle|frost|condensation|breath fog|silence|hum|buzz|tick)\w*/i;

/** Sound / motif anchors. */
export const SOUND_MOTIF =
  /\b(sound|noise|silence|hum|buzz|tick|click|clack|ring|beep|static|crack|snap|thud|bang|slam|footstep|heartbeat|breath|whisper|echo|drip|sizzle|growl|rattle|chime|siren|music|sting|motif|reflection|reflected)\w*/i;

/**
 * Three-detail heuristic. It cannot judge art, but it reliably catches the
 * laziest prompts: no body, no environment, no sound, or a bare emotion.
 */
export function threeDetails(text = '') {
  const t = String(text);
  return {
    environment: ENV_PRESSURE.test(t),
    body: BODY_VERBS.test(t),
    anchor: SOUND_MOTIF.test(t),
    emotionNamed: EMOTION_ONLY.test(t),
  };
}

export function threeDetailReport(text = '') {
  const d = threeDetails(text);
  const missing = [];
  if (!d.environment) missing.push('environmental pressure');
  if (!d.body) missing.push('physical micro-action');
  if (!d.anchor) missing.push('sound / motif anchor');
  const pass = missing.length === 0 && !d.emotionNamed;
  if (d.emotionNamed) missing.unshift('an emotion named without a body');
  return { pass, missing, raw: d };
}

/* ── gates ─────────────────────────────────────────────────────────────── */

/** g(id, label, pass, detail) — detail explains the failure in plain words. */
export const g = (id, label, pass, detail = '') => ({
  id,
  label,
  pass: Boolean(pass),
  detail: pass ? '' : detail,
});

/** A gate that does not apply here — shown greyed, never counted. */
export const skip = (id, label, why = '') => ({
  id,
  label,
  pass: true,
  skipped: true,
  detail: why,
});

export function gateScore(gates = []) {
  const live = gates.filter((x) => !x.skipped);
  return { pass: live.filter((x) => x.pass).length, total: live.length };
}

/* ── simulation ────────────────────────────────────────────────────────── */

const RATIO_DIMS = {
  '16:9': [640, 360],
  '9:16': [360, 640],
  '1:1': [480, 480],
  '4:3': [640, 480],
  '3:4': [480, 640],
  '21:9': [720, 309],
  '2:3': [440, 660],
  '3:2': [660, 440],
  '4:5': [448, 560],
  '5:4': [560, 448],
  auto: [560, 420],
};

export const dimsFor = (ratio = '16:9') => RATIO_DIMS[ratio] || RATIO_DIMS['16:9'];

const HUES = [28, 42, 190, 164, 212, 8, 96];

function svgUrl(svg) {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/**
 * A local fake render: film-slate ticks, a model label, a deterministic
 * gradient, and a waveform for audio. Clearly marked SIM so nobody mistakes
 * it for an A2E result.
 */
export function slate({ kind = 'image', title = '', meta = [], ratio = '16:9', seed = 0, duration = 0 }) {
  const [w, h] = dimsFor(ratio);
  const hue = HUES[seed % HUES.length];
  const hue2 = HUES[(seed >> 3) % HUES.length];
  const id = `g${seed % 997}`;
  const isAudio = kind === 'audio';
  const isVideo = kind === 'video';

  const bars = isAudio
    ? Array.from({ length: 48 }, (_, i) => {
        const v = (Math.sin(i * 0.7 + seed) + Math.sin(i * 1.9 + seed * 0.3)) / 2;
        return 0.15 + Math.abs(v) * 0.75;
      })
        .map((v, i) => {
          const bh = Math.round(v * h * 0.42);
          const x = 40 + i * ((w - 80) / 48);
          return `<rect x="${x.toFixed(1)}" y="${((h - bh) / 2).toFixed(1)}" width="${(
            (w - 80) / 48 -
            3
          ).toFixed(1)}" height="${bh}" rx="2" fill="url(#wv)" opacity="${(0.45 + v * 0.55).toFixed(2)}"/>`;
        })
        .join('')
    : '';

  const play = isVideo
    ? `<g opacity=".92"><circle cx="${w / 2}" cy="${h / 2}" r="${Math.min(w, h) * 0.1}" fill="rgba(0,0,0,.45)" stroke="rgba(255,255,255,.55)"/><path d="M${w / 2 - 7} ${h / 2 - 12}l22 12-22 12z" fill="#fff"/></g>`
    : '';

  const ticks = `
    <path d="M16 16h26M16 16v26M${w - 16} 16h-26M${w - 16} 16v26M16 ${h - 16}h26M16 ${h - 16}v-26M${w - 16} ${h - 16}h-26M${w - 16} ${h - 16}v-26" stroke="rgba(255,255,255,.28)" stroke-width="1.5" fill="none"/>`;

  const metaLine = meta.filter(Boolean).join('  ·  ');

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
  <defs>
    <linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="hsl(${hue} 38% 16%)"/>
      <stop offset=".55" stop-color="hsl(${hue2} 30% 11%)"/>
      <stop offset="1" stop-color="hsl(${hue} 24% 7%)"/>
    </linearGradient>
    <linearGradient id="wv" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#8fe3d8"/><stop offset="1" stop-color="#3d8b84"/>
    </linearGradient>
  </defs>
  <rect width="${w}" height="${h}" fill="url(#${id})"/>
  ${ticks}
  ${isAudio ? bars + play : play}
  <text x="24" y="${h - 44}" fill="rgba(255,255,255,.9)" font-family="ui-monospace,Menlo,monospace" font-size="${Math.max(
    11,
    Math.round(w * 0.026)
  )}" letter-spacing="1.2">${escText(title).toUpperCase()}</text>
  <text x="24" y="${h - 26}" fill="rgba(255,255,255,.52)" font-family="ui-monospace,Menlo,monospace" font-size="${Math.max(
    9,
    Math.round(w * 0.019)
  )}">${escText(metaLine)}</text>
  <g font-family="ui-monospace,Menlo,monospace">
    <rect x="${w - 76}" y="22" width="54" height="17" rx="3" fill="rgba(245,185,66,.16)" stroke="rgba(245,185,66,.5)"/>
    <text x="${w - 49}" y="34" text-anchor="middle" fill="#f5b942" font-size="9" letter-spacing="1.4">SIM</text>
  </g>
  ${duration ? `<text x="${w - 24}" y="${h - 26}" text-anchor="end" fill="rgba(255,255,255,.5)" font-family="ui-monospace,Menlo,monospace" font-size="10">${duration}s</text>` : ''}
</svg>`;
  return svgUrl(svg);
}

function escText(s = '') {
  return String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
}

export const simLatency = (kind) =>
  ({ image: 900, video: 1500, audio: 650, json: 260, media: 1100 }[kind] || 500) +
  Math.round(Math.random() * 500);

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ── misc ──────────────────────────────────────────────────────────────── */

export const nowTime = () =>
  new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

export const nowISO = () => new Date().toISOString();

export function copy(text) {
  if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.append(ta);
  ta.select();
  document.execCommand('copy');
  ta.remove();
  return Promise.resolve();
}

export function download(filename, text, type = 'application/json') {
  const blob = new Blob([text], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

/** Node values → resolved inputs. Keeps `undefined` out of copy-paste JSON. */
export function cleanObject(o) {
  return Object.fromEntries(
    Object.entries(o).filter(([, v]) => v !== '' && v !== null && v !== undefined)
  );
}

export function coerceList(v) {
  if (Array.isArray(v)) return v.filter(Boolean);
  return String(v || '')
    .split(/[\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}
