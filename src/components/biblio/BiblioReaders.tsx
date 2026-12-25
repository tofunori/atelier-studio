// Les articles ouverts. Un lecteur reste monté tant que son onglet existe :
// page, zoom et annotation en cours survivent à un changement d'onglet.
import { useEffect, useRef, useState } from "react";
import { resetFrameVisibility, syncFrameVisibility } from "../../lib/frameVisibility";
import { EmptyState } from "../ui/EmptyState";
import { strings } from "./biblioModel";
import { plainText } from "./Inline";
import type { BiblioTab } from "./useBiblioTabs";
import { pdfOf, pdfViewerUrl } from "./viewer";

function Reader({ tab: { item, target }, galleryUrl }: { tab: BiblioTab; galleryUrl: string }) {
  const url = pdfViewerUrl(item, galleryUrl, target)!;
  const pdf = `${new URL(url).origin}/${pdfOf(item, target)!.key}`;
  const frame = useRef<HTMLIFrameElement>(null);
  const loaded = useRef(false);
  const shown = useRef({ pdf, target });
  const [src, setSrc] = useState(url);
  useEffect(() => {
    const before = shown.current;
    shown.current = { pdf, target };
    // Le même PDF est déjà là : le lecteur va au passage sans se recharger.
    if (before.pdf === pdf && (src === url || (loaded.current && !target?.section))) {
      if (target && before.target !== target) {
        frame.current?.contentWindow?.postMessage({ type: "atelier-pdf-passage", page: target.page ?? null, quote: target.quote ?? "", annot: target.annot }, "*");
      }
      return;
    }
    loaded.current = false;
    setSrc(url);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `src` suit `url`, il ne le provoque pas
  }, [pdf, url, target]);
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
        resetFrameVisibility(currentTarget);
        syncFrameVisibility(currentTarget.parentElement);
      }}
    />
  );
}

export function BiblioReaders({ tabs, active, galleryUrl }: { tabs: readonly BiblioTab[]; active: string | null; galleryUrl: string }) {
  const s = strings();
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
        {readable ? <Reader tab={tab} galleryUrl={galleryUrl} />
          : pdf ? <EmptyState title={s.noProject} /> : <EmptyState title={s.noPdfAttached} description={s.noPdfText} />}
      </section>
    );
  });
}
