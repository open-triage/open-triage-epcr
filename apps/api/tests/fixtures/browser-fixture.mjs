import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

// Keep retained screenshots and failure evidence private to this test process.
let directory;
export function diagnosticPath(name) {
  if (!name || name !== basename(name) || name === '.' || name === '..') throw new Error('Invalid diagnostic filename');
  if (!directory) {
    directory = mkdtempSync(join(tmpdir(), 'open-triage-browser-'));
    console.info('Browser test diagnostics', directory);
  }
  return join(directory, name);
}

// Pass structured data separately from the executable bundle, only to the
// intended top-level document. Redirects and child frames get no fixture data.
export function setBrowserFixture(page, origin, data) {
  return page.addInitScript(({ origin, data }) => {
    if (window === window.top && window.location.origin === origin) window.fixtureData = data;
  }, { origin, data });
}
