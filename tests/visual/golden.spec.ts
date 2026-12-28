// Golden states (plan 021, partie E). Fixtures des bancs + horloge figée
// (page.clock) : les heures relatives (« 1h », « 2j ») sont constantes.
// Mise à jour des baselines : npm run test:visual -- --update-snapshots
// (revue explicite exigée — jamais en CI).
import { test, expect, type Page } from "@playwright/test";

const FIXED_TIME = new Date("2026-07-09T18:00:00Z");

async function shoot(page: Page, opts: {
  name: string; hash: string; width: number; height: number;
  theme?: "dark" | "light"; settle?: number; freshStorage?: boolean;
}) {
  await page.clock.install({ time: FIXED_TIME });
  await page.setViewportSize({ width: opts.width, height: opts.height });
  await page.goto(`/${opts.hash}`, { waitUntil: "networkidle" });
  await page.waitForTimeout(opts.settle ?? 500);
  // Le réseau peut être au repos avant la première mesure de la liste.
  // La rangée existe alors, mais un de ses parents est encore à opacité 0.
  if (opts.hash.startsWith("#chatbench") || opts.hash === "") {
    const row = page.locator(".messages .timeline-virtual-row").last();
    await expect(row).toBeVisible();
    await expect.poll(() => row.evaluate(el => el.checkVisibility({ checkOpacity: true }))).toBe(true);
  }
  // La carte de figure et les sections des réglages sont chargées à la
  // demande. Le squelette ne doit jamais tenir lieu de capture de référence.
  if (["#chatbench", "#chatbench-light", "#chatbench-goal"].includes(opts.hash)) {
    await expect(page.locator(".user-annot-title")).toHaveText("fig3_regional_years.png");
  }
  if (opts.hash.startsWith("#setbench")) await expect(page.locator(".set-sub").first()).toBeVisible();
  await page.evaluate(async () => { await document.fonts.ready; });
  await expect(page).toHaveScreenshot(`${opts.name}.png`);
}

test.describe("golden — Research Home (#homebench)", () => {
  test("home rich 1512 dark", async ({ page }) =>
    shoot(page, { name: "home-rich-1512-dark", hash: "#homebench-rich", width: 1512, height: 883 }));
  test("home projet vide 800", async ({ page }) =>
    shoot(page, { name: "home-empty-800-dark", hash: "#homebench-empty-project", width: 800, height: 600 }));
});

test.describe("golden — colonne de gauche (#navbench)", () => {
  test("navigator rich 1512 dark", async ({ page }) =>
    shoot(page, { name: "nav-rich-1512-dark", hash: "#navbench", width: 1512, height: 883 }));
  test("navigator sans projet 800", async ({ page }) =>
    shoot(page, { name: "nav-unscoped-800-dark", hash: "#navbench-unscoped", width: 800, height: 600 }));
  test("colonne repliée 800 light", async ({ page }) =>
    shoot(page, { name: "nav-rail-800-light", hash: "#navbench-rich-rail-light", width: 800, height: 600, theme: "light" }));
});

test.describe("golden — chat et composer (#chatbench)", () => {
  test("tour riche 1512 dark", async ({ page }) =>
    shoot(page, { name: "chat-rich-1512-dark", hash: "#chatbench", width: 1512, height: 883 }));
  test("tour riche 1512 light", async ({ page }) =>
    shoot(page, { name: "chat-rich-1512-light", hash: "#chatbench-light", width: 1512, height: 883 }));
  test("running 1280 dark", async ({ page }) =>
    shoot(page, { name: "chat-running-1280-dark", hash: "#chatbench-running", width: 1280, height: 800 }));
  test("goal en attente 1280 dark", async ({ page }) =>
    shoot(page, { name: "chat-goal-1280-dark", hash: "#chatbench-goal", width: 1280, height: 800 }));
  test("erreur 800 dark", async ({ page }) =>
    shoot(page, { name: "chat-error-800-dark", hash: "#chatbench-error", width: 800, height: 600 }));
  test("composer 6 contextes 1512", async ({ page }) =>
    shoot(page, { name: "chat-contexts-1512-dark", hash: "#chatbench-contexts", width: 1512, height: 883 }));
  test("markdown mermaid+code 1512", async ({ page }) =>
    shoot(page, { name: "chat-markdown-1512-dark", hash: "#chatbench-markdown", width: 1512, height: 883, settle: 1800 }));
  test("réponse Grok-style sans scroll horizontal", async ({ page }) => {
    await page.setViewportSize({ width: 800, height: 700 });
    await page.goto("/#chatbench-overflow", { waitUntil: "networkidle" });
    await page.locator(".katex-display").first().waitFor();
    const result = await page.locator(".msg").evaluate((message) => ({
      pageOverflows: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
      scrollContainers: [message, ...message.querySelectorAll("*")]
        .filter((node) => {
          const element = node as HTMLElement;
          const overflowX = getComputedStyle(element).overflowX;
          return (overflowX === "auto" || overflowX === "scroll")
            && element.scrollWidth > element.clientWidth + 1;
        })
        .map((node) => (node as HTMLElement).className || node.nodeName),
    }));
    expect(result.pageOverflows).toBe(false);
    // Depuis le 2026-10-31, `.md-table` n'est plus exempté : un tableau de
    // prose se replie dans la largeur du panneau (puis s'empile en fiches
    // quand le panneau est trop étroit) au lieu de défiler horizontalement.
    expect(result.scrollContainers).toEqual([]);
  });
  for (const width of [820, 540]) {
    test(`tableaux de prose sans défilement horizontal ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 1600 });
      await page.goto("/#chatbench-tables", { waitUntil: "networkidle" });
      await page.locator(".int-plan .md-table").waitFor();
      const tables = await page.locator(".md-table").evaluateAll((nodes) => nodes.map((node) => {
        // Mots ordinaires repris à la ligne au milieu (« Méth-ode »).
        const cut: string[] = [];
        const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          const text = walker.currentNode as Text;
          if (text.parentElement!.closest(".long-word")) continue;
          for (const word of text.data.matchAll(/[\p{L}\p{N}]{2,}/gu)) {
            const range = document.createRange();
            range.setStart(text, word.index);
            range.setEnd(text, word.index + word[0].length);
            if (new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size > 1) cut.push(word[0]);
          }
        }
        return {
          overflows: node.scrollWidth > node.clientWidth + 1,
          cut,
          display: getComputedStyle(node.querySelector("table")!).display,
        };
      }));
      expect(tables.filter((t) => t.overflows || t.cut.length)).toEqual([]);
      // Panneau étroit : 3 colonnes et plus passent en fiches, 2 colonnes restent
      // un tableau ; le plan proposé et le plan à valider, écrits plus petit, aussi.
      expect(tables.map((t) => t.display)).toEqual(width < 600
        ? ["block", "block", "table", "table", "block", "table", "table"]
        : ["table", "table", "table", "table", "table", "table", "table"]);
    });
  }
});

test.describe("golden — Settings (#setbench)", () => {
  test("général 1280 dark", async ({ page }) =>
    shoot(page, { name: "settings-general-1280-dark", hash: "#setbench", width: 1280, height: 800 }));
  test("setup déconnecté 1280 dark", async ({ page }) =>
    shoot(page, { name: "settings-setup-1280-dark", hash: "#setbench-setup", width: 1280, height: 800 }));
});

test.describe("golden — app déconnectée", () => {
  test("boot sans sidecar 1512 dark", async ({ page }) => {
    // stockage vierge (contexte Playwright neuf) : zéro donnée personnelle
    await shoot(page, { name: "app-disconnected-1512-dark", hash: "", width: 1512, height: 883, settle: 1200 });
  });
});
