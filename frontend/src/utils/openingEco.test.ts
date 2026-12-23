import { describe, it, expect } from "vitest";
import { classifyOpening, resolveOpening } from "./openingEco";

describe("classifyOpening", () => {
  it("matches the longest known prefix", () => {
    expect(classifyOpening(["e4", "e5", "Nf3", "Nc6", "Bb5", "a6"])).toEqual({
      eco: "C60",
      name: "Ruy Lopez",
    });
    expect(classifyOpening(["e4", "c5", "Nf3", "d6", "d4", "cxd4", "Nxd4", "Nf6", "Nc3", "a6"])?.eco).toBe(
      "B90"
    );
  });

  it("ignores check and annotation glyphs", () => {
    expect(classifyOpening(["e4", "e5", "Nf3", "Nc6", "Bb5+"])?.eco).toBe("C60");
  });

  it("returns null for unknown or empty games", () => {
    expect(classifyOpening([])).toBeNull();
    expect(classifyOpening(["a3", "a6"])).toBeNull();
  });
});

describe("resolveOpening", () => {
  it("prefers PGN ECO and Opening headers", () => {
    expect(resolveOpening({ ECO: "B12", Opening: "Caro-Kann: Advance" }, ["e4", "e5"])).toEqual({
      eco: "B12",
      name: "Caro-Kann: Advance",
    });
  });

  it("falls back to the SAN table when headers are missing", () => {
    expect(resolveOpening({}, ["d4", "d5", "c4", "e6"])?.eco).toBe("D30");
  });
});
