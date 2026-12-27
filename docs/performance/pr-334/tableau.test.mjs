// Vérification locale du rapport HTML, indépendante du serveur et du build.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { chromium } from "playwright";

test("Le rapport hors ligne distingue les versions et les centiles de frappe", async t => {
  const html = execFileSync("python3", ["mesures.py", "--html"], {
    cwd: import.meta.dirname, encoding: "utf8",
  });
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_BIN });
  t.after(() => browser.close());
  const page = await browser.newPage({ offline: true, locale: "fr-FR" });
  const errors = [];
  page.on("request", r => errors.push(r.url()));
  page.on("pageerror", e => errors.push(e.message));
  await page.setContent(html);
  const menu = page.locator("#cas");
  assert.equal(await menu.locator("option").count(), 55);
  for (const [scenario, median] of [["commande-active", "0,07 s"], ["commande-hidden", "0,2 s"]]) {
    await menu.selectOption(scenario);
    assert.equal(await page.locator("#refB").textContent(), "Après · 3301c28e");
    assert.equal(await page.locator("#b").textContent(), median);
    assert.deepEqual(await page.locator("#the th").allTextContents(),
      ["Paire", "e797dc68 (s)", "8208f369 (s)", "3301c28e (s)", "Écart avant/après"]);
    assert.equal(await page.locator("#plot .cell").count(), 6);
    assert.equal(await page.locator("#plot .cell rect:not(.field)").count(), 12);
  }
  await menu.selectOption("clavier");
  await page.locator("#mes").selectOption({ label: "Saisie · p95" });
  assert.match(await page.locator("#method").textContent(), /62,4 à 54 ms/);
  await page.locator("#pdf").click();
  assert.equal(await menu.locator("option").count(), 36);
  assert.equal(await page.locator("#b").textContent(), "318,7 Mio");
  await page.locator("#plot .cell[aria-pressed=true]").press("End");
  assert.match(await page.locator("#focus").textContent(), /Collecte/);
  assert.equal(await page.locator("#b").textContent(), "175,9 Mio");
  assert.deepEqual(errors, []);
});
