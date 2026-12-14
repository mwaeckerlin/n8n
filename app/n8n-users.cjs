#!/usr/bin/env node
'use strict';
// The command n8n-users of the image; users.cjs describes it.

const { USAGE, UsersError, run } = require('./users.cjs');
const { openStore } = require('./database.cjs');

run(process.argv.slice(2), { open: openStore }).then(
  () => process.exit(0),
  (error) => {
    if (error instanceof UsersError) {
      console.error(error.message === USAGE ? error.message : `n8n-users: ${error.message}`);
      process.exit(error.message === USAGE ? 2 : 1);
    }
    console.error(`n8n-users: the database of n8n cannot be read or written: ${error.stack ?? error}`);
    process.exit(1);
  },
);
