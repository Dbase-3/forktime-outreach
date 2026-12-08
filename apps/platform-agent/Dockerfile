# Minti's voice agent, for LiveKit Cloud (`pnpm deploy:platform-agent`).
# Built from a staging folder that scripts/deploy.sh fills: src/, a package.json
# whose @outreach/core points at ./core, core/ (its package.json + dist), and
# models/turn-detector/ (the text turn model, from this machine's cache).
FROM node:22-slim

RUN apt-get update && apt-get install -y python3 make g++ ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY core/ ./core/
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY src/ ./src/

# ---- The text turn models, baked in (as Forktime's agent does) ----
# Loading @livekit/agents-plugin-livekit starts BOTH its runners when the worker
# starts (multilingual v0.4.1-intl, which calls use, and English v1.2.2-en), and
# either one missing crashes the worker. Each loads only from local files:
#   1. onnx/model_q8.onnx + languages.json from the HuggingFace hub cache,
#      $HOME/.cache/huggingface/hub/models--livekit--turn-detector/snapshots/<commit>/
#      (a tag resolves through refs/<tag>; the image runs as root, so $HOME=/root);
#   2. the tokenizer files from transformers.js's local model path,
#      <@huggingface/transformers>/models/livekit/turn-detector/.
# HuggingFace refuses the JS downloader for the model file, so `download-files`
# can't fetch it in a fresh image: deploy.sh stages the files and they're copied here.
ARG TD_COMMIT=87e35fcb1e60a569bea70346191c4886ea92e281
ARG TD_REVISION=v0.4.1-intl
ARG TD_EN_COMMIT=ebcab0c09c2b62d926e92180d364df3aaae68a09
ARG TD_EN_REVISION=v1.2.2-en
ARG TD_HUB=/root/.cache/huggingface/hub/models--livekit--turn-detector
COPY models/turn-detector/onnx/model_q8.onnx ${TD_HUB}/snapshots/${TD_COMMIT}/onnx/model_q8.onnx
COPY models/turn-detector/languages.json ${TD_HUB}/snapshots/${TD_COMMIT}/languages.json
COPY models/turn-detector/en/onnx/model_q8.onnx ${TD_HUB}/snapshots/${TD_EN_COMMIT}/onnx/model_q8.onnx
COPY models/turn-detector/en/languages.json ${TD_HUB}/snapshots/${TD_EN_COMMIT}/languages.json
COPY models/turn-detector/tokenizer/ /opt/turn-detector-tokenizer/
RUN mkdir -p "${TD_HUB}/refs" \
    && printf '%s' "${TD_COMMIT}" > "${TD_HUB}/refs/${TD_REVISION}" \
    && ln -sfn "${TD_COMMIT}" "${TD_HUB}/snapshots/${TD_REVISION}" \
    && printf '%s' "${TD_EN_COMMIT}" > "${TD_HUB}/refs/${TD_EN_REVISION}" \
    && ln -sfn "${TD_EN_COMMIT}" "${TD_HUB}/snapshots/${TD_EN_REVISION}" \
    && baked=0 \
    && for pj in $(find node_modules -path '*/@huggingface/transformers/package.json' -not -path '*/models/*'); do \
         tf=$(dirname "$pj"); \
         mkdir -p "$tf/models/livekit/turn-detector" \
           && cp /opt/turn-detector-tokenizer/*.json "$tf/models/livekit/turn-detector/" \
           && baked=1; \
       done \
    && { [ "$baked" = 1 ] || { echo "turn model bake: @huggingface/transformers not installed" >&2; exit 1; }; } \
    && rm -rf /opt/turn-detector-tokenizer

ENV NODE_ENV=production
CMD ["node", "src/agent.js", "start"]
