'use strict';
// Settings and decisions of the sign-in through a trusted proxy. Nothing here
// touches n8n, so the unit tests run without it.

const net = require('node:net');
const os = require('node:os');

class ConfigurationError extends Error {}

const DEFAULTS = Object.freeze({
  N8N_AUTH_TRUSTED_NETWORKS: '',
  N8N_AUTH_USER_HEADER: 'X-authentik-username',
  N8N_AUTH_EMAIL_HEADER: 'X-authentik-email',
  N8N_AUTH_NAME_HEADER: 'X-authentik-name',
  N8N_AUTH_GROUPS_HEADER: 'X-authentik-groups',
  N8N_AUTH_UID_HEADER: 'X-authentik-uid',
  N8N_AUTH_GROUPS_SEPARATOR: '|',
  N8N_AUTH_ADMIN_GROUP: 'authentik Admins',
  N8N_AUTH_MEMBER_GROUP: '',
  N8N_AUTH_RECHECK_SECONDS: '10',
  N8N_AUTH_SIGN_IN_MAX_AGE: '8h',
  N8N_AUTH_SIGN_OUT_URL: '/outpost.goauthentik.io/sign_out',
});

// the keys in the settings of an n8n account: the user ID of the identity
// provider the account belongs to, the link n8n-users link wrote for an
// account without one, and the time of the last sign-in through the proxy
// that passed the groups
const UID_SETTING = 'proxySignInUid';
const LINK_SETTING = 'proxySignInLink';
const VERIFIED_SETTING = 'proxySignInVerifiedAt';

// the command of the administrator that links an existing account
const LINK_COMMAND = 'n8n-users link';

const DURATION_UNITS = Object.freeze({ s: 1, m: 60, h: 3600, d: 86400 });
const MAX_AGE_BOUNDS = Object.freeze({ min: 60, max: 30 * 86400 });

const ROLES = Object.freeze({ owner: 'global:owner', admin: 'global:admin', member: 'global:member' });

// n8n stores first and last name in columns of 32 characters
const NAME_LENGTH = 32;
// n8n stores the email in a column of 254 characters
const EMAIL_LENGTH = 254;

function value(env, name) {
  return env[name] ?? DEFAULTS[name];
}

// N8N_AUTH_TRUSTED_NETWORKS: addresses and networks, IPv4 or IPv6 with an
// optional prefix length, separated by commas or spaces. Returns a BlockList,
// or null when the value lists none, which switches the sign-in off.
function parseNetworks(text) {
  const entries = String(text).split(/[\s,]+/).filter(Boolean);
  const list = new net.BlockList();
  for (const entry of entries) {
    const [address, prefix, ...rest] = entry.split('/');
    const type = net.isIPv4(address) ? 'ipv4' : net.isIPv6(address) ? 'ipv6' : null;
    const bits = type === 'ipv4' ? 32 : 128;
    const valid = type && rest.length === 0 && (prefix === undefined || (/^\d{1,3}$/.test(prefix) && Number(prefix) <= bits));
    if (!valid) {
      throw new ConfigurationError(
        `invalid N8N_AUTH_TRUSTED_NETWORKS entry '${entry}': it must be an IPv4 or IPv6 address with an optional prefix length`,
      );
    }
    if (prefix !== undefined && Number(prefix) === 0) {
      throw new ConfigurationError(
        `N8N_AUTH_TRUSTED_NETWORKS entry '${entry}' trusts every address, so every caller could sign in as any user; it names the network of the proxy alone`,
      );
    }
    list.addSubnet(address, prefix === undefined ? bits : Number(prefix), type);
  }
  return entries.length ? { list, text: entries.join(',') } : null;
}

// the token characters of RFC 9110, which a header name consists of
function headerName(variable, text) {
  const name = String(text).trim();
  if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name)) {
    throw new ConfigurationError(`${variable} is "${text}", which is no HTTP header name`);
  }
  return name.toLowerCase();
}

function groupList(text) {
  return String(text).split(',').map((group) => group.trim()).filter(Boolean);
}

// a whole number with the unit s, m, h or d, or without a unit in seconds;
// returns milliseconds
function parseDuration(variable, text, { min, max }) {
  const trimmed = String(text).trim();
  const match = /^(\d{1,9})([smhd]?)$/.exec(trimmed);
  const seconds = match ? Number(match[1]) * DURATION_UNITS[match[2] || 's'] : NaN;
  if (!(seconds >= min && seconds <= max)) {
    throw new ConfigurationError(
      `${variable} is "${text}", which is no duration from 1m to 30d: a whole number with s, m, h or d, or seconds`,
    );
  }
  return seconds * 1000;
}

// a path of this host or an http or https address; empty switches the
// redirect off
function signOutUrl(text) {
  const url = String(text).trim();
  if (url && !/^(\/|https?:\/\/)[^\s]*$/.test(url)) {
    throw new ConfigurationError(`N8N_AUTH_SIGN_OUT_URL is "${text}", which is neither a path starting with / nor an http or https address`);
  }
  return url;
}

function settings(env = process.env) {
  const separator = value(env, 'N8N_AUTH_GROUPS_SEPARATOR');
  if (!separator) throw new ConfigurationError('N8N_AUTH_GROUPS_SEPARATOR is empty');
  const recheck = String(value(env, 'N8N_AUTH_RECHECK_SECONDS')).trim();
  if (!/^\d{1,6}$/.test(recheck)) {
    throw new ConfigurationError(`N8N_AUTH_RECHECK_SECONDS is "${recheck}", which is no whole number of seconds`);
  }
  const networks = parseNetworks(value(env, 'N8N_AUTH_TRUSTED_NETWORKS'));
  const adminGroups = groupList(value(env, 'N8N_AUTH_ADMIN_GROUP'));
  if (networks && adminGroups.length === 0) {
    throw new ConfigurationError('N8N_AUTH_ADMIN_GROUP is empty, so nobody becomes the owner of n8n through the proxy and the owner cannot sign in');
  }
  return {
    recheckSeconds: Number(recheck),
    maxAgeMs: parseDuration('N8N_AUTH_SIGN_IN_MAX_AGE', value(env, 'N8N_AUTH_SIGN_IN_MAX_AGE'), MAX_AGE_BOUNDS),
    signOutUrl: signOutUrl(value(env, 'N8N_AUTH_SIGN_OUT_URL')),
    networks,
    headers: {
      user: headerName('N8N_AUTH_USER_HEADER', value(env, 'N8N_AUTH_USER_HEADER')),
      email: headerName('N8N_AUTH_EMAIL_HEADER', value(env, 'N8N_AUTH_EMAIL_HEADER')),
      name: headerName('N8N_AUTH_NAME_HEADER', value(env, 'N8N_AUTH_NAME_HEADER')),
      groups: headerName('N8N_AUTH_GROUPS_HEADER', value(env, 'N8N_AUTH_GROUPS_HEADER')),
      uid: headerName('N8N_AUTH_UID_HEADER', value(env, 'N8N_AUTH_UID_HEADER')),
    },
    separator,
    adminGroups,
    memberGroups: groupList(value(env, 'N8N_AUTH_MEMBER_GROUP')),
  };
}

// An IPv4 address that node writes as IPv6 (::ffff:10.0.0.5) is the IPv4 address.
function plainAddress(text) {
  const address = String(text ?? '').trim();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  return mapped && net.isIPv4(mapped[1]) ? mapped[1] : address;
}

// The addresses of this container: a workflow that calls n8n on one of them
// comes from inside and never counts as the proxy.
function localAddresses(interfaces = os.networkInterfaces()) {
  const addresses = new Set(['127.0.0.1', '::1']);
  for (const entries of Object.values(interfaces)) {
    for (const entry of entries ?? []) addresses.add(plainAddress(entry.address));
  }
  return addresses;
}

// The socket peer decides, never a forwarded header: behind Traefik the peer
// is the Traefik container.
function trustedPeer(peer, networks, local = localAddresses()) {
  if (!networks) return false;
  const address = plainAddress(peer);
  const type = net.isIPv4(address) ? 'ipv4' : net.isIPv6(address) ? 'ipv6' : null;
  if (!type || local.has(address)) return false;
  return networks.list.check(address, type);
}

// node joins repeated headers of an unknown name with ", "
function headerValue(headers, name) {
  const raw = headers[name];
  const text = (Array.isArray(raw) ? raw.join(', ') : raw ?? '').trim();
  return text || undefined;
}

function groupsOf(text, separator) {
  return String(text ?? '').split(separator).map((group) => group.trim()).filter(Boolean);
}

// 'admin' for a member of an admin group, 'member' for a member of a member
// group, null for anybody else
function groupRole(groups, adminGroups, memberGroups) {
  if (groups.some((group) => adminGroups.includes(group))) return 'admin';
  if (groups.some((group) => memberGroups.includes(group))) return 'member';
  return null;
}

function validEmail(email) {
  return typeof email === 'string' && email.length <= EMAIL_LENGTH && /^[^\s@]+@[^\s@]+$/.test(email);
}

// first word the first name, the rest the last name, each cut to the column
function splitName(name, fallback) {
  const words = String(name || fallback || '').trim().split(/\s+/).filter(Boolean);
  return {
    firstName: (words[0] ?? '').slice(0, NAME_LENGTH),
    lastName: words.slice(1).join(' ').slice(0, NAME_LENGTH),
  };
}

// The global role a group role gets: the admin role needs the licence of n8n
// for advanced permissions, without it a member of an admin group is a member.
function targetRole(role, adminLicensed) {
  return role === 'admin' && adminLicensed ? ROLES.admin : ROLES.member;
}

// what the decisions read of an account of n8n
function accountView(person) {
  if (!person) return null;
  const stored = person.settings ?? {};
  return {
    id: person.id,
    email: person.email,
    role: person.role?.slug,
    disabled: Boolean(person.disabled),
    uid: stored[UID_SETTING] || undefined,
    link: stored[LINK_SETTING] || undefined,
    verifiedAt: stored[VERIFIED_SETTING] || undefined,
  };
}

// The refusal of an existing account without a user ID, whose link names
// another user, is missing or expired; the administrator of n8n links it.
function linkRefusal(email, username, link, now) {
  const command = `An administrator of n8n links it to ${username} with the command ${LINK_COMMAND} ${email} ${username} in the container of n8n.`;
  if (!link?.username) return `The n8n account ${email} belongs to no user of the identity provider yet. ${command}`;
  if (link.username !== username) return `The n8n account ${email} waits for the sign-in of ${link.username}, not of ${username}. ${command}`;
  if (!(Date.parse(link.expiresAt) > now)) return `The link of the n8n account ${email} to ${username} expired at ${link.expiresAt}. ${command}`;
  return null;
}

// What happens to the account of a signed-in user with the user ID uid and
// the username of the identity provider:
//   { refuse: <message> }               no session
//   { setupOwner: true }                the account becomes the owner of the instance
//   { create: <role> }                  a new account with that role
//   { bind: true, change: <role> }      the existing account gets the user ID, the role, or both
//   { keep: true }                      the account stays as it is
// An account belongs to the user ID it was created with or linked to; another
// user ID with the same email is refused. An existing account without a user
// ID, such as one made with the sign-in form of n8n before the proxy, gets one
// only through the link the administrator wrote with n8n-users link for this
// username, and before the link expires.
function accountAction({ role, uid, username, account, hasOwner, adminLicensed, adminGroups, mfaEnforced, now }) {
  const admins = adminGroups.join(', ');
  if (mfaEnforced) {
    return {
      refuse:
        'n8n enforces its own two-factor authentication, which the sign-in through the proxy cannot answer. ' +
        'The enforcement stays off in n8n, and the identity provider asks for the second factor.',
    };
  }
  if (!account) {
    if (hasOwner) return { create: targetRole(role, adminLicensed) };
    if (role === 'admin') return { setupOwner: true };
    return { refuse: `n8n has no owner yet. A member of ${admins} signs in first and becomes the owner.` };
  }
  if (account.uid && account.uid !== uid) {
    return {
      refuse:
        `The n8n account ${account.email} belongs to another user of the identity provider. ` +
        `An administrator of n8n finds that user with the command n8n-users list in the container of n8n.`,
    };
  }
  if (!account.uid) {
    const refusal = linkRefusal(account.email, username, account.link, now);
    if (refusal) return { refuse: refusal };
  }
  if (account.disabled) return { refuse: `The n8n account ${account.email} is disabled.` };
  let wanted = account.role;
  if (account.role === ROLES.owner) {
    if (role !== 'admin') return { refuse: `${account.email} owns this n8n and signs in only as a member of ${admins}.` };
  } else {
    wanted = targetRole(role, adminLicensed);
  }
  const action = {};
  if (!account.uid) action.bind = true;
  if (account.role !== wanted) action.change = wanted;
  return Object.keys(action).length ? action : { keep: true };
}

// the time of the last sign-in is written at most once in this interval, so
// the editor, which sends dozens of requests per page, writes it once
function verifyInterval(maxAgeMs) {
  return Math.min(60 * 1000, Math.floor(maxAgeMs / 10));
}

// Why an API key or an MCP token of this account, or its session on the public
// API, gets no access where n8n learns of no groups, such as from a container
// that reaches n8n directly: the account belongs to no user of the identity
// provider, or its last sign-in through the proxy that passed the groups is
// missing, older than the max age, or later than the clock of this n8n allows,
// as from another main instance with a clock ahead. null when it passes.
function keyRefusal(account, now, maxAgeMs) {
  const email = account?.email ?? '(unknown account)';
  if (!account) return 'the account does not exist';
  if (account.disabled) return `the n8n account ${email} is disabled`;
  if (!account.uid) return `the n8n account ${email} belongs to no user of the identity provider`;
  const verified = Date.parse(account.verifiedAt ?? '');
  if (!Number.isFinite(verified)) return `${email} has no sign-in through the proxy that passed the groups`;
  if (now - verified > maxAgeMs) return `the last sign-in of ${email} through the proxy that passed the groups was at ${account.verifiedAt}, longer ago than N8N_AUTH_SIGN_IN_MAX_AGE`;
  if (verified - now > verifyInterval(maxAgeMs)) {
    return `the last sign-in of ${email} through the proxy that passed the groups is recorded at ${account.verifiedAt}, later than the clock of this n8n allows`;
  }
  return null;
}

function pathPrefix(name) {
  return `/${String(name).replace(/^\/+|\/+$/g, '').toLowerCase()}`;
}

// paths n8n serves without a session and without an account: webhooks, forms,
// the MCP trigger, and the health check
function sessionlessPrefixes(endpoints) {
  const names = [
    endpoints.webhook,
    endpoints.webhookTest,
    endpoints.webhookWaiting,
    endpoints.form,
    endpoints.formTest,
    endpoints.formWaiting,
    endpoints.agentWebhook,
    endpoints.mcp,
    endpoints.mcpTest,
    endpoints.health,
  ];
  return names.filter(Boolean).map(pathPrefix);
}

// paths n8n serves to the owner of an API key or an MCP token: the public API
// and the MCP server of the instance
const MCP_SERVER_PATH = 'mcp-server';
function keyedPrefixes(publicApiPath) {
  return [publicApiPath, MCP_SERVER_PATH].filter(Boolean).map(pathPrefix);
}

// the sign-out of n8n, whose sign-in page then leads to the sign-out of the
// identity provider
function logoutPath(endpoints) {
  return `${pathPrefix(endpoints.rest)}/logout`;
}

// express routes ignore case, so /Webhook/x is a webhook as well
function isSessionless(path, prefixes) {
  const lower = String(path).toLowerCase();
  return prefixes.some((prefix) => lower === prefix || lower.startsWith(`${prefix}/`));
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);
}

module.exports = {
  ConfigurationError,
  DEFAULTS,
  ROLES,
  UID_SETTING,
  LINK_SETTING,
  VERIFIED_SETTING,
  LINK_COMMAND,
  settings,
  parseNetworks,
  parseDuration,
  plainAddress,
  localAddresses,
  trustedPeer,
  headerValue,
  groupsOf,
  groupRole,
  validEmail,
  splitName,
  targetRole,
  accountView,
  linkRefusal,
  accountAction,
  keyRefusal,
  verifyInterval,
  sessionlessPrefixes,
  keyedPrefixes,
  logoutPath,
  isSessionless,
  escapeHtml,
};
