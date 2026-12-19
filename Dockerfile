FROM node:22-alpine
WORKDIR /app
COPY package.json ./
COPY functions ./functions
COPY lib ./lib
COPY public ./public
COPY server.js ./
EXPOSE 3000
CMD ["node", "server.js"]
