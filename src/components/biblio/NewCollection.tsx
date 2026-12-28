// Une collection neuve : son nom, et où elle va. L'article qu'on lit y est rangé
// du même geste.
import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { t } from "../../lib/i18n";
import { Input } from "../shadcn/input";
import { Button } from "../ui/Button";
import { InlineNotice } from "../ui/InlineNotice";
import { strings } from "./biblioModel";
import { foldText } from "./filter";
import { treeRows, type FilingRow } from "./filing";
import { FolderRow } from "./FolderRow";
import { pathOf, type Folder } from "./places";

/** Au-delà, zotero.org refuse le nom. */
export const NAME_MAX = 255;

export function NewCollection({ library, name: given, parent: asked, open: unfolded, onCreate, onCancel }: {
  /** La bibliothèque de l'article, avec ses collections. */
  library: Folder;
  name: string;
  parent: Folder;
  /** Les dossiers dépliés dans le menu : ils le restent. */
  open: ReadonlySet<string>;
  /** Ce que Zotero a refusé, en une phrase ; rien si c'est fait. */
  onCreate: (name: string, parent: Folder) => Promise<string | null>;
  onCancel: () => void;
}) {
  const s = strings();
  const [name, setName] = useState(given);
  const [place, setPlace] = useState(asked.place);
  // Le dossier demandé se voit, même trouvé par une recherche.
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set([...unfolded, ...pathOf(asked).slice(0, -1).map((folder) => folder.place)]));
  const [waiting, setWaiting] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);

  const rows: FilingRow[] = [{ key: library.place, folder: library, depth: 0, flat: true }, ...treeRows(library.children, open, 1)];
  const at = Math.max(rows.findIndex(({ folder }) => folder.place === place), 0);
  const parent = rows[at].folder;
  const wanted = name.trim();
  const there = !!wanted && parent.children.some((folder) => foldText(folder.name) === foldText(wanted));
  const ready = !!wanted && !there && !waiting;
  // Le parent choisi reste en vue, à l'ouverture comme au clavier.
  useLayoutEffect(() => {
    list.current?.querySelector("[aria-selected=true]")?.scrollIntoView({ block: "nearest" });
  }, [place]);

  function fold(folder: Folder, on: boolean) {
    const next = new Set(open);
    if (on) next.add(folder.place); else next.delete(folder.place);
    setOpen(next);
    // Replier par-dessus l'endroit choisi choisit ce qui le contient.
    if (!on && pathOf(parent).includes(folder)) setPlace(folder.place);
  }
  async function create() {
    if (!ready) return;
    setWaiting(true);
    const refused = await onCreate(wanted, parent);
    setWaiting(false);
    setRefusal(refused);
    field.current?.focus();
  }
  function onKeyDown(event: KeyboardEvent) {
    const inList = event.currentTarget === list.current;
    if (event.key === "Enter") void create();
    else if (event.key === "Escape") onCancel();
    else if (event.key === "ArrowDown" && !inList) list.current?.focus();
    else if (event.key === "ArrowDown") setPlace(rows[Math.min(at + 1, rows.length - 1)].folder.place);
    else if (event.key === "ArrowUp" && inList && at === 0) field.current?.focus();
    else if (event.key === "ArrowUp" && inList) setPlace(rows[at - 1].folder.place);
    else if (inList && (event.key === "ArrowRight" || event.key === "ArrowLeft")) fold(parent, event.key === "ArrowRight");
    else return;
    event.preventDefault();
    event.stopPropagation();
  }

  return (
    <>
      <Input ref={field} autoFocus className="biblio-naming" maxLength={NAME_MAX} value={name} placeholder={s.collectionName} aria-label={s.collectionName} onChange={(event) => setName(event.target.value)} onKeyDown={onKeyDown} />
      <p id="biblio-create-in" className="biblio-filing-title">{s.createIn}</p>
      <div
        ref={list}
        role="listbox"
        tabIndex={0}
        aria-labelledby="biblio-create-in"
        aria-activedescendant={`biblio-create-${at}`}
        className="biblio-filing-list biblio-create-list"
        onMouseDown={(event) => event.preventDefault()}
        onKeyDown={onKeyDown}
      >
        {rows.map((row, i) => (
          <FolderRow key={row.key} id={`biblio-create-${i}`} row={row} open={open.has(row.folder.place)} checked={i === at} cursor={false} onPick={(folder) => setPlace(folder.place)} onFold={fold} />
        ))}
      </div>
      {refusal && <InlineNotice tone="warning" className="biblio-filing-note">{refusal}</InlineNotice>}
      <div className="biblio-filing-line" role="separator" />
      <div className="biblio-filing-foot">
        <span className="biblio-filing-hint" role="status">{there && s.alreadyThere}</span>
        <Button variant="ghost" size="sm" onClick={onCancel}>{t("action.cancel")}</Button>
        <Button size="sm" disabled={!wanted || there} loading={waiting} onClick={() => void create()}>{s.create}</Button>
      </div>
    </>
  );
}
