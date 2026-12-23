import { afterEach, describe, expect, it, vi } from "vitest";
import { setLanguage } from "./i18n";
import { declarePicture, isPastedName, onOpenPicture, openPicture, pictureAt, pictureName } from "./pictures";

setLanguage("fr");
afterEach(() => { document.body.innerHTML = ""; });

function thumb(parent: Element, name: string): HTMLElement {
  const element = document.createElement("button");
  element.dataset.picture = "";
  declarePicture(element, { name });
  parent.append(element);
  return element;
}

describe("ouvrir une image", () => {
  it("emmène les images du même ensemble, dans l'ordre de la page", () => {
    document.body.innerHTML = '<div data-pictures=""><p></p></div><div data-pictures=""></div>';
    const [message, other] = document.querySelectorAll("[data-pictures]");
    const first = thumb(message.querySelector("p")!, "a.png");
    const second = thumb(message, "b.png");
    thumb(other, "ailleurs.png");
    // Un aperçu sans image déclarée ne compte pas.
    message.append(Object.assign(document.createElement("button"), { className: "vide" }));
    message.querySelector<HTMLElement>(".vide")!.dataset.picture = "";
    const opened = vi.fn();
    const stop = onOpenPicture(opened);
    openPicture(second);
    expect(opened).toHaveBeenCalledWith({
      pictures: [{ name: "a.png", thumb: first }, { name: "b.png", thumb: second }], start: 1, opener: second,
      // personne n'avait la main : en fermant, elle va à la vignette
      focus: second,
    });
    stop();
    openPicture(first);
    expect(opened).toHaveBeenCalledTimes(1);
  });

  it("hors d'un ensemble, l'ouvre seule", () => {
    const alone = thumb(document.body, "seule.png");
    thumb(document.body, "voisine.png");
    const opened = vi.fn();
    const stop = onOpenPicture(opened);
    openPicture(alone);
    stop();
    expect(opened.mock.calls[0][0].pictures.map((p: { name: string }) => p.name)).toEqual(["seule.png"]);
  });
});

describe("nommer une image", () => {
  it("garde le nom du fichier, jamais l'horodatage d'un collage ni l'empreinte d'un envoi", () => {
    expect(isPastedName("coller-1787605830634.png")).toBe(true);
    expect(isPastedName("coller-les-morceaux.png")).toBe(false);
    expect(pictureName("/app/pasted/coller-1787605830634.png")).toBe("Image collée");
    expect(pictureName(`/app/uploads/${"0a".repeat(32)}-IMG_0412.jpg`)).toBe("IMG_0412.jpg");
    expect(pictureName("https://exemple.org/figures/bilan.png?v=2#haut")).toBe("bilan.png");
    expect(pictureName("C:\\projet\\bilan.png")).toBe("bilan.png");
    expect(pictureName("")).toBe("Image collée");
  });

  it("une image donnée par un agent : son fichier, ou son contenu sans nom", () => {
    expect(pictureAt("/p/figures/bilan.png")).toEqual({ name: "bilan.png", path: "/p/figures/bilan.png" });
    expect(pictureAt("data:image/png;base64,x")).toEqual({ name: "Image", src: "data:image/png;base64,x" });
  });
});
