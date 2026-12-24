# syntax=docker/dockerfile:1

# --- production dependencies -------------------------------------------------
# A separate install rather than pruning the build stage's tree: pnpm's default
# symlinked layout does not survive a COPY between stages, so this one asks for
# a hoisted layout that does.
FROM node:26-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS deps
# Node stopped bundling corepack with 25, so it is installed, pinned, before it
# is enabled. It still reads the pnpm version from package.json's
# `packageManager`, which keeps that field the one place the version is named.
RUN npm install -g corepack@0.36.0 && corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
RUN pnpm install --frozen-lockfile --prod --ignore-scripts --config.node-linker=hoisted

# --- build -------------------------------------------------------------------
FROM node:26-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS build
RUN npm install -g corepack@0.36.0 && corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
RUN pnpm install --frozen-lockfile --ignore-scripts
COPY . .
# `--ignore-scripts` above skipped the prepare hook, so the message catalogs are
# compiled explicitly. This is the step that fixes the locale set into the
# image: LOCALES can only ever select a subset of what is compiled here.
RUN pnpm paraglide:compile && pnpm build
# The storage directory is created here so the runtime volume inherits its
# ownership — distroless:nonroot cannot chown anything at start.
RUN mkdir -p /data/storage && chown -R 65532:65532 /data

# --- runtime -----------------------------------------------------------------
# distroless publishes Node 26 on Debian 13 only, which is why the build stages
# above are trixie as well: one Node major and one Debian release throughout.
FROM gcr.io/distroless/nodejs26-debian13:nonroot@sha256:1999add58ac3e8267655ac284abb7a518edd4bc39c2d41fa77beb50844421661 AS runtime
WORKDIR /app

COPY --from=deps  /app/node_modules ./node_modules
COPY --from=build /app/build        ./build
# The migrations travel with the image: the server applies them at start unless
# RUN_MIGRATIONS=false.
COPY --from=build /app/drizzle      ./drizzle
# The operator commands docs/self-hosting.md names: migrations on their own
# (§7), the bounds check before an upgrade (§7) and the activity-id rebuild
# after a restore or a move (§6). Each file by name, so tools/dev-idp never
# reaches the image.
COPY --from=build /app/tools/migrate.js /app/tools/activity-ids.js /app/tools/rebuild-activity-ids.js ./tools/
# The server starts this one as a process of its own to draw an uploaded file's first page.
COPY --from=build /app/tools/draw-thumbnail.js ./tools/
# The agreement typefaces travel with the image too: a missing face is a
# failure that first appears when somebody signs a contract.
COPY --from=build /app/assets       ./assets
COPY --from=build /app/package.json ./package.json
COPY --from=build --chown=65532:65532 /data /data

ENV NODE_ENV=production \
    PORT=3000 \
    STORAGE_DIR=/data/storage \
    BODY_SIZE_LIMIT=40M

EXPOSE 3000

# Exec form with the interpreter's full path: distroless has no shell for the
# CMD-SHELL form (`docker run --health-cmd` is always that form), and `node` is
# not on its PATH. adapter-node listens only once `init` has finished, so a 200
# means migrations ran; the start period covers a slow migration, and a first
# success ends it early. PORT is fixed above, and the address is loopback, which
# a HOST=127.0.0.1 deployment still answers on.
HEALTHCHECK --interval=10s --timeout=5s --start-period=300s --retries=3 \
  CMD ["/nodejs/bin/node", "-e", "fetch('http://127.0.0.1:3000/healthz').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
USER 65532:65532

CMD ["build/index.js"]
