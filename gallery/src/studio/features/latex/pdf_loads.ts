// Dans pdf.js 6, le worker appartient à la tâche de chargement. Le document
// livré par sa promesse n'a plus de méthode destroy(). Garder la tâche
// jusqu'au remplacement effectif du PDF ou à la fermeture du lecteur.
interface Disposable {
  destroy?(): Promise<void> | void;
}

export interface PdfLoadingTask<T> extends Disposable {
  promise: Promise<T>;
}

type Use = "preview" | "notes";

async function destroy(resource: Disposable | null | undefined) {
  try { await resource?.destroy?.(); } catch { /* la page peut déjà être partie */ }
}

export function createPdfLoads<T extends Disposable>() {
  type Task = PdfLoadingTask<T>;
  const owned = new Map<Task, T | null>();
  const pending = new Map<Use, Task>();

  function release(task: Task) {
    const document = owned.get(task);
    if (!owned.delete(task)) return;
    // Les anciens lecteurs ne savaient fermer que le document résolu.
    void destroy(task.destroy ? task : document);
  }

  function cancelPending(use: Use) {
    const previous = pending.get(use);
    pending.delete(use);
    if (previous) release(previous);
  }

  async function load(use: Use, task: Task): Promise<T> {
    cancelPending(use);
    pending.set(use, task);
    owned.set(task, null);
    try {
      const document = await task.promise;
      if (!owned.has(task)) {
        if (!task.destroy) void destroy(document);
        throw new Error("Chargement du PDF interrompu");
      }
      owned.set(task, document);
      return document;
    } catch (error) {
      release(task);
      throw error;
    } finally {
      if (pending.get(use) === task) pending.delete(use);
    }
  }

  return {
    load,
    cancelPending,
    retire(document: T) {
      for (const [task, loaded] of owned) if (loaded === document) release(task);
    },
    close() {
      pending.clear();
      for (const task of owned.keys()) release(task);
    },
  };
}
