// Une référence dans le chat : sa puce, et ce que l'agent en lit.
import { zoteroDataDir, zoteroStoragePath } from "../../../lib/integrations";
import { showSuccess } from "../../ui";
import { loadArticle } from "../store";
import type { ArticleDetail, LibraryItem } from "../types";
import { refOf } from "./gallery";
import { strings } from "./strings";

const ABSTRACT = 900;

/** « Solberg et al. 2022 », « Solberg et Nakamura 2022 ». */
export function shortName({ authors, year, title }: LibraryItem): string {
  const [first, second] = authors;
  const names = authors.length > 2 ? `${first} et al.` : second ? `${first} ${strings().and} ${second}` : first;
  return [names || title.slice(0, 60), year].filter(Boolean).join(" ");
}

export function agentText(item: LibraryItem, detail: ArticleDetail | null): string {
  const names = detail?.creators.filter(({ role }) => role === (item.editors ? "editor" : "author")).map(({ first, last }) => [first, last].filter(Boolean).join(" "));
  const { abstract } = detail ?? {};
  return [
    "Référence de la bibliothèque Zotero de l'utilisateur :",
    `- Titre : ${item.title}`,
    `- ${item.editors ? "Sous la direction de" : "Auteurs"} : ${(names?.length ? names : item.authors).join(", ")}`,
    item.year && `- Année : ${item.year}`,
    item.source && `- Source : ${item.source}`,
    item.doi && `- DOI : ${item.doi}`,
    item.pdf ? `- PDF : ${zoteroStoragePath(zoteroDataDir(), item.pdf.key, item.pdf.file)}` : "- Pas de PDF",
    `- Pour lire l'article, le citer ou voir ses annotations : outil atelier_library, article="${refOf(item)}"`,
    abstract && `- Résumé : ${abstract.length > ABSTRACT ? `${abstract.slice(0, ABSTRACT)}…` : abstract}`,
  ].filter(Boolean).join("\n");
}

/** Une puce par référence ; une puce déjà là ne se double pas (App). */
export async function citeInChat(items: readonly LibraryItem[]): Promise<void> {
  const details = await Promise.all(items.map(loadArticle));
  items.forEach((item, i) => window.dispatchEvent(new CustomEvent("atelier-add-to-chat-citation", {
    detail: { key: refOf(item), label: shortName(item), text: agentText(item, details[i]) },
  })));
  void showSuccess(strings().inChat(items.length));
}
