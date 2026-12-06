FROM node:24-alpine

WORKDIR /app
ENV NODE_ENV=production

COPY package*.json ./
RUN npm ci --omit=dev && mkdir logs && chown node:node logs

COPY . .

USER node
EXPOSE 42069
CMD ["node", "server.js"]
