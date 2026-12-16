# ほいくAI（Google Cloud 版）のイメージ。Cloud Run で動かす。ビルドなし（Node 22.18 以上が .ts をそのまま実行する）。
# もとのイメージは差しかえられる（例：--build-arg NODE_IMAGE=mirror.gcr.io/library/node:22-bookworm-slim）
ARG NODE_IMAGE=node:22-bookworm-slim

# 1 段目：動かすのに要る部品だけを入れる
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY package.json package-lock.json ./
# npm_ca は任意：通信を中継するプロキシの下で作るときだけ、その CA を --secret id=npm_ca,src=… で渡す（Cloud Build では要らない）
RUN --mount=type=secret,id=npm_ca,required=false \
    if [ -s /run/secrets/npm_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/npm_ca; fi; \
    npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

# 2 段目：動かすもの
FROM ${NODE_IMAGE}
# PORT は Cloud Run が入れる（既定 8080）。ここの値は、手元の docker run 用。
# DATA_DIR は、DB の接続先がないとき（お試し）だけ使う。Cloud Run の /tmp はメモリの上なので、本番では必ず Cloud SQL につなぐ。
ENV NODE_ENV=production PORT=8080 DATA_DIR=/tmp/hoiku-data
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY certs ./certs
COPY server ./server
COPY web ./web
COPY tools ./tools
# 版が足りない Node で作ってしまったら、ここで止める
RUN node -e "const [a,b]=process.versions.node.split('.').map(Number); if(a<22||(a===22&&b<18)){console.error('Node 22.18+ required: '+process.version);process.exit(1)}"
# root でない利用者で動かす
# 作業元が 0600 の環境でも、実行ユーザーから読み取れるようにする。書き込みは許可しない。
RUN chmod -R a+rX,go-w package.json server web tools certs
USER node
EXPOSE 8080
# 手元の docker 用（Cloud Run は これを見ない。Cloud Run の確かめは infra/ の startup／liveness probe）
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
# Cloud Run は止める前に SIGTERM を送り、10 秒待つ。npm や sh をはさまず node を直接起動するので、SIGTERM がアプリに届く（server/main.ts が受けて、静かに終わる）
STOPSIGNAL SIGTERM
CMD ["node", "server/main.ts"]
