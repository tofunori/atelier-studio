// Generated from gallery/src/browser/docx_captions.ts; edit the TypeScript source.
// Légendes et renvois d'un document Word, à l'écran.
//
// Une légende nomme une figure, un tableau, une équation ; un renvoi la cite
// ailleurs dans le texte, et garde son numéro. Le moteur tient les numéros et
// dit de chaque légende comment elle se cite (`Para.legend`). Ce module en fait
// ce qu'on voit : le menu d'un numéro, la liste où choisir ce qu'on cite, la
// carte au survol d'un renvoi, et la teinte d'un numéro qui vient de changer.
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.AtelierDocxCaptions = api;
})(typeof globalThis !== "undefined" ? globalThis : this, createDocxCaptionsApi);

/** Ce qu'écrit un renvoi, sous chacune de ses formes. */








/** Une de ces formes, au nom que le moteur lui donne ; les deux autres disent où
 *  est ce qu'on cite : « page 3 », « ci-dessus ». */

/** Ce qui suit le numéro d'une légende : « : », « . », une tabulation, une espace. */

/** L'allure commune des légendes : celle de Word, ou celle qu'avait le document ;
 *  `chapter` : ce qui sépare le numéro du chapitre du leur, s'ils en portent un. */

/** Où en sont celles du document. `chapters` : ses chapitres ont un numéro à leur
 *  donner ; `template` : ce que met après le numéro le gabarit qu'il a. */

/** Légende d'une figure, d'un tableau, d'une équation : son mot, le numéro
 *  écrit au caractère `at`, et le caractère où commence ce qu'elle dit.
 *  `auto` : Word tient le numéro ; sinon il est tapé. */



/** Les mots des légendes, dans la langue du document. */

/** De quel côté de ce qu'elle nomme se tient une légende. */

/** Ce que nomme une légende : un paragraphe d'à côté (celui d'une image, un de
 *  ceux d'un tableau), ou, sans `side`, sa propre ligne. */

/** Une légende du document ; `at` : le rang de son paragraphe. */

/** Les numéros tapés à la main que le document compte désormais. */











/** Rangée d'un menu commun (docx_studio.ts, `Item`). */

/** Ce que le module demande à l'éditeur. */









































function createDocxCaptionsApi() {
  "use strict";
  const live = (s     ) => s.rev !== "del" && s.rev !== "moveFrom";
  const len = (s        ) => Array.from(s).length;
  const slice = (s        , from        , to         ) => Array.from(s).slice(from, to).join("");
  const imageIn = (p       ) => p?.segments.find((s) => s.media && live(s));
  const mathIn = (p       ) => p?.segments.find((s) => s.latex !== undefined && live(s));
  const sameTable = (p       , q       ) => !!p?.cell && !!q?.cell && p.cell[0] === q.cell[0] && (p.story || "") === (q.story || "");
  const sameRow = (p       , q       ) => sameTable(p, q) && p .cell [1] === q .cell [1];

  // ---- ce que nomme une légende
  /** `null` : ce qu'elle nomme n'est pas à côté d'elle. */
  function named(m       , k        )                   {
    const P = m.paragraphs, p = P[k], l = p?.legend;
    if (!l) return null;
    if (l.kind === "equation") {
      if (mathIn(p)) return { at: k };
      // Le numéro dans sa propre cellule : l'équation est sur la même rangée.
      for (const step of [-1, 1]) for (let q = k + step; sameRow(P[q], p); q += step) if (mathIn(P[q])) return { at: q };
      return null;
    }
    if (imageIn(p)) return { at: k };
    for (const [at, side] of [[k + 1, "above"], [k - 1, "below"]]         ) {
      const q = P[at];
      if (!q || (q.story || "") !== (p.story || "")) continue;
      if (q.figure?.caption === p.id) return { at, side };
      if (q.cell && !sameTable(q, p) && m.tables?.[q.cell[0]]?.caption === side) return { at, side };
    }
    return null;
  }
  /** Du premier au dernier paragraphe d'une légende et de ce qu'elle nomme. */
  function spanOf(m       , k        )                   {
    const P = m.paragraphs, at = named(m, k)?.at ?? k;
    let first = Math.min(k, at), last = Math.max(k, at);
    if (!sameTable(P[at], P[k])) {
      while (sameTable(P[first - 1], P[at])) first--;
      while (sameTable(P[last + 1], P[at])) last++;
    }
    return [first, last];
  }

  /** L'image ou le tableau du paragraphe `k` a déjà une légende. */
  function captioned(m       , k        )          {
    const p = m.paragraphs[k];
    return !!p.legend || !!(p.cell && m.tables?.[p.cell[0]]?.caption) || [k - 1, k + 1].some((q) => named(m, q)?.at === k);
  }

  // ---- les légendes du document
  const lists = new WeakMap                      ();
  /** Celles du corps, dans l'ordre, avec ce qu'elles disent. */
  function list(m       )                {
    let out = lists.get(m);
    if (!out) {
      out = m.paragraphs.flatMap((p, at) => (p.legend && !p.no_read && !p.story
        ? [{ at, legend: p.legend, words: slice(p.text, p.legend.text).replace(/[\s\uFFFC]+/g, " ").trim() }] : []));
      lists.set(m, out);
    }
    return out;
  }
  /** La plus proche du paragraphe `at` ; à égale distance, celle qui le suit. */
  function near(all                        , at        )         {
    let best = -1, far = Infinity;
    all.forEach((c, k) => { const d = Math.abs(c.at - at); if (d <= far) { far = d; best = k; } });
    return best;
  }

  // ---- le numéro d'une équation
  const isTag = (l             ) => l?.kind === "equation" && !l.label;
  /** Celui que porte déjà la ligne du paragraphe `k`, ou sa rangée dans un tableau ; vide : aucun. */
  function tagAt(m       , k        )         {
    const P = m.paragraphs, own = P.find((p, q) => (q === k || sameRow(p, P[k])) && isTag(p.legend));
    return own?.legend .cite.number || "";
  }
  /** Celui que prendrait une équation posée au paragraphe `k`, écrit comme celui d'avant, sinon d'après. */
  function nextTag(m       , k        )         {
    const all = list(m).filter((c) => isTag(c.legend)), before = all.filter((c) => c.at <= k).pop();
    const { number } = (before || all[0])?.legend.cite || { number: "(1)" };
    return before ? number.replace(/\d+(?=\D*$)/, (n) => String(Number(n) + 1)) : number;
  }

  // ---- les signets
  const homesOf = new WeakMap                            ();
  /** Où mène chaque signet cité, son nom en minuscules, comme Word les compare. */
  function homes(m       )                      {
    let out = homesOf.get(m);
    if (!out) {
      homesOf.set(m, (out = new Map([["_top", 0]])));
      m.paragraphs.forEach((p, k) => { for (const name of p.anchors || []) out .set(name.toLowerCase(), k); });
    }
    return out;
  }

  // ---- les numéros
  const COUNTED = new Set(["seq", "ref", "styleref"]);
  const counted = (s     ) => live(s) && (s.tag !== undefined || (s.kind === "field" && COUNTED.has(s.label || "")));
  /** Un numéro ne va pas plus loin (« Extended Data Fig. 12 »). */
  const LONG = 40;
  /** Les numéros que Word tient dans ce paragraphe, et leur morceau. */
  const tally = (p      ) => p.segments.flatMap((s, seg) => (counted(s) ? [{ seg, n: s.tag ?? s.text }] : []));
  /** Les morceaux de `now` dont le numéro n'est plus celui qu'il avait dans
   *  `was`, le même paragraphe avant le geste. S'il a gagné ou perdu des
   *  numéros, ils se lisent dans son texte d'alors, où ils pouvaient être tapés
   *  à la main : autour d'eux rien n'a changé, sinon aucun. Un renvoi qu'on
   *  vient d'ajouter n'en est pas un. */
  function recounted(was      , now      )           {
    const had = tally(was), has = tally(now);
    if (had.length === has.length) return has.filter((x, k) => x.n !== had[k].n).map((x) => x.seg);
    const pieces                                   = [], said = was.text;
    const words = (text        ) => {
      const last = pieces[pieces.length - 1];
      if (last && last.seg === undefined) last.text += text; else if (text) pieces.push({ text });
    };
    now.segments.forEach((s, seg) => {
      if (!live(s)) return;
      const n = s.tag ?? (counted(s) ? s.text : "");
      words(s.text.slice(0, s.text.length - n.length));
      if (n) pieces.push({ text: n, seg });
    });
    // Les mots fixes doivent tous tenir, dans l'ordre, même si un numéro
    // vient d'être ajouté. Jusqu'où chaque pièce peut-elle commencer ?
    const latest           = [];
    let end = said.length;
    latest[pieces.length] = end;
    for (let k = pieces.length - 1; k >= 0; k--) {
      const { text, seg } = pieces[k];
      if (seg === undefined) {
        if (end < text.length) return [];
        end = said.lastIndexOf(text, end - text.length);
        if (end < 0) return [];
      }
      latest[k] = end;
    }

    // Une étape par pièce. Si la suite échoue, on reprend au prochain
    // numéro possible, sans recopier les numéros déjà reconnus.
    const dead = new Set        ();
    const path                                                   = [{ at: 0, next: -1 }];
    while (path.length) {
      const k = path.length - 1, step = path[k], { at } = step;
      if (k === pieces.length) {
        if (at === said.length) return path.flatMap(({ changed }) => changed === undefined ? [] : [changed]);
        path.pop();
        continue;
      }
      const { text, seg } = pieces[k], here = k * (said.length + 1) + at;
      if (step.next < 0) {
        if (dead.has(here)) { path.pop(); continue; }
        step.next = at;
        // Toujours essayer d'abord le texte exact, quelle que soit sa longueur.
        if (at + text.length <= latest[k + 1] && said.startsWith(text, at)) {
          path.push({ at: at + text.length, next: -1 });
          continue;
        }
      }
      if (seg !== undefined) {
        // La pièce suivante doit commencer ici, même si c'est un autre numéro.
        const next = pieces[k + 1], limit = Math.min(at + LONG, latest[k + 1]);
        while (step.next <= limit && (next ? !said.startsWith(next.text, step.next) : step.next < said.length)) step.next++;
        if (step.next <= limit) {
          const to = step.next++;
          path.push({ at: to, next: -1, changed: to > at ? seg : undefined });
          continue;
        }
      }
      dead.add(here);
      path.pop();
    }
    return [];
  }
  /** Ce qu'était dans `was` le paragraphe d'un rang de `now` : le même paraId,
   *  que Word donne et d'autres logiciels non ; sinon celui qui touchait le même
   *  voisin, resté pareil. `root` : le paragraphe d'origine d'une copie décalée. */
  function older(was                 , now                 , root                       )                                  {
    const key = (p      ) => `${p.story || ""} ${p.para_id}`;
    const ids = new Map(was.map((p) => [key(p), p])), ranks = new Map(was.map((p, k) => [root(p), k]));
    const rank = (k        ) => now[k] && ranks.get(root(now[k]));
    return (k) => {
      if (now[k].para_id) return ids.get(key(now[k]));
      const up = rank(k - 1), down = rank(k + 1);
      return up !== undefined ? was[up + 1] : down !== undefined ? was[down - 1] : undefined;
    };
  }
  /** « 7 légendes et 12 renvois se numérotent maintenant tout seuls. » */
  function told({ captions, mentions }              )         {
    const many = (n        , one        ) => (n ? [`${n} ${one}${n > 1 ? "s" : ""}`] : []);
    const alone = mentions ? "tout seul" : "toute seule", more = captions + mentions > 1;
    return `${[...many(captions, "légende"), ...many(mentions, "renvoi")].join(" et ")} se numérote${more ? "nt" : ""} maintenant ${
      !more ? alone : mentions ? "tout seuls" : "toutes seules"}.`;
  }

  const KINDS                                 = [["figure", "Figures"], ["table", "Tableaux"], ["equation", "Équations"], ["other", "Autres"]];
  const FORMS             = ["full", "short", "number", "page", "above"];
  /** Ce que Word propose entre le numéro du chapitre et celui d'une légende. */
  const JOINTS = [".", "-", ":", "–", "—"];
  /** Un numéro et ce qui le suit, comme on les choisit : « Figure 2.1 : ». */
  function sample({ chapter, after }                                     , { figure, table }           )         {
    const end = { colon: table === "Tableau" ? "\u00a0:" : ":", dot: ".", tab: "\u00a0→", space: "" }[after];
    return `${figure}\u00a0${chapter ? `2${chapter}1` : "1"}${end}`;
  }
  /** Tout ce que peut écrire, au paragraphe `from`, un renvoi à cette légende ; `page` : la sienne, si on la connaît. */
  function ways(m       , { at, legend }             , from        , page        )                                    {
    // Une note n'est ni plus haut ni plus bas.
    const aside = at !== from && !m.paragraphs[from]?.story ? { above: at < from ? m.words .above : m.words .below } : {};
    return { ...legend.cite, ...(page ? { page: `page\u00a0${page}` } : {}), ...aside };
  }
  /** La forme qu'on a choisie la dernière fois. */
  const LAST = "docxRefForm";
  const LOST = "Ce que cite ce renvoi n'est plus dans le document.";

  function mount(host             ) {
    const { paper, esc, plain } = host;
    /** Le signet que cite un morceau de la page. */
    const nameOf = (el             ) => el.dataset.refers || (el.dataset.link || "#").slice(1).toLowerCase();
    /** Le paragraphe où il mène ; −1 : nulle part. */
    const homeOf = (el             ) => { const m = host.model(); return (m && homes(m).get(nameOf(el))) ?? -1; };
    /** Ce signet a disparu avec ce qu'il désignait. */
    const lost = (name        ) => { const m = host.model(); return !!m && !homes(m).has(name.toLowerCase()); };

    // ---- la liste où choisir ce qu'on cite
    let watch                              = null;
    /** Dessine en petit ce que nomme une légende : son image, son tableau, son équation. */
    function sketch(at        , box             ) {
      const m = host.model() , k = named(m, at)?.at ?? at, [first, last] = spanOf(m, at);
      const latex = mathIn(m.paragraphs[k])?.latex;
      if (m.paragraphs[at].legend .kind === "equation" && latex) { void host.math(box, latex).then(() => fit(box)); return true; }
      // Une planche de figures est un tableau : sa première image.
      for (let q = first; q <= last; q++) {
        const s = imageIn(m.paragraphs[q]);
        if (!s) continue;
        const img = document.createElement("img");
        Object.assign(img, { src: host.image(q, s), alt: "", decoding: "async" });
        box.replaceChildren(img);
        return true;
      }
      return false;
    }
    /** Réduit une équation à la place qu'elle a. */
    function fit(box             ) {
      const el = box.firstElementChild                      , r = el?.getBoundingClientRect();
      if (r?.width) el .style.zoom = String(Math.min(1, (box.clientWidth - 8) / r.width, (box.clientHeight - 8) / r.height));
    }
    /** Remplit la petite fenêtre « Renvoi… », ouverte depuis le paragraphe `from` ; `pick` pose celui qu'on choisit. */
    function choose(box             , from        , pick                                                    ) {
      const m = host.model() , all = list(m);
      if (!all.length) {
        box.innerHTML = `<div class="rf-none">Rien à citer : légende une figure ou un tableau d'abord.</div>`;
        box.tabIndex = -1;
        box.focus({ preventScroll: true });
        return;
      }
      box.innerHTML = `<label class="rf-q">${host.icon("search", 14)}<input type="text" role="combobox" aria-expanded="true" aria-controls="refList" aria-label="Chercher une figure, un tableau, une équation" placeholder="Chercher une figure, un tableau, une équation" autocomplete="off" spellcheck="false"></label>
        <div class="rf-l" id="refList" role="listbox" aria-label="Légendes du document"></div>
        <div class="rf-none" hidden>Rien ne correspond.</div>
        <div class="rf-f"><span>Écrire</span><span class="eq-seg" role="radiogroup" aria-label="Forme du renvoi"></span></div>`;
      const field = box.querySelector("input") , rows = box.querySelector             (".rf-l") , none = box.querySelector             (".rf-none") ;
      const foot = box.querySelector             (".rf-f") , seg = foot.querySelector             (".eq-seg") ;

      const drawn = all.map((c)      => {
        const el = document.createElement("button"), { cite, kind } = c.legend;
        Object.assign(el, { type: "button", className: "rf-r", tabIndex: -1, id: `ref${c.at}` });
        el.setAttribute("role", "option");
        el.innerHTML = `<span class="rf-v">${kind === "table" ? host.icon("table") : ""}</span><span class="rf-w"><b>${esc(cite.short && kind === "equation" ? cite.short : cite.full)}</b><span>${esc(c.words || `page ${host.page(c.at)}`)}</span></span>`;
        return { c, el, find: plain([cite.full, cite.short, cite.number, c.words, kind === "equation" ? m.paragraphs[c.at].text : ""].join(" ")) };
      });
      const heads = KINDS.map(([kind, label]) => {
        const own = drawn.filter((r) => r.c.legend.kind === kind), head = document.createElement("div");
        head.className = "mi-head";
        head.textContent = label;
        if (own.length) rows.append(head, ...own.map((r) => r.el));
        return { head, own };
      });
      // L'ordre qu'on lit, groupe par groupe.
      const order = heads.flatMap((h) => h.own);
      let shown = order, on = drawn[near(all, from)], form = "full"            ;
      try { form = (localStorage.getItem(LAST)            ) || form; } catch { /* la forme entière */ }
      // Une légende ne se dessine que lorsqu'on la voit.
      watch?.disconnect();
      watch = new IntersectionObserver((seen) => {
        for (const { target, isIntersecting } of seen) if (isIntersecting) {
          watch .unobserve(target);
          const r = order.find((x) => x.el === target) ;
          if (host.model() === m) sketch(r.c.at, r.el.querySelector             (".rf-v") );
        }
      }, { root: rows, rootMargin: "88px" });
      for (const r of order) watch.observe(r.el);

      const cite = () => ways(m, on.c, from, host.page(on.c.at));
      const formOf = ()           => (cite()[form] ? form : "full");
      function drawForms() {
        const held = seg.contains(document.activeElement);
        seg.innerHTML = FORMS.filter((f) => cite()[f]).map((f) => `<button type="button" role="radio" data-form="${f}" aria-checked="${f === formOf()}" tabindex="${f === formOf() ? 0 : -1}">${esc(cite()[f] )}</button>`).join("");
        if (held) seg.querySelector             ('[tabindex="0"]') .focus();
      }
      function mark(r     , scroll = true) {
        on.el.classList.remove("hl");
        on.el.removeAttribute("aria-selected");
        on = r;
        on.el.classList.add("hl");
        on.el.setAttribute("aria-selected", "true");
        field.setAttribute("aria-activedescendant", on.el.id);
        if (scroll) {
          // La première d'un groupe se montre avec son titre.
          const up = on.el.previousElementSibling;
          if (up?.classList.contains("mi-head")) up.scrollIntoView({ block: "nearest" });
          on.el.scrollIntoView({ block: "nearest" });
        }
        drawForms();
      }
      function say(f          ) {
        form = f;
        try { localStorage.setItem(LAST, f); } catch { /* le temps de cette fenêtre */ }
        drawForms();
      }
      const go = () => { if (shown.length) pick(on.c.at, formOf(), host.page(on.c.at)); };

      field.addEventListener("input", () => {
        const words = plain(field.value).split(/\s+/).filter(Boolean);
        shown = order.filter((r) => words.every((w) => r.find.includes(w)));
        for (const r of order) r.el.hidden = !shown.includes(r);
        for (const h of heads) h.head.hidden = !h.own.some((r) => !r.el.hidden);
        none.hidden = !!shown.length;
        rows.hidden = foot.hidden = !shown.length;
        // Celle dont on a tapé le numéro, sinon la plus proche d'où l'on écrit.
        const exact = shown.filter((r) => words.includes(plain(r.c.legend.number))), best = exact.length ? exact : shown;
        if (best.length) mark(best[near(best.map((r) => r.c), from)]);
      });
      field.addEventListener("keydown", (e) => {
        if (e.isComposing) return;
        const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
        if (step && shown.length) { e.preventDefault(); mark(shown[(shown.indexOf(on) + step + shown.length) % shown.length]); }
        else if (e.key === "Enter") go();
      });
      seg.addEventListener("keydown", (e) => {
        const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key], own = FORMS.filter((f) => cite()[f]);
        if (step) say(own[(own.indexOf(formOf()) + step + own.length) % own.length]);
        else if (e.key === "Enter") go();
        else return;
        e.preventDefault();
        e.stopPropagation();
      });
      seg.addEventListener("click", (e) => { const f = (e.target               ).closest             ("[data-form]")?.dataset.form; if (f) say(f            ); });
      const rowAt = (e       ) => order.find((r) => r.el === (e.target               ).closest(".rf-r"));
      rows.addEventListener("mousemove", (e) => { const r = rowAt(e); if (r && r !== on) mark(r, false); });
      rows.addEventListener("click", (e) => { const r = rowAt(e); if (r) { mark(r, false); go(); } });
      mark(on);
      field.focus({ preventScroll: true });
    }

    // ---- la carte au survol d'un renvoi, et ⌘ clic qui y mène
    const card = document.createElement("div");
    card.className = "refcard";
    card.setAttribute("role", "tooltip");
    document.body.append(card);
    /** Le renvoi sous le pointeur, et l'attente avant sa carte. */
    let over                     = null, timer = 0;
    function hide() {
      clearTimeout(timer);
      over?.classList.remove("on");
      over = null;
      card.classList.remove("show");
    }
    /** Le renvoi ou le lien du document sous le pointeur. « Fig. » et les
     *  parenthèses d'une équation sont du texte à côté du numéro : ils en sont. */
    function refAt(e            )                     {
      const el = (e.target           ).closest?.             ("[data-off]");
      if (!el || !paper.contains(el) || el.dataset.del) return null;
      if (el.matches("[data-refers],[data-link^='#']")) return el;
      for (const chip of [el.nextElementSibling, el.previousElementSibling]                          ) if (chip?.dataset.refers && beside(chip, el, e)) return chip;
      return null;
    }
    function beside(chip             , el             , e            )          {
      const l = host.model() .paragraphs[homeOf(chip)]?.legend, n = l ? l.number : "", before = chip.previousElementSibling === el;
      if (!n || chip.textContent !== n) return false;
      const flat = (s        ) => s.replace(/\s/g, " ").toLowerCase(), all = flat(el.textContent || "");
      const said = [l .cite.full, l .cite.short].map((f) => flat(f?.split(n)[before ? 0 : 1] || "")).find((w) => w && (before ? all.endsWith(w) : all.startsWith(w)));
      let t              = el;
      while (t && t.nodeType !== 3) t = before ? t.lastChild : t.firstChild;
      const size = (t               )?.length ?? 0;
      if (!said || size < said.length) return false;
      const r = document.createRange();
      r.setStart(t , before ? size - said.length : 0);
      r.setEnd(t , before ? size : said.length);
      return Array.from(r.getClientRects()).some((q) => e.clientX >= q.left && e.clientX <= q.right && e.clientY >= q.top && e.clientY <= q.bottom);
    }
    function show(chip             , x        , y        ) {
      const m = host.model(), at = homeOf(chip), p = m?.paragraphs[at];
      if (!m || !chip.isConnected) return;
      const l = p?.legend, page = p ? host.page(at) : "";
      if (!p) card.innerHTML = `<p>${LOST}</p>`;
      else {
        const text = l && !(l.kind === "equation" && mathIn(p))
          ? `<b>${host.html(at, 0, l.text)}</b>${host.html(at, l.text)}` : l ? `<b>${esc(l.cite.full)}</b>` : host.html(at);
        card.innerHTML = `<div class="rf-v"></div><p>${text.replace(/\uFFFC/g, "")}</p><div class="rf-p"><span>${page ? `Page ${page}` : ""}</span><span>${host.follow} pour y aller</span></div>`;
        const box = card.querySelector             (".rf-v") ;
        if (!l || !sketch(at, box)) box.remove();
      }
      // Sous la ligne que touche le pointeur, sinon au-dessus.
      const rects = Array.from(chip.getClientRects()), r = rects.find((q) => y >= q.top && y <= q.bottom && x >= q.left - 48 && x <= q.right + 48) || rects[0];
      if (!r) return;
      const w = card.offsetWidth, h = card.offsetHeight, below = r.bottom + 8;
      card.style.left = `${Math.round(Math.max(8, Math.min(innerWidth - w - 8, r.left)))}px`;
      card.style.top = `${Math.round(below + h <= innerHeight - 8 || r.top - h - 8 < 8 ? below : r.top - h - 8)}px`;
      card.classList.add("show");
    }
    paper.addEventListener("mousemove", (e) => {
      const at = e.buttons || host.busy() ? null : refAt(e);
      // Une ligne de table se montre d'un bloc (docx_toc.ts).
      const chip = at?.dataset.field === "toc" ? null : at;
      if (chip === over) return;
      hide();
      if (!chip) return;
      over = chip;
      chip.classList.add("on");
      // Un lien dit déjà où il mène ; un numéro de page aussi, sauf celui d'une légende.
      const rich = chip.dataset.refers && (chip.dataset.field === "ref" || host.model() .paragraphs[homeOf(chip)]?.legend);
      if (rich) timer = window.setTimeout(() => show(chip, e.clientX, e.clientY), 350);
    }, { passive: true });
    paper.addEventListener("mouseleave", hide);
    for (const k of ["mousedown", "wheel", "keydown"]         ) window.addEventListener(k, (e) => { if (!(e                 ).metaKey && !(e                 ).ctrlKey) hide(); }, { capture: true, passive: true });
    window.addEventListener("scroll", hide, { capture: true, passive: true });

    /** Mène à ce que cite un renvoi, ou au passage que vise un lien du document. */
    function follow(chip             ) {
      const m = host.model() , at = homeOf(chip);
      hide();
      if (at < 0) { host.status(chip.dataset.refers ? LOST : "Ce lien mène à un passage qui n'est plus dans le document.", true); return; }
      host.show(...spanOf(m, at));
      const l = m.paragraphs[at].legend;
      if (l) flash(at, m.paragraphs[at].segments.findIndex(counted));
    }

    // ---- le numéro d'une légende
    /** Le menu d'un numéro : son mot, sa place, un renvoi à coller ailleurs. */
    function items(idx        )         {
      const m = host.model() , l = m.paragraphs[idx].legend , side = named(m, idx)?.side, at = host.track(idx);
      const set = (op    , on         ) => { if (!on) host.structural(async () => { await host.send({ ...op, paragraph: host.ref(at()) }); }); };
      const word = (label        )       => ({ label, on: label === l.label, run: () => set({ op: "caption_label", label }, label === l.label) });
      const place = (to          , label        , icon                         )       => ({ label, icon: host.icon(icon), on: side === to, run: () => set({ op: "caption_side", side: to }, side === to) });
      // Écrit comme il l'est là : « TABLE » propose « FIGURE ».
      const loud = len(l.label) > 1 && l.label === l.label.toUpperCase(), { figure, table, equation } = m.words ;
      const all = [figure, table, equation].map((w) => (loud ? w.toUpperCase() : w));
      return [
        ...(all.includes(l.label) ? all : [l.label, ...all]).map(word),
        ...(side ? [{ label: "", sep: true }, place("above", "Au-dessus", "captionUp"), place("below", "Au-dessous", "caption")] : []),
        { label: "", sep: true },
        { label: "Copier un renvoi", icon: host.icon("refer"), run: () => host.copy(at()) },
        ...(m.captions ? [{ label: "", sep: true }, { label: "Style des légendes…", run: () => host.look(at()) }] : []),
      ];
    }

    // ---- ce que change un geste
    /** Teinte un moment le numéro du morceau `seg`. */
    function flash(idx        , seg        ) {
      const p = host.model() .paragraphs[idx], el = host.node(idx), s = p.segments[seg];
      if (!s || !el || !host.awake(el)) return;
      const off = p.segments.slice(0, seg).reduce((n, g) => n + (live(g) ? len(g.text) : 0), 0);
      const chip = el.querySelector             (`:scope>.chip${s.tag ? ".eq" : ".fld"}[data-off="${off}"]:not([data-del])`);
      if (!chip) return;
      chip.classList.add("renum");
      setTimeout(() => chip.classList.remove("renum"), 1600);
    }
    const seen = new WeakSet        ();
    /** Le document vient de passer de `prev` à celui d'ici, et la page est redessinée. */
    function after(prev              ) {
      const m = host.model() , now = homes(m), was = prev && homes(prev);
      hide();
      // Un renvoi perd ce qu'il cite, ou le retrouve (⌘Z), sans avoir changé lui-même.
      if (was) for (const name of new Set([...was.keys(), ...now.keys()])) if (was.has(name) !== now.has(name)) {
        for (const el of Array.from(paper.querySelectorAll(`[data-refers="${CSS.escape(name)}"]`))) el.classList.toggle("lost", !now.has(name));
      }
      const fresh           = [];
      m.paragraphs.forEach((p, k) => {
        const root = host.rootOf(p);
        if (seen.has(root)) return;
        seen.add(root);
        if (p.segments.some(counted)) fresh.push(k);
      });
      if (!prev || !fresh.length || host.locked()) return;
      const old = older(prev.paragraphs, m.paragraphs, host.rootOf);
      for (const k of fresh) {
        const p = old(k);
        if (p) for (const seg of recounted(p, m.paragraphs[k])) flash(k, seg);
      }
    }


    return { choose, refAt, follow, items, lost, after, hide };
  }

  return { named, captioned, spanOf, list, near, tagAt, nextTag, homes, recounted, older, told, JOINTS, sample, ways, mount };
}
