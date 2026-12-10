FROM node:22-bookworm-slim AS build
WORKDIR /app

# FFmpeg is required by the MP3 and Ogg/Opus live encoders.
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg   && rm -rf /var/lib/apt/lists/*

COPY package.json ./
COPY bun.lock ./
RUN npm install --no-audit --no-fund

COPY . .
RUN npm run build

ENV NODE_ENV=production
ENV PORT=3000
EXPOSE 3000

CMD ["npm", "run", "start"]
