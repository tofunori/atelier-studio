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
  const same = (a: unknown, b: unknown) => canon(a) === canon(b);
  const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
  const copy = ({fresh, ...a}: Annot) => clone(a);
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
        const id = String(a.id), before = base.get(id), after = copy(a);
        now.set(id, after);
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
        return [id, base.has(id) && mine(a) ? base.get(id) : copy(a)];
      }));
    }

    /** Rejoue une étape dans un sens, là où la valeur est encore celle qu'elle a laissée. */
    function apply(step: PdfChange[], from: "before" | "after", to: "before" | "after", current: Annot[]): PdfUndone | null {
      const list = current.slice(), touched: Annot[] = [], restored: Annot[] = [];
      for (const change of step) {
        const was = change[from], goal = change[to];
        const i = list.findIndex(a => String(a.id) === change.id), live = list[i];
        if (!change.whole) {
          const keys = live ? Object.keys({...was, ...goal}).filter(k => same(live[k], was[k])) : [];
          for (const k of keys) if (k in goal) live[k] = clone(goal[k]); else delete live[k];
          if (keys.length) touched.push(live);
        } else if (goal && !live) {
          const back = clone(goal);
          list.splice(change.at, 0, back);
          touched.push(back); restored.push(back);
        } else if (!goal && live && same(copy(live), was)) {
          list.splice(i, 1);
          touched.push(live);
        }
      }
      return touched.length ? {list, touched, restored} : null;
    }
    /** Une étape devenue sans effet est oubliée : on passe à la suivante. */
    function travel(list: Annot[], back: boolean){
      const source = back ? past : future;
      for (let step = source.pop(); step; step = source.pop()) {
        const done = back ? apply(step, "after", "before", list) : apply(step, "before", "after", list);
        if (!done) continue;
        (back ? future : past).push(step);
        seen(done.list, a => !done.touched.includes(a));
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
