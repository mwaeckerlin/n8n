# The image under test with one check of the sign-in taken out (mutate.cjs),
# named by the build argument MUTATION, for the mutant ranges of
# tests/run-e2e.sh, whose tests must fail on it
ARG E2E_APP_IMAGE
FROM ${E2E_APP_IMAGE:?}
ARG MUTATION
USER root
COPY mutate.cjs /usr/local/lib/n8n-auth-mutate.cjs
RUN node /usr/local/lib/n8n-auth-mutate.cjs /opt/n8n-auth "${MUTATION:?}"
USER node
