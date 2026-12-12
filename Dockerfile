FROM node:22-alpine

WORKDIR /app
COPY package.json server.mjs ./
COPY lib ./lib
COPY site ./site

ENV HOST=0.0.0.0
ENV PORT=4173
EXPOSE 4173

CMD ["node", "server.mjs"]
