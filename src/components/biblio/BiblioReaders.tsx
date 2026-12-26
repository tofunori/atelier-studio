// Les onglets survivent à leurs lecteurs. Une lecture simple peut rendre sa
// mémoire, un lecteur avec du travail en cours reste monté.
import { useCallback, useEffect, useRef, useState } from "react";
import { resetFrameVisibility, syncFrameVisibility } from "../../lib/frameVisibility";
import { EmptyState } from "../ui/EmptyState";
import { strings } from "./biblioModel";
import { plainText } from "./Inline";
import type { BiblioTab } from "./useBiblioTabs";
import { pdfOf, pdfViewerUrl } from "./viewer";
import { scheduleReaderSleep } from "./readerSleep";

function Reader({ tab: { key, item, target }, galleryUrl, active, recent }: {
  tab: BiblioTab; galleryUrl: string; active: boolean; recent: (key: string) => boolean;
}) {
  const url = pdfViewerUrl(item, galleryUrl, target)!;
  const pdf = `${new URL(url).origin}/${pdfOf(item, target)!.key}`;
  const frame = useRef<HTMLIFrameElement>(null);
  const loaded = useRef(false);
  const shown = useRef({ pdf, target });
  const [src, setSrc] = useState(url);
  const [asleep, setAsleep] = useState(false);
  useEffect(() => {
    if (active || asleep || !frame.current) return;
    return scheduleReaderSleep(frame.current, url, () => recent(key), (resumeUrl) => {
      loaded.current = false;
      setSrc(resumeUrl);
      setAsleep(true);
    });
  }, [active, asleep, key, recent, src, url]);
  useEffect(() => {
    const before = shown.current;
    shown.current = { pdf, target };
    // Le même PDF est déjà là : le lecteur va au passage sans se recharger.
    if (before.pdf === pdf && (src === url || (loaded.current && !target?.section))) {
      if (target && before.target !== target) {
        frame.current?.contentWindow?.postMessage({ type: "atelier-pdf-passage", page: target.page ?? null, quote: target.quote ?? "", annot: target.annot }, new URL(url).origin);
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

export function BiblioReaders({ tabs, active, galleryUrl }: { tabs: readonly BiblioTab[]; active: string | null; galleryUrl: string }) {
  const s = strings();
  // Conserver plus longtemps les deux articles qu'on compare.
  const latest = useRef<string[]>([]);
  useEffect(() => {
    if (active) latest.current = [active, ...latest.current.filter((key) => key !== active)].slice(0, 2);
  }, [active]);
  const recent = useCallback((key: string) => latest.current.includes(key), []);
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
        {readable ? <Reader tab={tab} galleryUrl={galleryUrl} active={active === tab.key} recent={recent} />
          : pdf ? <EmptyState title={s.noProject} /> : <EmptyState title={s.noPdfAttached} description={s.noPdfText} />}
      </section>
    );
  });
}
