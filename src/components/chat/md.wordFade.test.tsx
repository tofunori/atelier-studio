// Fade par mots (plan 067) : le bloc de QUEUE en streaming enveloppe chaque
// mot dans <span class="sw"> (rehypeWordFade) ; les blocs clos et le rendu
// final n'en portent aucun ; le code (inline et bloc) n'est jamais découpé ;
// le texte extrait (sélection/copie) reste strictement identique.
import { useLayoutEffect, useRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import remarkGfm from "remark-gfm";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));

import { MD_COMPONENTS, MD_COMPONENTS_STREAMING, MdBody } from "./md";
import { BASE_PLUGINS } from "./mdPlugins";

afterEach(cleanup);

const REMARK = [remarkGfm];
const REHYPE: any[] = [];

function renderBody(text: string, streaming: boolean) {
  return render(
    <MdBody
      text={text}
      streaming={streaming}
      components={streaming ? MD_COMPONENTS_STREAMING : MD_COMPONENTS}
      remarkPlugins={REMARK}
      rehypePlugins={REHYPE}
    />,
  );
}

describe("MdBody — fade par mots du bloc de queue (plan 067)", () => {
  const stream = (text: string, normal = true) => (
    <MdBody text={text} streaming components={MD_COMPONENTS_STREAMING}
      remarkPlugins={normal ? BASE_PLUGINS.remark : [...BASE_PLUGINS.remark]}
      rehypePlugins={BASE_PLUGINS.rehype} />
  );

  it("en mouvement réduit, conserve les mots et les styles sans les nœuds d'animation", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(prefers-reduced-motion: reduce)" }));
    try {
      const { container, rerender } = render(stream("Nuage  et pluie"));
      const paragraph = container.querySelector("p")!;
      expect(paragraph.textContent).toBe("Nuage  et pluie");
      expect(paragraph.childNodes).toHaveLength(1);
      rerender(stream("Nuage  et **pluie** puis `neige`"));
      expect(container.querySelector("strong")?.textContent).toBe("pluie");
      expect(container.querySelector("code")?.textContent).toBe("neige");
      expect(container.querySelectorAll(".sw")).toHaveLength(0);
    } finally { vi.unstubAllGlobals(); }
  });

  it.each(["début", "mots", "deux côtés"])("la sélection de la prose tient pendant le flux (%s)", zone => {
    const text = "La neige est fine et légère. ".repeat(12).trimEnd();
    const {container, rerender} = render(stream(text));
    const p = container.querySelector("p")!;
    const words = p.querySelectorAll(".sw");
    const start = zone === "mots" ? words[0].firstChild! : p.firstChild!;
    const end = zone === "début" ? start : words[4].firstChild!;
    const selection = window.getSelection()!;
    selection.setBaseAndExtent(end, end === start ? 13 : 2, start, 1);
    const before = selection.toString();
    try {
      expect(before.length).toBeGreaterThan(8);
      const sentence = " le vent se lève.".repeat(15);
      for (const more of [" le", sentence, sentence + "\n\nUn autre paragraphe."]) {
        rerender(stream(text + more));
        expect(selection.toString()).toBe(before);
        expect(selection.getRangeAt(0).startContainer).toBe(selection.focusNode);
        expect(selection.getRangeAt(0).startOffset).toBe(selection.focusOffset);
      }
    } finally { selection.removeAllRanges(); }
  });

  it("ne déplace pas le premier caractère d'un mot qui reste en place", () => {
    const {container, rerender} = render(stream("Du vent au nord"));
    const mot = container.querySelectorAll(".sw")[1].firstChild!;
    const sel = getSelection()!;
    sel.setBaseAndExtent(mot, 0, mot, 4);
    try {
      rerender(stream("Du vent au nord et au sud"));
      expect(sel.toString()).toBe("vent");
      expect(sel.anchorNode).toBe(mot);
      expect(sel.focusNode).toBe(mot);
    } finally { sel.removeAllRanges(); }
  });

  it("conserve la sélection depuis un autre paragraphe, puis respecte son retrait", () => {
    const text = "Au nord.\n\nDu vent au sud 🌬️.";
    const {container, rerender} = render(stream(text));
    const [first, last] = container.querySelectorAll("p");
    const start = first.firstChild!;
    const end = last.querySelector(".sw:last-child")!.firstChild!;
    const selection = getSelection()!;
    selection.setBaseAndExtent(start, 1, end, end.textContent!.length);
    const before = selection.toString();
    try {
      const after = text + " La pluie cesse.".repeat(24);
      rerender(stream(after));
      expect(selection.toString()).toBe(before);
      expect(selection.anchorNode).toBe(start);
      selection.removeAllRanges();
      rerender(stream(after + " Le soleil revient."));
      expect(selection.rangeCount).toBe(0);
    } finally { selection.removeAllRanges(); }
  });

  it.each(["aller", "retour"])("garde les deux extrémités malgré le déplacement simultané du message (%s)", sens => {
    // Simule le recyclage d'une rangée de la liste virtuelle entre le
    // changement du texte et le rétablissement de la sélection.
    function Repere({bouge}: {bouge: boolean}) {
      const span = useRef<HTMLSpanElement>(null);
      useLayoutEffect(() => {
        if (!bouge) return;
        const row = span.current!.parentElement!;
        row.parentElement!.appendChild(row);
      }, [bouge]);
      return <span ref={span} />;
    }
    const text = "Au nord.\n\nDu vent au sud.";
    const vue = (bouge: boolean) => (
      <div>
        <div><Repere bouge={bouge}/>{stream(text + (bouge ? " La pluie cesse.".repeat(24) : ""))}</div>
        <div>Message voisin</div>
      </div>
    );
    const {container, rerender} = render(vue(false));
    const [first, last] = container.querySelectorAll("p");
    const start = first.firstChild!;
    const end = last.querySelector(".sw:last-child")!.firstChild!;
    const selection = getSelection()!;
    if (sens === "aller") selection.setBaseAndExtent(start, 1, end, 2);
    else selection.setBaseAndExtent(end, 2, start, 1);
    const before = selection.toString();
    try {
      rerender(vue(true));
      expect(selection.toString()).toBe(before);
      expect(sens === "aller" ? selection.anchorNode : selection.focusNode).toBe(start);
    } finally { selection.removeAllRanges(); }
  });

  it("ne reporte pas la sélection sur un texte remplacé", () => {
    const {container, rerender} = render(stream("Neige au nord et au sud."));
    const word = container.querySelector(".sw")!.firstChild!;
    const selection = getSelection()!;
    selection.setBaseAndExtent(word, 0, word, 4);
    try {
      rerender(stream("Pluie dans les vallées."));
      expect(selection.isCollapsed).toBe(true);
    } finally { selection.removeAllRanges(); }
  });

  it("un séparateur reçu en plusieurs fragments ne rejoue pas les animations du paragraphe précédent", () => {
    const text = "Une " + "phrase ".repeat(48) + "puis fin\u00a0!";
    const { container, rerender } = render(stream(text));
    const p = container.querySelector("p")!;
    const tail = p.querySelector("span.sw:last-child")!;
    expect(tail.textContent).toBe("!");
    for (const suffix of ["\n", "\n\n"]) {
      rerender(stream(text + suffix));
      expect(container.querySelector("p")).toBe(p);
      expect(p.querySelector("span.sw:last-child")).toBe(tail);
      expect(p.textContent).toBe(text);
    }
    rerender(stream(text + "\n\nLa suite"));
    expect(container.querySelector("p")).toBe(p);
    expect(p.querySelector(".sw")).toBeNull();
    expect(p.textContent).toBe(text);
    expect(container.querySelectorAll("p:nth-child(2) span.sw")).toHaveLength(2);
  });

  it.each(["  Essai  \n", "Près de l’eau\u00a0\r\n", "Prose.\n\nPlus tard", "Mot\nsuite", "Voir www.example.com\n", "Note\n---\n"])(
    "la prose conserve le balisage CommonMark pour %j", (text) => {
      const fast = render(stream(text));
      const reference = render(stream(text, false));
      const withoutFade = (node: HTMLElement) => {
        const copy = node.cloneNode(true) as HTMLElement;
        copy.querySelectorAll(".sw").forEach(el => el.replaceWith(el.textContent ?? ""));
        return copy.innerHTML;
      };
      expect(withoutFade(fast.container)).toBe(withoutFade(reference.container));
    },
  );

  it("ne construit que les mots récents d'un long paragraphe et conserve leurs éléments", () => {
    const first = "Intro " + "nuage  ".repeat(60_000) + "soleil";
    const {container, rerender} = render(stream(first));
    const node = container.querySelector("span.sw:last-child");
    expect(node?.textContent).toBe("soleil");
    expect(container.textContent).toBe(first);
    rerender(stream(first + " et pluie"));
    expect(container.querySelectorAll("p span")).toHaveLength(40);
    expect(node?.isConnected).toBe(true);
    expect(node?.textContent).toBe("soleil");
    expect(container.textContent).toBe(first + " et pluie");
  });

  it("en avançant d’un mot, ne déplace ni les mots lus ni leurs espaces", () => {
    const start = "une  phrase   ".repeat(30) + "fin";
    const { container, rerender } = render(stream(start));
    const p = container.querySelector("p")!;
    const words = [...p.querySelectorAll("span.sw")];
    const spaces = words.slice(1).map(word => word.previousSibling);
    const observer = new MutationObserver(() => {});
    observer.observe(p, { childList: true });
    rerender(stream(start + "   suite"));
    const records = observer.takeRecords();
    observer.disconnect();
    const removed = records.flatMap(record => [...record.removedNodes]);
    const inserted = records.flatMap(record => [...record.addedNodes]);
    expect(removed).toHaveLength(2); // le blanc et le mot absorbés dans le préfixe
    expect(inserted).toHaveLength(2);
    expect(p.querySelectorAll(".sw")).toHaveLength(40);
    expect(words.slice(1).every((word, i) => word.isConnected && word.previousSibling === spaces[i])).toBe(true);
    expect(p.textContent).toBe(start + "   suite");
  });

  it.each([
    "  Le texte   s’écrit ainsi, « près » ou loin…  ",
    "Le vent (nord-ouest) — 3,5\u00a0°C à 10\u202f%… 🌨️",
    "Résumé «\u00a0fonte\u00a0» en 2025–2026, ± 12 % (voir aussi “neige”).",
    "Équipe 👩🏽‍🔬 et suivi\u00a0 ", "Température \u202f", "A\u00a0\u202f\u00a0B",
    "Un lien (www.example.org)", "Attention (https://exemple.fr)",
    "Test (avec *italiques*)", "Une formule (x ≤ 3) et $y$",
    "Pluie et soleil au nord-est : de 2 à 10.",
    "De\u0301but  fin", "你好 世界", "Un lien WWW.exemple.fr ou www.example.net",
    "Extrait https://example.org", "   1. liste", "    code", "Une *emphase*",
    "Deux\nlignes", "Soit $x$ ou <sup>2</sup>", "Écrire &amp; copier",
  ])("conserve le rendu Markdown de %s", text => {
    const a = render(stream(text));
    const b = render(stream(text, false));
    expect(a.container.innerHTML).toBe(b.container.innerHTML);
  });

  it("garde une fenêtre bornée pour la prose scientifique française", () => {
    const text = "Température (au sol) — 3\u202f°C, 8\u00a0% et nuages 🌦️. ".repeat(250).trim();
    const {container} = render(stream(text));
    expect(container.querySelectorAll("p span")).toHaveLength(40);
    expect(container.textContent).toBe(text);
  });

  it("conserve les éléments des mots quand la fenêtre de fondu avance", () => {
    const words = Array.from({ length: 65 }, (_, i) => `mot${i}`);
    const body = (count: number) => <MdBody text={words.slice(0, count).join(" ")}
      streaming components={MD_COMPONENTS_STREAMING} remarkPlugins={REMARK} rehypePlugins={REHYPE} />;
    const { container, rerender } = render(body(39));
    for (let count = 40; count <= words.length; count++) {
      const previous = new Map([...container.querySelectorAll("p > span")]
        .map((node) => [node.textContent, node]));
      rerender(body(count));
      const animated = [...container.querySelectorAll("span.sw")];
      expect(animated).toHaveLength(Math.min(count, 40));
      for (const node of container.querySelectorAll("p > span")) {
        if (previous.has(node.textContent)) expect(node).toBe(previous.get(node.textContent));
      }
      expect(animated.map((node) => node.textContent)).toEqual(words.slice(Math.max(0, count - 40), count));
      expect(container.textContent).toBe(words.slice(0, count).join(" "));
    }
  });

  it("la queue en streaming enveloppe chaque mot dans span.sw, les blocs clos non", () => {
    const { container } = renderBody("Bloc déjà clos.\n\nLa queue en cours de frappe", true);
    const blocks = [...container.children];
    expect(blocks.length).toBe(2);
    expect(blocks[0].querySelectorAll(".sw").length).toBe(0);
    const words = [...blocks[1].querySelectorAll(".sw")].map((s) => s.textContent);
    expect(words).toEqual(["La", "queue", "en", "cours", "de", "frappe"]);
  });

  it("le texte extrait reste identique — les blancs sont des nœuds texte nus", () => {
    const { container } = renderBody("Un **mot** en gras et du texte", true);
    expect(container.textContent).toBe("Un mot en gras et du texte");
  });

  it("le code inline et les blocs de code ne sont jamais découpés", () => {
    const { container } = renderBody(
      "Voir `du code inline` ici\n\n```python\nprint(1)\n",
      true,
    );
    for (const sw of container.querySelectorAll(".sw")) {
      expect(sw.closest("code")).toBeNull();
      expect(sw.closest("pre")).toBeNull();
    }
    // le code lui-même est intact (aucun span à l'intérieur)
    const inline = container.querySelector("p code");
    expect(inline?.querySelectorAll(".sw").length).toBe(0);
    expect(inline?.textContent).toBe("du code inline");
  });

  it("rendu final (streaming=false) : aucun span.sw", () => {
    const { container } = renderBody("Un message terminé, sans aucun span.", false);
    expect(container.querySelectorAll(".sw").length).toBe(0);
  });

  it("les mots à l'intérieur d'un lien ou d'un gras de la queue sont wrappés sans casser la structure", () => {
    const { container } = renderBody("Du **gras multi mots** dans la queue", true);
    const strong = container.querySelector("strong");
    expect(strong?.textContent).toBe("gras multi mots");
    expect(strong?.querySelectorAll(".sw").length).toBe(3);
  });
});
