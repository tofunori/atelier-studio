// Images collées (2026-12-23) : une image part avec le message où on l'a
// collée, même envoyé avant qu'elle soit enregistrée ; elle reste dans sa
// conversation, et se revoit quand on rouvre Atelier.
import { act, fireEvent, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => false,
  invoke: vi.fn(async (cmd: string) => {
    if (cmd === "sidecar_port") return { port: 4242, token: "tok-fixture" };
    if (cmd === "start_atelier") return "http://127.0.0.1:18790/";
    return null;
  }),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(async () => null), confirm: vi.fn(async () => true) }));
vi.mock("./lib/notify", () => ({
  init: vi.fn(async () => {}),
  notifyRunDone: vi.fn(async () => {}),
  notifyReview: vi.fn(async () => {}),
}));
const effacees = new Set<string>();
vi.mock("./lib/localImage", () => ({
  localImagePreviewUrl: vi.fn(async (path: string) => {
    if (effacees.has(path)) throw new Error("Could not inspect image");
    return `disque:${path}`;
  }),
  saveLocalImageToGallery: vi.fn(),
}));

import { t } from "./lib/i18n";
import {
  THREAD_A, THREAD_B, bubbles, comeBack, composer, cut, installAppHarness, mountApp, notice, openThread, push,
  relaunch, selectThread, sent, serverMeta, settle, type,
} from "./test/appHarness";
import { flushMicrotasks, type FakeWS } from "./test/fixtures/sidecar";

installAppHarness(() => {
  let count = 0;
  URL.createObjectURL = (file) => `blob:${(file as File).name}#${++count}`;
  URL.revokeObjectURL = () => {};
  effacees.clear();
});

const image = (name = "image.png") => new File(["png"], name, { type: "image/png" });

async function paste(...files: File[]) {
  fireEvent.paste(composer(), { clipboardData: {
    items: files.map((file) => ({ type: file.type, getAsFile: () => file })),
    getData: () => "",
  } });
  await act(async () => { await vi.advanceTimersByTimeAsync(20); await flushMicrotasks(6); });
}

const saves = (sock: FakeWS) => sent(sock, "saveImage");
const lastSave = (sock: FakeWS) => saves(sock)[saves(sock).length - 1];

/** Le serveur a écrit l'image demandée en dernier. */
async function saved(sock: FakeWS, name: string) {
  await push(sock, { type: "imageSaved", path: `/collees/${name}`, requestId: lastSave(sock)?.requestId });
  await settle();
}

async function refused(sock: FakeWS, message: string) {
  await push(sock, { type: "error", requestType: "saveImage", requestId: lastSave(sock)?.requestId, message });
  await settle();
}

const sources = (selector: string) =>
  [...document.querySelectorAll<HTMLImageElement>(selector)].map((element) => element.getAttribute("src"));
/** Aperçus des images jointes au message qu'on écrit. */
const attached = () => sources(".composer .tile-thumb img");
/** Images montrées dans la conversation. */
const pictures = () => sources(".messages .picture-thumb img");
const files = () => [...document.querySelectorAll(".messages .margin-document .margin-name")].map((node) => node.textContent);

describe("envoyer aussitôt après avoir collé", () => {
  it("le message attend son image et part avec elle", async () => {
    const { sock } = await mountApp();
    await openThread(sock);
    await paste(image());
    await type("décris cette carte");
    expect(sent(sock, "send")).toEqual([]);
    expect(composer().value).toBe("décris cette carte");
    await saved(sock, "carte.png");
    const [message] = sent(sock, "send");
    expect(message.prompt).toMatch(/\/collees\/carte\.png[\s\S]*décris cette carte$/);
    expect(message.displayEvent).toMatchObject({ text: "décris cette carte", imagePaths: ["/collees/carte.png"] });
    expect(composer().value).toBe("");
    expect(attached()).toEqual([]);
    expect(bubbles()).toEqual(["décris cette carte"]);
    expect(pictures()).toEqual(["blob:image.png#1"]);
  });

  it("part une seule fois, tel qu'il se lit quand l'image est prête", async () => {
    const { sock } = await mountApp();
    await openThread(sock);
    await paste(image());
    await type("décris cette carte");
    await type("décris cette carte de 2014");
    await saved(sock, "carte.png");
    expect(sent(sock, "send").map((message) => message.displayEvent.text)).toEqual(["décris cette carte de 2014"]);
  });

  it("une relance mise en file garde son image", async () => {
    const { sock } = await mountApp();
    await openThread(sock);
    await push(sock, { type: "event", threadId: "thread-A", event: { kind: "started", meta: serverMeta("s", 1, { durable: false }) } });
    await paste(image());
    await type("puis celle-ci");
    await saved(sock, "carte.png");
    await push(sock, { type: "event", threadId: "thread-A", event: { kind: "done", ok: true, result: "", meta: serverMeta("d", 2) } });
    await settle();
    expect(sent(sock, "send").map((message) => message.displayEvent.imagePaths)).toEqual([["/collees/carte.png"]]);
  });

  it("l'image retirée pendant l'attente, le message reste dans le champ", async () => {
    const { sock } = await mountApp();
    await openThread(sock);
    await paste(image());
    await type("décris cette carte");
    fireEvent.click(document.querySelector(".composer .tile-remove")!);
    await settle();
    await saved(sock, "carte.png");
    expect(sent(sock, "send")).toEqual([]);
    expect(composer().value).toBe("décris cette carte");
    expect(attached()).toEqual([]);
  });
});

describe("changer de conversation pendant l'enregistrement", () => {
  it("l'image reste dans la sienne", async () => {
    const { sock } = await mountApp();
    await openThread(sock);
    await paste(image());
    await selectThread(THREAD_B.title);
    await saved(sock, "carte.png");
    expect(attached()).toEqual([]);
    await selectThread(THREAD_A.title);
    expect(attached()).toEqual(["blob:image.png#1"]);
    await type("décris cette carte");
    expect(sent(sock, "send").map((message) => [message.threadId, message.displayEvent.imagePaths]))
      .toEqual([["thread-A", ["/collees/carte.png"]]]);
  });

  it("le message qui l'attendait ne part pas dans l'autre", async () => {
    const { sock } = await mountApp();
    await openThread(sock);
    await paste(image());
    await type("décris cette carte");
    await selectThread(THREAD_B.title);
    await saved(sock, "carte.png");
    expect(sent(sock, "send")).toEqual([]);
    expect(composer().value).toBe("");
    await selectThread(THREAD_A.title);
    expect(composer().value).toBe("décris cette carte");
    expect(attached()).toEqual(["blob:image.png#1"]);
  });
});

describe("plusieurs images", () => {
  it("chacune a son aperçu, et toutes partent dans l'ordre", async () => {
    const { sock } = await mountApp();
    await openThread(sock);
    await paste(image("a.png"), image("b.png"));
    expect(attached()).toEqual(["blob:a.png#1", "blob:b.png#2"]);
    await saved(sock, "1.png");
    await saved(sock, "2.png");
    expect(attached()).toEqual(["blob:a.png#1", "blob:b.png#2"]);
    await type("compare-les");
    expect(sent(sock, "send")[0].displayEvent.imagePaths).toEqual(["/collees/1.png", "/collees/2.png"]);
    expect(pictures()).toEqual(["blob:a.png#1", "blob:b.png#2"]);
  });

  it("une capture offerte en deux formats ne compte qu'une fois", async () => {
    const { sock } = await mountApp();
    await openThread(sock);
    await paste(image("image.png"), new File(["jpeg"], "image.jpeg", { type: "image/jpeg" }));
    expect(attached()).toEqual(["blob:image.png#1"]);
    await saved(sock, "1.png");
    expect(saves(sock)).toHaveLength(1);
  });
});

describe("un enregistrement qui n'aboutit pas", () => {
  it("retire l'image, dit pourquoi et garde le message", async () => {
    const { sock } = await mountApp();
    await openThread(sock);
    await paste(image());
    await type("décris cette carte");
    await refused(sock, "Le disque est plein.");
    expect(notice()).toBe(t("app.image-refused", { reason: "Le disque est plein." }));
    expect(attached()).toEqual([]);
    expect(sent(sock, "send")).toEqual([]);
    expect(composer().value).toBe("décris cette carte");
  });

  it("une figure de cahier refusée ne donne pas son nom à l'image suivante", async () => {
    const { sock } = await mountApp();
    await openThread(sock);
    const detail = { dataURL: "data:image/png;base64,AA", name: "Figure 3 annotée", text: "1. l'axe déborde", accepted: false };
    await act(async () => { window.dispatchEvent(new CustomEvent("notebook-figure-to-chat", { detail })); await flushMicrotasks(6); });
    expect(detail.accepted).toBe(true);
    await refused(sock, "Le disque est plein.");
    await paste(image());
    await saved(sock, "carte.png");
    await type("décris cette carte");
    expect(sent(sock, "send")[0].prompt).not.toContain("l'axe déborde");
  });

  it("connexion coupée : l'image repart au retour, et le message avec elle", async () => {
    const { sock } = await mountApp();
    await openThread(sock);
    await paste(image());
    await type("décris cette carte");
    await cut(sock);
    const back = await comeBack();
    expect(saves(back)).toHaveLength(1);
    await saved(back, "carte.png");
    expect(sent(back, "send").map((message) => message.displayEvent.imagePaths)).toEqual([["/collees/carte.png"]]);
  });

  it("une image qui coupe la connexion chaque fois qu'elle part n'y retourne pas", async () => {
    const { sock } = await mountApp();
    await openThread(sock);
    await paste(image());
    await cut(sock);
    const again = await comeBack();
    await cut(again);
    const back = await comeBack(undefined, 2000);
    expect(saves(back)).toEqual([]);
    expect(attached()).toEqual([]);
    expect(notice()).toBe(t("app.image-refused", { reason: t("app.image-cut") }));
  });

  it("une image trop lourde est refusée avant de partir", async () => {
    const { sock } = await mountApp();
    await openThread(sock);
    const heavy = image("panorama.png");
    Object.defineProperty(heavy, "size", { value: 61 * 2 ** 20 });
    await paste(heavy);
    expect(saves(sock)).toEqual([]);
    expect(attached()).toEqual([]);
    expect(notice()).toBe(t("app.image-refused", { reason: t("app.image-too-large", { size: 61, max: 48 }) }));
  });
});

describe("rouvrir Atelier", () => {
  const history = (sock: FakeWS, user: Record<string, unknown>) => push(sock, { type: "history", threadId: "thread-A", events: [
    { kind: "user", ...user, meta: serverMeta("u", 1, { origin: "user", messageId: "m-1" }) },
    { kind: "text", text: "Une carte de l'albédo.", meta: serverMeta("r", 2) },
    { kind: "done", ok: true, result: "", meta: serverMeta("d", 3) },
  ] });

  it("un message fait d'une image seule est toujours là", async () => {
    const { sock } = await mountApp();
    await openThread(sock);
    await history(sock, { text: "", imagePaths: ["/collees/carte.png"] });
    await settle();
    expect(pictures()).toEqual(["disque:/collees/carte.png"]);
  });

  it("les images se revoient, avec le fichier joint au même message", async () => {
    const { sock } = await mountApp();
    await openThread(sock);
    await history(sock, {
      text: "compare", label: "notes.pdf", files: [{ name: "notes.pdf", path: "/projet/notes.pdf", kind: "file" }],
      imagePaths: ["/collees/1.png", "/collees/2.png"],
    });
    await settle(8);
    expect(pictures()).toEqual(["disque:/collees/1.png", "disque:/collees/2.png"]);
    expect(files()).toEqual(["notes.pdf"]);
  });

  it("une image effacée du disque garde sa place, avec son nom", async () => {
    const { sock } = await mountApp();
    await openThread(sock);
    effacees.add("/collees/coller-1787605830634.png");
    await history(sock, { text: "", imagePaths: ["/collees/coller-1787605830634.png"] });
    await settle();
    expect(pictures()).toEqual([]);
    expect(screen.getByRole("img", { name: t("chat.image-unavailable", { name: t("context.pasted-image") }) })).toBeTruthy();
  });

  it("une image collée dans un message pas encore envoyé retrouve son aperçu", async () => {
    const { utils, sock } = await mountApp();
    await openThread(sock);
    await paste(image());
    await saved(sock, "coller-1787605830634.png");
    await paste(image());
    const next = await relaunch(utils);
    await selectThread(THREAD_A.title);
    await settle();
    // celle qui n'avait pas fini de s'enregistrer n'a pas de fichier à relire
    expect(attached()).toEqual(["disque:/collees/coller-1787605830634.png"]);
    await type("décris cette carte");
    expect(sent(next.sock, "send")[0].displayEvent.imagePaths).toEqual(["/collees/coller-1787605830634.png"]);
  });
});

describe("une figure prise dans la page Word", () => {
  const WORD = "/Users/test/projet/these.docx (p206) : figure « Figure 2.4. Comparaison des capteurs. »\nDans le document, atelier_docx la désigne par paragraph=p206, image=1.";
  /** Ce que la page Word demande, comme le fait son iframe. */
  async function join(image: string, note?: string) {
    const frame = document.querySelector("iframe")!;
    const nonce = new URLSearchParams(new URL(frame.src).hash.slice(1)).get("atelier_nonce");
    await act(async () => {
      window.dispatchEvent(new MessageEvent("message", {
        data: { type: "atelier-add-to-chat", nonce, text: note ? `${WORD}\nCommentaire : ${note}` : WORD, path: "/Users/test/projet/these.docx", name: "Figure 2.4", image, ...(note ? { note } : {}), requestId: `${image}${note}` },
        origin: "http://127.0.0.1:18790", source: frame.contentWindow,
      }));
      await flushMicrotasks(6);
    });
  }
  const PNG = "data:image/png;base64,iVBORw0KGgo=", AFTER = "data:image/png;base64,iVBORw0KGgoAAAA=";
  /** Les deux lignes de chaque tuile : la note puis la figure, sinon la figure et son document. */
  const tiles = () => [...document.querySelectorAll(".composer .tile.is-picture")].map((tile) =>
    [".tile-top", ".tile-sub"].map((line) => tile.querySelector(line)?.textContent));

  it("attend dans la boîte du chat, puis part avec son image et sa place", async () => {
    const { sock } = await mountApp();
    await openThread(sock);
    const told = vi.spyOn(document.querySelector("iframe")!.contentWindow!, "postMessage");
    const waiting = () => told.mock.calls.map(([message]) => message).filter((m) => m.type === "atelier-chat-pending").pop()?.texts;
    await join(PNG);
    expect(tiles()).toEqual([["Figure 2.4", "these.docx"]]);
    expect(attached()).toEqual([PNG]);
    expect(sent(sock, "send")).toEqual([]);
    // La page garde le numéro de la figure, avant même que l'image soit rangée.
    expect(waiting()).toEqual([WORD]);
    expect(lastSave(sock).dataURL).toBe(PNG);
    await saved(sock, "coller-1.png");
    expect(waiting()).toEqual([WORD]);
    await type("change les couleurs");
    const [message] = sent(sock, "send");
    expect(message.prompt).toBe(`${WORD}\nSon image : /collees/coller-1.png\nLis ce fichier image (outil Read) avant de répondre.\n\nchange les couleurs`);
    expect(message.displayEvent).toMatchObject({ text: "change les couleurs", images: [{ name: "Figure 2.4" }], imagePaths: ["/collees/coller-1.png"] });
    expect(waiting()).toEqual([]);
  });

  it("montre ce qu'on en a écrit, dans la boîte puis dans le message envoyé", async () => {
    const { sock } = await mountApp();
    await openThread(sock);
    // Jointe d'abord sans un mot : la même, annotée, prend sa place.
    await join(PNG);
    await saved(sock, "coller-1.png");
    await join(PNG, "agrandis la légende");
    await saved(sock, "coller-2.png");
    expect(tiles()).toEqual([["agrandis la légende", "Figure 2.4"]]);
    // Une autre note sur la même figure s'ajoute.
    await join(PNG, "et change les couleurs");
    await saved(sock, "coller-3.png");
    expect(tiles()).toEqual([["agrandis la légende", "Figure 2.4"], ["et change les couleurs", "Figure 2.4"]]);
    await type("vas-y");
    const [message] = sent(sock, "send");
    expect(message.prompt).toContain(`${WORD}\nCommentaire : agrandis la légende\nSon image : /collees/coller-2.png\n`);
    expect(message.displayEvent.images).toMatchObject([
      { name: "Figure 2.4", notes: [{ n: 0, text: "agrandis la légende" }] }, { name: "Figure 2.4", notes: [{ n: 0, text: "et change les couleurs" }] },
    ]);
  });

  it("jointe de nouveau, elle prend la place de la première", async () => {
    const { sock } = await mountApp();
    await openThread(sock);
    await join(PNG);
    await saved(sock, "coller-1.png");
    await join(AFTER);
    await saved(sock, "coller-2.png");
    expect(attached()).toEqual([AFTER]);
    await type("et maintenant ?");
    expect(sent(sock, "send")[0].displayEvent.imagePaths).toEqual(["/collees/coller-2.png"]);
  });
});
