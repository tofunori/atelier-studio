// Figure annotée dans un tour utilisateur : vignette, nom de la figure et
// badges numérotés, rien d'autre : le texte envoyé à l'agent (chemins, version,
// consignes) reste hors de l'écran (piste A choisie par Thierry, 2026-10-20).
import { useMemo } from "react";
import { useLocalImage } from "../../hooks/useLocalImage";
import { parseFigureNotes } from "../../lib/figureAnnotation";
import type { SentFigure } from "../../lib/sentMessage";
import { PictureButton } from "../Pictures";

export function FigureAnnotationCard({ figure }: { figure: SentFigure }) {
  const notes = useMemo(() => figure.notes ?? parseFigureNotes(figure.envelope ?? ""), [figure]);
  const { url, broken } = useLocalImage(figure.image?.path, figure.image?.src);
  return (
    <div className="user-annot">
      {url ? (
        <PictureButton className="user-annot-thumb" picture={{ name: figure.name, path: figure.image?.path, threadId: null }}>
          <img src={url} alt="" draggable={false} onError={broken} />
        </PictureButton>
      ) : <span className="user-annot-thumb" aria-hidden="true" />}
      <div className="user-annot-body">
        <div className="user-annot-title" title={figure.name}>{figure.name}</div>
        {notes.length > 0 && (
          <ul className="user-annots">
            {notes.map((note) => (
              <li key={note.n} className={note.n ? undefined : "is-whole"}>
                {note.n > 0 && <span className="user-annot-badge">{note.n}</span>}
                <span>{note.text}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
