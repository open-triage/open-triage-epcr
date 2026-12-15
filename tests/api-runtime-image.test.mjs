import assert from "node:assert/strict";
import { readFile, mkdtemp, readdir, rm } from "node:fs/promises";
import { isBuiltin } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { assembleContractRuntime, smokeContractRuntime } from "../scripts/lib/contracts-runtime.mjs";
import test from "node:test";
import ts from "typescript";

const dockerfilePath = new URL("../deploy/docker/api.Dockerfile", import.meta.url);
const databasePackagePath = new URL("../packages/database/package.json", import.meta.url);
const workflowPath = new URL("../.github/workflows/demo-validation.yml", import.meta.url);

test("database scripts declare their runtime imports independently of API dependencies", async () => {
  const { dependencies } = JSON.parse(await readFile(databasePackagePath, "utf8"));
  const scripts = fileURLToPath(new URL("./scripts/", databasePackagePath));
  for (const file of await readdir(scripts, { recursive: true })) {
    if (!file.endsWith(".mjs")) continue;
    const source = await readFile(join(scripts, file), "utf8");
    for (const { fileName } of ts.preProcessFile(source, true, true).importedFiles) {
      if (isBuiltin(fileName) || fileName.startsWith(".")) continue;
      const name = fileName.split("/").slice(0, fileName.startsWith("@") ? 2 : 1).join("/");
      assert(Object.hasOwn(dependencies, name), `${file} imports undeclared database dependency ${name}`);
    }
  }
});

test("the API container separates its build toolchain from the production runtime", async () => {
  const dockerfile = await readFile(dockerfilePath, "utf8");
  const runtime = dockerfile.slice(dockerfile.indexOf("FROM node:22-bookworm-slim AS runtime"));

  assert.equal((dockerfile.match(/^FROM /gm) ?? []).length, 2);
  assert.match(dockerfile, /COPY apps\/web\/messages apps\/web\/messages/);
  assert.match(runtime, /npm ci --omit=dev/);
  for (const workspace of ["api", "contracts", "database"]) {
    assert.match(runtime, new RegExp(`--workspace @open-triage/${workspace}`));
  }
  assert.doesNotMatch(runtime, /COPY apps\/web\/package\.json/);
  assert.doesNotMatch(runtime, /COPY apps\/web\/messages/);
  assert.doesNotMatch(runtime, /COPY apps\/api apps\/api/);
  assert.doesNotMatch(runtime, /COPY packages\/database packages\/database/);
  assert.match(runtime, /COPY --from=build \/workspace\/apps\/api\/dist apps\/api\/dist/);
  assert.match(runtime, /^USER node$/m);
  assert.match(runtime, /^HEALTHCHECK /m);
  assert.match(runtime, /127\.0\.0\.1:3001\/api\/health/);
  assert.match(runtime, /^CMD \["node", "apps\/api\/dist\/main\.js"\]$/m);
});

test("the pruned runtime explicitly retains approved database operations and their assets", async () => {
  const [dockerfile, databasePackageText] = await Promise.all([
    readFile(dockerfilePath, "utf8"),
    readFile(databasePackagePath, "utf8"),
  ]);
  const databasePackage = JSON.parse(databasePackageText);

  for (const script of [
    "bootstrap-synthetic-installation",
    "catalog-artifact-sha256",
    "synthetic-stationary-definition",
    "load-nemsis-catalog",
    "migrate",
    "provision-workload-logins",
    "project-analytics",
    "projection-health",
    "retention",
    "rotate-patient-keys",
    "verify-recovery",
    "verify-reporting-replica",
  ]) {
    assert.match(dockerfile, new RegExp(`COPY packages/database/scripts/${script}\\.mjs`));
  }
  assert.equal(
    databasePackage.scripts["bootstrap:synthetic:runtime"],
    "node scripts/bootstrap-synthetic-installation.mjs",
  );
  assert.equal(
    databasePackage.scripts["provision:workload-logins"],
    "node scripts/provision-workload-logins.mjs",
  );
  for (const asset of [
    "supabase/migrations",
    "packages/database/generated",
    "database-operations-policy.json",
    "retention-policy.json",
    "packages/database/config/hospital-migration-baseline.json",
    "COPY defines defines",
    "seed-initial-validation-versions.mjs",
    "seed-install-definitions.mjs",
    "COPY packages/database/scripts/lib packages/database/scripts/lib",
    "packages/contracts/examples/dispatch",
    "packages/contracts/*.cjs",
  ]) {
    assert.ok(dockerfile.includes(asset), `runtime is missing ${asset}`);
  }
});

test("every declared contract runtime export imports from the actual Docker COPY layout", async () => {
  const directory = await mkdtemp(join(tmpdir(), "opentriage-contract-runtime-"));
  try {
    const { entries } = await assembleContractRuntime(fileURLToPath(new URL("../", import.meta.url)), directory);
    assert(entries.some(entry => entry.specifier.endsWith("/android-client-protocol")));
    assert(entries.some(entry => entry.specifier.endsWith("/android-artifact")));
    assert.match(smokeContractRuntime(directory, entries), /Imported \d+ packaged contract exports/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("CI boots and inspects the pruned image before it can pass the deployment gate", async () => {
  const workflow = await readFile(workflowPath, "utf8");
  const validation = workflow.slice(
    workflow.indexOf("  api-runtime-image-validation:"),
    workflow.indexOf("  helm-validation:"),
  );
  const gate = workflow.slice(workflow.indexOf("  validation-gate:"), workflow.indexOf("  publish-images:"));

  assert.match(validation, /docker build -f deploy\/docker\/api\.Dockerfile/);
  assert.match(validation, /npm run migrate:runtime -w @open-triage\/database/);
  assert.match(validation, /npm run load:catalog -w @open-triage\/database/);
  assert.match(validation, /insert into app_identity\.organization/);
  assert.match(validation, /npm run bootstrap:synthetic:runtime -w @open-triage\/database/);
  assert.match(validation, /curl --fail --silent http:\/\/127\.0\.0\.1:3001\/api\/health/);
  assert.match(validation, /for package in typescript @nestjs\/cli next react concurrently tsx eslint/);
  assert.match(validation, /node --check/);
  assert.match(gate, /^      - api-runtime-image-validation$/m);
});
