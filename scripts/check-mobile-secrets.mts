#!/usr/bin/env node
/**
 * Fail if likely secrets appear in mobile/, mobile-native/ or docs/mobile/.
 * Text files only. Diagnostics never include the source line or matched value.
 */
import { readdirSync, readFileSync, lstatSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, relative } from "node:path";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const ROOTS = ["mobile", "mobile-native", "docs/mobile"];
const SKIP_DIR = new Set(["node_modules", "dist", "target", "gen", ".git", ".build", "DerivedData"]);
const SKIP_FILE = new Set([
  "docs/mobile/SECRETS_POLICY.md",
  "mobile/src/native/secrets.test.ts", // unit tests for redaction
  "mobile/src/native/secrets.ts", // pattern source itself
]);
const TEXT = /\.(swift|plist|entitlements|strings|stringsdict|xcstrings|xcconfig|pbxproj|yml|yaml|xml|ts|tsx|mts|cts|js|mjs|md|json|css|html|sh|py|txt)(?:\.example)?$/i;

const PATTERNS = [
  { name: "github-pat", re: /\bghp_[A-Za-z0-9]{20,}\b/ },
  { name: "openai-ish", re: /\bsk-[A-Za-z0-9_-]{20,}\b/ },
  { name: "aws-key", re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: "token-hex-assign", re: /token["']?\s*[:=]\s*["']?[a-f0-9]{40,}/i },
];

// Les réglages Xcode et YAML sont souvent sans guillemets. Dans le code,
// une expression telle que "let token = configuration.token" est légitime.
const PLIST = /<key>[^<]*(?:api_?key|secret|password|token)<\/key>\s*<string>([^<]*)<\/string>/gi;
// Une étiquette d'argument Swift ou de paramètre de test « token: » ne
// suffit pas seule. Contrôler les affectations et les clés JSON explicites.
const QUOTED = /(?:api_?key|secret|password|atelier_token|token(?=["']|\s*(?:=|:\s*String)))["']?(?:\s*:\s*String\??)?\s*[:=]\s*["']([^"'\r\n]*)["']/gi;
const BARE = /(?:api_?key|secret|password|token)["']?[ \t]*[:=][ \t]*([^"'\s;,#]+)/gi;
const CONFIG = /\.(xcconfig|pbxproj|ya?ml|sh)(?:\.example)?$/i;
function hasLiteral(text: string, pattern: RegExp) {
  for (const match of text.matchAll(pattern)) {
    const value = match[1].trim();
    if (value.length < 8 || /^(?:\[redacted\]|\$\([^)]+\)|\$\{[^}]+\}|\$[\w]+|\\\([^)]+\))$/i.test(value)) continue;
    return true;
  }
  return false;
}

function* walk(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIR.has(name)) continue;
    const path = join(dir, name);
    const st = lstatSync(path);
    if (st.isDirectory()) yield* walk(path);
    else if (st.isFile() && TEXT.test(name)) yield path;
  }
}

const hits: { file: string; pattern: string }[] = [];
for (const surface of ROOTS) {
  const root = join(ROOT, surface);
  let scanned = 0;
  try {
    if (!lstatSync(root).isDirectory()) throw new Error();
    for (const path of walk(root)) {
      const file = relative(ROOT, path);
      if (SKIP_FILE.has(file)) continue;
      const text = readFileSync(path, "utf8");
      scanned++;
      if (hasLiteral(text, PLIST)) hits.push({ file, pattern: "plist-secret" });
      if (hasLiteral(text, QUOTED) || (CONFIG.test(file) && hasLiteral(text, BARE))) {
        hits.push({ file, pattern: "env-assignment-secret" });
      }
      for (const { name, re } of PATTERNS) {
        if (re.test(text)) hits.push({ file, pattern: name });
      }
    }
    if (!scanned) hits.push({ file: surface, pattern: "no-files-checked" });
  } catch {
    hits.push({ file: surface, pattern: "scan-unavailable" });
  }
  console.log(`${surface}: ${scanned} files checked`);
}

if (hits.length) {
  console.error("mobile:check-secrets FAILED");
  for (const h of hits) console.error("  " + h.pattern + ": " + h.file);
  process.exit(1);
}
console.log("mobile:check-secrets OK");
