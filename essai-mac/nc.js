// ESSAI TEMPORAIRE : lit le centre de notifications par l'accessibilité.
//   osascript -l JavaScript nc.js arbre
//   osascript -l JavaScript nc.js ou "<texte>"      → « x y » du centre de la bannière
//   osascript -l JavaScript nc.js action "<texte>" "<motif d'action>"
function run(argv) {
  const se = Application("System Events");
  const lire = (f, d) => { try { const v = f(); return v === null || v === undefined ? d : v; } catch (e) { return d; } };
  const p = se.processes.byName("NotificationCenter");
  const tous = [];
  const erreurs = [];
  let fenetres = [];
  try { fenetres = p.windows(); } catch (e) { erreurs.push(String(e)); }
  for (const w of fenetres) {
    tous.push(w);
    try { for (const e of w.entireContents()) tous.push(e); } catch (e) { erreurs.push(String(e)); }
  }
  const fiches = tous.map((e) => ({
    e, role: lire(() => e.role(), ""), sous: lire(() => e.subrole(), ""), desc: lire(() => e.description(), ""), nom: lire(() => e.name(), ""),
    valeur: String(lire(() => e.value(), "")).slice(0, 80), pos: lire(() => e.position(), null), taille: lire(() => e.size(), null),
    actions: lire(() => e.actions().map((a) => a.name() + "/" + a.description()), []),
  }));
  const texte = (f) => [f.desc, f.nom, f.valeur].join(" ");
  if (argv[0] === "arbre") return [...erreurs, ...fiches.map(({ e, ...f }) => JSON.stringify(f))].join("\n") || "aucune fenêtre";
  const boites = fiches.filter((f) => /AXNotificationCenter/.test(f.sous));
  const dedans = (f) => fiches.filter((g) => g.pos && f.pos && g.pos[0] >= f.pos[0] && g.pos[1] >= f.pos[1] && g.pos[0] + g.taille[0] <= f.pos[0] + f.taille[0] && g.pos[1] + g.taille[1] <= f.pos[1] + f.taille[1]);
  const cible = boites.find((f) => texte(f).includes(argv[1]) || dedans(f).some((g) => texte(g).includes(argv[1])));
  if (!cible) return "introuvable";
  if (argv[0] === "ou") return `${Math.round(cible.pos[0] + cible.taille[0] / 2)} ${Math.round(cible.pos[1] + cible.taille[1] / 2)}`;
  const a = lire(() => cible.e.actions(), []).find((x) => new RegExp(argv[2], "i").test(x.name() + " " + x.description()));
  if (!a) return "action introuvable : " + cible.actions.join(" | ");
  a.perform();
  return "fait : " + argv[2];
}
