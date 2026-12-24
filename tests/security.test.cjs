const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const semver = require('../src/node_modules/semver');
const { allowed, evaluate } = require('../scripts/audit.cjs');
const baseline = require('../security/baseline-advisories.json');
const root = path.resolve(__dirname, '..');
const now = new Date('2026-10-22T00:00:00Z');

// Keep the historical snapshot intact. GitHub subsequently withdrew the
// braces advisory. A live npm audit finding must still fail the build.
const active = baseline.advisories.filter(a => !a.withdrawn).concat([
  { package: 'cross-spawn', ghsa: 'GHSA-w3gc-668g-rf8f', range: '<6.0.8 || >=7.0.0 <7.1.1' },
  { package: 'websocket-driver', ghsa: 'GHSA-mxfr-rg9v-vp3c', range: '<0.8.3' },
  { package: 'mysql2', ghsa: 'GHSA-f763-mv98-7rv9', range: '<3.25.0' },
  { package: 'ws', ghsa: 'GHSA-37g9-w4hg-h9qr', range: '<5.2.8 || >=6.0.0 <6.2.7 || >=7.0.0 <7.5.14 || >=8.0.0 <8.23.0' },
  { package: 'semver', ghsa: 'GHSA-rfgr-cjwv-66j6', range: '<5.7.3 || >=6.0.0 <6.3.2 || >=7.0.0 <7.8.6' },
]);

test('active advisory ranges are valid and absent from both npm lockfiles', () => {
  const blocked = [];
  for (const advisory of active) {
    assert.ok(semver.validRange(advisory.range.replaceAll(',', ' ')), advisory.ghsa);
  }
  for (const project of ['src', 'public']) {
    const lock = JSON.parse(readFileSync(path.join(root, project, 'package-lock.json')));
    for (const [node, item] of Object.entries(lock.packages)) {
      if (!node || !item.version) continue;
      const name = node.split('node_modules/').at(-1);
      for (const advisory of active.filter(a => a.package === name)) {
        if (semver.satisfies(item.version, advisory.range.replaceAll(',', ' '))) {
          blocked.push(`${project}:${name}@${item.version}:${advisory.ghsa}`);
        }
      }
    }
  }
  assert.deepEqual(blocked, []);
});

const advisory = { url: 'https://github.com/advisories/GHSA-vfj7-8cjw-p6xm', severity: 'high' };
const lock = { packages: { 'node_modules/braces': { version: '3.0.3', dev: true } } };
const report = { metadata: {}, vulnerabilities: {
  braces: { nodes: ['node_modules/braces'], via: [advisory] },
  micromatch: { nodes: ['node_modules/micromatch'], via: ['braces'] },
} };

test('the removed exception cannot suppress an audit finding even with an old clock', () => {
  assert.equal(evaluate(report, lock, now).blocked.length, 1);
  assert.equal(evaluate(report, lock, now).accepted.length, 0);
});
test('withdrawal in the snapshot does not suppress a live report after expiration', () => {
  assert.equal(evaluate(report, lock, new Date('2026-12-24T00:00:00Z')).blocked.length, 1);
});
test('the exception cannot cover runtime dependencies, another CVE or version, or expiration', () => {
  const nodes = ['node_modules/braces'];
  const policy = [{ package: 'braces', ghsa: 'GHSA-vfj7-8cjw-p6xm', devOnly: true,
    version: '3.0.3', expires: '2026-11-22' }];
  assert.equal(allowed('braces', 'GHSA-vfj7-8cjw-p6xm', nodes, lock, now, policy), true);
  assert.equal(allowed('braces', 'GHSA-vfj7-8cjw-p6xm', nodes,
    { packages: { [nodes[0]]: { version: '3.0.3' } } }, now, policy), false);
  assert.equal(allowed('braces', 'GHSA-new-vulnerability', nodes, lock, now, policy), false);
  assert.equal(allowed('braces', 'GHSA-vfj7-8cjw-p6xm', nodes,
    { packages: { [nodes[0]]: { version: '3.0.2', dev: true } } }, now, policy), false);
  assert.equal(allowed('braces', 'GHSA-vfj7-8cjw-p6xm', nodes, lock,
    new Date('2026-11-22T00:00:00Z'), policy), false);
});
test('network errors or incomplete audit results fail closed', () => {
  assert.throws(() => evaluate({ error: { code: 'TIMEOUT' } }, lock));
  assert.throws(() => evaluate({ metadata: {} }, lock));
  assert.throws(() => evaluate({ ...report, vulnerabilities: {
    broken: { via: ['missing'], nodes: [] },
  } }, lock));
});
