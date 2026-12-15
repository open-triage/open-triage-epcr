import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { verifyAudioToolchain } from '../scripts/audio-toolchain.mjs';

const missing = { error: { code: 'ENOENT' }, status: null };
const version = name => ({ status: 0, stdout: `${name} version synthetic\n` });

test('audio tools use the system installation by default', () => {
  const seen = [];
  verifyAudioToolchain({ env: {}, execute: name => { seen.push(name); return version(name); } });
  assert.deepEqual(seen, ['ffmpeg', 'ffprobe']);
});

test('missing audio tools fail early without installing or running bundled binaries', async () => {
  for (const name of ['ffmpeg', 'ffprobe']) {
    const seen = [];
    assert.throws(() => verifyAudioToolchain({ env: {}, execute(command) {
      seen.push(command);
      return command === name ? missing : version(command);
    } }), new RegExp(`Install the system FFmpeg package.*${name.toUpperCase()}_PATH`));
    assert.deepEqual(seen, name === 'ffmpeg' ? ['ffmpeg'] : ['ffmpeg', 'ffprobe']);
  }
  const lock = JSON.parse(await readFile(new URL('../package-lock.json', import.meta.url), 'utf8'));
  assert.deepEqual(Object.keys(lock.packages).filter(path => /node_modules\/ff(mpeg|probe)-static$/.test(path)), []);
});

test('explicit overrides are authoritative, including missing and invalid executables', () => {
  for (const result of [missing, { error: { code: 'EACCES' } }, { status: 1 }, { status: null, signal: 'SIGTERM' }, { status: 0, stdout: 'different executable' }]) {
    assert.throws(() => verifyAudioToolchain({ env: { FFMPEG_PATH: '/selected/ffmpeg' }, execute: command => { assert.equal(command, '/selected/ffmpeg'); return result; } }), /FFMPEG_PATH/);
  }
  const commands = [];
  verifyAudioToolchain({ env: { FFMPEG_PATH: '/selected/ffmpeg', FFPROBE_PATH: '/selected/ffprobe' }, execute: command => { commands.push(command); return version(command.split('/').at(-1)); } });
  assert.deepEqual(commands, ['/selected/ffmpeg', '/selected/ffprobe']);
});

test('a broken PATH executable cannot silently fall back', () => {
  assert.throws(() => verifyAudioToolchain({ env: {}, execute: () => ({ error: { code: 'EACCES' } }) }), /Audio preflight/);
});

test('real invalid executable is rejected and preflight precedes long suites', async () => {
  assert.throws(() => verifyAudioToolchain({ env: { ...process.env, FFMPEG_PATH: process.execPath }, execute: spawnSync }), /Audio preflight/);
  const source = await readFile(new URL('../scripts/check-ci.mjs', import.meta.url), 'utf8');
  assert(source.indexOf('verifyAudioToolchain();') < source.indexOf('npm(["run", "check:workflows"]'));
});

test('Android recording journeys check host audio tools before touching a device', () => {
  for (const flags of [[], ['--report-only'], ['--tls-only'], ['--pdf-clinical-only']]) {
    const result = spawnSync(process.execPath, ['scripts/android-emulator-test.mjs', '--skip-build', ...flags], {
      env: { ...process.env, ANDROID_HOME: '/missing-sdk', FFMPEG_PATH: '/missing-ffmpeg' },
      encoding: 'utf8', timeout: 15_000,
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Audio preflight requires a working ffmpeg/);
  }
});
