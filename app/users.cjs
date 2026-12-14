'use strict';
// n8n-users: the accounts of n8n and the user of the identity provider each
// belongs to, for the administrator inside the container of n8n
// (docker exec <container> n8n-users ...).
//
//   n8n-users list
//       every account, tab-separated: email, role, the user ID of the identity
//       provider it belongs to, the link that waits for a sign-in, and the
//       last sign-in through the proxy that passed the groups; reads only
//   n8n-users link <email> <username> [--days <n>]
//       the next sign-in through the proxy of the user with this username
//       links the account with this email to that user of the identity
//       provider, and the account keeps its workflows and credentials; valid
//       for n days, 7 by default
//   n8n-users unlink <email>
//       the account belongs to no user of the identity provider any more, and
//       its API keys and MCP tokens stop working; link then names the user of
//       its next sign-in
//
// An account that existed before the sign-in through the proxy, such as one
// made with the sign-in form of n8n, belongs to no user of the identity
// provider, and the sign-in through the proxy refuses it until the
// administrator names the user with link (linkRefusal in settings.cjs). The
// link names the username, so the email of the user at the identity provider
// may differ from the email of the account; a username has one link at most.

const { UID_SETTING, LINK_SETTING, VERIFIED_SETTING, accountView } = require('./settings.cjs');

const DEFAULT_LINK_DAYS = 7;
const DAY_MS = 86400 * 1000;
const USAGE = 'usage: n8n-users list | n8n-users link <email> <username> [--days <n>] | n8n-users unlink <email>';

class UsersError extends Error {}

// { command: "list" }, { command: "link", email, username, days } or
// { command: "unlink", email }
function parseArguments(args) {
  const [command, ...rest] = args;
  if (command === 'list' && rest.length === 0) return { command };
  if (command === 'unlink' && rest.length === 1 && rest[0].trim() && !rest[0].startsWith('-')) return { command, email: rest[0].trim() };
  if (command !== 'link') throw new UsersError(USAGE);
  const names = [];
  let days = DEFAULT_LINK_DAYS;
  for (let index = 0; index < rest.length; index++) {
    if (rest[index] === '--days') {
      const value = rest[++index];
      if (!/^\d+$/.test(value ?? '') || Number(value) < 1 || Number(value) > 365) {
        throw new UsersError(`--days is ${JSON.stringify(value ?? '')}; it must be a whole number of days from 1 to 365`);
      }
      days = Number(value);
    } else if (names.length < 2 && !rest[index].startsWith('-') && rest[index].trim()) {
      names.push(rest[index].trim());
    } else {
      throw new UsersError(USAGE);
    }
  }
  if (names.length !== 2) throw new UsersError(USAGE);
  const [email, username] = names;
  return { command, email, username, days };
}

// a header, then one line per account
function accountLines(accounts) {
  return [
    ['email', 'role', 'identity_provider_user_id', 'link', 'last_sign_in_through_the_proxy'].join('\t'),
    ...accounts.map((account) => {
      const { email, role, uid, link, verifiedAt } = accountView(account);
      return [email, role ?? '-', uid ?? '-', link?.username ? `${link.username} until ${link.expiresAt}` : '-', verifiedAt ?? '-'].join('\t');
    }),
  ];
}

// the one account with this email, in any case
async function accountByEmail(store, email) {
  const wanted = email.toLowerCase();
  const accounts = (await store.accounts()).filter((account) => String(account.email ?? '').toLowerCase() === wanted);
  if (accounts.length === 0) throw new UsersError(`n8n has no account with the email ${email}; nothing changed`);
  if (accounts.length > 1) throw new UsersError(`${accounts.length} accounts of n8n have the email ${email} in different case: ${accounts.map((account) => account.id).join(', ')}; nothing changed`);
  return accounts[0];
}

// link: writes the link into the settings of the account; returns the line
// the command prints
async function link(store, email, username, days, now) {
  const account = await accountByEmail(store, email);
  const { uid } = accountView(account);
  if (uid) {
    return `n8n-users: ${account.email} belongs to the user ID ${uid} of the identity provider already; nothing changed; n8n-users unlink ${account.email} removes the link`;
  }
  // the sign-in of a username takes the one account linked to it
  const other = (await store.accounts()).find((entry) => entry.id !== account.id && accountView(entry).link?.username === username);
  if (other) {
    throw new UsersError(`the account ${other.email} waits for the sign-in of ${username} already; nothing changed; n8n-users unlink ${other.email} removes its link`);
  }
  const expiresAt = new Date(now + days * DAY_MS).toISOString();
  await store.updateSettings(account.id, { [LINK_SETTING]: { username, expiresAt } });
  return `n8n-users: the next sign-in through the proxy of ${username} until ${expiresAt} links the account ${account.email} to that user of the identity provider`;
}

// unlink: removes the user ID, a waiting link and the last sign-in from the
// settings of the account, which keeps its workflows and credentials; the
// write decides on the settings it reads itself
async function unlink(store, email) {
  const account = await accountByEmail(store, email);
  const removed = await store.updateSettings(account.id, (settings) => {
    const { uid, link: waiting } = accountView({ ...account, settings });
    return uid || waiting ? { [UID_SETTING]: undefined, [LINK_SETTING]: undefined, [VERIFIED_SETTING]: undefined } : null;
  });
  if (!removed) return `n8n-users: ${account.email} belongs to no user of the identity provider; nothing changed`;
  return `n8n-users: ${account.email} belongs to no user of the identity provider now, and its API keys and MCP tokens stop working; n8n-users link names the user of its next sign-in`;
}

// open: opens the database of n8n and returns the store, see database.cjs;
// each command reads and writes in one transaction, so its checks and its
// write see the same accounts
async function run(args, { open, out = console.log, now = Date.now }) {
  const options = parseArguments(args);
  const store = await open();
  try {
    const lines = await store.transaction(async (accounts) => {
      if (options.command === 'list') return accountLines(await accounts.accounts());
      if (options.command === 'unlink') return [await unlink(accounts, options.email)];
      return [await link(accounts, options.email, options.username, options.days, now())];
    });
    for (const line of lines) out(line);
  } finally {
    await store.close();
  }
}

module.exports = { USAGE, UsersError, parseArguments, accountLines, link, unlink, run };
