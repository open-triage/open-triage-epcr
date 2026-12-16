import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { catalogFingerprint, contentDigest, makePackage, parsePackage, writePackage, discoverPackages } from "../dist/admin/canonical-package.js";
import { CanonicalPackageService } from "../dist/admin/canonical-package.service.js";
import { temporaryDefinitions } from "./fixtures/temporary-definitions.mjs";

const snapshot = { schemaVersion: 1, sourceReleaseId: "local-id", elements: [{ elementId: "ePatient.01", constraints: { minOccurs: 0 } }], codeLists: [] };
function artifact(kind = "form") {
  return makePackage({ kind, name: "Portable", version: "7", catalog: { sha256: catalogFingerprint(snapshot) },
    definition: kind === "validation" ? [{ id: "rule", source: 'require minimum("ePatient.01", 1)' }] : { schemaVersion: 1, sections: [] } });
}

test("every runtime package requires a scope and keeps other organizations and legacy exports hidden", async () => {
  const isolated = await temporaryDefinitions();
  try {
    for (const kind of ["form", "catalog", "validation", "hospital-mapping"]) {
      const p = artifact(kind);
      for (const scope of [undefined, null, "", "../other", "agency/other"]) {
        await assert.rejects(writePackage(p, scope), /Invalid agency directory/);
        await assert.rejects(discoverPackages(kind, scope), /Invalid agency directory/);
      }
      const folder = path.join(isolated.root, kind === "form" ? "forms" : kind);
      await writePackage(p, "agency-a");
      await writeFile(path.join(folder, "local", "legacy.json"), JSON.stringify(p));
      const own = await discoverPackages(kind, "agency-a");
      assert.deepEqual(own.map(entry => entry.package), [p]);
      assert.deepEqual(await discoverPackages(kind, "agency-b"), []);
      // Bundled templates remain available independently of local exports.
      await writeFile(path.join(folder, "shared.json"), JSON.stringify(p));
      assert.deepEqual((await discoverPackages(kind, "agency-b")).map(entry => entry.package), [p]);
      assert.deepEqual((await readdir(path.join(folder, "local"))).sort(), ["agency-a", "legacy.json"]);
    }
  } finally { await isolated.dispose(); }
});

test("fingerprints ignore local release UUIDs and key ordering, but pin clinical content", () => {
  assert.equal(catalogFingerprint(snapshot), catalogFingerprint({ codeLists: [], elements: snapshot.elements, sourceReleaseId: "foreign-id", schemaVersion: 1 }));
  assert.notEqual(catalogFingerprint(snapshot), catalogFingerprint({ ...snapshot, elements: [{ elementId: "ePatient.01", constraints: { minOccurs: 1 } }] }));
});

test("rejects corrupted content, wrong kind, and unknown format versions", () => {
  const p = artifact();
  assert.deepEqual(parsePackage(p, "form"), p);
  assert.throws(() => parsePackage({ ...p, name: "Tampered" }, "form"));
  assert.throws(() => parsePackage(p, "validation"));
  const { sha256, ...content } = p;
  const future = { ...content, schemaVersion: 2 };
  assert.throws(() => parsePackage({ ...future, sha256: contentDigest(future) }, "form"));
});

test("writes only per-type local folders, discovers parent and local, and preserves conflicting files", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "canonical-packages-"));
  const previous = process.env.OPENTRIAGE_DEFINITIONS_ROOT;
  process.env.OPENTRIAGE_DEFINITIONS_ROOT = root;
  try {
    const p = artifact();
    await Promise.all([writePackage(p, "org"), writePackage(p, "org")]);
    const parent = path.join(root, "forms");
    const destination = path.join(parent, "local", "org", "portable-v7.json");
    assert.deepEqual(JSON.parse(await readFile(destination, "utf8")), p);
    await writeFile(path.join(parent, "shared.json"), JSON.stringify(p));
    await writeFile(path.join(parent, "broken.json"), "not JSON");
    const files = await discoverPackages("form", "org");
    assert.deepEqual(files.map(({ file }) => file), ["forms/broken.json", "forms/shared.json", "forms/local/org/portable-v7.json"]);
    assert.ok(files[0].error);
    assert.equal(files.filter((file) => file.package).length, 2);
    await writeFile(destination, '{"changed":true}');
    await assert.rejects(writePackage(p, "org"), /different canonical file/);
    assert.equal(await readFile(destination, "utf8"), '{"changed":true}');
    assert.equal((await readdir(path.join(parent, "local"))).length, 1);
    assert.deepEqual(await discoverPackages("validation", "org"), []);
  } finally {
    if (previous === undefined) delete process.env.OPENTRIAGE_DEFINITIONS_ROOT;
    else process.env.OPENTRIAGE_DEFINITIONS_ROOT = previous;
    await rm(root, { recursive: true, force: true });
  }
});

test("export names use safe interface names and versions while retaining internal digests", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "canonical-names-"));
  const previous = process.env.OPENTRIAGE_DEFINITIONS_ROOT;
  process.env.OPENTRIAGE_DEFINITIONS_ROOT = root;
  try {
    for (const kind of ["form", "catalog", "validation"]) {
      const { sha256: _digest, ...content } = artifact(kind);
      const p = makePackage({ ...content, name: "../Åland / Emergency Form", version: "2" });
      await writePackage(p, "org");
      await writePackage(makePackage({ ...content, name: p.name, version: "3" }), "org");
      const folder = path.join(root, kind === "form" ? "forms" : kind, "local", "org");
      assert.deepEqual((await readdir(folder)).sort(), ["aland-emergency-form-v2.json", "aland-emergency-form-v3.json"]);
      const saved = JSON.parse(await readFile(path.join(folder, "aland-emergency-form-v2.json"), "utf8"));
      assert.equal(saved.name, p.name);
      assert.equal(saved.sha256, p.sha256);
      assert.deepEqual(parsePackage(saved, kind), p);
      const collision = makePackage({ ...content, name: "Aland Emergency Form", version: "2" });
      await assert.rejects(writePackage(collision, "org"), /already uses this name and version/);
      assert.deepEqual(JSON.parse(await readFile(path.join(folder, "aland-emergency-form-v2.json"), "utf8")), p);
      // Legacy exports remain discoverable; the digest is never inferred from the filename.
      await writeFile(path.join(folder, `${p.sha256}.json`), JSON.stringify(p));
      assert.equal((await discoverPackages(kind, "org")).filter(({ package: entry }) => entry?.sha256 === p.sha256).length, 2);
    }
  } finally {
    if (previous === undefined) delete process.env.OPENTRIAGE_DEFINITIONS_ROOT;
    else process.env.OPENTRIAGE_DEFINITIONS_ROOT = previous;
    await rm(root, { recursive: true, force: true });
  }
});

function serviceFixture({ compatible = true, existingDraft = false } = {}) {
  const calls = [];
  const sessions = { requireCapability: async (_token, capability) => { calls.push(capability); return { organization: { id: "org" }, user: { id: "user" } }; } };
  const catalogs = { versions: async () => [{ id: "destination-catalog" }], inspectVersion: async () => ({ definition: compatible ? snapshot : { ...snapshot, codeLists: ["different"] } }) };
  const authoring = {
    current: async () => existingDraft ? { id: "existing" } : null,
    clone: async (_token, body) => { calls.push(["clone", body]); return { id: "draft", revision: 1 }; },
    create: async (_token, body, options) => { calls.push(["create", body]); return { id: "draft", revision: 1, rules: options?.importedRules, metrics: options?.importedMetrics }; },
    save: async (_token, _id, body) => { calls.push(["save", body]); return { id: "draft", revision: 2, definitionSha256: "validated-digest" }; },
    publish: async (_token, _id, body) => { calls.push(["publish", body]); return { id: "published", version: 12 }; }
  };
  return { service: new CanonicalPackageService({ query: async (sql) => sql.includes("from catalog.release") ? [{ id: "destination-catalog" }] : [] }, sessions, catalogs, authoring, authoring), calls };
}

test("bundled NEMSIS validation imports preserve metrics and dependent rules", async () => {
  const full = JSON.parse(await readFile(new URL("../../../defines/validation/validation_nemsis-full.json", import.meta.url), "utf8"));
  const { service, calls } = serviceFixture();
  const normalized = await service.normalize("token", "validation", full);
  assert.equal(normalized.schemaVersion, 2);
  assert.deepEqual(normalized.definition.rules.map(({ localization, ...rule }) => rule), full.rules.map(({ localization, ...rule }) => rule));
  assert.deepEqual(normalized.definition.metrics.map(({ localization, ...metric }) => metric), full.metrics);
  assert.ok(normalized.definition.rules.every((rule) => rule.localization?.sv?.name && rule.localization.sv.message));
  assert.ok(normalized.definition.metrics.every((metric) => metric.localization?.sv?.name && metric.localization.sv.description));
  await service.importPublished("token", "validation", normalized);
  const saved = calls.find((call) => Array.isArray(call) && call[0] === "save")[1];
  assert.deepEqual(saved.metrics, normalized.definition.metrics);
  const pain = saved.metrics.find(({ name }) => name === "Pain change (last minus first)");
  const outcomes = saved.rules.filter(({ source }) => source.includes(`metricCompare("${pain.id}"`));
  assert.equal(outcomes.length, 1);
  assert.equal(outcomes[0].name, "Pain reduced");
  assert.equal(outcomes[0].enabled, true);
  await assert.rejects(service.normalize("token", "validation", { ...full, metrics: undefined }), /Unsupported Validation definition/);

  const ruleOnly = { schemaVersion: 1, name: "Rule-only library", catalogKey: full.catalogKey, rules: [full.rules[0]] };
  const legacy = await service.normalize("token", "validation", ruleOnly);
  assert.equal(legacy.schemaVersion, 1);
  assert.deepEqual(legacy.definition.map(({ localization, ...rule }) => rule), ruleOnly.rules.map(({ localization, ...rule }) => rule));
  assert.ok(legacy.definition[0].localization.sv.name);
});

for (const kind of ["form", "validation"]) {
  test(`${kind} import rejects incompatible catalogs before mutation`, async () => {
    const { service, calls } = serviceFixture({ compatible: false });
    await assert.rejects(service.importPublished("token", kind, artifact(kind)), /exact compatible published catalog/);
    assert.equal(calls.some(Array.isArray), false);
  });
  test(`${kind} import allocates the agency version without source version provenance`, async () => {
    const { service, calls } = serviceFixture();
    assert.deepEqual(await service.importPublished("token", kind, artifact(kind)), { id: "published", version: 12 });
    assert.equal(calls.find((call) => Array.isArray(call) && ["clone", "create"].includes(call[0]))[1].catalogReleaseId, "destination-catalog");
    const command = calls.find((call) => Array.isArray(call) && call[0] === "publish")[1];
    assert.doesNotMatch(command.changeNote, /source version/);
    assert.match(command.changeNote, new RegExp(artifact(kind).sha256));
    assert.equal(command.expectedRevision, 2);
    const saved = calls.find((call) => Array.isArray(call) && call[0] === "save")[1];
    assert.equal(saved.displayName, "Portable");
    if (kind === "validation") {
      assert.notEqual(saved.rules[0].id, artifact(kind).definition[0].id);
      assert.match(saved.rules[0].id, /^[a-f0-9-]{36}$/);
      assert.equal(saved.rules[0].source, artifact(kind).definition[0].source);
    }
  });
}

test("import never overwrites an existing draft", async () => {
  const { service, calls } = serviceFixture({ existingDraft: true });
  await assert.rejects(service.importPublished("token", "form", artifact()), /existing draft/);
  assert.equal(calls.some(Array.isArray), false);
});

test("normalization discards foreign or absent version metadata and selects the destination catalog", async () => {
  for (const version of ["999", 999, null, undefined]) {
    const { sha256: _hash, ...content } = artifact();
    const input = { ...content, version, catalog: { sha256: "a".repeat(64) } };
    const portable = { ...input, sha256: contentDigest(input) };
    const { service } = serviceFixture();
    const normalized = await service.normalize("token", "form", portable, "destination-catalog");
    assert.equal(normalized.version, "");
    assert.equal(normalized.catalog.sha256, catalogFingerprint(snapshot));
    assert.deepEqual(normalized.definition, portable.definition);
    await assert.rejects(service.normalize("token", "form", portable, "other-agency"), /unavailable to this agency/);
    assert.throws(() => parsePackage({ ...portable, name: "tampered" }, "form", { ignoreVersion: true }));
  }
});

test("relocating the catalog schema preserves historical artifact checksums", async () => {
  const { catalogArtifactSha256 } = await import("../../../packages/database/scripts/catalog-artifact-sha256.mjs");
  const text = await readFile(new URL("../../../defines/catalog/catalog_nemsis-3.5.1.json", import.meta.url), "utf8");
  const previous = text.replace("../../packages/contracts/catalog.schema-1.0.0.json", "./schema_nemsis-3.5.1.json");
  const original = text.replace("../../packages/contracts/catalog.schema-1.0.0.json", "./nemsis-data-model.schema-1.0.0.json");
  assert.equal(catalogArtifactSha256(text), catalogArtifactSha256(previous));
  assert.equal(catalogArtifactSha256(text), catalogArtifactSha256(original));
});

for (const kind of ["catalog", "form", "validation"]) {
  test(`${kind} imports only the selected discovered file, and rejects arbitrary paths and malformed files`, async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "canonical-selected-"));
    const previous = process.env.OPENTRIAGE_DEFINITIONS_ROOT;
    process.env.OPENTRIAGE_DEFINITIONS_ROOT = root;
    try {
      await writePackage(artifact(kind), "org");
      const folder = kind === "form" ? "forms" : kind;
      await writeFile(path.join(root, folder, "broken.json"), "not JSON");
      const calls = [];
      const sessions = { requireCapability: async (_token, capability) => { calls.push(capability); return { organization: { id: "org" } }; } };
      const service = new CanonicalPackageService({}, sessions, {}, {}, {});
      service.import = async (_token, selectedKind, content) => {
        calls.push(["import", selectedKind, content.sha256]); return { id: "published" };
      };
      assert.deepEqual(await service.importFile("token", kind, { file: `${folder}/local/org/portable-v7.json` }), { id: "published" });
      assert.deepEqual(calls, [`${kind === "form" ? "forms" : kind}:publish`, ["import", kind, artifact(kind).sha256]]);
      for (const input of [null, {}, { file: "../../secret.json" }, { file: "forms/local/missing.json" }, { file: 1 }]) {
        await assert.rejects(service.importFile("token", kind, input), /Select|unavailable/);
      }
      await assert.rejects(service.importFile("token", kind, { file: `${folder}/broken.json` }), /Invalid/);
      assert.equal(calls.filter(Array.isArray).length, 1);
    } finally {
      if (previous === undefined) delete process.env.OPENTRIAGE_DEFINITIONS_ROOT;
      else process.env.OPENTRIAGE_DEFINITIONS_ROOT = previous;
      await rm(root, { recursive: true, force: true });
    }
  });
}

test("listing files is read-only and does not import or export definitions", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "canonical-list-"));
  const previous = process.env.OPENTRIAGE_DEFINITIONS_ROOT;
  process.env.OPENTRIAGE_DEFINITIONS_ROOT = root;
  try {
    await writePackage(artifact(), "org");
    const { service, calls } = serviceFixture();
    service.import = service.persist = async () => { throw new Error("Unexpected mutation"); };
    const files = await service.list("token", "form");
    assert.equal(files.length, 1);
    assert.equal(files[0].compatible, true);
    assert.deepEqual(calls, ["forms:read"]);
  } finally {
    if (previous === undefined) delete process.env.OPENTRIAGE_DEFINITIONS_ROOT;
    else process.env.OPENTRIAGE_DEFINITIONS_ROOT = previous;
    await rm(root, { recursive: true, force: true });
  }
});

test("file imports require publication authority before reading or mutating", async () => {
  const sessions = { requireCapability: async () => { throw new Error("Forbidden"); } };
  const service = new CanonicalPackageService({}, sessions, {}, {}, {});
  service.import = async () => { throw new Error("Unexpected mutation"); };
  await assert.rejects(service.importFile("token", "form", { file: "forms/example.json" }), /Forbidden/);
});

test("agency publications are isolated from other agencies and unscoped legacy exports", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "canonical-tenants-"));
  const previous = process.env.OPENTRIAGE_DEFINITIONS_ROOT;
  process.env.OPENTRIAGE_DEFINITIONS_ROOT = root;
  try {
    await writePackage(artifact(), "agency-a");
    await mkdir(path.join(root, "validation", "local"), { recursive: true });
    await writeFile(path.join(root, "validation", "local", "legacy.json"), JSON.stringify(artifact("validation")));
    assert.equal((await discoverPackages("form", "agency-a")).length, 1);
    assert.deepEqual(await discoverPackages("form", "agency-b"), []);
    assert.deepEqual(await discoverPackages("validation", "agency-b"), []);
    await assert.rejects(discoverPackages("form", "../agency-a"), /Invalid agency directory/);
  } finally {
    if (previous === undefined) delete process.env.OPENTRIAGE_DEFINITIONS_ROOT;
    else process.env.OPENTRIAGE_DEFINITIONS_ROOT = previous;
    await rm(root, { recursive: true, force: true });
  }
});

test('canonical storage rejects unknown folders, tampered packages and cross-agency links', async () => {
  const {symlink} = await import('node:fs/promises');
  const isolated = await temporaryDefinitions();
  try {
    const p = artifact('hospital-mapping');
    await assert.rejects(writePackage({...p,kind:'../other'}, 'agency-a'), /Invalid definition kind/);
    await assert.rejects(discoverPackages('../other', 'agency-a'), /Invalid definition kind/);
    await assert.rejects(writePackage({...p,sha256:'../../tmp'}, 'agency-a'), /content digest/);
    await writePackage(p, 'agency-b');
    const local = path.join(isolated.root, 'hospital-mapping', 'local');
    await symlink(path.join(local, 'agency-b'), path.join(local, 'agency-a'), 'dir');
    await assert.rejects(writePackage(p, 'agency-a'), /Invalid definition directory/);
    await assert.rejects(discoverPackages('hospital-mapping', 'agency-a'), /Invalid definition directory/);
    await mkdir(path.join(local,'agency-c'));
    await symlink(path.join(local,'agency-b','portable-v7.json'),path.join(local,'agency-c','portable-v7.json'));
    await assert.rejects(writePackage(p, 'agency-c'));
    assert.deepEqual(await discoverPackages('hospital-mapping','agency-c'), []);
    assert.deepEqual(await readdir(path.join(local,'agency-c')), ['portable-v7.json']);
  } finally { await isolated.dispose(); }
});
