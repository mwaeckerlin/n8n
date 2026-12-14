# n8n of the upstream image with the sign-in through a trusted proxy.
#
# The upstream image is the product: n8n with its nodes, its editor and its
# task runners. This build adds the external hook in app/ and loads it through
# EXTERNAL_HOOK_FILES, and the command n8n-users. The hook uses internals of
# n8n, so the build stops when the n8n of the base image lacks one of them.
FROM n8nio/n8n:latest
# owned by root, so the user node cannot change the sign-in
COPY app/settings.cjs app/internals.cjs app/sign-in.cjs app/keys.cjs app/hook.cjs app/check-internals.cjs app/users.cjs app/database.cjs app/healthcheck.cjs /opt/n8n-auth/
COPY --chmod=755 app/n8n-users.cjs /opt/n8n-auth/
USER root
RUN ln -s /opt/n8n-auth/n8n-users.cjs /usr/local/bin/n8n-users
USER node
RUN node /opt/n8n-auth/check-internals.cjs
ENV EXTERNAL_HOOK_FILES=/opt/n8n-auth/hook.cjs
# ready once the database is migrated and the hook has put the sign-in in place
HEALTHCHECK --interval=30s --timeout=10s --start-period=5m --start-interval=5s \
    CMD ["node", "/opt/n8n-auth/healthcheck.cjs"]
