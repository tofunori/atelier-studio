import { expect, test } from '@playwright/test';

// Chat v2 : la ligne d'activité vivante vit dans le fil (grappe active,
// `.active-turn-tail`), plus dans un dock séparé au-dessus du composer
// (turnAnatomy.test.tsx). Tant qu'on est à la fin du fil, il suit la réponse
// (lib/chat/readerScroll.ts) : la ligne reste au-dessus du composer.
test('live activity stays in the transcript tail and shows above the composer at the end', async ({ page }) => {
  test.setTimeout(45000);
  await page.setViewportSize({ width: 700, height: 560 });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  // Le banc attend : la première phrase ne dure que 260 ms une fois lancé.
  await page.goto('/#chatbench-livestream-attente');
  const status = page.locator('.messages .active-turn-tail [role=status]');
  await expect(status).toBeVisible();
  await expect(page.locator('.chat-activity-dock')).toHaveCount(0);
  await expect(page.locator('.active-turn-tail .stop-hint')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Interrompre', exact: true })).toHaveCount(1);
  // Rien de précis à dire : les grains seuls, la phrase aux lecteurs d'écran.
  await expect(page.locator('.active-turn-tail .turn-activity-glyph')).toBeVisible();
  await expect(page.locator('.active-turn-tail .sr-only[role=status]')).toHaveText('En attente du modèle…');
  // Le temps du TOUR vit à côté du bouton Arrêter (refonte 2026-10-18) ; les
  // rangées du fil ne portent que la durée de leur propre action.
  await expect(page.locator('.active-turn-tail .turn-activity-elapsed')).toHaveCount(0);
  const elapsed = page.locator('.composer .composer-turn-clock');
  await expect(elapsed).toBeVisible();
  const initialTime = await elapsed.innerText();
  // Trois grains en enchaînement (2026-11-16) : le signe bat au rythme du
  // reflet du libellé (recette unique label-sweep, 1,6 s), chaque geste tient
  // deux battements, cinq gestes = 16 s.
  const glyph = page.locator('.active-turn-tail .turn-activity-glyph');
  await expect(glyph).toHaveCSS('animation-name', 'none');
  await expect(glyph.locator('.tg-layer').first()).toHaveCSS('animation-name', 'tg-turn');
  await expect(glyph.locator('.tg-layer').first()).toHaveCSS('animation-duration', '16s');
  await expect(glyph.locator('.tg-wave .tg-dot').first()).toHaveCSS('animation-duration', '1.6s');
  await expect(glyph.locator('.tg-still')).toBeHidden();
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('chatbench-play')));

  const messages = page.locator('.messages');
  const distanceToEnd = () => messages.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop);
  const checkAboveComposer = async () => {
    // La ligne elle-même : sa phrase peut n'être que pour les lecteurs d'écran.
    const line = page.locator('.messages .active-turn-tail .turn-tail-row, .activity-cluster.is-active .ui-activity-trigger').last();
    await expect(line).toBeAttached();
    const box = (await line.boundingBox())!;
    const composer = (await page.locator('.composer').boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(composer.y);
    expect(box.y).toBeGreaterThan(0);
  };
  await expect(status).toContainText('Exécute', { timeout: 10000 });
  await checkAboveComposer();
  // Une commande en cours (variante B, 2026-11-01) : la phrase vivante tient
  // seule le libellé de la grappe et c'est ce libellé qui balaie ; pas
  // d'anneau dans la colonne d'état, une seule boucle par rangée.
  const sweep = page.locator('.activity-cluster.is-active .ui-activity-label.is-shimmering');
  await expect(sweep).toBeVisible();
  // Une phrase chasse l'autre en fondu, à côté du reflet (2026-12-23).
  await expect(sweep).toHaveCSS('animation-name', /^label-sweep, phrase-in-[ab]$/);
  await expect(sweep).toHaveCSS('animation-duration', /^1\.6s, /);
  await expect(page.locator('.activity-cluster.is-active .ui-activity-state .tool-run-ring')).toHaveCount(0);
  await expect(status).toHaveCSS('animation-name', 'none');
  await expect(status).toContainText('Rédaction', { timeout: 10000 });
  await checkAboveComposer();
  await expect(elapsed).not.toHaveText(initialTime);
  const before = await messages.innerText();
  await expect(messages).toContainText('Rien de structurel', { timeout: 15000 });
  expect((await messages.innerText()).length).toBeGreaterThan(before.length);

  await messages.hover();
  await page.mouse.wheel(0, 1500);
  await expect.poll(() => messages.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  await expect.poll(distanceToEnd).toBeLessThanOrEqual(2);
  await checkAboveComposer();
  const previousTop = await messages.evaluate(el => el.scrollTop);
  await page.mouse.wheel(0, -1500);
  await expect.poll(() => messages.evaluate(el => el.scrollTop)).toBeLessThan(previousTop);
  await page.setViewportSize({ width: 420, height: 560 });
  await messages.hover();
  await page.mouse.wheel(0, 3000);
  await expect.poll(distanceToEnd).toBeLessThanOrEqual(2);
  await checkAboveComposer();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(page.locator('.active-turn-tail .tg-moving').first()).toBeHidden();
  await expect(page.locator('.active-turn-tail .tg-still').first()).toHaveCSS('display', 'inline');
});

test('tool disclosures keep readable sizing, a chevron after the name on hover, and keyboard access', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 760 });
  await page.goto('/#chatbench-slottransition');
  const trigger = page.locator('.ui-activity-trigger').first();
  await expect(trigger).toBeVisible();
  await expect(trigger).toHaveCSS('font-size', '13px');
  // Une étape = une ligne, aussi haute que les rangées qu'elle ouvre.
  await expect(trigger).toHaveCSS('min-height', '28px');
  // Entre deux outils, les trois grains tiennent la place de l'icône.
  await expect(trigger.locator('.ui-activity-icon svg.turn-activity-glyph')).toHaveCSS('width', '14px');
  // « Lignes reliées » (2026-12-24) : la durée et le chevron suivent le nom.
  // Le chevron se montre au survol, au focus et à l'ouverture ; l'icône reste.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.mouse.move(2, 2);
  const icon = trigger.locator('.ui-activity-icon');
  const chevron = trigger.locator('.tool-tick');
  await expect(chevron).toHaveCSS('opacity', '0');
  await expect(icon).toHaveCSS('opacity', '1');
  const iconBox = (await icon.boundingBox())!;
  const chevronBox = (await chevron.boundingBox())!;
  const label = (await trigger.locator('.ui-activity-label').boundingBox())!;
  expect(Math.abs(iconBox.y + iconBox.height / 2 - (chevronBox.y + chevronBox.height / 2))).toBeLessThanOrEqual(1);
  // 12 px de fondu au bout du libellé, 8 px d'air : tout se tient.
  const meta = trigger.locator('.ui-activity-meta');
  const before = await meta.isVisible() ? (await meta.boundingBox())! : { x: label.x + label.width - 12, width: 0 };
  expect(before.x - (label.x + label.width - 12)).toBeLessThanOrEqual(8);
  expect(chevronBox.x - (before.x + before.width)).toBeLessThanOrEqual(8);
  await trigger.hover();
  await expect(chevron).toHaveCSS('opacity', '1');
  await expect(icon).toHaveCSS('opacity', '1');
  await trigger.focus();
  await page.keyboard.press('Enter');
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('.ui-activity-detail').first()).toBeVisible();
  await expect(page.locator('.ui-activity-detail').first()).toHaveCSS('font-size', '13px');
  await page.keyboard.press('Space');
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await page.setViewportSize({ width: 420, height: 760 });
  await expect(trigger).toHaveCSS('min-height', '44px');
  const bounds = (await trigger.boundingBox())!;
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(420);
});


test('short action labels end before the fade, including accented final letters', async ({ page }) => {
  await page.goto('/#chatbench-slottransition');
  const label = page.locator('.ui-activity-label').first();
  await expect(label).toBeVisible();
  for (const width of [900, 420]) {
    await page.setViewportSize({ width, height: 760 });
    for (const text of ['Results_en.tex consulté', 'Outil chargé', '2 outils chargés']) {
      // Exercise the production disclosure CSS with the exact reported labels.
      const geometry = await label.evaluate((el, text) => {
        el.textContent = text;
        const range = document.createRange();
        range.selectNodeContents(el);
        const content = range.getBoundingClientRect();
        const box = el.getBoundingClientRect();
        // Une durée vide ne réserve pas de colonne : le chevron la suit.
        const meta = el.parentElement!.querySelector('.ui-activity-meta')!.getBoundingClientRect();
        const next = el.parentElement!.querySelector('.tool-tick')!.getBoundingClientRect();
        return { textEnd: content.right, fadeStart: box.right - 12, metaStart: meta.width ? meta.left : next.left };
      }, text);
      expect(geometry.textEnd).toBeLessThanOrEqual(geometry.fadeStart + 1);
      expect(geometry.metaStart - geometry.textEnd).toBeGreaterThanOrEqual(5);
    }
  }
});

test('les trois grains passent la main sans animer les couches transparentes', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('/#chatbench-livestream-attente');
  const glyph = page.locator('.active-turn-tail .turn-activity-glyph');
  await expect(glyph).toBeVisible();
  const gestures = await glyph.evaluate(async el => {
    // Avancer l'horloge CSS jusqu'au second geste puis au tour suivant.
    // Ne pas attendre 16 secondes et ne pas simuler les événements.
    const turns = el.getAnimations({subtree: true})
      .filter(animation => 'animationName' in animation && animation.animationName === 'tg-turn');
    const sample = async (ms: number) => {
      for (const turn of turns) {
        turn.pause();
        turn.currentTime = ms;
      }
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return Array.from(el.querySelectorAll('.tg-dot'))
        .filter(dot => getComputedStyle(dot).animationPlayState === 'running')
        .map(dot => dot.parentElement!.classList[1]);
    };
    return [await sample(3600), await sample(6800), await sample(10000), await sample(13200), await sample(16400)];
  });
  expect(gestures).toEqual(['tg-bounce', 'tg-pulse', 'tg-gather', 'tg-slide', 'tg-wave']
    .map(name => [name, name, name]));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(glyph.locator('.tg-moving')).toBeHidden();
  await expect(glyph.locator('.tg-still')).toBeVisible();
});
