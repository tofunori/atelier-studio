// Coquille des réglages (lot 1). Elle ne connaît AUCUN réglage : nav, mode
// compact, Échap, restauration des défauts, routage. Chaque section reçoit
// exactement ce dont elle a besoin — jamais l'objet de props entier.
import React, { Suspense, useEffect, useRef, useState } from "react";
import { confirm as tauriConfirm } from "@tauri-apps/plugin-dialog";
import { Settings as S, DEFAULT_SETTINGS } from "../../lib/settings";
import { t } from "../../lib/i18n";
import { Button, IconButton, RowButton, SearchField, Select } from "../ui";
import { CloseIcon } from "../icons";
import { lazyWithRetry } from "../LazyBoundary";
import { SavedIndicator, useSavedFlash } from "./primitives";
import { SessionMemoire } from "./brouillonsMemoire";
import { SECTIONS, resolveSection, type SectionId } from "./sections";
import type { SectionProps } from "./shared";
import { ArrowLeft, SlidersHorizontal, Contrast, Cpu, Images, FileText, Plug, RotateCcw, ChevronRight, Wrench, UserRound, Brain, Sparkle } from "lucide-react";
import { searchSettings } from "./search";
import { SettingsSearchTarget, type SearchTarget } from "./searchTarget";
import "../../styles/settings-refined.css";

const SECTION_ICONS = { general: SlidersHorizontal, apparence: Contrast, modeles: Cpu, environnement: Wrench, atelier: Images, integrations: Plug, claude: Sparkle, consignes: FileText, specialistes: UserRound, memoire: Brain };

// lazyWithRetry (pas React.lazy nu) : React.lazy mémorise un import rejeté,
// donc un chunk de section en échec resterait mort jusqu'au redémarrage de
// l'app même après un clic sur « Réessayer » dans la LazyBoundary parente
// (App.tsx). Voir LazyBoundary.tsx pour le détail du mécanisme.
const General = lazyWithRetry(() => import("./sections/General"));
const Models = lazyWithRetry(() => import("./sections/Models"));
const Environment = lazyWithRetry(() => import("./sections/Environment"));
const Appearance = lazyWithRetry(() => import("./sections/Appearance"));
const Atelier = lazyWithRetry(() => import("./sections/Atelier"));
const Integrations = lazyWithRetry(() => import("./sections/Integrations"));
const Claude = lazyWithRetry(() => import("./sections/Claude"));
const Consignes = lazyWithRetry(() => import("./sections/Consignes"));
const Specialistes = lazyWithRetry(() => import("./sections/Specialistes"));
const Memoire = lazyWithRetry(() => import("./sections/Memoire"));

type PanelComponent = React.ComponentType<SectionProps>;

const PANELS: Record<SectionId, PanelComponent> = {
  general: General, modeles: Models, environnement: Environment, apparence: Appearance, atelier: Atelier, integrations: Integrations, claude: Claude, consignes: Consignes, specialistes: Specialistes, memoire: Memoire,
};

export default function SettingsPage(p: {
  settings: S;
  onChange: (s: S) => void;
  onClose: () => void;
  ws: WebSocket | null;
  projects?: string[];
  /** Racine du projet actif — transmise telle quelle à `SectionProps`
   *  (tâche 11, bouton Reformuler de Consignes.tsx). */
  projectRoot?: string;
  initialSection?: string;
  /** Vrai quand la page est posée dans `SettingsSheet` (lot A) : elle ne doit
   *  plus occuper toute la fenêtre ni gérer Échap elle-même — la feuille
   *  porte ce contrat via le Dialog Base UI. Comportement par défaut
   *  (absent/`false`) strictement inchangé — `SetBench` en dépend. */
  embedded?: boolean;
}) {
  const [section, setSection] = useState<SectionId>(() => resolveSection(p.initialSection));
  // ≤880 px : la nav colonne écraserait le contenu — select compact au-dessus.
  const [narrow, setNarrow] = useState(() =>
    typeof window !== "undefined" && window.matchMedia?.("(max-width: 880px)")?.matches === true);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const { visible: saved, flash } = useSavedFlash();
  const [query, setQuery] = useState("");
  const [target, setTarget] = useState<SearchTarget>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const chooseSection = (next: SectionId) => {
    setQuery(""); setTarget(null); setSection(next);
    bodyRef.current?.scrollTo?.({ top: 0 });
  };
  const results = searchSettings(query);
  const searching = !!query.trim();

  // Conservé verbatim de l'ancien Settings.tsx:263-269 : abonnement matchMedia.
  // En mode embarqué la page vit dans une feuille flottante (`min(1100px,
  // 94vw)`), pas dans la fenêtre : mesurer la fenêtre créerait une bande
  // morte (fenêtre 881–936px avec une feuille déjà sous 880px) — voir
  // l'effet ResizeObserver ci-dessous pour ce cas.
  useEffect(() => {
    if (p.embedded) return;
    const mq = window.matchMedia?.("(max-width: 880px)");
    if (!mq) return;
    const onChange = () => setNarrow(mq.matches);
    mq.addEventListener?.("change", onChange);
    return () => mq.removeEventListener?.("change", onChange);
  }, [p.embedded]);

  // Mode embarqué : mesurer la feuille elle-même plutôt que la fenêtre.
  useEffect(() => {
    if (!p.embedded) return;
    const el = rootRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width;
      if (typeof width === "number") setNarrow(width <= 880);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [p.embedded]);

  // Conservé verbatim de l'ancien Settings.tsx:271-285 : Échap ferme la page
  // (convention app) — jamais pendant une saisie, et capturé en amont du
  // handler global d'App qui utilise Échap pour interrompre un tour actif.
  // `embedded` (lot A) : posée dans SettingsSheet, c'est le Dialog Base UI
  // qui porte ce contrat — installer aussi cet écouteur ferait doublon.
  useEffect(() => {
    if (p.embedded) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const el = document.activeElement;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || (el as HTMLElement).isContentEditable)) return;
      // Let an open Base UI select consume Escape first. Its option/listbox
      // focus lives outside the page shell, so this capture listener would
      // otherwise close Settings before the popup's own dismiss handler runs.
      if (el?.closest('[data-slot="select-content"], [role="listbox"], [role="alertdialog"]')
        || el?.getAttribute("role") === "option"
        || document.querySelector('[data-slot="select-content"]')?.parentElement?.hasAttribute("data-open")) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      p.onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [p.onClose, p.embedded]);

  useEffect(() => {
    const onFind = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault(); event.stopImmediatePropagation(); searchRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onFind, true);
    return () => window.removeEventListener("keydown", onFind, true);
  }, []);

  const set = (patch: Partial<S>) => p.onChange({ ...p.settings, ...patch });
  const Panel = PANELS[section];

  const restore = async () => {
    const ok = await tauriConfirm(t("settings.restore-confirm"), { kind: "warning" }).catch(() => false);
    if (ok) { p.onChange({ ...DEFAULT_SETTINGS }); flash(); }
  };
  const searchField = (
    <SearchField className="set-search" ref={searchRef} aria-label={t("settings.search")}
        placeholder={t("settings.search-title")} value={query}
        onChange={event => setQuery(event.target.value)}
        onKeyDown={event => {
          if (event.key === "Escape" && query) {
            event.preventDefault(); event.stopPropagation(); setQuery("");
          }
        }} />
  );
  // Dans la feuille modale, on ferme par la croix en haut à droite, à la même
  // place que les autres dialogues (SET-24) ; la page plein écran garde le
  // retour vers l'app.
  const close = p.embedded
    ? <IconButton className="set-close" label={t("action.close")} onClick={p.onClose}><CloseIcon size={14} /></IconButton>
    : <Button variant="ghost" className="set-close" aria-label={t("settings.back")} onClick={p.onClose}><ArrowLeft aria-hidden="true" /></Button>;
  const closeInNav = !p.embedded || narrow;

  const page = (
    <div ref={rootRef} className={`settings-page settings-refined ${narrow ? "narrow" : ""} ${p.embedded ? "embedded" : ""}`}>
      {narrow ? (
        <div className="set-nav-compact">
          <div className="set-compact-heading">{closeInNav && close}<span>{t("settings.title")}</span>
            <SavedIndicator visible={saved} />
            <Select compact title={t("settings.section")} value={section}
              onChange={value => chooseSection(value as SectionId)}
              options={SECTIONS.map(sec => ({ value: sec.id, label: t(sec.labelKey) }))} />
          </div>
          {searchField}
        </div>
      ) : (
        <div className="set-nav">
          <div className="set-identity"><div><strong>Atelier</strong><span>{t("settings.title")}</span></div>{closeInNav && close}</div>
          {searchField}
          <nav aria-label={t("settings.section")}>
            {SECTIONS.map(sec => {
              const Icon = SECTION_ICONS[sec.id];
              return <RowButton key={sec.id} className={`set-nav-item ${section === sec.id ? "on" : ""}`}
                aria-current={section === sec.id ? "true" : undefined} onClick={() => chooseSection(sec.id)}>
                <Icon aria-hidden="true" />{t(sec.labelKey)}
              </RowButton>;
            })}
          </nav>
          <div className="set-nav-footer">
            {/* Ces deux rubriques ont leur propre bouton « Enregistrer ». */}
            {section !== "integrations" && section !== "memoire" && <span>{t("settings.autosave-note")}</span>}
            <Button variant="ghost" className="set-restore" onClick={restore}><RotateCcw aria-hidden="true" />{t("action.restore-defaults")}</Button>
          </div>
        </div>
      )}
      {!narrow && <div className="set-corner"><SavedIndicator visible={saved} />{!closeInNav && close}</div>}
      <div ref={bodyRef} className="set-body" tabIndex={-1}>
        {searching ? <div className="set-search-results">
          <h1>{t("settings.search-results")}</h1>
          <p className="set-sub" role="status">{t(results.length === 1 ? "settings.search-one" : "settings.search-count", { count: results.length })}</p>
          {results.length ? results.map((result, index) => <RowButton key={`${result.section}-${index}`} className="set-search-result" aria-label={`${result.label} · ${result.category}`}
            onClick={() => {
              setSection(result.section); setQuery("");
              bodyRef.current?.focus({ preventScroll: true });
              setTarget(result.target ? { label: result.target, request: Date.now() } : null);
              bodyRef.current?.scrollTo?.({ top: 0 });
            }}>
            <span>{result.label}<small>{result.category}</small></span><ChevronRight aria-hidden="true" />
          </RowButton>) : <p className="set-empty">{t("settings.search-empty")}</p>}
        </div> : <SettingsSearchTarget.Provider value={target}>
          <Suspense fallback={
            // Squelette qui réserve le titre et trois rangées (SET-18) : la
            // section arrive sans faire sauter la page.
            <div className="set-skeleton" role="status" aria-label={t("settings.checking")}>
              <span className="set-skeleton-title" /><span /><span /><span />
            </div>
          }>
            <Panel s={p.settings} set={set} ws={p.ws} onSaved={flash} projects={p.projects}
              projectRoot={p.projectRoot} narrow={narrow} />
          </Suspense>
        </SettingsSearchTarget.Provider>}
        {narrow && !searching && <div className="set-mobile-footer"><Button variant="ghost" className="set-restore" onClick={restore}>{t("action.restore-defaults")}</Button></div>}
      </div>
    </div>
  );
  // Dans la feuille, la session doit survivre à la fermeture du portail.
  return p.embedded ? page : <SessionMemoire>{page}</SessionMemoire>;
}
