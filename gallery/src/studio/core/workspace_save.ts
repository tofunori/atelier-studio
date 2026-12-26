/** Enregistrement des Notes et du tableau autonome. Le masquage de la page
 * avance l'écriture. Seul le reçu portant la dernière saisie la valide. */
interface WorkspaceSaveOptions {
  kind: "notes" | "board";
  version: string;
  read: () => {markdown: string} | {snapshot: unknown};
  notice: (text: string | null, options?: {
    busy?: boolean;
    error?: boolean;
    action?: {label: string; run: () => void};
  }) => void;
}

export function createWorkspaceSave({kind, version, read, notice}: WorkspaceSaveOptions) {
  const writer = typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : crypto.getRandomValues(new Uint32Array(4)).join("-");
  const url = "/" + kind + "/save";
  const notes = kind === "notes";
  let timer: number | undefined;
  let generation = 0;
  let confirmed = 0;
  let sequence = 0;
  let sending: number | null = null;
  let refused: number | null = null;
  let conflict: {version: string; rescued: number} | null = null;
  let disposed = false;

  function schedule(delay: number) {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => void save(), delay);
  }
  function keepMine() {
    if (!conflict || disposed) return;
    version = conflict.version;
    conflict = null;
    void save();
  }
  async function save(leaving = false) {
    if (disposed || generation === confirmed || sending === generation || refused === generation) return;
    if (conflict && (!leaving || generation === conflict.rescued)) return;
    window.clearTimeout(timer);
    const sent = generation;
    const order = ++sequence;
    sending = sent;
    const stop = new AbortController();
    const deadline = window.setTimeout(() => stop.abort(), 30_000);
    try {
      const body = JSON.stringify({...read(), base: version, writer, sequence: order});
      // Une requête partie avant le masquage doit aussi pouvoir finir. La
      // limite de keepalive (octets) est partagée entre requêtes de la page.
      const limit = 60 * 1024;
      const small = body.length < limit && (body.length * 3 < limit || new Blob([body]).size < limit);
      const response = await fetch(url, {
        method: "POST", headers: {"Content-Type": "application/json"}, body,
        keepalive: small,
        signal: stop.signal,
      });
      if (disposed || order !== sequence) return;
      if (response.status === 413 || response.status === 422) {
        if (sent !== generation) return;
        refused = sent;
        const reason = response.status === 413
          ? "Document trop volumineux. Réduisez sa taille avant de réessayer."
          : "Le fichier sur le disque est illisible. Conservez une copie de vos modifications.";
        notice((notes ? "Notes non enregistrées. " : "Tableau non enregistré. ") + reason, {error: true});
        return;
      }
      const data = await response.json();
      if (disposed || order !== sequence) return;
      if (!data || typeof data.version !== "string" || !data.version) throw new Error("Version absente");
      if (response.status === 409) {
        const copy = typeof data.rescue === "string" ? " Copie dans " + data.rescue + "." : " Copie de secours impossible.";
        conflict = {version: data.version, rescued: data.rescue ? sent : -1};
        const warning = notes
          ? "notes.md a changé ailleurs. Ta version reste ici, non enregistrée."
          : "Le tableau a changé dans une autre fenêtre. Ces modifications ne sont pas enregistrées.";
        const backup = notes ? "notes.md.bak" : "board.tldr.json.bak";
        notice(warning + copy + " Garder ta version déplacera l’autre dans " + backup + ".", {
          error: true, action: {label: notes ? "Garder cette version" : "Garder ce tableau", run: keepMine},
        });
        return;
      }
      if (!response.ok || data.ok !== true) throw new Error("Écriture non confirmée");
      version = data.version;
      confirmed = sent;
      conflict = null;
      if (confirmed === generation) notice(null);
    } catch (error) {
      if (disposed || order !== sequence || conflict) return;
      console.warn(url, error);
      notice(notes ? "Notes non enregistrées, nouvel essai…" : "Tableau non enregistré, nouvel essai…", {busy: true});
      if (sent === generation) schedule(5000);
    } finally {
      window.clearTimeout(deadline);
      if (order === sequence) sending = null;
    }
  }

  const hide = () => { void save(true); };
  const visibility = () => { if (document.visibilityState === "hidden") hide(); };
  const beforeUnload = (event: BeforeUnloadEvent) => {
    if (generation === confirmed) return;
    hide();
    event.preventDefault();
    event.returnValue = "";
  };
  window.addEventListener("pagehide", hide);
  document.addEventListener("visibilitychange", visibility);
  window.addEventListener("beforeunload", beforeUnload);

  return {
    changed() {
      if (disposed) return;
      generation++;
      if (!conflict) schedule(1000);
    },
    dispose() {
      disposed = true;
      window.clearTimeout(timer);
      window.removeEventListener("pagehide", hide);
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("beforeunload", beforeUnload);
    },
  };
}
