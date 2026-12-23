// Widget du fil (spec 2026-08-28) : panneau interactif écrit par un modèle,
// rendu dans une iframe close. Le châssis est celui de .codeblock —
// troisième membre de la famille avec .mermaid-block.
//
// sandbox="allow-scripts" SEUL : origine opaque, pas de localStorage/cookies,
// pas de navigation du parent. NE JAMAIS ajouter "allow-same-origin" —
// combiné à allow-scripts, le contenu (écrit par un modèle) pourrait retirer
// lui-même son propre bac à sable.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { CodeIcon, Maximize2Icon, RotateCcwIcon, SlidersHorizontalIcon } from "lucide-react";
import type { AgentEvent } from "../../lib/ws";
import { t } from "../../lib/i18n";
import { getSidecarInfo, sidecarHeaders } from "../../lib/sidecarInfo";
import { forgetWidgetState, recallWidgetState, rememberWidgetState } from "./widgetState";
import { Button, CopyButton, IconButton, InlineNotice } from "../ui";
import { Spinner } from "../shadcn/spinner";
import { useViewer, Viewer } from "../Viewer";
import { highlightCode } from "./md";
import "./WidgetFrame.css";

export type WidgetEvent = Extract<AgentEvent, { kind: "widget" }>;
export const WIDGET_READY_TIMEOUT_MS = 3000;
export const WIDGET_PROMPT_MAX = 2000;
export const WIDGET_FETCH_TIMEOUT_MS = 10000;
const MIN_HEIGHT = 120;
const MAX_HEIGHT = 900;

type Phase = "loading" | "live" | "mute" | "missing" | "error" | "unavailable";

// tokens poussés au widget : la seule palette qu'il aura
const THEME_TOKENS = [
  "--fg", "--fg2", "--muted", "--muted2", "--border", "--accent", "--bg-card",
  // sémantique ok/attention/mauvais — permise par le manuel du guide, elle
  // encode un état et ne compte pas comme accent
  "--u-ok", "--u-warn", "--u-hot",
] as const;

function currentThemeMessage() {
  const styles = getComputedStyle(document.documentElement);
  const tokens: Record<string, string> = {};
  for (const name of THEME_TOKENS) tokens[name] = styles.getPropertyValue(name).trim();
  tokens["--widget-font-size"] = styles.getPropertyValue("--chat-fs").trim() || "13.5px";
  tokens["--widget-line-height"] = styles.getPropertyValue("--chat-lh").trim() || "1.6";
  tokens["--ui-font"] = styles.getPropertyValue("font-family").trim();
  return { source: "atelier-host", type: "theme", tokens };
}

export function WidgetFrame(props: { event: WidgetEvent; threadId: string | null }) {
  const { event, threadId } = props;
  const [shell, setShell] = useState<string | null>(null);
  const [frameUrl, setFrameUrl] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>("loading");
  const [showSource, setShowSource] = useState(false);
  const [height, setHeight] = useState(event.height);
  // La hauteur que le contenu demande une fois en grand : plus large, il n'en
  // prend pas autant, et la carte ne garde pas de vide sous lui.
  const [largeHeight, setLargeHeight] = useState(event.height);
  const [reloadNonce, setReloadNonce] = useState(0);
  const failedRef = useRef(false);
  // Change de valeur pour REMONTER l'iframe (clé React). `setPhase("loading")`
  // ne suffit pas : même srcDoc, même élément — le widget garderait ses
  // curseurs alors qu'on vient justement d'oublier son état.
  const [mountNonce, setMountNonce] = useState(0);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const enlargeRef = useRef<HTMLButtonElement>(null);
  // La vue en grand partie, l'iframe remonte dans le fil : elle se recharge,
  // sauf si le widget est en panne (la panne reste dite).
  const large = useViewer(() => {
    setPhase((p) => (p === "live" ? "loading" : p));
    enlargeRef.current?.focus({ preventScroll: true });
  });
  const expanded = large.state != null;
  const closeLarge = large.close;
  // miroir de `expanded` lisible depuis l'écouteur `message`, dont la clôture
  // est figée au premier rendu (deps = [event.id], pour ne pas ré-abonner à
  // chaque frappe et perdre un `ready` en vol).
  const expandedRef = useRef(false);
  useLayoutEffect(() => { expandedRef.current = expanded; }, [expanded]);

  // Chargement au montage : un widget jamais scrollé n'est jamais lu.
  // threadId absent (fil pas encore créé) : aucune requête possible, on va
  // directement à « introuvable » plutôt que de construire une URL avec
  // « null » dedans.
  useEffect(() => {
    setShell(null);
    setPhase("loading");
    failedRef.current = false;
    if (threadId == null) {
      setPhase("missing");
      return;
    }
    const info = getSidecarInfo();
    if (info == null) {
      setPhase("unavailable");
      return;
    }
    let alive = true;
    const controller = new AbortController();
    const timeout = setTimeout(() => {
      if (alive) { alive = false; setPhase("unavailable"); controller.abort(); }
    }, WIDGET_FETCH_TIMEOUT_MS);
    const url = `http://127.0.0.1:${info.port}/widgets/${encodeURIComponent(threadId)}/${event.id}`;
    setFrameUrl(url);
    // Le fetch ne sert plus qu'à la vue « source », au bouton copier et à la
    // détection « expiré » (404). L'iframe, elle, charge par src= : un
    // document srcdoc hériterait de la CSP de l'app (script-src 'self'), qui
    // bloquait tous les scripts inline de la coquille — widget muet.
    fetch(url, { headers: sidecarHeaders(info), signal: controller.signal, cache: "no-store" })
      .then(async (r) => {
        if (!r.ok) {
          if (alive) setPhase(r.status === 404 ? "missing" : "unavailable");
          return;
        }
        const html = await r.text();
        if (alive) setShell(html);
      })
      .catch(() => { if (alive) setPhase("unavailable"); })
      .finally(() => clearTimeout(timeout));
    return () => { alive = false; clearTimeout(timeout); controller.abort(); };
  }, [event.id, threadId, reloadNonce]);

  // Filet : une coquille qui ne dit jamais « ready » est déclarée muette.
  useEffect(() => {
    if (shell == null || phase !== "loading" || (showSource && !expanded)) return;
    const timer = setTimeout(() => {
      closeLarge();
      setPhase((p) => (p === "loading" ? "mute" : p));
    }, WIDGET_READY_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [shell, phase, showSource, expanded, closeLarge]);

  useEffect(() => {
    function post(msg: unknown) {
      frameRef.current?.contentWindow?.postMessage(msg, "*");
    }
    function onMessage(e: MessageEvent) {
      if (e.source !== frameRef.current?.contentWindow) return;
      if (e.data?.source !== "atelier-widget") return;
      if (e.data.type === "error") {
        failedRef.current = true;
        closeLarge();
        setPhase("error");
        cardRef.current?.focus();
        return;
      }
      if (failedRef.current) return;
      if (e.data.type === "resize") {
        const measured = e.data.height;
        if (typeof measured === "number" && Number.isFinite(measured) && measured > 0) {
          const next = Math.max(MIN_HEIGHT, Math.ceil(measured));
          if (expandedRef.current) setLargeHeight(next);
          else setHeight((old) => Math.abs(old - Math.min(MAX_HEIGHT, next)) > 1 ? Math.min(MAX_HEIGHT, next) : old);
        }
      }
      if (e.data.type === "ready") {
        post(currentThemeMessage());
        const frozen = recallWidgetState(event.id);
        post({ source: "atelier-host", type: "restore", state: frozen });
        setPhase("live");
      }
      if (e.data.type === "state") rememberWidgetState(event.id, e.data.state);
      // Échap relayé par la coquille : un keydown produit DANS une frame
      // d'origine opaque ne remonte pas au document parent, donc le
      // `onKeyDown` de la carte ne voyait rien tant que le focus était dans
      // l'iframe — le piège à clavier exact que la spec §F interdit. Le bras
      // passe par la MÊME garde de provenance que les autres.
      if (e.data.type === "escape") {
        // en grand, Échap ferme d'abord la vue, qui ne voit pas non plus la
        // touche frappée dans la frame ; elle rend le focus en partant.
        if (expandedRef.current) closeLarge();
        else cardRef.current?.focus();
      }
      if (e.data.type === "prompt") {
        const text = typeof e.data.text === "string" ? e.data.text.trim() : "";
        if (!text || text.length > WIDGET_PROMPT_MAX) return;
        window.dispatchEvent(new CustomEvent("chat-compose-append", { detail: { text, threadId } }));
      }
    }
    function onTheme() { post(currentThemeMessage()); }

    window.addEventListener("message", onMessage);
    window.addEventListener("app-theme-changed", onTheme);
    return () => {
      window.removeEventListener("message", onMessage);
      window.removeEventListener("app-theme-changed", onTheme);
    };
  }, [event.id, threadId, closeLarge]);

  // Une SEULE iframe est jamais montée à la fois — le protocole postMessage
  // n'a qu'un interlocuteur (`frameRef`, filtré dans onMessage). Passer du fil
  // à la vue en grand REMONTE l'iframe (au lieu d'en dupliquer
  // une seconde, sans ref, dont le "ready" serait silencieusement rejeté) :
  // c'est voulu, c'est le rôle du gel d'état (tâche 8) de la faire
  // réapparaître à l'identique après avoir rejoué thème + restore.
  function renderIframe() {
    // shell garde son rôle de porte : tant que le fetch n'a pas prouvé que le
    // fichier existe (404 → « expiré »), on ne monte pas d'iframe.
    if (shell == null || frameUrl == null) return null;
    return (
      <iframe
        key={mountNonce}
        ref={frameRef}
        className={phase === "live" ? "widget-frame live" : "widget-frame"}
        title={event.title}
        sandbox="allow-scripts"
        src={frameUrl}
        onError={() => { failedRef.current = true; closeLarge(); setPhase("unavailable"); }}
      />
    );
  }

  // Un remontage d'iframe doit repartir de "loading" AVANT le prochain
  // rendu : sinon la classe .live (ou, plus grave, un ready jamais
  // reperdu) s'appliquerait à une iframe qui n'a pas encore redit "ready" —
  // on révélerait le widget avant de lui avoir renvoyé son état.
  function toggleSource() {
    setShowSource((v) => {
      const next = !v;
      if (!next && !expanded && (phase === "live" || phase === "loading")) setPhase("loading");
      return next;
    });
  }

  function enlarge() {
    setLargeHeight(height);
    setPhase("loading");
    large.open();
  }

  function retryWidget() {
    failedRef.current = false;
    setPhase("loading");
    setShowSource(false);
    setShell(null);
    setMountNonce((n) => n + 1);
    setReloadNonce((n) => n + 1);
  }

  // spec §F : la réinitialisation vit dans la barre de la vue en grand. Elle
  // oublie l'état gelé de CE panneau (jamais celui des autres) et remonte
  // l'iframe pour repartir des valeurs par défaut.
  function resetWidget() {
    failedRef.current = false;
    forgetWidgetState(event.id);
    setPhase("loading");
    setMountNonce((n) => n + 1);
  }

  const codeToggle = (
    <IconButton size="s" label={t("chat.view-code")} title={t("chat.view-code")} aria-pressed={showSource}
      disabled={shell == null} onClick={toggleSource}>
      <CodeIcon size={14} />
    </IconButton>
  );

  const loading = phase === "loading" && (
    <div className="widget-loading" role="status"><Spinner aria-hidden="true" /><span>{t("chat.widget-loading")}</span></div>
  );

  const widgetLabel = (
    <span className="codeblock-name">
      <SlidersHorizontalIcon size={14} />
      <span className="codeblock-name-text">{event.title}</span>
    </span>
  );

  // États dégradés : la hauteur est RENDUE au fil, jamais 400 px de vide.
  //
  // En état MUET la coquille EST chargée — c'est justement l'état où pouvoir
  // lire le code compte le plus (spec §E : « ligne sobre + action voir la
  // source »). En état INTROUVABLE il n'y a rien à lire : aucune action.
  if (phase === "missing" || phase === "mute" || phase === "error" || phase === "unavailable") {
    return (
      <div ref={cardRef} tabIndex={-1} className="codeblock widget-block not-typeset">
        <div className="codeblock-bar">
          {widgetLabel}
          {shell != null && (
            <div className="codeblock-bar-actions">{codeToggle}</div>
          )}
        </div>
        {showSource && shell != null ? (
          <pre>
            <code
              className="hljs language-html"
              dangerouslySetInnerHTML={{ __html: highlightCode(shell, "html") }}
            />
          </pre>
        ) : (
          <div className="widget-feedback">
            <InlineNotice tone={phase === "missing" ? "info" : "error"}>
              {t(phase === "missing" ? "chat.widget-missing" : phase === "error" ? "chat.widget-error" : phase === "unavailable" ? "chat.widget-unavailable" : "chat.widget-mute")}
            </InlineNotice>
            <Button variant="secondary" onClick={retryWidget}>{t("action.retry")}</Button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      ref={cardRef}
      className="codeblock widget-block not-typeset"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          // sinon l'iframe est un piège à clavier — Tab y entre, rien n'en sort.
          (document.activeElement as HTMLElement | null)?.blur();
          cardRef.current?.focus();
        }
      }}
      tabIndex={-1}
    >
      <div className="codeblock-bar">
        {widgetLabel}
        <div className="codeblock-bar-actions">
          {!showSource && (
            <IconButton ref={enlargeRef} size="s" label={t("picture.enlarge")} title={t("picture.enlarge")}
              disabled={shell == null} onClick={enlarge}>
              <Maximize2Icon size={14} />
            </IconButton>
          )}
          {codeToggle}
          <CopyButton text={shell ?? ""} label={t("kernel.copy")} disabled={shell == null} />
        </div>
      </div>
      {showSource ? (
        <pre>
          <code
            className="hljs language-html"
            dangerouslySetInnerHTML={{ __html: highlightCode(shell ?? "", "html") }}
          />
        </pre>
      ) : (
        // la hauteur est posée ICI, dès le premier rendu : LegendList mesure
        // la bonne taille avant même que le HTML ne soit chargé
        <div className="widget-body" style={{ height: `${height}px` }} aria-busy={phase === "loading"}>
          {/* la vue en grand porte SEULE l'iframe pendant qu'elle est ouverte —
              jamais deux à la fois (voir renderIframe). */}
          {!expanded && loading}
          {!expanded && renderIframe()}
        </div>
      )}
      {large.state != null && (
        <Viewer name={event.title} state={large.state} onClose={large.close}
          tools={
            <IconButton label={t("chat.widget-reset")} title={t("chat.widget-reset")} onClick={resetWidget}>
              <RotateCcwIcon size={16} />
            </IconButton>
          }>
          <div className="viewer-stage">
            <div className="viewer-card" style={{ height: `${largeHeight}px` }} aria-busy={phase === "loading"}>
              {loading}
              {renderIframe()}
            </div>
          </div>
        </Viewer>
      )}
    </div>
  );
}
