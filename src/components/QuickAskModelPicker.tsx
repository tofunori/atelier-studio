// Qui répond à la question rapide : un seul bouton dans la rangée du champ,
// comme dans le chat, avec l'agent en plus puisqu'il se change ici.
import { ChevronDownIcon } from "lucide-react";
import { ProviderIcon } from "./icons";
import { Select } from "./Select";
import { RowButton } from "./ui";
import { FormRow, FormRows } from "./ui/FormRow";
import { Popover, PopoverContent, PopoverTrigger } from "./shadcn/popover";
import { effortLevelsFor, effortName } from "../lib/effortOrder";
import { t } from "../lib/i18n";
import { modelDisplayLabel, splitModelLabel } from "../lib/modelCatalog";
import { providerName } from "../lib/providerName";
import type { ProviderInfo } from "../lib/providers";
import { startingSelection, type QaDefaults, type QaSelection } from "../lib/quickAskModel";

const effortLabel = (level: string) => level ? effortName(level) : t("common.auto-default");

export function QuickAskModelPicker({ catalog, selection, defaults, onChange }: {
  catalog: ProviderInfo[];
  selection: QaSelection;
  defaults: QaDefaults;
  onChange: (selection: QaSelection) => void;
}) {
  const info = catalog.find((candidate) => candidate.id === selection.provider);
  const modelLabel = (model: string) => modelDisplayLabel(selection.provider, model, info?.modelLabels);
  const efforts = effortLevelsFor(info, selection.model);
  // Avant la détection, l'agent est connu et pas encore son modèle.
  const { route, name } = splitModelLabel(modelLabel(selection.model) || providerName(selection.provider));
  const effort = efforts.length > 1 ? effortLabel(selection.effort) : null;
  const summary = [t("qa.model-selector"), route + name, effort].filter(Boolean).join(" · ");
  const list = { compact: true, tooltip: false, portalContainer: null } as const;

  return (
    <Popover>
      <PopoverTrigger render={<RowButton className="mp-btn mp-model mp-effort" aria-label={summary} title={summary} />}>
        <ProviderIcon provider={selection.provider} />
        <span className="mp-model-label">
          {route && <span className="mp-route">{route}</span>}
          <span className="mp-name">{name}</span>
        </span>
        {effort && <span className="mp-effort-sum">{effort}</span>}
        <ChevronDownIcon data-icon="inline-end" aria-hidden="true" />
      </PopoverTrigger>
      <PopoverContent side="top" align="end" sideOffset={8} className="qa-model-pop" aria-label={t("qa.model-selector")}>
        <FormRows>
          <FormRow label={t("qa.provider")}>
            <Select
              {...list}
              title={t("qa.provider")}
              value={selection.provider}
              options={catalog.map((candidate) => ({
                value: candidate.id,
                label: candidate.kind === "api" ? candidate.label : providerName(candidate.id),
                icon: <ProviderIcon provider={candidate.id} />,
              }))}
              onChange={(id) => {
                const next = catalog.find((candidate) => candidate.id === id);
                if (next) onChange(startingSelection(next, defaults));
              }}
            />
          </FormRow>
          <FormRow label={t("qa.model")}>
            <Select
              {...list}
              title={t("qa.model")}
              value={selection.model}
              options={(info?.models ?? [selection.model]).map((model) => ({ value: model, label: modelLabel(model) }))}
              onChange={(model) => info && onChange(startingSelection(info, defaults, model))}
            />
          </FormRow>
          {effort && (
            <FormRow label={t("qa.effort")}>
              <Select
                {...list}
                title={t("qa.effort")}
                value={selection.effort}
                options={efforts.map((level) => ({ value: level, label: effortLabel(level) }))}
                onChange={(level) => onChange({ ...selection, effort: level })}
              />
            </FormRow>
          )}
        </FormRows>
      </PopoverContent>
    </Popover>
  );
}
