import { afterEach, expect, it, vi } from "vitest";
import { prefersReducedMotion } from "./motion";

afterEach(() => { vi.unstubAllGlobals(); });

it("relit le choix du système sans recréer la requête pendant un flux", () => {
  const query = {matches: false};
  const matchMedia = vi.fn(() => query);
  vi.stubGlobal("matchMedia", matchMedia);
  for (let i = 0; i < 100; i++) expect(prefersReducedMotion()).toBe(false);
  query.matches = true;
  expect(prefersReducedMotion()).toBe(true);
  expect(matchMedia).toHaveBeenCalledTimes(1);
  vi.stubGlobal("matchMedia", undefined);
  expect(prefersReducedMotion()).toBe(false);
});
