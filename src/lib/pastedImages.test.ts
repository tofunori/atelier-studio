import { describe, expect, it, vi } from "vitest";
import { savedImageAttachment } from "./composerAttachments";
import { readPastedImages, saveImageRequest, takeSavedImage } from "./pastedImages";

const clipboard = (...files: File[]) => ({
  items: files.map((file) => ({ type: file.type, getAsFile: () => file })),
}) as unknown as DataTransfer;
const image = (name: string, content: string, type = "image/png") => new File([content], name, { type });
const dataURL = (content: string, type = "image/png") => `data:${type};base64,${btoa(content)}`;

describe("images collées", () => {
  it("rend chaque image à sa réponse, même quand elles reviennent dans le désordre", () => {
    const first = { dataURL: "data:image/png;base64,un", draft: "thread:a" };
    const second = { dataURL: "data:image/png;base64,deux", draft: null };
    const requests = [saveImageRequest(first), saveImageRequest(second)];
    expect(requests[1]).toMatchObject({ type: "saveImage", dataURL: second.dataURL });
    expect(takeSavedImage(requests[1].requestId)).toBe(second);
    expect(takeSavedImage(requests[0].requestId)).toBe(first);
    expect(takeSavedImage(requests[0].requestId)).toBeUndefined();
  });

  it("lit toutes les images copiées, dans leur ordre", async () => {
    const each = vi.fn();
    expect(readPastedImages(clipboard(image("Capture 1.png", "un"), image("Capture 2.png", "deux")), each)).toBe(true);
    await vi.waitFor(() => expect(each.mock.calls).toEqual([[dataURL("un")], [dataURL("deux")]]));
  });

  it("ne garde qu'un format d'une image que WebKit propose en TIFF et en PNG", async () => {
    const each = vi.fn();
    readPastedImages(clipboard(image("image.tiff", "tiff", "image/tiff"), image("image.png", "png")), each);
    await vi.waitFor(() => expect(each.mock.calls).toEqual([[dataURL("png")]]));
  });

  it("laisse passer un collage sans image", () => {
    const each = vi.fn();
    expect(readPastedImages({ items: [{ type: "text/plain", getAsFile: () => null }] } as unknown as DataTransfer, each)).toBe(false);
  });

  it("joint l'image rangée avec son aperçu ; une figure de cahier garde son nom et ses notes", () => {
    const pasted = savedImageAttachment({ dataURL: "data:x", draft: "new:p" }, "/app/pasted/coller-1.png");
    expect(pasted).toMatchObject({ name: "coller-1.png", path: "/app/pasted/coller-1.png", imageUrl: "data:x" });
    expect(pasted.text).toMatch(/^Image collée par l'utilisateur : \/app\/pasted\/coller-1\.png\n/u);
    const figure = savedImageAttachment(
      {
        dataURL: "data:y",
        draft: "new:p",
        figure: { name: "analyse · Out[3]", text: "1. l'axe déborde", notes: [{ n: 1, text: "l'axe déborde" }] },
      }, "/app/pasted/coller-2.png");
    expect(figure.name).toBe("analyse · Out[3]");
    expect(figure.notes).toEqual([{ n: 1, text: "l'axe déborde" }]);
    expect(figure.text).toMatch(/^1\. l'axe déborde\nFigure annotée : \/app\/pasted\/coller-2\.png\n/u);
  });
});
