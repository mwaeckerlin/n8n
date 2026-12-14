'use strict';
// Build step and image contract: fails, and names what is missing, when the
// n8n of the base image lacks an internal the sign-in or n8n-users uses.

const { createRequire } = require('node:module');
const { loadInternals } = require('./internals.cjs');

try {
  // as bin/n8n of n8n starts: the metadata of its decorators and its
  // configuration before its modules
  const load = createRequire(require.resolve('n8n'));
  load('reflect-metadata');
  load('./config');
  const { version } = loadInternals();
  console.log(`n8n-auth: n8n ${version} offers every internal the sign-in through the proxy and n8n-users use`);
  process.exit(0);
} catch (error) {
  console.error(`n8n-auth: ${error.message}`);
  process.exit(1);
}
