"use client";
import { foregroundNetworkAllowed } from "./application-foreground";
import { useNativeForeground } from "../components/use-native-foreground";
import {SignedReportPdfPreview} from '../components/signed-report-pdf-preview';
import { useAndroidBack } from "../components/use-android-back";
import { confirmDiscardChanges } from "../components/unsaved-changes";

import { CosIssueSettings } from "../components/cos-issue-settings";
import { applyCosPatientComparison, cosIssueElement, cosIssueIsWarning } from "./cos-signing-actions";
import { getNemsisDataElement } from "./nemsis-data-model";
import type { CosPatientComparison, CosSigningIssue } from "@open-triage/contracts";
import { CosSigningStatus } from "../components/cos-signing-status";
import { PatientSummaryButton } from "../components/patient-summary";
import { ExceptionalValueMenu } from "../components/exceptional-value-menu";

import { DialogCancelButton, DialogRemoveButton } from "../components/documentation-dialog-buttons";
import { enabledMobileOptions, mobileDisplayDefinition } from "./mobile-localization";

import { useCallback, useEffect, useEffectEvent, useMemo, useReducer, useRef, useState, type ReactNode, type SyntheticEvent } from "react";
import {EpsOutgoingPreview} from '../components/eps-outgoing-preview';
import {EpsSigningCheckbox,EpsDeliveryStatus,useEpsSigningActivation,useSigningExportSelection} from '../components/eps-sign-export';
import { MedicationDialog } from "../components/medication-dialog";
import { resolveCatalogElementText } from "./catalog-localization";
import { provisionalVitalProps } from "../components/provisional-vital";
import { VitalDecisionSupport } from "../components/vital-decision-support";
import { VitalDecisionSupportScale, VitalDecisionSupportObservations } from "../components/vital-decision-support-scoring";
import { VitalDecisionSupportFindings } from "../components/vital-decision-support-findings";
import { VitalField as VitalEditorField, vitalPointsLabel } from "../components/vital-field";
import { decisionSupportScale, effectiveDecisionSupportColour, EMPTY_DECISION_SUPPORT_FINDINGS } from "@open-triage/contracts";
import { ProcedureDialog } from "../components/procedure-dialog";
import { QuickActionIcon } from "../components/quick-action-icon";
import { StationaryRecord } from "../components/stationary-record";
import { CustomTextFields } from "../components/custom-text-fields";
import { CustomCodedFields } from "../components/custom-coded-fields";
import { RepeatedCustomFields } from "../components/repeated-custom-fields";
import { CustomGroupFields } from "../components/custom-group-fields";
import { ChecklistFieldEditor } from "../components/checklist-field-editor";
import { checklistFieldTarget } from "./checklist-field-target";
import { formatClinicalDate, formatClinicalNumber, useRegionalFormat } from "./regional-format";
import { clinicalInstantParts, useAgencyTimeZone } from "./agency-time-zone";
import { TimePicker } from "../components/time-picker";
import { DialogValidationMessage } from "../components/dialog-validation-message";
import {
  INITIAL_SHELL_STATE,
  MISSING_VITALS_FINDING_ID,
  reviewEncounter,
  transitionShell,
  mobileEncounterDefinition,
  type ShellState,
  type ShellAction,
  vitalDraftDecisionSupport, vitalDraftSuggestions, additionalVitalInputs,
  type EncounterEvent,
  type ReviewFinding,
  type ShellView,
  type VitalField,
  bundledEncounterDefinition,
} from "./standard-encounter";
import { nullOptionsFor, validateVitals } from "./vital-validation";
import { localClinicalDate } from "./time-picker";
import { documentTimeline, incidentSummary, reportNumber } from "./incident-document";
import { encounterEvents } from "./canonical-events";
import { ClinicianSessionGate } from "../components/clinician-session-gate";
import {
  createReportTextNote,
  deleteReportTextNote,
  DraftSaveRejectedError,
  signDraftReport,
  readSigningStatus,
  readCosPatientComparison,
  type SigningStatus,
  type ActiveDraftReport,
  updateReportTextNote,
} from "./draft-report";
import { DEFAULT_IMAGE_MEDIA_LIMIT_BYTES, DEFAULT_REPORT_MEDIA_ALLOWANCE_BYTES, type ClinicianSession, type DispatchConflict, type DispatchConflictDisposition, type EncounterValue, type ReportAudioNote, type ReportNote, type ReportPhotoNote, type ReportTextNote } from "@open-triage/contracts";
import { sessionRequestToken } from "./clinician-session";
import { advanceCachedReportRevision, nextDraftChange } from "./offline-reports";
import type { PresentationMode } from "./presentation-mode";
import { useReportWorkspace } from "./report-workspace";
import { sameJsonValue } from "./json-values";
import { MediaReadInterruptedError } from "./media-response";
import { DEMO_CLEAR_EVENT, DEMO_POPULATE_EVENT } from "./demo-provenance";
import { populateSyntheticRecord } from "./populate-synthetic-record";
import { stationarySectionForGroup } from "./stationary-record";
import { groupReviewFindings } from "./review-presentation";
import { actionableStationaryFindings, stationaryReviewFindings, validateStationaryRecord, type StationaryValidationFinding } from "./stationary-validation";
import { stationarySigningBlockers } from "./stationary-signing";
import { repeatingDialogPath } from "./stationary-repeating-group";
import { canUseClinicalDemoDraftActions } from "./clinical-demo";
import { browserRequestConfiguration } from "./browser-api";
import { flushProtectedReport, hasPendingProtectedMedia, holdProtectedReportForCompletion, protectedAudioEntries, protectedPhotoEntries,
  subscribeProtectedAudio, subscribeProtectedPhotos, updateProtectedAudio, updateProtectedPhoto } from "./protected-clinical-storage";
import { completeReportTimeline, noteReadinessBlockers, REPORT_TEXT_NOTE_MAX_CHARACTERS, validateReportTextNote,
  type NoteReadinessBlocker } from "./report-text-notes";
import { ListRowAction } from "../components/list-row-action";
import { EncounterTimeline } from "../components/encounter-timeline";
import { compareVitalMeasurements, latestFinalizedVitalDecisionSupport } from "./finalized-vital-decision-support";
import { vitalDraftMeasurementInstant } from "./vital-measurement";
import { WestLevel } from "../components/west-level";
import { WorkspaceSidebar } from "../components/workspace-sidebar";
import { loadStationaryTimelineOpen, storeStationaryTimelineOpen } from "./stationary-timeline-preference";
import { PhotoNoteDialog } from "../components/photo-note";
import { AudioNoteDialog, cancelActiveAudioCapture, stopActiveAudio } from "../components/audio-note";
import { createReportPhotoNote, fetchReportPhoto } from "./report-photo-api";
import { createReportAudioNote, fetchReportAudio } from "./report-audio-api";
import { blobToBase64 } from "./report-audio-notes";
import { resolveMessage, type AgencyLanguage } from "./localization";

type SigningFinding = ReviewFinding | StationaryValidationFinding;
type TextNoteDraft = {
  readonly id: string;
  readonly capturedAt: string;
  readonly capturedUtcOffsetMinutes: number;
  readonly content: string;
  readonly author?: ReportTextNote["author"];
  readonly persistenceState?: ReportTextNote["persistenceState"];
  readonly isNew: boolean;
};

const tabs: ReadonlyArray<ShellView> = ["timeline", "checklist"];

function mergeProtectedMedia(notes: ReadonlyArray<ReportNote>, reportId: string): ReadonlyArray<ReportNote> {
  const local = [...protectedPhotoEntries(reportId), ...protectedAudioEntries(reportId)].map(({ note }) => note);
  const localIds = new Set(local.map(({ id }) => id));
  return [...local, ...notes.filter(({ id }) => !localIds.has(id))]
    .sort((left, right) => right.capturedAt.localeCompare(left.capturedAt) || right.id.localeCompare(left.id));
}

function localClinicalTime(zone: string | null = null): string {
  if (zone) return clinicalInstantParts(new Date(), zone)?.time ?? "";
  const now = new Date();
  return `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
}

function validationTimestampFor(document: unknown, clinicalForm: unknown): string {
  void document;
  void clinicalForm;
  return new Date().toISOString();
}

function EncounterWorkspace({ session, report, presentationMode, language, onSaveAndClose, onReportCompleted, onSessionEnded, onErrorStateChange }:  {
  readonly session: ClinicianSession;
  readonly report: ActiveDraftReport | null;
  readonly presentationMode: PresentationMode;
  readonly language: AgencyLanguage;
  readonly onSaveAndClose: () => void;
  readonly onReportCompleted: () => void;
  readonly onSessionEnded: () => void;
  readonly onErrorStateChange: (hasErrors: boolean) => void;
}) {
  const region = useRegionalFormat();
  const zone = useAgencyTimeZone();
  const encounterDefinition = presentationMode === "mobile" ? mobileEncounterDefinition : bundledEncounterDefinition;
  const [shell, dispatch] = useReducer((state: ShellState, action: ShellAction) =>
    transitionShell(state, action, encounterDefinition), INITIAL_SHELL_STATE);
  const t = (key: string, parameters?: Record<string, string | number>, count?: number) => resolveMessage(language, key, parameters, count);
  useEffect(() => { dispatch({ type: "time-zone-loaded", timeZone: zone }); }, [zone]);
  const [procedureSearch, setProcedureSearch] = useState("");
  const [openNullField, setOpenNullField] = useState<VitalField | null>(null);
  const [editingFinding, setEditingFinding] = useState<SigningFinding | null>(null);
  const [pinnedChecklistFinding, setPinnedChecklistFinding] = useState<StationaryValidationFinding | null>(null);
  const epsBinding=useEpsSigningActivation(report?.id,sessionRequestToken(session));
  const cosBinding=useEpsSigningActivation(report?.id,sessionRequestToken(session),'cos');
  const [exportEps,setExportEps]=useSigningExportSelection(epsBinding,report?.id,sessionRequestToken(session));
  const [exportCos,setExportCos]=useSigningExportSelection(cosBinding,report?.id,sessionRequestToken(session));
  const [signing, setSigning] = useState(false);
  const signingEpoch=useRef(0);
  const signingInFlight=useRef(false);
  const [cosEditor,setCosEditor]=useState<StationaryValidationFinding|null>(null);
  const [epsSettings,setEpsSettings]=useState(false);
  const [cosSettings,setCosSettings]=useState<'units'|'users'|'configuration'|null>(null);
  const comparisonDocument=useRef<string|null>(null);
  const currentCosDocument=useRef(shell.encounter.document);
  useEffect(()=>{currentCosDocument.current=shell.encounter.document;},[shell.encounter.document]);
  const [epsDelivery,setEpsDelivery]=useState<{reportId:string;value:SigningStatus['epsDelivery']}|null>(null);
  const [cosSigning,setCosSigning]=useState<SigningStatus|null>(null);
  const epsBusy=epsDelivery?.reportId===report?.id&&['prepared','pending'].includes(epsDelivery?.value?.state??'');
  const cosBusy=epsBusy||cosSigning?.status==='awaiting-cos'&&cosSigning.finding!=='draftChanged'&&(cosSigning.deliveryState==='pending'||['inFlight','contactStored'].includes(cosSigning.finding??''));
  const [cosAcknowledgement,setCosAcknowledgement]=useState<string|null>(null);
  const cosAcknowledgementKey=JSON.stringify([(cosSigning?.issues??cosSigning?.findings?.map(code=>({code}))??[]).filter(cosIssueIsWarning),shell.encounter.document]);
  const [signError, setSignError] = useState<string | null>(null);
  const [populateError, setPopulateError] = useState<string | null>(null);
  const [online, setOnline] = useState(true);
  const foreground = useNativeForeground();
  const [navigationMessage, setNavigationMessage] = useState<string | null>(null);
  const [reportNotes, setReportNotes] = useState<ReadonlyArray<ReportNote>>(report?.notes ?? []);
  const [textNoteDraft, setTextNoteDraft] = useState<TextNoteDraft | null>(null);
  const [photoDialog, setPhotoDialog] = useState<ReportPhotoNote | "new" | null>(null);
  const [photoExpectedRevision, setPhotoExpectedRevision] = useState(0);
  const [audioDialog, setAudioDialog] = useState<ReportAudioNote | "new" | null>(null);
  const [audioExpectedRevision, setAudioExpectedRevision] = useState(0);
  const [noteSaving, setNoteSaving] = useState(false);
  const [noteError, setNoteError] = useState<string | null>(null);
  const [confirmingNoteDelete, setConfirmingNoteDelete] = useState(false);
  const [noteStatusMessage, setNoteStatusMessage] = useState<string | null>(null);
  const [closeError, setCloseError] = useState(false);
  const closingReport = useRef(false);
  const workspaceMounted = useRef(true);
  useEffect(() => {
    workspaceMounted.current = true;
    return () => { workspaceMounted.current = false; };
  }, []);
  const [closePending, setClosePending] = useState(false);
  const [stationaryTimelineOpen, setStationaryTimelineOpen] = useState(false);
  const noteSummary = useRef<HTMLTextAreaElement>(null);
  const dialog = useRef<HTMLElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const timelineToggle = useRef<HTMLButtonElement>(null);
  const encounterHeader = useRef<HTMLElement>(null);
  useEffect(() => {
    if (presentationMode !== "stationary") return;
    const header = encounterHeader.current;
    const workspace = header?.closest<HTMLElement>(".app-shell");
    if (!header || !workspace) return;
    const measure = () => workspace.style.setProperty("--stationary-call-header-height", `${header.getBoundingClientRect().height}px`);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(header);
    return () => {
      observer.disconnect();
      workspace.style.removeProperty("--stationary-call-header-height");
    };
  }, [presentationMode]);
  const mediaUploadActive = useRef(false);
  const mediaRetryAt = useRef(0);
  const mediaRetryTimer = useRef<number | null>(null);
  const [photoQueueVersion, setPhotoQueueVersion] = useState(0);
  const [audioQueueVersion, setAudioQueueVersion] = useState(0);
  const deferMediaRetry = useCallback(() => {
    if (mediaRetryTimer.current !== null) return;
    mediaRetryAt.current = performance.now() + 1000;
    mediaRetryTimer.current = window.setTimeout(() => {
      mediaRetryTimer.current = null;
      mediaRetryAt.current = 0;
      setPhotoQueueVersion(version => version + 1);
      setAudioQueueVersion(version => version + 1);
    }, 1000);
  }, []);
  useEffect(() => () => { if (mediaRetryTimer.current !== null) window.clearTimeout(mediaRetryTimer.current); }, []);
  const encounter = shell.encounter;
  const incident = useMemo(() => incidentSummary(encounter.document), [encounter.document]);
  const pcrNumber = useMemo(() => reportNumber(encounter.document), [encounter.document]);
  const incidentEvents = useMemo(
    () => documentTimeline(encounter.document, zone),
    [encounter.document, zone],
  );
  const clinicalForm = report?.clinicalForm;
  const decisionSupport = presentationMode === "mobile" ? clinicalForm?.decisionSupport : undefined;
  const displayForm = clinicalForm && { ...clinicalForm, decisionSupport };
  const latestWestLevel = useMemo(() => latestFinalizedVitalDecisionSupport(encounter.document, decisionSupport),
    [encounter.document, decisionSupport]);
  const clinicalEvents = useMemo(() => encounterEvents(encounter.document, encounterDefinition, zone, decisionSupport),
    [encounter.document, encounterDefinition, zone, decisionSupport]);
  const timelineEvents = useMemo(() => completeReportTimeline(
    [...incidentEvents, ...clinicalEvents], reportNotes, zone,
  ), [incidentEvents, clinicalEvents, reportNotes, zone]);
  const noteDefinition = bundledEncounterDefinition.events.note;
  const catalogText = (elementId: string, kind: "label" | "description") => {
    const field = report?.clinicalForm?.catalogFields[elementId];
    return field ? resolveCatalogElementText(field, elementId, language, kind) : undefined;
  };
  const baseProcedure = bundledEncounterDefinition.events.procedure;
  const procedureCatalogChoices = report?.clinicalForm?.catalogFields["eProcedures.03"]?.codeChoices;
  const procedureDefinition = { ...baseProcedure,
    terminology: { ...baseProcedure.terminology,
      ...(procedureCatalogChoices ? { choices: procedureCatalogChoices.map((choice) => ({ code: choice.code,
        label: language === "sv" ? choice.localization?.sv?.label?.trim() || choice.label : choice.label,
        sourceLabel: choice.sourceLabel ?? choice.label, category: "" })) } : {}) },
    successOptions: enabledMobileOptions(baseProcedure.successOptions, "eProcedures.06", (option) => option.code, report?.clinicalForm).map((option) => ({ ...option,
      label: report?.clinicalForm?.catalogFields["eProcedures.06"]?.codeChoices?.find((choice) => choice.code === option.code)?.localization?.sv?.label && language === "sv"
        ? report.clinicalForm.catalogFields["eProcedures.06"].codeChoices!.find((choice) => choice.code === option.code)!.localization!.sv!.label! : option.label })),
    outcomeOptions: enabledMobileOptions(baseProcedure.outcomeOptions, "eProcedures.08", (option) => option.code, report?.clinicalForm).map((option) => ({ ...option,
      label: report?.clinicalForm?.catalogFields["eProcedures.08"]?.codeChoices?.find((choice) => choice.code === option.code)?.localization?.sv?.label && language === "sv"
        ? report.clinicalForm.catalogFields["eProcedures.08"].codeChoices!.find((choice) => choice.code === option.code)!.localization!.sv!.label! : option.label })),
    labels: { ...baseProcedure.labels,
    ...Object.fromEntries(Object.entries(baseProcedure.references).flatMap(([key, elementId]) => {
      const label = catalogText(elementId, "label");
      return label ? [[key, label]] : [];
    })) } };
  const medicationChoiceLabels = (elementId: string) => language === "sv"
    ? Object.fromEntries((report?.clinicalForm?.catalogFields[elementId]?.codeChoices ?? [])
      .filter((choice) => choice.localization?.sv?.label?.trim())
      .map((choice) => [choice.label, choice.localization!.sv!.label!])) : {};
  const medicationDefinition = { ...bundledEncounterDefinition.events.medication,
    doseUnitLabels: medicationChoiceLabels("eMedications.06"),
    routeLabels: medicationChoiceLabels("eMedications.04"),
    fields: bundledEncounterDefinition.events.medication.fields.map((field) => ({ ...field,
      label: catalogText(field.reference, "label") ?? field.label })) };
  const westOverrideRef = useRef<HTMLSelectElement>(null);
  const [westMissingColour, setWestMissingColour] = useState(false);
  const westDraft = vitalDraftDecisionSupport(shell.vitalDraft, decisionSupport, encounterDefinition);
  const suggestions = vitalDraftSuggestions(shell.vitalDraft);
  const newsPreview = vitalDraftDecisionSupport(shell.vitalDraft, decisionSupport, encounterDefinition, suggestions);
  const westEffectiveColour = effectiveDecisionSupportColour(westDraft.calculation, westDraft.override?.colour);
  const mobileWestEnabled = presentationMode === "mobile" && Boolean(decisionSupport);
  const { id: draftVitalId, date: draftVitalDate, time: draftVitalTime, dateTime: draftVitalDateTime } =
    (mobileWestEnabled ? shell.vitalDraft : null) ?? {};
  const draftVitalInstant = useMemo(() => draftVitalDate && draftVitalTime
    ? vitalDraftMeasurementInstant({ date: draftVitalDate, time: draftVitalTime, dateTime: draftVitalDateTime }, zone)
    : undefined, [draftVitalDate, draftVitalTime, draftVitalDateTime, zone]);
  const previewWestDraft = shell.view !== "review" && draftVitalId && draftVitalInstant &&
    (!latestWestLevel || compareVitalMeasurements({ instanceId: draftVitalId, measurementInstant: draftVitalInstant }, latestWestLevel) >= 0);
  const westFrameColour = mobileWestEnabled
    ? (previewWestDraft ? westEffectiveColour ?? "gray" : latestWestLevel?.colour)
    : undefined;
  const vitalDefinition = mobileDisplayDefinition(encounterDefinition, language, displayForm).events.vitals;
  const westPoints = newsPreview.calculation.physiology?.points;
  const westDefinition = decisionSupport?.definition;
  const activeWestScale = westDefinition && decisionSupportScale(westDefinition, westDraft.scale);
  const westScoreInputs = activeWestScale && westDefinition?.assessment.elements.newsScale.values[activeWestScale]?.tablesByInput;
  const westPointsByElement = new Map<string, number | null>();
  for (const key of Object.keys(westScoreInputs || {})) {
    const input = westDefinition?.inputs[key];
    if (!input || !("element" in input)) continue;
    westPointsByElement.set(input.element, westPoints?.[key] ?? null);
  }
  const displayDefinition = { ...bundledEncounterDefinition, events: { ...bundledEncounterDefinition.events,
    procedure: procedureDefinition, medication: medicationDefinition, vitals: vitalDefinition } };
  const fullReviewFindings = useMemo(() => reviewEncounter(shell), [shell]);
  const reviewFindings = useMemo(() => presentationMode === "mobile"
    ? reviewEncounter(shell, mobileEncounterDefinition) : fullReviewFindings, [shell, presentationMode, fullReviewFindings]);
  const validationEvaluationTimestamp = useMemo(() => validationTimestampFor(encounter.document, report?.clinicalForm),
    [encounter.document, report?.clinicalForm]);
  const stationaryFindings = useMemo(() => validateStationaryRecord(encounter.document, report?.clinicalForm,
    validationEvaluationTimestamp, language), [encounter.document, report?.clinicalForm, validationEvaluationTimestamp, language]);
  const configuredStationaryFindings: ReadonlyArray<SigningFinding> = useMemo(
    () => [...stationaryFindings.map((finding) => ({ ...finding,
      acknowledged: finding.severity === "warning" && shell.acknowledgedWarnings.includes(finding.id),
    })), ...stationaryReviewFindings(fullReviewFindings, report?.clinicalForm)],
    [report?.clinicalForm, fullReviewFindings, shell.acknowledgedWarnings, stationaryFindings],
  );
  const stationarySectionFindings = useMemo(() => configuredStationaryFindings.flatMap((finding) =>
    finding.severity === "information" ? [] : [{ severity: finding.severity, target: finding.target }]),
  [configuredStationaryFindings]);
  const mobileChecklistFindings: ReadonlyArray<SigningFinding> = useMemo(() => [...(report?.clinicalForm ? [] : reviewFindings),
    ...configuredStationaryFindings.filter((finding): finding is StationaryValidationFinding =>
      !("eventType" in finding) && finding.severity !== "information" && finding.target.groupId !== "eVitals.GlasgowScoreGroup" &&
      Boolean(checklistFieldTarget(finding, encounter.document, report?.clinicalForm)))],
  [reviewFindings, configuredStationaryFindings, encounter.document, report?.clinicalForm]);
  const displayMobileChecklistFindings = pinnedChecklistFinding && !mobileChecklistFindings.some(({ id }) => id === pinnedChecklistFinding.id)
    ? [...mobileChecklistFindings, pinnedChecklistFinding] : mobileChecklistFindings;
  const displayStationaryFindings = pinnedChecklistFinding && !configuredStationaryFindings.some(({ id }) => id === pinnedChecklistFinding.id)
    ? [...configuredStationaryFindings, pinnedChecklistFinding] : configuredStationaryFindings;
  const activeFindings: ReadonlyArray<SigningFinding> = presentationMode === "stationary" ? configuredStationaryFindings : mobileChecklistFindings;
  const reviewErrors = activeFindings.filter((finding) => finding.severity === "error");
  const reviewWarnings = activeFindings.filter((finding) => finding.severity === "warning");
  const completeErrors = configuredStationaryFindings.filter((finding) => finding.severity === "error");
  const completeWarnings = configuredStationaryFindings.filter((finding) => finding.severity === "warning");
  const updateReportNotes = useCallback((notes: ReadonlyArray<ReportNote>) => {
    const next = report ? mergeProtectedMedia(notes, report.id) : notes;
    setReportNotes((current) => sameJsonValue(current, next) ? current : next);
  }, [report]);
  const {
    restored, recoveryNotice, recoveryNoticeHeading, bestEffortNoticeInDemoBanner, syncStatus, syncFailure, retryFailedSave, revision: revisionRef, dispatchConflicts, dispatchCancellation,
    conflictError, editingBlocked, mediaPolicy, flushSave, refreshReport, completeReport: completeWorkspaceReport, resolveConflict,
  } = useReportWorkspace({
    session, report, presentationMode, shell, dispatch,
    validationErrorCount: completeErrors.length, online,
    onSessionEnded,
    onReportCompleted,
    onNotesChange: updateReportNotes,
  });
  useEffect(() => subscribeProtectedPhotos((reportId) => {
    if (reportId !== report?.id) return;
    setPhotoQueueVersion((version) => version + 1);
    setReportNotes((notes) => mergeProtectedMedia(notes, reportId));
  }), [report]);
  useEffect(() => subscribeProtectedAudio((reportId) => {
    if (reportId !== report?.id) return;
    setAudioQueueVersion((version) => version + 1);
    setReportNotes((notes) => mergeProtectedMedia(notes, reportId));
  }), [report]);
  useEffect(() => {
    queueMicrotask(() => {
      setPhotoDialog(null);
      setAudioDialog(null);
      stopActiveAudio();
      setReportNotes(report ? mergeProtectedMedia(report.notes ?? [], report.id) : []);
      setTextNoteDraft(null);
    });
  }, [report]);

  useEffect(() => {
    if (!report || !restored || !online || !foreground || mediaUploadActive.current || mediaRetryAt.current > performance.now()) return;
    const pending = protectedPhotoEntries(report.id).some(({ note }) => note.persistenceState !== "ready" && note.persistenceState !== "failed");
    if (!pending) return;
    let active = true;
    mediaUploadActive.current = true;
    void (async () => {
      try {
        await flushSave();
        while (active && navigator.onLine && foregroundNetworkAllowed()) {
          const entry = protectedPhotoEntries(report.id).find(({ note }) => note.persistenceState !== "ready" && note.persistenceState !== "failed");
          if (!entry) break;
          const attemptCommand = entry.attempted ? entry.command : {
            ...entry.command, expectedRevision: revisionRef.current,
          };
          await updateProtectedPhoto(report.id, entry.note.id, (current) => ({ ...current,
            command: attemptCommand, attempted: true,
            note: { ...current.note, persistenceState: "uploading" }, failure: undefined }));
          if (!foregroundNetworkAllowed()) break;
          try {
            const response = entry.serverRevision === undefined
              ? await createReportPhotoNote(sessionRequestToken(session), report.id, attemptCommand)
              : { revision: entry.serverRevision, note: { ...entry.note, persistenceState: "ready" as const } };
            revisionRef.current = Math.max(revisionRef.current, response.revision);
            advanceCachedReportRevision(window.localStorage, report.id, response.revision);
            await updateProtectedPhoto(report.id, entry.note.id, (current) => ({ ...current,
              serverRevision: response.revision, note: { ...response.note, persistenceState: "processing" } }));
            if (!foregroundNetworkAllowed()) break;
            const verified = await fetchReportPhoto(report.id, entry.note.id);
            const digest = [...new Uint8Array(await crypto.subtle.digest("SHA-256", await verified.arrayBuffer()))]
              .map((byte) => byte.toString(16).padStart(2, "0")).join("");
            if (verified.type !== "image/jpeg" || verified.size !== response.note.byteSize || digest !== response.note.sha256) {
              throw new Error("The server copy could not be verified.");
            }
            const verifiedBase64 = await blobToBase64(verified);
            await updateProtectedPhoto(report.id, entry.note.id, (current) => ({ ...current,
              verifiedBase64, note: { ...response.note, persistenceState: "ready" }, failure: undefined }));
            setReportNotes((notes) => mergeProtectedMedia([response.note, ...notes.filter(({ id }) => id !== response.note.id)], report.id));
          } catch (error) {
            const message = error instanceof Error ? error.message : "The photo upload failed.";
            const resumable = error instanceof MediaReadInterruptedError || message === "session" || !navigator.onLine || message.includes("connection") || message.includes("could not be opened");
            if (resumable) deferMediaRetry();
            await updateProtectedPhoto(report.id, entry.note.id, (current) => ({ ...current, failure: message,
              note: { ...current.note, persistenceState: resumable ? "saved-on-device" : "failed" } }));
            if (message === "session") onSessionEnded();
            break;
          }
        }
      } finally {
        mediaUploadActive.current = false;
        setPhotoQueueVersion((version) => version + 1);
        setAudioQueueVersion((version) => version + 1);
      }
    })();
    return () => { active = false; };
  }, [audioQueueVersion, deferMediaRetry, flushSave, foreground, onSessionEnded, online, photoQueueVersion, report, restored, revisionRef, session]);
  useEffect(() => {
    if (!report || !restored || !online || !foreground || mediaUploadActive.current || mediaRetryAt.current > performance.now()) return;
    const pending = protectedAudioEntries(report.id).some(({ note }) => note.persistenceState !== "ready" && note.persistenceState !== "failed");
    if (!pending) return;
    let active = true;
    mediaUploadActive.current = true;
    void (async () => {
      try {
        await flushSave();
        while (active && navigator.onLine && foregroundNetworkAllowed()) {
          const entry = protectedAudioEntries(report.id).find(({ note }) => note.persistenceState !== "ready" && note.persistenceState !== "failed");
          if (!entry) break;
          const attemptCommand = entry.attempted ? entry.command : { ...entry.command, expectedRevision: revisionRef.current };
          await updateProtectedAudio(report.id, entry.note.id, (current) => ({ ...current,
            command: attemptCommand, attempted: true,
            note: { ...current.note, persistenceState: "uploading" }, failure: undefined }));
          if (!foregroundNetworkAllowed()) break;
          try {
            const response = entry.serverRevision === undefined
              ? await createReportAudioNote(sessionRequestToken(session), report.id, attemptCommand)
              : { revision: entry.serverRevision, note: { ...entry.note, persistenceState: "ready" as const } };
            revisionRef.current = Math.max(revisionRef.current, response.revision);
            advanceCachedReportRevision(window.localStorage, report.id, response.revision);
            await updateProtectedAudio(report.id, entry.note.id, (current) => ({ ...current,
              serverRevision: response.revision, note: { ...response.note, persistenceState: "processing" } }));
            if (!foregroundNetworkAllowed()) break;
            const verified = await fetchReportAudio(report.id, entry.note.id);
            const digest = [...new Uint8Array(await crypto.subtle.digest("SHA-256", await verified.arrayBuffer()))]
              .map((byte) => byte.toString(16).padStart(2, "0")).join("");
            if (verified.type !== "audio/mp4" || verified.size !== response.note.byteSize || digest !== response.note.sha256) {
              throw new Error("The server audio copy could not be verified.");
            }
            await updateProtectedAudio(report.id, entry.note.id, (current) => ({ ...current,
              note: { ...response.note, persistenceState: "ready" }, failure: undefined }));
            setReportNotes((notes) => mergeProtectedMedia([response.note, ...notes.filter(({ id }) => id !== response.note.id)], report.id));
          } catch (error) {
            const message = error instanceof Error ? error.message : "The audio upload failed.";
            const resumable = error instanceof MediaReadInterruptedError || message === "session" || !navigator.onLine || message.includes("connection") || message.includes("could not be opened");
            if (resumable) deferMediaRetry();
            await updateProtectedAudio(report.id, entry.note.id, (current) => ({ ...current, failure: message,
              note: { ...current.note, persistenceState: resumable ? "saved-on-device" : "failed" } }));
            if (message === "session") onSessionEnded();
            break;
          }
        }
      } finally {
        mediaUploadActive.current = false;
        setPhotoQueueVersion((version) => version + 1);
        setAudioQueueVersion((version) => version + 1);
      }
    })();
    return () => { active = false; };
  }, [audioQueueVersion, deferMediaRetry, flushSave, foreground, onSessionEnded, online, photoQueueVersion, report, restored, revisionRef, session]);
  useEffect(() => {
    queueMicrotask(() => setStationaryTimelineOpen(loadStationaryTimelineOpen(window.localStorage, session.user.id)));
  }, [session.user.id]);
  useEffect(() => {
    onErrorStateChange(reviewErrors.length > 0 || Boolean((recoveryNotice && !bestEffortNoticeInDemoBanner) || signError || conflictError || populateError));
  }, [bestEffortNoticeInDemoBanner, conflictError, onErrorStateChange, recoveryNotice, reviewErrors.length, signError, populateError]);
  const validationClear = reviewErrors.length === 0 && reviewWarnings.length === 0;
  const eventValidationStatuses = useMemo(() => {
    const statuses = new Map<string, "warning" | "error">();
    for (const finding of reviewFindings) {
      if (finding.severity === "error" || !statuses.has(finding.target.eventId)) statuses.set(finding.target.eventId, finding.severity);
    }
    return statuses;
  }, [reviewFindings]);
  const unresolvedDispatchConflicts = dispatchConflicts.filter(({ disposition }) => disposition === null);
  const noteBlockers = useMemo(() => noteReadinessBlockers(reportNotes, language), [reportNotes, language]);
  const signingBlockers = stationarySigningBlockers({
    presentationMode, restored, online, syncStatus, errorCount: reviewErrors.length,
    warnings: reviewWarnings, unresolvedDispatchConflictCount: unresolvedDispatchConflicts.length,
    pendingMedia: noteBlockers.length > 0 || (report ? hasPendingProtectedMedia(report.id) : false),
  });
  const canFinish = signingBlockers.length === 0;
  const vitalDraftValidation = shell.vitalDraft ? validateVitals(shell.vitalDraft.time, shell.vitalDraft.values, encounterDefinition) : null;
  const editingVitalField = editingFinding && "vitalField" in editingFinding.target ? editingFinding.target.vitalField : undefined;
  const vitalFindingActive = !!(editingFinding && "eventType" in editingFinding && editingFinding.eventType === "vitals" && vitalDraftValidation && [...Object.values(vitalDraftValidation.errors), ...Object.values(vitalDraftValidation.warnings)].includes(editingFinding.message));
  const activeDialog = audioDialog ? "audio" : photoDialog ? "photo" : textNoteDraft ? "note" : shell.medicationDraft ? "medication" : shell.procedureDraft ? "procedure" : shell.vitalDraft ? "vitals" : null;
  const textNoteValidation = textNoteDraft ? validateReportTextNote(textNoteDraft.content, language) : null;
  const editingActionableFinding = editingFinding && editingFinding.severity !== "information"
    ? { severity: editingFinding.severity, message: editingFinding.message }
    : undefined;

  useEffect(() => {
    if (presentationMode === "mobile" && shell.view === "review") dispatch({ type: "view-selected", view: "timeline" });
  }, [presentationMode, shell.view]);

  useEffect(() => {
    const authorized = () => restored && !editingBlocked && canUseClinicalDemoDraftActions(report) && navigator.onLine &&
      browserRequestConfiguration().mode === "server" && session.capabilities?.includes("clinical:demo") === true;
    const populate = () => {
      if (!authorized()) return;
      try {
        if (!report?.clinicalForm) throw new Error("The report's pinned form is unavailable. Reopen the report and try again.");
        const document = populateSyntheticRecord(shell.encounter.document, report.clinicalForm);
        setPopulateError(null);
        dispatch({ type: "demo-populated", document });
      } catch (reason) {
        setPopulateError(reason instanceof Error ? reason.message : "Unable to populate the synthetic record.");
      }
    };
    const clear = () => { if (authorized()) { setPopulateError(null); dispatch({ type: "demo-cleared", configuration: report?.clinicalForm }); } };
    window.addEventListener(DEMO_POPULATE_EVENT, populate);
    window.addEventListener(DEMO_CLEAR_EVENT, clear);
    return () => {
      window.removeEventListener(DEMO_POPULATE_EVENT, populate);
      window.removeEventListener(DEMO_CLEAR_EVENT, clear);
    };
  }, [editingBlocked, report, restored, session.capabilities, shell.encounter.document]);

  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);

  const closeActiveDialog = useCallback(() => {
    if (activeDialog === "audio") { void cancelActiveAudioCapture().then(discarded => {
      if (discarded) { setAudioDialog(null); setNoteError(null); stopActiveAudio(); }
    }); }
    else if (activeDialog === "photo") { setPhotoDialog(null); setNoteError(null); }
    else if (activeDialog === "note") {
      setTextNoteDraft(null);
      setNoteError(null);
      setConfirmingNoteDelete(false);
    }
    else if (activeDialog === "medication") dispatch({ type: "medication-cancelled" });
    else if (activeDialog === "procedure") dispatch({ type: "procedure-cancelled" });
    else if (activeDialog === "vitals") {
      setOpenNullField(null);
      dispatch({ type: "vitals-cancelled" });
    }
  }, [activeDialog]);

  useEffect(() => {
    if (textNoteDraft) noteSummary.current?.focus();
  }, [textNoteDraft]);

  useEffect(() => {
    if (!activeDialog) {
      const trigger = returnFocus.current;
      if (trigger?.isConnected) trigger.focus();
      else if (presentationMode === "stationary" && stationaryTimelineOpen) timelineToggle.current?.focus();
      returnFocus.current = null;
      return;
    }

    returnFocus.current ??= document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const frame = window.requestAnimationFrame(() => {
      const target = dialog.current?.querySelector<HTMLElement>("[data-dialog-initial-focus]")
        ?? dialog.current?.querySelector<HTMLElement>("button, input, select, textarea");
      target?.focus();
    });
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (event.defaultPrevented) return;
        event.preventDefault();
        if (noteSaving) return;
        if (confirmingNoteDelete) {
          setConfirmingNoteDelete(false);
          return;
        }
        if ((event as KeyboardEvent & { androidBack?: boolean }).androidBack &&
          activeDialog !== "audio" && activeDialog !== "photo" && !confirmDiscardChanges(true)) return;
        closeActiveDialog();
        return;
      }
      if (event.key !== "Tab" || !dialog.current) return;
      const controls = [...dialog.current.querySelectorAll<HTMLElement>("button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex='-1'])")]
        .filter((control) => control.getClientRects().length > 0);
      if (!controls.length) return;
      const first = controls[0]!;
      const last = controls.at(-1)!;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      window.cancelAnimationFrame(frame);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [activeDialog, closeActiveDialog, confirmingNoteDelete, noteSaving, presentationMode, stationaryTimelineOpen]);

  function rememberTrigger(element: HTMLElement) {
    returnFocus.current = element;
  }

  function navigateToStationaryFinding(finding: SigningFinding) {
    dispatch({ type: "view-selected", view: "timeline" });
    const target = finding.target;
    window.requestAnimationFrame(() => {
      const section = stationarySectionForGroup(target.groupId);
      if (section) document.getElementById(section.hash)?.scrollIntoView({ block: "start" });
      const escape = (value: string) => CSS.escape(value);
      const instanceId = "groupInstanceId" in target ? target.groupInstanceId : target.instanceId;
      const focusTarget = () => {
        const dialogs = document.querySelectorAll<HTMLElement>("[role='dialog']");
        const group = document.querySelector<HTMLElement>(`[data-group-id="${escape(target.groupId)}"]`);
        const scope = dialogs.item(dialogs.length - 1) ?? group;
        const elementId = "fieldId" in target ? target.fieldId : target.elementId;
        const occurrenceId = "occurrenceId" in target ? target.occurrenceId : undefined;
        const occurrence = occurrenceId ? scope?.querySelector<HTMLElement>(`[data-occurrence-id="${escape(occurrenceId)}"]`) : null;
        const field = elementId ? scope?.querySelector<HTMLElement>(`[data-element-id="${escape(elementId)}"]`) : null;
        const destination = occurrence ?? field ?? scope;
        destination?.scrollIntoView({ block: "center" });
        (destination?.matches("button, input, select, textarea") ? destination : destination?.querySelector<HTMLElement>("button, input, select, textarea, [tabindex]"))?.focus();
        setNavigationMessage(t("mobile.openedForCorrection", { reference: finding.reference }));
      };
      const dialogPath = instanceId ? repeatingDialogPath(shell.encounter.document, target.groupId, instanceId) : [];
      const openDialog = (index: number) => {
        if (index >= dialogPath.length) return window.requestAnimationFrame(focusTarget);
        const step = dialogPath[index]!;
        const dialogs = document.querySelectorAll<HTMLElement>("[role='dialog']");
        const scope: ParentNode = dialogs.item(dialogs.length - 1) ?? document;
        const group = scope.querySelector<HTMLElement>(`[data-group-id="${escape(step.groupId)}"]`);
        const row = group?.querySelector<HTMLElement>(`[data-group-instance-id="${escape(step.instanceId)}"]`)?.closest("tr");
        const edit = row?.querySelector<HTMLButtonElement>("button.stationary-icon-action.edit, button");
        if (!edit) return focusTarget();
        edit.click();
        window.requestAnimationFrame(() => openDialog(index + 1));
      };
      if (dialogPath.length) openDialog(0);
      else {
        const group = document.querySelector<HTMLElement>(`[data-group-id="${escape(target.groupId)}"]`);
        if (!instanceId) group?.querySelector<HTMLButtonElement>(".stationary-group-add-controls button, button")?.click();
        window.requestAnimationFrame(focusTarget);
      }
    });
  }

  function editValidationFinding(finding: SigningFinding, trigger: HTMLElement) {
    rememberTrigger(trigger);
    setEditingFinding(finding);
    setOpenNullField(null);
    if (presentationMode === "stationary") {
      navigateToStationaryFinding(finding);
      return;
    }
    if (!("eventType" in finding)) return;
    setWestMissingColour(false);
    if (finding.id === MISSING_VITALS_FINDING_ID) {
      dispatch({ type: "view-selected", view: "timeline" });
      dispatch({ type: "vitals-started", id: crypto.randomUUID(), date: localClinicalDate(new Date(), zone), time: localClinicalTime(zone), decisionSupport });
      return;
    }
    dispatch({ type: "review-finding-selected", id: finding.id, decisionSupport });
  }

  function inlineChecklistEditor(finding: SigningFinding): ReactNode {
    if (editingBlocked || "eventType" in finding || !report?.clinicalForm ||
      !checklistFieldTarget(finding, encounter.document, report.clinicalForm)) return null;
    return <ChecklistFieldEditor key={finding.id} finding={finding} document={encounter.document}
      form={report.clinicalForm} language={language} disabled={editingBlocked}
      onMultiChoiceOpenChange={(open) => setPinnedChecklistFinding(open ? finding : null)}
      onDocumentChange={(document) => dispatch({ type: "document-opened", document })} />;
  }

  const cosPermissions = [
    ...(session.capabilities?.includes('settings:write') && session.capabilities.includes('settings:read') ? ['units','configuration'] : []),
    ...(session.capabilities?.includes('users:write') && session.capabilities.includes('users:read') ? ['users'] : []),
  ];
  async function compareCosPatientForDraft() {
    if (!report || !cosSigning?.deliveryId || syncStatus !== 'Saved' )
      throw Error('cosSigning.comparisonUnavailable');
    const fingerprint=JSON.stringify(currentCosDocument.current);
    const comparison=await readCosPatientComparison(sessionRequestToken(session),report.id,revisionRef.current,cosSigning.deliveryId);
    if (comparison.revision!==revisionRef.current || fingerprint!==JSON.stringify(currentCosDocument.current))
      throw Error('cosSigning.comparisonUnavailable');
    comparisonDocument.current=fingerprint;
    return comparison;
  }
  function useCosPatient(comparison:CosPatientComparison) {
    if (!report?.clinicalForm || editingBlocked || signing || cosBusy || syncStatus!=='Saved' ||
      comparison.reportId!==report.id || comparison.deliveryId!==cosSigning?.deliveryId ||
      comparison.revision!==revisionRef.current || comparisonDocument.current!==JSON.stringify(currentCosDocument.current)) {
      setSignError(t('cosSigning.comparisonUnavailable')); return;
    }
    try {
      const document=applyCosPatientComparison(currentCosDocument.current,report.clinicalForm,comparison);
      comparisonDocument.current=null;
      dispatch({type:'document-opened',document});
      setNavigationMessage(t('cosSigning.applied'));
    } catch { setSignError(t('cosSigning.editManually')); }
  }
  function editCosIssue(issue:CosSigningIssue,integration:'eps'|'cos'='cos') {
    const fieldId=cosIssueElement(issue);
    const groupId=issue.groupId ?? (fieldId ? getNemsisDataElement(fieldId)?.groupPath.at(-1) : undefined);
    if (!groupId) { dispatch({type:'view-selected',view:'timeline'}); return; }
    const group=encounter.document.groups.find(group=>group.id===groupId);
    const groupInstanceId=issue.groupInstanceId ?? (group?.instances.length===1 ? group.instances[0]?.instanceId : undefined);
    const finding:StationaryValidationFinding={id:'cos:'+issue.code, severity:'error',category:t(integration==='eps'?'epsSubmission.latestDelivery':'cosSigning.heading'),
      title:t(integration==='eps'?'epsSubmission.latestDelivery':'cosSigning.heading'),message:'',reference:fieldId??groupId,acknowledged:false,
      target:{sectionId:stationarySectionForGroup(groupId)?.hash??'',groupId,groupInstanceId,fieldId,occurrenceId:issue.occurrenceId}};
    if (presentationMode==='stationary') { setCosEditor(null);navigateToStationaryFinding(finding); }
    else if (report?.clinicalForm && checklistFieldTarget(finding,encounter.document,report.clinicalForm)) setCosEditor(finding);
    else navigateToStationaryFinding(finding);
  }

  function startPhoto(event: React.MouseEvent<HTMLButtonElement>) {
    rememberTrigger(event.currentTarget);
    setEditingFinding(null);
    setNoteStatusMessage(null);
    setPhotoExpectedRevision(revisionRef.current);
    setPhotoDialog("new");
  }

  function openPhoto(note: ReportPhotoNote, trigger: HTMLElement) {
    rememberTrigger(trigger);
    setEditingFinding(null);
    setPhotoExpectedRevision(revisionRef.current);
    setPhotoDialog(note);
  }

  function startAudio(event: React.MouseEvent<HTMLButtonElement>) {
    rememberTrigger(event.currentTarget);
    setEditingFinding(null);
    setNoteStatusMessage(null);
    setAudioExpectedRevision(revisionRef.current);
    setAudioDialog("new");
  }

  function openAudio(note: ReportAudioNote, trigger: HTMLElement) {
    rememberTrigger(trigger);
    setEditingFinding(null);
    setAudioExpectedRevision(revisionRef.current);
    setAudioDialog(note);
  }

  function openNoteReadinessBlocker(blocker: NoteReadinessBlocker, trigger: HTMLElement) {
    if (blocker.note.type === "photo") openPhoto(blocker.note, trigger);
    else if (blocker.note.type === "audio") openAudio(blocker.note, trigger);
    else openTextNote(blocker.note, trigger);
  }

  function startNote(event: React.MouseEvent<HTMLButtonElement>) {
    rememberTrigger(event.currentTarget);
    setEditingFinding(null);
    setNoteError(null);
    setConfirmingNoteDelete(false);
    setTextNoteDraft({
      id: crypto.randomUUID(), capturedAt: new Date().toISOString(),
      capturedUtcOffsetMinutes: -new Date().getTimezoneOffset(), content: "", isNew: true,
    });
  }

  function openTextNote(note: ReportTextNote, trigger: HTMLElement) {
    rememberTrigger(trigger);
    setEditingFinding(null);
    setNoteError(null);
    setConfirmingNoteDelete(false);
    setTextNoteDraft({
      id: note.id, capturedAt: note.capturedAt, capturedUtcOffsetMinutes: note.capturedUtcOffsetMinutes,
      content: note.content, author: note.author, persistenceState: note.persistenceState, isNew: false,
    });
  }

  function openTimelineEvent(event: EncounterEvent, trigger: HTMLElement) {
    rememberTrigger(trigger);
    if (event.vitals) {
      setOpenNullField(null);
      setWestMissingColour(false);
      dispatch({ type: "vitals-opened", id: event.id, decisionSupport });
    } else {
      dispatch({ type: event.kind === "procedure" ? "procedure-opened" : event.kind === "medication" ? "medication-opened" : "note-opened", id: event.id });
    }
  }

  function closeStationaryTimeline() {
    setStationaryTimelineOpen(false);
    storeStationaryTimelineOpen(window.localStorage, session.user.id, false);
    timelineToggle.current?.focus();
  }

  function toggleStationaryTimeline() {
    setStationaryTimelineOpen((open) => {
      const next = !open;
      storeStationaryTimelineOpen(window.localStorage, session.user.id, next);
      return next;
    });
  }

  function startVitals(event: React.MouseEvent<HTMLButtonElement>) {
    setWestMissingColour(false);
    rememberTrigger(event.currentTarget);
    setEditingFinding(null);
    setOpenNullField(null);
    dispatch({ type: "vitals-started", id: crypto.randomUUID(), date: localClinicalDate(new Date(), zone), time: localClinicalTime(zone), decisionSupport });
  }

  function startProcedure(event: React.MouseEvent<HTMLButtonElement>) {
    rememberTrigger(event.currentTarget);
    setEditingFinding(null);
    setProcedureSearch("");
    dispatch({ type: "procedure-started", id: crypto.randomUUID(), date: localClinicalDate(new Date(), zone), time: localClinicalTime(zone) });
  }

  function startMedication(event: React.MouseEvent<HTMLButtonElement>) {
    rememberTrigger(event.currentTarget);
    setEditingFinding(null);
    dispatch({ type: "medication-started", id: crypto.randomUUID(), date: localClinicalDate(new Date(), zone), time: localClinicalTime(zone) });
  }

  const structuredQuickActions = [
    { id: "vitals", title: decisionSupport ? vitalDefinition.labels.editorTitle : t("mobile.vitals"), label: vitalDefinition.quickAction.label },
    { id: "medication", title: t("mobile.medications"), label: t("mobile.addMedication") },
    { id: "procedure", title: t("mobile.procedures"), label: t("mobile.addProcedure") },
  ] as const;
  const quickActionHandlers = { vitals: startVitals, medication: startMedication, procedure: startProcedure };

  const signingReportId=report?.id;
  const completeSigningWorkspace=useEffectEvent(completeWorkspaceReport);
  useEffect(()=>{
    if(!signingReportId)return;
    let active=true,polling=false;
    const check=async()=>{
      if(polling||signingInFlight.current||!foregroundNetworkAllowed())return;
      polling=true;const epoch=signingEpoch.current;
      try{
        const status=await readSigningStatus(signingReportId);
        if(!active||signingInFlight.current||epoch!==signingEpoch.current)return;
        setEpsDelivery({reportId:signingReportId,value:status.epsDelivery});
        setCosSigning(status.status==='awaiting-cos'?status:null);
        if(status.status==='signed'){
          completeSigningWorkspace();
        }
      }catch{/* Keep the draft and last known delivery state when offline. */}
      finally{polling=false;}
    };
    void check();
    const timer=window.setInterval(()=>void check(),3000);
    return ()=>{active=false;window.clearInterval(timer);};
  },[signingReportId,foreground]);

  async function signRecord(acknowledgeCos=cosAcknowledgement===cosAcknowledgementKey) {
    if (!report || !canFinish || signing) return;
    signingEpoch.current++;
    signingInFlight.current=true;
    setSigning(true);
    setSignError(null);
    let releaseProtectedHold: () => void = () => undefined;
    try {
      await flushSave();
      releaseProtectedHold = await holdProtectedReportForCompletion(report.id);
    } catch {
      setSignError(t("mobile.protectedBeforeSign"));
      signingInFlight.current=false;
      setSigning(false);
      return;
    }
    if (!navigator.onLine || nextDraftChange(window.localStorage, report.id)) {
      releaseProtectedHold();
      setSignError(t("mobile.syncBeforeSign"));
      signingInFlight.current=false;
      setSigning(false);
      return;
    }
    try {
      const signed=await signDraftReport(sessionRequestToken(session), report.id, revisionRef.current, session.user.id,
        [...reviewWarnings.filter(({ acknowledged }) => acknowledged).map((finding) => ({
          id: finding.id,
          acknowledgement: "acknowledgement" in finding ? finding.acknowledgement : undefined,
        })), ...(acknowledgeCos?["cos:clinicalProjectionIncomplete"]:[])], validationEvaluationTimestamp, !!epsBinding&&exportEps, undefined,cosBinding?exportCos:undefined);
      if(signed?.status==='awaiting-eps'){
        setEpsDelivery({reportId:report.id,value:signed.epsDelivery});setCosSigning(null);return;
      }
      if(signed?.status==='awaiting-cos'){
        // The command response is intentionally brief. Keep the current warning
        // details until the next full status read so acknowledgements do not vanish.
        setCosSigning(previous=>previous?.deliveryId===signed.deliveryId?{...previous,...signed}:signed);return;
      }
      completeWorkspaceReport();
    } catch (error) {
      setSignError(error instanceof Error ? error.message : t("mobile.signFailed"));
    } finally {
      releaseProtectedHold();
      signingEpoch.current++;
      signingInFlight.current=false;
      setSigning(false);
    }
  }

  async function disposeConflict(conflict: DispatchConflict, disposition: DispatchConflictDisposition) {
    await resolveConflict(conflict, disposition);
  }

  async function saveTextNote() {
    if (!report || !textNoteDraft || !textNoteValidation || noteSaving) return;
    if (textNoteValidation.error) {
      setNoteError(textNoteValidation.error);
      return;
    }
    setNoteSaving(true);
    setNoteError(null);
    try {
      await flushSave();
      const commandId = crypto.randomUUID();
      const response = textNoteDraft.isNew
        ? await createReportTextNote(sessionRequestToken(session), report.id, {
            commandId,
            expectedRevision: revisionRef.current,
            noteId: textNoteDraft.id,
            capturedAt: textNoteDraft.capturedAt,
            capturedUtcOffsetMinutes: textNoteDraft.capturedUtcOffsetMinutes,
            content: textNoteValidation.content,
          })
        : await updateReportTextNote(sessionRequestToken(session), report.id, textNoteDraft.id, {
            commandId,
            expectedRevision: revisionRef.current,
            content: textNoteValidation.content,
          });
      revisionRef.current = response.revision;
      setReportNotes((notes) => [response.note, ...notes.filter(({ id }) => id !== response.note.id)]
        .sort((a, b) => b.capturedAt.localeCompare(a.capturedAt) || b.id.localeCompare(a.id)));
      setTextNoteDraft(null);
      setNoteStatusMessage(textNoteDraft.isNew ? t("mobile.noteReady") : t("mobile.noteChangesReady"));
    } catch (error) {
      if (error instanceof DraftSaveRejectedError && error.category === "server-conflict") {
        setNoteError(t("mobile.noteSaveConflict"));
      } else if (error instanceof DraftSaveRejectedError) {
        setNoteError(t("mobile.noteRejected"));
      } else if (error instanceof Error && error.message === "session") {
        onSessionEnded();
      } else {
        setNoteError(error instanceof Error ? error.message : t("mobile.noteSaveFailed"));
      }
    } finally {
      setNoteSaving(false);
    }
  }

  async function confirmDeleteTextNote() {
    if (!report || !textNoteDraft || textNoteDraft.isNew || noteSaving) return;
    setNoteSaving(true);
    setNoteError(null);
    try {
      await flushSave();
      const response = await deleteReportTextNote(sessionRequestToken(session), report.id, textNoteDraft.id, {
        commandId: crypto.randomUUID(), expectedRevision: revisionRef.current,
      });
      revisionRef.current = response.revision;
      setReportNotes((notes) => notes.filter(({ id }) => id !== response.noteId));
      setTextNoteDraft(null);
      setConfirmingNoteDelete(false);
      setNoteStatusMessage(t("mobile.noteDeleted"));
    } catch (error) {
      setConfirmingNoteDelete(false);
      if (error instanceof DraftSaveRejectedError && error.category === "server-conflict") {
        setNoteError(t("mobile.noteDeleteConflict"));
      } else if (error instanceof Error && error.message === "session") {
        onSessionEnded();
      } else {
        setNoteError(error instanceof Error ? error.message : t("mobile.noteDeleteFailed"));
      }
    } finally {
      setNoteSaving(false);
    }
  }

  const blockProtectedEdit = (event: SyntheticEvent<HTMLElement>) => {
    if (!editingBlocked&&!signing&&!cosBusy) return;
    const target = event.target as HTMLElement;
    if (!target.closest("button, input, select, textarea, label, [contenteditable='true']")) return;
    event.preventDefault();
    event.stopPropagation();
  };

  const epsChecklist = <EpsDeliveryStatus language={language} delivery={(epsDelivery?.reportId===report?.id?epsDelivery?.value:null)??(exportEps&&cosSigning?{state:'awaitingCos',issues:[]}:null)} disabled={signing||cosBusy} onEdit={issue=>editCosIssue({code:issue.code,elementId:issue.elementId},'eps')} onConfigure={cosPermissions.includes("configuration")?()=>setEpsSettings(true):undefined}/>;
  const cosChecklist = <>
            {!cosSigning&&cosEditor&&inlineChecklistEditor(cosEditor)}
            {epsSettings&&cosPermissions.includes("configuration")&&<CosIssueSettings integration="eps" kind="configuration" language={language} csrfToken={sessionRequestToken(session)} userId={session.user.id} onClose={()=>setEpsSettings(false)}/> }
            {cosSettings && cosPermissions.includes(cosSettings) && <CosIssueSettings kind={cosSettings} language={language} csrfToken={sessionRequestToken(session)} userId={session.user.id} onClose={()=>setCosSettings(null)}/>}
            {cosSigning && <CosSigningStatus language={language} status={cosSigning} busy={signing||cosBusy}
              onAcknowledge={()=>void signRecord(true)}
              onRetry={()=>void signRecord()} onEdit={editCosIssue} onConfigure={setCosSettings} canConfigure={cosPermissions}
              onCompare={compareCosPatientForDraft} onApply={useCosPatient}
              onAcknowledgementChange={acknowledged=>setCosAcknowledgement(acknowledged?cosAcknowledgementKey:null)}
              canCompare={!editingBlocked && syncStatus==='Saved'}
              documentKey={JSON.stringify(encounter.document)} editor={cosEditor?inlineChecklistEditor(cosEditor):null}/>}
          </>;

  const readDraftRevision=useCallback(()=>revisionRef.current,[revisionRef]);

  async function saveAndClose() {
    if (closingReport.current) return;
    if (report && hasPendingProtectedMedia(report.id) && !window.confirm(t("mobile.mediaCloseWarning"))) return;
    closingReport.current = true;
    setClosePending(true);
    setCloseError(false);
    try {
      await flushSave();
      if (report) await flushProtectedReport(report.id, { retryFailed: true });
      if (workspaceMounted.current) onSaveAndClose();
    } catch { setCloseError(true); }
    finally { closingReport.current = false; if (workspaceMounted.current) setClosePending(false); }
  }

  useAndroidBack(async () => {
    if (stationaryTimelineOpen) { closeStationaryTimeline(); return true; }
    if (shell.view !== "timeline") { dispatch({ type: "view-selected", view: "timeline" }); return true; }
    await saveAndClose();
    return true;
  }, 10);

  const integrations = (epsBinding || cosBinding || cosSigning) ? <section className="review-group" aria-labelledby="signing-integrations-heading">
    <h2 id="signing-integrations-heading">{t("mobile.integrations")}</h2>
    <>{epsBinding?<EpsSigningCheckbox result={epsChecklist} summary={report?<EpsOutgoingPreview key={JSON.stringify([report.id,epsBinding,syncStatus,report.revision])} reportId={report.id} binding={epsBinding} language={language} disabled={signing||!online||syncStatus!=="Saved"}/>:null} language={language} checked={exportEps} disabled={signing||cosBusy} onChange={setExportEps}/>:null}
          {cosBinding&&report?<EpsSigningCheckbox integration="cos" language={language} checked={exportCos} disabled={signing||cosBusy} onChange={setExportCos}
            summary={<SignedReportPdfPreview key={JSON.stringify([report.id,cosBinding,syncStatus,encounter.document])} reportId={report.id} snapshotId="" amendmentSequence={0} dataset="synthetic" language={language}
              draftRevision={readDraftRevision} disabled={signing||!online||syncStatus!=="Saved"}/>}/>:null}</>
    {cosChecklist}
  </section> : null;

  return (
    <main className={`app-shell ${presentationMode}-presentation${presentationMode === "stationary" && stationaryTimelineOpen ? " stationary-timeline-open" : ""}`} data-presentation-mode={presentationMode}
      data-editing-blocked={editingBlocked || signing || cosBusy || undefined} onClickCapture={blockProtectedEdit}
      onBeforeInputCapture={blockProtectedEdit} onKeyDownCapture={blockProtectedEdit}>
      {westFrameColour && <div className="west-encounter-frame" data-west-colour={westFrameColour} aria-hidden="true" />}
      {closeError && <p className="safety-notice" role="alert" data-feedback-source="close">{t("mobile.protectedBeforeClose")}</p>}
      {recoveryNotice && !bestEffortNoticeInDemoBanner && <aside className="safety-notice" role="status" data-feedback-source="protected-storage"><strong>{recoveryNoticeHeading}</strong><span>{recoveryNotice}</span></aside>}
      {cosBusy&&<aside className="safety-notice" role="status">{t(epsBusy?"epsSubmission.signingPending":"cosSigning.pending")}</aside>}
      {populateError && <aside className="safety-notice" role="alert" data-feedback-source="synthetic-population">{populateError}</aside>}
      {dispatchCancellation && <aside className="dispatch-canceled-notice" role="status">
        <strong>{t("mobile.dispatchCancelled")}</strong>
        <span>{t("mobile.cancellationNotice", { date: formatClinicalDate(dispatchCancellation.canceledAt, region, undefined, zone) })}</span>
      </aside>}
      {navigationMessage && <p className="visually-hidden" role="status" aria-live="polite">{navigationMessage}</p>}
      {noteStatusMessage && <p className="visually-hidden" role="status" aria-live="polite">{noteStatusMessage}</p>}

      <header ref={encounterHeader} className="encounter-header">
        {presentationMode === "stationary" ? <div className="encounter-summary" aria-label={t("mobile.callInformation")}>
          <span data-element-id="eRecord.01" data-read-only="true"><small>{t("mobile.pcrNumber")}</small><output>{pcrNumber || t("calls.notProvided")}</output></span>
          <span><small>{t("mobile.response")}</small><strong>{incident.responseNumber || t("calls.notProvided")}</strong></span>
          <span><small>{t("calls.unit")}</small><strong>{incident.callSign || t("calls.notProvided")}</strong></span>
          <span><small>{t("calls.priority")}</small><strong>{incident.dispatchPriority || t("calls.notProvided")}</strong></span>
          <span className="encounter-location"><small>{t("mobile.location")}</small><strong>{incident.location || t("calls.notProvided")}</strong></span>
          {latestWestLevel && <div className="encounter-west-level"><WestLevel assessment={latestWestLevel} language={language} latest /></div>}
        </div> : <>
          <div className="header-kicker"><span>{incidentEvents[0]?.time ?? "--:--"}</span></div>
          <div className="incident-line"><div>
            <span data-element-id="eRecord.01" data-read-only="true">{t("mobile.pcrNumber")} <output>{pcrNumber || t("calls.notProvided")}</output></span>
            <span>{t("mobile.incident")} {incident.incidentNumber}</span>
            <span>{t("mobile.response")} {incident.responseNumber}</span>
            <span>{t("calls.unit")} {incident.callSign}</span>
            <span>{t("calls.priority")} {incident.dispatchPriority || t("calls.notProvided")}</span>
            <strong>{incident.location}</strong>
          </div></div>
          {latestWestLevel && <div className="encounter-west-level"><WestLevel assessment={latestWestLevel} language={language} latest /></div>}
        </>}
        {report && <div className="draft-actions">
          <PatientSummaryButton csrfToken={sessionRequestToken(session)} reportId={report.id} organizationId={session.organization.id} userId={session.user.id} onImported={refreshReport} documentKey={JSON.stringify(encounter.document)} form={report.clinicalForm} ready={syncStatus === "Saved"} language={language} />
          <span className={`sync-status sync-${syncStatus === "Pending sync" ? "pending-sync" : syncStatus === "Saving" ? "saving" : syncStatus === "Conflict" ? "conflict" : "saved"}`} role="status" aria-live="polite">{syncStatus === "Pending sync" ? t("mobile.pendingStatus") : syncStatus === "Saving" ? t("mobile.savingStatus") : syncStatus === "Conflict" ? t("mobile.saveNeedsAttention") : t("mobile.savedStatus")}</span>
          {syncStatus === "Conflict" && <button type="button" onClick={retryFailedSave}>{t("mobile.retrySave")}</button>}
          {presentationMode === "stationary" && <button ref={timelineToggle} className="timeline-toggle-action" type="button" aria-expanded={stationaryTimelineOpen} aria-controls="stationary-timeline-sidebar" onClick={toggleStationaryTimeline}>{t("mobile.timeline")} <span aria-hidden="true">· {timelineEvents.length}</span></button>}
          {presentationMode === "stationary" && <button className="review-record-action" type="button" onClick={() => {
            if (shell.view === "review") dispatch({ type: "view-selected", view: "timeline" });
            else {
              dispatch({ type: "review-opened" });
              void flushSave();
            }
          }}>{shell.view === "review" ? t("mobile.returnRecord") : t("mobile.reviewSign")}</button>}
          <button type="button" disabled={closePending} onClick={() => void saveAndClose()}>{t("mobile.saveClose")}</button>
        </div>}
      </header>

      {presentationMode === "mobile" && <nav className="quick-actions" aria-label={t("mobile.quickDocumentation")}>
        {structuredQuickActions.map(({ id, title, label }) => <button key={id} className={activeDialog === id ? "active" : undefined} aria-pressed={activeDialog === id}
          title={title} aria-label={label} type="button" onClick={quickActionHandlers[id]}><QuickActionIcon kind={id} /><span aria-hidden="true">{title}</span></button>)}
        <button className={activeDialog === "note" ? "active" : undefined} aria-pressed={activeDialog === "note"} aria-label={t("mobile.textNote")} title={t("mobile.textNote")} type="button" onClick={startNote}><QuickActionIcon kind="note" /><span aria-hidden="true">{t("mobile.text")}</span></button>
        <button className={activeDialog === "photo" ? "active" : undefined} aria-pressed={activeDialog === "photo"} aria-label={t("mobile.addPhoto")} title={t("mobile.photoNote")} type="button" disabled={!report || editingBlocked} onClick={startPhoto}><span className="photo-action-icon" aria-hidden="true" /><span aria-hidden="true">{t("mobile.photo")}</span></button>
        <button className={activeDialog === "audio" ? "active" : undefined} aria-pressed={activeDialog === "audio"} aria-label={t("mobile.addAudio")} title={t("mobile.audioNote")} type="button" disabled={!report || editingBlocked} onClick={startAudio}><svg className="audio-action-icon" viewBox="0 0 48 56" aria-hidden="true"><rect x="14" y="2" width="20" height="34" rx="10" fill="currentColor" /><path d="M7 25v3c0 10 7.6 18 17 18s17-8 17-18v-3M24 46v7M16 53h16" fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round" /></svg><span aria-hidden="true">{t("mobile.audio")}</span></button>
      </nav>}

      {presentationMode === "mobile" && <nav className="view-switcher" aria-label={t("mobile.encounterViews")}>
        {tabs.map((tab) => (
          <button
            aria-pressed={shell.view === tab}
            aria-current={shell.view === tab ? "page" : undefined}
            aria-label={tab === "checklist" ? t("mobile.checklistLabel", { errors: t("mobile.errorCount", { count: reviewErrors.length }, reviewErrors.length), warnings: t("mobile.warningCount", { count: reviewWarnings.length }, reviewWarnings.length) }) : undefined}
            className={shell.view === tab ? "active" : undefined}
            key={tab}
            onClick={() => dispatch({ type: "view-selected", view: tab })}
            type="button"
          >
            {t(tab === "timeline" ? "mobile.timeline" : "mobile.checklist")}
            {tab === "timeline" && <span aria-hidden="true"> · {timelineEvents.length}</span>}
            {tab === "checklist" && <span className="checklist-counts" aria-hidden="true">
              <span className={`error-count${reviewErrors.length ? "" : " zero-count"}`}>{t("mobile.errorCount", { count: reviewErrors.length }, reviewErrors.length)}</span>
              <span className={`warning-count${reviewWarnings.length ? "" : " zero-count"}`}>{t("mobile.warningCount", { count: reviewWarnings.length }, reviewWarnings.length)}</span>
            </span>}
          </button>
        ))}
      </nav>}

      {presentationMode === "mobile" && <p className="complete-record-summary">
        {t("mobile.completeRecord", { errors: t("mobile.errorCount", { count: completeErrors.length }, completeErrors.length), warnings: t("mobile.warningCount", { count: completeWarnings.length }, completeWarnings.length) })}
      </p>}

      {presentationMode === "stationary" && (
        <div className="stationary-record-workspace" hidden={shell.view === "review"}>
          <StationaryRecord
            readOnly={editingBlocked}
            language={language}
            document={encounter.document}
            findings={actionableStationaryFindings(configuredStationaryFindings.filter((finding): finding is StationaryValidationFinding => !("eventType" in finding)))}
            sectionFindings={stationarySectionFindings}
            formDefinition={report?.clinicalForm?.definition}
            catalogFields={report?.clinicalForm?.catalogFields}
            customFields={report?.clinicalForm?.customFields}
            customGroups={report?.clinicalForm?.customGroups}
            catalogGroups={report?.clinicalForm?.catalogGroups}
            validation={report?.clinicalForm?.validation}
            decisionSupport={clinicalForm?.decisionSupport}
            clinicianId={session.user.id}
            onDocumentChange={(document) => dispatch({ type: "document-opened", document })}
          />
        </div>
      )}

      {presentationMode === "mobile" && shell.view === "timeline" && <EncounterTimeline
        events={timelineEvents}
        validationStatuses={eventValidationStatuses}
        definition={displayDefinition}
        clinicalForm={report?.clinicalForm}
        headingId="timeline-heading" language={language}
        onOpenTextNote={openTextNote}
        onOpenPhoto={openPhoto}
        onOpenAudio={openAudio}
        onOpenEvent={openTimelineEvent}
      />}
      {presentationMode === "mobile" && shell.view === "timeline" && report?.clinicalForm?.customFields &&
        <section className="content-panel" aria-label={t("mobile.customFields")}>
          {report.clinicalForm.definition.sections.map((section) => <CustomTextFields key={section.key}
            document={encounter.document} fields={section.fields} definitions={report.clinicalForm!.customFields}
            language={language} onDocumentChange={(document) => dispatch({ type: "document-opened", document })} />)}
          {report.clinicalForm.definition.sections.map((section) => <CustomCodedFields key={`coded-${section.key}`}
            document={encounter.document} fields={section.fields} definitions={report.clinicalForm!.customFields}
            language={language} onDocumentChange={(document) => dispatch({ type: "document-opened", document })} />)}
          {report.clinicalForm.definition.sections.map((section) => <RepeatedCustomFields key={`repeated-${section.key}`}
            document={encounter.document} fields={section.fields} definitions={report.clinicalForm!.customFields}
            language={language} onDocumentChange={(document) => dispatch({ type: "document-opened", document })} />)}
          {report.clinicalForm.definition.sections.map((section) => <CustomGroupFields key={`group-${section.key}`}
            document={encounter.document} fields={section.fields} definitions={report.clinicalForm!.customFields}
            groups={report.clinicalForm!.customGroups} language={language}
            onDocumentChange={(document) => dispatch({ type: "document-opened", document })} />)}
        </section>}
      {presentationMode === "stationary" && stationaryTimelineOpen && <WorkspaceSidebar anchor={encounterHeader} id="stationary-timeline-sidebar" className="stationary-timeline-sidebar" label={t("mobile.encounterTimeline")} onEscape={closeStationaryTimeline}>
        <EncounterTimeline events={timelineEvents} validationStatuses={eventValidationStatuses} definition={displayDefinition}
          clinicalForm={displayForm} headingId="stationary-timeline-heading" language={language} onClose={closeStationaryTimeline} onOpenTextNote={openTextNote} onOpenPhoto={openPhoto} onOpenAudio={openAudio} onOpenEvent={openTimelineEvent} />
      </WorkspaceSidebar>}
      {presentationMode === "mobile" && shell.view === "checklist" && (
        <section className="content-panel checklist-panel" aria-labelledby="checklist-heading">
          <div className="section-heading">
            <div>
              <p className="eyebrow">{t("mobile.quickChecks")}</p>
              <h1 id="checklist-heading">{t("mobile.checklist")}</h1>
            </div>
            <span aria-live="polite">{t("mobile.openCount", { count: mobileChecklistFindings.length + unresolvedDispatchConflicts.length + noteBlockers.length })}</span>
          </div>
          <p className="review-intro">{t("mobile.checksHelp")}</p>
          <NoteReadinessList language={language} blockers={noteBlockers} onOpen={(blocker, trigger) => openNoteReadinessBlocker(blocker, trigger)} />
          {!cosSigning && !epsDelivery?.value?.issues.length && !displayMobileChecklistFindings.length && !unresolvedDispatchConflicts.length && !noteBlockers.length ? <p className="review-empty checklist-empty">✓ {t("mobile.allValidationsPassed")}</p> : displayMobileChecklistFindings.length ? (
            <ul className="review-findings checklist-findings">
              {displayMobileChecklistFindings.map((finding) => (
                <li key={finding.id} className={finding.severity}>
                  <ListRowAction label={"vitalField" in finding.target && finding.target.vitalField ? t("mobile.editValue") : t("mobile.editEntry")}
                    itemName={finding.title} onAction={(trigger) => editValidationFinding(finding, trigger)}>
                    <span className="finding-category">{finding.severity === "error" ? t("mobile.error") : t("mobile.warning")} · {finding.category}</span>
                    <strong>{finding.title}</strong>
                    <span>{finding.message}</span>
                  </ListRowAction>
                  {inlineChecklistEditor(finding)}
                </li>
              ))}
            </ul>
          ) : null}
          {signError && <p className="finish-help" role="alert" data-feedback-source="signing">{signError}</p>}
          <DispatchConflictList language={language} conflicts={dispatchConflicts} onDispose={disposeConflict} />
          {conflictError && <p className="finish-help" role="alert">{conflictError}</p>}
          {integrations}
        </section>
      )}

      {presentationMode === "stationary" && shell.view === "review" && (
        <>
        <ReviewPanel
          language={language}
          findings={displayStationaryFindings}
          errors={reviewErrors}
          warnings={reviewWarnings}
          noteBlockers={noteBlockers}
          groups={bundledEncounterDefinition.composition.review.groups}
          canFinish={canFinish}
          validationClear={validationClear && noteBlockers.length === 0}
          allValidationsPassed={!displayStationaryFindings.length && !noteBlockers.length && !unresolvedDispatchConflicts.length && !cosSigning && !epsDelivery?.value?.issues.length}
          signing={signing||cosBusy}
          signError={signError}
          onFinding={editValidationFinding}
          inlineEditor={inlineChecklistEditor}
          onWarning={(id, acknowledged) => dispatch({ type: "review-warning-acknowledged", id, acknowledged })}
          onNoteBlocker={(blocker, trigger) => openNoteReadinessBlocker(blocker, trigger)}
          dispatchDifferences={<><DispatchConflictList language={language} conflicts={dispatchConflicts} onDispose={disposeConflict} />
            {conflictError && <p className="finish-help" role="alert">{conflictError}</p>}</>}
          integrations={integrations}
          onSign={() => void signRecord()}
          blockedReason={!restored ? t("mobile.reportLoading")
            : !online ? t("mobile.signOffline")
              : syncStatus === "Conflict" ? t(syncFailure === "validation-rejected" ? "mobile.signRejectedChange" : "mobile.signSaveConflict")
              : syncStatus !== "Saved" ? t("mobile.signSync")
                : noteBlockers.length || (report && hasPendingProtectedMedia(report.id)) ? t("mobile.signNotes")
                : unresolvedDispatchConflicts.length ? t("mobile.signConflicts")
                  : undefined}
        />
        </>
      )}

      {photoDialog && report && <PhotoNoteDialog language={language} dialogRef={dialog} reportId={report.id}
        note={photoDialog === "new" ? null : photoDialog} csrfToken={sessionRequestToken(session)} revision={photoExpectedRevision}
        mediaPolicy={mediaPolicy ?? report.mediaPolicy ?? { settingsRevision: 1, reportMediaAllowanceBytes: DEFAULT_REPORT_MEDIA_ALLOWANCE_BYTES, imageMediaLimitBytes: DEFAULT_IMAGE_MEDIA_LIMIT_BYTES }}
        author={session.user}
        onClose={closeActiveDialog} onSessionEnded={onSessionEnded}
        onSaved={(saved, nextRevision) => { revisionRef.current = nextRevision; setReportNotes((notes) => [saved, ...notes.filter(({ id }) => id !== saved.id)]
          .sort((a, b) => b.capturedAt.localeCompare(a.capturedAt) || b.id.localeCompare(a.id))); setPhotoDialog(null); setNoteStatusMessage(photoDialog === "new" ? t("noteUi.photoReady") : t("noteUi.photoCaptionReady")); }}
        onQueued={(saved) => { setReportNotes((notes) => [saved, ...notes.filter(({ id }) => id !== saved.id)]
          .sort((a, b) => b.capturedAt.localeCompare(a.capturedAt) || b.id.localeCompare(a.id))); setPhotoDialog(null); setNoteStatusMessage(saved.persistenceState === "failed" ? t("noteUi.photoUploadFailed") : t("noteUi.photoSavedDevice")); }}
        onDeleted={(noteId, nextRevision) => { revisionRef.current = nextRevision; setReportNotes((notes) => notes.filter(({ id }) => id !== noteId)); setPhotoDialog(null); setNoteStatusMessage(t("noteUi.photoDeleted")); }} />}

      {audioDialog && report && <AudioNoteDialog language={language} dialogRef={dialog} reportId={report.id}
        note={audioDialog === "new" ? null : audioDialog} csrfToken={sessionRequestToken(session)} revision={audioExpectedRevision}
        mediaPolicy={mediaPolicy ?? report.mediaPolicy ?? { settingsRevision: 1, reportMediaAllowanceBytes: DEFAULT_REPORT_MEDIA_ALLOWANCE_BYTES, imageMediaLimitBytes: DEFAULT_IMAGE_MEDIA_LIMIT_BYTES }}
        author={session.user}
        onClose={closeActiveDialog} onSessionEnded={onSessionEnded}
        onSaved={(saved, nextRevision) => { revisionRef.current = nextRevision; setReportNotes((notes) => [saved, ...notes.filter(({ id }) => id !== saved.id)]
          .sort((a, b) => b.capturedAt.localeCompare(a.capturedAt) || b.id.localeCompare(a.id))); setAudioDialog(null); setNoteStatusMessage(audioDialog === "new" ? t("noteUi.audioReady") : t("noteUi.audioCaptionReady")); }}
        onQueued={(saved) => { setReportNotes((notes) => [saved, ...notes.filter(({ id }) => id !== saved.id)]
          .sort((a, b) => b.capturedAt.localeCompare(a.capturedAt) || b.id.localeCompare(a.id))); setAudioDialog(null); setNoteStatusMessage(saved.persistenceState === "failed" ? t("noteUi.audioUploadFailed") : t("noteUi.audioSavedDevice")); }}
        onDeleted={(noteId, nextRevision) => { revisionRef.current = nextRevision; setReportNotes((notes) => notes.filter(({ id }) => id !== noteId)); setAudioDialog(null); setNoteStatusMessage(t("noteUi.audioDeleted")); }} />}

      {textNoteDraft && textNoteValidation && (
        <div className="dialog-backdrop" role="presentation">
          <section ref={dialog} className="note-dialog" role={confirmingNoteDelete ? "alertdialog" : "dialog"} aria-modal="true"
            aria-labelledby="note-dialog-title" aria-describedby={confirmingNoteDelete ? "note-delete-description" : undefined}>
            <div className="note-dialog-heading">
              <div>
                <p className="eyebrow">{confirmingNoteDelete ? t("noteUi.confirm.deletion") : textNoteDraft.isNew ? t("noteUi.textNewEyebrow") : t("noteUi.textEditEyebrow")}</p>
                <h2 id="note-dialog-title">{t("noteUi.textEditorTitle")}</h2>
              </div>
              {!textNoteDraft.isNew && !confirmingNoteDelete && <DialogRemoveButton language={language} disabled={noteSaving} onClick={() => setConfirmingNoteDelete(true)} />}
            </div>
            {confirmingNoteDelete ? <>
              <p id="note-delete-description">{t("mobile.noteDeleteConfirm")}</p>
              <div className="note-dialog-actions">
                <DialogCancelButton language={language} data-dialog-initial-focus disabled={noteSaving} onClick={() => setConfirmingNoteDelete(false)} />
                <button className="remove-entry-button" type="button" disabled={noteSaving} onClick={() => void confirmDeleteTextNote()}>
                  {noteSaving ? t("mobile.deleting") : t("mobile.deleteNote")}
                </button>
              </div>
            </> : <>
              <p className="note-metadata">
                {t(zone ? "mobile.capturedAgency" : "mobile.captured", { date: formatClinicalDate(textNoteDraft.capturedAt, region, undefined, zone) })}
                {textNoteDraft.author ? ` · ${textNoteDraft.author.displayName}` : ` · ${session.user.displayName}`}
                {!textNoteDraft.isNew ? ` · ${t("mobile.ready")}` : ""}
              </p>
              <label htmlFor="report-text-note">{t("noteUi.textSummary")}</label>
              <textarea
                ref={noteSummary}
                id="report-text-note"
                data-dialog-initial-focus
                rows={8}
                placeholder={t("noteUi.textPlaceholder")}
                required
                maxLength={REPORT_TEXT_NOTE_MAX_CHARACTERS}
                aria-invalid={Boolean(noteError || (textNoteDraft.content && textNoteValidation.error))}
                aria-describedby="report-text-note-count report-text-note-error"
                value={textNoteDraft.content}
                onChange={(event) => {
                  setNoteError(null);
                  setTextNoteDraft((draft) => draft ? { ...draft, content: event.target.value } : null);
                }}
              />
              <small id="report-text-note-count">{t("mobile.characters", { count: formatClinicalNumber(textNoteValidation.characterCount, region), max: formatClinicalNumber(REPORT_TEXT_NOTE_MAX_CHARACTERS, region) })}</small>
              <p id="report-text-note-error" className="finish-help" data-feedback-source="note" role={noteError || textNoteValidation.error ? "alert" : undefined}>
                {noteError ?? (textNoteDraft.content ? textNoteValidation.error : null)}
              </p>
              <div className="note-dialog-actions">
                <DialogCancelButton language={language} disabled={noteSaving} onClick={closeActiveDialog} />
                <button className="button-primary" type="button" disabled={noteSaving} onClick={() => void saveTextNote()}>
                  {noteSaving ? t("settings.saving") : textNoteDraft.isNew ? t("mobile.saveTextNote") : t("noteUi.textSave")}
                </button>
              </div>
            </>}
          </section>
        </div>
      )}
      {shell.medicationDraft && <MedicationDialog language={language} definition={displayDefinition} dialogRef={dialog} draft={shell.medicationDraft} dispatch={dispatch} finding={editingFinding && "eventType" in editingFinding && editingFinding.eventType === "medication" ? editingActionableFinding : undefined} />}

      {shell.procedureDraft && <ProcedureDialog language={language} dialogRef={dialog} draft={shell.procedureDraft} definition={procedureDefinition} search={procedureSearch} onSearch={setProcedureSearch} dispatch={dispatch} finding={editingFinding && "eventType" in editingFinding ? editingFinding : undefined} />}

      {shell.vitalDraft && (
        <div className="dialog-backdrop" role="presentation">
          <section ref={dialog} className="note-dialog vital-dialog" role="dialog" aria-modal="true" aria-labelledby="vital-dialog-title">
            <div className="note-dialog-heading">
              <div><p className="eyebrow">{shell.vitalDraft.isNew ? vitalDefinition.labels.newEyebrow : vitalDefinition.labels.editEyebrow}</p><h2 id="vital-dialog-title">{vitalDefinition.labels.editorTitle}</h2></div>
              {!shell.vitalDraft.isNew && <DialogRemoveButton language={language} onClick={() => { setOpenNullField(null); dispatch({ type: "vitals-removed" }); }} />}
            </div>
            {decisionSupport && <VitalDecisionSupport definition={decisionSupport.definition} assessment={westDraft}
              language={language} overrideRef={westOverrideRef} missingColour={westMissingColour && !westEffectiveColour}
              onOverride={(colour) => {
                setWestMissingColour(false);
                dispatch({ type: "vitals-override-changed", decisionSupport, colour, enteredBy: session.user.id, enteredAt: new Date().toISOString() });
              }} />}
            <TimePicker language={language} className={vitalFindingActive && editingFinding && !editingVitalField ? `finding-frame ${editingFinding.severity}` : undefined} initialFocus label={vitalDefinition.labels.time} date={shell.vitalDraft.date} onDateChange={(value) => dispatch({ type: "vitals-date-changed", value })} value={shell.vitalDraft.time} selectedInstant={shell.vitalDraft.dateTime} onDateTimeChange={(date, time, dateTime) => dispatch({ type: "clinical-time-selected", kind: "vitals", date, time, dateTime })} onChange={(value) => dispatch({ type: "vitals-time-changed", value })} />
            <DialogValidationMessage finding={vitalFindingActive && !editingVitalField ? editingActionableFinding : undefined} />
            {decisionSupport && <VitalDecisionSupportFindings key={shell.vitalDraft.id}
              definition={decisionSupport.definition} findings={westDraft.findings ?? EMPTY_DECISION_SUPPORT_FINDINGS}
              localTime={shell.vitalDraft.recordedLocalTime ?? shell.vitalDraft.time} language={language}
              onChange={(findings) => dispatch({ type: "vitals-findings-changed", findings })} />}
            {decisionSupport && <VitalDecisionSupportScale definition={decisionSupport.definition} assessment={newsPreview} suggestions={suggestions} language={language}
              showPendingScore
              onScale={(value) => dispatch({ type: "vitals-scale-changed", value })}
              onObservation={(key, value) => dispatch({ type: "vitals-observation-changed", key, value })} />}
            <div className="vital-grid">
              {decisionSupport && <VitalDecisionSupportObservations confusedField={decisionSupport.fields.confused} definition={decisionSupport.definition} assessment={newsPreview} suggestions={suggestions} language={language}
                points={westPoints ?? {}}
                onObservation={(key, value) => dispatch({ type: "vitals-observation-changed", key, value })} />}
              {decisionSupport && additionalVitalInputs(decisionSupport, bundledEncounterDefinition).map((input) =>
                <VitalEditorField key={input.element} id={`vital-${input.element}`}
                  label={catalogText(input.element, "label") ?? t(`mobile.westObservation.${input.key}`)} unit={input.unit}
                  pointsLabel={vitalPointsLabel(language, westPointsByElement.get(input.element))}>
                  {(describedBy) => <input id={`vital-${input.element}`} aria-describedby={describedBy} inputMode={input.precision === 0 ? "numeric" : "decimal"}
                    {...provisionalVitalProps(suggestions[input.element], language, value => dispatch({ type: "vitals-measurement-changed", elementId: input.element, value }))}
                    placeholder={suggestions[input.element] ?? `${input.minValue}–${input.maxValue}`} value={shell.vitalDraft!.additionalMeasurements?.[input.element] ?? ""}
                    onChange={(event) => dispatch({ type: "vitals-measurement-changed", elementId: input.element, value: event.target.value })} />}
                </VitalEditorField>)}
              {vitalDefinition.fields.map((configuredField) => {
                const field = configuredField.id;
                const help = catalogText(configuredField.reference, "description");
                const id = `vital-${field}`;
                return (
                <VitalEditorField key={field} id={id} label={configuredField.label} unit={configuredField.unit}
                  help={help ? `${configuredField.reference}: ${help}` : undefined}
                  pointsLabel={vitalPointsLabel(language, westPointsByElement.get(configuredField.reference))}
                  className={vitalFindingActive && editingVitalField === field ? `finding-frame ${editingFinding!.severity}` : undefined}
                  validation={<DialogValidationMessage finding={vitalFindingActive && editingVitalField === field ? editingActionableFinding : undefined} />}
                  action={presentationMode === "stationary" && <ExceptionalValueMenu label={t("mobile.setExceptional", { label: configuredField.label })}
                      menuLabel={t("mobile.exceptionalMenu", { label: configuredField.label })}
                      selected={!!shell.vitalDraft!.values.nullValues[field]} open={openNullField === field}
                      onOpenChange={(open) => setOpenNullField(open ? field : null)}
                      choices={[...(shell.vitalDraft!.values.nullValues[field] ? [{ key: "", label: t("mobile.clearExceptional") }] : []),
                        ...nullOptionsFor(configuredField).filter((option) => option.value).map((option) => ({ key: option.value, label: option.label }))]}
                      onSelect={(value) => dispatch({ type: "vitals-null-changed", field, value })} />}>
                  {(describedBy) => <input id={id} aria-describedby={describedBy} inputMode="numeric" required={configuredField.required} {...provisionalVitalProps(suggestions[configuredField.reference], language, value => dispatch({ type: "vitals-value-changed", field, value }))}
                    placeholder={suggestions[configuredField.reference] ?? `${configuredField.boundaries.min}–${configuredField.boundaries.max}`} value={shell.vitalDraft!.values[field]} onChange={(event) => dispatch({ type: "vitals-value-changed", field, value: event.target.value })} />}
                </VitalEditorField>
              );})}
            </div>
            {presentationMode === "stationary" && <p className="null-help">{vitalDefinition.labels.absenceHelp}</p>}
            <div className="note-dialog-actions"><DialogCancelButton language={language} onClick={() => { setOpenNullField(null); dispatch({ type: "vitals-cancelled" }); }} /><button className="button-primary" type="button" onClick={() => {
              setOpenNullField(null);
              if (decisionSupport && !westEffectiveColour) {
                setWestMissingColour(true);
                westOverrideRef.current?.focus();
                return;
              }
              dispatch({ type: "vitals-saved", decisionSupport, existingDecisionSupport: clinicalForm?.decisionSupport });
            }}>{shell.vitalDraft.isNew ? vitalDefinition.labels.add : vitalDefinition.labels.save}</button></div>
          </section>
        </div>
      )}
    </main>
  );
}

export default function Home() {
  return <ClinicianSessionGate>{({ session, report, presentationMode, closeReport, completeReport, sessionEnded, reportErrorStateChanged, language }) => (
    <EncounterWorkspace key={report?.id ?? "standalone"} session={session} report={report} presentationMode={presentationMode} language={language} onSaveAndClose={closeReport} onReportCompleted={completeReport} onSessionEnded={sessionEnded} onErrorStateChange={reportErrorStateChanged} />
  )}</ClinicianSessionGate>;
}

function conflictValue(value: EncounterValue | null, language: AgencyLanguage): string {
  if (value === null) return resolveMessage(language, "mobile.retracted");
  const pn = value.pertinentNegative ? ` — ${value.pertinentNegative.display ?? value.pertinentNegative.code}` : "";
  if (value.kind === "coded") return `${value.display ?? value.code}${pn}`;
  if (value.kind === "pertinent-negative") return value.display ?? value.code;
  if (value.kind === "null") return value.notValue?.display ?? value.notValue?.code ?? resolveMessage(language, "mobile.null");
  if (value.kind === "absent") return resolveMessage(language, "mobile.notDocumented");
  return `${String(value.value)}${pn}`;
}

function DispatchConflictList({ language, conflicts, onDispose }: {
  readonly language: AgencyLanguage;
  readonly conflicts: ReadonlyArray<DispatchConflict>;
  readonly onDispose: (conflict: DispatchConflict, disposition: DispatchConflictDisposition) => void;
}) {
  const unresolved = conflicts.filter(({ disposition }) => disposition === null);
  if (!unresolved.length) return null;
  const t = (key: string, parameters?: Record<string, string | number>) => resolveMessage(language, key, parameters);
  return (
    <section className="review-group dispatch-conflicts" aria-labelledby="dispatch-conflicts-heading">
      <h2 id="dispatch-conflicts-heading">{t("mobile.dispatchDifferences")} <span>{unresolved.length}</span></h2>
      {!unresolved.length ? <p className="review-empty">✓ {t("mobile.noDispatchDifferences")}</p> : (
        <ul className="review-findings">
          {unresolved.map((conflict) => <li key={conflict.id} className="warning">
            <span className="finding-category">{t("mobile.dispatchRevision", { revision: conflict.dispatchRevision, element: conflict.elementId })}</span>
            <strong>{t("mobile.clinicianValue", { value: conflictValue(conflict.clinicianValue, language) })}</strong>
            <span>{t("mobile.dispatchProposes", { value: conflictValue(conflict.dispatchValue, language) })}</span>
            <div className="dispatch-conflict-actions">
              <button type="button" onClick={() => onDispose(conflict, "keep")}>{t("mobile.keepValue")}</button>
              <button type="button" onClick={() => onDispose(conflict, "accept")}>{t("mobile.acceptDispatch")}</button>
              <button type="button" onClick={() => onDispose(conflict, "acknowledge")}>{t("mobile.acknowledgeDifference")}</button>
            </div>
          </li>)}
        </ul>
      )}
    </section>
  );
}

function ReviewPanel({ language, findings, errors, warnings, noteBlockers, groups, canFinish, validationClear, allValidationsPassed, signing, signError,
  blockedReason, onFinding, inlineEditor, onWarning, onNoteBlocker, onSign, dispatchDifferences, integrations }: {
  readonly language: AgencyLanguage;
  readonly findings: ReadonlyArray<SigningFinding>;
  readonly errors: ReadonlyArray<SigningFinding>;
  readonly warnings: ReadonlyArray<SigningFinding>;
  readonly noteBlockers: ReadonlyArray<NoteReadinessBlocker>;
  readonly groups: typeof bundledEncounterDefinition.composition.review.groups;
  readonly canFinish: boolean;
  readonly validationClear: boolean;
  readonly allValidationsPassed: boolean;
  readonly signing: boolean;
  readonly signError: string | null;
  readonly blockedReason?: string;
  readonly onFinding: (finding: SigningFinding, trigger: HTMLElement) => void;
  readonly inlineEditor: (finding: SigningFinding) => ReactNode;
  readonly onWarning: (id: string, acknowledged: boolean) => void;
  readonly onNoteBlocker: (blocker: NoteReadinessBlocker, trigger: HTMLElement) => void;
  readonly onSign: () => void;
  readonly dispatchDifferences: ReactNode;
  readonly integrations: ReactNode;
}) {
  return (
    <section className="content-panel review-panel" aria-labelledby="review-heading">
      <div className="section-heading">
        <div><p className="eyebrow">{resolveMessage(language, "mobile.reviewChecks")}</p><h1 id="review-heading">{resolveMessage(language, "mobile.reviewSignHeading")}</h1></div>
        <span>{resolveMessage(language, "mobile.errorsWarnings", { errors: resolveMessage(language, "mobile.errorCount", { count: errors.length }, errors.length), warnings: resolveMessage(language, "mobile.warningCount", { count: warnings.length }, warnings.length) })}</span>
      </div>
      <p className="review-intro">{errors.length || warnings.length
        ? resolveMessage(language, "mobile.reviewIntroFindings")
        : resolveMessage(language, "mobile.reviewIntroClear")}</p>
      {errors[0] && <button type="button" className="next-review-error" onClick={(event) => onFinding(errors[0]!, event.currentTarget)}>{resolveMessage(language, "mobile.fixNext")}</button>}

      {allValidationsPassed && <p className="review-empty checklist-empty" role="status">✓ {resolveMessage(language, "mobile.allValidationsPassed")}</p>}
      <NoteReadinessList language={language} blockers={noteBlockers} onOpen={onNoteBlocker} />
      {groups.map((group) => <FindingGroup language={language} key={group.severity} title={resolveMessage(language, group.severity === "error" ? "stationary.review.errors" : "stationary.review.warnings")} empty={resolveMessage(language, group.severity === "error" ? "stationary.review.errorsEmpty" : "stationary.review.warningsEmpty")} findings={findings.filter((finding) => finding.severity === group.severity)} onFinding={onFinding} inlineEditor={inlineEditor} onWarning={onWarning} />)}
      <FindingGroup language={language} title={resolveMessage(language, "stationary.review.information")} empty={resolveMessage(language, "stationary.review.informationEmpty")} findings={findings.filter((finding) => finding.severity === "information")} onFinding={onFinding} inlineEditor={inlineEditor} onWarning={onWarning} />

      {dispatchDifferences}
      {integrations}
      <div className="review-actions">
        <button className={validationClear ? "validation-clear" : undefined} type="button" disabled={!canFinish || signing} onClick={onSign}>{signing ? resolveMessage(language, "mobile.signing") : resolveMessage(language, "mobile.sign")}</button>
      </div>
      {!canFinish && <p className="finish-help" role="status">{blockedReason ?? resolveMessage(language, "mobile.signBlocked")}</p>}
      {signError && <p className="finish-help" role="alert" data-feedback-source="signing">{signError}</p>}
    </section>
  );
}

function NoteReadinessList({ language, blockers, onOpen }: {
  readonly language: AgencyLanguage;
  readonly blockers: ReadonlyArray<NoteReadinessBlocker>;
  readonly onOpen: (blocker: NoteReadinessBlocker, trigger: HTMLElement) => void;
}) {
  if (!blockers.length) return null;
  return <section className="review-group note-readiness" aria-labelledby="note-readiness-heading">
    <h2 id="note-readiness-heading">{resolveMessage(language, "mobile.noteReadiness")} <span className={blockers.length ? undefined : "zero-count"}>{blockers.length}</span></h2>
    {!blockers.length ? <p className="review-empty">✓ {resolveMessage(language, "mobile.allNotesReady")}</p> : <ul className="review-findings">
      {blockers.map((blocker) => <li key={`${blocker.note.type}:${blocker.note.id}`} className="error">
        <ListRowAction label={blocker.action} itemName={blocker.title} onAction={(trigger) => onOpen(blocker, trigger)}>
          <span className="finding-category">{resolveMessage(language, "mobile.error")} · {resolveMessage(language, "mobile.noteReadiness")}</span>
          <strong>{blocker.title}</strong>
          <span>{blocker.message}</span>
          </ListRowAction>
      </li>)}
    </ul>}
  </section>;
}

function FindingGroup({ language, title, empty, findings, onFinding, inlineEditor, onWarning }: {
  readonly language: AgencyLanguage;
  readonly title: string;
  readonly empty: string;
  readonly findings: ReadonlyArray<SigningFinding>;
  readonly onFinding: (finding: SigningFinding, trigger: HTMLElement) => void;
  readonly inlineEditor: (finding: SigningFinding) => ReactNode;
  readonly onWarning: (id: string, acknowledged: boolean) => void;
}) {
  if (!findings.length) return null;
  const sections = groupReviewFindings(findings);
  return (
    <section className="review-group">
      <h2>{title} <span className={findings.length ? undefined : "zero-count"}>{findings.length}</span></h2>
      {!findings.length ? <p className="review-empty">✓ {empty}</p> : (
        <div className="review-sections">
        {sections.map((section, index) => <details className="review-section" key={section.label}
          open={findings.length <= 10 || findings[0]?.severity !== "error" || index === 0}>
          <summary>{section.label} <span>{section.findings.length}</span></summary>
        <ul className="review-findings">
          {section.findings.map((finding) => (
            <li key={finding.id} className={finding.severity}>
              <ListRowAction label={resolveMessage(language, "mobile.openAffected")} itemName={finding.title}
                onAction={(trigger) => onFinding(finding, trigger)}>
                <span className="finding-category">{finding.category} · {finding.reference}</span>
                <strong>{finding.title}</strong>
                <span>{finding.message}</span>
              </ListRowAction>
              {inlineEditor(finding)}
              {finding.severity === "warning" && (
                <label className="review-acknowledgement">
                  <input type="checkbox" checked={finding.acknowledged} onChange={(event) => onWarning(finding.id, event.target.checked)} />
                  {resolveMessage(language, "mobile.ackWarning")}
                </label>
              )}
            </li>
          ))}
        </ul>
        </details>)}
        </div>
      )}
    </section>
  );
}
