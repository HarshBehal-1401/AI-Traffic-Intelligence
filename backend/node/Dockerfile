FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json ./
RUN npm install --omit=dev && npm cache clean --force
COPY src ./src
RUN mkdir -p /app/data && chown -R node:node /app
USER node
EXPOSE 5001
VOLUME ["/app/data"]
HEALTHCHECK --interval=15s --timeout=3s CMD wget -qO- http://127.0.0.1:5001/health || exit 1
CMD ["node", "src/server.js"]
