'use strict';
// The health check of the image: asks n8n in this container on its readiness
// path and ends with 0 when n8n answers 200, with 1 otherwise. It reads the
// address as n8n does, from N8N_PORT, N8N_LISTEN_ADDRESS, N8N_PROTOCOL with
// N8N_SSL_KEY and N8N_SSL_CERT, and N8N_ENDPOINT_HEALTH, with the defaults of n8n.

const http = require('node:http');
const https = require('node:https');
const net = require('node:net');

const TIMEOUT_MS = 8000;

function target(env = process.env) {
  // n8n serves https itself only with a key and a certificate
  const secure = env.N8N_PROTOCOL === 'https' && Boolean(env.N8N_SSL_KEY) && Boolean(env.N8N_SSL_CERT);
  const listen = String(env.N8N_LISTEN_ADDRESS ?? '').trim();
  // an address of every interface answers on loopback as well
  const host = !listen || listen === '::' || listen === '0.0.0.0' ? '127.0.0.1' : listen;
  const port = Number(String(env.N8N_PORT ?? '').trim() || 5678);
  const health = String(env.N8N_ENDPOINT_HEALTH ?? '/healthz').trim() || '/healthz';
  const path = `/${health.replace(/^\/+|\/+$/g, '')}/readiness`;
  return { secure, host: net.isIPv6(host) ? `[${host}]` : host, port, path };
}

function check(env = process.env) {
  const { secure, host, port, path } = target(env);
  const url = `${secure ? 'https' : 'http'}://${host}:${port}${path}`;
  return new Promise((resolve) => {
    // the certificate names the public host, not this address
    const request = (secure ? https : http).get(url, { timeout: TIMEOUT_MS, rejectUnauthorized: false }, (response) => {
      response.resume();
      resolve({ url, status: response.statusCode });
    });
    request.on('timeout', () => request.destroy(new Error(`no answer within ${TIMEOUT_MS / 1000} seconds`)));
    request.on('error', (error) => resolve({ url, error: error.message }));
  });
}

if (require.main === module) {
  check().then(({ url, status, error }) => {
    if (status === 200) process.exit(0);
    console.error(`n8n is not ready at ${url}: ${error ?? `HTTP status ${status}`}`);
    process.exit(1);
  });
}

module.exports = { target, check };
