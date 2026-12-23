// Les modes de permission d'un chat et leur nom, le même dans le composer et
// dans la réponse à /status.
import { t } from "./i18n";

export const PERMISSION_MODES = [
  // mode auto du CLI Claude (2026-11-10) : un classifieur approuve le courant
  // et arrête le risqué. Seul Claude le déclare dans ses capabilities ; en
  // tête, il occupe toute la largeur du menu (5 tuiles, cf. App.css).
  { id: "auto", labelKey: "permission.auto", descKey: "permission.auto-desc" },
  { id: "bypassPermissions", labelKey: "permission.full", descKey: "permission.full-desc" },
  { id: "acceptEdits", labelKey: "permission.accept-edits", descKey: "permission.accept-edits-desc" },
  { id: "default", labelKey: "action.ask-default", descKey: "permission.ask-desc" },
  { id: "plan", labelKey: "permission.plan", descKey: "permission.plan-desc" },
] as const;

export const permissionName = (mode: string): string =>
  t(PERMISSION_MODES.find((known) => known.id === mode)?.labelKey ?? "action.ask-default");
