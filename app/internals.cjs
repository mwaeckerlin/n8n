'use strict';
// The internals of n8n the sign-in uses. They are no public interface of n8n:
// loadInternals names every one that is missing, so a changed n8n stops the
// image build (check-internals.cjs) and the start, instead of signing in
// wrongly.

const { createRequire } = require('node:module');
const { UID_SETTING, LINK_SETTING } = require('./settings.cjs');
const { updateSettings } = require('./database.cjs');

class InternalsError extends Error {}

const ROLE_SLUGS = Object.freeze({
  GLOBAL_OWNER_ROLE: 'global:owner',
  GLOBAL_ADMIN_ROLE: 'global:admin',
  GLOBAL_MEMBER_ROLE: 'global:member',
});

function loadInternals() {
  const missing = [];
  let load;
  try {
    // resolved from n8n's own entry, so the modules are the instances the running n8n uses
    load = createRequire(require.resolve('n8n'));
  } catch (error) {
    throw new InternalsError(`n8n cannot be found: ${error.message}`);
  }
  const exported = (specifier, name) => {
    try {
      const value = load(specifier)[name];
      if (value === undefined) missing.push(`${specifier} exports no ${name}`);
      return value;
    } catch (error) {
      missing.push(`${specifier} cannot be loaded: ${error.message}`);
      return undefined;
    }
  };
  const withMethods = (specifier, name, methods) => {
    const type = exported(specifier, name);
    if (type === undefined) return undefined;
    for (const method of methods) {
      if (typeof type.prototype?.[method] !== 'function') missing.push(`${name}.${method} of ${specifier}`);
    }
    return type;
  };

  const version = exported('./constants.js', 'N8N_VERSION');
  const Container = exported('@n8n/di', 'Container');
  if (Container && typeof Container.get !== 'function') missing.push('Container.get of @n8n/di');
  const internals = {
    version,
    Container,
    cookieName: exported('./constants.js', 'AUTH_COOKIE_NAME'),
    AuthService: withMethods('./auth/auth.service.js', 'AuthService', ['issueCookie', 'validateCookieToken', 'hash']),
    OwnershipService: withMethods('./services/ownership.service.js', 'OwnershipService', ['hasInstanceOwner', 'setupOwner']),
    // the route of the owner setup of n8n, which the sign-in closes
    OwnerController: withMethods('./controllers/owner.controller.js', 'OwnerController', ['setupOwner']),
    // the sign-in form of n8n, which the sign-in closes for the accounts of
    // users of the identity provider, and the error it answers with
    AuthController: withMethods('./controllers/auth.controller.js', 'AuthController', ['login', 'validateSsoRestrictions']),
    ForbiddenError: exported('@n8n/errors', 'ForbiddenError'),
    UserService: withMethods('./services/user.service.js', 'UserService', ['changeUserRole', 'getManager']),
    License: withMethods('./license.js', 'License', ['isAdvancedPermissionsLicensed']),
    MfaService: withMethods('./mfa/mfa.service.js', 'MfaService', ['isMFAEnforced']),
    PersonRepository: withMethods('@n8n/db', 'PersonRepository', ['findByEmailWithRole', 'findByIdWithRole', 'createPersonWithProject']),
    UserRepository: withMethods('@n8n/db', 'UserRepository', ['find']),
    PasswordUtility: withMethods('@n8n/backend-services', 'PasswordUtility', ['hash']),
    GlobalConfig: exported('@n8n/config', 'GlobalConfig'),
    InstanceSettings: exported('n8n-core', 'InstanceSettings'),
    // the server whose router the hook guards from the load of the hook on
    Server: withMethods('./server.js', 'Server', ['start']),
    // every API key, MCP token and other credential without a session passes these
    AuthStrategyRegistry: withMethods('@n8n/backend-services/auth', 'AuthStrategyRegistry', ['authenticate', 'buildContextFromToken', 'register']),
    McpServerMiddlewareService: withMethods('./modules/mcp/mcp-server-middleware.service.js', 'McpServerMiddlewareService', [
      'settleSecurityContext',
      'refuseAdmitted',
    ]),
    // n8n-users opens the database of n8n with these (database.cjs)
    ModuleRegistry: withMethods('@n8n/backend-common', 'ModuleRegistry', ['registerPackagedModules', 'loadModules']),
    packagedModules: exported('./modules/modules.manifest', 'packagedModules'),
    DbConnection: withMethods('@n8n/db', 'DbConnection', ['init', 'close']),
  };
  if (internals.cookieName !== undefined && typeof internals.cookieName !== 'string') missing.push('AUTH_COOKIE_NAME is no string');
  for (const [name, slug] of Object.entries(ROLE_SLUGS)) {
    const role = exported('@n8n/db', name);
    if (role !== undefined && role?.slug !== slug) missing.push(`${name}.slug of @n8n/db is "${role?.slug}", not "${slug}"`);
  }
  if (missing.length) {
    throw new InternalsError(`n8n ${version ?? '(unknown version)'} lacks what the sign-in through the proxy uses: ${missing.join('; ')}`);
  }
  return internals;
}

// The services from n8n's container, once n8n has started. Throws when a
// setting the sign-in reads has another form.
function services(internals) {
  const { Container } = internals;
  const globalConfig = Container.get(internals.GlobalConfig);
  const instanceSettings = Container.get(internals.InstanceSettings);
  const missing = [];
  if (typeof globalConfig?.endpoints?.webhook !== 'string') missing.push('GlobalConfig.endpoints.webhook');
  if (typeof globalConfig?.publicApi?.path !== 'string') missing.push('GlobalConfig.publicApi.path');
  if (typeof instanceSettings?.instanceType !== 'string') missing.push('InstanceSettings.instanceType');
  if (typeof globalConfig?.endpoints?.rest !== 'string') missing.push('GlobalConfig.endpoints.rest');
  const users = Container.get(internals.UserService);
  // the manager runs the creation of an account and its project in one transaction
  if (typeof users.getManager()?.transaction !== 'function') missing.push('UserService.getManager().transaction');
  const userRepository = Container.get(internals.UserRepository);
  // the settings of an account are written in a transaction of the repository (database.cjs)
  if (typeof userRepository.manager?.transaction !== 'function') missing.push('UserRepository.manager.transaction');
  if (missing.length) throw new InternalsError(`n8n ${internals.version} lacks what the sign-in through the proxy uses: ${missing.join('; ')}`);
  const persons = Container.get(internals.PersonRepository);
  const auth = Container.get(internals.AuthService);
  // n8n keeps no index on the settings of an account, so an account is found
  // among the settings of all accounts
  async function findBySettings(matches) {
    const all = await userRepository.find({ select: { id: true, settings: true } });
    const match = all.find((user) => matches(user.settings ?? {}));
    return match ? await persons.findByIdWithRole(match.id) : null;
  }
  return {
    globalConfig,
    instanceType: instanceSettings.instanceType,
    auth,
    sessions: {
      // the browser ID a session cookie of n8n is bound to, as n8n hashes it
      // into its token; the token is one that validateCookieToken accepted
      browserIdOf(token) {
        try {
          const payload = JSON.parse(Buffer.from(String(token).split('.')[1] ?? '', 'base64url').toString('utf8'));
          return typeof payload?.browserId === 'string' ? payload.browserId : undefined;
        } catch {
          return undefined;
        }
      },
      hashBrowserId: (browserId) => auth.hash(browserId),
    },
    ownership: Container.get(internals.OwnershipService),
    users,
    accounts: {
      // the account of a user ID of the identity provider
      findByUid: (uid) => findBySettings((settings) => settings[UID_SETTING] === uid),
      // the account that n8n-users link named for a username
      findByLink: (username) => findBySettings((settings) => settings[LINK_SETTING]?.username === username),
      // writes the settings in a transaction of their own, see database.cjs
      updateSettings: (id, decide) => updateSettings(userRepository, id, decide),
    },
    license: Container.get(internals.License),
    mfa: Container.get(internals.MfaService),
    persons,
    passwords: Container.get(internals.PasswordUtility),
  };
}

module.exports = { InternalsError, loadInternals, services };
