# syntax=docker/dockerfile:1
# Bounty Hunter bot — Node. Boards are Discord embeds; the only image is the
# cappers raffle wheel GIF (@napi-rs/canvas: prebuilt, no Cairo/Pango needed,
# but it needs a font on the system or the names come out blank).
FROM node:20-bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends fonts-dejavu-core && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Install deps first (better layer caching).
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# App source.
COPY . .

# No inbound HTTP server — this is a Discord gateway client, so nothing is exposed.
CMD ["node", "index.js"]
