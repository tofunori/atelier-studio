// « Un clic par chat » dans un vrai navigateur. Sous les modes du cadenas, ce
// que le chat permet se lit d'emblée et se retire sans fermer le menu ni changer
// de mode (src/components/chat/ChatGrants.tsx) ; la carte qui le propose tient
// dans un chat étroit (src/components/chat/ApprovalCard.tsx).
import { expect, test, type Page } from "@playwright/test";

declare global { interface Window { __hauteurs?: { lues: number[]; suite: number } } }

const LIRE = {
  optionId: "atelier_always", label: "Oui, et laisser les outils d'Atelier lire et afficher", kind: "allow_always",
  description: "Dans ce chat : lire, afficher, te proposer, rendre compte au chat qui l'a lancé. Rien ne change dans tes fichiers",
};
const DEMANDE = {
  requestId: "r-1", interactionType: "approval", state: "pending", feedback: true,
  title: "Outil d'Atelier", detail: "Documents Word · chapitre1/revision.docx", reason: "Lit ou affiche, sans rien changer",
  choices: [
    LIRE,
    { optionId: "allow_once", label: "Autoriser", description: "Cette fois seulement", kind: "allow_once" },
    { optionId: "deny", label: "Refuser", description: "", kind: "reject_once" },
    { optionId: "deny_stop", label: "Refuser et arrêter", description: "", kind: "reject_always", cancelTurn: true },
  ],
};
const ACCORDS = {
  atelier: { rules: ["Atelier(lire)"] },
  claude: { rules: ["Read(//Users/moi/Donnees/MODIS/**)", "Bash(git commit *)"], directories: ["/Users/moi/Documents/Figures"] },
};

const ouvrir = async (page: Page, { demande, accords }: { demande?: object; accords?: object }) => {
  await page.goto("/#chatlive");
  await page.waitForFunction(() => !!window.__fil);
  await page.evaluate(({ carte, permis }) => {
    const ts = Date.now();
    const meta = (n: number) => ({
      schemaVersion: 1, eventId: `ev-${n}`, provider: "claude", threadId: "fil-essai",
      turnId: "tour-1", sequence: n, ts, durable: true, origin: "provider",
    });
    const recit: unknown[] = [{ kind: "user", text: "Relis la section 3.2.", ts, meta: { ...meta(1), messageId: "m-1" } }];
    if (carte) recit.push({ kind: "interaction", ts, meta: meta(2), ...carte });
    window.__fil!.ouvrir("fil-essai", recit as never, ts);
    if (permis) window.__fil!.accorder(permis as never);
  }, { carte: demande, permis: accords });
  // La liste des accords est chargée à part : une machine lente la reçoit plus tard.
  if (accords) await page.waitForFunction(() => performance.getEntriesByType("resource").some((lu) => lu.name.includes("ChatGrants")));
  await page.waitForTimeout(600);
};

test.use({ reducedMotion: "no-preference", viewport: { width: 700, height: 820 } });

const cadenas = (page: Page) => page.locator(".permission-select button").first();
const menu = (page: Page) => page.locator(".composer-permission-menu");
const rangees = (page: Page) => menu(page).locator(".chat-grant");
const mode = (page: Page) => menu(page).locator("[role=option][aria-selected=true]").evaluate((el) => el.textContent);

test("le menu du cadenas s'ouvre d'emblée à sa taille, accords compris", async ({ page }) => {
  await ouvrir(page, { accords: ACCORDS });
  await page.evaluate(() => {
    const releve = window.__hauteurs = { lues: [] as number[], suite: 0 };
    const canal = new MessageChannel();
    // après la peinture : ce que l'œil a vu
    canal.port1.onmessage = () => {
      const ouvert = document.querySelector<HTMLElement>(".composer-permission-menu");
      if (ouvert) releve.lues.push(ouvert.offsetHeight);
    };
    const image = () => { canal.port2.postMessage(0); releve.suite = requestAnimationFrame(image); };
    image();
  });
  await cadenas(page).click();
  await expect(rangees(page)).toHaveCount(4);
  await page.waitForTimeout(400);
  const lues = await page.evaluate(() => { cancelAnimationFrame(window.__hauteurs!.suite); return window.__hauteurs!.lues; });
  expect(lues.length).toBeGreaterThan(1);
  expect([...new Set(lues)].join(" puis ")).toBe(`${lues[lues.length - 1]}`);
  const boite = (await menu(page).boundingBox())!;
  expect(boite.y).toBeGreaterThanOrEqual(0);
  expect(boite.y + boite.height).toBeLessThanOrEqual(820);
});

test("à la souris, retirer tous les accords laisse le menu ouvert et le mode en place", async ({ page }) => {
  await ouvrir(page, { accords: ACCORDS });
  await cadenas(page).click();
  await expect(rangees(page)).toHaveCount(4);
  const avant = await mode(page);
  for (const reste of [3, 2, 1, 0]) {
    await rangees(page).first().locator("button").click();
    await expect(rangees(page)).toHaveCount(reste);
    await expect(menu(page)).toBeVisible();
  }
  await expect(menu(page).locator(".chat-grants")).toHaveCount(0);
  expect(await mode(page)).toBe(avant);
});

test("au clavier, l'accord se retire et la main passe au suivant, puis revient au cadenas", async ({ page }) => {
  await ouvrir(page, { accords: ACCORDS });
  await cadenas(page).click();
  await expect(rangees(page)).toHaveCount(4);
  const avant = await mode(page);
  await page.keyboard.press("Tab");
  await expect(rangees(page).first().locator("button")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(rangees(page)).toHaveCount(3);
  await expect(rangees(page).first()).toContainText("~/Donnees/MODIS");
  await expect(rangees(page).first().locator("button")).toBeFocused();
  expect(await mode(page)).toBe(avant);
  await page.keyboard.press("Escape");
  await expect(menu(page)).toBeHidden();
  await expect(cadenas(page)).toBeFocused();
});

for (const largeur of [700, 460, 360]) {
  test(`la carte et ses choix tiennent dans un chat de ${largeur} px`, async ({ page }) => {
    await page.setViewportSize({ width: largeur, height: 820 });
    await ouvrir(page, { demande: DEMANDE });
    const carte = page.locator(".int-card.appr");
    // la raison en entier, et les deux réponses côte à côte, dans la carte
    expect(await carte.locator(".appr-reason > span").evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    const bord = (await carte.boundingBox())!;
    const refuser = (await carte.locator(".appr-deny").boundingBox())!;
    const autres = (await carte.locator(".appr-allow-more").boundingBox())!;
    expect(refuser.x).toBeGreaterThanOrEqual(bord.x);
    expect(autres.x + autres.width).toBeLessThanOrEqual(bord.x + bord.width);
    expect(Math.abs(refuser.y - autres.y)).toBeLessThanOrEqual(1);
    await carte.locator(".appr-allow-more").click();
    const choix = page.locator("[data-slot=dropdown-menu-content]");
    await expect(choix.locator("[role=menuitem]")).toHaveCount(2);
    await page.waitForTimeout(300);
    const menuDesChoix = (await choix.boundingBox())!;
    expect(menuDesChoix.x).toBeGreaterThanOrEqual(0);
    expect(menuDesChoix.x + menuDesChoix.width).toBeLessThanOrEqual(await page.evaluate(() => window.innerWidth));
    // jusqu'où va chaque accord se lit en entier
    for (const mots of await choix.locator(".appr-choice, .appr-scope").evaluateAll((els) => els.map((el) => el.scrollWidth - el.clientWidth))) {
      expect(mots).toBeLessThanOrEqual(0);
    }
  });
}
