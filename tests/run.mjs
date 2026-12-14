#!/usr/bin/env node
// The test runner of this repository. Every test has a stable ID and runs
// the npm script test:<ID>; none needs another, and each end-to-end range
// starts a stack of its own. The journal build/test-journal.json records each
// test before it starts and its result, duration and inputs right after it.
//
//   node tests/run.mjs                        every test, in the order below
//   node tests/run.mjs --list                 the IDs and what each test checks
//   node tests/run.mjs --from unit --to image the tests from one ID or position to another, both included
//   node tests/run.mjs --resume               only the tests that have not passed on their current inputs
//
// The inputs of a test are its files, and the ID of the image mwaeckerlin/n8n
// for the tests that run the image; a test that passed on the same inputs
// passed on the current source state.

import { createHash, randomUUID } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const JOURNAL = join(ROOT, 'build', 'test-journal.json');
const IMAGE = 'mwaeckerlin/n8n';

// ID, what it checks, the files it reads, whether it runs the image
const TESTS = [
  ['docs', 'every feature has a test, and no test is skipped', ['FEATURES.md', 'TESTS.md', 'tests/', 'app/'], false],
  ['pipeline', 'the tests build no image', ['package.json', 'tests/pipeline-contract.sh'], false],
  ['owned', 'the cleanup removes only the resources of its own run', ['tests/owned.sh', 'tests/test-owned.sh'], false],
  ['unit', 'the settings, the sign-in, the API keys and n8n-users against services that answer as n8n', ['app/'], false],
  ['image', 'the image contract', ['tests/image-contract.sh'], true],
  ['e2e:main', 'the end-to-end range main', ['tests/'], true],
  ['e2e:groups', 'the end-to-end range groups', ['tests/'], true],
  ['e2e:mutant-network', 'the end-to-end range mutant-network', ['tests/'], true],
  ['e2e:mutant-accounts', 'the end-to-end range mutant-accounts', ['tests/'], true],
  ['e2e:mutant-groups', 'the end-to-end range mutant-groups', ['tests/'], true],
].map(([id, checks, files, image]) => ({ id, checks, files, image }));

class RunError extends Error {}

function parse(args) {
  const options = { list: false, resume: false, from: undefined, to: undefined };
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--list') options.list = true;
    else if (argument === '--resume') options.resume = true;
    else if (argument === '--from' || argument === '--to') {
      if (index + 1 >= args.length) throw new RunError(`${argument} needs an ID or a position`);
      options[argument.slice(2)] = args[(index += 1)];
    } else throw new RunError(`unknown argument ${argument}; usage: node tests/run.mjs [--list] [--resume] [--from <ID or position>] [--to <ID or position>]`);
  }
  return options;
}

// an ID, or a position from 1
function position(name, wanted, fallback) {
  if (wanted === undefined) return fallback;
  const index = /^\d+$/.test(wanted) ? Number(wanted) - 1 : TESTS.findIndex((test) => test.id === wanted);
  if (index < 0 || index >= TESTS.length) throw new RunError(`--${name} ${wanted} names no test; node tests/run.mjs --list names them`);
  return index;
}

function select({ from, to }) {
  const first = position('from', from, 0);
  const last = position('to', to, TESTS.length - 1);
  if (first > last) throw new RunError(`--from ${from} comes after --to ${to}, so the range holds no test`);
  return TESTS.slice(first, last + 1);
}

// the files of the repository under the given paths, tracked or new, without the ignored ones
function files(paths) {
  return execFileSync('git', ['-C', ROOT, 'ls-files', '--cached', '--others', '--exclude-standard', '--', ...paths], { encoding: 'utf8' })
    .split('\n')
    .filter(Boolean)
    .sort();
}

function imageId() {
  const result = spawnSync('docker', ['image', 'inspect', '--format', '{{.Id}}', IMAGE], { encoding: 'utf8' });
  return result.status === 0 ? result.stdout.trim() : 'missing';
}

function inputs(test, image) {
  const hash = createHash('sha256');
  for (const file of files(test.files)) {
    hash.update(`${file}\0`);
    try {
      hash.update(readFileSync(join(ROOT, file)));
    } catch {
      hash.update('deleted');
    }
    hash.update('\0');
  }
  if (test.image) hash.update(`image\0${image}`);
  return hash.digest('hex');
}

function load() {
  try {
    return JSON.parse(readFileSync(JOURNAL, 'utf8'));
  } catch {
    return { results: {} };
  }
}

function save(journal) {
  mkdirSync(dirname(JOURNAL), { recursive: true });
  const temporary = `${JOURNAL}.${process.pid}`;
  writeFileSync(temporary, `${JSON.stringify(journal, null, 2)}\n`);
  renameSync(temporary, JOURNAL);
}

function main() {
  const options = parse(process.argv.slice(2));
  if (options.list) {
    TESTS.forEach((test, index) => console.log(`${index + 1}\t${test.id}\tnpm run test:${test.id}\t${test.checks}`));
    return 0;
  }
  const selection = select(options);
  const image = imageId();
  const journal = load();
  journal.run = { id: randomUUID(), started: new Date().toISOString(), range: selection.map((test) => test.id), resume: options.resume };
  // no test needs another; the tests of the image need the image of npm run build
  journal.inventory = TESTS.map((test) => ({ id: test.id, prerequisites: test.image ? [`the image ${IMAGE} of npm run build`] : [] }));
  save(journal);

  const counts = { passed: 0, failed: 0, kept: 0 };
  for (const test of selection) {
    const hash = inputs(test, image);
    const last = journal.results[test.id];
    if (options.resume && last?.result === 'passed' && last.inputs === hash) {
      console.log(`==> ${test.id}: passed on these inputs at ${last.finished}, kept`);
      counts.kept += 1;
      continue;
    }
    journal.results[test.id] = { result: 'running', inputs: hash, started: new Date().toISOString(), run: journal.run.id };
    save(journal);
    console.log(`==> ${test.id}: npm run test:${test.id}`);
    const start = Date.now();
    const run = spawnSync('npm', ['run', '--silent', `test:${test.id}`], { cwd: ROOT, stdio: 'inherit' });
    const result = run.status === 0 ? 'passed' : 'failed';
    journal.results[test.id] = {
      result,
      inputs: hash,
      started: journal.results[test.id].started,
      finished: new Date().toISOString(),
      seconds: Math.round((Date.now() - start) / 1000),
      status: run.status ?? run.signal,
      run: journal.run.id,
    };
    save(journal);
    counts[result] += 1;
  }
  const failed = selection.filter((test) => journal.results[test.id]?.result === 'failed').map((test) => test.id);
  console.log(`==> tests: ${counts.passed} passed, ${counts.failed} failed, ${counts.kept} kept from earlier runs${failed.length ? `; failed: ${failed.join(' ')}` : ''}`);
  return failed.length ? 1 : 0;
}

try {
  process.exitCode = main();
} catch (error) {
  if (!(error instanceof RunError)) throw error;
  console.error(`run.mjs: ${error.message}`);
  process.exitCode = 2;
}
