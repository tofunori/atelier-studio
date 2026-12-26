"use strict";
type Journal = import("../studio/core/version_journal.ts").VersionJournal;
type JournalStep = import("../studio/core/version_journal.ts").JournalStep;
// Historique de versions + comparaison EN PLACE (CodeMirror 5) — module partagé
// par latex_studio.html et code_editor.html. Le document affiché reste le buffer
// courant (thème, coloration syntaxique, numéros de ligne et wrap intacts) :
// mots ajoutés surlignés, mots supprimés insérés en widgets barrés, bruit de
// rewrap (retours à la ligne déplacés) filtré. Les versions vivent dans un
// journal par fichier (studio/core/version_journal.ts), gardé par le serveur
// (`/versions`) ; le localStorage n'en tient que ce qu'il n'a pas encore reçu.
//
// Intégration git (si le fichier est suivi — sinon tout se dégrade en silence) :
// - pseudo-version « HEAD » en tête du sélecteur ‹ ± › (naviguer avant la
//   première sauvegarde de session = comparer au dernier commit) ;
// - gouttière : barres vertes (ajouté) / ambre (modifié) et triangle rouge
//   (lignes supprimées) vs HEAD, recalculées en tapant ;
// - clic sur une marque de gouttière → comparaison vs HEAD scrollée à la ligne.
//
// Hôte :
//   const dv = DiffVersions({
//     getCm:       () => cm,            // l'instance est créée après le chargement
//     path,                             // chemin absolu du fichier (clé de stockage)
//     notify:      (msg) => ...,        // message furtif barre de statut ("" = effacer)
//     els:         {tag, prev, next, restore, group?},  // boutons existants de l'hôte
//     restoreText: async (text) => ..., // réécrit le fichier + met à jour le buffer
//     createJournal: () => new VersionJournal(), // journal vide, sans réseau
//     getSaved:    () => "…" | null,    // OPTIONNEL — texte du fichier sur le
//       disque (null : pas encore lu). Sans lui, le buffer en tient lieu : un
//       brouillon non enregistré passerait pour une écriture de l'agent.
//     isDirty:     () => false,         // OPTIONNEL — tampon non enregistré
//   });
//   dv.push(before, after, meta) après chaque sauvegarde / rechargement externe
//   dv.isEquivalent(a, b)     équivalence whitespace adaptée au type de fichier
//   dv.isShown()            le mode comparaison est-il actif ?
//     onMarks: (list, text) => ...,    // OPTIONNEL — publie les marques en
//       termes de SOURCE : [{kind:'add'|'bridge'|'del', line, at, text}], où
//       `at` est leur place dans `text`, le texte comparé. Appelé à chaque
//       (re)calcul et avec [] à la fermeture. 'bridge' = fragment inchangé
//       court absorbé par la fusion sémantique (à peindre plus pâle). Sert aux
//       vues qui n'affichent pas l'éditeur (vue Lecture) : elles ne peuvent pas
//       lire les marques CodeMirror.
//     onNavigate: (line, index, total) => bool, // OPTIONNEL — ⌥↓/⌥↑ et
//       l'ouverture de la comparaison passent d'abord par l'hôte ; true =
//       la vue visible (Lecture) a pris le changement en charge, l'éditeur
//       masqué ne défile pas.
//     onShow: (rank) => void, // OPTIONNEL — on va à ce passage : une vue posée
//       à côté de l'éditeur (le PDF) peut suivre.
//     shownLines: () => ({from, to}) | null, // OPTIONNEL — lignes que montre
//       la vue qui remplace l'éditeur (Lecture) ; null quand on voit l'éditeur.
//     textWithoutAgent: (history) => text, // OPTIONNEL — le texte sans ce que
//       l'agent y a fait (studio/core/review_authors.ts), auquel la revue
//       cumulée se compare. Sans lui, elle se compare au texte d'avant l'agent,
//       et refuser reprend aussi les retouches de l'auteur.
const createDiffVersions = function(opts){
  const { getCm, path, notify, els, restoreText, onMarks, onNavigate, onShow, shownLines } = opts;
  const launchParams = (() => {
    try{ return new URLSearchParams(location.search); }
    catch(e){ return {get: () => null}; }
  })();
  const individualReview = opts.individualReview === true;
  const autoOpenDiff = launchParams.get("diff") === "1";
  const requestedBase = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(launchParams.get("base") || "")
    ? launchParams.get("base") : "";
  // Interventions, décisions de la revue, texte de départ, dernier texte connu
  // du fichier. Le journal conserve les paires avant / après explicites, sans
  // jamais reconstruire un `after` depuis le buffer vivant.
  const journal: Journal = opts.createJournal();
  let baseVersion = null; // {before,ts,head?,sha?}
  let shown = false, marks = [];
  let changePts = [], changeAt = 0; // positions {pos, ch} des changements + index courant
  // Comparaison affichée : {before, label}. `follow` : dans la revue cumulée, ce
  // que `before` devient quand l'auteur tape.
  let extCmp: {before: string; label: string; head?: boolean; follow?: ((live: string) => string) | null} | null = null;
  const curVersion = () => extCmp || baseVersion;
  let headText = null, headSha = "", baseTs = 0; // ts (ms) du commit-base
  let baseGitLocked = false;
  // `baseVersion` = base D'AFFICHAGE (cumul, ruban, compteur) : elle avance avec
  // le dépôt et avec les jalons. Le texte de départ du journal
  // (`journal.anchor`), lui, ne bouge jamais (PIEGES_CONNUS §3b).
  let pendingRebase = null; // avancée de base retenue pendant une vue historique
  const GUTTER = "dv-git";
  const SOURCES = new Set(["user-save", "external-reload", "external-merge", "external-conflict", "restore", "legacy"]);
  const STATUSES = new Set(["applied", "pending-conflict"]);
  let idSeq = 0;
  const idNonce = (() => {
    try { return crypto.randomUUID().slice(0, 8); }
    catch(e){ return Math.random().toString(36).slice(2, 10); }
  })();
  let runtimePushes = 0; // empêche le rattrapage à l'ouverture de doubler une action déjà journalisée

  // Le numéro est complété de zéros : à la même milliseconde, le journal range
  // les interventions par identifiant.
  function newId(ts: number){ return "dv-" + ts + "-" + idNonce + "-" + String(++idSeq).padStart(4, "0"); }
  function extension(){
    const name = path.split(/[\\/]/).pop() || "";
    const dot = name.lastIndexOf(".");
    return dot >= 0 ? name.slice(dot + 1).toLowerCase() : "";
  }
  function proseKey(text, mode: string){
    const lines = String(text).replace(/\r\n?/g, "\n").split("\n");
    const tokens = [];
    let prose: string[] = [];
    let exactEnv = null;
    let fenced = null;
    const flush = () => {
      if(!prose.length) return;
      tokens.push("P:" + prose.join(" ").replace(/[ \t]+/g, " ").trim());
      prose = [];
    };
    const latexComment = (line) => {
      for(let i = 0; i < line.length; i++){
        if(line[i] !== "%") continue;
        let slashes = 0;
        for(let j = i - 1; j >= 0 && line[j] === "\\"; j--) slashes++;
        if(slashes % 2 === 0) return true;
      }
      return false;
    };
    for(const line of lines){
      if(mode === "latex"){
        const begin = line.match(/\\begin\{(verbatim|lstlisting|minted)\}/);
        if(exactEnv || begin){
          flush();
          if(!exactEnv) exactEnv = begin[1];
          tokens.push("X:" + line);
          if(new RegExp("\\\\end\\{" + exactEnv + "\\}").test(line)) exactEnv = null;
          continue;
        }
        if(latexComment(line)){
          flush();
          tokens.push("C:" + line);
          continue;
        }
        if(/^\s*\\/.test(line)){
          flush();
          tokens.push("X:" + line);
          continue;
        }
      }
      if(mode === "markdown"){
        const fence = line.match(/^\s*(```+|~~~+)/);
        if(fenced || fence){
          flush();
          tokens.push("X:" + line);
          if(!fenced) fenced = fence[1][0];
          else if(fence && fence[1][0] === fenced) fenced = null;
          continue;
        }
        const structural = /^(?: {4}|\t|\s{0,3}(?:#{1,6}\s|>|[-+*]\s|\d+[.)]\s|(?:[-*_]\s*){3,})|.*\|.*\||.* {2})$/.test(line);
        if(structural && line.trim()){
          flush();
          tokens.push("X:" + line);
          continue;
        }
      }
      if(/^\s*$/.test(line)){
        flush();
        tokens.push("B");
      } else prose.push(line.trim());
    }
    flush();
    // `split("\n")` crée un unique élément vide artificiel après le
    // retour terminal. Toute ligne blanche terminale supplémentaire est réelle.
    if(tokens[tokens.length - 1] === "B") tokens.pop();
    return JSON.stringify(tokens);
  }
  const BLANK = /\s/;
  /** Vrai si les deux textes ont les mêmes signes, blancs mis à part. S'arrête au
   * premier qui diffère : une revue compare deux manuscrits à chaque décision. */
  function sameInk(a: string, b: string){
    for(let i = 0, j = 0; ; i++, j++){
      if(a.charCodeAt(i) === b.charCodeAt(j)) continue;
      while(i < a.length && BLANK.test(a[i])) i++;
      while(j < b.length && BLANK.test(b[j])) j++;
      if(i >= a.length || j >= b.length) return i >= a.length && j >= b.length;
      if(a.charCodeAt(i) !== b.charCodeAt(j)) return false;
    }
  }
  function equivalent(a: string, b: string){
    if(a === b) return true;
    if(!sameInk(a, b)) return false;
    const ext = extension();
    if(ext === "tex" || ext === "ltx") return proseKey(a, "latex") === proseKey(b, "latex");
    if(["md", "markdown", "mdown", "mkd"].includes(ext)) return proseKey(a, "markdown") === proseKey(b, "markdown");
    if(ext === "txt" || ext === "text") return proseKey(a, "text") === proseKey(b, "text");
    // Tous les modes code, connus ou futurs, conservent chaque blanc.
    return false;
  }

  // styles des décorations + gouttière (une seule injection par page)
  if(!document.getElementById("dvStyles")){
    const st = document.createElement("style");
    st.id = "dvStyles";
    // EDIT-12 : les couleurs du diff dérivent des états du thème (clair et
    // sombre) ; le ruban les relit par getComputedStyle.
    st.textContent =
      ":root{--dv-add:var(--status-success,#34c98e);--dv-del:var(--status-error,#e06c75);--dv-mod:var(--status-warning,#e8b34a)}" +
      ".dAddM{background:color-mix(in srgb,var(--dv-add) 18%,transparent);border-bottom:1px solid color-mix(in srgb,var(--dv-add) 60%,transparent);border-radius:2px}" +
      ".dDelW{background:color-mix(in srgb,var(--dv-del) 14%,transparent);color:color-mix(in srgb,var(--dv-del) 70%,var(--txt,#dbdfe5));text-decoration:line-through;border-radius:2px;padding:0 1px}" +
      ".CodeMirror .dv-git{width:6px}" +
      ".dv-cell{position:relative;width:6px;height:1.55em}" +
      ".dv-bar{position:absolute;left:1px;top:0;bottom:-2px;width:3px;cursor:pointer}" +
      ".dv-bar.a{background:color-mix(in srgb,var(--dv-add) 85%,transparent)}" +
      ".dv-bar.m{background:color-mix(in srgb,var(--dv-mod) 85%,transparent)}" +
      ".dv-del{position:absolute;left:0;top:-5px;width:0;height:0;cursor:pointer;" +
        "border-left:7px solid var(--dv-del);border-top:5px solid transparent;border-bottom:5px solid transparent}" +
      ".dv-del.eof{top:auto;bottom:-4px}" +
      // Instrument de versions stable : commit | ‹ ±N › | restaurer | historique.
      // Les contrôles sont désactivés, jamais retirés, pour supprimer tout
      // jitter — sauf « rétablir », qui n'a aucun sens hors comparaison et
      // occupait 30 px désactivés en permanence. Il revient AVEC la
      // comparaison : la géométrie ne bouge donc que sur une action explicite.
      "#dvNav{display:inline-flex;align-items:center;height:24px;overflow:hidden;vertical-align:middle}" +
      "#dvNav .dvNavA{display:inline-flex;align-items:center;justify-content:center;width:22px;height:24px;background:transparent;border:none;color:var(--muted,#8b93a1);cursor:pointer;padding:0}" +
      "#dvNav .dvNavA:hover:not(:disabled){color:var(--txt,#dbdfe5);background:var(--surface-hover,color-mix(in srgb,var(--txt,#dbdfe5) 6%,transparent))}" +
      "#dvNav .dvNavA:disabled{color:color-mix(in srgb,var(--muted,#8b93a1) 42%,transparent);cursor:default;background:none}" +
      // Fanion et pastille git : icône seule, l'infobulle porte le sens.
      "#dvStone,#dvTrack{position:relative;display:inline-flex;align-items:center;justify-content:center;" +
      "width:22px;height:24px;background:transparent;border:none;border-radius:6px;" +
      "color:var(--muted,#8b93a1);cursor:pointer;padding:0;transition:color var(--motion-standard,140ms) var(--ease-out,ease-out),background var(--motion-standard,140ms) var(--ease-out,ease-out)}" +
      "#dvStone:hover:not(:disabled),#dvTrack:hover:not(:disabled){color:var(--txt,#dbdfe5);background:var(--surface-hover,color-mix(in srgb,var(--txt,#dbdfe5) 6%,transparent))}" +
      "#dvStone.on{color:var(--accent,#e8823a)}" +
      "#dvTrack.dot::after{content:\"\";position:absolute;top:3px;right:2px;width:5px;height:5px;" +
      "border-radius:999px;background:var(--accent,#e8823a)}" +
      "#dvNav .dvMeta{display:inline-flex;align-items:center;gap:8px;margin-left:8px;white-space:nowrap;" +
        "font-size:var(--fs-label, 11px);color:var(--muted,#8b93a1);font-variant-numeric:tabular-nums}" +
      "#dvNav .dvMeta[hidden]{display:none}" +
      "#dvNav .dvMetaAdd{color:var(--status-success,#98c379)}" +
      "#dvNav .dvMetaDel{color:var(--status-error,#e06c75)}" +
      "@media(max-width:900px){#dvNav .dvMeta{display:none}}" +
      "#dvNav .dvNavC{min-width:58px;width:auto!important;gap:5px;padding:0 7px!important;font-variant-numeric:tabular-nums;user-select:none}" +
      "#dvNav .dvNavC .dv-count{min-width:14px;text-align:left;font-size:0}" +
      "#dvNav .dvNavC .dv-count::after{content:attr(data-compact);font-size:var(--fs-caption, 10px)}" +
      // Ruban de révisions : une colonne par intervention, ce qui entre au-dessus
      // de la médiane, ce qui sort en dessous. Canvas et non DOM — la barre ne
      // doit pas grossir avec l'historique.
      "#dvNav .dvRibHost{position:relative;display:inline-flex;align-items:center;padding:0 4px}" +
      "#dvNav canvas.dvRib{display:block;width:132px;height:14px;border-radius:2px;" +
        "cursor:ew-resize;touch-action:none}" +
      "#dvNav canvas.dvRib.off{cursor:default;opacity:.7}" +
      "#dvNav canvas.dvRib:focus-visible{outline:var(--focus-ring-width,1px) solid var(--focus-ring-color,var(--accent));outline-offset:var(--focus-ring-offset,1px)}" +
      ".dvPeek{position:absolute;bottom:calc(100% + 8px);left:0;z-index:401;display:none;" +
        "flex-direction:column;gap:2px;min-width:132px;padding:8px;border-radius:10px;" +
        "background:var(--popover,var(--card,#1a1d22));border:none;" +
        "box-shadow:var(--elevation-overlay,var(--elev,0 4px 16px rgba(0,0,0,.25)));pointer-events:none;white-space:nowrap}" +
      ".dvPeek.on{display:flex}" +
      ".dvPeek .dvPeekTop{font-size:var(--fs-label, 11px);font-weight:500;color:var(--txt,#dbdfe5);font-variant-numeric:tabular-nums}" +
      ".dvPeek .dvPeekNum{display:flex;gap:8px;font-size:var(--fs-label, 11px);font-variant-numeric:tabular-nums}" +
      ".dvPeek .dvPeekNum .a{color:var(--dv-add,#34c98e);font-weight:500}" +
      ".dvPeek .dvPeekNum .r{color:var(--dv-del,#e06c75);font-weight:500}" +
      ".dvPeek .dvPeekSrc{font-size:var(--fs-caption, 10px);color:var(--muted,#8b93a1)}" +
      ".dvPeek.bad .dvPeekSrc{color:var(--dv-del,#e06c75)}" +
      // compositeur de commit ciblé : mêmes tokens que l'app Atelier, sans
      // palette bleue autonome ni changement de géométrie pendant l'IA.
      "#dvCommitPop{position:fixed;z-index:400;display:none;flex-direction:column;gap:10px;" +
        "box-sizing:border-box;width:min(390px,calc(100vw - 16px));padding:12px;" +
        "background:var(--popover,var(--surface-overlay,var(--surface-raised,var(--card,#1a1d22))));" +
        "color:var(--popover-foreground,var(--text-primary,var(--txt,#dbdfe5)));" +
        "border:none;border-radius:10px;" +
        "box-shadow:var(--elevation-overlay,var(--elev,0 4px 16px rgba(0,0,0,.25)));font:var(--fs-body, 13px)/1.4 var(--ui-font,-apple-system,sans-serif)}" +
      ".dvCommitHead{display:flex;align-items:center;min-width:0;gap:8px}" +
      ".dvCommitTitle{display:flex;align-items:baseline;min-width:0;gap:7px;color:var(--text-tertiary,var(--muted));font-size:var(--fs-label, 11px)}" +
      ".dvCommitTitle strong{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--text-primary,var(--txt));font:500 var(--fs-body-s, 12px)/1.3 var(--code-font,ui-monospace,monospace)}" +
      ".dvCommitClose{margin-left:auto;width:26px;height:26px;display:inline-flex;align-items:center;justify-content:center;padding:0;" +
        "border:0;border-radius:6px;background:transparent;color:var(--text-tertiary,var(--muted));cursor:pointer}" +
      ".dvCommitClose:hover{background:color-mix(in srgb,var(--text-primary,var(--txt)) 7%,transparent);color:var(--text-primary,var(--txt))}" +
      ".dvCommitClose svg{width:14px;height:14px}" +
      "#dvCommitText{box-sizing:border-box;width:100%;min-height:72px;max-height:150px;resize:vertical;padding:8px 10px;" +
        "border:1px solid var(--border-interactive,var(--border-strong,var(--border,#333a45)));border-radius:6px;outline:0;" +
        "background:var(--surface-inset,var(--card2,#1a1d22));color:var(--text-primary,var(--txt,#dbdfe5));" +
        "font:var(--fs-body-s, 12px)/1.5 var(--ui-font,-apple-system,sans-serif)}" +
      "#dvCommitText::placeholder{color:var(--text-tertiary,var(--muted));opacity:.72}" +
      "#dvCommitText:focus-visible{outline:var(--focus-ring-width,1px) solid var(--focus-ring-color,var(--accent));outline-offset:var(--focus-ring-offset,1px)}" +
      ".dvCommitFoot{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:8px;min-width:0}" +
      ".dvCommitHint{min-width:0;overflow:hidden;text-overflow:ellipsis;color:var(--text-tertiary,var(--muted));font-size:var(--fs-caption, 10px);white-space:nowrap}" +
      ".dvCommitActions{display:flex;align-items:center;gap:7px;flex:none}" +
      ".dvCommitBtn{height:30px;display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:0 10px;" +
        "border:1px solid transparent;border-radius:6px;font:500 var(--fs-label, 11px)/1 var(--ui-font,-apple-system,sans-serif);cursor:pointer;white-space:nowrap}" +
      ".dvCommitBtn svg{width:13px;height:13px;flex:none}" +
      ".dvCommitBtn:active:not(:disabled){transform:scale(.97)}" +
      ".dvCommitBtn:focus-visible,.dvCommitClose:focus-visible{outline:var(--focus-ring-width,1px) solid var(--focus-ring-color,var(--accent));outline-offset:var(--focus-ring-offset,1px)}" +
      ".dvCommitBtn:disabled{cursor:default;opacity:.45}" +
      ".dvCommitAi{min-width:108px;background:transparent;border-color:var(--border-subtle,var(--border));color:var(--text-secondary,var(--txt))}" +
      ".dvCommitAi:hover:not(:disabled){background:color-mix(in srgb,var(--text-primary,var(--txt)) 7%,transparent)}" +
      // Action principale pleine, mais jamais à l'encre (2026-10-21 : « pas de
      // blanc dans les boutons ») : jetons --fill-* de tokens.css.
      ".dvCommitDo{background:var(--fill-primary,var(--border-default,var(--border-strong,var(--border))));color:var(--on-fill-primary,var(--text-primary,var(--txt)));border-color:transparent;transition:background-color var(--motion-fast,120ms) var(--ease-out,ease-out)}" +
      ".dvCommitDo:hover:not(:disabled){background:var(--fill-primary-hover,color-mix(in srgb,var(--fill-primary,var(--border-default,var(--border-strong,var(--border)))) 84%,var(--on-fill-primary,var(--text-primary,var(--txt))) 16%))}" +
      "@media(max-width:430px){.dvCommitHint{display:none}.dvCommitActions{margin-left:auto}}" +
      // Repère de saut (TRANS-28) : teinte d'accent visible en clair comme en
      // sombre — 700 ms, exception documentée au plafond (repère, pas transition).
      ".CodeMirror .dv-flash{animation:dvflash 700ms ease-out}" +
      "@keyframes dvflash{0%{background:color-mix(in srgb,var(--accent,#5b9dff) 18%,transparent)}100%{background:transparent}}" +
      "@media (prefers-reduced-motion:reduce){.CodeMirror .dv-flash{animation:none}}";
    document.head.appendChild(st);
  }

  // ---- journal : ce que le serveur n'a pas encore ------------------------
  // Tout ce qui entre au journal part aussitôt au serveur, et repart jusqu'à
  // ce qu'il l'ait gardé. En attendant, un brouillon local le tient : une page
  // rechargée le reprend. Chaque page a le sien : deux vues du même fichier ne
  // s'effacent rien, et aucune n'envoie le travail de l'autre.
  const DRAFTS = "texDiffV1:" + path, DRAFT_KEY = DRAFTS + "#" + idNonce;
  const RETRY_MS = 5000, RETRY_MAX_MS = 60000;
  let served = true;    // faux : fichier hors du projet, son historique ne vit que le temps de la page
  let restored = false; // état du serveur reçu
  let sending = false, failures = 0;
  let sendTimer: string|number|NodeJS.Timeout = null;
  /** Faux : brouillon trop lourd pour le navigateur. Le serveur le recevra. */
  function saveDraft(){
    try{
      const draft = journal.draft();
      if(draft === null) localStorage.removeItem(DRAFT_KEY);
      else localStorage.setItem(DRAFT_KEY, draft);
      return true;
    }catch(e){ return false; }
  }
  /** À l'ouverture : les brouillons laissés par d'autres pages du même fichier
   * passent dans le nôtre. */
  function takeDrafts(){
    const left = Array.from({length: localStorage.length}, (_, i) => localStorage.key(i))
      .filter(key => key !== DRAFT_KEY && key.startsWith(DRAFTS) && /^(#\w+)?$/.test(key.slice(DRAFTS.length)));
    for(const key of left) journal.absorbDraft(localStorage.getItem(key));
    if(left.length && saveDraft()) for(const key of left) localStorage.removeItem(key);
  }
  function sendIn(delay: number){
    clearTimeout(sendTimer);
    sendTimer = setTimeout(sendJournal, delay);
  }
  /** Le journal vient de changer : le faire garder. Avant l'état du serveur, on
   * lui laisse le temps d'arriver ; ensuite c'est tout de suite, pour qu'un ⌘S
   * suivi d'un ⌘Q ne soit pas perdu. */
  function persist(){
    if(!served) return;
    saveDraft();
    sendIn(restored ? 0 : 400);
  }
  /** Prend l'état du serveur ; ce qu'il n'a pas encore reste au journal. */
  function adoptState(state){
    const list = interList(), current = list[navMode]?.id, wasLast = navMode === list.length - 1;
    if(!journal.absorb(state)) return false;
    if(current){
      // L'intervention affichée le reste ; la revue vivante reste la dernière.
      const now = interList(), at = individualReview && wasLast ? now.length - 1 : now.findIndex(it => it.id === current);
      if(at >= 0) navMode = at;
      // Une autre vue du fichier a raconté la suite, ou la même écriture : la
      // revue ouverte la suit, et se ferme s'il n'y a plus rien à décider.
      if(shown && individualReview && wasLast && !tt && now[navMode]?.id !== current){
        if(pendingAgentSpan(now)) showStep(navMode, {navigate: false});
        else toggle(false);
      }
    }
    updateNav();
    return true;
  }
  async function sendJournal(){
    if(sending || !served) return;
    sending = true;
    try{
      let conflicts = 0;
      for(let batch = journal.batch(); batch; batch = journal.batch()){
        const response = await fetch("/versions", {method: "POST", headers: {"Content-Type": "application/json"},
          body: JSON.stringify({path, expectedRevision: journal.revision, ops: batch.ops})});
        const reply = await response.json().catch(() => null);
        if(reply?.ok && Number.isInteger(reply.revision)){
          journal.acknowledge(batch, reply.revision);
          conflicts = 0;
          saveDraft();
        }
        // Une autre vue du même fichier a écrit entre-temps : on repart de là.
        else if(reply?.error === "revision-conflict" && ++conflicts <= 4 && adoptState(reply.state)) continue;
        // Textes que le serveur n'a plus : ils repartent avec l'envoi.
        else if(reply?.error === "missing-texts" && journal.resend(reply.hashes)) continue;
        // Refusé pour de bon : l'élément en cause est mis de côté, la suite passe.
        else if(response.status === 400 || response.status === 413){
          if(journal.refuse(batch)) notify("version non enregistrée dans l'historique : refusée par le serveur");
        }
        else throw new Error(reply?.error || "HTTP " + response.status);
      }
      if(failures > 1) notify("");
      failures = 0;
    }catch(e){
      // Une coupure brève se rattrape sans rien dire.
      if(++failures === 2) notify("historique des versions non enregistré, nouvel essai en cours");
      sendIn(Math.min(RETRY_MS * 2 ** (failures - 1), RETRY_MAX_MS));
    }finally{ sending = false; }
  }
  function arm(){
    if(els.group) els.group.style.display = "";
    els.tag.disabled = false; els.tag.style.opacity = "";
    if(els.restore){ els.restore.style.display = shown ? "" : "none"; els.restore.disabled = !shown; }
    ensureNavUi();
    if(!individualReview){ ensureCommitUi(); ensureStoneUi(); ensureHistUi(); }
    updateTag();
    updateNav();
  }
  function labelOf(v){
    if(!v) return "";
    return v.head ? "HEAD" + (v.sha ? " (" + v.sha + ")" : "") : "base";
  }
  function updateTag(){
    if(individualReview){els.tag.title = "Afficher les changements de cette intervention";return;}
    els.tag.title = "Modifications — " + labelOf(baseVersion) + " (cliquer : comparer)";
    if(els.prev) els.prev.disabled = true;
    if(els.next) els.next.disabled = true;
  }
  // Marques en termes de SOURCE pour les vues sans éditeur (vue Lecture).
  // Reprend la sémantique de la boucle d'applyRender (fusion sémantique,
  // appariement du bruit de rewrap) SANS CodeMirror : le chemin cm6 rend le
  // diff nativement (showMergeDiff) et ne passe jamais par applyRender — la
  // publication doit donc être calculable seule (vécu 2026-08-17).
  function computeSrcMarks(inputParts, after){
    const wsn = (s2) => s2.replace(/\s+/g, " ").trim();
    let parts = inputParts;
    if(parts.length){
      const merged = [];
      let i2 = 0;
      while(i2 < parts.length){
        const pt = parts[i2];
        if(!pt.added && !pt.removed){ merged.push(pt); i2++; continue; }
        // segs distingue, DANS le bloc ajouté fusionné, les vrais ajouts des
        // « ponts » (fragments inchangés ≤ 16 car. absorbés par la fusion) —
        // la Lecture les peint dans un vert plus pâle (kind "bridge").
        let R = "", A = "", j2 = i2;
        const segs = [];
        while(j2 < parts.length){
          const q = parts[j2];
          if(q.removed){ R += q.value; j2++; continue; }
          if(q.added){ A += q.value; segs.push({value: q.value}); j2++; continue; }
          const nx = parts[j2 + 1];
          if(nx && (nx.added || nx.removed) && q.value.length <= 16){
            R += q.value; A += q.value; segs.push({value: q.value, bridge: true}); j2++; continue;
          }
          break;
        }
        if(R) merged.push({removed: true, value: R});
        if(A) merged.push({added: true, value: A, segs});
        i2 = j2;
      }
      parts = merged;
    }
    const noisePair = (i: number) => {
      const pt = parts[i];
      for(let j = i + 1; j <= i + 2 && j < parts.length; j++){
        const cand = parts[j];
        if(j === i + 1 && !cand.removed && !cand.added){
          if(wsn(cand.value) !== "") return -1;
          continue;
        }
        if(!!cand.removed === !pt.removed && !!cand.added === !pt.added
           && wsn(cand.value) === wsn(pt.value)) return j;
        return -1;
      }
      return -1;
    };
    const countNl = (v: string|string[]) => { let n = 0, k = -1; while((k = v.indexOf("\n", k + 1)) >= 0) n++; return n; };
    const skip = new Set();
    const out = [];
    let line = 0, at = 0;
    const pass = (value: string) => { line += countNl(value); at += value.length; };
    for(let i = 0; i < parts.length; i++){
      const pt = parts[i];
      if(skip.has(i)){ if(!pt.removed) pass(pt.value); continue; }
      if(pt.removed){
        if(wsn(pt.value)){
          const j = noisePair(i);
          if(j >= 0){ skip.add(j); continue; }
        }
        if(!wsn(pt.value)) continue;
        // Texte COMPLET : la Lecture le déplie sur place, une troncature
        // rendrait la comparaison mot à mot impossible.
        out.push({kind: "del", line, at, text: pt.value.replace(/\s+/g, " ").trim()});
        continue;
      }
      if(pt.added && wsn(pt.value)){
        const j = noisePair(i);
        if(j >= 0){ skip.add(j); pass(pt.value); continue; }
        for(const sg of pt.segs?.some((part) => part.bridge) ? pt.segs : [pt]){
          if(wsn(sg.value)) out.push({kind: sg.bridge ? "bridge" : "add", line, at, text: sg.value});
          pass(sg.value);
        }
        continue;
      }
      pass(pt.value);
    }
    return out;
  }

  function clearMarks(){
    marks.forEach(m => { try{ m.clear(); }catch(e){} });
    marks = [];
  }
  // Les marques CodeMirror ne valent que pour l'éditeur ; la vue Lecture a
  // besoin des mêmes changements en termes de source pour les retrouver dans
  // son rendu. Elle garde les siennes tant que les suivantes se calculent : les
  // retirer d'abord les faisait clignoter à chaque écriture de l'agent.
  let published = "[]", publishedText = "";
  function publishMarks(list, text = ""){
    if(typeof onMarks !== "function") return;
    const signature = JSON.stringify(list);
    if(signature === published && text === publishedText) return;   // rendu identique : ne pas repeindre
    published = signature; publishedText = text;
    try{ onMarks(list, text); }catch(e){}
  }
  let diffWorker: Worker = null, workerFailed = false, renderRequestId = 0, renderTimer: string|number|NodeJS.Timeout = null;
  let renderFrame: number | null = null;
  const LOCAL_WORD_LIMIT = 12000;
  const RENDER_DELAY = 35;
  const renderCache = []; // {before, after, parts, coarse}, du plus ancien au plus récent
  function workerUrl(){
    let url = "/.fig_thumbs/diff_worker.js";
    try{ const token = new URLSearchParams(location.search).get("token"); if(token) url += "?token=" + encodeURIComponent(token); }catch(e){}
    return url;
  }
  function ensureWorker(){
    if(diffWorker || workerFailed || typeof Worker === "undefined") return diffWorker;
    try{
      diffWorker = new Worker(workerUrl());
      diffWorker.onerror = () => { workerFailed = true; try{ diffWorker.terminate(); }catch(e){} diffWorker = null; };
    }catch(e){ workerFailed = true; diffWorker = null; }
    return diffWorker;
  }
  function lineFallback(before, after, isCurrent, done){
    const splitLines = (text: string|string[], callback) => {
      const lines = []; let at = 0;
      const step = () => {
        if(!isCurrent()) return;
        let count = 0;
        while(at < text.length && count++ < 300){
          const end = text.indexOf("\n", at);
          if(end < 0){ lines.push(text.slice(at)); at = text.length; break; }
          lines.push(text.slice(at, end + 1)); at = end + 1;
        }
        at < text.length ? setTimeout(step, 0) : callback(lines);
      };
      setTimeout(step, 0);
    };
    const build = (lines: string[], start: number, end: number, callback) => {
      let at = start, value = "";
      const step = () => {
        if(!isCurrent()) return;
        let chunk = "", count = 0;
        while(at < end && count++ < 200) chunk += lines[at++];
        value += chunk;
        at < end ? setTimeout(step, 0) : callback(value);
      };
      setTimeout(step, 0);
    };
    splitLines(before, (a) => splitLines(after, (b) => {
    let prefix = 0, suffix = 0;
    const scanPrefix = () => {
      const stop = Math.min(prefix + 500, a.length, b.length);
      while(prefix < stop && a[prefix] === b[prefix]) prefix++;
      if(prefix === stop && prefix < a.length && prefix < b.length)
        return setTimeout(scanPrefix, 0);
      scanSuffix();
    };
    const scanSuffix = () => {
      const stop = Math.min(suffix + 500, a.length - prefix, b.length - prefix);
      while(suffix < stop && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix++;
      if(suffix === stop && suffix < a.length - prefix && suffix < b.length - prefix)
        return setTimeout(scanSuffix, 0);
      if(!isCurrent()) return;
      build(a, 0, prefix, (commonBefore) =>
      build(a, prefix, a.length - suffix, (removed) =>
      build(b, prefix, b.length - suffix, (added) =>
      build(b, b.length - suffix, b.length, (commonAfter) => {
      const parts = [];
      if(commonBefore) parts.push({value:commonBefore});
      if(removed) parts.push({removed:true,value:removed});
      if(added) parts.push({added:true,value:added});
      if(commonAfter) parts.push({value:commonAfter});
      done(parts, true);
      }))));
    };
    setTimeout(scanPrefix, 0);
    }));
  }
  function cancelRender(){
    renderRequestId++; clearTimeout(renderTimer); renderTimer = null;
    if(renderFrame !== null){ cancelAnimationFrame(renderFrame); renderFrame = null; }
    if(diffWorker){ try{ diffWorker.terminate(); }catch(e){} diffWorker = null; }
  }
  /** Lignes que montre la vue Lecture ; null quand on voit l'éditeur. */
  function readerLines(): {from: number; to: number} | null {
    return typeof shownLines === "function" ? shownLines() : null;
  }
  /** Passage où se placer : celui qu'on a sous les yeux, sinon le plus proche. */
  function nearestChange(cm){
    const reader = readerLines();
    if(!reader && typeof cm.nearestPassage === "function") return Math.max(0, cm.nearestPassage());
    const cur = cm.getCursor(), line = reader ? (reader.from + reader.to) / 2 : cur.line, curCh = cm.indexFromPos(cur);
    let best = Infinity, at = 0;
    changePts.forEach((p, k) => {
      const d = Math.abs(p.pos.line - line) * 100000 + Math.abs(p.ch - curCh);
      if(d < best){ best = d; at = k; }
    });
    return at;
  }
  /** Rien ne se décide sans avoir été vu. */
  function isChangeSeen(cm){
    const reader = readerLines(), line = changePts[changeAt]?.pos.line;
    if(reader) return line >= reader.from && line <= reader.to;
    return typeof cm.passageOnScreen !== "function" || cm.passageOnScreen(changeAt);
  }
  /** `navigate` : montrer un passage. `from` : le premier à partir de cette
   * position du texte (après une décision), sinon celui qu'on a sous les yeux. */
  function render({navigate = true, from = null}: {navigate?: boolean; from?: number | null} = {}, waited = false){
    const v = curVersion(), cm = getCm();
    if(!v || !cm) return;
    cancelRender();
    const requestId = renderRequestId;
    clearMarks(); changePts = []; reviewWords = null;
    const after = cm.getValue();
    if(extCmp?.follow) extCmp.before = extCmp.follow(after);
    // cm6 : le diff se rend NATIVEMENT (showMergeDiff) et applyRender ne
    // tourne jamais — mais la vue Lecture a quand même besoin des marques en
    // termes de source. On laisse donc la distribution async se dérouler,
    // en mode « publication seule » (vécu 2026-08-17 : aucune marque en
    // Lecture parce que ce chemin retournait avant de publier).
    const native = cm.hasNativeMergeDiff && typeof cm.showMergeDiff === "function";
    function showNative(){
      // Variante E (2026-09-10) : les décisions vivent dans une carte flottante
      // du volet éditeur ; `toolbar: true` = ni gouttière ni bouton dans le texte.
      // Variante F2 (2026-09-10) : décision ancrée au passage (pilule inline +
      // trait en rangées visuelles) ; ni gouttière, ni carte, ni barre.
      // L'éditeur garde en place la ligne qu'on lit pendant qu'il ouvre la
      // revue (l'ancien texte s'insère, les zones inchangées se replient).
      changePts = cm.showMergeDiff(v.before, individualReview
        ? {onDecision: !tt ? decideReview : null, individual: true, anchored: true, onLatest: () => showStep(interList().length - 1), onCurrent,
          go: (rank: number) => gotoChange(rank, true), follow: extCmp?.follow}
        : undefined) || [];
      changeAt = 0;
      if(changePts.length > 1){
        const next = from == null ? -1 : changePts.findIndex(p => p.ch >= from);
        changeAt = from == null ? nearestChange(cm) : next < 0 ? changePts.length - 1 : next;
      }
      const note = changePts.length
        ? changePts.length + " bloc" + (changePts.length > 1 ? "s" : "") + " modifié" + (changePts.length > 1 ? "s" : "")
        : "aucun changement de texte";
      notify("comparaison " + (extCmp ? extCmp.label : labelOf(baseVersion)) + " · " + note + " · Échap pour fermer");
      // Revue individuelle : ce mode ne replie pas les zones inchangées, donc
      // un passage hors écran laissait « Diff · 140/140 » sans rien de visible
      // (vécu 2026-09-10). On montre toujours un passage : celui qu'on a sous
      // les yeux s'il y en a un (rien ne bouge), sinon le plus proche. Aller au
      // premier renvoyait en tête du chapitre après chaque décision.
      // gotoChange actualise déjà la barre. La mesurer avant de désigner
      // le passage forcerait deux mises en page de la même revue.
      if(changePts.length && navigate) gotoChange(changeAt, true, from == null);
      else { cm.focusPassage?.(changeAt); updateNav(); }
    }
    const wsn = (s: string) => s.replace(/\s+/g, " ").trim();
    const cached = renderCache.find(entry => entry.before === v.before && entry.after === after);
    const apply = (parts, coarse = false, warning = "") => {
      if(requestId !== renderRequestId || !shown || curVersion() !== v || cm.getValue() !== after) return;
      if(!cached && renderCache.push({before: v.before, after, parts, coarse}) > 8) renderCache.shift();
      reviewWords = coarse ? null : wordStats(parts);
      if(native){ publishMarks(computeSrcMarks(parts, after), after); updateNav(); return; }
      applyRender(v, cm, after, parts, coarse, warning, navigate);
    };
    function compareWords(){
      if(requestId !== renderRequestId) return;
      const fallback = (warn: boolean) => {
        if(v.before.length + after.length <= LOCAL_WORD_LIMIT)
          apply(Diff.diffWordsWithSpace(v.before, after), false, warn ? "diff Worker indisponible — fallback local" : "");
        else lineFallback(v.before, after, () => requestId === renderRequestId, apply);
      };
      const worker = ensureWorker();
      if(worker){
        worker.onerror = () => {
          if(requestId !== renderRequestId || diffWorker !== worker) return;
          workerFailed = true; try{ worker.terminate(); }catch(e){} diffWorker = null;
          fallback(true);
        };
        worker.onmessage = ({data}) => {
          if(data?.requestId !== renderRequestId || diffWorker !== worker) return;
          if(data.error){ fallback(true); return; }
          apply(data.parts || [], false);
        };
        worker.postMessage({requestId, before:v.before, after});
      } else fallback(false);
    }
    // Une grande revue a déjà laissé la main au navigateur. Le worker peut
    // calculer les mots pendant que CodeMirror place les changements.
    const same = !cached && sameInk(v.before, after) && wsn(v.before) === wsn(after);
    if(waited && !cached && !same) compareWords();
    if(native) showNative();
    if(cached) apply(cached.parts, cached.coarse);
    else if(same) apply([], false);
    else if(!waited && requestId === renderRequestId) renderTimer = setTimeout(compareWords, RENDER_DELAY);
  }
  function applyRender(v, cm, after, inputParts, coarse: boolean, warning: string, navigate = true){
    clearMarks();
    const wsn = (s) => s.replace(/\s+/g, " ").trim();
    let parts = inputParts;
    // diffWordsWithSpace garantit que la concaténation des parts non-removed
    // reproduit exactement le buffer → offsets sûrs pour markText/setBookmark.
    // Fusion sémantique : une phrase récrite produit une alternance mot à mot
    // (supprimé/ajouté/commun court/supprimé/…) illisible. Les groupes de
    // changements séparés par un bout commun court (≤ 16 car.) sont fusionnés
    // en UN bloc supprimé + UN bloc ajouté — le commun est absorbé des deux
    // côtés, donc la concaténation des parts non-removed reste exactement le
    // buffer (offsets sûrs).
    if(parts.length){
      const merged = [];
      let i2 = 0;
      while(i2 < parts.length){
        const pt = parts[i2];
        if(!pt.added && !pt.removed){ merged.push(pt); i2++; continue; }
        let R = "", A = "", j2 = i2;
        const segs = []; // vrais ajouts vs « ponts » absorbés (voir computeSrcMarks)
        while(j2 < parts.length){
          const q = parts[j2];
          if(q.removed){ R += q.value; j2++; continue; }
          if(q.added){ A += q.value; segs.push({value: q.value}); j2++; continue; }
          const nx = parts[j2 + 1];
          if(nx && (nx.added || nx.removed) && q.value.length <= 16){
            R += q.value; A += q.value; segs.push({value: q.value, bridge: true}); j2++; continue;
          }
          break;
        }
        if(R) merged.push({removed: true, value: R});
        if(A) merged.push({added: true, value: A, segs});
        i2 = j2;
      }
      parts = merged;
    }
    // Bruit de rewrap : un mot déplacé de l'autre côté d'un retour à la ligne
    // apparaît comme supprimé+ajouté (dans un ordre ou l'autre, parfois séparés
    // par un blanc inchangé). Apparier ces paires pour ne rien marquer.
    const noisePair = (i: number) => {
      const pt = parts[i];
      for(let j = i + 1; j <= i + 2 && j < parts.length; j++){
        const cand = parts[j];
        if(j === i + 1 && !cand.removed && !cand.added){
          if(wsn(cand.value) !== "") return -1; // texte commun réel entre les deux : vraie modif
          continue;
        }
        if(!!cand.removed === !pt.removed && !!cand.added === !pt.added
           && wsn(cand.value) === wsn(pt.value)) return j;
        return -1;
      }
      return -1;
    };
    const skip = new Set();
    const srcMarks = []; // mêmes changements, en termes de SOURCE (vue Lecture)
    const pts = []; // {pos, ch} de chaque changement, dans l'ordre du document
    let at = 0;
    for(let i = 0; i < parts.length; i++){
      const pt = parts[i];
      if(skip.has(i)){ if(!pt.removed) at += pt.value.length; continue; }
      if(pt.removed){
        // bruit de rewrap : même contenu, seuls les blancs/retours diffèrent
        if(wsn(pt.value)){
          const j = noisePair(i);
          if(j >= 0){ skip.add(j); continue; }
        }
        if(!wsn(pt.value)) continue; // retour à la ligne déplacé : rien à montrer
        const w = document.createElement("span");
        w.className = "dDelW";
        const disp = pt.value.replace(/\s+/g, " ").trim();
        w.textContent = disp.length > 160 ? disp.slice(0, 157) + "⋯" : disp;
        if(disp.length > 160) w.title = disp;
        const pos = cm.posFromIndex(at);
        marks.push(cm.setBookmark(pos, {widget: w}));
        srcMarks.push({kind: "del", line: pos.line, at, text: disp});
        // un mot remplacé = suppression + ajout à la MÊME position : un seul stop
        if(!pts.length || pts[pts.length - 1].ch !== at) pts.push({pos, ch: at});
        continue;
      }
      if(pt.added && wsn(pt.value)){
        // sens inverse du bruit de rewrap : mot ajouté ici, retiré juste après
        const j = noisePair(i);
        if(j >= 0){ skip.add(j); at += pt.value.length; continue; }
        const from = cm.posFromIndex(at), to = cm.posFromIndex(at + pt.value.length);
        marks.push(cm.markText(from, to, {className: "dAddM"}));
        if(pt.segs && pt.segs.some((sg) => sg.bridge)){
          let o = 0;
          for(const sg of pt.segs){
            if(wsn(sg.value))
              srcMarks.push({kind: sg.bridge ? "bridge" : "add", line: cm.posFromIndex(at + o).line, at: at + o, text: sg.value});
            o += sg.value.length;
          }
        } else {
          srcMarks.push({kind: "add", line: from.line, at, text: pt.value});
        }
        if(!pts.length || pts[pts.length - 1].ch !== at) pts.push({pos: from, ch: at});
      }
      at += pt.value.length;
    }
    changePts = pts;
    publishMarks(srcMarks, after);
    // initialiser sur le changement le plus proche du curseur (on ouvre souvent
    // la comparaison en plein milieu du document — naviguer à partir d'où on est)
    changeAt = 0;
    if(pts.length){
      const cur = cm.getCursor(), curCh = cm.indexFromPos(cur);
      let best = Infinity;
      // distance en lignes d'abord (on est « sur » une ligne), caractères en second
      pts.forEach((p, k) => {
        const d = Math.abs(p.pos.line - cur.line) * 100000 + Math.abs(p.ch - curCh);
        if(d < best){ best = d; changeAt = k; }
      });
    }
    const changes = pts.length;
    const note = changes
      ? changes + " modification" + (changes > 1 ? "s" : "")
      : "aucun changement de texte" + (v.head ? "" : " (retours à la ligne seulement)");
    if(coarse) notify("diff détaillé indisponible — affichage par lignes");
    else if(warning) notify(warning);
    else notify("comparaison " + (extCmp ? extCmp.label : labelOf(baseVersion)) + " · " + note + " · Échap pour fermer");
    updateNav();
    if(changes && navigate) gotoChange(changeAt, true);
  }
  // ---- navigateur d'INTERVENTIONS ‹ k/N › (accolé au ±, actif en comparaison).
  // Une intervention = une écriture (sauvegarde utilisateur ou passage d'agent),
  // même si elle touche vingt mots. Par défaut : « tout » (cumulatif vs base).
  // ‹ remonte la timeline — l'éditeur affiche alors l'état APRÈS l'intervention
  // k (lecture seule, buffer réel mis de côté et restauré à la sortie), diffé
  // contre l'état d'avant. ⌥↓/⌥↑ naviguent entre les marques D'UNE vue. ----
  let navPill: HTMLSpanElement = null, navPrev: HTMLButtonElement = null, navNext: HTMLButtonElement = null, navCount: HTMLSpanElement = null;
  // Maquette A (2026-09-30) : qui a écrit, quand, et combien de mots — à côté
  // du compteur, seulement pendant la revue.
  let navMeta: HTMLSpanElement = null;
  let reviewWords: {added: number; removed: number} | null = null;
  let reviewBusy = false;
  interface Decided {id: string; previous: {base: string; text: string; accepted: boolean} | null}
  /** Une décision à reprendre : le texte d'avant, celui qu'elle a donné, l'ancien
   * texte. `step` : l'intervention qui portait le passage. `closed` : elle a
   * refermé la revue. */
  interface Undoable extends Decided {kind: string; text: string; result: string; base: string; at: number | null; step: string; others: Decided[]; closed: boolean}
  let reviewUndo: Undoable | null = null;
  /** Les derniers refus, pour ⌘Z : elle rend le texte, et son passage avec lui. */
  const refusals: Undoable[] = [], MAX_REFUSALS = 20;
  /** Décision d'avant, textes en main : le journal ne garde que ce qu'il cite. */
  function decidedBefore(id: string): Decided {
    const choice = journal.decision(id);
    return {id, previous: choice && {base: choice.base, text: choice.text, accepted: choice.accepted}};
  }
  // ---- Annulation transitoire (toast dans le volet éditeur) ----
  let undoHost: { appendChild: (arg0: HTMLButtonElement) => void; } = null;
  function undoToastHost(){
    const cm = getCm();
    let wrap = null;
    try{ wrap = typeof cm?.getWrapperElement === "function" ? cm.getWrapperElement() : null; }catch(e){ wrap = null; }
    if(!wrap) return null;
    return (typeof wrap.closest === "function" && wrap.closest("#left")) || wrap.parentElement || null;
  }
  /** Décide le bloc courant (celui de ‹ ⌥↑/⌥↓ ›) sans bouton dans le texte. */
  function decideCurrent(kind: string){
    const cm = getCm();
    if(!cm || !shown || tt || reviewBusy || !changePts.length || typeof cm.decidePassage !== "function") return;
    // Loin de tout passage, la touche amène d'abord le plus proche.
    if(!isChangeSeen(cm)){ gotoChange(nearestChange(cm), true); return; }
    // Le passage courant peut avoir été choisi au clic (revue ancrée) : l'éditeur
    // fait foi.
    const at = cm.currentPassage?.() ?? -1, decision = cm.decidePassage(kind, at < 0 ? changeAt : at);
    if(decision) void decideReview(decision);
  }
  let undoTimer: string|number|NodeJS.Timeout = null;
  const UNDO_GRACE_MS = 8000;
  /** Annulation offerte brièvement après une décision, comme un toast : elle
   * s'efface au bout de quelques secondes, à la navigation et à la fermeture. */
  function showUndo(){
    if(!undoButton) return;
    if(!undoButton.parentElement || !undoHost){
      undoHost = undoToastHost();
      if(undoHost && typeof undoHost.appendChild === "function"){ undoButton.className = "dv-undo-toast"; undoHost.appendChild(undoButton); }
    }
    undoButton.hidden = false;
    if(undoTimer) clearTimeout(undoTimer);
    undoTimer = setTimeout(() => { undoTimer = null; if(undoButton) undoButton.hidden = true; }, UNDO_GRACE_MS);
  }
  function hideUndo(){
    if(undoTimer){ clearTimeout(undoTimer); undoTimer = null; }
    if(undoButton) undoButton.hidden = true;
  }
  // L'éditeur lit tout en fins de ligne simples ; le disque, pas toujours.
  const lines = (text: string) => text.includes("\r") ? text.replace(/\r\n?/g, "\n") : text;
  /** Revue cumulée : ce que serait un texte sans ce que l'agent y a fait et qui
   * reste à décider. Ce que l'auteur tape va des deux côtés, il n'a jamais à le
   * décider. Se lit dans le journal depuis la dernière décision, pas de lettre en
   * lettre : le chemin suivi au clavier n'y change rien. */
  function withoutAgent(span: JournalStep[]): (live: string) => string {
    let since = {base: lines(span[0].before), text: lines(span[0].before)}, writes: {before: string; after: string}[] = [];
    for(const it of span){
      if(AGENT_SOURCES.has(it.source)) writes.push({before: lines(it.before), after: lines(it.after)});
      const choice = journal.decision(it.id);
      if(choice){ since = {base: lines(choice.base), text: lines(choice.text)}; writes = []; }
    }
    return live => {
      if(typeof opts.textWithoutAgent !== "function") return since.base;
      try{ return opts.textWithoutAgent({since, writes, live, passages: getCm()?.passagesBetween}); }
      catch(e){ console.error("revue : auteurs illisibles", e); return since.base; }
    };
  }
  /** Rien de visible ne sépare ces deux textes. */
  const settled = (base: string, text: string): boolean => equivalent(text, base) || getCm()?.hasPassages?.(base, text) === false;
  /** Décide un passage. Au-dessus de lui, rien ne change de place ; en dessous,
   * le texte remonte. Puis vient le passage suivant. */
  async function decideReview(decision){
    const {fromB = null, toB = null} = decision.range || {}, release = holdPassage(fromB, toB);
    try{ await applyDecision(decision, fromB); }finally{ release(); }
  }
  /** Où reprendre une fois le passage tranché : là où il était. Un paragraphe
   * rendu à sa place d'avant, plus haut, a poussé tout ce qui le suit. */
  function placeAfter({current, text, range, places}): number | null {
    if(!range) return null;
    return places?.some(({fromB}) => fromB < range.fromB) ? text.length - (current.length - range.toB) : range.fromB;
  }
  function holdPassage(from: number | null, to: number | null = from): () => void {
    const cm = getCm();
    return from != null && typeof cm?.holdPassage === "function" ? cm.holdPassage(from, Math.max(from, to - 1)) : () => {};
  }
  async function applyDecision(decision, at: number | null){
    if(reviewBusy || tt || !shown) return;
    const cm = getCm(), it = interList()[navMode];
    if(!it || navMode !== interList().length - 1 || cm.getValue() !== decision.current) {notify("Ce passage a changé — afficher la dernière intervention");return;}
    const span = pendingAgentSpan(interList());
    // Rien à taper pendant que le disque répond ; accepter ne l'attend pas.
    const locked = decision.kind === "reject";
    reviewBusy = true;
    if(locked){ cm.setOption("locked", true); updateNav(); }
    const before = decidedBefore(it.id);
    // Plus aucun bloc après cette décision : l'intervention est entièrement
    // décidée et quitte l'historique (comme « Tout accepter »).
    let completed = false;
    try{
      if(decision.kind === "reject" && (!restoreText || !await restoreText(decision.text))){notify("Refus non enregistré : le fichier a changé ou la sauvegarde a échoué");return;}
      if(cm.getValue() !== decision.current && cm.getValue() !== decision.text){notify("Le document a changé pendant la décision");return;}
      if(decision.kind === "reject") journal.setCurrent(decision.text, Date.now());
      const step = span?.filter(one => AGENT_SOURCES.has(one.source)).pop() ?? it;
      reviewUndo = {...before, text: decision.current, result: decision.text, base: decision.base, kind: decision.kind, at, step: step.id, others: [], closed: false};
      if(cm.getValue() !== decision.text) cm.setValue(decision.text);
      completed = reviewUndo.closed = settled(decision.base, liveText());
      if(decision.kind === "reject" && refusals.push(reviewUndo) > MAX_REFUSALS) refusals.shift();
      journal.decide(it.id, {base: decision.base, text: decision.text, accepted: completed});
      // Revue cumulée entièrement décidée : chaque passage d'agent qu'elle
      // couvrait est décidé avec elle (annulable avec la décision).
      if(completed && span){
        for(const other of span){
          if(other.id === it.id) continue;
          reviewUndo.others.push(decidedBefore(other.id));
          journal.accept(other);
        }
      }
      extCmp = {...extCmp, before: decision.base, follow: span && withoutAgent(span)};
      persist();
      if(!completed){
        render({from: placeAfter(decision)});
        notify(decision.kind === "accept" ? "Passage accepté" : "Passage refusé");
        showUndo();
      }
    }catch(e){notify("Décision non enregistrée : sauvegarde indisponible");}finally{
      reviewBusy = false;
      if(locked) cm.setOption("locked", false);
      updateNav();
    }
    if(!completed) return;
    // showStep/toggle refusent de tourner pendant reviewBusy : navigation après.
    const remaining = interList();
    // Revue cumulée : il ne reste que des sauvegardes de l'auteur, rien à décider.
    if(span && !pendingAgentSpan(remaining)){
      toggle(false);
      notify(decision.kind === "accept" ? "Toutes les modifications sont acceptées" : "Toutes les modifications sont décidées");
    } else if(remaining.length){
      // La précédente devient la dernière et se comparera au texte vivant, qui
      // contient déjà les changements que l'on vient d'accepter : les lui
      // transplanter dans sa base, sinon ils réapparaissent comme blocs à décider.
      const prev = remaining[remaining.length - 1];
      const seeded = transplantAcceptedInto(prev, it);
      if(seeded !== null){
        reviewUndo.others.push(decidedBefore(prev.id));
        journal.decide(prev.id, {base: seeded, text: liveText()});
        persist();
      }
      showStep(remaining.length - 1);
    } else {
      toggle(false);
      notify(decision.kind === "accept" ? "Toutes les modifications sont acceptées" : "Toutes les modifications sont décidées");
    }
    // La décision qui clôt l'intervention reste annulable 8 s (le toast survit
    // à cette navigation automatique, pas à une navigation de l'utilisateur).
    showUndo();
  }
  /** `done` vient d'être entièrement décidée ; `prev` devient la dernière.
   * Applique le delta accepté (done.before → texte vivant) sur la base de
   * `prev` — contexte d'une ligne, sans tolérance. Chevauchement ou échec :
   * null, la base reste telle quelle (les blocs réapparaissent, rien n'est perdu). */
  function transplantAcceptedInto(prev: JournalStep, done: JournalStep){
    const live = liveText();
    const target = journal.decision(prev.id)?.base ?? prev.before;
    let patched: string | false = false;
    try{
      const patch = Diff.structuredPatch(path, path, done.before, live, undefined, undefined, {context: 1});
      patched = Diff.applyPatch(target, patch, {fuzzFactor: 0});
    }catch(e){ patched = false; }
    if(typeof patched !== "string" || patched === target || equivalent(patched, live)) return null;
    return patched;
  }
  /** ⌘Z vient de rendre le texte d'avant un refus : le passage est de nouveau à
   * décider. Sans cela, il passait pour écrit par l'auteur. */
  function onUndone(){
    const undo = refusals[refusals.length - 1], cm = getCm();
    if(!undo || tt || reviewBusy || cm.getValue() !== undo.text) return;
    refusals.pop();
    if(undo.closed) for(const {id, previous} of [undo, ...undo.others]) journal.decide(id, previous);
    const pending = pendingAgentSpan(interList());
    const step = pending ? pending[pending.length - 1] : journal.steps.find(it => it.id === undo.step);
    if(!step) return;
    // Refuser n'avait pas touché à l'ancien texte : c'est celui d'à présent,
    // décisions prises depuis comprises. Tout accepté depuis : c'est le texte
    // que le refus avait laissé, et ce passage est seul à décider.
    const choice = journal.decision(step.id);
    const base = undo.closed ? undo.base : pending ? withoutAgent(pending)(undo.result) : choice && !choice.accepted ? choice.base : undo.result;
    journal.decide(step.id, {base, text: undo.text});
    persist();reviewUndo = null;hideUndo();
    if(shown || undo.closed || !pending) showStep(interList().length - 1, {from: undo.at});
    else{ updateTag(); updateNav(); }
  }
  const undoButton = individualReview && els.group ? document.createElement("button") : null;
  if(undoButton){
    undoButton.id = "diffUndo";undoButton.textContent = "Annuler";undoButton.hidden = true;
    undoButton.onclick = async () => {
      const undo = reviewUndo, cm = getCm();
      if(!undo || reviewBusy || tt || cm.getValue() !== undo.result){notify("Annulation indisponible : le document a changé");return;}
      const release = holdPassage(undo.at);
      let restored = false;
      reviewBusy = true; cm.setOption("locked", true);
      try{
        if(undo.kind === "reject" && !await restoreText(undo.text)) notify("Annulation non enregistrée : le fichier a changé");
        else {
          cm.setValue(undo.text);
          if(undo.kind === "reject"){ journal.setCurrent(undo.text, Date.now()); refusals.pop(); }
          // Passages d'agent décidés avec la revue cumulée, et base transplantée
          // dans l'intervention précédente à la clôture : rendus aussi.
          for(const {id, previous} of [undo, ...undo.others]) journal.decide(id, previous);
          persist();reviewUndo = null;hideUndo();
          restored = true;
        }
      }catch(e){notify("Annulation non enregistrée : sauvegarde indisponible");}finally{reviewBusy = false;cm.setOption("locked", false);}
      // Le passage rendu revient sous les yeux.
      try{ if(restored) showStep(interList().findIndex(it=>it.id === undo.id), {from: undo.at}); }finally{ release(); }
    };
    // Pas d'ajout à la barre : monté comme toast dans le volet éditeur (showUndo).
  }
  const acceptAllButton = individualReview && els.group ? document.createElement("button") : null;
  if(acceptAllButton){
    acceptAllButton.id="diffAcceptAll";
    acceptAllButton.title="Valider définitivement toutes les modifications appliquées";
    acceptAllButton.setAttribute("aria-label","Tout accepter");
    acceptAllButton.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m18 6-7 7-3-3m14 0-7 7-3-3M2 12l5 5 3-3"/></svg><span>Tout accepter</span>';
    acceptAllButton.onclick=()=>{
      if(reviewBusy)return;
      const list=interList().filter(it=>it.status!=="pending-conflict");
      if(!list.length)return;
      ttExit();
      for(const it of list)journal.accept(it);
      persist();reviewUndo=null;
      toggle(false);navMode=-1;extCmp=null;clearMarks();publishMarks([]);updateNav();
      hideUndo();
      notify(`${list.length} intervention${list.length>1?"s":""} acceptée${list.length>1?"s":""}`);
    };
    els.group.appendChild(acceptAllButton);
  }
  // ---- Barre de revue (diff unifié, maquette A, 2026-10-18) : flottante en
  // bas du volet éditeur pendant la revue vivante — qui a écrit, combien de
  // passages, ‹ i / n ›, Tout refuser, Tout accepter. Les deux décisions
  // globales passent par decideReview (même journal, même toast Annuler).
  const reviewBar = individualReview && els.group ? document.createElement("div") : null;
  let reviewBarWho: HTMLElement = null, reviewBarCount: HTMLSpanElement = null;
  let reviewBarPrev: HTMLButtonElement = null, reviewBarNext: HTMLButtonElement = null;
  let reviewBarReject: HTMLButtonElement = null, reviewBarAccept: HTMLButtonElement = null;
  /** Les passages rangés par section, au-dessus de la barre : au clic sur son nom. */
  let reviewList = null;
  if(reviewBar){
    reviewBar.className = "dv-review-bar";
    reviewBar.setAttribute("role", "toolbar");
    reviewBar.setAttribute("aria-label", "Revue des modifications");
    reviewBar.hidden = true;
    const icon = (d: string) => '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' + d + '"/></svg>';
    const btn = (cls: string, html: string, label: string, onClick: () => void) => {
      const b = document.createElement("button");
      b.type = "button"; b.className = cls; b.innerHTML = html; b.setAttribute("aria-label", label); b.title = label;
      b.onmousedown = e => e.preventDefault();
      b.onclick = e => { e.preventDefault(); onClick(); };
      return b;
    };
    reviewBarWho = document.createElement(opts.reviewList ? "button" : "span");
    reviewBarWho.className = "dv-rb-who";
    const nav = document.createElement("span");
    nav.className = "dv-rb-nav";
    // Passages = flèches haut/bas, comme #diffPrev/#diffNext (⌥↑ ⌥↓) ; les
    // chevrons gauche/droite restent aux interventions (EDIT-15).
    reviewBarPrev = btn("dv-rb-icon", icon("m5 12 7-7 7 7M12 19V5"), "Passage précédent", () => stepChange(-1));
    reviewBarCount = document.createElement("span");
    reviewBarCount.className = "dv-rb-count";
    reviewBarNext = btn("dv-rb-icon", icon("M12 5v14m7-7-7 7-7-7"), "Passage suivant", () => stepChange(1));
    nav.append(reviewBarPrev, reviewBarCount, reviewBarNext);
    const sep = document.createElement("span");
    sep.className = "dv-rb-sep";
    reviewBarReject = btn("dv-rb-act", "<span>Tout refuser</span>", "Tout refuser", () => decideAll("reject"));
    reviewBarAccept = btn("dv-rb-act fill", "<span>Tout accepter</span>", "Tout accepter", () => decideAll("accept"));
    reviewBar.append(reviewBarWho, nav, sep, reviewBarReject, reviewBarAccept);
    if(opts.reviewList){
      const button = reviewBarWho as HTMLButtonElement;
      button.type = "button";
      button.onmousedown = e => e.preventDefault();
      reviewList = opts.reviewList({
        button, bar: reviewBar,
        groups: () => getCm()?.reviewOutline?.() ?? [],
        current: () => changeAt,
        go: (rank: number) => gotoChange(rank, true),
        step: stepChange,
        accept: (ranks: number[]) => { const decision = !reviewBusy && getCm()?.acceptPassages?.(ranks); if(decision) void decideReview(decision); },
        focusText: (inside: boolean) => {
          const cm = getCm();
          if(inside && changePts[changeAt]) cm.setCursor(changePts[changeAt].pos);
          cm?.focus();
        },
        onResize: leaveRoom,
      });
    }
  }
  /** Du texte peut défiler au-dessus de la barre et de sa liste : rien ne reste caché dessous. */
  function leaveRoom(){ getCm()?.leaveRoom?.(!reviewBar || reviewBar.hidden ? 0 : 54 + (reviewList?.height() ?? 0)); }
  /** Tout accepter / tout refuser les passages affichés par la revue vivante.
   * Refuser défait tout ce que l'agent a fait, et garde ce que l'auteur a
   * écrit depuis (« Tout refuser » l'effaçait, 2026-12-23). */
  function decideAll(kind: "accept" | "reject"){
    const cm = getCm();
    if(!cm || !shown || tt || reviewBusy || !extCmp || !changePts.length) return;
    const current = cm.getValue();
    const text = kind === "accept" ? current : extCmp.follow?.(current) ?? extCmp.before;
    void decideReview({kind, current, text, base: text});
  }
  function updateReviewBar(it){
    if(!reviewBar) return;
    const visible = !!it && shown && !tt && changePts.length > 0;
    if(visible && !reviewBar.parentElement){
      const host = undoToastHost();
      if(host && typeof host.appendChild === "function") host.appendChild(reviewBar);
    }
    reviewBar.hidden = !visible;
    // « Tout accepter » de la barre du haut fait double emploi pendant la revue.
    if(acceptAllButton) acceptAllButton.hidden = visible;
    leaveRoom();
    if(!visible){ reviewList?.refresh(); return; }
    const n = changePts.length, at = Math.max(0, Math.min(n - 1, changeAt));
    const span = pendingAgentSpan(interList());
    const author = authorOf((span ? span[span.length - 1] : it).source);
    // Récrit pendant l'appui, un bouton perd son clic dans WebKit.
    const who = author + " · " + n + " passage" + (n > 1 ? "s" : "");
    if(reviewBarWho.textContent !== who) reviewBarWho.textContent = who;
    reviewBarCount.textContent = (at + 1) + " / " + n;
    reviewBarPrev.disabled = reviewBusy || nextChange(-1) < 0;
    reviewBarNext.disabled = reviewBusy || nextChange(1) < 0;
    reviewBarReject.disabled = reviewBusy;
    reviewBarAccept.disabled = reviewBusy;
    reviewList?.refresh();
  }
  let navMode = -1;   // -1 = tout (cumulatif) ; sinon index dans interList()
  let tt = null;      // voyage dans le temps : {realText} — buffer réel à restaurer
  let flashLine = null, flashTimer: string|number|NodeJS.Timeout = null;
  function liveText(){ return tt ? tt.realText : getCm().getValue(); }
  // Le compteur vient uniquement du journal explicite. `before` et `after`
  // appartiennent à la même entrée; le buffer vivant ne complète jamais une paire.
  function interList(): JournalStep[] {
    if(!getCm()) return [];
    return journal.steps.filter(it => individualReview ? !journal.decision(it.id)?.accepted
      : (!baseTs || it.ts == null || it.ts >= baseTs));
  }
  function interventionLabel(it: { status: string; source: string; }){
    if(!it) return "";
    const status = it.status === "pending-conflict"
      ? "pending-conflict (non appliqué)"
      : "applied (appliqué)";
    return it.source + " · " + status;
  }
  // ---- ampleur d'une intervention (hauteur des traits du ruban) -----------
  // PAS un `Diff.diffLines` : 137 interventions × un document entier coûtent
  // des secondes au premier dessin. Le journal rend les seules lignes qui
  // séparent les deux textes ; on en rogne le début et la fin communs — exact
  // pour une édition contiguë (le cas courant), majorant sinon.
  // Mémoïsé par id : une intervention est immuable une fois journalisée.
  const CHURN = new Map<string, {added: number; removed: number}>();
  function churnOf(it: JournalStep){
    const hit = CHURN.get(it.id);
    if(hit) return hit;
    const [a, b] = journal.gap(it).map(text => text.split("\n"));
    const max = Math.min(a.length, b.length);
    let head = 0;
    while(head < max && a[head] === b[head]) head++;
    let tail = 0;
    while(tail < max - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
    const out = {added: b.length - head - tail, removed: a.length - head - tail};
    // Retouche à l'intérieur d'une ligne : les deux comptes tombent à 0 alors
    // que quelque chose a bien changé. Un trait minimal vaut mieux qu'un trou.
    if(!out.added && !out.removed) out.added = 1;
    CHURN.set(it.id, out);
    return out;
  }
  function ttExit(){
    if(!tt) return;
    const cm = getCm();
    const real = tt.realText;
    tt = null;
    cm.setValue(real);
  }
  // Base du diff cumulatif (« tout ») : HEAD si disponible, sinon le `before`
  // immuable de la première intervention du fichier non suivi.
  function showAll(){
    if(individualReview){ showStep(interList().length - 1); return; }
    ttExit();
    navMode = -1;
    extCmp = null;
    settleRebase();
    updateTag();
    render();
  }
  // Écritures d'agent : rechargement externe ou fusion trois-voies appliquée
  // (les sauvegardes de l'auteur ne sont pas des modifications à décider).
  const AGENT_SOURCES = new Set(["external-reload", "external-merge"]);
  /** Interventions encore à décider depuis la première écriture d'agent non
   * décidée (les retouches de l'auteur intercalées en font partie), ou null
   * s'il n'y en a pas — la revue retombe alors sur la dernière intervention seule. */
  function pendingAgentSpan(list: JournalStep[]){
    const first = list.findIndex(it => AGENT_SOURCES.has(it.source) && it.status !== "pending-conflict");
    return first < 0 ? null : list.slice(first).filter(it => it.status !== "pending-conflict");
  }
  function showStep(j: number, view: {navigate?: boolean; from?: number | null} = {}, opening = false){
    if(reviewBusy) return;
    hideUndo();
    cancelGutter();
    const list = interList();
    if(!list.length) return;
    j = Math.max(0, Math.min(list.length - 1, j));
    const it = list[j];
    let from: string, to: string, live: boolean, follow: ((live: string) => string) | null = null;
    // Dernière intervention : elle se compare TOUJOURS au texte vivant, jamais
    // à un état historique. Rien n'est remplacé dans le buffer (`live`), donc
    // aucun risque pour ses modifications non sauvegardées. Refuser d'ouvrir
    // (« Sauvegarde tes retouches ») laissait la comparaison muette dès la
    // première lettre tapée après l'intervention (Thierry 2026-09-10,
    // methods_en.tex 29/29).
    if(individualReview && j === list.length - 1){
      // Diff unifié (Thierry 2026-10-18) : les modifications de TOUS les
      // passages d'agent pas encore décidés se voient et se décident ici,
      // ensemble — plus d'intervention antérieure en lecture seule.
      const span = pendingAgentSpan(list);
      to = liveText(); live = true;
      follow = span && withoutAgent(span);
      from = follow ? follow(to) : journal.decision(it.id)?.base ?? it.before;
      // L'auteur a déjà remis l'ancien texte lui-même, ou seuls des blancs ont
      // bougé : une revue ouverte sur rien ne dirait rien.
      if(span && settled(from, to)){
        for(const one of span) journal.accept(one);
        persist();
        toggle(false);
        notify("Plus rien à décider");
        return;
      }
    } else {
      from = it.before; to = it.after; live = liveText() === to;
    }
    navMode = j;
    const cm = getCm();
    if(live) ttExit();
    else {
      if(!tt) tt = {realText: cm.getValue()};
      cm.setValue(to);   // état APRÈS l'intervention j (origin setValue : pas de dirty)
    }
    if(individualReview){ shown = true; els.tag.classList.add("on"); els.tag.setAttribute("aria-pressed", "true"); cm.setOption("readOnly", !!tt); }
    extCmp = {before: from, follow,
      label: "intervention " + (j + 1) + "/" + list.length + " · " + interventionLabel(it)};
    // Sur un gros document, la première mesure de la revue peut prendre
    // plusieurs images. Laisser peindre le bouton et traiter Échap d'abord.
    // Les décisions et le passage d'une version à l'autre restent immédiats.
    if(opening && live && cm.hasNativeMergeDiff && from.length + to.length > LOCAL_WORD_LIMIT){
      cancelRender();
      const ticket = renderRequestId, requested = extCmp;
      const current = () => ticket === renderRequestId && shown && curVersion() === requested && getCm() === cm;
      const open = () => { if(current()) render(view, true); }; // relit le texte, y compris les dernières frappes
      renderFrame = requestAnimationFrame(() => {
        renderFrame = null;
        if(!current()) return;
        renderTimer = setTimeout(() => {
          if(!current()) return;
          if(typeof cm.deferWhileSelecting === "function") cm.deferWhileSelecting(open);
          else open();
        }, RENDER_DELAY);
      });
      return;
    }
    render(view);
  }
  function flashAt(pos){
    const cm = getCm();
    if(!cm || !pos) return;
    if(flashLine != null){ try{ cm.removeLineClass(flashLine, "wrap", "dv-flash"); }catch(e){} }
    flashLine = pos.line;
    cm.addLineClass(flashLine, "wrap", "dv-flash");
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => {
      if(flashLine != null){ try{ cm.removeLineClass(flashLine, "wrap", "dv-flash"); }catch(e){} flashLine = null; }
    }, 700);
  }
  /** Les passages tels qu'ils sont à présent : ce qu'on tape les déplace. */
  function refreshChanges(cm){
    if(typeof cm?.reviewPassages === "function") changePts = cm.reviewPassages();
  }
  /** L'éditeur a changé de passage courant : défilement, clic, frappe. */
  function onCurrent(at: number){
    const cm = getCm();
    if(!cm || !shown) return;
    refreshChanges(cm);
    changeAt = Math.max(0, at);
    updateNav();
  }
  /** Passage suivant (1) ou précédent (-1) à partir de ce qu'on a sous les
   * yeux ; -1 quand il n'y en a plus de ce côté. */
  function nextChange(step: -1 | 1): number {
    const cm = getCm(), reader = readerLines();
    if(!reader && typeof cm?.stepPassage === "function") return cm.stepPassage(changeAt, step);
    let to = changeAt + step;
    // En Lecture, rien ne désigne le passage courant : hors de vue, on part de
    // ce qu'on voit, passage à l'écran compris.
    if(reader && !isChangeSeen(cm)) to = step > 0
      ? changePts.filter(p => p.pos.line < reader.from).length
      : changePts.filter(p => p.pos.line <= reader.to).length - 1;
    return to >= 0 && to < changePts.length ? to : -1;
  }
  function stepChange(step: -1 | 1){
    const to = nextChange(step);
    gotoChange(to < 0 ? changeAt : to, true);
  }
  /** `part` : ne rien déplacer si une partie du passage se voit déjà. */
  function gotoChange(k: number, flash: boolean, part = false){
    const cm = getCm();
    refreshChanges(cm);
    if(!cm || !changePts.length) return;
    changeAt = Math.max(0, Math.min(changePts.length - 1, k));
    const target = changePts[changeAt];
    // ⌥↩ et ⌥⌫ décident le passage montré, en Lecture aussi.
    cm.focusPassage?.(changeAt);
    // L'hôte peut router la navigation vers une autre vue (Lecture) : s'il
    // prend le changement en charge (true), l'éditeur masqué ne défile pas.
    if(typeof onNavigate === "function" && onNavigate(target.pos.line, changeAt, changePts.length)){
      updateNav();
      return;
    }
    // Sous le passage, la place de la barre flottante de revue et de sa liste.
    if(typeof cm.revealPassage === "function") cm.revealPassage(changeAt, {above: 48, below: (individualReview ? 72 : 48) + (reviewList?.height() ?? 0), part});
    else cm.scrollIntoView(target.pos, 120);
    if(flash) flashAt(target.pos);
    if(!part) onShow?.(changeAt);
    updateNav();
  }
  function ensureNavUi(){
    if(navPill || !els.group || !els.tag) return;
    navPill = document.createElement("span");
    navPill.id = "dvNav";
    const chev = (d: number) => {
      const button = document.createElement("button");
      button.className = "dvNavA";
      button.dataset.d = String(d);
      button.tabIndex = 0;
      button.setAttribute("aria-label", d < 0 ? "Intervention précédente" : "Intervention suivante");
      button.title = d < 0 ? "Intervention précédente" : "Intervention suivante";
      button.innerHTML = d < 0 ? '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-chevron-left" aria-hidden="true" focusable="false"><path d="m15 18-6-6 6-6"></path></svg>' : '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-chevron-right" aria-hidden="true" focusable="false"><path d="m9 18 6-6-6-6"></path></svg>';
      return button;
    };
    navPrev = chev(-1);
    navNext = chev(1);
    els.tag.classList.add("dvNavC");
    navCount = els.tag.querySelector(".dv-count");
    if(!navCount){
      navCount = document.createElement("span");
      navCount.className = "dv-count";
      els.tag.appendChild(navCount);
    }
    if(individualReview){
      // Keep the toggle separate from the intervention position and navigation.
      navCount.setAttribute("aria-live", "polite");
      navPill.appendChild(els.tag);
      navPill.appendChild(navPrev);
      navPill.appendChild(navCount);
      navPill.appendChild(navNext);
      navMeta = document.createElement("span");
      navMeta.className = "dvMeta";
      navMeta.hidden = true;
      navPill.appendChild(navMeta);
    } else {
      navPill.appendChild(navPrev);
      ensureRibbon();
      if(navRibHost) navPill.appendChild(navRibHost);
      navPill.appendChild(els.tag);
      navPill.appendChild(navNext);
    }
    els.group.insertBefore(navPill, els.restore || null);
    // ‹ › : timeline des interventions. Depuis « tout », ‹ entre sur la plus
    // récente ; › depuis la plus récente revient à « tout ».
    navPrev.onclick = () => { navMode < 0 ? showStep(interList().length - 1) : showStep(navMode - 1); };
    navNext.onclick = () => {
      if(navMode < 0) return;
      const last = interList().length - 1;
      navMode >= last ? showAll() : showStep(navMode + 1);
    };
  }
  // ---- ruban de révisions -------------------------------------------------
  // Une intervention = une colonne. Au-dessus de la médiane ce qui entre, en
  // dessous ce qui sort : le vocabulaire du diff, à l'échelle du pixel. Rendu
  // au canvas et non en DOM — 137 nœuds dans une barre d'outils, non.
  let navRibHost: HTMLSpanElement = null, navRib: HTMLCanvasElement = null, navPeek: HTMLSpanElement = null, ribHover = null;
  const RIB_W = 132, RIB_H = 14, RIB_MIN = 3, RIB_MAX_COLS = 260;
  function canvasOk(cv){ return cv && typeof cv.getContext === "function"; }
  function ensureRibbon(){
    if(navRibHost || !document.createElement) return;
    navRibHost = document.createElement("span");
    navRibHost.className = "dvRibHost";
    navPeek = document.createElement("span");
    navPeek.className = "dvPeek";
    navRib = document.createElement("canvas");
    navRib.className = "dvRib";
    navRib.tabIndex = 0;
    navRib.setAttribute("role", "slider");
    navRib.setAttribute("aria-label", "Position dans les interventions");
    navRib.setAttribute("aria-valuemin", "1");
    navRibHost.appendChild(navPeek);
    navRibHost.appendChild(navRib);
    if(!navRib.addEventListener) return;      // harnais de test sans DOM réel
    const hit = (event: PointerEvent) => {
      const list = interList();
      if(!list.length || !navRib.getBoundingClientRect) return -1;
      const rect = navRib.getBoundingClientRect();
      if(!rect.width) return -1;
      const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
      return Math.min(list.length - 1, Math.floor(ratio * list.length));
    };
    const peek = (j: number) => {
      const list = interList();
      const it = list[j];
      if(!it || !navPeek){ if(navPeek) navPeek.className = "dvPeek"; return; }
      const {added, removed} = churnOf(it);
      navPeek.innerHTML = '<span class="dvPeekTop">' + (j + 1) + " / " + list.length + "</span>"
        + '<span class="dvPeekNum"><b class="a">+' + added + '</b><b class="r">−' + removed + "</b></span>"
        + '<span class="dvPeekSrc">' + escapeHtml(interventionLabel(it)) + "</span>";
      navPeek.className = "dvPeek on" + (it.status === "pending-conflict" ? " bad" : "");
    };
    navRib.addEventListener("pointermove", (event) => {
      const j = hit(event);
      if(j < 0) return;
      ribHover = j;
      peek(j);
      if(navRib.hasPointerCapture && navRib.hasPointerCapture(event.pointerId)) showStep(j);
    });
    navRib.addEventListener("pointerleave", () => {
      ribHover = null;
      if(navPeek) navPeek.className = "dvPeek";
      drawRibbon();
    });
    navRib.addEventListener("pointerdown", (event) => {
      const j = hit(event);
      if(j < 0) return;
      // Positionner d'abord : la capture peut échouer et ne doit jamais avaler
      // le clic.
      showStep(j);
      peek(j);
      try { navRib.setPointerCapture(event.pointerId); } catch(e){ /* glissé non suivi */ }
    });
    navRib.addEventListener("pointerup", (event) => {
      try { navRib.releasePointerCapture(event.pointerId); } catch(e){}
    });
    navRib.addEventListener("keydown", (event) => {
      const list = interList();
      if(!list.length) return;
      if(event.key === "ArrowLeft"){ event.preventDefault(); navPrev.onclick(undefined); }
      else if(event.key === "ArrowRight"){ event.preventDefault(); navNext.onclick(undefined); }
      else if(event.key === "Home"){ event.preventDefault(); showStep(0); }
      else if(event.key === "End"){ event.preventDefault(); showStep(list.length - 1); }
    });
    navRib.addEventListener("blur", () => {
      if(navPeek) navPeek.className = "dvPeek";
    });
  }
  function escapeHtml(s: string){
    return String(s).replace(/[&<>"]/g, (c) => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;"}[c]));
  }
  function drawRibbon(){
    if(!canvasOk(navRib)) return;
    const list = interList();
    const n = list.length;
    const wide = n >= RIB_MIN;
    // Sous trois interventions, le ruban ne dit rien qu'un compteur ne dise
    // mieux : il s'efface au lieu d'afficher deux traits perdus.
    navRibHost.style.display = wide ? "" : "none";
    if(!wide) return;
    // Largeur proportionnelle au nombre d'interventions : trois traits n'ont
    // aucune raison d'occuper la place de cent trente-sept. Le ruban grandit
    // avec l'historique et plafonne à RIB_W.
    if((navRib as HTMLElement).style) (navRib as HTMLElement).style.width = Math.min(RIB_W, Math.max(28, Math.round(n * 2.2))) + "px";
    const w = navRib.clientWidth || RIB_W, h = navRib.clientHeight || RIB_H;
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    if((navRib as HTMLCanvasElement).width !== Math.round(w * dpr)){
      (navRib as HTMLCanvasElement).width = Math.round(w * dpr);
      (navRib as HTMLCanvasElement).height = Math.round(h * dpr);
    }
    const g = (navRib as HTMLCanvasElement).getContext("2d");
    if(!g) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    const style = window.getComputedStyle ? window.getComputedStyle(navRib) : null;
    const pick = (name: string, fallback: string) => {
      const value = style && style.getPropertyValue ? style.getPropertyValue(name).trim() : "";
      return value || fallback;
    };
    const cAdd = pick("--dv-add", "#34c98e"), cDel = pick("--dv-del", "#e06c75");
    const cCur = pick("--accent", "#e8823a"), cLine = pick("--muted", "#8b93a1");
    const active = shown && !!curVersion();

    // Au-delà de RIB_MAX_COLS, un trait ferait moins d'un demi-pixel : on
    // agrège par colonne et la hauteur devient le maximum du paquet — la
    // silhouette reste vraie, la navigation fine passe par les chevrons.
    const cols = Math.min(n, RIB_MAX_COLS);
    const per = n / cols;
    const buckets = [];
    for(let c = 0; c < cols; c++){
      const from = Math.floor(c * per), to = Math.max(from + 1, Math.floor((c + 1) * per));
      let added = 0, removed = 0, bad = false, has = false;
      for(let k = from; k < to && k < n; k++){
        const churn = churnOf(list[k]);
        added = Math.max(added, churn.added);
        removed = Math.max(removed, churn.removed);
        if(list[k].status === "pending-conflict") bad = true;
        has = true;
      }
      if(has) buckets.push({c, added, removed, bad, from, to});
    }
    let peak = 1;
    for(const b of buckets) peak = Math.max(peak, b.added, b.removed);

    const mid = Math.round(h / 2) + .5;
    const step = w / cols;
    // Gouttière proportionnelle : à 1 px de large et 0 px d'écart, soixante
    // colonnes se soudent en un bandeau plein et le ruban ne dit plus rien.
    const gap = Math.min(1.2, Math.max(.4, step * .28));
    const bw = Math.max(.7, Math.min(3, step - gap));
    // Canal libre de part et d'autre de la médiane : sans lui, un ajout et un
    // retrait d'une ligne se collent en un seul pâté et le bipolaire se perd.
    const GUT = .75;
    const half = h / 2 - 1.5 - GUT;
    // Racine carrée : sans elle, une réécriture de 60 lignes écrase toutes les
    // retouches d'une ligne à un trait invisible.
    const scale = (v: number) => v > 0 ? Math.max(1, Math.sqrt(v / peak) * half) : 0;
    for(const b of buckets){
      const x = b.c * step;
      const cur = navMode >= 0 && navMode >= b.from && navMode < b.to;
      if(b.bad){
        g.globalAlpha = active ? .95 : .5;
        g.fillStyle = cDel;
        g.fillRect(x, 1, bw, h - 2);          // conflit : pleine hauteur
        continue;
      }
      g.globalAlpha = cur ? 1 : active ? .62 : .34;
      g.fillStyle = cur ? cCur : cAdd;
      const up = scale(b.added);
      if(up) g.fillRect(x, mid - GUT - up, bw, up);
      g.fillStyle = cur ? cCur : cDel;
      const dn = scale(b.removed);
      if(dn) g.fillRect(x, mid + GUT, bw, dn);
    }
    // Médiane par-dessus les barres : elle traverse le canal libre et donne au
    // ruban sa ligne de flottaison, au lieu de disparaître sous les colonnes.
    g.globalAlpha = active ? .34 : .22;
    g.fillStyle = cLine;
    g.fillRect(0, mid - .5, w, 1);
    // Aiguille : seulement en parcours. Au repos, aucun faux « ici ».
    if(navMode >= 0 && active){
      const col = Math.min(cols - 1, Math.floor(navMode / per));
      const x = Math.round(col * step) + .5;
      g.globalAlpha = .22; g.fillStyle = cCur;
      g.fillRect(x - 2.5, 0, 5, h);
      g.globalAlpha = 1;
      g.fillRect(x - .5, 0, Math.max(1.4, bw), h);
    }
    g.globalAlpha = 1;
  }
  function updateRibbon(list, active: boolean){
    if(!navRib) return;
    const n = list.length;
    if(navRib.setAttribute){
      navRib.setAttribute("aria-valuemax", String(Math.max(1, n)));
      navRib.setAttribute("aria-valuenow", String(navMode < 0 ? n : navMode + 1));
      navRib.setAttribute("aria-disabled", active ? "false" : "true");
      const it = navMode >= 0 ? list[navMode] : null;
      if(it){
        const churn = churnOf(it);
        navRib.setAttribute("aria-valuetext", "Intervention " + (navMode + 1) + " sur " + n
          + ", " + interventionLabel(it) + ", +" + churn.added + " −" + churn.removed);
      } else {
        navRib.setAttribute("aria-valuetext", n + " intervention" + (n > 1 ? "s" : "") + " depuis la base");
      }
    }
    if(navRib.classList) navRib.classList.toggle("off", !active);
    drawRibbon();
  }
  function authorOf(source: string){
    if(source === "user-save") return "Sauvegarde";
    if(source === "restore") return "Restauration";
    return "Agent"; // écriture externe : un agent (ou un autre outil) a écrit le fichier
  }
  function ageOf(ts: number){
    if(!Number.isFinite(ts) || ts <= 0) return "";
    const s = Math.max(0, (Date.now() - ts) / 1000);
    if(s < 60) return "à l’instant";
    if(s < 3600) return "il y a " + Math.round(s / 60) + " min";
    if(s < 86400) return "il y a " + Math.round(s / 3600) + " h";
    return new Date(ts).toLocaleDateString();
  }
  /** Mots ajoutés/retirés d'un diff de mots, sans le bruit de rewrap (un même
   * texte retiré puis remis ailleurs dans la ligne ne compte pas). */
  function wordStats(parts){
    const words = (v: string) => (v.match(/[\p{L}\p{N}\\][\p{L}\p{N}_'’\\{}.-]*/gu) || []).length;
    const wsn = (v: string) => v.replace(/\s+/g, " ").trim();
    let added = 0, removed = 0;
    for(let i = 0; i < parts.length; i++){
      const pt = parts[i], nx = parts[i + 1];
      if(nx && (pt.added || pt.removed) && (nx.added || nx.removed) && !!pt.added !== !!nx.added
         && wsn(pt.value) === wsn(nx.value)){ i++; continue; }
      if(pt.added) added += words(pt.value);
      else if(pt.removed) removed += words(pt.value);
    }
    return {added, removed};
  }
  function updateMeta(it){
    if(!navMeta) return;
    if(!it){ navMeta.hidden = true; navMeta.textContent = ""; return; }
    navMeta.textContent = "";
    const who = document.createElement("span");
    who.className = "dvMetaWho";
    const age = ageOf(Number(it.ts));
    who.textContent = authorOf(it.source) + (age ? " · " + age : "");
    navMeta.appendChild(who);
    if(reviewWords && (reviewWords.added || reviewWords.removed)){
      const add = document.createElement("span");
      add.className = "dvMetaAdd";
      add.textContent = "+" + reviewWords.added;
      const del = document.createElement("span");
      del.className = "dvMetaDel";
      del.textContent = "−" + reviewWords.removed;
      navMeta.append(add, del);
      navMeta.title = reviewWords.added + " mot" + (reviewWords.added > 1 ? "s" : "") + " ajouté"
        + (reviewWords.added > 1 ? "s" : "") + ", " + reviewWords.removed + " retiré" + (reviewWords.removed > 1 ? "s" : "");
    } else navMeta.title = "";
    navMeta.hidden = false;
  }
  function updateNav(){
    ensureNavUi();
    if(individualReview){
      const n = interList().length;
      if(acceptAllButton)acceptAllButton.disabled=reviewBusy || !interList().some(it=>it.status!=="pending-conflict");
      if(navMode < 0 && n) navMode = n - 1;
      if(navMode >= n) navMode = n - 1;
      navCount.textContent = n ? (navMode + 1) + "/" + n : "0";
      navCount.title = n ? "Intervention " + (navMode + 1) + " sur " + n : "Aucune intervention";
      navPrev.disabled = !n || navMode <= 0 || reviewBusy;
      navNext.disabled = !n || navMode >= n - 1 || reviewBusy;
      els.tag.disabled = !n || reviewBusy;
      els.tag.setAttribute("aria-pressed", String(shown));
      if(els.prev) els.prev.disabled = !shown || changeAt <= 0;
      if(els.next) els.next.disabled = !shown || changeAt >= changePts.length - 1;
      updateMeta(shown && n ? interList()[navMode] : null);
      updateReviewBar(shown && n && navMode === n - 1 ? interList()[navMode] : null);
      return;
    }
    if(!navPill) return;
    const list = interList();
    const n = list.length;
    const on = shown && !!curVersion();
    navPill.style.display = "inline-flex";
    navCount.dataset.compact = navMode < 0 ? String(n) : (navMode + 1) + "/" + n;
    updateRibbon(list, on);
    if(!on){
      navCount.textContent = "tout · " + n;
      navCount.title = n ? n + " intervention" + (n > 1 ? "s" : "") + " disponible" : "Aucune intervention";
      navPrev.disabled = true;
      navNext.disabled = true;
      return;
    }
    if(navMode < 0){
      navCount.textContent = "tout · " + n;
      navCount.title = n + " intervention" + (n > 1 ? "s" : "") + " depuis la base — ‹ pour les revoir une à une · cliquer : recentrer";
      navPrev.disabled = n === 0;
      navNext.disabled = true;
    } else {
      navCount.textContent = (navMode + 1) + " / " + n;
      navCount.title = "Intervention " + (navMode + 1) + " sur " + n + " · "
        + interventionLabel(list[navMode]) + " — cliquer : revenir à « tout »";
      navPrev.disabled = navMode <= 0;
      navNext.disabled = false; // › depuis la dernière = retour à « tout »
    }
  }
  function toggle(show?: boolean, scrollLine?){
    if(reviewBusy) return;
    const next = (show === undefined || show === null) ? !shown : show;
    // aucune version : ne jamais verrouiller l'éditeur sans rien afficher
    if(next && !curVersion()) return;
    const cm = getCm();
    if(!cm) return;
    if(next && individualReview){
      showStep(navMode < 0 ? interList().length - 1 : navMode, {}, !shown);
      return;
    }
    shown = next;
    els.tag.classList.toggle("on", shown);
    if(els.restore){ els.restore.style.display = shown ? "" : "none"; els.restore.disabled = !shown; }
    if(shown){
      navMode = -1;
      render();
      cm.setOption("readOnly", true);
      if(scrollLine != null) cm.scrollIntoView({line: scrollLine, ch: 0}, 120);
    }
    else {
      const close = () => {
        cancelRender();
        hideUndo();
        ttExit(); // vue historique : TOUJOURS restaurer le buffer réel en sortant
        navMode = -1;
        extCmp = null; clearMarks(); publishMarks([]);
        settleRebase();
        if(typeof cm.hideMergeDiff === "function") cm.hideMergeDiff();
        cm.setOption("readOnly", false); cm.refresh(); notify("");
        changePts = [];
        updateNav();
        if(flashLine != null){ try{ cm.removeLineClass(flashLine, "wrap", "dv-flash"); }catch(e){} flashLine = null; }
      };
      // Le texte se referme (ancien texte retiré, zones dépliées) : la ligne
      // qu'on lisait garde sa place.
      if(typeof cm.holdPlace === "function"){ cm.holdPlace(close); return; }
      const viewportAnchor = typeof cm.getViewportAnchor === "function" ? cm.getViewportAnchor() : cm.getCursor();
      close();
      const restoreViewport = () => { if(!shown) cm.scrollIntoView(viewportAnchor, 120); };
      if(typeof requestAnimationFrame === "function")
        requestAnimationFrame(() => requestAnimationFrame(restoreViewport));
      else setTimeout(restoreViewport, 0);
    }
  }
  /** Pose le jalon comme base d'affichage : cumul, ruban et compteur repartent
   * de là. Le texte de départ du journal n'est PAS touché. */
  function applyMilestone(stone: {text: string; ts: number | null}){
    baseVersion = {before: stone.text, ts: stone.ts, head: false, sha: "", stone: true};
    baseTs = Number(stone.ts) || 0;
    baseGitLocked = false;
  }
  /** « Repartir d'ici » : l'état courant devient la base de comparaison. */
  function setMilestone(){
    const stone = {text: liveText(), ts: Date.now()};
    journal.setMilestone(stone.text, stone.ts);
    persist();
    applyMilestone(stone);
    updateNav();
    if(shown) render();
  }

  function normalizeMeta(meta: { source: string; status: string; }){
    const source = meta && SOURCES.has(meta.source) ? meta.source : "user-save";
    const status = meta && STATUSES.has(meta.status) ? meta.status : "applied";
    return {source, status};
  }
  function record(before: string, after: string, meta){
    if(typeof before !== "string" || typeof after !== "string" || equivalent(before, after)) return null;
    const ts = Date.now();
    if(!baseVersion) baseVersion = {before, ts, head: false, sha: ""};
    journal.anchorAt(before, {ts});
    return journal.record({id: newId(ts), before, after, ts, ...normalizeMeta(meta)});
  }
  function push(before, after, meta: { source: string; }){
    // Une écriture arrive pendant une vue historique : revenir au présent.
    // Quand elle vient du disque, l'hôte a déjà mis le nouveau texte dans
    // l'éditeur ; une sauvegarde, elle, n'y a rien changé.
    if(tt){
      if(AGENT_SOURCES.has(meta?.source)) tt = null; else ttExit();
      navMode = -1; extCmp = null;
    }
    // La valeur par défaut maintient les anciens appelants pendant la transition;
    // Task 3 rendra chaque source externe explicite dans les deux éditeurs.
    if(!record(before, after, meta)) return;
    runtimePushes++;
    // Une fusion laisse le buffer modifié : le fichier, lui, porte la version
    // de l'agent.
    journal.setCurrent(meta?.source === "external-merge" ? savedText() ?? after : after, Date.now());
    // Cible par défaut du ± : la BASE (HEAD ou 1ʳᵉ snapshot de session) — un
    // diff CUMULATIF, comme la gouttière. Sauter sur la version fraîchement
    // créée (« depuis la dernière sauvegarde ») donnait un diff minuscule ou
    // vide à chaque ⌘S. Si la comparaison est OUVERTE, ne jamais déplacer la
    // sélection sous les yeux de l'utilisateur (mais render() rafraîchit les
    // marques contre le buffer courant → le cumul grossit quand même).
    arm();
    persist();
    // Les sauvegardes utilisateur arment Diff sans l'ouvrir : l'activer à
    // chaque sauvegarde bloquerait la frappe en silence. Une écriture externe
    // (passage d'agent) ouvre la revue, mais SANS navigation : le rechargement
    // peut tomber pendant une sélection ou un glisser, et le premier bloc ne
    // doit ni recentrer la fenêtre ni déplacer la sélection sous les yeux de
    // l'utilisateur.
    if(individualReview){
      navMode = interList().length - 1;
      const openReview = () => {
        if(shown || meta?.source === "external-reload" || meta?.source === "external-merge")
          showStep(navMode, {navigate: false});
      };
      // Pendant un glisser, reconstruire la vue Diff casse l'ancre native du
      // geste (la sélection part alors vers une extrémité du document) : la
      // revue s'ouvre au relâchement, comme le buffer fusionné.
      const cm = getCm();
      if(cm && typeof cm.deferWhileSelecting === "function") cm.deferWhileSelecting(openReview);
      else openReview();
      updateNav();
    } else if(shown) render();
    // l'agent a pu committer entre-temps : HEAD et la gouttière se rafraîchissent
    fetchHead().then(refreshGutter);
  }

  // ---- fanion « Repartir d'ici » + pastille « suivre dans git » -------------
  // Deux icônes, aucun texte dans la barre (comme le reste de l'instrument) :
  // l'infobulle porte le sens. Le fanion existe TOUJOURS ; la pastille git
  // n'apparaît que pour un fichier non suivi d'un dépôt existant.
  let gitRepo = false, gitTracked = false;
  let stoneBtn: HTMLButtonElement = null, trackBtn: HTMLButtonElement = null;
  function ensureStoneUi(){
    if(stoneBtn || !els.group) return;
    stoneBtn = document.createElement("button");
    stoneBtn.id = "dvStone";
    stoneBtn.className = "dvNavA";
    stoneBtn.type = "button";
    stoneBtn.title = "Repartir d'ici — poser une nouvelle base de comparaison";
    stoneBtn.setAttribute("aria-label", "Repartir d'ici");
    stoneBtn.innerHTML = '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.4 2.2v11.6"/><path d="M3.4 3.2h8.2l-1.8 2.4 1.8 2.4H3.4"/></svg>';
    stoneBtn.onclick = () => {
      setMilestone();
      stoneBtn.classList.add("on");
      setTimeout(() => stoneBtn && stoneBtn.classList.remove("on"), 1600);
      notify("base posée — l'historique reste accessible");
    };
    els.group.appendChild(stoneBtn);

    trackBtn = document.createElement("button");
    trackBtn.id = "dvTrack";
    trackBtn.className = "dvNavA";
    trackBtn.type = "button";
    trackBtn.style.display = "none";
    trackBtn.title = "Hors dépôt — cliquer pour suivre dans git";
    trackBtn.setAttribute("aria-label", "Suivre ce fichier dans git");
    trackBtn.innerHTML = '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="4.4" cy="4" r="1.8"/><circle cx="4.4" cy="12" r="1.8"/><circle cx="11.6" cy="8" r="1.8"/><path d="M4.4 5.8v4.4M6.1 4.6h2.2A1.6 1.6 0 0 1 9.9 6.2v.2"/></svg>';
    trackBtn.onclick = async () => {
      trackBtn.disabled = true;
      try{
        const r = await fetch("/gittrack", {method: "POST",
          headers: {"Content-Type": "application/json"}, body: JSON.stringify({path})});
        const j = await r.json();
        if(j && j.ok){
          gitTracked = true;
          updateTrackUi();
          notify("fichier suivi — la base peut maintenant avancer");
          fetchHead().then(refreshGutter);
        } else notify(j?.error || "git add a échoué");
      }catch(e){ notify("serveur galerie injoignable"); }
      trackBtn.disabled = false;
    };
    els.group.appendChild(trackBtn);
  }
  function updateTrackUi(){
    if(!trackBtn) return;
    const show = gitRepo && !gitTracked;
    trackBtn.style.display = show ? "" : "none";
    trackBtn.classList.toggle("dot", show);
  }

  // ---- commit rapide du fichier courant : empreinte permanente, état désactivé
  // sans diff, point bleu-gris lorsque le fichier diffère de HEAD. ----
  let commitBtn: HTMLButtonElement = null, commitPop: HTMLDivElement = null;
  function ensureCommitUi(){
    if(commitBtn || !els.group) return;
    commitBtn = document.createElement("button");
    commitBtn.id = "dvCommit";
    commitBtn.disabled = true;
    commitBtn.setAttribute("aria-label", "Committer le fichier courant");
    commitBtn.innerHTML = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" aria-hidden="true"><path d="M1.5 8h4M10.5 8h4"/><circle cx="8" cy="8" r="2.7"/><circle cx="8" cy="8" r=".75" fill="currentColor" stroke="none"/></svg>';
    // L'ordre visuel est fixé par CSS : commit | navigation | restore | historique.
    els.group.insertBefore(commitBtn, navPill || els.restore || histBtn || null);
    commitPop = document.createElement("div");
    commitPop.id = "dvCommitPop";
    commitPop.style.display = "none";
    commitPop.setAttribute("role", "dialog");
    commitPop.setAttribute("aria-label", "Committer le fichier courant");
    const name = path.split("/").pop();
    commitPop.innerHTML =
      '<div class="dvCommitHead"><div class="dvCommitTitle"><span>Commit</span><strong>' + name + '</strong></div>'
      + '<button type="button" class="dvCommitClose" data-act="close" aria-label="Fermer" title="Fermer">'
      + '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M3 3l10 10M13 3L3 13"/></svg></button></div>'
      + '<textarea id="dvCommitText" rows="3" aria-label="Message de commit" placeholder="Décris le changement ou génère un message avec l’IA"></textarea>'
      + '<div class="dvCommitFoot"><span class="dvCommitHint">Ce fichier seulement · ↵ valider · esc fermer</span>'
      + '<div class="dvCommitActions"><button type="button" class="dvCommitBtn dvCommitAi" data-act="ai" title="Générer depuis le diff du fichier">'
      + '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"><path d="M8 1.5l.8 2.7L11.5 5l-2.7.8L8 8.5l-.8-2.7L4.5 5l2.7-.8L8 1.5zM12.5 9l.55 1.45 1.45.55-1.45.55L12.5 13l-.55-1.45L10.5 11l1.45-.55L12.5 9z"/></svg><span>Générer</span></button>'
      + '<button type="button" class="dvCommitBtn dvCommitDo" data-act="do" disabled>Commit</button></div></div>';
    document.body.appendChild(commitPop);
    const ta = commitPop.querySelector<HTMLTextAreaElement>("textarea");
    const closePop = () => { commitPop.style.display = "none"; };
    const doBtn = commitPop.querySelector<HTMLElement>('[data-act="do"]');
    const syncCommitState = () => { (doBtn as HTMLInputElement).disabled = !ta.value.trim(); };
    async function doCommit(){
      const message = ta.value.trim();
      if(!message){ ta.focus(); return; }
      closePop();
      notify("commit en cours…");
      try{
        const r = await fetch("/gitcommit", {method: "POST", headers: {"Content-Type": "application/json"},
          body: JSON.stringify({path, message})});
        const j = await r.json();
        if(j && j.ok){
          notify("commit " + (j.sha || "") + " ✓");
          fetchHead().then(refreshGutter);
        } else notify("commit refusé : " + ((j && j.error) || "erreur"));
      }catch(e){ notify("commit impossible : " + e.message); }
    }
    let aiSeq = 0;
    commitBtn.onclick = () => {
      if(commitPop.style.display !== "none"){ closePop(); return; }
      const rc = commitBtn.getBoundingClientRect();
      commitPop.style.display = "flex";
      commitPop.style.top = (rc.bottom + 8) + "px";
      commitPop.style.left = Math.max(8, Math.min(rc.left, window.innerWidth - Math.min(398, window.innerWidth - 8))) + "px";
      ta.value = "";
      syncCommitState();
      ta.focus();
    };
    doBtn.onclick = doCommit;
    commitPop.querySelector<HTMLElement>('[data-act="close"]').onclick = closePop;
    const aiBtn = commitPop.querySelector<HTMLElement>('[data-act="ai"]');
    const aiLabel = aiBtn.querySelector<HTMLSpanElement>("span");
    aiBtn.onclick = async () => {
      const seq = ++aiSeq;
      (aiBtn as HTMLInputElement).disabled = true; aiLabel.textContent = "Génération…";
      try{
        const r = await fetch("/commitmsg?path=" + encodeURIComponent(path));
        const j = await r.json();
        if(seq !== aiSeq || commitPop.style.display === "none") return;
        if(j && j.ok && (j.title || j.msg)){
          ta.value = [j.title || j.msg, j.description || ""].filter(Boolean).join("\n\n");
          syncCommitState(); ta.focus(); ta.setSelectionRange(0, 0); ta.scrollTop = 0;
        } else notify("proposition impossible : " + ((j && j.error) || "aucun diff à résumer"));
      }catch(e){ notify("proposition impossible : " + e.message); }
      finally { (aiBtn as HTMLInputElement).disabled = false; aiLabel.textContent = "Générer"; }
    };
    ta.addEventListener("input", syncCommitState);
    ta.addEventListener("keydown", (e) => {
      if(e.key === "Enter" && !e.shiftKey){ e.preventDefault(); doCommit(); }
      if(e.key === "Escape"){ e.stopPropagation(); closePop(); }
    });
    document.addEventListener("mousedown", (e) => {
      if(commitPop.style.display !== "none" && !commitPop.contains(e.target as Node) && e.target !== commitBtn) closePop();
    });
  }
  function updateCommitBtn(blocks: number){
    ensureCommitUi();
    ensureStoneUi();
    if(!commitBtn) return;
    (commitBtn as HTMLElement).style.display = "";
    commitBtn.disabled = blocks <= 0;
    (commitBtn as Element).classList.toggle("has-changes", blocks > 0);
    (commitBtn as HTMLElement).title = blocks > 0
      ? "Committer " + path.split("/").pop() + " — " + blocks + " bloc" + (blocks > 1 ? "s" : "") + " modifié" + (blocks > 1 ? "s" : "") + " depuis HEAD" + (headSha ? " (" + headSha + ")" : "")
      : "Aucune modification Git à committer pour ce fichier";
  }

  // ---- historique : commits du fichier + sauvegardes de session, avec
  // Comparer (diff in-editor) et Rétablir (réécrit le fichier, dépôt intact) ----
  let histBtn: HTMLButtonElement = null, histPop: HTMLDivElement = null;
  function fmtAge(ts: number){
    if(!ts) return "";
    const s = Math.max(0, Date.now() / 1000 - ts);
    if(s < 3600) return "il y a " + Math.max(1, Math.round(s / 60)) + " min";
    if(s < 86400) return "il y a " + Math.round(s / 3600) + " h";
    if(s < 7 * 86400) return "il y a " + Math.round(s / 86400) + " j";
    return new Date(ts * 1000).toLocaleDateString();
  }
  function compareExternal(before, label){
    extCmp = {before, label};
    shown = false; // forcer le re-render même si déjà en comparaison
    toggle(true);
  }
  function displayedText(){
    if(navMode >= 0){
      const item = interList()[navMode];
      return item ? item.after : null;
    }
    if(extCmp && typeof extCmp.before === "string") return extCmp.before;
    return liveText(); // vue « tout » : le buffer courant est la cible
  }
  async function restoreTarget(target, label: string){
    if(typeof target !== "string") return false;
    const cm = getCm();
    const before = liveText();
    // Sortir du voyage temporel AVANT le writer. `tt.realText` ne doit jamais
    // pouvoir être réinjecté au-dessus d'une restauration réussie.
    tt = null; navMode = -1; extCmp = null;
    let succeeded = false;
    try{ succeeded = (await restoreText(target)) !== false; }catch(e){ succeeded = false; }
    if(!succeeded){
      cm.setValue(before);
      toggle(false);
      notify("restauration refusée — le fichier et l'historique sont inchangés");
      return false;
    }
    if(record(before, target, {source: "restore", status: "applied"})) runtimePushes++;
    journal.setCurrent(target, Date.now());
    persist();
    toggle(false);
    notify("fichier rétabli" + (label ? " à " + label : "") + " — le dépôt n'est pas touché");
    fetchHead().then(refreshGutter);
    return true;
  }
  function ensureHistUi(){
    if(histBtn || !els.group) return;
    histBtn = document.createElement("button");
    histBtn.id = "dvHist";
    histBtn.title = "Historique du fichier — commits et sauvegardes de session";
    histBtn.setAttribute("aria-label", "Historique du fichier");
    histBtn.innerHTML = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" aria-hidden="true"><circle cx="8" cy="8" r="6"/><path d="M8 4.4V8l2.5 1.7"/></svg>';
    els.group.appendChild(histBtn);
    histPop = document.createElement("div");
    histPop.style.cssText = "position:fixed;z-index:400;display:none;flex-direction:column;width:400px;max-height:60vh;"
      + "background:var(--surface-overlay,var(--card,rgba(24,27,34,.98)));border:none;border-radius:10px;padding:4px;"
      + "box-shadow:var(--elevation-overlay,var(--elev,0 4px 16px rgba(0,0,0,.25)));font-size:var(--fs-body, 13px)";
    document.body.appendChild(histPop);
    if(!document.getElementById("dvHistStyles")){
      const st = document.createElement("style");
      st.id = "dvHistStyles";
      st.textContent =
        "#dvHistList{overflow-y:auto}"
        + ".dv-hrow{display:flex;align-items:center;gap:8px;padding:6px 8px;border-radius:6px}"
        + ".dv-hrow:hover{background:var(--card2,rgba(255,255,255,.05))}"
        + ".dv-hrow .sha{font:var(--fs-caption, 10px) ui-monospace,Menlo,monospace;opacity:.5;flex:none;width:54px}"
        + ".dv-hrow .msg{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:var(--fs-body-s, 12px)}"
        + ".dv-hrow .when{font-size:var(--fs-caption, 10px);opacity:.45;flex:none;font-variant-numeric:tabular-nums}"
        + ".dv-hrow .act{display:none;gap:4px;flex:none}"
        + ".dv-hrow:hover .act{display:inline-flex}"
        + ".dv-hrow:hover .when{display:none}"
        + ".dv-hrow .act button{font-size:var(--fs-caption, 10px);border:1px solid var(--border-strong,var(--border,#3a4150));background:transparent;color:inherit;"
        + "border-radius:6px;padding:2px 8px;cursor:pointer;opacity:.75}"
        + ".dv-hrow .act button:hover{opacity:1}";
      document.head.appendChild(st);
    }
    histBtn.onclick = async () => {
      if(histPop.style.display !== "none"){ histPop.style.display = "none"; return; }
      const name = path.split("/").pop();
      histPop.innerHTML =
        '<div style="font-size:var(--fs-label, 11px);font-weight:500;color:var(--text-muted,var(--muted));padding:4px 8px">Historique de ' + name + '</div>'
        + '<div id="dvHistList"><div style="padding:7px 10px;font-size:var(--fs-label, 11px);opacity:.5">chargement…</div></div>';
      const rc = histBtn.getBoundingClientRect();
      histPop.style.display = "flex";
      histPop.style.top = (rc.bottom + 8) + "px";
      histPop.style.left = Math.max(8, Math.min(rc.right - 400, window.innerWidth - 416)) + "px";
      const list = histPop.querySelector<HTMLElement>("#dvHistList");
      const rows = [];
      // Interventions de session et snapshots v1 orphelins, plus récents d'abord.
      for(let i = journal.steps.length - 1; i >= 0; i--){
        const it = journal.steps[i];
        rows.push({label: "intervention " + (i + 1),
          msg: interventionLabel(it), sha: "—", ts: it.ts ? it.ts / 1000 : 0, text: () => it.before});
      }
      for(let i = journal.snapshots.length - 1; i >= 0; i--){
        const snap = journal.snapshots[i];
        rows.push({label: snap.label, msg: snap.label, sha: "—",
          ts: snap.ts ? snap.ts / 1000 : 0, text: () => snap.text});
      }
      let items = [];
      try{
        const r = await fetch("/gitlog?path=" + encodeURIComponent(path));
        const j = await r.json();
        if(j && j.ok) items = j.items || [];
      }catch(e){}
      for(const it of items){
        rows.push({label: it.sha, msg: it.msg, sha: it.sha, ts: it.ts, text: async () => {
          const r = await fetch("/gitshow?path=" + encodeURIComponent(path) + "&sha=" + it.sha);
          const j = await r.json();
          return (j && j.ok) ? editorLines(j.text) : null;
        }});
      }
      if(!rows.length){
        list.innerHTML = '<div style="padding:7px 10px;font-size:var(--fs-label, 11px);opacity:.5">aucun commit ni sauvegarde pour ce fichier</div>';
        return;
      }
      list.innerHTML = "";
      for(const row of rows){
        const el = document.createElement("div");
        el.className = "dv-hrow";
        el.innerHTML = '<span class="sha">' + row.sha + '</span><span class="msg"></span>'
          + '<span class="when">' + fmtAge(row.ts) + '</span>'
          + '<span class="act"><button data-a="cmp">Comparer</button><button data-a="rst">Rétablir</button></span>';
        el.querySelector<HTMLElement>(".msg").textContent = row.msg;
        el.querySelector<HTMLElement>('[data-a="cmp"]').onclick = async () => {
          const t = await row.text();
          if(t == null){ notify("version introuvable"); return; }
          histPop.style.display = "none";
          compareExternal(t, row.label);
        };
        el.querySelector<HTMLElement>('[data-a="rst"]').onclick = async () => {
          const t = await row.text();
          if(t == null){ notify("version introuvable"); return; }
          histPop.style.display = "none";
          await restoreTarget(t, row.label);
        };
        list.appendChild(el);
      }
    };
    document.addEventListener("mousedown", (e) => {
      if(histPop.style.display !== "none" && !histPop.contains(e.target as Node) && !histBtn.contains(e.target as Node))
        histPop.style.display = "none";
    });
    document.addEventListener("keydown", (e) => {
      if(e.key === "Escape" && histPop.style.display !== "none"){ e.stopPropagation(); histPop.style.display = "none"; }
    }, true);
  }

  // ---- gouttière git (barres ajouté/modifié, triangle supprimé, vs HEAD) ----
  let gutterReady = false, gutterTimer: string|number|NodeJS.Timeout = null;
  function openHeadAt(line){
    if(headText === null) return;
    extCmp = {before: headText, label: "HEAD" + (headSha ? " (" + headSha + ")" : ""), head: true};
    updateTag();
    if(shown) render(); else toggle(true, line);
    const target = {line, ch: 0};
    getCm().scrollIntoView(target, 120);
    flashAt(target);
  }
  function markerCell(cls: string, line){
    const cell = document.createElement("div");
    cell.className = "dv-cell";
    cell.dataset.openLine = String(line);
    cell.innerHTML = cls;
    cell.title = "Modifié depuis HEAD" + (headSha ? " (" + headSha + ")" : "") + " — cliquer : comparer";
    cell.onclick = (event) => {
      // The marker carries the semantic target line. Do not also let the
      // editor gutter callback reopen the diff with the visual marker row.
      event.stopPropagation();
      openHeadAt(line);
    };
    return cell;
  }
  let gutterWorker: Worker = null, gutterRequestId = 0;
  function cancelGutter(){
    gutterRequestId++;
    if(gutterWorker){ try{ gutterWorker.terminate(); }catch(e){} gutterWorker = null; }
  }
  function coarseGutter(parts, lastLine: number){
    const markers = []; let line = 0, blocks = 0;
    const count = (value) => { const matches = value.match(/\n/g); return (matches ? matches.length : 0) + (value && !value.endsWith("\n") ? 1 : 0); };
    for(let i=0;i<parts.length;i++){
      const part=parts[i], n=count(part.value);
      if(part.removed){
        const next=parts[i+1]; blocks++;
        if(next?.added){
          const nn=count(next.value);
          for(let k=0;k<nn;k++) markers.push({line:Math.min(line+k,lastLine),openLine:line+k,
            kind:"modified",deleted:k===nn-1&&n>nn});
          line+=nn; i++;
        }else markers.push({line:Math.min(line,lastLine),openLine:Math.min(line,lastLine),kind:"deleted",eof:line>lastLine});
      }else{
        if(part.added){ blocks++; for(let k=0;k<n;k++) markers.push({line:Math.min(line+k,lastLine),openLine:line+k,kind:"added"}); }
        line+=n;
      }
    }
    return {markers,blocks};
  }
  function detailedGutter(before,after,lastLine: number){
    const wsn=(value)=>value.replace(/\s+/g," ").trim(), parts=Diff.diffLines(before,after), markers=[];
    let line=0,blocks=0;
    for(let i=0;i<parts.length;i++){
      const pt=parts[i],n=pt.count||0;
      if(pt.removed){
        const nx=parts[i+1];
        if(nx&&nx.added&&wsn(nx.value)===wsn(pt.value)){line+=nx.count||0;i++;continue;}
        if(!wsn(pt.value))continue;
        blocks++;
        if(nx&&nx.added){
          const nn=nx.count||0,changed=new Set<number>(),wparts=Diff.diffWordsWithSpace(pt.value,nx.value),skip=new Set();
          for(let w=0;w<wparts.length;w++){
            const wp=wparts[w]; if(!(wp.added||wp.removed)||skip.has(w)||!wsn(wp.value))continue;
            for(let x=w+1;x<=w+2&&x<wparts.length;x++){
              const cand=wparts[x];
              if(x===w+1&&!cand.removed&&!cand.added){if(wsn(cand.value)!=="")break;continue;}
              if(!skip.has(x)&&!!cand.removed===!wp.removed&&!!cand.added===!wp.added&&wsn(cand.value)===wsn(wp.value)){skip.add(w);skip.add(x);} break;
            }
          }
          const lineOf=(off)=>{let count=0,pos=-1;for(;;){const next=nx.value.indexOf("\n",pos+1);if(next<0||next>=off)return count;count++;pos=next;}};
          let off=0;
          for(let w=0;w<wparts.length;w++){
            const wp=wparts[w];
            if(wp.removed){if(!skip.has(w)&&wsn(wp.value))changed.add(lineOf(off));continue;}
            if(wp.added&&!skip.has(w)&&wsn(wp.value)){const a=lineOf(off),b=lineOf(off+wp.value.length);for(let target=a;target<=b;target++)changed.add(target);}
            off+=wp.value.length;
          }
          if(!changed.size){blocks--;line+=nn;i++;continue;}
          const lastChanged=Math.max(...changed);
          for(let k=0;k<nn;k++)if(changed.has(k))markers.push({line:Math.min(line+k,lastLine),openLine:line+k,kind:"modified",deleted:k===lastChanged&&n>nn});
          line+=nn;i++;
        }else markers.push({line:Math.min(line,lastLine),openLine:Math.min(line,lastLine),kind:"deleted",eof:line>lastLine});
      }else{
        if(pt.added&&wsn(pt.value)){blocks++;for(let k=0;k<n;k++)markers.push({line:Math.min(line+k,lastLine),openLine:line+k,kind:"added"});}
        line+=n;
      }
    }
    return {markers,blocks};
  }
  function applyGutter(result, requestId: number, cm){
    let at=0;
    const batch=()=>{
      if(requestId!==gutterRequestId || tt) return;
      cm.operation(()=>{
        const stop=Math.min(at+100,result.markers.length);
        for(;at<stop;at++){
          const marker=result.markers[at];
          let html=marker.kind==="added"?'<div class="dv-bar a"></div>'
            :marker.kind==="modified"?'<div class="dv-bar m"></div>'
            :'<div class="dv-del'+(marker.eof?' eof':'')+'"></div>';
          if(marker.deleted) html+='<div class="dv-del eof"></div>';
          cm.setGutterMarker(marker.line,GUTTER,markerCell(html,marker.openLine));
        }
      });
      if(at<result.markers.length) setTimeout(batch,0);
      else updateCommitBtn(result.blocks);
    };
    setTimeout(batch,0);
  }
  function refreshGutter(){
    if(individualReview) return; // Only the selected intervention supplies marks.
    const cm = getCm();
    if(!cm || headText === null || tt) return;
    if(!gutterReady){
      cm.setOption("gutters", ["CodeMirror-linenumbers", GUTTER]);
      cm.on("gutterClick", (c, line, g: string) => { if(g === GUTTER) openHeadAt(line); });
      cm.on("change", () => {
        if(tt) return; // vue historique : le buffer affiché n'est pas le vrai
        clearTimeout(gutterTimer); gutterTimer = setTimeout(refreshGutter, 400);
      });
      gutterReady = true;
    }
    cancelGutter();
    const requestId=++gutterRequestId, before=headText, after=cm.getValue(), lastLine=cm.lineCount()-1;
    cm.operation(()=>cm.clearGutter(GUTTER));
    const fallback=()=>{
      if(before.length+after.length<=LOCAL_WORD_LIMIT)return setTimeout(()=>{
        if(requestId===gutterRequestId)applyGutter(detailedGutter(before,after,lastLine),requestId,cm);
      },0);
      lineFallback(before,after,()=>requestId===gutterRequestId,(parts)=>{
        if(requestId!==gutterRequestId)return;
        notify("calcul de gouttière indisponible — affichage simplifié");
        applyGutter(coarseGutter(parts,lastLine),requestId,cm);
      });
    };
    if(typeof Worker==="undefined") return fallback();
    try{
      gutterWorker=new Worker(workerUrl());
      gutterWorker.onmessage=({data})=>{
        if(data?.requestId!==requestId||requestId!==gutterRequestId)return;
        if(data.error)return fallback();
        applyGutter(data.gutter||{markers:[],blocks:0},requestId,cm);
      };
      gutterWorker.onerror=()=>{ if(requestId===gutterRequestId)fallback(); };
      gutterWorker.postMessage({kind:"gutter",requestId,before,after});
    }catch(e){ fallback(); }
  }
  // Avancer la base du ± et du ruban sur un nouveau commit significatif.
  // Le texte de départ du journal ne bouge PAS : les interventions restent
  // dans l'historique, elles sortent seulement du cumul « tout » (filtre
  // `baseTs` de interList).
  function applyGitBase(next){
    const wasCount = interList().length;
    baseVersion = {before: next.text, ts: null, head: true, sha: next.sha};
    baseTs = next.ts;
    if(extCmp && extCmp.head)
      extCmp = {before: next.text, label: "HEAD" + (next.sha ? " (" + next.sha + ")" : ""), head: true};
    updateTag();
    updateNav();
    if(shown) render();
    const dropped = wasCount - interList().length;
    if(dropped > 0)
      notify("base git avancée" + (next.sha ? " (" + next.sha + ")" : "") + " — " + dropped
        + " intervention" + (dropped > 1 ? "s" : "") + " désormais dans l'historique du dépôt");
  }
  // Une avancée arrivée pendant un voyage dans le temps est retenue : renuméroter
  // les interventions sous les yeux de l'utilisateur déplacerait la vue affichée.
  function settleRebase(){
    if(!pendingRebase || tt || navMode >= 0) return;
    const next = pendingRebase;
    pendingRebase = null;
    applyGitBase(next);
  }
  // L'éditeur ne connaît que « \n » : un fichier aux fins de ligne Windows
  // différerait sinon de git à chaque ligne.
  const editorLines = (text) => text.replace(/\r\n?/g, "\n");
  async function fetchHead(){
    try{
      const requested = requestedBase ? "&base=" + encodeURIComponent(requestedBase) : "";
      const r = await fetch("/githead?path=" + encodeURIComponent(path) + requested);
      const j = await r.json();
      // Un fichier NON SUIVI répond ok:false : le serveur dit maintenant s'il
      // y a un dépôt, ce qui décide de la pastille « suivre dans git ».
      if(j && j.ok === false){
        gitRepo = j.repo === true;
        gitTracked = j.tracked === true;
        updateTrackUi();
      }
      if(!j || !j.ok || typeof j.text !== "string"){ return false; }
      gitRepo = true; gitTracked = true; updateTrackUi();
      const text = editorLines(j.text), changed = headText !== text;
      const prevSha = baseVersion && baseVersion.head ? (baseVersion.sha || "") : "";
      headSha = j.sha || "";
      headText = text;
      if(!baseGitLocked){
        baseTs = (Number(j.ts) || 0) * 1000; // première base Git de la session
        baseVersion = {before: text, ts: null, head: true, sha: headSha};
        journal.anchorAt(text, {kind: "git", sha: headSha});
        baseGitLocked = true;
        arm();
        // L'intervention ouverte a son propre texte de départ. L'arrivée
        // de la base Git ne doit pas détruire puis recréer sa vue et son worker.
        if(shown && !extCmp) render();
      } else if(!requestedBase && headSha && headSha !== prevSha){
        // Un commit SIGNIFICATIF est arrivé — `gitBase` saute les « auto: », le
        // sha ne bouge donc pas à chaque tour d'agent. La base suit le dépôt :
        // ce qui vient d'être committé quitte le cumul et le ruban.
        // Base explicite (?base=…, visionneuse de diff) : jamais rebasée.
        const next = {text, sha: headSha, ts: (Number(j.ts) || 0) * 1000};
        if(tt || navMode >= 0) pendingRebase = next;
        else applyGitBase(next);
      } else if(changed && extCmp && extCmp.head){
        extCmp = {before: headText, label: "HEAD" + (headSha ? " (" + headSha + ")" : ""), head: true};
        if(shown) render();
      }
      // Hors comparaison, la cible reste la base cumulative quel que soit
      // l'ordre d'arrivée entre fetchHead et les premiers push.
      updateTag();
      return true;
    }catch(e){ return false; /* serveur sans /githead ou hors dépôt */ }
  }

  // Construire immédiatement le chrome stable, même avant le chargement de HEAD.
  // Les états natifs disabled indiquent ce qui est disponible sans déplacer rien.
  ensureNavUi();
  if(!individualReview){ ensureCommitUi(); ensureStoneUi(); ensureHistUi(); }
  if(els.restore){
    // Fermé au départ : « rétablir » n'apparaît qu'avec la comparaison.
    els.restore.style.display = "none";
    els.restore.disabled = true;
    els.restore.setAttribute("aria-label", "Rétablir la version affichée");
    if(!els.restore.querySelector("svg"))
      els.restore.innerHTML = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5.2 4H2V.8"/><path d="M2.2 4A6.1 6.1 0 1 1 2.6 11"/></svg>';
  }
  updateNav();

  els.tag.onclick = () => toggle();
  if(els.prev) els.prev.onclick = () => stepChange(-1);
  if(els.next) els.next.onclick = () => stepChange(1);
  if(els.restore) els.restore.onclick = async () => {
    const target = displayedText();
    if(target === null) return;
    await restoreTarget(target, navMode >= 0 ? "l'intervention affichée" : extCmp?.label || "la vue affichée");
  };
  // Échap ferme la comparaison (capture : avant les keymaps CodeMirror et les
  // handlers Échap de l'hôte — seulement quand le mode est actif). ⌥↓/⌥↑ =
  // changement suivant/précédent (via e.code : indépendant de la disposition).
  document.addEventListener("keydown", (e) => {
    if(!shown) return;
    // vue historique : le buffer affiché n'est PAS le vrai — bloquer ⌘S
    if(tt && (e.metaKey || e.ctrlKey) && (e.key === "s" || e.key === "S")){
      e.preventDefault(); e.stopPropagation();
      notify("vue historique — Échap ou › pour revenir au présent avant de sauvegarder");
      return;
    }
    if(reviewList?.key(e)){ e.preventDefault(); e.stopPropagation(); return; }
    if(e.key === "Escape"){ e.preventDefault(); e.stopPropagation(); toggle(false); return; }
    if(e.altKey && !e.metaKey && !e.ctrlKey && (e.code === "ArrowDown" || e.code === "ArrowUp") && changePts.length){
      e.preventDefault(); e.stopPropagation();
      stepChange(e.code === "ArrowDown" ? 1 : -1);
    }
    // ⌥↩ / ⌥⌫ : garder / ignorer le bloc courant (carte de revue, variante E)
    if(e.altKey && !e.metaKey && !e.ctrlKey && (e.code === "Enter" || e.code === "Backspace") && individualReview && changePts.length){
      e.preventDefault(); e.stopPropagation();
      decideCurrent(e.code === "Enter" ? "accept" : "reject");
      return;
    }
    // ⌥←/⌥→ : intervention précédente / suivante (timeline)
    if(e.altKey && !e.metaKey && !e.ctrlKey && (e.code === "ArrowLeft" || e.code === "ArrowRight")){
      e.preventDefault(); e.stopPropagation();
      if(e.code === "ArrowLeft") navMode < 0 ? showStep(interList().length - 1) : showStep(navMode - 1);
      else if(navMode >= 0){ const last = interList().length - 1; navMode >= last ? showAll() : showStep(navMode + 1); }
    }
  }, true);

  /** Texte du fichier sur le disque ; `null` tant qu'il n'est pas lu. */
  function savedText(): string | null {
    return typeof opts.getSaved === "function" ? opts.getSaved() : getCm()?.getValue() ?? null;
  }
  /** Reprend le journal : le brouillon d'abord (avant le premier await : ce
   * qui s'écrit pendant le chargement se range après lui), puis le serveur. */
  async function restoreVersions(){
    try{ takeDrafts(); }catch(e){}
    let state = null;
    try{ state = await (await fetch("/versions?path=" + encodeURIComponent(path))).json(); }catch(e){}
    if(state?.ok === false) served = false;
    // Un envoi a pu passer pendant ce chargement : sa réponse est plus fraîche.
    else if(state && Number(state.revision) >= journal.revision) adoptState(state);
    restored = true;
    const {anchor, milestone} = journal;
    if(anchor && !baseGitLocked) baseVersion = {before: anchor.text, ts: anchor.ts, head: anchor.kind === "git", sha: anchor.sha};
    // Le jalon ne gagne pas sur un HEAD git plus récent : le dépôt a déjà fait
    // avancer la base.
    if(milestone && (!baseGitLocked || !baseTs || milestone.ts > baseTs)) applyMilestone(milestone);
    if(journal.steps.length || journal.snapshots.length) arm();
    if(shown && !extCmp) render();
    if(journal.waiting) persist();
    if(state?.recovered === true) notify("Historique récupéré depuis la copie précédente. Les toutes dernières versions peuvent manquer.");
  }

  // HEAD + gouttière + journal : dès que l'éditeur existe (créé après le fetch
  // du fichier). Rattrapage : si le fichier a changé pendant que l'app était
  // fermée (agent, autre outil), une version « avant » est créée — les modifs
  // externes redeviennent visibles dans ± même après un redémarrage.
  const waitCm = setInterval(async () => {
    const now = getCm() ? savedText() : null;
    if(now === null) return;
    clearInterval(waitCm);
    // Une fois l'éditeur au repos : la revue se redessine.
    if(individualReview) getCm().on("change", (_cm, change) => { if(change?.origin === "undo") void Promise.resolve().then(onUndone); });
    await restoreVersions();
    // Une version journalisée pendant ce chargement couvre déjà le fichier.
    if(!runtimePushes && journal.current && record(journal.current.text, now, {source: "external-reload", status: "applied"})){
      journal.setCurrent(now, Date.now());
      arm();
      persist();
      // Le brouillon remis à l’ouverture peut avoir signalé un conflit.
      // Le rattrapage de l’historique ne doit pas masquer cet avertissement.
      if(!opts.isDirty?.()) notify("modifié pendant que l'app était fermée — ± pour comparer");
    }
    const headLoaded = await fetchHead();
    // Texte de départ : celui de Git s'il y en a un, sinon le fichier tel qu'il s'est ouvert.
    journal.anchorAt(now, {ts: Date.now()});
    if(!journal.current) journal.setCurrent(now, Date.now());
    if(journal.waiting) persist();
    refreshGutter();
    if(autoOpenDiff){
      if(headLoaded) toggle(true);
      else notify("Diff avant/après indisponible — fichier ouvert normalement");
    }
    // sélection par défaut du ± : la base (diff cumulatif, comme la gouttière)
    if(!shown) updateTag();
  }, 300);

  // isBusy : vue historique active (buffer temporairement remplacé) — les hôtes
  // doivent suspendre leur rechargement-disque automatique pendant ce temps
  return { push, compareExternal, isEquivalent: equivalent, isShown: () => shown, isBusy: () => !!tt || reviewBusy,
    showPassage: (rank: number) => { if(shown) gotoChange(rank, true); },
    documentText: () => {
      const cm = getCm();
      if(!cm) return null;
      return tt ? tt.realText : cm.pendingValue?.() ?? cm.getValue();
    } };
};
window.DiffVersions = createDiffVersions;
export type DiffVersionsApi = typeof createDiffVersions;
