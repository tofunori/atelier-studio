import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { copyToGallery, useGalleryCopy } from "./galleryCopies";
import { kernelCommand } from "./kernel";
import { saveLocalImageToGallery } from "./localImage";

vi.mock("./localImage", () => ({ saveLocalImageToGallery: vi.fn() }));
vi.mock("./kernel", async (original) => ({
  ...await original<typeof import("./kernel")>(),
  kernelCommand: vi.fn(async () => ({})),
}));
beforeEach(() => { vi.clearAllMocks(); });

const save = vi.mocked(saveLocalImageToGallery);

it("ne copie qu'une fois : deux clics partagent la copie, et tout le chat le sait", async () => {
  let done!: (rel: string) => void;
  save.mockReturnValue(new Promise((resolve) => { done = resolve; }));
  const { result } = renderHook(() => useGalleryCopy("fil", "/tmp/a.png"));
  expect(result.current).toBeNull();
  const both = [copyToGallery("fil", "/tmp/a.png"), copyToGallery("fil", "/tmp/a.png")];
  await act(async () => { done("generated/a.png"); await Promise.all(both); });
  expect(result.current).toBe("generated/a.png");
  expect(await copyToGallery("fil", "/tmp/a.png")).toBe("generated/a.png");
  expect(save).toHaveBeenCalledTimes(1);
  // Une image ordinaire n'a pas de cellule à qui rendre compte.
  expect(kernelCommand).not.toHaveBeenCalled();
});

it("vaut pour un chat : le même fichier dans un autre projet se copie aussi", async () => {
  save.mockResolvedValue("generated/b.png");
  await copyToGallery("fil", "/tmp/b.png");
  await copyToGallery("autre", "/tmp/b.png");
  expect(save.mock.calls).toEqual([["/tmp/b.png", "fil"], ["/tmp/b.png", "autre"]]);
});

it("une copie refusée se dit et se retente", async () => {
  save.mockRejectedValueOnce(new Error("Ce chat n’est associé à aucun projet"));
  await expect(copyToGallery("fil", "/tmp/c.png")).rejects.toThrow("aucun projet");
  save.mockResolvedValueOnce("generated/c.png");
  expect(await copyToGallery("fil", "/tmp/c.png")).toBe("generated/c.png");
});

it("une figure du noyau entre dans les fichiers écrits de sa cellule", async () => {
  save.mockResolvedValue("generated/f.png");
  await copyToGallery("fil", "/tmp/f.png", 12);
  expect(kernelCommand).toHaveBeenCalledWith("fil", "link", { cell: 12, path: "generated/f.png" });
});
