'use strict';
// The check of keys.cjs on classes that stand in for AuthStrategyRegistry and
// McpServerMiddlewareService of n8n, the outermost foreign boundary; the
// end-to-end suite runs it in n8n.
const test = require('node:test');
const assert = require('node:assert/strict');
const { UID_SETTING, VERIFIED_SETTING } = require('./settings.cjs');
const { guardKeys } = require('./keys.cjs');

const NOW = Date.parse('2026-12-14T10:00:00.000Z');
const HOUR = 3600 * 1000;
const warnings = [];
test.mock.method(console, 'warn', (line) => warnings.push(String(line)));

// the accounts: 1 signed in an hour ago, 2 nine hours ago, 3 never, 4 belongs to no user of the identity provider
const ACCOUNTS = {
  1: { id: 1, email: 'mia@example.org', settings: { [UID_SETTING]: 'uid-mia', [VERIFIED_SETTING]: new Date(NOW - HOUR).toISOString() } },
  2: { id: 2, email: 'max@example.org', settings: { [UID_SETTING]: 'uid-max', [VERIFIED_SETTING]: new Date(NOW - 9 * HOUR).toISOString() } },
  3: { id: 3, email: 'neo@example.org', settings: { [UID_SETTING]: 'uid-neo' } },
  4: { id: 4, email: 'old@example.org', settings: {} },
};

// fresh classes per test, with the behaviour of n8n the check relies on
function fakes() {
  class Registry {
    constructor(grants) {
      this.grants = grants;
    }
    async buildContextFromToken(token) {
      return this.grants[token] ?? null;
    }
    async authenticate(req) {
      const grant = this.grants[req.headers['x-n8n-api-key']];
      if (!grant) return { authenticated: false, challenges: ['Bearer'] };
      req.user = grant.subject;
      req.tokenGrant = grant;
      return { authenticated: true };
    }
  }
  class McpServer {
    constructor() {
      this.refused = [];
    }
    async settleSecurityContext(req, res, next, inbound, context) {
      req.user = context.subject;
      next();
    }
    async refuseAdmitted(req, res, inbound, context, reason) {
      this.refused.push(reason);
      res.statusCode = 401;
    }
  }
  const persons = { findByIdWithRole: async (id) => (ACCOUNTS[id] ? structuredClone(ACCOUNTS[id]) : null) };
  guardKeys({ Registry, McpServer, persons, maxAgeMs: 8 * HOUR, now: () => NOW });
  return { Registry, McpServer };
}

const grant = (id) => ({ subject: { id, email: ACCOUNTS[id]?.email }, scopes: [], apiKeyId: `key-${id}` });

test('an API key of the public API passes while its owner signed in through the proxy within the max age', async () => {
  const { Registry } = fakes();
  const registry = new Registry({ k1: grant(1), k2: grant(2), k3: grant(3), k4: grant(4), k5: grant(5) });
  const req = { method: 'GET', path: '/api/v1/workflows', headers: { 'x-n8n-api-key': 'k1' } };
  assert.deepEqual(await registry.authenticate(req), { authenticated: true });
  assert.equal(req.user.id, 1);
  for (const key of ['k2', 'k3', 'k4', 'k5']) {
    const refused = { method: 'GET', path: '/api/v1/workflows', headers: { 'x-n8n-api-key': key } };
    assert.deepEqual(await registry.authenticate(refused), { authenticated: false, challenges: [] }, key);
    assert.equal(refused.user, undefined);
    assert.equal(refused.tokenGrant, undefined);
  }
  assert.ok(warnings.includes('n8n-auth: refused the credential of max@example.org on GET /api/v1/workflows: the last sign-in of max@example.org through the proxy that passed the groups was at 2026-12-14T01:00:00.000Z, longer ago than N8N_AUTH_SIGN_IN_MAX_AGE'));
  assert.ok(warnings.includes('n8n-auth: refused the credential of neo@example.org on GET /api/v1/workflows: neo@example.org has no sign-in through the proxy that passed the groups'));
  assert.ok(warnings.includes('n8n-auth: refused the credential of old@example.org on GET /api/v1/workflows: the n8n account old@example.org belongs to no user of the identity provider'));
  // a request that n8n refuses itself keeps the answer of n8n
  assert.deepEqual(await registry.authenticate({ headers: { 'x-n8n-api-key': 'unknown' } }), { authenticated: false, challenges: ['Bearer'] });
});

test('an API key of the MCP server, and the user a grant acts for, pass the same check', async () => {
  const { Registry } = fakes();
  const registry = new Registry({ k1: grant(1), k2: grant(2), acting: { ...grant(1), actor: { id: 3, email: ACCOUNTS[3].email } } });
  assert.deepEqual(await registry.buildContextFromToken('k1'), grant(1));
  assert.equal(await registry.buildContextFromToken('k2'), false);
  assert.equal(await registry.buildContextFromToken('acting'), false);
  assert.equal(await registry.buildContextFromToken('unknown'), null);
});

test('an OAuth token of the MCP server passes while its user signed in through the proxy within the max age', async () => {
  const { McpServer } = fakes();
  const server = new McpServer();
  const passed = { method: 'POST', path: '/mcp-server/http' };
  let nexts = 0;
  await server.settleSecurityContext(passed, {}, () => (nexts += 1), {}, { subject: { id: 1 }, clientId: 'c' });
  assert.equal(nexts, 1);
  assert.equal(passed.user.id, 1);
  const res = {};
  await server.settleSecurityContext({ method: 'POST', path: '/mcp-server/http' }, res, () => (nexts += 1), {}, { subject: { id: 2 }, clientId: 'c' });
  assert.equal(nexts, 1);
  assert.equal(res.statusCode, 401);
  assert.deepEqual(server.refused, ['unknown-subject']);
});

test('the check is put in place once, however often the hook calls it', async () => {
  const { Registry, McpServer } = fakes();
  const { authenticate } = Registry.prototype;
  const { settleSecurityContext } = McpServer.prototype;
  guardKeys({ Registry, McpServer, persons: { findByIdWithRole: async () => null }, maxAgeMs: HOUR, now: () => NOW });
  assert.equal(Registry.prototype.authenticate, authenticate);
  assert.equal(McpServer.prototype.settleSecurityContext, settleSecurityContext);
  // the first check stays in force
  assert.deepEqual(await new Registry({ k1: grant(1) }).authenticate({ headers: { 'x-n8n-api-key': 'k1' } }), { authenticated: true });
});
