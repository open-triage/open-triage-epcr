import type { CatalogDraftCustomElement } from "./index.js";

export const WEST_A_DECISION_SUPPORT_KEY = "west-a-2025";

/** NEMSIS Level of Responsiveness, eVitals.26. */
export const AVPU_ELEMENT = "eVitals.26";
export const AVPU_CODES: Readonly<Record<string, string>> = {
  A: "3326001", V: "3326003", P: "3326005", U: "3326007",
};

export function avpuResponse(code: unknown): string | undefined {
  return Object.keys(AVPU_CODES).find(response => AVPU_CODES[response] === code);
}

/** The five-choice historical scale recorded confusion independently of a NEMSIS AVPU value. */
export function recordedWestConsciousness(avpuCode: string | null | undefined, legacy: string | undefined) {
  if (legacy === "C" || avpuCode === undefined) return legacy;
  return avpuResponse(avpuCode);
}

export function westConsciousnessForScore(observations: Readonly<Record<string, string>>) {
  const response = observations.consciousness;
  return observations.confused === "yes" && (!response || response === "A") ? "C" : response;
}

export type DecisionSupportSystemKey = typeof WEST_A_DECISION_SUPPORT_KEY;
export type TriageColour = "green" | "yellow" | "orange" | "red";
type LocalizedLabel = { en: string; sv: string };

export interface DecisionSupportCriterion {
  id: string;
  text: string;
  displayLabel?: string;
  triage_color: TriageColour;
  population?: "paediatric";
  navigateToCategory?: string;
  time_window?: string;
}

export interface DecisionSupportCategory {
  id: string;
  category: string;
  displayLabel?: string;
  criteria: DecisionSupportCriterion[];
  subcategories?: DecisionSupportCategory[];
  combineSubcategoriesInPicker?: boolean | string;
  criterionLabelSuffix?: LocalizedLabel;
}

export interface DecisionSupportNumericInput {
  element: string;
  unit: string;
  precision: number;
  minValue: number;
  maxValue: number;
  /** Compatibility with pinned WEST definitions that offered a separate pulse observation. */
  preferMeasuredHeartRateOverPulse?: boolean;
  nonNumericValue?: string;
}

export interface DecisionSupportBand {
  minInclusive: number | null;
  maxInclusive: number | null;
  points: number;
}

type BandedScoreTable = { bands: DecisionSupportBand[] };

export type DecisionSupportScoreTable = BandedScoreTable
  | { pointsByValue: Record<string, number> }
  | { branchOn: string; branches: Record<string, BandedScoreTable> };

export interface DecisionSupportScale {
  label: LocalizedLabel;
  scoreName: string;
  tablesByInput: Record<string, string>;
  colourRules: string;
}

export interface DecisionSupportDefinition {
  schemaVersion: 1;
  key: DecisionSupportSystemKey;
  name: string;
  version: string;
  catalogKey: string;
  activation: { adminSetting: "decisionSupportSystem"; value: DecisionSupportSystemKey;
    scope: "installation"; activeByDefault: false; pinVersionOnEncounter: true };
  assessment: {
    group: string;
    colourPriority: TriageColour[];
    elements: {
      categories: { kind: "custom"; multiple: true };
      criteria: { kind: "custom"; multiple: true; filterOptionsBy: "categories";
        noneOption: { code: string; label: LocalizedLabel; scope: "category"; exclusiveWithinCategory: true } };
      confused?: { kind: "custom"; type: "explicitBoolean" };
      noWarningCriteria: { kind: "custom"; type: "explicitBoolean" };
      newsScale: { kind: "custom"; defaultValue: string; label: LocalizedLabel;
        values: Record<string, DecisionSupportScale> };
      physiologyScore: { kind: "calculated"; type: "integer"; label: LocalizedLabel; readOnly: true };
      overrideColour: { kind: "custom"; type: "triageColour" };
    };
    carryFromPrecedingMeasurement: string[];
    optionSemantics: { time_window: { windows: Record<string, { startInclusive: string; endExclusive: string }> } };
    result: {
      overrideAllowed: TriageColour[];
      redIsDefinitiveWithIncompleteInputs: boolean;
      greenRequires: string[];
      unsupportedDraft: { indicatorColour: string; label: LocalizedLabel };
      provisionalLabel: LocalizedLabel;
      finalization: { requiredElement: string; onMissing: string; message: LocalizedLabel };
    };
  };
  inputs: Record<string, DecisionSupportNumericInput | { values: string[]; explicit: true }>;
  scoreTables: Record<string, DecisionSupportScoreTable>;
  colourRules: { evaluation: "firstMatchingRule" } & Record<string, undefined | "firstMatchingRule" |
    Array<{ colour: TriageColour; minTotal?: number; anyComponentAtLeast?: number }>>;
  triage_colors: Record<TriageColour, string>;
  categories: DecisionSupportCategory[];
}

export type DecisionSupportFieldName = keyof DecisionSupportDefinition["assessment"]["elements"];
export type DecisionSupportCatalogElement = CatalogDraftCustomElement & {
  /** Shipped elements are defined by the versioned decision support artifact. */
  decisionSupportField: DecisionSupportFieldName;
  integer?: true;
  readOnly?: true;
};

export interface ClinicalDecisionSupportConfiguration {
  definition: DecisionSupportDefinition;
  fields: Record<Exclude<DecisionSupportFieldName, "confused">, DecisionSupportCatalogElement> & { confused?: DecisionSupportCatalogElement };
}

export function decisionSupportPickerCategories(categories: readonly DecisionSupportCategory[]): DecisionSupportCategory[] {
  return categories.flatMap((category) => {
    if (category.combineSubcategoriesInPicker || !category.subcategories) return [category];
    return decisionSupportPickerCategories(category.subcategories);
  });
}

export function decisionSupportCategoryCriteria(category: DecisionSupportCategory): Array<{
  criterion: DecisionSupportCriterion;
  labelSuffix?: LocalizedLabel;
}> {
  return [
    ...category.criteria.map((criterion) => ({ criterion, labelSuffix: category.criterionLabelSuffix })),
    ...(category.subcategories ?? []).flatMap(decisionSupportCategoryCriteria),
  ];
}

export function isSelectableDecisionSupportCriterion(criterion: DecisionSupportCriterion): boolean {
  return criterion.population !== "paediatric" && !criterion.navigateToCategory;
}

export interface DecisionSupportPhysiology {
  readonly points: Readonly<Record<string, number>>;
  readonly total: number | null;
  readonly colour: TriageColour | null;
}

export type DecisionSupportCalculation = (
  | { readonly status: "unassessed"; readonly colour: null }
  | { readonly status: "provisional" | "definitive"; readonly colour: TriageColour; readonly criterionCode?: string }
) & { readonly physiology?: DecisionSupportPhysiology };

export type FinalizedDecisionSupportCalculation = DecisionSupportCalculation & {
  readonly systemKey: DecisionSupportSystemKey;
  readonly version: string;
};

export interface DecisionSupportOverride {
  readonly colour: TriageColour;
  readonly enteredBy: string;
  readonly enteredAt: string;
  readonly calculatedColourWhenSelected: TriageColour | null;
  readonly inheritedFromMeasurement?: string;
}

export interface DraftDecisionSupportAssessment {
  readonly calculation: DecisionSupportCalculation;
  readonly override: DecisionSupportOverride | null;
  readonly findings?: DecisionSupportFindings;
  readonly scale?: string;
  readonly observations?: Readonly<Record<string, string>>;
}

export const UNASSESSED_DECISION_SUPPORT: DecisionSupportCalculation = { status: "unassessed", colour: null };

export function isTriageColour(value: unknown): value is TriageColour {
  return value === "green" || value === "yellow" || value === "orange" || value === "red";
}

export function effectiveDecisionSupportColour(
  calculation: DecisionSupportCalculation, overrideColour?: TriageColour | null,
): TriageColour | null {
  return overrideColour ?? calculation.colour;
}

export function decisionSupportElementKey(field: Pick<DecisionSupportCatalogElement, "namespace" | "slug">): string {
  return `${field.namespace}.${field.slug}`;
}

export interface DecisionSupportFindings {
  readonly criteria: readonly string[];
  readonly noWarningCriteria: boolean;
}

export const EMPTY_DECISION_SUPPORT_FINDINGS: DecisionSupportFindings = { criteria: [], noWarningCriteria: false };

export function decisionSupportNegativeCode(definition: DecisionSupportDefinition, categoryId: string): string {
  return `${categoryId}.${definition.assessment.elements.criteria.noneOption.code}`;
}

export function decisionSupportCriterionLabel(criterion: DecisionSupportCriterion, suffix?: LocalizedLabel,
  language: keyof LocalizedLabel = "en"): string {
  const label = criterion.displayLabel ?? criterion.text;
  return suffix ? `${label} · ${suffix[language]}` : label;
}

export function decisionSupportCriterionAvailable(definition: DecisionSupportDefinition, criterion: DecisionSupportCriterion,
  localTime: string): boolean {
  if (criterion.population === "paediatric") return false;
  if (!criterion.time_window) return true;
  const window = definition.assessment.optionSemantics.time_window.windows[criterion.time_window];
  return !!window && /^([01]\d|2[0-3]):[0-5]\d$/.test(localTime) &&
    localTime >= window.startInclusive && localTime < window.endExclusive;
}

/** Use the offset recorded with the measurement on both sides of synchronization. */
export function decisionSupportMeasurementLocalTime(instant: string | Date, utcOffsetMinutes = 0): string {
  const time = new Date(instant).getTime();
  return Number.isFinite(time) ? new Date(time + utcOffsetMinutes * 60_000).toISOString().slice(11, 16) : "";
}

export function decisionSupportFindingCategories(definition: DecisionSupportDefinition, selectedCodes: readonly string[]) {
  const selected = new Set(selectedCodes);
  return decisionSupportPickerCategories(definition.categories).map((category) => ({
    category,
    negative: selected.has(decisionSupportNegativeCode(definition, category.id)),
    criteria: decisionSupportCategoryCriteria(category).filter(({ criterion }) =>
      isSelectableDecisionSupportCriterion(criterion) && selected.has(criterion.id)),
  })).filter(({ negative, criteria }) => negative || criteria.length);
}

export function decisionSupportFindingResult(definition: DecisionSupportDefinition, findings: DecisionSupportFindings,
  localTime: string) {
  const categories = decisionSupportFindingCategories(definition, findings.criteria);
  const represented = categories.reduce((total, category) => total + category.criteria.length + Number(category.negative), 0);
  const available = categories.flatMap(({ criteria }) => criteria)
    .filter(({ criterion }) => decisionSupportCriterionAvailable(definition, criterion, localTime));
  const priority = definition.assessment.colourPriority;
  const highest = available.reduce<typeof available[number] | undefined>((best, item) =>
    !best || priority.indexOf(item.criterion.triage_color) > priority.indexOf(best.criterion.triage_color) ? item : best, undefined);
  const explicitNoWarningCriteria = findings.noWarningCriteria || (categories.length > 0 && categories.every(({ negative }) => negative));
  return {
    valid: findings.criteria.length === represented && !categories.some(({ negative, criteria }) => negative && criteria.length) &&
      !(findings.noWarningCriteria && highest && highest.criterion.triage_color !== "green"),
    categoryCodes: categories.map(({ category }) => category.id),
    highest,
    explicitNoWarningCriteria,
  };
}

/** Incomplete physiology can support yellow or orange provisionally, and red definitively. */
export function calculateDecisionSupportFindings(definition: DecisionSupportDefinition,
  result: ReturnType<typeof decisionSupportFindingResult>, physiology?: DecisionSupportPhysiology): DecisionSupportCalculation {
  const evidence = physiology ? { physiology } : {};
  if (!result.valid) return { ...UNASSESSED_DECISION_SUPPORT, ...evidence };

  const priority = definition.assessment.colourPriority;
  const criterion = result.highest?.criterion;
  const clinicalColour = criterion?.triage_color;
  const physiologicColour = physiology?.colour;
  const findingDrives = clinicalColour !== undefined &&
    (physiologicColour == null || priority.indexOf(clinicalColour) >= priority.indexOf(physiologicColour));
  const colour = findingDrives ? clinicalColour : physiologicColour;
  const complete = physiology?.total != null;
  const { greenRequires, redIsDefinitiveWithIncompleteInputs } = definition.assessment.result;
  if (!colour || (colour === "green" && (
    (greenRequires.includes("completePhysiology") && !complete) ||
    (greenRequires.includes("explicitNoWarningCriteria") && !result.explicitNoWarningCriteria)
  ))) return { ...UNASSESSED_DECISION_SUPPORT, ...evidence };

  const definitive = complete || (colour === "red" && redIsDefinitiveWithIncompleteInputs);
  return { status: definitive ? "definitive" : "provisional", colour, ...evidence,
    ...(findingDrives && criterion ? { criterionCode: criterion.id } : {}) };
}

export function decisionSupportScale(definition: DecisionSupportDefinition, scale?: string): string {
  const configured = definition.assessment.elements.newsScale;
  return scale && Object.hasOwn(configured.values, scale) ? scale : configured.defaultValue;
}

export function decisionSupportObservationAttribute(input: string): string {
  return `decisionSupportObservation:${input}`;
}

export function decisionSupportExplicitInputs(definition: DecisionSupportDefinition, scale: string) {
  return Object.keys(definition.assessment.elements.newsScale.values[scale]?.tablesByInput ?? {})
    .flatMap((key) => {
      const input = definition.inputs[key];
      if (input && "values" in input) return [{ key, values: input.values }];
      return [];
    });
}

function numericObservation(value: string | number | undefined, input: DecisionSupportNumericInput): number | undefined {
  if (typeof value === "string" && !/^[+-]?\d+(?:[.,]\d+)?$/.test(value.trim())) return undefined;
  const number = typeof value === "string" ? Number(value.trim().replace(",", ".")) : value;
  if (number === undefined || !Number.isFinite(number) || number < input.minValue || number > input.maxValue) return undefined;
  const scaled = number * 10 ** input.precision;
  return Math.abs(scaled - Math.round(scaled)) <= Number.EPSILON * Math.max(1, Math.abs(scaled)) * 2 ? number : undefined;
}

export function decisionSupportPhysiology(
  definition: DecisionSupportDefinition,
  scale: string,
  measurements: Readonly<Record<string, string | number>>,
  observations: Readonly<Record<string, string>> = {},
): DecisionSupportPhysiology {
  const configured = definition.assessment.elements.newsScale.values[scale];
  if (!configured) return { points: {}, total: null, colour: null };
  const tables = Object.entries(configured.tablesByInput);
  const points: Record<string, number> = {};
  for (const [key, tableKey] of tables) {
    const input = definition.inputs[key];
    const table = definition.scoreTables[tableKey];
    if (!input || !table) continue;
    if ("pointsByValue" in table) {
      const choice = key === "consciousness" ? westConsciousnessForScore(observations) : observations[key];
      const score = choice !== undefined && "values" in input && input.values.includes(choice) ? table.pointsByValue[choice] : undefined;
      if (score !== undefined) points[key] = score;
      continue;
    }
    if (!("element" in input)) continue;
    const measured = measurements[input.element];
    const raw = input.preferMeasuredHeartRateOverPulse && (measured === undefined || measured === "")
      ? observations.pulse : measured;
    const value = numericObservation(raw, input);
    const branch = "branchOn" in table ? observations[table.branchOn] : undefined;
    const bands = "bands" in table ? table.bands : branch ? table.branches[branch]?.bands : undefined;
    const match = value === undefined ? undefined : bands?.find(({ minInclusive, maxInclusive }) =>
      (minInclusive === null || value >= minInclusive) && (maxInclusive === null || value <= maxInclusive));
    if (match) points[key] = match.points;
  }

  const observed = Object.values(points);
  const subtotal = observed.reduce((sum, score) => sum + score, 0);
  const rules = definition.colourRules[configured.colourRules];
  const colour = Array.isArray(rules) ? rules.find((rule) =>
    (rule.minTotal !== undefined || rule.anyComponentAtLeast !== undefined) &&
    (rule.minTotal === undefined || subtotal >= rule.minTotal) &&
    (rule.anyComponentAtLeast === undefined || observed.some((score) => score >= rule.anyComponentAtLeast!)))?.colour : undefined;
  return {
    points,
    total: observed.length === tables.length ? subtotal : null,
    colour: observed.length ? colour ?? null : null,
  };
}
