# a2e canvas — a customizable workflow studio for A2E.AI

A node-graph canvas for building AI film workflows on [A2E.AI](https://video.a2e.ai/dev).
Wire **craft** nodes (scene formula → storyboard → prompt → character lock) into **model**
nodes (Nano Banana, GPT Image, Kling, Veo, Seedance, Wan, TTS, Seed Audio, Suno, talking
photo/video, face swap, motion transfer, upscale), hit run, and watch the whole chain
execute against A2E — or simulate it locally with no token and no credits.

The canvas is not a generic workflow tool that happens to point at A2E. It carries the
`video` skill's dramaturgy layer as **gates**: a node whose prompt has no body, no
environment, no sound, a banned word or no final image is *refused* — before it spends a
credit.

```
node canvas/server.js          # → http://localhost:8787
```

No build step, no dependencies, no framework. Static files plus one small Node server that
exists for two reasons: serving the app and proxying A2E so your token never touches the
page.

---

## Why the gates exist

Most prompting guides teach syntax. `video/references/dramaturgy.md` teaches cinema and
then refuses to ship a prompt that fails its checks. The canvas runs those same checks live
in the inspector and on every execute:

| Gate | Enforced on | Rule |
|---|---|---|
| Scene formula | Scene formula | desire + obstacle + geometry + gaze + rhythm, each named |
| Five anchors | Scene formula | one emotion, motif, object, break, final image |
| Three details | Storyboard, Prompt lab | environmental pressure + body micro-action + sound/motif, per shot |
| Three jobs | Storyboard | each shot changes emotion, advances action, or raises pressure |
| Motivated camera | Prompt lab, video nodes | a move answers "what changed?" or the camera holds |
| Rhythm ladder | Storyboard | long → shorter → shorter → pause → impact |
| Final image | Prompt lab, Storyboard | the last visible moment is written, not left to the model |
| Banned words | every prompt node | `cinematic`, `epic`, `masterpiece`, `4k`, `beautiful lighting`… |
| Duration discipline | video nodes | 5–10s clips; the story splits, it is not crammed |
| Public media | live runs | A2E reads https URLs; a simulated slate is never uploaded |

A failing gate **blocks execution** in both simulation and live mode. That is the point:
the craft layer runs before the wallet.

## Nodes

**Craft** — Scene formula · Storyboard · Prompt lab (Kling / Veo / Seedance / Wan / Nano
Banana / GPT Image structures) · Character lock · Output.

**Stills** — Nano Banana (5 models) · GPT Image 2.6 (7 variants) · Kling Image 4.0.

**Video** — Kling 2.6/3.0/4.0 · Veo 3.1 · Seedance 2.x · Wan 2.5–2.7 · A2E image→video ·
Wan R2V.

**Voice & music** — Text to speech · Seed Audio 1.5 · Suno · Voice clone.

**Avatars & faces** — Talking photo (v1 / OmniHuman 2.0) · Talking video (re-lip-sync) ·
AI avatar · Face swap · Motion transfer.

**Utility** — AI upscale · Raw request (any documented endpoint).

The **A2E endpoint catalog** (`Nodes → A2E endpoint catalog`) lists all 29 documented tools;
the ones the canvas does not model insert a prefilled Raw request node, so nothing in A2E is
out of reach.

## Templates

Five starter graphs, each fully editable:

| Template | Chain |
|---|---|
| 5s film, one shot | Scene formula → Storyboard → Prompt lab → Kling → Output |
| Talking photo from a script | TTS → Talking photo → Upscale → Output |
| Keyframe → motion | Prompt lab → Nano Banana → Kling image→video → Output |
| Character series | Character lock → sheet + Wan R2V shots |
| Face swap + motion | Face swap → Motion transfer → Upscale → Output |

## Simulation vs live

**Simulation** (default, the toggle off) executes the whole graph in the browser. Every media
node resolves to a local slate derived from its own inputs — clearly stamped `SIM` — and the
logic, the gates, the wiring and the plans are all real. Nothing is uploaded, nothing is
billed, no account is needed. This mode is for designing: does the chain hold together, does
the storyboard pass, does the prompt say what you meant?

**Live A2E** (toggle on) sends the request each node compiles to, through the local proxy:

```
POST /api/a2e/v1/klingVideo/start        → server adds "Authorization: Bearer <token>"
GET  /api/a2e/v1/klingVideo/:_id         → polled until completed / failed
```

Token sources, in order: the field in the top-bar dialog (kept in this browser's local
storage), or `A2E_API_TOKEN` in the server environment. The proxy allowlists `/v1/*` paths
only and never echoes the token.

A live run needs `node canvas/server.js` — a static host cannot proxy, and calling
`api.a2e.ai` from the page would expose the token and fail CORS. The canvas detects this and
says so instead of failing silently.

### What a live run will and will not do

- Sends the **exact body shown in the inspector**. A2E changes fields; the inspector is the
  source of truth for what leaves your machine.
- **Polls** the family's detail endpoint (4s interval, 15 min cap) and renders the first
  media URL it finds, wherever the response puts it.
- **Refuses** to send a `data:` slate as media. A simulated upstream must be re-run live, or
  replaced with a real URL, before a downstream live node will execute. This is deliberate:
  the alternative is a confusing 400 from A2E.
- Does **not** upload local files. A2E wants public URLs. Use A2E's own upload flow, or any
  host you control, and paste the URL.

## Export

| Button | Output |
|---|---|
| **Export** | `.a2ecanvas.json` — the graph, re-importable |
| **API plan** | one `.md` with the run plan (JSON), a runnable `run.sh` curl chain, and a production brief (anchors, shots, gate results, request table) |

The plan resolves the graph **statically**: a Prompt lab wired into a Kling node contributes
its compiled prompt to the exported request even if nothing has been run yet. That makes the
export reviewable in a PR before anyone spends credits.

## Finding your nodes

The canvas opens framed on the start of the chain at 90%, not zoomed out to fit
everything. If you ever lose the graph:

- the toolbar shows **how many nodes are in view** (`4 / 5 in view`) — red when none are
- a red banner appears at the top with **Show the whole graph**
- **⟲ show all** in the toolbar, or press **`F`**, always recovers
- ⌘/alt + wheel zooms at the cursor; plain wheel pans

## The inspector

Folded by default into sections — Parameters, Gates, A2E request, Result — and each one
remembers whether you left it open. Typing never rebuilds the panel: the field you are in
keeps its focus and caret while the gates and the compiled request update beside it.

## Keyboard

| | |
|---|---|
| `⌘K` | quick-add nodes |
| `F` | fit the whole graph in view |
| `⌘↵` | run all |
| `⌘S` | export workflow |
| `Space` + drag | pan |
| wheel | scroll · `⌘`/`alt` + wheel zooms at cursor |
| `⇧` + drag | marquee select |
| `⌘D` | duplicate selection |
| `⌫` | delete selection (or a selected wire) |
| `⌘Z` / `⇧⌘Z` | undo / redo |

## Files

```
canvas/
  server.js          static server + A2E proxy (zero dependencies)
  index.html         shell, dialogs, palette
  styles.css         the whole visual system
  js/
    lib.js           banned list, three-detail heuristics, gates, slate renderer
    craft.js         Scene formula, Storyboard, Prompt lab, Character lock, Output
    a2e.js           every A2E model node + endpoint catalog + task extraction
    registry.js      node lookup, library groups, search
    graph.js         document state, typed ports, cycle guard, undo, persistence
    canvas.js        nodes, wires, pan/zoom, marquee, node menus
    inspector.js     fields, live gate report, compiled request, result preview
    runner.js        topo execution, gate blocking, live submit + poll
    api.js           the single proxy door
    plan.js          JSON plan, curl chain, markdown brief
    templates.js     five starter graphs
tests/
  run.sh             all three suites
  harness.mjs        boots the app in jsdom; 23 checks incl. every template
  geometry.mjs       11 camera/geometry checks — proves nodes land on screen
  inspector.mjs      7 anti-irritation checks — focus survives typing
```

Run every suite with `./tests/run.sh` (installs `jsdom` on first run):

- `tests/harness.mjs` — 23 checks: boot, templates, gates, cycles, A2E responses
- `tests/geometry.mjs` — 11 checks: the camera actually puts nodes on screen, at every
  zoom, pan, fit and centerOn
- `tests/inspector.mjs` — 7 checks: typing keeps focus and the same input element, gates
  update live, sections stay folded

## Attribution

The craft layer — scene formula, details law, Murch's Rule of Six, three-jobs rule, rhythm
ladder, five anchors, the banned list — is from **visual-skills** by **Serge Shima**
([github.com/smixs/visual-skills](https://github.com/smixs/visual-skills), CC BY 4.0). The
gate implementations are a derivative of that work and keep the attribution.

Endpoints and request schemas follow [video.a2e.ai/dev](https://video.a2e.ai/dev) as read on
2026-12-01. A2E is a third-party service with its own terms, pricing and content policy; this
canvas is an independent client, not affiliated with A2E.
