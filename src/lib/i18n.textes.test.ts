// Le contrat des textes : ce qui dépend de la machine passe par un seul
// mécanisme, et l'app parle partout de la même voix.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import source from "./i18n.ts?raw";
import { french as spaced } from "./frenchSpaces";
import { getLanguageSetting, machineText, setLanguage, t, type I18nKey } from "./i18n";

// Les autres essais lisent des espaces ordinaires (src/test/setup.ts).
vi.unmock("./frenchSpaces");

const [french, english] = source.split("\nconst en");
const texts = (block: string) => [...block.matchAll(/^ {2}"([^"]+)":\s*("(?:[^"\\]|\\.)*")/gm)]
  .map(([, key, value]) => ({ key, text: JSON.parse(value) as string }));
const FR = texts(french);
const EN = texts(english);
const slips = (list: typeof FR, pattern: RegExp, except: RegExp = /^$/) =>
  list.filter(({ key, text }) => !except.test(key) && pattern.test(text)).map(({ key }) => key);

/** AppSnap et la dictée n'existent que sur Mac : leurs textes peuvent le dire. */
const MAC_ONLY = /^(appsnap|dictation)\./;

describe("textes de l'app", () => {
  const initial = getLanguageSetting();
  beforeEach(() => setLanguage("fr"));
  afterEach(() => { setLanguage(initial); vi.restoreAllMocks(); });

  it("trouve les deux dictionnaires en entier", () => {
    expect(FR.length).toBeGreaterThan(2000);
    expect(EN.map(({ key }) => key).sort()).toEqual(FR.map(({ key }) => key).sort());
  });

  it("aucun mot ni raccourci propre au Mac hors du mécanisme commun", () => {
    const mac = /⌘|⇧|⌥|⌃|\bmacOS\b|\bFinder\b|\b(ce|this|ton|your) Mac\b|Réglages Système|System Settings/;
    expect(slips(FR, mac, MAC_ONLY)).toEqual([]);
    expect(slips(EN, mac, MAC_ONLY)).toEqual([]);
  });

  it("tutoie, sans tiret long ni apostrophe droite", () => {
    expect(slips(FR, /(^|[^\p{L}])(vous|votre|vos|\p{L}+[^\W\d_]ez)(?!\p{L})/iu, /^app\.mock-/)
      .filter((key) => !/\b(chez|assez|nez)\b/i.test(FR.find((entry) => entry.key === key)!.text))).toEqual([]);
    expect(slips(FR, /—|\p{L}'\p{L}/u, /^app\.mock-/)).toEqual([]);
    expect(slips(EN, /—|\p{L}'\p{L}/u, /^app\.mock-/)).toEqual([]);
  });

  it("ne laisse jamais « : », « ? » ni un guillemet seul à la ligne suivante", () => {
    const loose = / [:;?!»%]|« /;
    expect(FR.filter(({ key }) => loose.test(t(key as I18nKey))).map(({ key }) => key)).toEqual([]);
    expect(t("sidebar.delete-many-confirm", { count: 3 })).toBe("Supprimer 3 chats\u00a0?");
    setLanguage("en");
    expect(t("sidebar.delete-many-confirm", { count: 3 })).toBe("Delete 3 chats?");
  });

  it("les surfaces qui gardent leurs textes à part suivent la même règle", () => {
    const sources = import.meta.glob("../components/**/*.{ts,tsx}", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
    const own = Object.entries(sources).filter(([, code]) => /^const FR = /m.test(code));
    expect(own.length).toBeGreaterThan(8);
    expect(own.filter(([, code]) => !/^const FR = french\(\{$/m.test(code)).map(([path]) => path)).toEqual([]);
    const sample = spaced({ a: "Rien ?", b: (n: number) => `« ${n} » : fin`, c: { d: ["50 %"] }, e: 3 });
    expect([sample.a, sample.b(2), sample.c.d[0], sample.e]).toEqual(["Rien\u00a0?", "«\u00a02\u00a0»\u00a0: fin", "50\u00a0%", 3]);
  });

  it("dit la machine et le raccourci de chacun", () => {
    const platform = vi.spyOn(navigator, "platform", "get");
    platform.mockReturnValue("MacIntel");
    expect(machineText("Afficher dans {@files} ({@mod+S})")).toBe("Afficher dans le Finder (⌘S)");
    expect(t("settings.integrations-gbrain-local")).toBe("Sur ce Mac");
    platform.mockReturnValue("Linux x86_64");
    expect(machineText("Afficher dans {@files} ({@mod+S})")).toBe("Afficher dans le dossier (Ctrl+S)");
    expect(t("settings.integrations-gbrain-local")).toBe("Sur cet ordinateur");
    setLanguage("en");
    expect(t("settings.integrations-gbrain-local")).toBe("On this computer");
  });

  it("n'emploie que des mots de machine connus", () => {
    const words = [...source.matchAll(/^ {2}"[^"]+":.*$/gm)]
      .flatMap(([line]) => [...line.matchAll(/\{@([^}]+)\}/g)].map(([, word]) => word));
    expect(words.length).toBeGreaterThan(10);
    expect(words.filter((word) => !/^(computer|files|host|notifications)$|^((mod|shift|alt)\+)+\S+$/.test(word))).toEqual([]);
  });

  it("la page déclare sa langue", () => {
    expect(document.documentElement.lang).toBe("fr");
    setLanguage("en");
    expect(document.documentElement.lang).toBe("en");
  });
});
