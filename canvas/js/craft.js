/**
 * craft.js — nodes that hold the visual-skills craft rules.
 *
 * These nodes make no API calls. They produce the text/JSON that the model
 * nodes consume, and they are the only place the dramaturgy gates live:
 *
 *   scene formula   → scene-brief
 *   details law     → storyboard, prompt-lab
 *   rhythm ladder   → storyboard
 *   five anchors    → scene-brief
 *   final image     → prompt-lab, storyboard
 *   banned words    → every prompt-producing node
 *
 * Rule text is quoted from video/references/dramaturgy.md so the UI can cite
 * the exact clause it is enforcing.
 */

import {
  g,
  skip,
  words,
  findBanned,
  threeDetailReport,
  truncate,
  esc,
  hash,
  slate,
  SOUND_MOTIF,
  ENV_PRESSURE,
} from './lib.js';

const f = (id, label, type, def, extra = {}) => ({ id, label, type, default: def, ...extra });

/* ── shared gate helpers ───────────────────────────────────────────────── */

export const bannedGate = (text) => {
  const hits = findBanned(text);
  return g(
    'banned',
    'No banned words',
    hits.length === 0,
    hits.length ? `Replace: ${hits.join(', ')}. Each is a placeholder for a missing detail (§2).` : ''
  );
};

export const detailsGate = (text, label = 'Three details per shot') => {
  const r = threeDetailReport(text);
  return g(
    'details',
    label,
    r.pass,
    r.missing.length ? `Missing ${r.missing.join(', ')} — emotion names do not render, bodies do.` : ''
  );
};

export const finalImageGate = (text, explicit = '') => {
  const has = Boolean((explicit || '').trim()) || /final image\s*[:\-—]/i.test(text || '');
  return g('final-image', 'Final image named', has, 'U11: the last visible moment must be written down, not discovered by the model.');
};

const cameraGate = (camera = '', reason = '') =>
  g(
    'camera',
    'Camera move motivated',
    Boolean(camera) && (camera === 'static' || Boolean(reason?.trim())),
    'Fincher: every move answers "what changed?" — write the reason or lock the camera.'
  );

/* ── rhythm ladder (§12) ───────────────────────────────────────────────── */

export const RHYTHMS = {
  'slow-burn': {
    label: 'Slow-burn drama',
    ladder: '4s, 4s, 3s, 2s, 1s, pause, 2s',
    hint: 'Long → shorter → shorter → pause → resolve.',
  },
  commercial: {
    label: 'Commercial product arc',
    ladder: '3s, 2s, 1.5s, 1s, 0.5s (macro), 2s (hero)',
    hint: 'Descend into the macro, then hold the hero shot.',
  },
  anxiety: {
    label: 'Anxiety build',
    ladder: '2s, 1s, 1s, 0.5s, 0.5s, 0.3s, pause, 1s',
    hint: 'Halve the shots; never cut the pause.',
  },
  impact: {
    label: 'Impact scene',
    ladder: 'pause, 0.2s (flash), 2s (aftermath)',
    hint: 'Stillness is the payoff, not more speed.',
  },
};

/* ── storyboard parsing ────────────────────────────────────────────────── */

/**
 * Line format:
 *   <time or duration> | <frame · lens · camera> | <action: environment, body, sound>
 * e.g.  0.0-1.6 | wide · 24mm · static | Dark kitchen. Hand on fridge door, not opening it. Clock ticks.
 */
export function parseShots(text = '') {
  return String(text)
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line, i) => {
      const parts = line.split('|').map((p) => p.trim());
      const [time = '', frame = '', ...rest] = parts;
      const body = (rest.length ? rest.join(' | ') : parts.slice(2).join(' ')) || '';
      const m = String(time).match(/(\d+(?:\.\d+)?)\s*(?:-|–|to)\s*(\d+(?:\.\d+)?)/);
      const dur = m ? Number(m[2]) - Number(m[1]) : Number(String(time).replace(/[^\d.]/g, '')) || 0;
      return { id: String(i + 1).padStart(2, '0'), time, frame, body, dur, raw: line };
    });
}

const shotTableHtml = (shots) => {
  if (!shots.length) return '';
  const rows = shots
    .slice(0, 8)
    .map(
      (s) => `<div class="shot-row">
        <span class="s-id">${esc(s.id)}</span>
        <span class="s-time">${esc(s.time || '—')}</span>
        <span class="s-frame">${esc(truncate(s.frame || '—', 26))}</span>
        <span class="s-body">${esc(truncate(s.body, 90))}</span>
      </div>`
    )
    .join('');
  return `<div class="shot-table">${rows}${
    shots.length > 8 ? `<div class="shot-more">+${shots.length - 8} more</div>` : ''
  }</div>`;
};

/* ── scene-brief ───────────────────────────────────────────────────────── */

export const sceneBrief = {
  type: 'scene-brief',
  title: 'Scene formula',
  short: 'Scene formula',
  cat: 'craft',
  badge: 'SF',
  about:
    'The five elements (desire, obstacle, geometry, gaze, rhythm) and five anchors (emotion, motif, object, break, final image) named in text before a prompt exists.',
  cite: 'dramaturgy.md §1, §13',
  inputs: [],
  outputs: [
    { id: 'brief', label: 'Brief', type: 'json' },
    { id: 'text', label: 'Brief text', type: 'prompt' },
  ],
  fields: [
    f('emotion', 'Main emotion', 'text', 'Guilt', { hint: 'One emotion for the whole piece (§13).' }),
    f('desire', 'Desire — what does the hero want right now', 'textarea', '', {
      rows: 2,
      placeholder: 'To get through the night without reading the message.',
    }),
    f('obstacle', 'Obstacle', 'textarea', '', { rows: 2, placeholder: 'The phone is face-up and the screen keeps lighting the ceiling.' }),
    f('geometry', 'Space geometry', 'textarea', '', {
      rows: 2,
      placeholder: 'Bed left of frame, phone on the nightstand at frame right, door out of view.',
    }),
    f('gaze', 'Controlled gaze', 'text', '', { placeholder: 'The phone screen. Always the phone screen.' }),
    f('rhythm', 'Editing rhythm', 'select', 'slow-burn', { options: Object.entries(RHYTHMS).map(([v, x]) => [v, x.label]) }),
    f('motif', 'Visual motif', 'text', '', { placeholder: 'Harness light from passing cars crossing his face' }),
    f('object', 'Anchor object', 'text', '', { placeholder: 'The phone with one unread message' }),
    f('break', 'The break', 'text', '', { placeholder: 'He reads it and types nothing back' }),
    f('finalImage', 'Final image', 'text', '', { placeholder: 'His face reflected in the black screen, car light gone' }),
  ],
  gates({ v }) {
    const formula = ['desire', 'obstacle', 'geometry', 'gaze'];
    const missing = formula.filter((k) => words(v[k]) < 2);
    const anchors = ['emotion', 'motif', 'object', 'break', 'finalImage'];
    const missingAnchors = anchors.filter((k) => words(v[k]) < 1);
    return [
      g(
        'formula',
        'Scene formula complete',
        missing.length === 0,
        missing.length ? `Name ${missing.join(', ')} in a sentence — decoration is not a scene.` : ''
      ),
      g(
        'anchors',
        'Five anchors named',
        missingAnchors.length === 0,
        missingAnchors.length ? `Missing ${missingAnchors.join(', ')}. Commit to exactly five (§13).` : ''
      ),
      bannedGate(Object.values(v).join(' ')),
    ];
  },
  buildRequest: () => null,
  compile({ v }) {
    const r = RHYTHMS[v.rhythm] || RHYTHMS['slow-burn'];
    return {
      kind: 'json',
      value: {
        emotion: v.emotion,
        formula: { desire: v.desire, obstacle: v.obstacle, geometry: v.geometry, gaze: v.gaze, rhythm: r.label },
        anchors: { motif: v.motif, object: v.object, break: v.break, finalImage: v.finalImage },
      },
      text: [
        `Emotion: ${v.emotion}.` ,
        `Desire: ${v.desire}`,
        `Obstacle: ${v.obstacle}`,
        `Geometry: ${v.geometry}`,
        `Gaze: ${v.gaze}`,
        `Rhythm: ${r.label} — ${r.ladder}.`,
        `Motif: ${v.motif}. Object: ${v.object}. Break: ${v.break}.`,
        `Final image: ${v.finalImage}.`,
      ]
        .filter((l) => !/\:\s*\.?$/.test(l))
        .join('\n'),
    };
  },
  summary: ({ v }) => `${v.emotion || 'No emotion'} · ${truncate(v.object || 'no anchor object', 46)}`,
};

/* ── storyboard ────────────────────────────────────────────────────────── */

export const storyboard = {
  type: 'storyboard',
  title: 'Storyboard',
  short: 'Storyboard',
  cat: 'craft',
  badge: 'SB',
  about:
    'Shot cards on a rhythm ladder. Each line is time | frame · lens · camera | action with an environmental pressure, a body micro-action and a sound or motif.',
  cite: 'dramaturgy.md §10–§12',
  inputs: [{ id: 'brief', label: 'Brief', type: 'json' }],
  outputs: [
    { id: 'shots', label: 'Shot list', type: 'json' },
    { id: 'prompt', label: 'Clip prompts', type: 'prompt' },
  ],
  fields: [
    f(
      'lines',
      'Shots — one per line',
      'textarea',
      `0.0-1.6 | wide · 24mm · static | Dark kitchen. One hand on the fridge door, not opening it. Wall clock ticks.\n1.6-3.4 | medium · 50mm · push-in | He sees the shelf is empty. Cold blue light, jaw sets. One stomach growl.\n3.4-5.0 | macro · 100mm · static | Two fingers close on the last sausage. Door swings, light dies on his face.`,
      {
        rows: 8,
        tall: true,
        hint: 'time | frame · lens · camera | action + environment + body + sound',
      }
    ),
    f('rhythm', 'Rhythm ladder', 'select', 'slow-burn', {
      options: Object.entries(RHYTHMS).map(([v, x]) => [v, x.label]),
    }),
    f('finalImage', 'Final image of the piece', 'text', 'Fridge light dying on his face'),
  ],
  gates({ v, inp }) {
    const shots = parseShots(v.lines);
    // A framing-only shot is legal if it has a duration and one detail; the
    // full three-detail standard applies to every shot that carries action.
    const failing = shots.filter((s) => {
      const r = threeDetailReport(s.raw);
      if (!s.body) return !r.environment && !r.anchor; // a framing-only shot still needs one detail
      return !r.pass; // action shots carry all three
    });
    const first = findBanned(v.lines);
    const durations = shots.map((s) => s.dur).filter((d) => d > 0);
    const stepped = durations.length < 3 ? null : durations[durations.length - 1] <= durations[0];
    const briefText = typeof inp.brief === 'object' && inp.brief ? JSON.stringify(inp.brief) : '';
    return [
      g('count', 'At least three shots', shots.length >= 3, 'A single shot is a frame, not a story. Add cuts.'),
      g(
        'details',
        'Three details on every shot',
        shots.length > 0 && failing.length === 0,
        failing.length
          ? `Shots ${failing.map((s) => s.id).join(', ')}: add environmental pressure + body micro-action + sound/motif.`
          : 'Write at least one shot.'
      ),
      g('banned', 'No banned words', first.length === 0, first.length ? `Replace: ${first.join(', ')}.` : ''),
      g(
        'rhythm',
        'Rhythm steps down',
        stepped !== false,
        'Montage is a staircase: long → shorter → shorter → pause → impact. The last shot should not outlive the first.'
      ),
      finalImageGate(v.finalImage, v.finalImage),
      skip('brief', 'Tied to a scene formula', briefText ? '' : 'Wire a Scene formula node to bind anchors to shots.'),
    ];
  },
  buildRequest: () => null,
  compile({ v, inp }) {
    const shots = parseShots(v.lines);
    const r = RHYTHMS[v.rhythm] || RHYTHMS['slow-burn'];
    const brief = typeof inp.brief === 'object' && inp.brief ? inp.brief : null;
    const header = brief
      ? `Emotion: ${brief.emotion}. Object: ${brief.anchors?.object || '—'}.\nFinal image: ${brief.anchors?.finalImage || v.finalImage}.\n\n`
      : `Final image: ${v.finalImage}.\n\n`;
    const clip = (s, i) =>
      `Shot ${i + 1} · ${s.time} · ${s.frame}\n${s.body}`.replace(/\s*\|\s*/g, '\n');
    const prompt = shots.length ? header + shots.map((s, i) => (i ? `\n\nCut · ${s.time} · ${s.frame}\n${s.body}` : clip(s, 0))).join('') : '';
    return {
      kind: 'json',
      value: { shots, rhythm: r, finalImage: v.finalImage, brief },
      text: prompt,
    };
  },
  summary: ({ v }) => {
    const shots = parseShots(v.lines);
    const total = shots.reduce((a, s) => a + (s.dur || 0), 0);
    return `${shots.length} shots${total ? ` · ${total.toFixed(1)}s` : ''} · ${RHYTHMS[v.rhythm]?.label || v.rhythm}`;
  },
  preview: ({ v }) => shotTableHtml(parseShots(v.lines)),
};

/* ── prompt-lab ────────────────────────────────────────────────────────── */

export const PROMPT_TARGETS = {
  kling: { label: 'Kling 3.0', family: 'video' },
  veo: { label: 'Veo 3.1', family: 'video' },
  seedance: { label: 'Seedance 2.5', family: 'video' },
  wan: { label: 'Wan 2.6', family: 'video' },
  nano: { label: 'Nano Banana 2', family: 'image' },
  gpt: { label: 'GPT Image 2.6', family: 'image' },
};

export const promptLab = {
  type: 'prompt-lab',
  title: 'Prompt lab',
  short: 'Prompt lab',
  cat: 'craft',
  badge: 'PL',
  about:
    'Composes a ready-to-copy prompt in the target model’s native structure, and refuses to ship one that fails the details, banned-word, camera-reason or final-image gate.',
  cite: 'universal-rules.md U1–U12 · model files',
  inputs: [
    { id: 'brief', label: 'Brief', type: 'json' },
    { id: 'character', label: 'Character', type: 'prompt' },
  ],
  outputs: [{ id: 'prompt', label: 'Prompt', type: 'prompt' }],
  fields: [
    f('target', 'Target model', 'select', 'kling', { options: Object.entries(PROMPT_TARGETS).map(([v, x]) => [v, x.label]) }),
    f('subject', 'Subject & action', 'textarea', '', { rows: 2, placeholder: 'He sets the phone face-down, then turns it face-up again.' }),
    f('frame', 'Frame · lens', 'text', 'medium · 50mm', { placeholder: 'wide · 24mm / medium · 50mm / macro · 100mm' }),
    f('camera', 'Camera move', 'select', 'static', {
      options: [
        ['static', 'Static'],
        ['push-in', 'Push in'],
        ['pull-out', 'Pull out'],
        ['tracking', 'Tracking'],
        ['handheld', 'Handheld'],
        ['whip-pan', 'Whip pan'],
        ['crane', 'Crane'],
      ],
    }),
    f('reason', 'Movement reason — what changed?', 'text', '', { placeholder: 'The screen lights up; the push starts on the second buzz.' }),
    f('light', 'Light', 'text', '', { placeholder: 'Single cold phone glow from below, room otherwise unlit' }),
    f('sound', 'Sound / motif', 'text', '', { placeholder: 'Vibrate on glass, then one breath held' }),
    f('eyeTrace', 'Eye trace', 'text', '', { placeholder: 'Top-left corner of the phone screen' }),
    f('dialogue', 'Dialogue (optional)', 'textarea', '', { rows: 2, placeholder: 'He does not answer. Vo: "It can wait."' }),
    f('duration', 'Duration (s)', 'number', 5, { min: 1, max: 30, step: 1 }),
    f('finalImage', 'Final image', 'text', '', { placeholder: 'The screen goes dark with his thumb still over it' }),
    f('negative', 'Negative list', 'text', 'text overlays, logos, morphing faces, extra fingers', {}),
  ],
  gates({ v, inp }) {
    const text = buildPromptText(v, inp);
    const fam = PROMPT_TARGETS[v.target]?.family;
    const durOk = fam !== 'video' || Number(v.duration) <= 10 || ['seedance', 'kling'].includes(v.target);
    return [
      detailsGate(text),
      bannedGate(text),
      cameraGate(v.camera, v.reason),
      finalImageGate(text, v.finalImage),
      g('gaze', 'One focal point', words(v.eyeTrace) > 0, 'Controlled gaze: say where the eye lands in the first 0.3s.'),
      g(
        'duration',
        'Duration discipline',
        durOk,
        'U10: most models work in 5–10s clips. Split the story instead of cramming it.'
      ),
    ];
  },
  buildRequest: () => null,
  compile({ v, inp }) {
    const text = buildPromptText(v, inp);
    return { kind: 'prompt', value: text, text };
  },
  summary: ({ v }) => `${PROMPT_TARGETS[v.target]?.label || v.target} · ${words(buildPromptText(v, {}))} words`,
};

export function buildPromptText(v, inp = {}) {
  const target = PROMPT_TARGETS[v.target] || PROMPT_TARGETS.kling;
  const character = typeof inp.character === 'string' ? inp.character.trim() : '';
  const brief = typeof inp.brief === 'object' && inp.brief ? inp.brief : null;
  const finalImage = v.finalImage || brief?.anchors?.finalImage || '';
  const details = [v.light && `Light: ${v.light}.`, v.sound && `Sound: ${v.sound}.`, v.eyeTrace && `Eye trace: ${v.eyeTrace}.`]
    .filter(Boolean)
    .join(' ');

  if (target.family === 'image') {
    // 5-slot template from image/references/gpt-image.md
    return [
      `Scene: ${brief?.formula?.geometry || v.frame || 'one location'}.`,
      `Subject: ${character ? character + '. ' : ''}${v.subject || '—'}.`,
      `Important details: ${details || '—'}`,
      `Use case: keyframe for a ${v.duration}s ${target.label} shot. Framing ${v.frame}.`,
      `Constraints: ${v.negative || 'no text overlays'}. Final image: ${finalImage || '—'}.`,
    ].join('\n');
  }

  const lines = [];
  lines.push(`${character ? character + '\n' : ''}${v.subject || ''}`.trim() || '—');
  lines.push(`Framing: ${v.frame || 'medium · 50mm'} · ${v.camera || 'static'}.`);
  void 0;
  if (v.reason) lines.push(`Camera reason: ${String(v.reason).replace(/[.。]+$/, '')}.`);
  if (details) lines.push(details);
  if (v.dialogue) lines.push(target.label.startsWith('Kling') ? `[Character A] ${v.dialogue}` : `Dialogue: ${v.dialogue}`);
  if (finalImage) lines.push(`Final image: ${finalImage}.`);
  if (v.target === 'veo') {
    // Veo reads a labeled block well; its JSON mode is exported in the plan.
    return lines.map((l) => l.replace(/^Framing:/, 'Camera:')).join('\n');
  }
  return lines.join('\n');
}

/* ── character lock ────────────────────────────────────────────────────── */

export const characterLock = {
  type: 'character-lock',
  title: 'Character lock',
  short: 'Character lock',
  cat: 'craft',
  badge: 'CL',
  about:
    'The identity block every shot repeats. Three fixed physical identifiers beat a paragraph of adjectives, and stop face drift between clips.',
  cite: 'universal-rules.md U7 · image/references/characters.md',
  inputs: [],
  outputs: [{ id: 'anchor', label: 'Anchor text', type: 'prompt' }],
  fields: [
    f('name', 'Name', 'text', 'Mara', {}),
    f('build', 'Age · build · hair', 'text', '34, lean, black hair cut to the jaw', {}),
    f('wardrobe', 'Wardrobe', 'text', 'Grey wool coat over a dark green crewneck', {}),
    f('id1', 'Identifier 1', 'text', 'A pale scar through the left eyebrow', {}),
    f('id2', 'Identifier 2', 'text', 'Silver ring on the right index finger', {}),
    f('id3', 'Identifier 3', 'text', 'Walks with a slight favour on the left knee', {}),
    f('voice', 'Voice', 'text', 'Low, clipped, almost no breath between sentences', {}),
  ],
  gates({ v }) {
    const ids = ['id1', 'id2', 'id3'].filter((k) => words(v[k]) >= 2);
    return [
      g('ids', 'Three fixed identifiers', ids.length === 3, 'One wardrobe line is not an identity. Lock three concrete physical facts.'),
      bannedGate(Object.values(v).join(' ')),
    ];
  },
  buildRequest: () => null,
  compile({ v }) {
    const text = `${v.name || 'The character'}: ${v.build}. Wears ${v.wardrobe}. ${v.id1}; ${v.id2}; ${v.id3}. Voice: ${v.voice}.`;
    return { kind: 'prompt', value: text, text };
  },
  summary: ({ v }) => truncate(`${v.name} · ${v.wardrobe}`, 60),
};

/* ── output ────────────────────────────────────────────────────────────── */

export const output = {
  type: 'output',
  title: 'Output',
  short: 'Output',
  cat: 'util',
  badge: '⬤',
  about: 'Collects whatever the graph produced — the last media, the compiled prompt or the plan — and renders it for review.',
  inputs: [{ id: 'in', label: 'Anything', type: 'media' }],
  outputs: [],
  fields: [
    f('label', 'Label', 'text', 'Final', {}),
    f('notes', 'Notes', 'textarea', '', { rows: 2, placeholder: 'What to check when this comes back from A2E.' }),
  ],
  gates: () => [skip('io', 'Craft gates', 'Output nodes only collect.')],
  buildRequest: () => null,
  compile: ({ inp }) => ({ kind: 'media', value: inp.in ?? null }),
  summary: ({ inp }) => {
    const v = inp.in;
    if (!v) return 'Nothing wired yet';
    const url = typeof v === 'string' ? v : v.url || '';
    if (String(url).startsWith('data:')) return `${v.kind || 'media'} · simulated slate`;
    return `${(v && v.kind) || 'media'} · ${truncate(String(url).split('/').pop() || 'ready', 44)}`;
  },
  simulate: ({ inp, v }) => {
    const val = inp.in;
    // Pass the upstream media straight through so the output node renders it.
    if (val && typeof val === 'object' && val.url) {
      return { ...val, value: val.url, passedThrough: true };
    }
    if (typeof val === 'string' && val) return { kind: 'image', url: val, value: val, meta: ['wired string'] };
    return {
      kind: 'image',
      url: slate({ title: v.label || 'Output', meta: ['nothing wired'], seed: hash(v.label || 'out') }),
      value: slate({ title: v.label || 'Output', meta: ['nothing wired'], seed: hash(v.label || 'out') }),
      meta: ['nothing wired'],
    };
  },
};

export const CRAFT_NODES = [sceneBrief, storyboard, promptLab, characterLock, output];
