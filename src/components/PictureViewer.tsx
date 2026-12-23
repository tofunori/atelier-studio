// La visionneuse d'images de l'app (piste A choisie par Thierry le
// 2026-10-21 pour le noyau, étendue à toutes les images) : l'image grandit
// depuis son aperçu sur un voile givré qui couvre la fenêtre, barre en verre en
// haut. Échap, clic à côté ou ✕ ferment ; ← → parcourent les images du même
// ensemble ; molette (ou pincement) zoome vers le pointeur, glisser déplace,
// double-clic bascule entre « ajustée » et 100 %. Rien n'est copié dans le
// projet sans le bouton « enregistrer ».
import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronLeftIcon, ChevronRightIcon, MessageSquareIcon, MinusIcon, PlusIcon, XIcon } from "lucide-react";
import { useLocalImage } from "../hooks/useLocalImage";
import type { OpenedPictures, ShownPicture } from "../lib/pictures";
import { FigureGalleryBar } from "./FigureGalleryBar";
import { pictureText } from "./pictureText";
import { IconButton, RowButton } from "./ui";
import "./PictureViewer.css";

type View = { scale: number; x: number; y: number };
type Size = { w: number; h: number };

const Icon = {
  prev: <ChevronLeftIcon size={16} />,
  next: <ChevronRightIcon size={16} />,
  minus: <MinusIcon size={16} />,
  plus: <PlusIcon size={16} />,
  chat: <MessageSquareIcon size={16} />,
  close: <XIcon size={16} />,
};

const STEP = 1.25;
// Une petite capture ne remplit pas la fenêtre : au-delà du double de sa
// taille, on n'agrandit que du flou. Une image vectorielle reste nette.
const LARGEST_FIT = 2;
// Sortie : --motion-fast (120 ms) ; la fermeture attend la fin du fondu.
const OUT_MS = 120;

/** Point du pointeur, dans le repère du centre de la scène. */
function pointIn(stage: HTMLElement | null, event: { clientX: number; clientY: number }) {
  const s = stage?.getBoundingClientRect();
  return s ? { x: event.clientX - (s.left + s.width / 2), y: event.clientY - (s.top + s.height / 2) } : { x: 0, y: 0 };
}

/** Tab et ⇧Tab tournent dans la visionneuse au lieu d'en sortir. */
function keepFocusIn(host: HTMLElement | null, event: KeyboardEvent) {
  if (!host) return;
  const focusable = [...host.querySelectorAll<HTMLElement>("button:not([disabled]):not([tabindex='-1'])")];
  if (!focusable.length) return;
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  const active = document.activeElement;
  const inside = active instanceof HTMLElement && host.contains(active) && active !== host;
  if (event.shiftKey && (!inside || active === first)) { event.preventDefault(); last.focus(); }
  else if (!event.shiftKey && (!inside || active === last)) { event.preventDefault(); first.focus(); }
}

function reducedMotion(): boolean {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}

/** L'image dessinée dans l'aperçu : c'est d'elle que l'agrandissement part. */
function drawnIn(thumb: HTMLElement): Element {
  return thumb.querySelector("img, svg") ?? thumb;
}

/** L'aperçu a déjà l'image en mémoire : on la lui emprunte. */
function borrowedFrom(picture: ShownPicture): string | null {
  if (picture.src) return picture.src;
  const drawn = picture.thumb.isConnected ? drawnIn(picture.thumb) : null;
  return drawn instanceof HTMLImageElement ? drawn.currentSrc || drawn.src || null : null;
}

function isVector(picture: ShownPicture, url: string | null): boolean {
  return /^data:image\/svg/iu.test(url ?? "") || /\.svg(?:$|[?#])/iu.test(picture.path ?? picture.src ?? picture.name);
}

/** Une image vectorielle peut ne pas dire sa taille : l'aperçu donne alors ses
 *  proportions. */
function sizeOf(img: HTMLImageElement, thumb: HTMLElement): Size {
  if (img.naturalWidth && img.naturalHeight) return { w: img.naturalWidth, h: img.naturalHeight };
  const r = drawnIn(thumb).getBoundingClientRect();
  return { w: 1200, h: Math.round(1200 * (r.width && r.height ? r.height / r.width : 2 / 3)) };
}

export function PictureViewer({ pictures, start, over, onClose }: Pick<OpenedPictures, "pictures" | "start"> & {
  /** Ouverte depuis Question rapide : elle passe devant sa fenêtre. */
  over?: boolean;
  onClose: () => void;
}) {
  const [index, setIndex] = useState(start);
  const picture = pictures[index] ?? pictures[0];
  // Une fois par image : l'aperçu peut quitter l'écran pendant qu'on la regarde.
  const [borrowed, setBorrowed] = useState(() => borrowedFrom(picture));
  const { url, failed, broken } = useLocalImage(picture.path, borrowed);
  const [natural, setNatural] = useState<Size | null>(null);
  const [box, setBox] = useState<Size | null>(null);
  // null = ajustée à la fenêtre et centrée.
  const [view, setView] = useState<View | null>(null);
  const [animate, setAnimate] = useState(false);
  const [phase, setPhase] = useState<"enter" | "open" | "closing">("enter");
  const [dragging, setDragging] = useState(false);
  const root = useRef<HTMLDivElement | null>(null);
  const stage = useRef<HTMLDivElement | null>(null);
  const drag = useRef<{ id: number; x: number; y: number; view: View } | null>(null);

  useLayoutEffect(() => {
    const el = stage.current;
    if (!el) return;
    const measure = () => setBox({ w: el.clientWidth, h: el.clientHeight });
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => { root.current?.focus(); }, []);

  const room = natural && box && box.w > 0 && box.h > 0 ? Math.min(box.w / natural.w, box.h / natural.h) : 1;
  const fit = isVector(picture, url) ? room : Math.min(room, LARGEST_FIT);
  const current: View = view ?? { scale: fit, x: 0, y: 0 };
  const maxScale = Math.max(fit, 1) * 8;

  /** Position de l'aperçu, dans le repère du centre de la scène. Un aperçu
   *  recadré (vignette carrée) se couvre en entier, comme il se voit. */
  const fromThumb = useCallback((): View | null => {
    const host = stage.current;
    if (!picture.thumb.isConnected || !host || !natural) return null;
    const r = drawnIn(picture.thumb).getBoundingClientRect();
    const s = host.getBoundingClientRect();
    if (r.width === 0) return null;
    return {
      scale: Math.max(r.width / natural.w, r.height / natural.h),
      x: r.left + r.width / 2 - (s.left + s.width / 2),
      y: r.top + r.height / 2 - (s.top + s.height / 2),
    };
  }, [picture, natural]);

  // Ouverture : l'image part de son aperçu et grandit jusqu'à la fenêtre.
  useLayoutEffect(() => {
    if (phase !== "enter" || !box || (!natural && !failed)) return;
    const origin = reducedMotion() ? null : fromThumb();
    if (!origin) { setPhase("open"); return; }
    setAnimate(false);
    setView(origin);
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => { setAnimate(true); setView(null); setPhase("open"); });
    });
    return () => { cancelAnimationFrame(first); cancelAnimationFrame(second); };
  }, [phase, natural, failed, box, fromThumb]);

  const close = useCallback(() => {
    if (phase === "closing") return;
    if (reducedMotion()) { onClose(); return; }
    const origin = fromThumb();
    setAnimate(true);
    if (origin) setView(origin);
    setPhase("closing");
    window.setTimeout(onClose, OUT_MS);
  }, [phase, fromThumb, onClose]);

  const zoomTo = useCallback((scale: number, px = 0, py = 0, smooth = true) => {
    const next = Math.min(maxScale, Math.max(fit, scale));
    setAnimate(smooth);
    if (next - fit < 1e-3) { setView(null); return; }
    const from = view ?? { scale: fit, x: 0, y: 0 };
    const k = next / from.scale;
    setView({ scale: next, x: px - (px - from.x) * k, y: py - (py - from.y) * k });
  }, [view, fit, maxScale]);

  const go = useCallback((delta: number) => {
    if (pictures.length < 2) return;
    const next = (index + delta + pictures.length) % pictures.length;
    setAnimate(false);
    setView(null);
    setNatural(null);
    setBorrowed(borrowedFrom(pictures[next]));
    setIndex(next);
  }, [pictures, index]);

  // Les écouteurs natifs lisent toujours la dernière version des actions.
  const latest = useRef({ close, zoomTo, go, current, natural });
  useLayoutEffect(() => { latest.current = { close, zoomTo, go, current, natural }; });

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Tab") { keepFocusIn(root.current, event); return; }
      const { close, zoomTo, go, current } = latest.current;
      const keys: Record<string, () => void> = {
        Escape: close,
        ArrowLeft: () => go(-1),
        ArrowRight: () => go(1),
        "+": () => zoomTo(current.scale * STEP),
        "=": () => zoomTo(current.scale * STEP),
        "-": () => zoomTo(current.scale / STEP),
        "0": () => zoomTo(0),
      };
      const action = keys[event.key];
      if (!action || event.metaKey || event.ctrlKey || event.altKey) return;
      event.preventDefault();
      event.stopPropagation();
      action();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const { zoomTo, current, natural } = latest.current;
      if (!natural) return;
      const p = pointIn(stage.current, event);
      // Le pincement du trackpad arrive en molette avec ctrlKey et de petits pas.
      zoomTo(current.scale * Math.exp(-event.deltaY * (event.ctrlKey ? 0.01 : 0.002)), p.x, p.y, false);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  const onDoubleClick = (event: React.MouseEvent) => {
    if (view) { zoomTo(0); return; }
    const p = pointIn(stage.current, event);
    zoomTo(fit < 0.95 ? 1 : fit * 2, p.x, p.y);
  };

  const onPointerDown = (event: React.PointerEvent<HTMLImageElement>) => {
    if (!view || event.button !== 0) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, view };
    setDragging(true);
    setAnimate(false);
  };
  const onPointerMove = (event: React.PointerEvent<HTMLImageElement>) => {
    const d = drag.current;
    if (!d || d.id !== event.pointerId) return;
    setView({ ...d.view, x: d.view.x + event.clientX - d.x, y: d.view.y + event.clientY - d.y });
  };
  const endDrag = () => { drag.current = null; setDragging(false); };

  const text = pictureText();
  const { name, path, threadId, cell } = picture;
  const cite = () => {
    window.dispatchEvent(new CustomEvent("chat-compose-append", {
      detail: { text: cell != null ? text.cite(cell, path ?? "") : path, threadId },
    }));
    close();
  };

  const fitted = view == null;
  const several = pictures.length > 1;
  const zoomLabel = fitted ? text.fit : `${Math.round(current.scale * 100)} %`;
  const actions = picture.actions ? picture.actions(close) : path && threadId ? (
    <>
      <IconButton label={text.chat} title={text.chat} onClick={cite}>{Icon.chat}</IconButton>
      <FigureGalleryBar path={path} threadId={threadId} cell={cell} size="m" onOpened={close} />
    </>
  ) : null;

  return createPortal(
    <div ref={root} className="picture-viewer" data-state={phase} data-zoomed={!fitted || undefined} data-over={over || undefined}
      data-page-cover="" role="dialog" aria-modal="true" aria-label={text.viewer(name)} tabIndex={-1} data-testid="picture-viewer">
      <RowButton className="picture-viewer-scrim" aria-label={text.close} tabIndex={-1} onClick={close} />
      <div ref={stage} className="picture-viewer-stage">
        {failed ? <p className="picture-viewer-missing">{text.missing(name)}</p> : url ? (
          <img
            key={`${index}:${url}`}
            className="picture-viewer-img"
            src={url}
            alt={name}
            draggable={false}
            data-animate={animate || undefined}
            data-zoomed={!fitted || undefined}
            data-dragging={dragging || undefined}
            style={{
              width: natural?.w,
              height: natural?.h,
              visibility: natural ? "visible" : "hidden",
              transform: `translate(-50%, -50%) translate(${current.x}px, ${current.y}px) scale(${current.scale})`,
              ["--picture-scale" as string]: current.scale,
            }}
            onLoad={(event) => setNatural(sizeOf(event.currentTarget, picture.thumb))}
            onError={broken}
            onDoubleClick={onDoubleClick}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
          />
        ) : null}
      </div>
      <div className="picture-viewer-bar" role="toolbar" aria-label={text.tools}>
        <span className="picture-viewer-name" title={path ?? name}>{name}</span>
        {picture.meta ? <span className="picture-viewer-meta">{picture.meta}</span> : null}
        <span className="picture-viewer-sep" aria-hidden="true" />
        {several ? <>
          <IconButton label={text.previous} title={text.previous} onClick={() => go(-1)}>{Icon.prev}</IconButton>
          <span className="picture-viewer-count">{index + 1} / {pictures.length}</span>
          <IconButton label={text.next} title={text.next} onClick={() => go(1)}>{Icon.next}</IconButton>
          <span className="picture-viewer-sep" aria-hidden="true" />
        </> : null}
        <IconButton label={text.zoomOut} title={text.zoomOut} disabled={fitted}
          onClick={() => zoomTo(current.scale / STEP)}>{Icon.minus}</IconButton>
        <RowButton className="picture-viewer-zoom" title={text.fitTitle} aria-label={text.fitTitle}
          onClick={() => zoomTo(0)}>{zoomLabel}</RowButton>
        <IconButton label={text.zoomIn} title={text.zoomIn} disabled={current.scale >= maxScale}
          onClick={() => zoomTo(current.scale * STEP)}>{Icon.plus}</IconButton>
        <span className="picture-viewer-sep" aria-hidden="true" />
        {/* Une image ne reprend pas l'état des boutons de la précédente. */}
        <Fragment key={index}>{actions}</Fragment>
        <IconButton label={text.close} title={text.close} onClick={close}>{Icon.close}</IconButton>
      </div>
      <p className="picture-viewer-hint">{several ? text.hintSeveral : text.hint}</p>
    </div>,
    document.body,
  );
}
