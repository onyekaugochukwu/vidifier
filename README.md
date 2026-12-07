# vidifier

Describe an explainer video in a form, and vidifier makes it: a narrated 1080p MP4 with animated diagrams, equations and highlights, in the style of the chain-rule and Kubernetes explainers.

There is no agent and no "intelligence harness". The app is a fixed program. It makes exactly two kinds of AI call, both to **OpenAI or DeepSeek**:

1. **Draft** — turn your brief into a video spec (YAML) and, if numbers are needed, a small `compute.py`.
2. **Repair** — if a check fails, send the exact error messages back and ask for a corrected spec.

All other work is ordinary deterministic code: schema validation, TeX parsing, layout, speech synthesis (Kokoro, offline), timing, visual QA, rendering (HyperFrames + headless Chrome), and a final check of the rendered frames. The same spec always gives the same video.

```
 brief ──► [AI: draft] ──► checks ──fail──► [AI: repair] (≤3)
                              │ ok
                              ▼
                   renderer preflight (compute, bind, timing, layout QA)
                              │ fail ──► [AI: repair] (≤3 rounds)
                              ▼ ok
                   renderer render ──► verify frames ──► MP4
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
nano .env            # set APP_PASSWORD and OPENAI_API_KEY (and/or DEEPSEEK_API_KEY)
docker compose up -d --build
```

The first build takes 10–20 minutes (it downloads Chrome, PyTorch CPU and the speech model, and checks their checksums). After that, open `http://<server>:8080` and sign in as `admin` with your `APP_PASSWORD`.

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

1. **New video:** give a title and say what it should explain. Optionally, also give:
   - the audience and length;
   - facts or wording that must be used;
   - style notes;
   - which AI to use;
   - whether to burn in captions.
2. The job page shows each step: *Write spec → Check → Preflight → Render → Done*, with how many repairs were needed. A 2-minute video usually takes about 5–15 minutes on a 4-core machine. Rendering takes most of that time.
3. When it's done you get:
   - the MP4;
   - a contact sheet of key frames;
   - the verification report;
   - the spec itself.
4. **Spec tab:** edit the YAML or `compute.py` by hand and press *Rebuild*. This makes no AI call.
5. If a job fails, the error card lists the exact problems. *Retry* resumes from the last good step.
6. **Already have a spec?** Open *Or build from a spec you wrote* on the New video page. It runs the same checks and render, with no AI involved.

Every AI request and response is saved in the job folder (`llm/NN-draft.json`, `llm/NN-repair.json`), so you can always see exactly what was sent and received.

## Configuration (`.env`)

| Variable | Default | Meaning |
|---|---|---|
| `APP_USER` / `APP_PASSWORD` | `admin` / — | Basic-auth login. The app refuses to start without a password unless `ALLOW_NO_AUTH=true`. |
| `OPENAI_API_KEY` | — | Enables OpenAI. |
| `DEEPSEEK_API_KEY` | — | Enables DeepSeek. |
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
5. Runs the whole Compose stack against a **mock AI**, which deliberately returns a broken spec first, to prove the repair loop works.

Artifacts (video, contact sheet, logs) are attached to the run.

To make a real video with your `OPENAI_API_KEY` secret, go to **Actions → CI → Run workflow**, then tick *Also make a short real video with OpenAI*. Optionally edit the brief. The MP4 is uploaded as the `openai-video` artifact. This costs a few cents of API usage.

## Develop without Docker

Needs Node 22. The renderer additionally needs the pinned toolchain, which is easiest to get from its Docker image.

```bash
cd app && npm ci && npm test   # starts a mock AI, the renderer worker and the app, and checks the whole flow
```

## Limitations

- Supported visuals are what the renderer's components can draw: computation graphs, node/edge diagrams, equations, code panels, tensors, highlights and notes. Briefs that need photos, screen recordings or 3D won't come out as hoped.
- Narration uses one Kokoro voice (English, offline), so it sounds the same in every video.
- The AI decides the content. The checks guarantee the video is *well-formed* (it renders, is readable, nothing overlaps, and timing matches the narration), but not that every statement is true. Read the spec, or watch the video, before publishing.
- Renders run one at a time; extra jobs queue.
