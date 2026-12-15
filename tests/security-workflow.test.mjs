import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { load } from 'js-yaml';
import { reviewReport } from '../scripts/security-scan.mjs';

const yaml = async path => load(await readFile(new URL('../.github/' + path, import.meta.url), 'utf8'));
const action = './.github/actions/security-scan';

test('security gates reject missing inventories and high severity fixes without hiding unfixed findings', () => {
  const image = { Packages: [{ Name: 'ffmpeg' }, { Name: 'typeorm' }], Vulnerabilities: [] };
  const scan = (OS = { Family: 'alpine' }) => reviewReport('api', { Results: [image], Metadata: { OS } });
  assert.throws(() => reviewReport('api', { Results: [] }), /ffmpeg missing/);
  assert.throws(() => scan({}), /operating system/);
  assert.throws(() => scan({ Family: 'alpine', EOSL: true }), /operating system/);
  assert.throws(() => reviewReport('android', { Results: [{ Packages: [{ Name: 'com.google.zxing:core' }] }] }), /gradle missing/);
  image.Vulnerabilities.push({ Severity: 'CRITICAL', VulnerabilityID: 'unfixed' }, { Severity: 'MEDIUM', FixedVersion: '2' });
  assert.doesNotThrow(scan);
  for (const Severity of ['HIGH', 'CRITICAL']) {
    image.Vulnerabilities.push({ Severity, FixedVersion: '2' });
    assert.throws(scan, /Review artifacts/);
    image.Vulnerabilities.pop();
  }
  const Results = ['api/Dockerfile', 'web/Dockerfile', 'installation.example.yaml', 'production-reference.yaml', 'installation-setup.pod.yaml']
    .map(Target => ({ Target, MisconfSummary: { Successes: 1 } }));
  assert.throws(() => reviewReport('config', { Results: Results.slice(1) }), /api\/Dockerfile/);
  assert.throws(() => reviewReport('config', { Results: Results.with(3, { Target: 'production-reference.yaml' }) }), /production-reference/);
  assert.doesNotThrow(() => reviewReport('config', { Results }));
  Results[2].Misconfigurations = [{ Status: 'FAIL', Severity: 'HIGH' }];
  assert.throws(() => reviewReport('config', { Results }), /Review artifacts/);
});

test('required validation covers every scheduled scan and checks immutable images before promotion', async () => {
  const { jobs } = await yaml('workflows/demo-validation.yml');
  const android = await yaml('workflows/android.yml');
  const weekly = await yaml('workflows/security.yml');
  const targets = [];
  for (const job of [...jobs['validation-gate'].needs.map(name => jobs[name]), android.jobs['android-13']]) {
    for (const step of job.steps ?? []) if (step.uses === action) {
      assert.equal(step['continue-on-error'], undefined);
      targets.push(step.with.target);
    }
  }
  assert.deepEqual(targets.sort(), ['android', 'api', 'config', 'npm', 'web']);
  assert(jobs['helm-validation'].steps.some(step => step.run === 'npm run test:helm'));
  assert.deepEqual(weekly.jobs.rescan.strategy.matrix.target.sort(), targets);
  assert(weekly.jobs.rescan.steps.some(step => step.uses === action));
  assert.equal(weekly.on.pull_request, null);
  assert.equal(weekly.on.schedule.length, 1);
  assert.deepEqual(weekly.jobs.codeql.strategy.matrix.language.sort(), ['actions', 'java-kotlin', 'javascript-typescript']);
  assert.deepEqual(weekly.permissions, { contents: 'read' });
  const published = jobs['publish-images'].steps;
  assert.equal(published.find(step => step.id === 'image').with.sbom, true);
  const scan = published.findIndex(step => step.uses === action);
  assert(scan > 0 && scan < published.findIndex(step => step.run?.includes('demo-image-identity.mjs record')));
  assert.match(published[scan].with.image, /@\$\{\{ steps.image.outputs.digest \}\}/);
  const composite = await yaml('actions/security-scan/action.yml');
  assert(composite.runs.steps.some(step => step.run?.includes('npm audit --package-lock-only')));
  assert(composite.runs.steps.some(step => step.uses?.startsWith('actions/upload-artifact@') && step.if === 'always()'));
});

test('dependency updates cover all four ecosystems and audio checks have a system toolchain', async () => {
  const dependabot = await yaml('dependabot.yml');
  assert.deepEqual(Object.fromEntries(dependabot.updates.map(item => [item['package-ecosystem'], item.directory])),
    { npm: '/', docker: '/deploy/docker', gradle: '/android', 'github-actions': '/' });
  for (const file of ['demo-validation', 'database-postgresql', 'android-release']) {
    for (const job of Object.values((await yaml('workflows/' + file + '.yml')).jobs)) {
      const steps = job.steps ?? [];
      const index = steps.findIndex(step => /^(npm test|npm run check:ci|npm run test:integration -w @open-triage\/api)$/.test(step.run));
      if (index >= 0) assert(steps.slice(0, index).some(step => /apt-get install .*\bffmpeg\b/.test(step.run)), file);
    }
  }
});
