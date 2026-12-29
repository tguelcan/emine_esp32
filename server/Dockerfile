FROM oven/bun:1.4.5-slim
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production
COPY fonts fonts
COPY src src
ENV DATA_DIR=/data
RUN mkdir -p /data
CMD ["bun", "src/main.ts"]
