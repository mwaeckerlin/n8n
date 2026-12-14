# Changelog

- 2026-12-14 **1.0.0**
  - n8n of the newest upstream image, run as its unprivileged user.
  - Users who signed in at the identity provider in front of n8n, such as an Authentik outpost behind Traefik, land in the editor without the sign-in form of n8n; only the proxy in the trusted network can sign users in.
  - n8n creates the account at the first sign-in, the first member of the admin group becomes the owner, and the groups decide the role; users in no group are refused with a message that names the groups.
  - n8n finds an account by the user ID of the identity provider first, so a user who changed the email keeps the account, and a changed email signs in to no other account.
  - An account from before the sign-in through the proxy, such as an owner with workflows, signs in only after an administrator links it to a username of the identity provider with `n8n-users link`, also where the user has another email there. `n8n-users list` and `n8n-users unlink` show and remove the links.
  - API keys and MCP tokens work only while their user signed in through the proxy with the groups within `N8N_AUTH_SIGN_IN_MAX_AGE`, default 8 hours, and stop at once when the proxy shows the user without a group; the public API and the MCP server check the groups of the proxy and issue no cookie.
  - The owner setup of n8n is closed, so nobody who reaches n8n directly makes himself its owner; until the sign-in is in place, n8n answers with 503.
  - The sign-in form of n8n refuses every account of a user of the identity provider, so such a user signs in only through the identity provider.
  - The sign-in and `n8n-users` read the settings of an account again in the transaction that writes them, locked on PostgreSQL.
  - The sign-out of n8n leads to the sign-out of the Authentik outpost (`N8N_AUTH_SIGN_OUT_URL`, with the path prefix where the proxy serves n8n below one), a later visit of the sign-in page leads into the editor, and the session cookie is bound to the browser ID of the editor.
  - The start stops for a trusted network of every address and for an empty admin group.
  - Webhooks answer callers without an account; behind the forward auth they answer the signed-in user without a cookie.
  - The image has a health check on `/healthz/readiness`.
  - The image build and the start stop with a clear message when a new n8n lacks a part the sign-in uses, and every published image passed the end-to-end test against the newest n8n.
