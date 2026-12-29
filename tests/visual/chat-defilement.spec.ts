// Défilement du chat pendant qu'une réponse s'écrit, dans un vrai navigateur :
// la vue suit la fin sans à-coups, et ne reprend jamais la main à quelqu'un
// qui lit. Règles : src/lib/chat/readerScroll.ts.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { installerPiloteur, type Image } from "./fil-pilote";

test.use({ reducedMotion: "no-preference", viewport: { width: 900, height: 720 } });
test.beforeEach(async ({ page }) => {
  await page.addInitScript(installerPiloteur);
  await page.goto("/#chatlive");
  await page.waitForFunction(() => !!window.__fil);
});

const commencer = async (page: Page, options?: { tours?: number; outils?: number }) => {
  await page.evaluate((o) => window.__essai.commencer(o), options);
  await page.waitForTimeout(400);
};
type Ecriture = { mots: number; paquet?: number; cadence?: number; prefixe?: string };
const ecrire = (page: Page, options: Ecriture) => page.evaluate((o) => window.__essai.ecrire(o), options);
/** Lance l'écriture sans l'attendre : le lecteur agit pendant ce temps. */
const ecrirePendant = (page: Page, options: Ecriture) => page.evaluate((o) => { void window.__essai.ecrire(o); }, options);
const relever = (page: Page, repere?: string) => page.evaluate((r) => window.__essai.relever(r), repere);
const arreter = (page: Page) => page.evaluate(() => window.__essai.arreter());
const messages = (page: Page) => page.locator(".messages").last();
const bouton = (page: Page) => page.locator(".ui-scroll-to-bottom");
/** Ce qui reste sous la vue, en pixels. */
const reste = (page: Page) => messages(page).evaluate((m) => m.scrollHeight - m.clientHeight - m.scrollTop);
/** Attend que la vue soit posée à la fin, et que le relevé l'ait vue posée : une
 * machine chargée glisse encore 600 ms après le dernier mot. */
const arrivee = async (page: Page) => {
  await page.waitForTimeout(600);
  await expect.poll(() => reste(page)).toBeLessThanOrEqual(1);
  await page.waitForTimeout(200);
  await expect.poll(() => reste(page)).toBeLessThanOrEqual(1);
};
/** Amplitude des places prises par le repère : 0 = la lecture n'a pas bougé. */
const derive = (images: Image[]) => {
  const places = images.map((image) => image.repere).filter((place): place is number => place != null);
  expect(places.length).toBeGreaterThan(20);
  return Math.max(...places) - Math.min(...places);
};
/** Lignes du fil que l'on peut ouvrir. */
const replies = (page: Page) => messages(page).locator("[aria-expanded=\"false\"]");
const revenirEnBas = async (page: Page) => {
  if (await bouton(page).getAttribute("data-active") === "true") await bouton(page).click();
  await page.waitForTimeout(700);
};
const versLeHaut = async (page: Page, px: number) => {
  await messages(page).hover();
  await page.mouse.wheel(0, -px);
};

const couvrir = (page: Page, mode: "atelier" | "plein" | null) =>
  page.evaluate((voile) => window.__fil!.couvrir(voile), mode);

const animationsActives = (zone: Locator) => zone.evaluate(root =>
  root.getAnimations({subtree: true}).filter(a =>
    a.playState === "running" && a.effect?.getComputedTiming().endTime === Infinity,
  ).length,
);

for (const mode of ["atelier", "plein"] as const) {
  test(`chat masqué (${mode}) : la réponse commence à couvert et reprend sans perdre le brouillon`, async ({ page }) => {
    const erreurs: string[] = [];
    page.on("pageerror", error => erreurs.push(error.message));
    await commencer(page, { tours: 100 });
    await page.evaluate(() => window.__essai.finir());
    const champ = page.locator(".composer .ta-wrap textarea").last();
    await champ.fill("Revoir les glaciers");
    await couvrir(page, mode);
    if (mode === "atelier") await expect(champ).toBeHidden();
    await page.evaluate(() => window.__essai.demander());
    await ecrire(page, { mots: 421, paquet: 30, cadence: 45 });
    await expect(messages(page)).toHaveCount(1);
    await expect(messages(page)).not.toContainText("Paragraphe-8");
    await couvrir(page, null);
    await expect(champ).toHaveValue("Revoir les glaciers");
    await expect(messages(page).locator(".is-streaming")).toContainText("Paragraphe-8");
    await ecrire(page, { mots: 60, paquet: 30 });
    await page.evaluate(() => window.__essai.finir());
    await expect(messages(page)).toContainText("Paragraphe-9");
    await expect.poll(() => reste(page)).toBeLessThanOrEqual(1);
    expect(erreurs).toEqual([]);
  });
}

test("chat masqué : lire un sous-agent suspend le rendu du fil parent seulement", async ({ page }) => {
  await commencer(page);
  // Le premier clic peut précéder le chargement de la liste des agents.
  let charger!: () => void;
  const attente = new Promise<void>(resolve => { charger = resolve; });
  await page.route("**/AgentsMenu-*.js", async route => {
    await attente;
    await route.continue();
  }, { times: 1 });
  const reponse = messages(page).locator(".is-streaming");
  try {
    await page.evaluate(() => window.__fil!.recevoir({
      kind: "tool_update", id: "delegation", name: "agent:spawnAgent", ts: Date.now(),
      output: "", status: "inProgress", source: "codex",
      agentActivity: {
        tool: "spawnAgent", receiverThreadIds: ["lecteur"], description: "Vérification",
        agentsStates: { lecteur: { status: "running" } }, prompt: "Lire les légendes des figures.",
      },
    }));
    await ecrire(page, { mots: 12, paquet: 12 });
    await expect(reponse).toContainText("Paragraphe-1");
    const bouton = page.locator(".chat-subagents-trigger");
    await expect(bouton).toHaveAttribute("aria-busy", "true");
    await bouton.press("Enter");
    await bouton.press("Escape");
    await bouton.click();
  } finally {
    charger();
  }
  await page.locator(".agents-menu-item").click();
  const agent = page.getByTestId("subagent-view");
  await expect(agent).toBeVisible();
  await expect(agent).toContainText("Lire les légendes");
  await expect.poll(() => animationsActives(agent)).toBeGreaterThan(0);
  await couvrir(page, "plein");
  await expect.poll(() => animationsActives(agent)).toBe(0);
  await couvrir(page, null);
  await expect.poll(() => animationsActives(agent)).toBeGreaterThan(0);
  await page.evaluate(() => window.__fil!.agent("lecteur", "1", [{ kind: "delta", text: "Figure une" }]));
  await expect(agent).toContainText("Figure une");
  const passage = await reponse.textContent();
  await ecrire(page, { mots: 360, paquet: 30, cadence: 35 });
  await page.evaluate(() => window.__fil!.agent("lecteur", "2", [{ kind: "delta", text: "Figure une et figure deux" }]));
  await expect(agent).toContainText("Figure une et figure deux");
  expect(await reponse.textContent()).toBe(passage);
  await page.keyboard.press("Escape");
  await expect(agent).toBeHidden();
  await expect(reponse).toContainText("Paragraphe-7");
  await expect.poll(() => reste(page)).toBeLessThanOrEqual(1);
});

test("chat masqué : le lecteur retrouve son paragraphe même si la réponse se termine à couvert", async ({ page }) => {
  await commencer(page, { tours: 100 });
  await ecrire(page, { mots: 61, paquet: 20 });
  await versLeHaut(page, 850);
  await expect(bouton(page)).toHaveAttribute("data-active", "true");
  await page.waitForTimeout(350);
  const { repere, avant } = await messages(page).evaluate(m => {
    const vue = m.getBoundingClientRect();
    const lu = [...m.querySelectorAll("p")].find(p => {
      const boite = p.getBoundingClientRect();
      return p.textContent?.startsWith("Phrase ") && boite.top >= vue.top && boite.top < vue.bottom;
    })!;
    return { repere: lu.textContent!.slice(0, 40), avant: lu.getBoundingClientRect().top - vue.top };
  });
  await couvrir(page, "atelier");
  await expect(messages(page)).toBeHidden();
  await ecrire(page, { mots: 480, paquet: 40, cadence: 25 });
  await page.evaluate(() => window.__essai.finir());
  await couvrir(page, null);
  await expect(messages(page)).toBeVisible();
  await relever(page, repere);
  await page.waitForTimeout(650);
  const apres = (await arreter(page)).at(-1)!.repere;
  expect(apres).not.toBeNull();
  expect(Math.abs(apres! - avant)).toBeLessThanOrEqual(1);
  await expect(bouton(page)).toHaveAttribute("data-active", "true");
  await revenirEnBas(page);
  await expect(messages(page)).toContainText("Paragraphe-10");
  await expect.poll(() => reste(page)).toBeLessThanOrEqual(1);
});

test("chat masqué : la fin reçue à couvert est lisible dès le retour, sans nouvelle frappe", async ({ page }) => {
  await commencer(page);
  await ecrire(page, { mots: 90, paquet: 30 });
  await expect(messages(page).locator(".is-streaming")).toContainText("Paragraphe-1");
  await couvrir(page, "atelier");
  await expect(messages(page)).toBeHidden();
  await ecrire(page, { mots: 480, paquet: 60, cadence: 25 });
  await page.evaluate(() => window.__essai.finir());
  await couvrir(page, null);
  await expect(messages(page)).toBeVisible();
  const retour = await messages(page).evaluate(async m => {
    // Laisser la liste remesurer ses rangées et le flux relire son instantané.
    for (let i = 0; i < 6; i++) await new Promise(requestAnimationFrame);
    return { entier: m.innerText.includes("Paragraphe-10"), distance: m.scrollHeight - m.clientHeight - m.scrollTop };
  });
  expect(retour.entier).toBe(true);
  expect(retour.distance).toBeLessThanOrEqual(1);
});

test("chat masqué : un fil ouvert sous l'atelier suit aussi les fragments reçus après son retour", async ({ page }) => {
  await couvrir(page, "atelier");
  await expect(page.locator('[data-panel-id="chat"]')).toBeHidden();
  await commencer(page, { tours: 80 });
  await ecrire(page, { mots: 61, paquet: 10 });
  await couvrir(page, null);
  await expect(messages(page)).toBeVisible();
  await expect(messages(page)).toContainText("Paragraphe-2");
  await ecrire(page, { mots: 360, paquet: 20, cadence: 30 });
  await expect(messages(page).locator(".is-streaming")).toContainText("Paragraphe-8");
  await expect.poll(() => reste(page)).toBeLessThanOrEqual(1);
  await versLeHaut(page, 550);
  await expect(bouton(page)).toHaveAttribute("data-active", "true");
});

test("chat masqué : la commande suspend ses animations sous la galerie, même si elle finit à couvert", async ({ page }) => {
  await commencer(page, { tours: 1 });
  const loops = () => animationsActives(page.locator(".timeline-scroll-wrap").last());
  await page.evaluate(() => window.__essai.outil("lecture"));
  await expect.poll(loops).toBeGreaterThan(0);
  await couvrir(page, "plein");
  await expect.poll(loops).toBe(0);
  await couvrir(page, null);
  await expect.poll(loops).toBeGreaterThan(0);
  await couvrir(page, "plein");
  await page.evaluate(() => {
    window.__essai.outil("lecture", true);
    window.__essai.finir();
  });
  await expect.poll(loops).toBe(0);
  await couvrir(page, null);
  await expect(messages(page).locator(".activity-cluster.is-active")).toHaveCount(0);
  await expect.poll(loops).toBe(0);
});

test("chat masqué : un travail en cours de lecture ne se replie pas à couvert", async ({ page }) => {
  await commencer(page, { tours: 1 });
  await ecrire(page, { mots: 200, paquet: 10, cadence: 15 });
  await page.evaluate(() => {
    window.__essai.poser();
    for (const id of ["a", "b", "c", "d"]) { window.__essai.outil(id); window.__essai.outil(id, true); }
  });
  await ecrire(page, { mots: 60, paquet: 10 });
  await page.waitForTimeout(450);
  await versLeHaut(page, 420);
  await expect(bouton(page)).toHaveAttribute("data-active", "true");
  await page.waitForTimeout(350);
  await couvrir(page, "atelier");
  await expect(messages(page)).toBeHidden();
  await page.evaluate(() => window.__essai.finir());
  await couvrir(page, null);
  await expect(messages(page)).toBeVisible();
  await expect(bouton(page)).toHaveAttribute("data-active", "true");
  const pli = messages(page).locator(".ui-activity.is-summary .ui-activity-trigger");
  await expect(pli).toHaveCount(0);
  await bouton(page).click();
  await expect(pli.last()).toHaveAttribute("aria-expanded", "false");
  await expect.poll(() => reste(page)).toBeLessThanOrEqual(1);
});

test("les tableaux s'adaptent au volet pendant la réponse et à la relecture", async ({ page }) => {
  await page.emulateMedia({reducedMotion: "reduce"});
  await commencer(page, {tours: 0});
  const sizes = [2, 3, 4, 5, 9, 10];
  const grid = (n: number) => {
    const line = (cell: (i: number) => string) => "|" + Array.from({length: n}, (_, i) => cell(i)).join("|") + "|";
    return [line(i => "C" + i), line(() => "---"), line(i => String(i))].join("\n");
  };
  await ecrire(page, {mots: 1, prefixe: sizes.map(grid).join("\n\n") + "\n\n"});
  for (const live of [true, false]) {
    if (!live) await page.evaluate(() => window.__essai.finir());
    const tables = messages(page).locator((live ? ".is-streaming " : ".chat-md:not(.is-streaming) ") + ".md-table");
    await expect(tables).toHaveCount(sizes.length);
    const layouts = await tables.evaluateAll((panels) => panels.map(panel => {
      const width = panel as HTMLElement;
      const table = width.querySelector("table")!, cell = width.querySelector<HTMLElement>("tbody td + td")!;
      const original = width.style.cssText;
      try {
        width.style.maxWidth = "none";
        return [28, 38, 56].map(em => {
          width.style.width = em + "em";
          const css = getComputedStyle(cell);
          return [getComputedStyle(table).display, css.display, cell.dataset.label,
            css.paddingInlineStart, width.scrollWidth <= width.clientWidth + 1];
        });
      } finally { width.style.cssText = original; }
    }));
    expect(layouts).toEqual(sizes.map(n => [28, 38, 56].map(em => {
      const stack = em === 28 && n >= 3 || em === 38 && n >= 5;
      return [stack ? "block" : "table", stack ? "grid" : "table-cell", "C1",
        stack ? "0px" : n >= 10 && em === 56 ? "4px" : "12px", true];
    })));
  }
});

test("la vue glisse avec la réponse, sans saut ni bouton « Aller en bas »", async ({ page }) => {
  await commencer(page, { outils: 2 });
  await relever(page);
  await ecrire(page, { mots: 420, cadence: 25 });
  await arrivee(page);
  const images = await arreter(page);
  expect(images.filter((image) => image.bouton).length).toBe(0);
  expect(Math.abs(images[images.length - 1].reste)).toBeLessThanOrEqual(1);
  const pas = images.slice(1).map((image, i) => image.haut - images[i].haut);
  expect(Math.min(...pas)).toBeGreaterThanOrEqual(0);
  // une ligne fait 23 px : elle doit monter en plusieurs images
  const avance = pas.reduce((somme, d) => somme + d, 0);
  const parSauts = pas.filter((d) => d >= 20).reduce((somme, d) => somme + d, 0);
  expect(avance).toBeGreaterThan(400);
  expect(parSauts / avance).toBeLessThan(0.2);
});

test("avec les positions entières de WebKit, la vue atteint la fin et le suivi s'arrête", async ({ page }) => {
  await commencer(page);
  await page.evaluate(() => window.__essai.positionsEntieres());
  await relever(page);
  await ecrire(page, { mots: 200, cadence: 25 });
  await arrivee(page);
  const images = await arreter(page);
  expect(images[images.length - 1].reste).toBeLessThanOrEqual(1);
  // jamais immobile à quelques pixels de la fin : un pas plus petit qu'un
  // pixel, arrondi, n'avancerait plus
  let arret = 0;
  let plusLong = 0;
  images.forEach((image, i) => {
    arret = i > 0 && image.reste > 1 && image.haut === images[i - 1].haut ? arret + 1 : 0;
    plusLong = Math.max(plusLong, arret);
  });
  expect(plusLong).toBeLessThanOrEqual(3);
  const avant = await page.evaluate(() => window.__essai.ecritures);
  await page.waitForTimeout(400);
  expect(await page.evaluate(() => window.__essai.ecritures)).toBe(avant);
});

test("« réduire les animations » : la fin reste collée, sans glissade", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await commencer(page);
  await relever(page);
  await ecrire(page, { mots: 240, cadence: 25 });
  const images = await arreter(page);
  expect(images.filter((image) => image.bouton).length).toBe(0);
  expect(Math.max(...images.map((image) => image.reste))).toBeLessThanOrEqual(1);
});

test("remonter dans la réponse : la ligne lue ne bouge plus, même quand la réponse finit", async ({ page }) => {
  await commencer(page, { outils: 4 });
  await ecrire(page, { mots: 300, cadence: 8 });
  await page.waitForTimeout(300);
  await ecrirePendant(page, { mots: 260, cadence: 25 });
  await versLeHaut(page, 180);
  await page.waitForTimeout(250);
  await expect(bouton(page)).toHaveAttribute("data-active", "true");
  await relever(page, "lecture");
  await page.waitForTimeout(2300);
  await page.evaluate(() => window.__essai.finir());
  await page.waitForTimeout(700);
  expect(derive(await arreter(page))).toBeLessThanOrEqual(1);
});

test("une petite remontée suffit, et l'on n'est pas ramené en bas", async ({ page }) => {
  await commencer(page);
  await ecrire(page, { mots: 200, cadence: 8 });
  await page.waitForTimeout(300);
  await ecrirePendant(page, { mots: 200, cadence: 25 });
  await versLeHaut(page, 20);
  await page.waitForTimeout(150);
  await relever(page, "lecture");
  await page.waitForTimeout(1200);
  expect(derive(await arreter(page))).toBeLessThanOrEqual(1);
  await expect(bouton(page)).toHaveAttribute("data-active", "true");
});

test("redescendre à la fin reprend le suivi", async ({ page }) => {
  await commencer(page);
  await ecrire(page, { mots: 200, cadence: 8 });
  await ecrirePendant(page, { mots: 320, cadence: 25 });
  await versLeHaut(page, 300);
  await page.waitForTimeout(300);
  await expect(bouton(page)).toHaveAttribute("data-active", "true");
  await page.mouse.wheel(0, 2000);
  await page.waitForTimeout(400);
  await relever(page);
  await page.waitForTimeout(900);
  const images = await arreter(page);
  expect(images.filter((image) => image.bouton).length).toBe(0);
  expect(images[images.length - 1].haut).toBeGreaterThan(images[0].haut);
  expect(images[images.length - 1].reste).toBeLessThanOrEqual(60);
});

test("lire la sortie d'une commande : ni elle ni le fil ne bougent quand la réponse arrive", async ({ page }) => {
  await commencer(page);
  await page.evaluate(() => { window.__essai.outil("journal"); window.__essai.outil("journal", true, 60); });
  await page.waitForTimeout(300);
  // Une étape d'une seule commande s'ouvre droit sur sa sortie.
  await replies(page).last().click();
  const sortie = page.locator(".tool-output pre").last();
  await expect(sortie).toBeVisible();
  await page.waitForTimeout(700);
  await sortie.hover();
  await page.mouse.wheel(0, 200);
  await page.waitForTimeout(150);
  const place = () => sortie.evaluate((pre) => ({ haut: pre.getBoundingClientRect().top, lu: pre.scrollTop }));
  const avant = await place();
  expect(avant.lu).toBeGreaterThan(100);
  await ecrire(page, { mots: 160, cadence: 12 });
  await page.waitForTimeout(500);
  const pendant = await place();
  expect(Math.abs(pendant.haut - avant.haut)).toBeLessThanOrEqual(1);
  expect(pendant.lu).toBe(avant.lu);
  await page.mouse.wheel(0, -80);
  await page.waitForTimeout(150);
  const apres = await place();
  expect(Math.abs(apres.haut - avant.haut)).toBeLessThanOrEqual(1);
  expect(apres.lu).toBe(avant.lu - 80);
  await expect(bouton(page)).toHaveAttribute("data-active", "true");
});

test("la sortie d'une commande en cours se lit par sa fin, jusqu'à ce qu'on remonte", async ({ page }) => {
  await commencer(page);
  const lignes = (n: number, fin = false) => page.evaluate(([l, f]) => window.__essai.outil("calcul", f as boolean, l as number), [n, fin]);
  await lignes(30);
  await page.waitForTimeout(300);
  await replies(page).last().click();
  const sortie = page.locator(".tool-output pre").last();
  await expect(sortie).toBeVisible();
  const sous = () => sortie.evaluate((pre) => pre.scrollHeight - pre.clientHeight - pre.scrollTop);
  await expect.poll(sous).toBeLessThanOrEqual(1);
  await lignes(60);
  await expect(sortie).toContainText("ligne 60");
  await expect.poll(sous).toBeLessThanOrEqual(1);
  await sortie.hover();
  await page.mouse.wheel(0, -150);
  await page.waitForTimeout(150);
  const lu = await sortie.evaluate((pre) => pre.scrollTop);
  await lignes(90);
  await lignes(120, true);
  await expect(sortie).toContainText("ligne 120");
  expect(await sortie.evaluate((pre) => pre.scrollTop)).toBe(lu);
});

test("la molette dans une conversation courte ne coupe pas le suivi", async ({ page }) => {
  await commencer(page, { tours: 0 });
  await versLeHaut(page, 120);
  await page.waitForTimeout(100);
  await ecrire(page, { mots: 460, cadence: 10 });
  // le texte reçu finit de s'écrire, la vue avec lui
  await expect.poll(() => reste(page)).toBeLessThanOrEqual(1);
  await expect(bouton(page)).toHaveAttribute("data-active", "false");
  expect(await messages(page).evaluate((m) => m.scrollTop)).toBeGreaterThan(200);
});

test("sélectionner du texte arrête la vue sous la souris", async ({ page }) => {
  await commencer(page);
  await ecrire(page, { mots: 200, cadence: 8 });
  // Un paragraphe terminé reste sous la souris pendant la sélection.
  await expect(page.locator("p", { hasText: "Paragraphe-4" }).last()).toBeVisible();
  await ecrirePendant(page, { mots: 300, cadence: 25 });
  const paragraphe = page.locator("p", { hasText: "Paragraphe-3" }).last();
  const boite = (await paragraphe.boundingBox())!;
  await page.mouse.move(boite.x + 10, boite.y + 12);
  await page.mouse.down();
  await relever(page, "Paragraphe-3");
  await page.mouse.move(boite.x + 220, boite.y + 12, { steps: 12 });
  await page.waitForTimeout(500);
  await page.mouse.up();
  await page.waitForTimeout(900);
  expect(derive(await arreter(page))).toBeLessThanOrEqual(1);
  expect(await page.evaluate(() => getSelection()!.toString().length)).toBeGreaterThan(5);
  await expect(bouton(page)).toHaveAttribute("data-active", "true");
});

test("le paragraphe en cours garde la sélection quand les mots perdent leur animation", async ({ page }) => {
  await commencer(page, { tours: 40 });
  await ecrire(page, { mots: 1, prefixe: "La neige tombe. ".repeat(20) });
  const fil = messages(page).locator(".is-streaming");
  const paragraphe = fil.locator("p").first();
  await expect(paragraphe).toContainText("Paragraphe-1");
  const passage = await paragraphe.evaluate(p => {
    const debut = p.firstChild!;
    const fin = p.querySelectorAll(".sw")[3].firstChild!;
    const selection = window.getSelection()!;
    selection.setBaseAndExtent(fin, 2, debut, 3);
    return selection.toString();
  });
  expect(passage).toMatch(/^neige tombe/);
  await ecrire(page, { mots: 1, prefixe: "Le vent souffle. ".repeat(16) + "Au matin. " });
  await expect(paragraphe).toContainText("Au matin.");
  expect(await page.evaluate(() => window.getSelection()!.toString())).toBe(passage);
  await ecrire(page, { mots: 1, prefixe: "\n\nLe soleil revient. " });
  await expect(fil).toContainText("Le soleil revient.");
  expect(await page.evaluate(() => window.getSelection()!.toString())).toBe(passage);
});

test("une liste en cours conserve le passage sélectionné sans accumuler une balise par mot", async ({ page }) => {
  await commencer(page, {tours: 40});
  const lignes = (de: number, taille: number) => Array.from({length: taille}, (_, i) =>
    `- **Nord${de + i}** gel blanc sur le vallon très tôt`).join("\n");
  await ecrire(page, {mots: 1, prefixe: lignes(1, 4) + " "});
  const liste = messages(page).locator(".is-streaming ul");
  await expect(liste).toContainText("Paragraphe-1");
  const avant = await liste.evaluate(ul => {
    const [a, b] = ul.querySelectorAll("li");
    const debut = a.querySelector(".sw")!.firstChild!;
    const fin = b.querySelector(".sw")!.firstChild!;
    const selection = window.getSelection()!;
    selection.setBaseAndExtent(fin, 4, debut, 0);
    return selection.toString();
  });
  expect(avant).toContain("Nord1");
  await ecrire(page, {mots: 1, prefixe: "\n" + lignes(5, 20) + " "});
  await expect(liste).toContainText("Nord24");
  expect(await page.evaluate(() => window.getSelection()!.toString())).toEqual(avant);
  // Deux extrémités protégées et les 40 mots actifs, lignes complètes.
  expect(await liste.locator("li span").count()).toBeLessThanOrEqual(64);
  await page.evaluate(() => window.getSelection()?.removeAllRanges());
  await ecrire(page, {mots: 1, prefixe: "\n" + lignes(25, 2) + " "});
  await expect(liste).toContainText("Nord26");
  expect(await liste.locator("li span").count()).toBeLessThanOrEqual(48);
});

test("Page précédente au clavier quitte la fin, le bouton y ramène", async ({ page }) => {
  await commencer(page);
  await ecrire(page, { mots: 200, cadence: 8 });
  await ecrirePendant(page, { mots: 320, cadence: 25 });
  await messages(page).evaluate((m) => { m.tabIndex = -1; m.focus(); });
  await page.keyboard.press("PageUp");
  await page.waitForTimeout(500);
  await expect(bouton(page)).toHaveAttribute("data-active", "true");
  await relever(page);
  await page.waitForTimeout(400);
  const images = await arreter(page);
  expect(images[images.length - 1].haut).toBe(images[0].haut);
  await bouton(page).click();
  await page.waitForTimeout(700);
  await expect(bouton(page)).toHaveAttribute("data-active", "false");
  expect(await reste(page)).toBeLessThanOrEqual(60);
});

test("ce qu'on ouvre reste sous les yeux pendant la réponse", async ({ page }) => {
  await commencer(page);
  await page.evaluate(() => {
    for (const id of ["a", "b", "c", "d"]) { window.__essai.outil(id); window.__essai.outil(id, true, 40); }
  });
  await ecrire(page, { mots: 90, cadence: 8 });
  await page.waitForTimeout(400);
  await ecrirePendant(page, { mots: 260, cadence: 25 });
  const serie = replies(page).filter({ hasText: /commande/i }).last();
  const place = () => messages(page).evaluate((m) => {
    const ligne = [...m.querySelectorAll<HTMLElement>("[aria-expanded]")].filter((el) => /commande/i.test(el.textContent ?? ""))[0];
    return ligne.getBoundingClientRect().top - m.getBoundingClientRect().top;
  });
  await serie.click();
  await page.waitForTimeout(900);
  // la ligne ouverte est entière dans la vue, et la réponse ne l'emporte plus
  const posee = await place();
  expect(posee).toBeGreaterThanOrEqual(0);
  await page.waitForTimeout(1200);
  await page.evaluate(() => window.__essai.finir());
  await page.waitForTimeout(700);
  await expect(bouton(page)).toHaveAttribute("data-active", "true");
});

test("au repos, ouvrir puis refermer le travail replié ne déplace pas sa ligne", async ({ page }) => {
  await commencer(page);
  await page.evaluate(() => {
    for (const id of ["a", "b", "c", "d"]) { window.__essai.outil(id); window.__essai.outil(id, true, 40); }
  });
  await ecrire(page, { mots: 60, cadence: 8 });
  await page.evaluate(() => window.__essai.finir());
  await page.waitForTimeout(1200);
  const pli = page.locator(".ui-activity.is-summary .ui-activity-trigger").last();
  const place = async () => (await pli.boundingBox())!.y;
  await expect(pli).toHaveAttribute("aria-expanded", "false");
  const repos = await place();
  await pli.click();
  await page.waitForTimeout(700);
  expect(Math.abs(await place() - repos)).toBeLessThanOrEqual(1);
  await pli.click();
  await page.waitForTimeout(700);
  expect(Math.abs(await place() - repos)).toBeLessThanOrEqual(1);
  await expect(bouton(page)).toHaveAttribute("data-active", "false");
});

test("le travail qu'on lit ne se replie pas sous les yeux : il attend le retour à la fin", async ({ page }) => {
  await commencer(page, { tours: 1 });
  await ecrire(page, { mots: 200, cadence: 8 });
  await page.evaluate(() => {
    window.__essai.poser();
    for (const id of ["a", "b", "c", "d"]) { window.__essai.outil(id); window.__essai.outil(id, true); }
  });
  await ecrire(page, { mots: 60, cadence: 8 });
  await page.waitForTimeout(300);
  await ecrirePendant(page, { mots: 120, cadence: 25 });
  await versLeHaut(page, 420);
  await page.waitForTimeout(300);
  await relever(page, "lecture");
  await page.waitForTimeout(1200);
  await page.evaluate(() => window.__essai.finir());
  await page.waitForTimeout(700);
  expect(derive(await arreter(page))).toBeLessThanOrEqual(1);
  // rien n'a bougé, pas même l'en-tête du pli : il vient au retour, fermé
  const pli = page.locator(".ui-activity.is-summary .ui-activity-trigger").last();
  await expect(pli).toHaveCount(0);
  await bouton(page).click();
  await expect(pli).toHaveAttribute("aria-expanded", "false");
  await expect.poll(() => reste(page)).toBeLessThanOrEqual(1);
});

test("sans personne pour le lire, le travail se replie à la fin du tour", async ({ page }) => {
  await commencer(page, { tours: 1 });
  await ecrire(page, { mots: 200, cadence: 8 });
  await page.evaluate(() => {
    window.__essai.poser();
    for (const id of ["a", "b", "c", "d"]) { window.__essai.outil(id); window.__essai.outil(id, true); }
  });
  await ecrire(page, { mots: 60, cadence: 8 });
  await page.evaluate(() => window.__essai.finir());
  const pli = page.locator(".ui-activity.is-summary .ui-activity-trigger").last();
  await expect(pli).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator("p", { hasText: "Paragraphe-2" })).toHaveCount(0);
  await expect.poll(() => reste(page)).toBeLessThanOrEqual(1);
});

test("à la fin du fil, la dernière ligne respire au-dessus de la boîte et n'est jamais estompée", async ({ page }) => {
  // Le voile du bas n'estompe que le texte qui passe sous la boîte d'écriture.
  const air = () => page.evaluate(() => {
    const zone = [...document.querySelectorAll<HTMLElement>(".timeline-scroll-wrap")].at(-1)!;
    const voile = zone.getBoundingClientRect().bottom - Number.parseFloat(getComputedStyle(zone, "::after").height);
    const bas = Math.max(...[...zone.querySelectorAll(".timeline-virtual-row")].map((r) => r.getBoundingClientRect().bottom));
    return voile - bas;
  });
  await commencer(page, { outils: 2 });
  await page.evaluate(() => window.__essai.outil("vivante"));
  await expect.poll(() => reste(page)).toBeLessThanOrEqual(1);
  await expect.poll(air).toBeGreaterThanOrEqual(0);
  await page.evaluate(() => window.__essai.outil("vivante", true));
  await ecrire(page, { mots: 80, cadence: 8 });
  await page.evaluate(() => window.__essai.finir());
  await expect.poll(() => reste(page)).toBeLessThanOrEqual(1);
  await expect.poll(air).toBeGreaterThanOrEqual(0);
});

for (const question of [false, true]) {
  test(`une réponse finie${question ? " par une question" : ""} reste près de la boîte d'écriture`, async ({ page }) => {
    // Du bas de la réponse, ses actions comprises, à la boîte : l'air de la fin
    // du fil, 44 px, et rien d'autre.
    const vide = () => page.evaluate(() => {
      const pied = [...document.querySelectorAll(".assistant-message .msg-actions")].at(-1)!;
      const boite = [...document.querySelectorAll(".composer")].at(-1)!;
      return boite.getBoundingClientRect().top - pied.getBoundingClientRect().bottom;
    });
    await commencer(page, { outils: 2 });
    // Une pensée se replie, et garde sa place pour la suite ; la réponse, trop
    // courte, ne la remplit pas.
    await page.evaluate(async () => {
      const pensee = "Je relis la réponse entière avant de conclure, pour ne rien oublier. ".repeat(6);
      for (let i = 0; i < pensee.length; i += 24) {
        window.__essai.penser(pensee.slice(i, i + 24));
        await new Promise((suite) => setTimeout(suite, 16));
      }
      window.__essai.penser(pensee, true);
    });
    await ecrire(page, { mots: 3 });
    await page.evaluate((q) => window.__essai.finir(q), question);
    await expect(page.locator(".assistant-message .msg-actions").last()).toHaveClass(/is-latest/);
    await expect.poll(vide).toBeLessThanOrEqual(46);
    await expect.poll(() => reste(page)).toBeLessThanOrEqual(1);
    expect(await vide()).toBeGreaterThanOrEqual(40);
  });
}

test("une source tient sur une ligne, même avec un tiret dans son domaine", async ({ page }) => {
  await commencer(page, { tours: 1 });
  await page.evaluate(() => window.__essai.outil("recherche", true, 1, "WebSearch"));
  await ecrire(page, { mots: 3, prefixe: "Voir [prolongé au-delà de sa durée prévue](https://eu-space.europa.eu/x) et [un titre](https://un-domaine-vraiment-tres-long-pour-une-pastille.example.org/y). " });
  await page.evaluate(() => window.__essai.finir());
  const pastilles = page.locator(".source-chip");
  await expect(pastilles).toHaveCount(2);
  for (const pastille of await pastilles.all()) {
    const mesure = await pastille.evaluate((el) => ({
      haut: el.getBoundingClientRect().height,
      deborde: [...el.children].some((enfant) => enfant.getBoundingClientRect().right > el.getBoundingClientRect().right),
    }));
    expect(mesure).toEqual({ haut: 28, deborde: false });
  }
  const domaine = pastilles.first().locator(".source-chip-domain");
  expect(await domaine.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test("relire le début du fil arrête le fondu hors champ et le retour retrouve toute la réponse", async ({ page }) => {
  await commencer(page, { tours: 8 });
  await ecrire(page, { mots: 36, cadence: 12 });
  const live = messages(page).locator(".assistant-message .is-streaming");
  await expect(live).toContainText("Paragraphe-1");
  await versLeHaut(page, 1500);
  await expect(bouton(page)).toHaveAttribute("data-active", "true");
  await expect(messages(page).locator(".no-stream-fade .is-streaming")).toHaveCount(1);
  await ecrire(page, { mots: 165, paquet: 5, cadence: 14 });
  await ecrire(page, { mots: 1, prefixe: "DernierRelevé " });
  await expect(live).toContainText("DernierRelevé");
  const received = await live.textContent();
  expect(await live.evaluate(el => el.getAnimations({ subtree: true })
    .filter(animation => "animationName" in animation && animation.animationName === "word-in").length)).toBe(0);
  expect(await reste(page)).toBeGreaterThan(500);
  await revenirEnBas(page);
  await expect.poll(() => reste(page)).toBeLessThanOrEqual(1);
  await expect(messages(page).locator(".no-stream-fade .is-streaming")).toHaveCount(0);
  expect(await live.textContent()).toBe(received);
  await page.evaluate(() => window.__essai.finir());
  await expect(live).toHaveCount(0);
  await expect(messages(page).locator(".assistant-message .chat-md").last()).toContainText("DernierRelevé");
});

test("la saisie garde une ligne stable, grandit avec la consigne et redescend après effacement", async ({ page }) => {
  await commencer(page);
  const field = page.locator(".composer .ta-wrap textarea").last();
  const height = () => field.evaluate(el => el.clientHeight);
  const initial = await height();
  expect(initial).toBeGreaterThan(0);
  await field.pressSequentially("Glacier");
  expect(await height()).toBe(initial);
  await field.fill("Glacier\nAlbédo");
  expect(await height()).toBeGreaterThan(initial * 1.5);
  await field.fill("Glacier\n".repeat(40));
  await expect(field).toHaveCSS("overflow-y", "auto");
  expect(await height()).toBeLessThanOrEqual(220);
  await field.press("ControlOrMeta+End");
  await field.press("x");
  expect(await field.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(1);
  await field.fill("Glacier");
  expect(await height()).toBe(initial);
  await expect(field).toHaveCSS("overflow-y", "hidden");
  await field.clear();
  expect(await height()).toBe(initial);
});

test("relire le début de la réponse en cours suffit à suspendre le fondu de sa fin", async ({ page }) => {
  await commencer(page);
  await ecrire(page, { mots: 800, paquet: 10, cadence: 16 });
  await ecrire(page, { mots: 1, prefixe: "RepèreNord " });
  const live = messages(page).locator(".is-streaming");
  const tail = messages(page).locator(".assistant-message > .stream-tail");
  await expect(live).toContainText("RepèreNord");
  await expect.poll(() => reste(page)).toBeLessThanOrEqual(1);
  await expect(tail).toBeInViewport();
  await versLeHaut(page, 410);
  await expect(tail).not.toBeInViewport();
  await expect(live).toBeInViewport();
  await expect(messages(page).locator(".no-stream-fade .is-streaming")).toHaveCount(1);
  await ecrire(page, { mots: 100, paquet: 5, cadence: 16, prefixe: "RepèreSud " });
  await expect(live).toContainText("RepèreSud");
  await expect(bouton(page)).toHaveAttribute("data-active", "true");
  await revenirEnBas(page);
  await expect(tail).toBeInViewport();
  await expect(messages(page).locator(".no-stream-fade .is-streaming")).toHaveCount(0);
  await expect(live).toContainText("RepèreNord");
});

test("la réflexion garde son texte en passant de trois lignes au détail", async ({ page }) => {
  await commencer(page);
  const text = "La neige a fondu dans la vallée. ".repeat(140) + "Fin du relevé.";
  await page.evaluate(value => window.__essai.penser(value), text);
  const preview = messages(page).locator(".activity-thought-live").last();
  await expect(preview).toHaveText(text);
  await expect(preview.locator(".sw")).toHaveCount(0);
  await preview.locator("..").locator(".ui-activity-trigger").click();
  const body = messages(page).locator(".activity-thought-body").last();
  await expect(body).toHaveText(text);
  // Le clic garde la ligne ouverte sous les yeux. L'animation ne doit
  // reprendre que lorsqu'on revient effectivement vers les derniers mots.
  const tail = body.locator(".stream-tail");
  await versLeHaut(page, 360);
  await expect(tail).not.toBeInViewport();
  await expect(body.locator(".sw")).toHaveCount(0);
  await expect(bouton(page)).toHaveAttribute("data-active", "true");
  await revenirEnBas(page);
  await expect(tail).toBeInViewport();
  await expect(body).toHaveText(text);
  await expect(body.locator(".sw")).toHaveCount(40);
  await expect.poll(() => body.evaluate(el => el.getAnimations({subtree: true})
    .filter(a => "animationName" in a && a.animationName === "word-in").length)).toBe(0);
});
