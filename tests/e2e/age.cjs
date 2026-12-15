'use strict';
// Moves the last sign-in through the proxy of an account the given hours into
// the past, so the test reaches the end of N8N_AUTH_SIGN_IN_MAX_AGE without
// waiting for it. tests/run-e2e.sh feeds this file to node in the container of
// n8n, which opens the database the way n8n-users does:
//
//   node - <email> <hours> < tests/e2e/age.cjs

const { openStore } = require('/opt/n8n-auth/database.cjs');
const { VERIFIED_SETTING } = require('/opt/n8n-auth/settings.cjs');

async function main() {
  const [email, hours] = process.argv.slice(2);
  if (!email || !/^\d+$/.test(hours ?? '')) throw new Error('usage: node - <email> <hours> < tests/e2e/age.cjs');
  const store = await openStore();
  try {
    const moved = await store.transaction(async (accounts) => {
      const account = (await accounts.accounts()).find((entry) => entry.email === email);
      if (!account) throw new Error(`n8n has no account ${email}`);
      if (!account.settings[VERIFIED_SETTING]) throw new Error(`${email} has no sign-in through the proxy to move`);
      const at = new Date(Date.parse(account.settings[VERIFIED_SETTING]) - Number(hours) * 3600 * 1000).toISOString();
      await accounts.updateSettings(account.id, { [VERIFIED_SETTING]: at });
      return at;
    });
    console.log(`moved the last sign-in of ${email} through the proxy to ${moved}`);
  } finally {
    await store.close();
  }
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(`age.cjs: ${error.stack ?? error}`);
    process.exit(1);
  },
);
