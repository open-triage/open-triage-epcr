import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { prepareFixtures } from './fixtures.mjs';
import { seedReportFixture } from './report-fixture.mjs';

// Run after the API build, without an emulator or the fixture API child processes.
test('Android report setup authenticates both agencies independently of the host web origin', async t => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const directory = await mkdtemp(join(tmpdir(), 'android-report-fixtures-'));
  const docker = process.env.DOCKER_COMMAND || 'docker';
  const container = `android-report-fixtures-${randomUUID()}`;
  const run = (command, args, env = process.env) => execFileSync(command, args, { cwd: root, env, stdio: 'pipe' });
  t.after(() => rm(directory, { recursive: true, force: true }));
  t.after(() => run(docker, ['rm', '--force', container]));
  const fixtures = await prepareFixtures(root, directory, run, docker, container);
  assert.equal(fixtures.length, 2);
  await t.test('rejects a different administrator before preparing the report', async () => {
    const [first, second] = fixtures;
    await assert.rejects(seedReportFixture(root, { ...first, administrator: second.administrator }, run),
      /Unexpected Android fixture administrator/);
  });
  for (const fixture of fixtures) {
    await t.test(fixture.origin, async () => {
      const report = await seedReportFixture(root, fixture, run);
      assert.equal(report.callNumber, `ANDROID-OFFLINE-${fixture.index}`);
      assert.ok(report.validationVersionId);
    });
  }
});
