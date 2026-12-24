import { describe, expect, it } from "vitest";
import { pastedImages } from "./pastedImages";

const clipboard = (files: File[], text: Record<string, string> = {}) => ({
  items: files.map((file) => ({ type: file.type, getAsFile: () => file })),
  getData: (type: string) => text[type] ?? "",
}) as unknown as DataTransfer;
const image = (name: string, type = "image/png") => new File(["x"], name, { type });
const names = (...given: Parameters<typeof clipboard>) => pastedImages(clipboard(...given)).map((file) => file.name);

describe("images collées", () => {
  it("rend toutes les images copiées, dans leur ordre", () => {
    expect(names([image("Capture 1.png"), image("Capture 2.png")])).toEqual(["Capture 1.png", "Capture 2.png"]);
  });

  it("ne garde qu'un format d'une image que WebKit propose en TIFF et en PNG", () => {
    expect(names([image("image.tiff", "image/tiff"), image("image.png")])).toEqual(["image.png"]);
    expect(names([image("image.tiff", "image/tiff")])).toEqual(["image.tiff"]);
  });

  it("laisse passer un collage sans image", () => {
    expect(names([new File(["x"], "notes.txt", { type: "text/plain" })])).toEqual([]);
  });

  it("un tableau copié d'un tableur reste du texte, son portrait ne compte pas", () => {
    const cells = { "text/plain": "a\tb", "text/html": "<table><tr><td>a</td></tr></table>" };
    expect(names([image("image.png")], cells)).toEqual([]);
    // une image copiée d'une page vient avec du HTML, mais sans tableau
    expect(names([image("image.png")], { "text/html": "<img src=x>" })).toEqual(["image.png"]);
  });
});
