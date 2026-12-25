// Ce que ce chat permet déjà, sous les modes du cadenas : un « toujours » par
// rangée, qui se retire d'un clic. Le serveur les garde sur la fiche du chat
// (permissions.rs) : ceux d'Atelier valent pour tout agent, les autres sont
// écrits à la façon de l'agent (Claude, Antigravity, Codex).
import { useLayoutEffect, useRef } from "react";
import { XIcon } from "lucide-react";
import { french } from "../../lib/frenchSpaces";
import { getResolvedLanguage, t } from "../../lib/i18n";
import { homePaths } from "../../lib/requestText";
import type { GrantId, PermissionGrants } from "../../lib/ws";
import { IconButton } from "../ui";
import { MenuTitle } from "./composerMenuParts";
import "./ChatGrants.css";

const FR = french({
  title: "Permis dans ce chat",
  remove: (what: string) => `Retirer : ${what}`,
  atelier: "Outils d’Atelier : lire et afficher",
  read: (where: string) => `Lire dans ${where}`,
  edit: (where: string) => `Modifier dans ${where}`,
  work: (where: string) => `Travailler dans ${where}`,
  open: (host: string) => `Ouvrir ${host}`,
  search: "Chercher sur le web",
  tools: {
    atelier_sessions: "Chats liés", atelier_widget: "Widgets", atelier_widget_guide: "Widgets",
    atelier_python: "Python", atelier_compute: "Calculs", atelier_docx: "Documents Word",
    atelier_notebook: "Cahiers Jupyter", atelier_revision: "Révisions LaTeX", atelier_annotate: "Annotations",
    atelier_library: "Bibliothèque Zotero",
  } as Record<string, string>,
});
const EN: typeof FR = {
  title: "Allowed in this chat",
  remove: (what) => `Remove: ${what}`,
  atelier: "Atelier’s tools: read and display",
  read: (where) => `Read in ${where}`,
  edit: (where) => `Edit in ${where}`,
  work: (where) => `Work in ${where}`,
  open: (host) => `Open ${host}`,
  search: "Search the web",
  tools: {
    atelier_sessions: "Linked chats", atelier_widget: "Widgets", atelier_widget_guide: "Widgets",
    atelier_python: "Python", atelier_compute: "Compute jobs", atelier_docx: "Word documents",
    atelier_notebook: "Jupyter notebooks", atelier_revision: "LaTeX revisions", atelier_annotate: "Annotations",
    atelier_library: "Zotero library",
  },
};
const words = () => (getResolvedLanguage() === "fr" ? FR : EN);

/** Un dossier permis : `//Users/moi/Donnees/**` → `~/Donnees`. */
const place = (path: string) => homePaths(path.replace(/^\/\//, "/").replace(/\/\*\*$/, ""));

type Words = { text: string; code?: boolean };

/** `mcp__serveur__outil` (Claude, Codex), `mcp:mcp_serveur_outil` (Antigravity,
 *  où seul le serveur d'Atelier se sépare à coup sûr de son outil). */
function toolWords(rule: string): string | null {
  const [, server, tool] = /^(?:mcp:)?mcp__?(?:(.+?)(?:__|_(?=atelier_)))?(.+)$/.exec(rule) ?? [];
  if (!tool) return null;
  const ours = server?.replace(/_/g, "-") === "atelier-sessions" ? words().tools[tool] : undefined;
  return ours ?? t("interaction.title-tool", { name: server ? `${server}/${tool}` : tool });
}

/** Une règle, dite en clair ; sinon telle que l'agent l'écrit. */
function ruleWords(rule: string): Words {
  const w = words();
  if (rule === "Atelier(lire)") return { text: w.atelier };
  if (rule === "WebSearch") return { text: w.search };
  if (rule.startsWith("cmd:")) return { text: rule.slice(4), code: true };
  const tool = toolWords(rule);
  if (tool) return { text: tool };
  const [, name, escaped] = /^(\w+)\((.*)\)$/s.exec(rule) ?? [];
  const content = escaped?.replace(/\\([\\()])/g, "$1");
  if (name === "Bash") return { text: content, code: true };
  if (name === "WebFetch") return { text: w.open(content.replace(/^domain:/, "")) };
  if (name === "Read") return { text: w.read(place(content)) };
  if (name === "Edit" || name === "Write") return { text: w.edit(place(content)) };
  return { text: rule, code: true };
}

export default function ChatGrants({ grants, provider, onForget }: {
  grants: PermissionGrants;
  provider: string;
  onForget: (grant: GrantId) => void;
}) {
  const w = words();
  const kept = [grants.atelier, grants[provider]];
  const rules = new Set(kept.flatMap((some) => some?.rules ?? []));
  const directories = new Set(kept.flatMap((some) => some?.directories ?? []));
  const rows: (Words & { key: string; id: GrantId })[] = [
    ...[...rules].map((rule) => ({ ...ruleWords(rule), key: `r:${rule}`, id: { rule } })),
    ...[...directories].map((directory) => ({ text: w.work(place(directory)), key: `d:${directory}`, id: { directory } })),
  ];

  // Au clavier, la rangée retirée laisse la main à celle qui prend sa place.
  const list = useRef<HTMLUListElement>(null);
  const leaving = useRef<{ key: string; index: number } | null>(null);
  useLayoutEffect(() => {
    const gone = leaving.current;
    if (!gone || rows.some((row) => row.key === gone.key)) return;
    leaving.current = null;
    const left = list.current?.querySelectorAll("button");
    if (left?.length) left[Math.min(gone.index, left.length - 1)].focus();
  });

  if (!rows.length) return null;
  return (
    <section className="chat-grants" aria-label={w.title}>
      <h3 className="chat-grants-title"><MenuTitle>{w.title}</MenuTitle></h3>
      <ul ref={list} className="cm-card">
        {rows.map((row, index) => (
          <li key={row.key} className="chat-grant">
            {row.code ? <code title={row.text}>{row.text}</code> : <span title={row.text}>{row.text}</span>}
            <IconButton
              size="s"
              label={w.remove(row.text)}
              onClick={() => { leaving.current = { key: row.key, index }; onForget(row.id); }}
            >
              <XIcon size={12} />
            </IconButton>
          </li>
        ))}
      </ul>
    </section>
  );
}
