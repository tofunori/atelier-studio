// Les onglets survivent à leurs lecteurs. Une lecture simple peut rendre sa
// mémoire, un lecteur avec du travail en cours reste monté.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { resetFrameVisibility, syncFrameVisibility } from "../../lib/frameVisibility";
import { EmptyState } from "../ui/EmptyState";
import { SurfaceBar } from "../ui/SurfaceBar";
import { strings } from "./biblioModel";
import { plainText } from "./Inline";
import type { BiblioTab } from "./useBiblioTabs";
import { pdfOf, pdfViewerUrl } from "./viewer";
import { createReaderPool } from "./readerSleep";

function Reader({ tab: { item, target }, galleryUrl, active, track }: {
  tab: BiblioTab; galleryUrl: string; active: boolean; track: ReturnType<typeof createReaderPool>;
}) {
  const url = pdfViewerUrl(item, galleryUrl, target)!;
  const pdf = `${new URL(url).origin}/${pdfOf(item, target)!.key}`;
  const frame = useRef<HTMLIFrameElement>(null);
  const loaded = useRef(false);
  const shown = useRef({ pdf, target });
  const [src, setSrc] = useState(url);
  const [asleep, setAsleep] = useState(false);
  useEffect(() => {
    if (!frame.current) return;
    return track(frame.current, active, url, (resumeUrl) => {
      loaded.current = false;
      setSrc(resumeUrl);
      setAsleep(true);
    });
  }, [active, asleep, track, src, url]);
  useEffect(() => {
    const before = shown.current;
    shown.current = { pdf, target };
    // Le même PDF est déjà là : le lecteur va au passage sans se recharger.
    if (before.pdf === pdf && (src === url || (loaded.current && !target?.section))) {
      if (target && before.target !== target) {
        frame.current?.contentWindow?.postMessage({ type: "atelier-pdf-passage", page: target.page ?? null, quote: target.quote ?? "", annot: target.annot, sentence: target.sentence, reason: target.reason }, new URL(url).origin);
      }
      return;
    }
    loaded.current = false;
    setSrc(url);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `src` suit `url`, il ne le provoque pas
  }, [pdf, url, target]);
  if (asleep && !active) return null;
  return (
    <iframe
      ref={frame}
      className="biblio-frame atelier"
      data-atelier-role="biblio-pdf"
      src={src}
      title=""
      aria-label={plainText(item.title)}
      onLoad={({ currentTarget }) => {
        loaded.current = true;
        setAsleep(false);
        resetFrameVisibility(currentTarget);
        syncFrameVisibility(currentTarget.parentElement);
      }}
    />
  );
}

export function BiblioReaders({ tabs, active, galleryUrl, children }: {
  tabs: readonly BiblioTab[];
  active: string | null;
  galleryUrl: string;
  /** Ce que l'on fait de l'article ouvert : sur la barre du lecteur, ou sur la
   *  sienne quand il n'y a rien à lire. */
  children?: ReactNode;
}) {
  const s = strings();
  const [track] = useState(createReaderPool);
  return tabs.map((tab) => {
    const pdf = pdfOf(tab.item, tab.target);
    const readable = pdf && galleryUrl;
    return (
      <section
        key={tab.key}
        id={`biblio-panel-${tab.key}`}
        className={readable ? "biblio-reader" : "biblio-reader is-empty"}
        role="tabpanel"
        aria-labelledby={`biblio-tab-${tab.key}`}
        hidden={active !== tab.key}
      >
        {active === tab.key && <SurfaceBar className="biblio-reader-acts">{children}</SurfaceBar>}
        {readable ? <Reader tab={tab} galleryUrl={galleryUrl} active={active === tab.key} track={track} />
          : pdf ? <EmptyState title={s.noProject} /> : <EmptyState title={s.noPdfAttached} description={s.noPdfText} />}
      </section>
    );
  });
}
