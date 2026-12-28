import { expect, test, type Locator } from '@playwright/test';

for (const theme of ['dark', 'light']) {
  test(`navigation menus share the composer contract — ${theme}`, async ({ page }, info) => {
    await page.setViewportSize({ width: 900, height: 800 });
    await page.goto(`/#navbench-rich${theme === 'light' ? '-light' : ''}`);
    const font = await page.locator('.side-col').evaluate(el => getComputedStyle(el).fontFamily);
    const row = async (el: Locator) => {
      await expect(el).toBeVisible();
      await expect(el).toHaveCSS('font-size', '12px');
      await expect(el).toHaveCSS('font-family', font);
      await expect(el).toHaveCSS('padding-top', '6px');
      expect((await el.boundingBox())!.height).toBeCloseTo(32, 2);
    };
    const thread = page.getByText('Rewrap figure 3 — albédo saisonnier', { exact: true });
    await thread.click({ button: 'right' });
    await row(page.getByRole('menuitem', { name: 'Renommer', exact: true }));
    await page.locator('[data-slot="dropdown-menu-content"]').screenshot({ path: info.outputPath('chat.png') });
    const sub = page.getByRole('menuitem', { name: 'Continuer avec…', exact: true });
    await row(sub);
    await sub.focus();
    await page.keyboard.press('ArrowRight');
    await row(page.getByRole('menuitem', { name: 'Codex', exact: true }));
    await page.locator('[data-slot="dropdown-menu-sub-content"]').screenshot({ path: info.outputPath('continue.png') });
    await page.keyboard.press('Escape');
    await expect(sub).toBeFocused();
    await page.getByRole('menuitem', { name: 'Déplacer vers…', exact: true }).click();
    await row(page.getByRole('menuitem', { name: 'manuscrit-ch1', exact: true }));
    await page.keyboard.press('Escape');

    const project = page.locator('.side-project .side-row', { hasText: 'these-albedo' });
    await project.click({ button: 'right' });
    await row(page.getByRole('menuitem', { name: 'Réglages du projet…', exact: true }));
    await page.getByRole('menu', { name: 'Actions du projet', exact: true }).screenshot({ path: info.outputPath('project.png') });
    // le menu se ferme, le panneau que son action ouvre reste
    await page.getByRole('menuitem', { name: 'Couleur et icône…', exact: true }).click();
    const panel = page.locator('.project-context-panel');
    await expect(panel).toBeVisible();
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expect(panel.locator('#project-icon-letters')).toBeVisible();
    await panel.screenshot({ path: info.outputPath('appearance.png') });
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
  });
}

// La colonne repliée se déploie par-dessus le travail : ni lui ni la rangée
// visée ne bougent, et tout revient en place quand on s'en va.
test('collapsed column opens under the pointer without moving anything', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 560 });
  await page.goto('/#navbench-rich-rail');
  const slot = page.locator('.side-slot');
  const other = page.getByRole('button', { name: 'manuscrit-ch1', exact: true });
  const work = page.locator('.main-card');
  await expect(slot).toHaveAttribute('data-side', 'rail');
  const before = [await other.locator('.side-ico').boundingBox(), await work.boundingBox()];
  expect(before[1]!.x).toBe(56);
  await other.locator('.side-ico').hover();
  await expect(slot).toHaveAttribute('data-side', 'peek');
  await expect(page.getByText('Relecture chapitre 3', { exact: true })).toBeVisible();
  expect([await other.locator('.side-ico').boundingBox(), await work.boundingBox()]).toEqual(before);
  await page.mouse.move(700, 300);
  await expect(slot).toHaveAttribute('data-side', 'rail');
  expect([await other.locator('.side-ico').boundingBox(), await work.boundingBox()]).toEqual(before);
});
