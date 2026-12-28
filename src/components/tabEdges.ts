const EDGE_HALVES = [
  { tab: '.topbar[data-chat-attached] .topbar-start .document-tab-shell[data-active="true"]', panel: '[data-panel-id="chat"]' },
  { tab: '.topbar[data-atelier-attached] .topbar-right .document-tab-shell[data-active="true"]', panel: '[data-panel-id="atelier"]' },
];

/**
 * Languette d'un seul tenant (2026-11-09) : quand l'onglet actif d'une moitié
 * part pile du bord gauche de son panneau, il perd son pied gauche
 * (data-panel-edge) et le panneau son coin haut gauche (data-tab-edge, posé
 * aussi sur .main-card quand elle partage ce coin). Sinon l'onglet tomberait
 * sur l'arrondi du panneau. Appelé à chaque rendu de la barre et à chaque
 * redimensionnement ; `null` efface tout.
 */
export function syncTabEdges(bar: HTMLElement | null) {
  // Lire les deux moitiés avant toute écriture. Pendant une réponse, la
  // barre se rend souvent avec les mêmes onglets, sans changer d'arête.
  const tabs = new Set<Element>(), panels = new Set<Element>();
  if (bar) for (const half of EDGE_HALVES) {
    const tab = bar.querySelector<HTMLElement>(half.tab.replace(".topbar", ":scope"));
    const panel = document.querySelector<HTMLElement>(half.panel);
    if (!tab || !panel) continue;
    const panelRect = panel.getBoundingClientRect();
    if (panelRect.width === 0 || Math.abs(tab.getBoundingClientRect().left - panelRect.left) >= 1) continue;
    tabs.add(tab);
    panels.add(panel);
    const card = panel.closest<HTMLElement>(".main-card");
    if (card && Math.abs(card.getBoundingClientRect().left - panelRect.left) < 1) panels.add(card);
  }
  applyEdges("data-panel-edge", tabs);
  applyEdges("data-tab-edge", panels);
}

function applyEdges(name: string, wanted: Set<Element>) {
  for (const element of document.querySelectorAll(`[${name}]`)) {
    if (!wanted.has(element)) element.removeAttribute(name);
  }
  for (const element of wanted) if (!element.hasAttribute(name)) element.setAttribute(name, "");
}
