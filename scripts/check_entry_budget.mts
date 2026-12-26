// Garde-fou budget d'entrée (plan 022) — à lancer APRÈS `npx vite build`.
// Échoue si l'entrée ré-embarque un module sorti du chemin critique
// (xterm, katex, remark-math) ou dépasse le budget de taille.
// Usage : node scripts/check_entry_budget.mts
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { JSDOM } from "jsdom";

const ASSETS = join(process.cwd(), "dist", "assets");
// Re-calibré le 2026-08-27 APRÈS optimisation, jamais à la place : le passage
// de highlight.js `lib/common` (36 langages) à `lib/core` + 18 langages
// explicites a rendu 85 KB (1055 → 970). Le reste de la croissance est du
// code applicatif légitime accumulé sur 270 commits (v1.5.0 → v1.5.5).
// Plafond à 1 Mio pile, ~54 KB de marge. Prochain dépassement : découper
// i18n.ts par locale (151 KB de source, fr+en chargés ensemble) avant de
// toucher à cette valeur.
// 2026-09-22 : dépassé à 1082 KB (CI rouge depuis la 1.9.2). highlight.js du
// chat (noyau + 18 langages) sorti dans le chunk vendor `hljs-vendor`
// (vite.config.ts) : 999 KB. Le découpage d'i18n reste le prochain levier.
// 2026-09-27 : 1033 KB (réglages Intégrations). Les dictionnaires fr/en
// (src/lib/i18n.ts, ~176 KB minifiés, sans import) sortent dans leur chunk
// `i18n` (vite.config.ts, comme `themes`) : entrée à 857 KB. Budget
// re-calibré à la baisse pour garder ~55 KB de marge sur le code applicatif.
// Le découpage par locale (ne charger que fr OU en) reste possible ensuite.
// 2026-12-25 : 911 KB. L'analyseur du Markdown (noyau de micromark) sort dans
// le chunk `markdown-vendor` (vite.config.ts) : 866 KB, budget inchangé.
const BUDGET_KB = 912;
// Script, préchargements et styles déclarés par le HTML de production.
// Référence de l'audit : 2 383 917 octets bruts, marge de 5 %. Les modules
// chargés plus tard et les polices ne font pas partie de cette mesure.
const STARTUP_BYTES = Math.ceil(2_383_917 * 1.05);

const assetFiles = readdirSync(ASSETS);
const entries = assetFiles.filter((f) => /^index-.*\.js$/.test(f));
// l'entrée est le plus gros des chunks index-* (les petits sont des sous-chunks)
const entry = entries
  .map((f) => ({ f, size: statSync(join(ASSETS, f)).size }))
  .sort((a, b) => b.size - a.size)[0];
if (!entry) { console.error("check_entry_budget: aucun index-*.js dans dist/assets"); process.exit(1); }

const kb = Math.round(entry.size / 1024);
const src = readFileSync(join(ASSETS, entry.f), "utf8");
const errors: string[] = [];
const page = JSDOM.fragment(readFileSync(join(process.cwd(), "dist", "index.html"), "utf8"));
const files = new Set<string>();
const origin = "https://vite.invalid";
let total = 0;
for (const tag of page.querySelectorAll("script[src], link[href]")) {
  const link = tag.localName === "link";
  if (link) {
    const rel = tag.getAttribute("rel")?.toLowerCase().split(/\s+/) ?? [];
    const preload = rel.includes("preload") && ["script", "style"].includes(tag.getAttribute("as") ?? "");
    if (!preload && !rel.includes("modulepreload") && !rel.includes("stylesheet")) continue;
  }
  const url = new URL(tag.getAttribute(link ? "href" : "src")!, origin);
  if (url.origin !== origin || !url.pathname.startsWith("/assets/")) {
    errors.push("Ressource initiale hors du répertoire des assets " + url.pathname);
    continue;
  }
  const name = url.pathname.slice("/assets/".length);
  if (files.has(name)) continue;
  files.add(name);
  total += statSync(join(ASSETS, name)).size;
}
if (!files.has(entry.f)) errors.push("Entrée absente du HTML " + entry.f);
if (total > STARTUP_BYTES) errors.push(`JS et CSS initiaux = ${total} octets > ${STARTUP_BYTES} octets`);
console.log(`Démarrage JS et CSS, ${files.size} fichiers, ${total} octets sur ${STARTUP_BYTES}`);
// signatures de modules qui doivent rester en chunks lazy/idle
for (const [name, sig] of [
  ["xterm", "xterm"],
  ["katex", "katex-version"],
  ["remark-math", "math-inline"],
]) {
  if (src.includes(sig)) errors.push(`${name} est revenu dans l'entrée (${entry.f})`);
}
if (entry.size > BUDGET_KB * 1024) errors.push(`entrée ${entry.f} = ${kb} KB > budget ${BUDGET_KB} KB`);
const benchChunks = assetFiles.filter((f) => /(?:Ui|Home|Ws|Nav|Chat|Set)Bench-/.test(f));
if (benchChunks.length) errors.push(`fixtures visuelles présentes dans le build release: ${benchChunks.join(", ")}`);

if (errors.length) { errors.forEach((e) => console.error(`✗ ${e}`)); process.exit(1); }
console.log(`✓ entrée ${entry.f} = ${kb} KB ≤ ${BUDGET_KB} KB, sans xterm/katex/remark-math ni fixtures visuelles`);
