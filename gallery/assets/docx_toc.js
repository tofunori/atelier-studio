// Generated from gallery/src/browser/docx_toc.ts; edit the TypeScript source.
// Table des matières d'un document Word, et listes des figures et des tableaux, à
// l'écran.
//
// Le moteur écrit leurs lignes (toc.rs) : une par titre ou par légende, qui suit
// d'elle-même le geste qui la change. Il ne sait rien des pages : c'est ici qu'on
// lit où tombe chaque titre, une fois le document posé, et qu'on le lui dit. Ce
// module montre aussi la ligne sous la main, et ce que règle le clic droit.
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.AtelierDocxToc = api;
})(typeof globalThis !== "undefined" ? globalThis : this, createDocxTocApi);

/** Une table du document (`Para.toc` en donne le rang). `levels` : le dernier
 *  niveau de titre qu'elle montre ; `ours` : elle suit les titres d'elle-même ;
 *  `word` : réglée comme seul Word sait la suivre. */

/** Une ligne : le signet de ce qu'elle nomme, le caractère où commencent ses mots,
 *  et la page écrite au bout. */

/** Des lignes ajoutées (ou retirées, `by` négatif) devant le paragraphe de rang `from`. */





/** Rangée d'un menu commun (docx_studio.ts, `Item`). */

/** Ce que le module demande à l'éditeur. */



































function createDocxTocApi() {
  "use strict";
  const live = (s     ) => s.rev !== "del" && s.rev !== "moveFrom";
  const len = (s        ) => Array.from(s).length;

  // ---- ce que dit une table
  /** La ligne que dit un paragraphe ; `null` : le titre de la table, ou autre chose. */
  function lineOf(p       )                     {
    if (!p || p.toc === undefined) return null;
    const own = p.segments.filter((s) => live(s) && s.kind === "field" && s.label === "toc" && s.link?.startsWith("#"));
    if (!own.length) return null;
    const said = own.map((s) => s.text).join(""), end = said.lastIndexOf("\t"), page = said.slice(end + 1).trim();
    // Devant la dernière tabulation, une autre sépare le numéro du titre.
    const lead = end > 0 ? said.lastIndexOf("\t", end - 1) + 1 : 0;
    return { name: own[0].link .slice(1), at: len(p.text.slice(0, p.text.indexOf(said)) + said.slice(0, lead)), ...(end >= 0 ? { page } : {}) };
  }
  /** Du premier au dernier paragraphe de la table de rang `k` ; `null` : elle n'y est plus. */
  function spanOf(m       , k        )                          {
    const first = m.paragraphs.findIndex((p) => p.toc === k);
    if (first < 0) return null;
    let last = first;
    while (m.paragraphs[last + 1]?.toc === k) last++;
    return [first, last];
  }
  /** La table où tient tout ce qui va du paragraphe `a` au paragraphe `b` ; −1 : aucune. */
  function holding(m       , a        , b = a)         {
    const k = m.paragraphs[a]?.toc;
    return k !== undefined && k === m.paragraphs[b]?.toc ? k : -1;
  }
  /** Les renvois « page 3 » que nous tenons à jour (`crossref.rs`, `turns`). */
  const turning = (p      ) => p.segments.filter((s) => s.turns && live(s));
  /** Les pages qui ne sont plus celles que montrent nos tables, la table `asked`, et nos renvois. */
  function stale(m       , homes                     , page                         , asked = -1)                         {
    const out                         = {};
    for (const p of m.paragraphs) {
      for (const s of turning(p)) {
        const at = homes.get(s.refers .toLowerCase()), n = at === undefined ? "" : page(at);
        if (n && n !== s.text) out[s.refers ] = n;
      }
      if (p.toc === undefined || !(m.tocs?.[p.toc]?.ours || p.toc === asked)) continue;
      const line = lineOf(p), at = line ? homes.get(line.name.toLowerCase()) : undefined;
      if (line?.page === undefined || at === undefined) continue;
      const n = page(at);
      if (n && n !== line.page) out[line.name] = n;
    }
    return out;
  }
  /** Où va le rang `idx`, une fois ces lignes ajoutées et retirées, l'une après l'autre. */
  const shifted = (idx        , moved                          = []) => moved.reduce((k, s) => (k >= s.from ? k + s.by : k), idx);

  // ---- à l'écran
  /** Le blanc autour d'une teinte : à gauche, à droite, dessus, dessous. */
  const PAD = { x: 6, right: 6, top: 3, bottom: 3 };


  function mount(host         ) {
    const { paper, scroller } = host;
    const layer = document.createElement("div");
    layer.id = "tocui";
    layer.setAttribute("aria-hidden", "true");
    scroller.append(layer);
    const tip = document.createElement("div");
    tip.className = "toctip";
    tip.setAttribute("role", "tooltip");
    tip.append("Aller au titre", Object.assign(document.createElement("b"), { textContent: host.follow }));
    document.body.append(tip);

    /** Le cadre des mots d'une ligne, du numéro à la page. */
    function boxOf(idx        )             {
      const el = host.node(idx);
      if (!el || !host.awake(el)) return null;
      const r = document.createRange();
      r.selectNodeContents(el);
      const b = r.getBoundingClientRect();
      return b.width ? { left: b.left, top: b.top, right: b.right, bottom: b.bottom } : null;
    }
    /** Teinte ces cadres. Les lignes d'une même feuille n'en font qu'un. */
    function tint(boxes       ) {
      const own        = [];
      for (const b of boxes) {
        const last = own[own.length - 1];
        if (last && b.top - last.bottom < 2 * (b.bottom - b.top)) Object.assign(last, { left: Math.min(last.left, b.left), right: Math.max(last.right, b.right), bottom: b.bottom });
        else own.push({ ...b });
      }
      const o = scroller.getBoundingClientRect();
      layer.replaceChildren(...own.map((b) => {
        const i = document.createElement("i");
        i.style.cssText = `left:${b.left - o.left + scroller.scrollLeft - PAD.x}px;top:${b.top - o.top + scroller.scrollTop - PAD.top}px;width:${b.right - b.left + PAD.x + PAD.right}px;height:${b.bottom - b.top + PAD.top + PAD.bottom}px`;
        return i;
      }));
      layer.classList.toggle("on", own.length > 0);
    }

    // ---- la ligne sous la main
    /** Son rang, et l'attente avant de dire comment la suivre. */
    let over = -1, timer = 0;
    /** Une table entière est teintée : son menu est ouvert. */
    let held = false;
    function hide() {
      clearTimeout(timer);
      over = -1;
      tip.classList.remove("show");
      if (!held) layer.classList.remove("on");
    }
    function tell(idx        ) {
      const el = host.node(idx), line = lineOf(host.model()?.paragraphs[idx]), b = boxOf(idx);
      if (!el || !line || !b) return;
      // Sous le premier mot du titre, passé son numéro.
      const chips = Array.from(el.querySelectorAll             ("[data-off]")), first = chips.find((c) => Number(c.dataset.off) + Number(c.dataset.len) > line.at);
      const x = first ? first.getBoundingClientRect().left : b.left;
      tip.style.left = `${Math.round(Math.max(8, Math.min(innerWidth - tip.offsetWidth - 8, x)))}px`;
      const below = b.bottom + PAD.bottom + 6;
      tip.style.top = `${Math.round(below + tip.offsetHeight <= innerHeight - 8 ? below : b.top - PAD.top - 6 - tip.offsetHeight)}px`;
      tip.classList.add("show");
    }
    paper.addEventListener("mousemove", (e) => {
      const m = host.model(), el = e.buttons || held || host.busy() || !m?.tocs?.length ? null : (e.target           ).closest?.             (".d-p[data-idx]");
      const idx = el ? Number(el.dataset.idx) : -1, on = idx >= 0 && lineOf(m .paragraphs[idx]) ? idx : -1;
      if (on === over) return;
      hide();
      const b = on >= 0 && boxOf(on);
      if (!b) return;
      over = on;
      tint([b]);
      timer = window.setTimeout(() => { if (over === on) tell(on); }, 350);
    }, { passive: true });
    paper.addEventListener("mouseleave", hide);
    for (const k of ["mousedown", "keydown"]         ) window.addEventListener(k, (e) => { if (!["Meta", "Control"].includes((e                 ).key)) hide(); }, { capture: true, passive: true });
    window.addEventListener("scroll", hide, { capture: true, passive: true });

    // ---- le menu du clic droit
    /** Teinte la table de rang `k` jusqu'à `drop`. */
    function hold(k        ) {
      hide();
      const m = host.model() , span = spanOf(m, k);
      if (!span) return;
      const boxes        = [];
      for (let i = span[0]; i <= span[1]; i++) { const b = lineOf(m.paragraphs[i]) && boxOf(i); if (b) boxes.push(b); }
      held = boxes.length > 0;
      tint(boxes);
    }
    function drop() {
      if (!held) return;
      held = false;
      layer.classList.remove("on");
    }
    /** Refait la table où est le paragraphe `at`. */
    function update(at              , levels         ) {
      host.structural(async () => {
        const paragraph = host.ref(at());
        if (await host.send({ op: "update_toc", paragraph, ...(levels ? { levels } : {}) })) due(at);
      });
    }
    function remove(at              ) {
      host.structural(async () => { await host.send({ op: "delete_toc", paragraph: host.ref(at()) }, true); });
    }
    /** Ce qu'on fait de la table de rang `k` ; `title` : le curseur est dans son titre. */
    function items(k        , title         )         {
      const m = host.model() , t = m.tocs [k], [first, last] = spanOf(m, k) , at = host.track(first);
      const name = t.of === "contents" ? "la table" : "la liste";
      const pick = (row             ) => {
        row.classList.add("toc-lv");
        const said = document.createElement("span"), seg = document.createElement("span");
        said.textContent = "Niveaux";
        seg.className = "porte";
        seg.setAttribute("role", "radiogroup");
        seg.setAttribute("aria-label", "Niveaux de titres à montrer");
        for (const n of [1, 2, 3]) {
          const b = document.createElement("button"), on = Math.min(t.levels ?? 3, 3) === n;
          b.type = "button";
          b.className = "mi porte-b";
          b.textContent = String(n);
          b.setAttribute("role", "radio");
          b.setAttribute("aria-checked", String(on));
          b.setAttribute("aria-label", n > 1 ? `Titres 1 à ${n}` : "Titres 1 seulement");
          b.addEventListener("mousedown", (e) => e.preventDefault());
          b.addEventListener("click", () => { host.closeMenu(); if ((t.levels ?? 3) !== n) update(at, n); });
          seg.append(b);
        }
        row.replaceChildren(said, seg);
      };
      const copy = () => host.copy(at(), at() + last - first);
      return [
        { label: `Mettre à jour ${name}`, icon: host.icon("again", 14), disabled: !!t.word, run: () => update(at) },
        ...(t.of === "contents" && !t.word ? [{ label: "Niveaux", row: [], make: pick }] : []),
        { label: `Retirer ${name}`, icon: host.icon("trash", 14), run: () => remove(at) },
        { label: "", sep: true },
        { label: "Couper", key: "⌘X", run: () => { if (copy()) remove(at); } },
        { label: "Copier", key: "⌘C", run: copy },
        // Son titre s'écrit comme le reste ; ses lignes, non.
        { label: "Coller", key: "⌘V", disabled: !title, run: () => host.paste() },
      ];
    }

    // ---- les pages
    /** Des pages sont à relire ; `asked` : où est la table qu'on vient de demander. */
    let wanted = false, asked                        = null, since = 0, wait = 0;
    /** Le temps qu'un document finisse de se poser, au-delà duquel on y renonce. */
    const PATIENCE = 60_000;
    /** On vient de retoucher le document : dès qu'il est posé, ses tables disent ses pages. */
    function due(table               ) {
      const m = host.model();
      if (!m?.tocs?.length && !m?.paragraphs.some((p) => turning(p).length)) return;
      if (table) asked = table;
      wanted = true;
      since = performance.now();
      clearTimeout(wait);
      wait = window.setTimeout(look, 300);
    }
    /** Ce qu'on attendait n'a plus lieu d'être : un geste défait, un document relu. */
    function forget() {
      wanted = false;
      asked = null;
      clearTimeout(wait);
    }
    function look() {
      const m = host.model();
      if (!wanted || !m) return;
      if (!host.settled()) {
        if (performance.now() - since < PATIENCE) wait = window.setTimeout(look, 120); else forget();
        return;
      }
      const at = asked ? asked() : -1, k = at >= 0 ? holding(m, at) : -1, pages = stale(m, host.homes(m), host.page, k);
      forget();
      if (Object.keys(pages).length) void host.turn({ op: "toc_pages", ...(k >= 0 ? { paragraph: host.ref(at) } : {}), pages });
    }

    return { hide, hold, drop, items, due, forget };
  }

  return { lineOf, spanOf, holding, stale, shifted, mount };
}
