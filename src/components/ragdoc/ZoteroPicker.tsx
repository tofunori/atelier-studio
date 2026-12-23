// Les PDF de Zotero présents sur cet ordinateur, avec ce que Ragdoc en sait
// déjà. La liste prend la place de la file le temps de choisir ; ce qui est
// déjà importé, ou déjà dans la file, se lit mais ne se coche pas.
import { useState } from "react";
import { ChevronLeftIcon, RefreshCwIcon } from "lucide-react";
import { fileName, type ArticleJob } from "../../lib/articleImports";
import { t } from "../../lib/i18n";
import type { ZoteroPDF } from "../../lib/ragdocWorkspace";
import { Select } from "../Select";
import { Checkbox, CheckboxIndicator } from "../shadcn/checkbox";
import { Button } from "../ui/Button";
import { EmptyState } from "../ui/EmptyState";
import { IconButton } from "../ui/IconButton";
import { SearchField } from "../ui/SearchField";
import { BarGap, PaneBar } from "../ui/SurfaceBar";
import { strings, zoteroState, type ZoteroState } from "./ragdocModel";

const FILTERS = ["all", "missing", "indexed", "queue", "unknown"] as const;
type Filter = (typeof FILTERS)[number];

const titleOf = (item: ZoteroPDF) => item.title || fileName(item.path);
const factsOf = (item: ZoteroPDF) => [item.authors, item.year, item.journal].filter(Boolean).join(" · ");

function PdfRow({ item, state, picked, onPick, onRead }: {
  item: ZoteroPDF;
  state: ZoteroState;
  picked: boolean;
  onPick: (on: boolean) => void;
  onRead: (slug: string) => void;
}) {
  const s = strings();
  const facts = factsOf(item);
  return (
    <li className="rd-pdf" data-blocked={state.blocked || undefined}>
      <label className="rd-pdf-pick">
        <Checkbox disabled={state.blocked} checked={picked} onCheckedChange={(on) => onPick(on === true)}>
          <CheckboxIndicator />
        </Checkbox>
        <span className="rd-pdf-text">
          <span className="rd-pdf-title" title={titleOf(item)}>{titleOf(item)}</span>
          {facts && <span className="rd-pdf-facts">{facts}</span>}
        </span>
      </label>
      {state.kind === "indexed" && item.ragdocSource && (
        <Button size="sm" variant="ghost" onClick={() => onRead(item.ragdocSource!)}>{s.read}</Button>
      )}
      <span className="rd-pdf-state" title={s.statusHint[state.kind]}>{state.label}</span>
    </li>
  );
}

export function ZoteroPicker(p: {
  /** null tant que la première lecture n'a pas répondu. */
  items: ZoteroPDF[] | null;
  loading: boolean;
  jobs: ArticleJob[];
  onRefresh: () => void;
  onAdd: (items: ZoteroPDF[]) => void;
  onRead: (slug: string) => void;
  onClose: () => void;
}) {
  const s = strings();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [picked, setPicked] = useState<string[]>([]);

  const rows = (p.items ?? []).map((item) => ({ item, state: zoteroState(item, p.jobs) }));
  const needle = query.trim().toLowerCase();
  const visible = rows.filter(({ item, state }) => (filter === "all" || state.kind === filter)
    && (!needle || `${titleOf(item)} ${factsOf(item)}`.toLowerCase().includes(needle)));
  // Un PDF peut être indexé pendant qu'il est coché : il ne compte plus.
  const chosen = rows.filter(({ item, state }) => !state.blocked && picked.includes(item.key)).map(({ item }) => item);

  return (
    <section className="rd-pane" aria-label={s.zoteroRegion}>
      <PaneBar>
        <IconButton label={s.backToQueue} title={s.backToQueue} onClick={p.onClose}><ChevronLeftIcon /></IconButton>
        <span className="bar-title rd-pane-title">{s.zotero}</span>
        <SearchField
          placeholder={t("action.search")}
          aria-label={t("action.search")}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <Select
          ariaLabel={s.statusFilter}
          tooltip={false}
          value={filter}
          onChange={(next) => setFilter(next as Filter)}
          options={FILTERS.map((value) => ({ value, label: s.statusOptions[value] }))}
        />
        <BarGap />
        <IconButton
          label={s.refreshStatus}
          title={s.refreshStatus}
          className={p.loading ? "is-loading" : undefined}
          disabled={p.loading}
          onClick={p.onRefresh}
        >
          <RefreshCwIcon />
        </IconButton>
        <Button className="bar-act" disabled={!chosen.length} onClick={() => p.onAdd(chosen)}>{s.toQueue(chosen.length)}</Button>
      </PaneBar>
      {p.items === null
        ? <EmptyState title={s.zoteroLoading} />
        : visible.length === 0
          ? <EmptyState title={rows.length ? s.zoteroNone : s.zoteroEmpty} description={rows.length ? undefined : s.zoteroEmptyText} />
          : (
            <ul className="rd-pdfs">
              {visible.map(({ item, state }) => (
                <PdfRow
                  key={item.key}
                  item={item}
                  state={state}
                  picked={!state.blocked && picked.includes(item.key)}
                  onPick={(on) => setPicked((old) => (on ? [...old, item.key] : old.filter((key) => key !== item.key)))}
                  onRead={p.onRead}
                />
              ))}
            </ul>
          )}
    </section>
  );
}
