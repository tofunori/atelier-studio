// « Nouveau document » : un nom, un modèle, un dossier. Le fichier est créé par
// le serveur de la galerie (POST /docx/new, en Rust).
import { useRef, useState, type FormEvent } from "react";
import { PlusIcon } from "../icons";
import { Input } from "../shadcn/input";
import { Button, IconButton, Popover, PopoverContent, PopoverTitle, PopoverTrigger, RowButton, Select, showError } from "../ui";
import { docsText } from "./text";

type Template = "blank" | "article" | "copy";

export function NewDocument({ origin, paths, compact, onCreated }: {
  /** Serveur du projet ; absent tant qu'il n'a pas démarré. */
  origin: string | null;
  /** Les documents que l'on peut copier, le plus récent d'abord. */
  paths: string[];
  /** À la suite des onglets : un « + » seul. */
  compact?: boolean;
  onCreated: (path: string) => void;
}) {
  const s = docsText();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [template, setTemplate] = useState<Template>("article");
  const [from, setFrom] = useState("");
  const [dir, setDir] = useState("documents");
  const [busy, setBusy] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const source = from || paths[0] || "";

  const templates: { id: Template; label: string; hint: string }[] = [
    { id: "blank", label: s.blank, hint: s.blankHint },
    { id: "article", label: s.article, hint: s.articleHint },
    { id: "copy", label: s.copy, hint: s.copyHint },
  ];

  async function create() {
    if (!origin || busy) return;
    setBusy(true);
    try {
      const res = await fetch(`${origin}/docx/new`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: name.trim() || s.untitled, dir: dir.trim().replace(/\/+$/, ""), template, from: template === "copy" ? source : undefined }),
      });
      const data = await res.json() as { path?: string; error?: string };
      if (!res.ok || !data.path) throw new Error(data.error || res.statusText);
      setOpen(false);
      setName("");
      onCreated(data.path);
    } catch (error) {
      showError(s.failed(error instanceof Error ? error.message : String(error)));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Popover open={open} onOpenChange={(next) => { setOpen(next); if (next) window.setTimeout(() => nameRef.current?.focus(), 0); }}>
      <PopoverTrigger disabled={!origin} render={compact
        ? <IconButton label={s.create} title={s.create}><PlusIcon /></IconButton>
        : <Button variant="ghost" className="bar-act" title={s.create}><PlusIcon /><span className="bar-name">{s.create}</span></Button>} />
      <PopoverContent side="bottom" align={compact ? "start" : "end"} plain className="docs-pop">
        <PopoverTitle className="docs-pop-title">{s.create}</PopoverTitle>
        <form onSubmit={(event: FormEvent) => { event.preventDefault(); void create(); }}>
          <label className="docs-field">
            <span className="docs-label">{s.name}</span>
            <span className="docs-name">
              <Input ref={nameRef} value={name} onChange={(event) => setName(event.target.value)} placeholder={s.untitled} aria-label={s.name} />
              <span className="docs-ext">.docx</span>
            </span>
          </label>
          <div className="docs-field">
            <span className="docs-label">{s.template}</span>
            <div className="docs-templates" role="radiogroup" aria-label={s.template}>
              {templates.map(({ id, label }) => (
                <RowButton key={id} role="radio" aria-checked={template === id} className="docs-template" data-kind={id}
                  disabled={id === "copy" && !paths.length} onClick={() => setTemplate(id)}>
                  <span className="docs-thumb" aria-hidden="true"><i /><i /><i /><i /></span>
                  {label}
                </RowButton>
              ))}
            </div>
            <span className="docs-hint">{templates.find(({ id }) => id === template)?.hint}</span>
          </div>
          {template === "copy" && (
            <div className="docs-field">
              <span className="docs-label">{s.copyFrom}</span>
              <Select value={source} onChange={setFrom} title={s.copyFrom} options={paths.map((path) => ({ value: path, label: path }))} />
            </div>
          )}
          <label className="docs-field">
            <span className="docs-label">{s.folder}</span>
            <Input value={dir} onChange={(event) => setDir(event.target.value)} aria-label={s.folder} />
          </label>
          <div className="docs-actions">
            <Button onClick={() => setOpen(false)}>{s.cancel}</Button>
            <Button variant="primary" type="submit" loading={busy}>{s.confirm}</Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
}
