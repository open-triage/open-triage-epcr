import { useId } from "react";
import { decisionSupportElementKey, decisionSupportFindingCategories, decisionSupportNegativeCode, type DecisionSupportDefinition, type DecisionSupportCatalogElement, type EncounterGroupInstance, type EncounterValue } from "@open-triage/contracts";
import { localizedDecisionSupportDefinition } from "../app/decision-support-localization";
import { resolveMessage } from "../app/localization";
import { ClinicalSearchableSelect } from "./clinical-searchable-select";
import { StationaryPickerLegend } from "./stationary-picker-label";
import { customValues } from "./repeated-custom-fields";

export function StationaryWestField({ field, instance, language, disabled, findingsDefinition, onChange }: {
  field: DecisionSupportCatalogElement;
  instance: EncounterGroupInstance;
  language: string;
  disabled: boolean;
  findingsDefinition?: DecisionSupportDefinition;
  onChange: (value?: EncounterValue, previousId?: string) => void;
}) {
  const id = useId();
  const localized = language === "sv" ? field.localization?.sv : undefined;
  const label = localized?.label || field.title;
  const values = customValues(instance, field);
  const first = values[0];
  const t = (key: string) => resolveMessage(language, key);
  let control;
  if (field.datatype === "coded") {
    const multiple = field.recurrence === "multiple";
    const selected = values.flatMap(value => value.kind === "coded" ? [value.code] : []);
    const categoryLabels = new Map<string, string>();
    if (findingsDefinition) {
      const definition = localizedDecisionSupportDefinition(findingsDefinition, language);
      for (const { category, criteria, negative } of decisionSupportFindingCategories(definition, field.choices.map(choice => choice.code))) {
        const name = category.displayLabel ?? category.category;
        for (const { criterion } of criteria) categoryLabels.set(criterion.id, name);
        if (negative) categoryLabels.set(decisionSupportNegativeCode(definition, category.id), name);
      }
    }
    const options = field.choices.map(choice => {
      const finding = language === "sv" ? choice.localization?.sv?.label || choice.label : choice.label;
      const category = categoryLabels.get(choice.code);
      return { key: choice.code, label: category ? resolveMessage(language, "stationary.westCategoryFinding", { category, finding }) : finding };
    });
    control = <ClinicalSearchableSelect label={label} disabled={disabled}
      value={multiple ? undefined : selected[0]} values={multiple ? selected : undefined}
      options={!multiple && first ? [{ key: "", label: t("stationary.remove") }, ...options] : options}
      onChange={code => {
        const previous = multiple ? values.find(value => value.kind === "coded" && value.code === code) : first;
        if (!code || (multiple && previous)) return onChange(undefined, previous?.occurrenceId);
        const choice = field.choices.find(option => option.code === code);
        if (choice) onChange({ kind: "coded", code, system: field.codeSystem, display: choice.label,
          occurrenceId: previous?.occurrenceId ?? crypto.randomUUID() }, previous?.occurrenceId);
      }} />;
  } else if (field.datatype === "boolean") {
    control = <select aria-label={label} disabled={disabled} value={first?.kind === "scalar" ? String(first.value) : ""}
      onChange={event => onChange(event.target.value ? { kind: "scalar", value: event.target.value === "true",
        occurrenceId: first?.occurrenceId ?? crypto.randomUUID() } : undefined, first?.occurrenceId)}>
      <option value="">{t("clinicalSelect.chooseValue")}</option>
      <option value="true">{t("review.yes")}</option><option value="false">{t("review.no")}</option>
    </select>;
  } else {
    control = <output aria-label={label}>{first?.kind === "scalar" ? String(first.value) : t("stationary.notRecorded")}</output>;
  }
  return <fieldset className="stationary-field-control stationary-coded-field" data-element-id={decisionSupportElementKey(field)}>
    <StationaryPickerLegend label={label} tooltipId={id} tooltip={localized?.description || field.definition} />
    {control}
  </fieldset>;
}
