import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, copyFileSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

test("only bundle steps receive updater key material", () => {
  const workflow = readFileSync(".github/workflows/release.yml", "utf8");
  const steps = workflow.split(/^      - /m);
  const uses = steps.filter(step => /secrets\.TAURI_SIGNING_PRIVATE_KEY(?! !=)/.test(step));
  assert.equal(uses.length, 2);
  for (const step of uses) {
    assert.match(step, /^name: Build (\+ bundle|Linux)/);
    assert.match(step, /\n        env:\n          TAURI_SIGNING_PRIVATE_KEY: /);
    assert.match(step, /\n          TAURI_SIGNING_PRIVATE_KEY_PASSWORD: /);
  }
});

test("native source and property lists are checked without echoing values", t => {
  const dir = mkdtempSync(join(tmpdir(), "atelier-scan-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const path of ["scripts", "mobile", "mobile-native", "docs/mobile"]) mkdirSync(join(dir, path), {recursive:true});
  copyFileSync("scripts/check-mobile-secrets.mts", join(dir, "scripts/check-mobile-secrets.mts"));
  const run = () => spawnSync(process.execPath, ["scripts/check-mobile-secrets.mts"], {cwd:dir, encoding:"utf8"});
  assert.equal(run().status, 1);
  for (const path of ["mobile/a.ts", "mobile-native/A.swift", "docs/mobile/a.md"]) writeFileSync(join(dir, path), "");
  assert.equal(run().status, 0);
  writeFileSync(join(dir, "mobile-native/A.swift"), 'let apiKey: String = "synthetic123"');
  writeFileSync(join(dir, "mobile-native/B.plist"), '<key>password</key><string>synthetic123</string>');
  const result = run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /A\.swift/);
  assert.match(result.stderr, /B\.plist/);
  assert.doesNotMatch(result.stderr, /synthetic123/);
});
