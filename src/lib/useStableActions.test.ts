import { expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { useStableActions } from "./useStableActions";

it("garde la même identité et appelle toujours la dernière version", () => {
  const first = vi.fn();
  const second = vi.fn(() => "réponse");
  const { result, rerender } = renderHook(({ open }) => useStableActions({ open }), { initialProps: { open: first as (id: string) => unknown } });
  const before = result.current;
  rerender({ open: second as (id: string) => unknown });
  expect(result.current).toBe(before);
  expect(result.current.open("a")).toBe("réponse");
  expect(first).not.toHaveBeenCalled();
  expect(second).toHaveBeenCalledWith("a");
});
