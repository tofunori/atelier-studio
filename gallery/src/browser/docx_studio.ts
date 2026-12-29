/**
 * Panneau .docx d'Atelier : lire, retoucher et réviser un document Word
 * (la copie corrigée du directeur) sans le casser pour Word.
 *
 * Le serveur (crate atelier-docx) fait foi : chaque geste devient une
 * retouche JSON (`POST /docx/op`) appliquée sur le fichier, et la réponse
 * porte le modèle à jour, d'après lequel la page se redessine. Les gestes
 * du clavier (frappe, effacement, Entrée, jointure, gras…) sont montrés
 * d'avance sur un modèle local et partent ensuite dans l'ordre ; frappe et
 * effacements d'un même passage partent groupés à la première pause (voir
 * « gestes montrés d'avance »).
 *
 * Positions : en caractères Unicode (points de code) du texte COURANT d'un
 * paragraphe — insertions comprises, suppressions exclues —, comme la base.
 */
(function () {
  type Seg = {
    text: string; kind: string; label?: string; change?: number; rev?: string; editable?: boolean;
    /** Gras et italique : absents, comme le paragraphe (`Look`) ; faux, retirés là où il les donne. */
    b?: boolean; i?: boolean; u?: boolean; strike?: boolean; sup?: boolean; sub?: boolean;
    font?: string; size?: number; highlight?: string; comments?: number[]; ghost?: boolean;
    /** Couleur `RRGGBB` ; `auto` : l'encre ordinaire dans un paragraphe en couleur. */
    color?: string;
    /** Crénage (à partir de cette taille ; 0 : retiré), ligatures, espacement des caractères : là où ils ne sont pas ceux du paragraphe. */
    kern?: number; liga?: boolean; spacing?: number;
    /** Lien : son adresse, ou `#signet` dans le document. */
    link?: string;
    /** Renvoi : le signet dont il montre le numéro ou la page. */
    refers?: string;
    /** Tabulation qui se donne sa place, sans taquet. */
    ptab?: import("./docx_tabs").DocxPtab;
    /** Effacement en suivi montré d'avance (barré), pas encore confirmé. */
    gdel?: boolean;
    number?: number; whole?: boolean; media?: string; width?: number; height?: number; alt?: string; crop?: number[];
    /** Équation : son LaTeX, et si elle est seule sur sa ligne (display). */
    latex?: string; display?: boolean;
    /** Son numéro contre la marge (« (1) »), au bout de `text`. */
    tag?: string;
    /** Citation Zotero : son identifiant (citationID). */
    cite?: string;
    /** Objet qui est un dessin : son rang dans `Para.shapes`. */
    shape?: number;
    /** Barré, mais ajouté d'abord : l'Original ne le montre pas non plus. */
    no_original?: boolean;
    /** Image hors du fil du texte : sa place, et comment le texte la contourne. */
    float?: Float;
  };
  /** Place d'un objet hors du fil du texte, en points : `x` depuis le bord
   *  gauche de la colonne, `y` depuis le haut du paragraphe, espace avant
   *  compris (ou de la feuille, `page_y`). `gap` : le blanc gardé autour (haut,
   *  droite, bas, gauche) ; `side` : le seul côté où le texte passe. */
  type Float = {
    wrap: "square" | "topAndBottom" | "behind" | "front"; x: number; y: number; align?: "left" | "center" | "right"; page_y?: boolean;
    gap: number[]; side?: "left" | "right" | "largest"; w?: number; z?: number;
  };
  /** Texte d'une zone de texte : paragraphes et leurs passages mis en forme. */
  type ShapeRun = {
    text: string; b?: boolean; i?: boolean; u?: boolean; strike?: boolean; sup?: boolean; sub?: boolean;
    font?: string; size?: number; color?: string; highlight?: string; kern?: number; liga?: boolean; spacing?: number;
  };
  type ShapeText = { look: Look; num?: Num; runs: ShapeRun[] };
  /** Numéro ou puce, compté par la base comme Word le ferait. */
  type Num = {
    id: number; level: number; label: string; bullet?: boolean; styled?: boolean;
    /** Le numéro tous les suivis acceptés, ou refusés, s'il change ; vide : le paragraphe n'y est plus. */
    read?: string; original?: string;
    suffix?: "space" | "nothing"; align?: "center" | "right"; tab?: number;
    b?: boolean; i?: boolean; caps?: boolean; size?: number; font?: string; color?: string;
    /** Format de ce niveau, et du schéma de toute la liste, quand le menu des listes les connaît. */
    format?: string; scheme?: string;
  };
  /** Pièce d'un dessin : rectangle, ellipse, tracé ou image, en points dans le cadre. */
  type ShapePart = {
    geom: string; x: number; y: number; w: number; h: number; rot?: number;
    fill?: string; line?: string; line_w?: number; dash?: string; d?: string; heads?: string;
    inset: number[]; valign: string; ink?: string; text?: ShapeText[]; media?: string;
  };
  /** Zone de texte ou forme dessinée dans Word, ancrée à un paragraphe : `x`
   *  depuis le bord gauche de sa colonne, `y` depuis son haut, espace avant
   *  compris (ou de la feuille si `page_y`), en points. Lecture seule. */
  type Shape = {
    x: number; y: number; w: number; h: number; wrap: string; align?: string; page_y?: boolean;
    z: number; seg?: number; parts: ShapePart[];
  };
  type Para = {
    id: string; para_id?: string; style?: string; heading?: number; num?: Num; align?: string;
    cell?: [number, number, number]; mark_change?: number; text: string; segments: Seg[]; look?: Look;
    /** Absent de la Lecture (barré en entier, ou sa ligne de tableau l'est), de l'Original (ajouté de même). */
    no_read?: boolean; no_original?: boolean;
    shapes?: Shape[];
    /** Mise en forme de la marque de paragraphe, quand elle n'est pas celle
     *  de la fin du texte : la frappe d'un paragraphe vide la prend. */
    mark?: Seg;
    /** Figure qui se déplace d'un bloc : seule dans son paragraphe (ou avec
     *  sa légende) ; `caption` est le paragraphe de légende voisin. */
    figure?: { caption?: string };
    /** Figure à côté du texte qui suit : le même cadre pour son image et sa légende. */
    frame?: Float;
    legend?: Legend;
    /** Signets d'ici que visent des renvois ou des liens du document. */
    anchors?: string[];
    /** La table (des matières, des figures, des tableaux) dont il est, par son rang dans `Model.tocs`. */
    toc?: number;
    /** Ajouté ici : histoire du paragraphe (« » corps, n1, e1, header1…). */
    story?: string;
    /** Ajouté ici : marque de paragraphe ajoutée ou barrée par un geste pas encore confirmé. */
    pend_mark?: "ins" | "del";
  };
  type Legend = import("./docx_captions").DocxLegend;
  /** Apparence résolue par la base (styles de Word), en points. */
  type Look = {
    align?: string; before?: number; after?: number; line?: number; line_exact?: number; line_min?: number;
    left?: number; right?: number; first?: number; b?: boolean; i?: boolean; caps?: boolean;
    size?: number; font?: string; color?: string; no_ln?: boolean;
    /** Crénage à partir de cette taille, ligatures : absents, le document n'en veut pas. Espace ajouté après chaque caractère. */
    kern?: number; liga?: boolean; spacing?: number;
    keep_next?: boolean; keep_lines?: boolean; page_break_before?: boolean; widow_off?: boolean;
    /** `before` et `after` sont ceux que le document écrit, ou que Word choisit pour lui (`_auto`) ; pas
     *  d'espace entre paragraphes du même style. Ce qui se voit dépend des voisins : `spaces`. */
    before_auto?: boolean; after_auto?: boolean; contextual?: boolean;
    /** Taquets de tabulation, de gauche à droite, ceux du style compris. */
    tabs?: import("./docx_tabs").DocxTab[];
  };
  type Page = {
    width: number; height: number; top: number; right: number; bottom: number; left: number; header: number; footer: number;
    line_numbers?: { count_by: number; start: number; distance: number; restart: string; font?: string; size?: number };
  };
  /** Une section : la page de ses feuilles, du paragraphe qui suit la section
   *  d'avant à `last`. `start` : où elle commence, si ce n'est pas sur la feuille
   *  suivante ; `first` et `format` : ses numéros de page ; `header`, `footer` :
   *  l'en-tête et le pied courants de ses feuilles. */
  type Section = import("./docx_page").DocxSection & { last: number; page: Page; header?: string; footer?: string };
  /** Forme d'un tableau : `Para.cell` en cite le rang, la rangée et la cellule. */
  type Table = import("./docx_tables").DocxTable;
  type TableSize = import("./docx_table_ui").TableSize;
  type DocxPlace = import("./docx_carry").DocxPlace;
  type DocxLoad = import("./docx_carry").DocxLoad;
  type NestRow = import("./docx_nest").NestRow;
  type NestPlace = import("./docx_nest").NestPlace;
  type NestLoad = import("./docx_nest").NestLoad;
  type DocxPicture = import("./docx_pictures").DocxPicture;
  type DocxMath = import("./docx_math").DocxMath;
  type EquationEnd = import("./docx_equation").EquationEnd;
  type EquationWay = import("./docx_equation").EquationWay;
  type Note = { id: string; kind: string; number?: number; paragraphs: Para[]; tables?: Table[] };
  type HeaderFooter = { id: string; kind: string; which: string; paragraphs: Para[]; tables?: Table[] };
  /** `group` : meneur d'un geste fait de plusieurs suivis (figure déplacée :
   *  ancienne place barrée, nouvelle ajoutée) ; ils se décident ensemble. */
  type Change = { id: number; kind: string; author: string; date?: string; paragraph?: string; text: string; group?: number };
  type Comment = {
    id: number; author: string; initials: string; date?: string; text: string; parent?: number;
    done: boolean; paragraph?: string; quote: string;
  };
  /** `next` : style du paragraphe qui suit après Entrée, s'il change ; `look` et
   *  `num` : l'allure d'un paragraphe de ce style, et son premier numéro. */
  type Style = { id: string; name: string; heading?: number; next?: string; look?: Look; u?: boolean; num?: string };
  type Model = {
    revision: string; paragraphs: Para[]; changes: Change[]; comments: Comment[];
    authors: { name: string; changes: number; comments: number }[];
    other_parts: { part: string; changes: number }[];
    styles: Style[];
    /** Ce qu'Annuler et Rétablir feraient (`null` : rien). */
    steps?: { undo: string | null; redo: string | null };
    mtime: number; openInWord: boolean;
    notes?: Note[]; headers?: HeaderFooter[]; page?: Page;
    /** Ses sections, s'il en a plusieurs ou si leurs pages ne se comptent pas 1, 2, 3 ; `page` est celle de la dernière. */
    sections?: Section[];
    /** Version de Word dont le document suit la mise en page (15 : 2013 et après) ; `sums` : il
     *  additionne les espaces entre paragraphes ; `tab` : le pas (points) de ses tabulations sans
     *  taquet, s'il n'est pas d'un demi-pouce. */
    compat?: { mode: number; sums?: boolean; tab?: number };
    /** Tableaux du corps, et styles de tableau que le document propose. */
    tables?: Table[]; table_styles?: { id: string; name: string }[];
    /** Les mots de ses légendes. */
    words?: import("./docx_captions").DocxWords;
    /** Leur allure commune ; absente, il n'en a pas. */
    captions?: import("./docx_captions").DocxLooks;
    /** Ses tables des matières, et listes des figures et des tableaux. */
    tocs?: import("./docx_toc").DocxToc[];
    /** Ce que serait un tableau neuf : largeur et retrait en points, allure de ses cellules et d'une ligne vide à côté. */
    new_table?: { width: number; indent: number; cell: Look; line: Look };
    /** Ajouté ici : nombre de paragraphes du corps, en tête de `paragraphs`. */
    body?: number;
    /** Suivis signés du nom de l'utilisateur mais proposés par l'agent : numéro → « Claude ». */
    agentChanges?: Record<string, string>;
    /** Fils que l'agent a écrits, répondus ou corrigés et que l'utilisateur n'a pas ouverts. */
    unreadComments?: number[];
    /** Signet « où j'en étais » et dernier fil ouvert, retrouvés par Atelier. */
    bookmark?: { marks?: { id: number; color: string }[]; last?: number };
  };
  type Pos = { idx: number; off: number };
  type Sel = { a: Pos; b: Pos };
  type Op = Record<string, unknown>;

  const W = window as unknown as Window & {
    __atelierPost?: (p: Record<string, unknown>) => void;
    AtelierStudioCore?: {
      requestChatAttachment?: (o: Record<string, unknown>) => Promise<void>;
      createLiveContextPublisher?: (o: {
        build: () => Record<string, unknown> | null;
        postToHost: (p: Record<string, unknown>) => void;
        timers?: Window;
      }) => { schedule(): void; repost(): void };
      onTabActivated?: (win: Window, callback: () => void) => () => void;
    };
    AtelierAnnotationUI?: {
      createSelectionActions(host: HTMLElement, o: Record<string, unknown>): void;
      createNoteEditor(host: HTMLElement, o: {
        value?: string; label?: string; keepLabel?: string;
        onKeep?(): void; onChat?(): void; onDismiss?(): void;
      }): { input: HTMLTextAreaElement; focus(): void };
    };
  };
  const Q = new URLSearchParams(location.search);
  const PATH = Q.get("path") || Q.get("file") || "";
  const NAME = PATH.split("/").pop() || "document.docx";
  const AGENT = /^(claude|codex|opencode|antigravity|kimi|grok|agent)\b/i;
  const IDLE_MS = 450;
  const POLL_MS = 1500;

  const $ = (id: string) => document.getElementById(id) as HTMLElement;
  const paper = $("paper");
  const scroller = $("scroll");
  const cardsEl = $("cards");
  const foot = $("foot");
  const notice = $("notice");

  let model: Model | null = null;
  let view: "revue" | "final" | "original" = "revue";
  /** Une version d'avant, montrée à la place du document (panneau Versions),
   *  avec de quoi retrouver celui-ci tel qu'on l'a laissé. */
  let peek: Peek | null = null;
  /** La page ne s'écrit pas : l'Original, ou une version d'avant. */
  const locked = () => view === "original" || peek !== null;
  let tracked = true;
  let author = "";
  let page = "blanche";
  let idleTimer = 0;
  let chain: Promise<unknown> = Promise.resolve();
  let inflight = 0;
  let structBusy = false;
  /** Un geste qui attend son tour. `at` : d'où il part, si l'on était allé
   *  ailleurs depuis le geste d'avant ; sinon, de là où celui-ci laisse le curseur. */
  type Turn = { run: () => void; at: Sel | null };
  let backlog: Turn[] = [];
  let focusKey = "";
  /** Où se compose une lettre (^ puis e, ou une méthode de saisie), et ce que
   *  le navigateur en a écrit lui-même dans la page. Si la page changeait sous
   *  elle, il la perdrait, et celles d'après avec : les réponses du serveur et
   *  les gestes attendent qu'elle soit finie. Elle prend alors son tour parmi
   *  eux : son rang, `slot`, et d'où elle part, `at`. */
  let composing: (Pos & { text: string; slot: number; at: Sel | null; over?: boolean }) | null = null;
  let afterLetter: (() => void)[] = [];
  const letterDone = async () => { while (composing) await new Promise<void>((go) => afterLetter.push(go)); };
  // Marge des commentaires à la demande (bouton « Commentaires », 2026-11-12).
  // laneOff : marge fermée par Thierry (retenu par document) ; laneOver :
  // panneau trop étroit et non élargi, la marge passe par-dessus la page ;
  // holdPt : zoom tenu pendant que l'app élargit ou resserre le panneau ;
  // widened : l'app a élargi le panneau pour la marge, à rendre en fermant.
  const LANE_KEY = `docxLaneOff:${PATH}`;
  let laneOff = (() => { try { return localStorage.getItem(LANE_KEY) === "1"; } catch { return false; } })();
  let laneOver = false;
  // La marge ne vient ni ne part pendant qu'on écrit : la première modification
  // d'un document propre rétrécissait la page d'un tiers sous les yeux, la
  // dernière décision l'agrandissait. `laneHere` dit si elle a sa place ; cela
  // se décide à l'ouverture, au changement de vue (null) et au bouton.
  let laneHere: boolean | null = null;
  // D'elle-même, elle ne vient que pour un commentaire à régler (Thierry,
  // 2026-12-28) : pour des modifications seules, souvent loin de la page
  // ouverte, elle laissait un grand vide à droite ; un trait au bord de la
  // feuille les signale, et le bouton l'ouvre. `laneAsked` : il l'a ouverte.
  let laneAsked = false;
  let holdPt = 0;
  let widened = false;
  /** Panneau Versions ouvert ; `verWide` : c'est pour lui que l'app a élargi. */
  let verOn = false, verWide = false;
  // Ouverture d'un document annoté dans l'app (2026-11-13) : la marge s'ouvre
  // d'elle-même et le panneau s'élargit pour que la page (85 %, la proportion
  // retenue par Thierry) et les fiches tiennent entières côte à côte. Une fois
  // par ouverture, et pas si Thierry a fermé la marge de ce document.
  const OPEN_ZOOM = 0.85;
  let autoLane = true;
  // Largeur des fiches de la marge, réglable à la poignée (retenue pour tous
  // les documents) : 312 px par défaut, 240 à 480.
  const LANE_W = 312, LANE_MIN = 240, LANE_MAX = 480;
  let laneW = (() => {
    try {
      const v = Number(localStorage.getItem("docxLaneW"));
      return v >= LANE_MIN && v <= LANE_MAX ? Math.round(v) : LANE_W;
    } catch { return LANE_W; }
  })();
  document.documentElement.style.setProperty("--lane", `${laneW}px`);
  let laneGrip: HTMLElement | null = null;
  let paneWait = 0;
  let paneAction = "", paneWhole = false;
  // Sans paire de substitution UTF-16, les positions du moteur et du DOM
  // coïncident. Ne pas allouer un tableau de caractères pour chaque passage.
  const surrogatePair = /[\uD800-\uDBFF][\uDC00-\uDFFF]/;
  const cp = (s: string) => surrogatePair.test(s) ? Array.from(s).length : s.length;

  // ---------------------------------------------------------------- icônes
  // Famille Lucide, trait 1,5, comme le reste d'Atelier.
  const svg = (d: string, size = 16) =>
    `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  // Teintes de surlignage de Word, rendues avec celles des annotations
  // d'Atelier pour les quatre que la capsule propose.
  const HIGHLIGHT: Record<string, string> = {
    yellow: "rgba(255,213,74,.40)", green: "rgba(120,220,140,.40)", cyan: "rgba(120,170,255,.40)", magenta: "rgba(255,140,160,.40)",
    darkYellow: "color-mix(in srgb, olive 40%, transparent)", darkGreen: "color-mix(in srgb, green 40%, transparent)",
    darkCyan: "color-mix(in srgb, teal 40%, transparent)", darkMagenta: "color-mix(in srgb, purple 40%, transparent)",
    darkBlue: "color-mix(in srgb, navy 40%, transparent)", darkRed: "color-mix(in srgb, maroon 40%, transparent)",
    darkGray: "color-mix(in srgb, gray 40%, transparent)", lightGray: "color-mix(in srgb, silver 40%, transparent)",
  };
  const PATHS = {
    // Aller à la phrase citée ; sortir vers le web.
    forward: '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
    outside: '<path d="M7 17 17 7"/><path d="M8 7h9v9"/>',
    // Plan du document (sommaire en escalier) : distinct de la bascule de la
    // liste des documents d'Atelier, qui garde le rectangle à filet.
    plan: '<path d="M4 6h16"/><path d="M10 12h10"/><path d="M10 18h7"/><path d="M5.5 9v9"/><path d="M5.5 12h2"/><path d="M5.5 18h2"/>',
    // Le post-it des notes, le même dessin que dans le LaTeX et le PDF : la
    // marge, qui les montre, et « Annoter ». Jamais un cadre à colonne, qui se
    // confond avec l'icône du panneau, au coin de l'app juste au-dessus.
    note: '<path d="M14 20.5H5.5a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2h13a2 2 0 0 1 2 2V14z"/><path d="M14 20.5V16a2 2 0 0 1 2-2h4.5"/>',
    ruban: '<path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/>',
    search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
    down: '<path d="m6 9 6 6 6-6"/>',
    up: '<path d="m18 15-6-6-6 6"/>',
    send: '<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>',
    right: '<path d="m9 18 6-6-6-6"/>',
    msgPlus: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M12 7v6"/><path d="M9 10h6"/>',
    chat: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
    plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
    minus: '<path d="M5 12h14"/>',
    undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11"/>',
    redo: '<path d="m15 14 5-5-5-5"/><path d="M20 9H9.5A5.5 5.5 0 0 0 4 14.5A5.5 5.5 0 0 0 9.5 20H13"/>',
    left: '<path d="m15 18-6-6 6-6"/>',
    alLeft: '<path d="M21 5H3"/><path d="M15 12H3"/><path d="M17 19H3"/>',
    alCenter: '<path d="M21 5H3"/><path d="M17 12H7"/><path d="M19 19H5"/>',
    alRight: '<path d="M21 5H3"/><path d="M21 12H9"/><path d="M21 19H7"/>',
    // Habillage d'une image : où passent les mots autour d'elle.
    wrapLine: '<path d="M3 5h18M3 19h18M3 13h4M17 13h4"/><rect x="9.5" y="9" width="5" height="5" rx="1"/>',
    wrapSquare: '<path d="M3 4h18M15 9h6M15 14.5h6M3 20h18"/><rect x="3" y="8" width="8.5" height="8" rx="1.2"/>',
    wrapTop: '<path d="M3 4h18M3 20h18"/><rect x="7" y="8" width="10" height="8" rx="1.2"/>',
    wrapBehind: '<rect x="6.5" y="5.5" width="11" height="13" rx="1.2" fill="currentColor" fill-opacity=".16" stroke="none"/><path d="M3 5h18M3 9.7h18M3 14.3h18M3 19h18"/>',
    wrapFront: '<path d="M3 5h18M3 9.7h2.5M18.5 9.7H21M3 14.3h2.5M18.5 14.3H21M3 19h18"/><rect x="8" y="8" width="8" height="8" rx="1.2"/>',
    alBoth: '<path d="M3 5h18"/><path d="M3 12h18"/><path d="M3 19h18"/>',
    // La lettre au-dessus de sa couleur (dessin à nous : Lucide n'en a pas de si simple).
    ink: '<path d="m6 17 6-14 6 14"/><path d="M8.2 12h7.6"/>',
    brush: '<path d="M10 2v2"/><path d="M14 2v4"/><path d="M17 2a1 1 0 0 1 1 1v9H6V3a1 1 0 0 1 1-1z"/><path d="M6 12a1 1 0 0 0-1 1v1a2 2 0 0 0 2 2h2a1 1 0 0 1 1 1v2.9a2 2 0 1 0 4 0V17a1 1 0 0 1 1-1h2a2 2 0 0 0 2-2v-1a1 1 0 0 0-1-1"/>',
    marker: '<path d="m9 11-6 6v3h9l3-3"/><path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4"/>',
    bullets: '<path d="M3 5h.01"/><path d="M3 12h.01"/><path d="M3 19h.01"/><path d="M8 5h13"/><path d="M8 12h13"/><path d="M8 19h13"/>',
    numbers: '<path d="M11 5h10"/><path d="M11 12h10"/><path d="M11 19h10"/><path d="M4 4h1v5"/><path d="M4 9h2"/><path d="M6.5 20H3.4c0-1 2.6-1.925 2.6-3.5a1.5 1.5 0 0 0-2.6-1.02"/>',
    outdent: '<path d="M21 5H11"/><path d="M21 12H11"/><path d="M21 19H11"/><path d="m7 8-4 4 4 4"/>',
    indent: '<path d="M21 5H11"/><path d="M21 12H11"/><path d="M21 19H11"/><path d="m3 8 4 4-4 4"/>',
    leading: '<path d="M15 14H9"/><path d="M21 21H3"/><path d="M21 3H3"/><path d="m8 16 3.453-7.648a.6.6 0 0 1 1.094.001L16 16"/>',
    strike: '<path d="M16 4H9a3 3 0 0 0-2.83 4"/><path d="M14 12a4 4 0 0 1 0 8H6"/><path d="M4 12h16"/>',
    sup: '<path d="m4 19 8-8"/><path d="m12 19-8-8"/><path d="M20 12h-4c0-1.5.442-2 1.5-2.5S20 8.334 20 7.002c0-.472-.17-.93-.484-1.29a2.105 2.105 0 0 0-2.617-.436c-.42.239-.738.614-.899 1.06"/>',
    sub: '<path d="m4 5 8 8"/><path d="m12 5-8 8"/><path d="M20 19h-4c0-1.5.44-2 1.5-2.5S20 15.33 20 14c0-.47-.17-.93-.48-1.29a2.11 2.11 0 0 0-2.62-.44c-.42.24-.74.62-.9 1.07"/>',
    plain: '<path d="M4 7V4h16v3"/><path d="M5 20h6"/><path d="M13 4 8 20"/><path d="m15 15 5 5"/><path d="m20 15-5 5"/>',
    table: '<path d="M12 3v18"/><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M3 9h18"/><path d="M3 15h18"/>',
    rowMore: '<rect width="13" height="7" x="3" y="3" rx="1"/><path d="m22 15-3-3 3-3"/><rect width="13" height="7" x="3" y="14" rx="1"/>',
    colMore: '<rect width="7" height="13" x="3" y="3" rx="1"/><path d="m9 22 3-3 3 3"/><rect width="7" height="13" x="14" y="3" rx="1"/>',
    merge: '<path d="M12 21v-6"/><path d="M12 9V3"/><path d="M3 15h18"/><path d="M3 9h18"/><rect width="18" height="18" x="3" y="3" rx="2"/>',
    split: '<path d="M12 15V9"/><path d="M3 15h18"/><path d="M3 9h18"/><rect width="18" height="18" x="3" y="3" rx="2"/>',
    borders: '<path d="M12 3v18"/><path d="M3 12h18"/><rect width="18" height="18" x="3" y="3" rx="2"/>',
    tableLook: '<path d="M15 3v18"/><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M21 9H3"/><path d="M21 15H3"/>',
    // Équation (Lucide : radical, sigma, parentheses, omega ; les autres sont à nous).
    fraction: '<rect x="9" y="3" width="6" height="6" rx="1"/><path d="M4 12h16"/><rect x="9" y="15" width="6" height="6" rx="1"/>',
    puissance: '<rect x="4" y="9" width="10" height="10" rx="1.5"/><rect x="16" y="4" width="5" height="5" rx="1"/>',
    radical: '<path d="M3 12h3.28a1 1 0 0 1 .948.684l2.298 7.934a.5.5 0 0 0 .96-.044L13.82 4.771A1 1 0 0 1 14.792 4H21"/>',
    sigma: '<path d="M18 7V5a1 1 0 0 0-1-1H6.5a.5.5 0 0 0-.4.8l4.5 6a2 2 0 0 1 0 2.4l-4.5 6a.5.5 0 0 0 .4.8H17a1 1 0 0 0 1-1v-2"/>',
    integrale: '<path d="M16.5 5.2C14.6 3 12.5 4 12.2 7l-.4 10c-.3 3-2.4 4-4.3 1.8"/>',
    parentheses: '<path d="M8 21s-4-3-4-9 4-9 4-9"/><path d="M16 3s4 3 4 9-4 9-4 9"/>',
    accent: '<path d="m8 6 4-3 4 3"/><path d="M16 11v9"/><circle cx="12" cy="15.5" r="4.3"/>',
    matrice: '<path d="M6 4H4v16h2M18 4h2v16h-2"/><path d="M9 9h.01M15 9h.01M9 15h.01M15 15h.01" stroke-width="2.4"/>',
    omega: '<path d="M3 20h4.5a.5.5 0 0 0 .5-.5v-.282a.52.52 0 0 0-.247-.437 8 8 0 1 1 8.494-.001.52.52 0 0 0-.247.438v.282a.5.5 0 0 0 .5.5H21"/>',
    image: '<rect width="18" height="18" x="3" y="3" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/>',
    images: '<path d="m22 11-1.296-1.296a2.4 2.4 0 0 0-3.408 0L11 16"/><path d="M4 8a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2"/><circle cx="13" cy="7" r="1" fill="currentColor"/><rect x="8" y="2" width="14" height="14" rx="2"/>',
    quote: '<path d="M16 3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2 1 1 0 0 1 1 1v1a2 2 0 0 1-2 2 1 1 0 0 0-1 1v2a1 1 0 0 0 1 1 6 6 0 0 0 6-6V5a2 2 0 0 0-2-2z"/><path d="M5 3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2 1 1 0 0 1 1 1v1a2 2 0 0 1-2 2 1 1 0 0 0-1 1v2a1 1 0 0 0 1 1 6 6 0 0 0 6-6V5a2 2 0 0 0-2-2z"/>',
    // Légende sous une figure, légende au-dessus d'un tableau, renvoi vers l'une d'elles.
    caption: '<rect x="4" y="3" width="16" height="11" rx="1.5"/><path d="M4 18h16"/><path d="M7.5 21.5h9"/>',
    captionUp: '<path d="M7 3h10"/><path d="M4 6.5h16"/><rect x="4" y="10" width="16" height="11" rx="1.5"/>',
    refer: '<path d="M4 6h9"/><path d="M4 12h6"/><path d="M4 18h7"/><path d="m15 15 5-5"/><path d="M16 10h4v4"/>',
    footnote: '<path d="M4 4h16"/><path d="M4 8h16"/><path d="M4 12h9"/><path d="M4 16h5"/><path d="M4 20h1"/><path d="M8 20h12"/>',
    books: '<path d="M10 2v7.751a.25.25 0 0 0 .407.195l2.28-1.834a.5.5 0 0 1 .627 0l2.28 1.834A.25.25 0 0 0 16 9.751V2"/><path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20"/>',
    eye: '<path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"/><circle cx="12" cy="12" r="3"/>',
    face: '<path d="M12 4v16"/><path d="M4 7V5a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v2"/><path d="M9 20h6"/>',
    size: '<path d="m15 16 2.536-7.328a1.02 1.02 1 0 1 1.928 0L22 16"/><path d="M15.697 14h5.606"/><path d="m2 16 4.039-9.69a.5.5 0 0 1 .923 0L11 16"/><path d="M3.304 13h6.392"/>',
    more: '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
    // Poignée d'un bloc qu'on glisse (figure et légende).
    grip: '<circle cx="9" cy="6" r="1"/><circle cx="15" cy="6" r="1"/><circle cx="9" cy="12" r="1"/><circle cx="15" cy="12" r="1"/><circle cx="9" cy="18" r="1"/><circle cx="15" cy="18" r="1"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
    circleCheck: '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
    warn: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
    bubble: '<path d="M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092 10 10 0 1 0-4.777-4.719"/>',
    ask: '<path d="M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092 10 10 0 1 0-4.777-4.719"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/>',
    bot: '<path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2"/><path d="M20 14h2"/><path d="M15 13v2"/><path d="M9 13v2"/>',
    // Vérifier son commentaire dans le chat : loupe et coche.
    verif: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/><path d="m8.5 11 1.8 1.8 3.2-3.4"/>',
    // Ouvrir ailleurs (Microsoft Word).
    ext: '<path d="M21 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h6"/><path d="m21 3-9 9"/><path d="M15 3h6v6"/>',
    link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
    unlink: '<path d="m18.84 12.25 1.72-1.71h-.02a5.004 5.004 0 0 0-.12-7.07 5.006 5.006 0 0 0-6.95 0l-1.72 1.71"/><path d="m5.17 11.75-1.71 1.71a5.004 5.004 0 0 0 .12 7.07 5.006 5.006 0 0 0 6.95 0l1.71-1.71"/><path d="M8 2v3"/><path d="M2 8h3"/><path d="M16 19v3"/><path d="M19 16h3"/>',
    pilcrow: '<path d="M13 4v16"/><path d="M17 4v16"/><path d="M19 4H9.5a4.5 4.5 0 0 0 0 9H13"/>',
    // Presse-papiers (menu du clic droit).
    cut: '<circle cx="6" cy="6" r="3"/><path d="M8.12 8.12 12 12"/><path d="M20 4 8.12 15.88"/><circle cx="6" cy="18" r="3"/><path d="M14.8 14.8 20 20"/>',
    copy: '<rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
    paste: '<path d="M11 14h10"/><path d="M16 4h2a2 2 0 0 1 2 2v1.344"/><path d="m17 18 4-4-4-4"/><path d="M8 4H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 1.793-1.113"/><rect x="8" y="2" width="8" height="4" rx="1"/>',
    // Arrêter (brouillon de l'agent) : carré plein, comme l'arrêt du chat.
    margins: '<rect x="3" y="3" width="18" height="18" rx="2"/><rect x="8" y="8" width="8" height="8" rx="1"/>',
    hash: '<path d="M4 9h16"/><path d="M4 15h16"/><path d="M10 3 8 21"/><path d="M16 3l-2 18"/>',
    pageBreak: '<path d="M5 8V5c0-1 1-2 2-2h10c1 0 2 1 2 2v3"/><path d="M19 16v3c0 1-1 2-2 2H7c-1 0-2-1-2-2v-3"/><path d="M4 12h16"/>',
    toc: '<path d="M16 5H3"/><path d="M16 12H3"/><path d="M16 19H3"/><path d="M21 5h.01"/><path d="M21 12h.01"/><path d="M21 19h.01"/>',
    again: '<path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/>',
    bookPlus: '<path d="M12 7v6"/><path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20"/><path d="M9 10h6"/>',
    pen: '<path d="M12 20h9"/><path d="M16.4 3.6a2.1 2.1 0 0 1 3 3L7.4 18.6a2 2 0 0 1-.9.5l-2.9.8.8-2.9a2 2 0 0 1 .5-.9z"/>',
    stop: '<rect width="12" height="12" x="6" y="6" rx="2.5" fill="currentColor" stroke="none"/>',
    trash: '<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>',
    // Versions du document : le panneau, sa liste et sa barre.
    hist: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2.2"/>',
    back: '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>',
    got: '<path d="M12 4v11"/><path d="m7 10 5 5 5-5"/><path d="M5 20h14"/>',
    tag: '<path d="M12.6 2.6A2 2 0 0 0 11.2 2H4a2 2 0 0 0-2 2v7.2a2 2 0 0 0 .6 1.4l8.7 8.7a2.4 2.4 0 0 0 3.4 0l6.6-6.6a2.4 2.4 0 0 0 0-3.4z"/><circle cx="7.5" cy="7.5" r=".6" fill="currentColor"/>',
    turn: '<path d="M3 12a9 9 0 1 0 9-9 9.7 9.7 0 0 0-6.7 2.7L3 8"/><path d="M3 3v5h5"/>',
  };
  const ic = (k: keyof typeof PATHS, size = 16) => svg(PATHS[k], size);
  const MAC = /Mac|iP/.test(navigator.platform);
  /** Un raccourci comme on le lit sur ce clavier : ⇧⌘C, ou Ctrl+Maj+C hors du
   *  Mac. La règle est celle de toutes les pages (atelier_tooltip.ts, chargé
   *  après celle-ci) ; une infobulle s'écrit comme sur le Mac et y passe seule. */
  const keys = (text: string) => window.__atelierKeys?.(text) ?? text;
  /** Marques de mise en forme : le raccourci de Word, qui n'est pas le même sur Mac. */
  const MARKS_KEYS = MAC ? "⌘8" : "⇧⌘8";
  const ICON = { check: ic("check", 14), warn: ic("warn", 14) };
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);

  // ---------------------------------------------------------------- serveur
  /** Dernier modèle complet du serveur, tel qu'il l'a rendu (avant
   *  `normalize`) : la base sur laquelle s'appliquent ses deltas. */
  let serverModel: any = null;
  /** Retouches et annulations demandent un delta (séance du serveur : le
   *  fichier s'écrit d'un coup après quelques secondes, ou en quittant) ;
   *  `api` le rejoue sur le dernier modèle reçu et rend `r.model` comme
   *  avant. Base différente (autre onglet, relecture) : modèle complet. */
  const DELTA_URLS = new Set(["/docx/op", "/docx/undo"]);
  /** Ce qui s'envoie encore devant une version d'avant : le reste viserait,
   *  dans le document, des paragraphes et des commentaires qu'on ne voit pas. */
  const PEEK_URLS = new Set(["/docx/flush", "/docx/versions/name", "/docx/versions/restore", "/docx/version", "/docx/prefs", "/docx/references"]);
  const { applyDelta, inStory, movedRef, movedPara, rootOf, same: alike, hunks, nextLabel } = AtelierDocxModel;
  const Tables = AtelierDocxTables;
  const Spacing = AtelierDocxSpacing;
  const Tabs = AtelierDocxTabs;
  /** Une tâche neuve, hors de la mise en page en cours. WebKit peut livrer la
   *  réponse du serveur pendant que la page annonce ses tailles : ce qu'elle
   *  changerait alors arriverait en retard (docs/PIEGES_CONNUS.md, §24). Pas
   *  de minuterie : elle attend une seconde quand le panneau est caché. */
  const relay = new MessageChannel(), relayed: (() => void)[] = [];
  relay.port1.onmessage = () => relayed.shift()?.();
  const freshTask = () => new Promise<void>((go) => { relayed.push(go); relay.port2.postMessage(0); });
  /** `dry`, dans une retouche : la base dit ce qu'elle donnerait, sans la faire. */
  async function api(url: string, body?: unknown, current?: () => boolean, signal?: AbortSignal): Promise<any> {
    if (peek && body !== undefined && !PEEK_URLS.has(url)) throw new Error("Une version d’avant ne se modifie pas.");
    const delta = body !== undefined && DELTA_URLS.has(url) && serverModel !== null;
    const sent = delta ? { ...(body as object), delta: true } : body;
    const [res, data]: [Response, any] = await fetch(url, sent === undefined ? {signal} : {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(sent),
    }).then(async (r): Promise<[Response, any]> => [r, await r.json().catch(() => null /* corps vide */)])
      .finally(async () => { await freshTask(); await letterDone(); });
    if (!res.ok) {
      const msg = (data && data.error) || `erreur ${res.status}`;
      // Écriture refusée par le garde-fou : la séance est revenue au dernier
      // état sain, le message dit quel geste n'a pas été gardé.
      if (res.status === 409 && msg.startsWith("séance relue")) status(msg, true);
      const err = new Error(msg) as Error & { status?: number };
      err.status = res.status;
      throw err;
    }
    // Une lecture dépassée ne doit pas non plus remplacer la base des deltas.
    if (current && !current()) return null;
    if ((body as { dry?: boolean } | undefined)?.dry) return { ...data, model: data.delta ? serverModel && applyDelta(serverModel, data.delta) : data.model };
    if (data && data.delta) {
      const m = serverModel && applyDelta(serverModel, data.delta);
      data.model = m || await api(`/docx/model?path=${enc(PATH)}`);
      if (m) { m.mtime = data.delta.mtime; m.openInWord = data.delta.openInWord; m.steps = data.delta.steps; }
    }
    if (data && Array.isArray(data.paragraphs) && typeof data.revision === "string") serverModel = data;
    else if (data && data.model && Array.isArray(data.model.paragraphs)) serverModel = data.model;
    // Le reçu de frappe confirme le journal. Seul un état sans retouche
    // en attente confirme le fichier. Un ancien serveur n'indique pas le
    // nombre de retouches dans le reçu de la séance.
    if (url === "/docx/op" && data?.ok && data.delta) {
      if (data.pending > 0 || (data.pending == null && data.delta.base !== data.delta.revision)) {
        journalRevision = data.delta.revision;
      } else if (data.pending === 0) journalRevision = "";
    } else if (url.startsWith("/docx/model?") && data?.revision) {
      journalRevision = data.pending > 0 ? data.revision : "";
    } else if (url === "/docx/undo" && data?.ok) journalRevision = "";
    if (typeof data?.saveError === "string" && data.saveError && data.saveError !== saveWarning
      && (url === "/docx/op" || url.startsWith("/docx/model?"))) {
      changedWord();
      statWarning = true;
      saveWarning = data.saveError;
      toast(saveWarning, true, 9000);
    }
    if (data?.result) tellNumbered(data.result);
    return data;
  }
  /** Des numéros tapés à la main qu'un geste a rendus automatiques : dit une fois, après ce que le geste dit lui-même.
   *  Puis des légendes qui n'ont pas l'allure de celle qu'on vient de poser. */
  function tellNumbered(result: any) {
    const sum = { captions: 0, mentions: 0 };
    let others = 0;
    for (const { numbered: n, others: apart } of result.results || [result]) {
      if (n) { sum.captions += n.captions; sum.mentions += n.mentions; }
      others = apart || others;
    }
    const news = sum.captions + sum.mentions > 0;
    if (news) setTimeout(() => toast(AtelierDocxCaptions.told(sum), false, 6000, { label: "Annuler", kbd: keys("⌘Z"), run: () => void undo(false) }));
    // Annulée entre-temps, la légende n'a plus rien à dire des autres.
    const count = serverModel?.captions?.count || 0;
    if (others) setTimeout(() => (model?.captions?.count || 0) >= count && toast(others > 1 ? `${others} légendes ont une autre allure.` : "Une légende a une autre allure.", false, 8000, { label: "Tout uniformiser", plain: true, run: sameCaptions }), news ? 6200 : 0);
  }
  const enc = encodeURIComponent;

  /** Le modèle que rend une réponse de retouche (delta déjà rejoué par
   *  `api`), normalisé ; `null` si elle n'en porte pas. */
  function modelFromResponse(r: any, _base: Model | null): Model | null {
    return r && r.model ? normalize(r.model) : null;
  }
  // Une réponse à /docx/op confirme le journal. Pour quitter, il faut
  // aussi la confirmation du fichier et aucun geste plus récent.
  let wordDirty = false, watchFlush = false, generation = 0, failures = 0;
  let journalRevision = "";
  let saveWarning = "", ackError = "", statWarning = false;
  let recovery: HTMLTextAreaElement | null = null;
  function setWordDirty(dirty: boolean) {
    if (dirty === wordDirty) return;
    wordDirty = dirty;
    W.__atelierPost?.({ type: "atelier-dirty", path: PATH, dirty });
  }
  function changedWord() {
    generation++;
    if (watchFlush) {
      watchFlush = false;
      W.__atelierPost?.({ type: "atelier-draft-invalidated", path: PATH });
    }
    setWordDirty(true);
  }
  function hasPendingOps() {
    return !!(pend.length || inflight || structBusy || composing || backlog.length || pushed);
  }
  function hasWork() {
    return hasPendingOps() || Equation.now()?.same === false;
  }
  /** Écrit tout de suite la séance du serveur (page cachée ou quittée). */
  function flushSession() {
    if (!PATH) return;
    try {
      void fetch("/docx/flush", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: PATH }), keepalive: true }).catch(() => undefined);
    } catch { /* page déjà déchargée */ }
  }

  /** Retouches de l'agent : le .docx porte le nom de l'utilisateur (Thierry,
   *  2026-11-13), Atelier se souvient de l'agent qui les a proposées. */
  let agentMarks: Record<string, string> = {};
  /** Bulles que l'agent a touchées et que l'utilisateur n'a pas encore
   *  ouvertes (Thierry, 2026-11-14) : un point orange en tête de carte.
   *  `seenNow` : ouvertes ici, l'avis au serveur encore en route. */
  let unread = new Set<number>();
  const seenNow = new Set<number>();
  /** Rubans de couleur (Thierry, 2026-11-15) : un ruban au bord haut d'une
   *  carte, plusieurs par document, gardés par Atelier (rien dans le .docx).
   *  `last` : dernier fil ouvert, où ⇧⌘D ramène sans ruban. */
  const TABS: [string, string][] = [["gris", "Gris"], ["rouge", "Rouge"], ["jaune", "Jaune"], ["vert", "Vert"], ["bleu", "Bleu"]];
  let ribbons = new Map<number, string>();
  let lastOpened: number | null = null;
  /** Filtre de la liste Commentaires par couleur de ruban ("" : tous). */
  let ribbonFilter = "";
  /** Commentaires dont la résolution (ou réouverture) est en route : un
   *  deuxième clic sur la même carte est ignoré jusqu'à la réponse. */
  const resolving = new Set<number>();
  /** Moment où une carte s'est déployée : « Rouvrir » y prend la place de
   *  « Résoudre », et un clic de plus juste après ne doit pas défaire la
   *  résolution (revCK, 760, 2026-11-15 : rouvert 4 s après). */
  let focusedAt = 0;
  const REOPEN_GUARD_MS = 600;
  /** Corps, puis notes, puis en-têtes et pieds dans une seule liste : un
   *  rang (`idx`) désigne n'importe quel paragraphe modifiable. */
  function normalize(m: Model): Model {
    // Tout modèle complet du serveur porte la liste ; un modèle recalculé ici n'y touche pas.
    if (m.agentChanges) agentMarks = m.agentChanges;
    if (m.unreadComments) unread = new Set(m.unreadComments.filter((id) => !seenNow.has(id)));
    if (m.bookmark) {
      ribbons = new Map((m.bookmark.marks || []).map((r) => [r.id, r.color] as const));
      lastOpened = m.bookmark.last ?? null;
    }
    if (m.body !== undefined) return m;
    const body: Para[] = m.paragraphs.map((p) => inStory(p, ""));
    const rest: Para[] = [];
    for (const n of m.notes || []) for (const p of n.paragraphs) rest.push(inStory(p, n.id));
    for (const h of m.headers || []) for (const p of h.paragraphs) rest.push(inStory(p, h.id));
    return { ...m, body: body.length, paragraphs: body.concat(rest) };
  }
  const storyAt = (idx: number) => (model && model.paragraphs[idx] ? model.paragraphs[idx].story || "" : "");
  /** Premier et dernier rang de l'histoire du paragraphe `idx`. */
  function storySpan(idx: number): [number, number] {
    const st = storyAt(idx);
    let a = idx, b = idx;
    while (a > 0 && storyAt(a - 1) === st) a--;
    while (b + 1 < model!.paragraphs.length && storyAt(b + 1) === st) b++;
    return [a, b];
  }
  /** Tableaux de l'histoire `story` : `Para.cell` en cite le rang. */
  function tablesOf(story: string, m = model!): Table[] {
    return (story ? [...(m.notes || []), ...(m.headers || [])].find((x) => x.id === story)?.tables : m.tables) || [];
  }
  /** Paragraphe d'une cellule couverte par une fusion : rien n'en paraît. */
  function covered(p: Para, m = model!): boolean {
    return !!p.cell && tablesOf(p.story || "", m)[p.cell[0]]?.rows[p.cell[1]]?.cells[p.cell[2]]?.rows === 0;
  }
  /** Paragraphe que la vue ne montre pas. */
  const veiled = (idx: number, m = model!) => (view === "final" ? !!m.paragraphs[idx].no_read : view === "original" && !!m.paragraphs[idx].no_original) || covered(m.paragraphs[idx], m);
  /** Classe des rangées que la vue cache. */
  const hides = () => (view === "final" ? "no-read" : view === "original" ? "no-original" : "");
  /** Le paragraphe montré qui précède (−1) ou suit (1) dans la même histoire ; −1 : aucun. */
  function beside(idx: number, step: -1 | 1, m = model!): number {
    const P = m.paragraphs, story = P[idx].story || "";
    let k = idx + step;
    while (P[k] && (P[k].story || "") === story && veiled(k, m)) k += step;
    return P[k] && (P[k].story || "") === story ? k : -1;
  }
  /** Le paragraphe `idx`, ou celui qu'on voit là où la vue le cache : le
   *  suivant, sinon le précédent. */
  const seenAt = (idx: number) => { if (!veiled(idx)) return idx; const next = beside(idx, 1); return next < 0 ? beside(idx, -1) : next; };
  /** Référence d'un paragraphe pour le moteur, par rang dans son histoire
   *  (`p3`, `n1.p0`, `header1.p0`) ; `story`/`start` pour un paragraphe
   *  qu'un lot vient de créer. */
  function refIn(story: string, start: number, idx: number): string {
    return `${story ? `${story}.` : ""}p${idx - start}`;
  }
  /** Segments « d'un bloc » (figure, note, citation, équation) : une
   *  retouche qui les touche les prend en entier. */
  function expandWhole(idx: number, s: number, e: number): [number, number] {
    const p = model!.paragraphs[idx];
    if (!p) return [s, e];
    let off = 0;
    for (const g of p.segments) {
      const len = g.rev === "del" || g.rev === "moveFrom" ? 0 : cp(g.text);
      if (g.whole && len && off < e && s < off + len) { s = Math.min(s, off); e = Math.max(e, off + len); }
      off += len;
    }
    return [s, e];
  }

  // --------------------------------------------------------------- couleurs
  // Une teinte par auteur : soi, l'agent, puis trois teintes calmes pour les
  // relecteurs. Deux jeux : sur la page (--doc-*, papier blanc ou thème) et
  // dans la marge (--ui-*, toujours au thème de l'app).
  const colorCache = new Map<string, string>();
  function authorKey(name: string): string {
    if (!name) return "none";
    if (AGENT.test(name)) return "agent";
    if (name === author) return "me";
    if (!colorCache.has(name)) colorCache.set(name, `a${(colorCache.size % 3) + 1}`);
    return colorCache.get(name) as string;
  }
  /** Retouches de l'agent : le .docx porte le nom de l'utilisateur (voir `agentMarks`). */
  const proposer = (c: Change) => agentMarks[c.id] || "";
  const byAgent = (c: Change) => !!proposer(c) || AGENT.test(c.author);
  /** Qui montrer pour un suivi : l'agent qui l'a proposé, sinon son auteur. */
  const shownAuthor = (c: Change) => proposer(c) || c.author;
  const authorColor = (name: string) => `var(--doc-${authorKey(name)})`;
  const uiColor = (name: string) => `var(--ui-${authorKey(name)})`;
  // Les mêmes tables pour tout un rendu : refaites à chaque paragraphe, elles
  // prenaient plus d'une seconde à l'ouverture d'un long manuscrit.
  let changesOf: Change[] | undefined;
  let changesBy = new Map<number, Change>();
  let formatsBy = new Map<string, Change>();
  function changeById(): Map<number, Change> {
    const list = model?.changes || [];
    if (list !== changesOf) {
      changesOf = list;
      changesBy = new Map(list.map((c) => [c.id, c] as const));
      formatsBy = new Map();
      for (const c of list) if (c.kind === "format" && c.paragraph && !formatsBy.has(c.paragraph)) formatsBy.set(c.paragraph, c);
    }
    return changesBy;
  }
  // Un geste fait de plusieurs suivis se lit et se décide d'un coup ; le
  // moteur nomme son meneur (`group`) et décide les autres avec lui.
  /** Le nom du geste d'un suivi : « tableau », « image », « équation modifiée »… */
  const gestureName = (c: Change) => (c.group === undefined || c.kind === "format" ? "" : changeById().get(c.group)?.text || "");
  /** Rangées de tableau ajoutées ou barrées d'un geste, avec leur contenu. */
  const isRows = (c: Change) => c.group !== undefined && !!changeById().get(c.group)?.kind.startsWith("row-");
  /** Image ou équation posée, corrigée ou retirée, avec la ligne ouverte pour elle. */
  const isObject = (c: Change) => /^(image|équation( (modifi|supprim)ée)?)$/.test(gestureName(c));
  /** Figure, équation ou tableau déplacé : l'ancienne place et la nouvelle. */
  const isMove = (c: Change) => c.group !== undefined && c.kind !== "format" && !isRows(c) && !isObject(c);
  const isTableMove = (c: Change) => gestureName(c) === "tableau déplacé";
  /** Le suivi qui représente le geste de `id` : le sien, s'il est seul. */
  const headOf = (id: number) => changeById().get(id)?.group ?? id;
  /** Ce qu'un suivi apporte au dessin de ses paragraphes sans être dans leur
   *  texte : qui l'a proposé, s'il déplace une figure ou ouvre sa ligne. */
  let changesDrawn = new Map<number, string>();
  /** Note ce qui se dessine maintenant ; rend les suivis qui ne se dessinent plus pareil. */
  function changesRedrawn(): Set<number> {
    tintRows();
    const now = new Map<number, string>(), odd = new Set<number>();
    for (const c of model?.changes || []) {
      const face = `${c.kind} ${isMove(c)} ${isObject(c)} ${shownAuthor(c)}`, had = changesDrawn.get(c.id);
      if (had !== undefined && had !== face) odd.add(c.id);
      now.set(c.id, face);
    }
    changesDrawn = now;
    return odd;
  }

  /** Rangées de tableau ajoutées ou barrées, à la teinte de leur auteur. Une
   *  cellule fusionnée qui continue dans une rangée gardée reste nette. */
  let tinted: HTMLElement[] = [];
  function tintRows() {
    for (const td of tinted) td.classList.remove("d-rev");
    tinted = [];
    // Une version comparée a ses rangées venues ou parties sans suivi à elles.
    if (!model || !(peek || model.changes.some((c) => c.kind.startsWith("row-")))) return;
    // Un suivi peut en couvrir plusieurs : c'est la rangée qui dit le sien.
    const marks = new Map<Element, Change>();
    model.paragraphs.forEach((p, k) => {
      const rev = p.cell && tablesOf(p.story || "")[p.cell[0]]?.rows[p.cell[1]]?.rev;
      const c = rev === undefined ? undefined : changeById().get(rev), tr = c && byRank[k]?.closest("tr");
      if (tr) marks.set(tr, c);
    });
    for (const [tr, c] of marks) {
      const at = Tables.drawnOf(tr.closest("table")), r = at ? at.rows.indexOf(tr as HTMLTableRowElement) : -1;
      if (!at || r < 0) continue;
      (tr as HTMLElement).style.setProperty("--rev-color", authorColor(shownAuthor(c)));
      at.cells[r].forEach((td, k) => {
        const { r0, r1 } = Tables.areaOf(at.shape, r, k);
        if (at.rows.slice(r0, r1).some((x) => x && !marks.has(x))) return;
        td.classList.add("d-rev");
        tinted.push(td);
      });
    }
  }

  // ------------------------------------------------- paragraphe « virtuel »
  /** Segments du paragraphe affiché : les gestes en attente (frappe,
   *  effacement) y sont déjà, voir « gestes montrés d'avance ». */
  const virtualSegments = (idx: number): Seg[] => model!.paragraphs[idx].segments;
  const virtualLen = (idx: number) => virtualSegments(idx).reduce((n, s) => n + (s.rev === "del" || s.rev === "moveFrom" ? 0 : cp(s.text)), 0);
  const virtualText = (idx: number) => virtualSegments(idx).filter((s) => !(s.rev === "del" || s.rev === "moveFrom")).map((s) => s.text).join("");

  // ------------------------------------------------------------- équations
  // KaTeX (vendorisé avec la galerie) n'est chargé qu'une fois, et seulement
  // pour un document qui a des équations. Jusque-là, et si KaTeX refuse une
  // équation, la page montre son texte (puis son LaTeX) : rien ne manque.
  type Katex = {
    render(tex: string, el: HTMLElement, o: Record<string, unknown>): void;
    renderToString(tex: string, o: Record<string, unknown>): string;
  };
  let katexLib: Katex | null = null;
  let katexWait: Promise<Katex | null> | null = null;
  function loadKatex(): Promise<Katex | null> {
    if (katexWait) return katexWait;
    katexWait = new Promise((resolve) => {
      const ready = () => {
        // Toutes les polices de KaTeX avant la première mesure (elles viennent
        // du poste, 10 ms de plus que les quatre d'usage) : une police arrivée
        // après la coupe en pages la fausserait.
        const fonts = document.fonts ? Promise.all(Array.from(document.fonts, (f) => f.load().catch(() => f))) : Promise.resolve();
        const late = new Promise((r) => setTimeout(r, 1500));
        Promise.race([fonts, late]).then(() => {
          katexLib = ((window as unknown as { katex?: Katex }).katex) || null;
          resolve(katexLib);
        });
      };
      if ((window as unknown as { katex?: Katex }).katex) { ready(); return; }
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = "/.fig_thumbs/katex/katex.min.css";
      const css = new Promise((r) => { link.onload = link.onerror = () => r(0); });
      document.head.appendChild(link);
      const s = document.createElement("script");
      s.src = "/.fig_thumbs/katex/katex.min.js";
      s.onload = () => { css.then(ready); };
      s.onerror = () => resolve(null);
      document.head.appendChild(s);
    });
    return katexWait;
  }
  const hasMath = (m: Model) => m.paragraphs.some((p) => p.segments.some((s) => s.latex !== undefined))
    || (m.notes || []).some((n) => n.paragraphs.some((p) => p.segments.some((s) => s.latex !== undefined)));
  /** Virgule décimale (0,356) : à l'affichage seulement, sans l'espace de ponctuation de TeX. */
  const decimalComma = (latex: string) => latex.replace(/(\d),(?=\d)/g, "$1{,}");
  /** Où se dessine l'équation `node` : à côté de son numéro, quand elle en a un. */
  const eqBox = (node: HTMLElement) => node.querySelector<HTMLElement>(".eq-box") || node;
  /** Lignes d'une équation seule sur la sienne. Trop large pour sa colonne, elle passe à la suivante :
   *  KaTeX la coupe après un signe (+, =), Word avant, le signe va donc au début du morceau d'après. */
  function breakEq(node: HTMLElement) {
    node.classList.toggle("many", !!node.querySelector(".katex-html>.newline"));
    for (const el of Array.from(node.querySelectorAll<HTMLElement>(".katex-html>.base+.base"))) {
      const past = el.previousElementSibling!;
      let sign = past.lastElementChild;
      while (sign?.classList.contains("mspace")) sign = sign.previousElementSibling;
      if (!sign?.matches(".mbin,.mrel")) continue;
      const moved: Element[] = [];
      for (let x: Element | null = sign; x; x = x.nextElementSibling) moved.push(x);
      el.firstElementChild!.after(...moved);
    }
  }
  /** Dessine une équation dans `node` ; rend faux si KaTeX n'est pas (encore) là. */
  function drawEq(node: HTMLElement, latex: string, display: boolean): boolean {
    node.classList.remove("raw");
    if (!katexLib) return false;
    try {
      katexLib.render(decimalComma(latex), eqBox(node), { displayMode: display, throwOnError: true, output: "html", strict: "ignore" });
      if (display) breakEq(node);
    } catch {
      node.classList.add("raw");
      eqBox(node).textContent = latex;
    }
    return true;
  }
  /** Pose le numéro d'une équation contre la marge, ou l'en retire (`tag` vide). */
  function numberEq(node: HTMLElement, tag: string) {
    const had = node.querySelector<HTMLElement>(".eq-no");
    if ((had?.textContent || "") === tag) return;
    node.classList.toggle("num", !!tag);
    if (!tag) { node.replaceChildren(); return; }
    const no = had || document.createElement("span"), box = document.createElement("span");
    no.className = "eq-no";
    no.textContent = tag;
    if (had) return;
    box.className = "eq-box";
    node.replaceChildren(box, no);
  }
  /** Corps des équations, en part de celui du texte (`.chip.eq .katex`, docx_studio.css). */
  const MATH = 1.05;
  /** Donne à une équation dessinée la place que Word lui fait dans sa ligne
   *  (docx_spacing.ts). KaTeX la range en morceaux, là où une ligne peut se
   *  couper, et dit la hauteur et la profondeur de chacun. */
  function seatEq(node: HTMLElement, lay: Lay | undefined) {
    node.style.removeProperty("--under");
    if (!lay) return;
    const em = MATH * lay.base.size, alone = node.classList.contains("disp");
    const parts = Array.from(node.querySelectorAll<HTMLElement>(".katex-html>.base"), (el) => {
      const { height, verticalAlign } = (el.firstElementChild as HTMLElement).style, fall = -(parseFloat(verticalAlign) || 0) * em;
      return { el, rise: (parseFloat(height) || 0) * em - fall, fall };
    });
    if (!parts.length) return;
    if (alone) {
      // Chacune de ses lignes a la hauteur que veut Word. Chaque morceau la porte :
      // trop large, une ligne se coupe entre deux. Le blanc de la dernière est dessous (`--under`).
      while (parts.length) {
        const next = parts.findIndex((p, k) => k > 0 && p.el.previousElementSibling!.classList.contains("newline"));
        const row = parts.splice(0, next < 0 ? parts.length : next);
        const to = Spacing.mathOf(lay, Math.max(...row.map((p) => p.rise)), Math.max(...row.map((p) => p.fall)));
        for (const { el, rise, fall } of row) el.style.margin = `${finely(to.up - rise)} 0 ${finely(to.down - fall + to.blank)}`;
        node.style.setProperty("--under", finely(to.blank));
      }
      return;
    }
    // Au fil du texte, la ligne a déjà la place d'une équation simple.
    for (const { el, rise, fall } of parts) {
      const to = Spacing.mathOf(lay, rise, fall);
      if (to.up === rise || to.down === fall) el.style.margin = `${finely(to.up - rise)} 0 ${finely(to.down - fall + to.blank)}`;
    }
  }
  /** Dessine l'équation qu'on écrit : les numéros de son LaTeX disent à
   *  docx_equation.ts où est chaque signe. Rien d'autre n'y est permis. */
  function drawOpen(node: HTMLElement, marks: string, display: boolean, numbered: boolean): boolean {
    node.classList.remove("raw");
    numberEq(node, numbered ? eqTag() : "");
    katexLib?.render(marks, eqBox(node), {
      displayMode: display, throwOnError: false, errorColor: "currentColor", output: "html", strict: "ignore",
      trust: (c: { command: string }) => c.command === "\\htmlData" || c.command === "\\htmlClass",
    });
    if (display) breakEq(node);
    seatEq(node, lays.get(node.closest(".d-p")!));
    return !!katexLib;
  }
  /** Les équations dessinées avant l'arrivée de KaTeX, redessinées ; leur
   *  paragraphe repasse à la mise en page (hauteur mesurée après rendu). */
  function upgradeEquations() {
    if (!katexLib) return;
    holdPlace(true);
    const touched = new Set<number>();
    for (const el of Array.from(document.querySelectorAll<HTMLElement>(".chip.eq[data-wait]"))) {
      delete el.dataset.wait;
      eqBox(el).textContent = "";
      drawEq(el, el.dataset.latex || "", el.classList.contains("disp"));
      const p = el.closest(".d-p") as HTMLElement | null;
      if (p) seatEq(el, lays.get(p));
      if (p && p.dataset.idx !== undefined) touched.add(Number(p.dataset.idx));
    }
    for (const idx of touched) scheduleLines(idx);
    Equation.refresh();
    if (!linesFrame) restorePlace();
  }

  // ------------------------------------------------------------------ rendu
  /** Le texte d'un segment. Chaque tabulation y a son élément, qui porte sa largeur, et
   *  ce qui la suit le sien, pour se décaler avec elle (docx_tabs.ts). */
  function cutTabs(s: Seg): Node {
    if (!model!.page || !s.text.includes("\t")) return document.createTextNode(s.text);
    const out = document.createDocumentFragment();
    s.text.split(/(\t)/).forEach((t, k) => {
      if (!t) return;
      if (!k) { out.append(t); return; }
      const el = document.createElement("span");
      el.className = k % 2 ? "d-tb" : "d-ta";
      if (k % 2 && s.ptab) el.dataset.pt = [s.ptab.align, s.ptab.indent && "indent", s.ptab.leader].filter(Boolean).join(" ");
      el.textContent = t;
      out.append(el);
    });
    return out;
  }
  /** Texte d'un segment avec sa mise en forme (gras, italique…) ; `look` : ce que donne son paragraphe. */
  function styled(s: Seg, look: Look = {}, inner: Node = document.createTextNode(s.text)): Node {
    const wrap = (tag: string, cls = "") => { const w = document.createElement(tag); if (cls) w.className = cls; w.appendChild(inner); inner = w; return w; };
    if (s.b) wrap("b");
    if (s.i) wrap("i");
    // Retirés là où le style du paragraphe les donne.
    if (s.b === false) wrap("span", "d-nb");
    if (s.i === false) wrap("span", "d-ni");
    if (s.u) wrap("u");
    if (s.strike) wrap("s");
    if (s.sup) raise(wrap("sup"), s, look);
    if (s.sub) raise(wrap("sub"), s, look, -0.14);
    return inner;
  }
  /** Exposant ou indice : 0,65 fois le corps, au demi-point près, comme Word le dessine. Sa ligne n'en grandit pas (docx_studio.css).
   *  `bare` : hors d'un passage, il remonte de lui-même du reste de l'interligne (`--rise`). */
  function raise(el: HTMLElement, s: Seg, look: Look = {}, by = 0.33, bare = false) {
    const size = s.size || look.size;
    if (!size || !model!.page) return;
    const up = `calc(var(--pt) * ${Math.round(size * by * 100) / 100}`;
    el.style.fontSize = shU(Math.round(size * 1.3) / 2);
    el.style.verticalAlign = bare ? `${up} + var(--rise, 0px))` : `${up})`;
  }
  /** Le document demande-t-il le crénage à cette taille ? */
  const kerned = (from: number | undefined, size: number | undefined) => !!from && (size ?? 10) >= from;
  /** Les lettres se suivent comme chez Word : ni crénage ni ligature (docx_studio.css), sauf là où
   *  le document les demande. `given` : ce que reçoit déjà le passage de son paragraphe. */
  function dressLetters(st: CSSStyleDeclaration, l: { kern?: number; liga?: boolean; spacing?: number; size?: number }, given: Look = {}) {
    if (!model!.page) return;
    const kern = kerned(l.kern ?? given.kern, l.size ?? given.size);
    if (kern !== kerned(given.kern, given.size)) st.fontKerning = kern ? "normal" : "none";
    if (l.liga !== undefined && l.liga !== !!given.liga) st.fontVariantLigatures = l.liga ? "normal" : "none";
    if (l.spacing !== undefined && l.spacing !== (given.spacing || 0)) st.letterSpacing = shU(l.spacing);
  }
  // ------------------------------------------------ numéros et puces
  // Le numéro d'un élément de liste (`Para.num`, compté par la base) se
  // dessine devant le texte sans en faire partie : `::before`, que ni le
  // curseur, ni la sélection, ni la lecture du texte ne rencontrent.
  const pen = document.createElement("canvas").getContext("2d")!;
  const inkWidths = new Map<string, number>();
  /** Largeur de `text` dans cette police (au sens de `canvas`), pour un corps de 1, lettre à lettre : sans crénage. */
  function inkWidth(text: string, face: string): number {
    const key = `${face}|${text}`;
    let w = inkWidths.get(key);
    if (w === undefined) {
      pen.font = face;
      w = 0;
      for (const [c] of text.matchAll(/.\uFE0E?/gsu)) w += pen.measureText(c).width / 100;
      if (inkWidths.size > 4000) inkWidths.clear();
      inkWidths.set(key, w);
    }
    return w;
  }
  /** Pose le numéro d'un paragraphe à la place que Word lui donne, avec ceux
   *  qu'il a dans les vues Lecture et Original quand ils diffèrent. Rend vrai
   *  si le texte qui suit commence ailleurs. */
  function dressNum(el: HTMLElement, num: Num | undefined, look: Look): boolean {
    const st = el.style, was = st.getPropertyValue("--nw") + st.getPropertyValue("--nw-read") + st.getPropertyValue("--nw-orig");
    el.classList.toggle("d-num", !!num);
    for (const k of ["num", "read", "orig"]) delete el.dataset[k];
    for (const k of ["--nw", "--nx", "--nw-read", "--nx-read", "--nw-orig", "--nx-orig", "--n-font", "--n-size", "--n-b", "--n-i", "--n-caps", "--n-ink"]) st.removeProperty(k);
    if (num) {
      const font = num.font || look.font || "", size = num.size || look.size || 10, base = lays.get(el)?.base;
      const face = `${num.i ?? look.i ? "italic " : ""}${num.b ?? look.b ? "bold " : ""}100px ${font ? `"${font}", ` : ""}"Times New Roman", serif`;
      const put = (key: "num" | "read" | "orig", label: string, end: string) => {
        // Un symbole reste à l'encre du texte, jamais un émoji en couleur.
        const shown = ((num.caps ?? look.caps) ? label.toUpperCase() : label).replace(/\p{Extended_Pictographic}/gu, "$&\uFE0E");
        el.dataset[key] = shown;
        const { back, room } = Tabs.numSpot(num, look, inkWidth(shown, face) * size, inkWidth(" ", face) * size, model!.compat?.tab);
        st.setProperty(`--nw${end}`, shU(Math.round(room * 100) / 100));
        if (back) st.setProperty(`--nx${end}`, shU(-Math.round(back * 100) / 100));
      };
      put("num", num.label, "");
      if (num.read !== undefined) put("read", num.read, "-read");
      if (num.original !== undefined) put("orig", num.original, "-orig");
      if (base ? font !== base.font : num.font) st.setProperty("--n-font", Spacing.stack(font));
      if (base ? size !== base.size : num.size) st.setProperty("--n-size", shU(size));
      if (num.b !== undefined) st.setProperty("--n-b", num.b ? "bold" : "normal");
      if (num.i !== undefined) st.setProperty("--n-i", num.i ? "italic" : "normal");
      if (num.caps !== undefined) st.setProperty("--n-caps", num.caps ? "uppercase" : "none");
      if (num.color && num.color !== "000000") st.setProperty("--n-ink", `#${num.color}`);
      // Sans les feuilles de Word, le retrait se règle au niveau (docx_studio.css).
      if (!model!.page) st.setProperty("--nl", String(num.level + 1));
    }
    return was !== st.getPropertyValue("--nw") + st.getPropertyValue("--nw-read") + st.getPropertyValue("--nw-orig");
  }

  // ------------------------------------------- zones de texte et formes
  // Word laisse poser sur la page des zones de texte, des traits et des
  // formes ancrés à un paragraphe : un élève y écrit ses valeurs par-dessus
  // le schéma d'un exemple. La base les lit (`Para.shapes`) ; ici on les
  // pose à leur place, en points du document, sans les rendre modifiables
  // (elles se retouchent dans Word) et sans qu'elles comptent dans le texte.
  const SVG_NS = "http://www.w3.org/2000/svg";
  const shU = (v: number) => (model!.page ? `calc(var(--pt) * ${v})` : `${v}pt`);
  const shFloats = (sh: Shape) => sh.wrap === "front" || sh.wrap === "behind";
  /** Paragraphe d'une zone de texte, avec l'apparence résolue par la base. */
  function shapeText(t: ShapeText, last: boolean): HTMLElement {
    const el = document.createElement("span");
    el.className = "sh-p";
    const l = t.look || {};
    const st = el.style;
    const lay = model!.page ? Spacing.layOf(t.runs, l) : undefined;
    if (lay) dressLines(el, lay);
    else {
      if (l.font) st.fontFamily = Spacing.stack(l.font);
      if (l.size) st.fontSize = shU(l.size);
    }
    if (l.b) st.fontWeight = "bold";
    if (l.i) st.fontStyle = "italic";
    if (l.caps) st.textTransform = "uppercase";
    if (l.color && l.color !== "000000") st.color = `#${l.color}`;
    dressLetters(st, l);
    if (l.before) st.paddingTop = shU(l.before);
    // L'espace après le dernier paragraphe ne compte pas dans la zone.
    if (l.after && !last) st.paddingBottom = shU(l.after);
    if (l.left) st.paddingLeft = shU(l.left);
    if (l.right) st.paddingRight = shU(l.right);
    if (l.first) st.textIndent = shU(l.first);
    if (l.align && l.align !== "left") el.classList.add(`a-${l.align}`);
    dressNum(el, t.num, l);
    for (const r of t.runs) {
      const span = document.createElement("span");
      span.appendChild(styled(r as Seg, l));
      dressFace(span, r as Seg, l, lay);
      if (r.color) span.style.color = `#${r.color}`;
      if (r.highlight && r.highlight !== "white" && r.highlight !== "black") span.style.backgroundColor = HIGHLIGHT[r.highlight] || `color-mix(in srgb, ${r.highlight} 40%, transparent)`;
      el.appendChild(span);
    }
    if (!t.runs.length) el.appendChild(hollow());
    return el;
  }
  /** Une pièce d'un dessin : son fond, son trait, son tracé, son texte. */
  function shapePart(p: Para, part: ShapePart, solo: boolean): HTMLElement {
    const el = document.createElement("span");
    el.className = `sh-part v-${part.valign || "top"}`;
    const st = el.style;
    const hasText = !!(part.text && part.text.length);
    if (!solo) { st.left = shU(part.x); st.top = shU(part.y); }
    st.width = shU(part.w);
    // Une zone trop basse pour son texte s'allonge : rien n'est caché.
    if (hasText) st.minHeight = shU(part.h);
    else st.height = shU(part.h);
    if (part.rot) st.transform = `rotate(${part.rot}deg)`;
    const lineW = `max(1px, ${shU(part.line_w || 0.75)})`;
    if (part.geom === "path") {
      // Tracé en points : le dessin suit l'échelle de la page. Un trait
      // horizontal ou vertical n'a pas d'épaisseur : son cadre en garde un point.
      const w = Math.max(part.w, 1), h = Math.max(part.h, 1);
      const svg = document.createElementNS(SVG_NS, "svg");
      svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
      svg.setAttribute("preserveAspectRatio", "none");
      svg.style.width = shU(w);
      svg.style.height = shU(h);
      const path = (d: string, fill: string | undefined, stroke: boolean) => {
        const el = document.createElementNS(SVG_NS, "path");
        el.setAttribute("d", d);
        el.setAttribute("fill", fill ? `#${fill}` : "none");
        if (stroke && part.line) {
          el.setAttribute("stroke", `#${part.line}`);
          el.setAttribute("stroke-width", String(part.line_w || 0.75));
          const lw = part.line_w || 0.75;
          if (part.dash) el.setAttribute("stroke-dasharray", part.dash === "dot" ? `${lw} ${lw * 2}` : part.dash === "dashdot" ? `${lw * 4} ${lw * 2} ${lw} ${lw * 2}` : `${lw * 4} ${lw * 3}`);
        }
        svg.appendChild(el);
      };
      if (part.d) path(part.d, part.fill, true);
      if (part.heads && part.line) path(part.heads, part.line, false);
      el.appendChild(svg);
    } else if (part.geom === "image" && part.media) {
      const img = document.createElement("img");
      const size = `&size=${Math.round(part.w / 0.75)}x${Math.round(part.h / 0.75)}`;
      img.src = mediaUrl(p, part.media, size);
      img.alt = "";
      img.draggable = false;
      el.appendChild(img);
    } else {
      if (part.fill) st.backgroundColor = `#${part.fill}`;
      if (part.line) {
        st.borderWidth = lineW;
        st.borderColor = `#${part.line}`;
        st.borderStyle = part.dash === "dot" ? "dotted" : part.dash ? "dashed" : "solid";
      }
      if (part.geom === "ellipse") st.borderRadius = "50%";
      else if (part.geom === "round") st.borderRadius = shU(Math.min(part.w, part.h) / 6);
    }
    if (hasText) {
      // Encre : sur un fond, celle du document (noire sur une zone blanche,
      // même quand la page suit le thème sombre) ; sans fond, celle de la page.
      const ink = part.ink && part.ink !== "000000" ? `#${part.ink}` : part.fill ? "var(--doc-ink)" : "";
      if (ink) st.setProperty("--sh-ink", ink);
      const [l, t, r, b] = part.inset || [7.2, 3.6, 7.2, 3.6];
      st.padding = `${shU(t)} ${shU(r)} ${shU(b)} ${shU(l)}`;
      part.text!.forEach((t, k) => el.appendChild(shapeText(t, k === part.text!.length - 1)));
    }
    return el;
  }
  /** Le dessin entier : flottant (posé à sa place sur le paragraphe) ou dans le fil du texte. */
  function renderShape(p: Para, sh: Shape, idx: number): HTMLElement {
    const el = document.createElement("span");
    const solo = sh.parts.length === 1;
    el.className = "d-sh" + (solo ? " solo" : "");
    el.contentEditable = "false";
    const st = el.style;
    st.width = shU(sh.w);
    if (solo && sh.parts[0].text && sh.parts[0].text.length) st.minHeight = shU(sh.h);
    else st.height = shU(sh.h);
    if (shFloats(sh)) {
      el.classList.add("shf");
      if (sh.wrap === "behind") el.classList.add("bh");
      if (sh.align === "center") st.left = `calc(50% - ${shU(sh.w / 2)})`;
      else if (sh.align === "right") st.right = "0";
      else st.left = shU(sh.x);
      if (sh.page_y) el.dataset.py = String(sh.y);
      // Mesuré depuis le haut du paragraphe, comme Word : son espace avant compte.
      st.top = shU(sh.page_y ? 0 : sh.y);
    } else {
      el.title = "Zone de texte ou forme : à modifier dans Word";
      const colW = model!.page ? colOf(pageFor(idx)) : 0;
      if (sh.wrap === "square") el.classList.add(colW && sh.x + sh.w / 2 > colW / 2 ? "wr" : "wl");
      else if (sh.wrap === "topAndBottom") { el.classList.add("blk"); st.marginLeft = shU(Math.max(0, sh.x)); }
    }
    for (const part of sh.parts) el.appendChild(shapePart(p, part, solo));
    return el;
  }
  /** Dessins ancrés à la page : leur hauteur se compte depuis le haut de la
   *  feuille où tombe leur paragraphe, connue après la coupe en feuilles. */
  function placePageShapes(roots: Iterable<HTMLElement>) {
    const found: [HTMLElement, number][] = [];
    for (const root of roots) for (const el of Array.from(root.querySelectorAll<HTMLElement>(".d-zone.pinned .fl[data-py],.d-sh[data-py]"))) {
      const host = el.parentElement;
      if (host) found.push([el, (host.getBoundingClientRect().top - paper.getBoundingClientRect().top) / kNow()]);
    }
    for (const [el, top] of found) {
      const sheet = leafAt(top).top;
      const y = `${sheet + Number(el.dataset.py) * ptPx - top}px`;
      if (el.classList.contains("fl")) lower(el, sheet - top);
      else if (el.style.top !== y) el.style.top = y;
    }
  }

  /** Le texte contourne-t-il cet objet, d'un côté ou des deux, ou au-dessus et au-dessous ? */
  const wraps = (f: Float | undefined) => f?.wrap === "square" || f?.wrap === "topAndBottom";
  /** Pose un objet à sa place, hors du fil du texte ; `wide` : sa largeur, en
   *  points. Ce qui l'entoure s'écarte à la mise en page (docx_wrap.ts). */
  function seatFloat(el: HTMLElement, f: Float, wide: number) {
    const st = el.style;
    st.right = f.align === "right" ? "0" : "";
    st.left = f.align === "center" ? `calc(50% - ${shU(wide / 2)})` : f.align === "right" ? "" : shU(f.align ? 0 : f.x);
    st.setProperty("--y", shU(f.y));
    el.dataset.y = String(f.y);
    if (f.page_y) el.dataset.py = String(f.y); else delete el.dataset.py;
    el.classList.toggle("bh", f.wrap === "behind");
    if (!wraps(f)) return;
    el.classList.add("d-wr");
    el.dataset.wrap = f.wrap;
    el.dataset.gap = f.gap.join(" ");
    if (f.side) el.dataset.side = f.side;
  }
  /** Descend un objet, ou ce qui lui garde sa place, de `g` px sous ce que dit le document. Vrai s'il a bougé. */
  function lower(el: HTMLElement, g: number): boolean {
    const now = parseFloat(el.style.getPropertyValue("--g")) || 0;
    if (Math.abs(now - g) < 0.004) return false;
    if (g) el.style.setProperty("--g", `${g.toFixed(3)}px`); else el.style.removeProperty("--g");
    return true;
  }
  /** Figure et sa légende, à côté du texte : une boîte sans hauteur, devant le paragraphe qu'elles longent. */
  function renderFrame(f: Float): HTMLElement {
    const el = document.createElement("div"), box = document.createElement("div");
    el.className = "d-fr";
    box.className = "d-fb";
    if (f.w) box.style.width = shU(f.w);
    seatFloat(box, f, f.w || 0);
    el.appendChild(box);
    return el;
  }

  // ------------------------------------------------ hauteur des lignes
  type Lay = import("./docx_spacing").DocxLay;
  /** Lignes de chaque paragraphe dessiné à l'échelle de la page (docx_spacing.ts), en points. */
  const lays = new WeakMap<Element, Lay>();
  const finely = (v: number) => shU(Math.round(v * 10000) / 10000);
  /** Pose un interligne, et la place des lettres dedans (docx_studio.css). */
  function pitch(el: HTMLElement, { lh, sit }: import("./docx_spacing").DocxLead) {
    el.style.setProperty("--lh", finely(lh));
    if (sit) el.style.setProperty("--sit", finely(Math.abs(sit)));
    if (sit < 0) el.classList.add("d-dn");
  }
  /** Pose sur un paragraphe sa police et son interligne. */
  function dressLines(el: HTMLElement, lay: Lay) {
    lays.set(el, lay);
    el.classList.add("lk");
    el.style.fontFamily = Spacing.stack(lay.base.font);
    el.style.fontSize = shU(lay.base.size);
    pitch(el, lay);
  }
  /** Espaces que montrent les paragraphes dans la vue courante, en points :
   *  avant et après chacun, à la suite (docx_spacing.ts). */
  let spaces: Float64Array = new Float64Array(0);
  /** Recompte les espaces de `m`, en entier ou autour d'une retouche ; rend ceux d'avant. */
  function countSpaces(m: Model, edit?: { at: number; to: number; end: number }): Float64Array {
    const had = spaces, hidden = (k: number) => veiled(k, m);
    spaces = edit ? Spacing.spacesNear(had, m.paragraphs, hidden, m.compat?.sums, edit) : Spacing.spacesOf(m.paragraphs, hidden, m.compat?.sums);
    return had;
  }
  /** Pose sur un paragraphe ses espaces, en remplissage : ils se mesurent avec lui. */
  function dressSpace(el: HTMLElement, idx: number) {
    const [before, after] = [spaces[2 * idx], spaces[2 * idx + 1]];
    el.style.paddingTop = before ? finely(before) : "";
    el.style.paddingBottom = after ? finely(after) : "";
  }
  /** Les paragraphes dessinés dont un voisin a changé : leur espace seul se
   *  refait. `from` : leur rang quand `had` a été compté, s'il a changé ; −1 : dessinés depuis. */
  function respace(had: Float64Array, from?: readonly number[]): number[] {
    const out: number[] = [];
    if (had !== spaces) for (let k = 0; k < byRank.length; k++) {
      const q = from ? from[k] : k;
      if (!(q >= 0) || (had[2 * q] === spaces[2 * k] && had[2 * q + 1] === spaces[2 * k + 1]) || !lays.has(byRank[k])) continue;
      dressSpace(byRank[k], k);
      out.push(k);
    }
    return out;
  }
  /** Ce qui tient la ligne d'un paragraphe sans rien à lire, et le curseur. */
  function hollow(): HTMLElement {
    const el = document.createElement("span");
    el.className = "d-nil";
    el.appendChild(document.createElement("br"));
    return el;
  }
  /** Police, taille et lettres d'un passage, là où elles ne sont pas celles du
   *  paragraphe (`look`, et `lay` à l'échelle de la page). Une autre police a
   *  son propre interligne. */
  function dressFace(el: HTMLElement, s: Seg, look: Look = {}, lay?: Lay) {
    const st = el.style;
    if (lay) {
      const body = Spacing.bodyOf(s, look), { base } = lay;
      if (body.font !== base.font) st.fontFamily = Spacing.stack(body.font);
      if (body.size !== base.size) st.fontSize = shU(body.size);
      if (!Spacing.sameBody(body, base)) {
        st.lineHeight = "0";
        const tall = s.kind === "object" ? null : Spacing.tallOf(body, base, look, s.text);
        if (tall) {
          // Ses lettres restent sur la ligne de base des autres, avec leur fond
          // et leur trait ; dedans, une boîte fait la hauteur, une autre y remet le texte.
          const low = document.createElement("span"), high = document.createElement("span");
          low.className = "d-lo";
          high.className = "d-hi";
          pitch(low, tall);
          high.append(...Array.from(el.childNodes));
          low.appendChild(high);
          el.appendChild(low);
        }
      }
    } else {
      if (s.font) st.fontFamily = Spacing.stack(s.font);
      if (s.size) st.fontSize = `${s.size}pt`;
    }
    dressLetters(st, s, look);
  }
  const rgb = (hex: string) => [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  /** Couleur franche : ni noir, ni gris, ni presque. */
  const vivid = (hex: string) => Math.max(...rgb(hex)) - Math.min(...rgb(hex)) > 48;
  /** Presque noir : se lit comme l'encre de la page. */
  const blackish = (hex: string) => hex === "auto" || Math.max(...rgb(hex)) < 72;
  /** Couleur que le document donne à un passage. Le noir est l'encre de la page, qui s'éclaircit dans un thème sombre. */
  function dressInk(el: HTMLElement, s: Seg) {
    if (!s.color) return;
    if (s.color === "auto" || s.color === "000000") { el.classList.add("d-auto"); return; }
    el.classList.add("d-ink");
    if (vivid(s.color)) el.classList.add("d-vif");
    else if (blackish(s.color)) el.classList.add("d-noir");
    el.style.setProperty("--ink", `#${s.color}`);
  }

  /** Adresse d'une image : elle nomme l'histoire (corps, note, en-tête), pas
   *  le rang du paragraphe, qu'une Entrée décale. L'image reste la même. */
  const mediaUrl = (p: Para, rel: string, more: string) => `/docx/media?path=${enc(PATH)}&para=${enc(p.story ? `${p.story}.p0` : "p0")}&rel=${enc(rel)}${more}`;
  /** L'image que montre un morceau : recadrée comme dans Word (le serveur ne rend
   *  que la zone gardée), et à la taille de son cadre, où se dessine un graphique d'Excel. */
  function pictureUrl(p: Para, s: { media?: string; crop?: number[]; width?: number; height?: number }): string {
    const sized = s.width && s.height;
    return mediaUrl(p, s.media!, (s.crop && sized ? `&crop=${s.crop.join(",")}` : "") + (sized ? `&size=${s.width}x${s.height}` : ""));
  }
  /** Image vide d'un pixel, le temps que la vraie soit utile. */
  const BLANK = "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==";
  /** Charge les figures d'un endroit qu'on va voir. */
  function loadFigures(root: ParentNode) {
    for (const img of Array.from(root.querySelectorAll<HTMLImageElement>("img[data-src]"))) { img.src = img.dataset.src!; delete img.dataset.src; }
  }
  /** Une figure déjà chargée garde son image quand on redessine son
   *  paragraphe : une neuve clignoterait le temps de se décoder. */
  function keepFigures(olds: Element[], next: ParentNode) {
    const fresh = Array.from(next.querySelectorAll<HTMLImageElement>("img[data-src]"));
    if (!fresh.length) return;
    const had = new Map<string, HTMLImageElement>();
    for (const o of olds) for (const img of Array.from(o.querySelectorAll<HTMLImageElement>("img:not([data-src])"))) had.set(img.getAttribute("src") || "", img);
    for (const img of fresh) {
      const src = img.dataset.src!, old = had.get(src);
      if (!old) continue;
      had.delete(src);
      old.style.cssText = img.style.cssText;
      old.alt = img.alt;
      img.replaceWith(old);
    }
  }
  /** Rien à lire à côté de l'image `k`, jusqu'aux deux bouts de sa ligne : du blanc, d'autres images. */
  function lonely(segs: Seg[], k: number): boolean {
    for (const way of [-1, 1]) for (let i = k + way; segs[i]; i += way) {
      const { kind, media, text } = segs[i], near = way > 0 ? text.split("\n")[0] : text.slice(text.lastIndexOf("\n") + 1);
      if (kind === "object" ? !media : /\S/.test(near)) return false;
      if (text.includes("\n")) break;
    }
    return true;
  }
  function renderPara(idx: number): HTMLElement {
    const p = model!.paragraphs[idx], segs = virtualSegments(idx);
    const el = document.createElement("p");
    el.className = "d-p";
    el.dataset.idx = String(idx);
    const lay = p.look && model!.page ? Spacing.layOf(segs, p.look, p.mark) : undefined;
    if (lay) { dressLines(el, lay); applyLook(el, p.look!); dressSpace(el, idx); el.classList.toggle("d-thin", thin(idx)); }
    else if (p.heading !== undefined && p.heading !== null) el.classList.add(`h${Math.min(p.heading, 3)}`);
    if (p.align && p.align !== "left") el.classList.add(`a-${p.align}`);
    if (p.num) dressNum(el, p.num, p.look || {});
    const changes = changeById();
    const mark = p.mark_change !== undefined ? changes.get(p.mark_change) : undefined;
    let changed = mark;
    // Un objet ajouté ou barré se voit lui-même : pas de ¶ pour sa ligne.
    if (mark && !isObject(mark)) {
      // Entre deux versions, un paragraphe parti en entier porte sa marque aussi.
      el.classList.add(mark.kind === "paragraph-del" || (p.no_read && /^(del|edit)$/.test(mark.kind)) ? "mark-del" : "mark-ins");
      el.dataset.ch = String(mark.id);
    }
    el.classList.toggle("no-read", !!p.no_read);
    el.classList.toggle("no-original", !!p.no_original);
    if (p.pend_mark) {
      el.classList.remove("mark-del", "mark-ins");
      el.classList.add(p.pend_mark === "del" ? "mark-del" : "mark-ins", "changed");
      el.style.setProperty("--rev-color", authorColor(author));
    }
    let off = 0;
    let any = false;
    /** Images hors du fil du texte, et le rang de chaque image du paragraphe. */
    const late: [HTMLElement, number][] = [];
    let figs = 0;
    // Dessins sans objet à eux dans le texte : flottants (posés en fin de
    // paragraphe, hors du fil) ou dans le fil, devant le segment d'ancrage.
    const shapes = p.shapes || [];
    const owned = new Set(segs.map((s) => s.shape).filter((k) => k !== undefined));
    const inFlow = (from: number, to: number) => {
      shapes.forEach((sh, k) => {
        if (owned.has(k) || shFloats(sh)) return;
        const at = sh.seg ?? segs.length;
        if (at < from || at >= to) return;
        const node = renderShape(p, sh, idx);
        node.dataset.off = String(off);
        node.dataset.len = "0";
        node.dataset.chip = "1";
        el.appendChild(node);
        any = true;
      });
    };
    for (const [si, s] of segs.entries()) {
      inFlow(si, si + 1);
      const removed = s.rev === "del" || s.rev === "moveFrom";
      const len = removed ? 0 : cp(s.text);
      let node: HTMLElement;
      const chip = s.kind === "field" || s.kind === "object";
      if (chip) {
        node = document.createElement("span");
        const label = s.label || "";
        const isNote = label === "note" || label === "note de fin";
        node.className = "chip" + (s.kind === "object" ? (isNote ? " note" : s.media ? " fig" : s.latex !== undefined ? " eq" : " obj") : "");
        if (s.latex !== undefined) {
          // Équation : KaTeX d'après son LaTeX, à la taille et à l'encre de la page.
          if (s.display) node.classList.add("disp");
          if (s.tag) numberEq(node, s.tag);
          node.dataset.latex = s.latex;
          if (drawEq(node, s.latex, !!s.display)) seatEq(node, lay);
          else {
            eqBox(node).textContent = (!s.tag && s.text) || s.latex;
            node.dataset.wait = "1";
            void loadKatex().then(upgradeEquations);
          }
        } else if (s.media) {
          const img = document.createElement("img");
          const src = pictureUrl(p, s);
          img.decoding = "async";
          // Une figure loin de la vue attend son tour : sa place est réservée, `loadFigures` la charge en approchant.
          if (model!.page && s.width && s.height) { img.src = BLANK; img.dataset.src = src; } else img.src = src;
          img.alt = s.alt || "Figure";
          img.draggable = false;
          if (s.width) img.style.width = model!.page ? `calc(var(--pt) * ${s.width * 0.75})` : `${s.width}px`;
          // Hauteur réservée avant le chargement : sans elle, la coupure en pages se ferait sur une image vide.
          if (s.width && s.height) img.style.aspectRatio = `${s.width} / ${s.height}`;
          node.appendChild(img);
          // Seule sur sa ligne, elle en touche le bas, au blanc de l'interligne
          // près ; dans du texte, elle se pose sur la ligne de base, comme une lettre.
          if (lay && !s.float && lonely(segs, si)) {
            node.classList.add("lone");
            if (lay.high > lay.need) node.style.marginBottom = finely(lay.high - lay.need);
          }
          node.dataset.fig = String(figs++);
          if (s.float && model!.page) { node.classList.add("fl"); seatFloat(node, s.float, (s.width || 0) * 0.75); late.push([node, s.float.z || 0]); }
        } else if (s.shape !== undefined && shapes[s.shape]) {
          // Dessin d'un vieux Word (VML) : l'objet garde sa place dans le
          // texte ; flottant, il n'y laisse qu'une ancre sans largeur.
          const sh = shapes[s.shape];
          node.className = "chip sh";
          if (shFloats(sh)) { node.classList.add("anc"); node.textContent = "\u200B"; }
          else node.appendChild(renderShape(p, sh, idx));
        } else if (s.kind === "field" && s.text) {
          // Résultat de champ (citation, bibliographie, table des matières) :
          // texte mis en forme qui passe à la ligne comme le reste, mais non modifiable.
          node.classList.add(label === "zotero-bibliographie" || label === "toc" ? "flow" : "fld");
          if (s.cite) { node.classList.add("cite"); node.dataset.cite = s.cite; }
          if (label === "zotero-bibliographie") node.classList.add("bibl");
          node.appendChild(styled(s, p.look, cutTabs(s)));
          dressFace(node, s, p.look, lay);
          dressInk(node, s);
        } else {
          if (isNote) { dressFace(node, s, p.look, lay); raise(node, s, p.look, 0.33, true); }
          node.textContent = isNote && s.number ? String(s.number) : s.text || (label === "image" ? "[figure]" : label === "équation" ? "[équation]" : `[${label || "objet"}]`);
        }
        node.contentEditable = "false";
        if (s.latex !== undefined) {
          node.setAttribute("role", "button");
          node.setAttribute("aria-haspopup", "dialog");
          node.setAttribute("aria-label", `Équation${s.tag ? ` ${s.tag}` : ""} : ${s.latex}`);
        } else if (s.shape !== undefined && shapes[s.shape]) {
          node.title = "Zone de texte ou forme : à modifier dans Word";
        } else node.title = s.kind === "field" ? (s.cite ? "Citation Zotero : clic pour la modifier" : label === "zotero-bibliographie" ? "Bibliographie Zotero : clic pour l'actualiser ou changer de style" : label.startsWith("zotero") ? "Citation Zotero" : s.refers || label === "toc" ? "" : label === "seq" && p.legend?.label ? "Numéro automatique : clic pour régler la légende" : `Champ ${label}`) : isNote ? (label === "note" ? "Note de bas de page" : "Note de fin")
            // Une figure n'a pas de bulle : grande comme elle est, la sienne couvrirait son propre menu. Son texte de remplacement est dans l'image.
            : s.media ? "" : label;
      } else {
        node = document.createElement("span");
        node.appendChild(styled(s, p.look, cutTabs(s)));
        dressFace(node, s, p.look, lay);
        dressInk(node, s);
        if (s.highlight && s.highlight !== "white" && s.highlight !== "black") node.style.backgroundColor = HIGHLIGHT[s.highlight] || `color-mix(in srgb, ${s.highlight} 40%, transparent)`;
      }
      node.dataset.off = String(off);
      node.dataset.len = String(len);
      if (chip) node.dataset.chip = "1";
      if (s.kind === "field") node.dataset.field = s.label || "";
      if (s.refers) {
        node.dataset.refers = s.refers.toLowerCase();
        node.classList.toggle("lost", Captions.lost(s.refers));
      }
      if (s.link) {
        // Une ligne de table le dit d'elle-même (docx_toc.ts).
        const tip = s.label === "toc" ? "" : linkTip(s.link);
        node.dataset.link = s.link;
        if (tip) node.title = node.title ? `${node.title}\n${tip}` : tip;
      }
      if (s.ghost && s.change === undefined) {
        // Sans suivi, ce qu'on tape a tout de suite l'air du texte autour.
        if (s.rev) {
          node.classList.add("ins", "pending");
          node.style.setProperty("--rev-color", authorColor(author));
        }
      } else if (s.gdel) {
        node.classList.add("del", "pending");
        node.style.setProperty("--rev-color", authorColor(author));
      } else if (s.rev && s.change !== undefined) {
        const c = changes.get(s.change);
        node.classList.add(removed ? "del" : "ins");
        node.classList.toggle("no-original", !!s.no_original);
        node.dataset.ch = String(s.change);
        node.style.setProperty("--rev-color", authorColor(c ? shownAuthor(c) : ""));
        // Ancienne place d'une figure déplacée : réduite, la nouvelle se lit d'abord.
        if (removed && s.media && c && isMove(c) && !isTableMove(c)) el.classList.add("fg-old");
        changed = changed || c;
      }
      if (s.kind === "break" && s.label === "page") node.classList.add("pbr");
      if (removed) { node.contentEditable = "false"; node.dataset.del = "1"; }
      if (s.comments && s.comments.length) {
        node.classList.add("cmt");
        node.dataset.c = s.comments.join(" ");
      }
      off += len;
      if (node.classList.contains("fl")) continue;
      el.appendChild(node);
      if (s.text) any = true;
    }
    // Mise en forme suivie : liseré seulement, pas de carte par segment.
    if (!changed) {
      const fmt = formatsBy.get(p.id);
      if (fmt) changed = fmt;
    }
    if (changed) {
      el.classList.add("changed");
      el.style.setProperty("--rev-color", authorColor(shownAuthor(changed)));
    }
    // Le blanc où la ligne se coupe pend dans la marge, avec son trait ou son
    // fond : on le coupe au bord du texte, à un débord d'italique près. Une
    // figure ou une équation plus large que la page garde son débord.
    if (!shapes.length && segs.some((s) => s.rev || s.gdel || s.u || s.strike || s.highlight || s.comments?.length) && !segs.some((s) => s.media || s.latex !== undefined || s.shape !== undefined)) {
      el.classList.add("d-trim");
      if (p.look?.i || segs.some((s) => s.i)) el.classList.add("d-lean");
    }
    inFlow(segs.length, Infinity);
    // Le ¶ suivi se lit au bout de l'équation qui finit le paragraphe : après elle, il ouvrirait une ligne.
    if (/\bmark-/.test(el.className) && el.lastElementChild?.classList.contains("disp")) {
      el.classList.add("d-eqend");
      el.lastElementChild.classList.add("end");
    }
    // Une légende qu'on vient de poser attend ses mots.
    if (p.legend?.auto && p.legend.kind !== "equation" && peek === null && off <= p.legend.text && !segs.some((s) => s.rev === "del" || s.rev === "moveFrom" || s.gdel) && AtelierDocxCaptions.named(model!, idx)) el.classList.add("d-hint");
    if (!any) {
      el.appendChild(hollow());
      // Vide, sa ligne (et le curseur) ont la police et la taille de sa marque.
      if (p.mark && !lay) dressFace(el, p.mark, p.look);
    }
    // Images et dessins flottants : après le texte, dans l'ordre d'empilement de Word.
    for (const [node] of late.sort((a, b) => a[1] - b[1])) el.appendChild(node);
    const floating = shapes.filter(shFloats).sort((a, b) => a.z - b.z);
    for (const sh of floating) el.appendChild(renderShape(p, sh, idx));
    if (model!.page && segs.some((s) => s.text.includes("\t"))) el.dataset.tabs = JSON.stringify(tabRule(p));
    el.dataset.len = String(off);
    return el;
  }

  /** Un bloc dessiné, prêt à ranger, et ce qu'il compte de lignes à peu près.
   *  `reach` : de son haut, combien de lignes tient un objet que le texte
   *  contourne ; `rises`, il monte à côté du bloc d'avant. */
  type Drawn = { el: HTMLElement; lines: number; reach: number; rises: boolean };
  const roughLines = (p: Para) => p.segments.reduce((n, g) => n + (g.float ? 0 : g.media ? (g.height || 200) / 20 : g.text.length / 90), 1);
  /** Objets que contourne le texte de `p` : du haut du paragraphe, leur haut et leur bas (points). */
  const roughBands = (p: Para) => [
    ...p.segments.flatMap((g) => (wraps(g.float) ? [[g.float!.y, g.float!.y + (g.height || 200) * 0.75 + g.float!.gap[2]]] : [])),
    ...(p.shapes || []).flatMap((sh) => (sh.wrap === "square" && !shFloats(sh) ? [[sh.y, sh.y + sh.h]] : [])),
  ];
  /** Dessine les paragraphes [from, to) du corps ; chacun se range dans `into`, à son rang. */
  function drawBody(from: number, to: number, into: HTMLElement[]): Drawn[] {
    const out: Drawn[] = [];
    const shapes = from < to ? tablesOf(storyAt(from)) : [];
    let table: HTMLTableElement | null = null, row: HTMLTableRowElement | null = null, cell: HTMLTableCellElement | null = null;
    let rows: HTMLTableRowElement[] = [], cells: HTMLTableCellElement[][] = [];
    let tIdx = -1, rIdx = -1, cIdx = -1;
    let frame: HTMLElement | null = null, framed = "";
    /** Le tableau dessiné prend la forme que lui donne le document. */
    const close = () => {
      if (table && shapes[tIdx]) { Tables.dress(table, shapes[tIdx], rows, cells); Tables.respan(table, hides()); }
      table = null;
    };
    for (let idx = from; idx < to; idx++) {
      const p = model!.paragraphs[idx], el = (into[idx] = renderPara(idx));
      const f = model!.page ? AtelierDocxModel.frameOf(p) : "";
      if (f) {
        close();
        if (f !== framed) { frame = renderFrame(p.frame!); out.push({ el: frame, lines: 0, reach: Math.max(0, p.frame!.y) / 13, rises: p.frame!.y < 0 }); }
        frame!.firstElementChild!.appendChild(el);
        out[out.length - 1].reach += 1 + roughLines(p);
        framed = f;
        continue;
      }
      framed = "";
      if (!p.cell) {
        close();
        const bands = roughBands(p);
        out.push({ el, lines: roughLines(p), reach: Math.max(0, ...bands.map(([, low]) => low / 13)), rises: bands.some(([y]) => y < 0) });
        continue;
      }
      const [t, r, c] = p.cell;
      if (!table || t !== tIdx) {
        close();
        table = document.createElement("table");
        table.className = "d-t no-read no-original";
        out.push({ el: table, lines: 0, reach: 0, rises: false });
        tIdx = t; rIdx = -1; rows = []; cells = [];
      }
      if (r !== rIdx) { rows[r] = row = table.insertRow(); cells[r] = []; row.className = "no-read no-original"; rIdx = r; cIdx = -1; out[out.length - 1].lines += 2; }
      if (c !== cIdx) { cells[r][c] = cell = row!.insertCell(); cIdx = c; }
      // Une vue cache une rangée, ou un tableau, dont elle ne montre aucun paragraphe.
      for (const x of [table, row!]) {
        if (!p.no_read) x.classList.remove("no-read");
        if (!p.no_original) x.classList.remove("no-original");
      }
      cell!.appendChild(el);
    }
    close();
    return out;
  }
  /** Range des blocs par morceaux de deux ou trois feuilles (voir « mise en
   *  page par morceaux »). Un tableau n'est jamais coupé entre deux, ni un
   *  dessin que le texte contourne séparé de ce qui l'entoure (`gather` y
   *  revient si le compte des lignes était trop court). */
  function pack(blocks: Drawn[]): Chunk[] {
    const out: Chunk[] = [], many = sects().length > 1;
    let lines = 0, count = 0, low = 0, sect = 0;
    for (const b of blocks) {
      // Un morceau tient dans une section : ses lignes ont toutes la même largeur.
      const own = many ? sectAt(Number(firstPara(b.el)!.dataset.idx)) : 0;
      if (!out.length || own !== sect) { out.push(newChunk(sect = own)); lines = count = low = 0; }
      else if (((lines >= CHUNK_LINES || count >= CHUNK_BLOCKS) && low <= 0 && !b.rises)) { out.push(newChunk(own)); lines = count = 0; }
      out[out.length - 1].el.appendChild(b.el);
      lines += b.lines;
      count++;
      low = Math.max(low, b.reach) - b.lines;
    }
    return out;
  }
  /** Notes, en-têtes et pieds, à la suite du corps : tout ce qui n'est pas lui. */
  function drawEnds(into: HTMLElement[]) {
    const m = model!, paged = !!m.page;
    for (const c of chunks) if (c.end) { unlay(c); c.el.remove(); }
    for (const z of Array.from(paper.children)) if (z.classList.contains("d-zone")) z.remove();
    const ends: Chunk[] = [];
    const more = () => { const c = newChunk(); c.end = true; ends.push(c); return c.el; };
    const headers = document.createDocumentFragment(), footers = document.createDocumentFragment();
    const zones = new Map<string, HTMLElement>();
    let notes: HTMLElement | null = null, lines = 0;
    const zone = (story: string): HTMLElement => {
      const had = zones.get(story);
      if (had) return had;
      const z = document.createElement("div");
      const note = (m.notes || []).find((n) => n.id === story);
      if (note) {
        if (!notes || (paged && lines >= CHUNK_LINES)) {
          const cls = notes ? "d-notes more" : "d-notes";
          notes = document.createElement("div");
          notes.className = cls;
          more().appendChild(notes);
          lines = 0;
        }
        z.className = "d-note";
        z.innerHTML = `<span class="d-note-n" contenteditable="false">${note.number ?? ""}</span><div class="d-note-b"></div>`;
        notes.appendChild(z);
        zones.set(story, z.lastElementChild as HTMLElement);
        return z.lastElementChild as HTMLElement;
      }
      const hf = (m.headers || []).find((h) => h.id === story);
      z.className = `d-zone ${hf && hf.kind === "footer" ? "d-ftr" : "d-hdr"}`;
      if (hf && hf.which !== "default") {
        z.innerHTML = `<div class="d-zone-l" contenteditable="false">${hf.kind === "footer" ? "Pied de page" : "En-tête"} ${hf.which === "first" ? "de la première page" : "des pages paires"}</div>`;
      }
      // En pages, l'en-tête et le pied courants sont épinglés dans les marges
      // (et répétés sur chaque feuille) ; les particuliers suivent le texte.
      if (paged && hf && hf.which !== "default") more().appendChild(z);
      else {
        if (paged && hf) z.classList.add("pinned");
        (hf && hf.kind === "footer" ? footers : headers).appendChild(z);
      }
      zones.set(story, z);
      return z;
    };
    for (let idx = m.body ?? m.paragraphs.length; idx < m.paragraphs.length;) {
      const to = storySpan(idx)[1] + 1;
      const z = zone(storyAt(idx));
      zoneIds.set(z, storyAt(idx));
      for (const b of drawBody(idx, to, into)) { z.appendChild(b.el); lines += b.lines; }
      idx = to;
    }
    chunks = chunks.filter((c) => !c.end).concat(ends);
    paper.prepend(headers);
    paper.append(...ends.map((c) => c.el), footers);
  }
  function renderAll() {
    if (!model) return;
    countSpaces(model);
    byRank = new Array(model.paragraphs.length);
    chunks = pack(drawBody(0, model.body ?? model.paragraphs.length, byRank));
    extra.clear();
    touched.clear();
    lnLayer.replaceChildren();
    signLayer.replaceChildren();
    paper.replaceChildren(...chunks.map((c) => c.el));
    drawEnds(byRank);
    changesRedrawn();
    paper.contentEditable = locked() ? "false" : "true";
    pageSetup();
  }
  /** Ce qui, hors du texte des paragraphes, décide de la forme de la fin :
   *  les histoires dans l'ordre, et le genre de chaque en-tête. */
  const endShape = (m: Model) => JSON.stringify([m.paragraphs.slice(m.body ?? m.paragraphs.length).map((p) => [p.story, p.cell]),
    (m.headers || []).map((h) => [h.id, h.kind, h.which]), [...(m.notes || []), ...(m.headers || [])].map((x) => (x.tables || []).map(Tables.faceOf))]);

  /** Passe de l'état affiché (`prev`) à `model`, en ne touchant qu'à ce qui a
   *  changé : les paragraphes retouchés sur place, les blocs ajoutés ou
   *  retirés, et la fin si une note ou un en-tête s'ajoute. `bars` : les mises
   *  en forme suivies d'avant, une barre de marge qui n'est pas dans le texte. */
  function redraw(prev: Model | null, bars: Map<string, Change>) {
    const next = model!;
    const P = prev?.paragraphs || [], N = next.paragraphs;
    const pn = prev?.body ?? P.length, nn = next.body ?? N.length;
    // Une section peut finir plus bas ou plus haut : ses pages, elles, sont les mêmes.
    const format = (m: Model) => JSON.stringify([m.page, m.compat, (m.sections || []).map((x) => ({ ...x, last: 0 }))]);
    if (!prev || !pn || !nn || !byRank.length || !chunks.length || format(prev) !== format(next)) { renderAll(); return; }
    const list = hunks(P, N, pn, nn, (a, b) => Tables.faceOf(prev.tables?.[a]) === Tables.faceOf(next.tables?.[b]));
    // Presque tout est neuf : repartir de zéro coûte moins.
    const fresh = list.reduce((n, h) => n + (h.shape ? 0 : h.end - h.at), 0);
    if (fresh > 400 && fresh > nn / 2) { renderAll(); return; }
    // Ce qui a changé, d'un seul tenant : du premier bloc retouché au dernier, ou à la fin des notes.
    const last = list[list.length - 1], calm = P.length - pn === N.length - nn && P.slice(pn).every((q, k) => alike(q, N[nn + k]));
    const had = last || !calm ? countSpaces(next, { at: list.length ? list[0].at : nn, to: calm ? last.to : P.length, end: calm ? last.end : N.length }) : spaces;
    const old = byRank, now: HTMLElement[] = [];
    /** Rang d'avant de chaque paragraphe gardé ; −1 : dessiné ici. */
    const from: number[] = [];
    const todo: number[] = [];
    const hit = new Set<Chunk>();
    const keep = (p: number) => { from[now.length] = p; now.push(old[p]); };
    const top = (el: Element) => { while (!el.parentElement!.classList.contains("d-k")) el = el.parentElement!; return el as HTMLElement; };
    let p = 0;
    for (const h of list) {
      while (p < h.from) keep(p++);
      if (h.shape) {
        while (p < h.to) { if (!alike(P[p], N[now.length])) todo.push(now.length); keep(p++); }
        continue;
      }
      const gone = Array.from(new Set(old.slice(h.from, h.to).map(top)));
      const mark = document.createComment("");
      if (gone.length) gone[0].before(mark);
      // Entre deux sections, chez celle où il est.
      else if (h.from && (h.from === pn || chunkOf(old[h.from - 1])?.sect === sectAt(h.at))) top(old[h.from - 1]).after(mark);
      else top(old[h.from]).before(mark);
      const into = chunkAt.get(mark.parentElement!)!;
      for (const c of [into, ...gone.map((el) => chunkAt.get(el.parentElement!)!)]) hit.add(c);
      const frag = document.createDocumentFragment();
      for (const b of drawBody(h.at, h.end, now)) frag.appendChild(b.el);
      for (let k = h.at; k < h.end; k++) from[k] = -1;
      keepFigures(gone, frag);
      if (!into.off) loadFigures(frag);
      for (const el of gone) el.remove();
      mark.replaceWith(frag);
      p = h.to;
    }
    while (p < pn) keep(p++);
    // La fin : ses paragraphes un à un si sa forme est la même, sinon tout.
    const sameEnds = endShape(prev) === endShape(next);
    if (sameEnds) while (p < P.length) { if (!alike(P[p], N[now.length])) todo.push(now.length); keep(p++); }
    byRank = now;
    if (!sameEnds) { drawEnds(now); due = true; askLines(); }
    else for (const [k, n] of (next.notes || []).entries()) {
      if (n.number === prev.notes?.[k]?.number || !n.paragraphs.length) continue;
      const at = N.findIndex((q, i) => i >= nn && q.story === n.id);
      const num = now[at]?.closest(".d-note")?.firstElementChild;
      if (num) num.textContent = String(n.number ?? "");
    }
    for (let k = 0; k < now.length; k++) if (now[k] !== old[k]) now[k].dataset.idx = String(k);
    if (astray(nn)) { renderAll(); return; }
    changeById();
    // Ce qui change le dessin d'un paragraphe sans toucher à son texte.
    const odd = changesRedrawn();
    if (odd.size || bars.size || formatsBy.size) {
      const mine = new Set(todo);
      const moved = (q: Para) => (q.mark_change !== undefined && odd.has(q.mark_change)) || q.segments.some((s) => s.change !== undefined && odd.has(s.change));
      for (let k = 0; k < now.length; k++) {
        // Dessiné ici, bloc neuf ou fin refaite : il est à jour.
        if (!(from[k] >= 0) || mine.has(k)) continue;
        const a = bars.get(P[from[k]].id), b = formatsBy.get(N[k].id);
        if (a?.id !== b?.id || (b && odd.has(b.id)) || (odd.size && moved(N[k]))) todo.push(k);
      }
    }
    // Beaucoup d'un coup : la passe qui vient les mesure ensemble.
    for (const k of todo) repaint(k, todo.length > 8);
    // Les éléments de liste comptés autrement : leur numéro seul.
    const drawn = new Set(todo);
    for (let k = 0; k < now.length; k++) {
      const num = N[k].num, was = from[k] >= 0 ? P[from[k]].num : undefined;
      if (num === was || !num || !was || drawn.has(k) || (num.label === was.label && num.read === was.read && num.original === was.original)) continue;
      if (dressNum(now[k], num, N[k].look || {})) scheduleLines(k);
    }
    for (const k of todo) from[k] = -1;
    for (const k of respace(had, from)) scheduleLines(k);
    for (const c of hit) {
      c.exact = false;
      c.tries = 0;
      soon(c);
      // Vidé : le morceau s'en va (il en reste toujours un).
      if (chunks.length > 1 && !c.el.querySelector(".d-p")) { unlay(c); c.el.remove(); chunks.splice(chunks.indexOf(c), 1); due = true; }
      else if (!composing) halve(c);
    }
    if (hit.size) askLines();
  }

  // ----------------------------------------------- page à l'échelle de Word
  // La page garde ses proportions réelles (format, marges, tailles en
  // points) et suit la largeur du panneau, comme « Largeur de page » dans
  // Word : `--pt` vaut un point du document à l'échelle courante. Le texte
  // est coupé en feuilles : un intervalle (.d-gap) repousse la ligne qui
  // déborde en haut de la feuille suivante, comme le ferait Word.
  const PT = 4 / 3;
  const GAP = 24;
  const lnLayer = $("lnums");
  const sheets = $("sheets");
  const signLayer = $("marks");
  let ptPx = PT;
  const inPt = (v: number) => `calc(var(--pt) * ${v})`;
  function pageSetup() {
    const pg = model?.page;
    paper.classList.toggle("pg", !!pg);
    ($("btnMarks") as HTMLButtonElement).disabled = !pg;
    if (!pg) { sheets.replaceChildren(); sheetCss.length = 0; lnLayer.replaceChildren(); return; }
    paper.style.width = inPt(paperWide());
    paper.style.padding = `${inPt(sects()[0].page.top)} ${inPt(inset(pg) + pg.right)} ${inPt(pg.bottom)} ${inPt(inset(pg) + pg.left)}`;
    document.documentElement.style.setProperty("--ml", inPt(pg.left));
    document.documentElement.style.setProperty("--mt", inPt(pg.top));
    document.documentElement.style.setProperty("--mr", inPt(pg.right));
    document.documentElement.style.setProperty("--tab", inPt(model!.compat?.tab ?? 36));
    for (const c of chunks) seatChunk(c);
    fitPage(true);
  }

  // ---- la page de chaque section
  // Une section a son sens, son format et ses marges. Les feuilles se suivent de
  // haut en bas, toutes centrées sur le même axe ; `#paper` a la largeur de la
  // plus grande et les marges de la dernière section. Un morceau de texte n'en
  // tient qu'une : ses marges de côté le mettent dans la sienne. Où est une
  // feuille, et laquelle est à telle hauteur, ne se demande qu'ici (`leafAt`).
  let sectsOf: Model | null = null, sectList: Section[] = [], wideNow = 0;
  /** Les sections du document ; la seule, quand rien n'y coupe le texte. */
  function sects(): Section[] {
    if (sectsOf !== model) {
      sectsOf = model;
      sectList = model?.page ? (model.sections?.length ? model.sections : [{ last: Infinity, page: model.page }]) : [];
      wideNow = Math.max(0, ...sectList.map((x) => x.page.width));
    }
    return sectList;
  }
  /** Rang de la section du paragraphe `idx`. */
  function sectAt(idx: number): number {
    const list = sects();
    let k = 0;
    while (k < list.length - 1 && list[k].last < idx) k++;
    return k;
  }
  const pageFor = (idx: number): Page => sects()[sectAt(idx)].page;
  const pageOf = (c: Chunk): Page => (sects()[c.sect] || sects()[sects().length - 1]).page;
  /** Largeur du papier, et hauteur de la plus haute feuille, en points. */
  const paperWide = () => (sects(), wideNow);
  const paperHigh = () => Math.max(...sects().map((x) => x.page.height));
  /** Où commence une feuille depuis le bord du papier, et la largeur de son texte, en points. */
  const inset = (pg: Page) => (paperWide() - pg.width) / 2;
  const colOf = (pg: Page) => pg.width - pg.left - pg.right;
  /** Met un morceau entre les marges de sa section. */
  function seatChunk(c: Chunk) {
    const pg = pageOf(c), base = model!.page!, st = c.el.style;
    const left = inset(pg) + pg.left - inset(base) - base.left, right = inset(pg) + pg.right - inset(base) - base.right;
    st.marginLeft = left ? inPt(left) : "";
    st.marginRight = right ? inPt(right) : "";
  }
  const firstPara = (el: Element) => (el.classList.contains("d-p") ? el as HTMLElement : el.querySelector<HTMLElement>(".d-p"));
  /** Un paragraphe du corps (il en a `body`) a changé de section sans changer de morceau. */
  function astray(body: number): boolean {
    if (sects().length < 2) return false;
    let k = 0;
    const own = chunks.filter((c) => !c.end && c.el.firstElementChild);
    return own.some((c, i) => {
      const first = Number(firstPara(c.el)?.dataset.idx ?? k), next = own[i + 1] && firstPara(own[i + 1].el);
      k = next ? Number(next.dataset.idx) : body;
      return sectAt(first) !== c.sect || sectAt(k - 1) !== c.sect;
    });
  }
  /** Les feuilles que donne la dernière coupe : leur haut, leur section, et le numéro que chacune porte. */
  let leaves: { tops: number[]; of: number[] } = { tops: [0], of: [0] };
  let folios: string[] = ["1"];
  type Leaf = { nth: number; sect: number; pg: Page; top: number; high: number };
  function leaf(nth: number): Leaf {
    const list = sects(), sect = Math.min(leaves.of[nth], list.length - 1), pg = list[sect].page;
    return { nth, sect, pg, top: leaves.tops[nth], high: pg.height * ptPx };
  }
  /** Rang de la feuille où tombe la hauteur `y` ; l'intervalle qui la suit est à elle. */
  function nthAt(y: number): number {
    const { tops } = leaves;
    let lo = 0, hi = tops.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (tops[mid] <= y) lo = mid; else hi = mid - 1; }
    return lo;
  }
  const leafAt = (y: number) => leaf(nthAt(y));
  // Zoom : `null` suit la largeur du panneau, « page » montre une feuille
  // entière ; sinon un pourcentage de la taille réelle (100 % = un point du
  // document vaut un point à l'écran).
  const ZOOM_MIN = 30, ZOOM_MAX = 200, ZOOM_STEP = 10;
  let zoom: number | "page" | null = (() => {
    try {
      const kept = localStorage.getItem("docxZoom"), v = Number(kept);
      return kept === "page" ? kept : v >= ZOOM_MIN && v <= ZOOM_MAX ? v : null;
    } catch { return null; }
  })();
  /** Met la page à l'échelle du panneau, ou du zoom, et la recoupe tout de
   *  suite : jamais une image peinte entre les deux. `force` : la page vient
   *  d'être redessinée, l'appelant demande la coupe. Rend vrai si elle est faite. */
  function fitPage(force = false): boolean {
    const pg = model?.page;
    if (!pg) return false;
    const cs = getComputedStyle(scroller);
    const room = scroller.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    const wide = room / (paperWide() * PT);
    const next = holdPt || PT * (typeof zoom === "number" ? zoom / 100
      : zoom ? clamp((scroller.clientHeight - GAP) / (paperHigh() * PT), 0.2, Math.max(0.2, Math.min(1.5, wide)))
      : clamp(wide, 0.4, 1.5));
    showZoom(next);
    const cw = scroller.clientWidth;
    const w = cw ? room : 0;
    if (!force && Math.abs(next - ptPx) < 2e-3) { pivot = null; endStretch(); fitW = w; fitCW = cw; followPaper(); return false; }
    // Panneau tiré par l'app (séparateur) : la page s'étire au compositeur,
    // la vraie mise en page attend la fin du geste (comme le PDF).
    // Étirement : panneau qui bouge (séparateur tiré ou changements en
    // rafale) ou marge des fiches tirée ; une marge qui s'ouvre ou se ferme
    // (même largeur de panneau) se met en page tout de suite. Le zoom, qui
    // pose son `pivot`, passe aussi par l'étirement.
    if (!force && w && !laidOutHidden && (pivot || (typeof zoom !== "number" && !holdPt && fitW && (zoom || w !== fitW)
      && (paneDragging || ((zoom || cw !== fitCW) && liveWidth()))))) {
      pivot ||= gazeSpot();
      if (pivot) { stretchTo(next, room, pivot); return false; }
    }
    if (!force) holdPlace();
    pivot = null;
    endStretch();
    fitW = w;
    fitCW = cw;
    // L'échelle écrite dans la page et celle des calculs : la même, au chiffre près.
    const to = Math.round(next * 1e4) / 1e4;
    if (!force && to !== ptPx) rescale(to / ptPx);
    ptPx = to;
    document.documentElement.style.setProperty("--pt", `${to}px`);
    scheduleLines();
    if (!force) flushLines();
    return !force;
  }
  /** Change le zoom sans bouger ce qu'on regarde : le point `at` (pincement,
   *  molette), sinon la ligne du curseur ou celle du milieu de la vue. */
  function setZoom(next: number | "page" | null, at?: Spot) {
    zoom = typeof next === "number" ? clamp(next, ZOOM_MIN, ZOOM_MAX) : next;
    clearTimeout(zoomSave);
    zoomSave = window.setTimeout(saveZoom, 200);
    pivot ||= at ? pointerSpot(at) : gazeSpot();
    fitPage();
  }
  let zoomSave = 0;
  function saveZoom() {
    clearTimeout(zoomSave);
    zoomSave = 0;
    try {
      if (zoom === null) localStorage.removeItem("docxZoom");
      else localStorage.setItem("docxZoom", String(zoom === "page" ? zoom : Math.round(zoom * 10) / 10));
    } catch { /* stockage indisponible : le zoom vaut pour cette session */ }
  }
  window.addEventListener("pagehide", () => { if (zoomSave) saveZoom(); });
  /** Zoom affiché en ce moment, en pour cent (étirement compris). */
  const zoomNow = () => (stretchPt || ptPx) / PT * 100;
  const zoomPct = () => Math.round(zoomNow());
  // Redimensionnement en direct. Refaire la coupe d'un long manuscrit à
  // chaque image coûte des centaines de ms (6 images/s sur 65 pages) : tant
  // que la largeur du panneau bouge, la page et ses calques gardent leur mise
  // en page et suivent par une transformation (autour de la ligne regardée,
  // le `pivot`), puis la page se recoupe une fois, au lâcher du séparateur
  // (l'app le signale) ou 160 ms après le dernier changement. Un changement
  // isolé (ouverture, panneau qui apparaît) se met en page tout de suite. Le
  // zoom suit le même chemin : une page de 136 feuilles répond à l'image
  // suivante au lieu d'attendre une demi-seconde.
  // `fitW` : largeur utile du panneau (sans la marge des fiches) à la
  // dernière mise à l'échelle réelle.
  let fitW = 0;
  let fitCW = 0;
  let stretchTimer = 0;
  /** Pivot de l'étirement, depuis le coin de la page (px, taille d'avant) ; null : page à sa taille réelle. */
  let stretch: Spot | null = null;
  let stretchPt = 0;
  let paneDragging = false;
  let widthChangedAt = -1e9;
  function liveWidth() {
    const now = performance.now();
    const burst = now - widthChangedAt < 250;
    widthChangedAt = now;
    return paneDragging || burst || !!stretch;
  }
  window.addEventListener("message", (e) => {
    const d = e.data as { type?: string; on?: boolean } | null;
    if (e.source !== parent || d?.type !== "atelier-pane-resize") return;
    paneDragging = d.on === true;
    if (!paneDragging) settleStretch();
  });
  const stretchLayers = () => [paper, sheets, lnLayer, signLayer, $("selpaint")];
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  function stretchTo(next: number, room: number, around: Spot) {
    const k = next / ptPx;
    stretchPt = next;
    followPaper();
    const cs = getComputedStyle(scroller);
    const padL = parseFloat(cs.paddingLeft), padR = parseFloat(cs.paddingRight), padB = parseFloat(cs.paddingBottom);
    const w = paper.offsetWidth * k, h = paper.offsetHeight * k;
    const x0 = paper.offsetLeft - scroller.scrollLeft, y0 = paper.offsetTop - scroller.scrollTop;
    if (!stretch) {
      stretch = { x: around.x - x0, y: around.y - y0 };
      document.body.classList.add("stretching");
    }
    // Le pivot reste sous les yeux ; la page se centre et s'arrête aux bornes
    // du défilement, comme après la mise en page réelle.
    const fx = x0 + stretch.x * (1 - k), fy = y0 + stretch.y * (1 - k);
    const left = w <= room ? padL + (room - w) / 2 : clamp(fx, scroller.clientWidth - padR - w, padL);
    const top = clamp(fy, Math.min(paper.offsetTop, scroller.clientHeight - padB - h), paper.offsetTop);
    for (const l of stretchLayers()) {
      l.style.transformOrigin = `${(stretch.x + paper.offsetLeft - l.offsetLeft).toFixed(2)}px ${(stretch.y + paper.offsetTop - l.offsetTop).toFixed(2)}px`;
      l.style.transform = `translate(${(left - fx).toFixed(2)}px, ${(top - fy).toFixed(2)}px) scale(${k.toFixed(6)})`;
    }
    placeRuler(left, next);
    // Page rétrécie : la vue découvre des feuilles qui dormaient.
    wakeNear();
    clearTimeout(stretchTimer);
    // Fin du geste : la page reprend sa taille réelle, là où l'étirement l'a
    // laissée : la coupe refaite ne fait pas sauter la lecture.
    stretchTimer = window.setTimeout(settleStretch, paneDragging || pinch ? 1000 : 160);
  }
  function settleStretch() {
    if (!stretch) return;
    // Repère relevé sur la page étirée : ce qu'on voit à la fin du geste est
    // ce qui reste.
    place = pivot && remark(pivot.on);
    if (place) {
      exact(place, pivot!.on);
      place.from = undefined;
      place.left = paper.getBoundingClientRect().left - scroller.getBoundingClientRect().left;
    }
    pivot = null;
    fitW = 0;
    endStretch();
    layoutCards();
    flushLines();
    restorePlace();
  }
  function endStretch() {
    if (!stretch) return;
    clearTimeout(stretchTimer);
    stretchTimer = 0;
    stretch = null;
    stretchPt = 0;
    document.body.classList.remove("stretching");
    for (const l of stretchLayers()) { l.style.removeProperty("transform"); l.style.removeProperty("transform-origin"); }
    // Une coupe demandée pendant l'étirement (frappe, relecture) passe maintenant.
    if (waiting) { waiting = false; askLines(); }
  }

  // ------------------------------------------- le texte garde sa place
  // Zoom, marge des commentaires, Plan, vue, retouche de l'agent plus haut :
  // les lignes et les feuilles se refont, et ce qu'on lisait partait de 150 à
  // 800 px (2026-12-22). Avant le changement, on retient un caractère et sa
  // hauteur à l'écran ; la coupe finie, la vue le remet au même endroit. Le
  // premier repère pris vaut jusqu'à cette mise en page. Le navigateur, lui,
  // n'ancre rien (`overflow-anchor: none`) : un seul mécanisme, le même sous
  // WebKit et Chromium.
  /** Point de la vue, depuis le coin du panneau. */
  type Spot = { x: number; y: number };
  type Place = {
    /** Paragraphe suivi ; null : le haut du document. */
    idx: number | null;
    /** Paragraphes où ce rang est vrai (pour le retrouver), et son texte à l'écran. */
    was: Para[];
    text: string;
    /** Caractère suivi, dans le texte à l'écran. */
    at: number;
    /** Milieu de sa ligne, depuis le haut de la vue, à l'échelle `pt`. */
    y: number;
    pt: number;
    /** Du haut de son paragraphe à ce milieu, et la hauteur du paragraphe. */
    deep: number;
    tall: number;
    /** Hauteur qui ne bouge pas : celle du caractère, sauf s'il est loin du
     *  point voulu (une figure occupe le milieu de la vue). */
    fix: number;
    /** Défilement au relevé : ce que l'utilisateur défile ensuite compte. */
    from?: number;
    /** Bord gauche de la page, à garder aussi (zoom sous le pointeur). */
    left?: number;
  };
  let place: Place | null = null;
  /** Ce qui ne bouge pas pendant qu'on zoome ou qu'on tire le panneau : un
   *  point de la vue et le caractère qui s'y trouve. */
  let pivot: (Spot & { on: Place }) | null = null;
  /** Dernier repère remis : tant qu'on n'a pas défilé, c'est encore lui
   *  (zoomer puis revenir retombe exactement au même endroit). */
  let kept: { on: Place; top: number } | null = null;

  /** Texte du fil d'un paragraphe, nœud par nœud (sans les zones de texte posées dessus). */
  function flowText(p: HTMLElement): Text[] {
    const out: Text[] = [];
    const walk = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
    for (let t = walk.nextNode() as Text | null; t; t = walk.nextNode() as Text | null) if (t.data && !t.parentElement?.closest(".d-sh")) out.push(t);
    return out;
  }
  const flowString = (p: HTMLElement) => flowText(p).map((t) => t.data).join("");
  /** Rectangle d'un caractère, posé dans `range`. WebKit en rend deux au premier
   *  d'une ligne : un trait vide au bout de la ligne d'avant, puis le bon. */
  function glyphRect(range: Range, t: Text, k: number): DOMRect | undefined {
    range.setStart(t, k);
    range.setEnd(t, k + 1);
    const rs = range.getClientRects();
    return rs[rs.length - 1];
  }
  /** Rectangle du caractère de rang `at` ; masqué (Lecture, Original), celui
   *  du texte visible le plus proche, sinon le haut du paragraphe. */
  function charRect(p: HTMLElement, at: number): DOMRect | null {
    const nodes = flowText(p);
    const range = document.createRange();
    const look = (t: Text, k: number) => {
      const r = glyphRect(range, t, k);
      return r && r.height ? r : null;
    };
    let k = 0, left = at;
    while (k < nodes.length && left >= nodes[k].length) left -= nodes[k++].length;
    for (let j = k; j < nodes.length; j++) { const r = look(nodes[j], j === k ? left : 0); if (r) return r; }
    for (let j = k - 1; j >= 0; j--) { const r = look(nodes[j], nodes[j].length - 1); if (r) return r; }
    const b = p.getBoundingClientRect();
    return b.height ? new DOMRect(b.left, b.top, b.width, 0) : null;
  }
  /** Repère sur le caractère de rang `at` du paragraphe `p`, là où il est maintenant. */
  function markAt(p: HTMLElement, at: number): Place | null {
    const r = charRect(p, at);
    const idx = Number(p.dataset.idx);
    if (!r || !model?.paragraphs[idx]) return null;
    const top = scroller.getBoundingClientRect().top, y = r.top + r.height / 2 - top;
    return { idx, was: model.paragraphs, text: flowString(p), at, y, fix: y, pt: stretchPt || ptPx, deep: y + top - p.getBoundingClientRect().top, tall: p.offsetHeight, from: scroller.scrollTop };
  }
  /** Repère sur un point du DOM (début d'un passage, curseur). */
  function markNode(node: Node, offset: number): Place | null {
    const p = paraEl(node);
    if (!p || !paper.contains(p)) return null;
    const r = document.createRange();
    r.setStart(p, 0);
    r.setEnd(node, offset);
    let at = 0;
    for (const t of flowText(p)) {
      if (t === node) { at += offset; break; }
      if (r.comparePoint(t, 0) > 0) break;
      at += t.length;
    }
    return markAt(p, at);
  }
  /** Paragraphes et rangées affichés autour de la hauteur `y` de l'écran, dans l'ordre. */
  function blocksAt(y: number): HTMLElement[] {
    const out: HTMLElement[] = [];
    const on = { para: (el: HTMLElement) => { out.push(el); }, row: (tr: HTMLElement) => { out.push(tr); } };
    if (!model?.page) for (const c of chunks) eachBlock(c, on);
    else {
      // Dans le blanc de la dernière feuille, la fin du texte.
      const from = Math.min(chunkFrom((y - paper.getBoundingClientRect().top) / kNow()), chunks.length - 1);
      for (let i = from, n = 0; i < chunks.length && n < 2; i++) if (!chunks[i].off) { eachBlock(chunks[i], on); n++; }
    }
    return out.filter((x) => x.offsetHeight > 0);
  }
  /** Repère sur le premier caractère de la ligne affichée à la hauteur `y` (écran), sinon de la suivante. */
  function markLine(y: number): Place | null {
    const blocks = blocksAt(y);
    if (!blocks.length) return null;
    let lo = 0, hi = blocks.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (blocks[mid].getBoundingClientRect().bottom <= y) lo = mid + 1; else hi = mid;
    }
    let el = blocks[lo];
    if (el.tagName === "TR") {
      const cells = Array.from(el.querySelectorAll(".d-p")) as HTMLElement[];
      el = cells.find((x) => x.getBoundingClientRect().bottom > y) || cells[0] || el;
    }
    const range = document.createRange();
    let at = 0;
    for (const t of flowText(el)) {
      range.selectNodeContents(t);
      const b = range.getBoundingClientRect();
      if (!b.height || b.bottom <= y) { at += t.length; continue; }
      let i = 0, z = t.length - 1;
      while (i < z) {
        const mid = (i + z) >> 1;
        range.setStart(t, mid);
        range.setEnd(t, mid + 1);
        if (range.getBoundingClientRect().bottom <= y) i = mid + 1; else z = mid;
      }
      return markAt(el, at + i);
    }
    // Le blanc qui suit un paragraphe est à lui : toutes ses lignes sont au-dessus.
    return at && blocks[lo + 1] ? markLine(blocks[lo].getBoundingClientRect().bottom) : markAt(el, at);
  }
  /** Rang, dans `now`, du paragraphe qui était au rang `from` de `was` : même
   *  paraId (Word en donne un à chacun, d'autres logiciels non), sinon sa
   *  place parmi les paragraphes restés pareils, sinon le texte qui lui
   *  ressemble le plus entre ceux qui ont changé. */
  function homeOf(was: Para[], now: Para[], from: number): number {
    const p = was[from];
    if (was === now || !p) return from;
    if (p.para_id) for (let d = 0; d < now.length; d++) {
      if (now[from + d]?.para_id === p.para_id) return from + d;
      if (now[from - d]?.para_id === p.para_id) return from - d;
    }
    const same = (a: Para, b: Para) => a.text === b.text && (a.story || "") === (b.story || "");
    const most = Math.min(was.length, now.length);
    let i = 0;
    while (i < most && same(was[i], now[i])) i++;
    if (from < i) return from;
    let j = 0;
    while (j < most - i && same(was[was.length - 1 - j], now[now.length - 1 - j])) j++;
    if (from >= was.length - j) return from + now.length - was.length;
    // Part du texte commune au début et à la fin des deux paragraphes.
    const alike = (a: string, b: string) => {
      const n = Math.min(a.length, b.length);
      let s = 0, e = 0;
      while (s < n && a[s] === b[s]) s++;
      while (e < n - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
      return (s + e + 1) / (Math.max(a.length, b.length) + 1);
    };
    let best = Math.max(0, Math.min(from, now.length - 1 - j)), top = 0;
    for (let k = i; k < now.length - j; k++) {
      const v = alike(p.text, now[k].text);
      if (v > top || (v === top && Math.abs(k - from) < Math.abs(best - from))) { best = k; top = v; }
    }
    return best;
  }
  /** Un paragraphe coupé en deux (Entrée, un collage) : c'est sa fin, de rang
   *  `idx`, qui garde l'identité. Rend le paragraphe neuf où est resté son
   *  début, et la longueur de ce début ; `null` : il n'a pas été coupé. */
  function cutFrom(was: Para[], now: Para[], from: number, idx: number): { idx: number; len: number } | null {
    const text = was[from]?.text, tail = now[idx]?.text;
    if (text === undefined || tail === undefined || text === tail) return null;
    const first = from ? homeOf(was, now, from - 1) + 1 : 0;
    if (first >= idx) return null;
    const head = now[first].text;
    let len = 0;
    while (len < head.length && head[len] === text[len]) len++;
    return len && tail.endsWith(text.slice(len)) ? { idx: first, len } : null;
  }
  /** Rang, dans le texte `B`, du caractère de rang `at` du texte `A`. */
  function shiftedAt(A: string[], B: string[], at: number): number {
    const h = diffHunks(A, B);
    if (!h) return Math.min(at, B.length);
    let d = 0, past = 0;
    for (const { oa, ol, nl } of h) {
      // Un mot ajouté ou retiré se lit de deux façons (« mot␣ » ou « ␣mot ») :
      // celle qui finit au curseur.
      let s = oa;
      if (!ol !== !nl) while (s + ol > at && s > past && A[s - 1] === (ol ? A[s + ol - 1] : B[s + d + nl - 1])) s--;
      if (s + ol <= at) d += nl - ol;
      else if (s < at) return s + d + Math.min(at - s, nl);
      past = oa + ol;
    }
    return at + d;
  }
  /** Rang du paragraphe où est maintenant le repère `w`. */
  function rankOf(w: Place): number {
    const now = model!.paragraphs, idx = homeOf(w.was, now, w.idx!), head = cutFrom(w.was, now, w.idx!, idx), p = head && paraNode(head.idx);
    // Son texte à l'écran peut en dire plus que le document : ce qui est barré.
    return p && w.text.startsWith(flowString(p).slice(0, w.at + 1)) && flowString(p).length > w.at ? head!.idx : idx;
  }
  /** Le même caractère, relevé à nouveau : des paragraphes ont pu s'ajouter
   *  avant lui, son texte changer, la page s'étirer. */
  function remark(w: Place): Place | null {
    if (!model) return null;
    if (w.idx === null) return { ...w, from: scroller.scrollTop };
    const ps = model.paragraphs;
    const idx = rankOf(w);
    const p = paraNode(idx);
    if (!p) return null;
    const c = chunkOf(p);
    if (c?.off) { wake(c); if (c.exact) dress(c, () => undefined); else askLines(); }
    // Paragraphe masqué par la vue (inséré, vu dans l'Original) : son voisin.
    if (!p.offsetHeight) {
      const shown = (el: HTMLElement | null) => awake(el) && el!.offsetHeight > 0;
      for (let d = 1; d < ps.length; d++) {
        const after = paraNode(idx + d), before = paraNode(idx - d);
        if (shown(after)) return markAt(after!, 0);
        if (shown(before)) return markAt(before!, flowString(before!).length);
      }
    }
    const now = flowString(p);
    return markAt(p, now === w.text ? w.at : shiftedAt(w.text.split(""), now.split(""), w.at));
  }
  const onScreen = () => !!model && !!scroller.clientWidth && !!paper.offsetWidth && byRank.length > 0;
  /** Repère sur la ligne du curseur, si elle est à l'écran. `held` : où il
   *  était, quand le clavier a quitté la page. */
  function markCaret(held: Sel | null = null): Place | null {
    const s = getSelection();
    let at = s && s.rangeCount && s.focusNode ? { node: s.focusNode, offset: s.focusOffset } : null;
    if (held && !(at && paper.contains(at.node))) at = awake(paraNode(held.b.idx)) ? domOf(held.b) : null;
    const w = at && markNode(at.node, at.offset);
    return w && w.y >= 0 && w.y <= scroller.clientHeight ? w : null;
  }
  /** La ligne qui précède celle du repère `w`, si elle est dessinée. */
  function lineAbove(w: Place): Place | null {
    let idx = w.idx!, at = w.at - 1;
    while (at < 0) {
      const p = paraNode(--idx);
      if (!awake(p)) return null;
      if (p!.offsetHeight) at = flowString(p!).length;
    }
    return markAt(paraNode(idx)!, at);
  }
  /** Ce qu'on regarde : la ligne du curseur si elle est à l'écran, sinon la
   *  plus proche du milieu de la vue ; tout en haut du document, le haut de la page. */
  function gaze(held: Sel | null = null): Place | null {
    const w = markCaret(held);
    if (w) return w;
    const top = scroller.getBoundingClientRect().top;
    if (paper.getBoundingClientRect().top - top >= paper.offsetTop - 0.5) return { idx: null, was: [], text: "", at: 0, y: 0, fix: 0, pt: ptPx, deep: 0, tall: 0, from: scroller.scrollTop };
    const mid = scroller.clientHeight / 2;
    const near = (x: Place | null) => !!x && Math.abs(x.y - mid) <= 48;
    let on = kept && Math.abs(scroller.scrollTop - kept.top) < 1 ? remark(kept.on) : null;
    if (on) exact(on, kept!.on);
    if (!near(on)) on = markLine(top + mid);
    // Entre deux feuilles, la ligne du dessus peut être la plus proche : le blanc
    // se déplace avec la coupe, et tenir l'autre la faisait partir de sa hauteur.
    const up = on && !near(on) ? lineAbove(on) : null;
    if (up && mid - up.y < on!.y - mid) on = up;
    if (on && !near(on)) on.fix = mid;
    return on;
  }
  /** À appeler avant tout ce qui déplace le texte. `own` : on écrit dans la
   *  page ; ce qui précède la retouche ne bouge pas, donc le haut de la vue. */
  function holdPlace(own = false) {
    undoReveal();
    if (place || !onScreen()) return;
    if (aim && performance.now() < aimUntil) place = aim;
    else place = own ? markLine(scroller.getBoundingClientRect().top) : gaze();
  }
  /** À appeler avant de dessiner notre propre retouche, de `prev` à `next`.
   *  Rien ne bouge de ce qui la précède ; mais si elle commence au-dessus de la
   *  vue, des hauteurs y changent : la première ligne visible garde sa place. */
  function holdFor(prev: Model, next: Model) {
    const N = next.paragraphs, k = prev.paragraphs.findIndex((p, i) => p !== N[i] && !(N[i] && alike(p, N[i])));
    const el = k >= 0 ? paraNode(k) : null;
    if (el && (!awake(el) || el.getBoundingClientRect().top < scroller.getBoundingClientRect().top)) holdPlace(true);
  }
  /** Hauteur que doit avoir le repère `w` à l'échelle `pt`. */
  const dueY = (w: Place, pt: number) => w.fix + (w.y - w.fix) * (pt / w.pt);
  /** De combien le repère `w`, relevé en `now`, s'est écarté. Une retouche fait
   *  passer un caractère à la ligne voisine, ou à l'autre feuille : si son paragraphe
   *  garde sa hauteur, rien n'a bougé autour, et c'est le paragraphe qu'on tient. */
  const offBy = (w: Place, now: Place) => now.y - dueY(w, ptPx)
    - (now.was !== w.was && now.pt === w.pt && now.tall === w.tall ? now.deep - w.deep : 0);
  /** `now`, le repère `w` relevé à nouveau : à un pixel près de sa hauteur,
   *  c'est la même. WebKit ne défile que par pixels entiers, et l'écart d'un
   *  pas s'ajoutait au suivant (5 px perdus en dix pas de zoom). */
  function exact(now: Place, w: Place) {
    const y = dueY(w, now.pt);
    if (Math.abs(now.y - y) < 1.5) now.y = now.fix = y;
  }
  /** Défile de `dy`, au pixel le plus proche là où WebKit tronque. */
  function nudge(dy: number) {
    const to = scroller.scrollTop + dy;
    scroller.scrollTop = to;
    if (Math.abs(scroller.scrollTop - to) > 0.5) scroller.scrollTop = Math.round(to);
    if (still) still.y = scroller.scrollTop;
  }
  // WebKit amène lui-même le curseur au milieu de la vue à la fin d'une
  // frappe, même traitée par nous, et avant que la page soit recoupée : en
  // écrivant tout en bas, la vue sautait d'un demi-écran. Elle revient où
  // elle était avant toute mesure ; `followCaret` défile de ce qu'il faut.
  let still: Spot | null = null;
  function keepStill() {
    undoReveal();
    if (!still) requestAnimationFrame(() => { undoReveal(); still = null; });
    still = { x: scroller.scrollLeft, y: scroller.scrollTop };
  }
  function undoReveal() {
    if (!still) return;
    if (scroller.scrollTop !== still.y) scroller.scrollTop = still.y;
    if (scroller.scrollLeft !== still.x) scroller.scrollLeft = still.x;
  }
  /** Défile de `dy` pour remettre le repère `w` à sa hauteur. */
  function regrip(w: Place, dy: number) {
    const from = scroller.scrollTop;
    nudge(dy);
    // À l'écran, le texte n'a pas bougé : le menu du clic droit reste ouvert dessus.
    if (stacked !== null && w.pt === ptPx) stacked += scroller.scrollTop - from;
  }
  /** Remet le repère à sa hauteur ; sans effet si rien n'a bougé. */
  function restorePlace() {
    const w = place;
    place = null;
    if (!w || w.idx === null || !onScreen()) return;
    const now = remark(w);
    if (!now) return;
    const dy = offBy(w, now);
    if (w === aim) { glide(dy); return; }
    if (Math.abs(dy) >= 0.5) regrip(w, dy);
    if (w.left !== undefined) {
      const dx = paper.getBoundingClientRect().left - scroller.getBoundingClientRect().left - w.left;
      if (Math.abs(dx) >= 0.5) scroller.scrollLeft += dx;
    }
    kept = { on: w, top: scroller.scrollTop };
  }
  /** Pivot sous le pointeur (pincement, molette) : la ligne qui s'y trouve. */
  function pointerSpot(at: Spot) {
    const on = onScreen() ? markLine(scroller.getBoundingClientRect().top + at.y) : null;
    if (on) on.fix = at.y;
    return on && { ...at, on };
  }
  /** Pivot sans pointeur : ce qu'on regarde. */
  function gazeSpot() {
    const on = onScreen() ? gaze() : null;
    if (!on) return null;
    const host = scroller.getBoundingClientRect(), b = paper.getBoundingClientRect();
    const r = on.idx !== null && markCaret() ? charRect(paraNode(on.idx)!, on.at) : null;
    const mid = (Math.max(b.left, host.left) + Math.min(b.right, host.left + scroller.clientWidth)) / 2;
    return { x: (r ? r.left : mid) - host.left, y: on.idx === null ? b.top - host.top : on.fix, on };
  }
  // Feuilles et numéros de ligne sont dessinés par
  // rapport au coin de la page ; leurs calques suivent la page quand elle
  // se recentre (panneau élargi ou rétréci, marge des fiches qui apparaît,
  // retour sur la surface) sans refaire la mise en page.
  let laidOutHidden = false;
  function followPaper() {
    const left = paper.offsetLeft, x = `${left}px`, y = `${paper.offsetTop}px`;
    for (const l of [sheets, lnLayer, signLayer]) {
      if (l.style.left !== x) l.style.left = x;
      if (l.style.top !== y) l.style.top = y;
    }
    if (!stretch) placeRuler(left - scroller.scrollLeft);
  }

  // ------------------------------------------------------------- règle
  // Elle suit la feuille (docx_ruler.ts la dessine) : sa place quand la page
  // s'étire, se recentre ou défile de côté, ses repères quand le curseur change
  // de paragraphe.
  const RULER_KEY = "docxRuler";
  let ruled = (() => { try { return localStorage.getItem(RULER_KEY) !== "0"; } catch { return true; } })();
  document.body.classList.toggle("no-ruler", !ruled);
  const rulerBar = AtelierDocxRuler.mount($("ruler"), scroller, {
    move(mark, value) {
      if (mark === "marginLeft" || mark === "marginRight") structural(async () => { const { idx } = rulerFace; await sendOp({ op: "page_margins", ...(idx === undefined ? {} : { paragraph: ref(idx) }), margins: { [mark === "marginLeft" ? "left" : "right"]: value } }); });
      else if (pageSel()) applyPara({ [mark]: value });
      else placeRuler();
    },
    open: () => askPara(),
  });
  /** Bord gauche de la feuille dans la vue, et taille d'un point. */
  const rulerAt = { x: 0, pt: 0 };
  /** Le paragraphe du curseur : sa cellule et ses retraits. */
  let rulerFace: { idx?: number; td?: HTMLElement | null; para?: { left: number; first: number; right: number; mixed: boolean } | null } = {};
  function placeRuler(x = rulerAt.x, pt = ptPx) {
    rulerAt.x = x;
    rulerAt.pt = pt;
    const pg = model?.page, { td, para } = rulerFace;
    if (!ruled) return;
    // Elle suit la feuille du curseur : couchée, elle est plus large.
    const own = pg && (rulerFace.idx === undefined ? pg : pageFor(rulerFace.idx)), side = own ? inset(own) : 0, box = td && cellBox(td);
    rulerBar.show(own ? { x: x + side * pt, pt, width: own.width, left: own.left, right: own.right, cell: box && { at: box.at - side, wide: box.wide }, para } : null);
  }
  /** Où le texte d'une cellule commence, et sa largeur, en points : relus quand
   *  le curseur change de cellule, ou la page de taille (les marges d'une
   *  cellule ne grandissent pas avec elle). */
  let cellSpot: { td: HTMLElement; pt: number; at: number; wide: number } | null = null;
  function cellBox(td: HTMLElement) {
    // Retirée, endormie ou étirée, elle ne se mesure pas : sa dernière mesure reste.
    if ((cellSpot?.td !== td || cellSpot.pt !== ptPx) && td.isConnected && !stretch && !chunkOf(td)?.off) {
      const r = td.getBoundingClientRect(), s = getComputedStyle(td), px = (v: string) => parseFloat(v) || 0;
      // Un filet est à moitié à la cellule voisine.
      const from = r.left + px(s.borderLeftWidth) / 2 + px(s.paddingLeft), to = r.right - px(s.borderRightWidth) / 2 - px(s.paddingRight);
      cellSpot = { td, pt: ptPx, at: (from - paper.getBoundingClientRect().left) / ptPx, wide: (to - from) / ptPx };
    }
    return cellSpot?.td === td ? cellSpot : null;
  }
  /** Les repères disent les retraits du premier paragraphe choisi ; plus clairs quand les autres en ont d'autres. */
  function aimRuler(sel: Sel, c: Common | null) {
    const idx = parasOf({ a: sel.a, b: sel.a })[0], p = model!.paragraphs[idx], l = p?.look;
    rulerFace = !p ? {} : {
      idx,
      td: p.cell ? paraNode(idx)?.closest<HTMLElement>("td,th") : null,
      para: locked() ? null : { left: l?.left ?? 0, first: l?.first ?? 0, right: l?.right ?? 0, mixed: !c || [c.left, c.first, c.right].includes(null) },
    };
    placeRuler(rulerAt.x, rulerAt.pt);
  }
  function toggleRuler() {
    ruled = !ruled;
    try { if (ruled) localStorage.removeItem(RULER_KEY); else localStorage.setItem(RULER_KEY, "0"); } catch { /* choix gardé pour la session */ }
    settleStretch();
    const top = scroller.getBoundingClientRect().top;
    holdPlace();
    document.body.classList.toggle("no-ruler", !ruled);
    followPaper();
    layoutCards();
    restorePlace();
    // Le haut de la vue monte ou descend avec elle ; le texte reste où on le lit.
    nudge(scroller.getBoundingClientRect().top - top);
  }
  let aside = 0;
  scroller.addEventListener("scroll", () => {
    if (stretch || scroller.scrollLeft === aside) return;
    aside = scroller.scrollLeft;
    placeRuler(paper.offsetLeft - aside);
  }, { passive: true });

  // Barre d'état : page, mots, revue, enregistrement, signature et zoom.
  foot.innerHTML = `<button class="fb" id="ftPage" aria-haspopup="dialog" data-tooltip="Aller à une page"></button><button class="fb far4" id="ftWords" aria-haspopup="dialog" data-tooltip="Compte des mots et des caractères"></button><button class="fb far3" id="ftOpen"></button>
    <span class="sp"></span>
    <button id="ftWord" aria-label="Ouvrir dans Microsoft Word" data-tooltip="Voir ce document dans Microsoft Word (copie de lecture, à jour)">${ic("ext", 12)}<span class="far2">Ouvrir dans Word</span></button>
    <span class="sv" id="ftSave" role="status" aria-live="polite"></span>
    <button class="fb far1" id="who" aria-haspopup="dialog" data-tooltip="Nom inscrit sur tes retouches et commentaires"></button>
    <span class="zoom" id="zoom" role="group" aria-label="Zoom" hidden><button class="z-step" data-z="out" aria-label="Zoom arrière" data-tooltip="Zoom arrière (⌘−)">${ic("minus", 12)}</button><button class="z-pct" id="zoomPct" aria-haspopup="menu" data-tooltip="Choisir le zoom"></button><button class="z-step" data-z="in" aria-label="Zoom avant" data-tooltip="Zoom avant (⌘+)">${ic("plus", 12)}</button></span>`;
  const zoomEl = $("zoom");
  const zoomLabel = zoomEl.querySelector(".z-pct") as HTMLElement;
  function showZoom(px: number) {
    say("zoomPct", `${Math.round(px / PT * 100)} %`);
    zoomLabel.classList.toggle("on", typeof zoom !== "number");
  }
  zoomEl.querySelector('[data-z="out"]')!.addEventListener("click", () => setZoom(zoomPct() - ZOOM_STEP));
  zoomEl.querySelector('[data-z="in"]')!.addEventListener("click", () => setZoom(zoomPct() + ZOOM_STEP));
  zoomLabel.addEventListener("click", () => showMenu(zoomLabel, [
    { label: "Largeur de page", key: "⌘0", on: zoom === null, run: () => setZoom(null) },
    { label: "Page entière", on: zoom === "page", run: wholePage },
    { label: "", sep: true },
    ...[75, 100, 125, 150].map((n) => ({ label: `${n} %`, on: typeof zoom === "number" && Math.round(zoom) === n, run: () => setZoom(n) })),
  ], true, 200));
  /** La page qu'on lit, entière et posée en haut de la vue. */
  function wholePage() {
    const n = pageNow();
    setZoom("page");
    goPage(n);
  }
  // Pincer sur le pavé tactile, ou molette avec ⌘ ou ⌃ : la page grandit sous
  // le pointeur. WebKit (macOS) envoie ses gestes, Chromium et WebKitGTK une
  // molette avec ⌃.
  let pinch: { pct: number; at: Spot } | null = null;
  const spotOf = (e: MouseEvent): Spot => { const b = scroller.getBoundingClientRect(); return { x: e.clientX - b.left, y: e.clientY - b.top }; };
  scroller.addEventListener("wheel", (e) => {
    if (!(e.ctrlKey || e.metaKey) || !model?.page) return;
    e.preventDefault();
    const d = e.deltaMode === WheelEvent.DOM_DELTA_LINE ? e.deltaY * 16 : e.deltaY;
    if (!pinch && d) setZoom(zoomNow() * Math.exp(-clamp(d, -12, 12) * 0.01), spotOf(e));
  }, { passive: false });
  const onGesture = (type: string, run: (e: MouseEvent & { scale: number }) => void) => scroller.addEventListener(type, (e) => {
    if (!model?.page) return;
    e.preventDefault();
    run(e as MouseEvent & { scale: number });
  });
  onGesture("gesturestart", (e) => { pinch = { pct: zoomNow(), at: spotOf(e) }; });
  onGesture("gesturechange", (e) => { if (pinch) setZoom(pinch.pct * e.scale, pinch.at); });
  onGesture("gestureend", () => { pinch = null; settleStretch(); });
  document.addEventListener("keydown", (e) => {
    if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
    if (e.key === "=" || e.key === "+") { e.preventDefault(); setZoom(zoomPct() + ZOOM_STEP); }
    else if (e.key === "-") { e.preventDefault(); setZoom(zoomPct() - ZOOM_STEP); }
    else if (e.key === "0") { e.preventDefault(); setZoom(null); }
    // La surface Documents masque sa liste : le raccourci part du panneau aussi.
    else if (e.key === "\\" && parent !== window) { e.preventDefault(); parent.postMessage({ type: "atelier-docs-toggle-list" }, "*"); }
  });
  /** Ce que le style et le paragraphe donnent, hors sa police, son interligne (`dressLines`) et ses espaces (`dressSpace`). */
  function applyLook(el: HTMLElement, l: Look) {
    const u = (v: number) => `calc(var(--pt) * ${v})`;
    const st = el.style;
    if (l.b) st.fontWeight = "bold";
    if (l.i) st.fontStyle = "italic";
    if (l.caps) st.textTransform = "uppercase";
    if (l.color && l.color !== "000000") { el.classList.add("ink"); st.setProperty("--ink", `#${l.color}`); }
    dressLetters(st, l);
    if (l.left) st.paddingLeft = u(l.left);
    if (l.right) { st.paddingRight = u(l.right); st.setProperty("--pr", u(l.right)); }
    if (l.first) st.textIndent = u(l.first);
    if (l.no_ln) el.dataset.noLn = "1";
    if (l.align && l.align !== "left") el.classList.add(`a-${l.align}`);
  }

  // --------------------------------------------- mise en page par morceaux
  // Un manuscrit de 400 feuilles ne se remet pas en page à chaque geste :
  // glisser un intervalle dans 8 000 paragraphes d'un seul tenant coûtait
  // 11 ms, et il en faut un par feuille (ouverture en 11 s, Entrée en 4 s au
  // début du document, 2026-12-22). Le texte est donc rangé par morceaux de
  // deux ou trois feuilles (`.d-k`) :
  // - un morceau se mesure une fois, comme si le texte coulait sans feuilles ;
  // - docx_pages.ts en tire toutes les coupures par le calcul, page intacte ;
  // - seuls les morceaux proches de la vue reçoivent leurs intervalles et se
  //   dessinent. Les autres dorment (`content-visibility`) à leur hauteur
  //   calculée, et se mesurent en fond, par petites tranches.
  // Rien ne se lit donc à l'écran dans un morceau endormi : sa place vient des
  // mesures (`topOf`, `spotOf`), ou on le réveille d'abord (`attend`).
  type Cut = import("./docx_pages").DocxCut;
  type Block = import("./docx_pages").DocxBlock & {
    /** Haut dans le morceau, sans les intervalles. */
    at: number;
    /** Paragraphe ou rangée, et ce devant quoi se glisse son intervalle (la note entière pour son premier paragraphe). */
    el: HTMLElement;
    host: HTMLElement;
    /** Compté par les numéros de ligne. */
    num: boolean;
    /** Où tombe son texte, de gauche à droite et de haut en bas : ce qu'on a
     *  dessiné dessus reste juste tant que c'est pareil. */
    trace?: string;
    /** Haut des lettres ordinaires de chaque ligne, depuis le haut du bloc ; NaN sans lettres. */
    ink?: number[];
  };
  /** Place dans le texte d'un paragraphe : un caractère, ou un objet entier.
   *  `y` : sa hauteur dans le paragraphe sans intervalles. */
  type Mark = { node: Node; at: number; y?: number };
  /** Intervalle posé dans la page : avant le bloc `b` (`line` 0) ou avant une
   *  de ses lignes. `see` : le début de cette ligne, et un mot de celle d'avant
   *  si elle tient un dessin, tant qu'on n'a pas vu où ils tombent. */
  type Gap = { el: HTMLElement; b: number; line: number; h: number; see?: { head: Mark; word: Mark | null } };
  /** Objet du corps hors du fil du texte : le bloc et la ligne où il s'ancre,
   *  qui disent sa feuille ; `nth`, son rang dans ce paragraphe (-1 : un cadre).
   *  Si le texte ne le contourne pas : `top` et `h`, sa place depuis le haut du
   *  bloc, et `slip`, de combien le bord du papier l'a retenu. */
  type Hung = { el: HTMLElement; b: number; line: number; nth: number; k?: number; top?: number; h?: number; slip?: number };
  /** Recherche des feuilles où les objets d'un morceau se tiennent (`restless`) :
   *  combien le texte en contourne, dans l'ordre, sur quelle feuille chacun s'est
   *  posé, ceux qu'on a déjà essayés sans les suivants, où était le morceau, le
   *  nombre de tours, et les coupures vues depuis que ces feuilles tiennent. */
  type Seek = { known: number; want: number[] | null; tried: Set<number>; top: number; laps: number; past: { key: string; cuts: [number, number][] }[] };
  type WrapSheet = import("./docx_wrap").WrapSheet;
  type Chunk = {
    el: HTMLElement;
    blocks: Block[];
    /** Hauteur sans les intervalles, et somme de ses intervalles. */
    h: number;
    add: number;
    /** Haut dans la page, sans puis avec les intervalles. */
    y: number;
    top: number;
    /** Rang de son premier bloc dans la coupe. */
    from: number;
    /** Mesuré à la taille courante ; sinon ses mesures sont une estimation. */
    exact: boolean;
    /** Texte refait à la même hauteur : à relire en fond, rien ne presse. */
    stale: boolean;
    /** Lignes toutes à refaire (taille, police, vue) : ses intervalles ne tombent plus entre deux lignes. */
    loose: boolean;
    off: boolean;
    /** Notes et en-têtes particuliers : après le corps. */
    end?: boolean;
    /** Sa section. */
    sect: number;
    /** Coupures voulues (`b` depuis son premier bloc), et intervalles posés. */
    cuts: Cut[];
    gaps: Gap[];
    /** Objets hors du fil de son texte. */
    hung: Hung[];
    /** Refait parce qu'un objet a changé de feuille, pas son texte. */
    lap: boolean;
    seek: Seek | null;
    /** Lignes que leur image envoie à la feuille suivante ; 0 : le paragraphe entier. */
    sent: Map<HTMLElement, number>;
    /** Ce qu'étaient sa place, ses coupes, ses lignes et ses objets quand la recherche a fini. */
    calm: string;
    /** Ses lignes et ses objets, en une phrase ; vide : à relire. */
    form: string;
    /** Son texte mesuré sans les objets qu'il contourne ; null : il a changé depuis. */
    plain: { blocks: Block[]; hung: Hung[]; h: number } | null;
    /** Hauteur écrite quand il s'est endormi. */
    css: number;
    tries: number;
    /** Numéro de sa première ligne, et la feuille où elle tombe. */
    line: number;
    sheet: number;
    marge: HTMLElement | null;
    sig: string;
    /** Ses marques de mise en forme, quand on les montre. */
    signs: SVGSVGElement | null;
  };
  let chunks: Chunk[] = [];
  /** Élément de chaque paragraphe, par rang. */
  let byRank: HTMLElement[] = [];
  const chunkAt = new WeakMap<Element, Chunk>();
  const blockAt = new WeakMap<Element, Block>();
  /** Place des passages suivis et commentés, relevée avec le reste : [haut dans le morceau sans intervalles, hauteur, échelle du relevé]. */
  const spots = new WeakMap<Element, [number, number, number]>();
  /** Paragraphes retouchés sur place (IME, équation, image) : les intervalles qu'ils portent sont à reprendre. */
  const touched = new Set<HTMLElement>();
  /** Morceaux à garder éveillés où qu'ils soient, jusqu'à l'heure dite : le
   *  passage qu'on va montrer, une retouche loin de la vue. */
  const extra = new Map<Chunk, number>();
  /** Une mesure a changé depuis la dernière coupe. */
  let due = false;
  /** Passe demandée pendant un étirement : elle attend sa fin. */
  let waiting = false;
  /** Juste après un zoom : d'abord la vue, le voisinage à l'image suivante. */
  let tight = false;
  let boxes = 0;
  let pageCount = 1;
  let linesFrame = 0;
  /** Compte des mises en page : ce qui garde des hauteurs les relit quand il change. */
  let passes = 0;

  const CHUNK_LINES = 120, CHUNK_BLOCKS = 64;
  function newChunk(sect = sects().length - 1): Chunk {
    const el = document.createElement("div");
    // Un morceau neuf dort : ouvrir un manuscrit ne met en page que ce qu'on voit.
    const off = !!model?.page;
    el.className = off ? "d-k off" : "d-k";
    const c: Chunk = { el, blocks: [], h: 0, add: 0, y: 0, top: 0, from: 0, exact: false, stale: false, loose: false, off, sect, cuts: [], gaps: [], hung: [], lap: false, seek: null, sent: new Map(), calm: "", form: "", plain: null, css: -1, tries: 0, line: 1, sheet: 0, marge: null, sig: "", signs: null };
    chunkAt.set(el, c);
    return c;
  }
  /** Morceau d'un nœud ; null hors du texte, dans l'en-tête ou le pied épinglés, ou sans feuilles. */
  function chunkOf(n: Node | null | undefined): Chunk | null {
    const k = n && model?.page ? (n instanceof Element ? n : n.parentElement)?.closest(".d-k") : null;
    return (k && chunkAt.get(k)) || null;
  }
  /** Échelle de l'image en cours : la page s'étire pendant un zoom ou un glissement. */
  const kNow = () => (stretch ? stretchPt / ptPx : 1);
  /** Retire ce qu'un morceau dessine autour de son texte. */
  function unlay(c: Chunk) {
    c.marge?.remove();
    c.signs?.remove();
    c.marge = c.signs = null;
    c.sig = "";
  }

  function wake(c: Chunk) {
    if (!c.off) return;
    c.off = false;
    c.el.classList.remove("off");
    c.el.style.removeProperty("height");
  }
  /** Endort un morceau à la hauteur `h`, celle que le calcul lui donne. */
  function doze(c: Chunk, h = c.h + c.add) {
    if (!c.off) {
      c.off = true;
      c.el.classList.add("off");
      unlay(c);
      c.css = -1;
    }
    if (Math.abs(h - c.css) > 0.004) { c.css = h; c.el.style.height = `${h}px`; }
  }

  // ---- mesurer
  const NO_LOOK: Look = {};
  const lookOf = (el: HTMLElement): Look => model!.paragraphs[Number(el.dataset.idx)]?.look || NO_LOOK;
  const layFor = (el: Element) => lays.get(el) || Spacing.layOf([], NO_LOOK);
  /** Lignes d'un paragraphe (docx_spacing.ts), en px. */
  const lineOf = (el: Element) => {
    const { high, need, due, ink, drop, up } = layFor(el), px = ptPx;
    return { high: high * px, need: need * px, due: due * px, ink: ink * px, drop: drop * px, up };
  };
  /** Espace que montre un paragraphe avant (0) ou après lui (1), en px. */
  const spaceOf = (el: HTMLElement, side: 0 | 1 = 0) => (spaces[2 * Number(el.dataset.idx) + side] || 0) * ptPx;
  /** Les blocs d'un morceau, dans l'ordre : paragraphes, rangées de tableau, notes, en-têtes particuliers. */
  function eachBlock(c: Chunk, on: { para(el: HTMLElement, host: HTMLElement, box: number): void; row(tr: HTMLElement): void; gap?(g: HTMLElement): void; aside?(el: HTMLElement): void }) {
    const run = (root: Element, first: HTMLElement | null, box: number) => {
      let host = first;
      for (const x of Array.from(root.children) as HTMLElement[]) {
        const k = x.classList;
        if (k.contains("d-p")) { on.para(x, host || x, box); host = null; }
        else if (k.contains("d-gap")) on.gap?.(x);
        // Ce que le texte contourne part avec le paragraphe qui le suit.
        else if (k.contains("d-ex") || k.contains("d-fr")) { host ||= x; if (k.contains("d-fr")) on.aside?.(x); }
        else if (x.tagName === "TABLE") {
          host = null;
          for (const tr of Array.from((x as HTMLTableElement).rows)) if (tr.classList.contains("d-gap")) on.gap?.(tr); else on.row(tr);
        } else if (k.contains("d-notes")) run(x, null, 0);
        // Une note emporte son numéro, un en-tête particulier son étiquette.
        else if (k.contains("d-note")) run(x.lastElementChild!, x, ++boxes);
        else if (k.contains("d-zone")) run(x, x, ++boxes);
      }
    };
    run(c.el, null, 0);
  }
  const paraBlock = (c: Chunk, el: HTMLElement, host: HTMLElement, box: number, at: number, lead: number, lines: number[], h: number): Block => {
    const l = lookOf(el);
    return {
      y: 0, at, lead, lines, h, lh: lineOf(el).high, before: spaceOf(el), box, el, host,
      num: el.parentElement === c.el && !l.no_ln,
      next: l.keep_next, whole: l.keep_lines, loose: l.widow_off, fresh: l.page_break_before,
    };
  };
  const rowBlock = (tr: HTMLElement, at: number, h: number, trace?: string): Block => {
    // Comme Word, le premier paragraphe d'une rangée dit si elle reste avec la suivante.
    const first = tr.querySelector<HTMLElement>(".d-p");
    return { y: 0, at, lead: 0, lines: [], h, lh: 0, before: 0, box: 0, row: true, next: !!first && lookOf(first).keep_next, el: tr, host: tr, num: false, trace };
  };
  /** Hauteur de l'en-tête que chaque rangée d'un tableau du corps retrouve
   *  au-dessus d'elle quand elle ouvre une feuille. */
  function repeatHeads(c: Chunk, blocks: Block[]) {
    if (c.end) return;
    let table: Element | null = null, head = 0, r = 0, tall = 0;
    for (const bl of blocks) {
      if (!bl.row) continue;
      const own = bl.el.closest("table");
      if (own !== table) {
        table = own;
        const at = Tables.drawnOf(own);
        head = at ? Tables.headRows(at.shape) : 0;
        r = at && head ? at.rows.indexOf(bl.el as HTMLTableRowElement) : 0;
        tall = 0;
      }
      if (r++ < head) tall += bl.h; else if (tall) bl.head = tall;
    }
  }
  /** Place des cellules d'une rangée. Les colonnes se règlent sur leur texte :
   *  une lettre dans une rangée peut déplacer toutes les autres. */
  const colsOf = (tr: HTMLTableRowElement, left: number) => Array.from(tr.cells, (td) => {
    const q = td.getBoundingClientRect();
    return `${(q.left - left).toFixed(1)}:${q.width.toFixed(1)}:${q.height.toFixed(1)}`;
  }).join(" ");
  function keepBlocks(c: Chunk, blocks: Block[]) {
    c.blocks = blocks;
    for (const bl of blocks) { blockAt.set(bl.el, bl); if (bl.host.classList.contains("d-fr")) blockAt.set(bl.host, bl); }
    due = true;
  }

  /** Hauteurs probables d'un morceau jamais mesuré, d'après la longueur de
   *  ses textes : assez justes pour la barre de défilement, le temps que la
   *  mesure passe. */
  function guess(c: Chunk) {
    const px = ptPx;
    const wide = colOf(pageOf(c));
    const blocks: Block[] = [];
    let y = 0;
    /** Lignes probables d'un paragraphe large de `width` points : [avant, lignes, dernière en bas, après]. */
    const tall = (el: HTMLElement, width: number) => {
      const idx = Number(el.dataset.idx), p = model!.paragraphs[idx];
      if (veiled(idx)) return { lines: [], h: 0 };
      const l = p.look || NO_LOOK, lh = lineOf(el).high, size = lays.get(el)?.base.size || 10;
      const room = Math.max(24, width - (l.left || 0) - (l.right || 0));
      const lines: number[] = [];
      let at = spaceOf(el);
      for (const s of p.segments) if (s.media && s.height && !s.float) { const h = s.height * 0.75 * px; lines.push(at, at + h); at += h; }
      const chars = Number(el.dataset.len);
      for (let n = Math.ceil(chars * size * 0.46 / room) || (lines.length ? 0 : 1); n > 0; n--) { lines.push(at, at + lh); at += lh; }
      return { lines, h: at + spaceOf(el, 1) };
    };
    eachBlock(c, {
      para: (el, host, box) => {
        const { lines, h } = tall(el, wide);
        blocks.push(paraBlock(c, el, host, box, y, 0, lines, h));
        y += h;
      },
      row: (tr) => {
        const at = Tables.drawnOf(tr.parentElement?.parentElement), r = at ? at.rows.indexOf(tr as HTMLTableRowElement) : -1;
        const cells = at?.cells[r] || Array.from((tr as HTMLTableRowElement).cells);
        const row = at?.shape.rows[r];
        let h = 0;
        cells.forEach((td, k) => {
          // Une cellule fusionnée s'étale sur plusieurs rangées : elle n'en grandit aucune.
          if ((row?.cells[k]?.rows ?? 1) !== 1) return;
          const pad = at && row ? at.shape.looks[row.cells[k]?.look || 0]?.pad : null;
          let s = 0;
          for (const el of Array.from(td.querySelectorAll<HTMLElement>(".d-p"))) s += tall(el, at ? Tables.roomOf(at.shape, r, k) : wide / cells.length - 12).h;
          if (s) h = Math.max(h, s + (pad ? (pad[0] + pad[2]) * px : 9));
        });
        if (h && row?.height) h = row.exact ? row.height * px : Math.max(h, row.height * px);
        blocks.push(rowBlock(tr, y, h));
        y += h;
      },
    });
    c.h = AtelierDocxPages.snap(y);
    repeatHeads(c, blocks);
    keepBlocks(c, blocks);
  }

  // ---- tabulations (docx_tabs.ts)
  /** Ce qui règle les tabulations d'un paragraphe, tel que la page le montre : un retrait
   *  négatif s'y arrête à la marge. */
  function tabRule({ look = {}, align }: Para): import("./docx_tabs").DocxTabRule {
    const { compat } = model!;
    return { left: Math.max(0, look.left || 0), right: Math.max(0, look.right || 0), first: look.first || 0, tabs: look.tabs || [], every: compat?.tab ?? 36, align: align || look.align, old: (compat?.mode ?? 15) < 15 };
  }
  const tabHost = (): import("./docx_tabs").DocxTabHost => ({ pt: ptPx, sheet: paper.getBoundingClientRect().left, key: `${ptPx}|${view}`, lines: (el) => AtelierDocxCaret.lines(el, true) });
  /** Pose les tabulations sous ces boîtes. Vrai si l'une d'elles a bougé. Un paragraphe
   *  coupé par une image garde celles que `wrapPage` lui a données. */
  function seatTabs(roots: readonly HTMLElement[]): boolean {
    // Page étirée sous la main : rien ne s'y mesure, une passe la suit.
    if (stretch) return false;
    const held = composing ? byRank[composing.idx] : null;
    const list = roots.flatMap((el) => [el, ...Array.from(el.querySelectorAll<HTMLElement>("[data-tabs]"))]).filter((p) => p.dataset.tabs && p !== held && !p.querySelector(".d-pad"));
    return !!list.length && Tabs.seat(list, tabHost());
  }
  /** Pose les tabulations de ces boîtes et écarte leur texte des objets, jusqu'à ce que
   *  l'un ne dérange plus l'autre. */
  function arrange(list: { el: HTMLElement; page: () => import("./docx_wrap").WrapPage }[]) {
    for (let turn = 0; list.length && turn < 4; turn++) {
      if (!seatTabs(list.map((x) => x.el)) && turn) return;
      list = list.filter(({ el, page }) => Wrap.around(el, page()));
    }
  }

  // ---- ce que le texte contourne
  const Wrap = AtelierDocxWrap;
  const wrapPage = (c: Chunk | null, hurt?: (p: Element) => void) => ({
    pt: ptPx,
    sheet: (el: HTMLElement, p: HTMLElement) => c && sheetBy(c, el, p),
    gap: (g: HTMLElement) => struts.get(g)?.h ?? g.getBoundingClientRect().height,
    held: composing ? byRank[composing.idx] : null,
    line: lineOf,
    worn: (p: HTMLElement) => !!c?.loose || touched.has(p),
    hurt,
    tabs: (p: HTMLElement) => { if (p.dataset.tabs) Tabs.freeze(p, tabHost()); },
  });
  /** Ligne du paragraphe `p` où s'ancre `el`, posé hors du fil du texte. */
  function anchorLine(p: HTMLElement, el: HTMLElement, lines: ArrayLike<number>): number {
    const off = Number(el.dataset.off) || 0, at = off ? domOf({ idx: Number(p.dataset.idx), off }) : null;
    if (!at) return 0;
    const t = at.node as Text;
    const q = t.nodeType === 3 ? glyphRect(document.createRange(), t, Math.max(0, Math.min(at.offset, t.length - 1)))
      : (at.node.childNodes[at.offset] as HTMLElement | undefined)?.getBoundingClientRect?.();
    if (!q?.height) return 0;
    const y = (q.top + q.bottom) / 2 - p.getBoundingClientRect().top;
    let i = 0;
    while (2 * i + 2 < lines.length && lines[2 * i + 2] < y) i++;
    return i;
  }
  /** Les objets du corps hors du fil du texte, dans l'ordre. */
  function hang(c: Chunk, blocks: Block[]): Hung[] {
    const all = Array.from(c.el.querySelectorAll<HTMLElement>(".fl,.d-fb")), out: Hung[] = [];
    if (!all.length) return out;
    const rank = new Map<Element, number>(blocks.map((bl, b) => [bl.el, b]));
    let n = 0;
    for (const el of all) {
      const frame = el.classList.contains("d-fb"), p = frame ? Wrap.next(el.parentElement!) : el.parentElement!;
      const b = p && p.parentElement === c.el ? rank.get(p) : undefined;
      if (!p || b === undefined || !el.getClientRects().length) continue;
      const s: Hung = { el, b, line: frame ? 0 : anchorLine(p, el, blocks[b].lines), nth: frame ? -1 : Number(el.dataset.fig) };
      if (el.classList.contains("d-wr")) s.k = n++;
      else {
        const q = el.getBoundingClientRect();
        s.top = q.top - p.getBoundingClientRect().top;
        s.h = q.height;
      }
      out.push(s);
    }
    return out;
  }
  /** Relève les lignes que rien ne sépare de la précédente, sinon un objet ancré
   *  à elles ou plus bas : il va sur leur feuille, et elles restent dessous. */
  function airs(c: Chunk) {
    const holes = Wrap.stays(c.el).flatMap(({ el, hole }) => { const s = hole && c.hung.find((x) => x.el === el); return s ? [{ s, t: hole!.t, b: hole!.b }] : []; });
    for (const { b: low } of holes) {
      const b = c.blocks.findIndex((bl) => (bl.row ? bl.at : bl.at + (bl.lines[bl.lines.length - 2] ?? -Infinity)) >= low - 1), bl = c.blocks[b];
      if (!bl) continue;
      let line = 0;
      while (!bl.row && bl.at + bl.lines[2 * line] < low - 1) line++;
      const up = c.blocks[b - 1];
      if (bl.row ? !up || bl.air : !line || bl.air?.some((x) => x[0] === line)) continue;
      const top = bl.row ? bl.at : edgeOf(c, { b, line });
      let foot = bl.row ? up.at + up.h : edgeOf(c, { b, line }, true);
      for (const h of holes) if (h.t < top && (h.s.b < b || (h.s.b === b && h.s.line < line))) foot = Math.max(foot, h.b);
      if (top - foot > 1) (bl.air ||= []).push([line, top - foot]);
    }
  }
  /** Hauteur d'une coupure dans le morceau, sans ses intervalles : le haut de
   *  la ligne qui la suit, ou le bas de celle qui la précède (`foot`). */
  function edgeOf(c: Chunk, g: { b: number; line: number }, foot = false): number {
    const bl = c.blocks[g.b], { lines, tops } = bl, k = g.line;
    if (!k) return bl.at - bl.lead;
    // Jamais mesuré, un paragraphe n'a que des lignes bout à bout.
    if (!tops) return bl.at + lines[foot ? 2 * k - 1 : 2 * k];
    // Ce que le texte contourne peut écarter une ligne de celle d'avant.
    return bl.at + (foot ? Math.min(tops[k], Math.max(tops[k - 1] + bl.lh, lines[2 * k - 1])) : tops[k]);
  }
  /** La feuille où la dernière coupe pose la ligne `line` du bloc `b`, en hauteurs du morceau sans ses intervalles, et son rang. */
  function sheetOf(c: Chunk, b: number, line: number): WrapSheet & { nth: number } {
    const bl = c.blocks[b];
    let over = c.top, to = Infinity;
    for (const g of c.cuts) {
      if (g.b > b || (g.b === b && g.line > line)) { to = edgeOf(c, g) - (c.blocks[g.b].air?.find((x) => x[0] === g.line)?.[1] || 0); break; }
      over += g.h;
    }
    if (to === Infinity) { const g = chunks[chunks.indexOf(c) + 1]?.cuts[0]; if (g && !g.b && !g.line) to = c.h; }
    const { nth, pg, top, high } = leafAt(over + bl.at + (bl.lines[2 * line] ?? bl.before) + 0.5), up = top - over;
    return { nth, up, down: up + high, from: up + pg.top * ptPx, to };
  }
  /** La feuille d'un objet qui compte sa hauteur depuis `p` ; `null` : il n'est
   *  pas dans le corps ; `undefined` : il n'y était pas à la dernière coupe, ou
   *  le texte se coupe d'abord sans lui. */
  function sheetBy(c: Chunk, el: HTMLElement, p: HTMLElement): WrapSheet | null | undefined {
    if (p.parentElement !== c.el) return null;
    // Redessiné depuis, son paragraphe garde son bloc, et lui son rang.
    const b = c.blocks.indexOf(blockAt.get(p)!), nth = el.classList.contains("d-fb") ? -1 : Number(el.dataset.fig);
    const s = c.hung.find((x) => x.el === el) || c.hung.find((x) => x.b === b && x.nth === nth);
    return s && !(c.seek && s.k! >= c.seek.known) ? sheetOf(c, s.b, s.line) : undefined;
  }
  /** Met les objets hors du fil du texte, et ce qui garde leur place, à leur
   *  hauteur sous les intervalles posés. Vrai si l'un a bougé. */
  function seat(c: Chunk): boolean {
    if (!c.hung.length) return Wrap.sink(c.el);
    let moved = false;
    /** Ce que les intervalles ajoutent entre le haut de `p` et `y` px plus bas ;
     *  ce qui finit là (`low`) s'arrête avant celui qui s'y ouvre. La dernière
     *  ligne d'une feuille s'étire jusqu'à la suivante : ce qui commence entre
     *  les deux descend dessous, 2 px plus bas (le jeu des étais). */
    const by = (p: HTMLElement, y: number, low: boolean) => {
      const b = c.blocks.indexOf(blockAt.get(p)!);
      let sum = 0;
      if (b >= 0) for (const g of c.gaps) {
        if (g.b < b || (g.b === b && !g.line)) continue;
        const foot = edgeOf(c, g, true) - c.blocks[b].at;
        if (foot > y + (low ? -0.5 : 0.5)) break;
        sum += g.h;
        if (!low && g.line && y < edgeOf(c, g) - c.blocks[b].at - 0.5) return sum + foot + 2 - y;
      }
      return sum;
    };
    for (const s of c.hung) {
      if (s.top === undefined) continue;
      const bl = c.blocks[s.b], on = sheetOf(c, s.b, s.line);
      const y = (s.el.dataset.py === undefined ? Math.max(bl.at, on.from) : on.up) + s.top, top = Wrap.stand(y, s.h!, on);
      s.slip = top - y;
      if (lower(s.el, top - bl.at - s.top + by(bl.el, on.from - bl.at, false))) moved = true;
    }
    for (const { el, p, from } of Wrap.stays(c.el)) if (lower(el, by(p, from - (blockAt.get(p)?.at || 0), false))) moved = true;
    return Wrap.sink(c.el, by) || moved;
  }
  /** Objets que le texte de ce morceau contourne. */
  const hugged = (c: Chunk) => c.hung.filter((s) => s.k !== undefined);
  /** Ce qui décide de leur feuille : la place du morceau dans la sienne et ses
   *  coupes, puis ses lignes et ce que les objets y prennent. */
  function keyOf(c: Chunk): string {
    c.form ||= [...Wrap.stays(c.el).map((x) => x.mark), "", ...c.blocks.map((bl) => `${bl.at.toFixed(1)},${bl.lines.length}`)].join(" ");
    return [(c.top - leafAt(c.top).top).toFixed(1), ...c.cuts.map((g) => `${g.b},${g.line}`), "", c.form].join(" ");
  }
  /** Les objets de ce morceau sont-ils à leur place, là où il est ? */
  const isCalm = (c: Chunk) => !c.hung.some((s) => s.k !== undefined) || (c.exact && !c.seek && keyOf(c) === c.calm);
  /** Le temps de `run`, le document se coupe sans que l'écran le sache. */
  function unseen<T>(run: () => T): T {
    const shown = chunks.map((c) => ({ c, top: c.top, cuts: c.cuts, add: c.add })), was = due, had = leaves;
    try { return run(); } finally {
      for (const { c, ...at } of shown) Object.assign(c, at);
      due = was;
      leaves = had;
    }
  }
  /** Un morceau n'a fait que changer de place : la recherche refaite par le
   *  calcul lui redonne-t-elle ce qu'il montre ? Son texte sans ses objets, coupé
   *  là où il est, dit leurs feuilles ; elles les laissent où ils sont. */
  function replay(c: Chunk, on: number[]): boolean {
    const plain = c.plain;
    if (!plain || c.stale || c.sent.size) return false;
    const now = { blocks: c.blocks, hung: c.hung, h: c.h };
    const first = unseen(() => {
      Object.assign(c, plain);
      cutAll(true);
      const got = hugged(c).map((s) => ({ el: s.el, at: sheetOf(c, s.b, s.line) }));
      Object.assign(c, now);
      return got;
    });
    const from = nthAt(c.top), top = (p: HTMLElement) => blockAt.get(p)?.at || 0;
    return first.length === on.length && first.every(({ at }, i) => at.nth - from === on[i])
      && !Wrap.off(c.el, { pt: ptPx, sheet: (el, p) => first.find((x) => x.el === el)?.at || sheetBy(c, el, p), top })
      && !Wrap.off(c.el, { pt: ptPx, sheet: (el, p) => sheetBy(c, el, p), top });
  }
  /** Un objet se tient sur la feuille de sa ligne, et les autres lignes s'en
   *  écartent : il dépend des coupures, et elles de lui. Le texte se coupe donc
   *  d'abord sans ses objets, puis avec, un tour après l'autre. Celui dont la
   *  ligne change alors de feuille l'en a chassée lui-même, si ceux d'avant n'y
   *  sont pour rien : son paragraphe part entier avec lui, comme dans Word. Une
   *  coupe qui hésite entre deux lignes garde la première. On repart toujours de
   *  rien : la page ne dépend pas du chemin (gestes au hasard, comparés à un
   *  dessin complet, 2026-12-23). Vrai quand la recherche est finie. */
  function restless(c: Chunk): boolean {
    const own = hugged(c);
    if (!own.length) return true;
    if (!c.exact) return false;
    const laid = Wrap.stays(c.el), key = keyOf(c);
    const rest = () => { c.seek = null; c.calm = key; return true; };
    if (!laid.length) return rest();
    const first = nthAt(c.top);
    const on = own.map((s) => sheetOf(c, s.b, s.line).nth - first), cuts = c.cuts.map((g): [number, number] => [g.b, g.line]);
    const again = () => { c.exact = false; c.lap = true; return false; };
    const over = (s: Seek) => { c.sent.clear(); for (const bl of c.blocks) delete bl.sent; s.tried.clear(); s.past = []; s.known = 0; s.top = c.top; return again(); };
    let s = c.seek;
    if (!s) {
      if (key === c.calm || replay(c, on)) return rest();
      s = c.seek = { known: 0, want: on, tried: new Set(), top: c.top, laps: 0, past: [] };
      // Un morceau neuf vient justement d'être coupé sans eux.
      if (c.sent.size || laid.some((x) => x.known)) return over(s);
    }
    if (s.known < Infinity) {
      if (!s.known && !c.sent.size) c.plain = { blocks: c.blocks, hung: c.hung, h: c.h };
      s.want = on;
      s.known = Infinity;
      return again();
    }
    const k = on.findIndex((n, i) => n !== s!.want![i]);
    // Une image plus haute que ce que sa feuille peut lui donner tournerait sans fin.
    const done = ++s.laps > 8 + 4 * own.length;
    if (k >= 0 && !done) {
      if (Math.abs(c.top - s.top) > 0.5) return over(s);
      const bl = c.blocks[own[k].b];
      if (k && !s.tried.has(k)) s.tried.add(k);
      else if (c.sent.get(bl.el) !== 0) { c.sent.set(bl.el, 0); bl.sent = 0; }
      else { s.want = on; return again(); }
      s.known = k;
      s.past = [];
      return again();
    }
    if (done || !Wrap.off(c.el, { pt: ptPx, sheet: (el, p) => sheetBy(c, el, p), top: (p) => blockAt.get(p)?.at || 0 })) return rest();
    const was = s.past.findIndex((x) => x.key === key), ring = was < 0 ? [] : s.past.slice(was);
    s.past.push({ key, cuts });
    if (ring.length) {
      const all = [cuts, ...ring.map((x) => x.cuts)];
      let i = 0;
      while (all.every((g) => g[i] && String(g[i]) === String(cuts[i]))) i++;
      const [b, line] = all.map((g) => g[i]).filter((g) => !!g).sort((x, y) => x[0] - y[0] || x[1] - y[1])[0] || [-1, 0];
      const bl = c.blocks[b], m = bl && c.sent.get(bl.el);
      if (bl && !bl.row && (m === undefined || line < m)) { c.sent.set(bl.el, line); bl.sent = line; s.past = []; due = true; return false; }
      if (ring.every((x) => key <= x.key)) return rest();
    }
    return again();
  }
  /** Hauteur mesurée d'un enfant de morceau. */
  const tall = (x: Element): number => (x.tagName === "TABLE" ? Array.from((x as HTMLTableElement).rows).reduce((h, tr) => h + (blockAt.get(tr)?.h || 0), 0) : blockAt.get(x)?.h || 0);
  /** Un flottant ne sort pas de son morceau : les blocs voisins qu'un objet
   *  touche encore viennent dans le sien. Vrai s'il en est venu. */
  function gather(c: Chunk): boolean {
    let moved = false;
    const take = (from: Chunk, want: number, first: boolean) => {
      for (let got = 0; got < want && from.el.childElementCount; ) {
        const x = (first ? from.el.firstElementChild : from.el.lastElementChild)!;
        got += tall(x);
        if (first) c.el.append(x); else c.el.prepend(x);
      }
      for (const k of [c, from]) { k.exact = false; soon(k); }
      if (!from.el.querySelector(".d-p")) { unlay(from); from.el.remove(); chunks.splice(chunks.indexOf(from), 1); }
      due = moved = true;
    };
    for (const band of Wrap.bands(c.el)) {
      const bl = blockAt.get(band.q), last = c.blocks[c.blocks.length - 1];
      if (!bl || !last || moved || c.end) continue;
      const k = chunks.indexOf(c), next = chunks[k + 1], prev = chunks[k - 1];
      const under = bl.at + band.b - (last.at + last.h);
      if (under > 1 && next && !next.end && next.sect === c.sect) take(next, under, true);
      else if (band.over > 1 && prev && prev.sect === c.sect && bl === c.blocks[0]) take(prev, band.over, false);
    }
    return moved;
  }

  /** Une police d'équation est arrivée après la mesure : les lignes qui en portent se remesurent. */
  function fontCame() {
    let late = false;
    for (const c of chunks) if (c.el.querySelector(".katex")) { c.exact = false; c.loose = late = true; c.tries = 0; }
    if (late || !model?.page) askLines();
  }
  /** Largeur des équations, relevée avec leurs lignes. Elle seule dit à coup sûr
   *  qu'une police est arrivée : dans WebKit sur le Mac, les signaux de
   *  « document.fonts » n'ont pas suffi (2026-12-23). */
  const eqWidth = new WeakMap<Element, number>();
  const eqWatch = new ResizeObserver((all) => {
    const came = all.some(({ target, contentRect: { width } }) => {
      const c = width ? chunkOf(target) : null;
      return !!c && c.exact && !c.off && Math.abs(width - eqWidth.get(target)!) > 0.05;
    });
    if (came) fontCame();
  });

  /** Mesure un morceau éveillé, page non étirée, sans compter les intervalles
   *  qu'il porte. Rend vrai si une hauteur, une ligne ou une règle a changé. */
  function measure(c: Chunk): boolean {
    const { linesFrom, trueLines, forcedLines } = AtelierDocxPages;
    // Hauteur gardée d'un étirement : le texte reprend la sienne.
    if (c.el.style.height) c.el.style.removeProperty("height");
    prop(c);
    const all = c.el.getBoundingClientRect(), top = all.top;
    const range = document.createRange();
    const blocks: Block[] = [];
    const gaps: Gap[] = [];
    // Hauteur des intervalles déjà passés.
    let acc = 0;
    let low = 0;
    /** Étai croisé dans la ligne en cours : il ne descend que les suivantes. */
    let hung: { gap: Gap; y: number; frags: number[] } | null = null;
    /** Intervalles au-dessus de ce qui est affiché à la hauteur `y`. */
    const above = (y: number) => {
      if (hung && y > hung.y) { hung.gap.line = linesFrom(hung.frags).length >> 1; acc += hung.gap.h; hung = null; }
      return acc;
    };
    /** Un intervalle, après les lignes `frags` d'un paragraphe posé en `base`. */
    const passed = (g: HTMLElement, frags: number[] = [], base = 0) => {
      above(Infinity);
      const strut = struts.get(g);
      const h = strut ? strut.h : g.getBoundingClientRect().height;
      const gap: Gap = { el: g, b: blocks.length, line: linesFrom(frags).length >> 1, h };
      gaps.push(gap);
      if (strut) hung = { gap, y: base + acc + (frags[frags.length - 1] || 0) + h / 2, frags }; else acc += h;
    };
    const mark = (el: HTMLElement) => {
      const q = el.getClientRects()[0];
      if (q) spots.set(el, [q.top - top - above(q.top), q.height, ptPx]); else spots.delete(el);
    };
    const para = (el: HTMLElement, host: HTMLElement, box: number) => {
      const r = el.getBoundingClientRect();
      const from = acc;
      if (el.dataset.ch) mark(el);
      // Masqué par la vue (inséré, vu dans l'Original) : il ne prend aucune place.
      if (!r.height && !el.getClientRects().length) { blocks.push(paraBlock(c, el, host, box, low, 0, [], 0)); return; }
      const at = r.top - top - from;
      const frags: number[] = [], forced: number[] = [];
      let trace = 0, late = false;
      const add = (q: DOMRect) => {
        if (!(q.height > 0)) return;
        const y = q.top - (r.top + above(q.top) - from);
        frags.push(y, y + q.height);
        trace = Math.imul(Math.imul(Math.imul(trace, 31) + Math.round((q.left - all.left) * 8), 31) + Math.round(q.width * 8), 31) + Math.round(y * 8);
      };
      const walk = (n: Node) => {
        for (let x = n.firstChild; x; x = x.nextSibling) {
          if (x.nodeType === 3) {
            range.selectNodeContents(x);
            const rs = range.getClientRects();
            for (let k = 0; k < rs.length; k++) add(rs[k]);
            continue;
          }
          if (!(x instanceof HTMLElement)) continue;
          const k = x.classList;
          if (k.contains("d-gap")) { passed(x, frags, r.top - from); continue; }
          if (k.contains("shf") || k.contains("d-pad")) continue;
          if (x.dataset.ch || x.dataset.c) mark(x);
          if (k.contains("fl")) continue;
          if (k.contains("pbr")) {
            const y = x.getBoundingClientRect().top;
            late ||= !frags.length;
            forced.push(y - r.top - (above(y) - from));
          }
          if ((x.dataset.chip && !k.contains("fld") && !k.contains("flow")) || x.tagName === "BR" || x.tagName === "IMG") {
            // Seule sur sa ligne, une équation y a sa boîte, sans le blanc dessous.
            add((k.contains("disp") && x.querySelector(".katex-display") || x).getBoundingClientRect());
            // La boîte d'un passage ne dit que ses lettres : une équation, un dessin la dépassent.
            if (k.contains("eq")) for (const q of Array.from(x.querySelectorAll(".katex .base"))) add(q.getBoundingClientRect());
            else if (k.contains("sh") && x.firstElementChild) add(x.firstElementChild.getBoundingClientRect());
          } else walk(x);
        }
      };
      walk(el);
      above(Infinity);
      const lead = host === el ? 0 : r.top - host.getBoundingClientRect().top;
      const bl = paraBlock(c, el, host, box, at, lead, linesFrom(frags), r.height - (acc - from));
      if (forced.length) Object.assign(bl, forcedLines(bl.lines, forced), { late });
      if (lays.has(el)) Object.assign(bl, trueLines(frags, bl.lines, bl.h, { ...lineOf(el), before: bl.before, after: spaceOf(el, 1) }));
      bl.trace = `${trace}|`;
      blocks.push(bl);
      low = at + bl.h;
    };
    eachBlock(c, {
      para,
      row: (tr) => {
        const r = tr.getBoundingClientRect();
        for (const x of Array.from(tr.querySelectorAll<HTMLElement>(".d-p,[data-ch],[data-c]"))) mark(x);
        // Masquée par la vue, elle non plus ne prend aucune place.
        const at = r.height ? r.top - top - acc : low;
        blocks.push(rowBlock(tr, at, r.height, colsOf(tr as HTMLTableRowElement, all.left)));
        low = at + r.height;
      },
      gap: (g) => passed(g),
      aside: (fr) => { for (const x of Array.from(fr.querySelectorAll<HTMLElement>(".d-p,[data-ch],[data-c]"))) mark(x); },
    });
    c.hung = hang(c, blocks);
    if (c.sent.size) for (const bl of blocks) bl.sent = c.sent.get(bl.el);
    if (katexLib) for (const q of Array.from(c.el.querySelectorAll(".katex .base"))) {
      if (!eqWidth.has(q)) eqWatch.observe(q);
      eqWidth.set(q, q.getBoundingClientRect().width);
    }
    const h = AtelierDocxPages.snap(all.height - acc);
    repeatHeads(c, blocks);
    const was = c.blocks;
    const near = (x: number, y: number) => Math.abs(x - y) < 0.02;
    const same = near(h, c.h) && was.length === blocks.length && blocks.every((bl, i) => {
      const o = was[i], A = bl.lines, B = o.lines, fit = bl.fit || [], had = o.fit || [];
      if (!near(bl.at, o.at) || !near(bl.h, o.h) || !near(bl.lead, o.lead) || A.length !== B.length || bl.num !== o.num || bl.next !== o.next || bl.whole !== o.whole
        || bl.loose !== o.loose || bl.fresh !== o.fresh || bl.late !== o.late || bl.tail !== o.tail || !near(bl.before, o.before) || !near(bl.head || 0, o.head || 0) || String(bl.forced || "") !== String(o.forced || "")
        || bl.sent !== o.sent || fit.length !== had.length || !near(bl.lost || 0, o.lost || 0)) return false;
      for (let k = 0; k < A.length; k++) if (!near(A[k], B[k]) || (fit.length && !near(fit[k], had[k]))) return false;
      return true;
    });
    c.h = h;
    c.gaps = gaps;
    c.exact = true;
    c.loose = c.stale = false;
    for (const el of Array.from(touched)) if (!el.isConnected || c.el.contains(el)) touched.delete(el);
    const fresh = due;
    keepBlocks(c, blocks);
    if (c.hung.length) airs(c);
    // Un objet déplacé peut changer de feuille sans qu'une ligne bouge.
    else if (same) due = fresh;
    return !same;
  }

  /** Zoom : les mesures suivent l'échelle, `k` fois. Seul ce qu'on voit se
   *  remet en page tout de suite ; le reste se remesure en fond. */
  function rescale(k: number) {
    tight = chunks.length > 6;
    const on = wanted(reach());
    for (const c of chunks) {
      c.h = AtelierDocxPages.snap(c.h * k);
      for (const bl of c.blocks) {
        bl.at *= k; bl.lead *= k; bl.h *= k; bl.lh *= k; bl.before *= k;
        if (bl.head) bl.head *= k;
        for (const x of bl.air || []) x[1] *= k;
        if (bl.lost) bl.lost *= k;
        for (const L of [bl.lines as number[], bl.fit, bl.tops, bl.ink]) if (L) for (let i = 0; i < L.length; i++) L[i] *= k;
      }
      for (const s of c.hung) if (s.top !== undefined) { s.top *= k; s.h! *= k; s.slip = (s.slip || 0) * k; }
      if (!on.has(c)) doze(c);
    }
    due = true;
  }
  /** Coupe en deux un morceau que des Entrées ont trop grossi. */
  function halve(c: Chunk) {
    if (c.end || c.el.childElementCount <= 2.5 * CHUNK_BLOCKS) return;
    const kids = Array.from(c.el.children);
    // Jamais entre un objet et le texte qui le contourne.
    const held = new Set<number>();
    for (const { q, b } of Wrap.bands(c.el)) {
      const at = kids.indexOf(q);
      for (let k = at, low = b; k >= 0 && k < kids.length && (low -= tall(kids[k])) > -20 * ptPx; k++) held.add(k + 1);
    }
    let half = kids.length >> 1;
    while (half < kids.length && (/\bd-(ex|fr|gap)\b/.test(kids[half - 1].className) || held.has(half))) half++;
    if (half >= kids.length) return;
    const n = newChunk(c.sect);
    n.el.append(...kids.slice(half));
    seatChunk(n);
    c.el.after(n.el);
    chunks.splice(chunks.indexOf(c) + 1, 0, n);
    soon(n);
    halve(c);
    halve(n);
  }

  // ---- couper
  /** Recoupe tout le document, par le calcul : la place de chaque morceau et ses
   *  coupures. `quiet` : pour voir, sans rien écrire dans la page. */
  function cutAll(quiet = false) {
    due = false;
    const px = ptPx, list = sects(), old = (model!.compat?.mode ?? 15) < 15;
    const flow: Block[] = [];
    let y = list[0].page.top * px;
    for (const c of chunks) {
      c.y = y;
      c.from = flow.length;
      for (const bl of c.blocks) { bl.y = y + bl.at; bl.sect = c.sect; flow.push(bl); }
      y += c.h;
    }
    const got = AtelierDocxPages.cut(flow, list.map(({ page: pg, start }, k) => ({
      height: pg.height * px, gap: GAP, top: pg.top * px, bottom: pg.bottom * px, old,
      // Comme Word : à la suite sur la même feuille, si le papier est le même.
      join: k > 0 && start === "continuous" && pg.width === list[k - 1].page.width && pg.height === list[k - 1].page.height,
    })), y);
    let i = 0, sum = 0;
    for (const c of chunks) {
      const end = c.from + c.blocks.length;
      c.top = c.y + sum;
      c.cuts = [];
      c.add = 0;
      for (; i < got.cuts.length && got.cuts[i].b < end; i++) {
        const g = got.cuts[i];
        c.cuts.push({ ...g, b: g.b - c.from });
        c.add += g.h;
      }
      sum += c.add;
      if (c.off && !quiet) doze(c);
    }
    leaves = { tops: got.tops, of: got.of };
    if (quiet) return;
    pageCount = got.pages;
    folios = AtelierDocxPage.folios(got.of, list);
    if (!list.some((x) => x.page.line_numbers)) return;
    // Numéro de la première ligne de chaque morceau.
    let n = 0, sheet = 0, sect = -1, begun = false;
    for (const c of chunks) {
      const ln = pageOf(c).line_numbers;
      if (ln && c.sect !== sect && (!begun || ln.restart === "newSection")) { n = ln.start; begun = true; }
      sect = c.sect;
      c.line = n;
      c.sheet = sheet;
      if (ln) eachLine(c, (bl, at) => {
        if (!bl.num) return;
        const p = nthAt(at);
        if (p !== sheet) { sheet = p; if (ln.restart === "newPage") n = ln.start; }
        n++;
      });
    }
  }
  /** Coupe le document, et cherche la feuille des objets éveillés, du haut vers
   *  le bas : plus bas, la réponse dépend de celles d'au-dessus. Ceux qui dorment
   *  attendent `hunt`. */
  function recut() {
    for (let k = 0; k < 4 && (due || !k); k++) {
      if (due) cutAll();
      for (const c of chunks) if (!c.off && !restless(c)) break;
    }
  }
  /** Lignes d'un morceau à leur place dans la page ; un paragraphe sans texte en compte une, une rangée de tableau aussi. */
  function eachLine(c: Chunk, run: (bl: Block, top: number, bottom: number) => void) {
    let y = c.top, g = 0;
    const cuts = c.cuts;
    c.blocks.forEach((bl, b) => {
      if (g < cuts.length && cuts[g].b === b && !cuts[g].line) y += cuts[g++].h;
      const L = bl.lines, m = L.length >> 1;
      for (let i = 0; i < m; i++) {
        if (g < cuts.length && cuts[g].b === b && cuts[g].line === i) y += cuts[g++].h;
        run(bl, y + bl.at + L[2 * i], y + bl.at + L[2 * i + 1]);
      }
      if (bl.row) run(bl, y + bl.at, y + bl.at + bl.h);
      else if (!m && bl.h) run(bl, y + bl.at + bl.before, y + bl.at + bl.before + bl.lh);
    });
  }
  /** Hauteur dans la page d'un point du morceau relevé sans ses intervalles. */
  function pageY(c: Chunk, at: number): number {
    let y = c.top + at;
    for (const g of c.cuts) {
      const bl = c.blocks[g.b];
      if (!bl || bl.at + (g.line ? bl.lines[2 * g.line] : -bl.lead) > at + 0.5) break;
      y += g.h;
    }
    return y;
  }
  /** Haut d'un paragraphe dans la page, par le calcul ; null hors des morceaux. */
  function topOf(el: Element | null | undefined): number | null {
    const c = chunkOf(el);
    if (!c || !el) return null;
    const bl = blockAt.get(el) || blockAt.get(el.closest("tr,.d-fr") || el);
    return bl ? pageY(c, bl.at) : c.top;
  }

  /** Les paragraphes du corps entre deux hauteurs de la page, avec leurs lignes. Un tableau y fait un mur. */
  function bodyRows(from: number, to: number): NestRow[] {
    const out: NestRow[] = [];
    for (const c of chunks) {
      if (c.end || c.top > to || c.top + c.h + c.add < from) continue;
      let own: Element | null = null;
      eachLine(c, (bl, top, bottom) => {
        const el = bl.row ? bl.el.closest("table") : bl.el, idx = Number(bl.el.dataset.idx);
        if (el !== own) {
          own = el;
          // En tête d'une feuille, l'espace avant ne compte plus.
          const on = leafAt(top), head = on.top + on.pg.top * ptPx;
          out.push(bl.row ? { idx: -1, top, lines: [], wall: true } : { idx, top: Math.max(head, pageY(c, bl.at)), lines: [], dead: figGone(idx) });
        }
        out[out.length - 1].lines.push(top, bottom);
      });
    }
    return out;
  }

  // ---- habiller
  /** Un objet se tient dans ce morceau, hors du fil du texte. */
  const isBare = (c: Chunk) => !!c.el.querySelector(".fl,.d-fr,.d-ex,.d-pad");
  /** Retire les intervalles glissés dans un texte dont les lignes ont pu
   *  changer. `hurt` : paragraphe dont les nœuds de texte se recollent. Où un
   *  objet se tient, tous s'en vont : sa place et celle des mots autour se
   *  comptent comme si rien ne coupait la page. */
  function strip(c: Chunk, hurt: (p: Element) => void) {
    const bare = isBare(c);
    if (!c.loose && !touched.size && !bare) return;
    for (const g of Array.from(c.el.querySelectorAll<HTMLElement>(bare ? ".d-gap:not(tr)" : "span.d-gap"))) {
      const p = g.closest(".d-p") as HTMLElement | null;
      if (!p) { if (bare) g.remove(); continue; }
      if ((!c.loose && !touched.has(p) && !bare) || (composing && p === byRank[composing.idx])) continue;
      pull(g, p);
      hurt(p);
    }
    if (!bare) return;
    for (const el of Array.from(c.el.querySelectorAll<HTMLElement>(".fl,.d-fb"))) lower(el, 0);
    Wrap.sink(c.el);
  }
  /** Retire l'intervalle `g` du texte du paragraphe `p`, et ce qui allait avec. */
  function pull(g: HTMLElement, p: HTMLElement) {
    const up = g.parentNode!;
    for (const art of struts.get(g)?.held || []) { art.classList.remove("d-held"); art.style.removeProperty("top"); }
    g.remove();
    up.normalize();
    p.style.removeProperty("clip-path");
  }
  /** Début de la ligne `line` d'un paragraphe (mêmes lignes que `linesFrom`). */
  function lineHead(el: HTMLElement, line: number): Mark | null {
    const range = document.createRange();
    let n = 0, low = 0;
    let out: Mark | null = null;
    /** Vrai si ce morceau de texte ouvre la ligne cherchée. */
    const opens = (q: DOMRect) => {
      if (q.height <= 0) return false;
      if (n && (q.top + q.bottom) / 2 < low) { low = Math.max(low, q.bottom); return false; }
      low = q.bottom;
      return n++ === line;
    };
    const walk = (root: Node): boolean => {
      for (let x = root.firstChild; x; x = x.nextSibling) {
        if (x.nodeType === 3) {
          const t = x as Text;
          range.selectNodeContents(t);
          const rs = range.getClientRects();
          for (let k = 0; k < rs.length; k++) {
            if (!opens(rs[k])) continue;
            const top = rs[k].top;
            let lo = 0, hi = k ? t.length - 1 : 0;
            // Premier caractère dont le haut atteint la ligne.
            while (lo < hi) {
              const mid = (lo + hi) >> 1;
              if ((glyphRect(range, t, mid) || range.getBoundingClientRect()).top >= top - 1) hi = mid; else lo = mid + 1;
            }
            out = { node: t, at: lo };
            return true;
          }
          continue;
        }
        if (!(x instanceof HTMLElement)) continue;
        const k = x.classList;
        if (k.contains("d-gap") || k.contains("shf") || k.contains("fl") || k.contains("d-pad")) continue;
        if ((x.dataset.chip && !k.contains("fld") && !k.contains("flow")) || x.tagName === "BR" || x.tagName === "IMG") {
          if (opens(x.getBoundingClientRect())) { out = { node: x, at: 0 }; return true; }
        } else if (walk(x)) return true;
      }
      return false;
    };
    walk(el);
    return out;
  }
  // Un paragraphe coupé par la fin d'une feuille. Un bloc glissé entre deux
  // lignes arrêtait tout : ↑ et ↓ n'en sortaient pas, un triple clic ne prenait
  // que la moitié du paragraphe, ← s'y arrêtait une fois de trop (mesuré,
  // 2026-12-23). C'est donc la dernière ligne de la feuille qui grandit : un
  // étai vide, dont seul l'interligne compte.
  /** Étais posés : ce dont ils descendent la suite, ce qu'il a fallu y ajouter
   *  dans une ligne plus haute que son texte (une équation), et les dessins que
   *  la ligne tient par le bas : ils se remontent d'autant. */
  const struts = new WeakMap<Element, { h: number; more: number; held: HTMLElement[] }>();
  type StrutSpot = Mark & { held: HTMLElement[]; word: Mark | null };
  const LIFT = 1000;
  /** Où glisser l'étai : dans la ligne qui va de `from` à `to`, devant son
   *  dernier blanc entre deux mots ; sinon après son dernier mot, devant le
   *  blanc ou le saut qui la finit ; sinon (une adresse plus longue que la
   *  ligne) au milieu, entre deux lettres, loin d'où WebKit choisit de couper ;
   *  sinon devant un dessin. Il y reste, et le texte ne bouge pas. null : un
   *  dessin seul sur sa ligne, sauf s'il ouvre le paragraphe (`top`), ou que le
   *  texte contourne. */
  function strutSpot(el: HTMLElement, from: Mark | null, to: Mark, top: boolean): StrutSpot | null {
    const range = document.createRange();
    const held: HTMLElement[] = [];
    let some = false, word: Mark | null = null, gap: Mark | null = null, out: Mark | null = null;
    /** Entre deux lettres, et devant un dessin ou un autre signe. */
    const inner: Mark[] = [], other: Mark[] = [];
    const seen = () => { if (gap) out = gap; gap = null; some = true; };
    const after = (n: Node): Node | null => {
      for (let x: Node | null = n; x && x !== el; x = x.parentNode) if (x.nextSibling) return x.nextSibling;
      return null;
    };
    for (let n = from?.node || null; n && (n !== to.node || to.at); ) {
      if (n.nodeType === 3) {
        const t = n as Text, end = t === to.node ? to.at : t.length;
        range.selectNodeContents(t);
        // Masqué par la vue (barré, en Lecture) : pas à cette ligne.
        if (range.getClientRects().length) for (let k = t === from!.node ? from!.at : 0; k < end; k++) {
          const s = t.data[k];
          if (s === "\n") { out ||= gap || { node: t, at: k }; break; }
          if (s !== " " && s !== "\t") {
            if (some && !out) (/^(\p{L}{2}|\d\d)$/u.test(t.data.slice(k ? k - 1 : 0, k + 1)) ? inner : /[\p{M}\p{Cs}\u200d]/u.test(s) ? [] : other).push({ node: t, at: k });
            seen();
            word ||= { node: t, at: k };
          } else if (some) gap ||= { node: t, at: k };
        }
        if (t === to.node) break;
        n = after(t);
        continue;
      }
      const x = n as HTMLElement, k = x.classList;
      // Hors du fil du texte : ni sur cette ligne, ni sur une autre.
      if (k?.contains("fl") || k?.contains("d-pad")) { n = after(x); continue; }
      const art = k?.contains("fig") || k?.contains("d-sh") ? x : k?.contains("sh") ? x.querySelector<HTMLElement>(".d-sh") : null;
      if (art && !art.classList.contains("shf")) {
        if (/\b(wl|wr|blk)\b/.test(art.className)) return null;
        // Posée sur la ligne de base, une figure ne descend pas avec le bas de la ligne.
        if (!k.contains("fig") || k.contains("lone") || !lays.has(el)) held.push(art);
      }
      const whole = art || k?.contains("d-gap") || k?.contains("anc") || (x.dataset?.chip && !k.contains("fld") && !k.contains("flow"));
      if (whole && !k.contains("d-gap") && !k.contains("anc") && x.getClientRects().length) {
        if (some || top) other.push({ node: x, at: 0 });
        seen();
        if (!art) word ||= { node: x, at: 0 };
      }
      n = (!whole && x.firstChild) || after(x);
    }
    const spot = out || gap || inner[inner.length >> 1] || other[other.length >> 1];
    return spot && { ...spot, held, word: held.length ? word : null };
  }
  /** Intervalle à poser : devant un bloc (`host`), en étai dans une ligne, ou
   *  faute de mieux sur une ligne à lui. */
  function gapEl(host: HTMLElement | null, h: number, spot?: StrutSpot | null): HTMLElement {
    if (host?.tagName === "TR") {
      const tr = document.createElement("tr");
      // Sans cellule : le curseur n'y entre pas, et les colonnes ne bougent pas.
      tr.className = "d-gap";
      gapHeight(tr, h);
      return tr;
    }
    const g = document.createElement(host ? "div" : "span");
    g.className = spot ? "d-gap d-strut" : "d-gap";
    if (spot) struts.set(g, { h, more: 0, held: spot.held }); else g.contentEditable = "false";
    if (spot?.word) { g.classList.add("d-up"); g.style.setProperty("--up", `${LIFT}px`); }
    gapHeight(g, h);
    return g;
  }
  function gapHeight(g: HTMLElement, h: number) {
    const strut = struts.get(g);
    if (!strut) { g.style.height = `${h}px`; return; }
    strut.h = h;
    g.style.setProperty("--h", `${h}px`);
    if (strut.more) g.style.setProperty("--m", `${strut.more}px`);
    for (const art of strut.held) { art.classList.add("d-held"); art.style.top = `${-h}px`; }
  }
  /** Hauteur du haut d'une place dans le paragraphe `el`, telle qu'à l'écran. */
  function markTop(el: HTMLElement, m: Mark): number {
    const q = m.node.nodeType === 3 ? glyphRect(document.createRange(), m.node as Text, m.at) : (m.node as Element).getBoundingClientRect();
    return ((q ? q.top : NaN) - el.getBoundingClientRect().top) / kNow();
  }
  /** Règle les étais neufs, d'après ce qu'ils donnent : la ligne d'après descend
   *  juste d'autant ; la leur, si un dessin y portait le texte plus bas, l'y
   *  garde (posé d'abord `LIFT` px trop bas, on lit de combien le remonter). */
  function prop(c: Chunk) {
    let b = -1, sum = 0;
    for (const g of c.gaps) {
      if (!g.line) continue;
      if (g.b !== b) { b = g.b; sum = 0; }
      const el = c.blocks[b].el, see = g.see, strut = struts.get(g.el);
      const off = (m: Mark) => markTop(el, m) - m.y! - sum;
      g.see = undefined;
      if (see?.word && g.el.isConnected) g.el.style.setProperty("--up", `${LIFT - off(see.word)}px`);
      sum += g.h;
      const d = see && g.el.isConnected ? off(see.head) : 0;
      if (strut && Math.abs(d) > 0.01) { strut.more -= d; gapHeight(g.el, g.h); }
    }
  }
  /** Rien ne se peint entre deux feuilles : WebKit teinte un passage trouvé ou
   *  retenu sur toute la hauteur de sa ligne, donc de l'étai. Le bord droit est
   *  celui de `.d-trim`. Un dessin ancré au paragraphe, lui, va dans les marges. */
  function blank(c: Chunk, skip: HTMLElement | null) {
    const bands = new Map<HTMLElement, string>();
    let b = -1, sum = 0;
    for (const g of c.gaps) {
      if (!g.line) continue;
      if (g.b !== b) { b = g.b; sum = 0; }
      const { el, lines } = c.blocks[b];
      // Un trait sous les lettres dépasse un peu.
      const top = lines[2 * g.line - 1] + sum + 3;
      sum += g.h;
      const low = lines[2 * g.line] + sum - 1;
      if (el !== skip && top < low && !el.querySelector(":scope > :is(.shf,.fl)")) bands.set(el, `${bands.get(el) || ""}var(--edge,calc(100% + 9999px)) ${top.toFixed(2)}px,-9998px ${top.toFixed(2)}px,-9998px ${low.toFixed(2)}px,var(--edge,calc(100% + 9999px)) ${low.toFixed(2)}px,`);
    }
    for (const [el, band] of bands) el.style.clipPath = `polygon(-9999px -9999px,var(--edge,calc(100% + 9999px)) -9999px,${band}var(--edge,calc(100% + 9999px)) calc(100% + 9999px),-9999px calc(100% + 9999px))`;
  }
  /** Pose dans un morceau éveillé les intervalles que la coupe lui donne ;
   *  seuls ceux qui changent sont touchés. Rend vrai si la page a bougé. */
  function dress(c: Chunk, hurt: (p: Element) => void): boolean {
    // Un texte en cours de composition (IME) garde ses nœuds : sa coupure attend.
    const held = composing ? byRank[composing.idx] : null;
    const busy = (g: { b: number; line: number }) => !!held && g.line > 0 && c.blocks[g.b]?.el === held;
    const keep: Gap[] = c.gaps.filter(busy), drop: Gap[] = [];
    const add: Cut[] = [];
    let moved = false, j = 0;
    if (held) c.gaps = c.gaps.filter((g) => !busy(g));
    for (const w of c.cuts) {
      if (busy(w)) continue;
      while (j < c.gaps.length && (c.gaps[j].b < w.b || (c.gaps[j].b === w.b && c.gaps[j].line < w.line))) drop.push(c.gaps[j++]);
      const g = c.gaps[j];
      if (g && g.b === w.b && g.line === w.line) {
        j++;
        keep.push(g);
        if (Math.abs(g.h - w.h) > 0.004) { gapHeight(g.el, w.h); g.h = w.h; moved = true; }
      } else add.push(w);
    }
    drop.push(...c.gaps.slice(j));
    if (!drop.length && !add.length) { if (moved) blank(c, held); return seat(c) || moved; }
    // Tableaux où un saut de feuille arrive ou s'en va : leurs fusions s'y coupent.
    const split = new Set<Element>();
    const splits = (row: HTMLElement) => { const t = row.tagName === "TR" && row.closest("table"); if (t) split.add(t); };
    for (const g of drop) {
      const p = c.blocks[g.b]?.el;
      splits(g.el);
      if (g.line && p && g.el.parentNode) { pull(g.el, p); hurt(p); } else g.el.remove();
    }
    // Lectures d'abord, puis les insertions, de la fin vers le début : une
    // seule mise en page, et chaque place relevée reste bonne.
    const heads = add.map((w) => {
      if (!w.line) return null;
      const el = c.blocks[w.b].el, head = lineHead(el, w.line);
      if (!head) return null;
      const spot = strutSpot(el, lineHead(el, w.line - 1), head, w.line === 1);
      const past = keep.reduce((n, g) => (g.b === w.b && g.line && g.line < w.line ? n + g.h : n), 0);
      for (const m of [head, spot?.word]) if (m) m.y = markTop(el, m) - past;
      return { head, spot };
    });
    for (let k = add.length - 1; k >= 0; k--) {
      const w = add[k], bl = c.blocks[w.b], at = heads[k];
      if (w.line && !at) continue;
      const el = gapEl(w.line ? null : bl.host, w.h, at?.spot);
      const gap: Gap = { el, b: w.b, line: w.line, h: w.h };
      if (at) {
        const { node, at: from } = at.spot || at.head;
        const rest = from ? (node as Text).splitText(from) : node;
        rest.parentNode!.insertBefore(el, rest);
        const now = (m: Mark) => (m.node === node && m.at >= from ? { ...m, node: rest, at: m.at - from } : m);
        if (at.spot) gap.see = { head: now(at.head), word: at.spot.word && now(at.spot.word) };
        hurt(bl.el);
      } else { bl.host.before(el); splits(el); }
      keep.push(gap);
    }
    for (const t of split) Tables.respan(t, hides());
    c.gaps = keep.sort((x, y) => x.b - y.b || x.line - y.line);
    seat(c);
    blank(c, held);
    return true;
  }
  /** Le morceau tient-il la hauteur calculée ? Une rangée d'intervalle se
   *  règle sur les filets du tableau, un étai peut être moins haut que sa
   *  ligne, un intervalle moins haut qu'une ligne : on corrige, ou on remesure. */
  function fits(c: Chunk): boolean {
    prop(c);
    for (const g of c.gaps) if (g.el.tagName === "TR") {
      const d = g.el.getBoundingClientRect().height - g.h;
      if (Math.abs(d) > 0.01) gapHeight(g.el, Math.max(0, parseFloat(g.el.style.height) - d));
    }
    if (Math.abs(c.el.getBoundingClientRect().height - c.h - c.add) <= 0.3 || c.tries >= 3) return true;
    c.tries++;
    c.exact = false;
    c.lap = true;
    return false;
  }

  // ---- la vue
  /** Marge éveillée au-dessus et au-dessous de la vue. Un court document reste entier à l'écran. */
  const reach = () => (chunks.length <= 6 ? Infinity : tight ? scroller.clientHeight / 2 : Math.max(1.25 * scroller.clientHeight, 3 * paperHigh() * ptPx));
  /** Haut et bas de la vue, dans la page à son échelle de mise en page. */
  function viewSpan(): [number, number] {
    const k = kNow(), top = scroller.getBoundingClientRect().top - paper.getBoundingClientRect().top;
    return [top / k, (top + scroller.clientHeight) / k];
  }
  /** Premier morceau dont le bas passe `y` (page). */
  function chunkFrom(y: number): number {
    let lo = 0, hi = chunks.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1, c = chunks[mid];
      if (c.top + c.h + c.add <= y) lo = mid + 1; else hi = mid;
    }
    return lo;
  }
  /** Morceaux dont on a besoin : la vue et ses alentours (`far`), le curseur et
   *  ses voisins (les flèches y vont), le repère, ce qu'on tient. */
  function wanted(far: number, home: Element | null = null): Set<Chunk> {
    if (far === Infinity) return new Set(chunks);
    const out = new Set<Chunk>();
    const [a, b] = viewSpan();
    for (let i = chunkFrom(a - far); i < chunks.length && chunks[i].top < b + far; i++) out.add(chunks[i]);
    const s = getSelection();
    if (s?.rangeCount) for (const n of [s.anchorNode, s.focusNode]) {
      const c = chunkOf(n);
      if (!c) continue;
      const i = chunks.indexOf(c);
      for (let k = Math.max(0, i - 1); k <= i + 1 && k < chunks.length; k++) out.add(chunks[k]);
    }
    const now = performance.now();
    const going = aim && aim.idx !== null && now < aimUntil ? byRank[rankOf(aim)] : null;
    for (const el of [home, going, fig ? byRank[fig.idx] : null, Equation.busy ? byRank[eqSpot()!.a.idx] : null]) { const c = chunkOf(el); if (c) out.add(c); }
    for (const [c, until] of extra) if (c.el.isConnected && until > now) out.add(c); else extra.delete(c);
    return out;
  }
  /** Remet le repère à sa hauteur sans l'oublier ; vrai si la vue a bougé. */
  function steady(): boolean {
    const w = place;
    if (!w || w.idx === null || w === aim) return false;
    const now = remark(w);
    if (!now) return false;
    const was = scroller.scrollTop, dy = offBy(w, now);
    if (Math.abs(dy) < 0.5) return false;
    regrip(w, dy);
    return Math.abs(scroller.scrollTop - was) >= 0.5;
  }
  /** Écarte le texte d'un morceau de ses objets, et le mesure. S'il se refait
   *  parce que son texte a changé, la recherche de leurs feuilles recommence. */
  function runLap(all: Chunk[], hurt: (p: Element) => void) {
    for (const c of all) {
      if (c.lap) due = true; else c.seek = c.plain = null;
      c.lap = false;
      c.form = "";
      strip(c, hurt);
    }
    arrange(all.map((c) => ({ el: c.el, page: () => wrapPage(c, hurt) })));
    for (const c of all) measure(c);
  }
  /** Mesure, coupe et habille ce dont la vue a besoin, jusqu'à ce que plus rien ne bouge. */
  function settle(far = reach()) {
    const s = getSelection();
    const keep = s && s.rangeCount && paper.contains(s.anchorNode) ? readSel() : null;
    const ends = keep ? [byRank[keep.a.idx], byRank[keep.b.idx]] : [];
    let jolt = false;
    const hurt = (p: Element) => { if (ends.includes(p as HTMLElement)) jolt = true; };
    const home = place && place.idx !== null ? byRank[rankOf(place)] : null;
    for (let turn = 0; turn < 12; turn++) {
      recut();
      const near = wanted(far, home), on = Array.from(near);
      let more = false;
      // Éveillé mais pas remesuré, un morceau n'a plus sa hauteur calculée : au-dessus
      // de la vue, il décalait tout ce qu'on voit jusqu'à la fin des mesures de fond.
      for (const c of chunks) if (!c.off && !c.exact && !near.has(c)) { doze(c); more = true; }
      for (const c of on) if (c.off) { wake(c); more = true; }
      for (let lap = 0, came = false; lap < 40 && !came; lap++) {
        const raw = on.filter((c) => !c.exact);
        if (!raw.length) break;
        runLap(raw, hurt);
        for (const c of raw) if (gather(c)) more = came = true;
        recut();
      }
      const worn = on.filter((c) => dress(c, hurt) || c.gaps.some((g) => g.see));
      for (const c of worn) if (!fits(c)) more = true;
      if (on.some((c) => !c.exact)) more = true;
      if (steady()) more = true;
      if (!more && !due) break;
    }
    if (jolt && keep && !composing) {
      const had = holder();
      setCaret(keep.a, collapsed(keep) ? undefined : keep.b);
      yieldTo(had);
    }
  }
  /** Marge d'un morceau éveillé, sur le calque des numéros : un numéro par
   *  ligne affichée du corps, comme `w:lnNumType`, et un trait par feuille le
   *  long d'un paragraphe retouché (d'un seul tenant, il traversait le saut de
   *  page, 2026-11-16). */
  function decorate(c: Chunk) {
    const pg = pageOf(c), ln = pg.line_numbers, side = inset(pg);
    const size = (ln?.size || 10) * ptPx;
    const x = ln ? ((side + pg.left - ln.distance) * ptPx).toFixed(2) : "";
    // Comme Word, un numéro se pose sur la ligne de base de sa ligne, d'un autre corps ou pas.
    const rise = ln ? Spacing.seatOf({ font: ln.font || "", size: ln.size || 10 }, ptPx).drop : 0;
    let of: Block | null = null, low = 0;
    let n = c.line, sheet = c.sheet, html = "";
    let bar: { bl: Block; sheet: number; top: number; bottom: number; ink: string } | null = null;
    const close = () => {
      if (bar) html += `<i style="${side ? `left:${(side * ptPx + 12).toFixed(2)}px;` : ""}top:${bar.top.toFixed(2)}px;height:${(bar.bottom - bar.top).toFixed(2)}px;background:${esc(bar.ink)}"></i>`;
      bar = null;
    };
    eachLine(c, (bl, top, bottom) => {
      const p = nthAt(top);
      if (bar && bar.bl === bl && bar.sheet === p) bar.bottom = bottom;
      else {
        close();
        // Une rangée de tableau porte le trait de ses cellules retouchées.
        const mark = bl.row ? bl.el.querySelector<HTMLElement>(".d-p.changed") : bl.el.classList.contains("changed") ? bl.el : null;
        if (mark) bar = { bl, sheet: p, top, bottom, ink: mark.style.getPropertyValue("--rev-color") };
      }
      if (!ln || !bl.num) return;
      if (p !== sheet) { sheet = p; if (ln.restart === "newPage") n = ln.start; }
      if (of !== bl) { of = bl; low = Spacing.seatOf(layFor(bl.el).main, ptPx).low; }
      if (n % ln.count_by === 0) html += `<span style="left:${x}px;top:${(bottom - low - rise).toFixed(2)}px">${n}</span>`;
      n++;
    });
    close();
    if (!html) { c.marge?.remove(); c.marge = null; c.sig = ""; return; }
    if (!c.marge) {
      c.marge = document.createElement("div");
      let next: HTMLElement | null = null;
      for (let k = chunks.indexOf(c) + 1; k < chunks.length && !next; k++) next = chunks[k].marge;
      lnLayer.insertBefore(c.marge, next);
    }
    const sig = `${size}|${html}`;
    if (c.sig === sig) return;
    c.sig = sig;
    c.marge.style.fontSize = `${size}px`;
    c.marge.innerHTML = html;
  }
  /** Tout ce qui se dessine autour du texte éveillé. */
  function trim(on: Iterable<Chunk>) {
    for (const c of on) if (!c.off) { loadFigures(c.el); placePageShapes([c.el]); decorate(c); }
    const font = sects().find((x) => x.page.line_numbers)?.page.line_numbers!.font;
    if (font) lnLayer.style.fontFamily = `"${font}", "Times New Roman", serif`;
    drawSigns();
    fillSheets();
  }

  // ---- marques de mise en forme
  // Espaces, tabulations, sauts et fins de paragraphe (docx_marks.ts), sur un
  // calque au-dessus de la page : le texte ne bouge pas. Un dessin par bloc,
  // gardé tant que son texte et sa coupe sont les mêmes ; la mise en page n'a
  // qu'à le déplacer. Ce qu'on voit se relit dans la passe même ; le reste des
  // morceaux éveillés suit, 4 ms par image, comme ce que le défilement découvre.
  const SIGNS_KEY = "docxMarks";
  let signed = (() => { try { return localStorage.getItem(SIGNS_KEY) === "1"; } catch { return false; } })();
  type SignDraw = { g: SVGGElement; trace: string; era: number; y: number };
  const signs = new WeakMap<Element, SignDraw>();
  /** Compte de ce qui refait toutes les lignes (taille, vue, marges, police). */
  let signEra = 0;
  let signFrame = 0;
  const SVG = "http://www.w3.org/2000/svg";
  /** Le texte de ce paragraphe a changé : sa rangée, ou lui, est à relire. */
  function spoil(el: Element | null) {
    for (let x = el; x && !x.classList.contains("d-k"); x = x.parentElement) { const s = signs.get(x); if (s) s.era = -1; }
  }
  /** Blocs d'un morceau : leur haut dans la page, et la place de leur texte (relevé, coupures). */
  function eachTop(c: Chunk, run: (bl: Block, top: number, bottom: number, trace: string) => void) {
    let y = c.top, g = 0;
    c.blocks.forEach((bl, b) => {
      if (c.cuts[g]?.b === b && !c.cuts[g].line) y += c.cuts[g++].h;
      const top = y + bl.at;
      let trace = bl.trace || "";
      for (; c.cuts[g]?.b === b; g++) { trace += `${c.cuts[g].line}:${c.cuts[g].h.toFixed(1)} `; y += c.cuts[g].h; }
      if (bl.h) run(bl, top, y + bl.at + bl.h, trace);
    });
  }
  /** Fin de paragraphe à montrer : un suivi dessine déjà la sienne, une vue peut ne pas l'avoir. */
  const endShown = (p: HTMLElement) => !p.classList.contains(view === "original" ? "mark-ins" : "mark-del") && (view !== "revue" || !p.classList.contains("mark-ins"));
  function drawSigns() {
    cancelAnimationFrame(signFrame);
    signFrame = 0;
    // Une passe attend : elle rappellera, avec les bonnes places.
    if (!signed || !model?.page || linesFrame) return;
    const t0 = performance.now(), [a, b] = viewSpan();
    const todo: { bl: Block; trace: string; far: number }[] = [];
    for (const c of chunks) if (!c.off && c.exact) eachTop(c, (bl, top, bottom, trace) => {
      const s = signs.get(bl.el);
      if (!s || s.era !== signEra || s.trace !== trace) todo.push({ bl, trace, far: Math.max(0, a - bottom, top - b) });
    });
    // Page étirée : rien ne s'y lit juste, on ne montre que ce qui est gardé.
    if (todo.length && !stretch) {
      todo.sort((x, y) => x.far - y.far);
      const left = paper.getBoundingClientRect().left;
      const moving = t0 - scrolledAt < 120;
      const got: string[] = [];
      // Lire d'abord, écrire ensuite : une seule mise en page.
      for (const w of todo) {
        if (got.length && (w.far > 0 || moving) && performance.now() - t0 > 4) break;
        got.push(AtelierDocxMarks.draw(AtelierDocxMarks.read(w.bl.el, left, endShown)));
      }
      got.forEach((html, k) => {
        const { bl, trace } = todo[k];
        let s = signs.get(bl.el);
        if (!s) signs.set(bl.el, (s = { g: document.createElementNS(SVG, "g"), trace, era: signEra, y: NaN }));
        s.g.innerHTML = html;
        s.trace = trace;
        s.era = signEra;
      });
      if (got.length < todo.length) signFrame = requestAnimationFrame(drawSigns);
    }
    for (const c of chunks) if (!c.off && c.exact) placeSigns(c);
  }
  /** Met les dessins d'un morceau à leur hauteur ; un bloc à relire n'en a pas, plutôt qu'un faux. */
  function placeSigns(c: Chunk) {
    const keep = new Set<Element>();
    eachTop(c, (bl, top, _, trace) => {
      const s = signs.get(bl.el);
      if (!s || s.era !== signEra || s.trace !== trace || !s.g.firstChild) return;
      keep.add(s.g);
      const y = Math.round((top - c.top) * 100) / 100;
      if (s.y !== y) { s.y = y; s.g.setAttribute("transform", `translate(0 ${y})`); }
    });
    if (!keep.size) { c.signs?.remove(); c.signs = null; return; }
    if (!c.signs) signLayer.append((c.signs = document.createElementNS(SVG, "svg")));
    const top = `${c.top.toFixed(2)}px`;
    if (c.signs.style.top !== top) c.signs.style.top = top;
    for (const g of keep) if (g.parentNode !== c.signs) c.signs.append(g);
    if (c.signs.childElementCount > keep.size) for (const g of Array.from(c.signs.children)) if (!keep.has(g)) g.remove();
  }
  function showSigns() {
    document.body.classList.toggle("signs", signed);
    const b = $("btnMarks");
    b.classList.toggle("on", signed);
    b.setAttribute("aria-pressed", String(signed));
  }
  function toggleSigns() {
    if (!model?.page) return;
    signed = !signed;
    try { if (signed) localStorage.setItem(SIGNS_KEY, "1"); else localStorage.removeItem(SIGNS_KEY); } catch { /* choix gardé pour la session */ }
    showSigns();
    drawSigns();
    // Éteintes, elles s'effacent, puis s'en vont.
    if (!signed) setTimeout(() => { if (!signed) for (const c of chunks) { c.signs?.remove(); c.signs = null; } }, 200);
  }

  // ---- demander une passe
  /** Mise en page à l'image suivante : le paragraphe `idx` seul, ou tout le document. */
  function scheduleLines(idx?: number) {
    if (typeof idx === "number") {
      const el = byRank[idx], c = chunkOf(el);
      if (c) { c.exact = false; c.tries = 0; touched.add(el); spoil(el); soon(c); }
      editedAt = performance.now();
    } else { signEra++; for (const c of chunks) { c.exact = false; c.loose = true; c.tries = 0; } }
    askLines();
  }
  /** Une retouche loin de la vue se mesure avec la passe qui vient (quelques morceaux ; au-delà, en fond). */
  function soon(c: Chunk) {
    if (extra.size < 4 || extra.has(c)) extra.set(c, performance.now() + 200);
  }
  function askLines() {
    if (!linesFrame) linesFrame = requestAnimationFrame(runLines);
  }
  function runLines() {
    linesFrame = 0;
    undoReveal();
    // Page étirée : ses mesures sont faussées, la passe attend la fin du geste.
    if (stretch) { waiting = true; return; }
    layoutPages();
    paintSel();
    paintNotes();
    placeCaret();
    if (chase) followCaret();
    if (selbarOn) placeSelbar();
  }
  /** La mise en page en attente, tout de suite : avant de mesurer où aller. */
  function flushLines() {
    if (!linesFrame) return;
    cancelAnimationFrame(linesFrame);
    runLines();
  }
  function layoutPages() {
    const pg = model?.page;
    if (!pg) { restorePlace(); return; }
    // Surface masquée (autre onglet, autre surface) : rien ne se mesure, la
    // coupe attend que la page revienne à l'écran.
    if (!scroller.clientWidth || !paper.offsetWidth) { laidOutHidden = true; return; }
    laidOutHidden = false;
    for (const c of chunks) if (!c.blocks.length) guess(c);
    // Sans repère, la ligne du haut de la vue garde sa place.
    holdPlace(true);
    if (place && place.from !== undefined) {
      const d = place.from - scroller.scrollTop;
      place.y += d;
      place.fix += d;
      place.from = scroller.scrollTop;
    }
    settle();
    passes++;
    followPaper();
    drawSheets();
    placePageShapes(pinned.filter((z) => !z.hidden));
    trim(chunks);
    restorePlace();
    placeCards();
    spy();
    rest();
    later();
    TableMouse.refresh();
    Equation.refresh();
  }
  /** Rendort ce que la vue a quitté depuis longtemps : rien ne bouge, sa hauteur est connue. */
  function rest(on = wanted(reach())) {
    const far = 2 * reach();
    const [a, b] = viewSpan();
    for (const c of chunks) if (!c.off && !on.has(c) && (c.top + c.h + c.add < a - far || c.top > b + far)) doze(c);
  }
  /** Amène près de l'écran les morceaux dont la vue approche, et rendort ceux
   *  qu'elle a quittés. Aucune hauteur ne change si tout est déjà mesuré. */
  function wakeNear() {
    const pg = model?.page;
    if (!pg || linesFrame || laidOutHidden || chunks.length <= 6) return;
    const far = reach();
    const on = wanted(far);
    const news = Array.from(on).filter((c) => c.off || !c.exact);
    if (news.length) {
      if (stretch) {
        // Page étirée : on montre ce qui est déjà coupé, on ne mesure rien.
        for (const c of news) if (c.off) {
          wake(c);
          if (c.exact) dress(c, () => undefined); else c.el.style.height = `${c.h + c.add}px`;
        }
        trim(news);
      } else if (news.every((c) => c.exact)) { settle(far); trim(news); }
      else layoutPages();
      figQueue();
      paintNotes();
      paintSel();
      placeCaret();
    } else fillSheets();
    if (!stretch) rest(on);
  }
  /** Réveille et mesure un passage où qu'il soit : avant de lire sa place, ou d'y aller. */
  function attend(n: Node | null | undefined) {
    const c = chunkOf(n);
    if (!c || laidOutHidden || stretch) return;
    // Assez longtemps pour y arriver ; ensuite la vue le garde.
    extra.set(c, performance.now() + 1200);
    if (c.off || !c.exact) { if (c.exact) { settle(); trim([c]); } else layoutPages(); }
  }
  /** Le paragraphe est-il à l'écran, mesurable tel quel ? */
  const awake = (el: Element | null | undefined) => !!el && !chunkOf(el)?.off;
  /** Cadre d'un passage qui dort, par le calcul : la colonne du texte, à sa
   *  hauteur dans la page. `whole` : celui du paragraphe entier. */
  function farRect(el: HTMLElement, whole = false, paperRect?: DOMRect): DOMRect | null {
    const c = chunkOf(el);
    if (!c) return null;
    const p = el.closest<HTMLElement>(".d-p");
    // Dans un tableau, le bloc est la rangée : la place du paragraphe est notée à part.
    const own = p && blockAt.get(p);
    const s = !whole ? spots.get(el) : p && !own ? spots.get(p) : undefined;
    const bl = own || (p && blockAt.get(p.closest("tr,.d-fr") || p));
    const at = s ? s[0] * ptPx / s[2] : bl?.at, h = s ? s[1] * ptPx / s[2] : bl?.h;
    if (at === undefined || !h) return null;
    const o = paperRect ?? paper.getBoundingClientRect(), k = kNow(), pg = pageOf(c);
    return new DOMRect(o.left + (inset(pg) + pg.left) * ptPx * k, o.top + pageY(c, at) * k, colOf(pg) * ptPx * k, h * k);
  }

  // ---- mesurer en fond
  let backTimer = 0;
  let scrolledAt = -1e9;
  /** Dernière retouche d'un paragraphe sur place. */
  let editedAt = -1e9;
  function later(ms = 30) {
    if (!backTimer && (tight || chunks.some((c) => !c.exact || c.stale || !isCalm(c)))) backTimer = window.setTimeout(backfill, ms);
  }
  /** Trouve la feuille des objets endormis, un morceau après l'autre, du haut
   *  vers le bas : une réponse déplace tout ce qui la suit. Le document s'y coupe
   *  à part, et l'écran n'en voit que la fin. Vrai s'il en reste. */
  function hunt(t0: number): boolean {
    let moved = due, more = false;
    unseen(() => {
      cutAll(true);
      for (let done = 0, came = false, k = 0; k < chunks.length && !came; k++) {
        const c = chunks[k];
        if (isCalm(c)) continue;
        // Éveillé, il se cherche dans la passe ; les suivants attendent sa hauteur.
        if (!c.off) { moved = true; break; }
        if (done++ && performance.now() - t0 > 6) { more = true; break; }
        const h = c.css;
        wake(c);
        while (!came && !restless(c)) {
          if (!c.exact) {
            runLap([c], () => undefined);
            moved = true;
            came = gather(c);
          }
          cutAll(true);
        }
        doze(c, h);
      }
    });
    due = moved;
    return more;
  }
  /** Mesure ce qui ne l'est pas encore, par tranches courtes, du plus près au
   *  plus loin. Rien ne bouge à l'écran avant la fin : une seule passe pose
   *  alors les vraies hauteurs. */
  function backfill() {
    backTimer = 0;
    if (!model?.page || laidOutHidden) return;
    if (stretch || linesFrame || composing || performance.now() - scrolledAt < 120) { later(120); return; }
    if (tight) { tight = false; wakeNear(); later(); return; }
    const t0 = performance.now();
    const [a, b] = viewSpan(), mid = (a + b) / 2;
    const left = chunks.filter((c) => !c.exact || c.stale).sort((x, y) => Math.abs(x.top - mid) - Math.abs(y.top - mid));
    const at = scroller.scrollTop;
    let n = 0, did = 0, wait = 0;
    for (; n < left.length && (!n || performance.now() - t0 < 6); n++) {
      const c = left[n];
      const slept = c.off, h = c.css;
      // À l'écran, un morceau où se tient un objet perd ses intervalles le temps
      // d'être mesuré : il attend la passe, qui les repose dans la même image.
      if (!slept && isBare(c)) { c.exact = false; c.tries = 0; due = true; continue; }
      wake(c);
      runLap([c], () => undefined);
      if (slept) doze(c, h);
      did++;
    }
    if (n < left.length) wait = 16;
    // Chercher la feuille des objets prend plus longtemps : une pause dans la frappe l'attend.
    else if (chunks.some((c) => !isCalm(c))) wait = did ? 16 : t0 - editedAt < 300 ? 120 : hunt(t0) ? 16 : 0;
    if (scroller.scrollTop !== at) scroller.scrollTop = at;
    if (wait) later(wait);
    // Les vraies hauteurs déplacent des sauts de page : ce qu'on regarde reste
    // en place, pas la ligne du haut, qu'un saut peut en séparer (860 px).
    else if (due) { holdPlace(); askLines(); }
  }

  // ---- feuilles
  /** Champs PAGE, NUMPAGES et SECTIONPAGES d'un en-tête ou d'un pied sur la feuille de rang `nth`. */
  function pageFields(zone: HTMLElement, nth: number) {
    for (const f of Array.from(zone.querySelectorAll("[data-field]")) as HTMLElement[]) {
      const kind = f.dataset.field;
      const text = kind === "page" ? folios[nth] : kind === "numpages" ? String(pageCount) : kind === "sectionpages" ? String(leaves.of.filter((x) => x === leaves.of[nth]).length) : null;
      if (text !== null && f.textContent !== text) f.textContent = text;
    }
  }
  /** Copie à montrer sur une feuille : rien ne s'y modifie, rien ne s'y retrouve. */
  function copyOf<T extends Element>(el: T): T {
    const c = el.cloneNode(true) as T;
    for (const x of [c, ...Array.from(c.querySelectorAll("[contenteditable],[data-idx],.d-cs"))]) { for (const a of ["contenteditable", "data-idx", "data-cs"]) x.removeAttribute(a); x.classList.remove("d-cs"); }
    return c;
  }
  /** En-tête d'un tableau, prêt à répéter en haut d'une feuille ; refait à chaque mise en page. */
  const headCopies = new WeakMap<Element, { pass: number; el: HTMLElement; sig: string }>();
  function headCopy(table: HTMLTableElement) {
    const had = headCopies.get(table);
    if (had?.pass === passes) return had;
    const at = Tables.drawnOf(table)!;
    const t = table.cloneNode(false) as HTMLTableElement;
    const group = table.querySelector(":scope > colgroup");
    if (group) t.append(group.cloneNode(true));
    t.append(...at.rows.slice(0, Tables.headRows(at.shape)).map((tr) => copyOf(tr)));
    const el = document.createElement("div");
    el.className = "d-head";
    el.append(t);
    const out = { pass: passes, el, sig: el.outerHTML };
    headCopies.set(table, out);
    return out;
  }
  /** Tableaux dont l'en-tête se répète, par feuille, parmi les morceaux éveillés. */
  function headsBySheet(): Map<number, HTMLTableElement> {
    const out = new Map<number, HTMLTableElement>();
    for (const c of chunks) if (!c.off) for (const g of c.cuts) if (g.head) {
      const bl = c.blocks[g.b];
      out.set(nthAt(pageY(c, bl.at) - g.head + 1), bl.el.closest("table")!);
    }
    return out;
  }
  /** Feuilles remplies (en-tête et pied de page, en-tête de tableau), et ce qu'elles montrent. */
  const filled = new Map<HTMLElement, string>();
  let pinned: HTMLElement[] = [];
  /** L'histoire que montre un en-tête ou un pied, la feuille où il s'écrit et sa hauteur sur elle. */
  const zoneIds = new WeakMap<Element, string>();
  let zoneSpots = new Map<HTMLElement, { nth: number; y: number }>();
  /** Compte de ce qui change les en-têtes et les pieds. */
  let zoneSig = "", zoneEra = 0;
  /** Ce qui place chaque feuille. */
  const sheetCss: string[] = [];
  /** Cette section montre-t-elle cet en-tête ou ce pied ? */
  function shows(sect: number, z: HTMLElement): boolean {
    const own = model!.sections?.length ? sects()[sect] : null, id = zoneIds.get(z);
    return !own || own.header === id || own.footer === id;
  }
  /** Hauteur d'un en-tête ou d'un pied sur une feuille. */
  const zoneTop = (z: HTMLElement, { pg, high }: Leaf) => (z.classList.contains("d-ftr") ? high - pg.footer * ptPx - z.offsetHeight : pg.header * ptPx);
  /** Feuilles derrière le texte. Leurs en-têtes et pieds ne se remplissent que près de la vue. */
  function drawSheets() {
    const end = leaf(pageCount - 1), many = sects().length > 1, w = paper.offsetWidth;
    const min = `${end.top + end.high}px`;
    if (paper.style.minHeight !== min) paper.style.minHeight = min;
    const sides = (pg: Page, from = 0) => `--ml:${inPt(from + pg.left)};--mr:${inPt(from + pg.right)};--mt:${inPt(pg.top)}`;
    pinned = Array.from(paper.querySelectorAll<HTMLElement>(":scope > .d-zone.pinned"));
    zoneSpots = new Map();
    for (const z of pinned) {
      // Le vrai, qu'on peut modifier, est sur la première feuille qui le montre.
      const nth = leaves.of.findIndex((x) => shows(x, z));
      if (z.hidden !== nth < 0) z.hidden = nth < 0;
      if (nth < 0) continue;
      zoneSpots.set(z, { nth, y: 0 });
      if (many) { const { pg } = leaf(nth); for (const x of sides(pg, inset(pg)).split(";")) { const [key, v] = x.split(/:(.*)/s); if (z.style.getPropertyValue(key) !== v) z.style.setProperty(key, v); } }
      loadFigures(z);
      pageFields(z, nth);
    }
    arrange(Array.from(zoneSpots.keys(), (el) => ({ el, page: () => wrapPage(null) })));
    for (const [z, spot] of zoneSpots) {
      const on = leaf(spot.nth), top = `${on.top + (spot.y = zoneTop(z, on))}px`;
      if (z.style.top !== top) z.style.top = top;
    }
    const sig = `${pageCount}|${pinned.map((z) => z.outerHTML).join("")}`;
    if (sig !== zoneSig) { zoneSig = sig; zoneEra++; }
    while (sheets.childElementCount > pageCount) { filled.delete(sheets.lastElementChild as HTMLElement); sheets.lastElementChild!.remove(); }
    sheetCss.length = Math.min(sheetCss.length, sheets.childElementCount);
    for (let k = 0; k < pageCount; k++) {
      const { pg, top, high } = leaf(k), side = inset(pg);
      const css = `left:${side * ptPx}px;top:${top}px;width:${side ? pg.width * ptPx : w}px;height:${high}px${many ? `;${sides(pg)}` : ""}`;
      if (sheetCss[k] === css) continue;
      let sh = sheets.children[k] as HTMLElement | undefined;
      if (!sh) { sh = document.createElement("div"); sh.className = "sheet"; sheets.appendChild(sh); }
      sh.style.cssText = sheetCss[k] = css;
    }
  }
  function fillSheets() {
    if (!model?.page || !sheets.childElementCount) return;
    const far = reach(), last = sheets.childElementCount - 1;
    const [a, b] = viewSpan();
    const from = far === Infinity ? 0 : nthAt(a - far), to = far === Infinity ? last : Math.min(last, nthAt(b + far));
    const near = new Set<Element>(), fresh: HTMLElement[] = [], edges: HTMLElement[] = [], moved: [HTMLElement, Leaf][] = [];
    const heads = headsBySheet();
    for (let k = from; k <= to; k++) {
      const on = leaf(k), own = pinned.filter((z) => zoneSpots.has(z) && zoneSpots.get(z)!.nth !== k && shows(on.sect, z));
      const table = heads.get(k), head = table && headCopy(table);
      if (!own.length && !head) continue;
      const sh = sheets.children[k] as HTMLElement;
      near.add(sh);
      const sig = `${zoneEra}|${on.sect}|${folios[k]}|${head ? `${ptPx}|${head.sig}` : ""}`;
      if (filled.get(sh) === sig) continue;
      filled.set(sh, sig);
      sh.replaceChildren(...own.map((z) => {
        const c = copyOf(z), tabbed = z.querySelectorAll<HTMLElement>("[data-tabs]"), { nth, y } = zoneSpots.get(z)!;
        c.style.cssText = `top:${y}px`;
        if (leaves.of[nth] !== on.sect) moved.push([c, on]);
        pageFields(c, k);
        c.querySelectorAll<HTMLElement>("[data-tabs]").forEach((p, n) => Tabs.adopt(p, tabbed[n]));
        edges.push(c);
        return c;
      }));
      if (head) fresh.push(sh.appendChild(head.el.cloneNode(true) as HTMLElement));
    }
    // Un numéro de page n'a pas la largeur de celui d'à côté : le taquet qui le tient bouge.
    seatTabs(edges);
    // D'une feuille à l'autre, un pied peut se replier et ne plus avoir sa hauteur.
    const tops = moved.map(([c, on]) => zoneTop(c, on));
    moved.forEach(([c], k) => { c.style.top = `${tops[k]}px`; });
    // Un tableau commence un demi-filet au-dessus de sa première rangée : sans
    // lui, le bas de l'en-tête tombe juste sur le haut de la rangée qui suit.
    const over = fresh.map((el) => el.querySelector("tr")!.getBoundingClientRect().top - el.getBoundingClientRect().top);
    fresh.forEach((el, k) => { if (over[k]) (el.firstElementChild as HTMLElement).style.marginTop = `${-over[k]}px`; });
    for (const sh of Array.from(filled.keys())) if (!near.has(sh)) { sh.replaceChildren(); filled.delete(sh); }
  }

  /** Redessine un paragraphe. À la même hauteur, sans coupure dedans et les
   *  colonnes en place, rien ne bouge autour : la mise en page reste valable
   *  (presque toutes les frappes). `quick` : sans mesurer, une passe suit de
   *  toute façon. */
  function repaint(idx: number, quick = false) {
    const old = byRank[idx];
    if (!old || !old.isConnected) { scheduleLines(); return; }
    const c = chunkOf(old), bl = blockAt.get(old);
    // Une rangée d'en-tête a des copies sur les feuilles suivantes : une passe les refait.
    const table = old.closest("table"), at = Tables.drawnOf(table);
    const copied = !!table && !!at && headCopies.has(table) && at.rows.slice(0, Tables.headRows(at.shape)).some((tr) => tr.contains(old));
    // À côté d'une image, une lettre peut changer de ligne sans que la hauteur change.
    const beside = !!old.querySelector(".d-pad,.fl");
    /** La fin d'une feuille le coupe : ses étais sont partis avec son ancien texte. */
    const cut = !!c && !!bl && c.cuts.some((g) => g.line && c.blocks[g.b] === bl);
    const same = !quick && !copied && !beside && c && !c.off && c.exact && !(cut && isBare(c)) ? old.getBoundingClientRect().height : -1;
    const tr = same < 0 ? null : old.closest("tr"), cols = tr && colsOf(tr, 0);
    const next = renderPara(idx);
    keepFigures([old], next);
    if (!c?.off) loadFigures(next);
    Tabs.adopt(next, old);
    old.replaceWith(next);
    byRank[idx] = next;
    const drawn = signs.get(old);
    if (drawn) { signs.delete(old); signs.set(next, drawn); }
    spoil(next);
    if (c && bl) {
      // Le bloc suit son élément : sa place reste connue jusqu'à la prochaine mesure.
      bl.el = next;
      if (bl.host === old) bl.host = next;
      blockAt.set(next, bl);
      const sent = c.sent.get(old);
      if (sent !== undefined) { c.sent.delete(old); c.sent.set(next, sent); }
    }
    if (same >= 0) seatTabs([next]);
    if (c && cut && same >= 0) {
      c.gaps = c.gaps.filter((g) => g.el.isConnected);
      dress(c, () => undefined);
      prop(c);
    }
    if (c && same >= 0 && Math.abs(next.getBoundingClientRect().height - same) < 0.02 && (!tr || colsOf(tr, 0) === cols)) {
      const bar = (el: HTMLElement) => el.classList.contains("changed") && el.style.getPropertyValue("--rev-color");
      if (bar(next) !== bar(old)) decorate(c);
      drawSigns();
      c.stale = true;
      later(400);
      return;
    }
    scheduleLines(idx);
  }

  // ------------------------------------------------ positions ↔ DOM
  const paraEl = (n: Node | null): HTMLElement | null => {
    const el = n ? (n.nodeType === 3 ? n.parentElement : (n as Element)) : null;
    return el ? (el.closest(".d-p") as HTMLElement | null) : null;
  };

  function posOf(node: Node, offset: number): Pos | null {
    // Dans l'intervalle entre deux feuilles : ce qui le suit.
    const gap = (node instanceof Element ? node : node.parentElement)?.closest(".d-gap");
    if (gap && paper.contains(gap)) { node = gap.parentNode!; offset = Array.prototype.indexOf.call(node.childNodes, gap) + 1; }
    const p = paraEl(node);
    if (!p && node instanceof Element && (node === paper || paper.contains(node))) {
      // Sélection posée entre des paragraphes (⌘A, tableau) : début du
      // paragraphe qui suit, ou fin du dernier.
      let after: Element | null = null;
      for (let x: Node | null = node.childNodes[offset] || null; x && !after; x = x.nextSibling) if (x instanceof Element) after = x.matches(".d-p") ? x : x.querySelector(".d-p");
      if (after) return { idx: Number((after as HTMLElement).dataset.idx), off: 0 };
      const all = Array.from(node.querySelectorAll(".d-p")) as HTMLElement[];
      const before = all.length ? all[all.length - 1] : byRank[byRank.length - 1];
      return before ? { idx: Number(before.dataset.idx), off: Number(before.dataset.len) } : null;
    }
    if (!p || !paper.contains(p)) return null;
    const idx = Number(p.dataset.idx);
    // La lettre qui se compose est dans la page, pas dans le document : elle ne compte pas.
    const ink = composing?.idx === idx ? composing : null;
    if (node === p) {
      let child = p.childNodes[offset] as HTMLElement | null | undefined;
      while (child?.classList?.contains("d-gap") || child?.classList?.contains("d-pad")) child = child.nextSibling as HTMLElement | null;
      // Les objets hors du fil du texte sont rangés après lui.
      if (child?.classList?.contains("fl")) child = null;
      return { idx, off: child && child.dataset && child.dataset.off !== undefined ? Number(child.dataset.off) : ink && child?.nodeType === 3 ? ink.off : Number(p.dataset.len) };
    }
    const el = node.nodeType === 3 ? node.parentElement! : (node as HTMLElement);
    const span = el.closest("[data-off]") as HTMLElement | null;
    if (!span || !p.contains(span)) return { idx, off: ink ? ink.off : Number(p.dataset.len) };
    const base = Number(span.dataset.off);
    const len = Number(span.dataset.len);
    if (span.dataset.chip || span.dataset.del) {
      return { idx, off: base + (span.dataset.del ? 0 : offset > 0 || node !== span ? len : 0) };
    }
    const r = document.createRange();
    r.selectNodeContents(span);
    try { r.setEnd(node, offset); } catch { return { idx, off: base }; }
    let n = cp(r.toString());
    if (ink && n > ink.off - base) n = Math.max(ink.off - base, n - Math.max(0, cp(span.textContent!) - len));
    return { idx, off: base + clamp(n, 0, len) };
  }

  function domOf(pos: Pos): { node: Node; offset: number } | null {
    const p = paraNode(pos.idx);
    if (!p) return null;
    const all = Array.from(p.querySelectorAll(":scope > [data-off]")) as HTMLElement[];
    const spans = all.filter((s) => !s.classList.contains("fl"));
    // Devant un objet hors du fil du texte, en tête du paragraphe : là où le texte commence.
    if (spans.length < all.length && !spans.some((s) => !s.dataset.del && Number(s.dataset.off) <= pos.off)) {
      const first = spans.find((s) => !s.dataset.del);
      if (first) return domOf({ idx: pos.idx, off: Number(first.dataset.off) });
    }
    for (const s of spans) {
      if (s.dataset.del) continue;
      const so = Number(s.dataset.off);
      const len = Number(s.dataset.len);
      if (pos.off < so || pos.off > so + len) continue;
      if (s.dataset.chip) {
        if (pos.off === so) return { node: p, offset: Array.prototype.indexOf.call(p.childNodes, s) };
        continue;
      }
      // Fin d'un segment suivi d'un autre : préférer le début du suivant
      // seulement s'il est du texte (la frappe prolonge le segment courant).
      let left = pos.off - so;
      const walker = document.createTreeWalker(s, NodeFilter.SHOW_TEXT);
      let t = walker.nextNode() as Text | null;
      while (t) {
        const n = cp(t.data);
        if (left <= n) return { node: t, offset: Array.from(t.data).slice(0, left).join("").length };
        left -= n;
        t = walker.nextNode() as Text | null;
      }
    }
    const last = spans.filter((s) => !s.dataset.del).pop();
    if (last && pos.off >= Number(p.dataset.len)) return { node: p, offset: Array.prototype.indexOf.call(p.childNodes, last) + 1 };
    return { node: p, offset: 0 };
  }

  function readSel(): Sel | null {
    if (ghost) return ghost.sel;
    const s = getSelection();
    if (!s || !s.rangeCount) return null;
    const r = s.getRangeAt(0);
    const a = posOf(r.startContainer, r.startOffset);
    const b = posOf(r.endContainer, r.endOffset);
    if (!a || !b) return null;
    // Une sélection reste dans son histoire (corps, une note, un en-tête).
    if (model && storyAt(a.idx) !== storyAt(b.idx)) {
      const last = storySpan(a.idx)[1];
      return { a, b: { idx: last, off: cp(model.paragraphs[last].text) } };
    }
    return { a, b };
  }
  const collapsed = (s: Sel) => s.a.idx === s.b.idx && s.a.off === s.b.off;
  /** La sélection d'écran, dite dans les rangs de `next` : l'agent a pu
   *  ajouter des paragraphes ou des mots avant elle. */
  function selIn(next: Model): Sel | null {
    const s = readSel();
    return s && model ? selFrom(model.paragraphs, next.paragraphs, s) : s;
  }
  /** Une sélection relevée quand les paragraphes étaient `was`, dans ceux de `now`. */
  function selFrom(was: Para[], now: Para[], s: Sel): Sel {
    const at = (pos: Pos): Pos => {
      const p = was[pos.idx];
      if (!p || was === now) return pos;
      const idx = homeOf(was, now, pos.idx), head = cutFrom(was, now, pos.idx, idx);
      if (head && pos.off < cp(p.text.slice(0, head.len))) return { idx: head.idx, off: pos.off };
      const q = now[idx];
      return { idx, off: !q || q.text === p.text ? pos.off : shiftedAt(Array.from(p.text), Array.from(q.text), pos.off) };
    };
    const a = at(s.a);
    return { a, b: collapsed(s) ? a : at(s.b) };
  }

  /** Où l'on écrivait, tant que le clavier est ailleurs : le navigateur efface
   *  alors la sélection de la page (dans un champ, partout ; dans WebKit, aussi
   *  sur un bouton ou dans une liste, et avant même de le dire). */
  let wrote: { sel: Sel; was: Para[] } | null = null;
  const heldSel = (): Sel | null => readSel() || (wrote && model ? selFrom(wrote.was, model.paragraphs, wrote.sel) : null);
  function leaveSel(sel = readSel()) { if (sel && model) wrote = { sel, was: model.paragraphs }; }
  /** Rend le clavier à la page, là où on écrivait ; faux si elle ne l'avait pas. */
  function backToText(sel: Sel | null): boolean {
    if (!sel || locked()) return false;
    // La place d'abord : prendre le clavier sans elle mettrait le curseur au début du document.
    setCaret(sel.a, collapsed(sel) ? undefined : sel.b);
    if (document.activeElement !== paper) paper.focus({ preventScroll: true });
    return true;
  }
  /** Ce qui a le clavier à côté de la page : une rangée de menu, un bouton, un champ. */
  const holder = () => {
    const el = document.activeElement;
    return el instanceof HTMLElement && el !== paper && el !== document.body ? el : null;
  };
  /** Une sélection posée dans un texte modifiable y amène le clavier. Quand la
   *  page remet la sienne d'elle-même (une réponse, une retouche de Claude),
   *  elle le rend à `el` : un menu ouvert juste après une lettre le perdait
   *  (2026-12-23). */
  function yieldTo(el: HTMLElement | null) {
    if (!el?.isConnected || document.activeElement !== paper) return;
    leaveSel();
    el.focus({ preventScroll: true });
  }

  /** La marque du paragraphe est barrée : il se joindra au suivant. */
  const markGone = (p: Para) => (p.pend_mark ? p.pend_mark === "del" : p.mark_change !== undefined && changeById().get(p.mark_change)?.kind === "paragraph-del");
  /** Une place que la vue cache va au texte montré le plus proche : le début
   *  du paragraphe que rejoint ce qui est barré, la fin de celui auquel il
   *  s'est joint, ou la suite d'une rangée ou d'un tableau barrés. */
  function onView(pos: Pos): Pos {
    const P = model!.paragraphs;
    let k = pos.idx;
    if (!P[k] || !veiled(k)) return pos;
    while (veiled(k) && markGone(P[k]) && together(P[k], P[k + 1])) k++;
    if (!veiled(k)) return { idx: k, off: 0 };
    const next = beside(k, 1), prev = beside(k, -1);
    if (next >= 0 && (prev < 0 || (P[k].cell && !together(P[prev], P[k])))) return { idx: next, off: 0 };
    return prev >= 0 ? { idx: prev, off: cp(P[prev].text) } : pos;
  }

  function setCaret(pos: Pos, end?: Pos) {
    // Tant qu'une équation ouverte a le clavier, la page n'a pas de curseur à poser.
    if (Equation.busy && document.activeElement !== paper) return;
    const a = domOf(onView(pos));
    if (!a) return;
    const r = document.createRange();
    r.setStart(a.node, a.offset);
    const b = end ? domOf(onView(end)) : null;
    if (ghost) {
      const from = posOf(a.node, a.offset) || pos;
      ghost.sel = { a: from, b: (b && posOf(b.node, b.offset)) || from };
      return;
    }
    if (b) r.setEnd(b.node, b.offset); else r.collapse(true);
    const s = getSelection();
    // Déjà là : au pli d'une ligne, le navigateur sait de quel côté du pli il est, et l'oublierait.
    if (!b && s?.isCollapsed && s.focusNode === a.node && s.focusOffset === a.offset && document.activeElement === paper) return;
    s?.removeAllRanges();
    s?.addRange(r);
    TableUi.paint();
  }
  /** Ce qu'une sélection prend de chaque paragraphe (`e` infini : jusqu'à sa
   *  fin) ; entre deux cellules d'un tableau, le texte entier de celles qu'elle choisit. */
  function* spansOf(sel: Sel): Generator<{ idx: number; s: number; e: number }> {
    const cells = TableUi.paras(sel);
    for (const idx of cells || rowOf(sel.a.idx, sel.b.idx)) {
      yield { idx, s: cells || idx !== sel.a.idx ? 0 : sel.a.off, e: cells || idx !== sel.b.idx ? Infinity : sel.b.off };
    }
  }
  /** Les passages d'une sélection, sans ceux qui sont vides. */
  const runRanges = (sel: Sel) => [...spansOf(sel)].map((x) => (x.e === Infinity ? { ...x, e: cp(virtualText(x.idx)) } : x)).filter((x) => x.e > x.s);
  /** Les rangs de `a` à `b`. */
  function* rowOf(a: number, b: number) { for (let k = a; k <= b; k++) yield k; }

  // --------------------------------------------------------- application
  /** Paragraphe par rang : dans un lot, les jointures (du dernier au
   *  premier) et les coupes gardent valides les rangs qu'on vise ensuite. */
  const ref = (idx: number) => refIn(storyAt(idx), storySpan(idx)[0], idx);

  /** Où la base a laissé le curseur, dans les rangs de `m`. */
  function landed(m: Model, r: { paragraph?: string; at?: number } | null): Sel | null {
    const idx = r?.paragraph ? idxOfRef(m, r.paragraph) : -1;
    if (idx < 0) return null;
    const pos = { idx, off: Math.min(r!.at || 0, cp(m.paragraphs[idx].text)) };
    return { a: pos, b: pos };
  }

  /** Rien ne change de place, sauf ce que des lignes de table ajoutées ou retirées plus haut décalent. */
  const samePlace = ({ a, b }: Sel) => (_: Model, r: any): Sel => {
    const at = (p: Pos) => ({ idx: AtelierDocxToc.shifted(p.idx, r?.moved), off: p.off });
    return { a: at(a), b: at(b) };
  };

  /** `caret` : la sélection à poser, dans les rangs de `next` ; « keep »
   *  garde celle de l'écran sur son texte.
   *  `outside` : le changement vient de Word ou de l'agent, ce qu'on regarde
   *  ne bouge pas. Sinon c'est nous, et c'est ce qui précède la retouche. */
  function applyModel(next: Model, caret?: Sel | null | "keep", outside = false) {
    // Une version d'avant est à l'écran : le document avance derrière elle.
    if (peek) { peek.next = next; return; }
    drawModel(normalize(next), caret, outside);
  }
  /** Passe la page à `next`, déjà normalisé : seul ce qui change se redessine. */
  function drawModel(next: Model, caret?: Sel | null | "keep", outside = false) {
    const prev = model, plan = sketch, waiting = structBusy || backlog.length > 0;
    if (waiting && caret === "keep") observe();
    // Rien à voir avec l'objet en projet : il se redessinera sur le document à
    // jour, et le curseur restera où on l'a mis entre-temps.
    const again = plan && !plan.done ? plan : null, kept = again && selFrom(again.base.paragraphs, next.paragraphs, again.sel);
    const held = again && !again.loose ? readSel() : null;
    const sel = caret !== "keep" ? caret : !again ? selIn(next) : again.loose ? kept : null;
    // Un geste ramène le clavier à la page, sauf d'un menu qu'on a ouvert depuis ; une réponse, jamais.
    const had = caret === "keep" || openMenu ? holder() : null;
    endSketch();
    if (trial) { trial.base = next; if (trial.done) trial = null; }
    if (prev && !outside) holdFor(prev, next); else holdPlace(!outside);
    changeById();
    const bars = formatsBy;
    model = next;
    if (waiting && prev && !again) carry(prev.paragraphs, next.paragraphs);
    redraw(prev, bars);
    Captions.after(prev);
    References.hide();
    if (sel) setCaret(sel.a, collapsed(sel) ? undefined : sel.b);
    if (waiting && !again) { if (caret === "keep") glance(); else stay(); }
    TableUi.refresh();
    if (draft) rebaseSeg(draft);
    if (popOn) { paintHeld(); seatPop(); } else if (menuOn) paintHeld();
    renderCards();
    figSync();
    renderStatus();
    syncToolbar();
    if (findOpen()) runFind("keep");
    // Le chat voit le document relu (commentaires de l'agent compris).
    live?.schedule();
    notice.classList.toggle("show", next.openInWord);
    if (next.openInWord) {
      notice.innerHTML = `${ICON.warn}<span>Ce document est aussi ouvert dans Word. Ferme-le dans Word avant de le retoucher ici : Word écraserait ces retouches à son prochain enregistrement.</span>`;
    }
    triSync();
    if (!linesFrame) restorePlace();
    if (again) {
      showSketch(again.make, again.loose, kept);
      const to = held && (sketch ? selFrom(prev!.paragraphs, model!.paragraphs, held) : kept);
      if (to) setCaret(to.a, collapsed(to) ? undefined : to.b);
      if (waiting) { carry(prev!.paragraphs, model!.paragraphs); glance(); }
    }
    yieldTo(had);
    Equation.refresh();
    void showTrial();
  }

  /** État d'enregistrement dans le pied ; tout autre message passe en toast. */
  const SAVING = "Enregistrement…";
  const SAVED = "Enregistré dans le .docx";
  function status(text: string, err = false) {
    const sv = $("ftSave");
    if (text === SAVING || text === SAVED) {
      if (!peek && (recovery || saveWarning)) {
        sv.classList.remove("busy");
        sv.textContent = recovery ? "À récupérer" : "Non enregistré";
        sv.dataset.tooltip = recovery ? "Récupérez la saisie avant de fermer le document" : saveWarning;
        return;
      }
      const busy = text === SAVING && !peek;
      sv.classList.toggle("busy", busy);
      sv.innerHTML = peek ? "Lecture seule" : busy ? "Enregistrement…"
        : journalRevision ? "Enregistré dans le journal" : `${ic("check", 12)}Enregistré`;
      sv.dataset.tooltip = peek ? "Une version d’avant ne se modifie pas" : busy ? "Envoi des retouches"
        : journalRevision ? "Retouches dans le journal de récupération. Écriture du fichier .docx en attente de confirmation." : SAVED;
      return;
    }
    toast(text, err);
  }
  /** Un geste d'écriture devant une version d'avant : dire pourquoi rien ne
   *  bouge, et comment revenir au document. */
  function refuse() {
    toast("Cette version est en lecture seule.", false, 5000, { label: "Revenir au document", kbd: "Échap", run: () => void versions.escape() });
  }
  /** Une écriture part (1) ou finit (−1), refusée ou non : le pied suit. */
  function saving(step: 1 | -1) {
    if (step > 0 && !wordDirty) changedWord();
    inflight += step;
    status(inflight ? SAVING : SAVED);
  }
  const toastEl = $("toast");
  let toastTimer = 0;
  /** Un toast peut porter une action (« Annuler ») : il capte alors le clic. `plain` : un bouton, pour ce qu'on propose. */
  function toast(text: string, err = false, ms?: number, action?: { label: string; kbd?: string; plain?: boolean; run: () => void }) {
    toastEl.textContent = text;
    toastEl.classList.toggle("act", !!action);
    toastEl.classList.toggle("ask", !!action?.plain);
    if (action) {
      const b = document.createElement("button");
      b.className = action.plain ? "btn" : "ub";
      b.innerHTML = `${esc(action.label)}${action.kbd ? `<kbd>${esc(action.kbd)}</kbd>` : ""}`;
      b.addEventListener("click", () => { toastEl.classList.remove("show"); clearTimeout(toastTimer); action.run(); });
      toastEl.append(" ", b);
    }
    toastEl.classList.toggle("err", err);
    toastEl.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toastEl.classList.remove("show"), ms ?? (err ? 4200 : 2200));
  }

  const sentence = (m: string) => (/[.!?…]$/.test(m.trim()) ? m.trim() : `${m.trim()}.`);
  /** Conserve tout le texte dans le panneau, y compris quand le navigateur
   *  refuse le presse-papiers. Un second refus ne remplace pas le premier. */
  function rescue(texts: string[], why: string, autoCopy = true) {
    const text = texts.join("");
    if (!text) return;
    changedWord();
    if (!recovery) {
      const box = document.createElement("div");
      box.className = "pop show";
      box.style.cssText = "right:12px;bottom:44px";
      box.setAttribute("role", "region");
      box.setAttribute("aria-label", "Saisie non enregistrée");
      box.innerHTML = `<label>Saisie non enregistrée. Conservez ce texte avant de fermer.
        <textarea readonly rows="4" aria-label="Texte à récupérer" style="width:100%;display:block;margin-top:6px"></textarea></label>
        <div class="c-foot"><button type="button" class="btn q">Copier</button>
        <button type="button" class="btn primary">J’ai récupéré le texte</button></div>`;
      recovery = box.querySelector("textarea")!;
      const area = recovery;
      const [copy, done] = box.querySelectorAll("button");
      copy.onclick = async () => {
        area.select();
        try { await navigator.clipboard.writeText(area.value); toast("Texte copié"); }
        catch { toast("Le presse-papiers est indisponible. Copiez le texte sélectionné.", true); }
      };
      done.onclick = () => {
        box.remove();
        recovery = null;
        status(inflight ? SAVING : SAVED);
      };
      document.body.append(box);
      status(SAVED);
    }
    recovery.value += (recovery.value ? "\n" : "") + text;
    if (!autoCopy) {
      recovery.focus();
      recovery.select();
      toast(why, true, 9000);
      return;
    }
    const shown = clip(oneLine(text), 120);
    const say = (copied: boolean) => toast(`${why} Ta saisie « ${shown} » ${copied ? "est copiée dans le presse-papiers : colle-la où il faut." : "n'a pas été enregistrée : recopie-la."}`, true, 9000);
    try {
      navigator.clipboard.writeText(text).then(() => say(true), () => say(false));
    } catch {
      say(false);
    }
  }

  /** File d'attente : une retouche à la fois, dans l'ordre des gestes. */
  function enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = chain.then(fn, fn);
    chain = run.catch(() => undefined);
    return run;
  }

  /** Cible d'une retouche désignée par identifiant, telle qu'on la voit :
   *  si l'agent (ou Word) a écrit entre-temps, le serveur l'applique quand
   *  même tant que ce commentaire ou ce suivi n'a pas changé, au lieu de
   *  jeter le geste (résolutions et réponses perdues, 2026-11-14). */
  function withExpect(op: Op): Op {
    if (!model) return op;
    if (op.op === "batch" && Array.isArray(op.ops)) return { ...op, ops: (op.ops as Op[]).map(withExpect) };
    const id = Number(op.op === "reply" ? op.parent : op.id);
    if (op.op === "accept" || op.op === "reject") {
      const ch = model.changes.find((x) => x.id === id);
      return ch ? { ...op, expect: { author: ch.author, text: ch.text, kind: ch.kind, ...(ch.date ? { date: ch.date } : {}) } } : op;
    }
    if (op.op === "resolve" || op.op === "reply" || op.op === "edit_comment" || op.op === "delete_comment") {
      const c = model.comments.find((x) => x.id === id);
      return c ? { ...op, expect: { author: c.author, text: c.text, ...(c.date ? { date: c.date } : {}) } } : op;
    }
    return op;
  }

  /** Envoie une retouche ; faux : refusée. Un refus se dit aussitôt : la
   *  relecture qui le suit ne retient que les gestes d'après. `trace` : le
   *  suivi, tel qu'il était au moment du geste. */
  function sendOp(op: Op, caret?: (m: Model, result: any) => Sel | null, trace = tracked): Promise<boolean> {
    if (peek) { refuse(); return Promise.resolve(false); }
    op = withExpect(op);
    return new Promise((answer) => void enqueue(async () => {
      saving(1);
      try {
        for (let attempt = 0; attempt < 3; attempt++) {
          const base = real();
          try {
            const r = await api("/docx/op", { path: PATH, revision: base.revision, author, tracked: trace, op });
            land(modelFromResponse(r, model)!, caret && ((m) => caret(m, r.result)));
            Toc.due();
            answer(true);
            return;
          } catch (e: any) {
            if (e.status === 409 && attempt < 2) {
              // Word ou l'agent a écrit entre-temps : relire, et refaire le
              // geste sur la version à jour, replacé autour de ce que l'autre
              // a retouché dans son paragraphe (commentaire posé, collage,
              // remplacement perdus quand l'agent écrivait, 2026-11-14).
              const fresh: Model = normalize(await api(`/docx/model?path=${enc(PATH)}`));
              const moved = moveOp(op, base, fresh);
              applyModel(fresh, "keep", true);
              if (moved) { op = moved; continue; }
              failures++;
              status("Le document a changé pendant ce geste : refais-le sur la version à jour.", true);
              return;
            }
            throw e;
          }
        }
      } catch (e: any) {
        failures++;
        status(e.message || String(e), true);
        answer(false);
        try { applyModel(await api(`/docx/model?path=${enc(PATH)}`), "keep"); } catch { /* le message reste */ }
      } finally {
        saving(-1);
        answer(false);
      }
    }));
  }
  /** Champs de position des retouches qui visent un passage d'un paragraphe. */
  const POS_OF: Record<string, string[]> = {
    insert: ["at"], insert_runs: ["at"], insert_toc: ["at"], insert_note: ["at"], insert_image: ["at"], insert_images: ["at"], insert_table: ["at"], insert_math: ["at"], split: ["at"], page_break: ["at"], style_adopt: ["at"],
    replace_range: ["start", "end"], comment_range: ["start", "end"], format_range: ["start", "end"], link: ["start", "end"],
  };
  /** Retouches qui visent un paragraphe entier (texte indifférent). */
  const WHOLE_PARA = new Set(["format_paragraph", "insert_row", "delete_row", "delete_table", "insert_column", "delete_column", "merge_cells", "split_cell", "table_borders", "table_header", "table_style", "column_widths", "insert_caption", "caption_label", "caption_side", "update_toc", "delete_toc"]);
  /** Rang dans `m` du paragraphe que désigne `r` (forme de `refFor`/`refIn`). */
  function idxOfRef(m: Model, r: string): number {
    const dot = r.lastIndexOf(".");
    const st = dot >= 0 ? r.slice(0, dot) : "";
    const local = dot >= 0 ? r.slice(dot + 1) : r;
    if (local.startsWith("id:")) {
      const pid = local.slice(3).toLowerCase();
      const hits = m.paragraphs.map((p, k) => ((p.story || "") === st && (p.para_id || "").toLowerCase() === pid ? k : -1)).filter((k) => k >= 0);
      return hits.length === 1 ? hits[0] : -1;
    }
    const n = /^p(\d+)$/.exec(local);
    if (!n) return -1;
    const start = m.paragraphs.findIndex((p) => (p.story || "") === st);
    const k = start < 0 ? -1 : start + Number(n[1]);
    return k >= 0 && m.paragraphs[k] && (m.paragraphs[k].story || "") === st ? k : -1;
  }
  /** Rang dans `fresh` du paragraphe `i` de `base`, retrouvé sans doute ; −1 sinon. */
  function foundAgain(base: Model, fresh: Model, i: number): number {
    const p = i >= 0 ? base.paragraphs[i] : null;
    if (!p) return -1;
    const hits = p.para_id ? fresh.paragraphs.map((q, k) => (q.para_id === p.para_id ? k : -1)).filter((k) => k >= 0) : [];
    const j = hits.length === 1 ? hits[0] : fresh.paragraphs[i]?.text === p.text ? i : -1;
    return j >= 0 && (fresh.paragraphs[j].story || "") === (p.story || "") ? j : -1;
  }
  /** Le passage [s, e) du paragraphe `i` de `base`, dans le paragraphe `j` de `fresh` ; null si l'autre l'a retouché. */
  function movedIn(base: Model, fresh: Model, i: number, j: number, s: number, e: number): [number, number] | null {
    const p = base.paragraphs[i], f = fresh.paragraphs[j];
    if (f.text === p.text) return [s, e];
    const h = p.para_id ? diffHunks(Array.from(p.text), Array.from(f.text)) : null;
    return h && moveRange(h, s, e);
  }
  /** Le geste `op`, calculé sur `base`, refait sur `fresh` après une
   *  écriture de l'autre ; null s'il ne s'y retrouve pas sans doute
   *  (paragraphe introuvable, ou retouche de l'autre dans le passage). */
  function moveOp(op: Op, base: Model, fresh: Model): Op | null {
    if (op.op === "batch" && Array.isArray(op.ops)) {
      const ops = op.ops as Op[];
      // Les rangs d'un lot qui coupe ou joint suivent l'état du milieu du lot.
      if (ops.some((o) => o.op === "split" || o.op === "join" || o.op === "insert_runs") && ops.length > 1) return null;
      const out = ops.map((o) => moveOp(o, base, fresh));
      return out.every(Boolean) ? { ...op, ops: out as Op[] } : null;
    }
    if (Array.isArray(op.paragraphs)) {
      const out = (op.paragraphs as string[]).map((paragraph) => moveOp({ op: "format_paragraph", paragraph }, base, fresh)?.paragraph);
      return out.every(Boolean) ? { ...op, paragraphs: out } : null;
    }
    if (op.expect) return op; // visé par identifiant : le serveur vérifie la cible
    if (op.op === "style_set" || op.op === "caption_style") return op; // un style, où que soient ses paragraphes
    if (op.op === "insert_ref") {
      // La légende citée se retrouve à part : elle est ailleurs dans le document.
      const { to, ...rest } = op, home = foundAgain(base, fresh, idxOfRef(base, String(to)));
      const put = home < 0 ? null : moveOp({ ...rest, op: "insert" }, base, fresh);
      return put && { ...put, op: op.op, to: refFor(fresh, home) };
    }
    if (op.over) {
      // Des images, une équation à la place d'un passage : il se retrouve comme celui qu'on efface.
      const { to, end } = op.over as { to: string; end: number }, cut = moveOp({ op: "delete_range", paragraph: op.paragraph, start: op.at, to, end }, base, fresh);
      return cut && { ...op, paragraph: cut.paragraph, at: cut.start, over: { to: cut.to, end: cut.end } };
    }
    const keys = POS_OF[op.op as string];
    if (!keys && !WHOLE_PARA.has(op.op as string) && !["join", "delete_range", "replace_math"].includes(op.op as string)) return null;
    const i = idxOfRef(base, String(op.paragraph || "")), j = foundAgain(base, fresh, i);
    if (j < 0) return null;
    const p = base.paragraphs[i], f = fresh.paragraphs[j];
    const out: Op = { ...op, paragraph: refFor(fresh, j) };
    if (op.op === "delete_range") {
      // Tout ce qu'on efface est encore ce qu'on a vu.
      const to = idxOfRef(base, String(op.to || "")), end = foundAgain(base, fresh, to), n = to - i;
      if (n < 0 || end - j !== n) return null;
      for (let k = 1; k < n; k++) if (fresh.paragraphs[j + k].text !== base.paragraphs[i + k].text) return null;
      const s = Number(op.start), e = Number(op.end);
      const head = movedIn(base, fresh, i, j, s, n ? cp(p.text) : e), tail = n ? movedIn(base, fresh, to, end, 0, e) : head;
      return head && tail && { ...out, start: head[0], to: refFor(fresh, end), end: tail[1] };
    }
    if (op.op === "replace_math") {
      // La même équation, seule de son espèce si l'autre a changé ses voisines.
      const [was, now] = [p, f].map((q) => q.segments.filter((g) => g.latex !== undefined && !removedSeg(g)).map((g) => g.latex));
      if (was.length === now.length && was.every((tex, k) => tex === now[k])) return out;
      const k = now.indexOf(was[Number(op.index)]);
      return k >= 0 && now.lastIndexOf(now[k]) === k ? { ...out, index: k } : null;
    }
    if (op.op === "join") {
      const a = base.paragraphs[i - 1], b = fresh.paragraphs[j - 1];
      return f.text === p.text && a && b && a.text === b.text ? out : null;
    }
    if (!keys) {
      // D'une cellule à l'autre : l'autre bout se retrouve aussi, aussi loin qu'avant.
      if (op.to === undefined) return out;
      const to = idxOfRef(base, String(op.to)), end = foundAgain(base, fresh, to);
      return end >= 0 && end - j === to - i ? { ...out, to: refFor(fresh, end) } : null;
    }
    const s = Number(op[keys[0]]);
    const at = movedIn(base, fresh, i, j, s, keys[1] ? Number(op[keys[1]]) : s);
    if (!at) return null;
    out[keys[0]] = at[0];
    if (keys[1]) out[keys[1]] = at[1];
    return out;
  }

  // ------------------------------------------- gestes montrés d'avance
  // Frappe, effacement, Entrée, jointure et mise en forme s'affichent tout
  // de suite : chaque geste entre dans la file `pend`, appliqué au modèle
  // local par-dessus le dernier état confirmé du serveur (`confirmed`,
  // étapes successives dans `stages`), puis envoyé dans l'ordre. Frappe et
  // effacements consécutifs dans un même passage se fondent en UNE retouche
  // (`replace_range`) qui part à la pause ; Entrée, jointure et mise en forme
  // partent aussitôt. À chaque réponse, le geste confirmé sort de la file et
  // les suivants sont rejoués sur le modèle du serveur. Un refus rend
  // l'écran à l'état du serveur et la saisie perdue à l'utilisateur.
  // Invariant : file vide ⇒ `model` est l'état du serveur.
  type Props = Record<string, unknown>;
  type Pend = {
    k: "text" | "split" | "join" | "fmt";
    /** Paragraphe visé, rang dans l'état qui précède le geste (join : le second). */
    idx: number;
    /** Texte attendu de ce paragraphe au moment d'envoyer (garde-fou). */
    expect: string;
    tracked: boolean;
    /** text : remplace [s, e) par `w` ; split : coupe en `s`. */
    s: number; e: number; w: string;
    /** Confié à la file d'envoi ; `flying` : requête partie ; `gone` : envoyé à la fermeture. */
    sent?: boolean; flying?: boolean; gone?: boolean;
    /** text : ne se fond avec aucun autre geste (objet effacé d'un bloc). */
    seal?: boolean;
    /** join : texte attendu du paragraphe précédent. */
    expectPrev?: string;
    /** fmt : plages (avec leur texte attendu). */
    ranges?: { idx: number; s: number; e: number; t: string }[];
    /** fmt : propriétés posées ; text : celles choisies avant de taper. */
    props?: Props;
  };
  let pend: Pend[] = [];
  let confirmed: Model | null = null;
  let stages: Model[] = [];
  /** Modèle complet du serveur d'après sa réponse à `/docx/op`. */
  const serverModelOf = (r: any, _base: Model): Model | null => (r && r.model ? normalize(r.model) : null);

  const removedSeg = (g: Seg) => g.rev === "del" || g.rev === "moveFrom";
  const segLen = (g: Seg) => (removedSeg(g) ? 0 : cp(g.text));
  const segsText = (segs: Seg[]) => segs.filter((g) => !removedSeg(g)).map((g) => g.text).join("");
  const FMT = ["b", "i", "u", "strike", "sup", "sub", "font", "size", "highlight", "color"] as const;
  /** Ce qui serre ou écarte les lettres : la barre n'en parle pas, la frappe le prolonge. */
  const LETTERS = ["kern", "liga", "spacing"] as const;
  /** Mise en forme d'un segment, pour la frappe qui le prolonge. */
  function fmtOf(g?: Seg | null): Seg {
    const o: Seg = { text: "", kind: "text" };
    if (g) for (const k of [...FMT, ...LETTERS]) if (g[k] !== undefined) (o as Props)[k] = g[k];
    return o;
  }
  /** Le segment avec ces propriétés, dites comme la base les dira : gras,
   *  italique et couleur seulement s'ils diffèrent de ce que donne le
   *  paragraphe (`look`). Faux ou « none » retire ; `plain` rend l'allure du
   *  paragraphe, sauf à un lien qui garde la sienne. */
  function dressed(g: Seg, props?: Props, look: Look = {}): Seg {
    const n: Seg = { ...g }, to = n as Props;
    if (!props) return n;
    if (props.plain) for (const k of [...FMT, ...LETTERS]) if (!g.link || (k !== "u" && k !== "color")) delete to[k];
    for (const [k, v] of Object.entries(props)) {
      const said = k === "b" || k === "i" ? !!look[k] : k === "color" ? look.color || "auto" : false;
      const want = k === "b" || k === "i" ? !!v : k === "color" ? (v && v !== "auto" ? String(v).toUpperCase() : "auto") : v && v !== "none" ? v : false;
      if (k === "plain" || want === said) delete to[k];
      else to[k] = want;
    }
    if (props.sup) delete to.sub;
    else if (props.sub) delete to.sup;
    return n;
  }
  /** Segments de texte que touche [s, e) ; en limite, celui de gauche d'abord. */
  function textAt(segs: Seg[], s: number, e = s): Seg[] {
    const out: Seg[] = [];
    let o = 0;
    for (const g of segs) {
      const len = segLen(g);
      if (len && g.kind === "text" && (s === e ? o <= s && s <= o + len : o < e && s < o + len)) out.push(g);
      o += len;
    }
    return out;
  }
  /** Le lien où se passe ce qui va de `s` à `e`. Il ne grandit que par le
   *  milieu : à ses bords, on écrit à côté, comme dans Word. Mais c'est bien
   *  lui qu'on y ouvre ou qu'on y change (`edge`). */
  function linkAt(segs: Seg[], s: number, e = s, edge = false): { url: string; s: number; e: number } | null {
    let o = 0, l: { url: string; s: number; e: number } | null = null;
    const holds = () => l && l.s <= s && e <= l.e && (edge || s < e || (l.s < s && s < l.e));
    for (const g of segs) {
      const len = segLen(g);
      if (!len) continue;
      if (g.link && l && l.e === o && l.url === g.link) l.e += len;
      else if (holds()) return l;
      else l = g.link ? { url: g.link, s: o, e: o + len } : null;
      o += len;
    }
    return holds() ? l : null;
  }
  /** Mise en forme que prend un texte écrit à la place de [s, e) : celle du
   *  passage voisin, comme la base. À côté d'un lien, jamais la sienne. */
  function inkAt(p: Para, s: number, e = s): Seg {
    const near = textAt(p.segments, s, e), host = near[0];
    if (!host?.link) return fmtOf(host || p.mark);
    const held = linkAt(p.segments, s, e);
    if (held) return { ...fmtOf(host), link: held.url };
    const free = near.find((g) => !g.link);
    if (free) return fmtOf(free);
    const bare = fmtOf(host);
    delete bare.u;
    delete bare.color;
    return bare;
  }
  const liveText = (segs: Seg[]) => segs.filter((g) => g.kind === "text" && segLen(g));
  /** `q`, tiré de `p` par un geste, en garde la marque de paragraphe : dite
   *  seulement quand elle n'est pas celle de la fin du texte, comme la base. */
  function keepMark(p: Para, q: Para): Para {
    const mark = fmtOf(p.mark || liveText(p.segments).pop());
    const end = fmtOf(liveText(q.segments).pop());
    return { ...q, mark: FMT.some((k) => mark[k] !== end[k]) ? mark : undefined };
  }
  /** Coupe les segments à la position `at` du texte courant ; les segments
   *  vides (suppressions) en limite vont à droite, comme dans la base. */
  function cutSegs(segs: Seg[], at: number): [Seg[], Seg[]] {
    const L: Seg[] = [], R: Seg[] = [];
    let off = 0;
    for (const g of segs) {
      const len = segLen(g);
      if (!len) (off < at ? L : R).push(g);
      else if (off + len <= at) L.push(g);
      else if (off >= at) R.push(g);
      else {
        const chars = Array.from(g.text);
        L.push({ ...g, text: chars.slice(0, at - off).join("") });
        R.push({ ...g, text: chars.slice(at - off).join("") });
      }
      off += len;
    }
    return [L, R];
  }
  /** `p3` → `p4` (décalage d'un rang) ; autre forme inchangée. */
  const bumpId = (id: string, d: number) => id.replace(/p(\d+)$/, (_, n) => `p${Number(n) + d}`);
  /** `m` avec ces paragraphes, dont la suite (dès `from`) a avancé de `d`, et
   *  ses tableaux de `tables` : les rangs que citent suivis et commentaires
   *  avancent avec elle. */
  function withParas(m: Model, paragraphs: Para[], from: number, d: number, story: string, tables = 0, edge = 1): Model {
    for (let k = from; k < paragraphs.length; k++) if ((paragraphs[k].story || "") === story) paragraphs[k] = movedPara(paragraphs[k], d, tables);
    if (story) return { ...m, paragraphs };
    const move = <T extends { paragraph?: string }>(c: T): T => {
      const to = c.paragraph && movedRef(c.paragraph, { from: from - d, by: d });
      return to === c.paragraph ? c : { ...c, paragraph: to };
    };
    // `edge` : ce qui s'ajoute au bout d'une section est à elle (1), ou à la suivante (0).
    const sections = m.sections?.map((x) => (x.last >= from - d - edge ? { ...x, last: x.last + d } : x));
    return { ...m, paragraphs, changes: m.changes.map(move), comments: m.comments.map(move), body: m.body !== undefined ? m.body + d : m.body, ...(sections && { sections }) };
  }

  /** Frappe ou effacement : [s, e) remplacé par `w`. En suivi, le texte
   *  d'origine effacé reste barré ; sa propre frappe s'efface sans trace. */
  function applyText(m: Model, x: Pend): Model {
    const p = m.paragraphs[x.idx];
    if (!p) return m;
    const chs = m.changes === changesOf ? changesBy : new Map(m.changes.map((c) => [c.id, c] as const));
    const own = (g: Seg) => g.rev === "ins" && (g.change === undefined ? !!g.ghost : chs.get(g.change)?.author === author);
    const look = dressed(inkAt(p, x.s, x.e), x.props, p.look);
    // Le passage contre lequel il se pose, choisi comme par la base : son
    // propre ajout, puis le texte ordinaire ; jamais dans un lien qu'on quitte.
    const all = textAt(p.segments, x.s, x.e), near = all.filter((g) => look.link || !g.link);
    const host = x.s < x.e ? near[near.length - 1] : near.find(own) || near.find((g) => g.rev !== "ins") || near[0];
    const spot = host || all.filter((g) => g.link === all[0].link).pop();
    // Sans suivi, il s'écrit tel quel ; dans un ajout suivi, il en est.
    const made: Partial<Seg> = x.tracked ? { rev: "ins" } : host?.rev === "ins" ? { rev: "ins", change: host.change } : {};
    const out: Seg[] = [], typed: Seg = { ...look, ...made, text: x.w, ghost: true };
    let placed = !x.w;
    const put = () => { placed = true; out.push(typed); };
    let off = 0;
    for (const g of p.segments) {
      const len = segLen(g);
      if (!len) { out.push(g); continue; }
      const a = Math.max(0, Math.min(len, x.s - off));
      const b = Math.max(0, Math.min(len, x.e - off));
      const chars = len === g.text.length ? null : Array.from(g.text);
      const part = (i: number, j: number) => chars ? chars.slice(i, j).join("") : g.text.slice(i, j);
      if (a > 0) out.push(a === len ? g : { ...g, text: part(0, a) });
      if (b > a && x.tracked && !own(g)) out.push({ ...g, text: part(a, b), rev: "del", gdel: true, ghost: undefined });
      // La frappe se pose après le passage effacé (la base écrit la
      // suppression puis l'ajout).
      if (!placed && (spot ? g === spot : off <= x.e && x.e <= off + len)) put();
      if (b < len) out.push(b === 0 ? g : { ...g, text: part(b, len) });
      off += len;
    }
    // Rien où s'accrocher : devant ce qui est barré, comme la base.
    if (!placed) out.unshift(typed);
    const paragraphs = m.paragraphs.slice();
    paragraphs[x.idx] = keepMark(p, { ...p, segments: out, text: segsText(out) });
    return { ...m, paragraphs };
  }

  /** Entrée : la première moitié est un paragraphe neuf (paraId inconnu
   *  jusqu'à la réponse), la seconde garde l'identité et la marque. */
  function applySplit(m: Model, x: Pend): Model {
    const p = m.paragraphs[x.idx];
    if (!p) return m;
    const [L, R] = cutSegs(p.segments, x.s);
    const first = keepMark(p, { ...p, para_id: undefined, mark_change: undefined, pend_mark: x.tracked ? "ins" : undefined, segments: L, text: segsText(L) });
    // Le numéro suivant, en attendant que la base ait tout recompté.
    const num = p.num && { ...p.num, label: nextLabel(p.num.label, p.num.bullet), read: undefined, original: undefined };
    let second = keepMark(p, { ...p, id: bumpId(p.id, 1), num, segments: R, text: segsText(R) });
    // Entrée en fin de titre ou de légende : la suite prend le style suivant,
    // et l'allure d'un paragraphe qui l'a déjà.
    const next = x.s >= cp(p.text) ? m.styles.find((s) => s.id === (p.style || "Normal")) : undefined;
    if (next?.next) {
      const like = m.paragraphs.find((q) => (q.style || "Normal") === next.next && (q.story || "") === (p.story || "") && !q.cell && !q.num);
      second = { ...second, style: next.next, heading: m.styles.find((s) => s.id === next.next)?.heading, mark: undefined, num: undefined, ...(like ? { look: like.look, align: like.align } : {}) };
    }
    const paragraphs = m.paragraphs.slice(0, x.idx).concat([first, second], m.paragraphs.slice(x.idx + 1));
    return withParas(m, paragraphs, x.idx + 2, 1, p.story || "");
  }

  /** Jointure du paragraphe `idx` au précédent. En suivi, la marque
   *  précédente est barrée (les deux restent séparés) ; défaire sa propre
   *  Entrée, ou sans suivi, les fond pour de bon : le premier garde sa mise
   *  en forme ; vide, il prend celle du second. */
  function applyJoin(m: Model, x: Pend): Model {
    const q = m.paragraphs[x.idx];
    const p = m.paragraphs[x.idx - 1];
    if (!p || !q) return m;
    const ch = p.mark_change !== undefined ? m.changes.find((c) => c.id === p.mark_change) : undefined;
    const ownIns = p.pend_mark === "ins" || (!p.pend_mark && !!ch && ch.kind === "paragraph-ins" && ch.author === author);
    const isDel = p.pend_mark === "del" || (!p.pend_mark && !!ch && ch.kind === "paragraph-del");
    const paragraphs = m.paragraphs.slice();
    if (x.tracked && isDel) return m;
    if (x.tracked && !ownIns) {
      // En Lecture, une ligne vide ne se joint à l'autre qu'en disparaissant.
      const live = (o: Para) => o.segments.some((g) => !removedSeg(g) && !g.gdel);
      paragraphs[x.idx - 1] = { ...p, pend_mark: "del", ...(live(p) ? {} : { no_read: true }) };
      if (live(p) && !live(q)) paragraphs[x.idx] = { ...q, no_read: true };
      return { ...m, paragraphs };
    }
    const reads = (o: Para) => o.segments.some((g) => g.text);
    const like = reads(p) || !reads(q) ? p : q;
    const segments = p.segments.concat(q.segments);
    const merged = keepMark(like, { ...q, style: like.style, heading: like.heading, look: like.look, align: like.align, num: like.num, id: p.id, segments, text: segsText(segments) });
    paragraphs.splice(x.idx - 1, 2, merged);
    return withParas(m, paragraphs, x.idx, -1, q.story || "");
  }

  /** Gras, italique… sur les plages : à l'écran tout de suite. */
  function applyFmt(m: Model, x: Pend): Model {
    const paragraphs = m.paragraphs.slice();
    for (const r of x.ranges || []) {
      const p = paragraphs[r.idx];
      if (!p) continue;
      const [A, rest] = cutSegs(p.segments, r.s);
      const [B, C] = cutSegs(rest, r.e - r.s);
      const mid = B.map((g) => {
        return removedSeg(g) || g.kind !== "text" ? g : dressed(g, x.props, p.look);
      });
      const segments = A.concat(mid, C);
      paragraphs[r.idx] = keepMark(p, { ...p, segments, text: segsText(segments) });
    }
    return { ...m, paragraphs };
  }

  const applyPend = (m: Model, x: Pend): Model =>
    x.k === "text" ? applyText(m, x) : x.k === "split" ? applySplit(m, x) : x.k === "join" ? applyJoin(m, x) : applyFmt(m, x);
  function restage() {
    stages = [];
    let m = confirmed!;
    for (const x of pend) { m = applyPend(m, x); stages.push(m); }
  }
  const shown = (): Model => (stages.length ? stages[stages.length - 1] : confirmed || model!);

  /** Dessine un état local : seuls les paragraphes qui ont changé. */
  function paint(next: Model, typing?: number) {
    const prev = model!;
    // applyText conserve la forme, les identifiants et le style de tous
    // les paragraphes. Les tableaux, cadres et autres histoires suivent
    // toujours la passe générale, comme les réponses du serveur.
    const p = typing === undefined ? null : next.paragraphs[typing];
    const local = typing !== undefined && p && !p.cell && !p.frame && !p.story &&
      prev.changes === next.changes && prev.paragraphs.length === next.paragraphs.length &&
      prev.paragraphs.every((q, i) => i === typing || q === next.paragraphs[i]);
    holdFor(prev, next);
    changeById();
    const bars = formatsBy;
    model = next;
    if (turning) carry(prev.paragraphs, next.paragraphs);
    if (local && typing !== undefined) repaint(typing);
    else redraw(prev, bars);
    if (!linesFrame) restorePlace();
  }

  // ---- un objet montré avant d'être posé
  /** Un tableau neuf prend la largeur du texte où il se pose ; la base la dit pour la dernière section. */
  const newTable = (neu: NonNullable<Model["new_table"]>, idx: number) => ({ ...neu, width: neu.width + (model!.page ? colOf(pageFor(idx)) - colOf(model!.page) : 0) });
  /** Un document avec un objet de plus, et où cet objet commence. */
  type Made = { next: Model; at: Pos; table?: boolean };
  /** `m` avec un tableau vide là où la base le poserait (table_edit.rs) :
   *  devant le paragraphe, après lui, ou entre ses deux moitiés. `null` : dans
   *  une cellule ou une note, on n'en montre pas d'avance. */
  function withTable(m: Model, { idx, off }: Pos, { rows, cols }: TableSize): Made | null {
    const neu = m.new_table && newTable(m.new_table, idx), p = m.paragraphs[idx];
    if (!neu || !p || p.cell || p.story) return null;
    const len = cp(p.text), inside = off > 0 && off < len;
    if (inside) m = applySplit(m, { k: "split", idx: idx++, s: off, e: off, w: "", expect: p.text, tracked });
    const P = m.paragraphs, before = inside || (len ? !off : !P[idx - 1]?.cell), at = before ? idx : idx + 1;
    // Une ligne vide sépare deux tableaux, et finit le texte.
    const gap = before ? !!P[at - 1]?.cell : at >= (m.body ?? P.length) || !!P[at].cell;
    const first = at + Number(before && gap), end = first + rows * cols, t = P.reduce((n, q, k) => (k < at && q.cell ? Math.max(n, q.cell[0] + 1) : n), 0);
    const paragraphs = P.slice(0, at), empty = { text: "", segments: [] };
    for (let k = first; k < end; k++) paragraphs[k] = { ...empty, id: `p${k}`, cell: [t, Math.floor((k - first) / cols), (k - first) % cols], look: neu.cell };
    if (gap) { const k = before ? at : end; paragraphs[k] = { ...empty, id: `p${k}`, look: neu.line }; }
    const from = paragraphs.length, line = { size: 0.5 }, tables = (m.tables || []).slice();
    tables.splice(t, 0, {
      grid: Array(cols).fill(neu.width / cols), indent: neu.indent || undefined, looks: [{ top: line, right: line, bottom: line, left: line, pad: [0, 5.4, 0, 5.4] }],
      rows: Array.from({ length: rows }, () => ({ cells: Array.from({ length: cols }, () => ({})) })),
    });
    return { next: { ...withParas(m, paragraphs.concat(P.slice(at)), from, from - at, "", 1, before ? 0 : 1), tables }, at: { idx: first, off: 0 }, table: true };
  }
  /** `m` avec cette équation à la place d'un passage d'un seul paragraphe. */
  function withEquation(m: Model, { a, b }: Sel, { latex, display, tag }: { latex: string; display: boolean; tag?: string }): Made | null {
    const p = m.paragraphs[a.idx], OBJ = "\uFFFC";
    if (!p || a.idx !== b.idx) return null;
    const next = applyText(m, { k: "text", idx: a.idx, s: a.off, e: b.off, w: OBJ, expect: p.text, tracked }), q = next.paragraphs[a.idx];
    next.paragraphs[a.idx] = { ...q, segments: q.segments.map((g): Seg => (g.ghost && g.text === OBJ
      ? { text: OBJ, kind: "object", label: "équation", whole: true, latex, display: display || undefined, tag: tag || undefined, rev: g.rev, change: g.change, ghost: true } : g)) };
    return { next, at: a };
  }
  /** L'objet qu'on ajoute, dans la page avant que la base l'ait écrit :
   *  `model` le contient, `base` est le vrai document. Un tableau dont on
   *  choisit la taille n'y est que le temps du menu (`loose`) ; choisi, il
   *  reste jusqu'à ce que la base donne le vrai (`done`), qui prend sa place
   *  trait pour trait. Une équation y est dès qu'on l'écrit. */
  type Sketch = { base: Model; sel: Sel; make: (m: Model, sel: Sel) => Made | null; at: Pos; loose: boolean; done?: boolean };
  let sketch: Sketch | null = null;
  /** Le document tel que la base le connaît. */
  const real = (): Model => sketch?.base || trial?.base || model!;
  /** Montre un objet là où est le curseur, ou à la place de celui qu'on montrait. */
  function showSketch(make: Sketch["make"], loose: boolean, sel = sketch ? sketch.sel : readSel()) {
    const base = real(), made = sel && make(base, sel);
    if (!made) return;
    sketch = { base, sel, make, at: made.at, loose };
    document.body.classList.toggle("ghosting", loose);
    paint(made.next);
    if (made.table) paraNode(made.at.idx)?.closest("table")?.classList.add("d-ghost");
  }
  /** Le tableau en projet est choisi : le curseur est déjà dans sa première case. */
  function keepSketch() {
    if (!sketch) return;
    sketch.loose = false;
    document.body.classList.remove("ghosting");
    setCaret(sketch.at);
  }
  /** L'objet en projet n'en est plus un : le document qu'on va dessiner dit ce qu'il devient. */
  function endSketch() {
    if (!sketch) return;
    sketch = null;
    document.body.classList.remove("ghosting");
    paper.querySelector("table.d-ghost")?.classList.remove("d-ghost");
  }
  /** Renonce à l'objet en projet : la page et le curseur reviennent à ce qu'ils étaient. */
  function dropSketch() {
    if (!sketch) return;
    const { base, sel } = sketch;
    endSketch();
    paint(base);
    setCaret(sel.a, collapsed(sel) ? undefined : sel.b);
  }

  /** L'essai d'une retouche, le temps de la fenêtre qui la règle : la page
   *  montre ce qu'elle donnerait, que la base calcule sans rien écrire. `base`
   *  est le vrai document ; `op`, ce qu'on montre, `null` quand rien n'est
   *  réglé. Une demande à la fois (`busy`), et la dernière l'emporte. Envoyée
   *  pour de bon (`done`), la page la garde jusqu'à la réponse. */
  type Trial = { base: Model; op: Op | null; busy: boolean; again: boolean; done: boolean };
  let trial: Trial | null = null;
  /** Dessine l'essai, ou le vrai document ; la barre dit ce qu'on voit où était le curseur. */
  function paintTrial(next: Model) {
    if (model === next) return;
    paint(next);
    syncToolbar(popSel());
  }
  async function showTrial() {
    const t = trial;
    if (!t || t.done) return;
    if (t.busy) { t.again = true; return; }
    if (!t.op) { paintTrial(t.base); return; }
    // Une frappe est encore en route : sa réponse redemandera l'essai.
    if (pend.length || inflight) return;
    const { base } = t, mine = () => trial === t && !t.done && t.base === base;
    t.busy = true;
    t.again = false;
    try {
      const r = await api("/docx/op", { path: PATH, revision: base.revision, author, tracked, op: t.op, dry: true });
      if (r.model && mine()) paintTrial(normalize(r.model));
    } catch (e: any) {
      if (!mine()) return;
      if (e.status !== 409) { status(e.message || String(e), true); return; }
      // Word ou l'agent vient d'écrire : l'essai se refait sur la version à jour.
      const fresh: Model | null = await api(`/docx/model?path=${enc(PATH)}`).then(normalize, () => null);
      if (fresh && mine() && fresh.revision !== base.revision) applyModel(fresh, "keep", true);
    } finally {
      t.busy = false;
      if (t.again) void showTrial();
    }
  }
  /** Renonce à l'essai : la page redevient le vrai document. */
  function dropTrial() {
    const t = trial;
    if (!t || t.done) return;
    trial = null;
    paintTrial(t.base);
  }

  /** Référence de paragraphes pour la base, dans l'état `m` : leur paraId
   *  (stable quand une Entrée décale les rangs) s'il est unique, sinon leur
   *  rang dans leur histoire. Un seul passage, même pour tout le texte ; pour
   *  une frappe ou une Entrée, on ne compte que l'identifiant visé. */
  function refsFor(m: Model, idxs: number[]): string[] {
    const P = m.paragraphs, few = idxs.length < 5;
    const seen = new Map<string, number>(), first: number[] = [];
    if (!few) P.forEach((p, i) => {
      if (p.para_id) seen.set(p.para_id, (seen.get(p.para_id) || 0) + 1);
      first.push(i && (P[i - 1].story || "") === (p.story || "") ? first[i - 1] : i);
    });
    const sole = (pid: string) => {
      if (!few) return seen.get(pid) === 1;
      let n = 0;
      for (const p of P) if (p.para_id === pid && ++n > 1) return false;
      return n === 1;
    };
    const head = (i: number, st: string) => {
      if (!few) return first[i];
      while (i && (P[i - 1].story || "") === st) i--;
      return i;
    };
    return idxs.map((i) => {
      const st = P[i].story || "", pid = P[i].para_id;
      return pid && sole(pid) ? `${st ? `${st}.` : ""}id:${pid}` : refIn(st, head(i, st), i);
    });
  }
  const refFor = (m: Model, idx: number) => refsFor(m, [idx])[0];
  /** Retouche à envoyer pour le geste `x`, sur l'état `m` qui le précède ;
   *  `null` si le paragraphe visé n'est plus celui qu'on croit. */
  function opOf(x: Pend, m: Model): Op | null {
    const p = m.paragraphs[x.idx];
    if (!p || p.text !== x.expect) return null;
    if (x.k === "join") {
      const q = m.paragraphs[x.idx - 1];
      if (!q || q.text !== x.expectPrev || (q.story || "") !== (p.story || "")) return null;
      return { op: "join", paragraph: refFor(m, x.idx) };
    }
    if (x.k === "split") return { op: "split", paragraph: refFor(m, x.idx), at: x.s };
    if (x.k === "fmt") {
      const rs = x.ranges || [];
      if (rs.some((r) => !m.paragraphs[r.idx] || m.paragraphs[r.idx].text !== r.t)) return null;
      const to = refsFor(m, rs.map((r) => r.idx));
      const ops = rs.map((r, i) => ({ op: "format_range", paragraph: to[i], start: r.s, end: r.e, props: x.props }));
      return ops.length === 1 ? ops[0] : { op: "batch", ops };
    }
    const props = x.w && x.props ? { props: x.props } : {};
    return x.s === x.e
      ? { op: "insert", paragraph: refFor(m, x.idx), at: x.s, with: x.w, ...props }
      : { op: "replace_range", paragraph: refFor(m, x.idx), start: x.s, end: x.e, with: x.w, ...props };
  }

  function pushPend(x: Pend) {
    if (peek) { refuse(); return; }
    changedWord();
    if (!pend.length) { confirmed = model; stages = []; }
    pend.push(x);
    stages.push(applyPend(stages.length ? stages[stages.length - 1] : confirmed!, x));
    paint(shown(), x.k === "text" ? x.idx : undefined);
  }

  /** Remplace [a, b) du paragraphe `idx` (positions affichées) par `t`, à
   *  l'écran tout de suite ; se fond avec le geste précédent s'il touche le
   *  même passage et n'est pas encore parti. `props` : mise en forme choisie
   *  avant de taper. */
  function textEdit(idx: number, a: number, b: number, t: string, seal = false, props?: Props) {
    const n = pend.length;
    const last = pend[n - 1];
    // Un texte tapé avec sa mise en forme ne la donne qu'à ce qui le prolonge.
    const alike = !props && (!last?.props || !t || (a === b ? a > last.s : a >= last.s && a < last.s + cp(last.w)));
    if (!seal && alike && last && last.k === "text" && !last.sent && !last.seal && last.idx === idx && last.tracked === tracked && a <= last.s + cp(last.w) && b >= last.s) {
      changedWord();
      const w = Array.from(last.w);
      const left = w.slice(0, Math.max(0, Math.min(w.length, a - last.s))).join("");
      const right = w.slice(Math.max(0, Math.min(w.length, b - last.s))).join("");
      last.e += Math.max(0, b - (last.s + w.length));
      last.s = Math.min(last.s, a);
      last.w = left + t + right;
      if (last.s === last.e && !last.w) {
        // Sa frappe effacée avant de partir : rien à envoyer. La mise en
        // forme choisie pour elle attend la suite.
        pend.pop();
        stages.pop();
        if (last.props) wish = { at: { idx, off: last.s }, props: last.props };
      } else {
        stages[n - 1] = applyPend(n > 1 ? stages[n - 2] : confirmed!, last);
      }
      const next = shown();
      if (!pend.length) confirmed = null;
      paint(next, idx);
    } else {
      if (a === b && !t) return;
      pushPend({ k: "text", idx, s: a, e: b, w: t, expect: model!.paragraphs[idx].text, tracked, seal, props });
    }
    clearTimeout(idleTimer);
    idleTimer = window.setTimeout(ship, IDLE_MS);
  }

  /** Envoie, dans l'ordre, tout geste pas encore parti ; rend la promesse
   *  de leur confirmation. */
  function ship(): Promise<unknown> {
    clearTimeout(idleTimer);
    for (const x of pend) {
      if (x.sent) continue;
      x.sent = true;
      enqueue(() => sendPend(x));
    }
    return chain;
  }

  /** Retouche de l'autre dans un paragraphe : `ol` caractères du texte
   *  d'avant à partir de `oa` remplacés par `nl` caractères. */
  type Hunk = { oa: number; ol: number; nl: number };
  /** Retouches qui mènent de `A` à `B` (plus longue sous-suite commune,
   *  au caractère), dans l'ordre ; null si le milieu à comparer est trop
   *  grand pour le faire à la frappe. */
  function diffHunks(A: string[], B: string[]): Hunk[] | null {
    let p = 0;
    while (p < A.length && p < B.length && A[p] === B[p]) p++;
    let z = 0;
    while (z < A.length - p && z < B.length - p && A[A.length - 1 - z] === B[B.length - 1 - z]) z++;
    const n = A.length - p - z, m = B.length - p - z;
    if (!n || !m) return [{ oa: p, ol: n, nl: m }];
    if (n * m > 4_000_000) return null;
    // L[i][j] : sous-suite commune la plus longue de A[p+i..] et B[p+j..].
    const W = m + 1;
    const L = new Uint32Array((n + 1) * W);
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
      L[i * W + j] = A[p + i] === B[p + j] ? L[(i + 1) * W + j + 1] + 1 : Math.max(L[(i + 1) * W + j], L[i * W + j + 1]);
    }
    const out: Hunk[] = [];
    let cur: Hunk | null = null;
    let i = 0, j = 0;
    const open = () => (cur ||= { oa: p + i, ol: 0, nl: 0 });
    while (i < n || j < m) {
      if (i < n && j < m && A[p + i] === B[p + j]) { if (cur) { out.push(cur); cur = null; } i++; j++; }
      else if (j < m && (i >= n || L[i * W + j + 1] >= L[(i + 1) * W + j])) { open().nl++; j++; }
      else { open().ol++; i++; }
    }
    if (cur) out.push(cur);
    return out;
  }
  /** Plage [s, e) du texte d'avant vue dans le texte d'après ; null si une
   *  retouche de l'autre tombe dedans. Une frappe posée juste contre elle
   *  passe : après elle si elle la précède ou commence au même endroit. */
  function moveRange(h: Hunk[], s: number, e: number): [number, number] | null {
    let shift = 0;
    for (const k of h) {
      const ke = k.oa + k.ol;
      if (k.ol ? k.oa < e && ke > s : k.oa > s && k.oa < e) return null;
      if (ke <= s) shift += k.nl - k.ol;
    }
    return [s + shift, e + shift];
  }

  /** Après un changement venu d'ailleurs (Word, l'agent) : retrouve dans
   *  `fresh` le paragraphe du premier geste en attente (paraId, même rang
   *  et même texte, ou texte unique) et décale toute la file d'autant. Si
   *  l'autre a retouché le texte d'un paragraphe où l'on tape, la frappe est
   *  replacée autour de sa retouche tant qu'elles ne se chevauchent pas
   *  (frappes perdues quand l'agent écrivait dans le même paragraphe,
   *  2026-11-14). Les gestes suivants sont revérifiés à leur envoi. */
  function rebaseOnto(old: Model, fresh: Model): boolean {
    const x = pend[0];
    if (!x) return true;
    const p = old.paragraphs[x.idx];
    if (!p) return false;
    let j = p.para_id ? fresh.paragraphs.findIndex((q) => q.para_id === p.para_id) : -1;
    if (j < 0 && fresh.paragraphs[x.idx] && fresh.paragraphs[x.idx].text === p.text) j = x.idx;
    if (j < 0) {
      const same = fresh.paragraphs.map((q, k) => (q.text === p.text && (q.story || "") === (p.story || "") ? k : -1)).filter((k) => k >= 0);
      if (same.length === 1) j = same[0];
    }
    if (j < 0) return false;
    const d = j - x.idx;
    if (pend.some((y) => y.k === "split" || y.k === "join")) {
      if (fresh.paragraphs[j].text !== p.text) return false;
    } else if (!retarget(old, fresh, d)) return false;
    if (d) for (const y of pend) { y.idx += d; for (const r of y.ranges || []) r.idx += d; }
    return true;
  }

  /** Replace la file (frappe et mise en forme seulement) sur les
   *  paragraphes que l'autre a retouchés (rangs de `old`, décalés de `d`
   *  dans `fresh`), retrouvés par leur paraId : la retouche de l'autre est
   *  la plage qui diffère entre les deux textes ; un geste avant elle garde
   *  ses positions, un geste après se décale de sa longueur, un geste qui
   *  la touche est refusé (rendu à l'utilisateur par `fail`). */
  function retarget(old: Model, fresh: Model, d: number): boolean {
    const hunks = new Map<number, Hunk[] | null>();
    const hunksOf = (i: number): Hunk[] | null | false => {
      if (hunks.has(i)) return hunks.get(i)!;
      const o = old.paragraphs[i], f = fresh.paragraphs[i + d];
      if (!o || !f) return false;
      if (o.text === f.text) { hunks.set(i, null); return null; }
      if (!o.para_id || o.para_id !== f.para_id || (o.story || "") !== (f.story || "")) return false;
      const h = diffHunks(Array.from(o.text), Array.from(f.text));
      if (!h) return false;
      hunks.set(i, h);
      return h;
    };
    const splice = (t: string, s: number, e: number, w: string) => { const c = Array.from(t); return c.slice(0, s).join("") + w + c.slice(e).join(""); };
    // Texte courant de chaque paragraphe, côté `fresh`, au fil de la file.
    const now = new Map<number, string>();
    const textOf = (i: number) => now.has(i) ? now.get(i)! : fresh.paragraphs[i + d].text;
    const out: { y: Pend; s: number; e: number; expect: string; ranges?: { idx: number; s: number; e: number; t: string }[] }[] = [];
    for (const y of pend) {
      if (y.k === "text") {
        const h = hunksOf(y.idx);
        if (h === false) return false;
        const at = h ? moveRange(h, y.s, y.e) : [y.s, y.e] as [number, number];
        if (!at) return false;
        const expect = textOf(y.idx);
        out.push({ y, s: at[0], e: at[1], expect });
        now.set(y.idx, splice(expect, at[0], at[1], y.w));
        // Les retouches de l'autre qui suivent se décalent avec la frappe.
        if (h) for (const k of h) if (k.oa + k.ol > y.s) k.oa += cp(y.w) - (y.e - y.s);
      } else {
        const ranges: { idx: number; s: number; e: number; t: string }[] = [];
        for (const r of y.ranges || []) {
          const h = hunksOf(r.idx);
          if (h === false) return false;
          const at = h ? moveRange(h, r.s, r.e) : [r.s, r.e] as [number, number];
          if (!at) return false;
          ranges.push({ idx: r.idx, s: at[0], e: at[1], t: textOf(r.idx) });
        }
        out.push({ y, s: y.s, e: y.e, expect: textOf(y.idx), ranges });
      }
    }
    for (const o of out) { o.y.s = o.s; o.y.e = o.e; o.y.expect = o.expect; if (o.ranges) o.y.ranges = o.ranges; }
    return true;
  }

  /** Un geste confirmé a ajouté ou retiré des lignes dans une table, plus haut
   *  que ceux qui attendent : ils visent toujours les mêmes paragraphes. */
  function shiftPend(moved: readonly import("./docx_toc").DocxTocShift[]) {
    for (const { from, by } of moved) {
      let at = from;
      for (const y of pend) {
        const to = (k: number) => (k >= at ? k + by : k);
        const above = y.idx < at;
        y.idx = to(y.idx);
        for (const r of y.ranges || []) r.idx = to(r.idx);
        // Une Entrée ou une jointure au-dessus de ces lignes en change le rang pour la suite.
        if (above && y.k === "split") at++;
        if (above && y.k === "join") at--;
      }
    }
  }
  /** Écrit les pages d'une table. Ce n'est pas un geste : ce qu'on fait
   *  pendant ce temps passe devant, et un refus ne se dit pas. */
  function turnPages(op: Op): Promise<void> {
    return enqueue(async () => {
      if (peek) return;
      saving(1);
      try {
        const base = pend.length ? confirmed! : real();
        const r = await api("/docx/op", { path: PATH, revision: base.revision, author, tracked, op });
        const fresh = r.result?.late ? null : serverModelOf(r, base);
        if (!fresh) return;
        if (pend.length) { confirmed = fresh; restage(); applyModel(shown(), "keep"); } else applyModel(fresh, "keep");
      } catch (e: any) {
        // Le document a changé pendant ce temps : ses pages se reliront au prochain geste.
        if (e.status !== 409) status(e.message || String(e), true);
      } finally {
        saving(-1);
      }
    });
  }

  async function sendPend(x: Pend) {
    if (!pend.includes(x) || x.gone) return;
    saving(1);
    try {
      const post = (op: Op) => { x.flying = true; return api("/docx/op", { path: PATH, revision: confirmed!.revision, author, tracked: x.tracked, op }); };
      let op = pend[0] === x ? opOf(x, confirmed!) : null;
      if (!op) throw Object.assign(new Error("Le document a changé pendant ce geste."), { status: 409 });
      let r: any;
      for (let attempt = 0; ; attempt++) {
        try {
          r = await post(op);
          break;
        } catch (e: any) {
          // Word ou l'agent a écrit entre-temps : relire, replacer les gestes
          // en attente dans la nouvelle version, et renvoyer celui-ci (l'agent
          // peut écrire plusieurs fois de suite : trois essais).
          if (e.status !== 409 || attempt >= 2) throw e;
          x.flying = false;
          const fresh: Model = normalize(await api(`/docx/model?path=${enc(PATH)}`));
          if (!rebaseOnto(confirmed!, fresh)) throw e;
          confirmed = fresh;
          restage();
          applyModel(shown(), "keep", true);
          op = opOf(x, confirmed);
          if (!op) throw e;
        }
      }
      const fresh = serverModelOf(r, confirmed!) || normalize(await api(`/docx/model?path=${enc(PATH)}`));
      pend.shift();
      if (r.result?.moved) shiftPend(r.result.moved);
      if (pend.length) { confirmed = fresh; restage(); applyModel(shown(), "keep"); }
      else { confirmed = null; stages = []; applyModel(fresh, "keep"); }
      Toc.due();
    } catch (e: any) {
      await fail(e);
    } finally {
      x.flying = false;
      saving(-1);
    }
  }

  /** Geste refusé (Word ouvert, passage intouchable, document changé) :
   *  l'écran revient à l'état du serveur, et la frappe qui n'a pas pu être
   *  posée est rendue à l'utilisateur, jamais perdue en silence. */
  async function fail(e: any) {
    failures++;
    const lost = pend.filter((y) => y.k === "text" && y.w && !y.gone).map((y) => y.w);
    const truth = confirmed;
    pend = [];
    stages = [];
    confirmed = null;
    clearTimeout(idleTimer);
    const why = e.status === 409 ? "Le document a changé pendant la frappe." : sentence(e.message || String(e));
    if (truth) applyModel(truth, "keep");
    if (lost.length) rescue(lost, why);
    else status(e.message || String(e), true);
    try {
      const fresh: Model = normalize(await api(`/docx/model?path=${enc(PATH)}`));
      if (!pend.length) applyModel(fresh, "keep");
      else if (truth && rebaseOnto(truth, fresh)) { confirmed = fresh; restage(); applyModel(shown(), "keep"); }
    } catch { /* le message reste */ }
  }

  // ------------------------------------------------------------- frappe
  /** Mise en forme choisie sans sélection (⌘B au bout d'un mot), pour ce
   *  qu'on va taper ici : elle tombe dès que le curseur va ailleurs. */
  let wish: { at: Pos; props: Props } | null = null;
  const wishAt = (at: Pos) => (wish && wish.at.idx === at.idx && wish.at.off === at.off ? wish.props : undefined);
  /** Mise en forme que prend le texte tapé à la position `at`. */
  const typedFmt = (at: Pos): Seg => {
    const p = model!.paragraphs[at.idx];
    return dressed(inkAt(p, at.off), wishAt(at), p.look);
  };
  /** Ce qu'on tape en `at` ressemblera à `want`. */
  function writeLike(at: Pos, want: Seg) {
    wish = null;
    const look = model!.paragraphs[at.idx].look;
    const base = faceOf(typedFmt(at), look), to = faceOf(want, look);
    const props: Props = {};
    for (const k of FMT) {
      const v = to[k];
      if (v === base[k]) continue;
      // « Sans police » ou « sans taille » ne s'écrit pas : le style décide.
      if (v || (k !== "font" && k !== "size")) props[k] = v;
    }
    if (Object.keys(props).length) wish = { at, props };
  }

  /** La sélection, là où ce qu'on tape ou colle s'écrit. */
  function writeSel(): Sel | null {
    const sel = readSel(), at = sel && TableUi.first(sel);
    return at && !tocOwns(at) ? at : null;
  }
  /** Le passage tient dans une table que le document écrit lui-même (matières,
   *  figures, tableaux) et en touche une ligne : on le dit, et rien ne s'y écrit. */
  function tocOwns({ a, b }: Sel): boolean {
    const m = model, k = m ? AtelierDocxToc.holding(m, a.idx, b.idx) : -1;
    if (k < 0) return false;
    const [first, last] = AtelierDocxToc.spanOf(m!, k)!, whole = a.idx === first && !a.off && b.idx === last && b.off === cp(virtualText(last));
    if (whole || !m!.paragraphs.slice(a.idx, b.idx + 1).some((p) => AtelierDocxToc.lineOf(p))) return false;
    const { of } = m!.tocs![k];
    status(of === "contents" ? `Cette table suit les titres : ${FOLLOW} sur une ligne pour aller au sien` : `Cette liste suit les légendes : ${FOLLOW} sur une ligne pour aller à la sienne`);
    return true;
  }
  /** Le paragraphe `idx` ne fait que finir une page couchée, haut d'un point (`sections.rs`). Dès
   *  qu'on y écrit, la base en fait un paragraphe comme les autres : l'écran l'attend. */
  const thin = (idx: number) => { const p = model!.paragraphs[idx]; return !p.text && !p.story && (p.mark?.size ?? 12) <= 1 && sects().length > 1 && sects()[sectAt(idx)].last === idx; };
  function fillThin(idx: number, text: string) {
    structural(async () => {
      const op = text === "\n" ? { op: "split", paragraph: ref(idx), at: 0 } : { op: "insert", paragraph: ref(idx), at: 0, with: text };
      const pos = text === "\n" ? { idx: idx + 1, off: 0 } : { idx, off: cp(text) };
      if (await sendOp(op, samePlace({ a: pos, b: pos }))) followCaret();
    });
  }
  function typeText(text: string) {
    if (opened()) { document.execCommand("insertText", false, text); return; }
    if (waits(() => typeText(text))) return;
    const sel = writeSel();
    if (!sel || !model) return;
    if (!collapsed(sel)) {
      if (sel.a.idx === sel.b.idx) {
        // Frappe par-dessus une sélection du paragraphe : un seul geste.
        const [s, e] = expandWhole(sel.a.idx, sel.a.off, sel.b.off);
        textEdit(sel.a.idx, s, e, text, s !== sel.a.off || e !== sel.b.off);
        setCaret({ idx: sel.a.idx, off: s + cp(text) });
        followCaret();
        return;
      }
      // Un passage à la ligne (⇧Entrée) reste dans le paragraphe.
      structural(() => replaceSel(sel, text.replace(/\n/g, "\v")));
      return;
    }
    if (thin(sel.a.idx)) { fillThin(sel.a.idx, text); return; }
    const props = wishAt(sel.a);
    wish = null;
    textEdit(sel.a.idx, sel.a.off, sel.a.off, text, false, props);
    setCaret({ idx: sel.a.idx, off: sel.a.off + cp(text) });
    followCaret();
  }

  /** Fermeture du panneau : la file ne tournera plus. Tout geste qui n'est
   *  pas déjà parti s'envoie d'un seul lot, en `keepalive` pour survivre au
   *  déchargement de la page. */
  function flushOnExit() {
    clearTimeout(idleTimer);
    if (!model) return;
    // Un lot dépend de la position et de la révision du précédent.
    // Une sortie gérée par l’hôte attend déjà la file. En dernier recours,
    // la laisser se vider dans l’ordre tant que la page est encore là.
    if (inflight || structBusy || composing || backlog.length) {
      void ship().then(flushSession);
      return;
    }
    const ops: Op[] = [];
    pend.forEach((x, k) => {
      if (x.flying || x.gone) return;
      x.gone = true;
      const op = opOf(x, k ? stages[k - 1] : confirmed!);
      if (op) ops.push(op);
    });
    // L'équation qu'on écrivait part avec, si Word sait l'écrire.
    const eq = Equation.now(), at = eq && eq.latex && !eq.same && !eq.bad ? (eqAt ? eqSpot() : sketch?.sel) : null;
    if (at) ops.push(eqOp(real(), at, eq!, eqAt));
    if (pushed) ops.push({ op: "wrap_image", paragraph: ref(pushed.at()), index: pushed.index, x: pushed.x, y: pushed.y });
    if (!ops.length) return;
    const op = ops.length === 1 ? ops[0] : { op: "batch", ops };
    const body = JSON.stringify({ path: PATH, revision: (pend.length ? confirmed! : real()).revision, author, tracked, op });
    try {
      void fetch("/docx/op", { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: new TextEncoder().encode(body).byteLength < 60000 }).catch(() => undefined);
    } catch { /* page déjà déchargée */ }
  }

  // ---- la file des gestes
  // La page ne sait pas montrer d'avance ce que font certains gestes (collage,
  // plusieurs paragraphes, revue…). Jusqu'à la réponse, ce qu'on fait se met en
  // file, puis se rejoue dans l'ordre. L'écran montre toujours où l'on est, soi :
  // la réponse et ce qui se rejoue n'y ramènent pas le curseur si l'on est allé
  // ailleurs, et chaque geste part d'où on l'a fait (des lettres tapées après un
  // clic allaient à la place d'avant, 2026-12-23).
  /** Où l'on était au dernier regard, dans la page ou dans un champ ; `moved` : on y est allé depuis le dernier geste. */
  const user = { sel: null as Sel | null, field: null as HTMLElement | null, moved: false };
  /** Où le dernier geste fini laisse le curseur. */
  let landing: Sel | null = null;
  /** Des gestes se rejouent ; ceux qu'ils font en route passent avant la suite. */
  let turning = false, nested = 0;
  /** On est ailleurs : la sélection des gestes rejoués, qui n'est pas celle de l'écran. */
  let ghost: { sel: Sel | null } | null = null;
  /** Le champ qui a le clavier, s'il n'est pas à la page. */
  const fieldNow = () => {
    const el = document.activeElement;
    return el instanceof HTMLElement && el.matches("input, textarea, select") ? el : null;
  };
  /** Le champ qu'un geste vient d'ouvrir en se rejouant (⌘K pressé pendant l'attente) : la suite s'y tape. */
  const opened = () => { const on = turning ? fieldNow() : null; return on !== user.field ? on : null; };
  const sameSel = (p: Sel | null, q: Sel | null) => (p && q ? spanKey(p) === spanKey(q) : p === q);
  /** Relève où l'on est, sans en déduire qu'on y est allé : c'est la page qui a bougé. */
  function glance() { user.sel = readSel(); user.field = fieldNow(); }
  /** On est là où le geste laisse le curseur. */
  function stay() { glance(); user.moved = false; landing = user.sel; }
  /** Est-on allé ailleurs depuis le dernier geste ? */
  function observe(): boolean {
    const { sel, field } = user;
    glance();
    return user.moved ||= user.field !== field || (!field && !sameSel(user.sel, sel));
  }
  /** D'où part le geste qu'on fait maintenant. */
  function whence(): Sel | null {
    const at = observe() ? user.sel : null;
    if (!user.field) user.moved = false;
    return at;
  }
  /** Ces places suivent leur texte quand le document change. */
  function carry(was: Para[], now: Para[]) {
    const to = (s: Sel | null) => s && selFrom(was, now, s);
    user.sel = to(user.sel);
    landing = to(landing);
    for (const t of backlog) t.at = to(t.at);
  }
  /** Remet le clavier et la sélection où l'on est, si un geste les en a ôtés. */
  function giveBack() {
    const { sel, field } = user, on = fieldNow();
    if (field) { if (on !== field) field.focus({ preventScroll: true }); return; }
    if (!sel) return;
    if (on) paper.focus({ preventScroll: true });
    const had = holder();
    if (!sameSel(readSel(), sel)) setCaret(sel.a, collapsed(sel) ? undefined : sel.b);
    yieldTo(had);
    user.sel = readSel();
  }
  /** Un geste attend-il sa réponse ? `run` se fera alors à son tour. Tout ce
   *  qui part de la sélection le demande d'abord : la réponse la change. Une
   *  équation qu'on écrivait se termine avant ; si elle ne peut pas, elle garde
   *  la page, et le geste n'a pas lieu. */
  function waits(run: () => void): boolean {
    pushEnd();
    if (!Equation.finish("away")) return true;
    if (!structBusy && !composing) return false;
    if (turning) backlog.splice(nested++, 0, { run, at: null });
    else backlog.push({ run, at: whence() });
    return true;
  }
  /** La réponse d'un geste : `caret`, où il laisse le curseur. Si l'on est
   *  allé ailleurs, seule sa suite partira de là. */
  function land(next: Model, caret?: (m: Model) => Sel | null) {
    const away = structBusy && (observe() || backlog.some((t) => t.at));
    // Lu même alors : il peut fermer la fenêtre d'où le geste est parti.
    const sel = caret ? caret(next) : "keep";
    if (!away) { applyModel(next, sel); if (caret && sel) followCaret(); return; }
    giveBack();
    applyModel(next, "keep", true);
    if (sel && sel !== "keep") landing = sel;
  }
  /** Un geste que la page ne sait pas montrer d'avance : ceux qui sont partis
   *  arrivent d'abord, et les suivants attendent son résultat. */
  function structural(fn: () => Promise<void>) {
    if (peek) { refuse(); return; }
    if (waits(() => structural(fn))) return;
    changedWord();
    structBusy = true;
    if (turning) landing = readSel(); else stay();
    (async () => {
      try {
        await ship();
        await fn();
        await chain;
      } finally {
        structBusy = false;
        resume();
      }
    })();
  }
  /** Ce qu'on a fait pendant l'attente, un geste après l'autre, chacun comme
   *  s'il venait d'être fait ; le premier qui attend à son tour retient la suite. */
  function resume() {
    if (structBusy || composing || turning || !backlog.length) return;
    ghost = observe() || backlog.some((t) => t.at) ? { sel: landing } : null;
    turning = true;
    while (!structBusy && !composing && backlog.length) {
      const t = backlog.shift()!;
      nested = 0;
      if (ghost && t.at) {
        ghost.sel = t.at;
        // Fait dans la page, et non dans la fenêtre qu'un geste d'avant vient d'ouvrir.
        if (opened()) paper.focus({ preventScroll: true });
      }
      try { t.run(); } catch (e) { reportError(e); }
    }
    turning = false;
    const last = ghost;
    ghost = null;
    if (user.moved || backlog.some((t) => t.at)) giveBack();
    else {
      if (last?.sel && !fieldNow()) {
        const had = openMenu ? holder() : null;
        paper.focus({ preventScroll: true });
        setCaret(last.sel.a, collapsed(last.sel) ? undefined : last.sel.b);
        yieldTo(had);
      }
      stay();
      if (last) followCaret();
    }
    if (last) syncToolbar();
  }

  /** Envoie ce que dit une petite fenêtre. La page a le clavier aussitôt, en
   *  `at` : la suite s'y écrit, au lieu de se perdre dans un champ qui va
   *  disparaître. Refusé, `back` le rend au champ, sauf si l'on a déjà continué. */
  function submitFrom(at: Sel | null, send: () => Promise<boolean>, back: () => void) {
    paper.focus({ preventScroll: true });
    if (at) setCaret(at.a, collapsed(at) ? undefined : at.b);
    structural(async () => { if (!(await send()) && !observe() && !backlog.length) back(); });
  }

  /** La sélection, élargie aux objets « d'un bloc » qu'elle entame. */
  function wholeSel({ a, b }: Sel): Sel {
    const one = a.idx === b.idx;
    return {
      a: { idx: a.idx, off: expandWhole(a.idx, a.off, one ? b.off : cp(virtualText(a.idx)))[0] },
      b: { idx: b.idx, off: expandWhole(b.idx, one ? a.off : 0, b.off)[1] },
    };
  }
  /** Met `text` (une fin de ligne : un paragraphe de plus), ou le collage
   *  `paragraphs`, à la place de la sélection. D'un seul geste : la base sait,
   *  comme Word, ce que deviennent les paragraphes et les tableaux traversés. */
  async function replaceSel(sel: Sel, text: string, paragraphs?: RunIn[][]) {
    const { a, b } = wholeSel(sel);
    const ok = await sendOp({ op: "delete_range", paragraph: ref(a.idx), start: a.off, to: ref(b.idx), end: b.off, with: text.replace(/\r\n?/g, "\n"), ...(paragraphs ? { paragraphs } : {}) }, landed);
    if (!ok) rescue([text || plainRuns(paragraphs || [])], "Le remplacement n’a pas été enregistré.", false);
  }
  /** Efface la sélection ; dans un seul paragraphe, à l'écran tout de suite. */
  function eraseSel(sel: Sel) {
    if (tocOwns(sel)) return;
    if (sel.a.idx !== sel.b.idx) { structural(() => replaceSel(sel, "")); return; }
    const { idx, off } = sel.a;
    const [s, e] = expandWhole(idx, off, sel.b.off);
    textEdit(idx, s, e, "", s !== off || e !== sel.b.off);
    setCaret({ idx, off: s });
    followCaret();
  }
  /** Des paragraphes pris avec leur marque (trois clics), quand on écrit à leur
   *  place : la dernière reste, et le suivant demeure à part (`erase.rs`). */
  function spared(sel: Sel): Sel {
    const { a, b } = sel, P = model!.paragraphs, k = b.idx - 1;
    if (a.off || b.off || k < a.idx || !together(P[a.idx], P[b.idx]) || !together(P[a.idx], P[k])) return sel;
    return { a, b: { idx: k, off: cp(virtualText(k)) } };
  }
  function cutSel() {
    if (waits(cutSel)) return;
    const sel = readSel();
    if (sel && !TableUi.erase(sel, "cut") && !collapsed(sel)) eraseSel(sel);
  }

  function wordBounds(text: string, off: number): [number, number] {
    const chars = Array.from(text);
    let s = off, e = off;
    const w = (c: string) => /[\p{L}\p{N}'’-]/u.test(c);
    while (s > 0 && w(chars[s - 1])) s--;
    while (e < chars.length && w(chars[e])) e++;
    return [s, e];
  }

  /** Un bout posé au milieu d'un mot va jusqu'à son bord, comme dans le chat :
   *  un passage pris au vol garde « rapporte », pas « pporte ». */
  function wholeWords(sel: Sel): Sel {
    if (TableUi.paras(sel)) return sel;
    const edge = ({ idx, off }: Pos, last: boolean): Pos => {
      const [s, e] = wordBounds(virtualText(idx), off);
      return s < off && off < e ? { idx, off: last ? e : s } : { idx, off };
    };
    return { a: edge(sel.a, false), b: edge(sel.b, true) };
  }

  /** Deux paragraphes voisins du même texte, ou de la même cellule : ils se joignent. */
  const together = (p?: Para, q?: Para) => !!p && !!q && (p.story || "") === (q.story || "") && String(p.cell) === String(q.cell);
  /** Jointure du paragraphe `idx` au précédent, montrée d'avance. */
  function joinAt(idx: number, caret: Pos) {
    const P = model!.paragraphs;
    pushPend({ k: "join", idx, s: 0, e: 0, w: "", expect: P[idx].text, expectPrev: P[idx - 1].text, tracked });
    setCaret(caret);
    followCaret();
    ship();
  }
  /** Retour arrière au début d'un paragraphe, Suppr à sa fin : il rejoint son
   *  voisin à l'écran, sans s'arrêter à ce que la vue cache entre les deux. */
  function joinNext(idx: number, step: -1 | 1) {
    const P = model!.paragraphs, near = beside(idx, step);
    if (near < 0) return;
    if (P[idx].toc !== P[near].toc || AtelierDocxToc.lineOf(P[idx]) || AtelierDocxToc.lineOf(P[near])) { tocEdge(idx, near, step); return; }
    if (!together(P[idx], P[near])) { tableEdge(idx, near, step); return; }
    const first = Math.min(idx, near), end = { idx: first, off: cp(virtualText(first)) };
    if (Math.abs(near - idx) === 1) joinAt(first + 1, end);
    else structural(() => replaceSel({ a: end, b: { idx: Math.max(idx, near), off: 0 } }, ""));
  }
  /** Au bord d'une table des matières, rien ne se joint : sa première et sa
   *  dernière ligne sont à elle. Une ligne vide qui la touche s'en va. */
  function tocEdge(idx: number, near: number, step: -1 | 1) {
    const P = model!.paragraphs, next = beside(idx, 1);
    if (P[idx].toc !== undefined || virtualText(idx) || next < 0 || !together(P[idx], P[next])) { tocOwns({ a: { idx, off: 0 }, b: { idx, off: 0 } }); return; }
    structural(async () => {
      await sendOp({ op: "delete_range", paragraph: ref(idx), start: 0, to: ref(next), end: 0, with: "" }, (m, r) => {
        const at = landed(m, r)?.a.idx ?? -1, k = step < 0 ? near : at;
        if (at < 0) return null;
        const pos = { idx: k, off: step < 0 ? cp(m.paragraphs[k].text) : 0 };
        return { a: pos, b: pos };
      });
    });
  }
  /** Retour arrière juste après un tableau, Suppr juste avant : comme dans
   *  Word, le curseur entre dans la cellule voisine (celle de `near`), et la
   *  ligne vide qu'il quitte s'en va, sauf si elle sépare deux tableaux ou
   *  finit le texte. Devant un tableau, Suppr ne quitte qu'une ligne vide.
   *  Au bord d'une cellule, il ne se passe rien. */
  function tableEdge(idx: number, near: number, step: -1 | 1) {
    const P = model!.paragraphs, p = P[idx], empty = !virtualText(idx);
    if (p.cell || (step > 0 && !empty)) return;
    const into = (k: number, m: Model): Sel => {
      const pos = { idx: k, off: step < 0 ? cp(m.paragraphs[k].text) : 0 };
      return { a: pos, b: pos };
    };
    const [before, after] = [beside(idx, -1), beside(idx, 1)].map((k) => P[k]);
    if (!empty || (before?.cell && after?.cell) || !after) {
      setCaret(into(near, model!).a);
      followCaret();
      return;
    }
    structural(async () => {
      await sendOp({ op: "delete_range", paragraph: ref(idx), start: 0, to: ref(idx + 1), end: 0, with: "" }, (m, r) => {
        const at = landed(m, r)?.a.idx ?? -1;
        if (at < 0) return null;
        // En suivi, la ligne barrée est encore là : le curseur la passe.
        const k = step > 0 && m.paragraphs[at].cell && !veiled(at, m) ? at : beside(at, step, m);
        return k < 0 ? null : into(k, m);
      });
    });
  }

  function deleteKey(kind: string) {
    if (opened()) { document.execCommand(kind.endsWith("Forward") ? "forwardDelete" : "delete"); return; }
    if (waits(() => deleteKey(kind))) return;
    const sel = readSel();
    if (!sel || !model) return;
    if (TableUi.erase(sel, kind.endsWith("Backward") ? "back" : "clear")) return;
    if (!collapsed(sel)) {
      const over = kind === "deleteByComposition" ? spared(sel) : sel;
      if (collapsed(over)) setCaret(over.a);
      else eraseSel(over);
      return;
    }
    if (AtelierDocxToc.lineOf(model.paragraphs[sel.a.idx]) && tocOwns(sel)) return;
    const { idx } = sel.a;
    const text = Array.from(virtualText(idx));
    const len = text.length;
    const back = kind.endsWith("Backward");
    // L'ancre d'une image hors du fil du texte ne se voit pas : la touche
    // passe à côté, vers la lettre d'avant ou d'après.
    let off = sel.a.off;
    while (back ? off > 0 && floatAt(idx, off - 1) : off < len && floatAt(idx, off)) off += back ? -1 : 1;
    if (back && off === 0) {
      // Comme Word : le numéro s'en va et le texte reste en place, puis le
      // retrait de la liste, et le paragraphe rejoint enfin le précédent.
      const p = model.paragraphs[idx];
      if (p.num || ofList(p)) { setList(p.num ? "unmark" : "off", sel); return; }
      joinNext(idx, -1);
      return;
    }
    if (!back && off >= len) { joinNext(idx, 1); return; }
    let s = off, e = off;
    if (kind === "deleteContentBackward") s = off - 1;
    else if (kind === "deleteContentForward") e = off + 1;
    else if (kind === "deleteWordBackward") {
      const before = text.slice(0, off).join("");
      const m = before.match(/[\p{L}\p{N}'’-]*[^\p{L}\p{N}'’-]*$/u);
      s = off - (m && m[0] ? cp(m[0]) : 1);
    } else if (kind === "deleteWordForward") {
      const after = text.slice(off).join("");
      const m = after.match(/^[^\p{L}\p{N}'’-]*[\p{L}\p{N}'’-]*/u);
      e = off + (m && m[0] ? cp(m[0]) : 1);
    } else if (kind.includes("LineBackward")) s = 0;
    else if (kind.includes("LineForward")) e = len;
    s = Math.max(0, s); e = Math.min(len, e);
    if (s === e) return;
    const [s2, e2] = expandWhole(idx, s, e);
    // Un objet (figure, citation, équation) part seul : un refus de la base
    // ne doit pas emporter la frappe voisine.
    const chip = s2 !== s || e2 !== e || segsIn(idx, s2, e2).some((g) => g.kind !== "text");
    textEdit(idx, s2, e2, "", chip);
    setCaret({ idx, off: s2 });
    followCaret();
  }
  /** Le signe `at` de ce paragraphe est-il une image hors du fil du texte ? */
  const floatAt = (idx: number, at: number) => !!model!.page && segsIn(idx, at, at + 1).some((g) => g.float);
  /** Segments (non effacés) qui touchent [s, e) du paragraphe affiché. */
  function segsIn(idx: number, s: number, e: number): Seg[] {
    let off = 0;
    const out: Seg[] = [];
    for (const g of model!.paragraphs[idx].segments) {
      const len = segLen(g);
      if (len && off < e && s < off + len) out.push(g);
      off += len;
    }
    return out;
  }

  function enterKey() {
    const into = opened();
    if (into) { into.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); return; }
    if (waits(enterKey)) return;
    const sel = writeSel();
    if (!sel || !model) return;
    if (!collapsed(sel)) {
      structural(() => replaceSel(sel, "\n"));
      return;
    }
    const { idx, off } = sel.a;
    const p = model.paragraphs[idx];
    if (thin(idx)) { fillThin(idx, "\n"); return; }
    // Sur un élément vide : un niveau de moins, puis la fin de la liste.
    if (p.num && !virtualText(idx) && (p.heading ?? null) === null) { setList(p.num.level > 0 ? "out" : "off", sel); return; }
    const look = typedFmt(sel.a);
    pushPend({ k: "split", idx, s: off, e: off, w: "", expect: p.text, tracked });
    // On continue d'écrire comme avant l'Entrée, sauf après un titre.
    const next = model.paragraphs[idx + 1];
    if (!next.text && (next.style || "Normal") === (p.style || "Normal")) writeLike({ idx: idx + 1, off: 0 }, look);
    setCaret({ idx: idx + 1, off: 0 });
    followCaret();
    ship();
  }

  // ------------------------------------------------------------- listes
  type ListSet = "bullet" | "number" | "off" | "unmark" | "in" | "out" | "restart" | "continue";
  /** Paragraphes que touche une sélection ; finie au tout début d'un
   *  paragraphe (triple clic), elle ne le prend pas. */
  function parasOf(sel: Sel): number[] {
    const cells = TableUi.paras(sel);
    if (cells) return cells;
    const last = sel.b.off === 0 && sel.b.idx > sel.a.idx ? sel.b.idx - 1 : sel.b.idx;
    return Array.from({ length: last - sel.a.idx + 1 }, (_, k) => sel.a.idx + k);
  }
  /** Sans numéro, mais encore au retrait d'un style de liste (« List Paragraph »). */
  const ofList = (p: Para) => !!(p.look?.left || p.look?.first) && /^list( |$)/i.test(model!.styles.find((s) => s.id === p.style)?.name || "");
  /** Met des paragraphes en liste, les en sort ou change leur niveau ; la
   *  base recompte les numéros de tout le document. */
  function setList(set: ListSet, sel: Sel, idxs = parasOf(sel)) {
    structural(async () => { await sendOp({ op: "list", paragraphs: refsFor(model!, idxs), set }, samePlace(sel)); });
  }
  /** Les paragraphes choisis sont-ils tous dans une liste de cette sorte ? Les lignes vides ne comptent pas. */
  function allInList(bullet: boolean, sel = readSel()): boolean {
    if (!sel || !model) return false;
    const rows = parasOf(sel).map((k) => model!.paragraphs[k]);
    const full = rows.length > 1 ? rows.filter((p) => p.text) : rows;
    return !!full.length && full.every((p) => p.num && !p.num.styled && !!p.num.bullet === bullet);
  }
  function toggleList(bullet: boolean) {
    if (waits(() => toggleList(bullet))) return;
    const sel = pageSel();
    if (sel) setList(allInList(bullet) ? "off" : bullet ? "bullet" : "number", sel);
  }
  /** Tabulation dans un tableau : le texte de la cellule suivante (⇧ : de la
   *  précédente) est choisi ; après la dernière, une ligne de plus. */
  /** Cellule choisie par Tab : la capsule ne s'ouvre pas pour elle. */
  let tabbed = "";
  const spanKey = (s: Sel) => `${s.a.idx}:${s.a.off} ${s.b.idx}:${s.b.off}`;
  function tabCell(idx: number, step: -1 | 1) {
    const P = model!.paragraphs, [t] = P[idx].cell!, story = P[idx].story || "";
    const cellOf = (k: number) => (P[k]?.cell?.[0] === t && (P[k].story || "") === story ? String(P[k].cell) : "");
    let k = idx, last = idx;
    while (cellOf(k) && (cellOf(k) === cellOf(idx) || veiled(k))) { if (!veiled(k)) last = k; k += step; }
    if (cellOf(k)) {
      let far = k;
      while (cellOf(far + step) === cellOf(k)) far += step;
      const [a, b] = step > 0 ? [k, far] : [far, k];
      setCaret({ idx: a, off: 0 }, { idx: b, off: cp(P[b].text) });
      tabbed = spanKey({ a: { idx: a, off: 0 }, b: { idx: b, off: cp(P[b].text) } });
      followCaret();
    } else if (step > 0) {
      const below = P[last].cell![1] + 1;
      structural(async () => {
        await sendOp({ op: "insert_row", paragraph: ref(last) }, (m) => cellAt(m, story, t, below, 0));
      });
    }
  }
  /** Le curseur au début d'une cellule. */
  function cellAt(m: Model, story: string, t: number, row: number, col: number): Sel | null {
    const k = m.paragraphs.findIndex((q) => (q.story || "") === story && String(q.cell) === String([t, row, col]));
    return k >= 0 ? { a: { idx: k, off: 0 }, b: { idx: k, off: 0 } } : null;
  }
  /** Tabulation : dans un tableau, la cellule voisine ; dans une liste, le
   *  niveau d'un élément, depuis son début ou sur plusieurs à la fois (⇧, de
   *  partout) ; ailleurs, le caractère. */
  function tabKey(back: boolean) {
    if (waits(() => tabKey(back))) return;
    const sel = readSel();
    if (!sel || !model) return;
    if (model.paragraphs[sel.a.idx].cell) { tabCell(sel.a.idx, back ? -1 : 1); return; }
    const many = sel.a.idx !== sel.b.idx;
    const whole = sel.a.off === 0 && (many || sel.b.off === cp(virtualText(sel.a.idx)));
    const items = parasOf(sel).filter((k) => model!.paragraphs[k].num);
    // Plusieurs paragraphes : un taquet de plus ou de moins ; un élément de
    // liste parmi eux change de niveau.
    if (many && items.length < parasOf(sel).length) indent(back ? -1 : 1);
    else if (items.length && (back || many || whole || (sel.a.off === 0 && collapsed(sel)))) setList(back ? "out" : "in", sel, items);
    else if (!back) typeText("\t");
    else if (sel.a.off === 0) indent(-1);
  }

  /** Mot corrigé par le correcteur : celui qu'il désigne, que le curseur soit
   *  dessus (menu) ou déjà plus loin (correction pendant la frappe). */
  function replaceWord(e: InputEvent, word: string) {
    const r = e.getTargetRanges()[0];
    const a = r && posOf(r.startContainer, r.startOffset), b = r && posOf(r.endContainer, r.endOffset);
    const sel = readSel();
    if (!a || !b || a.idx !== b.idx || !sel) { typeText(word); return; }
    const { idx, off } = sel.b, grown = cp(word) - (b.off - a.off);
    textEdit(idx === a.idx ? idx : a.idx, a.off, b.off, word, true);
    setCaret({ idx, off: idx === a.idx && off >= b.off ? off + grown : off });
  }

  /** Suppr est enfoncée. Sur une sélection, WebKit l'annonce « en arrière » :
   *  le sens compte encore quand un geste en cours va l'effacer. */
  let ahead = false;
  paper.addEventListener("keyup", () => { ahead = false; });

  paper.addEventListener("beforeinput", (e: InputEvent) => {
    if (locked()) { e.preventDefault(); return; }
    const t = e.inputType;
    keepStill();
    // Une lettre se compose : le navigateur l'écrit, puis la retire pour la
    // lettre faite. Ce n'est pas un effacement : la lettre d'après s'en allait,
    // ou la fin du paragraphe (2026-12-23).
    if (t === "insertCompositionText") return;
    if (t === "deleteCompositionText") { if (composing) composing.text = ""; return; }
    e.preventDefault();
    if (t === "deleteByComposition") { clearFor(); return; }
    // Sous Linux, elle vient après une première fin, vide. Sur le Mac, abandonnée
    // par un clic, elle est vide, et ce qui en est écrit reste dans la page.
    if (t === "insertFromComposition") { if (composing) letter(e.data || composing.text); else if (e.data) typeText(e.data); return; }
    // Le navigateur ne la compose plus, sans l'avoir dit : ce qui suit vient après elle.
    if (composing) letter(composing.text);
    if (t === "insertText" || t === "insertReplacementText") {
      const data = e.data ?? e.dataTransfer?.getData("text/plain") ?? "";
      if (!data) return;
      // La correction vise un mot qu'un geste en cours peut déplacer : il reste alors comme tapé.
      if (t === "insertReplacementText") { if (!structBusy && !composing) replaceWord(e, data); return; }
      typeText(data);
    } else if (t === "insertParagraph") {
      enterKey();
    } else if (t === "insertLineBreak") {
      typeText("\n");
    } else if (t === "insertFromPaste" || t === "insertFromDrop" || t === "insertFromYank") {
      // Le collage passe d'ordinaire par l'événement `paste` (plus bas) ;
      // ici, ce qui reste (glisser, yank) avec sa mise en forme.
      if (e.dataTransfer) pasteFrom(e.dataTransfer);
    } else if (t.startsWith("delete")) {
      deleteKey(t === "deleteByCut" || t === "deleteByDrag" ? "deleteContentBackward" : ahead ? t.replace("Backward", "Forward") : t);
    } else if (t === "historyUndo") {
      undo(false);
    } else if (t === "historyRedo") {
      undo(true);
    } else if (t === "formatBold") toggleRun("b");
    else if (t === "formatItalic") toggleRun("i");
    else if (t === "formatUnderline") toggleRun("u");
    else if (t === "formatStrikeThrough") toggleRun("strike");
    else if (t === "formatSuperscript") toggleRun("sup");
    else if (t === "formatSubscript") toggleRun("sub");
  });

  /** Une lettre va se composer sur un passage choisi : il s'en va d'abord,
   *  comme sous une lettre ordinaire, et elle s'écrit à son début. */
  function clearFor() {
    closeLetter();
    const sel = readSel();
    if (!sel || collapsed(sel)) return;
    deleteKey("deleteByComposition");
    const left = readSel();
    if (left && !collapsed(left)) { setCaret(left.a); glance(); }
  }
  // WebKit annonce que le passage choisi s'en va, puis le quitte ; Chromium commence sans le dire.
  paper.addEventListener("compositionstart", () => {
    clearFor();
    const pos = readSel()?.a, waiting = structBusy || backlog.length > 0, at = waiting ? whence() : (stay(), null);
    composing = pos ? { ...pos, text: "", slot: backlog.length, at } : null;
    if (composing) changedWord();
    const p = pos && byRank[pos.idx];
    if (!p) return;
    // Ses lignes bougent pendant qu'on compose, sa coupure non : rien n'y est masqué.
    p.style.removeProperty("clip-path");
    // WebKit retire l'accent avant d'écrire la lettre faite, et avec lui un
    // paragraphe qui n'avait que cela : « Ê » allait au début du suivant
    // (2026-12-23). Un blanc sans largeur l'y retient ; la fin redessine tout.
    const hole = p.querySelector("br");
    if (!hole) return;
    const blank = document.createTextNode("\u200B");
    hole.replaceWith(blank);
    getSelection()!.collapse(blank, 1);
  });
  paper.addEventListener("compositionupdate", (e: CompositionEvent) => { if (composing) composing.text = e.data || ""; });
  /** La lettre est finie. Le navigateur est encore dans l'événement qui le dit,
   *  ou en train de passer le clavier à un champ : la page change juste après. */
  function letter(text: string) {
    composing!.text = text;
    if (composing!.over) return;
    composing!.over = true;
    queueMicrotask(closeLetter);
  }
  /** Ce que le navigateur a écrit de la lettre s'en va, et elle se tape comme
   *  une autre, à son tour, là où on l'a commencée. Puis vient ce qui l'attendait. */
  function closeLetter() {
    const c = composing;
    if (!c) return;
    observe();
    composing = null;
    repaint(c.idx);
    // Son paragraphe vient d'être redessiné : la sélection a pu y rester.
    if (!user.field && !fieldNow()) giveBack();
    backlog.splice(c.slot, 0, { run: () => { if (c.text) typeText(c.text); }, at: c.at });
    for (const go of afterLetter.splice(0)) go();
    resume();
  }
  // Chromium ne dit la lettre qu'ici. Sur le Mac, si le clavier est passé à un
  // champ, c'est ce champ qui reçoit la fin, vide.
  document.addEventListener("compositionend", (e) => { if (composing) letter((paper.contains(e.target as Node) && e.data) || composing.text); }, true);
  // Le clavier est parti sans que la fin soit dite.
  paper.addEventListener("focusout", () => setTimeout(() => { if (composing && document.activeElement !== paper) letter(composing.text); }));

  /** Vrai là où le navigateur écrit : ni dans une citation, ni dans une figure. */
  const writes = (n: Node | null | undefined) => !!(n instanceof HTMLElement ? n : n?.parentElement)?.isContentEditable;
  paper.addEventListener("keydown", (e) => {
    const mod = e.metaKey || e.ctrlKey;
    ahead = e.key === "Delete";
    // Insérer une équation : ⌃= sur le Mac, Alt+= ailleurs, comme dans Word.
    if (e.key === "=" && !e.metaKey && !e.shiftKey && (MAC ? e.ctrlKey && !e.altKey : e.altKey && !e.ctrlKey) && !locked()) {
      e.preventDefault();
      e.stopPropagation();
      insertEquation();
      return;
    }
    if (e.key === "Enter" && !mod && !e.shiftKey && !e.altKey && !locked()) {
      const eq = selectedEq();
      if (eq) { e.preventDefault(); openEq(eq); return; }
    }
    // Curseur dans un passage barré, sélection qui commence ou finit dans une
    // citation : le navigateur n'y écrirait rien. On se met au bord, et la
    // touche fait son effet.
    if (!locked() && !e.isComposing && (/^(Enter|Backspace|Delete)$/.test(e.key) || e.keyCode === 229 || (!mod && [...e.key].length === 1))) {
      const s = getSelection();
      const r = s && s.rangeCount ? s.getRangeAt(0) : null;
      const sel = r && (!writes(r.startContainer) || !writes(r.endContainer)) ? readSel() : null;
      if (sel && collapsed(sel) && (r!.startContainer.parentElement as HTMLElement).closest(".bibl")) {
        e.preventDefault();
        status("Zotero écrit cette bibliographie : clique dessus pour l'actualiser");
        return;
      }
      if (sel && tocOwns(sel)) { e.preventDefault(); return; }
      if (sel) setCaret(sel.a, sel.b);
    }
    if (e.key === "Enter" && mod && !e.shiftKey && !e.altKey && !e.isComposing) { e.preventDefault(); if (!locked()) pageBreak(); return; }
    if (mod && e.key.toLowerCase() === "z") { e.preventDefault(); undo(e.shiftKey); return; }
    if (mod && e.key.toLowerCase() === "y") { e.preventDefault(); undo(true); return; }
    if (mod && !e.altKey && ["b", "i", "u"].includes(e.key.toLowerCase())) {
      e.preventDefault();
      toggleRun(({ b: "b", i: "i", u: "u" } as Record<string, string>)[e.key.toLowerCase()]);
      return;
    }
    // ⌘L ⌘E ⌘R ⌘J, ⌘K, comme Word. Sur le Mac, Ctrl+E reste « fin de ligne ».
    const cmd = (MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey) && !e.altKey && !e.shiftKey ? `⌘${e.key.toUpperCase()}` : "";
    const to = ALIGN.find((a) => a[3] === cmd);
    if (to) { e.preventDefault(); applyPara({ align: to[0] }); return; }
    if (cmd === "⌘K") { e.preventDefault(); askLink(); return; }
    // ⇧⌘V, comme Word : le texte seul (⌥ en plus, celui du Mac). Ailleurs, le navigateur colle de lui-même.
    if (e.shiftKey && (MAC ? e.metaKey : e.ctrlKey) && (e.key.toLowerCase() === "v" || e.code === "KeyV")) {
      if (!MAC) { awaitPaste({ bare: true, asked: false }); return; }
      e.preventDefault();
      pasteHere(true);
      return;
    }
    if (e.key === "Tab" && !e.metaKey) {
      e.preventDefault();
      if (locked()) return;
      // ⌥Tab (Ctrl+Tab sous Linux) : le caractère, même dans un tableau ou une liste.
      if (!e.altKey && !e.ctrlKey) tabKey(e.shiftKey);
      else typeText("\t");
    }
  });

  // Retour arrière là où rien ne s'écrit (un bouton, la vue Original) : WebKit
  // y lit « page précédente » et quitterait le document.
  window.addEventListener("keydown", (e) => {
    if (e.key !== "Backspace" || e.defaultPrevented) return;
    const t = e.target as HTMLElement | null;
    if (!t?.closest?.("input, textarea") && !(writes(t) && writes(getSelection()?.focusNode))) e.preventDefault();
  });

  /** Ce que la prochaine copie emporte à la place de la sélection. */
  let carried: { text: string; html: string } | null = null;
  // Sans rien de choisi, une copie n'est possible que si la page le dit.
  paper.addEventListener("beforecopy", (e) => { if (carried) e.preventDefault(); });
  paper.addEventListener("copy", (e: ClipboardEvent) => {
    if (carried && e.clipboardData) {
      e.preventDefault();
      e.clipboardData.setData("text/plain", carried.text);
      e.clipboardData.setData("text/html", carried.html);
      carried = null;
      return;
    }
    const sel = readSel();
    if (!sel || collapsed(sel) || !model) return;
    e.preventDefault();
    e.clipboardData?.setData("text/plain", selectionText(sel));
    e.clipboardData?.setData("text/html", selectionHtml(sel));
  });
  paper.addEventListener("cut", (e: ClipboardEvent) => {
    const sel = readSel();
    if (!sel || collapsed(sel) || !model) return;
    e.preventDefault();
    e.clipboardData?.setData("text/plain", selectionText(sel));
    e.clipboardData?.setData("text/html", selectionHtml(sel));
    if (!locked()) cutSel();
  });
  paper.addEventListener("paste", (e: ClipboardEvent) => {
    e.preventDefault();
    const { bare = false, asked = false } = pasting || {};
    awaitPaste(null);
    if (locked() || !model || !e.clipboardData) return;
    if (!pasteFrom(e.clipboardData, bare) && asked) status(NOTHING);
  });
  /** Le collage attendu : le texte seul (`bare`) ? demandé d'un menu (`asked`) ? */
  let pasting: { bare: boolean; asked: boolean } | null = null;
  let pasteTimer = 0;
  const NOTHING = "Rien à coller ici";
  /** Annonce le collage qui vient, ou l'oublie (`null`) ; un menu dit s'il ne vient pas. */
  function awaitPaste(what: typeof pasting) {
    clearTimeout(pasteTimer);
    pasting = what;
    if (what) pasteTimer = window.setTimeout(() => { pasting = null; if (what.asked) status(NOTHING); }, 1500);
  }
  /** « Coller » d'un menu. Une page ne lit pas le presse-papiers d'elle-même :
   *  l'app fait coller le système là où est le clavier, et la page reçoit le
   *  même collage qu'avec ⌘V. Hors de l'app, le navigateur en demande la permission. */
  function pasteHere(bare: boolean) {
    if (locked()) return;
    paper.focus({ preventScroll: true });
    if (parent !== window) {
      awaitPaste({ bare, asked: true });
      parent.postMessage({ type: "atelier-paste", nonce: LANE_NONCE }, "*");
      return;
    }
    (async () => {
      const dt = new DataTransfer();
      for (const item of await navigator.clipboard.read()) {
        for (const type of ["text/html", "text/plain"]) if (item.types.includes(type)) dt.setData(type, await (await item.getType(type)).text());
        const image = item.types.find((t) => t.startsWith("image/"));
        if (image) dt.items.add(new File([await item.getType(image)], `image.${image.slice(6)}`, { type: image }));
      }
      if (!pasteFrom(dt, bare)) status(NOTHING);
    })().catch(() => status(`Le navigateur refuse le presse-papiers : colle avec ${keys("⌘V")}`, true));
  }

  // ------------------------------------------------- collage et copie riches
  // Le navigateur n'extrait que des morceaux { texte, gras, italique,
  // souligné, exposant, indice } ou des équations (LaTeX) ; le moteur écrit
  // le XML (`insert_runs`). Polices, couleurs et tailles ne suivent pas.
  type RunIn = { text?: string; b?: boolean; i?: boolean; u?: boolean; sup?: boolean; sub?: boolean; latex?: string };
  type Look5 = { b: boolean; i: boolean; u: boolean; sup: boolean; sub: boolean };
  const PLAIN: Look5 = { b: false, i: false, u: false, sup: false, sub: false };
  /** `$…$`, `$$…$$`, `\(…\)`, `\[…\]` : un `$` ouvrant collé à son contenu,
   *  le fermant aussi et pas suivi d'un chiffre (« 5 $ et 10 $ » reste du texte). */
  const MATH_RE = /\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|\$(?=[^\s$])([^$\n]*?[^\s$\\])\$(?!\d)/g;
  function splitMath(text: string, f: Look5): RunIn[] {
    const out: RunIn[] = [];
    let last = 0;
    for (const m of text.matchAll(MATH_RE)) {
      if (m.index! > last) out.push({ text: text.slice(last, m.index), ...f });
      out.push({ latex: (m[1] ?? m[2] ?? m[3] ?? m[4]).trim() });
      last = m.index! + m[0].length;
    }
    if (last < text.length) out.push({ text: text.slice(last), ...f });
    return out;
  }
  /** HTML du presse-papiers (Word, page web, PDF, Atelier) → paragraphes de morceaux. */
  function runsFromHtml(html: string): RunIn[][] {
    const doc = new DOMParser().parseFromString(html, "text/html");
    const paras: RunIn[][] = [[]];
    let blocks = false;
    const cur = () => paras[paras.length - 1];
    const newPara = () => { if (cur().length) paras.push([]); };
    const pushRun = (r: RunIn) => {
      const c = cur();
      const prev = c[c.length - 1];
      if (r.latex === undefined && prev && prev.latex === undefined && !!prev.b === !!r.b && !!prev.i === !!r.i && !!prev.u === !!r.u && !!prev.sup === !!r.sup && !!prev.sub === !!r.sub) prev.text = (prev.text || "") + (r.text || "");
      else c.push(r);
    };
    const texOf = (el: Element) => el.querySelector('annotation[encoding="application/x-tex"]')?.textContent?.trim() || "";
    const BLOCK = /^(P|DIV|H[1-6]|LI|BLOCKQUOTE|PRE|TR|DT|DD|FIGCAPTION|CAPTION|SECTION|ARTICLE|HEADER|FOOTER|UL|OL|TABLE|ADDRESS)$/;
    const SKIP = /^(STYLE|SCRIPT|META|TITLE|HEAD|TEMPLATE|NOSCRIPT|BUTTON|SVG|IMG|OBJECT|IFRAME)$/;
    const walk = (n: Node, f: Look5, pre: boolean) => {
      for (let c = n.firstChild; c; c = c.nextSibling) {
        if (c.nodeType === 3) {
          const t = pre ? (c as Text).data : (c as Text).data.replace(/[ \t\r\n]+/g, " ");
          if (t) for (const r of splitMath(t, f)) pushRun(r);
          continue;
        }
        if (c.nodeType !== 1) continue;
        const el = c as HTMLElement;
        const tag = el.tagName.toUpperCase();
        // Équations : LaTeX gardé par KaTeX ou MathJax, MathML annoté.
        if (tag === "SCRIPT" && /^math\/tex/.test(el.getAttribute("type") || "")) { const tex = (el.textContent || "").trim(); if (tex) pushRun({ latex: tex }); continue; }
        if (SKIP.test(tag)) continue;
        if (el.classList.contains("katex-html") || el.classList.contains("MathJax_Preview") || el.getAttribute("aria-hidden") === "true") continue;
        if (tag === "MATH" || tag === "MJX-CONTAINER" || el.classList.contains("katex")) {
          const tex = texOf(el);
          if (tex) pushRun({ latex: tex });
          else { const t = (el.querySelector("math") || el).textContent || ""; if (t.trim()) pushRun({ text: t.replace(/\s+/g, ""), ...f }); }
          continue;
        }
        if (tag === "BR") { blocks = true; newPara(); continue; }
        const st = el.style;
        const w = st.fontWeight;
        const g: Look5 = {
          b: tag === "B" || tag === "STRONG" ? !(w === "normal" || w === "400") : w === "bold" || w === "bolder" || /^[6-9]00$/.test(w) ? true : w === "normal" || w === "400" ? false : f.b,
          i: tag === "I" || tag === "EM" || tag === "CITE" || tag === "VAR" || tag === "DFN" ? st.fontStyle !== "normal" : st.fontStyle === "italic" || st.fontStyle === "oblique" ? true : st.fontStyle === "normal" ? false : f.i,
          u: tag === "U" || tag === "INS" || /underline/.test(st.textDecoration || st.textDecorationLine || "") ? true : f.u,
          sup: tag === "SUP" || st.verticalAlign === "super" ? true : tag === "SUB" || st.verticalAlign === "sub" ? false : f.sup,
          sub: tag === "SUB" || st.verticalAlign === "sub" ? true : tag === "SUP" || st.verticalAlign === "super" ? false : f.sub,
        };
        const block = BLOCK.test(tag);
        if (block) { blocks = true; newPara(); }
        walk(el, g, pre || tag === "PRE");
        if (block) newPara();
      }
    };
    walk(doc.body, PLAIN, false);
    // Blancs de mise en page du HTML aux bords des paragraphes.
    const out = paras.filter((p) => p.some((r) => r.latex !== undefined || (r.text || "").trim()));
    if (blocks) for (const p of out) {
      const a = p[0], z = p[p.length - 1];
      if (a.text !== undefined) a.text = a.text.replace(/^ +/, "");
      if (z.text !== undefined) z.text = z.text.replace(/ +$/, "");
    }
    return out.map((p) => p.filter((r) => r.latex !== undefined || r.text));
  }
  const runsFromText = (text: string): RunIn[][] => text.replace(/\r\n?/g, "\n").split("\n").map((l) => splitMath(l, PLAIN).filter((r) => r.latex !== undefined || r.text));
  const rich = (paras: RunIn[][]) => paras.some((p) => p.some((r) => r.latex !== undefined || r.b || r.i || r.u || r.sup || r.sub));
  /** Colle le contenu de `dt` à la place de la sélection : ses images, ou son
   *  texte avec sa mise en forme et ses équations, sinon comme de la frappe ;
   *  `bare` : le texte seul, lettre pour lettre. Faux s'il n'y a rien à coller. */
  function pasteFrom(dt: DataTransfer, bare = false): boolean {
    // Lu tout de suite : le presse-papiers se referme avec l'événement.
    const html = dt.getData("text/html");
    const text = dt.getData("text/plain");
    const images = Pictures.pasted(dt.files, text, html);
    if (images.length) { pastePictures(images); return true; }
    if (!bare && pasteRef(html)) return true;
    let paras = html ? runsFromHtml(html) : [];
    if (!bare && !rich(paras)) paras = text ? runsFromText(text) : paras;
    const plain = !bare && rich(paras) ? null : text || plainRuns(paras);
    if (plain === "") return false;
    putRuns(paras, plain);
    return true;
  }
  const plainRuns = (paras: RunIn[][]) => paras.map((p) => p.map((r) => r.text ?? r.latex).join("")).join("\n");
  /** Pose un collage à la place de la sélection : `plain`, ou `paras` s'il a sa mise en forme. */
  function putRuns(paras: RunIn[][], plain: string | null) {
    if (waits(() => putRuns(paras, plain))) return;
    const sel = writeSel();
    if (!sel) return;
    if (plain) { structural(() => replaceSel(sel, plain)); return; }
    structural(async () => {
      if (!collapsed(sel)) await replaceSel(sel, "", paras);
      else if (!await sendOp({ op: "insert_runs", paragraph: ref(sel.a.idx), at: sel.a.off, paragraphs: paras }, landed)) {
        rescue([plainRuns(paras)], "Le collage n’a pas été enregistré.", false);
      }
    });
  }
  /** La sélection en HTML : italiques, exposants… et équations en MathML
   *  annoté de leur LaTeX (Word en fait des équations, Atelier aussi). */
  function eqHtml(latex: string, display: boolean): string {
    if (katexLib) {
      try { return katexLib.renderToString(latex, { displayMode: display, output: "mathml", throwOnError: true, strict: "ignore" }); } catch { /* repli LaTeX */ }
    }
    return esc(display ? `\\[${latex}\\]` : `\\(${latex}\\)`);
  }
  /** Les bornes de la sélection comptent les points de code. On peut
   *  découper le texte directement tant qu'il ne contient pas de paire UTF-16. */
  const selectionChars = (text: string) => surrogatePair.test(text) ? Array.from(text) : text;
  const selectionSlice = (chars: string | string[], start: number, end: number) =>
    typeof chars === "string" ? chars.slice(start, end) : chars.slice(start, end).join("");
  /** Le passage [s0, e0) d'un paragraphe en HTML. */
  function paraHtml(idx: number, s0 = 0, e0 = Infinity): string {
    let off = 0;
    let html = "";
    for (const g of virtualSegments(idx)) {
      if (g.rev === "del" || g.rev === "moveFrom") continue;
      if (off >= e0) break;
      const chars = selectionChars(g.text);
      const s = Math.max(s0, off), e = Math.min(e0, off + chars.length);
      if (e > s) {
        if (g.latex !== undefined) html += eqHtml(g.latex, !!g.display);
        else {
          let t = esc(selectionSlice(chars, s - off, e - off));
          if (g.sub) t = `<sub>${t}</sub>`;
          if (g.sup) t = `<sup>${t}</sup>`;
          if (g.strike) t = `<s>${t}</s>`;
          if (g.u) t = `<u>${t}</u>`;
          if (g.i) t = `<i>${t}</i>`;
          if (g.b) t = `<b>${t}</b>`;
          html += t;
        }
      }
      off += chars.length;
    }
    return html;
  }
  function selectionHtml(sel: Sel): string {
    const cells = TableUi.html(sel, paraHtml);
    if (cells !== null) return cells;
    const out = [...spansOf(sel)].map((x) => paraHtml(x.idx, x.s, x.e));
    return out.length === 1 ? out[0] : out.map((h) => `<p>${h}</p>`).join("");
  }
  // Pas de glisser-déposer du texte (un dépôt accidentel déplace la thèse).
  paper.addEventListener("dragstart", (e) => e.preventDefault());
  paper.addEventListener("drop", (e) => e.preventDefault());

  const selectionText = (sel: Sel): string => TableUi.text(sel)
    ?? [...spansOf(sel)].map(({ idx, s, e }) => {
      const text = virtualText(idx);
      return !s && e >= text.length ? text : selectionSlice(selectionChars(text), s, e);
    }).join("\n");

  async function undo(redo: boolean) {
    Toc.forget();
    structural(async () => {
      await enqueue(async () => {
        try {
          const r = await api("/docx/undo", { path: PATH, revision: model!.revision, redo });
          const before = model!;
          applyModel(r.model, "keep");
          showUndone(before);
          status(r.label ? `${redo ? "Rétabli" : "Annulé"} : ${r.label}` : redo ? "Rétabli" : "Annulé");
        } catch (e: any) {
          status(e.message || String(e), true);
        }
      });
    });
  }

  /** Chaque caractère d'un paragraphe avec son visage, et sa place dans le texte. */
  function charsOf(p: Para | undefined): [string, number][] {
    const out: [string, number][] = [];
    let at = 0;
    for (const { text, ...face } of p?.segments || []) {
      const f = JSON.stringify(face), gone = face.rev === "del" || face.rev === "moveFrom";
      for (const c of text) out.push([c + f, gone ? at : at++]);
    }
    return out;
  }
  /** Après Annuler ou Rétablir, le passage touché vient à l'écran s'il n'y
   *  est pas : un geste défait hors de la vue passait inaperçu. Dès qu'on en
   *  voit un bout, la page ne bouge pas. */
  function showUndone(prev: Model) {
    const a = prev.paragraphs, b = model!.paragraphs, n = Math.min(a.length, b.length);
    let k = 0, z = 0;
    while (k < n && alike(a[k], b[k])) k++;
    if (k === a.length && k === b.length) return;
    while (z < n - k && alike(a[a.length - 1 - z], b[b.length - 1 - z])) z++;
    const from = Math.min(k, b.length - 1), to = Math.max(from, b.length - 1 - z);
    // Du premier caractère qui a changé au dernier : le texte, ou son visage.
    const len = cp(b[to].text), A = charsOf(a[k]), B = charsOf(b[from]);
    let i = 0;
    while (i < A.length && i < B.length && A[i][0] === B[i][0]) i++;
    let s = B[i]?.[1] ?? cp(b[from].text), e = len;
    if (from === to && A.length && B.length) {
      let j = 0;
      while (j < Math.min(A.length, B.length) - i && A[A.length - 1 - j][0] === B[B.length - 1 - j][0]) j++;
      e = j ? B[B.length - j][1] : len;
      // Rien de changé dans le texte (style, alignement) : le paragraphe entier.
      if (i === A.length && i === B.length) { s = 0; e = len; }
    }
    s = Math.max(0, Math.min(s, cp(b[from].text) - 1));
    flushLines();
    const first = domOf({ idx: from, off: s }), last = domOf({ idx: to, off: Math.max(from === to ? s + 1 : 0, e) });
    if (first && last) {
      const r = document.createRange();
      r.setStart(first.node, first.offset);
      r.setEnd(last.node, last.offset);
      const box = chunkOf(first.node)?.off && chunkOf(first.node) === chunkOf(last.node) ? null : selBox(r), v = scroller.getBoundingClientRect();
      if (box && box.height && box.bottom > v.top + 16 && box.top < v.top + scroller.clientHeight - 16) return;
    }
    reveal(rangeAt(from, s, s + 1) || paraNode(from));
  }

  // ------------------------------------------------------ mise en forme
  /** Ce qu'on voit d'un passage, ce que donne son paragraphe compris. Dans une
   *  sélection, `null` : elle y change. */
  type Face = {
    b: boolean; i: boolean; u: boolean; strike: boolean; sup: boolean; sub: boolean;
    font?: string | null; size?: number | null; highlight: string | null; color: string | null;
  };
  const faceOf = (g: Seg, look: Look = {}): Face => ({
    b: !!(g.b ?? look.b), i: !!(g.i ?? look.i), u: !!g.u, strike: !!g.strike, sup: !!g.sup, sub: !!g.sub,
    font: g.font || look.font, size: g.size || look.size, highlight: g.highlight || "none", color: g.color || look.color || "auto",
  });
  /** Ce que deux passages ont en commun : faux ou `null` là où ils diffèrent. */
  function shared(a: Face | null, b: Face | null): Face | null {
    if (!a || !b) return a || b;
    let out = a;
    for (const k of FMT) if (out[k] !== b[k]) {
      if (out === a) out = { ...a };
      (out as Props)[k] = typeof a[k] === "boolean" ? false : null;
    }
    return out;
  }
  /** Ce que tout le texte d'un paragraphe a en commun, retenu tant que le
   *  paragraphe ne change pas : on le relit à chaque pas d'une sélection. */
  const faces = new WeakMap<Para, Face | null>();
  function faceIn(p: Para, s: number, e: number): Face | null {
    const whole = !s && e === Infinity;
    let out: Face | null | undefined = whole ? faces.get(p) : undefined;
    if (out !== undefined) return out;
    out = null;
    for (const g of s < e ? textAt(p.segments, s, e) : []) out = shared(out, faceOf(g, p.look));
    if (whole) faces.set(p, out);
    return out;
  }
  /** Mise en forme au curseur (celle que prendra la frappe), ou ce que toute la
   *  sélection a en commun : ⌘B sur un passage à moitié gras le met en gras. */
  function currentFace(sel = readSel()): Face | null {
    if (!sel || !model || !model.paragraphs[sel.b.idx]) return null;
    const P = model.paragraphs;
    let out: Face | null = null;
    if (!collapsed(sel)) for (const { idx, s, e } of spansOf(sel)) out = shared(out, faceIn(P[idx], s, e));
    return out || faceOf(typedFmt(sel.b), P[sel.b.idx].look);
  }

  /** La sélection où écrire. Sans curseur dans la page, on le dit : un bouton qui ne fait rien intrigue. */
  function pageSel(): Sel | null {
    if (!model || locked()) return null;
    const sel = readSel();
    if (!sel) status("Place d'abord le curseur dans le texte.", true);
    return sel;
  }
  function applyRun(props: Props) {
    if (waits(() => applyRun(props))) return;
    const sel = pageSel();
    if (!sel || !model) return;
    let keep = sel;
    if (collapsed(sel)) {
      // Comme Word : dans un mot, le mot, et le curseur reste où il est ; au bout
      // d'un mot, dans un blanc ou un paragraphe vide, ce qu'on va taper.
      const { idx, off } = sel.a;
      const [s, e] = wordBounds(virtualText(idx), off);
      if (s === off || off === e) {
        writeLike(sel.a, dressed(typedFmt(sel.a), props, model.paragraphs[idx].look));
        syncToolbar();
        return;
      }
      keep = { a: { idx, off: s }, b: { idx, off: e } };
    }
    // À l'écran tout de suite, puis envoyé (positions inchangées).
    const ranges = runRanges(keep).map((r) => ({ ...r, t: model!.paragraphs[r.idx].text }));
    if (!ranges.length) return;
    pushPend({ k: "fmt", idx: ranges[0].idx, s: 0, e: 0, w: "", expect: ranges[0].t, ranges, props, tracked });
    setCaret(sel.a, collapsed(sel) ? undefined : sel.b);
    ship();
    syncToolbar();
  }

  function toggleRun(key: string) {
    if (waits(() => toggleRun(key))) return;
    applyRun({ [key]: !(currentFace() as Props | null)?.[key] });
  }

  /** Le geste qui règle ces paragraphes, chacun selon `of` ; `null` : rien n'y change. */
  function paraOp(idxs: number[], of: (p: Para) => Record<string, unknown>): Op | null {
    const ops: Op[] = idxs.map((k) => ({ op: "format_paragraph", paragraph: ref(k), props: of(model!.paragraphs[k]) })).filter((o) => Object.keys(o.props).length);
    return ops.length > 1 ? { op: "batch", ops } : ops[0] || null;
  }
  function applyPara(props: Record<string, unknown>) {
    if (waits(() => applyPara(props))) return;
    // Hors du fil du texte, une image s'aligne elle-même, pas son paragraphe.
    if (props.align && props.align !== "both" && figFloat()) { figAlign(String(props.align)); return; }
    const sel = pageSel();
    if (sel) structural(async () => { await sendOp(paraOp(parasOf(sel), () => props)!, samePlace(sel)); });
  }

  // ------------------------------------------------------------ menus
  let openMenu: HTMLElement | null = null;
  let openTrigger: HTMLElement | null = null;
  /** Le bouton du dernier menu : ce qu'une rangée ouvre s'y pose à son tour. */
  let lastTrigger: HTMLElement | null = null;
  /** Dernier geste au clavier : un menu ouvert ainsi prend le focus. */
  let keyboardLast = false;
  document.addEventListener("keydown", () => { keyboardLast = true; }, true);
  document.addEventListener("pointerdown", () => { keyboardLast = false; }, true);
  // Le clavier reste à la page : on clique un bouton (barre, menu, pied,
  // Plan, fiche), puis on continue d'écrire là où on était. Un champ, lui,
  // prend le focus normalement.
  document.addEventListener("mousedown", (e) => {
    const b = (e.target as Element).closest?.("button");
    if (b && !paper.contains(b) && document.activeElement === paper) e.preventDefault();
  }, true);
  /** Ce qui avait le clavier à l'ouverture du menu, et qui le reprend. */
  let menuBack: HTMLElement | null = null;
  /** Le passage où agit le menu ouvert, teinté tant qu'il l'est. */
  let menuOn: (() => Sel) | null = null;
  /** Ce que la barre lève pour un menu ouvert : son bouton, ou le couple qu'il forme avec l'action. */
  const anchor = (trigger: HTMLElement): HTMLElement => trigger.closest<HTMLElement>(".duo") || trigger;
  /** `stay` : un clic dans la capsule ferme le menu du clic droit, et elle reste. */
  function closeMenu(refocus = false, stay = false) {
    if (sketch?.loose) dropSketch();
    const m = openMenu, trigger = openTrigger, back = menuBack;
    openMenu = null;
    openTrigger = null;
    menuBack = null;
    if (!m) return;
    if (menuOn) { menuOn = null; paintHeld(); }
    Toc.drop();
    const inside = m.contains(document.activeElement);
    // Relue ici : le texte a pu changer sous le menu.
    const sel = back === paper ? heldSel() : null;
    m.classList.remove("show");
    setTimeout(() => m.remove(), 150);
    if (trigger) anchor(trigger).classList.remove("open");
    trigger?.setAttribute("aria-expanded", "false");
    if (back && inside) {
      back.focus({ preventScroll: true });
      if (sel) setCaret(sel.a, collapsed(sel) ? undefined : sel.b);
    } else if (!back && (refocus || inside)) trigger?.focus({ preventScroll: true });
    if (!trigger && !stay) unstack();
  }
  /** D'où part un menu : un bouton, un point, ou la place que `seat` calcule de sa taille. */
  type MenuAt = HTMLElement | { x: number; y: number; seat?: (w: number, h: number) => [number, number] };
  type Item = {
    label: string; html?: string; on?: boolean; danger?: boolean; sep?: boolean; head?: boolean; disabled?: boolean; run?: () => void;
    /** Dessin devant le texte ; les rangées qui n'en ont pas s'alignent sur les autres. */
    icon?: string;
    /** Raccourci, à droite, tel que `keys` le lit. */
    key?: string;
    /** Cases côte à côte (rubans) ; `grid` : en grille, de couleurs (`pal`, `pal sq`) ou de listes (`tiles`). */
    row?: Item[]; grid?: string;
    /** Remplit la rangée (`row`) à sa façon. */
    make?: (row: HTMLElement) => void;
    /** Menu qui prend la place de celui-ci, avec une rangée pour en revenir. */
    sub?: () => Item[];
  };
  /** Indication grise à droite d'une rangée de menu (raccourci, date). */
  const hint = (text: string) => `<span class="mi-k">${esc(text)}</span>`;
  /** Ouvre un menu sous son bouton, ou là où l'on a cliqué. */
  function showMenu(at: MenuAt, items: Item[], alignRight = false, width = 0) {
    const trigger = at instanceof HTMLElement ? at : null;
    if (trigger && openTrigger === trigger) { closeMenu(); return; }
    lastTrigger = trigger;
    closeMenu();
    if (!trigger || !selbar.contains(trigger)) hideSelbar(); // la capsule laisse la place au menu, sauf au sien
    const m = document.createElement("div");
    m.className = "menu";
    m.setAttribute("role", "menu");
    // Ouvert d'un point, il s'élargit au besoin : hors du Mac, les raccourcis sont longs.
    if (width) m.style.minWidth = `${width}px`;
    if (width && trigger) m.style.width = `${width}px`;
    const button = (it: Item, cls: string, html: string, go: () => void) => {
      const b = document.createElement("button");
      b.className = `mi${cls}${it.danger ? " danger" : ""}`;
      b.setAttribute("role", "menuitem");
      b.disabled = !!it.disabled;
      b.innerHTML = html;
      b.addEventListener("mousedown", (e) => e.preventDefault());
      // Le second clic d'un double-clic tomberait sur la rangée du menu suivant.
      b.addEventListener("click", (e) => { if (e.detail < 2) go(); });
      return b;
    };
    /** Sous le bouton ; faute de place, au-dessus. Un menu de la capsule part de son bord à elle. */
    const spot = (w: number, h: number): [number, number] => {
      if (!(at instanceof HTMLElement) && at.seat) return at.seat(w, h);
      const r = at instanceof HTMLElement ? anchor(at).getBoundingClientRect() : new DOMRect(at.x, at.y, 0, 0);
      const { top, bottom } = trigger && selbar.contains(trigger) ? selbar.getBoundingClientRect() : r, gap = trigger ? 4 : 0;
      return [Math.max(8, Math.min(innerWidth - w - 8, alignRight ? r.right - w : r.left)),
        bottom + gap + h <= innerHeight - 8 ? bottom + gap : top - gap - h > 8 ? top - gap - h : Math.max(8, innerHeight - 8 - h)];
    };
    /** Écrit les rangées ; `back` ramène au menu dont elles ont pris la place. */
    const fill = (rows: Item[], from = "", back?: () => void) => {
      const inside = m.contains(document.activeElement);
      const lined = rows.some((it) => it.icon);
      m.replaceChildren();
      if (back) m.appendChild(button({ label: from }, " mi-back", `<span class="mi-l">${ic("left", 14)}<span>${esc(from)}</span></span>`, back));
      // Venu d'une rangée du même nom, un menu ne répète pas son titre.
      for (const it of back && rows[0]?.head && rows[0].label === from ? rows.slice(1) : rows) {
        if (it.sep) { const s = document.createElement("div"); s.className = "mi-sep"; m.appendChild(s); continue; }
        if (it.head) { const h = document.createElement("div"); h.className = "mi-head"; h.textContent = it.label; m.appendChild(h); continue; }
        if (it.row) {
          const r = document.createElement("div");
          r.className = `mi-row${it.grid ? ` ${it.grid}` : ""}`;
          r.setAttribute("role", "group");
          r.setAttribute("aria-label", it.label);
          for (const x of it.row) {
            if (x.sep) { const v = document.createElement("i"); v.className = "mi-vsep"; r.appendChild(v); continue; }
            const b = button(x, ` mi-cell${x.on ? " cur" : ""}`, x.html || "", () => { closeMenu(); x.run?.(); });
            // Une case se choisit (une couleur) ou pose quelque chose (une structure d'équation).
            if (x.on !== undefined) { b.setAttribute("role", "menuitemradio"); b.setAttribute("aria-checked", String(x.on)); }
            b.setAttribute("aria-label", x.label);
            b.title = x.label;
            r.appendChild(b);
          }
          m.appendChild(r);
          it.make?.(r);
          continue;
        }
        const text = it.html || `<span>${esc(it.label)}</span>`;
        const b = button(it, "", `${lined ? `<span class="mi-l${it.icon ? "" : " pad"}">${it.icon || ""}${text}</span>` : text}${it.key ? hint(keys(it.key)) : ""}${it.sub ? ic("right", 14) : it.on ? ICON.check : ""}`,
          it.sub ? () => fill(it.sub!(), it.label, () => { fill(rows, from, back); if (m.contains(document.activeElement)) menuItems().find((x) => x.dataset.sub === it.label)?.focus({ preventScroll: true }); })
            : () => { closeMenu(); it.run?.(); });
        if (it.on) b.setAttribute("aria-current", "true");
        if (it.sub) { b.dataset.sub = it.label; b.setAttribute("aria-haspopup", "menu"); }
        m.appendChild(b);
      }
      if (!m.isConnected) document.body.appendChild(m);
      const [left, top] = spot(m.offsetWidth, m.offsetHeight);
      m.style.top = `${top}px`;
      m.style.left = `${left}px`;
      m.scrollTop = 0;
      if (inside) m.querySelector<HTMLElement>(".mi:not(.mi-back):not(:disabled)")?.focus({ preventScroll: true });
    };
    fill(items);
    requestAnimationFrame(() => m.classList.add("show"));
    if (trigger) anchor(trigger).classList.add("open");
    trigger?.setAttribute("aria-haspopup", "menu");
    trigger?.setAttribute("aria-expanded", "true");
    openMenu = m;
    openTrigger = trigger;
    const had = document.activeElement as HTMLElement | null;
    menuBack = had && had !== document.body && had !== trigger ? had : null;
    if (had === paper) leaveSel();
    if (keyboardLast) menuItems()[0]?.focus({ preventScroll: true });
  }
  const menuItems = () => Array.from(openMenu?.querySelectorAll<HTMLButtonElement>(".mi:not(:disabled)") || []);
  /** La rangée du dessous (1) ou du dessus (-1) ; d'une grille, la case la plus proche ; au bout, on fait le tour. */
  function nearRow(from: HTMLElement | undefined, way: 1 | -1): HTMLButtonElement | undefined {
    const l = menuItems(), end = way > 0 ? l[0] : l[l.length - 1];
    if (!from) return end;
    const r = from.getBoundingClientRect(), mid = from.closest(".mi-row") ? (r.left + r.right) / 2 : r.left;
    let best = end, far = Infinity;
    for (const x of l) {
      const q = x.getBoundingClientRect(), gap = way > 0 ? q.top - r.bottom : r.top - q.bottom;
      const d = gap * 1e4 + Math.max(0, q.left - mid, mid - q.right);
      if (gap > -1 && d < far) { far = d; best = x; }
    }
    return best;
  }
  // Menu ouvert : flèches, Début et Fin y entrent, même quand le clavier est
  // resté dans la page ; Tab le ferme, et une touche de frappe le ferme puis
  // s'écrit dans la page. Échap est traité plus bas.
  document.addEventListener("keydown", (e) => {
    if (!openMenu || e.metaKey || e.ctrlKey || e.altKey) return;
    const l = menuItems();
    const k = l.indexOf(document.activeElement as HTMLButtonElement);
    const cell = l[k]?.closest(".mi-row");
    let to: HTMLElement | null | undefined = null;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") to = nearRow(l[k], e.key === "ArrowDown" ? 1 : -1);
    else if (e.key === "Home" || e.key === "End") to = l[e.key === "End" ? l.length - 1 : 0];
    else if (cell && (e.key === "ArrowRight" || e.key === "ArrowLeft")) to = l[k + (e.key === "ArrowRight" ? 1 : -1)] || l[k];
    if (to) { e.preventDefault(); e.stopPropagation(); to.focus({ preventScroll: true }); to.scrollIntoView({ block: "nearest" }); return; }
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      // À droite, le menu suivant ; à gauche, on en revient.
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "ArrowLeft") openMenu.querySelector<HTMLElement>(".mi-back")?.click();
      else if (l[k]?.dataset.sub) l[k].click();
      return;
    }
    if (e.key === "Tab" || (k < 0 && e.key === "Enter")) { e.preventDefault(); e.stopPropagation(); closeMenu(true); }
    else if (k < 0 && (e.key.length === 1 || e.key === "Backspace" || e.key === "Delete")) closeMenu();
    else if (k >= 0 && e.key.length === 1 && e.key !== " ") {
      // Une lettre mène à la rangée suivante qui commence par elle.
      const c = plainText(e.key), hit = [...l.slice(k + 1), ...l.slice(0, k)].find((x) => plainText(x.textContent || "").startsWith(c));
      e.preventDefault();
      hit?.focus({ preventScroll: true });
      hit?.scrollIntoView({ block: "nearest" });
    }
  }, true);
  // Le second clic d'un double-clic sur une rangée peut tomber à côté du menu
  // qui l'a remplacée : il ne le ferme pas, et la page ne le reçoit pas.
  for (const kind of ["mousedown", "click", "dblclick"] as const) window.addEventListener(kind, (e) => {
    const t = e.target as Node;
    if (!openMenu || e.button || e.detail < 2 || openMenu.contains(t) || openTrigger?.contains(t)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);
  /** Sans accent ni majuscule. */
  const plainText = (s: string) => s.trim().normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  document.addEventListener("mousedown", (e) => {
    const t = e.target as Node, bar = selbar.contains(t);
    if (openMenu ? !openMenu.contains(t) && !(openTrigger && openTrigger.contains(t)) : !bar) { if (openMenu) closeMenu(false, bar); else unstack(); }
  });
  // À l'ouverture et dans l'Original, qui ne s'édite pas, rien n'a le curseur :
  // les touches de lecture défilent quand même la page. Depuis un bouton de la
  // barre aussi, sauf Espace et les flèches, qui sont à lui.
  document.addEventListener("keydown", (e) => {
    const t = e.target as Element | null;
    if (!model || openMenu || e.defaultPrevented || e.altKey || e.isComposing) return;
    const free = !t || t === document.body || t === document.documentElement;
    if (!free && !t!.closest(".bar button, #foot button")) return;
    const h = scroller.clientHeight * 0.9, end = scroller.scrollHeight;
    let by = 0;
    if (e.metaKey || e.ctrlKey) by = e.key === "Home" || (free && e.key === "ArrowUp") ? -end : e.key === "End" || (free && e.key === "ArrowDown") ? end : 0;
    else if (e.key === "PageDown" || e.key === "PageUp") by = e.key === "PageDown" ? h : -h;
    else if (e.key === "Home" || e.key === "End") by = e.key === "End" ? end : -end;
    else if (free && e.key === " ") by = e.shiftKey ? -h : h;
    else if (free && (e.key === "ArrowDown" || e.key === "ArrowUp")) by = e.key === "ArrowDown" ? 40 : -40;
    if (!by) return;
    e.preventDefault();
    scroller.scrollTop += by;
  });
  // ⌘Z hors de la page (après un geste dans la marge : suppression d'un
  // message, ruban…) : annule aussi, sauf dans un champ qui a son propre retour.
  document.addEventListener("keydown", (e) => {
    if (!(e.metaKey || e.ctrlKey) || e.altKey || e.key.toLowerCase() !== "z" || e.defaultPrevented) return;
    const t = e.target as HTMLElement | null;
    if (t && (t.closest("textarea, input, [contenteditable]") || paper.contains(t))) return;
    e.preventDefault();
    void undo(e.shiftKey);
  });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    // Un seul appui ferme une seule chose : le menu d'abord.
    if (openMenu) { e.preventDefault(); closeMenu(true); return; }
    hidePop();
  });

  // ---------------------------------------------------------- barres
  // Deux rangées (choix de Thierry, 2026-12-22, d'après le ruban de
  // wordcraft) : en haut le document et sa révision, en bas toute la mise en
  // forme. Ce qui ne tient plus passe dans « … », au bout de la seconde : la
  // classe `farN` dit à quel palier un outil s'y range (voir `fold`).
  const fmtbar = $("fmtbar");
  const chev = `<span class="chev">${ic("down", 10)}</span>`;
  /** Un bouton et son menu : la première moitié refait le dernier choix. */
  const duo = (id: string, far: string, name: string, icon: string, menu: string) =>
    `<span class="duo ${far}"><button class="ib" id="${id}" aria-label="${name}" data-tooltip="${name}">${icon}</button><button class="ib" id="${id}Menu" aria-label="${menu}" aria-haspopup="menu" data-tooltip="${menu}">${chev}</button></span>`;
  /** Un outil qui n'est qu'un menu. */
  const drop = (id: string, far: string, name: string, icon: string) =>
    `<button class="ib drop ${far}" id="${id}" aria-label="${name}" aria-haspopup="menu" data-tooltip="${name}">${icon}${chev}</button>`;
  /** Un dessin souligné de la couleur que pose le bouton. */
  const inked = (icon: string) => `<span class="ic">${icon}<i class="tint"></i></span>`;
  // Les outils que la barre et la capsule d'un passage ont en commun : les
  // mêmes dessins, les mêmes noms, les mêmes menus.
  const GIS = `<button class="ib" data-run="b" aria-label="Gras" data-tooltip="Gras (⌘B)"><span class="g">G</span></button>
    <button class="ib" data-run="i" aria-label="Italique" data-tooltip="Italique (⌘I)"><span class="g i">I</span></button>
    <button class="ib" data-run="u" aria-label="Souligné" data-tooltip="Souligné (⌘U)"><span class="g u">S</span></button>`;
  const colors = (id: string, far: string) => `${duo(`${id}Ink`, far, "Couleur du texte", inked(ic("ink")), "Choisir la couleur du texte")}
    ${duo(`${id}Mark`, far, "Surlignage", inked(ic("marker")), "Choisir la couleur du surlignage")}`;
  fmtbar.innerHTML = `<div class="bar bar1">
    <button class="ib on" id="btnNav" aria-label="Plan et commentaires" aria-pressed="true" data-tooltip="Plan et commentaires">${ic("plan")}</button>
    <span class="vs far6"></span>
    <button class="ib far5" id="btnUndo" aria-label="Annuler" data-tooltip="Annuler (⌘Z)">${ic("undo")}</button>
    <button class="ib far5" id="btnRedo" aria-label="Rétablir" data-tooltip="Rétablir (⇧⌘Z)">${ic("redo")}</button>
    <span class="vs far5"></span>
    <button class="dd" id="ddView" aria-haspopup="menu" data-tooltip="Affichage"><span class="alt">${ic("eye")}</span><span>Révision</span>${ic("down", 12)}</button>
    <span class="vs far6"></span>
    <button class="ib" id="navPrev" aria-label="Précédente" data-tooltip="Précédente (⌥⌘↑)">${ic("up")}</button>
    <button class="cnt" id="revMenu" aria-haspopup="menu" data-tooltip="Parcourir, trier, tout accepter, versions"></button>
    <button class="ib" id="navNext" aria-label="Suivante" data-tooltip="Suivante (⌥⌘↓)">${ic("down")}</button>
    <span class="cap" role="group" aria-label="Décider"><button class="ib" id="btnReject" aria-label="Refuser la modification" data-tooltip="Refuser la modification en cours (⌥⌘⌫)">${ic("x")}</button><button class="ib" id="btnAccept" aria-label="Accepter la modification" data-tooltip="Accepter la modification en cours (⌥⌘↩)">${ic("check")}</button></span>
    <span class="sp"></span>
    <button class="ib far2" id="btnFind" aria-label="Rechercher" data-tooltip="Rechercher et remplacer (⌘F)">${ic("search")}</button>
    <span class="vs far2"></span>
    <button class="ib far3" id="btnComment" aria-label="Commenter" data-tooltip="Commenter la sélection (⌥⌘A)">${ic("msgPlus")}</button>
    <button class="track far7 on" id="btnTrack" aria-label="Suivi" aria-pressed="true" data-tooltip="Suivi des modifications : chaque retouche reste visible dans Word (⇧⌘E)"><span class="sw"><i></i></span><span class="far1">Suivi</span></button>
    <button class="ib far4" id="btnVer" aria-label="Versions" aria-pressed="false" data-tooltip="Versions du document">${ic("hist")}</button>
    <button class="ib lanebtn" id="btnLane" aria-label="Marge de révision" aria-pressed="false" data-tooltip="Afficher la marge (⇧⌘M)">${ic("note")}<span class="n" id="laneN"></span></button>
  </div><div class="bar bar2">
    <button class="dd w-style" id="ddStyle" aria-haspopup="menu" data-tooltip="Style du paragraphe"><span>Normal</span>${ic("down", 12)}</button>
    <button class="dd w-font far3" id="ddFont" aria-haspopup="menu" data-tooltip="Police"><span></span>${ic("down", 12)}</button>
    <button class="dd w-size far4" id="ddSize" aria-haspopup="menu" data-tooltip="Taille"><span></span>${ic("down", 12)}</button>
    <span class="vs"></span>
    ${GIS}
    <button class="ib chev-only" id="btnMore" aria-label="Autres mises en forme" aria-haspopup="menu" data-tooltip="Barré, exposant, indice">${chev}</button>
    <button class="ib far4" id="btnBrush" aria-label="Reproduire la mise en forme" aria-pressed="false" data-tooltip="Reproduire la mise en forme ; deux clics pour la garder (⌥⌘C)">${ic("brush")}</button>
    <span class="vs far6"></span>
    ${colors("btn", "far6")}
    <span class="vs far7"></span>
    ${duo("btnBullets", "far7", "Liste à puces", ic("bullets"), "Choisir une puce")}
    ${duo("btnNumbers", "far7", "Liste numérotée", ic("numbers"), "Choisir une numérotation")}
    <button class="ib far2" id="btnOutdent" aria-label="Diminuer le retrait" data-tooltip="Diminuer le retrait">${ic("outdent")}</button>
    <button class="ib far2" id="btnIndent" aria-label="Augmenter le retrait" data-tooltip="Augmenter le retrait">${ic("indent")}</button>
    <span class="vs far5"></span>
    ${drop("btnAlign", "far5", "Alignement", `<span class="ic">${ic("alLeft")}</span>`)}
    ${drop("btnLine", "far5", "Interligne et espacement", ic("leading"))}
    <span class="vs far8"></span>
    ${drop("btnInsert", "far8", "Insérer", ic("plus"))}
    <button class="dd far8" id="ddPage" aria-label="Page" aria-haspopup="menu" data-tooltip="Orientation, marges, saut de page"><span>Page</span>${ic("down", 12)}</button>
    <button class="ib far2" id="btnMarks" aria-label="Marques de mise en forme" aria-pressed="false" data-tooltip="Marques de mise en forme : espaces, tabulations, sauts, fins de paragraphe (${MARKS_KEYS})">${ic("pilcrow")}</button>
    <span class="vs tbl"></span>
    <button class="dd tbl" id="ddTable" aria-label="Tableau" aria-haspopup="menu" data-tooltip="Lignes et colonnes du tableau"><span class="alt">${ic("table")}</span><span>Tableau</span>${ic("down", 12)}</button>
    <button class="ib" id="btnOver" aria-label="Autres outils" aria-haspopup="menu" data-tooltip="Ce qui ne tient pas dans la barre">${ic("more")}</button>
  </div>`;
  const [row1, row2] = Array.from(fmtbar.children) as HTMLElement[];
  // La capsule d'un passage choisi (et du clic droit) : la note d'abord, comme
  // dans les autres documents, puis ce qu'on fait le plus souvent à un passage
  // sans aller à la barre, et « ⋯ ». Le style du paragraphe reste dans la barre.
  // Un volet étroit n'en garde que l'essentiel (`cp-w`).
  const selbar = $("selbar");
  selbar.setAttribute("role", "toolbar");
  selbar.setAttribute("aria-label", "Passage choisi");
  selbar.innerHTML = `<button class="ib cp-p" id="cpNote" aria-label="Annoter" data-tooltip="Annoter">${ic("note")}</button><span class="vs cp-f cp-p"></span>
    <span class="cp-g cp-f">${GIS}</span><span class="cp-g cp-f cp-w">${colors("cp", "")}</span><span class="vs cp-f cp-p"></span>
    <button class="ib cp-p" id="cpMore" aria-label="Autres actions" aria-haspopup="menu" data-tooltip="Question rapide, joindre au chat">${ic("more")}</button>`;
  /** `go` reçoit le bouton, sous lequel s'ouvre son menu. Une équation
   *  ouverte se termine d'abord : le menu parle du curseur de la page. */
  const tool = (id: string, go: (at: HTMLElement) => void) => $(id).addEventListener("click", () => { if (Equation.finish("away")) go($(id)); });
  for (const el of [fmtbar, selbar]) {
    // Ni l'une ni l'autre ne prend le clavier : la sélection reste dans la page.
    el.addEventListener("mousedown", (e) => e.preventDefault());
    el.querySelectorAll<HTMLElement>("[data-run]").forEach((b) => b.addEventListener("click", () => toggleRun(b.dataset.run!)));
  }
  showSigns();
  tool("btnMarks", toggleSigns);
  tool("btnUndo", () => undo(false));
  tool("btnRedo", () => undo(true));
  tool("btnComment", () => askComment());
  tool("btnTrack", () => {
    tracked = !tracked;
    $("btnTrack").classList.toggle("on", tracked);
    $("btnTrack").setAttribute("aria-pressed", String(tracked));
    status(tracked ? "Suivi activé : tes retouches sont signées" : "Suivi désactivé : tes retouches s'écrivent sans trace");
  });

  // ---- styles, polices, tailles
  // Word range ses styles intégrés sous un nom anglais (« heading 1 ») et
  // les affiche traduits : on fait pareil.
  const BUILTIN: Record<string, string> = {
    "normal": "Normal", "title": "Titre", "subtitle": "Sous-titre", "caption": "Légende", "quote": "Citation",
    "intense quote": "Citation intense", "list paragraph": "Paragraphe de liste", "list bullet": "Liste à puces",
    "list number": "Liste numérotée", "no spacing": "Sans interligne", "bibliography": "Bibliographie",
    "toc heading": "En-tête de table des matières", "footnote text": "Note de bas de page", "endnote text": "Note de fin",
    "annotation text": "Commentaire", "header": "En-tête", "footer": "Pied de page", "block text": "Normal (retrait)",
  };
  function styleLabel(name: string): string {
    const k = name.toLowerCase();
    const h = k.match(/^heading (\d)$/);
    if (h) return `Titre ${h[1]}`;
    const toc = k.match(/^toc (\d)$/);
    if (toc) return `TM ${toc[1]}`;
    return BUILTIN[k] || name;
  }
  /** Styles de service que Word ne propose pas non plus dans sa galerie. */
  const HIDDEN_STYLES = /^(annotation (text|subject|reference)|footnote (text|reference)|endnote (text|reference)|header|footer|balloon text|page number|line number|hyperlink|followedhyperlink|toc \d|table of figures|default paragraph font|no list|normal table|table grid|placeholder text)$/i;
  /** Une police du document, dans un attribut `style`. */
  const family = (f?: string) => (f ? `font-family:'${f.replace(/['"\\<>&;]/g, "")}',var(--ui-font);` : "");
  /** Un style, écrit comme il est dans le document : sa police, sa taille
   *  (bornée au menu), sa couleur, son numéro. */
  function styleRow(s: Style, cur: string | null): Item {
    const l = s.look || {}, name = styleLabel(s.name), ink = l.color && !blackish(l.color) ? l.color : "";
    const px = Math.max(12, Math.min(18, Math.round((l.size || 11) * 1.25)));
    const css = `${family(l.font)}font-size:${px}px;font-weight:${l.b ? 600 : 400};${l.i ? "font-style:italic;" : ""}${ink ? `--ink:#${ink};` : ""}`;
    return {
      label: name, on: s.id === cur, run: () => applyPara({ style: s.id }),
      html: `<span class="mi-look${ink ? " tinted" : ""}${l.caps ? " caps" : ""}${(l.left || 0) + (l.first || 0) > 0 ? " in" : ""}" style="${css}">${s.num ? `<i>${esc(s.num)}</i>` : ""}${esc(name)}</span>`,
    };
  }
  /** Le style d'un paragraphe ; sans nom dans le document, « Normal ». */
  const styleOf = ({ style = "Normal" }: Para): Style => model!.styles.find((s) => s.id === style) || { id: style, name: style };
  /** Les styles du document : Normal, les titres, puis les autres comme ils
   *  viennent. Peu d'inemployés : ils suivent. Sinon les premiers titres et le
   *  prochain niveau restent à un clic, et la liste entière à deux. */
  function styleItems(): Item[] {
    const cur = common()?.style ?? null, seen = new Set(["Normal"]);
    const known = (model?.styles || []).filter((s) => s.id === cur || !HIDDEN_STYLES.test(s.name));
    for (const p of model?.paragraphs || []) if (p.style) seen.add(p.style);
    const rank = Array.from(seen);
    const here = known.filter((s) => seen.has(s.id)).sort((a, b) =>
      Number(b.id === "Normal") - Number(a.id === "Normal") || (a.heading ?? 99) - (b.heading ?? 99) || rank.indexOf(a.id) - rank.indexOf(b.id));
    const rest = known.filter((s) => !seen.has(s.id)), deep = Math.max(1, ...here.map((s) => s.heading || 0)) + 1;
    const next = rest.length > 4 ? rest.filter((s) => s.heading && s.heading <= deep) : rest;
    const sel = readSel(), mine = sel && styleOf(model!.paragraphs[sel.a.idx]), name = mine && clip(styleLabel(mine.name), 24);
    return [
      { label: "Dans ce document", head: true },
      ...here.map((s) => styleRow(s, cur)),
      ...(rest.length ? [{ label: "", sep: true }] : []),
      ...next.map((s) => styleRow(s, cur)),
      ...(rest.length > next.length ? [{ label: "Tous les styles…", sub: () => known.map((s) => styleRow(s, cur)) }] : []),
      ...(mine ? [{ label: "", sep: true }, { label: `Modifier « ${name} »…`, run: () => askStyle(mine.id) }, { label: `« ${name} » prend l'allure d'ici`, run: adoptLook }] : []),
    ];
  }
  const FONTS = ["Times New Roman", "Calibri", "Cambria", "Arial", "Helvetica", "Georgia", "Garamond", "Palatino"];
  const SIZES = [8, 9, 10, 10.5, 11, 12, 14, 16, 18, 20, 24, 28, 36];
  // Police, taille et couleur : la barre les pose au passage choisi, la fenêtre
  // d'un style au style (`cur` : ce qu'il a, `pick` : ce qu'on y met).
  /** Les polices du document, de la plus employée à la moins, puis les usuelles. */
  function fontItems(cur = currentFace()?.font, pick = (font: string) => applyRun({ font })): Item[] {
    const much = new Map<string, number>();
    for (const p of model?.paragraphs || []) for (const g of p.segments) {
      const f = g.font || p.look?.font;
      if (f && g.text) much.set(f, (much.get(f) || 0) + g.text.length);
    }
    const here = Array.from(much).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([f]) => f);
    if (cur && !here.includes(cur)) here.push(cur);
    const row = (f: string): Item => ({ label: f, html: `<span style="${family(f)}">${esc(f)}</span>`, on: f === cur, run: () => pick(f) });
    return [{ label: "Dans ce document", head: true }, ...here.map(row), { label: "", sep: true }, ...FONTS.filter((f) => !here.includes(f)).map(row)];
  }
  /** Un nombre comme on l'écrit ici : 10,5. */
  const frNum = (n: number, least = 0) => n.toLocaleString("fr-CA", { minimumFractionDigits: least, maximumFractionDigits: 2 });
  /** Les valeurs offertes, plus celle qu'on voit si elle n'y est pas. */
  const withNow = (list: number[], now?: number | null) => (now && !list.some((n) => Math.abs(n - now) < 0.005) ? [...list, now].sort((a, b) => a - b) : list);
  function sizeItems(cur = currentFace()?.size, pick = (size: number) => applyRun({ size })): Item[] {
    return withNow(SIZES, cur).map((n) => ({ label: frNum(n), on: n === cur, run: () => pick(n) }));
  }
  function moreItems(): Item[] {
    const face = currentFace();
    return [
      { label: "Barré", icon: ic("strike", 14), on: !!face?.strike, run: () => toggleRun("strike") },
      { label: "Exposant", icon: ic("sup", 14), on: !!face?.sup, run: () => toggleRun("sup") },
      { label: "Indice", icon: ic("sub", 14), on: !!face?.sub, run: () => toggleRun("sub") },
      { label: "", sep: true },
      { label: "Effacer la mise en forme", icon: ic("plain", 14), run: () => applyRun({ plain: true }) },
    ];
  }
  tool("ddStyle", (at) => showMenu(at, styleItems(), false, 248));
  tool("ddFont", (at) => showMenu(at, fontItems()));
  tool("ddSize", (at) => showMenu(at, sizeItems(), false, 88));
  tool("btnMore", (at) => showMenu(at, moreItems()));

  // ---- couleurs
  const INKS: [string, string][] = [["000000", "Noir"], ["6B6B66", "Gris"], ["B3261E", "Rouge"], ["B06A1F", "Orangé"], ["8A7416", "Ocre"], ["3F7D4F", "Vert"], ["2F62A8", "Bleu"], ["7A55A8", "Violet"]];
  const MARKS: [string, string][] = [["yellow", "Jaune"], ["green", "Vert"], ["cyan", "Bleu"], ["magenta", "Rose"], ["darkYellow", "Ocre"], ["darkCyan", "Sarcelle"], ["darkMagenta", "Violet"], ["lightGray", "Gris"]];
  /** Une teinte de surlignage, franche : sur la page, elle est posée à 40 %. */
  const markTint = (name: string) => (HIGHLIGHT[name] || name).replace(/,\.40\)$/, ",1)").replace(/ 40%, transparent\)$/, ", transparent 30%)");
  /** Dernières couleurs choisies : ce que refont les deux boutons. */
  let lastInk = "B3261E", lastMark = "yellow";
  /** Les couleurs que le document emploie déjà, de la plus fréquente à la moins. */
  function inUse(of: (g: Seg, p: Para) => string | undefined): string[] {
    const n = new Map<string, number>();
    for (const p of model?.paragraphs || []) for (const g of p.segments) {
      const c = g.text && of(g, p);
      if (c) n.set(c, (n.get(c) || 0) + g.text.length);
    }
    return Array.from(n).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([c]) => c);
  }
  const swatch = (color: string) => `<i style="--c:${color}"></i>`;
  function inkIn(color: string) {
    applyRun({ color });
    if (color !== "auto") { lastInk = color; tintBar(); }
  }
  function inkItems(cur = currentFace()?.color, pick?: (color: string) => void): Item[] {
    const put = pick || inkIn, cell = (c: string, name = `#${c}`): Item => ({ label: name, html: swatch(`#${c}`), on: cur === c, run: () => put(c) });
    const here = inUse((g, p) => { const c = g.color || p.look?.color; return c && !blackish(c) ? c : undefined; });
    return [
      { label: "Couleur du texte", head: true },
      { label: "Automatique", on: cur === "auto", run: () => put("auto") },
      { label: "Palette", grid: "pal", row: INKS.map(([c, name]) => cell(c, name)) },
      ...(here.length ? [{ label: "Dans ce document", head: true }, { label: "Dans ce document", grid: "pal", row: here.map((c) => cell(c)) }] : []),
      { label: "", sep: true },
      { label: "Autre couleur…", run: () => otherInk(pick) },
    ];
  }
  /** Le nuancier du système, pour une couleur qui n'est pas dans le menu. */
  const inkWell = document.createElement("input");
  inkWell.type = "color";
  inkWell.id = "inkWell";
  inkWell.tabIndex = -1;
  inkWell.setAttribute("aria-label", "Autre couleur du texte");
  document.body.appendChild(inkWell);
  let inkFor: Sel | null = null, inkTo: ((color: string) => void) | undefined, inkWait = 0;
  function otherInk(pick?: (color: string) => void) {
    inkFor = pick ? null : readSel();
    inkTo = pick;
    const at = lastTrigger?.getBoundingClientRect();
    if (at) { inkWell.style.left = `${at.left}px`; inkWell.style.top = `${at.bottom}px`; }
    inkWell.value = `#${lastInk.toLowerCase()}`;
    inkWell.click();
  }
  // Le nuancier parle à chaque nuance essayée : on pose celle où l'on s'arrête.
  inkWell.addEventListener("input", () => {
    clearTimeout(inkWait);
    inkWait = window.setTimeout(() => {
      if (inkFor && !readSel()) setCaret(inkFor.a, collapsed(inkFor) ? undefined : inkFor.b);
      (inkTo || inkIn)(inkWell.value.slice(1).toUpperCase());
    }, 250);
  });
  function markIn(highlight: string) {
    applyRun({ highlight });
    if (highlight !== "none") { lastMark = highlight; tintBar(); }
  }
  function markItems(): Item[] {
    const cur = currentFace()?.highlight;
    const cell = (c: string, name: string): Item => ({ label: name, html: swatch(markTint(c)), on: cur === c, run: () => markIn(c) });
    const here = inUse((g) => (g.highlight && g.highlight !== "none" && !MARKS.some(([c]) => c === g.highlight) ? g.highlight : undefined));
    return [
      { label: "Surlignage", head: true },
      { label: "Aucun", on: cur === "none", run: () => markIn("none") },
      { label: "Palette", grid: "pal sq", row: MARKS.map(([c, name]) => cell(c, name)) },
      ...(here.length ? [{ label: "Dans ce document", head: true }, { label: "Dans ce document", grid: "pal sq", row: here.map((c) => cell(c, c)) }] : []),
    ];
  }
  /** Le trait sous la lettre et le surligneur : la couleur qu'ils posent. */
  function tintBar() {
    const tint = (id: string, c: string) => ($(id).querySelector(".tint") as HTMLElement).style.setProperty("--c", c);
    for (const at of ["btn", "cp"]) {
      tint(`${at}Ink`, blackish(lastInk) ? "var(--text-primary)" : `#${lastInk}`);
      tint(`${at}Mark`, markTint(lastMark));
    }
  }
  tintBar();
  for (const at of ["btn", "cp"]) {
    tool(`${at}Ink`, () => inkIn(lastInk));
    tool(`${at}InkMenu`, (b) => showMenu(b, inkItems(), false, 224));
    // Comme dans Word : le même surlignage, posé deux fois, s'en va.
    tool(`${at}Mark`, () => markIn(currentFace()?.highlight === lastMark ? "none" : lastMark));
    tool(`${at}MarkMenu`, (b) => showMenu(b, markItems(), false, 224));
  }

  // ---- listes et paragraphes
  /** Les formats de liste, montrés par leurs trois premières lignes. */
  const TILES: Record<string, [string, string, string, string, number?]> = {
    disc: ["Puces rondes", "•", "•", "•"], circle: ["Cercles", "◦", "◦", "◦"], square: ["Carrés", "▪", "▪", "▪"],
    dash: ["Tirets", "–", "–", "–"], mixed: ["Puces à plusieurs niveaux", "•", "–", "•", 6],
    decimal: ["1, 2, 3", "1.", "2.", "3."], letter: ["a, b, c", "a.", "b.", "c."], roman: ["i, ii, iii", "i.", "ii.", "iii."],
    outline: ["1, a, i", "1.", "a.", "i.", 6], legal: ["1, 1.1, 1.1.1", "1", "1.1", "1.1.1", 6],
  };
  /** Dernier format choisi de chaque sorte : le bouton le refait. */
  const lastList = { bullet: "", number: "" };
  function listFormat(format: string) {
    if (waits(() => listFormat(format))) return;
    const sel = pageSel();
    if (!sel) return;
    lastList[/^(disc|circle|square|dash|mixed)$/.test(format) ? "bullet" : "number"] = format;
    // Au curseur : toute la liste. Sur une sélection : ce qu'elle touche.
    structural(async () => { await sendOp({ op: "list_format", paragraphs: refsFor(model!, parasOf(sel)), format, all: collapsed(sel) }, samePlace(sel)); });
  }
  function listButton(bullet: boolean) {
    if (waits(() => listButton(bullet))) return;
    const format = lastList[bullet ? "bullet" : "number"];
    if (format && !allInList(bullet)) listFormat(format); else toggleList(bullet);
  }
  function tiles(name: string, ...formats: string[]): Item {
    const num = currentPara()?.num, now = num && !num.styled ? num.scheme || num.format : "";
    return {
      label: name, grid: "tiles",
      row: formats.map((f) => {
        const [label, ...rest] = TILES[f], step = typeof rest[3] === "number" ? rest[3] : 0;
        return { label, on: f === now, run: () => listFormat(f), html: rest.slice(0, 3).map((m, k) => `<u style="padding-left:${k * step}px"><em>${m}</em></u>`).join("") };
      }),
    };
  }
  const bulletItems = (): Item[] => [{ label: "Puces", head: true }, tiles("Puces", "disc", "circle", "square", "dash", "mixed")];
  /** Les numéros de la liste du curseur : repris à 1, ou à la suite de la précédente. */
  function relist(set: "restart" | "continue") {
    if (waits(() => relist(set))) return;
    const sel = pageSel();
    if (sel) setList(set, sel);
  }
  function numberItems(): Item[] {
    const sel = readSel(), num = currentPara()?.num, own = !!num && !num.bullet && !num.styled;
    const before = own && model!.paragraphs.slice(0, sel!.a.idx).some((p) => p.num && !p.num.bullet && !p.num.styled && p.num.id !== num!.id);
    return [
      { label: "Numéros", head: true }, tiles("Numéros", "decimal", "letter", "roman"),
      { label: "Plusieurs niveaux", head: true }, tiles("Plusieurs niveaux", "outline", "legal", "mixed"),
      ...(own ? [
        { label: "", sep: true },
        { label: "Recommencer à 1", run: () => relist("restart") },
        { label: "Continuer la liste précédente", disabled: !before, run: () => relist("continue") },
      ] : []),
    ];
  }
  /** Avance ou recule les paragraphes choisis d'un taquet ; dans une liste, d'un niveau. */
  function indent(by: 1 | -1) {
    if (waits(() => indent(by))) return;
    const sel = pageSel();
    if (sel) structural(async () => { await sendOp({ op: "indent", paragraphs: refsFor(model!, parasOf(sel)), by }, samePlace(sel)); });
  }
  const ALIGN: [string, string, string, string][] = [["left", "Aligner à gauche", ic("alLeft"), "⌘L"], ["center", "Centrer", ic("alCenter"), "⌘E"], ["right", "Aligner à droite", ic("alRight"), "⌘R"], ["both", "Justifier", ic("alBoth"), "⌘J"]];
  function alignItems(): Item[] {
    const f = figFloat(), cur = f ? f.align : common()?.align;
    return ALIGN.map(([a, label, icon, key]) => ({ label, icon, key, on: a === cur, run: () => applyPara({ align: a }) }));
  }
  /** Interligne et espacement, avec les valeurs de wordcraft. */
  function lineItems(): Item[] {
    const c = common();
    return [
      { label: "Interligne", head: true },
      ...withNow([1, 1.15, 1.5, 2, 2.5, 3], c?.line).map((n) => ({ label: frNum(n, 1), on: Math.abs(n - (c?.line ?? 0)) < 0.005, run: () => applyPara({ line: n }) })),
      { label: "", sep: true },
      // Une liste retient l'espace entre ses paragraphes : demandé ici, il se montre.
      c?.before ? { label: "Supprimer l'espace avant le paragraphe", run: () => applyPara({ before: 0 }) } : { label: "Ajouter un espace avant le paragraphe", run: () => applyPara({ before: 12, contextual: false }) },
      c?.after ? { label: "Supprimer l'espace après le paragraphe", run: () => applyPara({ after: 0 }) } : { label: "Ajouter un espace après le paragraphe", run: () => applyPara({ after: 8, contextual: false }) },
      { label: "", sep: true },
      { label: "Paragraphe…", run: () => askPara(lastTrigger) },
    ];
  }

  // -------------------------------------------------- fenêtre « Paragraphe »
  // Conduite reprise de celle de wordcraft (`dialogs/paragraph.rs`, licence
  // MIT) : ce que les paragraphes choisis ont en commun se montre ; ce qui
  // diffère reste vide, et chacun le garde. « Appliquer » n'envoie que ce qui
  // a changé, d'un seul geste.
  type ParaForm = {
    left: number; right: number; kind: "none" | "first" | "hang"; by: number;
    before: number; after: number; rule: "line" | "line_exact" | "line_min"; gap: number;
    contextual: boolean; keep_next: boolean; keep_lines: boolean; page_break_before: boolean; widow: boolean;
  };
  type ParaKey = keyof ParaForm;
  /** Comme dans Word, « Gauche » est la place de la première ligne d'un retrait suspendu. */
  function formOf(p: Para): ParaForm {
    const l = p.look || {}, first = l.first ?? 0, rule = l.line_exact ? "line_exact" : l.line_min ? "line_min" : "line";
    return {
      left: (l.left ?? 0) + Math.min(0, first), right: l.right ?? 0, kind: first > 0 ? "first" : first < 0 ? "hang" : "none", by: Math.abs(first),
      before: l.before ?? 0, after: l.after ?? 0, rule, gap: l[rule] ?? 1,
      contextual: !!l.contextual, keep_next: !!l.keep_next, keep_lines: !!l.keep_lines, page_break_before: !!l.page_break_before, widow: !l.widow_off,
    };
  }
  /** Les réglages que la base écrit pour ce que dit la fenêtre. */
  const propsOf = ({ kind, by, rule, gap, ...f }: ParaForm): Record<string, unknown> =>
    ({ ...f, left: f.left + (kind === "hang" ? by : 0), first: kind === "hang" ? -by : kind === "first" ? by : 0, [rule]: gap });
  const { write, read, step: stepped } = AtelierDocxRuler;

  /** Ce que règle une petite fenêtre : des paragraphes, ou un style. */
  type Form = ParaForm & { align: string };
  type FormKey = keyof Form;
  const field = (key: FormKey, name: string) => `<input data-f="${key}" aria-label="${name}" autocomplete="off" spellcheck="false" placeholder="–">`;
  const two = (group: string, a: [FormKey, string], b: [FormKey, string], cls = "") => `<span class="${cls}">${group}</span><div class="p-two ${cls}">${[a, b].map(([key, name]) => `<label>${name}</label>${field(key, `${name} (${group.toLowerCase()})`)}`).join("")}</div>`;
  /** Un choix, côte à côte : chaque case dit son nom, ou le montre d'un dessin. */
  const seg = (key: string, group: string, choices: [v: string, name: string, icon?: string][], cls = "") => `<div class="p-seg${cls}" role="radiogroup" aria-label="${group}" data-f="${key}">${
    choices.map(([v, name, icon]) => `<button role="radio" data-v="${v}"${icon ? ` aria-label="${name}" data-tooltip="${name}"` : ""}>${icon || name}</button>`).join("")}</div>`;
  const pick = (key: FormKey, group: string, value: [FormKey, string], choices: [string, string][]) => `<span>${group}</span><div class="p-pick">${seg(key, group, choices)}${field(...value)}</div>`;
  const box = (key: FormKey, name: string, cls = "") => `<label class="p-chk ${cls}"><input type="checkbox" data-f="${key}">${name}</label>`;
  const LEADING: Parameters<typeof pick> = ["rule", "Interligne", ["gap", "Valeur de l'interligne"], [["line", "Multiple"], ["line_exact", "Exact"], ["line_min", "Au moins"]]];
  /** Montre la case `v` d'un choix, et y mène le clavier. */
  function showSeg(g: HTMLElement, v: unknown) {
    const l = Array.from(g.children) as HTMLButtonElement[], cur = l.find((b) => b.dataset.v === v);
    for (const b of l) { b.setAttribute("aria-checked", String(b === cur)); b.tabIndex = b === (cur || l[0]) ? 0 : -1; }
  }
  /** Anime un choix : un clic (`hand`), ou les flèches. */
  function wireSeg(g: HTMLElement, choose: (v: string, hand: boolean) => void) {
    g.addEventListener("click", (e) => {
      const b = (e.target as Element).closest<HTMLButtonElement>("button");
      if (b) choose(b.dataset.v!, true);
    });
    g.addEventListener("keydown", (e) => {
      const way = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
      if (!way) return;
      e.preventDefault();
      const l = Array.from(g.querySelectorAll<HTMLButtonElement>("button:enabled")), b = l[(l.indexOf(e.target as HTMLButtonElement) + way + l.length) % l.length];
      choose(b.dataset.v!, false);
      b.focus();
    });
  }
  /** Anime les champs, les choix et les cases de la petite fenêtre. `now` : ce
   *  qu'elle montre ; une clé absente, ce qui diffère d'un paragraphe à
   *  l'autre. `set` reçoit ce qu'on règle, et le met dans `now`. `size` : la
   *  taille du texte, d'où part un interligne en points. */
  function wireForm(now: Partial<Form>, set: (more: Partial<Form>) => void, size = 11) {
    const fields = Array.from(pop.querySelectorAll<HTMLInputElement>("input:not([type])")), keyOf = (el: HTMLElement) => el.dataset.f as FormKey;
    const unit = (key: FormKey): import("./docx_ruler").DocxUnit => (key === "gap" ? now.rule === "line" || !now.rule ? "li" : "pt" : key === "before" || key === "after" ? "pt" : "cm");
    const shown = (key: FormKey) => { const v = now[key]; return typeof v !== "number" || (key === "by" && now.kind === "none") ? "" : write(v, unit(key)); };
    /** Écrit ce que la fenêtre sait, sauf le champ où l'on tape. */
    const paint = (but?: HTMLInputElement) => {
      for (const i of fields) if (i !== but) { i.value = shown(keyOf(i)); i.removeAttribute("aria-invalid"); }
      for (const g of pop.querySelectorAll<HTMLElement>(".p-seg")) showSeg(g, now[keyOf(g)]);
    };
    for (const i of pop.querySelectorAll<HTMLInputElement>("[type=checkbox]")) {
      const key = keyOf(i);
      i.checked = !!now[key];
      i.indeterminate = now[key] === undefined;
      i.addEventListener("change", () => set({ [key]: i.checked }));
    }
    /** Lit un champ ; `false` : il ne se lit pas, ou Word n'en voudrait pas. Vidé, il redit ce qu'il disait. */
    const take = (i: HTMLInputElement): boolean => {
      const key = keyOf(i), text = i.value.trim(), lines = unit(key) === "li";
      if (!text || text === shown(key)) return true;
      const v = read(text, unit(key)) ?? (lines ? read(text, "pt") : null), exact = lines && read(text, "li") === null;
      if (v === null || Math.abs(v) > (lines && !exact ? 132 : 1584) || (unit(key) !== "cm" && v < 0) || (key === "gap" && !v)) return false;
      // Négatif, le retrait de la première ligne est suspendu.
      if (key === "by") set({ kind: v < 0 || now.kind === "hang" ? "hang" : "first", by: Math.abs(v) });
      // Des points dans un interligne multiple : il devient exact. Des lignes, là où les paragraphes diffèrent : il est multiple.
      else if (key === "gap") set({ rule: exact ? "line_exact" : now.rule || "line", gap: v });
      else set({ [key]: v });
      return true;
    };
    /** Le type choisi, avec une valeur d'usage quand il n'en a pas. */
    const choose = (key: FormKey, v: string) => {
      if (key === "kind") set(v === "none" || now.by ? { kind: v as ParaForm["kind"] } : { kind: v as ParaForm["kind"], by: read("1,25", "cm")! });
      else if (key === "rule") {
        const lines = v === "line", had = now.rule && (now.rule === "line") === lines && now.gap;
        set({ rule: v as ParaForm["rule"], gap: had || (lines ? 1 : Math.round(size * 1.2)) });
      } else set({ [key]: v });
      paint();
    };
    for (const g of pop.querySelectorAll<HTMLElement>(".p-seg")) {
      const value = g.nextElementSibling;
      wireSeg(g, (v, hand) => {
        choose(keyOf(g), v);
        // Le type choisi à la souris, on tape sa valeur.
        if (hand && v !== "none" && value instanceof HTMLInputElement) { value.focus(); value.select(); }
      });
    }
    for (const i of fields) {
      i.addEventListener("input", () => i.removeAttribute("aria-invalid"));
      i.addEventListener("change", () => { take(i); paint(); });
      i.addEventListener("keydown", (e) => {
        const way = e.key === "ArrowUp" ? 1 : e.key === "ArrowDown" ? -1 : 0, key = keyOf(i);
        if (!way) return;
        e.preventDefault();
        take(i);
        i.value = write(Math.max(unit(key) === "cm" && key !== "by" ? -Infinity : 0, stepped(Number(now[key]) || 0, unit(key), way)), unit(key));
        take(i);
        paint();
        i.select();
      });
    }
    paint();
    /** Tout se lit ; sinon le premier champ qui ne se lit pas se montre. */
    const ready = () => {
      const bad = fields.find((i) => !take(i));
      if (bad) { bad.setAttribute("aria-invalid", "true"); bad.focus(); bad.select(); }
      return !bad;
    };
    return { fields, paint, take, ready };
  }
  /** Les deux boutons du bas, et Entrée dans un champ. */
  function formFoot(send: () => void) {
    const button = (x: string) => pop.querySelector<HTMLButtonElement>(`[data-x="${x}"]`)!;
    button("send").addEventListener("click", send);
    button("cancel").addEventListener("click", () => hidePop());
    pop.firstElementChild!.addEventListener("keydown", (e) => {
      if ((e as KeyboardEvent).key !== "Enter" || (e as KeyboardEvent).isComposing || (e.target as Element).closest(".c-foot,[data-m],[data-g]")) return;
      e.preventDefault();
      send();
    });
  }
  const foot2 = (send: string) => `<div class="c-foot"><button class="btn p" data-x="cancel">Annuler</button><button class="btn primary" data-x="send">${send}</button></div>`;

  /** Sous le bouton `from`, sinon près des paragraphes choisis. */
  function askPara(from?: HTMLElement | null) {
    if (waits(() => askPara(from))) return;
    const sel = pageSel();
    if (!sel || !model) return;
    const was = model.paragraphs, idxs = parasOf(sel), first = idxs[0], last = idxs[idxs.length - 1];
    const forms = idxs.map((k) => formOf(was[k])), whole: Sel = { a: { idx: first, off: 0 }, b: { idx: last, off: cp(was[last].text) } };
    const on = () => selFrom(was, model!.paragraphs, whole);
    /** Ce que la fenêtre montre ; une clé absente : les paragraphes en diffèrent. */
    const now: Partial<Form> = {};
    const same = (key: ParaKey) => { if (forms.every((f) => f[key] === forms[0][key])) (now as Record<string, unknown>)[key] = forms[0][key]; };
    (["left", "right", "kind", "before", "after", "rule", "contextual", "keep_next", "keep_lines", "page_break_before", "widow"] as const).forEach(same);
    if (now.kind) same("by");
    if (now.rule) same("gap");
    /** Ce qui vient d'être réglé ici. */
    const want: Partial<Form> = {};

    const html = `<div class="p-form">${two("Retraits", ["left", "Gauche"], ["right", "Droite"])}${
      pick("kind", "Première ligne", ["by", "Retrait de la première ligne"], [["none", "Aucun"], ["first", "Retrait"], ["hang", "Suspendu"]])}${
      two("Espacement", ["before", "Avant"], ["after", "Après"], "p-new")}${pick(...LEADING)}${
      box("contextual", "Pas d'espace entre paragraphes du même style")}${box("keep_next", "Garder avec le paragraphe suivant", "p-new")}${
      box("keep_lines", "Garder les lignes ensemble")}${box("page_break_before", "Commencer une nouvelle page")}${
      box("widow", "Éviter les lignes seules en haut ou en bas de page")}</div>${foot2("Appliquer")}`;
    closeMenu();
    hideSelbar();
    if (from?.isConnected) { if (!popUnder(from, html, 392, on)) return; }
    else {
      if (!passBox(whole)?.height) reveal(rangeOf(whole));
      showPopAt(() => passBox(on()), html, 392, on);
    }
    pop.setAttribute("aria-label", "Paragraphe");

    const { fields, ready } = wireForm(now, (more) => { Object.assign(now, more); Object.assign(want, more); }, was[first].look?.size);
    let sent = false;
    formFoot(() => {
      if (sent || !ready()) return;
      if (!Object.keys(want).length) { hidePop(); return; }
      sent = true;
      const end = on().b;
      submitFrom(popSel() || { a: end, b: end }, async () => {
        const { a, b } = on();
        const op = paraOp(Array.from({ length: b.idx - a.idx + 1 }, (_, k) => a.idx + k), (p) => {
          const had = propsOf(formOf(p));
          return Object.fromEntries(Object.entries(propsOf({ ...formOf(p), ...want })).filter(([key, v]) => had[key] !== v));
        });
        if (!op) { hidePop(); return true; }
        return sent = await sendOp(op, () => {
          const back = popSel();
          hidePop(false);
          return back;
        });
      }, () => fields[0].focus());
    });
    fields[0].focus();
    fields[0].select();
  }

  // ---------------------------------------------- fenêtre « Modifier un style »
  // Conduite reprise de celle de wordcraft (`cmd/para/styles.rs`, licence MIT) :
  // un style change une fois, et tout ce qui le porte suit. La page le montre
  // avant qu'on l'enregistre (`trial`) ; Annuler, Échap ou un clic ailleurs la
  // rendent telle qu'elle était.
  type StyleForm = Form & { font?: string; size?: number; b: boolean; i: boolean; u: boolean; color: string };
  /** Combien de paragraphes portent ce style. */
  function stylePlaces({ id, heading }: Style): string {
    const n = model!.paragraphs.filter((p) => (p.style || "Normal") === id).length, what = heading ? "titre" : "paragraphe";
    return n ? `${n.toLocaleString("fr-CA")} ${what}${n > 1 ? "s" : ""}` : "";
  }
  /** `first` : une retouche qu'on règle encore, et qui part avec celle-ci. */
  function askStyle(id: string, first?: Op) {
    if (waits(() => askStyle(id, first))) return;
    if (!model || locked()) return;
    const at = readSel(), s = styleOf({ style: id } as Para), look = s.look || currentPara()?.look || {}, name = esc(styleLabel(s.name)), many = stylePlaces(s);
    const was: StyleForm = { ...formOf({ look } as Para), align: look.align || "left", font: look.font, size: look.size, b: !!look.b, i: !!look.i, u: !!s.u, color: look.color || "auto" };
    const now = { ...was };
    const list = (key: string, group: string) => `<button class="p-list" data-m="${key}" aria-label="${group}" aria-haspopup="menu"><span></span>${ic("down", 12)}</button>`;
    const html = `<div class="p-style" tabindex="-1"><div class="p-title"><span>${name}</span><em>${many ? `S'applique à ${many}` : "Pas encore employé"}</em></div><div class="p-form">
      <span>Police</span><div class="p-pick">${list("font", "Police")}${list("size", "Taille")}</div>
      <span>Caractères</span><div class="p-gis">${GIS.replace(/data-run=/g, "data-g=").replace(/ \(⌘.\)/g, "")}<button class="ib drop" data-m="color" aria-label="Couleur du texte" aria-haspopup="menu" data-tooltip="Couleur du texte">${inked(ic("ink"))}${chev}</button>${
      seg("align", "Alignement", ALIGN.map(([v, label, icon]) => [v, label, icon]), " p-al")}</div>${
      two("Espacement", ["before", "Avant"], ["after", "Après"], "p-new")}${pick(...LEADING)}${box("keep_next", "Garder avec le paragraphe suivant", "p-new")}</div>${foot2("Enregistrer")}</div>`;
    closeMenu();
    hideSelbar();
    // La page garde ce qu'elle montre déjà de la première.
    const held = first ? trial : null;
    if (held) trial = null;
    // À droite de la vue, à la hauteur du curseur : ce qui change se voit à côté.
    const view = scroller.getBoundingClientRect(), from = at && passBox(at), top = Math.max(view.top, Math.min(from?.height ? from.top - 32 : view.top, view.bottom - 320));
    showPopAt(() => new DOMRect(scroller.getBoundingClientRect().right - 408, top, 0, 0), html, 392);
    pop.setAttribute("aria-label", `Modifier « ${styleLabel(s.name)} »`);

    const mine: Trial = { base: held?.base || model, op: first || null, busy: false, again: false, done: false };
    trial = mine;
    if (first && !held) void showTrial();
    /** Ce qui n'est plus comme dans le style, et rien d'autre. */
    const change = (): Op | null => {
      const pick = (keys: (keyof StyleForm)[]) => Object.fromEntries(keys.filter((k) => now[k] !== was[k]).map((k) => [k, now[k]]));
      const para: Props = pick(["align", "before", "after", "keep_next"]), run: Props = pick(["font", "size", "b", "i", "u", "color"]);
      if (now.rule !== was.rule || now.gap !== was.gap) para[now.rule] = now.gap;
      const own: Op | null = Object.keys(para).length || Object.keys(run).length ? { op: "style_set", style: id, para, run } : null;
      return first && own ? { op: "batch", ops: [first, own] } : own || first || null;
    };
    const set = (more: Partial<StyleForm>) => {
      // Le nuancier du système peut parler encore, la fenêtre fermée.
      if (trial !== mine || mine.done) return;
      Object.assign(now, more);
      face();
      mine.op = change();
      void showTrial();
    };
    /** Ce que disent la police, la taille, les lettres et la couleur. */
    const face = () => {
      for (const key of ["font", "size"] as const) {
        const b = pop.querySelector<HTMLElement>(`[data-m="${key}"]`)!, v = key === "font" ? now.font || "–" : now.size ? frNum(now.size) : "–";
        b.firstElementChild!.textContent = v;
        b.setAttribute("aria-label", `${key === "font" ? "Police" : "Taille"} : ${v}`);
      }
      for (const b of pop.querySelectorAll<HTMLElement>("[data-g]")) { const on = !!now[b.dataset.g as "b"]; b.classList.toggle("on", on); b.setAttribute("aria-pressed", String(on)); }
      pop.querySelector<HTMLElement>(".tint")!.style.setProperty("--c", blackish(now.color) ? "var(--text-primary)" : `#${now.color}`);
    };
    const { fields, paint: say, take, ready } = wireForm(now, set, look.size);
    face();
    // Ce qu'on tape se voit dès qu'on s'arrête, sans quitter le champ.
    let typing = 0;
    for (const i of fields) i.addEventListener("input", () => { clearTimeout(typing); typing = window.setTimeout(() => { if (trial === mine && take(i)) say(i); }, 400); });
    for (const b of pop.querySelectorAll<HTMLElement>("[data-g]")) b.addEventListener("click", () => set({ [b.dataset.g!]: !now[b.dataset.g as "b"] }));
    const MENUS: Record<string, () => Item[]> = {
      font: () => fontItems(now.font, (font) => set({ font })), size: () => sizeItems(now.size, (size) => set({ size })), color: () => inkItems(now.color, (color) => set({ color })),
    };
    for (const b of pop.querySelectorAll<HTMLElement>("[data-m]")) b.addEventListener("click", () => showMenu(b, MENUS[b.dataset.m!](), false, b.dataset.m === "size" ? 84 : b.dataset.m === "color" ? 224 : 0));
    formFoot(() => {
      if (mine.done || !ready()) return;
      const op = change();
      if (!op) { hidePop(); return; }
      mine.op = op;
      mine.done = true;
      submitFrom(popSel(), () => sendOp(op, (m) => {
        const back = popSel();
        hidePop(false);
        return back;
      }), () => {
        // Refusé : ce qu'on avait réglé reste là, à renvoyer ou à abandonner.
        mine.done = false;
        trial = mine;
        root.focus();
        void showTrial();
      });
    });
    const root = pop.querySelector<HTMLElement>(".p-style")!;
    root.focus({ preventScroll: true });
  }
  // --------------------------------------------- fenêtre « Style des légendes »
  // Comme dans wordcraft et dans Word, toutes les légendes ont la même allure. La
  // page montre chaque réglage ; « Appliquer » les change toutes d'un seul geste.
  type LookOp = import("./docx_captions").DocxLook;
  /** Sous la légende `idx`, sinon à droite de la vue. */
  function askCaptions(idx?: number) {
    if (waits(() => askCaptions(idx))) return;
    const all = model?.captions;
    if (!all || locked()) return;
    const from = idx === undefined ? null : paraNode(idx)?.getBoundingClientRect(), { sample, JOINTS } = AtelierDocxCaptions, words = model!.words!;
    const now: LookOp = { look: all.look, chapter: all.chapter || null, after: all.after };
    /** Ce qui sépare le chapitre, gardé quand on y revient ; ce qui suit le numéro, si on l'a choisi ici. */
    let joint = all.chapter || ".", chosen = false;
    const html = `<div class="p-style" tabindex="-1"><div class="p-title"><span>Légendes</span><em>${all.count > 1 ? `S'applique aux ${all.count.toLocaleString("fr-CA")} légendes` : "S'applique à la légende"}</em></div><div class="p-form">
      <span>Style</span>${seg("look", "Style des légendes", [["word", "Word"], ["template", "Gabarit du document"]])}
      <span>Numéro</span><div class="p-pick">${seg("chapter", "Numéro", [["", "À la suite"], ["on", "Par chapitre"]])}<button class="p-list" data-m="joint" aria-haspopup="menu"><span></span>${ic("down", 12)}</button></div>
      <span>Puis</span>${seg("after", "Ce qui suit le numéro", [["colon", "Deux-points", " "], ["dot", "Point", " "], ["tab", "Tabulation", " "]])}</div>
      <div class="c-foot"><button class="btn q" data-x="font">Police et taille…</button><button class="btn p" data-x="cancel">Annuler</button><button class="btn primary" data-x="send">Appliquer</button></div></div>`;
    closeMenu();
    const view = scroller.getBoundingClientRect();
    showPopAt(() => from ? new DOMRect(from.left, from.top, 0, from.height) : new DOMRect(scroller.getBoundingClientRect().right - 408, view.top, 0, 0), html, 392);
    pop.setAttribute("aria-label", "Style des légendes");
    const root = pop.querySelector<HTMLElement>(".p-style")!, seat = (key: string) => pop.querySelector<HTMLElement>(`.p-seg[data-f="${key}"]`)!;
    const list = pop.querySelector<HTMLButtonElement>('[data-m="joint"]')!, op = (): Op => ({ op: "caption_style", ...now });

    const mine: Trial = { base: model!, op: op(), busy: false, again: false, done: false };
    trial = mine;
    const face = () => {
      showSeg(seat("look"), now.look);
      showSeg(seat("chapter"), now.chapter ? "on" : "");
      for (const b of Array.from(seat("after").children) as HTMLElement[]) b.textContent = sample({ chapter: now.chapter, after: b.dataset.v as LookOp["after"] }, words);
      showSeg(seat("after"), now.after);
      list.disabled = !now.chapter;
      list.firstElementChild!.textContent = `2${joint}1`;
      list.setAttribute("aria-label", `Entre le chapitre et le numéro : 2${joint}1`);
    };
    const set = (more: Partial<LookOp>) => {
      if (trial !== mine || mine.done) return;
      Object.assign(now, more);
      face();
      mine.op = op();
      void showTrial();
    };
    /** Un choix que ce document ne permet pas, et pourquoi. */
    const shut = (key: string, v: string, why: string) => {
      pop.querySelector<HTMLButtonElement>(`.p-seg[data-f="${key}"] [data-v="${v}"]`)!.disabled = true;
      seat(key).dataset.tooltip = why;
    };
    if (!all.template) shut("look", "template", "Les légendes de ce document ont déjà le style de Word");
    if (!all.chapters) shut("chapter", "on", "Les titres de ce document n'ont pas de numéro de chapitre");
    // Chaque style a sa ponctuation d'usage, tant qu'on n'en choisit pas une.
    wireSeg(seat("look"), (look) => set({ look: look as LookOp["look"], ...(chosen ? {} : { after: look === "template" ? all.template! : "colon" }) }));
    wireSeg(seat("chapter"), (on) => set({ chapter: on ? joint : null }));
    wireSeg(seat("after"), (after) => { chosen = true; set({ after: after as LookOp["after"] }); });
    list.addEventListener("click", () => showMenu(list, JOINTS.map((x) => ({ label: `2${x}1`, on: x === joint, run: () => { joint = x; set({ chapter: x }); } })), false, 84));
    pop.querySelector('[data-x="font"]')!.addEventListener("click", () => {
      const at = AtelierDocxCaptions.list(model as Model).find((c) => c.legend.label)?.at;
      if (at !== undefined) askStyle(styleOf(model!.paragraphs[at]).id, op());
    });
    formFoot(() => {
      if (mine.done) return;
      mine.done = true;
      submitFrom(popSel(), () => sendOp(op(), () => {
        const back = popSel();
        hidePop(false);
        return back;
      }), () => {
        mine.done = false;
        trial = mine;
        root.focus();
        void showTrial();
      });
    });
    face();
    root.focus({ preventScroll: true });
    void showTrial();
  }
  /** Toutes les légendes prennent l'allure de celle qu'on vient de poser. */
  function sameCaptions() {
    if (waits(sameCaptions)) return;
    const all = model?.captions, sel = pageSel();
    if (!all || locked()) return;
    const op: Op = { op: "caption_style", look: all.look, chapter: all.chapter || null, after: all.after };
    structural(async () => {
      if (await sendOp(op, sel ? samePlace(sel) : undefined)) toast(`${all.count.toLocaleString("fr-CA")} légendes ont la même allure.`, false, 6000, { label: "Annuler", kbd: keys("⌘Z"), run: () => void undo(false) });
    });
  }
  /** Le style du paragraphe prend l'allure du texte où est le curseur ; tout ce qui le porte suit. */
  function adoptLook() {
    if (waits(adoptLook)) return;
    const sel = pageSel();
    if (!sel) return;
    const { idx, off } = sel.a, s = styleOf(model!.paragraphs[idx]), many = stylePlaces(s), back = samePlace(sel);
    // Comme la barre : au milieu du texte, c'est la lettre d'avant le curseur qui parle.
    const op = { op: "style_adopt", paragraph: ref(idx), at: collapsed(sel) ? Math.max(0, off - 1) : off };
    structural(async () => {
      let news = false;
      if (await sendOp(op, (m, r) => { news = !!r?.changed; return back(m, r); })) status(news ? `« ${styleLabel(s.name)} » a pris cette allure : ${many} ${/^1 /.test(many) ? "suit" : "suivent"}.` : `« ${styleLabel(s.name)} » a déjà cette allure.`);
    });
  }
  // -------------------------------------------------------------- le pinceau
  // Conduite reprise de celle de wordcraft (`cmd/edit.rs` et
  // `docs/format-painter-reference.md`, licence MIT), mesurée dans Word. Un clic
  // prend l'allure d'où est le curseur, le passage suivant la reçoit ; deux
  // clics, le pinceau reste en main jusqu'à Échap. ⌥⌘C et ⌥⌘V font de même au
  // clavier, avec la même allure, gardée d'une fois à l'autre.
  /** L'allure prise. `face` : celle du texte, `base` : ce que son paragraphe en
   *  donne ; `para` : les réglages de ce paragraphe, pris avec lui. */
  type Swab = { face: Face; base: Face; para: { style: string; props: Props; list: ReturnType<typeof listOf> } | null };
  let swab: Swab | null = null;
  let brush: "" | "once" | "keep" = "";
  function holdBrush(as: typeof brush) {
    if (brush === as) return;
    brush = as;
    $("btnBrush").classList.toggle("on", !!as);
    $("btnBrush").setAttribute("aria-pressed", String(!!as));
    document.body.classList.toggle("brushing", !!as);
    if (as) hideSelbar();
  }
  /** Ce que le texte de `p` reçoit de son paragraphe, sans rien à lui. */
  const plainFace = (p: Para) => faceOf({ text: "", kind: "text", u: styleOf(p).u } as Seg, p.look);
  /** Sa liste, si elle ne vient pas de son style. */
  const listOf = ({ num }: Para) => (num && !num.styled ? { set: num.bullet ? "bullet" : "number", format: num.scheme || num.format || "" } : null);
  /** Un simple curseur, un paragraphe entier, ou d'un paragraphe à l'autre : les réglages du paragraphe en sont. */
  const withPara = ({ a, b }: Sel) => a.idx !== b.idx || a.off === b.off || (!a.off && b.off === cp(model!.paragraphs[a.idx].text));
  /** Prend l'allure du début du passage. */
  function takeLook(): boolean {
    const sel = pageSel();
    if (!sel) return false;
    const { idx, off } = sel.a, p = model!.paragraphs[idx], list = listOf(p);
    const { left, first, ...rest } = propsOf(formOf(p));
    swab = {
      face: faceOf((!collapsed(sel) && textAt(p.segments, off, off + 1)[0]) || typedFmt(sel.a), p.look), base: plainFace(p),
      // Le retrait d'une liste est à elle : il viendra avec sa puce ou son numéro.
      para: withPara(sel) ? { style: styleOf(p).id, list, props: { ...rest, ...(list ? {} : { left, first }), align: p.align || p.look?.align || "left" } } : null,
    };
    return true;
  }
  /** Le geste qui donne l'allure prise à ce passage ; `whole` : avec les réglages du paragraphe. */
  function lookOp(sel: Sel, whole: boolean): Op | null {
    const { face, base, para } = swab!, P = model!.paragraphs, ops: Op[] = [], idxs = parasOf(sel);
    const list = (which: number[], set: Op) => { if (which.length) ops.push({ paragraphs: refsFor(model!, which), ...set }); };
    if (whole && para) {
      const want = para.list;
      if (!want) list(idxs.filter((k) => listOf(P[k])), { op: "list", set: "off" });
      const known = model!.styles.some((s) => s.id === para.style);
      for (const k of idxs) ops.push({ op: "format_paragraph", paragraph: ref(k), props: { ...(known && styleOf(P[k]).id !== para.style ? { style: para.style } : {}), ...para.props } });
      if (want) {
        list(idxs.filter((k) => listOf(P[k])?.set !== want.set), { op: "list", set: want.set });
        if (TILES[want.format]) list(idxs.filter((k) => listOf(P[k])?.format !== want.format), { op: "list_format", format: want.format });
      }
    }
    let on = sel;
    if (collapsed(sel)) {
      // Un simple curseur parle pour son mot.
      const { idx, off } = sel.a, [s, e] = wordBounds(virtualText(idx), off);
      on = { a: { idx, off: s }, b: { idx, off: e } };
    }
    for (const { idx, s, e } of runRanges(on)) {
      // Tout effacer d'abord : seul s'écrit ce que le paragraphe ne donne pas déjà.
      const has = whole && para ? base : plainFace(P[idx]);
      ops.push({ op: "format_range", paragraph: ref(idx), start: s, end: e, props: { plain: true, ...Object.fromEntries(FMT.filter((k) => face[k] != null && face[k] !== has[k]).map((k) => [k, face[k]])) } });
    }
    return ops.length > 1 ? { op: "batch", ops } : ops[0] || null;
  }
  function layLook(sel: Sel, whole: boolean) {
    structural(async () => {
      const op = lookOp(sel, whole);
      if (op) await sendOp(op, samePlace(sel));
    });
  }
  /** Le bouton de la souris est relâché : le navigateur pose la sélection juste
   *  après. On la lit alors, ou avant le geste suivant s'il vient plus vite. */
  let stroke = false;
  function endStroke() {
    if (!stroke) return;
    stroke = false;
    brushOver();
  }
  /** Le pinceau vient de passer sur un passage. */
  function brushOver() {
    if (!brush || waits(brushOver)) return;
    const sel = readSel();
    if (!sel || locked()) return;
    if (brush === "once") holdBrush("");
    // On regarde ce qu'on vient de peindre : pas de capsule par-dessus.
    tabbed = spanKey(sel);
    hideSelbar();
    layLook(sel, true);
  }
  function takeBrush() {
    if (!waits(takeBrush) && takeLook()) holdBrush("once");
  }
  $("btnBrush").addEventListener("click", (e) => {
    if (e.detail > 1) { if (brush) holdBrush("keep"); } else if (brush) holdBrush(""); else takeBrush();
  });
  function copyLook() {
    if (!waits(copyLook) && takeLook()) status(keys("Mise en forme copiée : ⌥⌘V la pose"));
  }
  function pasteLook() {
    if (waits(pasteLook)) return;
    const sel = pageSel();
    if (!sel) return;
    if (swab) layLook(sel, withPara(sel)); else status(keys("Copie d'abord une mise en forme (⌥⌘C)."), true);
  }
  window.addEventListener("pointerdown", endStroke, true);
  // Échap repose le pinceau avant toute autre chose ; écrire aussi.
  window.addEventListener("keydown", (e) => {
    endStroke();
    if (!brush || openMenu || e.key !== "Escape") return;
    e.preventDefault();
    e.stopImmediatePropagation();
    holdBrush("");
  }, true);
  paper.addEventListener("beforeinput", () => holdBrush(""), true);

  tool("btnBullets", () => listButton(true));
  tool("btnBulletsMenu", (at) => showMenu(at, bulletItems(), false, 224));
  tool("btnNumbers", () => listButton(false));
  tool("btnNumbersMenu", (at) => showMenu(at, numberItems(), false, 224));
  tool("btnOutdent", () => indent(-1));
  tool("btnIndent", () => indent(1));
  tool("btnAlign", (at) => showMenu(at, alignItems()));
  tool("btnLine", (at) => showMenu(at, lineItems()));

  // ---- insertion et tableau
  function insertNote() {
    if (waits(insertNote)) return;
    const sel = pageSel();
    if (!sel) return;
    if (storyAt(sel.a.idx)) { status("Une note s'appelle depuis le corps du texte.", true); return; }
    const at = collapsed(sel) ? sel.a : sel.b;
    structural(async () => {
      // Le curseur passe dans la nouvelle note, prête à écrire.
      await sendOp({ op: "insert_note", paragraph: ref(at.idx), at: at.off, text: "" }, (m, r) => {
        const k = m.paragraphs.findIndex((p) => p.id === `${r && r.id}.p0`);
        return k >= 0 ? { a: { idx: k, off: cp(m.paragraphs[k].text) }, b: { idx: k, off: cp(m.paragraphs[k].text) } } : null;
      });
    });
  }
  /** Choisir des cellules et agir dessus (docx_table_ui.ts). */
  const TableUi = AtelierDocxTableUi.mount({
    Tables, paper, readSel, setCaret, followCaret, landed, cellAt, structural, status,
    model: () => model,
    tables: (story, m) => tablesOf(story, m as Model),
    veiled: (idx, m) => veiled(idx, m as Model),
    node: (idx) => paraNode(idx),
    awake: (el) => awake(el),
    locked,
    tracked: () => tracked,
    backward: () => {
      const s = getSelection(), r = s && s.rangeCount ? s.getRangeAt(0) : null;
      return !!r && !r.collapsed && s!.focusNode === r.startContainer && s!.focusOffset === r.startOffset;
    },
    quiet: (sel) => { tabbed = spanKey(sel); },
    menuOpen: () => !!openMenu,
    ref: (idx) => refFor(model!, idx),
    send: sendOp,
    icon: (name, size = 14) => ic(name, size),
  });
  // ---- porter un bloc ailleurs (docx_carry.ts)
  // Une figure ou un tableau se pose entre deux blocs de son conteneur, le
  // corps du texte ou sa cellule, et jamais entre un autre et sa légende.
  const Carry = AtelierDocxCarry.mount({ scroller, pass: () => passes, begin: () => { hideBubble(); closeMenu(); } });
  type Unit = { first: number; last: number };
  // Une image tenue dans le texte (docx_nest.ts) : les mots s'écartent pendant
  // le geste, et montrent sa place.
  const Nest = AtelierDocxNest.mount({
    scroller, layer: Carry.layer, pass: () => passes, rows: bodyRows,
    page: (y) => {
      const { pg, top, high } = leafAt(y), k = ptPx, side = inset(pg);
      return {
        pt: k, from: top, side: side * k, left: (side + pg.left) * k, width: colOf(pg) * k, top: pg.top * k, bottom: (pg.height - pg.bottom) * k,
        high, wide: pg.width * k,
      };
    },
    origin: () => paper.getBoundingClientRect(),
    lay: (idxs) => { for (const k of idxs) scheduleLines(k); flushLines(); if (figFree) figPlace(); },
    rolls: (y) => Carry.rolls(y),
  });
  /** Le blanc que la base laisse autour d'une image (float.rs), en points. */
  const AIR = [3.6, 9, 3.6, 9];
  const topIn = (el: HTMLElement) => el.getBoundingClientRect().top - paper.getBoundingClientRect().top;
  /** Garde la place d'une image de `w` points sur `h`, neuve ou encore dans le
   *  fil du texte : un cadre vide. `gone` : les paragraphes qui partent avec elle. */
  function nestHole(w: number, h: number, drop: NestLoad["drop"], gone?: Unit) {
    const el = document.createElement("div");
    el.className = "fl d-hole";
    el.setAttribute("aria-hidden", "true");
    Object.assign(el.style, { width: shU(w), height: shU(h) });
    return Nest.carry({
      w, h, gap: AIR, wraps: true, gone, drop,
      show: (at) => {
        if (!at) { el.remove(); return; }
        seatFloat(el, { wrap: "square", x: at.x, y: at.y, align: at.align, gap: AIR }, w);
        const p = byRank[at.idx];
        if (el.parentNode !== p) p.appendChild(el);
      },
      top: () => topIn(el),
    });
  }
  /** Les blocs voisins du paragraphe `k` ; un objet et sa légende n'en font qu'un. */
  function unitsAround(k: number): Unit[] {
    const P = model!.paragraphs, tables = tablesOf(P[k].story || ""), out: Unit[] = [];
    for (const b of AtelierDocxCarry.blocksAround(P, k)) {
      const side = b.table && tables[P[b.first].cell![0]]?.caption, own = b.table ? null : figBlock(b.first);
      const first = own?.first ?? b.first - (side === "above" ? 1 : 0), last = own?.last ?? b.last + (side === "below" ? 1 : 0);
      const prev = out[out.length - 1];
      if (prev && first <= prev.last) prev.last = Math.max(prev.last, last); else out.push({ first, last });
    }
    return out;
  }
  const sameCell = (a: number, b: number) => String(model!.paragraphs[a].cell || "") === String(model!.paragraphs[b].cell || "");
  /** La place entre deux de ces blocs, dite par un paragraphe du conteneur de `near` ; aucune entre deux tableaux. */
  function between(a: Unit | undefined, b: Unit | undefined, near: number): { to: number; after: boolean } | null {
    return b && sameCell(b.first, near) ? { to: b.first, after: false } : a && sameCell(a.last, near) ? { to: a.last, after: true } : null;
  }
  /** Où poser les paragraphes [first, last], dans le conteneur de `near` ; `noop` : là où ils sont. */
  function places(near: number, first: number, last: number): DocxPlace[] {
    const host = scroller.getBoundingClientRect(), dx = scroller.scrollLeft - host.left, dy = scroller.scrollTop - host.top;
    const boxOf = (k: number) => {
      const el = byRank[k], q = awake(el) ? (sameCell(k, near) ? el : el.closest("table.d-t") || el).getBoundingClientRect() : farRect(el, true);
      return q?.height ? q : null;
    };
    const seen = unitsAround(near).flatMap((u) => {
      const a = boxOf(u.first), b = boxOf(u.last);
      return a || b ? [{ ...u, head: (a || b)!, foot: (b || a)!, mine: u.first >= first && u.last <= last }] : [];
    });
    const out: DocxPlace[] = [];
    for (let i = 0; i <= seen.length; i++) {
      const a = seen[i - 1], b = seen[i], at = between(a, b, near);
      if (!at || (a && b && figGone(a.last) && figGone(b.first))) continue;
      const q = at.after ? a.foot : b.head, gap = a && b ? b.head.top - a.foot.bottom : -1;
      const y = gap >= 0 && gap < 48 ? b.head.top - gap / 2 : b ? b.head.top - 6 : a.foot.bottom + 6;
      out.push({ x: q.left + dx, y: y + dy, w: q.width, ...at, noop: !!a?.mine || !!b?.mine });
    }
    return out;
  }
  /** Suit un paragraphe d'un document à l'autre : son rang du moment. */
  function track(idx: number) {
    const was = model!.paragraphs, at = { idx, off: 0 };
    return () => selFrom(was, model!.paragraphs, { a: at, b: at }).a.idx;
  }
  /** Ce que la souris trouve autour d'un tableau (docx_table_mouse.ts). */
  const TableMouse = AtelierDocxTableMouse.mount({
    Tables, ui: TableUi, Carry: AtelierDocxCarry, carry: Carry, scroller, paper, readSel, landed, structural, waits, track, places, status,
    model: () => model,
    tables: (story, m) => tablesOf(story, m as Model),
    awake: (el) => awake(el),
    above: (el) => !!el.closest("#cards,#figui"),
    quiet: (sel) => { tabbed = spanKey(sel); },
    free: () => !locked() && !openMenu && !sketch && !stretch && !Equation.busy,
    node: (idx) => paraNode(idx),
    copy: copyOf,
    pt: () => ptPx,
    room: (table) => {
      const box = table.parentElement!, cs = getComputedStyle(box), neu = model!.new_table && newTable(model!.new_table, Number(firstPara(table)?.dataset.idx) || 0);
      return neu && box.classList.contains("d-k") ? [neu.indent, neu.indent + neu.width]
        : [0, (box.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)) / ptPx];
    },
    reveal: (idx) => reveal(paraNode(idx)),
    ref: (idx) => refFor(model!, idx),
    send: sendOp,
    icon: (name, size) => ic(name, size),
  });
  /** Lignes, colonnes, cellules et bordures du tableau sous le curseur (vide hors tableau). */
  const tableItems = (): Item[] => TableUi.items();
  // ---- images qu'on ajoute
  // Choisies dans un fichier ou dans le projet, collées, ou déposées dans la
  // page ; docx_pictures.ts les prépare. Elles arrivent d'un seul geste, et la
  // dernière reste prise, prête à régler.
  const Pictures = AtelierDocxPictures;
  type Images = () => Promise<DocxPicture[] | string>;
  /** Où la base a mis une image : son paragraphe, et son rang parmi les siennes. */
  type Seat = { paragraph: string; index: number };
  /** Pose des images là où dit `spot`, lu juste avant d'écrire. */
  function addPictures(load: Images, spot: () => Op) {
    structural(async () => {
      const images = await load();
      if (typeof images === "string") { status(images, true); return; }
      let last: Seat | undefined;
      await sendOp({ op: "insert_images", ...spot(), images }, (_m, r) => { last = r.images.at(-1); return null; });
      figSeat(last);
      if (last && fig) fig.fresh = true;
    });
  }
  /** Au bout de la sélection, ou à sa place (`over`) ; elle suit son texte si le document change d'ici là. */
  function atSel(sel: Sel, over = false): () => Op {
    const was = model!.paragraphs;
    return () => {
      const now = selFrom(was, model!.paragraphs, sel);
      if (!over || collapsed(now)) return { paragraph: ref(now.b.idx), at: now.b.off, place: "auto" };
      const { a, b } = wholeSel(now);
      return { paragraph: ref(a.idx), at: a.off, place: "auto", over: { to: ref(b.idx), end: b.off } };
    };
  }
  /** Pose dans le texte l'image qu'on y a tenue, les mots autour ; plus large que `most` points, elle s'y ramène. */
  function nestPictures(load: Images, at: NestPlace, most: number, done: (lay?: boolean) => void) {
    const to = track(at.idx);
    structural(async () => {
      const images = await load();
      if (typeof images === "string") { done(true); status(images, true); return; }
      const paragraph = ref(to());
      let seat: Seat | undefined;
      const ok = await sendOp({ op: "batch", ops: [
        { op: "insert_images", paragraph, at: 0, place: "line", images: images.map((x) => ({ ...x, max_width: Math.round(most / 0.75) })) },
        { op: "wrap_image", paragraph, index: 0, wrap: "square", align: at.align, y: at.told },
      ] }, (_m, r) => { done(); seat = r.results[1]; return null; });
      if (!ok) { done(true); return; }
      figSeat(seat);
      if (fig) fig.fresh = true;
    });
  }
  /** Entre deux blocs, là où le trait le montrait. */
  function atPlace(at: DocxPlace): () => Op {
    const to = track(at.to);
    return () => ({ paragraph: ref(to()), at: at.after ? cp(virtualText(to())) : 0, place: "own" });
  }
  // WebKit ne garde son choix qu'à un champ qui est dans la page.
  const picker = document.createElement("input");
  Object.assign(picker, { type: "file", accept: "image/*", hidden: true });
  document.body.append(picker);
  /** Demande des fichiers d'images, `many` : plusieurs à la fois. */
  function pickPictures(many: boolean, then: (files: File[]) => void) {
    picker.multiple = many;
    picker.value = "";
    picker.onchange = () => { if (picker.files?.length) then(Array.from(picker.files)); };
    picker.click();
  }
  function insertPictures() {
    if (waits(insertPictures)) return;
    const sel = writeSel();
    if (!sel) return;
    const spot = atSel(sel);
    pickPictures(true, (files) => addPictures(() => Pictures.read(files), spot));
  }
  /** Colle des images à la place de la sélection. Une figure qu'on vient de
   *  cliquer cède la sienne ; celle qu'on vient d'ajouter reste. */
  function pastePictures(files: File[]) {
    if (waits(() => pastePictures(files))) return;
    const load = () => Pictures.read(files), sel = writeSel();
    if (fig && !fig.fresh && files.length === 1) figSwap(load);
    else if (sel) addPictures(load, atSel(sel, true));
  }
  /** Les images du projet, à choisir dans un menu. */
  async function projectPictures(at: MenuAt, then: (path: string) => void) {
    let list: { path: string }[] = [];
    try { list = (await api("/docx/figures")).figures || []; } catch (err: any) { status(err.message || String(err), true); return; }
    showMenu(at, list.length
      ? list.map((f) => ({
        label: f.path,
        html: `<span class="mi-fig"><img src="/${f.path.split("/").map(enc).join("/")}" alt="" loading="lazy"><span>${esc(f.path)}</span></span>`,
        run: () => then(f.path),
      }))
      : [{ label: "Aucune image PNG, JPEG ou GIF dans le projet", disabled: true }]);
  }
  function insertFigure() {
    if (waits(insertFigure)) return;
    const sel = writeSel();
    if (!sel) return;
    const spot = atSel(sel);
    void projectPictures(lastTrigger || $("btnInsert"), (path) => addPictures(async () => [{ path }], spot));
  }
  /** Un paragraphe de ce que survole le pointeur, une cellule ou une note ; sinon,
   *  du texte de l'histoire `story`, dont on ne sort pas si `only`. */
  function homeAt(x: number, y: number, story = "", only = false): number {
    // Ce qui flotte au-dessus de la page (une fiche, une pastille) ne cache pas la cellule.
    const el = document.elementsFromPoint(x, y).find((n) => paper.contains(n));
    const k = Number(el?.closest("td,.d-note-b")?.querySelector<HTMLElement>(":scope > .d-p[data-idx]")?.dataset.idx ?? -1);
    return k >= 0 && (!only || storyAt(k) === story) ? k : model!.paragraphs.findIndex((q) => (q.story || "") === story && !q.cell);
  }
  // Des fichiers glissés au-dessus de la page : le système les dessine, un
  // trait dit où l'image se poserait. Lâché ailleurs, un fichier ne fait rien :
  // la fenêtre l'ouvrirait sinon à la place du document.
  let dropped: File[] = [];
  let parting = 0;
  /** Suit les fichiers portés ; faux s'ils ne peuvent pas se poser là. */
  function aimFiles(e: DragEvent): boolean {
    clearTimeout(parting);
    if (!model || locked() || !Pictures.maybe(e.dataTransfer!) || !scroller.contains(e.target as Node)) { Carry.put(); return false; }
    if (!Carry.busy()) {
      hideBubble();
      closeMenu();
      const load = () => Pictures.read(dropped), half = figRoomy(readSel()?.a.idx ?? 0) / 2;
      Carry.lift({
        home: (x, y) => homeAt(x, y), places: (home) => places(home, -1, -1), drop: (at) => addPictures(load, atPlace(at)),
        // Une seule peut entrer dans le texte ; sa forme ne se sait qu'une fois lâchée.
        nest: half && e.dataTransfer!.items.length === 1 ? nestHole(half, half * 2 / 3, (at, done) => nestPictures(load, at, half, done)) : undefined,
      }, e.clientX, e.clientY);
    }
    Carry.hover(e.clientX, e.clientY, e.altKey);
    return true;
  }
  const filesIn = (e: DragEvent) => !!e.dataTransfer && Pictures.carries(e.dataTransfer);
  document.addEventListener("dragover", (e) => {
    if (!filesIn(e)) return;
    e.preventDefault();
    e.dataTransfer!.dropEffect = aimFiles(e) ? "copy" : "none";
  });
  // Safari ne dit pas si l'on passe d'un élément à l'autre ou si l'on sort de
  // la page : on en est sorti quand plus rien ne suit.
  document.addEventListener("dragleave", (e) => {
    if (!filesIn(e)) return;
    clearTimeout(parting);
    parting = window.setTimeout(() => Carry.put(), 150);
  });
  document.addEventListener("drop", (e) => {
    if (!filesIn(e)) return;
    e.preventDefault();
    const files = Pictures.picturesOf(e.dataTransfer!.files);
    if (aimFiles(e) && files.length) { dropped = files; Carry.put(true); return; }
    Carry.put();
    if (!locked()) status("Seules les images se déposent dans la page : PNG, JPEG, GIF, WebP, SVG ou TIFF.", true);
  });
  const sizeTable = (size: TableSize) => showSketch((m, sel) => withTable(m, sel.b, size), true);
  /** Pose un tableau de cette taille ; le curseur va dans sa première case. */
  function insertTable(size: TableSize) {
    // L'objet d'avant n'est pas encore écrit : il finit d'abord.
    if (sketch && !sketch.loose && waits(() => insertTable(size))) { closeMenu(); return; }
    sizeTable(size);
    if (sketch) sketch.loose = false;
    closeMenu();
    paper.focus({ preventScroll: true });
    keepSketch();
    structural(async () => {
      const at = (sketch?.sel || readSel())?.b;
      const ok = at && await sendOp({ op: "insert_table", paragraph: refFor(real(), at.idx), at: at.off, ...size }, (m, r) => {
        if (sketch) sketch.done = true;
        return landed(m, r);
      });
      if (!ok) dropSketch();
    });
  }
  /** Le menu « Insérer ». */
  function insertItems(): Item[] {
    const off = locked() || !readSel(), p = currentPara(), note = !!p?.story, cell = !!p?.cell;
    if (!off) void loadKatex();
    return [
      off || cell ? { label: "Tableau", icon: ic("table", 14), disabled: true, html: `<span>Tableau</span>${cell ? hint("déjà dans un tableau") : ""}` }
        : { label: "Tableau", row: [], grid: "tb-ins", make: (row) => AtelierDocxTableUi.sizeGrid(row, (size) => {
          if (!openMenu?.contains(row) || (sketch && !sketch.loose)) return;
          if (size) sizeTable(size); else dropSketch();
        }, insertTable) },
      { label: "", sep: true },
      { label: "Image…", icon: ic("image", 14), disabled: off, run: insertPictures },
      { label: "Figure du projet…", icon: ic("images", 14), disabled: off, run: insertFigure },
      { label: "Équation", icon: ic("sigma", 14), key: EQ_KEY, disabled: off, run: insertEquation },
      { label: "", sep: true },
      { label: "Lien…", icon: ic("link", 14), key: "⌘K", disabled: off, run: askLink },
      { label: "Renvoi…", icon: ic("refer", 14), disabled: off, run: askRef },
      { label: "Note de bas de page", icon: ic("footnote", 14), disabled: off || note, run: insertNote },
      { label: "", sep: true },
      { label: "Citation Zotero…", icon: ic("quote", 14), key: "⇧⌘C", disabled: off, run: () => openCite(null) },
      { label: "Bibliographie Zotero", icon: ic("books", 14), disabled: off, run: insertBibliography },
      { label: "Table des matières", icon: ic("toc", 14), disabled: off || note || cell, run: () => insertToc("contents") },
      { label: "Liste des figures", disabled: off || note || cell, run: () => insertToc("figure") },
      { label: "Liste des tableaux", disabled: off || note || cell, run: () => insertToc("table") },
      ...(model?.captions ? [{ label: "", sep: true }, { label: "Style des légendes…", disabled: locked(), run: () => askCaptions() }] : []),
    ];
  }
  /** Pose une table au curseur, ou met à jour celle que le document a déjà. */
  function insertToc(of: "contents" | "figure" | "table") {
    if (waits(() => insertToc(of))) return;
    const sel = pageSel();
    if (!sel || !model) return;
    structural(async () => {
      const at = readSel()?.b || sel.b;
      let had = false;
      const ok = await sendOp({ op: "insert_toc", paragraph: ref(at.idx), at: at.off, of }, (m, r) => { had = !!r?.existing; return landed(m, r); });
      if (!ok || !had) return;
      Toc.due(track(readSel()!.a.idx));
      status(of === "contents" ? "La table des matières est déjà là : elle est à jour" : "Cette liste est déjà là : elle est à jour");
    });
  }
  tool("btnInsert", (at) => showMenu(at, insertItems(), false, 244));

  // ---- la page : son sens, ses marges, ses sauts (docx_page.ts)
  const PageUi = AtelierDocxPage.mount({
    track, locked, hint, pageBreak,
    model: () => model,
    selection: () => readSel(),
    icon: (name, size) => ic(name, size),
    closeMenu: () => closeMenu(),
    setup: setupPages,
  });
  tool("ddPage", (at) => showMenu(at, PageUi.items(), false, 248));
  /** Tourne les pages de `scope`, change leurs marges ou leurs numéros de ligne ; le curseur reste sur son texte. */
  function setupPages(scope: import("./docx_page").DocxPageScope, ask: import("./docx_page").DocxPageAsk) {
    const to = scope.to === undefined ? null : track(scope.to), from = scope.from === undefined ? null : track(scope.from);
    structural(async () => {
      const sel = readSel(), first = from?.();
      if (!model) return;
      if (scope.fresh && first !== undefined) {
        // Le document est fini : ce qu'on écrira ensuite commence sur ces pages-là.
        const after = first + 1;
        await sendOp({ op: "batch", ops: [{ op: "split", paragraph: ref(first), at: cp(model.paragraphs[first].text) }, { op: "page_setup", from: `p${after}`, ...ask }] }, (m) => {
          const pos = { idx: AtelierDocxPage.bodyEnd(m), off: 0 };
          return { a: pos, b: pos };
        });
        return;
      }
      await sendOp({ op: "page_setup", ...(first === undefined ? {} : { from: ref(first) }), ...(to ? { to: ref(to()) } : {}), ...ask }, sel ? samePlace(sel) : undefined);
    });
  }
  /** Ce qui suit le curseur commence la feuille suivante (⌘↵). Un passage choisi laisse sa place au saut. */
  function pageBreak() {
    if (waits(pageBreak)) return;
    const sel = pageSel() && writeSel();
    if (!sel || !model) return;
    const p = model.paragraphs[sel.a.idx];
    if (p.story || p.cell) { status(p.cell ? "Un saut de page se met dans le texte, pas dans un tableau." : "Un saut de page se met dans le texte.", true); return; }
    structural(async () => {
      const { a, b } = collapsed(sel) ? readSel() || sel : sel, paragraph = ref(a.idx);
      const cut = a.idx === b.idx && a.off === b.off ? [] : [{ op: "delete_range", paragraph, start: a.off, to: ref(b.idx), end: b.off }];
      const put = { op: "page_break", paragraph, at: a.off };
      if (await sendOp(cut.length ? { op: "batch", ops: [...cut, put] } : put, (m, r) => landed(m, cut.length ? r?.results?.at(-1) : r))) followCaret();
    });
  }

  // ---- liens
  // Une petite fenêtre sous le passage : l'adresse, et le texte qui la porte.
  // Elle ne se ferme qu'une fois le lien posé, pour corriger une adresse que
  // le moteur refuse. Le lien ne se suit pas ; son texte, oui.
  /** Ce qu'Atelier ouvre : le web et le courriel. Un document ne lance ni fichier ni programme. */
  const WEB = /^(https?:\/\/|mailto:)/i;
  /** Une adresse comme on la lit : ses lettres accentuées plutôt que leur code. */
  const readable = (url: string) => url.replace(/^mailto:([^?]+)$/i, "$1").replace(/(?:%[89A-F][0-9A-F])+/gi, (x) => {
    try {
      const s = decodeURIComponent(x);
      return /^[\p{L}\p{M}\p{N}\p{P}\p{S}]+$/u.test(s) ? s : x;
    } catch { return x; }
  });
  /** Le geste qui suit un lien ou un renvoi. */
  const FOLLOW = MAC ? "⌘-clic" : "Ctrl+clic";
  /** Ce qu'un lien dit au survol. */
  const linkTip = (url: string) => (url.startsWith("#") ? `${FOLLOW} pour y aller` : readable(url) + (WEB.test(url) ? `\n${FOLLOW} pour l'ouvrir` : ""));
  /** Une adresse écrite en toutes lettres : site, DOI ou courriel. */
  const ADDRESS = /^(https?:\/\/\S+|www\.\S+|(doi:)?10\.\d{4,9}\/\S+|[^\s@/]+@[^\s@/]+\.\p{L}{2,})$/iu;
  function openLink(url: string) {
    if (!WEB.test(url)) { status("Atelier ouvre les sites (http, https) et les courriels, rien d'autre.", true); return; }
    if (parent !== window) parent.postMessage({ type: "atelier-open-url", nonce: LANE_NONCE, url }, "*");
    else window.open(url, "_blank", "noopener");
  }
  /** Où irait un lien posé au curseur : sur l'adresse écrite là, sinon sur son mot ; ailleurs, rien de choisi. */
  function linkSpot(text: string, off: number): [number, number] {
    const chars = Array.from(text);
    let s = off, e = off;
    while (s > 0 && !/\s/.test(chars[s - 1])) s--;
    while (e < chars.length && !/\s/.test(chars[e])) e++;
    while (s < off && /[(\[«<"'“‘]/.test(chars[s])) s++;
    while (e > off && /[.,;:!?)\]»>"'”’]/.test(chars[e - 1])) e--;
    if (ADDRESS.test(chars.slice(s, e).join(""))) return [s, e];
    const [a, b] = wordBounds(text, off);
    return a < off && off < b ? [a, b] : [off, off];
  }
  /** Pose un lien sur le passage, ou change celui où est le curseur (⌘K). */
  function askLink() {
    if (waits(askLink)) return;
    const sel = pageSel();
    if (!sel || !model) return;
    const { idx } = sel.a, one = sel.b.idx === idx, segs = virtualSegments(idx), text = virtualText(idx);
    const old = one ? linkAt(segs, sel.a.off, sel.b.off, true) : null;
    const [s, e] = old ? [old.s, old.e] : one && collapsed(sel) ? linkSpot(text, sel.a.off) : [sel.a.off, sel.b.off];
    const was = model.paragraphs, here: Sel = { a: { idx, off: s }, b: { idx: sel.b.idx, off: e } };
    const on = () => selFrom(was, model!.paragraphs, here);
    // Une figure, une note, une citation ou plusieurs paragraphes portent un lien, mais ne se récrivent pas ici.
    let o = 0;
    const bare = one && segs.every((g) => { const a = o; o += segLen(g); return g.kind === "text" || o <= s || a >= e; });
    const shown = bare ? Array.from(text).slice(s, e).join("") : "";
    const url = old ? readable(old.url) : ADDRESS.test(shown) ? shown : "";
    const field = (name: string, value: string, more: string) => `<label class="p-f">${name}<input value="${esc(value)}" autocomplete="off" spellcheck="false" ${more}></label>`;
    closeMenu();
    hideSelbar();
    if (!passBox(here)?.height) reveal(rangeOf(here));
    showPopAt(() => passBox(on()), `${field("Adresse", url, 'placeholder="Site, DOI ou courriel"')}${bare ? field("Texte", shown, 'placeholder="Le même que l\'adresse"') : ""}<div class="c-foot">${
      old ? `<button class="btn q" data-x="off">Retirer</button>${WEB.test(old.url) ? '<button class="btn q" data-x="go">Ouvrir</button>' : ""}` : ""}<button class="btn p" data-x="cancel">Annuler</button><button class="btn primary" data-x="send">Enregistrer</button></div>`, 344, on);
    pop.setAttribute("aria-label", "Lien");
    const [to, as] = Array.from(pop.querySelectorAll("input")) as (HTMLInputElement | undefined)[];
    const button = (x: string) => pop.querySelector<HTMLButtonElement>(`[data-x="${x}"]`);
    const ready = () => { button("send")!.disabled = !to!.value.trim(); };
    to!.focus();
    to!.select();
    to!.addEventListener("input", ready);
    ready();
    let sent = false;
    /** `next` vide retire le lien. */
    const put = (next: string) => {
      if (sent) return;
      sent = true;
      const words = as && next && (as.value !== shown || s === e) && as.value.trim() ? { text: as.value } : {};
      // Posé, on écrit à la suite ; retiré, ou sur plusieurs paragraphes, rien ne bouge.
      const after = one && !!next, end = on().b;
      submitFrom(after ? { a: end, b: end } : popSel(), async () => {
        const { a, b } = on(), ops: Op[] = [];
        for (let k = a.idx; k <= b.idx; k++) {
          const start = k === a.idx ? a.off : 0, end = k === b.idx ? b.off : cp(virtualText(k));
          if (one || start < end) ops.push({ op: "link", paragraph: ref(k), start, end, url: next, ...words });
        }
        return sent = await sendOp(ops.length === 1 ? ops[0] : { op: "batch", ops }, (m, r) => {
          const back = after ? { a: { idx: a.idx, off: r.end }, b: { idx: a.idx, off: r.end } } : popSel();
          hidePop(false);
          return back;
        });
      }, () => { to!.focus(); to!.select(); });
    };
    const save = () => { if (to!.value.trim()) put(old && to!.value === url ? old.url : to!.value); };
    button("send")!.addEventListener("click", save);
    button("cancel")!.addEventListener("click", () => hidePop());
    button("off")?.addEventListener("click", () => put(""));
    button("go")?.addEventListener("click", () => { hidePop(); openLink(old!.url); });
    pop.querySelectorAll("input").forEach((i) => i.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" && !ev.isComposing) save();
      else if (ev.key === "Escape") { ev.stopPropagation(); hidePop(); }
    }));
  }
  /** Retire le lien où est le curseur ; son texte reste. */
  function unlink() {
    if (waits(unlink)) return;
    const sel = readSel();
    if (!sel || locked()) return;
    const { idx, off } = sel.a, l = linkAt(virtualSegments(idx), off, sel.b.idx === idx ? sel.b.off : off, true);
    if (l) structural(async () => { await sendOp({ op: "link", paragraph: ref(idx), start: l.s, end: l.e, url: "" }); });
  }
  /** Le lien ou le renvoi sous le pointeur, à suivre avec ⌘ (Ctrl hors du Mac). */
  const follows = (e: MouseEvent | KeyboardEvent) => (MAC ? e.metaKey : e.ctrlKey);
  paper.addEventListener("click", (e) => {
    if (!follows(e)) return;
    const cited = Captions.refAt(e), url = (e.target as Element).closest<HTMLElement>("[data-link]")?.dataset.link || "";
    const article = cited || WEB.test(url) ? null : References.at(e);
    if (!cited && !article && !WEB.test(url)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (cited) Captions.follow(cited); else if (article) References.open(article); else openLink(url);
  }, true);
  // La main se montre sur un lien dès que la touche est tenue.
  const hand = (e: MouseEvent | KeyboardEvent) => document.body.classList.toggle("d-follow", follows(e));
  for (const k of ["keydown", "keyup", "mousemove"] as const) window.addEventListener(k, hand, { capture: true, passive: true });
  window.addEventListener("blur", () => document.body.classList.remove("d-follow"));
  tool("ddTable", (at) => showMenu(at, tableItems(), false, 240));

  type View = "revue" | "final" | "original";
  const VIEW_LABEL: Record<View, string> = { revue: "Révision", final: "Lecture", original: "Original" };
  /** La page avait le clavier quand on est passé à la vue Original. */
  let typedHere = false;
  /** Habille la page pour la vue `next` ; sa mise en page reste à demander. */
  function dressView(next: View) {
    view = next;
    document.body.classList.remove("v-revue", "v-final", "v-original");
    document.body.classList.add(`v-${view}`);
    // Une fusion se compte en rangées montrées, un espace entre voisins montrés.
    for (const t of Array.from(paper.querySelectorAll("table.d-w"))) Tables.respan(t, hides());
    if (model) respace(countSpaces(model));
    const label = VIEW_LABEL[view];
    const dv = $("ddView").children[1] as HTMLElement;
    if (dv.textContent !== label) dv.textContent = label;
  }
  function setView(next: View) {
    if (!Equation.finish("away")) return;
    pushEnd();
    holdPlace();
    dressView(next);
    // L'original ne s'écrit pas : la page y perd le clavier. Elle le retrouve
    // en redevenant modifiable, sauf si autre chose l'a pris entre-temps.
    if (locked() && document.activeElement === paper) typedHere = true;
    paper.contentEditable = locked() ? "false" : "true";
    if (!locked() && typedHere) {
      typedHere = false;
      if (document.activeElement === document.body) paper.focus({ preventScroll: true });
    }
    // Le curseur était dans un passage barré que la Lecture ne montre pas.
    const sel = document.activeElement === paper ? readSel() : null;
    if (sel && model && [sel.a, sel.b].some((p) => veiled(p.idx))) setCaret(sel.a, collapsed(sel) ? undefined : sel.b);
    hideBubble();
    laneHere = null;
    if (locked()) figClear(); else figQueue();
    renderCards();
    if (model) tally();
    syncToolbar();
    if (findOpen()) runFind("keep");
    scheduleLines();
  }
  function setPage(next: string, save: boolean) {
    page = next;
    document.body.classList.toggle("blanche", page === "blanche");
    if (save) api("/docx/prefs", { page }).catch(() => undefined);
  }
  /** Affichage : révision, lecture, original ; et la page. */
  function viewMenu(trigger: HTMLElement) {
    showMenu(trigger, [
      { label: "Révision", on: view === "revue", run: () => setView("revue") },
      { label: "Lecture", on: view === "final", run: () => setView("final") },
      { label: "Original", on: view === "original", run: () => setView("original") },
      { label: "", sep: true },
      { label: "Règle", on: ruled, run: toggleRuler },
      { label: "", sep: true },
      { label: "Page", head: true },
      { label: "Blanche", on: page === "blanche", run: () => setPage("blanche", true) },
      { label: "Thème de l'app", on: page !== "blanche", run: () => setPage("theme", true) },
    ]);
  }
  $("ddView").addEventListener("click", (e) => viewMenu(e.currentTarget as HTMLElement));
  /** Ouvre un autre .docx : nouvel onglet dans Atelier, sinon sur place. */
  function openDocx(path: string) {
    if (parent !== window) parent.postMessage({ type: "atelier-open-file", nonce: LANE_NONCE, path }, "*");
    else location.href = `${location.pathname}?path=${encodeURIComponent(path)}`;
  }
  const baseName = (p: string) => p.split(/[\\/]/).pop() || p;
  /** Copie à côté du document : nouvelle version, version reçue, ou une version d'avant. */
  async function copyAside(kind: "new" | "received" | "past", past?: DocxState) {
    try {
      if (kind === "new") await quiet();
      const r = await api("/docx/version", { path: PATH, kind, ...past });
      const name = baseName(r.path);
      status(kind === "new"
        ? `Nouvelle version enregistrée : ${name}. ${baseName(PATH)} reste tel quel.`
        : `${past ? "Version ouverte" : "Version reçue rouverte"} en copie : ${name}.`);
      openDocx(r.path);
    } catch (e) {
      status(`Copie impossible : ${(e as Error).message}`, true);
    }
  }
  type DocHistory = { received?: { at: string } | null; nextVersion?: string | null };
  /** La section « Versions » du menu de la révision. */
  function versionItems(hist: DocHistory | null): Item[] {
    const next = "Enregistrer une nouvelle version", who = reviewer();
    const items: Item[] = [
      { label: "", sep: true },
      { label: "Versions", head: true },
      { label: "Toutes les versions…", run: () => openVersions(true) },
      { label: next, html: `<span>${next}</span>${hist?.nextVersion ? hint(hist.nextVersion.replace(/^.*(_v\d+\.docx)$/, "…$1")) : ""}`, run: () => copyAside("new") },
    ];
    if (hist?.received) {
      const label = `Ouvrir la version reçue${who ? ` de ${firstName(who)}` : ""}`;
      items.push({ label, html: `<span>${esc(label)}</span>${hint(dateFr(hist.received.at))}`, run: () => copyAside("received") });
    }
    return items;
  }
  /** Menu de la révision : décisions d'ensemble, versions, affichage et page. */
  async function reviewMenu(trigger: HTMLElement) {
    // Une version d'avant se lit : ses modifications n'attendent pas de décision.
    if (!model || peek) return;
    // Ce que l'historique sait (version reçue, prochain nom) ; jamais bloquant.
    const hist: DocHistory | null = openTrigger === trigger
      ? null : await fetch(`/docx/history?path=${enc(PATH)}`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    const items: Item[] = [
      { label: "Parcourir", head: true },
      { label: "Modifications", on: navMode === "ch", run: () => setNavMode("ch") },
      { label: "Commentaires", on: navMode === "com", run: () => setNavMode("com") },
      { label: "", sep: true },
      { label: "Trier les suivis", on: triOpen, disabled: !triOpen && !model.changes.length, run: () => (triOpen ? closeTri() : openTri()) },
      { label: "", sep: true },
      { label: "Tout accepter", run: () => decideAll("accept_all") },
      { label: "Tout refuser", run: () => decideAll("reject_all") },
    ];
    const names = model.authors.filter((a) => a.changes > 0);
    if (names.length > 1) {
      items.push({ label: "", sep: true });
      for (const a of names) {
        items.push({ label: `Accepter celles de ${a.name}`, run: () => decideAll("accept_all", a.name) });
        items.push({ label: `Refuser celles de ${a.name}`, run: () => decideAll("reject_all", a.name) });
      }
    }
    showMenu(trigger, items.concat(versionItems(hist)), true);
  }
  $("revMenu").addEventListener("click", (e) => reviewMenu(e.currentTarget as HTMLElement));
  $("revSide").addEventListener("click", (e) => reviewMenu(e.currentTarget as HTMLElement));
  $("navPrev").addEventListener("click", () => step(-1));
  $("navNext").addEventListener("click", () => step(1));

  // Plan et commentaires à gauche, marge de revue à droite : ils se replient
  // quand le panneau rétrécit ; le bouton de la barre garde le choix.
  // Dans Atelier (?panel=host), un seul panneau à gauche, piloté par la
  // surface Documents : onglets Documents · Plan · Commentaires sous son
  // icône ; ce panneau-ci ne se montre que pour Plan et Commentaires.
  const HOSTED = Q.get("panel") === "host" && parent !== window;
  document.body.classList.toggle("hosted", HOSTED);
  let hostPanel: { open: boolean; tab: "docs" | "plan" | "com" } = { open: false, tab: "docs" };
  let sidePref: string | null = (() => { try { return localStorage.getItem("docxSide"); } catch { return null; } })();
  // ------------------------------------------------- ouvrir dans Word
  // Pour voir le rendu de Word (commentaires, suivis, mise en page) : les
  // retouches en attente partent d'abord, puis le serveur passe à Word une
  // COPIE DE LECTURE (lecture seule, nouvelle à chaque clic). L'original
  // n'est jamais ouvert dans Word : Atelier reste seul à l'écrire.
  let wordOpening = false;
  async function openInWord() {
    if (!PATH || wordOpening) return;
    wordOpening = true;
    const btn = $("ftWord") as HTMLButtonElement;
    btn.disabled = true;
    try {
      await ship();
      if (pend.length) throw new Error("des retouches ne sont pas encore enregistrées, réessaie dans un instant");
      await api("/docx/open-word", { path: PATH });
      status("Copie de lecture ouverte dans Word : ce que tu y changes ne revient pas ici");
    } catch (e) {
      status(`Ouverture dans Word impossible : ${(e as Error).message}`, true);
    } finally {
      wordOpening = false;
      btn.disabled = false;
    }
  }
  $("ftWord").addEventListener("click", () => void openInWord());
  $("ftOpen").addEventListener("click", () => $("btnLane").click());

  /** Replie une rangée, un palier à la fois, jusqu'à ce qu'elle tienne : `foldN` cache les `.farN`. */
  function fold(row: HTMLElement, steps: number, each?: (n: number) => void): number {
    let n = 0;
    for (let k = 1; k <= steps; k++) row.classList.remove(`fold${k}`);
    each?.(0);
    while (n < steps && row.scrollWidth > row.clientWidth + 1) { row.classList.add(`fold${++n}`); each?.(n); }
    return n;
  }
  function foldBars() {
    const n = fold(row1, 7);
    fold(row2, 8, (k) => $("btnOver").classList.toggle("show", n > 1 || k > 1));
  }
  /** Ce que la barre a replié, dans son ordre. */
  function overItems(): Item[] {
    const gone = (id: string) => !$(id).offsetWidth, disabled = locked();
    const groups: Item[][] = [
      gone("btnUndo") ? [
        { label: "Annuler", icon: ic("undo", 14), key: "⌘Z", disabled: ($("btnUndo") as HTMLButtonElement).disabled, run: () => void undo(false) },
        { label: "Rétablir", icon: ic("redo", 14), key: "⇧⌘Z", disabled: ($("btnRedo") as HTMLButtonElement).disabled, run: () => void undo(true) },
      ] : [],
      gone("btnFind") ? [
        { label: "Rechercher", icon: ic("search", 14), key: "⌘F", run: () => openFind() },
        ...(gone("btnComment") ? [{ label: "Commenter la sélection", icon: ic("msgPlus", 14), key: "⌥⌘A", disabled, run: () => askComment() }] : []),
        ...(gone("btnTrack") ? [{ label: "Suivi des modifications", icon: ic("pen", 14), key: "⇧⌘E", on: tracked, run: () => $("btnTrack").click() }] : []),
        ...(gone("btnVer") ? [{ label: "Versions", icon: ic("hist", 14), on: verOn, run: () => verBtn.click() }] : []),
      ] : [],
      [
        ...(gone("ddFont") ? [{ label: "Police", icon: ic("face", 14), disabled, sub: () => fontItems() }] : []),
        ...(gone("ddSize") ? [{ label: "Taille", icon: ic("size", 14), disabled, sub: () => sizeItems() }] : []),
        ...(gone("btnBrush") ? [{ label: "Reproduire la mise en forme", icon: ic("brush", 14), key: "⌥⌘C", on: !!brush, disabled, run: () => $("btnBrush").click() }] : []),
      ],
      gone("btnInk") ? [{ label: "Couleur du texte", icon: ic("ink", 14), disabled, sub: () => inkItems() }, { label: "Surlignage", icon: ic("marker", 14), disabled, sub: markItems }] : [],
      [
        ...(gone("btnBullets") ? [{ label: "Puces", icon: ic("bullets", 14), disabled, sub: bulletItems }, { label: "Numéros", icon: ic("numbers", 14), disabled, sub: numberItems }] : []),
        ...(gone("btnOutdent") ? [{ label: "Diminuer le retrait", icon: ic("outdent", 14), disabled, run: () => indent(-1) }, { label: "Augmenter le retrait", icon: ic("indent", 14), disabled, run: () => indent(1) }] : []),
      ],
      gone("btnAlign") ? [{ label: "Alignement", icon: ic("alLeft", 14), disabled, sub: alignItems }, { label: "Interligne", icon: ic("leading", 14), disabled, sub: lineItems }] : [],
      [
        ...(gone("btnInsert") ? [{ label: "Insérer", icon: ic("plus", 14), disabled, sub: insertItems }] : []),
        ...(gone("ddPage") ? [{ label: "Page", icon: ic("pageBreak", 14), sub: () => PageUi.items() }] : []),
        ...(gone("btnMarks") ? [{ label: "Marques de mise en forme", icon: ic("pilcrow", 14), key: MARKS_KEYS, on: signed, disabled: !model?.page, run: toggleSigns }] : []),
      ],
    ];
    return groups.filter((g) => g.length).flatMap((g, k) => (k ? [{ label: "", sep: true }, ...g] : g));
  }
  tool("btnOver", (at) => showMenu(at, overItems()));
  function responsive() {
    const side = HOSTED ? hostPanel.open && hostPanel.tab !== "docs"
      : sidePref === "1" ? true : sidePref === "0" ? false : innerWidth >= 1280;
    document.body.classList.toggle("no-side", !side);
    $("btnNav").classList.toggle("on", side);
    $("btnNav").setAttribute("aria-pressed", String(side));
    foldBars();
    fold(foot, 4);
  }
  $("btnNav").addEventListener("click", () => {
    sidePref = document.body.classList.contains("no-side") ? "1" : "0";
    try { localStorage.setItem("docxSide", sidePref); } catch { /* choix gardé pour la session */ }
    responsive();
    renderSide();
    layoutCards();
  });
  responsive();
  // Un mot, un compte ou un nom plus long : la rangée se replie de nouveau, ou
  // rend ce qu'elle avait replié.
  let foldFrame = 0;
  const widths = new ResizeObserver(() => { foldFrame ||= requestAnimationFrame(() => { foldFrame = 0; foldBars(); fold(foot, 4); }); });
  for (const row of [row1, row2, foot]) for (const el of Array.from(row.children)) if (!el.classList.contains("sp")) widths.observe(el);

  function currentPara(): Para | null {
    const sel = readSel();
    return sel && model ? model.paragraphs[sel.a.idx] || null : null;
  }
  /** Ce que les paragraphes choisis ont en commun ; `null` : ils diffèrent. */
  type Common = { style: string | null; align: string | null; line: number | null; before: number | null; after: number | null; left: number | null; first: number | null; right: number | null };
  const commonOf = (p: Para, k: number): Common => {
    const l = p.look || {};
    /** L'espace de ce côté, sauf si son style le retient entre lui et son voisin. */
    const shown = (step: -1 | 1, v = 0) => {
      const q = l.contextual ? model!.paragraphs[beside(k, step)] : null;
      return q && (q.style || "Normal") === (p.style || "Normal") && String(q.cell) === String(p.cell) ? 0 : v;
    };
    // Un interligne en points (« exactement », « au moins ») n'est pas un multiple.
    return { style: p.style || "Normal", align: p.align || l.align || "left", line: l.line_exact || l.line_min ? null : l.line ?? 1, before: shown(-1, l.before), after: shown(1, l.after), left: l.left ?? 0, first: l.first ?? 0, right: l.right ?? 0 };
  };
  function common(sel = readSel()): Common | null {
    if (!sel || !model) return null;
    let out: Common | null = null;
    for (const k of parasOf(sel)) {
      const p = model.paragraphs[k];
      if (!p) continue;
      const c = commonOf(p, k);
      if (!out) out = c;
      else for (const key of Object.keys(c) as (keyof Common)[]) if (out[key] !== c[key]) (out as Record<string, unknown>)[key] = null;
    }
    return out;
  }

  /** Ce que la barre dit déjà. Elle se relit à chaque pas du curseur : on n'écrit que ce qui change. */
  const said = new Map<string, unknown>();
  const news = (key: string, v: unknown) => said.get(key) !== v && !!said.set(key, v);
  /** Le texte d'un bouton que la page remet à jour toute seule : réécrit
   *  pendant l'appui, même à l'identique, il fait perdre le clic à WebKit. */
  const say = (id: string, html: string) => { if (news(id, html)) $(id).innerHTML = html; };
  /** Gras, italique, souligné : leur bouton de la barre et celui de la capsule. */
  const runs = ["b", "i", "u"].map((k) => [k, [fmtbar, selbar].map((el) => el.querySelector<HTMLElement>(`[data-run="${k}"]`)!)] as const);
  function syncToolbar(at = readSel()) {
    if (!model) return;
    // Le clavier est ailleurs (recherche, fiche) : la barre reste comme elle
    // est. Avant tout clic dans la page, elle montre son premier paragraphe.
    const sel = at || (said.has("ddStyle") ? null : { a: { idx: 0, off: 0 }, b: { idx: 0, off: 0 } });
    if (sel) {
      const c = common(sel), face = currentFace(sel);
      const field = (id: string, name: string, v: string) => {
        if (!news(id, v)) return;
        ($(id).firstElementChild as HTMLElement).textContent = v;
        $(id).setAttribute("aria-label", `${name} : ${v}`);
      };
      const press = (key: string, on: boolean, ...buttons: HTMLElement[]) => {
        if (news(key, on)) for (const b of buttons) { b.classList.toggle("on", on); b.setAttribute("aria-pressed", String(on)); }
      };
      field("ddStyle", "Style", c?.style ? styleLabel(model.styles.find((s) => s.id === c.style)?.name || c.style) : "–");
      field("ddFont", "Police", face?.font === null ? "–" : face?.font || "Police du style");
      field("ddSize", "Taille", face?.size ? frNum(face.size) : "–");
      for (const [k, both] of runs) press(k, !!(face as Props | null)?.[k], ...both);
      if (news("more", !!(face?.strike || face?.sup || face?.sub))) $("btnMore").classList.toggle("on", !!said.get("more"));
      press("bullets", allInList(true, sel), $("btnBullets"));
      press("numbers", allInList(false, sel), $("btnNumbers"));
      const f = figFloat(), al = ALIGN.find(([a]) => a === (f ? f.align : c?.align)) || ALIGN[0];
      if (news("align", al[0])) $("btnAlign").firstElementChild!.innerHTML = al[2];
      if (news("table", !!at && !!model.paragraphs[at.a.idx]?.cell)) { row2.classList.toggle("in-table", !!said.get("table")); foldBars(); }
      aimRuler(sel, c);
    }
    if (news("locked", locked())) {
      for (const b of row2.querySelectorAll("button")) if (b.id !== "btnOver") b.disabled = locked();
      ($("btnComment") as HTMLButtonElement).disabled = locked();
      if (locked()) holdBrush("");
    }
    if (at) countWords(at);
    // Annuler et Rétablir nomment leur geste, et s'éteignent quand il n'y en a pas.
    const { steps } = model, busy = pend.length > 0 || backlog.length > 0;
    for (const [id, name, key, what] of [["btnUndo", "Annuler", "⌘Z", steps?.undo], ["btnRedo", "Rétablir", "⇧⌘Z", steps?.redo]] as const) {
      const off = !!steps && !what && !(busy && id === "btnUndo");
      if (news(`${id}-off`, off)) ($(id) as HTMLButtonElement).disabled = off;
      const tip = `${name}${what && !busy ? ` : ${what}` : ""} (${key})`;
      if (news(id, tip)) $(id).dataset.tooltip = tip;
    }
  }

  async function decideAll(op: string, who?: string) {
    structural(async () => {
      const ok = await sendOp({ op, author: who ?? null });
      if (ok) status(op === "accept_all" ? "Modifications acceptées" : "Modifications refusées");
    });
  }

  // ------------------------------------------------------- marge de revue
  // À droite de la page : une fiche par commentaire, alignée sur son passage,
  // et une rangée par paragraphe retouché, qui s'ouvre sur ses modifications.
  /** `at` : place dans la page (voir `where`) ; `idx` : son paragraphe, 1e9 hors du texte. */
  type LaneItem = {
    key: string; kind: "chip" | "comment" | "draft"; idx: number; at: number; anchor?: HTMLElement | null; ids: number[]; author: string; done?: boolean;
    /** Un seul geste, à décider d'un coup : figure déplacée, rangées de tableau. */
    whole?: boolean;
  };
  let lane: LaneItem[] = [];
  let navOrder: string[] = [];
  let changeMap = new Map<number, Change>();
  /** Qui montrer en tête d'une rangée de suivis. */
  const lead = (ids: number[]) => { const c = changeMap.get(ids[0]); return c ? shownAuthor(c) : ""; };
  let commentMap = new Map<number, Comment>();
  const openChips = new Set<string>();
  /** Commentaire en cours d'écriture, sur un passage d'un paragraphe. */
  let draft: Span | null = null;
  /** Réponses en cours d'écriture, par fiche : un redessin ou Échap ne les perd pas. */
  const replyDrafts = new Map<string, string>();
  /** Message de l'utilisateur rouvert pour être modifié en place (le sien
   *  seulement : ce qu'un autre a écrit ne se modifie jamais). */
  let editing: { id: number; text: string } | null = null;
  // Brouillons de réponse de l'agent (Thierry, 2026-11-12 : « Brouillon,
  // signé Thierry ») : « Proposer » demande au chat une réponse que l'agent
  // pose hors du document (atelier_docx draft_reply) ; le sondage la verse
  // dans le champ, l'utilisateur la relit et l'envoie sous son nom.
  type AgentDraft = { text: string; author: string; at: number };
  let agentDrafts: Record<string, AgentDraft> = {};
  let agentDraftsSig = "";
  /** Commentaires dont on attend le brouillon, et depuis quand. */
  const asking = new Map<number, number>();
  /** Ses commentaires partis au chat pour vérification : depuis quand, le
   *  texte d'alors, et l'heure à laquelle l'agent a dit avoir fini. */
  const checking = new Map<number, { at: number; text: string; done?: number }>();
  /** Commentaires que l'agent vient de corriger : leur ancien texte, le
   *  temps que le passage changé luise. */
  const glowing = new Map<number, string>();
  const CHECK_TIMEOUT_MS = 10 * 60 * 1000;
  /** Brouillons écartés par « Arrêter » jusqu'à la prochaine demande. */
  const muted = new Set<number>();
  /** Suivis connus au moment de la demande : les nouveaux de l'agent sont ses corrections. */
  const fixBase = new Map<number, Set<number>>();
  const ASK_TIMEOUT_MS = 4 * 60_000;
  /** Suivis en cours de décision : un double-clic n'envoie pas deux fois. */
  const deciding = new Set<number>();
  const leader = $("leader");

  const KIND: Record<string, string> = {
    ins: "Insertion", del: "Suppression", moveTo: "Déplacé ici", moveFrom: "Déplacement", "paragraph-ins": "Paragraphe ajouté",
    "paragraph-del": "Paragraphes fusionnés", "row-ins": "Ligne ajoutée", "row-del": "Ligne supprimée", format: "Mise en forme", cell: "Cellule", edit: "Retouche",
  };
  const MONTHS = ["janv.", "févr.", "mars", "avr.", "mai", "juin", "juill.", "août", "sept.", "oct.", "nov.", "déc."];
  // Word inscrit l'heure locale suivie de « Z » : on la lit telle quelle.
  const when = (d?: string) => { const x = d ? new Date(d) : null; return x && !isNaN(+x) ? x : null; };
  const dateFr = (d?: string) => { const x = when(d); return x ? `${x.getUTCDate()} ${MONTHS[x.getUTCMonth()]}` : ""; };
  const timeFr = (d?: string) => { const x = when(d); return x ? `${x.getUTCHours()} h ${String(x.getUTCMinutes()).padStart(2, "0")}` : ""; };
  const nf = new Intl.NumberFormat("fr-CA").format;
  const pl = (n: number, one: string, many: string) => `${nf(n)} ${n > 1 ? many : one}`;
  const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
  const clip = (s: string, n = 140) => (cp(s) > n ? Array.from(s).slice(0, n).join("") + "…" : s);
  const firstName = (s: string) => (s || "Inconnu").split(/\s+/)[0];
  const initialsOf = (s: string) => s.split(/\s+/).map((w) => w[0] || "").join("").slice(0, 2).toUpperCase() || "?";
  const isTop = (c: Comment) => c.parent === undefined || c.parent === null;
  const avatar = (name: string, small = false, initials?: string) =>
    `<span class="av${small ? " s" : ""}" style="--who:${uiColor(name)}">${esc(initials || initialsOf(name || "?"))}</span>`;
  /** Suivi qui n'est qu'une part d'un geste groupé (son meneur le représente). */
  const follower = (c: Change) => c.group !== undefined && c.group !== c.id;
  /** Suivis comptés et parcourus : un geste groupé compte pour un. */
  let shownOf: Change[] | null = null;
  let shownIs: Change[] = [];
  function shownChanges(): Change[] {
    const all = model?.changes || [];
    if (all !== shownOf) { shownOf = all; shownIs = all.filter((c) => !follower(c)); }
    return shownIs;
  }
  /** Le texte d'un suivi ; le moteur dit « [image] » pour ce qui ne se lit pas. */
  const changeText = (c: Change) => oneLine(c.text).replace(/^\[(.)([^\]]*)\]$/, (_, a, b) => a.toUpperCase() + b);
  const isImage = (c: Change) => c.text === "[image]";
  const kindLabel = (c: Change) => (c.group !== undefined && c.kind !== "format" ? gestureOf(c).name : c.kind === "ins" ? (isImage(c) ? "Image ajoutée" : "Insertion") : c.kind === "del" ? (isImage(c) ? "Image supprimée" : "Suppression") : c.kind.startsWith("move") ? "Déplacement" : KIND[c.kind] || c.kind);
  type GestureWords = { sign: string; name: string; no: string; yes: string; refused: string; accepted: string };
  const OBJECT_WORDS: Record<string, GestureWords> = {
    "image": { sign: "+", name: "Image ajoutée", no: "Retirer l'image", yes: "Accepter l'ajout", refused: "Image retirée", accepted: "Ajout accepté" },
    "équation": { sign: "+", name: "Équation ajoutée", no: "Retirer l'équation", yes: "Accepter l'ajout", refused: "Équation retirée", accepted: "Ajout accepté" },
    "équation modifiée": { sign: "±", name: "Équation modifiée", no: "Remettre l'équation d'avant", yes: "Accepter la modification", refused: "Équation d'avant remise", accepted: "Modification acceptée" },
    "équation supprimée": { sign: "−", name: "Équation supprimée", no: "Garder l'équation", yes: "Accepter la suppression", refused: "Équation gardée", accepted: "Suppression acceptée" },
  };
  /** Les mots d'un geste de plusieurs suivis : son signe, son nom, ce que font
   *  ✕ et ✓, et ce qui s'est passé ensuite. */
  function gestureOf(c: Change): GestureWords {
    if (isMove(c)) {
      const mates = model!.changes.filter((x) => x.group === c.group), e = isTableMove(c) ? "" : "e";
      const what = isTableMove(c) ? "Tableau" : gestureName(c) === "équation déplacée" ? "Équation" : mates.every((x) => isImage(x) || x.kind.startsWith("paragraph-")) ? "Image" : "Figure";
      return { sign: "±", name: `${what} déplacé${e}`, no: "Remettre à sa place", yes: "Accepter le déplacement", refused: `${what} remis${e} à sa place`, accepted: "Déplacement accepté" };
    }
    if (isObject(c)) return OBJECT_WORDS[gestureName(c)];
    // Le moteur dit « tableau », « ligne de tableau » ou « 3 lignes de tableau ».
    const lead = changeById().get(c.group!)!, n = parseInt(lead.text, 10) || 1, gone = lead.kind === "row-del";
    const what = lead.text === "tableau" ? "tableau" : n > 1 ? "lignes" : "ligne", end = what === "lignes" ? "es" : what === "ligne" ? "e" : "";
    const the = what === "tableau" ? "le tableau" : what === "ligne" ? "la ligne" : "les lignes", one = what === "tableau" ? "Tableau" : what === "ligne" ? "Ligne" : "Lignes";
    return gone
      ? { sign: "−", name: `${n > 1 ? `${nf(n)} lignes` : one} supprimé${end}`, no: `Garder ${the}`, yes: "Accepter la suppression", refused: `${one} gardé${end}`, accepted: "Suppression acceptée" }
      : { sign: "+", name: `${n > 1 ? `${nf(n)} lignes` : one} ajouté${end}`, no: `Retirer ${the}`, yes: "Accepter l'ajout", refused: `${one} retiré${end}`, accepted: "Ajout accepté" };
  }

  // ---- où sont les suivis et les commentaires
  // Lu dans le modèle, une fois par état : la page n'est pas parcourue, et ce
  // qui est loin de l'écran compte comme le reste.
  /** Une place dans la page, en un nombre qui se compare : partie de la page,
   *  paragraphe, segment. Hors du texte : `NOWHERE`, après tout le reste. */
  const PART = 1e13, STEP = 1e6, NOWHERE = 1e15;
  type Where = {
    /** Premier passage de chaque suivi (sinon son paragraphe) et de chaque commentaire. */
    ch: Map<number, { at: number; idx: number }>;
    com: Map<number, { at: number; idx: number }>;
    /** Commentaires dont la Lecture, ou l'Original, montre au moins un bout de passage. */
    read: Set<number>;
    orig: Set<number>;
    /** Rang de chaque paragraphe, et où il commence. */
    idx: Map<string, number>;
    start: number[];
    /** Suivis de chaque paragraphe, dans l'ordre du texte ; ceux qui ne sont nulle part. */
    per: Map<number, number[]>;
    loose: number[];
  };
  let whereOf: Model | null = null;
  let whereIs: Where;
  function where(): Where {
    const m = model!;
    if (whereOf === m) return whereIs;
    const w: Where = { ch: new Map(), com: new Map(), read: new Set(), orig: new Set(), idx: new Map(), start: [], per: new Map(), loose: [] };
    const known = changeById(), body = m.body ?? m.paragraphs.length;
    const zones = new Map((m.headers || []).map((h) => [h.id, h] as const));
    const meet = (c: Change, k: number, seg: number) => {
      if (w.ch.has(c.id)) return;
      w.ch.set(c.id, { at: w.start[k] + seg, idx: k });
      if (c.group !== undefined) return;
      const l = w.per.get(k);
      if (l) l.push(c.id); else w.per.set(k, [c.id]);
    };
    m.paragraphs.forEach((p, k) => {
      if (!w.idx.has(p.id)) w.idx.set(p.id, k);
      // L'en-tête et le pied courants sont épinglés avant et après le texte.
      const z = p.story ? zones.get(p.story) : undefined;
      const part = !z ? (k < body ? 1 : 2) : m.page && z.which !== "default" ? 2 : z.kind === "footer" ? 3 : 0;
      w.start.push(part * PART + k * STEP);
      const mark = p.mark_change !== undefined && known.get(p.mark_change);
      if (mark) meet(mark, k, 0);
      p.segments.forEach((g, j) => {
        const c = g.change !== undefined && known.get(g.change);
        if (c) meet(c, k, j + 1);
        for (const id of g.comments || []) {
          if (!w.com.has(id)) w.com.set(id, { at: w.start[k] + j + 1, idx: k });
          if (!removedSeg(g) && !p.no_read) w.read.add(id);
          if (g.rev !== "ins" && g.rev !== "moveTo" && !p.no_original) w.orig.add(id);
        }
      });
    });
    // Mise en forme, rangée de tableau : rien dans le texte, mais un paragraphe.
    for (const c of m.changes) {
      if (w.ch.has(c.id)) continue;
      const k = c.paragraph ? w.idx.get(c.paragraph) : undefined;
      if (k !== undefined) meet(c, k, 0); else if (c.group === undefined) w.loose.push(c.id);
    }
    whereOf = m;
    return (whereIs = w);
  }

  function collectLane(): LaneItem[] {
    if (!model) return [];
    const m = model, w = where();
    const items: LaneItem[] = [];
    // Un geste de plusieurs suivis : une seule fiche, en face de la nouvelle
    // place d'une figure ou de la première des rangées.
    for (const c of m.changes) {
      if (c.group !== c.id) continue;
      const p = w.ch.get(c.id);
      items.push({ key: `g${c.id}`, kind: "chip", idx: p ? p.idx : 1e9, at: p ? p.at : NOWHERE, ids: [c.id], author: shownAuthor(c), whole: true });
    }
    // Modifications groupées par paragraphe. Un paragraphe copié peut porter
    // le même identifiant que l'original : chacun garde sa fiche.
    const taken = new Set<string>();
    for (const [idx, ids] of w.per) {
      const p = m.paragraphs[idx];
      let key = `p${p.para_id || p.id}`;
      if (taken.has(key)) key = `p${p.id}`;
      taken.add(key);
      items.push({ key, kind: "chip", idx, at: w.start[idx], ids, author: lead(ids) });
    }
    if (w.loose.length) items.push({ key: "loose", kind: "chip", idx: 1e9, at: NOWHERE, ids: w.loose, author: lead(w.loose) });
    // Fiches de commentaire : en face du premier passage surligné, sinon du paragraphe.
    for (const c of m.comments) {
      if (!isTop(c)) continue;
      const k = c.paragraph ? w.idx.get(c.paragraph) : undefined;
      const p = w.com.get(c.id) || (k !== undefined ? { at: w.start[k], idx: k } : { at: NOWHERE, idx: 1e9 });
      items.push({ key: `c${c.id}`, kind: "comment", idx: p.idx, at: p.at, ids: [c.id], author: c.author, done: c.done });
    }
    if (draft) items.push({ key: "draft", kind: "draft", idx: draft.idx, at: w.start[draft.idx] ?? NOWHERE, ids: [], author });
    return items;
  }
  /** Le passage d'une fiche dans la page, retrouvé si la frappe l'a redessiné
   *  ou décalé ; sinon son paragraphe, ou ce qui se voit à sa place. */
  function anchorOf(it: LaneItem): HTMLElement | null {
    if (it.anchor?.isConnected) return it.anchor;
    const id = it.ids[0], now = it.anchor === undefined || it.kind === "draft" ? undefined : where()[it.kind === "chip" ? "ch" : "com"].get(id);
    const k = now ? now.idx : it.idx, p = model!.paragraphs[k] ? paraNode(seenAt(k)) : null;
    return (it.anchor = (it.kind === "comment" && p?.querySelector<HTMLElement>(`.cmt[data-c~="${id}"]`)) || p);
  }

  /** Le passage d'un commentaire, à citer dans sa fiche : seulement quand la
   *  page ne le montre pas (il n'existe plus, ou la vue choisie le cache). */
  function lostQuote(c: Comment): string {
    const w = where(), seen = view === "final" ? w.read : view === "original" ? w.orig : w.com;
    if (seen.has(c.id)) return "";
    // Le modèle ne cite pas un passage tout barré : la page l'a encore.
    const at = w.com.get(c.id), segs = at ? model!.paragraphs[at.idx].segments : [];
    return oneLine(about(c, c.quote || segs.filter((g) => g.comments?.includes(c.id)).map((g) => g.text).join("")));
  }
  /** Ce que désigne un commentaire : son passage, ou le nom de sa figure (« Figure 2.4 »), qui n'a pas de mots. */
  function about(c: Comment, words = c.quote): string {
    const idx = words.trim() === FIG && c.paragraph ? idxOfRef(model!, c.paragraph) : -1;
    return model!.paragraphs[idx]?.segments.some((g) => g.media && g.comments?.includes(c.id)) ? figCalled(idx).name : words;
  }
  function commentHTML(c: Comment, on: boolean): string {
    if (c.done && !on) return `<div class="cc dn" role="button" tabindex="0" aria-label="Commentaire réglé de ${esc(firstName(c.author))} : ${esc(clip(oneLine(c.text), 80))}">${ic("circleCheck", 14)}<span>${esc(oneLine(c.text))}</span></div>`;
    // Dans une version d'avant, le fil se lit seulement.
    const write = on && !peek;
    // Une seule grille : l'avatar dans sa colonne, et tout le reste aligné sous
    // le nom. La date suit le nom ; le bout de la ligne est aux gestes.
    const head = (who: string, ini: string, d: string, id: number, end = "") =>
      `<div class="hd">${avatar(who, false, ini)}<span class="nm">${esc(firstName(who))}</span><span class="dt">${d}</span><span class="end">${write ? tools(id) : ""}${end}</span></div>`;
    const replies = model!.comments.filter((r) => r.parent === c.id);
    // Carte ouverte : au survol d'un message, ses icônes paraissent au bout de
    // sa ligne. Ce qu'on y supprime est ce message-là ; la poubelle du
    // commentaire de tête supprime le fil (l'infobulle dit combien).
    const tools = (id: number) => {
      const x = commentMap.get(id);
      if (!x) return "";
      const root = id === c.id;
      const mine = x.author === author;
      const n = 1 + replies.length;
      const del = root
        ? (n > 1 ? `Supprimer le fil · ${pl(n, "message", "messages")}` : "Supprimer le commentaire")
        : mine ? "Supprimer cette réponse" : `Supprimer la réponse de ${firstName(x.author)}`;
      let b = "";
      if (root && !ribbons.has(id)) b += `<button class="mini" data-act="bookmark" aria-label="Poser un ruban" data-tooltip="Poser un ruban (⌘D)">${ic("ruban", 14)}</button>`;
      if (root) b += `<button class="mini" data-act="ask" aria-label="Envoyer au chat" data-tooltip="Envoyer au chat">${ic("chat", 14)}</button>`;
      if (mine && !c.done) b += `<button class="mini" data-act="edit" data-cid="${id}" aria-label="Modifier ton message" data-tooltip="Modifier">${ic("pen", 14)}</button>`;
      b += `<button class="mini no" data-act="del-msg" data-cid="${id}" aria-label="${esc(del)}" data-tooltip="${esc(del)}">${ic("trash", 14)}</button>`;
      return `<span class="mo">${b}</span>`;
    };
    // Le point de tête ne dit qu'une chose : l'agent a touché ce fil et la
    // carte n'a pas encore été ouverte (l'avatar porte déjà la couleur de l'auteur).
    const nl = unread.has(c.id) && !on ? `<i class="nl" data-tooltip="Touchée par l'agent, pas encore lue"></i>` : "";
    // Ruban : plein et coloré sur un fil marqué, fantôme au survol d'une fiche
    // fermée ; ouverte, il se pose d'une icône, avec les autres gestes.
    const col = ribbons.get(c.id);
    let h = peek ? "" : col
      ? `<button class="rb on" data-act="bookmark" data-tab="${col}" aria-haspopup="menu" aria-label="Ruban ${tabName(col).toLowerCase()} : changer la couleur ou retirer" data-tooltip="Couleur du ruban"></button>`
      : on ? "" : `<button class="rb" data-act="bookmark" aria-label="Poser un ruban" data-tooltip="Poser un ruban (⌘D)"></button>`;
    const q = lostQuote(c);
    if (q) h += `<div class="qt">« ${esc(clip(q, 120))} »</div>`;
    // Ses propres messages s'ouvrent d'un clic pour être modifiés en place.
    const text = (x: Comment) => {
      if (write && editing?.id === x.id) {
        return `<textarea class="c-input c-edit" rows="2" aria-label="Modifier ton message">${esc(x.text.trim())}</textarea>
          <div class="ac"><button class="btn q" data-act="edit-cancel">Annuler</button><button class="btn p" data-act="edit-save">Enregistrer</button></div>`;
      }
      const body = glowing.has(x.id) ? marked(glowing.get(x.id)!, x.text.trim()) : esc(x.text.trim());
      if (write && !c.done && x.author === author) return `<p class="tx mine" data-act="edit" data-cid="${x.id}" role="button" tabindex="0" aria-label="Modifier ton message">${body}</p>`;
      return `<p class="tx" data-cid="${x.id}">${body}</p>`;
    };
    const inEdit = on && editing !== null && (editing.id === c.id || replies.some((r) => r.id === editing!.id));
    // Au bout de la première ligne, l'état du fil ouvert : corrections de
    // l'agent, Résoudre. Fermée, la fiche dit combien de réponses après la date.
    let end = nl;
    if (write && !inEdit) {
      // Un remplacement = un retrait et un ajout : on compte les passages touchés.
      const fixed = new Set(agentFixes(c.id).map((id) => { const x = changeMap.get(id); return x && x.group === undefined && x.paragraph ? x.paragraph : `#${headOf(id)}`; })).size;
      const fixTip = fixed === 1 ? "1 correction de Claude en suivi · voir" : `${fixed} corrections de Claude en suivi · voir`;
      if (fixed) end += `<button class="mini fx" data-act="see-fix" aria-label="${fixTip}" data-tooltip="${fixTip}">${ic("pen", 14)}<span>${fixed}</span></button>`;
      end += c.done
        ? `<button class="mini rs on" data-act="reopen" aria-label="Rouvrir" data-tooltip="Rouvrir">${ic("circleCheck", 16)}</button>`
        : `<button class="mini rs" data-act="resolve" aria-label="Résoudre" data-tooltip="Résoudre">${ic("check", 16)}</button>`;
    }
    const more = !on && replies.length ? pl(replies.length, "réponse", "réponses") : "";
    h += head(c.author, c.initials, [dateFr(c.date), more].filter(Boolean).join(" · "), c.id, end);
    // Son propre commentaire : une icône à côté du texte le fait vérifier
    // dans le chat ; trois points tant que l'agent n'a pas fini.
    const mineTop = write && !c.done && c.author === author && editing?.id !== c.id;
    if (mineTop) {
      const busy = checking.has(c.id) && !checking.get(c.id)!.done;
      const vf = busy
        ? `<button class="vf busy" data-act="check" aria-label="Vérification en cours dans le chat" data-tooltip="Vérification en cours"><span class="dots" aria-hidden="true"><i></i><i></i><i></i></span></button>`
        : `<button class="vf" data-act="check" aria-label="Vérifier dans le chat" data-tooltip="Vérifier dans le chat">${ic("verif", 14)}</button>`;
      h += `<div class="c-line">${text(c)}${vf}</div>`;
    } else h += text(c);
    if (on) for (const r of replies) h += `<div class="rp">${head(r.author, r.initials, dateFr(r.date) || "À l'instant", r.id)}${text(r)}</div>`;
    if (write && !inEdit) {
      const field = `<textarea class="c-input" rows="1" placeholder="Répondre…" aria-label="Répondre à ${esc(firstName(c.author))}"></textarea>`;
      // Dans le champ : la flèche envoie la réponse (dès qu'il y a du texte) ;
      // le robot demande un brouillon à l'agent, ce qui est tapé lui servant de consigne.
      const send = `<button class="mini up" data-act="reply" aria-label="Envoyer la réponse" data-tooltip="Envoyer (⌘↵)">${ic("send", 16)}</button>`;
      const bot = `<button class="mini pb" data-act="propose" aria-label="Proposer une réponse" data-tooltip="Proposer une réponse">${ic("bot", 16)}</button>`;
      const ad = c.done || muted.has(c.id) ? null : agentDrafts[String(c.id)] || null;
      const waiting = !c.done && asking.has(c.id);
      if (waiting) {
        h += `<div class="c-wait" role="status"><span>Rédaction du brouillon</span><span class="dots" aria-hidden="true"><i></i><i></i><i></i></span><span class="in ic"><button class="mini sp" data-act="stop" aria-label="Arrêter le brouillon" data-tooltip="Arrêter le brouillon">${ic("stop", 16)}</button></span></div>`;
      } else if (ad) {
        // Le brouillon est simplement dans le champ : ↻ en redemande un autre,
        // la flèche l'envoie. Aucune ligne de plus autour.
        const again = `<button class="mini ag" data-act="redo" aria-label="Demander une autre formulation" data-tooltip="Autre formulation">${ic("again", 16)}</button>`;
        const dfield = field.replace(/aria-label="[^"]*"/, `aria-label="Brouillon de ${esc(firstName(ad.author))} à relire, réponse à ${esc(firstName(c.author))}"`);
        h += `<div class="c-field ad">${dfield}<span class="by">Brouillon de ${esc(firstName(ad.author))}</span><span class="in ic">${again}${send}</span></div>`;
      } else {
        h += `<div class="c-field${c.done ? "" : " ask"}">${field}<span class="in ic">${c.done ? "" : bot}${send}</span></div>`;
      }
    }
    const cls = `cc${col ? " bm" : ""}`;
    return on ? `<div class="${cls}">${h}</div>` : `<div class="${cls}" role="button" tabindex="0" aria-label="${nl ? "Pas encore lu. " : ""}Commentaire de ${esc(firstName(c.author))} : ${esc(clip(oneLine(c.text), 80))}">${h}</div>`;
  }
  function draftHTML(): string {
    return `<div class="cc"><div class="hd">${avatar(author)}<span class="nm">${esc(firstName(author))}</span></div>
      <textarea class="c-input" rows="2" placeholder="Écrire un commentaire…" aria-label="Commentaire"></textarea>
      <div class="ac"><button class="btn q" data-act="cancel">Annuler</button><button class="mini" data-act="ask" aria-label="Envoyer au chat" data-tooltip="Envoyer le passage et la note au chat">${ic("chat", 14)}</button><button class="btn p" data-act="post">Commenter</button></div></div>`;
  }
  /** Signe d'une rangée, à la teinte de l'auteur, dans la colonne des avatars. */
  const signOf = (who: string, sign: string) => `<span class="k" style="--who:${uiColor(who)}" aria-hidden="true">${sign}</span>`;
  function chipHTML(it: LaneItem, open: boolean): string {
    const lead = it.whole ? changeMap.get(it.ids[0]) : undefined;
    if (lead) {
      const g = gestureOf(lead), at = lead.date ? `${dateFr(lead.date)}, ${timeFr(lead.date)}` : "";
      return `<div class="ch mv"><div class="row" data-act="show" role="button" tabindex="0" aria-label="${g.name} par ${esc(firstName(it.author))} : montrer dans la page">${signOf(it.author, g.sign)}<span class="lbl"><b>${g.name}</b>${at ? `<small>${at}</small>` : ""}</span>
        <span class="gr"><button class="mini no" data-act="rejectAll" aria-label="Refuser : ${g.no[0].toLowerCase()}${g.no.slice(1)}" data-tooltip="${g.no}">${ic("x", 14)}</button><button class="mini ok" data-act="acceptAll" aria-label="${g.yes}" data-tooltip="${g.yes}">${ic("check", 14)}</button></span></div></div>`;
    }
    const list = it.ids.map((id) => changeMap.get(id)).filter(Boolean) as Change[];
    const n = list.length;
    const wordsOf = (c: Change) => {
      const del = c.kind === "del" || c.kind === "moveFrom";
      const sign = c.kind === "ins" || c.kind === "moveTo" ? "+" : del ? "−" : "¶";
      const what = KIND[c.kind] || c.kind, said = clip(oneLine(c.text), 80);
      const label = sign === "¶" ? (/^¶?$/.test(said) || said.toLowerCase() === what.toLowerCase() ? what : `${what} · ${said}`) : (changeText(c) || (c.kind.startsWith("move") ? "Déplacement" : "Espace"));
      return { del, sign, label };
    };
    // Seule dans son paragraphe, une modification se lit telle quelle : rien à déplier.
    if (n === 1 && it.key !== "loose") {
      const c = list[0], { del, sign, label } = wordsOf(c), short = esc(clip(label, 60));
      const tip = `${c.author}${proposer(c) ? ` · proposé par ${proposer(c)}` : ""} · ${kindLabel(c)}${c.date ? ` · ${dateFr(c.date)}, ${timeFr(c.date)}` : ""}`;
      return `<div class="ch mv one${del ? " d" : ""}"><div class="row" data-act="show" role="button" tabindex="0" aria-label="${kindLabel(c)} par ${esc(firstName(it.author))} : ${short}" data-tooltip="${esc(tip)}">${signOf(it.author, sign)}<span class="lbl">${esc(clip(label, 120))}</span>
        <span class="gr"><button class="mini no" data-act="rejectAll" aria-label="Refuser : ${short}" data-tooltip="Refuser">${ic("x", 14)}</button><button class="mini ok" data-act="acceptAll" aria-label="Accepter : ${short}" data-tooltip="Accepter">${ic("check", 14)}</button></span></div></div>`;
    }
    // Fermée, la rangée est un seul arrêt du clavier ; ouverte, ses boutons aussi.
    const tab = open ? "" : ' tabindex="-1"';
    let h = `<div class="row" data-act="toggle" role="button" tabindex="0" aria-expanded="${open}" aria-label="${pl(n, "modification", "modifications")} de ${esc(firstName(it.author))}">${signOf(it.author, "±")}<span class="lbl"><b>${nf(n)}</b><span class="wd"> ${n > 1 ? "modifications" : "modification"}${it.key === "loose" ? " hors du texte" : ""}</span></span>
      <span class="gr"><button class="mini no" data-act="rejectAll"${tab} aria-label="Tout refuser dans ce paragraphe" data-tooltip="Tout refuser ici">${ic("x", 14)}</button><button class="mini ok" data-act="acceptAll"${tab} aria-label="Tout accepter dans ce paragraphe" data-tooltip="Tout accepter ici">${ic("check", 14)}</button></span>
      <span class="cv">${ic("down", 14)}</span></div>`;
    if (open) {
      h += `<div class="lst">${list.map((c) => {
        const { del, sign, label } = wordsOf(c);
        const tip = `${c.author}${proposer(c) ? ` · proposé par ${proposer(c)}` : ""} · ${kindLabel(c)}${c.date ? ` · ${dateFr(c.date)}, ${timeFr(c.date)}` : ""}`;
        return `<div class="cr${del ? " d" : ""}" data-ch="${c.id}" data-act="show" data-tooltip="${esc(tip)}"><span class="k" style="--who:${uiColor(shownAuthor(c))}">${sign}</span><span class="t">${esc(clip(label, 120))}</span><span class="gr"><button class="mini no" data-act="reject" aria-label="Refuser : ${esc(clip(label, 60))}">${ic("x", 14)}</button><button class="mini ok" data-act="accept" aria-label="Accepter : ${esc(clip(label, 60))}">${ic("check", 14)}</button></span></div>`;
      }).join("")}</div>`;
    }
    return `<div class="ch${open ? " open" : ""}">${h}</div>`;
  }

  /** Avant/après dans le document, pour ordonner fiches et navigation. */
  const byPosition = (a: LaneItem, b: LaneItem) => a.at - b.at || (a.ids[0] ?? 0) - (b.ids[0] ?? 0);

  /** Commentaire de tête du fil : une réponse a son propre ancrage dans la
   *  page, mais c'est la tête qui porte l'état « résolu » (Word comme nous). */
  function threadOf(id: number): Comment | undefined {
    let c = commentMap.get(id);
    for (let n = 0; c && c.parent != null && n < 32; n++) {
      const up = commentMap.get(c.parent);
      if (!up) break;
      c = up;
    }
    return c;
  }
  // ---- les fiches près de la vue
  // Un long manuscrit en porte des centaines. Toutes ont leur place dans la
  // marge (`stack`), par le calcul ; seules celles qu'on va voir ont un
  // élément, que le défilement amène et retire. Un document court les garde toutes.
  type Slot = { it: LaneItem; y: number; h: number; pos: number };
  let stack: Slot[] = [];
  /** Étendue de la marge déjà servie (px sous son haut). */
  let dealt: [number, number] = [0, 0];
  /** Les fiches qui ont leur élément, et ce que chacune montre. */
  const cards = new Map<string, HTMLElement>();
  const cardHTML = new WeakMap<HTMLElement, string>();
  /** Défilement des listes ouvertes dont la fiche est loin. */
  const listTops = new Map<string, number>();
  /** De quoi ouvrir la marge d'office : le compte de commentaires du pied. */
  const laneCalls = () => lane.some((it) => it.kind === "comment" && !it.done);
  /** Sans lui, aucune fiche : une modification ne se montre qu'en Révision. */
  const laneShown = (it: LaneItem) => it.kind !== "chip" || view === "revue";

  /** Hauteurs mesurées, par genre de fiche : une fiche loin de l'écran prend
   *  celle de ses semblables, et la sienne en arrivant. */
  const seenH = new Map<string, number>();
  const ruler = document.createElement("canvas").getContext("2d");
  const textW = new Map<string, number>();
  function widthOf(s: string): number {
    const t = s.slice(0, 160);
    let w = textW.get(t);
    if (w === undefined) {
      if (ruler && !textW.size) ruler.font = `12px ${getComputedStyle(cardsEl).fontFamily}`;
      if (textW.size > 4000) textW.clear();
      textW.set(t, (w = ruler ? ruler.measureText(t).width : t.length * 6));
    }
    return w;
  }
  /** Une rangée qui se déplie : plusieurs modifications dans le paragraphe. */
  const opens = (it: LaneItem) => !it.whole && (it.ids.length > 1 || it.key === "loose");
  /** Ce qui décide de la hauteur d'une fiche fermée : son genre et ses lignes. */
  function shapeOf(it: LaneItem): string {
    if (it.kind === "chip") return openChips.has(it.key) && opens(it) ? `open${Math.min(it.ids.length, 10)}` : "chip";
    const c = it.kind === "comment" && commentMap.get(it.ids[0]);
    if (!c || c.done) return "done";
    return `c${lostQuote(c) ? 1 : 0}${widthOf(oneLine(c.text)) > laneW - 52 ? 2 : 1}`;
  }
  function likelyH(it: LaneItem): number {
    const k = shapeOf(it), h = seenH.get(k);
    if (h) return h;
    if (k.startsWith("open")) return 36 + 28 * Math.min(it.ids.length, 9);
    return k[0] !== "c" || k === "chip" ? 32 : 36 + 24 * Number(k[1]) + 18 * Number(k[2]);
  }

  /** Met dans sa fiche ce qu'elle montre ; rien ne se réécrit si rien n'a changé. */
  function fillCard(el: HTMLElement, it: LaneItem) {
    const on = it.key === focusKey;
    const html = it.kind === "chip" ? chipHTML(it, openChips.has(it.key)) : it.kind === "draft" ? draftHTML() : commentHTML(commentMap.get(it.ids[0])!, on);
    if (cardHTML.get(el) !== html) {
      const ta = el.querySelector("textarea");
      const was = ta ? ta.value : "";
      el.innerHTML = html;
      cardHTML.set(el, html);
      const next = el.querySelector<HTMLTextAreaElement>("textarea:not(.c-edit)");
      const back = it.kind === "draft" ? was : replyDrafts.get(it.key) || "";
      if (next && back) next.value = back;
      if (next) fitInput(next);
      const ed = el.querySelector<HTMLTextAreaElement>("textarea.c-edit");
      if (ed && editing) { ed.value = editing.text; fitInput(ed); }
    }
    el.classList.toggle("on", on);
    el.classList.toggle("grp", it.kind === "chip");
    if (it.kind === "chip") {
      const ids = it.ids.join(" ");
      if (el.dataset.ids !== ids) el.dataset.ids = ids;
    }
  }
  /** Fiche qui a la main : la marge ne la retire pas sous le clavier. */
  const heldCard = () => { const a = document.activeElement; return a && cardsEl.contains(a) ? (a.closest(".it") as HTMLElement | null)?.dataset.key : undefined; };
  /** Ces fiches paraissent à leur place, sans venir du haut de la marge. */
  function landCards(els: HTMLElement[]) {
    if (!els.length) return;
    for (const el of els) el.style.transition = "none";
    requestAnimationFrame(() => { for (const el of els) el.style.transition = ""; });
  }
  /** Donne un élément aux fiches de `near`, le retire aux autres ; ce qui est
   *  déjà en place n'est pas touché. Rend les nouvelles. */
  function dealCards(near: (it: LaneItem) => boolean): HTMLElement[] {
    const want = lane.filter((it) => laneShown(it) && near(it));
    const keys = new Set(want.map((it) => it.key));
    for (const [key, el] of Array.from(cards)) {
      if (keys.has(key)) continue;
      const l = el.querySelector(".lst");
      if (l && l.scrollTop) listTops.set(key, l.scrollTop); else listTops.delete(key);
      cards.delete(key);
      el.remove();
    }
    const news: HTMLElement[] = [];
    let at = cardsEl.firstElementChild;
    for (const it of want) {
      let el = cards.get(it.key);
      if (el && el === at) { at = at.nextElementSibling; continue; }
      const fresh = !el;
      if (!el) {
        el = document.createElement("div");
        el.className = "it";
        el.dataset.key = it.key;
        cards.set(it.key, el);
        news.push(el);
      }
      cardsEl.insertBefore(el, at);
      if (!fresh) continue;
      fillCard(el, it);
      const top = listTops.get(it.key), l = top ? el.querySelector(".lst") : null;
      if (l) l.scrollTop = top!;
    }
    landCards(news);
    return news;
  }

  function renderCards() {
    if (!model) return;
    changeMap = changeById();
    commentMap = new Map(model.comments.map((c) => [c.id, c] as const));
    if (!peek) settleChecks();
    lane = collectLane();
    navOrder = lane.filter((it) => it.kind === "comment" && !it.done).sort(byPosition).map((it) => it.key);
    const byKey = new Map(lane.map((it) => [it.key, it] as const));
    if (focusKey && !byKey.has(focusKey)) focusKey = "";
    const open = byKey.get(focusKey);
    if (open?.kind === "comment") { markSeen(open.ids[0]); noteOpened(open.ids[0]); }
    // Ce que la marge tient en main avant le redessin : réponses en cours,
    // focus et sélection dans une zone de saisie, défilement des listes.
    for (const [key, el] of cards) {
      const ta = el.querySelector<HTMLTextAreaElement>("textarea:not(.c-edit)");
      if (ta && key !== "draft") { if (ta.value) replyDrafts.set(key, ta.value); else replyDrafts.delete(key); }
      const ed = el.querySelector<HTMLTextAreaElement>("textarea.c-edit");
      if (ed && editing) editing.text = ed.value;
    }
    // Une sélection dans le texte d'une bulle survit au redessin de sa fiche.
    const keepBub = readBubbleSel();
    const act = document.activeElement as HTMLElement | null;
    const keep = act && cardsEl.contains(act) ? { key: heldCard(), ta: act.tagName === "TEXTAREA", s: (act as HTMLTextAreaElement).selectionStart, e: (act as HTMLTextAreaElement).selectionEnd } : null;
    // Les fiches en place gardent leur élément : une réponse du disque ne
    // reconstruit que ce qui a bougé. La fiche ouverte a toujours le sien ;
    // les autres viennent avec leur place (`placeCards`).
    for (const [key, el] of cards) {
      const it = byKey.get(key), l = el.querySelector(".lst"), top = l ? l.scrollTop : 0;
      if (!it || !laneShown(it)) continue;
      fillCard(el, it);
      const now = top ? el.querySelector(".lst") : null;
      if (now && now.scrollTop !== top) now.scrollTop = top;
    }
    dealCards((it) => cards.has(it.key) || it.key === focusKey || it.kind === "draft");
    if (keepBub && !readBubbleSel()) {
      rebaseBub(keepBub);
      const r = bubRange(keepBub);
      const sl = getSelection();
      if (r && sl) { sl.removeAllRanges(); sl.addRange(r); } else bubbar.classList.remove("show");
    }
    if (keep?.key && keep.ta) {
      const t = cards.get(keep.key)?.querySelector("textarea");
      if (t && t !== document.activeElement) { t.focus({ preventScroll: true }); try { t.setSelectionRange(keep.s, keep.e); } catch { /* zone remplacée */ } }
    }
    // Passages commentés : actif en évidence, réglés sans fond.
    const active = focusKey.startsWith("c") ? Number(focusKey.slice(1)) : -1;
    for (const el of Array.from(paper.querySelectorAll<HTMLElement>(".cmt[data-c]"))) {
      const ids = el.dataset.c!.split(" ").map(Number);
      el.classList.toggle("done", ids.every((id) => threadOf(id)?.done !== false));
      el.classList.toggle("on", ids.some((id) => threadOf(id)?.id === active));
    }
    // Projecteur (2026-11-16) : une fiche ouverte, les autres et leurs passages reculent.
    document.body.classList.toggle("c-spot", !!focusKey);
    paintDraft();
    layoutCards();
    renderSide();
    if (!linesFrame) paintNotes();
  }

  function layoutCards() {
    const b = document.body.classList;
    // La marge prend sa largeur (fiches + 48 px) : si la page doit alors tomber sous 75 %, les
    // fiches passent en fenêtre et la page garde sa taille.
    // Le bouton « Commentaires » peut la fermer (laneOff) ou, faute de place,
    // la poser par-dessus la page (lane-over) ; pendant que l'app élargit le
    // panneau (holdPt), elle reste ouverte et se dévoile avec lui.
    const pg = model?.page;
    if (!pg) holdPlace();
    const room = scroller.clientWidth - 24 - laneW - 48;
    // La règle ne regarde pas le zoom : zoomer n'ouvre ni ne ferme la marge.
    const narrow = !holdPt && (innerWidth < 760 || (!!pg && room < paperWide() * PT * 0.75));
    if (autoLane && pg && scroller.clientWidth) {
      autoLane = false;
      if (narrow && !laneOff && !verOn && parent !== window && laneCalls() && !paneWait) window.setTimeout(() => openLane(true));
    }
    if (!narrow) laneOver = false;
    const any = lane.some(laneShown);
    if (model) laneHere ??= laneAsked ? any : laneCalls();
    // Le panneau Versions prend la colonne de la marge, avec la même règle de
    // place (faute de place, il passe sous la page) ; la marge, qui n'a rien
    // oublié, la retrouve quand il se ferme.
    b.remove("ver-wait");
    b.toggle("ver-under", verOn && narrow);
    b.toggle("no-lane", verOn || b.contains("ver-out") || laneOff || (any && !laneHere) || (narrow && !laneOver));
    b.toggle("lane-over", !verOn && !laneOff && !!laneHere && narrow && laneOver);
    if (!b.contains("no-lane")) { b.remove("lane-pop"); cardsEl.style.removeProperty("width"); cardsEl.style.removeProperty("top"); }
    // Sans fiche à montrer, la marge disparaît : la page reprend la largeur du panneau.
    b.toggle("no-margin", !laneHere || b.contains("no-lane"));
    syncLaneBtn();
    if (fitPage()) return;
    if (!pg && !linesFrame) restorePlace();
    placeCards();
  }

  /** Rectangle du passage d'une fiche ; le paragraphe sert de repli quand le
   *  passage est masqué (Lecture, Original). */
  function anchorRect(it: LaneItem, line = false, paperRect?: DOMRect): DOMRect | null {
    const a = anchorOf(it);
    if (!a) return null;
    if (!awake(a)) return farRect(a, line, paperRect);
    if (!line) { const q = a.getClientRects()[0]; if (q) return q; }
    const p = line ? a : (a.closest(".d-p") as HTMLElement | null);
    if (!p) return null;
    const r = p.getBoundingClientRect();
    return r.height ? r : null;
  }

  // Poignée de la marge : au repos rien, au survol la pastille des
  // séparateurs d'Atelier. Tirer vers la gauche élargit les fiches, vers la
  // droite les resserre ; la page suit comme pour un panneau (étirée pendant
  // le geste, remise en page au lâcher).
  laneGrip = document.createElement("div");
  laneGrip.id = "laneGrip";
  laneGrip.setAttribute("role", "separator");
  laneGrip.setAttribute("aria-orientation", "vertical");
  laneGrip.setAttribute("aria-label", "Largeur de la marge des commentaires");
  laneGrip.setAttribute("aria-valuemin", String(LANE_MIN));
  laneGrip.setAttribute("aria-valuemax", String(LANE_MAX));
  laneGrip.tabIndex = 0;
  scroller.parentElement!.appendChild(laneGrip);
  function placeLaneGrip() {
    if (!laneGrip) return;
    const x = `${scroller.offsetLeft + cardsEl.offsetLeft - scroller.scrollLeft - 12}px`;
    if (laneGrip.style.left !== x) laneGrip.style.left = x;
    laneGrip.setAttribute("aria-valuenow", String(laneW));
  }
  function setLaneW(w: number, save: boolean) {
    laneW = Math.max(LANE_MIN, Math.min(LANE_MAX, Math.round(w)));
    document.documentElement.style.setProperty("--lane", `${laneW}px`);
    if (save) { try { localStorage.setItem("docxLaneW", String(laneW)); } catch { /* largeur gardée pour la session */ } }
    layoutCards();
  }
  laneGrip.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const grip = laneGrip!;
    grip.setPointerCapture(e.pointerId);
    const startX = e.clientX, startW = laneW;
    let x = startX, frame = 0;
    paneDragging = true;
    document.body.classList.add("lane-drag");
    const move = (ev: PointerEvent) => {
      x = ev.clientX;
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; setLaneW(startW - (x - startX), false); });
    };
    const up = () => {
      grip.removeEventListener("pointermove", move);
      grip.removeEventListener("pointerup", up);
      grip.removeEventListener("pointercancel", up);
      if (frame) { cancelAnimationFrame(frame); frame = 0; }
      document.body.classList.remove("lane-drag");
      paneDragging = false;
      setLaneW(startW - (x - startX), true);
      settleStretch();
    };
    grip.addEventListener("pointermove", move);
    grip.addEventListener("pointerup", up);
    grip.addEventListener("pointercancel", up);
  });
  // Double-clic : largeur d'origine ; flèches : 16 px par pas.
  laneGrip.addEventListener("dblclick", () => setLaneW(LANE_W, true));
  laneGrip.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    setLaneW(laneW + (e.key === "ArrowLeft" ? 16 : -16), true);
  });
  // Défilement horizontal seulement (page plus large que le panneau) : une
  // mise en place par image, et rien quand seul le défilement vertical bouge.
  let gripScrollX = scroller.scrollLeft, gripFrame = 0;
  scroller.addEventListener("scroll", () => {
    if (gripFrame || scroller.scrollLeft === gripScrollX) return;
    gripFrame = requestAnimationFrame(() => { gripFrame = 0; gripScrollX = scroller.scrollLeft; placeLaneGrip(); });
  }, { passive: true });

  /** Du haut d'une fiche au milieu de sa première ligne : la fiche ouverte a
   *  un cadre, son texte ne bouge pas en s'ouvrant. */
  const headAt = (it: LaneItem) => (it.key === focusKey ? 22 : 18);
  /** Hauteur en face de laquelle une fiche veut être, `base` étant le haut de
   *  la marge ; rien si son passage n'est pas dans la page. */
  function wantedY(it: LaneItem, base: number, dr: Range | null, paperRect: DOMRect): number | null {
    if (it.kind === "draft" && dr) {
      const q = dr.getClientRects()[0] || dr.getBoundingClientRect();
      return q.top + q.height / 2 - base - 22;
    }
    if (it.kind !== "chip") {
      const q = anchorRect(it, false, paperRect);
      return q && q.top + Math.min(q.height, 24) / 2 - base - headAt(it);
    }
    // Rangée centrée sur la première ligne du paragraphe.
    const r = anchorRect(it, true, paperRect);
    if (!r) return null;
    if (model!.page) {
      const { due, ink } = lineOf(it.anchor!);
      return r.top + (spaceOf(it.anchor!) + due + ink / 2) * kNow() - base - 16;
    }
    const cs = getComputedStyle(it.anchor!);
    return r.top + (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.lineHeight) || 20) / 2 - base - 16;
  }
  /** Sans passage à l'écran : au bas de la pile. */
  const LAST = 1e12;
  /** Empile les fiches : chacune en face de son passage, jamais l'une sur
   *  l'autre. Rend le rang de la fiche active, qui reste en face du sien
   *  pendant que les autres s'écartent. */
  function pile(): number {
    const GAP_Y = 4, k = stack.findIndex((r) => r.it.key === focusKey);
    let bottom = 0;
    if (k >= 0) {
      stack[k].pos = stack[k].y === LAST ? 0 : Math.max(0, stack[k].y);
      let top = stack[k].pos - 8;
      for (let i = k - 1; i >= 0; i--) { stack[i].pos = Math.min(stack[i].y, top - stack[i].h); top = stack[i].pos - GAP_Y; }
      bottom = stack[k].pos + stack[k].h + 8;
    }
    for (let i = k + 1; i < stack.length; i++) { const r = stack[i]; r.pos = r.y === LAST ? bottom : Math.max(r.y, bottom); bottom = r.pos + r.h + GAP_Y; }
    return k;
  }
  /** Amène les fiches qu'on va voir et les pose. Une fiche qui arrive dit sa
   *  vraie hauteur : la pile se refait si elle surprend. */
  function settleCards(): number {
    const far = reach(), held = heldCard();
    const sr = scroller.getBoundingClientRect(), base = cardsEl.getBoundingClientRect().top;
    dealt = [sr.top - base - far, sr.bottom - base + far];
    let k = pile();
    for (let round = 0; round < 4; round++) {
      const spot = new Map(stack.map((r) => [r.it, r] as const));
      const news = dealCards((it) => {
        const r = spot.get(it);
        return it.key === focusKey || it.kind === "draft" || it.key === held || (!!r && r.pos + r.h > dealt[0] && r.pos < dealt[1]);
      });
      // Une lecture pour toutes, avant d'écrire quoi que ce soit.
      let odd = false;
      for (const r of stack) {
        const el = cards.get(r.it.key);
        const h = el ? el.offsetHeight : 0;
        if (!h) continue;
        if (r.it.key !== focusKey && r.it.kind !== "draft") seenH.set(shapeOf(r.it), h);
        if (h !== r.h) { r.h = h; odd = true; }
      }
      if (!odd && !news.length) break;
      if (odd) k = pile();
    }
    let end = 0;
    stack.forEach((r, i) => {
      end = Math.max(end, r.pos + r.h);
      const el = cards.get(r.it.key);
      if (!el) return;
      const t = `translate(${i === k && r.it.kind !== "chip" ? -8 : 0}px, ${Math.round(r.pos)}px)`;
      if (el.style.transform !== t) el.style.transform = t;
    });
    const tall = `${Math.max(0, end)}px`;
    if (cardsEl.style.height !== tall) cardsEl.style.height = tall;
    return k;
  }
  /** Au défilement : les fiches dont la vue approche. */
  function dealNear() {
    const b = document.body.classList, far = reach();
    if (far === Infinity || !stack.length || b.contains("no-lane") || b.contains("no-margin") || !cardsEl.offsetWidth) return;
    const sr = scroller.getBoundingClientRect(), base = cardsEl.getBoundingClientRect().top;
    if (sr.top - base - far / 2 < dealt[0] || sr.bottom - base + far / 2 > dealt[1]) settleCards();
  }

  function placeCards() {
    updateNav();
    const b = document.body.classList;
    const closed = b.contains("no-lane");
    if (closed || b.contains("no-margin") || !cardsEl.offsetWidth) {
      // Marge fermée ou masquée : la fiche active suffit (un document court les garde toutes).
      const all = reach() === Infinity, held = heldCard();
      dealCards((it) => all || it.key === focusKey || it.kind === "draft" || it.key === held);
      stack = [];
      if (closed) placePop(); else leader.classList.remove("on");
      return;
    }
    // La marge reste fixée au bord droit du panneau : seul le document zoome.
    // Elle ne suit la page que si celle-ci, agrandie, déborde jusque-là.
    const left = `${Math.max(paper.offsetLeft + paper.offsetWidth + 24, scroller.clientWidth - 24 - cardsEl.offsetWidth)}px`;
    if (cardsEl.style.left !== left) cardsEl.style.left = left;
    placeLaneGrip();
    // Lectures d'abord, puis toutes les écritures : une seule mise en page
    // pour toute la marge.
    const base = cardsEl.getBoundingClientRect().top;
    const dr = draft ? draftRange() : null;
    if (!stack.length) landCards(Array.from(cards.values()));
    // Les fiches hors champ partagent le même repère pendant toute cette lecture.
    const paperRect = paper.getBoundingClientRect();
    stack = lane.filter(laneShown).map((it) => ({ it, y: wantedY(it, base, dr, paperRect) ?? LAST, h: cards.get(it.key)?.offsetHeight || likelyH(it), pos: 0 }));
    stack.sort((a, c) => a.y - c.y || (a.it.kind === "chip" ? -1 : 1) - (c.it.kind === "chip" ? -1 : 1));
    const k = settleCards();
    // Trait de rappel entre le passage et la fiche active.
    const pg = model?.page;
    if (k >= 0 && stack[k].it.kind !== "chip" && stack[k].y !== LAST) {
      const on = pg && leafAt((cardsEl.offsetTop + stack[k].y + 22 - paper.offsetTop) / kNow()).pg;
      const x0 = paper.offsetLeft + paper.offsetWidth - (on ? (inset(on) + on.right) * ptPx : 64) + 8;
      const x1 = cardsEl.offsetLeft - 8;
      leader.style.left = `${x0}px`;
      leader.style.width = `${Math.max(0, x1 - x0)}px`;
      leader.style.top = `${cardsEl.offsetTop + stack[k].pos + 22}px`;
      leader.classList.add("on");
    } else leader.classList.remove("on");
  }

  /** Panneau étroit : la fiche active s'ouvre en fenêtre sous son passage. */
  function placePop() {
    const el = cardsEl.querySelector<HTMLElement>(".it.on");
    const it = el ? lane.find((c) => c.key === el.dataset.key) : null;
    const dr = it?.kind === "draft" ? draftRange() : null;
    const q = dr ? dr.getClientRects()[0] || dr.getBoundingClientRect() : it ? anchorRect(it) : null;
    const sr = scroller.getBoundingClientRect();
    const on = !!(el && q && q.bottom > sr.top && q.top < sr.bottom);
    document.body.classList.toggle("lane-pop", on);
    if (!on) return;
    const w = Math.min(312, innerWidth - 32);
    const h = cardsEl.offsetHeight;
    // D'une figure, ni la légende ni la barre ne se couvrent ; plus haute que
    // la vue, elle laisse sa fiche au bas de celle-ci.
    const spot = it!.kind === "draft" ? null : anchorOf(it!), f = spot ? figAt(spot) : draft && figOf([draft]), wall = f && figWall(f);
    const top = wall ? Math.min(q!.top, wall.top, fig && figLayer.classList.contains("on") ? figCap.getBoundingClientRect().top : Infinity) : q!.top;
    let y = Math.max(q!.bottom, wall ? wall.bottom : 0) + 8;
    if (y + h > sr.bottom - 8 && top - h - 8 > sr.top) y = top - h - 8;
    else if (f) y = Math.min(y, sr.bottom - h - 8);
    cardsEl.style.width = `${w}px`;
    cardsEl.style.left = `${Math.max(16, Math.min(innerWidth - w - 16, q!.left + q!.width / 2 - w / 2))}px`;
    cardsEl.style.top = `${Math.max(sr.top + 8, y)}px`;
  }

  // ------------------------------------------- bouton « Commentaires »
  // Ouvrir la marge quand le panneau est trop étroit : l'app élargit le
  // panneau d'exactement la place qui manque (la page garde sa taille, ou
  // atteint les 75 % sous lesquels la marge ne tient pas) ; sans app ou sans
  // place, la marge s'ouvre par-dessus le bord de la page. La fermer rend au
  // panneau sa largeur d'avant.
  const LANE_NONCE = (() => {
    try { const m = location.hash.match(/atelier_nonce=([\w-]+)/); return m ? m[1] : sessionStorage.getItem("atelier_nonce") || ""; }
    catch { return ""; }
  })();
  const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
  function syncLaneBtn() {
    const laneBtn = $("btnLane");
    const any = lane.some(laneShown);
    const on = !!laneHere && !document.body.classList.contains("no-lane");
    laneBtn.classList.toggle("on", on);
    laneBtn.setAttribute("aria-pressed", String(on));
    (laneBtn as HTMLButtonElement).disabled = !any && !on;
    const fresh = unreadCount();
    laneBtn.classList.toggle("unread", any && fresh > 0);
    laneBtn.dataset.tooltip = !any && !on ? "Aucun commentaire ni modification"
      : `${on ? "Masquer" : "Afficher"} les ${lane.some((it) => it.kind !== "chip") ? "commentaires" : "modifications"} (⇧⌘M)${fresh ? ` · ${fresh === 1 ? "1 pas encore lu" : `${nf(fresh)} pas encore lus`}` : ""}`;
    $("ftOpen").dataset.tooltip = laneBtn.dataset.tooltip;
  }
  /** Fils non lus encore présents dans le document. */
  function unreadCount(): number {
    if (!model || !unread.size) return 0;
    return model.comments.filter((c) => unread.has(c.id) && c.parent == null).length;
  }
  /** Carte ouverte : son point s'efface, ici puis côté serveur. */
  function markSeen(id: number) {
    if (!unread.delete(id)) return;
    seenNow.add(id);
    api("/docx/seen", { path: PATH, comment: id })
      .catch(() => { /* le point reviendra au prochain modèle : rien de perdu */ })
      .finally(() => seenNow.delete(id));
  }
  function tabName(color: string): string {
    return TABS.find(([c]) => c === color)?.[1] ?? color;
  }
  /** Pose, recolore ou retire (`null`) le ruban d'un fil. */
  let ribbonSeq = 0;
  function setRibbon(id: number, color: string | null) {
    if (peek || (ribbons.get(id) ?? null) === color) return;
    const prev = ribbons.get(id) ?? null;
    const apply = (c: string | null) => { if (c) ribbons.set(id, c); else ribbons.delete(id); };
    apply(color);
    if (ribbonFilter && ![...ribbons.values()].includes(ribbonFilter)) ribbonFilter = "";
    renderCards();
    renderSide();
    const seq = ++ribbonSeq;
    api("/docx/bookmark", color === null ? { path: PATH, action: "clear", comment: id } : { path: PATH, action: "set", comment: id, color })
      .then((r) => {
        if (seq !== ribbonSeq || !r?.marks) return; // un autre geste est passé depuis
        ribbons = new Map((r.marks as { id: number; color: string }[]).map((m) => [m.id, m.color] as const));
        renderCards();
        renderSide();
      })
      .catch(() => {
        if ((ribbons.get(id) ?? null) === color) { apply(prev); renderCards(); renderSide(); }
        status("Ruban non enregistré", true);
      });
  }
  /** Le fil entier part au chat : commentaire, passage et réponses. */
  function threadToChat(c: Comment) {
    const replies = model!.comments.filter((r) => r.parent === c.id).map((r) => `\n  ↳ ${r.author} : ${r.text}`).join("");
    toChat(`${PATH} (commentaire c${c.id}${c.paragraph ? `, ${c.paragraph}` : ""}) — ${c.author} sur « ${about(c)} » : ${c.text}${replies}`);
  }
  /** Supprime un message de la carte (une réponse seule, ou le commentaire de
   *  tête et tout son fil). Rien ne demande confirmation : le toast (ou ⌘Z) annule. */
  function deleteMessage(id: number, root: boolean, n: number, key: string) {
    if (root) leaveCard(id);
    structural(async () => {
      const ok = await sendOp({ op: "delete_comment", id });
      if (!ok) return;
      if (editing?.id === id) editing = null;
      if (root && focusKey === key) { focusKey = ""; renderCards(); }
      const what = !root ? "Réponse supprimée" : n > 1 ? "Fil supprimé" : "Commentaire supprimé";
      toast(what, false, 6000, { label: "Annuler", kbd: keys("⌘Z"), run: () => void undo(false) });
    });
  }
  /** Clic sur un ruban posé : ses cinq couleurs et « Retirer ». */
  function ribbonMenu(trigger: HTMLElement, id: number) {
    const cur = ribbons.get(id);
    showMenu(trigger, [
      { label: "Couleur du ruban", row: [
        ...TABS.map(([c, n], i): Item => ({ label: `${n} (⌥⌘${i + 1})`, html: `<i class="sw" data-tab="${c}"></i>`, on: c === cur, run: () => setRibbon(id, c) })),
        { label: "", sep: true },
        { label: "Retirer le ruban (⌘D)", html: ic("trash", 14), danger: true, run: () => setRibbon(id, null) },
      ] },
    ], true);
  }
  /** Dernier fil ouvert : là où ⇧⌘D ramène quand aucun ruban n'est posé. */
  function noteOpened(id: number) {
    if (lastOpened === id || peek) return;
    lastOpened = id;
    api("/docx/bookmark", { path: PATH, action: "opened", comment: id }).catch(() => { /* simple repli : rien de perdu */ });
  }
  /** ⇧⌘D : ruban suivant dans l'ordre du document (de la couleur filtrée,
   *  s'il y en a une), sinon le dernier fil ouvert. */
  function goBookmark() {
    if (peek) return;
    const marked = lane
      .filter((it) => it.kind === "comment" && !it.done && ribbons.has(it.ids[0]) && (!ribbonFilter || ribbons.get(it.ids[0]) === ribbonFilter))
      .sort(byPosition);
    if (marked.length) {
      const k = marked.findIndex((it) => it.key === focusKey);
      if (document.body.classList.contains("no-lane")) openLane();
      focusCard(marked[(k + 1) % marked.length].key, true);
      return;
    }
    if (lastOpened !== null && lane.some((it) => it.key === `c${lastOpened}`)) {
      if (document.body.classList.contains("no-lane")) openLane();
      focusCard(`c${lastOpened}`, true);
      return;
    }
    status("Aucun ruban dans ce document");
  }
  /** `whole` : toute la place ou rien, sans bouger le panneau pour une part. */
  function askPane(action: "widen" | "restore", px: number, whole = false) {
    clearTimeout(paneWait);
    paneAction = action;
    paneWhole = whole;
    parent.postMessage({ type: "atelier-docx-pane", action, px, whole, nonce: LANE_NONCE }, "*");
    // Sans réponse (galerie seule, banc d'essai), on n'attend pas plus.
    paneWait = window.setTimeout(() => paneDone(action, false), 700);
  }
  /** `ok` : toute la place est là ; `moved` : le panneau a bougé, même pour une part. */
  function paneDone(action: string, ok: boolean, moved = ok) {
    clearTimeout(paneWait);
    paneWait = 0;
    paneAction = "";
    holdPt = 0;
    document.body.classList.remove("lane-in", "lane-gone", "ver-out");
    // Ouverte d'elle-même, la marge ne couvre pas le texte : sans la place, elle reste fermée.
    if (action === "widen") { widened = moved; if (verOn) verWide = ok; else laneOver = ok || !paneWhole; }
    layoutCards();
  }
  window.addEventListener("message", (e) => {
    const d = e.data as { type?: string; action?: string; ok?: boolean; moved?: boolean } | null;
    if (e.source !== parent || d?.type !== "atelier-docx-pane-done") return;
    const moved = d.ok === true || d.moved === true;
    if (paneWait && d.action === paneAction) paneDone(d.action, d.ok === true, moved);
    // Réponse arrivée après l'attente : le panneau a quand même été élargi,
    // il faudra le rendre en fermant la marge.
    else if (!paneWait && d.action === "widen" && moved && (verOn || !laneOff)) { widened = true; verWide = verOn; layoutCards(); }
  });
  function closeLane() {
    settleStretch();
    const b = document.body.classList;
    const finish = () => {
      const beside = !b.contains("lane-over");
      b.remove("lane-out");
      laneOver = false;
      laneAsked = false;
      // Sans commentaire à régler, elle ne serait pas venue seule : la fermer
      // n'est pas un choix à retenir, et ceux qui arriveront l'ouvriront.
      if (!laneCalls()) laneHere = false;
      else {
        laneOff = true;
        try { localStorage.setItem(LANE_KEY, "1"); } catch { /* choix gardé pour la session */ }
      }
      // Le panneau se resserre sur la place des fiches ; la page, elle, ne bouge pas.
      if (widened && parent !== window) { widened = false; holdPt = ptPx; b.toggle("lane-gone", beside); askPane("restore", 0); }
      layoutCards();
    };
    if (reduced()) { finish(); return; }
    b.add("lane-out");
    window.setTimeout(finish, 120);
  }
  /** Ce qui manque au panneau pour une page à `base` et la colonne de droite. */
  function lacking(base: number): number {
    const pg = model?.page;
    return Math.ceil(Math.max(0, 760 - innerWidth, pg ? base * paperWide() + 24 + laneW + 48 - scroller.clientWidth : 0));
  }
  function openLane(auto = false) {
    if (auto && (laneOff || verOn || paneWait || !document.body.classList.contains("no-lane"))) return;
    // Même colonne : la marge prend la suite du panneau Versions, et sa place.
    if (verOn) closeVersions(true);
    settleStretch();
    // Les feuilles d'abord : leur barre de défilement compte dans la place à demander.
    flushLines();
    const b = document.body.classList;
    laneOff = false;
    laneHere = true;
    if (!auto) laneAsked = true;
    try { localStorage.removeItem(LANE_KEY); } catch { /* choix gardé pour la session */ }
    // À l'ouverture, la page vise 85 % ; au bouton, elle garde sa taille
    // (au moins les 75 % sous lesquels la marge ne tient pas). Un zoom choisi
    // reste tel quel, sans demander plus de place qu'une page à 120 %.
    const base = zoom !== null ? clamp(ptPx, PT * 0.75, PT * 1.2) : auto ? PT * OPEN_ZOOM : Math.max(ptPx, PT * 0.75);
    const need = lacking(base);
    if (need > 0 && parent === window) laneOver = true;
    else if (need > 0) {
      holdPt = zoom === null ? base : ptPx;
      if (!reduced()) b.add("lane-in");
      askPane("widen", need, auto);
      // Le premier pas du panneau qui s'élargit met la marge en place ; refusée, rien n'a bougé.
      if (auto) return;
    }
    layoutCards();
  }
  const laneBtn = $("btnLane");
  laneBtn.addEventListener("click", () => {
    if (paneWait || document.body.classList.contains("lane-out")) return;
    if (document.body.classList.contains("no-lane")) openLane(); else closeLane();
  });
  document.addEventListener("keydown", (e) => {
    if (!(e.metaKey || e.ctrlKey) || !e.shiftKey || e.altKey || e.code !== "KeyM") return;
    e.preventDefault();
    if (!(laneBtn as HTMLButtonElement).disabled) laneBtn.click();
  });

  // Parcourir : les modifications (par défaut, comme Word) ou les
  // commentaires ouverts. Le compteur de la barre suit l'élément courant.
  type NavMode = "ch" | "com";
  let navMode: NavMode = (() => { try { return localStorage.getItem("docxNav") === "com" ? "com" : "ch"; } catch { return "ch"; } })();
  /** Modification courante (−1 : aucune ; le curseur sert alors de repère). */
  let curCh = -1;
  function setNavMode(next: NavMode) {
    navMode = next;
    try { localStorage.setItem("docxNav", next); } catch { /* choix gardé pour la session */ }
    if (next === "com") setCurCh(-1);
    updateNav();
    step(1);
  }
  /** Toutes les modifications, dans l'ordre de la page ; celles qui ne sont
   *  nulle part, à la fin. Le total est celui de la barre d'état. */
  let orderOf: Model | null = null;
  let orderIs: { id: number; at: number }[] = [];
  function changeOrder(): { id: number; at: number }[] {
    if (!model || orderOf === model) return model ? orderIs : [];
    const w = where();
    orderOf = model;
    return (orderIs = shownChanges().map((c) => ({ id: c.id, at: w.ch.get(c.id)?.at ?? NOWHERE })).sort((x, y) => x.at - y.at || x.id - y.id));
  }
  /** Une modification dans la page : son premier passage, sinon son paragraphe
   *  (mise en forme, rangée de tableau). */
  function changeNode(id: number): HTMLElement | null {
    const p = model && where().ch.get(id), el = p ? paraNode(p.idx) : null;
    const sel = `[data-ch="${id}"]`;
    return el && (el.matches(sel) ? el : el.querySelector<HTMLElement>(sel) || el);
  }
  function setCurCh(id: number) {
    curCh = id;
    markCur();
  }
  /** Les passages d'une modification dans la page ; pour des rangées ajoutées
   *  ou barrées d'un geste, ceux de toutes leurs cellules ; pour un tableau
   *  déplacé, ceux de sa nouvelle place ; pour une mise en forme sur plusieurs
   *  paragraphes de suite, tous ces paragraphes. */
  function passagesOf(id: number): HTMLElement[] {
    const P = model!.paragraphs, w = where(), c = changeMap.get(id), out: HTMLElement[] = [];
    const wide = !!c && c.group !== undefined && (!isMove(c) || isTableMove(c));
    const ids = new Set(wide ? model!.changes.filter((x) => x.group === c.group && (!isMove(c) || /ins$/.test(x.kind))).map((x) => x.id) : [id]);
    const at = Array.from(ids, (x) => w.ch.get(x)?.idx).filter((k): k is number => k !== undefined);
    // Une mise en forme n'a rien dans le texte : ses paragraphes en entier.
    if (wide && c.kind === "format") return at.map(paraNode).filter((el): el is HTMLElement => !!el);
    const last = Math.max(...at), has = (x: number | undefined) => x !== undefined && ids.has(x);
    // Une modification peut courir sur plusieurs paragraphes de suite.
    for (let k = Math.min(...at); P[k] && (k <= last || has(P[k].mark_change) || P[k].segments.some((g) => has(g.change))); k++) {
      const el = paraNode(k);
      if (el) for (const x of [el, ...Array.from(el.querySelectorAll<HTMLElement>("[data-ch]"))]) if (ids.has(Number(x.dataset.ch))) out.push(x);
    }
    return out;
  }
  /** Le passage courant reste teinté, même après un nouveau rendu de la page. */
  let curEls: HTMLElement[] = [];
  function markCur() {
    const p = model && curCh >= 0 ? where().ch.get(curCh) : undefined;
    const now = p ? passagesOf(curCh) : [], el = p && !now.length ? paraNode(p.idx) : null;
    if (el) now.push(el);
    for (const el of curEls) if (!now.includes(el)) el.classList.remove("nav-on");
    for (const el of now) el.classList.add("nav-on");
    curEls = now;
  }
  function updateNav() {
    const el = $("revMenu");
    let html: string, label: string, count: number, cur: boolean;
    if (navMode === "com") {
      const n = navOrder.indexOf(focusKey);
      count = navOrder.length;
      cur = n >= 0;
      html = !count ? 'Aucun<span class="far4"> commentaire</span>' : cur ? `<b>${n + 1}</b> / ${nf(count)}` : `– / ${nf(count)}`;
      label = !count ? "Aucun commentaire" : cur ? `Commentaire ${n + 1} sur ${nf(count)}` : pl(count, "commentaire ouvert", "commentaires ouverts");
    } else {
      if (curCh >= 0 && !changeMap.has(curCh)) setCurCh(-1);
      const n = curCh >= 0 ? changeOrder().findIndex((x) => x.id === curCh) : -1;
      count = shownChanges().length;
      cur = n >= 0;
      html = !count ? 'Aucune<span class="far4"> modification</span>' : cur ? `<b>${n + 1}</b> / ${nf(count)}` : `– / ${nf(count)}`;
      label = !count ? "Aucune modification" : cur ? `Modification ${n + 1} sur ${nf(count)}` : pl(count, "modification", "modifications");
      markCur();
    }
    if (el.innerHTML !== html) {
      const long = el.textContent!.length;
      el.innerHTML = html;
      if (el.textContent!.length !== long) foldBars();
    }
    el.setAttribute("aria-label", `${label} : parcourir, trier, tout accepter, versions`);
    ($("navPrev") as HTMLButtonElement).disabled = !count;
    ($("navNext") as HTMLButtonElement).disabled = !count;
    ($("btnAccept") as HTMLButtonElement).disabled = !count || locked();
    ($("btnReject") as HTMLButtonElement).disabled = !count || navMode === "com" || locked();
    if (peek) versions.count(curCh >= 0 ? changeOrder().findIndex((x) => x.id === curCh) : -1, count);
    $("btnAccept").dataset.tooltip = navMode === "com" ? "Régler le commentaire en cours (⌥⌘↩)" : "Accepter la modification en cours (⌥⌘↩)";
    $("btnAccept").setAttribute("aria-label", navMode === "com" ? "Régler le commentaire" : "Accepter la modification");
  }

  const smooth = (): ScrollBehavior => (matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth");
  /** Passage en route vers l'écran : une mise en page en chemin (réponse du
   *  serveur, marge qui s'ouvre) corrige son arrivée au lieu de l'arrêter.
   *  Tout geste de l'utilisateur reprend la main. */
  let aim: Place | null = null;
  let aimUntil = 0;
  for (const ev of ["wheel", "pointerdown", "keydown"]) window.addEventListener(ev, () => { aim = null; undoReveal(); still = null; }, { capture: true, passive: true });
  function glide(dy: number) {
    aimUntil = performance.now() + 700;
    if (Math.abs(dy) >= 1) scroller.scrollTo({ top: scroller.scrollTop + dy, behavior: smooth() });
  }
  /** Arrête là un défilement en route. Le navigateur en fait encore une image
   *  ou deux : la vue reste où on la met, sauf si un autre défilement part. */
  function endGlide() {
    if (performance.now() >= aimUntil) return;
    aim = null;
    aimUntil = 0;
    scroller.scrollTo({ top: scroller.scrollTop });
    let left = 3;
    const hold = () => { if (performance.now() < aimUntil) return; keepStill(); if (--left) requestAnimationFrame(hold); };
    hold();
  }
  /** Amène un passage dans la vue s'il en est sorti, au tiers de la hauteur ;
   *  avec `at`, son haut se pose toujours à cette hauteur. */
  function reveal(el: Element | Range | null, at?: number) {
    if (!el) return;
    aim = null;
    flushLines();
    still = null;
    attend(el instanceof Element ? el : el.startContainer);
    // Passage masqué (Lecture, Original) : son paragraphe, ou ce qui se voit à sa place.
    if (el instanceof Element && !el.getClientRects().length) {
      const p: HTMLElement | null = el.closest(".d-p"), k = p ? Number(p.dataset.idx) : NaN;
      el = p && model?.paragraphs[k] ? paraNode(seenAt(k)) : p;
      if (el) attend(el);
    }
    if (!el || !el.getClientRects().length) return;
    const q = el.getBoundingClientRect(), sr = scroller.getBoundingClientRect();
    if (at === undefined && q.top >= sr.top + 80 && q.bottom <= sr.bottom - 160) return;
    let dy = q.top - sr.top - (at ?? sr.height / 3);
    // Loin : on saute à un écran du passage, et la fin se fait en glissant.
    if (Math.abs(dy) > 2.5 * sr.height) {
      scroller.scrollTop += dy - Math.sign(dy) * sr.height;
      wakeNear();
      dy = el.getBoundingClientRect().top - sr.top - (at ?? sr.height / 3);
    }
    const on = el instanceof Element ? markNode(el, 0) : markNode(el.startContainer, el.startOffset);
    aim = on && { ...on, y: on.y - dy, fix: on.y - dy, from: undefined };
    glide(dy);
  }

  /** Défile juste assez pour montrer cet élément en entier et ce qui flotte
   *  au-dessus ; plus haut que la vue, on en voit le début. */
  function showWhole(el: Element | null) {
    if (!el) return;
    aim = null;
    flushLines();
    attend(el);
    const q = el.getBoundingClientRect(), top = q.top - scroller.getBoundingClientRect().top - EDGE, past = top + q.height + 2 * EDGE - scroller.clientHeight;
    const dy = top < 0 ? top : Math.min(top, Math.max(0, past));
    if (Math.abs(dy) >= 1) nudge(dy);
  }

  /** Sa fiche va se fermer. Si elle a le clavier, la page le reprend, au bout du
   *  passage commenté ; s'il n'est plus à l'écran, là où l'on écrivait. */
  function leaveCard(id: number) {
    if (heldCard() !== `c${id}`) return;
    const on = Array.from(paper.querySelectorAll(`.cmt[data-c~="${id}"]`)).at(-1), end = on && posOf(on, on.childNodes.length);
    backToText(end ? { a: end, b: end } : heldSel());
  }
  function focusCard(key: string, scroll: boolean) {
    if (key !== focusKey) focusedAt = Date.now();
    focusKey = key;
    hideBubble();
    renderCards();
    const it = lane.find((c) => c.key === key);
    if (it && scroll) reveal(anchorOf(it));
  }

  /** Nœud du curseur dans la page, s'il y est. */
  function caretNode(): Node | null {
    const s = getSelection();
    return s && s.rangeCount && paper.contains(s.anchorNode) ? s.anchorNode : null;
  }
  function goCh(id: number) {
    setCurCh(id);
    hideBubble();
    reveal(changeNode(id));
    updateNav();
  }
  function step(dir: number) {
    if (navMode === "com") {
      if (!navOrder.length) return;
      const n = navOrder.indexOf(focusKey);
      focusCard(navOrder[n < 0 ? (dir > 0 ? 0 : navOrder.length - 1) : (n + dir + navOrder.length) % navOrder.length], true);
      return;
    }
    const order = changeOrder();
    if (!order.length) return;
    let n = order.findIndex((x) => x.id === curCh);
    if (n >= 0) n = (n + dir + order.length) % order.length;
    else {
      // Sans modification courante, on part du curseur, comme Word.
      const node = caretNode();
      const p = node ? (node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>(".d-p") : null;
      const from = p ? where().start[Number(p.dataset.idx)] : NOWHERE;
      const follows = (el: HTMLElement | null) => !!el && !!(node!.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) && !el.contains(node);
      const after = order.findIndex((x) => x.at >= from && x.at < NOWHERE && (x.at >= from + STEP || follows(changeNode(x.id))));
      if (dir > 0) n = after < 0 ? 0 : after;
      else n = ((after < 0 ? order.length : after) - 1 + order.length) % order.length;
    }
    goCh(order[n].id);
  }
  /** Modification visée : la courante, sinon celle sous le curseur. */
  function targetCh(): number {
    if (curCh >= 0 && changeMap.has(curCh)) return curCh;
    const node = caretNode();
    return chAt(node instanceof Element ? node : node?.parentElement);
  }
  /** Modification d'un endroit de la page (celle qui mène son geste) ; −1 : aucune. */
  function chAt(el: Element | null | undefined): number {
    const id = Number(el?.closest<HTMLElement>("[data-ch]")?.dataset.ch ?? NaN);
    return changeMap.has(id) ? headOf(id) : -1;
  }
  /** ✓ / ✕ de la barre : décide et passe à la suivante, comme Word. */
  function decideCurrent(act: "accept" | "reject") {
    if (locked()) return;
    if (navMode === "com") {
      if (act === "reject") return;
      const c = focusKey.startsWith("c") ? commentMap.get(Number(focusKey.slice(1))) : undefined;
      if (!c) { step(1); return; }
      leaveCard(c.id);
      const n = navOrder.indexOf(focusKey);
      const next = navOrder.length > 1 ? navOrder[(n + 1) % navOrder.length] : "";
      structural(async () => {
        const ok = await sendOp({ op: "resolve", id: c.id, done: true });
        if (!ok) return;
        status("Commentaire réglé");
        if (next && lane.some((it) => it.key === next)) focusCard(next, true);
        else { focusKey = ""; renderCards(); }
      });
      return;
    }
    const id = targetCh();
    if (id < 0) { step(1); return; }
    const order = changeOrder();
    const n = order.findIndex((x) => x.id === id);
    const rest = n < 0 ? order : order.slice(n + 1).concat(order.slice(0, n));
    const next = rest.find((x) => x.id !== id && !deciding.has(x.id));
    decide([id], act, act === "accept" ? "Modification acceptée" : "Modification refusée");
    if (next) goCh(next.id); else { setCurCh(-1); updateNav(); }
  }
  $("btnAccept").addEventListener("click", () => decideCurrent("accept"));
  $("btnReject").addEventListener("click", () => decideCurrent("reject"));
  // Raccourcis de revue : ⌥⌘↑ / ⌥⌘↓ parcourent, ⌥⌘↩ accepte, ⌥⌘⌫ refuse,
  // ⌥⌘A commente, ⌥⌘C et ⌥⌘V copient et posent une mise en forme, ⇧⌘E bascule le suivi. e.code : ⌥ change la lettre tapée.
  document.addEventListener("keydown", (e) => {
    if (!(e.metaKey || e.ctrlKey) || e.isComposing) return;
    const t = e.target as HTMLElement | null;
    const typing = !!t && !paper.contains(t) && (t.tagName === "TEXTAREA" || t.tagName === "INPUT");
    if (e.altKey && !e.shiftKey) {
      if (e.code === "ArrowDown" || e.code === "ArrowUp") { e.preventDefault(); step(e.code === "ArrowDown" ? 1 : -1); return; }
      if (typing) return;
      if (e.code === "Enter") { e.preventDefault(); decideCurrent("accept"); return; }
      if (e.code === "Backspace") { e.preventDefault(); decideCurrent("reject"); return; }
      if (e.code === "KeyA") { e.preventDefault(); askComment(); return; }
      if (e.code === "KeyC") { e.preventDefault(); copyLook(); return; }
      if (e.code === "KeyV") { e.preventDefault(); pasteLook(); return; }
      if (/^Digit[1-5]$/.test(e.code)) {
        // ⌥⌘1 à ⌥⌘5 : couleur du ruban de la carte ouverte (⌘1 et ⌘2 sont pris par Atelier).
        const id = focusKey.startsWith("c") ? Number(focusKey.slice(1)) : NaN;
        if (!commentMap.has(id) || commentMap.get(id)!.done) return;
        e.preventDefault();
        setRibbon(id, TABS[Number(e.code.slice(5)) - 1][0]);
      }
    } else if (e.shiftKey && !e.altKey && e.code === "KeyE" && !typing) {
      e.preventDefault();
      $("btnTrack").click();
    } else if (!e.altKey && e.code === "KeyD") {
      // ⌘D pose ou retire le ruban de la carte ouverte ; ⇧⌘D passe au ruban suivant.
      e.preventDefault();
      if (e.shiftKey) { goBookmark(); return; }
      const id = focusKey.startsWith("c") ? Number(focusKey.slice(1)) : NaN;
      if (commentMap.has(id) && !commentMap.get(id)!.done) setRibbon(id, ribbons.has(id) ? null : "gris");
      else status("Ouvre un commentaire pour y poser un ruban");
    }
  });

  function decide(ids: number[], act: "accept" | "reject", note?: string) {
    ids = ids.filter((id) => changeMap.has(id) && !deciding.has(id));
    if (!ids.length) return;
    ids.forEach((id) => deciding.add(id));
    hideBubble();
    structural(async () => {
      try {
        const ops = ids.map((id) => ({ op: act, id }));
        const ok = await sendOp(ops.length === 1 ? ops[0] : { op: "batch", ops });
        if (ok && note) status(note);
      } finally { ids.forEach((id) => deciding.delete(id)); }
    });
  }

  /** Le champ de réponse grandit avec son texte (un brouillon tient sur plusieurs lignes). */
  function fitInput(ta: HTMLTextAreaElement) {
    ta.style.height = "auto";
    ta.style.height = `${Math.min(ta.scrollHeight + 2, 240)}px`;
  }

  /** Suivis posés par l'agent depuis la demande de brouillon. */
  function agentFixes(id: number): number[] {
    const base = fixBase.get(id);
    if (!base || !model) return [];
    return model.changes.filter((ch) => !base.has(ch.id) && byAgent(ch)).map((ch) => ch.id);
  }

  /** Ce que l'agent lit : le commentaire, son fil, et la consigne. */
  function replyPrompt(c: Comment, previous?: string, note?: string, retouch = false): string {
    const replies = model!.comments.filter((r) => r.parent === c.id).map((r) => `\n  ↳ ${r.author} : ${r.text}`).join("");
    const who = firstName(c.author);
    return `${PATH} (commentaire c${c.id}${c.paragraph ? `, ${c.paragraph}` : ""}) — ${c.author} sur « ${about(c)} » : ${c.text}${replies}\n\n`
      + `Propose-moi une réponse à ${who} : courte, en français, que je relirai et enverrai sous mon nom. `
      + `Pose-la avec atelier_docx action=draft_reply (comment=${c.id}), jamais reply ; la réponse ne recopie pas de texte corrigé. `
      + `Si le passage mérite une correction, montre-la-moi ici dans le chat (avant / après) sans toucher au document : `
      + `je te dirai si tu la poses en suivi (action=edit).`
      + (note ? ` Ma consigne pour cette réponse : « ${note} ».` : "")
      + (previous ? retouch ? ` Retouche ce brouillon selon ma consigne et garde le reste tel quel : « ${previous} ».` : ` Une autre formulation que celle-ci : « ${previous} ».` : "");
  }

  /** Ce qui a changé d'un texte à l'autre, entouré pour luire un instant. */
  function marked(old: string, now: string): string {
    const a = old.trim().split(/(\s+)/), b = now.split(/(\s+)/);
    let i = 0;
    while (i < a.length && i < b.length && a[i] === b[i]) i++;
    let j = 0;
    while (j < a.length - i && j < b.length - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
    const mid = b.slice(i, b.length - j).join("");
    if (!mid.trim()) return esc(now);
    return `${esc(b.slice(0, i).join(""))}<span class="chg">${esc(mid)}</span>${esc(b.slice(b.length - j).join(""))}`;
  }

  /** Vérifications en cours : le texte corrigé luit, puis tout s'efface ;
   *  juste et fini, ou sans nouvelles, l'icône revient. */
  function settleChecks() {
    for (const [id, st] of checking) {
      const c = commentMap.get(id);
      if (!c) { checking.delete(id); continue; }
      if (c.text.trim() !== st.text) {
        checking.delete(id);
        glowing.set(id, st.text);
        setTimeout(() => { glowing.delete(id); renderCards(); }, 1600);
      } else if ((st.done && Date.now() - st.done > 8000) || Date.now() - st.at > CHECK_TIMEOUT_MS) checking.delete(id);
    }
  }

  /** Son propre commentaire, envoyé au chat pour vérification : l'agent le
   *  confronte au document puis le corrige lui-même s'il le faut (edit_comment). */
  function checkPrompt(c: Comment): string {
    const replies = model!.comments.filter((r) => r.parent === c.id).map((r) => `\n  ↳ ${r.author} : ${r.text}`).join("");
    return `${PATH} (commentaire c${c.id}${c.paragraph ? `, ${c.paragraph}` : ""}) — mon commentaire sur « ${about(c)} » : ${c.text}${replies}\n\n`
      + `Vérifie mon commentaire contre le document (atelier_docx action=read) : chiffres, unités, renvois et ce qu'il dit du texte. `
      + `Réponds-moi en une ou deux phrases : juste, ou ce qui cloche. `
      + `S'il y a une erreur, corrige-le toi-même avec atelier_docx action=edit_comment (comment=${c.id}), en gardant mon ton et sa longueur ; ne touche pas au texte du document. `
      + `Termine toujours par atelier_docx action=checked (comment=${c.id}), corrigé ou non.`;
  }

  function checkComment(c: Comment) {
    const core = W.AtelierStudioCore;
    if (!W.__atelierPost || !core || !core.requestChatAttachment) {
      status("Le chat d'Atelier n'est pas joignable depuis cette page.", true);
      return;
    }
    checking.set(c.id, { at: Date.now(), text: c.text.trim() });
    renderCards();
    core.requestChatAttachment({ postToHost: W.__atelierPost, payload: { type: "atelier-add-to-chat", text: checkPrompt(c), path: PATH, name: NAME, direct: true } })
      .then(() => status("Envoyé au chat pour vérification"))
      .catch((e: Error) => { checking.delete(c.id); renderCards(); status(e.message, true); });
  }

  function proposeReply(c: Comment, previous?: string, note?: string, retouch = false) {
    const core = W.AtelierStudioCore;
    if (!W.__atelierPost || !core || !core.requestChatAttachment) {
      status("Le chat d'Atelier n'est pas joignable depuis cette page.", true);
      return;
    }
    muted.delete(c.id);
    asking.set(c.id, Date.now());
    fixBase.set(c.id, new Set(model!.changes.map((ch) => ch.id)));
    renderCards();
    core.requestChatAttachment({ postToHost: W.__atelierPost, payload: { type: "atelier-add-to-chat", text: replyPrompt(c, previous, note, retouch), path: PATH, name: NAME, direct: true } })
      .then(() => status("Demandé au chat : le brouillon arrive dans la carte"))
      .catch((e: Error) => { asking.delete(c.id); renderCards(); status(e.message, true); });
  }

  function clearAgentDraft(id: number) {
    const seen = agentDrafts[String(id)];
    if (!seen) return;
    delete agentDrafts[String(id)];
    api("/docx/draft/clear", { path: PATH, comment: id, at: seen.at }).catch(() => { /* il sera écrasé au prochain brouillon */ });
  }

  /** Brouillons lus au sondage : versés dans le champ s'il est vide (ou porte
   *  encore le brouillon précédent), sans jamais écraser ce que l'utilisateur tape. */
  function takeAgentDrafts(next: Record<string, AgentDraft>) {
    let fresh = "";
    for (const [key, d] of Object.entries(next)) {
      const id = Number(key);
      const prev = agentDrafts[key];
      if (prev && prev.at === d.at) continue;
      if (muted.has(id)) continue;
      asking.delete(id);
      const card = `c${id}`;
      const ta = cardsEl.querySelector<HTMLTextAreaElement>(`[data-key="${card}"] textarea`);
      const typed = ta ? ta.value : replyDrafts.get(card) || "";
      if (!typed.trim() || (prev && typed === prev.text)) {
        replyDrafts.set(card, d.text);
        if (ta) ta.value = d.text;
      }
      fresh = d.author;
    }
    agentDrafts = next;
    renderCards();
    if (fresh) status(`Brouillon de ${firstName(fresh)} prêt dans la carte`);
  }

  /** Montre une modification dans la page, et la sélectionne de l'œil. */
  function showChange(id: number) {
    reveal(pickChange(id)[0] || changeNode(id));
  }
  /** Sélectionne ses passages de l'œil, sans bouger la page. */
  function pickChange(id: number): HTMLElement[] {
    const els = passagesOf(id).filter((x) => x.matches(".ins,.del"));
    paper.querySelectorAll(".ins.sel,.del.sel").forEach((x) => x.classList.remove("sel"));
    els.forEach((x) => x.classList.add("sel"));
    return els;
  }

  // Les boutons de la marge ne volent pas la sélection de la page. Le texte
  // d'une bulle ouverte se sélectionne, pour l'annoter comme la page.
  cardsEl.addEventListener("mousedown", (e) => {
    const t = e.target as HTMLElement;
    if (!t.closest("textarea") && !t.closest(".it.on .tx[data-cid]")) e.preventDefault();
  });
  cardsEl.addEventListener("click", (e) => {
    const t = e.target as HTMLElement;
    const host = t.closest(".it") as HTMLElement | null;
    if (!host) return;
    const it = lane.find((c) => c.key === host.dataset.key);
    if (!it) return;
    const act = (t.closest("[data-act]") as HTMLElement | null)?.dataset.act;
    // Le clic qui termine une sélection dans le texte d'une bulle ne passe
    // pas son message en modification.
    if (t.closest(".tx") && readBubbleSel()) return;
    if (it.kind === "chip") {
      const row = t.closest(".cr") as HTMLElement | null;
      const lead = it.whole ? changeMap.get(it.ids[0]) : undefined;
      if (lead) {
        const g = gestureOf(lead);
        if (act === "acceptAll") decide(it.ids, "accept", g.accepted);
        else if (act === "rejectAll") decide(it.ids, "reject", g.refused);
        else { setCurCh(lead.id); showChange(lead.id); updateNav(); }
        return;
      }
      if (act === "acceptAll" || act === "rejectAll") {
        openChips.delete(it.key);
        const many = opens(it), yes = act === "acceptAll";
        decide(it.ids, yes ? "accept" : "reject", many ? (yes ? "Paragraphe accepté" : "Paragraphe refusé") : yes ? "Modification acceptée" : "Modification refusée");
      } else if ((act === "accept" || act === "reject") && row) decide([Number(row.dataset.ch)], act);
      else if (act === "show" && row) showChange(Number(row.dataset.ch));
      else if (!opens(it)) { setCurCh(it.ids[0]); showChange(it.ids[0]); updateNav(); }
      else {
        if (openChips.has(it.key)) openChips.delete(it.key); else openChips.add(it.key);
        renderCards();
      }
      return;
    }
    if (it.kind === "draft") {
      if (act === "cancel") cancelDraft();
      else if (act === "post") postDraft();
      else if (act === "ask" && draft) {
        const note = (host.querySelector("textarea") as HTMLTextAreaElement | null)?.value.trim() || "";
        const q = `${PATH} (${model!.paragraphs[draft.idx]?.id ?? `p${draft.idx}`}) : « ${draft.quote} »`;
        if (figOf([draft])) figSend({ segs: [draft] }, note); else toChat(note ? `${q}\n${note}` : q);
        cancelDraft();
      }
      return;
    }
    const c = commentMap.get(it.ids[0]);
    if (!c) return;
    if (act === "bookmark") {
      if (ribbons.has(c.id)) ribbonMenu(t.closest("[data-act]") as HTMLElement, c.id);
      else setRibbon(c.id, "gris");
      return;
    }
    const ta = host.querySelector("textarea");
    if (act === "propose") {
      // Ce qui est tapé sert de consigne à l'agent, puis s'efface : le brouillon prend sa place.
      const note = ta ? ta.value.trim() : "";
      if (ta) ta.value = "";
      replyDrafts.delete(it.key);
      proposeReply(c, undefined, note);
      return;
    }
    if (act === "edit") {
      const mine = commentMap.get(Number((t.closest("[data-cid]") as HTMLElement).dataset.cid));
      if (!mine) return;
      editing = { id: mine.id, text: mine.text.trim() };
      renderCards();
      const ed = host.querySelector<HTMLTextAreaElement>("textarea.c-edit");
      if (ed) { ed.focus({ preventScroll: true }); ed.setSelectionRange(ed.value.length, ed.value.length); }
      return;
    }
    if (act === "edit-cancel") { editing = null; renderCards(); return; }
    if (act === "edit-save" && editing) {
      const id = editing.id;
      const text = (host.querySelector<HTMLTextAreaElement>("textarea.c-edit")?.value ?? editing.text).trim();
      if (!text) { host.querySelector<HTMLTextAreaElement>("textarea.c-edit")?.focus(); return; }
      if (text === commentMap.get(id)?.text.trim()) { editing = null; renderCards(); return; }
      structural(async () => {
        const ok = await sendOp({ op: "edit_comment", id, text });
        if (ok) { editing = null; renderCards(); status("Message modifié"); }
      });
      return;
    }
    if (act === "stop") { asking.delete(c.id); muted.add(c.id); renderCards(); status("Brouillon abandonné"); return; }
    if (act === "redo") {
      const previous = agentDrafts[String(c.id)]?.text;
      if (ta && previous && ta.value === previous) ta.value = "";
      replyDrafts.delete(it.key);
      clearAgentDraft(c.id);
      proposeReply(c, previous);
      return;
    }
    if (act === "see-fix") { const f = agentFixes(c.id); if (f.length) showChange(f[0]); return; }
    if (act === "resolve" || act === "reopen") {
      // Le bouton dit ce qu'il veut (« Résoudre » ou « Rouvrir ») au lieu
      // d'inverser l'état : un deuxième clic pendant l'enregistrement, ou
      // sur « Rouvrir » apparu sous la souris, ne défait plus la résolution
      // (Malenfant, 2026-11-13 : résolu puis rouvert 2 s plus tard).
      const want = act === "resolve";
      if (resolving.has(c.id)) return;
      if (!want && Date.now() - focusedAt < REOPEN_GUARD_MS) return;
      resolving.add(c.id);
      if (want) leaveCard(c.id);
      structural(async () => {
        try {
          const cur = commentMap.get(c.id);
          if (!cur || cur.done === want) return;
          const ok = await sendOp({ op: "resolve", id: c.id, done: want });
          if (ok && want) { if (focusKey === it.key) { focusKey = ""; renderCards(); } status("Commentaire réglé"); }
          else if (ok) status("Commentaire rouvert");
        } finally {
          resolving.delete(c.id);
        }
      });
    } else if (act === "reply") {
      const text = ta ? ta.value.trim() : "";
      if (!text) { ta?.focus(); return; }
      ta!.value = "";
      replyDrafts.delete(it.key);
      structural(async () => {
        const ok = await sendOp({ op: "reply", parent: c.id, text });
        if (ok) { clearAgentDraft(c.id); fixBase.delete(c.id); asking.delete(c.id); renderCards(); }
        if (!ok) {
          const again = cards.get(it.key)?.querySelector("textarea");
          if (!again) replyDrafts.set(it.key, text); else if (!again.value) again.value = text;
        }
      });
    } else if (act === "del-msg") {
      const mid = Number((t.closest("[data-cid]") as HTMLElement).dataset.cid);
      deleteMessage(mid, mid === c.id, 1 + model!.comments.filter((r) => r.parent === c.id).length, it.key);
    } else if (act === "check") {
      if (!checking.has(c.id) || checking.get(c.id)!.done) checkComment(c);
    } else if (act === "ask") {
      threadToChat(c);
    } else if (focusKey !== it.key) focusCard(it.key, true);
  });
  // Une fiche sous le pointeur allume son passage : c'est lui qui les relie.
  let lit = "";
  const light = (key: string) => {
    if (key === lit) return;
    lit = key;
    paper.querySelectorAll(".cmt.hov").forEach((x) => x.classList.remove("hov"));
    if (/^c\d/.test(key)) paper.querySelectorAll(`.cmt[data-c~="${key.slice(1)}"]`).forEach((x) => x.classList.add("hov"));
  };
  // Écouté sur tout le document : WebKit ne dit pas qu'on sort d'une fiche qui vient d'être redessinée sous le pointeur.
  document.addEventListener("pointerover", (e) => light((e.target as Element).closest<HTMLElement>("#cards .it")?.dataset.key || ""));
  document.documentElement.addEventListener("pointerleave", () => light(""));
  cardsEl.addEventListener("input", (e) => {
    const ta = e.target as HTMLElement;
    if (!(ta instanceof HTMLTextAreaElement) || !ta.classList.contains("c-input")) return;
    const key = ta.closest<HTMLElement>(".it")?.dataset.key;
    if (ta.classList.contains("c-edit")) {
      if (editing) editing.text = ta.value;
    } else if (key && key !== "draft") {
      if (ta.value) replyDrafts.set(key, ta.value);
      else replyDrafts.delete(key);
    }
    recoveredComments = "";
    changedWord();
    fitInput(ta);
  });
  cardsEl.addEventListener("keydown", (e) => {
    const ta = e.target as HTMLElement;
    if ((e.key === "Enter" || e.key === " ") && ta.getAttribute("role") === "button") { e.preventDefault(); ta.click(); return; }
    if (ta.tagName !== "TEXTAREA") return;
    const host = ta.closest(".it") as HTMLElement | null;
    if (ta.classList.contains("c-edit")) {
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); host?.querySelector<HTMLElement>('[data-act="edit-save"]')?.click(); }
      else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); host?.querySelector<HTMLElement>('[data-act="edit-cancel"]')?.click(); }
      return;
    }
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      host?.querySelector<HTMLElement>(host.dataset.key === "draft" ? '[data-act="post"]' : '[data-act="reply"]')?.click();
    } else if (e.key === "Escape" && host?.dataset.key === "draft") { e.preventDefault(); cancelDraft(); }
  });
  window.addEventListener("resize", () => { responsive(); layoutCards(); });
  // Le panneau change de taille sans que la fenêtre le sache (marge des
  // fiches, liste du document, iframe ré-affichée) : la page se recentre,
  // les calques la suivent ; une coupe faite à l'aveugle est refaite.
  let reflowFrame = 0;
  new ResizeObserver(() => {
    if (reflowFrame) return;
    reflowFrame = requestAnimationFrame(() => {
      reflowFrame = 0;
      if (!scroller.clientWidth) return;
      layoutCards();
      if (laidOutHidden) askLines(); else wakeNear();
    });
  }).observe(scroller);

  // ---------------------------------------------- commentaire en brouillon
  const HL = typeof CSS !== "undefined" && "highlights" in CSS && typeof (window as unknown as { Highlight?: unknown }).Highlight === "function";
  type Highlights = { set(name: string, h: unknown): void; delete(name: string): void };
  const highlights = () => (CSS as unknown as { highlights: Highlights }).highlights;
  const makeHighlight = (ranges: Range[]) => new (window as unknown as { Highlight: new (...r: Range[]) => unknown }).Highlight(...ranges);
  /** Plage DOM d'un passage (paragraphe, début, fin en caractères). */
  const rangeAt = (idx: number, s: number, e: number) => rangeOf({ a: { idx, off: s }, b: { idx, off: e } });
  /** Plage DOM d'une sélection, d'un paragraphe à l'autre s'il le faut. */
  function rangeOf(sel: Sel): Range | null {
    const a = domOf(sel.a), b = domOf(sel.b);
    if (!a || !b) return null;
    const r = document.createRange();
    try { r.setStart(a.node, a.offset); r.setEnd(b.node, b.offset); } catch { return null; }
    return r;
  }
  const draftRange = () => (draft && !draft.lost ? rangeAt(draft.idx, draft.s, draft.e) : null);
  /** Une teinte ne se voit pas derrière une image : pendant qu'on écrit sur
   *  un passage, celles qu'il contient portent un anneau. */
  let ringed: Element[] = [];
  function ringFigs() {
    for (const el of ringed) el.classList.remove("noting");
    ringed = [...(noting?.segs || []), ...(draft ? [draft] : [])].flatMap((g) => {
      const p = g.lost || !g.quote.includes(FIG) ? null : paraNode(g.idx);
      return p ? figChips(p).filter((c) => Number(c.dataset.off) >= g.s && Number(c.dataset.off) < g.e) : [];
    });
    for (const el of ringed) el.classList.add("noting");
  }
  function paintDraft() {
    ringFigs();
    if (!HL) return;
    const r = draft && figOf([draft]) ? null : draftRange();
    if (r) highlights().set("docx-draft", makeHighlight([r])); else highlights().delete("docx-draft");
  }
  // Ces champs n’ont pas encore été envoyés à Word. Fermer le panneau
  // ne doit ni les publier à l’insu de l’auteur, ni les perdre.
  let recoveredComments = "";
  function unsentComments(): string {
    const current = peek?.note ?? cards.get("draft")?.querySelector("textarea")?.value;
    const texts: string[] = [];
    if (current?.trim()) texts.push(current);
    if (editing && editing.text.trim() && editing.text.trim() !== commentMap.get(editing.id)?.text.trim()) texts.push(editing.text);
    for (const [key, text] of replyDrafts) {
      if (text.trim() && agentDrafts[key.slice(1)]?.text !== text) texts.push(text);
    }
    const all = texts.join("\n\n");
    return all === recoveredComments ? "" : all;
  }
  function cancelDraft() {
    const held = heldCard() === "draft";
    draft = null;
    if (focusKey === "draft") focusKey = "";
    renderCards();
    if (held) backToText(heldSel());
  }
  function postDraft() {
    const field = () => cardsEl.querySelector<HTMLTextAreaElement>('[data-key="draft"] textarea');
    const d = draft, text = field()?.value.trim() || "";
    if (!d || !text) { field()?.focus(); return; }
    const end = { idx: d.idx, off: d.e };
    submitFrom({ a: end, b: end }, async () => {
      // Un double clic l'a déjà envoyé.
      if (draft !== d) return true;
      if (d.lost) { status("Le passage a changé : sélectionne-le de nouveau pour commenter.", true); return false; }
      const before = new Set(model!.comments.map((c) => c.id));
      if (!await sendOp({ op: "comment_range", paragraph: ref(d.idx), start: d.s, end: d.e, text })) return false;
      draft = null;
      const made = model!.comments.find((c) => !before.has(c.id) && isTop(c));
      focusKey = made ? `c${made.id}` : "";
      renderCards();
      return true;
    }, () => field()?.focus({ preventScroll: true }));
  }

  // ------------------------------------------------- bulle d'une modification
  const bub = $("bub");
  function hideBubble() {
    bubAnchor = null;
    bub.classList.remove("show");
    paper.querySelectorAll(".ins.sel,.del.sel").forEach((x) => x.classList.remove("sel"));
  }
  function changeBubble(el: HTMLElement) {
    const id = Number(el.dataset.ch);
    const c = changeMap.get(id);
    if (!c) return;
    // Entre deux versions, on lit qui l'a faite ; il n'y a rien à décider.
    const by = peek ? shownAuthor(c) : c.author, mine = by === author;
    pickChange(id);
    const at = c.date ? `${dateFr(c.date)}, ${timeFr(c.date)}` : "";
    // Thierry, 2026-11-15 : « juste un crochet et un x », sur toutes les
    // modifications, les siennes comprises (elles n'avaient qu'un ✕
    // « Retirer », lu comme « fermer », et pas d'Accepter). La bulle se
    // ferme d'un clic ailleurs ou avec Échap.
    const acts = peek ? "" : `<button class="mini no" data-act="reject" aria-label="${mine ? "Retirer ma retouche" : "Refuser"}" data-tooltip="${mine ? "Retirer" : "Refuser"} (⌥⌘⌫)">${ic("x", 14)}</button><button class="mini ok" data-act="accept" aria-label="Accepter" data-tooltip="Accepter (⌥⌘↩)">${ic("check", 14)}</button>`;
    bub.innerHTML = `${avatar(by, true)}<span class="w"><b>${esc(mine ? "Toi" : firstName(by))}</b> · ${kindLabel(c)}${at ? `<small>${at}</small>` : ""}</span>${acts}`;
    bub.dataset.ch = String(id);
    bubAnchor = el;
    bub.classList.add("show");
    placeBubble();
  }
  /** La bulle suit son passage quand la page défile ; elle part quand il sort. */
  let bubAnchor: HTMLElement | null = null;
  function placeBubble() {
    const el = bubAnchor;
    if (!el || !el.isConnected) { hideBubble(); return; }
    const q = el.getClientRects()[0] || el.getBoundingClientRect();
    const sr = scroller.getBoundingClientRect();
    if (q.bottom < sr.top || q.top > sr.bottom) { hideBubble(); return; }
    const w = bub.offsetWidth, h = bub.offsetHeight;
    let y = q.top - h - 6;
    if (y < sr.top + 8) y = q.bottom + 6;
    let x = q.left + q.width / 2 - w / 2;
    // Figure prise : sa capsule tient le coin haut gauche du cadre ; la bulle
    // prend le coin droit, ou passe dessous si le cadre est étroit.
    if (fig && figLayer.classList.contains("on") && figChip(fig) === el) {
      const fr = (figFrame.classList.contains("on") ? figFrame : figBox).getBoundingClientRect();
      x = fr.right - w;
      y = x < figCap.getBoundingClientRect().right + 8 ? fr.bottom + 8 : fr.top - h - 8;
    }
    bub.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, x))}px`;
    bub.style.top = `${y}px`;
  }
  bub.addEventListener("mousedown", (e) => e.preventDefault());
  bub.addEventListener("click", (e) => {
    const act = ((e.target as HTMLElement).closest("[data-act]") as HTMLElement | null)?.dataset.act;
    if (act === "accept" || act === "reject") decide([Number(bub.dataset.ch)], act);
  });
  document.addEventListener("mousedown", (e) => {
    const t = e.target as HTMLElement;
    if (bub.classList.contains("show") && !t.closest("#bub") && !t.closest(".ins[data-ch],.del[data-ch]")) hideBubble();
  });

  paper.addEventListener("click", (e) => {
    const t = e.target as HTMLElement;
    const s = getSelection();
    if ((s && !s.isCollapsed) || secondary(e)) return;
    // Une équation s'ouvre en LaTeX (fenêtre de l'équation, plus bas).
    if (eqChip(t)) return;
    const ch = view === "revue" ? t.closest(".ins[data-ch],.del[data-ch]") as HTMLElement | null : null;
    if (ch) changeBubble(ch); else hideBubble();
    // Le compteur suit le passage cliqué (ou se remet à « – » ailleurs).
    if (navMode === "ch") {
      const id = chAt(t);
      if (id !== curCh) { setCurCh(id); updateNav(); }
    }
    const cm = t.closest(".cmt[data-c]") as HTMLElement | null;
    if (cm) {
      const ids = cm.dataset.c!.split(" ").map(Number);
      const id = (ids.map(threadOf).find((x) => x?.done === false) ?? threadOf(ids[0]))?.id ?? ids[0];
      if (focusKey !== `c${id}`) focusCard(`c${id}`, false);
    } else if (!ch && focusKey && focusKey !== "draft") {
      focusKey = "";
      renderCards();
    }
  });

  // ------------------------------------------------- figure à la main
  // Un clic sur une figure la sélectionne : cadre fin autour d'elle et de sa
  // légende, capsule (poignée, alignement, menu) et quatre poignées de taille.
  // On la glisse entre deux paragraphes (barre d'atterrissage), ou, petite,
  // entre deux mots (curseur épais) ; en suivi, comme Word : ancienne place
  // barrée, nouvelle ajoutée, un seul geste à décider. La taille et le texte de
  // remplacement ne se suivent pas (Word non plus).
  /** `fresh` : ajoutée à l'instant, pas encore cliquée. */
  type FigSel = { idx: number; index: number; key: string; fresh?: boolean };
  type FigBlock = { fig: number; first: number; last: number };
  let fig: FigSel | null = null;
  const figLayer = document.createElement("div");
  figLayer.id = "figui";
  figLayer.innerHTML = `<div class="fg-frame"></div><div class="fg-was"></div><div class="fg-box"><i class="fg-h tl" data-h="tl"></i><i class="fg-h tr" data-h="tr"></i><i class="fg-h bl" data-h="bl"></i><i class="fg-h br" data-h="br"></i></div><div class="fg-cap" role="toolbar" aria-label="Figure sélectionnée"></div>`;
  scroller.appendChild(figLayer);
  const [figFrame, figWas, figBox, figCap] = Array.from(figLayer.children) as HTMLElement[];
  const FIG_INLINE = "Cette image est dans une ligne de texte : glisse-la à la souris.";
  /** Plus haute que cela, en points, une image ne va pas dans une ligne de texte. */
  const FIG_TALL = 36;
  /** Ce qui montre l'image prise, le temps qu'on la glisse dans le texte. */
  let figFree: HTMLElement | null = null;

  const paraNode = (idx: number): HTMLElement | null => byRank[idx] || null;
  const figKey = (idx: number) => { const p = model!.paragraphs[idx]; return `${p.story || ""}|${p.para_id || p.id}`; };
  const figIdxOf = (key: string) => (model ? model.paragraphs.findIndex((_, k) => figKey(k) === key) : -1);
  /** Figures d'un paragraphe qu'on peut prendre : celles qui ne sont pas barrées. */
  const figChips = (p: Element) => (Array.from(p.querySelectorAll(":scope > .chip.fig[data-chip]")) as HTMLElement[]).filter((c) => !c.dataset.del).sort((a, b) => Number(a.dataset.fig) - Number(b.dataset.fig));
  const figChipAt = (t: EventTarget | null): HTMLElement | null => {
    const el = t instanceof Element ? (t.closest(".chip.fig") as HTMLElement | null) : null;
    return el && paper.contains(el) && !el.dataset.del && el.querySelector("img") ? el : null;
  };
  const figChip = (f: FigSel) => { const p = paraNode(f.idx); return p ? figChips(p)[f.index] || null : null; };
  /** Le morceau du modèle de la figure sélectionnée (largeur, texte de remplacement). */
  const figSeg = (f: FigSel) => virtualSegments(f.idx).filter((s) => s.media && s.rev !== "del" && s.rev !== "moveFrom")[f.index] || null;
  /** Son habillage, ou celui du cadre qu'elle partage avec sa légende ; aucun dans le fil du texte. */
  const figFloat = (f = fig): Float | null => (f && (model!.paragraphs[f.idx].frame || figSeg(f)?.float)) || null;
  const figCm = (px: number) => (px * 2.54 / 96).toLocaleString("fr-CA", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  /** Bloc qui se déplace d'un coup : le paragraphe de la figure et celui de
   *  sa légende ; null pour une figure prise dans une ligne de texte. */
  function figBlock(idx: number): FigBlock | null {
    const p = model?.paragraphs[idx];
    if (!p || p.story || !p.figure) return null;
    let cap = -1;
    const c = p.figure.caption;
    if (c && /^p\d+$/.test(c)) {
      const k = Number(c.slice(1));
      const q = model!.paragraphs[k];
      if (q && !q.story && q.id === c && Math.abs(k - idx) === 1) cap = k;
    }
    return { fig: idx, first: cap >= 0 ? Math.min(idx, cap) : idx, last: cap >= 0 ? Math.max(idx, cap) : idx };
  }
  /** Figure du bloc qui contient le paragraphe `k` (−1 : aucun). */
  function figOwner(k: number): number {
    const p = model?.paragraphs[k];
    if (!p || p.story) return -1;
    if (p.figure) return k;
    for (const j of [k - 1, k + 1]) {
      const b = figBlock(j);
      if (b && k >= b.first && k <= b.last) return j;
    }
    return -1;
  }
  /** Paragraphe entièrement barré (l'ancienne place d'une figure déplacée). */
  function figGone(k: number): boolean {
    const p = model!.paragraphs[k];
    const m = p.mark_change !== undefined ? changeMap.get(p.mark_change) : undefined;
    return !!m && m.kind === "paragraph-del" && p.segments.every((s) => s.rev === "del" || s.rev === "moveFrom" || !s.text);
  }
  type Box = { l: number; t: number; r: number; b: number };
  /** Ce qui est dessiné dans un paragraphe : images, zones de texte, lettres
   *  (pas ses marges, ni l'intervalle qui le repousse à la page suivante). */
  function figInk(el: HTMLElement, box: Box | null): Box | null {
    const add = (q: DOMRect) => {
      if (q.width < 0.5 || q.height < 0.5) return;
      box = box ? { l: Math.min(box.l, q.left), t: Math.min(box.t, q.top), r: Math.max(box.r, q.right), b: Math.max(box.b, q.bottom) } : { l: q.left, t: q.top, r: q.right, b: q.bottom };
    };
    el.querySelectorAll<HTMLElement>("img, .d-sh").forEach((n) => { if (!n.closest(".d-gap")) add(n.getBoundingClientRect()); });
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const rg = document.createRange();
    for (let t = walk.nextNode() as Text | null; t; t = walk.nextNode() as Text | null) {
      if (!t.data.trim() || t.parentElement?.closest(".d-gap")) continue;
      rg.selectNodeContents(t);
      for (const q of Array.from(rg.getClientRects())) add(q);
    }
    return box;
  }

  /** La figure et sa légende ne font qu'un : elles se déplacent d'un bloc. */
  const figPair = (blk: FigBlock | null): boolean => !!blk && (blk.last > blk.first || model!.paragraphs[blk.fig].text.replace(/\uFFFC/g, "").trim() !== "");
  /** Capsule : la poignée, l'alignement d'une image seule sur sa ligne, le menu. */
  function figDraw() {
    if (!fig || !model) return;
    const blk = figBlock(fig.idx), p = model.paragraphs[fig.idx], f = figFloat();
    const now = f ? f.align : p.align || p.look?.align || "left";
    const how = f ? "Glisser pour déplacer, ou les flèches du clavier" : blk ? `Glisser pour déplacer, ou ${keys("⌥↑")} et ${keys("⌥↓")}` : "Glisser pour déplacer";
    const aligns = blk || f ? `<span class="fg-al" role="group" aria-label="Alignement">${ALIGN.slice(0, 3).map(([a, label]) => {
      const on = now === a || (a === "left" && now === "both");
      return `<button class="mini${on ? " on" : ""}" data-align="${a}" aria-pressed="${on}" aria-label="${label}" data-tooltip="${label}">${ic(a === "left" ? "alLeft" : a === "center" ? "alCenter" : "alRight", 14)}</button>`;
    }).join("")}</span>` : "";
    const wrap = figWraps(fig.idx) ? `<button class="mini" data-act="wrap" aria-label="Habillage" aria-haspopup="menu" data-tooltip="Habillage : ${WRAPS.find((w) => w.way === (f?.wrap || "inline"))!.label.toLowerCase()}">${ic("wrapSquare", 14)}</button>` : "";
    const name = p.story || AtelierDocxCaptions.captioned(model, fig.idx) ? "" : `<button class="mini" data-act="caption" aria-label="Légende" data-tooltip="Légende">${ic("caption", 14)}</button>`;
    const html = `<span class="fg-grip" data-tooltip="${how}">${ic("grip", 14)}</span><span class="fg-lb">${figPair(blk) ? "Figure et légende" : "Image"}</span>${aligns}<i class="fg-vs"></i>${wrap}${name}${wrap || name ? '<i class="fg-vs"></i>' : ""}<button class="mini" data-act="note" aria-label="Annoter" data-tooltip="Annoter">${ic("note", 14)}</button><button class="mini" data-act="chat" aria-label="${JOIN}" data-tooltip="${JOIN}">${ic("bubble", 14)}</button><button class="mini" data-act="more" aria-label="Actions sur l'image" aria-haspopup="menu" data-tooltip="Actions sur l'image">${ic("more", 14)}</button>`;
    if (figCap.dataset.html !== html) { figCap.innerHTML = html; figCap.dataset.html = html; }
  }
  let figRaf = 0;
  const figQueue = () => { if (fig && !figRaf) figRaf = requestAnimationFrame(figPlace); };
  function figPlace() {
    if (figRaf) { cancelAnimationFrame(figRaf); figRaf = 0; }
    const chip = figFree || (fig ? figChip(fig) : null);
    const img = chip ? (chip.querySelector("img") as HTMLElement | null) : null;
    if (!fig || !img || !model) { figLayer.classList.remove("on"); return; }
    const host = scroller.getBoundingClientRect();
    const dx = scroller.scrollLeft - host.left, dy = scroller.scrollTop - host.top;
    const put = (el: HTMLElement, l: number, t: number, w: number, h: number) => {
      el.style.transform = `translate(${Math.round(l + dx)}px, ${Math.round(t + dy)}px)`;
      el.style.width = `${Math.round(w)}px`;
      el.style.height = `${Math.round(h)}px`;
    };
    const ir = img.getBoundingClientRect();
    put(figBox, ir.left, ir.top, ir.width, ir.height);
    let fr: Box = { l: ir.left, t: ir.top, r: ir.right, b: ir.bottom };
    let framed = false;
    const blk = figBlock(fig.idx);
    if (blk) {
      let ink = figFree && figInk(figFree, null);
      for (let k = blk.first; k <= blk.last && !figFree; k++) { const n = paraNode(k); if (n) ink = figInk(n, ink); }
      if (ink && (ink.b - ink.t > ir.height + 2 || ink.r - ink.l > ir.width + 2)) {
        fr = { l: ink.l - 8, t: ink.t - 8, r: ink.r + 8, b: ink.b + 4 };
        framed = true;
      }
    }
    figFrame.classList.toggle("on", framed);
    if (framed) put(figFrame, fr.l, fr.t, fr.r - fr.l, fr.b - fr.t);
    figCap.style.transform = `translate(${Math.round(Math.max(fr.l, host.left + 8) + dx)}px, ${Math.round(fr.t - 32 + dy)}px)`;
    figLayer.classList.add("on");
    if (bubAnchor) placeBubble();
  }
  const figWatch = new MutationObserver(figQueue);
  new ResizeObserver(figQueue).observe(paper);

  /** Le curseur se range après la figure : ⌘Z, l'alignement de la barre et la
   *  frappe partent de là (il n'est pas dessiné tant qu'elle est prise). */
  function figCaret() {
    const chip = fig ? figChip(fig) : null;
    if (!fig || !chip) return;
    if (document.activeElement !== paper) paper.focus({ preventScroll: true });
    setCaret({ idx: fig.idx, off: Number(chip.dataset.off) + Number(chip.dataset.len) });
  }
  function figSelect(idx: number, index: number) {
    if (!model || !model.paragraphs[idx] || locked()) return;
    pushEnd();
    fig = { idx, index, key: figKey(idx) };
    document.body.classList.add("fig-on");
    figWatch.observe(paper, { childList: true, subtree: true });
    figCaret();
    figDraw();
    figPlace();
  }
  /** Prend l'image que la base vient de poser, et la montre. */
  function figSeat(at?: Seat) {
    const idx = at ? idxOfRef(model!, at.paragraph) : -1;
    if (idx < 0) return;
    figSelect(idx, at!.index);
    showWhole(fig && figChip(fig));
  }
  function figClear() {
    if (!fig) return;
    pushEnd();
    Carry.stop();
    fig = null;
    document.body.classList.remove("fig-on");
    figWatch.disconnect();
    figLayer.classList.remove("on");
    if (openTrigger && figCap.contains(openTrigger)) closeMenu();
  }
  /** Après chaque modèle : la figure prise le reste si elle existe encore. */
  function figSync() {
    Carry.stop();
    if (!fig || !model) return;
    let idx = fig.idx;
    if (!model.paragraphs[idx] || figKey(idx) !== fig.key) idx = figIdxOf(fig.key);
    const p = idx >= 0 ? paraNode(idx) : null;
    if (!p || !figChips(p)[fig.index] || locked()) { figClear(); return; }
    fig.idx = idx;
    if ((document.activeElement === paper || document.activeElement === document.body) && !caretNode()) figCaret();
    figDraw();
    // Les flèches l'ont encore portée plus loin que ce que la base vient de dire.
    const out = pushed && figRoom();
    if (out) figHold(out, pushed!, false);
    figQueue();
  }

  /** Déplace le bloc devant le paragraphe `to` (ou juste après lui). */
  function figMoveTo(to: number, after: boolean) {
    if (!fig || !model?.paragraphs[to]) return;
    const dest = track(to);
    structural(async () => {
      if (!fig || !model) return;
      const got: { r?: { moved?: boolean; paragraph?: string; changes?: number[] } } = {};
      const ok = await sendOp({ op: "move_figure", paragraph: ref(fig.idx), to: ref(dest()), after }, (_m, r) => { got.r = r; return null; });
      const r = got.r;
      if (!ok || !r || !model) return;
      const k = /^p\d+$/.test(r.paragraph || "") ? Number(r.paragraph!.slice(1)) : -1;
      if (k >= 0 && model.paragraphs[k] && !model.paragraphs[k].story) {
        figSelect(k, 0);
        reveal(paraNode(k));
      }
      if (r.moved) status(r.changes && r.changes.length ? "Figure déplacée, en suivi" : "Figure déplacée");
    });
  }
  /** ⌥↑ / ⌥↓ : d'un bloc, un autre objet et sa légende compris. */
  function figStep(dir: number) {
    if (!fig || !model) return;
    const blk = figBlock(fig.idx);
    if (!blk) { status(FIG_INLINE); return; }
    const all = unitsAround(blk.fig);
    let j = all.findIndex((u) => u.last >= blk.fig) + dir;
    while (all[j] && figGone(all[j].first)) j += dir;
    const at = all[j] && (dir < 0 ? between(all[j - 1], all[j], blk.fig) : between(all[j], all[j + 1], blk.fig));
    if (at) figMoveTo(at.to, at.after); else status(dir < 0 ? "Rien au-dessus où poser la figure" : "Rien en dessous où poser la figure");
  }

  /** Le cadre du curseur à cette place, au bord d'un objet ou dans une ligne vide compris. */
  function slotBox(pos: Pos): DOMRect | null {
    const at = domOf(pos), r = document.createRange();
    if (!at) return null;
    r.setStart(at.node, at.offset);
    const q = r.getClientRects()[0];
    if (q?.height) return q;
    const next = at.node.childNodes[at.offset], el = next || at.node.childNodes[at.offset - 1];
    const box = el instanceof Element ? el.getBoundingClientRect() : null;
    return box && new DOMRect(next ? box.left : box.right, box.top, 0, box.height);
  }
  /** La place entre deux caractères sous le pointeur ; aucune à côté des lignes, ou dans une autre histoire. */
  function slotAt(x: number, y: number, story: string): DocxPlace | null {
    const r = document.caretRangeFromPoint?.(x, y), c = r ? null : document.caretPositionFromPoint?.(x, y);
    const node = r?.startContainer ?? c?.offsetNode, pos = node && paper.contains(node) ? posOf(node, r ? r.startOffset : c!.offset) : null;
    if (!pos || storyAt(pos.idx) !== story) return null;
    const o = scroller.getBoundingClientRect(), line = parseFloat(getComputedStyle(paraNode(pos.idx)!).lineHeight) || 0;
    // Au bout d'une ligne, la place trouvée se dessine au début de la
    // suivante : celle d'avant est sous le pointeur.
    for (const off of [pos.off, pos.off - 1]) {
      const q = off < 0 ? null : slotBox({ idx: pos.idx, off });
      if (q && Math.abs(y - q.top - q.height / 2) <= Math.max(q.height, line) / 2) return { x: q.left - o.left + scroller.scrollLeft, y: q.top - o.top + scroller.scrollTop, h: q.height, to: pos.idx, off };
    }
    return null;
  }
  // Gestes à la souris : glisser l'image, ou tirer un coin pour la taille.
  function figGrab(e: MouseEvent) {
    pushEnd();
    if (fig) fig.fresh = false;
    Carry.grab(e, () => {
      const chip = fig && figChip(fig), img = chip?.querySelector("img");
      if (!fig || !chip || !img) return null;
      const { idx } = fig, blk = figBlock(idx), ghost = img.cloneNode() as HTMLImageElement, from: Element[] = [chip];
      // Dans le corps du texte, hors des tableaux, les mots s'écartent pour elle.
      const story = storyAt(idx), open = !!model!.page && !story && !model!.paragraphs[idx].cell;
      if (open && figFloat()) return { nest: figSelf(e), drop: () => undefined };
      ghost.removeAttribute("style");
      ghost.alt = "";
      if (blk && figPair(blk)) {
        from.pop();
        for (let k = blk.first; k <= blk.last; k++) { const p = paraNode(k); if (p) from.push(p); }
        return { ghost, from, places: () => places(blk.fig, blk.first, blk.last), drop: (at) => figMoveTo(at.to, !!at.after), nest: open ? figNest(blk) : undefined };
      }
      // Seule, elle va aussi dans une autre cellule ; petite, dans une ligne.
      const at = Number(chip.dataset.off), small = (figSeg(fig)?.height || Infinity) * 0.75 <= FIG_TALL;
      if (small) ghost.style.width = `${Math.min(120, img.getBoundingClientRect().width)}px`;
      return {
        ghost, from,
        home: (x, y) => homeAt(x, y, story, true),
        places: (home) => places(home, blk ? idx : -1, blk ? idx : -1),
        spot: !small ? undefined : (x, y) => {
          const s = slotAt(x, y, story);
          return s && { ...s, noop: s.to === idx && (s.off === at || s.off === at + 1) };
        },
        drop: (to, copy) => figPut(to, copy),
        nest: open && !small ? figNest(blk) : undefined,
      };
    });
  }
  /** Largeur de la colonne du texte, en points ; 0 si le document n'a pas de page. */
  const figRoomy = (idx: number) => (model?.page ? colOf(pageFor(idx)) : 0);
  /** L'image prise est encore dans le fil du texte : sa place dans un paragraphe,
   *  avec sa légende. Presque aussi large que la colonne, elle s'y ramène à la moitié. */
  function figNest(blk: FigBlock | null) {
    const { idx, index } = fig!, q = figChip(fig!)!.querySelector("img")!.getBoundingClientRect(), wide = figRoomy(idx);
    const own = q.width / ptPx, w = own > wide * 2 / 3 ? wide / 2 : own, width = w < own ? Math.round(w / 0.75) : undefined;
    let h = q.height / ptPx * w / own;
    const said = blk ? Array.from({ length: blk.last - blk.first + 1 }, (_, k) => blk.first + k).filter((k) => k !== idx).flatMap((k) => paraNode(k) || []) : [];
    if (said.length) {
      const box = document.createElement("div");
      box.className = "d-fb d-raw";
      Object.assign(box.style, { width: shU(w), visibility: "hidden" });
      box.append(...said.map((p) => p.cloneNode(true)));
      paper.appendChild(box);
      h += box.getBoundingClientRect().height / ptPx;
      box.remove();
    }
    return nestHole(w, h, (at, done) => figNestAt(idx, index, at, { wrap: "square", width }, done), blk || undefined);
  }
  /** Déjà dans le texte : elle suit la main, et les mots s'écartent pour elle.
   *  Une copie la montre ; l'originale attend, cachée, que le document la mette là. */
  function figSelf(e: MouseEvent) {
    const { f, el, w } = figRoom()!, { idx, index } = fig!, q = el.getBoundingClientRect(), framed = el.classList.contains("d-fb");
    const show = (framed ? el.parentElement! : el).cloneNode(true) as HTMLElement, box = framed ? show.firstElementChild as HTMLElement : show;
    show.setAttribute("aria-hidden", "true");
    for (const x of [show, ...Array.from(show.querySelectorAll<HTMLElement>("[id],[data-idx],[data-ch],[data-c],[data-chip]"))]) {
      x.removeAttribute("id");
      for (const k of ["idx", "ch", "c", "chip", "off", "len", "fig"]) delete x.dataset[k];
    }
    return Nest.carry({
      w, h: q.height / ptPx, gap: f.gap, wraps: wraps(f), grip: { idx, x: e.clientX - q.left, y: e.clientY - q.top },
      show: (at) => {
        el.style.display = at === undefined ? "" : "none";
        figFree = at ? box : null;
        document.body.classList.toggle("fig-free", !!at);
        if (!at) { show.remove(); figQueue(); return; }
        seatFloat(box, { ...f, x: at.x, y: at.y, align: at.align, page_y: false }, w);
        const p = byRank[at.idx];
        if (framed ? show.nextElementSibling === p : show.parentNode === p) return;
        if (framed) p.before(show); else p.appendChild(show);
      },
      top: () => topIn(box),
      drop: (at, done) => figNestAt(idx, index, at, {}, done),
    });
  }
  /** Pose dans le texte l'image d'un paragraphe, là où elle se montre. */
  function figNestAt(idx: number, index: number, at: NestPlace, more: Op, done: (lay?: boolean) => void) {
    const from = track(idx), to = track(at.idx);
    structural(async () => {
      let r: Seat | undefined;
      const place = at.align ? { align: at.align } : { x: at.x };
      const ok = await sendOp({ op: "wrap_image", paragraph: ref(from()), index, to: ref(to()), ...place, y: at.told, ...more }, (_m, got) => { done(); r = got; return null; });
      if (!ok) { done(true); return; }
      figSeat(r);
      if (more.wrap) untold("Texte autour de l'image", "l'habillage"); else sayMoved();
    });
  }
  /** Pose l'image ailleurs, ou une copie : dans une ligne, ou seule entre deux blocs. */
  function figPut(at: DocxPlace, copy: boolean) {
    if (!fig || !model) return;
    if (figBlock(fig.idx) && at.off === undefined && !copy && sameCell(at.to, fig.idx)) { figMoveTo(at.to, !!at.after); return; }
    const from = track(fig.idx), to = track(at.to), { index } = fig;
    structural(async () => {
      let r: (Seat & { moved: boolean }) | undefined;
      const k = to(), off = at.off ?? (at.after ? cp(virtualText(k)) : 0);
      await sendOp({ op: "move_image", paragraph: ref(from()), index, to: ref(k), at: off, place: at.off === undefined ? "own" : "line", copy }, (_m, got) => { r = got; return null; });
      figSeat(r);
      if (r?.moved) status(`Image ${copy ? "copiée" : "déplacée"}${tracked ? ", en suivi" : ""}`);
    });
  }
  /** Hauteur d'un objet telle qu'il se voit, en points, depuis d'où un paragraphe
   *  la compte : le haut de ce qu'il a sur sa feuille. */
  function heightOf(el: HTMLElement): number {
    const c = chunkOf(el), s = c?.hung.find((x) => x.el === el), y = Number(el.dataset.y);
    if (!c || !s) return el.dataset.py === undefined ? y : (el.getBoundingClientRect().top - el.parentElement!.getBoundingClientRect().top) / ptPx;
    const on = sheetOf(c, s.b, s.line), slip = s.slip ?? Wrap.stays(c.el).find((x) => x.el === el)?.slip ?? 0;
    return y + (slip + (el.dataset.py === undefined ? 0 : on.up - Math.max(c.blocks[s.b].at, on.from))) / ptPx;
  }
  /** Une image posée hors de la ligne, ou le cadre qu'elle partage avec sa
   *  légende : ce qui la porte, son coin et sa largeur en points, et de combien
   *  elle peut monter ou descendre sans quitter le texte de sa feuille. */
  function figRoom() {
    const chip = fig && figChip(fig), f = figFloat(), el = f && (chip?.closest<HTMLElement>(".d-fb") || chip);
    if (!f || !el) return null;
    const q = el.getBoundingClientRect(), o = el.parentElement!.getBoundingClientRect();
    const y = q.top - paper.getBoundingClientRect().top, { pg, top } = leafAt(y), at = (y - top) / ptPx;
    return {
      f, el, x: (q.left - o.left) / ptPx, y: heightOf(el), w: q.width / ptPx, wide: o.width / ptPx,
      up: Math.max(0, at - pg.top), down: Math.max(0, pg.height - pg.bottom - at - q.height / ptPx),
    };
  }
  /** La montre ailleurs, ou plus large, sans attendre la base ; les mots suivent. */
  function figHold({ f, el, w }: NonNullable<ReturnType<typeof figRoom>>, to: { x?: number; y?: number; w?: number }, now = true) {
    seatFloat(el, { ...f, ...(to.x === undefined ? {} : { x: to.x, align: undefined }), ...(to.y === undefined ? {} : { y: to.y, page_y: false }) }, to.w ?? w);
    if (el.classList.contains("d-fb")) el.style.width = shU(to.w ?? w);
    scheduleLines(fig!.idx);
    if (!now) return;
    flushLines();
    figPlace();
  }
  /** Un coin tiré : proportions gardées, largeur annoncée en centimètres. Hors
   *  de la ligne, le coin d'en face ne bouge pas, sauf si elle tient à un bord. */
  function figSize(e: MouseEvent, corner: string) {
    const img = fig && figChip(fig)?.querySelector("img"), box = img?.closest<HTMLElement>(".d-p"), out = figRoom();
    if (!fig || !img || !box) return;
    fig.fresh = false;
    const r = img.getBoundingClientRect(), cs = getComputedStyle(box), css = [img.style.width, img.style.aspectRatio];
    const unit = model!.page ? ptPx * 0.75 : 1;
    // Celles du fichier, sauf d'une image étirée : le document n'en garde que des pixels entiers.
    const file = img.naturalHeight / img.naturalWidth, slim = Math.abs(file * r.width - r.height) < unit ? file : r.height / r.width;
    const high = (w: number) => Math.max(1, Math.round(w / unit * slim));
    const sx = corner.includes("r") ? 1 : -1, sy = corner.includes("b") ? 1 : -1, min = Math.min(24 * unit, r.width / 2);
    const room = out ? Math.min(out.f.align ? out.wide : sx > 0 ? out.wide - out.x : out.x + out.w, (r.height / ptPx + (sy > 0 ? out.down : out.up)) * r.width / r.height) * ptPx
      : box.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
    const max = Math.max(r.width, room);
    const corners = (w: number) => {
      const less = (now: number, was: number) => (was - now) / ptPx;
      return { ...(out!.f.align || sx > 0 ? {} : { x: out!.x + less(w, r.width) }), ...(sy > 0 ? {} : { y: out!.y + less(high(w) * unit, r.height) }) };
    };
    let w = r.width;
    Carry.follow(e, {
      cursor: sx === sy ? "nwse-resize" : "nesw-resize", slack: 2,
      start: () => {
        const o = scroller.getBoundingClientRect();
        figWas.style.transform = `translate(${Math.round(r.left - o.left + scroller.scrollLeft)}px, ${Math.round(r.top - o.top + scroller.scrollTop)}px)`;
        figWas.style.width = `${Math.round(r.width)}px`;
        figWas.style.height = `${Math.round(r.height)}px`;
        figWas.classList.add("on");
      },
      move: (m) => {
        const kx = 1 + sx * (m.clientX - e.clientX) / r.width, ky = 1 + sy * (m.clientY - e.clientY) / r.height;
        // Au pixel près, comme le document la gardera : les mots coulent déjà autour de cette taille.
        w = Math.round(Math.max(min, Math.min(max, r.width * (Math.abs(kx - 1) > Math.abs(ky - 1) ? kx : ky))) / unit) * unit;
        img.style.width = `${w}px`;
        img.style.aspectRatio = `${Math.round(w / unit)} / ${high(w)}`;
        Carry.say(`${figCm(w / unit)} cm`, m);
        if (out) figHold(out, { ...corners(w), w: w / ptPx }); else figPlace();
      },
      end: (ok) => {
        figWas.classList.remove("on");
        if (ok && Math.abs(w - r.width) >= 2) { figResize(Math.round(w / unit), out && corners(w)); return; }
        [img.style.width, img.style.aspectRatio] = css;
        if (out) figHold(out, {}); else figQueue();
      },
    });
  }
  /** `corner` : ce que bouge, hors de la ligne, le coin d'où part sa place. */
  function figResize(width: number, corner: { x?: number; y?: number } | null) {
    structural(async () => {
      if (!fig || !model) return;
      const at = { paragraph: ref(fig.idx), index: fig.index, width };
      const ok = await sendOp(corner ? { op: "wrap_image", ...at, ...corner } : { op: "resize_image", ...at }, () => null);
      // Refusée, ou ramenée à la même largeur : la page reprend la taille du document.
      if (fig) figRedo();
      if (ok) untold(`Image à ${figCm(width)} cm de large`, "les tailles");
    });
  }
  /** Redessine l'image prise comme le document la dit. */
  function figRedo() {
    repaint(fig!.idx);
    const f = figFloat(), box = figChip(fig)?.closest<HTMLElement>(".d-fb");
    if (f && box) { if (f.w) box.style.width = shU(f.w); seatFloat(box, f, f.w || 0); }
    figSync();
  }
  /** Dit un geste que Word ne garde pas dans les révisions, et de quoi y revenir. */
  function untold(text: string, what: string) {
    if (tracked) toast(`${text}. Word ne suit pas ${what}.`, false, 6000, { label: "Annuler", kbd: keys("⌘Z"), run: () => void undo(false) }); else status(text);
  }

  // Les flèches portent une image posée hors de la ligne : six points à la
  // fois, un seul avec ⌥. Le document change une fois, quand elles s'arrêtent.
  let pushed: { at: () => number; index: number; x?: number; y?: number; timer: number } | null = null;
  /** Une image déplacée dans le texte : dit une fois que Word ne le suit pas. */
  let toldMove = false;
  function figPush(dx: number, dy: number) {
    const r = figRoom();
    if (!fig || !r) return;
    changedWord();
    pushed ||= { at: track(fig.idx), index: fig.index, timer: 0 };
    if (dx) pushed.x = Math.max(0, Math.min(r.wide - r.w, r.x + dx));
    if (dy) pushed.y = r.y + Math.max(-r.up, Math.min(r.down, dy));
    figHold(r, pushed);
    clearTimeout(pushed.timer);
    pushed.timer = window.setTimeout(pushEnd, 500);
  }
  function pushEnd() {
    if (!pushed) return;
    const { at, index, x, y, timer } = pushed;
    clearTimeout(timer);
    pushed = null;
    structural(async () => {
      const ok = await sendOp({ op: "wrap_image", paragraph: ref(at()), index, x, y }, () => null);
      if (!ok) { if (fig) figRedo(); } else sayMoved();
    });
  }
  function sayMoved() {
    if (toldMove) return;
    toldMove = true;
    untold("Image déplacée", "cette place");
  }

  // Joindre au chat : la figure elle-même, que l'agent regarde, et sa place
  // dans le document, où il sait la commenter ou la remplacer. Rien ne part :
  // elle attend dans la boîte du chat, avec ce qu'on voudra en dire.
  const JOIN = "Joindre au chat";
  /** Le signe qui tient la place d'une image dans le texte, comme de tout objet. */
  const FIG = "\uFFFC";
  /** Sa légende, telle qu'elle est écrite, et le nom qu'elle lui donne (« Figure 2.4 »). */
  function figCalled(idx: number): { name: string; words: string } {
    const P = model!.paragraphs, blk = figBlock(idx);
    const cap = [idx, idx - 1, idx + 1].find((k) => P[k]?.legend && AtelierDocxCaptions.named(model!, k)?.at === idx)
      ?? (blk ? (blk.first < idx ? blk.first : blk.last) : -1);
    const words = cap < 0 ? "" : P[cap].text.replace(/[\s\uFFFC]+/g, " ").trim(), at = /^p(\d+)$/.exec(P[idx].id);
    return { name: P[cap]?.legend?.cite.full || (at ? `Image ¶ ${at[1]}` : "Image"), words };
  }
  /** La place d'une figure dans son paragraphe : un seul signe, comme une lettre. */
  function figSpan(f: FigSel | null): Span | null {
    const off = Number((f && figChip(f)?.dataset.off) ?? NaN);
    return f && !Number.isNaN(off) ? { idx: f.idx, was: model!.paragraphs, s: off, e: off + 1, quote: FIG } : null;
  }
  /** La figure que ces passages désignent, s'ils ne tiennent qu'elle. */
  function figOf(segs: Span[]): FigSel | null {
    const g = segs.length === 1 && segs[0].quote === FIG && !segs[0].lost ? segs[0] : null, p = g && paraNode(g.idx);
    const index = p ? figChips(p).findIndex((c) => Number(c.dataset.off) === g.s) : -1;
    return index < 0 ? null : { idx: g!.idx, index, key: figKey(g!.idx) };
  }
  /** `at` : une figure de l'Original, où rien ne se prend ; sinon, celle qui est prise. */
  function figJoin(at?: FigSel) {
    if (waits(() => figJoin(at))) return;
    const g = model && figSpan(at || fig);
    if (g) figSend({ segs: [g] }, "");
  }
  /** La figure et ce qu'on en dit, dans la boîte du chat. */
  function figSend(t: Target, note: string) {
    if (waits(() => figSend(t, note))) return;
    rebaseSeg(t.segs[0]);
    const f = figOf(t.segs), img = f && figChip(f)?.querySelector("img"), seg = f && figSeg(f);
    if (!f || !img || !seg) { if (note) { holdNote(t, note, true); status("La figure a changé : annote-la de nouveau, ta note t'attend.", true); } return; }
    const p = model!.paragraphs[f.idx], { name, words } = figCalled(f.idx), said = words || (seg.alt || "").trim();
    const text = `${PATH} (${p.id}) : ${words ? "figure" : "image"}${said ? ` « ${said} »` : ""}\nDans le document, atelier_docx la désigne par paragraph=${p.id}, image=${f.index + 1}.${note ? `\nCommentaire : ${note}` : ""}`;
    Pictures.shown(img.dataset.src || img.src).then((image) => {
      if (!toChatList.some((it) => it.text === text)) toChatList.push({ text, segs: t.segs.map((g) => ({ ...g })) });
      paintNotes();
      toChat(text, { name, image, ...(note ? { note } : {}) });
    }, (e: Error) => { holdNote(t, note); status(e.message, true); });
  }
  /** Annoter la figure prise : la boîte de note d'un passage. */
  function figNote() {
    if (waits(figNote)) return;
    const g = model && figSpan(fig);
    if (!g) return;
    letGo();
    hideBubble();
    askNote({ segs: [g] }, null, { onKeep: () => commitNote("doc") });
  }
  /** Ce que la boîte de note ne doit pas couvrir : la figure, et sa légende quand elles sont prises ensemble. */
  const figWall = (f: FigSel): DOMRect => (fig?.key === f.key && fig.index === f.index ? figFrame.classList.contains("on") ? figFrame : figBox : figChip(f)!.querySelector("img")!).getBoundingClientRect();

  // Menu de la figure : annoter, joindre au chat, remplacer, texte de remplacement, supprimer.
  function figMenu(at: MenuAt, more: Item[] = []) {
    showMenu(at, [
      ...more,
      { label: "Annoter…", run: figNote },
      { label: JOIN, run: () => figJoin() },
      { label: "", sep: true },
      { label: "Remplacer par un fichier…", run: () => pickPictures(false, (files) => figSwap(() => Pictures.read(files))) },
      { label: "Remplacer par une figure du projet…", run: () => void projectPictures(at, (path) => figSwap(async () => [{ path }])) },
      { label: "", sep: true },
      { label: "Texte de remplacement…", run: figAlt },
      { label: "", sep: true },
      { label: "Supprimer l'image", html: `<span>Supprimer l'image</span>${hint("⌫")}`, danger: true, run: figDelete },
    ]);
  }
  function figAlign(align: string) {
    structural(async () => {
      if (fig) await sendOp(figFloat() ? { op: "wrap_image", paragraph: ref(fig.idx), index: fig.index, align } : { op: "format_paragraph", paragraph: ref(fig.idx), props: { align } }, () => null);
    });
  }

  // Habillage : comment les mots passent autour d'une image. Comme Word, il ne
  // se suit pas.
  type Way = "inline" | Float["wrap"];
  const WRAPS: { way: Way; label: string; icon: keyof typeof PATHS; said: string }[] = [
    { way: "inline", label: "Dans la ligne", icon: "wrapLine", said: "Image dans la ligne" },
    { way: "square", label: "Texte autour", icon: "wrapSquare", said: "Texte autour de l'image" },
    { way: "topAndBottom", label: "Haut et bas", icon: "wrapTop", said: "Texte au-dessus et au-dessous de l'image" },
    { way: "behind", label: "Derrière le texte", icon: "wrapBehind", said: "Image derrière le texte" },
    { way: "front", label: "Devant le texte", icon: "wrapFront", said: "Image devant le texte" },
  ];
  /** Une image peut-elle sortir de la ligne ici ? Pas dans une note, comme dans Word. */
  const figWraps = (idx: number) => !!model!.page && !(model!.notes || []).some((n) => n.id === storyAt(idx));
  function wrapMenu(at: HTMLElement) {
    const now = figFloat()?.wrap || "inline";
    showMenu(at, [{ label: "Habillage", head: true }, ...WRAPS.map(({ way, label, icon }) => ({ label, icon: ic(icon), on: way === now, run: () => figWrap(way) }))], false, 196);
  }
  function figWrap(way: Way) {
    structural(async () => {
      const chip = fig && figChip(fig), box = chip?.closest<HTMLElement>(".d-fr") || chip?.closest<HTMLElement>(".d-p"), f = figFloat();
      if (!fig || !model || !chip || !box || way === (f?.wrap || "inline")) return;
      const ask: { align?: string; x?: number; y?: number; width?: number } = {};
      const o = box.getBoundingClientRect(), r = chip.getBoundingClientRect(), p = model.paragraphs[fig.idx], beside = way === "square";
      if (!f && figBlock(fig.idx)) {
        // Seule sur sa ligne, au milieu : les mots passent à sa gauche.
        const side = p.align || p.look?.align;
        if (beside) ask.align = side === "left" || side === "both" || !side ? "left" : "right";
      } else if (!f && way !== "inline") {
        // Prise entre deux mots : là où elle est, ou contre le bord le plus proche.
        ask.y = Math.max(0, (r.top - o.top) / ptPx);
        if (beside) ask.align = r.left + r.right < o.left + o.right ? "left" : "right"; else ask.x = (r.left - o.left) / ptPx;
      }
      // Trop large pour que des mots passent à côté : la moitié de la colonne.
      if (beside && r.width > o.width * 2 / 3) ask.width = Math.round(o.width / 2 / ptPx / 0.75);
      let at: Seat | undefined;
      await sendOp({ op: "wrap_image", paragraph: ref(fig.idx), index: fig.index, wrap: way, ...ask }, (_m, got) => { at = got; return null; });
      if (!at) return;
      figSeat(at);
      untold(`${WRAPS.find((w) => w.way === way)!.said}${ask.width ? `, ramenée à ${figCm(ask.width)} cm` : ""}`, "l'habillage");
    });
  }
  /** Une autre image à la même place, et à la même largeur. */
  function figSwap(load: Images) {
    structural(async () => {
      const images = await load();
      if (typeof images === "string") { status(images, true); return; }
      if (fig && await sendOp({ op: "replace_image", paragraph: ref(fig.idx), index: fig.index, ...images[0] }, () => null)) status(tracked ? "Image remplacée, en suivi" : "Image remplacée");
    });
  }
  function figAlt() {
    if (!fig || !model) return;
    const seg = figSeg(fig);
    showPopAt(() => figCap.getBoundingClientRect(), `<label>Texte de remplacement (lu par les lecteurs d'écran, gardé dans le .docx)<input value="${esc(seg?.alt || "")}"></label><div class="c-foot"><button class="btn" data-x="cancel">Annuler</button><button class="btn primary" data-x="send">Enregistrer</button></div>`);
    const input = pop.querySelector("input")!;
    input.focus();
    input.select();
    const save = () => {
      const alt = input.value.trim();
      hidePop();
      structural(async () => {
        if (!fig) return;
        const ok = await sendOp({ op: "set_image_alt", paragraph: ref(fig.idx), index: fig.index, alt }, () => null);
        if (ok) status("Texte de remplacement enregistré");
      });
    };
    pop.querySelector('[data-x="send"]')!.addEventListener("click", save);
    pop.querySelector('[data-x="cancel"]')!.addEventListener("click", () => hidePop());
    input.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") save();
      else if (ev.key === "Escape") { ev.stopPropagation(); hidePop(); }
    });
  }
  function figDelete() {
    if (!fig || !model || locked()) return;
    const at = { idx: fig.idx, index: fig.index };
    figClear();
    structural(async () => {
      const ok = await sendOp({ op: "delete_image", paragraph: ref(at.idx), index: at.index }, () => null);
      if (ok) status(tracked ? "Image supprimée, en suivi" : "Image supprimée");
    });
  }

  paper.addEventListener("mousedown", (e) => {
    if (e.button !== 0 || secondary(e) || locked() || !model) return;
    const chip = figChipAt(e.target);
    const p = chip ? (chip.closest(".d-p") as HTMLElement | null) : null;
    if (!chip || !p || p.dataset.idx === undefined) return;
    const index = figChips(p).indexOf(chip);
    if (index < 0) return;
    // Ni sélection native ni glisser natif : la figure se prend d'un bloc.
    e.preventDefault();
    const idx = Number(p.dataset.idx);
    if (!fig || fig.idx !== idx || fig.index !== index) figSelect(idx, index); else figCaret();
    figGrab(e);
  });
  figLayer.addEventListener("mousedown", (e) => {
    if (e.button !== 0 || secondary(e) || !fig) return;
    const t = e.target as HTMLElement;
    const h = t.closest<HTMLElement>(".fg-h");
    e.preventDefault();
    if (h) figSize(e, h.dataset.h!);
    else if (t.closest(".fg-cap") && !t.closest("button")) figGrab(e);
  });
  figCap.addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("button");
    if (b?.dataset.align) figAlign(b.dataset.align); else if (b?.dataset.act === "wrap") wrapMenu(b); else if (b?.dataset.act === "caption") figName(); else if (b?.dataset.act === "note") figNote(); else if (b?.dataset.act === "chat") figJoin(); else if (b) figMenu(b);
  });
  // Un clic ailleurs dans la page ou la marge la lâche.
  document.addEventListener("mousedown", (e) => {
    if (!fig) return;
    const t = e.target as HTMLElement;
    if (figChipAt(t) || t.closest("#figui,.menu,.pop,#bub,#toast,#btnComment")) return;
    figClear();
  });
  // Clavier : Échap lâche, ⌥↑ ⌥↓ déplacent, ⌫ supprime ; dans le texte, les
  // flèches la portent. Toute autre touche rend la main au curseur.
  const PUSH: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  document.addEventListener("keydown", (e) => {
    if (!fig || e.isComposing) return;
    const t = e.target as HTMLElement | null;
    if (openMenu || (t && t !== paper && t !== document.body && !figLayer.contains(t))) return;
    const mod = e.metaKey || e.ctrlKey;
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); figClear(); hideBubble(); placeCaret(); return; }
    if (PUSH[e.code] && !mod && !e.shiftKey && figFloat()) {
      e.preventDefault();
      e.stopPropagation();
      const [x, y] = PUSH[e.code], far = e.altKey ? 1 : 6;
      figPush(x * far, y * far);
      return;
    }
    if (e.altKey && !mod && !e.shiftKey && (e.code === "ArrowUp" || e.code === "ArrowDown")) {
      e.preventDefault();
      e.stopPropagation();
      figStep(e.code === "ArrowDown" ? 1 : -1);
      return;
    }
    if (!mod && !e.altKey && (e.key === "Backspace" || e.key === "Delete")) { e.preventDefault(); e.stopPropagation(); figDelete(); return; }
    if (mod || ["Shift", "Alt", "Meta", "Control", "CapsLock"].includes(e.key)) return;
    figClear();
    placeCaret();
  }, true);

  // ------------------------------------------------- légendes et renvois
  // Une légende nomme une image, un tableau, une équation ; un renvoi la cite
  // ailleurs dans le texte (docx_captions.ts). Le moteur écrit leurs numéros et
  // les tient à jour.
  type DocxForm = import("./docx_captions").DocxForm;
  /** Le numéro de la page où commence un paragraphe ; vide quand le document n'a pas de feuilles. */
  function folioOf(idx: number): string {
    const el = model!.page && paraNode(seenAt(idx)), r = el && (awake(el) ? el.getBoundingClientRect() : farRect(el, true));
    return r ? folios[nthAt((r.top - paper.getBoundingClientRect().top) / kNow())] : "";
  }
  /** Amène à l'écran tout ce qui va du paragraphe `first` au paragraphe `last`, au milieu si tout y tient. */
  function showSpan(first: number, last: number) {
    const [a, b] = [first, last].map((k) => paraNode(seenAt(k)));
    if (!a || !b) return;
    flushLines();
    attend(a);
    attend(b);
    const { top } = a.getBoundingClientRect(), { bottom } = b.getBoundingClientRect(), sr = scroller.getBoundingClientRect();
    if (top < sr.top + EDGE || bottom > sr.bottom - EDGE) reveal(a, Math.max(EDGE, (sr.height - bottom + top) / 2));
  }
  /** Copie de quoi coller ailleurs un renvoi à cette légende ; hors d'Atelier, son texte. */
  function copyRef(idx: number) {
    const { legend, words } = AtelierDocxCaptions.list(model!).find((c) => c.at === idx)!, { full } = legend.cite;
    paper.focus({ preventScroll: true });
    carried = { text: full, html: `<span data-atelier-ref="${esc(model!.paragraphs[idx].para_id || "")}" title="${esc(words)}">${esc(full)}</span>` };
    document.execCommand("copy");
    status(carried ? "Le renvoi n'a pas pu être copié." : `Renvoi « ${full} » copié`, !!carried);
    carried = null;
  }
  const Captions = AtelierDocxCaptions.mount({
    paper, rootOf, awake, locked, track, structural, status, esc, plain: plainText,
    model: () => model,
    node: (idx) => paraNode(idx),
    busy: () => !!openMenu || !!citeAt || pop.classList.contains("show"),
    page: folioOf,
    show: showSpan,
    html: (idx, from, to) => paraHtml(idx, from, to),
    image: (idx, s) => pictureUrl(model!.paragraphs[idx], s),
    math: async (el, latex) => { await loadKatex(); if (!drawEq(el, latex, true)) el.textContent = latex; },
    ref: (idx) => ref(idx),
    send: (op) => sendOp(op as Op),
    copy: copyRef,
    look: (idx) => askCaptions(idx),
    icon: (name, size) => ic(name, size),
    follow: FOLLOW,
  });
  // Une référence du texte montre l'article de Zotero qu'elle cite, et y mène.
  const References = AtelierDocxReferences.mount({
    paper, esc,
    segments: (idx) => (model?.paragraphs[idx] ? virtualSegments(idx) : null),
    busy: () => !!openMenu || !!citeAt || !!sketch || pop.classList.contains("show"),
    read: async (text, live) => (await api("/docx/references", { path: PATH, text, live })).references,
    open: (r, text) => {
      const cited = { cite: text.slice(r.start, r.end), claim: r.claim, before: r.before || "", page: r.page || "" };
      // L'app refuse un message trop long : l'article s'ouvre alors sans chercher la phrase.
      const fits = cited.cite.length <= 200 && cited.claim.length <= 4000 && cited.page.length <= 100;
      if (parent !== window) parent.postMessage({ type: "atelier-zotero-item", nonce: LANE_NONCE, action: "open", ref: r.item!.ref, ...(fits && { cited }) }, "*");
      else status("L'article s'ouvre depuis Atelier.");
    },
    link: openLink,
    icon: (name, size) => ic(name, size),
  });
  // ---- table des matières, listes des figures et des tableaux
  /** Le document est posé jusqu'à sa dernière page, et rien n'attend sa réponse. */
  const settled = () => !!model?.page && !locked() && !pend.length && !inflight && !structBusy && !backlog.length && !composing && !sketch && !trial && !pressing
    && !stretch && !linesFrame && !laidOutHidden && chunks.every((c) => c.exact && !c.stale && isCalm(c));
  /** Un bouton de la souris est tenu : la sélection se fait. */
  let pressing = false;
  for (const [k, on] of [["pointerdown", true], ["pointerup", false], ["pointercancel", false], ["blur", false]] as const) window.addEventListener(k, () => { pressing = on; }, { capture: true, passive: true });
  const Toc = AtelierDocxToc.mount({
    paper, scroller, track, structural, status, settled,
    model: () => model,
    homes: (m) => AtelierDocxCaptions.homes(m as Model),
    node: (idx) => paraNode(idx),
    awake: (el) => awake(el),
    busy: () => !!openMenu || !!sketch || pop.classList.contains("show"),
    page: folioOf,
    ref: (idx) => ref(idx),
    send: (op, place) => sendOp(op as Op, place ? landed : undefined),
    turn: (op) => turnPages(op as Op),
    copy: (first, last) => {
      const at = readSel(), all: Sel = { a: { idx: first, off: 0 }, b: { idx: last, off: cp(virtualText(last)) } };
      const sel = at && !collapsed(at) ? at : all;
      paper.focus({ preventScroll: true });
      carried = { text: selectionText(sel), html: selectionHtml(sel) };
      document.execCommand("copy");
      const ok = !carried;
      carried = null;
      if (!ok) status("La table n'a pas pu être copiée.", true);
      return ok;
    },
    paste: () => pasteHere(false),
    closeMenu: () => closeMenu(),
    icon: (name, size) => ic(name, size),
    follow: FOLLOW,
  });
  /** Pose une légende à l'image prise ; le curseur attend la suite. */
  function figName() {
    structural(async () => {
      if (!fig) return;
      const op = { op: "insert_caption", paragraph: ref(fig.idx), index: fig.index };
      figClear();
      await sendOp(op, landed);
    });
  }
  /** Le geste qui pose, à la place de `sel`, un renvoi à la légende du
   *  paragraphe `to` ; `spaced`, avec l'espace qu'on taperait devant. */
  function refOp(sel: Sel, to: number, form: DocxForm, spaced: boolean, page = ""): Op {
    const { a, b } = wholeSel(sel), before = Array.from(virtualText(a.idx))[a.off - 1];
    const gap = spaced && before && !/[\s([«“' ]/.test(before) ? 1 : 0, paragraph = ref(a.idx);
    const over = collapsed(sel) ? {} : { over: { to: ref(b.idx), end: b.off + (a.idx === b.idx ? gap : 0) } };
    const cite: Op = { op: "insert_ref", paragraph, at: a.off + gap, to: ref(to), form, ...(form === "page" ? { page } : {}), ...over };
    return gap ? { op: "batch", ops: [{ op: "insert", paragraph, at: a.off, with: " " }, cite] } : cite;
  }
  /** « Renvoi… » : au curseur, la liste de ce qu'on peut citer. */
  function askRef() {
    if (waits(askRef)) return;
    const sel = pageSel();
    if (!sel || !model) return;
    const was = model.paragraphs, on = () => selFrom(was, model!.paragraphs, sel);
    closeMenu();
    hideSelbar();
    if (!passBox(sel)?.height) reveal(rangeOf(sel));
    showPopAt(() => passBox(on()), '<div class="refs"></div>', 320, on);
    pop.setAttribute("aria-label", "Renvoi");
    const box = pop.firstElementChild as HTMLElement;
    let sent = false;
    Captions.choose(box, sel.a.idx, (idx, form, page) => {
      if (sent) return;
      sent = true;
      const at = { idx, off: 0 };
      submitFrom(popSel(), async () => sent = await sendOp(refOp(on(), selFrom(was, model!.paragraphs, { a: at, b: at }).a.idx, form, true, page), (m, r) => {
        hidePop(false);
        return landed(m, r.results?.at(-1) || r);
      }), () => box.querySelector("input")!.focus());
    });
    box.addEventListener("keydown", (e) => { if (e.key === "Escape" && !e.isComposing) { e.stopPropagation(); hidePop(); } });
    box.addEventListener("input", seatPop);
    seatPop();
    // Au-dessus du curseur, elle garde sa hauteur : la filtrer ne la fait pas sauter dessous.
    if (pop.offsetTop < (passBox(on())?.top ?? 0)) box.style.minHeight = `${box.offsetHeight}px`;
  }
  /** Un renvoi copié d'une légende se colle vivant, si elle est encore là :
   *  même paraId, sinon mêmes mots. */
  function pasteRef(html: string): boolean {
    const el = html.includes("data-atelier-ref") && new DOMParser().parseFromString(html, "text/html").querySelector<HTMLElement>("[data-atelier-ref]");
    if (!el) return false;
    const id = el.dataset.atelierRef, hits = AtelierDocxCaptions.list(model!).filter((c) => (id ? model!.paragraphs[c.at].para_id === id : c.words && c.words === el.title));
    if (hits.length !== 1) return false;
    putRef(track(hits[0].at));
    return true;
  }
  function putRef(to: () => number) {
    if (waits(() => putRef(to))) return;
    const sel = writeSel();
    if (sel) structural(async () => { await sendOp(refOp(sel, to(), "full", false), landed); });
  }
  // Un clic sur « Figure 2. » règle la légende. Dans un passage suivi, seul le
  // numéro s'ouvre : ailleurs, le clic décide de ce suivi.
  paper.addEventListener("click", (e) => {
    const t = e.target as Element, idx = Number(t.closest<HTMLElement>(".d-p")?.dataset.idx ?? -1), p = model?.paragraphs[idx];
    if (!p?.legend?.label || p.story || e.detail !== 1 || e.shiftKey || e.altKey || follows(e) || secondary(e) || locked() || !getSelection()?.isCollapsed) return;
    if (t.closest(".ins[data-ch],.del[data-ch]") && !t.closest('[data-field="seq"]')) return;
    const head = Array.from(p.text).slice(0, p.legend.text).join("").trimEnd(), was = model!.paragraphs;
    const held: Sel = { a: { idx, off: cp(/^[\s\uFFFC]*/.exec(head)![0]) }, b: { idx, off: cp(head) } };
    const all = Array.from(rangeOf(held)?.getClientRects() || []), on = all.find((q) => e.clientX >= q.left && e.clientX <= q.right && e.clientY >= q.top && e.clientY <= q.bottom);
    if (!on) return;
    const line = all.filter((q) => q.bottom > on.top && q.top < on.bottom), [left, top, bottom] = [Math.min(...line.map((q) => q.left)), Math.min(...line.map((q) => q.top)), Math.max(...line.map((q) => q.bottom))];
    hideBubble();
    Captions.hide();
    References.hide();
    showMenu({ x: left, y: bottom, seat: (w, h) => [clamp(left, 8, innerWidth - w - 8), bottom + 4 + h <= innerHeight - 8 ? bottom + 4 : Math.max(8, top - 4 - h)] }, Captions.items(idx), false, 216);
    menuOn = () => selFrom(was, model!.paragraphs, held);
    paintHeld();
  });

  // ------------------------------------------------- équations
  // Une équation s'écrit dans la page, à sa place (docx_equation.ts) : on
  // l'ouvre d'un clic, ou d'Entrée quand elle est choisie, et on en ajoute une
  // au curseur. Le document ne change qu'à la fin, d'un seul geste : l'équation
  // finie se montre aussitôt, comme un tableau qu'on insère.
  const EQ_KEY = MAC ? "⌃=" : "⌥=";
  const eqChip = (t: EventTarget | null): HTMLElement | null => {
    const el = t instanceof Element ? t.closest(".chip.eq") as HTMLElement | null : null;
    return el && paper.contains(el) && !el.classList.contains("del") && !el.dataset.del ? el : null;
  };
  /** Les équations d'un paragraphe, sans celles qui sont barrées. */
  const eqsIn = (idx: number) => Array.from(paraNode(idx)?.querySelectorAll<HTMLElement>(":scope > .chip.eq") || []).filter((el) => eqChip(el));
  /** L'équation du document qu'on a ouverte : sa place, dans les paragraphes d'alors, et le numéro qu'elle y a. */
  type EqAt = { was: Para[]; sel: Sel; latex: string; display: boolean; tag: string };
  let eqAt: EqAt | null = null;
  /** Rouverte une fois après un refus de la base ; au second, on la rend à coller. */
  let eqBack: DocxMath | null = null;
  /** Où est en ce moment l'équation qu'on écrit. */
  function eqSpot(): Sel | null {
    if (!eqAt) return sketch && { a: sketch.at, b: { idx: sketch.at.idx, off: sketch.at.off + 1 } };
    const now = model!.paragraphs;
    if (eqAt.was !== now) { eqAt.sel = selFrom(eqAt.was, now, eqAt.sel); eqAt.was = now; }
    return eqAt.sel;
  }
  /** Son dessin ; rien si elle a disparu, ou si l'agent l'a changée. */
  function eqNode(): HTMLElement | null {
    const at = eqSpot()?.a, el = at && eqsIn(at.idx).find((x) => Number(x.dataset.off) === at.off);
    return el && (!eqAt || el.dataset.latex === eqAt.latex) ? el : null;
  }
  /** Le numéro de l'équation ouverte, ou celui qu'elle prendrait. */
  const eqTag = () => eqAt?.tag || AtelierDocxCaptions.nextTag(model!, eqSpot()!.a.idx);
  /** Pourquoi elle ne peut pas en prendre un. */
  function noTag(): string {
    const at = eqSpot()?.a.idx ?? -1, p = model!.paragraphs[at];
    if (p?.story) return "Une équation se numérote dans le corps du texte";
    return eqAt && p && AtelierDocxCaptions.tagAt(model!, at) ? "Cette équation a déjà son numéro au bout de la ligne" : "";
  }
  const rescueEq = (eq: EquationEnd, why: string) => rescue([eq.latex || eq.math.source()], why);
  const Equation = AtelierDocxEquation.mount({
    Maths: AtelierDocxMath, mac: MAC, scroller,
    chip: eqNode,
    draw: drawOpen,
    unnumbered: noTag,
    html: (latex, display) => (katexLib ? katexLib.renderToString(latex, { displayMode: display, throwOnError: false, output: "html", strict: "ignore" }) : esc(latex)),
    resized: () => {
      const eq = Equation.now();
      if (eq && !eq.same && eq.latex && !wordDirty) changedWord();
      const at = eqSpot();
      if (at) scheduleLines(at.a.idx);
    },
    menu: (at, items, width) => showMenu(at, items, false, width),
    opened: () => openMenu,
    shut: () => closeMenu(),
    icon: (name, size) => ic(name, size),
    follow: followCaret,
    done: endEq,
    lost(eq) {
      eqAt = null;
      dropSketch();
      rescueEq(eq, "L'équation n'est plus dans le document.");
    },
  });
  /** Rang, parmi les équations non barrées du paragraphe, de celle qui commence en `off`. */
  function eqRank(p: Para, off: number): number {
    let at = 0, k = 0;
    for (const g of p.segments) {
      if (at < off && g.latex !== undefined && !removedSeg(g)) k++;
      at += segLen(g);
    }
    return k;
  }
  /** La retouche qui écrit cette équation dans `m` : à la place de `from`, sinon à celle de `sel`. */
  function eqOp(m: Model, sel: Sel, eq: { latex: string; display: boolean; numbered: boolean }, from: EqAt | null): Op {
    const { a, b } = sel, paragraph = refFor(m, a.idx), { latex, display, numbered } = eq;
    if (from) return { op: "replace_math", paragraph, index: eqRank(m.paragraphs[a.idx], a.off), latex, ...(display === from.display ? {} : { display }), ...(numbered === !!from.tag ? {} : { numbered }) };
    return { op: "insert_math", paragraph, at: a.off, latex, display, ...(numbered ? { numbered } : {}), ...(collapsed(sel) ? {} : { over: { to: refFor(m, b.idx), end: b.off } }) };
  }
  /** Le reste de la page se tait pendant qu'on écrit une équation. */
  function hush() {
    hideBubble();
    closeMenu();
    hideSelbar();
    figClear();
  }
  function openEq(el: HTMLElement, click?: { x: number; y: number }) {
    const idx = Number((el.closest(".d-p") as HTMLElement).dataset.idx), off = Number(el.dataset.off);
    editEq({
      was: model!.paragraphs, sel: { a: { idx, off }, b: { idx, off: off + Number(el.dataset.len) } },
      latex: el.dataset.latex!, display: el.classList.contains("disp"), tag: el.querySelector(".eq-no")?.textContent || "",
    }, click);
  }
  /** Ouvre une équation du document, le curseur où l'on a cliqué. */
  function editEq(at: EqAt, click?: { x: number; y: number }, math?: DocxMath) {
    if (waits(() => editEq(at, click, math)) || locked()) return;
    eqAt = at;
    if (eqNode()) { hush(); Equation.open({ latex: at.latex, display: at.display, numbered: !!at.tag, at: click, math }); }
    if (!Equation.busy) eqAt = null;
  }
  /** Ouvre une équation neuve à la place de `sel`, relevée dans les paragraphes `was`. */
  function newEq(sel: Sel, eq: { latex: string; display: boolean; text?: string; math?: DocxMath }, was = model!.paragraphs) {
    if (waits(() => newEq(sel, eq, was))) return;
    hush();
    showSketch((m, s) => withEquation(m, s, eq), false, selFrom(was, model!.paragraphs, sel));
    if (!sketch) return;
    Equation.open({ ...eq, fresh: true });
    if (!Equation.busy) dropSketch();
  }
  /** Le passage choisi, sans les blancs du bord, quand il peut devenir une
   *  équation : court, dans un seul paragraphe, fait de texte et d'équations. */
  function mathIn({ a, b }: Sel): { sel: Sel; text: string } | null {
    if (a.idx !== b.idx || b.off - a.off > 120) return null;
    const chars = Array.from(virtualText(a.idx));
    let s = a.off, e = b.off;
    while (s < e && /\s/.test(chars[s])) s++;
    while (s < e && /\s/.test(chars[e - 1])) e--;
    const mid = cutSegs(cutSegs(model!.paragraphs[a.idx].segments, s)[1], e - s)[0].filter(segLen);
    if (!mid.length || !mid.every((g) => g.latex !== undefined || (g.kind === "text" && !/[\t\v]/.test(g.text)))) return null;
    return { sel: { a: { idx: a.idx, off: s }, b: { idx: a.idx, off: e } }, text: mid.map((g) => g.latex ?? (g.sup ? `^{${g.text}}` : g.sub ? `_{${g.text}}` : g.text)).join("") };
  }
  /** « Équation » : une case à remplir au curseur, ou le passage choisi, qui en devient une. */
  function insertEquation() {
    if (waits(insertEquation)) return;
    const sel = pageSel() && writeSel();
    if (!sel) return;
    const passage = mathIn(wholeSel(sel)), at = passage?.sel || { a: sel.b, b: sel.b }, p = model!.paragraphs[at.a.idx];
    // Seule dans un paragraphe du corps, elle se centre ; dans une cellule, une note ou une liste, elle reste dans la ligne.
    newEq(at, { latex: "", display: !p.cell && !p.story && !p.num && cp(p.text) === at.b.off - at.a.off, text: passage?.text });
  }
  /** L'équation est finie : la page la montre, le clavier revient au texte, et la base l'écrit. */
  function endEq(eq: EquationEnd, way: EquationWay) {
    const from = eqAt, spot = eqSpot(), was = model!.paragraphs, on = document.activeElement as HTMLElement | null;
    const tag = spot && eq.numbered ? eqTag() : "";
    eqAt = null;
    if (!spot) { rescueEq(eq, "L'équation n'est plus dans le document."); return; }
    // Un clic dans la page a déjà posé le curseur ; un autre champ garde le clavier.
    const clicked = way === "away" && on === paper ? readSel() : null, elsewhere = way === "away" && !!on?.matches("input,textarea") && !on.closest("#eqcard,.eq-field");
    const write = !!eq.latex && !eq.bad && !eq.same, sel = from ? spot : sketch!.sel, rest = cp(real().paragraphs[sel.b.idx].text) > sel.b.off;
    if (write) showSketch((m, s) => withEquation(m, s, { ...eq, tag }), false, sel);
    else if (from) repaint(spot.a.idx);
    else dropSketch();
    if (clicked) {
      const to = selFrom(was, model!.paragraphs, clicked);
      setCaret(to.a, collapsed(to) ? undefined : to.b);
    } else if (!elsewhere) {
      const first = write ? sketch!.at : sel.a, last = write ? { idx: first.idx, off: first.off + 1 } : sel.b;
      paper.focus({ preventScroll: true });
      if (write || from) setCaret(way === "before" || way === "up" ? first : last); else setCaret(first, collapsed(sel) ? undefined : last);
      if (way === "up" || way === "down") getSelection()!.modify("move", way === "up" ? "backward" : "forward", "line");
      followCaret();
    }
    if (eq.bad) rescueEq(eq, `Word n'a pas la commande \\${eq.bad}.`);
    if (from && !eq.latex) {
      // Vidée : elle s'efface, comme n'importe quel passage.
      const gone = () => eraseSel(selFrom(was, model!.paragraphs, spot));
      if (!waits(gone)) gone();
    }
    if (!write) return;
    const trace = tracked, now = readSel(), still = /^(done|after|before)$/.test(way) && now ? spanKey(now) : "";
    structural(async () => {
      const at = sketch?.sel;
      const ok = at && await sendOp(eqOp(real(), at, eq, from), (next, r) => {
        if (sketch) sketch.done = true;
        const s = readSel();
        return s && (spanKey(s) === still ? eqCaret(next, r, eq.display && rest, way) : selFrom(model!.paragraphs, next.paragraphs, s));
      }, trace);
      if (ok) {
        eqBack = null;
        if (from && eq.numbered !== !!from.tag) untold(eq.numbered ? "Équation numérotée" : "Numéro de l'équation retiré", "les numéros");
        return;
      }
      // Lu avant que l'équation s'en aille : le curseur bouge avec elle.
      const to = sketch?.sel, left = observe() || !!backlog.length;
      dropSketch();
      // La base a refusé : l'équation se rouvre telle qu'on l'écrivait, sauf si l'on est passé à autre chose.
      if (to && eqBack !== eq.math && !left) {
        eqBack = eq.math;
        if (from) editEq({ ...from, was: model!.paragraphs, sel: to }, undefined, eq.math);
        else newEq(to, { latex: eq.latex, display: eq.display, math: eq.math });
      } else rescueEq(eq, "L'équation n'a pas pu s'écrire dans le document.");
    });
  }
  /** Où va le curseur une fois l'équation écrite : contre elle, ou au début de
   *  la ligne qui la suit quand elle a coupé un texte (`split`). */
  function eqCaret(m: Model, r: { paragraph: string; index: number }, split: boolean, way: EquationWay): Sel | null {
    const idx = idxOfRef(m, r.paragraph), p = m.paragraphs[idx];
    if (!p) return null;
    let off = 0, len = 0, k = 0;
    for (const g of p.segments) {
      if (g.latex !== undefined && !removedSeg(g) && k++ === r.index) { len = segLen(g); break; }
      off += segLen(g);
    }
    const to = way === "before" ? { idx, off } : split && off + len === cp(p.text) && together(p, m.paragraphs[idx + 1]) ? { idx: idx + 1, off: 0 } : { idx, off: off + len };
    return { a: to, b: to };
  }
  paper.addEventListener("click", (e) => {
    const el = e.shiftKey ? null : eqChip(e.target);
    if (el && !el.classList.contains("open")) { e.preventDefault(); openEq(el, { x: e.clientX, y: e.clientY }); }
  });
  /** Équation exactement sélectionnée (Maj+flèche) : Entrée l'ouvre. */
  function selectedEq(): HTMLElement | null {
    const sel = readSel();
    if (!sel || collapsed(sel) || sel.a.idx !== sel.b.idx) return null;
    return eqsIn(sel.a.idx).find((x) => Number(x.dataset.off) === sel.a.off && Number(x.dataset.off) + Number(x.dataset.len) === sel.b.off) || null;
  }

  // ------------------------------------------------- citations Zotero
  // Palette au curseur (Thierry, 2026-11-14, variante A) : chercher dans
  // Zotero, choisir une ou plusieurs références (page, préfixe, suffixe),
  // insérer une citation VIVANTE, celle du module Zotero de Word. Clic sur
  // une citation : la modifier ou la retirer ; sur la bibliographie :
  // l'actualiser ou changer de style.
  type ZItem = { key: string; title: string; creators: string; year: string; publication: string };
  type Pick = { key: string; label: string; locator?: string; prefix?: string; suffix?: string; suppress_author?: boolean };
  type CiteStyle = { id: string; title: string; format: string };
  type CiteInfo = { style: { id: string; format: string; locale?: string | null; stored: boolean }; styles: CiteStyle[]; citations: { citation: string; text: string; items: Pick[]; labels: string[] }[] };
  const citeChip = (t: EventTarget | null): HTMLElement | null => {
    const el = t instanceof Element ? t.closest(".chip.cite, .chip.bibl") as HTMLElement | null : null;
    return el && paper.contains(el) && !el.classList.contains("del") && !el.dataset.del ? el : null;
  };
  const citePop = document.createElement("div");
  citePop.className = "pop citepal";
  citePop.id = "citepal";
  citePop.setAttribute("role", "dialog");
  citePop.setAttribute("aria-label", "Citation Zotero");
  citePop.innerHTML = `<div class="cq">${ic("search", 14)}<span class="cpills" id="citePills"></span><input id="citeQ" type="text" spellcheck="false" autocomplete="off" aria-label="Chercher dans Zotero" aria-controls="citeList"></div>
    <div class="clist" id="citeList" role="listbox" aria-label="Références Zotero"></div>
    <div class="cdet" id="citeDet" hidden>
      <label for="citeLoc">Page</label><input id="citeLoc" type="text" autocomplete="off" placeholder="12 ou 3-4">
      <label for="citePre">Préfixe</label><input id="citePre" type="text" autocomplete="off" placeholder="voir">
      <label for="citeSuf">Suffixe</label><input id="citeSuf" type="text" autocomplete="off" placeholder="fig. 2">
      <label class="cchk"><input id="citeNoAuth" type="checkbox">Sans l'auteur, seulement l'année</label>
    </div>
    <div class="cfoot"><button type="button" class="btn q danger" id="citeDel" hidden>Retirer</button><span class="ck" id="citeHint" data-keys>↵ ajouter · ⌘↵ insérer</span><button type="button" class="btn q cst" id="citeStyle" aria-haspopup="menu"><span></span>${ic("down", 12)}</button><button type="button" class="btn" id="citeOk">Insérer</button></div>`;
  document.body.appendChild(citePop);
  const citeQ = citePop.querySelector("#citeQ") as HTMLInputElement;
  const citeList = citePop.querySelector("#citeList") as HTMLElement;
  const citePills = citePop.querySelector("#citePills") as HTMLElement;
  const citeDet = citePop.querySelector("#citeDet") as HTMLElement;
  const citeOk = citePop.querySelector("#citeOk") as HTMLButtonElement;
  const citeDel = citePop.querySelector("#citeDel") as HTMLButtonElement;
  const citeStyleBtn = citePop.querySelector("#citeStyle") as HTMLButtonElement;
  const detIn = { locator: $("citeLoc") as HTMLInputElement, prefix: $("citePre") as HTMLInputElement, suffix: $("citeSuf") as HTMLInputElement };
  const citeNoAuth = $("citeNoAuth") as HTMLInputElement;
  const citeHint = $("citeHint");
  let citeAt: { idx: number; off: number; citation: string | null; rect: DOMRect; ready: boolean } | null = null;
  let picks: Pick[] = [];
  let pickOn = -1;
  let found: ZItem[] = [];
  let foundHl = 0;
  let citeInfo: CiteInfo | null = null;
  let citeSeq = 0;
  let citeRequest: AbortController | undefined;
  function invalidateSearch() {
    citeSeq++;
    citeRequest?.abort();
    citeRequest = undefined;
    if (citeTimer) clearTimeout(citeTimer);
    citeTimer = 0;
    citePending = null;
    foundFor = null;
    found = [];
    citeList.replaceChildren();
  }
  let citeTimer = 0;
  /** Étiquette d'une notice : premier auteur, « et al. » au-delà de deux. */
  function zLabel(it: ZItem): string {
    const names = it.creators.split(",").map((n) => n.trim()).filter(Boolean);
    const who = names.length > 2 ? `${names[0]} et al.` : names.length === 2 ? `${names[0]} & ${names[1]}` : names[0] || it.title.split(/\s+/).slice(0, 3).join(" ");
    return `${who}, ${it.year || "s. d."}`;
  }
  const styleName = (id: string) => citeInfo?.styles.find((x) => x.id === id)?.title || id.replace(/^.*\//, "").replace(/-/g, " ").toUpperCase();
  async function loadCiteInfo(owner?: typeof citeAt): Promise<CiteInfo | null> {
    const info: CiteInfo | null = await api(`/docx/cite?path=${enc(PATH)}`).catch(() => null);
    if (owner && owner !== citeAt) return null;
    citeInfo = info?.style?.id && Array.isArray(info.citations) && Array.isArray(info.styles) ? info : null;
    const span = citeStyleBtn.firstElementChild as HTMLElement;
    span.textContent = citeInfo ? styleName(citeInfo.style.id) : "Style";
    return citeInfo;
  }
  function renderPills() {
    citePills.innerHTML = "";
    picks.forEach((pk, k) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "cpill" + (k === pickOn ? " on" : "");
      b.setAttribute("aria-pressed", String(k === pickOn));
      const loc = pk.locator ? `<span class="loc">p. ${esc(pk.locator)}</span>` : "";
      b.innerHTML = `<span>${esc(pk.suppress_author ? pk.label.replace(/^.*,\s*/, "") : pk.label)}</span>${loc}`;
      b.addEventListener("mousedown", (e) => e.preventDefault());
      b.addEventListener("click", () => selectPick(k === pickOn ? -1 : k));
      citePills.appendChild(b);
    });
    citeQ.placeholder = picks.length ? "Ajouter…" : "Chercher dans Zotero : auteur, année, titre";
    const editing = !!citeAt?.citation;
    citeOk.textContent = editing ? "Mettre à jour" : "Insérer";
    citeQ.readOnly = !citeAt?.ready;
    citeOk.disabled = !citeAt?.ready || !picks.length;
    citeDel.hidden = !editing;
    citeDel.disabled = citeStyleBtn.disabled = !citeAt?.ready;
    // En modification, « Retirer » prend la place de l'indication clavier.
    citeHint.hidden = editing;
  }
  function selectPick(k: number) {
    // Les précisions de la pilule quittée sont gardées.
    pickOn = k;
    citeDet.hidden = k < 0;
    citeList.hidden = k >= 0;
    if (k >= 0) {
      const pk = picks[k];
      detIn.locator.value = pk.locator || "";
      detIn.prefix.value = pk.prefix || "";
      detIn.suffix.value = pk.suffix || "";
      citeNoAuth.checked = !!pk.suppress_author;
      detIn.locator.focus();
    } else citeQ.focus();
    renderPills();
    placeCite();
  }
  for (const [k, el] of Object.entries(detIn)) {
    el.addEventListener("input", () => {
      if (pickOn < 0) return;
      const v = el.value.trim();
      (picks[pickOn] as any)[k] = v || undefined;
      if (k === "locator") renderPills();
    });
  }
  citeNoAuth.addEventListener("change", () => { if (pickOn >= 0) { picks[pickOn].suppress_author = citeNoAuth.checked || undefined; renderPills(); } });
  function renderFound() {
    citeList.innerHTML = "";
    if (!found.length) {
      const e = document.createElement("div");
      e.className = "cnone";
      e.textContent = citeQ.value.trim() ? "Rien dans Zotero pour cette recherche." : "Zotero ne répond pas, ou la bibliothèque est vide.";
      citeList.appendChild(e);
      return;
    }
    found.forEach((it, k) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "cmi" + (k === foundHl ? " hl" : "");
      b.setAttribute("role", "option");
      b.setAttribute("aria-selected", String(k === foundHl));
      const names = it.creators.split(",").map((n) => n.trim()).filter(Boolean);
      const who = names.length > 3 ? `${names.slice(0, 2).join(", ")}, …` : names.join(", ");
      b.innerHTML = `<span class="a">${esc(who || "Sans auteur")}</span><span class="y">${esc(it.year || "s. d.")}</span><span class="ti">${esc(it.title)}</span>${it.publication ? `<span class="j">${esc(it.publication)}</span>` : ""}`;
      b.addEventListener("mousedown", (e) => e.preventDefault());
      b.addEventListener("click", () => addPick(it));
      b.addEventListener("mousemove", () => { if (foundHl !== k) { foundHl = k; markHl(); } });
      citeList.appendChild(b);
    });
  }
  function markHl() {
    Array.from(citeList.children).forEach((c, k) => { c.classList.toggle("hl", k === foundHl); c.setAttribute("aria-selected", String(k === foundHl)); });
    (citeList.children[foundHl] as HTMLElement | undefined)?.scrollIntoView({ block: "nearest" });
  }
  /** Requête à laquelle répond la liste affichée. */
  let foundFor: string | null = null;
  /** Ajout en attente de sa recherche : ⌘↵ l'attend avant d'insérer. */
  let citePending: Promise<boolean> | null = null;
  async function search() {
    if (!citeAt?.ready) return false;
    invalidateSearch();
    const seq = citeSeq;
    citeRequest = new AbortController();
    const q = citeQ.value.trim();
    let items: ZItem[] = [];
    try {
      const exclude = picks.map(p => p.key).join(",");
      const x = await fetch(`/zotero-items?q=${enc(q)}&compact=1&exclude=${enc(exclude)}`, { signal: citeRequest.signal });
      if (seq !== citeSeq || !citeAt) return false;
      // Zotero absent ou en erreur : liste vide, la palette le dit.
      items = x.ok ? (((await x.json()).items || []) as ZItem[]) : [];
    } catch { items = []; }
    if (seq !== citeSeq || !citeAt) return false;
    foundFor = q;
    found = items.filter((it) => !picks.some((p) => p.key === it.key)).slice(0, 8);
    foundHl = 0;
    renderFound();
    placeCite();
    return true;
  }
  function addPick(it: ZItem) {
    if (!picks.some((p) => p.key === it.key)) picks.push({ key: it.key, label: zLabel(it) });
    if (citePop.inert) return; // La validation en cours reprend les références.
    citeQ.value = "";
    pickOn = -1;
    renderPills();
    void search();
    citeQ.focus();
  }
  /** Rectangle du curseur (ou de la citation visée) pour placer la palette. */
  function caretBox(): DOMRect | null {
    const s = getSelection();
    return s && s.rangeCount ? spotBox(s.getRangeAt(0)) : null;
  }
  /** Cadre du début d'une plage : celui du curseur, s'il y est. */
  function spotBox(range: Range): DOMRect | null {
    const s = getSelection();
    return (s?.focusNode === range.startContainer && s.focusOffset === range.startOffset && caretNow()) || caretRect(range.startContainer, range.startOffset);
  }
  /** Cadre d'un passage, ou de la place du curseur, ramené à la vue ; `null` s'il dort, loin d'elle. */
  function passBox(sel: Sel): DOMRect | null {
    const range = rangeOf(sel);
    if (!range || (!awake(range.startContainer.parentElement) && !awake(range.endContainer.parentElement))) return null;
    const r = collapsed(sel) ? spotBox(range) : selBox(range);
    if (!r) return null;
    const v = scroller.getBoundingClientRect(), top = clamp(r.top, v.top, v.bottom);
    return new DOMRect(r.left, top, r.width, clamp(r.bottom, v.top, v.bottom) - top);
  }
  function placeCite() {
    if (!citeAt) return;
    const r = citeAt.rect;
    const w = Math.min(420, innerWidth - 32);
    citePop.style.width = `${w}px`;
    citePop.style.left = `${Math.round(Math.max(16, Math.min(innerWidth - w - 16, r.left - 16)))}px`;
    const h = citePop.offsetHeight;
    const below = r.bottom + 8;
    citePop.style.top = `${Math.round(below + h > innerHeight - 8 && r.top - 8 - h > 8 ? r.top - 8 - h : Math.min(below, innerHeight - h - 8))}px`;
  }
  /** Ouvre la palette : au curseur (`el` absent) ou sur une citation. */
  async function openCite(el: HTMLElement | null) {
    if (!model || locked() || citePop.inert) return;
    closeMenu();
    hideBubble();
    let at: { idx: number; off: number } | null = null;
    let citation: string | null = null;
    let rect: DOMRect | null = null;
    if (el) {
      const p = el.closest(".d-p") as HTMLElement | null;
      if (!p || p.dataset.idx === undefined) return;
      citation = el.dataset.cite || null;
      at = { idx: Number(p.dataset.idx), off: Number(el.dataset.off) };
      for (const o of Array.from(paper.querySelectorAll(".chip.cite.on"))) o.classList.remove("on");
      for (const o of Array.from(paper.querySelectorAll(`.chip.cite[data-cite="${CSS.escape(citation || "")}"]`))) o.classList.add("on");
      rect = el.getBoundingClientRect();
    } else {
      const sel = readSel();
      if (!sel) { status("Place le curseur là où la citation doit aller.", true); return; }
      at = collapsed(sel) ? sel.a : sel.b;
      rect = caretBox();
    }
    if (!at || !rect) return;
    invalidateSearch();
    const target = citeAt = { idx: at.idx, off: at.off, citation, rect, ready: !citation };
    picks = [];
    pickOn = -1;
    citeQ.value = "";
    citeDet.hidden = true;
    citeList.hidden = false;
    renderPills();
    citePop.classList.add("show");
    placeCite();
    citeQ.focus();
    if (!citation) {
      void loadCiteInfo(target);
      void search();
      return;
    }
    // Une liste provisoirement vide ne vaut jamais demande de suppression.
    // Même une réouverture de la même citation est une nouvelle palette.
    citeList.textContent = "Lecture des références…";
    const info = await loadCiteInfo(target);
    if (target !== citeAt) return;
    const c = info?.citations.find((x) => x?.citation === citation);
    if (!Array.isArray(c?.items) || !c.items.length || !c.items.every((it) => typeof it?.key === "string" && it.key)) {
      citeList.textContent = "Références indisponibles. Ferme puis rouvre la citation pour réessayer.";
      return;
    }
    picks = c.items.map((it, k) => ({ ...it, label: c.labels?.[k] || it.key }));
    target.ready = true;
    renderPills();
    void search();
  }
  function closeCite(back: boolean) {
    invalidateSearch();
    const t = citeAt;
    if (!t) return;
    citeAt = null;
    citePop.inert = false;
    citePop.classList.remove("show");
    for (const o of Array.from(paper.querySelectorAll(".chip.cite.on"))) o.classList.remove("on");
    if (back) { paper.focus({ preventScroll: true }); setCaret({ idx: t.idx, off: t.off }); }
  }
  const pickOps = () => picks.map(({ label: _l, ...rest }) => rest);
  function submitCite(remove = false) {
    const t = citeAt;
    if (!t?.ready || !model || citePop.inert) return;
    const pending = remove ? null : citePending;
    if (remove ? !t.citation : !pending && !picks.length) return;
    // Entrée puis ⌘Entrée avant le retour de Zotero : la page reprend
    // aussitôt le clavier. Échap peut encore annuler cette validation.
    let items = remove ? [] : pickOps();
    if (pending) {
      citePop.inert = true;
      citeList.textContent = "Recherche en cours… Échap pour annuler.";
      backToText({ a: t, b: t });
    } else closeCite(true);
    structural(async () => {
      if (pending) {
        const added = await pending;
        if (citeAt !== t) return;
        if (!added) {
          failures++;
          citePop.inert = false;
          if (observe() || backlog.length) closeCite(false);
          else citeQ.focus();
          status("Référence introuvable. La citation reste inchangée.", true);
          return;
        }
        items = pickOps();
        closeCite(false);
      }
      const citation = t.citation;
      if (citation) {
        const ok = await sendOp({ op: "edit_citation", citation, items } as Op, (m) => remove
          ? { a: { idx: t.idx, off: t.off }, b: { idx: t.idx, off: t.off } }
          : afterCite(m, t.idx, citation));
        if (ok) status(remove ? "Citation retirée" : "Citation mise à jour");
        return;
      }
      if (await poseCite(t, items)) status("Citation Zotero insérée");
    });
  }
  /** Pose une citation neuve à cette place et met le curseur juste après. */
  function poseCite(at: Pos, items: object[]): Promise<boolean> {
    // « forêt (Williamson, 2021) » : une espace avant, comme on la tape.
    const text = model!.paragraphs[at.idx]?.text || "";
    const before = Array.from(text)[at.off - 1];
    const space = !!before && !/[\s([«“' ]/.test(before);
    const cite: Op = { op: "insert_citation", paragraph: ref(at.idx), at: at.off + (space ? 1 : 0), items } as Op;
    const op: Op = space ? { op: "batch", ops: [{ op: "insert", paragraph: ref(at.idx), at: at.off, with: " " } as Op, cite] } as Op : cite;
    return sendOp(op, (m) => {
      const p = m.paragraphs[at.idx];
      let off = 0, end = at.off;
      for (const g of p ? p.segments : []) {
        const removed = g.rev === "del" || g.rev === "moveFrom";
        const n = removed ? 0 : cp(g.text);
        if (g.cite && off >= at.off) end = off + n;
        else if (end > at.off) break;
        off += n;
      }
      return { a: { idx: at.idx, off: end }, b: { idx: at.idx, off: end } };
    });
  }
  function insertBibliography() {
    const sel = readSel();
    if (!sel || !model) return;
    const was = model.paragraphs;
    structural(async () => {
      // Le moteur compte les entrées au moment de l'insertion. Une lecture
      // préalable laisserait passer une fermeture ou une annulation.
      const at = selFrom(was, model!.paragraphs, sel).b;
      let empty = false;
      const ok = await sendOp({ op: "insert_bibliography", after: ref(at.idx) } as Op, (_m, result) => {
        empty = result?.entries === 0;
        return null;
      });
      if (ok) status(empty ? "Bibliographie vide. Ajoute une citation Zotero puis actualise-la." : "Bibliographie Zotero posée (hors suivi : Zotero la refait)", empty);
    });
  }
  // ---- citer depuis la Bibliothèque de l'app ----
  /** La citation où se trouve le curseur, ou qui finit juste avant lui. */
  function citeAround({ idx, off }: Pos): { id: string; at: Pos } | null {
    let start = 0;
    for (const g of model?.paragraphs[idx]?.segments || []) {
      const end = start + (g.rev === "del" || g.rev === "moveFrom" ? 0 : cp(g.text));
      if (g.cite && start < off && off <= end) return { id: g.cite, at: { idx, off: end } };
      start = end;
    }
    return null;
  }
  function afterCite(m: Model, idx: number, id: string): Sel | null {
    let off = 0, end = -1;
    for (const g of m.paragraphs[idx]?.segments || []) {
      off += g.rev === "del" || g.rev === "moveFrom" ? 0 : cp(g.text);
      if (g.cite === id) end = off;
    }
    return end < 0 ? null : { a: { idx, off: end }, b: { idx, off: end } };
  }
  /** L'onglet peut être derrière la Bibliothèque : une page sans taille ne se met pas en pages. */
  const whenShown = (limit = 0) => new Promise<void>((done) => {
    let frame = 0, timer = 0;
    const finish = () => { watch.disconnect(); clearTimeout(timer); cancelAnimationFrame(frame); done(); };
    const watch = new ResizeObserver(() => { if (scroller.clientHeight) { watch.disconnect(); frame = requestAnimationFrame(finish); } });
    // Si l'onglet est resté caché, le geste accepté doit quand même partir
    // avant sa fermeture. Seul le renvoi visuel attend sans limite.
    if (limit) timer = window.setTimeout(finish, limit);
    watch.observe(scroller);
  });
  function flashCite(chip: Element | null) {
    if (!chip) return;
    reveal(chip);
    chip.classList.add("on");
    setTimeout(() => chip.classList.remove("on"), 2000);
  }
  function citeHere(at: Pos, keys: string[]) {
    // L'accusé à la Bibliothèque active l'onglet. Dès ce moment, la fermeture
    // et les gestes suivants doivent attendre la citation, lecture comprise.
    const was = model!.paragraphs;
    structural(async () => {
      await whenShown(1000);
      const pos = selFrom(was, model!.paragraphs, { a: at, b: at }).a;
      const near = citeAround(pos);
      const after = near?.at || pos;
      if (scroller.clientHeight && !observe() && !backlog.some((t) => t.at)) {
        backToText({ a: after, b: after });
        stay();
      }
      const there = near ? (await loadCiteInfo())?.citations.find((c) => c.citation === near.id) : null;
      if (near && !there?.items?.length) {
        failures++;
        status("Références indisponibles. La citation reste inchangée.", true);
        return;
      }
      const known = there?.items || [];
      const items = keys.filter((key) => !known.some((it) => it.key === key.split("/").pop())).map((key) => ({ key }));
      const ok = !items.length || (near && there
        ? await sendOp({ op: "edit_citation", citation: near.id, items: [...known, ...items] } as Op, (m) => afterCite(m, pos.idx, near.id))
        : await poseCite(pos, items));
      if (!ok) return;
      if (scroller.clientHeight && !observe() && !backlog.some((t) => t.at)) {
        const now = readSel();
        const id = near?.id || (now && citeAround(now.a)?.id);
        flashCite(id ? paper.querySelector(`.chip.cite[data-cite="${CSS.escape(id)}"]`) : null);
      }
      if (items.length) status("Citation Zotero insérée");
    });
  }
  window.addEventListener("message", (e) => {
    const d = e.data as { type?: string; id?: string; items?: string[]; citation?: string } | null;
    if (e.source !== parent || parent === window || !model) return;
    if (d?.type === "atelier-cite" && Array.isArray(d.items)) {
      const sel = locked() ? null : heldSel();
      parent.postMessage({ type: "atelier-cite-done", nonce: LANE_NONCE, id: d.id, refused: sel ? undefined : "place" }, "*");
      if (sel) citeHere(sel.b, d.items);
    }
    // « Cité dans » : la première citation d'un article.
    if (d?.type === "atelier-cite-show" && d.citation) {
      parent.postMessage({ type: "atelier-cite-done", nonce: LANE_NONCE, id: d.id }, "*");
      void whenShown().then(() => flashCite(paper.querySelector(`.chip.cite[data-cite="${CSS.escape(d.citation!)}"]`)));
    }
  });
  addEventListener("blur", () => leaveSel());
  function refreshCitations() {
    structural(async () => {
      const ok = await sendOp({ op: "refresh_citations" } as Op, () => null);
      if (ok) status("Citations et bibliographie à jour");
    });
  }
  async function citeStyleMenu(trigger: HTMLElement) {
    const info = citeInfo || await loadCiteInfo();
    const list = info?.styles || [];
    const cur = info?.style.id || "";
    const items: Item[] = list.length
      ? list.map((st) => ({ label: st.title, on: st.id === cur, run: () => setCiteStyle(st) }))
      : [{ label: "Aucun style trouvé dans Zotero", disabled: true }];
    showMenu(trigger, [{ label: "Style du document", head: true }, ...items], true);
  }
  function setCiteStyle(st: CiteStyle) {
    structural(async () => {
      const ok = await sendOp({ op: "set_citation_style", style: { id: st.id, format: st.format } } as Op);
      if (ok) { status(`Style : ${st.title}. Citations et bibliographie mises à jour, hors suivi.`); void loadCiteInfo(); }
    });
  }
  // La bibliographie couvre plusieurs lignes : son menu s'ouvre au clic.
  const citeAnchor = document.createElement("span");
  citeAnchor.style.cssText = "position:fixed;width:0;height:0;pointer-events:none";
  document.body.appendChild(citeAnchor);
  function citeSpot({ x, y }: { x: number; y: number }): HTMLElement {
    citeAnchor.style.left = `${x}px`;
    citeAnchor.style.top = `${y}px`;
    return citeAnchor;
  }
  function biblMenu(x: number, y: number) {
    const el = citeSpot({ x, y });
    showMenu(el, [
      { label: "Bibliographie Zotero", head: true },
      { label: "Actualiser", run: refreshCitations },
      { label: "Changer de style…", run: () => void citeStyleMenu(el) },
    ]);
  }
  citeQ.addEventListener("input", () => {
    if (pickOn >= 0) selectPick(-1);
    invalidateSearch();
    citeTimer = window.setTimeout(search, 150);
  });
  paper.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !citePop.inert) return;
    e.preventDefault(); e.stopPropagation();
    closeCite(false);
  });
  citePop.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault(); e.stopPropagation();
      if (pickOn >= 0) selectPick(-1); else closeCite(true);
      return;
    }
    if (!citeAt?.ready) return;
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      submitCite();
      return;
    }
    if (e.target === citeQ) {
      if (e.key === "ArrowDown" && found.length) { e.preventDefault(); foundHl = (foundHl + 1) % found.length; markHl(); }
      else if (e.key === "ArrowUp" && found.length) { e.preventDefault(); foundHl = (foundHl - 1 + found.length) % found.length; markHl(); }
      else if (e.key === "Enter") {
        e.preventDefault();
        // Recherche vide et références choisies : Entrée insère.
        if (!citeQ.value.trim() && picks.length) submitCite();
        // Frappe plus rapide que la recherche : on attend la liste à jour.
        else if (foundFor !== citeQ.value.trim()) {
          const pending = search().then((current) => {
            if (!current || !found[foundHl]) return false;
            addPick(found[foundHl]);
            return true;
          });
          citePending = pending;
          void pending.finally(() => { if (citePending === pending) citePending = null; });
        }
        else if (found[foundHl]) addPick(found[foundHl]);
      } else if (e.key === "Backspace" && !citeQ.value && picks.length) {
        e.preventDefault();
        picks.pop();
        renderPills();
        void search();
      }
    } else if (e.key === "Enter" && (e.target as HTMLElement).tagName === "INPUT" && (e.target as HTMLInputElement).type === "text") {
      e.preventDefault();
      selectPick(-1);
    }
  });
  citeOk.addEventListener("click", () => submitCite());
  citeDel.addEventListener("click", () => submitCite(true));
  citeStyleBtn.addEventListener("click", (e) => void citeStyleMenu(e.currentTarget as HTMLElement));
  paper.addEventListener("click", (e) => {
    const el = citeChip(e.target);
    if (!el || locked()) return;
    e.preventDefault();
    if (el.classList.contains("bibl")) biblMenu(e.clientX, e.clientY); else void openCite(el);
  });
  document.addEventListener("mousedown", (e) => {
    const t = e.target as HTMLElement;
    if (citeAt && !citePop.inert && !t.closest("#citepal") && !t.closest(".menu") && !citeChip(t)) closeCite(false);
  });
  // ⇧⌘C : citer au curseur, comme Ajouter/Modifier une citation de Zotero.
  document.addEventListener("keydown", (e) => {
    if (!(e.metaKey || e.ctrlKey) || !e.shiftKey || e.altKey || e.code !== "KeyC" || e.isComposing) return;
    const t = e.target as HTMLElement | null;
    if (t && !paper.contains(t) && (t.tagName === "TEXTAREA" || t.tagName === "INPUT")) return;
    e.preventDefault();
    const sel = readSel();
    const p = sel ? paraNode(sel.a.idx) : null;
    const on = p ? (Array.from(p.querySelectorAll(".chip.cite")) as HTMLElement[]).find((x) => Number(x.dataset.off) <= sel!.a.off && sel!.a.off <= Number(x.dataset.off) + Number(x.dataset.len)) : null;
    void openCite(on || null);
  });
  scroller.addEventListener("scroll", () => {
    if (!citeAt) return;
    const el = citeAt.citation ? paper.querySelector(`.chip.cite[data-cite="${CSS.escape(citeAt.citation)}"]`) : null;
    if (el) citeAt.rect = el.getBoundingClientRect();
    else { const r = caretBox(); if (r) citeAt.rect = r; }
    placeCite();
  }, { passive: true });
  window.addEventListener("resize", () => { if (citeAt) placeCite(); });

  // ------------------------------------------------- plan et commentaires
  let tab: "plan" | "com" = "plan";
  let sentCount = -1;
  const pane = $("pane");
  type Head = { idx: number; text: string; lvl: number; num: string };
  let heads: Head[] = [];
  /** Relecteur principal : l'auteur qui a le plus retouché ou commenté. */
  function reviewer(): string {
    if (!model) return "";
    let best = "", score = 0;
    for (const a of model.authors) {
      if (a.name === author || AGENT.test(a.name)) continue;
      if (a.changes + a.comments > score) { score = a.changes + a.comments; best = a.name; }
    }
    return best;
  }
  function renderSide() {
    if (!model) return;
    const tops = model.comments.filter(isTop);
    const done = tops.filter((c) => c.done).length;
    const who = reviewer();
    const head = `${who ? avatar(who) : ""}<span>${who ? `Révision de ${esc(firstName(who))}` : "Révision"}</span>${ic("down", 12)}`;
    const rm = $("revSide");
    if (rm.dataset.html !== head) { rm.innerHTML = head; rm.dataset.html = head; }
    ($("revBar") as HTMLElement).style.width = `${tops.length ? (100 * done / tops.length).toFixed(1) : 0}%`;
    $("revDone").textContent = tops.length ? `${nf(done)} réglé${done > 1 ? "s" : ""} sur ${nf(tops.length)}` : "Aucun commentaire";
    $("revCh").textContent = pl(shownChanges().length, "modif", "modifs");
    say("tabComN", tops.length - done ? String(tops.length - done) : "");
    // L'onglet Commentaires de la surface Documents affiche le même compte.
    if (HOSTED && !peek && sentCount !== tops.length - done) {
      sentCount = tops.length - done;
      parent.postMessage({ type: "atelier-docs-panel-count", comments: sentCount }, "*");
    }
    heads = [];
    headTops = null;
    model.paragraphs.forEach((p, idx) => {
      // Le titre du document (niveau 0) n'est pas une section du plan.
      if (p.story || p.heading === undefined || p.heading === null || p.heading < 1) return;
      const text = oneLine(virtualText(idx));
      if (text) heads.push({ idx, text, lvl: p.heading <= 1 ? 1 : 2, num: p.num?.label || "" });
    });
    if (document.body.classList.contains("no-side")) return;
    const idxOf = where().idx;
    const cIdx = (c: Comment) => (c.paragraph ? idxOf.get(c.paragraph) ?? 1e9 : 1e9);
    let html = "";
    if (tab === "plan") {
      const open = tops.filter((c) => !c.done).map(cIdx).sort((a, b) => a - b);
      // Une passe sur les fils ouverts, dans l’ordre du document. Un fil
      // compte pour le dernier titre et, s’il diffère, pour sa section.
      const counts = heads.map(() => 0);
      let title = -1, section = -1;
      for (const idx of open) {
        if (idx >= (model.body ?? 1e9)) break;
        while (title + 1 < heads.length && heads[title + 1].idx <= idx) {
          title++;
          if (heads[title].lvl === 1) section = title;
        }
        if (title >= 0) counts[title]++;
        if (section >= 0 && section !== title) counts[section]++;
      }
      html = heads.length ? heads.map((h, k) => {
        const n = counts[k];
        return `<button class="ol${h.lvl === 2 ? " l2" : ""}" data-i="${h.idx}">${h.num ? `<small>${esc(h.num)}</small>` : ""}<span>${esc(h.text)}</span>${n ? `<i>${nf(n)}</i>` : ""}</button>`;
      }).join("") : `<div class="more">Aucun titre dans ce document.</div>`;
    } else {
      let sec: string | null = null;
      const all = lane.filter((it) => it.kind === "comment").sort(byPosition);
      // Filtre par couleur de ruban, en tête, dès qu'un fil en porte un.
      const count = new Map<string, number>();
      for (const it of all) { const col = ribbons.get(it.ids[0]); if (col) count.set(col, (count.get(col) || 0) + 1); }
      if (ribbonFilter && !count.has(ribbonFilter)) ribbonFilter = "";
      if (count.size) {
        html += `<div class="tf" role="group" aria-label="Filtrer par ruban"><button class="f${ribbonFilter ? "" : " on"}" data-tab="" aria-pressed="${!ribbonFilter}">Tous</button>`;
        for (const [col, name] of TABS) {
          const n = count.get(col);
          if (n) html += `<button class="f${ribbonFilter === col ? " on" : ""}" data-tab="${col}" aria-pressed="${ribbonFilter === col}" aria-label="Rubans ${name.toLowerCase()} : ${n}" data-tooltip="Rubans ${name.toLowerCase()}"><i class="sw" data-tab="${col}"></i>${nf(n)}</button>`;
        }
        html += `</div>`;
      }
      const items = ribbonFilter ? all.filter((it) => ribbons.get(it.ids[0]) === ribbonFilter) : all;
      // Ne pas relire tous les fils et titres à chaque fiche. Leur ordre
      // à l’écran peut différer de celui des paragraphes (en-têtes et pieds).
      const repliesOf = new Map<number, number>();
      for (const r of model.comments) if (r.parent != null) repliesOf.set(r.parent, (repliesOf.get(r.parent) || 0) + 1);
      const sections = heads.filter((h) => h.lvl === 1);
      for (const it of items) {
        const c = commentMap.get(it.ids[0])!;
        let lo = 0, hi = sections.length;
        while (lo < hi) {
          const mid = (lo + hi) >>> 1;
          if (sections[mid].idx <= it.idx) lo = mid + 1; else hi = mid;
        }
        const s = it.idx < 1e9 ? sections[lo - 1]?.text || "" : "Hors du texte";
        if (s !== sec) { sec = s; if (s) html += `<div class="sect">${esc(s)}</div>`; }
        const replies = repliesOf.get(c.id) || 0;
        html += `<button class="cl${c.done ? " done" : ""}${focusKey === it.key ? " on" : ""}" data-key="${it.key}">${c.done ? `<span class="ck">${ic("circleCheck", 14)}</span>` : avatar(c.author, true, c.initials)}<span class="x"><p>${esc(oneLine(c.text))}</p><small>${unread.has(c.id) ? `<i class="nl" aria-label="Pas encore lu"></i>` : ""}${dateFr(c.date)}${replies ? ` · ${pl(replies, "réponse", "réponses")}` : ""}${ribbons.has(c.id) ? `<i class="sgl" data-tab="${ribbons.get(c.id)}" role="img" aria-label="Ruban ${tabName(ribbons.get(c.id)!).toLowerCase()}"></i>` : ""}</small></span></button>`;
      }
      if (!items.length) html = `<div class="more">Aucun commentaire dans ce document.</div>`;
    }
    if (pane.dataset.html !== html) { pane.innerHTML = html; pane.dataset.html = html; spyCur = -2; }
    if (tab === "com" && focusKey !== sideKey) { sideKey = focusKey; keepInPane(pane.querySelector<HTMLElement>(".cl.on")); }
    spy();
  }
  function setTab(next: "plan" | "com") {
    tab = next;
    $("tabPlan").setAttribute("aria-selected", String(tab === "plan"));
    $("tabCom").setAttribute("aria-selected", String(tab === "com"));
    $("tabPlan").tabIndex = tab === "plan" ? 0 : -1;
    $("tabCom").tabIndex = tab === "com" ? 0 : -1;
    pane.setAttribute("aria-labelledby", tab === "plan" ? "tabPlan" : "tabCom");
    renderSide();
  }
  /** Onglet choisi ici : la surface Documents le retient et l'applique partout. */
  function pickTab(next: "docs" | "plan" | "com") {
    if (next !== "docs") setTab(next);
    if (HOSTED) parent.postMessage({ type: "atelier-docs-panel-tab", tab: next }, "*");
  }
  $("tabDocs").addEventListener("click", () => pickTab("docs"));
  $("tabPlan").addEventListener("click", () => pickTab("plan"));
  $("tabCom").addEventListener("click", () => pickTab("com"));
  // Flèches entre les onglets (Documents seulement dans Atelier).
  for (const id of ["tabDocs", "tabPlan", "tabCom"]) $(id).addEventListener("keydown", (e) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const order: ("docs" | "plan" | "com")[] = HOSTED ? ["docs", "plan", "com"] : ["plan", "com"];
    const next = order[(order.indexOf(tab) + (e.key === "ArrowRight" ? 1 : -1) + order.length) % order.length];
    pickTab(next);
    if (next !== "docs") $(tab === "plan" ? "tabPlan" : "tabCom").focus();
  });
  // État du panneau envoyé par la surface Documents (ouverture, onglet).
  window.addEventListener("message", (e) => {
    const d = e.data as { type?: string; open?: unknown; tab?: unknown } | null;
    if (!HOSTED || e.source !== parent || d?.type !== "atelier-docs-panel") return;
    const t = d.tab === "plan" || d.tab === "com" ? d.tab : "docs";
    hostPanel = { open: d.open === true, tab: t };
    if (t !== "docs" && t !== tab) setTab(t);
    const was = document.body.classList.contains("no-side");
    responsive();
    if (was !== document.body.classList.contains("no-side")) { renderSide(); layoutCards(); }
  });

  pane.addEventListener("click", (e) => {
    const t = e.target as HTMLElement;
    const o = t.closest(".ol") as HTMLElement | null;
    const c = t.closest(".cl") as HTMLElement | null;
    const f = t.closest(".tf .f") as HTMLElement | null;
    if (f) { ribbonFilter = f.dataset.tab || ""; renderSide(); return; }
    if (o) {
      reveal(paraNode(Number(o.dataset.i)), 32);
    } else if (c) focusCard(c.dataset.key!, true);
  });
  /** Section en cours dans le plan, page en cours dans le pied. */
  /** Garde l'entrée courante du panneau dans sa vue, sans faire défiler la page. */
  function keepInPane(el: HTMLElement | null) {
    if (!el) return;
    const r = el.getBoundingClientRect(), pr = pane.getBoundingClientRect();
    if (r.top < pr.top) pane.scrollTop += r.top - pr.top - 8;
    else if (r.bottom > pr.bottom) pane.scrollTop += r.bottom - pr.bottom + 8;
  }
  let spyCur = -2, sideKey = "";
  /** Hauteur de chaque titre dans la page, relevée une fois par mise en page (`headPass`). */
  let headTops: number[] | null = null, headPass = -1;
  function spy() {
    // Une mise en page attend : c'est elle qui mesurera, une seule fois.
    if (!model || linesFrame) return;
    const sr = scroller.getBoundingClientRect();
    if (tab === "plan" && !document.body.classList.contains("no-side")) {
      let cur = -1;
      if (model.page) {
        if (!headTops || headPass !== passes) { headPass = passes; headTops = heads.map((h) => topOf(byRank[h.idx]) ?? Infinity); }
        const y = (sr.top + 140 - paper.getBoundingClientRect().top) / kNow();
        for (let i = 0; i < heads.length && headTops[i] < y; i++) cur = heads[i].idx;
      } else for (const h of heads) {
        const el = paraNode(h.idx);
        if (el && el.getBoundingClientRect().top - sr.top < 140) cur = h.idx; else if (el) break;
      }
      if (cur !== spyCur) {
        spyCur = cur;
        for (const b of Array.from(pane.querySelectorAll<HTMLElement>(".ol"))) b.classList.toggle("cur", Number(b.dataset.i) === cur);
        keepInPane(pane.querySelector<HTMLElement>(".ol.cur"));
      }
    }
    const text = model.page ? `Page ${nf(pageNow())} sur ${nf(pageCount)}` : "", el = $("ftPage");
    if (el.textContent !== text) el.textContent = text;
  }
  /** La page au milieu de la vue. */
  function pageNow(): number {
    const sr = scroller.getBoundingClientRect();
    return nthAt((sr.top + sr.height / 2 - paper.getBoundingClientRect().top) / kNow()) + 1;
  }
  /** Pose le haut de la page `n` en haut de la vue. */
  function goPage(n: number) {
    settleStretch();
    flushLines();
    aim = null;
    still = null;
    nudge(paper.getBoundingClientRect().top + leaves.tops[clamp(n, 1, pageCount) - 1] - scroller.getBoundingClientRect().top - GAP / 2);
    wakeNear();
  }
  $("ftPage").addEventListener("click", () => {
    if (!popUnder($("ftPage"), `<label class="p-page">Aller à la page <input inputmode="numeric" autocomplete="off" value="${pageNow()}"> sur ${nf(pageCount)}</label>`, 208)) return;
    const input = pop.querySelector("input")!;
    input.focus();
    input.select();
    input.addEventListener("keydown", (e) => {
      if (e.key !== "Enter") return;
      const n = parseInt(input.value, 10);
      if (!n) return;
      hidePop(false);
      goPage(n);
      // Comme dans Word, le curseur suit : la frappe reprend sur cette page.
      const at = locked() ? null : markLine(scroller.getBoundingClientRect().top + GAP / 2 + leaf(clamp(n, 1, pageCount) - 1).pg.top * ptPx + 2);
      const to = at && at.idx !== null && lineStart(at.idx, at.at);
      if (to) { paper.focus({ preventScroll: true }); setCaret(to); }
    });
  });
  /** La place du caractère de rang `at` dans le texte affiché d'un paragraphe. */
  function lineStart(idx: number, at: number): Pos | null {
    const nodes = flowText(paraNode(idx)!);
    let k = 0;
    while (k < nodes.length - 1 && at >= nodes[k].length) at -= nodes[k++].length;
    return nodes[k] ? posOf(nodes[k], Math.min(at, nodes[k].length)) : { idx, off: 0 };
  }
  let spyFrame = 0;
  scroller.addEventListener("scroll", () => {
    scrolledAt = performance.now();
    if (bub.classList.contains("show")) placeBubble();
    if (document.body.classList.contains("no-lane")) placePop();
    if (selbarOn || stacked !== null) placeSelbar();
    if (popOn) seatPop();
    if (!spyFrame) spyFrame = requestAnimationFrame(() => { spyFrame = 0; wakeNear(); dealNear(); spy(); });
  }, { passive: true });

  // ---------------------------------------------- chat, commentaire, signature
  function toChat(text: string, figure?: { name: string; image: string; note?: string }) {
    const core = W.AtelierStudioCore;
    if (!W.__atelierPost || !core || !core.requestChatAttachment) {
      status("Le chat d'Atelier n'est pas joignable depuis cette page.", true);
      return;
    }
    core.requestChatAttachment({ postToHost: W.__atelierPost, payload: { type: "atelier-add-to-chat", text, path: PATH, name: NAME, ...figure } })
      .then(() => status("Ajouté au chat"))
      .catch((e: Error) => status(e.message, true));
  }

  const pop = document.createElement("div");
  pop.className = "pop";
  document.body.appendChild(pop);
  // Entrée valide un champ, et la page reprend le clavier pendant la touche
  // même : sans cela, elle recevrait aussi une ligne de plus.
  pop.addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target instanceof HTMLInputElement) e.preventDefault(); }, true);
  pop.setAttribute("role", "dialog");
  // Tab tourne dans la petite fenêtre, boutons compris (Safari les saute).
  pop.addEventListener("keydown", (e) => {
    if (e.key !== "Tab" || e.metaKey || e.ctrlKey || e.altKey) return;
    const l = Array.from(pop.querySelectorAll<HTMLElement>("input, button:not(:disabled,[tabindex='-1'])")), k = l.indexOf(document.activeElement as HTMLElement);
    if (!l.length) return;
    e.preventDefault();
    const next = l[(k + (e.shiftKey ? l.length - 1 : 1)) % l.length];
    next.focus();
    if (next instanceof HTMLInputElement) next.select();
  });
  // Sur le Mac, un bouton cliqué ne prend pas le clavier, et le champ le
  // perdait : la page ne le retrouvait plus en fermant.
  pop.addEventListener("mousedown", (e) => { if ((e.target as Element).closest("button, .p-chk")) e.preventDefault(); });
  /** Ce qui avait le clavier quand la petite fenêtre s'est ouverte, et le reprend ; `was` : les paragraphes d'alors. */
  let popBack: { el: HTMLElement; sel: Sel | null; was: Para[] } | null = null;
  /** La sélection qu'avait la page, là où elle est maintenant. */
  const popSel = (): Sel | null => (popBack?.sel && model ? selFrom(popBack.was, model.paragraphs, popBack.sel) : null);
  /** Le passage où elle agit : il reste teinté tant qu'elle a le clavier. */
  let popOn: (() => Sel) | null = null;
  function paintHeld() {
    if (!HL) return;
    const on = popOn || menuOn, r = on && rangeOf(on());
    if (r && !r.collapsed) highlights().set("docx-held", makeHighlight([r])); else highlights().delete("docx-held");
  }
  /** Le cadre sous lequel elle se tient ; celui d'un passage se relit quand la page défile. */
  let popSeat: () => DOMRect | null = () => null;
  function seatPop() {
    const r = pop.classList.contains("show") && popSeat();
    if (!r) return;
    const h = pop.offsetHeight, w = pop.offsetWidth, last = Math.max(8, innerHeight - h - 8), over = r.top - h - 8;
    pop.style.top = `${r.bottom + 8 <= last ? r.bottom + 8 : over >= 8 ? over : last}px`;
    pop.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, r.left))}px`;
  }
  addEventListener("resize", seatPop);
  /** Le bouton qui l'a ouverte, et celui dont le clic vient de la fermer. */
  let popFrom: HTMLElement | null = null, popShut: HTMLElement | null = null;
  function hidePop(refocus = true) {
    dropTrial();
    const back = popBack, sel = popSel(), inside = pop.contains(document.activeElement);
    popBack = null;
    popOn = null;
    paintHeld();
    pop.classList.remove("show");
    popFrom?.classList.remove("open");
    popFrom?.setAttribute("aria-expanded", "false");
    popFrom = null;
    if (!back || !inside || !refocus) return;
    back.el.focus({ preventScroll: true });
    if (sel) setCaret(sel.a, collapsed(sel) ? undefined : sel.b);
  }
  /** Petite fenêtre sous un bouton ou un passage (`on`) ; au-dessus, faute de place. */
  function showPopAt(seat: () => DOMRect | null, html: string, width = 300, on?: () => Sel) {
    const had = document.activeElement as HTMLElement | null;
    dropTrial();
    if (popFrom) hidePop(false);
    // Une seule petite fenêtre à la fois : ni bulle ni capsule dessous.
    hideBubble();
    hideSelbar();
    if (!pop.contains(had)) popBack = had && had !== document.body ? { el: had, sel: had === paper ? readSel() : null, was: model?.paragraphs || [] } : null;
    pop.innerHTML = html;
    pop.removeAttribute("aria-label");
    pop.style.width = `${width}px`;
    pop.classList.add("show");
    popSeat = seat;
    seatPop();
    popOn = on || null;
    paintHeld();
  }
  /** La petite fenêtre d'un bouton ; un second clic la referme (rend alors `false`). */
  function popUnder(from: HTMLElement, html: string, width?: number, on?: () => Sel): boolean {
    const again = popShut === from || popFrom === from;
    popShut = null;
    if (again) { hidePop(); return false; }
    showPopAt(() => from.getBoundingClientRect(), html, width, on);
    popFrom = from;
    from.classList.add("open");
    from.setAttribute("aria-expanded", "true");
    return true;
  }
  document.addEventListener("mousedown", (e) => {
    const t = e.target as Node;
    popShut = popFrom?.contains(t) ? popFrom : null;
    // Un menu ouvert d'ici se ferme d'abord, et la page défile sans la fermer.
    const aside = !!openTrigger && pop.contains(openTrigger), bar = t === scroller && e.clientX >= scroller.getBoundingClientRect().left + scroller.clientWidth;
    if (pop.classList.contains("show") && !pop.contains(t) && !aside && !bar) hidePop();
  }, true);

  const UI = W.AtelierAnnotationUI;
  function quoteOf(sel: Sel) {
    return `${PATH} (${model!.paragraphs[sel.a.idx].id}${sel.b.idx !== sel.a.idx ? `-${model!.paragraphs[sel.b.idx].id}` : ""}) : « ${selectionText(sel)} »`;
  }
  /** Le passage à commenter : la figure prise, ce qui est choisi, sinon le mot où est le curseur, comme dans Word ; `null` : rien. */
  function toComment(): { idx: number; s: number; e: number } | null {
    const held = model && figSpan(fig);
    if (held) return held;
    const sel = model && !locked() ? readSel() : null;
    if (!sel) return null;
    // Un commentaire Word ne couvre pas plus d'un paragraphe : le premier où quelque chose est choisi.
    if (!collapsed(sel)) return runRanges(sel)[0] || null;
    const { idx, off } = sel.a, [s, e] = wordBounds(virtualText(idx), off);
    return s < e ? { idx, s, e } : null;
  }
  // Commenter : un brouillon s'ouvre dans la marge (ou en fenêtre sous le
  // passage quand le panneau est étroit) ; il peut aussi partir au chat.
  function askComment() {
    if (locked()) return;
    const at = toComment();
    if (!at) { status("Choisis d'abord le passage à commenter."); return; }
    const old = cardsEl.querySelector<HTMLTextAreaElement>('[data-key="draft"] textarea');
    if (old?.value.trim()) {
      focusCard("draft", true);
      cards.get("draft")?.querySelector("textarea")?.focus();
      status("Envoyez ou annulez le commentaire en cours avant d’en commencer un autre.", true);
      return;
    }
    draft = { ...at, was: model!.paragraphs, quote: Array.from(virtualText(at.idx)).slice(at.s, at.e).join("") };
    leaveSel();
    hideSelbar();
    getSelection()?.removeAllRanges();
    focusKey = "draft";
    renderCards();
    requestAnimationFrame(() => (cardsEl.querySelector('[data-key="draft"] textarea') as HTMLTextAreaElement | null)?.focus());
  }

  // La capsule attend que le geste soit fini : pendant qu'on glisse, elle sautait
  // d'une ligne à l'autre sous le pointeur. Un repos de 200 ms sépare aussi le
  // double clic du triple. Ensuite elle suit son passage, page défilée ou non.
  const REST = 200;
  /** Appelée pour la sélection courante ; `selbarOn` : elle a sa place, à l'écran ou non. */
  let selbarOn = false, selbarTimer = 0;
  /** Posée par un clic droit, au-dessus de son menu, elle y reste : où était la page alors ; `null` : non. */
  let stacked: number | null = null;
  /** Bouton de la souris enfoncé dans la page : d'où il est parti, s'il a glissé. */
  let press: { x: number; y: number; drag: boolean; text: boolean } | null = null;
  function hideSelbar() {
    clearTimeout(selbarTimer);
    selbarTimer = 0;
    selbarOn = false;
    stacked = null;
    selbar.classList.remove("show", "bare");
    if (openTrigger && selbar.contains(openTrigger)) closeMenu();
  }
  /** Fini avec le clic droit : la capsule s'en va avec son menu. */
  function unstack() { if (stacked !== null) hideSelbar(); }
  /** Sélection de la page qui a droit à la capsule. */
  function selRange(): Range | null {
    const s = getSelection(), at = peek || pop.classList.contains("show") ? null : readSel();
    return s && s.rangeCount && at && !collapsed(at) && paper.contains(s.anchorNode) ? s.getRangeAt(0) : null;
  }
  /** Au-dessus du passage ; faute de place, dessous ; un passage plus haut que
   *  la vue la garde en haut de la page. Hors de la vue, elle s'efface. */
  function placeSelbar() {
    selbarTimer = 0;
    if (stacked !== null) {
      // Un cheveu (WebKit recadre la page) ne compte pas ; la page défilée, si.
      if (Math.abs(scroller.scrollTop - stacked) < 8) return;
      if (openMenu && !openTrigger) closeMenu(); else unstack();
      return;
    }
    const range = selRange(), r = range && (TableUi.box() || selBox(range));
    if (!r) { hideSelbar(); return; }
    // Un double clic dans une modification ouvre sa bulle, puis choisit le mot : la capsule prend la place.
    if (!selbarOn) hideBubble();
    selbarOn = true;
    const v = scroller.getBoundingClientRect(), top = v.top + 8, end = v.top + scroller.clientHeight - 8;
    selbar.classList.toggle("show", r.bottom > v.top && r.top < end);
    const h = selbar.offsetHeight, w = selbar.offsetWidth;
    if (!h) return;
    const y = Math.round(r.top - h - 8 >= top ? r.top - h - 8 : r.bottom + 8 + h <= end ? r.bottom + 8 : top);
    const x = Math.round(Math.max(8, Math.min(innerWidth - w - 8, r.left)));
    const moved = selbar.style.top !== `${y}px` || selbar.style.left !== `${x}px`;
    selbar.style.top = `${y}px`;
    selbar.style.left = `${x}px`;
    // Son menu ne la suit pas : page défilée, il se ferme.
    if (moved && openTrigger && selbar.contains(openTrigger)) closeMenu();
  }
  /** La sélection a changé : la capsule déjà là suit, sinon elle vient après un
   *  repos, ou tout de suite (`now`). Une cellule atteinte avec Tab est une étape,
   *  pas un passage ; ce que la recherche a trouvé non plus. */
  function askSelbar(now = false) {
    if (stacked !== null) return;
    const at = selRange() && readSel();
    if (!at || brush || (tabbed && tabbed === spanKey(at))) { hideSelbar(); return; }
    tabbed = "";
    if (press) { if (selbarOn || selbarTimer) hideSelbar(); return; }
    if (selbarOn || now) { placeSelbar(); return; }
    clearTimeout(selbarTimer);
    selbarTimer = window.setTimeout(placeSelbar, REST);
  }
  scroller.addEventListener("pointerdown", (e) => {
    // La barre de défilement ne rend pas toujours le relâchement.
    if (e.button || secondary(e) || cardsEl.contains(e.target as Node) || (e.target === scroller && (e.offsetX >= scroller.clientWidth || e.offsetY >= scroller.clientHeight))) return;
    press = { x: e.clientX, y: e.clientY, drag: false, text: paper.contains(e.target as Node) };
    hideSelbar();
  }, true);
  document.addEventListener("pointermove", (e) => {
    if (!press) return;
    if (!e.buttons) released();
    else if (Math.hypot(e.clientX - press.x, e.clientY - press.y) > 4) press.drag = true;
  }, { capture: true, passive: true });
  const released = () => {
    if (!press) return;
    const { drag, text } = press;
    press = null;
    if (brush && text) { stroke = true; void freshTask().then(endStroke); }
    askSelbar(drag);
  };
  for (const end of ["pointerup", "pointercancel", "dragend"] as const) document.addEventListener(end, released, true);
  /** Pose une question à Claude sur le passage choisi, dans la petite boîte du chat. */
  function askClaude() {
    const sel = readSel();
    if (!sel || collapsed(sel) || !model) return;
    hideSelbar();
    W.__atelierPost?.({ type: "atelier-quick-ask", text: selectionText(wholeWords(sel)), path: PATH, page: model.paragraphs[sel.a.idx].id });
  }
  tool("cpNote", openNote);
  // « ⋯ », comme dans les autres documents : le passage part au chat sans note.
  tool("cpMore", (at) => showMenu(at, [
    { label: "Question rapide", icon: ic("ask", 14), run: askClaude },
    { label: JOIN, icon: ic("bubble", 14), run: () => { const t = passageAt(); if (t) { letGo(); joinChat(t, ""); } } },
  ]));
  // ---------------------------------------------------------- clic droit
  // Ce qu'on peut faire de ce qui est sous la main : l'objet d'abord
  // (équation, citation, figure), puis le presse-papiers, le commentaire, la
  // modification, le lien, le tableau. La capsule vient avec le menu, comme la
  // mini-barre de Word : on s'en sert sans le fermer d'abord. ⇧ laisse venir
  // le menu du système ; les champs et la marge le gardent.
  /** Clic droit, ou Ctrl+clic sur le Mac. */
  function secondary(e: MouseEvent) { return e.button === 2 || (MAC && e.button === 0 && e.ctrlKey); }
  /** Le passage choisi au moment d'appuyer : sur le Mac, WebKit choisit le mot sous la main avant de dire « contextmenu ». */
  let aimed: { sel: Sel | null } | null = null;
  document.addEventListener("mousedown", (e) => {
    aimed = secondary(e) ? { sel: readSel() } : null;
    stackTurn++;
    // Le navigateur ne déplace pas le curseur : `pickAt` le fait.
    if (aimed && !e.shiftKey && scroller.contains(e.target as Node) && !cardsEl.contains(e.target as Node)) e.preventDefault();
  }, true);
  document.addEventListener("contextmenu", (e) => {
    const t = e.target as Element, by = aimed, s = getSelection();
    aimed = null;
    // Hors de la page, un texte choisi (d'une bulle, d'une fiche) garde le menu du système, pour le copier.
    if ((by && e.shiftKey) || t.closest("input, textarea, #cards") || (s && !s.isCollapsed && !paper.contains(s.anchorNode))) return;
    e.preventDefault();
    if (by) rightClick(t, { x: e.clientX, y: e.clientY, was: by.sel }); else menuKey();
  });
  // La touche Menu et ⇧F10. Chromium demanderait le menu lui-même, mais en faisant défiler la page.
  document.addEventListener("keydown", (e) => {
    if ((e.key !== "ContextMenu" && !(e.shiftKey && e.key === "F10")) || (document.activeElement !== paper && !fig)) return;
    e.preventDefault();
    if (!openMenu) menuKey();
  });
  /** Le menu, sans la souris : sous le curseur ou le passage, ou celui de la figure prise. */
  function menuKey() {
    if (!model) return;
    const more = figCap.querySelector<HTMLElement>('[data-act="more"]');
    if (fig && more) { figMenu(more, figMore(fig)); return; }
    const sel = document.activeElement === paper ? readSel() : null, range = sel && rangeOf(sel);
    if (!sel || !range) return;
    if (!passBox(sel)?.height) reveal(range);
    // Un objet choisi au clavier est l'enfant où commence le passage.
    const { startContainer: n, startOffset: k } = range, at = collapsed(sel) ? null : n.childNodes[k];
    openStack(at instanceof Element ? at : n instanceof Element ? n : n.parentElement!, sel, passBox(sel));
  }
  function rightClick(t: Element, { x, y, was }: { x: number; y: number; was: Sel | null }) {
    hideBubble();
    const f = !model || locked() ? null : figLayer.contains(t) ? fig : figAt(t);
    if (f) {
      if (fig?.key !== f.key || fig.index !== f.index) figSelect(f.idx, f.index);
      figMenu({ x, y }, figMore(f));
      return;
    }
    const sel = model && paper.contains(t) ? pickAt(t, x, y, was) : null;
    if (!sel) return;
    // La ligne cliquée reste lisible : la pile se pose dessous.
    const hit = t.closest(".chip") || document.caretRangeFromPoint(x, y), r = hit instanceof Element ? hit.getBoundingClientRect() : hit && spotBox(hit);
    openStack(t, sel, r && y > r.top - 4 && y < r.bottom + 4 && r.height < 80 ? new DOMRect(x, r.top, 0, r.height) : new DOMRect(x, y - 8, 0, 16));
  }
  /** Ce que le clic droit ajoute au menu d'une figure : la modification qui l'a posée. */
  function figMore(f: FigSel): Item[] {
    const more = decisions(figChip(f), null);
    return more.length ? [...more, { label: "", sep: true }] : [];
  }
  /** Le menu demandé en dernier : un clic ou une touche d'ici là, et il n'est plus attendu. */
  let stackTurn = 0;
  function openStack(t: Element, sel: Sel, line: DOMRect | null) {
    if (!line) return;
    syncToolbar();
    const turn = ++stackTurn, table = locked() ? -1 : AtelierDocxToc.holding(model!, sel.a.idx, sel.b.idx);
    // Une table des matières se règle d'un bloc ; dans son titre, un passage reste du texte.
    if (table >= 0 && (collapsed(sel) || AtelierDocxToc.lineOf(model!.paragraphs[sel.a.idx]) || AtelierDocxToc.lineOf(model!.paragraphs[sel.b.idx]))) {
      showStack(line, Toc.items(table, !AtelierDocxToc.lineOf(model!.paragraphs[sel.a.idx])), false, 232);
      Toc.hold(table);
      return;
    }
    const show = (bad: Misspelt | null) => {
      if (turn !== stackTurn) return;
      const items = pageItems(t, sel, bad);
      if (items.length) showStack(line, items, !peek && (!locked() || !collapsed(sel)));
    };
    const asked = misspelt(sel);
    if (asked) void asked.then(show); else show(null);
  }
  // L'orthographe. Sur le Mac, le menu du système, que celui-ci remplace,
  // proposait des corrections : l'app les lui demande pour nous. Sous Linux,
  // la vue web ne corrige pas, il n'y a rien à reprendre.
  type SpellFound = { start: number; end: number; guesses: string[] } | null;
  /** Un mot mal écrit : où il commence dans ce que `wordBounds` tient pour un mot (« l'ortographe »), et quoi mettre à la place. */
  type Misspelt = { lead: number; word: string; guesses: string[] };
  let spellId = 0, spellDone: ((found: SpellFound) => void) | null = null;
  window.addEventListener("message", (e) => {
    const d = e.data as { type?: string; id?: number; found?: SpellFound } | null;
    if (e.source === parent && d?.type === "atelier-spelling-done" && d.id === spellId) spellDone?.(d.found ?? null);
  });
  /** Le mot sous la main est-il mal écrit ? Le menu attend la réponse, un quart
   *  de seconde au plus ; `null` s'il n'y a pas à demander. */
  function misspelt(sel: Sel): Promise<Misspelt | null> | null {
    const { idx, off } = sel.a;
    if (!MAC || parent === window || !LANE_NONCE || locked() || sel.b.idx !== idx) return null;
    const text = virtualText(idx), [s, e] = wordBounds(text, off);
    if (s === e || (!collapsed(sel) && (s !== off || e !== sel.b.off))) return null;
    // Ce qui entoure le mot dit au système dans quelle langue on écrit.
    const part = (a: number, b: number) => Array.from(text).slice(Math.max(0, a), b).join("");
    const before = part(s - 500, s), word = part(s, e), id = ++spellId;
    return new Promise((done) => {
      const late = setTimeout(() => spellDone?.(null), 250);
      spellDone = (f) => {
        clearTimeout(late);
        spellDone = null;
        const [a, b] = f ? [f.start - before.length, f.end - before.length] : [0, 0];
        done(f && a >= 0 && b > a ? { lead: cp(word.slice(0, a)), word: word.slice(a, b), guesses: f.guesses } : null);
      };
      parent.postMessage({ type: "atelier-spelling", nonce: LANE_NONCE, id, text: before + word + part(e, e + 200), start: before.length, end: before.length + word.length }, "*");
    });
  }
  function spellItems(bad: Misspelt): Item[] {
    return [
      ...(bad.guesses.length ? bad.guesses.map((w) => ({ label: w, run: () => correct(bad, w) })) : [{ label: "Aucune suggestion", disabled: true }]),
      { label: "Ajouter au dictionnaire", icon: ic("bookPlus", 14), run: () => parent.postMessage({ type: "atelier-spelling-learn", nonce: LANE_NONCE, word: bad.word }, "*") },
    ];
  }
  /** Met `guess` à la place du mot, s'il est encore sous la main. */
  function correct(bad: Misspelt, guess: string) {
    if (waits(() => correct(bad, guess))) return;
    const at = readSel()?.a;
    if (!at) return;
    const text = virtualText(at.idx), s = wordBounds(text, at.off)[0] + bad.lead, e = s + cp(bad.word);
    if (Array.from(text).slice(s, e).join("") !== bad.word) return;
    textEdit(at.idx, s, e, guess, true);
    setCaret({ idx: at.idx, off: s + cp(guess) });
  }
  /** La figure sous la main. */
  function figAt(t: Element): FigSel | null {
    const chip = figChipAt(t), p = chip && paraEl(chip), idx = Number(p?.dataset.idx ?? NaN);
    return p && model!.paragraphs[idx] ? { idx, index: figChips(p).indexOf(chip!), key: figKey(idx) } : null;
  }
  /** Ce sur quoi porte le menu : le passage choisi si la main est dedans, un
   *  objet entier (équation, citation, note), sinon le curseur vient là, comme
   *  dans Word. Où rien ne s'écrit, le mot. */
  function pickAt(t: Element, x: number, y: number, was: Sel | null): Sel | null {
    const line = inBlank(t) ? lineFor(x, y) : null, spot = line && AtelierDocxCaret.spot(line, x);
    const range = document.caretRangeFromPoint(x, y), chip = t.closest<HTMLElement>('.chip[data-off]:not([data-del],[data-field="toc"])'), p = chip && paraEl(chip);
    const at = p ? { idx: Number(p.dataset.idx), off: Number(chip!.dataset.off) } : spot ? posOf(spot.node, spot.at) : range && paper.contains(range.startContainer) ? posOf(range.startContainer, range.startOffset) : null;
    if (!at) return was;
    let to: Sel = { a: at, b: at };
    if (was && within(was, at, x, y)) to = was;
    else if (p) to = { a: at, b: { idx: at.idx, off: at.off + Number(chip!.dataset.len) } };
    else if (locked()) { const [s, e] = wordBounds(virtualText(at.idx), at.off); to = { a: { idx: at.idx, off: s }, b: { idx: at.idx, off: e } }; }
    if (!locked() && document.activeElement !== paper) paper.focus({ preventScroll: true });
    setCaret(to.a, collapsed(to) ? undefined : to.b);
    return to;
  }
  /** La main est-elle dans le passage `sel` ? À ses deux bouts, c'est la lettre cliquée qui le dit. */
  function within(sel: Sel, at: Pos, x: number, y: number): boolean {
    const from = at.idx - sel.a.idx || at.off - sel.a.off, to = sel.b.idx - at.idx || sel.b.off - at.off;
    if (collapsed(sel) || from < 0 || to < 0) return false;
    if (from && to) return true;
    const part = rangeOf({ a: at.idx === sel.a.idx ? sel.a : { idx: at.idx, off: 0 }, b: at.idx === sel.b.idx ? sel.b : { idx: at.idx, off: cp(virtualText(at.idx)) } });
    return !!part && Array.from(part.getClientRects()).some((r) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom);
  }
  /** Les modifications que touche un passage ; d'un geste (figure déplacée, rangées), celle qui le mène. */
  function changesIn({ a, b }: Sel): number[] {
    const out = new Set<number>(), range = rangeOf({ a, b });
    const add = (id?: number) => { if (id !== undefined && changeMap.has(id)) out.add(headOf(id)); };
    for (let k = a.idx; k <= b.idx; k++) {
      const from = k === a.idx ? a.off : 0, to = k === b.idx ? b.off : Infinity;
      let o = 0;
      for (const g of virtualSegments(k)) {
        const n = segLen(g);
        // Un texte barré n'a pas de longueur : au bord du passage, la page dit s'il est dedans.
        if (g.change !== undefined && (n ? o < to && o + n > from : o > from && o < to || ((o === from || o === to) && range && passagesOf(g.change).some((el) => range.intersectsNode(el))))) add(g.change);
        o += n;
      }
      if (k < b.idx) add(model!.paragraphs[k].mark_change);
    }
    return [...out];
  }
  /** Accepter ou refuser ce qui est sous la main, ou tout ce que touche le passage choisi. */
  function decisions(t: Element | null, sel: Sel | null): Item[] {
    if (view !== "revue") return [];
    const some = sel && !collapsed(sel) ? changesIn(sel) : [], id = some.length > 1 ? -1 : some[0] ?? chAt(t);
    // La barre et ses raccourcis visent la même.
    if (navMode === "ch" && id !== curCh) { setCurCh(id); updateNav(); }
    const ids = some.length > 1 ? some : id < 0 ? [] : [id];
    // Entre deux versions, elle se montre ; il n'y a rien à décider.
    if (!ids.length || peek) return [];
    const n = ids.length, c = changeMap.get(id), w = c?.group !== undefined ? gestureOf(c) : null, all = `les ${nf(n)} modifications`;
    return [
      { label: n > 1 ? `Accepter ${all}` : w?.yes || "Accepter la modification", icon: ic("check", 14), key: n > 1 ? "" : "⌥⌘↩", run: () => decide(ids, "accept", n > 1 ? `${nf(n)} modifications acceptées` : w?.accepted || "Modification acceptée") },
      { label: n > 1 ? `Refuser ${all}` : w?.no || "Refuser la modification", icon: ic("x", 14), key: n > 1 ? "" : "⌥⌘⌫", run: () => decide(ids, "reject", n > 1 ? `${nf(n)} modifications refusées` : w?.refused || "Modification refusée") },
    ];
  }
  /** L'objet choisi, tel qu'il est dans la page au moment d'agir. */
  function chipNow(kind: string, go: (el: HTMLElement) => void) {
    if (waits(() => chipNow(kind, go))) return;
    const at = readSel()?.a, el = at && paraNode(at.idx)?.querySelector<HTMLElement>(`:scope > .chip.${kind}[data-off="${at.off}"]:not([data-del])`);
    if (el) go(el);
  }
  /** Les rangées du clic droit, par groupes. */
  function pageItems(t: Element, sel: Sel, bad: Misspelt | null): Item[] {
    const off = locked(), bare = collapsed(sel), { idx } = sel.a, p = model!.paragraphs[idx], figure = off && !peek ? figAt(t) : null;
    const link = linkAt(virtualSegments(idx), sel.a.off, sel.b.idx === idx ? sel.b.off : sel.a.off, true);
    const cite = citeChip(t);
    if (off && bare && !link) return [];
    // Dans l'Original et une version d'avant, rien ne s'écrit : les rangées qui écrivent n'y sont pas.
    const groups: Item[][] = [
      bad ? spellItems(bad) : [],
      off ? [] : eqChip(t) ? [{ label: "Modifier l'équation…", icon: ic("pen", 14), run: () => chipNow("eq", openEq) }]
        : cite?.classList.contains("bibl") ? [
          { label: "Actualiser la bibliographie", icon: ic("again", 14), run: refreshCitations },
          { label: "Changer de style…", run: () => void citeStyleMenu(citeSpot(cite.getBoundingClientRect())) },
        ] : cite ? [{ label: "Modifier la citation…", icon: ic("quote", 14), run: () => chipNow("cite", (el) => void openCite(el)) }] : [],
      [
        ...(off ? [] : [{ label: "Couper", icon: ic("cut", 14), key: "⌘X", disabled: bare, run: () => document.execCommand("cut") }]),
        { label: "Copier", icon: ic("copy", 14), key: "⌘C", disabled: bare, run: () => document.execCommand("copy") },
        ...(off ? [] : [
          { label: "Coller", icon: ic("paste", 14), key: "⌘V", run: () => pasteHere(false) },
          { label: "Coller le texte seul", key: "⇧⌘V", run: () => pasteHere(true) },
        ]),
      ],
      [
        // Dans l'Original, la note ne peut aller qu'au chat.
        ...(peek || (off && bare) ? [] : [{ label: "Annoter…", icon: ic("note", 14), disabled: bare && !toComment(), run: noteHere }]),
        ...(figure ? [{ label: JOIN, icon: ic("bubble", 14), run: () => figJoin(figure) }] : []),
      ],
      decisions(t, sel),
      [
        ...(link && WEB.test(link.url) ? [{ label: "Ouvrir le lien", icon: ic("ext", 14), run: () => openLink(link.url) }] : []),
        ...(off ? [] : [{ label: link ? "Modifier le lien…" : "Lien…", icon: ic("link", 14), key: "⌘K", run: askLink }]),
        ...(off || !link ? [] : [{ label: "Retirer le lien", icon: ic("unlink", 14), run: unlink }]),
        ...(off ? [] : [{ label: "Paragraphe…", icon: ic("pilcrow", 14), run: () => askPara() }]),
        ...(off || !p.cell ? [] : [{ label: "Tableau", icon: ic("table", 14), sub: tableItems }]),
      ],
    ];
    return groups.filter((g) => g.length).flatMap((g, k): Item[] => (k ? [{ label: "", sep: true }, ...g] : g));
  }
  /** Le menu du clic droit et, avec `bar`, la capsule au-dessus : sous la ligne `line` ; faute de place, au-dessus d'elle. */
  function showStack(line: DOMRect, items: Item[], bar: boolean, width = 260) {
    let over: boolean | null = null;
    const bare = !selRange(), x = line.left;
    showMenu({ x, y: line.bottom, seat: (w, h) => {
      if (bar && stacked === null) {
        stacked = scroller.scrollTop;
        selbar.classList.toggle("bare", bare);
        selbar.classList.add("show");
      }
      const cap = bar ? selbar.offsetHeight + 8 : 0, all = cap + h;
      over ??= line.bottom + 8 + all > innerHeight - 8 && line.top - 8 - all >= 8;
      const top = Math.round(clamp(over ? line.top - 8 - all : line.bottom + 8, 8, Math.max(8, innerHeight - 8 - all)));
      const left = Math.round(clamp(x, 8, Math.max(8, innerWidth - 8 - Math.max(w, bar ? selbar.offsetWidth : 0))));
      selbar.style.top = `${top}px`;
      selbar.style.left = `${left}px`;
      return [left, top + cap];
    } }, items, false, width);
  }
  // Toute touche hors du menu en a fini avec la pile du clic droit.
  document.addEventListener("keydown", (e) => {
    if (openMenu || ["Shift", "Alt", "Meta", "Control", "CapsLock"].includes(e.key)) return;
    unstack();
    stackTurn++;
  }, true);
  // Capsule du texte des bulles : celle, commune, d'Atelier (PDF, LaTeX,
  // Markdown). Les gestes vers Claude, pas la mise en forme.
  const bubbar = document.createElement("div");
  bubbar.id = "bubbar";
  document.body.appendChild(bubbar);
  UI?.createSelectionActions(bubbar, {
    onAdd: () => { const at = bubbleSelAt(); if (at) { letGo(); joinChat({ segs: [], bub: at.bub }, ""); } },
    onAnnotate: openBubbleNote,
    onAsk: W.__atelierPost ? () => {
      const bub = bubbleSelAt()?.bub;
      const c = bub ? commentMap.get(bub.cid) : undefined;
      if (!bub || !c) return;
      bubbar.classList.remove("show");
      W.__atelierPost!({ type: "atelier-quick-ask", text: bub.quote, path: PATH, page: bubPara(c) || undefined });
    } : undefined,
  });
  // ------------------------------------------------- note sur un passage
  // « Annoter » ouvre la boîte commune d'Atelier sous la sélection : une
  // ligne, deux sorties (Thierry 2026-12-23). ✓ (⌘↵) pose un commentaire Word
  // signé de l'auteur, dans la marge avec ceux des relecteurs ; la bulle (↵)
  // joint le passage et la note à la boîte du chat, sans rien envoyer. Échap
  // et un clic à côté gardent ce qui est écrit. Le passage joint porte un
  // pointillé et son numéro tant qu'il attend dans la boîte du chat.
  /** Passage gardé : son paragraphe (rang dans `was`), ses bornes, ses mots. */
  type Span = { idx: number; was: Para[]; s: number; e: number; quote: string; lost?: boolean };
  const nbox = document.createElement("div");
  nbox.className = "pop nbox";
  nbox.setAttribute("role", "dialog");
  nbox.setAttribute("aria-label", "Note sur le passage");
  document.body.appendChild(nbox);
  const chatNums = document.createElement("div");
  chatNums.id = "chatnums";
  chatNums.setAttribute("aria-hidden", "true");
  scroller.appendChild(chatNums);
  /** Passage choisi dans le texte d'une bulle (tête ou réponse) : bornes en
   *  unités de chaîne dans le texte du message. */
  type Bub = { cid: number; s: number; e: number; quote: string; lost?: boolean; draft?: boolean };
  type Target = { sel?: Sel; segs: Span[]; bub?: Bub };
  let noting: Target | null = null;
  /** Notes écrites que le document ne peut pas recevoir tout de suite (vue
   *  d'origine, réponse pas encore envoyée, écriture refusée) : elles
   *  reviennent quand on annote de nouveau leur passage. `stray` : le passage
   *  a changé, son paragraphe suffit. */
  type Held = { where: string; quote: string; text: string; stray: boolean };
  let heldNotes: Held[] = [];
  let toChatList: { text: string; segs: Span[]; bub?: Bub }[] = [];
  const segsOf = (sel: Sel): Span[] => runRanges(sel).map((x) => ({ ...x, was: model!.paragraphs, quote: Array.from(virtualText(x.idx)).slice(x.s, x.e).join("") }));
  /** Après une relecture du fichier, le passage retrouve sa place (le texte a
   *  pu bouger dans le paragraphe, ou le paragraphe changer de rang) ; perdu,
   *  il la retrouvera si ses mots reviennent. */
  function rebaseSeg(d: Span) {
    if (!model) return;
    const idx = homeOf(d.was, model.paragraphs, d.idx);
    const text = virtualText(idx);
    let best = -1;
    for (let i = text.indexOf(d.quote); d.quote && i >= 0; i = text.indexOf(d.quote, i + 1)) {
      const at = cp(text.slice(0, i));
      if (best < 0 || Math.abs(at - d.s) < Math.abs(best - d.s)) best = at;
    }
    if (best < 0) { d.lost = true; return; }
    d.idx = idx; d.was = model.paragraphs; d.s = best; d.e = best + cp(d.quote); d.lost = false;
  }
  /** Les mêmes à teinter, sans les figures : une teinte en fausserait les couleurs. */
  const tints = (segs: Span[]) => segRanges(segs.filter((g) => !figOf([g])));
  const segRanges = (segs: Span[]) => segs.filter((g) => !g.lost).map((g) => rangeAt(g.idx, g.s, g.e)).filter(Boolean) as Range[];
  // ------------------------------------------- texte des bulles (variante A)
  // Le texte d'une bulle ouverte se sélectionne comme la page : même capsule
  // (sans surligneur, propre au document), même boîte de note. La bulle joint
  // le passage et la note au chat ; ✓ répond dans le fil en citant le passage
  // (2026-11-14).
  const txOf = (cid: number) => cardsEl.querySelector<HTMLElement>(`p.tx[data-cid="${cid}"]`);
  function txOffset(tx: HTMLElement, node: Node, off: number): number {
    const r = document.createRange();
    r.selectNodeContents(tx);
    try { r.setEnd(node, off); } catch { return 0; }
    return r.toString().length;
  }
  /** Sélection posée dans un seul message d'une bulle ouverte, ou rien. */
  function readBubbleSel(): Bub | null {
    const sl = getSelection();
    if (!sl || !sl.rangeCount || sl.isCollapsed) return null;
    const r = sl.getRangeAt(0);
    const box = r.commonAncestorContainer;
    const tx = (box.nodeType === Node.ELEMENT_NODE ? box as Element : box.parentElement)?.closest<HTMLElement>("p.tx[data-cid]");
    if (!tx || !tx.closest(".it.on") || !cardsEl.contains(tx)) return null;
    const full = tx.textContent || "";
    let a = txOffset(tx, r.startContainer, r.startOffset), b = txOffset(tx, r.endContainer, r.endOffset);
    while (a < b && /\s/.test(full[a])) a++;
    while (b > a && /\s/.test(full[b - 1])) b--;
    return b > a ? { cid: Number(tx.dataset.cid), s: a, e: b, quote: full.slice(a, b) } : null;
  }
  /** Le champ du brouillon de l'agent, dans la fiche du commentaire `id`. */
  const agentField = (id: number) => cardsEl.querySelector<HTMLTextAreaElement>(`[data-key="c${id}"] .c-field.ad textarea`);
  /** Brouillon de l'agent (« à relire ») : le champ est une zone de texte, sa
   *  sélection ne passe pas par getSelection(). Même capsule (2026-11-15). */
  function draftField(): HTMLTextAreaElement | null {
    const ta = document.activeElement as HTMLTextAreaElement | null;
    if (!ta || ta.tagName !== "TEXTAREA" || !cardsEl.contains(ta) || !ta.closest(".it.on .c-field.ad")) return null;
    return ta;
  }
  function readDraftSel(): Bub | null {
    const ta = draftField();
    const key = ta?.closest<HTMLElement>(".it")?.dataset.key || "";
    if (!ta || !/^c\d+$/.test(key)) return null;
    let a = ta.selectionStart, b = ta.selectionEnd;
    const full = ta.value;
    while (a < b && /\s/.test(full[a])) a++;
    while (b > a && /\s/.test(full[b - 1])) b--;
    return b > a ? { cid: Number(key.slice(1)), s: a, e: b, quote: full.slice(a, b), draft: true } : null;
  }
  /** Rectangle du début de la sélection dans la zone de texte : un double
   *  invisible aux mêmes métriques, mesuré puis retiré. */
  function mirrorRects(ta: HTMLTextAreaElement, a: number, b: number): DOMRect[] {
    const cs = getComputedStyle(ta);
    const box = ta.getBoundingClientRect();
    const m = document.createElement("div");
    for (const k of ["font", "letterSpacing", "lineHeight", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth", "boxSizing", "wordSpacing", "fontKerning", "textIndent", "tabSize"] as const) m.style[k] = cs[k];
    Object.assign(m.style, { position: "fixed", visibility: "hidden", top: `${box.top - ta.scrollTop}px`, left: `${box.left}px`, width: `${box.width}px`, whiteSpace: "pre-wrap", overflowWrap: "anywhere", borderStyle: "solid", borderColor: "transparent" });
    m.textContent = ta.value.slice(0, a);
    const mark = document.createElement("span");
    mark.textContent = ta.value.slice(a, b) || "\u200b";
    m.appendChild(mark);
    document.body.appendChild(m);
    const rs = Array.from(mark.getClientRects()).filter((r) => r.width > 0);
    m.remove();
    // Bornées au champ : ce qui défile hors de vue ne se dessine pas.
    return rs.map((r) => {
      const top = Math.max(box.top, r.top), bottom = Math.min(box.bottom, r.bottom);
      return new DOMRect(r.left, top, r.width, bottom - top);
    }).filter((r) => r.height > 0);
  }
  function draftSelRect(ta: HTMLTextAreaElement): DOMRect {
    const r = mirrorRects(ta, ta.selectionStart, ta.selectionEnd)[0];
    return r || ta.getBoundingClientRect();
  }
  /** Le passage noté reste visible dans le brouillon quand le focus passe à
   *  la ligne de note (une zone de texte n'affiche plus sa sélection). */
  const draftMarks = document.createElement("div");
  draftMarks.id = "draftmarks";
  draftMarks.setAttribute("aria-hidden", "true");
  document.body.appendChild(draftMarks);
  function paintDraftMarks() {
    const d = noting?.bub?.draft ? noting.bub : null, ta = d && agentField(d.cid);
    if (!d || !ta || ta.value.slice(d.s, d.e) !== d.quote) { draftMarks.replaceChildren(); return; }
    draftMarks.replaceChildren(...mirrorRects(ta, d.s, d.e).map((r) => {
      const el = document.createElement("i");
      Object.assign(el.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
      return el;
    }));
  }
  /** Sélection de bulle (message ou brouillon) et son rectangle d'ancrage. */
  function bubbleSelAt(): { bub: Bub; rect: DOMRect } | null {
    if (peek) return null;
    const bub = readBubbleSel();
    const sl = getSelection();
    if (bub && sl && sl.rangeCount) return { bub, rect: sl.getRangeAt(0).getBoundingClientRect() };
    const d = readDraftSel();
    const ta = draftField();
    return d && ta ? { bub: d, rect: draftSelRect(ta) } : null;
  }
  /** Le message a pu être modifié : le passage retrouve sa place, au plus près. */
  function rebaseBub(d: Bub) {
    const text = txOf(d.cid)?.textContent;
    if (text == null) { d.lost = true; return; }
    if (text.slice(d.s, d.e) === d.quote) { d.lost = false; return; }
    let best = -1;
    for (let i = text.indexOf(d.quote); d.quote && i >= 0; i = text.indexOf(d.quote, i + 1)) if (best < 0 || Math.abs(i - d.s) < Math.abs(best - d.s)) best = i;
    if (best < 0) { d.lost = true; return; }
    d.s = best; d.e = best + d.quote.length; d.lost = false;
  }
  function bubRange(d: Bub): Range | null {
    const tx = d.lost ? null : txOf(d.cid);
    if (!tx) return null;
    const walk = document.createTreeWalker(tx, NodeFilter.SHOW_TEXT);
    const r = document.createRange();
    let at = 0, started = false;
    for (let t = walk.nextNode() as Text | null; t; t = walk.nextNode() as Text | null) {
      const end = at + t.data.length;
      if (!started && d.s <= end) { r.setStart(t, d.s - at); started = true; }
      if (started && d.e <= end) { r.setEnd(t, d.e - at); return r; }
      at = end;
    }
    return null;
  }
  const bubRanges = (d?: Bub) => { if (!d || d.draft) return []; rebaseBub(d); const r = bubRange(d); return r ? [r] : []; };
  /** Repère d'une bulle : le paragraphe de sa tête de fil (`p12`). */
  const bubPara = (c: Comment) => c.paragraph || threadOf(c.id)?.paragraph || "";
  function paintNotes() {
    // Les passages qui attendent dans le chat sont ceux du document : ils
    // reviennent avec lui.
    if (peek) {
      if (HL) for (const key of ["docx-note", "docx-tochat"]) highlights().delete(key);
      chatNums.replaceChildren();
      return;
    }
    for (const g of noting ? noting.segs : []) rebaseSeg(g);
    ringFigs();
    for (const it of toChatList) for (const g of it.segs) rebaseSeg(g);
    if (HL) {
      const pending = noting ? [...tints(noting.segs), ...bubRanges(noting.bub)] : [];
      if (pending.length) highlights().set("docx-note", makeHighlight(pending)); else highlights().delete("docx-note");
      const sent = toChatList.flatMap((it) => [...tints(it.segs), ...bubRanges(it.bub)]);
      if (sent.length) highlights().set("docx-tochat", makeHighlight(sent)); else highlights().delete("docx-tochat");
    }
    // Numéro de la rangée du chat, en exposant au bout du passage.
    const host = scroller.getBoundingClientRect();
    const spots = new Map<string, HTMLElement>();
    toChatList.forEach((it, i) => {
      // Marge en fenêtre (fixe) : le numéro ne suivrait pas la bulle.
      if (it.bub && document.body.classList.contains("no-lane")) return;
      const rs = it.bub ? bubRanges(it.bub) : segRanges(it.segs);
      const last = rs[rs.length - 1];
      // Passage qui dort, loin de la vue : son numéro viendra avec lui.
      const rects = last && !chunkOf(last.endContainer)?.off ? last.getClientRects() : null;
      const r = rects && rects.length ? rects[rects.length - 1] : null;
      if (!r) return;
      // Celui d'une figure s'écarte de sa poignée de coin et de son cadre.
      const clear = it.segs[0]?.quote === FIG ? 10 : 0;
      const at = `translate(${Math.round(r.right - host.left + scroller.scrollLeft) + clear}px, ${Math.round(r.top - host.top + scroller.scrollTop - 6)}px)`;
      // Deux notes sur le même passage : « 1, 2 », pas l'un sur l'autre.
      const n = spots.get(at) || document.createElement("i");
      n.textContent = n.textContent ? `${n.textContent}, ${i + 1}` : String(i + 1);
      n.style.transform = at;
      spots.set(at, n);
    });
    chatNums.replaceChildren(...spots.values());
  }
  function closeNote() {
    if (!noting) return;
    noting = null;
    nbox.classList.remove("show");
    figLayer.classList.remove("noting");
    paintNotes();
    paintDraftMarks();
  }
  /** La sélection a servi : la capsule et elle s'en vont. */
  function letGo() {
    hideSelbar();
    bubbar.classList.remove("show");
    getSelection()?.removeAllRanges();
  }
  /** Le passage choisi dans la page, en mots entiers, avec son rectangle, ou rien. */
  function passageAt(): (Target & { sel: Sel; rect: DOMRect }) | null {
    const s = getSelection(), held = readSel();
    if (!s || !s.rangeCount || !held || collapsed(held) || !model || peek) return null;
    const sel = wholeWords(held), segs = segsOf(sel);
    return segs.length ? { sel, segs, rect: s.getRangeAt(0).getBoundingClientRect() } : null;
  }
  const noteText = () => nbox.querySelector("textarea")?.value.trim() || "";
  /** Une figure, prise ou choisie, plutôt qu'un passage : elle n'a pas de mots à citer. */
  const onFig = (t: Target) => !t.bub && (!t.sel || !!figOf(t.segs));
  /** Le passage noté ; d'une figure, son rang, qui la distingue de ses voisines. */
  const noteQuote = (t: Target) => t.bub ? t.bub.quote : t.segs.map((g) => g.quote).join("\n") + (figOf(t.segs)?.index ?? "");
  /** Où vit la note : le message d'une bulle, ou le paragraphe du passage. */
  function noteHome(t: Target): string {
    if (t.bub) return `c${t.bub.cid}`;
    const para = t.segs[0].was[t.segs[0].idx];
    return para.para_id || para.id;
  }
  function holdNote(t: Target, text: string, stray = false) {
    if (text) heldNotes.push({ where: noteHome(t), quote: noteQuote(t), text, stray });
  }
  function takeHeld(t: Target): string {
    const where = noteHome(t), quote = noteQuote(t);
    const found = heldNotes.find((h) => h.where === where && h.quote === quote) || heldNotes.find((h) => h.where === where && h.stray);
    heldNotes = heldNotes.filter((h) => h !== found);
    return found?.text || "";
  }
  /** On quitte la boîte sans choisir (Échap, clic à côté) : ce qui est écrit
   *  devient un commentaire Word, sans ouvrir sa fiche. Là où ✓ écrirait à un
   *  relecteur (bulle) ou n'existe pas (vue d'origine, `keep` faux), la note
   *  attend sur son passage. */
  function leaveNote(keep = true) {
    if (!noting) return;
    const text = noteText();
    if (text && keep && !noting.bub && !locked() && !noting.segs[0].lost) { keepNote(noting, text, true); return; }
    if (text) {
      holdNote(noting, text, noting.segs.some((g) => g.lost));
      status(`Note mise de côté : annote de nouveau ${onFig(noting) ? "cette figure" : "ce passage"} pour la reprendre.`);
    }
    closeNote();
  }
  /** La boîte rend le clavier à ce qu'on annotait : la page, au bout du
   *  passage, ou le brouillon de l'agent. À faire avant de la fermer : la note
   *  gardée repeint le paragraphe, et la suite se tape sans attendre. */
  function quitNote() {
    if (!noting) return;
    const { segs, bub } = noting, end = segs.at(-1), field = bub?.draft ? agentField(bub.cid) : null;
    // La figure prise le reste, avec son clavier.
    if (fig && figOf(segs)) { figCaret(); return; }
    if (field) { field.focus({ preventScroll: true }); field.setSelectionRange(field.selectionEnd, field.selectionEnd); }
    if (!end) return;
    rebaseSeg(end);
    const p = { idx: end.idx, off: end.e };
    backToText(end.lost ? heldSel() : { a: p, b: p });
  }
  function escapeNote() { quitNote(); leaveNote(); }
  /** La boîte commune, sous le passage `rect` ; d'une figure, elle prend la
   *  place de sa barre, au-dessus. */
  function askNote(t: Target, rect: DOMRect | null, o: { onKeep?(): void; keepLabel?: string }) {
    noting = t;
    nbox.classList.remove("line");
    const f = figOf(t.segs), seat = f ? figWall(f) : rect!;
    figLayer.classList.toggle("noting", !!f);
    const editor = UI!.createNoteEditor(nbox, {
      value: takeHeld(t),
      label: `Ta note sur « ${f ? figCalled(f.idx).name : clip(oneLine(noteQuote(t)), 60)} »`,
      keepLabel: o.keepLabel,
      onKeep: o.onKeep,
      onChat: () => commitNote("chat"),
      onDismiss: escapeNote,
    });
    showNbox(seat, !!f);
    editor.focus();
  }
  /** Annoter depuis le clic droit : ce qui est choisi, sinon le mot où est le curseur. */
  function noteHere() {
    const sel = readSel(), at = sel && collapsed(sel) ? toComment() : null;
    if (at) setCaret({ idx: at.idx, off: at.s }, { idx: at.idx, off: at.e });
    openNote();
  }
  function openNote() {
    const at = passageAt();
    if (!at) return;
    letGo();
    // Vue d'origine : rien ne s'écrit, il reste le chat.
    askNote({ sel: at.sel, segs: at.segs }, at.rect, { onKeep: locked() ? undefined : () => commitNote("doc") });
  }
  /** Sous le passage ; faute de place, au-dessus, le bas fixe : la boîte
   *  grandit alors vers le haut sans couvrir le passage. `over` : au-dessus
   *  d'abord, tant que la page s'y voit. */
  function showNbox(rect: DOMRect, over = false) {
    nbox.classList.add("show");
    const h = nbox.offsetHeight, w = nbox.offsetWidth;
    const above = over ? rect.top - h - 16 > scroller.getBoundingClientRect().top : rect.bottom + h + 16 > innerHeight && rect.top - h - 16 > 0;
    nbox.style.top = above ? "auto" : `${Math.min(rect.bottom + 8, innerHeight - h - 8)}px`;
    nbox.style.bottom = above ? `${innerHeight - rect.top + 8}px` : "auto";
    nbox.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, rect.left))}px`;
    paintNotes();
  }
  function openBubbleNote() {
    const at = bubbleSelAt();
    const bub = at?.bub;
    const c = bub ? commentMap.get(bub.cid) : undefined;
    if (!at || !bub || !c || !model) return;
    if (!bub.draft) {
      letGo();
      askNote({ segs: [], bub }, at.rect, { onKeep: () => commitNote("doc"), keepLabel: `Répondre à ${firstName(threadOf(bub.cid)?.author || c.author)}` });
      return;
    }
    // Brouillon de l'agent (variante A, 2026-11-15) : la même ligne, mais le
    // passage reste sélectionné dans le champ. Entrée (la bulle) le joint au
    // chat, comme partout ; ⌘↵ (le robot) fait retoucher le brouillon.
    bubbar.classList.remove("show");
    noting = { segs: [], bub };
    nbox.classList.remove("atelier-note");
    nbox.classList.add("line");
    nbox.style.translate = "";
    nbox.innerHTML = `<textarea class="c-input" rows="1" placeholder="Ta note…" aria-label="${esc(`Ta note sur « ${clip(oneLine(bub.quote), 60)} »`)}">${esc(takeHeld(noting))}</textarea><span class="sep" aria-hidden="true"></span>`
      + `<button class="mini on" data-act="chat" aria-label="Joindre au chat" data-tooltip="Joindre au chat (↵)">${ic("chat", 14)}</button>`
      + `<button class="mini" data-act="doc" aria-label="Faire retoucher par l'agent" data-tooltip="Faire retoucher par l'agent (⌘↵)">${ic("bot", 14)}</button>`;
    // Sous la fiche ouverte, sans la couvrir (#303).
    showNbox(draftField()?.closest(".cc")?.getBoundingClientRect() || at.rect);
    const ta = nbox.querySelector("textarea")!;
    fitInput(ta);
    ta.focus({ preventScroll: true });
    paintDraftMarks();
  }
  /** La note devient un commentaire Word sur son passage. `quiet` : on est
   *  déjà parti ailleurs, sa fiche ne s'ouvre pas. */
  function keepNote(t: Target, note: string, quiet = false) {
    // Un commentaire Word couvre un seul paragraphe : le premier.
    const g = t.segs[0];
    closeNote();
    structural(async () => {
      rebaseSeg(g);
      if (g.lost) { holdNote(t, note, true); status(onFig(t) ? "La figure a changé : annote-la de nouveau, ta note t'attend." : "Le passage a changé : sélectionne-le de nouveau, ta note t'attend.", true); return; }
      const before = new Set(model!.comments.map((c) => c.id));
      const ok = await sendOp({ op: "comment_range", paragraph: ref(g.idx), start: g.s, end: g.e, text: note });
      if (!ok) { holdNote(t, note, true); return; }
      const made = model!.comments.find((c) => !before.has(c.id) && isTop(c));
      if (!quiet) focusKey = made ? `c${made.id}` : "";
      renderCards();
      status("Note gardée");
    });
  }
  /** Le passage, sa note et leur repère, dans la boîte du chat. */
  function joinChat(t: Target, note: string) {
    if (onFig(t)) { figSend(t, note); return; }
    const c = t.bub ? commentMap.get(t.bub.cid) : undefined;
    if (t.bub ? !c : !t.sel) return;
    const para = c ? bubPara(c) : "";
    const head = c
      ? `${PATH} (${para ? `${para}, ` : ""}${t.bub!.draft ? "brouillon de réponse à" : "bulle de"} ${firstName(c.author)}) : « ${t.bub!.quote} »`
      : quoteOf(t.sel!);
    const text = `${head}\nCommentaire : ${note || "(voir passage)"}`;
    if (!toChatList.some((it) => it.text === text)) toChatList.push({ text, segs: t.segs.map((g) => ({ ...g })), bub: t.bub && { ...t.bub } });
    paintNotes();
    toChat(text);
  }
  function commitNote(dest: "doc" | "chat") {
    if (!noting || !model) return;
    const t = noting, note = noteText(), { bub } = t;
    if (dest === "chat") { quitNote(); closeNote(); joinChat(t, note); return; }
    // Rien d'écrit : rien à garder.
    if (!note && !bub?.draft) { quitNote(); closeNote(); return; }
    if (!bub) { quitNote(); keepNote(t, note); return; }
    const head = threadOf(bub.cid);
    if (!head) { leaveNote(false); return; }
    if (bub.draft) {
      // Retoucher : le brouillon tel qu'il est dans le champ repart à l'agent,
      // avec le passage visé et la note pour consigne.
      if (!note) { nbox.querySelector("textarea")?.focus(); status("Écris ta note pour la retouche."); return; }
      closeNote();
      const key = `c${head.id}`;
      const field = agentField(head.id);
      const previous = field?.value || agentDrafts[String(head.id)]?.text;
      if (field) field.value = "";
      replyDrafts.delete(key);
      clearAgentDraft(head.id);
      proposeReply(head, previous, `Dans ton brouillon, le passage « ${oneLine(bub.quote)} » : ${note}`, true);
      return;
    }
    // Réponse dans le fil, signée de l'auteur, qui cite le passage visé.
    closeNote();
    structural(async () => {
      const ok = await sendOp({ op: "reply", parent: head.id, text: `« ${oneLine(bub.quote)} » : ${note}` });
      if (!ok) { holdNote(t, note); return; }
      renderCards();
      status("Réponse ajoutée");
    });
  }
  // Un bouton pressé laisse le clavier au champ.
  nbox.addEventListener("mousedown", (e) => { e.stopPropagation(); if ((e.target as Element).closest("button")) e.preventDefault(); });
  // Elle s'ouvre sous la main, à la place de la barre d'une figure : le second
  // clic d'un double clic sur « Annoter » n'y presse rien.
  nbox.addEventListener("click", (e) => { if (e.detail > 1 && (e.target as Element).closest("button")) { e.preventDefault(); e.stopPropagation(); } }, true);
  nbox.addEventListener("click", (e) => {
    const act = (e.target as HTMLElement).closest<HTMLElement>("[data-act]")?.dataset.act;
    if (act === "doc" || act === "chat") commitNote(act);
  });
  nbox.addEventListener("input", (e) => {
    const ta = e.target as HTMLElement;
    if (ta.classList.contains("c-input")) fitInput(ta as HTMLTextAreaElement);
  });
  // Le champ commun a son propre clavier ; reste la ligne du brouillon, et
  // Échap depuis un bouton.
  nbox.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); escapeNote(); return; }
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing && e.target instanceof HTMLTextAreaElement) {
      e.preventDefault();
      commitNote(e.metaKey || e.ctrlKey ? "doc" : "chat");
    }
  });
  document.addEventListener("mousedown", (e) => { if (noting && !nbox.contains(e.target as Node)) leaveNote(); });
  // La boîte du chat dit quels passages y attendent encore : envoyés ou
  // retirés, ils perdent leur pointillé ; l'ordre suit ses rangées.
  window.addEventListener("message", (e) => {
    const d = e.data as { type?: string; texts?: unknown } | null;
    if (e.source !== parent || d?.type !== "atelier-chat-pending" || !Array.isArray(d.texts)) return;
    const texts = d.texts.filter((t): t is string => typeof t === "string");
    const next = toChatList.filter((it) => texts.includes(it.text)).sort((x, y) => texts.indexOf(x.text) - texts.indexOf(y.text));
    if (next.length === toChatList.length && next.every((it, i) => it === toChatList[i])) return;
    toChatList = next;
    paintNotes();
  });

  // Curseur dessiné à la place du natif : WebKit lui donne toute la hauteur
  // de ligne (1,7), Word le garde à la hauteur des lettres.
  const caret = $("caret");
  const mid = (r: { top: number; bottom: number }) => (r.top + r.bottom) / 2;
  /** Entre le bout d'une ligne et le début de la suivante, la même place : est-on en haut ? */
  type Side = (up: DOMRect, low: DOMRect) => boolean;
  /** Cadre du curseur à une place de la page. */
  function caretRect(node: Node, at: number, side: Side = () => false): DOMRect {
    const el = (node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement) as HTMLElement, p = paraEl(node);
    const cs = getComputedStyle(el), size = Math.round((parseFloat(cs.fontSize) || 15) * 1.25);
    const { up, low, fold } = p ? AtelierDocxCaret.stand(p, node, at, size) : { up: null, low: null, fold: false };
    let r: DOMRect | null | undefined;
    // Au pli d'une ligne, WebKit rend toujours le bas, Chromium le haut.
    if (fold) r = up && low ? (side(up, low) ? up : low) : up || low;
    else {
      const range = document.createRange();
      range.setStart(node, at);
      r = range.getClientRects()[0];
      if (!r?.height) r = up || low;
    }
    if (!r?.height) {
      const box = el.getBoundingClientRect();
      r = new DOMRect(box.left + parseFloat(cs.paddingLeft || "0"), box.top + parseFloat(cs.paddingTop || "0"), 0, parseFloat(cs.lineHeight) || box.height);
    }
    const h = Math.min(r.height, size);
    return new DOMRect(r.left, r.top + (r.height - h) / 2, 0, h);
  }
  /** Ce que le dernier geste dit du côté du pli, dans la page ; sans lui, on est en bas, comme Word. */
  let gesture: Side | null = null;
  /** Le côté choisi pour cette place : une réponse du serveur ou un zoom ne le change pas. */
  let lean: { idx: number; off: number; up: boolean | null } | null = null;
  /** Du côté dont la ligne est à la hauteur `y` de la page. */
  const by = (y: number): Side => (up, low) => Math.abs(mid(up) - y) < Math.abs(mid(low) - y);
  /** Cadre du curseur ; null hors de la page ou sur une sélection. */
  function caretNow(): DOMRect | null {
    const s = getSelection();
    let node = s && s.rangeCount ? s.focusNode : null, at = s?.focusOffset || 0;
    if (!s || !node || !s.isCollapsed || !paper.contains(node) || document.activeElement !== paper) return null;
    const pos = posOf(node, at);
    // Entre deux blocs, ou dans un objet : là où la frappe ira.
    if (pos && (node instanceof Element ? node : node.parentElement!).closest(".d-p, [data-chip], .d-gap")?.matches(".d-p") !== true) {
      const d = domOf(pos);
      if (d) { node = d.node; at = d.offset; }
    }
    if (pos && (lean?.idx !== pos.idx || lean.off !== pos.off)) lean = { ...pos, up: null };
    const r = caretRect(node, at, (up, low) => {
      const o = paper.getBoundingClientRect(), on = (q: DOMRect) => new DOMRect(q.left - o.left, q.top - o.top, 0, q.height);
      if (!lean) return false;
      return lean.up ??= !!gesture?.(on(up), on(low));
    });
    if (lean) lean.up ??= false;
    return r;
  }
  // La vue suit le curseur : après une frappe, une Entrée, un effacement ou
  // un collage, sa ligne reste à 40 px au moins des bords (écrite en bas de
  // l'écran, elle en sortait, 2026-12-22). Jamais après une relecture.
  const EDGE = 40;
  let chase = false;
  function followCaret() {
    if (ghost) return;
    if (linesFrame || stretch) { chase = true; return; }
    chase = false;
    undoReveal();
    const r = Equation.busy ? Equation.at() : caretNow();
    if (!r) return;
    const host = scroller.getBoundingClientRect();
    const slip = (from: number, to: number, size: number, edge: number) => (from < edge ? from - edge : to > size - edge ? to - size + edge : 0);
    let dy = slip(r.top - host.top, r.bottom - host.top, scroller.clientHeight, EDGE);
    // Loin de la vue : la ligne revient au tiers, avec ce qui l'entoure.
    if (Math.abs(dy) > scroller.clientHeight) dy = r.top - host.top - scroller.clientHeight / 3;
    const dx = slip(r.left - host.left, r.right - host.left, scroller.clientWidth, EDGE);
    if (Math.abs(dy) >= 1) nudge(dy);
    if (Math.abs(dx) >= 1) { scroller.scrollLeft += dx; if (still) still.x = scroller.scrollLeft; }
  }
  function placeCaret() {
    const r = caretNow();
    if (!r) { caret.classList.remove("on"); return; }
    const host = scroller.getBoundingClientRect();
    const at = `translate(${Math.round(r.left - host.left + scroller.scrollLeft)}px, ${Math.round(r.top - host.top + scroller.scrollTop)}px)`;
    if (caret.classList.contains("on") && caret.style.transform === at && caret.style.height === `${r.height}px`) return;
    caret.style.height = `${r.height}px`;
    caret.style.transform = at;
    // Relance le clignotement à chaque déplacement, comme Word.
    caret.classList.remove("on");
    void caret.offsetWidth;
    caret.classList.add("on");
  }

  // ---- où la main et les flèches mettent le curseur
  type Line = import("./docx_caret").DocxLine;
  /** La ligne la plus proche de la hauteur `y` de l'écran. */
  const lineAt = (all: Line[], y: number) => {
    let k = -1, far = Infinity;
    all.forEach((l, i) => { const d = Math.max(l.top - y, y - l.bottom, 0); if (d < far) { far = d; k = i; } });
    return k;
  };
  /** La cellule d'une rangée la plus proche de la colonne `x` de l'écran. */
  function cellNear(tr: Element, x: number): HTMLElement | null {
    let best: HTMLElement | null = null, far = Infinity;
    for (const td of Array.from((tr as HTMLTableRowElement).cells)) {
      const q = td.getBoundingClientRect(), d = Math.max(q.left - x, x - q.right, 0);
      if (q.width && d < far) { best = td; far = d; }
    }
    return best;
  }
  /** Pose le curseur sur une ligne affichée, à la colonne `x` de l'écran ; `grow` : la sélection va jusque-là. */
  function putOn(line: Line, x: number, grow = false) {
    const { node, at } = AtelierDocxCaret.spot(line, x), s = getSelection()!;
    gesture = by(mid(line) - paper.getBoundingClientRect().top);
    lean = null;
    if (grow && paper.contains(s.anchorNode)) s.extend(node, at); else s.collapse(node, at);
    placeCaret();
  }

  // ↑ et ↓. Laissés au navigateur, ils passaient d'une cellule à sa voisine au
  // lieu de celle du dessous, et repartaient du mauvais côté d'un pli dès que la
  // page avait reposé le curseur. Comme dans Word : la ligne d'à côté, sous la
  // même colonne, et dans un tableau la cellule du dessus ou du dessous.
  /** Colonne d'où est partie une suite de ↑ et de ↓, en px de la page, et la place où la suite en est. */
  let goal: { x: number; at: Pos } | null = null;
  function stepLine(way: -1 | 1): boolean {
    const r = caretNow(), sel = readSel();
    if (!r || !sel || stretch) return false;
    const p = paraNode(sel.a.idx), td = p?.closest("td");
    // Un tableau dans un tableau : au navigateur.
    if (!p || td?.querySelector("table") || td?.parentElement!.closest("td")) return false;
    const left = () => paper.getBoundingClientRect().left;
    const x = goal?.at.idx === sel.a.idx && goal.at.off === sel.a.off ? goal.x : r.left - left();
    const own = AtelierDocxCaret.lines(td || p);
    let line: Line | undefined = own[lineAt(own, mid(r)) + way];
    const reach = (el: HTMLElement) => {
      attend(el);
      const cell = el.closest("tr"), all = AtelierDocxCaret.lines(cell ? cellNear(cell, x + left()) || el : el);
      line = way > 0 ? all[0] : all[all.length - 1];
    };
    let tr: Element | null | undefined = td?.parentElement, from = sel.a.idx;
    // Les rangées que couvre une cellule fusionnée, une rangée d'intervalle ou masquée ne comptent pas.
    for (let n = way > 0 && td ? td.rowSpan : 1; !line && tr; ) {
      tr = way > 0 ? tr.nextElementSibling : tr.previousElementSibling;
      if (tr && !tr.classList.contains("d-gap") && (tr as HTMLElement).offsetHeight && !--n) reach(tr as HTMLElement);
    }
    if (!line && td) {
      const all = td.closest("table")!.querySelectorAll<HTMLElement>(".d-p");
      from = Number(all[way > 0 ? all.length - 1 : 0].dataset.idx);
    }
    for (let k = line ? -1 : beside(from, way); !line && k >= 0; k = beside(k, way)) reach(byRank[k]);
    // Au bout du texte, le curseur reste où il est.
    if (line) putOn(line, x + left());
    goal = { x, at: readSel()?.a || sel.a };
    return true;
  }
  /** Curseur dans un passage barré ou un objet, après un clic ou une flèche :
   *  le navigateur n'en sort pas. On se met au bord, du côté demandé. */
  function leave(way: -1 | 1): boolean {
    const s = getSelection(), n = s?.isCollapsed && paper.contains(s.focusNode) && !writes(s.focusNode) ? s.focusNode : null;
    let el = (n instanceof HTMLElement ? n : n?.parentElement)?.closest<HTMLElement>("[data-off]");
    if (!el || locked()) return false;
    for (let x: Element | null = el; x && (x === el || (x as HTMLElement).dataset.del); x = way > 0 ? x.nextElementSibling : x.previousElementSibling) el = x as HTMLElement;
    lean = null;
    s!.collapse(el.parentNode, Array.prototype.indexOf.call(el.parentNode!.childNodes, el) + (way > 0 ? 1 : 0));
    return true;
  }
  /** Le pas d'une flèche, à faire à son tour : tant qu'un geste n'a pas fini,
   *  on ne sait pas d'où elle part. `null` : elle va à une place connue, aussitôt. */
  function arrowTurn(e: KeyboardEvent, way: -1 | 1): (() => void) | null {
    const mods = [e.metaKey && "meta", e.ctrlKey && "ctrl", e.altKey && "alt"].filter(Boolean).join(), grow = e.shiftKey;
    const side: Record<string, string> = { "": "character", [MAC ? "alt" : "ctrl"]: "word", ...(MAC ? { meta: "lineboundary" } : {}) };
    const unit = /^Arrow(Left|Right)$/.test(e.key) ? side[mods] : mods ? "" : /^Arrow/.test(e.key) ? "line" : "lineboundary";
    if (!unit) return null;
    return () => {
      const sel = readSel(), was = ghost;
      if (!sel || opened()) return;
      // Le pas se fait dans la page : si l'on est ailleurs, elle prête sa sélection un instant.
      ghost = null;
      if (was) { if (fieldNow()) paper.focus({ preventScroll: true }); setCaret(sel.a, collapsed(sel) ? undefined : sel.b); }
      attend(byRank[sel.b.idx]);
      lean = null;
      gesture = unit === "lineboundary" && way > 0 ? () => true : null;
      if (unit !== "line") goal = null;
      const done = unit === "line" ? !grow && stepLine(way) : leave(way) && !grow && unit === "character";
      if (!done) getSelection()!.modify(grow ? "extend" : "move", way > 0 ? "forward" : "backward", unit);
      if (was) { was.sel = readSel(); ghost = was; } else followCaret();
    };
  }
  paper.addEventListener("keydown", (e) => {
    // Sur le Mac, Début et Fin font défiler la page, sans le curseur.
    if (e.defaultPrevented || e.isComposing || fig || (MAC && /^(Home|End)$/.test(e.key))) return;
    const bare = !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey;
    const way = /^(ArrowDown|ArrowRight|End)$/.test(e.key) ? 1 : /^(ArrowUp|ArrowLeft|Home)$/.test(e.key) ? -1 : 0;
    if (!way) return;
    const turn = (structBusy || composing) && !locked() ? arrowTurn(e, way) : null;
    if (turn && !observe()) { e.preventDefault(); waits(turn); return; }
    if (/^Arrow(Up|Down)$/.test(e.key)) { if (bare && stepLine(way)) { e.preventDefault(); followCaret(); } return; }
    if (leave(way) && bare && /^Arrow/.test(e.key)) e.preventDefault();
  });
  window.addEventListener("keydown", (e) => {
    // Le navigateur ne la compose plus, sans l'avoir dit : on ne l'attend pas.
    if (composing && !e.isComposing && e.keyCode !== 229) letter(composing.text);
    if (/^(Shift|Control|Alt|Meta)$/.test(e.key)) return;
    if (!/^Arrow(Up|Down)$/.test(e.key)) goal = null;
    gesture = null;
    if (e.target !== paper) return;
    // Fin (⌘→) va au bout de la ligne ; une page plus loin, à la même colonne.
    if (MAC ? e.metaKey && e.key === "ArrowRight" : e.key === "End" && !e.ctrlKey) gesture = () => true;
    else if (/^Page(Up|Down)$/.test(e.key)) {
      const x = (caretNow()?.left ?? 0) - paper.getBoundingClientRect().left;
      gesture = (up, low) => Math.abs(up.left - x) < Math.abs(low.left - x);
    }
  }, true);

  // Un clic dans un blanc : au pied d'une page, entre deux feuilles, dans la
  // marge le long d'un tableau, dans le gris autour. Le navigateur y perdait le
  // curseur, ou le posait au bout du document (2026-12-23). Comme dans Word : la
  // ligne la plus proche sur la même feuille, et la lettre la plus proche.
  /** La ligne ou la rangée la plus proche de la hauteur `y` de la page, sur la même feuille ; `far` : à combien. */
  function lineNear(y: number): { bl: Block; y: number; far: number } | null {
    const { top, high } = leafAt(y + GAP / 2), bottom = top + high;
    let best: { bl: Block; y: number; far: number } | null = null;
    const look = (bl: Block, a: number, b: number) => {
      const far = Math.max(a - y, y - b, 0);
      if (b > top && a < bottom && (!best || far < best.far)) best = { bl, y: (a + b) / 2, far };
    };
    for (let i = chunkFrom(top); i < chunks.length && chunks[i].top < bottom; i++) {
      eachLine(chunks[i], look);
      for (const bl of chunks[i].blocks) if (bl.row && bl.h) { const at = pageY(chunks[i], bl.at); look(bl, at, at + bl.h); }
    }
    return best;
  }
  /** Hors du texte, d'une cellule et d'un en-tête : rien que du blanc. */
  const inBlank = (t: Element) => (t === scroller || paper.contains(t)) && !t.closest(".d-p, td, .d-zone");
  /** La ligne affichée la plus proche d'un point de l'écran. */
  function lineFor(x: number, y: number): Line | null {
    if (!model?.page || stretch) return null;
    const near = lineNear(y - paper.getBoundingClientRect().top);
    if (!near) return null;
    attend(near.bl.el);
    const box = near.bl.row ? cellNear(near.bl.el, x) : near.bl.el, all = box ? AtelierDocxCaret.lines(box) : [];
    return all[lineAt(all, near.far ? near.y + paper.getBoundingClientRect().top : y)] || null;
  }
  scroller.addEventListener("mousedown", (e) => {
    const t = e.target as Element;
    if (e.button || secondary(e) || e.defaultPrevented || !model?.page || stretch || locked() || !inBlank(t)) return;
    // La barre de défilement, et la marge des commentaires : le curseur reste au texte.
    if (t === scroller && (e.offsetX >= scroller.clientWidth || e.offsetY >= scroller.clientHeight)) return;
    if (t === scroller && !document.body.classList.contains("no-margin") && e.clientX > paper.getBoundingClientRect().right) {
      if (document.activeElement === paper) e.preventDefault();
      return;
    }
    // À côté d'une ligne de texte, dans la page, le navigateur voit juste.
    const near = lineNear(e.clientY - paper.getBoundingClientRect().top);
    if (!near || (t !== scroller && !near.far && !near.bl.row)) return;
    const line = lineFor(e.clientX, e.clientY);
    if (!line) return;
    e.preventDefault();
    paper.focus({ preventScroll: true });
    putOn(line, e.clientX, e.shiftKey);
    const r = caretNow(), v = scroller.getBoundingClientRect();
    if (r && (r.bottom < v.top || r.top > v.bottom)) followCaret();
    const grow = (ev: MouseEvent) => {
      if (!(ev.buttons & 1)) { stop(); return; }
      const to = press?.drag ? lineFor(ev.clientX, ev.clientY) : null;
      if (to) putOn(to, ev.clientX, true);
    };
    const stop = () => { window.removeEventListener("mousemove", grow, true); window.removeEventListener("mouseup", stop, true); };
    window.addEventListener("mousemove", grow, true);
    window.addEventListener("mouseup", stop, true);
  });
  window.addEventListener("mousedown", (e) => {
    goal = gesture = null;
    if (e.button || !paper.contains(e.target as Node)) return;
    gesture = by(e.clientY - paper.getBoundingClientRect().top);
    lean = null;
    // De l'autre côté du même pli, la sélection ne change pas : rien ne le dirait.
    setTimeout(placeCaret);
  }, true);
  // Un triple clic prend le paragraphe. Le navigateur s'arrêtait à un saut de
  // ligne, à un dessin, à un passage barré, et pas partout de la même façon :
  // on ne lit son choix que si la main a glissé (d'autres paragraphes) ou visé
  // un objet. Refait au relâchement : une main qui tremble l'aurait réduit.
  let third = { x: 0, y: 0 };
  const wholePara = (e: MouseEvent) => {
    const t = e.target as Element, p = paraEl(t);
    if (e.type === "mousedown") third = { x: e.clientX, y: e.clientY };
    if (e.detail < 3 || e.button || e.shiftKey || e.defaultPrevented || !p || !paper.contains(p)) return;
    const idx = Number(p.dataset.idx), slid = Math.hypot(e.clientX - third.x, e.clientY - third.y) > 4;
    const take = () => {
      const sel = readSel(), P = model?.paragraphs;
      if (!P?.[idx]?.segments.length) return;
      if ((slid || press?.drag || t.closest("[data-chip], .d-sh"))
        && (!sel || getSelection()!.isCollapsed || sel.a.idx !== idx || !(sel.b.idx === idx || (sel.b.idx === idx + 1 && !sel.b.off)))) return;
      const end = beside(idx, 1) === idx + 1 && together(P[idx], P[idx + 1]) ? { idx: idx + 1, off: 0 } : { idx, off: cp(P[idx].text) };
      if (!sel || sel.a.idx !== idx || sel.a.off || sel.b.idx !== end.idx || sel.b.off !== end.off) setCaret({ idx, off: 0 }, end);
    };
    if (e.type === "click") take(); else setTimeout(take);
  };
  paper.addEventListener("mousedown", wholePara);
  paper.addEventListener("click", wholePara);
  // Sélection dessinée (2026-11-12) : sur la page à l'échelle, la sélection
  // native est transparente (CSS, --sel-bg) et #selpaint peint dessous les
  // rectangles des seuls nœuds texte, à la hauteur des lettres comme le
  // surlignage des commentaires. Seule la partie à l'écran est peinte, une
  // fois par image, en réutilisant les rectangles déjà posés.
  const selLayer = $("selpaint");
  let selFrame = 0;
  function paintSel() { if (!selFrame) selFrame = requestAnimationFrame(drawSel); }
  function drawSel() {
    selFrame = 0;
    const s = getSelection();
    const rects: number[] = [];
    const own = s && s.rangeCount && !s.isCollapsed && (paper.contains(s.anchorNode) || paper.contains(s.focusNode)) ? s.getRangeAt(0) : null;
    // WebKit efface la sélection quand une rangée de menu prend le clavier : le passage reste peint.
    const held = !own && openMenu && menuBack === paper ? heldSel() : null;
    const range = own || (held && !collapsed(held) ? rangeOf(held) : null);
    if (!TableUi.paint() && range && paper.classList.contains("pg")) {
      const host = scroller.getBoundingClientRect();
      const top = host.top - 64, bottom = host.bottom + 64;
      const dx = scroller.scrollLeft - host.left, dy = scroller.scrollTop - host.top;
      const sub = document.createRange();
      const blocks: Element[] = pinned.slice();
      for (const c of chunks) if (!c.off && range.intersectsNode(c.el)) blocks.push(...Array.from(c.el.children));
      for (const block of blocks) {
        if (!range.intersectsNode(block)) continue;
        const b = block.getBoundingClientRect();
        if (b.bottom < top || b.top > bottom) continue;
        const walk = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
        for (let t = walk.nextNode() as Text | null; t; t = walk.nextNode() as Text | null) {
          if (!t.data || !range.intersectsNode(t) || t.parentElement?.closest(".d-gap,.d-note-n,.d-sh")) continue;
          sub.selectNodeContents(t);
          if (t === range.startContainer) sub.setStart(t, range.startOffset);
          if (t === range.endContainer) sub.setEnd(t, range.endOffset);
          for (const r of Array.from(sub.getClientRects())) {
            if (r.width < 0.5 || r.bottom < top || r.top > bottom) continue;
            const x = Math.floor(r.left + dx), y = Math.round(r.top + dy);
            rects.push(x, y, Math.ceil(r.right + dx) - x, Math.round(r.bottom + dy) - y);
          }
        }
      }
    }
    const n = rects.length / 4;
    while (selLayer.childElementCount > n) selLayer.lastElementChild!.remove();
    while (selLayer.childElementCount < n) selLayer.appendChild(document.createElement("i"));
    for (let i = 0; i < n; i++) {
      const st = (selLayer.children[i] as HTMLElement).style;
      st.transform = `translate(${rects[4 * i]}px, ${rects[4 * i + 1]}px)`;
      st.width = `${rects[4 * i + 2]}px`;
      st.height = `${rects[4 * i + 3]}px`;
    }
  }
  scroller.addEventListener("scroll", paintSel, { passive: true });
  addEventListener("resize", paintSel);
  paper.addEventListener("focus", placeCaret);
  paper.addEventListener("input", () => {
    const sel = readSel();
    scheduleLines(sel ? sel.a.idx : undefined);
  });
  // Une image qui arrive après la mise en page déplace la suite, si sa place n'était pas réservée : on recoupe.
  const imageArrived = (e: Event) => {
    const img = e.target as HTMLElement;
    if (img.tagName !== "IMG" || (e.type === "load" && img.style.width && img.style.aspectRatio)) return;
    const idx = (img.closest(".d-p") as HTMLElement | null)?.dataset.idx;
    scheduleLines(idx === undefined ? undefined : Number(idx));
  };
  paper.addEventListener("load", imageArrived, true);
  paper.addEventListener("error", imageArrived, true);
  // Les seules polices que la page charge sont celles des équations (KaTeX) :
  // arrivées après coup, elles changent les lignes qui en portent. WebKit ne dit
  // jamais « loadingdone » : on attend `ready`, renouvelé à chaque chargement.
  document.fonts?.addEventListener?.("loading", () => void document.fonts.ready.then(fontCame));
  // Le bout du texte où ⌘↑, ⌘↓, Ctrl+Origine et Ctrl+Fin envoient le curseur
  // dort peut-être : on le réveille avant que le navigateur l'y mène. Lui
  // s'arrête dès que la ligne est visible, collée au bord : la vue va jusqu'au
  // haut de la première feuille, ou suit le curseur comme à la frappe. Et ⌘A,
  // qui chez lui saute ce qui dort, se pose ici : tout le texte où l'on est.
  paper.addEventListener("keydown", (e) => {
    if (!model?.page || e.altKey || composing) return;
    if (e.metaKey ? e.key === "ArrowUp" || e.key === "ArrowDown" : e.ctrlKey && (e.key === "Home" || e.key === "End")) {
      const at = readSel();
      const [a, b] = storySpan(at ? at.a.idx : 0);
      const up = e.key === "ArrowUp" || e.key === "Home";
      attend(byRank[up ? a : b]);
      requestAnimationFrame(() => { if (up && !a) scroller.scrollTop = 0; else followCaret(); });
    } else if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === "a") {
      const at = readSel();
      if (!at) return;
      e.preventDefault();
      const [a, b] = storySpan(at.a.idx);
      setCaret({ idx: a, off: 0 }, { idx: b, off: cp(model.paragraphs[b].text) });
    }
  });
  /** Morceau où se trouve le bout mobile de la sélection. */
  let caretIn: Chunk | null = null;
  /** Cadre d'une sélection à l'écran ; d'une très longue, la part affichée
   *  seulement : le navigateur mettrait en page tout ce qui dort entre ses deux bouts. */
  function selBox(range: Range): DOMRect | null {
    if (!model?.page || chunks.length <= 6 || chunkOf(range.startContainer) === chunkOf(range.endContainer)) return range.getBoundingClientRect();
    const [a, b] = viewSpan();
    const on: Chunk[] = [];
    for (let i = chunkFrom(a); i < chunks.length && chunks[i].top < b; i++) if (!chunks[i].off && range.intersectsNode(chunks[i].el)) on.push(chunks[i]);
    if (!on.length) return null;
    const r = range.cloneRange(), first = on[0].el, last = on[on.length - 1].el;
    if (range.comparePoint(first, 0) === 0) r.setStart(first, 0);
    if (range.comparePoint(last, last.childNodes.length) === 0) r.setEnd(last, last.childNodes.length);
    return r.getBoundingClientRect();
  }
  paper.addEventListener("blur", () => caret.classList.remove("on"));
  addEventListener("resize", placeCaret);
  /** Capsule des bulles (message ou brouillon) : vrai si elle est montrée. */
  function syncBubbar(): boolean {
    const at = bubbleSelAt();
    if (!at) { bubbar.classList.remove("show"); return false; }
    hideSelbar();
    const r = at.rect;
    bubbar.classList.add("show");
    bubbar.style.top = `${Math.max(8, r.top - bubbar.offsetHeight - 8)}px`;
    bubbar.style.left = `${Math.max(8, Math.min(innerWidth - bubbar.offsetWidth - 8, r.left))}px`;
    return true;
  }
  // La sélection d'une zone de texte ne passe pas toujours par selectionchange
  // (WebKit) : la souris et le clavier la relisent aussi. WebKit ne renvoie pas
  // non plus « select » quand on revient dans le champ sur la même sélection :
  // l'entrée du focus la relit.
  const draftSelSync = () => { if (draftField()) requestAnimationFrame(() => { syncBubbar(); }); };
  cardsEl.addEventListener("select", draftSelSync, true);
  cardsEl.addEventListener("focusin", draftSelSync);
  cardsEl.addEventListener("mouseup", draftSelSync);
  cardsEl.addEventListener("keyup", (e) => { if (e.shiftKey || e.key === "a") draftSelSync(); });
  cardsEl.addEventListener("focusout", () => requestAnimationFrame(() => { if (!bubbleSelAt() && !bubbar.matches(":hover")) bubbar.classList.remove("show"); }));
  document.addEventListener("selectionchange", () => {
    if (sketch?.loose) return;
    if (document.activeElement === paper) leaveSel();
    // Le curseur change de morceau : ses voisins se réveillent avant que les flèches y mènent.
    const on = chunkOf(getSelection()?.focusNode);
    if (on !== caretIn) { caretIn = on; if (on) wakeNear(); }
    TableUi.seen();
    placeCaret();
    paintSel();
    // L'IME déplace le curseur en écrivant : on garde le choix jusqu'à la fin.
    if (wish && !composing) { const at = readSel(); if (!at || !collapsed(at) || !wishAt(at.a)) wish = null; }
    syncToolbar();
    const s = getSelection();
    const bub = readBubbleSel();
    if (!bub && readDraftSel()) { syncBubbar(); return; }
    if (bub && s) {
      hideSelbar();
      const r = s.getRangeAt(0).getBoundingClientRect();
      bubbar.classList.add("show");
      bubbar.style.top = `${Math.max(8, r.top - bubbar.offsetHeight - 8)}px`;
      bubbar.style.left = `${Math.max(8, Math.min(innerWidth - bubbar.offsetWidth - 8, r.left))}px`;
      return;
    }
    bubbar.classList.remove("show");
    askSelbar();
  });

  /** Le texte d'un paragraphe comme la vue le montre, figures et objets à part. */
  const shownText = (p: Para) => (view === "original" ? p.segments.map((s) => (s.rev === "ins" || s.rev === "moveTo" || s.no_original ? "" : s.text)).join("") : p.text).replace(/\uFFFC/g, " ");
  const wordsIn = (text: string) => (text.match(/[^\s\uFFFC]+/g) || []).length;
  const wordCount = new WeakMap<object, number>(), wordsBefore = new WeakMap<object, number>();
  /** Mots d'un paragraphe, comptés une fois tant qu'il ne change pas. */
  function wordsOf(p: Para): number {
    const key = rootOf(p), kept = view === "original" ? wordsBefore : wordCount;
    let n = kept.get(key);
    if (n === undefined) kept.set(key, n = wordsIn(shownText(p)));
    return n;
  }
  /** Mots du corps du texte, et de la sélection s'il y en a une. */
  let words = 0;
  function tally() {
    words = 0;
    for (let k = 0; k < (model!.body ?? model!.paragraphs.length); k++) words += wordsOf(model!.paragraphs[k]);
    countWords();
  }
  function countWords(sel = readSel()) {
    let n = 0;
    if (sel && !collapsed(sel) && !locked()) {
      for (let k = sel.a.idx + 1; k < sel.b.idx; k++) n += wordsOf(model!.paragraphs[k]);
      for (const k of new Set([sel.a.idx, sel.b.idx])) n += wordsIn(selectionText({ a: k === sel.a.idx ? sel.a : { idx: k, off: 0 }, b: k === sel.b.idx ? sel.b : { idx: k, off: Infinity } }));
    }
    const all = pl(words, "mot", "mots"), text = n ? `<b>${nf(n)}</b> sur ${all}` : all;
    say("ftWords", text);
  }
  $("ftWords").addEventListener("click", () => {
    if (!model) return;
    const sel = readSel(), some = sel && !collapsed(sel) && !locked() ? selectionText(sel).replace(/\uFFFC/g, " ").split("\n") : null;
    const body = model.paragraphs.slice(0, model.body ?? undefined).map(shownText);
    const row = (name: string, f: (t: string) => number) => `<tr class="n"><th>${name}</th>${[some, body].map((l) => (l ? `<td>${nf(l.reduce((n, t) => n + f(t), 0))}</td>` : "")).join("")}</tr>`;
    popUnder($("ftWords"), `<table class="p-count">${some ? "<tr><th></th><td>Sélection</td><td>Document</td></tr>" : ""}${
      row("Mots", wordsIn)}${row("Caractères", (t) => cp(t.replace(/\s/g, "")))}${row("Caractères et espaces", cp)}${
      row("Paragraphes", (t) => Number(/\S/.test(t)))}</table>`, some ? 296 : 224);
  });
  function renderStatus() {
    if (!model) return;
    const pending = shownChanges().filter(byAgent);
    const agentNames = Array.from(new Set(pending.map(shownAuthor)));
    const other = model.other_parts.reduce((n, o) => n + o.changes, 0);
    const open = model.comments.filter((c) => !c.done && isTop(c)).length;
    tally();
    say("laneN", open ? nf(open) : "");
    say("ftOpen", peek ? "" : [
      pl(open, "commentaire", "commentaires"),
      pl(shownChanges().length, "modification", "modifications"),
      ...(pending.length ? [`${nf(pending.length)} de ${esc(agentNames.join(", "))} en attente`] : []),
      ...(other ? [`<span data-tooltip="Notes de bas de page, en-têtes ou pieds de page : à traiter dans Word">${nf(other)} hors du texte</span>`] : []),
    ].join(" · "));
    say("who", `Signé ${esc(author)}`);
    zoomEl.hidden = !model.page;
    if (!inflight) status(SAVED);
    spy();
  }
  $("who").addEventListener("click", () => {
    if (!popUnder($("who"), `<label>Nom sur tes retouches (celui que tes relecteurs voient dans Word)<input value="${esc(author)}"></label><div class="c-foot"><button class="btn" data-x="cancel">Annuler</button><button class="btn primary" data-x="send">Enregistrer</button></div>`)) return;
    const input = pop.querySelector("input")!;
    input.focus();
    const save = () => {
      const v = input.value.trim();
      if (!v) return;
      author = v;
      hidePop();
      api("/docx/prefs", { author: v }).catch(() => undefined);
      holdPlace(true);
      renderAll();
      renderCards();
      renderStatus();
    };
    pop.querySelector('[data-x="send"]')!.addEventListener("click", save);
    pop.querySelector('[data-x="cancel"]')!.addEventListener("click", () => hidePop());
    input.addEventListener("keydown", (ev) => { if (ev.key === "Enter") save(); });
  });

  // ------------------------------------------------ rechercher, remplacer
  // Sur le texte courant (suppressions exclues), surligné par l'API des
  // surlignages du navigateur, sans toucher au DOM de la page. Remplacer
  // passe par le moteur, en suivi quand le suivi est actif.
  type Hit = { idx: number; s: number; e: number };
  const findEl = $("find");
  const fQ = $("fQ") as HTMLInputElement;
  const fR = $("fR") as HTMLInputElement;
  const fN = $("fN");
  let hits: Hit[] = [];
  /** Le résultat où l'on est, ou -1 tant qu'on n'est allé à aucun ; et ce que
   *  valaient alors le texte et le curseur. */
  let hitK = -1;
  let hitsIn: Para[] = [], hitBy: typeof wrote = null;
  const findOpen = () => findEl.classList.contains("show");
  /** Passage pris dans un champ, une citation ou une figure : un remplacement l'emporterait en entier. */
  function lockedAt({ idx, s, e }: Hit): "" | "field" | "rev" {
    const [a, b] = expandWhole(idx, s, e);
    if (a !== s || b !== e) return "field";
    // Le moteur retouche l'ajout d'un autre en suivi imbriqué, mais pas un
    // passage déplacé (à accepter ou refuser d'abord).
    let off = 0;
    for (const g of model!.paragraphs[idx].segments) {
      const removed = g.rev === "del" || g.rev === "moveFrom";
      const len = removed ? 0 : cp(g.text);
      if (!removed && g.rev === "moveTo" && g.change !== undefined && len && off < e && s < off + len && changeMap.get(g.change)?.author !== author) return "rev";
      off += len;
    }
    return "";
  }
  /** Le premier résultat à partir de `at` (`back` : le dernier avant), en
   *  faisant le tour du document. */
  function hitFrom(at: Pos | null | undefined, back = false): number {
    const n = hits.length;
    if (!at) return back ? n - 1 : 0;
    const past = hits.findIndex((h) => h.idx > at.idx || (h.idx === at.idx && (back ? h.e > at.off : h.s >= at.off)));
    return back ? (past < 0 ? n : past || n) - 1 : Math.max(past, 0);
  }
  /** `to` : aller au premier résultat à partir du curseur, garder celui où
   *  l'on est, ou n'aller à aucun. */
  function runFind(to: "caret" | "keep" | "none") {
    const old = hits[hitK], was = hitsIn;
    hits = [];
    const q = fQ.value;
    if (q && model) {
      const lq = q.toLowerCase();
      for (let k = 0; k < model.paragraphs.length; k++) {
        const text = virtualText(k);
        const lt = text.toLowerCase();
        const fold = lt.length === text.length && lq.length === q.length;
        const hay = fold ? lt : text, needle = fold ? lq : q;
        for (let i = hay.indexOf(needle), at = 0, s = 0; i >= 0; at = i, i = hay.indexOf(needle, i + needle.length)) {
          s += cp(text.slice(at, i));
          hits.push({ idx: k, s, e: s + cp(text.slice(i, i + needle.length)) });
        }
      }
      // En Original, les insertions sont masquées : rien à trouver dedans.
      if (view === "original") hits = hits.filter((h) => {
        let off = 0;
        return model!.paragraphs[h.idx].segments.some((g) => {
          const from = off;
          if (g.rev !== "del" && g.rev !== "moveFrom") off += cp(g.text);
          return off > h.s && from < h.e && g.rev !== "ins" && g.rev !== "moveTo";
        });
      });
    }
    hitsIn = model?.paragraphs || [];
    const from = to === "caret" ? heldSel()?.a : to === "keep" && old ? selFrom(was, hitsIn, { a: { idx: old.idx, off: old.s }, b: { idx: old.idx, off: old.s } }).a : null;
    hitK = hits.length && (from || to === "caret") ? hitFrom(from) : -1;
    if (to === "caret") hitBy = wrote;
    paintFind(to === "caret");
  }
  function paintFind(scroll: boolean) {
    const q = fQ.value;
    fN.textContent = !q ? "" : !hits.length ? "Aucun" : `${hitK < 0 ? "–" : nf(hitK + 1)} sur ${nf(hits.length)}`;
    const cur = hits[hitK] ? rangeAt(hits[hitK].idx, hits[hitK].s, hits[hitK].e) : null;
    if (HL) {
      // Au plus deux mille, autour de celui où l'on est.
      const first = Math.max(0, Math.min((hitK < 0 ? hitFrom(heldSel()?.a) : hitK) - 1000, hits.length - 2000));
      const all = hits.slice(first, first + 2000).map((h) => rangeAt(h.idx, h.s, h.e)).filter(Boolean) as Range[];
      if (all.length) highlights().set("docx-find", makeHighlight(all)); else highlights().delete("docx-find");
      if (cur) highlights().set("docx-findcur", makeHighlight([cur])); else highlights().delete("docx-findcur");
    }
    if (!scroll) return;
    if (cur) { reveal(cur); return; }
    // Rien de trouvé : si elle en est partie, la page revient où l'on écrivait.
    const at = heldSel()?.b, back = at && (rangeAt(at.idx, Math.max(0, at.off - 1), Math.max(1, at.off)) || paraNode(at.idx));
    if (!back) return;
    const r = awake(back instanceof Range ? back.startContainer.parentElement : back) ? back.getBoundingClientRect() : null, v = scroller.getBoundingClientRect();
    if (!r?.height || r.bottom <= v.top || r.top >= v.bottom) reveal(back);
  }
  function openFind() {
    // Déjà dans sa barre : ce qu'on cherche se choisit, prêt à être remplacé.
    if (findOpen() && findEl.contains(document.activeElement)) { fQ.focus(); fQ.select(); return; }
    hideBubble();
    closeMenu();
    const r = (peek ? $("verbar") : fmtbar).getBoundingClientRect();
    findEl.style.top = `${r.bottom + 8}px`;
    findEl.classList.add("show");
    $("btnFind").classList.add("on");
    leaveSel();
    const sel = readSel(), chosen = sel && !collapsed(sel) && sel.a.idx === sel.b.idx ? selectionText(sel) : "";
    if (chosen) fQ.value = chosen;
    fQ.focus();
    fQ.select();
    // Le mot de la dernière fois est encore là : la page ne part pas à sa suite.
    runFind(chosen ? "caret" : "none");
  }
  function closeFind() {
    findEl.classList.remove("show");
    $("btnFind").classList.remove("on");
    hits = [];
    hitK = -1;
    fN.textContent = "";
    if (HL) { highlights().delete("docx-find"); highlights().delete("docx-findcur"); }
  }
  /** Le résultat où l'on est, si l'on n'a pas cliqué dans la page depuis. */
  const hitNow = () => (wrote === hitBy ? hits[hitK] : undefined);
  /** Ferme la recherche et rend le clavier à la page : le passage trouvé est
   *  choisi, ou le curseur est là où l'on écrivait. */
  function leaveFind() {
    const h = hitNow(), to = h ? { a: { idx: h.idx, off: h.s }, b: { idx: h.idx, off: h.e } } : heldSel();
    closeFind();
    if (document.activeElement === paper) return;
    // Le passage trouvé se rend sans la capsule : on ne l'a pas choisi à la main.
    if (h && to) tabbed = spanKey(to);
    backToText(to);
  }
  function stepFind(d: number) {
    if (!hits.length) return;
    // Le premier pas part du curseur, comme celui qui suit un clic dans la page.
    hitK = hitNow() ? (hitK + d + hits.length) % hits.length : hitFrom(heldSel()?.a, d < 0);
    hitBy = wrote;
    paintFind(true);
  }
  const replacement = () => fR.value.replace(/[\r\n]+/g, " ");
  const tracedNote = () => (tracked ? "en suivi" : "sans suivi");
  // Les résultats se relisent au tour du geste : ce qu'on vient de taper ou de
  // remplacer les a déplacés.
  function replaceOne() {
    if (locked()) { status(peek ? "Revenir au document pour remplacer." : "Repasser en Révision pour remplacer."); return; }
    const w = replacement();
    structural(async () => {
      runFind("keep");
      const h = hitNow();
      // Le premier appui montre ce qui sera remplacé.
      if (!h) { stepFind(1); return; }
      const why = lockedAt(h);
      if (why === "field") { status("Ce passage est dans une citation ou un champ : à modifier dans Word.", true); return; }
      if (why === "rev") { status("Ce passage est un déplacement en suivi d'un autre auteur : l'accepter ou le refuser d'abord.", true); return; }
      const ok = await sendOp({ op: "replace_range", paragraph: ref(h.idx), start: h.s, end: h.e, with: w }, () => null);
      if (!ok) return;
      // Le résultat suivant vient après le texte qu'on vient d'écrire.
      const past = h.s + cp(w);
      hitK = hits.length ? hitFrom({ idx: h.idx, off: past }) : -1;
      hitBy = wrote;
      paintFind(true);
    });
  }
  function replaceAll() {
    if (locked()) { status(peek ? "Revenir au document pour remplacer." : "Repasser en Révision pour remplacer."); return; }
    const w = replacement();
    structural(async () => {
      runFind("keep");
      if (!hits.length) return;
      const why = hits.map(lockedAt), free = hits.filter((_, k) => !why[k]);
      const [inField, inRev] = ["field", "rev"].map((w) => why.filter((x) => x === w).length);
      if (!free.length) { status("Tous ces passages sont dans des champs ou des déplacements en suivi d'un autre auteur : rien à remplacer ici.", true); return; }
      const left = [inField ? pl(inField, "laissé dans un champ", "laissés dans des champs") : "", inRev ? pl(inRev, "laissé dans un suivi", "laissés dans des suivis") : ""].filter(Boolean).join(", ");
      // Du dernier au premier dans chaque paragraphe : les positions qui
      // précèdent restent justes.
      const ops = free.slice().sort((a, b) => a.idx - b.idx || b.s - a.s)
        .map((h) => ({ op: "replace_range", paragraph: ref(h.idx), start: h.s, end: h.e, with: w }));
      const ok = await sendOp(ops.length === 1 ? ops[0] : { op: "batch", ops }, () => null);
      if (ok) status(`${pl(free.length, "passage remplacé", "passages remplacés")} ${tracedNote()}${left ? ` · ${left}` : ""}`);
    });
  }
  fQ.addEventListener("input", () => runFind("caret"));
  fQ.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); stepFind(e.shiftKey ? -1 : 1); }
    else if (e.key === "Escape") { e.preventDefault(); leaveFind(); }
  });
  fR.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); if (e.metaKey || e.ctrlKey) replaceAll(); else replaceOne(); }
    else if (e.key === "Escape") { e.preventDefault(); leaveFind(); }
  });
  $("fPrev").innerHTML = ic("up", 14);
  $("fNext").innerHTML = ic("down", 14);
  $("fClose").innerHTML = ic("x", 14);
  $("fMore").innerHTML = ic("right", 14);
  $("fPrev").addEventListener("click", () => stepFind(-1));
  $("fNext").addEventListener("click", () => stepFind(1));
  $("fClose").addEventListener("click", leaveFind);
  $("fMore").addEventListener("click", () => {
    const row = $("fRow2");
    row.hidden = !row.hidden;
    $("fMore").innerHTML = ic(row.hidden ? "right" : "down", 14);
    $("fMore").setAttribute("aria-expanded", String(!row.hidden));
    if (!row.hidden) fR.focus();
  });
  $("fOne").addEventListener("click", replaceOne);
  $("fAll").addEventListener("click", replaceAll);
  $("btnFind").addEventListener("click", () => (findOpen() ? leaveFind() : openFind()));
  document.addEventListener("keydown", (e) => {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && !e.altKey && e.key.toLowerCase() === "f") { e.preventDefault(); openFind(); return; }
    // Avec ou sans Maj, sur les deux systèmes : la touche 8 n'écrit rien d'autre ici.
    if (mod && !e.altKey && e.code === "Digit8") { e.preventDefault(); toggleSigns(); return; }
    if (e.key !== "Escape" || e.defaultPrevented) return;
    if (pop.classList.contains("show")) hidePop();
    else if (bub.classList.contains("show")) hideBubble();
    else if (findOpen()) leaveFind();
    else if (focusKey === "draft") cancelDraft();
    else if (focusKey) { leaveCard(Number(focusKey.slice(1))); focusKey = ""; renderCards(); }
    else if (verOn) versions.escape();
  });

  // ------------------------------------------- tri des suivis et revue au clavier
  // « Trier les suivis » (chantier 4, 2026-11-12) : la marge cède la place au
  // panneau des suivis rangés par nature (règles du moteur, `/docx/triage`).
  // Le mineur s'accepte d'un geste (`/docx/decide-set`, une seule
  // annulation) ; un groupe se revoit au clavier dans une barre flottante :
  // A accepte, R refuse et la page avance au suivant, ↑ ↓ naviguent, Échap
  // ferme. Pendant la revue, la page n'est plus éditable : aucune touche ne
  // part dans le texte.
  type TriItem = { ids: number[]; kind: string; author: string; paragraph?: string; before: string; after: string };
  type TriGroup = { key: string; label: string; minor: boolean; items: TriItem[] };
  type Triage = { revision: string; total: number; groups: TriGroup[] };
  const triEl = $("tri");
  const rbar = $("rbar");
  /** Le tri s'ouvre depuis le menu du compteur ; le focus y revient. */
  const triBtn = $("revMenu") as HTMLButtonElement;
  let triage: Triage | null = null;
  let triOpen = false;
  /** Auteur retenu (« » : tous). */
  let triWho: string | null = null;
  let triLoading = false;
  let triTimer = 0;
  /** Revue en cours : la liste figée au départ, le suivi courant. */
  let rev: { key: string; label: string; list: TriItem[]; k: number } | null = null;
  /** Suivis décidés ici dont la réponse n'est pas encore revenue. */
  const triDone = new Set<number>();
  const TRI_KIND: Record<string, string> = {
    remplacement: "Remplacement", insertion: "Insertion", suppression: "Suppression", "déplacement": "Déplacement",
    "mise en forme": "Mise en forme", paragraphe: "Paragraphe", tableau: "Tableau",
  };
  const TRI_COLOR: Record<string, string> = {
    nombres: "var(--text-muted)", ponctuation: "var(--text-disabled, var(--text-muted))", espaces: "var(--border-strong, var(--border))",
  };

  const liveIds = () => new Set((model?.changes || []).map((c) => c.id));
  const pending = (it: TriItem, ids: Set<number>) => it.ids.some((id) => ids.has(id)) && !it.ids.every((id) => triDone.has(id));
  const mine = (it: TriItem) => !triWho || it.author === triWho;
  function triAuthors(): string[] {
    const seen = new Map<string, number>();
    for (const g of triage?.groups || []) for (const it of g.items) seen.set(it.author, (seen.get(it.author) || 0) + 1);
    return Array.from(seen.entries()).sort((a, b) => b[1] - a[1]).map(([a]) => a);
  }
  /** Fiches encore à revoir d'un groupe (ou des deux mineurs), pour l'auteur retenu. */
  function triItems(key: string): TriItem[] {
    const ids = liveIds();
    const groups = (triage?.groups || []).filter((g) => (key === "mineurs" ? g.minor : g.key === key));
    const list = groups.flatMap((g) => g.items).filter((it) => mine(it) && pending(it, ids));
    if (key !== "mineurs") return list;
    const order = new Map((model?.paragraphs || []).map((p, i) => [p.id, i] as const));
    return list.map((it, n) => ({ it, n })).sort((a, b) => (order.get(a.it.paragraph || "") ?? 1e9) - (order.get(b.it.paragraph || "") ?? 1e9) || a.n - b.n).map((x) => x.it);
  }

  async function loadTri() {
    if (triLoading) return;
    triLoading = true;
    try {
      triage = await api(`/docx/triage?path=${enc(PATH)}`);
      const names = triAuthors();
      if (triWho === null || (triWho && !names.includes(triWho))) {
        const who = reviewer();
        triWho = names.includes(who) ? who : names.length === 1 ? names[0] : "";
      }
    } catch (e: any) {
      status(e.message || String(e), true);
    } finally {
      triLoading = false;
    }
    renderTri();
  }

  const visible = (s: string) => (!s ? "" : /^\s+$/.test(s) ? (/[  ]/.test(s) ? "espace insécable" : "espace") : s);
  function excerpt(it: TriItem): string {
    const q = (s: string) => `« ${esc(clip(oneLine(visible(s)) || visible(s), 80))} »`;
    if (it.kind === "paragraphe") return it.after ? "Paragraphe ajouté" : "Paragraphes fusionnés";
    if (it.kind === "mise en forme") return it.after ? q(it.after) : "Mise en forme";
    if (it.kind === "tableau") { const c = changeMap.get(it.ids[0]), t = it.before || it.after; return `${c ? kindLabel(c) : TRI_KIND.tableau}${t ? ` · ${q(t)}` : ""}`; }
    if (it.before && it.after) return `${q(it.before)} → ${q(it.after)}`;
    if (it.after) return `+ ${q(it.after)}`;
    if (it.before) return `− ${q(it.before)}`;
    return esc(TRI_KIND[it.kind] || it.kind);
  }

  function renderTri() {
    if (!triOpen) return;
    if (!triage) { triEl.innerHTML = `<div class="tri-p"><div class="tri-hd"><h2>Suivis</h2></div><div class="tri-bar"></div></div>`; return; }
    const groups = triage.groups.map((g) => ({ g, n: triItems(g.key).length }));
    const total = groups.reduce((n, x) => n + x.n, 0);
    const minors = groups.filter((x) => x.g.minor).reduce((n, x) => n + x.n, 0);
    const names = triAuthors();
    const title = triWho ? `Suivis de ${esc(firstName(triWho))}` : "Tous les suivis";
    const head = names.length > 1
      ? `<button class="tri-who" id="triWho" aria-haspopup="menu" aria-expanded="false">${title}${ic("down", 12)}</button>`
      : `<h2>${title}</h2>`;
    const lead = triWho || names[0] || "";
    const color = (k: string) => (k === "fond" ? uiColor(lead) : TRI_COLOR[k]);
    const bar = groups.filter((x) => x.n).map((x) => `<i style="width:${(100 * x.n / Math.max(1, total)).toFixed(2)}%;background:${color(x.g.key)}"></i>`).join("");
    const label = groups.map((x) => `${nf(x.n)} ${x.g.label.toLowerCase()}`).join(", ");
    const row = (x: { g: TriGroup; n: number }) =>
      `<button class="tri-g${rev?.key === x.g.key ? " on" : ""}" data-g="${x.g.key}" aria-pressed="${rev?.key === x.g.key}"${x.n ? "" : " disabled"} aria-label="${esc(x.g.label)} : ${nf(x.n)}"><span class="c">${nf(x.n)}</span><span class="t">${esc(x.g.label)}</span></button>`;
    let h = `<div class="tri-p"><div class="tri-hd">${head}<span class="tri-n">${nf(total)} en attente</span><button class="ib tri-x" id="triClose" aria-label="Fermer le tri" data-tooltip="Fermer le tri">${ic("x", 14)}</button></div>
      <div class="tri-bar" role="img" aria-label="Répartition : ${esc(label)}">${bar}</div>
      <div class="tri-gs">${groups.filter((x) => !x.g.minor).map(row).join("")}<div class="tri-sep" role="separator"></div>${groups.filter((x) => x.g.minor).map(row).join("")}</div>
      <div class="tri-ac"><button class="btn" id="triMinor"${minors ? "" : " disabled"}>Accepter les ${nf(minors)} mineurs</button><span class="sp"></span><button class="btn q${rev?.key === "mineurs" ? " on" : ""}" id="triSee"${minors ? "" : " disabled"}>Les voir</button></div></div>`;
    const cur = rev ? rev.list[rev.k] : null;
    if (cur) {
      h += `<div class="cc tri-cur" aria-live="polite"><div class="hd">${avatar(cur.author)}<span class="nm">${esc(firstName(cur.author))}</span><span class="dt">${nf(rev!.k + 1)} sur ${nf(rev!.list.length)}</span></div><p class="tx">${excerpt(cur)}</p></div>`;
    }
    if (triEl.dataset.html !== h) {
      const focused = document.activeElement && triEl.contains(document.activeElement) ? (document.activeElement as HTMLElement).id || (document.activeElement as HTMLElement).dataset.g || "" : "";
      triEl.innerHTML = h;
      triEl.dataset.html = h;
      if (focused) (triEl.querySelector<HTMLElement>(`#${focused}`) || triEl.querySelector<HTMLElement>(`[data-g="${focused}"]`))?.focus({ preventScroll: true });
    }
    placeTri();
  }

  /** Panneau dans la colonne de la marge, barre de revue sous le milieu de la page. */
  function placeTri() {
    if (!triOpen) return;
    const left = scroller.offsetLeft + Math.max(16, scroller.clientWidth - 24 - 312);
    triEl.style.left = `${left}px`;
    if (!rev) return;
    const pr = paper.getBoundingClientRect(), mr = (triEl.parentElement as HTMLElement).getBoundingClientRect(), sr = scroller.getBoundingClientRect();
    const w = rbar.offsetWidth;
    const mid = Math.max(sr.left + 8 + w / 2, Math.min(pr.left + pr.width / 2, sr.right - 8 - w / 2));
    rbar.style.left = `${Math.round(mid - mr.left - w / 2)}px`;
  }
  new ResizeObserver(() => placeTri()).observe(scroller);

  function openTri() {
    closeVersions(true);
    triOpen = true;
    document.body.classList.add("triage");
    triEl.hidden = false;
    hideBubble();
    renderTri();
    layoutCards();
    loadTri();
  }
  function closeTri() {
    closeReview(false);
    triOpen = false;
    document.body.classList.remove("triage");
    triEl.hidden = true;
    triEl.innerHTML = "";
    triEl.dataset.html = "";
    layoutCards();
  }

  function markCurrent() {
    paper.querySelectorAll(".tri-on").forEach((x) => x.classList.remove("tri-on"));
    const it = rev ? rev.list[rev.k] : null;
    if (!it) return null;
    let els: HTMLElement[] = [];
    for (const id of it.ids) els = els.concat(Array.from(paper.querySelectorAll<HTMLElement>(`.ins[data-ch="${id}"],.del[data-ch="${id}"],.d-p[data-ch="${id}"]`)));
    if (!els.length && it.paragraph) {
      const idx = model?.paragraphs.findIndex((p) => p.id === it.paragraph) ?? -1;
      const p = paraNode(idx);
      if (p) els = [p];
    }
    els.forEach((x) => x.classList.add("tri-on"));
    return els[0] || null;
  }

  function renderBar() {
    if (!rev) return;
    const it = rev.list[rev.k];
    if (!it) return;
    const kind = TRI_KIND[it.kind] || it.kind;
    const k = `<kbd aria-hidden="true">`;
    rbar.innerHTML = `<span class="tag">${esc(rev.label)} · <b>${nf(rev.k + 1)}</b> sur <b>${nf(rev.list.length)}</b></span>
      ${avatar(it.author)}<span class="who">${esc(firstName(it.author))} · ${esc(kind)}</span>
      <span class="vs"></span>
      <button class="btn q" data-act="reject" aria-keyshortcuts="R">Refuser ${k}R</kbd></button>
      <button class="btn" data-act="accept" aria-keyshortcuts="A">Accepter ${k}A</kbd></button>
      <span class="vs"></span>
      <button class="key" data-act="prev" aria-label="Suivi précédent" aria-keyshortcuts="ArrowUp">↑</button><button class="key" data-act="next" aria-label="Suivi suivant" aria-keyshortcuts="ArrowDown">↓</button>`;
    rbar.setAttribute("aria-label", `Revue : ${rev.label}, ${rev.k + 1} sur ${rev.list.length}, ${firstName(it.author)}, ${kind}`);
    placeTri();
  }

  /** Va au suivi `k` (ou au prochain encore à revoir dans le sens `dir`). */
  function goTo(k: number, dir = 1, scroll = true) {
    if (!rev) return;
    const ids = liveIds();
    const n = rev.list.length;
    for (let s = 0; s < n; s++) {
      const j = ((k + s * dir) % n + n) % n;
      if (pending(rev.list[j], ids)) {
        rev.k = j;
        renderBar();
        renderTri();
        const el = markCurrent();
        if (scroll) reveal(el);
        return;
      }
    }
    // Tout le groupe est revu.
    const label = rev.label;
    closeReview(true);
    status(`${label} : tout est revu`);
  }

  function startReview(key: string) {
    if (!triage) return;
    const list = triItems(key);
    if (!list.length) return;
    const g = triage.groups.find((x) => x.key === key);
    hideBubble();
    rev = { key, label: g ? g.label : "Mineurs", list, k: 0 };
    document.body.classList.add("reviewing");
    rbar.hidden = false;
    // Plus d'édition pendant la revue : A et R ne s'écrivent jamais dans la page.
    paper.contentEditable = "false";
    getSelection()?.removeAllRanges();
    goTo(0);
    rbar.focus({ preventScroll: true });
  }

  function closeReview(refocus: boolean) {
    if (!rev) return;
    const key = rev.key;
    rev = null;
    document.body.classList.remove("reviewing");
    rbar.hidden = true;
    rbar.innerHTML = "";
    paper.querySelectorAll(".tri-on").forEach((x) => x.classList.remove("tri-on"));
    paper.contentEditable = locked() ? "false" : "true";
    renderTri();
    if (refocus) (triEl.querySelector<HTMLElement>(key === "mineurs" ? "#triSee" : `[data-g="${key}"]`) || triBtn).focus({ preventScroll: true });
  }

  function reviewAct(act: "accept" | "reject") {
    if (!rev) return;
    const it = rev.list[rev.k];
    if (!it || it.ids.some((id) => deciding.has(id))) return;
    // La page avance tout de suite ; la décision suit dans la file des
    // retouches. Refusée par le serveur, le suivi redevient à revoir.
    it.ids.forEach((id) => { triDone.add(id); deciding.add(id); });
    hideBubble();
    structural(async () => {
      try {
        const ops = it.ids.map((id) => ({ op: act, id }));
        const ok = await sendOp(ops.length === 1 ? ops[0] : { op: "batch", ops });
        if (!ok) { it.ids.forEach((id) => triDone.delete(id)); renderTri(); }
      } finally { it.ids.forEach((id) => deciding.delete(id)); }
    });
    goTo(rev.k + 1);
  }

  function decideSet(ids: number[], decision: "accept" | "reject", note: string) {
    if (!ids.length || !model) return;
    ids.forEach((id) => triDone.add(id));
    renderTri();
    structural(() => enqueue(async () => {
      saving(1);
      try {
        const r = await api("/docx/decide-set", { path: PATH, revision: model!.revision, ids, decision, author });
        applyModel(r.model, "keep");
        const left: number = r.result?.skipped?.length || 0;
        status(left ? `${note} ; ${pl(left, "laissé", "laissés")} : à traiter dans Word` : note);
      } catch (e: any) {
        failures++;
        ids.forEach((id) => triDone.delete(id));
        if (e.status === 409) {
          try { applyModel(await api(`/docx/model?path=${enc(PATH)}`), "keep"); } catch { /* le message reste */ }
          status("Le document a changé entre-temps : refais le geste sur la version à jour.", true);
        } else status(e.message || String(e), true);
        renderTri();
      } finally {
        saving(-1);
      }
    }));
  }

  triEl.addEventListener("mousedown", (e) => { if ((e.target as HTMLElement).closest("button")) e.preventDefault(); });
  triEl.addEventListener("click", (e) => {
    const t = e.target as HTMLElement;
    const g = t.closest<HTMLElement>(".tri-g");
    if (g && !(g as HTMLButtonElement).disabled) { startReview(g.dataset.g!); return; }
    if (t.closest("#triClose")) { closeTri(); triBtn.focus({ preventScroll: true }); return; }
    if (t.closest("#triSee")) { startReview("mineurs"); return; }
    if (t.closest("#triMinor")) {
      const ids = triItems("mineurs").flatMap((it) => it.ids);
      const n = triItems("mineurs").length;
      closeReview(false);
      decideSet(ids, "accept", `${pl(n, "suivi mineur accepté", "suivis mineurs acceptés")}`);
      return;
    }
    const who = t.closest<HTMLElement>("#triWho");
    if (who) {
      const items: Item[] = [{ label: "Tous les auteurs", on: triWho === "", run: () => { triWho = ""; closeReview(false); renderTri(); } }];
      for (const a of triAuthors()) items.push({ label: a, on: triWho === a, run: () => { triWho = a; closeReview(false); renderTri(); } });
      showMenu(who, items);
    }
  });
  rbar.addEventListener("mousedown", (e) => { if ((e.target as HTMLElement).closest("button")) e.preventDefault(); });
  rbar.addEventListener("click", (e) => {
    const act = (e.target as HTMLElement).closest<HTMLElement>("[data-act]")?.dataset.act;
    if (act === "accept" || act === "reject") reviewAct(act);
    else if (act === "next" && rev) goTo(rev.k + 1, 1);
    else if (act === "prev" && rev) goTo(rev.k - 1, -1);
  });
  // Pendant la revue, A, R, ↑, ↓ et Échap lui appartiennent, où que soit le
  // focus (sauf dans un champ de saisie ou un menu ouvert).
  document.addEventListener("keydown", (e) => {
    if (!rev || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
    const t = e.target as HTMLElement | null;
    if (t && t.closest("input, textarea, .menu, .pop, #find") && t !== rbar) return;
    if (document.querySelector(".menu.show")) return;
    const k = e.key;
    if (k === "a" || k === "A") reviewAct("accept");
    else if (k === "r" || k === "R") reviewAct("reject");
    else if (k === "ArrowDown") goTo(rev.k + 1, 1);
    else if (k === "ArrowUp") goTo(rev.k - 1, -1);
    else if (k === "Escape") closeReview(true);
    else return;
    e.preventDefault();
    e.stopPropagation();
  }, true);
  window.addEventListener("resize", () => placeTri());

  /** Après chaque modèle reçu : décisions confirmées, nouveaux suivis venus
   *  d'ailleurs (Word, l'agent) relus, passage courant remis en évidence. */
  function triSync() {
    if (!triOpen || !model) return;
    const ids = liveIds();
    for (const id of Array.from(triDone)) if (!ids.has(id)) triDone.delete(id);
    if (triage) {
      const known = new Set(triage.groups.flatMap((g) => g.items.flatMap((it) => it.ids)));
      if (model.changes.some((c) => !known.has(c.id))) {
        clearTimeout(triTimer);
        triTimer = window.setTimeout(loadTri, 300);
      }
    }
    renderTri();
    if (rev) { renderBar(); markCurrent(); }
  }

  // ------------------------------------------------- versions du document
  // Le panneau Versions (docx_versions.ts) tient la liste, à droite, dans la
  // colonne de la marge. Ici : une version d'avant prend la place du document,
  // dessinée comme lui, ses changements en suivi, sans rien à y écrire ; puis
  // le document revient, avec sa place, sa sélection et le commentaire commencé.
  type DocxState = import("./docx_versions").DocxState;
  type DocxShow = import("./docx_versions").DocxShow;
  type Peek = {
    /** Le document tel qu'on l'a laissé, et tel que le serveur l'a rendu depuis. */
    live: Model; next: Model | null;
    at: Place | null; sel: Sel | null;
    view: View; nav: NavMode; cur: number; focus: string;
    /** Commentaire en cours, et ce qui y est déjà écrit. */
    draft: Span | null; note: string;
    marks: Record<string, string>; unread: Set<number>; ribbons: Map<number, string>; last: number | null;
  };
  const verEl = $("ver"), verBar = $("verbar"), verBtn = $("btnVer");

  /** Attend que tout ce qui est écrit soit enregistré : une version prend la
   *  place d'un document au repos, et une copie comprend ce qu'on vient de taper. */
  async function quiet(end = performance.now() + 4000): Promise<void> {
    // Une équation mal écrite n'arrête pas : elle va dans le presse-papiers.
    if (!Equation.finish("away")) Equation.finish("away");
    pushEnd();
    await ship();
    if (!pend.length && !inflight && !structBusy && !composing && !backlog.length) return;
    if (performance.now() > end) throw new Error("des retouches ne sont pas encore enregistrées, réessaie dans un instant");
    await new Promise((r) => setTimeout(r, 20));
    return quiet(end);
  }
  /** Dernière version demandée : une réponse en retard ne remplace rien. */
  let peekTurn = 0;
  /** Montre une version à la place du document ; rend ce qui est montré, ou
   *  null si une autre demande est passée devant. */
  async function showVersion(state: DocxState, show: DocxShow, step: boolean): Promise<DocxShow | null> {
    const turn = ++peekTurn;
    const rest = async () => { if (!peek) await quiet(); };
    await rest();
    // Sans `api`, qui y verrait un nouvel état du document.
    const res = await fetch(`/docx/versions/model?path=${enc(PATH)}&rev=${enc(state.rev)}&at=${enc(state.at)}&show=${show}${step ? "&step=true" : ""}`);
    if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || `erreur ${res.status}`);
    const got: Model & { show: DocxShow } = await res.json();
    if (turn !== peekTurn) return null;
    if (hasMath(got)) await loadKatex();
    await rest();
    if (turn !== peekTurn) return null;
    // La page allait à un changement de la version d'avant : elle s'arrête.
    endGlide();
    if (!peek) enterPeek();
    drawModel(normalize({ ...got, mtime: 0, openInWord: peek!.live.openInWord }), null, true);
    flushLines();
    if (got.show !== "whole") meetChange();
    updateNav();
    return got.show;
  }
  /** Le document laisse la page à une version : ce qu'on y faisait attend. */
  function enterPeek() {
    flushLines();
    const ta = cardsEl.querySelector<HTMLTextAreaElement>('[data-key="draft"] textarea'), sel = heldSel();
    peek = {
      live: model!, next: null, at: onScreen() ? gaze(sel) : null, sel, view, nav: navMode, cur: curCh, focus: focusKey,
      draft, note: ta?.value || "", marks: agentMarks, unread, ribbons, last: lastOpened,
    };
    putAway();
    place = peek.at && { ...peek.at };
    draft = lastOpened = null;
    focusKey = "";
    navMode = "ch";
    curCh = -1;
    unread = new Set();
    ribbons = new Map();
    document.body.classList.add("ver-past");
    getSelection()?.removeAllRanges();
    if (document.activeElement === paper) paper.blur();
    paper.contentEditable = "false";
    figClear();
    // La règle dit la page de la version, sans les retraits ni la cellule du curseur.
    rulerFace = {};
    if (view !== "revue") { dressView("revue"); scheduleLines(); }
  }
  /** Ferme ce qui flotte au-dessus de la page : son passage s'en va. */
  function putAway() {
    closeMenu();
    hidePop(false);
    hideBubble();
    hideSelbar();
    leaveNote(false);
    bubbar.classList.remove("show");
  }
  /** Le premier changement à l'écran devient le courant ; s'il n'y en a pas,
   *  la page va au premier de tous. */
  function meetChange() {
    const v = scroller.getBoundingClientRect(), end = v.top + scroller.clientHeight, order = changeOrder(), w = where();
    const seen = order.find(({ id }) => {
      const p = paraNode(w.ch.get(id)?.idx ?? -1);
      const r = p && awake(p) ? changeNode(id)?.getBoundingClientRect() : null;
      return !!r && r.height > 0 && r.top < end - 16 && r.bottom > v.top + 16;
    });
    if (seen) setCurCh(seen.id);
    else if (order.length) goCh(order[0].id);
  }
  /** Le document revient : sur le passage qu'on regarde, ou là où on l'avait
   *  laissé ; avec ce que Word ou l'agent y ont écrit pendant ce temps. */
  function leavePeek(to: import("./docx_versions").DocxReturn) {
    peekTurn++;
    const p = peek;
    if (!p) return;
    putAway();
    flushLines();
    endGlide();
    if (to === "here") holdPlace();
    else place = p.at && { ...p.at, from: undefined };
    peek = null;
    ({ draft, ribbons, unread } = p);
    agentMarks = p.marks;
    lastOpened = p.last;
    focusKey = p.focus;
    navMode = p.nav;
    curCh = p.cur;
    document.body.classList.remove("ver-past");
    if (view !== p.view) { dressView(p.view); scheduleLines(); }
    paper.contentEditable = locked() ? "false" : "true";
    const now = p.next ? normalize(p.next) : p.live;
    drawModel(now, null, true);
    updateNav();
    const ta = p.note ? cardsEl.querySelector<HTMLTextAreaElement>('[data-key="draft"] textarea') : null;
    if (ta) { ta.value = p.note; fitInput(ta); }
    // La barre était cachée : ce qui y tient n'a pas pu se mesurer.
    responsive();
    figQueue();
    flushLines();
    if (to !== "here" && p.at?.idx === null) nudge(-scroller.scrollTop);
    const sel = p.sel && selFrom(p.live.paragraphs, now.paragraphs, p.sel);
    if (to === "type") backToText(sel);
    if (sel) aimRuler(sel, common(sel));
  }
  /** Remet le document dans un état d'avant : une retouche de plus, que ⌘Z annule. */
  function restoreVersion(state: DocxState): Promise<boolean> {
    const put = async (): Promise<string> => {
      const { revision } = peek ? peek.next ?? peek.live : model!;
      const r = await api("/docx/versions/restore", { path: PATH, revision, rev: state.rev, at: state.at, author });
      applyModel(r.model, "keep", true);
      return r.label;
    };
    return enqueue(async () => {
      saving(1);
      let done = "";
      try {
        done = await put().catch(async (e) => {
          // Word ou l'agent a écrit entre-temps : son état est gardé, on part de lui.
          if (e.status !== 409) throw e;
          applyModel(await api(`/docx/model?path=${enc(PATH)}`), "keep", true);
          return put();
        });
        leavePeek("here");
      } catch (e: any) {
        failures++;
        status(`Restauration impossible : ${e.message}`, true);
      } finally {
        saving(-1);
      }
      if (!done) return false;
      toast(`${done.charAt(0).toUpperCase()}${done.slice(1)}`, false, 6000, { label: "Annuler", kbd: keys("⌘Z"), run: () => void undo(false) });
      return true;
    });
  }

  const versions = AtelierDocxVersions.create({
    panel: verEl, bar: verBar, me: () => author, color: uiColor, icon: ic,
    list: async (limit) => { await ship(); return api(`/docx/versions?path=${enc(PATH)}&limit=${limit}`); },
    steps: async ({ rev, at }) => (await api(`/docx/versions/steps?path=${enc(PATH)}&rev=${enc(rev)}&at=${enc(at)}`)).steps,
    show: showVersion,
    leave: leavePeek,
    name: async (state, name) => { await ship(); await api("/docx/versions/name", { path: PATH, ...state, name }); },
    restore: restoreVersion,
    copy: (state) => copyAside("past", state),
    menu: (trigger, items) => showMenu(trigger, items, true),
    walk: step,
    tell: status,
    close: () => closeVersions(),
  });
  function showVerBtn() {
    verBtn.classList.toggle("on", verOn);
    verBtn.setAttribute("aria-pressed", String(verOn));
  }
  /** `focus` : le clavier entre dans la liste ; sinon il reste où il est. */
  function openVersions(focus: boolean) {
    if (!model || (paneWait && !verOn)) return;
    leaveSel();
    if (!verOn) {
      settleStretch();
      closeMenu();
      if (triOpen) closeTri();
      verOn = true;
      const b = document.body.classList;
      b.add("ver-on");
      showVerBtn();
      // Comme la marge : la page garde sa taille, et l'app élargit s'il le faut,
      // mais de tout ou de rien : la liste se passe d'une part (elle va dessous).
      const base = zoom !== null ? clamp(ptPx, PT * 0.75, PT * 1.2) : Math.max(ptPx, PT * 0.75), need = lacking(base);
      if (need > 0 && parent !== window) {
        // Rien ne bouge avant la réponse, ou le premier pas du volet qui s'élargit.
        b.add("ver-wait");
        document.body.style.setProperty("--ver-w", `${innerWidth}px`);
        holdPt = zoom === null ? base : ptPx;
        if (!reduced()) b.add("lane-in");
        askPane("widen", need, true);
      } else layoutCards();
    }
    void versions.open(focus);
  }
  /** `keep` : une autre colonne prend sa place, et la largeur que l'app a donnée. */
  function closeVersions(keep = false) {
    if (!verOn || (paneWait && !keep)) return;
    settleStretch();
    const held = [verEl, verBar].some((el) => el.contains(document.activeElement)), away = !!peek;
    const b = document.body.classList;
    // Le volet se resserre sur la liste ; la page, elle, ne bouge pas.
    if (verWide && !keep && parent !== window) { widened = false; holdPt = ptPx; b.add("ver-out"); askPane("restore", 0); }
    verOn = verWide = false;
    b.remove("ver-on", "ver-under", "ver-wait");
    showVerBtn();
    versions.closed();
    if (away) leavePeek(keep ? "back" : "type"); else layoutCards();
    if (held && !keep && document.activeElement !== paper && !backToText(heldSel())) (verBtn.offsetWidth ? verBtn : $("btnOver")).focus({ preventScroll: true });
  }
  verBtn.addEventListener("click", () => (verOn ? closeVersions() : openVersions(keyboardLast)));
  // Écrire devant une version : la page n'a pas le clavier, mais on dit pourquoi.
  document.addEventListener("keydown", (e) => {
    const t = e.target as Element | null;
    if (!peek || openMenu || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
    if (t && t !== document.body && t !== document.documentElement) return;
    if (/^(Enter|Backspace|Delete)$/.test(e.key) || (e.key !== " " && [...e.key].length === 1)) refuse();
  });

  // ------------------------------------------------- relecture du disque
  /** Ce que l'agent a posé pour les fiches : brouillons, vérifications finies. */
  function pollCards(s: { drafts?: Record<string, AgentDraft>; checks?: Record<string, number> }) {
    const sig = JSON.stringify(s.drafts || {});
    if (sig !== agentDraftsSig) { agentDraftsSig = sig; takeAgentDrafts(s.drafts || {}); }
    // L'agent a fini une vérification (atelier_docx checked).
    const done = s.checks || {};
    let ended = false;
    for (const [id, st] of checking) {
      const at = done[String(id)];
      if (!st.done && typeof at === "number" && at >= st.at - 1000) { st.done = Date.now(); ended = true; }
    }
    if (ended) renderCards();
    for (const [id, since] of asking) {
      if (Date.now() - since > ASK_TIMEOUT_MS) { asking.delete(id); renderCards(); status("Aucun brouillon reçu : voir la réponse dans le chat", true); }
    }
  }
  // Une seule lecture en vol, même si le disque met plus de 1,5 s à
  // répondre. Aucun réveil périodique dans un onglet masqué. Les écritures
  // et les demandes de fermeture ont leur propre file et restent actives.
  let pollTimer: number | undefined;
  let reading: AbortController | null = null;
  function schedulePoll(delay = POLL_MS) {
    if (!model || document.hidden || reading || pollTimer !== undefined) return;
    pollTimer = window.setTimeout(() => {
      pollTimer = undefined;
      void poll().finally(() => schedulePoll());
    }, delay);
  }
  function pausePoll() {
    clearTimeout(pollTimer);
    pollTimer = undefined;
    reading?.abort();
    reading = null;
  }
  async function poll() {
    // Une équation en composition suit sa phrase lors de la relecture.
    // Elle empêche la fermeture et l’acquittement du document, pas la
    // réception d’une modification concurrente du reste de la page.
    if (document.hidden || !model || reading || hasPendingOps() || stretch) return;
    const read = new AbortController();
    reading = read;
    const timeout = window.setTimeout(() => read.abort(), 30_000);
    try {
      // Une retouche peut commencer et finir pendant la lecture. Même si
      // la file est à nouveau vide, le document d’alors ne fait plus foi.
      const here = () => (peek ? peek.next ?? peek.live : model!);
      const turn = generation, seen = here(), warning = saveWarning;
      const current = () => !read.signal.aborted && !document.hidden
        && turn === generation && here() === seen && warning === saveWarning && !hasPendingOps();
      const s = await api(`/docx/stat?path=${enc(PATH)}`, undefined, current, read.signal);
      if (!current()) return;
      if (!peek) pollCards(s);
      if (typeof s.saveError === "string" && s.saveError && s.saveError !== saveWarning) {
        // La séance peut échouer après la réponse à la frappe. Prévenir
        // aussitôt, sans acquitter l’erreur à la place de l’utilisateur.
        changedWord();
        statWarning = true;
        saveWarning = s.saveError;
        status(SAVED);
        toast(saveWarning, true, 9000);
        return;
      }
      if (s.revision === seen.revision && s.pending === 0 && s.saveError === null) {
        const changed = statWarning || !!journalRevision;
        journalRevision = "";
        if (statWarning) { statWarning = false; saveWarning = ""; }
        if (changed) status(SAVED);
        if (wordDirty && !hasWork() && !recovery && !saveWarning && !unsentComments()) setWordDirty(false);
      }
      // La liste des versions suit ce qui est enregistré, pas chaque frappe.
      if (verOn && !(s.pending > 0)) versions.saved(typeof s.revision === "string" ? s.revision : here().revision);
      // En séance, le serveur donne sa révision : le fichier réécrit d'un
      // coup (nouvelle date) n'est pas un document changé.
      if ((typeof s.revision === "string" ? s.revision === here().revision : s.mtime === here().mtime) && s.openInWord === here().openInWord) return;
      const fresh: Model | null = await api(`/docx/model?path=${enc(PATH)}`, undefined, current, read.signal);
      if (!fresh || !current()) return;
      const now = here();
      if (fresh.revision === now.revision) { now.mtime = fresh.mtime; now.openInWord = fresh.openInWord; if (!peek) notice.classList.toggle("show", fresh.openInWord); return; }
      applyModel(fresh, "keep", true);
      if (!peek && !saveWarning) status("Document relu : modifié par l'agent ou par Word");
    } catch { /* fichier momentanément remplacé : on réessaie */ }
    finally {
      clearTimeout(timeout);
      if (reading === read) reading = null;
    }
  }

  // ------------------------------------------------------------- départ
  /** Amène le paragraphe `idx` en haut de la vue, une fois la page posée ;
   * une seconde fois si la mise en page l'a déplacé et que rien n'a bougé. */
  function revealPara(idx: number) {
    let at = -1;
    const go = () => {
      flushLines();
      const el = paraNode(idx);
      if (!el || (at >= 0 && scroller.scrollTop !== at)) return;
      attend(el);
      scroller.scrollBy({ top: el.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 32 });
      wakeNear();
      at = scroller.scrollTop;
    };
    requestAnimationFrame(() => requestAnimationFrame(go));
    setTimeout(go, 500);
  }
  async function boot() {
    if (!PATH) { paper.innerHTML = '<div class="loading">Aucun document indiqué.</div>'; return; }
    document.title = NAME;
    try {
      const [prefs, m] = await Promise.all([api("/docx/prefs").catch(() => ({})), api(`/docx/model?path=${enc(PATH)}`)]);
      setPage(prefs.page || "blanche", false);
      if (prefs.author) author = prefs.author;
      else {
        // Le nom que Word a déjà inscrit dans ce document, s'il ressemble à
        // celui du Mac ; sinon celui du Mac.
        const sys: string = prefs.systemAuthor || "Moi";
        const first = sys.split(/\s+/)[0].toLowerCase();
        const known = (m as Model).authors.find((a) => !AGENT.test(a.name) && a.name.toLowerCase().startsWith(first));
        author = known ? known.name : sys;
      }
      // Équations : KaTeX et ses polices avant la première coupe en pages.
      if (hasMath(m as Model)) await loadKatex();
      applyModel(m);
      // `line=13` : arriver sur le paragraphe p13 (lien d'un commentaire
      // dans le bilan que l'agent fait au chat).
      const goto = Number.parseInt(Q.get("line") || "", 10);
      if (Number.isInteger(goto) && goto >= 0) revealPara(goto);
      live?.schedule();
      status("Enregistré dans le .docx");
      schedulePoll();
    } catch (e: any) {
      paper.innerHTML = `<div class="loading">Ce document ne s'ouvre pas ici : ${esc(e.message || String(e))}</div>`;
    }
  }
  // « Le chat sait ce que tu regardes » (2026-11-09) : fichier, paragraphe
  // du curseur et commentaires ouverts, publiés à l'app hôte comme les
  // éditeurs (`atelier-live-context`). Jamais le texte sélectionné.
  const liveCore = W.AtelierStudioCore;
  const live = W.__atelierPost && liveCore?.createLiveContextPublisher ? liveCore.createLiveContextPublisher({
    build: () => {
      const m = peek ? peek.next ?? peek.live : model;
      if (!m || !PATH.startsWith("/")) return null;
      const sel = peek ? null : readSel();
      const inPaper = !!sel && paper.contains(getSelection()?.anchorNode ?? null);
      const open = m.comments.filter((c) => !c.done && (c.parent === undefined || c.parent === null) && c.text.trim());
      const comments = open.slice(0, 10).map((c) => ({ text: c.text.slice(0, 600), ...(c.quote ? { quote: (m === model ? about(c) : c.quote).slice(0, 300) } : {}) }));
      return {
        path: PATH, name: NAME, kind: "docx",
        ...(inPaper && sel ? { paragraph: sel.a.idx + 1 } : {}),
        ...(comments.length ? { comments } : {}),
        // Seulement les 10 premières partent : le chat doit savoir combien il y en a.
        ...(open.length > comments.length ? { commentsTotal: open.length } : {}),
      };
    },
    postToHost: (payload) => W.__atelierPost!(payload),
    timers: window,
  }) : null;
  if (live) {
    liveCore!.onTabActivated?.(window, () => live.repost());
    document.addEventListener("selectionchange", () => live.schedule());
  }

  /** La fermeture de l’onglet et la sortie de l’app attendent cet accusé.
   *  Une erreur de séance n’est acquittée que si elle a déjà été affichée. */
  async function confirmSave(): Promise<{ ok: boolean; status?: number }> {
    // Un fichier que le panneau n’a jamais pu ouvrir n’a aucun geste à sauver.
    if (!model && !wordDirty) return { ok: true };
    const before = failures;
    try {
      await quiet();
      if (recovery || failures !== before) return { ok: false };
      const comments = unsentComments();
      if (comments) {
        // Une nouvelle saisie invalide cet acquittement. Jusqu’au clic
        // explicite dans le panneau de récupération, il bloque toute sortie.
        recoveredComments = comments;
        rescue([comments], "Des commentaires restent à envoyer. Copiez-les avant de fermer ou revenez les terminer.", false);
        return { ok: false };
      }
      const turn = generation;
      const result = await api("/docx/flush", { path: PATH, ackError: ackError || undefined });
      if (result?.ok !== true || result.pending !== 0) throw new Error("Des retouches attendent encore d’être enregistrées.");
      if (turn !== generation || hasWork() || recovery || failures !== before) return { ok: false };
      if ((journalRevision && !result.revision)
        || (result.revision && model && result.revision !== (peek ? peek.next ?? peek.live : real()).revision)) {
        const current = () => turn === generation && !hasWork();
        const fresh = await api(`/docx/model?path=${enc(PATH)}`, undefined, current);
        if (fresh && current()) applyModel(fresh, "keep", true);
        throw new Error("Le document a changé. Vérifiez la nouvelle version avant de fermer.");
      }
      statWarning = false;
      journalRevision = ackError = saveWarning = "";
      setWordDirty(false);
      status(SAVED);
      watchFlush = true;
      return { ok: true };
    } catch (e: any) {
      setWordDirty(true);
      statWarning = false;
      saveWarning = e.message || String(e);
      if (e.status === 409) ackError = saveWarning;
      status(SAVED);
      toast(saveWarning, true, 9000);
      return { ok: false, status: e.status };
    }
  }
  const announceEditor = () => {
    if (PATH && window.parent !== window) W.__atelierPost?.({ type: "atelier-editor-ready", path: PATH });
  };
  window.addEventListener("message", (event) => {
    if (event.source !== window.parent || window.parent === window) return;
    const { type, requestId } = event.data ?? {};
    if (type === "atelier-query-editor") return announceEditor();
    if (type !== "atelier-flush-draft" && type !== "atelier-save-document") return;
    const answer = type === "atelier-flush-draft" ? "atelier-draft-flushed" : "atelier-document-saved";
    void confirmSave().then((result) => W.__atelierPost?.({ type: answer, path: PATH, requestId, ...result }));
  });
  announceEditor();
  window.addEventListener("beforeunload", (event) => {
    if (window !== window.top || !(hasWork() || recovery || saveWarning || unsentComments())) return;
    event.preventDefault();
    event.returnValue = "";
  });
  window.addEventListener("pagehide", (event) => {
    pausePoll();
    if (event.persisted) void ship().then(flushSession);
    else { flushOnExit(); flushSession(); }
  });
  window.addEventListener("pageshow", (event) => { if (event.persisted) schedulePoll(0); });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      pausePoll();
      void ship().then(flushSession);
    } else schedulePoll(0);
  });
  window.addEventListener("blur", flushSession);
  boot();
})();
