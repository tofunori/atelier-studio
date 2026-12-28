// Qui tient la vue du fil : la fin de la réponse, ou la personne qui lit.
//
// Tant que la vue suit la fin, ce module est seul à écrire la position : elle
// glisse pendant une réponse, elle reste collée au repos. Dès que la personne
// remonte, sélectionne, ouvre quelque chose ou fait défiler la sortie d'une
// commande, la vue est à elle : ce qu'elle lit ne bouge plus, quoi qu'il
// arrive au-dessus ou en dessous.
//
// Un geste ne coupe jamais le suivi à lui seul (le fil peut être trop court
// pour défiler) : seul compte ce qui a vraiment bougé. Essais dans un vrai
// navigateur : tests/visual/chat-defilement.spec.ts.
import { prefersReducedMotion } from "../motion";
import { rememberPassage } from "./movedSelection";

/** Plus près que cela, la personne est à la fin du fil. */
const NEAR_END_PX = 32;
/** En dessous, un tremblement du pavé tactile : on continue de suivre. */
const CLIMB_PX = 8;
/** Constante de temps du suivi : une ligne est rattrapée en ≈ 10 images. */
const TAU_MS = 70;
/** Sans mise en page depuis ce délai, seule la personne a pu bouger la vue. */
const QUIET_MS = 150;
/** Un geste garde la main ce temps-là après son dernier événement. */
const GESTURE_MS = 200;
/** À l'ouverture d'un fil, on arrive à la fin d'un coup, sans la chercher. */
const OPENING_MS = 500;
/** Formules, images et fichiers changés arrivent encore après la fin d'un tour. */
const SETTLE_MS = 5000;
/** Un contenu qu'on ouvre peut se charger : on l'accompagne ce temps-là. */
const REVEAL_MS = 600;
/** Largeur de la barre de défilement. WebKit n'envoie aucun événement de
 * souris pendant qu'on la tire : le pointeur posé dessus en tient lieu. */
const SCROLLBAR_PX = 16;
/** Au-delà, ce qui se replie n'est plus la fin d'une étape : rien à garder. */
const ROOM_PX = 160;
/** La place gardée se rend en ≈ 150 ms une fois la réponse finie. */
const ROOM_TAU_MS = 40;
const CONTENT = ".legend-list-content-container";
const ROW = ".timeline-virtual-row";
const TEXT = "p, li, pre, h1, h2, h3, h4, tr";
const SCROLL_KEY = /^(Page(Up|Down)|Arrow(Up|Down)|Home|End| )$/;

export interface ReaderScroll {
  /** Aller à la fin et la suivre ; `glide` : en glissant, même au repos. */
  follow(glide?: boolean): void;
  /** Rendre la vue à la personne (saut vers un message). */
  release(): void;
  /** Une réponse s'écrit : la vue glisse au lieu de sauter. */
  setLive(live: boolean): void;
  /** La galerie recouvre la vue ou le panneau n'a plus de dimensions. */
  setHidden(hidden: boolean): void;
  /** Un autre mouvement tient la vue. `cancel` l'arrête si la personne la
   * reprend ; la fonction renvoyée rend la main quand il est terminé. */
  takeOver(cancel: () => void): () => void;
  /** Le fil vient d'être rendu : sa mise en page a pu changer. */
  layout(): void;
  /** Les rangées sous les yeux de qui a remonté le fil ; vide tant que la vue
   * suit la fin. */
  onScreen(): HTMLElement[];
  stop(): void;
}

/** Ce que la personne lit, sa place dans la vue, et la rangée qui le porte. */
type Anchor = { el: HTMLElement; row: HTMLElement; top: number; rowTop: number };

// LegendList vient d'écrire la hauteur de ce bloc sans bordure ni remplissage.
// Lire offsetHeight dans le MutationObserver forcerait la mise en page avant
// la prochaine image. Garder le même arrondi en pixels sur la hauteur
// totale et laisser le navigateur résoudre les autres unités.
function listHeight(block: HTMLElement): number {
  const height = block.style.height;
  return /^\d+(?:\.\d+)?px$/.test(height) ? Math.round(parseFloat(height)) : block.offsetHeight;
}

/** `onChange` reçoit : la vue suit-elle la fin ? la fin est-elle hors de vue ? */
export function attachReaderScroll(
  scroller: HTMLElement,
  onChange: (following: boolean, away: boolean) => void,
): ReaderScroll {
  let openedAt = performance.now();
  let following = true;
  let away = false;
  let told = true;
  let live = false;
  let glideUntil = 0;
  let gliding = false;
  // Position à montrer après une ouverture ; null : la fin du fil.
  let goal: number | null = null;
  let opened: { trigger: HTMLElement; until: number } | null = null;
  let anchor: Anchor | null = null;
  let frame = 0;
  let stopped = false;
  let hidden = false;
  let waiting = false;
  let wake: number | undefined;
  let lastFrame = 0;
  // WebKit arrondit scrollTop à l'entier : sans la position exacte, un pas de
  // moins d'un pixel n'avancerait jamais.
  let exact = scroller.scrollTop;
  let peak = exact;
  let wrote = -1;
  let lastTop = exact;
  let lastGap = 0;
  let layoutAt = openedAt;
  let scrollUntil = 0;
  let handUntil = 0;
  let inner: { el: HTMLElement; until: number } | null = null;
  let pressed = false;
  let selecting = false;
  let passage: ReturnType<typeof rememberPassage> = null;
  let pointerX = -1;
  let cancelOther: (() => void) | null = null;
  // Place gardée sous le fil, et sa hauteur sans elle.
  let room = 0;
  let tall = 0;
  let list: HTMLElement | null = null;
  const ends: { at: number; top: number }[] = [];

  const end = () => Math.max(0, scroller.scrollHeight - scroller.clientHeight);
  /** Les fins que le fil a eues pendant le geste, celle de son début comprise. */
  const recentEnds = (now: number) => {
    while (ends.length > 1 && now - ends[1].at > GESTURE_MS) ends.shift();
    return ends;
  };
  /** Ce qu'il reste à descendre : le navigateur arrête la main à la fin qu'il
   * connaît, et la réponse a pu pousser depuis. */
  const left = (now: number) =>
    Math.min(end(), ...recentEnds(now).map((past) => past.top)) - scroller.scrollTop;
  const topOf = (el: HTMLElement) => el.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
  const kick = () => { if (!stopped && !hidden && !frame) frame = requestAnimationFrame(step); };
  /** La personne agit sur le fil : le suivi attend, sans rien décider. */
  const held = (now: number) => !!cancelOther || pressed || now < handUntil || now < scrollUntil;
  // Une pression peut durer plusieurs secondes. Le relâchement ou la fin du
  // mouvement d'envoi nous prévient. Une seule minuterie couvre l'inertie.
  const waitForHand = () => {
    if (stopped || hidden || wake != null) return;
    waiting = pressed || !!cancelOther;
    if (waiting) return;
    const delay = Math.ceil(Math.max(handUntil, scrollUntil) - performance.now());
    if (delay <= 0) { kick(); return; }
    wake = window.setTimeout(() => {
      wake = undefined;
      waitForHand();
    }, delay);
  };
  /** Ce mouvement vient-il de la personne, ou de la mise en page ? */
  const byHand = (issuedAt: number) => pressed || issuedAt < scrollUntil || issuedAt - layoutAt > QUIET_MS
    || (pointerX >= 0 && pointerX >= scroller.getBoundingClientRect().right - SCROLLBAR_PX);
  const smooth = (now: number) => !prefersReducedMotion()
    && (gliding || goal != null || (now > openedAt + OPENING_MS && (live || now < glideUntil)));

  const write = (top: number) => {
    const before = scroller.scrollTop;
    scroller.scrollTop = top;
    wrote = peak = lastTop = scroller.scrollTop;
    lastGap = end() - wrote;
    if (anchor) { anchor.top -= wrote - before; anchor.rowTop -= wrote - before; }
  };

  const tell = () => {
    const far = !following && end() - scroller.scrollTop > NEAR_END_PX;
    if (far === away && following === told) return;
    away = far;
    told = following;
    onChange(following, away);
  };

  const at = (el: HTMLElement | null | undefined): Anchor | null => {
    const row = el && scroller.contains(el) ? el.closest<HTMLElement>(ROW) : null;
    return el && row ? { el, row, top: topOf(el), rowTop: topOf(row) } : null;
  };

  /** Ce que la personne lit : le premier texte de la vue, à défaut la première
   * rangée. Une ligne d'outil au-dessus peut se replier sans déplacer le texte. */
  const pick = (): Anchor | null => {
    const box = scroller.getBoundingClientRect();
    let first: Anchor | null = null;
    for (let y = 1; y < box.height; y += 24) {
      const hit = document.elementFromPoint?.(box.left + scroller.clientWidth / 2, box.top + y);
      const text = at(hit?.closest<HTMLElement>(TEXT));
      if (text) return text;
      first ??= at(hit?.closest<HTMLElement>(ROW));
    }
    return first;
  };

  /** React a refait l'élément lu (étape qui se pose, texte final, rangée qui
   * change de parent) : le même texte, au plus près de sa place. */
  const again = ({ el, top }: Anchor): HTMLElement | null => {
    const start = el.textContent?.trim().slice(0, 60);
    let best: HTMLElement | null = null;
    if (start) for (const other of scroller.querySelectorAll<HTMLElement>(el.tagName)) {
      if (other.textContent?.trim().startsWith(start)
        && (!best || Math.abs(topOf(other) - top) < Math.abs(topOf(best) - top))) best = other;
    }
    return best;
  };

  /** Ce qui est lu reste en place : la liste ne sait ancrer que des rangées
   * entières, pas la phrase au milieu d'une longue réponse. */
  const keepReading = () => {
    if (!anchor || cancelOther) return;
    // Pendant le geste, la vue est à la main : ce qui a bougé est pris tel quel,
    // jamais corrigé après coup.
    if (performance.now() < scrollUntil) { anchor = pick(); return; }
    if (!anchor.el.isConnected) {
      const same = at(again(anchor));
      if (same) anchor = { ...same, top: anchor.top };
      else if (anchor.row.isConnected) anchor = { ...anchor, el: anchor.row, top: anchor.rowTop };
      else { anchor = pick(); return; }
    }
    const { el, row, top } = anchor;
    const moved = topOf(el) - top;
    if (Math.abs(moved) >= 1) {
      write(scroller.scrollTop + moved);
      // Au bout du fil, sa place ne peut pas lui être rendue : il garde la nouvelle.
      const now = topOf(el);
      anchor.top = Math.abs(now - top) < 1 ? top : now;
    }
    anchor.rowTop = topOf(row);
  };

  /** Une bordure, parce que la liste écrit elle-même la marge intérieure de ce
   * bloc. */
  const setRoom = (px: number) => {
    room = px;
    if (list?.parentElement) list.parentElement.style.borderBottom = room ? `${room}px solid transparent` : "";
  };

  /** Pendant une réponse, le fil ne rapetisse jamais : une réflexion qui se
   * replie laisse sa place à la suite, qui la remplit ; sans cela, tout ce qui
   * est au-dessus redescendrait puis remonterait. La réponse finie, plus rien ne
   * viendra la remplir : elle part avec ce qui se replie (le travail du tour),
   * sinon en douceur (giveBack). */
  const keepRoom = () => {
    if (!list || hidden) return;
    // La liste peut rétablir sa hauteur dans la même tâche. Le navigateur
    // a néanmoins pu ramener la vue au bas intermédiaire. Le scroll arrive
    // avant le ResizeObserver, même quand la hauteur finale est inchangée.
    layoutAt = performance.now();
    const height = listHeight(list);
    const lost = tall - height;
    if (!lost) return;
    tall = height;
    // Une correction tardive de la hauteur virtuelle peut déplacer la fin
    // sans redimensionner une seule rangée montée. Reprendre le suivi si
    // l'allongement dépasse l'espace déjà réservé.
    if (following && lost < -room) {
      if (held(layoutAt)) waitForHand();
      else kick();
    }
    const wanted = lost < 0 ? Math.max(0, room + lost)
      : !following || held(performance.now()) ? room
        : !live ? 0 : room + lost <= ROOM_PX ? room + lost : room;
    if (wanted === room) return;
    setRoom(wanted);
    // Le navigateur a déjà ramené la vue au nouveau bout.
    if (lost > 0 && scroller.scrollTop < lastTop) write(Math.min(end(), lastTop));
  };

  /** La réponse finie, rend la place gardée. Ce qui en est sous la vue part d'un
   * coup, sans rien déplacer ; à qui lit plus haut, on n'en prend pas plus.
   * Vrai s'il faut continuer à l'image suivante. */
  const giveBack = (now: number, elapsed: number): boolean => {
    if (!room || live) return false;
    if (held(now)) { waitForHand(); return false; }
    const seen = Math.min(room, Math.max(0, room - (end() - scroller.scrollTop)));
    const next = !following ? seen : prefersReducedMotion() ? 0 : seen * Math.exp(-elapsed / ROOM_TAU_MS);
    if (next === room) return false;
    setRoom(next < 1 ? 0 : next);
    if (following && scroller.scrollTop >= end() - 1) write(end());
    else lastGap = end() - scroller.scrollTop;
    return following && room > 0;
  };

  const leave = (kept?: Anchor | null) => {
    following = false;
    gliding = false;
    anchor = kept ?? pick();
    tell();
  };
  const back = () => {
    following = true;
    goal = null;
    opened = null;
    anchor = null;
    peak = scroller.scrollTop;
    tell();
    if ((room && !live) || smooth(performance.now())) kick();
  };

  /** Montre ce qu'on vient d'ouvrir, sans perdre la ligne cliquée. */
  const reveal = (now: number) => {
    if (!opened) return;
    const { trigger, until } = opened;
    if (now > until || !trigger.isConnected) { opened = null; return; }
    if (following) {
      if (end() <= 1) return; // tout tient dans la vue
      leave(anchor);
    }
    const panel = document.getElementById(trigger.getAttribute("aria-controls") ?? "") ?? trigger.parentElement ?? trigger;
    const hidden = panel.getBoundingClientRect().bottom - scroller.getBoundingClientRect().bottom + 8;
    const by = Math.min(hidden, topOf(trigger) - 8);
    if (by <= 1) return;
    goal = scroller.scrollTop + by;
    kick();
  };

  function step(now: number) {
    frame = 0;
    const elapsed = lastFrame ? Math.min(64, now - lastFrame) : 16;
    const giving = giveBack(now, elapsed);
    lastFrame = giving ? now : 0;
    if (giving) kick();
    if (!following && goal == null) { keepReading(); tell(); return; }
    const top = scroller.scrollTop;
    const to = Math.min(end(), goal ?? Infinity);
    if (to - top <= 1) {
      if (to > top) write(to); // le dernier pixel, que l'arrondi de WebKit retient
      goal = null;
      gliding = false;
      if (following) peak = scroller.scrollTop;
      return;
    }
    // La boucle reste en vie : ce qui a poussé entre-temps sera rattrapé.
    if (cancelOther || (goal == null && held(now))) { waitForHand(); return; }
    if (!smooth(now)) { write(to); goal = null; return; }
    lastFrame = now;
    if (Math.abs(top - exact) > 1) exact = top;
    // De très loin, on se pose près de la fin et on glisse le reste.
    if (to - exact > 2 * scroller.clientHeight) exact = to - 1.5 * scroller.clientHeight;
    // Pendant la frappe, les derniers pixels d'une ligne relançaient les
    // mesures de la liste un pixel par image. Terminer la ligne à 320 px/s,
    // avec un pas borné même si une image tarde. Les sauts demandés par la
    // personne et le suivi au repos gardent leur amortissement.
    const floor = live && following && !gliding && goal == null
      ? Math.max(1, Math.min(6, elapsed * 0.32)) : 1;
    exact = Math.min(to, exact + Math.max(floor, (to - exact) * (1 - Math.exp(-elapsed / TAU_MS))));
    write(exact);
    if (wrote >= to) {
      lastFrame = giving ? now : 0;
      goal = null;
      gliding = false;
    } else kick();
  }

  /** Une rangée ou la vue vient de changer de taille, avant la peinture. */
  const onResize = () => {
    if (hidden) return;
    const now = layoutAt = performance.now();
    recentEnds(now).push({ at: now, top: end() });
    if (opened) { if (!following) keepReading(); reveal(now); }
    if (!following) {
      if (goal == null) keepReading();
      tell();
    } else if (held(now) && goal == null) waitForHand();
    else if (smooth(now)) kick();
    else if (end() - scroller.scrollTop > 1) write(end());
  };

  const onScroll = (event: Event) => {
    if (hidden) return;
    const now = performance.now();
    // Le rendu du texte définitif peut retenir l'événement plus longtemps
    // que le délai d'un geste. Le dater à sa création si les horloges sont
    // compatibles. Garder l'heure de réception pour la reprise du suivi.
    const issuedAt = event.timeStamp > 0 && event.timeStamp <= now ? event.timeStamp : now;
    const top = scroller.scrollTop;
    const gap = end() - top;
    const hand = !cancelOther && Math.abs(top - wrote) >= 1 && byHand(issuedAt);
    // Le navigateur finit de glisser après la touche ou le cran de molette.
    if (hand) {
      // Le geste a déjà dépassé la dernière écriture. S'il y revient, ce
      // sera bien une nouvelle position choisie par la personne.
      wrote = -1;
      scrollUntil = Math.max(scrollUntil, now + GESTURE_MS);
    }
    if (following) {
      const climbed = peak - top;
      if (!hand || gap <= 1 || climbed <= 0) peak = top;
      else if (climbed >= CLIMB_PX) leave();
      if (gap > 1 || (room && !live)) {
        if (following && goal == null && held(now)) waitForHand();
        else kick();
      }
    } else if (hand) {
      anchor = pick();
      if (!selecting && top > lastTop) {
        // La molette a pu toucher la fin peinte avant l'arrivée d'un
        // paragraphe. Dater aussi la distance du geste qui l'a parcourue.
        const remaining = left(issuedAt);
        if (lastGap - remaining >= 1 && remaining <= NEAR_END_PX) back();
      }
      if (room && !live) kick();
    }
    lastTop = top;
    lastGap = gap;
    tell();
  };

  /** La personne fait défiler le fil : tout mouvement en cours s'arrête. */
  const scrolling = () => {
    scrollUntil = performance.now() + GESTURE_MS;
    goal = null;
    opened = null;
    const cancel = cancelOther;
    cancelOther = null;
    cancel?.();
    if (waiting) waitForHand();
  };

  /** Le bloc du fil (sortie, code, tableau) qui prend ce cran de molette. */
  const innerScroller = (event: WheelEvent, across: boolean): HTMLElement | null => {
    for (let el = event.target as HTMLElement | null; el && el !== scroller; el = el.parentElement) {
      const room = across ? el.scrollWidth - el.clientWidth
        : event.deltaY > 0 ? el.scrollHeight - el.clientHeight - el.scrollTop : el.scrollTop;
      if (room > 1 && /auto|scroll/.test(getComputedStyle(el)[across ? "overflowX" : "overflowY"])) return el;
    }
    return null;
  };
  const onWheel = (event: WheelEvent) => {
    if (event.ctrlKey) return; // agrandissement
    const now = performance.now();
    const across = Math.abs(event.deltaX) > Math.abs(event.deltaY);
    // Un geste commencé dans un bloc y reste, même arrivé à son bout.
    const block = inner && now < inner.until && inner.el.contains(event.target as Node)
      ? inner.el : innerScroller(event, across);
    inner = block && { el: block, until: now + GESTURE_MS };
    if (block) {
      goal = null;
      opened = null;
      if (!following || end() > 1) leave(at(block));
      return;
    }
    if (across) return;
    if (event.deltaY < 0 || !following) scrolling();
    if (event.deltaY > 0 && !following && !selecting && left(now) <= 1) back();
  };
  const onKey = (event: KeyboardEvent) => {
    if (hidden || !SCROLL_KEY.test(event.key)
      || (event.target as HTMLElement).closest?.("input, textarea, select, [contenteditable='true']")) return;
    scrolling();
  };
  const onDown = () => { pressed = true; };
  const onUp = () => {
    if (!pressed) return;
    pressed = false;
    handUntil = performance.now() + GESTURE_MS;
    if (waiting) waitForHand();
  };
  const onMove = (event: PointerEvent) => {
    if (hidden) return;
    pointerX = scroller.contains(event.target as Node) ? event.clientX : -1;
    // un bouton lâché hors de la fenêtre, ou sur la barre de défilement
    if (!event.buttons) onUp();
  };
  const onSelection = () => {
    if (hidden) return;
    const selection = document.getSelection();
    passage = rememberPassage(scroller, selection);
    const node = selection && !selection.isCollapsed ? selection.anchorNode : null;
    const now = !!node && scroller.contains(node);
    if (now === selecting) return;
    selecting = now;
    const el = node instanceof HTMLElement ? node : node?.parentElement;
    if (now) leave(at(el?.closest<HTMLElement>(`${TEXT}, ${ROW}`)));
    else if (!following && end() - scroller.scrollTop <= NEAR_END_PX) back();
  };
  const onClick = (event: MouseEvent) => {
    const target = event.target as HTMLElement;
    // Un lien vers un titre du message déplace la vue comme un défilement.
    if (target.closest?.('a[href^="#"]')) { scrolling(); return; }
    const trigger = target.closest?.<HTMLElement>("[aria-expanded]:not([aria-haspopup])");
    const place = at(trigger);
    if (!trigger || !place) return;
    const wasOpen = trigger.getAttribute("aria-expanded") === "true";
    scrollUntil = 0;
    handUntil = performance.now() + GESTURE_MS;
    requestAnimationFrame((now) => {
      if (stopped || hidden || !trigger.isConnected || (trigger.getAttribute("aria-expanded") === "true") === wasOpen) return;
      anchor = place;
      if (!wasOpen) opened = { trigger, until: now + REVEAL_MS };
      // Refermé à la fin du fil : on suit de nouveau, une fois la liste remesurée.
      else requestAnimationFrame(() => { if (!stopped && !hidden && !following && !selecting && end() - scroller.scrollTop <= NEAR_END_PX) back(); });
    });
  };

  // La liste mesure ses rangées, puis redimensionne le fil. Observées ici aussi
  // (l'observateur de la liste, plus ancien, passe avant), elles donnent la
  // correction avant la même peinture ; observer le fil entier, une image trop
  // tard.
  const observer = typeof ResizeObserver === "function" ? new ResizeObserver(onResize) : null;
  // La liste écrit la hauteur du fil sur son bloc, parfois après ses rangées :
  // lue dès qu'elle change, donc avant d'être peinte.
  const height = new MutationObserver(keepRoom);
  const tracked = new WeakSet<Element>();
  const track = () => {
    const block = scroller.querySelector<HTMLElement>(CONTENT)?.lastElementChild as HTMLElement | null | undefined;
    if (block && block !== list) {
      list = block;
      tall = listHeight(block);
      height.disconnect();
      height.observe(block, { attributes: true, attributeFilter: ["style"] });
    }
    for (const row of scroller.querySelectorAll(ROW)) {
      const box = row.parentElement;
      if (!box || tracked.has(box)) continue;
      tracked.add(box);
      observer?.observe(box);
    }
  };
  const rows = new MutationObserver(records => {
    passage?.restore(list, records);
    // Le ResizeObserver suit déjà tout changement de taille dans une
    // rangée. L'ajout d'un mot ne crée pas de conteneur à observer.
    if (records.some(({target, addedNodes}) => addedNodes.length
      && !(target instanceof Element && target.closest(ROW)))) track();
  });
  observer?.observe(scroller);
  rows.observe(scroller, { childList: true, subtree: true });
  track();
  const passive = { passive: true } as const;
  scroller.addEventListener("scroll", onScroll, passive);
  scroller.addEventListener("wheel", onWheel, passive);
  scroller.addEventListener("touchmove", scrolling, passive);
  scroller.addEventListener("pointerdown", onDown, passive);
  scroller.addEventListener("click", onClick);
  document.addEventListener("keydown", onKey);
  document.addEventListener("pointermove", onMove, passive);
  document.addEventListener("pointerup", onUp, passive);
  document.addEventListener("pointercancel", onUp, passive);
  document.addEventListener("selectionchange", onSelection);
  window.addEventListener("blur", onUp);
  kick();

  return {
    follow(glide = false) {
      handUntil = scrollUntil = 0;
      gliding = glide;
      back();
      kick();
    },
    release: () => leave(),
    setLive(value) {
      if (live && !value) glideUntil = performance.now() + SETTLE_MS;
      live = value;
      if (room && !live) kick();
    },
    setHidden(value) {
      if (hidden === value) return;
      hidden = value;
      if (hidden) {
        // Une mesure à zéro remplacerait l'ancre de lecture. Garder sa
        // position et interrompre aussi le mouvement d'un envoi en cours.
        cancelAnimationFrame(frame);
        frame = 0;
        window.clearTimeout(wake);
        wake = undefined;
        pressed = waiting = gliding = false;
        passage = null;
        pointerX = -1;
        inner = null;
        opened = null;
        goal = null;
        handUntil = scrollUntil = 0;
        ends.length = 0;
        const cancel = cancelOther;
        cancelOther = null;
        cancel?.();
        return;
      }
      // Comme à l'ouverture, les premières mesures remplacent des valeurs
      // estimées. Ne pas faire défiler tout le texte arrivé entre-temps.
      openedAt = layoutAt = performance.now();
      if (list) tall = listHeight(list);
      if (room) setRoom(0);
      if (following) write(end());
      else keepReading();
      onSelection();
      tell();
    },
    takeOver(cancel) {
      cancelOther?.();
      cancelOther = cancel;
      return () => {
        if (cancelOther !== cancel) return;
        cancelOther = null;
        waiting = false;
        peak = lastTop = scroller.scrollTop;
        lastGap = end() - lastTop;
        if (!following) anchor = pick();
        kick();
      };
    },
    layout() {
      layoutAt = performance.now();
      if (following && goal == null && held(layoutAt)) waitForHand();
      else if (!following || smooth(layoutAt)) kick();
    },
    onScreen() {
      if (following || hidden) return [];
      const view = scroller.getBoundingClientRect();
      return [...scroller.querySelectorAll<HTMLElement>(ROW)].filter((row) => {
        const box = row.getBoundingClientRect();
        return box.bottom > view.top && box.top < view.bottom;
      });
    },
    stop() {
      stopped = true;
      passage = null;
      window.clearTimeout(wake);
      height.disconnect();
      if (list?.parentElement) list.parentElement.style.borderBottom = "";
      cancelAnimationFrame(frame);
      observer?.disconnect();
      rows.disconnect();
      cancelOther?.();
      cancelOther = null;
      scroller.removeEventListener("scroll", onScroll);
      scroller.removeEventListener("wheel", onWheel);
      scroller.removeEventListener("touchmove", scrolling);
      scroller.removeEventListener("pointerdown", onDown);
      scroller.removeEventListener("click", onClick);
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerup", onUp);
      document.removeEventListener("pointercancel", onUp);
      document.removeEventListener("selectionchange", onSelection);
      window.removeEventListener("blur", onUp);
    },
  };
}
