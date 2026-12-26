// L'extension de Zotero, jouée devant un faux Zotero : mêmes fonctions, mêmes
// arguments, et la même façon de réessayer une adresse trois fois.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createContext, runInContext } from "node:vm";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const CODE = readFileSync(resolve("zotero-extension/bootstrap.js"), "utf8");
const MANIFEST = JSON.parse(readFileSync(resolve("zotero-extension/manifest.json"), "utf8"));
const UPDATES = JSON.parse(readFileSync(resolve("zotero-extension/updates.json"), "utf8"));

class UnexpectedStatusException extends Error {
  constructor(public status: number, public xmlhttp: object = {}) { super(`HTTP ${status}`); }
}
class TimeoutException extends Error {}
/** Ce que répond une adresse : un type de fichier, ou une erreur. */
type Reply = string | Error | Promise<string>;
type Item = { urls: string[]; files?: { type: string; there: boolean }[]; deleted?: boolean };

function zotero(items: Record<string, Item>, site: (url: string, time: number) => Reply, library: object | false = { filesEditable: true }) {
  const asked: { url: string; at: number }[] = [];
  const file = ({ type, there }: { type: string; there: boolean }) => ({ attachmentContentType: type, isFileAttachment: () => true, fileExists: async () => there });
  const Zotero = {
    HTTP: { UnexpectedStatusException, TimeoutException },
    Server: { Endpoints: {} as Record<string, new () => { init: (request: object) => [number, string, string] }> },
    logError: vi.fn(),
    Libraries: { get: () => library && { waitForDataLoad: async () => {}, ...library } },
    Items: {
      getByLibraryAndKeyAsync: async (_: number, key: string) => (items[key] ? { ...items[key], getAttachments: () => (items[key].files ?? []).map(file) } : false),
      getAsync: async (files: object[]) => files,
    },
    Attachments: {
      canFindFileForItem: (item: Item) => !item.files?.length && item.urls.length > 0,
      getFileResolvers: (item: Item) => item.urls,
      async addFileFromURLs(_: Item, urls: string[], on: { onBeforeRequest: (url: string, same?: boolean) => Promise<void>; onRequestError: (e: Error) => boolean }) {
        for (const url of urls) {
          for (let tries = 3; tries-- > 0;) {
            try {
              await on.onBeforeRequest(url, false);
              asked.push({ url, at: Date.now() });
              const reply = await site(url, Date.now());
              if (reply instanceof Error) throw reply;
              if (reply) return { attachmentContentType: reply };
            } catch (error) {
              if (on.onRequestError(error as Error)) continue;
            }
            break;
          }
        }
        return false;
      },
    },
  };
  const scope = createContext({ Zotero, URL, setTimeout, clearTimeout, Promise, Date }) as Record<string, any>;
  runInContext(CODE, scope);
  scope.startup({ version: "1.0.0" });
  const call = (method: string, data: object | null = null) => {
    const [status, , body] = new Zotero.Server.Endpoints["/atelier/pdfs"]().init({ method, data });
    return status === 200 ? JSON.parse(body) : status;
  };
  const refs = Object.keys(items).map((key, i) => ({ id: i + 1, library: 1, key }));
  return { Zotero, scope, asked, call, start: () => call("POST", { run: "r1", items: refs }), report: () => call("GET") };
}

const PDF = "application/pdf";
const at = (host: string, count = 1): Record<string, Item> => Object.fromEntries(Array.from({ length: count }, (_, i) => [`K${i + 1}`, { urls: [`https://${host}/${i + 1}`] }]));
beforeEach(() => void vi.useFakeTimers({ now: 1_000_000 }));
afterEach(() => void vi.useRealTimers());
const pass = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

it("répond sur le serveur local de Zotero, et s'en retire", () => {
  const { Zotero, scope, call, report } = zotero({}, () => PDF);
  expect(report()).toEqual({ version: "1.0.0", state: "idle" });
  expect(call("POST", { run: "r1" })).toBe(400);
  const endpoint = new Zotero.Server.Endpoints["/atelier/pdfs"]() as any;
  // Zotero compte les paramètres pour savoir comment l'appeler.
  expect([endpoint.init.length, endpoint.supportedMethods, endpoint.supportedDataTypes]).toEqual([1, ["GET", "POST"], ["application/json"]]);
  scope.shutdown();
  expect(Zotero.Server.Endpoints).toEqual({});
});

it("cherche une référence après l'autre, et dit où elle en est", async () => {
  let give!: (type: string) => void;
  const { start, report } = zotero({ ...at("a.org"), K2: { urls: ["https://b.org/2"] }, K3: { urls: ["https://c.org/3"] } }, (url) => (
    url.includes("a.org") ? new Promise<string>((resolve) => { give = resolve; }) : url.includes("b.org") ? "" : "application/epub+zip"));
  expect(start()).toMatchObject({ run: "r1", state: "running", found: [], missed: [] });
  await pass();
  expect(report().current).toBe(1);
  give(PDF);
  await pass();
  // Un EPUB n'est pas le PDF demandé.
  expect(report()).toEqual({ version: "1.0.0", run: "r1", state: "done", current: null, found: [1], missed: [2, 3] });
});

it("ne touche pas à ce qui a déjà un PDF, ni à ce qu'elle ne peut pas ranger", async () => {
  const items: Record<string, Item> = {
    HAS: { urls: ["https://a.org/1"], files: [{ type: PDF, there: true }] },
    LOST: { urls: ["https://a.org/2"], files: [{ type: PDF, there: false }] },
    TRASH: { urls: ["https://a.org/3"], deleted: true },
    NOWHERE: { urls: [] },
  };
  const mine = zotero(items, () => PDF);
  mine.start();
  await pass();
  expect(mine.asked).toEqual([]);
  expect(mine.report()).toMatchObject({ state: "done", found: [1], missed: [2, 3, 4] });

  const readOnly = zotero(at("a.org"), () => PDF, { filesEditable: false });
  readOnly.start();
  await pass();
  expect([readOnly.asked, readOnly.report().missed]).toEqual([[], [1]]);
});

it("laisse une seconde entre deux demandes au même site, sauf doi.org", async () => {
  const { start, asked, report } = zotero({ ...at("a.org", 3), K4: { urls: ["https://doi.org/x"] }, K5: { urls: ["https://doi.org/y"] } }, () => PDF);
  start();
  await pass(5000);
  expect(asked.map((one) => one.at - 1_000_000)).toEqual([0, 1000, 2000, 2000, 2000]);
  expect(report().found).toEqual([1, 2, 3, 4, 5]);
});

it("n'insiste plus auprès d'un site qui refuse cinq fois de suite", async () => {
  const refuses = zotero(at("a.org", 9), () => new UnexpectedStatusException(403));
  refuses.start();
  await pass(20_000);
  expect(refuses.asked).toHaveLength(5);
  expect(refuses.report()).toMatchObject({ state: "done", missed: [1, 2, 3, 4, 5, 6, 7, 8, 9] });

  // Une réponse entre deux refus remet le compte à zéro.
  const moody = zotero(at("a.org", 9), (url) => (url.endsWith("/4") ? PDF : new UnexpectedStatusException(403)));
  moody.start();
  await pass(20_000);
  expect(moody.asked).toHaveLength(9);
});

it("attend sur place dix secondes au plus ; sinon la référence repasse après les autres", async () => {
  const busy = (after?: string) => new UnexpectedStatusException(429, { headers: { get: () => after ?? null } });
  const short = zotero(at("a.org"), (_, now) => (now < 1_010_000 ? busy() : PDF));
  short.start();
  await pass(10_000);
  expect(short.report().found).toEqual([1]);

  vi.setSystemTime(1_000_000);
  const long = zotero({ ...at("a.org", 2), K3: { urls: ["https://b.org/3"] } }, (url, now) => (url.includes("a.org") && now < 1_060_000 ? busy("60") : PDF));
  long.start();
  await pass(100);
  expect(long.report()).toMatchObject({ state: "running", found: [3], missed: [] });
  await pass(62_000);
  expect(long.report()).toMatchObject({ state: "done", found: [3, 1, 2], missed: [] });
  expect(long.asked.filter(({ url }) => url.includes("a.org"))).toHaveLength(3);
});

it("s'arrête sur demande ; ce qui n'a pas été cherché n'est pas introuvable", async () => {
  const { start, call, report, asked } = zotero(at("a.org", 5), (url) => (url.endsWith("/1") ? "" : PDF));
  start();
  await pass(1500);
  expect(call("POST", { stop: true })).toMatchObject({ state: "stopped", current: null, found: [2], missed: [1] });
  await pass(60_000);
  expect([asked.length, report().state]).toEqual([2, "stopped"]);
});

it("réseau coupé : elle s'arrête au lieu de dire tout introuvable", async () => {
  const { start, report } = zotero(at("doi.org", 30), () => new UnexpectedStatusException(0));
  start();
  await pass(1000);
  expect(report()).toMatchObject({ state: "stopped", found: [], missed: [] });
  // Un DOI faux, lui, est bien introuvable.
  const wrong = zotero(at("doi.org", 4), () => new UnexpectedStatusException(404));
  wrong.start();
  await pass(1000);
  expect(wrong.report()).toMatchObject({ state: "done", missed: [1, 2, 3, 4] });
});

it("une référence qui ne répond jamais ne retient pas les autres", async () => {
  const { start, report } = zotero({ ...at("a.org"), K2: { urls: ["https://b.org/2"] } }, (url) => (url.includes("a.org") ? new Promise<string>(() => {}) : PDF));
  start();
  await pass(5 * 60_000);
  expect(report()).toMatchObject({ state: "done", found: [2], missed: [1] });
});

it("le fichier de mises à jour parle de la même extension", () => {
  const { id, strict_min_version, strict_max_version } = MANIFEST.applications.zotero;
  expect(UPDATES.addons[id].updates).toEqual([{ version: MANIFEST.version, applications: { zotero: { strict_min_version, strict_max_version } } }]);
});
