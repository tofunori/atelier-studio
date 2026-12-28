// L'extension de Zotero range une référence : jouée devant un faux Zotero, qui
// n'écrit que dans une transaction, et la défait si elle échoue.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createContext, runInContext } from "node:vm";
import { expect, it, vi } from "vitest";

const CODE = readFileSync(resolve("zotero-extension/bootstrap.js"), "utf8");

function zotero({ editable = true, refuse = false } = {}) {
  let inside = false;
  const saves: { what: string; options: object }[] = [];
  const collections = [{ id: 7, key: "COLFIRN1", name: "Névés" }, { id: 8, key: "SOUSCOLL", name: "Fonte", parentID: 7 }, { id: 9, key: "CORBEIL1", name: "Vieux", deleted: true }] as any[];
  const item = {
    /** Ce que Zotero a écrit, et ce qu'il montre. */
    written: [8], shown: [8],
    addToCollection(id: number) { if (!this.shown.includes(id)) this.shown = [...this.shown, id]; },
    removeFromCollection(id: number) { this.shown = this.shown.filter((one) => one !== id); },
    async save(options: object) {
      if (!inside) throw new Error("hors transaction");
      if (refuse) throw new Error("base occupée");
      if (String(this.shown) === String(this.written)) return;
      saves.push({ what: "item", options });
      this.written = this.shown;
    },
    async reload() { this.shown = this.written; },
  };
  const Zotero = {
    Server: { Endpoints: {} as Record<string, new () => any> },
    logError: vi.fn(),
    Libraries: { get: (id: number) => id === 1 && { editable, waitForDataLoad: async () => {} } },
    Items: { getByLibraryAndKeyAsync: async (_: number, key: string) => (key === "REGEL022" ? item : key === "JETEE001" ? { deleted: true } : false) },
    Collections: {
      getByLibrary: () => collections.filter((one) => !one.parentID && !one.deleted),
      getByLibraryAndKey: (_: number, key: string) => collections.find((one) => one.key === key) ?? false,
    },
    Collection: function (this: any) {
      this.save = async (options: object) => {
        if (!inside) throw new Error("hors transaction");
        Object.assign(this, { id: 10, key: "NEUVE001" });
        collections.push(this);
        saves.push({ what: `${this.name} dans ${this.libraryID}`, options });
      };
    },
    DB: {
      async executeTransaction(work: () => Promise<void>) {
        const before = [...collections];
        inside = true;
        try {
          await work();
        } catch (error) {
          collections.splice(0, collections.length, ...before);
          throw error;
        } finally {
          inside = false;
        }
      },
    },
  };
  const scope = createContext({ Zotero, URL, setTimeout, clearTimeout }) as Record<string, any>;
  runInContext(CODE, scope);
  scope.startup({ version: "1.1.0" });
  const endpoint = new Zotero.Server.Endpoints["/atelier/file"]();
  const file = async (more: object) => {
    const [status, , body] = await endpoint.init({ method: "POST", data: { library: 1, item: "REGEL022", ...more } });
    return status === 200 ? JSON.parse(body) : status;
  };
  return { Zotero, endpoint, item, collections, saves, file };
}

it("range, retire, et rend la collection ; la date de la référence ne bouge pas", async () => {
  const { endpoint, item, saves, file } = zotero();
  // Zotero compte les paramètres pour savoir comment l'appeler.
  expect([endpoint.init.length, endpoint.supportedMethods, endpoint.supportedDataTypes]).toEqual([1, ["POST"], ["application/json"]]);
  expect(await file({ collection: "COLFIRN1", on: true })).toEqual({ version: "1.1.0", collection: { id: 7, key: "COLFIRN1" } });
  expect(item.written).toEqual([8, 7]);
  await file({ collection: "SOUSCOLL", on: false });
  expect(item.written).toEqual([7]);
  // Déjà fait : rien ne s'écrit.
  await file({ collection: "COLFIRN1", on: true });
  expect(saves).toEqual([{ what: "item", options: { skipDateModifiedUpdate: true } }, { what: "item", options: { skipDateModifiedUpdate: true } }]);
});

it("crée une collection avec la référence dedans, une seule fois par nom", async () => {
  const { item, collections, saves, file } = zotero();
  const made = { version: "1.1.0", collection: { id: 10, key: "NEUVE001" } };
  expect(await file({ create: "Albédo" })).toEqual(made);
  expect(saves[0]).toEqual({ what: "Albédo dans 1", options: { skipSelect: true } });
  expect(item.written).toEqual([8, 10]);
  expect(await file({ create: "Albédo" })).toEqual(made);
  expect(collections).toHaveLength(4);
});

it("dit ce qui l'empêche, et ne laisse rien à moitié", async () => {
  const { file } = zotero();
  for (const lost of [{ library: 5, collection: "COLFIRN1" }, { item: "INCONNUE", collection: "COLFIRN1" }, { item: "JETEE001", collection: "COLFIRN1" }, { collection: "INCONNUE" }, { collection: "CORBEIL1" }]) {
    expect(await file({ on: true, ...lost })).toEqual({ version: "1.1.0", error: "missing" });
  }
  expect(await file({})).toBe(400);
  expect(await zotero({ editable: false }).file({ collection: "COLFIRN1", on: true })).toEqual({ version: "1.1.0", error: "read-only" });

  const busy = zotero({ refuse: true });
  expect(await busy.file({ create: "Albédo" })).toEqual({ version: "1.1.0", error: "failed" });
  expect([busy.item.shown, busy.collections.length, busy.Zotero.logError.mock.calls.length]).toEqual([[8], 3, 1]);
});
