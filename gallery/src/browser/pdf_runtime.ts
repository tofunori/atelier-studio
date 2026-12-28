(function(root, factory){
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.AtelierPdfRuntime = api;
})(typeof globalThis !== "undefined" ? globalThis : this, createAtelierPdfRuntimeApi);
function createAtelierPdfRuntimeApi(){
  /** Une vue a sa propre file d'écriture. Elle peut quitter le document
   * avant que le serveur n'ait répondu à la dernière sauvegarde. */
  function createAnnotationWriter(reader: string){
    type Note = {id: unknown; fresh?: boolean};
    type State = ReadonlyMap<string, string>;
    type Change = {sequence: number; canon?: string; note?: Note; insert?: boolean};
    type Entry = {id: string; change: Change; nextId?: string};
    let latest = 0, confirmed = 0;
    let introduced = new Set<string>();
    const changes = new Map<string, Change>();
    const withoutFlag = ({fresh, ...note}: Note) => note;
    const valid = (a: Note) => typeof a.id === "string" || typeof a.id === "number";

    // Pour les anciens fichiers, seule une liste complète peut lever une
    // ambiguïté. Ne pas oublier un doublon supprimé localement avant l'ACK.
    let complete = false, ambiguous = false;
    function observe(annots: Note[], size: number) {
      ambiguous = size !== annots.length || !annots.every(valid);
      if (ambiguous) complete = true;
    }
    function packet(rel: string, annots: Note[], known: Set<string>, sequence: number){
      // Une marque créée puis effacée ici n'est pas une marque inconnue
      // posée ailleurs. Le premier POST peut déjà l'avoir écrite, y compris
      // si sa réponse se perd.
      const next = new Set<string>();
      for (const a of annots) {
        const id = String(a.id);
        if (!known.has(id)) next.add(id);
      }
      for (const id of introduced) if (!next.has(id)) known.add(id);
      for (const id of changes.keys()) if (!next.has(id)) known.add(id);
      introduced = next;
      return JSON.stringify({rel, annots: annots.map(withoutFlag), known: [...known], pdfWriter: {reader, sequence}});
    }
    function partial(rel: string, annots: Note[], known: string[], sequence: number, anchors: Map<string, string>){
      const insertBefore = anchors.size ? Object.fromEntries(anchors) : undefined;
      return JSON.stringify({rel, annots, known, pdfWriter: {reader, sequence, partial: true, insertBefore}});
    }
    /** Ne pas renvoyer les notes intactes : un autre lecteur a pu les
     * modifier depuis la dernière relève. Comparer chaque envoi au dernier
     * état mis en file, y compris un retour à la valeur de départ. */
    function prepare(rel: string, annots: Note[], known: Set<string>, sequence: number, before: State, after: State){
      latest = sequence;
      observe(annots, after.size);
      if (complete) {
        const body = packet(rel, annots, known, sequence);
        return () => body;
      }
      // L'ordre d'édition n'est pas celui du document. Après ⌘Z, ne
      // transmettre que l'identifiant de la voisine, jamais son contenu.
      const snapshot: Entry[] = [];
      for (let index = 0; index < annots.length; index++) {
        const a = annots[index];
        const id = String(a.id), pending = changes.get(id), canon = after.get(id);
        let change = pending;
        if (canon !== (pending ? pending.canon : before.get(id))) {
          // La fiche, ses réponses et ses rectangles restent modifiables
          // pendant la requête précédente. Figer uniquement la version utile.
          const note = JSON.parse(JSON.stringify(withoutFlag(a)));
          const insert = pending ? !pending.note || pending.insert : !before.has(id);
          change = {sequence, canon, note, insert};
          changes.set(id, change);
        }
        if (change) snapshot.push({id, change, nextId: change.insert && annots[index + 1] ? String(annots[index + 1].id) : undefined});
      }
      for (const id of before.keys()) if (!after.has(id) && !changes.has(id)) changes.set(id, {sequence});
      for (const [id, pending] of changes) {
        if (after.has(id)) continue;
        const change = pending.note ? {sequence} : pending;
        if (change !== pending) changes.set(id, change);
        snapshot.push({id, change});
      }
      // Une confirmation peut être arrivée entre la saisie et l'envoi.
      return () => {
        const keys = [], notes = [], anchors = new Map<string, string>();
        for (const {id, change, nextId} of snapshot) {
          if (change.sequence <= confirmed) continue;
          keys.push(id);
          if (change.note) notes.push(change.note);
          if (nextId !== undefined) anchors.set(id, nextId);
        }
        return partial(rel, notes, keys, sequence, anchors);
      };
    }
    function saved(sequence: number){
      confirmed = Math.max(confirmed, sequence);
      for (const [id, change] of changes) if (change.sequence <= confirmed) changes.delete(id);
      if (latest === confirmed) {
        introduced.clear();
        complete = ambiguous;
      }
    }
    /** Le quota keepalive est partagé avec les autres requêtes en vol.
     * N'y inclure que les notes encore à écrire et la saisie en cours. */
    function departure(rel: string, annots: Note[], known: Set<string>, sequence: number, ...draftIds: string[]){
      latest = sequence;
      observe(annots, new Set(annots.map(a => String(a.id))).size);
      if (complete) return packet(rel, annots, known, sequence);
      const keys = new Set(changes.keys());
      for (const id of draftIds) keys.add(id);
      const notes = [], anchors = new Map<string, string>();
      for (let index = 0; index < annots.length; index++) {
        const a = annots[index], id = String(a.id);
        if (!keys.has(id)) continue;
        notes.push(withoutFlag(a));
        if (changes.get(id)?.insert && annots[index + 1]) anchors.set(id, String(annots[index + 1].id));
      }
      return partial(rel, notes, [...keys], sequence, anchors);
    }
    function release(){
      // Les paquets mis en file ont leur propre instantané. Ils continuent
      // de tenir compte des accusés précédents, même après le retrait.
      changes.clear();
      introduced.clear();
    }
    return {observe, prepare, saved, departure, release, pending: () => latest > confirmed};
  }

  /** Les lectures et réveils périodiques appartiennent au lecteur, les
   * écritures de l'utilisateur doivent pouvoir se terminer après son retrait. */
  function createReaderLifetime(win: Window){
    const controller = new AbortController(), {signal} = controller;
    win.addEventListener("pagehide", event => {
      if (!event.persisted) controller.abort();
    }, {signal});
    /** Ne retenir ni le rappel après fermeture, ni un écouteur par
     * tentative pendant une longue panne du serveur. */
    function after(read: () => void, delay: number){
      if (signal.aborted) return;
      const cancel = () => win.clearTimeout(timer);
      const timer = win.setTimeout(() => {
        signal.removeEventListener("abort", cancel);
        if (!signal.aborted) read();
      }, delay);
      signal.addEventListener("abort", cancel, {once: true});
    }
    function watch(read: () => void | Promise<void>, delay: number){
      if (signal.aborted) return;
      let timer: number | undefined, busy = false;
      const tick = async () => {
        if (busy || signal.aborted || win.document.hidden) return;
        busy = true;
        try { await read(); } finally { busy = false; }
      };
      const update = () => {
        if (signal.aborted || win.document.hidden) {
          if (timer !== undefined) win.clearInterval(timer);
          timer = undefined;
        } else if (timer === undefined) timer = win.setInterval(tick, delay);
      };
      win.document.addEventListener("visibilitychange", update, {signal});
      signal.addEventListener("abort", update, {once: true});
      update();
    }
    function channel(name: string){
      if (signal.aborted || typeof BroadcastChannel === "undefined") return null;
      const port = new BroadcastChannel(name);
      signal.addEventListener("abort", () => port.close(), {once: true});
      return port;
    }
    /** Lit une réponse JSON, puis rend la main dans une tâche neuve. WebKit peut
     * la livrer pendant que la page annonce ses tailles : la fiche ou le volet
     * qu'elle changerait alors le dirait en retard (docs/PIEGES_CONNUS.md, §24).
     * Pas de minuterie : elle attend une seconde quand le panneau est caché. */
    let relay: MessageChannel | undefined;
    const relayed: (() => void)[] = [];
    function freshTask(){
      if (signal.aborted) return Promise.resolve();
      if (!relay) {
        relay = new MessageChannel();
        relay.port1.onmessage = () => relayed.shift()?.();
        // au départ du lecteur, ce qui attendait encore finit sans délai
        signal.addEventListener("abort", () => {
          relay.port1.close();
          for (const go of relayed.splice(0)) go();
        }, {once: true});
      }
      return new Promise<void>(go => { relayed.push(go); relay.port2.postMessage(0); });
    }
    async function json(response: Response): Promise<any> {
      try { return await response.json(); } finally { await freshTask(); }
    }
    return {signal, after, watch, channel, json};
  }

  /** Shared by page and reading-mode canvases. Cancellation retains its lane
   * until PDF.js actually settles; a new generation cannot exceed the limit. */
  /** Dès cette priorité, un travail attend que plus rien d'autre ne tourne : les vignettes du volet. */
  const SPARE = 9;
  function createScheduler(limit = 2){
    const jobs = new Map();
    let running = 0, sequence = 0, paused = false, closed = false;
    function pump(){
      while (!closed && !paused && running < limit) {
        const job = [...jobs.values()].filter(j => !j.running && !j.cancelled)
          .sort((a, b) => a.priority - b.priority || a.sequence - b.sequence)[0];
        if (!job || job.priority >= SPARE && running) break;
        job.running = true; running++;
        Promise.resolve().then(() => job.cancelled ? false : job.work(job))
          .then(value => finish(job, value), error => finish(job, false, error));
      }
    }
    function finish(job, value: boolean, error?: undefined){
      jobs.delete(job.key); running--;
      if (error) job.reject(error); else job.resolve(job.cancelled ? false : value);
      pump();
    }
    function enqueue(key, work, priority = 0, cancelWork = () => {}){
      if (closed) return Promise.resolve(false);
      const existing = jobs.get(key);
      if (existing) { existing.priority = Math.min(existing.priority, priority); return existing.promise; }
      let resolve, reject;
      const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
      jobs.set(key, {key, work, priority, cancelWork, resolve, reject, promise,
        sequence:sequence++, running:false, cancelled:false});
      pump(); return promise;
    }
    function cancel(key){
      const job = jobs.get(key); if (!job || job.cancelled) return;
      job.cancelled = true;
      if (job.running) job.cancelWork();
      else { jobs.delete(key); job.resolve(false); }
    }
    // À la fermeture, le dernier dessin peut être suspendu en dehors du DOM.
    // Sa promesse ne se terminera pas forcément avant la disparition du cadre.
    function close(){
      if (closed) return;
      closed = true;
      for (const [key, job] of jobs) {
        try { cancel(key); } catch { /* un rendu déjà démonté ne doit pas bloquer les autres */ }
        if (!job.running) continue; // cancel a déjà retiré les travaux en attente
        if (job.canvas) job.canvas.width = job.canvas.height = 0;
        // Contrairement à une simple annulation, aucune autre page ne
        // reprendra cette place. Détacher aussi les consommateurs en attente
        // si le moteur ne répond plus. Le rejet tardif reste pris par pump().
        jobs.delete(key);
        job.resolve(false);
      }
    }
    return {enqueue, cancel, close, pause(value: boolean){ paused = value; if (!paused) pump(); },
      drain(keys){ return Promise.allSettled(keys.map((key) => jobs.get(key)?.promise)); }};
  }

  /** Une page peut garder ses images décodées après le retrait du canvas.
   * PDF.js attend lui-même la fin d'un éventuel rendu encore en cours. */
  function releasePage(page: {cleanup?(): boolean}){
    try { page.cleanup?.(); } catch { /* une page déjà détruite ne bloque pas la fermeture */ }
  }

  /** Per-document promises survive zoom, but never a document replacement. */
  function createDocumentCache(pdf, makeText){
    const pages = new Map(), texts = new Map(), resolvedPages = new Map();
    let closed = false;
    const abort = () => new DOMException("Lecteur fermé", "AbortError");
    function memo(map, n, load){
      if (closed) return Promise.reject(abort());
      if (!map.has(n)) {
        const promise = Promise.resolve().then(() => {
          if (closed) throw abort();
          return load();
        }).catch(error => { map.delete(n); throw error; });
        map.set(n, promise);
      }
      return map.get(n);
    }
    const page = (n) => memo(pages, n, async () => {
      const proxy = await pdf.getPage(n);
      if (closed) releasePage(proxy);
      else resolvedPages.set(n, proxy);
      return proxy;
    });
    // Ne pas confondre les opérations en cours et le texte réutilisable.
    // Le texte est de loin le plus lourd (géométrie, chaînes et index de
    // recherche). Garder les pages récentes, sans limiter la lecture du PDF.
    const ready = new Map<number, number>();
    let bytes = 0, idle = false;
    const budget = () => idle ? 1024 * 1024 : 24 * 1024 * 1024;
    function trim(){
      while (ready.size > (idle ? 6 : 768) || bytes > budget()) {
        const oldest = ready.keys().next().value;
        bytes -= ready.get(oldest);
        ready.delete(oldest);
        texts.delete(oldest);
      }
    }
    const text = (n) => {
      const weight = ready.get(n);
      if (weight !== undefined) {
        ready.delete(n);
        ready.set(n, weight);
      }
      return memo(texts, n, async () => {
        const proxy = await page(n);
        if (closed) throw abort();
        const content = await proxy.getTextContent();
        if (closed) throw abort();
        const value = makeText(content, proxy);
        // Estimation par bloc, caractères UTF-16 et tableaux de recherche.
        let size = 512;
        for (const item of content?.items || []) size += 256 + 8 * (item?.str?.length || 0);
        if (closed || size > budget()) {
          texts.delete(n);
        } else {
          ready.set(n, size);
          bytes += size;
          trim();
        }
        return value;
      });
    };
    return {page, text, peekPage:(n) => resolvedPages.get(n),
      setIdle(value: boolean){ idle = value; trim(); },
      close(){
        closed = true;
        pdf = makeText = null;
        for (const proxy of resolvedPages.values()) releasePage(proxy);
        pages.clear(); resolvedPages.clear(); texts.clear(); ready.clear(); bytes = 0;
      },
      drain:() => Promise.allSettled([...pages.values(), ...texts.values()])};
  }

  /** Keeps the last successful document until a replacement is loaded. Every
   * superseded loading task is destroyed, including failures and stale results. */
  function createDocumentLoader(open){
    let active = null, pending = null, generation = 0, closed = false;
    const destructions = new WeakMap();
    function destroy(task: {destroy(): unknown}){
      if (!task) return Promise.resolve();
      // Démarrer destroy pendant pagehide. Sa première instruction marque
      // la tâche pdf.js comme détruite avant de rendre la main au navigateur.
      if (!destructions.has(task)) {
        try { destructions.set(task, Promise.resolve(task.destroy()).catch(() => {})); }
        catch { destructions.set(task, Promise.resolve()); }
      }
      return destructions.get(task);
    }
    async function load(options){
      if (closed) return null;
      const token = ++generation, previousPending = pending;
      pending = null;
      await destroy(previousPending);
      if (token !== generation) return null;
      const task = pending = open(options);
      let doc;
      try { doc = await task.promise; }
      catch (error) { if (pending === task) pending = null; await destroy(task); if (token !== generation) return null; throw error; }
      if (token !== generation) { await destroy(task); return null; }
      // A loaded candidate is not the displayed document. Keep ownership with
      // pending until the caller has drained old work and installs it atomically.
      // A newer failed load must not retire the document still on screen.
      return {doc, async commit(install){
        if (token !== generation || pending !== task) return false;
        try { install(doc); }
        catch (error) { pending = null; await destroy(task); throw error; }
        const previous = active; active = task; pending = null;
        await destroy(previous);
        return true;
      }};
    }
    return {load, async destroy(){
      closed = true; generation++;
      const tasks = [pending, active]; pending = active = null;
      await Promise.all(tasks.map(destroy));
    }};
  }
  /** Pourquoi un PDF ne s'ouvre pas, en mots, d'après l'erreur de PDF.js. Une
   *  erreur qu'on ne connaît pas garde les siens. */
  function reason(error: {name?: string; message?: string; missing?: boolean} | null | undefined){
    if (error?.name === "InvalidPDFException") return "Le fichier est abîmé ou incomplet : il faut le télécharger de nouveau.";
    if (error?.name === "PasswordException") return "Le fichier est protégé par un mot de passe.";
    if (error?.missing) return "Le fichier n’est plus à cet endroit.";
    return String(error?.message || error);
  }
  return {createAnnotationWriter, createReaderLifetime, createScheduler, createDocumentCache, createDocumentLoader, releasePage, reason};
}
export type AtelierPdfRuntimeApi = ReturnType<typeof createAtelierPdfRuntimeApi>;

