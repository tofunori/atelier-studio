// Figure annotée dans un tour utilisateur : vignette, nom de la figure et
// badges numérotés, rien d'autre : le texte envoyé à l'agent (chemins, version,
// consignes) reste hors de l'écran (piste A choisie par Thierry, 2026-10-20).
import { useMemo } from "react";
import { parseFigureNotes } from "../../lib/figureAnnotation";
import type { FigureEnvelope } from "../../lib/figureEnvelope";
import { useLocalImage } from "../../hooks/useLocalImage";

export function FigureAnnotationCard(p: { envelope: FigureEnvelope; imageUrl?: string; imagePath?: string }) {
  const notes = useMemo(() => parseFigureNotes(p.envelope.text), [p.envelope.text]);
  const { url: thumb, onError } = useLocalImage(p.imagePath, p.imageUrl);
  return (
    <div className="user-annot">
      {thumb ? <img className="user-annot-thumb" src={thumb} alt="" onError={onError} /> : <span className="user-annot-thumb" aria-hidden="true" />}
      <div className="user-annot-body">
        <div className="user-annot-title" title={p.envelope.name}>{p.envelope.name}</div>
        {notes.length > 0 && (
          <ul className="user-annots">
            {notes.map((note) => (
              <li key={note.n}>
                <span className="user-annot-badge">{note.n}</span>
                <span>{note.text}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
