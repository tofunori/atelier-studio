// Table des modèles : une ligne par modèle, rangées par fournisseur.
// Présentationnelle : ni socket ni réglages, tout remonte par callback.
//
// Le fournisseur et son état sont dits une fois, en tête de groupe. Répétés à
// chaque ligne, ils prenaient deux colonnes sans rien ajouter, et poussaient
// l'identifiant sous le nom : il a maintenant sa colonne, sur la même ligne.
import type { KeyboardEvent } from "react";
import { useRef } from "react";
import { EmptyState, RowButton, SearchField, Select } from "../../ui";
import { ProviderIcon, StarIcon } from "../../icons";
import { effortName } from "../../../lib/effortOrder";
import { t } from "../../../lib/i18n";
import { cn } from "../../../lib/utils";
import type { ModelRow } from "./buildModelRows";
import "./ModelsGrid.css";

type RowActions = {
  onSetDefault: (row: ModelRow) => void;
  onToggleFavorite: (row: ModelRow) => void;
  onSetEffort: (row: ModelRow, effort: string) => void;
};

function countLabel(n: number): string {
  const key = n === 1 ? "settings.models-grid.count-one" : "settings.models-grid.count-other";
  return t(key, { count: n });
}

export function ModelsGrid(props: RowActions & {
  rows: ModelRow[];
  filter: string;
  onFilterChange: (value: string) => void;
  /** Feuille étroite (SectionProps.narrow) : les mêmes lignes et les mêmes
   *  groupes ARIA, sans <table>, l'identifiant sous le nom. */
  compact?: boolean;
}) {
  const { rows, filter, onFilterChange, compact = false, onSetDefault, onToggleFavorite, onSetEffort } = props;
  const actions = { onSetDefault, onToggleFavorite, onSetEffort };

  // buildModelRows itère fournisseur par fournisseur : un découpage en
  // tronçons suffit. Si un tri venait un jour s'intercaler, un fournisseur
  // coupé en deux aurait deux groupes de boutons radio.
  const groups: ModelRow[][] = [];
  for (const row of rows) {
    const last = groups[groups.length - 1];
    if (last && last[0].provider === row.provider) last.push(row);
    else groups.push([row]);
  }
  const body = groups.map((group) => (
    <ProviderGroup key={group[0].key} rows={group} compact={compact} {...actions} />
  ));

  return (
    <div className="mg-root">
      <div className="mg-toolbar">
        <SearchField
          className="mg-search"
          placeholder={t("settings.models-grid.filter-ph")}
          aria-label={t("settings.models-grid.filter-ph")}
          value={filter}
          onChange={(event) => onFilterChange(event.target.value)}
        />
        <span className="mg-count">{countLabel(rows.length)}</span>
      </div>

      {rows.length === 0 ? (
        // Vide pour deux raisons : aucun fournisseur actif, ou un filtre qui
        // ne trouve rien.
        <EmptyState
          title={t("settings.models-grid.empty-title")}
          description={filter.trim() ? t("settings.model-no-match") : t("settings.models-grid.empty-desc")}
        />
      ) : compact ? (
        <div className="mg-scroll">{body}</div>
      ) : (
        <div className="mg-scroll">
          <table className="mg-table">
            <colgroup>
              <col className="mg-col-model" />
              <col />
              <col className="mg-col-effort" />
              <col className="mg-col-favorite" />
            </colgroup>
            {/* Les colonnes se lisent d'elles-mêmes à l'écran ; leurs noms
                restent pour les technologies d'assistance. */}
            <thead>
              <tr>
                {(["model", "id", "effort", "favorite"] as const).map((column) => (
                  <th key={column} scope="col">
                    <span className="tw:sr-only">{t(`settings.models-grid.${column}`)}</span>
                  </th>
                ))}
              </tr>
            </thead>
            {body}
          </table>
        </div>
      )}
    </div>
  );
}

/** Un palier réglé puis disparu du catalogue reste visible, donc effaçable. */
const effortLevels = (row: ModelRow) =>
  row.efforts.includes(row.effort) ? row.efforts : [...row.efforts, row.effort];

/** Un fournisseur = un groupe de boutons radio : un seul modèle par défaut.
 *  Seule la ligne cochée (à défaut la première) se prend au clavier ; les
 *  flèches, Début et Fin déplacent le choix dans le groupe. Sans cela, un
 *  fournisseur qui publie des centaines de modèles demanderait autant de Tab
 *  pour en sortir. */
function ProviderGroup(props: RowActions & { rows: ModelRow[]; compact: boolean }) {
  const { rows, compact, onSetDefault, onToggleFavorite, onSetEffort } = props;
  const body = useRef<HTMLElement | null>(null);
  const setBody = (element: HTMLElement | null) => { body.current = element; };
  const { provider, providerLabel, status, reason } = rows[0];
  const off = status !== "ready";
  const tabbable = Math.max(0, rows.findIndex((row) => row.isDefault));
  const adjustable = rows.some((row) => effortLevels(row).length > 1);

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const radios = [...(body.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]') ?? [])];
    const current = radios.indexOf(document.activeElement as HTMLButtonElement);
    if (current === -1) return; // le focus est sur l'effort ou l'étoile
    const next = event.key === "ArrowDown" || event.key === "ArrowRight" ? (current + 1) % rows.length
      : event.key === "ArrowUp" || event.key === "ArrowLeft" ? (current - 1 + rows.length) % rows.length
      : event.key === "Home" ? 0
      : event.key === "End" ? rows.length - 1
      : -1;
    if (next === -1) return;
    event.preventDefault();
    onSetDefault(rows[next]);
    radios[next]?.focus();
  };

  const title = (
    <span className="mg-provider">
      <ProviderIcon provider={provider} size={14} />
      {providerLabel}
      {off && reason && <span className="mg-reason">{reason}</span>}
    </span>
  );
  const items = rows.map((row, index) => (
    <ModelLine
      key={row.key}
      row={row}
      compact={compact}
      tabbable={index === tabbable}
      onSetDefault={onSetDefault}
      onToggleFavorite={onToggleFavorite}
      onSetEffort={onSetEffort}
    />
  ));
  const group = {
    ref: setBody,
    role: "radiogroup",
    className: cn("mg-group", off && "mg-group--off"),
    "aria-label": t("settings.models-grid.default-group", { provider: providerLabel }),
    onKeyDown,
  };

  return compact ? (
    <div {...group}>
      <div className="mg-head">{title}</div>
      {items}
    </div>
  ) : (
    <tbody {...group}>
      <tr>
        <th scope="rowgroup" colSpan={2} className="mg-head">{title}</th>
        <td className="mg-head" aria-hidden="true">{adjustable && t("settings.models-grid.effort")}</td>
        <td className="mg-head" aria-hidden="true" />
      </tr>
      {items}
    </tbody>
  );
}

function ModelLine(props: RowActions & { row: ModelRow; compact: boolean; tabbable: boolean }) {
  const { row, compact, tabbable, onSetDefault, onToggleFavorite, onSetEffort } = props;
  // Un modèle sans nom connu porte son identifiant : ne pas l'écrire deux fois.
  const named = row.label !== row.modelId;
  const levels = effortLevels(row);

  const pick = (
    <RowButton
      role="radio"
      aria-checked={row.isDefault}
      aria-label={t("settings.models-grid.default-for", { model: row.label })}
      title={named ? undefined : row.modelId}
      className="mg-pick"
      tabIndex={tabbable ? 0 : -1}
      onClick={() => { if (!row.isDefault) onSetDefault(row); }}
    >
      <span className="mg-ring" aria-hidden="true" />
      <span className="mg-name">
        <span className={cn("mg-label", !named && "mg-id")}>{row.label}</span>
        {compact && named && <span className="mg-id">{row.modelId}</span>}
      </span>
    </RowButton>
  );
  // Rien à choisir : pas de menu à une seule entrée.
  const effort = levels.length > 1 && (
    <Select
      compact
      className={cn("mg-effort", row.effort && "mg-effort--set")}
      ariaLabel={`${t("settings.models-grid.effort")} · ${row.label}`}
      value={row.effort}
      onChange={(value) => onSetEffort(row, value)}
      options={levels.map((level) => ({
        value: level,
        label: level ? effortName(level) : t("settings.models-grid.effort-default"),
      }))}
    />
  );
  const favorite = (
    <RowButton
      aria-pressed={row.isFavorite}
      aria-label={t(row.isFavorite ? "settings.models-grid.favorite-remove" : "settings.models-grid.favorite-add", { model: row.label })}
      className="mg-fav"
      onClick={() => onToggleFavorite(row)}
    >
      <StarIcon size={14} />
    </RowButton>
  );

  return compact ? (
    <div className="mg-row">{pick}{effort}{favorite}</div>
  ) : (
    <tr className="mg-row">
      <td colSpan={named ? 1 : 2}>{pick}</td>
      {named && <td className="mg-id" title={row.modelId}>{row.modelId}</td>}
      <td>{effort}</td>
      <td>{favorite}</td>
    </tr>
  );
}
