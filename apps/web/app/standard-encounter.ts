import { describeProcedure, PROCEDURES, validateProcedure, type ProcedureDraft, type ProcedureRecord } from "./procedure";
import { MEDICATIONS } from "./medication-catalog";
import { canonicalDecimal } from "./regional-format";
import { validateVitals } from "./vital-validation";
import { standardEncounterDefinition } from "./encounter-form-profile";
import { createBundledDefinitionProvider } from "./encounter-definition";
import type { ConfiguredEventType, EncounterDefinition, MedicationFieldId, VitalField as ConfiguredVitalField, VitalNullValue } from "./encounter-definition";
import type { CustomDataSet } from "./custom-data-elements";
import { effectiveDecisionSupportColour, type ClinicalDecisionSupportConfiguration, type ClinicalFormConfiguration, type DraftDecisionSupportAssessment,
  type EncounterDocument, type TriageColour } from "@open-triage/contracts";
import { chooseVitalOverride, legacyPulseRate, UNASSESSED_VITAL, vitalAssessmentWithFindings, vitalDecisionSupport, vitalRecordedLocalTime, withVitalDecisionSupport, withVitalMeasurementOffset } from "./vital-decision-support";
import syntheticEncounterDocument from "./data/synthetic-encounter-document.json";
import { loadEncounterDocument } from "./encounter-document";
import { encounterEvents, refreshFinalizedVital, removeCanonicalEvent, saveCanonicalEvent, vitalMeasurementValues } from "./canonical-events";
import { clearStationaryDemoData } from "./stationary-demo-data";
import { DEMO_FALLBACK_DATE } from "./demo-provenance";
import { getNemsisDataElement } from "./nemsis-data-model";
import type { FinalizedVitalDecisionSupport } from "./finalized-vital-decision-support";
import { vitalDraftMeasurementInstant } from "./vital-measurement";
import { provisionalVitalReadings, vitalReadingHistory, type VitalReadingHistory, vitalDecisionSnapshot, withCarriedVitalDecisions, type VitalDecisionEdits, type VitalDecisionSnapshot } from "./vital-carry-forward";

export type ShellView = "timeline" | "checklist" | "review";

export type EncounterEvent = {
  readonly id: string;
  readonly date?: string;
  readonly time: string;
  /** Original offset-aware lexical timestamp when projected from the canonical document. */
  readonly dateTime?: string;
  readonly kind: "care" | "transport" | "alert" | "note" | "procedure" | "medication" | "document";
  readonly title: string;
  readonly detail: string;
  readonly reference: string;
  readonly visitorEntered?: true;
  readonly procedure?: ProcedureRecord;
  readonly medication?: MedicationAdministration;
  readonly vitals?: VitalValues;
  readonly decisionSupport?: FinalizedVitalDecisionSupport;
};

export type VitalField = ConfiguredVitalField;
export type NullValue = "" | VitalNullValue;
export type VitalValues = Record<VitalField, string> & { readonly nullValues: Partial<Record<VitalField, NullValue>> };
export type VitalDraft = { readonly id: string; readonly date: string; readonly time: string; readonly dateTime?: string; readonly values: VitalValues; readonly isNew: boolean; readonly decisionSupport?: DraftDecisionSupportAssessment; readonly recordedLocalTime?: string; readonly additionalMeasurements?: Readonly<Record<string, string>>;
  readonly previousReadings?: VitalReadingHistory;
  readonly readingTimeZone?: string | null;
  readonly enteredReadings?: Readonly<Record<string, true>>;
  readonly carryForward?: { readonly snapshot: VitalDecisionSnapshot; readonly timeZone: string | null; readonly edits?: VitalDecisionEdits };
};

export type Encounter = {
  readonly definitionId: string;
  readonly definitionVersion: number;
  readonly synthetic: true;
  readonly document: EncounterDocument;
  /** Namespaced NEMSIS custom results. Unknown compatible entries are deliberately retained by persistence. */
  readonly customData?: CustomDataSet;
};

export const encounterDefinitionProvider = createBundledDefinitionProvider([standardEncounterDefinition]);
export const bundledEncounterDefinition = encounterDefinitionProvider.get("standard-encounter-v1");
const bundledVitals = bundledEncounterDefinition.events.vitals;
export const mobileEncounterDefinition: EncounterDefinition = {
  ...bundledEncounterDefinition,
  events: { ...bundledEncounterDefinition.events, vitals: {
    ...bundledVitals,
    fields: bundledVitals.fields.filter(({ id }) => id !== "gcs"),
    summary: bundledVitals.summary.filter(({ fields }) => !fields.includes("gcs")),
  } },
};

// Fixed usability-test fixture. Everything here is fictional and loaded
// automatically; this module is never a destination for real patient data.
export function createSyntheticEncounter(definition: EncounterDefinition): Encounter {
  const document = loadEncounterDocument({
    ...structuredClone(syntheticEncounterDocument),
    formProfile: { id: definition.id, version: String(definition.version) },
  }, { formProfiles: { [definition.id]: [String(definition.version)] } });
  return {
    definitionId: definition.id,
    definitionVersion: definition.version,
    synthetic: true,
    document,
  };
}

export const syntheticEncounter: Encounter = createSyntheticEncounter(bundledEncounterDefinition);

export type NoteDraft = { readonly id: string; readonly date: string; readonly time: string; readonly dateTime?: string; readonly summary: string; readonly isNew: boolean };
export type MedicationAdministration = {
  readonly medicationCode: string;
  readonly codeType: "RxNorm" | "SNOMED-CT";
  readonly label: string;
  readonly dose: string;
  readonly unit: string;
  readonly route: string;
  readonly response: string;
  readonly warningAcknowledged: boolean;
};
export type MedicationDraft = MedicationAdministration & { readonly id: string; readonly date: string; readonly time: string; readonly dateTime?: string; readonly isNew: boolean };
export type MedicationField = keyof Pick<MedicationDraft, "date" | "time" | "medicationCode" | "codeType" | "label" | "dose" | "unit" | "route" | "response">;
export type ShellState = {
  readonly view: ShellView;
  readonly encounter: Encounter;
  readonly noteDraft: NoteDraft | null;
  readonly procedureDraft: ProcedureDraft | null;
  readonly vitalDraft: VitalDraft | null;
  readonly medicationDraft: MedicationDraft | null;
  readonly acknowledgedWarnings: ReadonlyArray<string>;
  readonly timeZone?: string | null;
};
export type ShellAction =
  | { readonly type: "clinical-time-selected"; readonly kind: "vitals" | "procedure" | "medication"; readonly date: string; readonly time: string; readonly dateTime?: string }
  | { readonly type: "time-zone-loaded"; readonly timeZone: string | null }
  | { readonly type: "view-selected"; readonly view: ShellView }
  | { readonly type: "document-opened"; readonly document: EncounterDocument }
  | { readonly type: "demo-populated"; readonly document: EncounterDocument }
  | { readonly type: "demo-cleared"; readonly configuration?: ClinicalFormConfiguration }
  | { readonly type: "note-started"; readonly id: string; readonly date?: string; readonly time: string }
  | { readonly type: "note-opened"; readonly id: string }
  | { readonly type: "note-draft-changed"; readonly field: "date" | "time" | "summary"; readonly value: string }
  | { readonly type: "note-cancelled" }
  | { readonly type: "note-removed" }
  | { readonly type: "note-saved" }
  | { readonly type: "review-opened" }
  | { readonly type: "review-finding-selected"; readonly id: string; readonly decisionSupport?: ClinicalDecisionSupportConfiguration }
  | { readonly type: "review-warning-acknowledged"; readonly id: string; readonly acknowledged: boolean }
  | { readonly type: "procedure-started"; readonly id: string; readonly date?: string; readonly time: string }
  | { readonly type: "procedure-opened"; readonly id: string }
  | { readonly type: "procedure-selected"; readonly code: string; readonly label?: string }
  | { readonly type: "procedure-draft-changed"; readonly field: "date" | "time" | "attempts" | "success" | "outcome"; readonly value: string }
  | { readonly type: "procedure-complication-toggled"; readonly code: string }
  | { readonly type: "procedure-warning-acknowledged"; readonly acknowledged: boolean }
  | { readonly type: "procedure-cancelled" }
  | { readonly type: "procedure-removed" }
  | { readonly type: "procedure-saved" }
  | { readonly type: "medication-started"; readonly id: string; readonly date?: string; readonly time: string }
  | { readonly type: "medication-opened"; readonly id: string }
  | { readonly type: "medication-selected"; readonly code: string; readonly codeType: MedicationAdministration["codeType"]; readonly label: string }
  | { readonly type: "medication-draft-changed"; readonly field: Exclude<MedicationField, "codeType">; readonly value: string }
  | { readonly type: "medication-warning-acknowledged"; readonly acknowledged: boolean }
  | { readonly type: "medication-cancelled" }
  | { readonly type: "medication-removed" }
  | { readonly type: "medication-saved" }
  | { readonly type: "vitals-started"; readonly id: string; readonly date?: string; readonly time: string; readonly decisionSupport?: ClinicalDecisionSupportConfiguration }
  | { readonly type: "vitals-opened"; readonly id: string; readonly decisionSupport?: ClinicalDecisionSupportConfiguration }
  | { readonly type: "vitals-time-changed"; readonly value: string }
  | { readonly type: "vitals-date-changed"; readonly value: string }
  | { readonly type: "vitals-value-changed"; readonly field: VitalField; readonly value: string }
  | { readonly type: "vitals-null-changed"; readonly field: VitalField; readonly value: NullValue }
  | { readonly type: "vitals-cancelled" }
  | { readonly type: "vitals-removed" }
  | { readonly type: "vitals-saved"; readonly existingDecisionSupport?: ClinicalDecisionSupportConfiguration; readonly decisionSupport?: ClinicalDecisionSupportConfiguration }
  | { readonly type: "vitals-scale-changed"; readonly value: string }
  | { readonly type: "vitals-observation-changed"; readonly key: string; readonly value: string }
  | { readonly type: "vitals-measurement-changed"; readonly elementId: string; readonly value: string }
  | { readonly type: "vitals-findings-changed"; readonly findings: import("@open-triage/contracts").DecisionSupportFindings }
  | { readonly type: "vitals-override-changed"; readonly decisionSupport?: ClinicalDecisionSupportConfiguration; readonly colour: TriageColour | null; readonly enteredBy: string; readonly enteredAt: string }
  | { readonly type: "state-restored"; readonly state: ShellState };

export const EMPTY_VITALS: VitalValues = { systolic: "", diastolic: "", heartRate: "", spo2: "", respiratoryRate: "", gcs: "", pain: "", nullValues: {} };
export function createInitialShellState(definition: EncounterDefinition): ShellState {
  return {
    view: "timeline",
    encounter: createSyntheticEncounter(definition),
    noteDraft: null,
    procedureDraft: null,
    vitalDraft: null,
    medicationDraft: null,
    acknowledgedWarnings: [],
  };
}

export const INITIAL_SHELL_STATE: ShellState = { ...createInitialShellState(bundledEncounterDefinition), encounter: syntheticEncounter };

export type MedicationValidationFinding = { readonly field: MedicationFieldId; readonly reference: string; readonly message: string };
export type MedicationValidation = {
  readonly errors: ReadonlyArray<string>;
  readonly warnings: ReadonlyArray<string>;
  readonly errorFindings: ReadonlyArray<MedicationValidationFinding>;
  readonly warningFindings: ReadonlyArray<MedicationValidationFinding>;
};

export function validateMedication(draft: MedicationDraft, definition: EncounterDefinition = bundledEncounterDefinition): MedicationValidation {
  const medication = definition.events.medication;
  const field = (id: MedicationFieldId) => medication.fields.find((candidate) => candidate.id === id)!;
  const errorFindings: MedicationValidationFinding[] = [];
  const warningFindings: MedicationValidationFinding[] = [];
  const withReference = (message: string, reference: string) => `${message.replace(/[.\s]+$/, "")} (${reference}).`;
  const error = (id: MedicationFieldId, message: string) => errorFindings.push({ field: id, reference: field(id).reference, message: withReference(message, field(id).reference) });
  const warning = (id: MedicationFieldId, message: string) => warningFindings.push({ field: id, reference: field(id).reference, message: withReference(message, field(id).reference) });
  if ((field("time").required || draft.time) && !/^([01]\d|2[0-3]):[0-5]\d$/.test(draft.time)) error("time", medication.validationMessages.invalidTime);
  const catalogMedication = MEDICATIONS.find((item) => item.code === draft.medicationCode && item.codeType === draft.codeType);
  if ((field("medication").required || draft.medicationCode) && !catalogMedication) error("medication", medication.validationMessages.invalidMedication);
  if ((field("dose").required || draft.dose) && (!draft.dose || canonicalDecimal(draft.dose) === null || Number(canonicalDecimal(draft.dose)) <= 0)) error("dose", medication.validationMessages.invalidDose);
  if ((field("unit").required || draft.unit) && !medication.doseUnits.includes(draft.unit)) error("unit", medication.validationMessages.invalidUnit);
  if ((field("route").required || draft.route) && !medication.routes.includes(draft.route)) error("route", medication.validationMessages.invalidRoute);
  if (!draft.response.trim() && field("response").warnWhenMissing) warning("response", medication.validationMessages.responseMissing);
  return { errors: errorFindings.map(({ message }) => message), warnings: warningFindings.map(({ message }) => message), errorFindings, warningFindings };
}

export type ReviewFinding = {
  readonly id: string;
  readonly severity: "error" | "warning";
  readonly eventType: ConfiguredEventType;
  readonly category: string;
  readonly title: string;
  readonly reference: string;
  readonly message: string;
  readonly target: {
    readonly eventId: string;
    /** Canonical location used by review navigation and audit output. */
    readonly groupId: string;
    readonly instanceId: string;
    readonly elementId: string;
    readonly vitalField?: VitalField;
  };
  readonly acknowledged: boolean;
};

export const MISSING_VITALS_FINDING_ID = "vital:missing-set:warning";

export function encounterEventPresentation(event: EncounterEvent, definition: EncounterDefinition = bundledEncounterDefinition): Pick<EncounterEvent, "title" | "reference"> {
  if (event.kind === "note") return { title: definition.events.note.labels.timelineTitle, reference: definition.events.note.references.summary };
  if (event.kind === "procedure" && event.procedure) return {
    title: event.procedure.label,
    reference: `${definition.events.procedure.references.procedure} · ${definition.events.procedure.terminology.codeSystem} ${event.procedure.code}`,
  };
  if (event.medication) {
    const medication = definition.events.medication;
    return {
      title: `${event.medication.label || medication.labels.medicationMissing}${event.medication.dose ? ` ${event.medication.dose}` : ""}${event.medication.unit ? ` ${event.medication.unit}` : ""}`,
      reference: `${medication.fields.find((field) => field.id === "medication")!.reference} · ${event.medication.codeType} ${event.medication.medicationCode}`,
    };
  }
  if (event.vitals) return { title: definition.events.vitals.labels.timelineTitle, reference: definition.events.vitals.references.group };
  return { title: event.title, reference: event.reference };
}

export function encounterEventDetail(event: EncounterEvent, definition: EncounterDefinition = bundledEncounterDefinition): string {
  if (event.procedure) return describeProcedure(event.procedure, definition.events.procedure);
  if (event.medication) {
    const medication = definition.events.medication;
    return `${event.medication.route || medication.labels.routeMissing}${event.medication.response ? ` · ${event.medication.response}` : ` · ${medication.labels.responseMissing}`}`;
  }
  return event.vitals ? vitalSummary(event.vitals, definition) : event.detail;
}

function eventFinding(
  state: ShellState,
  event: EncounterEvent,
  eventType: ConfiguredEventType,
  severity: ReviewFinding["severity"],
  category: ReviewFinding["category"],
  reference: string,
  message: string,
  index: number,
  recordAcknowledged = false,
  vitalField?: VitalField,
): ReviewFinding {
  const id = `${category.toLowerCase()}:${event.id}:${severity}:${index}:${message}`;
  const vitalGroupId = getNemsisDataElement(reference)?.groupPath.at(-1) ?? definitionGroup("vitals");
  const instances = state.encounter.document.groups.flatMap(({ instances }) => instances);
  const byId = new Map(instances.map((instance) => [instance.instanceId, instance]));
  const vitalInstance = vitalGroupId === definitionGroup("vitals") ? byId.get(event.id) : state.encounter.document.groups.find(({ id }) => id === vitalGroupId)?.instances.find((candidate) => {
    let parentId = candidate.parentInstanceId;
    while (parentId) {
      if (parentId === event.id) return true;
      parentId = byId.get(parentId)?.parentInstanceId;
    }
    return false;
  });
  const canonicalTarget = eventType === "vitals"
    ? { groupId: vitalGroupId, instanceId: vitalInstance?.instanceId ?? event.id, elementId: reference }
    : eventType === "medication"
      ? { groupId: definitionGroup("medication"), instanceId: event.id, elementId: reference }
      : eventType === "procedure"
        ? { groupId: definitionGroup("procedure"), instanceId: event.id, elementId: reference }
        : { groupId: definitionGroup("note"), instanceId: event.id, elementId: reference };
  return {
    id, severity, eventType, category, reference, message,
    title: `${event.time} · ${event.title}`,
    target: { eventId: event.id, ...canonicalTarget, ...(vitalField ? { vitalField } : {}) },
    acknowledged: severity === "warning" && (recordAcknowledged || state.acknowledgedWarnings.includes(id)),
  };
}

function definitionGroup(eventType: ConfiguredEventType): string {
  if (eventType === "vitals") return "eVitals.VitalGroup";
  if (eventType === "medication") return "eMedications.MedicationGroup";
  if (eventType === "procedure") return "eProcedures.ProcedureGroup";
  return "app:report-note";
}

/** Consolidates validation for timeline entries before signing. */
export function reviewEncounter(state: ShellState, definition: EncounterDefinition = bundledEncounterDefinition): ReadonlyArray<ReviewFinding> {
  const canonicalEvents = encounterEvents(state.encounter.document, definition, state.timeZone ?? null);
  const events = canonicalEvents.flatMap((event): ReadonlyArray<ReviewFinding> => {
    if (event.vitals) {
      const vitalDefinition = definition.events.vitals;
      const validation = validateVitals(event.time, event.vitals, definition);
      const presentedEvent = { ...event, ...encounterEventPresentation(event, definition), detail: encounterEventDetail(event, definition) };
      const errors = Object.entries(validation.errors).map(([field, message], index) => {
        const vitalField = field === "time" || field === "group" ? undefined : field as VitalField;
        const reference = vitalField ? vitalDefinition.fields.find(({ id }) => id === vitalField)?.reference : field === "time" ? vitalDefinition.references.time : vitalDefinition.references.group;
        return eventFinding(state, presentedEvent, "vitals", "error", vitalDefinition.labels.category, reference ?? vitalDefinition.references.group, message!, index, false, vitalField);
      });
      const warnings = Object.entries(validation.warnings).map(([field, message], index) =>
        eventFinding(state, presentedEvent, "vitals", "warning", vitalDefinition.labels.category, vitalDefinition.fields.find(({ id }) => id === field)?.reference ?? vitalDefinition.references.group, message!, index, false, field as VitalField));
      return [...errors, ...warnings];
    }
    if (event.medication) {
      const validation = validateMedication({ id: event.id, date: event.date ?? DEMO_FALLBACK_DATE, time: event.time, dateTime: event.dateTime, ...event.medication, isNew: false }, definition);
      const presentation = encounterEventPresentation(event, definition);
      return [
        ...validation.errorFindings.map((finding, index) => eventFinding(state, { ...event, ...presentation, detail: encounterEventDetail(event, definition) }, "medication", "error", definition.events.medication.labels.category, finding.reference, finding.message, index)),
        ...validation.warningFindings.map((finding, index) => eventFinding(state, { ...event, ...presentation, detail: encounterEventDetail(event, definition) }, "medication", "warning", definition.events.medication.labels.category, finding.reference, finding.message, index, event.medication!.warningAcknowledged)),
      ];
    }
    if (event.procedure) {
      const procedureDefinition = definition.events.procedure;
      const validation = validateProcedure({
        id: event.id, date: event.date ?? DEMO_FALLBACK_DATE, time: event.time, dateTime: event.dateTime, procedureCode: event.procedure.code, procedureLabel: event.procedure.label,
        attempts: String(event.procedure.attempts), success: event.procedure.success, outcome: event.procedure.outcome,
        complications: event.procedure.complications, warningAcknowledged: event.procedure.warningAcknowledged, isNew: false,
      }, procedureDefinition);
      const presentation = encounterEventPresentation(event, definition);
      const referenceFor = (message: string) => Object.values(procedureDefinition.references).find((reference) => message.startsWith(reference)) ?? procedureDefinition.references.complications;
      return [
        ...validation.errors.map((message, index) => eventFinding(state, { ...event, ...presentation }, "procedure", "error", procedureDefinition.labels.category, referenceFor(message), message, index)),
        ...validation.warnings.map((message, index) => eventFinding(state, { ...event, ...presentation }, "procedure", "warning", procedureDefinition.labels.category, procedureDefinition.references.complications, message, index, event.procedure!.warningAcknowledged)),
      ];
    }
    return [];
  });

  const allInstances = state.encounter.document.groups.flatMap(({ instances }) => instances);
  const vitalRoots = new Set(state.encounter.document.groups.find(({ id }) => id === "eVitals.VitalGroup")?.instances.map(({ instanceId }) => instanceId) ?? []);
  const belongsToVitalSet = (instanceId: string): boolean => {
    let current = allInstances.find((instance) => instance.instanceId === instanceId);
    while (current) {
      if (vitalRoots.has(current.instanceId)) return true;
      current = allInstances.find((instance) => instance.instanceId === current?.parentInstanceId);
    }
    return false;
  };
  const hasDocumentedVitalSet = allInstances.some((instance) => belongsToVitalSet(instance.instanceId)
    && instance.elements.some((element) => element.id !== "eVitals.01" && element.values.length > 0));
  const missingVitals: ReadonlyArray<ReviewFinding> = hasDocumentedVitalSet
    ? []
    : [{
        id: MISSING_VITALS_FINDING_ID,
        severity: "warning",
        eventType: "vitals",
        category: definition.events.vitals.labels.category,
        reference: definition.events.vitals.references.group,
        message: "At least one set of vital signs should be documented.",
        title: "No vital signs documented",
        target: {
          eventId: MISSING_VITALS_FINDING_ID,
          groupId: definition.events.vitals.references.group,
          instanceId: MISSING_VITALS_FINDING_ID,
          elementId: definition.events.vitals.references.group,
        },
        acknowledged: state.acknowledgedWarnings.includes(MISSING_VITALS_FINDING_ID),
      }];
  const findings = [...events, ...missingVitals];
  const typeOrder = new Map(definition.composition.review.eventTypeOrder.map((type, index) => [type, index]));
  return findings.map((finding, index) => ({ finding, index })).sort((a, b) =>
    (typeOrder.get(a.finding.eventType) ?? Number.MAX_SAFE_INTEGER) - (typeOrder.get(b.finding.eventType) ?? Number.MAX_SAFE_INTEGER) || a.index - b.index,
  ).map(({ finding }) => finding);
}

export function configuredEventType(event: EncounterEvent): ConfiguredEventType | null {
  if (event.vitals) return "vitals";
  if (event.medication) return "medication";
  if (event.procedure) return "procedure";
  if (event.kind === "note") return "note";
  return null;
}

export function vitalSummary(values: VitalValues, definition: EncounterDefinition = bundledEncounterDefinition): string {
  const config = definition.events.vitals;
  return config.summary.map((item) => {
    const hasDocumentedField = item.fields.some((field) => values[field] || values.nullValues?.[field]);
    if (!hasDocumentedField) return null;
    const rendered = item.fields.map((field) => values[field] || (values.nullValues?.[field] ? config.labels.absentSummary : "—"));
    return `${item.label} ${rendered.join(item.separator)}${item.unit}`;
  }).filter(Boolean).join(" · ");
}

export function transitionShell(state: ShellState, action: ShellAction, definition: EncounterDefinition = bundledEncounterDefinition): ShellState {
  const events = encounterEvents(state.encounter.document, definition, state.timeZone ?? null);
  switch (action.type) {
    case "clinical-time-selected": {
      const field = action.kind === "vitals" ? "vitalDraft" : action.kind === "procedure" ? "procedureDraft" : "medicationDraft";
      const draft = state[field];
      return draft ? { ...state, [field]: { ...draft, date: action.date, time: action.time, dateTime: action.dateTime, ...(field === "vitalDraft" ? { recordedLocalTime: undefined } : {}) } } : state;
    }
    case "time-zone-loaded":
      return { ...state, timeZone: action.timeZone };
    case "document-opened":
      return { ...state, encounter: { ...state.encounter, document: action.document } };
    case "demo-populated":
      return { ...state, encounter: { ...state.encounter, document: action.document } };
    case "demo-cleared":
      return { ...state, encounter: { ...state.encounter, document: clearStationaryDemoData(state.encounter.document, action.configuration) } };
    case "view-selected":
      return { ...state, view: action.view };
    case "review-opened":
      return { ...state, view: "review", noteDraft: null, procedureDraft: null, medicationDraft: null, vitalDraft: null };
    case "review-finding-selected": {
      const finding = reviewEncounter(state, definition).find((candidate) => candidate.id === action.id);
      if (!finding) return state;
      const eventId = finding.target.eventId;
      const event = events.find((candidate) => candidate.id === eventId);
      if (!event) return state;
      const opened = event.vitals
        ? transitionShell(state, { type: "vitals-opened", id: event.id, decisionSupport: action.decisionSupport }, definition)
        : event.kind === "medication"
          ? transitionShell(state, { type: "medication-opened", id: event.id }, definition)
          : event.kind === "procedure"
            ? transitionShell(state, { type: "procedure-opened", id: event.id }, definition)
            : transitionShell(state, { type: "note-opened", id: event.id }, definition);
      return { ...opened, view: "timeline" };
    }
    case "review-warning-acknowledged":
      return {
        ...state,
        acknowledgedWarnings: action.acknowledged
          ? [...new Set([...state.acknowledgedWarnings, action.id])]
          : state.acknowledgedWarnings.filter((id) => id !== action.id),
      };
    case "note-started":
      return { ...state, noteDraft: { id: action.id, date: action.date ?? DEMO_FALLBACK_DATE, time: action.time, summary: "", isNew: true } };
    case "note-opened": {
      const event = events.find((candidate) => candidate.id === action.id && candidate.kind === "note");
      return event ? { ...state, noteDraft: { id: event.id, date: event.date ?? DEMO_FALLBACK_DATE, time: event.time, dateTime: event.dateTime, summary: event.detail, isNew: false } } : state;
    }
    case "note-draft-changed":
      return state.noteDraft ? { ...state, noteDraft: { ...state.noteDraft, [action.field]: action.value } } : state;
    case "note-cancelled":
      return { ...state, noteDraft: null };
    case "note-removed":
      return state.noteDraft ? { ...state, noteDraft: null, encounter: { ...state.encounter, document: removeCanonicalEvent(state.encounter.document, state.noteDraft.id) } } : state;
    case "note-saved": {
      const draft = state.noteDraft;
      if (!draft) return state;
      const note: EncounterEvent = {
        id: draft.id,
        date: draft.date,
        time: draft.time.slice(0, 5),
        kind: "note",
        title: definition.events.note.labels.timelineTitle,
        detail: draft.summary.trim(),
        reference: definition.events.note.references.summary,
        visitorEntered: true,
      };
      return {
        ...state,
        view: "timeline",
        noteDraft: null,
        encounter: { ...state.encounter, document: saveCanonicalEvent(state.encounter.document, note, definition, state.timeZone ?? null) },
      };
    }
    case "procedure-started":
      return {
        ...state,
        procedureDraft: {
          id: action.id,
          date: action.date ?? DEMO_FALLBACK_DATE,
          time: action.time,
          procedureCode: "",
          procedureLabel: "",
          attempts: "",
          success: "",
          outcome: "",
          complications: [],
          warningAcknowledged: false,
          isNew: true,
        },
      };
    case "procedure-opened": {
      const event = events.find((candidate) => candidate.id === action.id && candidate.kind === "procedure");
      if (!event?.procedure) return state;
      return {
        ...state,
        procedureDraft: {
          id: event.id,
          date: event.date ?? DEMO_FALLBACK_DATE,
          time: event.time,
          dateTime: event.dateTime,
          procedureCode: event.procedure.code,
          procedureLabel: event.procedure.label,
          attempts: String(event.procedure.attempts),
          success: event.procedure.success,
          outcome: event.procedure.outcome,
          complications: event.procedure.complications,
          warningAcknowledged: event.procedure.warningAcknowledged,
          isNew: false,
        },
      };
    }
    case "procedure-selected": {
      const selected = definition.events.procedure.terminology.catalog === "eProcedures.03" ? PROCEDURES.find((procedure) => procedure.code === action.code) : undefined;
      return state.procedureDraft && (selected || action.code === "") ? {
        ...state,
        procedureDraft: {
          ...state.procedureDraft,
          procedureCode: selected?.code ?? "",
          procedureLabel: selected ? action.label ?? selected.label : "",
        },
      } : state;
    }
    case "procedure-draft-changed":
      return state.procedureDraft ? {
        ...state,
        procedureDraft: { ...state.procedureDraft, [action.field]: action.value, dateTime: action.field === "date" || action.field === "time" ? undefined : state.procedureDraft.dateTime, warningAcknowledged: false } as ProcedureDraft,
      } : state;
    case "procedure-complication-toggled": {
      if (!state.procedureDraft) return state;
      const selected = state.procedureDraft.complications.includes(action.code);
      return {
        ...state,
        procedureDraft: {
          ...state.procedureDraft,
          complications: selected
            ? state.procedureDraft.complications.filter((code) => code !== action.code)
            : [...state.procedureDraft.complications, action.code],
          warningAcknowledged: false,
        },
      };
    }
    case "procedure-warning-acknowledged":
      return state.procedureDraft ? {
        ...state,
        procedureDraft: { ...state.procedureDraft, warningAcknowledged: action.acknowledged },
      } : state;
    case "procedure-cancelled":
      return { ...state, procedureDraft: null };
    case "procedure-removed":
      return state.procedureDraft ? { ...state, procedureDraft: null, encounter: { ...state.encounter, document: removeCanonicalEvent(state.encounter.document, state.procedureDraft.id) } } : state;
    case "procedure-saved": {
      const draft = state.procedureDraft;
      if (!draft) return state;
      const procedure: ProcedureRecord = {
        code: draft.procedureCode,
        label: draft.procedureLabel || definition.events.procedure.labels.procedure,
        attempts: draft.attempts.trim() === "" ? "" : Number(draft.attempts) || 0,
        success: draft.success as ProcedureRecord["success"],
        outcome: draft.outcome as ProcedureRecord["outcome"],
        complications: draft.complications,
        warningAcknowledged: draft.warningAcknowledged,
      };
      const event: EncounterEvent = {
        id: draft.id,
        date: draft.date,
        time: draft.time,
        dateTime: draft.dateTime,
        kind: "procedure",
        title: procedure.label,
        detail: describeProcedure(procedure, definition.events.procedure),
        reference: `${definition.events.procedure.references.procedure} · ${definition.events.procedure.terminology.codeSystem} ${procedure.code}`,
        visitorEntered: true,
        procedure,
      };
      return {
        ...state,
        view: "timeline",
        procedureDraft: null,
        encounter: { ...state.encounter, document: saveCanonicalEvent(state.encounter.document, event, definition, state.timeZone ?? null) },
      };
    }
    case "medication-started":
      return {
        ...state,
        medicationDraft: { id: action.id, date: action.date ?? DEMO_FALLBACK_DATE, time: action.time, medicationCode: "", codeType: "RxNorm", label: "", dose: "", unit: "", route: "", response: "", warningAcknowledged: false, isNew: true },
      };
    case "medication-opened": {
      const event = events.find((candidate) => candidate.id === action.id && candidate.kind === "medication" && candidate.medication);
      return event?.medication ? { ...state, medicationDraft: { id: event.id, date: event.date ?? DEMO_FALLBACK_DATE, time: event.time, dateTime: event.dateTime, ...event.medication, isNew: false } } : state;
    }
    case "medication-selected":
      return state.medicationDraft ? { ...state, medicationDraft: { ...state.medicationDraft, medicationCode: action.code, codeType: action.codeType, label: action.label } } : state;
    case "medication-draft-changed":
      return state.medicationDraft ? { ...state, medicationDraft: { ...state.medicationDraft, [action.field]: action.value, dateTime: action.field === "date" || action.field === "time" ? undefined : state.medicationDraft.dateTime, warningAcknowledged: action.field === "response" ? false : state.medicationDraft.warningAcknowledged } } : state;
    case "medication-warning-acknowledged":
      return state.medicationDraft ? { ...state, medicationDraft: { ...state.medicationDraft, warningAcknowledged: action.acknowledged } } : state;
    case "medication-cancelled":
      return { ...state, medicationDraft: null };
    case "medication-removed":
      return state.medicationDraft ? { ...state, medicationDraft: null, encounter: { ...state.encounter, document: removeCanonicalEvent(state.encounter.document, state.medicationDraft.id) } } : state;
    case "medication-saved": {
      const draft = state.medicationDraft;
      if (!draft) return state;
      const administration: MedicationAdministration = {
        medicationCode: draft.medicationCode,
        codeType: draft.codeType,
        label: draft.label || definition.events.medication.labels.medicationMissing,
        dose: canonicalDecimal(draft.dose) ?? draft.dose.trim(),
        unit: draft.unit,
        route: draft.route,
        response: draft.response.trim(),
        warningAcknowledged: draft.warningAcknowledged,
      };
      const medicationEvent: EncounterEvent = {
        id: draft.id,
        date: draft.date,
        time: draft.time,
        dateTime: draft.dateTime,
        kind: "medication",
        title: "",
        detail: "",
        reference: "",
        visitorEntered: true,
        medication: administration,
      };
      const presentedMedicationEvent = { ...medicationEvent, ...encounterEventPresentation(medicationEvent, definition), detail: encounterEventDetail(medicationEvent, definition) };
      return { ...state, view: "timeline", medicationDraft: null, encounter: { ...state.encounter, document: saveCanonicalEvent(state.encounter.document, presentedMedicationEvent, definition, state.timeZone ?? null) } };
    }
    case "vitals-started":
      return { ...state, vitalDraft: { id: action.id, date: action.date ?? DEMO_FALLBACK_DATE, time: action.time,
        values: { ...EMPTY_VITALS, nullValues: {} }, isNew: true,
        readingTimeZone: state.timeZone ?? null,
        previousReadings: vitalReadingHistory(state.encounter.document, [
          ...definition.events.vitals.fields.map(field => field.reference),
          ...(action.decisionSupport ? additionalVitalInputs(action.decisionSupport, definition).map(input => input.element) : []),
        ], action.decisionSupport),
        ...(action.decisionSupport ? { carryForward: { snapshot: vitalDecisionSnapshot(state.encounter.document, action.decisionSupport),
          timeZone: state.timeZone ?? null } } : {}) } };
    case "vitals-opened": {
      const event = events.find((candidate) => candidate.id === action.id && candidate.vitals);
      if (!event?.vitals) return state;
      const config = action.decisionSupport;
      const instance = state.encounter.document.groups.find(({ id }) => id === definition.events.vitals.references.group)
        ?.instances.find(({ instanceId }) => instanceId === event.id);
      const additional = config && additionalVitalInputs(config, definition);
      return { ...state, vitalDraft: { id: event.id, date: event.date ?? DEMO_FALLBACK_DATE, time: event.time,
        dateTime: event.dateTime, values: { ...EMPTY_VITALS, ...event.vitals, nullValues: event.vitals.nullValues ?? {} },
        isNew: false, recordedLocalTime: vitalRecordedLocalTime(instance), ...(config ? { decisionSupport: vitalDecisionSupport(instance, config),
          ...(instance && additional ? { additionalMeasurements: vitalMeasurementValues(state.encounter.document, instance, additional.map(({ element }) => element)) } : {}) } : {}) } };
    }
    case "vitals-time-changed":
      return state.vitalDraft ? { ...state, vitalDraft: { ...state.vitalDraft, time: action.value, dateTime: undefined, recordedLocalTime: undefined } } : state;
    case "vitals-date-changed":
      return state.vitalDraft ? { ...state, vitalDraft: { ...state.vitalDraft, date: action.value, dateTime: undefined, recordedLocalTime: undefined } } : state;
    case "vitals-value-changed":
    case "vitals-null-changed": {
      const draft = state.vitalDraft;
      const field = definition.events.vitals.fields.find(field => field.id === action.field);
      if (!draft || !field) return state;
      return { ...state, vitalDraft: { ...draft,
        enteredReadings: { ...draft.enteredReadings, [field.reference]: true },
        values: { ...draft.values, [field.id]: action.type === "vitals-value-changed" ? action.value : "",
          nullValues: { ...draft.values.nullValues, [field.id]: action.type === "vitals-null-changed" ? action.value : "" } },
      } };
    }
    case "vitals-scale-changed":
      return state.vitalDraft ? { ...state, vitalDraft: editVitalDecision(state.vitalDraft, "scale", action.value) } : state;
    case "vitals-observation-changed": {
      if (!state.vitalDraft) return state;
      const assessment = state.vitalDraft.decisionSupport ?? UNASSESSED_VITAL;
      return { ...state, vitalDraft: { ...state.vitalDraft, enteredReadings: { ...state.vitalDraft.enteredReadings, [action.key]: true }, decisionSupport: {
        ...assessment, observations: { ...assessment.observations, [action.key]: action.value },
      } } };
    }
    case "vitals-measurement-changed":
      return state.vitalDraft ? { ...state, vitalDraft: { ...state.vitalDraft, enteredReadings: { ...state.vitalDraft.enteredReadings, [action.elementId]: true }, additionalMeasurements: {
        ...state.vitalDraft.additionalMeasurements, [action.elementId]: action.value,
      } } } : state;
    case "vitals-findings-changed":
      return state.vitalDraft ? { ...state, vitalDraft: editVitalDecision(state.vitalDraft, "findings", action.findings) } : state;
    case "vitals-override-changed": {
      if (!state.vitalDraft) return state;
      const assessment = vitalDraftDecisionSupport(state.vitalDraft, action.decisionSupport, definition);
      const selected = chooseVitalOverride(assessment, action.colour, action.enteredBy, action.enteredAt);
      return selected === assessment ? state : { ...state, vitalDraft: editVitalDecision(state.vitalDraft, "override", selected.override) };
    }
    case "vitals-cancelled":
      return { ...state, vitalDraft: null };
    case "vitals-removed":
      return state.vitalDraft ? { ...state, vitalDraft: null, encounter: { ...state.encounter, document: removeCanonicalEvent(state.encounter.document, state.vitalDraft.id) } } : state;
    case "vitals-saved": {
      const draft = state.vitalDraft;
      if (!draft) return state;
      const vitalDefinition = definition.events.vitals;
      const event: EncounterEvent = { id: draft.id, date: draft.date, time: draft.time, dateTime: draft.dateTime, kind: "care", title: vitalDefinition.labels.timelineTitle, detail: vitalSummary(draft.values, definition), reference: vitalDefinition.references.group, visitorEntered: true, vitals: draft.values };
      const configuration = action.decisionSupport;
      const assessment = vitalDraftDecisionSupport(draft, configuration, definition);
      if (configuration && !effectiveDecisionSupportColour(assessment.calculation, assessment.override?.colour)) return state;
      const additional = configuration ? Object.fromEntries(additionalVitalInputs(configuration, definition)
        .map(({ element }) => [element, canonicalDecimal(draft.additionalMeasurements?.[element] ?? "") ?? ""])) : undefined;
      let document = saveCanonicalEvent(state.encounter.document, event, definition, state.timeZone ?? null, additional);
      if (configuration) {
        document = { ...document, groups: document.groups.map((group) => group.id === configuration.definition.assessment.group
          ? { ...group, instances: group.instances.map((instance) => instance.instanceId === draft.id
            ? withVitalDecisionSupport(withVitalMeasurementOffset(instance, state.timeZone ?? null,
              !draft.recordedLocalTime), configuration, assessment) : instance) } : group) };
      } else if (action.existingDecisionSupport && !draft.isNew) {
        document = refreshFinalizedVital(document, draft.id, action.existingDecisionSupport, state.timeZone ?? null, !draft.recordedLocalTime);
      }
      return { ...state, view: "timeline", vitalDraft: null, encounter: { ...state.encounter, document } };
    }
    case "state-restored":
      return action.state.encounter.definitionId === definition.id && action.state.encounter.definitionVersion === definition.version
        ? { ...action.state, timeZone: state.timeZone ?? null, noteDraft: action.state.noteDraft ?? null, procedureDraft: action.state.procedureDraft ?? null, medicationDraft: action.state.medicationDraft ?? null, vitalDraft: restoreVitalDraft(action.state.vitalDraft), acknowledgedWarnings: action.state.acknowledgedWarnings ?? [] }
        : state;
    default:
      return state;
  }
}

function restoreVitalDraft(draft: VitalDraft | null): VitalDraft | null {
  const assessment = draft?.decisionSupport;
  if (!draft || !assessment?.observations || !Object.hasOwn(assessment.observations, "pulse")) return draft ?? null;
  const { pulse, ...observations } = assessment.observations;
  const values = draft.values.heartRate || draft.values.nullValues?.heartRate
    ? draft.values : { ...draft.values, heartRate: legacyPulseRate(pulse) };
  return { ...draft, values, decisionSupport: { ...assessment, observations } };
}

export function standardEncounterReducer(state: ShellState, action: ShellAction): ShellState {
  return transitionShell(state, action, bundledEncounterDefinition);
}

export function additionalVitalInputs(configuration: ClinicalDecisionSupportConfiguration, definition: EncounterDefinition) {
  const configured = new Set<string>(definition.events.vitals.fields.map(({ reference }) => reference));
  return Object.entries(configuration.definition.inputs).flatMap(([key, input]) =>
    "element" in input && !configured.has(input.element) ? [{ key, ...input }] : []);
}

function editVitalDecision<Field extends keyof VitalDecisionEdits>(draft: VitalDraft, field: Field,
  value: DraftDecisionSupportAssessment[Field]): VitalDraft {
  const carry = draft.carryForward;
  return { ...draft, decisionSupport: { ...(draft.decisionSupport ?? UNASSESSED_VITAL), [field]: value },
    ...(carry ? { carryForward: { ...carry, edits: { ...carry.edits, [field]: true } } } : {}) };
}

export function vitalDraftSuggestions(draft: VitalDraft | null) {
  return draft?.previousReadings ? provisionalVitalReadings(draft.previousReadings, draft.id,
    vitalDraftMeasurementInstant(draft, draft.readingTimeZone ?? null), draft.enteredReadings) : {};
}

export function vitalDraftDecisionSupport(draft: VitalDraft | null, configuration?: ClinicalDecisionSupportConfiguration,
  definition = bundledEncounterDefinition, suggestions?: Record<string, string>): DraftDecisionSupportAssessment {
  const entered = draft?.decisionSupport ?? UNASSESSED_VITAL;
  if (!draft || !configuration) return entered;
  const carry = draft.carryForward;
  const assessment = carry ? withCarriedVitalDecisions(entered, carry.snapshot, draft.id,
    vitalDraftMeasurementInstant(draft, carry.timeZone), carry.edits) : entered;
  const measurements = Object.fromEntries(definition.events.vitals.fields.map(({ id, reference }) => [reference, draft.values[id]]));
  const additional = Object.fromEntries(Object.entries(draft.additionalMeasurements ?? {}).flatMap(([element, value]) => {
    const canonical = canonicalDecimal(value);
    return canonical === null ? [] : [[element, Number(canonical)]];
  }));
  return vitalAssessmentWithFindings(assessment, configuration.definition, draft.recordedLocalTime ?? draft.time,
    { ...measurements, ...additional }, suggestions);
}
