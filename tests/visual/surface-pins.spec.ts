// Surfaces épinglées en icônes à côté de la Galerie (2026-12-25), dans la
// vraie barre : poser, ouvrir, retirer, et la place laissée aux documents.
import { test, expect, type Page } from "@playwright/test";

const icons = (page: Page) => page.locator(".topbar-pinned-tab button");
const row = (page: Page, name: string) => page.getByRole("menuitemcheckbox", { name, exact: true });

/** Rien de la rangée d'onglets ne passe sous les contrôles du bord. */
async function expectNoOverlap(page: Page) {
  await expect.poll(() => page.evaluate(() => {
    const edge = document.querySelector(".topbar-surfaces-menu")!.getBoundingClientRect().left;
    const ends = [...document.querySelectorAll(".topbar-atelier-tabs .document-tab-shell, .topbar-tab-more")]
      .map((node) => node.getBoundingClientRect()).filter((box) => box.width > 0).map((box) => box.right);
    return Math.max(...ends) - edge;
  })).toBeLessThanOrEqual(0);
}

test("une surface s'épingle depuis le menu et se retire au clic droit", async ({ page }) => {
  await page.setViewportSize({ width: 1300, height: 760 });
  await page.goto("/#wsbench-topbar");
  await page.locator(".topbar-surfaces-menu").click();
  for (const name of ["Terminal", "Bibliothèque", "Explorateur de fichiers"]) {
    await row(page, name).hover();
    await row(page, name).locator(".topbar-menu-pin").click();
  }
  // le menu reste ouvert et rien ne s'est ouvert derrière
  await expect(page.getByRole("menu")).toBeVisible();
  await expect(row(page, "Terminal")).toHaveAttribute("aria-checked", "false");
  await expect(icons(page)).toHaveCount(3);
  await page.keyboard.press("Escape");
  await expectNoOverlap(page);

  // même pas entre la Galerie et chaque épingle
  const steps = await page.evaluate(() => {
    const centers = [...document.querySelectorAll(".topbar-gallery-tab svg, .topbar-pinned-tab svg")]
      .map((icon) => { const box = icon.getBoundingClientRect(); return box.left + box.width / 2; });
    return centers.slice(1).map((x, index) => Math.round(x - centers[index]));
  });
  expect(new Set(steps).size).toBe(1);

  const documents = () => page.locator(".topbar-tab").evaluateAll((tabs) => tabs.map((tab) => tab.getBoundingClientRect().left));
  const before = await documents();
  await page.getByRole("button", { name: "Bibliothèque", exact: true }).click();
  await expect(page.locator('.topbar-right .document-tab-shell[data-active="true"]')).toHaveCount(1);
  await expect(page.locator(".topbar-surface-tab")).toHaveCount(0);
  // ouvrir une surface épinglée ne déplace aucun document
  expect(await documents()).toEqual(before);

  await page.getByRole("button", { name: "Terminal", exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Retirer de la barre", exact: true }).click();
  await expect(icons(page)).toHaveCount(2);
  await page.reload();
  await expect(icons(page)).toHaveCount(2);
});

test("panneau resserré : les épingles se rendent une à une avant de couper un document", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("atelier-studio.surface-pins:v1",
    JSON.stringify(["terminal", "historique", "biblio", "git", "resultats"])));
  const shown: number[] = [];
  for (const width of [1440, 1220, 1100, 960]) {
    await page.setViewportSize({ width, height: 760 });
    await page.goto("/#wsbench-topbar-many");
    await expect(page.locator(".topbar-gallery-tab")).toBeVisible();
    await expectNoOverlap(page);
    await expect(page.locator('.topbar-tab[data-active="true"]')).toBeVisible();
    shown.push(await icons(page).count());
  }
  expect(shown[0]).toBe(5);
  expect(shown).toEqual([...shown].sort((a, b) => b - a));
  expect(shown.at(-1)).toBeLessThan(3);
  // la surface ouverte garde son icône, même épinglée la dernière
  await page.locator(".topbar-surfaces-menu").click();
  await row(page, "Résultats").click();
  await expect(page.locator('.topbar-pinned-tab[data-active="true"]')).toBeVisible();
  await expect(page.locator(".topbar-surface-tab")).toHaveCount(0);
});
