'use strict';
// The settings of the accounts of n8n, read and written in one transaction,
// for the sign-in in the running n8n and for n8n-users; and the database of
// n8n for n8n-users, opened as the commands of n8n open it: the configuration
// of n8n from its environment, its modules, then its connection.

const { createRequire } = require('node:module');

class StoreError extends Error {}

// n8n locks the rows it reads for a write on PostgreSQL only, with the table
// named, as its own repositories do; SQLite knows no row lock
function lockOf(manager) {
  return manager.connection.options.type === 'postgres' ? { lock: { mode: 'pessimistic_write', tables: ['user'] } } : {};
}

function view(user) {
  return { id: user.id, email: user.email, role: user.role, disabled: user.disabled, settings: user.settings ?? {} };
}

// Reads the account with this ID inside the transaction of manager, hands its
// settings to decide, a function or the changes themselves, and writes the
// keys decide returns onto them: a key whose value is undefined goes away, the
// other settings stay as the read found them, and no changes write nothing.
// Returns the changes.
async function writeSettings(manager, target, id, decide) {
  const user = await manager.findOne(target, { where: { id }, ...lockOf(manager) });
  if (!user) throw new StoreError(`n8n has no account with the ID ${id}`);
  const changes = typeof decide === 'function' ? decide(user.settings ?? {}) : decide;
  if (!changes) return changes;
  const settings = { ...(user.settings ?? {}) };
  for (const [key, value] of Object.entries(changes)) {
    if (value === undefined) delete settings[key];
    else settings[key] = value;
  }
  user.settings = settings;
  await manager.save(user);
  return changes;
}

// the settings of one account in a transaction of its own; users: the
// UserRepository of n8n
async function updateSettings(users, id, decide) {
  return await users.manager.transaction(async (manager) => await writeSettings(manager, users.target, id, decide));
}

// work(store) in one transaction that first locks every account against other
// writers on PostgreSQL, so a check over all accounts and the write that
// follows from it see the same accounts
async function inTransaction(users, work) {
  return await users.manager.transaction(async (manager) => {
    await manager.find(users.target, { select: { id: true }, ...lockOf(manager) });
    return await work({
      accounts: async () => (await manager.find(users.target, { relations: { role: true }, order: { email: 'ASC' } })).map(view),
      updateSettings: async (id, decide) => await writeSettings(manager, users.target, id, decide),
    });
  });
}

async function openStore() {
  // the command prints its own lines; n8n logs only its warnings and errors,
  // unless the deployment set its level
  process.env.N8N_LOG_LEVEL ??= 'warn';
  const load = createRequire(require.resolve('n8n'));
  load('reflect-metadata');
  // the configuration first, as bin/n8n of n8n loads it before the entities of @n8n/db
  load('./config');
  const { Container } = load('@n8n/di');
  const { ModuleRegistry } = load('@n8n/backend-common');
  // the modules n8n ships as packages, registered as the command registry of
  // n8n registers them before it loads the modules
  const { packagedModules } = load('./modules/modules.manifest');
  const modules = Container.get(ModuleRegistry);
  modules.registerPackagedModules(packagedModules);
  await modules.loadModules();
  const { DbConnection, UserRepository } = load('@n8n/db');
  const connection = Container.get(DbConnection);
  await connection.init();
  const users = Container.get(UserRepository);
  return {
    transaction: async (work) => await inTransaction(users, work),
    close: async () => await connection.close(),
  };
}

module.exports = { StoreError, openStore, updateSettings, inTransaction };
