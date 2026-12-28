// L'extension d'Atelier dans Zotero : deux adresses sur son serveur local.
//
// La première fait chercher des PDF, suit la recherche et l'arrête. Zotero
// cherche et range, comme « Trouver le texte intégral ». Ici, seulement l'ordre,
// les égards dus à chaque site, et ce qui a été trouvé.
// GET  → { version, run, state, current, found, missed }
// POST { run, items: [{ id, library, key }] } → commence, à la place d'une autre
// POST { stop: true } → arrête
//
// La seconde range une référence dans une collection, ou l'en retire.
// POST { library, item, collection, on } → { version, collection: { id, key } }
// POST { library, item, create: nom } → la même, dans une collection neuve
// Refusé : { version, error: "missing" | "read-only" | "failed" }
/* global Zotero, URL, setTimeout, clearTimeout */

var PDFS = "/atelier/pdfs";
var FILE = "/atelier/file";
/** Entre deux demandes à un même site. */
var GAP = 1000;
/** Ce qu'on attend sur place ; au-delà, la référence repasse après les autres. */
var PATIENCE = 10000;
var LONGEST_WAIT = 10 * 60000;
/** Refus de suite avant de laisser un site tranquille. */
var REFUSALS = 5;
/** Fois qu'une référence repasse, et silences de doi.org : le réseau est coupé. */
var RETURNS = 3;
/** Aucune référence ne retient les autres plus longtemps. */
var ITEM_LIMIT = 5 * 60000;

var version = null;
var search = null;

/** Ce que le site demande d'attendre, ou `null` s'il n'en dit rien. */
function retryAfter({ xmlhttp }) {
  const value = xmlhttp?.headers?.get ? xmlhttp.headers.get("Retry-After") : xmlhttp?.getResponseHeader?.("Retry-After");
  if (!value) return null;
  const wait = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  return Number.isNaN(wait) ? null : Math.max(wait, GAP);
}

/** Un PDF arrivé entre-temps, et qui est bien sur le disque. */
async function hasPdf(item) {
  for (const file of await Zotero.Items.getAsync(item.getAttachments())) {
    if (file.isFileAttachment() && file.attachmentContentType === "application/pdf" && await file.fileExists()) return true;
  }
  return false;
}

class Search {
  constructor({ run, items }) {
    this.run = run;
    this.state = "running";
    this.current = null;
    this.found = [];
    this.missed = [];
    this.queue = items.map((ref) => ({ ...ref, returns: 0, after: 0 }));
    this.sites = new Map();
    this.stopped = new Promise((resolve) => { this.release = resolve; });
  }

  get running() { return this.state === "running"; }

  report() {
    const { run, state, current, found, missed } = this;
    return { run, state, current, found, missed };
  }

  end(state) {
    if (!this.running) return;
    this.state = state;
    this.current = null;
    this.release();
  }

  async pause(ms) {
    if (!(ms > 0)) return;
    let timer;
    await Promise.race([this.stopped, new Promise((resolve) => { timer = setTimeout(resolve, ms); })]);
    clearTimeout(timer);
  }

  async go() {
    let silences = 0;
    while (this.running && this.queue.length) {
      const ref = this.queue.shift();
      await this.pause(ref.after - Date.now());
      if (!this.running) return;
      this.current = ref.id;
      this.later = 0;
      this.offline = false;
      let found = false;
      try {
        found = await Promise.race([this.find(ref), this.pause(ITEM_LIMIT)]);
      } catch (error) {
        Zotero.logError(error);
      }
      if (found) this.found.push(ref.id);
      // Arrêtée en route, ou réseau coupé : pas cherchée, et non introuvable.
      if (!this.running) return;
      silences = !found && this.offline ? silences + 1 : 0;
      if (silences === RETURNS) return this.end("stopped");
      if (found || silences) continue;
      if (this.later && ref.returns < RETURNS) this.queue.push({ ...ref, returns: ref.returns + 1, after: this.later });
      else this.missed.push(ref.id);
    }
    this.end("done");
  }

  async find({ library, key }) {
    const home = Zotero.Libraries.get(library);
    if (!home || !home.filesEditable) return false;
    await home.waitForDataLoad("item");
    const item = await Zotero.Items.getByLibraryAndKeyAsync(library, key);
    if (!item || item.deleted) return false;
    if (!Zotero.Attachments.canFindFileForItem(item)) return hasPdf(item);
    const file = await Zotero.Attachments.addFileFromURLs(item, Zotero.Attachments.getFileResolvers(item), {
      onBeforeRequest: (url, sameSite) => this.before(url, sameSite),
      onRequestError: (error) => this.refused(error),
    });
    return !!file && file.attachmentContentType === "application/pdf";
  }

  /** Avant chaque demande. Une erreur ici la fait passer à l'adresse suivante. */
  async before(url, sameSite) {
    const host = new URL(url).hostname;
    let site = this.sites.get(host);
    if (!site) this.sites.set(host, site = { host, free: 0, refusals: 0, asked: false });
    this.site = null;
    // La dernière demande n'a pas été refusée.
    if (site.asked) site.refusals = 0;
    if (site.refusals >= REFUSALS) throw new Error(`Atelier : ${host} refuse, on ne lui demande plus rien`);
    const wait = site.free - Date.now();
    if (wait > PATIENCE) {
      this.later = Math.max(this.later, site.free);
      throw new Error(`Atelier : ${host} demande d’attendre`);
    }
    if (!sameSite) await this.pause(wait);
    if (!this.running) throw new Error("Atelier : recherche arrêtée");
    if (host !== "doi.org") site.free = Date.now() + GAP;
    site.asked = true;
    this.site = site;
  }

  /** `true` : redemander la même adresse. */
  refused(error) {
    const { site } = this;
    this.site = null;
    const silent = error instanceof Zotero.HTTP.TimeoutException || error.status === 0;
    if (!site || !(silent || error instanceof Zotero.HTTP.UnexpectedStatusException)) return false;
    site.asked = false;
    if (site.host === "doi.org") {
      this.offline ||= silent;
      return false;
    }
    site.refusals++;
    if (error.status !== 429 && !(error.status >= 500)) return false;
    const wait = retryAfter(error) ?? PATIENCE;
    if (wait > LONGEST_WAIT) site.refusals = REFUSALS;
    site.free = Date.now() + wait;
    return site.refusals < REFUSALS;
  }
}

const json = (body) => [200, "application/json", JSON.stringify({ version, ...body })];

function answerPdfs({ method, data }) {
  if (method === "POST") {
    if (data?.stop) search?.end("stopped");
    else if (data?.run && Array.isArray(data.items)) {
      search?.end("stopped");
      search = new Search(data);
      void search.go();
    } else return [400, "text/plain", "run and items expected\n"];
  }
  return json(search ? search.report() : { state: "idle" });
}

/** La collection où la référence est rangée, ou d'où elle est retirée. */
async function file({ library, item: key, collection, on, create }) {
  const home = Zotero.Libraries.get(library);
  if (!home) return { error: "missing" };
  if (!home.editable) return { error: "read-only" };
  await home.waitForDataLoad("collection");
  await home.waitForDataLoad("item");
  const item = await Zotero.Items.getByLibraryAndKeyAsync(library, key);
  // Demandée deux fois, une collection ne se crée qu'une.
  let place = create
    ? Zotero.Collections.getByLibrary(library).find(({ name }) => name === create)
    : Zotero.Collections.getByLibraryAndKey(library, collection);
  if (!item || item.deleted || place?.deleted || !(place || create)) return { error: "missing" };
  try {
    await Zotero.DB.executeTransaction(async () => {
      if (!place) {
        place = new Zotero.Collection();
        place.libraryID = library;
        place.name = create;
        // Zotero ne quitte pas ce qu'il montre pour elle.
        await place.save({ skipSelect: true });
      }
      if (create || on) item.addToCollection(place.id);
      else item.removeFromCollection(place.id);
      // Comme dans Zotero, ranger ne change pas la date de la référence.
      await item.save({ skipDateModifiedUpdate: true });
    });
  } catch (error) {
    // Rien ne reste à moitié fait dans la référence que Zotero a en mémoire.
    await item.reload(["collections"], true);
    throw error;
  }
  return { collection: { id: place.id, key: place.key } };
}

async function answerFile({ data }) {
  if (!data?.library || !data.item || !(data.collection || data.create)) return [400, "text/plain", "library, item and collection expected\n"];
  try {
    return json(await file(data));
  } catch (error) {
    Zotero.logError(error);
    return json({ error: "failed" });
  }
}

function serve(address, supportedMethods, answer) {
  const Endpoint = function () {};
  Endpoint.prototype = { supportedMethods, supportedDataTypes: ["application/json"], init: (request) => answer(request) };
  Zotero.Server.Endpoints[address] = Endpoint;
}

function startup(plugin) {
  version = plugin.version;
  serve(PDFS, ["GET", "POST"], answerPdfs);
  serve(FILE, ["POST"], answerFile);
}

function shutdown() {
  search?.end("stopped");
  search = null;
  delete Zotero.Server.Endpoints[PDFS];
  delete Zotero.Server.Endpoints[FILE];
}

function install() {}
function uninstall() {}
