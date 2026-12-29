import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 30_000,
  expect: {
    timeout: 5_000,
  },
  fullyParallel: false,
  // Un `test.only` oublié ferait passer la CI au vert sur un seul test.
  forbidOnly: !!process.env.CI,
  reporter: [['list']],
  use: {trace: 'retain-on-failure'},
  projects: [
    {name: 'webkit-standalone-editors', testMatch: /standalone_editors\.spec\.ts/, use: {browserName: 'webkit'}},
    // Garder le parcours clavier CSV sous WebKit sans remplacer le moteur du projet Chromium.
    {name: 'webkit-csv', testMatch: /editor_ui\.spec\.ts/, use: {browserName: 'webkit'}},
    {name: 'webkit-subagents', testMatch: /subagent_ui\.spec\.ts/, use: {browserName: 'webkit'}},
    {name: 'webkit-pdf-refresh', testMatch: /latex_(pdf_(refresh|sync|selection)|reading_rest)\.spec\.ts/, use: {browserName: 'webkit'}},
    // Quand la fenêtre de lecture se ferme, WebKit doit lui aussi décharger
    // le lecteur sans perdre une note ni le focus de la grille.
    {name: 'webkit-pdf-return', testMatch: /core\.spec\.ts/, grep: /galerie autonome/, use: {browserName: 'webkit'}},
    {name: 'webkit-chat-notice', testMatch: /chat_notice\.spec\.ts/, use: {browserName: 'webkit'}},
    {name: 'webkit-markdown-selection', testMatch: /markdown_selection\.spec\.ts/, use: {browserName: 'webkit'}},
    {name: 'webkit-reading-chat', testMatch: /reading_chat_overlay\.spec\.ts/, use: {browserName: 'webkit'}},
    {name: 'webkit-annotations', testMatch: /figure_(annotations|versions)\.spec\.ts/, use: {browserName: 'webkit'}},
    // Curseur A/B de « Comparer » : la fluidité se joue dans WKWebView.
    {name: 'webkit-compare', testMatch: /figure_compare\.spec\.ts/, use: {browserName: 'webkit'}},
    // Clavier, double-clic et glyphes de l'éditeur SVG : WKWebView d'abord.
    {name: 'webkit-svg', testMatch: /svg_retouches\.spec\.ts/, use: {browserName: 'webkit'}},
    {name: 'webkit-review', testMatch: /editor_cm6\.spec\.ts/, grep: /latex individual review/, use: {browserName: 'webkit'}},
    {name: 'webkit-toolbar', testMatch: /editor_cm6\.spec\.ts/, grep: /latex toolbar/, use: {browserName: 'webkit'}},
    {name: 'webkit-fluid', testMatch: /editor_cm6\.spec\.ts/, grep: /latex fluid text/, use: {browserName: 'webkit'}},
    {name: 'webkit-note', testMatch: /editor_cm6\.spec\.ts/, grep: /latex note bubble/, use: {browserName: 'webkit'}},
    {name: 'webkit-round', testMatch: /reviewer_(round|send)\.spec\.ts/, use: {browserName: 'webkit'}},
    {name: 'webkit-visual', testMatch: /latex_visual\.spec\.ts/, use: {browserName: 'webkit'}},
    // Le panneau .docx intercepte beforeinput : WKWebView d'abord.
    {name: 'webkit-docx', testMatch: /docx_(studio|barre|solidite|fluidite|listes|marques|coupe|curseur|attente|thumbs|versions|fidele|taquets|matieres|paysage|lignes|styles|references)\.spec\.ts/, use: {browserName: 'webkit'}},
    {name: 'chromium', use: {browserName: 'chromium'}},
    {
      name: 'webkit-scroll',
      testMatch: /(editor_cm6_scroll|latex_(compile_errors|diff_place|hover|notes|pdf_review|place|review|review_list|selection|suggestions))\.spec\.ts/,
      use: {browserName: 'webkit'},
    },
    {
      name: 'webkit-reading',
      // cite_from_library : une page cachée y garde sa taille, à l'inverse de Chromium.
      testMatch: /(cite_from_library|pdf_(reading|toolbar|performance|interaction|zotero|links|back|find|reference|outline|zoom|selection|menus|undo|live_annots|annot_retry|library_stale|pane|coding|pen|resize|fluid))\.spec\.ts/,
      use: {browserName: 'webkit'},
    },
    {
      name: 'webkit-lezer',
      testMatch: /latex_lezer\.spec\.ts/,
      use: {browserName: 'webkit'},
    },
    {
      name: 'webkit-rewrap',
      testMatch: /editor_cm6\.spec\.ts/,
      grep: /latex auto rewrap/,
      use: {browserName: 'webkit'},
    },
    {
      // L'app tourne dans un WKWebView : c'est là que la sélection fantôme
      // d'après rechargement agent se voit, Chromium seul ne suffit pas.
      name: 'webkit-selection',
      testMatch: /editor_cm6\.spec\.ts/,
      grep: /rechargement agent/,
      use: {browserName: 'webkit'},
    },
  ],
});
