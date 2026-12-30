# RealUptime Monitor agent.
#
# Two stages on purpose. The build stage compiles TypeScript; the runtime
# stage receives the compiled dist/ and nothing else, so the shipped image
# contains no compiler, no tests and no source. Official images are built
# from this same source, signed with cosign, and published to GHCR (see
# README.md, "Verifying the image"); an image you build here is functionally
# identical but carries no signature.

FROM node:22.24.0-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400 AS build
WORKDIR /agent
COPY package.json tsconfig.json tsconfig.build.json ./
COPY *.ts ./
RUN npm install --no-audit --no-fund && npm run build

FROM node:22.24.0-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-v*
RUN addgroup -S agent && adduser -S agent -G agent
USER agent
WORKDIR /agent
COPY --from=build /agent/dist ./dist
ENTRYPOINT ["node", "dist/agent.js"]
