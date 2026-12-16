import { issueNamedFixtureEnrollment } from './android/pairing-fixture.mjs';
import { buildHostedUi } from './android/hosted-ui.mjs';
import {scopedAgencyAdbdRoot} from './android/scoped-adbd-root.mjs';
import {adbShellArguments,assertInstrumentationSuite} from './android/instrumentation.mjs';
import {nativeStartupArguments,assertNativeStartupInstrumentation} from './android/native-startup.mjs';
import { runAgencyHandoffJourney } from './android/agency-handoff-journey.mjs';
import {runNativePdfJourney} from './android/pdf-journey.mjs';
import { withWebViewFontProfile } from './android/webview-font-profile.mjs';
import { stopFixtureChild, stopFixtureChildren } from './android/fixture-processes.mjs';
import { preserveAndroidFailure } from './android/diagnostics.mjs';
import { captureAndroidDisplay, restoreAndroidDisplay } from './android/display-state.mjs';
import { execFileSync, fork, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { prepareFixtures, readAndroidFixtures } from './android/fixtures.mjs';
import { fixtureApi as api } from './android/fixture-client.mjs';
import { runOidcJourney } from './android/oidc-journey.mjs';
import { runManagedJourneys } from './android/managed-journey.mjs';
import { seedReportFixture } from './android/report-fixture.mjs';
import { runReassignmentTransition } from './android/reassignment-journey.mjs';
import { runReportRecoveryJourney } from './android/report-journey.mjs';
import { createTlsFixtures } from './android/tls-fixtures.mjs';
import { runTlsJourney } from './android/tls-journey.mjs';
import { androidTestScope } from './android/test-scope.mjs';
import { verifyAudioToolchain } from './audio-toolchain.mjs';

const scope=androidTestScope(process.argv);
if (!process.argv.some(arg => ['--external-apis', '--oidc-only', '--agency-only'].includes(arg))) {
  verifyAudioToolchain();
}
const root = resolve(import.meta.dirname, '..'), directory = await mkdtemp(join(tmpdir(), 'open-triage-android-'));
const docker = process.env.DOCKER_COMMAND || 'docker', container = `open-triage-android-${randomUUID()}`;
const adb = join(process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT ?? '', 'platform-tools/adb');
const serial = process.env.ANDROID_SERIAL || 'emulator-5554', children = [];
const tlsOnly=process.argv.includes('--tls-only');
let ownsContainer = false, fixtures, restoreDisplay;
function run(command, args, env = process.env) {
  const result = spawnSync(command, args, { cwd: root, env, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} failed (${result.status ?? result.signal})`);
}
let restoreAdbd;
try {
if (!scope.focusedPdfClinical && !tlsOnly && !process.argv.includes('--oidc-only') && !process.argv.includes('--external-apis')) restoreAdbd=scopedAgencyAdbdRoot({adb,serial});
await withWebViewFontProfile({adb,serial,root},async fontProfile=>{
try {
  assert.equal(execFileSync(adb, ['-s', serial, 'shell', 'getprop', 'sys.boot_completed'], { encoding: 'utf8' }).trim(), '1', 'Start an Android 13+ emulator and wait for boot before running android:test.');
  restoreDisplay = captureAndroidDisplay({ adb, serial });
  if (!process.argv.includes('--skip-build')) { run('npm', ['run', 'android:build']); run('npm', ['run', 'build', '-w', '@open-triage/api']); }
  if (!process.argv.includes('--external-apis')) await buildHostedUi(root);
  const fixturesArgument = process.argv.indexOf('--fixtures');
  if (fixturesArgument !== -1) fixtures = readAndroidFixtures(await readFile(process.argv[fixturesArgument + 1], 'utf8'));
  else { ownsContainer = true; fixtures = await prepareFixtures(root, directory, run, docker, container); }
  const tlsDirectory=join(directory,'tls-rotation');await mkdir(tlsDirectory,{mode:0o700});
  const tlsMaterial=await createTlsFixtures(tlsDirectory);
  fixtures[1].tlsVariants={baseline:{keyPath:fixtures[1].keyPath,certPath:fixtures[1].certPath},...Object.fromEntries(Object.entries(tlsMaterial).filter(([,value])=>typeof value==='object').map(([name,value])=>[name,{keyPath:value.keyPath,certPath:value.certPath}]))};
  fixtures[1].tlsVariants['replacement-outcome-missing']={keyPath:tlsMaterial.replacement.keyPath,certPath:tlsMaterial.replacement.certPath,outcomeAvailable:false};
  run(adb, ['-s', serial, 'install', '-r', join(root, 'android/app/build/outputs/apk/debug/app-debug.apk')]);
  run(adb, ['-s', serial, 'install', '-r', join(root, 'android/app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk')]);
  run(adb, ['-s', serial, 'shell', 'pm', 'clear', 'org.opentriage.development']);
  if(scope.startupAndComponents){
  const legacyVault = execFileSync(adb, adbShellArguments(['-s', serial, 'shell', 'am', 'instrument', '-w', '-r', '-e', 'class', 'org.opentriage.development.LegacyConnectionVaultTest', '-e','expiredCaBase64',Buffer.from(tlsMaterial.expiredTrustCa).toString('base64'), 'org.opentriage.development.test/androidx.test.runner.AndroidJUnitRunner']), {cwd: root, encoding: 'utf8', timeout: 600000});
  console.log(legacyVault); assertInstrumentationSuite(legacyVault, ['org.opentriage.development.LegacyConnectionVaultTest'], 'Actual Keystore legacy provenance, expired-trust migration and committed-state reuse must pass');
  const startup = execFileSync(adb, adbShellArguments(nativeStartupArguments({serial})), {cwd: root, encoding: 'utf8', timeout: 600000});
  console.log(startup); assertNativeStartupInstrumentation(startup);
  await fontProfile.verifyForPid(/opentriage_startup_pid=(\d+)/.exec(startup)?.[1]);
  await runNativePdfJourney({root,adb,serial,verifyFontPid:pid=>fontProfile.verifyForPid(pid)});
  }
  for (const fixture of fixtures) {
    const file = join(directory, `fixture-${fixture.index}.json`); await writeFile(file, JSON.stringify(fixture));
    if (!process.argv.includes('--external-apis')) {
      const child = fork(fileURLToPath(new URL('./android/fixture-api.mjs', import.meta.url)), [file], { cwd: root, env: {...process.env,NODE_EXTRA_CA_CERTS:fixture.caPath}, stdio: ['ignore', 'inherit', 'inherit', 'ipc'] }); children.push(child);
      await new Promise((ready, reject) => { const timer = setTimeout(() => reject(new Error('Synthetic API startup timed out')), 45000); child.once('message', () => { clearTimeout(timer); ready(); }); child.once('exit', code => { clearTimeout(timer); reject(new Error(`Synthetic API exited (${code})`)); }); });
    }
  }
  if (scope.pairing && !tlsOnly && !process.argv.includes('--report-only') && !process.argv.includes('--oidc-only') && !process.argv.includes('--agency-only')) for (const fixture of fixtures) for (const entry of ['import', 'scan']) {
    const ca = await readFile(fixture.caPath);
    const login = await api(fixture, ca, 'sessions', 'POST', { username: fixture.administrator.username, password: fixture.administratorPassword });
    assert.equal(login.status, 201, 'Synthetic administrator login');
    const cookie = login.headers['set-cookie'].map(value => value.split(';')[0]).join('; ');
    const beforeInventory = await api(fixture, ca, `admin/units/${fixture.unitId}/installations`, 'GET', undefined, { Cookie: cookie, 'x-organization-id': fixture.organizationId });
    assert.equal(beforeInventory.status, 200);
    const issued = await issueNamedFixtureEnrollment(api, fixture, ca, { Cookie: cookie, 'x-csrf-token': login.body.csrfToken, 'x-organization-id': fixture.organizationId }, 'Synthetic emulator ambulance');
    assert.equal(issued.status, 201, 'Synthetic pairing issuance');
    const artifact = { version: 1, ...issued.body, caPem: ca.toString('utf8') };
    run(adb, ['-s', serial, 'shell', 'pm', 'clear', 'org.opentriage.development']);
    if (entry === 'scan') run(adb, ['-s', serial, 'shell', 'pm', 'revoke', 'org.opentriage.development', 'android.permission.CAMERA']);
    const journey = entry === 'scan' ? 'ScanPairingJourneyTest' : 'PairingJourneyTest';
    const result = execFileSync(adb, adbShellArguments(['-s', serial, 'shell', 'am', 'instrument', '-w', '-r', '-e', 'class', `org.opentriage.development.${journey}`, '-e', 'artifactBase64', Buffer.from(JSON.stringify(artifact)).toString('base64'), '-e', 'wrongOrigin', fixtures.find(other => other.index !== fixture.index).origin, '-e', 'username', fixture.clinician.username, '-e', 'password', fixture.clinicianPassword, 'org.opentriage.development.test/androidx.test.runner.AndroidJUnitRunner']), { cwd: root, encoding: 'utf8', timeout: 600000 });
    console.log(result); assertInstrumentationSuite(result, [`org.opentriage.development.${journey}`], `Fixture ${fixture.index}: Android journey must pass`);
    const inventory = await api(fixture, ca, `admin/units/${fixture.unitId}/installations`, 'GET', undefined, { Cookie: cookie, 'x-organization-id': fixture.organizationId });
    assert.equal(inventory.status, 200); assert(inventory.body.items.some(item => item.name === 'Synthetic emulator ambulance'));
    assert.equal(inventory.body.items.length, beforeInventory.body.items.length + 1, 'A confirmed import/scan attempt creates exactly one installation');
    const replay = await api(fixture, ca, 'installations/preview', 'POST', { token: issued.body.token }, { 'x-installation-enrollment': '1' });
    assert.equal(replay.status, 401, 'Confirmed enrollment authorization must reject replay');
    console.log(`PASS fixture ${fixture.index} ${entry}: same APK, private CA, pairing/confirm/login/assigned calls/logout/retained pairing/inventory/replay rejection`);
  }
  if (process.argv.includes('--oidc-only')) await seedReportFixture(root, fixtures[0], run);
  else if (!tlsOnly && !process.argv.includes('--agency-only')) {
    await runReportRecoveryJourney({ root, fixture: fixtures[0], adb, serial, run, api, audio: true, signReview: true, hooks: { beforeReconnect: runReassignmentTransition } });
    if(scope.managed) await runManagedJourneys({root, fixtures, run, api, adb, serial});
  }
  if(scope.tls){
  if (!process.argv.includes('--oidc-only') && !process.argv.includes('--agency-only')) await runTlsJourney({root,fixture:fixtures[1],material:tlsMaterial,child:children[1],run,api,adb,serial});
  }
  if (scope.agencyAndOidc && !tlsOnly) {
  if (!process.argv.includes('--external-apis')) {
    await stopFixtureChild(children[1]);
    if (!process.argv.includes('--oidc-only')) await runAgencyHandoffJourney({root,directory,fixture:fixtures[0],adb,serial,run,api});
    if (!process.argv.includes('--agency-only')) await runOidcJourney({root, fixture:fixtures[0], adb, serial, run, api});
  } else if (!process.argv.includes('--skip-oidc')) throw new Error('OIDC acceptance requires harness-owned TLS APIs; use --skip-oidc only for focused non-OIDC diagnosis');
  }
} catch (error) {
  if (error?.androidFailureCaptured) throw error;
  await preserveAndroidFailure(error, {root,adb,serial,secrets:(fixtures??[]).flatMap(fixture=>[fixture.administratorPassword,fixture.clinicianPassword])});
} finally {
  restoreAndroidDisplay(restoreDisplay);
  await stopFixtureChildren(children);
  if (ownsContainer) spawnSync(docker, ['rm', '--force', container], { stdio: 'inherit' });
}
});
} finally {
 try {restoreAdbd?.();} finally {await rm(directory,{recursive:true,force:true});}
}
