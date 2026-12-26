(function(root, factory){
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.AtelierPdfPassage = api;
})(typeof globalThis !== "undefined" ? globalThis : this, createAtelierPdfPassageApi);
function createAtelierPdfPassageApi(){
  function norm(value){
    return String(value || "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
      .toLowerCase().replace(/[^a-z0-9]+/g, " ").replace(/\s+/g, " ").trim();
  }

  function buildPart(texts, compact: boolean){
    var ranges = [], joined = "";
    (texts || []).forEach(function(text, index){
      var clean = norm(text);
      if (compact) clean = clean.replace(/ /g, "");
      if (!clean) return;
      if (joined && !compact) joined += " ";
      var start = joined.length;
      joined += clean;
      ranges.push({index:index, start:start, end:joined.length});
    });
    return {joined:joined, ranges:ranges};
  }
  function createIndex(texts){
    // Chercher un passage n'utilise jamais les deux chaînes de la recherche
    // simple. Ne les construire que pour les lecteurs qui les demandent.
    let normal: ReturnType<typeof buildPart>, compact: ReturnType<typeof buildPart>, scan: Flat | null;
    return {
      get normal(){ return normal ??= buildPart(texts, false); },
      get compact(){ return compact ??= buildPart(texts, true); },
      // Les positions précises ne servent qu’à tracer le passage choisi.
      // Ne pas accumuler trois tableaux par lettre au fil des sélections.
      flat(){ return buildFlat(texts); },
      scan(){
        // Ne conserver ni les mots, ni leur ensemble après le classement.
        // Chaque recherche les ajoute à sa copie le temps de lire deux pages.
        if (scan) return {...scan};
        const text = buildFlat(texts, false);
        scan = compactScan(text);
        return scan ? {...scan} : text;
      },
    };
  }
  // Binary bounds keep a common single-letter search linear in its matches,
  // instead of scanning every PDF span again for each occurrence.
  function coveredRange(part, start: number, end: number){
    var ranges = part.ranges, lo = 0, hi = ranges.length;
    while (lo < hi) { var mid = (lo + hi) >>> 1; if (ranges[mid].end <= start) lo = mid + 1; else hi = mid; }
    var first = lo; hi = ranges.length;
    while (lo < hi) { var mid = (lo + hi) >>> 1; if (ranges[mid].start < end) lo = mid + 1; else hi = mid; }
    return first < lo ? {start:ranges[first].index, end:ranges[lo - 1].index} : null;
  }

  // ---- le passage cité ------------------------------------------------------
  // « Passage retrouvé » est une promesse : la citation entière, en mots
  // entiers, avec ses nombres. Le texte est mis à plat (lettres et chiffres),
  // et chaque lettre garde le séparateur qui la précède dans le PDF : c'est lui
  // qui distingue « 30 » de « 2030 », de « 0,30 » et de « 30,5 ».
  type Flat = {flat: string; item: number[]; from: number[]; to: number[]; seps: string[]; codes?: Uint8Array; starts?: number[] | Uint16Array | Uint32Array; words?: Word[]; has?: Set<string>};
  type Word = {text: string; a: number; b: number};
  type Span = {a: number; b: number};
  type Quote = {q: Flat; parts: Span[]; words: Word[]; weights: number[]; total: number; numbers: string[][]};
  type Bounds = {start: number; end: number; from: number; to: number};
  type Near = Span & {ratio: number};
  /** Bord entre deux morceaux de texte du PDF, dans un séparateur. */
  const EDGE = "\n";
  const decomposed = new Map<string, string>();
  function letters(char: string){
    var known = decomposed.get(char);
    if (known === undefined) {
      known = char.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
      if (decomposed.size < 1024) decomposed.set(char, known);
    }
    return known;
  }
  function buildFlat(texts, positions = true): Flat {
    var flat = "", item: number[] = [], from: number[] = [], to: number[] = [], seps: string[] = [], sep = "";
    (texts || []).forEach(function(value, index){
      var text = String(value || "");
      if (index) sep += EDGE;
      for (var at = 0; at < text.length;) {
        var char = String.fromCodePoint(text.codePointAt(at)!), next = at + char.length;
        var plain = char < "\u0080" ? char.toLowerCase() : char === "\u00ad" ? "" : letters(char);
        if (!plain && item.length && item[item.length - 1] === index && !sep) to[to.length - 1] = next;
        for (var i = 0; i < plain.length; i++) {
          var c = plain[i];
          if ((c >= "a" && c <= "z") || (c >= "0" && c <= "9")) {
            flat += c;
            if (positions) { item.push(index); from.push(at); to.push(next); }
            seps.push(sep); sep = "";
          } else sep += c;
        }
        at = next;
      }
    });
    seps.push(sep);
    return {flat:flat, item:item, from:from, to:to, seps:seps};
  }
  /** Un octet par lettre, au lieu d’une référence par séparateur. Conserver
   *  la valeur exacte (nombres, césures, symboles). Une page atypique se lit
   *  aussi, mais ses séparateurs ne sont pas conservés entre deux parcours. */
  function compactScan(text: Flat): Flat | null {
    const codes = new Uint8Array(text.seps.length), seps = [""], keys = new Map<string, number>();
    for (let at = 0; at < codes.length; at++) {
      const sep = text.seps[at];
      if (!sep) continue;
      let code = keys.get(sep);
      if (code === undefined) {
        if (seps.length === 256 || sep.length > 128) return null;
        code = seps.length;
        seps.push(sep);
        keys.set(sep, code);
      }
      codes[at] = code;
    }
    const starts = startsOf(text);
    return {...text, codes, seps, starts: text.flat.length <= 65536 ? Uint16Array.from(starts) : Uint32Array.from(starts)};
  }
  function separator(text: Flat, at: number){ return text.seps[text.codes ? text.codes[at] : at]; }
  function digit(text: Flat, at: number){ var c = text.flat[at]; return c >= "0" && c <= "9"; }
  const JOINED = 1, DECIMAL = 2, APART = 4;
  /** Ce que le séparateur dit de deux chiffres qui se suivent : même nombre,
   *  décimale, ou deux nombres. Une espace ou une virgule devant trois chiffres
   *  peut séparer des milliers ; un bord de morceau ne dit rien. */
  function joint(text: Flat, at: number){
    var sep = separator(text, at);
    if (!sep) return JOINED;
    var bare = sep.split(EDGE).join(""), edge = bare !== sep;
    if (!bare) return JOINED | APART;
    var group = digit(text, at + 1) && digit(text, at + 2) && !(digit(text, at + 3) && !separator(text, at + 3)) && !separator(text, at + 1) && !separator(text, at + 2);
    if (/^[.,·]$/.test(bare)) return DECIMAL | (edge ? APART : 0) | (group && bare === "," ? JOINED : 0);
    if (/^['’\s]$/.test(bare)) return APART | (group ? JOINED : 0);
    return APART;
  }
  /** Un mot peut-il commencer ici, et le précédent finir juste avant ? */
  function boundary(text: Flat, at: number){
    if (at <= 0 || at >= text.flat.length) return true;
    var sep = separator(text, at);
    if (!sep) return false;
    if (!digit(text, at) || !digit(text, at - 1)) return true;
    var kind = joint(text, at);
    return !!(kind & APART) && (!(kind & JOINED) || !sep.split(EDGE).join(""));
  }
  function startsOf(text: Flat){
    if (!text.starts) {
      const starts: number[] = [];
      for (var at = 0; at < text.flat.length; at++) if (boundary(text, at)) starts.push(at);
      text.starts = starts;
    }
    return text.starts;
  }
  /** Lettre seule : c'est souvent un symbole abîmé (« ≈ » lu « f »). */
  function lone(text: Flat, at: number){ return at < text.flat.length && !digit(text, at) && (at === 0 || !!separator(text, at)) && (at + 1 >= text.flat.length || !!separator(text, at + 1)); }
  const SYMBOL = /[^\s\u0000-\u007f\u00a0\u00ab\u00bb\u2010-\u2015\u2018-\u201f\u2022\u2026]/;
  /** Suit la citation lettre à lettre dans la page ; rend où chacune s'est arrêtée. */
  function follow(q: Flat, k: number, end: number, page: Flat, j: number){
    var first = k;
    while (k < end) {
      var same = q.flat[k] === page.flat[j], alone = lone(q, k), other = lone(page, j);
      if (alone && !(other && same) && SYMBOL.test(separator(page, j))) { k++; continue; }
      if (other && !(alone && same) && k > first && SYMBOL.test(separator(q, k))) { j++; continue; }
      if (j >= page.flat.length || !same) break;
      if (k > first && digit(q, k) && !((digit(q, k - 1) ? joint(q, k) : APART) & (digit(page, j - 1) ? joint(page, j) : APART))) break;
      k++; j++;
    }
    return {k:k, j:j};
  }
  /** Morceau de la citation, en mots entiers, entre deux lettres de la page. */
  function seek(quote: Quote, part: Span, page: Flat, low: number, high: number): Span | null {
    var starts = startsOf(page), q = quote.q, head = q.flat[part.a], free = lone(q, part.a);
    for (var i = 0; i < starts.length; i++) {
      var at = starts[i];
      if (at < low) continue;
      if (at > high) break;
      if (page.flat[at] !== head && !free) continue;
      var stop = follow(q, part.a, part.b, page, at);
      if (stop.k >= part.b && stop.j > at && boundary(page, stop.j)) return {a:at, b:stop.j};
    }
    return null;
  }
  /** La citation entière ; ses morceaux séparés par « […] » se suivent de près. */
  function exactIn(quote: Quote, page: Flat): Span | null {
    var from = 0, last = page.flat.length;
    while (quote.parts.length) {
      var first = seek(quote, quote.parts[0], page, from, last), end = first;
      for (var i = 1; end && i < quote.parts.length; i++) end = seek(quote, quote.parts[i], page, end.b, end.b + 1500);
      if (!first || end) return first && end ? {a:first.a, b:end.b} : null;
      from = first.a + 1;
    }
    return null;
  }
  /** Phrase coupée par le saut de page : son début finit la première page (un
   *  pied peut suivre), sa fin ouvre la seconde (un titre courant peut précéder). */
  function acrossPages(quote: Quote, one: Flat, two: Flat): {cut: number; first: Span; second: Span} | null {
    if (quote.parts.length !== 1 || quote.words.length < 4) return null;
    var q = quote.q, part = quote.parts[0], ends = startsOf(one), opens = startsOf(two), n = ends.length, cuts = new Map<number, Span>();
    var wordsTo = function(cut: number){ return quote.words.filter(function(w){ return w.a < cut; }).length; };
    for (var i = Math.floor(n / 2); i < n; i++) {
      if (one.flat[ends[i]] !== q.flat[part.a]) continue;
      var stop = follow(q, part.a, part.b, one, ends[i]);
      // chaque fin de mot atteinte est une coupe possible, la plus longue d'abord
      for (var k = stop.k, j = stop.j; k > part.a && j > ends[i]; k--, j--) {
        var hyphen = /^[-\u2010]/.test(separator(one, j)) && one.flat[j - 1] === q.flat[k - 1];
        if (k >= part.b || cuts.has(k) || !boundary(one, j) || !(boundary(q, k) || hyphen)) continue;
        if (wordsTo(k) < 3 && i < n - 15) continue;
        cuts.set(k, {a:ends[i], b:j});
      }
    }
    var best: {cut: number; first: Span; second: Span} | null = null;
    cuts.forEach(function(first, cut){
      if (best && best.cut > cut) return;
      var few = quote.words.length - wordsTo(cut) < 3;
      var second = seek(quote, {a:cut, b:part.b}, two, 0, opens[Math.min(opens.length - 1, few ? 15 : Math.ceil(opens.length / 2))]);
      if (second) best = {cut:cut, first:first, second:second};
    });
    return best;
  }

  // Mots qui relient sans rien dire du sujet : ils comptent peu dans un passage approchant.
  const LINKS = new Set(("a an and are as at be been by for from had has have in into is it its of on or our than that the their then these this those to was we were which with "
    + "au aux avec ce ces cette d dans de des du elle en est et il l la le les leur mais ne nous on ou par pas plus pour qu que qui s sa se ses son sont sur un une").split(" "));
  function wordsOf(text: Flat){
    if (text.words) return text.words;
    var words: Word[] = [], a = 0;
    for (var at = 1; at <= text.flat.length; at++) {
      // un appel de note collé au mot (« ice1,2 ») n'en fait pas partie
      var call = at < text.flat.length && digit(text, at) && !digit(text, at - 1) && at - a >= 3;
      if (at < text.flat.length && !separator(text, at) && !call) continue;
      words.push({text:text.flat.slice(a, at), a:a, b:at}); a = at;
    }
    text.has = new Set(words.map(function(w){ return w.text; }));
    return text.words = words;
  }
  /** Nombres d'un extrait, avec leurs écritures possibles (« 1,240 » : 1240 ou
   *  1.240). Un nombre commencé ou fini hors de l'extrait est lu en entier.
   *  `quoted` : la citation, dont « 10 000 » est un seul nombre ; dans la page,
   *  « 10 000 » vaut 10, 000 et 10000, faute de savoir. */
  function numbersOf(text: Flat, a: number, b: number, quoted: boolean){
    var out: string[][] = [], solid = function(at: number){ return at > 0 && digit(text, at) && digit(text, at - 1) && !(joint(text, at) & APART); };
    while (solid(a)) a--;
    while (solid(b)) b++;
    for (var at = a; at < b; at++) {
      if (!digit(text, at) || solid(at)) continue;
      // « km2 » est une unité, pas un nombre à retrouver
      if (quoted && at > 0 && !separator(text, at)) continue;
      var plain = "", point = "", i = at, grouped = false;
      for (;;) {
        do {
          var kind = i > at ? joint(text, i) : JOINED;
          plain += (kind & JOINED ? "" : ".") + text.flat[i];
          point += (kind & DECIMAL ? "." : "") + text.flat[i];
          i++;
        } while (i < b && solid(i));
        var more = i < b && digit(text, i) && !!(joint(text, i) & JOINED) && (i - at <= 3 || grouped || separator(text, i) === EDGE);
        if (!quoted || !more) out.push(plain === point ? [plain] : [plain, point]);
        if (!more) break;
        grouped = true;
      }
      if (quoted) at = i - 1;
    }
    return out;
  }
  function prepare(raw): Quote {
    // « […] », « … » et « ... » : la citation saute des mots
    var pieces = String(raw || "").split(/\[\s*(?:\u2026|\.{3,})\s*\]|\u2026|\.{3,}/), q = buildFlat(pieces), parts: Span[] = [];
    for (var at = 0; at < q.flat.length; at++) {
      if (!at || q.item[at] !== q.item[at - 1]) parts.push({a:at, b:at + 1}); else parts[parts.length - 1].b = at + 1;
    }
    var words = wordsOf(q), weights = words.map(function(w){ return LINKS.has(w.text) || (w.text.length < 2 && !digit(q, w.a)) ? 0.35 : 1; });
    return {q:q, parts:parts, words:words, weights:weights, total:weights.reduce(function(sum, w){ return sum + w; }, 0), numbers:numbersOf(q, 0, q.flat.length, true)};
  }

  /** Meilleur extrait dont les mots suivent ceux de la citation, dans l'ordre,
   *  avec tous ses nombres. `next` : le haut de la page suivante. */
  function nearIn(quote: Quote, page: Flat, next: Flat | null, loose: boolean): (Near & {over: number}) | null {
    var Q = quote.words, n = Q.length;
    if (n < (loose ? 1 : 4)) return null;
    // Toutes les graphies d'un nombre ont les mêmes chiffres. Sans eux
    // inutile de construire les mots. numbersKept valide ensuite les bornes,
    // les milliers et les décimales sur le seul passage candidat.
    if (!loose && quote.numbers.some(([form]) => {
      const digits = form.replaceAll(".", "");
      return !page.flat.includes(digits) && !next?.flat.includes(digits);
    })) return null;
    // Avant de matérialiser les mots, écarter les pages dont même les
    // sous-chaînes ne couvrent pas le minimum requis par le test ci-dessous.
    const least = loose ? 0.2 : 0.65;
    let possible = 0;
    for (let i = 0; i < n; i++) {
      if (page.flat.includes(Q[i].text) || next?.flat.includes(Q[i].text)) possible += quote.weights[i];
      if (possible >= least * quote.total) break;
    }
    if (possible < least * quote.total) return null;
    var own = wordsOf(page), P = next ? own.concat(wordsOf(next).slice(0, Q.length + 40)) : own;
    var m = P.length;
    if (!m) return null;
    // presque aucun de ses mots dans la page : inutile d'aligner
    var known = 0;
    for (var i = 0; i < n; i++) if (page.has!.has(Q[i].text) || (next && next.has!.has(Q[i].text)) || page.flat.indexOf(Q[i].text) >= 0) known += quote.weights[i];
    if (known < least * quote.total) return null;
    // Un alignement ne lit au plus que les deux lignes précédentes.
    // Les fins candidates gardent leurs coordonnées avant de réutiliser la ligne.
    var width = m + 1, score = new Float32Array(3 * width), sum = new Float32Array(3 * width), open = new Int32Array(3 * width).fill(-1);
    var head = new Int32Array(3 * width), ends: Array<{score: number; start: number; first: number; i: number; j: number}> = [];
    for (i = 1; i <= n; i++) {
      const row = (i % 3) * width, prev = ((i + 2) % 3) * width, older = ((i + 1) % 3) * width;
      var word = Q[i - 1].text, weight = quote.weights[i - 1];
      for (var j = 1; j <= m; j++) {
        var at = row + j, found = -1, gain = 0, long = 1, text = P[j - 1].text;
        if (text === word) { found = prev + j - 1; gain = weight; }
        // mot coupé en deux morceaux, dans la page ou dans la citation
        else if (j > 1 && text.length < word.length && P[j - 2].text + text === word) { found = prev + j - 2; gain = weight; long = 2; }
        else if (i > 1 && word.length < text.length && Q[i - 2].text + word === text) { found = older + j - 1; gain = weight + quote.weights[i - 2]; }
        var up = score[prev + j] - 0.25, left = score[at - 1] - 0.1, diagonal = found >= 0 ? score[found] + gain : 0;
        if (found >= 0 && diagonal >= up && diagonal >= left) {
          var fresh = open[found] < 0;
          score[at] = diagonal; sum[at] = (fresh ? 0 : sum[found]) + gain;
          open[at] = fresh ? j - long : open[found]; head[at] = fresh ? i - 1 : head[found];
          // assez de mots communs, et pas éparpillés dans la page
          if (sum[at] >= least * quote.total && (loose || diagonal >= 0.5 * quote.total)) ends.push({score:diagonal, start:open[at], first:head[at], i:i, j:j});
        } else if (up > 0 || left > 0) {
          var source = up >= left ? prev + j : at - 1;
          score[at] = Math.max(up, left); sum[at] = sum[source]; open[at] = open[source]; head[at] = head[source];
        } else {
          score[at] = sum[at] = head[at] = 0;
          open[at] = -1;
        }
      }
    }
    ends.sort(function(x, y){ return y.score - x.score; });
    var refused: Span[] = [];
    for (var end of ends) {
      var a = end.start, b = end.j - 1;
      // l'extrait écarté pour un nombre ne revient pas, amputé, par une autre fin
      if (a >= own.length || refused.some(function(span){ return a <= span.b && b >= span.a; })) continue;
      // un nombre peut être dans le début ou la fin que l'alignement a laissés
      var before = end.first ? end.first + 2 : 0, after = end.i < n ? n - end.i + 2 : 0;
      if (!loose && !numbersKept(quote, page, next, own, P, Math.max(0, a - before), Math.min(m - 1, b + after))) {
        refused.push({a:a, b:b});
        if (refused.length > 20) break;
        continue;
      }
      var over = Math.max(0, b - own.length + 1), last = Math.min(b, own.length - 1);
      return {a:own[a].a, b:own[last].b, ratio:end.score / quote.total, over:over > last - a + 1 ? over : 0};
    }
    return null;
  }
  function numbersKept(quote: Quote, page: Flat, next: Flat | null, own: Word[], P: Word[], a: number, b: number){
    if (!quote.numbers.length) return true;
    var there = new Set<string>(), add = function(list: string[][]){ list.forEach(function(forms){ forms.forEach(function(form){ there.add(form); }); }); };
    if (a < own.length) add(numbersOf(page, own[a].a, own[Math.min(b, own.length - 1)].b, false));
    if (next && b >= own.length) add(numbersOf(next, P[Math.max(a, own.length)].a, P[b].b, false));
    return quote.numbers.every(function(forms){ return forms.some(function(form){ return there.has(form); }); });
  }

  function boundsOf(text: Flat, span: Span | null): Bounds | null {
    return span ? {start:text.item[span.a], end:text.item[span.b - 1], from:text.from[span.a], to:text.to[span.b - 1]} : null;
  }
  /** Passage dans une seule page : la citation exacte, sinon l'extrait le plus proche. */
  function findPassageInIndex(index, quote){
    var wanted = prepare(quote), text = index.flat(), at = boundsOf(text, exactIn(wanted, text) || nearIn(wanted, text, null, false));
    return at && {start:at.start, end:at.end};
  }

  type Index = ReturnType<typeof createIndex>;
  type Search = {quote: string; /** page annoncée */ page: number; pages: number;
    /** textes indexés d'une page (ordre du fichier, puis ordre de lecture s'il est connu) */
    index(page: number): Promise<Array<Index | null | undefined> | null>;
    cancelled?(): boolean; pause?(): Promise<unknown>; /** ms de calcul avant de rendre la main */ budget?: number};
  type Found = {kind: "exact" | "near" | "none"; page: number; locate(index: Index | null | undefined): Bounds | null};
  /** Cherche la citation dans tout le PDF : entière d'abord (page annoncée, ses
   *  voisines, puis le reste), sinon l'extrait le plus proche de tout le PDF.
   *  Rend `null` si `cancelled()` : une autre cible a pris la place. */
  async function findPassage(search: Search): Promise<Found | null> {
    var quote = prepare(search.quote), count = Math.max(0, search.pages | 0);
    var asked = Math.min(Math.max(1, search.page | 0), Math.max(1, count)), budget = search.budget ?? 8;
    var pause = search.pause || function(){ return new Promise(function(done){ setTimeout(done, 0); }); };
    var clock = function(){ return typeof performance === "undefined" ? Date.now() : performance.now(); }, since = clock();
    var gone = function(){ return !!(search.cancelled && search.cancelled()); };
    var kept = new Map<number, Flat[]>();
    var texts = async function(page: number){
      if (page < 1 || page > count) return [];
      var known = kept.get(page);
      if (!known) {
        const indexes = await search.index(page);
        if (gone()) return [];
        // Une page parcourue ne doit pas garder une table de plusieurs
        // nombres par lettre jusqu'à la fermeture du document.
        known = (indexes || []).filter(Boolean).map(index => index!.scan());
        kept.set(page, known);
      }
      if (clock() - since >= budget) { await pause(); since = clock(); }
      return known;
    };
    var none: Found = {kind:"none", page:asked, locate:function(){ return null; }};
    if (!quote.words.length || !count) return none;
    var order = [asked];
    for (var step = 1; step < count; step++) [asked - step, asked + step].forEach(function(page){ if (page >= 1 && page <= count) order.push(page); });
    var whole = function(index){ var text = index && index.flat(); return text ? boundsOf(text, exactIn(quote, text)) : null; };
    var joined = new Set<number>();
    var alone = new Set<number>();
    /** La citation entière dans cette seule page ? */
    var inPage = async function(page: number){
      if (alone.has(page)) return false;
      alone.add(page);
      return (await texts(page)).some(function(text){ return exactIn(quote, text); });
    };
    // Classer en chemin, dans le même ordre qu'une seconde passe. Les
    // correspondances exactes gardent la priorité absolue. Attendre d'abord
    // la page demandée et ses voisines, le cas courant d'une citation.
    type Best = {ratio: number; page: number};
    const compared = new Set<number>();
    const rank = (page: number, best: Best | null) => {
      const after = kept.get(page + 1)?.[0] || null;
      for (const text of kept.get(page) || []) {
        const near = nearIn(quote, text, after, false);
        if (near && (!best || near.ratio > best.ratio + 1e-4)) best = {ratio:near.ratio, page:near.over ? page + 1 : page};
      }
      // Utilisée pour elle-même et pour la fin de la précédente.
      compared.add(page);
      if (page === 1 || compared.has(page - 1)) kept.delete(page);
      if (compared.has(page + 1)) kept.delete(page + 1);
      return best;
    };
    let best: Best | null = null, ranked = 0;
    for (const [position, page] of order.entries()) {
      if (await inPage(page)) return gone() ? null : {kind:"exact", page:page, locate:whole};
      if (gone()) return null;
      for (var first of [page - 1, page]) {
        if (first < 1 || first >= count || joined.has(first)) continue;
        joined.add(first);
        // entière d'un côté, elle n'est pas coupée : un « The » de fin de page ne compte pas
        for (var side of [first, first + 1]) if (await inPage(side)) return gone() ? null : {kind:"exact", page:side, locate:whole};
        if (gone()) return null;
        var ones = await texts(first), twos = await texts(first + 1);
        if (gone()) return null;
        for (var one of ones) for (var two of twos) {
          var cut = acrossPages(quote, one, two);
          if (!cut) continue;
          // on mène au plus long des deux morceaux
          var early = cut.first.b - cut.first.a >= cut.second.b - cut.second.a, whole_ = quote.parts[0];
          var piece = early ? {a:whole_.a, b:cut.cut} : {a:cut.cut, b:whole_.b};
          return {kind:"exact", page:early ? first : first + 1, locate:function(index){
            var text = index && index.flat();
            return text ? boundsOf(text, seek(quote, piece, text, 0, text.flat.length)) : null;
          }};
        }
      }
      if (position >= 3) best = rank(order[ranked++], best);
    }
    while (ranked < order.length) {
      if (clock() - since >= budget) { await pause(); since = clock(); }
      if (gone()) return null;
      best = rank(order[ranked++], best);
    }
    if (!best) return none;
    return {kind:"near", page:best.page, locate:function(index){
      var text = index && index.flat();
      return text ? boundsOf(text, nearIn(quote, text, null, false) || nearIn(quote, text, null, true)) : null;
    }};
  }

  function findPassageSpanRange(texts, quote){ return findPassageInIndex(createIndex(texts), quote); }
  function findAllInIndex(index, query){
    var matches = [], seen = new Set();
    // The second index tolerates PDF producers splitting a single word into
    // several glyph runs (and line-end hyphenation). It is only a search
    // index; selected/copied text remains the original PDF text.
    [false, true].forEach(function(compact){
      var part = compact ? index.compact : index.normal, joined = part.joined;
      var needle = norm(query); if (compact) needle = needle.replace(/ /g, "");
      if (!needle) return;
      var at = 0;
      while ((at = joined.indexOf(needle, at)) >= 0 && matches.length < 10000) {
        var covered = coveredRange(part, at, at + needle.length);
        if (covered) {
          var start = covered.start, end = covered.end, key = start + ":" + end;
          if (!seen.has(key)) {seen.add(key); matches.push({start:start, end:end});}
        }
        at += needle.length;
      }
    });
    return matches.sort(function(a,b){return a.start-b.start || a.end-b.end;});
  }
  function findAllSpanRanges(texts, query){ return findAllInIndex(createIndex(texts), query); }

  return {normalize:norm, createIndex:createIndex, findPassage:findPassage, findPassageInIndex:findPassageInIndex,
    findAllInIndex:findAllInIndex, findPassageSpanRange:findPassageSpanRange, findAllSpanRanges:findAllSpanRanges};
}
export type AtelierPdfPassageApi = ReturnType<typeof createAtelierPdfPassageApi>;

