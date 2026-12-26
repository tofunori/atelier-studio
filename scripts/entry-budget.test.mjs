import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

test("un module lourd préchargé depuis le HTML compte même si l’entrée ne grossit pas", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "atelier-budget-"));
  t.after(() => rmSync(cwd, {recursive: true, force: true}));
  const assets = join(cwd, "dist", "assets");
  mkdirSync(assets, {recursive: true});
  for (const [name, kib] of [["index-123.js", 875], ["vendor.js", 960], ["ui.css", 400], ["lazy.js", 1024]]) {
    writeFileSync(join(assets, name), Buffer.alloc(kib * 1024, 32));
  }
  const run = (extra) => {
    writeFileSync(join(cwd, "dist", "index.html"), `
      <script type="module" src="/assets/index-123.js"></script>
      <link rel="modulepreload" href="./assets/vendor.js">
      <link href="/assets/vendor.js" rel="modulepreload">
      <link href="/assets/ui.css" rel="stylesheet">
      <link rel="preload" href="/fonts/text.woff2" as="font">${extra}
    `);
    const script = fileURLToPath(new URL("./check_entry_budget.mts", import.meta.url));
    return spawnSync(process.execPath, [script], {cwd, encoding: "utf8"});
  };
  const lazy = run("");
  assert.equal(lazy.status, 0, lazy.stderr);
  assert.match(lazy.stdout, /3 fichiers, 2288640 octets/);
  const early = run('<link rel="modulepreload" href="/assets/lazy.js">');
  assert.equal(early.status, 1);
  assert.match(early.stderr, /JS et CSS initiaux/);
});
