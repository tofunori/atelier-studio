// « Une ligne par étape » dans un vrai navigateur : tout ce que l'agent fait
// entre deux phrases tient sur une ligne, et cette ligne reste à sa place, de
// l'attente au compte final. Règles : src/components/chat/ActivityBatch.tsx.
import { expect, test, type Page } from "@playwright/test";
import { installerPiloteur } from "./fil-pilote";

/** Le milieu de son icône, et le début de ses mots s'il y en a. */
type Place = { dit: string; x: number; y: number; mots: number | null };
declare global { interface Window { __places?: { lues: Place[]; suite: number } } }

test.use({ reducedMotion: "no-preference", viewport: { width: 700, height: 900 } });
test.beforeEach(async ({ page }) => {
  await page.addInitScript(installerPiloteur);
  await page.goto("/#chatlive");
  await page.waitForFunction(() => !!window.__fil);
  // une question seule : le fil ne défile pas, une place est une place à l'écran
  await page.evaluate(() => window.__essai.commencer({ tours: 0 }));
  await page.waitForTimeout(700);
});

/** Relève, image peinte par image peinte, la place de la ligne de l'étape : son
 * icône et ses mots, tant qu'elle attend, qu'elle agit, puis qu'elle compte. */
const suivre = (page: Page) => page.evaluate(() => {
  const releve = window.__places = { lues: [] as Place[], suite: 0 };
  const canal = new MessageChannel();
  canal.port1.onmessage = () => {
    // la ligne dès qu'elle existe, sinon les grains qui l'annoncent, seuls
    const lignes = document.querySelectorAll<HTMLElement>(".activity-cluster > .ui-activity");
    const ligne = lignes[lignes.length - 1] ?? document.querySelector<HTMLElement>(".active-turn-tail .turn-tail-row");
    const icone = ligne?.querySelector(".ui-activity-icon, .turn-activity-glyph")?.getBoundingClientRect();
    if (!ligne || !icone) return;
    // ce qui se voit : pas la phrase réservée aux lecteurs d'écran
    const vus = [...ligne.querySelectorAll(".ui-activity-label")].flatMap((mots) => {
      const textes = document.createTreeWalker(mots, NodeFilter.SHOW_TEXT, (texte) =>
        (texte.parentElement?.closest(".sr-only") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT));
      const suite: Node[] = [];
      while (textes.nextNode()) suite.push(textes.currentNode);
      return suite;
    });
    const portee = document.createRange();
    if (vus[0]) portee.selectNode(vus[0]);
    releve.lues.push({
      dit: vus.map((texte) => texte.textContent).join(""), mots: vus[0] ? portee.getBoundingClientRect().left : null,
      x: icone.left + icone.width / 2, y: icone.top + icone.height / 2,
    });
  };
  const image = () => { canal.port2.postMessage(0); releve.suite = requestAnimationFrame(image); };
  releve.suite = requestAnimationFrame(image);
});
const places = (page: Page) => page.evaluate(() => {
  cancelAnimationFrame(window.__places!.suite);
  return window.__places!.lues;
});
const outil = (page: Page, id: string, fin = false) => page.evaluate(([i, f]) => window.__essai.outil(i as string, f as boolean), [id, fin] as const);
const ecart = (valeurs: number[]) => Math.max(...valeurs) - Math.min(...valeurs);
const lignes = (page: Page) => page.locator(".messages .activity-cluster > .ui-activity");

test("la ligne ne bouge pas, de l'attente du modèle au compte de l'étape", async ({ page }) => {
  await suivre(page);
  await page.waitForTimeout(300);
  for (const id of ["un", "deux", "trois"]) {
    await outil(page, id);
    await page.waitForTimeout(500);
    await outil(page, id, true);
    await page.waitForTimeout(500);
  }
  await page.evaluate(() => window.__essai.ecrire({ mots: 30, prefixe: "Voilà. " }));
  await page.waitForTimeout(600);
  const lues = await places(page);
  const dits = new Set(lues.map((place) => place.dit));
  // les grains seuls, au moins une commande en direct, puis le compte
  expect([...dits][0]).toBe("");
  expect(dits.size).toBeGreaterThanOrEqual(3);
  expect(ecart(lues.map((place) => place.y))).toBeLessThanOrEqual(1);
  expect(ecart(lues.map((place) => place.x))).toBeLessThanOrEqual(1);
  expect(ecart(lues.flatMap((place) => place.mots ?? []))).toBeLessThanOrEqual(1);
});

test("huit outils et deux pensées tiennent sur une ligne, qui s'ouvre à sa place", async ({ page }) => {
  for (let i = 0; i < 8; i += 1) {
    if (i === 2 || i === 5) await page.evaluate((n) => window.__essai.penser(`Je vérifie le point ${n} avant de continuer.`, true), i);
    await outil(page, `n${i}`);
    await outil(page, `n${i}`, true);
  }
  await page.waitForTimeout(900);
  await expect(lignes(page)).toHaveCount(1);
  expect((await lignes(page).boundingBox())!.height).toBeLessThanOrEqual(32);
  const avant = (await lignes(page).boundingBox())!.y;
  await lignes(page).locator(".ui-activity-trigger").click();
  await expect(lignes(page).locator(".activity-action-list > *")).toHaveCount(10);
  await page.waitForTimeout(400);
  expect(Math.abs((await lignes(page).boundingBox())!.y - avant)).toBeLessThanOrEqual(1);
});

test("une pensée en direct a sa ligne, défile sur trois lignes sans rien pousser, puis rejoint les outils", async ({ page }) => {
  await outil(page, "avant");
  await outil(page, "avant", true);
  await page.waitForTimeout(700);
  const premiere = (await lignes(page).first().boundingBox())!.y;
  const fenetre = page.locator(".messages .activity-thought-live");
  const hauteurs: number[] = [];
  for (let i = 0; i < 12; i += 1) {
    await page.evaluate((n) => window.__essai.penser(`Je compare le masque ${n} au relevé de la même date avant de choisir le plus récent. `), i);
    await page.waitForTimeout(150);
    hauteurs.push((await fenetre.boundingBox())?.height ?? 0);
  }
  await page.waitForTimeout(600);
  await expect(lignes(page)).toHaveCount(2);
  // Trois lignes de 12 px, pas une de plus, et la fin se lit.
  expect(Math.max(...hauteurs)).toBeLessThanOrEqual(61);
  const fin = await fenetre.evaluate((boite) => {
    const portee = document.createRange();
    portee.selectNodeContents(boite);
    const texte = [...portee.getClientRects()].pop()!;
    const vue = boite.getBoundingClientRect();
    return { dedans: texte.bottom <= vue.bottom + 1 && texte.top >= vue.top - 1, coupe: portee.getBoundingClientRect().height > vue.height };
  });
  expect(fin).toEqual({ dedans: true, coupe: true });
  await outil(page, "apres");
  await outil(page, "apres", true);
  await page.waitForTimeout(700);
  await expect(lignes(page)).toHaveCount(1);
  expect(Math.abs((await lignes(page).first().boundingBox())!.y - premiere)).toBeLessThanOrEqual(1);
});
