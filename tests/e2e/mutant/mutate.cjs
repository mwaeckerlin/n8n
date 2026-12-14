'use strict';
// Takes one check out of the sign-in in the given directory, the check that a
// test of the mutant ranges of tests/run-e2e.sh exists for; the build stops
// when the mutation is unknown or its check is not found exactly once.
//
//   node mutate.cjs <directory> <mutation>

const fs = require('node:fs');
const path = require('node:path');

// name: the file, the check, what replaces it; the comment names the test that must fail
const MUTATIONS = {
  // the addresses of the n8n container count as trusted: ignores_the_identity_headers_n8n_sends_to_itself
  self: ['settings.cjs', 'if (!type || local.has(address)) return false;', 'if (!type) return false;'],
  // a network of every address is accepted: test_identity_headers_from_outside_the_trusted_network_sign_in_nobody
  'any-network': ['settings.cjs', 'if (prefix !== undefined && Number(prefix) === 0) {', 'if (false) {'],
  // no path is served without the sign-in, the public API with a key among them: signs_in_nobody_on_the_public_api
  sessionless: ['settings.cjs', 'return prefixes.some((prefix) => lower === prefix || lower.startsWith(`${prefix}/`));', 'return false;'],
  // the sign-in comes first, before the webhooks of n8n: test_a_webhook_behind_the_forward_auth_answers_the_signed_in_user_without_a_cookie
  first: ['hook.cjs', 'return cookieParser + 1;', 'return 0;'],
  // the owner setup of n8n stays open: test_the_owner_setup_of_n8n_is_closed
  'owner-setup': ['hook.cjs', 'closeOwnerSetup(internals.OwnerController, configuration.adminGroups);', ''],
  // the sign-in form of n8n stays open for linked accounts: test_the_sign_in_form_of_n8n_refuses_the_linked_account
  'sign-in-form': ['hook.cjs', 'closeSignInForm(internals.AuthController, internals.ForbiddenError);', ''],
  // an account without a user ID signs in without a link: test_an_account_from_before_the_proxy_is_refused_until_the_administrator_links_it
  'link-refusal': ['settings.cjs', 'const refusal = linkRefusal(account.email, username, account.link, now);', 'const refusal = null;'],
  // every API key passes: test_an_api_key_is_refused_once_the_last_sign_in_of_its_owner_is_older_than_the_max_age
  'key-refusal': ['keys.cjs', 'const refusal = keyRefusal(accountView(await persons.findByIdWithRole(user.id)), now(), maxAgeMs);', 'const refusal = null;'],
  // a refused sign-in leaves the API keys working: test_a_member_removed_from_the_member_group_loses_n8n_and_his_api_key_and_gets_both_back
  revoke: ['sign-in.cjs', 'async function revoke(uid) {', 'async function revoke(uid) {\n    return;'],
};

const [directory, name] = process.argv.slice(2);
if (!directory || !Object.hasOwn(MUTATIONS, name ?? '')) {
  console.error(`usage: node mutate.cjs <directory> <mutation>; the mutations: ${Object.keys(MUTATIONS).join(', ')}`);
  process.exit(2);
}
const [file, from, to] = MUTATIONS[name];
const target = path.join(directory, file);
const text = fs.readFileSync(target, 'utf8');
if (text.split(from).length !== 2) {
  console.error(`mutate.cjs: ${target} holds "${from}" not exactly once`);
  process.exit(1);
}
fs.writeFileSync(target, text.replace(from, to));
console.log(`mutate.cjs: the check ${name} of the sign-in taken out of ${target}`);
