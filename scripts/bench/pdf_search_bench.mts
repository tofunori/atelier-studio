#!/usr/bin/env node
// Les vrais caches et la recherche du lecteur. Seuls les fragments fournis
// par PDF.js sont simulés, sans canvas ni navigateur.
// npm run build:browser-sources && node --expose-gc scripts/bench/pdf_search_bench.mts --check
import assert from "node:assert/strict";
await import("../../gallery/assets/pdf_runtime.js");
await import("../../gallery/assets/pdf_passage.js");
const {AtelierPdfRuntime, AtelierPdfPassage} = globalThis;
const count = 600;
const words = "snow ice melt albedo glacier summer radiation station mean surface energy balance dust season basin runoff".split(" ");
let seed = 7, reads = 0;
const next = () => words[(seed = seed * 16807 % 2147483647) % words.length];
const pages = Array.from({length: count}, () => Array.from({length: 45}, () => Array.from({length: 12}, next).join(" ")));
const cache = AtelierPdfRuntime.createDocumentCache({
  async getPage(n: number) {
    return {async getTextContent() {
      reads++;
      return {items: pages[n - 1].map((str, k) => ({
        str, dir: "ltr", width: 500, height: 13, transform: [12, 0, 0, 12, 24, 850 - k * 16], fontName: "times",
      }))};
    }};
  },
}, tc => ({tc, index: AtelierPdfPassage.createIndex(tc.items.map(row => row.str))}));

function bytes() {
  global.gc?.();
  const used = process.memoryUsage();
  return used.heapUsed + used.arrayBuffers;
}
const check = process.argv.includes("--check");
if (check) assert.ok(global.gc, "Lancer avec --expose-gc.");
const baseline = bytes();
for (let pass = 1; pass <= 2; pass++) {
  const seen = new Set<number>();
  const start = performance.now();
  const result = await AtelierPdfPassage.findPassage({
    quote: "The mean surface energy balance of the glacier in summer controls the runoff of 41 small basins",
    pages: count, page: count / 2,
    index: async n => {
      assert.ok(!seen.has(n), "Extraction répétée sur un même parcours");
      seen.add(n);
      return [(await cache.text(n)).index];
    },
    pause: () => new Promise(resolve => setImmediate(resolve)),
  });
  assert.equal(result?.kind, "none");
  assert.equal(seen.size, count);
  assert.equal(reads, count, "Les fragments légers doivent tenir dans le cache entre deux recherches.");
  const ms = Math.round(performance.now() - start);
  const retained = bytes() - baseline;
  console.log(JSON.stringify({pages: count, pass, ms, reads, retained}));
  if (check) assert.ok(retained < 24 * 1024 * 1024, "La recherche retient plus de 24 Mio après collecte.");
}
// Localiser un extrait sur chaque page. Conserver les coordonnées de chaque
// lettre finirait par remplir le cache même si les recherches seules passent.
for (let n = 1; n <= count; n++) {
  const {index} = await cache.text(n);
  const quote = pages[n - 1][0];
  const result = await AtelierPdfPassage.findPassage({quote, page: n, pages: count, index: async () => [index]});
  assert.equal(result?.page, n);
  assert.deepEqual(result?.locate(index), {start: 0, end: 0, from: 0, to: quote.length});
}
assert.equal(reads, count);
const afterSelections = bytes() - baseline;
console.log(JSON.stringify({pages: count, afterSelections}));
if (check) assert.ok(afterSelections < 24 * 1024 * 1024, "Les coordonnées des extraits saturent le cache.");
// Vérifie également le relâchement au repos, sans fermer le document.
cache.setIdle(true);
await cache.text(1);
const afterIdle = bytes() - baseline;
console.log(JSON.stringify({pages: count, afterIdle}));
if (check) assert.ok(afterIdle < 8 * 1024 * 1024, "Le lecteur en veille retient plus de 8 Mio.");
