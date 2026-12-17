FROM node:22-alpine

# BRANCH GUARD: refuses to build unless the checkout is on main (scripts/branch-guard.sh says why). This image's
# context is ./digital-wall, so the repo root is passed as the named context "repo" (docker-compose.yml,
# additional_contexts). Build it through compose; a bare `docker build ./digital-wall` has no "repo" context.
ARG ALLOW_NON_MAIN_BUILD=0
COPY --from=repo scripts/branch-guard.sh .git/HEAD /tmp/branch-guard/
RUN sh /tmp/branch-guard/branch-guard.sh /tmp/branch-guard/HEAD "$ALLOW_NON_MAIN_BUILD" && rm -rf /tmp/branch-guard

WORKDIR /app

COPY package*.json ./
RUN npm install

COPY . .
# Permissions (docs/permissions.md): the catalogue and grants shared with the portal and the agent, at the path the
# server imports them from (../lib/permissions from /app).
COPY --from=repo lib/permissions /lib/permissions
# Client scope (Stage 5): lib/client-scope.mjs imports ../../lib/clients/scope.mjs. Missing on 2026-10-25 → crash loop.
COPY --from=repo lib/clients /lib/clients
# The one NOTAM parser (2026-11-10): lib/notam-check.mjs imports ../../shared/notam-parse.mjs. Missing → crash loop.
COPY --from=repo shared/notam-parse.mjs /shared/notam-parse.mjs
# The NOTAM alert categories' defaults (2026-12-13): lib/notam-rules.mjs imports ../../shared/notam-groups.mjs. Missing → crash loop.
COPY --from=repo shared/notam-groups.mjs /shared/notam-groups.mjs
# The one service-status filter (2026-12-13): server.mjs and lib/client-scope.mjs import ../shared/service-status.mjs. Missing → crash loop.
COPY --from=repo shared/service-status.mjs /shared/service-status.mjs
# The one email layout (2026-11-10): server.mjs, lib/notam-check.mjs and lib/aip-send.mjs import ../shared/email/*.mjs.
COPY --from=repo shared/email /shared/email
# No secret in the image, or no image: the wall's .env and data/ (device keys) stay out (.dockerignore, compose mounts
# data/ at run time). docs/security-image-secrets.md.
COPY --from=repo scripts/check-image-secrets.mjs /tmp/check-image-secrets.mjs
RUN node /tmp/check-image-secrets.mjs /app && rm /tmp/check-image-secrets.mjs

EXPOSE 5173

CMD ["npm", "run", "dev"]
