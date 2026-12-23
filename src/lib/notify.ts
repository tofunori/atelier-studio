import { invoke } from "@tauri-apps/api/core";
import { isInAppEnabled, isSystemEnabled } from "./notifyPrefs";
import { t } from "./i18n";

/** Ce que le clic sur une notification du système doit montrer (lu par
 *  notificationClicks.ts) ; vide quand il suffit de ramener Atelier devant. */
export type NotificationTarget = `thread:${string}` | `article:${string}` | "";

type NotifyRunDoneArgs = {
  threadId: string;
  title: string;
  ok: boolean;
  summary: string;
  /** false = Atelier peut être devant sans montrer ce fil : bandeau dans l'app */
  visible?: boolean;
  /** action « Ouvrir » du bandeau */
  onOpen?: () => void;
};

type NotifyReviewArgs = {
  threadId: string;
  issues: readonly string[];
};

type EmitNotificationArgs = {
  target: NotificationTarget;
  title: string;
  body?: string;
  respectAttention: boolean;
  visible?: boolean;
  onOpen?: () => void;
};

function shouldNotifyAwayFromApp(): boolean {
  return document.hidden || !document.hasFocus();
}

function truncateText(value: string, maxLength: number): string {
  return Array.from(value).slice(0, maxLength).join("");
}

async function emitNotification(args: EmitNotificationArgs): Promise<boolean> {
  if (args.respectAttention && !shouldNotifyAwayFromApp()) {
    if (args.visible !== false || !isInAppEnabled()) return false;
    // Atelier est devant mais montre un autre fil : macOS n'afficherait pas
    // la bannière d'une app au premier plan, et rien d'autre ne le dirait
    // (vécu 2026-10-21, « les notifications ne fonctionnent pas »). Un
    // bandeau dans l'app, avec « Ouvrir », prend le relais.
    return import("./notifyBanner").then((m) => m.showInAppBanner(args.title, args.body, args.onOpen), () => false);
  }
  if (!isSystemEnabled()) return false;
  try {
    // Envoi par la coquille, seule à recevoir le clic (src-tauri/src/notifications.rs).
    await invoke("notification_send", { title: args.title, body: args.body ?? "", target: args.target });
    return true;
  } catch {
    // Refusée par le système, ou hors de la fenêtre Tauri (tests jsdom,
    // navigateur nu) : ne jamais faire tomber l'appelant.
    return false;
  }
}

export async function notifyRunDone(args: NotifyRunDoneArgs): Promise<boolean> {
  const title = truncateText(args.title, 60);
  const summary = truncateText(args.summary, 100);
  const body = args.ok ? summary : t("notify.failed", { summary });

  return emitNotification({
    target: `thread:${args.threadId}`,
    title,
    body,
    respectAttention: true,
    visible: args.visible,
    onOpen: args.onOpen,
  });
}

export async function notifyReview(args: NotifyReviewArgs): Promise<boolean> {
  const count = args.issues.length;
  const body = count > 0 ? truncateText(args.issues.join(" ; "), 100) : undefined;

  return emitNotification({
    target: `thread:${args.threadId}`,
    title: t("notify.review", { n: count }),
    body,
    respectAttention: true,
  });
}

type NotifyArticleArgs = { requestId: string; file: string; ok: boolean; detail?: string };

/** Import d'article (plan 053) : la conversion dure des minutes et Thierry
 *  part faire autre chose — la notification système est le seul rappel qui le
 *  rattrape hors de l'app. `respectAttention` la tait quand l'app a le focus,
 *  où le toast suffit. */
export async function notifyArticleReady(args: NotifyArticleArgs): Promise<boolean> {
  const file = truncateText(args.file, 60);
  return emitNotification({
    target: `article:${args.requestId}`,
    title: t(args.ok ? "notify.article-ready" : "notify.article-failed"),
    body: args.detail ? truncateText(`${file} · ${args.detail}`, 100) : file,
    respectAttention: true,
  });
}

/** Nouvelle version trouvée pendant qu'on est ailleurs (appUpdate.ts) : la
 *  carte de mise à jour attend déjà dans l'app que le clic ramène. */
export async function notifyUpdateFound(body: string): Promise<boolean> {
  return emitNotification({ target: "", title: "Atelier", body, respectAttention: true });
}

export async function demoNotification(): Promise<boolean> {
  return emitNotification({
    target: "",
    title: "Atelier",
    body: t("notify.test"),
    respectAttention: false,
  });
}
