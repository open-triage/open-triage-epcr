import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  contentSecurityPolicy,
  generateNginxConfig,
  inlineScriptHashes,
} from "../deploy/docker/generate-nginx-config.mjs";

test("web CSP authorizes exported inline scripts by hash without unsafe directives", async () => {
  const directory = await mkdtemp(join(tmpdir(), "open-triage-csp-"));
  await mkdir(join(directory, "nested"));
  await writeFile(join(directory, "index.html"), "<script>bootstrap()</script><script src='/app.js'></script>");
  await writeFile(join(directory, "nested", "index.html"), "<script>hydrate()</script>");

  const hashes = await inlineScriptHashes(directory);
  const policy = contentSecurityPolicy(hashes, "https://api.example.test/path");

  assert.equal(hashes.length, 2);
  assert.match(policy, /script-src 'self' 'sha256-/);
  assert.match(policy, /connect-src 'self' https:\/\/api\.example\.test/);
  assert.match(policy, /frame-ancestors 'none'/);
  assert.match(policy, /manifest-src 'self' data:/);
  assert.match(policy, /img-src 'self' data: blob:/);
  assert.match(policy, /media-src 'self' blob:/);
  assert.doesNotMatch(policy, /unsafe-inline|unsafe-eval/);
});

test("generated nginx config contains the restrictive CSP and browser hardening headers", async () => {
  const directory = await mkdtemp(join(tmpdir(), "open-triage-nginx-"));
  const exportDirectory = join(directory, "out");
  await mkdir(exportDirectory);
  await writeFile(join(exportDirectory, "index.html"), "<script>bootstrap()</script>");
  const templateFile = new URL("../deploy/docker/nginx.conf", import.meta.url);
  const outputFile = join(directory, "nginx.conf");

  await generateNginxConfig({
    templateFile,
    exportDirectory,
    outputFile,
    apiUrl: "https://api.example.test",
  });
  const output = await readFile(outputFile, "utf8");

  assert.doesNotMatch(output, /__CONTENT_SECURITY_POLICY__|unsafe-inline|unsafe-eval/);
  assert.match(output, /add_header Content-Security-Policy/);
  assert.match(output, /default-src 'none'; style-src 'self'; img-src 'self';/,
    "the landing host allows its own favicon under its restrictive CSP");
  assert.match(output, /frame-ancestors 'none'/);
  assert.match(output, /add_header X-Content-Type-Options "nosniff" always/);
  assert.match(output, /add_header Referrer-Policy "strict-origin-when-cross-origin" always/);
  assert.match(output, /add_header Permissions-Policy "camera=\(self\), microphone=\(self\), geolocation=\(\)" always/);
  assert.match(output, /add_header X-Frame-Options "DENY" always/);
  assert.match(output, /location = \/manifest\.webmanifest\s*\{\s*types \{ application\/manifest\+json webmanifest; \}\s*try_files \$uri =404;/);
  assert.equal((output.match(/absolute_redirect off;/g) ?? []).length, 2,
    "both virtual hosts keep directory redirects on the public TLS origin");
});

test("generation fails rather than weakening CSP for inline styles", async () => {
  const directory = await mkdtemp(join(tmpdir(), "open-triage-inline-style-"));
  await writeFile(join(directory, "index.html"), "<main style='color:red'><script>bootstrap()</script></main>");

  await assert.rejects(inlineScriptHashes(directory), /contains inline styles/);
});

test("same-origin agency hosting restricts API connections to the current hostname", () => {
  assert.match(contentSecurityPolicy(["'sha256-test'"], "same-origin"), /connect-src 'self';/);
});


test("the portable web image substitutes the landing host at runtime", async () => {
  const template = await readFile(new URL("../deploy/docker/nginx.conf", import.meta.url), "utf8");
  const dockerfile = await readFile(new URL("../deploy/docker/web.Dockerfile", import.meta.url), "utf8");
  const serverNames = [...template.matchAll(/^[ \t]*server_name[ \t]+([^;\n]+);/gm)].map(match => match[1]);
  assert.deepEqual(serverNames, ["_", "${OPEN_TRIAGE_PUBLIC_SITE_HOST}"]);
  assert.match(dockerfile, /ENV OPEN_TRIAGE_PUBLIC_SITE_HOST=public-site.invalid/);
  assert.match(dockerfile, /COPY --from=build \/tmp\/nginx.conf \/etc\/nginx\/templates\/default.conf.template/);
});

test("CSP hashes only real inline script text with browser HTML parsing", async () => {
  const { createHash } = await import("node:crypto");
  const directory = await mkdtemp(join(tmpdir(), "open-triage-script-"));
  await writeFile(join(directory, "index.html"),
    "<!--<script>comment()</script>--><script src='external.js'>ignored()</script><SCRIPT data-x='>'>valid()</SCRIPT >");
  assert.deepEqual(await inlineScriptHashes(directory), ["'sha256-" + createHash("sha256").update("valid()").digest("base64") + "'"]);
});
