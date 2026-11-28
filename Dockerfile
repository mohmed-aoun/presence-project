# Presence app: API + pages in one container. The database lives in the /data volume.
FROM node:22-slim
ENV NODE_ENV=production \
    PORT=3000 \
    DB_FILE=/data/presence.db
WORKDIR /app
COPY server/package.json server/package-lock.json server/
RUN cd server && npm ci --omit=dev
COPY . .
RUN mkdir -p /data && chown node:node /data
USER node
WORKDIR /app/server
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD node -e "fetch('http://localhost:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "src/server.js"]
