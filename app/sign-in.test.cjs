'use strict';
// The middleware of sign-in.cjs against services that stand in for those of
// n8n, the outermost foreign boundary; the end-to-end suite runs it in n8n.
const test = require('node:test');
const assert = require('node:assert/strict');
const { settings, ROLES, UID_SETTING, LINK_SETTING, VERIFIED_SETTING } = require('./settings.cjs');
const { createSignIn, createStartGuard, closeOwnerSetup, closeSignInForm, editorTarget } = require('./sign-in.cjs');

const configuration = settings({
  N8N_AUTH_TRUSTED_NETWORKS: '10.0.5.0/24',
  N8N_AUTH_ADMIN_GROUP: 'admins',
  N8N_AUTH_MEMBER_GROUP: 'members',
});
const PROXY = '10.0.5.9';
// the address of the n8n container in the trusted network
const SELF = '10.0.5.2';
const local = () => new Set(['127.0.0.1', '::1', SELF]);
const NOW = Date.parse('2026-12-14T10:00:00.000Z');
const NOW_ISO = new Date(NOW).toISOString();

// the log lines of the middleware, one array per level
const logs = { log: [], warn: [], error: [] };
for (const level of Object.keys(logs)) test.mock.method(console, level, (line) => logs[level].push(String(line)));

// services with the behaviour of n8n that the middleware uses; every call
// waits for the next turn of the event loop, as a query of n8n's database does
function fakeN8n({ licensed = false, mfaEnforced = false, persons = [] } = {}) {
  const state = {
    persons: persons.map((person, index) => ({ id: index + 1, disabled: false, mfaEnabled: false, settings: null, ...person })),
    calls: [],
    reads: 0,
  };
  const turn = () => new Promise((resolve) => setImmediate(resolve));
  const add = (person) => {
    const created = { id: state.persons.length + 1, disabled: false, mfaEnabled: false, settings: null, ...person };
    state.persons.push(created);
    return created;
  };
  const found = (person) => (person ? structuredClone(person) : null);
  const n8n = {
    accounts: {
      async findByUid(uid) {
        await turn();
        state.reads += 1;
        return found(state.persons.find((entry) => entry.settings?.[UID_SETTING] === uid));
      },
      async findByLink(username) {
        await turn();
        state.reads += 1;
        return found(state.persons.find((entry) => entry.settings?.[LINK_SETTING]?.username === username));
      },
      // as database.cjs: reads the account again, decides on its settings and
      // merges the changes into them; no changes write nothing
      async updateSettings(id, decide) {
        await turn();
        const account = state.persons.find((entry) => entry.id === id);
        const settings = typeof decide === 'function' ? decide(structuredClone(account.settings ?? {})) : decide;
        if (!settings) return settings;
        state.calls.push(['settings', account.email, settings]);
        account.settings = { ...account.settings, ...settings };
        return settings;
      },
    },
    // a token of this fake names the account and the browser ID it is bound to: token-<id>[-bid-<browser ID>]
    sessions: {
      browserIdOf(token) {
        const match = /-bid-(.+)$/.exec(token);
        return match ? `hash:${match[1]}` : undefined;
      },
      hashBrowserId: (browserId) => `hash:${browserId}`,
    },
    persons: {
      async findByEmailWithRole(email) {
        await turn();
        state.reads += 1;
        return found(state.persons.find((entry) => entry.email === email));
      },
      async createPersonWithProject({ email, firstName, lastName, password, role, settings: accountSettings }, trx) {
        await turn();
        state.calls.push(['create', email, role.slug, trx]);
        add({ email, firstName, lastName, password, role: { slug: role.slug }, settings: accountSettings });
      },
    },
    ownership: {
      async hasInstanceOwner() {
        await turn();
        return state.persons.some((person) => person.role.slug === ROLES.owner);
      },
      async setupOwner({ email, firstName, lastName, password }) {
        await turn();
        // n8n refuses a second owner with a BadRequestError
        if (state.persons.some((person) => person.role.slug === ROLES.owner)) throw new Error('Instance owner already setup');
        state.calls.push(['setupOwner', email]);
        add({ email, firstName, lastName, password, role: { slug: ROLES.owner } });
      },
    },
    users: {
      async changeUserRole(person, { newRoleName }) {
        await turn();
        state.calls.push(['change', person.email, newRoleName]);
        state.persons.find((entry) => entry.id === person.id).role = { slug: newRoleName };
      },
      getManager: () => ({ transaction: async (work) => await work('transaction') }),
    },
    license: { isAdvancedPermissionsLicensed: () => licensed },
    mfa: { isMFAEnforced: async () => mfaEnforced },
    passwords: { hash: async (password) => `hashed:${password}` },
    auth: {
      issueCookie(res, person, usedMfa, browserId) {
        state.calls.push(['issueCookie', person.email, usedMfa, browserId]);
        res.setHeader('Set-Cookie', `n8n-auth=token-${person.id}${browserId ? `-bid-${browserId}` : ''}; Max-Age=604800; Path=/; HttpOnly; SameSite=Lax`);
      },
      async validateCookieToken(token) {
        const person = state.persons.find((entry) => `token-${entry.id}` === /^token-\d+/.exec(token)?.[0]);
        if (!person) throw new Error('Unauthorized');
        return person;
      },
    },
  };
  return { n8n, state };
}

function signIn(n8n, options = {}) {
  return createSignIn({
    n8n,
    cookieName: 'n8n-auth',
    prefixes: ['/webhook', '/healthz'],
    keyed: ['/api', '/mcp-server'],
    logout: '/rest/logout',
    configuration,
    local,
    now: () => NOW,
    ...options,
  });
}

function identity(username, email, name, groups) {
  return {
    'x-authentik-username': username,
    'x-authentik-email': email,
    'x-authentik-name': name,
    'x-authentik-groups': groups,
    'x-authentik-uid': `uid-${username}`,
  };
}
const ADA = identity('ada', 'Ada@Example.org', 'Ada King Lovelace', 'admins|others');
const ALAN = identity('alan', 'alan@example.org', 'Alan Turing', 'admins');
const MIA = identity('mia', 'mia@example.org', 'Mia Member', 'members');
const OTTO = identity('otto', 'otto@example.org', 'Otto Outsider', 'others');
const OWNER = { email: 'ada@example.org', role: { slug: ROLES.owner }, settings: { [UID_SETTING]: 'uid-ada' } };
const settingsCalls = (state) => state.calls.filter(([kind]) => kind === 'settings');

async function call(middleware, { peer = PROXY, path = '/rest/login', url, method = 'GET', headers = {}, cookies = {}, accepts = 'json' } = {}) {
  const sent = {};
  const res = {
    statusCode: 200,
    // the cookies set and cleared with express, by name
    cookies: {},
    cookie(name, value, options) {
      this.cookies[name] = { value, options };
      return this;
    },
    clearCookie(name, options) {
      this.cookies[name] = { cleared: true, options };
      return this;
    },
    getHeader: (name) => sent[name.toLowerCase()],
    setHeader: (name, value) => {
      sent[name.toLowerCase()] = value;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    type(type) {
      this.contentType = type;
      return this;
    },
    send(body) {
      this.body = body;
      return this;
    },
    json(body) {
      this.contentType = 'json';
      this.body = body;
      return this;
    },
    redirect(code, location) {
      this.statusCode = code;
      this.location = location;
      return this;
    },
  };
  const req = { method, path, originalUrl: url ?? path, headers, cookies, socket: { remoteAddress: peer }, accepts: () => accepts };
  const outcome = { req, res, passed: false };
  await middleware(req, res, (error) => {
    outcome.passed = true;
    outcome.error = error;
  });
  return outcome;
}

test('a request without the user header, from outside, from n8n itself or to a webhook passes untouched', async () => {
  const { n8n, state } = fakeN8n();
  const middleware = signIn(n8n);
  for (const request of [
    {},
    { headers: ADA, peer: '10.0.6.9' },
    { headers: ADA, peer: '::ffff:10.0.6.9' },
    { headers: ADA, peer: SELF },
    { headers: ADA, peer: '127.0.0.1' },
    { headers: ADA, path: '/webhook/hook' },
    { headers: ADA, path: '/Webhook/hook' },
    { headers: ADA, path: '/healthz/readiness' },
    { headers: ADA, path: '/api/v1/workflows', peer: '10.0.6.9' },
  ]) {
    const { passed, error, res, req } = await call(middleware, request);
    assert.equal(passed, true, JSON.stringify(request));
    assert.equal(error, undefined);
    assert.equal(res.getHeader('set-cookie'), undefined);
    assert.deepEqual(req.cookies, {});
  }
  assert.deepEqual(state.calls, []);
  assert.equal(state.reads, 0);
});

test('the owner setup of n8n is closed for every caller, whatever path reaches it', async () => {
  // the controller of n8n, which makes the owner from the request
  const made = [];
  class OwnerController {
    async setupOwner(req, res, payload) {
      made.push(payload.email);
      return { email: payload.email };
    }
  }
  closeOwnerSetup(OwnerController, ['admins', 'ops']);
  const closed = OwnerController.prototype.setupOwner;
  closeOwnerSetup(OwnerController, ['others']);
  assert.equal(OwnerController.prototype.setupOwner, closed);
  for (const path of ['/rest/owner/setup', '/rest/owner/setup/', '/Rest/Owner/Setup']) {
    const res = await call(async (req, response) => await new OwnerController().setupOwner(req, response, { email: 'eve@example.org' }), {
      method: 'POST',
      path,
      peer: '10.0.6.9',
    });
    assert.equal(res.res.statusCode, 403, path);
    assert.equal(res.res.body.message, 'n8n makes its owner from the first member of admins, ops who signs in through the proxy, so the owner setup of n8n is closed.');
  }
  assert.deepEqual(made, []);
});

test('the sign-in form of n8n refuses an account of a user of the identity provider, after the password matched', () => {
  class Forbidden extends Error {}
  // the controller of n8n, which refuses nothing itself here
  const checked = [];
  class AuthController {
    validateSsoRestrictions(person, email) {
      checked.push(email);
    }
  }
  closeSignInForm(AuthController, Forbidden);
  const closed = AuthController.prototype.validateSsoRestrictions;
  closeSignInForm(AuthController, Forbidden);
  assert.equal(AuthController.prototype.validateSsoRestrictions, closed);
  const controller = new AuthController();
  const linked = { id: 'u1', email: 'ada@example.org', settings: { [UID_SETTING]: 'uid-ada' } };
  assert.throws(
    () => controller.validateSsoRestrictions(linked, 'ada@example.org'),
    (error) =>
      error instanceof Forbidden &&
      error.message === 'The n8n account ada@example.org belongs to a user of the identity provider, who signs in through the identity provider, so the sign-in form of n8n refuses it.',
  );
  // an account without a user ID, and a wrong password, which finds no account, keep the checks of n8n
  controller.validateSsoRestrictions({ id: 'u2', email: 'local@example.org', settings: {} }, 'local@example.org');
  controller.validateSsoRestrictions(undefined, 'nobody@example.org');
  assert.deepEqual(checked, ['local@example.org', 'nobody@example.org']);
});

test('until the sign-in is in place, every request but the health check gets 503', async () => {
  const guard = createStartGuard(['/healthz']);
  const closed = await call(guard.handle, { path: '/rest/owner/setup', method: 'POST' });
  assert.equal(closed.passed, false);
  assert.equal(closed.res.statusCode, 503);
  assert.deepEqual(closed.res.body, { status: 'error', message: 'n8n starts the sign-in through the proxy and answers once it is in place' });
  assert.equal((await call(guard.handle, { path: '/' })).res.statusCode, 503);
  assert.equal((await call(guard.handle, { path: '/healthz/readiness' })).passed, true);
  guard.open = true;
  assert.equal((await call(guard.handle, { path: '/rest/owner/setup', method: 'POST' })).passed, true);
});

test('the first member of an admin group becomes the owner and gets the session cookie of n8n', async () => {
  const { n8n, state } = fakeN8n();
  const middleware = signIn(n8n);
  const first = await call(middleware, { headers: { ...ADA, 'browser-id': 'browser-1' }, peer: `::ffff:${PROXY}` });
  assert.equal(first.passed, true);
  assert.equal(first.error, undefined);
  assert.deepEqual(state.calls, [
    ['setupOwner', 'ada@example.org'],
    ['settings', 'ada@example.org', { [UID_SETTING]: 'uid-ada', [LINK_SETTING]: null }],
    ['settings', 'ada@example.org', { [VERIFIED_SETTING]: NOW_ISO }],
    ['issueCookie', 'ada@example.org', false, 'browser-1'],
  ]);
  const owner = state.persons[0];
  assert.deepEqual([owner.firstName, owner.lastName, owner.role.slug, owner.settings[UID_SETTING]], ['Ada', 'King Lovelace', ROLES.owner, 'uid-ada']);
  assert.match(owner.password, /^[\w-]{43}$/);
  // n8n authenticates this very request with the cookie issued for it
  assert.equal(first.req.cookies['n8n-auth'], `token-${owner.id}-bid-browser-1`);
  assert.ok(logs.log.includes('n8n-auth: ada@example.org signed in first as a member of admins and owns this n8n'));

  // the next request carries the cookie and gets no new one
  const next = await call(middleware, { headers: { ...ADA, 'browser-id': 'browser-1' }, cookies: { 'n8n-auth': `token-${owner.id}-bid-browser-1` } });
  assert.equal(next.passed, true);
  assert.equal(next.res.getHeader('set-cookie'), undefined);
  assert.equal(state.calls.length, 4);
});

test('the session is bound to the browser ID the editor sends', async () => {
  const { n8n, state } = fakeN8n({ persons: [{ ...OWNER, settings: { ...OWNER.settings, [VERIFIED_SETTING]: NOW_ISO } }] });
  const middleware = signIn(n8n);
  // the page itself carries no browser ID, and its cookie is bound to none
  const page = await call(middleware, { headers: ADA, path: '/', accepts: 'html' });
  assert.equal(page.req.cookies['n8n-auth'], 'token-1');
  // the first request of the editor with its browser ID gets a cookie bound to it
  const editor = await call(middleware, { headers: { ...ADA, 'browser-id': 'browser-1' }, cookies: { 'n8n-auth': 'token-1' } });
  assert.equal(editor.req.cookies['n8n-auth'], 'token-1-bid-browser-1');
  // that cookie holds for the same browser ID and for pages without one
  for (const headers of [{ ...ADA, 'browser-id': 'browser-1' }, ADA]) {
    const again = await call(middleware, { headers, cookies: { 'n8n-auth': 'token-1-bid-browser-1' } });
    assert.equal(again.res.getHeader('set-cookie'), undefined);
  }
  // another browser ID gets a cookie bound to it
  const other = await call(middleware, { headers: { ...ADA, 'browser-id': 'browser-2' }, cookies: { 'n8n-auth': 'token-1-bid-browser-1' } });
  assert.equal(other.req.cookies['n8n-auth'], 'token-1-bid-browser-2');
  assert.deepEqual(
    state.calls.filter(([kind]) => kind === 'issueCookie').map(([, , , browserId]) => browserId),
    [undefined, 'browser-1', 'browser-2'],
  );
});

test('an account that n8n cannot find after its owner setup ends in the error handling of n8n', async () => {
  const { n8n } = fakeN8n();
  const findByEmailWithRole = n8n.persons.findByEmailWithRole;
  let owner = false;
  n8n.ownership.setupOwner = async () => {
    owner = true;
  };
  n8n.ownership.hasInstanceOwner = async () => owner;
  n8n.persons.findByEmailWithRole = async (email) => (owner ? null : await findByEmailWithRole(email));
  const { passed, error } = await call(signIn(n8n), { headers: ADA });
  assert.equal(passed, true);
  assert.equal(error.message, 'n8n made ada@example.org its owner, and then found no account ada@example.org');
});

test('a checked session passes without a query until the recheck time ends', async () => {
  let clock = NOW;
  const { n8n, state } = fakeN8n({ persons: [OWNER] });
  const middleware = signIn(n8n, { now: () => clock });
  const cookies = { 'n8n-auth': 'token-1' };
  await call(middleware, { headers: ADA, cookies });
  const reads = state.reads;
  assert.ok(reads > 0);
  clock += 9999;
  assert.equal((await call(middleware, { headers: ADA, cookies })).passed, true);
  assert.equal(state.reads, reads);
  // other groups, the end of the recheck time and another cookie each check again
  await call(middleware, { headers: { ...ADA, 'x-authentik-groups': 'admins' }, cookies });
  assert.ok(state.reads > reads);
  const afterGroups = state.reads;
  clock += 1;
  await call(middleware, { headers: ADA, cookies });
  assert.ok(state.reads > afterGroups);
  const afterExpiry = state.reads;
  await call(middleware, { headers: ADA, cookies: { 'n8n-auth': 'token-9' } });
  assert.ok(state.reads > afterExpiry);
  // with N8N_AUTH_RECHECK_SECONDS=0 every request checks
  const always = fakeN8n({ persons: [OWNER] });
  const uncached = signIn(always.n8n, { configuration: { ...configuration, recheckSeconds: 0 } });
  await call(uncached, { headers: ADA, cookies });
  const once = always.state.reads;
  await call(uncached, { headers: ADA, cookies });
  assert.equal(always.state.reads, 2 * once);
});

test('two first sign-ins at the same moment make one owner', async () => {
  const { n8n, state } = fakeN8n();
  const middleware = signIn(n8n);
  const outcomes = await Promise.all([call(middleware, { headers: ADA }), call(middleware, { headers: ALAN })]);
  for (const outcome of outcomes) {
    assert.equal(outcome.passed, true);
    assert.equal(outcome.error, undefined);
  }
  assert.deepEqual(
    state.calls.filter(([kind]) => kind === 'setupOwner' || kind === 'create'),
    [['setupOwner', 'ada@example.org'], ['create', 'alan@example.org', ROLES.member, 'transaction']],
  );
  assert.deepEqual(state.persons.map((person) => person.role.slug), [ROLES.owner, ROLES.member]);
});

test('an owner that another n8n instance made first turns the sign-in into a new account', async () => {
  const { n8n, state } = fakeN8n();
  // the other instance makes its owner between the decision and the setup of this one
  const setupOwner = n8n.ownership.setupOwner;
  n8n.ownership.setupOwner = async (data) => {
    state.persons.push({ id: 9, email: 'other@example.org', role: { slug: ROLES.owner }, disabled: false, mfaEnabled: false, settings: null });
    return await setupOwner(data);
  };
  const { passed, error } = await call(signIn(n8n), { headers: ALAN });
  assert.equal(error, undefined);
  assert.equal(passed, true);
  assert.deepEqual(state.calls.filter(([kind]) => kind === 'create'), [['create', 'alan@example.org', ROLES.member, 'transaction']]);
});

test('before the owner, a member is refused, as JSON and as a page', async () => {
  const { n8n, state } = fakeN8n();
  const middleware = signIn(n8n);
  const json = await call(middleware, { headers: MIA });
  assert.equal(json.passed, false);
  assert.equal(json.res.statusCode, 403);
  assert.deepEqual(json.res.body, { status: 'error', message: 'n8n has no owner yet. A member of admins signs in first and becomes the owner.' });
  const page = await call(middleware, { headers: MIA, path: '/', accepts: 'html' });
  assert.equal(page.res.statusCode, 403);
  assert.equal(page.res.contentType, 'html');
  assert.match(page.res.body, /<h1>Access to n8n denied<\/h1><p>n8n has no owner yet\. A member of admins signs in first and becomes the owner\.<\/p>/);
  // a POST of the editor gets JSON whatever it accepts
  const post = await call(middleware, { headers: MIA, method: 'POST', accepts: 'html' });
  assert.equal(post.res.contentType, 'json');
  assert.deepEqual(state.calls, []);
});

test('with an owner, a new account gets the role of its group, admin only with the licence', async () => {
  const community = fakeN8n({ persons: [OWNER] });
  await call(signIn(community.n8n), { headers: MIA });
  await call(signIn(community.n8n), { headers: ALAN });
  assert.deepEqual(community.state.calls.filter(([kind]) => kind === 'create'), [
    ['create', 'mia@example.org', ROLES.member, 'transaction'],
    ['create', 'alan@example.org', ROLES.member, 'transaction'],
  ]);
  const mia = community.state.persons[1];
  assert.deepEqual([mia.firstName, mia.lastName, mia.settings[UID_SETTING], mia.settings[VERIFIED_SETTING]], ['Mia', 'Member', 'uid-mia', NOW_ISO]);
  assert.match(mia.password, /^hashed:[\w-]{43}$/);

  const licensed = fakeN8n({ licensed: true, persons: [OWNER] });
  await call(signIn(licensed.n8n), { headers: ALAN });
  assert.deepEqual(licensed.state.calls[0], ['create', 'alan@example.org', ROLES.admin, 'transaction']);
});

test('the role follows the groups at every request', async () => {
  const { n8n, state } = fakeN8n({
    licensed: true,
    persons: [
      OWNER,
      { email: 'mia@example.org', role: { slug: ROLES.member }, settings: { [UID_SETTING]: 'uid-mia' } },
      { email: 'alan@example.org', role: { slug: ROLES.admin }, settings: { [UID_SETTING]: 'uid-alan' } },
    ],
  });
  const middleware = signIn(n8n);
  await call(middleware, { headers: { ...MIA, 'x-authentik-groups': 'admins' } });
  await call(middleware, { headers: { ...ALAN, 'x-authentik-groups': 'members' } });
  assert.deepEqual(state.calls.filter(([kind]) => kind === 'change'), [
    ['change', 'mia@example.org', ROLES.admin],
    ['change', 'alan@example.org', ROLES.member],
  ]);
  assert.ok(logs.log.includes('n8n-auth: mia@example.org has the role global:admin now, after global:member'));
});

test('the account of a user ID stays its account when the email changes at the identity provider', async () => {
  const { n8n, state } = fakeN8n({ persons: [OWNER, { email: 'mia@example.org', role: { slug: ROLES.member }, settings: { [UID_SETTING]: 'uid-mia' } }] });
  const middleware = signIn(n8n);
  const owner = await call(middleware, { headers: { ...ADA, 'x-authentik-email': 'ada.lovelace@example.org' } });
  assert.equal(owner.passed, true);
  assert.equal(owner.req.cookies['n8n-auth'], 'token-1');
  const member = await call(middleware, { headers: { ...MIA, 'x-authentik-email': 'mia.new@example.org' } });
  assert.equal(member.req.cookies['n8n-auth'], 'token-2');
  assert.deepEqual(state.calls.filter(([kind]) => kind === 'create' || kind === 'setupOwner'), []);
  assert.equal(state.persons.length, 2);
});

test('an existing account without a user ID signs in only through the link that n8n-users link wrote for the username', async () => {
  const linked = { email: 'mia@example.org', role: { slug: ROLES.member }, settings: { userActivated: true } };
  const { n8n, state } = fakeN8n({ licensed: true, persons: [OWNER, linked] });
  const middleware = signIn(n8n);
  // without a link, the account is refused with the command of the administrator
  const unlinked = await call(middleware, { headers: { ...MIA, 'x-authentik-groups': 'admins' }, path: '/', accepts: 'html' });
  assert.equal(unlinked.res.statusCode, 403);
  assert.match(unlinked.res.body, /The n8n account mia@example\.org belongs to no user of the identity provider yet\. An administrator of n8n links it to mia with the command n8n-users link mia@example\.org mia in the container of n8n\./);
  assert.deepEqual(state.calls, []);

  // the link names mia: another user with the same email is refused, and the link stays
  state.persons[1].settings[LINK_SETTING] = { username: 'mia', expiresAt: '2026-12-21T10:00:00.000Z' };
  const impostor = await call(middleware, { headers: identity('eve', 'mia@example.org', 'Eve', 'members') });
  assert.equal(impostor.res.statusCode, 403);
  assert.equal(impostor.res.body.message, 'The n8n account mia@example.org waits for the sign-in of mia, not of eve. An administrator of n8n links it to eve with the command n8n-users link mia@example.org eve in the container of n8n.');
  assert.deepEqual(state.calls, []);

  // mia signs in: the account gets her user ID and the role of her groups, the link ends, the other settings stay
  const { passed, req } = await call(middleware, { headers: { ...MIA, 'x-authentik-groups': 'admins' } });
  assert.equal(passed, true);
  assert.equal(req.cookies['n8n-auth'], 'token-2');
  assert.deepEqual(state.calls.slice(0, 2), [
    ['settings', 'mia@example.org', { [UID_SETTING]: 'uid-mia', [LINK_SETTING]: null }],
    ['change', 'mia@example.org', ROLES.admin],
  ]);
  assert.deepEqual(state.persons[1].settings, { userActivated: true, [UID_SETTING]: 'uid-mia', [LINK_SETTING]: null, [VERIFIED_SETTING]: NOW_ISO });
  assert.ok(logs.log.includes('n8n-auth: the account mia@example.org belongs to the user ID uid-mia of mia at the identity provider now, as n8n-users link named'));
  // eve now meets an account of another user
  const after = await call(middleware, { headers: identity('eve', 'mia@example.org', 'Eve', 'members') });
  assert.equal(
    after.res.body.message,
    'The n8n account mia@example.org belongs to another user of the identity provider. An administrator of n8n finds that user with the command n8n-users list in the container of n8n.',
  );

  // an expired link links nothing
  const late = fakeN8n({ persons: [OWNER, { ...linked, settings: { [LINK_SETTING]: { username: 'mia', expiresAt: '2026-12-14T09:59:59.999Z' } } }] });
  const expired = await call(signIn(late.n8n), { headers: MIA });
  assert.equal(expired.res.body.message, 'The link of the n8n account mia@example.org to mia expired at 2026-12-14T09:59:59.999Z. An administrator of n8n links it to mia with the command n8n-users link mia@example.org mia in the container of n8n.');
  assert.deepEqual(late.state.calls, []);
});

test('the link of n8n-users link names the account for the username, whatever email the identity provider sends', async () => {
  // the owner from before the proxy has another email at n8n than at the identity provider
  const owner = { email: 'owner@old.example.org', role: { slug: ROLES.owner }, settings: { [LINK_SETTING]: { username: 'ada', expiresAt: '2026-12-21T10:00:00.000Z' } } };
  const { n8n, state } = fakeN8n({ persons: [owner] });
  const middleware = signIn(n8n);
  const { passed, error, req } = await call(middleware, { headers: ADA });
  assert.equal(error, undefined);
  assert.equal(passed, true);
  assert.equal(req.cookies['n8n-auth'], 'token-1');
  assert.deepEqual(state.calls.slice(0, 1), [['settings', 'owner@old.example.org', { [UID_SETTING]: 'uid-ada', [LINK_SETTING]: null }]]);
  assert.equal(state.persons.length, 1);
  // another username with the email of the account gets the refusal of the waiting link, before the sign-in of ada
  const waiting = fakeN8n({ persons: [{ ...owner, email: 'mia@example.org' }] });
  const refused = await call(signIn(waiting.n8n), { headers: { ...MIA, 'x-authentik-groups': 'admins' } });
  assert.match(refused.res.body.message, /^The n8n account mia@example\.org waits for the sign-in of ada, not of mia\./);
  assert.equal(waiting.state.persons.length, 1);
});

test('refusals: another user ID, the owner outside the admin groups, disabled, enforced two-factor, no group, no email, no user ID', async () => {
  const { n8n, state } = fakeN8n({
    persons: [OWNER, { email: 'mia@example.org', role: { slug: ROLES.member }, disabled: true, settings: { [UID_SETTING]: 'uid-mia' } }],
  });
  const middleware = signIn(n8n);
  const cases = [
    [
      { ...OTTO, 'x-authentik-email': 'ada@example.org', 'x-authentik-groups': 'admins' },
      'The n8n account ada@example.org belongs to another user of the identity provider. An administrator of n8n finds that user with the command n8n-users list in the container of n8n.',
    ],
    [{ ...ADA, 'x-authentik-groups': 'members' }, 'ada@example.org owns this n8n and signs in only as a member of admins.'],
    [MIA, 'The n8n account mia@example.org is disabled.'],
    [OTTO, 'otto is a member of none of the groups that grant access to n8n: admins, members. An administrator of the identity provider adds the membership.'],
    [{ ...MIA, 'x-authentik-email': 'mia' }, 'The identity provider sent no valid email address for mia, so n8n can neither find nor create the account.'],
    [{ ...MIA, 'x-authentik-email': '' }, 'The identity provider sent no valid email address for mia, so n8n can neither find nor create the account.'],
    [{ ...MIA, 'x-authentik-uid': ' ' }, 'The identity provider sent no user ID for mia in the header x-authentik-uid, so n8n cannot tell whose account mia@example.org is.'],
  ];
  for (const [headers, message] of cases) {
    const { passed, res } = await call(middleware, { headers });
    assert.equal(passed, false, message);
    assert.equal(res.statusCode, 403);
    assert.equal(res.body.message, message);
    assert.equal(res.getHeader('set-cookie'), undefined);
  }
  assert.deepEqual(state.calls, []);

  const enforced = fakeN8n({ mfaEnforced: true, persons: [OWNER] });
  const { res } = await call(signIn(enforced.n8n), { headers: ADA });
  assert.equal(res.statusCode, 403);
  assert.match(res.body.message, /^n8n enforces its own two-factor authentication/);
});

test('a sign-in that passes the groups records its time once a minute, and a refused one ends it', async () => {
  let clock = NOW;
  const { n8n, state } = fakeN8n({ persons: [OWNER, { email: 'mia@example.org', role: { slug: ROLES.member }, settings: { [UID_SETTING]: 'uid-mia' } }] });
  const middleware = signIn(n8n, { now: () => clock, configuration: { ...configuration, recheckSeconds: 0 } });
  await call(middleware, { headers: MIA });
  clock += 59999;
  await call(middleware, { headers: MIA });
  assert.deepEqual(settingsCalls(state), [['settings', 'mia@example.org', { [VERIFIED_SETTING]: NOW_ISO }]]);
  clock += 1;
  await call(middleware, { headers: MIA });
  assert.deepEqual(settingsCalls(state)[1], ['settings', 'mia@example.org', { [VERIFIED_SETTING]: new Date(NOW + 60000).toISOString() }]);
  // a time in the future, such as after a clock moved back, is written anew
  state.persons[1].settings[VERIFIED_SETTING] = '2027-01-01T00:00:00.000Z';
  await call(middleware, { headers: MIA });
  assert.equal(settingsCalls(state).length, 3);

  // mia lost her group: the refusal ends the sign-in her API keys need
  const refused = await call(middleware, { headers: { ...MIA, 'x-authentik-groups': 'others' } });
  assert.equal(refused.res.statusCode, 403);
  assert.deepEqual(settingsCalls(state)[3], ['settings', 'mia@example.org', { [VERIFIED_SETTING]: null }]);
  assert.ok(logs.log.includes('n8n-auth: the API keys and MCP tokens of mia@example.org need a sign-in through the proxy that passes the groups again'));
  // the owner outside the admin groups loses it as well
  state.persons[0].settings[VERIFIED_SETTING] = NOW_ISO;
  await call(middleware, { headers: { ...ADA, 'x-authentik-groups': 'members' } });
  assert.deepEqual(settingsCalls(state)[4], ['settings', 'ada@example.org', { [VERIFIED_SETTING]: null }]);
});

test('a refused user ID is looked up once per recheck time, and a sign-in that passes again records its time at once', async () => {
  let clock = NOW;
  const { n8n, state } = fakeN8n({ persons: [OWNER, { email: 'mia@example.org', role: { slug: ROLES.member }, settings: { [UID_SETTING]: 'uid-mia', [VERIFIED_SETTING]: NOW_ISO } }] });
  const middleware = signIn(n8n, { now: () => clock });
  const outside = { ...MIA, 'x-authentik-groups': 'others' };
  await call(middleware, { headers: outside });
  const reads = state.reads;
  await call(middleware, { headers: outside });
  assert.equal(state.reads, reads);
  assert.equal(settingsCalls(state).length, 1);
  // back in her group, she signs in and records her time
  await call(middleware, { headers: MIA });
  assert.deepEqual(settingsCalls(state)[1], ['settings', 'mia@example.org', { [VERIFIED_SETTING]: NOW_ISO }]);
  // out again within the recheck time: the refusal ends it again
  await call(middleware, { headers: outside });
  assert.deepEqual(settingsCalls(state)[2], ['settings', 'mia@example.org', { [VERIFIED_SETTING]: null }]);
});

test('the public API and the MCP server from the proxy check the groups and issue no cookie', async () => {
  const { n8n, state } = fakeN8n({ persons: [OWNER, { email: 'mia@example.org', role: { slug: ROLES.member }, settings: { [UID_SETTING]: 'uid-mia' } }] });
  const middleware = signIn(n8n);
  for (const path of ['/api/v1/workflows', '/mcp-server/http']) {
    const { passed, error, res, req } = await call(middleware, { headers: MIA, path });
    assert.equal(passed, true, path);
    assert.equal(error, undefined);
    assert.equal(res.getHeader('set-cookie'), undefined);
    assert.deepEqual(req.cookies, {});
  }
  assert.deepEqual(state.calls, [['settings', 'mia@example.org', { [VERIFIED_SETTING]: NOW_ISO }]]);
  const refused = await call(middleware, { headers: OTTO, path: '/api/v1/workflows' });
  assert.equal(refused.passed, false);
  assert.equal(refused.res.statusCode, 403);
  assert.match(refused.res.body.message, /^otto is a member of none of the groups that grant access to n8n/);
  // a new user gets an account there, still without a cookie
  const alan = await call(middleware, { headers: ALAN, path: '/api/v1/workflows' });
  assert.equal(alan.passed, true);
  assert.equal(alan.res.getHeader('set-cookie'), undefined);
  assert.deepEqual(state.calls.filter(([kind]) => kind === 'create' || kind === 'issueCookie'), [['create', 'alan@example.org', ROLES.member, 'transaction']]);
});

test('the sign-in page after the sign-out of n8n goes to the sign-out of the identity provider, and otherwise into the editor', async () => {
  const { n8n, state } = fakeN8n({ persons: [{ ...OWNER, settings: { ...OWNER.settings, [VERIFIED_SETTING]: NOW_ISO } }] });
  const middleware = signIn(n8n);
  // the sign-out of n8n marks the browser for a minute
  const logout = await call(middleware, { headers: ADA, method: 'POST', path: '/rest/logout', cookies: { 'n8n-auth': 'token-1' } });
  assert.equal(logout.passed, true);
  assert.deepEqual(logout.res.cookies['n8n-auth-signed-out'], { value: '1', options: { httpOnly: true, maxAge: 60000, sameSite: 'lax', secure: false, path: '/' } });
  // the sign-in page that follows, without a session, goes to the sign-out of the outpost and ends the mark
  const out = await call(middleware, { headers: ADA, path: '/signin', accepts: 'html', cookies: { 'n8n-auth-signed-out': '1' } });
  assert.equal(out.passed, false);
  assert.equal(out.res.statusCode, 302);
  assert.equal(out.res.location, '/outpost.goauthentik.io/sign_out');
  assert.equal(out.res.cookies['n8n-auth-signed-out'].cleared, true);
  assert.deepEqual(state.calls, []);
  // without the mark, such as at a reload or from a bookmark, the sign-in page signs in and leads into the editor
  const reload = await call(middleware, { headers: ADA, path: '/signin', url: '/signin?redirect=%2Fworkflow%2F7', accepts: 'html' });
  assert.equal(reload.res.statusCode, 302);
  assert.equal(reload.res.location, './workflow/7');
  assert.deepEqual(state.calls, [['issueCookie', 'ada@example.org', false, undefined]]);
  const held = await call(middleware, { headers: ADA, path: '/signin', cookies: { 'n8n-auth': 'token-1' } });
  assert.equal(held.res.location, './');
  // with the address switched off, n8n shows its sign-in page as without this image
  const off = await call(signIn(n8n, { configuration: { ...configuration, signOutUrl: '' } }), { headers: ADA, path: '/signin', cookies: { 'n8n-auth-signed-out': '1' } });
  assert.equal(off.passed, true);
  // a sign-in page from outside the trusted network passes untouched
  assert.equal((await call(middleware, { headers: ADA, path: '/signin', peer: '10.0.6.9', cookies: { 'n8n-auth-signed-out': '1' } })).passed, true);
});

test('the sign-in page leads only to a path of n8n, relative to the path under which the proxy serves n8n', () => {
  assert.equal(editorTarget('/signin'), './');
  assert.equal(editorTarget('/signin?redirect=%2Fhome%2Fworkflows%3Fsort%3Dname'), './home/workflows?sort=name');
  for (const url of ['/signin?redirect=%2F%2Fevil.example.org', '/signin?redirect=https%3A%2F%2Fevil.example.org', '/signin?redirect=%2F%5Cevil.example.org', '/signin?redirect=workflow', '/signin?redirect=%2Fa%20b']) {
    assert.equal(editorTarget(url), './', url);
  }
});

test('an account with the two-factor authentication of n8n signs in, as the identity provider asks for the second factor', async () => {
  const { n8n, state } = fakeN8n({
    persons: [OWNER, { email: 'mo@example.org', role: { slug: ROLES.member }, mfaEnabled: true, settings: { [UID_SETTING]: 'uid-mo' } }],
  });
  const { passed, error, req } = await call(signIn(n8n), { headers: identity('mo', 'mo@example.org', 'Mo', 'members') });
  assert.equal(passed, true);
  assert.equal(error, undefined);
  assert.deepEqual(state.calls, [
    ['settings', 'mo@example.org', { [VERIFIED_SETTING]: NOW_ISO }],
    ['issueCookie', 'mo@example.org', false, undefined],
  ]);
  assert.equal(req.cookies['n8n-auth'], 'token-2');
});

test('the cookie of another account gets the session of the account the proxy names', async () => {
  const { n8n, state } = fakeN8n({
    persons: [OWNER, { email: 'mia@example.org', role: { slug: ROLES.member }, settings: { [UID_SETTING]: 'uid-mia', [VERIFIED_SETTING]: NOW_ISO } }],
  });
  const { req, passed } = await call(signIn(n8n), { headers: MIA, cookies: { 'n8n-auth': 'token-1' } });
  assert.equal(passed, true);
  assert.deepEqual(state.calls, [['issueCookie', 'mia@example.org', false, undefined]]);
  assert.equal(req.cookies['n8n-auth'], 'token-2');
});

test('an error of n8n goes to the error handling of n8n', async () => {
  const { n8n } = fakeN8n();
  n8n.ownership.setupOwner = async () => {
    throw new Error('database is gone');
  };
  const { passed, error } = await call(signIn(n8n), { headers: ADA });
  assert.equal(passed, true);
  assert.equal(error.message, 'database is gone');
  assert.ok(logs.error.some((line) => line.startsWith('n8n-auth: the sign-in of ada failed: Error: database is gone')));
});
