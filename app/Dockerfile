# vidifier app: web UI + API + the fixed procedure that calls OpenAI or DeepSeek.
# Build context is the repository root (it copies the renderer's validator, schema, theme and examples).
FROM node:22.23.5-bookworm-slim

# Tesseract reads the text on uploaded screenshots (walkthrough videos)
RUN apt-get update && apt-get install -y --no-install-recommends tesseract-ocr tesseract-ocr-eng && rm -rf /var/lib/apt/lists/*

WORKDIR /srv/app
COPY app/package.json app/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund --loglevel=error && npm cache clean --force

COPY app/src ./src
COPY app/public ./public
# The renderer pieces the app needs to check drafts and build prompts. It never renders anything itself.
COPY renderer/pipeline/validate.mjs renderer/pipeline/util.mjs renderer/pipeline/look.mjs renderer/pipeline/screens.mjs renderer/pipeline/ocr.mjs ./renderer/pipeline/
COPY renderer/schema ./renderer/schema
COPY renderer/themes ./renderer/themes
COPY renderer/examples/chain-rule/video.yaml renderer/examples/chain-rule/compute.py ./renderer/examples/chain-rule/
COPY renderer/examples/k8s-request/video.yaml ./renderer/examples/k8s-request/
COPY renderer/examples/k8s-short/video.yaml renderer/examples/k8s-short/logo.svg ./renderer/examples/k8s-short/
COPY renderer/examples/sheet-walkthrough/video.yaml ./renderer/examples/sheet-walkthrough/

ENV NODE_ENV=production PORT=8080 VIDIFIER_DATA=/data RENDERER_DIR=/srv/app/renderer
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "src/server.mjs"]
