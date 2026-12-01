import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {redactAndroidDiagnostics} from './diagnostics.mjs';

/** Keep the bounded, already-redacted live assertion visible in CI after fixture cleanup. */
export async function reportAndroidJourneyFailure(error, {root, secrets = [], readReport = readFile, log = console.error}) {
  const {phase, reportPath} = error?.diagnostics ?? {};
  if (typeof phase !== 'string' || !/^[a-z0-9][a-z0-9-]{0,79}$/.test(phase) ||
      typeof reportPath !== 'string' || !/^android\/app\/build\/reports\/android-live-instrumentation\/[a-z0-9-]+\.json$/.test(reportPath)) return;
  try {
    const raw = await readReport(join(root, reportPath), 'utf8');
    if (Buffer.byteLength(raw) > 512 * 1024) throw Error('Oversized report');
    const report = JSON.parse(raw);
    if (report.phase !== phase || typeof report.output !== 'string') throw Error('Invalid report');
    const output = redactAndroidDiagnostics(report.output, secrets);
    log(`Android live instrumentation failure (${phase}):\n${output.slice(-16 * 1024)}`);
  } catch { log(`Android live instrumentation report unavailable (${phase})`); }
}

/** Attempt every cleanup even when the device is offline; preserve the journey failure. */
export async function cleanupAndroidJourney(steps, primaryError) {
  const failures = [];
  for (const step of steps) {
    try { await step(); } catch (error) { failures.push(error); }
  }
  if (failures.length && !primaryError) throw new AggregateError(failures, 'Android journey cleanup failed');
  if (failures.length) console.error(`Android journey cleanup: ${failures.length} secondary failure(s); preserving the original failure`);
}
