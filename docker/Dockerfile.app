# L'application complète, comme en production mais avec le stockage sur disque :
# build Angular, puis backend Express qui le sert. Aucune variable S3_* : les
# tests n'écrivent jamais dans Backblaze B2.
FROM node:22-bookworm-slim AS frontend
WORKDIR /app/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

FROM node:22-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app/backend
COPY backend/package.json backend/package-lock.json ./
RUN MONGOMS_DISABLE_POSTINSTALL=1 npm ci --omit=dev
COPY backend/src ./src
# config.js cherche le build à ../../frontend/dist/sharing-platform/browser
COPY --from=frontend /app/frontend/dist /app/frontend/dist
EXPOSE 3000
CMD ["node", "src/server.js"]
