import { expect, it } from "vitest";
import { makeThread } from "../test/fixtures";
import { indexHostThreads } from "./hostThreads";

it("les brouillons locaux précèdent les fils reçus sans masquer la session du serveur", () => {
  const local = makeThread({ id: "local" });
  const pending = makeThread({ id: "shared", sessionId: null });
  const restored = makeThread({ id: "shared", sessionId: "session", title: "Titre distant" });
  const server = [makeThread({ id: "first" }), restored];
  const { allThreads, localThreads, threadsById } = indexHostThreads(server, [pending, local]);
  expect(allThreads).toEqual([local, ...server]);
  expect(localThreads).toEqual([local]);
  expect(threadsById.get(local.id)).toBe(local);
  expect(threadsById.get(pending.id)).toBe(restored);
  expect(indexHostThreads(server, [pending]).allThreads).toBe(server);
});
