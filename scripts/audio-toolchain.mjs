import { spawnSync } from 'node:child_process';

// Use the same maintained system tools as ReportAudioNormalizer.
export function verifyAudioToolchain({ env = process.env, execute = spawnSync } = {}) {
  for (const name of ['ffmpeg', 'ffprobe']) {
    const configured = env[`${name.toUpperCase()}_PATH`];
    try {
      const result = execute(configured || name, ['-version'], { env, encoding: 'utf8', timeout: 10_000, maxBuffer: 256 * 1024, windowsHide: true });
      if (result.error || result.status !== 0 || !new RegExp(`^${name} version `, 'm').test(result.stdout ?? '')) throw new Error('Executable unavailable or invalid');
    } catch {
      throw new Error(`Audio preflight requires a working ${name}. Install the system FFmpeg package and check ${name.toUpperCase()}_PATH or PATH.`);
    }
  }
}
