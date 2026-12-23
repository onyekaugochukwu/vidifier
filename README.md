# vidifier

Describe an explainer video in a form, and vidifier makes it: a narrated 1080p MP4 with animated diagrams, equations and highlights, in the style of the chain-rule and Kubernetes explainers.

There is no agent and no "intelligence harness". The app is a fixed program. Every AI call goes to **OpenAI or DeepSeek**, and each is one of four fixed kinds:

1. **Draft:** turn your brief (and any material you add) into a video spec (YAML) and, if numbers are needed, a small `compute.py`.
2. **Repair:** if a check fails, send the exact error messages back and ask for a corrected spec.
3. **Revise:** change an existing video as you describe it, or re-lay it out for vertical.
4. **Suggest:** fill in the New video form from material you paste or upload. It runs only when you press that button.

All other work is ordinary deterministic code: schema validation, TeX parsing, layout, speech synthesis (Kokoro, offline), timing, visual QA, rendering (HyperFrames + headless Chrome), and a final check of the rendered frames. The same spec always gives the same video.

```
 brief ──► [AI: draft] ──► checks ──fail──► [AI: repair] (≤3)
                              │ ok
                              ▼
                   renderer preflight (compute, bind, timing, layout QA)
                              │ fail ──► [AI: repair] (≤3 rounds)
                              ▼ ok
                   storyboard ──► you approve (or edit / ask for a change)
                              ▼
                   renderer render ──► verify frames ──► MP4, captions, thumbnail
```

## What's in the repo

| Path | What it is |
|---|---|
| `app/` | Web app + job runner (Node, no framework). Form, job list, progress, player, spec editor. Talks to OpenAI/DeepSeek. |
| `renderer/` | The deterministic video pipeline (spec → MP4) with its pinned toolchain: Chrome for Testing, HyperFrames, GSAP, KaTeX, Kokoro TTS, PyTorch CPU, FFmpeg. |
| `docker-compose.yml` | Runs `app`, `renderer` and (optionally) `caddy` for HTTPS. |
| `deploy/Caddyfile` | HTTPS reverse proxy config, used with the `tls` profile. |
| `scripts/e2e.mjs` | Submits a brief through the API, waits, downloads the results. Used by CI; also a handy smoke test after you deploy. |
| `.github/workflows/ci.yml` | Builds both images and tests the whole stack on every push. |

The **renderer container has no network at all** (`network_mode: none`). It only reads and writes job folders on a shared volume. The AI's output can therefore never reach the internet, even though `compute.py` is code written by the AI. Only the app container talks to the AI provider.

## Deploy on a VPS or home server

You need a Linux machine with Docker Engine and the Compose plugin (Ubuntu/Debian: <https://docs.docker.com/engine/install/>). Recommended: 4+ CPU cores, 8 GB RAM, 15 GB disk. No GPU needed.

```bash
git clone https://github.com/onyekaugochukwu/vidifier.git
cd vidifier
cp .env.example .env
nano .env            # set APP_PASSWORD (the first admin's password)
docker compose up -d --build
```

The first build takes 10–20 minutes (it downloads Chrome, PyTorch CPU and the speech model, and checks their checksums). After that, open `http://<server>:8080` and sign in as `admin` with your `APP_PASSWORD`. Then:

- **AI keys** (menu): paste your OpenAI or DeepSeek key. It's tested before it's saved, works at once, and is stored encrypted.
- **People** (menu): add everyone else. Each person gets a one-time link to choose their own password.
- **People** → *Edit* on your own row: add your name and email, so you can sign in with your email. Pick a light or dark theme from the menu at the top right.

**Your API key goes in `.env` on the server.** The `OPENAI_API_KEY` secret you added to GitHub is visible only to GitHub Actions. It is used by the CI workflow, never by your server. `.env` is in `.gitignore`, so don't commit it.

### HTTPS with a domain (VPS)

Point a DNS A record at the server, set `DOMAIN=videos.example.com` and `BIND_ADDRESS=127.0.0.1` in `.env`, then:

```bash
docker compose --profile tls up -d --build
```

Caddy gets a Let's Encrypt certificate automatically. Ports 80 and 443 must be open.

### Home server

Leave `BIND_ADDRESS=0.0.0.0` to reach it from your LAN at `http://<server-ip>:8080`. To reach it from outside, put it behind something you already trust (Tailscale, a VPN, or Cloudflare Tunnel) rather than forwarding the port.

### Updating, logs, backup

```bash
git pull && docker compose up -d --build      # update
docker compose logs -f app renderer            # logs
docker compose down                            # stop (videos are kept)
```

All jobs, videos and the render cache live in the `vidifier-data` Docker volume. To back it up:
`docker run --rm -v vidifier_vidifier-data:/d -v "$PWD":/b alpine tar czf /b/vidifier-backup.tgz -C /d .`

## Using it

### Making a video
1. **New video:** give a title and say what it should explain. Optionally, also give the audience and length, facts or wording that must be used, style notes, and which AI to use.
   - **Start from material you already have:** paste notes or a transcript, or add a file (`.txt .md .csv .json .srt .vtt .html .docx .pdf`; PDFs need a text layer). *Fill in the form from this* asks the AI once to suggest the title, brief and facts; you edit them before going on. The material is also given to the AI when it writes the video.
   - **Format:** landscape 16:9 or vertical 9:16 (Shorts, Reels, TikTok).
   - **Presets** save the audience, length, style, format, captions and brand settings you reuse ("Kubernetes for beginners, 2 min, captions on").
2. The job page shows each step: *Write spec → Check → Preflight → Review → Render → Done*, with how many repairs were needed.
3. **Review the storyboard.** After preflight, the job stops and shows one card per beat with its narration, a frame of the finished layout, and which words make which elements appear. You can:
   - press *Render this video*;
   - edit any beat's narration and *Save narration changes* (rebuilds the storyboard without the AI; the AI is only asked if an edit removes a word an animation waits for);
   - describe a change in plain words in *Change it* ("slow down beat 3, say 'cluster IP' instead of 'virtual IP', drop the last diagram"). This is one more AI call, and the result goes through the same checks.
   Untick *Let me check the storyboard* on the New video page to render straight away.
4. When it's done, **Ready to publish** has:
   - the MP4;
   - captions as `.srt` and `.vtt`;
   - a thumbnail;
   - a title, description and chapter list with copy buttons;
   - *Download everything (.zip)* with all of it plus the spec.
5. **Make a vertical version** re-lays a finished landscape video out for 9:16 as a new video (one AI call).
6. **Versions** keeps every spec that passed the checks, with a line-by-line comparison between any two and *Rebuild from this version* (no AI).
7. **Spec tab:** edit the YAML or `compute.py` by hand and press *Rebuild*. This makes no AI call.
8. If a job fails, the error card lists the exact problems. *Retry* resumes from the last good step.
9. **Already have a spec?** Open *Or build from a spec you wrote* on the New video page. It runs the same checks and render, with no AI involved.

A 2-minute video usually takes about 5–15 minutes on a 4-core machine; rendering takes most of that time.

### Software walkthroughs (Excel, Word, MS Project, Primavera, Power BI, Tableau…)
For tools you use through their screens rather than through code, choose **Walk through software** at the top of the New video page.

1. **Add screenshots** in the order the video uses them (up to 12). You can add a file, drop it on the page, or paste it with *Ctrl+V* straight after taking it. Full-window screenshots at normal size work best.
2. The text on each screenshot is read automatically, so the AI can point at "PivotTable" or "Gantt Chart" by its label. For each screenshot you can give:
   - the app or window title;
   - a short note on what happens on that screen ("click Insert, then PivotTable").
3. **Mark regions…** opens the screenshot full size. Mark the things that have no label, such as a range of cells, a chart or an icon:
   - drag to draw a box;
   - or click text to pick it (Shift-click adds more words);
   - then give it a name.
4. The AI writes the walkthrough from your screenshots only. It is told never to point at buttons or menus that aren't on them, and the checks enforce this. A callout on text that isn't on the screenshot fails, and the error names the nearest text that is there.

What the video can do on a screenshot:
- highlight a part with a box, spotlight, underline or circle, with a label and a step number;
- move a mouse pointer to a part and click;
- zoom in on small controls and back out;
- show keyboard shortcuts;
- type text into a box;
- fade out the previous step's highlight.

The layout checks also fail if a zoom would push a highlight off the visible part of the screenshot. *Change it* and *Make a vertical version* work as for any other video, and the screenshots carry over.

**Changing the screenshots later.** On a walkthrough's page, *Change screenshots…* opens the same list. You can add, replace, reorder or remove screenshots, and edit their notes and regions:
- **Update the video** asks the AI to bring the video in line, telling it exactly which screenshot was added, replaced, moved or removed. You can add anything else you want changed. You see the new storyboard before it renders, as with any change.
- **Save notes and regions only** keeps the video as it is. This is useful before asking for a change in *Change it*.

Replacing a screenshot keeps its place in the video. If the new one is the same size, its regions are kept too. Screenshot files are never overwritten, so earlier versions under *Versions* still rebuild with the screenshots they used.

### People and sign-in
- Everyone has their own sign-in. **Makers** make videos and change their own, plus voice and brand settings. **Admins** can also change anyone's videos and manage people, AI keys and storage. Everyone can watch and download every video, and the Videos page shows who made each.
- **Adding someone:** People → *Add a person* gives a one-time link (valid for 3 days) that you send them. They choose their own password, at least 12 characters. A forgotten password works the same way: *Edit* → *Make a new sign-in link*. Vidifier sends no email.
- **Turning someone off** stops their sign-ins and script keys at once. Their videos stay.
- After 5 wrong passwords, sign-in for that account pauses for 15 minutes.
- Sign-ins last 30 days per device. *My account* → *Sign out everywhere* ends them all.
- **Scripts** (like `scripts/e2e.mjs` or a batch maker) use a **script key** from *My account*: send `Authorization: Bearer vdf_…`, or use it as the password in Basic auth. A script key acts as you, but as a maker: it can't manage people, AI keys or storage. Basic auth with an email and password also works.
- People, passwords and AI keys live in `auth/` on the data volume, which backups leave out on purpose. After restoring a backup on a new server, sign in with `APP_USER` / `APP_PASSWORD` and add people and keys again.

### AI keys (admins)
Paste a key and press *Save and test*: vidifier asks the provider whether it works and only saves a working key. Keys are encrypted (AES-256-GCM) with a secret kept in `auth/secret.key`, or derived from `VIDIFIER_SECRET` if you set it; only the last 4 characters are ever shown. You can also change the model and the default AI there. A key in `.env` still works and shows as *From the server file* until you save one on the page.

### Themes
Light, dark, or *System* (follows the device). Each person picks theirs in the menu at the top right or on *My account*, and it follows them to other devices. Videos and the brand preview stay dark, because that's how the videos look.

### Voice & brand (settings page)
- **Narration voice:** choose from 27 English voices (US and UK) and a speed from 0.75× to 1.3×. *Play a sample* makes a short clip with the renderer.
- **Pronunciations:** a list of written word → how to say it (`kubectl` → "cube control", `etcd` → "et see dee"). It applies to every new video. Only the audio changes, so captions and on-screen text keep the written word. Each entry has a ▶ button to hear it.
- **Brand kit:** an accent colour, a dark background colour, a logo (PNG, JPEG, WebP or SVG; shown top-right in every scene), and optional intro and outro title cards. New videos use it when *Use my brand kit* is ticked.

Each video keeps the settings it was made with, so changing them later doesn't alter finished videos.

### Storage
The Storage page shows:
- free disk space;
- how much each video takes;
- how much can be cleaned up.

It also has these actions:
- **Clean up working files:** deletes preview frames and build files of finished videos. Each video, its captions, thumbnail, storyboard and key frames are kept.
- **Clear render cache:** deletes cached narration and data, which refill when needed.
- **Download backup:** a zip of settings, specs, AI logs and, optionally, the videos. The restore steps are inside the zip.

Every AI request and response is saved in the job folder (`llm/NN-draft.json`, `llm/NN-revise.json`, `llm/NN-repair-*.json`), so you can always see exactly what was sent and received. Form suggestions from material are logged in `assist/` on the data volume.

## Configuration (`.env`)

| Variable | Default | Meaning |
|---|---|---|
| `APP_USER` / `APP_PASSWORD` | `admin` / — | The first admin, made on first start (then manage people in the app). The app refuses to start with no accounts and no password, unless `ALLOW_NO_AUTH=true`, which turns sign-in off entirely (trusted local networks only). |
| `OPENAI_API_KEY` | — | Enables OpenAI. Optional: keys can be pasted on the AI keys page instead, and those win. |
| `DEEPSEEK_API_KEY` | — | Enables DeepSeek. Same as above. |
| `VIDIFIER_SECRET` | — | Optional. If set, AI keys are encrypted with a key derived from it instead of `auth/secret.key`. Changing it makes saved keys unreadable (paste them again). |
| `LLM_PROVIDER` | `openai` | Default choice in the form. |
| `OPENAI_MODEL` | `gpt-5.6` | Any chat-completions model that supports JSON mode. |
| `DEEPSEEK_MODEL` | `deepseek-v4-pro` | |
| `OPENAI_BASE_URL` / `DEEPSEEK_BASE_URL` | official endpoints | Change only for a proxy or a compatible gateway. |
| `PORT`, `BIND_ADDRESS` | `8080`, `0.0.0.0` | Where the web UI listens on the host. |
| `DOMAIN` | — | For the `tls` profile. |
| `MAX_SPEC_REPAIRS` | `3` | AI repair attempts for spec-check failures. |
| `MAX_PREFLIGHT_ROUNDS` | `3` | AI repair rounds for renderer preflight failures. |
| `JOB_CONCURRENCY` | `2` | Jobs in the write/check phase at once. The renderer always renders one at a time. |
| `LLM_MAX_TOKENS`, `LLM_TIMEOUT_SECONDS`, `LLM_TEMPERATURE` | `16000`, `300`, unset | AI call limits. |
| `PREFLIGHT_TIMEOUT_MINUTES`, `RENDER_TIMEOUT_MINUTES` | `20`, `90` | Renderer time limits. |

## CI (GitHub Actions)

Every push to `main` and every pull request does the following on a GitHub runner:

1. Builds both images.
2. Runs `doctor`, which checks the pinned toolchain.
3. Runs the renderer's negative tests (planted defects must be caught).
4. Re-renders the approved chain-rule example and compares it against its golden frames and audio fingerprint.
5. Renders a vertical example that uses a brand kit, another voice, pronunciations and captions, and verifies it.
6. Runs the whole Compose stack against a **mock AI**, which deliberately returns a broken spec first, to prove the repair loop works.

Artifacts (videos, storyboard, captions, contact sheets, logs) are attached to the run.

To make a real video with your `OPENAI_API_KEY` secret, go to **Actions → CI → Run workflow**, then tick *Also make a short real video with OpenAI*. Optionally edit the brief. The MP4 is uploaded as the `openai-video` artifact. This costs a few cents of API usage.

## Develop without Docker

Needs Node 22. The renderer additionally needs the pinned toolchain, which is easiest to get from its Docker image.

```bash
cd app && npm ci && npm test   # starts a mock AI, the renderer worker and the app, and checks the whole flow
```

## Limitations

- Supported visuals are what the renderer's components can draw: computation graphs, node/edge diagrams, equations, code panels, tensors, highlights and notes, plus your screenshots for software walkthroughs. Briefs that need photos, screen recordings or 3D won't come out as hoped.
- Walkthroughs use still screenshots: a dialog opening or a menu dropping down needs its own screenshot. Text reading is English-only and can miss very small or low-contrast labels; mark those as regions. Screenshots can be changed later from the video's page.
- Narration voices are Kokoro's English voices (offline). Other languages are not supported yet.
- The AI decides the content. The checks guarantee the video is *well-formed* (it renders, is readable, nothing overlaps, and timing matches the narration), but not that every statement is true. Read the spec, or watch the video, before publishing.
- Renders run one at a time; extra jobs queue. A voice sample waits if a render is running.
- Changing a finished video replaces its MP4 when the new version renders; the earlier specs stay under Versions and can be rebuilt.
