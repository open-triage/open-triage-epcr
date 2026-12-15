import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const scanner = 'aquasec/trivy:0.77.0@sha256:6c905f47039ccead7e05e9c452b9a880e02d5a410d7eb6b70fa71fd9f7f54a36';
const docker = process.env.DOCKER_COMMAND || 'docker';
const run = (command, args) => execFileSync(command, args, { cwd: root, stdio: 'inherit' });
const read = file => JSON.parse(readFileSync(file, 'utf8'));
const chartExamples = ['installation.example', 'production-reference'];

// Keep every advisory in the reports. Fail on actionable high/critical findings
// and on incomplete scans, including an unrecognized image or Android inventory.
export function reviewReport(target, report) {
  const results = report.Results ?? [];
  const packages = results.flatMap(result => result.Packages ?? []);
  if (target === 'config') {
    const files = ['api/Dockerfile', 'web/Dockerfile', 'installation-setup.pod.yaml', ...chartExamples.map(name => name + '.yaml')];
    for (const path of files) {
      const summary = results.find(result => result.Target === path)?.MisconfSummary;
      if (!summary?.Successes && !summary?.Failures) throw new Error(`No checks ran for ${path}`);
    }
  } else {
    const required = { api: ['ffmpeg', 'typeorm'], web: ['nginx'], android: ['com.google.zxing:core', 'com.android.tools.build:gradle'] };
    for (const name of required[target]) {
      if (!packages.some(pkg => pkg.Name === name)) throw new Error(`${name} missing from ${target} scan`);
    }
    if (target !== 'android' && (!report.Metadata?.OS?.Family || report.Metadata.OS.EOSL)) {
      throw new Error(`Unknown or unsupported operating system in ${target} scan`);
    }
  }
  const findings = results.flatMap(result => [
    ...(result.Vulnerabilities ?? []),
    ...(result.Misconfigurations ?? []).filter(item => item.Status === 'FAIL'),
  ]);
  const serious = findings.filter(item => ['HIGH', 'CRITICAL'].includes(item.Severity));
  const blocking = serious.filter(item => item.FixedVersion || item.Status === 'FAIL');
  console.log(`${target} scanned ${packages.length} packages, ${findings.length} findings, ${serious.length} high/critical, ${blocking.length} blocking`);
  for (const item of blocking) {
    console.error(item.VulnerabilityID ?? item.ID, item.PkgName ?? item.Title, item.InstalledVersion ?? '', item.FixedVersion ?? '');
  }
  if (blocking.length) throw new Error(`Review artifacts/security/${target}/trivy.json`);
}

function scan(target, image) {
  if (!['api', 'web', 'android', 'config'].includes(target)) throw new Error('Choose api, web, android or config');
  const cache = resolve(root, '.local/trivy-cache');
  const reports = resolve(root, 'artifacts/security', target);
  mkdirSync(cache, { recursive: true });
  mkdirSync(reports, { recursive: true });
  const input = mkdtempSync(resolve(root, '.local/scan-'));
  // Only expose the exported image, inventory or sample configuration to Trivy.
  // The scanner never needs the Docker socket or the developer's checkout.
  const trivy = (...args) => run(docker, ['run', '--rm', '--user', `${process.getuid()}:${process.getgid()}`,
    '-v', `${cache}:/cache`, '-v', `${input}:/input:ro`, '-v', `${reports}:/reports`,
    scanner, '--cache-dir', '/cache', ...args]);
  const json = ['--format', 'json', '--output', '/reports/trivy.json', '--timeout', '10m'];
  const vulnerabilities = ['--scanners', 'vuln', '--list-all-pkgs', '--no-progress', ...json];
  try {
    if (target === 'config') {
      for (const component of ['api', 'web']) {
        mkdirSync(join(input, component));
        copyFileSync(join(root, 'deploy/docker', `${component}.Dockerfile`), join(input, component, 'Dockerfile'));
      }
      const chart = 'deploy/helm/open-triage';
      copyFileSync(join(root, 'deploy/kubernetes/installation-setup.pod.yaml'), join(input, 'installation-setup.pod.yaml'));
      for (const example of chartExamples) {
        writeFileSync(join(input, example + '.yaml'), execFileSync('helm', ['template', 'open-triage', chart,
          '--values', `${chart}/${example}.values.yaml`], { cwd: root }));
      }
      trivy('config', ...json, '/input');
    } else if (target === 'android') {
      run('android/gradlew', ['--no-daemon', '-p', 'android', '--init-script', resolve(root, 'scripts/security-android.gradle'),
        `-PsecurityOutput=${join(input, 'android.cdx.json')}`, ':app:securityInventory']);
      copyFileSync(join(input, 'android.cdx.json'), join(reports, 'android.cdx.json'));
      trivy('sbom', ...vulnerabilities, '/input/android.cdx.json');
    } else {
      if (!image || image.startsWith('-')) throw new Error('Supply a local image tag or digest');
      const id = execFileSync(docker, ['image', 'inspect', '--format', '{{.Id}}', image], { encoding: 'utf8' }).trim();
      writeFileSync(join(reports, 'image.txt'), `${image}\n${id}\n`);
      run(docker, ['image', 'save', '--output', join(input, 'image.tar'), id]);
      trivy('image', ...vulnerabilities, '--input', '/input/image.tar');
      trivy('convert', '--format', 'cyclonedx', '--output', `/reports/${target}.cdx.json`, '/reports/trivy.json');
      if (!read(join(reports, `${target}.cdx.json`)).components?.length) throw new Error('Empty image SBOM');
      if (target === 'api') {
        // The copied Node executable and libraries embedded in sharp do not
        // each have package-manager records. Keep their versions for triage.
        const versions = JSON.parse(execFileSync(docker, ['run', '--rm', '--network', 'none', '--read-only',
          '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--entrypoint', 'node', id,
          '-p', 'JSON.stringify({node: process.versions, sharp: require("sharp").versions})'],
          { encoding: 'utf8', timeout: 30_000 }));
        if (!versions.node?.node || !versions.node.openssl || !versions.sharp?.vips) throw new Error('Incomplete native runtime inventory');
        writeFileSync(join(reports, 'native-versions.json'), JSON.stringify(versions, null, 2) + '\n');
      }
    }
    reviewReport(target, read(join(reports, 'trivy.json')));
  } finally {
    rmSync(input, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) scan(...process.argv.slice(2));
