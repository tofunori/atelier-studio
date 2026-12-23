// ESSAI TEMPORAIRE : profil fictif pour l'essai sur Mac (retiré avant la PR).
const fs = require("fs"), path = require("path"), crypto = require("crypto"), os = require("os");
const H = os.homedir(), APP = path.join(H, "Library/Application Support/atelier-studio"), G = path.join(H, "projets-essai/Glacier-Exemple");
fs.mkdirSync(path.join(APP, "harness-history"), { recursive: true });
fs.mkdirSync(G, { recursive: true });
fs.writeFileSync(path.join(G, "notes.md"), "# Notes\n");
const now = Date.now(), threads = [];
const fil = (id, title, minutes, question, reponse) => {
  const iso = new Date(now - minutes * 60e3).toISOString();
  threads.push({ id, title, projectRoot: G, provider: "claude", sessionId: `sess-${id}`, status: "idle", updatedAt: iso, createdAt: iso });
  const lignes = [JSON.stringify({ schemaVersion: 1, threadId: id, epoch: `ep-${id}`, createdAt: iso })];
  [{ kind: "user", text: question }, { kind: "text", text: reponse }, { kind: "done", ok: true, result: reponse, projectRoot: G, filesChanged: [], usage: {} }].forEach((e, i) => {
    const ts = now - minutes * 60e3 + i * 1000;
    lignes.push(JSON.stringify({ ...e, ts, meta: { schemaVersion: 1, eventId: `${id}-e${i}`, provider: "claude", threadId: id, turnId: `${id}-t1`, sequence: i + 1, ts, durable: true, origin: "provider" } }));
  });
  fs.writeFileSync(path.join(APP, "harness-history", crypto.createHash("sha256").update(id).digest("hex") + ".jsonl"), lignes.join("\n") + "\n");
};
fil("th-tendance", "Vérifier la tendance", 6, "La tendance tient-elle sans 2021 ?", "Oui, la pente change à peine.");
fil("th-fig3", "Refaire la figure 3", 50, "Refais la carte en 180 mm.", "La carte fait maintenant 180 mm de large.");
fil("th-coauteur", "Réponses au coauteur", 180, "Propose des réponses courtes.", "Voici deux réponses courtes.");
fs.writeFileSync(path.join(APP, "threads.json"), JSON.stringify(threads, null, 1));
fs.writeFileSync(path.join(APP, "ui.json"), JSON.stringify({
  "atelier-studio.projects": JSON.stringify([G]),
  "atelier-studio.settings": JSON.stringify({ theme: "dark", language: "fr" }),
  "atelier-studio.tour": "done",
}));
// Faux agent : une réponse complète, sans réseau.
const bin = path.join(H, ".local/bin"); fs.mkdirSync(bin, { recursive: true });
fs.writeFileSync(path.join(bin, "claude"), `#!/bin/sh
case "$1" in --version) echo "2.1.283 (Claude Code)"; exit 0;; auth) echo '{"loggedIn": true, "email": "essai@exemple.org", "subscriptionType": "max"}'; exit 0;; esac
exec "${process.execPath}" "${path.join(__dirname, "faux-claude.cjs")}" "$@"
`, { mode: 0o755 });
console.log("fils", threads.length);
