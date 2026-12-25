import { useEffect, useState } from "react";
import { RowButton } from "../../ui/RowButton";
import type { LibraryItem } from "../types";
import { openCitation, type CitingDocument } from "./documents";
import { ask, refOf } from "./gallery";
import { strings } from "./strings";

/** « Cité dans » : les documents du projet qui citent l'article, et combien de
 *  fois. Rien tant qu'il n'y a rien ; dernière section de la fiche, pour que
 *  son arrivée ne déplace rien. */
export function CitedIn({ item, galleryUrl }: { item: LibraryItem; galleryUrl: string }) {
  const [found, setFound] = useState<{ ref: string; documents: CitingDocument[] } | null>(null);
  const ref = refOf(item);
  useEffect(() => {
    let current = true;
    const read = () => ask<CitingDocument[]>(galleryUrl, `/cite/in?item=${encodeURIComponent(ref)}`)
      .then((documents) => { if (current) setFound({ ref, documents }); }, () => {});
    void read();
    // Un document changé ailleurs, ou un onglet qu'on vient de quitter.
    window.addEventListener("focus", read);
    window.addEventListener("atelier-documents", read);
    return () => {
      current = false;
      window.removeEventListener("focus", read);
      window.removeEventListener("atelier-documents", read);
    };
  }, [ref, galleryUrl]);

  const documents = found?.ref === ref ? found.documents : [];
  if (!documents.length) return null;
  const s = strings();
  return (
    <section>
      <header><h3>{s.citedIn}</h3></header>
      {documents.map((document) => (
        <RowButton key={document.path} className="biblio-line" title={document.path} onClick={() => openCitation(document)}>
          <span>{document.name}</span>
          <span className="biblio-note">{s.times(document.count)}</span>
        </RowButton>
      ))}
    </section>
  );
}
