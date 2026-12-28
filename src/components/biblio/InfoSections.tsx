// Ce que la fiche dit sous l'adresse de l'article : tout vient d'un coup, avec
// la réponse du serveur, pour que rien ne se déplace.
import { useState, type ReactNode } from "react";
import { RowButton } from "../ui/RowButton";
import { BiblioFiling } from "./BiblioFiling";
import { strings } from "./biblioModel";
import { CitedIn } from "./cite/CitedIn";
import { Excerpt } from "./Excerpt";
import { Inline } from "./Inline";
import { markStyle } from "./markColor";
import { pathOf, type Folder, type Place, type Places } from "./places";
import type { ArticleAnnotation, ArticleDetail, LibraryItem, PassageTarget } from "./types";
import type { Filing } from "./useFiling";

const FIRST = 3;

function Section({ title, count, action, children }: { title: string; count?: number; action?: ReactNode; children: ReactNode }) {
  return (
    <section>
      <header>
        <h3>{title}</h3>
        {!!count && <span className="biblio-n">·&nbsp;{count}</span>}
        {action}
      </header>
      {children}
    </section>
  );
}

function Annotation({ annotation, onOpen }: { annotation: ArticleAnnotation; onOpen: () => void }) {
  const s = strings();
  const { text, note, color, claude, label, page, kind } = annotation;
  return (
    <RowButton className="biblio-annotation" onClick={onOpen}>
      <span className="biblio-quote" style={markStyle(color)}>
        {text ? <Inline text={text} /> : !note && (kind === "ink" ? s.drawing : s.image)}
        {note && <span className="biblio-annotation-note"><Inline text={note} /></span>}
      </span>
      <span className="biblio-page">{claude && "Claude · "}{label ? s.pageLabel(label) : s.page(page)}</span>
    </RowButton>
  );
}

function Annotations({ item, annotations, onPassage }: { item: LibraryItem; annotations: ArticleAnnotation[]; onPassage: (target: PassageTarget) => void }) {
  const s = strings();
  const [all, setAll] = useState(false);
  return (
    <Section
      title={s.annotations}
      count={annotations.length}
      action={annotations.length > FIRST && (
        <RowButton className="biblio-link" aria-expanded={all} onClick={() => setAll(!all)}>{all ? s.seeLess : s.seeAll}</RowButton>
      )}
    >
      {(all ? annotations : annotations.slice(0, FIRST)).map((annotation) => (
        <Annotation
          key={annotation.id}
          annotation={annotation}
          onOpen={() => onPassage({
            key: item.key, pdfKey: annotation.pdf, pdfFile: annotation.file, page: annotation.page, quote: annotation.text, annot: annotation.id,
          })}
        />
      ))}
    </Section>
  );
}

function Tags({ item, onTag }: { item: LibraryItem; onTag: (tag: string) => void }) {
  const s = strings();
  const [auto, setAuto] = useState(false);
  const { tags = [], autoTags = [] } = item;
  return (
    <Section title={s.tags}>
      <div className="biblio-tags">
        {(auto ? [...tags, ...autoTags] : tags).map((tag) => (
          <RowButton key={tag} className="biblio-tag" onClick={() => onTag(tag)}>{tag}</RowButton>
        ))}
        {autoTags.length > 0 && !auto && <RowButton className="biblio-link" onClick={() => setAuto(true)}>{s.autoTagCount(autoTags.length)}</RowButton>}
      </div>
    </Section>
  );
}

/** Ses collections ; celui d'un groupe que rien ne range y est, dans le groupe. */
function foldersOf(item: LibraryItem, { byPlace }: Places): Folder[] {
  const wanted: Place[] = item.collections?.length ? item.collections.map((id): Place => `collection:${id}`) : [`library:${item.library}`];
  return wanted.flatMap((place) => byPlace.get(place) ?? []);
}

export function InfoSections({ item, detail, places, filing, galleryUrl, onPassage, onTag, onPlace }: {
  item: LibraryItem;
  detail: ArticleDetail | null;
  places: Places;
  filing: Filing;
  galleryUrl: string;
  onPassage: (target: PassageTarget) => void;
  onTag: (tag: string) => void;
  onPlace: (place: Place) => void;
}) {
  const s = strings();
  const folders = foldersOf(item, places);
  const files = detail?.files.filter(({ state }) => state === "ok") ?? [];
  return (
    <>
      {files.length > 1 && (
        <Section title={s.files}>
          {files.map(({ key, file, title }) => (
            <RowButton key={key} className="biblio-line" title={file} onClick={() => onPassage({ key: item.key, pdfKey: key, pdfFile: file })}>
              <span>{title || file}</span>
            </RowButton>
          ))}
        </Section>
      )}
      {!!detail?.annotations.length && <Annotations item={item} annotations={detail.annotations} onPassage={onPassage} />}
      {!!detail?.notes.length && (
        <Section title={s.notes} count={detail.notes.length > 1 ? detail.notes.length : undefined}>
          {detail.notes.map((note) => <Excerpt key={note.key} text={note.text} lines={3} />)}
        </Section>
      )}
      {detail?.abstract && <Section title={s.abstract}><Excerpt text={detail.abstract} lines={6} /></Section>}
      {(item.tags || item.autoTags) && <Tags item={item} onTag={onTag} />}
      <Section
        title={s.filedIn}
        action={<BiblioFiling item={item} places={places} filing={filing}><RowButton className="biblio-link">{s.file}</RowButton></BiblioFiling>}
      >
        {folders.map((folder) => (
          <RowButton key={folder.place} className="biblio-line" onClick={() => onPlace(folder.place)}>
            {pathOf(folder).map(({ place, name }, i) => <span key={place}>{i > 0 && <i>›</i>}{name}</span>)}
          </RowButton>
        ))}
      </Section>
      <CitedIn item={item} galleryUrl={galleryUrl} />
    </>
  );
}
