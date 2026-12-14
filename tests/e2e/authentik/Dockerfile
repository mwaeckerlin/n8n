# tests/run-e2e.sh passes the newest Authentik release as AUTHENTIK_VERSION;
# the build stops without it
ARG AUTHENTIK_VERSION
FROM ghcr.io/goauthentik/server:${AUTHENTIK_VERSION:?}
COPY --chown=1000:1000 blueprints /blueprints/custom
USER 1000:1000
