import { describe, expect, it } from "vitest";
import { createMarkIndexCache } from "./marge";

const ev = (text: string) => ({ kind: "text", text }) as any;

describe("createMarkIndexCache", () => {
  it("résout puis sert du cache tant que l'événement porte encore le passage", () => {
    const cache = createMarkIndexCache();
    const events = [ev("bonjour"), ev("le névé sale")];
    expect(cache.resolve(events, "névé")).toBe(1);
    expect(cache.resolve(events, "névé")).toBe(1); // hit
  });
  it("un passage introuvable est re-cherché seulement dans le nouveau texte", () => {
    const cache = createMarkIndexCache();
    const events = [ev("a"), ev("b")];
    expect(cache.resolve(events, "zzz")).toBe(-1);
    // le passage apparaît dans un événement AJOUTÉ ensuite
    expect(cache.resolve([...events, ev("zzz enfin")], "zzz")).toBe(2);
  });
  it("le dernier événement (potentiellement en croissance) est toujours re-scanné", () => {
    const cache = createMarkIndexCache();
    const growing = [ev("a"), ev("début…")];
    expect(cache.resolve(growing, "fin")).toBe(-1);
    expect(cache.resolve([ev("a"), ev("début… fin")], "fin")).toBe(1);
  });
  it("retrouve un passage de l'avant-dernière réponse quand les deux bulles avancent", () => {
    const cache = createMarkIndexCache();
    const question = ev("lire");
    expect(cache.resolve([question, ev("Nord"), ev("Sud")], "ici")).toBe(-1);
    expect(cache.resolve([question, ev("Nord ici"), ev("Sud là"), ev("fin")], "ici")).toBe(1);
  });
  it("revoit les absences et déplace la première occurrence dès un rejeu de même taille", () => {
    const cache = createMarkIndexCache();
    const events = [ev("q"), ev("autre"), ev("r"), ev("suite"), ev("écho")];
    expect(cache.resolve(events, "ici")).toBe(-1);
    expect(cache.resolve(events, "écho")).toBe(4);
    const replay = events.slice();
    replay[1] = ev("ici, écho");
    expect(cache.resolve(replay, "ici")).toBe(1);
    expect(cache.resolve(replay, "écho")).toBe(1);
    expect(cache.resolve(replay.slice(0, 1), "ici")).toBe(-1);
  });
  it("une absence ne relit pas le texte des événements inchangés", () => {
    const cache = createMarkIndexCache();
    let reads = 0;
    const past = Array.from({ length: 500 }, () => ({ get text() { reads++; return "pas de trace"; } }));
    expect(cache.resolve([...past, ev("A"), ev("B")], "neige")).toBe(-1);
    reads = 0;
    for (let i = 0; i < 25; i++) {
      expect(cache.resolve([...past, ev("A" + i), ev("B" + i)], "neige")).toBe(-1);
    }
    expect(reads).toBe(0);
  });
  it("reset vide tout (changement de fil)", () => {
    const cache = createMarkIndexCache();
    expect(cache.resolve([ev("x")], "x")).toBe(0);
    cache.reset();
    expect(cache.resolve([ev("y")], "x")).toBe(-1);
  });

  it("reste équivalent à la recherche complète après ajouts, corrections et retours en arrière", () => {
    const cache = createMarkIndexCache();
    let events = [ev("a"), ev("ab")];
    let seed = 481;
    const pick = (n: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % n;
    };
    const words = ["a", "b", "ab", "ba", "c", "aa", "neige"];
    for (let i = 0; i < 400; i++) {
      const row = ev(words[pick(words.length)]);
      const index = pick(events.length + 1);
      switch (pick(5)) {
        case 0: events = events.slice(0, index); break;
        case 1: events = events.map((old, j) => j === index ? row : old); break;
        case 2: events = [row, ...events]; break;
        default: events = [...events, row];
      }
      for (const word of words) {
        // Une marque peut rester plusieurs instantanés sans être consultée.
        if (pick(3) === 0) continue;
        expect(cache.resolve(events, word)).toBe(events.findIndex(event => event.text.includes(word)));
      }
    }
  });
});
