'use strict';
// External hook of n8n (EXTERNAL_HOOK_FILES). With the sign-in switched on, its
// load puts a guard first into the router of n8n, which answers every request
// but the health check with 503 until the hook n8n.ready has put the middleware
// of sign-in.cjs right after n8n's cookie parser, the check of keys.cjs, the
// closed owner setup and the closed sign-in form for the accounts of users of
// the identity provider in place: n8n serves its routes, its owner setup among
// them, before it calls n8n.ready. n8n treats every key of module.exports as a
// hook, so this file exports nothing else.

const { ConfigurationError, settings, sessionlessPrefixes, keyedPrefixes, logoutPath } = require('./settings.cjs');
const { InternalsError, loadInternals, services } = require('./internals.cjs');
const { PREFIX, createSignIn, createStartGuard, closeOwnerSetup, closeSignInForm } = require('./sign-in.cjs');
const { guardKeys } = require('./keys.cjs');

// n8n stops when the load of a hook file or a hook fails; the log names why
function fail(error) {
  console.error(`${PREFIX} ${error instanceof ConfigurationError || error instanceof InternalsError ? error.message : (error.stack ?? error)}`);
  throw error;
}

let configuration;
try {
  configuration = settings(process.env);
} catch (error) {
  fail(error);
}

// moves the layer that app.use just appended to the given place in the router
function place(app, handle, version, index) {
  const stack = app?.router?.stack;
  if (!Array.isArray(stack)) throw new InternalsError(`n8n ${version} has no express router stack where the sign-in expects it`);
  app.use(handle);
  const layer = stack.pop();
  if (layer?.handle !== handle) throw new InternalsError(`n8n ${version} did not append the middleware of the sign-in to its router stack`);
  stack.splice(typeof index === 'function' ? index(stack) : index, 0, layer);
}

// the guard of the main instance from the load of this hook to n8n.ready; null
// where the sign-in is off or the instance serves no editor
function startGuard() {
  if (!configuration.networks) return null;
  const internals = loadInternals();
  const { Container } = internals;
  if (Container.get(internals.InstanceSettings).instanceType !== 'main') return null;
  const server = Container.get(internals.Server);
  const guard = createStartGuard(sessionlessPrefixes({ health: Container.get(internals.GlobalConfig).endpoints?.health }));
  guard.server = server;
  place(server.app, guard.handle, internals.version, 0);
  return guard;
}

let guard;
try {
  guard = startGuard();
} catch (error) {
  fail(error);
}

async function ready(server) {
  if (!configuration.networks) {
    console.log(`${PREFIX} N8N_AUTH_TRUSTED_NETWORKS is empty, the sign-in through a proxy is off`);
    return;
  }
  try {
    const internals = loadInternals();
    const n8n = services(internals);
    if (n8n.instanceType !== 'main') {
      console.log(`${PREFIX} an instance of the type ${n8n.instanceType} serves no editor, the sign-in through a proxy stays off here`);
      return;
    }
    if (!guard || guard.server !== server) {
      throw new InternalsError(`n8n ${internals.version} called n8n.ready with another server than the one the sign-in guards from its start`);
    }
    const { endpoints, publicApi } = n8n.globalConfig;
    const signIn = createSignIn({
      n8n,
      cookieName: internals.cookieName,
      prefixes: sessionlessPrefixes(endpoints),
      keyed: keyedPrefixes(publicApi.path),
      logout: logoutPath(endpoints),
      configuration,
    });
    place(server.app, signIn, internals.version, (stack) => {
      const cookieParser = stack.findIndex((layer) => layer.name === 'cookieParser');
      if (cookieParser < 0) throw new InternalsError(`n8n ${internals.version} parses no cookies before its routes, so the sign-in has no place`);
      return cookieParser + 1;
    });
    guardKeys({
      Registry: internals.AuthStrategyRegistry,
      McpServer: internals.McpServerMiddlewareService,
      persons: n8n.persons,
      maxAgeMs: configuration.maxAgeMs,
    });
    closeOwnerSetup(internals.OwnerController, configuration.adminGroups);
    closeSignInForm(internals.AuthController, internals.ForbiddenError);
    guard.open = true;
    const { headers, networks, adminGroups, memberGroups, maxAgeMs } = configuration;
    console.log(
      `${PREFIX} signs in requests from ${networks.text} that carry the header ${headers.user}; ` +
        `admin groups: ${adminGroups.join(', ')}; member groups: ${memberGroups.join(', ') || '(none)'}; ` +
        `API keys and MCP tokens work up to ${maxAgeMs / 1000} seconds after the last sign-in through the proxy`,
    );
  } catch (error) {
    fail(error);
  }
}

module.exports = { n8n: { ready: [ready] } };
