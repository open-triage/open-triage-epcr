import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const execute=promisify(execFile);

/** Derive whole-class acceptance from its actual JUnit methods, not a copied count. */
export function instrumentationSuiteTests(classes, readSource = name => readFileSync(new URL(`../../android/app/src/androidTest/java/${name.replaceAll('.', '/')}.java`, import.meta.url), 'utf8')) {
  assert(Array.isArray(classes) && classes.length && new Set(classes).size === classes.length, 'Select distinct instrumentation classes');
  const methodsFor = (name, ancestors = new Set()) => {
    assert.match(name, /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$/, 'Select a whole instrumentation class');
    assert(!ancestors.has(name), `Cyclic instrumentation inheritance: ${name}`);
    const hierarchy = new Set([...ancestors, name]);
    const source = readSource(name).replace(/"""[\s\S]*?"""|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g, ' ');
    const simpleName = name.slice(name.lastIndexOf('.') + 1);
    const parent = new RegExp(`\\bclass\\s+${simpleName}\\s+extends\\s+([\\w.$]+)`).exec(source)?.[1];
    let methods = new Set();
    if (parent && !['Object', 'java.lang.Object'].includes(parent)) {
      const imported = new RegExp(`\\bimport\\s+([\\w.$]+\\.${parent})\\s*;`).exec(source)?.[1];
      const qualified = parent.includes('.') ? parent : imported ?? name.slice(0, name.lastIndexOf('.') + 1) + parent;
      methods = methodsFor(qualified, hierarchy);
    }
    for (const match of source.matchAll(/@(?:org\.junit\.)?Test(?:\s*\([^)]*\))?\s+public\s+void\s+([A-Za-z_$][\w$]*)\s*\(/g)) methods.add(match[1]);
    return methods;
  };
  return classes.flatMap(name => {
    const methods = [...methodsFor(name)].map(method => `${name}#${method}`);
    assert(methods.length, `No JUnit methods found in ${name}`);
    return methods;
  });
}

export function assertInstrumentationSuite(output, classes, message = 'All selected instrumentation cases must pass', readSource) {
  const tests = instrumentationSuiteTests(classes, readSource);
  assert.doesNotMatch(output, /FAILURES!!!|INSTRUMENTATION_FAILED|shortMsg=|Process crashed\.|INSTRUMENTATION_STATUS_CODE:\s*-\d+/, message);
  assert.match(output, new RegExp(`(?:^|\\n)OK \\(${tests.length} tests?\\)(?:\\r?\\n|$)`), `${message}: expected ${tests.length} declared JUnit cases`);
  assert.match(output, /INSTRUMENTATION_CODE: -1(?:\r?\n|$)/, message);
}

// adb joins arguments after "shell" before the device's shell parses them.
// Host execFile separation alone cannot preserve spaces or prevent expansion.
export function adbShellArguments(args) {
  const index=args.indexOf('shell');
  if(index<0)return args;
  const quote=value=>"'"+String(value).replaceAll("'","'\"'\"'")+"'";
  return [...args.slice(0,index+1),args.slice(index+1).map(quote).join(' ')];
}

/** Inline TLS providers must keep serving while the Android child drives them. */
export async function runInstrumentation(command,args,options={}) {
  const {stdout}=await execute(command,adbShellArguments(args),{encoding:'utf8',timeout:240000,maxBuffer:4*1024*1024,...options});
  return stdout;
}
