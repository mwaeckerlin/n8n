'use strict';
// The transactions of database.cjs on a repository that answers as the
// UserRepository of n8n, the outermost foreign boundary; the end-to-end suite
// runs them on the SQLite database of n8n.
const test = require('node:test');
const assert = require('node:assert/strict');
const { StoreError, updateSettings, inTransaction } = require('./database.cjs');

const LOCK = { lock: { mode: 'pessimistic_write', tables: ['user'] } };

// the repository records every query with the transaction it ran in
function fakeUsers(type, users) {
  const state = { users: structuredClone(users), queries: [], transactions: 0 };
  let current = null;
  const manager = {
    connection: { options: { type } },
    async findOne(target, options) {
      state.queries.push(['findOne', current, options]);
      return structuredClone(state.users.find((user) => user.id === options.where.id) ?? null);
    },
    async find(target, options) {
      state.queries.push(['find', current, options]);
      return structuredClone(state.users);
    },
    async save(user) {
      state.queries.push(['save', current, user.id]);
      state.users = state.users.map((entry) => (entry.id === user.id ? structuredClone(user) : entry));
    },
  };
  return {
    state,
    target: 'User',
    manager: {
      async transaction(work) {
        state.transactions += 1;
        current = state.transactions;
        try {
          return await work(manager);
        } finally {
          current = null;
        }
      },
    },
  };
}

test('a write of the settings reads the account locked on PostgreSQL, as n8n locks its rows there, and unlocked on SQLite', async () => {
  for (const [type, lock] of [['postgres', LOCK], ['sqlite-pooled', {}]]) {
    const users = fakeUsers(type, [{ id: 'a1', settings: { keep: 1, drop: 2 } }]);
    assert.deepEqual(await updateSettings(users, 'a1', { drop: undefined, add: null }), { drop: undefined, add: null });
    assert.deepEqual(users.state.users[0].settings, { keep: 1, add: null }, type);
    assert.deepEqual(users.state.queries, [['findOne', 1, { where: { id: 'a1' }, ...lock }], ['save', 1, 'a1']], type);
  }
});

test('the decision of a write reads the settings of its own read, and no changes write nothing', async () => {
  const users = fakeUsers('postgres', [{ id: 'a1', settings: null }]);
  const seen = [];
  assert.equal(await updateSettings(users, 'a1', (settings) => (seen.push(settings), null)), null);
  assert.deepEqual(seen, [{}]);
  assert.deepEqual(users.state.queries.map(([query]) => query), ['findOne']);
  await assert.rejects(updateSettings(users, 'a9', {}), (error) => error instanceof StoreError && error.message === 'n8n has no account with the ID a9');
});

test('a command of n8n-users locks every account first, then reads and writes in the same transaction', async () => {
  const users = fakeUsers('postgres', [{ id: 'a1', email: 'ada@example.org', role: { slug: 'global:owner' }, disabled: false, settings: null }]);
  const accounts = await inTransaction(users, async (store) => {
    const read = await store.accounts();
    await store.updateSettings('a1', { link: 'x' });
    return read;
  });
  assert.deepEqual(accounts, [{ id: 'a1', email: 'ada@example.org', role: { slug: 'global:owner' }, disabled: false, settings: {} }]);
  assert.deepEqual(users.state.queries, [
    ['find', 1, { select: { id: true }, ...LOCK }],
    ['find', 1, { relations: { role: true }, order: { email: 'ASC' } }],
    ['findOne', 1, { where: { id: 'a1' }, ...LOCK }],
    ['save', 1, 'a1'],
  ]);
  const sqlite = fakeUsers('sqlite-pooled', []);
  await inTransaction(sqlite, async (store) => await store.accounts());
  assert.deepEqual(sqlite.state.queries[0], ['find', 1, { select: { id: true } }]);
});
