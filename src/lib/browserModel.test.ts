import { beforeEach, describe, expect, it } from "vitest";
import {
  addressFrom, matchingLinks, mergeBookmarks, newPage, readBookmarks, readSearchEngine, readSession, readableAddress,
  retitle, samePage, searchUrl, siteOf, visit, writeSearchEngine, writeSession,
} from "./browserModel";

const link = (url: string, title = siteOf(url), ts = 1) => ({ url, title, ts });

beforeEach(() => localStorage.clear());

describe("addressFrom : une adresse, ou une recherche", () => {
  it.each([
    ["https://nsidc.org/data", "https://nsidc.org/data"],
    ["HTTP://Example.com", "HTTP://Example.com"],
    ["nsidc.org", "https://nsidc.org"],
    ["example.com:8080/a?b=1", "https://example.com:8080/a?b=1"],
    [" localhost:8888/lab ", "http://localhost:8888/lab"],
    ["127.0.0.1:5000", "http://127.0.0.1:5000"],
    ["192.168.1.20:3000/x", "http://192.168.1.20:3000/x"],
  ])("%s", (typed, url) => expect(addressFrom(typed)).toBe(url));

  it.each(["", "albédo de la neige", "localhost ne répond pas", "nsidc.org seaice", "MOD10A1", "localhosting"])(
    "« %s » se cherche", (typed) => expect(addressFrom(typed)).toBeNull());

  it("cherche avec le moteur gardé, Google sinon", () => {
    expect(searchUrl(readSearchEngine(), " neige & glace ")).toBe("https://www.google.com/search?q=neige%20%26%20glace");
    writeSearchEngine({ name: "DuckDuckGo", template: "https://duckduckgo.com/?q={searchTerms}" });
    expect(searchUrl(readSearchEngine(), "névé")).toBe("https://duckduckgo.com/?q=n%C3%A9v%C3%A9");
    localStorage.setItem("atelier-studio.browser.search", JSON.stringify({ name: "Cassé", template: "https://x.org" }));
    expect(readSearchEngine().name).toBe("Google");
  });
});

describe("lire une adresse", () => {
  it("sans protocole, sans www, sans paramètres, port compris", () => {
    expect(readableAddress("https://www.nsidc.org/data/seaice/?a=1#b")).toBe("nsidc.org/data/seaice");
    expect(readableAddress("http://localhost:8888/lab")).toBe("localhost:8888/lab");
    expect(readableAddress("https://fr.wikipedia.org/wiki/Alb%C3%A9do")).toBe("fr.wikipedia.org/wiki/Albédo");
    expect(readableAddress("https://x.org/%E0")).toBe("x.org/%E0");
    expect(readableAddress("pas une adresse")).toBe("pas une adresse");
    expect(siteOf("https://www.nsidc.org/data")).toBe("nsidc.org");
  });

  it("reconnaît la même page écrite autrement, pas une autre recherche", () => {
    expect(samePage("nsidc.org", "nsidc.org")).toBe(true);
    expect(samePage("https://nsidc.org", "http://www.nsidc.org/#haut")).toBe(true);
    expect(samePage("https://x.org/s?q=a", "https://x.org/s?q=b")).toBe(false);
    expect(samePage("http://localhost:3000/#/a", "http://localhost:3000/#/b")).toBe(false);
  });
});

describe("favoris et récents", () => {
  it("une page revue remonte, sans se dédoubler quand le site complète l'adresse", () => {
    const seen = visit(visit([link("https://a.org")], "https://nsidc.org", "nsidc.org", 2), "https://www.nsidc.org/", "nsidc.org", 3);
    expect(seen.map((item) => item.url)).toEqual(["https://www.nsidc.org/", "https://a.org"]);
    expect(retitle(seen, "https://www.nsidc.org/", "NSIDC")[0].title).toBe("NSIDC");
    expect(retitle(seen, "https://ailleurs.org", "Rien")).toBe(seen);
  });

  it("un import passe devant et n'ajoute pas deux fois la même adresse", () => {
    const merged = mergeBookmarks([link("https://b.org", "B"), link("https://b.org", "encore")], [link("https://a.org"), link("https://b.org")]);
    expect(merged.map((item) => item.title)).toEqual(["B", "a.org"]);
  });

  it("filtre par mots, sans accents, dans le titre ou l'adresse", () => {
    const links = [link("https://nsidc.org/data", "Données de neige"), link("https://openaltimetry.org", "OpenAltimetry")];
    expect(matchingLinks(links, "donnees nsidc")).toEqual([links[0]]);
    expect(matchingLinks(links, "altim")).toEqual([links[1]]);
    expect(matchingLinks(links, "  ")).toBe(links);
  });

  it("ignore ce qui n'est pas un lien", () => {
    localStorage.setItem("atelier-studio.browser.bookmarks", JSON.stringify([link("https://a.org"), { url: 3 }, null]));
    expect(readBookmarks()).toHaveLength(1);
    localStorage.setItem("atelier-studio.browser.bookmarks", "{");
    expect(readBookmarks()).toEqual([]);
  });
});

describe("la session", () => {
  it("rouvre les onglets et celui qui était devant", () => {
    const tabs = [newPage({ url: "https://a.org" }), newPage({ url: "https://b.org", title: "B" })];
    writeSession({ tabs, activeTabId: tabs[1].id });
    expect(readSession()).toEqual({ tabs, activeTabId: tabs[1].id });
    expect(tabs[0].title).toBe("a.org");
  });

  it("un onglet vide n'a pas de titre : son nom suit la langue de l'app", () => {
    localStorage.setItem("atelier-studio.browser.session", JSON.stringify({
      tabs: [{ id: "onglet-1", label: "embedded-browser-onglet1x", title: "Nouvel onglet", url: null, input: "" }], activeTabId: "absent",
    }));
    const { tabs, activeTabId } = readSession();
    expect(tabs).toEqual([{ id: "onglet-1", label: "embedded-browser-onglet1x", title: "", url: null, input: "" }]);
    expect(activeTabId).toBe("onglet-1");
  });

  it("sans session, un onglet vide", () => {
    expect(readSession().tabs).toHaveLength(1);
  });
});
