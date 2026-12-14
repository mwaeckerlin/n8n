'use strict';
// The check of API keys, MCP tokens and other credentials n8n accepts without
// the proxy, such as from a container that reaches n8n directly. n8n learns
// the groups of a user only from the headers of the proxy, so such a request
// passes only while its account belongs to a user of the identity provider and
// its last sign-in through the proxy that passed the groups is younger than
// N8N_AUTH_SIGN_IN_MAX_AGE (keyRefusal in settings.cjs). A refused sign-in
// through the proxy, such as of a user no longer in the groups, ends that at
// once (revoke in sign-in.cjs).
//
// Every such credential passes AuthStrategyRegistry of n8n: the public API
// through authenticate, the API keys of the MCP server through
// buildContextFromToken; the OAuth tokens of the MCP server pass
// McpServerMiddlewareService.settleSecurityContext.

const { accountView, keyRefusal } = require('./settings.cjs');
const { PREFIX } = require('./sign-in.cjs');

const GUARDED = Symbol.for('n8n-auth.keys');

// Registry, McpServer: the classes of n8n; persons: its PersonRepository
function guardKeys({ Registry, McpServer, persons, maxAgeMs, now = Date.now }) {
  async function refusalOf(user) {
    if (!user?.id) return null;
    const refusal = keyRefusal(accountView(await persons.findByIdWithRole(user.id)), now(), maxAgeMs);
    return refusal && { user, refusal };
  }

  // the subject of a grant, and the user it acts for where it names one
  async function grantRefusal(grant) {
    for (const user of [grant?.subject, grant?.actor]) {
      const refused = await refusalOf(user);
      if (refused) return refused;
    }
    return null;
  }

  function log(where, { user, refusal }) {
    console.warn(`${PREFIX} refused the credential of ${user.email ?? user.id}${where}: ${refusal}`);
  }

  const registry = Registry.prototype;
  if (!registry[GUARDED]) {
    const { authenticate, buildContextFromToken } = registry;
    registry.buildContextFromToken = async function guardedBuildContextFromToken(token, options) {
      const grant = await buildContextFromToken.call(this, token, options);
      if (!grant) return grant;
      const refused = await grantRefusal(grant);
      if (!refused) return grant;
      log('', refused);
      return false;
    };
    registry.authenticate = async function guardedAuthenticate(req) {
      const result = await authenticate.call(this, req);
      if (!result?.authenticated) return result;
      const refused = (await refusalOf(req.user)) ?? (await grantRefusal(req.tokenGrant));
      if (!refused) return result;
      log(` on ${req.method} ${req.path}`, refused);
      req.user = undefined;
      req.tokenGrant = undefined;
      return { authenticated: false, challenges: [] };
    };
    registry[GUARDED] = true;
  }

  const mcp = McpServer.prototype;
  if (!mcp[GUARDED]) {
    const { settleSecurityContext } = mcp;
    mcp.settleSecurityContext = async function guardedSettleSecurityContext(req, res, next, inbound, context) {
      const refused = await refusalOf(context?.subject);
      if (!refused) return await settleSecurityContext.call(this, req, res, next, inbound, context);
      log(` on ${req.method} ${req.path}`, refused);
      // the reason n8n itself gives for a token whose user it does not know
      await this.refuseAdmitted(req, res, inbound, context, 'unknown-subject');
    };
    mcp[GUARDED] = true;
  }
}

module.exports = { guardKeys };
