// Générateur : une image à partir d'une description. La barre dit avec quoi et
// à quel prix, la scène montre la dernière image, un seul champ sert à en
// demander une autre ou à changer celle-ci. Le serveur l'enregistre dans
// « generated » : la galerie la montre ensuite comme toute autre figure.
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { LayoutGridIcon } from "lucide-react";
import { french } from "../lib/frenchSpaces";
import { getResolvedLanguage } from "../lib/i18n";
import { formatNumber } from "../lib/formatNumber";
import { formatRunDuration } from "../lib/notebookRun";
import { shortcutLabel } from "../lib/shortcutLabel";
import { Button, EmptyState, IconButton, InlineNotice, RowButton, SegmentedControl, Spinner } from "./ui";
import { BarGap, SurfaceBar, SurfaceFoot } from "./ui/SurfaceBar";
import { Textarea } from "./shadcn/textarea";
import "./GeneratorSurface.css";

type Size = "1K" | "2K";
type Generated = { projectRoot?: string; path: string | null; prompt?: string; error?: string };
type Run = { startedAt: number; from: string | null };

/** Prix d'une image chez BytePlus (docs.byteplus.com, « model-pricing », lu en
 *  décembre 2026) : le tarif double au-delà de 2,61 millions de pixels. */
const PRICE: Record<Size, number> = { "1K": 0.045, "2K": 0.09 };

/** Le vrai signal de fin est le message du serveur ; ceci n'est qu'un filet. */
const GIVE_UP_MS = 480_000;

const FR = french({
  size: "Taille de l’image",
  price: (n: string) => `≈ ${n} $ US par image`,
  field: "Description de l’image",
  first: "Schéma en coupe d’un glacier, zones d’accumulation et d’ablation…",
  next: "Décris une autre image, ou ce qu’il faut changer dans celle-ci…",
  generate: "Générer",
  another: "Nouvelle image",
  change: "Modifier l’image",
  generating: "Génération en cours",
  changing: "Modification en cours",
  usual: "une à trois minutes d’ordinaire",
  open: "Ouvrir dans la galerie",
  emptyTitle: "Décris une image",
  emptyText: "Schéma, coupe, illustration : elle est enregistrée dans « generated » et paraît dans la galerie.",
  timeout: "Pas de réponse après 8 minutes. Réessaie.",
  offline: "Atelier n’est pas connecté à son serveur. Réessaie dans un instant.",
  failed: "La génération a échoué.",
  key: "Il manque la clé BytePlus : variable ARK_API_KEY, ou entrée « byteplus-images » de api_providers.json.",
});

const EN: typeof FR = {
  size: "Image size",
  price: (n) => `≈ US$${n} per image`,
  field: "Image description",
  first: "Cross-section of a glacier, accumulation and ablation zones…",
  next: "Describe another image, or what to change in this one…",
  generate: "Generate",
  another: "New image",
  change: "Change this image",
  generating: "Generating",
  changing: "Changing the image",
  usual: "usually one to three minutes",
  open: "Open in the gallery",
  emptyTitle: "Describe an image",
  emptyText: "Diagram, cross-section, illustration: it is saved in “generated” and shows up in the gallery.",
  timeout: "No answer after 8 minutes. Try again.",
  offline: "Atelier is not connected to its server. Try again in a moment.",
  failed: "The generation failed.",
  key: "The BytePlus key is missing: ARK_API_KEY variable, or “byteplus-images” entry in api_providers.json.",
};

function relativeTo(root: string, path: string): string | null {
  return path.startsWith(`${root}/`) ? path.slice(root.length + 1) : null;
}

/** Adresse d'un fichier du projet chez la galerie (même origine que ses pages). */
function galleryAddress(rel: string, galleryUrl: string): string | null {
  try {
    return `${new URL(galleryUrl).origin}/${rel.split("/").map(encodeURIComponent).join("/")}`;
  } catch {
    return null;
  }
}

/** Le temps qui passe, à la seconde : « 7 s », puis « 1 min 12 s ». */
const elapsed = (ms: number, lang: string) =>
  ms < 10_000 ? `${Math.max(0, Math.floor(ms / 1000))} s` : formatRunDuration(ms, lang);

export default function GeneratorSurface({ ws, projectRoot, galleryUrl }: {
  ws: WebSocket | null;
  projectRoot: string;
  galleryUrl: string;
}) {
  // Un projet, un générateur : en changer ne laisse ni image ni attente de l'autre.
  return <ProjectGenerator key={projectRoot} ws={ws} projectRoot={projectRoot} galleryUrl={galleryUrl} />;
}

function ProjectGenerator({ ws, projectRoot, galleryUrl }: Parameters<typeof GeneratorSurface>[0]) {
  const lang = getResolvedLanguage();
  const s = lang === "en" ? EN : FR;
  const [text, setText] = useState("");
  const [size, setSize] = useState<Size>("2K");
  const [run, setRun] = useState<Run | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [image, setImage] = useState<{ path: string; rel: string; prompt: string } | null>(null);
  const [pixels, setPixels] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const giveUp = useRef(0);

  useEffect(() => {
    const onGenerated = (event: Event) => {
      const message = (event as CustomEvent<Generated>).detail;
      if (message.projectRoot && message.projectRoot !== projectRoot) return;
      window.clearTimeout(giveUp.current);
      setRun(null);
      const rel = message.path ? relativeTo(projectRoot, message.path) : null;
      if (message.error || !message.path || !rel) {
        setError(/clé API BytePlus/.test(message.error ?? "") ? s.key : message.error || s.failed);
        return;
      }
      setError(null);
      setPixels(null);
      setImage({ path: message.path, rel, prompt: message.prompt ?? "" });
      // C'est la page, qui connaît l'adresse de la galerie, qui lui dit de relire.
      const rescan = galleryAddress("rescan", galleryUrl);
      if (rescan) fetch(rescan, { method: "POST" }).catch(() => {});
    };
    window.addEventListener("image-generated", onGenerated);
    return () => window.removeEventListener("image-generated", onGenerated);
  }, [projectRoot, galleryUrl, s]);

  useEffect(() => () => window.clearTimeout(giveUp.current), []);

  useEffect(() => {
    if (!run) return;
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(tick);
  }, [run]);

  const prompt = text.trim();

  function launch(from: string | null) {
    if (!prompt || run) return;
    if (ws?.readyState !== WebSocket.OPEN) { setError(s.offline); return; }
    ws.send(JSON.stringify({ type: "generateImage", prompt, size, editFrom: from ?? undefined, projectRoot }));
    const startedAt = Date.now();
    setNow(startedAt);
    setRun({ startedAt, from });
    setError(null);
    window.clearTimeout(giveUp.current);
    giveUp.current = window.setTimeout(() => { setRun(null); setError(s.timeout); }, GIVE_UP_MS);
  }

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
    event.preventDefault();
    launch(null);
  };

  const src = image && galleryAddress(image.rel, galleryUrl);
  const openInGallery = () => {
    if (image) window.dispatchEvent(new CustomEvent("chat-open-file", { detail: { rel: image.rel, line: null } }));
  };
  const submitLabel = image ? s.another : s.generate;

  return (
    <div className="gen-surface">
      <SurfaceBar>
        <span className="doc-text bar-name">Seedream 5.0 Pro</span>
        <SegmentedControl label={s.size} value={size} disabled={!!run}
          onChange={(value) => setSize(value as Size)}
          options={(["1K", "2K"] as const).map((value) => ({ value, label: value }))} />
        <span className="bar-count">{s.price(formatNumber(PRICE[size], lang))}</span>
        <BarGap />
        <IconButton label={s.open} title={s.open} disabled={!image} onClick={openInGallery}><LayoutGridIcon /></IconButton>
      </SurfaceBar>

      <div className="gen-stage" data-busy={run ? "" : undefined}>
        {src && (
          <RowButton className="gen-image" aria-label={s.open} title={s.open} onClick={openInGallery}>
            <img src={src} alt={image?.prompt ?? ""} draggable={false}
              onLoad={(event) => setPixels(`${event.currentTarget.naturalWidth} × ${event.currentTarget.naturalHeight}`)} />
          </RowButton>
        )}
        {!image && !run && <EmptyState title={s.emptyTitle} description={s.emptyText} />}
        {run && (
          <div className="gen-status">
            <Spinner aria-hidden="true" />
            <span role="status">{run.from ? s.changing : s.generating}</span>
            <span className="gen-elapsed">{elapsed(now - run.startedAt, lang)} · {s.usual}</span>
          </div>
        )}
      </div>

      <form className="gen-ask" onSubmit={(event: FormEvent) => { event.preventDefault(); launch(null); }}>
        {error && <InlineNotice tone="error">{error}</InlineNotice>}
        <div className="gen-field">
          <Textarea variant="bare" aria-label={s.field} placeholder={image ? s.next : s.first}
            rows={Math.min(8, Math.max(2, text.split("\n").length, Math.ceil(text.length / 80)))}
            value={text} readOnly={!!run}
            onChange={(event) => setText(event.target.value)} onKeyDown={onKeyDown} />
          <div className="gen-actions">
            {image && (
              <Button loading={!!run?.from} disabled={run ? !run.from : !prompt} onClick={() => launch(image.path)}>{s.change}</Button>
            )}
            <Button type="submit" variant="primary" loading={!!run && !run.from} disabled={run ? !!run.from : !prompt}
              title={`${submitLabel} (${shortcutLabel("mod+↵")})`}>{submitLabel}</Button>
          </div>
        </div>
      </form>

      {image && (
        <SurfaceFoot>
          <span className="doc-where" title={image.path}>{image.rel}</span>
          <BarGap />
          {pixels && <span>{pixels}</span>}
        </SurfaceFoot>
      )}
    </div>
  );
}
