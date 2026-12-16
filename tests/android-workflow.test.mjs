import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import test from 'node:test';
import yaml from 'js-yaml';

const workflows = new URL('../.github/workflows/', import.meta.url);
test('Android verifies the Gradle distribution and ships the matching official wrapper', async () => {
  const wrapper = new URL('../android/gradle/wrapper/', import.meta.url);
  const properties = await readFile(new URL('gradle-wrapper.properties', wrapper), 'utf8');
  const jar = await readFile(new URL('gradle-wrapper.jar', wrapper));
  // Verify both artifacts against https://gradle.org/release-checksums/ on upgrades.
  // Gradle validates the distribution at download time, but runs the wrapper JAR first.
  const entries = properties.trim().split(/\r?\n/);
  assert.deepEqual(entries.filter(line => /^\s*distributionUrl\b/.test(line)),
    ['distributionUrl=https\\://services.gradle.org/distributions/gradle-9.9.4-all.zip']);
  assert.deepEqual(entries.filter(line => /^\s*distributionSha256Sum\b/.test(line)),
    ['distributionSha256Sum=69da9326e9172e435e986b750a438985ebd0b5ba2b908150f4e04b3be18f15d1']);
  assert.equal(createHash('sha256').update(jar).digest('hex'),
    '621008afc4f5d59357fcf06ffa644dd5aade5e091bdc363742710445f73cdaf8');
});

test('the app and generated Capacitor builds use the same Gradle 9 compatible Android plugin', async () => {
  const plugin = /classpath 'com\.android\.tools\.build:gradle:([\d.]+)'/;
  const version = async file => plugin.exec(await readFile(new URL('../android/' + file, import.meta.url), 'utf8'))?.[1];
  const app = await version('build.gradle');
  // Gradle 9.6 removed the InternalProblems API used by Android Gradle Plugin 8.
  assert.ok(Number.parseInt(app, 10) >= 9, 'Update the Android plugin with the Gradle wrapper');
  assert.equal(await version('settings.gradle'), app, 'Keep the Capacitor buildscript constraint in sync');
});

test('every Android SDK setup pins the action and declares current packages', async () => {
  let setups = 0;
  for (const file of await readdir(workflows)) {
    if (!/\.ya?ml$/.test(file)) continue;
    const workflow = yaml.load(await readFile(new URL(file, workflows), 'utf8'));
    for (const job of Object.values(workflow.jobs ?? {})) for (const step of job.steps ?? []) {
      if (!step.uses?.startsWith('android-actions/setup-android@')) continue;
      setups++;
      assert.match(step.uses, /^android-actions\/setup-android@[0-9a-f]{40}$/, `${file}: pin the Android SDK action by commit`);
      assert.equal(typeof step.with?.packages, 'string', `${file}: explicitly configure Android SDK packages`);
      const packages = step.with.packages.trim().split(/\s+/);
      assert(packages.includes('platform-tools'), `${file}: platform-tools required for actual device checks`);
      assert(!packages.includes('tools'), `${file}: retired SDK tools package is unavailable`);
      assert(packages.every(name => /^(platform-tools|platforms;android-\d+|build-tools;\d+\.\d+\.\d+|emulator|system-images;android-\d+;[^;\s]+;[^;\s]+)$/.test(name)), `${file}: unsupported/implicit SDK package`);
    }
  }
  assert(setups > 0);
});
test('Android PR validation uses the same compile SDK, native build and minimum-runtime journey as local checks', async () => {
  const workflow = yaml.load(await readFile(new URL('android.yml', workflows), 'utf8'));
  const variables = await readFile(new URL('../android/variables.gradle', import.meta.url), 'utf8');
  const compile = /compileSdkVersion = (\d+)/.exec(variables)[1], minimum = /minSdkVersion = (\d+)/.exec(variables)[1];
  const steps = workflow.jobs['android-13'].steps;
  const setup = steps.find(step => step.uses?.startsWith('android-actions/setup-android@'));
  assert(setup.with.packages.split(/\s+/).includes(`platforms;android-${compile}`));
  assert(steps.some(step => step.run === 'npm run android:build'));
  assert(steps.findIndex(step => step.run === 'node --test tests/android-*.test.mjs') < steps.findIndex(step => step.run === 'npm run android:build'));
  assert(steps.some(step => step.run === 'node --test tests/android-*.test.mjs'));
  const emulator = steps.find(step => step.uses?.startsWith('reactivecircus/android-emulator-runner@'));
  const apiBuild = steps.findIndex(step => step.run === 'npm run build -w @open-triage/api');
  const codecs = steps.findIndex(step => step.run === 'node --test apps/api/tests/report-audio-codecs.test.mjs');
  assert(apiBuild >= 0 && apiBuild < codecs && codecs < steps.indexOf(emulator),
    'Exercise real recording conversion with the built API before starting the emulator');
  assert.equal(String(emulator.with['api-level']), minimum);
  assert.equal(emulator.with.script, 'npm run android:test -- --skip-build');
  assert.equal(workflow.on.pull_request, null, 'Validate PRs against every target branch');
  assert.deepEqual(workflow.on.push.branches, ['**'], 'Validate pushes to nested and future branches');
});

test('Android declares network observation so WebView emits real online/offline transitions', async () => {
  const manifest = await readFile(new URL('../android/app/src/main/AndroidManifest.xml', import.meta.url), 'utf8');
  assert.match(manifest, /<uses-permission\s+android:name="android\.permission\.ACCESS_NETWORK_STATE"\s*\/>/);
});

test('Android browser regressions are included in the full deployment preflight', async () => {
  const directory = new URL('../apps/web/e2e/', import.meta.url);
  const deployment = await readFile(new URL('../apps/web/playwright.deployment.config.ts', import.meta.url), 'utf8');
  const androidSuites = (await readdir(directory)).filter(name => /^android-.*\.spec\.ts$/.test(name));
  assert(androidSuites.length > 0);
  for (const file of androidSuites) assert(deployment.includes(JSON.stringify(file)), `${file}: include Android browser regression in npm run check:ci`);
});

test('the default native acceptance runs external-browser OIDC after private-CA pairing and protected-work recovery', async () => {
  const journey = await readFile(new URL('../scripts/android-emulator-test.mjs', import.meta.url), 'utf8');
  assert.match(journey, /import \{ runOidcJourney \} from '\.\/android\/oidc-journey\.mjs'/);
  assert(journey.indexOf('await runOidcJourney(') > journey.indexOf('await runReportRecoveryJourney('));
  const oidc = await readFile(new URL('../scripts/android/oidc-journey.mjs', import.meta.url), 'utf8');
  assert.match(oidc, /certificate\(false\)/);
  assert.match(oidc, /certificate\(true\)/);
  assert.match(oidc, /force-stop/);
  assert.match(oidc, /instrument\('resume'/);
});

test('Android acceptance loads its harness before any API compilation is available', async () => {
  const {build} = await import('esbuild');
  const {resolve} = await import('node:path');
  await build({entryPoints: [new URL('../scripts/android-emulator-test.mjs', import.meta.url).pathname],
    bundle: true, write: false, platform: 'node', format: 'esm', packages: 'external',
    plugins: [{name: 'cold-android-harness', setup(builder) {
      builder.onResolve({filter: /.*/}, args => {
        // Deferred fixture modules run after the harness's ordinary API build.
        if (args.kind === 'dynamic-import') return {path: args.path, external: true};
        if (resolve(args.resolveDir, args.path).includes('/apps/api/dist/'))
          throw new Error('Android harness eagerly requires an API compilation before it can build that API');
      });
    }}], logLevel: 'silent'});
});

test('production staging is serialized, gated by exact preflight and a protected signer without owner credentials', async () => {
  const workflow = yaml.load(await readFile(new URL('android-release.yml', workflows), 'utf8'));
  const stage = yaml.load(await readFile(new URL('android-release-recovery.yml', workflows), 'utf8'));
  assert.deepEqual(workflow.on.push.tags, ['android-v*', '!android-v*-recovery']);
  assert.equal(workflow.concurrency['cancel-in-progress'], false);
  assert.deepEqual(workflow.jobs.release.needs, ['preflight','acceptance']);
  assert.equal(workflow.jobs.acceptance.uses, './.github/workflows/android.yml');
  assert.equal(workflow.jobs.release.uses, './.github/workflows/android-release-recovery.yml');
  assert.equal(workflow.jobs.release.with.tag, '${{ github.ref_name }}');
  assert.equal(workflow.jobs.release.with.preflight_run, "${{ format('{0}', github.run_id) }}");
  assert.equal(workflow.permissions.contents, 'read');
  assert.equal(stage.jobs.stage.environment, 'android-release');
  assert(workflow.jobs.preflight.steps.some(step => step.run === 'npm run check:ci'));
  const emulator = stage.jobs.stage.steps.find(step => step.uses?.startsWith('reactivecircus/android-emulator-runner@'));
  assert.equal(emulator.with.script, 'node "$RUNNER_TEMP/recover-candidate.mjs"');
  assert.equal(String(emulator.with['api-level']), '33');
  const upload = stage.jobs.stage.steps.find(step => step.uses?.startsWith('actions/upload-artifact@'));
  assert(upload.with.path.split('\n').filter(Boolean).every(path => path.startsWith('${{ runner.temp }}/candidate/')));
  assert(!/androidTest|build\/outputs/.test(upload.with.path));
  const publication = await readFile(new URL('../scripts/android-release-publish.mjs', import.meta.url), 'utf8');
  assert(!publication.includes('androidTest.apk'));
  assert.match(publication, /published\.immutable, true/);
});



test('Android audio declares optional microphone access and keeps real saved/unfinished media acceptance in the default journey', async () => {
  const manifest = await readFile(new URL('../android/app/src/main/AndroidManifest.xml', import.meta.url), 'utf8');
  assert.match(manifest, /<uses-permission\s+android:name="android\.permission\.RECORD_AUDIO"\s*\/>/);
  assert.match(manifest, /<uses-feature\s+android:name="android\.hardware\.microphone"\s+android:required="false"\s*\/>/);
  const runner = await readFile(new URL('../scripts/android-emulator-test.mjs', import.meta.url), 'utf8');
  assert.match(runner, /fixture: fixtures\[0\][^\n]*audio: true/);
  assert.match(runner, /runTlsJourney\(\{root,fixture:fixtures\[1\]/);
  const tls = await readFile(new URL('../scripts/android/tls-journey.mjs', import.meta.url), 'utf8');
  assert.match(tls, /runReportRecoveryJourney\(\{root,fixture[^\n]*audio:true,unsavedAudio:true/);
});

test('Android declares every permission requested by the installed WebView media bridge', async () => {
  const bridge = await readFile(new URL('../node_modules/@capacitor/android/capacitor/src/main/java/com/getcapacitor/BridgeWebChromeClient.java', import.meta.url), 'utf8');
  const manifest = await readFile(new URL('../android/app/src/main/AndroidManifest.xml', import.meta.url), 'utf8');
  const permissions = [...bridge.matchAll(/permissionList\.add\(Manifest\.permission\.(\w+)\)/g)].map(match => match[1]);
  assert(permissions.length > 0, 'Inspect the installed SDK media permission contract');
  for (const permission of permissions) assert(manifest.includes(`android:name="android.permission.${permission}"`), `WebView media requires manifest permission ${permission}`);
});

function assertCompletePreflightBrowser(workflow, label) {
  let checks = 0;
  for (const [name, job] of Object.entries(workflow.jobs ?? {})) {
    const steps = job.steps ?? [];
    for (const [index, step] of steps.entries()) {
      if (typeof step.run !== 'string' || !/(?:^|[;&|\n])\s*npm\s+run\s+check:ci\b/m.test(step.run)) continue;
      checks++;
      const controlled = steps.slice(0, index).some(prerequisite => typeof prerequisite.run === 'string' &&
        /\bnpx\s+playwright\s+install\b/.test(prerequisite.run) && /\bchromium\b/.test(prerequisite.run) &&
        (prerequisite.if === undefined || prerequisite.if === step.if));
      assert(controlled, `${label}/${name}: install controlled Chromium before check:ci`);
    }
  }
  return checks;
}

test('every complete-preflight job installs its controlled browser first, while unit-only jobs need none', async () => {
  let checked = 0;
  for (const file of await readdir(workflows)) {
    if (!/\.ya?ml$/.test(file)) continue;
    const workflow = yaml.load(await readFile(new URL(file, workflows), 'utf8'));
    const count = assertCompletePreflightBrowser(workflow, file);
    checked += count;
    if (count) {
      // The actual former release preflight must fail without its prerequisite.
      const missing = structuredClone(workflow);
      for (const job of Object.values(missing.jobs ?? {})) if (job.steps) job.steps = job.steps.filter(step => !/playwright\s+install/.test(step.run ?? ''));
      assert.throws(() => assertCompletePreflightBrowser(missing, file), /install controlled Chromium/);
    }
  }
  assert(checked > 0);
  assert.equal(assertCompletePreflightBrowser({jobs:{receipt:{steps:[{run:"const evidence = {command:'npm run check:ci'};"}]}}}, 'receipt-only'),0);
  const install = { run: 'npx playwright install --with-deps chromium' }, complete = { run: 'npm run check:ci' };
  assertCompletePreflightBrowser({ jobs: { complete: { steps: [{ run: 'npm ci' }, install, complete] }, units: { steps: [{ run: 'npm test' }] } } }, 'supported');
  for (const steps of [[complete, install], [{ ...install, if: 'false' }, complete], [{ run: 'npx playwright install firefox' }, complete]]) {
    assert.throws(() => assertCompletePreflightBrowser({ jobs: { complete: { steps } } }, 'invalid'), /install controlled Chromium/);
  }
});
