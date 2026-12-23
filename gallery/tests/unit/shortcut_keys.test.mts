// Les raccourcis sont écrits comme sur un Mac dans les pages de la galerie.
// Sous Linux et Windows, ⌘ n'existe pas : atelier_tooltip.js les traduit, dans
// les infobulles comme dans les textes marqués `data-keys`.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const source = readFileSync(fileURLToPath(new URL("../../assets/atelier_tooltip.js", import.meta.url)), "utf8");

function load(platform: string) {
  const hint = { textContent: "⌘S : enregistrer" };
  const document = { querySelectorAll: () => [hint], addEventListener() {}, documentElement: {}, body: {} };
  const context: Record<string, any> = { navigator: { platform }, document, performance, MutationObserver: class {}, addEventListener() {} };
  context.window = context;
  vm.runInNewContext(source, context);
  return { keys: context.__atelierKeys as (text: string) => string, hint: hint.textContent };
}

test("sur Mac, un raccourci reste tel qu'il est écrit", () => {
  const { keys, hint } = load("MacIntel");
  assert.equal(keys("Rétablir (⇧⌘Z)"), "Rétablir (⇧⌘Z)");
  assert.equal(hint, "⌘S : enregistrer");
});

test("sous Linux et Windows, il prend les touches du clavier", () => {
  for (const platform of ["Linux x86_64", "Win32"]) {
    const { keys, hint } = load(platform);
    assert.equal(hint, "Ctrl+S : enregistrer");
    for (const [mac, here] of [
      ["⌘S", "Ctrl+S"], ["⇧⌘Z", "Ctrl+Maj+Z"], ["⌥⌘↩", "Ctrl+Alt+↩"], ["⌥↑ ⌥↓ au clavier", "Alt+↑ Alt+↓ au clavier"],
      ["Tampon (⇧1–6)", "Tampon (Maj+1–6)"], ["Compiler (⇧ clic : tout recompiler)", "Compiler (Maj clic : tout recompiler)"],
      ["re-⌘B pour compiler", "re-Ctrl+B pour compiler"], ["Zoom avant (⌘+)", "Zoom avant (Ctrl++)"], ["Rien à traduire", "Rien à traduire"],
    ]) assert.equal(keys(mac), here);
  }
});
