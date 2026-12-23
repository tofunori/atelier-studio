import {
  isPermissionGranted,
  requestPermission,
  sendNotification,
} from "@tauri-apps/plugin-notification";
import { isInAppEnabled, isSystemEnabled, setSystemEnabled } from "./notifyPrefs";
import { t } from "./i18n";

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
  threadId: string;
  title: string;
  body?: string;
  respectAttention: boolean;
  visible?: boolean;
  onOpen?: () => void;
};

export const pendingNotificationThread = new Map<number, string>();

let cachedPermissionGranted: boolean | null = null;
let permissionRequest: Promise<boolean> | null = null;

const readEnabled = isSystemEnabled;

function shouldNotifyAwayFromApp(): boolean {
  return document.hidden || !document.hasFocus();
}

function truncateText(value: string, maxLength: number): string {
  return Array.from(value).slice(0, maxLength).join("");
}

function nextNotificationId(): number {
  return Math.floor(Math.random() * 2_000_000_000);
}

async function resolvePermission(): Promise<boolean> {
  // Hors de la fenêtre Tauri (tests jsdom, navigateur nu), le plugin n'existe
  // pas : ne jamais laisser une notification faire tomber l'appelant.
  try {
    let granted = await isPermissionGranted();
    if (!granted) {
      const permission = await requestPermission();
      granted = permission === "granted";
    }
    cachedPermissionGranted = granted;
    return granted;
  } catch {
    cachedPermissionGranted = false;
    return false;
  }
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
  if (!readEnabled()) return false;
  if (!(await init())) return false;

  const id = nextNotificationId();
  try {
    sendNotification({
      id,
      title: args.title,
      body: args.body,
      extra: { threadId: args.threadId },
      autoCancel: true,
    });
  } catch {
    return false;
  }
  pendingNotificationThread.set(id, args.threadId);
  return true;
}

export async function init(): Promise<boolean> {
  if (!readEnabled()) {
    return false;
  }

  if (cachedPermissionGranted !== null) return cachedPermissionGranted;
  if (permissionRequest) return permissionRequest;

  permissionRequest = resolvePermission().finally(() => {
    permissionRequest = null;
  });

  return permissionRequest;
}

export function setEnabled(enabled: boolean): void {
  setSystemEnabled(enabled);
  // une réactivation redemande la permission au prochain envoi
  if (enabled) cachedPermissionGranted = null;
}

export function isEnabled(): boolean {
  return readEnabled();
}

export async function notifyRunDone(args: NotifyRunDoneArgs): Promise<boolean> {
  const title = truncateText(args.title, 60);
  const summary = truncateText(args.summary, 100);
  const body = args.ok ? summary : t("notify.failed", { summary });

  return emitNotification({
    threadId: args.threadId,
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
    threadId: args.threadId,
    title: t("notify.review", { n: count }),
    body,
    respectAttention: true,
  });
}

type NotifyArticleArgs = { file: string; ok: boolean; detail?: string };

/** Import d'article (plan 053) : la conversion dure des minutes et Thierry
 *  part faire autre chose — la notification système est le seul rappel qui le
 *  rattrape hors de l'app. `respectAttention` la tait quand l'app a le focus,
 *  où le toast suffit. */
export async function notifyArticleReady(args: NotifyArticleArgs): Promise<boolean> {
  const file = truncateText(args.file, 60);
  return emitNotification({
    threadId: "article",
    title: t(args.ok ? "notify.article-ready" : "notify.article-failed"),
    body: args.detail ? truncateText(`${file} · ${args.detail}`, 100) : file,
    respectAttention: true,
  });
}

export async function demoNotification(): Promise<boolean> {
  return emitNotification({
    threadId: "demo",
    title: "Atelier",
    body: t("notify.test"),
    respectAttention: false,
  });
}
