FROM node:26.15.1-alpine3.24 AS data

ARG DATA_SOURCE_URL=https://github.com/dfpc-coe/CloudTAK-Data/archive/refs/tags/v1.3.0.zip
ARG USE_LOCAL_ZIP=false

WORKDIR /tmp/data

COPY api/data.zip* ./

RUN if [ "$USE_LOCAL_ZIP" != "true" ]; then wget -O data.zip "$DATA_SOURCE_URL"; fi \
    && unzip -q data.zip \
    && mkdir /data \
    && cd CloudTAK-Data-* \
    && cp -r basemaps /data/ \
    && if [ -f build.ts ]; then \
        npm install --omit=dev \
        && npm run build -- /data; \
    else \
        cp -r iconsets /data/; \
    fi


# https://hub.docker.com/_/node
FROM node:26.15.1-alpine3.24 AS node

# TAK-NZ: build on the machine that runs the build, not on the target platform.
#
# The image is linux/arm64 (Graviton). Built on an x86 host that runs under QEMU
# emulation, which made the lint, vue-tsc and tsc steps below take about 20 minutes on every
# code change (eslint and vue-tsc 680 s, tsc 500 s; natively they take under a minute).
# None of those steps produce anything that depends on the CPU: they emit JavaScript, CSS
# and HTML. So they run in this stage on $BUILDPLATFORM (native), and the final stage,
# which is the target platform, only installs the runtime dependencies (those can have
# native code, such as sharp) and copies the built files in. On a native arm64 builder, such
# as CI, the two platforms are the same and nothing changes.
FROM --platform=$BUILDPLATFORM node:26.15.1-alpine3.24 AS build
ENV HOME=/home/etl
ARG WEB_PLUGINS
# The commits the plugins are at. Not read by anything: it is in the command below so that Docker
# does not reuse a cached clone when a plugin repository has moved on and the URLs have not
ARG WEB_PLUGINS_REV
# git for web plugins (bin/plugin.ts), the rest for dependencies that have to compile. gcompat: the type-aware
# oxlint (oxlint-tsgolint, v14.20.1) is a glibc binary
RUN apk add --no-cache git gcompat libstdc++ python3 make bash g++

# TAK-NZ: `npm ci` rather than upstream's `npm install`, for both api/ and app/.
#
# The lockfiles are committed, but `npm install` is free to resolve newer
# versions inside the declared ranges and rewrite the lock during the build - so
# the committed lock was not authoritative and two builds of the same commit
# could differ. That is how maplibre-gl 6.4.1 arrived under `^6.0.0` and broke
# vector-basemap hillshading and flooded the console with source-layer warnings,
# with no commit of ours to point at.
#
# `npm ci` installs exactly the lockfile, so a commit always builds the same way,
# while upstream stays free to bump ranges whenever it likes. It also fails the
# build if the lock and package.json disagree, which is where we want to find
# that out.
WORKDIR $HOME/api
ADD api/package.json ./
ADD api/package-lock.json ./
RUN npm ci

WORKDIR $HOME/app
ADD app/package.json ./
ADD app/package-lock.json ./
# The share-intake plugin is a file: dependency, so it has to exist before the install
COPY app/src-cap/ ./src-cap/
RUN npm ci

COPY api/ $HOME/api/
COPY tasks/pmtiles/derived-types.d.ts $HOME/tasks/pmtiles/derived-types.d.ts
COPY app/ $HOME/app/

WORKDIR $HOME/api
RUN WEB_PLUGINS="$WEB_PLUGINS" WEB_PLUGINS_REV="$WEB_PLUGINS_REV" node bin/plugin.ts

RUN cd ../app \
    && npm run lint \
    && npm run check \
    && npm run build

RUN npm run lint \
    && npm run build

# https://hub.docker.com/_/nginx
FROM nginx:alpine3.24

EXPOSE 5000

ENV HOME=/home/etl
WORKDIR $HOME

ARG API_URL

# gcompat: CI lints the API in this image, and the type-aware oxlint (oxlint-tsgolint) is a glibc binary
RUN apk add --no-cache git gcompat libstdc++ python3 make bash g++ openssl postgresql-client grep wget unzip perf

COPY --from=node /usr/local/bin/node /usr/local/bin/
COPY --from=node /usr/local/include/node /usr/local/include/node
COPY --from=node /usr/local/lib/node_modules /usr/local/lib/node_modules

RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
    && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx

# Runtime dependencies of the API, installed for the target platform. The app (web frontend)
# needs none: it is served as the static files built above.
WORKDIR $HOME/api
ADD api/package.json ./
ADD api/package-lock.json ./
RUN npm ci

COPY api/ $HOME/api/
COPY --from=build $HOME/api/dist $HOME/api/dist
COPY --from=build $HOME/app/dist $HOME/app/dist

COPY --from=data /data/ dist/data/

CMD ["./start"]
