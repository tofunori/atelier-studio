import { test, expect } from "@playwright/test";

for (const theme of ["dark", "light"]) {
  test(`compact tabs share shape and selection in ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width: 1000, height: 700 });
    await page.goto(`/#wsbench-compact-tabs${theme === "light" ? "-light" : ""}`);
    // Rien d'ouvert : la bibliothèque n'a pas de rangée d'onglets.
    await expect(page.locator('.biblio-list')).toBeVisible();
    await expect(page.locator('#biblio-library-tab')).toHaveCount(0);
    const title = 'Radiative forcing by light-absorbing particles in snow — a very long title';
    await page.evaluate(title => window.dispatchEvent(new CustomEvent('zotero-reply', { detail: {
      type: 'zoteroLibrary', requestId: 0, revision: 'r1', collections: [], libraries: [{ id: 1, kind: 'user', name: 'Ma bibliothèque' }],
      items: [{ id: 1, key: 'ARTICLE1', library: 1, type: 'journalArticle', title, authors: ['Skiles'], year: '2018',
        added: '2026-01-01', modified: '', pdf: { key: 'PDF00001', file: 'paper.pdf' } }],
    } })), title);
    await page.locator('.biblio-row').dblclick();
    const active = page.locator('.document-tab-shell[data-active="true"]');
    await expect(active).toHaveCount(3);
    // L'onglet d'un article est posé sur la barre de sa surface : allumé, il a le
    // fond de tout ce qui y est allumé, et ceux du haut ont le même entre eux.
    const article = page.locator('.surface-tab.document-tab-shell[data-active="true"]');
    const lit = await page.locator('.surface-strip').evaluate(bar => {
      const probe = bar.appendChild(document.createElement('i'));
      probe.style.backgroundColor = 'var(--bg-ctl)';
      const color = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return color;
    });
    await expect(article).toHaveCSS('background-color', lit);
    const top = page.locator('.document-tab-shell[data-active="true"]:not(.surface-tab)');
    await expect(top).toHaveCount(2);
    // Theme transitions can briefly serialize the same border in oklab vs sRGB,
    // and leave one tab's background a unit off until the light theme settles.
    await expect.poll(async () => [
      await active.evaluateAll(tabs => new Set(tabs.map(tab => getComputedStyle(tab).borderColor)).size),
      await top.evaluateAll(tabs => new Set(tabs.map(tab => getComputedStyle(tab).backgroundColor)).size),
    ]).toEqual([1, 1]);
    const styles = await active.evaluateAll(tabs => tabs.map(tab => {
      const s = getComputedStyle(tab);
      return { width: tab.getBoundingClientRect().width, height: s.height,
        radius: s.borderRadius, border: s.borderColor };
    }));
    for (const style of styles) {
      expect(style.width).toBeLessThanOrEqual(168);
      // A5 : hauteur de contrôle m de l'échelle 24/28/32
      expect(style.height).toBe('28px');
      // A13 : rayon de contrôle, actif au fond seul (bordure inchangée)
      expect(style.radius).toBe('6px');
      expect(style.border).toBe(styles[0].border);
    }
    // Short titles hug their content rather than occupying a fixed-width slot.
    const short = page.locator('.project-chat-tab-wrap').filter({ hasText: 'Bref' });
    expect((await short.boundingBox())!.width).toBeLessThan(100);
    await expect(page.locator('#biblio-library-tab')).toHaveCSS('color', await short.evaluate(el => getComputedStyle(el).color));
    const file = page.locator('.topbar-tab').first();
    const width = (await file.boundingBox())!.width;
    await page.locator('.topbar-tab-main[title="a.pdf"]').click();
    expect((await file.boundingBox())!.width).toBeCloseTo(width, 1);
    await expect(page.locator('.topbar-tab-ext').first()).toHaveText('.tex');
    // Actual ellipsis, not only a capped outer box with overflowing contents.
    // Onglet de fichier : le tronc est abrégé au caractère près par
    // TopBarTabs (« methods_en_vers….tex »), sans trou avant l'extension.
    const fileName = page.locator('.topbar-tab-name').first();
    await expect(fileName).toHaveText(/…\.tex$/);
    expect(await fileName.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    for (const selector of ['.project-chat-tab-label', '.surface-tab:not([data-home]) .surface-tab-name']) {
      const label = page.locator(selector).first();
      expect(await label.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
      await expect(label).toHaveCSS('text-overflow', 'ellipsis');
    }
    await page.getByRole('tab', { name: title }).focus();
    await page.keyboard.press('Home');
    await expect(page.locator('#biblio-library-tab')).toBeFocused();
    await expect(page.locator('#biblio-library-tab')).toHaveAttribute('aria-selected', 'false');
    await expect(page.locator('#biblio-library-tab')).toHaveAttribute('tabindex', '0');
    await page.keyboard.press('Enter');
    await expect(page.locator('#biblio-library-tab')).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('End');
    await expect(page.getByRole('tab', { name: title })).toBeFocused();
    await expect(page.getByRole('tab', { name: title })).toHaveAttribute('aria-selected', 'false');
    await page.keyboard.press('Space');
    await expect(page.getByRole('tab', { name: title })).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('.surface-tab:not([data-home]) .document-tab-close')).toHaveCSS('opacity', '1');
    await page.setViewportSize({ width: 400, height: 700 });
    // Sur sa propre rangée, l'onglet garde sa largeur : il ne cède que si la rangée déborde.
    expect((await page.locator('.surface-tab:not([data-home])').boundingBox())!.width).toBeLessThanOrEqual(168);
    expect(await page.locator('.surface-strip').evaluate(bar => bar.scrollWidth <= bar.clientWidth)).toBe(true);
    await page.locator('.surface-tab:not([data-home]) .document-tab-close').click();
    // Le dernier article fermé rend la liste, sa rangée d'onglets s'en va.
    await expect(page.locator('.biblio-list')).toBeVisible();
    await expect(page.locator('#biblio-library-tab')).toHaveCount(0);
  });
}
