import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
// la page et ses feuilles
const html = ["pdf_viewer.html", "pdf_page.css", "pdf_pane.css", "pdf_marks.css"].map(name => fs.readFileSync(new URL("../../assets/" + name, import.meta.url), "utf8")).join("\n");

test("barre unique : les outils de marquage ont le gabarit des autres boutons (28×28, icône 16)", () => {
  assert.match(html, /\.pdf-mark-tools button\{width:28px;height:28px;/);
  assert.match(html, /\.pdf-mark-tools svg\{width:16px;height:16px;/);
  assert.match(html, /\.pdf-current-color\{width:14px;height:14px;border-radius:999px;/);
  assert.doesNotMatch(html, /\.pdf-mark-tools button\{[^}]*32px/, "plus de boutons à 32 px");
  assert.doesNotMatch(html, /pdf-mark-color\{[^}]*border:7px/, "plus de pastille bordée de 7 px");
});

test("outil actif en graphite : fond --card2 et icône --txt, jamais l'accent", () => {
  assert.match(html, /\.pdf-mark-tools button\[aria-pressed="true"\]\{background:var\(--card2,#2c313a\);color:var\(--txt,#dadee3\)\}/);
  assert.match(html, /header button\[aria-pressed="true"\]\{background:color-mix\(in srgb,var\(--txt\) 12%,transparent\) !important;color:var\(--txt\) !important\}/);
  // PDF-04 : l'outil actif (12 %) se distingue du survol (6 %) dans la barre compacte
  assert.match(html, /header\.pdf-compact-toolbar button\[aria-pressed="true"\] \{ background:color-mix\(in srgb,var\(--txt\) 12%,transparent\)!important; color:var\(--txt\)!important; \}/);
  // PDF-27 : un outil désactivé ne s'allume plus au survol
  assert.match(html, /header\.pdf-compact-toolbar button:hover:not\(:disabled\) \{ background:color-mix\(in srgb,var\(--txt\) 6%,transparent\)!important;/);
  assert.doesNotMatch(html, /header\.pdf-compact-toolbar button:hover \{/);
  assert.doesNotMatch(html, /pdf-mark-tools button\[aria-pressed="true"\]\{[^}]*--accent/);
});

test("mode intégré : une seule rangée de 44 px, sans retour à la ligne ni override 32 px", () => {
  const page = fs.readFileSync(new URL("../../assets/pdf_page.css", import.meta.url), "utf8");
  const style = page.slice(page.indexOf(":where(html.pdf-embedded) header{"));
  assert.match(style, /header\{flex-wrap:nowrap !important;height:44px !important;min-height:44px !important/);
  assert.doesNotMatch(style, /flex-wrap:wrap/);
  assert.doesNotMatch(style, /\.pdf-mark-tools button\{padding:7px/);
  assert.doesNotMatch(style, /border:7px solid/);
  // PDF-13 : zoom en trois boutons de 26 px au rayon 6, plus de coins carrés
  assert.match(style, /header \.zoomctl button\{height:26px;padding:0 8px !important;border-radius:6px !important\}/);
  assert.doesNotMatch(html, /border-radius:0 !important/);
});

test("pastille de couleur sans flèche, palette au modèle de menu commun", () => {
  assert.match(html, /colorToggle\.innerHTML = '<span class="pdf-current-color"><\/span>';/);
  assert.doesNotMatch(html, /pdf-current-color"><\/span><span aria-hidden="true">⌄/);
  assert.match(html, /gap:8px !important;overflow:visible\}/, "le popover des couleurs ne doit pas être coupé par l'en-tête");
  // un point de 14 px, sans anneau ; couleurs et tampons s'ouvrent dans LE menu du lecteur
  assert.match(html, /\.pdf-current-color\{width:14px;height:14px;border-radius:999px;display:block;background:var\(--mark-current\)/);
  assert.doesNotMatch(html, /\.pdf-current-color\{[^}]*box-shadow/);
  assert.match(html, /drop\(colorToggle, "Couleurs de surlignage"/);
  assert.match(html, /drop\(stampBtn,"Tampons"/);
  assert.doesNotMatch(html, /pdf-tool-pop/);
  assert.match(html, /button\.classList\.add\("pdf-mark-pen"\)/);
  assert.match(html, /bar\.style\.setProperty\("--mark-current"/);
});

test("Zone et Gomme dans la barre ; en fenêtre étroite la feuille les masque, et « ⋯ » reprend ce qui manque", () => {
  assert.match(html, /marks\.insertBefore\(areaBtn, marks\.querySelector\("\.pdf-mark-sep-end"\)\)/);
  assert.match(html, /@media\(max-width:500px\) \{[^}]*#areaBtn[^}]*\[data-t="erase"\]/);
  assert.match(html, /@media\(max-width:430px\) \{[^}]*\[data-tool="note"\][^}]*\[data-tool="text"\][^}]*\[data-tool="stamp"\]/);
  // dans la bibliothèque, trois boutons de l'app tiennent devant « ⋯ » : 96 px plus tôt
  assert.match(html, /\.has-acts #moreBtn \{ margin-left:96px; \}/);
  assert.match(html, /@media\(max-width:596px\) \{[^}]*#areaBtn[^}]*\[data-t="erase"\]/);
  assert.match(html, /@media\(max-width:526px\) \{[^}]*\[data-tool="note"\][^}]*\[data-tool="text"\][^}]*\[data-tool="stamp"\]/);
  // une seule liste des paliers, celle de la feuille : le menu regarde ce qui se voit
  assert.match(html, /hidden: !button\.offsetParent/);
  // un seul menu dans tout le lecteur : plus de <details>
  assert.doesNotMatch(html, /pdf-toolbar-more|pdf-toolbar-menu\{|createElement\("details"\)/);
});

test("système de design : transitions ≤ 150 ms et reduced-motion sur la barre de marquage et les objets posés", () => {
  const start = html.indexOf("/* Marquage : MÊME gabarit");
  const block = html.slice(start, html.indexOf("#selPill .hlbar{display:none!important}"));
  for (const m of block.matchAll(/(?:transition|animation):[^;}]*?(\d+)ms/g)) assert.ok(Number(m[1]) <= 150, m[0]);
  assert.match(block, /@media \(prefers-reduced-motion:reduce\)\{\.pdf-mark-tools button,\.pdf-current-color\{transition:none\}/);
  const page = html.slice(html.indexOf("/* Objets posés sur la page"), html.indexOf("/* selection pill"));
  for (const m of page.matchAll(/(?:transition|animation):[^;}]*?(\d+)ms/g)) assert.ok(Number(m[1]) <= 150, m[0]);
  assert.match(page, /prefers-reduced-motion: reduce\)\{ \.pg \.pdfnote/);
  // tailles de texte du système uniquement dans la barre de mise en forme
  for (const m of page.matchAll(/font-size:(\d+(?:\.\d+)?)px/g)) assert.ok([10, 11, 12, 13, 15].includes(Number(m[1])), m[0]);
});

test("note libre : pastille graphite centrée sur le point cliqué, sans ambre codé en dur", () => {
  assert.match(html, /\.pg \.pdfnote\{[^}]*transform:translate\(-50%,-50%\)/);
  assert.match(html, /\.pg \.pdfnote\{[^}]*background:var\(--pin-bg\);color:var\(--pin-ink\)/);
  assert.doesNotMatch(html, /stroke="#e0b74a"/);
});
