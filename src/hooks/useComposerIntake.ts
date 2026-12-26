import { useEffect, useLayoutEffect, useRef } from "react";
import { showError, showInfo, showSuccess } from "../components/ui/toast";
import {
  appSnapContextText, appSnapPreviewUrl, onAppSnapCaptured, onAppSnapError,
  setAppSnapEnabled, type AppSnapCapture,
} from "../lib/appSnap";
import { playAppSnapSound } from "../lib/appSnapSound";
import type { DraftAttachment } from "../lib/chatDraftStore";
import { t } from "../lib/i18n";
import { arrivalAttachments, arrivalFilesToOpen, drainInbox, onInboxArrival, type InboxArrival } from "../lib/inbox";

interface Intake {
  openFile(path: string): boolean;
  attach(items: DraftAttachment[]): void;
  adoptPreview(url: string): void;
  playSound: boolean;
}

function deliver(arrival: InboxArrival, { openFile, attach }: Intake) {
  // Finder « Ouvrir avec » et Dock. Un fichier sans atelier prêt et les
  // fichiers au-delà des huit premiers restent accessibles comme pièces.
  const opened = new Set(arrivalFilesToOpen(arrival).slice(0, 8).filter((path) => openFile(path)));
  const items = arrivalAttachments(arrival, { skipPaths: opened });
  if (items.length) attach(items);
  if (arrival.kind === "files" && arrival.omitted > 0) {
    void showInfo(t("inbox.files-omitted", { count: arrival.omitted }));
  }
}

function captureAttachment(capture: AppSnapCapture, imageUrl: string, appName: string): DraftAttachment {
  const windowTitle = capture.sourceWindowTitle?.trim() || t("appsnap.window-untitled");
  return {
    name: capture.name, lines: null, kind: "appsnap", path: capture.path, imageUrl,
    text: appSnapContextText(capture, appName, windowTitle),
    preview: {
      title: t("appsnap.preview-title"),
      rows: [
        { label: t("appsnap.preview-app"), value: appName },
        { label: t("appsnap.preview-window"), value: windowTitle },
        {
          label: t("appsnap.preview-interface"),
          value: capture.accessibilitySnapshot
            ? t("appsnap.preview-interface-count", { count: capture.accessibilityElementCount ?? 0 })
              + (capture.accessibilitySnapshotTruncated ? t("appsnap.preview-truncated") : "")
            : t("appsnap.preview-interface-unavailable"),
        },
        { label: t("appsnap.preview-file"), value: capture.path },
      ],
    },
  };
}

// La file est native. Deux notifications pendant une lecture nécessitent
// au plus une lecture de rattrapage. Inverser les réponses changerait le fil
// recevant la première pièce au lancement.
function listenForArrivals(destination: () => Intake) {
  let disposed = false, reading = false, again = false;
  let stop: (() => void) | undefined;
  async function pull() {
    if (disposed) return;
    if (reading) { again = true; return; }
    reading = true;
    do {
      again = false;
      try {
        const arrivals = await drainInbox();
        if (!disposed) for (const arrival of arrivals) deliver(arrival, destination());
      } catch (error) {
        if (!disposed) void showError(String(error));
      }
    } while (again && !disposed);
    reading = false;
  }
  void onInboxArrival(pull).then((unlisten) => {
    if (disposed) { unlisten(); return; }
    stop = unlisten;
    void pull();
  }).catch((error) => {
    if (!disposed) console.warn("[inbox] écoute impossible", error);
  });
  return () => { disposed = true; stop?.(); };
}

function listenForCaptures(destination: () => Intake) {
  let disposed = false;
  const stops: Array<() => void> = [];
  const pending = new Set<string>();
  const recent = new Set<string>();
  async function captureImage(capture: AppSnapCapture) {
    const { id } = capture;
    if (disposed || pending.has(id) || recent.has(id)) return;
    pending.add(id);
    try {
      const imageUrl = await appSnapPreviewUrl(capture.path);
      if (disposed) { URL.revokeObjectURL(imageUrl); return; }
      const { attach, adoptPreview, playSound } = destination();
      adoptPreview(imageUrl);
      const appName = capture.sourceAppName || t("appsnap.source-unknown");
      attach([captureAttachment(capture, imageUrl, appName)]);
      // Les doublons sont des notifications rapprochées. Ne pas retenir
      // toutes les captures de la session, ni évincer une lecture en cours.
      recent.add(id);
      if (recent.size > 128) recent.delete(recent.values().next().value!);
      if (playSound) playAppSnapSound();
      void showSuccess(t("appsnap.capture-added", { app: appName }));
    } catch (error) {
      if (!disposed) void showError(t("appsnap.capture-failed", { error: String(error) }));
    } finally { pending.delete(id); }
  }

  function subscribe(subscription: Promise<() => void>) {
    void subscription.then((stop) => {
      if (disposed) stop();
      else stops.push(stop);
    }).catch((error) => {
      if (!disposed) void showError(t("appsnap.action-failed", { error: String(error) }));
    });
  }
  subscribe(onAppSnapCaptured(captureImage));
  subscribe(onAppSnapError((error) => {
    if (!disposed) void showError(t("appsnap.capture-failed", { error: error.message }));
  }));
  return () => {
    disposed = true;
    for (const stop of stops) stop();
  };
}

/** Service « Envoyer à Atelier », Finder, Dock, liens et AppSnap alimentent le
 * compositeur courant sans jamais envoyer de message. Les abonnements survivent
 * aux changements de fil et de réglages. */
export function useComposerIntake({ threadsAvailable, enabled, ...intake }: Intake & {
  threadsAvailable: boolean;
  enabled: boolean;
}) {
  const latest = useRef(intake);
  useLayoutEffect(() => { latest.current = intake; });

  // La première liste permet à l'envoi qui lance Atelier de rejoindre le
  // fil restauré. Après cinq secondes, démarrer même si la liste est vide.
  const startInbox = useRef<(() => void) | null>(null);
  useEffect(() => {
    let stop: (() => void) | undefined;
    const start = () => {
      if (stop) return;
      window.clearTimeout(timer);
      stop = listenForArrivals(() => latest.current);
    };
    const timer = window.setTimeout(start, 5000);
    startInbox.current = start;
    return () => {
      startInbox.current = null;
      window.clearTimeout(timer);
      stop?.();
    };
  }, []);
  useEffect(() => { if (threadsAvailable) startInbox.current?.(); }, [threadsAvailable]);
  useEffect(() => listenForCaptures(() => latest.current), []);
  useEffect(() => {
    let disposed = false;
    void setAppSnapEnabled(enabled).catch((error) => {
      if (enabled && !disposed) void showError(t("appsnap.action-failed", { error: String(error) }));
    });
    return () => { disposed = true; };
  }, [enabled]);
}
