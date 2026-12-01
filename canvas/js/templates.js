/**
 * templates.js — editable starter graphs. Coordinates are hand-laid on a
 * 268px node width so wires never cross node bodies.
 */

export const TEMPLATES = [
  {
    id: 'film',
    name: '5s film, one shot',
    blurb: 'The full craft chain: scene formula → storyboard → prompt → Kling clip. Start here.',
    tags: ['craft', 'video', 'kling'],
    doc: {
      meta: { name: 'Guilt · 5s one-shot' },
      nodes: [
        {
          id: 'n_brief',
          type: 'scene-brief',
          x: 60,
          y: 120,
          v: {
            emotion: 'Guilt',
            desire: 'To get through the night without reading the message.',
            obstacle: 'The phone is face-up on the nightstand and keeps lighting the ceiling.',
            geometry: 'He is in bed frame-left; the phone sits frame-right, closer to camera.',
            gaze: 'The phone screen, until the final reflection.',
            rhythm: 'slow-burn',
            motif: 'Light from passing cars crossing his face',
            object: 'The phone with one unread message',
            break: 'He reads it and types nothing back',
            finalImage: 'His face reflected in the black screen, car light gone',
          },
        },
        {
          id: 'n_sb',
          type: 'storyboard',
          x: 400,
          y: 120,
          v: {
            lines:
              '0.0-1.6 | wide · 24mm · static | Dark bedroom. He lies with one hand on the phone, not lifting it. Clock ticks.\n1.6-3.4 | medium · 50mm · push-in | The screen lights his jaw. He swallows once, thumb hovering. One vibrate on the glass, then a breath held.\n3.4-5.0 | macro · 100mm · static | Thumb presses the screen dark. Cars pass, light crosses his face, then nothing. Phone hum dies.',
            rhythm: 'slow-burn',
            finalImage: 'His face reflected in the black screen, car light gone',
          },
        },
        {
          id: 'n_prompt',
          type: 'prompt-lab',
          x: 740,
          y: 120,
          v: {
            target: 'kling',
            subject: 'He lies still, thumb hovering over the phone, then presses it dark.',
            frame: 'medium · 50mm',
            camera: 'push-in',
            reason: 'The screen lights up — the push starts on the second buzz.',
            light: 'Single cold phone glow from below, room otherwise unlit',
            sound: 'One vibrate on glass, then a breath held',
            eyeTrace: 'Top-left of the phone screen',
            duration: 5,
            finalImage: 'His face reflected in the black screen, car light gone',
          },
        },
        {
          id: 'n_kling',
          type: 'video-kling',
          x: 1080,
          y: 120,
          v: { name: 'Guilt one-shot', version: '3.0', quality_mode: 'pro', duration: 5, sound: true },
        },
        {
          id: 'n_out',
          type: 'output',
          x: 1420,
          y: 160,
          v: { label: 'Cut 01', notes: 'Check the reflection at the end — it is the whole film.' },
        },
      ],
      edges: [
        ['n_brief', 'brief', 'n_sb', 'brief'],
        ['n_sb', 'prompt', 'n_prompt', 'brief'],
        ['n_prompt', 'prompt', 'n_kling', 'prompt'],
        ['n_kling', 'video', 'n_out', 'in'],
      ],
    },
  },
  {
    id: 'talking',
    name: 'Talking photo from a script',
    blurb: 'TTS → talking photo → upscale. The avatar path: one portrait, one script, synced lips.',
    tags: ['avatar', 'tts'],
    doc: {
      meta: { name: 'Founder note · talking head' },
      nodes: [
        {
          id: 't_tts',
          type: 'audio-tts',
          x: 80,
          y: 140,
          v: {
            script:
              'We shipped this on a Tuesday. By Friday the same three words were on every invoice I signed. Here is the version I wish someone had told me.',
            speechRate: 0.95,
          },
        },
        {
          id: 't_tp',
          type: 'talking-photo',
          x: 420,
          y: 120,
          v: {
            name: 'Founder note',
            product_version: 'v2',
            imageUrl: 'https://cdn.example.com/portraits/founder-01.jpg',
            prompt: 'natural head movement, slight lean toward camera',
            duration: 14,
          },
        },
        {
          id: 't_up',
          type: 'upscale',
          x: 760,
          y: 140,
          v: { name: 'Founder note 2K', model_version: 'v2', mediakit_resolution: '2k' },
        },
        {
          id: 't_out',
          type: 'output',
          x: 1100,
          y: 170,
          v: { label: 'Talking head' },
        },
      ],
      edges: [
        ['t_tts', 'audio', 't_tp', 'audio'],
        ['t_tp', 'video', 't_up', 'media'],
        ['t_up', 'media', 't_out', 'in'],
      ],
    },
  },
  {
    id: 'keyframe',
    name: 'Keyframe → motion',
    blurb: 'Prompt lab → Nano Banana still → Kling image-to-video. The image-to-video chain the skill recommends.',
    tags: ['image', 'video', 'nano', 'kling'],
    doc: {
      meta: { name: 'Still → clip' },
      nodes: [
        {
          id: 'k_prompt',
          type: 'prompt-lab',
          x: 60,
          y: 140,
          v: {
            target: 'nano',
            subject: 'A kitchen at 3am, one overhead tube buzzing, a man in a grey coat at the counter.',
            frame: 'wide · 24mm',
            camera: 'static',
            reason: '',
            light: 'One bare fluorescent tube, green cast, bulb flicker on the left',
            sound: 'The tube buzz is visible in the flicker',
            eyeTrace: 'The man’s hands on the counter',
            duration: 5,
            finalImage: 'Steam from the kettle crossing the flicker',
          },
        },
        {
          id: 'k_nano',
          type: 'still-nano',
          x: 400,
          y: 140,
          v: { name: 'Kitchen keyframe', model: 'nano-banana-pro', aspect_ratio: '16:9', image_size: '2K' },
        },
        {
          id: 'k_kling',
          type: 'video-kling',
          x: 740,
          y: 120,
          v: { name: 'Kitchen move', version: '3.0', mode: 'image-to-video', duration: 5, quality_mode: 'pro' },
        },
        {
          id: 'k_out',
          type: 'output',
          x: 1080,
          y: 160,
          v: { label: 'Clip 01' },
        },
      ],
      edges: [
        ['k_prompt', 'prompt', 'k_nano', 'prompt'],
        ['k_prompt', 'prompt', 'k_kling', 'prompt'],
        ['k_nano', 'image', 'k_kling', 'image'],
        ['k_kling', 'video', 'k_out', 'in'],
      ],
    },
  },
  {
    id: 'character',
    name: 'Character series',
    blurb: 'Lock three identifiers once → character sheet → two reference-driven shots that keep the face.',
    tags: ['character', 'continuity', 'image'],
    doc: {
      meta: { name: 'Mara · continuity test' },
      nodes: [
        {
          id: 'c_lock',
          type: 'character-lock',
          x: 60,
          y: 120,
          v: {
            name: 'Mara',
            build: '34, lean, black hair cut to the jaw',
            wardrobe: 'Grey wool coat over a dark green crewneck',
            id1: 'A pale scar through the left eyebrow',
            id2: 'Silver ring on the right index finger',
            id3: 'Walks with a slight favour on the left knee',
            voice: 'Low, clipped, almost no breath between sentences',
          },
        },
        {
          id: 'c_sheet',
          type: 'still-nano',
          x: 400,
          y: 60,
          v: {
            name: 'Mara sheet',
            model: 'nano-banana-2-1',
            aspect_ratio: '16:9',
            image_size: '2K',
          },
        },
        {
          id: 'c_ref',
          type: 'video-r2v',
          x: 400,
          y: 360,
          v: {
            name: 'Mara walk',
            duration: 5,
            referenceUrls: 'https://cdn.example.com/chars/mara-sheet-01.png',
          },
        },
        {
          id: 'c_out1',
          type: 'output',
          x: 760,
          y: 60,
          v: { label: 'Sheet' },
        },
        {
          id: 'c_out2',
          type: 'output',
          x: 760,
          y: 400,
          v: { label: 'Shot 01' },
        },
      ],
      edges: [
        ['c_lock', 'anchor', 'c_sheet', 'prompt'],
        ['c_lock', 'anchor', 'c_ref', 'prompt'],
        ['c_sheet', 'image', 'c_out1', 'in'],
        ['c_ref', 'video', 'c_out2', 'in'],
      ],
    },
  },
  {
    id: 'face',
    name: 'Face swap + motion',
    blurb: 'Two reference plates in, one performance out: swap a face, then drive the body from a clip.',
    tags: ['face', 'motion', 'utility'],
    doc: {
      meta: { name: 'Swap and drive' },
      nodes: [
        {
          id: 'f_swap',
          type: 'face-swap',
          x: 80,
          y: 140,
          v: {
            name: 'Identity plate',
            model_version: 'v1',
            videoUrl: 'https://cdn.example.com/plates/hero-plate.mp4',
            faceUrl: 'https://cdn.example.com/faces/mara.jpg',
          },
        },
        {
          id: 'f_motion',
          type: 'motion-transfer',
          x: 440,
          y: 140,
          v: {
            name: 'Drive it',
            positive_prompt: 'natural pose transition, smooth movement',
            timeout: 300,
            imageUrl: 'https://cdn.example.com/plates/hero-plate.jpg',
          },
        },
        {
          id: 'f_up',
          type: 'upscale',
          x: 800,
          y: 160,
          v: { name: 'Final 1080', model_version: 'v2', mediakit_resolution: '1080p', source_url: 'https://cdn.example.com/plates/hero-plate.mp4' },
        },
        {
          id: 'f_out',
          type: 'output',
          x: 1140,
          y: 180,
          v: { label: 'Hero clip' },
        },
      ],
      edges: [
        ['f_swap', 'video', 'f_motion', 'video'],
        ['f_motion', 'video', 'f_up', 'media'],
        ['f_up', 'media', 'f_out', 'in'],
      ],
    },
  },
];

export function templateDoc(tpl) {
  return {
    version: 1,
    meta: { name: tpl.doc.meta.name, mode: 'sim' },
    nodes: tpl.doc.nodes,
    edges: tpl.doc.edges.map(([from, fromPort, to, toPort]) => ({
      id: `e_${from}_${fromPort}_${to}_${toPort}`,
      from: { node: from, port: fromPort },
      to: { node: to, port: toPort },
    })),
  };
}

export const BLANK_DOC = {
  version: 1,
  meta: { name: 'Untitled workflow', mode: 'sim' },
  nodes: [],
  edges: [],
};
