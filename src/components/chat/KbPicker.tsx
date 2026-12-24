// Picker de la base de connaissances (plan 049 T3) : depuis la barre du
// composer, attacher des sources épinglées à la conversation courante
// (kbSourceIds/kbFullContent persistés par thread), épingler fichier/PDF/URL/
// note, retirer une source de la base. La bibliothèque est globale ; l'attache
// est par conversation — portée « ce message » et Zotero viendront ensuite.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { t } from "../../lib/i18n";
import { useIntegrations } from "../../lib/integrations";
import {
  onOpenKbPicker,
  kbArchivedSnapshot,
  kbCollectionsSnapshot,
  kbSourcesSnapshot,
  requestKbSources,
  subscribeKbSources,
  type KbBinding,
} from "../../lib/kbSources";
import { useKbActions } from "./kbActions";
import { Popover, PopoverContent, PopoverTrigger } from "../shadcn/popover";
import { BookOpen } from "lucide-react";
import { IconButton } from "../ui/IconButton";

// ré-export : les consommateurs historiques importent le type depuis ce module
export type { KbBinding } from "../../lib/kbSources";

// Le contenu arrive juste après l'app, dans son propre fichier : il ne pèse pas
// sur l'ouverture, et il est là bien avant le premier clic.
let Panel: typeof import("./KbPickerPanel").KbPickerPanel | null = null;
const panelModule = import("./KbPickerPanel").then((module) => { Panel = module.KbPickerPanel; });

export function KbPicker({ binding }: { binding: KbBinding }) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const [ready, setReady] = useState(Panel != null);
  useEffect(() => { void panelModule.then(() => setReady(true)); }, []);
  const sources = useSyncExternalStore(subscribeKbSources, kbSourcesSnapshot);
  const collections = useSyncExternalStore(subscribeKbSources, kbCollectionsSnapshot);
  const archived = useSyncExternalStore(subscribeKbSources, kbArchivedSnapshot);
  const ragdocOn = useIntegrations().effective.ragdoc;
  const openRef = useRef(pickerOpen);
  openRef.current = pickerOpen;
  // toute la logique d'actions vit dans le hook partagé avec la surface
  // Connaissances (plan 050) — le popover n'est qu'une coquille
  const activeCollRef = useRef<string | null>(null);
  const actions = useKbActions(binding, () => openRef.current, {
    activeCollection: () => activeCollRef.current,
  });
  // ouverture externe (pilule agrégée)
  useEffect(() => onOpenKbPicker(() => {
    actions.setError(null);
    requestKbSources();
    setPickerOpen(true);
  }), []);
  return (
    <Popover
      open={pickerOpen}
      onOpenChange={(next) => {
        setPickerOpen(next);
        if (next) {
          actions.setError(null);
          requestKbSources();
        }
      }}
    >
      <PopoverTrigger
        render={
          <IconButton
            size="s"
            className="ghost kb-trigger"
            data-active={pickerOpen || binding.attached.length > 0}
            label={t("kb.open")}
            // le badge donne le compte, le survol donne les titres (les
            // pilules KB du composer ont été retirées — plan 050)
            title={binding.attached.length
              ? `${t("kb.open")} · ${binding.attached
                  .map((id) => ((id === "gbrain" || id === "ragdoc") ? t("kb.gbrain-title") : sources.find((s) => s.id === id)?.title ?? id))
                  .slice(0, 3)
                  .join(", ")}${binding.attached.length > 3 ? ` +${binding.attached.length - 3}` : ""}`
              : t("kb.open")}
          >
            <BookOpen aria-hidden="true" />
            {binding.attached.length > 0 && (
              <span className="kb-badge">{binding.attached.length}</span>
            )}
          </IconButton>
        }
      />
      {pickerOpen && ready && Panel && (
        <PopoverContent plain side="top" align="start" sideOffset={8} className="composer-menu cm-panel kb-pop">
          <Panel
            sources={sources}
            attached={binding.attached}
            fullContent={binding.fullContent}
            error={actions.error}
            onCollectionToggle={actions.toggleCollection}
            onToggle={actions.toggle}
            onToggleFull={actions.toggleFull}
            onRemoveSource={actions.removeSource}
            onPromote={ragdocOn ? actions.promote : undefined}
            ragdoc={ragdocOn}
            promoted={actions.promoted}
            onDismissError={() => actions.setError(null)}
            collections={collections}
            archived={archived}
            onCreateCollection={actions.createCollection}
            onTag={actions.tagSource}
            onArchive={actions.archiveSource}
            onCollFilterChange={(slug) => { activeCollRef.current = slug; }}
            onAddFiles={() => { void actions.addFiles(); }}
            onAddFolder={() => { void actions.addFolder(); }}
            onAddUrl={actions.addUrl}
            onAddNote={actions.addNote}
          />
        </PopoverContent>
      )}
    </Popover>
  );
}
