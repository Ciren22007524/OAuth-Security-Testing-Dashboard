# 執行期只用 Node 內建模組，不需要 npm install。
FROM node:24.5.0-alpine
WORKDIR /app
COPY package.json ./
COPY src src
COPY public public
COPY scripts scripts
RUN mkdir -p /data && chown node:node /data
USER node
ENV HOST=0.0.0.0 \
    PORT=3000 \
    DASHBOARD_ENVIRONMENTS_FILE=/data/environments.json
EXPOSE 3000
VOLUME /data
HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -q -O /dev/null "http://127.0.0.1:${PORT}/api/health" || exit 1
CMD ["node", "--use-env-proxy", "src/server.js"]
