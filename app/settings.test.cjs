'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  ConfigurationError,
  ROLES,
  settings,
  trustedPeer,
  localAddresses,
  headerValue,
  groupsOf,
  groupRole,
  validEmail,
  splitName,
  targetRole,
  accountView,
  accountAction,
  keyRefusal,
  verifyInterval,
  sessionlessPrefixes,
  keyedPrefixes,
  logoutPath,
  isSessionless,
  escapeHtml,
  UID_SETTING,
  LINK_SETTING,
  VERIFIED_SETTING,
} = require('./settings.cjs');

const NO_LOCAL = new Set(['127.0.0.1', '::1']);
const HOUR = 3600 * 1000;

test('the defaults switch the sign-in off and name the headers of Authentik', () => {
  const result = settings({});
  assert.equal(result.networks, null);
  assert.deepEqual(result.headers, {
    user: 'x-authentik-username',
    email: 'x-authentik-email',
    name: 'x-authentik-name',
    groups: 'x-authentik-groups',
    uid: 'x-authentik-uid',
  });
  assert.equal(result.separator, '|');
  assert.deepEqual(result.adminGroups, ['authentik Admins']);
  assert.deepEqual(result.memberGroups, []);
  assert.equal(result.recheckSeconds, 10);
  assert.equal(result.maxAgeMs, 8 * HOUR);
  assert.equal(result.signOutUrl, '/outpost.goauthentik.io/sign_out');
});

test('the max age of the sign-in takes a whole number with s, m, h or d, or seconds, from 1m to 30d', () => {
  for (const [text, ms] of [['1m', 60000], ['60', 60000], ['90s', 90000], ['8h', 8 * HOUR], ['30d', 30 * 24 * HOUR], [' 2h ', 2 * HOUR]]) {
    assert.equal(settings({ N8N_AUTH_SIGN_IN_MAX_AGE: text }).maxAgeMs, ms, text);
  }
  for (const text of ['59s', '59', '31d', '0', '', '1.5h', '1w', 'h', '-1h', '8 h']) {
    assert.throws(
      () => settings({ N8N_AUTH_SIGN_IN_MAX_AGE: text }),
      (error) => error instanceof ConfigurationError && error.message === `N8N_AUTH_SIGN_IN_MAX_AGE is "${text}", which is no duration from 1m to 30d: a whole number with s, m, h or d, or seconds`,
      text,
    );
  }
});

test('the sign-out address is a path or an http address, and empty switches the redirect off', () => {
  assert.equal(settings({ N8N_AUTH_SIGN_OUT_URL: 'https://sso.example.org/if/flow/default-invalidation-flow/' }).signOutUrl, 'https://sso.example.org/if/flow/default-invalidation-flow/');
  assert.equal(settings({ N8N_AUTH_SIGN_OUT_URL: '' }).signOutUrl, '');
  for (const text of ['javascript:alert(1)', 'sso.example.org/out', '/out side', 'ftp://sso.example.org/']) {
    assert.throws(() => settings({ N8N_AUTH_SIGN_OUT_URL: text }), /N8N_AUTH_SIGN_OUT_URL is ".*", which is neither a path starting with \/ nor an http or https address/, text);
  }
});

test('with the sign-in on, a network of every address and an empty admin group stop the start', () => {
  for (const entry of ['0.0.0.0/0', '::/0', '10.0.0.0/0']) {
    assert.throws(
      () => settings({ N8N_AUTH_TRUSTED_NETWORKS: `10.0.5.0/24, ${entry}` }),
      (error) => error instanceof ConfigurationError && error.message === `N8N_AUTH_TRUSTED_NETWORKS entry '${entry}' trusts every address, so every caller could sign in as any user; it names the network of the proxy alone`,
    );
  }
  assert.throws(
    () => settings({ N8N_AUTH_TRUSTED_NETWORKS: '10.0.5.0/24', N8N_AUTH_ADMIN_GROUP: ' , ' }),
    (error) => error instanceof ConfigurationError && error.message === 'N8N_AUTH_ADMIN_GROUP is empty, so nobody becomes the owner of n8n through the proxy and the owner cannot sign in',
  );
  // with the sign-in off, the admin group plays no part
  assert.deepEqual(settings({ N8N_AUTH_ADMIN_GROUP: '' }).adminGroups, []);
});

test('networks, header names and groups come from the environment', () => {
  const result = settings({
    N8N_AUTH_TRUSTED_NETWORKS: '10.0.5.0/24, 192.0.2.7 2001:db8::/32',
    N8N_AUTH_USER_HEADER: 'Remote-User',
    N8N_AUTH_EMAIL_HEADER: 'Remote-Email',
    N8N_AUTH_NAME_HEADER: 'Remote-Name',
    N8N_AUTH_GROUPS_HEADER: 'Remote-Groups',
    N8N_AUTH_UID_HEADER: 'Remote-Uid',
    N8N_AUTH_GROUPS_SEPARATOR: ',',
    N8N_AUTH_ADMIN_GROUP: 'Platform Admins',
    N8N_AUTH_MEMBER_GROUP: 'Workflow Users, Development',
    N8N_AUTH_RECHECK_SECONDS: '0',
  });
  assert.equal(result.networks.text, '10.0.5.0/24,192.0.2.7,2001:db8::/32');
  assert.equal(result.headers.user, 'remote-user');
  assert.equal(result.headers.groups, 'remote-groups');
  assert.equal(result.headers.uid, 'remote-uid');
  assert.equal(result.recheckSeconds, 0);
  assert.equal(result.separator, ',');
  assert.deepEqual(result.adminGroups, ['Platform Admins']);
  assert.deepEqual(result.memberGroups, ['Workflow Users', 'Development']);
});

test('an entry that is no address stops the start with a message naming it', () => {
  for (const entry of ['proxy', '10.0.0.0/33', '10.0.0.1:80', '10.0.0.0/8/1', '2001:db8::/129']) {
    assert.throws(
      () => settings({ N8N_AUTH_TRUSTED_NETWORKS: `10.0.0.0/8 ${entry}` }),
      (error) => error instanceof ConfigurationError && error.message === `invalid N8N_AUTH_TRUSTED_NETWORKS entry '${entry}': it must be an IPv4 or IPv6 address with an optional prefix length`,
    );
  }
});

test('a header name with a space or a colon, an empty separator and a wrong recheck time stop the start', () => {
  assert.throws(() => settings({ N8N_AUTH_USER_HEADER: 'X User' }), /N8N_AUTH_USER_HEADER is "X User", which is no HTTP header name/);
  assert.throws(() => settings({ N8N_AUTH_GROUPS_HEADER: 'X:Groups' }), /N8N_AUTH_GROUPS_HEADER is "X:Groups"/);
  assert.throws(() => settings({ N8N_AUTH_UID_HEADER: '' }), /N8N_AUTH_UID_HEADER is "", which is no HTTP header name/);
  assert.throws(() => settings({ N8N_AUTH_GROUPS_SEPARATOR: '' }), /N8N_AUTH_GROUPS_SEPARATOR is empty/);
  for (const recheck of ['-1', '1.5', 'ten', '', '1234567']) {
    assert.throws(
      () => settings({ N8N_AUTH_RECHECK_SECONDS: recheck }),
      (error) => error instanceof ConfigurationError && error.message === `N8N_AUTH_RECHECK_SECONDS is "${recheck}", which is no whole number of seconds`,
    );
  }
});

test('only the socket peer in a trusted network counts, never the container itself', () => {
  const { networks } = settings({ N8N_AUTH_TRUSTED_NETWORKS: '10.0.5.0/24,2001:db8::/32' });
  assert.equal(trustedPeer('10.0.5.9', networks, NO_LOCAL), true);
  assert.equal(trustedPeer('::ffff:10.0.5.9', networks, NO_LOCAL), true);
  assert.equal(trustedPeer('2001:db8::5', networks, NO_LOCAL), true);
  assert.equal(trustedPeer('10.0.6.9', networks, NO_LOCAL), false);
  assert.equal(trustedPeer(undefined, networks, NO_LOCAL), false);
  // the address of this container lies in the network and still never counts
  assert.equal(trustedPeer('10.0.5.2', networks, new Set([...NO_LOCAL, '10.0.5.2'])), false);
  assert.equal(trustedPeer('::ffff:10.0.5.2', networks, new Set([...NO_LOCAL, '10.0.5.2'])), false);
  assert.equal(trustedPeer('10.0.5.9', null, NO_LOCAL), false);
  const loopback = settings({ N8N_AUTH_TRUSTED_NETWORKS: '127.0.0.0/8' }).networks;
  assert.equal(trustedPeer('127.0.0.1', loopback, localAddresses({})), false);
});

test('the local addresses hold loopback and every interface address', () => {
  const addresses = localAddresses({ eth0: [{ address: '10.0.5.2' }, { address: 'fe80::1' }], eth1: [{ address: '::ffff:172.18.0.3' }] });
  assert.deepEqual([...addresses].sort(), ['10.0.5.2', '127.0.0.1', '172.18.0.3', '::1', 'fe80::1']);
});

test('header values are trimmed, joined when repeated, and empty counts as missing', () => {
  assert.equal(headerValue({ 'x-a': ' alice ' }, 'x-a'), 'alice');
  assert.equal(headerValue({ 'x-a': ['a', 'b'] }, 'x-a'), 'a, b');
  assert.equal(headerValue({ 'x-a': '  ' }, 'x-a'), undefined);
  assert.equal(headerValue({}, 'x-a'), undefined);
});

test('the groups header splits at the separator, and an admin group wins over a member group', () => {
  const groups = groupsOf('Workflow Users| Platform Admins |', '|');
  assert.deepEqual(groups, ['Workflow Users', 'Platform Admins']);
  assert.equal(groupRole(groups, ['Platform Admins'], ['Workflow Users']), 'admin');
  assert.equal(groupRole(['Workflow Users'], ['Platform Admins'], ['Workflow Users']), 'member');
  assert.equal(groupRole(['Development'], ['Platform Admins'], ['Workflow Users']), null);
  assert.equal(groupRole(groupsOf(undefined, '|'), ['Platform Admins'], ['Workflow Users']), null);
  // a group name is compared whole, case included
  assert.equal(groupRole(['platform admins'], ['Platform Admins'], []), null);
});

test('an email needs one @ and no space, at most 254 characters', () => {
  assert.equal(validEmail('a@example.org'), true);
  assert.equal(validEmail('a@'), false);
  assert.equal(validEmail('a b@example.org'), false);
  assert.equal(validEmail(undefined), false);
  assert.equal(validEmail(`${'a'.repeat(243)}@example.org`), false);
});

test('the name splits into first and last name, cut to 32 characters, with the username as fallback', () => {
  assert.deepEqual(splitName('Ada King Lovelace', 'ada'), { firstName: 'Ada', lastName: 'King Lovelace' });
  assert.deepEqual(splitName('', 'ada'), { firstName: 'ada', lastName: '' });
  assert.deepEqual(splitName(undefined, undefined), { firstName: '', lastName: '' });
  assert.equal(splitName(`${'x'.repeat(40)} ${'y'.repeat(40)}`, 'z').firstName.length, 32);
  assert.equal(splitName(`${'x'.repeat(40)} ${'y'.repeat(40)}`, 'z').lastName.length, 32);
});

test('an admin group gives the admin role only with the licence for advanced permissions', () => {
  assert.equal(targetRole('admin', true), ROLES.admin);
  assert.equal(targetRole('admin', false), ROLES.member);
  assert.equal(targetRole('member', true), ROLES.member);
});

test('the account decisions', () => {
  const NOW = Date.parse('2026-12-14T10:00:00.000Z');
  const base = { adminGroups: ['admins'], adminLicensed: false, hasOwner: true, uid: 'u1', username: 'ada', mfaEnforced: false, now: NOW };
  // without an owner, the first member of an admin group becomes the owner, nobody else signs in
  assert.deepEqual(accountAction({ ...base, hasOwner: false, role: 'admin', account: null }), { setupOwner: true });
  assert.match(accountAction({ ...base, hasOwner: false, role: 'member', account: null }).refuse, /n8n has no owner yet\. A member of admins signs in first/);
  // with an owner, a new account gets the role of its group
  assert.deepEqual(accountAction({ ...base, role: 'admin', account: null }), { create: ROLES.member });
  assert.deepEqual(accountAction({ ...base, adminLicensed: true, role: 'admin', account: null }), { create: ROLES.admin });
  assert.deepEqual(accountAction({ ...base, role: 'member', account: null }), { create: ROLES.member });
  // the owner stays owner as a member of an admin group, and is refused otherwise
  const owner = { email: 'o@example.org', role: ROLES.owner, disabled: false, uid: 'u1' };
  assert.deepEqual(accountAction({ ...base, role: 'admin', account: owner }), { keep: true });
  assert.deepEqual(accountAction({ ...base, adminLicensed: true, role: 'admin', account: owner }), { keep: true });
  assert.match(accountAction({ ...base, role: 'member', account: owner }).refuse, /o@example\.org owns this n8n and signs in only as a member of admins/);
  // the role follows the group
  const admin = { email: 'a@example.org', role: ROLES.admin, disabled: false, uid: 'u1' };
  assert.deepEqual(accountAction({ ...base, role: 'member', account: admin }), { change: ROLES.member });
  assert.deepEqual(accountAction({ ...base, adminLicensed: true, role: 'admin', account: admin }), { keep: true });
  assert.deepEqual(accountAction({ ...base, role: 'admin', account: admin }), { change: ROLES.member });
  const member = { email: 'm@example.org', role: ROLES.member, disabled: false, uid: 'u1' };
  assert.deepEqual(accountAction({ ...base, role: 'member', account: member }), { keep: true });
  assert.deepEqual(accountAction({ ...base, adminLicensed: true, role: 'admin', account: member }), { change: ROLES.admin });
  // an account without a user ID gets one only through the link for this username, before it expires
  const link = { username: 'ada', expiresAt: '2026-12-21T10:00:00.000Z' };
  assert.deepEqual(accountAction({ ...base, role: 'member', account: { ...member, uid: undefined, link } }), { bind: true });
  assert.deepEqual(accountAction({ ...base, role: 'admin', account: { ...owner, uid: undefined, link } }), { bind: true });
  assert.deepEqual(accountAction({ ...base, adminLicensed: true, role: 'admin', account: { ...member, uid: undefined, link } }), { bind: true, change: ROLES.admin });
  assert.equal(
    accountAction({ ...base, role: 'admin', account: { ...owner, uid: undefined } }).refuse,
    'The n8n account o@example.org belongs to no user of the identity provider yet. An administrator of n8n links it to ada with the command n8n-users link o@example.org ada in the container of n8n.',
  );
  assert.equal(
    accountAction({ ...base, username: 'eve', role: 'member', account: { ...member, uid: undefined, link } }).refuse,
    'The n8n account m@example.org waits for the sign-in of ada, not of eve. An administrator of n8n links it to eve with the command n8n-users link m@example.org eve in the container of n8n.',
  );
  // the link ends at its expiry, to the millisecond
  assert.deepEqual(accountAction({ ...base, now: Date.parse(link.expiresAt) - 1, role: 'member', account: { ...member, uid: undefined, link } }), { bind: true });
  assert.equal(
    accountAction({ ...base, now: Date.parse(link.expiresAt), role: 'member', account: { ...member, uid: undefined, link } }).refuse,
    'The link of the n8n account m@example.org to ada expired at 2026-12-21T10:00:00.000Z. An administrator of n8n links it to ada with the command n8n-users link m@example.org ada in the container of n8n.',
  );
  // a link with a broken expiry links nothing
  assert.match(accountAction({ ...base, role: 'member', account: { ...member, uid: undefined, link: { username: 'ada', expiresAt: 'never' } } }).refuse, /^The link of the n8n account m@example\.org to ada expired at never\./);
  // another user ID is refused, a link or not
  const another = (email) => `The n8n account ${email} belongs to another user of the identity provider. An administrator of n8n finds that user with the command n8n-users list in the container of n8n.`;
  assert.equal(accountAction({ ...base, uid: 'u2', role: 'admin', account: { ...owner, link } }).refuse, another('o@example.org'));
  assert.equal(accountAction({ ...base, uid: 'u2', role: 'admin', account: owner }).refuse, another('o@example.org'));
  assert.equal(accountAction({ ...base, uid: 'u2', role: 'member', account: member }).refuse, another('m@example.org'));
  // a disabled account is refused; an account with the two-factor authentication of n8n signs in
  assert.match(accountAction({ ...base, role: 'member', account: { ...member, disabled: true } }).refuse, /The n8n account m@example\.org is disabled/);
  assert.deepEqual(accountAction({ ...base, role: 'member', account: { ...member, mfaEnabled: true } }), { keep: true });
  // the enforced two-factor authentication of n8n refuses everybody
  for (const account of [null, owner, member]) {
    assert.match(accountAction({ ...base, mfaEnforced: true, role: 'admin', account }).refuse, /^n8n enforces its own two-factor authentication/);
  }
});

test('webhooks, forms, the MCP trigger and the health check need no session; the public API and the MCP server need a key', () => {
  const endpoints = { rest: 'rest', webhook: 'webhook', webhookTest: 'webhook-test', webhookWaiting: 'webhook-waiting', form: 'form', formTest: 'form-test', formWaiting: 'form-waiting', agentWebhook: 'agents', mcp: 'mcp', mcpTest: 'mcp-test', health: '/healthz' };
  const prefixes = sessionlessPrefixes(endpoints);
  // express routes ignore case
  for (const path of ['/webhook/a', '/webhook-test/a', '/webhook-waiting/1', '/form/x', '/mcp/x', '/healthz', '/healthz/readiness', '/agents/x', '/Webhook/a']) {
    assert.equal(isSessionless(path, prefixes), true, path);
  }
  for (const path of ['/', '/home/workflows', '/rest/login', '/webhooks', '/api/v1/workflows', '/mcp-server/http', '/signin']) {
    assert.equal(isSessionless(path, prefixes), false, path);
  }
  const keyed = keyedPrefixes('api');
  for (const path of ['/api/v1/workflows', '/API/v1/workflows', '/mcp-server/http', '/MCP-Server/http']) {
    assert.equal(isSessionless(path, keyed), true, path);
  }
  for (const path of ['/apix', '/mcp/x', '/rest/login']) {
    assert.equal(isSessionless(path, keyed), false, path);
  }
  assert.equal(logoutPath(endpoints), '/rest/logout');
  assert.equal(logoutPath({ rest: '/Api-Rest/' }), '/api-rest/logout');
});

test('an API key passes only for an account of a user of the identity provider whose last sign-in through the proxy is younger than the max age', () => {
  const NOW = Date.parse('2026-12-14T10:00:00.000Z');
  const account = accountView({
    id: 7,
    email: 'm@example.org',
    role: { slug: ROLES.member },
    disabled: false,
    settings: { [UID_SETTING]: 'u1', [VERIFIED_SETTING]: '2026-12-14T02:00:00.000Z', [LINK_SETTING]: null },
  });
  assert.deepEqual(account, { id: 7, email: 'm@example.org', role: ROLES.member, disabled: false, uid: 'u1', link: undefined, verifiedAt: '2026-12-14T02:00:00.000Z' });
  // eight hours to the millisecond pass, one more refuses
  assert.equal(keyRefusal(account, NOW, 8 * HOUR), null);
  assert.equal(
    keyRefusal(account, NOW + 1, 8 * HOUR),
    'the last sign-in of m@example.org through the proxy that passed the groups was at 2026-12-14T02:00:00.000Z, longer ago than N8N_AUTH_SIGN_IN_MAX_AGE',
  );
  assert.equal(keyRefusal({ ...account, verifiedAt: undefined }, NOW, 8 * HOUR), 'm@example.org has no sign-in through the proxy that passed the groups');
  assert.equal(keyRefusal({ ...account, verifiedAt: null }, NOW, 8 * HOUR), 'm@example.org has no sign-in through the proxy that passed the groups');
  assert.equal(keyRefusal({ ...account, verifiedAt: 'yesterday' }, NOW, 8 * HOUR), 'm@example.org has no sign-in through the proxy that passed the groups');
  // a time ahead of the clock passes within the interval of the writes, and is refused beyond it
  assert.equal(keyRefusal({ ...account, verifiedAt: '2026-12-14T10:01:00.000Z' }, NOW, 8 * HOUR), null);
  assert.equal(
    keyRefusal({ ...account, verifiedAt: '2026-12-14T10:01:00.001Z' }, NOW, 8 * HOUR),
    'the last sign-in of m@example.org through the proxy that passed the groups is recorded at 2026-12-14T10:01:00.001Z, later than the clock of this n8n allows',
  );
  assert.equal(keyRefusal({ ...account, uid: undefined }, NOW, 8 * HOUR), 'the n8n account m@example.org belongs to no user of the identity provider');
  assert.equal(keyRefusal({ ...account, disabled: true }, NOW, 8 * HOUR), 'the n8n account m@example.org is disabled');
  assert.equal(keyRefusal(null, NOW, 8 * HOUR), 'the account does not exist');
  // the time of the sign-in is written once a minute, more often for a short max age
  assert.equal(verifyInterval(8 * HOUR), 60000);
  assert.equal(verifyInterval(60000), 6000);
});

test('the message of a refusal is escaped for the page', () => {
  assert.equal(escapeHtml(`<b>"x" & 'y'</b>`), '&#60;b&#62;&#34;x&#34; &#38; &#39;y&#39;&#60;/b&#62;');
});
