# vidifier renderer: the whole video toolchain in one image, pinned to the versions in toolchain.json.
# Used by docker-compose.yml as a queue worker (bin/worker.mjs); the CLI (bin/explainer.mjs) is the default entrypoint.
# Every install step mirrors a sequence verified on Ubuntu 24.04.
FROM ubuntu:24.04

ENV DEBIAN_FRONTEND=noninteractive LANG=C.UTF-8 TZ=UTC
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl xz-utils unzip ffmpeg fontconfig python3 python3-venv tesseract-ocr \
 && rm -rf /var/lib/apt/lists/*

# ---- Node (exact version, checksum-verified) ----
ARG NODE_VERSION=22.23.5
RUN cd /tmp \
 && curl -fsSLO https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64.tar.xz \
 && curl -fsSL https://nodejs.org/dist/v${NODE_VERSION}/SHASUMS256.txt | grep " node-v${NODE_VERSION}-linux-x64.tar.xz\$" | sha256sum -c - \
 && tar -xJf node-v${NODE_VERSION}-linux-x64.tar.xz -C /usr/local --strip-components=1 \
 && rm node-v${NODE_VERSION}-linux-x64.tar.xz && node -v

# ---- Python 3.13 venv with pinned packages (uv) ----
ARG UV_VERSION=0.9.5
ARG TORCH_VERSION=2.15.0
ENV UV_PYTHON_INSTALL_DIR=/opt/python UV_CACHE_DIR=/tmp/uv-cache
RUN python3 -m venv /opt/bootstrap \
 && /opt/bootstrap/bin/pip install -q uv==${UV_VERSION} \
 && /opt/bootstrap/bin/uv python install 3.13 \
 && /opt/bootstrap/bin/uv venv -q --python 3.13 /opt/venv
ENV VIRTUAL_ENV=/opt/venv PATH=/opt/venv/bin:$PATH
COPY requirements.txt /tmp/requirements.txt
RUN /opt/bootstrap/bin/uv pip install -q -r /tmp/requirements.txt \
 && ( /opt/bootstrap/bin/uv pip install -q --index-url https://download.pytorch.org/whl/cpu torch==${TORCH_VERSION} \
      || /opt/bootstrap/bin/uv pip install -q torch==${TORCH_VERSION} ) \
 && rm -rf /tmp/uv-cache && python3 -c "import torch, kokoro_onnx; print('torch', torch.__version__)"

# ---- Chrome for Testing (same build the pipeline was verified with) + its system libraries ----
ARG CHROME_VERSION=158.0.8127.88
RUN apt-get update \
 && npx --yes @puppeteer/browsers@2 install chrome@${CHROME_VERSION} --path /opt/browsers --install-deps \
 && rm -rf /root/.npm /var/lib/apt/lists/* \
 && /opt/browsers/chrome/linux-${CHROME_VERSION}/chrome-linux64/chrome --version
# The container is the sandbox: run Chrome with --no-sandbox so it works as any (non-root) user.
COPY docker/chrome /usr/local/bin/chrome
RUN chmod 755 /usr/local/bin/chrome && sed -i "s/@CHROME_VERSION@/${CHROME_VERSION}/" /usr/local/bin/chrome && chrome --version
ENV CHROME_PATH=/usr/local/bin/chrome

# ---- Voice models (checksum-verified) ----
ENV EXPLAINER_KOKORO_MODEL=/opt/models/kokoro-v1.0.onnx EXPLAINER_KOKORO_VOICES=/opt/models/voices-v1.0.bin
RUN mkdir -p /opt/models && cd /opt/models \
 && curl -fsSLO https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/kokoro-v1.0.onnx \
 && curl -fsSLO https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/voices-v1.0.bin \
 && echo "7d5df8ecf7d4b1878015a32686053fd0eebe2bc377234608764cc0ef3636a6c5  kokoro-v1.0.onnx" | sha256sum -c - \
 && echo "bca610b8308e8d99f32e6fe4197e7ec01679264efed0cac9140fe9c29f1fbf7d  voices-v1.0.bin" | sha256sum -c - \
 && chmod 644 /opt/models/*

# ---- The pipeline (npm versions exact, from package-lock.json) ----
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund --loglevel=error && rm -rf /root/.npm
COPY bin ./bin
COPY pipeline ./pipeline
COPY components ./components
COPY themes ./themes
COPY schema ./schema
COPY vendor ./vendor
COPY tests ./tests
COPY toolchain.json ./
COPY examples ./examples

# Runs as whatever user `docker run --user` gives it; HOME must be writable for Chrome.
# /data is the volume shared with the app (queue, jobs, cache); owned by uid 1000 so a new volume inherits that.
RUN mkdir -p /data && chown 1000:1000 /data
ENV HOME=/tmp/home EXPLAINER_CACHE=/work/.cache VIDIFIER_DATA=/data HYPERFRAMES_NO_TELEMETRY=1 \
    OMP_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 MKL_NUM_THREADS=1 ORT_INTRA_OP_NUM_THREADS=1
RUN mkdir -p /tmp/home && chmod 1777 /tmp/home && chmod -R a+rX /app /opt
WORKDIR /work
ENTRYPOINT ["node", "/app/bin/explainer.mjs"]
CMD ["doctor"]
