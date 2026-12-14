'use strict';
// The address the health check of the image asks, from the settings of n8n.
const test = require('node:test');
const assert = require('node:assert/strict');
const { target } = require('./healthcheck.cjs');

test('the health check asks n8n where n8n listens, on its readiness path', () => {
  assert.deepEqual(target({}), { secure: false, host: '127.0.0.1', port: 5678, path: '/healthz/readiness' });
  assert.deepEqual(target({ N8N_LISTEN_ADDRESS: '::', N8N_PORT: '8080', N8N_ENDPOINT_HEALTH: 'status/' }), {
    secure: false,
    host: '127.0.0.1',
    port: 8080,
    path: '/status/readiness',
  });
  assert.deepEqual(target({ N8N_LISTEN_ADDRESS: '10.0.5.2' }).host, '10.0.5.2');
  assert.deepEqual(target({ N8N_LISTEN_ADDRESS: 'fd00::2' }).host, '[fd00::2]');
  // n8n serves https itself only with a key and a certificate
  assert.equal(target({ N8N_PROTOCOL: 'https' }).secure, false);
  assert.equal(target({ N8N_PROTOCOL: 'https', N8N_SSL_KEY: '/k.pem', N8N_SSL_CERT: '/c.pem' }).secure, true);
});
