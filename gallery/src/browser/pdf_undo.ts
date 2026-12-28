// Annuler et refaire dans le lecteur PDF. Une étape dit ce qui a changé, par
// annotation et par champ : jamais une ancienne liste, car un agent, l'iPhone
// ou une autre fenêtre écrit pendant ce temps. Le calcul seul, sans page
// (essayé par pdf_undo.test.mts).
(function(root, factory){
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.AtelierPdfUndo = api;
})(typeof globalThis !== "undefined" ? globalThis : this, createAtelierPdfUndoApi);
type Annot = Record<string, any>;
/** Créée (`before` nul), supprimée (`after` nul), ou changée : alors `before`
 *  et `after` ne portent que les champs changés. `at` : sa place dans la liste. */
export type PdfChange = {id: string; at: number; whole: boolean; before: Annot | null; after: Annot | null};
export type PdfUndone = {list: Annot[]; touched: Annot[]; restored: Annot[]};
function createAtelierPdfUndoApi(){
  const LIMIT = 200;
  /** Même valeur, quels que soient l'ordre des clés et le dernier chiffre d'un
   *  nombre relu du fichier. */
  const canon = (value: unknown) => JSON.stringify(value, (_, v) =>
    typeof v === "number" ? +v.toPrecision(9)
    : v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]]))
    : v);
  const same = (a: unknown, b: unknown) => a === b || canon(a) === canon(b);
  const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
  // La plupart des notes n'ont pas bougé. Réutiliser leur instantané privé
  // évite de recréer chaque rectangle et de retrier toutes les propriétés.
  function copy({fresh, ...a}: Annot, before?: Annot): Annot {
    const text = JSON.stringify(a);
    return before && JSON.stringify(before) === text ? before : JSON.parse(text);
  }
  const pick = (a: Annot, keys: string[]) => Object.fromEntries(keys.filter(k => k in a).map(k => [k, a[k]]));

  function createHistory(){
    /** Les annotations telles qu'on les connaît : ce qui s'en écarte vient d'être fait ici. */
    let base = new Map<string, Annot>();
    let past: PdfChange[][] = [], future: PdfChange[][] = [];

    /** Ce que la liste a de changé depuis la dernière fois devient une étape. Un
     *  commentaire pas encore validé (`fresh`) attend sa première note. */
    function record(list: Annot[]): PdfChange[] | null {
      const step: PdfChange[] = [], now = new Map<string, Annot>();
      list.forEach((a, at) => {
        if (a.fresh) return;
        const id = String(a.id), before = base.get(id), after = copy(a, before);
        now.set(id, after);
        if (after === before) return;
        if (!before) { step.push({id, at, whole: true, before: null, after}); return; }
        const keys = Object.keys({...before, ...after}).filter(k => !same(before[k], after[k]));
        if (keys.length) step.push({id, at, whole: false, before: pick(before, keys), after: pick(after, keys)});
      });
      [...base].forEach(([id, before], at) => { if (!now.has(id)) step.push({id, at, whole: true, before, after: null}); });
      base = now;
      if (!step.length) return null;
      past = [...past, step].slice(-LIMIT);
      future = [];
      return step;
    }

    /** La liste vient d'ailleurs (chargement, fusion, retour en arrière) : rien
     *  à annuler. `mine` : changée ici et pas encore enregistrée. */
    function seen(list: Annot[], mine: (a: Annot) => boolean = () => false){
      base = new Map(list.filter(a => !a.fresh).map(a => {
        const id = String(a.id);
        const before = base.get(id);
        return [id, before && mine(a) ? before : copy(a, before)];
      }));
    }

    /** record parcourt les ajouts dans l'ordre des nouvelles places et
     * les retraits dans celui des anciennes. Réinsérer un lot en une passe,
     * sans décaler le reste du document à chaque note. */
    function insert(list: Annot[], restored: Annot[], positions: number[]){
      const out: Annot[] = [];
      let next = 0;
      for (let i = 0; i < restored.length; i++) {
        while (next < list.length && out.length < positions[i]) out.push(list[next++]);
        out.push(restored[i]);
      }
      while (next < list.length) out.push(list[next++]);
      return out;
    }
    /** Rejoue une étape dans un sens, là où la valeur est encore celle qu'elle a laissée. */
    function apply(step: PdfChange[], from: "before" | "after", to: "before" | "after", current: Annot[]): PdfUndone | null {
      let list = current.slice();
      const touched: Annot[] = [], restored: Annot[] = [];
      const positions: number[] = [], removed = new Set<Annot>();
      // Une seule note : une recherche suffit. Anciens fichiers avec des
      // identifiants en double : conserver la recherche de la première.
      let index: Map<string, Annot> | undefined;
      if (step.length > 1 && new Set(step.map(change => change.id)).size === step.length) {
        index = new Map();
        for (const a of current) index.set(String(a.id), a);
        if (index.size !== current.length) index = undefined;
      }
      for (const change of step) {
        const was = change[from], goal = change[to];
        const live = index ? index.get(change.id) : list.find(a => String(a.id) === change.id);
        if (!change.whole) {
          const keys = live ? Object.keys({...was, ...goal}).filter(k => same(live[k], was[k])) : [];
          for (const k of keys) if (k in goal) live[k] = clone(goal[k]); else delete live[k];
          if (keys.length) touched.push(live);
        } else if (goal && !live) {
          const back = clone(goal);
          if (index) positions.push(change.at);
          else list.splice(change.at, 0, back);
          touched.push(back); restored.push(back);
        } else if (!goal && live && same(copy(live, was), was)) {
          if (index) removed.add(live);
          else list.splice(list.indexOf(live), 1);
          touched.push(live);
        }
      }
      // Les places désignent toujours la liste d'arrivée. Les notes à
      // enlever doivent avoir disparu avant l'insertion, dans les deux sens.
      if (removed.size) list = list.filter(a => !removed.has(a));
      if (positions.length) list = insert(list, restored, positions);
      return touched.length ? {list, touched, restored} : null;
    }
    /** Une étape devenue sans effet est oubliée : on passe à la suivante. */
    function travel(list: Annot[], back: boolean){
      const source = back ? past : future;
      for (let step = source.pop(); step; step = source.pop()) {
        const done = back ? apply(step, "after", "before", list) : apply(step, "before", "after", list);
        if (!done) continue;
        (back ? future : past).push(step);
        const touched = new Set(done.touched);
        seen(done.list, a => !touched.has(a));
        return done;
      }
      return null;
    }
    function clear(){
      base.clear();
      past.length = future.length = 0;
    }
    return {record, seen, clear, undo: (list: Annot[]) => travel(list, true), redo: (list: Annot[]) => travel(list, false)};
  }
  return {createHistory};
}
export type AtelierPdfUndoApi = ReturnType<typeof createAtelierPdfUndoApi>;
