# One container: sync API + MCP endpoint + the web app.
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN npm ci
COPY . .
RUN npm run build

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production PORT=8787 DATA_DIR=/data
COPY --from=build /app /app
VOLUME /data
EXPOSE 8787
# Node itself, not npm: npm stands between the container and the server, which must hear SIGTERM to store
# what people are typing before a deploy replaces it.
CMD ["node", "--import", "tsx", "apps/server/src/index.ts"]
