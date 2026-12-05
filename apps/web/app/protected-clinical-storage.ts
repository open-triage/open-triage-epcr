import { resolveMessage } from "./localization";
import { nativeStorageScope, nativeLegacyStorageScope } from "./native-storage-context";
import { timePhotoStage } from "./feedback-native";
import type { EpsLookup, CreateReportAudioNoteCommand, CreateReportPhotoNoteCommand, ProtectedCiphertextReceipt, ProtectedReportKeyEnvelope, ReportAudioNote, ReportAudioSourceContentType, ReportPhotoNote } from "@open-triage/contracts";
import { apiRequestUrl, browserRequestConfiguration, browserRequestInit } from "./browser-api";
import { sameJsonValue } from "./json-values";
import { APPLICATION_FOREGROUND_EVENT, applicationVisible } from "./application-foreground";

/** An upgrade may read older supported envelopes, but must never replace
 * incompatible retained material with a new key or an empty protected record. */
export class RetainedFormatError extends Error {
  constructor() {
    super(resolveMessage(typeof document !== "undefined" && document.documentElement.lang === "sv" ? "sv" : "en", "android.retainedIncompatible"));
    this.name = "RetainedFormatError";
  }
}
function incompatibleRetainedRecord(reportId: string): never {
  const error = new RetainedFormatError();
  publishStatus(reportId, { mode: "read-only", explanation: error.message });
  throw error;
}

export const PROTECTED_CLINICAL_DATABASE = "open-triage-protected-clinical-v1";
export const PROTECTED_CLINICAL_STORE = "encrypted-reports";
export const PROTECTED_ENVELOPE_SCHEMA = 1 as const;

export interface ProtectedClinicalRecord {
  readonly localRecordId: string;
  readonly nativeScope?: string;
  readonly schemaVersion: 1;
  readonly algorithm: "AES-256-GCM";
  readonly recoveryHandle: string;
  readonly checkpointScope?: "browser";
  readonly recoveryDeadline: string;
  readonly ciphertextRevision: number;
  readonly synchronizedRevision: number;
  readonly updatedAt: string;
  readonly nonce: ArrayBuffer;
  readonly ciphertext: ArrayBuffer;
}

export interface ProtectedPhotoQueueEntry {
  readonly note: ReportPhotoNote;
  readonly command: CreateReportPhotoNoteCommand;
  readonly verifiedBase64?: string;
  readonly attempted?: boolean;
  readonly serverRevision?: number;
  readonly failure?: string;
}
export interface ProtectedPhotoPreview {
  readonly sourceBase64: string;
  readonly contentType: "image/png";
  readonly capturedAt: string;
  readonly capturedUtcOffsetMinutes: number;
  readonly quarterTurns: number;
  readonly caption: string;
}
export interface ProtectedAudioQueueEntry {
  readonly note: ReportAudioNote;
  readonly command: CreateReportAudioNoteCommand;
  readonly attempted?: boolean;
  readonly serverRevision?: number;
  readonly failure?: string;
}
export interface ProtectedAudioChunk {
  readonly sequence: number;
  readonly sourceBase64: string;
}
export interface ProtectedAudioPreview {
  /** Encrypted recording identity fences callbacks from a discarded capture. */
  readonly captureId?: string;
  readonly chunks: ReadonlyArray<ProtectedAudioChunk>;
  readonly recorderContentType: string;
  readonly sourceContentType: ReportAudioSourceContentType;
  readonly capturedAt: string;
  readonly capturedUtcOffsetMinutes: number;
  readonly durationMilliseconds: number;
  readonly caption: string;
  readonly interrupted: boolean;
  readonly complete: boolean;
}
export type ProtectedAudioPreviewIdentity = Pick<ProtectedAudioPreview, "captureId" | "capturedAt">;

function matchingAudioPreview(preview: ProtectedAudioPreview | undefined, expected?: ProtectedAudioPreviewIdentity): boolean {
  return Boolean(preview && (!expected || (expected.captureId !== undefined
    ? preview.captureId === expected.captureId
    : preview.captureId === undefined && preview.capturedAt === expected.capturedAt)));
}

export interface ProtectedEpsScope {
  readonly reportId: string;
  readonly organizationId: string;
  readonly userId: string;
  /** Resolved identifier fingerprint from the pinned form and canonical patient mapping. */
  readonly documentKey: string;
}
export interface ProtectedEpsEntry {
  readonly scope: ProtectedEpsScope;
  readonly lookup: EpsLookup;
}

export function matchingProtectedEps(entry: ProtectedEpsEntry | undefined, scope: ProtectedEpsScope): EpsLookup | null {
  if (!entry || !sameJsonValue(entry.scope, scope) || entry.lookup.status !== "available" || !entry.lookup.summary ||
      entry.lookup.context?.reportId !== scope.reportId || entry.lookup.context.organizationId !== scope.organizationId) return null;
  return structuredClone(entry.lookup);
}

/** EPS shares the report key, deadline, lock and recovery grant; it has no independent store. */
export function protectedEps(scope: ProtectedEpsScope): EpsLookup | null {
  const context = contexts.get(scope.reportId);
  if (!context || context.locking || protectedRecordExpired(context.envelope) || protectedStorageStatus(scope.reportId).mode === "locked") return null;
  return matchingProtectedEps(context.payload.eps, scope);
}

export function protectedEpsPatientMapping(scope: Omit<ProtectedEpsScope, "documentKey">) {
  const context = contexts.get(scope.reportId);
  if (!context || context.locking || protectedRecordExpired(context.envelope) || protectedStorageStatus(scope.reportId).mode === "locked") return undefined;
  const entry = context.payload.eps;
  if (!entry || entry.scope.userId !== scope.userId || entry.scope.organizationId !== scope.organizationId || entry.scope.reportId !== scope.reportId) return undefined;
  return entry.lookup.context?.patientIdentifier;
}

export async function retainProtectedEps(scope: ProtectedEpsScope, lookup: EpsLookup, isCurrent: () => boolean = () => true): Promise<boolean> {
  const context = contexts.get(scope.reportId);
  if (!isCurrent() || !context || context.locking || protectedRecordExpired(context.envelope) || !protectedStorageActive(scope.reportId)) return false;
  if (!matchingProtectedEps({ scope, lookup }, scope)) return false;
  const attempted = structuredClone({ scope, lookup });
  context.payload = { ...context.payload, eps: attempted };
  queuePersist(scope.reportId);
  try { await flushProtectedReport(scope.reportId); }
  catch (error) {
    // Optional server content must never keep subsequent encounter edits over quota.
    // Preserve concurrent report/media changes and a newer EPS request verbatim.
    if (contexts.get(scope.reportId) === context && !context.locking && context.payload.eps === attempted) {
      context.payload = { ...context.payload, eps: undefined };
      queuePersist(scope.reportId);
      try { await flushProtectedReport(scope.reportId); } catch { /* Shared status retains the real storage failure. */ }
    }
    throw error;
  }
  if (!isCurrent()) {
    if (contexts.get(scope.reportId) === context && !context.locking && context.payload.eps === attempted) {
      context.payload = { ...context.payload, eps: undefined };
      queuePersist(scope.reportId);
    }
    return false;
  }
  return contexts.get(scope.reportId) === context && !context.locking && protectedEps(scope) !== null;
}

export function discardProtectedEps(reportId: string): void {
  const context = contexts.get(reportId);
  if (!context?.payload.eps) return;
  context.payload = { ...context.payload, eps: undefined };
  queuePersist(reportId);
}

type ProtectedClinicalPayload = {
  readonly schemaVersion: 1;
  readonly report?: unknown;
  readonly shellState?: unknown;
  readonly eps?: ProtectedEpsEntry;
  readonly photoQueue?: ReadonlyArray<ProtectedPhotoQueueEntry>;
  readonly photoPreview?: ProtectedPhotoPreview;
  readonly audioQueue?: ReadonlyArray<ProtectedAudioQueueEntry>;
  readonly audioPreview?: ProtectedAudioPreview;
};
export type ProtectedStorageMode = "active" | "best-effort" | "online-only" | "read-only" | "locked";
export interface ProtectedStorageStatus { readonly mode: ProtectedStorageMode; readonly explanation: string | null }
export interface ProtectedLogoutSummary {
  readonly pendingReportCount: number;
  readonly recoveryDeadline: string | null;
}

export function protectedRecordExpired(
  record: Pick<ProtectedClinicalRecord, "recoveryDeadline">,
  now = new Date(),
): boolean {
  const deadline = Date.parse(record.recoveryDeadline);
  return !Number.isFinite(deadline) || deadline <= now.getTime();
}

type ProtectedMetadataTask = {
  readonly revision: number;
  readonly digest: string;
  readonly synchronizedRevision: number;
  readonly preserveRecoveryDeadline: boolean;
  receiptRecorded: boolean;
};
type ProtectedMetadataDrain = { work: Promise<void>; lastTask?: ProtectedMetadataTask; paused: boolean };

type RuntimeContext = {
  readonly key: CryptoKey;
  readonly localRecordId: string;
  readonly nativeScope?: string;
  readonly checkpointScope: "report" | "browser";
  envelope: ProtectedReportKeyEnvelope;
  readonly releaseLock: () => void;
  readonly csrfToken: string;
  payload: ProtectedClinicalPayload;
  revision: number;
  synchronizedRevision: number;
  writer: LatestProtectedWriteQueue<ProtectedClinicalPayload>;
  metadataDrain: ProtectedMetadataDrain | null;
  pendingMetadata?: ProtectedMetadataTask;
  failure: Error | null;
  locking: boolean;
  receiptRequest: AbortController | null;
  checkpointRequest: AbortController | null;
  readonly persistentStorage: boolean;
  recoveryInitialization?: boolean;
};

/**
 * Serializes encrypted writes while collapsing a burst to the latest payload.
 * A completion hold drains everything requested before the hold and prevents
 * later writes from racing the server-side signing transaction. Releasing the
 * hold resumes with one write of the newest payload when anything changed.
 */
export class LatestProtectedWriteQueue<T> {
  private requested = 0;
  private completed = 0;
  private running: Promise<void> | null = null;
  private held = false;
  private heldTarget: number | null = null;
  private latest: { readonly sequence: number; readonly value: T } | null = null;
  private heldSnapshot: { readonly sequence: number; readonly value: T } | null = null;
  private failed: unknown = null;

  constructor(
    private readonly write: (value: T) => Promise<void>,
    private readonly unchanged?: (previous: T, next: T) => boolean,
    persistedSnapshot?: T,
  ) {
    // Recovery starts at its persisted snapshot without scheduling another write
    // or advancing a receipt/deadline. Keep comparison independent of callers.
    if (persistedSnapshot !== undefined) this.latest = { sequence: 0, value: structuredClone(persistedSnapshot) };
  }

  request(value: T): void {
    // A failed write must remain retryable, even when the payload is unchanged.
    if (!this.failed && this.latest && this.unchanged?.(this.latest.value, value)) return;
    this.requested += 1;
    this.latest = { sequence: this.requested, value };
    this.failed = null;
    this.start();
  }

  async flush(): Promise<void> {
    await this.drainThrough(this.heldTarget ?? this.requested);
  }

  /** An explicit close retries one settled failure and drains edits arriving while it waits. */
  async flushLatest(): Promise<void> {
    if (this.failed) { this.failed = null; this.running = null; }
    while (true) {
      const target = this.requested;
      await this.drainThrough(target);
      if (this.requested === target) return;
    }
  }

  async holdAfterFlush(): Promise<() => void> {
    if (this.held) throw new Error("Protected persistence is already held for completion");
    this.held = true;
    const target = this.requested;
    this.heldTarget = target;
    this.heldSnapshot = this.latest;
    // An explicit completion attempt retries a settled failure once. The hold
    // still prevents later edits from entering this completion snapshot.
    if (this.failed) {
      this.failed = null;
      this.running = null;
    }
    try {
      await this.drainThrough(target);
    } catch (error) {
      this.held = false;
      this.heldTarget = null;
      this.heldSnapshot = null;
      throw error;
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.held = false;
      this.heldTarget = null;
      this.heldSnapshot = null;
      this.start();
    };
  }

  private start(): void {
    if (this.running) return;
    const snapshot = this.held ? this.heldSnapshot : this.latest;
    const target = this.held ? this.heldTarget : this.requested;
    if (!snapshot || target === null || this.completed >= target) return;
    const attempt = this.write(snapshot.value).then(() => {
      this.completed = Math.max(this.completed, target);
      this.failed = null;
    }).catch((error: unknown) => {
      this.failed = error;
      throw error;
    });
    this.running = attempt;
    void attempt.catch(() => undefined).finally(() => {
      if (this.running === attempt) this.running = null;
      if (!this.failed) this.start();
    });
  }

  private async drainThrough(target: number): Promise<void> {
    while (this.completed < target) {
      if (this.failed) throw this.failed;
      if (!this.running) this.start();
      const running = this.running;
      if (!running) throw new Error("Protected persistence could not be started");
      await running;
    }
  }
}

export type RecoveredProtectedPayload = {
  readonly schemaVersion: 1;
  readonly report?: unknown;
  readonly shellState?: unknown;
  readonly eps?: ProtectedEpsEntry;
  readonly photoQueue?: ReadonlyArray<ProtectedPhotoQueueEntry>;
  readonly photoPreview?: ProtectedPhotoPreview;
  readonly audioQueue?: ReadonlyArray<ProtectedAudioQueueEntry>;
  readonly audioPreview?: ProtectedAudioPreview;
};

const contexts = new Map<string, RuntimeContext>();
const statuses = new Map<string, ProtectedStorageStatus>();
const statusListeners = new Set<(reportId: string, status: ProtectedStorageStatus) => void>();
const photoListeners = new Set<(reportId: string) => void>();
const audioListeners = new Set<(reportId: string) => void>();
const DEFAULT_STORAGE_STATUS: ProtectedStorageStatus = {
  mode: "online-only",
  explanation: "Offline editing is unavailable until protected persistent storage is prepared.",
};

const BEST_EFFORT_STORAGE_STATUS: ProtectedStorageStatus = {
  mode: "best-effort",
  explanation: null,
};

function writableStorageStatus(context: Pick<RuntimeContext, "persistentStorage">): ProtectedStorageStatus {
  return context.persistentStorage ? { mode: "active", explanation: null } : BEST_EFFORT_STORAGE_STATUS;
}

export function offlineEditingAvailable(mode: ProtectedStorageMode): boolean {
  return mode === "active" || mode === "best-effort";
}

function payloadHasPendingWork(payload: ProtectedClinicalPayload): boolean {
  const report = payload.report as { queuedChanges?: unknown } | undefined;
  return (Array.isArray(report?.queuedChanges) && report.queuedChanges.length > 0) ||
    (payload.photoQueue?.some(({ note }) => note.persistenceState !== "ready") ?? false) || Boolean(payload.photoPreview) ||
    (payload.audioQueue?.some(({ note }) => note.persistenceState !== "ready") ?? false) || Boolean(payload.audioPreview);
}

function publishPhotos(reportId: string): void {
  photoListeners.forEach((listener) => listener(reportId));
}

function publishAudio(reportId: string): void {
  audioListeners.forEach((listener) => listener(reportId));
}

export function subscribeProtectedAudio(listener: (reportId: string) => void): () => void {
  audioListeners.add(listener);
  return () => audioListeners.delete(listener);
}

export function subscribeProtectedPhotos(listener: (reportId: string) => void): () => void {
  photoListeners.add(listener);
  return () => photoListeners.delete(listener);
}

export function protectedPhotoEntries(reportId: string): ReadonlyArray<ProtectedPhotoQueueEntry> {
  return contexts.get(reportId)?.payload.photoQueue ?? [];
}

export function hasPendingProtectedMedia(reportId: string): boolean {
  const payload = contexts.get(reportId)?.payload;
  return Boolean(payload?.photoPreview) || Boolean(payload?.audioPreview) ||
    (payload?.photoQueue?.some(({ note }) => note.persistenceState !== "ready") ?? false) ||
    (payload?.audioQueue?.some(({ note }) => note.persistenceState !== "ready") ?? false);
}

export function protectedPhotoBlob(reportId: string, noteId: string): Blob | null {
  const entry = protectedPhotoEntries(reportId).find(({ note }) => note.id === noteId);
  if (!entry) return null;
  const binary = atob(entry.verifiedBase64 ?? entry.command.canonicalBase64);
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  return new Blob([bytes], { type: "image/jpeg" });
}

export function protectedPhotoPreview(reportId: string): ProtectedPhotoPreview | null {
  return contexts.get(reportId)?.payload.photoPreview ?? null;
}

export async function stageProtectedPhotoPreview(reportId: string, preview: ProtectedPhotoPreview): Promise<void> {
  const context = contexts.get(reportId);
  if (!context || !offlineEditingAvailable(protectedStorageStatus(reportId).mode)) return;
  context.payload = { ...context.payload, photoPreview: preview };
  queuePersist(reportId);
  await context.writer.flush();
}

export function updateProtectedPhotoPreview(reportId: string, changes: Partial<Pick<ProtectedPhotoPreview, "quarterTurns" | "caption">>): void {
  const context = contexts.get(reportId);
  if (!context?.payload.photoPreview) return;
  context.payload = { ...context.payload, photoPreview: { ...context.payload.photoPreview, ...changes } };
  queuePersist(reportId);
}

export async function removeProtectedPhotoPreview(reportId: string): Promise<void> {
  const context = contexts.get(reportId);
  if (!context?.payload.photoPreview) return;
  const { photoPreview: _preview, ...payload } = context.payload;
  context.payload = payload;
  queuePersist(reportId);
  await context.writer.flush();
}

export async function stageProtectedPhoto(reportId: string, entry: ProtectedPhotoQueueEntry): Promise<void> {
  const context = contexts.get(reportId);
  if (!context || !offlineEditingAvailable(protectedStorageStatus(reportId).mode)) {
    throw new Error("Protected storage is unavailable for this photo.");
  }
  const { photoPreview, ...payload } = context.payload;
  context.payload = {
    ...payload,
    ...(photoPreview && photoPreview.capturedAt !== entry.command.capturedAt ? { photoPreview } : {}),
    photoQueue: [...(payload.photoQueue ?? []).filter(({ note }) => note.id !== entry.note.id), entry],
  };
  queuePersist(reportId);
  await context.writer.flush();
  publishPhotos(reportId);
}

export async function updateProtectedPhoto(reportId: string, noteId: string,
  update: (entry: ProtectedPhotoQueueEntry) => ProtectedPhotoQueueEntry): Promise<void> {
  const context = contexts.get(reportId);
  if (!context) return;
  context.payload = { ...context.payload, photoQueue: (context.payload.photoQueue ?? [])
    .map((entry) => entry.note.id === noteId ? update(entry) : entry) };
  queuePersist(reportId);
  publishPhotos(reportId);
  await context.writer.flush();
}

export async function removeProtectedPhoto(reportId: string, noteId: string): Promise<void> {
  const context = contexts.get(reportId);
  if (!context) return;
  context.payload = { ...context.payload, photoQueue: (context.payload.photoQueue ?? [])
    .filter(({ note }) => note.id !== noteId) };
  queuePersist(reportId);
  publishPhotos(reportId);
  await context.writer.flush();
}

function base64Blob(chunks: ReadonlyArray<ProtectedAudioChunk>, contentType: string): Blob {
  return new Blob([...chunks].sort((left, right) => left.sequence - right.sequence).map(({ sourceBase64 }) =>
    Uint8Array.from(atob(sourceBase64), (character) => character.charCodeAt(0))), { type: contentType });
}

export function protectedAudioEntries(reportId: string): ReadonlyArray<ProtectedAudioQueueEntry> {
  return contexts.get(reportId)?.payload.audioQueue ?? [];
}

export function protectedAudioBlob(reportId: string, noteId: string): Blob | null {
  const entry = protectedAudioEntries(reportId).find(({ note }) => note.id === noteId);
  if (!entry) return null;
  const bytes = Uint8Array.from(atob(entry.command.sourceBase64), (character) => character.charCodeAt(0));
  return new Blob([bytes], { type: entry.command.sourceContentType });
}

export function protectedAudioPreview(reportId: string): ProtectedAudioPreview | null {
  return contexts.get(reportId)?.payload.audioPreview ?? null;
}

export function protectedAudioPreviewBlob(reportId: string): Blob | null {
  const preview = protectedAudioPreview(reportId);
  return preview?.chunks.length ? base64Blob([...preview.chunks], preview.recorderContentType) : null;
}

export function startProtectedAudioPreview(reportId: string,
  preview: Omit<ProtectedAudioPreview, "chunks">): void {
  const context = contexts.get(reportId);
  if (!context || !offlineEditingAvailable(protectedStorageStatus(reportId).mode)) return;
  // An empty preview has no recoverable audio. The first chunk persists the
  // capture metadata and its bytes together.
  context.payload = { ...context.payload, audioPreview: { ...preview, chunks: [] } };
}

export async function stageProtectedAudioChunk(reportId: string, chunk: ProtectedAudioChunk,
  durationMilliseconds: number, expected?: ProtectedAudioPreviewIdentity): Promise<void> {
  const context = contexts.get(reportId);
  if (!context?.payload.audioPreview || !matchingAudioPreview(context.payload.audioPreview, expected)) return;
  context.payload = { ...context.payload, audioPreview: { ...context.payload.audioPreview,
    durationMilliseconds, chunks: [...context.payload.audioPreview.chunks.filter(({ sequence }) => sequence !== chunk.sequence), chunk] } };
  queuePersist(reportId);
  await context.writer.flush();
}

export async function finishProtectedAudioPreview(reportId: string, changes: Pick<ProtectedAudioPreview,
  "durationMilliseconds" | "interrupted" | "complete">, expected?: ProtectedAudioPreviewIdentity): Promise<void> {
  const context = contexts.get(reportId);
  if (!context?.payload.audioPreview || !matchingAudioPreview(context.payload.audioPreview, expected)) return;
  context.payload = { ...context.payload, audioPreview: { ...context.payload.audioPreview, ...changes } };
  queuePersist(reportId);
  await context.writer.flush();
}

export function updateProtectedAudioPreview(reportId: string, changes: Pick<ProtectedAudioPreview, "caption">, expected?: ProtectedAudioPreviewIdentity): void {
  const context = contexts.get(reportId);
  if (!context?.payload.audioPreview || !matchingAudioPreview(context.payload.audioPreview, expected)) return;
  context.payload = { ...context.payload, audioPreview: { ...context.payload.audioPreview, ...changes } };
  queuePersist(reportId);
}

export async function removeProtectedAudioPreview(reportId: string, expected?: ProtectedAudioPreviewIdentity): Promise<void> {
  const context = contexts.get(reportId);
  if (!context?.payload.audioPreview || !matchingAudioPreview(context.payload.audioPreview, expected)) return;
  const { audioPreview: _preview, ...payload } = context.payload;
  context.payload = payload;
  queuePersist(reportId);
  await context.writer.flush();
}

export async function stageProtectedAudio(reportId: string, entry: ProtectedAudioQueueEntry): Promise<void> {
  const context = contexts.get(reportId);
  if (!context || !offlineEditingAvailable(protectedStorageStatus(reportId).mode)) {
    throw new Error("Protected storage is unavailable for this recording.");
  }
  const { audioPreview: _preview, ...payload } = context.payload;
  context.payload = { ...payload, audioQueue: [
    ...(payload.audioQueue ?? []).filter(({ note }) => note.id !== entry.note.id), entry,
  ] };
  queuePersist(reportId);
  await context.writer.flush();
  publishAudio(reportId);
}

export async function updateProtectedAudio(reportId: string, noteId: string,
  update: (entry: ProtectedAudioQueueEntry) => ProtectedAudioQueueEntry): Promise<void> {
  const context = contexts.get(reportId);
  if (!context) return;
  context.payload = { ...context.payload, audioQueue: (context.payload.audioQueue ?? [])
    .map((entry) => entry.note.id === noteId ? update(entry) : entry) };
  queuePersist(reportId);
  publishAudio(reportId);
  await context.writer.flush();
}

export async function removeProtectedAudio(reportId: string, noteId: string): Promise<void> {
  const context = contexts.get(reportId);
  if (!context) return;
  context.payload = { ...context.payload, audioQueue: (context.payload.audioQueue ?? [])
    .filter(({ note }) => note.id !== noteId) };
  queuePersist(reportId);
  publishAudio(reportId);
  await context.writer.flush();
}

/** Only active-session state is inspected; locked records are deliberately undiscoverable. */
export function protectedLogoutSummary(): ProtectedLogoutSummary {
  return summarizeProtectedPendingWork([...contexts.values()]);
}

export function summarizeProtectedPendingWork(entries: ReadonlyArray<{
  readonly payload: ProtectedClinicalPayload;
  readonly envelope: Pick<ProtectedReportKeyEnvelope, "recoveryDeadline">;
}>): ProtectedLogoutSummary {
  // Ciphertext revisions also advance for UI state and local cache writes.
  // Only queued clinical commands and unfinished media need synchronization.
  const pending = entries.filter(({ payload }) => payloadHasPendingWork(payload));
  return {
    pendingReportCount: pending.length,
    recoveryDeadline: pending.map(({ envelope }) => envelope.recoveryDeadline).sort()[0] ?? null,
  };
}

function publishStatus(reportId: string, status: ProtectedStorageStatus): void {
  statuses.set(reportId, status);
  statusListeners.forEach((listener) => listener(reportId, status));
}

export function protectedStorageStatus(reportId: string): ProtectedStorageStatus {
  return statuses.get(reportId) ?? DEFAULT_STORAGE_STATUS;
}

export function subscribeProtectedStorageStatus(listener: (reportId: string, status: ProtectedStorageStatus) => void): () => void {
  statusListeners.add(listener);
  return () => statusListeners.delete(listener);
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function associatedData(recoveryHandle: string, ciphertextRevision: number): ArrayBuffer {
  return new TextEncoder().encode(JSON.stringify({ schemaVersion: PROTECTED_ENVELOPE_SCHEMA, recoveryHandle, ciphertextRevision })).buffer as ArrayBuffer;
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(PROTECTED_CLINICAL_DATABASE, 1);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(PROTECTED_CLINICAL_STORE)) database.createObjectStore(PROTECTED_CLINICAL_STORE, { keyPath: "localRecordId" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Protected clinical storage could not be opened"));
    request.onblocked = () => reject(new Error("Protected clinical storage is blocked by another browser tab"));
  });
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Protected clinical storage request failed"));
  });
}

function transactionComplete(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error("Protected clinical transaction was aborted"));
    transaction.onerror = () => reject(transaction.error ?? new Error("Protected clinical transaction failed"));
  });
}

export function assertMonotonicCiphertextRevision(
  current: Pick<ProtectedClinicalRecord, "ciphertextRevision" | "recoveryHandle"> | undefined,
  replacement: Pick<ProtectedClinicalRecord, "ciphertextRevision" | "recoveryHandle">,
): void {
  if (current?.recoveryHandle !== undefined && current.recoveryHandle !== replacement.recoveryHandle) throw new Error("Protected envelope identity changed; the record is locked");
  if (current && replacement.ciphertextRevision <= current.ciphertextRevision) throw new Error("A newer protected ciphertext revision already exists");
}

async function storeRecord(record: ProtectedClinicalRecord): Promise<void> {
  const database = await openDatabase();
  try {
    const transaction = database.transaction(PROTECTED_CLINICAL_STORE, "readwrite", { durability: "strict" });
    const store = transaction.objectStore(PROTECTED_CLINICAL_STORE);
    const current = await requestResult(store.get(record.localRecordId)) as ProtectedClinicalRecord | undefined;
    assertMonotonicCiphertextRevision(current, record);
    store.put(record);
    await transactionComplete(transaction);
  } finally { database.close(); }
}

async function allRecords(): Promise<ProtectedClinicalRecord[]> {
  const database = await openDatabase();
  try {
    const transaction = database.transaction(PROTECTED_CLINICAL_STORE, "readonly");
    const records = await requestResult(transaction.objectStore(PROTECTED_CLINICAL_STORE).getAll());
    await transactionComplete(transaction);
    return records as ProtectedClinicalRecord[];
  } finally { database.close(); }
}

async function deleteRecords(localRecordIds: ReadonlyArray<string>): Promise<void> {
  if (!localRecordIds.length) return;
  const database = await openDatabase();
  try {
    const transaction = database.transaction(PROTECTED_CLINICAL_STORE, "readwrite", { durability: "strict" });
    const store = transaction.objectStore(PROTECTED_CLINICAL_STORE);
    localRecordIds.forEach((id) => store.delete(id));
    await transactionComplete(transaction);
  } finally { database.close(); }
}

export function retainedProtectedRecords(
  records: ReadonlyArray<ProtectedClinicalRecord>,
  now = new Date(),
): ProtectedClinicalRecord[] {
  return records.filter((record) =>
    record.synchronizedRevision < record.ciphertextRevision && !protectedRecordExpired(record, now));
}

/** Opaque handles only: background recovery must not enumerate historical reports
 * when this browser has no locked, unsynchronized work to recover. */
export async function pendingProtectedRecoveryHandles(): Promise<Set<string>> {
  if (!("indexedDB" in globalThis)) return new Set();
  const unlocked = new Set([...contexts.values()].map(({ envelope }) => envelope.recoveryHandle));
  return new Set(retainedProtectedRecords(await allRecords())
    .filter(record => (record.nativeScope ?? nativeLegacyStorageScope()) === nativeStorageScope())
    .filter(({ recoveryHandle }) => !unlocked.has(recoveryHandle))
    .map(({ recoveryHandle }) => recoveryHandle));
}

/**
 * Ends readable access before changing browser identity. Pending writes settle
 * first, then all keys/decrypted payloads and disposable ciphertext are removed.
 */
let protectedAuthorityGeneration = 0;
let protectedAuthoritySettlements = 0;
const protectedAuthorityRequests = new Set<AbortController>();

async function withProtectedAuthorityRequest<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const request = new AbortController();
  protectedAuthorityRequests.add(request);
  try { return await work(request.signal); }
  finally { protectedAuthorityRequests.delete(request); }
}

export async function lockProtectedClinicalStorage(now = new Date()): Promise<void> {
  protectedAuthoritySettlements += 1;
  try {
    protectedAuthorityGeneration += 1;
    for (const request of protectedAuthorityRequests) request.abort();
    protectedAuthorityRequests.clear();
    const active = [...contexts.entries()];
    for (const [reportId, context] of active) {
      context.locking = true;
      publishStatus(reportId, { mode: "locked", explanation: null });
      context.receiptRequest?.abort();
      context.checkpointRequest?.abort();
    }
    await Promise.allSettled(active.map(([, context]) => context.writer.flush()));
    for (const [reportId, context] of active) {
      contexts.delete(reportId);
      statuses.delete(reportId);
      context.payload = { schemaVersion: PROTECTED_ENVELOPE_SCHEMA };
      context.releaseLock();
    }
    if (!("indexedDB" in globalThis)) return;
    const records = await allRecords();
    const retainedIds = new Set(retainedProtectedRecords(records, now).map(({ localRecordId }) => localRecordId));
    await deleteRecords(records.filter(({ localRecordId }) => !retainedIds.has(localRecordId)).map(({ localRecordId }) => localRecordId));
  } finally { protectedAuthoritySettlements -= 1; }
}

export function evictionOrder(records: ReadonlyArray<ProtectedClinicalRecord>, now = new Date(), excludedLocalRecordId?: string): ProtectedClinicalRecord[] {
  const candidates = records.filter((record) => record.localRecordId !== excludedLocalRecordId && record.synchronizedRevision >= record.ciphertextRevision);
  const expired = candidates.filter((record) => Date.parse(record.recoveryDeadline) <= now.getTime())
    .sort((left, right) => left.recoveryDeadline.localeCompare(right.recoveryDeadline));
  const expiredIds = new Set(expired.map((record) => record.localRecordId));
  return [...expired, ...candidates.filter((record) => !expiredIds.has(record.localRecordId)).sort((left, right) => left.updatedAt.localeCompare(right.updatedAt))];
}

function quotaError(error: unknown): boolean { return error instanceof DOMException && error.name === "QuotaExceededError"; }

async function storeWithPressureRecovery(record: ProtectedClinicalRecord): Promise<void> {
  try { await storeRecord(record); return; } catch (error) { if (!quotaError(error)) throw error; }
  for (const candidate of evictionOrder(await allRecords(), new Date(), record.localRecordId)) {
    await deleteRecords([candidate.localRecordId]);
    try { await storeRecord(record); return; } catch (error) { if (!quotaError(error)) throw error; }
  }
  throw new DOMException("Protected storage quota is exhausted; unsynchronized ciphertext was retained", "QuotaExceededError");
}

/** Removes expired ciphertext and its opaque metadata without loading a key or decrypting. */
export async function deleteExpiredProtectedRecords(now = new Date()): Promise<number> {
  if (!("indexedDB" in globalThis)) return 0;
  const database = await openDatabase();
  try {
    return await new Promise<number>((resolve, reject) => {
      let removed = 0;
      const transaction = database.transaction(PROTECTED_CLINICAL_STORE, "readwrite");
      const request = transaction.objectStore(PROTECTED_CLINICAL_STORE).openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        const record = cursor.value as Partial<ProtectedClinicalRecord>;
        if (typeof record.recoveryDeadline !== "string" ||
            protectedRecordExpired(record as Pick<ProtectedClinicalRecord, "recoveryDeadline">, now)) {
          cursor.delete();
          removed += 1;
        }
        cursor.continue();
      };
      transaction.oncomplete = () => resolve(removed);
      transaction.onabort = () => reject(transaction.error ?? new Error("Protected clinical cleanup was aborted"));
      transaction.onerror = () => reject(transaction.error ?? new Error("Protected clinical cleanup failed"));
    });
  } finally {
    database.close();
  }
}

function ciphertextSha256(ciphertext: ArrayBuffer): Promise<string> {
  return crypto.subtle.digest("SHA-256", ciphertext).then((digest) =>
    [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join(""));
}

async function updateRecordDeadline(localRecordId: string, ciphertextRevision: number, recoveryDeadline: string, isCurrent: () => boolean): Promise<void> {
  const database = await openDatabase();
  try {
    const transaction = database.transaction(PROTECTED_CLINICAL_STORE, "readwrite", { durability: "strict" });
    const store = transaction.objectStore(PROTECTED_CLINICAL_STORE);
    const current = await requestResult(store.get(localRecordId)) as ProtectedClinicalRecord | undefined;
    if (isCurrent() && current?.ciphertextRevision === ciphertextRevision) store.put({ ...current, recoveryDeadline });
    await transactionComplete(transaction);
  } finally { database.close(); }
}

async function recordForRecoveryHandle(recoveryHandle: string): Promise<ProtectedClinicalRecord | null> {
  return (await allRecords()).find((record) => record.recoveryHandle === recoveryHandle && (record.nativeScope === nativeStorageScope() || record.nativeScope === undefined)) ?? null;
}

export async function encryptProtectedPayload(
  key: CryptoKey,
  recoveryHandle: string,
  ciphertextRevision: number,
  payload: unknown,
): Promise<Pick<ProtectedClinicalRecord, "nonce" | "ciphertext">> {
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce, additionalData: associatedData(recoveryHandle, ciphertextRevision), tagLength: 128 }, key, new TextEncoder().encode(JSON.stringify(payload)));
  return { nonce: nonce.buffer.slice(0), ciphertext };
}

export async function decryptProtectedPayload(key: CryptoKey, record: Pick<ProtectedClinicalRecord, "schemaVersion" | "recoveryHandle" | "ciphertextRevision" | "nonce" | "ciphertext">): Promise<unknown> {
  if (record.schemaVersion !== PROTECTED_ENVELOPE_SCHEMA) throw new Error("Unsupported protected envelope schema");
  const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv: record.nonce, additionalData: associatedData(record.recoveryHandle, record.ciphertextRevision), tagLength: 128 }, key, record.ciphertext);
  return JSON.parse(new TextDecoder().decode(plaintext)) as unknown;
}

export type ProtectedRecordRestoreResult<T> = { readonly status: "ready"; readonly payload: T } | { readonly status: "locked" | "incompatible"; readonly reason: string };

/** Authentication and compatibility checks are read-only: the original ciphertext stays at its key. */
export async function restoreProtectedRecord<T>(key: CryptoKey, record: ProtectedClinicalRecord, expectedRecoveryHandle: string, accepts: (payload: unknown) => payload is T): Promise<ProtectedRecordRestoreResult<T>> {
  if (record.recoveryHandle !== expectedRecoveryHandle) return { status: "locked", reason: "The protected envelope does not belong to this report." };
  let payload: unknown;
  try { payload = await decryptProtectedPayload(key, record); }
  catch { return { status: "locked", reason: "Protected clinical data failed authentication and was not opened." }; }
  return accepts(payload)
    ? { status: "ready", payload }
    : { status: "incompatible", reason: "Protected clinical data was preserved in its original authenticated envelope." };
}

function cancelProtectedRequest<T>(request: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) { void request.catch(() => undefined); return Promise.reject(signal.reason); }
  return new Promise<T>((resolve, reject) => {
    const aborted = () => { signal.removeEventListener("abort", aborted); reject(signal.reason); };
    signal.addEventListener("abort", aborted, { once: true });
    request.then(value => { signal.removeEventListener("abort", aborted); resolve(value); },
      error => { signal.removeEventListener("abort", aborted); reject(error); });
  });
}

class ProtectedMetadataError extends Error {}
class ProtectedReceiptTransportError extends ProtectedMetadataError {}

async function persist(reportId: string, payload: ProtectedClinicalPayload): Promise<void> {
  const context = contexts.get(reportId);
  if (!context) return;
  const revision = context.revision + 1;
  // Derive sync metadata from this queued snapshot, not the mutable live
  // context: another update can arrive while encryption or its receipt awaits.
  const synchronizedRevision = payloadHasPendingWork(payload) ? context.synchronizedRevision : revision;
  let persistedPayload = payload;
  let encrypted = await encryptProtectedPayload(context.key, context.envelope.recoveryHandle, revision, persistedPayload);
  let record: ProtectedClinicalRecord = {
    localRecordId: context.localRecordId, ...(context.nativeScope ? { nativeScope: context.nativeScope } : {}), schemaVersion: PROTECTED_ENVELOPE_SCHEMA, algorithm: "AES-256-GCM",
    ...(context.checkpointScope === "browser" ? { checkpointScope: "browser" as const } : {}),
    recoveryHandle: context.envelope.recoveryHandle, recoveryDeadline: context.envelope.recoveryDeadline,
    ciphertextRevision: revision, synchronizedRevision: Math.min(synchronizedRevision, revision), updatedAt: new Date().toISOString(), ...encrypted,
  };
  try {
    await storeWithPressureRecovery(record);
  } catch (error) {
    if (!quotaError(error) || (!persistedPayload.eps && !persistedPayload.photoQueue?.some(({ note }) => note.persistenceState === "ready") &&
        !persistedPayload.audioQueue?.some(({ note }) => note.persistenceState === "ready"))) throw error;
    // Verified media and read-only EPS server copies may be sacrificed under
    // pressure. Pending commands and previews remain byte-for-byte intact.
    persistedPayload = { ...persistedPayload, eps: undefined,
      photoQueue: persistedPayload.photoQueue?.filter(({ note }) => note.persistenceState !== "ready"),
      audioQueue: persistedPayload.audioQueue?.filter(({ note }) => note.persistenceState !== "ready") };
    encrypted = await encryptProtectedPayload(context.key, context.envelope.recoveryHandle, revision, persistedPayload);
    record = { ...record, ...encrypted };
    await storeWithPressureRecovery(record);
    // The encrypted snapshot may predate concurrent draft/media writes. Evict
    // only disposable copies from the live payload, never replace newer work.
    context.payload = { ...context.payload,
      ...(sameJsonValue(context.payload.eps, payload.eps) ? { eps: undefined } : {}),
      photoQueue: context.payload.photoQueue?.filter(({ note }) => note.persistenceState !== "ready"),
      audioQueue: context.payload.audioQueue?.filter(({ note }) => note.persistenceState !== "ready") };
    queuePersist(reportId);
    publishPhotos(reportId);
    publishAudio(reportId);
  }

  // IndexedDB has committed this revision even if the following receipt fails.
  // Retrying must use a new revision, not overwrite authenticated ciphertext.
  context.revision = revision;
  // Metadata is tied to this exact committed ciphertext, never a fresh resume
  // encryption. Only the newest deferred revision needs a receipt/checkpoint.
  context.synchronizedRevision = Math.max(context.synchronizedRevision, synchronizedRevision);
  context.pendingMetadata = {
    revision, digest: await ciphertextSha256(encrypted.ciphertext), synchronizedRevision,
    preserveRecoveryDeadline: Boolean(context.recoveryInitialization && !payloadHasPendingWork(payload)),
    receiptRecorded: false,
  };
  context.recoveryInitialization = false;
  context.failure = null;
  if (!context.locking && protectedStorageStatus(reportId).mode !== "locked") publishStatus(reportId, writableStorageStatus(context));
  if (metadataNetworkAllowed()) {
    const waitForMetadata = () => whileMetadataForeground(drainProtectedMetadata(reportId, context));
    if (payload.photoPreview || payload.photoQueue?.some(({ note }) => note.persistenceState !== "ready")) {
      await timePhotoStage("photo-metadata", waitForMetadata);
    } else await waitForMetadata();
  }
}

function metadataNetworkAllowed(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine &&
    (typeof document === "undefined" || applicationVisible());
}

function metadataContextCurrent(reportId: string, context: RuntimeContext): boolean {
  return contexts.get(reportId) === context && !context.locking;
}

function metadataEligible(reportId: string, context: RuntimeContext): boolean {
  return metadataNetworkAllowed() && metadataContextCurrent(reportId, context) &&
    !protectedRecordExpired(context.envelope) && protectedStorageStatus(reportId).mode !== "locked";
}

/** Pause releases the local writer, while a request already sent may settle. */
function whileMetadataForeground(work: Promise<void>): Promise<void> {
  if (!metadataNetworkAllowed()) { void work.catch(() => undefined); return Promise.resolve(); }
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (failed = false, error?: unknown) => {
      if (settled) return;
      settled = true;
      window.removeEventListener(APPLICATION_FOREGROUND_EVENT, changed);
      window.removeEventListener("offline", changed);
      document.removeEventListener("visibilitychange", changed);
      if (failed) reject(error); else resolve();
    };
    const changed = () => { if (!metadataNetworkAllowed()) finish(); };
    window.addEventListener(APPLICATION_FOREGROUND_EVENT, changed);
    window.addEventListener("offline", changed);
    document.addEventListener("visibilitychange", changed);
    work.then(() => finish(), error => finish(true, error));
    changed();
  });
}

async function drainProtectedMetadata(reportId: string, context: RuntimeContext): Promise<void> {
  const running = context.metadataDrain;
  if (running) {
    await running.work;
    // A write can commit while an older drain is settling. Await its distinct
    // task, but do not hot-loop a checkpoint that just failed for this task.
    if (context.pendingMetadata && metadataEligible(reportId, context) &&
        (context.pendingMetadata !== running.lastTask || running.paused)) await drainProtectedMetadata(reportId, context);
    return;
  }
  if (!context.pendingMetadata || !metadataEligible(reportId, context)) return;
  const drain: ProtectedMetadataDrain = { work: Promise.resolve(), paused: false };
  const work = Promise.resolve().then(async () => {
    while (metadataEligible(reportId, context)) {
      const task = context.pendingMetadata;
      if (!task) break;
      drain.lastTask = task;
      if (!await registerProtectedMetadata(reportId, context, task)) break;
      // An old in-flight response must not clear a newer durable write.
      if (context.pendingMetadata === task) context.pendingMetadata = undefined;
    }
    drain.paused = !metadataNetworkAllowed();
  }).catch(error => { throw error instanceof ProtectedMetadataError ? error : new ProtectedMetadataError(error instanceof Error ? error.message : "Protected ciphertext receipt could not be recorded"); });
  drain.work = work;
  context.metadataDrain = drain;
  const settled = () => { if (context.metadataDrain === drain) context.metadataDrain = null; };
  void work.then(settled, error => {
    if (metadataContextCurrent(reportId, context) && (!context.failure || context.failure instanceof ProtectedMetadataError)) {
      context.failure = error;
      publishStatus(reportId, error instanceof ProtectedReceiptTransportError ? writableStorageStatus(context) : {
        mode: navigator.onLine ? "online-only" : "read-only",
        explanation: navigator.onLine
          ? "This browser cannot preserve offline changes. Server saves remain available while connected."
          : "Protected storage failed while offline. The current form is readable, but editing is paused until storage or connectivity recovers.",
      });
    }
    settled();
  });
  await work;
}

async function registerProtectedMetadata(reportId: string, context: RuntimeContext, task: ProtectedMetadataTask): Promise<boolean> {
  const current = () => metadataContextCurrent(reportId, context);
  if (!task.receiptRecorded) {
    const url = apiRequestUrl(`/api/reports/${reportId}/protected-ciphertext-receipt`);
    if (!url || !metadataEligible(reportId, context)) return false;
    const request = new AbortController(); context.receiptRequest = request;
    try {
      let response: Response;
      try {
        response = await cancelProtectedRequest(fetch(url, browserRequestInit({
          method: "POST", headers: { "content-type": "application/json", "x-csrf-token": context.csrfToken },
          body: JSON.stringify({ schemaVersion: 1, recoveryHandle: context.envelope.recoveryHandle,
            ...(context.checkpointScope === "browser" ? { localRecordId: context.localRecordId } : {}),
            ciphertextRevision: task.revision, ciphertextSha256: task.digest,
            ...(task.preserveRecoveryDeadline ? { preserveRecoveryDeadline: true } : {}) }),
          signal: request.signal,
        })), request.signal);
      } catch {
        if (!current() || request.signal.aborted) return false;
        throw new ProtectedReceiptTransportError("The committed protected revision is awaiting its server receipt");
      }
      if (!current() || request.signal.aborted) return false;
      if (applyProtectedAuthorityResponse(reportId, response)) throw new Error("Clinical authorization changed; protected editing is locked");
      if (response.status === 404 || response.status === 410) {
        contexts.delete(reportId); statuses.delete(reportId); context.releaseLock();
        await deleteRecords([context.localRecordId]);
        throw new Error("Protected report recovery is unavailable");
      }
      if (!response.ok) throw new Error("Protected ciphertext receipt could not be recorded");
      let receipt: ProtectedCiphertextReceipt;
      try { receipt = await cancelProtectedRequest(response.json(), request.signal) as ProtectedCiphertextReceipt; }
      catch (error) {
        if (!current() || request.signal.aborted) return false;
        if (!(error instanceof TypeError)) throw error;
        throw new ProtectedReceiptTransportError("The committed protected revision is awaiting its complete server receipt");
      }
      if (!current() || request.signal.aborted) return false;
      // A legitimate pre-pause acknowledgement can renew its ordinary policy
      // window; it cannot affect another context or initiate a paused checkpoint.
      await updateRecordDeadline(context.localRecordId, context.revision, receipt.recoveryDeadline, current);
      if (!current() || request.signal.aborted) return false;
      context.envelope = { ...context.envelope, recoveryDeadline: receipt.recoveryDeadline };
      task.receiptRecorded = true;
      if (context.failure instanceof ProtectedMetadataError) {
        context.failure = null;
        publishStatus(reportId, writableStorageStatus(context));
      }
    } finally { if (context.receiptRequest === request) context.receiptRequest = null; }
  }
  if (!current()) return false;
  if (context.pendingMetadata !== task) return true;
  if (task.synchronizedRevision >= task.revision) {
    if (!metadataEligible(reportId, context)) return false;
    return checkpointProtectedCiphertext(reportId, context, task);
  }
  return true;
}

async function checkpointProtectedCiphertext(reportId: string, context: RuntimeContext, task: ProtectedMetadataTask): Promise<boolean> {
  const url = apiRequestUrl(`/api/reports/${reportId}/protected-ciphertext-checkpoint`);
  const current = () => metadataContextCurrent(reportId, context);
  if (!url || !metadataEligible(reportId, context)) return false;
  const request = new AbortController(); context.checkpointRequest = request;
  try {
    const response = await cancelProtectedRequest(fetch(url, browserRequestInit({
      method: "POST", headers: { "content-type": "application/json", "x-csrf-token": context.csrfToken },
      body: JSON.stringify({ schemaVersion: 1, recoveryHandle: context.envelope.recoveryHandle,
        ...(context.checkpointScope === "browser" ? { localRecordId: context.localRecordId } : {}),
        ciphertextRevision: task.revision, ciphertextSha256: task.digest }),
      signal: request.signal,
    })), request.signal);
    if (!current() || request.signal.aborted) return false;
    if (applyProtectedAuthorityResponse(reportId, response)) return false;
    if (response.status === 409) publishStatus(reportId, { mode: "locked", explanation: "A newer synchronized protected revision exists. This tab is locked against rollback." });
    return response.ok;
  } catch { return false; /* The authenticated local ciphertext remains authoritative. */ }
  finally { if (context.checkpointRequest === request) context.checkpointRequest = null; }
}

function queuePersist(reportId: string): void {
  const context = contexts.get(reportId);
  if (!context) return;
  context.writer.request(structuredClone(context.payload));
}

function createProtectedWriter(reportId: string, context: RuntimeContext, persistedSnapshot?: ProtectedClinicalPayload): LatestProtectedWriteQueue<ProtectedClinicalPayload> {
  return new LatestProtectedWriteQueue<ProtectedClinicalPayload>(async (payload) => {
    try {
      await persist(reportId, payload);
    } catch (error) {
      context.failure = error instanceof Error ? error : new Error("Protected clinical persistence failed");
      if (contexts.get(reportId) === context && !context.locking) {
        publishStatus(reportId, error instanceof ProtectedReceiptTransportError ? writableStorageStatus(context) : {
          mode: navigator.onLine ? "online-only" : "read-only",
          explanation: navigator.onLine
            ? "This browser cannot preserve offline changes. Server saves remain available while connected."
            : "Protected storage failed while offline. The current form is readable, but editing is paused until storage or connectivity recovers.",
        });
      }
      throw context.failure;
    }
  }, sameJsonValue, persistedSnapshot);
}

export async function persistentStorageGranted(
  storage: Pick<StorageManager, "persist" | "persisted"> | undefined = typeof navigator === "undefined" ? undefined : navigator.storage,
): Promise<boolean> {
  if (!storage?.persisted || !storage.persist) return false;
  try {
    if (await storage.persisted()) return true;
    if (!(await storage.persist())) return false;
    return storage.persisted();
  } catch { return false; }
}

async function acquireEditLock(reportId: string): Promise<(() => void) | null> {
  if (!navigator.locks?.request) return null;
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  let announce!: (value: boolean) => void;
  const acquired = new Promise<boolean>((resolve) => { announce = resolve; });
  void navigator.locks.request(`open-triage:report:${reportId}`, { mode: "exclusive", ifAvailable: true }, async (lock) => {
    announce(lock !== null);
    if (lock) await held;
  });
  return (await acquired) ? release : null;
}

export function protectedStorageActive(reportId: string): boolean {
  const context = contexts.get(reportId);
  return Boolean(context && !context.locking && !protectedRecordExpired(context.envelope) && offlineEditingAvailable(protectedStorageStatus(reportId).mode));
}

/**
 * Applies a server authority decision without probing local ciphertext. A
 * denial drops the only readable key reference immediately and leaves the
 * opaque record to its existing recovery deadline.
 */
export function applyProtectedAuthorityResponse(reportId: string,
  response: Pick<Response, "status">): boolean {
  if (response.status !== 401 && response.status !== 403) return false;
  const context = contexts.get(reportId);
  if (!context) return true;
  context.locking = true;
  context.receiptRequest?.abort();
  context.checkpointRequest?.abort();
  contexts.delete(reportId);
  context.payload = { schemaVersion: PROTECTED_ENVELOPE_SCHEMA };
  context.releaseLock();
  publishStatus(reportId, {
    mode: "locked",
    explanation: "Clinical authorization changed. Protected work is locked until server access is restored before its existing deadline.",
  });
  return true;
}

export async function prepareProtectedReport(csrfToken: string, reportId: string,
  onRecovered?: (payload: RecoveredProtectedPayload) => void): Promise<boolean> {
  if (protectedAuthoritySettlements > 0) return false;
  return withProtectedAuthorityRequest((signal) => prepareProtectedReportWithAuthority(csrfToken, reportId, signal, onRecovered));
}

async function prepareProtectedReportWithAuthority(csrfToken: string, reportId: string, signal: AbortSignal,
  onRecovered?: (payload: RecoveredProtectedPayload) => void): Promise<boolean> {
  const generation = protectedAuthorityGeneration;
  if (browserRequestConfiguration().mode !== "server") return false;
  if (contexts.has(reportId)) return true;
  if (!("indexedDB" in globalThis) || !globalThis.crypto?.subtle || !navigator.locks?.request) {
    publishStatus(reportId, { mode: "online-only", explanation: "This browser does not provide the protected storage features required for offline editing. Online editing and server saves remain available." });
    return false;
  }
  const persistentStorage = await persistentStorageGranted();
  if (generation !== protectedAuthorityGeneration || signal.aborted) return false;
  const releaseLock = await acquireEditLock(reportId);
  if (generation !== protectedAuthorityGeneration || signal.aborted) { releaseLock?.(); return false; }
  if (!releaseLock) {
    publishStatus(reportId, { mode: "read-only", explanation: "This report is already open for editing in another browser tab." });
    return false;
  }
  let raw: Uint8Array | undefined;
  let activated = false;
  try {
    if (generation !== protectedAuthorityGeneration || signal.aborted) return false;
    const generated = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"]);
    raw = new Uint8Array(await crypto.subtle.exportKey("raw", generated));
    if (generation !== protectedAuthorityGeneration || signal.aborted) return false;
    const recoveryHandle = crypto.randomUUID();
    const url = apiRequestUrl(`/api/reports/${reportId}/protected-key-envelope`);
    if (!url) { raw.fill(0); releaseLock(); return false; }
    const response = await fetch(url, browserRequestInit({ signal, method: "POST", headers: { "content-type": "application/json", "x-csrf-token": csrfToken }, body: JSON.stringify({ schemaVersion: 1, recoveryHandle, reportKeyBase64: bytesToBase64(raw) }) }));
    if (generation !== protectedAuthorityGeneration || signal.aborted) return false;
    if (!response.ok) {
      raw.fill(0);
      if (response.status === 404 || response.status === 410) {
        // Recovery keys have an immutable deadline independent of the server
        // report. Keep the authorized server report usable without replacing
        // expired keys or enabling unprotected offline persistence.
        releaseLock();
        publishStatus(reportId, { mode: "online-only", explanation: "Protected offline storage is unavailable for this report; online editing and server saves remain available." });
        return false;
      }
      if (response.status === 409) {
        releaseLock();
        // Another browser can have opened the same assignment first. Adopt the
        // existing key through normal authorization instead of abandoning offline
        // storage or replacing that browser's encrypted work.
        const recovered = await recoverProtectedReport(csrfToken, reportId, { isCurrent: () => generation === protectedAuthorityGeneration && !signal.aborted });
        if (recovered) onRecovered?.(recovered);
        if (contexts.has(reportId)) return true;
        publishStatus(reportId, { mode: "online-only", explanation: "Protected report recovery is unavailable; connected server saves remain available." });
        return false;
      }
      throw new Error(response.status === 401 ? "Your shift session has ended." : "Protected offline storage could not be prepared.");
    }
    const envelope = await response.json() as ProtectedReportKeyEnvelope;
    const key = await crypto.subtle.importKey("raw", raw.buffer as ArrayBuffer, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
    raw.fill(0);
    if (generation !== protectedAuthorityGeneration) { releaseLock(); return false; }
    const context = { key, nativeScope: nativeStorageScope(), localRecordId: crypto.randomUUID(), checkpointScope: "report" as const, envelope, csrfToken,
      payload: { schemaVersion: PROTECTED_ENVELOPE_SCHEMA }, revision: 0, synchronizedRevision: 0,
      writer: undefined as unknown as LatestProtectedWriteQueue<ProtectedClinicalPayload>,
      metadataDrain: null,
      failure: null, locking: false, receiptRequest: null, checkpointRequest: null, releaseLock, persistentStorage } satisfies RuntimeContext;
    context.writer = createProtectedWriter(reportId, context);
    contexts.set(reportId, context);
    activated = true;
    publishStatus(reportId, writableStorageStatus(context));
    return true;
  } catch (error) {
    releaseLock();
    if (generation !== protectedAuthorityGeneration || signal.aborted) return false;
    if (error instanceof RetainedFormatError) throw error;
    publishStatus(reportId, { mode: "online-only", explanation: "Protected offline storage could not be prepared; connected server saves remain available." });
    throw error;
  } finally { raw?.fill(0); if (!activated) releaseLock(); }
}

export async function recoverProtectedReport(
  csrfToken: string,
  reportId: string,
  options: { readonly onNoRetainedWork?: () => void; readonly pendingHandles?: Set<string>;
    readonly isCurrent?: () => boolean } = {},
): Promise<RecoveredProtectedPayload | null> {
  if (protectedAuthoritySettlements > 0) return null;
  return withProtectedAuthorityRequest((signal) => recoverProtectedReportWithAuthority(csrfToken, reportId, options, signal));
}

async function recoverProtectedReportWithAuthority(csrfToken: string, reportId: string,
  options: { readonly onNoRetainedWork?: () => void; readonly pendingHandles?: Set<string>;
    readonly isCurrent?: () => boolean }, signal: AbortSignal): Promise<RecoveredProtectedPayload | null> {
  if (browserRequestConfiguration().mode !== "server" || contexts.has(reportId) ||
      !("indexedDB" in globalThis) || !globalThis.crypto?.subtle || !navigator.locks?.request) return null;
  const generation = protectedAuthorityGeneration;
  const current = () => generation === protectedAuthorityGeneration && !signal.aborted && options.isCurrent?.() !== false;
  const persistentStorage = await persistentStorageGranted();
  if (!current()) return null;
  const createUrl = apiRequestUrl(`/api/reports/${reportId}/recovery-grants`);
  if (!createUrl) return null;
  const grantResponse = await fetch(createUrl, browserRequestInit({
    signal, method: "POST",
    headers: { "content-type": "application/json", "x-csrf-token": csrfToken },
    body: JSON.stringify({ schemaVersion: 1, envelopeVersion: 1 }),
  }));
  if (!current()) return null;
  if (grantResponse.status === 404 || grantResponse.status === 410) {
    // Records deliberately contain no report identifier or other label. A
    // denial therefore cannot safely target ciphertext without either making
    // retained work enumerable or risking deletion of another pending report.
    // The server has destroyed access to the key; opaque bytes age out at the
    // immutable deadline.
    options.onNoRetainedWork?.();
    return null;
  }
  if (!grantResponse.ok) throw new Error(grantResponse.status === 401
    ? "Your shift session has ended." : "Protected report recovery is unavailable.");
  const grant = await grantResponse.json() as {
    schemaVersion: 1; envelopeVersion: 1; recoveryHandle: string; grant: string; expiresAt: string;
    reportStatus: "draft" | "signed";
  };
  if (options.pendingHandles && !options.pendingHandles.has(grant.recoveryHandle)) {
    options.onNoRetainedWork?.();
    return null;
  }
  const record = await recordForRecoveryHandle(grant.recoveryHandle);
  if (!current()) return null;
  if (record && (record.schemaVersion !== 1 || record.algorithm !== "AES-256-GCM")) incompatibleRetainedRecord(reportId);
  if (Date.parse(grant.expiresAt) <= Date.now() || record && protectedRecordExpired(record)) return null;
  if (!record && grant.reportStatus === "signed") {
    options.onNoRetainedWork?.();
    return null;
  }

  const releaseLock = await acquireEditLock(reportId);
  if (!releaseLock) {
    publishStatus(reportId, { mode: "read-only", explanation: "This report is already open for editing in another browser tab." });
    return null;
  }
  let activated = false;
  let raw: Uint8Array | undefined;
  try {

    const consumeUrl = apiRequestUrl(`/api/reports/${reportId}/recovery-grants/consume`);
    if (!consumeUrl) return null;
    const consumeResponse = await fetch(consumeUrl, browserRequestInit({
      signal, method: "POST",
      headers: { "content-type": "application/json", "x-csrf-token": csrfToken },
      body: JSON.stringify({ schemaVersion: 1, envelopeVersion: grant.envelopeVersion, grant: grant.grant }),
    }));
    if (!current()) return null;
    if (!consumeResponse.ok) throw new Error(consumeResponse.status === 401
      ? "Your shift session has ended." : "Protected report recovery is unavailable.");
    const recovered = await consumeResponse.json() as { reportKeyBase64: string; wrappingKeyVersion: number };
    raw = Uint8Array.from(atob(recovered.reportKeyBase64), (character) => character.charCodeAt(0));
    if (raw.byteLength !== 32) throw new Error("Protected report recovery is unavailable.");
    const key = await crypto.subtle.importKey("raw", raw.buffer as ArrayBuffer, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
    const payload = record ? await decryptProtectedPayload(key, record) : { schemaVersion: 1 };
    if (!payload || typeof payload !== "object" || (payload as { schemaVersion?: unknown }).schemaVersion !== 1) incompatibleRetainedRecord(reportId);
    const protectedPayload = payload as RecoveredProtectedPayload;
    const recoveredReportId = (protectedPayload.report as { report?: { id?: unknown } } | undefined)?.report?.id;
    if (recoveredReportId !== undefined && recoveredReportId !== reportId) {
      throw new Error("Protected report recovery is unavailable.");
    }
    if (!current()) return null;
    const context = {
      key,
      localRecordId: record?.localRecordId ?? crypto.randomUUID(),
      nativeScope: nativeStorageScope(),
      checkpointScope: record?.checkpointScope === "browser" || !record ? "browser" as const : "report" as const,
      envelope: { schemaVersion: 1, recoveryHandle: grant.recoveryHandle,
        recoveryDeadline: record?.recoveryDeadline ?? grant.expiresAt, wrappingKeyVersion: recovered.wrappingKeyVersion },
      csrfToken,
      releaseLock,
      payload: protectedPayload,
      revision: record?.ciphertextRevision ?? 0,
      synchronizedRevision: record?.synchronizedRevision ?? 0,
      writer: undefined as unknown as LatestProtectedWriteQueue<ProtectedClinicalPayload>,
      metadataDrain: null,
      failure: null,
      locking: false,
      receiptRequest: null,
      checkpointRequest: null,
      persistentStorage,
      recoveryInitialization: !record,
    } satisfies RuntimeContext;
    if (!current()) return null;
    context.writer = createProtectedWriter(reportId, context, context.payload);
    contexts.set(reportId, context);
    activated = true;
    publishPhotos(reportId);
    publishAudio(reportId);
    publishStatus(reportId, grant.reportStatus === "signed"
      ? { mode: "locked", explanation: "This report was completed elsewhere. Pending work will be submitted as a late-work audit note." }
      : writableStorageStatus({ persistentStorage }));
    options.pendingHandles?.delete(grant.recoveryHandle);
    return record ? protectedPayload : null;
  } finally {
    raw?.fill(0);
    if (!activated) releaseLock();
  }
}

export function updateProtectedReport(reportId: string, report: unknown): void {
  const context = contexts.get(reportId);
  if (!context) return;
  context.payload = { ...context.payload, report };
  queuePersist(reportId);
}

export function updateProtectedShellState(reportId: string, shellState: unknown): void {
  const context = contexts.get(reportId);
  if (!context) return;
  context.payload = { ...context.payload, shellState };
  queuePersist(reportId);
}

export function protectedShellState(reportId: string): unknown { return contexts.get(reportId)?.payload.shellState; }

export async function flushProtectedReport(reportId: string, options: { readonly retryFailed?: boolean } = {}): Promise<void> {
  const context = contexts.get(reportId);
  if (options.retryFailed) await context?.writer.flushLatest();
  else await context?.writer.flush();
  if (context && metadataEligible(reportId, context)) await whileMetadataForeground(drainProtectedMetadata(reportId, context));
  if (context?.failure) throw context.failure;
}

export async function holdProtectedReportForCompletion(reportId: string): Promise<() => void> {
  const context = contexts.get(reportId);
  if (!context) return () => undefined;
  const release = await context.writer.holdAfterFlush();
  try {
    const authorized = () => metadataContextCurrent(reportId, context) && !protectedRecordExpired(context.envelope) && protectedStorageStatus(reportId).mode !== "locked";
    if (!authorized()) throw new ProtectedMetadataError("Clinical authorization changed; protected editing is locked");
    if (context.pendingMetadata) {
      if (!metadataEligible(reportId, context)) throw new ProtectedReceiptTransportError("Protected ciphertext is awaiting foreground confirmation");
      await whileMetadataForeground(drainProtectedMetadata(reportId, context));
      if (!metadataNetworkAllowed() || context.pendingMetadata && !context.pendingMetadata.receiptRecorded) {
        throw new ProtectedReceiptTransportError("Protected ciphertext is awaiting foreground confirmation");
      }
    }
    if (!authorized()) throw new ProtectedMetadataError("Clinical authorization changed; protected editing is locked");
    if (context.failure) throw context.failure;
    return release;
  } catch (error) {
    release();
    throw error;
  }
}

export function removeProtectedReport(reportId: string): void {
  const context = contexts.get(reportId);
  if (!context) return;
  contexts.delete(reportId);
  statuses.delete(reportId);
  publishPhotos(reportId);
  context.releaseLock();
  void context.writer.flush().catch(() => undefined).then(() => deleteRecords([context.localRecordId])).catch(() => undefined);
}

/** Locks editing immediately while retaining the key until queued late work is acknowledged. */
export function markProtectedReportCompleted(reportId: string): void {
  if (!contexts.has(reportId)) return;
  publishStatus(reportId, {
    mode: "locked",
    explanation: "This report was completed elsewhere. Pending work will be submitted as a late-work audit note.",
  });
}

export const LEGACY_CLINICAL_STORAGE_KEYS = ["open-triage:offline-reports-v1", "open-triage:standard-encounter-v1", "open-triage:standard-encounter-v1:recovery", "open-triage:adult-chest-pain-v2"] as const;

/** Rollout deliberately destroys unsupported plaintext clinical state instead of migrating it. */
export function deleteLegacyClinicalStorage(storage: Storage): void {
  const keys: string[] = [];
  for (let index = 0; index < storage.length; index += 1) { const key = storage.key(index); if (key) keys.push(key); }
  for (const key of keys) {
    if (LEGACY_CLINICAL_STORAGE_KEYS.includes(key as typeof LEGACY_CLINICAL_STORAGE_KEYS[number]) || key.startsWith("open-triage:standard-encounter-v1:report:") || key.startsWith("open-triage:report-sync-v1:")) storage.removeItem(key);
  }
}

function installProtectedCleanup(): void {
  if (!("indexedDB" in globalThis) || !("window" in globalThis)) return;
  const cleanup = () => void deleteExpiredProtectedRecords().catch(() => undefined);
  cleanup();
  window.addEventListener("online", cleanup);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") cleanup();
  });
  const timer = window.setInterval(cleanup, 15 * 60 * 1_000);
  window.addEventListener("pagehide", () => window.clearInterval(timer), { once: true });
  const resumeMetadata = () => {
    if (!metadataNetworkAllowed()) return;
    for (const [reportId, context] of contexts) {
      // Let pending local encryption settle before choosing its latest revision.
      void context.writer.flush().then(() => {
        if (metadataEligible(reportId, context)) return drainProtectedMetadata(reportId, context);
      }).catch(() => undefined);
    }
  };
  window.addEventListener(APPLICATION_FOREGROUND_EVENT, resumeMetadata);
  window.addEventListener("online", resumeMetadata);
  document.addEventListener("visibilitychange", resumeMetadata);
}

installProtectedCleanup();
