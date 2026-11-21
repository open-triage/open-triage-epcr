import {
  AVPU_CODES, AVPU_ELEMENT, recordedWestConsciousness,
  calculateDecisionSupportFindings,
  decisionSupportElementKey,
  decisionSupportFindingResult,
  decisionSupportMeasurementLocalTime,
  decisionSupportObservationAttribute,
  decisionSupportPhysiology,
  decisionSupportScale,
  EMPTY_DECISION_SUPPORT_FINDINGS,
  isTriageColour,
  UNASSESSED_DECISION_SUPPORT,
  type ClinicalDecisionSupportConfiguration,
  type DecisionSupportDefinition,
  type DraftDecisionSupportAssessment,
  type TriageColour,
  type EncounterElement,
  type EncounterGroupInstance,
} from "@open-triage/contracts";
import { clinicalInstantParts } from "./agency-time-zone";
import { canonicalDecimal } from "./regional-format";

const legacyPulseAttribute = decisionSupportObservationAttribute("pulse");

export const UNASSESSED_VITAL: DraftDecisionSupportAssessment = {
  calculation: UNASSESSED_DECISION_SUPPORT,
  override: null,
};

export function vitalAssessmentWithFindings(assessment: DraftDecisionSupportAssessment,
  definition: DecisionSupportDefinition, localTime: string,
  measurements: Readonly<Record<string, string | number>>, suggestions?: Readonly<Record<string, string>>): DraftDecisionSupportAssessment {
  const result = decisionSupportFindingResult(definition, assessment.findings ?? EMPTY_DECISION_SUPPORT_FINDINGS, localTime);
  const scale = decisionSupportScale(definition, assessment.scale);
  const observations = suggestions ? { ...assessment.observations, ...Object.fromEntries(
    Object.entries(suggestions).filter(([key]) => Object.hasOwn(definition.inputs[key] ?? {}, "values")),
  ) } : assessment.observations;
  const physiology = decisionSupportPhysiology(definition, scale, { ...measurements, ...suggestions }, observations);
  return { ...assessment, scale, calculation: calculateDecisionSupportFindings(definition, result, physiology) };
}

function measurement(instance: EncounterGroupInstance | undefined) {
  const value = instance?.elements.find(({ id }) => id === "eVitals.01")?.values[0];
  return value?.kind === "scalar" && typeof value.value === "string" ? value : undefined;
}

/** Earlier WEST editors stored a second rate on the measurement timestamp. */
export function legacyPulseRate(raw: unknown): string {
  const decimal = typeof raw === "string" ? canonicalDecimal(raw) : null;
  if (decimal === null) return "";
  const rate = Number(decimal);
  return Number.isInteger(rate) && rate >= 0 && rate <= 500 ? String(rate) : "";
}

export function legacyMeasurementPulse(instance: EncounterGroupInstance): string {
  return legacyPulseRate(measurement(instance)?.attributes?.[legacyPulseAttribute]);
}

export function vitalRecordedLocalTime(instance: EncounterGroupInstance | undefined): string | undefined {
  const time = measurement(instance);
  if (typeof time?.utcOffsetMinutes !== "number") return undefined;
  return decisionSupportMeasurementLocalTime(String(time.value), time.utcOffsetMinutes);
}

/** Mobile canonical timestamps use UTC; preserve the measurement's original wall clock separately. */
export function withVitalMeasurementOffset(instance: EncounterGroupInstance, timeZone: string | null, replaceExisting = false): EncounterGroupInstance {
  const time = measurement(instance);
  if (!time || (!replaceExisting && typeof time.utcOffsetMinutes === "number")) return instance;
  const local = clinicalInstantParts(String(time.value), timeZone);
  if (!local) return instance;
  const minutes = (Number(local.offset.slice(1, 3)) * 60 + Number(local.offset.slice(4))) * (local.offset.startsWith("-") ? -1 : 1);
  return { ...instance, elements: instance.elements.map((element) => element.id === "eVitals.01"
    ? { ...element, values: [{ ...time, utcOffsetMinutes: minutes }, ...element.values.slice(1)] } : element) };
}

export function vitalDecisionSupport(
  instance: EncounterGroupInstance | undefined,
  configuration: ClinicalDecisionSupportConfiguration,
): DraftDecisionSupportAssessment {
  const calculation = instance?.decisionSupportCalculation;
  const avpu = instance?.elements.find(element => element.id === AVPU_ELEMENT)?.values[0];
  if (!instance || (calculation && (calculation.systemKey !== configuration.definition.key || calculation.version !== configuration.definition.version))) return UNASSESSED_VITAL;
  const { fields } = configuration;
  const values = (field: keyof typeof fields) => {
    const catalogField = fields[field];
    return catalogField && instance.elements.find(({ id }) => id === decisionSupportElementKey(catalogField))?.values || [];
  };
  const value = values("overrideColour")[0];
  const { enteredBy, enteredAt, calculatedColourWhenSelected, inheritedFromMeasurement } = value?.attributes ?? {};
  const negative = values("noWarningCriteria")[0];
  const scale = values("newsScale")[0];
  const observationPrefix = decisionSupportObservationAttribute("");
  const observations = Object.fromEntries(Object.entries(measurement(instance)?.attributes ?? {}).flatMap(([key, value]) =>
    key.startsWith(observationPrefix) && key !== legacyPulseAttribute && typeof value === "string"
      ? [[key.slice(observationPrefix.length), value]] : []));
  const response = recordedWestConsciousness(avpu?.kind === "coded" ? avpu.code : avpu && null, observations.consciousness);
  delete observations.confused;
  const confused = values("confused")[0];
  if (confused?.kind === "scalar" && typeof confused.value === "boolean") observations.confused = confused.value ? "yes" : "no";
  if (response) observations.consciousness = response;
  else delete observations.consciousness;
  return {
    calculation: !calculation
      ? UNASSESSED_DECISION_SUPPORT : calculation.status === "unassessed"
      ? { ...UNASSESSED_DECISION_SUPPORT, ...(calculation.physiology ? { physiology: calculation.physiology } : {}) }
      : { status: calculation.status, colour: calculation.colour,
        ...(calculation.criterionCode ? { criterionCode: calculation.criterionCode } : {}),
        ...(calculation.physiology ? { physiology: calculation.physiology } : {}) },
    ...(scale?.kind === "coded" ? { scale: scale.code } : {}),
    observations,
    findings: calculation || values("criteria").length || negative ? {
      criteria: values("criteria").flatMap((criterion) => criterion.kind === "coded" ? [criterion.code] : []),
      noWarningCriteria: negative?.kind === "scalar" && negative.value === true,
    } : undefined,
    override: value?.kind === "coded" && isTriageColour(value.code) &&
      typeof enteredBy === "string" && typeof enteredAt === "string" ? {
        colour: value.code,
        enteredBy,
        enteredAt,
        calculatedColourWhenSelected: isTriageColour(calculatedColourWhenSelected) ? calculatedColourWhenSelected : null,
        ...(typeof inheritedFromMeasurement === "string" ? { inheritedFromMeasurement } : {}),
      } : null,
  };
}

export function withVitalDecisionSupport(
  instance: EncounterGroupInstance,
  configuration: ClinicalDecisionSupportConfiguration,
  assessment: DraftDecisionSupportAssessment,
): EncounterGroupInstance {
  const { definition, fields } = configuration;
  const managed = [fields.overrideColour, fields.categories, fields.criteria, fields.noWarningCriteria, fields.newsScale, fields.physiologyScore, ...(fields.confused ? [fields.confused] : [])].map(decisionSupportElementKey);
  const observationPrefix = decisionSupportObservationAttribute("");
  const observationAttributes = Object.fromEntries(Object.entries(assessment.observations ?? {})
    .filter(([key, value]) => key !== "pulse" && key !== "confused" && (key !== "consciousness" || value === "C") && value !== "").map(([key, value]) => [decisionSupportObservationAttribute(key), value]));
  const elements = instance.elements.filter(({ id }) => !managed.includes(id)).map((element) => element.id !== "eVitals.01" ? element : ({
    ...element,
    values: element.values.map((value, index) => index > 0 ? value : {
      ...value,
      attributes: {
        ...Object.fromEntries(Object.entries(value.attributes ?? {}).filter(([key]) => !key.startsWith(observationPrefix))),
        // Retain the original reading as provenance when an older report is edited.
        ...(value.attributes?.[legacyPulseAttribute] !== undefined
          ? { "x-open-triage-legacy-west-pulse": value.attributes[legacyPulseAttribute] } : {}),
        ...observationAttributes,
      },
    }),
  }));
  const consciousness = assessment.observations?.consciousness;
  const code = consciousness && AVPU_CODES[consciousness];
  const avpuIndex = elements.findIndex(element => element.id === AVPU_ELEMENT);
  const previous = elements[avpuIndex]?.values[0];
  if (code && !(previous?.kind === "coded" && previous.code === code)) {
    const element = { id: AVPU_ELEMENT, values: [{ occurrenceId: previous?.occurrenceId ?? `${instance.instanceId}:avpu`,
      kind: "coded" as const, code }] };
    if (avpuIndex === -1) elements.push(element);
    else elements[avpuIndex] = element;
  } else if (consciousness === "" && avpuIndex !== -1) {
    elements.splice(avpuIndex, 1);
  }
  const confused = assessment.observations?.confused;
  if (fields.confused && (confused === "yes" || confused === "no")) {
    const key = decisionSupportElementKey(fields.confused);
    const previous = instance.elements.find(element => element.id === key)?.values[0];
    const value = confused === "yes";
    elements.push({ id: key, values: [previous?.kind === "scalar" && previous.value === value ? previous : {
      kind: "scalar", value, occurrenceId: previous?.occurrenceId ?? `${instance.instanceId}:confused`,
    }] });
  }
  function writeCodes(field: Exclude<keyof typeof fields, "confused">, codes: readonly string[], attributes?: EncounterElement["values"][number]["attributes"]) {
    if (!codes.length) return;
    const configured = fields[field];
    if (configured.datatype !== "coded") throw new Error(`Invalid decision support field: ${field}`);
    const key = decisionSupportElementKey(configured);
    const prior = instance.elements.find(({ id }) => id === key)?.values ?? [];
    elements.push({ id: key, values: codes.map((code) => ({
      occurrenceId: ((field === "overrideColour" || field === "newsScale") ? prior[0] : prior.find((value) => value.kind === "coded" && value.code === code))?.occurrenceId
        ?? (field === "overrideColour" ? `${instance.instanceId}:decision-support-override` : `${instance.instanceId}:decision-support:${field}:${code}`),
      kind: "coded", code, system: configured.codeSystem,
      display: configured.choices.find((choice) => choice.code === code)?.label,
      ...(attributes ? { attributes } : {}),
    })) });
  }
  if (assessment.scale) writeCodes("newsScale", [assessment.scale]);
  const score = assessment.calculation.physiology?.total;
  if (score != null) {
    const key = decisionSupportElementKey(fields.physiologyScore);
    const prior = instance.elements.find(({ id }) => id === key)?.values[0];
    elements.push({ id: key, values: [{ kind: "scalar", value: score,
      occurrenceId: prior?.occurrenceId ?? `${instance.instanceId}:decision-support:physiology-score` }] });
  }
  if (assessment.override) {
    const { colour, ...attributes } = assessment.override;
    writeCodes("overrideColour", [colour], attributes);
  }
  if (assessment.findings) {
    const { criteria, noWarningCriteria } = assessment.findings;
    const categoryCodes = decisionSupportFindingResult(definition, assessment.findings, vitalRecordedLocalTime(instance) ?? "").categoryCodes;
    writeCodes("criteria", criteria);
    writeCodes("categories", categoryCodes);
    if (noWarningCriteria) {
      const key = decisionSupportElementKey(fields.noWarningCriteria);
      const prior = instance.elements.find(({ id }) => id === key)?.values[0];
      elements.push({ id: key, values: [{ kind: "scalar", value: true,
        occurrenceId: prior?.occurrenceId ?? `${instance.instanceId}:decision-support:negative` }] });
    }
  }
  return {
    ...instance, elements,
    decisionSupportCalculation: { ...assessment.calculation, systemKey: definition.key, version: definition.version },
  };
}

export function chooseVitalOverride(assessment: DraftDecisionSupportAssessment, colour: TriageColour | null,
  enteredBy: string, enteredAt: string): DraftDecisionSupportAssessment {
  if ((assessment.override?.colour ?? null) === colour) return assessment;
  return { ...assessment, override: colour
    ? { colour, enteredBy, enteredAt, calculatedColourWhenSelected: assessment.calculation.colour }
    : null };
}
