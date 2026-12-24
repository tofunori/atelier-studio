// « Une ligne par étape » dans un vrai navigateur : tout ce que l'agent fait
// entre deux phrases tient sur une ligne, et cette ligne reste à sa place, de
// l'attente au compte final. Règles : src/components/chat/ActivityBatch.tsx.
import { expect, test, type Page } from "@playwright/test";
import { installerPiloteur } from "./fil-pilote";

type Place = { dit: string; x: number; y: number };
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
    // la ligne dès qu'elle existe, sinon la phrase d'attente qui la précède
    const mots = document.querySelector<HTMLElement>(".activity-cluster > .ui-activity .ui-activity-label")
      ?? document.querySelector<HTMLElement>(".active-turn-tail [role=status]");
    if (!mots) return;
    const portee = document.createRange();
    portee.selectNodeContents(mots);
    const { left, top, height } = portee.getBoundingClientRect();
    releve.lues.push({ dit: mots.textContent ?? "", x: left, y: top + height / 2 });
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
  // l'attente, au moins une commande en direct, puis le compte
  expect(dits.size).toBeGreaterThanOrEqual(3);
  expect(ecart(lues.map((place) => place.y))).toBeLessThanOrEqual(1);
  expect(ecart(lues.map((place) => place.x))).toBeLessThanOrEqual(1);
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

test("une pensée en direct prend la place de la phrase, sans la déplacer", async ({ page }) => {
  await outil(page, "avant");
  await outil(page, "avant", true);
  await page.waitForTimeout(700);
  await suivre(page);
  for (const morceau of ["Je compare ", "les deux masques ", "avant de choisir ", "le plus récent."]) {
    await page.evaluate((texte) => window.__essai.penser(texte), morceau);
    await page.waitForTimeout(250);
  }
  await outil(page, "apres");
  await page.waitForTimeout(700);
  const lues = await places(page);
  expect(lues.filter((place) => place.dit.includes("masques")).length).toBeGreaterThan(5);
  expect(ecart(lues.map((place) => place.y))).toBeLessThanOrEqual(1);
});
