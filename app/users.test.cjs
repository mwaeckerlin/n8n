'use strict';
// The commands of n8n-users on a store that stands in for the database of n8n,
// the outermost foreign boundary; the end-to-end suite runs them in n8n.
const test = require('node:test');
const assert = require('node:assert/strict');
const { UID_SETTING, LINK_SETTING, VERIFIED_SETTING } = require('./settings.cjs');
const { USAGE, UsersError, parseArguments, accountLines, run } = require('./users.cjs');

const NOW = Date.parse('2026-12-14T10:00:00.000Z');

function fakeStore(accounts) {
  const state = { accounts: structuredClone(accounts), writes: [], transactions: 0, open: 0, closed: 0 };
  const inside = {
    accounts: async () => {
      assert.equal(state.open, 1, 'the accounts are read inside a transaction');
      return structuredClone(state.accounts);
    },
    // as the database: decide gets the stored settings, its keys merge into them, undefined removes one
    updateSettings: async (id, decide) => {
      assert.equal(state.open, 1, 'the settings are written inside a transaction');
      const account = state.accounts.find((entry) => entry.id === id);
      const changes = typeof decide === 'function' ? decide(structuredClone(account.settings ?? {})) : decide;
      if (!changes) return changes;
      state.writes.push([id, changes]);
      const settings = { ...(account.settings ?? {}) };
      for (const [key, value] of Object.entries(changes)) {
        if (value === undefined) delete settings[key];
        else settings[key] = value;
      }
      account.settings = settings;
      return changes;
    },
  };
  return {
    state,
    open: async () => ({
      transaction: async (work) => {
        state.transactions += 1;
        state.open += 1;
        try {
          return await work(inside);
        } finally {
          state.open -= 1;
        }
      },
      close: async () => {
        state.closed += 1;
      },
    }),
  };
}

const ACCOUNTS = [
  { id: 'a1', email: 'ada@example.org', role: { slug: 'global:owner' }, settings: { [UID_SETTING]: 'uid-ada', [VERIFIED_SETTING]: '2026-12-14T09:00:00.000Z' } },
  { id: 'a2', email: 'Lina@Example.org', role: { slug: 'global:member' }, settings: { userActivated: true } },
  { id: 'a3', email: 'max@example.org', role: { slug: 'global:member' }, settings: null },
];

async function runs(args, store) {
  const lines = [];
  await run(args, { open: store.open, out: (line) => lines.push(line), now: () => NOW });
  return lines;
}

test('the arguments: list, link with its days from 1 to 365, unlink; anything else prints the usage', () => {
  assert.deepEqual(parseArguments(['list']), { command: 'list' });
  assert.deepEqual(parseArguments(['link', 'lina@example.org', 'lina']), { command: 'link', email: 'lina@example.org', username: 'lina', days: 7 });
  assert.deepEqual(parseArguments(['link', '--days', '365', 'lina@example.org', 'lina']), { command: 'link', email: 'lina@example.org', username: 'lina', days: 365 });
  assert.deepEqual(parseArguments(['unlink', ' lina@example.org ']), { command: 'unlink', email: 'lina@example.org' });
  for (const args of [[], ['list', 'x'], ['link', 'lina@example.org'], ['link', 'a', 'b', 'c'], ['unlink'], ['unlink', '--all'], ['remove', 'x']]) {
    assert.throws(() => parseArguments(args), (error) => error instanceof UsersError && error.message === USAGE, JSON.stringify(args));
  }
  for (const days of ['0', '366', '1.5', 'x', undefined]) {
    const args = ['link', 'lina@example.org', 'lina', '--days'];
    if (days !== undefined) args.push(days);
    assert.throws(
      () => parseArguments(args),
      (error) => error instanceof UsersError && error.message === `--days is ${JSON.stringify(days ?? '')}; it must be a whole number of days from 1 to 365`,
      String(days),
    );
  }
});

test('list prints every account with its user ID, its link and its last sign-in through the proxy', async () => {
  const store = fakeStore([...ACCOUNTS, { id: 'a4', email: 'neo@example.org', role: { slug: 'global:member' }, settings: { [LINK_SETTING]: { username: 'neo', expiresAt: '2026-12-21T10:00:00.000Z' } } }]);
  assert.deepEqual(await runs(['list'], store), [
    'email\trole\tidentity_provider_user_id\tlink\tlast_sign_in_through_the_proxy',
    'ada@example.org\tglobal:owner\tuid-ada\t-\t2026-12-14T09:00:00.000Z',
    'Lina@Example.org\tglobal:member\t-\t-\t-',
    'max@example.org\tglobal:member\t-\t-\t-',
    'neo@example.org\tglobal:member\t-\tneo until 2026-12-21T10:00:00.000Z\t-',
  ]);
  assert.deepEqual(store.state.writes, []);
  assert.equal(store.state.closed, 1);
  assert.deepEqual(accountLines([]), ['email\trole\tidentity_provider_user_id\tlink\tlast_sign_in_through_the_proxy']);
});

test('link writes the link for the username into the account of the email, in any case, and keeps its other settings', async () => {
  const store = fakeStore(ACCOUNTS);
  assert.deepEqual(await runs(['link', 'lina@example.org', 'lina', '--days', '2'], store), [
    'n8n-users: the next sign-in through the proxy of lina until 2026-12-16T10:00:00.000Z links the account Lina@Example.org to that user of the identity provider',
  ]);
  assert.deepEqual(store.state.writes, [['a2', { [LINK_SETTING]: { username: 'lina', expiresAt: '2026-12-16T10:00:00.000Z' } }]]);
  assert.deepEqual(store.state.accounts[1].settings, { userActivated: true, [LINK_SETTING]: { username: 'lina', expiresAt: '2026-12-16T10:00:00.000Z' } });
  // a second link replaces the first one
  await runs(['link', 'LINA@example.org', 'lina2'], store);
  assert.deepEqual(store.state.accounts[1].settings[LINK_SETTING], { username: 'lina2', expiresAt: '2026-12-21T10:00:00.000Z' });
  // an account without settings gets them
  await runs(['link', 'max@example.org', 'max'], store);
  assert.deepEqual(store.state.accounts[2].settings, { [LINK_SETTING]: { username: 'max', expiresAt: '2026-12-21T10:00:00.000Z' } });
  // a username has one link at most
  await assert.rejects(
    runs(['link', 'lina@example.org', 'max'], store),
    (error) => error instanceof UsersError && error.message === 'the account max@example.org waits for the sign-in of max already; nothing changed; n8n-users unlink max@example.org removes its link',
  );
  assert.equal(store.state.writes.length, 3);
});

test('link changes nothing for an account of a user of the identity provider, and refuses an unknown or ambiguous email', async () => {
  const store = fakeStore(ACCOUNTS);
  assert.deepEqual(await runs(['link', 'ada@example.org', 'ada'], store), [
    'n8n-users: ada@example.org belongs to the user ID uid-ada of the identity provider already; nothing changed; n8n-users unlink ada@example.org removes the link',
  ]);
  await assert.rejects(runs(['link', 'nobody@example.org', 'x'], store), (error) => error instanceof UsersError && error.message === 'n8n has no account with the email nobody@example.org; nothing changed');
  const twice = fakeStore([...ACCOUNTS, { id: 'a5', email: 'lina@example.org', settings: {} }]);
  await assert.rejects(
    runs(['link', 'lina@example.org', 'lina'], twice),
    (error) => error instanceof UsersError && error.message === '2 accounts of n8n have the email lina@example.org in different case: a2, a5; nothing changed',
  );
  assert.deepEqual(store.state.writes, []);
  assert.deepEqual(twice.state.writes, []);
  // the database closes after an error as well
  assert.equal(store.state.closed, 2);
});

test('unlink removes the user ID, a waiting link and the last sign-in, and keeps the other settings', async () => {
  const store = fakeStore([...ACCOUNTS, { id: 'a4', email: 'neo@example.org', settings: { theme: 'dark', [LINK_SETTING]: { username: 'neo', expiresAt: '2026-12-21T10:00:00.000Z' } } }]);
  assert.deepEqual(await runs(['unlink', 'ada@example.org'], store), [
    'n8n-users: ada@example.org belongs to no user of the identity provider now, and its API keys and MCP tokens stop working; n8n-users link names the user of its next sign-in',
  ]);
  assert.deepEqual(store.state.writes, [['a1', { [UID_SETTING]: undefined, [LINK_SETTING]: undefined, [VERIFIED_SETTING]: undefined }]]);
  assert.deepEqual(store.state.accounts[0].settings, {});
  await runs(['unlink', 'neo@example.org'], store);
  assert.deepEqual(store.state.accounts[3].settings, { theme: 'dark' });
  assert.deepEqual(await runs(['unlink', 'lina@example.org'], store), ['n8n-users: Lina@Example.org belongs to no user of the identity provider; nothing changed']);
  assert.equal(store.state.writes.length, 2);
});
