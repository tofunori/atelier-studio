// Réglages › Apparence : un aperçu qui suit chaque geste, puis l'interface et
// la lecture ; en replis, les thèmes, couleurs et polices, puis ce que montre
// une conversation.
import { ArrowUp } from "lucide-react";
import { useEffect, useState } from "react";
import { Advanced, Group, Row, Toggle } from "../primitives";
import type { SectionProps } from "../shared";
import type { Settings } from "../../../lib/settings";
import { getResolvedLanguage, t } from "../../../lib/i18n";
import { onMac } from "../../../lib/shortcutLabel";
import { followsAppearanceMode, resolveAppearanceTheme, THEME_PRESETS } from "../../../lib/themes";
import { Button, RowButton, SearchField, Select, SegmentedControl } from "../../ui";
import { CheckIcon } from "../../icons";
import { Input } from "../../shadcn/input";
import { Slider as ShadcnSlider } from "../../shadcn/slider";
import "./Appearance.css";

/** « 13,5 px » en français, « 13.5 px » en anglais. */
const measure = (value: number, digits = 0) =>
  value.toLocaleString(getResolvedLanguage(), { minimumFractionDigits: digits, maximumFractionDigits: 2, useGrouping: false });

function SettingSlider(p: {
  label: string; min: number; max: number; step: number; value: number;
  onChange: (v: number) => void;
}) {
  return (
    <ShadcnSlider
      min={p.min}
      max={p.max}
      step={p.step}
      value={p.value}
      aria-label={p.label}
      onValueChange={p.onChange}
    />
  );
}

/** Un rond de la couleur et son code. Le bouton reste neutre : la couleur est
 *  ce qu'on règle, pas ce sur quoi on clique. */
function ColorField(p: { label: string; value: string; fallback: string; onChange: (v: string) => void; onReset: () => void }) {
  const color = p.value || p.fallback;
  return (
    <>
      {p.value && (
        <Button variant="ghost" className="set-btn quiet" onClick={p.onReset}>{t("action.reset")}</Button>
      )}
      <label className="color-field">
        <input type="color" aria-label={p.label} value={color} onChange={(e) => p.onChange(e.target.value)} />
        <span className="color-field-dot" style={{ background: color }} />
        {color.toUpperCase()}
      </label>
    </>
  );
}

const STRIP = ["--bg", "--bg-side", "--bg-card", "--bg-ctl", "--border", "--fg2", "--muted", "--accent"];

export default function Appearance(p: SectionProps) {
  const save = (patch: Partial<Settings>) => { p.set(patch); p.onSaved(); };
  const s = p.s;
  const [systemDark, setSystemDark] = useState(() => window.matchMedia("(prefers-color-scheme: dark)").matches);
  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const update = () => setSystemDark(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  const colors = resolveAppearanceTheme(s, systemDark).vars;

  const [themeQuery, setThemeQuery] = useState("");
  const themeMatches = THEME_PRESETS.filter((th) =>
    th.name.toLowerCase().includes(themeQuery.toLowerCase()));
  const currentTheme = THEME_PRESETS.find((th) => th.id === s.themePreset);
  const otherThemes = themeMatches.filter((th) => th.id !== s.themePreset);

  function themeRow(th: (typeof THEME_PRESETS)[number]) {
    const on = s.themePreset === th.id;
    // Les presets qui suivent le mode montrent la variante affichée.
    const swatch = followsAppearanceMode(th.id)
      ? resolveAppearanceTheme({ themePreset: th.id, theme: s.theme }, systemDark).vars
      : th.vars;
    return (
      <RowButton key={th.id} className="theme-row" aria-pressed={on}
        onClick={() => save(followsAppearanceMode(th.id) ? { themePreset: th.id } : { themePreset: th.id, theme: th.dark ? "dark" : "light" })}>
        <span className="theme-name">{th.name}</span>
        <span className="theme-strip">
          {STRIP.map((name) => <span key={name} style={{ background: swatch[name] }} />)}
        </span>
        <span className="theme-check">{on && <CheckIcon size={14} />}</span>
      </RowButton>
    );
  }

  return (
    <>
      <h1>{t("settings.appearance")}</h1>
      <p className="set-sub">{t("settings.appearance-sub")}</p>
      <div className="set-preview-wrap">
        <div className="set-preview" role="img" aria-label={t("settings.preview")}
          style={{ "--preview-ui-size": `${s.baseFontSize * .75}px`, "--preview-chat-size": `${s.chatFontSize * .9}px`,
            "--preview-row-space": `${s.density === "compact" ? 6 : s.density === "spacious" ? 12 : 9}px`,
            "--preview-reading-width": `${s.chatWidth * .36}px`, "--preview-line-height": s.chatLineHeight } as React.CSSProperties}>
          <div className="set-preview-rail"><span className="set-preview-brand">Atelier</span>
            <span>{t("settings.group.conversations")}</span><span className="current">{t("settings.preview-title")}</span><span>{t("settings.preview-other")}</span>
          </div>
          <div className="set-preview-chat"><span className="set-preview-heading">{t("settings.preview-title")}</span>
            <p><strong>{t("settings.preview-lead")}</strong><br />{t("settings.preview-text")}</p>
            <div className="set-preview-composer"><span>{t("chat.placeholder")}</span><ArrowUp aria-hidden="true" /></div>
          </div>
        </div>
        <div className="set-preview-caption"><span>{t("settings.preview")}</span><span>{currentTheme?.name ?? "Atelier"}</span></div>
      </div>
      <Group label={t("settings.interface")}>
        <Row title={t("settings.theme")} desc={t("settings.theme-desc")}>
          <SegmentedControl
            label={t("settings.theme")}
            value={s.theme}
            onChange={(v) => save({ theme: v as Settings["theme"], themePreset: followsAppearanceMode(s.themePreset) ? s.themePreset : "atelier" })}
            options={[
              { value: "light", label: t("settings.theme-light") },
              { value: "dark", label: t("settings.theme-dark") },
              { value: "system", label: t("settings.theme-system") },
            ]}
          />
        </Row>
        <Row title={t("settings.base-size")} desc={t("settings.base-size-desc")}>
          <SettingSlider label={t("settings.base-size")} min={12} max={18} step={0.5} value={s.baseFontSize} onChange={(v) => save({ baseFontSize: v })} />
          <span className="set-val">{measure(s.baseFontSize)} px</span>
        </Row>
        <Row title={t("settings.density")} desc={t("settings.density-desc")}>
          <SegmentedControl
            label={t("settings.density")}
            value={s.density}
            onChange={(v) => save({ density: v as Settings["density"] })}
            options={[
              { value: "compact", label: t("settings.density-compact") },
              { value: "comfortable", label: t("settings.density-comfortable") },
              { value: "spacious", label: t("settings.density-spacious") },
            ]}
          />
        </Row>
      </Group>
      <Group label={t("settings.reading")}>
        <Row title={t("settings.chat-text-size")}>
          <SettingSlider label={t("settings.chat-text-size")} min={12} max={19} step={0.5} value={s.chatFontSize} onChange={(v) => save({ chatFontSize: v })} />
          <span className="set-val">{measure(s.chatFontSize)} px</span>
        </Row>
        <Row title={t("settings.reading-width")}>
          <SettingSlider label={t("settings.reading-width")} min={560} max={1600} step={20} value={s.chatWidth} onChange={(v) => save({ chatWidth: v })} />
          <span className="set-val">{measure(s.chatWidth)} px</span>
        </Row>
        <Row title={t("settings.interline")}>
          <SettingSlider label={t("settings.interline")} min={1.4} max={2.0} step={0.05} value={s.chatLineHeight} onChange={(v) => save({ chatLineHeight: v })} />
          <span className="set-val">{measure(s.chatLineHeight, 2)}</span>
        </Row>
        <Row title={t("settings.code-contrast")} desc={t("settings.code-contrast-desc")}>
          <SettingSlider label={t("settings.code-contrast")} min={0} max={16} step={1} value={s.codeContrast ?? 9} onChange={(v) => save({ codeContrast: v })} />
          <span className="set-val">{s.codeContrast ?? 9}</span>
        </Row>
      </Group>
      <Advanced label={t("settings.personalize")}>
        <Group label={t("settings.group.theme")}>
          {currentTheme && themeRow(currentTheme)}
          <Advanced label={t("settings.other-themes")}>
            <SearchField className="theme-search" aria-label={t("settings.search-theme")} placeholder={t("settings.search-theme")}
              value={themeQuery} onChange={(e) => setThemeQuery(e.target.value)} />
            {otherThemes.map(themeRow)}
          </Advanced>
        </Group>
        <Group label={t("settings.group.colors")}>
          <Row title={t("settings.accent")} desc={t("settings.accent-desc")}>
            <ColorField label={t("settings.accent")} value={s.accentColor} fallback={colors["--accent"]}
              onChange={(v) => save({ accentColor: v })} onReset={() => save({ accentColor: "" })} />
          </Row>
          <Row title={t("settings.bg")} desc={t("settings.bg-desc")}>
            <ColorField label={t("settings.bg")} value={s.bgColor} fallback={colors["--bg"]}
              onChange={(v) => save({ bgColor: v })} onReset={() => save({ bgColor: "" })} />
          </Row>
          <Row title={t("settings.text")} desc={t("settings.text-desc")}>
            <ColorField label={t("settings.text")} value={s.fgColor} fallback={colors["--fg"]}
              onChange={(v) => save({ fgColor: v })} onReset={() => save({ fgColor: "" })} />
          </Row>
        </Group>
        <Group label={t("settings.group.typography")}>
          <Row title={t("settings.ui-font")} desc={t("settings.ui-font-desc")}>
            <Input aria-label={t("settings.ui-font")} className="set-text" placeholder={t("language.system")} value={s.uiFont}
              onChange={(e) => save({ uiFont: e.target.value })} />
          </Row>
          <Row title={t("settings.code-font")} desc={t("settings.code-font-desc")}>
            <Input aria-label={t("settings.code-font")} className="set-text" placeholder={t("language.system")} value={s.codeFont}
              onChange={(e) => save({ codeFont: e.target.value })} />
          </Row>
          {onMac() && (
            <Row title={t("settings.smoothing")} desc={t("settings.smoothing-desc")}>
              <Toggle label={t("settings.smoothing")} checked={s.fontSmoothing} onChange={(v) => save({ fontSmoothing: v })} />
            </Row>
          )}
        </Group>
      </Advanced>
      <Advanced label={t("settings.conversation-display")}>
        <Group>
          <Row title={t("settings.time-format")} desc={t("settings.time-format-desc")}>
            <Select
              title={t("settings.time-format")}
              value={s.timeFormat}
              onChange={(value) => save({ timeFormat: value as Settings["timeFormat"] })}
              options={[
                { value: "system", label: t("language.system") },
                { value: "24h", label: "24 h" },
                { value: "12h", label: "12 h (AM/PM)" },
              ]}
            />
          </Row>
          <Row title={t("chat.transcript-view")} desc={t("settings.transcript-view-desc")}>
            <Select
              title={t("chat.transcript-view")}
              value={s.transcriptView}
              onChange={(value) => save({ transcriptView: value as Settings["transcriptView"] })}
              options={[
                { value: "normal", label: t("chat.transcript-view.normal") },
                { value: "reflexion", label: t("chat.transcript-view.reflexion") },
                { value: "detaille", label: t("chat.transcript-view.detaille") },
                { value: "resume", label: t("chat.transcript-view.resume") },
              ]}
            />
          </Row>
          <Row title={t("settings.stream-fade")} desc={t("settings.stream-fade-desc")}>
            <Toggle label={t("settings.stream-fade")} checked={s.streamFade} onChange={(v) => save({ streamFade: v })} />
          </Row>
          <Row title={t("settings.display-timestamps")} desc={t("settings.display-timestamps-desc")}>
            <Toggle label={t("settings.display-timestamps")} checked={s.displayTimestamps} onChange={(v) => save({ displayTimestamps: v })} />
          </Row>
        </Group>
      </Advanced>
    </>
  );
}
