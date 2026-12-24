import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createImageSaves } from "./imageSaves";
import { t } from "./i18n";

const PNG = "data:image/png;base64,AA";

/** Un serveur qui n'entend que si la connexion est ouverte. */
function server() {
  const link = { open: true };
  const asked: { requestId: string; dataURL: string }[] = [];
  const saves = createImageSaves((request) => {
    if (link.open) asked.push(request);
    return link.open;
  });
  const save = (image = PNG) => {
    const outcome = { value: "en attente" };
    void saves.save(image).then(({ path }) => { outcome.value = path; }, (reason: Error) => { outcome.value = `refusée : ${reason.message}`; });
    return outcome;
  };
  return { link, asked, saves, save, saved: (path: string, requestId?: string) => saves.answer({ type: "imageSaved", path, requestId }) };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });
const wait = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

describe("images enregistrées par le serveur", () => {
  it("une à la fois, dans l'ordre : un serveur d'avant ne dit pas de laquelle il parle", async () => {
    const { asked, save, saved } = server();
    const [first, second] = [save(`${PNG}1`), save(`${PNG}2`)];
    await wait();
    expect(asked.map(({ dataURL }) => dataURL)).toEqual([`${PNG}1`]);
    saved("/collees/1.png");
    await wait();
    expect(asked.map(({ dataURL }) => dataURL)).toEqual([`${PNG}1`, `${PNG}2`]);
    saved("/collees/2.png");
    await wait();
    expect([first.value, second.value]).toEqual(["/collees/1.png", "/collees/2.png"]);
  });

  it("la réponse à une autre image ne compte pas", async () => {
    const { asked, save, saved } = server();
    const image = save();
    await wait();
    expect(saved("/collees/autre.png", "une-autre")).toBe(true);
    await wait();
    expect(image.value).toBe("en attente");
    saved("/collees/1.png", asked[0].requestId);
    await wait();
    expect(image.value).toBe("/collees/1.png");
  });

  it("serveur occupé : elle repart une seconde après, sans compter comme une perte", async () => {
    const { asked, save, saves, saved } = server();
    const image = save();
    for (let attempt = 1; attempt <= 3; attempt++) {
      await wait();
      saves.answer({ type: "error", requestType: "saveImage", requestId: asked[0].requestId, retryable: true, message: "Occupé" });
      expect(asked).toHaveLength(attempt);
      await wait(1000);
    }
    expect(asked).toHaveLength(4);
    saved("/collees/1.png", asked[3].requestId);
    await wait();
    expect(image.value).toBe("/collees/1.png");
  });

  it("sans réponse au bout d'une minute, elle repart une fois, puis renonce", async () => {
    const { asked, save } = server();
    const image = save();
    await wait(59_000);
    expect(asked).toHaveLength(1);
    await wait(2000);
    expect(asked).toHaveLength(2);
    await wait(60_000);
    expect(asked).toHaveLength(2);
    expect(image.value).toBe(`refusée : ${t("app.image-cut")}`);
  });

  it("hors ligne, elle attend la connexion, et la suivante avec elle", async () => {
    const { link, asked, saves, save, saved } = server();
    link.open = false;
    const [first, second] = [save(`${PNG}1`), save(`${PNG}2`)];
    await wait(600_000);
    expect([first.value, second.value]).toEqual(["en attente", "en attente"]);
    link.open = true;
    saves.resume();
    saved("/collees/1.png");
    saved("/collees/2.png");
    await wait();
    expect(asked).toHaveLength(2);
    expect([first.value, second.value]).toEqual(["/collees/1.png", "/collees/2.png"]);
  });

  it("laisse passer ce qui ne parle pas d'une image", () => {
    const { saves } = server();
    expect(saves.answer({ type: "threads" })).toBe(false);
    expect(saves.answer({ type: "error", requestType: "send", message: "Non" })).toBe(false);
  });
});
