# ほいくAI（AWS版）のイメージ。ビルドなし（Node 22.18 以上が .ts をそのまま実行する）。
ARG NODE_IMAGE=public.ecr.aws/docker/library/node:22-bookworm-slim

# 1 段目：動かすのに要る部品だけを入れる
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

# 2 段目：動かすもの
FROM ${NODE_IMAGE}
ENV NODE_ENV=production PORT=8080 DATA_DIR=/tmp/hoiku-data
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY server ./server
COPY web ./web
COPY tools ./tools
COPY infra/certs ./infra/certs
# 版が足りない Node で作ってしまったら、ここで止める
RUN node -e "const [a,b]=process.versions.node.split('.').map(Number); if(a<22||(a===22&&b<18)){console.error('Node 22.18+ required: '+process.version);process.exit(1)}"
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
STOPSIGNAL SIGTERM
CMD ["node", "server/main.ts"]
