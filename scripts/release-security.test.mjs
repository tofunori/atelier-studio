import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

const workflow = readFileSync(".github/workflows/release.yml", "utf8");
const jobs = Object.fromEntries([...workflow.split("\njobs:\n")[1].matchAll(/^  ([\w-]+):\n((?:^    .*\n|^\n)+)/gm)]
  .map(([, name, body]) => [name, body]));
const runStep = (job, name) => {
  const step = jobs[job].split(/^      - /m).find(s => s.startsWith("name: " + name + "\n"));
  assert.ok(step, "missing step " + name);
  return step.split("        run: |\n")[1].replace(/^          /gm, "");
};
function workspace(t) {
  const dir = mkdtempSync(join(tmpdir(), "atelier-release-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("only the isolated signer receives updater keys and only publish can write", () => {
  assert.deepEqual(Object.keys(jobs), ["preflight", "build-macos", "build-linux", "sign", "publish"]);
  assert.match(workflow, /^permissions:\n  contents: read$/m);
  assert.equal(workflow.match(/contents: write/g)?.length, 1);
  assert.match(jobs.publish, /^    permissions:\n      contents: write$/m);
  for (const [, action] of workflow.matchAll(/uses: (\S+)/g)) assert.match(action, /@[0-9a-f]{40}$/);
  const sign = runStep("sign", "Sign updater packages");
  assert.match(sign, /tauri\.js signer sign/);
  assert.doesNotMatch(jobs.sign, /npm (?:ci|install|run)|rust-cache|scripts\//);
  assert.match(jobs.sign, /sparse-checkout: \/package-lock\.json/);
  assert.match(jobs.sign, /sha256sum/);
  assert.match(jobs.sign, /sha512-/);
  const scopes = workflow.split(/^      - /m).filter(s => /secrets\.TAURI_SIGNING_PRIVATE_KEY(?! !=)/.test(s));
  assert.equal(scopes.length, 1);
  assert.match(scopes[0], /^name: Sign updater packages\n/);
  for (const key of ["TAURI_SIGNING_PRIVATE_KEY", "TAURI_SIGNING_PRIVATE_KEY_PASSWORD"]) {
    assert.equal(workflow.split("secrets." + key + " }}").length, 2);
    assert.ok(scopes[0].includes("\n          " + key + ": ${{ secrets." + key + " }}"));
  }
  for (const job of ["build-macos", "build-linux", "sign", "publish"]) {
    assert.match(jobs[job], /TAURI_SIGNING_PRIVATE_KEY\+x/);
    assert.match(jobs[job], /TAURI_SIGNING_PRIVATE_KEY_PASSWORD\+x/);
  }
  assert.equal(workflow.split("secrets.GITHUB_TOKEN").length, 2);
  assert.match(jobs.publish, /GH_TOKEN: \$\{\{ secrets\.GITHUB_TOKEN/);
});

test("publish only after verifying the complete draft, without replacing a live manifest", () => {
  assert.match(jobs.sign, /needs: \[build-macos, build-linux\]/);
  assert.match(jobs.sign, /needs\.build-macos\.result == 'success'/);
  assert.match(jobs.publish, /needs\.sign\.result == 'success'/);
  const publish = runStep("publish", "Publish verified draft");
  assert.match(jobs.publish, /updater-manifest\.sh[\s\S]+latest\.json[\s\S]+gh release create/);
  assert.match(publish, /--draft --verify-tag[\s\S]+\.isDraft[\s\S]+gh release download[\s\S]+diff -qr[\s\S]+--draft=false/);
  assert.doesNotMatch(publish, /--latest|--clobber/);
  assert.doesNotMatch(workflow, /\$\{\{ github\.ref_name/);
});

test("scanner refuses missing or empty surfaces and checks both examples and legitimate values", t => {
  const dir = workspace(t);
  for (const path of ["scripts", "mobile", "docs/mobile"]) mkdirSync(join(dir, path), { recursive: true });
  copyFileSync("scripts/check-mobile-secrets.mts", join(dir, "scripts/check-mobile-secrets.mts"));
  const scan = () => spawnSync(process.execPath, ["scripts/check-mobile-secrets.mts"], { cwd: dir, encoding: "utf8" });
  assert.match(scan().stderr, /scan-unavailable: mobile-native/);
  mkdirSync(join(dir, "mobile-native"));
  assert.match(scan().stderr, /no-files-checked: mobile-native/);
  const fixtures = [
    ["mobile/fixture.ts", "env-assignment-secret", 'const API_KEY = "synthetic123"', 'const API_KEY = "[redacted]"'],
    ["docs/mobile/a.md", "github-pat", "ghp_" + "Z".repeat(22), "ghp_example"],
    ["mobile-native/A.swift", "env-assignment-secret", 'let token: String = "synthetic123"', "let token: String = config.token"],
    ["mobile-native/B.swift", "env-assignment-secret", 'let apiKey: String? = "synthetic123"', 'let apiKey = "$(API_KEY)"'],
    ["mobile-native/B.plist", "plist-secret", "<key>password</key><string>synthetic123</string>", "<key>password</key><string>$(PASSWORD)</string>"],
    ["mobile-native/Local.xcconfig.example", "env-assignment-secret", "API_KEY = synthetic123", "API_KEY = $(API_KEY)"],
    ["mobile-native/project.yml", "env-assignment-secret", "API_KEY: synthetic123", "API_KEY: ${API_KEY}"],
    ["mobile-native/a.json", "env-assignment-secret", '{"apiKey":"synthetic123"}', '{"apiKey":"[redacted]"}'],
    ["mobile-native/a.mts", "openai-ish", "sk-" + "Z".repeat(22), "sk-example"],
    ["mobile-native/a.txt", "aws-key", "AKIA" + "Z".repeat(16), "AKIAexample"],
    ["mobile-native/a.sh", "token-hex-assign", "token=" + "b".repeat(40), "revision=" + "b".repeat(40)],
    ["mobile-native/a.py", "env-assignment-secret", 'PASSWORD = "synthetic123"', 'PASSWORD = "${PASSWORD}"'],
    ["mobile-native/a.plist.example", "plist-secret", "<key>token</key><string>synthetic123</string>", "<key>token</key><string>$(TOKEN)</string>"],
  ];
  for (const [path, , , good] of fixtures) writeFileSync(join(dir, path), good);
  const clean = scan();
  assert.equal(clean.status, 0, clean.stderr);
  assert.match(clean.stdout, /mobile: 1 files checked\nmobile-native: 11 files checked\ndocs\/mobile: 1 files checked/);
  for (const [path, , bad] of fixtures) writeFileSync(join(dir, path), bad);
  const result = scan();
  assert.equal(result.status, 1);
  for (const [path, category] of fixtures) assert.ok(result.stderr.includes(category + ": " + path), path);
  assert.doesNotMatch(result.stdout + result.stderr, /synthetic123|Z{16}|b{40}/);
});

// Le job Linux fournit minisign et le CLI Tauri verrouillé du projet.
// La commande de signature est exécutée sur des octets fictifs, dans un
// répertoire et un environnement vierges, sans aucun identifiant GitHub.
test("verify tag, transfers, signatures and targets with a disposable updater key", {
  skip: process.env.ATELIER_TEST_MINISIGN !== "1" && "requires the Linux minisign job",
}, t => {
  const dir = workspace(t);
  const tag = "v1.2.3";
  const env = { HOME: dir, PATH: process.env.PATH, GITHUB_REF_TYPE: "tag", GITHUB_REF_NAME: tag };
  const run = (cmd, args, extra = {}) => spawnSync(cmd, args, { cwd: dir, env: { ...env, ...extra }, encoding: "utf8" });
  const step = (job, name, extra) => run("bash", ["-eo", "pipefail", "-c", runStep(job, name)], extra);
  const ok = result => assert.equal(result.status, 0, "unexpected failure in release fixture");
  const fail = result => assert.notEqual(result.status, 0);
  ok(run("minisign", ["-v"]));
  for (const path of ["docs/releases", "src-tauri"]) mkdirSync(join(dir, path), { recursive: true });
  for (const name of ["package.json", "package-lock.json", "src-tauri/tauri.conf.json"]) {
    writeFileSync(join(dir, name), '{"version":"1.2.3"}');
  }
  writeFileSync(join(dir, "src-tauri/Cargo.toml"), '[package]\nversion = "1.2.3"');
  const check = extra => step("preflight", "Check release tag, versions and signing configuration", { SIGNING_CONFIGURED: "true", ...extra });
  fail(check());
  writeFileSync(join(dir, "docs/releases/v1.2.3.md"), "synthetic");
  ok(check());
  fail(check({ GITHUB_REF_TYPE: "branch" }));
  fail(check({ SIGNING_CONFIGURED: "false" }));
  writeFileSync(join(dir, "package.json"), '{"version":"1.2.4"}');
  fail(check());

  const mac = "Atelier_aarch64.app.tar.gz";
  const dmg = "Atelier_1.2.3_aarch64.dmg";
  const linux = ["Atelier_1.2.3_amd64.deb", "Atelier_1.2.3_amd64.AppImage"];
  const arm = ["Atelier_1.2.3_arm64.deb", "Atelier_1.2.3_aarch64.AppImage"];
  function stage(platform, files) {
    const path = join(dir, "unsigned/unsigned-" + platform);
    mkdirSync(path, { recursive: true });
    const sums = files.map(name => {
      writeFileSync(join(path, name), name);
      return createHash("sha256").update(name).digest("hex") + "  " + name + "\n";
    });
    writeFileSync(join(path, "SHA256SUMS"), sums.join(""));
  }
  stage("macos", [mac, dmg]);
  stage("x86_64", linux);
  stage("aarch64", arm);
  const collect = () => step("sign", "Check each artifact before signing");
  writeFileSync(join(dir, "unsigned/unsigned-macos", mac), "changed");
  fail(collect());
  rmSync(join(dir, "packages"), { recursive: true });
  stage("macos", [mac, dmg]);
  ok(collect());
  const cli = "node_modules/@tauri-apps/cli/tauri.js";
  symlinkSync(resolve("node_modules"), join(dir, "node_modules"), "dir");
  ok(run(process.execPath, [cli, "signer", "generate", "--ci", "-p", "", "-w", "sample.key"]));
  const config = { version: "1.2.3", plugins: { updater: { pubkey: readFileSync(join(dir, "sample.key.pub"), "utf8") } } };
  writeFileSync(join(dir, "src-tauri/tauri.conf.json"), JSON.stringify(config));
  const sign = extra => step("sign", "Sign updater packages", extra);
  fail(sign({ TAURI_SIGNING_PRIVATE_KEY: "" }));
  ok(sign({ TAURI_SIGNING_PRIVATE_KEY: readFileSync(join(dir, "sample.key"), "utf8").trim(), TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "" }));
  const manifest = () => run("bash", [resolve("scripts/updater-manifest.sh"), tag, "packages", "owner/repo"]);
  const asset = name => join(dir, "packages", name);
  const full = manifest();
  ok(full);
  const platforms = JSON.parse(full.stdout).platforms;
  assert.equal(Object.keys(platforms).length, 8);
  assert.ok(platforms["linux-aarch64-deb"].url.endsWith("/" + arm[0]));
  assert.ok(platforms["linux-x86_64"].url.endsWith("/" + linux[1]));
  assert.ok(platforms["darwin-aarch64-app"].url.endsWith("/" + mac));

  // Aucun accès au client ni au réseau GitHub. Un faux gh simule uniquement
  // le brouillon et sa relecture. Le PATH ne contient que ces trois outils.
  const bin = join(dir, "bin");
  mkdirSync(bin);
  for (const tool of ["jq", "diff"]) symlinkSync("/usr/bin/" + tool, join(bin, tool));
  writeFileSync(join(bin, "gh"), [
    "#!/bin/bash",
    'case "$1 $2" in',
    '  "api "*) echo "$GITHUB_SHA" ;;',
    '  "release create") echo draft >> calls ;;',
    '  "release view")',
    '    if [[ "$5" == isDraft ]]; then [[ "$SIMULATE" == existing ]]; exit; fi',
    '    echo \'{"isDraft":true,"tagName":"v1.2.3"}\' ;;',
    '  "release download")',
    '    /bin/cp -R packages received',
    '    if [[ "$SIMULATE" == damaged ]]; then echo mismatch > received/latest.json; fi ;;',
    '  "release edit") echo publish >> calls ;;',
    '  *) exit 1 ;;',
    "esac",
  ].join("\n"), { mode: 0o700 });
  writeFileSync(asset("latest.json"), full.stdout);
  const publish = mode => {
    writeFileSync(join(dir, "calls"), "");
    const result = run("/bin/bash", ["-eo", "pipefail", "-c", runStep("publish", "Publish verified draft")], {
      PATH: bin, RUNNER_TEMP: dir, GITHUB_SHA: "dummy", GITHUB_REPOSITORY: "owner/repo", SIMULATE: mode,
    });
    rmSync(join(dir, "received"), { recursive: true, force: true });
    return [result.status === 0, readFileSync(join(dir, "calls"), "utf8")];
  };
  assert.deepEqual(publish("existing"), [false, ""]);
  assert.deepEqual(publish("damaged"), [false, "draft\n"]);
  assert.deepEqual(publish("complete"), [true, "draft\npublish\n"]);
  rmSync(asset("latest.json"));
  renameSync(asset(mac), join(dir, mac));
  fail(manifest());
  renameSync(join(dir, mac), asset(mac));
  writeFileSync(asset(linux[0]), "changed");
  fail(manifest());
  writeFileSync(asset(linux[0]), linux[0]);
  writeFileSync(asset(arm[0] + ".sig"), "");
  fail(manifest());
  for (const name of [...linux, ...arm]) {
    rmSync(asset(name));
    rmSync(asset(name + ".sig"));
  }
  const minimal = manifest();
  ok(minimal);
  assert.deepEqual(Object.keys(JSON.parse(minimal.stdout).platforms).sort(), ["darwin-aarch64", "darwin-aarch64-app"]);
  writeFileSync(asset("unknown.sig"), "synthetic");
  fail(manifest());
});
