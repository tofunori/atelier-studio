// Les trois réglages d'un import, sous l'engrenage de la barre : le service qui
// convertit, l'approbation, et la veille sur Zotero.
import { SettingsIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { isAutoWrite, setAutoWrite } from "../../lib/articleImports";
import { getResolvedLanguage } from "../../lib/i18n";
import { checkZoteroWatch, setRagdocSettings, type ragdocWorkspaceSnapshot } from "../../lib/ragdocWorkspace";
import { Select } from "../Select";
import { Switch } from "../shadcn/switch";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { InlineNotice } from "../ui/InlineNotice";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/Popover";
import { CONVERTERS, strings, type Converter } from "./ragdocModel";

function Setting({ label, hint, children }: { label: string; hint: string; children: ReactNode }) {
  return (
    <div className="rd-setting">
      <label><span>{label}</span>{children}</label>
      <p>{hint}</p>
    </div>
  );
}

export function ImportSettings({ prefs }: { prefs: ReturnType<typeof ragdocWorkspaceSnapshot> }) {
  const s = strings();
  const [open, setOpen] = useState(false);
  const { converter, watch } = prefs.settings;
  const checked = prefs.lastChecked > 0
    ? new Date(prefs.lastChecked).toLocaleTimeString(getResolvedLanguage() === "en" ? "en-CA" : "fr-CA", { hour: "2-digit", minute: "2-digit" })
    : null;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={<IconButton label={s.settings} title={s.settings}><SettingsIcon /></IconButton>} />
      <PopoverContent plain side="bottom" align="end" className="rd-settings" aria-label={s.settings}>
        <Setting label={s.converter} hint={s.converterHint}>
          <Select
            ariaLabel={s.converter}
            tooltip={false}
            value={converter}
            onChange={(next) => setRagdocSettings({ converter: next as Converter })}
            options={CONVERTERS}
          />
        </Setting>
        <Setting label={s.auto} hint={s.autoHint}>
          <Switch checked={isAutoWrite()} onCheckedChange={setAutoWrite} />
        </Setting>
        <Setting label={s.watch} hint={s.watchHint}>
          <Switch checked={watch} onCheckedChange={(on) => setRagdocSettings({ watch: on })} />
        </Setting>
        {watch && (
          <div className="rd-watch">
            <span>{prefs.checking ? s.checkingZotero : checked && s.lastCheck(checked)}</span>
            <Button size="sm" disabled={prefs.checking} onClick={() => void checkZoteroWatch()}>{s.checkZotero}</Button>
          </div>
        )}
        {watch && prefs.error && <InlineNotice tone="error">{prefs.error}</InlineNotice>}
      </PopoverContent>
    </Popover>
  );
}
