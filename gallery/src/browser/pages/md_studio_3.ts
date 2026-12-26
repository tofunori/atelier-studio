
const path = new URLSearchParams(location.search).get("path");
document.title = (path || "").split("/").pop() || "md studio";
const stateEl = (document.getElementById("state") as HTMLSpanElement);
let diskMtime = 0, dirty = false, editor = null, loading = true, selectionActions: { refresh: () => void; } = null, saving = false, polling = false, localRevision = 0;
/* Version disque sur laquelle le tampon est tapé (base du brouillon de secours). */
let baseText: string = null;
let diskRevision: string | undefined;
let pendingWrite: Promise<boolean> | null = null;
let fileFormat: ReturnType<typeof AtelierStudioCore.fromDisk>["format"] | null = null;

// EDIT-20 : gris pour la routine (point de 6 px pour « Modifié »), couleur
// d'erreur pour les échecs et les conflits, heure en fr-CA.
// Sans message, le document est à jour : « Enregistré », comme dans les autres éditeurs.
function setState(cls: string, txt: string){
  const failed = /\berr\b/.test(cls), changed = /\bdirty\b/.test(cls), busy = txt.endsWith("…");
  stateEl.className = ("doc-save " + cls).trim();
  stateEl.dataset.state = changed ? "dirty" : "saved";
  stateEl.textContent = window.__atelierKeys?.(txt) || txt || "Enregistré";
  if(failed || busy) return;
  stateEl.insertAdjacentHTML("afterbegin", changed ? "<i></i>"
    : '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3 8.5 3.4 3.4L13 4.8"/></svg>');
}
const savedAt = () => new Date().toLocaleTimeString("fr-CA", {hour: "2-digit", minute: "2-digit"});

/* Brouillon de secours (audit 2026-10-18, problème 1) : le tampon modifié
   survit au démontage de l'iframe et revient, modifié, à la réouverture ;
   l'état « modifié » est publié à l'app, qui confirme avant de fermer.
   Sans le bundle partagé (chargement raté), l'éditeur reste utilisable,
   simplement sans filet. */
const studioCore = typeof AtelierStudioCore === "undefined" ? null : AtelierStudioCore;
const drafts = studioCore ? studioCore.createDraftKeeper({
  path,
  getText: () => editor ? editor.getMarkdown() : "",
  onFailure: (message) => setState(dirty ? "dirty err" : "err", message),
  getBase: () => ({text: baseText, mtime: diskMtime, revision: diskRevision}),
  isDirty: () => dirty,
  save: () => save(),
  pendingWrite: () => pendingWrite,
  postToHost: (payload) => { if(window.__atelierPost) window.__atelierPost(payload); },
}) : {
  noteChange(){}, baseChanged(){}, setDirty(_dirty: boolean){}, announce(){},
  restore: async (_adopt: unknown) => ({outcome: "none" as const, savedAt: null as number | null}),
};
// Toast UI utilise LF en mémoire. Comme CodeMirror, garder le BOM et les
// séparateurs du disque sans les rendre sélectionnables ni les doubler.
function readBase(raw: {text: string; mtime: number; revision?: string}){
  const view = studioCore?.fromDisk(raw);
  fileFormat = view?.format ?? null;
  diskMtime = raw.mtime;
  diskRevision = raw.revision;
  baseText = view?.snapshot.text ?? raw.text;
  return baseText;
}
function unreadable(status: number, fallback: string): string {
  return status === 422 && /UTF-?8/i.test(fallback)
    ? "Fichier non UTF-8. L'original reste intact. Duplique le fichier et convertis la copie en UTF-8 avant de la modifier."
    : fallback;
}
function setDirty(next: boolean){
  if(dirty === next) return;
  dirty = next;
  document.body.classList.toggle("is-dirty", next);
  drafts.setDirty(next);
}

/* Thème Toast UI : suit le color-scheme qu'atelier_theme.js pose sur la racine
   (cache au chargement, puis message de l'hôte). Sans hôte, la palette
   autonome de la page est sombre. Toast UI réécrit la classe de son conteneur
   à chaque rendu Preact (bascule de mode) : un observateur la rétablit. */
function editorIsDark(): boolean { return document.documentElement.style.colorScheme !== "light"; }
function syncEditorScheme(){
  const dark = editorIsDark();
  const host = document.getElementById("ed");
  for(const node of [host, host && host.querySelector(".toastui-editor-defaultUI")]){
    if(node && node.classList.contains("toastui-editor-dark") !== dark) node.classList.toggle("toastui-editor-dark", dark);
  }
}
window.addEventListener("atelier-theme-applied", syncEditorScheme);
function watchEditorScheme(){
  const ui = document.querySelector("#ed .toastui-editor-defaultUI");
  if(ui) new MutationObserver(syncEditorScheme).observe(ui, {attributes: true, attributeFilter: ["class"]});
  syncEditorScheme();
}

/* Vues : le texte mis en forme ou sa source. La barre de Toast UI se range à
   droite de ce choix ; sa place suit la largeur du nom affiché. */
const viewButtons = {
  wysiwyg: document.getElementById("mdText") as HTMLButtonElement,
  markdown: document.getElementById("mdSource") as HTMLButtonElement,
};
function placeToolbar(){
  const views = document.getElementById("mdViews") as HTMLDivElement;
  (document.getElementById("ed") as HTMLDivElement).style.setProperty("--md-views", Math.ceil(views.getBoundingClientRect().right + 4) + "px");
}
function showView(mode: "wysiwyg" | "markdown"){
  for(const [name, button] of Object.entries(viewButtons)){
    button.classList.toggle("on", name === mode);
    button.setAttribute("aria-pressed", String(name === mode));
  }
  placeToolbar();
}
for(const mode of ["wysiwyg", "markdown"] as const){
  viewButtons[mode].onclick = () => {
    if(!editor || loading) return;
    // Changer de vue réécrit le tampon (Toast UI l'annonce comme une frappe) :
    // regarder la source n'est pas modifier le document.
    loading = true;
    try { editor.changeMode(mode); } finally { loading = false; }
  };
}

function countWords(){
  const text: string = editor ? editor.getMarkdown() : "";
  const words = (text.replace(/`{3}[\s\S]*?`{3}/g, " ").match(/[\p{L}\p{N}]+(?:['’.,-][\p{L}\p{N}]+)*/gu) || []).length;
  (document.getElementById("mdWords") as HTMLSpanElement).textContent = words.toLocaleString("fr-CA") + (words > 1 ? " mots" : " mot");
}
// Relire tout le document à chaque frappe se sentirait sur un long texte.
let countTimer = 0;
function countWordsSoon(){ clearTimeout(countTimer); countTimer = window.setTimeout(countWords, 300); }

// Toast UI insère tout le fichier par une transaction ProseMirror, qui peut
// se grouper avec la première frappe. Le chargement, la restauration et le
// passage d'une vue à l'autre ne sont pas des gestes à annuler.
interface EditorTransaction {
  docChanged: boolean;
  doc: {eq(other: unknown): boolean};
  setMeta(key: string, value: boolean): void;
}
function documentHistory({pmState}: {pmState: {Plugin: new (spec: object) => unknown}}){
  const guard = () => new pmState.Plugin({
    filterTransaction(tr: EditorTransaction, state: {doc: unknown}){
      if(!loading || !tr.docChanged) return true;
      // Réappliquer le même texte au retour de la vue Source rendrait
      // inopérantes les annulations du texte riche (et réciproquement).
      if(tr.doc.eq(state.doc)) return false;
      tr.setMeta("addToHistory", false);
      return true;
    },
  });
  return {markdownPlugins: [guard], wysiwygPlugins: [guard]};
}

async function loadDocument(){
  const loadState = (document.getElementById("loadState") as HTMLDivElement);
  const message = (document.getElementById("loadMessage") as HTMLDivElement);
  const retry = (document.getElementById("loadRetry") as HTMLButtonElement);
  retry.hidden = true;
  message.textContent = "Chargement…";
  loadState.hidden = false;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);
  try {
    const r = await fetch("/code?path=" + encodeURIComponent(path), {signal: controller.signal});
    const j = await r.json();
    if(!r.ok || j.error || typeof j.text !== "string" || !Number.isFinite(j.mtime)){
      throw new Error(unreadable(r.status, j.error || ("Réponse invalide (HTTP " + r.status + ")")));
    }
    (document.getElementById("ed") as HTMLDivElement).hidden = false;
    const initial = readBase(j);
    loading = true;
    editor = new toastui.Editor({
      el: (document.getElementById("ed") as HTMLDivElement),
      initialValue: initial,
      initialEditType: "wysiwyg",
      previewStyle: "tab",
      height: "100%",
      theme: editorIsDark() ? "dark" : "light",
      usageStatistics: false,
      plugins: [documentHistory],
      hideModeSwitch: true,
      // Du plus utile au plus rare : la barre replie par la fin.
      toolbarItems: [
        ["heading", "bold", "italic"],
        ["ul", "ol", "task"],
        ["link", "table", "image"],
        ["quote", "code", "codeblock"],
        ["strike", "hr"],
      ],
    });
    watchEditorScheme();
    editor.on("changeMode", showView);
    (document.getElementById("docFoot") as HTMLElement).hidden = false;
    showView("wysiwyg");
    countWords();
    editor.on("change", () => {
      if(loading) return;
      localRevision += 1; setDirty(true); drafts.noteChange(); setState("dirty", "Modifié"); countWordsSoon();
      if(selectionActions) selectionActions.refresh();
    });
    if(window.self !== window.top){
      selectionActions = AtelierStudioMarkdown.createMarkdownWysiwygSelection({
        path,
        getMarkdown: () => editor ? editor.getMarkdown() : "",
      });
    }
    loading = false;
    setState("", "");
    loadState.hidden = true;
    const openedAt = localRevision;
    const restored = await drafts.restore((draft) => {
      // Une frappe déjà enregistrée, ou un rechargement depuis le disque,
      // laisse un tampon propre mais invalide la base lue à l'ouverture.
      if(draft && localRevision !== openedAt) return "deferred";
      // Les anciens brouillons incluaient parfois le BOM ou les CRLF.
      const normalized = draft && {
        ...draft,
        text: studioCore.fromDisk({text: draft.text, mtime: 0}).snapshot.text,
        base: typeof draft.base === "string"
          ? studioCore.fromDisk({text: draft.base, mtime: 0}).snapshot.text : draft.base,
      };
      const plan = studioCore.planDraftRestore(normalized, {text: initial, mtime: j.mtime, revision: j.revision});
      if(plan.outcome === "none") return "none";
      if(dirty) return "deferred";
      loading = true;
      editor.setMarkdown(plan.text, false);
      loading = false;
      baseText = plan.base; diskMtime = plan.baseMtime; localRevision += 1;
      if(plan.outcome === "conflict") diskRevision = draft?.baseRevision ?? "";
      setDirty(true); countWords();
      return plan.outcome;
    });
    if(restored.outcome !== "none"){
      const when = studioCore.formatDraftTime(restored.savedAt);
      setState("dirty", "brouillon non enregistré" + (when ? " du " + when : "") + " restauré"
        + (restored.outcome === "conflict" ? " — le fichier a changé depuis, ⌘S signalera le conflit" : " — ⌘S pour l'enregistrer"));
      if(selectionActions) selectionActions.refresh();
    }
  } catch(error) {
    (document.getElementById("ed") as HTMLDivElement).hidden = true;
    message.textContent = "Impossible de charger le document : " + (error.name === "AbortError" ? "délai dépassé" : error.message);
    retry.hidden = false;
  } finally { clearTimeout(timeout); }
}
(document.getElementById("loadRetry") as HTMLButtonElement).onclick = loadDocument;
void loadDocument();

async function save(): Promise<boolean> {
  if(!editor || loading || saving) return false;
  if(!dirty) return true;
  pendingWrite = writeDocument();
  try { return await pendingWrite; } finally { pendingWrite = null; }
}
async function writeDocument(): Promise<boolean> {
  const text = editor.getMarkdown();
  const encoded = fileFormat ? studioCore.toDisk(text, fileFormat) : text;
  const button = (document.getElementById("save") as HTMLButtonElement);
  saving = true; button.disabled = true; button.setAttribute("aria-busy", "true");
  setState("dirty", "Enregistrement…");
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);
  try {
    const r = await fetch("/codesave", {method:"POST", signal:controller.signal, headers:{"Content-Type":"application/json"},
      body: JSON.stringify({path, text: encoded, mtime: diskMtime, revision: diskRevision})});
    if(r.status === 413) throw new Error("document trop volumineux (HTTP 413). Ton texte reste ici.");
    const j = await r.json();
    if(j.error === "conflit"){
      const current = await fetch("/code?path=" + encodeURIComponent(path), {signal: controller.signal});
      const disk = await current.json();
      if(!current.ok || disk.error || typeof disk.text !== "string" || !Number.isFinite(disk.mtime)
         || (diskRevision !== undefined && typeof disk.revision !== "string")) {
        throw new Error(unreadable(current.status, disk.error || "Conflit avec le disque"));
      }
      readBase(disk);
      setDirty(true); drafts.baseChanged();
      setState("dirty err", "Conflit avec le disque — ⌘S pour écraser"); return false;
    }
    if(!r.ok || j.error || j.ok === false || !Number.isFinite(j.mtime) || (diskRevision !== undefined && typeof j.revision !== "string")) throw new Error(unreadable(r.status, j.error || ("Réponse invalide (HTTP " + r.status + ")")));
    diskMtime = j.mtime; diskRevision = j.revision; localRevision += 1; baseText = text;
    // Une retouche faite pendant l'écriture n'appartient pas au texte confirmé.
    setDirty(editor.getMarkdown() !== text);
    if(dirty) drafts.baseChanged();
    setState(dirty ? "dirty" : "", dirty ? "Modifié" : "Enregistré à " + savedAt());
    return !dirty;
  } catch(error) {
    setDirty(true);
    setState("dirty err", "Échec de l'enregistrement : " + (error.name === "AbortError" ? "délai dépassé — réessayer" : error.message));
    return false;
  } finally {
    clearTimeout(timeout); saving = false; button.disabled = false; button.removeAttribute("aria-busy");
  }
}
(document.getElementById("save") as HTMLButtonElement).onclick = save;
if(studioCore) studioCore.installChatAttach({
  button: document.getElementById("chatAdd"),
  path,
  postToHost: (payload) => { if(window.__atelierPost) window.__atelierPost(payload); },
  notify: (message, kind) => {
    setState(kind === "error" ? "err" : dirty ? "dirty" : "", message);
    if(kind !== "error") setTimeout(() => { if(stateEl.textContent === message) setState(dirty ? "dirty" : "", dirty ? "Modifié" : ""); }, 2400);
  },
});
document.addEventListener("keydown", (e) => {
  if((e.metaKey || e.ctrlKey) && e.key === "s"){ e.preventDefault(); save(); }
});

// Recharge les changements externes seulement tant que le tampon reste propre.
async function pollDocument(){
  if(!editor || loading || saving || polling || document.visibilityState === "hidden") return;
  polling = true;
  const revision = localRevision;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try{
    // /code ignore statonly. Ne pas transférer le manuscrit toutes les 2 s.
    const stat = await fetch("/statfile?path=" + encodeURIComponent(path), {signal: controller.signal});
    if(!stat.ok) return;
    const j = await stat.json();
    if(revision === localRevision && Number.isFinite(j.mtime) && j.mtime !== diskMtime){
      if(dirty || saving){ setState("dirty err", "Le fichier a changé sur le disque"); return; }
      const response = await fetch("/code?path=" + encodeURIComponent(path), {signal: controller.signal});
      const full = await response.json();
      if(revision !== localRevision || dirty || saving || !response.ok || full.error ||
         typeof full.text !== "string" || !Number.isFinite(full.mtime) ||
         (diskRevision !== undefined && typeof full.revision !== "string")) return;
      loading = true;
      editor.setMarkdown(readBase(full), false);
      localRevision += 1;
      if(selectionActions) selectionActions.refresh();
      loading = false; countWords();
      setState("", "Rechargé depuis le disque à " + savedAt());
    }
  }catch(e){} finally { clearTimeout(timer); polling = false; loading = false; }
}
setInterval(pollDocument, 2000);
document.addEventListener("visibilitychange", pollDocument);

