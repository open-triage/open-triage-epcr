import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, open, readdir, link, unlink } from "node:fs/promises";
import { constants, existsSync } from "node:fs";
import path from "node:path";
import { ConflictException, UnprocessableEntityException } from "@nestjs/common";

export type DefinitionKind = "catalog" | "form" | "validation" | "hospital-mapping";
export interface CanonicalPackage {
  format: "opentriage-definition";
  schemaVersion: 1 | 2;
  kind: DefinitionKind;
  name: string;
  version: string;
  catalog: { sha256: string };
  definition: unknown;
  sha256: string;
}
function ordered(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(ordered);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([key, item]) => [key, ordered(item)]));
}
export function contentDigest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(ordered(value))).digest("hex");
}
export function catalogFingerprint(definition: Record<string, unknown>): string {
  const { sourceReleaseId: _localId, ...content } = definition;
  return contentDigest(content);
}
export function makePackage(input: Omit<CanonicalPackage, "format" | "schemaVersion" | "sha256">): CanonicalPackage {
  const content = { format: "opentriage-definition" as const, schemaVersion: input.kind === "validation" && !Array.isArray(input.definition) ? 2 as const : 1 as const, ...input };
  return { ...content, sha256: contentDigest(content) };
}
export function parsePackage(value: unknown, kind: DefinitionKind, options: { ignoreVersion?: boolean } = {}): CanonicalPackage {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new UnprocessableEntityException("Expected canonical JSON object");
  const p = value as CanonicalPackage;
  const { sha256, ...content } = p;
  if (p.format !== "opentriage-definition" || !(p.schemaVersion === 1 || p.schemaVersion === 2 && kind === "validation") || p.kind !== kind ||
      typeof p.name !== "string" || !p.name.trim() || p.name.length > 120 || (!options.ignoreVersion && typeof p.version !== "string") ||
      !p.catalog || !/^[a-f0-9]{64}$/.test(p.catalog.sha256) || !p.definition || contentDigest(content) !== sha256) {
    throw new UnprocessableEntityException("Unsupported canonical format/version, kind, or content digest");
  }
  return p;
}
export function localDefinitionsRoot(): string {
  if (process.env.OPENTRIAGE_DEFINITIONS_ROOT) return path.resolve(process.env.OPENTRIAGE_DEFINITIONS_ROOT);
  let root = process.cwd();
  while (!existsSync(path.join(root, "defines"))) {
    const parent = path.dirname(root);
    if (parent === root) throw new Error("Set OPENTRIAGE_DEFINITIONS_ROOT to a persistent writable directory");
    root = parent;
  }
  return path.join(root, "defines");
}
function filenamePart(value: string, fallback: string): string {
  const words = value.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().match(/[a-z0-9]+/g);
  return words?.join("-").slice(0, 80).replace(/-$/, "") || fallback;
}

function packageFolder(kind: DefinitionKind) {
  switch (kind) {
    case "form": return "forms";
    case "catalog": return "catalog";
    case "validation": return "validation";
    case "hospital-mapping": return "hospital-mapping";
    default: throw new Error("Invalid definition kind");
  }
}

// Never follow a local link into another agency's definitions. Check each
// directory before descending, including the shared template folder.
async function packageDirectories(folder: ReturnType<typeof packageFolder>, organizationId: string, create: boolean) {
  if (typeof organizationId !== "string" || !/^[a-zA-Z0-9-]+$/.test(organizationId)) throw new Error("Invalid agency directory");
  const root = localDefinitionsRoot();
  const bundled = path.join(root, folder);
  const local = path.join(bundled, "local");
  const directory = path.join(local, organizationId);
  if (create) await mkdir(root, { recursive: true });
  for (const dir of [bundled, local, directory]) {
    if (create) {
      try { await mkdir(dir, { mode: 0o700 }); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
    }
    const info = await lstat(dir).catch((error: NodeJS.ErrnoException) => {
      if (!create && error.code === "ENOENT") return null;
      throw error;
    });
    if (!info) break;
    if (!info.isDirectory()) throw new Error("Invalid definition directory");
  }
  return { root, bundled, directory };
}

export async function readDefinition(file: string): Promise<string> {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!(await handle.stat()).isFile()) throw new Error("Invalid definition file");
    return await handle.readFile("utf8");
  } finally { await handle.close(); }
}

export async function writePackage(p: CanonicalPackage, organizationId: string): Promise<void> {
  const folder = packageFolder(p.kind);
  parsePackage(p, p.kind);
  const { directory } = await packageDirectories(folder, organizationId, true);
  const filename = `${filenamePart(p.name, p.kind)}-v${filenamePart(p.version, "unknown")}.json`;
  const destination = path.join(directory, path.basename(filename));
  const temporary = path.join(directory, `.${randomUUID()}.tmp`);
  const handle = await open(temporary, "wx", 0o600);
  try {
    try { await handle.writeFile(JSON.stringify(ordered(p), null, 2) + "\n"); }
    finally { await handle.close(); }
    try { await link(temporary, destination); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (contentDigest(JSON.parse(await readDefinition(destination))) !== contentDigest(p))
        throw new ConflictException("A different canonical file already uses this name and version");
    }
  } finally { await unlink(temporary); }
}
export async function discoverPackages(kind: DefinitionKind, organizationId: string): Promise<Array<{ file: string; package?: CanonicalPackage; raw?: Record<string, unknown>; error?: string }>> {
  const { root, bundled, directory: agencyDirectory } = await packageDirectories(packageFolder(kind), organizationId, false);
  const directories = [bundled, agencyDirectory];
  const results = await Promise.all(directories.map(async (directory) => {
    let entries;
    try { entries = await readdir(directory, { withFileTypes: true }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
    return Promise.all(entries.filter((entry) => entry.isFile() && entry.name.endsWith(".json")).sort((a,b) => a.name.localeCompare(b.name)).map(async (entry) => {
      try {
        const raw = JSON.parse(await readDefinition(path.join(directory, entry.name)));
        const file = path.relative(root, path.join(directory, entry.name));
        return raw.format === "opentriage-definition" ? { file, package: parsePackage(raw, kind, { ignoreVersion: true }) } : { file, raw };
      }
      catch { return { file: path.relative(root, path.join(directory, entry.name)), error: "Invalid or unsupported canonical JSON" }; }
    }));
  }));
  return results.flat();
}
