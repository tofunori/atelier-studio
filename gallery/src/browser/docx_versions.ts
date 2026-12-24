// Panneau Versions d'un .docx : tous les états du document, du plus récent au
// plus ancien. On en ouvre un, on le nomme, on y revient.
//
// Ici : ce que dit chaque version (qui, quand, quoi), la liste et son clavier,
// et la barre qui remplace les outils pendant qu'on en regarde une. La page,
// le serveur et les menus restent à l'éditeur (docx_studio.ts), qui les prête
// par `DocxVersionsHost`. L'histoire elle-même est tenue en Rust
// (rust/crates/atelier-docx/src/trail.rs).
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.AtelierDocxVersions = api;
})(typeof globalThis !== "undefined" ? globalThis : this, createDocxVersionsApi);

/** Qui tenait le document : `panneau` (l'utilisateur), `agent` ou `dehors`. */
export type DocxHand = { source: string; author: string };
/** Un état du document : sa révision, et la fois où il a été atteint. */
export type DocxState = { rev: string; at: string };
/** Une version : des retouches qui se suivent, et l'état où elles ont mené. */
export type DocxVersion = DocxState & {
  start: string;
  /** L'état d'avant ; vide : il n'y en a pas. */
  from: string;
  kind: "travail" | "dehors" | "retour";
  hands: DocxHand[];
  name: string;
  /** Combien de retouches de chaque sorte. */
  counts: Record<string, number>;
  /** Retouches qu'on peut ouvrir une à une. */
  steps: number;
  /** Suivis et commentaires d'un document arrivé de l'extérieur. */
  changes: number; comments: number;
  /** Programme d'où il vient ; pour un retour, le nom de la version remise. */
  label: string;
  /** Pour un retour : la date de la version remise. */
  to: string;
  /** C'est le document tel qu'il est maintenant. */
  current: boolean;
};
/** Une retouche d'une version, avec l'état qu'elle a laissé. */
export type DocxStep = DocxState & { kind: string; source?: string; author?: string; label?: string; text?: string; gone?: boolean; changes?: number; comments?: number };
/** Ce que l'aperçu montre : ce que la version a changé, ce qui a changé depuis, ou le document tel qu'il était. */
export type DocxShow = "changes" | "since" | "whole";
export type DocxVersionList = { rows: DocxVersion[]; more: number; revision: string };
/** Où revient le document : sur le passage qu'on regarde (`here`), ou là où on
 *  en était (`back`), prêt à y écrire (`type`). */
export type DocxReturn = "here" | "back" | "type";

/** Ce que l'éditeur prête au panneau. */
export type DocxVersionsHost = {
  panel: HTMLElement;
  bar: HTMLElement;
  /** Nom de l'utilisateur, à dire « Toi ». */
  me(): string;
  /** Teinte d'un auteur dans l'interface. */
  color(author: string): string;
  icon(name: "back" | "copy" | "down" | "got" | "right" | "tag" | "turn" | "up" | "x", size?: number): string;
  list(limit: number): Promise<DocxVersionList>;
  steps(state: DocxState): Promise<DocxStep[]>;
  /** Montre un état à la place du document, en lecture seule ; rend ce qui est vraiment montré, ou null si une autre demande l'a remplacée. */
  show(state: DocxState, show: DocxShow, step: boolean): Promise<DocxShow | null>;
  /** Rend la page au document. */
  leave(to: DocxReturn): void;
  /** Nomme un état (null : le document tel qu'il est) ; vide : retire son nom. */
  name(state: DocxState | null, name: string): Promise<void>;
  restore(state: DocxState): Promise<boolean>;
  copy(state: DocxState): Promise<void>;
  menu(trigger: HTMLElement, items: { label: string; on?: boolean; disabled?: boolean; run: () => void }[]): void;
  /** Passe au changement d'avant (−1) ou d'après (1). */
  walk(dir: number): void;
  tell(text: string, err?: boolean): void;
  close(): void;
};

function createDocxVersionsApi() {
  "use strict";

  // ------------------------------------------------------------- les mots
  const MONTHS = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];
  const SHORT = ["janv.", "févr.", "mars", "avr.", "mai", "juin", "juill.", "août", "sept.", "oct.", "nov.", "déc."];
  const DAYS = ["Dimanche", "Lundi", "Mardi", "Mercredi", "Jeudi", "Vendredi", "Samedi"];
  const two = (n: number) => String(n).padStart(2, "0");
  const big = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
  /** La même chose, au milieu d'une phrase. */
  const small = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
  const many = (n: number, one: string, all: string) => `${n.toLocaleString("fr-CA")} ${n > 1 ? all : one}`;

  /** Le fil est en temps universel ; on le lit à l'heure d'ici. */
  const local = (at: string): Date | null => { const d = new Date(at); return at && !Number.isNaN(+d) ? d : null; };
  const dayNo = (d: Date) => Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000);
  const nth = (d: Date) => (d.getDate() === 1 ? "1er" : String(d.getDate()));
  /** « 09 h 05 », comme partout dans l'app (src/lib/dateText.ts), sans jamais se couper. */
  const clock = (d: Date) => `${two(d.getHours())}\u00a0h\u00a0${two(d.getMinutes())}`;
  const inYear = (d: Date, now: Date) => (d.getFullYear() === now.getFullYear() ? "" : ` ${d.getFullYear()}`);
  /** Deux semaines jour par jour, puis mois par mois. */
  const near = (d: Date, now: Date) => dayNo(now) - dayNo(d) < 14;
  function day(d: Date, now: Date): string {
    const ago = dayNo(now) - dayNo(d);
    return ago === 0 ? "Aujourd’hui" : ago === 1 ? "Hier" : `${DAYS[d.getDay()]} ${nth(d)} ${MONTHS[d.getMonth()]}`;
  }
  /** Le titre d'une version qu'on regarde : « Hier, 17 h 40 », « 28 novembre, 14 h 02 ». */
  function dated(at: string, now = new Date()): string {
    const d = local(at);
    return d ? `${near(d, now) ? day(d, now) : `${nth(d)} ${MONTHS[d.getMonth()]}${inYear(d, now)}`}, ${clock(d)}` : "";
  }
  /** Dans une phrase : « 21 déc. à 15 h 31 ». */
  function spoken(at: string, now = new Date()): string {
    const d = local(at);
    return d ? `${nth(d)} ${SHORT[d.getMonth()]}${inYear(d, now)} à ${clock(d)}` : "";
  }

  type Section = { label: string; near: boolean; rows: DocxVersion[] };
  /** Les versions rangées par jour, puis par mois. */
  function sections(rows: DocxVersion[], now = new Date()): Section[] {
    const out: (Section & { key: string; month: string })[] = [];
    for (const v of rows) {
      const d = local(v.at) || now, close = near(d, now);
      const month = `${d.getFullYear()}-${d.getMonth()}`, key = close ? `j${dayNo(d)}` : month;
      const last = out[out.length - 1];
      if (last?.key === key) { last.rows.push(v); continue; }
      // Des jours du même mois sont déjà au-dessus : le mois seul mentirait.
      const label = close ? day(d, now) : last?.near && last.month === month ? `Plus tôt en ${MONTHS[d.getMonth()]}` : `${big(MONTHS[d.getMonth()])}${inYear(d, now)}`;
      out.push({ key, month, label, near: close, rows: [v] });
    }
    return out;
  }

  const plain = (s: string) => s.trim().replace(/\s+/g, " ").toLocaleLowerCase("fr");
  /** « Thierry » et « Thierry Laurent » : la même personne. */
  function same(a: string, b: string): boolean {
    const x = plain(a), y = plain(b);
    return !!x && !!y && (x === y || x.startsWith(`${y} `) || y.startsWith(`${x} `));
  }
  /** Ceux qui ont fait la version : « Toi », « Claude », « Toi et Claude ». */
  function people(hands: DocxHand[]): string {
    const names = Array.from(new Set(hands.map((h) => (h.source === "agent" ? h.author || "L’agent" : "Toi"))));
    names.sort((a, b) => Number(b === "Toi") - Number(a === "Toi"));
    return names.length < 2 ? names[0] || "Toi" : `${names.slice(0, -1).join(", ")} et ${names[names.length - 1]}`;
  }
  /** Le document tel qu'un autre programme l'a laissé. */
  const saved = (app?: string) => (app ? `Enregistrée dans ${app}` : "Modifiée hors d’Atelier");
  /** Ce qu'est une version, sans son nom. `first` : rien ne la précède. */
  function origin(v: DocxVersion, me: string, first = false): string {
    if (v.kind === "retour") return "Version restaurée";
    if (v.kind !== "dehors") return people(v.hands);
    const who = v.hands[0]?.author || "";
    if (who && !same(who, me)) return `Reçue de ${who}`;
    return first ? "Document d’origine" : saved(v.label);
  }

  /** Chaque sorte de retouche, comptée ; un seul mot : elle ne se compte pas. */
  const WORDS: Record<string, [string, string?]> = {
    "retouche": ["retouche", "retouches"], "retouches groupées": ["retouche", "retouches"],
    "paragraphe": ["paragraphe", "paragraphes"], "collage": ["collage", "collages"], "liste": ["liste", "listes"],
    "figure": ["figure", "figures"], "déplacement de figure": ["figure déplacée", "figures déplacées"], "taille de figure": ["figure redimensionnée", "figures redimensionnées"],
    "image": ["image", "images"], "déplacement d'image": ["image déplacée", "images déplacées"], "taille d'image": ["image redimensionnée", "images redimensionnées"],
    "habillage d'image": ["image habillée", "images habillées"], "légende": ["légende", "légendes"], "renvoi": ["renvoi", "renvois"],
    "texte de remplacement": ["description de figure", "descriptions de figure"],
    "tableau": ["retouche de tableau", "retouches de tableau"], "déplacement de tableau": ["tableau déplacé", "tableaux déplacés"],
    "équation": ["équation", "équations"], "déplacement d'équation": ["équation déplacée", "équations déplacées"], "note": ["note", "notes"],
    "citation": ["citation", "citations"], "bibliographie": ["bibliographie à jour"],
    "commentaire": ["commentaire", "commentaires"], "résolution": ["commentaire réglé", "commentaires réglés"], "suppression de commentaire": ["commentaire supprimé", "commentaires supprimés"],
    "accepter": ["suivi accepté", "suivis acceptés"], "refuser": ["suivi refusé", "suivis refusés"],
    "tout accepter": ["tout accepté"], "tout refuser": ["tout refusé"], "accepter un ensemble": ["lot accepté", "lots acceptés"], "refuser un ensemble": ["lot refusé", "lots refusés"],
    "lien": ["lien", "liens"], "marges": ["marges de la page"], "mise en forme": ["mise en forme", "mises en forme"], "annuler": ["annulation", "annulations"],
  };
  /** Ce qu'il y a dans une version, le plus fréquent d'abord : « 18 retouches, 1 figure ». */
  function facts(v: DocxVersion): string {
    if (v.kind === "retour") return v.label ? `« ${v.label} »` : v.to ? `Celle du ${spoken(v.to)}` : "";
    if (v.kind === "dehors") {
      const what = [v.changes ? many(v.changes, "modification", "modifications") : "", v.comments ? many(v.comments, "commentaire", "commentaires") : ""];
      return what.filter(Boolean).join(", ") || (v.steps ? many(v.steps, "enregistrement", "enregistrements") : "Sans suivi ni commentaire");
    }
    const sum = new Map<string, { n: number; words: [string, string?]; rank: number; last: number }>();
    const known = Object.keys(WORDS);
    for (const [label, n] of Object.entries(v.counts || {})) {
      const words = WORDS[label] || [label, label], had = sum.get(words[0]), rank = known.indexOf(label);
      if (had) had.n += n; else sum.set(words[0], { n, words, rank: rank < 0 ? known.length : rank, last: Number(label === "annuler") });
    }
    const all = Array.from(sum.values()).sort((a, b) => a.last - b.last || b.n - a.n || a.rank - b.rank);
    return all.slice(0, 3).map(({ n, words: [one, more] }) => (more ? many(n, one, more) : one)).join(", ") || "Fin de séance";
  }

  /** Une retouche en quelques mots : son passage, sinon sa sorte. */
  function gist(s: DocxStep): { lead: string; quote: string; gone: boolean } {
    if (s.kind === "dehors") return { lead: saved(s.label), quote: "", gone: false };
    const undone = s.kind === "annule" ? "Annulé" : s.kind === "retabli" ? "Rétabli" : "";
    if (s.text) return { lead: undone, quote: s.text, gone: !!s.gone };
    const what = WORDS[s.label || ""]?.[0] || s.label || "retouche";
    return { lead: undone ? `${undone} : ${what}` : big(what), quote: "", gone: false };
  }

  // ----------------------------------------------------------- le panneau
  /** Un raccourci, comme le clavier d'ici le porte : ⌥⌘↑ sur Mac, Ctrl+Alt+↑ ailleurs. */
  const MAC = typeof navigator === "undefined" || !/Linux|Win/i.test(navigator.platform);
  const keys = (mac: string) => (MAC ? mac : mac.replace("⌥⌘", "Ctrl+Alt+").replace("⌘", "Ctrl+"));
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);
  const SHOW: Record<DocxShow, { short: string; long: string }> = {
    changes: { short: "Changements", long: "Ce qu’elle a changé" },
    since: { short: "Changé depuis", long: "Ce qui a changé depuis" },
    whole: { short: "Tel quel", long: "Le document tel qu’il était" },
  };
  /** Combien de versions d'un coup. */
  const PAGE = 200;
  /** Au clavier, on traverse des versions sans les ouvrir toutes. */
  const PASS_MS = 90;
  /** La rangée du document tel qu'il est. */
  const NOW = "now";

  type Entry = { v: DocxVersion | null; s?: DocxStep };
  type Picked = { key: string; v: DocxVersion; s?: DocxStep; state: DocxState };

  function create(host: DocxVersionsHost) {
    const { panel, bar, icon } = host;
    panel.innerHTML = `<div class="ver-hd"><h2 id="verTitle">Versions</h2>
      <button class="ib" data-a="name">${icon("tag", 15)}</button>
      <button class="ib" data-a="close" aria-label="Fermer les versions" data-tooltip="Fermer">${icon("x")}</button></div>
      <div class="ver-l"><div class="ver-tree" role="tree" aria-labelledby="verTitle"></div><div class="ver-end"></div></div>`;
    const tree = panel.querySelector<HTMLElement>(".ver-tree")!;
    const end = panel.querySelector<HTMLElement>(".ver-end")!;
    const nameBtn = panel.querySelector<HTMLElement>('[data-a="name"]')!;

    let rows: DocxVersion[] = [];
    let more = 0, limit = PAGE;
    /** Révision du document que la liste décrit ; vide : rien n'est lu. */
    let known = "";
    let failed = "";
    let entries = new Map<string, Entry>();
    /** Rangées à l'écran, par clé. */
    let drawn = new Map<string, { html: string; el: HTMLElement }>();
    /** Versions dépliées : leurs retouches, et l'état de la version quand on les a lues. */
    const opened = new Map<string, { of: string; steps: DocxStep[] }>();
    /** Ce qu'on regarde ; null : le document. */
    let sel: Picked | null = null;
    /** Le dernier état demandé à la page ; vide : aucun. */
    let asked = "";
    /** Rangée où le clavier entre dans la liste. */
    let cursor = NOW;
    let mode: DocxShow = "changes";
    /** Ce que la page montre vraiment ; null : elle n'est pas prête. */
    let shown: DocxShow | null = null;
    let counted: [number, number] = [-1, 0];
    let naming: { key: string; state: DocxState | null; had: string } | null = null;
    let barHtml = "", endHtml = "";
    let listTurn = 0, showTurn = 0, passTimer = 0;
    let busy = false;

    const mark = (s: DocxState) => `${s.rev} ${s.at}`;
    /** Une version garde sa clé pendant qu'elle grandit. */
    const keyOf = (v: DocxVersion) => `${v.start} ${v.from} ${v.kind}`;
    const isFirst = (v: DocxVersion) => !more && !!rows.length && keyOf(rows[rows.length - 1]) === keyOf(v);
    const isCurrent = (s: DocxState) => !!rows[0]?.current && rows[0].rev === s.rev;
    /** Rangée de ce qu'on regarde : la sienne, ou celle de sa version si elle est repliée. */
    const place = () => (!sel ? NOW : entries.has(sel.key) ? sel.key : keyOf(sel.v));
    const items = () => Array.from(tree.querySelectorAll<HTMLElement>('[role="treeitem"]'));
    const itemOf = (key: string) => drawn.get(key)?.el;
    const inList = () => tree.contains(document.activeElement);
    /** La couleur d'une main : celle de ses suivis dans la page ; du gris si on ne sait pas qui. */
    const hueOf = ({ source, author }: { source?: string; author?: string }) => {
      const who = source === "agent" || source === "dehors" ? author : host.me();
      return who ? host.color(who) : "var(--text-muted)";
    };

    // ------------------------------------------------------- la liste
    const field = (had: string) => `<input class="ver-n" type="text" maxlength="80" value="${esc(had)}" placeholder="Nom de cette version" aria-label="Nom de cette version" autocomplete="off" spellcheck="false">`;
    const time = (at: string, text: string) => `<time datetime="${esc(at)}" aria-label="${dated(at)}">${text}</time>`;
    type Place = { near: boolean; first: boolean; last: boolean };
    function versionHtml(v: DocxVersion, key: string, o: Place): string {
      const d = local(v.at), on = opened.has(key);
      const what = origin(v, host.me(), isFirst(v)), said = facts(v);
      const hues = Array.from(new Set(v.hands.map(hueOf)));
      const sign = v.name ? "tag" : v.kind === "dehors" ? "got" : v.kind === "retour" ? "turn" : null;
      const under = v.name ? [what, small(said)].filter(Boolean).join(", ") : said;
      const parts = v.kind === "dehors" ? "enregistrements" : "retouches";
      const cls = `ver-r${o.first ? " un" : ""}${o.last ? " fin" : ""}${!sign && hues.length > 1 ? " duo" : ""}`;
      return `<div class="${cls}" role="treeitem" aria-level="1"${v.steps ? ` aria-expanded="${on}"` : ""} data-k="${esc(key)}" style="--who:${hues[0] || "var(--text-muted)"};--who2:${hues[1] || "transparent"}">`
        + `<span class="ver-g">${sign ? icon(sign, 14) : "<i></i>"}</span><span class="ver-x"><span class="ver-t">`
        + (naming?.key === key ? field(naming.had) : `<b>${esc(v.name || what)}</b>${d ? time(v.at, o.near ? clock(d) : `${nth(d)} ${SHORT[d.getMonth()]}`) : ""}`)
        + `</span>${under ? `<span class="ver-d">${esc(under)}</span>` : ""}</span>`
        + (v.steps ? `<button class="ver-c" tabindex="-1" data-a="fold" aria-label="${on ? "Replier" : "Voir"} les ${parts}" data-tooltip="${on ? "Replier" : `Ses ${v.steps} ${parts}, ${v.kind === "dehors" ? "un à un" : "une à une"}`}">${icon(on ? "down" : "right", 14)}</button>` : "")
        + "</div>";
    }
    function stepHtml(v: DocxVersion, s: DocxStep, key: string, o: Place): string {
      const d = local(s.at), g = gist(s), quote = g.gone ? `<s>${esc(g.quote)}</s>` : esc(g.quote);
      const hue = v.hands.length > 1 ? hueOf(s) : "";
      return `<div class="ver-p${o.last ? " fin" : ""}" role="treeitem" aria-level="2" data-k="${esc(key)}"${hue ? ` style="--who:${hue}"` : ""}>`
        + (naming?.key === key ? field(naming.had)
          : `${d ? time(s.at, o.near ? clock(d) : `${nth(d)} ${SHORT[d.getMonth()]}, ${clock(d)}`) : ""}<span>${[esc(g.lead), quote && `« ${quote} »`].filter(Boolean).join(" ")}</span>`)
        + "</div>";
    }
    /** Redessine la liste ; ce qui n'a pas changé garde son élément, donc le clavier et le clic en cours. */
    function render() {
      const had = inList(), mold = document.createElement("template");
      const next: typeof drawn = new Map();
      entries = new Map();
      const add = (key: string, html: string, entry?: Entry) => {
        const old = drawn.get(key);
        if (old?.html === html) next.set(key, old);
        else { mold.innerHTML = html; next.set(key, { html, el: mold.content.firstElementChild as HTMLElement }); }
        if (entry) entries.set(key, entry);
      };
      add(NOW, `<div class="ver-r now un fin" role="treeitem" aria-level="1" data-k="${NOW}"><span class="ver-g"><i></i></span><span class="ver-x"><span class="ver-t">${naming?.key === NOW ? field(naming.had) : "<b>Maintenant</b>"}</span></span></div>`, { v: null });
      for (const s of sections(rows)) {
        add(`jour ${s.label}`, `<div class="ver-j" role="presentation">${esc(s.label)}</div>`);
        s.rows.forEach((v, i) => {
          const key = keyOf(v), steps = opened.get(key)?.steps || [], last = i === s.rows.length - 1;
          add(key, versionHtml(v, key, { near: s.near, first: i === 0, last: last && !steps.length }), { v });
          steps.forEach((p, k) => {
            const own = `${key} ${mark(p)}`;
            add(own, stepHtml(v, p, own, { near: s.near, first: false, last: last && k === steps.length - 1 }), { v, s: p });
          });
        });
      }
      for (const [key, old] of drawn) if (next.get(key) !== old) old.el.remove();
      let at = tree.firstElementChild;
      for (const { el } of next.values()) if (el === at) at = at.nextElementSibling; else tree.insertBefore(el, at);
      drawn = next;
      const html = failed ? `<p>${esc(failed)}</p>`
        : !known ? '<p class="wait">Lecture des versions…</p>'
        : more ? `<button class="btn q" data-a="more">${many(more, "version plus ancienne", "versions plus anciennes")}</button>`
        : rows.length < 2 ? "<p>Les versions s’ajoutent ici à mesure que tu travailles. Rien ne s’efface.</p>" : "";
      if (html !== endHtml) end.innerHTML = endHtml = html;
      settle();
      const input = tree.querySelector<HTMLInputElement>(".ver-n");
      if (input) { if (document.activeElement !== input) { input.focus({ preventScroll: true }); input.select(); } }
      else if (had && !inList()) itemOf(cursor)?.focus({ preventScroll: true });
    }
    /** Dit ce qui est choisi, sans refaire la liste. */
    function settle() {
      const on = place();
      if (!entries.has(cursor)) cursor = entries.has(on) ? on : NOW;
      for (const el of items()) {
        const key = el.dataset.k!;
        el.classList.toggle("sel", key === on);
        el.setAttribute("aria-selected", String(key === on));
        el.tabIndex = key === cursor ? 0 : -1;
      }
      const tip = !sel ? "Nommer le document tel qu’il est" : nameOf(sel) ? "Renommer cette version" : "Nommer cette version";
      nameBtn.dataset.tooltip = tip;
      nameBtn.setAttribute("aria-label", tip);
    }
    /** Le nom d'une rangée ; sans version : celui du document tel qu'il est. */
    function nameOf({ v, s }: Entry): string {
      const at = v || (rows[0]?.current ? rows[0] : null);
      return at && (!s || mark(s) === mark(at)) ? at.name : "";
    }
    /** Où est maintenant ce qu'on regarde : une version a pu grandir, ou se couper en deux (un nom). */
    function follow() {
      if (!sel) return;
      const { key, state } = sel;
      const same = Array.from(entries).filter(([, { v, s }]) => v && mark(s || v) === mark(state));
      const hit = same.find(([k]) => k === key) || same.find(([, e]) => !e.s) || same[0];
      if (hit) sel = { key: hit[0], v: hit[1].v!, s: hit[1].s, state };
    }

    async function refresh(): Promise<void> {
      const turn = ++listTurn;
      try {
        const r = await host.list(limit);
        if (turn !== listTurn) return;
        ({ rows, more } = r);
        known = r.revision;
        failed = "";
      } catch (e) {
        if (turn !== listTurn) return;
        failed = `Les versions ne se lisent pas : ${(e as Error).message}`;
      }
      // Une version dépliée a pu recevoir d'autres retouches.
      await Promise.all(Array.from(opened, async ([key, had]) => {
        const v = rows.find((x) => keyOf(x) === key);
        if (!v?.steps) opened.delete(key);
        else if (had.of !== mark(v)) opened.set(key, { of: mark(v), steps: await host.steps(v).catch(() => had.steps) });
      }));
      if (turn !== listTurn || naming) return;
      render();
      follow();
      settle();
      drawBar();
    }

    async function unfold(key: string, on = !opened.has(key)): Promise<void> {
      const v = entries.get(key)?.v;
      if (!v?.steps || on === opened.has(key)) return;
      if (on) {
        try { opened.set(key, { of: mark(v), steps: await host.steps(v) }); } catch (e) { host.tell((e as Error).message, true); return; }
      } else {
        opened.delete(key);
        if (cursor.startsWith(`${key} `)) cursor = key;
      }
      render();
    }

    // ----------------------------------------------------- l'aperçu
    /** Regarde une version, une retouche, ou le document. */
    function pick(key: string, pass = 0) {
      const e = entries.get(key);
      if (!e) return;
      clearTimeout(passTimer);
      cursor = key;
      if (!e.v) { back("here"); return; }
      const { rev, at } = e.s || e.v;
      // Un double clic, ou la rangée ouverte : elle est déjà là, ou en route.
      const again = sel?.key === key && asked === mark({ rev, at });
      sel = { key, v: e.v, s: e.s, state: { rev, at } };
      settle();
      if (again) return;
      if (pass) passTimer = window.setTimeout(() => void look(), pass); else void look();
    }
    /** Demande ce qui est choisi ; la dernière demande gagne. */
    async function look() {
      const turn = ++showTurn, now = sel;
      if (!now) return;
      asked = mark(now.state);
      shown = null;
      drawBar();
      try {
        const got = await host.show(now.state, mode, !!now.s);
        if (turn !== showTurn || got === null) return;
        shown = got;
        drawBar();
      } catch (e) {
        if (turn !== showTurn) return;
        host.tell(`Cette version ne s’ouvre pas : ${(e as Error).message}`, true);
        back("here");
      }
    }
    /** Plus rien à regarder ici : le document revient, ou il vient de changer.
     *  Le clavier, s'il est dans la liste, va à sa rangée. */
    function forget() {
      clearTimeout(passTimer);
      showTurn++;
      sel = shown = null;
      asked = "";
      cursor = NOW;
      if (inList()) itemOf(NOW)?.focus({ preventScroll: true });
      settle();
      drawBar();
    }
    /** Revient au document. */
    function back(to: DocxReturn) {
      forget();
      host.leave(to);
    }

    // -------------------------------------------------------- la barre
    function drawBar() {
      bar.hidden = !sel;
      if (!sel) return;
      const { v, s, state } = sel;
      // Un enregistrement de Word se décrit comme sa version, avec ce qu'il porte, lui.
      const one = s?.kind === "dehors" ? { ...v, steps: 0, changes: s.changes || 0, comments: s.comments || 0 } : v;
      const g = s && one === v && gist(s);
      const said = g ? [people([{ source: s.source, author: s.author || "" }]), [small(g.lead), g.quote && `« ${g.quote} »`].filter(Boolean).join(" ")].join(", ")
        : [origin(one, host.me(), isFirst(v)), small(facts(one))].filter(Boolean).join(", ");
      const name = nameOf(sel), show = shown || mode, there = isCurrent(state);
      const html = `<div class="bar"><button class="ib" data-a="back" aria-label="Revenir au document" data-tooltip="Revenir au document (Échap)">${icon("back")}</button>
        <h1>${esc(name || dated(state.at))}</h1><span class="qui"><i></i><span>${esc(name ? `${dated(state.at)} · ${said}` : said)}</span></span><span class="sp"></span>
        <button class="btn q" data-a="copy" aria-label="Ouvrir une copie" data-tooltip="Ouvrir cette version dans un autre fichier, à côté du document">${icon("copy", 15)}<span>Ouvrir une copie</span></button>
        <button class="btn" data-a="restore"${busy || there ? " disabled" : ""} aria-label="Restaurer cette version" data-tooltip="${there ? "Le document est déjà dans cet état" : `Remettre le document dans cet état. Rien n’est perdu, ${keys("⌘Z")} annule.`}">Restaurer<span>&nbsp;cette version</span></button></div>
        <div class="bar bar2"><button class="dd" data-a="show" aria-haspopup="menu" aria-label="Montrer : ${small(SHOW[show].long)}" data-tooltip="Ce que montre la page"><span>${SHOW[show].short}</span>${icon("down", 12)}</button><span class="vs"></span>
        <button class="ib" data-a="prev" aria-label="Changement précédent" data-tooltip="Changement précédent (${keys("⌥⌘↑")})">${icon("up")}</button><span class="cnt" role="status"></span><button class="ib" data-a="next" aria-label="Changement suivant" data-tooltip="Changement suivant (${keys("⌥⌘↓")})">${icon("down")}</button></div>`;
      bar.style.setProperty("--who", hueOf(s || v.hands[0] || {}));
      if (html !== barHtml) {
        const focus = bar.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.a : "";
        bar.innerHTML = barHtml = html;
        if (focus) bar.querySelector<HTMLElement>(`[data-a="${focus}"]`)?.focus();
      }
      count(...counted);
    }
    /** Le changement où l'on est (−1 : aucun), et combien il y en a. */
    function count(at: number, of: number) {
      counted = [at, of];
      const el = bar.querySelector<HTMLElement>(".cnt");
      if (!el) return;
      const html = !shown ? "…" : of ? `<b>${at < 0 ? "–" : at + 1}</b> / ${of.toLocaleString("fr-CA")}` : shown === "whole" ? "Aucun suivi" : "Texte inchangé";
      if (el.innerHTML !== html) el.innerHTML = html;
      for (const a of ["prev", "next"]) bar.querySelector<HTMLButtonElement>(`[data-a="${a}"]`)!.disabled = !shown || !of;
    }
    function choose(trigger: HTMLElement, { v, s, state }: Picked) {
      host.menu(trigger, (Object.keys(SHOW) as DocxShow[]).map((k) => ({
        label: SHOW[k].long,
        on: (shown || mode) === k,
        // Rien avant la première version, rien depuis la dernière.
        disabled: k === "changes" ? !s && !v.from : k === "since" && isCurrent(state),
        run: () => { mode = k; void look(); },
      })));
    }
    async function restore({ state }: Picked) {
      if (busy) return;
      busy = true;
      drawBar();
      const done = await host.restore(state).catch(() => false);
      busy = false;
      if (done) { forget(); await refresh(); } else drawBar();
    }

    // ---------------------------------------------------------- nommer
    function startNaming(key: string, e = entries.get(key)) {
      const at = e && (e.s || e.v);
      if (!e || naming) return;
      naming = { key, state: at ? { rev: at.rev, at: at.at } : null, had: nameOf(e) };
      render();
      itemOf(key)?.scrollIntoView({ block: "nearest" });
    }
    /** `value` null : on garde le nom d'avant. */
    async function endNaming(value: string | null) {
      const n = naming;
      if (!n) return;
      naming = null;
      const name = (value ?? n.had).replace(/\s+/g, " ").trim();
      render();
      itemOf(n.key)?.focus({ preventScroll: true });
      if (name === n.had) return;
      try { await host.name(n.state, name); } catch (e) { host.tell(`Nom non enregistré : ${(e as Error).message}`, true); }
      await refresh();
    }

    // ---------------------------------------------------------- gestes
    const act = (t: EventTarget | null) => (t as Element | null)?.closest<HTMLElement>("[data-a]") || null;
    const rowOf = (t: EventTarget | null) => (t as Element | null)?.closest<HTMLElement>('[role="treeitem"]')?.dataset.k || "";
    const isField = (t: EventTarget | null): t is HTMLInputElement => !!(t as Element | null)?.classList.contains("ver-n");
    panel.addEventListener("click", (e) => {
      const a = act(e.target)?.dataset.a, key = rowOf(e.target);
      if (a === "close") host.close();
      else if (a === "name") startNaming(place(), sel || undefined);
      else if (a === "more") { limit += PAGE; void refresh(); }
      else if (a === "fold") void unfold(key);
      else if (key && !isField(e.target)) pick(key);
    });
    tree.addEventListener("dblclick", (e) => {
      const key = (e.target as Element).closest(".ver-t") ? rowOf(e.target) : "";
      if (key && key !== NOW) startNaming(key);
    });
    tree.addEventListener("focusin", (e) => { const key = rowOf(e.target); if (key !== cursor && entries.has(key)) { cursor = key; settle(); } });
    // Cliquer ailleurs garde ce qui est écrit ; une fenêtre qui passe derrière ne finit pas la saisie.
    tree.addEventListener("focusout", (e) => { if (isField(e.target) && e.target.isConnected && document.hasFocus()) void endNaming(e.target.value); });
    tree.addEventListener("keydown", (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
      if (isField(e.target)) {
        e.stopPropagation();
        if (e.key === "Enter" || e.key === "Escape") { e.preventDefault(); void endNaming(e.key === "Enter" ? e.target.value : null); }
        return;
      }
      const key = rowOf(e.target), entry = entries.get(key);
      if (!entry) return;
      const all = items(), k = all.findIndex((el) => el.dataset.k === key);
      const go = (to: HTMLElement | undefined) => {
        if (!to || to === all[k]) return;
        pick(to.dataset.k!, PASS_MS);
        to.focus({ preventScroll: true });
        to.scrollIntoView({ block: "nearest" });
      };
      if (e.key === "ArrowDown") go(all[k + 1]);
      else if (e.key === "ArrowUp") go(all[k - 1]);
      else if (e.key === "Home") go(all[0]);
      else if (e.key === "End") go(all[all.length - 1]);
      else if (e.key === "ArrowRight" && entry.v && !entry.s) { if (opened.has(key)) go(all[k + 1]); else void unfold(key, true); }
      else if (e.key === "ArrowLeft" && entry.v) { if (entry.s) go(itemOf(keyOf(entry.v))); else void unfold(key, false); }
      else if (e.key === "Enter" || e.key === " ") pick(key);
      else return;
      e.preventDefault();
      e.stopPropagation();
    });
    // Les boutons ne prennent pas le clavier : la liste, ou la page, le garde.
    // Pendant qu'on nomme, ils le prennent : la saisie finit.
    for (const el of [panel, bar]) el.addEventListener("mousedown", (e) => { if (act(e.target) && !naming) e.preventDefault(); });
    bar.addEventListener("click", (e) => {
      const b = act(e.target), a = b?.dataset.a;
      if (!sel || !b) return;
      if (a === "back") back("type");
      else if (a === "prev" || a === "next") host.walk(a === "next" ? 1 : -1);
      else if (a === "show") choose(b, sel);
      else if (a === "copy") void host.copy(sel.state);
      else if (a === "restore") void restore(sel);
    });

    return {
      /** Le panneau s'ouvre ; `focus` : le clavier y entre. */
      open(focus: boolean) {
        render();
        if (focus) itemOf(cursor)?.focus({ preventScroll: true });
        return refresh();
      },
      /** Le panneau se ferme : il oublie ce qu'on y regardait. */
      closed() {
        listTurn++;
        naming = null;
        mode = "changes";
        limit = PAGE;
        opened.clear();
        forget();
      },
      /** Le document est enregistré à cette révision : la liste vaut-elle encore ? */
      saved(revision: string) {
        if (!known || revision === known) return;
        known = revision;
        void refresh();
      },
      count,
      /** Échap, une chose à la fois ; vrai s'il y avait quelque chose à fermer. */
      escape(): boolean {
        if (sel) back(inList() ? "back" : "type");
        else if (panel.contains(document.activeElement)) host.close();
        else return false;
        return true;
      },
    };
  }

  return { create, sections, origin, facts, gist, dated, spoken, same };
}
export type DocxVersionsApi = ReturnType<typeof createDocxVersionsApi>;
export type DocxVersionsPanel = ReturnType<DocxVersionsApi["create"]>;
