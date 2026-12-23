// Bandeau dans l'app (cf. notify.ts), chargé au premier usage.
import { t } from "./i18n";

export async function showInAppBanner(title: string, body?: string, onOpen?: () => void): Promise<boolean> {
  const { toast } = await import("sonner");
  toast(title, { description: body, action: onOpen ? { label: t("action.open"), onClick: onOpen } : undefined });
  return true;
}
