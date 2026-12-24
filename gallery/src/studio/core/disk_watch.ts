/** Relire le fichier ouvert : toutes les deux secondes tant que la page se voit,
 *  et tout de suite quand on y revient (l'onglet réapparaît, la fenêtre reprend
 *  la main, la souris entre dans la page).
 *
 *  Au rythme seul, ce que l'agent avait écrit pendant qu'on était dans le chat
 *  arrivait jusqu'à deux secondes APRÈS le retour, sous un geste déjà commencé. */
export function watchDisk(win: Window, look: () => void, every = 2000): () => void {
  const page = win.document;
  // Onglet masqué : aucune sonde.
  const seen = (): void => { if (!page.hidden) look(); };
  const timer = win.setInterval(seen, every);
  page.addEventListener("visibilitychange", seen);
  win.addEventListener("focus", seen);
  page.documentElement.addEventListener("pointerenter", seen);
  return () => {
    win.clearInterval(timer);
    page.removeEventListener("visibilitychange", seen);
    win.removeEventListener("focus", seen);
    page.documentElement.removeEventListener("pointerenter", seen);
  };
}
