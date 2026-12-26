#!/usr/bin/env node
/**
 * Fail if likely secrets appear in mobile/, mobile-native/ or docs/mobile/ (plan 034 I).
 * Does not scan binary assets.
 */
import { readdirSync, readFileSync, lstatSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { basename, join, relative } from "node:path";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const ROOTS = [join(ROOT, "mobile"), join(ROOT, "mobile-native"), join(ROOT, "docs/mobile")];
const SKIP_DIR = new Set([
  "node_modules",
  "dist",
  "target",
  "gen",
  ".git",
]);
const SKIP_FILE = new Set([
  "SECRETS_POLICY.md",
  "check-mobile-secrets.mts",
  "secrets.test.ts", // unit tests for redaction
  "secrets.ts", // pattern source itself
]);

const PATTERNS = [
  { name: "plist-secret", re: /<key>[^<]*(?:api_?key|secret|password|token)<\/key>\s*<string>(?!\$\()[^<]{8,}/i },
  { name: "env-assignment-secret", re: /(?:ATELIER_TOKEN|API_?KEY|SECRET|PASSWORD)(?::\s*String\??)?\s*=\s*['"][^'"]{8,}/i },
  { name: "github-pat", re: /\bghp_[A-Za-z0-9]{20,}\b/ },
  { name: "openai-ish", re: /\bsk-[A-Za-z0-9]{20,}\b/ },
  { name: "aws-key", re: /\bAKIA[0-9A-Z]{16}\b/ },
  // long hex only if labeled as token= nearby — avoid false positives on hashes in docs
  { name: "token-hex-assign", re: /token["']?\s*[:=]\s*["']?[a-f0-9]{40,}/i },
];

function* walk(dir) {
  const entries = readdirSync(dir);
  for (const name of entries) {
    if (SKIP_DIR.has(name)) continue;
    const p = join(dir, name);
    const st = lstatSync(p);
    if (st.isDirectory()) yield* walk(p);
    else if (st.isFile()) yield p;
  }
}

const hits = [];
for (const root of ROOTS) {
  let scanned = 0;
  if (!lstatSync(root).isDirectory()) throw new Error(`Expected directory ${relative(ROOT, root)}`);
  for (const file of walk(root)) {
    const base = basename(file);
    if (SKIP_FILE.has(base)) continue;
    if (!/\.(swift|plist|entitlements|strings|xcconfig|pbxproj|yml|yaml|xml|ts|tsx|js|mjs|md|json|css|html)$/i.test(file)) continue;
    const text = readFileSync(file, "utf8");
    scanned++;
    for (const { name, re } of PATTERNS) {
      re.lastIndex = 0;
      if (re.test(text)) {
        // ignore test fixtures that only mention redacted
        if (text.includes("[redacted]") && name === "token-hex-assign" && !/[a-f0-9]{40}/i.test(text.replace(/\[redacted[^\]]*\]/gi, ""))) {
          continue;
        }
        hits.push({ file: relative(ROOT, file), pattern: name });
      }
    }
  }
  console.log(`${relative(ROOT, root)}: ${scanned} files checked`);
  if (!scanned) hits.push({ file: relative(ROOT, root), pattern: "no-files-checked" });
}

if (hits.length) {
  console.error("mobile:check-secrets FAILED");
  for (const h of hits) console.error(`  ${h.pattern}: ${h.file}`);
  process.exit(1);
}
console.log("mobile:check-secrets OK");
