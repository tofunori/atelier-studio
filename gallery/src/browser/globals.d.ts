/** Public contracts for scripts loaded by the gallery HTML pages. */
export {};
declare global {
  var __atelierTooltip: import('./atelier_tooltip').AtelierTooltipApi;
  var __atelierKeys: (text: string) => string;
  var AtelierCsv: import('./csv_table').AtelierCsvApi;
  var AtelierDocxCaret: import('./docx_caret').DocxCaretApi;
  var AtelierDocxTabs: import('./docx_tabs').DocxTabsApi;
  var AtelierDocxMarks: import('./docx_marks').DocxMarksApi;
  var AtelierDocxSpacing: import('./docx_spacing').DocxSpacingApi;
  var AtelierDocxWrap: import('./docx_wrap').DocxWrapApi;
  var AtelierDocxModel: import('./docx_model').DocxModelApi;
  var AtelierDocxPages: import('./docx_pages').DocxPagesApi;
  var AtelierDocxTables: import('./docx_tables').DocxTablesApi;
  var AtelierDocxTableUi: import('./docx_table_ui').DocxTableUiApi;
  var AtelierDocxCarry: import('./docx_carry').DocxCarryApi;
  var AtelierDocxNest: import('./docx_nest').DocxNestApi;
  var AtelierDocxTableMouse: import('./docx_table_mouse').DocxTableMouseApi;
  var AtelierDocxPictures: import('./docx_pictures').DocxPicturesApi;
  var AtelierDocxVersions: import('./docx_versions').DocxVersionsApi;
  var AtelierDocxRuler: import('./docx_ruler').DocxRulerApi;
  var AtelierDocxMath: import('./docx_math').DocxMathApi;
  var AtelierDocxEquation: import('./docx_equation').DocxEquationApi;
  var AtelierDocxCaptions: import('./docx_captions').DocxCaptionsApi;
  var AtelierDocxReferences: import('./docx_references').DocxReferencesApi;
  var AtelierDocxPage: import('./docx_page').DocxPageApi;
  var AtelierDocxToc: import('./docx_toc').DocxTocApi;
  var AtelierPdfAnnotSearch: import('./pdf_annot_search').AtelierPdfAnnotSearchApi;
  var AtelierPdfColumn: import('./pdf_column').AtelierPdfColumnApi;
  var AtelierPdfFigures: import('./pdf_figures').AtelierPdfFiguresApi;
  var AtelierPdfFind: import('./pdf_find').AtelierPdfFindApi;
  var AtelierPdfLinks: import('./pdf_links').AtelierPdfLinksApi;
  var AtelierPdfCard: import('./pdf_card').AtelierPdfCardApi;
  var AtelierPdfMarks: import('./pdf_marks').AtelierPdfMarksApi;
  var AtelierPdfMenu: import('./pdf_menu').AtelierPdfMenuApi;
  var AtelierPdfNav: import('./pdf_nav').AtelierPdfNavApi;
  var AtelierPdfOutline: import('./pdf_outline').AtelierPdfOutlineApi;
  var AtelierPdfRefs: import('./pdf_refs').AtelierPdfRefsApi;
  var AtelierPdfPage: import('./pdf_page').AtelierPdfPageApi;
  var AtelierPdfPane: import('./pdf_pane').AtelierPdfPaneApi;
  var AtelierPdfPaneList: import('./pdf_pane_list').AtelierPdfPaneListApi;
  var AtelierPdfPassage: import('./pdf_passage').AtelierPdfPassageApi;
  var AtelierPdfReading: import('./pdf_reading').AtelierPdfReadingApi;
  var AtelierPdfSelection: import('./pdf_selection').AtelierPdfSelectionApi;
  var AtelierPdfRuntime: import('./pdf_runtime').AtelierPdfRuntimeApi;
  var AtelierPdfTools: import('./pdf_tools').AtelierPdfToolsApi;
  var AtelierPdfText: import('./pdf_text').AtelierPdfTextApi;
  var AtelierPdfThumbs: import('./pdf_thumbs').AtelierPdfThumbsApi;
  var AtelierPdfUndo: import('./pdf_undo').AtelierPdfUndoApi;
  var AtelierPdfView: import('./pdf_view').AtelierPdfViewApi;
  var AtelierPdfZoom: import('./pdf_zoom').AtelierPdfZoomApi;
  var FigureAnnotationGeometry: import('./figure_annotation_geometry').FigureAnnotationGeometryApi;
  var AtelierSvgSanitize: import('./svg_sanitize').SvgSanitizeApi;
  var AtelierSvgLayer: import('./svg_layer').SvgLayerApi;
  var AtelierGalleryCommands: import('./gallery_commands').AtelierGalleryCommandsApi;
  var __atelierPost: import('./annot_kit').__atelierPostApi;
  var AnnotKit: import('./annot_kit').AnnotKitApi;
  var SelPill: import('./sel_pill').SelPillApi;
  var AtelierConflictGuard: import('./editor_conflict').AtelierConflictGuardApi;
  var DiffVersions: import('./diff_versions').DiffVersionsApi;
  var lbSetZoom: import('./pages/gallery_template_1').PageGlobals['lbSetZoom'];
  var lbZoomLevel: import('./pages/gallery_template_1').PageGlobals['lbZoomLevel'];
  var lbList: import('./pages/gallery_template_1').PageGlobals['lbList'];
  var lbShow: import('./pages/gallery_template_1').PageGlobals['lbShow'];
  var lb: import('./pages/gallery_template_1').PageGlobals['lb'];
  var lbHistory: import('./pages/gallery_template_1').PageGlobals['lbHistory'];
  var lbIdx: import('./pages/gallery_template_1').PageGlobals['lbIdx'];
  var lbVersionReady: import('./pages/gallery_template_1').PageGlobals['lbVersionReady'];
  var lbVersionNavigate: import('./pages/gallery_template_1').PageGlobals['lbVersionNavigate'];
  var lbVersionsPoll: import('./pages/gallery_template_1').PageGlobals['lbVersionsPoll'];
  var figureGroups: import('./pages/gallery_template_1').PageGlobals['figureGroups'];
  var lbVersionGo: import('./pages/gallery_template_1').PageGlobals['lbVersionGo'];
  var lbCompareSlide: import('./pages/gallery_template_1').PageGlobals['lbCompareSlide'];
  var lbcDragging: import('./pages/gallery_template_1').PageGlobals['lbcDragging'];
  var lbAttachDisplayed: import('./pages/gallery_template_1').PageGlobals['lbAttachDisplayed'];
  var annotToggle: import('./pages/gallery_template_1').PageGlobals['annotToggle'];
  var annotRedraw: import('./pages/gallery_template_1').PageGlobals['annotRedraw'];
  var annotGuard: import('./pages/gallery_template_1').PageGlobals['annotGuard'];
  var annotAskNote: import('./pages/gallery_template_1').PageGlobals['annotAskNote'];
  var annotRemember: import('./pages/gallery_template_1').PageGlobals['annotRemember'];
  var annotStrokes: import('./pages/gallery_template_1').PageGlobals['annotStrokes'];
  var annotBusy: boolean;
  var annotCur: import('./pages/gallery_template_1').PageGlobals['annotCur'];
  var annotDrag: import('./pages/gallery_template_1').PageGlobals['annotDrag'];
  var annotSelected: import('./pages/gallery_template_1').PageGlobals['annotSelected'];
  var annotEditing: import('./pages/gallery_template_1').PageGlobals['annotEditing'];
  var annotHover: import('./pages/gallery_template_1').PageGlobals['annotHover'];
  var annotPanelOpen: boolean;
  var annotStore: import('./pages/gallery_template_1').PageGlobals['annotStore'];
  var annotPeek: import('./pages/gallery_template_1').PageGlobals['annotPeek'];
  var annotSentOpen: import('./pages/gallery_template_1').PageGlobals['annotSentOpen'];
  var annotPeekStroke: import('./pages/gallery_template_1').PageGlobals['annotPeekStroke'];
  var annotSaveQueue: import('./pages/gallery_template_1').PageGlobals['annotSaveQueue'];
  var annotSaving: number;
  var annotSendAll: import('./pages/gallery_template_1').PageGlobals['annotSendAll'];
  var annotClient: import('./pages/gallery_template_1').PageGlobals['annotClient'];
  var annotBadge: import('./pages/gallery_template_1').PageGlobals['annotBadge'];
  var annotUnit: import('./pages/gallery_template_1').PageGlobals['annotUnit'];
  var cv: import('./pages/gallery_template_1').PageGlobals['cv'];
  var saveAnnots: import('./pages/pdf_viewer_6').PageGlobals['saveAnnots'];
  var removeAnnot: import('./pages/pdf_viewer_6').PageGlobals['removeAnnot'];
  var sendAnnot: import('./pages/pdf_viewer_6').PageGlobals['sendAnnot'];
  var __reloadPdf: import('./pages/pdf_viewer_6').PageGlobals['__reloadPdf'];
  var pdfRenderScheduler: import('./pages/pdf_viewer_6').PageGlobals['pdfRenderScheduler'];
  var hlText: import('./pages/pdf_viewer_6').PageGlobals['hlText'];
  var PDF_ANNOTS: import('./pages/pdf_viewer_6').PageGlobals['PDF_ANNOTS'];
  var ANNOTS_LOADED: import('./pages/pdf_viewer_6').PageGlobals['ANNOTS_LOADED'];
  var redrawAllAnnots: import('./pages/pdf_viewer_6').PageGlobals['redrawAllAnnots'];
  var addHighlightFromSel: import('./pages/pdf_viewer_6').PageGlobals['addHighlightFromSel'];
  var setTool: import('./pages/pdf_viewer_6').PageGlobals['setTool'];
  var __atelierNonce: string | undefined;
  var __pdfjsReady: Promise<typeof import('pdfjs-dist')>;
  var __pdfjsResolve: (library: typeof import('pdfjs-dist')) => void;
  var __pdfjsReject: (error: unknown) => void;
  var pdfjsLib: typeof import('pdfjs-dist');
  var AtelierStudioRuntime: typeof import('../studio/host/runtime');
  var AtelierStudioCore: typeof import('../studio/core');
  var AtelierStudioCode: typeof import('../studio/features/code');
  var AtelierStudioMarkdown: typeof import('../studio/features/markdown');
  var AtelierStudioSurfaces: typeof import('../studio/surfaces');
  var AtelierAnnotationUI: typeof import('../studio/features/annotation_ui');
  var AtelierEditorFactory: import('../studio/core/editor_contract').StudioEditorFactory;
  var AtelierCodeMirrorDiff: typeof import('./cm6/atelier_diff');
  var cm: ReturnType<typeof import('./cm6/studio_editor').createStudioEditor>;
  var cm6: import('@codemirror/view').EditorView;
  var katex: import('../studio/features/latex').KatexRenderer;
  var marked: import('../studio/features/markdown').MarkdownParser;
  var DOMPurify: import('../studio/features/markdown').HtmlSanitizer;
  var Diff: typeof import('diff');
  var __FOLDERS__: string[];
  var __FAVS__: string[];
  var __DATA__: import("../contracts/gallery").GalleryRow[] | null;
  var AtelierRuntime: { rewriteUrl(url: string): string };
  var toastui: { Editor: new (options: Record<string, unknown>) => {
    on(event: string, listener: () => void): void;
    getMarkdown(): string; setMarkdown(text: string): void;
    getCurrentModeEditor(): unknown; destroy(): void;
  }};
  interface Window {
    __galleryFileTypes?: import('../contracts/gallery').GalleryFileTypeAdapter;
    __gallerySelection?: import('../contracts/gallery').GallerySelectionAdapter;
    __galleryPresentation?: import('../contracts/gallery').GalleryPresentationAdapter;
    __galleryConfirm?: (message: string, label?: string) => Promise<boolean>;
    __ENGINE?: string;
    __tokq?: string;
    __atelierTheme?: {mode?: string; tokens?: Record<string, string>; [key: string]: unknown};
    __atelierGalleryTheme?: {
      apply(message: {vars?: Record<string, string>; colorScheme?: string}): void;
      remember(message: {vars?: Record<string, string>; colorScheme?: string; version?: unknown; preset?: unknown}): void;
      applyCached(): boolean;
    };
    __claudeSelOverlay?: boolean;
    webkit?: { messageHandlers?: Record<string, {postMessage(message: unknown): void}> };
  }
  interface HTMLElement {
    __trigger?: HTMLElement;
    _html?: string;
    _title?: string;
    _flashTimer?: ReturnType<typeof setTimeout>;
    _order?: HTMLSpanElement[];
    _passageIndex?: ReturnType<typeof AtelierPdfPassage.createIndex>;
    _spec?: unknown;
    webkitRequestFullscreen?: () => Promise<void>;
  }
  interface Window {
    /** Le plan du PDF ouvert, déclaré ou lu dans ses pages. */
    __pdfOutline?: (pdf: unknown) => Promise<{title: string; depth: number; target: {page: number; y: number; x?: number | null} | null}[]>;
    __readingMode?: import('./pages/pdf_viewer_6').ReadingMode;
    __pdfTextSearch?: {scan(from:number,onPage:(printed:import('./pdf_page').PdfPrinted)=>void,cancelled:()=>boolean):Promise<boolean>;ensurePage(page:number):Promise<unknown>;releaseSelection():void;numPages():number;pageIndex(page:number):Promise<ReturnType<typeof AtelierPdfPassage.createIndex>|null>;
      pageItems?(page:number):Promise<Array<{str?:string;transform?:number[];width?:number;height?:number}>|null>;pageSize?(page:number):Promise<{width:number;height:number}|null>;viewport?(page:number):Promise<import('./pdf_page').PdfPrinted['viewport']|null>;printed(page:number):Promise<import('./pdf_page').PdfPrinted>;pageText?(page:number):Promise<{page:number;items:Array<{str?:string;transform?:number[];width?:number;height?:number}>;view:number[]}|null>};
    /** Onglet PDF d'un studio LaTeX : numéros des notes dans l'ordre du document (id → n°). */
    __noteNumbers?: Map<string, number>;
    /** Ligne source (base 1) des notes du PDF compilé, par id (SyncTeX). */
    __noteLines?: Map<string, number>;
    /** Onglet PDF d'un studio LaTeX : notes du .tex à dessiner sur la page `n`. */
    __texNoteMarks?: (page: number) => Array<{id: string; rects: number[][]; color: string; agent: boolean; title: string; __number: number; open(): void}>;
    /** Onglet PDF d'un studio LaTeX : la colonne Annotations commune. */
    __texNotes?: {render(pane: HTMLElement, list: HTMLElement, count: HTMLElement): void};
    /** PDF du projet (copies de TP) : la relecture, dans la liste commune. */
    __pdfComments?: {
      /** Le numéro de chaque commentaire ouvert, par id : celui de la copie corrigée. */
      numbers(): Map<string, number>;
      /** Ce que la relecture ajoute à la rangée d'un commentaire ; rien pour une marque sans mots. */
      part(a: any): {done: boolean; open: boolean; source: {text: string}[]; talk: {id: string; who: string; text: string; mine: boolean}[]; tools?: HTMLElement} | null;
      /** L'id du commentaire ouvert, ou rien. */
      opened(): string;
      /** Ouvre un commentaire dans sa rangée ; `false` : sa fiche s'en charge. */
      open(a: any): boolean;
      /** Signe une annotation du nom de l'utilisateur. */
      adopt(a: any): void;
      amend(id: string, message: string, text: string): void;
      ask(a: any): void;
      /** Après un rendu de la liste : le pied, et le projecteur. */
      settle(inDoc: boolean): void;
    };
    /** Reprend en cartes les commentaires écrits dans le fichier et les masque au rendu. */
    __pdfCurrentPage?: () => number;
    __pdfEmbedded?: (pdf: any) => Promise<void>;
    __pdfEmbeddedPage?: (pdf: any, page: any) => Promise<any[]>;
  }
  interface Navigator {
    userAgentData?: {platform?: string;brands?: {brand:string;version:string}[]}; virtualKeyboard?: {overlaysContent: boolean} }
  interface Document {
    webkitFullscreenElement?: Element;
    webkitExitFullscreen?: () => Promise<void>;
    caretRangeFromPoint?(x: number, y: number): Range | null;
    caretPositionFromPoint?(x: number, y: number): {offsetNode: Node; offset: number} | null;
  }
}
