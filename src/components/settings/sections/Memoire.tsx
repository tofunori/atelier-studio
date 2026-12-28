// Réglages › Mémoire (chantier 3 du plan rattrapage-claude-science) : les
// deux interrupteurs, la liste des souvenirs à relire, corriger ou effacer,
// puis l'import de ceux de Claude Science, projet par projet. Le magasin vit
// côté Rust ; tout passe par `requete` (messages ws memory*).
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { cleBrouillon, useBrouillonsMemoire, type Brouillon } from "../brouillonsMemoire";
import { ConfirmDialog } from "../../ui/ConfirmDialog";
import { Pencil, Plus, Trash2 } from "lucide-react";
import type { SectionProps } from "../shared";
import type { Settings } from "../../../lib/settings";
import { dayText } from "../../../lib/dateText";
import { formatNumber } from "../../../lib/formatNumber";
import { t } from "../../../lib/i18n";
import {
  cibleParDefaut, demanderMemoire, libelleOrigine, messageErreur, nomDeProjet,
  type ProjetClaudeScience, type ReponseMemoire, type Souvenir,
} from "../../../lib/memoire";
import { Button, CopyTextButton, EmptyState, IconButton, InlineNotice, SearchField, Select } from "../../ui";
import { Group, Row, Toggle } from "../primitives";
import { Textarea } from "../../shadcn/textarea";
import "./Memoire.css";

const SOCKET_OPEN = 1;
const PAGE = 50;
/** Valeur du filtre « tous les souvenirs » (`""` = ceux de tous les projets). */
const TOUS = "*";
/** Cible d'import « ne pas importer ». */
const AUCUNE = "-";
/** « Tous les projets » dans les menus : la racine vide n'y est pas une
 *  valeur sûre, elle redevient `""` en sortant. */
const GLOBAL = "@tous";
const versMenu = (root: string) => (root === "" ? GLOBAL : root);
const depuisMenu = (v: string) => (v === GLOBAL ? "" : v);

export type Requete = (type: string, payload?: Record<string, unknown>) => Promise<ReponseMemoire>;

/** « 12 oct. 2026 » plutôt que l'ISO brut ; l'ISO reste en infobulle. */
function dateCourte(iso: string) {
  const d = new Date(iso);
  return Number.isFinite(d.getTime()) ? dayText(d) : iso.slice(0, 10);
}

type PropsMemoire = {
  reglages: Settings["memoire"];
  onReglages: (memoire: Settings["memoire"]) => void;
  projets: string[];
  projetActif?: string;
  requete: Requete | null;
};

const extrait = (texte: string) => texte.replace(/\s+/g, " ").trim().slice(0, 60);
const attendu = (projectRoot: string, text: string) => ({ projectRoot: projectRoot || null, text });
const enConflit = (fiche: Brouillon) => fiche.erreur === "memory_conflict" || fiche.erreur === "memory_unknown";

/** Les réponses peuvent arriver dans le désordre, y compris pendant les
 *  200 ms de temporisation de la recherche suivante. */
function useListe(requete: Requete | null, filtre: string, recherche: string, revision: number) {
  const sequence = useRef(0);
  const [liste, setListe] = useState<{
    filtre: string; recherche: string; items: Souvenir[]; total: number;
    compte: Record<string, number>; erreur?: string;
  }>({ filtre, recherche, items: [], total: 0, compte: {} });

  const charger = useCallback(async (offset = 0) => {
    if (!requete) return;
    const tour = ++sequence.current;
    const racine = depuisMenu(filtre);
    const r = await requete("memoryList", {
      ...(filtre === TOUS ? {} : { projectRoot: racine }),
      query: recherche, offset, limit: PAGE,
    }).catch((): ReponseMemoire => ({ ok: false, error: t("common.offline") }));
    if (tour !== sequence.current) return;
    const items = r.items;
    // memoryList ne renvoie pas de champ ok en cas de succès.
    if (r.ok === false || r.error || !Array.isArray(items)
      || (filtre !== TOUS && items.some(m => m.projectRoot !== racine))) {
      setListe(avant => ({ filtre, recherche, items: [], total: 0, compte: avant.compte, erreur: messageErreur(r.error) }));
      return;
    }
    setListe(avant => ({
      filtre, recherche, items: offset === 0 ? items : [...avant.items, ...items],
      total: r.total ?? items.length, compte: r.counts ?? {},
    }));
  }, [requete, filtre, recherche]);

  useEffect(() => {
    const timer = window.setTimeout(() => { void charger(); }, recherche ? 200 : 0);
    return () => { window.clearTimeout(timer); sequence.current++; };
  }, [charger, recherche, revision]);

  if (liste.filtre !== filtre || liste.recherche !== recherche) {
    return { items: [], total: 0, compte: liste.compte, erreur: undefined, charger };
  }
  return { ...liste, charger };
}

export function Memoire(p: PropsMemoire) {
  const session = useBrouillonsMemoire();
  // Le nouveau projet repart sur son propre filtre, sans sélection héritée.
  return <PanneauMemoire key={p.projetActif ?? ""} {...p} session={session} />;
}

function PanneauMemoire(p: PropsMemoire & { session: ReturnType<typeof useBrouillonsMemoire> }) {
  const [{ brouillons, revision }, dispatch] = p.session;
  const [filtre, setFiltre] = useState(p.projetActif || TOUS);
  const racineFiltre = depuisMenu(filtre);
  const [recherche, setRecherche] = useState("");
  const { items, total, compte, erreur, charger } = useListe(p.requete, filtre, recherche, revision);
  // Seule une fiche intacte reste locale. Dès la première modification, sa
  // clé suffit pour la retrouver ou la fermer quand le serveur la confirme.
  const [selection, choisir] = useState<Brouillon | string | null>(null);
  const edition = typeof selection === "string" ? brouillons.get(selection) : selection;
  const [cible, setCible] = useState<Souvenir | null>(null);
  const [suppression, setSuppression] = useState<string | null>(null);
  const [erreurSuppression, setErreurSuppression] = useState<{ filtre: string; message: string } | null>(null);
  const liste = useRef<HTMLUListElement>(null);
  const ajout = useRef<HTMLButtonElement>(null);
  const retour = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (retour.current === null) return;
    const boutons = liste.current?.querySelectorAll<HTMLButtonElement>("[data-souvenir]");
    const bouton = boutons && Array.from(boutons).find(b => b.dataset.souvenir === retour.current);
    (bouton ?? ajout.current)?.focus();
    retour.current = null;
  }, [selection]);

  const projets = useMemo(() => {
    const tous = new Set(p.projets.filter(Boolean));
    if (p.projetActif) tous.add(p.projetActif);
    Object.keys(compte).filter(Boolean).forEach((root) => tous.add(root));
    for (const fiche of brouillons.values()) if (fiche.projectRoot) tous.add(fiche.projectRoot);
    return [...tous].sort((a, b) => nomDeProjet(a).localeCompare(nomDeProjet(b)));
  }, [p.projets, p.projetActif, compte, brouillons]);

  const avecCompte = (nom: string, root: string) => (compte[root] ? `${nom} · ${formatNumber(compte[root])}` : nom);
  const optionsFiltre = [
    { value: TOUS, label: t("memoire.filter-all") },
    { value: GLOBAL, label: avecCompte(t("memoire.all-projects"), "") },
    ...projets.map((root) => ({ value: root, label: avecCompte(nomDeProjet(root), root) })),
  ];

  function ouvrir(m?: Souvenir) {
    const fiche = m
      ? { id: m.id, projectRoot: m.projectRoot, original: m.text, text: m.text }
      : { id: null, projectRoot: filtre === TOUS ? p.projetActif ?? "" : racineFiltre, original: "", text: "" };
    const cle = cleBrouillon(fiche);
    choisir(brouillons.has(cle) ? cle : fiche);
  }

  function saisir(text: string) {
    if (!edition || edition.enCours) return;
    const fiche = { ...edition, text, erreur: enConflit(edition) ? edition.erreur : undefined };
    dispatch({ type: "saisir", fiche });
    choisir(text === fiche.original ? fiche : cleBrouillon(fiche));
  }

  async function enregistrer() {
    if (!edition || edition.enCours || !p.requete || edition.original === edition.text) return;
    const fiche = { ...edition, enCours: true, erreur: undefined };
    const { id, projectRoot, text, original } = fiche;
    dispatch({ type: "saisir", fiche });
    const r = await p.requete("memorySave", {
      memory: id ? { id, projectRoot, text } : { projectRoot, text },
      ...(id ? { expected: attendu(projectRoot, original) } : {}),
      origin: { kind: "manual" },
    }).catch((): ReponseMemoire => ({ ok: false, error: t("common.offline") }));
    const m = r.memory;
    const confirme = r.ok === true && !r.error && typeof m?.id === "string" && m.id !== "" && (!id || id === m.id)
      && m.projectRoot === projectRoot && m.text === text.trim();
    dispatch({ type: "resultat", fiche, erreur: confirme ? undefined : r.error || t("memoire.unconfirmed") });
  }

  async function effacer() {
    if (!cible || suppression || brouillons.has(cleBrouillon(cible))) return;
    setCible(null);
    if (!p.requete) {
      setErreurSuppression({ filtre, message: t("common.offline") });
      return;
    }
    setSuppression(cible.id);
    setErreurSuppression(null);
    const r = await p.requete("memoryDelete", {
      ids: [cible.id], expected: attendu(cible.projectRoot, cible.text),
    }).catch((): ReponseMemoire => ({ ok: false, error: t("common.offline") }));
    setSuppression(null);
    if (r.ok !== true || r.removed !== 1) setErreurSuppression({ filtre, message: messageErreur(r.error) });
    dispatch({ type: "recharger" });
  }

  const enAttente = Array.from(brouillons).filter(([cle, fiche]) =>
    cle !== selection && (filtre === TOUS || fiche.projectRoot === racineFiltre));
  const horsFiltre = filtre !== TOUS && Array.from(brouillons.values()).some(fiche => fiche.projectRoot !== racineFiltre);
  const editee = (m: Souvenir) => edition?.id === m.id && edition.projectRoot === m.projectRoot;
  // Une correction refusée peut devenir un nouvel ajout, sans jamais écraser
  // une autre proposition en cours ni changer de projet.
  const nouveau = edition && edition.id && enConflit(edition)
    ? { projectRoot: edition.projectRoot, id: null, original: "", text: edition.text }
    : null;
  const editeur = edition && (
    <EditeurSouvenir key={cleBrouillon(edition)} fiche={edition} enLigne={!!p.requete}
      onNouveau={nouveau && !brouillons.has(cleBrouillon(nouveau)) ? () => {
        dispatch({ type: "annuler", fiche: edition });
        dispatch({ type: "saisir", fiche: nouveau });
        choisir(cleBrouillon(nouveau));
      } : undefined}
      onTexte={saisir} onEnregistrer={enregistrer} onAnnuler={() => {
        retour.current = edition.id ?? "";
        dispatch({ type: "annuler", fiche: edition });
        choisir(null);
      }} />
  );

  return (
    <div className="memoire-studio">
      <Group label={t("memoire.group-threads")}>
        <Row title={t("memoire.injection")} desc={t("memoire.injection-desc")}>
          <Toggle checked={p.reglages.injection} label={t("memoire.injection")}
            onChange={(injection) => p.onReglages({ ...p.reglages, injection })} />
        </Row>
        <Row title={t("memoire.extraction")} desc={t("memoire.extraction-desc")}>
          <Toggle checked={p.reglages.extraction} label={t("memoire.extraction")}
            onChange={(extraction) => p.onReglages({ ...p.reglages, extraction })} />
        </Row>
      </Group>

      <Group label={t("memoire.group-list")}>
        <div className="memoire-liste">
          <div className="memoire-outils">
            <Select title={t("memoire.filter")} value={filtre} options={optionsFiltre}
              onChange={v => { choisir(null); setFiltre(v); setErreurSuppression(null); }} />
            <SearchField className="memoire-recherche" value={recherche} placeholder={t("memoire.search")}
              aria-label={t("memoire.search")} onChange={e => { choisir(null); setRecherche(e.target.value); }} />
            <Button ref={ajout} variant="secondary" disabled={!p.requete} onClick={() => ouvrir()}>
              <Plus size={14} aria-hidden="true" />{t("memoire.add")}
            </Button>
          </div>
          {erreur && <InlineNotice tone="error" className="set-notice">{erreur}</InlineNotice>}
          {erreurSuppression?.filtre === filtre && (
            <InlineNotice tone="error" className="set-notice">{erreurSuppression.message}</InlineNotice>
          )}
          {(enAttente.length > 0 || horsFiltre) && (
            <div className="memoire-brouillons">
              <p className="memoire-total">{t("memoire.drafts")}</p>
              {enAttente.map(([cle, fiche]) => (
                <Button key={cle} variant="ghost" onClick={() => choisir(cle)}>
                  {t("memoire.resume")} · {fiche.projectRoot || t("memoire.all-projects")} · {fiche.id ? extrait(fiche.original) : t("memoire.new")}
                  {fiche.erreur && ` · ${messageErreur(fiche.erreur)}`}
                </Button>
              ))}
              {horsFiltre && <Button variant="ghost" onClick={() => {
                choisir(null); setFiltre(TOUS); setRecherche(""); setErreurSuppression(null);
              }}>{t("memoire.show-all")}</Button>}
            </div>
          )}
          {!items.some(editee) && editeur}
          {/* sans recherche, le nombre est déjà dans la liste des projets */}
          {recherche.trim() !== "" && total > 0 && <p className="memoire-total">{t(total === 1 ? "memoire.count-one" : "memoire.count", { n: formatNumber(total) })}</p>}
          {items.length === 0 && !edition && (recherche
            ? <EmptyState title={t("memoire.no-match", { query: recherche })} />
            : <EmptyState title={t("memoire.empty")} description={t("memoire.empty-desc")} />)}
          <ul ref={liste} className="memoire-items">
            {items.map((m) => (
              <li key={m.id} className="memoire-item">
                {editee(m) ? editeur : (
                  <>
                    <div className="memoire-item-corps">
                      <p className="memoire-item-texte">{m.text}</p>
                      <p className="memoire-item-meta">
                        <span>{libelleOrigine(m.origin)}</span>
                        <span className="memoire-item-date" title={m.createdAt}>{dateCourte(m.createdAt)}</span>
                        {filtre === TOUS && <span>{nomDeProjet(m.projectRoot)}</span>}
                        {m.edited && <span>{t("memoire.edited")}</span>}
                      </p>
                    </div>
                    <div className="memoire-item-actions">
                      <IconButton label={`${t("memoire.edit")} — ${extrait(m.text)}`} data-souvenir={m.id}
                        disabled={suppression === m.id} onClick={() => ouvrir(m)}>
                        <Pencil size={14} aria-hidden="true" />
                      </IconButton>
                      <IconButton label={`${t("memoire.delete")} — ${extrait(m.text)}`}
                        disabled={!p.requete || !!suppression || brouillons.has(cleBrouillon(m))}
                        onClick={() => setCible(m)}>
                        <Trash2 size={14} aria-hidden="true" />
                      </IconButton>
                    </div>
                  </>
                )}
              </li>
            ))}
          </ul>
          {items.length < total && (
            <Button variant="ghost" className="memoire-plus" onClick={() => void charger(items.length)}>
              {t("memoire.more", { n: total - items.length })}
            </Button>
          )}
        </div>
      </Group>

      {cible && (
        <ConfirmDialog destructive title={t("memoire.delete-confirm")} confirmLabel={t("memoire.delete")}
          description={`${cible.projectRoot || t("memoire.all-projects")} · ${extrait(cible.text)}`}
          onConfirm={effacer} onCancel={() => setCible(null)} />
      )}
      <ImportClaudeScience projets={projets} requete={p.requete} onImporte={() => dispatch({ type: "recharger" })} />
    </div>
  );
}

function EditeurSouvenir(p: {
  fiche: Brouillon; enLigne: boolean; onTexte: (text: string) => void;
  onEnregistrer: () => void; onAnnuler: () => void; onNouveau?: () => void;
}) {
  const { text, original, projectRoot, enCours, erreur } = p.fiche;
  return (
    <div className="memoire-editeur">
      <p className="memoire-item-meta">{projectRoot || t("memoire.all-projects")}</p>
      <Textarea rows={3} value={text} readOnly={enCours} maxLength={2000} autoFocus aria-label={t("memoire.text")}
        placeholder={t("memoire.text-placeholder")} onChange={(e) => p.onTexte(e.target.value)} />
      {erreur && <InlineNotice tone="error" className="set-notice">{messageErreur(erreur)}</InlineNotice>}
      {!p.enLigne && <InlineNotice tone="error" className="set-notice">{t("common.offline")}</InlineNotice>}
      {text !== original && <p className="memoire-total">{t("memoire.draft-hint")}</p>}
      <div className="memoire-editeur-actions">
        {enConflit(p.fiche) ? <>
          {p.onNouveau && <Button variant="primary" onClick={p.onNouveau} disabled={!text.trim()}>{t("memoire.as-new")}</Button>}
          <CopyTextButton text={text} variant="secondary" />
        </> : <Button variant="primary" loading={enCours} disabled={!p.enLigne || text === original || !text.trim()}
          onClick={p.onEnregistrer}>{t("memoire.save")}</Button>}
        <Button variant="ghost" disabled={enCours} onClick={p.onAnnuler}>{t("action.cancel")}</Button>
      </div>
    </div>
  );
}

/** Import 3b : on lit les projets de Claude Science, puis l'utilisateur
 *  choisit pour chacun le projet d'Atelier qui reçoit ses souvenirs. */
function ImportClaudeScience(p: { projets: string[]; requete: Requete | null; onImporte: () => void }) {
  const [enCours, setEnCours] = useState(false);
  const [sources, setSources] = useState<ProjetClaudeScience[] | null>(null);
  const [cibles, setCibles] = useState<Record<string, string>>({});
  const [bilan, setBilan] = useState<string | null>(null);
  const [erreur, setErreur] = useState<string | null>(null);

  async function lire() {
    if (!p.requete) return;
    setEnCours(true); setErreur(null); setBilan(null);
    const r = await p.requete("memoryClaudeSciencePreview");
    setEnCours(false);
    if (!r.ok) { setErreur(r.error ?? t("memoire.import-failed")); return; }
    const projets = r.projects ?? [];
    setSources(projets);
    setCibles(Object.fromEntries(projets.map((s) => {
      const cible = cibleParDefaut(s, p.projets);
      return [s.id, cible === null ? AUCUNE : versMenu(cible)];
    })));
  }

  async function importer() {
    if (!p.requete || !sources) return;
    const targets = sources
      .filter((s) => (cibles[s.id] ?? AUCUNE) !== AUCUNE)
      .map((s) => ({ projectId: s.id, projectRoot: depuisMenu(cibles[s.id]) }));
    if (targets.length === 0) return;
    setEnCours(true); setErreur(null);
    const r = await p.requete("memoryClaudeScienceImport", { targets });
    setEnCours(false);
    if (!r.ok) { setErreur(r.error ?? t("memoire.import-failed")); return; }
    const rapport = [
      t("memoire.import-report", { added: r.added ?? 0, updated: r.updated ?? 0, unchanged: r.unchanged ?? 0 }),
      ...(r.forgotten ? [t("memoire.import-forgotten", { n: r.forgotten })] : []),
    ].join(" · ");
    p.onImporte();
    await lire();
    setBilan(rapport);
  }

  async function retirer(source: ProjetClaudeScience) {
    if (!p.requete) return;
    const r = await p.requete("memoryDelete", { importedFrom: source.name });
    if (!r.ok) { setErreur(r.error ?? t("memoire.import-failed")); return; }
    setBilan(t("memoire.import-removed", { n: r.removed ?? 0 }));
    p.onImporte();
    setSources((avant) => avant?.map((s) => (s.id === source.id ? { ...s, imported: 0, projectRoot: null } : s)) ?? null);
  }

  const options = [
    { value: AUCUNE, label: t("memoire.import-skip") },
    { value: GLOBAL, label: t("memoire.all-projects") },
    ...p.projets.map((root) => ({ value: root, label: nomDeProjet(root) })),
  ];
  const aImporter = sources?.some((s) => (cibles[s.id] ?? AUCUNE) !== AUCUNE) ?? false;

  return (
    <Group>
      <Row title={t("memoire.group-import")} desc={t("memoire.import-hint")}>
        <Button variant="secondary" loading={enCours && !sources} disabled={!p.requete} onClick={lire}>
          {sources ? t("memoire.import-reread") : t("memoire.import-read")}
        </Button>
      </Row>
      {(erreur || sources) && <div className="memoire-import">
        {erreur && <InlineNotice tone="error" className="set-notice">{erreur}</InlineNotice>}
        {sources && sources.length === 0 && <p className="set-empty">{t("memoire.import-none")}</p>}
        {sources && sources.length > 0 && (
          <>
            <ul className="memoire-import-projets">
              {sources.map((s) => (
                <li key={s.id || "sans-projet"} className="memoire-import-projet">
                  <div className="memoire-import-nom">
                    <span>{s.name || t("memoire.import-no-project")}</span>
                    <span className="memoire-import-compte">
                      {t("memoire.import-count", { n: s.count })}
                      {s.imported > 0 ? ` · ${t("memoire.import-already", { n: s.imported })}` : ""}
                    </span>
                  </div>
                  <Select title={t("memoire.import-target")} value={cibles[s.id] ?? AUCUNE}
                    onChange={(v) => setCibles((c) => ({ ...c, [s.id]: v }))} options={options} />
                  {s.imported > 0 && (
                    <Button variant="ghost" onClick={() => void retirer(s)}>{t("memoire.import-remove")}</Button>
                  )}
                </li>
              ))}
            </ul>
            <div className="memoire-import-pied">
              <Button variant="primary" loading={enCours} disabled={!aImporter} onClick={importer}>{t("memoire.import-run")}</Button>
              {bilan && <span role="status" className="memoire-import-bilan">{bilan}</span>}
            </div>
          </>
        )}
      </div>}
    </Group>
  );
}

export default function MemoireSection(p: SectionProps) {
  const ws = p.ws;
  const ouvert = ws?.readyState === SOCKET_OPEN;
  const requete = useMemo<Requete | null>(
    () => (ws && ouvert ? (type, payload) => demanderMemoire(ws, type, payload) : null),
    [ws, ouvert],
  );
  return (
    <>
      <h1>{t("settings.memoire")}</h1>
      <p className="set-sub">{t("settings.memoire-sub")}</p>
      <Memoire
        reglages={p.s.memoire}
        onReglages={(memoire) => { p.set({ memoire }); p.onSaved(); }}
        projets={p.projects ?? []}
        projetActif={p.projectRoot}
        requete={requete}
      />
    </>
  );
}
