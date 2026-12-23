# explainer

A deterministic pipeline that turns a written **spec** into a narrated, animated explainer video.
No AI is involved at build time. The same spec on the same toolchain produces byte-identical output.

## Quick start (Docker)

Your machine only needs Docker on x86_64 (Linux, or Windows/macOS with Docker Desktop). Everything else is
inside the image: Chrome, Node, Python, PyTorch (CPU), ffmpeg and the voice models, pinned to the tested versions.

```bash
unzip explainer-v1.zip && cd explainer
./explainer-docker build-image                              # once: ~10 min, ~3 GB image
./explainer-docker doctor                                   # must end with: toolchain matches toolchain.json
./explainer-docker build examples/chain-rule/video.yaml     # ~4–5 min; the video lands in examples/chain-rule/build/out/
```

What `explainer-docker` does on each run:
- **Nothing installed on your machine.** The container is removed after every run (`--rm`).
- **Only the current directory is visible.** It's mounted at `/work`, so run the command from the folder that
  contains your specs; spec paths are relative to it.
- **Files belong to you.** The container runs as your user ID, so `build/`, `golden/` and `.cache/` are yours,
  not root's.
- **No network.** A build needs none. If your own compute script must download data, run with
  `EXPLAINER_NETWORK=bridge`.
- **No stray browsers.** `--init` reaps every child process, and Chrome gets a 1 GB shared-memory area.

Other commands:
- `./explainer-docker test` runs the 15 defect tests.
- `./explainer-docker shell` opens a shell inside the container.

To uninstall, run `docker rmi explainer:1` and delete the folder.

**Moving to another machine:** copy the folder and build the image there, or move the image itself:
`docker save explainer:1 | gzip > explainer-image.tar.gz`, then on the other machine
`docker load < explainer-image.tar.gz`.
Run `doctor`, then `build` an approved example. Its golden check proves the new machine produces the same frames
and audio.

> **Apple Silicon / ARM:** the image is x86_64 (Chrome for Testing has no Linux ARM build).
> It runs under emulation with `--platform linux/amd64`, much more slowly.

```
video.yaml ──► validate ──► compute ──► bind ──► tts ──► timeline ──► compile ──► QA ──► render ──► verify ──► video.mp4
               schema +     your        {{data}}  Kokoro   word-       HTML from    gates   HyperFrames  gates
               semantics    script                speech   anchored    components
```

Every stage is a plain function of its inputs. Expensive stages (compute, tts) are cached under a
fingerprint of their inputs, so editing one narration line re-synthesises one clip.

## Verified behaviour (v1)

Checked with `examples/chain-rule` on Ubuntu 24.04:

- **Deterministic.** Separate builds from empty caches gave byte-identical MP4 files: every video frame,
  the audio track, the computed data and the compiled page matched.
- **Container conditions.** The image couldn't be built where v1 was developed (no Docker daemon). Instead, the exact
  container setup was reproduced: same toolchain, an unprivileged user, no network, an emptied environment, and Chrome
  through the same `--no-sandbox` wrapper. The build matched the approved frames and audio exactly, and all 13 defect
  tests passed. Your first `build-image` is the first real image build. If a step fails, the error names it.
- **Thread-count independence.** Speech synthesis and compute scripts are pinned to one CPU thread. Without that, the
  audio changed by one sample step depending on core count. That's inaudible, but it broke exact reproducibility, so
  it's fixed and checked.
- **QA catches known defects.** 13 planted defects, including every one found in hand-built videos, are refused with
  a message naming the component and the time.
- **Render parity.** MP4 frames are compared with the QA screenshots. Good renders score 0.000%, a substituted font
  scores 2.5%, and the limit is 0.1%.

## Commands

| Command | What it does |
|---|---|
| `./explainer-docker <command> …` | Runs any command below inside the container |
| `explainer doctor` | Compare this machine's toolchain with `toolchain.json` (Chrome, models, packages, encoder) |
| `explainer validate <video.yaml>` | Schema and semantic checks only. Instant. |
| `explainer build <video.yaml> [--no-render]` | Full pipeline. `--no-render` stops after QA (seconds, not minutes). |
| `explainer verify <video.yaml>` | Re-run every check on the existing MP4 without re-rendering |
| `explainer approve <video.yaml>` | Save the verified frames and audio fingerprint as the golden baseline (`golden/`). Later builds must match both. |
| `explainer screen-text <image>` | Read the words on a screenshot (Tesseract) into `<image>.regions.json`, keeping any named regions already there |
| `explainer-docker test` | Negative tests: 17 planted defects must all be caught |

Outputs go to `<spec dir>/build/`:
- `out/<video>.mp4`
- `qa/qa-report.json`
- `verify/verify-report.json`
- `verify/contact-sheet.jpg`
- `timeline.json`
- `data.json`

## The spec

See `examples/chain-rule/video.yaml` and `schema/video.schema.json`.

```yaml
video: chain-rule            # output name
theme: dark-serif@1          # themes/dark-serif.json, version-checked
data: { script: compute.py } # run with the output path as argv[1]; must write JSON
captions: false              # true = burned-in captions from the narration
scenes:
  - id: chain
    components: [...]        # what can appear
    beats: [...]             # what is said, and what appears when
```

Optional look settings (see `examples/k8s-short/video.yaml`). A spec without them renders exactly as before.

```yaml
format: vertical             # landscape (1920×1080, default) or vertical: laid out on 720×1280, drawn at 1080×1920
voice: { name: bm_george, speed: 1.05 }          # any English Kokoro voice (pipeline/look.mjs), speed 0.75–1.3
pronounce: { kubectl: "cube control" }           # audio only; captions and on-screen text keep the written word
brand:
  accent: "#3cc9f2"          # replaces the gold; needs 3:1 contrast with the background
  background: "#10141a"      # must stay dark
  logo: logo.svg             # file next to the spec; top-right on every scene
  intro: { title: "Kubernetes in 60 seconds", subtitle: "Episode 3", seconds: 2.5 }
  outro: { title: "Follow for part 4", seconds: 2.5 }
```

Besides the MP4, a build writes `storyboard/` (one frame and the narration per beat, made at preflight)
and `exports/` (captions `.srt`/`.vtt` from the measured word timings, `chapters.json`, `thumbnail.jpg`).

### Data binding
`{{key|filter}}` anywhere in component text is replaced from the compute script's JSON.
Paths like `graph[4]` work.

Filters:
- `fixed2`: `1.38`
- `num`: `−10.02`, with a real minus sign, for text
- `tex`: `-10.02`, for TeX

A missing key, an unknown filter, or a filter applied to a non-number stops the build.
Narration (`say`) is never data-bound: it's written as it should be spoken.

### Components
| type | key props | sub-parts you can show |
|---|---|---|
| `title` | `text`, optional `x`,`y` | |
| `text` | `text`, `x`,`y`, `size` (subtitle/body/small), `color`, `font` (text/mono), `width`+`align` | |
| `panel` | `x`,`y`,`width`, `rows: [{label, content, small}]` | |
| `param-node` | `symbol`, `value`, `x`,`y` (centre), `r` | `.glow` |
| `op-node` | `label`, `x`,`y`, `w`,`h`, `deriv` | `.glow`, `.deriv` |
| `data-node` | `label`, `value`, `valueSide`, `shape`, `x`,`y`,`w`,`h` | |
| `loss-node` | `label`, `value`, `x`,`y`,`w`,`h` | `.glow` |
| `grad-slot` | `value`, `x`,`y`,`w`,`h` | `.value` |
| `edge` | `from`, `to`, `kind` (forward/backward), `label`, `labelDx/Dy` | `.label` |
| `equation` | `tex`, `x`,`y`, `color` | |

Text fields accept `$TeX$` (rendered with KaTeX) and `**accent**`. In TeX, `\color{token}` uses the theme's colours
(`data`, `param`, `loss`, `accent`, …).
Every component needs an `id`, and may list `allowOverlap: [ids]` for intended overlaps.

### Software walkthroughs (screenshots)

For any tool with its own interface (Excel, Word, MS Project, Primavera, Tableau, Power BI…), a scene can show a
real screenshot and point at parts of it. See `examples/sheet-walkthrough/`.

| type | key props |
|---|---|
| `screen` | `image` (png/jpg/webp in the spec folder), `app` (title bar text), `frame` (window/plain), `layout` (full/left/right) or `x`,`y`,`width`,`height` |
| `callout` | `screen`, a target, `style` (box/spotlight/underline/circle), `label`, `side`, `number` |
| `cursor` | `screen`, optional target to start at |
| `keys` | `keys: ["Ctrl", "C"]`, on a `screen` (bottom centre) or at `x`,`y` |
| `typed` | `screen`, a target (the input box), `text`: typed out letter by letter |

A **target** says which part of the screenshot, in screenshot pixels:
- `region: total-cell`: a box named in `<image>.regions.json`
- `text: "PivotTable"`: words read from the screenshot (`occurrence: 2` for the second match, top to bottom)
- `box: [x, y, w, h]`: an exact box

Run `explainer screen-text shots/sheet.png` once per screenshot to record its words, then add named regions by hand
(or in the app). A target that doesn't match says which text on the screenshot looks similar.

Three extra actions move things on screen. Each runs from its word for `duration` seconds:
```yaml
- { at: closely, zoom: { screen: s1, text: "PivotTable", scale: 2.2 } }   # scale 1–4; omit to fill ~60% of the view
- { at: range,   zoom: { screen: s1, all: true } }                           # back to the whole screenshot
- { at: Click,   move: { cursor: cur, text: "PivotTable", click: true } }    # glide, then a click ripple
- { at: Insert,  hide: [data, selall] }                                      # fade out something shown earlier
```
Zoom keeps the screenshot covering its window. QA fails if a callout, its label or its number ends up outside the
visible part of the screenshot after a zoom. Older specs are unaffected: their pages compile byte-for-byte as before.

### Beats and word anchors
```yaml
- say: "Calling loss dot backward walks the graph in reverse."
  do:
    - { at: backward, show: [loss.glow, k_loss_mean] }   # when "backward" is spoken
    - { at: reverse,  show: [mean.glow], offset: 0.2 }
    - { at: start,    show: [title, subtitle], stagger: 0.4 }
```
- `at` takes `start`, `end`, or any word in the narration; use `occurrence: 2` for its second use.
- Each target is shown exactly once (and hidden at most once, after it is shown).
- Every component (and every `.value` / `.deriv` / `.label`) must be shown at some point.

Validation enforces all three rules.

**Timing precision.** Each beat is synthesised in phrase chunks split at punctuation, and fixed pauses are inserted
between them. A chunk's start time is therefore exact. A word inside a chunk is placed by its share of the
chunk's letters, which is typically within about 0.2 s. To pin an animation exactly, anchor it to the first
word after a comma or full stop.

## QA gates

| Gate | Fails when |
|---|---|
| validate | The schema is broken, an id is unknown or duplicated, an anchor word isn't spoken, something is never shown or shown twice, or a theme font family is named like a CSS generic keyword |
| bind | A `{{key}}` has no computed value |
| fonts | A theme font face or KaTeX fails to load |
| visibility | At any checkpoint, something the spec says is on screen is not (opacity < 0.95, or zero size), or something not yet shown is |
| safe-area | A visible element crosses the theme's safe margin |
| overlap | Visible elements from different components overlap (more than 3 px both ways) without `allowOverlap` |
| fit | A node's label spills outside its box |
| screens | Something placed on a screenshot (callout, label, number, cursor, typed text) is outside the visible part of it, e.g. zoomed away |
| edges | An edge has no stroke or arrowhead, is under 12 px long, ends off-canvas, or passes through an unrelated node |
| render | The renderer errors (lint is `--strict`). A stall is killed, stray browsers are cleaned up, and the render is retried once. |
| streams | Video size or codec is wrong, audio is missing, or duration is off by more than 0.15 s |
| loudness | Mean loudness falls outside −35…−12 dB, or the audio clips |
| parity | An MP4 frame differs from its QA screenshot (luma, 12 px blocks) on more than 0.1% of blocks |
| golden | After `approve`, a frame differs from the approved baseline (4 px blocks) on more than 0.05% of blocks, or the audio fingerprint differs |

Checkpoints are the middle and end of every beat, snapped to exact frame times.
`verify/contact-sheet.jpg` is for the human sign-off before `approve`.

## Extending

- **New component:** add a renderer to `components/index.mjs`, add its props to the schema, and give its parts
  stable ids and the QA classes (`qa-solid`, `qa-node`, `qa-fit`).
- **New theme:** copy `themes/dark-serif.json`, rename it, and bump `version`. Use unique font family names.
- **Changed toolchain:** update `toolchain.json`, rebuild, review the contact sheets, and `approve` again.
  The golden check exists to force exactly this review.

## Known limitations (v1)

- Layout is explicit coordinates. Automatic graph layout (ELK/dagre) is not built yet.
- One theme, fifteen component types. No code-block component yet; Shiki is the plan.
- Word timing inside a phrase chunk is estimated (see above). Exact word timing needs a forced-alignment
  model, which couldn't be downloaded where v1 was built.
- Narration numbers are written by hand in `say`. Nothing yet checks that they match the computed data.
- Determinism is verified for one toolchain on x86_64. Different CPU models could in principle shift a pixel;
  the golden check flags it if so.
- The editor UI isn't built yet. The CLI and spec format are the contract it will sit on.
