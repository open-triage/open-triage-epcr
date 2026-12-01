import assert from 'node:assert/strict';
import test from 'node:test';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp, writeFile, rm, readdir, readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn,spawnSync} from 'node:child_process';
import {runInstrumentation,adbShellArguments,instrumentationSuiteTests,assertInstrumentationSuite} from '../scripts/android/instrumentation.mjs';

test('whole-class instrumentation follows added JUnit cases and rejects partial, failed or crashed results', () => {
  const classes = ['fixture.ExampleTest'];
  const source = count => `class ExampleTest { /* @Test public void comment() {} */ String text="@Test public void literal() {}"; ${Array.from({ length: count }, (_, index) => `@Test public void case${index}() {}`).join('\n')} }`;
  for (const count of [1, 2, 3, 5]) {
    const readSource = () => source(count);
    assert.equal(instrumentationSuiteTests(classes, readSource).length, count);
    const passed = `OK (${count} ${count === 1 ? 'test' : 'tests'})\nINSTRUMENTATION_CODE: -1\n`;
    assert.doesNotThrow(() => assertInstrumentationSuite(passed, classes, undefined, readSource));
    for (const invalid of [passed.replace(`(${count} `, `(${count + 1} `), passed.replace('CODE: -1', 'CODE: 0'),
      `${passed}shortMsg=Process crashed.\n`, `${passed}FAILURES!!!\n`, `${passed}INSTRUMENTATION_STATUS_CODE: -3\n`]) {
      assert.throws(() => assertInstrumentationSuite(invalid, classes, undefined, readSource));
    }
    if (count > 1) assert.throws(() => assertInstrumentationSuite(`OK (${count - 1} tests)\nINSTRUMENTATION_CODE: -1\n`, classes, undefined, readSource));
  }
});

test('the legacy vault suite accepts all three real cases and rejects the former two-case result', () => {
  const classes = ['org.opentriage.development.LegacyConnectionVaultTest'];
  const methods = instrumentationSuiteTests(classes);
  assert(methods.some(name => name.endsWith('#unchangedRequestsReuseCommittedStateAndPublicUiTrust')));
  assert.doesNotThrow(() => assertInstrumentationSuite(`OK (${methods.length} tests)\nINSTRUMENTATION_CODE: -1\n`, classes));
  assert.throws(() => assertInstrumentationSuite('OK (2 tests)\nINSTRUMENTATION_CODE: -1\n', classes));
});

test('JUnit cases are inherited through local and imported parents without counting an annotated override twice', () => {
  const sources = {
    'fixture.BaseTest': 'class BaseTest { @Test public void inherited() {} @Test public void overridden() {} }',
    'fixture.MiddleTest': 'class MiddleTest extends BaseTest { @Override @Test public void overridden() {} @Test public void middle() {} }',
    'other.ChildTest': 'import fixture.MiddleTest; class ChildTest extends MiddleTest { @Test public void child() {} }',
    'other.QualifiedTest': 'class QualifiedTest extends other.ChildTest {}',
  };
  assert.deepEqual(instrumentationSuiteTests(['other.QualifiedTest'], name => sources[name]),
    ['inherited', 'overridden', 'middle', 'child'].map(name => `other.QualifiedTest#${name}`));
  assert.throws(() => instrumentationSuiteTests(['fixture.BaseTest'], () => 'class BaseTest extends BaseTest {}'), /Cyclic/);
});

test('the real QR pairing class inherits and runs the import pairing test', () => {
  const parent = instrumentationSuiteTests(['org.opentriage.development.PairingJourneyTest']);
  const child = instrumentationSuiteTests(['org.opentriage.development.ScanPairingJourneyTest']);
  assert.deepEqual(child, parent.map(name => name.replace('PairingJourneyTest#', 'ScanPairingJourneyTest#')));
  assertInstrumentationSuite(`OK (${child.length} test)\nINSTRUMENTATION_CODE: -1\n`, ['org.opentriage.development.ScanPairingJourneyTest']);
});

test('every instrumentation class referenced by a journey has a resolvable suite before emulator setup', async () => {
  const root = new URL('../scripts/', import.meta.url), classes = new Set();
  for (const file of (await readdir(root, { recursive: true })).filter(name => name.endsWith('.mjs'))) {
    const source = await readFile(new URL(file, root), 'utf8');
    for (const match of source.matchAll(/\b(org\.opentriage\.development\.[A-Z]\w*Test)\b/g)) classes.add(match[1]);
    for (const match of source.matchAll(/['"]([A-Z]\w*JourneyTest)['"]/g)) classes.add(`org.opentriage.development.${match[1]}`);
  }
  assert(classes.has('org.opentriage.development.ScanPairingJourneyTest'));
  for (const name of classes) assert(instrumentationSuiteTests([name]).length > 0, name);
});

test('an instrumented child can authenticate against a fixture hosted by its parent process',async()=>{
  let served=false;
  const fixture=createServer((_request,response)=>{served=true;response.end('fixture-ready');});
  fixture.listen(0,'127.0.0.1');await once(fixture,'listening');
  try{
    const output=await runInstrumentation(process.execPath,['--input-type=module','-e',
      "const response=await fetch(process.argv[1]);if(await response.text()!=='fixture-ready')process.exit(2);console.log('OK (1 test)')",
      `http://127.0.0.1:${fixture.address().port}`],{timeout:3000});
    assert(served,'The parent fixture event loop must remain live until instrumentation finishes');
    assert.match(output,/OK \(1 test\)/);
  }finally{fixture.closeAllConnections();await new Promise(resolve=>fixture.close(resolve));}
});

test('remote Android shell preserves whitespace, quotes and metacharacters as literal instrumentation arguments',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'android-shell-'));
  try {
    const fake=join(directory,'adb.mjs');
    await writeFile(fake,"import {spawn} from 'node:child_process';const args=process.argv.slice(2);const child=spawn('/bin/sh',['-c',args.slice(args.indexOf('shell')+1).join(' ')],{stdio:'inherit'});child.on('exit',code=>process.exitCode=code??1);");
    const values=['Reopen report',"O'Brien",'Åsa 😀','line\nbreak','$(printf injected)','semi;colon','"quoted"','back\\slash',''];
    const output=await runInstrumentation(process.execPath,[fake,'-s','fixture','shell',process.execPath,'-e','process.stdout.write(JSON.stringify(process.argv.slice(1)))','--',...values]);
    assert.deepEqual(JSON.parse(output),values);
  } finally {await rm(directory,{recursive:true,force:true});}
});

test('live preparation and synchronous recovery preserve empty middle options and all literal shell values',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'android-shell-driver-'));
  try{
    const fake=join(directory,'adb.mjs');
    await writeFile(fake,"import {spawn} from 'node:child_process';const args=process.argv.slice(2);const child=spawn('/bin/sh',['-c',args.slice(args.indexOf('shell')+1).join(' ')],{stdio:'inherit'});child.on('exit',code=>process.exitCode=code??1);");
    const values=['-e','upgradeReceipt','','-e','artifactBase64','opaque','space value',"O'Brien",'pipe|literal','$(printf injected)','`printf injected`','Åsa 😀','runner'];
    const args=adbShellArguments([fake,'-s','fixture','shell',process.execPath,'-e','process.stdout.write(JSON.stringify(process.argv.slice(1)))','--',...values]);
    const sync=spawnSync(process.execPath,args,{encoding:'utf8'});assert.equal(sync.error,undefined);assert.equal(sync.status,0,sync.stderr);assert.deepEqual(JSON.parse(sync.stdout),values);
    const child=spawn(process.execPath,args,{stdio:['ignore','pipe','pipe']});let stdout='',stderr='';
    child.stdout.on('data',chunk=>stdout+=chunk);child.stderr.on('data',chunk=>stderr+=chunk);
    const [code]=await once(child,'close');assert.equal(code,0,stderr);assert.deepEqual(JSON.parse(stdout),values);
  }finally{await rm(directory,{recursive:true,force:true});}
});
