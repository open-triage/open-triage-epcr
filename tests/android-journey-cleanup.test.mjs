import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanupAndroidJourney, reportAndroidJourneyFailure } from '../scripts/android/journey-cleanup.mjs';

test('a failed live checkpoint exposes its bounded assertion in CI after redacting fixture credentials', async () => {
  const phase = 'report-prepare', output = [], error = new Error('Checkpoint failed');
  error.diagnostics = {phase, reportPath: 'android/app/build/reports/android-live-instrumentation/report-prepare-fixture.json'};
  await reportAndroidJourneyFailure(error, {root: '/fixture', secrets: ['PRIVATE_PASSWORD'], log: value => output.push(value),
    readReport: async path => {
      assert.equal(path, '/fixture/' + error.diagnostics.reportPath);
      return JSON.stringify({phase, output: 'x'.repeat(20000) + '\nAssertionError: expected login; PRIVATE_PASSWORD'});
    }});
  assert.equal(output.length, 1);
  assert.match(output[0], /AssertionError: expected login/);
  assert.doesNotMatch(output[0], /PRIVATE_PASSWORD/);
  assert(output[0].length < 17000);
  assert.equal(error.message, 'Checkpoint failed');
});

test('missing or unsafe diagnostics never replace the original upgrade failure or read other files', async () => {
  let reads = 0;
  const options = {root: '/fixture', log: () => {}, readReport: async () => { reads++; throw Error('Unavailable'); }};
  await reportAndroidJourneyFailure(new Error('Original'), options);
  for (const reportPath of ['/private/credentials.json', 'android/app/build/reports/android-live-instrumentation/../private.json']) {
    await reportAndroidJourneyFailure({diagnostics: {phase: 'report-prepare', reportPath}}, options);
  }
  assert.equal(reads, 0);
  const original = new Error('Original');
  original.diagnostics = {phase: 'report-prepare', reportPath: 'android/app/build/reports/android-live-instrumentation/fixture.json'};
  await assert.doesNotReject(reportAndroidJourneyFailure(original, options));
  assert.equal(reads, 1);
  assert.equal(original.message, 'Original');
});

test('device cleanup failures still close the database and preserve the original journey error', async () => {
  const calls = [], original = new Error('emulator exited');
  const journey = async () => {
    try { throw original; }
    finally {
      await cleanupAndroidJourney([
        () => { calls.push('wifi'); throw new Error('device offline'); },
        async () => { calls.push('data'); throw new Error('device offline'); },
        async () => { calls.push('database closed'); },
      ], original);
    }
  };
  await assert.rejects(journey, error => error === original);
  assert.deepEqual(calls, ['wifi', 'data', 'database closed']);
});

test('cleanup failures fail a successful journey after all resources are released', async () => {
  let closed = false;
  const failure = new Error('radio restore failed');
  await assert.rejects(cleanupAndroidJourney([
    () => { throw failure; },
    async () => { closed = true; },
  ]), error => error instanceof AggregateError && error.errors[0] === failure);
  assert.equal(closed, true);
});

test('successful cleanup completes without an original failure', async () => {
  await cleanupAndroidJourney([() => {}, async () => {}]);
});
