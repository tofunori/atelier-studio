// Typewriter du streaming (useSmoothedStream) : montage borné, révélation
// progressive du retard, FINITION déroulée en fin de tour (décision Thierry
// 2026-08-25 : « la réponse arrive tout d'un coup » — le flush téléportait
// tout le reliquat non révélé au done).
import { describe, expect, it, vi } from "vitest";
import { StrictMode } from "react";
import { act, render, renderHook, waitFor } from "@testing-library/react";
import { publishStreamHandoff, StreamHandoffs, streamTickTimer, takeStreamHandoff, useSmoothedAnswer, useSmoothedStream } from "./useSmoothedStream";
import { ThreadEventStoreContext, useLiveAnswer } from "../../hooks/useThreadEvents";
import { ChatPaneHidden, type StreamVisibility } from "./useStreamVisibility";
import { createThreadEventStore } from "../../lib/threadEventStore";

describe("arrivées du canal vivant", () => {
  const events = (text: string) => [{ kind: "streaming" as const, text, ts: 1 }];
  const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });

  it.each([false, true])("une fenêtre masquée suspend aussi les lots hors champ (mouvement réduit %s)", reduced => {
    vi.useFakeTimers();
    vi.stubGlobal("matchMedia", () => ({ matches: reduced }));
    const store = createThreadEventStore({fil: events("Cap")});
    const read = vi.spyOn(store, "liveText"), renders = vi.fn();
    const handoffs = new Map<string, number>();
    const view = renderHook(({visibility}: {visibility: StreamVisibility}) => {
      renders();
      return useSmoothedAnswer("fil", "Cap", true, "survol", visibility);
    }, {
      initialProps: {visibility: "visible" as StreamVisibility},
      wrapper: ({children}) => <StrictMode>
        <ThreadEventStoreContext.Provider value={store}>
          <StreamHandoffs.Provider value={handoffs}>{children}</StreamHandoffs.Provider>
        </ThreadEventStoreContext.Provider>
      </StrictMode>,
    });
    const write = (s: string) => act(() => store.update({fil: events(s)}));
    try {
      advance(500);
      expect(view.result.current).toBe("Cap");
      view.rerender({visibility: "offscreen"});
      write("Cap en vue");
      view.rerender({visibility: "suspended"});
      const atRest = view.result.current;
      read.mockClear(); renders.mockClear();
      let text = "Lac en vue";
      write(text);
      for (let i = 0; i < 40; i++) {
        text += " 🌊";
        write(text);
        advance(50);
      }
      expect(view.result.current).toBe(atRest);
      expect(renders).not.toHaveBeenCalled();
      expect(read).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
      expect(handoffs.size).toBe(0);
      // La fenêtre revient alors que son dernier mot reste hors champ.
      view.rerender({visibility: "offscreen"});
      expect(view.result.current).toBe(text);
      write(text + " !");
      advance(249);
      expect(view.result.current).toBe(text);
      advance(1);
      expect(view.result.current).toBe(text + " !");
      view.rerender({visibility: "suspended"});
      write("Texte corrigé 🧭");
      view.rerender({visibility: "visible"});
      expect(view.result.current).toBe("Texte corrigé 🧭");
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      view.unmount(); vi.useRealTimers(); vi.unstubAllGlobals();
    }
  });

  it("une ancienne bulle sans identifiant ne lit pas celle qui prend sa place", () => {
    const original = events("Île")[0];
    const store = createThreadEventStore({fil: [original]});
    const view = renderHook(({index, event}) => useLiveAnswer("fil", event.text, {index, event}), {
      initialProps: {index: 0, event: original},
      wrapper: ({children}) => <ThreadEventStoreContext.Provider value={store}>{children}</ThreadEventStoreContext.Provider>,
    });
    const seen = vi.fn(), old = view.result.current!;
    const unsubscribe = old.subscribe(seen);
    try {
      const next = events("Île de Ré")[0];
      store.update({fil: [next]});
      expect(old.read()).toBe("Île de Ré");
      const mer = events("Mer")[0];
      store.update({fil: [...events("Lac"), next, {kind: "user", text: "Précise."}, mer]});
      expect(seen).toHaveBeenCalledExactlyOnceWith("Île de Ré");
      expect(old.read()).toBe("Île de Ré");
      view.rerender({index: 1, event: next});
      expect(view.result.current!.read()).toBe("Île de Ré");
      view.rerender({index: 3, event: mer});
      expect(view.result.current!.read()).toBe("Mer");
    } finally { unsubscribe(); view.unmount(); }
  });

  it.each([[3, 25], [20, 1]])("à %i arrivées/s, le débit visible reste celui du moteur seul", (hz, words) => {
    vi.useFakeTimers();
    const first = "Un ";
    const store = createThreadEventStore({ fil: events(first) });
    const handoffs = new Map<string, number>();
    const updates = vi.fn();
    const live = renderHook(() => {
      const result = useSmoothedAnswer("fil", first, true, "fil");
      updates(result);
      return result;
    }, { wrapper: ({children}) => <ThreadEventStoreContext.Provider value={store}>
      <StreamHandoffs.Provider value={handoffs}>{children}</StreamHandoffs.Provider>
    </ThreadEventStoreContext.Provider> });
    const reference = renderHook(({text}) => useSmoothedStream(text, true, "témoin"), {initialProps: {text: first}});
    try {
      let text = first;
      for (let i = 0; i < hz; i++) {
        const before = updates.mock.calls.length;
        text += "mot ".repeat(words);
        act(() => store.update({ fil: events(text) }));
        expect(updates).toHaveBeenCalledTimes(before);
        reference.rerender({text});
        let left = Math.floor(1000 / hz);
        while (left > 0) {
          const delta = Math.min(left, 10);
          advance(delta);
          left -= delta;
          expect(live.result.current).toBe(reference.result.current);
        }
      }
      advance(2000);
      expect(live.result.current).toBe(text);
      expect(handoffs.get("fil")).toBe(text.length);
      act(() => store.update({ fil: [{ kind: "text", text }] }));
      live.rerender();
      expect(live.result.current).toBe(text);
      expect(handoffs.get("fil")).toBe(text.length);
    } finally {
      live.unmount();
      reference.unmount();
      takeStreamHandoff("témoin");
      vi.useRealTimers();
    }
  });

  it("garde les corrections, les lots hors champ et le retour au direct en mouvement réduit", () => {
    vi.useFakeTimers();
    let reduce = false;
    vi.stubGlobal("matchMedia", () => ({ get matches() { return reduce; } }));
    const store = createThreadEventStore({ fil: events("Début") });
    const write = (text: string) => act(() => store.update({ fil: events(text) }));
    const view = renderHook(({visible}) => useSmoothedAnswer("fil", "Début", true, "direct-fil", visible ? "visible" : "offscreen"), {
      initialProps: { visible: true },
      wrapper: ({children}) => <StrictMode><ThreadEventStoreContext.Provider value={store}>
        {children}
      </ThreadEventStoreContext.Provider></StrictMode>,
    });
    try {
      advance(100);
      expect(view.result.current).toBe("Début");
      write("Autre");
      expect(view.result.current).toBe("Autre");
      write("Ici");
      expect(view.result.current).toBe("Ici");
      view.rerender({visible: false});
      write("Ici, un ");
      advance(200);
      write("Ici, un second mot");
      advance(49);
      expect(view.result.current).toBe("Ici");
      advance(1);
      expect(view.result.current).toBe("Ici, un second mot");
      write("Ici, un second mot 🐋");
      reduce = true;
      view.rerender({visible: true});
      expect(view.result.current).toBe("Ici, un second mot 🐋");
      write("Puis la suite, en direct.");
      expect(view.result.current).toBe("Puis la suite, en direct.");
      expect(vi.getTimerCount()).toBe(0);
      view.rerender({visible: false});
      write("Puis la suite, en direct. Encore.");
      expect(vi.getTimerCount()).toBe(1);
      view.unmount();
      write("Après démontage");
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      view.unmount();
      takeStreamHandoff("direct-fil");
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });
});

describe("useSmoothedStream — typewriter du flux", () => {
  it("les deltas alimentent la même boucle, y compris lors de la finition", () => {
    const raf = vi.spyOn(streamTickTimer, "schedule").mockReturnValue(42);
    const cancel = vi.spyOn(streamTickTimer, "cancel").mockImplementation(() => {});
    const view = renderHook(({ text, working }) => useSmoothedStream(text, working, "continuous-loop"), {
      initialProps: { text: "Premier paquet de texte.", working: true },
    });
    try {
      view.rerender({ text: "Premier paquet de texte. Deuxième paquet.", working: true });
      view.rerender({ text: "Premier paquet de texte. Deuxième paquet. Fin.", working: false });
      expect(raf).toHaveBeenCalledTimes(1);
      expect(cancel).not.toHaveBeenCalled();
    } finally {
      view.unmount();
      raf.mockRestore(); cancel.mockRestore();
    }
  });

  it("une reprise après une pause ne révèle pas un paquet entier à la première frame", () => {
    let now = 0;
    let pending: (() => void) | null = null;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
    const raf = vi.spyOn(streamTickTimer, "schedule").mockImplementation(callback => { pending = callback; return 1; });
    const cancel = vi.spyOn(streamTickTimer, "cancel").mockImplementation(() => {});
    const initial = "Un début.";
    const view = renderHook(({ text }) => useSmoothedStream(text, true, "idle-resume"), { initialProps: { text: initial } });
    try {
      for (let i = 0; i < 60 && pending; i++) {
        now += 16;
        const callback: () => void = pending;
        pending = null;
        act(() => callback());
      }
      expect(view.result.current).toBe(initial);
      now += 10000;
      view.rerender({ text: initial + " glacier".repeat(30) });
      now += 16;
      act(() => pending?.());
      expect(view.result.current.length - initial.length).toBeLessThan(30);
      expect(view.result.current.length).toBeGreaterThan(initial.length);
    } finally {
      view.unmount(); clock.mockRestore(); raf.mockRestore(); cancel.mockRestore();
    }
  });

  // Banc chat_stream_bench (2026-09-15) : un delta « mot␣ » donnait DEUX
  // publications — le mot (snap en fin de mot), puis l'espace seul une frame
  // plus tard (« cible atteinte → publier tout de suite »). Sur des paquets
  // fins (Sonnet, 20/s), c'était deux fois plus de rendus Markdown que de
  // deltas. Le snap avale maintenant l'espace qui suit le mot, et la limite
  // de 40 ms vaut aussi pour la cible atteinte pendant le tour.
  it("un delta « mot␣ » se publie en une fois, jamais le mot puis l'espace", () => {
    let now = 0;
    let pending: (() => void) | null = null;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
    const raf = vi.spyOn(streamTickTimer, "schedule").mockImplementation(callback => { pending = callback; return 1; });
    const cancel = vi.spyOn(streamTickTimer, "cancel").mockImplementation(() => {});
    const published: string[] = [];
    const view = renderHook(({ text, working }) => { const out = useSmoothedStream(text, working, "word-space"); published.push(out); return out; }, { initialProps: { text: "Début ", working: true } });
    try {
      for (let f = 0; f < 60 && pending; f++) { now += 8; const cb = pending as (() => void) | null; pending = null; if (cb) act(() => cb()); }
      expect(view.result.current).toBe("Début ");
      published.length = 0;
      now += 48;
      view.rerender({ text: "Début nuages ", working: true });
      for (let f = 0; f < 60 && pending; f++) { now += 8; const cb = pending as (() => void) | null; pending = null; if (cb) act(() => cb()); }
      expect(view.result.current).toBe("Début nuages ");
      const steps = [...new Set(published)].filter(v => v !== "Début ");
      expect(steps).toEqual(["Début nuages "]);
    } finally {
      view.unmount(); clock.mockRestore(); raf.mockRestore(); cancel.mockRestore();
    }
  });

  it("pendant le tour, une cible atteinte moins de 40 ms après la dernière publication attend la frame suivante", () => {
    let now = 0;
    let pending: (() => void) | null = null;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
    const raf = vi.spyOn(streamTickTimer, "schedule").mockImplementation(callback => { pending = callback; return 1; });
    const cancel = vi.spyOn(streamTickTimer, "cancel").mockImplementation(() => {});
    let renders = 0;
    const view = renderHook(({ text, working }) => { renders += 1; return useSmoothedStream(text, working, "gate"); }, { initialProps: { text: "Un ", working: true } });
    try {
      for (let f = 0; f < 60 && pending; f++) { now += 8; const cb = pending as (() => void) | null; pending = null; if (cb) act(() => cb()); }
      // deltas de 3 caractères toutes les 16 ms (rafale) pendant 400 ms
      const before = renders;
      let text = "Un ";
      for (let k = 0; k < 25; k++) {
        text += "ab ";
        now += 8; view.rerender({ text, working: true });
        now += 8; const cb = pending as (() => void) | null; pending = null; if (cb) act(() => cb());
      }
      for (let f = 0; f < 30 && pending; f++) { now += 8; const cb = pending as (() => void) | null; pending = null; if (cb) act(() => cb()); }
      expect(view.result.current).toBe(text);
      const publishes = renders - before - 25;
      // 25 deltas sur 400 ms : sans limite ≈ 25 publications ; avec, ≤ 400/40 + 2
      expect(publishes).toBeLessThanOrEqual(12);
      expect(publishes).toBeGreaterThanOrEqual(5);
      // fin du tour : sans attendre
      text += "fin.";
      now += 1; view.rerender({ text, working: false });
      for (let f = 0; f < 10 && pending; f++) { now += 1; const cb = pending as (() => void) | null; pending = null; if (cb) act(() => cb()); }
      expect(view.result.current).toBe(text);
    } finally {
      view.unmount(); clock.mockRestore(); raf.mockRestore(); cancel.mockRestore();
    }
  });

  it("au montage d'un tour frais, la révélation part du début", async () => {
    // Le premier delta d'un provider rapide (grok) peut faire 800 caractères :
    // affiché d'un bloc au montage, c'était le début du « tout d'un coup ».
    const texte = "Premier delta assez court d'un tour qui vient de démarrer.";
    const { result } = renderHook(() => useSmoothedStream(texte, true, "row-frais"));
    expect(result.current.length).toBeLessThan(texte.length);
    await waitFor(() => expect(result.current).toBe(texte), { timeout: 3000 });
  });

  it("à la reprise d'un fil déjà long, seule une queue bornée se rejoue", () => {
    const long = "mot ".repeat(800); // 3200 caractères déjà reçus
    const { result } = renderHook(() => useSmoothedStream(long, true, "row-reprise"));
    // l'essentiel s'affiche tout de suite : on ne rejoue pas 3000 caractères
    expect(result.current.length).toBeGreaterThan(long.length - 700);
  });

  it("sans clé de relais (pensée vivante), le montage n'a pas de replay", () => {
    const texte = "Bloc de pensée déjà présent quand l'indicateur se remonte.";
    const { result } = renderHook(() => useSmoothedStream(texte, true));
    expect(result.current).toBe(texte);
  });

  it("un morceau qui arrive se révèle progressivement puis en entier", async () => {
    const initial = "Début.";
    const grown = "Début. Puis un morceau nettement plus long arrive d'un coup, à l'échelle d'une phrase complète comme le CLI le fait.";
    const { result, rerender } = renderHook(
      ({ text, working }: { text: string; working: boolean }) => useSmoothedStream(text, working),
      { initialProps: { text: initial, working: true } },
    );
    // montage d'un tour frais : la révélation démarre (préfixe, pas un bloc)
    expect(initial.startsWith(result.current)).toBe(true);
    rerender({ text: grown, working: true });
    expect(grown.startsWith(result.current)).toBe(true);
    // le drainage proportionnel converge en ~1 s
    await waitFor(() => expect(result.current).toBe(grown), { timeout: 3000 });
  });

  it("la révélation tombe sur une frontière de mot (plan 067) — jamais un mot tronqué", async () => {
    const initial = "Départ.";
    const grown = "Départ. Ensuite plusieurs mots supplémentaires arrivent pour vérifier que chaque étape intermédiaire se termine à la fin d'un mot entier.";
    const { result, rerender } = renderHook(
      ({ text, working }: { text: string; working: boolean }) => useSmoothedStream(text, working),
      { initialProps: { text: initial, working: true } },
    );
    rerender({ text: grown, working: true });
    await waitFor(() => {
      const cur = result.current;
      if (cur !== grown) {
        // état intermédiaire observé : le caractère suivant est un blanc
        // (le mot courant est entier) — le cap +24 ne joue pas ici, le
        // texte n'a aucun run sans espace de cette longueur.
        expect(/\s/.test(grown[cur.length])).toBe(true);
        throw new Error("révélation en cours");
      }
      expect(cur).toBe(grown);
    }, { timeout: 3000 });
  });

  it("fin de tour : le reliquat se déroule vite mais sans téléportation", async () => {
    const grown = "Un long texte encore en cours de révélation au moment du done. " +
      "Il reste plusieurs phrases entières à montrer, et elles doivent défiler " +
      "rapidement plutôt que d'apparaître d'un seul bloc à l'écran.";
    const { result, rerender } = renderHook(
      ({ text, working }: { text: string; working: boolean }) => useSmoothedStream(text, working),
      { initialProps: { text: "Un", working: true } },
    );
    rerender({ text: grown, working: true });
    rerender({ text: grown, working: false });
    // pas de téléportation : l'état juste après le done est encore partiel…
    expect(result.current.length).toBeLessThan(grown.length);
    // …mais la finition s'achève vite (< ~1,5 s)
    await waitFor(() => expect(result.current).toBe(grown), { timeout: 2000 });
  });

  it("relais bulle → texte final : la révélation continue au même point", async () => {
    // Au done, le reducer remplace la bulle streaming par le texte final :
    // l'ancien composant meurt avec son état. Le compte révélé se relaie par
    // la clé de rangée (stable depuis le fix du flash) pour que le texte
    // final CONTINUE la frappe au lieu d'apparaître entier.
    publishStreamHandoff("row-1", 10);
    const texte = "Un texte final dont seule la première partie était révélée au moment du remplacement.";
    const { result } = renderHook(() => useSmoothedStream(texte, false, "row-1"));
    expect(result.current.length).toBeLessThan(texte.length);
    await waitFor(() => expect(result.current).toBe(texte), { timeout: 2000 });
    expect(takeStreamHandoff("row-1")).toBeNull(); // libéré après la finition
  });

  it("sans relais, un texte final monté hors tour s'affiche entier", () => {
    const texte = "Relecture d'un vieux message : aucun typewriter.";
    const { result } = renderHook(() => useSmoothedStream(texte, false, "row-inconnue"));
    expect(result.current).toBe(texte);
  });
});

// Moteur pur du débit (plan lissage 2026-08-24) : débit constant adapté au
// flux d'arrivée au lieu du drainage proportionnel — testé à horloge simulée,
// donc sans dépendre du vrai rAF.
import { newStreamPace, paceGrowth, paceStep } from "./useSmoothedStream";

describe("paceStep — débit constant adaptatif", () => {
  const texte = (n: number) => Array.from({ length: Math.ceil(n / 6) }, (_, i) => `mot${String(i).padStart(2, "0")}`).join(" ").slice(0, n);

  it("compléter les mots respecte le débit sur une seconde", () => {
    const p = newStreamPace(0);
    const full = "glacier ".repeat(100);
    p.rate = 90;
    // Petit retard constant : le plancher domine le rattrapage.
    for (let now = 16; now <= 1000; now += 16) {
      paceStep(p, full.slice(0, p.revealed + 16), now);
    }
    // 90 chars/s + au plus un mot anticipé ; ancien snap : ~500 chars/s.
    expect(p.revealed).toBeGreaterThan(80);
    expect(p.revealed).toBeLessThan(105);
  });

  it("ne laisse pas grandir indéfiniment la file d'un fournisseur rapide", () => {
    const pace = newStreamPace(0);
    let full = "";
    for (let now = 40; now <= 30_000; now += 40) {
      if (now % 120 === 0) {
        full += "phrase ".repeat(30); // 1 750 unités UTF-16 par seconde
        paceGrowth(pace, full.length, now);
      }
      paceStep(pace, full, now);
      expect(full.length - pace.revealed).toBeLessThan(1500);
    }
    for (let now = 30_040; now <= 31_200; now += 40) paceStep(pace, full, now, true);
    expect(pace.revealed).toBe(full.length);
  });

  it("une longue indentation ne bloque pas la suite pendant plusieurs secondes", () => {
    const p = newStreamPace(0);
    const full = "mot" + " ".repeat(8000) + "suite";
    for (let now = 40; now <= 600; now += 40) paceStep(p, full, now);
    expect(p.revealed).toBe(full.length);
  });

  it("respecte les paires de substitution dans les mots longs et à la reprise", () => {
    const full = "🔭".repeat(400);
    const p = newStreamPace(0);
    for (let now = 33; p.revealed < full.length && now < 5000; now += 33) {
      paceStep(p, full, now);
      expect(p.revealed % 2).toBe(0);
    }
    expect(p.revealed).toBe(full.length);
    const hook = renderHook(() => useSmoothedStream(full + "!", true, "unicode-replay"));
    expect(hook.result.current).toBe(full.slice(0, 200));
    hook.unmount();
  });

  it("une rafale ne provoque pas de pointe : la révélation reste proche du débit d'arrivée", () => {
    const p = newStreamPace(0);
    // flux régulier à ~100 chars/s : 50 chars toutes les 500 ms
    let full = "";
    for (let t = 500; t <= 2000; t += 500) {
      full = texte((t / 500) * 50);
      paceGrowth(p, full.length, t);
    }
    // grosse rafale : +600 chars d'un coup à t=2000
    full = texte(full.length + 600);
    paceGrowth(p, full.length, 2000);
    // premier tick après la rafale (33 ms) : l'ancien drainage 12 % aurait
    // révélé ~72 chars ; le débit adaptatif reste borné par arrivée + rattrapage
    p.revealed = 200; p.lastTickAt = 2000;
    paceStep(p, full, 2033);
    const step1 = p.revealed - 200;
    expect(step1).toBeGreaterThan(0);
    expect(step1).toBeLessThan(45); // ~(100 cps adapté + rattrapage τ) * 33 ms, marge word-snap
  });

  it("le retard converge : un gros backlog est résorbé en moins de ~2,5 s", () => {
    const p = newStreamPace(0);
    const full = texte(600);
    paceGrowth(p, full.length, 0);
    let t = 0;
    while (p.revealed < full.length && t < 2500) {
      t += 33;
      paceStep(p, full, t);
    }
    expect(p.revealed).toBe(full.length);
  });

  it("jamais de gel : un petit retard progresse même sans nouveau flux", () => {
    const p = newStreamPace(0);
    const full = texte(30);
    paceGrowth(p, full.length, 0);
    paceStep(p, full, 33);
    expect(p.revealed).toBeGreaterThan(0);
  });

  it("cadence Claude réelle (95 chars / 310 ms) : révélation continue, jamais par bloc", () => {
    // Cadence MESURÉE au WS le 2026-08-25 : 11 deltas de ~95 caractères
    // toutes les ~310 ms (« la réponse arrive tout d'un coup » — ce test fixe
    // ce que le moteur doit faire de cette cadence : du continu).
    const p = newStreamPace(0);
    const mot = "glace ";
    let full = "";
    let t = 0;
    let plusGrandSaut = 0;
    let precedent = 0;
    for (let delta = 0; delta < 11; delta += 1) {
      full += mot.repeat(16); // ~96 chars
      paceGrowth(p, full.length, t);
      const fin = t + 310;
      while (t < fin) {
        t += 16; // une frame 60 Hz
        paceStep(p, full, t);
        plusGrandSaut = Math.max(plusGrandSaut, p.revealed - precedent);
        precedent = p.revealed;
      }
    }
    // continue : jamais plus d'une dizaine de caractères par frame (un mot),
    // et le retard ne s'accumule pas au point d'un flush massif en fin de tour
    expect(plusGrandSaut).toBeLessThanOrEqual(24);
    expect(p.revealed).toBeGreaterThan(full.length * 0.7);
  });

  it("frontière de mot : chaque état intermédiaire finit un mot entier", () => {
    const p = newStreamPace(0);
    const full = texte(300);
    paceGrowth(p, full.length, 0);
    let t = 0;
    while (p.revealed < full.length && t < 5000) {
      t += 33;
      paceStep(p, full, t);
      if (p.revealed < full.length) {
        // jamais en plein mot : le pas s'arrête après le blanc qui suit le mot
        // (ou, à la limite, juste devant lui)
        expect(/\s/.test(full[p.revealed - 1]) || /\s/.test(full[p.revealed])).toBe(true);
      }
    }
  });

  it("le débit s'adapte : flux lent → révélation lente (pas de rattrapage brutal)", () => {
    const p = newStreamPace(0);
    // flux lent ~40 chars/s pendant 3 s
    let full = "";
    for (let t = 1000; t <= 3000; t += 1000) {
      full = texte((t / 1000) * 40);
      paceGrowth(p, full.length, t);
    }
    // le débit estimé reste dans l'ordre de grandeur du flux réel
    expect(p.rate).toBeGreaterThan(15);
    expect(p.rate).toBeLessThan(90);
  });
});


it("à 120 Hz, publie à cadence bornée sans laisser les rendus parents avancer le texte", () => {
  let now = 0;
  let callback: (() => void) | undefined;
  const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
  const raf = vi.spyOn(streamTickTimer, "schedule").mockImplementation(cb => { callback = cb; return 1; });
  const cancel = vi.spyOn(streamTickTimer, "cancel").mockImplementation(() => {});
  const text = "glacier ".repeat(1000);
  const view = renderHook(() => useSmoothedStream(text, true, "cadence-120"));
  let changes = 0;
  let previous = view.result.current;
  try {
    for (let i = 0; i < 120; i++) {
      now += 1000 / 120;
      act(() => callback?.());
      const published = view.result.current;
      view.rerender();
      expect(view.result.current).toBe(published);
      if (published !== previous) changes += 1;
      previous = published;
    }
    expect(changes).toBeLessThanOrEqual(26);
    expect(changes).toBeGreaterThan(10);
    now += 16;
    while (view.result.current !== text && now < 4000) {
      act(() => callback?.());
      now += 16;
    }
    expect(view.result.current).toBe(text);
  } finally {
    view.unmount(); clock.mockRestore(); raf.mockRestore(); cancel.mockRestore();
  }
});

it("une cible raccourcie entre deux publications finit de s'afficher", () => {
  let now = 0;
  let callback: (() => void) | undefined;
  const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
  const raf = vi.spyOn(streamTickTimer, "schedule").mockImplementation(cb => { callback = cb; return 1; });
  const cancel = vi.spyOn(streamTickTimer, "cancel").mockImplementation(() => {});
  const text = "x ".repeat(200);
  const view = renderHook(({ text }) => useSmoothedStream(text, true, "short-snapshot"), { initialProps: { text } });
  try {
    now = 16; act(() => callback?.());
    const first = view.result.current.length;
    now = 32; act(() => callback?.());
    expect(view.result.current.length).toBe(first);
    const corrected = text.slice(0, first + 2);
    view.rerender({ text: corrected });
    expect(view.result.current).toBe(corrected);
  } finally {
    view.unmount(); clock.mockRestore(); raf.mockRestore(); cancel.mockRestore();
  }
});


it("un remontage de la même bulle virtualisée ne retire pas les mots déjà visibles", () => {
  // Éprouver le relais à temps égal, même si la CI partage son processeur.
  vi.useFakeTimers();
  const text = "Il faudrait dimensionner et valider le traitement avant de lancer l’ensemble.";
  const full = text + " Puis vérifier les résultats.";
  const key = "remount-live";
  const handoffs = new Map<string, number>();
  const mount = (value: string) => renderHook(() => useSmoothedStream(value, true, key), {
    wrapper: ({ children }) => (
      <StrictMode>
        <StreamHandoffs.Provider value={handoffs}>{children}</StreamHandoffs.Provider>
      </StrictMode>
    ),
  });
  let view = mount(text);
  try {
    act(() => { vi.advanceTimersByTime(1000); });
    expect(view.result.current).toBe(text);
    view.unmount();
    expect(handoffs.get(key)).toBe(text.length);
    view = mount(full);
    expect(view.result.current).toBe(text);
    act(() => { vi.advanceTimersByTime(1000); });
    expect(view.result.current).toBe(full);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    view.unmount();
    vi.useRealTimers();
  }
});

it("le double rendu StrictMode conserve le même relais vers la finition", () => {
  publishStreamHandoff("strict-final", 15);
  const text = "Une réponse terminée dont la fin reste à dérouler.";
  const view = renderHook(() => useSmoothedStream(text, false, "strict-final"), { wrapper: StrictMode });
  expect(view.result.current).toBe(text.slice(0, 15));
  view.unmount();
});

it("une réponse rattrapée en plein milieu ne se retape pas depuis son début", async () => {
  // Les derniers mots d'abord (le direct), puis tout ce que le serveur redit.
  const debut = "Le glacier recule. ".repeat(120);
  const lus: string[] = [];
  const view = renderHook(({ text }) => {
    const lu = useSmoothedStream(text, true, "rattrapage");
    lus.push(lu);
    return lu;
  }, { initialProps: { text: "depuis 1984" } });
  await waitFor(() => expect(view.result.current).toBe("depuis 1984"));
  lus.length = 0;
  const entier = `${debut}depuis 1984 au moins`;
  view.rerender({ text: entier });
  // jamais une image où le texte rétrécit à ses premiers mots
  expect(view.result.current.length).toBeGreaterThan(entier.length - 700);
  await waitFor(() => expect(view.result.current).toBe(entier), { timeout: 3000 });
  view.unmount();
});

it("une pensée rattrapée se montre entière tout de suite", () => {
  const entiere = "Je compare d'abord les deux méthodes, puis je regarde les stations.";
  const view = renderHook(({ text }) => useSmoothedStream(text, true), { initialProps: { text: "les stations." } });
  view.rerender({ text: entiere });
  expect(view.result.current).toBe(entiere);
  view.unmount();
});

describe("lissage hors de la vue", () => {
  it("avec animations réduites, publie les 40 deltas hors champ en huit lots et affiche le direct sans délai", () => {
    vi.useFakeTimers();
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    const key = "direct-background";
    let text = "Début de la réponse. ";
    const view = renderHook(({ text, visible }) => useSmoothedStream(text, true, key, visible ? "visible" : "offscreen"), {
      initialProps: { text, visible: true }, wrapper: StrictMode,
    });
    try {
      expect(view.result.current).toBe(text);
      text += "Un paragraphe déjà affiché. ".repeat(40);
      view.rerender({ text, visible: true });
      expect(view.result.current).toBe(text);
      expect(vi.getTimerCount()).toBe(0);

      let last = text;
      for (let i = 1; i <= 40; i++) {
        text += "suite ";
        view.rerender({ text, visible: false });
        expect(view.result.current).toBe(last);
        act(() => { vi.advanceTimersByTime(50); });
        if (i % 5 === 0) last = text;
        expect(view.result.current).toBe(last);
      }
      expect(vi.getTimerCount()).toBe(0);
      text += "Dernier lot en attente 🐋";
      view.rerender({ text, visible: false });
      expect(vi.getTimerCount()).toBe(1);
      view.rerender({ text, visible: true });
      expect(view.result.current).toBe(text);
      expect(vi.getTimerCount()).toBe(0);
      expect(takeStreamHandoff(key)).toBeNull();
    } finally {
      view.unmount();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it("changer la préférence interrompt la frappe sans décaler un lot hors champ ni rejouer les mots lus", () => {
    vi.useFakeTimers();
    let reduce = false;
    vi.stubGlobal("matchMedia", () => ({ get matches() { return reduce; } }));
    const key = "toggle-reduced-motion";
    let text = "Une phrase. ".repeat(20);
    const view = renderHook(({ text, visible }) => useSmoothedStream(text, true, key, visible ? "visible" : "offscreen"), {
      initialProps: { text, visible: true },
    });
    try {
      act(() => { vi.advanceTimersByTime(80); });
      expect(view.result.current.length).toBeLessThan(text.length);
      reduce = true;
      view.rerender({ text, visible: true });
      expect(view.result.current).toBe(text);
      expect(vi.getTimerCount()).toBe(0);
      expect(takeStreamHandoff(key)).toBeNull();

      const last = text;
      text += "Premier ajout. ";
      view.rerender({ text, visible: false });
      act(() => { vi.advanceTimersByTime(200); });
      reduce = false;
      text += "Deuxième ajout. ";
      view.rerender({ text, visible: false });
      expect(view.result.current).toBe(last);
      act(() => { vi.advanceTimersByTime(50); });
      expect(view.result.current).toBe(text);
      text += "En attente. ";
      view.rerender({ text, visible: false });
      view.rerender({ text, visible: true });
      expect(view.result.current).toBe(text);
      expect(vi.getTimerCount()).toBe(0);
      const next = text + "Suite. ".repeat(30);
      view.rerender({ text: next, visible: true });
      expect(view.result.current).toBe(text);
      act(() => { vi.advanceTimersByTime(80); });
      expect(view.result.current.length).toBeGreaterThan(text.length);
      expect(view.result.current.length).toBeLessThan(next.length);
    } finally {
      view.unmount();
      takeStreamHandoff(key);
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it("regroupe les deltas cachés et rejoint la fin avant le retour à l'écran", () => {
    vi.useFakeTimers();
    const key = "stream-background";
    const view = renderHook(({ text, visible }) => useSmoothedStream(text, true, key, visible ? "visible" : "offscreen"), {
      initialProps: { text: "Une réponse progressivement révélée. ".repeat(10), visible: true },
    });
    try {
      act(() => { vi.advanceTimersByTime(80); });
      const initial = view.result.current;
      expect(initial.length).toBeGreaterThan(0);
      let text = "Une réponse progressivement révélée. ".repeat(10);
      for (let i = 0; i < 5; i++) {
        text += "texte ";
        view.rerender({ text, visible: false });
        act(() => { vi.advanceTimersByTime(48); });
      }
      expect(view.result.current).toBe(initial);
      act(() => { vi.advanceTimersByTime(10); });
      expect(view.result.current).toBe(text);
      expect(takeStreamHandoff(key)).toBeNull();
      expect(vi.getTimerCount()).toBe(0);
      text += "suite 🐋 ".repeat(200);
      view.rerender({ text, visible: false });
      expect(vi.getTimerCount()).toBe(1);
      view.rerender({ text, visible: true });
      expect(view.result.current).toBe(text);
      expect(vi.getTimerCount()).toBe(0);
      view.rerender({ text: text + "encore ".repeat(60), visible: true });
      act(() => { vi.advanceTimersByTime(80); });
      expect(view.result.current.length).toBeGreaterThan(text.length);
      expect(view.result.current.length).toBeLessThan(text.length + 60);
    } finally {
      view.unmount();
      takeStreamHandoff(key);
      vi.useRealTimers();
    }
  });

  it.each(["offscreen", "suspended"] as const)("une fin de réponse hors champ (%s) se lit en entier et ne laisse aucune minuterie", (mode) => {
    vi.useFakeTimers();
    const key = "end-background";
    const text = "Bonjour ".repeat(60);
    try {
      const live = renderHook(({visible}) => useSmoothedStream(text, true, key, visible ? "visible" : mode), {
        initialProps: {visible: true},
      });
      act(() => { vi.advanceTimersByTime(80); });
      live.rerender({visible: false});
      live.unmount();
      expect(vi.getTimerCount()).toBe(0);
      const done = renderHook(() => useSmoothedStream(text, false, key));
      expect(done.result.current).toBe(text);
      expect(vi.getTimerCount()).toBe(0);
      done.unmount();
    } finally {
      takeStreamHandoff(key);
      vi.useRealTimers();
    }
  });
});

it("seul le texte encore en finition écoute la fenêtre et le démontage arrête la minuterie", () => {
  vi.useFakeTimers();
  const added = vi.spyOn(document, "addEventListener");
  const removed = vi.spyOn(document, "removeEventListener");
  const key = "finition-seule";
  const text = "Les nuages se forment en altitude.";
  const listeners = () => added.mock.calls.filter(([event]) => event === "visibilitychange");
  try {
    const archive = renderHook(() => useSmoothedStream(text, false, "archive"));
    expect(listeners()).toHaveLength(0);
    archive.unmount();
    publishStreamHandoff(key, 2);
    const answer = renderHook(() => useSmoothedStream(text, false, key));
    expect(listeners()).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(1);
    answer.unmount();
    expect(removed).toHaveBeenCalledWith("visibilitychange", listeners()[0][1]);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    added.mockRestore();
    removed.mockRestore();
    takeStreamHandoff(key);
    vi.useRealTimers();
  }
});

it.each([false, true])("la fenêtre masquée pendant la finition ne retape pas le reliquat au retour (démarrage masqué %s)", hidden => {
  vi.useFakeTimers();
  const key = "finition-masquée";
  const text = "Névé au soleil. ".repeat(50);
  const visibility = vi.spyOn(document, "hidden", "get").mockReturnValue(hidden);
  publishStreamHandoff(key, 30);
  const view = renderHook(() => useSmoothedStream(text, false, key));
  try {
    if (!hidden) {
      expect(view.result.current).toBe(text.slice(0, 30));
      expect(vi.getTimerCount()).toBe(1);
      visibility.mockReturnValue(true);
      act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    }
    expect(vi.getTimerCount()).toBe(0);
    const previous = view.result.current;
    act(() => { vi.advanceTimersByTime(2000); });
    expect(view.result.current).toBe(previous);
    visibility.mockReturnValue(false);
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(view.result.current).toBe(text);
    expect(takeStreamHandoff(key)).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    view.unmount();
    visibility.mockRestore();
    takeStreamHandoff(key);
    vi.useRealTimers();
  }
});

it.each([false, true])("la galerie suspend aussi le passage au texte final (fin à couvert %s)", hidden => {
  vi.useFakeTimers();
  const key = "finition-galerie";
  const text = "Névé au soleil. ".repeat(50);
  const handoffs = new Map([[key, 30]]);
  function Answer() {
    return <p>{useSmoothedStream(text, false, key)}</p>;
  }
  const pane = (covered: boolean) => (
    <StreamHandoffs.Provider value={handoffs}>
      <ChatPaneHidden.Provider value={covered}><Answer /></ChatPaneHidden.Provider>
    </StreamHandoffs.Provider>
  );
  const view = render(pane(hidden));
  try {
    if (!hidden) {
      expect(vi.getTimerCount()).toBe(1);
      view.rerender(pane(true));
    }
    expect(vi.getTimerCount()).toBe(0);
    expect(handoffs.size).toBe(0);
    view.rerender(pane(false));
    expect(view.container.textContent).toBe(text);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    view.unmount();
    vi.useRealTimers();
  }
});

it("groupe les mots d'une rafale sans retarder le début ni la fin", () => {
  vi.useFakeTimers();
  const key = "batched-words";
  const text = "glace ".repeat(26);
  const view = renderHook(({working}) => useSmoothedStream(text, working, key), {initialProps: {working: true}});
  try {
    act(() => { vi.advanceTimersByTime(40); });
    const first = view.result.current;
    expect(first.length).toBeGreaterThan(0);
    expect(first.length).toBeLessThan(20);
    act(() => { vi.advanceTimersByTime(40); });
    expect(view.result.current).toBe(first);
    act(() => { vi.advanceTimersByTime(24); });
    expect(view.result.current.length).toBeGreaterThan(first.length);
    expect(view.result.current.length - first.length).toBeLessThanOrEqual(24);
    view.rerender({working: false});
    act(() => { vi.advanceTimersByTime(400); });
    expect(view.result.current).toBe(text);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    view.unmount();
    takeStreamHandoff(key);
    vi.useRealTimers();
  }
});
