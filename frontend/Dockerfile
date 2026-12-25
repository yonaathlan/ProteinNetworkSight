# syntax=docker/dockerfile:1

FROM node:20-bookworm-slim AS dev

# Create app directory
WORKDIR /usr/src/app

# Install app dependencies
COPY package*.json ./

RUN --mount=type=cache,target=/root/.npm \
    npm ci --legacy-peer-deps || npm install --legacy-peer-deps

COPY . .
EXPOSE 3000
CMD [ "npm", "start" ]

FROM dev AS prod
RUN NODE_OPTIONS="--max-old-space-size=4096" npm run build
CMD [ "npm", "start" ]
