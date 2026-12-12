FROM oven/bun:1 AS app
WORKDIR /app

# FFmpeg powers the continuous MP3 and Ogg/Opus encoders.
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg \
  && rm -rf /var/lib/apt/lists/*

# Install exactly the dependencies recorded by bun.lock.
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

COPY . .

# Build the Vite frontend assets served by the Express process.
RUN bun run build

ENV NODE_ENV=production
ENV PORT=3000
EXPOSE 3000

# Bun executes the TypeScript Express server directly; no tsx runtime shim.
CMD ["bun", "run", "server.ts"]
