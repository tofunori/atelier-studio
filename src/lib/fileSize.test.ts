import { describe, expect, it } from "vitest";
import { formatFileSize } from "./fileSize";

describe("formatFileSize", () => {
  it("compte par mille, comme le Finder et Fichiers", () => {
    expect(formatFileSize(640, "fr")).toBe("640 octets");
    expect(formatFileSize(1_900, "fr")).toBe("1,9 Ko");
    expect(formatFileSize(212_000, "fr")).toBe("212 Ko");
    expect(formatFileSize(1_500_000, "fr")).toBe("1,5 Mo");
    expect(formatFileSize(432_000_000, "fr")).toBe("432 Mo");
    expect(formatFileSize(2_340_000_000, "fr")).toBe("2,3 Go");
  });

  it("parle anglais", () => {
    expect(formatFileSize(640, "en")).toBe("640 bytes");
    expect(formatFileSize(3_100_000, "en")).toBe("3.1 MB");
  });

  it("ne dit rien d'une taille inconnue", () => {
    expect(formatFileSize(null)).toBe("");
    expect(formatFileSize(undefined)).toBe("");
    expect(formatFileSize(Number.NaN)).toBe("");
  });
});
